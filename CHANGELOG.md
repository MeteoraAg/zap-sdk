# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)

## [Unreleased]

### Added

### Changed

### Deprecated

### Removed

### Fixed

### Security

### Breaking Changes

## [3.1.3] - [PR #54](https://github.com/MeteoraAg/zap-sdk/pull/54)

### Added

- Zap ins and `rebalanceDlmmPosition` support Jupiter's attested swaps. Pass `transactionVersion: 1` and `attestFlow: true` in `jupiterQuoteOptions` to allow them. `zapOutThroughJupiter` throws for an attested swap, because the Zap program does not accept one.
- Added `transactionVersion` and `computeUnitPrice` to `JupiterBuildResponse`. Jupiter returns the compute unit price of a v1 swap there.

### Changed

- With Jupiter API v2, quotes are requested with `transactionVersion=0` and `attestFlow=false`. Pass either one in `jupiterQuoteOptions` or `queryParams` to override it.

### Fixed

- Zaps through Jupiter keep their lookup tables after 1 February 2027, when Jupiter returns v1 swaps by default. v1 swaps have no lookup tables, and `maxBytes` fails with them.
- Zaps through Jupiter keep working after 1 March 2027, when Jupiter returns attested v1 swaps by default. Earlier versions throw `Unsupported Jupiter instruction discriminator` for those.

## [3.1.2] - [PR #53](https://github.com/MeteoraAg/zap-sdk/pull/53)

### Changed

- Bumped the dependencies `@meteora-ag/cp-amm-sdk` to `^2.0.3` and `@meteora-ag/dlmm-pro-sdk` to `^0.3.3`.

### Fixed

- `getZapInDammV2DirectPoolParams` and `getZapInDammV2IndirectPoolParams` work with `@meteora-ag/cp-amm-sdk` 2.0.3 for a pool without liquidity. They threw `Token amount does not fit in a u64` at most prices. New installs of 3.1.1 get that version too.

## [3.1.1] - [PR #51](https://github.com/MeteoraAg/zap-sdk/pull/51)

### Added

- Added `disableJupiter` to `ZapConfig`. It leaves Jupiter out of the quotes, for a cluster it has no routes on, such as devnet.
- Exported `getJupAndDammV2Quotes`, which gets the two quotes `getZapInDammV2DirectPoolParams` takes.
- Added the optional `favorXInActiveId` to `estimateDlmmDirectSwap`, `estimateDlmmIndirectSwap` and `estimateDlmmRebalanceSwap`. Pass the value the zap in or rebalance gets, so that a range that starts at the active bin takes token X alone. About half of the input was left in the wallet before.

### Changed

- `buildJupiterSwapTransaction` and `zapOutThroughJupiter` throw unless the swap instruction calls Jupiter, is built for the user and pays the user's associated token account. `buildJupiterSwapTransaction` also throws when the instruction swaps another amount. A response that Jupiter built for another destination is no longer accepted.
- `getJupiterQuote`, `getJupAndDammV2Quotes` and the DLMM and DLMM Pro estimates throw when the request to Jupiter fails, for example because of a rate limit. They counted that as no route before, so a zap could swap through the pool at a worse price. A quote is still `null` when Jupiter has no route.
- Bumped the dependencies `@meteora-ag/cp-amm-sdk` to `^2.0.2`, `@meteora-ag/dlmm` to `^2.0.2` and `@meteora-ag/dlmm-pro-sdk` to `^0.3.2`.

### Deprecated

- `getDlmmTransferHookAccounts`. Use `getTransferHookAccounts` of the `DLMM` class.

### Fixed

