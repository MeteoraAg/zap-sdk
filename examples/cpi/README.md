# Zap CPI Example

An [Anchor](https://www.anchor-lang.com) program with one instruction per user-facing instruction of Zap. Each has the same name and arguments as the instruction it calls, and the user's wallet signs. `declare_program!` generates the CPI code from the SDK's IDL, and the tests run against the Zap, DAMM v2, DLMM and DLMM Pro binaries in [`tests/fixtures`](../../tests/fixtures).

The deprecated `zap_in_damm_v2` is left out. Use `zap_in_damm2`.

| Area         | Instruction                                                                                              | What it does                                                          |
| ------------ | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Ledger       | [`initialize_ledger_account`](./src/instructions/initialize_ledger_account.rs)                           | Creates the ledger that holds the amounts of the owner's next zap in. |
|              | [`set_ledger_balance`](./src/instructions/set_ledger_balance.rs)                                         | Sets the ledger amount of one token.                                  |
|              | [`update_ledger_balance_after_swap`](./src/instructions/update_ledger_balance_after_swap.rs)             | Sets the ledger amount of one token to what a swap paid out.          |
|              | [`close_ledger_account`](./src/instructions/close_ledger_account.rs)                                     | Closes the ledger and returns its rent.                               |
| Zap in       | [`zap_in_damm2`](./src/instructions/zap_in_damm2.rs)                                                     | Adds the ledger amounts to a DAMM v2 position.                        |
|              | [`zap_in_dlmm_for_initialized_position`](./src/instructions/zap_in_dlmm_for_initialized_position.rs)     | Adds the ledger amounts to an existing DLMM position.                 |
|              | [`zap_in_dlmm_for_uninitialized_position`](./src/instructions/zap_in_dlmm_for_uninitialized_position.rs) | Creates a DLMM position and adds the ledger amounts to it.            |
|              | [`zap_in_dlmm_pro`](./src/instructions/zap_in_dlmm_pro.rs)                                               | Creates a DLMM Pro position and adds the ledger amounts to it.        |
| Limit orders | [`dlmm_pro_crossed_limit_order`](./src/instructions/dlmm_pro_crossed_limit_order.rs)                     | Swaps up to a tick and places what is left as a limit order there.    |
| Zap out      | [`zap_out`](./src/instructions/zap_out.rs)                                                               | Swaps a share of what was added to a token account, through an AMM.   |

A zap in takes its amounts from the ledger of the owner: initialize the ledger, fill it, zap in and close it. The ledger instructions can be in the same transaction as the zap in. Fill it with `set_ledger_balance` for tokens the owner already has, and with `update_ledger_balance_after_swap` for tokens that a swap earlier in the transaction paid out. `is_token_a` is also true for token X.

`zap_out` swaps `percentage` of what the token account gained over `pre_user_token_balance`, at most `max_swap_amount`.

## Remaining Accounts

The client passes these after the accounts of the instruction, in this order. The other instructions take none.

| Instruction                    | Transfer hook accounts | Then                                                                        |
| ------------------------------ | ---------------------- | --------------------------------------------------------------------------- |
| `zap_in_dlmm_for_*`            | Token X, token Y       | Bin arrays of the position                                                  |
| `zap_in_dlmm_pro`              | Token X, token Y       | Tick arrays of the ranges, ascending                                        |
| `dlmm_pro_crossed_limit_order` | Token X, token Y       | Tick arrays of the swap in swap direction, then the tick array of the order |
| `zap_out`                      | See below              | The accounts of the swap instruction of `amm_program`                       |

`remaining_accounts_info` tells Zap how many hook accounts each token has. Pass no slices for tokens without a transfer hook.

The bin arrays for `zap_in_dlmm_for_*` must exist already. Create missing ones first with DLMM's `initialize_bin_array`.

With `leftover`, `zap_in_dlmm_pro` also takes the tick arrays of both leftover ranges. When `is_inner_tick_relative` is true, pass every tick array their inner ticks can fall in within `max_tick_slippage`.

For `zap_out`, `payload_data` is the data of the AMM's swap instruction: DAMM v2 `swap`, DLMM `swap2`, DLMM Pro `swap`, or Jupiter v6 `route`, `route_v2`, `shared_accounts_route` or `shared_accounts_route_v2`. Zap rejects any other, such as DAMM v2 `swap2`. It finds and overwrites the amount in itself, and ignores `offset_amount_in`. The remaining accounts are those of that swap instruction, transfer hook accounts and tick or bin arrays included, with the user marked as a signer.

## Build and Test

You need Rust and the [Solana CLI](https://solana.com/docs/intro/installation) 4.1 or later. `--arch v3` builds for SBPF version 3, the only version that mainnet accepts for new programs.

```bash
cd examples/cpi
cargo build-sbf --arch v3
cargo test
```

## Use It in Your Program

1. Copy the instruction files you need, and [`idls/zap.json`](./idls/zap.json) into an `idls` folder next to your `Cargo.toml`. It is `src/idl/zap/idl.json` with the type names that contain `::` renamed, because `declare_program!` rejects them. The other files in `idls` are only for the tests.
2. Add [`declare_program!(zap);`](https://www.anchor-lang.com/docs/features/declare-program) to your `lib.rs` and the dependencies of [`Cargo.toml`](./Cargo.toml) to yours. The instruction files import `crate::zap`, the module it generates from the IDL.
3. Set your own program ID in `declare_id!`.

Keep these properties when you change the code:

- `Program<'info, Zap>` pins the program that receives the signatures.
- The caller sets the limits and minimum amounts, such as `min_liquidity`, the price bounds and the minimum out in `payload_data`. Quote off-chain and pass them in. A limit calculated on-chain from the pool's current price moves with that price and protects nothing.
- When a PDA of your program owns the funds, sign with `CpiContext::new_with_signer` and its seeds. For `zap_out`, also set `is_signer` on the PDA's `AccountInfo` in the remaining accounts, because Anchor takes the flag from there.

This program is an example and has not been audited.
