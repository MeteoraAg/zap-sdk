import type { Account, Address } from "@solana/kit";
import {
  DlmmProClient,
  TokenProgramFlags,
  calculateTransferFeeExcludedAmount,
  deriveTickArrayBitmapExtension,
  getSqrtPriceFromTickId,
  quoteExactIn,
  readClock,
  tickArraysForSwap,
  type DecodedPoolExtensions,
  type Pool,
  type QuoteExactInResponse,
} from "@meteora-ag/dlmm-pro-sdk";
import { fetchMint, type Mint } from "@solana-program/token-2022";
import type { DlmmProPositionRangeParameters } from "../../generated";
import {
  DlmmProDirectSwapQuoteRoute,
  DlmmSwapType,
  type DlmmProDirectSwapEstimate,
  type DlmmProIndirectSwapEstimate,
  type DlmmProSwapQuoteResult,
  type EstimateDlmmProDirectSwapParams,
  type EstimateDlmmProIndirectSwapParams,
  type ZapRpc,
} from "../../types";
import { MIN_DEPOSIT_UNITS } from "../../constants";
import { getJupiterQuote } from "../jupiter";

const Q128 = 1n << 128n;
const U128_MAX = Q128 - 1n;

type PoolPrice = Pick<Pool, "tickCurrentId" | "sqrtPrice">;

function divCeil(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - 1n) / denominator;
}

/**
 * Token amounts the ranges take per unit of multiplier, in Q64 and rounded up per range, as
 * `get_balanced_multiplier` of the zap program sums them.
 */
function getAmountsPerMultiplier(
  ranges: DlmmProPositionRangeParameters[],
  { tickCurrentId, sqrtPrice }: PoolPrice,
): { amountX: bigint; amountY: bigint } {
  let amountX = 0n;
  let amountY = 0n;
  // with liquidity = weight << 64:
  // Δx = (liquidity << 64) * (√P_upper - √P_lower) / (√P_upper * √P_lower)
  // Δy = liquidity * (√P_upper - √P_lower) >> 64
  const addAmountX = (lower: bigint, upper: bigint, weight: number) => {
    amountX += divCeil(
      ((upper - lower) * BigInt(weight)) << 128n,
      lower * upper,
    );
  };
  const addAmountY = (lower: bigint, upper: bigint, weight: number) => {
    amountY += (upper - lower) * BigInt(weight);
  };

  for (const { tickLowerId, tickUpperId, weight } of ranges) {
    const lowerSqrtPrice = getSqrtPriceFromTickId(tickLowerId);
    const upperSqrtPrice = getSqrtPriceFromTickId(tickUpperId);
    // DLMM Pro picks the side by tick id, not by sqrt price
    if (tickCurrentId < tickLowerId) {
      addAmountX(lowerSqrtPrice, upperSqrtPrice, weight);
    } else if (tickCurrentId < tickUpperId) {
      addAmountX(sqrtPrice, upperSqrtPrice, weight);
      addAmountY(lowerSqrtPrice, sqrtPrice, weight);
    } else {
      addAmountY(lowerSqrtPrice, upperSqrtPrice, weight);
    }
  }
  return { amountX, amountY };
}

/** What `amount` can fund after every range rounds its deposit up, by less than one unit each */
function getDepositBudget(
  ranges: DlmmProPositionRangeParameters[],
  amount: bigint,
): bigint {
  const rangeCount = BigInt(ranges.length);
  return amount > rangeCount ? amount - rangeCount : 0n;
}

/**
 * The multiplier `zap_in_dlmm_pro` sizes the deposit with, mirroring `get_balanced_multiplier` of
 * the zap program: the largest one whose deposit of `multiplier * weight` liquidity into every
 * range fits both amounts. It is 0 when a side the ranges take cannot fund any liquidity, which
 * the program rejects with `ZeroLiquidity`.
 *
 * `tickCurrentId` and `sqrtPrice` are the pool's when the zap in executes. `amountX` and `amountY`
 * are what reaches the pool, after the Token 2022 transfer fee.
 */
