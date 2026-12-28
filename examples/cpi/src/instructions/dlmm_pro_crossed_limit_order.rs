use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_2022::Token2022,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

use crate::zap::{
    self,
    program::Zap,
    types::{DlmmProCrossedLimitOrderParameters, DlmmProRemainingAccountsInfo},
};

#[derive(Accounts)]
pub struct DlmmProCrossedLimitOrder<'info> {
    /// CHECK: Zap checks that it is a DLMM Pro pool.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    /// A new keypair. Its address identifies the order.
    #[account(mut)]
    pub nft_mint: Signer<'info>,
    /// CHECK: DLMM Pro creates it as `owner`'s associated token account.
    #[account(mut)]
    pub nft_account: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro creates it, at an address derived from the NFT mint.
    #[account(mut)]
    pub limit_order: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro checks the bitmap extension.
    #[account(mut)]
    pub tick_array_bitmap_extension: Option<UncheckedAccount<'info>>,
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
    /// CHECK: DLMM Pro checks the oracle.
    #[account(mut)]
    pub oracle: UncheckedAccount<'info>,
    /// CHECK: Zap checks the address.
    pub dlmm_pro_program: UncheckedAccount<'info>,
    pub owner: Signer<'info>,
    #[account(mut)]
    pub rent_payer: Signer<'info>,
    pub token_x_program: Interface<'info, TokenInterface>,
    pub token_y_program: Interface<'info, TokenInterface>,
    pub nft_token_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    /// CHECK: DLMM Pro checks the address.
    pub memo_program: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub zap_program: Program<'info, Zap>,
}

/// The remaining accounts are the transfer hook accounts that `remaining_accounts_info` describes,
/// then the tick arrays of the swap in swap direction, then the tick array of `parameters.tick_id`.
pub fn dlmm_pro_crossed_limit_order<'info>(
    ctx: Context<'info, DlmmProCrossedLimitOrder<'info>>,
    parameters: DlmmProCrossedLimitOrderParameters,
    remaining_accounts_info: DlmmProRemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;

    zap::cpi::dlmm_pro_crossed_limit_order(
        CpiContext::new(
            accounts.zap_program.key(),
            zap::cpi::accounts::DlmmProCrossedLimitOrder {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                nft_mint: accounts.nft_mint.to_account_info(),
                nft_account: accounts.nft_account.to_account_info(),
                limit_order: accounts.limit_order.to_account_info(),
                tick_array_bitmap_extension: accounts
                    .tick_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                user_token_x: accounts.user_token_x.to_account_info(),
                user_token_y: accounts.user_token_y.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                oracle: accounts.oracle.to_account_info(),
                dlmm_pro_program: accounts.dlmm_pro_program.to_account_info(),
                owner: accounts.owner.to_account_info(),
                rent_payer: accounts.rent_payer.to_account_info(),
                token_x_program: accounts.token_x_program.to_account_info(),
                token_y_program: accounts.token_y_program.to_account_info(),
                nft_token_program: accounts.nft_token_program.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                associated_token_program: accounts.associated_token_program.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                dlmm_pro_event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        parameters,
        remaining_accounts_info,
    )
}
