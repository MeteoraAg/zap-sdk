import {
  AccountRole,
  address,
  fetchAddressesForLookupTables,
  getBase16Decoder,
  getBase64Encoder,
  getU64Decoder,
  upgradeRoleToSigner,
  type AccountMeta,
  type AccountSignerMeta,
  type Address,
  type AddressesByLookupTableAddress,
  type Instruction,
  type InstructionWithAccounts,
  type InstructionWithData,
  type ReadonlyUint8Array,
  type TransactionSigner,
} from "@solana/kit";
import {
  findAssociatedTokenPda,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import {
  DEFAULT_JUPITER_API_URL,
  DEFAULT_JUPITER_API_VERSION,
  JUP_V6_PROGRAM_ADDRESS,
  JUPITER_INSTRUCTION_LAYOUTS,
} from "../constants";
import {
  JupiterApiVersion,
  type GetJupiterQuoteParams,
  type JupiterAddressLookupTableFields,
  type JupiterBuildResponse,
  type JupiterInstruction,
  type JupiterInstructionLayout,
  type JupiterQueryParams,
  type JupiterQuoteResponse,
  type JupiterSwapInstructionResponse,
  type JupiterSwapInstructions,
  type ZapConfig,
  type ZapRpc,
} from "../types";
import { isCreateAtaInstruction } from "./token";

function resolveJupiterConfig(config?: ZapConfig): {
  url: string;
  apiKey: string;
  version: JupiterApiVersion;
} {
  return {
    url: config?.jupiterApiUrl || DEFAULT_JUPITER_API_URL,
    apiKey: config?.jupiterApiKey || "",
    version: config?.jupiterApiVersion ?? DEFAULT_JUPITER_API_VERSION,
  };
}

export function getJupiterInstructionLayout(
  data: ReadonlyUint8Array,
): JupiterInstructionLayout {
  const discriminator = getBase16Decoder().decode(data.subarray(0, 8));
  const layout = JUPITER_INSTRUCTION_LAYOUTS[discriminator];
  if (!layout) {
    throw new Error(
      `Unsupported Jupiter instruction discriminator ${discriminator}`,
    );
  }
  return layout;
}

function isJupiterBuildResponse(
  quoteResponse: JupiterQuoteResponse,
): quoteResponse is JupiterBuildResponse {
  return (
    (quoteResponse as Partial<JupiterBuildResponse>).swapInstruction !==
    undefined
  );
}

/**
 * Whether the swap instruction was built for `user`, i.e. `user` is its user transfer authority.
 * Throws for an unknown Jupiter instruction discriminator.
 */
function isJupiterSwapInstructionForUser(
  swapInstruction: JupiterInstruction,
  user: Address,
): boolean {
  const layout = getJupiterInstructionLayout(
    getBase64Encoder().encode(swapInstruction.data),
  );
  const authority = swapInstruction.accounts[layout.userTransferAuthorityIndex];
  return authority?.pubkey === user;
}

/**
 * Throws unless the swap instruction calls Jupiter for `user` and pays `outputMint` to the
 * associated token account of `user`. The API that built it is configurable and not trusted.
 */
export async function assertJupiterSwapPaysUser(
  swapInstruction: JupiterInstruction,
  user: Address,
  outputMint: Address,
): Promise<void> {
  if (swapInstruction.programId !== JUP_V6_PROGRAM_ADDRESS) {
    throw new Error(
      `Jupiter swap instruction calls ${swapInstruction.programId}, not Jupiter`,
    );
  }
  if (!isJupiterSwapInstructionForUser(swapInstruction, user)) {
    throw new Error(`Jupiter swap instruction is not built for ${user}`);
  }

  const { destinationTokenAccountIndexes } = getJupiterInstructionLayout(
    getBase64Encoder().encode(swapInstruction.data),
  );
  const associatedTokenAccounts = await Promise.all(
    [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS].map((tokenProgram) =>
      findAssociatedTokenPda({ mint: outputMint, owner: user, tokenProgram }),
    ),
  );
  const allowed: string[] = [
    JUP_V6_PROGRAM_ADDRESS,
    ...associatedTokenAccounts.map(([account]) => account),
  ];
  for (const index of destinationTokenAccountIndexes) {
    const destination = swapInstruction.accounts[index]?.pubkey;
    if (!allowed.includes(destination)) {
      throw new Error(
        `Jupiter swap instruction pays ${destination}, not the associated token account of ${user}`,
      );
    }
  }
}

function jupiterHeaders(apiKey: string, json: boolean): Record<string, string> {
  return {
    Accept: "application/json",
    ...(json ? { "Content-Type": "application/json" } : {}),
    ...(apiKey ? { "x-api-key": apiKey } : {}),
  };
}

// A v0 swap also works in a v1 transaction, and only a v0 swap comes with lookup tables. An attested
// swap does not work in a zap out.
const JUPITER_BUILD_DEFAULTS: JupiterQueryParams = {
  transactionVersion: 0,
  attestFlow: false,
};

function toSearchParams(params: GetJupiterQuoteParams): URLSearchParams {
  const searchParams = new URLSearchParams();
  for (const [name, value] of Object.entries(params.queryParams ?? {})) {
    searchParams.set(name, value.toString());
  }
  searchParams.set("inputMint", params.inputMint);
  searchParams.set("outputMint", params.outputMint);
  searchParams.set("amount", params.amount.toString());
  return searchParams;
}

async function fetchJupiterQuote<T extends JupiterQuoteResponse>(
  url: string,
  apiKey: string,
): Promise<T | null> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: jupiterHeaders(apiKey, false),
    });
  } catch (error) {
    throw new Error("Jupiter quote failed to fetch");
  }

  // Jupiter answers with a 400 when it has no route for the swap
  if (response.status === 400) {
    return null;
  }
  if (!response.ok) {
    throw new Error(
      `Jupiter quote failed (${response.status}): ${await response.text()}`,
    );
  }

  return (await response.json()) as T;
}

