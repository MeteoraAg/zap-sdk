import {
  AccountRole,
  type AccountMeta,
  type AccountSignerMeta,
  type Address,
  type Instruction,
  type InstructionWithAccounts,
  type ReadonlyUint8Array,
  type TransactionSigner,
} from "@solana/kit";
import DLMM, {
  accountsType,
  BIN_ARRAY_BITMAP_SIZE,
  deriveBinArrayBitmapExtension,
  deriveEventAuthority,
  deriveOracle,
  fetchBinArrayBitmapExtension,
  fetchBinArrayExistence,
  getBinArrayIndexesCoverage,
  getInitializeBinArrayBitmapExtensionInstruction,
  getInitializeBinArrayInstruction,
  getSwap2InstructionDataEncoder,
  isOverflowDefaultBinArrayBitmap,
  StrategyType,
  type BinArrayBitmapExtension,
  type LbPair,
  type RemainingAccountInfo,
} from "@meteora-ag/dlmm";
import {
  BIN_ARRAY_INDEX_BOUND,
  DLMM_PROGRAM_ADDRESS,
  MEMO_PROGRAM_ADDRESS,
} from "../constants";
import { ProgramStrategyType } from "../generated";
import {
  DlmmDirectSwapQuoteRoute,
  type DlmmDirectEstimateResult,
  type ZapRpc,
} from "../types";
import { isAccountOwnedBy } from "./common";
import { getExtraAccountMetasForTransferHook } from "./token2022";

export async function getLbPairState(
  rpc: ZapRpc,
  lbPair: Address,
): Promise<LbPair> {
  const dlmmClient = await DLMM.create(rpc, lbPair);
  return dlmmClient.lbPair;
}

export async function getBinArrayBitmapExtension(
  rpc: ZapRpc,
  binArray: Address,
): Promise<BinArrayBitmapExtension | null> {
  if (!(await isAccountOwnedBy(rpc, binArray, DLMM_PROGRAM_ADDRESS))) {
    return null;
  }
  const { data } = await fetchBinArrayBitmapExtension(rpc, binArray);
  return data;
}

function isBitSet(bitmap: bigint, bit: bigint): boolean {
  return ((bitmap >> bit) & 1n) === 1n;
}

export function getBitFromBinArrayIndexInBitmapExtension(
  binArrayIndex: bigint,
  state: BinArrayBitmapExtension,
) {
  // In extension, the range start with -513 and 512
  // Brain burst, let's just shift back to the actual index and calculate from there ...
  const isNegative = binArrayIndex < 0n;
  const idx = isNegative
    ? -(binArrayIndex + 1n) - BIN_ARRAY_BITMAP_SIZE
    : binArrayIndex - BIN_ARRAY_BITMAP_SIZE;

  const bitmapOffset = Number(idx / BIN_ARRAY_BITMAP_SIZE);

  const bitmap = isNegative
    ? state.negativeBinArrayBitmap[bitmapOffset]
    : state.positiveBinArrayBitmap[bitmapOffset];

  // Each U512 have 8 u64
  const chunkedBitmap = bitmap[Number((idx / 64n) % 8n)];
  return isBitSet(chunkedBitmap, idx % 64n);
}

export function getNextBinArrayIndexWithLiquidity(
  binArrayIndex: bigint,
  pairState: LbPair,
  swapForY: boolean,
  state: BinArrayBitmapExtension | null,
): bigint | null {
  const [minBinArrayIndex, maxBinArrayIndex] = BIN_ARRAY_INDEX_BOUND;
  const step = swapForY ? -1n : 1n;
  // Start search from the next bin array index
  while (true) {
    if (isOverflowDefaultBinArrayBitmap(binArrayIndex)) {
      // Search in extension
      if (state) {
        if (getBitFromBinArrayIndexInBitmapExtension(binArrayIndex, state)) {
          return binArrayIndex;
        }
      } else {
        break;
      }
    } else {
      // Because bitmap in pair state is continuous, -512 will be index 0. The add will shift to the actual index.
      const actualIdx = binArrayIndex + BIN_ARRAY_BITMAP_SIZE;
      // FullBitmap = U1024
      const chunk = pairState.binArrayBitmap[Number(actualIdx / 64n)];
      if (isBitSet(chunk, actualIdx % 64n)) {
        return binArrayIndex;
      }
    }
    binArrayIndex += step;
    if (binArrayIndex > maxBinArrayIndex || binArrayIndex < minBinArrayIndex) {
      break;
    }
  }
  return null;
}

