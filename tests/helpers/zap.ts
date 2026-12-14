import { BN } from "@anchor-lang/core";
import { LiteSVM } from "litesvm";
import { Keypair, PublicKey } from "@solana/web3.js";
import { CpAmm } from "@meteora-ag/cp-amm-sdk";
import { StrategyType } from "@meteora-ag/dlmm";

import { Zap } from "../../src/zap";
import {
  estimateDlmmDirectSwap,
  estimateDlmmIndirectSwap,
  estimateDlmmProDirectSwap,
  estimateDlmmProIndirectSwap,
  estimateDlmmRebalanceSwap,
} from "../../src/helpers";
import { toAddressLookupTableAccounts } from "../../src/helpers/jupiter";
import {
  AMOUNT_IN_JUP_V6_REVERSE_OFFSET,
  JUP_V6_PROGRAM_ID,
} from "../../src/constants";
import {
  DlmmDirectRebalanceEstimate,
  DlmmDirectSwapEstimate,
  DlmmIndirectSwapEstimate,
  DlmmProDirectSwapEstimate,
  DlmmProIndirectSwapEstimate,
  DlmmProLeftoverParameters,
  DlmmProPositionRangeParameters,
  DlmmSingleSided,
  JupiterQuoteResponse,
  RebalanceDlmmPositionResponse,
  ZapConfig,
  ZapInstructionsResponse,
} from "../../src/types";
import { getDammV2OutputMint, getDammV2Pool } from "./damm_v2";
import { getDlmmOutputMint, getLbPair } from "./dlmm";
import { getDlmmProOutputMint, getDlmmProPool } from "./dlmm_pro";
import { getTokenBalance, getTokenProgram } from "./token";
import { TOKEN_DECIMALS } from "./token";
import { createLiteSvmConnection } from "./svm";
import { setLookupTable } from "./lookupTable";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  encodeJupRouteData,
  getDammV2SwapLeg,
  getDlmmSwapLeg,
  getJupRemainingAccounts,
  JupiterSwapLeg,
} from "./jupiter";

function getDammV2Quote(
  svm: LiteSVM,
  pool: PublicKey,
  inputTokenMint: PublicKey,
  amountIn: BN,
) {
  const poolState = getDammV2Pool(svm, pool);
  const cpAmm = new CpAmm(createLiteSvmConnection(svm));

  try {
    return cpAmm.getQuote({
      inAmount: amountIn,
      inputTokenMint,
      slippage: 0.5,
      poolState: poolState as any,
      currentTime: Number(svm.getClock().unixTimestamp),
      currentSlot: Number(svm.getClock().slot),
      tokenADecimal: TOKEN_DECIMALS,
      tokenBDecimal: TOKEN_DECIMALS,
    });
  } catch (e) {
    console.warn("getDammV2Quote failed:", e);
    return null;
  }
}

export async function zapOutDammV2(
  svm: LiteSVM,
  user: PublicKey,
  inputTokenMint: PublicKey,
  pool: PublicKey,
  amountIn: BN,
): Promise<ZapInstructionsResponse> {
  const zap = new Zap(createLiteSvmConnection(svm));
  const poolState = getDammV2Pool(svm, pool);
  const outputTokenMint = getDammV2OutputMint(poolState, inputTokenMint);

  const inputTokenProgram = getTokenProgram(svm, inputTokenMint);
  const outputTokenProgram = getTokenProgram(svm, outputTokenMint);

  const quote = getDammV2Quote(svm, pool, inputTokenMint, amountIn);

  return await zap.zapOutThroughDammV2({
    user,
    poolAddress: pool,
    inputMint: inputTokenMint,
    outputMint: outputTokenMint,
    inputTokenProgram,
    outputTokenProgram,
    amountIn,
    minimumSwapAmountOut: quote?.minSwapOutAmount ?? new BN(0),
    maxSwapAmount: amountIn,
    percentageToZapOut: 100,
  });
}