- `getZapInDlmmDirectParams`, `getZapInDlmmIndirectParams` and `rebalanceDlmmPosition` create the bin arrays and the bitmap extension that the new range needs and that do not exist yet. The transaction failed before. They pass no bin array outside the range unless the active bin can reach it within the slippage, so a range inside one bin array no longer needs the one above it.
- When a DLMM zap in or rebalance swaps through the pool itself, `maxActiveBinSlippage` counts from the bin the swap ends in. The bins the swap crossed counted as slippage before. Check the price impact of the quote separately. A caller that adds the crossed bins to `maxActiveBinSlippage` can stop doing so.
- A DLMM zap in or rebalance that swaps SOL through the pool wraps it once. It wrapped the swapped amount a second time before, which needed that much more SOL in the wallet.
- A DLMM zap in or rebalance to a range that takes one token, such as one that ends at the active bin, swaps all of the other token to it. It swapped the wrong amount before and deposited almost nothing unless the caller set `singleSided`. The estimates now set it from the range when the caller leaves it out.
- A DLMM zap in of an amount too small to swap deposits it without a swap when the range takes both tokens. When the range takes only the other token, `estimateDlmmDirectSwap` throws. The transaction failed before.
- The DLMM estimates split an amount of a few thousand units or less in the right proportion.
- `estimateDlmmRebalanceSwap` quotes the pool without the liquidity that the rebalance withdraws before it swaps.
- `estimateDlmmRebalanceSwap` and `rebalanceDlmmPosition` count the transfer fee of a Token 2022 mint in what the rebalance withdraws. They swapped more than that before, which used the wallet's own tokens or failed.
- `rebalanceDlmmPosition` unwraps a reward paid in SOL when neither token of the pool is SOL.
- A DLMM Pro zap in and `openDlmmProCrossedLimitOrder` create the pool's bitmap extension when a range, a leftover range or the tick of the order needs it and it does not exist yet. The transaction failed before.
- A DLMM Pro zap in no longer fails with `ZeroLiquidity` when the pool price is so close to the end of a range that the range takes almost none of one token.
- `estimateDlmmProDirectSwap` finds a smaller swap when the pool cannot take the first one it tries and Jupiter has no quote, for ranges that take both tokens. It threw before.
- A DLMM Pro zap in and `openDlmmProCrossedLimitOrder` work when the user has no account yet for one of the tokens and the transfer hook of that token reads the owner of the account. They failed before.
- A DLMM Pro zap works for a token whose transfer hook has no list of extra accounts.
- A DLMM zap in, rebalance and zap out work for a token whose transfer hook derives an account from the addresses of the transfer. The transaction failed before.
- `getZapInDlmmProDirectParams` takes a fraction of a basis point in `swapSlippageBps`, like the other zap ins. It threw before.
- `getZapInDammV2DirectPoolParams` and `getZapInDammV2IndirectPoolParams` find the position NFT in the user's associated token account when it was transferred there. The zap in failed before. A caller that sets `positionNftAccount` on the params for this can stop doing so.
- `getZapInDammV2DirectPoolParams` and `getZapInDammV2IndirectPoolParams` work for a pool without liquidity when Jupiter quotes the swaps. They threw before.
- `getZapInDammV2DirectPoolParams` and `getZapInDammV2IndirectPoolParams` work for a pool whose price is so close to the end of its range that the pool takes almost none of one token, when the swap goes through Jupiter. The zap in failed before, or swapped the whole input and deposited nothing.
- `getZapInDammV2DirectPoolParams` returns the right `swapInEstimate.inAmount` for a swap of token A through the pool when the two tokens have different decimals, and for a swap of all of the input through the pool, where it was 0.
- `getJupAndDammV2Quotes` counts the transfer fee of a Token 2022 mint in the DAMM v2 quote.
- A zap in or rebalance creates the user's ledger account whenever it is not initialized. The transaction failed in some cases before.
- With Jupiter API v1, the error of `getJupiterSwapInstruction` has the status and the reason Jupiter returned.

## [3.0.0] - [PR #45](https://github.com/MeteoraAg/zap-sdk/pull/45)

### Added