async function fetchJupiterQuoteV1(
  params: GetJupiterQuoteParams,
  config?: ZapConfig,
): Promise<JupiterQuoteResponse | null> {
  const { url: baseUrl, apiKey } = resolveJupiterConfig(config);
  return fetchJupiterQuote(
    `${baseUrl}/swap/v1/quote?${toSearchParams(params).toString()}`,
    apiKey,
  );
}

async function fetchJupiterBuildV2(
  params: GetJupiterQuoteParams,
  config?: ZapConfig,
): Promise<JupiterBuildResponse | null> {
  const { url: baseUrl, apiKey } = resolveJupiterConfig(config);
  const searchParams = toSearchParams({
    ...params,
    queryParams: { ...JUPITER_BUILD_DEFAULTS, ...params.queryParams },
  });
  searchParams.set("taker", params.user);
  return fetchJupiterQuote(
    `${baseUrl}/swap/v2/build?${searchParams.toString()}`,
    apiKey,
  );
}

/**
 * Get a Jupiter quote.
 * - v1: `GET /swap/v1/quote`, returns the quote only.
 * - v2: `GET /swap/v2/build`, returns the quote together with the swap instructions built for `params.user`
 *   (a `JupiterBuildResponse`), so no second request is needed for the swap.
 * Returns null when Jupiter has no route for the swap or `config.disableJupiter` is set. Throws when
 * the request fails, for example because of a rate limit.
 *
 * `params.queryParams` is forwarded to Jupiter as-is. Under v2, `transactionVersion` defaults to `0`
 * and `attestFlow` to `false`. Jupiter uses its own default for every other parameter not given.
 * A low `maxAccounts` can give a much thinner route than a Jupiter UI quote.
 * `slippageBps` only bounds execution against this quote. It does not mean `outAmount` is a fair
 * price for the input size, so validate the output, price impact or simulated token balance
 * changes before sending.
 * @see https://developers.jup.ag/docs/resources/support#customer-support
 */
export async function getJupiterQuote(
  params: GetJupiterQuoteParams,
  config?: ZapConfig,
): Promise<JupiterQuoteResponse | null> {
  if (config?.disableJupiter) {
    return null;
  }
  const { version } = resolveJupiterConfig(config);
  if (version === JupiterApiVersion.V1) {
    return fetchJupiterQuoteV1(params, config);
  }
  return fetchJupiterBuildV2(params, config);
}

