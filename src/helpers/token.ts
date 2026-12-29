import {
  AccountRole,
  fetchEncodedAccount,
  type Address,
  type EncodedAccount,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { NATIVE_MINT } from "@meteora-ag/dlmm";
import {
  getTransferSolInstruction,
  SYSTEM_PROGRAM_ADDRESS,
} from "@solana-program/system";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  CLOSE_ACCOUNT_DISCRIMINATOR,
  findAssociatedTokenPda,
  getCloseAccountInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  getMultisigSize,
  getSyncNativeInstructionDataEncoder,
  getTokenDecoder,
  getTokenSize,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import type { ZapRpc } from "../types";

/**
 * The owner's associated token account and a `CreateIdempotent` instruction for it, which succeeds
 * whether or not the account already exists.
 * @param tokenMint - The mint of the token
 * @param owner - The owner of the token account
 * @param payer - The payer of its creation
 * @param tokenProgram - The token program of the mint
 * @returns The token account and its create instruction
 */
export async function getOrCreateATAInstruction(
  tokenMint: Address,
  owner: Address,
  payer: TransactionSigner,
  tokenProgram: Address,
): Promise<{ ataPubkey: Address; ix: Instruction }> {
  const [ataPubkey] = await findAssociatedTokenPda({
    mint: tokenMint,
    owner,
    tokenProgram,
  });

  const ix = getCreateAssociatedTokenIdempotentInstruction({
    payer,
    ata: ataPubkey,
    owner,
    mint: tokenMint,
    tokenProgram,
  });
  return { ataPubkey, ix };
}

/**
 * Unwrap SOL instruction
 * @param owner - The owner of the SOL
 * @param receiver - The receiver of the SOL
 * @returns The unwrap SOL instruction
 */
export async function unwrapSOLInstruction(
  owner: TransactionSigner,
  receiver: Address = owner.address,
): Promise<Instruction> {
  const [wSolATAAccount] = await findAssociatedTokenPda({
    mint: NATIVE_MINT,
    owner: owner.address,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  return getCloseAccountInstruction(
    { account: wSolATAAccount, destination: receiver, owner },
    { programAddress: TOKEN_PROGRAM_ADDRESS },
  );
}

/**
 * Raw token amount in `tokenAccount`.
 * A missing account is 0. So is an uninitialized associated token account, except wrapped SOL,
 * which keeps the lamports above rent. Any other account that is not a token account throws.
 * @param rpc - The RPC
 * @param tokenAccount - The token account address
 * @param ata - Mint, owner and token program, when `tokenAccount` may not be initialized yet
 * @returns The raw token amount
 */
export async function getTokenAccountBalance(
  rpc: ZapRpc,
  tokenAccount: Address,
  ata?: {
    mint: Address;
    owner: Address;
    tokenProgram: Address;
  },
): Promise<bigint> {
  const account = await fetchEncodedAccount(rpc, tokenAccount);
  if (!account.exists) {
    return 0n;
  }

  if (isTokenAccount(account)) {
    // The decoder throws on a Token 2022 extension it does not know, so it gets the base layout only.
    return getTokenDecoder().decode(account.data.subarray(0, getTokenSize()))
      .amount;
  }

  if (ata && (await isUninitializedAta(account, ata))) {
    if (ata.mint !== NATIVE_MINT) {
      return 0n;
    }
    const rent = await rpc
      .getMinimumBalanceForRentExemption(BigInt(getTokenSize()))
      .send();
    return account.lamports > rent ? account.lamports - rent : 0n;
  }

  throw new Error(`Could not read token account ${tokenAccount}`);
}

const ACCOUNT_TYPE_TOKEN = 2;

// A token account is the base layout alone or, with Token 2022 extensions, the base layout
// followed by the account type.
function isTokenAccount({ data, programAddress }: EncodedAccount): boolean {
  if (
    programAddress !== TOKEN_PROGRAM_ADDRESS &&
    programAddress !== TOKEN_2022_PROGRAM_ADDRESS
  ) {
    return false;
  }
  return (
    data.length === getTokenSize() ||
    (data.length !== getMultisigSize() &&
      data[getTokenSize()] === ACCOUNT_TYPE_TOKEN)
  );
}

async function isUninitializedAta(
  account: EncodedAccount,
  ata: {
    mint: Address;
    owner: Address;
    tokenProgram: Address;
  },
): Promise<boolean> {
  if (
    account.programAddress !== SYSTEM_PROGRAM_ADDRESS ||
    account.data.length !== 0
  ) {
    return false;
  }
  const [ataAddress] = await findAssociatedTokenPda(ata);
  return ataAddress === account.address;
}

/**
 * Wrap SOL instruction
 * @param from - The from address
 * @param to - The to address
 * @param amount - The amount to wrap
 * @param tokenProgram - The token program to use (defaults to the SPL Token program)
 * @returns The wrap SOL instruction
 */
export function wrapSOLInstruction(
  from: TransactionSigner,
  to: Address,
  amount: bigint,
  tokenProgram: Address = TOKEN_PROGRAM_ADDRESS,
): Instruction[] {
  return [
    getTransferSolInstruction({ source: from, destination: to, amount }),
    // The client's SyncNative builder adds the rent sysvar, which the SPL Token program does not read.
    {
      programAddress: tokenProgram,
      accounts: [{ address: to, role: AccountRole.WRITABLE }],
      data: getSyncNativeInstructionDataEncoder().encode({}),
    },
  ];
}

/**
 * Filters out SPL Token CloseAccount instructions from a list of instructions.
 * helpful when building transactions that need to keep temporary token accounts open
 * @param instructions - Array of transaction instructions to filter
 * @returns Filtered array with CloseAccount instructions removed
 */
export function filterOutCloseSplTokenAccountInstructions(
  instructions: Instruction[],
): Instruction[] {
  return instructions.filter(
    (ix) =>
      ix.programAddress !== TOKEN_PROGRAM_ADDRESS ||
      ix.data?.[0] !== CLOSE_ACCOUNT_DISCRIMINATOR,
  );
}

/**
 * The user's associated token account for each token, and a `CreateIdempotent` instruction for each,
 * paid by the user. The instructions succeed whether or not the accounts already exist.
 * @param user - The owner of the token accounts and the payer of their creation
 * @param tokens - The mint and token program of each token
 * @returns The token accounts and their create instructions, both in the order of `tokens`
 */
export async function getCreateAtaInstructions(
  user: TransactionSigner,
  tokens: { mint: Address; tokenProgram: Address }[],
): Promise<{ tokenAccounts: Address[]; instructions: Instruction[] }> {
  const atas = await Promise.all(
    tokens.map(({ mint, tokenProgram }) =>
      getOrCreateATAInstruction(mint, user.address, user, tokenProgram),
    ),
  );
  return {
    tokenAccounts: atas.map(({ ataPubkey }) => ataPubkey),
    instructions: atas.map(({ ix }) => ix),
  };
}

/**
 * Whether `ix` is an associated token program `Create` or `CreateIdempotent` instruction.
 * `Create` has empty data or data `0`, and `CreateIdempotent` has data `1`.
 */
export function isCreateAtaInstruction(ix: Instruction): boolean {
  return (
    ix.programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS &&
    (!ix.data?.length || ix.data[0] === 0 || ix.data[0] === 1)
  );
}

/**
 * Removes repeated associated token account create instructions, keeping the first one for each
 * token account (`accounts[1]`). Other instructions are kept in place.
 * Use it only on setup instructions that run before anything closes a token account, because a
 * closed account would need its later create instruction.
 * @param instructions - Setup instructions, such as the zap's token account creation followed by the Jupiter swap's
 * @returns The instructions with each token account created once
 */
export function dedupeCreateAtaInstructions(
  instructions: Instruction[],
): Instruction[] {
  const createdAccounts = new Set<Address>();
  return instructions.filter((ix) => {
    const account = ix.accounts?.[1]?.address;
    if (!account || !isCreateAtaInstruction(ix)) {
      return true;
    }
    if (createdAccounts.has(account)) {
      return false;
    }
    createdAccounts.add(account);
    return true;
  });
}
