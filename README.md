# QuantumVault — Post-Quantum Treasury & Muxed Envelopes on Stellar Protocol 30 ("Bell")

> **Built for Stellar Hacks: Full Orbit (December 2026).**  
> A multi-envelope corporate treasury on Stellar Protocol 30 that survives both **compromised hot keys** and **future quantum attacks** by combining **CAP-84 `W...` Muxed Contract Addresses**, **per-envelope instant spend limits with timelock interception**, and **CAP-87 native on-chain NIST FIPS 204 `ML-DSA-44` post-quantum emergency recovery**.

---

## Live On-Chain Verification (Stellar Testnet · Protocol 30)

- **Contract ID:** `CAQ7S33V43NEZYG6ZW24NZKIW7PMZPGWTF5TSBKUVZYBEWITXKYUY4VN`  
  [Inspect on Stellar Lab](https://lab.stellar.org/r/testnet/contract/CAQ7S33V43NEZYG6ZW24NZKIW7PMZPGWTF5TSBKUVZYBEWITXKYUY4VN)
- **Native XLM SAC (Testnet):** `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- **Verified CAP-84 `W...` Muxed Contract Address (Envelope #1):**  
  `WAQ7S33V43NEZYG6ZW24NZKIW7PMZPGWTF5TSBKUVZYBEWITXKYUYAAAAAAAAAAAAGA3C`

### Verified End-to-End Testnet Transaction Proofs (7/7 Live)
| Step | Action | Protocol 30 Feature | Live Stellar Expert Proof |
| :--- | :--- | :--- | :--- |
| 1 | `create_vault` (1,312-byte ML-DSA-44 guardian pk) | Protocol 30 / CAP-87 | [`3868908c...`](https://stellar.expert/explorer/testnet/tx/3868908c4ea596b11326d7e39635fa51c0d0933f4b9af2cf032d5512508173ca) |
| 2 | `create_envelope` ("Cloud Infra", 50 XLM cap) | CAP-84 Envelope ID | [`2556cbc3...`](https://stellar.expert/explorer/testnet/tx/2556cbc327ffc01863417f6a23ff984f2640f58a44f5f4b63e85d57f522b534b) |
| 3 | `deposit_muxed` (200 XLM routed via `W...` address) | **CAP-84 (`W...` Muxed Contract)** | [`5697abb9...`](https://stellar.expert/explorer/testnet/tx/5697abb92c9551a6097a6c7ca8d0d28462979a336a01bd808e2adba27a6f35d9) |
| 4 | `spend` (20 XLM <= 50 XLM cap → instant transfer) | Instant Envelope Spend | [`df2d15d8...`](https://stellar.expert/explorer/testnet/tx/df2d15d821dc64e5c0abe0ca8641c37728a6ad90ed53f651185d7dcc9aa63f6f) |
| 5 | `spend` **Simulated Hot-Key Attack** (150 XLM > 50 XLM cap) | **Timelock Interception (`Queued`)** | [`a56e450f...`](https://stellar.expert/explorer/testnet/tx/a56e450f43f913e7cac069ce6c0eb78f519523420964c60ce9373371b11340bc) |
| 6 | `pq_freeze_and_cancel` (2,420-byte ML-DSA-44 sig verified on-chain) | **CAP-87 (`ml_dsa_44_verify`)** | [`733f943c...`](https://stellar.expert/explorer/testnet/tx/733f943c2c17a3fcc63e831115b496971a7cdc182c9f0650e3679485cd698a53) |
| 7 | `pq_unfreeze_and_rotate` (ML-DSA-44 nonce=1 owner rotation) | **CAP-87 Post-Quantum Recovery** | [`4f291aa3...`](https://stellar.expert/explorer/testnet/tx/4f291aa3492bcf63299a74a050cfb3b5a0eba82c10a781045184a26f70d24fd1) |

---

## Why QuantumVault? (Problem & Market Fit)

Crypto teams, DAOs, and startups face two acute operational security threats:
1. **Hot-Key Compromise Today:** Operational wallets on laptops/servers leak constantly. Once an Ed25519 hot key is stolen, the entire treasury is drained in a single block.
2. **Post-Quantum Risk Tomorrow:** Traditional elliptic-curve keys (`Ed25519`) are vulnerable to future quantum attacks ("harvest now, decrypt/forge later").

**QuantumVault** separates everyday convenience from high-stakes recovery using native **Stellar Protocol 30 ("Bell")** primitives:
- **CAP-84 `W...` Muxed Contract Addresses:** A single vault contract spawns unlimited isolated budget envelopes (e.g., *Cloud Infra*, *Contractors*, *Payroll*), each with its own deterministic `W...` deposit address routed natively via `MuxedAddress::id()`.
- **Per-Envelope Instant Cap + Timelock Interception:** Small routine payments (`amount <= spend_limit`) settle immediately with the hot key. Any anomalous withdrawal exceeding the cap is automatically intercepted, reserved out of the envelope, and locked behind a countdown timelock.
- **CAP-87 Native On-Chain ML-DSA-44 Guardian:** While an attack is trapped in the timelock, the owner signs a canonical message with a NIST FIPS 204 **ML-DSA-44** post-quantum key (in-browser via `@noble/post-quantum`). The Soroban contract calls `env.crypto().ml_dsa_44_verify(&pk, &msg, &sig, &context)` natively on-chain, **cancels the theft**, **refunds the envelope**, **freezes the vault**, and allows **post-quantum hot-key rotation** (`pq_unfreeze_and_rotate`) with strict replay protection (`pq_nonce` + domain separation context `quantum-vault:v1:testnet`).

---

## Architecture

```text
quantum-vault/
├── contracts/quantum-vault/   # Soroban Rust smart contract (soroban-sdk 30.0.0)
│   ├── src/types.rs           # VaultConfig, Envelope, PendingWithdrawal, typed #[contractevent]s
│   ├── src/lib.rs             # CAP-84 deposit_muxed, timelocked spend, CAP-87 ML-DSA-44 guardian
│   └── src/test.rs            # 5 unit tests using real fips204 ML-DSA-44 keys & forged-sig panics
├── scripts/
│   └── verify-testnet.mjs     # Live 7-tx Protocol 30 E2E verifier (@stellar/stellar-sdk 17.4 + @noble/post-quantum)
└── web/                       # Next.js 16 + React 19 + Tailwind CSS 4 Treasury Console
    ├── src/lib/quantumVault.ts
    └── src/components/VaultConsole.tsx
```

### Canonical ML-DSA-44 Signing Format (Rust ↔ TypeScript Parity)
- **Domain Separation Context:** `quantum-vault:v1:testnet`
- **`pq_freeze_and_cancel`:** `b"FREEZE:" || vault_id (u64 BE) || withdrawal_id (u64 BE) || pq_nonce (u64 BE)`
- **`pq_approve_withdrawal`:** `b"APPROVE:" || vault_id (u64 BE) || withdrawal_id (u64 BE) || pq_nonce (u64 BE)`
- **`pq_unfreeze_and_rotate`:** `b"ROTATE:" || vault_id (u64 BE) || pq_nonce (u64 BE) || new_owner_strkey (56 ASCII bytes)`

---

## How to Run

### 1. Start the Web App (Single Command)
No secrets are required — defaults point to our live Stellar Testnet Protocol 30 deployment (`web/.env.example` documents optional overrides).

```bash
cd web && npm install && npm run dev
```

Open `http://localhost:3000` and click **Launch 1-Click Testnet Sandbox** (automatically funds real Testnet keys via Friendbot, generates a live ML-DSA-44 key in your browser, creates a Vault + `W...` Envelope, and walks you through simulating a hot-key attack and defeating it on-chain). You can also connect **Freighter / Varial** on Testnet or click **Inspect Live Vault #1**.

### 2. Run Smart Contract Unit Tests & Build WASM
Requires Rust (`wasm32v1-none` target) and Stellar CLI `30.0.1`:

```bash
cargo test
stellar contract build
```

### 3. Run the Live Testnet E2E Script
Executes all 7 live Protocol 30 transactions against Testnet and prints Stellar Expert links:

```bash
cd scripts && npm install && node verify-testnet.mjs
```

---

## Honest Scope & Notes
- Deployed and tested on **Stellar Testnet** (Protocol 30 "Bell") using the Testnet native XLM SAC (`CDLZ...CYSC`). Any Stellar Asset Contract (including USDC) is supported via the `token` parameter in `create_vault`.
- In **1-Click Testnet Sandbox** mode, ephemeral Testnet keys and the demo ML-DSA-44 secret key are stored in browser `localStorage` strictly for frictionless Testnet evaluation (never use sandbox keys on Mainnet).
- License: MIT.
