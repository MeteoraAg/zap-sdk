import {
  type CollectFeeMode,
  CpAmm,
  getAmountAFromLiquidityDelta,
  getAmountAFromLiquidityDeltaForConcentratedLiquidity,
  getAmountBFromLiquidityDelta,
  getAmountBFromLiquidityDeltaForConcentratedLiquidity,
  type PoolState,
  Rounding,
} from "@meteora-ag/cp-amm-sdk";
import { readClock } from "@meteora-ag/dlmm-pro-sdk";
import { fetchMint } from "@solana-program/token-2022";
import Decimal from "decimal.js";
import { MIN_DEPOSIT_UNITS } from "../../constants";
import { getJupiterQuote } from "../jupiter";
import { GetJupAndDammV2QuotesParams, JupiterQuoteResponse } from "../../types";
import {
  convertUiAmountToLamports,
  convertLamportsToUiAmount,
} from "../common";

/**
 * The balances of token A and token B behind the pool's liquidity. A pool without liquidity gets
 * balances in the ratio that its price needs, which can be larger than a u64.
 */
export function getPoolBalances(poolState: PoolState): [bigint, bigint] {
  const { sqrtPrice, sqrtMinPrice, sqrtMaxPrice, liquidity } = poolState;
  // Only a concentrated pool can be empty, a compounding pool keeps its dead liquidity
  if (liquidity === 0n) {
    const ratioLiquidity = 1n << 128n;
    return [
      getAmountAFromLiquidityDeltaForConcentratedLiquidity(
        sqrtPrice,
        sqrtMaxPrice,
        ratioLiquidity,
        Rounding.Down,
      ),
      getAmountBFromLiquidityDeltaForConcentratedLiquidity(
        sqrtMinPrice,
        sqrtPrice,
        ratioLiquidity,
        Rounding.Down,
      ),
    ];
  }
  const collectFeeMode = poolState.collectFeeMode as CollectFeeMode;
  return [
    getAmountAFromLiquidityDelta(
      sqrtPrice,
      sqrtMaxPrice,
      liquidity,
      Rounding.Down,
      collectFeeMode,
      poolState.tokenAAmount,
      liquidity,
    ),
    getAmountBFromLiquidityDelta(
      sqrtMinPrice,
      sqrtPrice,
      liquidity,
      Rounding.Down,
      collectFeeMode,
      poolState.tokenBAmount,
      liquidity,
    ),
  ];
}

// SOL is token A
// (amount - x) / A = x * p / B
// x = amount * B / (p * A + B)

// SOL is token B
// x * p / A = (amount -x ) / B
// x = amount * A / (p * B + A)
export function calculateDirectPoolSwapAmount(
  amount: bigint,
  amountDecimals: number,
  currentPrice: Decimal,
  poolBalanceTokenA: Decimal,
  poolBalanceTokenB: Decimal,
  isInputTokenA: boolean,
): bigint {
  const amountDecimal = convertLamportsToUiAmount(
    new Decimal(amount.toString()),
    amountDecimals,
  );

  let swapAmountDecimal: Decimal;
  if (isInputTokenA) {
    const numerator = amountDecimal.mul(poolBalanceTokenB);
    const denominator = currentPrice
      .mul(poolBalanceTokenA)
      .add(poolBalanceTokenB);

    swapAmountDecimal = numerator.div(denominator);
  } else {
    const numerator = amountDecimal.mul(poolBalanceTokenA);
    const denominator = currentPrice
      .mul(poolBalanceTokenB)
      .add(poolBalanceTokenA);

    swapAmountDecimal = numerator.div(denominator);
  }

  return BigInt(
    convertUiAmountToLamports(swapAmountDecimal, amountDecimals)
      .floor()
      .toFixed(),
  );
}