export function getDlmmProZapInMultiplier(args: {
  ranges: DlmmProPositionRangeParameters[];
  tickCurrentId: number;
  sqrtPrice: bigint;
  amountX: bigint;
  amountY: bigint;
}): bigint {
  const { ranges, amountX, amountY } = args;
  const amountsPerMultiplier = getAmountsPerMultiplier(ranges, args);
  const maxWeight = Math.max(1, ...ranges.map((range) => range.weight));

  // DLMM Pro computes `multiplier * weight` in u128
  let multiplier = U128_MAX / BigInt(maxWeight);
  for (const [amount, amountPerMultiplier] of [
    [amountX, amountsPerMultiplier.amountX],
    [amountY, amountsPerMultiplier.amountY],
  ]) {
    if (amountPerMultiplier === 0n) {
      continue;
    }
    const affordable =
      (getDepositBudget(ranges, amount) << 64n) / amountPerMultiplier;
    if (affordable < multiplier) {
      multiplier = affordable;
    }
  }
  return multiplier;
}

/** What the ranges take of a token per unit of multiplier, and the price at which `cost` buys `out` of it. */
type SplitSide = { need: bigint; cost: bigint; out: bigint };

/**
 * The part of `amount` to spend on `side`, so that both parts buy the tokens in the ratio the
 * ranges take them. Each side first gets `MIN_DEPOSIT_UNITS`, and one unit for every range, which
 * rounds its deposit up.
 */
function getSplit(
  ranges: DlmmProPositionRangeParameters[],
  amount: bigint,
  side: SplitSide,
  otherSide: SplitSide,
): bigint {
  if (side.need === 0n || otherSide.need === 0n) {
    return side.need === 0n ? 0n : amount;
  }
  const getReserve = ({ cost, out }: SplitSide) =>
    out === 0n
      ? amount
      : ((BigInt(ranges.length) + MIN_DEPOSIT_UNITS) * cost) / out + 1n;
  const reserve = getReserve(side);
  const rest = amount - reserve - getReserve(otherSide);
  const share = side.need * side.cost * otherSide.out;
  const otherShare = otherSide.need * otherSide.cost * side.out;
  return rest > 0n
    ? reserve + (rest * share) / (share + otherShare)
    : (amount * share) / (share + otherShare);
}

/**
 * The pool and what a quote reads besides it, fetched once so every quote of an estimate sees the
 * same state.
 */
type PoolSnapshot = {
  poolState: Pool;
  extensions: DecodedPoolExtensions;
  /** `null` for an SPL Token mint, which has no transfer fee */
  mintX: Account<Mint> | null;
  mintY: Account<Mint> | null;
  clock: Awaited<ReturnType<typeof readClock>>;
};

async function fetchPoolSnapshot(
  client: DlmmProClient,
  rpc: ZapRpc,
  pool: Address,
): Promise<PoolSnapshot> {
  const { pool: poolState, extensions } =
    await client.state.fetchPoolWithExtensions(pool);
  const getTransferFeeMint = (mint: Address, tokenFlag: number) =>
    tokenFlag === TokenProgramFlags.TokenProgram2022
      ? fetchMint(rpc, mint)
      : null;
  const [mintX, mintY, clock] = await Promise.all([
    getTransferFeeMint(poolState.tokenXMint, poolState.tokenXFlag),
    getTransferFeeMint(poolState.tokenYMint, poolState.tokenYFlag),
    readClock(rpc),
  ]);
  return { poolState, extensions, mintX, mintY, clock };
}

/** What reaches the pool of a deposit of `amount`, after the Token 2022 transfer fee */
function getDepositAmount(
  { clock }: PoolSnapshot,
  mint: Account<Mint> | null,
  amount: bigint,
): bigint {
  return calculateTransferFeeExcludedAmount(mint, clock.epoch, amount).amount;
}

