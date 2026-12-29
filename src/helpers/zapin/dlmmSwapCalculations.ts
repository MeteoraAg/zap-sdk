import type { Address } from "@solana/kit";
import DLMM, {
  BinArrayAccount,
  BinLiquidity,
  getBinArrayLowerUpperBinId,
  PositionBinData,
  StrategyType,
  toAmountsBothSideByStrategy,
} from "@meteora-ag/dlmm";
import {
  SwapQuoteResult,
  DlmmIndirectSwapEstimate,
  DlmmSwapType,
  DlmmDirectSwapQuoteRoute,
  DlmmSingleSided,
  EstimateDlmmDirectSwapParams,
  EstimateDlmmIndirectSwapParams,
  EstimateDlmmRebalanceSwapParams,
  DlmmIndirectSwapEstimateContext,
  DlmmDirectRebalanceEstimate,
  DlmmDirectSwapEstimate,
  DlmmDirectEstimateResult,
  JupiterQueryParams,
  ZapConfig,
} from "../../types";
import Decimal from "decimal.js";
import { getJupiterQuote } from "../jupiter";

// Constants
const TOLERANCE = new Decimal(0.0001); // 0.01%
const BINARY_SEARCH_MAX_ITERATIONS = 20;
const BINARY_SEARCH_MIN_DELTA = 1n;
const SWAP_BIN_ARRAY_COUNT = 4;

interface BinAmountDistribution {
  binId: number;
  amountX: bigint;
  amountY: bigint;
  price: string;
}

interface EstimateDlmmDirectSwapCoreParams {
  user: Address;
  tokenXAmount: bigint;
  tokenYAmount: bigint;
  dlmm: DLMM;
  swapSlippageBps: number;
  minDeltaId: number;
  maxDeltaId: number;
  strategy: StrategyType;
  singleSided?: DlmmSingleSided;
  /** Bins of the position whose liquidity is withdrawn before the swap. */
  withdrawnBins?: PositionBinData[];
  jupiterQuoteOptions?: JupiterQueryParams;
  config?: ZapConfig;
}

/** The one token that a range on one side of the pool price takes. */
function getSingleSidedOfRange(
  minDeltaId: number,
  maxDeltaId: number,
  favorXInActiveId: boolean,
): DlmmSingleSided | undefined {
  const maxDeltaIdOfY = favorXInActiveId ? -1 : 0;
  if (maxDeltaId <= maxDeltaIdOfY) {
    return DlmmSingleSided.Y;
  }
  return minDeltaId > maxDeltaIdOfY ? DlmmSingleSided.X : undefined;
}

/** The bin arrays as the withdrawal of `withdrawnBins` leaves them. */
function withdrawFromBinArrays(
  binArrays: BinArrayAccount[],
  withdrawnBins: PositionBinData[],
): BinArrayAccount[] {
  const withdrawn = new Map(withdrawnBins.map((bin) => [bin.binId, bin]));
  return binArrays.map(({ publicKey, account }) => {
    const [lowerBinId] = getBinArrayLowerUpperBinId(account.index);
    const bins = account.bins.map((bin, i) => {
      const position = withdrawn.get(lowerBinId + i);
      return position
        ? {
            ...bin,
            amountX: bin.amountX - BigInt(position.positionXAmount),
            amountY: bin.amountY - BigInt(position.positionYAmount),
          }
        : bin;
    });
    return { publicKey, account: { ...account, bins } };
  });
}

function getBinAmountDistribution(
  dlmm: DLMM,
  activeBin: BinLiquidity,
  minBinId: number,
  maxBinId: number,
  tokenXAmount: bigint,
  tokenYAmount: bigint,
  bins: BinLiquidity[],
  strategy: StrategyType,
): BinAmountDistribution[] {
  const amountDistribution = toAmountsBothSideByStrategy(
    activeBin.binId,
    dlmm.lbPair.binStep,
    minBinId,
    maxBinId,
    tokenXAmount,
    tokenYAmount,
    activeBin.xAmount,
    activeBin.yAmount,
    strategy,
    dlmm.tokenX.mint,
    dlmm.tokenY.mint,
    dlmm.clock,
  );
  const binAmountDistribution = bins
    .filter((bin) => bin.binId >= minBinId && bin.binId <= maxBinId) // direct estimate route passes extra bins so we need to filter them out
    .map((bin, i) => ({
      binId: bin.binId,
      amountX: amountDistribution[i].amountX,
      amountY: amountDistribution[i].amountY,
      price: bin.price,
    }));

  if (binAmountDistribution.length !== amountDistribution.length) {
    throw new Error("binAmountDistribution length mismatch");
  }

  return binAmountDistribution;
}

