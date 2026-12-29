use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::zap::{self, accounts::UserLedger, program::Zap};

#[derive(Accounts)]
pub struct ZapInDamm2<'info> {
    #[account(mut)]
    pub ledger: AccountLoader<'info, UserLedger>,
    /// CHECK: Zap checks that it is a DAMM v2 pool.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: DAMM v2 checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    /// CHECK: DAMM v2 checks the position.
    #[account(mut)]
    pub position: UncheckedAccount<'info>,
    #[account(mut)]
    pub token_a_account: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub token_b_account: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub token_a_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub token_b_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_a_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_b_mint: Box<InterfaceAccount<'info, Mint>>,
    pub position_nft_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub owner: Signer<'info>,
    pub token_a_program: Interface<'info, TokenInterface>,
    pub token_b_program: Interface<'info, TokenInterface>,
    /// CHECK: Zap checks the address.
    pub damm_program: UncheckedAccount<'info>,
    /// CHECK: DAMM v2 checks the address.
    pub damm_event_authority: UncheckedAccount<'info>,
    pub zap_program: Program<'info, Zap>,
}

pub fn zap_in_damm2(
    ctx: Context<ZapInDamm2>,
    pre_sqrt_price: u128,
    max_sqrt_price_change_bps: u32,
    max_sqrt_price_post_swap_change_bps: u32,
    min_liquidity: Option<u128>,
) -> Result<()> {
    let accounts = ctx.accounts;

    zap::cpi::zap_in_damm2(
        CpiContext::new(
            accounts.zap_program.key(),
            zap::cpi::accounts::ZapInDamm2 {
                ledger: accounts.ledger.to_account_info(),
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                position: accounts.position.to_account_info(),
                token_a_account: accounts.token_a_account.to_account_info(),
                token_b_account: accounts.token_b_account.to_account_info(),
                token_a_vault: accounts.token_a_vault.to_account_info(),
                token_b_vault: accounts.token_b_vault.to_account_info(),
                token_a_mint: accounts.token_a_mint.to_account_info(),
                token_b_mint: accounts.token_b_mint.to_account_info(),
                position_nft_account: accounts.position_nft_account.to_account_info(),
                owner: accounts.owner.to_account_info(),
                token_a_program: accounts.token_a_program.to_account_info(),
                token_b_program: accounts.token_b_program.to_account_info(),
                damm_program: accounts.damm_program.to_account_info(),
                damm_event_authority: accounts.damm_event_authority.to_account_info(),
            },
        ),
        pre_sqrt_price,
        max_sqrt_price_change_bps,
        max_sqrt_price_post_swap_change_bps,
        min_liquidity,
    )
}
