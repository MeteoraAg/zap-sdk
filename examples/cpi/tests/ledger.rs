mod common;

use common::*;
use solana_signer::Signer;

#[test]
fn holds_the_amounts_of_a_zap_in_and_returns_its_rent() {
    let mut market = Market::new();
    let owner = market.funded_wallet(100 * TOKENS);
    let receiver = market.funded_wallet(0);
    let ledger = ledger_address(&owner.pubkey());

    market
        .send(&[initialize_ledger_account(&owner.pubkey())], &[&owner])
        .unwrap();
    let account = market.ledger(&owner.pubkey());
    assert_eq!(account.owner, owner.pubkey());
    assert_eq!([account.amount_a, account.amount_b], [0, 0]);

    let set = [
        set_ledger_balance(&owner.pubkey(), 5 * TOKENS, true),
        set_ledger_balance(&owner.pubkey(), 7 * TOKENS, false),
    ];
    market.send(&set, &[&owner]).unwrap();
    let account = market.ledger(&owner.pubkey());
    assert_eq!(
        [account.amount_a, account.amount_b],
        [5 * TOKENS, 7 * TOKENS]
    );

    let token_x = market.token_x;
    let balance_before = market.balance(&token_x, &owner.pubkey());
    market.mint_to(&token_x, &owner.pubkey(), 30 * TOKENS);
    let update = |max_transfer_amount| {
        instruction(
            cpi_example::ID,
            cpi_example::accounts::UpdateLedgerBalanceAfterSwap {
                ledger,
                token_account: token_x.account(&owner.pubkey()),
                owner: owner.pubkey(),
                zap_program: cpi_example::zap::ID,
            },
            cpi_example::instruction::UpdateLedgerBalanceAfterSwap {
                pre_source_token_balance: balance_before,
                max_transfer_amount,
                is_token_a: true,
            },
        )
    };
    // The gain replaces the amount in the ledger.
    market.send(&[update(100 * TOKENS)], &[&owner]).unwrap();
    assert_eq!(market.ledger(&owner.pubkey()).amount_a, 30 * TOKENS);

    market.send(&[update(20 * TOKENS)], &[&owner]).unwrap();
    let account = market.ledger(&owner.pubkey());
    assert_eq!(
        [account.amount_a, account.amount_b],
        [20 * TOKENS, 7 * TOKENS]
    );

    let rent = market.lamports(&ledger);
    let receiver_before = market.lamports(&receiver.pubkey());
    let close = close_ledger_account(&owner.pubkey(), &receiver.pubkey());
    market.send(&[close], &[&owner, &receiver]).unwrap();
    assert_eq!(market.lamports(&ledger), 0);
    assert_eq!(market.lamports(&receiver.pubkey()), receiver_before + rent);
}