/**
 * Calculate the value ratio of tokenX to tokenY using bin array prices
 * the ratio is thesum of y token in each bin vs the sum of x token multiply by price of y/x in each bin
 */
function calculateValueRatio(
  binAmountDistribution: BinAmountDistribution[],
): Decimal {
  const totalXAmountInTermsOfY = binAmountDistribution.reduce((acc, bin) => {
    const xInTermsOfY = new Decimal(bin.amountX.toString()).mul(
      new Decimal(bin.price),
    );
    return acc.add(xInTermsOfY);
  }, new Decimal(0));
  const totalYAmount = binAmountDistribution.reduce((acc, bin) => {
    return acc.add(new Decimal(bin.amountY.toString()));
  }, new Decimal(0));

  if (totalYAmount.isZero()) {
    return new Decimal(Infinity);
  }
  if (totalXAmountInTermsOfY.isZero()) {
    return new Decimal(0);
  }

  return totalXAmountInTermsOfY.div(totalYAmount);
}

/**
 * Fast estimation of swap output for binary search iterations
 * Uses the effective rate from an actual quote (which already includes slippage/fees)
 */
function estimateSwapOutput(inAmount: bigint, effectiveRate: Decimal): bigint {
  const inAmountDecimal = new Decimal(inAmount.toString());
  const estimatedOutput = inAmountDecimal.mul(effectiveRate);

  return BigInt(estimatedOutput.floor().toFixed());
}

async function getBestSwapQuoteJupiterDlmm(
  dlmm: DLMM,
  user: Address,
  inMint: Address,
  outMint: Address,
  inAmount: bigint,
  swapSlippageBps: number,
  swapForY: boolean,
  binArrays: BinArrayAccount[],
  config?: ZapConfig,
  jupiterQuoteOptions?: JupiterQueryParams,
): Promise<SwapQuoteResult | null> {
  let dlmmQuoteResult = null;
  try {
    dlmmQuoteResult = dlmm.swapQuote(
      inAmount,
      swapForY,
      swapSlippageBps,
      binArrays,
    );
  } catch (error) {
    // dlmm quote can fail, if the pool has insufficient liquidity
    console.error("Error getting DLMM quote, using jupiter quote only:", error);
  }
  // Jupiter quote with jupiterQuoteOptions.
  // Not equivalent to Jupiter UI. Caller must validate outAmount.
  const jupiterQuoteResult = await getJupiterQuote(
    {
      inputMint: inMint,
      outputMint: outMint,
      amount: inAmount,
      user,
      queryParams: {
        slippageBps: swapSlippageBps,
        ...jupiterQuoteOptions,
      },
    },
    config,
  );

  // normalizing the quote interface
  const jupiterQuote = jupiterQuoteResult
    ? {
        inAmount: BigInt(jupiterQuoteResult.inAmount),
        outAmount: BigInt(jupiterQuoteResult.outAmount),
        route: DlmmDirectSwapQuoteRoute.Jupiter as const,
        originalQuote: jupiterQuoteResult,
      }
    : null;
  const dlmmQuote = dlmmQuoteResult
    ? {
        inAmount: dlmmQuoteResult.consumedInAmount,
        outAmount: dlmmQuoteResult.minOutAmount,
        route: DlmmDirectSwapQuoteRoute.Dlmm as const,
        originalQuote: dlmmQuoteResult,
      }
    : null;

  if (!dlmmQuote && !jupiterQuote) return null;
  if (!dlmmQuote) return jupiterQuote;
  if (!jupiterQuote) return dlmmQuote;

  return jupiterQuote.outAmount > dlmmQuote.outAmount
    ? jupiterQuote
    : dlmmQuote;
}

function calculateInitialSwapEstimate(
  tokenXAmount: bigint,
  tokenYAmount: bigint,
  currentPrice: Decimal,
): bigint {
  const valueX = new Decimal(tokenXAmount.toString()).mul(currentPrice);
  const valueY = new Decimal(tokenYAmount.toString());

  const diff = valueX.sub(valueY);

  if (diff.abs().div(valueX.add(valueY)).lt(TOLERANCE)) {
    return 0n;
  }

  // Handle negative case (Y side has excess), should not happen as we already checked the trade direction
  if (diff.lte(0)) {
    return 0n;
  }

  const swapValue = diff.div(2);
  const swapAmount = swapValue.div(currentPrice);

  return BigInt(swapAmount.floor().toFixed());
}