// x * p1 / A = (amount - x) * p2 / B
// x = amount * p2 * A / (p1 * B + p2 * A)
export function calculateIndirectPoolSwapAmount(
  amount: bigint,
  amountDecimals: number,
  price1: Decimal, // in terms of tokenA per inputToken
  price2: Decimal, // in terms of tokenB per inputToken
  poolBalanceTokenA: Decimal,
  poolBalanceTokenB: Decimal,
): bigint {
  const amountDecimal = convertLamportsToUiAmount(
    new Decimal(amount.toString()),
    amountDecimals,
  );

  const numerator = amountDecimal.mul(price2).mul(poolBalanceTokenA);
  const denominator = price1
    .mul(poolBalanceTokenB)
    .add(price2.mul(poolBalanceTokenA));

  const swapAmountDecimal = numerator.div(denominator);

  return BigInt(
    convertUiAmountToLamports(swapAmountDecimal, amountDecimals)
      .floor()
      .toFixed(),
  );
}

/** The input that buys `MIN_DEPOSIT_UNITS` of the output at the price of `quote`. */
export function getMinSwapAmount({
  inAmount,
  outAmount,
}: JupiterQuoteResponse): bigint {
  // The quote for a cheap input token can round to 0
  return (
    (MIN_DEPOSIT_UNITS * BigInt(inAmount)) / (BigInt(outAmount) || 1n) + 1n
  );
}

/**
 * Limits `swapAmount`, the part of `amount` that goes to one token, so that both tokens get
 * something. A pool inside its price range takes at least one unit of each, and the share of one
 * rounds to 0 when the price is close to the end of the range.
 */
export function limitSwapAmount(
  swapAmount: bigint,
  amount: bigint,
  minSwapAmount: bigint,
  minRest: bigint,
): bigint {
  const maxSwapAmount = amount - minRest;
  if (maxSwapAmount < minSwapAmount) {
    return swapAmount;
  }
  if (swapAmount < minSwapAmount) {
    return minSwapAmount;
  }
  return swapAmount > maxSwapAmount ? maxSwapAmount : swapAmount;
}

export async function getJupAndDammV2Quotes({
  rpc,
  user,
  inputTokenMint,
  poolState,
  tokenADecimal,
  tokenBDecimal,
  dammV2SlippageBps,
  jupSlippageBps,
  jupiterQuoteOptions,
  config,
}: GetJupAndDammV2QuotesParams): Promise<{
  dammV2Quote: {
    swapInAmount: bigint;
    consumedInAmount: bigint;
    swapOutAmount: bigint;
    minSwapOutAmount: bigint;
    totalFee: bigint;
    priceImpact: Decimal;
  } | null;
  jupiterQuote: JupiterQuoteResponse | null;
}> {
  const outputTokenMint =
    poolState.tokenAMint === inputTokenMint
      ? poolState.tokenBMint
      : poolState.tokenAMint;
  const [inputMint, outputMint, clock] = await Promise.all([
    fetchMint(rpc, inputTokenMint),
    fetchMint(rpc, outputTokenMint),
    readClock(rpc),
  ]);
  const dammV2 = new CpAmm(rpc);
  const ONE_TOKEN = 10n ** BigInt(inputMint.data.decimals);

  let dammV2Quote = null;
  try {
    dammV2Quote = dammV2.getQuote({
      inAmount: ONE_TOKEN,
      inputTokenMint,
      slippage: dammV2SlippageBps,
      poolState,
      currentSlot: clock.slot,
      currentTime: clock.timestamp,
      inputTokenInfo: { mint: inputMint, currentEpoch: clock.epoch },
      outputTokenInfo: { mint: outputMint, currentEpoch: clock.epoch },
      tokenADecimal,
      tokenBDecimal,
    });
  } catch (error) {
    // dammV2 quote can fail, for example if the pool has no liquidity
    console.error("Error getting DAMM v2 quote:", error);
  }

  const jupiterQuote = await getJupiterQuote(
    {
      inputMint: inputTokenMint,
      outputMint: outputTokenMint,
      amount: ONE_TOKEN,
      user,
      queryParams: {
        slippageBps: jupSlippageBps,
        ...jupiterQuoteOptions,
      },
    },
    config,
  );
  return {
    dammV2Quote,
    jupiterQuote,
  };
}

export function getExtendMaxAmountTransfer(
  amount: string,
  percentage: number,
): bigint {
  const extendAmount = new Decimal(amount)
    .mul(percentage)
    .div(100)
    .floor()
    .toFixed();

  return BigInt(amount) + BigInt(extendAmount);
}
