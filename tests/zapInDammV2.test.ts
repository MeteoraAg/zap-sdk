import Decimal from "decimal.js";
import { LiteSVM } from "litesvm";
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { getAssociatedTokenAddressSync, NATIVE_MINT } from "@solana/spl-token";
import { lamports } from "@solana/kit";
import { BN } from "@anchor-lang/core";
import {
  CollectFeeMode,
  derivePositionAddress,
  getAmountAFromLiquidityDelta,
  getAmountBFromLiquidityDelta,
  Rounding,
} from "@meteora-ag/cp-amm-sdk";

import { CpAmm } from "@meteora-ag/cp-amm-sdk";
import { Zap } from "../src/zap";
import {
  startSvm,
  generateKpAndFund,
  sendInstructions,
  sendV0Instructions,
  createLiteSvmConnection,
  createToken,
  createNativeMint,
  wrapSol,
  toAddress,
  mintToken,
  createDammV2Pool,
  createDammV2PoolWithConfig,
  createPosition,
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
} from "./helpers";

interface UserBalances {
  tokenA: BN;
  tokenB: BN;
}

function snapshotUserBalances(
  svm: LiteSVM,
  pool: PublicKey,
  user: PublicKey,
): UserBalances {
  const poolState = getDammV2Pool(svm, pool);
  const tokenAProgram = getTokenProgram(svm, poolState.tokenAMint);
  const tokenBProgram = getTokenProgram(svm, poolState.tokenBMint);
  const userTokenA = getAssociatedTokenAddressSync(
    poolState.tokenAMint,
    user,
    true,
    tokenAProgram,
  );
  const userTokenB = getAssociatedTokenAddressSync(
    poolState.tokenBMint,
    user,
    true,
    tokenBProgram,
  );
  return {
    tokenA: getTokenBalance(svm, userTokenA),
    tokenB: getTokenBalance(svm, userTokenB),
  };
}

