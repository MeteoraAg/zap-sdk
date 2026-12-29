import {
  address,
  appendTransactionMessageInstructions,
  assertIsSendableTransaction,
  assertIsTransactionWithBlockhashLifetime,
  compressTransactionMessageUsingAddressLookupTables,
  createKeyPairSignerFromBytes,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  isTransactionMessageWithinSizeLimit,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type AddressesByLookupTableAddress,
  type GetEpochInfoApi,
  type GetSignatureStatusesApi,
  type Instruction,
  type KeyPairSigner,
  type Rpc,
  type SendTransactionApi,
  type SimulateTransactionApi,
  type Transaction,
  type TransactionSigner,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import { readFileSync } from "fs";
import { RPC_URL } from "./constants";

// https://jito-foundation.gitbook.io/mev/mev-payment-and-distribution/on-chain-addresses
const JITO_TIP_ACCOUNT = address(
  "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
);

// Loads a signer from the Solana CLI keypair JSON file whose path is stored in the given env var
export async function loadKeypairFromEnv(
  envVar: string = "SECRET_KEY_PATH",
): Promise<KeyPairSigner> {
  const keypairPath = process.env[envVar];
  if (!keypairPath) {
    throw new Error(
      `${envVar} is not set. Set it to the path of a Solana keypair JSON file.`,
    );
  }
  const secretKey = JSON.parse(readFileSync(keypairPath, "utf-8"));
  return createKeyPairSignerFromBytes(Uint8Array.from(secretKey));
}

export function createJitoTipIx({
  payer,
  lamports,
}: {
  payer: TransactionSigner;
  lamports: string;
}) {
  return getTransferSolInstruction({
    source: payer,
    destination: JITO_TIP_ACCOUNT,
    amount: BigInt(lamports),
  });
}

type LatestBlockhash = Parameters<
  typeof setTransactionMessageLifetimeUsingBlockhash
>[0];

export function buildV0TransactionMessage({
  payer,
  latestBlockhash,
  instructions,
  addressesByLookupTableAddress,
  computeUnitLimit,
}: {
  payer: TransactionSigner;
  latestBlockhash: LatestBlockhash;
  instructions: Instruction[];
  addressesByLookupTableAddress: AddressesByLookupTableAddress;
  computeUnitLimit?: number;
}) {
  return pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
    (m) => setTransactionMessageComputeUnitLimit(computeUnitLimit, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
    (m) =>
      compressTransactionMessageUsingAddressLookupTables(
        m,
        addressesByLookupTableAddress,
      ),
  );
}

// Packs `instructions` in order into as few v0 transactions as fit. The Zap SDK returns its
// instructions in execution order, and any split that keeps the order is valid.
// When `computeUnitLimit` is given, every transaction starts with that compute unit limit.
export function buildV0Transactions({
  instructions,
  ...params
}: Parameters<typeof buildV0TransactionMessage>[0]) {
  const build = (batch: Instruction[]) =>
    buildV0TransactionMessage({ ...params, instructions: batch });
  const fits = (batch: Instruction[]) => {
    try {
      return isTransactionMessageWithinSizeLimit(build(batch));
    } catch {
      // Kit throws when a transaction has more than 64 accounts.
      return false;
    }
  };

  const batches: Instruction[][] = [];
  for (const instruction of instructions) {
    const current = batches[batches.length - 1];
    if (current && fits([...current, instruction])) {
      current.push(instruction);
    } else {
      batches.push([instruction]);
    }
  }

  return batches.map((batch) => {
    if (!fits(batch)) {
      throw new Error("An instruction does not fit in a v0 transaction");
    }
    return build(batch);
  });
}

export function simulateTransaction(
  rpc: Rpc<SimulateTransactionApi>,
  transaction: Transaction,
) {
  return rpc
    .simulateTransaction(getBase64EncodedWireTransaction(transaction), {
      encoding: "base64",
    })
    .send();
}

export async function sendAndConfirmTransaction(
  rpc: Rpc<GetEpochInfoApi & GetSignatureStatusesApi & SendTransactionApi>,
  transaction: Transaction,
) {
  assertIsSendableTransaction(transaction);
  assertIsTransactionWithBlockhashLifetime(transaction);
  const sendAndConfirm = sendAndConfirmTransactionFactory({
    rpc,
    rpcSubscriptions: createSolanaRpcSubscriptions(
      RPC_URL.replace(/^http/, "ws"),
    ),
  });
  await sendAndConfirm(transaction, { commitment: "confirmed" });
  return getSignatureFromTransaction(transaction);
}

interface JitoBundleResult {
  jsonrpc: string;
  result: string;
  id: number;
}

export async function sendJitoBundle(
  transactions: Transaction[],
  jitoPrivateKey: string,
) {
  const jitoBundleResult = await fetch(
    "https://mainnet.block-engine.jito.wtf/api/v1/bundles",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-jito-auth": jitoPrivateKey,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "sendBundle",
        params: [
          transactions.map((signedTx) =>
            getBase64EncodedWireTransaction(signedTx),
          ),
          { encoding: "base64" },
        ],
      }),
    },
  ).then((res) => res.json() as Promise<JitoBundleResult>);

  return jitoBundleResult;
}
