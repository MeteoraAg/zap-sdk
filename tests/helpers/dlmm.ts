import {
  assertAccountExists,
  generateKeyPairSigner,
  lamports,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { LiteSVM } from "litesvm";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import DLMM, {
  decodeLbPair,
  DEFAULT_BIN_PER_POSITION,
  deriveBinArray,
  deriveCustomizablePermissionlessLbPair,
  deriveEventAuthority,
  deriveTokenBadge,
  FunctionType,
  getAddLiquidityByStrategy2Instruction,
  getBinArrayAccountMetasCoverage,
  getBinArrayIndexesCoverage,
  getLbPairEncoder,
  getInitializeBinArrayInstructionAsync,
  getInitializeCustomizablePermissionlessLbPair2InstructionAsync,
  getInitializePositionInstruction,
  getRemoveLiquidityByRange2Instruction,
  getTokenBadgeEncoder,
  LB_CLMM_PROGRAM_ADDRESS,
  MAX_BIN_ARRAY_SIZE,
  NATIVE_MINT,
  ProgramStrategyType,
  type LbPair,
  type LbPosition,
} from "@meteora-ag/dlmm";

import { wrapSOLInstruction } from "../../src";
import { createSvmRpc } from "./rpc";
import { signAndSendTransaction } from "./svm";
import {
  getAssociatedTokenAddress,
  getOrCreateAta,
  getTokenBalance,
  getTokenProgram,
} from "./token";

export const DLMM_ACTIVE_ID = 0;
export const DLMM_BIN_STEP = 10;
export const DLMM_BASE_FACTOR = 10_000;
// Admin seeds the pool with far more than the user deposits so a zap-out swap of the
// user's whole position stays inside the seeded bins (mirrors LIQUIDITY_DELTA vs LIQUIDITY_DELTA_2 for DAMM V2).
export const DLMM_SEED_LIQUIDITY_AMOUNT = 100_000n * 10n ** 9n;
export const DLMM_LIQUIDITY_AMOUNT = 100n * 10n ** 9n;

export function getLbPair(svm: LiteSVM, lbPair: Address): LbPair {
  const account = decodeLbPair(svm.getAccount(lbPair));
  assertAccountExists(account);
  return account.data;
}

export function getDlmmOutputMint(
  lbPairState: LbPair,
  inputTokenMint: Address,
): Address {
  return lbPairState.tokenXMint === inputTokenMint
    ? lbPairState.tokenYMint
    : lbPairState.tokenXMint;
}

async function getDlmmEventAuthority(): Promise<Address> {
  const [eventAuthority] = await deriveEventAuthority(LB_CLMM_PROGRAM_ADDRESS);
  return eventAuthority;
}

// DLMM only takes a mint with a transfer hook when an operator has created its token badge.
export async function createDlmmTokenBadge(
  svm: LiteSVM,
  tokenMint: Address,
): Promise<Address> {
  const [tokenBadge] = await deriveTokenBadge(
    tokenMint,
    LB_CLMM_PROGRAM_ADDRESS,
  );
  const data = getTokenBadgeEncoder().encode({
    tokenMint,
    padding: new Uint8Array(128),
  });
  const space = BigInt(data.length);
  svm.setAccount({
    address: tokenBadge,
    data: new Uint8Array(data),
    executable: false,
    lamports: lamports(svm.minimumBalanceForRentExemption(space)),
    programAddress: LB_CLMM_PROGRAM_ADDRESS,
    space,
  });
  return tokenBadge;
}

export async function createDlmmPool(params: {
  svm: LiteSVM;
  creator: KeyPairSigner;
  tokenXMint: Address;
  tokenYMint: Address;
  tokenBadgeX?: Address;
  tokenBadgeY?: Address;
  activeId?: number;
  binStep?: number;
  baseFactor?: number;
}): Promise<Address> {
  const { svm, creator, tokenXMint, tokenYMint, tokenBadgeX, tokenBadgeY } =
    params;
  const tokenProgramX = getTokenProgram(svm, tokenXMint);
  const tokenProgramY = getTokenProgram(svm, tokenYMint);

  const activeId = params.activeId ?? DLMM_ACTIVE_ID;
  const binStep = params.binStep ?? DLMM_BIN_STEP;
  const baseFactor = params.baseFactor ?? DLMM_BASE_FACTOR;

  const [lbPair] = await deriveCustomizablePermissionlessLbPair(
    tokenXMint,
    tokenYMint,
    LB_CLMM_PROGRAM_ADDRESS,
  );

  const instruction =
    await getInitializeCustomizablePermissionlessLbPair2InstructionAsync({
      lbPair,
      tokenMintX: tokenXMint,
      tokenMintY: tokenYMint,
      userTokenX: await getAssociatedTokenAddress(
        tokenXMint,
        creator.address,
        tokenProgramX,
      ),
      userTokenY: await getAssociatedTokenAddress(
        tokenYMint,
        creator.address,
        tokenProgramY,
      ),
      funder: creator,
      tokenBadgeX,
      tokenBadgeY,
      tokenProgramX,
      tokenProgramY,
      eventAuthority: await getDlmmEventAuthority(),
      program: LB_CLMM_PROGRAM_ADDRESS,
      params: {
        activeId,
        binStep,
        baseFactor,
        activationType: 0,
        hasAlphaVault: false,
        activationPoint: null,
        creatorPoolOnOffControl: false,
        baseFeePowerFactor: 0,
        concreteFunctionType: 0,
        collectFeeMode: 0,
        padding: new Uint8Array(60),
      },
    });

  await signAndSendTransaction(svm, [instruction], creator);

  return lbPair;
}

export async function createBinArrays(
  svm: LiteSVM,
  funder: KeyPairSigner,
  lbPair: Address,
  lowerBinId: number,
  upperBinId: number,
): Promise<void> {
  const indexes = getBinArrayIndexesCoverage(lowerBinId, upperBinId);

  for (const index of indexes) {
    const [binArray] = await deriveBinArray(
      lbPair,
      index,
      LB_CLMM_PROGRAM_ADDRESS,
    );
    if (svm.getAccount(binArray).exists) {
      continue;
    }

    const instruction = await getInitializeBinArrayInstructionAsync({
      binArray,
      funder,
      lbPair,
      index,
    });

    await signAndSendTransaction(svm, [instruction], funder, 300_000);
  }
}

// Create a position centered on the active bin and deposit `amountX` / `amountY`
// spread evenly across every bin in the position (spot balanced).
export async function createDlmmPositionAndAddLiquidity(
  svm: LiteSVM,
  user: KeyPairSigner,
  lbPair: Address,
  amountX: bigint,
  amountY: bigint,
  range?: { lowerBinId: number; upperBinId: number },
): Promise<{ position: Address; lowerBinId: number; upperBinId: number }> {
  const lbPairState = getLbPair(svm, lbPair);

  const width = range
    ? range.upperBinId - range.lowerBinId + 1
    : Number(DEFAULT_BIN_PER_POSITION);
  const lowerBinId = range
    ? range.lowerBinId
    : lbPairState.activeId - Math.floor(width / 2);
  const upperBinId = range ? range.upperBinId : lowerBinId + width - 1;

  await createBinArrays(svm, user, lbPair, lowerBinId, upperBinId);

  const positionKP = await generateKeyPairSigner();
  const eventAuthority = await getDlmmEventAuthority();
  const tokenXProgram = getTokenProgram(svm, lbPairState.tokenXMint);
  const tokenYProgram = getTokenProgram(svm, lbPairState.tokenYMint);

  const createPositionIx = getInitializePositionInstruction({
    payer: user,
    position: positionKP,
    lbPair,
    owner: user,
    eventAuthority,
    program: LB_CLMM_PROGRAM_ADDRESS,
    lowerBinId,
    width,
  });

  const binArrays = await getBinArrayAccountMetasCoverage(
    lowerBinId,
    upperBinId,
    lbPair,
    LB_CLMM_PROGRAM_ADDRESS,
  );

  const addLiquidityIx = getAddLiquidityByStrategy2Instruction({
    position: positionKP.address,
    lbPair,
    userTokenX: await getAssociatedTokenAddress(
      lbPairState.tokenXMint,
      user.address,
      tokenXProgram,
    ),
    userTokenY: await getAssociatedTokenAddress(
      lbPairState.tokenYMint,
      user.address,
      tokenYProgram,
    ),
    reserveX: lbPairState.reserveX,
    reserveY: lbPairState.reserveY,
    tokenXMint: lbPairState.tokenXMint,
    tokenYMint: lbPairState.tokenYMint,
    sender: user,
    tokenXProgram,
    tokenYProgram,
    eventAuthority,
    program: LB_CLMM_PROGRAM_ADDRESS,
    liquidityParameter: {
      amountX,
      amountY,
      activeId: lbPairState.activeId,
      maxActiveBinSlippage: 10,
      strategyParameters: {
        minBinId: lowerBinId,
        maxBinId: upperBinId,
        strategyType: ProgramStrategyType.SpotBalanced,
        parameteres: new Uint8Array(64),
      },
    },
    remainingAccountsInfo: { slices: [] },
  });

  await signAndSendTransaction(
    svm,
    [
      createPositionIx,
      {
        ...addLiquidityIx,
        accounts: [...addLiquidityIx.accounts, ...binArrays],
      },
    ],
    user,
    1_400_000,
  );

  return { position: positionKP.address, lowerBinId, upperBinId };
}

export async function removeDlmmLiquidity(
  svm: LiteSVM,
  user: KeyPairSigner,
  lbPair: Address,
  position: Address,
  lowerBinId: number,
  upperBinId: number,
): Promise<Instruction> {
  const lbPairState = getLbPair(svm, lbPair);

  const binArrays = await getBinArrayAccountMetasCoverage(
    lowerBinId,
    upperBinId,
    lbPair,
    LB_CLMM_PROGRAM_ADDRESS,
  );

  const instruction = getRemoveLiquidityByRange2Instruction({
    position,
    lbPair,
    userTokenX: await getAssociatedTokenAddress(
      lbPairState.tokenXMint,
      user.address,
    ),
    userTokenY: await getAssociatedTokenAddress(
      lbPairState.tokenYMint,
      user.address,
    ),
    reserveX: lbPairState.reserveX,
    reserveY: lbPairState.reserveY,
    tokenXMint: lbPairState.tokenXMint,
    tokenYMint: lbPairState.tokenYMint,
    sender: user,
    tokenXProgram: TOKEN_PROGRAM_ADDRESS,
    tokenYProgram: TOKEN_PROGRAM_ADDRESS,
    eventAuthority: await getDlmmEventAuthority(),
    program: LB_CLMM_PROGRAM_ADDRESS,
    fromBinId: lowerBinId,
    toBinId: upperBinId,
    bpsToRemove: 10_000,
    remainingAccountsInfo: { slices: [] },
  });

  return {
    ...instruction,
    accounts: [...instruction.accounts, ...binArrays],
  };
}

// Create a pool and seed it with admin liquidity so a later swap has something to trade against.
export async function createSeededDlmmPool(
  svm: LiteSVM,
  admin: KeyPairSigner,
  tokenXMint: Address,
  tokenYMint: Address,
): Promise<Address> {
  const lbPair = await createDlmmPool({
    svm,
    creator: admin,
    tokenXMint,
    tokenYMint,
  });

  // The pool activates at the current slot and the ask side (token X) can only be
  // withdrawn after the activation slot, so move one slot forward.
  svm.warpToSlot(svm.getClock().slot + 1n);

  await createDlmmPositionAndAddLiquidity(
    svm,
    admin,
    lbPair,
    DLMM_SEED_LIQUIDITY_AMOUNT,
    DLMM_SEED_LIQUIDITY_AMOUNT,
  );

  // Positions always reference the bin array above their lower one, so a position that
  // starts at the active bin needs the next array up. Create two arrays on each side.
  const { activeId } = getLbPair(svm, lbPair);
  const binArraySpan = Number(MAX_BIN_ARRAY_SIZE) * 2;
  await createBinArrays(
    svm,
    admin,
    lbPair,
    activeId - binArraySpan,
    activeId + binArraySpan - 1,
  );

  return lbPair;
}

// Creates a pool whose only bin arrays are the ones of `seedRange`, which `admin` fills.
export async function createDlmmPoolWithRange(
  svm: LiteSVM,
  admin: KeyPairSigner,
  tokenXMint: Address,
  tokenYMint: Address,
  activeId: number,
  seedRange: { lowerBinId: number; upperBinId: number },
  seedAmount: bigint = DLMM_SEED_LIQUIDITY_AMOUNT,
): Promise<Address> {
  const lbPair = await createDlmmPool({
    svm,
    creator: admin,
    tokenXMint,
    tokenYMint,
    activeId,
  });
  svm.warpToSlot(svm.getClock().slot + 1n);
  await createDlmmPositionAndAddLiquidity(
    svm,
    admin,
    lbPair,
    seedAmount,
    seedAmount,
    seedRange,
  );
  return lbPair;
}

export async function dlmmBinArrayExists(
  svm: LiteSVM,
  lbPair: Address,
  index: bigint,
): Promise<boolean> {
  const [binArray] = await deriveBinArray(
    lbPair,
    index,
    LB_CLMM_PROGRAM_ADDRESS,
  );
  return svm.getAccount(binArray).exists;
}

export async function getDlmmPosition(
  svm: LiteSVM,
  lbPair: Address,
  position: Address,
): Promise<LbPosition> {
  const dlmm = await DLMM.create(createSvmRpc(svm), lbPair);
  return await dlmm.getPosition(position);
}

// Seed a pool, add liquidity for `user`, and build (but not send) the remove-liquidity instruction,
// returning what a zap-out test needs to assert on balances afterwards.
export async function setupDlmmPoolAndRemoveLiquidity(
  svm: LiteSVM,
  admin: KeyPairSigner,
  user: KeyPairSigner,
  tokenXMint: Address,
  tokenYMint: Address,
  inputTokenMint: Address,
) {
  const lbPair = await createSeededDlmmPool(svm, admin, tokenXMint, tokenYMint);

  const { position, lowerBinId, upperBinId } =
    await createDlmmPositionAndAddLiquidity(
      svm,
      user,
      lbPair,
      DLMM_LIQUIDITY_AMOUNT,
      DLMM_LIQUIDITY_AMOUNT,
    );

  const removeLiquidityIx = await removeDlmmLiquidity(
    svm,
    user,
    lbPair,
    position,
    lowerBinId,
    upperBinId,
  );

  const lbPairState = getLbPair(svm, lbPair);
  const outputTokenMint = getDlmmOutputMint(lbPairState, inputTokenMint);

  const { positionData } = await getDlmmPosition(svm, lbPair, position);
  const estimatedAmountIn =
    lbPairState.tokenXMint === inputTokenMint
      ? positionData.totalXAmountExcludeTransferFee
      : positionData.totalYAmountExcludeTransferFee;

  const userTokenInAccount = await getAssociatedTokenAddress(
    inputTokenMint,
    user.address,
  );
  const userTokenOutAccount = await getAssociatedTokenAddress(
    outputTokenMint,
    user.address,
  );

  const preUserTokenInBalance = getTokenBalance(svm, userTokenInAccount);
  const preUserTokenOutBalance = getTokenBalance(svm, userTokenOutAccount);

  return {
    lbPair,
    removeLiquidityIx,
    userTokenInAccount,
    userTokenOutAccount,
    preUserTokenInBalance,
    preUserTokenOutBalance,
    estimatedAmountIn,
  };
}

// Swap `amountIn` of `inputTokenMint` on the pool as `user`, moving the active bin.
export async function swapDlmm(
  svm: LiteSVM,
  user: KeyPairSigner,
  lbPair: Address,
  inputTokenMint: Address,
  amountIn: bigint,
): Promise<void> {
  const dlmm = await DLMM.create(createSvmRpc(svm), lbPair);
  const swapForY = dlmm.lbPair.tokenXMint === inputTokenMint;
  const binArrays = await dlmm.getBinArrayForSwap(swapForY);

  const { instructions } = await dlmm.swap({
    inToken: inputTokenMint,
    outToken: getDlmmOutputMint(dlmm.lbPair, inputTokenMint),
    inAmount: amountIn,
    minOutAmount: 0n,
    lbPair,
    user,
    binArraysPubkey: binArrays.map((binArray) => binArray.publicKey),
  });

  await signAndSendTransaction(svm, instructions, user);
}

// Gives the pool a reward of `amount` of SOL that has run in full. The program no longer creates rewards,
// but it still pays the ones that exist.
export async function addDlmmSolReward(
  svm: LiteSVM,
  funder: KeyPairSigner,
  lbPair: Address,
  amount: bigint,
): Promise<void> {
  const vault = await getOrCreateAta(
    svm,
    funder,
    NATIVE_MINT,
    lbPair,
    TOKEN_PROGRAM_ADDRESS,
  );
  await signAndSendTransaction(
    svm,
    wrapSOLInstruction(funder, vault, amount),
    funder,
  );

  const clock = svm.getClock();
  const start = clock.unixTimestamp;
  const duration = 100n;
  const account = svm.getAccount(lbPair);
  if (!account.exists) throw new Error(`${lbPair} not found`);
  const lbPairState = getLbPair(svm, lbPair);
  const [reward, ...otherRewards] = lbPairState.rewardInfos;
  svm.setAccount({
    ...account,
    data: new Uint8Array(
      getLbPairEncoder().encode({
        ...lbPairState,
        parameters: {
          ...lbPairState.parameters,
          functionType: FunctionType.LiquidityMining,
        },
        rewardInfos: [
          {
            ...reward,
            mint: NATIVE_MINT,
            vault,
            funder: funder.address,
            rewardDuration: duration,
            rewardDurationEnd: start + duration,
            rewardRate: (amount << 64n) / duration,
            lastUpdateTime: start,
          },
          ...otherRewards,
        ],
      }),
    ),
  });

  clock.unixTimestamp = start + duration;
  svm.setClock(clock);
}