/** The active bin the zap deposits around, which its own swap moves when it goes through the pool. */
export function getDlmmActiveIdAfterSwap(
  { activeId, binStep }: LbPair,
  { quote }: DlmmDirectEstimateResult,
): number {
  return quote?.route === DlmmDirectSwapQuoteRoute.Dlmm
    ? DLMM.getBinIdFromPrice(quote.originalQuote.endPrice, binStep, true)
    : activeId;
}

/**
 * The bin arrays and the bitmap extension a DLMM zap in deposits with, and the instructions that
 * create the missing ones. A bin array the position only reaches when the active bin moves within
 * `maxActiveBinSlippage` is included if it exists.
 */
export async function getDlmmZapInBinArrays(
  rpc: ZapRpc,
  params: {
    user: TransactionSigner;
    lbPair: Address;
    activeId: number;
    minDeltaId: number;
    maxDeltaId: number;
    maxActiveBinSlippage: number;
  },
): Promise<{
  binArrays: AccountMeta[];
  binArrayBitmapExtension: Address | null;
  initInstructions: (Instruction &
    InstructionWithAccounts<readonly AccountMeta[]>)[];
}> {
  const { user, lbPair, activeId, maxActiveBinSlippage } = params;
  const minBinId = activeId + params.minDeltaId;
  const maxBinId = activeId + params.maxDeltaId;

  const [bitmapExtension] = await deriveBinArrayBitmapExtension(
    lbPair,
    DLMM_PROGRAM_ADDRESS,
  );
  const [bitmapExtensionExists, binArraysInReach] = await Promise.all([
    isAccountOwnedBy(rpc, bitmapExtension, DLMM_PROGRAM_ADDRESS),
    fetchBinArrayExistence(
      rpc,
      lbPair,
      DLMM_PROGRAM_ADDRESS,
      getBinArrayIndexesCoverage(
        minBinId - maxActiveBinSlippage,
        maxBinId + maxActiveBinSlippage,
      ),
    ),
  ]);
  const requiredIndexes = getBinArrayIndexesCoverage(minBinId, maxBinId);
  const binArrays = binArraysInReach.filter(
    ({ index, exists }) => exists || requiredIndexes.includes(index),
  );
  const createsBitmapExtension =
    !bitmapExtensionExists &&
    requiredIndexes.some(isOverflowDefaultBinArrayBitmap);

  const initInstructions: (Instruction &
    InstructionWithAccounts<readonly AccountMeta[]>)[] = binArrays
    .filter(({ exists }) => !exists)
    .map(({ index, address }) =>
      getInitializeBinArrayInstruction({
        lbPair,
        binArray: address,
        funder: user,
        index,
      }),
    );
  if (createsBitmapExtension) {
    initInstructions.push(
      getInitializeBinArrayBitmapExtensionInstruction({
        lbPair,
        binArrayBitmapExtension: bitmapExtension,
        funder: user,
      }),
    );
  }

  return {
    binArrays: binArrays.map(({ address }) => ({
      address,
      role: AccountRole.WRITABLE,
    })),
    binArrayBitmapExtension:
      bitmapExtensionExists || createsBitmapExtension ? bitmapExtension : null,
    initInstructions,
  };
}

/**
 * Returns no accounts and no slices when neither mint has a transfer hook.
 *
 * @deprecated Use `getTransferHookAccounts` of the `DLMM` class. The accounts returned here do not
 * fit a transfer hook whose accounts depend on the transfer.
 */
export async function getDlmmTransferHookAccounts(
  rpc: ZapRpc,
  lbPairState: LbPair,
): Promise<{
  remainingAccounts: AccountMeta[];
  remainingAccountsInfo: RemainingAccountInfo;
}> {
  const [transferHookX, transferHookY] = await Promise.all([
    getExtraAccountMetasForTransferHook(rpc, lbPairState.tokenXMint),
    getExtraAccountMetasForTransferHook(rpc, lbPairState.tokenYMint),
  ]);

  const slices = [
    {
      accountsType: accountsType("TransferHookX"),
      length: transferHookX.length,
    },
    {
      accountsType: accountsType("TransferHookY"),
      length: transferHookY.length,
    },
  ].filter((slice) => slice.length > 0);

  return {
    remainingAccounts: [...transferHookX, ...transferHookY],
    remainingAccountsInfo: { slices },
  };
}

