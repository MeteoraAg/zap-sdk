import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createNoopSigner,
  generateKeyPairSigner,
  getBase64Decoder,
  getU64Encoder,
  type Address,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import { NATIVE_MINT } from "@meteora-ag/dlmm";
import { LiteSVM } from "litesvm";

import {
  buildJupiterSwapTransaction,
  getJupiterQuote,
  getJupiterSwapInstruction,
  JupiterApiVersion,
  type JupiterBuildResponse,
  type JupiterQueryParams,
  type JupiterQuoteResponse,
  Zap,
} from "../src";
import {
  JUP_V6_PROGRAM_ADDRESS,
  JUP_V6_ROUTE_DISCRIMINATOR,
  JUP_V6_ROUTE_V2_DISCRIMINATOR,
  JUP_V6_ROUTE_WITH_ATTESTATION_DISCRIMINATOR,
  JUP_V6_SHARED_ACCOUNTS_ROUTE_DISCRIMINATOR,
  JUP_V6_SHARED_ACCOUNTS_ROUTE_V2_DISCRIMINATOR,
  JUP_V6_SHARED_ACCOUNTS_ROUTE_WITH_ATTESTATION_DISCRIMINATOR,
} from "../src/constants";
import { createSvmRpc } from "./helpers/rpc";
import { getAssociatedTokenAddress } from "./helpers/token";

afterEach(() => vi.unstubAllGlobals());

it("reports why Jupiter API v1 refuses a swap instruction request", async () => {
  vi.stubGlobal(
    "fetch",
    async () => new Response("Invalid API key", { status: 401 }),
  );

  await expect(
    getJupiterSwapInstruction(
      SYSTEM_PROGRAM_ADDRESS,
      {} as JupiterQuoteResponse,
      { jupiterApiVersion: JupiterApiVersion.V1 },
    ),
  ).rejects.toThrow("Jupiter swap instruction failed (401): Invalid API key");
});

describe.each([JupiterApiVersion.V1, JupiterApiVersion.V2])(
  "a quote of Jupiter API %s",
  (jupiterApiVersion) => {
    const getQuote = (respond: () => Response) => {
      vi.stubGlobal("fetch", async () => respond());
      return getJupiterQuote(
        {
          inputMint: NATIVE_MINT,
          outputMint: SYSTEM_PROGRAM_ADDRESS,
          amount: 1_000n,
          user: SYSTEM_PROGRAM_ADDRESS,
        },
        { jupiterApiVersion },
      );
    };

    it("is null when there is no route", async () => {
      const quote = await getQuote(
        () => new Response('{"error":"No routes found"}', { status: 400 }),
      );
      expect(quote).toBeNull();
    });

    it("throws when the request fails", async () => {
      await expect(
        getQuote(() => new Response("Too many requests", { status: 429 })),
      ).rejects.toThrow("Jupiter quote failed (429): Too many requests");
      await expect(
        getQuote(() => {
          throw new TypeError("fetch failed");
        }),
      ).rejects.toThrow("Jupiter quote failed to fetch");
    });
  },
);

it("requests a v0 swap without attestation unless told otherwise", async () => {
  const fetch = vi.fn(async (_url: string) => new Response("{}"));
  vi.stubGlobal("fetch", fetch);
  const sentParams = async (queryParams?: JupiterQueryParams) => {
    await getJupiterQuote({
      inputMint: NATIVE_MINT,
      outputMint: SYSTEM_PROGRAM_ADDRESS,
      amount: 1_000n,
      user: SYSTEM_PROGRAM_ADDRESS,
      queryParams,
    });
    const { searchParams } = new URL(fetch.mock.lastCall![0]);
    return Object.fromEntries(searchParams);
  };

  expect(await sentParams()).toMatchObject({
    transactionVersion: "0",
    attestFlow: "false",
  });
  expect(await sentParams({ transactionVersion: 1 })).toMatchObject({
    transactionVersion: "1",
    attestFlow: "false",
  });
  expect(await sentParams({ attestFlow: true })).toMatchObject({
    transactionVersion: "0",
    attestFlow: "true",
  });
});

