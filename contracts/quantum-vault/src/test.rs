#![cfg(test)]

extern crate std;

use super::*;
use fips204::ml_dsa_44;
use fips204::traits::{SerDes, Signer};
use soroban_sdk::testutils::{Address as _, Ledger, MuxedAddress as _};
use soroban_sdk::{token, Address, BytesN, Env, MuxedAddress, String};

fn setup_pq_keys(env: &Env) -> (ml_dsa_44::PrivateKey, BytesN<1312>) {
    let (pk, sk) = ml_dsa_44::try_keygen().expect("ml-dsa-44 keygen failed");
    let pk_bytes = pk.into_bytes();
    (sk, BytesN::from_array(env, &pk_bytes))
}

fn sign_pq(env: &Env, sk: &ml_dsa_44::PrivateKey, msg: &[u8]) -> BytesN<2420> {
    let sig = sk
        .try_sign(msg, PQ_CONTEXT)
        .expect("ml-dsa-44 signing failed");
    BytesN::from_array(env, &sig)
}

fn make_action_msg(prefix: &[u8], vault_id: u64, target_id: u64, nonce: u64) -> std::vec::Vec<u8> {
    let mut out = std::vec::Vec::new();
    out.extend_from_slice(prefix);
    out.extend_from_slice(&vault_id.to_be_bytes());
    out.extend_from_slice(&target_id.to_be_bytes());
    out.extend_from_slice(&nonce.to_be_bytes());
    out
}

fn make_rotate_msg(vault_id: u64, nonce: u64, new_owner: &Address) -> std::vec::Vec<u8> {
    let s = new_owner.to_string();
    let mut buf = [0u8; 56];
    s.copy_into_slice(&mut buf);
    let mut out = std::vec::Vec::new();
    out.extend_from_slice(b"ROTATE:");
    out.extend_from_slice(&vault_id.to_be_bytes());
    out.extend_from_slice(&nonce.to_be_bytes());
    out.extend_from_slice(&buf);
    out
}

fn setup_env() -> (
    Env,
    Address,
    QuantumVaultContractClient<'static>,
    Address,
    token::Client<'static>,
    token::StellarAssetClient<'static>,
    Address,
    Address,
) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.timestamp = 1_797_260_000;
    });

    let contract_id = env.register(QuantumVaultContract, ());
    let client = QuantumVaultContractClient::new(&env, &contract_id);

    let token_admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(token_admin.clone());
    let token_id = sac.address();
    let token_client = token::Client::new(&env, &token_id);
    let token_sac = token::StellarAssetClient::new(&env, &token_id);

    let owner = Address::generate(&env);
    let recipient = Address::generate(&env);

    token_sac.mint(&owner, &10_000_000_000); // 1,000 XLM (7 decimals)

    (
        env,
        contract_id,
        client,
        token_id,
        token_client,
        token_sac,
        owner,
        recipient,
    )
}

#[test]
fn test_muxed_deposit_instant_spend_and_timelock_execution() {
    let (env, contract_id, client, token_id, token_client, _sac, owner, recipient) = setup_env();
    let (_sk, pk) = setup_pq_keys(&env);

    let vault_id = client.create_vault(&owner, &token_id, &pk, &60);
    assert_eq!(vault_id, 1);

    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Cloud Infra"), &500);
    assert_eq!(env_id, 1);

    // Deposit via CAP-84 MuxedAddress wrapping the vault contract address + envelope_id
    let muxed_dest = MuxedAddress::new(contract_id.clone(), env_id);
    let updated = client.deposit_muxed(&owner, &muxed_dest, &2_000);
    assert_eq!(updated.balance, 2_000);
    assert_eq!(token_client.balance(&contract_id), 2_000);

    // Spend within limit -> instant transfer
    let instant_res = client.spend(&env_id, &recipient, &400);
    assert_eq!(instant_res, SpendResult::Instant(400));
    assert_eq!(token_client.balance(&recipient), 400);
    assert_eq!(client.get_envelope(&env_id).balance, 1_600);

    // Spend above limit -> intercepted into timelocked withdrawal
    let queued_res = client.spend(&env_id, &recipient, &1_000);
    assert_eq!(queued_res, SpendResult::Queued(1));
    assert_eq!(client.get_envelope(&env_id).balance, 600);
    assert_eq!(token_client.balance(&recipient), 400); // still not paid out!

    // Early execution must fail with TimelockNotExpired
    let early = client.try_execute_withdrawal(&1);
    assert_eq!(early, Err(Ok(VaultError::TimelockNotExpired)));

    // Advance ledger time past 60s timelock -> execution succeeds
    env.ledger().with_mut(|li| {
        li.timestamp += 61;
    });
    let executed = client.execute_withdrawal(&1);
    assert_eq!(executed.status, WithdrawalStatus::Executed);
    assert_eq!(token_client.balance(&recipient), 1_400);
}

