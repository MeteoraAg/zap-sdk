import { LiteSVM } from "litesvm";
import { lamports } from "@solana/kit";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
} from "@solana/web3.js";
import { getAssociatedTokenAddressSync, NATIVE_MINT } from "@solana/spl-token";
import { IdlEvents } from "@anchor-lang/core";
import { deriveLimitOrder, findNftAccount } from "@meteora-ag/dlmm-pro-sdk";
import BN from "bn.js";
import { expect } from "chai";

import { Zap } from "../src/zap";
import { Zap as ZapTypes } from "../src/idl/zap/idl";
import { OpenDlmmProCrossedLimitOrderParams } from "../src/types";
import {
  startSvm,
  generateKpAndFund,
  signAndSendTransaction,
  expectAnchorError,
  createLiteSvmConnection,
  getAccount,
  toAddress,
  createToken,
  createNativeMint,
  mintToken,
  getTokenBalance,
  createDlmmProPool,
  createSeededDlmmProPool,
  openDlmmProPositionAndAddLiquidity,
  DLMM_PRO_LIQUIDITY,
  DLMM_PRO_SEED_LIQUIDITY,
  DLMM_PRO_SEED_TICK_RANGE,
} from "./helpers";

type CrossedLimitOrderEvent =
  IdlEvents<ZapTypes>["evtDlmmProCrossedLimitOrder"];
type OrderParams = Omit<OpenDlmmProCrossedLimitOrderParams, "user" | "nftMint">;

const PROGRAM_DATA_LOG = "Program data: ";

