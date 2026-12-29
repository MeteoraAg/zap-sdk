// Each test file compiles this module and uses its own part of it.
#![allow(dead_code)]

use anchor_lang::{
    prelude::*,
    solana_program::instruction::{AccountMeta, Instruction},
    Discriminator, InstructionData,
};
use anchor_spl::{
    associated_token::{self, get_associated_token_address_with_program_id},
    token::spl_token,
    token_2022::spl_token_2022,
};
use cpi_example::zap::{self, accounts::UserLedger};
use litesvm::{
    types::{FailedTransactionMetadata, TransactionMetadata},
    LiteSVM,
};
use litesvm_token::{CreateAssociatedTokenAccount, CreateMint, MintTo};
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::{InstructionError, Transaction, TransactionError};

declare_program!(cp_amm);
declare_program!(dlmm);
declare_program!(dlmm_pro);

pub const MEMO_PROGRAM_ID: Pubkey = pubkey!("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const COMPUTE_BUDGET_ID: Pubkey = pubkey!("ComputeBudget111111111111111111111111111111");

/// The base key of DLMM customizable permissionless pools, which the IDL does not list.
const DLMM_CUSTOMIZABLE_POOL_BASE: Pubkey = pubkey!("MFGQxwAmB91SwuYX36okv2Qmdc9aMuHTwWGUrp4AtB1");

pub const TOKENS: u64 = 1_000_000;
pub const SQRT_PRICE_ONE: u128 = 1 << 64;

/// Two mints, without pools. Token X, also token A of DAMM v2, is a Token 2022 mint and token Y an
/// SPL Token mint.
pub struct Market {
    pub svm: LiteSVM,
    pub token_x: Token,
    pub token_y: Token,
    minter: Keypair,
}

#[derive(Clone, Copy)]
pub struct Token {
    pub mint: Pubkey,
    pub program: Pubkey,
}

impl Token {
    /// The owner's associated token account.
    pub fn account(&self, owner: &Pubkey) -> Pubkey {
        get_associated_token_address_with_program_id(owner, &self.mint, &self.program)
    }
}

impl Market {
    pub fn new() -> Self {
        let mut svm = LiteSVM::new();
        let example = env!("CARGO_MANIFEST_DIR");
        svm.add_program_from_file(
            cpi_example::ID,
            format!("{example}/target/deploy/cpi_example.so"),
        )
        .expect("run `cargo build-sbf --arch v3` first");
        for (program_id, name) in [
            (zap::ID, "zap"),
            (cp_amm::ID, "damm_v2"),
            (dlmm::ID, "dlmm"),
            (dlmm_pro::ID, "dlmm_pro"),
        ] {
            svm.add_program_from_file(
                program_id,
                format!("{example}/../../tests/fixtures/{name}.so"),
            )
            .unwrap();
        }
        // DLMM Pro reads the time, and a new LiteSVM starts at 0.
        let mut clock: Clock = svm.get_sysvar();
        clock.unix_timestamp = 1_750_000_000;
        svm.set_sysvar(&clock);

        let minter = Keypair::new();
        svm.airdrop(&minter.pubkey(), 10_000_000_000).unwrap();
        let [token_x, token_y] = [spl_token_2022::ID, spl_token::ID].map(|program| Token {
            mint: CreateMint::new(&mut svm, &minter)
                .decimals(6)
                .token_program_id(&program)
                .send()
                .unwrap(),
            program,
        });

        Self {
            svm,
            token_x,
            token_y,
            minter,
        }
    }

    /// A wallet with SOL and `amount` of each token.
    pub fn funded_wallet(&mut self, amount: u64) -> Keypair {
        let wallet = Keypair::new();
        self.svm.airdrop(&wallet.pubkey(), 10_000_000_000).unwrap();
        for token in [self.token_x, self.token_y] {
            CreateAssociatedTokenAccount::new(&mut self.svm, &self.minter, &token.mint)
                .owner(&wallet.pubkey())
                .token_program_id(&token.program)
                .send()
                .unwrap();
            self.mint_to(&token, &wallet.pubkey(), amount);
        }
        wallet
    }

    pub fn mint_to(&mut self, token: &Token, owner: &Pubkey, amount: u64) {
        let account = token.account(owner);
        MintTo::new(&mut self.svm, &self.minter, &token.mint, &account, amount)
            .token_program_id(&token.program)
            .send()
            .unwrap();
    }

    pub fn balance(&self, token: &Token, owner: &Pubkey) -> u64 {
        self.token_amount(&token.account(owner))
    }

    pub fn balances(&self, owner: &Pubkey) -> [u64; 2] {
        [self.token_x, self.token_y].map(|token| self.balance(&token, owner))
    }

    pub fn token_amount(&self, account: &Pubkey) -> u64 {
        // The fields of an SPL Token account, which a Token 2022 account starts with.
        let data = self.svm.get_account(account).unwrap().data;
        u64::from_le_bytes(data[64..72].try_into().unwrap())
    }

    pub fn lamports(&self, address: &Pubkey) -> u64 {
        self.svm
            .get_account(address)
            .map_or(0, |account| account.lamports)
    }

    /// The fixed part of a program account.
    pub fn read<T: bytemuck::AnyBitPattern + Discriminator>(&self, address: &Pubkey) -> T {
        let data = self.svm.get_account(address).unwrap().data;
        assert!(data.starts_with(T::DISCRIMINATOR));
        bytemuck::pod_read_unaligned(&data[8..8 + std::mem::size_of::<T>()])
    }

    pub fn ledger(&self, owner: &Pubkey) -> UserLedger {
        self.read(&ledger_address(owner))
    }

    /// Sends the instructions with the highest compute limit. The first signer pays the fee.
    pub fn send(
        &mut self,
        instructions: &[Instruction],
        signers: &[&Keypair],
    ) -> std::result::Result<TransactionMetadata, Box<FailedTransactionMetadata>> {
        self.svm.expire_blockhash();
        let limit = Instruction {
            program_id: COMPUTE_BUDGET_ID,
            accounts: vec![],
            // `SetComputeUnitLimit`
            data: [&[2], &1_400_000u32.to_le_bytes()[..]].concat(),
        };
        let transaction = Transaction::new_signed_with_payer(
            &[&[limit], instructions].concat(),
            Some(&signers[0].pubkey()),
            signers,
            self.svm.latest_blockhash(),
        );
        self.svm.send_transaction(transaction).map_err(Box::new)
    }
}

pub fn instruction(
    program_id: Pubkey,
    accounts: impl ToAccountMetas,
    args: impl InstructionData,
) -> Instruction {
    Instruction {
        program_id,
        accounts: accounts.to_account_metas(None),
        data: args.data(),
    }
}

pub fn assert_custom_error(failure: Box<FailedTransactionMetadata>, error: impl Into<u32>) {
    // The index depends on how many instructions go before the failing one.
    assert!(
        matches!(
            failure.err,
            TransactionError::InstructionError(_, InstructionError::Custom(code))
                if code == error.into()
        ),
        "{:#?}",
        failure.meta.logs,
    );
}

// Ledger

pub fn ledger_address(owner: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[zap::constants::USER_LEDGER_PREFIX, owner.as_ref()],
        &zap::ID,
    )
    .0
}