#[test]
fn test_pq_ml_dsa_44_freeze_cancel_and_owner_rotation() {
    let (env, contract_id, client, token_id, token_client, _sac, owner, attacker) = setup_env();
    let (sk, pk) = setup_pq_keys(&env);

    let vault_id = client.create_vault(&owner, &token_id, &pk, &120);
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Treasury"), &100);

    let muxed_dest = MuxedAddress::new(contract_id.clone(), env_id);
    client.deposit_muxed(&owner, &muxed_dest, &5_000);

    // Simulated hot-key compromise: attacker attempts to drain 4,000 (> 100 limit)
    let res = client.spend(&env_id, &attacker, &4_000);
    assert_eq!(res, SpendResult::Queued(1));
    assert_eq!(client.get_envelope(&env_id).balance, 1_000);

    // Guardian signs FREEZE message with NIST FIPS 204 ML-DSA-44
    let freeze_msg = make_action_msg(b"FREEZE:", vault_id, 1, 0);
    let freeze_sig = sign_pq(&env, &sk, &freeze_msg);

    let cancelled = client.pq_freeze_and_cancel(&vault_id, &1, &freeze_sig);
    assert_eq!(cancelled.status, WithdrawalStatus::CancelledByPq);
    assert_eq!(token_client.balance(&attacker), 0);
    assert_eq!(client.get_envelope(&env_id).balance, 5_000); // refunded!

    let vault = client.get_vault(&vault_id);
    assert!(vault.frozen);
    assert_eq!(vault.pq_nonce, 1);

    // Attacker tries to spend again while frozen -> rejected
    let blocked = client.try_spend(&env_id, &attacker, &50);
    assert_eq!(blocked, Err(Ok(VaultError::VaultFrozen)));

    // Guardian rotates owner to a brand-new safe wallet and unfreezes vault
    let new_owner = Address::generate(&env);
    let rotate_msg = make_rotate_msg(vault_id, 1, &new_owner);
    let rotate_sig = sign_pq(&env, &sk, &rotate_msg);

    let rotated = client.pq_unfreeze_and_rotate(&vault_id, &new_owner, &rotate_sig);
    assert!(!rotated.frozen);
    assert_eq!(rotated.owner, new_owner);
    assert_eq!(rotated.pq_nonce, 2);
}

#[test]
fn test_pq_fast_approve_withdrawal() {
    let (env, contract_id, client, token_id, token_client, _sac, owner, contractor) = setup_env();
    let (sk, pk) = setup_pq_keys(&env);

    let vault_id = client.create_vault(&owner, &token_id, &pk, &3_600);
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Contractors"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &1_000);

    let res = client.spend(&env_id, &contractor, &800);
    assert_eq!(res, SpendResult::Queued(1));

    let approve_msg = make_action_msg(b"APPROVE:", vault_id, 1, 0);
    let approve_sig = sign_pq(&env, &sk, &approve_msg);

    let approved = client.pq_approve_withdrawal(&vault_id, &1, &approve_sig);
    assert_eq!(approved.status, WithdrawalStatus::ApprovedByPq);
    assert_eq!(token_client.balance(&contractor), 800);
}

#[test]
#[should_panic]
fn test_forged_ml_dsa_signature_panics() {
    let (env, contract_id, client, token_id, _tc, _sac, owner, attacker) = setup_env();
    let (sk, pk) = setup_pq_keys(&env);

    let vault_id = client.create_vault(&owner, &token_id, &pk, &60);
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Ops"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &1_000);
    client.spend(&env_id, &attacker, &500);

    let freeze_msg = make_action_msg(b"FREEZE:", vault_id, 1, 0);
    let mut bad_sig_arr = sk.try_sign(&freeze_msg, PQ_CONTEXT).unwrap();
    bad_sig_arr[0] ^= 0xFF; // flip byte to forge signature
    let bad_sig = BytesN::from_array(&env, &bad_sig_arr);

    client.pq_freeze_and_cancel(&vault_id, &1, &bad_sig);
}

