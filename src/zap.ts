import {
  AccountMeta,
  AddressLookupTableAccount,
  Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import invariant from "invariant";
import { BN, Program } from "@anchor-lang/core";
import ZapIDL from "./idl/zap/idl.json";
import { Zap as ZapTypes } from "./idl/zap/idl";
import {
  GetZapInDammV2DirectPoolParams,
  GetZapInDammV2IndirectPoolParams,
  SwapExternalType,
  ZapInDammV2DirectPoolParam,
  ZapInDammV2IndirectPoolParam,
  ZapInstructionsResponse,
  ZapOutParams,
  ZapOutThroughDammV2Params,
  ZapOutThroughDlmmParams,
  ZapOutThroughJupiterParams,
  ZapProgram,
  RebalanceDlmmPositionParams,
  RebalanceDlmmPositionResponse,
  GetZapInDlmmIndirectParams,
  GetZapInDlmmDirectParams,
  ZapInDlmmIndirectPoolParam,
  ZapInDlmmDirectPoolParam,
  DlmmSwapType,
  DlmmDirectSwapQuoteRoute,
  DlmmSingleSided,
  ZapInDammV2PoolSwapRoute,
  ZapConfig,
  JupiterApiVersion,
  DlmmProDirectSwapQuoteRoute,
  DlmmProZapInParameters,
  GetZapInDlmmProDirectParams,
  GetZapInDlmmProIndirectParams,
  ZapInDlmmProDirectPoolParam,
  ZapInDlmmProIndirectPoolParam,
  ZapOutThroughDlmmProParams,
  OpenDlmmProCrossedLimitOrderParams,
} from "./types";

import {
  getDammV2Pool,
  getDammV2RemainingAccounts,
  createDammV2SwapPayload,
  getDlmmRemainingAccounts,
  createDlmmSwapPayload,
  getLbPairState,
  getOrCreateATAInstruction,
  getTokenAccountBalance,
  unwrapSOLInstruction,
  wrapSOLInstruction,
  deriveLedgerAccount,
  deriveDammV2EventAuthority,
  deriveDammV2PoolAuthority,
  deriveDlmmEventAuthority,
  deriveDlmmProEventAuthority,
  getDlmmProDepositTransferHookAccounts,
  getDlmmProSwapInstruction,
  getDlmmProSwapTransferHookAccounts,
  getDlmmProTickArraysForSwap,
  getDlmmProZapInTickArrays,
  convertLamportsToUiAmount,
  buildJupiterSwapTransaction,
  toProgramStrategyType,
  filterOutCloseSplTokenAccountInstructions,
  isSingleSidedA,
  isSingleSidedB,
} from "./helpers";
import {
  getJupiterCreateAtaInstructions,
  getJupiterInstructionLayout,
  toTransactionInstruction,
  mergeAddressLookupTableAccounts,
  getJupiterAddressLookupTableAccounts,
} from "./helpers/jupiter";
import {
  getCreateAtaInstructions,
  dedupeCreateAtaInstructions,
} from "./helpers/token";
import { filterOutComputeBudgetInstructions } from "./helpers/common";
import {
  AMOUNT_IN_DAMM_V2_OFFSET,
  AMOUNT_IN_DLMM_OFFSET,
  AMOUNT_IN_DLMM_PRO_OFFSET,
  DAMM_V2_PROGRAM_ID,
  DEFAULT_JUPITER_API_URL,
  DEFAULT_JUPITER_API_VERSION,
  DLMM_PRO_PROGRAM_ID,
  DLMM_PROGRAM_ID,
  JUP_V6_PROGRAM_ID,
  MEMO_PROGRAM_ID,
} from "./constants";
import {
  CollectFeeMode,
  derivePositionAddress,
  derivePositionNftAccount,
  getAmountAFromLiquidityDelta,
  getAmountBFromLiquidityDelta,
  getTokenDecimals,
  getTokenProgram,
  Rounding,
} from "@meteora-ag/cp-amm-sdk";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import DLMM, {
  getTokenProgramId,
  RemainingAccountInfo,
  getAndCapMaxActiveBinSlippage,
  BASIS_POINT_MAX,
  getBinArraysRequiredByPositionRange,
  deriveBinArrayBitmapExtension,
  MAX_ACTIVE_BIN_SLIPPAGE,
  StrategyType,
  buildLiquidityStrategyParameters,
  getLiquidityStrategyParameterBuilder,
} from "@meteora-ag/dlmm";
import {
  DlmmProClient,
  Pool as DlmmProPool,
  deriveLimitOrder as deriveDlmmProLimitOrder,
  deriveOracle as deriveDlmmProOracle,
  derivePoolAuthority as deriveDlmmProPoolAuthority,
  derivePosition as deriveDlmmProPosition,
  deriveReserve as deriveDlmmProReserve,
  deriveTickArray as deriveDlmmProTickArray,
  deriveTickArrayBitmapExtension,
  findNftAccount as findDlmmProNftAccount,
  getTokenProgram as getDlmmProTokenProgram,
  tickIndexFromId as dlmmProTickIndexFromId,
} from "@meteora-ag/dlmm-pro-sdk";
import Decimal from "decimal.js";
import {
  calculateDirectPoolSwapAmount,
  calculateIndirectPoolSwapAmount,
  getExtendMaxAmountTransfer,
} from "./helpers/zapin";

export class Zap {
  private connection: Connection;
  private jupiterApiUrl: string;
  private jupiterApiKey: string;
  private jupiterApiVersion: JupiterApiVersion;
  public zapProgram: ZapProgram;
  /**
   * @param connection - The connection to the Solana cluster
   * @param config - Optional configuration for Jupiter API URL (default: https://api.jup.ag), API key (default: empty string) and API version (default: JupiterApiVersion.V2)
   */
  constructor(connection: Connection, config?: ZapConfig) {
    this.connection = connection;
    this.zapProgram = new Program(ZapIDL as ZapTypes, { connection });
    this.jupiterApiUrl = config?.jupiterApiUrl || DEFAULT_JUPITER_API_URL;
    this.jupiterApiKey = config?.jupiterApiKey || "";
    this.jupiterApiVersion =
      config?.jupiterApiVersion ?? DEFAULT_JUPITER_API_VERSION;
  }

  /////// PRIVATE FUNDTIONS //////
  private async initializeLedgerAccount(
    owner: PublicKey,
    payer: PublicKey,
  ): Promise<TransactionInstruction> {
    return await this.zapProgram.methods
      .initializeLedgerAccount()
      .accountsPartial({
        ledger: deriveLedgerAccount(owner),
        owner,
        payer,
      })
      .instruction();
  }

  private async closeLedgerAccount(
    owner: PublicKey,
    rentReceiver: PublicKey,
  ): Promise<TransactionInstruction> {
    return await this.zapProgram.methods
      .closeLedgerAccount()
      .accountsPartial({
        ledger: deriveLedgerAccount(owner),
        owner,
        rentReceiver,
      })
      .instruction();
  }

  private async setLedgerBalance(
    owner: PublicKey,
    amount: BN,
    isTokenA: boolean,
  ): Promise<TransactionInstruction> {
    return await this.zapProgram.methods
      .setLedgerBalance(amount, isTokenA)
      .accountsPartial({
        ledger: deriveLedgerAccount(owner),
        owner,
      })
      .instruction();
  }

  private async updateLedgerBalanceAfterSwap(
    owner: PublicKey,
    tokenAccount: PublicKey,
    preSourceTokenAccount: BN,
    maxTransferAmount: BN,
    isTokenA: boolean,
  ): Promise<TransactionInstruction> {
    return this.zapProgram.methods
      .updateLedgerBalanceAfterSwap(
        preSourceTokenAccount,
        maxTransferAmount,
        isTokenA,
      )
      .accountsPartial({
        ledger: deriveLedgerAccount(owner),
        tokenAccount,
        owner,
      })
      .instruction();
  }

  private async zapInDammV2(params: {
    user: PublicKey;
    pool: PublicKey;
    position: PublicKey;
    positionNftAccount: PublicKey;
    preSqrtPrice: BN;
    maxSqrtPriceChangeBps: number;
    maxSqrtPricePostSwapChangeBps: number;
    minLiquidity: BN | null;
    tokenAMint: PublicKey;
    tokenBMint: PublicKey;
    tokenAVault: PublicKey;
    tokenBVault: PublicKey;
    tokenAProgram: PublicKey;
    tokenBProgram: PublicKey;
    tokenAAccount: PublicKey;
    tokenBAccount: PublicKey;
  }): Promise<TransactionInstruction> {
    const {
      user,
      pool,
      position,
      positionNftAccount,
      preSqrtPrice,
      maxSqrtPriceChangeBps,
      maxSqrtPricePostSwapChangeBps,
      minLiquidity,
      tokenAMint,
      tokenBMint,
      tokenAVault,
      tokenBVault,
      tokenAProgram,
      tokenBProgram,
      tokenAAccount,
      tokenBAccount,
    } = params;

    return await this.zapProgram.methods
      .zapInDamm2(
        preSqrtPrice,
        maxSqrtPriceChangeBps,
        maxSqrtPricePostSwapChangeBps,
        minLiquidity,
      )
      .accountsPartial({
        ledger: deriveLedgerAccount(user),
        pool,
        poolAuthority: deriveDammV2PoolAuthority(),
        position,
        positionNftAccount,
        tokenAAccount,
        tokenBAccount,
        tokenAVault,
        tokenBVault,
        tokenAMint,
        tokenBMint,
        owner: user,
        tokenAProgram,
        tokenBProgram,
        dammProgram: DAMM_V2_PROGRAM_ID,
        dammEventAuthority: deriveDammV2EventAuthority(),
      })
      .instruction();
  }

  private async resetOrInitializeLedgerAccount(
    user: PublicKey,
  ): Promise<TransactionInstruction[]> {
    const ledgerAccount = deriveLedgerAccount(user);
    const accountInfo = await this.connection.getAccountInfo(ledgerAccount);
    if (accountInfo) {
      const closeLedger = await this.closeLedgerAccount(user, user);
      const reInitializeLedger = await this.initializeLedgerAccount(user, user);
      return [closeLedger, reInitializeLedger];
    }

    return [await this.initializeLedgerAccount(user, user)];
  }

  private async zapInDlmmForInitializedPosition(params: {
    user: PublicKey;
    lbPair: PublicKey;
    position: PublicKey;
    activeId: number;
    minDeltaId: number;
    maxDeltaId: number;
    maxActiveBinSlippage: number;
    favorXInActiveId: boolean;
    binArrays: AccountMeta[];
    strategy: StrategyType;
    remainingAccountInfo: RemainingAccountInfo;
  }): Promise<TransactionInstruction> {
    const {
      user,
      lbPair,
      position,
      activeId,
      minDeltaId,
      maxDeltaId,
      maxActiveBinSlippage,
      favorXInActiveId,
      binArrays,
      strategy,
      remainingAccountInfo,
    } = params;

    const lbPairState = await getLbPairState(this.connection, lbPair);

    const { tokenXMint, tokenYMint, reserveX, reserveY } = lbPairState;

    const [binArrayBitmapExtension] = deriveBinArrayBitmapExtension(
      lbPair,
      DLMM_PROGRAM_ID,
    );

    const binArrayBitmapExtensionData = await this.connection.getAccountInfo(
      binArrayBitmapExtension,
    );

    const { tokenXProgram, tokenYProgram } = getTokenProgramId(lbPairState);

    // we don't need to handle init ata account if not exist here
    // because it already initialized in swap tx
    const userTokenX = getAssociatedTokenAddressSync(
      tokenXMint,
      user,
      false,
      tokenXProgram,
    );
    const userTokenY = getAssociatedTokenAddressSync(
      tokenYMint,
      user,
      false,
      tokenYProgram,
    );

    return await this.zapProgram.methods
      .zapInDlmmForInitializedPosition(
        activeId,
        minDeltaId,
        maxDeltaId,
        maxActiveBinSlippage,
        favorXInActiveId,
        toProgramStrategyType(strategy),
        remainingAccountInfo,
      )
      .accountsPartial({
        ledger: deriveLedgerAccount(user),
        lbPair,
        position,
        binArrayBitmapExtension: binArrayBitmapExtensionData
          ? binArrayBitmapExtension
          : null,
        userTokenX,
        userTokenY,
        reserveX,
        reserveY,
        tokenXMint,
        tokenYMint,
        tokenXProgram,
        tokenYProgram,
        dlmmProgram: DLMM_PROGRAM_ID,
        owner: user,
        rentPayer: user,
        memoProgram: MEMO_PROGRAM_ID,
        dlmmEventAuthority: deriveDlmmEventAuthority(),
        systemProgram: SystemProgram.programId,
      })
      .remainingAccounts(binArrays)
      .instruction();
  }

  private async zapInDlmmForUninitializedPosition(params: {
    user: PublicKey;
    lbPair: PublicKey;
    position: PublicKey;
    activeId: number;
    minDeltaId: number;
    maxDeltaId: number;
    maxActiveBinSlippage: number;
    favorXInActiveId: boolean;
    binArrayBitmapExtension: PublicKey;
    binArrays: AccountMeta[];
    strategy: StrategyType;
    remainingAccountInfo: RemainingAccountInfo;
  }): Promise<TransactionInstruction> {
    const {
      user,
      lbPair,
      position,
      activeId,
      minDeltaId,
      maxDeltaId,
      maxActiveBinSlippage,
      favorXInActiveId,
      binArrayBitmapExtension,
      binArrays,
      strategy,
      remainingAccountInfo,
    } = params;

    const lbPairState = await getLbPairState(this.connection, lbPair);

    const { tokenXMint, tokenYMint, reserveX, reserveY } = lbPairState;

    const binArrayBitmapExtensionData = await this.connection.getAccountInfo(
      binArrayBitmapExtension,
    );

    const { tokenXProgram, tokenYProgram } = getTokenProgramId(lbPairState);

    // we don't need to handle init ata account if not exist here
    // because it already initialized in swap tx
    const userTokenX = getAssociatedTokenAddressSync(
      tokenXMint,
      user,
      false,
      tokenXProgram,
    );
    const userTokenY = getAssociatedTokenAddressSync(
      tokenYMint,
      user,
      false,
      tokenYProgram,
    );

    return await this.zapProgram.methods
      .zapInDlmmForUninitializedPosition(
        minDeltaId,
        maxDeltaId,
        activeId,
        maxActiveBinSlippage,
        favorXInActiveId,
        toProgramStrategyType(strategy),
        remainingAccountInfo,
      )
      .accountsPartial({
        ledger: deriveLedgerAccount(user),
        lbPair,
        position,
        binArrayBitmapExtension: binArrayBitmapExtensionData
          ? binArrayBitmapExtension
          : null,
        userTokenX,
        userTokenY,
        reserveX,
        reserveY,
        tokenXMint,
        tokenYMint,
        tokenXProgram,
        tokenYProgram,
        dlmmProgram: DLMM_PROGRAM_ID,
        owner: user,
        rentPayer: user,
        memoProgram: MEMO_PROGRAM_ID,
        dlmmEventAuthority: deriveDlmmEventAuthority(),
        systemProgram: SystemProgram.programId,
      })
      .remainingAccounts(binArrays)
      .instruction();
  }

  private async zapInDlmmPro(params: {
    user: PublicKey;
    pool: PublicKey;
    nftMint: PublicKey;
    tokenXMint: PublicKey;
    tokenYMint: PublicKey;
    tokenXProgram: PublicKey;
    tokenYProgram: PublicKey;
    userTokenX: PublicKey;
    userTokenY: PublicKey;
    tickArrayBitmapExtension: PublicKey | null;
    tickArrays: AccountMeta[];
    parameters: DlmmProZapInParameters;
  }): Promise<TransactionInstruction> {
    const {
      user,
      pool,
      nftMint,
      tokenXMint,
      tokenYMint,
      tokenXProgram,
      tokenYProgram,
      userTokenX,
      userTokenY,
      tickArrayBitmapExtension,
      tickArrays,
      parameters,
    } = params;

    const { remainingAccounts, remainingAccountsInfo } =
      await getDlmmProDepositTransferHookAccounts(this.connection, {
        pool,
        user,
        tokenXMint,
        tokenYMint,
        userTokenX,
        userTokenY,
      });

    return await this.zapProgram.methods
      .zapInDlmmPro(parameters, remainingAccountsInfo)
      .accountsPartial({
        ledger: deriveLedgerAccount(user),
        pool,
        poolAuthority: deriveDlmmProPoolAuthority(),
        nftMint,
        nftAccount: findDlmmProNftAccount(nftMint, user),
        position: deriveDlmmProPosition(nftMint),
        tickArrayBitmapExtension,
        userTokenX,
        userTokenY,
        reserveX: deriveDlmmProReserve(tokenXMint, pool),
        reserveY: deriveDlmmProReserve(tokenYMint, pool),
        tokenXMint,
        tokenYMint,
        dlmmProProgram: DLMM_PRO_PROGRAM_ID,
        owner: user,
        rentPayer: user,
        tokenXProgram,
        tokenYProgram,
        nftTokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        dlmmProEventAuthority: deriveDlmmProEventAuthority(),
      })
      .remainingAccounts([...remainingAccounts, ...tickArrays])
      .instruction();
  }

  private getZapInDlmmProCommonParams(
    params: GetZapInDlmmProDirectParams | GetZapInDlmmProIndirectParams,
    poolState: DlmmProPool,
    currentTickId: number,
  ) {
    const { user, pool, inputTokenMint, amountIn, ranges, maxTickSlippage } =
      params;
    const { tokenXMint, tokenYMint } = poolState;

    const preInstructions: TransactionInstruction[] = [];
    if (inputTokenMint.equals(NATIVE_MINT)) {
      const {
        tokenAccounts: [userWrapSolAcc],
        instructions: initializeWrapSolIxs,
      } = getCreateAtaInstructions(user, [
        { mint: NATIVE_MINT, tokenProgram: TOKEN_PROGRAM_ID },
      ]);
      preInstructions.push(
        ...initializeWrapSolIxs,
        ...wrapSOLInstruction(
          user,
          userWrapSolAcc,
          BigInt(amountIn.toString()),
        ),
      );
    }

    const cleanUpInstructions: TransactionInstruction[] = [];
    if (
      inputTokenMint.equals(NATIVE_MINT) ||
      tokenXMint.equals(NATIVE_MINT) ||
      tokenYMint.equals(NATIVE_MINT)
    ) {
      const closeWrapSolIx = unwrapSOLInstruction(user, user);
      if (closeWrapSolIx) {
        cleanUpInstructions.push(closeWrapSolIx);
      }
    }

    const zapInParameters: DlmmProZapInParameters = {
      ranges,
      currentTickId,
      maxTickSlippage,
      minMultiplier: params.minMultiplier ?? null,
      leftover: params.leftover ?? null,
    };

    return {
      user,
      pool,
      tokenXMint,
      tokenYMint,
      tokenXProgram: getDlmmProTokenProgram(poolState.tokenXFlag),
      tokenYProgram: getDlmmProTokenProgram(poolState.tokenYFlag),
      zapInParameters,
      preInstructions,
      cleanUpInstructions,
      tickArrays: getDlmmProZapInTickArrays(
        pool,
        poolState.tickSpacing,
        zapInParameters,
      ),
      // DLMM Pro reads it when a tick array lies outside the bitmap kept in the pool
      tickArrayBitmapExtension:
        poolState.isBitmapExtensionInitialized === 1
          ? deriveTickArrayBitmapExtension(pool)
          : null,
    };
  }

  //#region Zap In
  /**
   * Get the parameters for building a DAMM v2 zap in transaction through a direct route
   * Direct route means the input token matches either tokenA or tokenB in the pool
   * so we can swap directly using the pool when it's the optimal route
   *
   * @param params.user - The user's public key
   * @param params.pool - The pool's public key
   * @param params.amountIn - The amount of input token
   * @param params.inputTokenMint - The input token mint
   * @param params.positionNftMint - The position NFT mint account's public key
   * @param params.maxSqrtPriceChangeBps - The maximum change of the pool sqrt price, in basis points, between this call and the first deposit of the zap in
   * @param params.maxSqrtPricePostSwapChangeBps - Optional maximum change of the pool sqrt price, in basis points, between this call and the end of the swap the zap in makes through the pool. Defaults to `maxSqrtPriceChangeBps`
   * @param params.minLiquidity - Optional minimum liquidity the zap in adds to the position. The zap in fails below it
   * @param params.slippageBps - The swap slippage tolerance in basis points
   * @param params.dammV2Quote - The DAMM V2 swap quote for exactly 1 input token in lamports (used for price calculation, not the actual amountIn)
   * @param params.jupiterQuote - The Jupiter swap quote for exactly 1 input token in lamports (used for price calculation, not the actual amountIn)
   * @param params.maxTransferAmountExtendPercentage - The percentage to extend the max transfer amount after the swap
   * @param params.jupiterQuoteOptions - Optional Jupiter query parameters, see `GetJupiterQuoteParams.queryParams`
   * @returns The zap-in transaction parameters for a DAMM V2 direct pool
   * @throws if input token mint matches either tokenA or tokenB in the pool
   * @throws if failed to get both Jupiter and DAMM v2 swap quotes
   * @throws if fail to get jupiter quote or jupiter swap instruction
   */
  async getZapInDammV2DirectPoolParams(
    params: GetZapInDammV2DirectPoolParams,
  ): Promise<ZapInDammV2DirectPoolParam> {
    const {
      user,
      pool,
      inputTokenMint,
      amountIn,
      positionNftMint,
      maxSqrtPriceChangeBps,
      maxSqrtPricePostSwapChangeBps,
      minLiquidity,
      slippageBps,
      dammV2Quote,
      jupiterQuote,
      maxTransferAmountExtendPercentage,
      jupiterQuoteOptions,
    } = params;
    const poolState = await getDammV2Pool(this.connection, pool);
    const {
      tokenAMint,
      tokenBMint,
      tokenAVault,
      tokenBVault,
      tokenAFlag,
      tokenBFlag,
    } = poolState;

    invariant(
      inputTokenMint.equals(tokenAMint) || inputTokenMint.equals(tokenBMint),
      "Invalid input token mint",
    );

    const position = derivePositionAddress(positionNftMint);
    const positionNftAccount = derivePositionNftAccount(positionNftMint);

    const tokenAProgram = getTokenProgram(tokenAFlag);
    const tokenBProgram = getTokenProgram(tokenBFlag);

    const preInstructions: TransactionInstruction[] = [];
    if (inputTokenMint.equals(NATIVE_MINT)) {
      const { ataPubkey: userWrapSolAcc, ix: initializeUserWrapSOLAta } =
        await getOrCreateATAInstruction(
          this.connection,
          NATIVE_MINT,
          user,
          user,
          false,
          TOKEN_PROGRAM_ID,
        );
      initializeUserWrapSOLAta &&
        preInstructions.push(initializeUserWrapSOLAta);

      const wrapSOL = wrapSOLInstruction(
        user,
        userWrapSolAcc,
        BigInt(amountIn.toString()),
      );

      preInstructions.push(...wrapSOL);
    }

    const tokenADecimal = await getTokenDecimals(
      this.connection,
      tokenAMint,
      tokenAProgram,
    );

    const tokenBDecimal = await getTokenDecimals(
      this.connection,
      tokenBMint,
      tokenBProgram,
    );

    const inputTokenDecimal = inputTokenMint.equals(tokenAMint)
      ? tokenADecimal
      : tokenBDecimal;

    const collectFeeMode = poolState.collectFeeMode as CollectFeeMode;

    const poolBalanceTokenA = getAmountAFromLiquidityDelta(
      poolState.sqrtPrice,
      poolState.sqrtMaxPrice,
      poolState.liquidity,
      Rounding.Down,
      collectFeeMode,
      poolState.tokenAAmount,
      poolState.liquidity,
    );
    const poolBalanceTokenB = getAmountBFromLiquidityDelta(
      poolState.sqrtMinPrice,
      poolState.sqrtPrice,
      poolState.liquidity,
      Rounding.Down,
      collectFeeMode,
      poolState.tokenBAmount,
      poolState.liquidity,
    );

    const isInputTokenA = tokenAMint.equals(inputTokenMint);
    const outputTokenMint = isInputTokenA ? tokenBMint : tokenAMint;
    const singleSidedA = isSingleSidedA(poolState);
    const singleSidedB = isSingleSidedB(poolState);

    let amount;
    let swapInstructions: TransactionInstruction[] = [];
    let addressLookupTableAccounts: AddressLookupTableAccount[] = [];
    let maxTransferAmount;
    let swapInAmount: BN;
    let swapRoute: ZapInDammV2PoolSwapRoute;

    if ((singleSidedA && isInputTokenA) || (singleSidedB && !isInputTokenA)) {
      amount = amountIn;
      swapInAmount = new BN(0);
      maxTransferAmount = new BN(0);
      swapRoute = ZapInDammV2PoolSwapRoute.DammV2;
    } else if (
      (singleSidedA && !isInputTokenA) ||
      (singleSidedB && isInputTokenA)
    ) {
      if (
        jupiterQuote !== null &&
        (dammV2Quote === null ||
          new BN(jupiterQuote.outAmount).gte(dammV2Quote.swapOutAmount))
      ) {
        swapInAmount = amountIn;
        amount = new BN(0);

        const result = await buildJupiterSwapTransaction(
          this.connection,
          user,
          inputTokenMint,
          outputTokenMint,
          swapInAmount,
          slippageBps,
          undefined,
          {
            jupiterApiUrl: this.jupiterApiUrl,
            jupiterApiKey: this.jupiterApiKey,
            jupiterApiVersion: this.jupiterApiVersion,
          },
          jupiterQuoteOptions,
        );
        preInstructions.push(
          ...getJupiterCreateAtaInstructions(result.setupInstructions),
        );
        swapInstructions = [result.instruction];
        addressLookupTableAccounts = result.addressLookupTableAccounts;
        maxTransferAmount = getExtendMaxAmountTransfer(
          result.quoteResponse.outAmount,
          maxTransferAmountExtendPercentage,
        );
        swapRoute = ZapInDammV2PoolSwapRoute.Jupiter;
      } else if (dammV2Quote !== null) {
        swapInAmount = new BN(0);
        amount = amountIn;
        maxTransferAmount = new BN(0);
        swapRoute = ZapInDammV2PoolSwapRoute.DammV2;
      } else {
        throw new Error(
          "No Jupiter or DAMM v2 quote found for single-sided swap, unable to proceed",
        );
      }
    } else if (
      jupiterQuote !== null &&
      (dammV2Quote === null ||
        new BN(jupiterQuote.outAmount).gte(dammV2Quote.swapOutAmount))
    ) {
      const price = convertLamportsToUiAmount(
        new Decimal(jupiterQuote.outAmount),
        isInputTokenA ? tokenBDecimal : tokenADecimal,
      );

      swapInAmount = calculateDirectPoolSwapAmount(
        amountIn,
        inputTokenDecimal,
        price,
        convertLamportsToUiAmount(
          new Decimal(poolBalanceTokenA.toString()),
          tokenADecimal,
        ),
        convertLamportsToUiAmount(
          new Decimal(poolBalanceTokenB.toString()),
          tokenBDecimal,
        ),
        isInputTokenA,
      );

      amount = amountIn.sub(swapInAmount);

      const result = await buildJupiterSwapTransaction(
        this.connection,
        user,
        inputTokenMint,
        outputTokenMint,
        swapInAmount,
        slippageBps,
        undefined,
        {
          jupiterApiUrl: this.jupiterApiUrl,
          jupiterApiKey: this.jupiterApiKey,
          jupiterApiVersion: this.jupiterApiVersion,
        },
        jupiterQuoteOptions,
      );
      preInstructions.push(
        ...getJupiterCreateAtaInstructions(result.setupInstructions),
      );
      swapInstructions = [result.instruction];
      addressLookupTableAccounts = result.addressLookupTableAccounts;
      maxTransferAmount = getExtendMaxAmountTransfer(
        result.quoteResponse.outAmount,
        maxTransferAmountExtendPercentage,
      );
      swapRoute = ZapInDammV2PoolSwapRoute.Jupiter;
    } else if (dammV2Quote !== null) {
      const quote = dammV2Quote;
      amount = amountIn;
      const price = convertLamportsToUiAmount(
        new Decimal(quote.swapOutAmount.toString()),
        tokenADecimal,
      );
      swapInAmount = calculateDirectPoolSwapAmount(
        amountIn,
        inputTokenDecimal,
        price,
        convertLamportsToUiAmount(
          new Decimal(poolBalanceTokenA.toString()),
          tokenADecimal,
        ),
        convertLamportsToUiAmount(
          new Decimal(poolBalanceTokenB.toString()),
          tokenBDecimal,
        ),
        isInputTokenA,
      );
      maxTransferAmount = getExtendMaxAmountTransfer(
        quote.swapOutAmount.toString(),
        maxTransferAmountExtendPercentage,
      );
      swapRoute = ZapInDammV2PoolSwapRoute.DammV2;
    } else {
      throw new Error("No Jupiter or DAMM v2 quote found, unable to proceed");
    }

    const cleanUpInstructions: TransactionInstruction[] = [];
    if (tokenAMint.equals(NATIVE_MINT) || tokenBMint.equals(NATIVE_MINT)) {
      const closewrapSol = unwrapSOLInstruction(user, user, false);
      closewrapSol && cleanUpInstructions.push(closewrapSol);
    }

    return {
      user,
      amount,
      pool,
      position,
      positionNftAccount,
      isDirectPool: true,
      isTokenA: isInputTokenA,
      tokenAMint,
      tokenBMint,
      tokenAVault,
      tokenBVault,
      tokenAProgram,
      tokenBProgram,
      maxTransferAmount,
      preSqrtPrice: poolState.sqrtPrice,
      maxSqrtPriceChangeBps,
      maxSqrtPricePostSwapChangeBps,
      minLiquidity,
      preInstructions,
      swapInstructions,
      addressLookupTableAccounts,
      cleanUpInstructions,
      swapInEstimate: {
        inAmount: swapInAmount,
        route: swapRoute,
      },
    };
  }

  /**
   * Get the parameters for building a DAMM v2 zap in transaction through an indirect route
   * Indirect route means the input token does not match either tokenA or tokenB in the pool
   * so we swap the input token to tokenA and tokenB through Jupiter
   *
   * @param params.user - The user's public key
   * @param params.pool - The pool's public key
   * @param params.amountIn - The amount of input token
   * @param params.inputTokenMint - The input token mint
   * @param params.positionNftMint - The position NFT mint account's public key
   * @param params.maxSqrtPriceChangeBps - The maximum change of the pool sqrt price, in basis points, between this call and the first deposit of the zap in
   * @param params.maxSqrtPricePostSwapChangeBps - Optional maximum change of the pool sqrt price, in basis points, between this call and the end of the swap the zap in makes through the pool. Defaults to `maxSqrtPriceChangeBps`
   * @param params.minLiquidity - Optional minimum liquidity the zap in adds to the position. The zap in fails below it
   * @param params.slippageBps - The swap slippage tolerance in basis points
   * @param params.jupiterQuoteToA - The Jupiter quote for swapping to tokenA for exactly 1 input token in lamports (used for price calculation, not the actual amountIn)
   * @param params.jupiterQuoteToB - The Jupiter quote for swapping to tokenB for exactly 1 input token in lamports (used for price calculation, not the actual amountIn)
   * @param params.maxTransferAmountExtendPercentage - The percentage to extend the max transfer amount after the swap
   * @param params.jupiterQuoteOptions - Optional Jupiter query parameters, see `GetJupiterQuoteParams.queryParams`
   * @returns The zap-in transaction parameters for a DAMM V2 indirect pool
   * @throws if input token mint matches either tokenA or tokenB in the pool
   * @throws if no Jupiter quote provided for both tokens
   * @throws if fail to get jupiter quote or jupiter swap instruction
   */
  async getZapInDammV2IndirectPoolParams(
    params: GetZapInDammV2IndirectPoolParams,
  ): Promise<ZapInDammV2IndirectPoolParam | null> {
    const {
      user,
      inputTokenMint,
      pool,
      positionNftMint,
      amountIn,
      maxSqrtPriceChangeBps,
      maxSqrtPricePostSwapChangeBps,
      minLiquidity,
      maxTransferAmountExtendPercentage,
      slippageBps,
      jupiterQuoteToA,
      jupiterQuoteToB,
      jupiterQuoteOptions,
    } = params;
    const poolState = await getDammV2Pool(this.connection, pool);
    const {
      tokenAMint,
      tokenBMint,
      tokenAVault,
      tokenBVault,
      tokenAFlag,
      tokenBFlag,
    } = poolState;

    invariant(
      !inputTokenMint.equals(tokenAMint) && !inputTokenMint.equals(tokenBMint),
      "Invalid input token mint",
    );

    const position = derivePositionAddress(positionNftMint);
    const positionNftAccount = derivePositionNftAccount(positionNftMint);

    const tokenAProgram = getTokenProgram(tokenAFlag);
    const tokenBProgram = getTokenProgram(tokenBFlag);

    const tokenADecimal = await getTokenDecimals(
      this.connection,
      tokenAMint,
      tokenAProgram,
    );

    const tokenBDecimal = await getTokenDecimals(
      this.connection,
      tokenBMint,
      tokenBProgram,
    );

    const inputTokenDecimal = await getTokenDecimals(
      this.connection,
      inputTokenMint,
      TOKEN_PROGRAM_ID,
    );

    const preInstructions: TransactionInstruction[] = [];

    if (inputTokenMint.equals(NATIVE_MINT)) {
      const { ataPubkey: userWrapSolAcc, ix: initializeWrapSOLAta } =
        await getOrCreateATAInstruction(
          this.connection,
          inputTokenMint,
          user,
          user,
          false,
          TOKEN_PROGRAM_ID,
        );
      const wrapSOL = wrapSOLInstruction(
        user,
        userWrapSolAcc,
        BigInt(amountIn.toString()),
      );
      initializeWrapSOLAta && preInstructions.push(initializeWrapSOLAta);
      preInstructions.push(...wrapSOL);
    }

    const cleanUpInstructions: TransactionInstruction[] = [];
    if (
      inputTokenMint.equals(NATIVE_MINT) ||
      tokenAMint.equals(NATIVE_MINT) ||
      tokenBMint.equals(NATIVE_MINT)
    ) {
      const closewrapSol = unwrapSOLInstruction(user, user, false);
      closewrapSol && cleanUpInstructions.push(closewrapSol);
    }

    const collectFeeMode = poolState.collectFeeMode as CollectFeeMode;

    const poolBalanceTokenA = getAmountAFromLiquidityDelta(
      poolState.sqrtPrice,
      poolState.sqrtMaxPrice,
      poolState.liquidity,
      Rounding.Down,
      collectFeeMode,
      poolState.tokenAAmount,
      poolState.liquidity,
    );

    const poolBalanceTokenB = getAmountBFromLiquidityDelta(
      poolState.sqrtMinPrice,
      poolState.sqrtPrice,
      poolState.liquidity,
      Rounding.Down,
      collectFeeMode,
      poolState.tokenBAmount,
      poolState.liquidity,
    );

    const singleSidedA = isSingleSidedA(poolState);
    const singleSidedB = isSingleSidedB(poolState);

    if (singleSidedA) {
      if (!jupiterQuoteToA) {
        throw new Error(
          "No Jupiter quote for token A found for single-sided pool, unable to proceed",
        );
      }
      const result = await buildJupiterSwapTransaction(
        this.connection,
        user,
        inputTokenMint,
        tokenAMint,
        amountIn,
        slippageBps,
        undefined,
        {
          jupiterApiUrl: this.jupiterApiUrl,
          jupiterApiKey: this.jupiterApiKey,
          jupiterApiVersion: this.jupiterApiVersion,
        },
        jupiterQuoteOptions,
      );
      preInstructions.push(
        ...getJupiterCreateAtaInstructions(result.setupInstructions),
      );

      return {
        user,
        pool,
        position,
        positionNftAccount,
        maxSqrtPriceChangeBps,
        maxSqrtPricePostSwapChangeBps,
        minLiquidity,
        amount: new BN(0),
        isDirectPool: false,
        tokenAMint,
        tokenBMint,
        tokenAVault,
        tokenBVault,
        tokenAProgram,
        tokenBProgram,
        maxTransferAmountA: getExtendMaxAmountTransfer(
          result.quoteResponse.outAmount,
          maxTransferAmountExtendPercentage,
        ),
        swapType: SwapExternalType.swapToA,
        maxTransferAmountB: new BN(0),
        preSqrtPrice: poolState.sqrtPrice,
        preInstructions,
        swapInstructions: [result.instruction],
        addressLookupTableAccounts: result.addressLookupTableAccounts,
        cleanUpInstructions,
        swapInEstimate: {
          inAmountA: amountIn,
          inAmountB: new BN(0),
          routeA: ZapInDammV2PoolSwapRoute.Jupiter,
          routeB: ZapInDammV2PoolSwapRoute.DammV2,
        },
      };
    }

    if (singleSidedB) {
      if (!jupiterQuoteToB) {
        throw new Error(
          "No Jupiter quote for token B found for single-sided pool, unable to proceed",
        );
      }
      const result = await buildJupiterSwapTransaction(
        this.connection,
        user,
        inputTokenMint,
        tokenBMint,
        amountIn,
        slippageBps,
        undefined,
        {
          jupiterApiUrl: this.jupiterApiUrl,
          jupiterApiKey: this.jupiterApiKey,
          jupiterApiVersion: this.jupiterApiVersion,
        },
        jupiterQuoteOptions,
      );
      preInstructions.push(
        ...getJupiterCreateAtaInstructions(result.setupInstructions),
      );

      return {
        user,
        pool,
        position,
        positionNftAccount,
        maxSqrtPriceChangeBps,
        maxSqrtPricePostSwapChangeBps,
        minLiquidity,
        amount: new BN(0),
        isDirectPool: false,
        tokenAMint,
        tokenBMint,
        tokenAVault,
        tokenBVault,
        tokenAProgram,
        tokenBProgram,
        maxTransferAmountA: new BN(0),
        maxTransferAmountB: getExtendMaxAmountTransfer(
          result.quoteResponse.outAmount,
          maxTransferAmountExtendPercentage,
        ),
        swapType: SwapExternalType.swapToB,
        preSqrtPrice: poolState.sqrtPrice,
        preInstructions,
        swapInstructions: [result.instruction],
        addressLookupTableAccounts: result.addressLookupTableAccounts,
        cleanUpInstructions,
        swapInEstimate: {
          inAmountA: new BN(0),
          inAmountB: amountIn,
          routeA: ZapInDammV2PoolSwapRoute.DammV2,
          routeB: ZapInDammV2PoolSwapRoute.Jupiter,
        },
      };
    }

    if (jupiterQuoteToA && jupiterQuoteToB === null) {
      const result = await buildJupiterSwapTransaction(
        this.connection,
        user,
        inputTokenMint,
        tokenAMint,
        amountIn,
        slippageBps,
        undefined,
        {
          jupiterApiUrl: this.jupiterApiUrl,
          jupiterApiKey: this.jupiterApiKey,
          jupiterApiVersion: this.jupiterApiVersion,
        },
        jupiterQuoteOptions,
      );
      preInstructions.push(
        ...getJupiterCreateAtaInstructions(result.setupInstructions),
      );

      return {
        user,
        pool,
        position,
        positionNftAccount,
        maxSqrtPriceChangeBps,
        maxSqrtPricePostSwapChangeBps,
        minLiquidity,
        amount: new BN(0),
        isDirectPool: false,
        tokenAMint,
        tokenBMint,
        tokenAVault,
        tokenBVault,
        tokenAProgram,
        tokenBProgram,
        maxTransferAmountA: getExtendMaxAmountTransfer(
          result.quoteResponse.outAmount,
          maxTransferAmountExtendPercentage,
        ),
        swapType: SwapExternalType.swapToA,
        maxTransferAmountB: new BN(0),
        preSqrtPrice: poolState.sqrtPrice,
        preInstructions,
        swapInstructions: [result.instruction],
        addressLookupTableAccounts: result.addressLookupTableAccounts,
        cleanUpInstructions,
        swapInEstimate: {
          inAmountA: amountIn,
          inAmountB: new BN(0),
          routeA: ZapInDammV2PoolSwapRoute.Jupiter,
          routeB: ZapInDammV2PoolSwapRoute.DammV2,
        },
      };
    }

    if (jupiterQuoteToB && jupiterQuoteToA === null) {
      const result = await buildJupiterSwapTransaction(
        this.connection,
        user,
        inputTokenMint,
        tokenBMint,
        amountIn,
        slippageBps,
        undefined,
        {
          jupiterApiUrl: this.jupiterApiUrl,
          jupiterApiKey: this.jupiterApiKey,
          jupiterApiVersion: this.jupiterApiVersion,
        },
        jupiterQuoteOptions,
      );
      preInstructions.push(
        ...getJupiterCreateAtaInstructions(result.setupInstructions),
      );

      return {
        user,
        pool,
        position,
        positionNftAccount,
        maxSqrtPriceChangeBps,
        maxSqrtPricePostSwapChangeBps,
        minLiquidity,
        amount: new BN(0),
        isDirectPool: false,
        tokenAMint,
        tokenBMint,
        tokenAVault,
        tokenBVault,
        tokenAProgram,
        tokenBProgram,
        maxTransferAmountA: new BN(0),
        maxTransferAmountB: getExtendMaxAmountTransfer(
          result.quoteResponse.outAmount,
          maxTransferAmountExtendPercentage,
        ),
        swapType: SwapExternalType.swapToB,
        preSqrtPrice: poolState.sqrtPrice,
        preInstructions,
        swapInstructions: [result.instruction],
        addressLookupTableAccounts: result.addressLookupTableAccounts,
        cleanUpInstructions,
        swapInEstimate: {
          inAmountA: new BN(0),
          inAmountB: amountIn,
          routeA: ZapInDammV2PoolSwapRoute.DammV2,
          routeB: ZapInDammV2PoolSwapRoute.Jupiter,
        },
      };
    }

    if (jupiterQuoteToA && jupiterQuoteToB) {
      const priceA = convertLamportsToUiAmount(
        new Decimal(jupiterQuoteToA.outAmount),
        tokenADecimal,
      );

      const priceB = convertLamportsToUiAmount(
        new Decimal(jupiterQuoteToB.outAmount),
        tokenBDecimal,
      );

      const swapAmountToA = calculateIndirectPoolSwapAmount(
        amountIn,
        inputTokenDecimal,
        priceA,
        priceB,
        convertLamportsToUiAmount(
          new Decimal(poolBalanceTokenA.toString()),
          tokenADecimal,
        ),
        convertLamportsToUiAmount(
          new Decimal(poolBalanceTokenB.toString()),
          tokenBDecimal,
        ),
      );

      const swapAmountToB = amountIn.sub(swapAmountToA);

      const baseParams = {
        user,
        pool,
        position,
        positionNftAccount,
        maxSqrtPriceChangeBps,
        maxSqrtPricePostSwapChangeBps,
        minLiquidity,
        amount: new BN(0),
        isDirectPool: false,
        tokenAMint,
        tokenBMint,
        tokenAVault,
        tokenBVault,
        tokenAProgram,
        tokenBProgram,
        preInstructions,
        preSqrtPrice: poolState.sqrtPrice,
        cleanUpInstructions,
      };

      const swapToA = await buildJupiterSwapTransaction(
        this.connection,
        user,
        inputTokenMint,
        tokenAMint,
        swapAmountToA,
        slippageBps,
        undefined,
        {
          jupiterApiUrl: this.jupiterApiUrl,
          jupiterApiKey: this.jupiterApiKey,
          jupiterApiVersion: this.jupiterApiVersion,
        },
        jupiterQuoteOptions,
      );
      preInstructions.push(
        ...getJupiterCreateAtaInstructions(swapToA.setupInstructions),
      );

      const swapToB = await buildJupiterSwapTransaction(
        this.connection,
        user,
        inputTokenMint,
        tokenBMint,
        swapAmountToB,
        slippageBps,
        undefined,
        {
          jupiterApiUrl: this.jupiterApiUrl,
          jupiterApiKey: this.jupiterApiKey,
          jupiterApiVersion: this.jupiterApiVersion,
        },
        jupiterQuoteOptions,
      );
      preInstructions.push(
        ...getJupiterCreateAtaInstructions(swapToB.setupInstructions),
      );
      return {
        ...baseParams,
        maxTransferAmountA: getExtendMaxAmountTransfer(
          swapToA.quoteResponse.outAmount,
          maxTransferAmountExtendPercentage,
        ),
        maxTransferAmountB: getExtendMaxAmountTransfer(
          swapToB.quoteResponse.outAmount,
          maxTransferAmountExtendPercentage,
        ),
        swapType: SwapExternalType.swapToBoth,
        swapInstructions: [swapToA.instruction, swapToB.instruction],
        addressLookupTableAccounts: mergeAddressLookupTableAccounts(
          swapToA.addressLookupTableAccounts,
          swapToB.addressLookupTableAccounts,
        ),
        swapInEstimate: {
          inAmountA: swapAmountToA,
          inAmountB: swapAmountToB,
          routeA: ZapInDammV2PoolSwapRoute.Jupiter,
          routeB: ZapInDammV2PoolSwapRoute.Jupiter,
        },
      };
    }
    // jupiterQuoteTokenA & jupiterQuoteTokenB both is null
    throw new Error(
      "No Jupiter quote found for both tokens, unable to proceed",
    );
  }

  /**
   * Build the DAMM v2 zap-in instructions
   *
   * Instructions are ordered: setup (token accounts, wrap SOL), swaps, ledger, zap in, clean up.
   * They must run in that order but can be split across several transactions, because state
   * between steps lives in accounts. Splitting loses atomicity, so send split transactions as a bundle.
   * No compute budget instructions are included; the client sets the compute budget for each transaction.
   *
   * @param params.user - The user's public key
   * @param params.pool - The pool's public key
   * @param params.position - The position's public key
   * @param params.positionNftAccount - The position NFT account's public key
   * @param params.tokenAMint - The token A mint
   * @param params.tokenBMint - The token B mint
   * @param params.tokenAVault - The token A vault
   * @param params.tokenBVault - The token B vault
   * @param params.tokenAProgram - The token A program
   * @param params.tokenBProgram - The token B program
   * @param params.isDirectPool - Whether this is a direct pool route
   * @param params.amount - The amount to deposit
   * @param params.preSqrtPrice - The sqrt price before the operation
   * @param params.maxSqrtPriceChangeBps - The maximum change of the pool sqrt price from `preSqrtPrice`, in basis points, at the first deposit of the zap in
   * @param params.maxSqrtPricePostSwapChangeBps - Optional maximum change of the pool sqrt price from `preSqrtPrice`, in basis points, after the swap the zap in makes through the pool. Defaults to `maxSqrtPriceChangeBps`
   * @param params.minLiquidity - Optional minimum liquidity the zap in adds to the position. The zap in fails below it
   * @param params.preInstructions - Instructions to run before the zap in, including the token accounts the Jupiter swaps need. Token account creation repeated here is removed
   * @param params.swapInstructions - Swap instructions to execute
   * @param params.addressLookupTableAccounts - Lookup tables used by the swap instructions
   * @param params.cleanUpInstructions - Instructions to run after the zap in
   * @returns The ordered instructions and the lookup tables they use
   */
  async buildZapInDammV2Transaction(
    params: ZapInDammV2DirectPoolParam | ZapInDammV2IndirectPoolParam,
  ): Promise<ZapInstructionsResponse> {
    const {
      user,
      pool,
      position,
      positionNftAccount,
      tokenAMint,
      tokenBMint,
      tokenAVault,
      tokenBVault,
      tokenAProgram,
      tokenBProgram,
      isDirectPool,
      amount,
      preSqrtPrice,
      maxSqrtPriceChangeBps,
      maxSqrtPricePostSwapChangeBps = maxSqrtPriceChangeBps,
      minLiquidity = null,
      preInstructions,
      swapInstructions,
      addressLookupTableAccounts,
      cleanUpInstructions,
    } = params;

    const {
      tokenAccounts: [tokenAAccount, tokenBAccount],
      instructions: setupInstructions,
    } = getCreateAtaInstructions(user, [
      { mint: tokenAMint, tokenProgram: tokenAProgram },
      { mint: tokenBMint, tokenProgram: tokenBProgram },
    ]);
    setupInstructions.push(...preInstructions);

    const ledgerInstructions = await this.resetOrInitializeLedgerAccount(user);

    if (isDirectPool) {
      const isTokenA = params.isTokenA!;
      const setLedgerBalanceIx = await this.setLedgerBalance(
        user,
        amount,
        isTokenA,
      );

      ledgerInstructions.push(setLedgerBalanceIx);
      if (swapInstructions.length > 0) {
        const tokenAccount = isTokenA ? tokenBAccount : tokenAAccount;
        const preTokenBalance = await getTokenAccountBalance(
          this.connection,
          tokenAccount,
          {
            mint: isTokenA ? tokenBMint : tokenAMint,
            owner: user,
            tokenProgram: isTokenA ? tokenBProgram : tokenAProgram,
          },
        );

        const updateLedgerBalanceAfterSwapIx =
          await this.updateLedgerBalanceAfterSwap(
            user,
            tokenAccount,
            new BN(preTokenBalance),
            (params as ZapInDammV2DirectPoolParam).maxTransferAmount,
            !isTokenA,
          );
        ledgerInstructions.push(updateLedgerBalanceAfterSwapIx);
      }
    } else {
      const preTokenABalance = await getTokenAccountBalance(
        this.connection,
        tokenAAccount,
        { mint: tokenAMint, owner: user, tokenProgram: tokenAProgram },
      );

      const preTokenBBalance = await getTokenAccountBalance(
        this.connection,
        tokenBAccount,
        { mint: tokenBMint, owner: user, tokenProgram: tokenBProgram },
      );

      const updateLedgerBalanceTokenAAfterSwapIx =
        await this.updateLedgerBalanceAfterSwap(
          user,
          tokenAAccount,
          new BN(preTokenABalance),
          (params as ZapInDammV2IndirectPoolParam).maxTransferAmountA,
          true, // is token A
        );

      const updateLedgerBalanceTokenBAfterSwapIx =
        await this.updateLedgerBalanceAfterSwap(
          user,
          tokenBAccount,
          new BN(preTokenBBalance),
          (params as ZapInDammV2IndirectPoolParam).maxTransferAmountB,
          false, // isn't token A
        );
      const swapType = (params as ZapInDammV2IndirectPoolParam).swapType;

      if (swapType == SwapExternalType.swapToA) {
        ledgerInstructions.push(updateLedgerBalanceTokenAAfterSwapIx);
      } else if (swapType == SwapExternalType.swapToB) {
        ledgerInstructions.push(updateLedgerBalanceTokenBAfterSwapIx);
      } else {
        ledgerInstructions.push(
          updateLedgerBalanceTokenAAfterSwapIx,
          updateLedgerBalanceTokenBAfterSwapIx,
        );
      }
    }

    const zapInInstruction = await this.zapInDammV2({
      user,
      pool,
      position,
      positionNftAccount,
      preSqrtPrice,
      maxSqrtPriceChangeBps,
      maxSqrtPricePostSwapChangeBps,
      minLiquidity,
      tokenAMint,
      tokenBMint,
      tokenAVault,
      tokenBVault,
      tokenAProgram,
      tokenBProgram,
      tokenAAccount,
      tokenBAccount,
    });

    const closeLedgerInstruction = await this.closeLedgerAccount(user, user);

    return {
      instructions: [
        ...dedupeCreateAtaInstructions(setupInstructions),
        ...swapInstructions,
        ...ledgerInstructions,
        zapInInstruction,
        closeLedgerInstruction,
        ...cleanUpInstructions,
      ],
      addressLookupTableAccounts,
    };
  }

  /**
   * Get the parameters for building a DLMM zap in transaction through a direct route
   * Direct route means the input token matches either tokenX or tokenY in the pool
   * so we can use the pool directly for swaps when it's the optimal route
   *
   * @param params.user - The user's public key
   * @param params.lbPair - The DLMM pool's public key
   * @param params.amountIn - The amount of input token
   * @param params.inputTokenMint - The input token mint
   * @param params.minDeltaId - The bin delta relative to the active bin for the lower bin position
   * @param params.maxDeltaId - The bin delta relative to the active bin for the upper bin position
   * @param params.strategy - The liquidity distribution strategy
   * @param params.favorXInActiveId - Whether to favor token X in the active bin
   * @param params.swapSlippageBps - Swap slippage vs the **quoted route**, not vs a fair input/output price. Validate `directSwapEstimate` / `outAmount` before send.
   * @param params.maxTransferAmountExtendPercentage - The percentage to extend the max transfer amount after the swap
   * @param params.maxActiveBinSlippage - The maximum active bin slippage
   * @param params.directSwapEstimate - The result from the direct swap estimate
   * @param params.singleSided - Optional single-sided deposit mode (X or Y only) - default is non-single-sided
   * @returns The zap-in transaction parameters for a DLMM direct pool
   * @throws if input token mint does not match either tokenX or tokenY in the pool
   * @throws if fail to get jupiter quote or jupiter swap instruction
   */
  async getZapInDlmmDirectParams(
    params: GetZapInDlmmDirectParams,
  ): Promise<ZapInDlmmDirectPoolParam> {
    const {
      user,
      lbPair,
      amountIn,
      inputTokenMint,
      minDeltaId,
      maxDeltaId,
      strategy,
      favorXInActiveId,
      swapSlippageBps,
      maxTransferAmountExtendPercentage,
      maxActiveBinSlippage,
      directSwapEstimate,
      singleSided,
    } = params;

    const dlmm = await DLMM.create(this.connection, lbPair);
    const { tokenXMint, tokenYMint, activeId } = dlmm.lbPair;

    invariant(
      inputTokenMint.equals(tokenXMint) || inputTokenMint.equals(tokenYMint),
      "Input token must be tokenX or tokenY for direct route",
    );

    const { tokenXProgram, tokenYProgram } = getTokenProgramId(dlmm.lbPair);
    const isTokenX = inputTokenMint.equals(tokenXMint);

    const preInstructions: TransactionInstruction[] = [];
    if (inputTokenMint.equals(NATIVE_MINT)) {
      const { ataPubkey: userWrapSolAcc, ix: initializeWrapSolIx } =
        await getOrCreateATAInstruction(
          this.connection,
          NATIVE_MINT,
          user,
          user,
          false,
          TOKEN_PROGRAM_ID,
        );
      const wrapSOL = wrapSOLInstruction(
        user,
        userWrapSolAcc,
        BigInt(amountIn.toString()),
      );
      initializeWrapSolIx && preInstructions.push(initializeWrapSolIx);
      preInstructions.push(...wrapSOL);
    }

    const swapInstructions: TransactionInstruction[] = [];
    let addressLookupTableAccounts: AddressLookupTableAccount[] = [];
    let maxTransferAmount: BN;

    if (
      directSwapEstimate.swapType !== DlmmSwapType.NoSwap &&
      directSwapEstimate.quote
    ) {
      const swapQuote = directSwapEstimate.quote;
      if (swapQuote.route === DlmmDirectSwapQuoteRoute.Jupiter) {
        const swap = await buildJupiterSwapTransaction(
          this.connection,
          user,
          directSwapEstimate.swapType === DlmmSwapType.XToY
            ? tokenXMint
            : tokenYMint,
          directSwapEstimate.swapType === DlmmSwapType.XToY
            ? tokenYMint
            : tokenXMint,
          directSwapEstimate.swapAmount,
          swapSlippageBps,
          swapQuote.originalQuote,
          {
            jupiterApiUrl: this.jupiterApiUrl,
            jupiterApiKey: this.jupiterApiKey,
            jupiterApiVersion: this.jupiterApiVersion,
          },
        );
        preInstructions.push(
          ...getJupiterCreateAtaInstructions(swap.setupInstructions),
        );
        swapInstructions.push(swap.instruction);
        addressLookupTableAccounts = swap.addressLookupTableAccounts;
      } else {
        const swapForY = directSwapEstimate.swapType === DlmmSwapType.XToY;
        const binArrays = await dlmm.getBinArrayForSwap(swapForY);
        const swapTx = await dlmm.swap({
          inToken: swapForY ? tokenXMint : tokenYMint,
          outToken: swapForY ? tokenYMint : tokenXMint,
          inAmount: directSwapEstimate.swapAmount,
          minOutAmount: directSwapEstimate.expectedOutput,
          lbPair: lbPair,
          user,
          binArraysPubkey: binArrays.map((item) => item.publicKey),
        });
        // dlmm swap adds its own compute unit limit, the client sets the compute budget instead
        swapTx.instructions = filterOutComputeBudgetInstructions(
          swapTx.instructions,
        );

        // Remove close account instructions if swapping involves native SOL
        // The wrapped SOL account will be needed by the zap instruction
        if (tokenXMint.equals(NATIVE_MINT) || tokenYMint.equals(NATIVE_MINT)) {
          swapTx.instructions = swapTx.instructions.filter((ix) => {
            // Filter out CloseAccount instructions (discriminator = 9 for SPL Token)
            if (ix.programId.equals(TOKEN_PROGRAM_ID)) {
              return ix.data[0] !== 9;
            }
            return true;
          });
        }
        swapInstructions.push(...swapTx.instructions);
      }
      maxTransferAmount = getExtendMaxAmountTransfer(
        directSwapEstimate.expectedOutput.toString(),
        maxTransferAmountExtendPercentage,
      );
    } else {
      maxTransferAmount = new BN(0);
    }

    const amount = isTokenX
      ? directSwapEstimate.postSwapX
      : directSwapEstimate.postSwapY;

    const cleanUpInstructions: TransactionInstruction[] = [];
    if (
      inputTokenMint.equals(NATIVE_MINT) ||
      tokenXMint.equals(NATIVE_MINT) ||
      tokenYMint.equals(NATIVE_MINT)
    ) {
      const closewrapSol = unwrapSOLInstruction(user, user, false);
      closewrapSol && cleanUpInstructions.push(closewrapSol);
    }

    const binArrays = getBinArraysRequiredByPositionRange(
      lbPair,
      new BN(activeId + minDeltaId),
      new BN(activeId + maxDeltaId),
      DLMM_PROGRAM_ID,
    ).map((item) => ({
      pubkey: item.key,
      isSigner: false,
      isWritable: true,
    }));

    const [binArrayBitmapExtension] = deriveBinArrayBitmapExtension(
      lbPair,
      DLMM_PROGRAM_ID,
    );

    const binArrayBitmapExtensionData = await this.connection.getAccountInfo(
      binArrayBitmapExtension,
    );

    return {
      user,
      lbPair,
      tokenXMint,
      tokenYMint,
      tokenXProgram,
      tokenYProgram,
      activeId,
      minDeltaId,
      maxDeltaId,
      maxActiveBinSlippage,
      favorXInActiveId,
      strategy,
      isTokenX,
      isDirectRoute: true,
      amount,
      maxTransferAmount,
      preInstructions,
      swapInstructions,
      addressLookupTableAccounts,
      cleanUpInstructions,
      binArrays,
      binArrayBitmapExtension: binArrayBitmapExtensionData
        ? binArrayBitmapExtension
        : null,
      singleSided,
    };
  }

  /**
   * Get the parameters for building a DLMM zap in transaction through an indirect route
   * Indirect route means the input token does not match either tokenX or tokenY in the pool
   * so we swap the input token to tokenX and tokenY through Jupiter when needed
   *
   * @param params.user - The user's public key
   * @param params.lbPair - The DLMM pool's public key
   * @param params.amountIn - The amount of input token
   * @param params.inputTokenMint - The input token mint
   * @param params.minDeltaId - The bin delta relative to the active bin for the lower bin position
   * @param params.maxDeltaId - The bin delta relative to the active bin for the upper bin position
   * @param params.strategy - The liquidity distribution strategy
   * @param params.favorXInActiveId - Whether to favor token X in the active bin
   * @param params.indirectSwapEstimate - The result from the indirect swap estimate
   * @param params.swapSlippageBps - The swap slippage tolerance in basis points
   * @param params.maxTransferAmountExtendPercentage - The percentage to extend the max transfer amount after the swap
   * @param params.maxActiveBinSlippage - The maximum active bin slippage
   * @param params.singleSided - Optional single-sided deposit mode (X or Y only) - default is non-single-sided
   * @returns The zap-in transaction parameters for a DLMM indirect pool
   * @throws if input token mint matches either tokenX or tokenY in the pool
   * @throws if fail to get jupiter quote or jupiter swap instruction
   */
  async getZapInDlmmIndirectParams(
    params: GetZapInDlmmIndirectParams,
  ): Promise<ZapInDlmmIndirectPoolParam> {
    const {
      user,
      lbPair,
      amountIn,
      inputTokenMint,
      minDeltaId,
      maxDeltaId,
      strategy,
      favorXInActiveId,
      indirectSwapEstimate,
      swapSlippageBps,
      maxTransferAmountExtendPercentage,
      maxActiveBinSlippage,
      singleSided,
    } = params;

    const dlmm = await DLMM.create(this.connection, lbPair);
    const { tokenXMint, tokenYMint, activeId } = dlmm.lbPair;

    invariant(
      !inputTokenMint.equals(tokenXMint) && !inputTokenMint.equals(tokenYMint),
      "Input token must not be tokenX or tokenY for indirect route",
    );

    const { tokenXProgram, tokenYProgram } = getTokenProgramId(dlmm.lbPair);

    const preInstructions: TransactionInstruction[] = [];

    if (inputTokenMint.equals(NATIVE_MINT)) {
      const { ataPubkey: userWrapSolAcc, ix: initializeWrapSolIx } =
        await getOrCreateATAInstruction(
          this.connection,
          inputTokenMint,
          user,
          user,
          false,
          TOKEN_PROGRAM_ID,
        );
      const wrapSOL = wrapSOLInstruction(
        user,
        userWrapSolAcc,
        BigInt(amountIn.toString()),
      );
      initializeWrapSolIx && preInstructions.push(initializeWrapSolIx);
      preInstructions.push(...wrapSOL);
    }

    const cleanUpInstructions: TransactionInstruction[] = [];
    if (
      inputTokenMint.equals(NATIVE_MINT) ||
      tokenXMint.equals(NATIVE_MINT) ||
      tokenYMint.equals(NATIVE_MINT)
    ) {
      const closewrapSol = unwrapSOLInstruction(user, user, false);
      closewrapSol && cleanUpInstructions.push(closewrapSol);
    }

    let maxTransferAmountX: BN;
    let maxTransferAmountY: BN;
    const swapInstructions: TransactionInstruction[] = [];
    const swapLookupTables: AddressLookupTableAccount[][] = [];

    const swapAmountToXInLamports = indirectSwapEstimate.swapAmountToX;
    const swapAmountToYInLamports = indirectSwapEstimate.swapAmountToY;

    if (
      !indirectSwapEstimate.swapAmountToX.isZero() &&
      indirectSwapEstimate.swapToX !== null
    ) {
      const swapToX = await buildJupiterSwapTransaction(
        this.connection,
        user,
        inputTokenMint,
        tokenXMint,
        swapAmountToXInLamports,
        swapSlippageBps,
        indirectSwapEstimate.swapToX,
        {
          jupiterApiUrl: this.jupiterApiUrl,
          jupiterApiKey: this.jupiterApiKey,
          jupiterApiVersion: this.jupiterApiVersion,
        },
      );
      preInstructions.push(
        ...getJupiterCreateAtaInstructions(swapToX.setupInstructions),
      );
      swapInstructions.push(swapToX.instruction);
      swapLookupTables.push(swapToX.addressLookupTableAccounts);
    }

    if (
      !indirectSwapEstimate.swapAmountToY.isZero() &&
      indirectSwapEstimate.swapToY !== null
    ) {
      const swapToY = await buildJupiterSwapTransaction(
        this.connection,
        user,
        inputTokenMint,
        tokenYMint,
        swapAmountToYInLamports,
        swapSlippageBps,
        indirectSwapEstimate.swapToY,
        {
          jupiterApiUrl: this.jupiterApiUrl,
          jupiterApiKey: this.jupiterApiKey,
          jupiterApiVersion: this.jupiterApiVersion,
        },
      );
      preInstructions.push(
        ...getJupiterCreateAtaInstructions(swapToY.setupInstructions),
      );
      swapInstructions.push(swapToY.instruction);
      swapLookupTables.push(swapToY.addressLookupTableAccounts);
    }

    const addressLookupTableAccounts = mergeAddressLookupTableAccounts(
      ...swapLookupTables,
    );

    maxTransferAmountX = getExtendMaxAmountTransfer(
      indirectSwapEstimate.postSwapX.toString(),
      maxTransferAmountExtendPercentage,
    );
    maxTransferAmountY = getExtendMaxAmountTransfer(
      indirectSwapEstimate.postSwapY.toString(),
      maxTransferAmountExtendPercentage,
    );

    const binArrays = getBinArraysRequiredByPositionRange(
      lbPair,
      new BN(activeId + minDeltaId),
      new BN(activeId + maxDeltaId),
      DLMM_PROGRAM_ID,
    ).map((item) => ({
      pubkey: item.key,
      isSigner: false,
      isWritable: true,
    }));

    const [binArrayBitmapExtension] = deriveBinArrayBitmapExtension(
      lbPair,
      DLMM_PROGRAM_ID,
    );

    const binArrayBitmapExtensionData = await this.connection.getAccountInfo(
      binArrayBitmapExtension,
    );

    return {
      user,
      lbPair: lbPair,
      tokenXMint,
      tokenYMint,
      tokenXProgram,
      tokenYProgram,
      activeId,
      minDeltaId,
      maxDeltaId,
      maxActiveBinSlippage,
      favorXInActiveId,
      strategy,
      maxTransferAmountX,
      maxTransferAmountY,
      preInstructions,
      swapInstructions,
      addressLookupTableAccounts,
      cleanUpInstructions,
      binArrays,
      binArrayBitmapExtension: binArrayBitmapExtensionData
        ? binArrayBitmapExtension
        : null,
      isDirectRoute: false,
      singleSided,
    };
  }

  /**
   * Build the DLMM zap-in instructions
   *
   * Instructions are ordered: setup (token accounts, wrap SOL), swaps, ledger, zap in, clean up.
   * They must run in that order but can be split across several transactions, because state
   * between steps lives in accounts. Splitting loses atomicity, so send split transactions as a bundle.
   * No compute budget instructions are included; the client sets the compute budget for each transaction.
   *
   * @param params.user - The user's public key
   * @param params.lbPair - The DLMM pool's public key
   * @param params.position - The position's public key
   * @param params.tokenXMint - The token X mint
   * @param params.tokenYMint - The token Y mint
   * @param params.tokenXProgram - The token X program
   * @param params.tokenYProgram - The token Y program
   * @param params.activeId - The active bin ID
   * @param params.minDeltaId - The bin delta relative to the active bin for the lower bin position
   * @param params.maxDeltaId - The bin delta relative to the active bin for the upper bin position
   * @param params.maxActiveBinSlippage - The maximum active bin slippage
   * @param params.favorXInActiveId - Whether to favor token X in the active bin
   * @param params.strategy - The liquidity distribution strategy
   * @param params.preInstructions - Instructions to run before the zap in, including the token accounts the Jupiter swaps need. Token account creation repeated here is removed
   * @param params.swapInstructions - Swap instructions to execute
   * @param params.addressLookupTableAccounts - Lookup tables used by the swap instructions
   * @param params.cleanUpInstructions - Instructions to run after the zap in
   * @param params.binArrays - The bin arrays required for the position
   * @param params.binArrayBitmapExtension - The bin array bitmap extension account if it exists
   * @param params.isDirectRoute - Whether this is a direct route
   * @param params.singleSided - Optional single-sided deposit mode (X or Y only) - default is non-single-sided
   * @returns The ordered instructions and the lookup tables they use
   */
  async buildZapInDlmmTransaction(
    params: (ZapInDlmmIndirectPoolParam | ZapInDlmmDirectPoolParam) & {
      position: PublicKey;
    },
  ): Promise<ZapInstructionsResponse> {
    const {
      user,
      lbPair,
      position,
      tokenXMint,
      tokenYMint,
      tokenXProgram,
      tokenYProgram,
      activeId,
      minDeltaId,
      maxDeltaId,
      maxActiveBinSlippage,
      favorXInActiveId,
      strategy,
      preInstructions,
      swapInstructions,
      addressLookupTableAccounts,
      cleanUpInstructions,
      binArrays,
      binArrayBitmapExtension,
      isDirectRoute,
      singleSided,
    } = params;

    const {
      tokenAccounts: [tokenXAccount, tokenYAccount],
      instructions: setupInstructions,
    } = getCreateAtaInstructions(user, [
      { mint: tokenXMint, tokenProgram: tokenXProgram },
      { mint: tokenYMint, tokenProgram: tokenYProgram },
    ]);
    setupInstructions.push(...preInstructions);

    const ledgerInstructions = await this.resetOrInitializeLedgerAccount(user);

    if (isDirectRoute) {
      const { isTokenX, amount, maxTransferAmount } =
        params as ZapInDlmmDirectPoolParam;

      // For single-sided deposits, only update ledger for the deposited token
      if (singleSided !== undefined) {
        const singleSidedX = singleSided === DlmmSingleSided.X;

        if (swapInstructions.length > 0) {
          const swappedTokenAccount = singleSidedX
            ? tokenXAccount
            : tokenYAccount;
          const preSwappedTokenBalance = await getTokenAccountBalance(
            this.connection,
            swappedTokenAccount,
            {
              mint: singleSidedX ? tokenXMint : tokenYMint,
              owner: user,
              tokenProgram: singleSidedX ? tokenXProgram : tokenYProgram,
            },
          );
          const updateLedgerBalanceAfterSwapIx =
            await this.updateLedgerBalanceAfterSwap(
              user,
              swappedTokenAccount,
              new BN(preSwappedTokenBalance),
              maxTransferAmount,
              singleSidedX,
            );

          ledgerInstructions.push(updateLedgerBalanceAfterSwapIx);
        } else {
          const setLedgerBalanceIx = await this.setLedgerBalance(
            user,
            amount,
            singleSidedX,
          );

          ledgerInstructions.push(setLedgerBalanceIx);
        }
      } else {
        const setLedgerBalanceIx = await this.setLedgerBalance(
          user,
          amount,
          isTokenX,
        );
        ledgerInstructions.push(setLedgerBalanceIx);

        if (swapInstructions.length > 0) {
          const swappedTokenAccount = isTokenX ? tokenYAccount : tokenXAccount;
          const preSwappedTokenBalance = await getTokenAccountBalance(
            this.connection,
            swappedTokenAccount,
            {
              mint: isTokenX ? tokenYMint : tokenXMint,
              owner: user,
              tokenProgram: isTokenX ? tokenYProgram : tokenXProgram,
            },
          );

          const updateLedgerBalanceAfterSwapIx =
            await this.updateLedgerBalanceAfterSwap(
              user,
              swappedTokenAccount,
              new BN(preSwappedTokenBalance),
              maxTransferAmount,
              !isTokenX,
            );

          ledgerInstructions.push(updateLedgerBalanceAfterSwapIx);
        }
      }
    } else {
      const { maxTransferAmountX, maxTransferAmountY } =
        params as ZapInDlmmIndirectPoolParam;

      if (singleSided !== undefined) {
        const singleSidedX = singleSided === DlmmSingleSided.X;
        const swappedTokenAccount = singleSidedX
          ? tokenXAccount
          : tokenYAccount;
        const preSwappedTokenBalance = await getTokenAccountBalance(
          this.connection,
          swappedTokenAccount,
          {
            mint: singleSidedX ? tokenXMint : tokenYMint,
            owner: user,
            tokenProgram: singleSidedX ? tokenXProgram : tokenYProgram,
          },
        );
        const updateLedgerBalanceAfterSwapIx =
          await this.updateLedgerBalanceAfterSwap(
            user,
            swappedTokenAccount,
            new BN(preSwappedTokenBalance),
            singleSidedX ? maxTransferAmountX : maxTransferAmountY,
            singleSidedX,
          );

        ledgerInstructions.push(updateLedgerBalanceAfterSwapIx);
      } else {
        const preTokenXBalance = await getTokenAccountBalance(
          this.connection,
          tokenXAccount,
          { mint: tokenXMint, owner: user, tokenProgram: tokenXProgram },
        );
        const preTokenYBalance = await getTokenAccountBalance(
          this.connection,
          tokenYAccount,
          { mint: tokenYMint, owner: user, tokenProgram: tokenYProgram },
        );
        const updateLedgerBalanceTokenXAfterSwapIx =
          await this.updateLedgerBalanceAfterSwap(
            user,
            tokenXAccount,
            new BN(preTokenXBalance),
            maxTransferAmountX,
            true,
          );
        const updateLedgerBalanceTokenYAfterSwapIx =
          await this.updateLedgerBalanceAfterSwap(
            user,
            tokenYAccount,
            new BN(preTokenYBalance),
            maxTransferAmountY,
            false,
          );

        ledgerInstructions.push(updateLedgerBalanceTokenXAfterSwapIx);
        ledgerInstructions.push(updateLedgerBalanceTokenYAfterSwapIx);
      }
    }

    const dlmm = await DLMM.create(this.connection, lbPair);
    const { remainingAccountsInfo: remainingAccountInfo } =
      await getDlmmRemainingAccounts(
        this.connection,
        lbPair,
        user,
        tokenXAccount,
        tokenYAccount,
        tokenXProgram,
        tokenYProgram,
        dlmm.lbPair,
      );

    const zapInInstruction = await this.zapInDlmmForUninitializedPosition({
      user,
      lbPair,
      position,
      activeId,
      minDeltaId,
      maxDeltaId,
      maxActiveBinSlippage,
      favorXInActiveId,
      binArrayBitmapExtension:
        binArrayBitmapExtension ||
        deriveBinArrayBitmapExtension(lbPair, DLMM_PROGRAM_ID)[0],
      binArrays,
      strategy,
      remainingAccountInfo,
    });

    const closeLedgerInstruction = await this.closeLedgerAccount(user, user);

    return {
      instructions: [
        ...dedupeCreateAtaInstructions(setupInstructions),
        ...swapInstructions,
        ...ledgerInstructions,
        zapInInstruction,
        closeLedgerInstruction,
        ...cleanUpInstructions,
      ],
      addressLookupTableAccounts,
    };
  }

  /**
   * High level method for DLMM position rebalancing
   * Consist of remove liquidity, zap out through Jupiter or DLMM, and zap back in to rebalance the position
   *
   * Instructions are ordered: setup (token accounts), init bin arrays, rebalance position, swap, ledger,
   * zap in, clean up. They must run in that order but can be split across several transactions.
   * Splitting loses atomicity, so send split transactions as a bundle.
   * No compute budget instructions are included. The zap-in instruction was measured at about 462k
   * compute units. Without a compute unit limit, a transaction gets 200k units per instruction (up to
   * 1.4M), which may not cover it, so set a compute unit limit on the transaction that holds it.
   *
   * @param params - Rebalancing DLMM position parameters
   * @param params.lbPairAddress - The DLMM pool address
   * @param params.positionAddress - The position address
   * @param params.user - Public key of the user performing the rebalance
   * @param params.minDeltaId - The minimum delta of bins for the rebalanced position relative to the active bin
   * @param params.maxDeltaId - The maximum delta of bins for the rebalanced position relative to the active bin
   * @param params.liquiditySlippageBps - The maximum slippage in basis points for the rebalance liquidity operation (percentage * 100)
   * @param params.swapSlippageBps - The maximum slippage in basis points for the swap operation (percentage * 100)
   * @param params.strategy - The strategy to use for the rebalance
   * @param params.favorXInActiveId - Whether to favor token X in the active bin
   * @param params.directSwapEstimate - The estimate of the direct swap operation
   * @returns The ordered instructions, the lookup tables they use, and the estimated balances
   * @throws if fail to get jupiter quote or jupiter swap instruction
   */
  async rebalanceDlmmPosition(
    params: RebalanceDlmmPositionParams,
  ): Promise<RebalanceDlmmPositionResponse> {
    const {
      lbPair,
      position,
      user,
      minDeltaId,
      maxDeltaId,
      liquiditySlippageBps,
      swapSlippageBps,
      strategy,
      favorXInActiveId,
      directSwapEstimate,
    } = params;

    const dlmm = await DLMM.create(this.connection, lbPair);
    const userPosition = await dlmm.getPosition(position);
    const { tokenXProgram, tokenYProgram } = getTokenProgramId(dlmm.lbPair);

    const {
      tokenAccounts: [userTokenX, userTokenY],
      instructions: setupInstructions,
    } = getCreateAtaInstructions(user, [
      { mint: dlmm.lbPair.tokenXMint, tokenProgram: tokenXProgram },
      { mint: dlmm.lbPair.tokenYMint, tokenProgram: tokenYProgram },
    ]);

    const strategyParamBuilder = getLiquidityStrategyParameterBuilder(strategy);
    const { x0, y0, deltaX, deltaY } = buildLiquidityStrategyParameters(
      new BN(0),
      new BN(0),
      new BN(minDeltaId),
      new BN(maxDeltaId),
      new BN(dlmm.lbPair.binStep),
      favorXInActiveId,
      new BN(dlmm.lbPair.activeId),
      strategyParamBuilder,
    );
    const { rebalancePosition, simulationResult } =
      await dlmm.simulateRebalancePosition(
        position,
        userPosition.positionData,
        true,
        true,
        [
          // we are not depositing any liquidity, but we're still providing this
          // so the rebalancePosition will properly initialize any uninitialized bins
          {
            x0,
            y0,
            deltaX,
            deltaY,
            minDeltaId: new BN(minDeltaId),
            maxDeltaId: new BN(maxDeltaId),
            favorXInActiveBin: favorXInActiveId,
          },
        ],
        [
          {
            minBinId: new BN(userPosition.positionData.lowerBinId),
            maxBinId: new BN(userPosition.positionData.upperBinId),
            bps: new BN(BASIS_POINT_MAX), // remove all liquidity
          },
        ],
      );

    const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
      liquiditySlippageBps / 100,
      dlmm.lbPair.binStep,
      MAX_ACTIVE_BIN_SLIPPAGE,
    );

    const {
      initBinArrayInstructions,
      rebalancePositionInstruction: _rebalancePositionInstruction,
    } = await dlmm.rebalancePosition(
      { simulationResult, rebalancePosition },
      new BN(maxActiveBinSlippage),
    );

    // dlmm rebalance adds its own compute unit limit, the client sets the compute budget instead
    let rebalancePositionInstruction = filterOutComputeBudgetInstructions(
      _rebalancePositionInstruction,
    );
    if (
      dlmm.lbPair.tokenXMint.equals(NATIVE_MINT) ||
      dlmm.lbPair.tokenYMint.equals(NATIVE_MINT)
    ) {
      // rebalance liquidity tries to close the wrapped SOL account, we need to filter it out
      rebalancePositionInstruction = filterOutCloseSplTokenAccountInstructions(
        rebalancePositionInstruction,
      );
    }

    // swap tokens to balance if needed
    const tokenXAmount = new BN(userPosition.positionData.totalXAmount);
    const tokenYAmount = new BN(userPosition.positionData.totalYAmount);
    let swapInstructions: TransactionInstruction[] = [];
    let addressLookupTableAccounts: AddressLookupTableAccount[] = [];
    if (
      directSwapEstimate.swapType !== DlmmSwapType.NoSwap &&
      directSwapEstimate.quote
    ) {
      const swapQuote = directSwapEstimate.quote;
      if (swapQuote.route === DlmmDirectSwapQuoteRoute.Jupiter) {
        const swap = await buildJupiterSwapTransaction(
          this.connection,
          user,
          directSwapEstimate.swapType === DlmmSwapType.XToY
            ? dlmm.lbPair.tokenXMint
            : dlmm.lbPair.tokenYMint,
          directSwapEstimate.swapType === DlmmSwapType.XToY
            ? dlmm.lbPair.tokenYMint
            : dlmm.lbPair.tokenXMint,
          directSwapEstimate.swapAmount,
          swapSlippageBps,
          swapQuote.originalQuote,
          {
            jupiterApiUrl: this.jupiterApiUrl,
            jupiterApiKey: this.jupiterApiKey,
            jupiterApiVersion: this.jupiterApiVersion,
          },
        );
        setupInstructions.push(
          ...getJupiterCreateAtaInstructions(swap.setupInstructions),
        );
        swapInstructions = [swap.instruction];
        addressLookupTableAccounts = swap.addressLookupTableAccounts;
      } else {
        const swapForY = directSwapEstimate.swapType === DlmmSwapType.XToY;
        const binArrays = await dlmm.getBinArrayForSwap(swapForY);
        const swapTx = await dlmm.swap({
          inToken: swapForY ? dlmm.lbPair.tokenXMint : dlmm.lbPair.tokenYMint,
          outToken: swapForY ? dlmm.lbPair.tokenYMint : dlmm.lbPair.tokenXMint,
          inAmount: directSwapEstimate.swapAmount,
          minOutAmount: directSwapEstimate.expectedOutput,
          lbPair,
          user,
          binArraysPubkey: binArrays.map((item) => item.publicKey),
        });
        // dlmm swap adds its own compute unit limit, the client sets the compute budget instead
        swapTx.instructions = filterOutComputeBudgetInstructions(
          swapTx.instructions,
        );

        if (
          dlmm.lbPair.tokenXMint.equals(NATIVE_MINT) ||
          dlmm.lbPair.tokenYMint.equals(NATIVE_MINT)
        ) {
          // dlmm swap tries to close the wrapped SOL account, we need to filter it out
          swapTx.instructions = filterOutCloseSplTokenAccountInstructions(
            swapTx.instructions,
          );
        }
        swapInstructions = swapTx.instructions;
      }
    }

    const preTokenXBalance = await getTokenAccountBalance(
      this.connection,
      userTokenX,
      {
        mint: dlmm.lbPair.tokenXMint,
        owner: user,
        tokenProgram: tokenXProgram,
      },
    );
    const preTokenYBalance = await getTokenAccountBalance(
      this.connection,
      userTokenY,
      {
        mint: dlmm.lbPair.tokenYMint,
        owner: user,
        tokenProgram: tokenYProgram,
      },
    );

    const tokenXAmountAfterSwap =
      directSwapEstimate.swapType === DlmmSwapType.XToY
        ? tokenXAmount.sub(directSwapEstimate.swapAmount)
        : directSwapEstimate.swapType === DlmmSwapType.YToX
          ? tokenXAmount.add(directSwapEstimate.expectedOutput)
          : tokenXAmount;
    const tokenYAmountAfterSwap =
      directSwapEstimate.swapType === DlmmSwapType.XToY
        ? tokenYAmount.add(directSwapEstimate.expectedOutput)
        : directSwapEstimate.swapType === DlmmSwapType.YToX
          ? tokenYAmount.sub(directSwapEstimate.swapAmount)
          : tokenYAmount;

    // initialize ledger if needed and update balances
    const ledgerAddress = deriveLedgerAccount(user);
    const ledgerAccountInfo =
      await this.connection.getAccountInfo(ledgerAddress);
    const ledgerInstructions: TransactionInstruction[] = [];
    if (!ledgerAccountInfo) {
      // initialize ledger account when it already exists will cause an error
      const initLedgerIx = await this.initializeLedgerAccount(user, user);
      ledgerInstructions.push(initLedgerIx);
    }

    const updateLedgerXIx = await this.updateLedgerBalanceAfterSwap(
      user,
      userTokenX,
      new BN(preTokenXBalance),
      tokenXAmountAfterSwap,
      true,
    );
    ledgerInstructions.push(updateLedgerXIx);
    const updateLedgerYIx = await this.updateLedgerBalanceAfterSwap(
      user,
      userTokenY,
      new BN(preTokenYBalance),
      tokenYAmountAfterSwap,
      false,
    );
    ledgerInstructions.push(updateLedgerYIx);

    const binArrays = getBinArraysRequiredByPositionRange(
      lbPair,
      new BN(dlmm.lbPair.activeId + minDeltaId),
      new BN(dlmm.lbPair.activeId + maxDeltaId),
      DLMM_PROGRAM_ID,
    ).map((item) => ({
      pubkey: item.key,
      isSigner: false,
      isWritable: true,
    }));

    const { remainingAccountsInfo: remainingAccountInfo } =
      await getDlmmRemainingAccounts(
        this.connection,
        lbPair,
        user,
        userTokenX,
        userTokenY,
        tokenXProgram,
        tokenYProgram,
        dlmm.lbPair,
      );
    const zapInInstruction = await this.zapInDlmmForInitializedPosition({
      user,
      lbPair,
      position,
      activeId: dlmm.lbPair.activeId,
      minDeltaId,
      maxDeltaId,
      maxActiveBinSlippage,
      favorXInActiveId,
      binArrays,
      strategy,
      remainingAccountInfo,
    });
    const cleanUpInstructions: TransactionInstruction[] = [
      await this.closeLedgerAccount(user, user),
    ];
    // unwrap any remaining WSOL back to native SOL
    if (
      dlmm.lbPair.tokenXMint.equals(NATIVE_MINT) ||
      dlmm.lbPair.tokenYMint.equals(NATIVE_MINT)
    ) {
      const unwrapIx = unwrapSOLInstruction(user, user);
      if (unwrapIx) {
        cleanUpInstructions.push(unwrapIx);
      }
    }

    return {
      instructions: [
        ...dedupeCreateAtaInstructions(setupInstructions),
        ...filterOutComputeBudgetInstructions(initBinArrayInstructions),
        ...rebalancePositionInstruction,
        ...swapInstructions,
        ...ledgerInstructions,
        zapInInstruction,
        ...cleanUpInstructions,
      ],
      addressLookupTableAccounts,
      estimation: {
        currentBalances: {
          tokenX: tokenXAmount,
          tokenY: tokenYAmount,
        },
        afterSwap: {
          tokenX: tokenXAmountAfterSwap,
          tokenY: tokenYAmountAfterSwap,
        },
      },
    };
  }

  /**
   * Get the parameters for building a DLMM Pro zap in transaction through a direct route
   * Direct route means the input token matches either tokenX or tokenY in the pool
   * so we can use the pool directly for swaps when it's the optimal route
   *
   * @param params.user - The user's public key
   * @param params.pool - The DLMM Pro pool's public key
   * @param params.amountIn - The amount of input token
   * @param params.inputTokenMint - The input token mint
   * @param params.ranges - The position ranges in absolute tick ids, with their weights. Each range gets `multiplier * weight` liquidity
   * @param params.maxTickSlippage - The maximum distance between the pool tick of the estimate and the pool tick when the zap in executes
   * @param params.minMultiplier - Optional minimum multiplier. The zap in fails below it. Derive it from the `multiplier` of the estimate: the tick slippage alone does not bound the liquidity when a range bound is close to the price
   * @param params.leftover - Optional single sided ranges that take what the ranges leave of the token that is not used up. Without them it stays with the user
   * @param params.swapSlippageBps - Swap slippage vs the **quoted route**, not vs a fair input/output price. Validate `directSwapEstimate` / `outAmount` before send.
   * @param params.maxTransferAmountExtendPercentage - The percentage to extend the max transfer amount after the swap
   * @param params.directSwapEstimate - The result from the direct swap estimate
   * @returns The zap-in transaction parameters for a DLMM Pro direct pool
   * @throws if input token mint does not match either tokenX or tokenY in the pool
   * @throws if fail to get jupiter quote or jupiter swap instruction
   */
  async getZapInDlmmProDirectParams(
    params: GetZapInDlmmProDirectParams,
  ): Promise<ZapInDlmmProDirectPoolParam> {
    const {
      user,
      pool,
      inputTokenMint,
      swapSlippageBps,
      maxTransferAmountExtendPercentage,
      directSwapEstimate,
    } = params;

    const client = new DlmmProClient(this.connection);
    const poolState = await client.state.fetchPool(pool);
    const { tokenXMint, tokenYMint } = poolState;

    invariant(
      inputTokenMint.equals(tokenXMint) || inputTokenMint.equals(tokenYMint),
      "Input token must be tokenX or tokenY for direct route",
    );

    const isTokenX = inputTokenMint.equals(tokenXMint);
    const commonParams = this.getZapInDlmmProCommonParams(
      params,
      poolState,
      directSwapEstimate.currentTickId,
    );

    const swapInstructions: TransactionInstruction[] = [];
    let addressLookupTableAccounts: AddressLookupTableAccount[] = [];
    let maxTransferAmount = new BN(0);

    if (
      directSwapEstimate.swapType !== DlmmSwapType.NoSwap &&
      directSwapEstimate.quote
    ) {
      const swapQuote = directSwapEstimate.quote;
      if (swapQuote.route === DlmmProDirectSwapQuoteRoute.Jupiter) {
        const swap = await buildJupiterSwapTransaction(
          this.connection,
          user,
          inputTokenMint,
          isTokenX ? tokenYMint : tokenXMint,
          directSwapEstimate.swapAmount,
          swapSlippageBps,
          swapQuote.originalQuote,
          {
            jupiterApiUrl: this.jupiterApiUrl,
            jupiterApiKey: this.jupiterApiKey,
            jupiterApiVersion: this.jupiterApiVersion,
          },
        );
        commonParams.preInstructions.push(
          ...getJupiterCreateAtaInstructions(swap.setupInstructions),
        );
        swapInstructions.push(swap.instruction);
        addressLookupTableAccounts = swap.addressLookupTableAccounts;
      } else {
        const { tickArrays, tickArrayBitmapExtension } =
          swapQuote.originalQuote;
        swapInstructions.push(
          await getDlmmProSwapInstruction(client, {
            pool,
            tokenXMint,
            tokenYMint,
            user,
            swapForY: isTokenX,
            tickArrays,
            tickArrayBitmapExtension,
            parameters: {
              inputAmount: directSwapEstimate.swapAmount,
              minimumOutputAmount: directSwapEstimate.expectedOutput
                .muln(BASIS_POINT_MAX - swapSlippageBps)
                .divn(BASIS_POINT_MAX),
            },
          }),
        );
      }
      maxTransferAmount = getExtendMaxAmountTransfer(
        directSwapEstimate.expectedOutput.toString(),
        maxTransferAmountExtendPercentage,
      );
    }

    return {
      ...commonParams,
      isDirectRoute: true,
      isTokenX,
      amount: isTokenX
        ? directSwapEstimate.postSwapX
        : directSwapEstimate.postSwapY,
      maxTransferAmount,
      swapInstructions,
      addressLookupTableAccounts,
    };
  }

  /**
   * Get the parameters for building a DLMM Pro zap in transaction through an indirect route
   * Indirect route means the input token does not match either tokenX or tokenY in the pool
   * so we swap the input token to tokenX and tokenY through Jupiter when needed
   *
   * @param params.user - The user's public key
   * @param params.pool - The DLMM Pro pool's public key
   * @param params.amountIn - The amount of input token
   * @param params.inputTokenMint - The input token mint
   * @param params.ranges - The position ranges in absolute tick ids, with their weights. Each range gets `multiplier * weight` liquidity
   * @param params.maxTickSlippage - The maximum distance between the pool tick of the estimate and the pool tick when the zap in executes
   * @param params.minMultiplier - Optional minimum multiplier. The zap in fails below it. Derive it from the `multiplier` of the estimate: the tick slippage alone does not bound the liquidity when a range bound is close to the price
   * @param params.leftover - Optional single sided ranges that take what the ranges leave of the token that is not used up. Without them it stays with the user
   * @param params.swapSlippageBps - The swap slippage tolerance in basis points
   * @param params.maxTransferAmountExtendPercentage - The percentage to extend the max transfer amount after the swap
   * @param params.indirectSwapEstimate - The result from the indirect swap estimate
   * @returns The zap-in transaction parameters for a DLMM Pro indirect pool
   * @throws if input token mint matches either tokenX or tokenY in the pool
   * @throws if fail to get jupiter quote or jupiter swap instruction
   */
  async getZapInDlmmProIndirectParams(
    params: GetZapInDlmmProIndirectParams,
  ): Promise<ZapInDlmmProIndirectPoolParam> {
    const {
      user,
      pool,
      inputTokenMint,
      swapSlippageBps,
      maxTransferAmountExtendPercentage,
      indirectSwapEstimate,
    } = params;

    const poolState = await new DlmmProClient(this.connection).state.fetchPool(
      pool,
    );
    const { tokenXMint, tokenYMint } = poolState;

    invariant(
      !inputTokenMint.equals(tokenXMint) && !inputTokenMint.equals(tokenYMint),
      "Input token must not be tokenX or tokenY for indirect route",
    );

    const commonParams = this.getZapInDlmmProCommonParams(
      params,
      poolState,
      indirectSwapEstimate.currentTickId,
    );

    const swapInstructions: TransactionInstruction[] = [];
    const swapLookupTables: AddressLookupTableAccount[][] = [];

    const swaps = [
      {
        outputMint: tokenXMint,
        amount: indirectSwapEstimate.swapAmountToX,
        quote: indirectSwapEstimate.swapToX,
      },
      {
        outputMint: tokenYMint,
        amount: indirectSwapEstimate.swapAmountToY,
        quote: indirectSwapEstimate.swapToY,
      },
    ];
    for (const { outputMint, amount, quote } of swaps) {
      if (amount.isZero() || quote === null) {
        continue;
      }
      const swap = await buildJupiterSwapTransaction(
        this.connection,
        user,
        inputTokenMint,
        outputMint,
        amount,
        swapSlippageBps,
        quote,
        {
          jupiterApiUrl: this.jupiterApiUrl,
          jupiterApiKey: this.jupiterApiKey,
          jupiterApiVersion: this.jupiterApiVersion,
        },
      );
      commonParams.preInstructions.push(
        ...getJupiterCreateAtaInstructions(swap.setupInstructions),
      );
      swapInstructions.push(swap.instruction);
      swapLookupTables.push(swap.addressLookupTableAccounts);
    }

    return {
      ...commonParams,
      isDirectRoute: false,
      maxTransferAmountX: getExtendMaxAmountTransfer(
        indirectSwapEstimate.postSwapX.toString(),
        maxTransferAmountExtendPercentage,
      ),
      maxTransferAmountY: getExtendMaxAmountTransfer(
        indirectSwapEstimate.postSwapY.toString(),
        maxTransferAmountExtendPercentage,
      ),
      swapInstructions,
      addressLookupTableAccounts: mergeAddressLookupTableAccounts(
        ...swapLookupTables,
      ),
    };
  }

  /**
   * Build the DLMM Pro zap-in instructions
   *
   * The zap in opens a new position, whose NFT mint must sign the transaction that holds the
   * zap-in instruction, and deposits into every range in one instruction.
   *
   * Instructions are ordered: setup (token accounts, wrap SOL), swaps, ledger, zap in, clean up.
   * They must run in that order but can be split across several transactions, because state
   * between steps lives in accounts. Splitting loses atomicity, so send split transactions as a bundle.
   * No compute budget instructions are included. The zap-in instruction alone can use more than the
   * 200k compute units a transaction gets per instruction by default, so set a compute unit limit
   * on the transaction that holds it.
   *
   * @param params.user - The user's public key
   * @param params.pool - The DLMM Pro pool's public key
   * @param params.nftMint - The NFT mint of the new position
   * @param params.tokenXMint - The token X mint
   * @param params.tokenYMint - The token Y mint
   * @param params.tokenXProgram - The token X program
   * @param params.tokenYProgram - The token Y program
   * @param params.zapInParameters - The ranges, the pool tick they were built against, the slippage bounds and the leftover ranges
   * @param params.preInstructions - Instructions to run before the zap in, including the token accounts the Jupiter swaps need. Token account creation repeated here is removed
   * @param params.swapInstructions - Swap instructions to execute
   * @param params.addressLookupTableAccounts - Lookup tables used by the swap instructions
   * @param params.cleanUpInstructions - Instructions to run after the zap in
   * @param params.tickArrays - The tick arrays the position can need
   * @param params.tickArrayBitmapExtension - The tick array bitmap extension account if it exists
   * @param params.isDirectRoute - Whether this is a direct route
   * @returns The ordered instructions and the lookup tables they use
   */
  async buildZapInDlmmProTransaction(
    params: (ZapInDlmmProDirectPoolParam | ZapInDlmmProIndirectPoolParam) & {
      nftMint: PublicKey;
    },
  ): Promise<ZapInstructionsResponse> {
    const {
      user,
      pool,
      nftMint,
      tokenXMint,
      tokenYMint,
      tokenXProgram,
      tokenYProgram,
      zapInParameters,
      preInstructions,
      swapInstructions,
      addressLookupTableAccounts,
      cleanUpInstructions,
      tickArrays,
      tickArrayBitmapExtension,
    } = params;

    const {
      tokenAccounts: [tokenXAccount, tokenYAccount],
      instructions: setupInstructions,
    } = getCreateAtaInstructions(user, [
      { mint: tokenXMint, tokenProgram: tokenXProgram },
      { mint: tokenYMint, tokenProgram: tokenYProgram },
    ]);
    setupInstructions.push(...preInstructions);

    const ledgerInstructions = await this.resetOrInitializeLedgerAccount(user);

    const updateLedgerBalanceAfterSwap = async (
      isTokenX: boolean,
      maxTransferAmount: BN,
    ) => {
      const tokenAccount = isTokenX ? tokenXAccount : tokenYAccount;
      const preTokenBalance = await getTokenAccountBalance(
        this.connection,
        tokenAccount,
        {
          mint: isTokenX ? tokenXMint : tokenYMint,
          owner: user,
          tokenProgram: isTokenX ? tokenXProgram : tokenYProgram,
        },
      );
      return this.updateLedgerBalanceAfterSwap(
        user,
        tokenAccount,
        new BN(preTokenBalance),
        maxTransferAmount,
        isTokenX,
      );
    };

    if (params.isDirectRoute) {
      const { isTokenX, amount, maxTransferAmount } = params;
      ledgerInstructions.push(
        await this.setLedgerBalance(user, amount, isTokenX),
      );
      if (swapInstructions.length > 0) {
        ledgerInstructions.push(
          await updateLedgerBalanceAfterSwap(!isTokenX, maxTransferAmount),
        );
      }
    } else {
      ledgerInstructions.push(
        await updateLedgerBalanceAfterSwap(true, params.maxTransferAmountX),
        await updateLedgerBalanceAfterSwap(false, params.maxTransferAmountY),
      );
    }

    const zapInInstruction = await this.zapInDlmmPro({
      user,
      pool,
      nftMint,
      tokenXMint,
      tokenYMint,
      tokenXProgram,
      tokenYProgram,
      userTokenX: tokenXAccount,
      userTokenY: tokenYAccount,
      tickArrayBitmapExtension,
      tickArrays,
      parameters: zapInParameters,
    });

    const closeLedgerInstruction = await this.closeLedgerAccount(user, user);

    return {
      instructions: [
        ...dedupeCreateAtaInstructions(setupInstructions),
        ...swapInstructions,
        ...ledgerInstructions,
        zapInInstruction,
        closeLedgerInstruction,
        ...cleanUpInstructions,
      ],
      addressLookupTableAccounts,
    };
  }
  //#endregion Zap In

  /////// ZAPOUT FUNTIONS ///////

  /**
   * Executes a generic zap out operation with custom parameters.
   *
   * @param params - Zap out operation parameters
   * @param params.userTokenInAccount - Token ledger account to zap out from
   * @param params.zapOutParams - Zap out parameters
   * @param params.remainingAccounts - Additional accounts needed for the operation
   * @param params.ammProgram - AMM program ID to interact with
   * @param params.preInstructions - Instructions to run before the zap out
   * @param params.postInstructions - Instructions to run after the zap out
   * @returns The pre-instructions, the zap out instruction and the post-instructions in order, with no lookup tables
   */
  async zapOut(params: ZapOutParams): Promise<ZapInstructionsResponse> {
    const {
      zapOutParams,
      userTokenInAccount,
      remainingAccounts,
      ammProgram,
      preInstructions,
      postInstructions,
    } = params;
    const zapOutInstruction = await this.zapProgram.methods
      .zapOut(zapOutParams)
      .accountsPartial({
        userTokenInAccount,
        ammProgram,
      })
      .remainingAccounts(remainingAccounts)
      .instruction();

    return {
      instructions: [
        ...preInstructions,
        zapOutInstruction,
        ...postInstructions,
      ],
      addressLookupTableAccounts: [],
    };
  }

  /**
   * Performs a token swap using Jupiter V6 protocol as part of a zap out operation.
   * Swaps tokens from the input token ledger to the user's output token account.
   *
   * @param params - Jupiter V6 swap parameters from Jupiter API
   * @param params.user - Public key of the user performing the swap
   * @param params.inputMint - Token mint being swapped from
   * @param params.outputMint - Token mint being swapped to
   * @param params.jupiterSwapResponse - Jupiter swap instruction response. Its lookup table fields, when present, are returned as `addressLookupTableAccounts` (v1 tables are fetched with one RPC call)
   * @param params.inputTokenProgram - Token program for the input token (defaults to SPL Token)
   * @param params.outputTokenProgram - Token program for the output token (defaults to SPL Token)
   * @param params.maxSwapAmount - Maximum amount of input token to swap
   * @param params.percentageToZapOut - Percentage of input token to zap out
   * @returns The ordered instructions and the lookup tables of the Jupiter swap
   */
  async zapOutThroughJupiter(
    params: ZapOutThroughJupiterParams,
  ): Promise<ZapInstructionsResponse> {
    const {
      user,
      inputMint,
      outputMint,
      inputTokenProgram,
      outputTokenProgram,
      jupiterSwapResponse,
      maxSwapAmount,
      percentageToZapOut,
    } = params;

    const preInstructions: TransactionInstruction[] = [];
    const postInstructions: TransactionInstruction[] = [];

    const {
      tokenAccounts: [inputTokenAccount],
      instructions: createAtaInstructions,
    } = getCreateAtaInstructions(user, [
      { mint: inputMint, tokenProgram: inputTokenProgram },
      { mint: outputMint, tokenProgram: outputTokenProgram },
    ]);
    preInstructions.push(...createAtaInstructions);
    preInstructions.push(
      ...getJupiterCreateAtaInstructions(
        (jupiterSwapResponse.setupInstructions ?? []).map(
          toTransactionInstruction,
        ),
      ),
    );

    // DO NOT NEED WRAP AS THIS WILL BE HANDLED BY REMOVE LIQUIDITY'S SKIPUNWRAPSOL BOOLEAN

    const preUserTokenBalance = await getTokenAccountBalance(
      this.connection,
      inputTokenAccount,
      { mint: inputMint, owner: user, tokenProgram: inputTokenProgram },
    );

    const remainingAccounts = jupiterSwapResponse.swapInstruction.accounts.map(
      (account) => {
        let pubkey =
          typeof account.pubkey === "string"
            ? new PublicKey(account.pubkey)
            : account.pubkey;
        // Ensure no account is marked as signer - the zap program handles signing
        return {
          pubkey: pubkey,
          isSigner: account.isSigner,
          isWritable: account.isWritable,
        };
      },
    );

    const payloadData = Buffer.from(
      jupiterSwapResponse.swapInstruction.data,
      "base64",
    );

    const offsetAmountIn = getJupiterInstructionLayout(
      payloadData,
    ).amountInOffset(payloadData.length);

    // NEED TO UNWRAP SOL SINCE WE SKIP THIS STEP IN REMOVE LIQUIDITY FOR ACCURATE SOL BALANCE CHECK
    if (inputMint.equals(NATIVE_MINT) || outputMint.equals(NATIVE_MINT)) {
      const unwrapInstructions = unwrapSOLInstruction(user, user);

      if (unwrapInstructions) {
        postInstructions.push(unwrapInstructions);
      }
    }

    const [{ instructions }, addressLookupTableAccounts] = await Promise.all([
      this.zapOut({
        userTokenInAccount: inputTokenAccount,
        zapOutParams: {
          percentage: percentageToZapOut,
          offsetAmountIn,
          preUserTokenBalance: new BN(preUserTokenBalance),
          maxSwapAmount,
          payloadData,
        },
        remainingAccounts,
        ammProgram: JUP_V6_PROGRAM_ID,
        preInstructions: dedupeCreateAtaInstructions(preInstructions),
        postInstructions,
      }),
      getJupiterAddressLookupTableAccounts(
        this.connection,
        jupiterSwapResponse,
      ),
    ]);

    return { instructions, addressLookupTableAccounts };
  }

  /**
   * Performs a token swap using Damms V2 protocol as part of a zap out operation.
   * Swaps tokens from the input token ledger to the user's output token account.
   *
   * @param params - Damms V2 swap parameters
   * @param params.user - Public key of the user performing the swap
   * @param params.poolAddress - Address of the pool to swap through
   * @param params.inputMint - Token mint being swapped from
   * @param params.inputTokenProgram - Token program for the input token (defaults to SPL Token)
   * @param params.amountIn - Amount of input token to swap
   * @param params.minimumSwapAmountOut - Minimum amount of output token to receive
   * @param params.maxSwapAmount - Maximum amount of input token to swap
   * @param params.percentageToZapOut - Percentage of input token to zap out
   * @returns The ordered instructions, with no lookup tables
   */
  async zapOutThroughDammV2(
    params: ZapOutThroughDammV2Params,
  ): Promise<ZapInstructionsResponse> {
    const {
      user,
      poolAddress,
      inputMint,
      outputMint,
      inputTokenProgram,
      outputTokenProgram,
      amountIn,
      minimumSwapAmountOut,
      maxSwapAmount,
      percentageToZapOut,
    } = params;

    const poolState = await getDammV2Pool(this.connection, poolAddress);

    const preInstructions: TransactionInstruction[] = [];
    const postInstructions: TransactionInstruction[] = [];

    const {
      tokenAccounts: [inputTokenAccount, outputTokenAccount],
      instructions: createAtaInstructions,
    } = getCreateAtaInstructions(user, [
      { mint: inputMint, tokenProgram: inputTokenProgram },
      { mint: outputMint, tokenProgram: outputTokenProgram },
    ]);
    preInstructions.push(...createAtaInstructions);

    // DO NOT NEED WRAP AS THIS WILL BE HANDLED BY REMOVE LIQUIDITY'S SKIPUNWRAPSOL BOOLEAN

    const preUserTokenBalance = await getTokenAccountBalance(
      this.connection,
      inputTokenAccount,
      { mint: inputMint, owner: user, tokenProgram: inputTokenProgram },
    );

    const remainingAccounts = await getDammV2RemainingAccounts(
      poolAddress,
      user,
      inputTokenAccount,
      outputTokenAccount,
      getTokenProgram(poolState.tokenAFlag),
      getTokenProgram(poolState.tokenBFlag),
      poolState,
    );

    const payloadData = createDammV2SwapPayload(amountIn, minimumSwapAmountOut);

    const offsetAmountIn = AMOUNT_IN_DAMM_V2_OFFSET;

    // NEED TO UNWRAP SOL SINCE WE SKIP THIS STEP IN REMOVE LIQUIDITY FOR ACCURATE SOL BALANCE CHECK
    if (inputMint.equals(NATIVE_MINT) || outputMint.equals(NATIVE_MINT)) {
      const unwrapInstructions = unwrapSOLInstruction(user, user);

      if (unwrapInstructions) {
        postInstructions.push(unwrapInstructions);
      }
    }

    return await this.zapOut({
      userTokenInAccount: inputTokenAccount,
      zapOutParams: {
        percentage: percentageToZapOut,
        offsetAmountIn,
        preUserTokenBalance: new BN(preUserTokenBalance),
        maxSwapAmount,
        payloadData,
      },
      remainingAccounts,
      ammProgram: DAMM_V2_PROGRAM_ID,
      preInstructions,
      postInstructions,
    });
  }

  /**
   * Performs a token swap using Dlmm protocol as part of a zap out operation.
   * Swaps tokens from the input token ledger to the user's output token account.
   *
   * @param params - Dlmm swap parameters
   * @param params.user - Public key of the user performing the swap
   * @param params.lbPairAddress - Address of the lbPair to swap through
   * @param params.inputMint - Token mint being swapped from
   * @param params.inputTokenProgram - Token program for the input token (defaults to SPL Token)
   * @param params.amountIn - Amount of input token to swap
   * @param params.minimumSwapAmountOut - Minimum amount of output token to receive
   * @param params.maxSwapAmount - Maximum amount of input token to swap
   * @param params.percentageToZapOut - Percentage of input token to zap out
   * @returns The ordered instructions, with no lookup tables
   */
  async zapOutThroughDlmm(
    params: ZapOutThroughDlmmParams,
  ): Promise<ZapInstructionsResponse> {
    const {
      user,
      lbPairAddress,
      inputMint,
      outputMint,
      inputTokenProgram,
      outputTokenProgram,
      amountIn,
      minimumSwapAmountOut,
      maxSwapAmount,
      percentageToZapOut,
    } = params;

    const lbPairState = await getLbPairState(this.connection, lbPairAddress);

    const preInstructions: TransactionInstruction[] = [];
    const postInstructions: TransactionInstruction[] = [];

    const {
      tokenAccounts: [inputTokenAccount, outputTokenAccount],
      instructions: createAtaInstructions,
    } = getCreateAtaInstructions(user, [
      { mint: inputMint, tokenProgram: inputTokenProgram },
      { mint: outputMint, tokenProgram: outputTokenProgram },
    ]);
    preInstructions.push(...createAtaInstructions);

    // DO NOT NEED WRAP AS THIS WILL BE HANDLED BY REMOVE LIQUIDITY'S SKIPUNWRAPSOL BOOLEAN

    const preUserTokenBalance = await getTokenAccountBalance(
      this.connection,
      inputTokenAccount,
      { mint: inputMint, owner: user, tokenProgram: inputTokenProgram },
    );

    const swapForY = inputMint.equals(lbPairState.tokenXMint);
    const { remainingAccounts, remainingAccountsInfo } =
      await getDlmmRemainingAccounts(
        this.connection,
        lbPairAddress,
        user,
        inputTokenAccount,
        outputTokenAccount,
        getTokenProgram(lbPairState.tokenMintXProgramFlag),
        getTokenProgram(lbPairState.tokenMintYProgramFlag),
        lbPairState,
        swapForY,
      );

    const payloadData = createDlmmSwapPayload(
      amountIn,
      minimumSwapAmountOut,
      remainingAccountsInfo,
    );

    // NEED TO UNWRAP SOL SINCE WE SKIP THIS STEP IN REMOVE LIQUIDITY FOR ACCURATE SOL BALANCE CHECK
    if (inputMint.equals(NATIVE_MINT) || outputMint.equals(NATIVE_MINT)) {
      const unwrapInstructions = unwrapSOLInstruction(user, user);

      if (unwrapInstructions) {
        postInstructions.push(unwrapInstructions);
      }
    }

    return await this.zapOut({
      userTokenInAccount: inputTokenAccount,
      zapOutParams: {
        percentage: percentageToZapOut,
        offsetAmountIn: AMOUNT_IN_DLMM_OFFSET,
        preUserTokenBalance: new BN(preUserTokenBalance),
        maxSwapAmount,
        payloadData,
      },
      remainingAccounts,
      ammProgram: DLMM_PROGRAM_ID,
      preInstructions,
      postInstructions,
    });
  }

  /**
   * Performs a token swap through a DLMM Pro pool as part of a zap out operation.
   * Swaps what the instructions before it add to the user's input token account.
   *
   * @param params - Dlmm Pro swap parameters
   * @param params.user - Public key of the user performing the swap
   * @param params.poolAddress - Address of the pool to swap through
   * @param params.inputMint - Token mint being swapped from
   * @param params.outputMint - Token mint being swapped to
   * @param params.inputTokenProgram - Token program for the input token
   * @param params.outputTokenProgram - Token program for the output token
   * @param params.amountIn - Amount of input token to swap. The zap program replaces it with the amount it swaps
   * @param params.minimumSwapAmountOut - Minimum amount of output token to receive
   * @param params.maxSwapAmount - Maximum amount of input token to swap
   * @param params.percentageToZapOut - Percentage of input token to zap out
   * @returns The ordered instructions, with no lookup tables
   * @throws if the input and output mints are not the two tokens of the pool
   */
  async zapOutThroughDlmmPro(
    params: ZapOutThroughDlmmProParams,
  ): Promise<ZapInstructionsResponse> {
    const {
      user,
      poolAddress,
      inputMint,
      outputMint,
      inputTokenProgram,
      outputTokenProgram,
      amountIn,
      minimumSwapAmountOut,
      maxSwapAmount,
      percentageToZapOut,
    } = params;

    const client = new DlmmProClient(this.connection);
    const poolState = await client.state.fetchPool(poolAddress);
    const { tokenXMint, tokenYMint } = poolState;
    const swapForY = inputMint.equals(tokenXMint);

    invariant(
      inputMint.equals(swapForY ? tokenXMint : tokenYMint) &&
        outputMint.equals(swapForY ? tokenYMint : tokenXMint),
      "Input and output mints must be tokenX and tokenY of the pool",
    );

    const preInstructions: TransactionInstruction[] = [];
    const postInstructions: TransactionInstruction[] = [];

    const {
      tokenAccounts: [inputTokenAccount, outputTokenAccount],
      instructions: createAtaInstructions,
    } = getCreateAtaInstructions(user, [
      { mint: inputMint, tokenProgram: inputTokenProgram },
      { mint: outputMint, tokenProgram: outputTokenProgram },
    ]);
    preInstructions.push(...createAtaInstructions);

    // SOL is not wrapped here: the zap out swaps what the earlier instructions add to the input
    // token account, so a SOL withdrawal must stay wrapped in it
    const preUserTokenBalance = await getTokenAccountBalance(
      this.connection,
      inputTokenAccount,
      { mint: inputMint, owner: user, tokenProgram: inputTokenProgram },
    );

    const swapInstruction = await getDlmmProSwapInstruction(client, {
      pool: poolAddress,
      tokenXMint,
      tokenYMint,
      userTokenIn: inputTokenAccount,
      userTokenOut: outputTokenAccount,
      user,
      swapForY,
      tickArrays: await getDlmmProTickArraysForSwap(
        client,
        poolAddress,
        poolState,
        swapForY,
      ),
      parameters: {
        inputAmount: amountIn,
        minimumOutputAmount: minimumSwapAmountOut,
      },
    });

    if (inputMint.equals(NATIVE_MINT) || outputMint.equals(NATIVE_MINT)) {
      const unwrapInstructions = unwrapSOLInstruction(user, user);

      if (unwrapInstructions) {
        postInstructions.push(unwrapInstructions);
      }
    }

    return await this.zapOut({
      userTokenInAccount: inputTokenAccount,
      zapOutParams: {
        percentage: percentageToZapOut,
        offsetAmountIn: AMOUNT_IN_DLMM_PRO_OFFSET,
        preUserTokenBalance: new BN(preUserTokenBalance),
        maxSwapAmount,
        payloadData: swapInstruction.data,
      },
      remainingAccounts: swapInstruction.keys,
      ammProgram: DLMM_PRO_PROGRAM_ID,
      preInstructions,
      postInstructions,
    });
  }

  //#region DLMM Pro Crossed Limit Order
  /**
   * Build the instructions of a crossed limit order on a DLMM Pro pool
   *
   * The order first swaps `amount` through the pool up to the price of `tickId`, then places what
   * the swap left as a limit order at `tickId`. When the price has already reached `tickId` (an ask
   * above the pool tick, a bid at or below it), nothing is swapped and the whole `amount` is
   * placed. When the swap takes the whole `amount`, no order is placed.
   *
   * Instructions are ordered: setup (token accounts, wrap SOL), the crossed limit order, unwrap SOL.
   * No compute budget instructions are included. The compute units of the crossed limit order
   * grow with the ticks its swap crosses.
   *
   * @param params.user - The owner of the tokens and of the limit order, who also pays the rent
   * @param params.pool - The DLMM Pro pool's public key
   * @param params.nftMint - The NFT mint of the limit order. It must sign the transaction, also when no order is placed
   * @param params.isAskSide - An ask sells token X at `tickId` or higher, a bid buys token X with token Y at `tickId` or lower
   * @param params.amount - The input amount, token X for an ask and token Y for a bid, including the Token 2022 transfer fee
   * @param params.tickId - The tick of the order and the price limit of the swap. It must be a multiple of the pool tick spacing
   * @param params.feeLimit - Optional fee bounds of the swap. No bound when omitted
   * @param params.allowPartialFill - When the swap stops short of `tickId`, no order can be placed. `true` keeps what the swap filled and leaves the rest of `amount` with the user. `false`, the default, fails instead
   * @param params.maxTickArrays - Optional, the most tick arrays the swap is given. A swap that needs more to reach `tickId` stops short of it. Defaults to 3
   * @returns The ordered instructions, with no lookup tables
   */
  async openDlmmProCrossedLimitOrder(
    params: OpenDlmmProCrossedLimitOrderParams,
  ): Promise<ZapInstructionsResponse> {
    const {
      user,
      pool,
      nftMint,
      isAskSide,
      amount,
      tickId,
      feeLimit = {
        maxTransferFeeInputMintBps: null,
        maxTransferFeeOutputMintBps: null,
        maxTradingFeeNumerator: null,
      },
      allowPartialFill = false,
      maxTickArrays,
    } = params;

    const client = new DlmmProClient(this.connection);
    const poolState = await client.state.fetchPool(pool);
    const { tokenXMint, tokenYMint } = poolState;
    const tokenXProgram = getDlmmProTokenProgram(poolState.tokenXFlag);
    const tokenYProgram = getDlmmProTokenProgram(poolState.tokenYFlag);

    const {
      tokenAccounts: [userTokenX, userTokenY],
      instructions: setupInstructions,
    } = getCreateAtaInstructions(user, [
      { mint: tokenXMint, tokenProgram: tokenXProgram },
      { mint: tokenYMint, tokenProgram: tokenYProgram },
    ]);
    if ((isAskSide ? tokenXMint : tokenYMint).equals(NATIVE_MINT)) {
      setupInstructions.push(
        ...wrapSOLInstruction(
          user,
          isAskSide ? userTokenX : userTokenY,
          BigInt(amount.toString()),
        ),
      );
    }

    const cleanUpInstructions: TransactionInstruction[] = [];
    if (tokenXMint.equals(NATIVE_MINT) || tokenYMint.equals(NATIVE_MINT)) {
      const unwrapInstruction = unwrapSOLInstruction(user, user);
      if (unwrapInstruction) {
        cleanUpInstructions.push(unwrapInstruction);
      }
    }

    // An ask swaps token X for token Y, down to `tickId`. A bid swaps token Y for token X, up to it.
    const [swapTickArrays, transferHook] = await Promise.all([
      getDlmmProTickArraysForSwap(client, pool, poolState, isAskSide, {
        tickIdLimit: tickId,
        maxTickArrays,
      }),
      getDlmmProSwapTransferHookAccounts(this.connection, {
        pool,
        user,
        tokenXMint,
        tokenYMint,
        userTokenX,
        userTokenY,
        swapForY: isAskSide,
      }),
    ]);
    // The program takes the last account as the tick array of the order and keeps it out of the
    // swap, because DLMM Pro creates it when it does not exist yet.
    const tickArrays = [
      ...swapTickArrays,
      deriveDlmmProTickArray(
        pool,
        dlmmProTickIndexFromId(tickId, poolState.tickSpacing),
      ),
    ].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true }));

    const crossedLimitOrderInstruction = await this.zapProgram.methods
      .dlmmProCrossedLimitOrder(
        { isAskSide, amount, tickId, feeLimit, allowPartialFill },
        transferHook.remainingAccountsInfo,
      )
      .accountsPartial({
        pool,
        poolAuthority: deriveDlmmProPoolAuthority(),
        nftMint,
        nftAccount: findDlmmProNftAccount(nftMint, user),
        limitOrder: deriveDlmmProLimitOrder(nftMint),
        tickArrayBitmapExtension:
          poolState.isBitmapExtensionInitialized === 1
            ? deriveTickArrayBitmapExtension(pool)
            : null,
        userTokenX,
        userTokenY,
        reserveX: deriveDlmmProReserve(tokenXMint, pool),
        reserveY: deriveDlmmProReserve(tokenYMint, pool),
        tokenXMint,
        tokenYMint,
        oracle: deriveDlmmProOracle(pool),
        dlmmProProgram: DLMM_PRO_PROGRAM_ID,
        owner: user,
        rentPayer: user,
        tokenXProgram,
        tokenYProgram,
        nftTokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        memoProgram: MEMO_PROGRAM_ID,
        dlmmProEventAuthority: deriveDlmmProEventAuthority(),
      })
      .remainingAccounts([...transferHook.remainingAccounts, ...tickArrays])
      .instruction();

    return {
      instructions: [
        ...setupInstructions,
        crossedLimitOrderInstruction,
        ...cleanUpInstructions,
      ],
      addressLookupTableAccounts: [],
    };
  }
  //#endregion DLMM Pro Crossed Limit Order
}