- Added a client generated from the IDL with Codama, exported next to `Zap`. For each instruction of the program it has a builder and a parser (`get<Name>Instruction`, `parse<Name>Instruction`), and it has decoders for the ledger account and the crossed limit order event, `findLedgerPda`, `ZAP_PROGRAM_ADDRESS` and the program's errors as `ZAP_ERROR__<NAME>`.
- Added the type `ZapRpc`.
- Added the helper `getDlmmTransferHookAccounts`.

### Changed

- The SDK is built on `@solana/kit`, which is a peer dependency. Every function that took or returned a type of `@solana/web3.js`, `@solana/spl-token` or `bn.js` has a new signature, so this release is breaking for all callers.
- `new Zap(rpc, config?)` takes a Kit RPC in place of a `Connection`, and so do the helpers. The `connection` field of their params is now `rpc`.
- The builders return Kit instructions. `addressLookupTableAccounts` is now `addressesByLookupTableAddress`, which Kit's `compressTransactionMessageUsingAddressLookupTables` takes as is.
- A builder parameter whose account signs is a `TransactionSigner`, which the builder attaches to its instructions: `user`, the `position` of `buildZapInDlmmTransaction` and the `nftMint` of `buildZapInDlmmProTransaction` and `openDlmmProCrossedLimitOrder`. Every other key is an `Address`, including the `user` of the quote and estimate functions.
- Keys are an `Address` in place of a `PublicKey`, 64-bit and wider integers are a `bigint` in place of a `BN`, and byte arrays are a `ReadonlyUint8Array` in place of a `Buffer`.
- The parameter types of the program, such as `ZapOutParameters` and `DlmmProZapInParameters`, are the generated ones, under the same names. `ProgramStrategyType` is an enum.
- The `derive*` functions and `unwrapSOLInstruction` are async.
- `getOrCreateATAInstruction` no longer takes `connection` and `allowOwnerOffCurve`, and `unwrapSOLInstruction` no longer takes `allowOwnerOffCurve`. An owner off the ed25519 curve, such as a multisig vault, works in every builder.
- `getTokenAccountBalance` returns a `bigint` in place of a string.
- Renamed `JUP_V6_PROGRAM_ID`, `DAMM_V2_PROGRAM_ID`, `DLMM_PROGRAM_ID`, `DLMM_PRO_PROGRAM_ID`, `MEMO_PROGRAM_ID` and `ZAP_PROGRAM_ID` to `*_PROGRAM_ADDRESS`.
- Bumped the dependencies `@meteora-ag/cp-amm-sdk` to `^2.0.1`, `@meteora-ag/dlmm` to `^2.0.1` and `@meteora-ag/dlmm-pro-sdk` to `^0.3.1`.
- With DLMM SDK 2, the rebalance instruction of `rebalanceDlmmPosition` also takes the bin arrays the active bin can move to within the slippage, so its transaction can be larger than before.

### Removed

- Removed the `zapProgram` property of `Zap`, the types `ZapProgram` and `AccountsType`, and `convertAccountTypeToNumber`.
- Removed the dependencies `@solana/web3.js`, `@anchor-lang/core`, `@solana/spl-token`, `bn.js` and `invariant`.

### Fixed

- `buildZapInDlmmTransaction` and `rebalanceDlmmPosition` pass the transfer hook accounts of the pool's tokens. Without them, both failed on a DLMM pool that has a token with a transfer hook.
- `getExtraAccountMetasForTransferHook` returns the hook program when the hook has no extra account list. It returned no accounts, so zap ins and zap outs through DLMM failed for such a token.

## [2.2.0] - [PR #43](https://github.com/MeteoraAg/zap-sdk/pull/43)

### Added