#[test]
fn test_deposit_muxed_rejects_wrong_destination_or_missing_id() {
    let (env, contract_id, client, token_id, _tc, _sac, owner, other) = setup_env();
    let (_sk, pk) = setup_pq_keys(&env);

    let vault_id = client.create_vault(&owner, &token_id, &pk, &60);
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Main"), &100);

    // Unmuxed contract address (missing u64 envelope ID)
    let no_id = MuxedAddress::from(contract_id);
    assert_eq!(
        client.try_deposit_muxed(&owner, &no_id, &500),
        Err(Ok(VaultError::MissingMuxedId))
    );

    // Wrong destination address (not this vault contract)
    let wrong_dest = MuxedAddress::new(other, env_id);
    assert_eq!(
        client.try_deposit_muxed(&owner, &wrong_dest, &500),
        Err(Ok(VaultError::InvalidDestination))
    );
}

fn make_limit_msg(vault_id: u64, envelope_id: u64, new_limit: i128, nonce: u64) -> std::vec::Vec<u8> {
    let mut out = std::vec::Vec::new();
    out.extend_from_slice(b"LIMIT:");
    out.extend_from_slice(&vault_id.to_be_bytes());
    out.extend_from_slice(&envelope_id.to_be_bytes());
    out.extend_from_slice(&new_limit.to_be_bytes());
    out.extend_from_slice(&nonce.to_be_bytes());
    out
}

fn make_panic_msg(vault_id: u64, nonce: u64) -> std::vec::Vec<u8> {
    let mut out = std::vec::Vec::new();
    out.extend_from_slice(b"PANIC:");
    out.extend_from_slice(&vault_id.to_be_bytes());
    out.extend_from_slice(&nonce.to_be_bytes());
    out
}

#[test]
fn test_pq_update_limit_enforces_new_policy() {
    let (env, contract_id, client, token_id, _tc, _sac, owner, vendor) = setup_env();
    let (sk, pk) = setup_pq_keys(&env);

    let vault_id = client.create_vault(&owner, &token_id, &pk, &60);
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "API Costs"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &1_000);

    // Raise instant spend limit from 100 -> 350 via ML-DSA-44 signature
    let msg = make_limit_msg(vault_id, env_id, 350, 0);
    let sig = sign_pq(&env, &sk, &msg);
    let updated = client.pq_update_limit(&vault_id, &env_id, &350, &sig);
    assert_eq!(updated.spend_limit, 350);
    assert_eq!(client.get_vault(&vault_id).pq_nonce, 1);

    // 300 now settles immediately instead of queueing!
    assert_eq!(client.spend(&env_id, &vendor, &300), SpendResult::Instant(300));
}

#[test]
fn test_pq_proactive_panic_freeze() {
    let (env, contract_id, client, token_id, _tc, _sac, owner, attacker) = setup_env();
    let (sk, pk) = setup_pq_keys(&env);

    let vault_id = client.create_vault(&owner, &token_id, &pk, &60);
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Hot Ops"), &500);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &1_000);

    // Proactive freeze BEFORE any withdrawal is queued
    let panic_msg = make_panic_msg(vault_id, 0);
    let panic_sig = sign_pq(&env, &sk, &panic_msg);
    let frozen_vault = client.pq_emergency_freeze_vault(&vault_id, &panic_sig);
    assert!(frozen_vault.frozen);
    assert_eq!(frozen_vault.pq_nonce, 1);

    // Even a small instant spend is now completely blocked
    assert_eq!(
        client.try_spend(&env_id, &attacker, &10),
        Err(Ok(VaultError::VaultFrozen))
    );
}