export async function zapInDammV2Direct(
  svm: LiteSVM,
  user: PublicKey,
  inputTokenMint: PublicKey,
  pool: PublicKey,
  positionNftMint: PublicKey,
  amountIn: BN,
  maxSlippageBps: number = 1000,
  bounds: { maxSqrtPricePostSwapChangeBps?: number; minLiquidity?: BN } = {},
): Promise<ZapInstructionsResponse> {
  const zap = new Zap(createLiteSvmConnection(svm));

  const dammV2Quote = getDammV2Quote(svm, pool, inputTokenMint, amountIn);

  const params = await zap.getZapInDammV2DirectPoolParams({
    user,
    inputTokenMint,
    amountIn,
    pool,
    positionNftMint,
    maxSqrtPriceChangeBps: maxSlippageBps,
    ...bounds,
    maxTransferAmountExtendPercentage: 20,
    jupiterQuoteOptions: { maxAccounts: 40 },
    slippageBps: 300,
    dammV2Quote,
    jupiterQuote: null,
  });

  return await zap.buildZapInDammV2Transaction(params);
}

export async function zapInDammV2Indirect(
  svm: LiteSVM,
  user: PublicKey,
  inputTokenMint: PublicKey,
  pool: PublicKey,
  positionNftMint: PublicKey,
  amountIn: BN,
  jupiterQuoteToA: JupiterQuoteResponse | null,
  jupiterQuoteToB: JupiterQuoteResponse | null,
  maxSlippageBps: number = 5000,
): Promise<ZapInstructionsResponse> {
  const zap = new Zap(createLiteSvmConnection(svm));

  const params = await zap.getZapInDammV2IndirectPoolParams({
    user,
    inputTokenMint,
    amountIn,
    pool,
    positionNftMint,
    maxSqrtPriceChangeBps: maxSlippageBps,
    maxTransferAmountExtendPercentage: 20,
    jupiterQuoteOptions: { maxAccounts: 40 },
    slippageBps: 300,
    jupiterQuoteToA,
    jupiterQuoteToB,
  });

  if (!params) {
    throw new Error("getZapInDammV2IndirectPoolParams returned null");
  }

  return await zap.buildZapInDammV2Transaction(params);
}

// jup v6 aggregator with route_plan that swaps through DAMM V2 pool
export async function zapOutJupV6ThroughDammv2(
  svm: LiteSVM,
  user: PublicKey,
  inputTokenMint: PublicKey,
  pool: PublicKey,
): Promise<ZapInstructionsResponse> {
  const poolState = getDammV2Pool(svm, pool);
  const outputTokenMint = getDammV2OutputMint(poolState, inputTokenMint);

  return await zapOutJupV6(
    svm,
    user,
    inputTokenMint,
    outputTokenMint,
    (userTokenInAccount, userTokenOutAccount) =>
      getDammV2SwapLeg(
        svm,
        pool,
        user,
        userTokenInAccount,
        userTokenOutAccount,
      ),
  );
}

// jup v6 aggregator with route_plan that swaps through DLMM pool
export async function zapOutJupV6ThroughDlmm(
  svm: LiteSVM,
  user: PublicKey,
  inputTokenMint: PublicKey,
  lbPair: PublicKey,
): Promise<ZapInstructionsResponse> {
  const lbPairState = getLbPair(svm, lbPair);
  const outputTokenMint = getDlmmOutputMint(lbPairState, inputTokenMint);

  return await zapOutJupV6(
    svm,
    user,
    inputTokenMint,
    outputTokenMint,
    (userTokenInAccount, userTokenOutAccount) =>
      getDlmmSwapLeg(
        svm,
        lbPair,
        user,
        userTokenInAccount,
        userTokenOutAccount,
        inputTokenMint,
      ),
  );
}

