import {
  AccountRole,
  type AccountMeta,
  type Address,
  type AddressesByLookupTableAddress,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import {
  DlmmDirectSwapQuoteRoute,
  DlmmProDirectSwapQuoteRoute,
  DlmmSingleSided,
  DlmmSwapType,
  SwapExternalType,
  ZapInDammV2PoolSwapRoute,
  type GetZapInDammV2DirectPoolParams,
  type GetZapInDammV2IndirectPoolParams,
  type GetZapInDlmmDirectParams,
  type GetZapInDlmmIndirectParams,
  type GetZapInDlmmProDirectParams,
  type GetZapInDlmmProIndirectParams,
  type JupiterApiVersion,
  type OpenDlmmProCrossedLimitOrderParams,
  type RebalanceDlmmPositionParams,
  type RebalanceDlmmPositionResponse,
  type ZapConfig,
  type ZapInDammV2DirectPoolParam,
  type ZapInDammV2IndirectPoolParam,
  type ZapInDlmmDirectPoolParam,
  type ZapInDlmmIndirectPoolParam,
  type ZapInDlmmProDirectPoolParam,
  type ZapInDlmmProIndirectPoolParam,
  type ZapInstructionsResponse,
  type ZapOutParams,
  type ZapOutThroughDammV2Params,
  type ZapOutThroughDlmmParams,
  type ZapOutThroughDlmmProParams,
  type ZapOutThroughJupiterParams,
  type ZapRpc,
} from "./types";
import {
  getCloseLedgerAccountInstruction,
  getDlmmProCrossedLimitOrderInstruction,
  getInitializeLedgerAccountInstruction,
  getSetLedgerBalanceInstruction,
  getUpdateLedgerBalanceAfterSwapInstruction,
  getZapInDamm2Instruction,
  getZapInDlmmForInitializedPositionInstruction,
  getZapInDlmmForUninitializedPositionInstruction,
  getZapInDlmmProInstruction,
  getZapOutInstruction,
  ZAP_PROGRAM_ADDRESS,
  type DlmmProZapInParameters,
} from "./generated";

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
  isSingleSidedA,
  isSingleSidedB,
} from "./helpers";
import {
  assertJupiterSwapPaysUser,
  getJupiterCreateAtaInstructions,
  getJupiterInstructionLayout,
  getJupiterAddressesByLookupTableAddress,
  toInstruction,
} from "./helpers/jupiter";
import {
  getCreateAtaInstructions,
  dedupeCreateAtaInstructions,
} from "./helpers/token";
import {
  getDlmmActiveIdAfterSwap,
  getDlmmZapInBinArrays,
} from "./helpers/dlmm";
import { getDlmmProBitmapExtension } from "./helpers/dlmmPro";
import { isAccountOwnedBy, withRemainingAccounts } from "./helpers/common";
import {
  AMOUNT_IN_DAMM_V2_OFFSET,
  AMOUNT_IN_DLMM_OFFSET,
  AMOUNT_IN_DLMM_PRO_OFFSET,
  DAMM_V2_PROGRAM_ADDRESS,
  DEFAULT_JUPITER_API_URL,
  DEFAULT_JUPITER_API_VERSION,
  DLMM_PRO_PROGRAM_ADDRESS,
  DLMM_PROGRAM_ADDRESS,
  JUP_V6_PROGRAM_ADDRESS,
  MEMO_PROGRAM_ADDRESS,
  MIN_DEPOSIT_UNITS,
} from "./constants";
import {
  type CollectFeeMode,
  derivePositionAddress,
  derivePositionNftAccount,
  getAmountAFromLiquidityDelta,
  getAmountBFromLiquidityDelta,
  getAmountWithSlippage,
  getTokenDecimals,
  getTokenProgram,
  Rounding,
  SwapMode,
} from "@meteora-ag/cp-amm-sdk";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import DLMM, {
  getTokenProgramId,
  NATIVE_MINT,
  getAndCapMaxActiveBinSlippage,
  BASIS_POINT_MAX,
  MAX_ACTIVE_BIN_SLIPPAGE,
  type StrategyType,
  buildLiquidityStrategyParameters,
  getLiquidityStrategyParameterBuilder,
} from "@meteora-ag/dlmm";
import {
  DlmmProClient,
  type NullableOptions,
  type Pool as DlmmProPool,
  deriveLimitOrder as deriveDlmmProLimitOrder,
  deriveOracle as deriveDlmmProOracle,
  derivePoolAuthority as deriveDlmmProPoolAuthority,
  derivePosition as deriveDlmmProPosition,
  deriveReserve as deriveDlmmProReserve,
  deriveTickArray as deriveDlmmProTickArray,
  findNftAccount as findDlmmProNftAccount,
  getTokenProgram as getDlmmProTokenProgram,
  tickIndexFromId as dlmmProTickIndexFromId,
} from "@meteora-ag/dlmm-pro-sdk";
import Decimal from "decimal.js";
import {
  calculateDirectPoolSwapAmount,
  calculateIndirectPoolSwapAmount,
  getExtendMaxAmountTransfer,
  getMinSwapAmount,
  limitSwapAmount,
} from "./helpers/zapin";

export class Zap {
  private rpc: ZapRpc;
  private jupiterApiUrl: string;
  private jupiterApiKey: string;
  private jupiterApiVersion: JupiterApiVersion;
  /**
   * @param rpc - The Solana RPC client
   * @param config - Optional configuration for Jupiter API URL (default: https://api.jup.ag), API key (default: empty string) and API version (default: JupiterApiVersion.V2)
   */
  constructor(rpc: ZapRpc, config?: ZapConfig) {
    this.rpc = rpc;
    this.jupiterApiUrl = config?.jupiterApiUrl || DEFAULT_JUPITER_API_URL;
    this.jupiterApiKey = config?.jupiterApiKey || "";
    this.jupiterApiVersion =
      config?.jupiterApiVersion ?? DEFAULT_JUPITER_API_VERSION;
  }

  /////// PRIVATE FUNDTIONS //////
  private async initializeLedgerAccount(
    owner: TransactionSigner,
    payer: TransactionSigner,
  ): Promise<Instruction> {
    return getInitializeLedgerAccountInstruction({
      ledger: await deriveLedgerAccount(owner.address),
      owner,
      payer,
    });
  }

  private async closeLedgerAccount(
    owner: TransactionSigner,
    rentReceiver: TransactionSigner,
  ): Promise<Instruction> {
    return getCloseLedgerAccountInstruction({
      ledger: await deriveLedgerAccount(owner.address),
      owner,
      rentReceiver,
    });
  }

  private async setLedgerBalance(
    owner: TransactionSigner,
    amount: bigint,
    isTokenA: boolean,
  ): Promise<Instruction> {
    return getSetLedgerBalanceInstruction({
      ledger: await deriveLedgerAccount(owner.address),
      owner,
      amount,
      isTokenA,
    });
  }

  private async updateLedgerBalanceAfterSwap(
    owner: TransactionSigner,
    tokenAccount: Address,
    preSourceTokenBalance: bigint,
    maxTransferAmount: bigint,
    isTokenA: boolean,
  ): Promise<Instruction> {
    return getUpdateLedgerBalanceAfterSwapInstruction({
      ledger: await deriveLedgerAccount(owner.address),
      tokenAccount,
      owner,
      preSourceTokenBalance,
      maxTransferAmount,
      isTokenA,
    });
  }

  /**
   * The token account of `owner` with the position NFT. That is the associated token account when the
   * NFT was transferred to `owner`, and otherwise the account DAMM v2 creates with the position.
   */
  private async getPositionNftAccount(
    positionNftMint: Address,
    owner: Address,
  ): Promise<Address> {
    const ata = {
      mint: positionNftMint,
      owner,
      tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
    };
    const [ataAddress] = await findAssociatedTokenPda(ata);
    return (await getTokenAccountBalance(this.rpc, ataAddress, ata)) > 0n
      ? ataAddress
      : derivePositionNftAccount(positionNftMint);
  }

