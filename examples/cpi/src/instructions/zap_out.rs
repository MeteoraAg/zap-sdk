use anchor_lang::prelude::*;
use anchor_spl::token_interface::TokenAccount;

use crate::zap::{self, program::Zap, types::ZapOutParameters};

#[derive(Accounts)]
pub struct ZapOut<'info> {
    #[account(mut)]
    pub user_token_in_account: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: Zap checks that it is an AMM it supports.
    pub amm_program: UncheckedAccount<'info>,
    pub zap_program: Program<'info, Zap>,
}

/// The remaining accounts are the accounts of the swap instruction of `amm_program`, in its order.
/// The user that signs the swap is one of them.
pub fn zap_out<'info>(ctx: Context<'info, ZapOut<'info>>, params: ZapOutParameters) -> Result<()> {
    let accounts = ctx.accounts;

    zap::cpi::zap_out(
        CpiContext::new(
            accounts.zap_program.key(),
            zap::cpi::accounts::ZapOut {
                user_token_in_account: accounts.user_token_in_account.to_account_info(),
                amm_program: accounts.amm_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        params,
    )
}
