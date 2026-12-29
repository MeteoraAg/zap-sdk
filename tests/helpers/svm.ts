import {
  appendTransactionMessageInstructions,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  generateKeyPairSigner,
  isTransactionMessageWithinSizeLimit,
  lamports,
  pipe,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type AddressesByLookupTableAddress,
  type Instruction,
  type KeyPairSigner,
  type TransactionSigner,
} from "@solana/kit";
import {
  FailedTransactionMetadata,
  LiteSVM,
  TransactionMetadata,
} from "litesvm";
import { expect } from "vitest";

import {
  DAMM_V2_PROGRAM_ADDRESS,
  DLMM_PRO_PROGRAM_ADDRESS,
  DLMM_PROGRAM_ADDRESS,
  JUP_V6_PROGRAM_ADDRESS,
  ZAP_PROGRAM_ADDRESS,
} from "../../src";

export const LAMPORTS_PER_SOL = 1_000_000_000n;

export function startSvm(): LiteSVM {
  const svm = new LiteSVM();

  svm.addProgramFromFile(ZAP_PROGRAM_ADDRESS, "tests/fixtures/zap.so");
  svm.addProgramFromFile(DAMM_V2_PROGRAM_ADDRESS, "tests/fixtures/damm_v2.so");
  svm.addProgramFromFile(JUP_V6_PROGRAM_ADDRESS, "tests/fixtures/jupiter.so");
  svm.addProgramFromFile(DLMM_PROGRAM_ADDRESS, "tests/fixtures/dlmm.so");
  svm.addProgramFromFile(
    DLMM_PRO_PROGRAM_ADDRESS,
    "tests/fixtures/dlmm_pro.so",
  );

  return svm;
}

export async function generateKpAndFund(svm: LiteSVM): Promise<KeyPairSigner> {
  const kp = await generateKeyPairSigner();
  svm.airdrop(kp.address, lamports(100n * LAMPORTS_PER_SOL));
  return kp;
}

function buildMessage(
  svm: LiteSVM,
  version: "legacy" | 0,
  instructions: readonly Instruction[],
  payer: TransactionSigner,
  computeUnitLimit?: number,
) {
  return pipe(
    createTransactionMessage({ version }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: svm.latestBlockhash(), lastValidBlockHeight: 0n },
        m,
      ),
    (m) => setTransactionMessageComputeUnitLimit(computeUnitLimit, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
}

async function send(svm: LiteSVM, message: ReturnType<typeof buildMessage>) {
  const result = svm.sendTransaction(
    await signTransactionMessageWithSigners(message),
  );
  if (result instanceof FailedTransactionMetadata) {
    console.log(result.meta().logs());
  }
  expect(result).toBeInstanceOf(TransactionMetadata);
  return result as TransactionMetadata;
}

export function signAndSendTransaction(
  svm: LiteSVM,
  instructions: readonly Instruction[],
  payer: TransactionSigner,
  computeUnitLimit?: number,
): Promise<TransactionMetadata> {
  return send(
    svm,
    buildMessage(svm, "legacy", instructions, payer, computeUnitLimit),
  );
}

// Sends `instructions` in one legacy transaction and expects it to fail with the Anchor error
// `errorName`.
export async function expectAnchorError(
  svm: LiteSVM,
  instructions: readonly Instruction[],
  payer: TransactionSigner,
  errorName: string,
): Promise<void> {
  const result = svm.sendTransaction(
    await signTransactionMessageWithSigners(
      buildMessage(svm, "legacy", instructions, payer),
    ),
  );
  expect(result).toBeInstanceOf(FailedTransactionMetadata);
  expect(
    (result as FailedTransactionMetadata).meta().logs().join("\n"),
  ).toContain(`Error Code: ${errorName}.`);
}

// Packs `instructions` in order into as few messages as fit, the way a client would.
function packInstructions(
  instructions: readonly Instruction[],
  build: (batch: Instruction[]) => ReturnType<typeof buildMessage>,
): ReturnType<typeof buildMessage>[] {
  const batches: Instruction[][] = [];
  for (const instruction of instructions) {
    const current = batches[batches.length - 1];
    if (
      current &&
      isTransactionMessageWithinSizeLimit(build([...current, instruction]))
    ) {
      current.push(instruction);
    } else {
      batches.push([instruction]);
    }
  }
  return batches.map(build);
}

// Packs `instructions` into as few legacy transactions as fit and sends them one after another.
// `computeUnitLimit`, when given, is set on every transaction.
export async function sendInstructions(
  svm: LiteSVM,
  instructions: readonly Instruction[],
  payer: TransactionSigner,
  computeUnitLimit?: number,
): Promise<void> {
  const messages = packInstructions(instructions, (batch) =>
    buildMessage(svm, "legacy", batch, payer, computeUnitLimit),
  );
  for (const message of messages) {
    await send(svm, message);
  }
}

// Same packing as `sendInstructions`, but compiles v0 transactions with the given lookup tables.
export async function sendV0Instructions(
  svm: LiteSVM,
  instructions: readonly Instruction[],
  addressesByLookupTableAddress: AddressesByLookupTableAddress,
  payer: TransactionSigner,
  computeUnitLimit?: number,
): Promise<void> {
  const messages = packInstructions(instructions, (batch) =>
    compressTransactionMessageUsingAddressLookupTables(
      buildMessage(svm, 0, batch, payer, computeUnitLimit) as Extract<
        ReturnType<typeof buildMessage>,
        { version: 0 }
      >,
      addressesByLookupTableAddress,
    ),
  );
  for (const message of messages) {
    await send(svm, message);
  }
}