function binarySearchRefineDirectSwapAmount(
  dlmm: DLMM,
  initialActiveBin: BinLiquidity,
  initialMinBinId: number,
  initialMaxBinId: number,
  minDeltaId: number,
  maxDeltaId: number,
  tokenXAmount: bigint,
  tokenYAmount: bigint,
  bins: BinLiquidity[],
  strategy: StrategyType,
  initialEffectiveSwapRate: Decimal,
  swapDirection: DlmmSwapType,
  initialRoute: DlmmDirectSwapQuoteRoute,
  swapSlippageBps: number,
  binArrayForSwap: BinArrayAccount[],
): bigint {
  let left = 0n;
  let right = swapDirection === DlmmSwapType.XToY ? tokenXAmount : tokenYAmount;
  let best = (left + right) / 2n;
  let effectiveSwapRate = initialEffectiveSwapRate;
  let activeBin = initialActiveBin;
  let minBinId = initialMinBinId;
  let maxBinId = initialMaxBinId;
  let route = initialRoute;

  for (let i = 0; i < BINARY_SEARCH_MAX_ITERATIONS; i++) {
    const mid = (left + right) / 2n;

    // Stop if search space is too small
    if (right - left <= BINARY_SEARCH_MIN_DELTA) {
      best = mid;
      break;
    }

    if (route === DlmmDirectSwapQuoteRoute.Dlmm) {
      // if dlmm route is better, refresh dlmm quote for better accuracy since its fast enough
      try {
        const dlmmQuote = dlmm.swapQuote(
          mid,
          swapDirection === DlmmSwapType.XToY,
          swapSlippageBps,
          binArrayForSwap,
        );
        effectiveSwapRate = new Decimal(dlmmQuote.minOutAmount.toString()).div(
          new Decimal(dlmmQuote.consumedInAmount.toString()),
        );
        // TODO: if we change the dlmm-sdk to return the activeBin.id, we can diirectly use that
        const newActiveBin = bins.find(
          (x) => x.price === dlmmQuote.endPrice.toString(),
        );
        if (
          newActiveBin &&
          Math.abs(newActiveBin.binId - initialActiveBin.binId) <=
            SWAP_BIN_ARRAY_COUNT // check if new bin will be within the amount of bins that we initially fetched
        ) {
          activeBin = newActiveBin;
          minBinId = newActiveBin.binId + minDeltaId;
          maxBinId = newActiveBin.binId + maxDeltaId;
        } else {
          // do not refine, the bins that were swapped through exceed the amount of bins that we initially fetched
        }
      } catch (error) {
        // dlmm quote can fail, if the pool has insufficient liquidity
        console.error(
          "Error getting DLMM quote, using jupiter quote only:",
          error,
        );
        route = DlmmDirectSwapQuoteRoute.Jupiter;
      }
    }

    const estimatedOutput = estimateSwapOutput(mid, effectiveSwapRate);
    const postSwapX =
      swapDirection === DlmmSwapType.XToY
        ? tokenXAmount - mid
        : tokenXAmount + estimatedOutput;
    const postSwapY =
      swapDirection === DlmmSwapType.XToY
        ? tokenYAmount + estimatedOutput
        : tokenYAmount - mid;
    const postSwapBinAmountDistribution = getBinAmountDistribution(
      dlmm,
      activeBin,
      minBinId,
      maxBinId,
      postSwapX,
      postSwapY,
      bins,
      strategy,
    );
    const ratio = calculateValueRatio(postSwapBinAmountDistribution);

    if (ratio.sub(1).abs().lt(TOLERANCE)) {
      best = mid;
      break;
    }

    // Adjust binary search bounds based on ratio and swap direction
    if (swapDirection === DlmmSwapType.XToY) {
      if (ratio.gt(1)) {
        left = mid; // Too much X, need to swap more X
      } else {
        right = mid; // Too much Y, need to swap less X
      }
    } else {
      if (ratio.gt(1)) {
        right = mid; // Too much X, need to swap less Y
      } else {
        left = mid; // Too much Y, need to swap more Y
      }
    }

    best = mid;
  }

  return best;
}

/**
 * Calculate swap amounts from a single input token (that is not tokenX or tokenY)
 * to achieve balanced tokenX and tokenY amounts
 *
 * Uses Jupiter for swaps since input token is not part of the DLMM pool
 * First tries a 50:50 split (inputToken -> X and inputToken -> Y)
 * then refines using binary search if the resulting X and Y values are not balanced enough.
 *
 * @param params - Parameters for estimating indirect swap
 * @param params.amountIn - The amount of input token
 * @param params.inputTokenMint - The mint of the input token
 * @param params.lbPair - The LB pair address
 * @param params.rpc - The RPC
 * @param params.swapSlippageBps - Slippage tolerance in basis points
 * @param params.minDeltaId - Minimum bin delta from active bin
 * @param params.maxDeltaId - Maximum bin delta from active bin
 * @param params.strategy - Strategy type for the position
 * @param params.favorXInActiveId - Whether the zap in favors token X in the active bin. Default: false
 * @param params.singleSided - Optional token to swap all of the input to. Defaults to the one token the range takes when it lies on one side of the pool price
 * @param params.jupiterQuoteOptions - Optional Jupiter query parameters, see `GetJupiterQuoteParams.queryParams`
 * @param params.config - Optional configuration for Jupiter API URL (default: https://api.jup.ag) and API key (default: empty string)
 * @returns IndirectSwapEstimate with swap details and post-swap token amounts
 * @throws if inputTokenMint matches any token in the DLMM pool
 * @throws if failed to get Jupiter swap quote
 */
