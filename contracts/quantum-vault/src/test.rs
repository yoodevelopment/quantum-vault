#![cfg(test)]

extern crate std;

use super::*;
use fips204::traits::{SerDes, Signer};
use fips204::{ml_dsa_44, ml_dsa_65, ml_dsa_87};
use soroban_sdk::testutils::{Address as _, Ledger, MuxedAddress as _};
use soroban_sdk::{token, Address, Bytes, Env, MuxedAddress, String, Vec};

fn keygen_44(env: &Env) -> (ml_dsa_44::PrivateKey, Bytes) {
    let (pk, sk) = ml_dsa_44::try_keygen().expect("ml-dsa-44 keygen failed");
    (sk, Bytes::from_slice(env, &pk.into_bytes()))
}

fn sign_44(env: &Env, sk: &ml_dsa_44::PrivateKey, msg: &[u8]) -> Bytes {
    let sig = sk.try_sign(msg, PQ_CONTEXT).expect("ml-dsa-44 sign failed");
    Bytes::from_slice(env, &sig)
}

fn keygen_65(env: &Env) -> (ml_dsa_65::PrivateKey, Bytes) {
    let (pk, sk) = ml_dsa_65::try_keygen().expect("ml-dsa-65 keygen failed");
    (sk, Bytes::from_slice(env, &pk.into_bytes()))
}

fn sign_65(env: &Env, sk: &ml_dsa_65::PrivateKey, msg: &[u8]) -> Bytes {
    let sig = sk.try_sign(msg, PQ_CONTEXT).expect("ml-dsa-65 sign failed");
    Bytes::from_slice(env, &sig)
}

fn keygen_87(env: &Env) -> (ml_dsa_87::PrivateKey, Bytes) {
    let (pk, sk) = ml_dsa_87::try_keygen().expect("ml-dsa-87 keygen failed");
    (sk, Bytes::from_slice(env, &pk.into_bytes()))
}

fn sign_87(env: &Env, sk: &ml_dsa_87::PrivateKey, msg: &[u8]) -> Bytes {
    let sig = sk.try_sign(msg, PQ_CONTEXT).expect("ml-dsa-87 sign failed");
    Bytes::from_slice(env, &sig)
}

fn single_proof(env: &Env, sig: Bytes) -> Vec<GuardianProof> {
    let mut v = Vec::new(env);
    v.push_back(GuardianProof {
        guardian_index: 0,
        signature: sig,
    });
    v
}

fn single_guardian(env: &Env, pk: Bytes) -> Vec<Bytes> {
    let mut v = Vec::new(env);
    v.push_back(pk);
    v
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
    let sac = env.register_stellar_asset_contract_v2(token_admin);
    let token_id = sac.address();
    let token_client = token::Client::new(&env, &token_id);
    let token_sac = token::StellarAssetClient::new(&env, &token_id);

    let owner = Address::generate(&env);
    let recipient = Address::generate(&env);
    token_sac.mint(&owner, &10_000_000_000);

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
    let (_sk, pk) = keygen_44(&env);

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk),
        &1,
        &60,
    );
    assert_eq!(vault_id, 1);

    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Cloud Infra"), &500);
    let muxed_dest = MuxedAddress::new(contract_id.clone(), env_id);
    let updated = client.deposit_muxed(&owner, &muxed_dest, &2_000);
    assert_eq!(updated.balance, 2_000);
    assert_eq!(token_client.balance(&contract_id), 2_000);

    assert_eq!(client.spend(&env_id, &recipient, &400), SpendResult::Instant(400));
    assert_eq!(token_client.balance(&recipient), 400);

    assert_eq!(client.spend(&env_id, &recipient, &1_000), SpendResult::Queued(1));
    assert_eq!(client.get_envelope(&env_id).balance, 600);

    assert_eq!(
        client.try_execute_withdrawal(&1),
        Err(Ok(VaultError::TimelockNotExpired))
    );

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
    let (sk, pk) = keygen_44(&env);

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk),
        &1,
        &120,
    );
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Treasury"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &5_000);

    assert_eq!(client.spend(&env_id, &attacker, &4_000), SpendResult::Queued(1));

    let freeze_sig = sign_44(&env, &sk, &make_action_msg(b"FREEZE:", vault_id, 1, 0));
    let cancelled = client.pq_freeze_and_cancel(&vault_id, &1, &single_proof(&env, freeze_sig));
    assert_eq!(cancelled.status, WithdrawalStatus::CancelledByPq);
    assert_eq!(token_client.balance(&attacker), 0);
    assert_eq!(client.get_envelope(&env_id).balance, 5_000);

    let vault = client.get_vault(&vault_id);
    assert!(vault.frozen);
    assert_eq!(vault.pq_nonce, 1);

    assert_eq!(
        client.try_spend(&env_id, &attacker, &50),
        Err(Ok(VaultError::VaultFrozen))
    );

    let new_owner = Address::generate(&env);
    let rotate_sig = sign_44(&env, &sk, &make_rotate_msg(vault_id, 1, &new_owner));
    let rotated = client.pq_unfreeze_and_rotate(&vault_id, &new_owner, &single_proof(&env, rotate_sig));
    assert!(!rotated.frozen);
    assert_eq!(rotated.owner, new_owner);
    assert_eq!(rotated.pq_nonce, 2);
}

