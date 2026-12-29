import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LiteSVM } from "litesvm";
import { CpAmm } from "@meteora-ag/cp-amm-sdk";

import { type Address, type KeyPairSigner } from "@solana/kit";
import {
  startSvm,
  generateKpAndFund,
  sendV0Instructions,
  createSvmRpc,
  createToken,
  mintToken,
  getTokenBalance,
  getTokenProgram,
  createDammV2Pool,
  getDammV2Pool,
  createSeededDlmmPool,
  getDlmmPosition,
  getLbPair,
  zapInDlmmIndirect,
  mockJupiterFetch,
  JupiterMockRoute,
  JUPITER_API_VERSION_CASES,
  SQRT_PRICE_50A_50B,
  getAssociatedTokenAddress,
} from "./helpers";
import { DlmmSingleSided, ZapInstructionsResponse } from "../src/types";
import { isCreateAtaInstruction } from "../src/helpers/token";

type TokenSide = "X" | "Y";

interface UserBalances {
  tokenX: bigint;
  tokenY: bigint;
}

async function snapshotUserBalances(
  svm: LiteSVM,
  lbPair: Address,
  user: Address,
): Promise<UserBalances> {
  const lbPairState = getLbPair(svm, lbPair);
  const userTokenX = await getAssociatedTokenAddress(
    lbPairState.tokenXMint,
    user,
    getTokenProgram(svm, lbPairState.tokenXMint),
  );
  const userTokenY = await getAssociatedTokenAddress(
    lbPairState.tokenYMint,
    user,
    getTokenProgram(svm, lbPairState.tokenYMint),
  );
  return {
    tokenX: getTokenBalance(svm, userTokenX),
    tokenY: getTokenBalance(svm, userTokenY),
  };
}

function balanceOf(balances: UserBalances, side: TokenSide): bigint {
  return side === "X" ? balances.tokenX : balances.tokenY;
}

