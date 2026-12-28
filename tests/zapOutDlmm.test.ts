import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { LiteSVM } from "litesvm";
import {
  binIdToBinArrayIndex,
  deriveBinArray,
  MAX_BIN_ARRAY_SIZE,
  LB_CLMM_PROGRAM_ADDRESS,
} from "@meteora-ag/dlmm";
import {
  getMintToInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";

import {
  startSvm,
  generateKpAndFund,
  sendV0Instructions,
  createToken,
  mintToken,
  getTokenBalance,
  getTokenProgram,
  setupDlmmPoolAndRemoveLiquidity,
  zapOutDlmm,
  zapOutJupV6ThroughDlmm,
  createSvmRpc,
  getAssociatedTokenAddress,
  mockJupiterFetch,
  JUPITER_API_VERSION_CASES,
  createDlmmPool,
  createDlmmPositionAndAddLiquidity,
  getLbPair,
} from "./helpers";
import { Zap } from "../src/zap";
import {
  getJupiterInstructionLayout,
  getJupiterQuote,
  getJupiterSwapInstruction,
} from "../src/helpers/jupiter";
import { isCreateAtaInstruction } from "../src/helpers/token";
import { DEFAULT_JUPITER_API_VERSION } from "../src/constants";

describe("Zap out DLMM", () => {
  let svm: LiteSVM;
  let user: KeyPairSigner;
  let admin: KeyPairSigner;
  let tokenXMint: Address;
  let tokenYMint: Address;
  let restoreJupiterFetch: (() => void) | null = null;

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

  for (const direction of ["x->y", "y->x"] as const) {
    it(`zap out ${direction} through DLMM pool`, async () => {
      const inputTokenMint = direction === "x->y" ? tokenXMint : tokenYMint;
      const {
        lbPair,
        removeLiquidityIx,
        userTokenInAccount,
        userTokenOutAccount,
        preUserTokenInBalance,
        preUserTokenOutBalance,
        estimatedAmountIn,
      } = await setupDlmmPoolAndRemoveLiquidity(
        svm,
        admin,
        user,
        tokenXMint,
        tokenYMint,
        inputTokenMint,
      );

      const zapOutTx = await zapOutDlmm(
        svm,
        user,
        inputTokenMint,
        lbPair,
        estimatedAmountIn,
      );

      await sendV0Instructions(
        svm,
        [removeLiquidityIx, ...zapOutTx.instructions],
        zapOutTx.addressesByLookupTableAddress,
        user,
        1_400_000,
      );

      const postUserTokenInBalance = getTokenBalance(svm, userTokenInAccount);
      const postUserTokenOutBalance = getTokenBalance(svm, userTokenOutAccount);

      expect(postUserTokenOutBalance > preUserTokenOutBalance).toBe(true);
      expect(postUserTokenInBalance.toString()).toBe(
        preUserTokenInBalance.toString(),
      );
    });

    it(`zap out ${direction} through Jupiter`, async () => {
      const inputTokenMint = direction === "x->y" ? tokenXMint : tokenYMint;
      const {
        lbPair,
        removeLiquidityIx,
        userTokenInAccount,
        userTokenOutAccount,
        preUserTokenInBalance,
        preUserTokenOutBalance,
      } = await setupDlmmPoolAndRemoveLiquidity(
        svm,
        admin,
        user,
        tokenXMint,
        tokenYMint,
        inputTokenMint,
      );

      const zapOutTx = await zapOutJupV6ThroughDlmm(
        svm,
        user.address,
        inputTokenMint,
        lbPair,
      );

      await sendV0Instructions(
        svm,
        [removeLiquidityIx, ...zapOutTx.instructions],
        zapOutTx.addressesByLookupTableAddress,
        user,
        1_400_000,
      );

      const postUserTokenInBalance = getTokenBalance(svm, userTokenInAccount);
      const postUserTokenOutBalance = getTokenBalance(svm, userTokenOutAccount);

      expect(postUserTokenOutBalance > preUserTokenOutBalance).toBe(true);
      expect(postUserTokenInBalance.toString()).toBe(
        preUserTokenInBalance.toString(),
      );
    });
  }

  // The swap is quoted and built under the SDK default Jupiter API version.
  const { discriminator, amountInOffset } = JUPITER_API_VERSION_CASES.find(
    ({ version }) => version === DEFAULT_JUPITER_API_VERSION,
  )!;

  for (const direction of ["x->y", "y->x"] as const) {
    it(`zapOutThroughJupiter ${direction}`, async () => {
      const inputTokenMint = direction === "x->y" ? tokenXMint : tokenYMint;
      const outputTokenMint = direction === "x->y" ? tokenYMint : tokenXMint;
      const {
        lbPair,
        removeLiquidityIx,
        userTokenInAccount,
        userTokenOutAccount,
        preUserTokenInBalance,
        preUserTokenOutBalance,
        estimatedAmountIn,
      } = await setupDlmmPoolAndRemoveLiquidity(
        svm,
        admin,
        user,
        tokenXMint,
        tokenYMint,
        inputTokenMint,
      );

      // The route passes through token D, so Jupiter's setup creates the user's token D account.
      const tokenDMint = await createToken(svm, admin, admin.address, null);
      const userTokenD = await getAssociatedTokenAddress(
        tokenDMint,
        user.address,
        getTokenProgram(svm, tokenDMint),
      );

      restoreJupiterFetch = mockJupiterFetch(
        svm,
        user.address,
        inputTokenMint,
        [
          {
            outputMint: outputTokenMint,
            swapPool: lbPair,
            outAmount: 1n,
            poolType: "dlmm",
            intermediateMints: [tokenDMint],
          },
        ],
      ).restore;

      const quoteResponse = await getJupiterQuote({
        inputMint: inputTokenMint,
        outputMint: outputTokenMint,
        amount: estimatedAmountIn,
        user: user.address,
        queryParams: { maxAccounts: 50, slippageBps: 50 },
      });
      expect(quoteResponse).not.toBeNull();

      const swapInstructionResponse = await getJupiterSwapInstruction(
        user.address,
        quoteResponse!,
      );

      const data = Buffer.from(
        swapInstructionResponse.swapInstruction.data,
        "base64",
      );
      expect([...data.subarray(0, 8)]).toEqual(discriminator);
      expect(
        getJupiterInstructionLayout(data).amountInOffset(data.length),
      ).toBe(amountInOffset(data.length));

      const zap = new Zap(createSvmRpc(svm));
      const zapOutTx = await zap.zapOutThroughJupiter({
        user,
        inputMint: inputTokenMint,
        outputMint: outputTokenMint,
        inputTokenProgram: getTokenProgram(svm, inputTokenMint),
        outputTokenProgram: getTokenProgram(svm, outputTokenMint),
        jupiterSwapResponse: swapInstructionResponse,
        maxSwapAmount: 1000000000000n,
        percentageToZapOut: 100,
      });

      // Jupiter's setup repeats the input and output accounts the zap creates, and only token D is added.
      const createdAccounts = zapOutTx.instructions
        .filter(isCreateAtaInstruction)
        .map((ix) => ix.accounts![1].address);
      expect(new Set(createdAccounts).size).toBe(createdAccounts.length);
      expect(createdAccounts).toContain(userTokenD);

      await sendV0Instructions(
        svm,
        [removeLiquidityIx, ...zapOutTx.instructions],
        zapOutTx.addressesByLookupTableAddress,
        user,
        1_400_000,
      );

      expect(svm.getAccount(userTokenD).exists).toBe(true);

      const postUserTokenInBalance = getTokenBalance(svm, userTokenInAccount);
      const postUserTokenOutBalance = getTokenBalance(svm, userTokenOutAccount);

      expect(postUserTokenOutBalance > preUserTokenOutBalance).toBe(true);
      // 100% of the removed input token is swapped, so the input balance must equal the starting balance.
      expect(postUserTokenInBalance.toString()).toBe(
        preUserTokenInBalance.toString(),
      );
    });
  }

  it("zap out y->x crosses into the upper bin array", async () => {
    const activeId = Number(MAX_BIN_ARRAY_SIZE) - 1;
    const lbPair = await createDlmmPool({
      svm,
      creator: admin,
      tokenXMint,
      tokenYMint,
      activeId,
    });
    svm.warpToSlot(svm.getClock().slot + BigInt(1));

    await createDlmmPositionAndAddLiquidity(svm, admin, lbPair, 1_000n, 0n, {
      lowerBinId: activeId,
      upperBinId: activeId,
    });
    await createDlmmPositionAndAddLiquidity(
      svm,
      admin,
      lbPair,
      1_000_000_000_000n,
      0n,
      { lowerBinId: activeId + 1, upperBinId: activeId + 1 },
    );

    const swapAmount = 1_000_000_000n;
    const userTokenIn = await getAssociatedTokenAddress(
      tokenYMint,
      user.address,
    );
    const mintToUser = getMintToInstruction(
      {
        mint: tokenYMint,
        token: userTokenIn,
        mintAuthority: admin,
        amount: swapAmount,
      },
      { programAddress: TOKEN_PROGRAM_ADDRESS },
    );
    const preUserTokenInBalance = getTokenBalance(svm, userTokenIn);

    const yToX = await zapOutDlmm(svm, user, tokenYMint, lbPair, swapAmount);
    const xToY = await zapOutDlmm(svm, user, tokenXMint, lbPair, swapAmount);
    const [upperBinArray] = await deriveBinArray(
      lbPair,
      binIdToBinArrayIndex(activeId + 1),
      LB_CLMM_PROGRAM_ADDRESS,
    );
    const accountKeys = (tx: { instructions: Instruction[] }) =>
      tx.instructions.flatMap((ix) =>
        (ix.accounts ?? []).map((account) => account.address),
      );

    expect(accountKeys(yToX)).toContain(upperBinArray);
    expect(accountKeys(xToY)).not.toContain(upperBinArray);

    const creates = yToX.instructions.filter(isCreateAtaInstruction);
    const rest = yToX.instructions.filter((ix) => !isCreateAtaInstruction(ix));
    await sendV0Instructions(
      svm,
      [...creates, mintToUser, ...rest],
      yToX.addressesByLookupTableAddress,
      user,
      1_400_000,
    );

    expect(getLbPair(svm, lbPair).activeId).toBeGreaterThan(activeId);
    expect(getTokenBalance(svm, userTokenIn).toString()).toBe(
      preUserTokenInBalance.toString(),
    );
  });
});