#[test]
fn test_pq_ml_dsa_65_2_of_3_board_quorum_freeze_and_rotate() {
    let (env, contract_id, client, token_id, token_client, _sac, owner, attacker) = setup_env();
    let (cfo_sk, cfo_pk) = keygen_65(&env);
    let (cto_sk, cto_pk) = keygen_65(&env);
    let (legal_sk, legal_pk) = keygen_65(&env);

    let mut guardians = Vec::new(&env);
    guardians.push_back(cfo_pk);
    guardians.push_back(cto_pk);
    guardians.push_back(legal_pk);

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa65,
        &guardians,
        &2, // 2-of-3 CNSA 2.0 Quorum
        &90,
    );
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Anchor Ops"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &3_000);
    client.spend(&env_id, &attacker, &2_000);

    let freeze_msg = make_action_msg(b"FREEZE:", vault_id, 1, 0);

    // 1-of-3 signature MUST be rejected with InsufficientQuorum
    let mut only_one = Vec::new(&env);
    only_one.push_back(GuardianProof {
        guardian_index: 0,
        signature: sign_65(&env, &cfo_sk, &freeze_msg),
    });
    assert_eq!(
        client.try_pq_freeze_and_cancel(&vault_id, &1, &only_one),
        Err(Ok(VaultError::InsufficientQuorum))
    );

    // Duplicate guardian index (CFO twice) MUST be rejected with DuplicateGuardianProof
    let mut dup_proofs = Vec::new(&env);
    let cfo_sig = sign_65(&env, &cfo_sk, &freeze_msg);
    dup_proofs.push_back(GuardianProof {
        guardian_index: 0,
        signature: cfo_sig.clone(),
    });
    dup_proofs.push_back(GuardianProof {
        guardian_index: 0,
        signature: cfo_sig,
    });
    assert_eq!(
        client.try_pq_freeze_and_cancel(&vault_id, &1, &dup_proofs),
        Err(Ok(VaultError::DuplicateGuardianProof))
    );

    // Valid 2-of-3 quorum (CFO index 0 + Legal index 2) MUST pass natively via ml_dsa_65_verify!
    let mut valid_quorum = Vec::new(&env);
    valid_quorum.push_back(GuardianProof {
        guardian_index: 0,
        signature: sign_65(&env, &cfo_sk, &freeze_msg),
    });
    valid_quorum.push_back(GuardianProof {
        guardian_index: 2,
        signature: sign_65(&env, &legal_sk, &freeze_msg),
    });
    let cancelled = client.pq_freeze_and_cancel(&vault_id, &1, &valid_quorum);
    assert_eq!(cancelled.status, WithdrawalStatus::CancelledByPq);
    assert_eq!(token_client.balance(&attacker), 0);
    assert_eq!(client.get_envelope(&env_id).balance, 3_000);

    // Rotate owner using CTO (index 1) + Legal (index 2) — proving any 2 of 3 guardians work even if CFO key is lost!
    let recovery = Address::generate(&env);
    let rot_msg = make_rotate_msg(vault_id, 1, &recovery);
    let mut rot_quorum = Vec::new(&env);
    rot_quorum.push_back(GuardianProof {
        guardian_index: 1,
        signature: sign_65(&env, &cto_sk, &rot_msg),
    });
    rot_quorum.push_back(GuardianProof {
        guardian_index: 2,
        signature: sign_65(&env, &legal_sk, &rot_msg),
    });
    let rotated = client.pq_unfreeze_and_rotate(&vault_id, &recovery, &rot_quorum);
    assert_eq!(rotated.owner, recovery);
    assert!(!rotated.frozen);
    assert_eq!(rotated.pq_nonce, 2);
}

