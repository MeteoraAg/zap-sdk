import {
  AccountRole,
  assertIsInstructionWithAccounts,
  assertIsInstructionWithData,
  type AccountMeta,
  type Address,
  type Instruction,
  type InstructionWithAccounts,
  type InstructionWithData,
  type ReadonlyUint8Array,
  type TransactionSigner,
} from "@solana/kit";
import {
  BITMAP_SIZE,
  derivePoolAuthority,
  deriveReserve,
  deriveTickArray,
  deriveTickArrayBitmapExtension,
  getExtraAccountMetasForTransferHook,
  tickArrayIndexesForTickIds,
  tickArraysForSwap,
  tickIndexFromId,
  type DlmmProClient,
  type NullableOptions,
  type Pool,
  type SwapParams,
  type TransferHookLeg,
} from "@meteora-ag/dlmm-pro-sdk";
import { DLMM_PRO_PROGRAM_ADDRESS } from "../constants";
import {
  DlmmProAccountsType,
  type DlmmProRemainingAccountsInfo,
  type DlmmProZapInParameters,
} from "../generated";
import type { ZapRpc } from "../types";

/**
 * The DLMM Pro `swap` instruction alone. The DLMM Pro SDK also creates the token accounts and
 * wraps SOL around it, which the zap does itself.
 */
export async function getDlmmProSwapInstruction(
  client: DlmmProClient,
  params: SwapParams,
): Promise<
  Instruction &
    InstructionWithAccounts<readonly AccountMeta[]> &
    InstructionWithData<ReadonlyUint8Array>
> {
  const { instructions } = await client.pool.swap(params);
  const swapInstruction = instructions.find(
    (ix) => ix.programAddress === DLMM_PRO_PROGRAM_ADDRESS,
  );
  if (!swapInstruction) {
    throw new Error("DLMM Pro swap instruction not found");
  }
  assertIsInstructionWithAccounts(swapInstruction);
  assertIsInstructionWithData(swapInstruction);
  return swapInstruction;
}

/** `tickIdLimit` ends the selection at the tick array that holds it, for a swap that stops at that tick. */
export async function getDlmmProTickArraysForSwap(
  client: DlmmProClient,
  pool: Address,
  poolState: Pool,
  swapForY: boolean,
  {
    tickIdLimit,
    maxTickArrays,
  }: { tickIdLimit?: number; maxTickArrays?: number } = {},
): Promise<Address[]> {
  const extensionState =
    poolState.isBitmapExtensionInitialized === 1
      ? await client.state.fetchTickArrayBitmapExtension(
          await deriveTickArrayBitmapExtension(pool),
        )
      : null;
  const { tickArrays } = await tickArraysForSwap({
    pool,
    poolState,
    extensionState,
    swapForY,
    tickIdLimit,
    maxTickArrays,
  });
  return tickArrays;
}

/**
 * The bitmap extension of the pool, which DLMM Pro reads when a tick array lies outside the bitmap
 * kept in the pool, and the instruction that creates it when `tickIds` need it and it is missing.
 */
export async function getDlmmProBitmapExtension(
  client: DlmmProClient,
  funder: TransactionSigner,
  pool: Address,
  poolState: Pool,
  tickIds: number[],
): Promise<{
  tickArrayBitmapExtension: Address | null;
  initInstructions: Instruction[];
}> {
  if (poolState.isBitmapExtensionInitialized === 1) {
    return {
      tickArrayBitmapExtension: await deriveTickArrayBitmapExtension(pool),
      initInstructions: [],
    };
  }
  const isNeeded = tickArrayIndexesForTickIds(
    tickIds,
    poolState.tickSpacing,
  ).some((index) => index < -BITMAP_SIZE || index >= BITMAP_SIZE);
  if (!isNeeded) {
    return { tickArrayBitmapExtension: null, initInstructions: [] };
  }
  const { instructions, tickArrayBitmapExtension } =
    await client.pool.initializeTickBitmapExtension({ pool, funder });
  return { tickArrayBitmapExtension, initInstructions: instructions };
}

/**
 * Tick arrays `zap_in_dlmm_pro` takes as remaining accounts.
 * Without `leftover`, the tick arrays of the ranges, in the order the program opens them.
 * With `leftover`, only one of its two ranges is opened and a relative inner bound follows the
 * pool tick, so this also returns every tick array either range can need for a pool tick within
 * `currentTickId ± maxTickSlippage`. The program picks the ones it needs.
 */