export async function estimateDlmmIndirectSwap({
  user,
  amountIn,
  inputTokenMint,
  lbPair,
  rpc,
  swapSlippageBps,
  minDeltaId,
  maxDeltaId,
  strategy,
  favorXInActiveId = false,
  singleSided = getSingleSidedOfRange(minDeltaId, maxDeltaId, favorXInActiveId),
  jupiterQuoteOptions,
  config,
}: EstimateDlmmIndirectSwapParams): Promise<DlmmIndirectSwapEstimate> {
  const dlmm = await DLMM.create(rpc, lbPair);
  const activeBin = await dlmm.getActiveBin();
  const tokenXMint = dlmm.lbPair.tokenXMint;
  const tokenYMint = dlmm.lbPair.tokenYMint;
  const context: DlmmIndirectSwapEstimateContext = {
    amountIn,
    inputTokenMint,
    lbPair,
    swapSlippageBps,
    minDeltaId,
    maxDeltaId,
    strategy,
    singleSided,
  };

  if (inputTokenMint === tokenXMint || inputTokenMint === tokenYMint) {
    throw new Error(
      "Input token must not be tokenX or tokenY for indirect route",
    );
  }

  if (singleSided !== undefined) {
    // swap all input to target token
    const singleSidedX = singleSided === DlmmSingleSided.X;
    const outputTokenMint = singleSidedX ? tokenXMint : tokenYMint;

    const quote = await getJupiterQuote(
      {
        inputMint: inputTokenMint,
        outputMint: outputTokenMint,
        amount: amountIn,
        user,
        queryParams: {
          slippageBps: swapSlippageBps,
          ...jupiterQuoteOptions,
        },
      },
      config,
    );

    if (!quote) {
      throw new Error(
        `Failed to get Jupiter quote for single-sided indirect swap to ${
          singleSidedX ? "tokenX" : "tokenY"
        }`,
      );
    }

    return {
      result: {
        swapToX: singleSidedX ? quote : null,
        swapToY: singleSidedX ? null : quote,
        swapAmountToX: singleSidedX ? amountIn : 0n,
        swapAmountToY: singleSidedX ? 0n : amountIn,
        postSwapX: singleSidedX ? BigInt(quote.outAmount) : 0n,
        postSwapY: singleSidedX ? 0n : BigInt(quote.outAmount),
      },
      context,
    };
  }

  const halfAmount = amountIn / 2n;
  const [quoteToXResult, quoteToYResult] = await Promise.allSettled([
    getJupiterQuote(
      {
        inputMint: inputTokenMint,
        outputMint: tokenXMint,
        amount: halfAmount,
        user,
        queryParams: {
          slippageBps: swapSlippageBps,
          ...jupiterQuoteOptions,
        },
      },
      config,
    ),
    getJupiterQuote(
      {
        inputMint: inputTokenMint,
        outputMint: tokenYMint,
        amount: halfAmount,
        user,
        queryParams: {
          slippageBps: swapSlippageBps,
          ...jupiterQuoteOptions,
        },
      },
      config,
    ),
  ]);

  const quoteToX =
    quoteToXResult.status === "fulfilled" ? quoteToXResult.value : null;
  const quoteToY =
    quoteToYResult.status === "fulfilled" ? quoteToYResult.value : null;

  if (!quoteToX || !quoteToY) {
    throw new Error(
      `Failed to get Jupiter quotes for indirect swap: ${
        !quoteToX ? "quoteToX failed" : ""
      }${!quoteToX && !quoteToY ? " and " : ""}${
        !quoteToY ? "quoteToY failed" : ""
      }`,
    );
  }

  const initialTokenX = BigInt(quoteToX.outAmount);
  const initialTokenY = BigInt(quoteToY.outAmount);
  const minBinId = activeBin.binId + minDeltaId;
  const maxBinId = activeBin.binId + maxDeltaId;
  const binMeta = await dlmm.getBinsBetweenLowerAndUpperBound(
    minBinId,
    maxBinId,
  );
  const binAmountDistribution = getBinAmountDistribution(
    dlmm,
    activeBin,
    minBinId,
    maxBinId,
    initialTokenX,
    initialTokenY,
    binMeta.bins,
    strategy,
  );
  const initialRatio = calculateValueRatio(binAmountDistribution);

  // return early if initial split is balanced enough
  if (initialRatio.sub(1).abs().lt(TOLERANCE)) {
    return {
      result: {
        swapToX: quoteToX,
        swapToY: quoteToY,
        swapAmountToX: halfAmount,
        swapAmountToY: halfAmount,
        postSwapX: initialTokenX,
        postSwapY: initialTokenY,
      },
      context,
    };
  }

  const effectiveRateToX = new Decimal(quoteToX.outAmount).div(
    new Decimal(quoteToX.inAmount),
  );
  const effectiveRateToY = new Decimal(quoteToY.outAmount).div(
    new Decimal(quoteToY.inAmount),
  );

  // binary search to find optimal input
  // Initialize bounds based on initial 50:50 result to skip redundant first iteration
  let left: bigint;
  let right: bigint;
  if (initialRatio.gt(1)) {
    // Too much X value, need to swap less to X
    left = 0n;
    right = halfAmount;
  } else {
    // Too much Y value, need to swap more to X
    left = halfAmount;
    right = amountIn;
  }

  let bestAmountToX = halfAmount;
  let bestAmountToY = halfAmount;

  for (let i = 0; i < BINARY_SEARCH_MAX_ITERATIONS; i++) {
    const midAmountToX = (left + right) / 2n;
    const midAmountToY = amountIn - midAmountToX;

    if (right - left <= BINARY_SEARCH_MIN_DELTA) {
      bestAmountToX = midAmountToX;
      bestAmountToY = midAmountToY;
      break;
    }

    const estimatedX = estimateSwapOutput(midAmountToX, effectiveRateToX);
    const estimatedY = estimateSwapOutput(midAmountToY, effectiveRateToY);
    const postSwapBinAmountDistribution = getBinAmountDistribution(
      dlmm,
      activeBin,
      minBinId,
      maxBinId,
      estimatedX,
      estimatedY,
      binMeta.bins,
      strategy,
    );
    const ratio = calculateValueRatio(postSwapBinAmountDistribution);

    if (ratio.sub(1).abs().lt(TOLERANCE)) {
      bestAmountToX = midAmountToX;
      bestAmountToY = midAmountToY;
      break;
    }

    if (ratio.gt(1)) {
      // Too much X value, swap less to X (move left)
      right = midAmountToX;
    } else {
      // Too much Y value, swap more to X (move right)
      left = midAmountToX;
    }

    bestAmountToX = midAmountToX;
    bestAmountToY = midAmountToY;
  }

  // Get final quotes with refined amounts
  const [finalQuoteToXResult, finalQuoteToYResult] = await Promise.allSettled([
    getJupiterQuote(
      {
        inputMint: inputTokenMint,
        outputMint: tokenXMint,
        amount: bestAmountToX,
        user,
        queryParams: {
          slippageBps: swapSlippageBps,
          ...jupiterQuoteOptions,
        },
      },
      config,
    ),
    getJupiterQuote(
      {
        inputMint: inputTokenMint,
        outputMint: tokenYMint,
        amount: bestAmountToY,
        user,
        queryParams: {
          slippageBps: swapSlippageBps,
          ...jupiterQuoteOptions,
        },
      },
      config,
    ),
  ]);

  const finalQuoteToX =
    finalQuoteToXResult.status === "fulfilled"
      ? finalQuoteToXResult.value
      : null;
  const finalQuoteToY =
    finalQuoteToYResult.status === "fulfilled"
      ? finalQuoteToYResult.value
      : null;

  if (!finalQuoteToX || !finalQuoteToY) {
    // Fallback to initial 50:50 quotes
    return {
      result: {
        swapToX: quoteToX,
        swapToY: quoteToY,
        swapAmountToX: halfAmount,
        swapAmountToY: halfAmount,
        postSwapX: initialTokenX,
        postSwapY: initialTokenY,
      },
      context,
    };
  }

  const finalTokenX = BigInt(finalQuoteToX.outAmount);
  const finalTokenY = BigInt(finalQuoteToY.outAmount);

  return {
    result: {
      swapToX: finalQuoteToX,
      swapToY: finalQuoteToY,
      swapAmountToX: bestAmountToX,
      swapAmountToY: bestAmountToY,
      postSwapX: finalTokenX,
      postSwapY: finalTokenY,
    },
    context,
  };
}