#[test]
fn test_pq_ml_dsa_87_level5_sovereign_vault() {
    let (env, _contract_id, client, token_id, _tc, _sac, owner, _other) = setup_env();
    let (sk87, pk87) = keygen_87(&env);

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa87,
        &single_guardian(&env, pk87),
        &1,
        &60,
    );
    let panic_sig = sign_87(&env, &sk87, &make_panic_msg(vault_id, 0));
    let frozen = client.pq_emergency_freeze_vault(&vault_id, &single_proof(&env, panic_sig));
    assert!(frozen.frozen);
    assert_eq!(frozen.pq_algorithm, PqAlgorithm::MlDsa87);
}

#[test]
fn test_pq_upgrade_tier_from_ml_dsa_44_to_2_of_3_ml_dsa_65() {
    let (env, _contract_id, client, token_id, _tc, _sac, owner, _other) = setup_env();
    let (sk44, pk44) = keygen_44(&env);

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk44),
        &1,
        &60,
    );

    // Upgrade vault from 1-of-1 ML-DSA-44 -> 2-of-3 ML-DSA-65 CNSA 2.0 quorum!
    let (g0_sk, g0_pk) = keygen_65(&env);
    let (g1_sk, g1_pk) = keygen_65(&env);
    let (_g2_sk, g2_pk) = keygen_65(&env);

    let mut new_guardians = Vec::new(&env);
    new_guardians.push_back(g0_pk);
    new_guardians.push_back(g1_pk);
    new_guardians.push_back(g2_pk);

    let mut concat = Bytes::new(&env);
    for pk in new_guardians.iter() {
        concat.append(&pk);
    }
    let hash = env.crypto().sha256(&concat);
    let mut rot_msg = std::vec::Vec::new();
    rot_msg.extend_from_slice(b"GUARDIANS:");
    rot_msg.extend_from_slice(&vault_id.to_be_bytes());
    rot_msg.extend_from_slice(&0u64.to_be_bytes());
    rot_msg.extend_from_slice(&65u32.to_be_bytes());
    rot_msg.extend_from_slice(&2u32.to_be_bytes());
    rot_msg.extend_from_slice(&hash.to_array());

    let auth_sig = sign_44(&env, &sk44, &rot_msg);
    let upgraded = client.pq_rotate_guardians(
        &vault_id,
        &PqAlgorithm::MlDsa65,
        &new_guardians,
        &2,
        &single_proof(&env, auth_sig),
    );
    assert_eq!(upgraded.pq_algorithm, PqAlgorithm::MlDsa65);
    assert_eq!(upgraded.pq_threshold, 2);
    assert_eq!(upgraded.pq_guardians.len(), 3);
    assert_eq!(upgraded.pq_nonce, 1);

    // Confirm upgraded 2-of-3 ML-DSA-65 quorum signs panic freeze at nonce 1
    let panic_msg = make_panic_msg(vault_id, 1);
    let mut proofs = Vec::new(&env);
    proofs.push_back(GuardianProof {
        guardian_index: 0,
        signature: sign_65(&env, &g0_sk, &panic_msg),
    });
    proofs.push_back(GuardianProof {
        guardian_index: 1,
        signature: sign_65(&env, &g1_sk, &panic_msg),
    });
    assert!(client.pq_emergency_freeze_vault(&vault_id, &proofs).frozen);
}