function poolBalances(
  svm: LiteSVM,
  pool: PublicKey,
): { tokenA: BN; tokenB: BN } {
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
  let user: Keypair;
  let admin: Keypair;
  let tokenAMint: PublicKey;
  let tokenBMint: PublicKey;
  let restoreJupiterFetch: (() => void) | null = null;

  afterEach(() => {
    if (restoreJupiterFetch) {
      restoreJupiterFetch();
      restoreJupiterFetch = null;
    }
  });

  beforeEach(() => {
    svm = startSvm();

    user = generateKpAndFund(svm);
    admin = generateKpAndFund(svm);

    tokenAMint = createToken(svm, admin, admin.publicKey, null);
    tokenBMint = createToken(svm, admin, admin.publicKey, null);
    mintToken(svm, admin, tokenAMint, admin, admin.publicKey);
    mintToken(svm, admin, tokenBMint, admin, admin.publicKey);

    mintToken(svm, admin, tokenAMint, admin, user.publicKey);
    mintToken(svm, admin, tokenBMint, admin, user.publicKey);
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

      const zapInAmount = new BN("1000000000");
      const { instructions } = await zapInDammV2Direct(
        svm,
        user.publicKey,
        inputTokenMint,
        pool,
        positionNftMint,
        zapInAmount,
      );

      sendInstructions(svm, instructions, [user]);

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;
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

      const zapInAmount = new BN("1000000000");
      const { instructions, addressLookupTableAccounts } =
        await zapInDammV2Direct(
          svm,
          user.publicKey,
          inputTokenMint,
          pool,
          positionNftMint,
          zapInAmount,
        );

      sendV0Instructions(svm, instructions, addressLookupTableAccounts, [user]);

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;
    });

    // Only a SOL input is wrapped. The input here is worth more than the user's 100 SOL,
    // so wrapping it as SOL would fail.
    it("zap in direct - tokenB into SOL-tokenB pool does not wrap the user's SOL", async () => {
      createNativeMint(svm);
      svm.airdrop(
        toAddress(admin.publicKey),
        lamports(BigInt(30_000 * LAMPORTS_PER_SOL)),
      );
      wrapSol(svm, admin, BigInt(20_000 * LAMPORTS_PER_SOL));

      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint: NATIVE_MINT,
        tokenBMint,
        liquidity: LIQUIDITY_DELTA_2.muln(10),
      });

      const { positionNftMint } = await createPosition(svm, user, pool);

      const preUserLamports = svm.getBalance(toAddress(user.publicKey))!;

      const zapInAmount = new BN(200).mul(new BN(LAMPORTS_PER_SOL));
      const { instructions } = await zapInDammV2Direct(
        svm,
        user.publicKey,
        tokenBMint,
        pool,
        positionNftMint,
        zapInAmount,
      );

      sendInstructions(svm, instructions, [user]);

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;

      // Only transaction fees are paid in SOL; the temporary accounts' rent is returned.
      const postUserLamports = svm.getBalance(toAddress(user.publicKey))!;
      expect(
        preUserLamports - postUserLamports < BigInt(LAMPORTS_PER_SOL / 100),
      ).to.be.true;
    });

    it("zap in direct - tokenA into single-sided tokenA pool", async () => {
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_MIN_PRICE,
        liquidity: new BN("1844674407370955161600"),
      });

      expect(poolBalances(svm, pool).tokenB.isZero()).to.be.true;

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenAMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = new BN("1000000000");
      const pre = snapshotUserBalances(svm, pool, user.publicKey);

      const { instructions, addressLookupTableAccounts } =
        await zapInDammV2Direct(
          svm,
          user.publicKey,
          inputTokenMint,
          pool,
          positionNftMint,
          zapInAmount,
        );

      sendV0Instructions(svm, instructions, addressLookupTableAccounts, [user]);

      const post = snapshotUserBalances(svm, pool, user.publicKey);

      // single-sided A pool: user's tokenB must be exactly unchanged (no swap)
      expect(post.tokenB.eq(pre.tokenB)).to.be.true;

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;
    });

    it("zap in direct - tokenB into single-sided tokenA pool (cross-side via Jupiter)", async () => {
      const swapPool = await createDammV2PoolWithConfig({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        configIndex: new BN(0),
        sqrtPrice: SQRT_PRICE_50A_50B,
      });

      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_MIN_PRICE,
        liquidity: new BN("1844674407370955161600"),
      });

      expect(poolBalances(svm, pool).tokenB.isZero()).to.be.true;

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenBMint;
      const outputTokenMint = poolState.tokenAMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = new BN("1000000000");

      const cpAmm = new CpAmm(createLiteSvmConnection(svm));
      const swapQuote = cpAmm.getQuote({
        inAmount: zapInAmount,
        inputTokenMint,
        slippage: 0.5,
        poolState: getDammV2Pool(svm, swapPool) as any,
        currentTime: Number(svm.getClock().unixTimestamp),
        currentSlot: Number(svm.getClock().slot),
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });
      const estimatedOut = swapQuote.swapOutAmount;

      restoreJupiterFetch = mockJupiterFetch(
        svm,
        user.publicKey,
        inputTokenMint,
        [{ outputMint: outputTokenMint, swapPool, outAmount: estimatedOut }],
      ).restore;

      const zap = new Zap(createLiteSvmConnection(svm));

      const jupiterQuote = await buildJupiterBuildResponse(
        svm,
        {
          outputMint: outputTokenMint,
          swapPool,
          outAmount: estimatedOut,
        },
        user.publicKey,
        inputTokenMint,
        new BN("1000000000"),
        estimatedOut,
      );

      const params = await zap.getZapInDammV2DirectPoolParams({
        user: user.publicKey,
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

      sendV0Instructions(
        svm,
        result.instructions,
        result.addressLookupTableAccounts,
        [user],
      );

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;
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
        liquidity: new BN("1844674407370955161600"),
      });

      expect(poolBalances(svm, pool).tokenB.isZero()).to.be.true;

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenBMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = new BN("100000000");

      // use dummy quote. cpAmm.getQuote errors out on CI machine
      const dammV2Quote = {
        swapInAmount: zapInAmount,
        consumedInAmount: zapInAmount,
        swapOutAmount: new BN(0),
        minSwapOutAmount: new BN(0),
        totalFee: new BN(0),
        priceImpact: new Decimal(0),
      };

      const zap = new Zap(createLiteSvmConnection(svm));

      const params = await zap.getZapInDammV2DirectPoolParams({
        user: user.publicKey,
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
      expect(params.swapInstructions.length).to.equal(0);

      const result = await zap.buildZapInDammV2Transaction(params);

      sendV0Instructions(
        svm,
        result.instructions,
        result.addressLookupTableAccounts,
        [user],
      );

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;
    });

    it("zap in direct - tokenB into single-sided tokenB pool", async () => {
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_MAX_PRICE,
        liquidity: new BN("1844674407370955161600"),
      });

      expect(poolBalances(svm, pool).tokenA.isZero()).to.be.true;

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenBMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = new BN("1000000000");
      const pre = snapshotUserBalances(svm, pool, user.publicKey);

      const { instructions, addressLookupTableAccounts } =
        await zapInDammV2Direct(
          svm,
          user.publicKey,
          inputTokenMint,
          pool,
          positionNftMint,
          zapInAmount,
        );

      sendV0Instructions(svm, instructions, addressLookupTableAccounts, [user]);

      const post = snapshotUserBalances(svm, pool, user.publicKey);

      // single-sided B pool: user's tokenA must be exactly unchanged (no swap)
      expect(post.tokenA.eq(pre.tokenA)).to.be.true;

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;
    });

    it("zap in direct - tokenA into single-sided tokenB pool (cross-side via Jupiter)", async () => {
      const swapPool = await createDammV2PoolWithConfig({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        configIndex: new BN(1),
        sqrtPrice: SQRT_PRICE_50A_50B,
      });

      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_MAX_PRICE,
        liquidity: new BN("1844674407370955161600"),
      });

      expect(poolBalances(svm, pool).tokenA.isZero()).to.be.true;

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenAMint;
      const outputTokenMint = poolState.tokenBMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = new BN("1000000000");

      const cpAmm = new CpAmm(createLiteSvmConnection(svm));
      const swapQuote = cpAmm.getQuote({
        inAmount: new BN(LAMPORTS_PER_SOL),
        inputTokenMint,
        slippage: 0.5,
        poolState: getDammV2Pool(svm, swapPool) as any,
        currentTime: Number(svm.getClock().unixTimestamp),
        currentSlot: Number(svm.getClock().slot),
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });
      const estimatedOut = swapQuote.swapOutAmount;

      restoreJupiterFetch = mockJupiterFetch(
        svm,
        user.publicKey,
        inputTokenMint,
        [{ outputMint: outputTokenMint, swapPool, outAmount: estimatedOut }],
      ).restore;

      const zap = new Zap(createLiteSvmConnection(svm));

      const jupiterQuote = await buildJupiterBuildResponse(
        svm,
        {
          outputMint: outputTokenMint,
          swapPool,
          outAmount: estimatedOut,
        },
        user.publicKey,
        inputTokenMint,
        new BN("1000000000"),
        estimatedOut,
      );

      const params = await zap.getZapInDammV2DirectPoolParams({
        user: user.publicKey,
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

      sendV0Instructions(
        svm,
        result.instructions,
        result.addressLookupTableAccounts,
        [user],
      );

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;
    });

    it("zap in direct - tokenA into single-sided tokenB pool (cross-side via DammV2 fallback, no Jupiter quote)", async () => {
      const pool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint,
        tokenBMint,
        sqrtPrice: SQRT_MAX_PRICE,
        liquidity: new BN("1844674407370955161600"),
      });

      expect(poolBalances(svm, pool).tokenA.isZero()).to.be.true;

      const poolState = getDammV2Pool(svm, pool);
      const inputTokenMint = poolState.tokenAMint;

      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = new BN("5000000");

      const cpAmm = new CpAmm(createLiteSvmConnection(svm));
      const dammV2Quote = cpAmm.getQuote({
        inAmount: zapInAmount,
        inputTokenMint,
        slippage: 0.5,
        poolState: getDammV2Pool(svm, pool) as any,
        currentTime: Number(svm.getClock().unixTimestamp),
        currentSlot: Number(svm.getClock().slot),
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });

      const zap = new Zap(createLiteSvmConnection(svm));

      const params = await zap.getZapInDammV2DirectPoolParams({
        user: user.publicKey,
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
      expect(params.swapInstructions.length).to.equal(0);

      const result = await zap.buildZapInDammV2Transaction(params);

      sendV0Instructions(
        svm,
        result.instructions,
        result.addressLookupTableAccounts,
        [user],
      );

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;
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

      const zapInAmount = new BN("1000000000");
      const { instructions, addressLookupTableAccounts } =
        await zapInDammV2Direct(
          svm,
          user.publicKey,
          inputTokenMint,
          pool,
          positionNftMint,
          zapInAmount,
        );

      sendV0Instructions(svm, instructions, addressLookupTableAccounts, [user]);

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;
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

      const zapInAmount = new BN("1000000000");
      const { instructions, addressLookupTableAccounts } =
        await zapInDammV2Direct(
          svm,
          user.publicKey,
          inputTokenMint,
          pool,
          positionNftMint,
          zapInAmount,
        );

      sendV0Instructions(svm, instructions, addressLookupTableAccounts, [user]);

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;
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

      const zapInAmount = new BN("1000000000");
      const { instructions, addressLookupTableAccounts } =
        await zapInDammV2Direct(
          svm,
          user.publicKey,
          inputTokenMint,
          pool,
          positionNftMint,
          zapInAmount,
        );

      sendV0Instructions(svm, instructions, addressLookupTableAccounts, [user]);

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;
    });
  });

  // Token A alone goes into a pool that holds both tokens, so the zap in swaps part of it through
  // the pool. The pool is small enough for that swap to move its price.
  describe("zap in bounds", () => {
    const zapInAmount = new BN("1000000000");
    let pool: PublicKey;
    let position: PublicKey;
    let positionNftMint: PublicKey;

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
      bounds?: { maxSqrtPricePostSwapChangeBps?: number; minLiquidity?: BN },
    ) {
      return zapInDammV2Direct(
        svm,
        user.publicKey,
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
      expectAnchorError(
        svm,
        (await zapIn(0)).instructions,
        [user],
        "ExceededSlippage",
      );

      const { instructions } = await zapIn(0, {
        maxSqrtPricePostSwapChangeBps: 1000,
      });
      sendInstructions(svm, instructions, [user]);

      expect(getDammV2Position(svm, position).unlockedLiquidity.gtn(0)).to.be
        .true;
    });

    it("fails below minLiquidity", async () => {
      // The accounts a zap in changes, to run it again from the same state.
      const { tokenAVault, tokenBVault } = getDammV2Pool(svm, pool);
      const accounts = [
        pool,
        position,
        tokenAVault,
        tokenBVault,
        getAssociatedTokenAddressSync(tokenAMint, user.publicKey),
        getAssociatedTokenAddressSync(tokenBMint, user.publicKey),
      ].map((address) => svm.getAccount(toAddress(address)));

      sendInstructions(svm, (await zapIn(1000)).instructions, [user]);
      const liquidity = getDammV2Position(svm, position).unlockedLiquidity;

      for (const account of accounts) {
        if (account.exists) {
          svm.setAccount(account);
        }
      }
      svm.expireBlockhash();

      expectAnchorError(
        svm,
        (await zapIn(1000, { minLiquidity: liquidity.addn(1) })).instructions,
        [user],
        "InsufficientLiquidity",
      );

      const { instructions } = await zapIn(1000, { minLiquidity: liquidity });
      sendInstructions(svm, instructions, [user]);

      expect(getDammV2Position(svm, position).unlockedLiquidity.eq(liquidity))
        .to.be.true;
    });
  });

  describe("zap in indirect", () => {
    it("zap in indirect - tokenC into tokenA-tokenB pool (proportional split)", async () => {
      const tokenCMint = createToken(svm, admin, admin.publicKey, null);
      mintToken(svm, admin, tokenCMint, admin, admin.publicKey);
      mintToken(svm, admin, tokenCMint, admin, user.publicKey);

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

      const zapInAmount = new BN("1000000000");

      const oneToken = new BN("1000000000");
      const cpAmm = new CpAmm(createLiteSvmConnection(svm));
      const quoteA = cpAmm.getQuote({
        inAmount: oneToken,
        inputTokenMint: tokenCMint,
        slippage: 0.5,
        poolState: getDammV2Pool(svm, swapPoolA) as any,
        currentTime: Number(svm.getClock().unixTimestamp),
        currentSlot: Number(svm.getClock().slot),
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });
      const quoteB = cpAmm.getQuote({
        inAmount: oneToken,
        inputTokenMint: tokenCMint,
        slippage: 0.5,
        poolState: getDammV2Pool(svm, swapPoolB) as any,
        currentTime: Number(svm.getClock().unixTimestamp),
        currentSlot: Number(svm.getClock().slot),
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });

      restoreJupiterFetch = mockJupiterFetch(svm, user.publicKey, tokenCMint, [
        {
          outputMint: poolState.tokenAMint,
          swapPool: swapPoolA,
          outAmount: quoteA.swapOutAmount
            .mul(new BN("2000000000"))
            .div(oneToken),
        },
        {
          outputMint: poolState.tokenBMint,
          swapPool: swapPoolB,
          outAmount: quoteB.swapOutAmount
            .mul(new BN("2000000000"))
            .div(oneToken),
        },
      ]).restore;

      const jupiterQuoteToA = await buildJupiterBuildResponse(
        svm,
        {
          outputMint: poolState.tokenAMint,
          swapPool: swapPoolA,
          outAmount: quoteA.swapOutAmount,
        },
        user.publicKey,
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
        user.publicKey,
        tokenCMint,
        oneToken,
        quoteB.swapOutAmount,
      );

      const { instructions, addressLookupTableAccounts } =
        await zapInDammV2Indirect(
          svm,
          user.publicKey,
          tokenCMint,
          pool,
          positionNftMint,
          zapInAmount,
          jupiterQuoteToA,
          jupiterQuoteToB,
        );

      sendV0Instructions(svm, instructions, addressLookupTableAccounts, [user]);

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;
    });

    it("zap in indirect - tokenC into single-sided tokenA pool", async () => {
      const tokenCMint = createToken(svm, admin, admin.publicKey, null);
      mintToken(svm, admin, tokenCMint, admin, admin.publicKey);
      mintToken(svm, admin, tokenCMint, admin, user.publicKey);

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
        liquidity: new BN("1844674407370955161600"),
      });

      expect(poolBalances(svm, pool).tokenB.isZero()).to.be.true;

      const poolState = getDammV2Pool(svm, pool);
      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = new BN("1000000000");

      const cpAmm = new CpAmm(createLiteSvmConnection(svm));
      const swapQuote = cpAmm.getQuote({
        inAmount: zapInAmount,
        inputTokenMint: tokenCMint,
        slippage: 0.5,
        poolState: getDammV2Pool(svm, swapPool) as any,
        currentTime: Number(svm.getClock().unixTimestamp),
        currentSlot: Number(svm.getClock().slot),
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });
      const estimatedOut = swapQuote.swapOutAmount;

      restoreJupiterFetch = mockJupiterFetch(svm, user.publicKey, tokenCMint, [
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
        user.publicKey,
        tokenCMint,
        new BN("1000000000"),
        estimatedOut,
      );

      const { instructions, addressLookupTableAccounts } =
        await zapInDammV2Indirect(
          svm,
          user.publicKey,
          tokenCMint,
          pool,
          positionNftMint,
          zapInAmount,
          jupiterQuoteToA,
          null,
        );

      const pre = snapshotUserBalances(svm, pool, user.publicKey);

      sendV0Instructions(svm, instructions, addressLookupTableAccounts, [user]);

      const post = snapshotUserBalances(svm, pool, user.publicKey);

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;

      expect(post.tokenB.eq(pre.tokenB)).to.be.true;
    });

    it("zap in indirect - tokenC into single-sided tokenB pool", async () => {
      const tokenCMint = createToken(svm, admin, admin.publicKey, null);
      mintToken(svm, admin, tokenCMint, admin, admin.publicKey);
      mintToken(svm, admin, tokenCMint, admin, user.publicKey);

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
        liquidity: new BN("1844674407370955161600"),
      });

      expect(poolBalances(svm, pool).tokenA.isZero()).to.be.true;

      const poolState = getDammV2Pool(svm, pool);
      const { positionNftMint } = await createPosition(svm, user, pool);

      const zapInAmount = new BN("1000000000");

      const cpAmm = new CpAmm(createLiteSvmConnection(svm));
      const swapQuote = cpAmm.getQuote({
        inAmount: zapInAmount,
        inputTokenMint: tokenCMint,
        slippage: 0.5,
        poolState: getDammV2Pool(svm, swapPool) as any,
        currentTime: Number(svm.getClock().unixTimestamp),
        currentSlot: Number(svm.getClock().slot),
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });
      const estimatedOut = swapQuote.swapOutAmount;

      restoreJupiterFetch = mockJupiterFetch(svm, user.publicKey, tokenCMint, [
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
        user.publicKey,
        tokenCMint,
        new BN("1000000000"),
        estimatedOut,
      );

      const { instructions, addressLookupTableAccounts } =
        await zapInDammV2Indirect(
          svm,
          user.publicKey,
          tokenCMint,
          pool,
          positionNftMint,
          zapInAmount,
          null,
          jupiterQuoteToB,
        );

      const pre = snapshotUserBalances(svm, pool, user.publicKey);

      sendV0Instructions(svm, instructions, addressLookupTableAccounts, [user]);

      const post = snapshotUserBalances(svm, pool, user.publicKey);

      const position = derivePositionAddress(positionNftMint);
      const positionState = getDammV2Position(svm, position);
      expect(positionState.unlockedLiquidity.gt(new BN(0))).to.be.true;

      expect(post.tokenA.eq(pre.tokenA)).to.be.true;
    });
  });
});
