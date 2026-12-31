import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LiteSVM } from "litesvm";
import {
  address,
  generateKeyPairSigner,
  getAddressEncoder,
  getProgramDerivedAddress,
  lamports,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  getExtraAccountMetasEncoder,
  TOKEN_2022_PROGRAM_ADDRESS,
  type ExtraAccountMeta,
} from "@solana-program/token-2022";
import { MAX_BIN_ARRAY_SIZE } from "@meteora-ag/dlmm";
import { deriveLimitOrder } from "@meteora-ag/dlmm-pro-sdk";

import {
  startSvm,
  generateKpAndFund,
  sendInstructions,
  sendV0Instructions,
  signAndSendTransaction,
  createTransferHookToken,
  mintToken,
  getAssociatedTokenAddress,
  getTokenBalance,
  createDlmmPool,
  createDlmmTokenBadge,
  createDlmmProTokenBadge,
  createSeededDlmmProPool,
  createSvmRpc,
  createBinArrays,
  getDlmmPosition,
  getDlmmProPositionRanges,
  getLbPair,
  mockJupiterFetch,
  rebalanceDlmmPosition,
  swapDlmm,
  zapInDlmmDirect,
  zapInDlmmProDirect,
  zapOutDlmm,
  zapOutDlmmPro,
} from "./helpers";
import { DlmmSingleSided, type ZapInstructionsResponse } from "../src/types";
import { Zap } from "../src/zap";

// The Compute Budget program returns without reading its input, so it can stand in for a hook.
const HOOK_PROGRAM_ADDRESS = address(
  "ComputeBudget111111111111111111111111111111",
);

// An account derived from the addresses of the source, the destination and the authority.
const TRANSFER_ADDRESSES_META: ExtraAccountMeta = {
  config: {
    __kind: "ProgramPda",
    seeds: [0, 2, 3].map((index) => ({ __kind: "AccountKey" as const, index })),
  },
  isSigner: false,
  isWritable: false,
};

// An account derived from the owners of the source, at index 0, and the destination, at index 2, and
// from the authority, at index 3.
const TRANSFER_OWNERS_META: ExtraAccountMeta = {
  config: {
    __kind: "ProgramPda",
    seeds: [
      ...[0, 2].map((accountIndex) => ({
        __kind: "AccountData" as const,
        accountIndex,
        dataIndex: 32,
        length: 32,
      })),
      { __kind: "AccountKey", index: 3 },
    ],
  },
  isSigner: false,
  isWritable: false,
};

// The account in which a hook lists the extra accounts it needs.
async function createExtraAccountMetaList(
  svm: LiteSVM,
  mint: Address,
  metas: ExtraAccountMeta[] = [],
): Promise<void> {
  const [metaList] = await getProgramDerivedAddress({
    programAddress: HOOK_PROGRAM_ADDRESS,
    seeds: ["extra-account-metas", getAddressEncoder().encode(mint)],
  });
  const data = new Uint8Array(getExtraAccountMetasEncoder().encode(metas));
  // discriminator of the Execute instruction, then the length of the list
  data.set([105, 37, 101, 197, 75, 251, 102, 26]);
  new DataView(data.buffer).setUint32(8, data.length - (8 + 4), true);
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
    await createExtraAccountMetaList(svm, tokenXMint, [
      TRANSFER_ADDRESSES_META,
    ]);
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

  it.each(["X", "Y"])("zap out of token %s to a new wallet", async (token) => {
    const [inputMint, outputMint] =
      token === "X" ? [tokenXMint, tokenYMint] : [tokenYMint, tokenXMint];
    const newUser = await generateKpAndFund(svm);
    const zapOut = await zapOutDlmm(svm, newUser, inputMint, lbPair, amountIn);
    // The zap out swaps what reaches the token account after it is built, up to `amountIn`.
    await mintToken(
      svm,
      admin,
      inputMint,
      admin,
      newUser.address,
      TOKEN_2022_PROGRAM_ADDRESS,
    );
    await send(zapOut, newUser);

    const userTokenOut = await getAssociatedTokenAddress(
      outputMint,
      newUser.address,
      TOKEN_2022_PROGRAM_ADDRESS,
    );
    expect(getTokenBalance(svm, userTokenOut)).toBeGreaterThan(0n);
  });
});