- Support Zap program release 0.3.1, which adds the endpoints `zap_in_damm2` and `dlmm_pro_crossed_limit_order`.
- Added `openDlmmProCrossedLimitOrder` to open a crossed limit order on a DLMM Pro pool: it swaps through the pool up to the tick of the order, then places what is left as a limit order at that tick. It creates the user's token accounts and wraps and unwraps SOL. The NFT mint of the limit order must sign the transaction.
- Added the optional `maxSqrtPricePostSwapChangeBps` and `minLiquidity` to `getZapInDammV2DirectPoolParams`, `getZapInDammV2IndirectPoolParams` and `buildZapInDammV2Transaction`. `maxSqrtPricePostSwapChangeBps` bounds the price change after the zap in swaps through the pool and defaults to `maxSqrtPriceChangeBps`. `minLiquidity` fails the zap in when it adds less liquidity than that to the position.
- Added the helper `getDlmmProSwapTransferHookAccounts`, and the optional `tickIdLimit` and `maxTickArrays` of `getDlmmProTickArraysForSwap`.
- Added the types `OpenDlmmProCrossedLimitOrderParams` and `DlmmProFeeLimit`.
- Added the example `openDlmmProCrossedLimitOrder`.

### Changed

- `buildZapInDammV2Transaction` builds the `zap_in_damm2` instruction instead of `zap_in_damm_v2`, which the Zap program deprecates. It needs Zap program release 0.3.1.
- Zap program release 0.3.1 checks the price change of a DAMM v2 zap in before its first deposit, and after the swap only when the zap in swaps through the pool.
- Bumped the dependency `@meteora-ag/dlmm-pro-sdk` to `^0.2.0-rc.0`. The DLMM Pro methods need DLMM Pro program release 0.2.0.

## [2.1.1] - [PR #42](https://github.com/MeteoraAg/zap-sdk/pull/42)

### Fixed

- `getTokenAccountBalance` returns zero when the account is missing or is an uninitialized associated token account. A failed read, or any other account that is not a token account, now stops the transaction from being built. Wrapped SOL keeps the lamports above rent. `zapOutThroughJupiter`, `zapOutThroughDammV2`, `zapOutThroughDlmm` and `zapOutThroughDlmmPro` use that balance instead of treating every lookup failure as zero.
- `zapOutThroughDlmm` loads the bin arrays for the input mint. A Y-to-X zap out includes the bin arrays above the active bin.

## [2.1.0] - [PR #41](https://github.com/MeteoraAg/zap-sdk/pull/41)

### Added

- Support Zap program release 0.3.0, which adds the endpoint `zap_in_dlmm_pro` and swaps through DLMM Pro in `zap_out`.
- Added `zapOutThroughDlmmPro` to zap out by swapping through a DLMM Pro pool.
- Added `getZapInDlmmProDirectParams`, `getZapInDlmmProIndirectParams` and `buildZapInDlmmProTransaction` to zap in to a new DLMM Pro position. The position is given as tick ranges with weights, for example the `ranges` from `buildLiquidityShape` of `@meteora-ag/dlmm-pro-sdk`. `maxTickSlippage` and the optional `minMultiplier` bound the price slippage, and the optional `leftover` ranges take what the ranges leave of the token that is not used up. The position NFT mint passed to `buildZapInDlmmProTransaction` must sign the zap-in transaction.
- Added `estimateDlmmProDirectSwap` and `estimateDlmmProIndirectSwap` to size the swaps of a DLMM Pro zap in. They also return the pool tick and the multiplier expected when the zap in executes, to pass as the tick the ranges were built against and to derive `minMultiplier` from.
- Added `getDlmmProZapInMultiplier`, which mirrors how the program sizes the deposit, and `getDlmmProZapInTickArrays`, which returns the tick arrays the zap in needs, including the ones the `leftover` ranges can resolve to.
- Added the helpers `getDlmmProSwapInstruction`, `getDlmmProTickArraysForSwap`, `getDlmmProDepositTransferHookAccounts` and `deriveDlmmProEventAuthority`.
- Added the constants `DLMM_PRO_PROGRAM_ID` and `AMOUNT_IN_DLMM_PRO_OFFSET`.
- Added the examples `zapInDlmmProDirect`, `zapInDlmmProIndirect` and `zapOutThroughDlmmPro`.

### Changed