#[test]
fn test_bench_verify_pq_all_three_nist_tiers() {
    let (env, _cid, client, _tid, _tc, _sac, _owner, _other) = setup_env();
    let msg = Bytes::from_slice(&env, b"BENCH:quantum-vault-protocol-30");

    let (sk44, pk44) = keygen_44(&env);
    let sig44 = sign_44(&env, &sk44, b"BENCH:quantum-vault-protocol-30");
    assert!(client.bench_verify_pq(&PqAlgorithm::MlDsa44, &pk44, &msg, &sig44));

    let (sk65, pk65) = keygen_65(&env);
    let sig65 = sign_65(&env, &sk65, b"BENCH:quantum-vault-protocol-30");
    assert!(client.bench_verify_pq(&PqAlgorithm::MlDsa65, &pk65, &msg, &sig65));

    let (sk87, pk87) = keygen_87(&env);
    let sig87 = sign_87(&env, &sk87, b"BENCH:quantum-vault-protocol-30");
    assert!(client.bench_verify_pq(&PqAlgorithm::MlDsa87, &pk87, &msg, &sig87));
}

#[test]
fn test_pq_fast_approve_withdrawal() {
    let (env, contract_id, client, token_id, token_client, _sac, owner, contractor) = setup_env();
    let (sk, pk) = keygen_44(&env);

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk),
        &1,
        &3_600,
    );
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Contractors"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &1_000);
    client.spend(&env_id, &contractor, &800);

    let approve_sig = sign_44(&env, &sk, &make_action_msg(b"APPROVE:", vault_id, 1, 0));
    let approved = client.pq_approve_withdrawal(&vault_id, &1, &single_proof(&env, approve_sig));
    assert_eq!(approved.status, WithdrawalStatus::ApprovedByPq);
    assert_eq!(token_client.balance(&contractor), 800);
}

#[test]
#[should_panic]
fn test_forged_ml_dsa_signature_panics() {
    let (env, contract_id, client, token_id, _tc, _sac, owner, attacker) = setup_env();
    let (sk, pk) = keygen_44(&env);

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk),
        &1,
        &60,
    );
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Ops"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &1_000);
    client.spend(&env_id, &attacker, &500);

    let freeze_msg = make_action_msg(b"FREEZE:", vault_id, 1, 0);
    let mut bad_sig_arr = sk.try_sign(&freeze_msg, PQ_CONTEXT).unwrap();
    bad_sig_arr[0] ^= 0x01;
    let bad_sig = Bytes::from_slice(&env, &bad_sig_arr);
    client.pq_freeze_and_cancel(&vault_id, &1, &single_proof(&env, bad_sig));
}

#[test]
fn test_deposit_muxed_rejects_wrong_destination_or_missing_id() {
    let (env, contract_id, client, token_id, _tc, _sac, owner, other) = setup_env();
    let (_sk, pk) = keygen_44(&env);

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk),
        &1,
        &60,
    );
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Main"), &100);

    let no_id = MuxedAddress::from(contract_id);
    assert_eq!(
        client.try_deposit_muxed(&owner, &no_id, &500),
        Err(Ok(VaultError::MissingMuxedId))
    );

    let wrong_dest = MuxedAddress::new(other, env_id);
    assert_eq!(
        client.try_deposit_muxed(&owner, &wrong_dest, &500),
        Err(Ok(VaultError::InvalidDestination))
    );
}