export async function getDlmmRemainingAccounts(
  rpc: ZapRpc,
  lbPair: Address,
  user: TransactionSigner,
  userInputTokenAccount: Address,
  userTokenOutAccount: Address,
  tokenXProgram: Address,
  tokenYProgram: Address,
  lbPairState: LbPair,
  swapForY = true,
): Promise<{
  remainingAccounts: (AccountMeta | AccountSignerMeta)[];
  remainingAccountsInfo: RemainingAccountInfo;
}> {
  const [binArrayBitmapExtension] = await deriveBinArrayBitmapExtension(
    lbPair,
    DLMM_PROGRAM_ADDRESS,
  );
  const binArrayBitmapExtensionExists = await isAccountOwnedBy(
    rpc,
    binArrayBitmapExtension,
    DLMM_PROGRAM_ADDRESS,
  );

  const [oracle] = await deriveOracle(lbPair, DLMM_PROGRAM_ADDRESS);
  const [eventAuthority] = await deriveEventAuthority(DLMM_PROGRAM_ADDRESS);

  const dlmmClient = await DLMM.create(rpc, lbPair);
  const { slices, accounts: transferHookAccounts } =
    await dlmmClient.getTransferHookAccounts(
      user.address,
      swapForY ? "toPool" : "fromPool",
      swapForY ? "fromPool" : "toPool",
    );
  const binArrays = await dlmmClient.getBinArrayForSwap(swapForY, 5);

  return {
    remainingAccounts: [
      { address: lbPair, role: AccountRole.WRITABLE },
      // Kit does not compile a transaction with a writable program address, so the accounts left
      // out are read-only.
      binArrayBitmapExtensionExists
        ? { address: binArrayBitmapExtension, role: AccountRole.WRITABLE }
        : { address: DLMM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: lbPairState.reserveX, role: AccountRole.WRITABLE },
      { address: lbPairState.reserveY, role: AccountRole.WRITABLE },
      { address: userInputTokenAccount, role: AccountRole.WRITABLE },
      { address: userTokenOutAccount, role: AccountRole.WRITABLE },
      { address: lbPairState.tokenXMint, role: AccountRole.READONLY },
      { address: lbPairState.tokenYMint, role: AccountRole.READONLY },
      { address: oracle, role: AccountRole.WRITABLE },
      // no host fee account
      { address: DLMM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      {
        address: user.address,
        role: AccountRole.READONLY_SIGNER,
        signer: user,
      },
      { address: tokenXProgram, role: AccountRole.READONLY },
      { address: tokenYProgram, role: AccountRole.READONLY },
      { address: MEMO_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: eventAuthority, role: AccountRole.READONLY },
      { address: DLMM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      ...transferHookAccounts,
      ...binArrays.map(({ publicKey }) => ({
        address: publicKey,
        role: AccountRole.WRITABLE,
      })),
    ],
    remainingAccountsInfo: { slices },
  };
}

/**
 * Creates payload data for DLMM swap instruction
 * @param amountIn - The input amount for the swap
 * @param minimumSwapAmountOut - The minimum amount out for the swap
 * @param remainingAccountsInfo - Information about remaining accounts including slices
 * @returns The payload data. The zap program replaces its amount in with the amount it swaps
 */
export function createDlmmSwapPayload(
  amountIn: bigint,
  minimumSwapAmountOut: bigint,
  remainingAccountsInfo: RemainingAccountInfo,
): ReadonlyUint8Array {
  return getSwap2InstructionDataEncoder().encode({
    amountIn,
    minAmountOut: minimumSwapAmountOut,
    remainingAccountsInfo,
  });
}

export function toProgramStrategyType(
  strategy: StrategyType,
): ProgramStrategyType {
  switch (strategy) {
    case StrategyType.Spot:
      return ProgramStrategyType.Spot;
    case StrategyType.Curve:
      return ProgramStrategyType.Curve;
    case StrategyType.BidAsk:
      return ProgramStrategyType.BidAsk;
    default:
      throw new Error(`Unknown strategy: ${strategy}`);
  }
}