/**
 * Internal core implementation for direct swap estimation
 *
 * @internal - Use estimateDlmmDirectSwap or estimateDlmmRebalanceSwap instead
 */
async function estimateDlmmDirectSwapCore({
  user,
  tokenXAmount,
  tokenYAmount,
  dlmm,
  swapSlippageBps,
  minDeltaId,
  maxDeltaId,
  strategy,
  singleSided,
  withdrawnBins = [],
  jupiterQuoteOptions,
  config,
}: EstimateDlmmDirectSwapCoreParams): Promise<DlmmDirectEstimateResult> {
  const noSwap: DlmmDirectEstimateResult = {
    swapType: DlmmSwapType.NoSwap,
    swapAmount: 0n,
    expectedOutput: 0n,
    postSwapX: tokenXAmount,
    postSwapY: tokenYAmount,
    quote: null,
  };

  if (singleSided !== undefined) {
    // swap all of the other token to the target token
    const swapForY = singleSided === DlmmSingleSided.Y;
    const swapAmount = swapForY ? tokenXAmount : tokenYAmount;
    if (swapAmount === 0n) {
      return noSwap;
    }

    const { tokenXMint, tokenYMint } = dlmm.lbPair;
    const binArrayForSwap = withdrawFromBinArrays(
      await dlmm.getBinArrayForSwap(swapForY, SWAP_BIN_ARRAY_COUNT),
      withdrawnBins,
    );
    const quote = await getBestSwapQuoteJupiterDlmm(
      dlmm,
      user,
      swapForY ? tokenXMint : tokenYMint,
      swapForY ? tokenYMint : tokenXMint,
      swapAmount,
      swapSlippageBps,
      swapForY,
      binArrayForSwap,
      config,
      jupiterQuoteOptions,
    );

    if (!quote) {
      throw new Error(
        `Failed to get swap quote for single-sided direct swap from ${
          swapForY ? "X to Y" : "Y to X"
        }`,
      );
    }
    // The program rejects a swap of an amount too small to return anything
    if (quote.outAmount === 0n) {
      return noSwap;
    }

    return {
      swapType: swapForY ? DlmmSwapType.XToY : DlmmSwapType.YToX,
      swapAmount,
      expectedOutput: quote.outAmount,
      postSwapX: swapForY ? 0n : tokenXAmount + quote.outAmount,
      postSwapY: swapForY ? tokenYAmount + quote.outAmount : 0n,
      quote,
    };
  }

  // Original balanced swap logic below
  const activeBin = await dlmm.getActiveBin();
  const minBinId = activeBin.binId + minDeltaId;
  const maxBinId = activeBin.binId + maxDeltaId;
  // get bins between minBinId and maxBinId with SWAP_BIN_ARRAY_COUNT extra bins on each side
  const binMeta = await dlmm.getBinsBetweenLowerAndUpperBound(
    minBinId - SWAP_BIN_ARRAY_COUNT,
    maxBinId + SWAP_BIN_ARRAY_COUNT,
  );
  const binAmountDistribution = getBinAmountDistribution(
    dlmm,
    activeBin,
    minBinId,
    maxBinId,
    tokenXAmount,
    tokenYAmount,
    binMeta.bins,
    strategy,
  );
  const activeBinPrice = new Decimal(activeBin.price);

  // Determine ratio of token values in terms of Y
  const initialRatio = calculateValueRatio(binAmountDistribution);

  // If already balanced within tolerance, no swap needed
  if (initialRatio.sub(1).abs().lt(TOLERANCE)) {
    return noSwap;
  }

  let swapType: DlmmSwapType;
  let inMint: Address;
  let outMint: Address;

  if (initialRatio.gt(1)) {
    // More X than Y, swap X -> Y
    swapType = DlmmSwapType.XToY;
    inMint = dlmm.lbPair.tokenXMint;
    outMint = dlmm.lbPair.tokenYMint;
  } else {
    // More Y than X, swap Y -> X
    swapType = DlmmSwapType.YToX;
    inMint = dlmm.lbPair.tokenYMint;
    outMint = dlmm.lbPair.tokenXMint;
  }

  // Get simple initial estimate using activeBinPrice
  const initialSwapAmount =
    swapType === DlmmSwapType.XToY
      ? calculateInitialSwapEstimate(tokenXAmount, tokenYAmount, activeBinPrice)
      : calculateInitialSwapEstimate(
          tokenYAmount,
          tokenXAmount,
          activeBinPrice.pow(-1),
        );

  // if zero, then calculation failed
  if (initialSwapAmount === 0n) {
    return noSwap;
  }

  const swapForY = swapType === DlmmSwapType.XToY;
  const binArrayForSwap = withdrawFromBinArrays(
    await dlmm.getBinArrayForSwap(swapForY, SWAP_BIN_ARRAY_COUNT),
    withdrawnBins,
  );
  const initialQuote = await getBestSwapQuoteJupiterDlmm(
    dlmm,
    user,
    inMint,
    outMint,
    initialSwapAmount,
    swapSlippageBps,
    swapForY,
    binArrayForSwap,
    config,
    jupiterQuoteOptions,
  );

  if (!initialQuote) {
    throw new Error(
      `Failed to get initial swap quote for balanced direct swap (${
        swapType === DlmmSwapType.XToY ? "X to Y" : "Y to X"
      })`,
    );
  }
  // The program rejects a swap of an amount too small to return anything
  if (initialQuote.outAmount === 0n) {
    return noSwap;
  }

  // calculate effective rate from initialQuote
  const effectiveSwapRate = new Decimal(initialQuote.outAmount.toString()).div(
    new Decimal(initialQuote.inAmount.toString()),
  );

  const postSwapX =
    swapType === DlmmSwapType.XToY
      ? tokenXAmount - initialSwapAmount // Spent X
      : tokenXAmount + initialQuote.outAmount; // Received X
  const postSwapY =
    swapType === DlmmSwapType.XToY
      ? tokenYAmount + initialQuote.outAmount // Received Y
      : tokenYAmount - initialSwapAmount; // Spent Y
  const postSwapBinAmountDistribution = getBinAmountDistribution(
    dlmm,
    activeBin,
    minBinId,
    maxBinId,
    postSwapX,
    postSwapY,
    binMeta.bins,
    strategy,
  );
  const ratio = calculateValueRatio(postSwapBinAmountDistribution);

  // check if initialSwapAmount is good enough
  if (ratio.sub(1).abs().lt(TOLERANCE)) {
    return {
      swapAmount: initialSwapAmount,
      swapType,
      expectedOutput: initialQuote.outAmount,
      postSwapX,
      postSwapY,
      quote: initialQuote,
    };
  }

  // binary search refinement
  const refinedAmount = binarySearchRefineDirectSwapAmount(
    dlmm,
    activeBin,
    minBinId,
    maxBinId,
    minDeltaId,
    maxDeltaId,
    tokenXAmount,
    tokenYAmount,
    binMeta.bins,
    strategy,
    effectiveSwapRate,
    swapType,
    initialQuote.route,
    swapSlippageBps,
    binArrayForSwap,
  );

  // get final quote for refinedAmount
  const finalQuote = await getBestSwapQuoteJupiterDlmm(
    dlmm,
    user,
    inMint,
    outMint,
    refinedAmount,
    swapSlippageBps,
    swapForY,
    binArrayForSwap,
    config,
    jupiterQuoteOptions,
  );

  if (!finalQuote || finalQuote.outAmount === 0n) {
    // if quote fails or returns nothing, return initial quote
    return {
      swapAmount: initialSwapAmount,
      swapType,
      expectedOutput: initialQuote.outAmount,
      postSwapX,
      postSwapY,
      quote: initialQuote,
    };
  }

  const finalPostSwapX =
    swapType === DlmmSwapType.XToY
      ? tokenXAmount - refinedAmount // Spent X
      : tokenXAmount + finalQuote.outAmount; // Received X
  const finalPostSwapY =
    swapType === DlmmSwapType.XToY
      ? tokenYAmount + finalQuote.outAmount // Received Y
      : tokenYAmount - refinedAmount; // Spent Y

  return {
    swapAmount: refinedAmount,
    swapType,
    expectedOutput: finalQuote.outAmount,
    postSwapX: finalPostSwapX,
    postSwapY: finalPostSwapY,
    quote: finalQuote,
  };
}