- Added the dependency `@meteora-ag/dlmm-pro-sdk`.
- The IDL of release 0.3.0 names the types it shares between the pool programs after their program. In `ZapTypes`, `remainingAccountsInfo`, `remainingAccountsSlice` and `accountsType` are now `dlmmDlmmTypesRemainingAccountsInfo`, `dlmmDlmmTypesRemainingAccountsSlice` and `dlmmDlmmTypesAccountsType`, and `pool` is now `cpAmmStatePoolPool`. The methods of the SDK take the same arguments as before.

## [2.0.0] - [PR #33](https://github.com/MeteoraAg/zap-sdk/pull/33)

### Added

- Added `jupiterApiVersion` in `ZapConfig`, using the new enum `JupiterApiVersion`, to choose the Jupiter Swap API version.

### Changed

- The zap-in instructions from `buildZapInDammV2Transaction`, `buildZapInDlmmTransaction` and `rebalanceDlmmPosition`, and the zap-out instructions from `zapOutThroughJupiter`, now create the user token accounts that Jupiter's `setupInstructions` ask for, such as one for an intermediate token of a multi-hop route. Each token account is created once, even when the zap and one or more Jupiter swaps all need it. Jupiter's other setup instructions, which wrap SOL, are still left out.
- `buildJupiterSwapTransaction` also returns Jupiter's `setupInstructions` as `TransactionInstruction`s. The zap-in param builders add the token account create instructions among them to `preInstructions`.
- `zapOutThroughJupiter` accepts the optional `setupInstructions` field on `jupiterSwapResponse`.
- `zapOutThroughJupiter` accepts the optional `addressesByLookupTableAddress` (v2) and `addressLookupTableAddresses` (v1) fields on `jupiterSwapResponse` and returns those lookup tables.
- `zapOutThroughJupiter` accepts `route_v2` and `shared_accounts_route_v2` swap instructions, and throws for a Jupiter instruction it does not support.

### Deprecated

- Deprecated `JupiterApiVersion.V1` in favour of `JupiterApiVersion.V2`. V1 will be removed in a future major version.
- Deprecated the type `JupiterSwapInstructionResponse` in favour of `JupiterSwapInstructions` and `JupiterBuildResponse`.
- Deprecated `AMOUNT_IN_JUP_V6_REVERSE_OFFSET`. It is only correct for the `route` and `shared_accounts_route` Jupiter instructions, and the SDK now finds the offset for each instruction itself.

### Removed

- Removed types `ZapInDammV2Response` and `ZapInDlmmResponse`. Use `ZapInstructionsResponse`.

### Breaking Changes