  private async zapInDammV2(params: {
    user: TransactionSigner;
    pool: Address;
    position: Address;
    positionNftAccount: Address;
    preSqrtPrice: bigint;
    maxSqrtPriceChangeBps: number;
    maxSqrtPricePostSwapChangeBps: number;
    minLiquidity: bigint | null;
    tokenAMint: Address;
    tokenBMint: Address;
    tokenAVault: Address;
    tokenBVault: Address;
    tokenAProgram: Address;
    tokenBProgram: Address;
    tokenAAccount: Address;
    tokenBAccount: Address;
  }): Promise<Instruction> {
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

    return getZapInDamm2Instruction({
      ledger: await deriveLedgerAccount(user.address),
      pool,
      poolAuthority: await deriveDammV2PoolAuthority(),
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
      dammProgram: DAMM_V2_PROGRAM_ADDRESS,
      dammEventAuthority: await deriveDammV2EventAuthority(),
      preSqrtPrice,
      maxSqrtPriceChangeBps,
      maxSqrtPricePostSwapChangeBps,
      minLiquidity,
    });
  }

  private async resetOrInitializeLedgerAccount(
    user: TransactionSigner,
  ): Promise<Instruction[]> {
    const ledgerAccount = await deriveLedgerAccount(user.address);
    if (await isAccountOwnedBy(this.rpc, ledgerAccount, ZAP_PROGRAM_ADDRESS)) {
      const closeLedger = await this.closeLedgerAccount(user, user);
      const reInitializeLedger = await this.initializeLedgerAccount(user, user);
      return [closeLedger, reInitializeLedger];
    }

    return [await this.initializeLedgerAccount(user, user)];
  }

  private async zapInDlmmForInitializedPosition(params: {
    user: TransactionSigner;
    lbPair: Address;
    position: Address;
    activeId: number;
    minDeltaId: number;
    maxDeltaId: number;
    maxActiveBinSlippage: number;
    favorXInActiveId: boolean;
    binArrayBitmapExtension: Address | null;
    binArrays: AccountMeta[];
    strategy: StrategyType;
  }): Promise<Instruction> {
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
    } = params;

    const dlmm = await DLMM.create(this.rpc, lbPair);
    const lbPairState = dlmm.lbPair;

    const { tokenXMint, tokenYMint, reserveX, reserveY } = lbPairState;

    const { tokenXProgram, tokenYProgram } = getTokenProgramId(lbPairState);

    // we don't need to handle init ata account if not exist here
    // because it already initialized in swap tx
    const [userTokenX] = await findAssociatedTokenPda({
      mint: tokenXMint,
      owner: user.address,
      tokenProgram: tokenXProgram,
    });
    const [userTokenY] = await findAssociatedTokenPda({
      mint: tokenYMint,
      owner: user.address,
      tokenProgram: tokenYProgram,
    });

    const { slices, accounts: transferHookAccounts } =
      await dlmm.getTransferHookAccounts(user.address, "toPool", "toPool");

