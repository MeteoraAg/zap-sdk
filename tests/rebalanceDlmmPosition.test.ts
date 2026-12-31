import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LiteSVM } from "litesvm";
import { CpAmm } from "@meteora-ag/cp-amm-sdk";
import { NATIVE_MINT } from "@meteora-ag/dlmm";

import { type Address, type KeyPairSigner } from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  startSvm,
  generateKpAndFund,
  sendInstructions,
  sendV0Instructions,
  createSvmRpc,
  createNativeMint,
  createToken,
  mintToken,
  getAssociatedTokenAddress,
  addDlmmSolReward,
  createDammV2Pool,
  getDammV2Pool,
  createSeededDlmmPool,
  createDlmmPositionAndAddLiquidity,
  getDlmmPosition,
  getLbPair,
  swapDlmm,
  rebalanceDlmmPosition,
  mockJupiterFetch,
  DLMM_LIQUIDITY_AMOUNT,
  DLMM_SEED_LIQUIDITY_AMOUNT,
  LAMPORTS_PER_SOL,
  SQRT_PRICE_50A_50B,
} from "./helpers";
import { DlmmDirectSwapQuoteRoute, DlmmSwapType } from "../src/types";

type TokenSide = "X" | "Y";

// Selling X into the pool pushes the price down and leaves the position with excess X,
// which the rebalance swaps back to Y. Selling Y does the mirror image.
const PRICE_MOVES = [
  {
    direction: "down",
    sold: "X" as TokenSide,
    swapType: DlmmSwapType.XToY,
    activeIdMoved: (before: number, after: number) => after < before,
  },
  {
    direction: "up",
    sold: "Y" as TokenSide,
    swapType: DlmmSwapType.YToX,
    activeIdMoved: (before: number, after: number) => after > before,
  },
];

const ROUTES = [
  {
    name: "DLMM pool",
    route: DlmmDirectSwapQuoteRoute.Dlmm,
  },
  {
    name: "Jupiter",
    route: DlmmDirectSwapQuoteRoute.Jupiter,
  },
];

