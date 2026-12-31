import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LiteSVM } from "litesvm";
import { CpAmm } from "@meteora-ag/cp-amm-sdk";
import {
  StrategyType,
  buildLiquidityShape,
  findNftAccount,
} from "@meteora-ag/dlmm-pro-sdk";

import { type Address, type KeyPairSigner } from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  startSvm,
  generateKpAndFund,
  sendInstructions,
  sendV0Instructions,
  createSvmRpc,
  createToken,
  createTransferFeeToken,
  mintToken,
  getTokenBalance,
  getTokenProgram,
  createDammV2Pool,
  getDammV2Pool,
  createSeededDlmmProPool,
  getDlmmProPool,
  getDlmmProPositionRanges,
  zapInDlmmProDirect,
  zapInDlmmProIndirect,
  mockJupiterFetch,
  DLMM_PRO_TICK_SPACING,
  SQRT_PRICE_50A_50B,
  getAssociatedTokenAddress,
} from "./helpers";
import {
  DlmmProDirectSwapQuoteRoute,
  DlmmSwapType,
  type ZapConfig,
  ZapInstructionsResponse,
} from "../src/types";
import type {
  DlmmProLeftoverParameters,
  DlmmProPositionRangeParameters,
} from "../src";

type TokenSide = "X" | "Y";

// The pool starts at tick 0. A Curve shape around it takes both tokens, as one range per tick
// from -8 to 9 whose weights rise from 1 at the edges to 9 at the price.
const TWO_SIDED_RANGES = buildLiquidityShape({
  strategy: StrategyType.Curve,
  minTickId: -8,
  maxTickId: 8,
  tickSpacing: DLMM_PRO_TICK_SPACING,
  currentTickId: 0,
}).ranges;
// A range above the price takes only token X.
const TOKEN_X_RANGES: DlmmProPositionRangeParameters[] = [
  { tickLowerId: 10, tickUpperId: 30, weight: 1 },
];
// Relative inner bounds are a distance from the pool tick at execution. At 150 ticks they land in
// tick arrays that neither the shape nor the outer bounds touch.
const LEFTOVER: DlmmProLeftoverParameters = {
  rangeX: { innerTickId: 150, outerTickId: 300 },
  rangeY: { innerTickId: 150, outerTickId: -300 },
  isInnerTickRelative: true,
};

