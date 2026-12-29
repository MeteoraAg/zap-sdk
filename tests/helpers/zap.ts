import {
  generateKeyPairSigner,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { LiteSVM } from "litesvm";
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
import {
  AMOUNT_IN_JUP_V6_REVERSE_OFFSET,
  JUP_V6_PROGRAM_ADDRESS,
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
} from "../../src";
import { getDammV2OutputMint, getDammV2Pool } from "./damm_v2";
import { getDlmmOutputMint, getLbPair } from "./dlmm";
import { getDlmmProOutputMint, getDlmmProPool } from "./dlmm_pro";
import {
  getAssociatedTokenAddress,
  getTokenBalance,
  getTokenProgram,
  TOKEN_DECIMALS,
} from "./token";
import { createSvmRpc } from "./rpc";
import { setLookupTable } from "./lookupTable";
import {
  encodeJupRouteData,
  getDammV2SwapLeg,
  getDlmmSwapLeg,
  getJupRemainingAccounts,
  JupiterSwapLeg,
} from "./jupiter";

function getDammV2Quote(
  svm: LiteSVM,
  pool: Address,
  inputTokenMint: Address,
  amountIn: bigint,
) {
  const poolState = getDammV2Pool(svm, pool);
  const cpAmm = new CpAmm(createSvmRpc(svm));

  try {
    return cpAmm.getQuote({
      inAmount: amountIn,
      inputTokenMint,
      slippage: 50,
      poolState,
      currentTime: svm.getClock().unixTimestamp,
      currentSlot: svm.getClock().slot,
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
  user: KeyPairSigner,
  inputTokenMint: Address,
  pool: Address,
  amountIn: bigint,
): Promise<ZapInstructionsResponse> {
  const zap = new Zap(createSvmRpc(svm));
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
    minimumSwapAmountOut: quote?.minSwapOutAmount ?? 0n,
    maxSwapAmount: amountIn,
    percentageToZapOut: 100,
  });
}

export async function zapInDammV2Direct(
  svm: LiteSVM,
  user: KeyPairSigner,
  inputTokenMint: Address,
  pool: Address,
  positionNftMint: Address,
  amountIn: bigint,
  maxSlippageBps: number = 1000,
  bounds: {
    maxSqrtPricePostSwapChangeBps?: number;
    minLiquidity?: bigint;
  } = {},
): Promise<ZapInstructionsResponse> {
  const zap = new Zap(createSvmRpc(svm));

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
  user: KeyPairSigner,
  inputTokenMint: Address,
  pool: Address,
  positionNftMint: Address,
  amountIn: bigint,
  jupiterQuoteToA: JupiterQuoteResponse | null,
  jupiterQuoteToB: JupiterQuoteResponse | null,
  maxSlippageBps: number = 5000,
): Promise<ZapInstructionsResponse> {
  const zap = new Zap(createSvmRpc(svm));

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
  user: Address,
  inputTokenMint: Address,
  pool: Address,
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
  user: Address,
  inputTokenMint: Address,
  lbPair: Address,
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
  user: Address,
  inputTokenMint: Address,
  outputTokenMint: Address,
  getSwapLeg: (
    userTokenInAccount: Address,
    userTokenOutAccount: Address,
  ) => JupiterSwapLeg | Promise<JupiterSwapLeg>,
): Promise<ZapInstructionsResponse> {
  const zap = new Zap(createSvmRpc(svm));

  const inputTokenProgram = getTokenProgram(svm, inputTokenMint);
  const outputTokenProgram = getTokenProgram(svm, outputTokenMint);

  const userTokenInAccount = await getAssociatedTokenAddress(
    inputTokenMint,
    user,
    inputTokenProgram,
  );
  const userTokenOutAccount = await getAssociatedTokenAddress(
    outputTokenMint,
    user,
    outputTokenProgram,
  );

  const preUserTokenBalance = getTokenBalance(svm, userTokenInAccount);

  const leg = await getSwapLeg(userTokenInAccount, userTokenOutAccount);
  const remainingAccounts = await getJupRemainingAccounts(
    user,
    userTokenInAccount,
    userTokenOutAccount,
    outputTokenMint,
    leg,
  );

  // amount_in is the placeholder right after the route plan; the zap program splices the real amount in.
  const payloadData = encodeJupRouteData(0n, leg.swapEnum);

  const { instructions } = await zap.zapOut({
    userTokenInAccount,
    zapOutParams: {
      percentage: 100,
      offsetAmountIn: payloadData.length - AMOUNT_IN_JUP_V6_REVERSE_OFFSET,
      preUserTokenBalance,
      maxSwapAmount: 1_000_000_000_000n,
      payloadData,
    },
    remainingAccounts,
    ammProgram: JUP_V6_PROGRAM_ADDRESS,
    preInstructions: [],
    postInstructions: [],
  });

  // `zapOut` returns no lookup tables, so put the Jupiter accounts in one, as a client holding
  // Jupiter's tables would.
  const lookupTable = (await generateKeyPairSigner()).address;
  const addresses = remainingAccounts.map((account) => account.address);
  setLookupTable(svm, lookupTable, addresses);

  return {
    instructions,
    addressesByLookupTableAddress: { [lookupTable]: addresses },
  };
}

export async function zapOutDlmm(
  svm: LiteSVM,
  user: KeyPairSigner,
  inputTokenMint: Address,
  lbPair: Address,
  amountIn: bigint,
): Promise<ZapInstructionsResponse> {
  const zap = new Zap(createSvmRpc(svm));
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
    minimumSwapAmountOut: 0n,
    maxSwapAmount: amountIn,
    percentageToZapOut: 100,
  });
}