describe("Zap in DLMM indirect", () => {
  let svm: LiteSVM;
  let user: KeyPairSigner;
  let admin: KeyPairSigner;
  let tokenXMint: Address;
  let tokenYMint: Address;
  let tokenCMint: Address;
  let restoreJupiterFetch: (() => void) | null = null;

  const binDelta = 34;
  const zapInAmount = 1000000000n;

  afterEach(() => {
    if (restoreJupiterFetch) {
      restoreJupiterFetch();
      restoreJupiterFetch = null;
    }
  });

  beforeEach(async () => {
    svm = startSvm();

    user = await generateKpAndFund(svm);
    admin = await generateKpAndFund(svm);

    tokenXMint = await createToken(svm, admin, admin.address, null);
    tokenYMint = await createToken(svm, admin, admin.address, null);
    tokenCMint = await createToken(svm, admin, admin.address, null);
    await mintToken(svm, admin, tokenXMint, admin, admin.address);
    await mintToken(svm, admin, tokenYMint, admin, admin.address);
    await mintToken(svm, admin, tokenCMint, admin, admin.address);

    await mintToken(svm, admin, tokenXMint, admin, user.address);
    await mintToken(svm, admin, tokenYMint, admin, user.address);
    await mintToken(svm, admin, tokenCMint, admin, user.address);
  });

  function mintOf(side: TokenSide): Address {
    return side === "X" ? tokenXMint : tokenYMint;
  }

  // One DAMM V2 pool per pool token stands in for the Jupiter leg from token C to it.
  async function mockJupiterLegs(
    sides: TokenSide[],
    intermediateMints: Address[] = [],
  ) {
    const cpAmm = new CpAmm(createSvmRpc(svm));
    const routes: JupiterMockRoute[] = [];
    for (const side of sides) {
      const outputMint = mintOf(side);
      const swapPool = await createDammV2Pool({
        svm,
        creator: admin,
        tokenAMint: tokenCMint,
        tokenBMint: outputMint,
        sqrtPrice: SQRT_PRICE_50A_50B,
      });
      const quote = cpAmm.getQuote({
        inAmount: zapInAmount,
        inputTokenMint: tokenCMint,
        slippage: 50,
        poolState: getDammV2Pool(svm, swapPool),
        currentTime: svm.getClock().unixTimestamp,
        currentSlot: svm.getClock().slot,
        tokenADecimal: 9,
        tokenBDecimal: 9,
      });
      routes.push({
        outputMint,
        swapPool,
        outAmount: quote.swapOutAmount,
        intermediateMints,
      });
    }
    restoreJupiterFetch = mockJupiterFetch(
      svm,
      user.address,
      tokenCMint,
      routes,
    ).restore;
  }

  // Send the zap-in instructions packed into as few v0 transactions as fit, each with the maximum compute limit.
  async function sendZapIn(
    result: {
      position: KeyPairSigner;
    } & ZapInstructionsResponse,
  ) {
    await sendV0Instructions(
      svm,
      result.instructions,
      result.addressesByLookupTableAddress,
      user,
      1_400_000,
    );
  }

  async function expectPosition(
    lbPair: Address,
    position: Address,
    range: { minDeltaId: number; maxDeltaId: number },
  ) {
    const { activeId } = getLbPair(svm, lbPair);
    const { positionData } = await getDlmmPosition(svm, lbPair, position);

    expect(positionData.owner).toBe(user.address);
    expect(positionData.lowerBinId).toBe(activeId + range.minDeltaId);
    expect(positionData.upperBinId).toBe(activeId + range.maxDeltaId);
    return positionData;
  }

  for (const { version } of JUPITER_API_VERSION_CASES) {
    describe(`with Jupiter API ${version}`, () => {
      const config = { jupiterApiVersion: version };

      it("zap in indirect - tokenC into tokenX-tokenY pool (proportional split)", async () => {
        const lbPair = await createSeededDlmmPool(
          svm,
          admin,
          tokenXMint,
          tokenYMint,
        );
        await mockJupiterLegs(["X", "Y"]);

        const result = await zapInDlmmIndirect(
          svm,
          user,
          tokenCMint,
          lbPair,
          zapInAmount,
          { binDelta },
          config,
        );

        await sendZapIn(result);

        const positionData = await expectPosition(
          lbPair,
          result.position.address,
          { minDeltaId: -binDelta, maxDeltaId: binDelta },
        );
        expect(positionData.totalXAmountExcludeTransferFee > 0n).toBe(true);
        expect(positionData.totalYAmountExcludeTransferFee > 0n).toBe(true);
      });

      // Both Jupiter swaps route through token D, so each one's setup creates the user's token D
      // account, next to the input and output accounts the zap creates as well.
      it("zap in indirect - creates each token account once, including a route's intermediate token", async () => {
        const lbPair = await createSeededDlmmPool(
          svm,
          admin,
          tokenXMint,
          tokenYMint,
        );
        const tokenDMint = await createToken(svm, admin, admin.address, null);
        await mockJupiterLegs(["X", "Y"], [tokenDMint]);

        const result = await zapInDlmmIndirect(
          svm,
          user,
          tokenCMint,
          lbPair,
          zapInAmount,
          { binDelta },
          config,
        );

        const createdAccounts = result.instructions
          .filter(isCreateAtaInstruction)
          .map((ix) => ix.accounts![1].address);
        expect(new Set(createdAccounts).size).toBe(createdAccounts.length);
        const userTokenD = await getAssociatedTokenAddress(
          tokenDMint,
          user.address,
          getTokenProgram(svm, tokenDMint),
        );
        expect(createdAccounts).toContain(userTokenD);

        await sendZapIn(result);

        expect(svm.getAccount(userTokenD).exists).toBe(true);
      });

      // A single-sided position sits entirely on one side of the active bin and only takes
      // that side's token, the DLMM counterpart of a DAMM V2 pool priced at its bound.
      for (const side of ["X", "Y"] as const) {
        const singleSided =
          side === "X" ? DlmmSingleSided.X : DlmmSingleSided.Y;
        const range =
          side === "X"
            ? { minDeltaId: 0, maxDeltaId: binDelta }
            : { minDeltaId: -binDelta, maxDeltaId: 0 };
        const other: TokenSide = side === "X" ? "Y" : "X";

        it(`zap in indirect - tokenC into single-sided token${side} position`, async () => {
          const lbPair = await createSeededDlmmPool(
            svm,
            admin,
            tokenXMint,
            tokenYMint,
          );
          await mockJupiterLegs([side]);

          const pre = await snapshotUserBalances(svm, lbPair, user.address);

          const result = await zapInDlmmIndirect(
            svm,
            user,
            tokenCMint,
            lbPair,
            zapInAmount,
            { binDelta, singleSided },
            config,
          );

          await sendZapIn(result);

          // The other pool token is never touched.
          const post = await snapshotUserBalances(svm, lbPair, user.address);
          expect(balanceOf(post, other) === balanceOf(pre, other)).toBe(true);

          // Only the deposited token goes in, but shares in the active bin claim a slice of
          // both reserves, so the other side is small rather than zero.
          const positionData = await expectPosition(
            lbPair,
            result.position.address,
            range,
          );
          const deposited =
            side === "X"
              ? positionData.totalXAmountExcludeTransferFee
              : positionData.totalYAmountExcludeTransferFee;
          const rest =
            side === "X"
              ? positionData.totalYAmountExcludeTransferFee
              : positionData.totalXAmountExcludeTransferFee;
          expect(deposited > 0n).toBe(true);
          expect(deposited > rest).toBe(true);
        });
      }
    });
  }
});