// Hand-built Jupiter v6 `route` instruction with a single swap leg, wrapped in the zap program's zapOut.
async function zapOutJupV6(
  svm: LiteSVM,
  user: PublicKey,
  inputTokenMint: PublicKey,
  outputTokenMint: PublicKey,
  getSwapLeg: (
    userTokenInAccount: PublicKey,
    userTokenOutAccount: PublicKey,
  ) => JupiterSwapLeg | Promise<JupiterSwapLeg>,
): Promise<ZapInstructionsResponse> {
  const zap = new Zap(createLiteSvmConnection(svm));

  const inputTokenProgram = getTokenProgram(svm, inputTokenMint);
  const outputTokenProgram = getTokenProgram(svm, outputTokenMint);

  const userTokenInAccount = getAssociatedTokenAddressSync(
    inputTokenMint,
    user,
    true,
    inputTokenProgram,
  );
  const userTokenOutAccount = getAssociatedTokenAddressSync(
    outputTokenMint,
    user,
    true,
    outputTokenProgram,
  );

  const preUserTokenBalance = getTokenBalance(svm, userTokenInAccount);

  const leg = await getSwapLeg(userTokenInAccount, userTokenOutAccount);
  const remainingAccounts = getJupRemainingAccounts(
    user,
    userTokenInAccount,
    userTokenOutAccount,
    outputTokenMint,
    leg,
  );

  // amount_in is the placeholder right after the route plan; the zap program splices the real amount in.
  const payloadData = encodeJupRouteData(new BN(0), leg.swapEnum);

  const { instructions } = await zap.zapOut({
    userTokenInAccount,
    zapOutParams: {
      percentage: 100,
      offsetAmountIn: payloadData.length - AMOUNT_IN_JUP_V6_REVERSE_OFFSET,
      preUserTokenBalance,
      maxSwapAmount: new BN("1000000000000"),
      payloadData,
    },
    remainingAccounts,
    ammProgram: JUP_V6_PROGRAM_ID,
    preInstructions: [],
    postInstructions: [],
  });

  // `zapOut` returns no lookup tables, so put the Jupiter accounts in one, as a client holding
  // Jupiter's tables would.
  const lookupTable = Keypair.generate().publicKey;
  const addresses = remainingAccounts.map((account) => account.pubkey);
  setLookupTable(svm, lookupTable, addresses);

  return {
    instructions,
    addressLookupTableAccounts: toAddressLookupTableAccounts({
      [lookupTable.toBase58()]: addresses.map((address) => address.toBase58()),
    }),
  };
}

export async function zapOutDlmm(
  svm: LiteSVM,
  user: PublicKey,
  inputTokenMint: PublicKey,
  lbPair: PublicKey,
  amountIn: BN,
): Promise<ZapInstructionsResponse> {
  const zap = new Zap(createLiteSvmConnection(svm));
  const lbPairState = getLbPair(svm, lbPair);
  const outputTokenMint = getDlmmOutputMint(lbPairState, inputTokenMint);

  return await zap.zapOutThroughDlmm({
    user,
    lbPairAddress: lbPair,
    inputMint: inputTokenMint,
    outputMint: outputTokenMint,
    inputTokenProgram: getTokenProgram(svm, inputTokenMint),
    outputTokenProgram: getTokenProgram(svm, outputTokenMint),
    amountIn,
    minimumSwapAmountOut: new BN(0),
    maxSwapAmount: amountIn,
    percentageToZapOut: 100,
  });
}

export type ZapInDlmmOptions = {
  // Bins on each side of the active bin for a balanced position, or on the one side
  // that is deposited for a single-sided position.
  binDelta?: number;
  singleSided?: DlmmSingleSided;
};

// Position range and active-bin preference for the requested deposit shape.
function getZapInDlmmRange(options: ZapInDlmmOptions): {
  minDeltaId: number;
  maxDeltaId: number;
  favorXInActiveId: boolean;
} {
  const binDelta = options.binDelta ?? 34;
  switch (options.singleSided) {
    case DlmmSingleSided.X:
      return { minDeltaId: 0, maxDeltaId: binDelta, favorXInActiveId: true };
    case DlmmSingleSided.Y:
      return { minDeltaId: -binDelta, maxDeltaId: 0, favorXInActiveId: false };
    default:
      return {
        minDeltaId: -binDelta,
        maxDeltaId: binDelta,
        favorXInActiveId: false,
      };
  }
}

// Estimate the pre-swap, build the direct zap-in params, and build the transactions for a
// fresh position. The input token must be token X or token Y of the pool.
export async function zapInDlmmDirect(
  svm: LiteSVM,
  user: PublicKey,
  inputTokenMint: PublicKey,
  lbPair: PublicKey,
  amountIn: BN,
  options: ZapInDlmmOptions = {},
): Promise<
  {
    position: Keypair;
    estimate: DlmmDirectSwapEstimate;
  } & ZapInstructionsResponse
