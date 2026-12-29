import {
  address,
  createSolanaRpc,
  generateKeyPairSigner,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import {
  CpAmm,
  derivePositionAddress,
  getTokenDecimals,
} from "@meteora-ag/cp-amm-sdk";
import { Zap } from "../src";
import Decimal from "decimal.js";
import { getJupAndDammV2Quotes } from "../src/helpers/zapin";
import {
  buildV0Transactions,
  createJitoTipIx,
  loadKeypairFromEnv,
  sendJitoBundle,
} from "./helpers";
import { JUPITER_API_KEY, JUPITER_API_URL, RPC_URL } from "./constants";

const JITO_PRIVATE_KEY = process.env.JITO_PRIVATE_KEY!;

async function main() {
  const rpc = createSolanaRpc(RPC_URL);
  const user = await loadKeypairFromEnv();
  const dammV2Instance = new CpAmm(rpc);
  const pool = address("BnztueWcXv93mgW7yJe8WYpnCxpz34nujPhfjQT6SLu1");
  const usdcMint = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
  const poolState = await dammV2Instance.fetchPoolState(pool);

  // A new empty position for the zap in. Its create instruction goes in the same bundle as the
  // zap in, so the position is only created if the zap in lands.
  const positionNft = await generateKeyPairSigner();
  const positionNftMint = positionNft.address;
  const createPositionTx = await dammV2Instance.createPosition({
    owner: user.address,
    payer: user,
    pool,
    positionNft,
  });

  const usdcDecimal = 6; // USDC has 6 decimals
  const amountUseToAddLiquidity = BigInt(5 * 10 ** usdcDecimal); // 5 USDC

  const zap = new Zap(rpc, {
    jupiterApiUrl: JUPITER_API_URL,
    jupiterApiKey: JUPITER_API_KEY,
  });

  const { tokenAMint, tokenBMint } = poolState;

  const tokenADecimal = await getTokenDecimals(rpc, tokenAMint);

  const tokenBDecimal = await getTokenDecimals(rpc, tokenBMint);

  const { dammV2Quote, jupiterQuote } = await getJupAndDammV2Quotes({
    rpc,
    user: user.address,
    inputTokenMint: usdcMint,
    poolState,
    tokenADecimal,
    tokenBDecimal,
    dammV2SlippageBps: 300,
    jupSlippageBps: 300,
    jupiterQuoteOptions: { maxAccounts: 40 },
    config: {
      jupiterApiUrl: JUPITER_API_URL,
      jupiterApiKey: JUPITER_API_KEY,
    },
  });

  const result = await zap.getZapInDammV2DirectPoolParams({
    user,
    inputTokenMint: usdcMint,
    amountIn: amountUseToAddLiquidity,
    pool,
    positionNftMint,
    maxSqrtPriceChangeBps: 1000, // maxSqrtPriceChangeBps
    jupiterQuoteOptions: { maxAccounts: 40 },
    maxTransferAmountExtendPercentage: 20,
    slippageBps: 300,
    jupiterQuote,
    dammV2Quote,
  });

  const zapInDammV2Tx = await zap.buildZapInDammV2Transaction(result);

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
      instructions: [
        ...createPositionTx.instructions,
        ...zapInDammV2Tx.instructions,
        jitoTipsIx,
      ],
      addressesByLookupTableAddress:
        zapInDammV2Tx.addressesByLookupTableAddress,
    }).map((message) => signTransactionMessageWithSigners(message)),
  );
  // for (const tx of finalTx) {
  //   const simulate = await simulateTransaction(rpc, tx);
  //   console.log(simulate.value.logs);
  //   console.log(simulate.value.err);
  // }

  // return;

  console.log("Sending zap transaction...");
  const jitoBundleResult = await sendJitoBundle(finalTx, JITO_PRIVATE_KEY);
  console.log(jitoBundleResult);
  console.log(`Zap bundle sent: ${jitoBundleResult?.result}`);
  console.log(`Position NFT mint: ${positionNftMint}`);
  console.log(`Position: ${await derivePositionAddress(positionNftMint)}`);
}

main();
