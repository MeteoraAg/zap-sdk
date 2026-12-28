import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LiteSVM } from "litesvm";
import { CpAmm } from "@meteora-ag/cp-amm-sdk";

import { type Address, type KeyPairSigner } from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  startSvm,
  generateKpAndFund,
  sendInstructions,
  sendV0Instructions,
  createSvmRpc,
  createToken,
  mintToken,
  getTokenBalance,
  getTokenProgram,
  createDammV2Pool,
  getDammV2Pool,
  createSeededDlmmPool,
  getDlmmPosition,
  getLbPair,
  zapInDlmmDirect,
  mockJupiterFetch,
  SQRT_PRICE_50A_50B,
  getAssociatedTokenAddress,
} from "./helpers";
import {
  DlmmDirectSwapQuoteRoute,
  DlmmSingleSided,
  ZapInstructionsResponse,
} from "../src/types";

type TokenSide = "X" | "Y";

interface UserBalances {
  tokenX: bigint;
  tokenY: bigint;
}

async function snapshotUserBalances(
  svm: LiteSVM,
  lbPair: Address,
  user: Address,
): Promise<UserBalances> {
  const lbPairState = getLbPair(svm, lbPair);
  const userTokenX = await getAssociatedTokenAddress(
    lbPairState.tokenXMint,
    user,
    getTokenProgram(svm, lbPairState.tokenXMint),
  );
  const userTokenY = await getAssociatedTokenAddress(
    lbPairState.tokenYMint,
    user,
    getTokenProgram(svm, lbPairState.tokenYMint),
  );
  return {
    tokenX: getTokenBalance(svm, userTokenX),
    tokenY: getTokenBalance(svm, userTokenY),
  };
}

function balanceOf(balances: UserBalances, side: TokenSide): bigint {
  return side === "X" ? balances.tokenX : balances.tokenY;
}