/**
 * Calculate optimal swap amount for zap-in deposits (single token input)
 *
 * For balanced deposits: Balances single token input to achieve equal value by swapping
 * For single-sided deposits: Swaps all input to the specified target token (X or Y)
 *
 * @param params - Parameters for estimating direct swap
 * @param params.tokenAmount - The amount of input token
 * @param params.isInputTokenX - Whether the input token is tokenX (true) or tokenY (false)
 * @param params.lbPair - The LB pair address
 * @param params.rpc - The RPC
 * @param params.swapSlippageBps - Slippage tolerance in basis points
 * @param params.minDeltaId - Minimum bin delta from active bin
 * @param params.maxDeltaId - Maximum bin delta from active bin
 * @param params.strategy - Strategy type for the position
 * @param params.favorXInActiveId - Whether the zap in favors token X in the active bin. Default: false
 * @param params.singleSided - Optional token to swap all of the input to. Defaults to the one token the range takes when it lies on one side of the pool price
 * @param params.jupiterQuoteOptions - Optional Jupiter query parameters, see `GetJupiterQuoteParams.queryParams`
 * @param params.config - Optional configuration for Jupiter API URL (default: https://api.jup.ag) and API key (default: empty string)
 * @returns DirectSwapEstimate with swap details and post-swap token amounts
 * @throws if failed to get both Jupiter and DLMM swap quotes
 * @throws if the range takes only the other token and the input is too small to swap to it
 */
