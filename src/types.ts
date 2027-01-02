import type {
  AccountMeta,
  AccountSignerMeta,
  Address,
  AddressesByLookupTableAddress,
  GetAccountInfoApi,
  GetBlockTimeApi,
  GetMinimumBalanceForRentExemptionApi,
  GetMultipleAccountsApi,
  GetProgramAccountsApi,
  GetSlotApi,
  GetTokenAccountsByOwnerApi,
  Instruction,
  Rpc,
  TransactionSigner,
} from "@solana/kit";
import type { PoolState } from "@meteora-ag/cp-amm-sdk";
import type { StrategyType, SwapQuote } from "@meteora-ag/dlmm";
import type {
  NullableOptions,
  QuoteExactInResponse,
} from "@meteora-ag/dlmm-pro-sdk";
import type Decimal from "decimal.js";
import type {
  DlmmProLeftoverParameters,
  DlmmProPositionRangeParameters,
  DlmmProZapInParameters,
  FeeLimit,
  ZapOutParameters,
} from "./generated";

/** The RPC methods the SDK calls, its own and those of the DAMM v2, DLMM and DLMM Pro SDKs. */
export type ZapRpc = Rpc<
  GetAccountInfoApi &
    GetBlockTimeApi &
    GetMinimumBalanceForRentExemptionApi &
    GetMultipleAccountsApi &
    GetProgramAccountsApi &
    GetSlotApi &
    GetTokenAccountsByOwnerApi
>;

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
  /** Leaves Jupiter out of the quotes, for a cluster it has no routes on, such as devnet. */
  disableJupiter?: boolean;
};

///// ZAPOUT TYPES /////
export type ZapOutParams = {
  userTokenInAccount: Address;
  zapOutParams: ZapOutParameters;
  remainingAccounts: readonly (AccountMeta | AccountSignerMeta)[];
  ammProgram: Address;
  preInstructions: Instruction[];
  postInstructions: Instruction[];
};

export type ZapOutThroughDammV2Params = {
  user: TransactionSigner;
  poolAddress: Address;
  inputMint: Address;
  outputMint: Address;
  inputTokenProgram: Address;
  outputTokenProgram: Address;
  amountIn: bigint;
  minimumSwapAmountOut: bigint;
  maxSwapAmount: bigint;
  percentageToZapOut: number;
};

export type ZapOutThroughDlmmParams = {
  user: TransactionSigner;
  lbPairAddress: Address;
  inputMint: Address;
  outputMint: Address;
  inputTokenProgram: Address;
  outputTokenProgram: Address;
  amountIn: bigint;
  minimumSwapAmountOut: bigint;
  maxSwapAmount: bigint;
  percentageToZapOut: number;
};

export type ZapOutThroughDlmmProParams = {
  user: TransactionSigner;
  poolAddress: Address;
  inputMint: Address;
  outputMint: Address;
  inputTokenProgram: Address;
  outputTokenProgram: Address;
  amountIn: bigint;
  minimumSwapAmountOut: bigint;
  maxSwapAmount: bigint;
  percentageToZapOut: number;
};

export interface ZapOutThroughJupiterParams {
  user: TransactionSigner;
  inputMint: Address;
  outputMint: Address;
  inputTokenProgram: Address;
  outputTokenProgram: Address;
  /** Its `setupInstructions`, when present, add the token accounts the swap needs that the zap does not create. */
  jupiterSwapResponse: Pick<JupiterSwapInstructionResponse, "swapInstruction"> &
    Partial<Pick<JupiterSwapInstructions, "setupInstructions">> &
    JupiterAddressLookupTableFields;
  maxSwapAmount: bigint;
  percentageToZapOut: number;
}

/** Jupiter query parameter values. The SDK converts each value to a string. */
export type JupiterQueryParams = Record<string, string | number | boolean>;

export type GetJupiterQuoteParams = {
  inputMint: Address;
  outputMint: Address;
  amount: bigint;
  /** Wallet the swap is built for. Sent as `taker` under v2, unused under v1. */
  user: Address;
  /**
   * Any other Jupiter query parameter, such as `slippageBps` or `maxAccounts`. The SDK forwards them
   * to Jupiter as-is. Under v2, it sends `transactionVersion=0` and `attestFlow=false` unless they are
   * given here. Jupiter uses its own default for every other parameter not given. `inputMint`,
   * `outputMint`, `amount` and, under v2, `taker` always come from the fields above, even when they are
   * also given here.
   * Jupiter's API docs are the source of truth for the accepted parameters:
   * - v1 `GET /swap/v1/quote`: https://developers.jup.ag/docs/api-reference/swap/v1/quote
   * - v2 `GET /swap/v2/build`: https://developers.jup.ag/docs/api-reference/swap/build
   */
  queryParams?: JupiterQueryParams;
};

