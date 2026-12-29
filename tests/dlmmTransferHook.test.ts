import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LiteSVM } from "litesvm";
import {
  address,
  getAddressEncoder,
  getProgramDerivedAddress,
  lamports,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { MAX_BIN_ARRAY_SIZE } from "@meteora-ag/dlmm";

import {
  startSvm,
  generateKpAndFund,
  sendV0Instructions,
  createTransferHookToken,
  mintToken,
  getAssociatedTokenAddress,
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
const HOOK_PROGRAM_ADDRESS = address(
  "ComputeBudget111111111111111111111111111111",
);

// The account in which a hook lists the extra accounts it needs, here none.
async function createExtraAccountMetaList(
  svm: LiteSVM,
  mint: Address,
): Promise<void> {
  const [metaList] = await getProgramDerivedAddress({
    programAddress: HOOK_PROGRAM_ADDRESS,
    seeds: ["extra-account-metas", getAddressEncoder().encode(mint)],
  });
  const data = Buffer.alloc(16);
  // discriminator of the Execute instruction, then the length of the list and its count of 0
  Buffer.from([105, 37, 101, 197, 75, 251, 102, 26]).copy(data);
  data.writeUInt32LE(4, 8);
  const space = BigInt(data.length);
  svm.setAccount({
    address: metaList,
    data,
    executable: false,
    lamports: lamports(svm.minimumBalanceForRentExemption(space)),
    programAddress: HOOK_PROGRAM_ADDRESS,
    space,
  });
}

// DLMM takes the transfer hook accounts from the start of the remaining accounts and reads the
// rest as bin arrays.
describe("DLMM pool whose tokens have a transfer hook", () => {
  let svm: LiteSVM;
  let user: KeyPairSigner;
  let admin: KeyPairSigner;
  let tokenXMint: Address;
  let tokenYMint: Address;
  let lbPair: Address;
  let restoreJupiterFetch: () => void;

  const binDelta = 34;
  const amountIn = 1_000_000_000n;
  const seedAmount = 100_000n * 10n ** 9n;

  beforeEach(async () => {
    svm = startSvm();
    user = await generateKpAndFund(svm);
    admin = await generateKpAndFund(svm);

    // The hook of token X has an account list and the hook of token Y has none. Both are valid.
    tokenXMint = await createTransferHookToken(
      svm,
      admin,
      HOOK_PROGRAM_ADDRESS,
    );
    tokenYMint = await createTransferHookToken(
      svm,
      admin,
      HOOK_PROGRAM_ADDRESS,
    );
    await createExtraAccountMetaList(svm, tokenXMint);
    for (const mint of [tokenXMint, tokenYMint]) {
      for (const owner of [admin.address, user.address]) {
        await mintToken(
          svm,
          admin,
          mint,
          admin,
          owner,
          TOKEN_2022_PROGRAM_ADDRESS,
        );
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
    const binArraySpan = Number(MAX_BIN_ARRAY_SIZE) * 2;
    await createBinArrays(svm, admin, lbPair, -binArraySpan, binArraySpan - 1);
    svm.warpToSlot(svm.getClock().slot + 1n);

    // Jupiter quotes 1 lamport out, so every swap goes through the DLMM pool.
    restoreJupiterFetch = mockJupiterFetch(
      svm,
      user.address,
      tokenXMint,
      [tokenXMint, tokenYMint].map((outputMint) => ({
        outputMint,
        swapPool: SYSTEM_PROGRAM_ADDRESS,
        outAmount: 1n,
      })),
    ).restore;

    for (const [mint, singleSided] of [
      [tokenXMint, DlmmSingleSided.X],
      [tokenYMint, DlmmSingleSided.Y],
    ] as const) {
      await send(
        await zapInDlmmDirect(svm, admin, mint, lbPair, seedAmount, {
          binDelta,
          singleSided,
        }),
        admin,
      );
    }
  });

  afterEach(() => restoreJupiterFetch());

  async function send(result: ZapInstructionsResponse, payer: KeyPairSigner) {
    await sendV0Instructions(
      svm,
      result.instructions,
      result.addressesByLookupTableAddress,
      payer,
      1_400_000,
    );
  }

  async function expectTwoSidedPosition(position: Address) {
    const { activeId } = getLbPair(svm, lbPair);
    const { positionData } = await getDlmmPosition(svm, lbPair, position);
    expect(positionData.lowerBinId).toBe(activeId - binDelta);
    expect(positionData.upperBinId).toBe(activeId + binDelta);
    expect(positionData.totalXAmountExcludeTransferFee > 0n).toBe(true);
    expect(positionData.totalYAmountExcludeTransferFee > 0n).toBe(true);
  }

  it("zap in direct, then rebalance after the price moves", async () => {
    const zapIn = await zapInDlmmDirect(
      svm,
      user,
      tokenXMint,
      lbPair,
      amountIn,
      { binDelta },
    );
    await send(zapIn, user);
    await expectTwoSidedPosition(zapIn.position.address);

    const { activeId } = getLbPair(svm, lbPair);
    await swapDlmm(svm, admin, lbPair, tokenXMint, seedAmount / 5n);
    expect(getLbPair(svm, lbPair).activeId).toBeLessThan(activeId);

    await send(
      await rebalanceDlmmPosition(svm, user, lbPair, zapIn.position.address, {
        minDeltaId: -binDelta,
        maxDeltaId: binDelta,
      }),
      user,
    );
    await expectTwoSidedPosition(zapIn.position.address);
  });

  it("zap out", async () => {
    const userTokenY = await getAssociatedTokenAddress(
      tokenYMint,
      user.address,
      TOKEN_2022_PROGRAM_ADDRESS,
    );
    const preTokenY = getTokenBalance(svm, userTokenY);

    const zapOut = await zapOutDlmm(svm, user, tokenXMint, lbPair, amountIn);
    // The zap out swaps what reaches the token account after it is built, up to `amountIn`.
    svm.expireBlockhash();
    await mintToken(
      svm,
      admin,
      tokenXMint,
      admin,
      user.address,
      TOKEN_2022_PROGRAM_ADDRESS,
    );
    await send(zapOut, user);

    expect(getTokenBalance(svm, userTokenY)).toBeGreaterThan(preTokenY);
  });
});