export async function estimateDlmmDirectSwap({
  user,
  amountIn,
  inputTokenMint,
  lbPair,
  rpc,
  swapSlippageBps,
  minDeltaId,
  maxDeltaId,
  strategy,
  favorXInActiveId = false,
  singleSided = getSingleSidedOfRange(minDeltaId, maxDeltaId, favorXInActiveId),
  jupiterQuoteOptions,
  config,
}: EstimateDlmmDirectSwapParams): Promise<DlmmDirectSwapEstimate> {
  const dlmm = await DLMM.create(rpc, lbPair);

  if (
    inputTokenMint !== dlmm.lbPair.tokenXMint &&
    inputTokenMint !== dlmm.lbPair.tokenYMint
  ) {
    throw new Error("Input token must be tokenX or tokenY for direct route");
  }

  const isInputTokenX = inputTokenMint === dlmm.lbPair.tokenXMint;
  const tokenXAmount = isInputTokenX ? amountIn : 0n;
  const tokenYAmount = isInputTokenX ? 0n : amountIn;

  const result = await estimateDlmmDirectSwapCore({
    user,
    tokenXAmount,
    tokenYAmount,
    dlmm,
    swapSlippageBps,
    minDeltaId,
    maxDeltaId,
    strategy,
    singleSided,
    jupiterQuoteOptions,
    config,
  });

  const otherSide = isInputTokenX ? DlmmSingleSided.Y : DlmmSingleSided.X;
  if (singleSided === otherSide && result.swapType === DlmmSwapType.NoSwap) {
    // The zap in would open an empty position
    throw new Error(
      "Input amount is too small to swap to the token the range takes",
    );
  }

  return {
    result,
    context: {
      lbPair,
      inputTokenMint,
      amountIn,
      swapSlippageBps,
      minDeltaId,
      maxDeltaId,
      strategy,
      singleSided,
    },
  };
}

