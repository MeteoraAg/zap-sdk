import {
  fetchEncodedAccount,
  type AccountMeta,
  type Address,
  type Instruction,
} from "@solana/kit";
import { NATIVE_MINT } from "@meteora-ag/dlmm";
import {
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import Decimal from "decimal.js";
import type { ZapRpc } from "../types";

export async function getTokenProgramFromMint(
  rpc: ZapRpc,
  mint: Address,
): Promise<Address> {
  if (mint === NATIVE_MINT) {
    return TOKEN_PROGRAM_ADDRESS;
  }

  try {
    const mintAccount = await fetchEncodedAccount(rpc, mint);
    if (!mintAccount.exists) {
      throw new Error(`Mint account not found: ${mint}`);
    }

    return mintAccount.programAddress === TOKEN_2022_PROGRAM_ADDRESS
      ? TOKEN_2022_PROGRAM_ADDRESS
      : TOKEN_PROGRAM_ADDRESS;
  } catch (error) {
    console.warn(
      `Failed to determine token program for ${mint}, defaulting to the SPL Token program:`,
      error,
    );
    return TOKEN_PROGRAM_ADDRESS;
  }
}

/**
 * Whether `programAddress` owns `account`. An address without an initialized account can exist too,
 * and then belongs to the System program.
 */
export async function isAccountOwnedBy(
  rpc: ZapRpc,
  account: Address,
  programAddress: Address,
): Promise<boolean> {
  const info = await fetchEncodedAccount(rpc, account);
  return info.exists && info.programAddress === programAddress;
}

export function convertLamportsToUiAmount(
  amount: Decimal,
  decimals: number,
): Decimal {
  return amount.div(Decimal.pow(10, decimals));
}

export function convertUiAmountToLamports(
  amount: Decimal,
  decimals: number,
): Decimal {
  return amount.mul(Decimal.pow(10, decimals));
}

export function withRemainingAccounts(
  instruction: Instruction,
  remainingAccounts: readonly AccountMeta[],
): Instruction {
  return {
    ...instruction,
    accounts: [...(instruction.accounts ?? []), ...remainingAccounts],
  };
}
