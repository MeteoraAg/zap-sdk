import { describe, it, expect, beforeEach } from "vitest";
import { LiteSVM } from "litesvm";
import {
  containsBytes,
  generateKeyPairSigner,
  getBase64Encoder,
  lamports,
  none,
  some,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { NATIVE_MINT } from "@meteora-ag/dlmm";
import { deriveLimitOrder, findNftAccount } from "@meteora-ag/dlmm-pro-sdk";

import { Zap } from "../src/zap";
import {
  CrossedLimitOrderStatus,
  getEvtDlmmProCrossedLimitOrderEventDecoder,
  getEvtDlmmProCrossedLimitOrderEventDiscriminatorBytes,
  OpenDlmmProCrossedLimitOrderParams,
} from "../src";
import {
  startSvm,
  generateKpAndFund,
  signAndSendTransaction,
  expectAnchorError,
  createSvmRpc,
  getAssociatedTokenAddress,
  createToken,
  createNativeMint,
  mintToken,
  getTokenBalance,
  createDlmmProPool,
  LAMPORTS_PER_SOL,
  createSeededDlmmProPool,
  openDlmmProPositionAndAddLiquidity,
  DLMM_PRO_LIQUIDITY,
  DLMM_PRO_SEED_LIQUIDITY,
  DLMM_PRO_SEED_TICK_RANGE,
} from "./helpers";

type OrderParams = Omit<OpenDlmmProCrossedLimitOrderParams, "user" | "nftMint">;

const PROGRAM_DATA_LOG = "Program data: ";

describe("Crossed limit order DLMM Pro", () => {
  let svm: LiteSVM;
  let zap: Zap;
  let user: KeyPairSigner;
  let admin: KeyPairSigner;
  let tokenXMint: Address;

  beforeEach(async () => {
    svm = startSvm();
    zap = new Zap(createSvmRpc(svm));

    user = await generateKpAndFund(svm);
    admin = await generateKpAndFund(svm);

    tokenXMint = await createToken(svm, admin, admin.address, null);
    await mintToken(svm, admin, tokenXMint, admin, admin.address);
  });

  async function balance(mint: Address, owner: KeyPairSigner): Promise<bigint> {
    return getTokenBalance(
      svm,
      await getAssociatedTokenAddress(mint, owner.address),
    );
  }

  async function buildOrder(order: OrderParams, owner: KeyPairSigner) {
    const nftMint = await generateKeyPairSigner();
    const { instructions } = await zap.openDlmmProCrossedLimitOrder({
      ...order,
      user: owner,
      nftMint,
    });
    return { nftMint, instructions };
  }

  // Sends the order in one transaction and returns the event the Zap program emits for it.
  async function sendOrder(order: OrderParams, owner: KeyPairSigner) {
    const { nftMint, instructions } = await buildOrder(order, owner);
    const result = await signAndSendTransaction(svm, instructions, owner);
    const discriminator =
      getEvtDlmmProCrossedLimitOrderEventDiscriminatorBytes();
    const data = result
      .logs()
      .filter((log) => log.startsWith(PROGRAM_DATA_LOG))
      .map((log) =>
        getBase64Encoder().encode(log.slice(PROGRAM_DATA_LOG.length)),
      )
      .find((data) => containsBytes(data, discriminator, 0));
    return {
      nftMint: nftMint.address,
      event: getEvtDlmmProCrossedLimitOrderEventDecoder().decode(data!),
    };
  }

  // The pool starts at tick 0, with liquidity from tick -128 to tick 128.
  describe("on a token pool", () => {
    let tokenYMint: Address;
    let pool: Address;

    beforeEach(async () => {
      tokenYMint = await createToken(svm, admin, admin.address, null);
      await mintToken(svm, admin, tokenYMint, admin, admin.address);
      await mintToken(svm, admin, tokenXMint, admin, user.address);
      await mintToken(svm, admin, tokenYMint, admin, user.address);

      pool = await createSeededDlmmProPool(svm, admin, tokenXMint, tokenYMint);
    });

    for (const side of ["ask", "bid"] as const) {
      it(`${side} that crosses the price - fills against the pool and places the rest`, async () => {
        const isAskSide = side === "ask";
        const [inputMint, outputMint] = isAskSide
          ? [tokenXMint, tokenYMint]
          : [tokenYMint, tokenXMint];
        const amount = 10000000000000n;
        const preInput = await balance(inputMint, user);
        const preOutput = await balance(outputMint, user);

        const { nftMint, event } = await sendOrder(
          { pool, isAskSide, amount, tickId: isAskSide ? -8 : 8 },
          user,
        );

        expect(event.status).toBe(CrossedLimitOrderStatus.OrderPlaced);
        expect(event.filledAmount > 0n).toBe(true);
        expect(event.filledAmount + event.orderAmount === amount).toBe(true);
        expect(event.limitOrder).toEqual(some(await deriveLimitOrder(nftMint)));
        expect(
          getTokenBalance(svm, await findNftAccount(nftMint, user.address)),
        ).toBe(1n);

        expect(preInput - (await balance(inputMint, user)) === amount).toBe(
          true,
        );
        expect(
          (await balance(outputMint, user)) - preOutput === event.outputAmount,
        ).toBe(true);
      });
    }

    it("ask above the pool tick - places the whole amount without a swap", async () => {
      const amount = 1000000000n;
      const preY = await balance(tokenYMint, user);

      const { event } = await sendOrder(
        { pool, isAskSide: true, amount, tickId: 16 },
        user,
      );

      expect(event.status).toBe(CrossedLimitOrderStatus.OrderPlaced);
      expect(event.filledAmount === 0n).toBe(true);
      expect(event.orderAmount === amount).toBe(true);
      expect((await balance(tokenYMint, user)) === preY).toBe(true);
    });

    it("ask past the pool's own bitmap creates the bitmap extension", async () => {
      const order = { pool, isAskSide: true, amount: 1000000000n };

      for (const tickId of [80000, 90000]) {
        const { event } = await sendOrder({ ...order, tickId }, user);
        expect(event.status).toBe(CrossedLimitOrderStatus.OrderPlaced);
      }
    });

    it("ask smaller than the liquidity before its tick - fills entirely and places no order", async () => {
      const amount = 1000000000n;

      const { nftMint, event } = await sendOrder(
        { pool, isAskSide: true, amount, tickId: -100 },
        user,
      );

      expect(event.status).toBe(CrossedLimitOrderStatus.Filled);
      expect(event.filledAmount === amount).toBe(true);
      expect(event.limitOrder).toEqual(none());
      expect(svm.getAccount(await deriveLimitOrder(nftMint)).exists).toBe(
        false,
      );
    });

    // A swap needs the tick arrays that hold the bounds of the positions it crosses. With a second
    // position from tick 128 to tick 260, a bid at tick 300 crosses tick 128 in one tick array and
    // tick 260 in the next.
    describe("bid that crosses ticks in two tick arrays", () => {
      const order = {
        isAskSide: false,
        amount: 1000000000000000n,
        tickId: 300,
      };

      beforeEach(async () => {
        await openDlmmProPositionAndAddLiquidity(
          svm,
          admin,
          pool,
          { tickLowerId: 128, tickUpperId: 260 },
          DLMM_PRO_SEED_LIQUIDITY,
        );
      });

      it("places the order when the swap gets both tick arrays", async () => {
        const { event } = await sendOrder({ pool, ...order }, user);

        expect(event.status).toBe(CrossedLimitOrderStatus.OrderPlaced);
        expect(event.filledAmount > 0n).toBe(true);
        expect(event.orderAmount > 0n).toBe(true);
      });

      it("fails when the swap gets one tick array and stops short of its tick", async () => {
        const { instructions } = await buildOrder(
          { pool, ...order, maxTickArrays: 1 },
          user,
        );

        await expectAnchorError(svm, instructions, user, "TickIdNotReached");
      });

      it("with allowPartialFill, keeps the fill and places no order when the swap stops short of its tick", async () => {
        const preY = await balance(tokenYMint, user);

        const { event } = await sendOrder(
          { pool, ...order, maxTickArrays: 1, allowPartialFill: true },
          user,
        );

        expect(event.status).toBe(CrossedLimitOrderStatus.TickIdNotReached);
        expect(event.filledAmount > 0n).toBe(true);
        expect(event.orderAmount === 0n).toBe(true);
        expect(
          preY - (await balance(tokenYMint, user)) === event.filledAmount,
        ).toBe(true);
      });
    });
  });

  it("bid paid in SOL from a wallet that holds only SOL", async () => {
    createNativeMint(svm);
    svm.airdrop(admin.address, lamports(1_000n * LAMPORTS_PER_SOL));
    const pool = await createDlmmProPool(svm, admin, tokenXMint, NATIVE_MINT);
    await openDlmmProPositionAndAddLiquidity(
      svm,
      admin,
      pool,
      DLMM_PRO_SEED_TICK_RANGE,
      DLMM_PRO_LIQUIDITY,
      100n * LAMPORTS_PER_SOL,
    );

    const amount = 10n * LAMPORTS_PER_SOL;
    const preLamports = svm.getBalance(user.address)!;

    const { event } = await sendOrder(
      { pool, isAskSide: false, amount, tickId: 8 },
      user,
    );

    expect(event.status).toBe(CrossedLimitOrderStatus.OrderPlaced);
    expect((await balance(tokenXMint, user)) === event.outputAmount).toBe(true);
    expect(
      svm.getAccount(await getAssociatedTokenAddress(NATIVE_MINT, user.address))
        .exists,
    ).toBe(false);

    // The user pays the amount, the rent of the order accounts and the transaction fee.
    const spent = preLamports - svm.getBalance(user.address)!;
    expect(spent >= amount).toBe(true);
    expect(spent < amount + LAMPORTS_PER_SOL / 10n).toBe(true);
  });
});
