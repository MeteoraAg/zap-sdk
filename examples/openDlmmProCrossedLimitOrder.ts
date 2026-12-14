import { DlmmProClient } from "@meteora-ag/dlmm-pro-sdk";
import {
  Connection,
  Keypair,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import BN from "bn.js";
import { Zap } from "../src";
import { RPC_URL } from "./constants";
import { loadKeypairFromEnv } from "./helpers";

async function main() {
  const connection = new Connection(RPC_URL);
  const user = loadKeypairFromEnv();
  // a DLMM Pro pool with SOL as token Y
  const dlmmProPool = new PublicKey(process.env.DLMM_PRO_POOL!);
  const amount = new BN(0.1 * 10 ** 9); // 0.1 SOL

  const zap = new Zap(connection);

  // A bid 5 tick spacings above the pool tick: it buys token X up to the price of that tick, and
  // what is left of the SOL is placed as a limit order there.
  const { tickCurrentId, tickSpacing } = await new DlmmProClient(
    connection,
  ).state.fetchPool(dlmmProPool);
  const alignedTickId = Math.floor(tickCurrentId / tickSpacing) * tickSpacing;
  const tickId = alignedTickId + 5 * tickSpacing;

  // the NFT mint of the limit order, it signs the transaction
  const nftMint = Keypair.generate();
  const { instructions, addressLookupTableAccounts } =
    await zap.openDlmmProCrossedLimitOrder({
      user: user.publicKey,
      pool: dlmmProPool,
      nftMint: nftMint.publicKey,
      isAskSide: false,
      amount,
      tickId,
    });

  const { blockhash, lastValidBlockHeight } =
    await connection.getLatestBlockhash();
  const transaction = new VersionedTransaction(
    new TransactionMessage({
      payerKey: user.publicKey,
      recentBlockhash: blockhash,
      instructions,
    }).compileToV0Message(addressLookupTableAccounts),
  );
  transaction.sign([user, nftMint]);

  const simulate = await connection.simulateTransaction(transaction);
  console.log(simulate.value.logs);

  console.log("Sending crossed limit order transaction...");
  const signature = await connection.sendTransaction(transaction);
  await connection.confirmTransaction(
    { signature, blockhash, lastValidBlockHeight },
    "confirmed",
  );

  console.log(`Crossed limit order transaction sent: ${signature}`);
}

main().catch(console.error);