function getExpectedMultiplier(
  snapshot: PoolSnapshot,
  ranges: DlmmProPositionRangeParameters[],
  poolPrice: PoolPrice,
  amountX: bigint,
  amountY: bigint,
): bigint {
  return getDlmmProZapInMultiplier({
    ranges,
    ...poolPrice,
    amountX: getDepositAmount(snapshot, snapshot.mintX, amountX),
    amountY: getDepositAmount(snapshot, snapshot.mintY, amountY),
  });
}

/**
 * Quotes swaps through the pool from the snapshot, without further RPC calls once the tick
 * arrays are fetched. A quote is `null` when the swap would revert.
 */
async function getPoolSwapQuoter(
  client: DlmmProClient,
  pool: Address,
  { poolState, extensions, mintX, mintY, clock }: PoolSnapshot,
  swapForY: boolean,
  swapper: Address,
): Promise<(inputAmount: bigint) => QuoteExactInResponse | null> {
  const bitmapExtensionAddress = await deriveTickArrayBitmapExtension(pool);
  const bitmapExtension =
    poolState.isBitmapExtensionInitialized === 1
      ? await client.state.fetchTickArrayBitmapExtension(bitmapExtensionAddress)
      : null;
  const selection = await tickArraysForSwap({
    pool,
    poolState,
    extensionState: bitmapExtension,
    swapForY,
  });
  const tickArrays = (
    await client.state.fetchTickArraysWithTicks(selection.tickArrays, {
      withReward: extensions.rewards !== undefined,
    })
  ).map(({ tickArray, ticks }) => ({
    pool: tickArray.pool,
    tickIndex: tickArray.tickIndex,
    ticks,
  }));

  return (inputAmount) => {
    try {
      const quote = quoteExactIn({
        poolAddress: pool,
        pool: poolState,
        poolActivation: extensions.activation ?? null,
        tickArrays,
        bitmapExtension,
        inputAmount,
        swapForY,
        hasReferral: false,
        swapper,
        currentSlot: clock.slot,
        currentTimestamp: clock.timestamp,
        epoch: clock.epoch,
        inputMint: swapForY ? mintX : mintY,
        outputMint: swapForY ? mintY : mintX,
      });
      // the swap reverts when the pool cannot take the whole input
      if (quote.amountLeft !== 0n) {
        return null;
      }
      return {
        quote,
        tickArrays: selection.tickArrays,
        tickArrayBitmapExtension: selection.requiresBitmapExtension
          ? bitmapExtensionAddress
          : null,
      };
    } catch {
      // the pool cannot take the swap, such as with no liquidity in its direction
      return null;
    }
  };
}

/**
 * Calculate the swap amount for a DLMM Pro zap in from tokenX or tokenY, so that what is left of
 * the input token and what the swap returns are in the ratio the ranges take them.
 *
 * The swap goes through Jupiter or the pool itself, whichever quotes more for a swap sized at the
 * pool price. A Jupiter swap is then sized again at the rate of that quote. A swap through the
 * pool moves its price, and with it the ratio the ranges take, so it is sized with pool quotes at
 * the price each one ends at.
 *
 * @param params - Parameters for estimating direct swap
 * @param params.user - The wallet the swap is built for
 * @param params.amountIn - The amount of input token
 * @param params.inputTokenMint - The mint of the input token
 * @param params.pool - The DLMM Pro pool address
 * @param params.rpc - The RPC
 * @param params.swapSlippageBps - Slippage tolerance in basis points
 * @param params.ranges - The position ranges in absolute tick ids, with their weights
 * @param params.jupiterQuoteOptions - Optional Jupiter query parameters, see `GetJupiterQuoteParams.queryParams`
 * @param params.config - Optional configuration for Jupiter API URL (default: https://api.jup.ag) and API key (default: empty string)
 * @returns The swap, the token amounts after it, and the pool tick and multiplier expected at the zap in
 * @throws if inputTokenMint is not a token of the pool
 * @throws if failed to get both Jupiter and DLMM Pro swap quotes
 */