/// The owner pays for the ledger.
pub fn initialize_ledger_account(owner: &Pubkey) -> Instruction {
    instruction(
        cpi_example::ID,
        cpi_example::accounts::InitializeLedgerAccount {
            ledger: ledger_address(owner),
            owner: *owner,
            payer: *owner,
            system_program: System::id(),
            zap_program: zap::ID,
        },
        cpi_example::instruction::InitializeLedgerAccount {},
    )
}

pub fn set_ledger_balance(owner: &Pubkey, amount: u64, is_token_a: bool) -> Instruction {
    instruction(
        cpi_example::ID,
        cpi_example::accounts::SetLedgerBalance {
            ledger: ledger_address(owner),
            owner: *owner,
            zap_program: zap::ID,
        },
        cpi_example::instruction::SetLedgerBalance { amount, is_token_a },
    )
}

pub fn close_ledger_account(owner: &Pubkey, rent_receiver: &Pubkey) -> Instruction {
    instruction(
        cpi_example::ID,
        cpi_example::accounts::CloseLedgerAccount {
            ledger: ledger_address(owner),
            owner: *owner,
            rent_receiver: *rent_receiver,
            zap_program: zap::ID,
        },
        cpi_example::instruction::CloseLedgerAccount {},
    )
}

// DAMM v2

