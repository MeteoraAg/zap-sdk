import {
  generateKeyPairSigner,
  getAddressEncoder,
  lamports,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { LiteSVM } from "litesvm";
import {
  ACCESS_REGISTRY_PROGRAM_ADDRESS,
  ActivationType,
  BaseFeeMode,
  CollectFeeMode,
  DecodedPosition,
  DlmmProClient,
  DLMM_PRO_PROGRAM_ADDRESS,
  OperatorPermission,
  Pool,
  TickRange,
  deriveEventAuthority,
  deriveOperator,
  derivePosition,
  deriveStaticConfig,
  deriveTokenBadge,
  encodeFixedBaseFeeData,
  getAmountsFromLiquidity,
  getCreateStaticConfigInstructionAsync,
  getOperatorEncoder,
} from "@meteora-ag/dlmm-pro-sdk";

import { createSvmRpc } from "./rpc";
import { signAndSendTransaction } from "./svm";

export const DLMM_PRO_TICK_SPACING = 1;
// Price 1, so the pool starts at tick 0.
export const DLMM_PRO_INIT_SQRT_PRICE = 1n << 64n;
export const DLMM_PRO_SEED_TICK_RANGE: TickRange = {
  tickLowerId: -128,
  tickUpperId: 128,
};
// Admin seeds the pool with far more than the user deposits or swaps, so a swap of the user's
// whole position stays inside the seeded range.
export const DLMM_PRO_SEED_LIQUIDITY = 10000000000000000n;
export const DLMM_PRO_LIQUIDITY = 10000000000000n;

const U64_MAX = 18446744073709551615n;
const STATIC_CONFIG_INDEX = 0n;
const BASE_FEE_NUMERATOR = 1_000_000; // 10 bps

export function createDlmmProClient(svm: LiteSVM): DlmmProClient {
  return new DlmmProClient(createSvmRpc(svm));
}

export function getDlmmProPool(svm: LiteSVM, pool: Address): Promise<Pool> {
  return createDlmmProClient(svm).state.fetchPool(pool);
}

export function getDlmmProOutputMint(
  poolState: Pool,
  inputTokenMint: Address,
): Address {
  return poolState.tokenXMint === inputTokenMint
    ? poolState.tokenYMint
    : poolState.tokenXMint;
}

// The ranges of a position, in the order they were opened.
export async function getDlmmProPositionRanges(
  svm: LiteSVM,
  nftMint: Address,
): Promise<DecodedPosition[]> {
  const { positions } = await createDlmmProClient(
    svm,
  ).state.fetchPositionArrayWithPositions(await derivePosition(nftMint), {
    withReward: false,
  });
  return positions;
}

// Only the hardcoded DLMM Pro admin can create an operator, so write the operator account into the
// SVM.
async function setDlmmProOperator(
  svm: LiteSVM,
  whitelistedAddress: Address,
  permissions: OperatorPermission[],
): Promise<void> {
  const data = getOperatorEncoder().encode({
    whitelistedAddress,
    permission: permissions.reduce(
      (bitmask, permission) => bitmask | (1n << BigInt(permission)),
      0n,
    ),
  });
  svm.setAccount({
    address: await deriveOperator(whitelistedAddress),
    data,
    executable: false,
    lamports: lamports(svm.minimumBalanceForRentExemption(BigInt(data.length))),
    programAddress: DLMM_PRO_PROGRAM_ADDRESS,
    space: BigInt(data.length),
  });
}

// DLMM Pro only takes a mint with a transfer hook when it has a token badge.
export async function createDlmmProTokenBadge(
  svm: LiteSVM,
  tokenMint: Address,
): Promise<Address> {
  const tokenBadge = await deriveTokenBadge(tokenMint);
  // discriminator, mint and padding
  const data = new Uint8Array([
    ...[116, 219, 204, 229, 249, 116, 255, 150],
    ...getAddressEncoder().encode(tokenMint),
    ...new Uint8Array(32),
  ]);
  const space = BigInt(data.length);
  svm.setAccount({
    address: tokenBadge,
    data,
    executable: false,
    lamports: lamports(svm.minimumBalanceForRentExemption(space)),
    programAddress: ACCESS_REGISTRY_PROGRAM_ADDRESS,
    space,
  });
  return tokenBadge;
}

type DlmmProTokenBadges = { tokenBadgeX?: Address; tokenBadgeY?: Address };

export async function createDlmmProPool(
  svm: LiteSVM,
  creator: KeyPairSigner,
  tokenXMint: Address,
  tokenYMint: Address,
  tokenBadges: DlmmProTokenBadges = {},
): Promise<Address> {
  const client = createDlmmProClient(svm);
  await setDlmmProOperator(svm, creator.address, [
    OperatorPermission.CreateConfigKey,
  ]);

  const config = await deriveStaticConfig(STATIC_CONFIG_INDEX);
  const createConfigIx = await getCreateStaticConfigInstructionAsync({
    config,
    operator: await deriveOperator(creator.address),
    signer: creator,
    payer: creator,
    eventAuthority: await deriveEventAuthority(),
    program: DLMM_PRO_PROGRAM_ADDRESS,
    index: STATIC_CONFIG_INDEX,
    configParameters: {
      poolFees: {
        baseFeeParameter: {
          baseFeeMode: BaseFeeMode.Fixed,
          data: encodeFixedBaseFeeData(BASE_FEE_NUMERATOR),
        },
        dynamicFeeParameter: null,
      },
      tickSpacing: DLMM_PRO_TICK_SPACING,
      collectFeeMode: CollectFeeMode.OutputToken,
      activationType: ActivationType.Timestamp,
      extensions: 0,
      poolCreatorAuthority: null,
    },
  });
  await signAndSendTransaction(svm, [createConfigIx], creator);

  const { instructions, pool } =
    await client.pool.initializePoolWithStaticConfig({
      config,
      tokenXMint,
      tokenYMint,
      creator: creator.address,
      payer: creator,
      initialSqrtPrice: DLMM_PRO_INIT_SQRT_PRICE,
      ...tokenBadges,
    });
  await signAndSendTransaction(svm, instructions, creator);

  return pool;
}

// Returns the position NFT mint. The DLMM Pro SDK wraps `maxAmountY` when token Y is SOL, so a SOL
// pool needs an amount the owner holds.
export async function openDlmmProPositionAndAddLiquidity(
  svm: LiteSVM,
  owner: KeyPairSigner,
  pool: Address,
  tickRange: TickRange,
  liquidity: bigint,
  maxAmountY: bigint = U64_MAX,
): Promise<Address> {
  const client = createDlmmProClient(svm);
  const { tokenXMint, tokenYMint } = await client.state.fetchPool(pool);
  const nftMint = await generateKeyPairSigner();

  const { instructions: openPositionIxs } = await client.position.openPosition({
    pool,
    owner: owner.address,
    payer: owner,
    nftMint,
    tickRanges: [tickRange],
  });
  await signAndSendTransaction(svm, openPositionIxs, owner);

  const { instructions: addLiquidityIxs } = await client.position.addLiquidity({
    pool,
    nftMint: nftMint.address,
    owner: owner.address,
    signer: owner,
    tokenXMint,
    tokenYMint,
    tickRanges: [tickRange],
    parameters: {
      maxAmountX: U64_MAX,
      maxAmountY,
      expectedLayoutVersion: null,
      bitmap: 1n,
      liquidities: [liquidity],
    },
  });
  await signAndSendTransaction(svm, addLiquidityIxs, owner);

  return nftMint.address;
}

// Create a pool and seed it with admin liquidity so a later swap has something to trade against.
export async function createSeededDlmmProPool(
  svm: LiteSVM,
  admin: KeyPairSigner,
  tokenXMint: Address,
  tokenYMint: Address,
  tokenBadges?: DlmmProTokenBadges,
): Promise<Address> {
  const pool = await createDlmmProPool(
    svm,
    admin,
    tokenXMint,
    tokenYMint,
    tokenBadges,
  );
  await openDlmmProPositionAndAddLiquidity(
    svm,
    admin,
    pool,
    DLMM_PRO_SEED_TICK_RANGE,
    DLMM_PRO_SEED_LIQUIDITY,
  );
  return pool;
}

// Seed a pool, add liquidity for `user`, and build (but not send) the remove-liquidity instructions,
// returning the amounts of `inputTokenMint` and of the other token they withdraw.
export async function setupDlmmProPoolAndRemoveLiquidity(
  svm: LiteSVM,
  admin: KeyPairSigner,
  user: KeyPairSigner,
  tokenXMint: Address,
  tokenYMint: Address,
  inputTokenMint: Address,
): Promise<{
  pool: Address;
  removeLiquidityIxs: Instruction[];
  estimatedAmountIn: bigint;
  estimatedAmountOut: bigint;
}> {
  const pool = await createSeededDlmmProPool(
    svm,
    admin,
    tokenXMint,
    tokenYMint,
  );
  const nftMint = await openDlmmProPositionAndAddLiquidity(
    svm,
    user,
    pool,
    DLMM_PRO_SEED_TICK_RANGE,
    DLMM_PRO_LIQUIDITY,
  );

  const client = createDlmmProClient(svm);
  const poolState = await client.state.fetchPool(pool);
  const { instructions: removeLiquidityIxs } =
    await client.position.removeLiquidity({
      pool,
      nftMint,
      owner: user.address,
      signer: user,
      tokenXMint,
      tokenYMint,
      tickRanges: [DLMM_PRO_SEED_TICK_RANGE],
      parameters: {
        minAmountX: 0n,
        minAmountY: 0n,
        expectedLayoutVersion: null,
        bitmap: 1n,
        liquidities: [DLMM_PRO_LIQUIDITY],
      },
    });

  const { amountX, amountY } = getAmountsFromLiquidity({
    tickCurrentId: poolState.tickCurrentId,
    currentSqrtPrice: poolState.sqrtPrice,
    liquidity: -DLMM_PRO_LIQUIDITY,
    ...DLMM_PRO_SEED_TICK_RANGE,
  });

  const [estimatedAmountIn, estimatedAmountOut] =
    poolState.tokenXMint === inputTokenMint
      ? [amountX, amountY]
      : [amountY, amountX];

  return { pool, removeLiquidityIxs, estimatedAmountIn, estimatedAmountOut };
}
