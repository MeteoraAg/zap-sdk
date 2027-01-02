import { address, getBase16Decoder } from "@solana/kit";
import {
  BIN_ARRAY_BITMAP_SIZE,
  EXTENSION_BINARRAY_BITMAP_SIZE,
} from "@meteora-ag/dlmm";
import { JupiterApiVersion, type JupiterInstructionLayout } from "./types";

export const JUP_V6_PROGRAM_ADDRESS = address(
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
);
export const DAMM_V2_PROGRAM_ADDRESS = address(
  "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG",
);
export const DLMM_PROGRAM_ADDRESS = address(
  "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo",
);
export const DLMM_PRO_PROGRAM_ADDRESS = address(
  "dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n",
);
export const MEMO_PROGRAM_ADDRESS = address(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
);

export const BIN_ARRAY_INDEX_BOUND = [
  -BIN_ARRAY_BITMAP_SIZE * (EXTENSION_BINARRAY_BITMAP_SIZE + 1n),
  BIN_ARRAY_BITMAP_SIZE * (EXTENSION_BINARRAY_BITMAP_SIZE + 1n) - 1n,
];

export const DLMM_SWAP_DISCRIMINATOR = [65, 75, 63, 76, 235, 91, 91, 136];
export const AMOUNT_IN_DLMM_OFFSET = 8;

/**
 * @deprecated Only correct for the `route` and `shared_accounts_route` Jupiter instructions. The offset depends on the instruction variant, and the SDK finds it for each one itself.
 * Offset for amount_in in reverse order of jupiter Route instruction data:
 * amount_in(u64) + quoted_out_amount(64) + slippage_bps(u16) + platform_fee_bps(u8) = 19 bytes
 */
export const AMOUNT_IN_JUP_V6_REVERSE_OFFSET = 19;

// Anchor discriminators of the Jupiter v6 swap instructions (see tests/fixtures/jupiter.json)
export const JUP_V6_ROUTE_DISCRIMINATOR = [
  229, 23, 203, 151, 122, 227, 173, 42,
];
export const JUP_V6_SHARED_ACCOUNTS_ROUTE_DISCRIMINATOR = [
  193, 32, 155, 51, 65, 214, 156, 129,
];
export const JUP_V6_ROUTE_V2_DISCRIMINATOR = [
  187, 100, 250, 204, 49, 196, 175, 20,
];
export const JUP_V6_SHARED_ACCOUNTS_ROUTE_V2_DISCRIMINATOR = [
  209, 152, 83, 147, 124, 254, 216, 233,
];
// From Jupiter's on-chain IDL, the fixture does not have them
export const JUP_V6_ROUTE_WITH_ATTESTATION_DISCRIMINATOR = [
  160, 117, 44, 52, 220, 77, 81, 64,
];
export const JUP_V6_SHARED_ACCOUNTS_ROUTE_WITH_ATTESTATION_DISCRIMINATOR = [
  37, 46, 249, 126, 201, 162, 56, 202,
];

const toHex = (discriminator: number[]) =>
  getBase16Decoder().decode(Uint8Array.from(discriminator));

// Where amount_in sits in the instruction data and which accounts are the user transfer authority
// and the destination, keyed by the hex of the 8-byte discriminator.
// v1 (route, shared_accounts_route): route_plan vec comes first, so amount_in is found from the end:
//   amount_in(u64) + quoted_out_amount(u64) + slippage_bps(u16) + platform_fee_bps(u8) = 19 bytes.
// v2 (route_v2, shared_accounts_route_v2): amount_in comes right after the discriminator (and the u8 id for shared).
// The attested variants are the v2 instructions with Jupiter's signature after the arguments.
export const JUPITER_INSTRUCTION_LAYOUTS: Record<
  string,
  JupiterInstructionLayout
> = {
  // route
  [toHex(JUP_V6_ROUTE_DISCRIMINATOR)]: {
    amountInOffset: (dataLength) =>
      dataLength - AMOUNT_IN_JUP_V6_REVERSE_OFFSET,
    userTransferAuthorityIndex: 1,
    destinationTokenAccountIndexes: [3, 4],
  },
  // shared_accounts_route
  [toHex(JUP_V6_SHARED_ACCOUNTS_ROUTE_DISCRIMINATOR)]: {
    amountInOffset: (dataLength) =>
      dataLength - AMOUNT_IN_JUP_V6_REVERSE_OFFSET,
    userTransferAuthorityIndex: 2,
    destinationTokenAccountIndexes: [6],
  },
  // route_v2
  [toHex(JUP_V6_ROUTE_V2_DISCRIMINATOR)]: {
    amountInOffset: () => 8,
    userTransferAuthorityIndex: 0,
    destinationTokenAccountIndexes: [2, 7],
  },
  // shared_accounts_route_v2
  [toHex(JUP_V6_SHARED_ACCOUNTS_ROUTE_V2_DISCRIMINATOR)]: {
    amountInOffset: () => 9,
    userTransferAuthorityIndex: 1,
    destinationTokenAccountIndexes: [5],
  },
  // route_with_attestation
  [toHex(JUP_V6_ROUTE_WITH_ATTESTATION_DISCRIMINATOR)]: {
    amountInOffset: () => 8,
    userTransferAuthorityIndex: 0,
    destinationTokenAccountIndexes: [2, 7],
    isAttested: true,
  },
  // shared_accounts_route_with_attestation
  [toHex(JUP_V6_SHARED_ACCOUNTS_ROUTE_WITH_ATTESTATION_DISCRIMINATOR)]: {
    amountInOffset: () => 9,
    userTransferAuthorityIndex: 1,
    destinationTokenAccountIndexes: [5],
    isAttested: true,
  },
};

// Offset for amount_in for damm v2 pool:
export const AMOUNT_IN_DAMM_V2_OFFSET = 8;
export const DAMM_V2_SWAP_DISCRIMINATOR = [
  248, 198, 158, 145, 225, 117, 135, 200,
];

export const AMOUNT_IN_DLMM_PRO_OFFSET = 8;

export const DEFAULT_JUPITER_API_URL = "https://api.jup.ag";
export const DEFAULT_JUPITER_API_VERSION = JupiterApiVersion.V2;

// The least a zap plans for each token its position takes: one unit to deposit, one for the rounding
// of the swap and up to three for Token 2022 transfer fees, which take at least one unit each into
// the swap, out of it and into the pool.
export const MIN_DEPOSIT_UNITS = 5n;