- `buildZapInDammV2Transaction`, `buildZapInDlmmTransaction`, `rebalanceDlmmPosition`, `zapOut`, `zapOutThroughJupiter`, `zapOutThroughDammV2` and `zapOutThroughDlmm` return `ZapInstructionsResponse`, which holds `instructions` in execution order and the `addressLookupTableAccounts` they use. They previously returned legacy `Transaction` objects. `rebalanceDlmmPosition` still returns `estimation`.
- The returned instructions contain no compute budget instructions, so the caller sets the compute unit limit. Previously the transactions carried compute unit limits, including 600,000 units on the `rebalanceDlmmPosition` zap-in transaction.
- `GetJupiterQuoteParams` only has `inputMint`, `outputMint`, `amount`, `user` and the optional `queryParams`, of the new type `JupiterQueryParams`. Every other Jupiter query parameter, such as `slippageBps` and `maxAccounts`, goes in `queryParams`, which replaces `additionalQueryParams`. `getJupiterQuote` sends nothing else, so Jupiter uses its own defaults: it no longer sends `forJitoBundle=true`, and under v1 it no longer sends `onlyDirectRoutes=true` and `restrictIntermediateTokens=true`. `queryParams` cannot override `inputMint`, `outputMint`, `amount` or `taker`.
- Removed `dynamicSlippage`, `onlyDirectRoutes`, `restrictIntermediateTokens`, `forJitoBundle`, `maxAccounts` and `slippageBps` from `GetJupiterQuoteParams`. Jupiter v2 `/swap/v2/build` does not support the first three. Pass any of them in `queryParams`.
- Added the optional `jupiterQuoteOptions` field, of type `JupiterQueryParams`, in `GetZapInDammV2DirectPoolParams`, `GetZapInDammV2IndirectPoolParams`, `GetJupAndDammV2QuotesParams`, `EstimateDlmmDirectSwapParams`, `EstimateDlmmIndirectSwapParams` and `EstimateDlmmRebalanceSwapParams`. It holds the Jupiter query parameters for the quotes, for example `{ maxAccounts: 50 }`. These helpers still send their slippage argument as `slippageBps`, and `jupiterQuoteOptions` overrides it.
- Removed the `maxAccounts` field from `GetZapInDammV2DirectPoolParams`, `GetZapInDammV2IndirectPoolParams` and `GetJupAndDammV2QuotesParams`. Pass it in `jupiterQuoteOptions`.
- The DLMM estimators no longer send `maxAccounts=50`. Without `jupiterQuoteOptions.maxAccounts`, Jupiter uses its default of 64.
- Removed the `maxAccounts` field from `GetZapInDlmmDirectParams`, `GetZapInDlmmIndirectParams` and `RebalanceDlmmPositionParams`. These functions execute the Jupiter quote from the estimate and did not use it.
- `buildJupiterSwapTransaction` no longer takes `maxAccounts`. Pass it in the optional `jupiterQuoteOptions` argument.
- `getZapInDammV2DirectPoolParams`, `getZapInDammV2IndirectPoolParams`, `getZapInDlmmDirectParams` and `getZapInDlmmIndirectParams` return `swapInstructions` and `addressLookupTableAccounts` instead of `swapTransactions`.
- `buildJupiterSwapTransaction` takes a `connection` as its first argument and returns `instruction` and `addressLookupTableAccounts` instead of `transaction`.
- The SDK uses Jupiter API v2 (`GET /swap/v2/build`) by default. Previously it used `GET /swap/v1/quote` and `POST /swap/v1/swap-instructions`. Set `jupiterApiVersion` to `JupiterApiVersion.V1` in `ZapConfig` to keep the v1 calls.
- `getJupiterQuote` takes one `GetJupiterQuoteParams` object with a required `user` field. It previously took positional arguments.
- `getJupAndDammV2Quotes` takes one `GetJupAndDammV2QuotesParams` object with a required `user` field. It previously took positional arguments.
- `EstimateDlmmDirectSwapParams`, `EstimateDlmmIndirectSwapParams` and `EstimateDlmmRebalanceSwapParams` require `user`, the wallet the Jupiter swap is built for.
- `getJupiterSwapInstruction` returns `JupiterSwapInstructions` instead of `JupiterSwapInstructionResponse`. Under v2 it makes no request and returns the instructions in the quote, so the quote must come from `getJupiterQuote` for the same user. Previously it always called `POST /swap/v1/swap-instructions`.
- `buildJupiterSwapTransaction` throws when the supplied `jupiterQuoteResponse` has an `inAmount` different from `amount`, or carries swap instructions built for another wallet. Previously it used the supplied quote without a check.
- The fields of `JupiterQuoteResponse` that only v1 returns are optional.
- The SDK depends on `@anchor-lang/core` instead of `@coral-xyz/anchor`, so `ZapProgram` and `Zap.zapProgram` are a `Program` from `@anchor-lang/core`.

## [1.3.2] - [PR #27](https://github.com/MeteoraAg/zap-sdk/pull/32)

- Add `forJitoBundle` in `getJupiterQuote` to exclude AMMs that explicitly block Jito bundles

## [1.3.1] - [PR #27](https://github.com/MeteoraAg/zap-sdk/pull/31)

### Changed

- Support DLMM 0.12.0 by marking `bin_array_bitmap_extension` as writable and bumping `@meteora-ag/dlmm` to `^1.9.8` for updated swap quote math (collect fee mode + limit order).

