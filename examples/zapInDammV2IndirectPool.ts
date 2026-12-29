import {
  address,
  createSolanaRpc,
  generateKeyPairSigner,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import {
  CpAmm,
  derivePositionAddress,
  NATIVE_MINT,
} from "@meteora-ag/cp-amm-sdk";
import { getJupiterQuote, Zap } from "../src";
import Decimal from "decimal.js";
import {
  buildV0Transactions,
  createJitoTipIx,
  loadKeypairFromEnv,
  sendJitoBundle,
} from "./helpers";
import { JUPITER_API_KEY, JUPITER_API_URL, RPC_URL } from "./constants";

const JITO_PRIVATE_KEY = process.env.JITO_PRIVATE_KEY!;

(async () => {
  const rpc = createSolanaRpc(RPC_URL);
  const user = await loadKeypairFromEnv();
  const dammV2Instance = new CpAmm(rpc);
  const pool = address("9x7WTWq66KbMC1w7AUX72khNg31nQmWRE4N4cDvJY7JT"); // MET-SOL
  const usdcMint = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"); // USDC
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

  const jupiterQuoteToA = await getJupiterQuote(
    {
      inputMint: NATIVE_MINT,
      outputMint: poolState.tokenAMint,
      amount: BigInt(10 ** 9),
      user: user.address,
      queryParams: { maxAccounts: 40, slippageBps: 50 },
    },
    {
      jupiterApiUrl: JUPITER_API_URL,
      jupiterApiKey: JUPITER_API_KEY,
    },
  );

  const jupiterQuoteToB = await getJupiterQuote(
    {
      inputMint: NATIVE_MINT,
      outputMint: poolState.tokenBMint,
      amount: BigInt(10 ** 9),
      user: user.address,
      queryParams: { maxAccounts: 40, slippageBps: 50 },
    },
    {
      jupiterApiUrl: JUPITER_API_URL,
      jupiterApiKey: JUPITER_API_KEY,
    },
  );

  const result = await zap.getZapInDammV2IndirectPoolParams({
    user,
    inputTokenMint: usdcMint,
    amountIn: amountUseToAddLiquidity,
    pool,
    positionNftMint,
    maxSqrtPriceChangeBps: 1000, // maxSqrtPriceChangeBps,
    jupiterQuoteOptions: { maxAccounts: 50 },
    slippageBps: 300,
    maxTransferAmountExtendPercentage: 20,
    jupiterQuoteToA,
    jupiterQuoteToB,
  });

  console.log(result);

  const zapInDammV2Tx = await zap.buildZapInDammV2Transaction(result!);

  //   return;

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
})();
