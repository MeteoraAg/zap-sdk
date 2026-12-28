mod common;

use anchor_lang::{prelude::*, solana_program::instruction::Instruction, InstructionData};
use common::*;
use cpi_example::zap::{
    self,
    types::{DlmmRemainingAccountsInfo, StrategyType, ZapOutParameters},
};
use solana_keypair::Keypair;
use solana_signer::Signer;

const AMOUNT: u64 = 100 * TOKENS;

/// The ledger instructions that go before a zap in of `AMOUNT` of each token.
fn fill_ledger(owner: &Pubkey) -> [Instruction; 3] {
    [
        initialize_ledger_account(owner),
        set_ledger_balance(owner, AMOUNT, true),
        set_ledger_balance(owner, AMOUNT, false),
    ]
}

fn assert_zapped_in(market: &Market, lb_pair: Pubkey, position: &Pubkey, owner: &Pubkey) {
    let account: dlmm::accounts::PositionV2 = market.read(position);
    assert_eq!(account.lb_pair, lb_pair);
    assert_eq!(account.owner, *owner);
    assert_eq!(
        [account.lower_bin_id, account.upper_bin_id],
        [DLMM_LOWER_BIN_ID, DLMM_UPPER_BIN_ID]
    );
    let shares = account.liquidity_shares;
    assert!(shares[..DLMM_WIDTH as usize].iter().all(|share| *share > 0));

    for balance in market.balances(owner) {
        let spent = 1_000 * TOKENS - balance;
        assert!((AMOUNT * 99 / 100..=AMOUNT).contains(&spent));
    }
}

#[test]
fn zaps_into_a_new_position() {
    let mut market = Market::new();
    let lb_pair = market.create_dlmm_pool();
    let owner = market.funded_wallet(1_000 * TOKENS);
    let position = Keypair::new();
    let (token_x, token_y) = (market.token_x, market.token_y);

    let mut zap_in = instruction(
        cpi_example::ID,
        cpi_example::accounts::ZapInDlmmForUninitializedPosition {
            ledger: ledger_address(&owner.pubkey()),
            lb_pair,
            position: position.pubkey(),
            bin_array_bitmap_extension: None,
            user_token_x: token_x.account(&owner.pubkey()),
            user_token_y: token_y.account(&owner.pubkey()),
            reserve_x: market.dlmm_reserve(&token_x, &lb_pair),
            reserve_y: market.dlmm_reserve(&token_y, &lb_pair),
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            dlmm_program: dlmm::ID,
            owner: owner.pubkey(),
            rent_payer: owner.pubkey(),
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            memo_program: MEMO_PROGRAM_ID,
            system_program: System::id(),
            dlmm_event_authority: dlmm_event_authority(),
            zap_program: zap::ID,
        },
        cpi_example::instruction::ZapInDlmmForUninitializedPosition {
            min_delta_id: DLMM_LOWER_BIN_ID,
            max_delta_id: DLMM_UPPER_BIN_ID,
            active_id: 0,
            max_active_bin_slippage: 3,
            favor_x_in_active_id: false,
            strategy: StrategyType::Spot,
            remaining_accounts_info: DlmmRemainingAccountsInfo { slices: vec![] },
        },
    );
    zap_in.accounts.extend(dlmm_bin_arrays(&lb_pair));

    let [initialize, set_x, set_y] = fill_ledger(&owner.pubkey());
    let close = close_ledger_account(&owner.pubkey(), &owner.pubkey());
    market
        .send(
            &[initialize, set_x, set_y, zap_in, close],
            &[&owner, &position],
        )
        .unwrap();

    assert_zapped_in(&market, lb_pair, &position.pubkey(), &owner.pubkey());
}

