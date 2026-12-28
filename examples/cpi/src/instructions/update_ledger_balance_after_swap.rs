use anchor_lang::prelude::*;
use anchor_spl::token_interface::TokenAccount;

use crate::zap::{self, accounts::UserLedger, program::Zap};

#[derive(Accounts)]
pub struct UpdateLedgerBalanceAfterSwap<'info> {
    #[account(mut)]
    pub ledger: AccountLoader<'info, UserLedger>,
    pub token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub owner: Signer<'info>,
    pub zap_program: Program<'info, Zap>,
}

/// The ledger amount becomes what `token_account` gained over `pre_source_token_balance`, up to
/// `max_transfer_amount`.
pub fn update_ledger_balance_after_swap(
    ctx: Context<UpdateLedgerBalanceAfterSwap>,
    pre_source_token_balance: u64,
    max_transfer_amount: u64,
    is_token_a: bool,
) -> Result<()> {
    let accounts = ctx.accounts;

    zap::cpi::update_ledger_balance_after_swap(
        CpiContext::new(
            accounts.zap_program.key(),
            zap::cpi::accounts::UpdateLedgerBalanceAfterSwap {
                ledger: accounts.ledger.to_account_info(),
                token_account: accounts.token_account.to_account_info(),
                owner: accounts.owner.to_account_info(),
            },
        ),
        pre_source_token_balance,
        max_transfer_amount,
        is_token_a,
    )
}
