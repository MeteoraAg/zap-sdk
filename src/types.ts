import { Program, IdlTypes } from "@anchor-lang/core";
import {
  AccountMeta,
  AddressLookupTableAccount,
  Connection,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import BN from "bn.js";
import { Zap } from "./idl/zap/idl";
import Decimal from "decimal.js";
import { SwapQuote, StrategyType } from "@meteora-ag/dlmm";
import { PoolState } from "@meteora-ag/cp-amm-sdk";
import { QuoteExactInResponse } from "@meteora-ag/dlmm-pro-sdk";

export type ZapProgram = Program<Zap>;

/** Jupiter Swap API version used for quotes and swap instructions. */
export enum JupiterApiVersion {
  /** @deprecated `GET /swap/v1/quote` + `POST /swap/v1/swap-instructions`. Use V2; v1 will be removed in a future major version. */
  V1 = "v1",
  /** `GET /swap/v2/build` (default) */
  V2 = "v2",
}

export type ZapConfig = {
  jupiterApiUrl?: string;
  jupiterApiKey?: string;
  /** Defaults to `JupiterApiVersion.V2`. */
  jupiterApiVersion?: JupiterApiVersion;
};

///// ZAPOUT TYPES /////
export type ZapOutParameters = IdlTypes<Zap>["zapOutParameters"];

export type ZapOutParams = {
  userTokenInAccount: PublicKey;
  zapOutParams: ZapOutParameters;
  remainingAccounts: AccountMeta[];
  ammProgram: PublicKey;
  preInstructions: TransactionInstruction[];
  postInstructions: TransactionInstruction[];
};

export type ZapOutThroughDammV2Params = {
  user: PublicKey;
  poolAddress: PublicKey;
  inputMint: PublicKey;
  outputMint: PublicKey;
  inputTokenProgram: PublicKey;
  outputTokenProgram: PublicKey;
  amountIn: BN;
  minimumSwapAmountOut: BN;
  maxSwapAmount: BN;
  percentageToZapOut: number;
};

export type ZapOutThroughDlmmParams = {
  user: PublicKey;
  lbPairAddress: PublicKey;
  inputMint: PublicKey;
  outputMint: PublicKey;
  inputTokenProgram: PublicKey;
  outputTokenProgram: PublicKey;
  amountIn: BN;
  minimumSwapAmountOut: BN;
  maxSwapAmount: BN;
  percentageToZapOut: number;
};

export type ZapOutThroughDlmmProParams = {
  user: PublicKey;
  poolAddress: PublicKey;
  inputMint: PublicKey;
  outputMint: PublicKey;
  inputTokenProgram: PublicKey;
  outputTokenProgram: PublicKey;
  amountIn: BN;
  minimumSwapAmountOut: BN;
  maxSwapAmount: BN;
  percentageToZapOut: number;
};

export interface ZapOutThroughJupiterParams {
  user: PublicKey;
  inputMint: PublicKey;
  outputMint: PublicKey;
  inputTokenProgram: PublicKey;
  outputTokenProgram: PublicKey;
  /** Its `setupInstructions`, when present, add the token accounts the swap needs that the zap does not create. */
  jupiterSwapResponse: Pick<JupiterSwapInstructionResponse, "swapInstruction"> &
    Partial<Pick<JupiterSwapInstructions, "setupInstructions">> &
    JupiterAddressLookupTableFields;
  maxSwapAmount: BN;
  percentageToZapOut: number;
}

/** Jupiter query parameter values. The SDK converts each value to a string. */
export type JupiterQueryParams = Record<string, string | number | boolean>;

export type GetJupiterQuoteParams = {
  inputMint: PublicKey;
  outputMint: PublicKey;
  amount: BN;
  /** Wallet the swap is built for. Sent as `taker` under v2, unused under v1. */
  user: PublicKey;
  /**
   * Any other Jupiter query parameter, such as `slippageBps` or `maxAccounts`. The SDK forwards them
   * to Jupiter as-is and sends nothing else, so Jupiter uses its own default for every parameter not
   * given here. `inputMint`, `outputMint`, `amount` and, under v2, `taker` always come from the fields
   * above, even when they are also given here.
   * Jupiter's API docs are the source of truth for the accepted parameters:
   * - v1 `GET /swap/v1/quote`: https://developers.jup.ag/docs/api-reference/swap/v1/quote
   * - v2 `GET /swap/v2/build`: https://developers.jup.ag/docs/api-reference/swap/build
   */
  queryParams?: JupiterQueryParams;
};

export type GetJupAndDammV2QuotesParams = {
  connection: Connection;
  user: PublicKey;
  inputTokenMint: PublicKey;
  poolState: PoolState;
  tokenADecimal: number;
  tokenBDecimal: number;
  dammV2SlippageBps: number;
  jupSlippageBps: number;
  /**
   * Jupiter query parameters for the quotes this helper requests, see `GetJupiterQuoteParams.queryParams`.
   * The helper sends its slippage argument as `slippageBps`, and these parameters override it.
   */
  jupiterQuoteOptions?: JupiterQueryParams;
  config?: ZapConfig;
};

/** Quote fields shared by v1 `/quote` and v2 `/build` responses. */
export interface JupiterQuoteResponse {
  inputMint: string;
  inAmount: string;
  outputMint: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: string;
  slippageBps: number;
  priceImpactPct: string;
  routePlan: JupiterRoutePlan[];
  /** @deprecated v1 only */
  platformFee?: any;
  /** @deprecated v1 only */
  contextSlot?: number;
  /** @deprecated v1 only */
  timeTaken?: number;
  /** @deprecated v1 only */
  swapUsdValue?: string;
  /** @deprecated v1 only */
  simplerRouteUsed?: boolean;
  /** @deprecated v1 only */
  mostReliableAmmsQuoteReport?: {
    info: Record<string, string>;
  };
  /** @deprecated v1 only */
  useIncurredSlippageForQuoting?: any;
  /** @deprecated v1 only */
  otherRoutePlans?: any;
  /** @deprecated v1 only */
  aggregatorVersion?: any;
}

export interface JupiterRoutePlan {
  swapInfo: any;
  percent: number;
  bps: number;
}

export interface JupiterInstruction {
  programId: string;
  accounts: any[];
  data: string;
}

export interface JupiterInstructionLayout {
  /** Byte offset of amount_in (u64 LE) inside the instruction data */
  amountInOffset: (dataLength: number) => number;
  /** Index of the user transfer authority in the instruction accounts */
  userTransferAuthorityIndex: number;
}

export interface JupiterBlockhashWithMetadata {
  blockhash: number[];
  lastValidBlockHeight: number;
  fetchedAt: {
    secs_since_epoch: number;
    nanos_since_epoch: number;
  };
}

/** Instruction fields shared by v1 `/swap-instructions` and v2 `/build` responses. */
export interface JupiterSwapInstructions {
  computeBudgetInstructions: JupiterInstruction[];
  setupInstructions: JupiterInstruction[];
  swapInstruction: JupiterInstruction;
  cleanupInstruction: JupiterInstruction | null;
  otherInstructions: JupiterInstruction[];
  tipInstruction?: JupiterInstruction | null;
  addressesByLookupTableAddress: Record<string, string[]> | null;
  blockhashWithMetadata: JupiterBlockhashWithMetadata;
}

/** Lookup table fields of a Jupiter swap instructions response: v2 returns the map, v1 returns only the table addresses. */
export type JupiterAddressLookupTableFields = {
  addressesByLookupTableAddress?: Record<string, string[]> | null;
  addressLookupTableAddresses?: string[];
};

/** Response of v2 `GET /swap/v2/build`: quote and instructions in one object. */
export type JupiterBuildResponse = JupiterQuoteResponse &
  JupiterSwapInstructions;

/** @deprecated v1 `POST /swap/v1/swap-instructions` response. Use `JupiterBuildResponse` / `JupiterSwapInstructions`. */
export interface JupiterSwapInstructionResponse {
  tokenLedgerInstruction: JupiterInstruction | null;
  computeBudgetInstructions: JupiterInstruction[];
  setupInstructions: JupiterInstruction[];
  swapInstruction: JupiterInstruction;
  cleanupInstruction: JupiterInstruction;
  otherInstructions: JupiterInstruction[];
  addressLookupTableAddresses: string[];
  prioritizationFeeLamports: number;
  computeUnitLimit: number;
  prioritizationType: {
    computeBudget: {
      microLamports: number;
      estimatedMicroLamports: number;
    };
  };
  simulationSlot: any;
  dynamicSlippageReport: any;
  simulationError: any;
  addressesByLookupTableAddress: any;
  blockhashWithMetadata: {
    blockhash: number[];
    lastValidBlockHeight: number;
    fetchedAt: {
      secs_since_epoch: number;
      nanos_since_epoch: number;
    };
  };
}

export type ProgramStrategyType = IdlTypes<Zap>["strategyType"];

//#region Zap In Types

export type GetZapInDammV2DirectPoolParams = {
  user: PublicKey;
  inputTokenMint: PublicKey;
  amountIn: BN;
  pool: PublicKey;
  positionNftMint: PublicKey;
  maxSqrtPriceChangeBps: number;
  /** Max change of the pool sqrt price, in bps, after the zap in swaps through the pool. Defaults to `maxSqrtPriceChangeBps`. */
  maxSqrtPricePostSwapChangeBps?: number;
  /** Fails the zap in when it adds less liquidity than this to the position. `null` or omitted skips the check. */
  minLiquidity?: BN | null;
  maxTransferAmountExtendPercentage: number;
  slippageBps: number;
  dammV2Quote: {
    swapInAmount: BN;
    consumedInAmount: BN;
    swapOutAmount: BN;
    minSwapOutAmount: BN;
    totalFee: BN;
    priceImpact: Decimal;
  } | null;
  jupiterQuote: JupiterQuoteResponse | null;
  /**
   * Jupiter query parameters for the quotes this helper requests, see `GetJupiterQuoteParams.queryParams`.
   * The helper sends its slippage argument as `slippageBps`, and these parameters override it.
   */
  jupiterQuoteOptions?: JupiterQueryParams;
};

export type GetZapInDammV2IndirectPoolParams = {
  user: PublicKey;
  inputTokenMint: PublicKey;
  amountIn: BN;
  pool: PublicKey;
  positionNftMint: PublicKey;
  maxSqrtPriceChangeBps: number;
  /** Max change of the pool sqrt price, in bps, after the zap in swaps through the pool. Defaults to `maxSqrtPriceChangeBps`. */
  maxSqrtPricePostSwapChangeBps?: number;
  /** Fails the zap in when it adds less liquidity than this to the position. `null` or omitted skips the check. */
  minLiquidity?: BN | null;
  maxTransferAmountExtendPercentage: number;
  slippageBps: number;
  jupiterQuoteToA: JupiterQuoteResponse | null;
  jupiterQuoteToB: JupiterQuoteResponse | null;
  /**
   * Jupiter query parameters for the quotes this helper requests, see `GetJupiterQuoteParams.queryParams`.
   * The helper sends its slippage argument as `slippageBps`, and these parameters override it.
   */
  jupiterQuoteOptions?: JupiterQueryParams;
};

export enum ZapInDammV2PoolSwapRoute {
  Jupiter = "jupiter",
  DammV2 = "dammV2",
}

export type ZapInDammV2DirectPoolParam = {
  user: PublicKey;
  pool: PublicKey;
  position: PublicKey;
  positionNftAccount: PublicKey;
  tokenAMint: PublicKey;
  tokenBMint: PublicKey;
  tokenAVault: PublicKey;
  tokenBVault: PublicKey;
  tokenAProgram: PublicKey;
  tokenBProgram: PublicKey;
  isDirectPool: boolean;
  maxTransferAmount: BN;
  preSqrtPrice: BN;
  maxSqrtPriceChangeBps: number;
  maxSqrtPricePostSwapChangeBps?: number;
  minLiquidity?: BN | null;
  amount: BN;
  preInstructions: TransactionInstruction[];
  swapInstructions: TransactionInstruction[];
  addressLookupTableAccounts: AddressLookupTableAccount[];
  cleanUpInstructions: TransactionInstruction[];
  isTokenA?: boolean;
  swapInEstimate: {
    inAmount: BN;
    route: ZapInDammV2PoolSwapRoute;
  };
};

export enum SwapExternalType {
  swapToA,
  swapToB,
  swapToBoth,
}

export type ZapInDammV2IndirectPoolParam = Omit<
  ZapInDammV2DirectPoolParam,
  "maxTransferAmount" | "swapInEstimate"
> & {
  swapType: SwapExternalType;
  maxTransferAmountA: BN;
  maxTransferAmountB: BN;
  swapInEstimate: {
    inAmountA: BN;
    inAmountB: BN;
    routeA: ZapInDammV2PoolSwapRoute;
    routeB: ZapInDammV2PoolSwapRoute;
  };
};

/**
 * Output of every Zap method that builds on-chain work. `instructions` must run in order but may be
 * split across transactions; `addressLookupTableAccounts` lets the client compile v0 transactions.
 */
export type ZapInstructionsResponse = {
  instructions: TransactionInstruction[];
  /** Lookup tables used by the instructions, each table once. Empty when no Jupiter swap is involved. */
  addressLookupTableAccounts: AddressLookupTableAccount[];
};

export enum DlmmDirectSwapQuoteRoute {
  Jupiter,
  Dlmm,
}

export type SwapQuoteResult =
  | {
      inAmount: BN;
      outAmount: BN;
      route: DlmmDirectSwapQuoteRoute.Jupiter;
      originalQuote: JupiterQuoteResponse;
    }
  | {
      inAmount: BN;
      outAmount: BN;
      route: DlmmDirectSwapQuoteRoute.Dlmm;
      originalQuote: SwapQuote;
    };

export enum DlmmSwapType {
  XToY,
  YToX,
  NoSwap,
}

export enum DlmmSingleSided {
  X,
  Y,
}

export interface EstimateDlmmDirectSwapParams {
  /** Wallet the swap is built for. Sent as Jupiter `taker` under v2. */
  user: PublicKey;
  amountIn: BN;
  inputTokenMint: PublicKey;
  lbPair: PublicKey;
  connection: Connection;
  swapSlippageBps: number;
  minDeltaId: number;
  maxDeltaId: number;
  strategy: StrategyType;
  singleSided?: DlmmSingleSided;
  /**
   * Jupiter query parameters for the quotes this helper requests, see `GetJupiterQuoteParams.queryParams`.
   * The helper sends its slippage argument as `slippageBps`, and these parameters override it.
   */
  jupiterQuoteOptions?: JupiterQueryParams;
  config?: ZapConfig;
}

export interface DlmmDirectSwapEstimateContext {
  amountIn: BN;
  inputTokenMint: PublicKey;
  lbPair: PublicKey;
  swapSlippageBps: number;
  minDeltaId: number;
  maxDeltaId: number;
  strategy: StrategyType;
  singleSided?: DlmmSingleSided;
}

export interface DlmmDirectEstimateResult {
  swapType: DlmmSwapType;
  swapAmount: BN;
  expectedOutput: BN;
  postSwapX: BN;
  postSwapY: BN;
  quote: SwapQuoteResult | null;
}

export interface DlmmDirectSwapEstimate {
  result: DlmmDirectEstimateResult;
  context: DlmmDirectSwapEstimateContext;
}

export interface EstimateDlmmRebalanceSwapParams {
  /** Wallet the swap is built for. Sent as Jupiter `taker` under v2. */
  user: PublicKey;
  position: PublicKey;
  lbPair: PublicKey;
  connection: Connection;
  minDeltaId: number;
  maxDeltaId: number;
  swapSlippageBps: number;
  strategy: StrategyType;
  /**
   * Jupiter query parameters for the quotes this helper requests, see `GetJupiterQuoteParams.queryParams`.
   * The helper sends its slippage argument as `slippageBps`, and these parameters override it.
   */
  jupiterQuoteOptions?: JupiterQueryParams;
  config?: ZapConfig;
}

export interface DlmmDirectRebalanceEstimateContext {
  lbPair: PublicKey;
  position: PublicKey;
  swapSlippageBps: number;
  minDeltaId: number;
  maxDeltaId: number;
  strategy: StrategyType;
  singleSided?: DlmmSingleSided;
}

export interface DlmmDirectRebalanceEstimate {
  result: DlmmDirectEstimateResult;
  context: DlmmDirectRebalanceEstimateContext;
}

export interface EstimateDlmmIndirectSwapParams {
  /** Wallet the swap is built for. Sent as Jupiter `taker` under v2. */
  user: PublicKey;
  amountIn: BN;
  inputTokenMint: PublicKey;
  lbPair: PublicKey;
  connection: Connection;
  swapSlippageBps: number;
  minDeltaId: number;
  maxDeltaId: number;
  strategy: StrategyType;
  singleSided?: DlmmSingleSided;
  /**
   * Jupiter query parameters for the quotes this helper requests, see `GetJupiterQuoteParams.queryParams`.
   * The helper sends its slippage argument as `slippageBps`, and these parameters override it.
   */
  jupiterQuoteOptions?: JupiterQueryParams;
  config?: ZapConfig;
}

export interface DlmmIndirectSwapEstimateResult {
  swapToX: JupiterQuoteResponse | null;
  swapToY: JupiterQuoteResponse | null;
  swapAmountToX: BN;
  swapAmountToY: BN;
  postSwapX: BN;
  postSwapY: BN;
}

export interface DlmmIndirectSwapEstimateContext {
  amountIn: BN;
  inputTokenMint: PublicKey;
  lbPair: PublicKey;
  swapSlippageBps: number;
  minDeltaId: number;
  maxDeltaId: number;
  strategy: StrategyType;
  singleSided?: DlmmSingleSided;
}

export interface DlmmIndirectSwapEstimate {
  result: DlmmIndirectSwapEstimateResult;
  context: DlmmIndirectSwapEstimateContext;
}

export interface RebalanceDlmmPositionParams {
  lbPair: PublicKey;
  position: PublicKey;
  user: PublicKey;
  minDeltaId: number;
  maxDeltaId: number;
  liquiditySlippageBps: number;
  swapSlippageBps: number;
  strategy: StrategyType;
  favorXInActiveId: boolean;
  directSwapEstimate: DlmmDirectEstimateResult;
}

export interface RebalanceDlmmPositionResponse extends ZapInstructionsResponse {
  estimation: {
    currentBalances: {
      tokenX: BN;
      tokenY: BN;
    };
    afterSwap: {
      tokenX: BN;
      tokenY: BN;
    };
  };
}

export interface GetZapInDlmmIndirectParams {
  user: PublicKey;
  lbPair: PublicKey;
  inputTokenMint: PublicKey;
  amountIn: BN;
  maxActiveBinSlippage: number;
  minDeltaId: number;
  maxDeltaId: number;
  strategy: StrategyType;
  favorXInActiveId: boolean;
  swapSlippageBps: number;
  maxTransferAmountExtendPercentage: number;
  indirectSwapEstimate: DlmmIndirectSwapEstimateResult;
  singleSided?: DlmmSingleSided;
}

export interface GetZapInDlmmDirectParams {
  user: PublicKey;
  lbPair: PublicKey;
  inputTokenMint: PublicKey;
  amountIn: BN;
  maxActiveBinSlippage: number;
  minDeltaId: number;
  maxDeltaId: number;
  strategy: StrategyType;
  favorXInActiveId: boolean;
  swapSlippageBps: number;
  maxTransferAmountExtendPercentage: number;
  directSwapEstimate: DlmmDirectEstimateResult;
  singleSided?: DlmmSingleSided;
}

export type ZapInDlmmIndirectPoolParam = {
  user: PublicKey;
  lbPair: PublicKey;
  tokenXMint: PublicKey;
  tokenYMint: PublicKey;
  tokenXProgram: PublicKey;
  tokenYProgram: PublicKey;
  activeId: number;
  minDeltaId: number;
  maxDeltaId: number;
  maxActiveBinSlippage: number;
  favorXInActiveId: boolean;
  strategy: StrategyType;
  maxTransferAmountX: BN;
  maxTransferAmountY: BN;
  preInstructions: TransactionInstruction[];
  swapInstructions: TransactionInstruction[];
  addressLookupTableAccounts: AddressLookupTableAccount[];
  cleanUpInstructions: TransactionInstruction[];
  binArrays: AccountMeta[];
  binArrayBitmapExtension: PublicKey | null;
  isDirectRoute: boolean;
  singleSided?: DlmmSingleSided;
};

export type ZapInDlmmDirectPoolParam = {
  user: PublicKey;
  lbPair: PublicKey;
  tokenXMint: PublicKey;
  tokenYMint: PublicKey;
  tokenXProgram: PublicKey;
  tokenYProgram: PublicKey;
  activeId: number;
  minDeltaId: number;
  maxDeltaId: number;
  maxActiveBinSlippage: number;
  favorXInActiveId: boolean;
  strategy: StrategyType;
  amount: BN;
  maxTransferAmount: BN;
  preInstructions: TransactionInstruction[];
  swapInstructions: TransactionInstruction[];
  addressLookupTableAccounts: AddressLookupTableAccount[];
  cleanUpInstructions: TransactionInstruction[];
  binArrays: AccountMeta[];
  binArrayBitmapExtension: PublicKey | null;
  isDirectRoute: boolean;
  isTokenX: boolean;
  singleSided?: DlmmSingleSided;
};

export type DlmmProZapInParameters = IdlTypes<Zap>["dlmmProZapInParameters"];
export type DlmmProPositionRangeParameters =
  IdlTypes<Zap>["dlmmProPositionRangeParameters"];
export type DlmmProLeftoverParameters =
  IdlTypes<Zap>["dlmmProLeftoverParameters"];

export enum DlmmProDirectSwapQuoteRoute {
  Jupiter,
  DlmmPro,
}

export type DlmmProSwapQuoteResult =
  | {
      inAmount: BN;
      outAmount: BN;
      route: DlmmProDirectSwapQuoteRoute.Jupiter;
      originalQuote: JupiterQuoteResponse;
    }
  | {
      inAmount: BN;
      outAmount: BN;
      route: DlmmProDirectSwapQuoteRoute.DlmmPro;
      originalQuote: QuoteExactInResponse;
    };

export interface DlmmProZapInEstimate {
  /** Expected pool tick: after the swap when it goes through the pool itself. */
  currentTickId: number;
  /**
   * Expected multiplier, each range gets `multiplier * weight` liquidity. Derive
   * `minMultiplier` from it, minus your tolerance.
   */
  multiplier: BN;
}

export interface EstimateDlmmProDirectSwapParams {
  /** Wallet the swap is built for. Sent as Jupiter `taker` under v2. */
  user: PublicKey;
  amountIn: BN;
  inputTokenMint: PublicKey;
  pool: PublicKey;
  connection: Connection;
  swapSlippageBps: number;
  /** Position ranges in absolute tick ids, for example `buildLiquidityShape(...).ranges` of the DLMM Pro SDK. */
  ranges: DlmmProPositionRangeParameters[];
  /**
   * Jupiter query parameters for the quotes this helper requests, see `GetJupiterQuoteParams.queryParams`.
   * The helper sends its slippage argument as `slippageBps`, and these parameters override it.
   */
  jupiterQuoteOptions?: JupiterQueryParams;
  config?: ZapConfig;
}

export interface DlmmProDirectSwapEstimateContext {
  amountIn: BN;
  inputTokenMint: PublicKey;
  pool: PublicKey;
  swapSlippageBps: number;
  ranges: DlmmProPositionRangeParameters[];
}

export interface DlmmProDirectEstimateResult extends DlmmProZapInEstimate {
  swapType: DlmmSwapType;
  swapAmount: BN;
  expectedOutput: BN;
  postSwapX: BN;
  postSwapY: BN;
  quote: DlmmProSwapQuoteResult | null;
}

export interface DlmmProDirectSwapEstimate {
  result: DlmmProDirectEstimateResult;
  context: DlmmProDirectSwapEstimateContext;
}

export type EstimateDlmmProIndirectSwapParams = EstimateDlmmProDirectSwapParams;

export type DlmmProIndirectSwapEstimateContext =
  DlmmProDirectSwapEstimateContext;

export interface DlmmProIndirectSwapEstimateResult
  extends DlmmIndirectSwapEstimateResult, DlmmProZapInEstimate {}

export interface DlmmProIndirectSwapEstimate {
  result: DlmmProIndirectSwapEstimateResult;
  context: DlmmProIndirectSwapEstimateContext;
}

type GetZapInDlmmProParams = {
  user: PublicKey;
  pool: PublicKey;
  inputTokenMint: PublicKey;
  amountIn: BN;
  ranges: DlmmProPositionRangeParameters[];
  /** Max distance between the estimated pool tick and the pool tick when the zap in executes. */
  maxTickSlippage: number;
  /** Fails the zap in when its multiplier is below it. `null` or omitted skips the check. */
  minMultiplier?: BN | null;
  /** Single sided ranges for what the shape does not take. Without them it stays with the user. */
  leftover?: DlmmProLeftoverParameters | null;
  swapSlippageBps: number;
  maxTransferAmountExtendPercentage: number;
};

export type GetZapInDlmmProDirectParams = GetZapInDlmmProParams & {
  directSwapEstimate: DlmmProDirectEstimateResult;
};

export type GetZapInDlmmProIndirectParams = GetZapInDlmmProParams & {
  indirectSwapEstimate: DlmmProIndirectSwapEstimateResult;
};

type ZapInDlmmProPoolParam = {
  user: PublicKey;
  pool: PublicKey;
  tokenXMint: PublicKey;
  tokenYMint: PublicKey;
  tokenXProgram: PublicKey;
  tokenYProgram: PublicKey;
  zapInParameters: DlmmProZapInParameters;
  preInstructions: TransactionInstruction[];
  swapInstructions: TransactionInstruction[];
  addressLookupTableAccounts: AddressLookupTableAccount[];
  cleanUpInstructions: TransactionInstruction[];
  tickArrays: AccountMeta[];
  tickArrayBitmapExtension: PublicKey | null;
};

export type ZapInDlmmProDirectPoolParam = ZapInDlmmProPoolParam & {
  isDirectRoute: true;
  isTokenX: boolean;
  amount: BN;
  maxTransferAmount: BN;
};

export type ZapInDlmmProIndirectPoolParam = ZapInDlmmProPoolParam & {
  isDirectRoute: false;
  maxTransferAmountX: BN;
  maxTransferAmountY: BN;
};

//#endregion Zap In Types

//#region DLMM Pro Crossed Limit Order Types

export type DlmmProFeeLimit = IdlTypes<Zap>["feeLimit"];

export type OpenDlmmProCrossedLimitOrderParams = {
  /** Owner of the tokens and of the limit order. Also pays the rent. */
  user: PublicKey;
  pool: PublicKey;
  /** NFT mint of the limit order. It must sign the transaction, also when no order is placed. */
  nftMint: PublicKey;
  /** An ask sells token X at `tickId` or higher, a bid buys token X with token Y at `tickId` or lower. */
  isAskSide: boolean;
  /** Input amount, token X for an ask and token Y for a bid, including the Token 2022 transfer fee. */
  amount: BN;
  /** Tick of the order and price limit of the swap. Must be a multiple of the pool tick spacing. */
  tickId: number;
  /** Fee bounds of the swap. No bound when omitted. */
  feeLimit?: DlmmProFeeLimit;
  /**
   * When the swap stops short of `tickId`, no order can be placed. `true` keeps what the swap
   * filled and leaves the rest of `amount` with the user. `false`, the default, fails instead.
   */
  allowPartialFill?: boolean;
  /**
   * Most tick arrays the swap is given. A swap that needs more to reach `tickId` stops short of
   * it. Defaults to 3.
   */
  maxTickArrays?: number;
};

//#endregion DLMM Pro Crossed Limit Order Types