#[test]
fn zaps_into_an_existing_position() {
    let mut market = Market::new();
    let lb_pair = market.create_dlmm_pool();
    let owner = market.funded_wallet(1_000 * TOKENS);
    let position = market.create_dlmm_position(&owner, lb_pair);
    let (token_x, token_y) = (market.token_x, market.token_y);

    let mut zap_in = instruction(
        cpi_example::ID,
        cpi_example::accounts::ZapInDlmmForInitializedPosition {
            ledger: ledger_address(&owner.pubkey()),
            lb_pair,
            position,
            bin_array_bitmap_extension: None,
            user_token_x: token_x.account(&owner.pubkey()),
            user_token_y: token_y.account(&owner.pubkey()),
            reserve_x: market.dlmm_reserve(&token_x, &lb_pair),
            reserve_y: market.dlmm_reserve(&token_y, &lb_pair),
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            dlmm_program: dlmm::ID,
            owner: owner.pubkey(),
            rent_payer: owner.pubkey(),
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            memo_program: MEMO_PROGRAM_ID,
            system_program: System::id(),
            dlmm_event_authority: dlmm_event_authority(),
            zap_program: zap::ID,
        },
        cpi_example::instruction::ZapInDlmmForInitializedPosition {
            active_id: 0,
            min_delta_id: DLMM_LOWER_BIN_ID,
            max_delta_id: DLMM_UPPER_BIN_ID,
            max_active_bin_slippage: 3,
            favor_x_in_active_id: false,
            strategy: StrategyType::Spot,
            remaining_accounts_info: DlmmRemainingAccountsInfo { slices: vec![] },
        },
    );
    zap_in.accounts.extend(dlmm_bin_arrays(&lb_pair));

    let [initialize, set_x, set_y] = fill_ledger(&owner.pubkey());
    let close = close_ledger_account(&owner.pubkey(), &owner.pubkey());
    market
        .send(&[initialize, set_x, set_y, zap_in, close], &[&owner])
        .unwrap();

    assert_zapped_in(&market, lb_pair, &position, &owner.pubkey());
}

#[test]
fn zaps_out_through_swap2() {
    let mut market = Market::new();
    let lb_pair = market.create_dlmm_pool();
    let owner = market.funded_wallet(1_000 * TOKENS);
    let user = owner.pubkey();
    let (token_x, token_y) = (market.token_x, market.token_y);
    let [x_before, y_before] = market.balances(&user);
    market.mint_to(&token_x, &user, AMOUNT);

    let mut zap_out = instruction(
        cpi_example::ID,
        cpi_example::accounts::ZapOut {
            user_token_in_account: token_x.account(&user),
            amm_program: dlmm::ID,
            zap_program: zap::ID,
        },
        cpi_example::instruction::ZapOut {
            params: ZapOutParameters {
                percentage: 100,
                offset_amount_in: 8,
                pre_user_token_balance: x_before,
                max_swap_amount: AMOUNT / 2,
                // Zap writes the amount in.
                payload_data: dlmm::client::args::Swap2 {
                    amount_in: 0,
                    min_amount_out: 45 * TOKENS,
                    remaining_accounts_info: dlmm::types::RemainingAccountsInfo { slices: vec![] },
                }
                .data(),
            },
        },
    );
    zap_out.accounts.extend(
        dlmm::client::accounts::Swap2 {
            lb_pair,
            bin_array_bitmap_extension: None,
            reserve_x: market.dlmm_reserve(&token_x, &lb_pair),
            reserve_y: market.dlmm_reserve(&token_y, &lb_pair),
            user_token_in: token_x.account(&user),
            user_token_out: token_y.account(&user),
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            oracle: dlmm_oracle(&lb_pair),
            host_fee_in: None,
            user,
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            memo_program: MEMO_PROGRAM_ID,
            event_authority: dlmm_event_authority(),
            program: dlmm::ID,
        }
        .to_account_metas(None),
    );
    // Selling token X moves the price down from bin 0.
    zap_out
        .accounts
        .extend(dlmm_bin_arrays(&lb_pair).into_iter().rev());
    market.send(&[zap_out], &[&owner]).unwrap();

    let [x_after, y_after] = market.balances(&user);
    // `max_swap_amount` caps the share.
    assert_eq!(x_after, x_before + AMOUNT / 2);
    assert!(y_after >= y_before + 45 * TOKENS);
}
