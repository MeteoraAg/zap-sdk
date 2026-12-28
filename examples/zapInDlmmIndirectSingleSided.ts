import {
  address,
  createSolanaRpc,
  generateKeyPairSigner,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import { NATIVE_MINT, StrategyType } from "@meteora-ag/dlmm";
import { Zap, estimateDlmmIndirectSwap, DlmmSingleSided } from "../src";
import Decimal from "decimal.js";
import {
  buildV0Transactions,
  createJitoTipIx,
  loadKeypairFromEnv,
  sendJitoBundle,
} from "./helpers";
import { JUPITER_API_KEY, JUPITER_API_URL, RPC_URL } from "./constants";

const JITO_PRIVATE_KEY = process.env.JITO_PRIVATE_KEY!;

const SWAP_SLIPPAGE_BPS = 1.5 * 100;

async function main() {
  const rpc = createSolanaRpc(RPC_URL);
  const user = await loadKeypairFromEnv();
  // MET-USDC pool (x = MET, y = USDC)
  const dlmmPool = address("5hbf9JP8k5zdrZp9pokPypFQoBse5mGCmW6nqodurGcd");
  const inputTokenMint = NATIVE_MINT;

  const amountUseToAddLiquidity = BigInt(0.001 * 10 ** 9);

  const zap = new Zap(rpc, {
    jupiterApiUrl: JUPITER_API_URL,
    jupiterApiKey: JUPITER_API_KEY,
  });
  const binDelta = 34;
  const singleSided = DlmmSingleSided.X; // MET
  // @ts-ignore this is intentional
  const isSingleSidedX = singleSided === DlmmSingleSided.X;
  const minDeltaId = isSingleSidedX ? 0 : -binDelta;
  const maxDeltaId = isSingleSidedX ? binDelta : 0;
  const favorXInActiveId = isSingleSidedX;

  // Pass singleSided to estimateIndirectSwap
  const estimate = await estimateDlmmIndirectSwap({
    user: user.address,
    amountIn: amountUseToAddLiquidity,
    inputTokenMint: inputTokenMint,
    lbPair: dlmmPool,
    rpc,
    swapSlippageBps: SWAP_SLIPPAGE_BPS,
    minDeltaId,
    maxDeltaId,
    strategy: StrategyType.Spot,
    jupiterQuoteOptions: { maxAccounts: 50 },
    singleSided,
    config: {
      jupiterApiUrl: JUPITER_API_URL,
      jupiterApiKey: JUPITER_API_KEY,
    },
  });

  const result = await zap.getZapInDlmmIndirectParams({
    user,
    maxActiveBinSlippage: 50,
    favorXInActiveId,
    indirectSwapEstimate: estimate.result,
    maxTransferAmountExtendPercentage: 0,
    singleSided,
    ...estimate.context,
  });

  const position = await generateKeyPairSigner();
  const zapInDlmmTx = await zap.buildZapInDlmmTransaction({
    ...result,
    position,
  });

  // return;

  const res: { landed50: number } = (await fetch(
    "https://worker.jup.ag/jito-floor",
  ).then((res) => res.json())) as { landed50: number };

  const jitoFloor = res.landed50;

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
      instructions: [...zapInDlmmTx.instructions, jitoTipsIx],
      addressesByLookupTableAddress: zapInDlmmTx.addressesByLookupTableAddress,
      computeUnitLimit: 1_400_000,
    }).map((message) => signTransactionMessageWithSigners(message)),
  );
  // for (const tx of finalTx) {
  //   const simulate = await simulateTransaction(rpc, tx);
  //   console.log(simulate.value.logs);
  //   console.log(simulate.value.err);
  // }

  // return;

  console.log("Sending single-sided zap transaction (X only)...");
  const jitoBundleResult = await sendJitoBundle(finalTx, JITO_PRIVATE_KEY);
  console.log(jitoBundleResult);
  console.log(`Zap bundle sent: ${jitoBundleResult?.result}`);
}

main();
