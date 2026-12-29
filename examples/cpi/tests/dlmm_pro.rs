mod common;

use anchor_lang::{prelude::*, InstructionData};
use anchor_spl::{associated_token, token_2022};
use common::*;
use cpi_example::zap::{
    self,
    types::{
        DlmmProCrossedLimitOrderParameters, DlmmProPositionRangeParameters,
        DlmmProRemainingAccountsInfo, DlmmProZapInParameters, FeeLimit, ZapOutParameters,
    },
};
use solana_keypair::Keypair;
use solana_signer::Signer;

#[test]
fn zaps_into_a_new_position() {
    let mut market = Market::new();
    let pool = market.create_dlmm_pro_pool();
    let owner = market.funded_wallet(1_000 * TOKENS);
    let user = owner.pubkey();
    let nft_mint = Keypair::new();
    let nft_account = dlmm_pro_nft_account(&nft_mint.pubkey(), &user);
    let position = dlmm_pro_position_address(&nft_mint.pubkey());
    let (token_x, token_y) = (market.token_x, market.token_y);
    let amount = 100 * TOKENS;
    let range = dlmm_pro::types::TickRange {
        tick_lower_id: -100,
        tick_upper_id: 100,
    };
    let pool_liquidity_before = { market.read::<dlmm_pro::accounts::Pool>(&pool).liquidity };

    let mut zap_in = instruction(
        cpi_example::ID,
        cpi_example::accounts::ZapInDlmmPro {
            ledger: ledger_address(&user),
            pool,
            pool_authority: dlmm_pro_pool_authority(),
            nft_mint: nft_mint.pubkey(),
            nft_account,
            position,
            tick_array_bitmap_extension: None,
            user_token_x: token_x.account(&user),
            user_token_y: token_y.account(&user),
            reserve_x: market.dlmm_pro_reserve(&token_x, &pool),
            reserve_y: market.dlmm_pro_reserve(&token_y, &pool),
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            dlmm_pro_program: dlmm_pro::ID,
            owner: user,
            rent_payer: user,
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            nft_token_program: token_2022::ID,
            system_program: System::id(),
            associated_token_program: associated_token::ID,
            dlmm_pro_event_authority: dlmm_pro_event_authority(),
            zap_program: zap::ID,
        },
        cpi_example::instruction::ZapInDlmmPro {
            parameters: DlmmProZapInParameters {
                ranges: vec![DlmmProPositionRangeParameters {
                    tick_lower_id: range.tick_lower_id,
                    tick_upper_id: range.tick_upper_id,
                    weight: 1,
                }],
                current_tick_id: 0,
                max_tick_slippage: 1,
                min_multiplier: Some(1),
                leftover: None,
            },
            remaining_accounts_info: DlmmProRemainingAccountsInfo { slices: vec![] },
        },
    );
    zap_in.accounts.extend(dlmm_pro_tick_arrays(&pool, &range));
    market
        .send(
            &[
                initialize_ledger_account(&user),
                set_ledger_balance(&user, amount, true),
                set_ledger_balance(&user, amount, false),
                zap_in,
                close_ledger_account(&user, &user),
            ],
            &[&owner, &nft_mint],
        )
        .unwrap();

    assert_eq!(market.token_amount(&nft_account), 1);
    let account: dlmm_pro::accounts::PositionArray = market.read(&position);
    assert_eq!(account.pool, pool);
    assert_eq!(account.nft_mint, nft_mint.pubkey());
    // The range covers the price, so its liquidity is active in the pool.
    assert!({ market.read::<dlmm_pro::accounts::Pool>(&pool).liquidity } > pool_liquidity_before);
    for balance in market.balances(&user) {
        let spent = 1_000 * TOKENS - balance;
        assert!((amount * 99 / 100..=amount).contains(&spent));
    }
}