describe("Zap in DLMM direct", () => {
  let svm: LiteSVM;
  let user: KeyPairSigner;
  let admin: KeyPairSigner;
  let tokenXMint: Address;
  let tokenYMint: Address;
  let restoreJupiterFetch: (() => void) | null = null;

  const binDelta = 34;
  const zapInAmount = 1000000000n;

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

  // Jupiter quotes 1 lamport out, so the DLMM pool always wins the direct swap route.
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

  // Jupiter routes through a DAMM V2 pool and quotes twice what that pool pays, so
  // Jupiter always wins over the DLMM pool quote.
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
    const quote = cpAmm.getQuote({
      inAmount: zapInAmount,
      inputTokenMint,
      slippage: 50,
      poolState: getDammV2Pool(svm, swapPool),
      currentTime: svm.getClock().unixTimestamp,
      currentSlot: svm.getClock().slot,
      tokenADecimal: 9,
      tokenBDecimal: 9,
    });

    restoreJupiterFetch = mockJupiterFetch(svm, user.address, inputTokenMint, [
      {
        outputMint: outputTokenMint,
        swapPool,
        outAmount: quote.swapOutAmount * 2n,
      },
    ]).restore;
  }

  // Send the zap-in instructions packed into as few v0 transactions as fit, each with the maximum
  // compute limit. `legacy` sends legacy transactions instead, without the lookup tables.
  async function sendZapIn(
    result: {
      position: KeyPairSigner;
    } & ZapInstructionsResponse,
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

  async function expectPosition(
    lbPair: Address,
    position: Address,
    range: { minDeltaId: number; maxDeltaId: number },
  ) {
    const { activeId } = getLbPair(svm, lbPair);
    const { positionData } = await getDlmmPosition(svm, lbPair, position);

    expect(positionData.owner).toBe(user.address);
    expect(positionData.lowerBinId).toBe(activeId + range.minDeltaId);
    expect(positionData.upperBinId).toBe(activeId + range.maxDeltaId);
    return positionData;
  }

  // Zaps `inputSide` into a two-sided position and checks the position holds both tokens.
  async function expectTwoSidedZapIn(
    inputSide: TokenSide,
    { legacy = false }: { legacy?: boolean } = {},
  ) {
    const lbPair = await createSeededDlmmPool(
      svm,
      admin,
      tokenXMint,
      tokenYMint,
    );
    mockJupiterLosing(inputSide);

    const result = await zapInDlmmDirect(
      svm,
      user,
      mintOf(inputSide),
      lbPair,
      zapInAmount,
      { binDelta },
    );

    // Direct route: the pre-swap is a DLMM swap on the pool itself, not a Jupiter route.
    expect(result.estimate.result.quote?.route).toBe(
      DlmmDirectSwapQuoteRoute.Dlmm,
    );

    await sendZapIn(result, { legacy });

    const positionData = await expectPosition(lbPair, result.position.address, {
      minDeltaId: -binDelta,
      maxDeltaId: binDelta,
    });
    expect(positionData.totalXAmountExcludeTransferFee > 0n).toBe(true);
    expect(positionData.totalYAmountExcludeTransferFee > 0n).toBe(true);
  }

  for (const inputSide of ["X", "Y"] as const) {
    it(`zap in direct - token${inputSide} into tokenX-tokenY pool`, async () => {
      await expectTwoSidedZapIn(inputSide);
    });
  }

  // The instructions must also work for a client that sends legacy transactions without lookup tables.
  it("zap in direct - tokenX into tokenX-tokenY pool, sent as legacy transactions", async () => {
    await expectTwoSidedZapIn("X", { legacy: true });
  });

  for (const side of ["X", "Y"] as const) {
    const singleSided = side === "X" ? DlmmSingleSided.X : DlmmSingleSided.Y;
    const range =
      side === "X"
        ? { minDeltaId: 0, maxDeltaId: binDelta }
        : { minDeltaId: -binDelta, maxDeltaId: 0 };
    const other = otherSide(side);

    async function expectSingleSidedPosition(
      lbPair: Address,
      position: Address,
    ) {
      const positionData = await expectPosition(lbPair, position, range);
      const deposited =
        side === "X"
          ? positionData.totalXAmountExcludeTransferFee
          : positionData.totalYAmountExcludeTransferFee;
      const rest =
        side === "X"
          ? positionData.totalYAmountExcludeTransferFee
          : positionData.totalXAmountExcludeTransferFee;
      expect(deposited > 0n).toBe(true);
      expect(deposited > rest).toBe(true);
    }

    it(`zap in direct - token${side} into single-sided token${side} position`, async () => {
      const lbPair = await createSeededDlmmPool(
        svm,
        admin,
        tokenXMint,
        tokenYMint,
      );
      mockJupiterLosing(side);

      const pre = await snapshotUserBalances(svm, lbPair, user.address);

      const result = await zapInDlmmDirect(
        svm,
        user,
        mintOf(side),
        lbPair,
        zapInAmount,
        { binDelta, singleSided },
      );

      await sendZapIn(result);

      // The other token is untouched and at most the input amount is deposited.
      const post = await snapshotUserBalances(svm, lbPair, user.address);
      expect(balanceOf(post, other) === balanceOf(pre, other)).toBe(true);
      const spent = balanceOf(pre, side) - balanceOf(post, side);
      expect(spent > 0n).toBe(true);
      expect(spent <= zapInAmount).toBe(true);

      await expectSingleSidedPosition(lbPair, result.position.address);
    });

    it(`zap in direct - token${other} into single-sided token${side} position (cross-side via Jupiter)`, async () => {
      const lbPair = await createSeededDlmmPool(
        svm,
        admin,
        tokenXMint,
        tokenYMint,
      );
      await mockJupiterWinning(other);

      const pre = await snapshotUserBalances(svm, lbPair, user.address);

      const result = await zapInDlmmDirect(
        svm,
        user,
        mintOf(other),
        lbPair,
        zapInAmount,
        { binDelta, singleSided },
      );

      expect(result.estimate.result.quote?.route).toBe(
        DlmmDirectSwapQuoteRoute.Jupiter,
      );

      await sendZapIn(result);

      // The whole input is swapped exact-in and none of it is deposited directly.
      const post = await snapshotUserBalances(svm, lbPair, user.address);
      expect((balanceOf(pre, other) - balanceOf(post, other)).toString()).toBe(
        zapInAmount.toString(),
      );

      await expectSingleSidedPosition(lbPair, result.position.address);
    });

    it(`zap in direct - token${other} into single-sided token${side} position (cross-side via DLMM fallback)`, async () => {
      const lbPair = await createSeededDlmmPool(
        svm,
        admin,
        tokenXMint,
        tokenYMint,
      );
      mockJupiterLosing(other);

      const pre = await snapshotUserBalances(svm, lbPair, user.address);

      const result = await zapInDlmmDirect(
        svm,
        user,
        mintOf(other),
        lbPair,
        zapInAmount,
        { binDelta, singleSided },
      );

      expect(result.estimate.result.quote?.route).toBe(
        DlmmDirectSwapQuoteRoute.Dlmm,
      );

      await sendZapIn(result);

      // The whole input is swapped exact-in and none of it is deposited directly.
      const post = await snapshotUserBalances(svm, lbPair, user.address);
      expect((balanceOf(pre, other) - balanceOf(post, other)).toString()).toBe(
        zapInAmount.toString(),
      );

      await expectSingleSidedPosition(lbPair, result.position.address);
    });
  }
});
