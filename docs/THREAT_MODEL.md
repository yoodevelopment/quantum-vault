# QuantumVault v1.0 Cryptographic Threat Model & Protocol 30 Specification

## 1. Security Architecture & Dual-Plane Separation

QuantumVault enforces **dual-plane cryptographic separation** on **Stellar Protocol 30 ("Bell")** across all three NIST FIPS 204 ML-DSA security levels:

| Plane | Cryptographic Primitive | Key Storage | Permitted Capabilities |
| :--- | :--- | :--- | :--- |
| **Operational Hot Plane** | Stellar Ed25519 (`vault.owner`) | Developer laptop, payment server, or Freighter/Varial wallet | Create envelopes, initiate `spend()` up to per-envelope instant cap, queue above-cap withdrawals behind timelock |
| **Post-Quantum Guardian Quorum** | **M-of-N NIST FIPS 204 ML-DSA** (`CAP-87 ml_dsa_44 / 65 / 87_verify`, up to 5 guardians) | Air-gapped offline devices (`sdk/cli.mjs keygen --alg 65 --out guardian.json`) | Cancel pending withdrawals (`pq_freeze_and_cancel`), proactive lock (`pq_emergency_freeze_vault`), modify instant caps (`pq_update_limit`), fast-approve large payments (`pq_approve_withdrawal`), rotate hot owner (`pq_unfreeze_and_rotate`), upgrade quorum/tier (`pq_rotate_guardians`) |
| **Watchtower & Relayer** | Untrusted online monitor (`sdk/watchtower.mjs`) & any funded Stellar account | Cloud / browser | Streams `getEvents` RPC alerts on `WithdrawalQueued`; relays pre-signed ML-DSA proofs permissionlessly without holding any private key |

---

## 2. Empirical Stellar Protocol 30 (CAP-87) Benchmark (Live Testnet RPC)

Measured directly on `soroban-testnet.stellar.org` via `bench_verify_pq()` on Contract `CBBCSICSATLGDPH7QPOXDACNRES2RN4NB6UGYULQWMFXJF4K2DRH7HUF`:

| NIST FIPS 204 Tier | Host Function | Public Key | Signature | Client Sign (`@noble/post-quantum`) | On-Chain Soroban CPU | Min Resource Fee |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **ML-DSA-44 (NIST L2)** | `ml_dsa_44_verify` | 1,312 B | 2,420 B | ~6.1 ms | **2.37M CPU** (2.4% of tx budget) | **0.00154 XLM** |
| **ML-DSA-65 (NIST L3 · CNSA 2.0)** | `ml_dsa_65_verify` | 1,952 B | 3,309 B | ~6.6 ms | **3.43M CPU** (3.4% of tx budget) | **0.00194 XLM** |
| **ML-DSA-87 (NIST L5 · Max PQ)** | `ml_dsa_87_verify` | 2,592 B | 4,627 B | ~8.7 ms | **5.16M CPU** (5.2% of tx budget) | **0.00246 XLM** |
| **2-of-3 ML-DSA-65 Kill-Switch** | 2× `ml_dsa_65_verify` | 3× 1,952 B | 6,618 B total | ~13 ms | **7.00M CPU** (7.0% of tx budget) | **0.00328 XLM** |

---

## 3. Threat Matrix & Enforced On-Chain Mitigations

| Threat Vector | Attack Scenario | On-Chain Mitigation | Verified Rust Test |
| :--- | :--- | :--- | :--- |
| **Hot-Key Compromise (Today)** | Malware steals operational Ed25519 key and drains treasury. | Any `spend > spend_limit` is trapped behind `timelock_secs` + Watchtower emits real-time alert. Hot key cannot raise caps. | `test_pq_ml_dsa_65_2_of_3_board_quorum_freeze_and_rotate` |
| **Single Guardian Key Loss or Coercion** | One CFO loses their offline key or gets compromised. | **M-of-N Quorum** (`2-of-3`, `3-of-5`): remaining guardians co-sign recovery (`CTO + Legal`); single rogue guardian rejected with `InsufficientQuorum`. | `test_pq_ml_dsa_65_2_of_3_board_quorum_freeze_and_rotate` |
| **Duplicate Guardian Proof Attack** | Compromised guardian submits their own valid signature twice to satisfy `threshold = 2`. | Bitmask uniqueness enforcement (`seen_mask & (1 << guardian_index)`) rejects duplicates with `DuplicateGuardianProof`. | `test_pq_ml_dsa_65_2_of_3_board_quorum_freeze_and_rotate` |
| **Quantum Forgery ("Harvest Now, Break Later")** | Future quantum computer breaks Ed25519 keys. | Native Protocol 30 CAP-87 lattice verification (`ML-DSA-44 / 65 / 87`), plus on-chain tier upgrade (`pq_rotate_guardians`: 44 → 65 → 87). | `test_pq_upgrade_tier_from_ml_dsa_44_to_2_of_3_ml_dsa_65`, `test_pq_ml_dsa_87_level5_sovereign_vault` |
| **Same-Vault & Cross-Vault Replay** | Attacker replays a captured valid ML-DSA proof on the same or another vault. | Every payload commits to monotonic `vault.pq_nonce` AND `vault_id (u64 BE)`. | `test_ml_dsa_replay_attack_panics`, `test_cross_vault_signature_replay_panics` |
| **Cross-Network / Domain Confusion** | Testnet signature replayed on Mainnet. | FIPS 204 domain context bound to `b"quantum-vault:v1:testnet"`. | `test_wrong_domain_context_signature_panics` |
| **Post-Timelock Execution Race** | Attacker calls `execute_withdrawal` after unlock following proactive freeze. | `execute_withdrawal` rejects frozen vaults even when `timestamp >= unlock_at`. | `test_frozen_vault_blocks_execution_even_after_timelock_expires` |
| **Cross-Envelope Accounting Drain** | Attacker spends another envelope's funds from shared SAC contract balance. | Strict per-envelope balance accounting routed strictly via CAP-84 `MuxedAddress::id()`. | `test_multi_envelope_isolation_and_guardian_set_validation` |

---

## 4. Canonical CAP-87 Signed Payload Layouts

All integers are **big-endian**; every signature commits to FIPS 204 context `quantum-vault:v1:testnet`:

| Method | Prefix | Canonical Byte Layout | Length |
| :--- | :--- | :--- | :--- |
| `pq_freeze_and_cancel` | `FREEZE:` | `prefix \|\| vault_id (u64) \|\| withdrawal_id (u64) \|\| pq_nonce (u64)` | 31 B |
| `pq_approve_withdrawal` | `APPROVE:` | `prefix \|\| vault_id (u64) \|\| withdrawal_id (u64) \|\| pq_nonce (u64)` | 32 B |
| `pq_unfreeze_and_rotate` | `ROTATE:` | `prefix \|\| vault_id (u64) \|\| pq_nonce (u64) \|\| new_owner_strkey (56 ASCII B)` | 79 B |
| `pq_update_limit` | `LIMIT:` | `prefix \|\| vault_id (u64) \|\| envelope_id (u64) \|\| new_limit (i128) \|\| pq_nonce (u64)` | 46 B |
| `pq_emergency_freeze_vault` | `PANIC:` | `prefix \|\| vault_id (u64) \|\| pq_nonce (u64)` | 22 B |
| `pq_rotate_guardians` | `GUARDIANS:` | `prefix \|\| vault_id (u64) \|\| pq_nonce (u64) \|\| new_alg (u32) \|\| new_threshold (u32) \|\| sha256(concat(new_guardians))` | 66 B |
