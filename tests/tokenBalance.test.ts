import {
  createNoopSigner,
  createSolanaRpcFromTransport,
  generateKeyPairSigner,
  getBase64Decoder,
  none,
  type Address,
} from "@solana/kit";
import { NATIVE_MINT } from "@meteora-ag/dlmm";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  AccountState,
  getMintSize,
  getTokenEncoder,
  getTokenSize,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import { beforeAll, describe, it, expect } from "vitest";

import { getTokenAccountBalance } from "../src/helpers/token";
import type { ZapRpc } from "../src/types";
import { Zap } from "../src/zap";
import { getAssociatedTokenAddress } from "./helpers";

const RENT = 2_039_280;
// Token-2022 `AccountType`, the byte after the base token account or the padded mint
const MINT_TYPE = 1;
const ACCOUNT_TYPE = 2;
const RAW_AMOUNT = BigInt("10000000000000000001");

type Account = { owner: Address; data: Uint8Array; lamports: number };

function tokenAccount(mint: Address, owner: Address, programId: Address) {
  const data = getTokenEncoder().encode({
    mint,
    owner,
    amount: RAW_AMOUNT,
    delegate: none(),
    state: AccountState.Initialized,
    isNative: none(),
    delegatedAmount: 0n,
    closeAuthority: none(),
    extensions: none(),
  });
  return account(programId, new Uint8Array(data));
}

function account(owner: Address, data: Uint8Array, lamports = RENT): Account {
  return { owner, data, lamports };
}

function rpcFor(
  accounts: Map<string, Account | "throw">,
  rent: number | "throw" = RENT,
): ZapRpc {
  return createSolanaRpcFromTransport(
    async <TResponse>({ payload }: { payload: unknown }) => {
      const { id, method, params } = payload as {
        id: string;
        method: string;
        params: [Address];
      };
      const ok = (result: unknown) =>
        ({ jsonrpc: "2.0", id, result }) as TResponse;

      if (method === "getMinimumBalanceForRentExemption") {
        if (rent === "throw") {
          throw new Error("503");
        }
        return ok(rent);
      }

      const accountInfo = accounts.get(params[0]);
      if (accountInfo === "throw") {
        throw new Error("503");
      }
      return ok({
        context: { slot: 0 },
        value: accountInfo
          ? {
              owner: accountInfo.owner,
              data: [getBase64Decoder().decode(accountInfo.data), "base64"],
              lamports: accountInfo.lamports,
              executable: false,
              rentEpoch: 0,
              space: accountInfo.data.length,
            }
          : null,
      });
    },
  );
}

async function thrown(run: () => Promise<unknown>): Promise<Error | undefined> {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }
  return undefined;
}