describe("Crossed limit order DLMM Pro", () => {
  let svm: LiteSVM;
  let zap: Zap;
  let user: Keypair;
  let admin: Keypair;
  let tokenXMint: PublicKey;

  beforeEach(() => {
    svm = startSvm();
    zap = new Zap(createLiteSvmConnection(svm));

    user = generateKpAndFund(svm);
    admin = generateKpAndFund(svm);

    tokenXMint = createToken(svm, admin, admin.publicKey, null);
    mintToken(svm, admin, tokenXMint, admin, admin.publicKey);
  });

  function balance(mint: PublicKey, owner: Keypair): BN {
    return getTokenBalance(
      svm,
      getAssociatedTokenAddressSync(mint, owner.publicKey),
    );
  }

  async function buildOrder(order: OrderParams, owner: Keypair) {
    const nftMint = Keypair.generate();
    const { instructions } = await zap.openDlmmProCrossedLimitOrder({
      ...order,
      user: owner.publicKey,
      nftMint: nftMint.publicKey,
    });
    return { nftMint, instructions };
  }

  // Sends the order in one transaction and returns the event the Zap program emits for it.
  async function sendOrder(order: OrderParams, owner: Keypair) {
    const { nftMint, instructions } = await buildOrder(order, owner);
    const result = signAndSendTransaction(
      svm,
      new Transaction().add(...instructions),
      [owner, nftMint],
    );
    const event = result
      .logs()
      .filter((log) => log.startsWith(PROGRAM_DATA_LOG))
      .map((log) =>
        zap.zapProgram.coder.events.decode(log.slice(PROGRAM_DATA_LOG.length)),
      )
      .find((event) => event?.name === "evtDlmmProCrossedLimitOrder");
    return {
      nftMint: nftMint.publicKey,
      event: event!.data as CrossedLimitOrderEvent,
    };
  }

  // The pool starts at tick 0, with liquidity from tick -128 to tick 128.
  describe("on a token pool", () => {
    let tokenYMint: PublicKey;
    let pool: PublicKey;

    beforeEach(async () => {
      tokenYMint = createToken(svm, admin, admin.publicKey, null);
      mintToken(svm, admin, tokenYMint, admin, admin.publicKey);
      mintToken(svm, admin, tokenXMint, admin, user.publicKey);
      mintToken(svm, admin, tokenYMint, admin, user.publicKey);

      pool = await createSeededDlmmProPool(svm, admin, tokenXMint, tokenYMint);
    });

    for (const side of ["ask", "bid"] as const) {
      it(`${side} that crosses the price - fills against the pool and places the rest`, async () => {
        const isAskSide = side === "ask";
        const [inputMint, outputMint] = isAskSide
          ? [tokenXMint, tokenYMint]
          : [tokenYMint, tokenXMint];
        const amount = new BN("10000000000000");
        const preInput = balance(inputMint, user);
        const preOutput = balance(outputMint, user);

        const { nftMint, event } = await sendOrder(
          { pool, isAskSide, amount, tickId: isAskSide ? -8 : 8 },
          user,
        );

        expect(event.status).to.deep.equal({ orderPlaced: {} });
        expect(event.filledAmount.gtn(0)).to.be.true;
        expect(event.filledAmount.add(event.orderAmount).eq(amount)).to.be.true;
        expect(event.limitOrder?.equals(deriveLimitOrder(nftMint))).to.be.true;
        expect(
          getTokenBalance(
            svm,
            findNftAccount(nftMint, user.publicKey),
          ).toNumber(),
        ).to.equal(1);

        expect(preInput.sub(balance(inputMint, user)).eq(amount)).to.be.true;
        expect(balance(outputMint, user).sub(preOutput).eq(event.outputAmount))
          .to.be.true;
      });
    }

    it("ask above the pool tick - places the whole amount without a swap", async () => {
      const amount = new BN("1000000000");
      const preY = balance(tokenYMint, user);

      const { event } = await sendOrder(
        { pool, isAskSide: true, amount, tickId: 16 },
        user,
      );

      expect(event.status).to.deep.equal({ orderPlaced: {} });
      expect(event.filledAmount.isZero()).to.be.true;
      expect(event.orderAmount.eq(amount)).to.be.true;
      expect(balance(tokenYMint, user).eq(preY)).to.be.true;
    });

    it("ask smaller than the liquidity before its tick - fills entirely and places no order", async () => {
      const amount = new BN("1000000000");

      const { nftMint, event } = await sendOrder(
        { pool, isAskSide: true, amount, tickId: -100 },
        user,
      );

      expect(event.status).to.deep.equal({ filled: {} });
      expect(event.filledAmount.eq(amount)).to.be.true;
      expect(event.limitOrder).to.be.null;
      expect(getAccount(svm, deriveLimitOrder(nftMint))).to.be.null;
    });

    // A swap needs the tick arrays that hold the bounds of the positions it crosses. With a second
    // position from tick 128 to tick 260, a bid at tick 300 crosses tick 128 in one tick array and
    // tick 260 in the next.
    describe("bid that crosses ticks in two tick arrays", () => {
      const order = {
        isAskSide: false,
        amount: new BN("1000000000000000"),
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

        expect(event.status).to.deep.equal({ orderPlaced: {} });
        expect(event.filledAmount.gtn(0)).to.be.true;
        expect(event.orderAmount.gtn(0)).to.be.true;
      });

      it("fails when the swap gets one tick array and stops short of its tick", async () => {
        const { nftMint, instructions } = await buildOrder(
          { pool, ...order, maxTickArrays: 1 },
          user,
        );

        expectAnchorError(
          svm,
          instructions,
          [user, nftMint],
          "TickIdNotReached",
        );
      });

      it("with allowPartialFill, keeps the fill and places no order when the swap stops short of its tick", async () => {
        const preY = balance(tokenYMint, user);

        const { event } = await sendOrder(
          { pool, ...order, maxTickArrays: 1, allowPartialFill: true },
          user,
        );

        expect(event.status).to.deep.equal({ tickIdNotReached: {} });
        expect(event.filledAmount.gtn(0)).to.be.true;
        expect(event.orderAmount.isZero()).to.be.true;
        expect(preY.sub(balance(tokenYMint, user)).eq(event.filledAmount)).to.be
          .true;
      });
    });
  });

  it("bid paid in SOL from a wallet that holds only SOL", async () => {
    createNativeMint(svm);
    svm.airdrop(
      toAddress(admin.publicKey),
      lamports(BigInt(1_000 * LAMPORTS_PER_SOL)),
    );
    const pool = await createDlmmProPool(svm, admin, tokenXMint, NATIVE_MINT);
    await openDlmmProPositionAndAddLiquidity(
      svm,
      admin,
      pool,
      DLMM_PRO_SEED_TICK_RANGE,
      DLMM_PRO_LIQUIDITY,
      new BN(100 * LAMPORTS_PER_SOL),
    );

    const amount = new BN(10 * LAMPORTS_PER_SOL);
    const preLamports = svm.getBalance(toAddress(user.publicKey))!;

    const { event } = await sendOrder(
      { pool, isAskSide: false, amount, tickId: 8 },
      user,
    );

    expect(event.status).to.deep.equal({ orderPlaced: {} });
    expect(balance(tokenXMint, user).eq(event.outputAmount)).to.be.true;
    expect(
      getAccount(
        svm,
        getAssociatedTokenAddressSync(NATIVE_MINT, user.publicKey),
      ),
    ).to.be.null;

    // The user pays the amount, the rent of the order accounts and the transaction fee.
    const spent = preLamports - svm.getBalance(toAddress(user.publicKey))!;
    expect(spent >= BigInt(amount.toString())).to.be.true;
    expect(spent < BigInt(amount.toString()) + BigInt(LAMPORTS_PER_SOL / 10)).to
      .be.true;
  });
});