#[test]
fn test_pq_update_limit_enforces_new_policy() {
    let (env, contract_id, client, token_id, _tc, _sac, owner, vendor) = setup_env();
    let (sk, pk) = keygen_44(&env);

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk),
        &1,
        &60,
    );
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "API Costs"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &1_000);

    let sig = sign_44(&env, &sk, &make_limit_msg(vault_id, env_id, 350, 0));
    let updated = client.pq_update_limit(&vault_id, &env_id, &350, &single_proof(&env, sig));
    assert_eq!(updated.spend_limit, 350);
    assert_eq!(client.spend(&env_id, &vendor, &300), SpendResult::Instant(300));
}

#[test]
fn test_pq_proactive_panic_freeze() {
    let (env, contract_id, client, token_id, _tc, _sac, owner, attacker) = setup_env();
    let (sk, pk) = keygen_44(&env);

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk),
        &1,
        &60,
    );
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Hot Ops"), &500);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &1_000);

    let sig = sign_44(&env, &sk, &make_panic_msg(vault_id, 0));
    assert!(client.pq_emergency_freeze_vault(&vault_id, &single_proof(&env, sig)).frozen);
    assert_eq!(
        client.try_spend(&env_id, &attacker, &10),
        Err(Ok(VaultError::VaultFrozen))
    );
}

#[test]
#[should_panic]
fn test_ml_dsa_replay_attack_panics() {
    let (env, _cid, client, token_id, _tc, _sac, owner, _other) = setup_env();
    let (sk, pk) = keygen_44(&env);

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk),
        &1,
        &60,
    );
    let proof = single_proof(&env, sign_44(&env, &sk, &make_panic_msg(vault_id, 0)));
    client.pq_emergency_freeze_vault(&vault_id, &proof);
    client.pq_emergency_freeze_vault(&vault_id, &proof);
}

#[test]
#[should_panic]
fn test_cross_vault_signature_replay_panics() {
    let (env, _cid, client, token_id, _tc, _sac, owner, _other) = setup_env();
    let (sk, pk) = keygen_44(&env);

    let v1 = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk.clone()),
        &1,
        &60,
    );
    let v2 = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk),
        &1,
        &60,
    );
    let proof = single_proof(&env, sign_44(&env, &sk, &make_panic_msg(v1, 0)));
    client.pq_emergency_freeze_vault(&v2, &proof);
}

#[test]
#[should_panic]
fn test_wrong_domain_context_signature_panics() {
    let (env, _cid, client, token_id, _tc, _sac, owner, _other) = setup_env();
    let (sk, pk) = keygen_44(&env);

    let v1 = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk),
        &1,
        &60,
    );
    let bad = sk
        .try_sign(&make_panic_msg(v1, 0), b"quantum-vault:v1:mainnet")
        .unwrap();
    client.pq_emergency_freeze_vault(&v1, &single_proof(&env, Bytes::from_slice(&env, &bad)));
}

#[test]
fn test_timelock_exact_boundary_and_double_execute_rejected() {
    let (env, contract_id, client, token_id, token_client, _sac, owner, vendor) = setup_env();
    let (_sk, pk) = keygen_44(&env);

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk),
        &1,
        &60,
    );
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Vendor"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &1_000);
    client.spend(&env_id, &vendor, &400);

    env.ledger().with_mut(|li| li.timestamp += 59);
    assert_eq!(
        client.try_execute_withdrawal(&1),
        Err(Ok(VaultError::TimelockNotExpired))
    );

    env.ledger().with_mut(|li| li.timestamp += 1);
    assert_eq!(client.execute_withdrawal(&1).status, WithdrawalStatus::Executed);
    assert_eq!(token_client.balance(&vendor), 400);
    assert_eq!(
        client.try_execute_withdrawal(&1),
        Err(Ok(VaultError::WithdrawalAlreadyFinalized))
    );
}