## [1.3.0] - [PR #27](https://github.com/MeteoraAg/zap-sdk/pull/30)

### Added

- Support Zap-In to damm-V2 Compounding Pool Fee Mode.
- Support Zap-In to single-sided damm-v2 pool. A single-sided pool is a pool that fully contains only one token of the pool pair, either fully token A (`sqrt_price` at `sqrt_min_price`) or fully token B (`sqrt_price` at `sqrt_max_price`).

### Fixed

- Rebalance DLMM position with 1 bin. Reference: https://github.com/MeteoraAg/dlmm-sdk/pull/286

## [1.2.0] - [PR #27](https://github.com/MeteoraAg/zap-sdk/pull/27)

### Added

- Jupiter API Setup section in README with instructions for obtaining API keys and configuring the SDK

### Changed

- Replace `lite-api.jup.ag` with `api.jup.ag` as the default Jupiter API endpoint
- Add optional `config.jupiterApiUrl` and `config.jupiterApiKey` parameters to `Zap` class constructor and all Jupiter-related helper functions (`getJupiterQuote`, `getJupiterSwapInstruction`, `buildJupiterSwapTransaction`, `getJupAndDammV2Quotes`, `estimateDlmmIndirectSwap`, `estimateDlmmDirectSwap`, `estimateDlmmRebalanceSwap`) for explicit API configuration

## [1.1.2] - [PR #26](https://github.com/MeteoraAg/zap-sdk/pull/26)

### Fixed

- Remove unecessary WrapSOL instruction in `rebalanceDlmmPosition` since we already filter out the instruction to close the WSOL account, the SOL will be kept in WSOL form until the end of rebalancing. This unecessary instruction causes the transaction to fail if user has less SOL balance than the calculated SOL after swap.

## [1.1.1] - [PR #24](https://github.com/MeteoraAg/zap-sdk/pull/24)

### Fixed

- Properly handle network errors in `getJupiterQuote` and `getJupiterSwapInstruction`
- Reuse estimate quote in `buildJupiterSwapTransaction` instead of fetching new one where possible, which is all dlmm zap in

## [1.1.0] - [PR #18](https://github.com/MeteoraAg/zap-sdk/pull/18)

### Added

- `getZapInDammV2DirectPoolParams` function. It returns parameters for building a DAMM V2 zap-in transaction through direct route, where the input token matches one of the pool tokens.
- `getZapInDammV2IndirectPoolParams` function. It returns parameters for building a DAMM V2 zap-in transaction through indirect route, where the input token doesn't match either pool token.
- `buildZapInDammV2Transaction` function. It builds the DAMM V2 zap-in transaction by swapping an input token into token a and token b based on the pool ratio and depositing them into the pool.
- `getZapInDlmmDirectParams` function. It returns parameters for building a DLMM zap-in transaction through direct route, where the input token matches one of the pool tokens.
- `getZapInDlmmIndirectParams` function. It returns parameters for building a DLMM zap-in transaction through indirect route, where the input token doesn't match either pool token.
- `buildZapInDlmmTransaction` function. It builds the DLMM zap-in transaction with swap and add liquidity, supporting both balanced (50:50) and single-sided deposits based on configuration.
- `rebalanceDlmmPosition` function. It rebalances an existing DLMM position by withdrawing liquidity, swapping tokens into a balanced ratio, and depositing liquidity back into the position based on the strategy.
- `estimateDlmmDirectSwap` function. It calculates the swap amount for direct route zap-in to achieve balanced token amounts for the position.
- `estimateDlmmIndirectSwap` function. It calculates the swap amounts for indirect route zap-in to achieve balanced token amounts for the position.
- `estimateDlmmRebalanceSwap` function. It calculates the swap amount for position rebalancing to achieve balanced token amounts.

## [1.0.4] - [PR #14](https://github.com/MeteoraAg/zap-sdk/pull/14)

### Added

- added `dynamicSlippage` parameter to `getJupiterQuote` function
