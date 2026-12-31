import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lamports, type Address, type KeyPairSigner } from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  deriveBinArrayBitmapExtension,
  INITIALIZE_BIN_ARRAY_DISCRIMINATOR,
  NATIVE_MINT,
  StrategyType,
} from "@meteora-ag/dlmm";
import { LiteSVM } from "litesvm";
import {
  createDammV2Pool,
  createBinArrays,
  createDlmmPool,
  createDlmmPoolWithRange,
  createDlmmPositionAndAddLiquidity,
  createNativeMint,
  createSvmRpc,
  createToken,
  dlmmBinArrayExists,
  generateKpAndFund,
  getAssociatedTokenAddress,
  getDlmmPosition,
  getLbPair,
  getTokenBalance,
  LAMPORTS_PER_SOL,
  mintToken,
  mockJupiterFetch,
  rebalanceDlmmPosition,
  sendV0Instructions,
  SQRT_PRICE_50A_50B,
  startSvm,
  swapDlmm,
  wrapSol,
  zapInDlmmDirect,
  zapInDlmmIndirect,
} from "./helpers";
import {
  DLMM_PROGRAM_ADDRESS,
  DlmmDirectSwapQuoteRoute,
  DlmmSwapType,
  deriveLedgerAccount,
  estimateDlmmDirectSwap,
  estimateDlmmRebalanceSwap,
  type ZapInstructionsResponse,
} from "../src";
import { getDlmmZapInBinArrays } from "../src/helpers/dlmm";

// The active bin is the middle of bin array 0, the only one these pools start with.
const ACTIVE_ID = 35;
const SEED_RANGE = { lowerBinId: 5, upperBinId: 65 };
const AMOUNT = 1_000_000_000n;