pub struct DammV2Position {
    pub address: Pubkey,
    pub nft_account: Pubkey,
}

impl DammV2Position {
    fn new(nft_mint: &Pubkey) -> Self {
        Self {
            address: damm_v2_pda(&[cp_amm::constants::POSITION_PREFIX, nft_mint.as_ref()]),
            nft_account: damm_v2_pda(&[
                cp_amm::constants::POSITION_NFT_ACCOUNT_PREFIX,
                nft_mint.as_ref(),
            ]),
        }
    }
}

impl Market {
    /// A DAMM v2 pool with a price of 1, a 1% fee and about 100,000 of each token over the full
    /// price range.
    pub fn create_damm_v2_pool(&mut self) -> Pubkey {
        let creator = self.funded_wallet(1_000_000 * TOKENS);
        let (a, b) = (self.token_x, self.token_y);
        let pool = damm_v2_pda(&[
            cp_amm::constants::CUSTOMIZABLE_POOL_PREFIX,
            a.mint.max(b.mint).as_ref(),
            a.mint.min(b.mint).as_ref(),
        ]);
        let nft_mint = Keypair::new();
        let position = DammV2Position::new(&nft_mint.pubkey());
        let mut base_fee = [0; 27];
        base_fee[..8].copy_from_slice(&(cp_amm::constants::FEE_DENOMINATOR / 100).to_le_bytes());

        let initialize = instruction(
            cp_amm::ID,
            cp_amm::client::accounts::InitializeCustomizablePool {
                creator: creator.pubkey(),
                position_nft_mint: nft_mint.pubkey(),
                position_nft_account: position.nft_account,
                payer: creator.pubkey(),
                pool_authority: damm_v2_pool_authority(),
                pool,
                position: position.address,
                token_a_mint: a.mint,
                token_b_mint: b.mint,
                token_a_vault: self.damm_v2_vault(&a, &pool),
                token_b_vault: self.damm_v2_vault(&b, &pool),
                payer_token_a: a.account(&creator.pubkey()),
                payer_token_b: b.account(&creator.pubkey()),
                token_a_program: a.program,
                token_b_program: b.program,
                token_2022_program: spl_token_2022::ID,
                system_program: System::id(),
                event_authority: damm_v2_event_authority(),
                program: cp_amm::ID,
            },
            cp_amm::client::args::InitializeCustomizablePool {
                params: cp_amm::types::InitializeCustomizablePoolParameters {
                    pool_fees: cp_amm::types::PoolFeeParameters {
                        base_fee: cp_amm::types::BaseFeeParameters { data: base_fee },
                        compounding_fee_bps: 0,
                        padding: 0,
                        dynamic_fee: None,
                    },
                    sqrt_min_price: u128::from_le_bytes(cp_amm::constants::MIN_SQRT_PRICE_LE_BYTES),
                    sqrt_max_price: u128::from_le_bytes(cp_amm::constants::MAX_SQRT_PRICE_LE_BYTES),
                    has_alpha_vault: false,
                    liquidity: u128::from(100_000 * TOKENS) << 64,
                    sqrt_price: SQRT_PRICE_ONE,
                    // Timestamp.
                    activation_type: 1,
                    collect_fee_mode: 0,
                    activation_point: None,
                },
            },
        );
        self.send(&[initialize], &[&creator, &nft_mint]).unwrap();
        pool
    }

