import {
  address,
  createSolanaRpc,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
} from "@solana/kit";
import { Zap } from "../src/zap";
import { NATIVE_MINT } from "@meteora-ag/dlmm";
import {
  findAssociatedTokenPda,
  getTransferCheckedInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import { getTokenProgramFromMint, wrapSOLInstruction } from "../src/helpers";
import { JUPITER_API_KEY, JUPITER_API_URL, RPC_URL } from "./constants";
import {
  buildV0TransactionMessage,
  loadKeypairFromEnv,
  sendAndConfirmTransaction,
  simulateTransaction,
} from "./helpers";

async function main() {
  const rpc = createSolanaRpc(RPC_URL);

  const wallet = await loadKeypairFromEnv();
  console.log(`Using wallet: ${wallet.address}`);

  const anotherWallet = await loadKeypairFromEnv("ANOTHER_SECRET_KEY_PATH");
  console.log(`Using another wallet: ${anotherWallet.address}`);

  const zap = new Zap(rpc, {
    jupiterApiUrl: JUPITER_API_URL,
    jupiterApiKey: JUPITER_API_KEY,
  });

  const inputMint: Address = address(
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  );
  const outputMint = address("So11111111111111111111111111111111111111112");
  // a DLMM Pro pool of the two tokens
  const poolAddress = address(process.env.DLMM_PRO_POOL!);

  const swapAmount = 1_000_000n;

  try {
    const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();

    const inputTokenProgram = await getTokenProgramFromMint(rpc, inputMint);

    const outputTokenProgram = await getTokenProgramFromMint(rpc, outputMint);

    const [inputTokenAccount] = await findAssociatedTokenPda({
      mint: inputMint,
      owner: wallet.address,
      tokenProgram: inputTokenProgram,
    });

    const instructions: Instruction[] = [];

    // simulate action (can be claim fee or remove liquidity etc.)
    if (inputMint !== NATIVE_MINT) {
      const [sourceTokenAccount] = await findAssociatedTokenPda({
        mint: inputMint,
        owner: anotherWallet.address,
        tokenProgram: inputTokenProgram,
      });

      const transferIx = getTransferCheckedInstruction(
        {
          source: sourceTokenAccount,
          mint: inputMint,
          destination: inputTokenAccount,
          authority: anotherWallet,
          amount: swapAmount,
          decimals: 6,
        },
        { programAddress: inputTokenProgram },
      );

      instructions.push(transferIx);
    } else {
      const wrapInstructions = wrapSOLInstruction(
        wallet,
        inputTokenAccount,
        swapAmount,
        TOKEN_PROGRAM_ADDRESS,
      );

      instructions.push(...wrapInstructions);
    }

    const zapOutTx = await zap.zapOutThroughDlmmPro({
      user: wallet,
      poolAddress,
      inputMint,
      outputMint,
      inputTokenProgram,
      outputTokenProgram,
      amountIn: swapAmount,
      minimumSwapAmountOut: 0n,
      maxSwapAmount: swapAmount,
      percentageToZapOut: 100,
    });

    const versionedTransaction = await signTransactionMessageWithSigners(
      buildV0TransactionMessage({
        payer: wallet,
        latestBlockhash,
        instructions: [...instructions, ...zapOutTx.instructions],
        addressesByLookupTableAddress: zapOutTx.addressesByLookupTableAddress,
      }),
    );

    const simulate = await simulateTransaction(rpc, versionedTransaction);
    console.log(simulate.value.logs);

    console.log("Sending zap transaction...");
    const signature = await sendAndConfirmTransaction(
      rpc,
      versionedTransaction,
    );

    console.log(`Zap transaction sent: ${signature}`);
  } catch (error) {
    console.error(error);
  }
}

main().catch(console.error);