export type GetJupAndDammV2QuotesParams = {
  rpc: ZapRpc;
  user: Address;
  inputTokenMint: Address;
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
  /** Indexes of the token accounts that can receive the output. An optional one that is not set holds the Jupiter program */
  destinationTokenAccountIndexes: number[];
  /** Whether Jupiter signed the swap. The Zap program does not accept such a swap in a zap out */
  isAttested?: boolean;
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
  JupiterSwapInstructions & {
    /** The `transactionVersion` the swap was requested with. A v1 swap has no lookup tables. */
    transactionVersion?: 0 | 1;
    /** Compute unit price in micro-lamports of a v1 swap. A v0 swap has it in `computeBudgetInstructions`. */
    computeUnitPrice?: string;
  };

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

//#region Zap In Types

export type GetZapInDammV2DirectPoolParams = {
  user: TransactionSigner;
  inputTokenMint: Address;
  amountIn: bigint;
  pool: Address;
  positionNftMint: Address;
  maxSqrtPriceChangeBps: number;
  /** Max change of the pool sqrt price, in bps, after the zap in swaps through the pool. Defaults to `maxSqrtPriceChangeBps`. */
  maxSqrtPricePostSwapChangeBps?: number;
  /** Fails the zap in when it adds less liquidity than this to the position. `null` or omitted skips the check. */
  minLiquidity?: bigint | null;
  maxTransferAmountExtendPercentage: number;
  slippageBps: number;
  dammV2Quote: {
    swapInAmount: bigint;
    consumedInAmount: bigint;
    swapOutAmount: bigint;
    minSwapOutAmount: bigint;
    totalFee: bigint;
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
  user: TransactionSigner;
  inputTokenMint: Address;
  amountIn: bigint;
  pool: Address;
  positionNftMint: Address;
  maxSqrtPriceChangeBps: number;
  /** Max change of the pool sqrt price, in bps, after the zap in swaps through the pool. Defaults to `maxSqrtPriceChangeBps`. */
  maxSqrtPricePostSwapChangeBps?: number;
  /** Fails the zap in when it adds less liquidity than this to the position. `null` or omitted skips the check. */
  minLiquidity?: bigint | null;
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
  user: TransactionSigner;
  pool: Address;
  position: Address;
  positionNftAccount: Address;
  tokenAMint: Address;
  tokenBMint: Address;
  tokenAVault: Address;
  tokenBVault: Address;
  tokenAProgram: Address;
  tokenBProgram: Address;
  isDirectPool: boolean;
  maxTransferAmount: bigint;
  preSqrtPrice: bigint;
  maxSqrtPriceChangeBps: number;
  maxSqrtPricePostSwapChangeBps?: number;
  minLiquidity?: bigint | null;
  amount: bigint;
  preInstructions: Instruction[];
  swapInstructions: Instruction[];
  addressesByLookupTableAddress: AddressesByLookupTableAddress;
  cleanUpInstructions: Instruction[];
  isTokenA?: boolean;
  swapInEstimate: {
    inAmount: bigint;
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
  maxTransferAmountA: bigint;
  maxTransferAmountB: bigint;
  swapInEstimate: {
    inAmountA: bigint;
    inAmountB: bigint;
    routeA: ZapInDammV2PoolSwapRoute;
    routeB: ZapInDammV2PoolSwapRoute;
  };
};

/**
 * Output of every Zap method that builds on-chain work. `instructions` must run in order but may be
 * split across transactions; `addressesByLookupTableAddress` lets the client compress them with the
 * lookup tables.
 */
export type ZapInstructionsResponse = {
  instructions: Instruction[];
  /** Addresses of the lookup tables used by the instructions. Empty when no Jupiter swap is involved. */
  addressesByLookupTableAddress: AddressesByLookupTableAddress;
};

export enum DlmmDirectSwapQuoteRoute {
  Jupiter,
  Dlmm,
}

export type SwapQuoteResult =
  | {
      inAmount: bigint;
      outAmount: bigint;
      route: DlmmDirectSwapQuoteRoute.Jupiter;
      originalQuote: JupiterQuoteResponse;
    }
  | {
      inAmount: bigint;
      outAmount: bigint;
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
  user: Address;
  amountIn: bigint;
  inputTokenMint: Address;
  lbPair: Address;
  rpc: ZapRpc;
  swapSlippageBps: number;
  minDeltaId: number;
  maxDeltaId: number;
  strategy: StrategyType;
  favorXInActiveId?: boolean;
  singleSided?: DlmmSingleSided;
  /**
   * Jupiter query parameters for the quotes this helper requests, see `GetJupiterQuoteParams.queryParams`.
   * The helper sends its slippage argument as `slippageBps`, and these parameters override it.
   */
  jupiterQuoteOptions?: JupiterQueryParams;
  config?: ZapConfig;
}

export interface DlmmDirectSwapEstimateContext {
  amountIn: bigint;
  inputTokenMint: Address;
  lbPair: Address;
  swapSlippageBps: number;
  minDeltaId: number;
  maxDeltaId: number;
  strategy: StrategyType;
  singleSided?: DlmmSingleSided;
}

export interface DlmmDirectEstimateResult {
  swapType: DlmmSwapType;
  swapAmount: bigint;
  expectedOutput: bigint;
  postSwapX: bigint;
  postSwapY: bigint;
  quote: SwapQuoteResult | null;
}

export interface DlmmDirectSwapEstimate {
  result: DlmmDirectEstimateResult;
  context: DlmmDirectSwapEstimateContext;
}

export interface EstimateDlmmRebalanceSwapParams {
  /** Wallet the swap is built for. Sent as Jupiter `taker` under v2. */
  user: Address;
  position: Address;
  lbPair: Address;
  rpc: ZapRpc;
  minDeltaId: number;
  maxDeltaId: number;
  swapSlippageBps: number;
  strategy: StrategyType;
  favorXInActiveId?: boolean;
  /**
   * Jupiter query parameters for the quotes this helper requests, see `GetJupiterQuoteParams.queryParams`.
   * The helper sends its slippage argument as `slippageBps`, and these parameters override it.
   */
  jupiterQuoteOptions?: JupiterQueryParams;
  config?: ZapConfig;
}

export interface DlmmDirectRebalanceEstimateContext {
  lbPair: Address;
  position: Address;
  swapSlippageBps: number;
  minDeltaId: number;
  maxDeltaId: number;
  strategy: StrategyType;
}

export interface DlmmDirectRebalanceEstimate {
  result: DlmmDirectEstimateResult;
  context: DlmmDirectRebalanceEstimateContext;
}

export interface EstimateDlmmIndirectSwapParams {
  /** Wallet the swap is built for. Sent as Jupiter `taker` under v2. */
  user: Address;
  amountIn: bigint;
  inputTokenMint: Address;
  lbPair: Address;
  rpc: ZapRpc;
  swapSlippageBps: number;
  minDeltaId: number;
  maxDeltaId: number;
  strategy: StrategyType;
  favorXInActiveId?: boolean;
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
  swapAmountToX: bigint;
  swapAmountToY: bigint;
  postSwapX: bigint;
  postSwapY: bigint;
}

export interface DlmmIndirectSwapEstimateContext {
  amountIn: bigint;
  inputTokenMint: Address;
  lbPair: Address;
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
  lbPair: Address;
  position: Address;
  user: TransactionSigner;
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
      tokenX: bigint;
      tokenY: bigint;
    };
    afterSwap: {
      tokenX: bigint;
      tokenY: bigint;
    };
  };
}

export interface GetZapInDlmmIndirectParams {
  user: TransactionSigner;
  lbPair: Address;
  inputTokenMint: Address;
  amountIn: bigint;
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
  user: TransactionSigner;
  lbPair: Address;
  inputTokenMint: Address;
  amountIn: bigint;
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
  user: TransactionSigner;
  lbPair: Address;
  tokenXMint: Address;
  tokenYMint: Address;
  tokenXProgram: Address;
  tokenYProgram: Address;
  activeId: number;
  minDeltaId: number;
  maxDeltaId: number;
  maxActiveBinSlippage: number;
  favorXInActiveId: boolean;
  strategy: StrategyType;
  maxTransferAmountX: bigint;
  maxTransferAmountY: bigint;
  preInstructions: Instruction[];
  swapInstructions: Instruction[];
  addressesByLookupTableAddress: AddressesByLookupTableAddress;
  cleanUpInstructions: Instruction[];
  binArrays: AccountMeta[];
  binArrayBitmapExtension: Address | null;
  isDirectRoute: boolean;
  singleSided?: DlmmSingleSided;
};

export type ZapInDlmmDirectPoolParam = {
  user: TransactionSigner;
  lbPair: Address;
  tokenXMint: Address;
  tokenYMint: Address;
  tokenXProgram: Address;
  tokenYProgram: Address;
  activeId: number;
  minDeltaId: number;
  maxDeltaId: number;
  maxActiveBinSlippage: number;
  favorXInActiveId: boolean;
  strategy: StrategyType;
  amount: bigint;
  maxTransferAmount: bigint;
  preInstructions: Instruction[];
  swapInstructions: Instruction[];
  addressesByLookupTableAddress: AddressesByLookupTableAddress;
  cleanUpInstructions: Instruction[];
  binArrays: AccountMeta[];
  binArrayBitmapExtension: Address | null;
  isDirectRoute: boolean;
  isTokenX: boolean;
  singleSided?: DlmmSingleSided;
};

export enum DlmmProDirectSwapQuoteRoute {
  Jupiter,
  DlmmPro,
}

export type DlmmProSwapQuoteResult =
  | {
      inAmount: bigint;
      outAmount: bigint;
      route: DlmmProDirectSwapQuoteRoute.Jupiter;
      originalQuote: JupiterQuoteResponse;
    }
  | {
      inAmount: bigint;
      outAmount: bigint;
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
  multiplier: bigint;
}

export interface EstimateDlmmProDirectSwapParams {
  /** Wallet the swap is built for. Sent as Jupiter `taker` under v2. */
  user: Address;
  amountIn: bigint;
  inputTokenMint: Address;
  pool: Address;
  rpc: ZapRpc;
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
  amountIn: bigint;
  inputTokenMint: Address;
  pool: Address;
  swapSlippageBps: number;
  ranges: DlmmProPositionRangeParameters[];
}

export interface DlmmProDirectEstimateResult extends DlmmProZapInEstimate {
  swapType: DlmmSwapType;
  swapAmount: bigint;
  expectedOutput: bigint;
  postSwapX: bigint;
  postSwapY: bigint;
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
  user: TransactionSigner;
  pool: Address;
  inputTokenMint: Address;
  amountIn: bigint;
  ranges: DlmmProPositionRangeParameters[];
  /** Max distance between the estimated pool tick and the pool tick when the zap in executes. */
  maxTickSlippage: number;
  /** Fails the zap in when its multiplier is below it. `null` or omitted skips the check. */
  minMultiplier?: bigint | null;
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
  user: TransactionSigner;
  pool: Address;
  tokenXMint: Address;
  tokenYMint: Address;
  tokenXProgram: Address;
  tokenYProgram: Address;
  zapInParameters: NullableOptions<DlmmProZapInParameters>;
  preInstructions: Instruction[];
  swapInstructions: Instruction[];
  addressesByLookupTableAddress: AddressesByLookupTableAddress;
  cleanUpInstructions: Instruction[];
  tickArrays: AccountMeta[];
  tickArrayBitmapExtension: Address | null;
};

export type ZapInDlmmProDirectPoolParam = ZapInDlmmProPoolParam & {
  isDirectRoute: true;
  isTokenX: boolean;
  amount: bigint;
  maxTransferAmount: bigint;
};

export type ZapInDlmmProIndirectPoolParam = ZapInDlmmProPoolParam & {
  isDirectRoute: false;
  maxTransferAmountX: bigint;
  maxTransferAmountY: bigint;
};

//#endregion Zap In Types

//#region DLMM Pro Crossed Limit Order Types

export type DlmmProFeeLimit = NullableOptions<FeeLimit>;

export type OpenDlmmProCrossedLimitOrderParams = {
  /** Owner of the tokens and of the limit order. Also pays the rent. */
  user: TransactionSigner;
  pool: Address;
  /** NFT mint of the limit order. It must sign the transaction, also when no order is placed. */
  nftMint: TransactionSigner;
  /** An ask sells token X at `tickId` or higher, a bid buys token X with token Y at `tickId` or lower. */
  isAskSide: boolean;
  /** Input amount, token X for an ask and token Y for a bid, including the Token 2022 transfer fee. */
  amount: bigint;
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