    /// An empty position of the owner.
    pub fn create_damm_v2_position(&mut self, owner: &Keypair, pool: Pubkey) -> DammV2Position {
        let nft_mint = Keypair::new();
        let position = DammV2Position::new(&nft_mint.pubkey());
        let create = instruction(
            cp_amm::ID,
            cp_amm::client::accounts::CreatePosition {
                owner: owner.pubkey(),
                position_nft_mint: nft_mint.pubkey(),
                position_nft_account: position.nft_account,
                pool,
                position: position.address,
                pool_authority: damm_v2_pool_authority(),
                payer: owner.pubkey(),
                token_program: spl_token_2022::ID,
                system_program: System::id(),
                event_authority: damm_v2_event_authority(),
                program: cp_amm::ID,
            },
            cp_amm::client::args::CreatePosition {},
        );
        self.send(&[create], &[owner, &nft_mint]).unwrap();
        position
    }

    pub fn damm_v2_vault(&self, token: &Token, pool: &Pubkey) -> Pubkey {
        damm_v2_pda(&[
            cp_amm::constants::TOKEN_VAULT_PREFIX,
            token.mint.as_ref(),
            pool.as_ref(),
        ])
    }
}

pub fn damm_v2_pool_authority() -> Pubkey {
    damm_v2_pda(&[cp_amm::constants::POOL_AUTHORITY_PREFIX])
}

pub fn damm_v2_event_authority() -> Pubkey {
    damm_v2_pda(&[b"__event_authority"])
}

fn damm_v2_pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &cp_amm::ID).0
}

// DLMM

/// Positions cover bins -34 to 34, which lie in the bin arrays -1 and 0.
pub const DLMM_LOWER_BIN_ID: i32 = -34;
pub const DLMM_UPPER_BIN_ID: i32 = 34;
pub const DLMM_WIDTH: i32 = DLMM_UPPER_BIN_ID - DLMM_LOWER_BIN_ID + 1;

