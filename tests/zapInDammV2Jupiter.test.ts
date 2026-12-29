import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  generateKeyPairSigner,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { derivePositionAddress } from "@meteora-ag/cp-amm-sdk";
import { LiteSVM } from "litesvm";

import {
  createDammV2Pool,
  createDammV2PoolWithConfig,
  createPosition,
  createSvmRpc,
  createToken,
  generateKpAndFund,
  getAssociatedTokenAddress,
  getDammV2Pool,
  getDammV2Position,
  mintToken,
  mockJupiterFetch,
  removeLiquidity,
  sendV0Instructions,
  signAndSendTransaction,
  startSvm,
  transferPositionNft,
  zapInDammV2Indirect,
} from "./helpers";
import { getJupiterQuote, Zap, type ZapInstructionsResponse } from "../src";

const ONE_TOKEN = 1_000_000_000n;

describe("Zap in DAMM V2 with swaps through Jupiter", () => {
  let svm: LiteSVM;
  let user: KeyPairSigner;
  let admin: KeyPairSigner;
  let tokenAMint: Address;
  let tokenBMint: Address;
  let tokenCMint: Address;
  let restoreJupiterFetch: () => void;

  beforeEach(async () => {
    svm = startSvm();
    user = await generateKpAndFund(svm);
    admin = await generateKpAndFund(svm);
    [tokenAMint, tokenBMint, tokenCMint] = await Promise.all(
      [0, 1, 2].map(() => createToken(svm, admin, admin.address, null)),
    );
    for (const mint of [tokenAMint, tokenBMint, tokenCMint]) {
      await mintToken(svm, admin, mint, admin, admin.address);
      await mintToken(svm, admin, mint, admin, user.address);
    }
  });

  afterEach(() => restoreJupiterFetch());

  // A pool at a price of 1 for each output, which returns 99% of what goes in.
  async function mockJupiter(inputTokenMint: Address, outputMints: Address[]) {
    const routes = [];
    for (const [i, outputMint] of outputMints.entries()) {
      routes.push({
        outputMint,
        swapPool: await createDammV2PoolWithConfig({
          svm,
          creator: admin,
          tokenAMint: inputTokenMint,
          tokenBMint: outputMint,
          configIndex: BigInt(i),
        }),
        outAmount: (inAmount: bigint) => (inAmount * 99n) / 100n,
      });
    }
    restoreJupiterFetch = mockJupiterFetch(
      svm,
      user.address,
      inputTokenMint,
      routes,
    ).restore;
  }

  const quoteOneToken = (inputMint: Address, outputMint: Address) =>
    getJupiterQuote({
      inputMint,
      outputMint,
      amount: ONE_TOKEN,
      user: user.address,
    });

  async function createEmptyPool(): Promise<Address> {
    const positionNftMint = await generateKeyPairSigner();
    const pool = await createDammV2Pool({
      svm,
      creator: admin,
      tokenAMint,
      tokenBMint,
      positionNftMint,
    });
    const instruction = await removeLiquidity(
      svm,
      admin,
      pool,
      await derivePositionAddress(positionNftMint.address),
      await getAssociatedTokenAddress(tokenAMint, admin.address),
      await getAssociatedTokenAddress(tokenBMint, admin.address),
    );
    await signAndSendTransaction(svm, [instruction], admin);
    expect(getDammV2Pool(svm, pool).liquidity).toBe(0n);
    return pool;
  }

  const send = (result: ZapInstructionsResponse) =>
    sendV0Instructions(
      svm,
      result.instructions,
      result.addressesByLookupTableAddress,
      user,
      1_400_000,
    );

  async function zapInIndirect(pool: Address, positionNftMint: Address) {
    await mockJupiter(tokenCMint, [tokenAMint, tokenBMint]);
    await send(
      await zapInDammV2Indirect(
        svm,
        user,
        tokenCMint,
        pool,
        positionNftMint,
        ONE_TOKEN,
        await quoteOneToken(tokenCMint, tokenAMint),
        await quoteOneToken(tokenCMint, tokenBMint),
      ),
    );
  }

  it("zap in direct into a pool without liquidity", async () => {
    const pool = await createEmptyPool();
    const { position, positionNftMint } = await createPosition(svm, user, pool);
    await mockJupiter(tokenAMint, [tokenBMint]);

    const zap = new Zap(createSvmRpc(svm));
    const params = await zap.getZapInDammV2DirectPoolParams({
      user,
      inputTokenMint: tokenAMint,
      amountIn: ONE_TOKEN,
      pool,
      positionNftMint,
      maxSqrtPriceChangeBps: 1000,
      maxTransferAmountExtendPercentage: 20,
      slippageBps: 300,
      dammV2Quote: null,
      jupiterQuote: await quoteOneToken(tokenAMint, tokenBMint),
    });
    await send(await zap.buildZapInDammV2Transaction(params));

    // The price of the pool is 1, in the middle of its range
    expect(
      Number(params.swapInEstimate.inAmount) / Number(ONE_TOKEN),
    ).toBeCloseTo(0.5, 1);
    expect(getDammV2Position(svm, position).unlockedLiquidity > 0n).toBe(true);
  });

  it("zap in indirect into a pool without liquidity", async () => {
    const pool = await createEmptyPool();
    const { position, positionNftMint } = await createPosition(svm, user, pool);

    await zapInIndirect(pool, positionNftMint);

    expect(getDammV2Position(svm, position).unlockedLiquidity > 0n).toBe(true);
  });

  it("zap in indirect into a position whose NFT was transferred to the user", async () => {
    const pool = await createDammV2Pool({
      svm,
      creator: admin,
      tokenAMint,
      tokenBMint,
    });
    const { position, positionNftMint } = await createPosition(
      svm,
      admin,
      pool,
    );
    await transferPositionNft(svm, admin, positionNftMint, user.address);

    await zapInIndirect(pool, positionNftMint);

    expect(getDammV2Position(svm, position).unlockedLiquidity > 0n).toBe(true);
  });
});
