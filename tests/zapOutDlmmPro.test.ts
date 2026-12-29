import { describe, it, expect, beforeEach } from "vitest";
import { type Address, type KeyPairSigner } from "@solana/kit";
import { LiteSVM } from "litesvm";

import {
  startSvm,
  generateKpAndFund,
  sendV0Instructions,
  createToken,
  mintToken,
  getTokenBalance,
  setupDlmmProPoolAndRemoveLiquidity,
  zapOutDlmmPro,
  getAssociatedTokenAddress,
} from "./helpers";

describe("Zap out DLMM Pro", () => {
  let svm: LiteSVM;
  let user: KeyPairSigner;
  let admin: KeyPairSigner;
  let tokenXMint: Address;
  let tokenYMint: Address;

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

  for (const direction of ["x->y", "y->x"] as const) {
    it(`zap out ${direction} through DLMM Pro pool`, async () => {
      const [inputTokenMint, outputTokenMint] =
        direction === "x->y"
          ? [tokenXMint, tokenYMint]
          : [tokenYMint, tokenXMint];
      const {
        pool,
        removeLiquidityIxs,
        estimatedAmountIn,
        estimatedAmountOut,
      } = await setupDlmmProPoolAndRemoveLiquidity(
        svm,
        admin,
        user,
        tokenXMint,
        tokenYMint,
        inputTokenMint,
      );

      const userTokenInAccount = await getAssociatedTokenAddress(
        inputTokenMint,
        user.address,
      );
      const userTokenOutAccount = await getAssociatedTokenAddress(
        outputTokenMint,
        user.address,
      );
      const preUserTokenInBalance = getTokenBalance(svm, userTokenInAccount);
      const preUserTokenOutBalance = getTokenBalance(svm, userTokenOutAccount);

      const zapOutTx = await zapOutDlmmPro(
        svm,
        user,
        inputTokenMint,
        pool,
        estimatedAmountIn,
      );

      await sendV0Instructions(
        svm,
        [...removeLiquidityIxs, ...zapOutTx.instructions],
        zapOutTx.addressesByLookupTableAddress,
        user,
      );

      const postUserTokenInBalance = getTokenBalance(svm, userTokenInAccount);
      const postUserTokenOutBalance = getTokenBalance(svm, userTokenOutAccount);

      // 100% of the removed input token is swapped, so the input balance must equal the starting balance.
      expect(postUserTokenInBalance.toString()).toBe(
        preUserTokenInBalance.toString(),
      );
      // The swap pays out on top of the output token the removal itself returns.
      expect(
        postUserTokenOutBalance - preUserTokenOutBalance > estimatedAmountOut,
      ).toBe(true);
    });
  }
});
