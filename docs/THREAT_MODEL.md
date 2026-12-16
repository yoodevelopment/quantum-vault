# QuantumVault Cryptographic Threat Model & Protocol 30 Specification

## 1. Security Architecture & Trust Boundaries

QuantumVault enforces **dual-plane cryptographic separation** on Stellar Protocol 30 ("Bell"):

| Plane | Cryptographic Primitive | Key Storage | Permitted Capabilities |
| :--- | :--- | :--- | :--- |
| **Operational Hot Plane** | Stellar Ed25519 (`vault.owner`) | Developer laptop, server signer, or Freighter/Varial browser wallet | Create envelopes, initiate `spend()` up to per-envelope instant cap, queue above-cap withdrawals behind timelock |
| **Post-Quantum Guardian Plane** | **NIST FIPS 204 ML-DSA-44** (`CAP-87 env.crypto().ml_dsa_44_verify`) | Air-gapped offline device (`sdk/cli.mjs keygen --out guardian.json`) | Cancel pending withdrawals (`pq_freeze_and_cancel`), proactive lock (`pq_emergency_freeze_vault`), modify instant caps (`pq_update_limit`), fast-approve large payments (`pq_approve_withdrawal`), rotate hot owner (`pq_unfreeze_and_rotate`), rotate guardian (`pq_rotate_guardian`) |
| **Relayer / Broadcaster** | Any funded Stellar account (untrusted) | Any online node / browser | Submits pre-signed 2,420-byte ML-DSA-44 signatures permissionlessly; cannot forge, alter, or replay signed actions |

---

## 2. Threat Matrix & Enforced Mitigations

| Threat Vector | Attack Scenario | On-Chain Mitigation | Verified Test Coverage |
| :--- | :--- | :--- | :--- |
| **Hot-Key Compromise (Today)** | Malware steals the operational Ed25519 key and attempts to drain the full treasury. | Any `spend > envelope.spend_limit` is reserved out of the envelope and trapped behind `vault.timelock_secs`. Hot key **cannot** call `pq_update_limit` to raise its own cap. Guardian cancels, refunds, freezes, and rotates owner. | `test_pq_ml_dsa_44_freeze_cancel_and_owner_rotation`, `test_pq_update_limit_enforces_new_policy` |
| **Quantum Forgery ("Harvest Now, Break Later")** | Future quantum adversary recovers an Ed25519 private key from a public key on-chain. | Guardian actions require native **NIST FIPS 204 ML-DSA-44** lattice signatures verified by Stellar Protocol 30 host function `ml_dsa_44_verify` (1,312 B pk, 2,420 B sig). | `test_forged_ml_dsa_signature_panics`, live 1-bit Testnet RPC proof |
| **Signature Replay (Same Vault)** | Attacker captures a valid 2,420-byte ML-DSA-44 signature from ledger history and resubmits it. | Every CAP-87 message commits to monotonic `vault.pq_nonce`, incremented atomically on every verified PQ action. | `test_ml_dsa_replay_attack_panics` |
| **Cross-Vault Replay** | Two vaults share the same offline ML-DSA-44 guardian key; attacker replays Vault #1's signature on Vault #2. | Every canonical payload binds `vault_id` (u64 big-endian) directly into the signed bytes. | `test_cross_vault_signature_replay_panics` |
| **Cross-Network / Domain Confusion** | A Testnet guardian signature is replayed on Mainnet or another protocol using the same key. | All ML-DSA-44 calls bind FIPS 204 domain context `b"quantum-vault:v1:testnet"`. | `test_wrong_domain_context_signature_panics` |
| **Post-Timelock Execution Race** | Attacker waits for timelock expiry after a proactive panic freeze to call `execute_withdrawal`. | `execute_withdrawal` checks `vault.frozen` before transferring tokens; frozen vaults reject execution even after `unlock_at`. | `test_frozen_vault_blocks_execution_even_after_timelock_expires` |
| **Cross-Envelope Accounting Drain** | Attacker tries to spend another envelope's funds from the shared vault contract SAC balance. | Every envelope tracks isolated `balance` updated strictly by `deposit_muxed` via CAP-84 `MuxedAddress::id()` and checked in `spend()`. | `test_multi_envelope_isolation_and_input_validation` |
| **Unmuxed / Misdirected Deposit** | Sender passes raw `C...` contract ID without envelope ID or wrong contract address. | `deposit_muxed` enforces `destination.address() == env.current_contract_address()` and `destination.id().ok_or(MissingMuxedId)`. | `test_deposit_muxed_rejects_wrong_destination_or_missing_id` |

---

## 3. Canonical CAP-87 Signed Payload Layouts

All multi-byte integers are encoded **big-endian**. Every payload is verified with FIPS 204 context `quantum-vault:v1:testnet`:

| Contract Method | Prefix (ASCII) | Canonical Byte Layout | Total Length |
| :--- | :--- | :--- | :--- |
| `pq_freeze_and_cancel` | `FREEZE:` (7 B) | `prefix \|\| vault_id (u64) \|\| withdrawal_id (u64) \|\| pq_nonce (u64)` | 31 bytes |
| `pq_approve_withdrawal` | `APPROVE:` (8 B) | `prefix \|\| vault_id (u64) \|\| withdrawal_id (u64) \|\| pq_nonce (u64)` | 32 bytes |
| `pq_unfreeze_and_rotate` | `ROTATE:` (7 B) | `prefix \|\| vault_id (u64) \|\| pq_nonce (u64) \|\| new_owner_strkey (56 ASCII B)` | 79 bytes |
| `pq_update_limit` | `LIMIT:` (6 B) | `prefix \|\| vault_id (u64) \|\| envelope_id (u64) \|\| new_limit (i128) \|\| pq_nonce (u64)` | 46 bytes |
| `pq_emergency_freeze_vault` | `PANIC:` (6 B) | `prefix \|\| vault_id (u64) \|\| pq_nonce (u64)` | 22 bytes |
| `pq_rotate_guardian` | `GUARDIAN:` (9 B) | `prefix \|\| vault_id (u64) \|\| pq_nonce (u64) \|\| sha256(new_pq_public_key) (32 B)` | 57 bytes |

---

## 4. Air-Gapped Cold Signer Flow

Because all six `pq_*` functions authenticate solely via the 2,420-byte ML-DSA-44 signature (never requiring `vault.owner.require_auth()`), organizations can keep the ML-DSA-44 secret key on a strictly offline device:

```bash
# 1. On air-gapped device: generate NIST FIPS 204 ML-DSA-44 guardian bundle
node sdk/cli.mjs keygen --out guardian.json

# 2. On online treasury console: copy the canonical payload hex for the recovery action
# 3. On air-gapped device (zero network calls): sign payload -> 2,420 B hex signature
node sdk/cli.mjs sign <payload_hex> --keyfile guardian.json

# 4. On any online machine / relayer: broadcast the 2,420 B signature via QuantumVault Console
```
