import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  generateKeyPairSigner,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { derivePositionAddress } from "@meteora-ag/cp-amm-sdk";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { LiteSVM } from "litesvm";

import {
  createDammV2Pool,
  createDammV2PoolWithConfig,
  createPosition,
  createSvmRpc,
  createToken,
  createTransferFeeToken,
  generateKpAndFund,
  getAssociatedTokenAddress,
  getDammV2Pool,
  getDammV2Position,
  getTokenBalance,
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
const Q64 = 1n << 64n;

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

  async function createEmptyPool(sqrtPrice: bigint): Promise<Address> {
    const positionNftMint = await generateKeyPairSigner();
    const pool = await createDammV2Pool({
      svm,
      creator: admin,
      tokenAMint,
      tokenBMint,
      sqrtPrice,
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

  /** Returns the amount that the zap swaps through Jupiter. */
  async function zapInDirect(
    pool: Address,
    positionNftMint: Address,
    inputTokenMint: Address,
    outputMint: Address,
  ): Promise<bigint> {
    await mockJupiter(inputTokenMint, [outputMint]);
    const zap = new Zap(createSvmRpc(svm));
    const params = await zap.getZapInDammV2DirectPoolParams({
      user,
      inputTokenMint,
      amountIn: ONE_TOKEN,
      pool,
      positionNftMint,
      maxSqrtPriceChangeBps: 1000,
      maxTransferAmountExtendPercentage: 20,
      slippageBps: 300,
      dammV2Quote: null,
      jupiterQuote: await quoteOneToken(inputTokenMint, outputMint),
    });
    await send(await zap.buildZapInDammV2Transaction(params));
    return params.swapInEstimate.inAmount;
  }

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

  // Jupiter gives 0.99 token B for a token A, and the deposit takes both at the price of the pool.
  describe.each([
    { price: 0.25, sqrtPrice: Q64 / 2n, swappedShare: 0.2 },
    { price: 1, sqrtPrice: Q64, swappedShare: 0.5 },
    { price: 4, sqrtPrice: Q64 * 2n, swappedShare: 0.8 },
  ])(
    "a pool without liquidity at a price of $price",
    ({ sqrtPrice, swappedShare }) => {
      it("zap in direct", async () => {
        const pool = await createEmptyPool(sqrtPrice);
        const { position, positionNftMint } = await createPosition(
          svm,
          user,
          pool,
        );

        const swapped = await zapInDirect(
          pool,
          positionNftMint,
          tokenAMint,
          tokenBMint,
        );

        expect(Number(swapped) / Number(ONE_TOKEN)).toBeCloseTo(
          swappedShare,
          1,
        );
        expect(getDammV2Position(svm, position).unlockedLiquidity > 0n).toBe(
          true,
        );
      });

      it("zap in indirect", async () => {
        const pool = await createEmptyPool(sqrtPrice);
        const { position, positionNftMint } = await createPosition(
          svm,
          user,
          pool,
        );

        await zapInIndirect(pool, positionNftMint);

        expect(getDammV2Position(svm, position).unlockedLiquidity > 0n).toBe(
          true,
        );
      });
    },
  );

  describe.each([0, 100])("with a transfer fee of %i bps", (feeBps) => {
    beforeEach(async () => {
      tokenAMint = await createTransferFeeToken(svm, admin, feeBps);
      tokenBMint = await createTransferFeeToken(svm, admin, feeBps);
      for (const mint of [tokenAMint, tokenBMint]) {
        const tokenProgram = TOKEN_2022_PROGRAM_ADDRESS;
        await mintToken(svm, admin, mint, admin, admin.address, tokenProgram);
        await mintToken(svm, admin, mint, admin, user.address, tokenProgram);
      }
    });

    it.each([
      { from: "token A", end: "lower" },
      { from: "token B", end: "lower" },
      { from: "another token", end: "lower" },
      { from: "token A", end: "upper" },
      { from: "token B", end: "upper" },
      { from: "another token", end: "upper" },
    ])(
      "zap in from $from into a pool with a price next to the $end end of its range",
      async ({ from, end }) => {
        const isLowerEnd = end === "lower";
        const [sqrtMinPrice, sqrtMaxPrice] = [Q64 / 2n, Q64 * 2n];
        const pool = await createDammV2Pool({
          svm,
          creator: admin,
          tokenAMint,
          tokenBMint,
          sqrtMinPrice,
          sqrtMaxPrice,
          sqrtPrice: isLowerEnd ? sqrtMinPrice + 1n : sqrtMaxPrice - 1n,
        });
        const { positionNftMint } = await createPosition(svm, user, pool);
        // The token that the pool takes almost the whole deposit in
        const { tokenAVault, tokenBVault } = getDammV2Pool(svm, pool);
        const vault = isLowerEnd ? tokenAVault : tokenBVault;
        const balanceBefore = getTokenBalance(svm, vault);

        if (from === "another token") {
          await zapInIndirect(pool, positionNftMint);
        } else {
          const mints = [tokenAMint, tokenBMint];
          const [inputTokenMint, outputMint] =
            from === "token A" ? mints : mints.reverse();
          await zapInDirect(pool, positionNftMint, inputTokenMint, outputMint);
        }

        const deposited = getTokenBalance(svm, vault) - balanceBefore;
        expect(deposited > (ONE_TOKEN * 9n) / 10n).toBe(true);
      },
    );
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
