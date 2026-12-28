use anchor_lang::prelude::*;

use crate::zap::{self, accounts::UserLedger, program::Zap};

#[derive(Accounts)]
pub struct SetLedgerBalance<'info> {
    #[account(mut)]
    pub ledger: AccountLoader<'info, UserLedger>,
    pub owner: Signer<'info>,
    pub zap_program: Program<'info, Zap>,
}

/// `is_token_a` is true for token A of a DAMM v2 pool or token X of a DLMM or DLMM Pro pool.
pub fn set_ledger_balance(
    ctx: Context<SetLedgerBalance>,
    amount: u64,
    is_token_a: bool,
) -> Result<()> {
    let accounts = ctx.accounts;

    zap::cpi::set_ledger_balance(
        CpiContext::new(
            accounts.zap_program.key(),
            zap::cpi::accounts::SetLedgerBalance {
                ledger: accounts.ledger.to_account_info(),
                owner: accounts.owner.to_account_info(),
            },
        ),
        amount,
        is_token_a,
    )
}
