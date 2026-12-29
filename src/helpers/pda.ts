import {
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type ReadonlyUint8Array,
} from "@solana/kit";
import {
  DAMM_V2_PROGRAM_ADDRESS,
  DLMM_PRO_PROGRAM_ADDRESS,
  DLMM_PROGRAM_ADDRESS,
} from "../constants";
import { ZAP_PROGRAM_ADDRESS } from "../generated";

async function derive(
  programAddress: Address,
  seeds: (ReadonlyUint8Array | string)[],
): Promise<Address> {
  const [address] = await getProgramDerivedAddress({ programAddress, seeds });
  return address;
}

export function deriveDammV2EventAuthority(): Promise<Address> {
  return derive(DAMM_V2_PROGRAM_ADDRESS, ["__event_authority"]);
}

export function deriveDammV2PoolAuthority(): Promise<Address> {
  return derive(DAMM_V2_PROGRAM_ADDRESS, ["pool_authority"]);
}

export function deriveLedgerAccount(owner: Address): Promise<Address> {
  return derive(ZAP_PROGRAM_ADDRESS, [
    "user_ledger",
    getAddressEncoder().encode(owner),
  ]);
}

export function deriveDlmmEventAuthority(): Promise<Address> {
  return derive(DLMM_PROGRAM_ADDRESS, ["__event_authority"]);
}

export function deriveDlmmProEventAuthority(): Promise<Address> {
  return derive(DLMM_PRO_PROGRAM_ADDRESS, ["__event_authority"]);
}