async function fetchJupiterSwapInstructionV1(
  user: Address,
  quoteResponse: JupiterQuoteResponse,
  config?: ZapConfig,
): Promise<JupiterSwapInstructionResponse> {
  const { url: baseUrl, apiKey } = resolveJupiterConfig(config);
  const url = `${baseUrl}/swap/v1/swap-instructions`;

  const requestBody = {
    userPublicKey: user,
    quoteResponse,
  };

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: jupiterHeaders(apiKey, true),
      body: JSON.stringify(requestBody),
    });
  } catch (error) {
    throw new Error(`Jupiter swap instruction failed to fetch`);
  }

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Jupiter swap instruction failed (${response.status}): ${errorText}`,
    );
  }

  return (await response.json()) as JupiterSwapInstructionResponse;
}

/**
 * Get the Jupiter swap instructions for a quote.
 * - v1: `POST /swap/v1/swap-instructions`.
 * - v2: returns `quoteResponse` as is. It must be a `GET /swap/v2/build` response built for `user`,
 *   so the executed swap is the quoted one.
 * Throws when the request fails, or under v2 when `quoteResponse` has no swap instructions built for `user`.
 */
export async function getJupiterSwapInstruction(
  user: Address,
  quoteResponse: JupiterQuoteResponse,
  config?: ZapConfig,
): Promise<JupiterSwapInstructions> {
  const { version } = resolveJupiterConfig(config);
  if (version === JupiterApiVersion.V1) {
    return fetchJupiterSwapInstructionV1(user, quoteResponse, config);
  }

  if (!isJupiterBuildResponse(quoteResponse)) {
    throw new Error(
      "Jupiter quote has no swap instructions, get the quote with getJupiterQuote under Jupiter API v2",
    );
  }
  if (!isJupiterSwapInstructionForUser(quoteResponse.swapInstruction, user)) {
    throw new Error(
      `Jupiter quote swap instructions are not built for ${user}`,
    );
  }
  return quoteResponse;
}

/**
 * Whether `quoteResponse` is a quote for a swap of `amount` by `user`:
 * the quoted amount must match and, when it carries instructions, they must be built for `user`.
 */
function isQuoteMatchesSwap(
  quoteResponse: JupiterQuoteResponse,
  user: Address,
  amount: bigint,
): boolean {
  if (quoteResponse.inAmount !== amount.toString()) {
    return false;
  }
  if (isJupiterBuildResponse(quoteResponse)) {
    return isJupiterSwapInstructionForUser(quoteResponse.swapInstruction, user);
  }
  return true;
}

/**
 * Resolve the lookup tables a Jupiter swap instruction needs.
 * - v2 (`addressesByLookupTableAddress`): taken from the response, no RPC call.
 * - v1 (`addressLookupTableAddresses` only): fetched with one RPC call. Throws when a table does not exist.
 * Returns an empty object when the response carries neither.
 */
export async function getJupiterAddressesByLookupTableAddress(
  rpc: ZapRpc,
  response: JupiterAddressLookupTableFields,
): Promise<AddressesByLookupTableAddress> {
  if (response.addressesByLookupTableAddress) {
    return response.addressesByLookupTableAddress as AddressesByLookupTableAddress;
  }
  return fetchAddressesForLookupTables(
    (response.addressLookupTableAddresses ?? []).map((table) => address(table)),
    rpc,
  );
}

function toAccountMeta(
  { pubkey, isSigner, isWritable }: JupiterInstruction["accounts"][number],
  user: TransactionSigner,
): AccountMeta | AccountSignerMeta {
  const role = isWritable ? AccountRole.WRITABLE : AccountRole.READONLY;
  if (!isSigner) {
    return { address: address(pubkey), role };
  }
  const signerRole = upgradeRoleToSigner(role);
  return pubkey === user.address
    ? { address: user.address, role: signerRole, signer: user }
    : { address: address(pubkey), role: signerRole };
}

/** Converts a Jupiter instruction, with `user` attached to the accounts it signs for. */
export function toInstruction(
  instruction: JupiterInstruction,
  user: TransactionSigner,
): Instruction &
  InstructionWithAccounts<readonly (AccountMeta | AccountSignerMeta)[]> &
  InstructionWithData<ReadonlyUint8Array> {
  return {
    programAddress: address(instruction.programId),
    accounts: instruction.accounts.map((account) =>
      toAccountMeta(account, user),
    ),
    data: getBase64Encoder().encode(instruction.data),
  };
}

/**
 * The token account create instructions in Jupiter's `setupInstructions`. A multi-hop route can
 * need user token accounts that the zap does not create, such as one for an intermediate token.
 * Jupiter's other setup instructions wrap SOL and are left out, because the zap wraps SOL itself.
 */
export function getJupiterCreateAtaInstructions(
  setupInstructions: Instruction[],
): Instruction[] {
  return setupInstructions.filter(isCreateAtaInstruction);
}

/**
 * Get the Jupiter swap instruction for swapping `amount` of `inputMint` to `outputMint`, and the lookup tables it uses.
 * When `jupiterQuoteResponse` is given it is executed as is, and it must be a quote for `amount` by `user`.
 * Otherwise a new quote is fetched with `slippageBps`, which `jupiterQuoteOptions` can override.
 * `setupInstructions` holds all of Jupiter's setup instructions. Their token account create instructions must run
 * before the swap. The rest wrap SOL, which the zap does itself.
 * Throws when the quote or the swap instruction does not match the swap, when the instruction pays
 * another account than the associated token account of `user`, or when the quote, swap instruction or
 * lookup tables cannot be fetched.
 */
export async function buildJupiterSwapTransaction(
  rpc: ZapRpc,
  user: TransactionSigner,
  inputMint: Address,
  outputMint: Address,
  amount: bigint,
  slippageBps: number,
  jupiterQuoteResponse?: JupiterQuoteResponse,
  config?: ZapConfig,
  jupiterQuoteOptions?: JupiterQueryParams,
): Promise<{
  instruction: Instruction;
  setupInstructions: Instruction[];
  addressesByLookupTableAddress: AddressesByLookupTableAddress;
  quoteResponse: JupiterQuoteResponse;
}> {
  if (
    jupiterQuoteResponse &&
    !isQuoteMatchesSwap(jupiterQuoteResponse, user.address, amount)
  ) {
    throw new Error(
      `Jupiter quote does not match the swap of ${amount} by ${user.address} (quoted inAmount ${jupiterQuoteResponse.inAmount})`,
    );
  }

  const quoteResponse =
    jupiterQuoteResponse ??
    (await getJupiterQuote(
      {
        inputMint,
        outputMint,
        amount,
        user: user.address,
        queryParams: { slippageBps, ...jupiterQuoteOptions },
      },
      config,
    ));

  if (!quoteResponse) {
    throw new Error(
      `Failed to get Jupiter quote for swap from ${inputMint} to ${outputMint}`,
    );
  }

  const swapInstructionResponse = await getJupiterSwapInstruction(
    user.address,
    quoteResponse,
    config,
  );
  await assertJupiterSwapPaysUser(
    swapInstructionResponse.swapInstruction,
    user.address,
    outputMint,
  );
  const instruction = toInstruction(
    swapInstructionResponse.swapInstruction,
    user,
  );
  const amountIn = getU64Decoder().decode(
    instruction.data,
    getJupiterInstructionLayout(instruction.data).amountInOffset(
      instruction.data.length,
    ),
  );
  if (amountIn !== amount) {
    throw new Error(
      `Jupiter swap instruction swaps ${amountIn}, not the ${amount} asked for`,
    );
  }
  const setupInstructions = swapInstructionResponse.setupInstructions.map(
    (setupInstruction) => toInstruction(setupInstruction, user),
  );

  const addressesByLookupTableAddress =
    await getJupiterAddressesByLookupTableAddress(rpc, swapInstructionResponse);

  return {
    instruction,
    setupInstructions,
    addressesByLookupTableAddress,
    quoteResponse,
  };
}
