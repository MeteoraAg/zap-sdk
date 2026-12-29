use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::zap::{
    self,
    accounts::UserLedger,
    program::Zap,
    types::{DlmmRemainingAccountsInfo, StrategyType},
};

#[derive(Accounts)]
pub struct ZapInDlmmForUninitializedPosition<'info> {
    #[account(mut)]
    pub ledger: AccountLoader<'info, UserLedger>,
    /// CHECK: Zap checks that it is a DLMM pool.
    #[account(mut)]
    pub lb_pair: UncheckedAccount<'info>,
    /// A new keypair. DLMM creates the position at its address.
    #[account(mut)]
    pub position: Signer<'info>,
    /// CHECK: DLMM checks the bitmap extension.
    #[account(mut)]
    pub bin_array_bitmap_extension: Option<UncheckedAccount<'info>>,
    #[account(mut)]
    pub user_token_x: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub user_token_y: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub reserve_x: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub reserve_y: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_x_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_y_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: Zap checks the address.
    pub dlmm_program: UncheckedAccount<'info>,
    pub owner: Signer<'info>,
    #[account(mut)]
    pub rent_payer: Signer<'info>,
    pub token_x_program: Interface<'info, TokenInterface>,
    pub token_y_program: Interface<'info, TokenInterface>,
    /// CHECK: DLMM checks the address.
    pub memo_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: DLMM checks the address.
    pub dlmm_event_authority: UncheckedAccount<'info>,
    pub zap_program: Program<'info, Zap>,
}

/// The remaining accounts are the transfer hook accounts that `remaining_accounts_info` describes,
/// then the bin arrays of the position.
///
/// The bin arrays must exist already. Create missing ones first with DLMM's `initialize_bin_array`.
pub fn zap_in_dlmm_for_uninitialized_position<'info>(
    ctx: Context<'info, ZapInDlmmForUninitializedPosition<'info>>,
    min_delta_id: i32,
    max_delta_id: i32,
    active_id: i32,
    max_active_bin_slippage: u16,
    favor_x_in_active_id: bool,
    strategy: StrategyType,
    remaining_accounts_info: DlmmRemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;

    zap::cpi::zap_in_dlmm_for_uninitialized_position(
        CpiContext::new(
            accounts.zap_program.key(),
            zap::cpi::accounts::ZapInDlmmForUninitializedPosition {
                ledger: accounts.ledger.to_account_info(),
                lb_pair: accounts.lb_pair.to_account_info(),
                position: accounts.position.to_account_info(),
                bin_array_bitmap_extension: accounts
                    .bin_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                user_token_x: accounts.user_token_x.to_account_info(),
                user_token_y: accounts.user_token_y.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                dlmm_program: accounts.dlmm_program.to_account_info(),
                owner: accounts.owner.to_account_info(),
                rent_payer: accounts.rent_payer.to_account_info(),
                token_x_program: accounts.token_x_program.to_account_info(),
                token_y_program: accounts.token_y_program.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                dlmm_event_authority: accounts.dlmm_event_authority.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        min_delta_id,
        max_delta_id,
        active_id,
        max_active_bin_slippage,
        favor_x_in_active_id,
        strategy,
        remaining_accounts_info,
    )
}