describe("DLMM zap range", () => {
  let svm: LiteSVM;
  let user: KeyPairSigner;
  let admin: KeyPairSigner;
  let tokenXMint: Address;
  let tokenYMint: Address;
  let restoreJupiterFetch: () => void;

  beforeEach(async () => {
    svm = startSvm();
    user = await generateKpAndFund(svm);
    admin = await generateKpAndFund(svm);
    tokenXMint = await createToken(svm, admin, admin.address, null);
    tokenYMint = await createToken(svm, admin, admin.address, null);
    for (const mint of [tokenXMint, tokenYMint]) {
      await mintToken(svm, admin, mint, admin, admin.address);
      await mintToken(svm, admin, mint, admin, user.address);
    }
    mockLosingJupiter(tokenXMint, tokenYMint);
  });

  afterEach(() => restoreJupiterFetch());

  // Jupiter quotes 1 lamport out, so the DLMM pool takes the swap.
  function mockLosingJupiter(inputMint: Address, outputMint: Address) {
    restoreJupiterFetch = mockJupiterFetch(svm, user.address, inputMint, [
      { outputMint, swapPool: SYSTEM_PROGRAM_ADDRESS, outAmount: 1n },
    ]).restore;
  }

  const send = (result: ZapInstructionsResponse) =>
    sendV0Instructions(
      svm,
      result.instructions,
      result.addressesByLookupTableAddress,
      user,
      1_400_000,
    );

  function setLamports(owner: Address, amount: bigint) {
    const account = svm.getAccount(owner);
    if (!account.exists) throw new Error(`${owner} not found`);
    svm.setAccount({ ...account, lamports: lamports(amount) });
  }

  async function expectRange(
    lbPair: Address,
    position: Address,
    { minDeltaId, maxDeltaId }: { minDeltaId: number; maxDeltaId: number },
  ) {
    const { activeId } = getLbPair(svm, lbPair);
    const { positionData } = await getDlmmPosition(svm, lbPair, position);
    expect(positionData.lowerBinId).toBe(activeId + minDeltaId);
    expect(positionData.upperBinId).toBe(activeId + maxDeltaId);
  }

  it("a direct zap creates the bin array its range reaches", async () => {
    const lbPair = await createDlmmPoolWithRange(
      svm,
      admin,
      tokenXMint,
      tokenYMint,
      ACTIVE_ID,
      SEED_RANGE,
    );
    const range = { minDeltaId: -45, maxDeltaId: 20 };
    const result = await zapInDlmmDirect(
      svm,
      user,
      tokenXMint,
      lbPair,
      AMOUNT,
      { range },
    );
    await send(result);

    await expectRange(lbPair, result.position.address, range);
    expect(await dlmmBinArrayExists(svm, lbPair, -1n)).toBe(true);
  });

  it("a direct zap within one bin array creates no other", async () => {
    const lbPair = await createDlmmPoolWithRange(
      svm,
      admin,
      tokenXMint,
      tokenYMint,
      ACTIVE_ID,
      SEED_RANGE,
    );
    const range = { minDeltaId: -20, maxDeltaId: 20 };
    const result = await zapInDlmmDirect(
      svm,
      user,
      tokenXMint,
      lbPair,
      AMOUNT,
      { range },
    );
    await send(result);

    await expectRange(lbPair, result.position.address, range);
    for (const index of [-1n, 1n]) {
      expect(await dlmmBinArrayExists(svm, lbPair, index)).toBe(false);
    }
  });

  for (const range of [
    { minDeltaId: -20, maxDeltaId: 45 },
    { minDeltaId: 1, maxDeltaId: 45 },
  ]) {
    it(`an indirect zap into ${range.minDeltaId}..${range.maxDeltaId} creates the bin array it reaches`, async () => {
      const lbPair = await createDlmmPoolWithRange(
        svm,
        admin,
        tokenXMint,
        tokenYMint,
        ACTIVE_ID,
        SEED_RANGE,
      );
      const tokenCMint = await createToken(svm, admin, admin.address, null);
      await mintToken(svm, admin, tokenCMint, admin, admin.address);
      await mintToken(svm, admin, tokenCMint, admin, user.address);
      const routes = await Promise.all(
        [tokenXMint, tokenYMint].map(async (outputMint) => ({
          outputMint,
          swapPool: await createDammV2Pool({
            svm,
            creator: admin,
            tokenAMint: tokenCMint,
            tokenBMint: outputMint,
            sqrtPrice: SQRT_PRICE_50A_50B,
          }),
          outAmount: (inAmount: bigint) => (inAmount * 9n) / 10n,
        })),
      );
      restoreJupiterFetch();
      restoreJupiterFetch = mockJupiterFetch(
        svm,
        user.address,
        tokenCMint,
        routes,
      ).restore;

      const result = await zapInDlmmIndirect(
        svm,
        user,
        tokenCMint,
        lbPair,
        AMOUNT,
        { range },
      );
      await send(result);

      const { positionData } = await getDlmmPosition(
        svm,
        lbPair,
        result.position.address,
      );
      const deposited =
        Number(positionData.totalXAmount) + Number(positionData.totalYAmount);
      // The swaps return 90%.
      expect(deposited / Number(AMOUNT)).toBeGreaterThan(0.85);
      await expectRange(lbPair, result.position.address, range);
      expect(await dlmmBinArrayExists(svm, lbPair, 1n)).toBe(true);
    });
  }

  it("the swap of a zap does not count against the active bin slippage", async () => {
    const lbPair = await createDlmmPoolWithRange(
      svm,
      admin,
      tokenXMint,
      tokenYMint,
      ACTIVE_ID,
      SEED_RANGE,
      20n * AMOUNT,
    );
    const range = { minDeltaId: -30, maxDeltaId: 30 };
    const result = await zapInDlmmDirect(
      svm,
      user,
      tokenXMint,
      lbPair,
      20n * AMOUNT,
      { range, maxActiveBinSlippage: 1 },
    );
    expect(result.estimate.result.quote?.route).toBe(
      DlmmDirectSwapQuoteRoute.Dlmm,
    );
    await send(result);

    expect(getLbPair(svm, lbPair).activeId).toBeLessThan(ACTIVE_ID - 5);
    await expectRange(lbPair, result.position.address, range);
    expect(await dlmmBinArrayExists(svm, lbPair, -1n)).toBe(true);
  });

  it("a zap that reaches past the pool's own bitmap creates the bitmap extension", async () => {
    const lbPair = await createDlmmPool({
      svm,
      creator: admin,
      tokenXMint,
      tokenYMint,
      // The lowest bin array of the pool's own bitmap
      activeId: -512 * 70 + 5,
      binStep: 5,
    });
    svm.warpToSlot(svm.getClock().slot + 1n);
    const range = { minDeltaId: -20, maxDeltaId: 0 };
    const result = await zapInDlmmDirect(
      svm,
      user,
      tokenYMint,
      lbPair,
      AMOUNT,
      { range },
    );
    await send(result);

    await expectRange(lbPair, result.position.address, range);
    const [bitmapExtension] = await deriveBinArrayBitmapExtension(
      lbPair,
      DLMM_PROGRAM_ADDRESS,
    );
    expect(svm.getAccount(bitmapExtension).exists).toBe(true);
  });

  it("a zap of SOL wraps the input once", async () => {
    createNativeMint(svm);
    await wrapSol(svm, admin, 50n * LAMPORTS_PER_SOL);
    const lbPair = await createDlmmPoolWithRange(
      svm,
      admin,
      tokenXMint,
      NATIVE_MINT,
      ACTIVE_ID,
      SEED_RANGE,
      20n * LAMPORTS_PER_SOL,
    );
    restoreJupiterFetch();
    mockLosingJupiter(NATIVE_MINT, tokenXMint);

    // Enough for the input and the rent, but not for a second wrap of the half that is swapped.
    setLamports(user.address, AMOUNT + LAMPORTS_PER_SOL / 5n);

    const range = { minDeltaId: -20, maxDeltaId: 20 };
    const result = await zapInDlmmDirect(
      svm,
      user,
      NATIVE_MINT,
      lbPair,
      AMOUNT,
      { range },
    );
    await send(result);

    await expectRange(lbPair, result.position.address, range);
  });

  it("a rebalance that swaps SOL does not wrap more of it", async () => {
    createNativeMint(svm);
    await wrapSol(svm, admin, 40n * LAMPORTS_PER_SOL);
    await wrapSol(svm, user, 2n * LAMPORTS_PER_SOL);
    const lbPair = await createDlmmPoolWithRange(
      svm,
      admin,
      tokenXMint,
      NATIVE_MINT,
      ACTIVE_ID,
      SEED_RANGE,
      20n * LAMPORTS_PER_SOL,
    );
    const { position } = await createDlmmPositionAndAddLiquidity(
      svm,
      user,
      lbPair,
      2n * LAMPORTS_PER_SOL,
      2n * LAMPORTS_PER_SOL,
      { lowerBinId: ACTIVE_ID - 5, upperBinId: ACTIVE_ID + 5 },
    );
    // Takes the price above the position, which leaves it with SOL alone.
    await swapDlmm(svm, admin, lbPair, NATIVE_MINT, 8n * LAMPORTS_PER_SOL);
    setLamports(user.address, LAMPORTS_PER_SOL / 5n);

    restoreJupiterFetch();
    mockLosingJupiter(NATIVE_MINT, tokenXMint);
    const result = await rebalanceDlmmPosition(svm, user, lbPair, position, {
      minDeltaId: -5,
      maxDeltaId: 5,
    });
    expect(result.estimate.result.quote?.route).toBe(
      DlmmDirectSwapQuoteRoute.Dlmm,
    );
    await send(result);

    await expectRange(lbPair, position, { minDeltaId: -5, maxDeltaId: 5 });
  });

  it("a direct zap lands after the active bin moves within the slippage to a range that reaches the next bin array", async () => {
    const lbPair = await createDlmmPoolWithRange(
      svm,
      admin,
      tokenXMint,
      tokenYMint,
      ACTIVE_ID,
      SEED_RANGE,
    );
    await createBinArrays(svm, admin, lbPair, 70, 70);
    // The range ends in the last bin of bin array 0 and moves up with the active bin.
    const result = await zapInDlmmDirect(
      svm,
      user,
      tokenXMint,
      lbPair,
      AMOUNT,
      { range: { minDeltaId: 1, maxDeltaId: 34 }, maxActiveBinSlippage: 10 },
    );
    await swapDlmm(svm, admin, lbPair, tokenYMint, 10_000n * AMOUNT);
    expect(getLbPair(svm, lbPair).activeId).toBeGreaterThan(ACTIVE_ID);
    await send(result);

    await expectRange(lbPair, result.position.address, {
      minDeltaId: 1,
      maxDeltaId: 34,
    });
  });

  // The active bin takes token Y, or token X with `favorXInActiveId`, so a range that ends or
  // starts at it takes one token.
  for (const { inputSide, range, favorXInActiveId = false } of [
    { inputSide: "X", range: { minDeltaId: -20, maxDeltaId: 0 } },
    { inputSide: "Y", range: { minDeltaId: -20, maxDeltaId: 0 } },
    { inputSide: "X", range: { minDeltaId: 1, maxDeltaId: 20 } },
    { inputSide: "Y", range: { minDeltaId: 1, maxDeltaId: 20 } },
    {
      inputSide: "X",
      range: { minDeltaId: 0, maxDeltaId: 0 },
      favorXInActiveId: true,
    },
    {
      inputSide: "Y",
      range: { minDeltaId: 0, maxDeltaId: 20 },
      favorXInActiveId: true,
    },
  ]) {
    const depositSide = range.maxDeltaId <= 0 && !favorXInActiveId ? "Y" : "X";

    it(`token ${inputSide} zapped into ${range.minDeltaId}..${range.maxDeltaId} is deposited as token ${depositSide}`, async () => {
      const lbPair = await createDlmmPoolWithRange(
        svm,
        admin,
        tokenXMint,
        tokenYMint,
        ACTIVE_ID,
        SEED_RANGE,
      );
      const inputTokenMint = inputSide === "X" ? tokenXMint : tokenYMint;
      restoreJupiterFetch();
      mockLosingJupiter(
        inputTokenMint,
        inputSide === "X" ? tokenYMint : tokenXMint,
      );

      const result = await zapInDlmmDirect(
        svm,
        user,
        inputTokenMint,
        lbPair,
        AMOUNT,
        { range, favorXInActiveId },
      );
      await send(result);

      const { swapAmount } = result.estimate.result;
      expect(swapAmount).toBe(inputSide === depositSide ? 0n : AMOUNT);
      const { positionData } = await getDlmmPosition(
        svm,
        lbPair,
        result.position.address,
      );
      // A share in the active bin is worth some of the other token too, because that bin holds both.
      const deposited =
        Number(positionData.totalXAmount) + Number(positionData.totalYAmount);
      // The price is about 1, so the deposit is worth the input less fees and slippage.
      expect(deposited / Number(AMOUNT)).toBeGreaterThan(0.95);
      await expectRange(lbPair, result.position.address, range);
    });
  }

  // At these prices, those of a token with 9 decimals against one with 6 that is worth the same,
  // 100 units of the input buy less than one unit of the other token.
  for (const { inputSide, activeId, range } of [
    {
      inputSide: "X",
      activeId: -6931,
      range: { minDeltaId: -20, maxDeltaId: 0 },
    },
    {
      inputSide: "Y",
      activeId: 6931,
      range: { minDeltaId: 1, maxDeltaId: 20 },
    },
  ]) {
    it(`token ${inputSide} too small to swap for a range of ${range.minDeltaId}..${range.maxDeltaId} is rejected`, async () => {
      const lbPair = await createDlmmPoolWithRange(
        svm,
        admin,
        tokenXMint,
        tokenYMint,
        activeId,
        { lowerBinId: activeId - 30, upperBinId: activeId + 30 },
      );

      await expect(
        zapInDlmmDirect(
          svm,
          user,
          inputSide === "X" ? tokenXMint : tokenYMint,
          lbPair,
          100n,
          { range },
          { disableJupiter: true },
        ),
      ).rejects.toThrow(
        "Input amount is too small to swap to the token the range takes",
      );
    });
  }

  it("token X too small to swap for a range that takes both tokens is deposited alone", async () => {
    const activeId = -6931;
    const lbPair = await createDlmmPoolWithRange(
      svm,
      admin,
      tokenXMint,
      tokenYMint,
      activeId,
      { lowerBinId: activeId - 30, upperBinId: activeId + 30 },
    );
    const tokenYAccount = await getAssociatedTokenAddress(
      tokenYMint,
      user.address,
    );
    const tokenYBalance = getTokenBalance(svm, tokenYAccount);

    const result = await zapInDlmmDirect(
      svm,
      user,
      tokenXMint,
      lbPair,
      100n,
      { range: { minDeltaId: -20, maxDeltaId: 20 } },
      { disableJupiter: true },
    );
    await send(result);

    expect(result.estimate.result.swapType).toBe(DlmmSwapType.NoSwap);
    expect(getTokenBalance(svm, tokenYAccount)).toBe(tokenYBalance);
  });

  for (const { activeId, amountIn } of [
    { activeId: ACTIVE_ID, amountIn: 1_500n },
    // The swap fee takes all of a swap of one unit
    { activeId: 6931, amountIn: 20n },
  ]) {
    it(`swaps about half of ${amountIn} units`, async () => {
      const lbPair = await createDlmmPoolWithRange(
        svm,
        admin,
        tokenXMint,
        tokenYMint,
        activeId,
        { lowerBinId: activeId - 30, upperBinId: activeId + 30 },
      );
      const { result } = await estimateDlmmDirectSwap({
        user: user.address,
        amountIn,
        inputTokenMint: tokenXMint,
        lbPair,
        rpc: createSvmRpc(svm),
        swapSlippageBps: 100,
        minDeltaId: -20,
        maxDeltaId: 20,
        strategy: StrategyType.Spot,
        config: { disableJupiter: true },
      });
      expect(Number(result.swapAmount) / Number(amountIn)).toBeCloseTo(0.5, 1);
    });
  }

  it("a zap in and a rebalance create a ledger account that is not initialized", async () => {
    const lbPair = await createDlmmPoolWithRange(
      svm,
      admin,
      tokenXMint,
      tokenYMint,
      ACTIVE_ID,
      SEED_RANGE,
    );
    const range = { minDeltaId: -20, maxDeltaId: 20 };
    const ledger = await deriveLedgerAccount(user.address);

    svm.airdrop(ledger, lamports(LAMPORTS_PER_SOL));
    const zapIn = await zapInDlmmDirect(svm, user, tokenXMint, lbPair, AMOUNT, {
      range,
    });
    await send(zapIn);

    svm.expireBlockhash();
    svm.airdrop(ledger, lamports(LAMPORTS_PER_SOL));
    const { address } = zapIn.position;
    await send(await rebalanceDlmmPosition(svm, user, lbPair, address, range));

    await expectRange(lbPair, address, range);
  });

  it("does not pass a bitmap extension that is not initialized", async () => {
    const lbPair = await createDlmmPoolWithRange(
      svm,
      admin,
      tokenXMint,
      tokenYMint,
      ACTIVE_ID,
      SEED_RANGE,
    );
    const [bitmapExtension] = await deriveBinArrayBitmapExtension(
      lbPair,
      DLMM_PROGRAM_ADDRESS,
    );
    svm.airdrop(bitmapExtension, lamports(LAMPORTS_PER_SOL));

    const { binArrayBitmapExtension } = await getDlmmZapInBinArrays(
      createSvmRpc(svm),
      {
        user,
        lbPair,
        activeId: ACTIVE_ID,
        minDeltaId: -20,
        maxDeltaId: 20,
        maxActiveBinSlippage: 3,
      },
    );
    expect(binArrayBitmapExtension).toBeNull();
  });

  describe("rebalance", () => {
    const RANGE = { lowerBinId: ACTIVE_ID - 20, upperBinId: ACTIVE_ID + 20 };

    it("within one bin array creates no other", async () => {
      const lbPair = await createDlmmPoolWithRange(
        svm,
        admin,
        tokenXMint,
        tokenYMint,
        ACTIVE_ID,
        SEED_RANGE,
      );
      const { position } = await createDlmmPositionAndAddLiquidity(
        svm,
        user,
        lbPair,
        AMOUNT,
        AMOUNT,
        RANGE,
      );
      await swapDlmm(svm, admin, lbPair, tokenXMint, 10_000n * AMOUNT);

      const result = await rebalanceDlmmPosition(svm, user, lbPair, position, {
        minDeltaId: -20,
        maxDeltaId: 20,
      });
      await send(result);

      await expectRange(lbPair, position, { minDeltaId: -20, maxDeltaId: 20 });
      for (const index of [-1n, 1n]) {
        expect(await dlmmBinArrayExists(svm, lbPair, index)).toBe(false);
      }
    });

    it("creates a bin array once that both of its deposits reach", async () => {
      const lbPair = await createDlmmPoolWithRange(
        svm,
        admin,
        tokenXMint,
        tokenYMint,
        ACTIVE_ID,
        SEED_RANGE,
      );
      const { position } = await createDlmmPositionAndAddLiquidity(
        svm,
        user,
        lbPair,
        AMOUNT,
        AMOUNT,
        RANGE,
      );
      await swapDlmm(svm, admin, lbPair, tokenXMint, 10_000n * AMOUNT);

      const result = await rebalanceDlmmPosition(svm, user, lbPair, position, {
        minDeltaId: -34,
        maxDeltaId: 34,
      });
      const created = result.instructions.filter(
        ({ programAddress, data }) =>
          programAddress === DLMM_PROGRAM_ADDRESS &&
          INITIALIZE_BIN_ARRAY_DISCRIMINATOR.every((b, i) => data?.[i] === b),
      );
      expect(created).toHaveLength(1);
      await send(result);

      await expectRange(lbPair, position, { minDeltaId: -34, maxDeltaId: 34 });
    });

    it("quotes its swap without the liquidity it withdraws", async () => {
      const lbPair = await createDlmmPoolWithRange(
        svm,
        admin,
        tokenXMint,
        tokenYMint,
        ACTIVE_ID,
        SEED_RANGE,
        100n * AMOUNT,
      );
      const { position } = await createDlmmPositionAndAddLiquidity(
        svm,
        user,
        lbPair,
        200n * AMOUNT,
        200n * AMOUNT,
        RANGE,
      );
      await swapDlmm(svm, admin, lbPair, tokenXMint, 50n * AMOUNT);

      const result = await rebalanceDlmmPosition(svm, user, lbPair, position, {
        minDeltaId: -20,
        maxDeltaId: 20,
      });
      await send(result);

      await expectRange(lbPair, position, { minDeltaId: -20, maxDeltaId: 20 });
    });

    it("into a range below the active bin swaps all of token X", async () => {
      const lbPair = await createDlmmPoolWithRange(
        svm,
        admin,
        tokenXMint,
        tokenYMint,
        ACTIVE_ID,
        SEED_RANGE,
      );
      const { position } = await createDlmmPositionAndAddLiquidity(
        svm,
        user,
        lbPair,
        AMOUNT,
        AMOUNT,
        RANGE,
      );
      const range = { minDeltaId: -20, maxDeltaId: 0 };
      const result = await rebalanceDlmmPosition(
        svm,
        user,
        lbPair,
        position,
        range,
      );
      await send(result);

      const { positionData } = await getDlmmPosition(svm, lbPair, position);
      expect(
        Number(positionData.totalYAmount) / Number(2n * AMOUNT),
      ).toBeGreaterThan(0.95);
      await expectRange(lbPair, position, range);
    });

    it("into token X from the active bin up swaps all of token Y", async () => {
      const lbPair = await createDlmmPoolWithRange(
        svm,
        admin,
        tokenXMint,
        tokenYMint,
        ACTIVE_ID,
        SEED_RANGE,
      );
      const { position } = await createDlmmPositionAndAddLiquidity(
        svm,
        user,
        lbPair,
        AMOUNT,
        AMOUNT,
        RANGE,
      );
      const range = { minDeltaId: 0, maxDeltaId: 20 };
      const result = await rebalanceDlmmPosition(svm, user, lbPair, position, {
        ...range,
        favorXInActiveId: true,
      });
      await send(result);

      // The share in the active bin is worth some token Y too, because that bin holds both.
      const { positionData } = await getDlmmPosition(svm, lbPair, position);
      const deposited =
        Number(positionData.totalXAmount) + Number(positionData.totalYAmount);
      expect(deposited / Number(2n * AMOUNT)).toBeGreaterThan(0.95);
      await expectRange(lbPair, position, range);
    });

    it("needs a Jupiter route when it withdraws all of the pool's liquidity", async () => {
      const lbPair = await createDlmmPool({
        svm,
        creator: admin,
        tokenXMint,
        tokenYMint,
        activeId: ACTIVE_ID,
      });
      svm.warpToSlot(svm.getClock().slot + 1n);
      const { position } = await createDlmmPositionAndAddLiquidity(
        svm,
        user,
        lbPair,
        AMOUNT,
        AMOUNT,
        RANGE,
      );
      await swapDlmm(svm, admin, lbPair, tokenXMint, AMOUNT / 2n);

      const estimate = estimateDlmmRebalanceSwap({
        user: user.address,
        lbPair,
        position,
        rpc: createSvmRpc(svm),
        swapSlippageBps: 150,
        minDeltaId: -20,
        maxDeltaId: 20,
        strategy: StrategyType.Spot,
        config: { disableJupiter: true },
      });
      await expect(estimate).rejects.toThrow(
        "Failed to get initial swap quote",
      );
    });
  });
});
