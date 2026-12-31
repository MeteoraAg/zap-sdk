import { beforeEach, describe, expect, it } from "vitest";
import { type Address, type KeyPairSigner } from "@solana/kit";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { LiteSVM } from "litesvm";

import {
  createDlmmPoolWithRange,
  createDlmmPositionAndAddLiquidity,
  createTransferFeeToken,
  generateKpAndFund,
  getAssociatedTokenAddress,
  getDlmmPosition,
  getTokenBalance,
  mintToken,
  rebalanceDlmmPosition,
  sendV0Instructions,
  startSvm,
  zapInDlmmDirect,
} from "./helpers";
import { DlmmSwapType, type ZapInstructionsResponse } from "../src";

const ACTIVE_ID = 35;
const SEED_RANGE = { lowerBinId: 5, upperBinId: 65 };
const AMOUNT = 1_000_000_000n;
const TRANSFER_FEE_BPS = 100;
const NO_JUPITER = { disableJupiter: true };

describe("DLMM pool whose tokens have a transfer fee", () => {
  let svm: LiteSVM;
  let user: KeyPairSigner;
  let admin: KeyPairSigner;
  let tokenXMint: Address;
  let tokenYMint: Address;
  let lbPair: Address;

  beforeEach(async () => {
    svm = startSvm();
    user = await generateKpAndFund(svm);
    admin = await generateKpAndFund(svm);
    tokenXMint = await createTransferFeeToken(svm, admin, TRANSFER_FEE_BPS);
    tokenYMint = await createTransferFeeToken(svm, admin, TRANSFER_FEE_BPS);
    for (const mint of [tokenXMint, tokenYMint]) {
      for (const owner of [admin.address, user.address]) {
        await mintToken(
          svm,
          admin,
          mint,
          admin,
          owner,
          TOKEN_2022_PROGRAM_ADDRESS,
        );
      }
    }
    lbPair = await createDlmmPoolWithRange(
      svm,
      admin,
      tokenXMint,
      tokenYMint,
      ACTIVE_ID,
      SEED_RANGE,
    );
  });

  const send = (result: ZapInstructionsResponse) =>
    sendV0Instructions(
      svm,
      result.instructions,
      result.addressesByLookupTableAddress,
      user,
      1_400_000,
    );

  const balanceOf = async (mint: Address) =>
    getTokenBalance(
      svm,
      await getAssociatedTokenAddress(
        mint,
        user.address,
        TOKEN_2022_PROGRAM_ADDRESS,
      ),
    );

  for (const { side, range } of [
    { side: "X", range: { minDeltaId: -20, maxDeltaId: 0 } },
    { side: "Y", range: { minDeltaId: 1, maxDeltaId: 20 } },
  ]) {
    it(`a rebalance swaps no more of token ${side} than the withdrawal returns`, async () => {
      const { position } = await createDlmmPositionAndAddLiquidity(
        svm,
        user,
        lbPair,
        AMOUNT,
        AMOUNT,
        { lowerBinId: ACTIVE_ID - 20, upperBinId: ACTIVE_ID + 20 },
      );
      const { positionData } = await getDlmmPosition(svm, lbPair, position);
      const mint = side === "X" ? tokenXMint : tokenYMint;
      const balance = await balanceOf(mint);

      const result = await rebalanceDlmmPosition(
        svm,
        user,
        lbPair,
        position,
        range,
        NO_JUPITER,
      );
      expect(result.estimate.result.swapType).toBe(
        side === "X" ? DlmmSwapType.XToY : DlmmSwapType.YToX,
      );
      const { currentBalances } = result.estimation;
      expect(
        Number(currentBalances.tokenX) / Number(positionData.totalXAmount),
      ).toBeCloseTo(1 - TRANSFER_FEE_BPS / 10_000, 4);
      await send(result);

      expect(await balanceOf(mint)).toBeGreaterThanOrEqual(balance);
    });
  }

  it("a zap in deposits what the fees leave of the input", async () => {
    const inputBalance = await balanceOf(tokenXMint);
    const outputBalance = await balanceOf(tokenYMint);

    const result = await zapInDlmmDirect(
      svm,
      user,
      tokenXMint,
      lbPair,
      AMOUNT,
      { binDelta: 20 },
      NO_JUPITER,
    );
    await send(result);

    const spent = inputBalance - (await balanceOf(tokenXMint));
    expect(spent).toBeLessThanOrEqual(AMOUNT);
    expect(Number(spent) / Number(AMOUNT)).toBeGreaterThan(0.999);
    expect(await balanceOf(tokenYMint)).toBeGreaterThanOrEqual(outputBalance);
    const { positionData } = await getDlmmPosition(
      svm,
      lbPair,
      result.position.address,
    );
    const deposited =
      Number(positionData.totalXAmount) + Number(positionData.totalYAmount);
    // The price is about 1. Half of the input pays the fee once and the other half three times.
    expect(deposited / Number(AMOUNT)).toBeGreaterThan(0.95);
  });
});