#[test]
fn test_pq_guardian_key_rotation() {
    let (env, _contract_id, client, token_id, _tc, _sac, owner, _other) = setup_env();
    let (sk1, pk1) = setup_pq_keys(&env);
    let (sk2, pk2) = setup_pq_keys(&env);

    let vault_id = client.create_vault(&owner, &token_id, &pk1, &60);

    // Authorize rotating guardian key pk1 -> pk2 using sk1
    let pk2_hash = env.crypto().sha256(&soroban_sdk::Bytes::from_slice(&env, &pk2.to_array()));
    let mut rot_msg = std::vec::Vec::new();
    rot_msg.extend_from_slice(b"GUARDIAN:");
    rot_msg.extend_from_slice(&vault_id.to_be_bytes());
    rot_msg.extend_from_slice(&0u64.to_be_bytes());
    rot_msg.extend_from_slice(&pk2_hash.to_array());

    let rot_sig = sign_pq(&env, &sk1, &rot_msg);
    let updated_vault = client.pq_rotate_guardian(&vault_id, &pk2, &rot_sig);
    assert_eq!(updated_vault.pq_public_key, pk2);
    assert_eq!(updated_vault.pq_nonce, 1);

    // Confirm new guardian sk2 works for panic freeze at nonce 1
    let panic_msg = make_panic_msg(vault_id, 1);
    let panic_sig2 = sign_pq(&env, &sk2, &panic_msg);
    assert!(client.pq_emergency_freeze_vault(&vault_id, &panic_sig2).frozen);
}

#[test]
#[should_panic]
fn test_ml_dsa_replay_attack_panics() {
    let (env, _contract_id, client, token_id, _tc, _sac, owner, _other) = setup_env();
    let (sk, pk) = setup_pq_keys(&env);

    let vault_id = client.create_vault(&owner, &token_id, &pk, &60);
    let panic_msg = make_panic_msg(vault_id, 0);
    let panic_sig = sign_pq(&env, &sk, &panic_msg);

    // First use succeeds (nonce 0 -> 1)
    client.pq_emergency_freeze_vault(&vault_id, &panic_sig);
    // Replaying the exact same valid ML-DSA-44 signature MUST panic!
    client.pq_emergency_freeze_vault(&vault_id, &panic_sig);
}

#[test]
#[should_panic]
fn test_cross_vault_signature_replay_panics() {
    let (env, _contract_id, client, token_id, _tc, _sac, owner, _other) = setup_env();
    let (sk, pk) = setup_pq_keys(&env);

    // Two distinct vaults sharing the same ML-DSA-44 guardian key
    let vault1 = client.create_vault(&owner, &token_id, &pk, &60);
    let vault2 = client.create_vault(&owner, &token_id, &pk, &60);
    assert_eq!(vault1, 1);
    assert_eq!(vault2, 2);

    // Signature bound to vault_id=1 MUST panic if replayed against vault_id=2
    let panic_v1_msg = make_panic_msg(vault1, 0);
    let panic_v1_sig = sign_pq(&env, &sk, &panic_v1_msg);
    client.pq_emergency_freeze_vault(&vault2, &panic_v1_sig);
}

#[test]
#[should_panic]
fn test_wrong_domain_context_signature_panics() {
    let (env, _contract_id, client, token_id, _tc, _sac, owner, _other) = setup_env();
    let (sk, pk) = setup_pq_keys(&env);

    let vault_id = client.create_vault(&owner, &token_id, &pk, &60);
    let panic_msg = make_panic_msg(vault_id, 0);
    // Signed with wrong domain context instead of PQ_CONTEXT ("quantum-vault:v1:testnet")
    let wrong_ctx_sig = sk
        .try_sign(&panic_msg, b"quantum-vault:v1:mainnet")
        .expect("sign failed");
    let sig = BytesN::from_array(&env, &wrong_ctx_sig);

    client.pq_emergency_freeze_vault(&vault_id, &sig);
}

#[test]
fn test_timelock_exact_boundary_and_double_execute_rejected() {
    let (env, contract_id, client, token_id, token_client, _sac, owner, vendor) = setup_env();
    let (_sk, pk) = setup_pq_keys(&env);

    let vault_id = client.create_vault(&owner, &token_id, &pk, &60);
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Vendor"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &1_000);

    let res = client.spend(&env_id, &vendor, &400);
    assert_eq!(res, SpendResult::Queued(1));

    // At unlock_at - 1 (59s elapsed): MUST still reject
    env.ledger().with_mut(|li| {
        li.timestamp += 59;
    });
    assert_eq!(
        client.try_execute_withdrawal(&1),
        Err(Ok(VaultError::TimelockNotExpired))
    );

    // At exact unlock_at (60s elapsed): MUST succeed
    env.ledger().with_mut(|li| {
        li.timestamp += 1;
    });
    let executed = client.execute_withdrawal(&1);
    assert_eq!(executed.status, WithdrawalStatus::Executed);
    assert_eq!(token_client.balance(&vendor), 400);

    // Second execution MUST fail with WithdrawalAlreadyFinalized
    assert_eq!(
        client.try_execute_withdrawal(&1),
        Err(Ok(VaultError::WithdrawalAlreadyFinalized))
    );
}