export async function estimateDlmmProDirectSwap({
  user,
  amountIn,
  inputTokenMint,
  pool,
  rpc,
  swapSlippageBps,
  ranges,
  jupiterQuoteOptions,
  config,
}: EstimateDlmmProDirectSwapParams): Promise<DlmmProDirectSwapEstimate> {
  const client = new DlmmProClient(rpc);
  const snapshot = await fetchPoolSnapshot(client, rpc, pool);
  const { poolState } = snapshot;
  const { tokenXMint, tokenYMint } = poolState;

  if (inputTokenMint !== tokenXMint && inputTokenMint !== tokenYMint) {
    throw new Error("Input token must be tokenX or tokenY for direct route");
  }

  const isInputTokenX = inputTokenMint === tokenXMint;
  const [inputMint, outputMint] = isInputTokenX
    ? [snapshot.mintX, snapshot.mintY]
    : [snapshot.mintY, snapshot.mintX];

  // what the ranges take of the input and of the output token per unit of multiplier
  const getNeeds = (poolPrice: PoolPrice) => {
    const { amountX, amountY } = getAmountsPerMultiplier(ranges, poolPrice);
    return isInputTokenX ? [amountX, amountY] : [amountY, amountX];
  };

  const toEstimate = (
    quote: DlmmProSwapQuoteResult | null,
  ): DlmmProDirectSwapEstimate => {
    const swapAmount = quote?.inAmount ?? 0n;
    const expectedOutput = quote?.outAmount ?? 0n;
    const [postSwapX, postSwapY] = isInputTokenX
      ? [amountIn - swapAmount, expectedOutput]
      : [expectedOutput, amountIn - swapAmount];

    let swapType = DlmmSwapType.NoSwap;
    let poolPrice: PoolPrice = poolState;
    if (quote) {
      swapType = isInputTokenX ? DlmmSwapType.XToY : DlmmSwapType.YToX;
      if (quote.route === DlmmProDirectSwapQuoteRoute.DlmmPro) {
        const { nextTickId, nextSqrtPrice } = quote.originalQuote.quote;
        poolPrice = { tickCurrentId: nextTickId, sqrtPrice: nextSqrtPrice };
      }
    }

    return {
      result: {
        swapType,
        swapAmount,
        expectedOutput,
        postSwapX,
        postSwapY,
        quote,
        currentTickId: poolPrice.tickCurrentId,
        multiplier: getExpectedMultiplier(
          snapshot,
          ranges,
          poolPrice,
          postSwapX,
          postSwapY,
        ),
      },
      context: { amountIn, inputTokenMint, pool, swapSlippageBps, ranges },
    };
  };

  const [needIn, needOut] = getNeeds(poolState);
  const getSwapAmount = (rateIn: bigint, rateOut: bigint) =>
    getSplit(
      ranges,
      amountIn,
      { need: needOut, cost: rateIn, out: rateOut },
      { need: needIn, cost: 1n, out: 1n },
    );

  // price of tokenX in tokenY = sqrtPrice^2 / 2^128
  const sqrtPriceSquared = poolState.sqrtPrice ** 2n;
  const initialSwapAmount = isInputTokenX
    ? getSwapAmount(Q128, sqrtPriceSquared)
    : getSwapAmount(sqrtPriceSquared, Q128);
  if (initialSwapAmount === 0n) {
    return toEstimate(null);
  }

  // Jupiter quote with jupiterQuoteOptions.
  // Not equivalent to Jupiter UI. Caller must validate outAmount.
  const getJupiterSwapQuote = (amount: bigint) =>
    getJupiterQuote(
      {
        inputMint: inputTokenMint,
        outputMint: isInputTokenX ? tokenYMint : tokenXMint,
        amount,
        user,
        queryParams: {
          slippageBps: swapSlippageBps,
          ...jupiterQuoteOptions,
        },
      },
      config,
    );
  const quotePoolSwap = await getPoolSwapQuoter(
    client,
    pool,
    snapshot,
    isInputTokenX,
    user,
  );

  const initialPoolQuote = quotePoolSwap(initialSwapAmount);
  const initialJupiterQuote = await getJupiterSwapQuote(initialSwapAmount);
  const isQuoted = initialPoolQuote !== null || initialJupiterQuote !== null;
  const noQuoteError = `Failed to get swap quote for direct swap (${
    isInputTokenX ? "X to Y" : "Y to X"
  })`;
  // Ranges that also take the input token can still work with a smaller swap
  if (!isQuoted && needIn === 0n) {
    throw new Error(noQuoteError);
  }

  if (
    initialJupiterQuote &&
    (!initialPoolQuote ||
      BigInt(initialJupiterQuote.outAmount) >
        initialPoolQuote.quote.transferFeeExcludedOutAmount)
  ) {
    const refinedSwapAmount = getSwapAmount(
      BigInt(initialJupiterQuote.inAmount),
      BigInt(initialJupiterQuote.outAmount),
    );
    let jupiterQuote = initialJupiterQuote;
    if (refinedSwapAmount !== 0n && refinedSwapAmount !== initialSwapAmount) {
      jupiterQuote =
        (await getJupiterSwapQuote(refinedSwapAmount)) ?? initialJupiterQuote;
    }
    return toEstimate({
      inAmount: BigInt(jupiterQuote.inAmount),
      outAmount: BigInt(jupiterQuote.outAmount),
      route: DlmmProDirectSwapQuoteRoute.Jupiter,
      originalQuote: jupiterQuote,
    });
  }

  // Swapping more leaves less of the input token while the ranges take more of it at the price
  // the swap moves to, so the largest swap that leaves enough input for what it returns uses up
  // both tokens.
  const isInputEnough = (swapAmount: bigint): boolean => {
    const poolQuote = quotePoolSwap(swapAmount);
    if (!poolQuote) {
      return false;
    }
    const { nextTickId, nextSqrtPrice, transferFeeExcludedOutAmount } =
      poolQuote.quote;
    const [needIn, needOut] = getNeeds({
      tickCurrentId: nextTickId,
      sqrtPrice: nextSqrtPrice,
    });
    const budgetIn = getDepositBudget(
      ranges,
      getDepositAmount(snapshot, inputMint, amountIn - swapAmount),
    );
    const budgetOut = getDepositBudget(
      ranges,
      getDepositAmount(snapshot, outputMint, transferFeeExcludedOutAmount),
    );
    return budgetIn * needOut >= budgetOut * needIn;
  };
  let swapAmount = 0n;
  let tooLargeSwapAmount = amountIn + 1n;
  while (tooLargeSwapAmount - swapAmount > 1n) {
    const middle = (swapAmount + tooLargeSwapAmount) / 2n;
    if (isInputEnough(middle)) {
      swapAmount = middle;
    } else {
      tooLargeSwapAmount = middle;
    }
  }

  const toPoolEstimate = (amount: bigint) => {
    const poolQuote = amount === 0n ? null : quotePoolSwap(amount);
    return toEstimate(
      poolQuote && {
        inAmount: amount,
        outAmount: poolQuote.quote.transferFeeExcludedOutAmount,
        route: DlmmProDirectSwapQuoteRoute.DlmmPro,
        originalQuote: poolQuote,
      },
    );
  };
  let estimate = toPoolEstimate(swapAmount);
  if (tooLargeSwapAmount <= amountIn) {
    // The output comes in whole units, so the first swap that is too large can still fund more
    const nextEstimate = toPoolEstimate(tooLargeSwapAmount);
    if (nextEstimate.result.multiplier > estimate.result.multiplier) {
      estimate = nextEstimate;
    }
  }
  if (!isQuoted && estimate.result.multiplier === 0n) {
    throw new Error(noQuoteError);
  }
  return estimate;
}

