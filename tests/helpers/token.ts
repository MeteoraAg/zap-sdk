import {
  generateKeyPairSigner,
  lamports,
  none,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { getCreateAccountInstruction } from "@solana-program/system";
import {
  extension,
  findAssociatedTokenPda,
  getCreateAssociatedTokenInstruction,
  getInitializeMint2Instruction,
  getMintEncoder,
  getMintSize,
  getMintToInstruction,
  getPreInitializeInstructionsForMintExtensions,
  getTokenDecoder,
  getTokenSize,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  type ExtensionArgs,
} from "@solana-program/token-2022";
import { NATIVE_MINT } from "@meteora-ag/dlmm";
import { LiteSVM } from "litesvm";

import { wrapSOLInstruction } from "../../src";
import { signAndSendTransaction } from "./svm";

export const TOKEN_DECIMALS = 9;
const RAW_AMOUNT = 1_000_000_000n * 10n ** BigInt(TOKEN_DECIMALS);

export async function createToken(
  svm: LiteSVM,
  payer: KeyPairSigner,
  mintAuthority: Address,
  freezeAuthority: Address | null,
  decimals: number = TOKEN_DECIMALS,
): Promise<Address> {
  const mintKeypair = await generateKeyPairSigner();
  const space = BigInt(getMintSize());

  const createAccountIx = getCreateAccountInstruction({
    payer,
    newAccount: mintKeypair,
    space,
    lamports: svm.getRent().minimumBalance(space),
    programAddress: TOKEN_PROGRAM_ADDRESS,
  });

  const initializeMintIx = getInitializeMint2Instruction(
    {
      mint: mintKeypair.address,
      decimals,
      mintAuthority,
      freezeAuthority,
    },
    { programAddress: TOKEN_PROGRAM_ADDRESS },
  );

  await signAndSendTransaction(svm, [createAccountIx, initializeMintIx], payer);

  return mintKeypair.address;
}

// A Token 2022 mint whose transfers call `hookProgram`.
export const createTransferHookToken = (
  svm: LiteSVM,
  mintAuthority: KeyPairSigner,
  hookProgram: Address,
) =>
  createToken2022(svm, mintAuthority, [
    extension("TransferHook", {
      authority: mintAuthority.address,
      programId: hookProgram,
    }),
  ]);

// A Token 2022 mint whose transfers withhold `feeBps`.
export function createTransferFeeToken(
  svm: LiteSVM,
  mintAuthority: KeyPairSigner,
  feeBps: number,
) {
  const fee = {
    epoch: 0n,
    maximumFee: 2n ** 64n - 1n,
    transferFeeBasisPoints: feeBps,
  };
  return createToken2022(svm, mintAuthority, [
    extension("TransferFeeConfig", {
      transferFeeConfigAuthority: mintAuthority.address,
      withdrawWithheldAuthority: mintAuthority.address,
      withheldAmount: 0n,
      olderTransferFee: fee,
      newerTransferFee: fee,
    }),
  ]);
}

async function createToken2022(
  svm: LiteSVM,
  mintAuthority: KeyPairSigner,
  extensions: ExtensionArgs[],
): Promise<Address> {
  const mint = await generateKeyPairSigner();
  const space = BigInt(getMintSize(extensions));

  await signAndSendTransaction(
    svm,
    [
      getCreateAccountInstruction({
        payer: mintAuthority,
        newAccount: mint,
        space,
        lamports: svm.getRent().minimumBalance(space),
        programAddress: TOKEN_2022_PROGRAM_ADDRESS,
      }),
      ...getPreInitializeInstructionsForMintExtensions(
        mint.address,
        extensions,
      ),
      getInitializeMint2Instruction({
        mint: mint.address,
        decimals: TOKEN_DECIMALS,
        mintAuthority: mintAuthority.address,
        freezeAuthority: null,
      }),
    ],
    mintAuthority,
  );

  return mint.address;
}

export async function getAssociatedTokenAddress(
  mint: Address,
  owner: Address,
  tokenProgram: Address = TOKEN_PROGRAM_ADDRESS,
): Promise<Address> {
  const [ata] = await findAssociatedTokenPda({ mint, owner, tokenProgram });
  return ata;
}

export async function mintToken(
  svm: LiteSVM,
  payer: KeyPairSigner,
  mint: Address,
  mintAuthority: KeyPairSigner,
  toWallet: Address,
  tokenProgram: Address = TOKEN_PROGRAM_ADDRESS,
): Promise<void> {
  const destination = await getOrCreateAta(
    svm,
    payer,
    mint,
    toWallet,
    tokenProgram,
  );

  const mintIx = getMintToInstruction(
    { mint, token: destination, mintAuthority, amount: RAW_AMOUNT },
    { programAddress: tokenProgram },
  );

  await signAndSendTransaction(svm, [mintIx], payer);
}

export async function getOrCreateAta(
  svm: LiteSVM,
  payer: KeyPairSigner,
  mint: Address,
  owner: Address,
  tokenProgram: Address,
): Promise<Address> {
  const ataKey = await getAssociatedTokenAddress(mint, owner, tokenProgram);

  if (!svm.getAccount(ataKey).exists) {
    const createAtaIx = getCreateAssociatedTokenInstruction({
      payer,
      ata: ataKey,
      owner,
      mint,
      tokenProgram,
    });
    await signAndSendTransaction(svm, [createAtaIx], payer);
  }

  return ataKey;
}

export function getTokenBalance(svm: LiteSVM, tokenAccount: Address): bigint {
  const account = svm.getAccount(tokenAccount);
  if (!account.exists) {
    return 0n;
  }
  return getTokenDecoder().decode(account.data.subarray(0, getTokenSize()))
    .amount;
}

export function getTokenProgram(svm: LiteSVM, tokenMint: Address): Address {
  const account = svm.getAccount(tokenMint);
  if (!account.exists) {
    throw new Error(`Mint account not found: ${tokenMint}`);
  }
  return account.programAddress;
}

// LiteSVM starts without the wrapped SOL mint, so write it in the layout the token program expects.
export function createNativeMint(svm: LiteSVM): void {
  const data = getMintEncoder().encode({
    mintAuthority: none(),
    supply: 0n,
    decimals: 9,
    isInitialized: true,
    freezeAuthority: none(),
    extensions: none(),
  });
  const space = BigInt(data.length);
  svm.setAccount({
    address: NATIVE_MINT,
    data,
    executable: false,
    lamports: lamports(svm.minimumBalanceForRentExemption(space)),
    programAddress: TOKEN_PROGRAM_ADDRESS,
    space,
  });
}

export async function wrapSol(
  svm: LiteSVM,
  owner: KeyPairSigner,
  amount: bigint,
): Promise<void> {
  const wrapSolAccount = await getOrCreateAta(
    svm,
    owner,
    NATIVE_MINT,
    owner.address,
    TOKEN_PROGRAM_ADDRESS,
  );
  await signAndSendTransaction(
    svm,
    wrapSOLInstruction(owner, wrapSolAccount, amount),
    owner,
  );
}
