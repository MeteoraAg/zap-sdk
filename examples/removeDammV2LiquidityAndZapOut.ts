import {
  address,
  createSolanaRpc,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
} from "@solana/kit";
import { Zap } from "../src/zap";
import { getJupiterQuote, getJupiterSwapInstruction } from "../src/helpers";
import {
  CpAmm,
  CollectFeeMode,
  getAmountAFromLiquidityDelta,
  getAmountBFromLiquidityDelta,
  getTokenDecimals,
  getTokenProgram,
  Rounding,
} from "@meteora-ag/cp-amm-sdk";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { JUPITER_API_URL, JUPITER_API_KEY, RPC_URL } from "./constants";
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

  const poolAddress = address("7ccKzmrXBpFHwyZGPqPuKL6bEyWAETSnHwnWe3jEneVc");

  const zap = new Zap(rpc, {
    jupiterApiUrl: JUPITER_API_URL,
    jupiterApiKey: JUPITER_API_KEY,
  });
  const cpAmm = new CpAmm(rpc);

  try {
    const [poolState, position, currentSlot] = await Promise.all([
      cpAmm.fetchPoolState(poolAddress),
      cpAmm.getUserPositionByPool(poolAddress, wallet.address),
      rpc.getSlot().send(),
    ]);

    const currentTime = await rpc.getBlockTime(currentSlot).send();

    const liquidityDelta = position[0].positionState.unlockedLiquidity;

    const collectFeeMode = poolState.collectFeeMode as CollectFeeMode;

    const amountARemoved = getAmountAFromLiquidityDelta(
      poolState.sqrtPrice,
      poolState.sqrtMaxPrice,
      liquidityDelta,
      Rounding.Down,
      collectFeeMode,
      poolState.tokenAAmount,
      poolState.liquidity,
    );

    const amountBRemoved = getAmountBFromLiquidityDelta(
      poolState.sqrtMinPrice,
      poolState.sqrtPrice,
      liquidityDelta,
      Rounding.Down,
      collectFeeMode,
      poolState.tokenBAmount,
      poolState.liquidity,
    );

    console.log({
      amountARemoved: amountARemoved.toString(),
      amountBRemoved: amountBRemoved.toString(),
    });

    const instructions: Instruction[] = [];

    const removeLiquidityTx = await cpAmm.removeLiquidity({
      owner: wallet,
      pool: poolAddress,
      position: position[0].position,
      positionNftAccount: position[0].positionNftAccount,
      liquidityDelta,
      tokenAAmountThreshold: 0n,
      tokenBAmountThreshold: 0n,
      tokenAMint: poolState.tokenAMint,
      tokenBMint: poolState.tokenBMint,
      tokenAVault: poolState.tokenAVault,
      tokenBVault: poolState.tokenBVault,
      tokenAProgram: getTokenProgram(poolState.tokenAFlag),
      tokenBProgram: getTokenProgram(poolState.tokenBFlag),
      vestings: [],
      currentPoint: currentTime ?? 0n,
    });

    instructions.push(...removeLiquidityTx.instructions);

    let inputTokenProgram: Address = TOKEN_PROGRAM_ADDRESS;
    let outputTokenProgram: Address = TOKEN_PROGRAM_ADDRESS;

    if (poolState.tokenAMint === inputMint) {
      inputTokenProgram = getTokenProgram(poolState.tokenAFlag);
      outputTokenProgram = getTokenProgram(poolState.tokenBFlag);
    } else {
      inputTokenProgram = getTokenProgram(poolState.tokenBFlag);
      outputTokenProgram = getTokenProgram(poolState.tokenAFlag);
    }

    console.log("Fetching quotes from DAMM v2 and Jupiter...");

    const tokenADecimal = await getTokenDecimals(rpc, poolState.tokenAMint);

    const tokenBDecimal = await getTokenDecimals(rpc, poolState.tokenBMint);

    const [dammV2Quote, jupiterQuote] = await Promise.allSettled([
      cpAmm.getQuote({
        inAmount: amountARemoved,
        inputTokenMint: inputMint,
        slippage: 50,
        poolState: poolState,
        currentTime: currentTime ?? 0n,
        currentSlot,
        tokenADecimal,
        tokenBDecimal,
      }),
      getJupiterQuote(
        {
          inputMint: inputMint,
          outputMint: outputMint,
          amount: amountARemoved,
          user: wallet.address,
          queryParams: { maxAccounts: 50, slippageBps: 50 },
        },
        {
          jupiterApiUrl: JUPITER_API_URL,
          jupiterApiKey: JUPITER_API_KEY,
        },
      ),
    ]);

    const quotes = {
      dammV2: dammV2Quote.status === "fulfilled" ? dammV2Quote.value : null,
      jupiter: jupiterQuote.status === "fulfilled" ? jupiterQuote.value : null,
    };

    if (quotes.dammV2) {
      console.log("DAMM v2 quote:", quotes.dammV2.swapOutAmount.toString());
    } else {
      console.log(
        "DAMM v2 quote failed:",
        dammV2Quote.status === "rejected"
          ? dammV2Quote.reason
          : "Unknown error",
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

    if (quotes.dammV2) {
      bestQuoteValue = quotes.dammV2.swapOutAmount;
      bestProtocol = "dammV2";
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

    if (bestProtocol === "dammV2") {
      zapOutTx = await zap.zapOutThroughDammV2({
        user: wallet,
        poolAddress,
        inputMint,
        outputMint,
        inputTokenProgram,
        outputTokenProgram,
        amountIn: amountARemoved,
        minimumSwapAmountOut: 0n,
        maxSwapAmount: amountARemoved,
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
