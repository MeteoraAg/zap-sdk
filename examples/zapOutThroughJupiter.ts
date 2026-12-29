import {
  address,
  createSolanaRpc,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
} from "@solana/kit";
import { Zap } from "../src/zap";
import {
  getJupiterQuote,
  getJupiterSwapInstruction,
  getTokenProgramFromMint,
  wrapSOLInstruction,
} from "../src/helpers";
import { NATIVE_MINT } from "@meteora-ag/dlmm";
import {
  findAssociatedTokenPda,
  getTransferCheckedInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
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

  const swapAmount = 1_000_000n;

  try {
    console.log("Getting quote from Jupiter API...");
    const quoteResponse = await getJupiterQuote(
      {
        inputMint,
        outputMint,
        amount: swapAmount,
        user: wallet.address,
        queryParams: { maxAccounts: 40, slippageBps: 50 },
      },
      {
        jupiterApiUrl: JUPITER_API_URL,
        jupiterApiKey: JUPITER_API_KEY,
      },
    );
    if (!quoteResponse) {
      throw new Error("Failed to get Jupiter quote");
    }

    console.log("Getting swap instruction from Jupiter API...");
    const swapInstructionResponse = await getJupiterSwapInstruction(
      wallet.address,
      quoteResponse,
      {
        jupiterApiUrl: JUPITER_API_URL,
        jupiterApiKey: JUPITER_API_KEY,
      },
    );
    // console.log(swapInstructionResponse);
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

    const zapOutTx = await zap.zapOutThroughJupiter({
      user: wallet,
      inputMint,
      outputMint,
      inputTokenProgram,
      outputTokenProgram,
      jupiterSwapResponse: swapInstructionResponse,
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
