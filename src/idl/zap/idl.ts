/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/zap.json`.
 */
export type Zap = {
  "address": "zapvX9M3uf5pvy4wRPAbQgdQsM1xmuiFnkfHKPvwMiz",
  "metadata": {
    "name": "zap",
    "version": "0.3.1",
    "spec": "0.1.0",
    "description": "Created with Anchor"
  },
  "instructions": [
    {
      "name": "closeLedgerAccount",
      "discriminator": [
        189,
        122,
        172,
        13,
        122,
        54,
        54,
        51
      ],
      "accounts": [
        {
          "name": "ledger",
          "writable": true
        },
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "ledger"
          ]
        },
        {
          "name": "rentReceiver",
          "writable": true,
          "signer": true
        }
      ],
      "args": []
    },
    {
      "name": "dlmmProCrossedLimitOrder",
      "discriminator": [
        119,
        36,
        236,
        37,
        252,
        145,
        29,
        1
      ],
      "accounts": [
        {
          "name": "pool",
          "writable": true
        },
        {
          "name": "poolAuthority"
        },
        {
          "name": "nftMint",
          "docs": [
            "limit order nft mint, created by dlmm-pro",
            "Check it is different from owner and rent payer to avoid user passing them wrongly"
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "nftAccount",
          "writable": true
        },
        {
          "name": "limitOrder",
          "writable": true
        },
        {
          "name": "tickArrayBitmapExtension",
          "writable": true,
          "optional": true
        },
        {
          "name": "userTokenX",
          "docs": [
            "user token x. Its mint is checked here as dlmm-pro takes the swap direction from the mint",
            "of user_token_in: with x and y swapped, an ask would run as a bid and still succeed"
          ],
          "writable": true
        },
        {
          "name": "userTokenY",
          "docs": [
            "user token y, its mint is checked for the same reason as user_token_x"
          ],
          "writable": true
        },
        {
          "name": "reserveX",
          "writable": true
        },
        {
          "name": "reserveY",
          "writable": true
        },
        {
          "name": "tokenXMint",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "tokenYMint",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "oracle",
          "writable": true
        },
        {
          "name": "dlmmProProgram",
          "address": "dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n"
        },
        {
          "name": "owner",
          "docs": [
            "owner of the tokens and of the limit order"
          ],
          "signer": true
        },
        {
          "name": "rentPayer",
          "writable": true,
          "signer": true
        },
        {
          "name": "tokenXProgram"
        },
        {
          "name": "tokenYProgram"
        },
        {
          "name": "nftTokenProgram"
        },
        {
          "name": "systemProgram"
        },
        {
          "name": "associatedTokenProgram"
        },
        {
          "name": "memoProgram"
        },
        {
          "name": "dlmmProEventAuthority"
        }
      ],
      "args": [
        {
          "name": "parameters",
          "type": {
            "defined": {
              "name": "dlmmProCrossedLimitOrderParameters"
            }
          }
        },
        {
          "name": "remainingAccountsInfo",
          "type": {
            "defined": {
              "name": "dlmmProDlmmProTypesRemainingAccountsInfo"
            }
          }
        }
      ]
    },
    {
      "name": "initializeLedgerAccount",
      "discriminator": [
        120,
        69,
        30,
        74,
        76,
        242,
        153,
        162
      ],
      "accounts": [
        {
          "name": "ledger",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  117,
                  115,
                  101,
                  114,
                  95,
                  108,
                  101,
                  100,
                  103,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "owner"
              }
            ]
          }
        },
        {
          "name": "owner",
          "signer": true
        },
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "setLedgerBalance",
      "discriminator": [
        131,
        49,
        240,
        17,
        228,
        248,
        156,
        54
      ],
      "accounts": [
        {
          "name": "ledger",
          "writable": true
        },
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "ledger"
          ]
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        },
        {
          "name": "isTokenA",
          "type": "bool"
        }
      ]
    },
    {
      "name": "updateLedgerBalanceAfterSwap",
      "discriminator": [
        59,
        206,
        173,
        232,
        94,
        57,
        174,
        202
      ],
      "accounts": [
        {
          "name": "ledger",
          "writable": true
        },
        {
          "name": "tokenAccount"
        },
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "ledger"
          ]
        }
      ],
      "args": [
        {
          "name": "preSourceTokenBalance",
          "type": "u64"
        },
        {
          "name": "maxTransferAmount",
          "type": "u64"
        },
        {
          "name": "isTokenA",
          "type": "bool"
        }
      ]
    },
    {
      "name": "zapInDamm2",
      "discriminator": [
        40,
        192,
        45,
        13,
        244,
        48,
        19,
        68
      ],
      "accounts": [
        {
          "name": "ledger",
          "writable": true
        },
        {
          "name": "pool",
          "writable": true
        },
        {
          "name": "poolAuthority"
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "tokenAAccount",
          "writable": true
        },
        {
          "name": "tokenBAccount",
          "writable": true
        },
        {
          "name": "tokenAVault",
          "writable": true
        },
        {
          "name": "tokenBVault",
          "writable": true
        },
        {
          "name": "tokenAMint"
        },
        {
          "name": "tokenBMint"
        },
        {
          "name": "positionNftAccount"
        },
        {
          "name": "owner",
          "docs": [
            "owner of position"
          ],
          "signer": true,
          "relations": [
            "ledger"
          ]
        },
        {
          "name": "tokenAProgram"
        },
        {
          "name": "tokenBProgram"
        },
        {
          "name": "dammProgram",
          "address": "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG"
        },
        {
          "name": "dammEventAuthority"
        }
      ],
      "args": [
        {
          "name": "preSqrtPrice",
          "type": "u128"
        },
        {
          "name": "maxSqrtPriceChangeBps",
          "type": "u32"
        },
        {
          "name": "maxSqrtPricePostSwapChangeBps",
          "type": "u32"
        },
        {
          "name": "minLiquidity",
          "type": {
            "option": "u128"
          }
        }
      ]
    },
    {
      "name": "zapInDammV2",
      "docs": [
        "Deprecated: use `zap_in_damm2`, which bounds the price at the first add liquidity and",
        "after the swap separately. `max_sqrt_price_change_bps` bounds both here"
      ],
      "discriminator": [
        243,
        243,
        119,
        52,
        199,
        44,
        154,
        186
      ],
      "accounts": [
        {
          "name": "ledger",
          "writable": true
        },
        {
          "name": "pool",
          "writable": true
        },
        {
          "name": "poolAuthority"
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "tokenAAccount",
          "writable": true
        },
        {
          "name": "tokenBAccount",
          "writable": true
        },
        {
          "name": "tokenAVault",
          "writable": true
        },
        {
          "name": "tokenBVault",
          "writable": true
        },
        {
          "name": "tokenAMint"
        },
        {
          "name": "tokenBMint"
        },
        {
          "name": "positionNftAccount"
        },
        {
          "name": "owner",
          "docs": [
            "owner of position"
          ],
          "signer": true,
          "relations": [
            "ledger"
          ]
        },
        {
          "name": "tokenAProgram"
        },
        {
          "name": "tokenBProgram"
        },
        {
          "name": "dammProgram",
          "address": "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG"
        },
        {
          "name": "dammEventAuthority"
        }
      ],
      "args": [
        {
          "name": "preSqrtPrice",
          "type": "u128"
        },
        {
          "name": "maxSqrtPriceChangeBps",
          "type": "u32"
        }
      ]
    },
    {
      "name": "zapInDlmmForInitializedPosition",
      "discriminator": [
        184,
        71,
        198,
        231,
        129,
        110,
        193,
        67
      ],
      "accounts": [
        {
          "name": "ledger",
          "writable": true
        },
        {
          "name": "lbPair",
          "docs": [
            "lb pair"
          ],
          "writable": true
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "binArrayBitmapExtension",
          "writable": true,
          "optional": true
        },
        {
          "name": "userTokenX",
          "writable": true
        },
        {
          "name": "userTokenY",
          "writable": true
        },
        {
          "name": "reserveX",
          "writable": true
        },
        {
          "name": "reserveY",
          "writable": true
        },
        {
          "name": "tokenXMint"
        },
        {
          "name": "tokenYMint"
        },
        {
          "name": "dlmmProgram",
          "address": "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"
        },
        {
          "name": "owner",
          "docs": [
            "owner of position"
          ],
          "signer": true,
          "relations": [
            "ledger"
          ]
        },
        {
          "name": "rentPayer",
          "writable": true,
          "signer": true
        },
        {
          "name": "tokenXProgram"
        },
        {
          "name": "tokenYProgram"
        },
        {
          "name": "memoProgram"
        },
        {
          "name": "systemProgram"
        },
        {
          "name": "dlmmEventAuthority"
        }
      ],
      "args": [
        {
          "name": "activeId",
          "type": "i32"
        },
        {
          "name": "minDeltaId",
          "type": "i32"
        },
        {
          "name": "maxDeltaId",
          "type": "i32"
        },
        {
          "name": "maxActiveBinSlippage",
          "type": "u16"
        },
        {
          "name": "favorXInActiveId",
          "type": "bool"
        },
        {
          "name": "strategy",
          "type": {
            "defined": {
              "name": "strategyType"
            }
          }
        },
        {
          "name": "remainingAccountsInfo",
          "type": {
            "defined": {
              "name": "dlmmDlmmTypesRemainingAccountsInfo"
            }
          }
        }
      ]
    },
    {
      "name": "zapInDlmmForUninitializedPosition",
      "discriminator": [
        59,
        220,
        182,
        27,
        254,
        253,
        2,
        232
      ],
      "accounts": [
        {
          "name": "ledger",
          "writable": true
        },
        {
          "name": "lbPair",
          "docs": [
            "lb pair"
          ],
          "writable": true
        },
        {
          "name": "position",
          "docs": [
            "user position",
            "Check it is different from owner to avoid user to pass owner address wrongly"
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "binArrayBitmapExtension",
          "writable": true,
          "optional": true
        },
        {
          "name": "userTokenX",
          "writable": true
        },
        {
          "name": "userTokenY",
          "writable": true
        },
        {
          "name": "reserveX",
          "writable": true
        },
        {
          "name": "reserveY",
          "writable": true
        },
        {
          "name": "tokenXMint"
        },
        {
          "name": "tokenYMint"
        },
        {
          "name": "dlmmProgram",
          "address": "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"
        },
        {
          "name": "owner",
          "docs": [
            "owner of position"
          ],
          "signer": true,
          "relations": [
            "ledger"
          ]
        },
        {
          "name": "rentPayer",
          "writable": true,
          "signer": true
        },
        {
          "name": "tokenXProgram"
        },
        {
          "name": "tokenYProgram"
        },
        {
          "name": "memoProgram"
        },
        {
          "name": "systemProgram"
        },
        {
          "name": "dlmmEventAuthority"
        }
      ],
      "args": [
        {
          "name": "minDeltaId",
          "type": "i32"
        },
        {
          "name": "maxDeltaId",
          "type": "i32"
        },
        {
          "name": "activeId",
          "type": "i32"
        },
        {
          "name": "maxActiveBinSlippage",
          "type": "u16"
        },
        {
          "name": "favorXInActiveId",
          "type": "bool"
        },
        {
          "name": "strategy",
          "type": {
            "defined": {
              "name": "strategyType"
            }
          }
        },
        {
          "name": "remainingAccountsInfo",
          "type": {
            "defined": {
              "name": "dlmmDlmmTypesRemainingAccountsInfo"
            }
          }
        }
      ]
    },
    {
      "name": "zapInDlmmPro",
      "discriminator": [
        157,
        12,
        229,
        99,
        111,
        11,
        156,
        103
      ],
      "accounts": [
        {
          "name": "ledger",
          "writable": true
        },
        {
          "name": "pool",
          "writable": true
        },
        {
          "name": "poolAuthority"
        },
        {
          "name": "nftMint",
          "docs": [
            "position nft mint, created by dlmm-pro",
            "Check it is different from owner and rent payer to avoid user passing them wrongly"
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "nftAccount",
          "writable": true
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "tickArrayBitmapExtension",
          "writable": true,
          "optional": true
        },
        {
          "name": "userTokenX",
          "writable": true
        },
        {
          "name": "userTokenY",
          "writable": true
        },
        {
          "name": "reserveX",
          "writable": true
        },
        {
          "name": "reserveY",
          "writable": true
        },
        {
          "name": "tokenXMint"
        },
        {
          "name": "tokenYMint"
        },
        {
          "name": "dlmmProProgram",
          "address": "dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n"
        },
        {
          "name": "owner",
          "docs": [
            "owner of position"
          ],
          "signer": true,
          "relations": [
            "ledger"
          ]
        },
        {
          "name": "rentPayer",
          "writable": true,
          "signer": true
        },
        {
          "name": "tokenXProgram"
        },
        {
          "name": "tokenYProgram"
        },
        {
          "name": "nftTokenProgram"
        },
        {
          "name": "systemProgram"
        },
        {
          "name": "associatedTokenProgram"
        },
        {
          "name": "dlmmProEventAuthority"
        }
      ],
      "args": [
        {
          "name": "parameters",
          "type": {
            "defined": {
              "name": "dlmmProZapInParameters"
            }
          }
        },
        {
          "name": "remainingAccountsInfo",
          "type": {
            "defined": {
              "name": "dlmmProDlmmProTypesRemainingAccountsInfo"
            }
          }
        }
      ]
    },
    {
      "name": "zapOut",
      "discriminator": [
        155,
        108,
        185,
        112,
        104,
        210,
        161,
        64
      ],
      "accounts": [
        {
          "name": "userTokenInAccount",
          "writable": true
        },
        {
          "name": "ammProgram"
        }
      ],
      "args": [
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "zapOutParameters"
            }
          }
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "userLedger",
      "discriminator": [
        185,
        84,
        101,
        128,
        8,
        6,
        160,
        83
      ]
    }
  ],
  "events": [
    {
      "name": "evtDlmmProCrossedLimitOrder",
      "discriminator": [
        223,
        244,
        57,
        53,
        187,
        114,
        167,
        44
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "mathOverflow",
      "msg": "Math operation overflow"
    },
    {
      "code": 6001,
      "name": "invalidOffset",
      "msg": "Invalid offset"
    },
    {
      "code": 6002,
      "name": "invalidZapOutParameters",
      "msg": "Invalid zapout parameters"
    },
    {
      "code": 6003,
      "name": "typeCastFailed",
      "msg": "Type cast error"
    },
    {
      "code": 6004,
      "name": "ammIsNotSupported",
      "msg": "Amm program is not supported"
    },
    {
      "code": 6005,
      "name": "invalidPosition",
      "msg": "Position is not empty"
    },
    {
      "code": 6006,
      "name": "exceededSlippage",
      "msg": "Exceeded slippage tolerance"
    },
    {
      "code": 6007,
      "name": "invalidDlmmZapInParameters",
      "msg": "Invalid dlmm zap in parameters"
    },
    {
      "code": 6008,
      "name": "unsupportedFeeMode",
      "msg": "Unsupported fee mode"
    },
    {
      "code": 6009,
      "name": "invalidDlmmProZapInParameters",
      "msg": "Invalid dlmm-pro zap in parameters"
    },
    {
      "code": 6010,
      "name": "zeroLiquidity",
      "msg": "Zap in amounts are too small to add any liquidity"
    },
    {
      "code": 6011,
      "name": "missingDlmmProTickArray",
      "msg": "Missing dlmm-pro tick array account"
    },
    {
      "code": 6012,
      "name": "invalidDlmmProCrossedLimitOrderParameters",
      "msg": "Invalid dlmm-pro crossed limit order parameters"
    },
    {
      "code": 6013,
      "name": "tickIdNotReached",
      "msg": "The swap stopped short of tick_id, so the order cannot be placed"
    },
    {
      "code": 6014,
      "name": "orderAmountIsZero",
      "msg": "Nothing is filled and the order amount after transfer fee is zero"
    },
    {
      "code": 6015,
      "name": "insufficientLiquidity",
      "msg": "The liquidity added is below min_liquidity"
    }
  ],
  "types": [
    {
      "name": "baseFeeConfig",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "baseFeeMode",
            "type": "u8"
          },
          {
            "name": "data",
            "type": {
              "array": [
                "u8",
                31
              ]
            }
          }
        ]
      }
    },
    {
      "name": "baseFeeInfo",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "data",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "baseFeeStruct",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "baseFeeInfo",
            "type": {
              "defined": {
                "name": "baseFeeInfo"
              }
            }
          },
          {
            "name": "padding1",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "crossedLimitOrderStatus",
      "docs": [
        "How a crossed limit order ended"
      ],
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "filled"
          },
          {
            "name": "orderPlaced"
          },
          {
            "name": "tickIdNotReached"
          },
          {
            "name": "orderAmountZero"
          }
        ]
      }
    },
    {
      "name": "dlmmProCrossedLimitOrderParameters",
      "docs": [
        "A crossed limit order, as on a CEX: an order whose price is already crossed by the other side",
        "of the book first fills against it, and only the rest rests as an order. The swap fills up to",
        "the price of `tick_id`, and what is left of `amount` is placed as an order at `tick_id`"
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "isAskSide",
            "docs": [
              "Ask sells x at `tick_id` or higher, bid buys x with y at `tick_id` or lower"
            ],
            "type": "bool"
          },
          {
            "name": "amount",
            "docs": [
              "Input amount (x for ask, y for bid), including token-2022 transfer fee"
            ],
            "type": "u64"
          },
          {
            "name": "tickId",
            "docs": [
              "Tick of the order and price limit of the swap, must be aligned to the pool tick spacing.",
              "The swap never moves the price past `tick_id`, so it takes no minimum output. The fees come",
              "on top of that price and are bounded by `fee_limit` only"
            ],
            "type": "i32"
          },
          {
            "name": "feeLimit",
            "docs": [
              "Fee bounds of the swap (`None` means no bound), only checked when some input is filled, so",
              "not when the swap is skipped or fills nothing"
            ],
            "type": {
              "defined": {
                "name": "feeLimit"
              }
            }
          },
          {
            "name": "allowPartialFill",
            "docs": [
              "What happens when the swap stops short of `tick_id` (a tick array with liquidity before it",
              "is not passed), where no order can be placed. `true` keeps the fill and leaves what is left",
              "of `amount` with the owner (`CrossedLimitOrderStatus::TickIdNotReached`), so a long fill",
              "can be split over several transactions. `false` fails with `TickIdNotReached` instead,",
              "reverting the fill. A swap that fills nothing fails with `TickIdNotReached` either way, as",
              "there is no fill to keep"
            ],
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "dlmmProLeftoverParameters",
      "docs": [
        "Single sided ranges that take the leftover after the balanced deposit. Only the side that is",
        "not used up has a leftover, so only its range is opened, as the position range right after",
        "`ranges`, and none when its liquidity rounds to 0. Which side it is only shows at execution,",
        "so the client passes the tick arrays of both ranges, in any order with extra accounts, and zap",
        "picks the ones dlmm-pro needs"
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "rangeX",
            "docs": [
              "Takes the x leftover, above the price: `[inner_tick_id, outer_tick_id)`. With absolute",
              "ticks, `inner_tick_id` must be above `current_tick_id + max_tick_slippage`, so it only",
              "takes x at any pool tick the slippage check lets through"
            ],
            "type": {
              "defined": {
                "name": "dlmmProLeftoverRange"
              }
            }
          },
          {
            "name": "rangeY",
            "docs": [
              "Takes the y leftover, below the price: `[outer_tick_id, inner_tick_id)`. With absolute",
              "ticks, `inner_tick_id` must be at or below `current_tick_id - max_tick_slippage`, so it",
              "only takes y at any pool tick the slippage check lets through"
            ],
            "type": {
              "defined": {
                "name": "dlmmProLeftoverRange"
              }
            }
          },
          {
            "name": "isInnerTickRelative",
            "docs": [
              "When true, `inner_tick_id` of the ranges is a distance in tick spacing (>= 0) away from",
              "the price, from the closest tick a single sided range can start at for the pool tick at",
              "execution:",
              "- x: `align(pool tick) + tick_spacing + inner_tick_id * tick_spacing`, the first aligned",
              "tick above the pool tick",
              "- y: `align(pool tick) - inner_tick_id * tick_spacing`, the last aligned tick at or below",
              "the pool tick",
              "",
              "where `align` rounds down to the tick spacing. With 0, the ranges start right next to the",
              "price wherever it moved within the slippage. `outer_tick_id` stays absolute, so the client",
              "covers every tick array the ranges can resolve to"
            ],
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "dlmmProLeftoverRange",
      "docs": [
        "A single sided leftover range, by its bound next to the price (`inner_tick_id`) and its bound",
        "away from it (`outer_tick_id`)"
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "innerTickId",
            "docs": [
              "Absolute tick id, or a distance in tick spacing away from the price, see",
              "`is_inner_tick_relative`"
            ],
            "type": "i32"
          },
          {
            "name": "outerTickId",
            "docs": [
              "Absolute tick id"
            ],
            "type": "i32"
          }
        ]
      }
    },
    {
      "name": "dlmmProPositionRangeParameters",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "tickLowerId",
            "type": "i32"
          },
          {
            "name": "tickUpperId",
            "type": "i32"
          },
          {
            "name": "weight",
            "docs": [
              "Relative liquidity of the range, the range gets `multiplier * weight` liquidity"
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "dlmmProZapInParameters",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "ranges",
            "docs": [
              "Horizontal slices of the position liquidity shape, opened as the position tick ranges"
            ],
            "type": {
              "vec": {
                "defined": {
                  "name": "dlmmProPositionRangeParameters"
                }
              }
            }
          },
          {
            "name": "currentTickId",
            "docs": [
              "Pool `tick_current_id` the client built `ranges` against"
            ],
            "type": "i32"
          },
          {
            "name": "maxTickSlippage",
            "docs": [
              "Max allowed distance between `current_tick_id` and the pool tick at execution"
            ],
            "type": "u16"
          },
          {
            "name": "minMultiplier",
            "docs": [
              "Min multiplier at execution, range i gets `multiplier * weight_i` liquidity. The tick",
              "slippage alone can't bound it: when a range bound sits close to the price, a move within",
              "a single tick can change the binding side's amount per liquidity many times over. `None`",
              "skips the check"
            ],
            "type": {
              "option": "u128"
            }
          },
          {
            "name": "leftover",
            "docs": [
              "Optional single sided ranges that take what is left over after the balanced deposit.",
              "Without them the leftover stays in the ledger"
            ],
            "type": {
              "option": {
                "defined": {
                  "name": "dlmmProLeftoverParameters"
                }
              }
            }
          }
        ]
      }
    },
    {
      "name": "dynamicFeeConfig",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "maxVolatilityAccumulator",
            "type": "u32"
          },
          {
            "name": "variableFeeControl",
            "type": "u32"
          },
          {
            "name": "filterPeriod",
            "type": "u16"
          },
          {
            "name": "decayPeriod",
            "type": "u16"
          },
          {
            "name": "reductionFactor",
            "type": "u16"
          },
          {
            "name": "minDeltaTickForSignificantSwap",
            "type": "u16"
          },
          {
            "name": "initialized",
            "type": "u8"
          },
          {
            "name": "padding0",
            "type": {
              "array": [
                "u8",
                15
              ]
            }
          }
        ]
      }
    },
    {
      "name": "dynamicFeeStruct",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "initialized",
            "type": "u8"
          },
          {
            "name": "padding",
            "type": {
              "array": [
                "u8",
                7
              ]
            }
          },
          {
            "name": "maxVolatilityAccumulator",
            "type": "u32"
          },
          {
            "name": "variableFeeControl",
            "type": "u32"
          },
          {
            "name": "binStep",
            "type": "u16"
          },
          {
            "name": "filterPeriod",
            "type": "u16"
          },
          {
            "name": "decayPeriod",
            "type": "u16"
          },
          {
            "name": "reductionFactor",
            "type": "u16"
          },
          {
            "name": "lastUpdateTimestamp",
            "type": "u64"
          },
          {
            "name": "binStepU128",
            "type": "u128"
          },
          {
            "name": "sqrtPriceReference",
            "type": "u128"
          },
          {
            "name": "volatilityAccumulator",
            "type": "u128"
          },
          {
            "name": "volatilityReference",
            "type": "u128"
          }
        ]
      }
    },
    {
      "name": "evtDlmmProCrossedLimitOrder",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "status",
            "type": {
              "defined": {
                "name": "crossedLimitOrderStatus"
              }
            }
          },
          {
            "name": "limitOrder",
            "docs": [
              "Some only when `status` is `OrderPlaced`"
            ],
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "isAskSide",
            "type": "bool"
          },
          {
            "name": "tickId",
            "type": "i32"
          },
          {
            "name": "amount",
            "docs": [
              "Input amount, including token-2022 transfer fee"
            ],
            "type": "u64"
          },
          {
            "name": "filledAmount",
            "docs": [
              "Input taken by the swap, including token-2022 transfer fee"
            ],
            "type": "u64"
          },
          {
            "name": "outputAmount",
            "docs": [
              "Output the owner received from the swap, after token-2022 transfer fee"
            ],
            "type": "u64"
          },
          {
            "name": "orderAmount",
            "docs": [
              "Amount the order holds, after token-2022 transfer fee. 0 when no order was placed.",
              "`filled_amount + order_amount` is below `amount` when no order was placed for what the",
              "swap left (`TickIdNotReached`, `OrderAmountZero`), or with a transfer fee on the order",
              "deposit: the fee, plus rounding dust that stays with the owner"
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "feeConfig",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "baseFee",
            "type": {
              "defined": {
                "name": "baseFeeConfig"
              }
            }
          },
          {
            "name": "dynamicFee",
            "type": {
              "defined": {
                "name": "dynamicFeeConfig"
              }
            }
          }
        ]
      }
    },
    {
      "name": "feeLimit",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "maxTransferFeeInputMintBps",
            "type": {
              "option": "u16"
            }
          },
          {
            "name": "maxTransferFeeOutputMintBps",
            "type": {
              "option": "u16"
            }
          },
          {
            "name": "maxTradingFeeNumerator",
            "type": {
              "option": "u64"
            }
          }
        ]
      }
    },
    {
      "name": "lbPair",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "parameters",
            "type": {
              "defined": {
                "name": "staticParameters"
              }
            }
          },
          {
            "name": "vParameters",
            "type": {
              "defined": {
                "name": "variableParameters"
              }
            }
          },
          {
            "name": "bumpSeed",
            "type": {
              "array": [
                "u8",
                1
              ]
            }
          },
          {
            "name": "binStepSeed",
            "type": {
              "array": [
                "u8",
                2
              ]
            }
          },
          {
            "name": "pairType",
            "type": "u8"
          },
          {
            "name": "activeId",
            "type": "i32"
          },
          {
            "name": "binStep",
            "type": "u16"
          },
          {
            "name": "status",
            "type": "u8"
          },
          {
            "name": "requireBaseFactorSeed",
            "type": "u8"
          },
          {
            "name": "baseFactorSeed",
            "type": {
              "array": [
                "u8",
                2
              ]
            }
          },
          {
            "name": "activationType",
            "type": "u8"
          },
          {
            "name": "creatorPoolOnOffControl",
            "type": "u8"
          },
          {
            "name": "tokenXMint",
            "type": "pubkey"
          },
          {
            "name": "tokenYMint",
            "type": "pubkey"
          },
          {
            "name": "reserveX",
            "type": "pubkey"
          },
          {
            "name": "reserveY",
            "type": "pubkey"
          },
          {
            "name": "protocolFee",
            "type": {
              "defined": {
                "name": "protocolFee"
              }
            }
          },
          {
            "name": "padding1",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "rewardInfos",
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "dlmmDlmmTypesRewardInfo"
                  }
                },
                2
              ]
            }
          },
          {
            "name": "oracle",
            "type": "pubkey"
          },
          {
            "name": "binArrayBitmap",
            "type": {
              "array": [
                "u64",
                16
              ]
            }
          },
          {
            "name": "lastUpdatedAt",
            "type": "i64"
          },
          {
            "name": "padding2",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "preActivationSwapAddress",
            "type": "pubkey"
          },
          {
            "name": "baseKey",
            "type": "pubkey"
          },
          {
            "name": "activationPoint",
            "type": "u64"
          },
          {
            "name": "preActivationDuration",
            "type": "u64"
          },
          {
            "name": "padding3",
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "padding4",
            "type": "u64"
          },
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "tokenMintXProgramFlag",
            "type": "u8"
          },
          {
            "name": "tokenMintYProgramFlag",
            "type": "u8"
          },
          {
            "name": "version",
            "type": "u8"
          },
          {
            "name": "reserved",
            "type": {
              "array": [
                "u8",
                21
              ]
            }
          }
        ]
      }
    },
    {
      "name": "poolFeesStruct",
      "docs": [
        "Information regarding fee charges",
        "trading_fee = amount * trade_fee_numerator / denominator",
        "protocol_fee = trading_fee * protocol_fee_percentage / 100",
        "referral_fee = protocol_fee * referral_percentage / 100"
      ],
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "baseFee",
            "docs": [
              "Trade fees are extra token amounts that are held inside the token",
              "accounts during a trade, making the value of liquidity tokens rise.",
              "Trade fee numerator"
            ],
            "type": {
              "defined": {
                "name": "baseFeeStruct"
              }
            }
          },
          {
            "name": "protocolFeePercent",
            "docs": [
              "Protocol trading fees are extra token amounts that are held inside the token",
              "accounts during a trade, with the equivalent in pool tokens minted to",
              "the protocol of the program.",
              "Protocol trade fee numerator"
            ],
            "type": "u8"
          },
          {
            "name": "padding0",
            "docs": [
              "padding for future use"
            ],
            "type": "u8"
          },
          {
            "name": "referralFeePercent",
            "docs": [
              "referral fee"
            ],
            "type": "u8"
          },
          {
            "name": "padding1",
            "docs": [
              "padding"
            ],
            "type": {
              "array": [
                "u8",
                3
              ]
            }
          },
          {
            "name": "compoundingFeeBps",
            "docs": [
              "compounding fee bps, only non-zero in CollectFeeMode::Compounding"
            ],
            "type": "u16"
          },
          {
            "name": "dynamicFee",
            "docs": [
              "dynamic fee"
            ],
            "type": {
              "defined": {
                "name": "dynamicFeeStruct"
              }
            }
          },
          {
            "name": "initSqrtPrice",
            "type": "u128"
          }
        ]
      }
    },
    {
      "name": "poolMetrics",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "totalLpAFee",
            "type": "u128"
          },
          {
            "name": "totalLpBFee",
            "type": "u128"
          },
          {
            "name": "totalProtocolAFee",
            "type": "u64"
          },
          {
            "name": "totalProtocolBFee",
            "type": "u64"
          },
          {
            "name": "padding0",
            "type": {
              "array": [
                "u64",
                2
              ]
            }
          },
          {
            "name": "totalPosition",
            "type": "u64"
          },
          {
            "name": "padding",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "poolPartner",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "partner",
            "type": "pubkey"
          },
          {
            "name": "pendingFeeX",
            "type": "u64"
          },
          {
            "name": "pendingFeeY",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "protocolFee",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "amountX",
            "type": "u64"
          },
          {
            "name": "amountY",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "staticParameters",
      "docs": [
        "Parameter that set by the protocol"
      ],
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "baseFactor",
            "type": "u16"
          },
          {
            "name": "filterPeriod",
            "type": "u16"
          },
          {
            "name": "decayPeriod",
            "type": "u16"
          },
          {
            "name": "reductionFactor",
            "type": "u16"
          },
          {
            "name": "variableFeeControl",
            "type": "u32"
          },
          {
            "name": "maxVolatilityAccumulator",
            "type": "u32"
          },
          {
            "name": "minBinId",
            "type": "i32"
          },
          {
            "name": "maxBinId",
            "type": "i32"
          },
          {
            "name": "protocolShare",
            "type": "u16"
          },
          {
            "name": "baseFeePowerFactor",
            "type": "u8"
          },
          {
            "name": "functionType",
            "type": "u8"
          },
          {
            "name": "collectFeeMode",
            "type": "u8"
          },
          {
            "name": "padding",
            "type": {
              "array": [
                "u8",
                3
              ]
            }
          }
        ]
      }
    },
    {
      "name": "strategyType",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "spot"
          },
          {
            "name": "curve"
          },
          {
            "name": "bidAsk"
          }
        ]
      }
    },
    {
      "name": "userLedger",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "amountA",
            "type": "u64"
          },
          {
            "name": "amountB",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "variableFee",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "sqrtPriceReference",
            "type": "u128"
          },
          {
            "name": "lastSignificantSwapTimestamp",
            "type": "u64"
          },
          {
            "name": "lastReferenceTimestamp",
            "type": "u64"
          },
          {
            "name": "volatilityAccumulator",
            "type": "u32"
          },
          {
            "name": "volatilityReference",
            "type": "u32"
          },
          {
            "name": "padding0",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "variableParameters",
      "docs": [
        "Parameters that changes based on dynamic of the market"
      ],
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "volatilityAccumulator",
            "type": "u32"
          },
          {
            "name": "volatilityReference",
            "type": "u32"
          },
          {
            "name": "indexReference",
            "type": "i32"
          },
          {
            "name": "padding",
            "type": {
              "array": [
                "u8",
                4
              ]
            }
          },
          {
            "name": "lastUpdateTimestamp",
            "type": "i64"
          },
          {
            "name": "padding1",
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          }
        ]
      }
    },
    {
      "name": "zapOutParameters",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "percentage",
            "type": "u8"
          },
          {
            "name": "offsetAmountIn",
            "type": "u16"
          },
          {
            "name": "preUserTokenBalance",
            "type": "u64"
          },
          {
            "name": "maxSwapAmount",
            "type": "u64"
          },
          {
            "name": "payloadData",
            "type": "bytes"
          }
        ]
      }
    },
    {
      "name": "cpAmmStatePoolPool",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "poolFees",
            "docs": [
              "Pool fee"
            ],
            "type": {
              "defined": {
                "name": "poolFeesStruct"
              }
            }
          },
          {
            "name": "tokenAMint",
            "docs": [
              "token a mint"
            ],
            "type": "pubkey"
          },
          {
            "name": "tokenBMint",
            "docs": [
              "token b mint"
            ],
            "type": "pubkey"
          },
          {
            "name": "tokenAVault",
            "docs": [
              "token a vault"
            ],
            "type": "pubkey"
          },
          {
            "name": "tokenBVault",
            "docs": [
              "token b vault"
            ],
            "type": "pubkey"
          },
          {
            "name": "whitelistedVault",
            "docs": [
              "Whitelisted vault to be able to buy pool before activation_point"
            ],
            "type": "pubkey"
          },
          {
            "name": "padding0",
            "docs": [
              "padding, previously partner pubkey, be careful when using this field"
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "liquidity",
            "docs": [
              "liquidity share"
            ],
            "type": "u128"
          },
          {
            "name": "padding1",
            "docs": [
              "padding, previous reserve amount, be careful to use that field"
            ],
            "type": "u128"
          },
          {
            "name": "protocolAFee",
            "docs": [
              "protocol a fee"
            ],
            "type": "u64"
          },
          {
            "name": "protocolBFee",
            "docs": [
              "protocol b fee"
            ],
            "type": "u64"
          },
          {
            "name": "deadLiquidityFeeCheckpoint",
            "docs": [
              "Cumulative dead-liquidity fee (Compounding Pool only)"
            ],
            "type": "u64"
          },
          {
            "name": "padding2",
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "sqrtMinPrice",
            "docs": [
              "min price"
            ],
            "type": "u128"
          },
          {
            "name": "sqrtMaxPrice",
            "docs": [
              "max price"
            ],
            "type": "u128"
          },
          {
            "name": "sqrtPrice",
            "docs": [
              "current price"
            ],
            "type": "u128"
          },
          {
            "name": "activationPoint",
            "docs": [
              "Activation point, can be slot or timestamp"
            ],
            "type": "u64"
          },
          {
            "name": "activationType",
            "docs": [
              "Activation type, 0 means by slot, 1 means by timestamp"
            ],
            "type": "u8"
          },
          {
            "name": "poolStatus",
            "docs": [
              "pool status, 0: enable, 1 disable"
            ],
            "type": "u8"
          },
          {
            "name": "tokenAFlag",
            "docs": [
              "token a flag"
            ],
            "type": "u8"
          },
          {
            "name": "tokenBFlag",
            "docs": [
              "token b flag"
            ],
            "type": "u8"
          },
          {
            "name": "collectFeeMode",
            "docs": [
              "0 is collect fee in both token, 1 only collect fee only in token b"
            ],
            "type": "u8"
          },
          {
            "name": "poolType",
            "docs": [
              "pool type"
            ],
            "type": "u8"
          },
          {
            "name": "feeVersion",
            "docs": [
              "pool fee version, 0: max_fee is still capped at 50%, 1: max_fee is capped at 99%"
            ],
            "type": "u8"
          },
          {
            "name": "padding3",
            "docs": [
              "padding"
            ],
            "type": "u8"
          },
          {
            "name": "feeAPerLiquidity",
            "docs": [
              "cumulative"
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "feeBPerLiquidity",
            "docs": [
              "cumulative"
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "permanentLockLiquidity",
            "type": "u128"
          },
          {
            "name": "metrics",
            "docs": [
              "metrics"
            ],
            "type": {
              "defined": {
                "name": "poolMetrics"
              }
            }
          },
          {
            "name": "creator",
            "docs": [
              "pool creator"
            ],
            "type": "pubkey"
          },
          {
            "name": "tokenAAmount",
            "docs": [
              "token a amount"
            ],
            "type": "u64"
          },
          {
            "name": "tokenBAmount",
            "docs": [
              "token b amount"
            ],
            "type": "u64"
          },
          {
            "name": "layoutVersion",
            "docs": [
              "layout version: version 0: haven't track token_a_amount and token_b_amount, version 1: track token_a_amount and token_b_amount"
            ],
            "type": "u8"
          },
          {
            "name": "padding4",
            "docs": [
              "Padding for further use"
            ],
            "type": {
              "array": [
                "u8",
                7
              ]
            }
          },
          {
            "name": "padding5",
            "docs": [
              "Padding for further use"
            ],
            "type": {
              "array": [
                "u64",
                3
              ]
            }
          },
          {
            "name": "rewardInfos",
            "docs": [
              "Farming reward information"
            ],
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "cpAmmStatePoolRewardInfo"
                  }
                },
                2
              ]
            }
          }
        ]
      }
    },
    {
      "name": "cpAmmStatePoolRewardInfo",
      "docs": [
        "Stores the state relevant for tracking liquidity mining rewards"
      ],
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "initialized",
            "docs": [
              "Indicates if the reward has been initialized"
            ],
            "type": "u8"
          },
          {
            "name": "rewardTokenFlag",
            "docs": [
              "reward token flag"
            ],
            "type": "u8"
          },
          {
            "name": "padding0",
            "docs": [
              "padding"
            ],
            "type": {
              "array": [
                "u8",
                6
              ]
            }
          },
          {
            "name": "deadLiquidityRewardCheckpoint",
            "docs": [
              "Cumulative dead-liquidity reward (Compounding Pool only)"
            ],
            "type": "u64"
          },
          {
            "name": "mint",
            "docs": [
              "Reward token mint."
            ],
            "type": "pubkey"
          },
          {
            "name": "vault",
            "docs": [
              "Reward vault token account."
            ],
            "type": "pubkey"
          },
          {
            "name": "funder",
            "docs": [
              "Authority account that allows to fund rewards"
            ],
            "type": "pubkey"
          },
          {
            "name": "rewardDuration",
            "docs": [
              "reward duration"
            ],
            "type": "u64"
          },
          {
            "name": "rewardDurationEnd",
            "docs": [
              "reward duration end"
            ],
            "type": "u64"
          },
          {
            "name": "rewardRate",
            "docs": [
              "reward rate"
            ],
            "type": "u128"
          },
          {
            "name": "rewardPerTokenStored",
            "docs": [
              "Reward per token stored"
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "lastUpdateTime",
            "docs": [
              "The last time reward states were updated."
            ],
            "type": "u64"
          },
          {
            "name": "cumulativeSecondsWithEmptyLiquidityReward",
            "docs": [
              "Accumulated seconds when the farm distributed rewards but the bin was empty.",
              "These rewards will be carried over to the next reward time window."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "dlmmDlmmTypesAccountsType",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "transferHookX"
          },
          {
            "name": "transferHookY"
          },
          {
            "name": "transferHookReward"
          },
          {
            "name": "transferHookMultiReward",
            "fields": [
              "u8"
            ]
          },
          {
            "name": "transferHookReferral"
          }
        ]
      }
    },
    {
      "name": "dlmmDlmmTypesRemainingAccountsInfo",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "slices",
            "type": {
              "vec": {
                "defined": {
                  "name": "dlmmDlmmTypesRemainingAccountsSlice"
                }
              }
            }
          }
        ]
      }
    },
    {
      "name": "dlmmDlmmTypesRemainingAccountsSlice",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "accountsType",
            "type": {
              "defined": {
                "name": "dlmmDlmmTypesAccountsType"
              }
            }
          },
          {
            "name": "length",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "dlmmDlmmTypesRewardInfo",
      "docs": [
        "Stores the state relevant for tracking liquidity mining rewards"
      ],
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "funder",
            "type": "pubkey"
          },
          {
            "name": "rewardDuration",
            "type": "u64"
          },
          {
            "name": "rewardDurationEnd",
            "type": "u64"
          },
          {
            "name": "rewardRate",
            "type": "u128"
          },
          {
            "name": "lastUpdateTime",
            "type": "u64"
          },
          {
            "name": "cumulativeSecondsWithEmptyLiquidityReward",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "dlmmProDlmmProAccountsPool",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "tokenXMint",
            "type": "pubkey"
          },
          {
            "name": "tokenYMint",
            "type": "pubkey"
          },
          {
            "name": "reserveX",
            "type": "pubkey"
          },
          {
            "name": "reserveY",
            "type": "pubkey"
          },
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "feeConfig",
            "type": {
              "defined": {
                "name": "feeConfig"
              }
            }
          },
          {
            "name": "variableFee",
            "type": {
              "defined": {
                "name": "variableFee"
              }
            }
          },
          {
            "name": "poolPartner",
            "type": {
              "defined": {
                "name": "poolPartner"
              }
            }
          },
          {
            "name": "liquidity",
            "type": "u128"
          },
          {
            "name": "initSqrtPrice",
            "type": "u128"
          },
          {
            "name": "sqrtPrice",
            "type": "u128"
          },
          {
            "name": "feeGrowthGlobalX",
            "type": "u128"
          },
          {
            "name": "feeGrowthGlobalY",
            "type": "u128"
          },
          {
            "name": "tickArrayBitmap",
            "type": {
              "array": [
                "u64",
                16
              ]
            }
          },
          {
            "name": "activationPoint",
            "type": "u64"
          },
          {
            "name": "protocolFeeX",
            "type": "u64"
          },
          {
            "name": "protocolFeeY",
            "type": "u64"
          },
          {
            "name": "tickCurrentId",
            "type": "i32"
          },
          {
            "name": "tickSpacing",
            "type": "u16"
          },
          {
            "name": "poolStatus",
            "type": "u16"
          },
          {
            "name": "partnerFeeBps",
            "type": "u16"
          },
          {
            "name": "poolType",
            "type": "u8"
          },
          {
            "name": "tokenXFlag",
            "type": "u8"
          },
          {
            "name": "tokenYFlag",
            "type": "u8"
          },
          {
            "name": "activationType",
            "type": "u8"
          },
          {
            "name": "collectFeeMode",
            "type": "u8"
          },
          {
            "name": "extensions",
            "type": "u8"
          },
          {
            "name": "isBitmapExtensionInitialized",
            "type": "u8"
          },
          {
            "name": "padding0",
            "type": {
              "array": [
                "u8",
                7
              ]
            }
          },
          {
            "name": "padding1",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "padding2",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "dlmmProDlmmProTypesAccountsType",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "transferHookX"
          },
          {
            "name": "transferHookY"
          },
          {
            "name": "transferHookReferral"
          },
          {
            "name": "transferHookReward"
          }
        ]
      }
    },
    {
      "name": "dlmmProDlmmProTypesRemainingAccountsInfo",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "slices",
            "type": {
              "vec": {
                "defined": {
                  "name": "dlmmProDlmmProTypesRemainingAccountsSlice"
                }
              }
            }
          }
        ]
      }
    },
    {
      "name": "dlmmProDlmmProTypesRemainingAccountsSlice",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "accountsType",
            "type": {
              "defined": {
                "name": "dlmmProDlmmProTypesAccountsType"
              }
            }
          },
          {
            "name": "length",
            "type": "u8"
          }
        ]
      }
    }
  ],
  "constants": [
    {
      "name": "maxBasisPoint",
      "type": "u16",
      "value": "10000"
    },
    {
      "name": "userLedgerPrefix",
      "type": "bytes",
      "value": "[117, 115, 101, 114, 95, 108, 101, 100, 103, 101, 114]"
    }
  ]
};