export type ZapInDlmmOptions = {
  // Bins on each side of the active bin for a balanced position, or on the one side
  // that is deposited for a single-sided position.
  binDelta?: number;
  // Takes the place of the range `binDelta` gives.
  range?: { minDeltaId: number; maxDeltaId: number };
  favorXInActiveId?: boolean;
  singleSided?: DlmmSingleSided;
  maxActiveBinSlippage?: number;
};

// Position range and active-bin preference for the requested deposit shape.
function getZapInDlmmRange(options: ZapInDlmmOptions): {
  minDeltaId: number;
  maxDeltaId: number;
  favorXInActiveId: boolean;
} {
  const binDelta = options.binDelta ?? 34;
  if (options.range) {
    return {
      ...options.range,
      favorXInActiveId: options.favorXInActiveId ?? false,
    };
  }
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
  user: KeyPairSigner,
  inputTokenMint: Address,
  lbPair: Address,
  amountIn: bigint,
  options: ZapInDlmmOptions = {},
  config: ZapConfig = {},
): Promise<
  {
    position: KeyPairSigner;
    estimate: DlmmDirectSwapEstimate;
  } & ZapInstructionsResponse
> {
  const rpc = createSvmRpc(svm);
  const zap = new Zap(rpc, config);
  const { minDeltaId, maxDeltaId, favorXInActiveId } =
    getZapInDlmmRange(options);

  const estimate = await estimateDlmmDirectSwap({
    user: user.address,
    amountIn,
    inputTokenMint,
    lbPair,
    rpc,
    swapSlippageBps: 150,
    minDeltaId,
    maxDeltaId,
    strategy: StrategyType.Spot,
    jupiterQuoteOptions: { maxAccounts: 50 },
    favorXInActiveId,
    singleSided: options.singleSided,
    config,
  });

  const params = await zap.getZapInDlmmDirectParams({
    user,
    directSwapEstimate: estimate.result,
    maxActiveBinSlippage: options.maxActiveBinSlippage ?? 50,
    favorXInActiveId,
    maxTransferAmountExtendPercentage: 20,
    ...estimate.context,
  });

  const position = await generateKeyPairSigner();
  const result = await zap.buildZapInDlmmTransaction({
    ...params,
    position,
  });

  return { position, estimate, ...result };
}

// Same as zapInDlmmDirect for an input token that is neither token X nor token Y, so the
// needed side(s) are bought through Jupiter.
export async function zapInDlmmIndirect(
  svm: LiteSVM,
  user: KeyPairSigner,
  inputTokenMint: Address,
  lbPair: Address,
  amountIn: bigint,
  options: ZapInDlmmOptions = {},
  config: ZapConfig = {},
): Promise<
  {
    position: KeyPairSigner;
    estimate: DlmmIndirectSwapEstimate;
  } & ZapInstructionsResponse
> {
  const rpc = createSvmRpc(svm);
  const zap = new Zap(rpc, config);
  const { minDeltaId, maxDeltaId, favorXInActiveId } =
    getZapInDlmmRange(options);

  const estimate = await estimateDlmmIndirectSwap({
    user: user.address,
    amountIn,
    inputTokenMint,
    lbPair,
    rpc,
    swapSlippageBps: 150,
    minDeltaId,
    maxDeltaId,
    strategy: StrategyType.Spot,
    jupiterQuoteOptions: { maxAccounts: 50 },
    favorXInActiveId,
    singleSided: options.singleSided,
    config,
  });

  const params = await zap.getZapInDlmmIndirectParams({
    user,
    indirectSwapEstimate: estimate.result,
    maxActiveBinSlippage: options.maxActiveBinSlippage ?? 50,
    favorXInActiveId,
    maxTransferAmountExtendPercentage: 20,
    ...estimate.context,
  });

  const position = await generateKeyPairSigner();
  const result = await zap.buildZapInDlmmTransaction({
    ...params,
    position,
  });

  return { position, estimate, ...result };
}