impl Market {
    /// A DLMM pool with a price of 1, a bin step of 1% and a base fee of 1%, with liquidity from
    /// another wallet.
    pub fn create_dlmm_pool(&mut self) -> Pubkey {
        let (x, y) = (self.token_x, self.token_y);
        let lb_pair = dlmm_pda(&[
            DLMM_CUSTOMIZABLE_POOL_BASE.as_ref(),
            x.mint.min(y.mint).as_ref(),
            x.mint.max(y.mint).as_ref(),
        ]);
        let provider = self.funded_wallet(10_000 * TOKENS);

        let initialize = instruction(
            dlmm::ID,
            dlmm::client::accounts::InitializeCustomizablePermissionlessLbPair2 {
                lb_pair,
                bin_array_bitmap_extension: None,
                token_mint_x: x.mint,
                token_mint_y: y.mint,
                reserve_x: self.dlmm_reserve(&x, &lb_pair),
                reserve_y: self.dlmm_reserve(&y, &lb_pair),
                oracle: dlmm_oracle(&lb_pair),
                user_token_x: x.account(&provider.pubkey()),
                funder: provider.pubkey(),
                token_badge_x: None,
                token_badge_y: None,
                token_program_x: x.program,
                token_program_y: y.program,
                system_program: System::id(),
                user_token_y: y.account(&provider.pubkey()),
                event_authority: dlmm_event_authority(),
                program: dlmm::ID,
            },
            dlmm::client::args::InitializeCustomizablePermissionlessLbPair2 {
                params: dlmm::types::CustomizableParams {
                    active_id: 0,
                    bin_step: 100,
                    base_factor: 10_000,
                    activation_type: 0,
                    has_alpha_vault: false,
                    activation_point: None,
                    creator_pool_on_off_control: false,
                    base_fee_power_factor: 0,
                    concrete_function_type: 0,
                    collect_fee_mode: 0,
                    padding: [0; 60],
                },
            },
        );
        self.send(&[initialize], &[&provider]).unwrap();

        for index in [-1, 0] {
            let initialize_bin_array = instruction(
                dlmm::ID,
                dlmm::client::accounts::InitializeBinArray {
                    lb_pair,
                    bin_array: dlmm_bin_array_address(&lb_pair, index),
                    funder: provider.pubkey(),
                    system_program: System::id(),
                },
                dlmm::client::args::InitializeBinArray { index },
            );
            self.send(&[initialize_bin_array], &[&provider]).unwrap();
        }

        let position = self.create_dlmm_position(&provider, lb_pair);
        let mut add = instruction(
            dlmm::ID,
            dlmm::client::accounts::AddLiquidityByStrategy2 {
                position,
                lb_pair,
                bin_array_bitmap_extension: None,
                user_token_x: x.account(&provider.pubkey()),
                user_token_y: y.account(&provider.pubkey()),
                reserve_x: self.dlmm_reserve(&x, &lb_pair),
                reserve_y: self.dlmm_reserve(&y, &lb_pair),
                token_x_mint: x.mint,
                token_y_mint: y.mint,
                sender: provider.pubkey(),
                token_x_program: x.program,
                token_y_program: y.program,
                event_authority: dlmm_event_authority(),
                program: dlmm::ID,
            },
            dlmm::client::args::AddLiquidityByStrategy2 {
                liquidity_parameter: dlmm::types::LiquidityParameterByStrategy {
                    amount_x: 1_000 * TOKENS,
                    amount_y: 1_000 * TOKENS,
                    active_id: 0,
                    max_active_bin_slippage: 3,
                    strategy_parameters: dlmm::types::StrategyParameters {
                        min_bin_id: DLMM_LOWER_BIN_ID,
                        max_bin_id: DLMM_UPPER_BIN_ID,
                        strategy_type: dlmm::types::StrategyType::SpotImBalanced,
                        parameteres: [0; 64],
                    },
                },
                remaining_accounts_info: dlmm::types::RemainingAccountsInfo { slices: vec![] },
            },
        );
        add.accounts.extend(dlmm_bin_arrays(&lb_pair));
        self.send(&[add], &[&provider]).unwrap();

        // A swap can take liquidity from the slot after the pool starts.
        let slot = self.svm.get_sysvar::<Clock>().slot;
        self.svm.warp_to_slot(slot + 1);
        lb_pair
    }

    /// An empty position of the owner over `DLMM_LOWER_BIN_ID` to `DLMM_UPPER_BIN_ID`.
    pub fn create_dlmm_position(&mut self, owner: &Keypair, lb_pair: Pubkey) -> Pubkey {
        let position = Keypair::new();
        let initialize = instruction(
            dlmm::ID,
            dlmm::client::accounts::InitializePosition2 {
                payer: owner.pubkey(),
                position: position.pubkey(),
                lb_pair,
                owner: owner.pubkey(),
                system_program: System::id(),
                event_authority: dlmm_event_authority(),
                program: dlmm::ID,
            },
            dlmm::client::args::InitializePosition2 {
                lower_bin_id: DLMM_LOWER_BIN_ID,
                width: DLMM_WIDTH,
            },
        );
        self.send(&[initialize], &[owner, &position]).unwrap();
        position.pubkey()
    }

    pub fn dlmm_reserve(&self, token: &Token, lb_pair: &Pubkey) -> Pubkey {
        dlmm_pda(&[lb_pair.as_ref(), token.mint.as_ref()])
    }
}

/// The bin arrays of the bins from `DLMM_LOWER_BIN_ID` to `DLMM_UPPER_BIN_ID`.
pub fn dlmm_bin_arrays(lb_pair: &Pubkey) -> [AccountMeta; 2] {
    [-1, 0].map(|index| AccountMeta::new(dlmm_bin_array_address(lb_pair, index), false))
}

pub fn dlmm_bin_array_address(lb_pair: &Pubkey, index: i64) -> Pubkey {
    dlmm_pda(&[
        dlmm::constants::BIN_ARRAY,
        lb_pair.as_ref(),
        &index.to_le_bytes(),
    ])
}

