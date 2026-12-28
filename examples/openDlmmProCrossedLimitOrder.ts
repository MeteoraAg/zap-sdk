import {
  address,
  createSolanaRpc,
  generateKeyPairSigner,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import { DlmmProClient } from "@meteora-ag/dlmm-pro-sdk";
import { Zap } from "../src";
import { RPC_URL } from "./constants";
import {
  buildV0TransactionMessage,
  loadKeypairFromEnv,
  sendAndConfirmTransaction,
  simulateTransaction,
} from "./helpers";

async function main() {
  const rpc = createSolanaRpc(RPC_URL);
  const user = await loadKeypairFromEnv();
  // a DLMM Pro pool with SOL as token Y
  const dlmmProPool = address(process.env.DLMM_PRO_POOL!);
  const amount = BigInt(0.1 * 10 ** 9); // 0.1 SOL

  const zap = new Zap(rpc);

  // A bid 5 tick spacings above the pool tick: it buys token X up to the price of that tick, and
  // what is left of the SOL is placed as a limit order there.
  const { tickCurrentId, tickSpacing } = await new DlmmProClient(
    rpc,
  ).state.fetchPool(dlmmProPool);
  const alignedTickId = Math.floor(tickCurrentId / tickSpacing) * tickSpacing;
  const tickId = alignedTickId + 5 * tickSpacing;

  // the NFT mint of the limit order, it signs the transaction
  const nftMint = await generateKeyPairSigner();
  const { instructions, addressesByLookupTableAddress } =
    await zap.openDlmmProCrossedLimitOrder({
      user,
      pool: dlmmProPool,
      nftMint,
      isAskSide: false,
      amount,
      tickId,
    });

  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();
  const transaction = await signTransactionMessageWithSigners(
    buildV0TransactionMessage({
      payer: user,
      latestBlockhash,
      instructions,
      addressesByLookupTableAddress,
    }),
  );

  const simulate = await simulateTransaction(rpc, transaction);
  console.log(simulate.value.logs);

  console.log("Sending crossed limit order transaction...");
  const signature = await sendAndConfirmTransaction(rpc, transaction);

  console.log(`Crossed limit order transaction sent: ${signature}`);
}

main().catch(console.error);