describe("DLMM Pro pool whose tokens have a transfer hook", () => {
  let svm: LiteSVM;
  let user: KeyPairSigner;
  let admin: KeyPairSigner;
  let tokenXMint: Address;
  let tokenYMint: Address;
  let pool: Address;

  const amountIn = 1_000_000_000n;

  beforeEach(async () => {
    svm = startSvm();
    user = await generateKpAndFund(svm);
    admin = await generateKpAndFund(svm);

    const createMint = async () => {
      const mint = await createTransferHookToken(
        svm,
        admin,
        HOOK_PROGRAM_ADDRESS,
      );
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
      return mint;
    };
    tokenXMint = await createMint();
    await createExtraAccountMetaList(svm, tokenXMint);
    tokenYMint = await createMint();
    pool = await createSeededDlmmProPool(svm, admin, tokenXMint, tokenYMint, {
      tokenBadgeX: await createDlmmProTokenBadge(svm, tokenXMint),
      tokenBadgeY: await createDlmmProTokenBadge(svm, tokenYMint),
    });
  });

  async function zapIn(user: KeyPairSigner) {
    // Jupiter quotes 1 lamport out, so the swap goes through the DLMM Pro pool.
    const { restore } = mockJupiterFetch(svm, user.address, tokenXMint, [
      {
        outputMint: tokenYMint,
        swapPool: SYSTEM_PROGRAM_ADDRESS,
        outAmount: 1n,
      },
    ]);
    const { instructions, nftMint } = await zapInDlmmProDirect(
      svm,
      user,
      tokenXMint,
      pool,
      amountIn,
      [{ tickLowerId: -8, tickUpperId: 9, weight: 1 }],
    ).finally(restore);
    await sendInstructions(svm, instructions, user, 1_400_000);

    const [position] = await getDlmmProPositionRanges(svm, nftMint.address);
    expect(position.unlockedLiquidity > 0n).toBe(true);
  }

  it("zap in direct", async () => {
    await zapIn(user);
  });

  it("crossed limit order that swaps, then rests", async () => {
    const nftMint = await generateKeyPairSigner();
    const { instructions } = await new Zap(
      createSvmRpc(svm),
    ).openDlmmProCrossedLimitOrder({
      user,
      pool,
      nftMint,
      isAskSide: true,
      amount: 10_000n * amountIn,
      tickId: -8,
    });
    await signAndSendTransaction(svm, instructions, user);

    const limitOrder = await deriveLimitOrder(nftMint.address);
    expect(svm.getAccount(limitOrder).exists).toBe(true);
  });

  describe("with a hook that reads the owners of both token accounts, for a new token account", () => {
    let newUser: KeyPairSigner;

    beforeEach(async () => {
      await createExtraAccountMetaList(svm, tokenYMint, [TRANSFER_OWNERS_META]);
      newUser = await generateKpAndFund(svm);
      await mintToken(
        svm,
        admin,
        tokenXMint,
        admin,
        newUser.address,
        TOKEN_2022_PROGRAM_ADDRESS,
      );
    });

    it("zap in direct", async () => {
      await zapIn(newUser);
    });

    it("crossed limit order", async () => {
      const { instructions } = await new Zap(
        createSvmRpc(svm),
      ).openDlmmProCrossedLimitOrder({
        user: newUser,
        pool,
        nftMint: await generateKeyPairSigner(),
        isAskSide: true,
        amount: amountIn,
        tickId: -8,
      });
      await signAndSendTransaction(svm, instructions, newUser);

      const userTokenY = await getAssociatedTokenAddress(
        tokenYMint,
        newUser.address,
        TOKEN_2022_PROGRAM_ADDRESS,
      );
      expect(getTokenBalance(svm, userTokenY)).toBeGreaterThan(0n);
    });
  });

  it("zap out", async () => {
    const userTokenY = await getAssociatedTokenAddress(
      tokenYMint,
      user.address,
      TOKEN_2022_PROGRAM_ADDRESS,
    );
    const preTokenY = getTokenBalance(svm, userTokenY);

    const zapOut = await zapOutDlmmPro(svm, user, tokenXMint, pool, amountIn);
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
    await sendInstructions(svm, zapOut.instructions, user);

    expect(getTokenBalance(svm, userTokenY)).toBeGreaterThan(preTokenY);
  });
});
