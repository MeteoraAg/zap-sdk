import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { type Address, type KeyPairSigner } from "@solana/kit";
import { LiteSVM } from "litesvm";

import {
  startSvm,
  generateKpAndFund,
  sendInstructions,
  sendV0Instructions,
  createToken,
  mintToken,
  getTokenBalance,
  getTokenProgram,
  setupPoolAndRemoveLiquidity,
  zapOutDammV2,
  zapOutJupV6ThroughDammv2,
  createSvmRpc,
  mockJupiterFetch,
  JUPITER_API_VERSION_CASES,
} from "./helpers";
import { Zap } from "../src/zap";
import {
  getJupiterInstructionLayout,
  getJupiterQuote,
  getJupiterSwapInstruction,
} from "../src/helpers/jupiter";
import { DEFAULT_JUPITER_API_VERSION } from "../src/constants";

describe("Zap out DAMM V2", () => {
  let svm: LiteSVM;
  let user: KeyPairSigner;
  let admin: KeyPairSigner;
  let tokenAMint: Address;
  let tokenBMint: Address;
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

    tokenAMint = await createToken(svm, admin, admin.address, null);
    tokenBMint = await createToken(svm, admin, admin.address, null);
    await mintToken(svm, admin, tokenAMint, admin, admin.address);
    await mintToken(svm, admin, tokenBMint, admin, admin.address);

    await mintToken(svm, admin, tokenAMint, admin, user.address);
    await mintToken(svm, admin, tokenBMint, admin, user.address);
  });

  // Zaps out the removed liquidity through the DAMM V2 pool, sends the instructions as
  // `transactionType` transactions and checks the whole input is swapped to the output token.
  async function expectZapOutThroughPool(
    direction: "a->b" | "b->a",
    transactionType: "v0" | "legacy",
  ) {
    const inputTokenMint = direction === "a->b" ? tokenAMint : tokenBMint;
    const {
      pool,
      removeLiquidityIx,
      userTokenInAccount,
      userTokenOutAccount,
      preUserTokenInBalance,
      preUserTokenOutBalance,
      estimatedAmountIn,
    } = await setupPoolAndRemoveLiquidity(
      svm,
      admin,
      user,
      tokenAMint,
      tokenBMint,
      inputTokenMint,
    );

    const zapOutTx = await zapOutDammV2(
      svm,
      user,
      inputTokenMint,
      pool,
      estimatedAmountIn,
    );

    const instructions = [removeLiquidityIx, ...zapOutTx.instructions];
    if (transactionType === "legacy") {
      await sendInstructions(svm, instructions, user);
    } else {
      await sendV0Instructions(
        svm,
        instructions,
        zapOutTx.addressesByLookupTableAddress,
        user,
      );
    }

    const postUserTokenInBalance = getTokenBalance(svm, userTokenInAccount);
    const postUserTokenOutBalance = getTokenBalance(svm, userTokenOutAccount);

    expect(postUserTokenOutBalance > preUserTokenOutBalance).toBe(true);
    expect(postUserTokenInBalance.toString()).toBe(
      preUserTokenInBalance.toString(),
    );
  }

  // The instructions must also work for a client that sends legacy transactions without lookup tables.
  it("zap out a->b through DAMM V2 pool, sent as legacy transactions", async () => {
    await expectZapOutThroughPool("a->b", "legacy");
  });

  for (const direction of ["a->b", "b->a"] as const) {
    it(`zap out ${direction} through DAMM V2 pool`, async () => {
      await expectZapOutThroughPool(direction, "v0");
    });

    it(`zap out ${direction} through Jupiter`, async () => {
      const inputTokenMint = direction === "a->b" ? tokenAMint : tokenBMint;
      const {
        pool,
        removeLiquidityIx,
        userTokenInAccount,
        userTokenOutAccount,
        preUserTokenInBalance,
        preUserTokenOutBalance,
      } = await setupPoolAndRemoveLiquidity(
        svm,
        admin,
        user,
        tokenAMint,
        tokenBMint,
        inputTokenMint,
      );

      const zapOutTx = await zapOutJupV6ThroughDammv2(
        svm,
        user.address,
        inputTokenMint,
        pool,
      );

      await sendV0Instructions(
        svm,
        [removeLiquidityIx, ...zapOutTx.instructions],
        zapOutTx.addressesByLookupTableAddress,
        user,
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

  for (const direction of ["a->b", "b->a"] as const) {
    it(`zapOutThroughJupiter ${direction}`, async () => {
      const inputTokenMint = direction === "a->b" ? tokenAMint : tokenBMint;
      const outputTokenMint = direction === "a->b" ? tokenBMint : tokenAMint;
      const {
        pool,
        removeLiquidityIx,
        userTokenInAccount,
        userTokenOutAccount,
        preUserTokenInBalance,
        preUserTokenOutBalance,
        estimatedAmountIn,
      } = await setupPoolAndRemoveLiquidity(
        svm,
        admin,
        user,
        tokenAMint,
        tokenBMint,
        inputTokenMint,
      );

      restoreJupiterFetch = mockJupiterFetch(
        svm,
        user.address,
        inputTokenMint,
        [
          {
            outputMint: outputTokenMint,
            swapPool: pool,
            outAmount: 1n,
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

      await sendV0Instructions(
        svm,
        [removeLiquidityIx, ...zapOutTx.instructions],
        zapOutTx.addressesByLookupTableAddress,
        user,
      );

      const postUserTokenInBalance = getTokenBalance(svm, userTokenInAccount);
      const postUserTokenOutBalance = getTokenBalance(svm, userTokenOutAccount);

      expect(postUserTokenOutBalance > preUserTokenOutBalance).toBe(true);
      // 100% of the removed input token is swapped, so the input balance must end exactly where it started.
      // A wrong amount_in offset makes the program splice into the wrong bytes and swap a different amount.
      expect(postUserTokenInBalance.toString()).toBe(
        preUserTokenInBalance.toString(),
      );
    });
  }
});