export async function getDlmmProZapInTickArrays(
  pool: Address,
  tickSpacing: number,
  parameters: Pick<
    NullableOptions<DlmmProZapInParameters>,
    "ranges" | "currentTickId" | "maxTickSlippage" | "leftover"
  >,
): Promise<AccountMeta[]> {
  const { ranges, currentTickId, maxTickSlippage, leftover } = parameters;
  const tickIds = ranges.flatMap((range) => [
    range.tickLowerId,
    range.tickUpperId,
  ]);
  if (leftover) {
    tickIds.push(leftover.rangeX.outerTickId, leftover.rangeY.outerTickId);
  }
  const indexes = new Set(tickArrayIndexesForTickIds(tickIds, tickSpacing));

  if (leftover) {
    const { rangeX, rangeY, isInnerTickRelative } = leftover;
    const align = (tickId: number) =>
      Math.floor(tickId / tickSpacing) * tickSpacing;
    const innerTickIdX = (poolTickId: number) =>
      isInnerTickRelative
        ? align(poolTickId) + (rangeX.innerTickId + 1) * tickSpacing
        : rangeX.innerTickId;
    const innerTickIdY = (poolTickId: number) =>
      isInnerTickRelative
        ? align(poolTickId) - rangeY.innerTickId * tickSpacing
        : rangeY.innerTickId;
    const lowestPoolTickId = currentTickId - maxTickSlippage;
    const highestPoolTickId = currentTickId + maxTickSlippage;
    for (const innerTickId of [innerTickIdX, innerTickIdY]) {
      const lastIndex = tickIndexFromId(
        innerTickId(highestPoolTickId),
        tickSpacing,
      );
      for (
        let index = tickIndexFromId(innerTickId(lowestPoolTickId), tickSpacing);
        index <= lastIndex;
        index++
      ) {
        indexes.add(index);
      }
    }
  }

  return Promise.all(
    [...indexes]
      .sort((a, b) => a - b)
      .map(async (index) => ({
        address: await deriveTickArray(pool, index),
        role: AccountRole.WRITABLE,
      })),
  );
}

type DlmmProTransferHookParams = {
  pool: Address;
  user: Address;
  tokenXMint: Address;
  tokenYMint: Address;
  userTokenX: Address;
  userTokenY: Address;
};

type DlmmProTransferHookAccounts = {
  remainingAccounts: AccountMeta[];
  remainingAccountsInfo: DlmmProRemainingAccountsInfo;
};

// A deposit moves the token from the user to its reserve, a withdrawal moves it back, signed by
// the pool authority.
async function getTransferHookLeg(
  pool: Address,
  user: Address,
  mint: Address,
  userToken: Address,
  isDeposit: boolean,
): Promise<TransferHookLeg> {
  const reserve = await deriveReserve(mint, pool);
  return isDeposit
    ? { mint, source: userToken, destination: reserve, authority: user, user }
    : {
        mint,
        source: reserve,
        destination: userToken,
        authority: await derivePoolAuthority(),
        user,
      };
}

async function getTransferHookAccounts(
  rpc: ZapRpc,
  legX: TransferHookLeg,
  legY: TransferHookLeg,
): Promise<DlmmProTransferHookAccounts> {
  const [transferHookX, transferHookY] = await Promise.all([
    getExtraAccountMetasForTransferHook(rpc, legX),
    getExtraAccountMetasForTransferHook(rpc, legY),
  ]);

  const slices = [
    {
      accountsType: DlmmProAccountsType.TransferHookX,
      length: transferHookX.length,
    },
    {
      accountsType: DlmmProAccountsType.TransferHookY,
      length: transferHookY.length,
    },
  ].filter((slice) => slice.length > 0);

  return {
    remainingAccounts: [...transferHookX, ...transferHookY],
    remainingAccountsInfo: { slices },
  };
}

/** Returns no accounts and no slices when neither mint has a transfer hook. */
export async function getDlmmProDepositTransferHookAccounts(
  rpc: ZapRpc,
  params: DlmmProTransferHookParams,
): Promise<DlmmProTransferHookAccounts> {
  const { pool, user, tokenXMint, tokenYMint, userTokenX, userTokenY } = params;
  return getTransferHookAccounts(
    rpc,
    await getTransferHookLeg(pool, user, tokenXMint, userTokenX, true),
    await getTransferHookLeg(pool, user, tokenYMint, userTokenY, true),
  );
}

/**
 * Transfer hook accounts of a swap, which deposits its input token and withdraws its output token.
 * Returns no accounts and no slices when neither mint has a transfer hook.
 */
export async function getDlmmProSwapTransferHookAccounts(
  rpc: ZapRpc,
  params: DlmmProTransferHookParams & { swapForY: boolean },
): Promise<DlmmProTransferHookAccounts> {
  const { pool, user, tokenXMint, tokenYMint, userTokenX, userTokenY } = params;
  return getTransferHookAccounts(
    rpc,
    await getTransferHookLeg(
      pool,
      user,
      tokenXMint,
      userTokenX,
      params.swapForY,
    ),
    await getTransferHookLeg(
      pool,
      user,
      tokenYMint,
      userTokenY,
      !params.swapForY,
    ),
  );
}
