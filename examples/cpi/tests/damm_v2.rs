mod common;

use anchor_lang::{prelude::*, solana_program::instruction::Instruction, InstructionData};
use common::*;
use cpi_example::zap::{self, error::ZapError, types::ZapOutParameters};
use solana_keypair::Keypair;
use solana_signer::Signer;

struct User {
    market: Market,
    pool: Pubkey,
    owner: Keypair,
    position: DammV2Position,
}

impl User {
    fn new() -> Self {
        let mut market = Market::new();
        let pool = market.create_damm_v2_pool();
        let owner = market.funded_wallet(1_000 * TOKENS);
        let position = market.create_damm_v2_position(&owner, pool);
        Self {
            market,
            pool,
            owner,
            position,
        }
    }

    fn pool_state(&self) -> cp_amm::accounts::Pool {
        self.market.read(&self.pool)
    }

    fn position_liquidity(&self) -> u128 {
        let position: cp_amm::accounts::Position = self.market.read(&self.position.address);
        position.unlocked_liquidity
    }

    /// Sets the ledger to `amount` of token A, zaps it in and closes the ledger, in one
    /// transaction.
    fn zap_in(&self, amount: u64, min_liquidity: Option<u128>) -> [Instruction; 4] {
        let owner = self.owner.pubkey();
        let (a, b) = (self.market.token_x, self.market.token_y);
        let zap_in = instruction(
            cpi_example::ID,
            cpi_example::accounts::ZapInDamm2 {
                ledger: ledger_address(&owner),
                pool: self.pool,
                pool_authority: damm_v2_pool_authority(),
                position: self.position.address,
                token_a_account: a.account(&owner),
                token_b_account: b.account(&owner),
                token_a_vault: self.market.damm_v2_vault(&a, &self.pool),
                token_b_vault: self.market.damm_v2_vault(&b, &self.pool),
                token_a_mint: a.mint,
                token_b_mint: b.mint,
                position_nft_account: self.position.nft_account,
                owner,
                token_a_program: a.program,
                token_b_program: b.program,
                damm_program: cp_amm::ID,
                damm_event_authority: damm_v2_event_authority(),
                zap_program: zap::ID,
            },
            cpi_example::instruction::ZapInDamm2 {
                pre_sqrt_price: self.pool_state().sqrt_price,
                max_sqrt_price_change_bps: 100,
                max_sqrt_price_post_swap_change_bps: 100,
                min_liquidity,
            },
        );
        [
            initialize_ledger_account(&owner),
            set_ledger_balance(&owner, amount, true),
            zap_in,
            close_ledger_account(&owner, &owner),
        ]
    }
}

#[test]
fn zaps_one_token_into_a_position() {
    let mut user = User::new();
    let owner = user.owner.pubkey();
    let amount = 100 * TOKENS;
    let [a_before, b_before] = user.market.balances(&owner);
    let sqrt_price_before = { user.pool_state().sqrt_price };

    let zap_in = user.zap_in(amount, None);
    user.market.send(&zap_in, &[&user.owner]).unwrap();

    let [a_after, b_after] = user.market.balances(&owner);
    assert!(user.position_liquidity() > 0);
    // Token A was sold in the pool for the token B side of the deposit.
    assert!({ user.pool_state().sqrt_price } < sqrt_price_before);
    assert!((amount * 99 / 100..=amount).contains(&(a_before - a_after)));
    assert!(b_after.abs_diff(b_before) < amount / 100);
    assert_eq!(user.market.lamports(&ledger_address(&owner)), 0);
}

#[test]
fn zap_in_fails_below_the_minimum_liquidity() {
    let mut user = User::new();

    let zap_in = user.zap_in(100 * TOKENS, Some(u128::MAX));
    let failure = user.market.send(&zap_in, &[&user.owner]).unwrap_err();

    assert_custom_error(failure, ZapError::InsufficientLiquidity);
}

#[test]
fn zaps_out_a_share_of_what_the_token_account_gained() {
    let mut user = User::new();
    let owner = user.owner.pubkey();
    let (a, b) = (user.market.token_x, user.market.token_y);
    let added = 100 * TOKENS;
    let [a_before, b_before] = user.market.balances(&owner);
    user.market.mint_to(&a, &owner, added);

    let mut zap_out = instruction(
        cpi_example::ID,
        cpi_example::accounts::ZapOut {
            user_token_in_account: a.account(&owner),
            amm_program: cp_amm::ID,
            zap_program: zap::ID,
        },
        cpi_example::instruction::ZapOut {
            params: ZapOutParameters {
                percentage: 50,
                offset_amount_in: 8,
                pre_user_token_balance: a_before,
                max_swap_amount: added,
                // Zap writes the amount in.
                payload_data: cp_amm::client::args::Swap {
                    _params: cp_amm::types::SwapParameters {
                        amount_in: 0,
                        minimum_amount_out: 45 * TOKENS,
                    },
                }
                .data(),
            },
        },
    );
    zap_out.accounts.extend(
        cp_amm::client::accounts::Swap {
            pool_authority: damm_v2_pool_authority(),
            pool: user.pool,
            input_token_account: a.account(&owner),
            output_token_account: b.account(&owner),
            token_a_vault: user.market.damm_v2_vault(&a, &user.pool),
            token_b_vault: user.market.damm_v2_vault(&b, &user.pool),
            token_a_mint: a.mint,
            token_b_mint: b.mint,
            payer: owner,
            token_a_program: a.program,
            token_b_program: b.program,
            referral_token_account: None,
            event_authority: damm_v2_event_authority(),
            program: cp_amm::ID,
        }
        .to_account_metas(None),
    );
    user.market.send(&[zap_out], &[&user.owner]).unwrap();

    let [a_after, b_after] = user.market.balances(&owner);
    assert_eq!(a_after, a_before + added / 2);
    assert!(b_after >= b_before + 45 * TOKENS);
}
