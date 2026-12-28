import { LiteSVM } from "litesvm";
import { lamports } from "@solana/kit";
import { ComputeBudgetProgram, Keypair, PublicKey } from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync,
  getExtraAccountMetaAddress,
  TOKEN_2022_PROGRAM_ID,
} from "@solana/spl-token";
import { MAX_BIN_ARRAY_SIZE } from "@meteora-ag/dlmm";
import BN from "bn.js";
import { expect } from "chai";

import {
  startSvm,
  generateKpAndFund,
  sendV0Instructions,
  toAddress,
  createTransferHookToken,
  mintToken,
  getTokenBalance,
  createDlmmPool,
  createDlmmTokenBadge,
  createBinArrays,
  getDlmmPosition,
  getLbPair,
  mockJupiterFetch,
  rebalanceDlmmPosition,
  swapDlmm,
  zapInDlmmDirect,
  zapOutDlmm,
} from "./helpers";
import { DlmmSingleSided, type ZapInstructionsResponse } from "../src/types";

// The Compute Budget program returns without reading its input, so it can stand in for a hook.
const HOOK_PROGRAM_ID = ComputeBudgetProgram.programId;

// The account in which a hook lists the extra accounts it needs, here none.
function createExtraAccountMetaList(svm: LiteSVM, mint: PublicKey): void {
  const data = Buffer.alloc(16);
  // discriminator of the Execute instruction, then the length of the list and its count of 0
  Buffer.from([105, 37, 101, 197, 75, 251, 102, 26]).copy(data);
  data.writeUInt32LE(4, 8);
  svm.setAccount({
    address: toAddress(getExtraAccountMetaAddress(mint, HOOK_PROGRAM_ID)),
    data,
    executable: false,
    lamports: lamports(svm.minimumBalanceForRentExemption(BigInt(data.length))),
    programAddress: toAddress(HOOK_PROGRAM_ID),
    space: BigInt(data.length),
  });
}

// DLMM takes the transfer hook accounts from the start of the remaining accounts and reads the
// rest as bin arrays.
describe("DLMM pool whose tokens have a transfer hook", () => {
  let svm: LiteSVM;
  let user: Keypair;
  let admin: Keypair;
  let tokenXMint: PublicKey;
  let tokenYMint: PublicKey;
  let lbPair: PublicKey;
  let restoreJupiterFetch: () => void;

  const binDelta = 34;
  const amountIn = new BN("1000000000");
  const seedAmount = new BN("100000000000000");

  beforeEach(async () => {
    svm = startSvm();
    user = generateKpAndFund(svm);
    admin = generateKpAndFund(svm);

    // The hook of token X has an account list and the hook of token Y has none. Both are valid.
    tokenXMint = createTransferHookToken(svm, admin, HOOK_PROGRAM_ID);
    tokenYMint = createTransferHookToken(svm, admin, HOOK_PROGRAM_ID);
    createExtraAccountMetaList(svm, tokenXMint);
    for (const mint of [tokenXMint, tokenYMint]) {
      for (const owner of [admin.publicKey, user.publicKey]) {
        mintToken(svm, admin, mint, admin, owner, TOKEN_2022_PROGRAM_ID);
      }
    }

    lbPair = await createDlmmPool({
      svm,
      creator: admin,
      tokenXMint,
      tokenYMint,
      tokenBadgeX: await createDlmmTokenBadge(svm, tokenXMint),
      tokenBadgeY: await createDlmmTokenBadge(svm, tokenYMint),
    });
    const binArraySpan = MAX_BIN_ARRAY_SIZE.toNumber() * 2;
    await createBinArrays(svm, admin, lbPair, -binArraySpan, binArraySpan - 1);
    svm.warpToSlot(svm.getClock().slot + BigInt(1));

    // Jupiter quotes 1 lamport out, so every swap goes through the DLMM pool.
    restoreJupiterFetch = mockJupiterFetch(
      svm,
      user.publicKey,
      tokenXMint,
      [tokenXMint, tokenYMint].map((outputMint) => ({
        outputMint,
        swapPool: PublicKey.default,
        outAmount: new BN(1),
      })),
    ).restore;

    for (const [mint, singleSided] of [
      [tokenXMint, DlmmSingleSided.X],
      [tokenYMint, DlmmSingleSided.Y],
    ] as const) {
      const zapIn = await zapInDlmmDirect(
        svm,
        admin.publicKey,
        mint,
        lbPair,
        seedAmount,
        { binDelta, singleSided },
      );
      send(zapIn, [admin, zapIn.position]);
    }
  });

  afterEach(() => restoreJupiterFetch());

  function send(result: ZapInstructionsResponse, signers: Keypair[]) {
    sendV0Instructions(
      svm,
      result.instructions,
      result.addressLookupTableAccounts,
      signers,
      1_400_000,
    );
  }

  async function expectTwoSidedPosition(position: PublicKey) {
    const { activeId } = getLbPair(svm, lbPair);
    const { positionData } = await getDlmmPosition(svm, lbPair, position);
    expect(positionData.lowerBinId).to.equal(activeId - binDelta);
    expect(positionData.upperBinId).to.equal(activeId + binDelta);
    expect(positionData.totalXAmountExcludeTransferFee.gtn(0)).to.be.true;
    expect(positionData.totalYAmountExcludeTransferFee.gtn(0)).to.be.true;
  }

  it("zap in direct, then rebalance after the price moves", async () => {
    const zapIn = await zapInDlmmDirect(
      svm,
      user.publicKey,
      tokenXMint,
      lbPair,
      amountIn,
      { binDelta },
    );
    const position = zapIn.position.publicKey;
    send(zapIn, [user, zapIn.position]);
    await expectTwoSidedPosition(position);

    const { activeId } = getLbPair(svm, lbPair);
    await swapDlmm(svm, admin, lbPair, tokenXMint, seedAmount.divn(5));
    expect(getLbPair(svm, lbPair).activeId).to.be.lessThan(activeId);

    send(
      await rebalanceDlmmPosition(
        svm,
        user.publicKey,
        lbPair,
        position,
        binDelta,
      ),
      [user],
    );
    await expectTwoSidedPosition(position);
  });

  it("zap out", async () => {
    const userTokenY = getAssociatedTokenAddressSync(
      tokenYMint,
      user.publicKey,
      true,
      TOKEN_2022_PROGRAM_ID,
    );
    const preTokenY = getTokenBalance(svm, userTokenY);

    const zapOut = await zapOutDlmm(
      svm,
      user.publicKey,
      tokenXMint,
      lbPair,
      amountIn,
    );
    // The zap out swaps what reaches the token account after it is built, up to `amountIn`.
    svm.expireBlockhash();
    mintToken(
      svm,
      admin,
      tokenXMint,
      admin,
      user.publicKey,
      TOKEN_2022_PROGRAM_ID,
    );
    send(zapOut, [user]);

    expect(getTokenBalance(svm, userTokenY).gt(preTokenY)).to.be.true;
  });
});