describe("Rebalance DLMM position", () => {
  let svm: LiteSVM;
  let user: KeyPairSigner;
  let admin: KeyPairSigner;
  let tokenXMint: Address;
  let tokenYMint: Address;
  let restoreJupiterFetch: (() => void) | null = null;

  const binDelta = 34;
  const priceMoveAmount = 14_300n * 10n ** 9n;

  afterEach(() => {
    if (restoreJupiterFetch) {
      restoreJupiterFetch();
      restoreJupiterFetch = null;
    }
  });

  beforeEach(async () => {
    svm = startSvm();

    user = await generateKpAndFund(svm);
    admin = await generateKpAndFund(svm);

    tokenXMint = await createToken(svm, admin, admin.address, null);
    tokenYMint = await createToken(svm, admin, admin.address, null);
    await mintToken(svm, admin, tokenXMint, admin, admin.address);
    await mintToken(svm, admin, tokenYMint, admin, admin.address);

    await mintToken(svm, admin, tokenXMint, admin, user.address);
    await mintToken(svm, admin, tokenYMint, admin, user.address);
  });

  function mintOf(side: TokenSide): Address {
    return side === "X" ? tokenXMint : tokenYMint;
  }

  function otherSide(side: TokenSide): TokenSide {
    return side === "X" ? "Y" : "X";
  }

  // Jupiter quotes 1 lamport out, so the balancing swap goes through the DLMM pool.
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

  async function mockJupiterWinning(inputSide: TokenSide) {
    const inputTokenMint = mintOf(inputSide);
    const outputTokenMint = mintOf(otherSide(inputSide));
    const swapPool = await createDammV2Pool({
      svm,
      creator: admin,
      tokenAMint: inputTokenMint,
      tokenBMint: outputTokenMint,
      sqrtPrice: SQRT_PRICE_50A_50B,
    });
    const cpAmm = new CpAmm(createSvmRpc(svm));

    restoreJupiterFetch = mockJupiterFetch(svm, user.address, inputTokenMint, [
      {
        outputMint: outputTokenMint,
        swapPool,
        outAmount: (inAmount) =>
          (cpAmm.getQuote({
            inAmount,
            inputTokenMint,
            slippage: 50,
            poolState: getDammV2Pool(svm, swapPool),
            currentTime: svm.getClock().unixTimestamp,
            currentSlot: svm.getClock().slot,
            tokenADecimal: 9,
            tokenBDecimal: 9,
          }).swapOutAmount *
            105n) /
          100n,
      },
    ]).restore;
  }

  // Moves the price out of the position, rebalances it with the balancing swap on `route`, sends the
  // returned instructions as `transactionType` transactions and checks the position is re-centered.
  async function expectRebalance(
    move: (typeof PRICE_MOVES)[number],
    route: (typeof ROUTES)[number],
    transactionType: "v0" | "legacy",
  ) {
    const lbPair = await createSeededDlmmPool(
      svm,
      admin,
      tokenXMint,
      tokenYMint,
    );
    const { position } = await createDlmmPositionAndAddLiquidity(
      svm,
      user,
      lbPair,
      DLMM_LIQUIDITY_AMOUNT,
      DLMM_LIQUIDITY_AMOUNT,
    );
    const { activeId: initialActiveId } = getLbPair(svm, lbPair);

    await swapDlmm(svm, admin, lbPair, mintOf(move.sold), priceMoveAmount);
    const { activeId } = getLbPair(svm, lbPair);
    expect(move.activeIdMoved(initialActiveId, activeId)).toBe(true);

    if (route.route === DlmmDirectSwapQuoteRoute.Dlmm) {
      mockJupiterLosing(move.sold);
    } else {
      await mockJupiterWinning(move.sold);
    }

    const result = await rebalanceDlmmPosition(svm, user, lbPair, position, {
      minDeltaId: -binDelta,
      maxDeltaId: binDelta,
    });

    expect(result.estimate.result.swapType).toBe(move.swapType);
    expect(result.estimate.result.quote?.route).toBe(route.route);

    // The zap-in instruction uses about 462k compute units, so give every transaction the maximum.
    if (transactionType === "legacy") {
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

    const { positionData } = await getDlmmPosition(svm, lbPair, position);
    expect(positionData.owner).toBe(user.address);
    expect(positionData.lowerBinId).toBe(activeId - binDelta);
    expect(positionData.upperBinId).toBe(activeId + binDelta);
    expect(positionData.totalXAmountExcludeTransferFee > 0n).toBe(true);
    expect(positionData.totalYAmountExcludeTransferFee > 0n).toBe(true);
  }

  for (const move of PRICE_MOVES) {
    for (const route of ROUTES) {
      it(`rebalance - price moves ${move.direction}, re-center with balancing swap via ${route.name}`, async () => {
        await expectRebalance(move, route, "v0");
      });
    }
  }

  it("unwraps a reward paid in SOL", async () => {
    createNativeMint(svm);
    const lbPair = await createSeededDlmmPool(
      svm,
      admin,
      tokenXMint,
      tokenYMint,
    );
    const { position } = await createDlmmPositionAndAddLiquidity(
      svm,
      user,
      lbPair,
      DLMM_SEED_LIQUIDITY_AMOUNT,
      DLMM_SEED_LIQUIDITY_AMOUNT,
    );
    await addDlmmSolReward(svm, admin, lbPair, 10n * LAMPORTS_PER_SOL);
    mockJupiterLosing("X");

    const lamports = svm.getBalance(user.address) ?? 0n;
    const result = await rebalanceDlmmPosition(svm, user, lbPair, position, {
      minDeltaId: -binDelta,
      maxDeltaId: binDelta,
    });
    await sendV0Instructions(
      svm,
      result.instructions,
      result.addressesByLookupTableAddress,
      user,
      1_400_000,
    );

    const wrappedSolAccount = await getAssociatedTokenAddress(
      NATIVE_MINT,
      user.address,
    );
    expect(svm.getAccount(wrappedSolAccount).exists).toBe(false);
    expect(svm.getBalance(user.address)).toBeGreaterThan(
      lamports + LAMPORTS_PER_SOL,
    );
  });

  // The instructions must also work for a client that sends legacy transactions without lookup tables.
  it(`rebalance - price moves ${PRICE_MOVES[0].direction}, balancing swap via ${ROUTES[0].name}, sent as legacy transactions`, async () => {
    await expectRebalance(PRICE_MOVES[0], ROUTES[0], "legacy");
  });
});
