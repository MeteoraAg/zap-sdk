import {
  AccountRole,
  assertAccountExists,
  generateKeyPairSigner,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { LiteSVM } from "litesvm";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  getTransferCheckedInstruction,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import {
  BaseFeeMode,
  CollectFeeMode,
  CP_AMM_PROGRAM_ADDRESS,
  decodePool,
  decodePosition,
  deriveConfigAddress,
  deriveCustomizablePoolAddress,
  deriveEventAuthority,
  deriveOperatorAddress,
  derivePoolAddress,
  derivePoolAuthority,
  derivePositionAddress,
  derivePositionNftAccount,
  encodeFeeTimeSchedulerParams,
  getAddLiquidityInstruction,
  getAmountAFromLiquidityDelta,
  getAmountBFromLiquidityDelta,
  getCreateConfigInstructionAsync,
  getCreateOperatorAccountInstructionAsync,
  getCreatePositionInstructionAsync,
  getInitializeCustomizablePoolInstructionAsync,
  getInitializePoolInstructionAsync,
  getRemoveLiquidityInstruction,
  Rounding,
  U64_MAX,
  type PoolState,
  type PositionState,
} from "@meteora-ag/cp-amm-sdk";

import { signAndSendTransaction } from "./svm";
import {
  getAssociatedTokenAddress,
  getOrCreateAta,
  getTokenBalance,
  getTokenProgram,
} from "./token";

export const LIQUIDITY_DELTA = 1844674407800459963300003758876517305n;
export const SQRT_PRICE_50A_50B = 18446744073709551616n; // 1 << 64, price = 1 (50:50)
export const SQRT_PRICE_70A_30B = 12076231902830000000n; // sqrt(3/7) * 2^64, gives price = 3/7 ≈ 0.4286 (B/A) → pool ratio 70 tokenA : 30 tokenB
export const LIQUIDITY_DELTA_2 = 18446744078004599633000037588765n;

export const SQRT_MIN_PRICE = 4295048016n;
export const SQRT_MAX_PRICE = 79226673521066979257578248091n;

const BASE_FEE = {
  data: encodeFeeTimeSchedulerParams(
    2_500_000n,
    0,
    0n,
    0n,
    BaseFeeMode.FeeTimeSchedulerLinear,
  ),
};

export function getDammV2Pool(svm: LiteSVM, pool: Address): PoolState {
  const account = decodePool(svm.getAccount(pool));
  assertAccountExists(account);
  return account.data;
}

export function getDammV2OutputMint(
  poolState: PoolState,
  inputTokenMint: Address,
): Address {
  return poolState.tokenAMint === inputTokenMint
    ? poolState.tokenBMint
    : poolState.tokenAMint;
}

export function getDammV2Position(
  svm: LiteSVM,
  position: Address,
): PositionState {
  const account = decodePosition(svm.getAccount(position));
  assertAccountExists(account);
  return account.data;
}

export async function createDammV2Pool(params: {
  svm: LiteSVM;
  creator: KeyPairSigner;
  tokenAMint: Address;
  tokenBMint: Address;
  sqrtPrice?: bigint;
  sqrtMinPrice?: bigint;
  sqrtMaxPrice?: bigint;
  liquidity?: bigint;
  collectFeeMode?: CollectFeeMode;
  compoundingFeeBps?: number;
  positionNftMint?: KeyPairSigner;
}): Promise<Address> {
  const { svm, creator, tokenAMint, tokenBMint } = params;

  const sqrtMinPrice = params.sqrtMinPrice ?? SQRT_MIN_PRICE;
  const sqrtMaxPrice = params.sqrtMaxPrice ?? SQRT_MAX_PRICE;
  const sqrtPrice = params.sqrtPrice ?? SQRT_PRICE_50A_50B;
  const liquidity = params.liquidity ?? LIQUIDITY_DELTA;
  const collectFeeMode = params.collectFeeMode ?? CollectFeeMode.OnlyB;
  const compoundingFeeBps = params.compoundingFeeBps ?? 0;

  const pool = await deriveCustomizablePoolAddress(tokenAMint, tokenBMint);

  const tokenAProgram = getTokenProgram(svm, tokenAMint);
  const tokenBProgram = getTokenProgram(svm, tokenBMint);

  const instruction = await getInitializeCustomizablePoolInstructionAsync({
    creator: creator.address,
    positionNftMint: params.positionNftMint ?? (await generateKeyPairSigner()),
    payer: creator,
    pool,
    tokenAMint,
    tokenBMint,
    payerTokenA: await getAssociatedTokenAddress(
      tokenAMint,
      creator.address,
      tokenAProgram,
    ),
    payerTokenB: await getAssociatedTokenAddress(
      tokenBMint,
      creator.address,
      tokenBProgram,
    ),
    tokenAProgram,
    tokenBProgram,
    eventAuthority: await deriveEventAuthority(),
    program: CP_AMM_PROGRAM_ADDRESS,
    params: {
      poolFees: {
        baseFee: BASE_FEE,
        compoundingFeeBps,
        padding: 0,
        dynamicFee: null,
      },
      sqrtMinPrice,
      sqrtMaxPrice,
      hasAlphaVault: false,
      liquidity,
      sqrtPrice,
      activationType: 0,
      collectFeeMode,
      activationPoint: null,
    },
  });

  await signAndSendTransaction(svm, [instruction], creator);

  return pool;
}

/**
 * Create a config-based pool using initializePool.
 * Pool address = PDA(["pool", config, maxKey, minKey]), so the same token pair
 * can have multiple pools with different configs (unlike customizable pools).
 */
export async function createDammV2PoolWithConfig(params: {
  svm: LiteSVM;
  creator: KeyPairSigner;
  tokenAMint: Address;
  tokenBMint: Address;
  configIndex: bigint;
  sqrtPrice?: bigint;
  liquidity?: bigint;
}): Promise<Address> {
  const { svm, creator, tokenAMint, tokenBMint, configIndex } = params;

  const sqrtPrice = params.sqrtPrice ?? SQRT_PRICE_50A_50B;
  const liquidity = params.liquidity ?? LIQUIDITY_DELTA;
  const eventAuthority = await deriveEventAuthority();

  // 1. Create operator for the creator
  const operatorAddress = await deriveOperatorAddress(creator.address);
  if (!svm.getAccount(operatorAddress).exists) {
    const createOperatorIx = await getCreateOperatorAccountInstructionAsync({
      whitelistedAddress: creator.address,
      signer: creator,
      payer: creator,
      permission: 1n, // permission bit 0 = CreateConfigKey
    });
    await signAndSendTransaction(
      svm,
      [
        // The program in the fixture takes two event accounts that the cp-amm SDK leaves out.
        {
          ...createOperatorIx,
          accounts: [
            ...createOperatorIx.accounts,
            { address: eventAuthority, role: AccountRole.READONLY },
            { address: CP_AMM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
          ],
        },
      ],
      creator,
    );
  }

  // 2. Create static config
  const config = await deriveConfigAddress(configIndex);
  const createConfigIx = await getCreateConfigInstructionAsync({
    config,
    operator: operatorAddress,
    signer: creator,
    payer: creator,
    eventAuthority,
    program: CP_AMM_PROGRAM_ADDRESS,
    index: configIndex,
    configParameters: {
      poolFees: {
        baseFee: BASE_FEE,
        compoundingFeeBps: 0,
        padding: 0,
        dynamicFee: null,
      },
      sqrtMinPrice: SQRT_MIN_PRICE,
      sqrtMaxPrice: SQRT_MAX_PRICE,
      vaultConfigKey: SYSTEM_PROGRAM_ADDRESS,
      poolCreatorAuthority: SYSTEM_PROGRAM_ADDRESS,
      activationType: 0,
      collectFeeMode: 1,
      permission: 0n,
    },
  });
  await signAndSendTransaction(svm, [createConfigIx], creator);

  // 3. Initialize pool
  const pool = await derivePoolAddress(config, tokenAMint, tokenBMint);

  const tokenAProgram = getTokenProgram(svm, tokenAMint);
  const tokenBProgram = getTokenProgram(svm, tokenBMint);

  const initPoolIx = await getInitializePoolInstructionAsync({
    creator: creator.address,
    positionNftMint: await generateKeyPairSigner(),
    payer: creator,
    config,
    pool,
    tokenAMint,
    tokenBMint,
    payerTokenA: await getAssociatedTokenAddress(
      tokenAMint,
      creator.address,
      tokenAProgram,
    ),
    payerTokenB: await getAssociatedTokenAddress(
      tokenBMint,
      creator.address,
      tokenBProgram,
    ),
    tokenAProgram,
    tokenBProgram,
    eventAuthority,
    program: CP_AMM_PROGRAM_ADDRESS,
    params: { liquidity, sqrtPrice, activationPoint: null },
  });

  await signAndSendTransaction(svm, [initPoolIx], creator, 350_000);

  return pool;
}

async function buildCreatePosition(user: KeyPairSigner, pool: Address) {
  const positionNftMint = await generateKeyPairSigner();
  const position = await derivePositionAddress(positionNftMint.address);
  const instruction = await getCreatePositionInstructionAsync({
    owner: user.address,
    positionNftMint,
    payer: user,
    pool,
    eventAuthority: await deriveEventAuthority(),
    program: CP_AMM_PROGRAM_ADDRESS,
  });
  return { position, positionNftMint: positionNftMint.address, instruction };
}

export async function createPositionAndAddLiquidity(
  svm: LiteSVM,
  user: KeyPairSigner,
  pool: Address,
): Promise<Address> {
  const { position, positionNftMint, instruction } = await buildCreatePosition(
    user,
    pool,
  );
  const poolState = getDammV2Pool(svm, pool);

  const addLiquidityIx = getAddLiquidityInstruction({
    pool,
    position,
    positionNftAccount: await derivePositionNftAccount(positionNftMint),
    signer: user,
    tokenAAccount: await getAssociatedTokenAddress(
      poolState.tokenAMint,
      user.address,
    ),
    tokenBAccount: await getAssociatedTokenAddress(
      poolState.tokenBMint,
      user.address,
    ),
    tokenAVault: poolState.tokenAVault,
    tokenBVault: poolState.tokenBVault,
    tokenAProgram: TOKEN_PROGRAM_ADDRESS,
    tokenBProgram: TOKEN_PROGRAM_ADDRESS,
    tokenAMint: poolState.tokenAMint,
    tokenBMint: poolState.tokenBMint,
    eventAuthority: await deriveEventAuthority(),
    program: CP_AMM_PROGRAM_ADDRESS,
    params: {
      liquidityDelta: LIQUIDITY_DELTA_2,
      tokenAAmountThreshold: U64_MAX,
      tokenBAmountThreshold: U64_MAX,
    },
  });

  await signAndSendTransaction(svm, [instruction, addLiquidityIx], user);

  return position;
}

export async function removeLiquidity(
  svm: LiteSVM,
  user: KeyPairSigner,
  pool: Address,
  position: Address,
  tokenAAccount: Address,
  tokenBAccount: Address,
): Promise<Instruction> {
  const poolState = getDammV2Pool(svm, pool);
  const positionState = getDammV2Position(svm, position);

  return getRemoveLiquidityInstruction({
    poolAuthority: await derivePoolAuthority(),
    pool,
    position,
    positionNftAccount: await derivePositionNftAccount(positionState.nftMint),
    signer: user,
    tokenAAccount,
    tokenBAccount,
    tokenAVault: poolState.tokenAVault,
    tokenBVault: poolState.tokenBVault,
    tokenAProgram: TOKEN_PROGRAM_ADDRESS,
    tokenBProgram: TOKEN_PROGRAM_ADDRESS,
    tokenAMint: poolState.tokenAMint,
    tokenBMint: poolState.tokenBMint,
    eventAuthority: await deriveEventAuthority(),
    program: CP_AMM_PROGRAM_ADDRESS,
    params: {
      liquidityDelta: positionState.unlockedLiquidity,
      tokenAAmountThreshold: 0n,
      tokenBAmountThreshold: 0n,
    },
  });
}

export async function createPosition(
  svm: LiteSVM,
  user: KeyPairSigner,
  pool: Address,
): Promise<{ position: Address; positionNftMint: Address }> {
  const { position, positionNftMint, instruction } = await buildCreatePosition(
    user,
    pool,
  );

  await signAndSendTransaction(svm, [instruction], user);
  return { position, positionNftMint };
}

// Moves the position NFT to the associated token account of `to`, as a wallet would.
export async function transferPositionNft(
  svm: LiteSVM,
  from: KeyPairSigner,
  positionNftMint: Address,
  to: Address,
): Promise<void> {
  const destination = await getOrCreateAta(
    svm,
    from,
    positionNftMint,
    to,
    TOKEN_2022_PROGRAM_ADDRESS,
  );
  await signAndSendTransaction(
    svm,
    [
      getTransferCheckedInstruction({
        source: await derivePositionNftAccount(positionNftMint),
        mint: positionNftMint,
        destination,
        authority: from,
        amount: 1n,
        decimals: 0,
      }),
    ],
    from,
  );
}

// Create a pool, add liquidity for `user`, and build (but not send) the remove-liquidity instruction,
// returning what a zap-out test needs to assert on balances afterwards.
export async function setupPoolAndRemoveLiquidity(
  svm: LiteSVM,
  admin: KeyPairSigner,
  user: KeyPairSigner,
  tokenAMint: Address,
  tokenBMint: Address,
  inputTokenMint: Address,
) {
  const pool = await createDammV2Pool({
    svm,
    creator: admin,
    tokenAMint,
    tokenBMint,
  });

  const userPosition = await createPositionAndAddLiquidity(svm, user, pool);

  const removeLiquidityIx = await removeLiquidity(
    svm,
    user,
    pool,
    userPosition,
    await getAssociatedTokenAddress(tokenAMint, user.address),
    await getAssociatedTokenAddress(tokenBMint, user.address),
  );

  const poolState = getDammV2Pool(svm, pool);
  const positionState = getDammV2Position(svm, userPosition);
  const collectFeeMode = poolState.collectFeeMode as CollectFeeMode;

  const amountARemoved = getAmountAFromLiquidityDelta(
    poolState.sqrtPrice,
    poolState.sqrtMaxPrice,
    positionState.unlockedLiquidity,
    Rounding.Down,
    collectFeeMode,
    poolState.tokenAAmount,
    poolState.liquidity,
  );
  const amountBRemoved = getAmountBFromLiquidityDelta(
    poolState.sqrtMinPrice,
    poolState.sqrtPrice,
    positionState.unlockedLiquidity,
    Rounding.Down,
    collectFeeMode,
    poolState.tokenBAmount,
    poolState.liquidity,
  );

  const isInputTokenA = poolState.tokenAMint === inputTokenMint;
  const estimatedAmountIn = isInputTokenA ? amountARemoved : amountBRemoved;
  const outputTokenMint = getDammV2OutputMint(poolState, inputTokenMint);

  const userTokenInAccount = await getAssociatedTokenAddress(
    inputTokenMint,
    user.address,
    getTokenProgram(svm, inputTokenMint),
  );
  const userTokenOutAccount = await getAssociatedTokenAddress(
    outputTokenMint,
    user.address,
    getTokenProgram(svm, outputTokenMint),
  );

  const preUserTokenInBalance = getTokenBalance(svm, userTokenInAccount);
  const preUserTokenOutBalance = getTokenBalance(svm, userTokenOutAccount);

  return {
    pool,
    removeLiquidityIx,
    userTokenInAccount,
    userTokenOutAccount,
    preUserTokenInBalance,
    preUserTokenOutBalance,
    estimatedAmountIn,
  };
}