#[test]
fn test_frozen_vault_blocks_execution_even_after_timelock_expires() {
    let (env, contract_id, client, token_id, token_client, _sac, owner, attacker) = setup_env();
    let (sk, pk) = setup_pq_keys(&env);

    let vault_id = client.create_vault(&owner, &token_id, &pk, &60);
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Treasury"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &1_000);

    client.spend(&env_id, &attacker, &500);

    // Proactive panic freeze before attacker executes
    let panic_sig = sign_pq(&env, &sk, &make_panic_msg(vault_id, 0));
    client.pq_emergency_freeze_vault(&vault_id, &panic_sig);

    // Even after timelock expires, frozen vault MUST block execute_withdrawal
    env.ledger().with_mut(|li| {
        li.timestamp += 120;
    });
    assert_eq!(
        client.try_execute_withdrawal(&1),
        Err(Ok(VaultError::VaultFrozen))
    );
    assert_eq!(token_client.balance(&attacker), 0);
}

#[test]
fn test_withdrawal_vault_mismatch_rejected() {
    let (env, contract_id, client, token_id, _tc, _sac, owner, attacker) = setup_env();
    let (sk, pk) = setup_pq_keys(&env);

    let vault1 = client.create_vault(&owner, &token_id, &pk, &60);
    let vault2 = client.create_vault(&owner, &token_id, &pk, &60);
    let env2 = client.create_envelope(&vault2, &String::from_str(&env, "V2 Ops"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env2), &1_000);

    let res = client.spend(&env2, &attacker, &500);
    assert_eq!(res, SpendResult::Queued(1));

    // Trying to cancel Vault 2's withdrawal via Vault 1 MUST return WithdrawalVaultMismatch
    let freeze_sig = sign_pq(&env, &sk, &make_action_msg(b"FREEZE:", vault1, 1, 0));
    assert_eq!(
        client.try_pq_freeze_and_cancel(&vault1, &1, &freeze_sig),
        Err(Ok(VaultError::WithdrawalVaultMismatch))
    );
}

#[test]
fn test_multi_envelope_isolation_and_input_validation() {
    let (env, contract_id, client, token_id, _tc, _sac, owner, vendor) = setup_env();
    let (_sk, pk) = setup_pq_keys(&env);

    // Invalid timelock bounds rejected (exact boundary: MIN_TIMELOCK_SECS - 1 and MAX_TIMELOCK_SECS + 1)
    assert_eq!(
        client.try_create_vault(&owner, &token_id, &pk, &(MIN_TIMELOCK_SECS - 1)),
        Err(Ok(VaultError::InvalidTimelock))
    );
    assert_eq!(
        client.try_create_vault(&owner, &token_id, &pk, &(MAX_TIMELOCK_SECS + 1)),
        Err(Ok(VaultError::InvalidTimelock))
    );

    let vault_id = client.create_vault(&owner, &token_id, &pk, &90);

    // Empty label or non-positive cap rejected
    assert_eq!(
        client.try_create_envelope(&vault_id, &String::from_str(&env, ""), &100),
        Err(Ok(VaultError::InvalidLabel))
    );
    assert_eq!(
        client.try_create_envelope(&vault_id, &String::from_str(&env, "Ops"), &0),
        Err(Ok(VaultError::InvalidAmount))
    );

    // Create two isolated envelopes under the same vault contract
    let env_a = client.create_envelope(&vault_id, &String::from_str(&env, "Cloud Infra"), &50);
    let env_b = client.create_envelope(&vault_id, &String::from_str(&env, "Contractors"), &200);

    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id.clone(), env_a), &300);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_b), &700);

    // Spending 301 from env_a MUST fail even though contract holds 1,000 total!
    assert_eq!(
        client.try_spend(&env_a, &vendor, &301),
        Err(Ok(VaultError::InsufficientEnvelopeBalance))
    );
    assert_eq!(client.get_envelope(&env_a).balance, 300);
    assert_eq!(client.get_envelope(&env_b).balance, 700);
    assert_eq!(client.get_vault_envelopes(&vault_id).len(), 2);
}
