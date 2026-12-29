import {
  AccountRole,
  type AccountMeta,
  type AccountSignerMeta,
  type Address,
  type ReadonlyUint8Array,
  type TransactionSigner,
} from "@solana/kit";
import {
  CollectFeeMode,
  CpAmm,
  derivePoolAuthority,
  getSwapInstructionDataEncoder,
  type PoolState,
} from "@meteora-ag/cp-amm-sdk";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { DAMM_V2_PROGRAM_ADDRESS } from "../constants";
import type { ZapRpc } from "../types";
import { deriveDammV2EventAuthority } from "./pda";

export async function getDammV2Pool(
  rpc: ZapRpc,
  poolAddress: Address,
): Promise<PoolState> {
  const cpAmmClient = new CpAmm(rpc);
  return await cpAmmClient.fetchPoolState(poolAddress);
}

export async function getDammV2RemainingAccounts(
  poolAddress: Address,
  user: TransactionSigner,
  userInputTokenAccount: Address,
  userTokenOutAccount: Address,
  tokenAProgram: Address = TOKEN_PROGRAM_ADDRESS,
  tokenBProgram: Address = TOKEN_PROGRAM_ADDRESS,
  poolState: PoolState,
): Promise<(AccountMeta | AccountSignerMeta)[]> {
  return [
    { address: await derivePoolAuthority(), role: AccountRole.READONLY },
    { address: poolAddress, role: AccountRole.WRITABLE },
    { address: userInputTokenAccount, role: AccountRole.WRITABLE },
    { address: userTokenOutAccount, role: AccountRole.WRITABLE },
    { address: poolState.tokenAVault, role: AccountRole.WRITABLE },
    { address: poolState.tokenBVault, role: AccountRole.WRITABLE },
    { address: poolState.tokenAMint, role: AccountRole.READONLY },
    { address: poolState.tokenBMint, role: AccountRole.READONLY },
    {
      address: user.address,
      role: AccountRole.READONLY_SIGNER,
      signer: user,
    },
    { address: tokenAProgram, role: AccountRole.READONLY },
    { address: tokenBProgram, role: AccountRole.READONLY },
    // no referral token account
    { address: DAMM_V2_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    { address: await deriveDammV2EventAuthority(), role: AccountRole.READONLY },
    { address: DAMM_V2_PROGRAM_ADDRESS, role: AccountRole.READONLY },
  ];
}

/**
 * Returns true if the pool is single-sided with only tokenA
 */
export function isSingleSidedA(poolState: PoolState): boolean {
  return (
    (poolState.collectFeeMode as CollectFeeMode) !==
      CollectFeeMode.Compounding &&
    poolState.sqrtPrice === poolState.sqrtMinPrice
  );
}

/**
 * Returns true if the pool is single-sided with only tokenB
 */
export function isSingleSidedB(poolState: PoolState): boolean {
  return (
    (poolState.collectFeeMode as CollectFeeMode) !==
      CollectFeeMode.Compounding &&
    poolState.sqrtPrice === poolState.sqrtMaxPrice
  );
}

/**
 * Creates payload data for DAMM V2 swap instruction
 * @param amountIn - The input amount for the swap
 * @param minimumSwapAmountOut - The minimum amount out for the swap
 * @returns The payload data. The zap program replaces its amount in with the amount it swaps
 */
export function createDammV2SwapPayload(
  amountIn: bigint,
  minimumSwapAmountOut: bigint,
): ReadonlyUint8Array {
  return getSwapInstructionDataEncoder().encode({
    params: { amountIn, minimumAmountOut: minimumSwapAmountOut },
  });
}