// Estimate the balancing swap and build the transactions that re-center an existing
// position to `range` around the current active bin.
export async function rebalanceDlmmPosition(
  svm: LiteSVM,
  user: KeyPairSigner,
  lbPair: Address,
  position: Address,
  range: {
    minDeltaId: number;
    maxDeltaId: number;
    favorXInActiveId?: boolean;
  } = { minDeltaId: -34, maxDeltaId: 34 },
  config: ZapConfig = {},
): Promise<
  RebalanceDlmmPositionResponse & { estimate: DlmmDirectRebalanceEstimate }
> {
  const rpc = createSvmRpc(svm);
  const zap = new Zap(rpc, config);

  const estimate = await estimateDlmmRebalanceSwap({
    user: user.address,
    lbPair,
    position,
    rpc,
    swapSlippageBps: 150,
    ...range,
    strategy: StrategyType.Spot,
    jupiterQuoteOptions: { maxAccounts: 50 },
    config,
  });

  const result = await zap.rebalanceDlmmPosition({
    user,
    liquiditySlippageBps: 50,
    favorXInActiveId: range.favorXInActiveId ?? false,
    directSwapEstimate: estimate.result,
    ...estimate.context,
  });

  return { estimate, ...result };
}

export async function zapOutDlmmPro(
  svm: LiteSVM,
  user: KeyPairSigner,
  inputTokenMint: Address,
  pool: Address,
  amountIn: bigint,
): Promise<ZapInstructionsResponse> {
  const zap = new Zap(createSvmRpc(svm));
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
    minimumSwapAmountOut: 0n,
    maxSwapAmount: amountIn,
    percentageToZapOut: 100,
  });
}

export type ZapInDlmmProOptions = {
  // Multiplier slippage bound from the estimate. No bound when omitted.
  getMinMultiplier?: (estimatedMultiplier: bigint) => bigint;
  leftover?: DlmmProLeftoverParameters;
  swapSlippageBps?: number;
};

const ZAP_IN_DLMM_PRO_MAX_TICK_SLIPPAGE = 10;

// Estimate the pre-swap, build the direct zap-in params, and build the instructions for a new
// position. The input token must be token X or token Y of the pool.
export async function zapInDlmmProDirect(
  svm: LiteSVM,
  user: KeyPairSigner,
  inputTokenMint: Address,
  pool: Address,
  amountIn: bigint,
  ranges: DlmmProPositionRangeParameters[],
  options: ZapInDlmmProOptions = {},
  config: ZapConfig = {},
): Promise<
  {
    nftMint: KeyPairSigner;
    estimate: DlmmProDirectSwapEstimate;
  } & ZapInstructionsResponse
> {
  const rpc = createSvmRpc(svm);
  const zap = new Zap(rpc, config);

  const estimate = await estimateDlmmProDirectSwap({
    user: user.address,
    amountIn,
    inputTokenMint,
    pool,
    rpc,
    swapSlippageBps: options.swapSlippageBps ?? 150,
    ranges,
    jupiterQuoteOptions: { maxAccounts: 50 },
    config,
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

  const nftMint = await generateKeyPairSigner();
  const result = await zap.buildZapInDlmmProTransaction({
    ...params,
    nftMint,
  });

  return { nftMint, estimate, ...result };
}

// Same as zapInDlmmProDirect for an input token that is neither token X nor token Y, so the
// needed side(s) are bought through Jupiter.
export async function zapInDlmmProIndirect(
  svm: LiteSVM,
  user: KeyPairSigner,
  inputTokenMint: Address,
  pool: Address,
  amountIn: bigint,
  ranges: DlmmProPositionRangeParameters[],
  options: ZapInDlmmProOptions = {},
): Promise<
  {
    nftMint: KeyPairSigner;
    estimate: DlmmProIndirectSwapEstimate;
  } & ZapInstructionsResponse
> {
  const rpc = createSvmRpc(svm);
  const zap = new Zap(rpc);

  const estimate = await estimateDlmmProIndirectSwap({
    user: user.address,
    amountIn,
    inputTokenMint,
    pool,
    rpc,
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

  const nftMint = await generateKeyPairSigner();
  const result = await zap.buildZapInDlmmProTransaction({
    ...params,
    nftMint,
  });

  return { nftMint, estimate, ...result };
}