#[test]
fn test_frozen_vault_blocks_execution_even_after_timelock_expires() {
    let (env, contract_id, client, token_id, token_client, _sac, owner, attacker) = setup_env();
    let (sk, pk) = keygen_44(&env);

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk),
        &1,
        &60,
    );
    let env_id = client.create_envelope(&vault_id, &String::from_str(&env, "Treasury"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_id), &1_000);
    client.spend(&env_id, &attacker, &500);

    let sig = sign_44(&env, &sk, &make_panic_msg(vault_id, 0));
    client.pq_emergency_freeze_vault(&vault_id, &single_proof(&env, sig));

    env.ledger().with_mut(|li| li.timestamp += 120);
    assert_eq!(
        client.try_execute_withdrawal(&1),
        Err(Ok(VaultError::VaultFrozen))
    );
    assert_eq!(token_client.balance(&attacker), 0);
}

#[test]
fn test_withdrawal_vault_mismatch_rejected() {
    let (env, contract_id, client, token_id, _tc, _sac, owner, attacker) = setup_env();
    let (sk, pk) = keygen_44(&env);

    let v1 = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk.clone()),
        &1,
        &60,
    );
    let v2 = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk),
        &1,
        &60,
    );
    let env2 = client.create_envelope(&v2, &String::from_str(&env, "V2 Ops"), &100);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env2), &1_000);
    client.spend(&env2, &attacker, &500);

    let sig = sign_44(&env, &sk, &make_action_msg(b"FREEZE:", v1, 1, 0));
    assert_eq!(
        client.try_pq_freeze_and_cancel(&v1, &1, &single_proof(&env, sig)),
        Err(Ok(VaultError::WithdrawalVaultMismatch))
    );
}

#[test]
fn test_multi_envelope_isolation_and_guardian_set_validation() {
    let (env, contract_id, client, token_id, _tc, _sac, owner, vendor) = setup_env();
    let (_sk, pk44) = keygen_44(&env);
    let (_sk65, pk65) = keygen_65(&env);

    // Wrong key length for algorithm rejected
    assert_eq!(
        client.try_create_vault(
            &owner,
            &token_id,
            &PqAlgorithm::MlDsa65,
            &single_guardian(&env, pk44.clone()),
            &1,
            &60
        ),
        Err(Ok(VaultError::InvalidPqKeyLength))
    );

    // Duplicate guardian keys rejected
    let mut dup_g = Vec::new(&env);
    dup_g.push_back(pk65.clone());
    dup_g.push_back(pk65);
    assert_eq!(
        client.try_create_vault(&owner, &token_id, &PqAlgorithm::MlDsa65, &dup_g, &2, &60),
        Err(Ok(VaultError::InvalidGuardianSet))
    );

    // Invalid threshold (0 or > len) rejected
    assert_eq!(
        client.try_create_vault(
            &owner,
            &token_id,
            &PqAlgorithm::MlDsa44,
            &single_guardian(&env, pk44.clone()),
            &2,
            &60
        ),
        Err(Ok(VaultError::InvalidGuardianSet))
    );

    // Invalid timelock bounds rejected
    assert_eq!(
        client.try_create_vault(
            &owner,
            &token_id,
            &PqAlgorithm::MlDsa44,
            &single_guardian(&env, pk44.clone()),
            &1,
            &(MIN_TIMELOCK_SECS - 1)
        ),
        Err(Ok(VaultError::InvalidTimelock))
    );

    let vault_id = client.create_vault(
        &owner,
        &token_id,
        &PqAlgorithm::MlDsa44,
        &single_guardian(&env, pk44),
        &1,
        &90,
    );

    let env_a = client.create_envelope(&vault_id, &String::from_str(&env, "Cloud Infra"), &50);
    let env_b = client.create_envelope(&vault_id, &String::from_str(&env, "Contractors"), &200);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id.clone(), env_a), &300);
    client.deposit_muxed(&owner, &MuxedAddress::new(contract_id, env_b), &700);

    assert_eq!(
        client.try_spend(&env_a, &vendor, &301),
        Err(Ok(VaultError::InsufficientEnvelopeBalance))
    );
    assert_eq!(client.get_vault_envelopes(&vault_id).len(), 2);
}
