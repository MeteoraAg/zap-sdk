// The arguments are those of the Zap instructions.
#![allow(clippy::too_many_arguments)]

use anchor_lang::prelude::*;

pub mod instructions;

use instructions::*;

declare_id!("CpiExampLe111111111111111111111111111111111");

declare_program!(zap);

use zap::types::{
    DlmmProCrossedLimitOrderParameters, DlmmProRemainingAccountsInfo, DlmmProZapInParameters,
    DlmmRemainingAccountsInfo, StrategyType, ZapOutParameters,
};

#[program]
pub mod cpi_example {
    use super::*;

    // Ledger

    /// Creates the ledger that holds the amounts of the owner's next zap in.
    pub fn initialize_ledger_account(ctx: Context<InitializeLedgerAccount>) -> Result<()> {
        instructions::initialize_ledger_account(ctx)
    }

    /// Sets the ledger amount of one token.
    pub fn set_ledger_balance(
        ctx: Context<SetLedgerBalance>,
        amount: u64,
        is_token_a: bool,
    ) -> Result<()> {
        instructions::set_ledger_balance(ctx, amount, is_token_a)
    }

    /// Sets the ledger amount of one token to what a swap paid out.
    pub fn update_ledger_balance_after_swap(
        ctx: Context<UpdateLedgerBalanceAfterSwap>,
        pre_source_token_balance: u64,
        max_transfer_amount: u64,
        is_token_a: bool,
    ) -> Result<()> {
        instructions::update_ledger_balance_after_swap(
            ctx,
            pre_source_token_balance,
            max_transfer_amount,
            is_token_a,
        )
    }

    /// Closes the ledger and returns its rent.
    pub fn close_ledger_account(ctx: Context<CloseLedgerAccount>) -> Result<()> {
        instructions::close_ledger_account(ctx)
    }

    // Zap in

    /// Adds the ledger amounts to a DAMM v2 position, swapping in the pool to balance them.
    pub fn zap_in_damm2(
        ctx: Context<ZapInDamm2>,
        pre_sqrt_price: u128,
        max_sqrt_price_change_bps: u32,
        max_sqrt_price_post_swap_change_bps: u32,
        min_liquidity: Option<u128>,
    ) -> Result<()> {
        instructions::zap_in_damm2(
            ctx,
            pre_sqrt_price,
            max_sqrt_price_change_bps,
            max_sqrt_price_post_swap_change_bps,
            min_liquidity,
        )
    }

    /// Adds the ledger amounts to an existing DLMM position.
    pub fn zap_in_dlmm_for_initialized_position<'info>(
        ctx: Context<'info, ZapInDlmmForInitializedPosition<'info>>,
        active_id: i32,
        min_delta_id: i32,
        max_delta_id: i32,
        max_active_bin_slippage: u16,
        favor_x_in_active_id: bool,
        strategy: StrategyType,
        remaining_accounts_info: DlmmRemainingAccountsInfo,
    ) -> Result<()> {
        instructions::zap_in_dlmm_for_initialized_position(
            ctx,
            active_id,
            min_delta_id,
            max_delta_id,
            max_active_bin_slippage,
            favor_x_in_active_id,
            strategy,
            remaining_accounts_info,
        )
    }

    /// Creates a DLMM position and adds the ledger amounts to it.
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
        instructions::zap_in_dlmm_for_uninitialized_position(
            ctx,
            min_delta_id,
            max_delta_id,
            active_id,
            max_active_bin_slippage,
            favor_x_in_active_id,
            strategy,
            remaining_accounts_info,
        )
    }

    /// Creates a DLMM Pro position and adds the ledger amounts to it.
    pub fn zap_in_dlmm_pro<'info>(
        ctx: Context<'info, ZapInDlmmPro<'info>>,
        parameters: DlmmProZapInParameters,
        remaining_accounts_info: DlmmProRemainingAccountsInfo,
    ) -> Result<()> {
        instructions::zap_in_dlmm_pro(ctx, parameters, remaining_accounts_info)
    }

    // Limit orders

    /// Swaps up to a tick of a DLMM Pro pool and places what is left as a limit order there.
    pub fn dlmm_pro_crossed_limit_order<'info>(
        ctx: Context<'info, DlmmProCrossedLimitOrder<'info>>,
        parameters: DlmmProCrossedLimitOrderParameters,
        remaining_accounts_info: DlmmProRemainingAccountsInfo,
    ) -> Result<()> {
        instructions::dlmm_pro_crossed_limit_order(ctx, parameters, remaining_accounts_info)
    }

    // Zap out

    /// Swaps a share of what was added to a token account, through an AMM.
    pub fn zap_out<'info>(
        ctx: Context<'info, ZapOut<'info>>,
        params: ZapOutParameters,
    ) -> Result<()> {
        instructions::zap_out(ctx, params)
    }
}