describe("token account balance", () => {
  let owner: Address;
  let mint: Address;

  beforeAll(async () => {
    owner = (await generateKeyPairSigner()).address;
    mint = (await generateKeyPairSigner()).address;
  });

  it("returns zero when the account is missing", async () => {
    const ata = await getAssociatedTokenAddress(
      mint,
      owner,
      TOKEN_PROGRAM_ADDRESS,
    );
    const balance = await getTokenAccountBalance(rpcFor(new Map()), ata, {
      mint,
      owner,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
    });
    expect(balance).toBe(0n);
  });

  for (const programId of [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS]) {
    const name =
      programId === TOKEN_PROGRAM_ADDRESS ? "spl token" : "token-2022";
    it(`returns the raw ${name} amount`, async () => {
      const ata = await getAssociatedTokenAddress(mint, owner, programId);
      const balance = await getTokenAccountBalance(
        rpcFor(new Map([[ata, tokenAccount(mint, owner, programId)]])),
        ata,
      );
      expect(balance).toBe(RAW_AMOUNT);
    });
  }

  it("returns the raw amount of a token-2022 account with extensions", async () => {
    const ata = await getAssociatedTokenAddress(
      mint,
      owner,
      TOKEN_2022_PROGRAM_ADDRESS,
    );
    const { data } = tokenAccount(mint, owner, TOKEN_2022_PROGRAM_ADDRESS);
    const balance = await getTokenAccountBalance(
      rpcFor(
        new Map([
          [
            ata,
            account(
              TOKEN_2022_PROGRAM_ADDRESS,
              Buffer.concat([data, Buffer.from([ACCOUNT_TYPE, 0, 0, 0, 0])]),
            ),
          ],
        ]),
      ),
      ata,
    );
    expect(balance).toBe(RAW_AMOUNT);
  });

  // A token-2022 mint with extensions is padded to the token account size, so only its account
  // type tells it from a token account.
  for (const { name, programId, data } of [
    {
      name: "an spl token mint",
      programId: TOKEN_PROGRAM_ADDRESS,
      data: Buffer.alloc(getMintSize()),
    },
    {
      name: "a token-2022 mint with extensions",
      programId: TOKEN_2022_PROGRAM_ADDRESS,
      data: Buffer.concat([
        Buffer.alloc(getTokenSize()),
        Buffer.from([MINT_TYPE, 0, 0, 0, 0]),
      ]),
    },
  ]) {
    it(`throws when the account is ${name}`, async () => {
      const address = (await generateKeyPairSigner()).address;
      const error = await thrown(() =>
        getTokenAccountBalance(
          rpcFor(new Map([[address, account(programId, data)]])),
          address,
        ),
      );
      expect(error?.message).toBe(`Could not read token account ${address}`);
    });
  }

  it("returns zero for an uninitialized associated token account", async () => {
    const ata = await getAssociatedTokenAddress(
      mint,
      owner,
      TOKEN_PROGRAM_ADDRESS,
    );
    const balance = await getTokenAccountBalance(
      rpcFor(
        new Map([
          [ata, account(SYSTEM_PROGRAM_ADDRESS, Buffer.alloc(0), RENT + 50)],
        ]),
      ),
      ata,
      { mint, owner, tokenProgram: TOKEN_PROGRAM_ADDRESS },
    );
    expect(balance).toBe(0n);
  });

  describe("uninitialized wrapped SOL account", () => {
    const balanceWith = async (
      lamports: number,
      rent: number | "throw" = RENT,
    ) => {
      const ata = await getAssociatedTokenAddress(NATIVE_MINT, owner);
      return getTokenAccountBalance(
        rpcFor(
          new Map([
            [ata, account(SYSTEM_PROGRAM_ADDRESS, Buffer.alloc(0), lamports)],
          ]),
          rent,
        ),
        ata,
        { mint: NATIVE_MINT, owner, tokenProgram: TOKEN_PROGRAM_ADDRESS },
      );
    };

    it("keeps the lamports above rent", async () => {
      expect(await balanceWith(RENT + 12345)).toBe(12345n);
    });

    for (const lamports of [RENT, RENT - 1]) {
      it(`returns zero with ${lamports === RENT ? "exactly" : "less than"} rent`, async () => {
        expect(await balanceWith(lamports)).toBe(0n);
      });
    }

    it("throws when the rent lookup fails", async () => {
      const error = await thrown(() => balanceWith(RENT + 12345, "throw"));
      expect(error?.message).toBe("503");
    });
  });

  it("throws for an uninitialized account without the associated token account details", async () => {
    const ata = await getAssociatedTokenAddress(
      mint,
      owner,
      TOKEN_PROGRAM_ADDRESS,
    );
    const error = await thrown(() =>
      getTokenAccountBalance(
        rpcFor(
          new Map([[ata, account(SYSTEM_PROGRAM_ADDRESS, Buffer.alloc(0))]]),
        ),
        ata,
      ),
    );
    expect(error?.message).toBe(`Could not read token account ${ata}`);
  });

  it("throws when the account is not the associated token account", async () => {
    const other = (await generateKeyPairSigner()).address;
    const error = await thrown(() =>
      getTokenAccountBalance(
        rpcFor(
          new Map([[other, account(SYSTEM_PROGRAM_ADDRESS, Buffer.alloc(0))]]),
        ),
        other,
        { mint, owner, tokenProgram: TOKEN_PROGRAM_ADDRESS },
      ),
    );
    expect(error?.message).toBe(`Could not read token account ${other}`);
  });

  it("throws when the account lookup fails", async () => {
    const ata = await getAssociatedTokenAddress(
      mint,
      owner,
      TOKEN_PROGRAM_ADDRESS,
    );
    const error = await thrown(() =>
      getTokenAccountBalance(rpcFor(new Map([[ata, "throw"]])), ata, {
        mint,
        owner,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
      }),
    );
    expect(error?.message).toBe("503");
  });

  it("zapOutThroughJupiter throws when the balance lookup fails", async () => {
    const inputTokenAccount = await getAssociatedTokenAddress(mint, owner);
    const zap = new Zap(rpcFor(new Map([[inputTokenAccount, "throw"]])));
    const error = await thrown(() =>
      zap.zapOutThroughJupiter({
        user: createNoopSigner(owner),
        inputMint: mint,
        outputMint: NATIVE_MINT,
        inputTokenProgram: TOKEN_PROGRAM_ADDRESS,
        outputTokenProgram: TOKEN_PROGRAM_ADDRESS,
        jupiterSwapResponse: {
          swapInstruction: {
            programId: TOKEN_PROGRAM_ADDRESS,
            accounts: [],
            data: "",
          },
        },
        maxSwapAmount: 1n,
        percentageToZapOut: 100,
      }),
    );
    expect(error?.message).toBe("503");
  });
});
