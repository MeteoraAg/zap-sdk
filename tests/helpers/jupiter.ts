import {
  AccountRole,
  address,
  createNoopSigner,
  fixEncoderSize,
  getAddressDecoder,
  getArrayEncoder,
  getBase64Decoder,
  getBytesEncoder,
  getProgramDerivedAddress,
  getStructEncoder,
  getU16Encoder,
  getU64Encoder,
  getU8Encoder,
  isSignerRole,
  isWritableRole,
  type AccountMeta,
  type Address,
  type Instruction,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { LiteSVM } from "litesvm";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import {
  deriveEventAuthority as deriveDammV2EventAuthority,
  derivePoolAuthority,
} from "@meteora-ag/cp-amm-sdk";
import DLMM, {
  deriveEventAuthority,
  deriveOracle,
  LB_CLMM_PROGRAM_ADDRESS,
} from "@meteora-ag/dlmm";

import {
  DAMM_V2_PROGRAM_ADDRESS,
  JUP_V6_PROGRAM_ADDRESS,
  JUP_V6_ROUTE_DISCRIMINATOR,
  JUP_V6_ROUTE_V2_DISCRIMINATOR,
} from "../../src/constants";
import { getOrCreateATAInstruction } from "../../src/helpers/token";
import {
  JupiterApiVersion,
  JupiterBuildResponse,
  JupiterInstruction,
  JupiterQuoteResponse,
  JupiterSwapInstructionResponse,
} from "../../src/types";
import { getDammV2Pool } from "./damm_v2";
import { getLbPair } from "./dlmm";
import { createSvmRpc } from "./rpc";
import { setLookupTable } from "./lookupTable";
import { getAssociatedTokenAddress, getTokenProgram } from "./token";
import baseQuoteResponse from "../fixtures/jupiterQuoteResponse.json";

// Which swap instruction each Jupiter API version returns and where amount_in sits in its data.
// The offsets are spelled out here on purpose so tests pin the layout independently of
// JUPITER_INSTRUCTION_LAYOUTS in src/constants.ts.
export const JUPITER_API_VERSION_CASES: {
  version: JupiterApiVersion;
  discriminator: number[];
  amountInOffset: (dataLength: number) => number;
}[] = [
  {
    version: JupiterApiVersion.V1,
    discriminator: JUP_V6_ROUTE_DISCRIMINATOR,
    amountInOffset: (dataLength) => dataLength - 19,
  },
  {
    version: JupiterApiVersion.V2,
    discriminator: JUP_V6_ROUTE_V2_DISCRIMINATOR,
    amountInOffset: () => 8,
  },
];

async function deriveJupV6EventAuthority(): Promise<Address> {
  const [eventAuthority] = await getProgramDerivedAddress({
    programAddress: JUP_V6_PROGRAM_ADDRESS,
    seeds: ["__event_authority"],
  });
  return eventAuthority;
}

const readonly = (address: Address): AccountMeta => ({
  address,
  role: AccountRole.READONLY,
});
const writable = (address: Address): AccountMeta => ({
  address,
  role: AccountRole.WRITABLE,
});
const signer = (address: Address): AccountMeta => ({
  address,
  role: AccountRole.READONLY_SIGNER,
});

// A single-hop Jupiter route leg: the `Swap` enum index used in the route plan and the
// accounts Jupiter forwards to the AMM (AMM program id first).
export type JupiterSwapLeg = {
  swapEnum: number;
  accounts: AccountMeta[];
};

export type JupiterSwapPoolType = "dammV2" | "dlmm";

const METEORA_DAMM_V2_ROUTE_ENUM = 77;
const METEORA_DLMM_ROUTE_ENUM = 38;

export async function getJupiterSwapLeg(
  poolType: JupiterSwapPoolType,
  svm: LiteSVM,
  pool: Address,
  user: Address,
  userTokenInAccount: Address,
  userTokenOutAccount: Address,
  inputMint: Address,
): Promise<JupiterSwapLeg> {
  switch (poolType) {
    case "dammV2":
      return await getDammV2SwapLeg(
        svm,
        pool,
        user,
        userTokenInAccount,
        userTokenOutAccount,
      );
    case "dlmm":
      return await getDlmmSwapLeg(
        svm,
        pool,
        user,
        userTokenInAccount,
        userTokenOutAccount,
        inputMint,
      );
  }
}

// Accounts of Jupiter's `route` instruction followed by the swap leg.
export async function getJupRemainingAccounts(
  user: Address,
  userTokenInAccount: Address,
  userTokenOutAccount: Address,
  outputMint: Address,
  leg: JupiterSwapLeg,
): Promise<AccountMeta[]> {
  return [
    // Jupiter route accounts
    readonly(TOKEN_PROGRAM_ADDRESS),
    signer(user),
    writable(userTokenInAccount),
    writable(userTokenOutAccount),
    readonly(JUP_V6_PROGRAM_ADDRESS),
    readonly(outputMint),
    readonly(JUP_V6_PROGRAM_ADDRESS),
    readonly(await deriveJupV6EventAuthority()),
    readonly(JUP_V6_PROGRAM_ADDRESS),
    ...leg.accounts,
  ];
}

// Accounts of Jupiter's `route_v2` instruction followed by the swap leg.
export async function getJupRouteV2RemainingAccounts(
  user: Address,
  userTokenInAccount: Address,
  userTokenOutAccount: Address,
  inputMint: Address,
  outputMint: Address,
  inputTokenProgram: Address,
  outputTokenProgram: Address,
  leg: JupiterSwapLeg,
): Promise<AccountMeta[]> {
  return [
    // Jupiter route_v2 accounts
    signer(user),
    writable(userTokenInAccount),
    writable(userTokenOutAccount),
    readonly(inputMint),
    readonly(outputMint),
    readonly(inputTokenProgram),
    readonly(outputTokenProgram),
    // optional destination_token_account, None is encoded as the program id
    readonly(JUP_V6_PROGRAM_ADDRESS),
    readonly(await deriveJupV6EventAuthority()),
    readonly(JUP_V6_PROGRAM_ADDRESS),
    ...leg.accounts,
  ];
}

export async function getDammV2SwapLeg(
  svm: LiteSVM,
  pool: Address,
  user: Address,
  userTokenInAccount: Address,
  userTokenOutAccount: Address,
  tokenAProgram: Address = TOKEN_PROGRAM_ADDRESS,
  tokenBProgram: Address = TOKEN_PROGRAM_ADDRESS,
): Promise<JupiterSwapLeg> {
  const poolState = getDammV2Pool(svm, pool);

  const accounts: AccountMeta[] = [
    readonly(DAMM_V2_PROGRAM_ADDRESS),
    readonly(await derivePoolAuthority()),
    writable(pool),
    writable(userTokenInAccount),
    writable(userTokenOutAccount),
    writable(poolState.tokenAVault),
    writable(poolState.tokenBVault),
    readonly(poolState.tokenAMint),
    readonly(poolState.tokenBMint),
    signer(user),
    readonly(tokenAProgram),
    readonly(tokenBProgram),
    readonly(DAMM_V2_PROGRAM_ADDRESS),
    readonly(await deriveDammV2EventAuthority()),
    readonly(DAMM_V2_PROGRAM_ADDRESS),
  ];

  return { swapEnum: METEORA_DAMM_V2_ROUTE_ENUM, accounts };
}

// DLMM `swap` accounts as Jupiter forwards them, followed by the bin arrays the swap crosses.
// Optional accounts that are absent (bitmap extension, host fee) are encoded as the DLMM program id.
export async function getDlmmSwapLeg(
  svm: LiteSVM,
  lbPair: Address,
  user: Address,
  userTokenInAccount: Address,
  userTokenOutAccount: Address,
  inputMint: Address,
): Promise<JupiterSwapLeg> {
  const lbPairState = getLbPair(svm, lbPair);
  const swapForY = lbPairState.tokenXMint === inputMint;

  const dlmm = await DLMM.create(createSvmRpc(svm), lbPair);
  const binArrays = await dlmm.getBinArrayForSwap(swapForY);

  const [oracle] = await deriveOracle(lbPair, LB_CLMM_PROGRAM_ADDRESS);
  const [eventAuthority] = await deriveEventAuthority(LB_CLMM_PROGRAM_ADDRESS);

  const accounts: AccountMeta[] = [
    readonly(LB_CLMM_PROGRAM_ADDRESS),
    writable(lbPair),
    readonly(LB_CLMM_PROGRAM_ADDRESS),
    writable(lbPairState.reserveX),
    writable(lbPairState.reserveY),
    writable(userTokenInAccount),
    writable(userTokenOutAccount),
    readonly(lbPairState.tokenXMint),
    readonly(lbPairState.tokenYMint),
    writable(oracle),
    readonly(LB_CLMM_PROGRAM_ADDRESS),
    signer(user),
    readonly(TOKEN_PROGRAM_ADDRESS),
    readonly(TOKEN_PROGRAM_ADDRESS),
    readonly(eventAuthority),
    readonly(LB_CLMM_PROGRAM_ADDRESS),
    ...binArrays.map((binArray) => writable(binArray.publicKey)),
  ];

  return { swapEnum: METEORA_DLMM_ROUTE_ENUM, accounts };
}

export function encodeJupRouteData(
  inAmount: bigint,
  swapEnum: number,
): ReadonlyUint8Array {
  return getStructEncoder([
    ["discriminator", fixEncoderSize(getBytesEncoder(), 8)],
    [
      "routePlan",
      getArrayEncoder(
        getStructEncoder([
          ["swap", getU8Encoder()],
          ["percent", getU8Encoder()],
          ["inputIndex", getU8Encoder()],
          ["outputIndex", getU8Encoder()],
        ]),
      ),
    ],
    ["inAmount", getU64Encoder()],
    ["quotedOutAmount", getU64Encoder()],
    ["slippageBps", getU16Encoder()],
    ["platformFeeBps", getU8Encoder()],
  ]).encode({
    discriminator: Uint8Array.from(JUP_V6_ROUTE_DISCRIMINATOR),
    routePlan: [
      { swap: swapEnum, percent: 100, inputIndex: 0, outputIndex: 1 },
    ],
    inAmount,
    quotedOutAmount: 0n,
    slippageBps: 0,
    platformFeeBps: 0,
  });
}

// route_v2: in_amount, quoted_out_amount, slippage_bps, platform_fee_bps, positive_slippage_bps, route_plan
function encodeJupRouteV2Data(
  inAmount: bigint,
  swapEnum: number,
): ReadonlyUint8Array {
  return getStructEncoder([
    ["discriminator", fixEncoderSize(getBytesEncoder(), 8)],
    ["inAmount", getU64Encoder()],
    ["quotedOutAmount", getU64Encoder()],
    ["slippageBps", getU16Encoder()],
    ["platformFeeBps", getU16Encoder()],
    ["positiveSlippageBps", getU16Encoder()],
    [
      "routePlan",
      getArrayEncoder(
        getStructEncoder([
          ["swap", getU8Encoder()],
          ["bps", getU16Encoder()],
          ["inputIndex", getU8Encoder()],
          ["outputIndex", getU8Encoder()],
        ]),
      ),
    ],
  ]).encode({
    discriminator: Uint8Array.from(JUP_V6_ROUTE_V2_DISCRIMINATOR),
    inAmount,
    quotedOutAmount: 0n,
    slippageBps: 0,
    platformFeeBps: 0,
    positiveSlippageBps: 0,
    routePlan: [{ swap: swapEnum, bps: 10000, inputIndex: 0, outputIndex: 1 }],
  });
}

function toJupiterInstruction(
  programId: Address,
  accounts: readonly AccountMeta[],
  data: ReadonlyUint8Array,
): JupiterInstruction {
  return {
    programId,
    accounts: accounts.map(({ address, role }) => ({
      pubkey: address,
      isSigner: isSignerRole(role),
      isWritable: isWritableRole(role),
    })),
    data: getBase64Decoder().decode(data),
  };
}

// Like the real API, the setup creates the user's input and output token accounts, plus one for
// each intermediate token of the route. The real API also wraps SOL here, which the SDK leaves out.
async function buildSetupInstructions(
  svm: LiteSVM,
  user: Address,
  mints: Address[],
): Promise<JupiterInstruction[]> {
  return Promise.all(
    mints.map(async (mint) => {
      const { ix } = await getOrCreateATAInstruction(
        mint,
        user,
        createNoopSigner(user),
        getTokenProgram(svm, mint),
      );
      const { programAddress, accounts, data } = ix as Required<Instruction>;
      return toJupiterInstruction(programAddress, accounts, data);
    }),
  );
}

// Mock of `GET /swap/v2/build`: quote fields plus a route_v2 swap instruction through the pool.
export async function buildJupiterBuildResponse(
  svm: LiteSVM,
  route: JupiterMockRoute,
  taker: Address,
  inputTokenMint: Address,
  inAmount: bigint,
  outAmount: bigint,
): Promise<JupiterBuildResponse> {
  const outputTokenMint = route.outputMint;

  const inputTokenProgram = getTokenProgram(svm, inputTokenMint);
  const outputTokenProgram = getTokenProgram(svm, outputTokenMint);

  const userTokenIn = await getAssociatedTokenAddress(
    inputTokenMint,
    taker,
    inputTokenProgram,
  );
  const userTokenOut = await getAssociatedTokenAddress(
    outputTokenMint,
    taker,
    outputTokenProgram,
  );

  const leg = await getJupiterSwapLeg(
    route.poolType ?? "dammV2",
    svm,
    route.swapPool,
    taker,
    userTokenIn,
    userTokenOut,
    inputTokenMint,
  );
  const accounts = await getJupRouteV2RemainingAccounts(
    taker,
    userTokenIn,
    userTokenOut,
    inputTokenMint,
    outputTokenMint,
    inputTokenProgram,
    outputTokenProgram,
    leg,
  );

  return {
    inputMint: inputTokenMint,
    outputMint: outputTokenMint,
    inAmount: inAmount.toString(),
    outAmount: outAmount.toString(),
    otherAmountThreshold: "0",
    swapMode: "ExactIn",
    slippageBps: 50,
    priceImpactPct: "0",
    routePlan: [],
    computeBudgetInstructions: [],
    setupInstructions: await buildSetupInstructions(svm, taker, [
      inputTokenMint,
      outputTokenMint,
      ...(route.intermediateMints ?? []),
    ]),
    swapInstruction: toJupiterInstruction(
      JUP_V6_PROGRAM_ADDRESS,
      accounts,
      encodeJupRouteV2Data(inAmount, leg.swapEnum),
    ),
    cleanupInstruction: null,
    otherInstructions: [],
    tipInstruction: null,
    addressesByLookupTableAddress: null,
    blockhashWithMetadata: {
      blockhash: [],
      lastValidBlockHeight: 0,
      fetchedAt: { secs_since_epoch: 0, nanos_since_epoch: 0 },
    },
  };
}

export function buildJupiterQuoteResponse(
  inputMint: Address,
  outputMint: Address,
  inAmount: bigint,
  outAmount: bigint,
): JupiterQuoteResponse {
  return {
    ...baseQuoteResponse,
    inputMint,
    outputMint,
    inAmount: inAmount.toString(),
    outAmount: outAmount.toString(),
  } as JupiterQuoteResponse;
}

async function buildJupiterSwapInstructionResponse(
  svm: LiteSVM,
  route: JupiterMockRoute,
  user: Address,
  inputTokenMint: Address,
  inAmount: bigint,
): Promise<JupiterSwapInstructionResponse> {
  const outputTokenMint = route.outputMint;

  const userTokenIn = await getAssociatedTokenAddress(
    inputTokenMint,
    user,
    getTokenProgram(svm, inputTokenMint),
  );
  const userTokenOut = await getAssociatedTokenAddress(
    outputTokenMint,
    user,
    getTokenProgram(svm, outputTokenMint),
  );

  const leg = await getJupiterSwapLeg(
    route.poolType ?? "dammV2",
    svm,
    route.swapPool,
    user,
    userTokenIn,
    userTokenOut,
    inputTokenMint,
  );
  const accounts = await getJupRemainingAccounts(
    user,
    userTokenIn,
    userTokenOut,
    outputTokenMint,
    leg,
  );

  return {
    tokenLedgerInstruction: null,
    computeBudgetInstructions: [],
    setupInstructions: await buildSetupInstructions(svm, user, [
      inputTokenMint,
      outputTokenMint,
      ...(route.intermediateMints ?? []),
    ]),
    swapInstruction: toJupiterInstruction(
      JUP_V6_PROGRAM_ADDRESS,
      accounts,
      encodeJupRouteData(inAmount, leg.swapEnum),
    ),
    cleanupInstruction: {
      programId: JUP_V6_PROGRAM_ADDRESS,
      accounts: [],
      data: "",
    },
    otherInstructions: [],
    addressLookupTableAddresses: [],
    prioritizationFeeLamports: 0,
    computeUnitLimit: 0,
    prioritizationType: {
      computeBudget: { microLamports: 0, estimatedMicroLamports: 0 },
    },
    simulationSlot: null,
    dynamicSlippageReport: null,
    simulationError: null,
    addressesByLookupTableAddress: null,
    blockhashWithMetadata: {
      blockhash: [],
      lastValidBlockHeight: 0,
      fetchedAt: { secs_since_epoch: 0, nanos_since_epoch: 0 },
    },
  };
}

export type JupiterMockRoute = {
  outputMint: Address;
  swapPool: Address;
  // Quoted output, either fixed or computed from the requested input amount.
  outAmount: bigint | ((inAmount: bigint) => bigint);
  // Defaults to "dammV2".
  poolType?: JupiterSwapPoolType;
  // Tokens a multi-hop route passes through. The swap itself stays a single leg, but the setup
  // creates the user's token account for each of them, as Jupiter does when a hop needs one.
  intermediateMints?: Address[];
};

// Puts the swap instruction's accounts into a lookup table at `key` and returns them as strings.
function writeSwapLookupTable(
  svm: LiteSVM,
  key: Address,
  accounts: { pubkey: string }[],
): Address[] {
  const addresses = accounts.map((account) => address(account.pubkey));
  setLookupTable(svm, key, addresses);
  return addresses;
}

export function mockJupiterFetch(
  svm: LiteSVM,
  user: Address,
  inputTokenMint: Address,
  routes: JupiterMockRoute[],
): { mock: typeof fetch; restore: () => void } {
  const originalFetch = global.fetch;

  const getOutAmount = (route: JupiterMockRoute, inAmount: bigint): bigint =>
    typeof route.outAmount === "function"
      ? route.outAmount(inAmount)
      : route.outAmount;

  // Like the real API, every swap comes with a lookup table. Each route gets its own table, which
  // holds the swap instruction's accounts and is written into the SVM when the swap is requested.
  const lookupTables = new Map(
    routes.map((route) => [
      route,
      getAddressDecoder().decode(crypto.getRandomValues(new Uint8Array(32))),
    ]),
  );

  const findRoute = (outputMint: string): JupiterMockRoute => {
    const route = routes.find((r) => r.outputMint === outputMint);
    if (!route) {
      throw new Error(`No mock Jupiter route for outputMint ${outputMint}`);
    }
    return route;
  };

  const mock = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = input.toString();

    if (url.includes("/swap/v1/quote")) {
      const urlObj = new URL(url);
      const inAmount = BigInt(urlObj.searchParams.get("amount") || "0");
      const outputMintStr = urlObj.searchParams.get("outputMint")!;
      const route = findRoute(outputMintStr);
      const quote = buildJupiterQuoteResponse(
        inputTokenMint,
        route.outputMint,
        inAmount,
        getOutAmount(route, inAmount),
      );
      return new Response(JSON.stringify(quote), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.includes("/swap/v2/build")) {
      const urlObj = new URL(url);
      const inAmount = BigInt(urlObj.searchParams.get("amount") || "0");
      const taker = address(urlObj.searchParams.get("taker")!);
      const route = findRoute(urlObj.searchParams.get("outputMint")!);
      const buildResponse = await buildJupiterBuildResponse(
        svm,
        route,
        taker,
        inputTokenMint,
        inAmount,
        getOutAmount(route, inAmount),
      );
      const lookupTable = lookupTables.get(route)!;
      // v2 returns the table contents, so the SDK needs no RPC call.
      buildResponse.addressesByLookupTableAddress = {
        [lookupTable]: writeSwapLookupTable(
          svm,
          lookupTable,
          buildResponse.swapInstruction.accounts,
        ),
      };
      return new Response(JSON.stringify(buildResponse), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.includes("/swap/v1/swap-instructions")) {
      const body = JSON.parse((init?.body as string) || "{}");
      const inAmount = BigInt(body.quoteResponse?.inAmount || "0");
      const outputMintStr = body.quoteResponse?.outputMint;
      const route = findRoute(outputMintStr);
      const swapResponse = await buildJupiterSwapInstructionResponse(
        svm,
        route,
        user,
        inputTokenMint,
        inAmount,
      );
      const lookupTable = lookupTables.get(route)!;
      // v1 returns only the table address, so the SDK reads the table from the SVM.
      writeSwapLookupTable(
        svm,
        lookupTable,
        swapResponse.swapInstruction.accounts,
      );
      swapResponse.addressLookupTableAddresses = [lookupTable];
      return new Response(JSON.stringify(swapResponse), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    return originalFetch(input, init as any);
  };

  global.fetch = mock as typeof fetch;

  return {
    mock: mock as typeof fetch,
    restore: () => {
      global.fetch = originalFetch;
    },
  };
}