    const instruction = getZapInDlmmForInitializedPositionInstruction({
      ledger: await deriveLedgerAccount(user.address),
      lbPair,
      position,
      binArrayBitmapExtension: binArrayBitmapExtension ?? undefined,
      userTokenX,
      userTokenY,
      reserveX,
      reserveY,
      tokenXMint,
      tokenYMint,
      tokenXProgram,
      tokenYProgram,
      dlmmProgram: DLMM_PROGRAM_ADDRESS,
      owner: user,
      rentPayer: user,
      memoProgram: MEMO_PROGRAM_ADDRESS,
      dlmmEventAuthority: await deriveDlmmEventAuthority(),
      activeId,
      minDeltaId,
      maxDeltaId,
      maxActiveBinSlippage,
      favorXInActiveId,
      strategy: toProgramStrategyType(strategy),
      remainingAccountsInfo: { slices },
    });
    return withRemainingAccounts(instruction, [
      ...transferHookAccounts,
      ...binArrays,
    ]);
  }

  private async zapInDlmmForUninitializedPosition(params: {
    user: TransactionSigner;
    lbPair: Address;
    position: TransactionSigner;
    activeId: number;
    minDeltaId: number;
    maxDeltaId: number;
    maxActiveBinSlippage: number;
    favorXInActiveId: boolean;
    binArrayBitmapExtension: Address | null;
    binArrays: AccountMeta[];
    strategy: StrategyType;
  }): Promise<Instruction> {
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
    } = params;

    const dlmm = await DLMM.create(this.rpc, lbPair);
    const lbPairState = dlmm.lbPair;

    const { tokenXMint, tokenYMint, reserveX, reserveY } = lbPairState;

    const { tokenXProgram, tokenYProgram } = getTokenProgramId(lbPairState);

    // we don't need to handle init ata account if not exist here
    // because it already initialized in swap tx
    const [userTokenX] = await findAssociatedTokenPda({
      mint: tokenXMint,
      owner: user.address,
      tokenProgram: tokenXProgram,
    });
    const [userTokenY] = await findAssociatedTokenPda({
      mint: tokenYMint,
      owner: user.address,
      tokenProgram: tokenYProgram,
    });

    const { slices, accounts: transferHookAccounts } =
      await dlmm.getTransferHookAccounts(user.address, "toPool", "toPool");

    const instruction = getZapInDlmmForUninitializedPositionInstruction({
      ledger: await deriveLedgerAccount(user.address),
      lbPair,
      position,
      binArrayBitmapExtension: binArrayBitmapExtension ?? undefined,
      userTokenX,
      userTokenY,
      reserveX,
      reserveY,
      tokenXMint,
      tokenYMint,
      tokenXProgram,
      tokenYProgram,
      dlmmProgram: DLMM_PROGRAM_ADDRESS,
      owner: user,
      rentPayer: user,
      memoProgram: MEMO_PROGRAM_ADDRESS,
      dlmmEventAuthority: await deriveDlmmEventAuthority(),
      minDeltaId,
      maxDeltaId,
      activeId,
      maxActiveBinSlippage,
      favorXInActiveId,
      strategy: toProgramStrategyType(strategy),
      remainingAccountsInfo: { slices },
    });
    return withRemainingAccounts(instruction, [
      ...transferHookAccounts,
      ...binArrays,
    ]);
  }

  private async zapInDlmmPro(params: {
    user: TransactionSigner;
    pool: Address;
    nftMint: TransactionSigner;
    tokenXMint: Address;
    tokenYMint: Address;
    tokenXProgram: Address;
    tokenYProgram: Address;
    userTokenX: Address;
    userTokenY: Address;
    tickArrayBitmapExtension: Address | null;
    tickArrays: AccountMeta[];
    parameters: NullableOptions<DlmmProZapInParameters>;
  }): Promise<Instruction> {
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
      await getDlmmProDepositTransferHookAccounts(this.rpc, {
        pool,
        user: user.address,
        tokenXMint,
        tokenYMint,
        userTokenX,
        userTokenY,
      });

    const instruction = getZapInDlmmProInstruction({
      ledger: await deriveLedgerAccount(user.address),
      pool,
      poolAuthority: await deriveDlmmProPoolAuthority(),
      nftMint,
      nftAccount: await findDlmmProNftAccount(nftMint.address, user.address),
      position: await deriveDlmmProPosition(nftMint.address),
      tickArrayBitmapExtension: tickArrayBitmapExtension ?? undefined,
      userTokenX,
      userTokenY,
      reserveX: await deriveDlmmProReserve(tokenXMint, pool),
      reserveY: await deriveDlmmProReserve(tokenYMint, pool),
      tokenXMint,
      tokenYMint,
      dlmmProProgram: DLMM_PRO_PROGRAM_ADDRESS,
      owner: user,
      rentPayer: user,
      tokenXProgram,
      tokenYProgram,
      nftTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
      dlmmProEventAuthority: await deriveDlmmProEventAuthority(),
      parameters,
      remainingAccountsInfo,
    });
    return withRemainingAccounts(instruction, [
      ...remainingAccounts,
      ...tickArrays,
    ]);
  }

  private async getZapInDlmmProCommonParams(
    params: GetZapInDlmmProDirectParams | GetZapInDlmmProIndirectParams,
    poolState: DlmmProPool,
    currentTickId: number,
  ) {
    const { user, pool, inputTokenMint, amountIn, ranges, maxTickSlippage } =
      params;
    const { tokenXMint, tokenYMint } = poolState;

    const preInstructions: Instruction[] = [];
    if (inputTokenMint === NATIVE_MINT) {
      const {
        tokenAccounts: [userWrapSolAcc],
        instructions: initializeWrapSolIxs,
      } = await getCreateAtaInstructions(user, [
        { mint: NATIVE_MINT, tokenProgram: TOKEN_PROGRAM_ADDRESS },
      ]);
      preInstructions.push(
        ...initializeWrapSolIxs,
        ...wrapSOLInstruction(user, userWrapSolAcc, amountIn),
      );
    }

    const tickIds = ranges.flatMap((range) => [
      range.tickLowerId,
      range.tickUpperId,
    ]);
    if (params.leftover) {
      const { rangeX, rangeY } = params.leftover;
      tickIds.push(rangeX.outerTickId, rangeY.outerTickId);
    }
    const { tickArrayBitmapExtension, initInstructions } =
      await getDlmmProBitmapExtension(
        new DlmmProClient(this.rpc),
        user,
        pool,
        poolState,
        tickIds,
      );
    preInstructions.push(...initInstructions);

    const cleanUpInstructions: Instruction[] = [];
    if (
      inputTokenMint === NATIVE_MINT ||
      tokenXMint === NATIVE_MINT ||
      tokenYMint === NATIVE_MINT
    ) {
      cleanUpInstructions.push(await unwrapSOLInstruction(user));
    }

    const zapInParameters: NullableOptions<DlmmProZapInParameters> = {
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
      tickArrays: await getDlmmProZapInTickArrays(
        pool,
        poolState.tickSpacing,
        zapInParameters,
      ),
      tickArrayBitmapExtension,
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
    const poolState = await getDammV2Pool(this.rpc, pool);
    const {
      tokenAMint,
      tokenBMint,
      tokenAVault,
      tokenBVault,
      tokenAFlag,
      tokenBFlag,
    } = poolState;

    if (inputTokenMint !== tokenAMint && inputTokenMint !== tokenBMint) {
      throw new Error("Invalid input token mint");
    }

    const position = await derivePositionAddress(positionNftMint);
    const positionNftAccount = await this.getPositionNftAccount(
      positionNftMint,
      user.address,
    );

    const tokenAProgram = getTokenProgram(tokenAFlag);
    const tokenBProgram = getTokenProgram(tokenBFlag);

    const preInstructions: Instruction[] = [];
    if (inputTokenMint === NATIVE_MINT) {
      const { ataPubkey: userWrapSolAcc, ix: initializeUserWrapSOLAta } =
        await getOrCreateATAInstruction(
          NATIVE_MINT,
          user.address,
          user,
          TOKEN_PROGRAM_ADDRESS,
        );
      preInstructions.push(initializeUserWrapSOLAta);

      const wrapSOL = wrapSOLInstruction(user, userWrapSolAcc, amountIn);

      preInstructions.push(...wrapSOL);
    }

    const tokenADecimal = await getTokenDecimals(this.rpc, tokenAMint);

    const tokenBDecimal = await getTokenDecimals(this.rpc, tokenBMint);

    const inputTokenDecimal =
      inputTokenMint === tokenAMint ? tokenADecimal : tokenBDecimal;

    const collectFeeMode = poolState.collectFeeMode as CollectFeeMode;
    // Only the ratio of the two balances counts, which does not depend on the liquidity
    const liquidity = poolState.liquidity || 1n << 128n;

    const poolBalanceTokenA = getAmountAFromLiquidityDelta(
      poolState.sqrtPrice,
      poolState.sqrtMaxPrice,
      liquidity,
      Rounding.Down,
      collectFeeMode,
      poolState.tokenAAmount,
      poolState.liquidity,
    );
    const poolBalanceTokenB = getAmountBFromLiquidityDelta(
      poolState.sqrtMinPrice,
      poolState.sqrtPrice,
      liquidity,
      Rounding.Down,
      collectFeeMode,
      poolState.tokenBAmount,
      poolState.liquidity,
    );

    const isInputTokenA = tokenAMint === inputTokenMint;
    const outputTokenMint = isInputTokenA ? tokenBMint : tokenAMint;
    const singleSidedA = isSingleSidedA(poolState);
    const singleSidedB = isSingleSidedB(poolState);

    let amount;
    let swapInstructions: Instruction[] = [];
    let addressesByLookupTableAddress: AddressesByLookupTableAddress = {};
    let maxTransferAmount;
    let swapInAmount: bigint;
    let swapRoute: ZapInDammV2PoolSwapRoute;

    if ((singleSidedA && isInputTokenA) || (singleSidedB && !isInputTokenA)) {
      amount = amountIn;
      swapInAmount = 0n;
      maxTransferAmount = 0n;
      swapRoute = ZapInDammV2PoolSwapRoute.DammV2;
    } else if (
      (singleSidedA && !isInputTokenA) ||
      (singleSidedB && isInputTokenA)
    ) {
      if (
        jupiterQuote !== null &&
        (dammV2Quote === null ||
          BigInt(jupiterQuote.outAmount) >= dammV2Quote.swapOutAmount)
      ) {
        swapInAmount = amountIn;
        amount = 0n;

        const result = await buildJupiterSwapTransaction(
          this.rpc,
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
        addressesByLookupTableAddress = result.addressesByLookupTableAddress;
        maxTransferAmount = getExtendMaxAmountTransfer(
          result.quoteResponse.outAmount,
          maxTransferAmountExtendPercentage,
        );
        swapRoute = ZapInDammV2PoolSwapRoute.Jupiter;
      } else if (dammV2Quote !== null) {
        swapInAmount = amountIn;
        amount = amountIn;
        maxTransferAmount = 0n;
        swapRoute = ZapInDammV2PoolSwapRoute.DammV2;
      } else {
        throw new Error(
          "No Jupiter or DAMM v2 quote found for single-sided swap, unable to proceed",
        );
      }
    } else if (
      jupiterQuote !== null &&
      (dammV2Quote === null ||
        BigInt(jupiterQuote.outAmount) >= dammV2Quote.swapOutAmount)
    ) {
      const price = convertLamportsToUiAmount(
        new Decimal(jupiterQuote.outAmount),
        isInputTokenA ? tokenBDecimal : tokenADecimal,
      );

      swapInAmount = limitSwapAmount(
        calculateDirectPoolSwapAmount(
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
        ),
        amountIn,
        getMinSwapAmount(jupiterQuote),
        MIN_DEPOSIT_UNITS,
      );

      amount = amountIn - swapInAmount;

      const result = await buildJupiterSwapTransaction(
        this.rpc,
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
      addressesByLookupTableAddress = result.addressesByLookupTableAddress;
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
      maxTransferAmount = getExtendMaxAmountTransfer(
        quote.swapOutAmount.toString(),
        maxTransferAmountExtendPercentage,
      );
      swapRoute = ZapInDammV2PoolSwapRoute.DammV2;
    } else {
      throw new Error("No Jupiter or DAMM v2 quote found, unable to proceed");
    }

    const cleanUpInstructions: Instruction[] = [];
    if (tokenAMint === NATIVE_MINT || tokenBMint === NATIVE_MINT) {
      cleanUpInstructions.push(await unwrapSOLInstruction(user));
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
      addressesByLookupTableAddress,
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
    const poolState = await getDammV2Pool(this.rpc, pool);
    const {
      tokenAMint,
      tokenBMint,
      tokenAVault,
      tokenBVault,
      tokenAFlag,
      tokenBFlag,
    } = poolState;

    if (inputTokenMint === tokenAMint || inputTokenMint === tokenBMint) {
      throw new Error("Invalid input token mint");
    }

    const position = await derivePositionAddress(positionNftMint);
    const positionNftAccount = await this.getPositionNftAccount(
      positionNftMint,
      user.address,
    );

    const tokenAProgram = getTokenProgram(tokenAFlag);
    const tokenBProgram = getTokenProgram(tokenBFlag);

    const tokenADecimal = await getTokenDecimals(this.rpc, tokenAMint);

    const tokenBDecimal = await getTokenDecimals(this.rpc, tokenBMint);

    const inputTokenDecimal = await getTokenDecimals(this.rpc, inputTokenMint);

    const preInstructions: Instruction[] = [];

    if (inputTokenMint === NATIVE_MINT) {
      const { ataPubkey: userWrapSolAcc, ix: initializeWrapSOLAta } =
        await getOrCreateATAInstruction(
          inputTokenMint,
          user.address,
          user,
          TOKEN_PROGRAM_ADDRESS,
        );
      const wrapSOL = wrapSOLInstruction(user, userWrapSolAcc, amountIn);
      preInstructions.push(initializeWrapSOLAta);
      preInstructions.push(...wrapSOL);
    }

    const cleanUpInstructions: Instruction[] = [];
    if (
      inputTokenMint === NATIVE_MINT ||
      tokenAMint === NATIVE_MINT ||
      tokenBMint === NATIVE_MINT
    ) {
      cleanUpInstructions.push(await unwrapSOLInstruction(user));
    }

    const collectFeeMode = poolState.collectFeeMode as CollectFeeMode;
    // Only the ratio of the two balances counts, which does not depend on the liquidity
    const liquidity = poolState.liquidity || 1n << 128n;

    const poolBalanceTokenA = getAmountAFromLiquidityDelta(
      poolState.sqrtPrice,
      poolState.sqrtMaxPrice,
      liquidity,
      Rounding.Down,
      collectFeeMode,
      poolState.tokenAAmount,
      poolState.liquidity,
    );

    const poolBalanceTokenB = getAmountBFromLiquidityDelta(
      poolState.sqrtMinPrice,
      poolState.sqrtPrice,
      liquidity,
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
        this.rpc,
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
        amount: 0n,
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
        maxTransferAmountB: 0n,
        preSqrtPrice: poolState.sqrtPrice,
        preInstructions,
        swapInstructions: [result.instruction],
        addressesByLookupTableAddress: result.addressesByLookupTableAddress,
        cleanUpInstructions,
        swapInEstimate: {
          inAmountA: amountIn,
          inAmountB: 0n,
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
        this.rpc,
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
        amount: 0n,
        isDirectPool: false,
        tokenAMint,
        tokenBMint,
        tokenAVault,
        tokenBVault,
        tokenAProgram,
        tokenBProgram,
        maxTransferAmountA: 0n,
        maxTransferAmountB: getExtendMaxAmountTransfer(
          result.quoteResponse.outAmount,
          maxTransferAmountExtendPercentage,
        ),
        swapType: SwapExternalType.swapToB,
        preSqrtPrice: poolState.sqrtPrice,
        preInstructions,
        swapInstructions: [result.instruction],
        addressesByLookupTableAddress: result.addressesByLookupTableAddress,
        cleanUpInstructions,
        swapInEstimate: {
          inAmountA: 0n,
          inAmountB: amountIn,
          routeA: ZapInDammV2PoolSwapRoute.DammV2,
          routeB: ZapInDammV2PoolSwapRoute.Jupiter,
        },
      };
    }

    if (jupiterQuoteToA && jupiterQuoteToB === null) {
      const result = await buildJupiterSwapTransaction(
        this.rpc,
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
        amount: 0n,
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
        maxTransferAmountB: 0n,
        preSqrtPrice: poolState.sqrtPrice,
        preInstructions,
        swapInstructions: [result.instruction],
        addressesByLookupTableAddress: result.addressesByLookupTableAddress,
        cleanUpInstructions,
        swapInEstimate: {
          inAmountA: amountIn,
          inAmountB: 0n,
          routeA: ZapInDammV2PoolSwapRoute.Jupiter,
          routeB: ZapInDammV2PoolSwapRoute.DammV2,
        },
      };
    }

    if (jupiterQuoteToB && jupiterQuoteToA === null) {
      const result = await buildJupiterSwapTransaction(
        this.rpc,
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
        amount: 0n,
        isDirectPool: false,
        tokenAMint,
        tokenBMint,
        tokenAVault,
        tokenBVault,
        tokenAProgram,
        tokenBProgram,
        maxTransferAmountA: 0n,
        maxTransferAmountB: getExtendMaxAmountTransfer(
          result.quoteResponse.outAmount,
          maxTransferAmountExtendPercentage,
        ),
        swapType: SwapExternalType.swapToB,
        preSqrtPrice: poolState.sqrtPrice,
        preInstructions,
        swapInstructions: [result.instruction],
        addressesByLookupTableAddress: result.addressesByLookupTableAddress,
        cleanUpInstructions,
        swapInEstimate: {
          inAmountA: 0n,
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

      const swapAmountToA = limitSwapAmount(
        calculateIndirectPoolSwapAmount(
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
        ),
        amountIn,
        getMinSwapAmount(jupiterQuoteToA),
        getMinSwapAmount(jupiterQuoteToB),
      );

      const swapAmountToB = amountIn - swapAmountToA;

      const baseParams = {
        user,
        pool,
        position,
        positionNftAccount,
        maxSqrtPriceChangeBps,
        maxSqrtPricePostSwapChangeBps,
        minLiquidity,
        amount: 0n,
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
        this.rpc,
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
        this.rpc,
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
        addressesByLookupTableAddress: {
          ...swapToA.addressesByLookupTableAddress,
          ...swapToB.addressesByLookupTableAddress,
        },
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
   * @param params.addressesByLookupTableAddress - Lookup tables used by the swap instructions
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
      addressesByLookupTableAddress,
      cleanUpInstructions,
    } = params;

    const {
      tokenAccounts: [tokenAAccount, tokenBAccount],
      instructions: setupInstructions,
    } = await getCreateAtaInstructions(user, [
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
          this.rpc,
          tokenAccount,
          {
            mint: isTokenA ? tokenBMint : tokenAMint,
            owner: user.address,
            tokenProgram: isTokenA ? tokenBProgram : tokenAProgram,
          },
        );

        const updateLedgerBalanceAfterSwapIx =
          await this.updateLedgerBalanceAfterSwap(
            user,
            tokenAccount,
            preTokenBalance,
            (params as ZapInDammV2DirectPoolParam).maxTransferAmount,
            !isTokenA,
          );
        ledgerInstructions.push(updateLedgerBalanceAfterSwapIx);
      }
    } else {
      const preTokenABalance = await getTokenAccountBalance(
        this.rpc,
        tokenAAccount,
        { mint: tokenAMint, owner: user.address, tokenProgram: tokenAProgram },
      );

      const preTokenBBalance = await getTokenAccountBalance(
        this.rpc,
        tokenBAccount,
        { mint: tokenBMint, owner: user.address, tokenProgram: tokenBProgram },
      );

      const updateLedgerBalanceTokenAAfterSwapIx =
        await this.updateLedgerBalanceAfterSwap(
          user,
          tokenAAccount,
          preTokenABalance,
          (params as ZapInDammV2IndirectPoolParam).maxTransferAmountA,
          true, // is token A
        );

      const updateLedgerBalanceTokenBAfterSwapIx =
        await this.updateLedgerBalanceAfterSwap(
          user,
          tokenBAccount,
          preTokenBBalance,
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
      addressesByLookupTableAddress,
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
   * @param params.maxActiveBinSlippage - How many bins the active bin may move before the zap in. When the swap goes through the pool, this counts from the bin the swap ends in, so check the price impact of `directSwapEstimate.quote` separately
   * @param params.directSwapEstimate - The result from the direct swap estimate
   * @param params.singleSided - Optional `singleSided` from the `context` of the estimate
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

    // The zap wraps and unwraps SOL itself
    const dlmm = await DLMM.create(this.rpc, lbPair, {
      skipSolWrappingOperation: true,
    });
    const { tokenXMint, tokenYMint } = dlmm.lbPair;
    const activeId = getDlmmActiveIdAfterSwap(dlmm.lbPair, directSwapEstimate);

    if (inputTokenMint !== tokenXMint && inputTokenMint !== tokenYMint) {
      throw new Error("Input token must be tokenX or tokenY for direct route");
    }

    const { tokenXProgram, tokenYProgram } = getTokenProgramId(dlmm.lbPair);
    const isTokenX = inputTokenMint === tokenXMint;

    const preInstructions: Instruction[] = [];
    if (inputTokenMint === NATIVE_MINT) {
      const { ataPubkey: userWrapSolAcc, ix: initializeWrapSolIx } =
        await getOrCreateATAInstruction(
          NATIVE_MINT,
          user.address,
          user,
          TOKEN_PROGRAM_ADDRESS,
        );
      const wrapSOL = wrapSOLInstruction(user, userWrapSolAcc, amountIn);
      preInstructions.push(initializeWrapSolIx);
      preInstructions.push(...wrapSOL);
    }

    const swapInstructions: Instruction[] = [];
    let addressesByLookupTableAddress: AddressesByLookupTableAddress = {};
    let maxTransferAmount: bigint;

    if (
      directSwapEstimate.swapType !== DlmmSwapType.NoSwap &&
      directSwapEstimate.quote
    ) {
      const swapQuote = directSwapEstimate.quote;
      if (swapQuote.route === DlmmDirectSwapQuoteRoute.Jupiter) {
        const swap = await buildJupiterSwapTransaction(
          this.rpc,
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
        addressesByLookupTableAddress = swap.addressesByLookupTableAddress;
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
        swapInstructions.push(...swapTx.instructions);
      }
      maxTransferAmount = getExtendMaxAmountTransfer(
        directSwapEstimate.expectedOutput.toString(),
        maxTransferAmountExtendPercentage,
      );
    } else {
      maxTransferAmount = 0n;
    }

    const amount = isTokenX
      ? directSwapEstimate.postSwapX
      : directSwapEstimate.postSwapY;

    const cleanUpInstructions: Instruction[] = [];
    if (
      inputTokenMint === NATIVE_MINT ||
      tokenXMint === NATIVE_MINT ||
      tokenYMint === NATIVE_MINT
    ) {
      cleanUpInstructions.push(await unwrapSOLInstruction(user));
    }

    const { binArrays, binArrayBitmapExtension, initInstructions } =
      await getDlmmZapInBinArrays(this.rpc, {
        user,
        lbPair,
        activeId,
        minDeltaId,
        maxDeltaId,
        maxActiveBinSlippage,
      });
    preInstructions.push(...initInstructions);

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
      addressesByLookupTableAddress,
      cleanUpInstructions,
      binArrays,
      binArrayBitmapExtension,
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
   * @param params.maxActiveBinSlippage - How many bins the active bin may move before the zap in
   * @param params.singleSided - Optional `singleSided` from the `context` of the estimate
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

    const dlmm = await DLMM.create(this.rpc, lbPair);
    const { tokenXMint, tokenYMint, activeId } = dlmm.lbPair;

    if (inputTokenMint === tokenXMint || inputTokenMint === tokenYMint) {
      throw new Error(
        "Input token must not be tokenX or tokenY for indirect route",
      );
    }

    const { tokenXProgram, tokenYProgram } = getTokenProgramId(dlmm.lbPair);

    const preInstructions: Instruction[] = [];

    if (inputTokenMint === NATIVE_MINT) {
      const { ataPubkey: userWrapSolAcc, ix: initializeWrapSolIx } =
        await getOrCreateATAInstruction(
          inputTokenMint,
          user.address,
          user,
          TOKEN_PROGRAM_ADDRESS,
        );
      const wrapSOL = wrapSOLInstruction(user, userWrapSolAcc, amountIn);
      preInstructions.push(initializeWrapSolIx);
      preInstructions.push(...wrapSOL);
    }

    const cleanUpInstructions: Instruction[] = [];
    if (
      inputTokenMint === NATIVE_MINT ||
      tokenXMint === NATIVE_MINT ||
      tokenYMint === NATIVE_MINT
    ) {
      cleanUpInstructions.push(await unwrapSOLInstruction(user));
    }

    let maxTransferAmountX: bigint;
    let maxTransferAmountY: bigint;
    const swapInstructions: Instruction[] = [];
    let addressesByLookupTableAddress: AddressesByLookupTableAddress = {};

    const swapAmountToXInLamports = indirectSwapEstimate.swapAmountToX;
    const swapAmountToYInLamports = indirectSwapEstimate.swapAmountToY;

    if (
      indirectSwapEstimate.swapAmountToX !== 0n &&
      indirectSwapEstimate.swapToX !== null
    ) {
      const swapToX = await buildJupiterSwapTransaction(
        this.rpc,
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
      addressesByLookupTableAddress = {
        ...addressesByLookupTableAddress,
        ...swapToX.addressesByLookupTableAddress,
      };
    }

    if (
      indirectSwapEstimate.swapAmountToY !== 0n &&
      indirectSwapEstimate.swapToY !== null
    ) {
      const swapToY = await buildJupiterSwapTransaction(
        this.rpc,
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
      addressesByLookupTableAddress = {
        ...addressesByLookupTableAddress,
        ...swapToY.addressesByLookupTableAddress,
      };
    }

    maxTransferAmountX = getExtendMaxAmountTransfer(
      indirectSwapEstimate.postSwapX.toString(),
      maxTransferAmountExtendPercentage,
    );
    maxTransferAmountY = getExtendMaxAmountTransfer(
      indirectSwapEstimate.postSwapY.toString(),
      maxTransferAmountExtendPercentage,
    );

    const { binArrays, binArrayBitmapExtension, initInstructions } =
      await getDlmmZapInBinArrays(this.rpc, {
        user,
        lbPair,
        activeId,
        minDeltaId,
        maxDeltaId,
        maxActiveBinSlippage,
      });
    preInstructions.push(...initInstructions);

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
      addressesByLookupTableAddress,
      cleanUpInstructions,
      binArrays,
      binArrayBitmapExtension,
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
   * @param params.maxActiveBinSlippage - How many bins the active bin may be away from `activeId` at the zap in
   * @param params.favorXInActiveId - Whether to favor token X in the active bin
   * @param params.strategy - The liquidity distribution strategy
   * @param params.preInstructions - Instructions to run before the zap in, including the token accounts the Jupiter swaps need. Token account creation repeated here is removed
   * @param params.swapInstructions - Swap instructions to execute
   * @param params.addressesByLookupTableAddress - Lookup tables used by the swap instructions
   * @param params.cleanUpInstructions - Instructions to run after the zap in
   * @param params.binArrays - The bin arrays required for the position
   * @param params.binArrayBitmapExtension - The bin array bitmap extension account if it exists
   * @param params.isDirectRoute - Whether this is a direct route
   * @param params.singleSided - Optional `singleSided` from the `context` of the estimate
   * @returns The ordered instructions and the lookup tables they use
   */
  async buildZapInDlmmTransaction(
    params: (ZapInDlmmIndirectPoolParam | ZapInDlmmDirectPoolParam) & {
      position: TransactionSigner;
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
      addressesByLookupTableAddress,
      cleanUpInstructions,
      binArrays,
      binArrayBitmapExtension,
      isDirectRoute,
      singleSided,
    } = params;

    const {
      tokenAccounts: [tokenXAccount, tokenYAccount],
      instructions: setupInstructions,
    } = await getCreateAtaInstructions(user, [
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
            this.rpc,
            swappedTokenAccount,
            {
              mint: singleSidedX ? tokenXMint : tokenYMint,
              owner: user.address,
              tokenProgram: singleSidedX ? tokenXProgram : tokenYProgram,
            },
          );
          const updateLedgerBalanceAfterSwapIx =
            await this.updateLedgerBalanceAfterSwap(
              user,
              swappedTokenAccount,
              preSwappedTokenBalance,
              maxTransferAmount,
              singleSidedX,
            );

          ledgerInstructions.push(updateLedgerBalanceAfterSwapIx);
        } else {
          // Without a swap, `amount` is still in the input token
          const setLedgerBalanceIx = await this.setLedgerBalance(
            user,
            amount,
            isTokenX,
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
            this.rpc,
            swappedTokenAccount,
            {
              mint: isTokenX ? tokenYMint : tokenXMint,
              owner: user.address,
              tokenProgram: isTokenX ? tokenYProgram : tokenXProgram,
            },
          );

          const updateLedgerBalanceAfterSwapIx =
            await this.updateLedgerBalanceAfterSwap(
              user,
              swappedTokenAccount,
              preSwappedTokenBalance,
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
          this.rpc,
          swappedTokenAccount,
          {
            mint: singleSidedX ? tokenXMint : tokenYMint,
            owner: user.address,
            tokenProgram: singleSidedX ? tokenXProgram : tokenYProgram,
          },
        );
        const updateLedgerBalanceAfterSwapIx =
          await this.updateLedgerBalanceAfterSwap(
            user,
            swappedTokenAccount,
            preSwappedTokenBalance,
            singleSidedX ? maxTransferAmountX : maxTransferAmountY,
            singleSidedX,
          );

        ledgerInstructions.push(updateLedgerBalanceAfterSwapIx);
      } else {
        const preTokenXBalance = await getTokenAccountBalance(
          this.rpc,
          tokenXAccount,
          {
            mint: tokenXMint,
            owner: user.address,
            tokenProgram: tokenXProgram,
          },
        );
        const preTokenYBalance = await getTokenAccountBalance(
          this.rpc,
          tokenYAccount,
          {
            mint: tokenYMint,
            owner: user.address,
            tokenProgram: tokenYProgram,
          },
        );
        const updateLedgerBalanceTokenXAfterSwapIx =
          await this.updateLedgerBalanceAfterSwap(
            user,
            tokenXAccount,
            preTokenXBalance,
            maxTransferAmountX,
            true,
          );
        const updateLedgerBalanceTokenYAfterSwapIx =
          await this.updateLedgerBalanceAfterSwap(
            user,
            tokenYAccount,
            preTokenYBalance,
            maxTransferAmountY,
            false,
          );

        ledgerInstructions.push(updateLedgerBalanceTokenXAfterSwapIx);
        ledgerInstructions.push(updateLedgerBalanceTokenYAfterSwapIx);
      }
    }

    const zapInInstruction = await this.zapInDlmmForUninitializedPosition({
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
      addressesByLookupTableAddress,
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

    // The zap wraps and unwraps SOL itself
    const dlmm = await DLMM.create(this.rpc, lbPair, {
      skipSolWrappingOperation: true,
    });
    const userPosition = await dlmm.getPosition(position);
    const { tokenXProgram, tokenYProgram } = getTokenProgramId(dlmm.lbPair);

    const {
      tokenAccounts: [userTokenX, userTokenY],
      instructions: setupInstructions,
    } = await getCreateAtaInstructions(user, [
      { mint: dlmm.lbPair.tokenXMint, tokenProgram: tokenXProgram },
      { mint: dlmm.lbPair.tokenYMint, tokenProgram: tokenYProgram },
    ]);

    const strategyParamBuilder = getLiquidityStrategyParameterBuilder(strategy);
    const { x0, y0, deltaX, deltaY } = buildLiquidityStrategyParameters(
      0n,
      0n,
      minDeltaId,
      maxDeltaId,
      dlmm.lbPair.binStep,
      favorXInActiveId,
      dlmm.lbPair.activeId,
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
            minDeltaId,
            maxDeltaId,
            favorXInActiveBin: favorXInActiveId,
          },
        ],
        [
          {
            minBinId: userPosition.positionData.lowerBinId,
            maxBinId: userPosition.positionData.upperBinId,
            bps: BASIS_POINT_MAX, // remove all liquidity
          },
        ],
      );

    const maxActiveBinSlippage = getAndCapMaxActiveBinSlippage(
      liquiditySlippageBps / 100,
      dlmm.lbPair.binStep,
      MAX_ACTIVE_BIN_SLIPPAGE,
    );

    const { initBinArrayInstructions, rebalancePositionInstruction } =
      await dlmm.rebalancePosition(
        { simulationResult, rebalancePosition },
        maxActiveBinSlippage,
        user,
      );

    // swap tokens to balance if needed
    const {
      totalXAmountExcludeTransferFee: tokenXAmount,
      totalYAmountExcludeTransferFee: tokenYAmount,
    } = userPosition.positionData;
    let swapInstructions: Instruction[] = [];
    let addressesByLookupTableAddress: AddressesByLookupTableAddress = {};
    if (
      directSwapEstimate.swapType !== DlmmSwapType.NoSwap &&
      directSwapEstimate.quote
    ) {
      const swapQuote = directSwapEstimate.quote;
      if (swapQuote.route === DlmmDirectSwapQuoteRoute.Jupiter) {
        const swap = await buildJupiterSwapTransaction(
          this.rpc,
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
        addressesByLookupTableAddress = swap.addressesByLookupTableAddress;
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

        swapInstructions = swapTx.instructions;
      }
    }

    const preTokenXBalance = await getTokenAccountBalance(
      this.rpc,
      userTokenX,
      {
        mint: dlmm.lbPair.tokenXMint,
        owner: user.address,
        tokenProgram: tokenXProgram,
      },
    );
    const preTokenYBalance = await getTokenAccountBalance(
      this.rpc,
      userTokenY,
      {
        mint: dlmm.lbPair.tokenYMint,
        owner: user.address,
        tokenProgram: tokenYProgram,
      },
    );

    const tokenXAmountAfterSwap =
      directSwapEstimate.swapType === DlmmSwapType.XToY
        ? tokenXAmount - directSwapEstimate.swapAmount
        : directSwapEstimate.swapType === DlmmSwapType.YToX
          ? tokenXAmount + directSwapEstimate.expectedOutput
          : tokenXAmount;
    const tokenYAmountAfterSwap =
      directSwapEstimate.swapType === DlmmSwapType.XToY
        ? tokenYAmount + directSwapEstimate.expectedOutput
        : directSwapEstimate.swapType === DlmmSwapType.YToX
          ? tokenYAmount - directSwapEstimate.swapAmount
          : tokenYAmount;

    // initialize ledger if needed and update balances
    const ledgerAccount = await deriveLedgerAccount(user.address);
    const ledgerInstructions: Instruction[] = [];
    if (
      !(await isAccountOwnedBy(this.rpc, ledgerAccount, ZAP_PROGRAM_ADDRESS))
    ) {
      // initialize ledger account when it already exists will cause an error
      const initLedgerIx = await this.initializeLedgerAccount(user, user);
      ledgerInstructions.push(initLedgerIx);
    }

    const updateLedgerXIx = await this.updateLedgerBalanceAfterSwap(
      user,
      userTokenX,
      preTokenXBalance,
      tokenXAmountAfterSwap,
      true,
    );
    ledgerInstructions.push(updateLedgerXIx);
    const updateLedgerYIx = await this.updateLedgerBalanceAfterSwap(
      user,
      userTokenY,
      preTokenYBalance,
      tokenYAmountAfterSwap,
      false,
    );
    ledgerInstructions.push(updateLedgerYIx);

    const activeId = getDlmmActiveIdAfterSwap(dlmm.lbPair, directSwapEstimate);
    const { binArrays, binArrayBitmapExtension, initInstructions } =
      await getDlmmZapInBinArrays(this.rpc, {
        user,
        lbPair,
        activeId,
        minDeltaId,
        maxDeltaId,
        maxActiveBinSlippage,
      });
    // The rebalance creates the missing accounts it uses itself
    const rebalanceAccounts = rebalancePositionInstruction.flatMap(
      ({ accounts = [] }) => accounts.map(({ address }) => address),
    );
    const zapInitInstructions = initInstructions.filter(
      ({ accounts: [, newAccount] }) =>
        !rebalanceAccounts.includes(newAccount.address),
    );

    const zapInInstruction = await this.zapInDlmmForInitializedPosition({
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
    });
    const cleanUpInstructions: Instruction[] = [
      await this.closeLedgerAccount(user, user),
    ];
    // unwrap any remaining WSOL back to native SOL, a claimed reward can be SOL too
    if (
      dlmm.lbPair.tokenXMint === NATIVE_MINT ||
      dlmm.lbPair.tokenYMint === NATIVE_MINT ||
      dlmm.lbPair.rewardInfos.some(({ mint }) => mint === NATIVE_MINT)
    ) {
      cleanUpInstructions.push(await unwrapSOLInstruction(user));
    }

    return {
      instructions: [
        ...dedupeCreateAtaInstructions(setupInstructions),
        ...initBinArrayInstructions,
        ...zapInitInstructions,
        ...rebalancePositionInstruction,
        ...swapInstructions,
        ...ledgerInstructions,
        zapInInstruction,
        ...cleanUpInstructions,
      ],
      addressesByLookupTableAddress,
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

    const client = new DlmmProClient(this.rpc);
    const poolState = await client.state.fetchPool(pool);
    const { tokenXMint, tokenYMint } = poolState;

    if (inputTokenMint !== tokenXMint && inputTokenMint !== tokenYMint) {
      throw new Error("Input token must be tokenX or tokenY for direct route");
    }

    const isTokenX = inputTokenMint === tokenXMint;
    const commonParams = await this.getZapInDlmmProCommonParams(
      params,
      poolState,
      directSwapEstimate.currentTickId,
    );

    const swapInstructions: Instruction[] = [];
    let addressesByLookupTableAddress: AddressesByLookupTableAddress = {};
    let maxTransferAmount = 0n;

    if (
      directSwapEstimate.swapType !== DlmmSwapType.NoSwap &&
      directSwapEstimate.quote
    ) {
      const swapQuote = directSwapEstimate.quote;
      if (swapQuote.route === DlmmProDirectSwapQuoteRoute.Jupiter) {
        const swap = await buildJupiterSwapTransaction(
          this.rpc,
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
        addressesByLookupTableAddress = swap.addressesByLookupTableAddress;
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
              minimumOutputAmount: getAmountWithSlippage(
                directSwapEstimate.expectedOutput,
                swapSlippageBps,
                SwapMode.ExactIn,
              ),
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
      addressesByLookupTableAddress,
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

    const poolState = await new DlmmProClient(this.rpc).state.fetchPool(pool);
    const { tokenXMint, tokenYMint } = poolState;

    if (inputTokenMint === tokenXMint || inputTokenMint === tokenYMint) {
      throw new Error(
        "Input token must not be tokenX or tokenY for indirect route",
      );
    }

    const commonParams = await this.getZapInDlmmProCommonParams(
      params,
      poolState,
      indirectSwapEstimate.currentTickId,
    );

    const swapInstructions: Instruction[] = [];
    let addressesByLookupTableAddress: AddressesByLookupTableAddress = {};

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
      if (amount === 0n || quote === null) {
        continue;
      }
      const swap = await buildJupiterSwapTransaction(
        this.rpc,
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
      addressesByLookupTableAddress = {
        ...addressesByLookupTableAddress,
        ...swap.addressesByLookupTableAddress,
      };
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
      addressesByLookupTableAddress,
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
   * @param params.addressesByLookupTableAddress - Lookup tables used by the swap instructions
   * @param params.cleanUpInstructions - Instructions to run after the zap in
   * @param params.tickArrays - The tick arrays the position can need
   * @param params.tickArrayBitmapExtension - The tick array bitmap extension account if it exists
   * @param params.isDirectRoute - Whether this is a direct route
   * @returns The ordered instructions and the lookup tables they use
   */
  async buildZapInDlmmProTransaction(
    params: (ZapInDlmmProDirectPoolParam | ZapInDlmmProIndirectPoolParam) & {
      nftMint: TransactionSigner;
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
      addressesByLookupTableAddress,
      cleanUpInstructions,
      tickArrays,
      tickArrayBitmapExtension,
    } = params;

    const {
      tokenAccounts: [tokenXAccount, tokenYAccount],
      instructions: setupInstructions,
    } = await getCreateAtaInstructions(user, [
      { mint: tokenXMint, tokenProgram: tokenXProgram },
      { mint: tokenYMint, tokenProgram: tokenYProgram },
    ]);
    setupInstructions.push(...preInstructions);

    const ledgerInstructions = await this.resetOrInitializeLedgerAccount(user);

    const updateLedgerBalanceAfterSwap = async (
      isTokenX: boolean,
      maxTransferAmount: bigint,
    ) => {
      const tokenAccount = isTokenX ? tokenXAccount : tokenYAccount;
      const preTokenBalance = await getTokenAccountBalance(
        this.rpc,
        tokenAccount,
        {
          mint: isTokenX ? tokenXMint : tokenYMint,
          owner: user.address,
          tokenProgram: isTokenX ? tokenXProgram : tokenYProgram,
        },
      );
      return this.updateLedgerBalanceAfterSwap(
        user,
        tokenAccount,
        preTokenBalance,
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
      addressesByLookupTableAddress,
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
    const zapOutInstruction = withRemainingAccounts(
      getZapOutInstruction({
        userTokenInAccount,
        ammProgram,
        params: zapOutParams,
      }),
      remainingAccounts,
    );

    return {
      instructions: [
        ...preInstructions,
        zapOutInstruction,
        ...postInstructions,
      ],
      addressesByLookupTableAddress: {},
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
   * @param params.jupiterSwapResponse - Jupiter swap instruction response. Its lookup table fields, when present, are returned as `addressesByLookupTableAddress` (v1 tables are fetched with one RPC call)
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

    const preInstructions: Instruction[] = [];
    const postInstructions: Instruction[] = [];

    const {
      tokenAccounts: [inputTokenAccount],
      instructions: createAtaInstructions,
    } = await getCreateAtaInstructions(user, [
      { mint: inputMint, tokenProgram: inputTokenProgram },
      { mint: outputMint, tokenProgram: outputTokenProgram },
    ]);
    preInstructions.push(...createAtaInstructions);
    preInstructions.push(
      ...getJupiterCreateAtaInstructions(
        (jupiterSwapResponse.setupInstructions ?? []).map((instruction) =>
          toInstruction(instruction, user),
        ),
      ),
    );

    // DO NOT NEED WRAP AS THIS WILL BE HANDLED BY REMOVE LIQUIDITY'S SKIPUNWRAPSOL BOOLEAN

    const preUserTokenBalance = await getTokenAccountBalance(
      this.rpc,
      inputTokenAccount,
      { mint: inputMint, owner: user.address, tokenProgram: inputTokenProgram },
    );

    await assertJupiterSwapPaysUser(
      jupiterSwapResponse.swapInstruction,
      user.address,
      outputMint,
    );
    const { accounts: remainingAccounts, data: payloadData } = toInstruction(
      jupiterSwapResponse.swapInstruction,
      user,
    );

    const offsetAmountIn = getJupiterInstructionLayout(
      payloadData,
    ).amountInOffset(payloadData.length);

    // NEED TO UNWRAP SOL SINCE WE SKIP THIS STEP IN REMOVE LIQUIDITY FOR ACCURATE SOL BALANCE CHECK
    if (inputMint === NATIVE_MINT || outputMint === NATIVE_MINT) {
      postInstructions.push(await unwrapSOLInstruction(user));
    }

    const [{ instructions }, addressesByLookupTableAddress] = await Promise.all(
      [
        this.zapOut({
          userTokenInAccount: inputTokenAccount,
          zapOutParams: {
            percentage: percentageToZapOut,
            offsetAmountIn,
            preUserTokenBalance: preUserTokenBalance,
            maxSwapAmount,
            payloadData,
          },
          remainingAccounts,
          ammProgram: JUP_V6_PROGRAM_ADDRESS,
          preInstructions: dedupeCreateAtaInstructions(preInstructions),
          postInstructions,
        }),
        getJupiterAddressesByLookupTableAddress(this.rpc, jupiterSwapResponse),
      ],
    );

    return { instructions, addressesByLookupTableAddress };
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

    const poolState = await getDammV2Pool(this.rpc, poolAddress);

    const preInstructions: Instruction[] = [];
    const postInstructions: Instruction[] = [];

    const {
      tokenAccounts: [inputTokenAccount, outputTokenAccount],
      instructions: createAtaInstructions,
    } = await getCreateAtaInstructions(user, [
      { mint: inputMint, tokenProgram: inputTokenProgram },
      { mint: outputMint, tokenProgram: outputTokenProgram },
    ]);
    preInstructions.push(...createAtaInstructions);

    // DO NOT NEED WRAP AS THIS WILL BE HANDLED BY REMOVE LIQUIDITY'S SKIPUNWRAPSOL BOOLEAN

    const preUserTokenBalance = await getTokenAccountBalance(
      this.rpc,
      inputTokenAccount,
      { mint: inputMint, owner: user.address, tokenProgram: inputTokenProgram },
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
    if (inputMint === NATIVE_MINT || outputMint === NATIVE_MINT) {
      postInstructions.push(await unwrapSOLInstruction(user));
    }

    return await this.zapOut({
      userTokenInAccount: inputTokenAccount,
      zapOutParams: {
        percentage: percentageToZapOut,
        offsetAmountIn,
        preUserTokenBalance: preUserTokenBalance,
        maxSwapAmount,
        payloadData,
      },
      remainingAccounts,
      ammProgram: DAMM_V2_PROGRAM_ADDRESS,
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

    const lbPairState = await getLbPairState(this.rpc, lbPairAddress);

    const preInstructions: Instruction[] = [];
    const postInstructions: Instruction[] = [];

    const {
      tokenAccounts: [inputTokenAccount, outputTokenAccount],
      instructions: createAtaInstructions,
    } = await getCreateAtaInstructions(user, [
      { mint: inputMint, tokenProgram: inputTokenProgram },
      { mint: outputMint, tokenProgram: outputTokenProgram },
    ]);
    preInstructions.push(...createAtaInstructions);

    // DO NOT NEED WRAP AS THIS WILL BE HANDLED BY REMOVE LIQUIDITY'S SKIPUNWRAPSOL BOOLEAN

    const preUserTokenBalance = await getTokenAccountBalance(
      this.rpc,
      inputTokenAccount,
      { mint: inputMint, owner: user.address, tokenProgram: inputTokenProgram },
    );

    const swapForY = inputMint === lbPairState.tokenXMint;
    const { remainingAccounts, remainingAccountsInfo } =
      await getDlmmRemainingAccounts(
        this.rpc,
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
    if (inputMint === NATIVE_MINT || outputMint === NATIVE_MINT) {
      postInstructions.push(await unwrapSOLInstruction(user));
    }

    return await this.zapOut({
      userTokenInAccount: inputTokenAccount,
      zapOutParams: {
        percentage: percentageToZapOut,
        offsetAmountIn: AMOUNT_IN_DLMM_OFFSET,
        preUserTokenBalance: preUserTokenBalance,
        maxSwapAmount,
        payloadData,
      },
      remainingAccounts,
      ammProgram: DLMM_PROGRAM_ADDRESS,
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

    const client = new DlmmProClient(this.rpc);
    const poolState = await client.state.fetchPool(poolAddress);
    const { tokenXMint, tokenYMint } = poolState;
    const swapForY = inputMint === tokenXMint;

    if (
      inputMint !== (swapForY ? tokenXMint : tokenYMint) ||
      outputMint !== (swapForY ? tokenYMint : tokenXMint)
    ) {
      throw new Error(
        "Input and output mints must be tokenX and tokenY of the pool",
      );
    }

    const preInstructions: Instruction[] = [];
    const postInstructions: Instruction[] = [];

    const {
      tokenAccounts: [inputTokenAccount, outputTokenAccount],
      instructions: createAtaInstructions,
    } = await getCreateAtaInstructions(user, [
      { mint: inputMint, tokenProgram: inputTokenProgram },
      { mint: outputMint, tokenProgram: outputTokenProgram },
    ]);
    preInstructions.push(...createAtaInstructions);

    // SOL is not wrapped here: the zap out swaps what the earlier instructions add to the input
    // token account, so a SOL withdrawal must stay wrapped in it
    const preUserTokenBalance = await getTokenAccountBalance(
      this.rpc,
      inputTokenAccount,
      { mint: inputMint, owner: user.address, tokenProgram: inputTokenProgram },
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

    if (inputMint === NATIVE_MINT || outputMint === NATIVE_MINT) {
      postInstructions.push(await unwrapSOLInstruction(user));
    }

    return await this.zapOut({
      userTokenInAccount: inputTokenAccount,
      zapOutParams: {
        percentage: percentageToZapOut,
        offsetAmountIn: AMOUNT_IN_DLMM_PRO_OFFSET,
        preUserTokenBalance: preUserTokenBalance,
        maxSwapAmount,
        payloadData: swapInstruction.data,
      },
      remainingAccounts: swapInstruction.accounts,
      ammProgram: DLMM_PRO_PROGRAM_ADDRESS,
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

    const client = new DlmmProClient(this.rpc);
    const poolState = await client.state.fetchPool(pool);
    const { tokenXMint, tokenYMint } = poolState;
    const tokenXProgram = getDlmmProTokenProgram(poolState.tokenXFlag);
    const tokenYProgram = getDlmmProTokenProgram(poolState.tokenYFlag);

    const {
      tokenAccounts: [userTokenX, userTokenY],
      instructions: setupInstructions,
    } = await getCreateAtaInstructions(user, [
      { mint: tokenXMint, tokenProgram: tokenXProgram },
      { mint: tokenYMint, tokenProgram: tokenYProgram },
    ]);
    if ((isAskSide ? tokenXMint : tokenYMint) === NATIVE_MINT) {
      setupInstructions.push(
        ...wrapSOLInstruction(
          user,
          isAskSide ? userTokenX : userTokenY,
          amount,
        ),
      );
    }

    const cleanUpInstructions: Instruction[] = [];
    if (tokenXMint === NATIVE_MINT || tokenYMint === NATIVE_MINT) {
      cleanUpInstructions.push(await unwrapSOLInstruction(user));
    }

    const { tickArrayBitmapExtension, initInstructions } =
      await getDlmmProBitmapExtension(client, user, pool, poolState, [tickId]);
    setupInstructions.push(...initInstructions);

    // An ask swaps token X for token Y, down to `tickId`. A bid swaps token Y for token X, up to it.
    const [swapTickArrays, transferHook] = await Promise.all([
      getDlmmProTickArraysForSwap(client, pool, poolState, isAskSide, {
        tickIdLimit: tickId,
        maxTickArrays,
      }),
      getDlmmProSwapTransferHookAccounts(this.rpc, {
        pool,
        user: user.address,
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
      await deriveDlmmProTickArray(
        pool,
        dlmmProTickIndexFromId(tickId, poolState.tickSpacing),
      ),
    ].map((address) => ({ address, role: AccountRole.WRITABLE }));

    const crossedLimitOrderInstruction = withRemainingAccounts(
      getDlmmProCrossedLimitOrderInstruction({
        pool,
        poolAuthority: await deriveDlmmProPoolAuthority(),
        nftMint,
        nftAccount: await findDlmmProNftAccount(nftMint.address, user.address),
        limitOrder: await deriveDlmmProLimitOrder(nftMint.address),
        tickArrayBitmapExtension: tickArrayBitmapExtension ?? undefined,
        userTokenX,
        userTokenY,
        reserveX: await deriveDlmmProReserve(tokenXMint, pool),
        reserveY: await deriveDlmmProReserve(tokenYMint, pool),
        tokenXMint,
        tokenYMint,
        oracle: await deriveDlmmProOracle(pool),
        dlmmProProgram: DLMM_PRO_PROGRAM_ADDRESS,
        owner: user,
        rentPayer: user,
        tokenXProgram,
        tokenYProgram,
        nftTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
        memoProgram: MEMO_PROGRAM_ADDRESS,
        dlmmProEventAuthority: await deriveDlmmProEventAuthority(),
        parameters: { isAskSide, amount, tickId, feeLimit, allowPartialFill },
        remainingAccountsInfo: transferHook.remainingAccountsInfo,
      }),
      [...transferHook.remainingAccounts, ...tickArrays],
    );

    return {
      instructions: [
        ...setupInstructions,
        crossedLimitOrderInstruction,
        ...cleanUpInstructions,
      ],
      addressesByLookupTableAddress: {},
    };
  }
  //#endregion DLMM Pro Crossed Limit Order
}