describe("Zap in DLMM Pro", () => {
  let svm: LiteSVM;
  let user: KeyPairSigner;
  let admin: KeyPairSigner;
  let tokenXMint: Address;
  let tokenYMint: Address;
  let tokenCMint: Address;
  let pool: Address;
  let restoreJupiterFetch: (() => void) | null = null;

  const zapInAmount = 1000000000n;
  const SMALL_AMOUNT = 1000n;
  // The seeded pool takes about 64_000_000_000_000 of a token before its liquidity ends
  const MORE_THAN_POOL_TAKES = 200_000_000_000_000n;

  afterEach(() => {
    if (restoreJupiterFetch) {
      restoreJupiterFetch();
      restoreJupiterFetch = null;
    }
  });

  beforeEach(() => setUp(() => createToken(svm, admin, admin.address, null)));

  async function setUp(createPoolToken: () => Promise<Address>) {
    svm = startSvm();

    user = await generateKpAndFund(svm);
    admin = await generateKpAndFund(svm);

    tokenXMint = await createPoolToken();
    tokenYMint = await createPoolToken();
    tokenCMint = await createToken(svm, admin, admin.address, null);
    for (const mint of [tokenXMint, tokenYMint, tokenCMint]) {
      const tokenProgram = getTokenProgram(svm, mint);
      await mintToken(svm, admin, mint, admin, admin.address, tokenProgram);
      await mintToken(svm, admin, mint, admin, user.address, tokenProgram);
    }

    pool = await createSeededDlmmProPool(svm, admin, tokenXMint, tokenYMint);
  }

  function mintOf(side: TokenSide): Address {
    return side === "X" ? tokenXMint : tokenYMint;
  }

  function otherSide(side: TokenSide): TokenSide {
    return side === "X" ? "Y" : "X";
  }

  async function userBalance(mint: Address): Promise<bigint> {
    return getTokenBalance(
      svm,
      await getAssociatedTokenAddress(mint, user.address),
    );
  }

  // One DAMM V2 pool per output token stands in for the Jupiter route to it. `quoteMultiplier`
  // scales the quote against what the pool pays.
  async function mockJupiterRoutes(
    inputTokenMint: Address,
    outputTokenMints: Address[],
    quoteMultiplier = 1,
  ) {
    const cpAmm = new CpAmm(createSvmRpc(svm));
    const routes = [];
    for (const outputMint of outputTokenMints) {
      const swapPool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint: inputTokenMint,
        tokenBMint: outputMint,
        sqrtPrice: SQRT_PRICE_50A_50B,
      });
      routes.push({
        outputMint,
        swapPool,
        outAmount: (inAmount: bigint) =>
          cpAmm.getQuote({
            inAmount,
            inputTokenMint,
            slippage: 50,
            poolState: getDammV2Pool(svm, swapPool),
            currentTime: svm.getClock().unixTimestamp,
            currentSlot: svm.getClock().slot,
            tokenADecimal: 9,
            tokenBDecimal: 9,
          }).swapOutAmount * BigInt(quoteMultiplier),
      });
    }
    restoreJupiterFetch = mockJupiterFetch(
      svm,
      user.address,
      inputTokenMint,
      routes,
    ).restore;
  }

  // Jupiter quotes 1 lamport out, so the DLMM Pro pool always wins the direct swap route.
  function mockJupiterLosing(inputSide: TokenSide) {
    restoreJupiterFetch = mockJupiterFetch(
      svm,
      user.address,
      mintOf(inputSide),
      [
        {
          outputMint: mintOf(otherSide(inputSide)),
          swapPool: SYSTEM_PROGRAM_ADDRESS,
          outAmount: 1n,
        },
      ],
    ).restore;
  }

  // Moves the pool price off tick 0 into `range` by a swap of a few units.
  async function movePoolPriceInto({ tickLowerId }: { tickLowerId: number }) {
    const inputSide = tickLowerId < 0 ? "X" : "Y";
    mockJupiterLosing(inputSide);
    const result = await zapInDlmmProDirect(
      svm,
      admin,
      mintOf(inputSide),
      pool,
      1_000n,
      [
        inputSide === "X"
          ? { tickLowerId: -60, tickUpperId: -40, weight: 1 }
          : { tickLowerId: 40, tickUpperId: 60, weight: 1 },
      ],
    );
    await sendV0Instructions(
      svm,
      result.instructions,
      result.addressesByLookupTableAddress,
      admin,
      1_400_000,
    );
    restoreJupiterFetch?.();
  }

  // Send the zap-in instructions packed into as few v0 transactions as fit, each with the maximum
  // compute limit. `legacy` sends legacy transactions instead, without the lookup tables.
  async function sendZapIn(
    result: { nftMint: KeyPairSigner } & ZapInstructionsResponse,
    { legacy = false }: { legacy?: boolean } = {},
  ) {
    if (legacy) {
      await sendInstructions(svm, result.instructions, user, 1_400_000);
    } else {
      await sendV0Instructions(
        svm,
        result.instructions,
        result.addressesByLookupTableAddress,
        user,
        1_400_000,
      );
    }
  }

  // The position is the user's, and its first ranges are `ranges`, each with liquidity in
  // proportion to its weight. Returns the multiplier and any range opened after them.
  async function expectPosition(
    nftMint: Address,
    ranges: DlmmProPositionRangeParameters[],
  ) {
    expect(
      getTokenBalance(svm, await findNftAccount(nftMint, user.address)),
    ).toBe(1n);

    const positions = await getDlmmProPositionRanges(svm, nftMint);
    const multiplier =
      positions[0].unlockedLiquidity / BigInt(ranges[0].weight);
    expect(multiplier > 0n).toBe(true);
    ranges.forEach((range, i) => {
      expect(positions[i].tickLowerId).toBe(range.tickLowerId);
      expect(positions[i].tickUpperId).toBe(range.tickUpperId);
      expect(positions[i].unlockedLiquidity.toString()).toBe(
        (multiplier * BigInt(range.weight)).toString(),
      );
    });
    return { multiplier, leftoverRanges: positions.slice(ranges.length) };
  }

  describe("direct", () => {
    // Zaps `amountIn` of `inputSide` into the two-sided shape, swapping through the pool itself.
    async function expectTwoSidedZapIn(
      inputSide: TokenSide,
      {
        legacy = false,
        amountIn = zapInAmount,
        config,
      }: { legacy?: boolean; amountIn?: bigint; config?: ZapConfig } = {},
    ) {
      mockJupiterLosing(inputSide);
      const inputMint = mintOf(inputSide);
      const outputMint = mintOf(otherSide(inputSide));
      const preInput = await userBalance(inputMint);
      const preOutput = await userBalance(outputMint);

      // The swap is the only one on the pool, so the zap in reaches exactly the estimate.
      const result = await zapInDlmmProDirect(
        svm,
        user,
        inputMint,
        pool,
        amountIn,
        TWO_SIDED_RANGES,
        { getMinMultiplier: (multiplier) => multiplier },
        config,
      );
      const estimate = result.estimate.result;

      expect(estimate.quote?.route).toBe(DlmmProDirectSwapQuoteRoute.DlmmPro);

      await sendZapIn(result, { legacy });

      const { multiplier, leftoverRanges } = await expectPosition(
        result.nftMint.address,
        TWO_SIDED_RANGES,
      );
      expect(multiplier.toString()).toBe(estimate.multiplier.toString());
      expect(leftoverRanges).toHaveLength(0);
      expect((await getDlmmProPool(svm, pool)).tickCurrentId).toBe(
        estimate.currentTickId,
      );

      // The swap is sized so that neither token is left over, up to 0.01% of the input.
      const tolerance = amountIn / 10_000n;
      const unusedInput =
        amountIn - (preInput - (await userBalance(inputMint)));
      const unusedOutput = (await userBalance(outputMint)) - preOutput;
      expect(unusedInput >= 0n && unusedInput < tolerance).toBe(true);
      expect(unusedOutput >= 0n && unusedOutput < tolerance).toBe(true);

      return estimate;
    }

    for (const inputSide of ["X", "Y"] as const) {
      it(`zap in direct - token${inputSide} into a two-sided position`, async () => {
        await expectTwoSidedZapIn(inputSide);
      });
    }

    // Half of the input swapped at once would push the pool price out of the shape, which would
    // then take none of the swap output. The swap is sized at the price it moves the pool to.
    it("zap in direct - tokenX into a two-sided position, with a swap that moves the pool price", async () => {
      const estimate = await expectTwoSidedZapIn("X", {
        amountIn: 50000000000000n,
      });

      const { tickLowerId } = TWO_SIDED_RANGES[0];
      expect(estimate.currentTickId).toBeGreaterThanOrEqual(tickLowerId);
      expect(estimate.currentTickId).toBeLessThanOrEqual(-2);
    });

    it("zap in direct - tokenX into a two-sided position, when the pool cannot take half of the input", async () => {
      await expectTwoSidedZapIn("X", {
        amountIn: MORE_THAN_POOL_TAKES,
        config: { disableJupiter: true },
      });
    });

    it("zap in direct - tokenX into a single-sided tokenY position fails when the pool cannot take all of the input", async () => {
      await expect(
        zapInDlmmProDirect(
          svm,
          user,
          tokenXMint,
          pool,
          MORE_THAN_POOL_TAKES,
          [{ tickLowerId: -30, tickUpperId: -10, weight: 1 }],
          {},
          { disableJupiter: true },
        ),
      ).rejects.toThrow("Failed to get swap quote for direct swap (X to Y)");
    });

    // The instructions must also work for a client that sends legacy transactions without lookup tables.
    it("zap in direct - tokenX into a two-sided position, sent as legacy transactions", async () => {
      await expectTwoSidedZapIn("X", { legacy: true });
    });

    it("zap in direct - tokenX into a single-sided tokenX position", async () => {
      mockJupiterLosing("X");
      const preX = await userBalance(tokenXMint);
      const preY = await userBalance(tokenYMint);

      const result = await zapInDlmmProDirect(
        svm,
        user,
        tokenXMint,
        pool,
        zapInAmount,
        TOKEN_X_RANGES,
      );

      expect(result.estimate.result.swapType).toBe(DlmmSwapType.NoSwap);

      await sendZapIn(result);

      await expectPosition(result.nftMint.address, TOKEN_X_RANGES);
      expect((await userBalance(tokenYMint)) === preY).toBe(true);
      const spent = preX - (await userBalance(tokenXMint));
      expect(spent <= zapInAmount).toBe(true);
      expect(spent > zapInAmount - 10n).toBe(true);
    });

    it("zap in direct - tokenY into a single-sided tokenX position (cross-side via the pool)", async () => {
      mockJupiterLosing("Y");
      const preX = await userBalance(tokenXMint);
      const preY = await userBalance(tokenYMint);

      const result = await zapInDlmmProDirect(
        svm,
        user,
        tokenYMint,
        pool,
        zapInAmount,
        TOKEN_X_RANGES,
        { getMinMultiplier: (multiplier) => multiplier },
      );

      expect(result.estimate.result.swapAmount === zapInAmount).toBe(true);

      await sendZapIn(result);

      // The whole input is swapped exact-in and none of it is deposited directly.
      await expectPosition(result.nftMint.address, TOKEN_X_RANGES);
      expect(preY - (await userBalance(tokenYMint)) === zapInAmount).toBe(true);
      const unusedX = (await userBalance(tokenXMint)) - preX;
      expect(unusedX >= 0n && unusedX < 10n).toBe(true);
    });

    // The pool price is just inside the range, which takes almost all of one token and almost none
    // of the other. The little it takes of the other must still cover what the deposit rounds up.
    for (const route of [
      DlmmProDirectSwapQuoteRoute.DlmmPro,
      DlmmProDirectSwapQuoteRoute.Jupiter,
    ]) {
      for (const inputSide of ["X", "Y"] as const) {
        for (const range of [
          { tickLowerId: -30, tickUpperId: 0 },
          { tickLowerId: 0, tickUpperId: 30 },
        ]) {
          it(`zap in direct - a small amount of token${inputSide} through ${DlmmProDirectSwapQuoteRoute[route]} into ${range.tickLowerId}..${range.tickUpperId} at the pool price`, async () => {
            await movePoolPriceInto(range);
            if (route === DlmmProDirectSwapQuoteRoute.DlmmPro) {
              mockJupiterLosing(inputSide);
            } else {
              await mockJupiterRoutes(
                mintOf(inputSide),
                [mintOf(otherSide(inputSide))],
                2,
              );
            }
            const ranges = [{ ...range, weight: 1 }];
            const result = await zapInDlmmProDirect(
              svm,
              user,
              mintOf(inputSide),
              pool,
              SMALL_AMOUNT,
              ranges,
            );
            expect(result.estimate.result.quote?.route).toBe(route);
            await sendZapIn(result);

            await expectPosition(result.nftMint.address, ranges);
          });
        }
      }
    }

    it("zap in direct - swaps with a slippage of a fraction of a basis point", async () => {
      mockJupiterLosing("X");

      const result = await zapInDlmmProDirect(
        svm,
        user,
        tokenXMint,
        pool,
        zapInAmount,
        TWO_SIDED_RANGES,
        { swapSlippageBps: 12.5 },
      );
      await sendZapIn(result);

      await expectPosition(result.nftMint.address, TWO_SIDED_RANGES);
    });

    for (const { name, ranges, leftover } of [
      {
        name: "range",
        ranges: [{ tickLowerId: -80000, tickUpperId: 80000, weight: 1 }],
      },
      {
        name: "leftover range",
        ranges: TWO_SIDED_RANGES,
        leftover: {
          rangeX: { innerTickId: 0, outerTickId: 80000 },
          rangeY: { innerTickId: 0, outerTickId: -80000 },
          isInnerTickRelative: true,
        },
      },
    ]) {
      it(`zap in direct - with a ${name} past the pool's own bitmap creates the bitmap extension`, async () => {
        mockJupiterLosing("X");

        const result = await zapInDlmmProDirect(
          svm,
          user,
          tokenXMint,
          pool,
          zapInAmount,
          ranges,
          { leftover },
        );
        await sendZapIn(result);

        await expectPosition(result.nftMint.address, ranges);
        const { isBitmapExtensionInitialized } = await getDlmmProPool(
          svm,
          pool,
        );
        expect(isBitmapExtensionInitialized).toBe(1);
      });
    }

    // Jupiter quotes twice what its route pays, so it wins over the pool and the swap is sized too
    // small: token Y runs out first and half of the token X kept for the shape is left over.
    describe("via Jupiter", () => {
      async function zapInTokenX(leftover?: DlmmProLeftoverParameters) {
        await mockJupiterRoutes(tokenXMint, [tokenYMint], 2);
        const preX = await userBalance(tokenXMint);

        const result = await zapInDlmmProDirect(
          svm,
          user,
          tokenXMint,
          pool,
          zapInAmount,
          TWO_SIDED_RANGES,
          { leftover },
        );

        expect(result.estimate.result.quote?.route).toBe(
          DlmmProDirectSwapQuoteRoute.Jupiter,
        );

        await sendZapIn(result);

        const { multiplier, leftoverRanges } = await expectPosition(
          result.nftMint.address,
          TWO_SIDED_RANGES,
        );
        expect(multiplier < result.estimate.result.multiplier).toBe(true);

        return {
          leftoverRanges,
          unusedX: zapInAmount - (preX - (await userBalance(tokenXMint))),
        };
      }

      it("zap in direct - the leftover stays with the user", async () => {
        const { leftoverRanges, unusedX } = await zapInTokenX();

        expect(leftoverRanges).toHaveLength(0);
        expect(unusedX > zapInAmount / 4n).toBe(true);
      });

      it("zap in direct - the leftover goes into its single-sided range", async () => {
        const { leftoverRanges, unusedX } = await zapInTokenX(LEFTOVER);

        // Only the token X range is opened, 150 ticks from the first tick above the pool tick.
        expect(leftoverRanges).toHaveLength(1);
        expect(leftoverRanges[0].tickLowerId).toBe(151);
        expect(leftoverRanges[0].tickUpperId).toBe(LEFTOVER.rangeX.outerTickId);
        expect(leftoverRanges[0].unlockedLiquidity > 0n).toBe(true);

        // All of the input is swapped or deposited, up to rounding.
        expect(unusedX >= 0n && unusedX < 100n).toBe(true);
      });
    });
  });

  describe("indirect", () => {
    it("zap in indirect - tokenC into a two-sided position (proportional split)", async () => {
      await mockJupiterRoutes(tokenCMint, [tokenXMint, tokenYMint]);
      const preX = await userBalance(tokenXMint);
      const preY = await userBalance(tokenYMint);
      const preC = await userBalance(tokenCMint);

      const result = await zapInDlmmProIndirect(
        svm,
        user,
        tokenCMint,
        pool,
        zapInAmount,
        TWO_SIDED_RANGES,
        { getMinMultiplier: (multiplier) => (multiplier * 99n) / 100n },
      );

      const { swapAmountToX, swapAmountToY, postSwapX, postSwapY } =
        result.estimate.result;
      expect(swapAmountToX > 0n && swapAmountToY > 0n).toBe(true);
      expect(swapAmountToX + swapAmountToY === zapInAmount).toBe(true);

      await sendZapIn(result);

      await expectPosition(result.nftMint.address, TWO_SIDED_RANGES);
      expect(preC - (await userBalance(tokenCMint)) === zapInAmount).toBe(true);

      // The split leaves neither output over, up to 0.01% of it.
      const unusedX = (await userBalance(tokenXMint)) - preX;
      const unusedY = (await userBalance(tokenYMint)) - preY;
      expect(unusedX >= 0n && unusedX < postSwapX / 10_000n).toBe(true);
      expect(unusedY >= 0n && unusedY < postSwapY / 10_000n).toBe(true);
    });

    for (const feeBps of [0, 100]) {
      for (const range of [
        { tickLowerId: -30, tickUpperId: 0 },
        { tickLowerId: 0, tickUpperId: 30 },
      ]) {
        it(`zap in indirect - a small amount of tokenC into ${range.tickLowerId}..${range.tickUpperId} at the pool price, with a transfer fee of ${feeBps} bps`, async () => {
          await setUp(() => createTransferFeeToken(svm, admin, feeBps));
          await movePoolPriceInto(range);
          await mockJupiterRoutes(tokenCMint, [tokenXMint, tokenYMint]);
          const ranges = [{ ...range, weight: 1 }];
          const result = await zapInDlmmProIndirect(
            svm,
            user,
            tokenCMint,
            pool,
            SMALL_AMOUNT,
            ranges,
          );
          await sendZapIn(result);

          await expectPosition(result.nftMint.address, ranges);
        });
      }
    }

    it("zap in indirect - tokenC into a single-sided tokenX position", async () => {
      await mockJupiterRoutes(tokenCMint, [tokenXMint]);
      const preY = await userBalance(tokenYMint);

      const result = await zapInDlmmProIndirect(
        svm,
        user,
        tokenCMint,
        pool,
        zapInAmount,
        TOKEN_X_RANGES,
      );

      expect(result.estimate.result.swapAmountToX === zapInAmount).toBe(true);
      expect(result.estimate.result.swapToY).toBeNull();

      await sendZapIn(result);

      await expectPosition(result.nftMint.address, TOKEN_X_RANGES);
      expect((await userBalance(tokenYMint)) === preY).toBe(true);
    });
  });
});