#[test]
fn fills_a_crossed_limit_order_and_places_the_rest() {
    let mut market = Market::new();
    let pool = market.create_dlmm_pro_pool();
    let amount = 10_000 * TOKENS;
    let owner = market.funded_wallet(amount);
    let user = owner.pubkey();
    let nft_mint = Keypair::new();
    let nft_account = dlmm_pro_nft_account(&nft_mint.pubkey(), &user);
    let limit_order = dlmm_pro_pda(&[b"limit_order", nft_mint.pubkey().as_ref()]);
    let (token_x, token_y) = (market.token_x, market.token_y);
    // An ask below the price of the pool, at tick 0.
    let tick_id = -8;

    let mut order = instruction(
        cpi_example::ID,
        cpi_example::accounts::DlmmProCrossedLimitOrder {
            pool,
            pool_authority: dlmm_pro_pool_authority(),
            nft_mint: nft_mint.pubkey(),
            nft_account,
            limit_order,
            tick_array_bitmap_extension: None,
            user_token_x: token_x.account(&user),
            user_token_y: token_y.account(&user),
            reserve_x: market.dlmm_pro_reserve(&token_x, &pool),
            reserve_y: market.dlmm_pro_reserve(&token_y, &pool),
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            oracle: dlmm_pro_oracle(&pool),
            dlmm_pro_program: dlmm_pro::ID,
            owner: user,
            rent_payer: user,
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            nft_token_program: token_2022::ID,
            system_program: System::id(),
            associated_token_program: associated_token::ID,
            memo_program: MEMO_PROGRAM_ID,
            dlmm_pro_event_authority: dlmm_pro_event_authority(),
            zap_program: zap::ID,
        },
        cpi_example::instruction::DlmmProCrossedLimitOrder {
            parameters: DlmmProCrossedLimitOrderParameters {
                is_ask_side: true,
                amount,
                tick_id,
                fee_limit: FeeLimit {
                    max_transfer_fee_input_mint_bps: None,
                    max_transfer_fee_output_mint_bps: None,
                    max_trading_fee_numerator: None,
                },
                allow_partial_fill: false,
            },
            remaining_accounts_info: DlmmProRemainingAccountsInfo { slices: vec![] },
        },
    );
    // The swap goes down to the lower end of the liquidity. The order's tick array is last.
    order.accounts.extend([
        dlmm_pro_tick_array(&pool, DLMM_PRO_SEED_RANGE.tick_lower_id),
        dlmm_pro_tick_array(&pool, tick_id),
    ]);
    market.send(&[order], &[&owner, &nft_mint]).unwrap();

    let state: dlmm_pro::accounts::Pool = market.read(&pool);
    assert!((tick_id - 1..=tick_id).contains(&{ state.tick_current_id }));
    let [x_after, y_after] = market.balances(&user);
    assert_eq!(x_after, 0);
    assert!(y_after > amount);
    assert_eq!(market.token_amount(&nft_account), 1);
    let placed: dlmm_pro::accounts::LimitOrder = market.read(&limit_order);
    assert_eq!(placed.pool, pool);
    assert_eq!(placed.nft_mint, nft_mint.pubkey());
}

#[test]
fn zaps_out_through_a_swap() {
    let mut market = Market::new();
    let pool = market.create_dlmm_pro_pool();
    let owner = market.funded_wallet(1_000 * TOKENS);
    let user = owner.pubkey();
    let (token_x, token_y) = (market.token_x, market.token_y);
    let amount = 100 * TOKENS;
    let [x_before, y_before] = market.balances(&user);
    market.mint_to(&token_x, &user, amount);

    let mut zap_out = instruction(
        cpi_example::ID,
        cpi_example::accounts::ZapOut {
            user_token_in_account: token_x.account(&user),
            amm_program: dlmm_pro::ID,
            zap_program: zap::ID,
        },
        cpi_example::instruction::ZapOut {
            params: ZapOutParameters {
                percentage: 100,
                offset_amount_in: 8,
                pre_user_token_balance: x_before,
                max_swap_amount: amount,
                // Zap writes the amount in.
                payload_data: dlmm_pro::client::args::Swap {
                    parameters: dlmm_pro::types::SwapExactInParameters {
                        input_amount: 0,
                        minimum_output_amount: 90 * TOKENS,
                    },
                    remaining_accounts_info: dlmm_pro::types::RemainingAccountsInfo {
                        slices: vec![],
                    },
                }
                .data(),
            },
        },
    );
    zap_out.accounts.extend(
        dlmm_pro::client::accounts::Swap {
            pool,
            pool_authority: dlmm_pro_pool_authority(),
            tick_array_bitmap_extension: None,
            reserve_x: market.dlmm_pro_reserve(&token_x, &pool),
            reserve_y: market.dlmm_pro_reserve(&token_y, &pool),
            user_token_in: token_x.account(&user),
            user_token_out: token_y.account(&user),
            referral: None,
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            oracle: dlmm_pro_oracle(&pool),
            user,
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            memo_program: MEMO_PROGRAM_ID,
            event_authority: dlmm_pro_event_authority(),
            program: dlmm_pro::ID,
        }
        .to_account_metas(None),
    );
    zap_out.accounts.push(dlmm_pro_tick_array(
        &pool,
        DLMM_PRO_SEED_RANGE.tick_lower_id,
    ));
    market.send(&[zap_out], &[&owner]).unwrap();

    let [x_after, y_after] = market.balances(&user);
    assert_eq!(x_after, x_before);
    assert!(y_after >= y_before + 90 * TOKENS);
}
