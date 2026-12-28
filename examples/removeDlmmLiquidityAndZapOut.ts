import {
  address,
  createSolanaRpc,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
} from "@solana/kit";
import { Zap } from "../src/zap";
import { getJupiterQuote, getJupiterSwapInstruction } from "../src/helpers";
import DLMM, { getTokenProgramId } from "@meteora-ag/dlmm";
import { DLMM_PROGRAM_ADDRESS } from "../src";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token-2022";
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

  const inputMint = address("BFgdzMkTPdKKJeTipv2njtDEwhKxkgFueJQfJGt1jups");
  const outputMint = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

  const lbPairAddress = address("FXtA1E2VCBZvbRLHnUeYPW7TZuNF8AqyN11PGsjhG26i");

  const zap = new Zap(rpc, {
    jupiterApiUrl: JUPITER_API_URL,
    jupiterApiKey: JUPITER_API_KEY,
  });
  const dlmm = await DLMM.create(rpc, lbPairAddress, {
    cluster: "mainnet-beta",
    programAddress: DLMM_PROGRAM_ADDRESS,
  });

  try {
    const { userPositions } = await dlmm.getPositionsByUserAndLbPair(
      wallet.address,
    );

    if (userPositions.length === 0) {
      throw new Error("No positions found for this user");
    }

    let totalAmountXRemoved = 0n;
    let totalAmountYRemoved = 0n;

    for (const { positionData } of userPositions) {
      for (const binData of positionData.positionBinData) {
        totalAmountXRemoved += BigInt(binData.positionXAmount);
        totalAmountYRemoved += BigInt(binData.positionYAmount);
      }
    }

    const amountXRemoved = (totalAmountXRemoved * 1n) / 100n;

    console.log({
      amountXRemoved: amountXRemoved.toString(),
      amountYRemoved: ((totalAmountYRemoved * 1n) / 100n).toString(),
      totalAmountX: totalAmountXRemoved.toString(),
      totalAmountY: totalAmountYRemoved.toString(),
    });

    const removeLiquidityTxs = await Promise.all(
      userPositions.map(({ publicKey, positionData }) => {
        const binIdsToRemove = positionData.positionBinData.map(
          (bin) => bin.binId,
        );
        return dlmm.removeLiquidity({
          position: publicKey,
          user: wallet,
          fromBinId: binIdsToRemove[0],
          toBinId: binIdsToRemove[binIdsToRemove.length - 1],
          bps: 1 * 100, // Remove 1% of liquidity
          shouldClaimAndClose: true,
        });
      }),
    );

    const instructions: Instruction[] = [];

    removeLiquidityTxs.forEach((txs) => {
      instructions.push(...txs.flatMap((tx) => tx.instructions));
    });

    let inputTokenProgram: Address = TOKEN_PROGRAM_ADDRESS;
    let outputTokenProgram: Address = TOKEN_PROGRAM_ADDRESS;

    if (dlmm.lbPair.tokenXMint === inputMint) {
      const tokenPrograms = getTokenProgramId(dlmm.lbPair);
      inputTokenProgram = tokenPrograms.tokenXProgram;
      outputTokenProgram = tokenPrograms.tokenYProgram;
    } else {
      const tokenPrograms = getTokenProgramId(dlmm.lbPair);
      inputTokenProgram = tokenPrograms.tokenYProgram;
      outputTokenProgram = tokenPrograms.tokenXProgram;
    }

    console.log("Fetching quotes from DLMM and Jupiter...");
    const [dlmmQuote, jupiterQuote] = await Promise.allSettled([
      dlmm
        .getBinArrayForSwap(true, 5)
        .then((binArrays) =>
          dlmm.swapQuote(amountXRemoved, true, 50, binArrays),
        ),
      getJupiterQuote(
        {
          inputMint: inputMint,
          outputMint: outputMint,
          amount: amountXRemoved,
          user: wallet.address,
          queryParams: { maxAccounts: 50, slippageBps: 20 },
        },
        {
          jupiterApiUrl: JUPITER_API_URL,
          jupiterApiKey: JUPITER_API_KEY,
        },
      ),
    ]);

    const quotes = {
      dlmm: dlmmQuote.status === "fulfilled" ? dlmmQuote.value : null,
      jupiter: jupiterQuote.status === "fulfilled" ? jupiterQuote.value : null,
    };

    if (quotes.dlmm) {
      console.log("DLMM quote:", quotes.dlmm.outAmount.toString());
    } else {
      console.log(
        "DLMM quote failed:",
        dlmmQuote.status === "rejected" ? dlmmQuote.reason : "Unknown error",
      );
    }

    if (quotes.jupiter) {
      console.log("Jupiter quote:", quotes.jupiter.outAmount.toString());
    } else {
      console.log(
        "Jupiter quote failed:",
        jupiterQuote.status === "rejected"
          ? jupiterQuote.reason
          : "Unknown error",
      );
    }

    let bestQuoteValue: bigint | null = null;
    let bestProtocol: string | null = null;

    if (quotes.dlmm) {
      bestQuoteValue = quotes.dlmm.outAmount;
      bestProtocol = "dlmm";
    }

    if (quotes.jupiter?.outAmount) {
      const jupiterAmount = BigInt(quotes.jupiter.outAmount);
      if (bestQuoteValue === null || jupiterAmount > bestQuoteValue) {
        bestQuoteValue = jupiterAmount;
        bestProtocol = "jupiter";
      }
    }

    if (!bestProtocol || bestQuoteValue === null) {
      throw new Error("No valid quotes obtained from any protocol");
    }

    console.log(
      `Best protocol: ${bestProtocol} with quote:`,
      bestQuoteValue.toString(),
    );

    let zapOutTx;

    if (bestProtocol === "dlmm") {
      zapOutTx = await zap.zapOutThroughDlmm({
        user: wallet,
        lbPairAddress,
        inputMint,
        outputMint,
        inputTokenProgram,
        outputTokenProgram,
        amountIn: amountXRemoved,
        minimumSwapAmountOut: 0n,
        maxSwapAmount: amountXRemoved,
        percentageToZapOut: 100,
      });
    } else if (bestProtocol === "jupiter" && quotes.jupiter) {
      const swapInstructionResponse = await getJupiterSwapInstruction(
        wallet.address,
        quotes.jupiter,
        {
          jupiterApiUrl: JUPITER_API_URL,
          jupiterApiKey: JUPITER_API_KEY,
        },
      );

      zapOutTx = await zap.zapOutThroughJupiter({
        user: wallet,
        inputMint,
        outputMint,
        inputTokenProgram,
        outputTokenProgram,
        jupiterSwapResponse: swapInstructionResponse,
        maxSwapAmount: BigInt(quotes.jupiter.inAmount),
        percentageToZapOut: 100,
      });
    } else {
      throw new Error(`Invalid protocol selected: ${bestProtocol}`);
    }

    const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();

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