pub fn dlmm_oracle(lb_pair: &Pubkey) -> Pubkey {
    dlmm_pda(&[dlmm::constants::ORACLE, lb_pair.as_ref()])
}

pub fn dlmm_event_authority() -> Pubkey {
    dlmm_pda(&[b"__event_authority"])
}

fn dlmm_pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &dlmm::ID).0
}

// DLMM Pro

const DLMM_PRO_TICK_SPACING: u16 = 1;

/// The ticks of the liquidity that another wallet gives a DLMM Pro pool.
pub const DLMM_PRO_SEED_RANGE: dlmm_pro::types::TickRange = dlmm_pro::types::TickRange {
    tick_lower_id: -200,
    tick_upper_id: 200,
};

impl Market {
    /// A DLMM Pro pool with a price of 1, a tick spacing of 1 and a 1% fee, with liquidity from
    /// another wallet.
    pub fn create_dlmm_pro_pool(&mut self) -> Pubkey {
        let (x, y) = (self.token_x, self.token_y);
        let pool = dlmm_pro_pda(&[
            b"l_pool",
            x.mint.max(y.mint).as_ref(),
            x.mint.min(y.mint).as_ref(),
        ]);
        let provider = self.funded_wallet(1_000_000 * TOKENS);
        let mut base_fee = [0; 31];
        base_fee[..8].copy_from_slice(&(dlmm_pro::constants::FEE_DENOMINATOR / 100).to_le_bytes());

        let initialize = instruction(
            dlmm_pro::ID,
            dlmm_pro::client::accounts::InitializeLaunchPool {
                pool,
                token_x_mint: x.mint,
                token_y_mint: y.mint,
                tick_array_bitmap_extension: None,
                oracle: dlmm_pro_oracle(&pool),
                pool_authority: dlmm_pro_pool_authority(),
                reserve_x: self.dlmm_pro_reserve(&x, &pool),
                reserve_y: self.dlmm_pro_reserve(&y, &pool),
                token_badge_x: None,
                token_badge_y: None,
                creator: provider.pubkey(),
                payer: provider.pubkey(),
                token_x_program: x.program,
                token_y_program: y.program,
                system_program: System::id(),
                user_token_x: x.account(&provider.pubkey()),
                user_token_y: y.account(&provider.pubkey()),
                event_authority: dlmm_pro_event_authority(),
                program: dlmm_pro::ID,
            },
            dlmm_pro::client::args::InitializeLaunchPool {
                parameters: dlmm_pro::types::InitializePoolWithDynamicParameters {
                    pool_fees: dlmm_pro::types::PoolFeeParameters {
                        base_fee_parameter: dlmm_pro::types::BaseFeeConfigParameters {
                            base_fee_mode: 0,
                            data: base_fee,
                        },
                        dynamic_fee_parameter: None,
                    },
                    tick_spacing: DLMM_PRO_TICK_SPACING,
                    collect_fee_mode: 0,
                    initial_sqrt_price: SQRT_PRICE_ONE,
                    activation_type: 1,
                    activation_point: None,
                    extensions: 0,
                    pool_activation: None,
                },
            },
        );
        self.send(&[initialize], &[&provider]).unwrap();

        let nft_mint = Keypair::new();
        let position = dlmm_pro_position_address(&nft_mint.pubkey());
        let nft_account = dlmm_pro_nft_account(&nft_mint.pubkey(), &provider.pubkey());
        let tick_arrays = dlmm_pro_tick_arrays(&pool, &DLMM_PRO_SEED_RANGE);

        let mut open = instruction(
            dlmm_pro::ID,
            dlmm_pro::client::accounts::OpenPosition {
                pool,
                pool_authority: dlmm_pro_pool_authority(),
                nft_mint: nft_mint.pubkey(),
                nft_account,
                position,
                owner: provider.pubkey(),
                payer: provider.pubkey(),
                token_program: spl_token_2022::ID,
                system_program: System::id(),
                associated_token_program: associated_token::ID,
                event_authority: dlmm_pro_event_authority(),
                program: dlmm_pro::ID,
            },
            dlmm_pro::client::args::OpenPosition {
                parameters: dlmm_pro::types::OpenPositionParameters {
                    tick_ranges: vec![DLMM_PRO_SEED_RANGE],
                },
            },
        );
        open.accounts.extend(tick_arrays.clone());

        let mut add = instruction(
            dlmm_pro::ID,
            dlmm_pro::client::accounts::AddLiquidity {
                pool,
                pool_authority: dlmm_pro_pool_authority(),
                position,
                nft_account,
                tick_array_bitmap_extension: None,
                user_token_x: x.account(&provider.pubkey()),
                user_token_y: y.account(&provider.pubkey()),
                reserve_x: self.dlmm_pro_reserve(&x, &pool),
                reserve_y: self.dlmm_pro_reserve(&y, &pool),
                token_x_mint: x.mint,
                token_y_mint: y.mint,
                signer: provider.pubkey(),
                token_x_program: x.program,
                token_y_program: y.program,
                event_authority: dlmm_pro_event_authority(),
                program: dlmm_pro::ID,
            },
            dlmm_pro::client::args::AddLiquidity {
                parameters: dlmm_pro::types::AddLiquidityParameters {
                    max_amount_x: u64::MAX,
                    max_amount_y: u64::MAX,
                    expected_layout_version: None,
                    bitmap: 1,
                    // About 100,000 of each token over the range.
                    liquidities: vec![u128::from(10_000_000 * TOKENS)],
                },
                remaining_account_info: dlmm_pro::types::RemainingAccountsInfo { slices: vec![] },
            },
        );
        add.accounts.extend(tick_arrays);
        self.send(&[open, add], &[&provider, &nft_mint]).unwrap();
        pool
    }

