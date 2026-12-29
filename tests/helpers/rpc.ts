import {
  createSolanaRpcFromTransport,
  getAddressDecoder,
  getArrayDecoder,
  getBase64Decoder,
  getStructDecoder,
  getU64Decoder,
  getU8Decoder,
  offsetDecoder,
  type Address,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import type { LiteSVM } from "litesvm";

import {
  ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
  LOOKUP_TABLE_META_SIZE,
} from "./lookupTable";

type JsonRpcRequest = {
  id: string;
  method: string;
  params: unknown[];
};

// The fields of an active lookup table without an authority, after its 4-byte type index
const lookupTableDecoder = offsetDecoder(
  getStructDecoder([
    ["deactivationSlot", getU64Decoder()],
    ["lastExtendedSlot", getU64Decoder()],
    ["lastExtendedSlotStartIndex", getU8Decoder()],
  ]),
  { preOffset: () => 4 },
);

const lookupTableAddressesDecoder = offsetDecoder(
  getArrayDecoder(getAddressDecoder(), { size: "remainder" }),
  { preOffset: () => LOOKUP_TABLE_META_SIZE },
);

function encodeAccount(svm: LiteSVM, address: Address, encoding: string) {
  const account = svm.getAccount(address);
  if (!account.exists) {
    return null;
  }
  const { data, programAddress } = account;
  const parsed =
    encoding === "jsonParsed" &&
    programAddress === ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS;
  return {
    lamports: account.lamports,
    owner: programAddress,
    data: parsed
      ? {
          program: "address-lookup-table",
          parsed: {
            type: "lookupTable",
            info: {
              ...lookupTableDecoder.decode(data),
              addresses: lookupTableAddressesDecoder.decode(data),
            },
          },
          space: data.length,
        }
      : [getBase64Decoder().decode(data), "base64"],
    executable: account.executable,
    rentEpoch: 0,
    space: data.length,
  };
}

function respond(svm: LiteSVM, { id, method, params }: JsonRpcRequest) {
  const context = { slot: Number(svm.getClock().slot) };
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });

  switch (method) {
    case "getAccountInfo": {
      const [address, { encoding }] = params as [Address, { encoding: string }];
      return ok({ context, value: encodeAccount(svm, address, encoding) });
    }
    case "getMultipleAccounts": {
      const [addresses, { encoding }] = params as [
        Address[],
        { encoding: string },
      ];
      return ok({
        context,
        value: addresses.map((address) =>
          encodeAccount(svm, address, encoding),
        ),
      });
    }
    default:
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32601,
          message: `LiteSVM RPC does not support method: ${method}`,
        },
      };
  }
}

/**
 * A Kit RPC whose JSON-RPC transport is served from LiteSVM state, so the SDK
 * reads the local bank instead of a live RPC node.
 */
export function createSvmRpc(svm: LiteSVM): Rpc<SolanaRpcApi> {
  return createSolanaRpcFromTransport(
    async <TResponse>({ payload }: { payload: unknown }) =>
      respond(svm, payload as JsonRpcRequest) as TResponse,
  );
}
