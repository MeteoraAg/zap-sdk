import { AccountMeta, Connection, PublicKey } from "@solana/web3.js";
import { getExtraAccountMetasForTransferHook as getExtraAccountMetas } from "@meteora-ag/dlmm";

export async function getExtraAccountMetasForTransferHook(
  connection: Connection,
  mint: PublicKey,
): Promise<AccountMeta[]> {
  const account = await connection.getAccountInfo(mint);
  return account ? getExtraAccountMetas(connection, mint, account) : [];
}
