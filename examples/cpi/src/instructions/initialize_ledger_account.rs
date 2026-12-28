use anchor_lang::prelude::*;

use crate::zap::{self, program::Zap};

#[derive(Accounts)]
pub struct InitializeLedgerAccount<'info> {
    /// CHECK: Zap checks the address, which is derived from `owner`.
    #[account(mut)]
    pub ledger: UncheckedAccount<'info>,
    pub owner: Signer<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
    pub zap_program: Program<'info, Zap>,
}

pub fn initialize_ledger_account(ctx: Context<InitializeLedgerAccount>) -> Result<()> {
    let accounts = ctx.accounts;

    zap::cpi::initialize_ledger_account(CpiContext::new(
        accounts.zap_program.key(),
        zap::cpi::accounts::InitializeLedgerAccount {
            ledger: accounts.ledger.to_account_info(),
            owner: accounts.owner.to_account_info(),
            payer: accounts.payer.to_account_info(),
            system_program: accounts.system_program.to_account_info(),
        },
    ))
}
