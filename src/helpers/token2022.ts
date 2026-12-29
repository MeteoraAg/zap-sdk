import {
  fetchEncodedAccount,
  type AccountMeta,
  type Address,
} from "@solana/kit";
import { getExtraAccountMetasForTransferHook as getExtraAccountMetas } from "@meteora-ag/dlmm";
import type { ZapRpc } from "../types";

export async function getExtraAccountMetasForTransferHook(
  rpc: ZapRpc,
  mint: Address,
): Promise<AccountMeta[]> {
  const account = await fetchEncodedAccount(rpc, mint);
  return account.exists ? getExtraAccountMetas(rpc, mint, account) : [];
}