// Account positions of Jupiter's on-chain IDL. tests/fixtures/jupiter.json is from before the attested variants
describe.each([
  {
    name: "route",
    discriminator: JUP_V6_ROUTE_DISCRIMINATOR,
    amountInOffset: 8,
    authority: 1,
    destinations: [3, 4],
  },
  {
    name: "shared_accounts_route",
    discriminator: JUP_V6_SHARED_ACCOUNTS_ROUTE_DISCRIMINATOR,
    amountInOffset: 8,
    authority: 2,
    destinations: [6],
  },
  {
    name: "route_v2",
    discriminator: JUP_V6_ROUTE_V2_DISCRIMINATOR,
    amountInOffset: 8,
    authority: 0,
    destinations: [2, 7],
  },
  {
    name: "shared_accounts_route_v2",
    discriminator: JUP_V6_SHARED_ACCOUNTS_ROUTE_V2_DISCRIMINATOR,
    amountInOffset: 9,
    authority: 1,
    destinations: [5],
  },
  {
    name: "route_with_attestation",
    discriminator: JUP_V6_ROUTE_WITH_ATTESTATION_DISCRIMINATOR,
    amountInOffset: 8,
    authority: 0,
    destinations: [2, 7],
  },
  {
    name: "shared_accounts_route_with_attestation",
    discriminator: JUP_V6_SHARED_ACCOUNTS_ROUTE_WITH_ATTESTATION_DISCRIMINATOR,
    amountInOffset: 9,
    authority: 1,
    destinations: [5],
  },
])("$name", ({ discriminator, amountInOffset, authority, destinations }) => {
  const AMOUNT = 1_000n;
  const rpc = createSvmRpc(new LiteSVM());

  async function buildQuote(
    user: Address,
    outputMint: Address,
    {
      destination = {},
      programId = JUP_V6_PROGRAM_ADDRESS,
      amountIn = AMOUNT,
      tokenProgram = TOKEN_PROGRAM_ADDRESS,
    }: {
      destination?: Record<number, Address>;
      programId?: Address;
      amountIn?: bigint;
      tokenProgram?: Address;
    } = {},
  ) {
    const data = new Uint8Array(amountInOffset + 19);
    data.set(discriminator);
    data.set(getU64Encoder().encode(amountIn), amountInOffset);

    const pubkeys = Array<Address>(12).fill(JUP_V6_PROGRAM_ADDRESS);
    pubkeys[authority] = user;
    pubkeys[destinations[0]] = await getAssociatedTokenAddress(
      outputMint,
      user,
      tokenProgram,
    );
    for (const [index, account] of Object.entries(destination)) {
      pubkeys[Number(index)] = account;
    }

    return {
      inAmount: AMOUNT.toString(),
      setupInstructions: [],
      swapInstruction: {
        programId,
        accounts: pubkeys.map((pubkey) => ({
          pubkey,
          isSigner: pubkey === user,
          isWritable: false,
        })),
        data: getBase64Decoder().decode(data),
      },
      addressesByLookupTableAddress: null,
    } as unknown as JupiterBuildResponse;
  }

  async function buildSwap(...params: Parameters<typeof buildQuote>) {
    const [user, outputMint] = params;
    return buildJupiterSwapTransaction(
      rpc,
      createNoopSigner(user),
      NATIVE_MINT,
      outputMint,
      AMOUNT,
      50,
      await buildQuote(...params),
    );
  }

  it("accepts only a swap that pays the user", async () => {
    const [{ address: user }, { address: mint }, { address: other }] =
      await Promise.all([
        generateKeyPairSigner(),
        generateKeyPairSigner(),
        generateKeyPairSigner(),
      ]);

    await buildSwap(user, mint);
    await buildSwap(user, mint, { tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });

    const otherAccount = await getAssociatedTokenAddress(mint, other);
    for (const index of destinations) {
      await expect(
        buildSwap(user, mint, { destination: { [index]: otherAccount } }),
      ).rejects.toThrow(`Jupiter swap instruction pays ${otherAccount}`);
    }
    await expect(
      buildSwap(user, mint, { programId: SYSTEM_PROGRAM_ADDRESS }),
    ).rejects.toThrow("not Jupiter");
    await expect(
      buildSwap(user, mint, { amountIn: AMOUNT + 1n }),
    ).rejects.toThrow("Jupiter swap instruction swaps 1001");
  });

  const isAttested = [
    JUP_V6_ROUTE_WITH_ATTESTATION_DISCRIMINATOR,
    JUP_V6_SHARED_ACCOUNTS_ROUTE_WITH_ATTESTATION_DISCRIMINATOR,
  ].includes(discriminator);
  it(`is ${isAttested ? "refused" : "accepted"} in a zap out`, async () => {
    const [user, { address: mint }] = await Promise.all([
      generateKeyPairSigner(),
      generateKeyPairSigner(),
    ]);
    const zapOut = new Zap(rpc).zapOutThroughJupiter({
      user,
      inputMint: NATIVE_MINT,
      outputMint: mint,
      inputTokenProgram: TOKEN_PROGRAM_ADDRESS,
      outputTokenProgram: TOKEN_PROGRAM_ADDRESS,
      jupiterSwapResponse: await buildQuote(user.address, mint),
      maxSwapAmount: AMOUNT,
      percentageToZapOut: 100,
    });

    if (isAttested) {
      await expect(zapOut).rejects.toThrow("attested Jupiter swap");
    } else {
      await expect(zapOut).resolves.toBeDefined();
    }
  });
});
