import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Decimal from "decimal.js";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { LiteSVM } from "litesvm";
import {
  CollectFeeMode,
  derivePositionAddress,
  getAmountAFromLiquidityDelta,
  getAmountBFromLiquidityDelta,
  Rounding,
} from "@meteora-ag/cp-amm-sdk";

import { CpAmm } from "@meteora-ag/cp-amm-sdk";
import { getJupAndDammV2Quotes, ZapInDammV2PoolSwapRoute } from "../src";
import { Zap } from "../src/zap";
import { type Address, type KeyPairSigner, lamports } from "@solana/kit";
import { NATIVE_MINT } from "@meteora-ag/dlmm";
import {
  startSvm,
  generateKpAndFund,
  sendInstructions,
  sendV0Instructions,
  createSvmRpc,
  createToken,
  createTransferFeeToken,
  createNativeMint,
  wrapSol,
  mintToken,
  createDammV2Pool,
  createDammV2PoolWithConfig,
  createPosition,
  transferPositionNft,
  getTokenBalance,
  getTokenProgram,
  getDammV2Pool,
  getDammV2Position,
  zapInDammV2Direct,
  zapInDammV2Indirect,
  buildJupiterBuildResponse,
  mockJupiterFetch,
  expectAnchorError,
  SQRT_MAX_PRICE,
  SQRT_MIN_PRICE,
  SQRT_PRICE_70A_30B,
  SQRT_PRICE_50A_50B,
  LIQUIDITY_DELTA_2,
  getAssociatedTokenAddress,
  LAMPORTS_PER_SOL,
} from "./helpers";

interface UserBalances {
  tokenA: bigint;
  tokenB: bigint;
}

async function snapshotUserBalances(
  svm: LiteSVM,
  pool: Address,
  user: Address,
): Promise<UserBalances> {
  const poolState = getDammV2Pool(svm, pool);
  const tokenAProgram = getTokenProgram(svm, poolState.tokenAMint);
  const tokenBProgram = getTokenProgram(svm, poolState.tokenBMint);
  const userTokenA = await getAssociatedTokenAddress(
    poolState.tokenAMint,
    user,
    tokenAProgram,
  );
  const userTokenB = await getAssociatedTokenAddress(
    poolState.tokenBMint,
    user,
    tokenBProgram,
  );
  return {
    tokenA: getTokenBalance(svm, userTokenA),
    tokenB: getTokenBalance(svm, userTokenB),
  };
}

function poolBalances(
  svm: LiteSVM,
  pool: Address,
): { tokenA: bigint; tokenB: bigint } {
  const poolState = getDammV2Pool(svm, pool);
  const collectFeeMode = poolState.collectFeeMode as CollectFeeMode;
  const tokenA = getAmountAFromLiquidityDelta(
    poolState.sqrtPrice,
    poolState.sqrtMaxPrice,
    poolState.liquidity,
    Rounding.Down,
    collectFeeMode,
    poolState.tokenAAmount,
    poolState.liquidity,
  );
  const tokenB = getAmountBFromLiquidityDelta(
    poolState.sqrtMinPrice,
    poolState.sqrtPrice,
    poolState.liquidity,
    Rounding.Down,
    collectFeeMode,
    poolState.tokenBAmount,
    poolState.liquidity,
  );
  return { tokenA, tokenB };
}