> {
  const connection = createLiteSvmConnection(svm);
  const zap = new Zap(connection);
  const { minDeltaId, maxDeltaId, favorXInActiveId } =
    getZapInDlmmRange(options);

  const estimate = await estimateDlmmDirectSwap({
    user,
    amountIn,
    inputTokenMint,
    lbPair,
    connection,
    swapSlippageBps: 150,
    minDeltaId,
    maxDeltaId,
    strategy: StrategyType.Spot,
    jupiterQuoteOptions: { maxAccounts: 50 },
    singleSided: options.singleSided,
  });

  const params = await zap.getZapInDlmmDirectParams({
    user,
    directSwapEstimate: estimate.result,
    maxActiveBinSlippage: 50,
    favorXInActiveId,
    maxTransferAmountExtendPercentage: 20,
    ...estimate.context,
  });

  const position = Keypair.generate();
  const result = await zap.buildZapInDlmmTransaction({
    ...params,
    position: position.publicKey,
  });

  return { position, estimate, ...result };
}

// Same as zapInDlmmDirect for an input token that is neither token X nor token Y, so the
// needed side(s) are bought through Jupiter.
export async function zapInDlmmIndirect(
  svm: LiteSVM,
  user: PublicKey,
  inputTokenMint: PublicKey,
  lbPair: PublicKey,
  amountIn: BN,
  options: ZapInDlmmOptions = {},
  config: ZapConfig = {},
): Promise<
  {
    position: Keypair;
    estimate: DlmmIndirectSwapEstimate;
  } & ZapInstructionsResponse
> {
  const connection = createLiteSvmConnection(svm);
  const zap = new Zap(connection, config);
  const { minDeltaId, maxDeltaId, favorXInActiveId } =
    getZapInDlmmRange(options);

  const estimate = await estimateDlmmIndirectSwap({
    user,
    amountIn,
    inputTokenMint,
    lbPair,
    connection,
    swapSlippageBps: 150,
    minDeltaId,
    maxDeltaId,
    strategy: StrategyType.Spot,
    jupiterQuoteOptions: { maxAccounts: 50 },
    singleSided: options.singleSided,
    config,
  });

  const params = await zap.getZapInDlmmIndirectParams({
    user,
    indirectSwapEstimate: estimate.result,
    maxActiveBinSlippage: 50,
    favorXInActiveId,
    maxTransferAmountExtendPercentage: 20,
    ...estimate.context,
  });

  const position = Keypair.generate();
  const result = await zap.buildZapInDlmmTransaction({
    ...params,
    position: position.publicKey,
  });

  return { position, estimate, ...result };
}

// Estimate the balancing swap and build the transactions that re-center an existing
// position `binDelta` bins either side of the current active bin.
export async function rebalanceDlmmPosition(
  svm: LiteSVM,
  user: PublicKey,
  lbPair: PublicKey,
  position: PublicKey,
  binDelta: number = 34,
): Promise<
  RebalanceDlmmPositionResponse & { estimate: DlmmDirectRebalanceEstimate }
> {
  const connection = createLiteSvmConnection(svm);
  const zap = new Zap(connection);

  const estimate = await estimateDlmmRebalanceSwap({
    user,
    lbPair,
    position,
    connection,
    swapSlippageBps: 150,
    minDeltaId: -binDelta,
    maxDeltaId: binDelta,
    strategy: StrategyType.Spot,
    jupiterQuoteOptions: { maxAccounts: 50 },
  });

  const result = await zap.rebalanceDlmmPosition({
    user,
    liquiditySlippageBps: 50,
    favorXInActiveId: false,
    directSwapEstimate: estimate.result,
    ...estimate.context,
  });

  return { estimate, ...result };
}

