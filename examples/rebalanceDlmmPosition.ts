import {
  address,
  createSolanaRpc,
  generateKeyPairSigner,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import DLMM, { StrategyType } from "@meteora-ag/dlmm";
import { estimateDlmmRebalanceSwap, Zap } from "../src";
import Decimal from "decimal.js";
import {
  buildV0TransactionMessage,
  buildV0Transactions,
  createJitoTipIx,
  loadKeypairFromEnv,
  sendAndConfirmTransaction,
  sendJitoBundle,
} from "./helpers";
import { JUPITER_API_KEY, JUPITER_API_URL, RPC_URL } from "./constants";

const JITO_PRIVATE_KEY = process.env.JITO_PRIVATE_KEY!;

const SWAP_SLIPPAGE_BPS = 1.5 * 100;

async function main() {
  const rpc = createSolanaRpc(RPC_URL);
  const user = await loadKeypairFromEnv();
  // MET-SOL (x = MET, y = SOL)
  const dlmmPool = address("AsSyvUnbfaZJPRrNh3kUuvZTeHKoMVWEoHz86f4Q5D9x");
  const binDelta = 34;

  // Create a SOL-only position in the active bin and the bins below it. The DLMM SDK wraps the SOL.
  // Unlike the DAMM v2 zap in, this cannot share a bundle with the rebalance, because the rebalance
  // reads the position's token amounts from the chain when it is built.
  const dlmm = await DLMM.create(rpc, dlmmPool);
  const activeBin = await dlmm.getActiveBin();
  const amountToAddLiquidity = BigInt(0.1 * 10 ** 9); // 0.1 SOL
  const position = await generateKeyPairSigner();
  const createPositionTx =
    await dlmm.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: position,
      user,
      totalXAmount: 0n,
      totalYAmount: amountToAddLiquidity,
      strategy: {
        minBinId: activeBin.binId - binDelta,
        maxBinId: activeBin.binId,
        strategyType: StrategyType.Spot,
      },
    });
  const { value: createPositionBlockhash } = await rpc
    .getLatestBlockhash()
    .send();
  const createPositionSignature = await sendAndConfirmTransaction(
    rpc,
    await signTransactionMessageWithSigners(
      buildV0TransactionMessage({
        payer: user,
        latestBlockhash: createPositionBlockhash,
        instructions: createPositionTx.instructions,
        addressesByLookupTableAddress: {},
        computeUnitLimit: 1_400_000,
      }),
    ),
  );
  console.log(`Position created: ${createPositionSignature}`);

  const positionAddress = position.address;

  const zap = new Zap(rpc, {
    jupiterApiUrl: JUPITER_API_URL,
    jupiterApiKey: JUPITER_API_KEY,
  });

  const estimate = await estimateDlmmRebalanceSwap({
    user: user.address,
    lbPair: dlmmPool,
    position: positionAddress,
    rpc,
    swapSlippageBps: SWAP_SLIPPAGE_BPS,
    minDeltaId: -binDelta,
    maxDeltaId: binDelta,
    strategy: StrategyType.Spot,
    jupiterQuoteOptions: { maxAccounts: 50 },
    config: {
      jupiterApiUrl: JUPITER_API_URL,
      jupiterApiKey: JUPITER_API_KEY,
    },
  });

  const result = await zap.rebalanceDlmmPosition({
    user,
    liquiditySlippageBps: 50,
    favorXInActiveId: false,
    directSwapEstimate: estimate.result,
    ...estimate.context,
  });

  // return;

  const res: { landed50: number } = (await fetch(
    "https://worker.jup.ag/jito-floor",
  ).then((res) => res.json())) as { landed50: number };

  const jitoFloor = res.landed50;

  console.log(`Jito floor: ${jitoFloor}`);

  const jitoTip = new Decimal(jitoFloor)
    .mul(10 ** 9)
    .toDP(0)
    .toNumber();

  const jitoTipsIx = createJitoTipIx({
    payer: user,
    lamports: jitoTip.toString(),
  });

  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();
  const finalTx = await Promise.all(
    buildV0Transactions({
      payer: user,
      latestBlockhash,
      instructions: [...result.instructions, jitoTipsIx],
      addressesByLookupTableAddress: result.addressesByLookupTableAddress,
      computeUnitLimit: 1_400_000,
    }).map((message) => signTransactionMessageWithSigners(message)),
  );

  // return;

  console.log("Sending zap transaction...");
  const jitoBundleResult = await sendJitoBundle(finalTx, JITO_PRIVATE_KEY);
  console.log(jitoBundleResult);
  console.log(`Zap bundle sent: ${jitoBundleResult?.result}`);
  console.log(`Position: ${positionAddress}`);
}

main();