describe("Zap in DAMM V2", () => {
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

  describe("zap in direct", () => {
    // The instructions must also work for a client that sends legacy transactions without lookup tables.
    it("zap in direct - tokenA into tokenA-tokenB pool, sent as legacy transactions", async () => {
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_PRICE_70A_30B,
      });

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenAMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 1000000000n;
      const { instructions } = await zapInDammV2Direct(
        svm,
        user,
        inputTokenMint,
        pool,
        positionNftMint,
        zapInAmount,
      );

      await sendInstructions(svm, instructions, user);

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);
    });

    it("zap in direct - tokenB into tokenA-tokenB pool", async () => {
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_PRICE_70A_30B,
      });

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenBMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 1000000000n;
      const { instructions, addressesByLookupTableAddress } =
        await zapInDammV2Direct(
          svm,
          user,
          inputTokenMint,
          pool,
          positionNftMint,
          zapInAmount,
        );

      await sendV0Instructions(
        svm,
        instructions,
        addressesByLookupTableAddress,
        user,
      );

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);
    });

    it("zap in direct - into a position whose NFT was transferred to the user", async () => {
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

      const { instructions } = await zapInDammV2Direct(
        svm,
        user,
        tokenAMint,
        pool,
        positionNftMint,
        1_000_000_000n,
      );
      await sendInstructions(svm, instructions, user);

      expect(getDammV2Position(svm, position).unlockedLiquidity > 0n).toBe(
        true,
      );
    });

    // Only a SOL input is wrapped. The input here is worth more than the user's 100 SOL,
    // so wrapping it as SOL would fail.
    it("zap in direct - tokenB into SOL-tokenB pool does not wrap the user's SOL", async () => {
      createNativeMint(svm);
      svm.airdrop(admin.address, lamports(30_000n * LAMPORTS_PER_SOL));
      await wrapSol(svm, admin, 20_000n * LAMPORTS_PER_SOL);

      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint: NATIVE_MINT,
        tokenBMint,
        liquidity: LIQUIDITY_DELTA_2 * 10n,
      });

      const { positionNftMint } = await createPosition(svm, user, pool);

      const preUserLamports = svm.getBalance(user.address)!;

      const zapInAmount = 200n * LAMPORTS_PER_SOL;
      const { instructions } = await zapInDammV2Direct(
        svm,
        user,
        tokenBMint,
        pool,
        positionNftMint,
        zapInAmount,
      );

      await sendInstructions(svm, instructions, user);

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);

      // Only transaction fees are paid in SOL; the temporary accounts' rent is returned.
      const postUserLamports = svm.getBalance(user.address)!;
      expect(preUserLamports - postUserLamports < LAMPORTS_PER_SOL / 100n).toBe(
        true,
      );
    });

    it("zap in direct - tokenA into single-sided tokenA pool", async () => {
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_MIN_PRICE,
        liquidity: 1844674407370955161600n,
      });

      expect(poolBalances(svm, pool).tokenB).toBe(0n);

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenAMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 1000000000n;
      const pre = await snapshotUserBalances(svm, pool, user.address);

      const { instructions, addressesByLookupTableAddress } =
        await zapInDammV2Direct(
          svm,
          user,
          inputTokenMint,
          pool,
          positionNftMint,
          zapInAmount,
        );

      await sendV0Instructions(
        svm,
        instructions,
        addressesByLookupTableAddress,
        user,
      );

      const post = await snapshotUserBalances(svm, pool, user.address);

      // single-sided A pool: user's tokenB must be exactly unchanged (no swap)
      expect(post.tokenB === pre.tokenB).toBe(true);

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);
    });

    it("zap in direct - tokenB into single-sided tokenA pool (cross-side via Jupiter)", async () => {
      const swapPool = await createDammV2PoolWithConfig({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        configIndex: 0n,
        sqrtPrice: SQRT_PRICE_50A_50B,
      });

      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_MIN_PRICE,
        liquidity: 1844674407370955161600n,
      });

      expect(poolBalances(svm, pool).tokenB).toBe(0n);

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenBMint;
      const outputTokenMint = poolState.tokenAMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 1000000000n;

      const cpAmm = new CpAmm(createSvmRpc(svm));
      const swapQuote = cpAmm.getQuote({
        inAmount: zapInAmount,
        inputTokenMint,
        slippage: 50,
        poolState: getDammV2Pool(svm, swapPool),
        currentTime: svm.getClock().unixTimestamp,
        currentSlot: svm.getClock().slot,
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });
      const estimatedOut = swapQuote.swapOutAmount;

      restoreJupiterFetch = mockJupiterFetch(
        svm,
        user.address,
        inputTokenMint,
        [{ outputMint: outputTokenMint, swapPool, outAmount: estimatedOut }],
      ).restore;

      const zap = new Zap(createSvmRpc(svm));

      const jupiterQuote = await buildJupiterBuildResponse(
        svm,
        {
          outputMint: outputTokenMint,
          swapPool,
          outAmount: estimatedOut,
        },
        user.address,
        inputTokenMint,
        1000000000n,
        estimatedOut,
      );

      const params = await zap.getZapInDammV2DirectPoolParams({
        user,
        inputTokenMint,
        amountIn: zapInAmount,
        pool,
        positionNftMint,
        maxSqrtPriceChangeBps: 5000,
        maxTransferAmountExtendPercentage: 20,
        jupiterQuoteOptions: { maxAccounts: 40 },
        slippageBps: 300,
        dammV2Quote: null,
        jupiterQuote,
      });

      const result = await zap.buildZapInDammV2Transaction(params);

      await sendV0Instructions(
        svm,
        result.instructions,
        result.addressesByLookupTableAddress,
        user,
      );

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);
    });

    it("zap in direct - tokenB into single-sided tokenA pool (cross-side via DammV2 fallback, no Jupiter quote)", async () => {
      const customSqrtMin = SQRT_PRICE_50A_50B;
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtMinPrice: customSqrtMin,
        sqrtPrice: customSqrtMin,
        liquidity: 1844674407370955161600n,
      });

      expect(poolBalances(svm, pool).tokenB).toBe(0n);

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenBMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 100000000n;

      // use dummy quote. cpAmm.getQuote errors out on CI machine
      const dammV2Quote = {
        swapInAmount: zapInAmount,
        consumedInAmount: zapInAmount,
        swapOutAmount: 0n,
        minSwapOutAmount: 0n,
        totalFee: 0n,
        priceImpact: new Decimal(0),
      };

      const zap = new Zap(createSvmRpc(svm));

      const params = await zap.getZapInDammV2DirectPoolParams({
        user,
        inputTokenMint,
        amountIn: zapInAmount,
        pool,
        positionNftMint,
        maxSqrtPriceChangeBps: 4_000_000_000,
        maxTransferAmountExtendPercentage: 20,
        jupiterQuoteOptions: { maxAccounts: 40 },
        slippageBps: 300,
        dammV2Quote,
        jupiterQuote: null,
      });

      // verify SDK chose DammV2 route, no swap transactions built
      expect(params.swapInstructions.length).toBe(0);

      const result = await zap.buildZapInDammV2Transaction(params);

      await sendV0Instructions(
        svm,
        result.instructions,
        result.addressesByLookupTableAddress,
        user,
      );

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);
    });

    it("zap in direct - tokenB into single-sided tokenB pool", async () => {
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_MAX_PRICE,
        liquidity: 1844674407370955161600n,
      });

      expect(poolBalances(svm, pool).tokenA).toBe(0n);

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenBMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 1000000000n;
      const pre = await snapshotUserBalances(svm, pool, user.address);

      const { instructions, addressesByLookupTableAddress } =
        await zapInDammV2Direct(
          svm,
          user,
          inputTokenMint,
          pool,
          positionNftMint,
          zapInAmount,
        );

      await sendV0Instructions(
        svm,
        instructions,
        addressesByLookupTableAddress,
        user,
      );

      const post = await snapshotUserBalances(svm, pool, user.address);

      // single-sided B pool: user's tokenA must be exactly unchanged (no swap)
      expect(post.tokenA === pre.tokenA).toBe(true);

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);
    });

    it("zap in direct - tokenA into single-sided tokenB pool (cross-side via Jupiter)", async () => {
      const swapPool = await createDammV2PoolWithConfig({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        configIndex: 1n,
        sqrtPrice: SQRT_PRICE_50A_50B,
      });

      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_MAX_PRICE,
        liquidity: 1844674407370955161600n,
      });

      expect(poolBalances(svm, pool).tokenA).toBe(0n);

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenAMint;
      const outputTokenMint = poolState.tokenBMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 1000000000n;

      const cpAmm = new CpAmm(createSvmRpc(svm));
      const swapQuote = cpAmm.getQuote({
        inAmount: LAMPORTS_PER_SOL,
        inputTokenMint,
        slippage: 50,
        poolState: getDammV2Pool(svm, swapPool),
        currentTime: svm.getClock().unixTimestamp,
        currentSlot: svm.getClock().slot,
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });
      const estimatedOut = swapQuote.swapOutAmount;

      restoreJupiterFetch = mockJupiterFetch(
        svm,
        user.address,
        inputTokenMint,
        [{ outputMint: outputTokenMint, swapPool, outAmount: estimatedOut }],
      ).restore;

      const zap = new Zap(createSvmRpc(svm));

      const jupiterQuote = await buildJupiterBuildResponse(
        svm,
        {
          outputMint: outputTokenMint,
          swapPool,
          outAmount: estimatedOut,
        },
        user.address,
        inputTokenMint,
        1000000000n,
        estimatedOut,
      );

      const params = await zap.getZapInDammV2DirectPoolParams({
        user,
        inputTokenMint,
        amountIn: zapInAmount,
        pool,
        positionNftMint,
        maxSqrtPriceChangeBps: 5000,
        maxTransferAmountExtendPercentage: 20,
        jupiterQuoteOptions: { maxAccounts: 40 },
        slippageBps: 300,
        dammV2Quote: null,
        jupiterQuote,
      });

      const result = await zap.buildZapInDammV2Transaction(params);

      await sendV0Instructions(
        svm,
        result.instructions,
        result.addressesByLookupTableAddress,
        user,
      );

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);
    });

    it("zap in direct - tokenA into single-sided tokenB pool (cross-side via DammV2 fallback, no Jupiter quote)", async () => {
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_MAX_PRICE,
        liquidity: 1844674407370955161600n,
      });

      expect(poolBalances(svm, pool).tokenA).toBe(0n);

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenAMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 5000000n;

      const cpAmm = new CpAmm(createSvmRpc(svm));
      const dammV2Quote = cpAmm.getQuote({
        inAmount: zapInAmount,
        inputTokenMint,
        slippage: 50,
        poolState: getDammV2Pool(svm, pool),
        currentTime: svm.getClock().unixTimestamp,
        currentSlot: svm.getClock().slot,
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });

      const zap = new Zap(createSvmRpc(svm));

      const params = await zap.getZapInDammV2DirectPoolParams({
        user,
        inputTokenMint,
        amountIn: zapInAmount,
        pool,
        positionNftMint,
        maxSqrtPriceChangeBps: 1000000,
        maxTransferAmountExtendPercentage: 20,
        jupiterQuoteOptions: { maxAccounts: 40 },
        slippageBps: 300,
        dammV2Quote,
        jupiterQuote: null,
      });

      // verify SDK chose DammV2 route, no swap transactions built
      expect(params.swapInstructions.length).toBe(0);

      const result = await zap.buildZapInDammV2Transaction(params);

      await sendV0Instructions(
        svm,
        result.instructions,
        result.addressesByLookupTableAddress,
        user,
      );

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);
    });

    it("zap in direct - tokenA into compounding fee pool", async () => {
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_PRICE_70A_30B,
        collectFeeMode: CollectFeeMode.Compounding,
        compoundingFeeBps: 5000,
      });

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenAMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 1000000000n;
      const { instructions, addressesByLookupTableAddress } =
        await zapInDammV2Direct(
          svm,
          user,
          inputTokenMint,
          pool,
          positionNftMint,
          zapInAmount,
        );

      await sendV0Instructions(
        svm,
        instructions,
        addressesByLookupTableAddress,
        user,
      );

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);
    });

    it("zap in direct - tokenA into compounding fee pool (50A-50B)", async () => {
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_PRICE_50A_50B,
        collectFeeMode: CollectFeeMode.Compounding,
        compoundingFeeBps: 5000,
      });

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenAMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 1000000000n;
      const { instructions, addressesByLookupTableAddress } =
        await zapInDammV2Direct(
          svm,
          user,
          inputTokenMint,
          pool,
          positionNftMint,
          zapInAmount,
        );

      await sendV0Instructions(
        svm,
        instructions,
        addressesByLookupTableAddress,
        user,
      );

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);
    });

    it("zap in direct - tokenB into compounding fee pool", async () => {
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_PRICE_50A_50B,
        collectFeeMode: CollectFeeMode.Compounding,
        compoundingFeeBps: 5000,
      });

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenBMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 1000000000n;
      const { instructions, addressesByLookupTableAddress } =
        await zapInDammV2Direct(
          svm,
          user,
          inputTokenMint,
          pool,
          positionNftMint,
          zapInAmount,
        );

      await sendV0Instructions(
        svm,
        instructions,
        addressesByLookupTableAddress,
        user,
      );

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);
    });
  });

  // Token A alone goes into a pool that holds both tokens, so the zap in swaps part of it through
  // the pool. The pool is small enough for that swap to move its price.
  describe("zap in quotes", () => {
    it("estimates the pool swap of tokens with different decimals", async () => {
      const usdMint = await createToken(svm, admin, admin.address, null, 6);
      await mintToken(svm, admin, usdMint, admin, admin.address);
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint: usdMint,
        sqrtPrice: SQRT_PRICE_50A_50B,
      });
      const rpc = createSvmRpc(svm);
      const quotes = await getJupAndDammV2Quotes({
        rpc,
        user: user.address,
        inputTokenMint: tokenAMint,
        poolState: getDammV2Pool(svm, pool),
        tokenADecimal: 9,
        tokenBDecimal: 6,
        dammV2SlippageBps: 100,
        jupSlippageBps: 100,
        config: { disableJupiter: true },
      });
      expect(quotes.jupiterQuote).toBeNull();

      const amountIn = 1_000_000n;
      const { swapInEstimate } = await new Zap(
        rpc,
      ).getZapInDammV2DirectPoolParams({
        user,
        inputTokenMint: tokenAMint,
        amountIn,
        pool,
        positionNftMint: (await createPosition(svm, user, pool))
          .positionNftMint,
        maxSqrtPriceChangeBps: 1000,
        maxTransferAmountExtendPercentage: 0,
        slippageBps: 100,
        ...quotes,
      });

      // The pool holds as much of one token as of the other, so about half is swapped.
      expect(swapInEstimate.route).toBe(ZapInDammV2PoolSwapRoute.DammV2);
      expect(Number(swapInEstimate.inAmount) / Number(amountIn)).toBeCloseTo(
        0.5,
        1,
      );
    });

    it("estimates that the pool swaps all of the token it does not hold", async () => {
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_PRICE_50A_50B,
        sqrtMinPrice: SQRT_PRICE_50A_50B,
      });
      const amountIn = 1_000_000_000n;
      const { position, positionNftMint } = await createPosition(
        svm,
        user,
        pool,
      );
      const rpc = createSvmRpc(svm);
      const zap = new Zap(rpc);
      const params = await zap.getZapInDammV2DirectPoolParams({
        user,
        inputTokenMint: tokenBMint,
        amountIn,
        pool,
        positionNftMint,
        maxSqrtPriceChangeBps: 1000,
        maxTransferAmountExtendPercentage: 0,
        slippageBps: 100,
        ...(await getJupAndDammV2Quotes({
          rpc,
          user: user.address,
          inputTokenMint: tokenBMint,
          poolState: getDammV2Pool(svm, pool),
          tokenADecimal: 9,
          tokenBDecimal: 9,
          dammV2SlippageBps: 100,
          jupSlippageBps: 100,
          config: { disableJupiter: true },
        })),
      });
      expect(params.swapInEstimate).toEqual({
        inAmount: amountIn,
        route: ZapInDammV2PoolSwapRoute.DammV2,
      });

      const before = await snapshotUserBalances(svm, pool, user.address);
      const { instructions } = await zap.buildZapInDammV2Transaction(params);
      await sendInstructions(svm, instructions, user);
      const after = await snapshotUserBalances(svm, pool, user.address);
      const spent = Number(before.tokenB - after.tokenB);
      expect(spent / Number(amountIn)).toBeGreaterThan(0.999);
      expect(getDammV2Position(svm, position).unlockedLiquidity > 0n).toBe(
        true,
      );
    });

    it("quotes the pool with the transfer fee of a Token 2022 mint", async () => {
      const quote = async (inputMint: Address, outputMint: Address) => {
        const pool = await createDammV2Pool({
          svm,
          creator: admin,
          tokenAMint: inputMint,
          tokenBMint: outputMint,
        });
        const { dammV2Quote } = await getJupAndDammV2Quotes({
          rpc: createSvmRpc(svm),
          user: user.address,
          inputTokenMint: inputMint,
          poolState: getDammV2Pool(svm, pool),
          tokenADecimal: 9,
          tokenBDecimal: 9,
          dammV2SlippageBps: 100,
          jupSlippageBps: 100,
          config: { disableJupiter: true },
        });
        return Number(dammV2Quote!.minSwapOutAmount);
      };

      const feeMint = await createTransferFeeToken(svm, admin, 1000);
      await mintToken(
        svm,
        admin,
        feeMint,
        admin,
        admin.address,
        TOKEN_2022_PROGRAM_ADDRESS,
      );
      const withoutFee = await quote(tokenAMint, tokenBMint);
      for (const [inputMint, outputMint] of [
        [feeMint, tokenBMint],
        [tokenAMint, feeMint],
      ]) {
        const withFee = await quote(inputMint, outputMint);
        expect(withFee / withoutFee).toBeCloseTo(0.9, 2);
      }
    });
  });

  describe("zap in bounds", () => {
    const zapInAmount = 1000000000n;
    let pool: Address;
    let position: Address;
    let positionNftMint: Address;

    beforeEach(async () => {
      pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_PRICE_70A_30B,
        liquidity: LIQUIDITY_DELTA_2,
      });
      ({ position, positionNftMint } = await createPosition(svm, user, pool));
    });

    function zapIn(
      maxSqrtPriceChangeBps: number,
      bounds?: {
        maxSqrtPricePostSwapChangeBps?: number;
        minLiquidity?: bigint;
      },
    ) {
      return zapInDammV2Direct(
        svm,
        user,
        tokenAMint,
        pool,
        positionNftMint,
        zapInAmount,
        maxSqrtPriceChangeBps,
        bounds,
      );
    }

    // The pool price has not moved when the zap in makes its first deposit, so a bound of 0 holds
    // there and only the bound after the swap decides.
    it("bounds the price after the swap with maxSqrtPricePostSwapChangeBps, which defaults to maxSqrtPriceChangeBps", async () => {
      await expectAnchorError(
        svm,
        (await zapIn(0)).instructions,
        user,
        "ExceededSlippage",
      );

      const { instructions } = await zapIn(0, {
        maxSqrtPricePostSwapChangeBps: 1000,
      });
      await sendInstructions(svm, instructions, user);

      expect(getDammV2Position(svm, position).unlockedLiquidity > 0n).toBe(
        true,
      );
    });

    it("fails below minLiquidity", async () => {
      // The accounts a zap in changes, to run it again from the same state.
      const { tokenAVault, tokenBVault } = getDammV2Pool(svm, pool);
      const accounts = [
        pool,
        position,
        tokenAVault,
        tokenBVault,
        await getAssociatedTokenAddress(tokenAMint, user.address),
        await getAssociatedTokenAddress(tokenBMint, user.address),
      ].map((address) => svm.getAccount(address));

      await sendInstructions(svm, (await zapIn(1000)).instructions, user);
      const liquidity = getDammV2Position(svm, position).unlockedLiquidity;

      for (const account of accounts) {
        if (account.exists) {
          svm.setAccount(account);
        }
      }
      svm.expireBlockhash();

      await expectAnchorError(
        svm,
        (await zapIn(1000, { minLiquidity: liquidity + 1n })).instructions,
        user,
        "InsufficientLiquidity",
      );

      const { instructions } = await zapIn(1000, { minLiquidity: liquidity });
      await sendInstructions(svm, instructions, user);

      expect(
        getDammV2Position(svm, position).unlockedLiquidity === liquidity,
      ).toBe(true);
    });
  });

  describe("zap in indirect", () => {
    it("zap in indirect - tokenC into tokenA-tokenB pool (proportional split)", async () => {
      const tokenCMint = await createToken(svm, admin, admin.address, null);
      await mintToken(svm, admin, tokenCMint, admin, admin.address);
      await mintToken(svm, admin, tokenCMint, admin, user.address);

      const swapPoolA = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint: tokenCMint,
        tokenBMint: tokenAMint,
        sqrtPrice: SQRT_PRICE_50A_50B,
      });
      const swapPoolB = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint: tokenCMint,
        tokenBMint,
        sqrtPrice: SQRT_PRICE_50A_50B,
      });

      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_PRICE_70A_30B,
      });

      const poolState = getDammV2Pool(svm, pool);
      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 1000000000n;

      const oneToken = 1000000000n;
      const cpAmm = new CpAmm(createSvmRpc(svm));
      const quoteA = cpAmm.getQuote({
        inAmount: oneToken,
        inputTokenMint: tokenCMint,
        slippage: 50,
        poolState: getDammV2Pool(svm, swapPoolA),
        currentTime: svm.getClock().unixTimestamp,
        currentSlot: svm.getClock().slot,
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });
      const quoteB = cpAmm.getQuote({
        inAmount: oneToken,
        inputTokenMint: tokenCMint,
        slippage: 50,
        poolState: getDammV2Pool(svm, swapPoolB),
        currentTime: svm.getClock().unixTimestamp,
        currentSlot: svm.getClock().slot,
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });

      restoreJupiterFetch = mockJupiterFetch(svm, user.address, tokenCMint, [
        {
          outputMint: poolState.tokenAMint,
          swapPool: swapPoolA,
          outAmount: (quoteA.swapOutAmount * 2000000000n) / oneToken,
        },
        {
          outputMint: poolState.tokenBMint,
          swapPool: swapPoolB,
          outAmount: (quoteB.swapOutAmount * 2000000000n) / oneToken,
        },
      ]).restore;

      const jupiterQuoteToA = await buildJupiterBuildResponse(
        svm,
        {
          outputMint: poolState.tokenAMint,
          swapPool: swapPoolA,
          outAmount: quoteA.swapOutAmount,
        },
        user.address,
        tokenCMint,
        oneToken,
        quoteA.swapOutAmount,
      );
      const jupiterQuoteToB = await buildJupiterBuildResponse(
        svm,
        {
          outputMint: poolState.tokenBMint,
          swapPool: swapPoolB,
          outAmount: quoteB.swapOutAmount,
        },
        user.address,
        tokenCMint,
        oneToken,
        quoteB.swapOutAmount,
      );

      const { instructions, addressesByLookupTableAddress } =
        await zapInDammV2Indirect(
          svm,
          user,
          tokenCMint,
          pool,
          positionNftMint,
          zapInAmount,
          jupiterQuoteToA,
          jupiterQuoteToB,
        );

      await sendV0Instructions(
        svm,
        instructions,
        addressesByLookupTableAddress,
        user,
      );

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);
    });

    it("zap in indirect - tokenC into single-sided tokenA pool", async () => {
      const tokenCMint = await createToken(svm, admin, admin.address, null);
      await mintToken(svm, admin, tokenCMint, admin, admin.address);
      await mintToken(svm, admin, tokenCMint, admin, user.address);

      const swapPool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint: tokenCMint,
        tokenBMint: tokenAMint,
        sqrtPrice: SQRT_PRICE_50A_50B,
      });

      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_MIN_PRICE,
        liquidity: 1844674407370955161600n,
      });

      expect(poolBalances(svm, pool).tokenB).toBe(0n);

      const poolState = getDammV2Pool(svm, pool);
      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 1000000000n;

      const cpAmm = new CpAmm(createSvmRpc(svm));
      const swapQuote = cpAmm.getQuote({
        inAmount: zapInAmount,
        inputTokenMint: tokenCMint,
        slippage: 50,
        poolState: getDammV2Pool(svm, swapPool),
        currentTime: svm.getClock().unixTimestamp,
        currentSlot: svm.getClock().slot,
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });
      const estimatedOut = swapQuote.swapOutAmount;

      restoreJupiterFetch = mockJupiterFetch(svm, user.address, tokenCMint, [
        {
          outputMint: poolState.tokenAMint,
          swapPool,
          outAmount: estimatedOut,
        },
      ]).restore;

      const jupiterQuoteToA = await buildJupiterBuildResponse(
        svm,
        {
          outputMint: poolState.tokenAMint,
          swapPool,
          outAmount: estimatedOut,
        },
        user.address,
        tokenCMint,
        1000000000n,
        estimatedOut,
      );

      const { instructions, addressesByLookupTableAddress } =
        await zapInDammV2Indirect(
          svm,
          user,
          tokenCMint,
          pool,
          positionNftMint,
          zapInAmount,
          jupiterQuoteToA,
          null,
        );

      const pre = await snapshotUserBalances(svm, pool, user.address);

      await sendV0Instructions(
        svm,
        instructions,
        addressesByLookupTableAddress,
        user,
      );

      const post = await snapshotUserBalances(svm, pool, user.address);

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);

      expect(post.tokenB === pre.tokenB).toBe(true);
    });

    it("zap in indirect - tokenC into single-sided tokenB pool", async () => {
      const tokenCMint = await createToken(svm, admin, admin.address, null);
      await mintToken(svm, admin, tokenCMint, admin, admin.address);
      await mintToken(svm, admin, tokenCMint, admin, user.address);

      const swapPool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint: tokenCMint,
        tokenBMint,
        sqrtPrice: SQRT_PRICE_50A_50B,
      });

      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_MAX_PRICE,
        liquidity: 1844674407370955161600n,
      });

      expect(poolBalances(svm, pool).tokenA).toBe(0n);

      const poolState = getDammV2Pool(svm, pool);
      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = 1000000000n;

      const cpAmm = new CpAmm(createSvmRpc(svm));
      const swapQuote = cpAmm.getQuote({
        inAmount: zapInAmount,
        inputTokenMint: tokenCMint,
        slippage: 50,
        poolState: getDammV2Pool(svm, swapPool),
        currentTime: svm.getClock().unixTimestamp,
        currentSlot: svm.getClock().slot,
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });
      const estimatedOut = swapQuote.swapOutAmount;

      restoreJupiterFetch = mockJupiterFetch(svm, user.address, tokenCMint, [
        {
          outputMint: poolState.tokenBMint,
          swapPool,
          outAmount: estimatedOut,
        },
      ]).restore;

      const jupiterQuoteToB = await buildJupiterBuildResponse(
        svm,
        {
          outputMint: poolState.tokenBMint,
          swapPool,
          outAmount: estimatedOut,
        },
        user.address,
        tokenCMint,
        1000000000n,
        estimatedOut,
      );

      const { instructions, addressesByLookupTableAddress } =
        await zapInDammV2Indirect(
          svm,
          user,
          tokenCMint,
          pool,
          positionNftMint,
          zapInAmount,
          null,
          jupiterQuoteToB,
        );

      const pre = await snapshotUserBalances(svm, pool, user.address);

      await sendV0Instructions(
        svm,
        instructions,
        addressesByLookupTableAddress,
        user,
      );

      const post = await snapshotUserBalances(svm, pool, user.address);

      const position = await derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity > 0n).toBe(true);

      expect(post.tokenA === pre.tokenA).toBe(true);
    });
  });
});