    pub fn dlmm_pro_reserve(&self, token: &Token, pool: &Pubkey) -> Pubkey {
        dlmm_pro_pda(&[b"reserve", token.mint.as_ref(), pool.as_ref()])
    }
}

pub fn dlmm_pro_tick_array(pool: &Pubkey, tick_id: i32) -> AccountMeta {
    let index = tick_id.div_euclid(
        dlmm_pro::constants::MAX_TICKS_PER_ARRAY_U64 as i32 * i32::from(DLMM_PRO_TICK_SPACING),
    );
    AccountMeta::new(
        dlmm_pro_pda(&[b"tick_array", pool.as_ref(), &index.to_le_bytes()]),
        false,
    )
}

/// The tick arrays of both ends of a range whose ends lie in two arrays, in ascending order.
pub fn dlmm_pro_tick_arrays(pool: &Pubkey, range: &dlmm_pro::types::TickRange) -> Vec<AccountMeta> {
    vec![
        dlmm_pro_tick_array(pool, range.tick_lower_id),
        dlmm_pro_tick_array(pool, range.tick_upper_id),
    ]
}

pub fn dlmm_pro_position_address(nft_mint: &Pubkey) -> Pubkey {
    dlmm_pro_pda(&[b"position", nft_mint.as_ref()])
}

pub fn dlmm_pro_nft_account(nft_mint: &Pubkey, owner: &Pubkey) -> Pubkey {
    get_associated_token_address_with_program_id(owner, nft_mint, &spl_token_2022::ID)
}

pub fn dlmm_pro_oracle(pool: &Pubkey) -> Pubkey {
    dlmm_pro_pda(&[b"oracle", pool.as_ref()])
}

pub fn dlmm_pro_pool_authority() -> Pubkey {
    dlmm_pro_pda(&[b"pool_auth"])
}

pub fn dlmm_pro_event_authority() -> Pubkey {
    dlmm_pro_pda(&[b"__event_authority"])
}

pub fn dlmm_pro_pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &dlmm_pro::ID).0
}