/**
 * Calculate optimal swap amount for rebalancing existing positions (both tokens)
 *
 * Balances existing tokenX and tokenY amounts to achieve equal value by swapping
 * excess of one token to the other using either the DLMM pool or Jupiter.
 * Swaps all of the other token when the new range takes one token
 *
 * @param params - Parameters for estimating rebalance swap
 * @param params.lbPair - The LB pair address
 * @param params.position - The position address
 * @param params.rpc - The RPC
 * @param params.swapSlippageBps - Slippage tolerance in basis points
 * @param params.minDeltaId - Minimum bin delta from active bin
 * @param params.maxDeltaId - Maximum bin delta from active bin
 * @param params.strategy - Strategy type for the position
 * @param params.favorXInActiveId - Whether the rebalance favors token X in the active bin. Default: false
 * @param params.jupiterQuoteOptions - Optional Jupiter query parameters, see `GetJupiterQuoteParams.queryParams`
 * @param params.config - Optional configuration for Jupiter API URL (default: https://api.jup.ag) and API key (default: empty string)
 * @returns DirectSwapEstimate with swap details and post-swap token amounts
 * @throws if failed to get both Jupiter and DLMM swap quotes
 */
export async function estimateDlmmRebalanceSwap({
  user,
  lbPair,
  position,
  rpc,
  swapSlippageBps,
  minDeltaId,
  maxDeltaId,
  strategy,
  favorXInActiveId = false,
  jupiterQuoteOptions,
  config,
}: EstimateDlmmRebalanceSwapParams): Promise<DlmmDirectRebalanceEstimate> {
  const dlmm = await DLMM.create(rpc, lbPair);
  const userPosition = await dlmm.getPosition(position);

  const result = await estimateDlmmDirectSwapCore({
    user,
    tokenXAmount: userPosition.positionData.totalXAmountExcludeTransferFee,
    tokenYAmount: userPosition.positionData.totalYAmountExcludeTransferFee,
    dlmm,
    swapSlippageBps,
    minDeltaId,
    maxDeltaId,
    strategy,
    singleSided: getSingleSidedOfRange(
      minDeltaId,
      maxDeltaId,
      favorXInActiveId,
    ),
    withdrawnBins: userPosition.positionData.positionBinData,
    jupiterQuoteOptions,
    config,
  });

  return {
    result,
    context: {
      lbPair,
      position,
      swapSlippageBps,
      minDeltaId,
      maxDeltaId,
      strategy,
    },
  };
}