/**
 * Calculate the swap amounts for a DLMM Pro zap in from a token that is neither tokenX nor
 * tokenY, so that the two outputs are in the ratio the ranges take them.
 *
 * Both swaps go through Jupiter. The input is first split in half, then split again at the rates
 * of the first quotes. A side the ranges do not take gets no swap.
 *
 * @param params - Parameters for estimating indirect swap
 * @param params.user - The wallet the swaps are built for
 * @param params.amountIn - The amount of input token
 * @param params.inputTokenMint - The mint of the input token
 * @param params.pool - The DLMM Pro pool address
 * @param params.rpc - The RPC
 * @param params.swapSlippageBps - Slippage tolerance in basis points
 * @param params.ranges - The position ranges in absolute tick ids, with their weights
 * @param params.jupiterQuoteOptions - Optional Jupiter query parameters, see `GetJupiterQuoteParams.queryParams`
 * @param params.config - Optional configuration for Jupiter API URL (default: https://api.jup.ag) and API key (default: empty string)
 * @returns The swaps, the token amounts after them, and the pool tick and multiplier expected at the zap in
 * @throws if inputTokenMint is a token of the pool
 * @throws if failed to get Jupiter swap quote
 */
export async function estimateDlmmProIndirectSwap({
  user,
  amountIn,
  inputTokenMint,
  pool,
  rpc,
  swapSlippageBps,
  ranges,
  jupiterQuoteOptions,
  config,
}: EstimateDlmmProIndirectSwapParams): Promise<DlmmProIndirectSwapEstimate> {
  const snapshot = await fetchPoolSnapshot(new DlmmProClient(rpc), rpc, pool);
  const { poolState } = snapshot;
  const { tokenXMint, tokenYMint } = poolState;

  if (inputTokenMint === tokenXMint || inputTokenMint === tokenYMint) {
    throw new Error(
      "Input token must not be tokenX or tokenY for indirect route",
    );
  }

  const getQuote = async (outputMint: Address, amount: bigint) =>
    amount === 0n
      ? null
      : getJupiterQuote(
          {
            inputMint: inputTokenMint,
            outputMint,
            amount,
            user,
            queryParams: {
              slippageBps: swapSlippageBps,
              ...jupiterQuoteOptions,
            },
          },
          config,
        );

  const getQuotes = async (swapAmountToX: bigint) => {
    const swapAmountToY = amountIn - swapAmountToX;
    const [swapToX, swapToY] = await Promise.all([
      getQuote(tokenXMint, swapAmountToX),
      getQuote(tokenYMint, swapAmountToY),
    ]);
    const isQuoted =
      (swapToX !== null || swapAmountToX === 0n) &&
      (swapToY !== null || swapAmountToY === 0n);
    return isQuoted ? { swapToX, swapToY, swapAmountToX, swapAmountToY } : null;
  };

  const { amountX: needX, amountY: needY } = getAmountsPerMultiplier(
    ranges,
    poolState,
  );
  let initialSwapAmountToX = amountIn / 2n;
  if (needY === 0n) {
    initialSwapAmountToX = amountIn;
  } else if (needX === 0n) {
    initialSwapAmountToX = 0n;
  }

  const initialQuotes = await getQuotes(initialSwapAmountToX);
  if (!initialQuotes) {
    throw new Error("Failed to get Jupiter quotes for indirect swap");
  }

  let quotes = initialQuotes;
  if (initialQuotes.swapToX && initialQuotes.swapToY) {
    const refinedSwapAmountToX = getSplit(
      ranges,
      amountIn,
      {
        need: needX,
        cost: initialQuotes.swapAmountToX,
        out: BigInt(initialQuotes.swapToX.outAmount),
      },
      {
        need: needY,
        cost: initialQuotes.swapAmountToY,
        out: BigInt(initialQuotes.swapToY.outAmount),
      },
    );
    quotes = (await getQuotes(refinedSwapAmountToX)) ?? initialQuotes;
  }

  const postSwapX = BigInt(quotes.swapToX?.outAmount ?? 0);
  const postSwapY = BigInt(quotes.swapToY?.outAmount ?? 0);

  return {
    result: {
      ...quotes,
      postSwapX,
      postSwapY,
      currentTickId: poolState.tickCurrentId,
      multiplier: getExpectedMultiplier(
        snapshot,
        ranges,
        poolState,
        postSwapX,
        postSwapY,
      ),
    },
    context: { amountIn, inputTokenMint, pool, swapSlippageBps, ranges },
  };
}
