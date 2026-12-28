import {
  address,
  getAddressEncoder,
  getArrayEncoder,
  getU32Encoder,
  getU64Encoder,
  lamports,
  type Address,
} from "@solana/kit";
import { LiteSVM } from "litesvm";

export const ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS = address(
  "AddressLookupTab1e1111111111111111111111111",
);
export const LOOKUP_TABLE_META_SIZE = 56;
const LOOKUP_TABLE_TYPE_INDEX = 1;
const U64_MAX = BigInt("0xffffffffffffffff");

// Serializes an active lookup table without an authority, in the layout the address lookup table program reads.
function serializeLookupTable(addresses: Address[]): Uint8Array {
  const data = new Uint8Array(LOOKUP_TABLE_META_SIZE + addresses.length * 32);
  data.set(getU32Encoder().encode(LOOKUP_TABLE_TYPE_INDEX));
  data.set(getU64Encoder().encode(U64_MAX), 4);
  data.set(
    getArrayEncoder(getAddressEncoder(), { size: "remainder" }).encode(
      addresses,
    ),
    LOOKUP_TABLE_META_SIZE,
  );
  return data;
}

// Writes an active lookup table holding `addresses` into the SVM. Moves the clock past slot 0,
// because a table's addresses only resolve in slots after `lastExtendedSlot` (0 here).
export function setLookupTable(
  svm: LiteSVM,
  key: Address,
  addresses: Address[],
): void {
  const data = serializeLookupTable(addresses);
  svm.setAccount({
    address: key,
    data,
    executable: false,
    lamports: lamports(svm.minimumBalanceForRentExemption(BigInt(data.length))),
    programAddress: ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
    space: BigInt(data.length),
  });
  if (svm.getClock().slot === 0n) {
    svm.warpToSlot(1n);
  }
}
