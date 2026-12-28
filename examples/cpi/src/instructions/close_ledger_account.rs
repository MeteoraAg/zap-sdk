use anchor_lang::prelude::*;

use crate::zap::{self, accounts::UserLedger, program::Zap};

#[derive(Accounts)]
pub struct CloseLedgerAccount<'info> {
    #[account(mut)]
    pub ledger: AccountLoader<'info, UserLedger>,
    pub owner: Signer<'info>,
    #[account(mut)]
    pub rent_receiver: Signer<'info>,
    pub zap_program: Program<'info, Zap>,
}

pub fn close_ledger_account(ctx: Context<CloseLedgerAccount>) -> Result<()> {
    let accounts = ctx.accounts;

    zap::cpi::close_ledger_account(CpiContext::new(
        accounts.zap_program.key(),
        zap::cpi::accounts::CloseLedgerAccount {
            ledger: accounts.ledger.to_account_info(),
            owner: accounts.owner.to_account_info(),
            rent_receiver: accounts.rent_receiver.to_account_info(),
        },
    ))
}