export async function zapOutDlmmPro(
  svm: LiteSVM,
  user: PublicKey,
  inputTokenMint: PublicKey,
  pool: PublicKey,
  amountIn: BN,
): Promise<ZapInstructionsResponse> {
  const zap = new Zap(createLiteSvmConnection(svm));
  const poolState = await getDlmmProPool(svm, pool);
  const outputTokenMint = getDlmmProOutputMint(poolState, inputTokenMint);

  return await zap.zapOutThroughDlmmPro({
    user,
    poolAddress: pool,
    inputMint: inputTokenMint,
    outputMint: outputTokenMint,
    inputTokenProgram: getTokenProgram(svm, inputTokenMint),
    outputTokenProgram: getTokenProgram(svm, outputTokenMint),
    amountIn,
    minimumSwapAmountOut: new BN(0),
    maxSwapAmount: amountIn,
    percentageToZapOut: 100,
  });
}

export type ZapInDlmmProOptions = {
  // Multiplier slippage bound from the estimate. No bound when omitted.
  getMinMultiplier?: (estimatedMultiplier: BN) => BN;
  leftover?: DlmmProLeftoverParameters;
};

const ZAP_IN_DLMM_PRO_MAX_TICK_SLIPPAGE = 10;

// Estimate the pre-swap, build the direct zap-in params, and build the instructions for a new
// position. The input token must be token X or token Y of the pool.
export async function zapInDlmmProDirect(
  svm: LiteSVM,
  user: PublicKey,
  inputTokenMint: PublicKey,
  pool: PublicKey,
  amountIn: BN,
  ranges: DlmmProPositionRangeParameters[],
  options: ZapInDlmmProOptions = {},
): Promise<
  {
    nftMint: Keypair;
    estimate: DlmmProDirectSwapEstimate;
  } & ZapInstructionsResponse
> {
  const connection = createLiteSvmConnection(svm);
  const zap = new Zap(connection);

  const estimate = await estimateDlmmProDirectSwap({
    user,
    amountIn,
    inputTokenMint,
    pool,
    connection,
    swapSlippageBps: 150,
    ranges,
    jupiterQuoteOptions: { maxAccounts: 50 },
  });

  const params = await zap.getZapInDlmmProDirectParams({
    user,
    directSwapEstimate: estimate.result,
    maxTickSlippage: ZAP_IN_DLMM_PRO_MAX_TICK_SLIPPAGE,
    minMultiplier: options.getMinMultiplier?.(estimate.result.multiplier),
    leftover: options.leftover,
    maxTransferAmountExtendPercentage: 20,
    ...estimate.context,
  });

  const nftMint = Keypair.generate();
  const result = await zap.buildZapInDlmmProTransaction({
    ...params,
    nftMint: nftMint.publicKey,
  });

  return { nftMint, estimate, ...result };
}

// Same as zapInDlmmProDirect for an input token that is neither token X nor token Y, so the
// needed side(s) are bought through Jupiter.
export async function zapInDlmmProIndirect(
  svm: LiteSVM,
  user: PublicKey,
  inputTokenMint: PublicKey,
  pool: PublicKey,
  amountIn: BN,
  ranges: DlmmProPositionRangeParameters[],
  options: ZapInDlmmProOptions = {},
): Promise<
  {
    nftMint: Keypair;
    estimate: DlmmProIndirectSwapEstimate;
  } & ZapInstructionsResponse
> {
  const connection = createLiteSvmConnection(svm);
  const zap = new Zap(connection);

  const estimate = await estimateDlmmProIndirectSwap({
    user,
    amountIn,
    inputTokenMint,
    pool,
    connection,
    swapSlippageBps: 150,
    ranges,
    jupiterQuoteOptions: { maxAccounts: 50 },
  });

  const params = await zap.getZapInDlmmProIndirectParams({
    user,
    indirectSwapEstimate: estimate.result,
    maxTickSlippage: ZAP_IN_DLMM_PRO_MAX_TICK_SLIPPAGE,
    minMultiplier: options.getMinMultiplier?.(estimate.result.multiplier),
    leftover: options.leftover,
    maxTransferAmountExtendPercentage: 20,
    ...estimate.context,
  });

  const nftMint = Keypair.generate();
  const result = await zap.buildZapInDlmmProTransaction({
    ...params,
    nftMint: nftMint.publicKey,
  });

  return { nftMint, estimate, ...result };
}
