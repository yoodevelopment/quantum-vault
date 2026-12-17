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

---

## 5. Known Limitations, Trust Assumptions & v1.1 Mainnet Audit Scope

QuantumVault v1.0 is a Testnet reference implementation deployed for Stellar Protocol 30 evaluation. The following architectural trade-offs and limitations are explicitly documented for security reviewers and scoped for our v1.1 Mainnet audit:

1. **Per-Transaction Cap vs. Rolling Velocity Window (Splitting / "Smurfing"):**  
   In v1.0, `envelope.spend_limit` bounds each individual `spend()` transaction. A compromised hot key could still execute repeated `<= spend_limit` transfers across consecutive ledgers until the Watchtower alerts guardians to trigger `pq_emergency_freeze_vault`.  
   *Planned v1.1 fix:* add rolling epoch velocity accounting (`epoch_window_secs`, `epoch_limit`, `epoch_spent`) per envelope so cumulative rapid sub-cap drains also trip the timelock.

2. **CAP-84 `deposit_muxed` Entry Point vs. Direct Raw SAC Transfers:**  
   Soroban contracts do not currently receive automatic `on_receive` callbacks when an external account sends a classic `Payment` or raw SAC `transfer` directly to a contract address. QuantumVault routes envelope deposits explicitly through `deposit_muxed(from, destination: MuxedAddress, amount)`, which verifies `destination.address() == current_contract_address()`, extracts `MuxedAddress::id()`, and pulls tokens via SAC `transfer`. Direct untracked transfers sent outside `deposit_muxed` do not automatically credit an envelope balance.  
   *Planned v1.1 fix:* add a guardian-authorized `pq_sweep_untracked(vault_id, envelope_id, proofs)` recovery method to sweep surplus SAC balances into a designated envelope.

3. **Contract-Address Binding in CAP-87 Preimages:**  
   v1.0 binds every signed payload to `PQ_CONTEXT` (`quantum-vault:v1:testnet`), `vault_id`, and monotonic `pq_nonce`, blocking cross-network and cross-vault replay on a given deployment. If an organization deployed two separate contract instances on the same network and reused identical ML-DSA guardian keys on matching `vault_id`s, signatures would share the same preimage.  
   *Planned v1.1 fix:* append `env.current_contract_address()` (32-byte contract hash) to every canonical payload before Mainnet deployment.

4. **Browser Testnet Sandbox vs. Air-Gapped Production Custody:**  
   The web console's 1-Click Testnet Sandbox generates ephemeral Ed25519 and ML-DSA keys in browser memory strictly for frictionless Testnet testing (including auto-attaching remaining sandbox co-signers when testing single-signature offline CLI relay on a 2-of-3 vault). Production treasuries must generate and store guardian keys exclusively on offline devices (`sdk/cli.mjs keygen`) or hardware modules, collecting each co-signer's signature independently.

5. **Index Vector Enumeration & Persistent TTL Archival:**  
   `get_vault_envelopes` and `get_vault_withdrawals` iterate stored `Vec<u64>` index lists, and all persistent entries extend TTL (`LEDGER_TTL_BUMP = 518_400` ledgers ≈ 30 days) on access. Long-lived Mainnet vaults with hundreds of historical withdrawals require paginated read cursors and an external TTL/archival keeper.
