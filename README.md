<p align="center">
  <img src="assets/banner.png" alt="QuantumVault v1.0 — Post-Quantum M-of-N Quorum Treasuries on Stellar Protocol 30" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/yoodevelopment/quantum-vault/actions/workflows/ci.yml">
    <img src="https://github.com/yoodevelopment/quantum-vault/actions/workflows/ci.yml/badge.svg" alt="QuantumVault CI" />
  </a>
  <a href="https://quantum-vault-nine.vercel.app">
    <img src="https://img.shields.io/badge/Live%20Demo-quantum--vault--nine.vercel.app-10B981?style=flat" alt="Live Demo" />
  </a>
  <a href="https://lab.stellar.org/r/testnet/contract/CBBCSICSATLGDPH7QPOXDACNRES2RN4NB6UGYULQWMFXJF4K2DRH7HUF">
    <img src="https://img.shields.io/badge/Stellar%20Protocol%2030-CAP--84%20%2B%20CAP--87%20(44%2F65%2F87)-18181B?style=flat" alt="Stellar Protocol 30" />
  </a>
</p>

# QuantumVault v1.0 — Post-Quantum M-of-N Treasury Vaults & Muxed Envelopes on Stellar Protocol 30 ("Bell")

> **Live Production Console (v1.0):** **[https://quantum-vault-nine.vercel.app](https://quantum-vault-nine.vercel.app)** *(Click **Launch 1-Click Testnet Sandbox** — no wallet extension required.)*  
> **1080p HD Live Testnet Demo Video (Narrated, 63s):** **[Watch / Download `QuantumVault_Demo.mp4`](https://github.com/yoodevelopment/quantum-vault/raw/main/assets/QuantumVault_Demo.mp4)**  
> **Built for Stellar Hacks: Full Orbit (December 2026).**  
> A multi-envelope treasury vault on Stellar Protocol 30 combining **CAP-84 `W...` Muxed Contract Addresses**, **PQ-locked spend caps with timelock interception + Live Watchtower RPC alerts**, **CAP-87 M-of-N NIST FIPS 204 ML-DSA-44 / ML-DSA-65 (CNSA 2.0) / ML-DSA-87 Guardian Quorums** with **zero-downtime live on-chain tier upgrades (`pq_rotate_guardians`)**, an **Air-Gapped Cold Signer / Permissionless Relayer**, and a **Live On-Chain Protocol 30 ML-DSA Benchmark Lab**.

---

## Live Empirical Stellar Protocol 30 (CAP-87) ML-DSA Benchmark

Measured directly on live `soroban-testnet.stellar.org` via `bench_verify_pq()` — reproducible in 1 click inside the Web Console (**PQ Benchmark**) or via `node sdk/cli.mjs benchmark`:

| NIST FIPS 204 Parameter Set | CAP-87 Host Function | PK / Sig Size | Client Sign | On-Chain Soroban CPU | Min Resource Fee |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **ML-DSA-44 (NIST L2)** | `ml_dsa_44_verify` | 1,312 B / 2,420 B | ~6.1 ms | **2.37M CPU** | **0.00154 XLM** |
| **ML-DSA-65 (NIST L3 · CNSA 2.0)** | `ml_dsa_65_verify` | 1,952 B / 3,309 B | ~6.6 ms | **3.43M CPU** | **0.00194 XLM** |
| **ML-DSA-87 (NIST L5 · Max PQ)** | `ml_dsa_87_verify` | 2,592 B / 4,627 B | ~8.7 ms | **5.16M CPU** | **0.00246 XLM** |
| **2-of-3 ML-DSA-65 Board Kill-Switch** | 2× `ml_dsa_65_verify` | 6,618 B total sigs | ~13 ms | **7.00M CPU** | **0.00328 XLM** |

---

## Live On-Chain Verification (Stellar Testnet · Protocol 30 · v1.0)

- **Contract ID (v1.0, 17 exported functions, 28.7 KB WASM):** `CBBCSICSATLGDPH7QPOXDACNRES2RN4NB6UGYULQWMFXJF4K2DRH7HUF`  
  [Inspect on Stellar Lab](https://lab.stellar.org/r/testnet/contract/CBBCSICSATLGDPH7QPOXDACNRES2RN4NB6UGYULQWMFXJF4K2DRH7HUF)
- **Native XLM SAC (Testnet):** `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` *(supports any Stellar Asset Contract, including USDC/EURC SACs)*
- **Verified CAP-84 `W...` Muxed Contract Address (Vault #1 · Envelope #1):**  
  `WBBCSICSATLGDPH7QPOXDACNRES2RN4NB6UGYULQWMFXJF4K2DRH6AAAAAAAAAAAAG5Z4`

### Verified Live Testnet Transaction Proofs (2-of-3 ML-DSA-65 CNSA 2.0 Quorum + ML-DSA-87 Sovereign)
| Step | Action | Protocol 30 Feature | Live Stellar Expert Proof |
| :--- | :--- | :--- | :--- |
| 1 | `create_vault` (**2-of-3 ML-DSA-65** CFO+CTO+Legal) | CAP-87 Multi-Guardian Quorum | [`aed15c24...`](https://stellar.expert/explorer/testnet/tx/aed15c24421afecb153d9049d0a71970c5741fc3a71a7df5064a4aaf8bded02c) |
| 2 | `create_envelope` ("Anchor Settlement", 50 XLM cap) | CAP-84 Envelope ID | [`36f97a7e...`](https://stellar.expert/explorer/testnet/tx/36f97a7e9b92ae7796457d854f4c3c7d9fe07555330cfcc9f1a7f1e04ee3fece) |
| 3 | `deposit_muxed` (250 XLM routed via `W...` · 1.35M CPU) | **CAP-84 (`W...` Muxed Contract)** | [`04af8056...`](https://stellar.expert/explorer/testnet/tx/04af8056e69a61654543f1832dc17c5ec43d2ff1624cc626c43755854676d390) |
| 4 | `spend` (20 XLM <= 50 cap → instant transfer) | Instant Envelope Spend | [`a8eb6040...`](https://stellar.expert/explorer/testnet/tx/a8eb6040511155dd26926e7c812d28b4488543e3d36608327015471def529d70) |
| 5 | `pq_update_limit` (**2-of-3 ML-DSA-65**, 6,618 B · 6.83M CPU) | **CAP-87 PQ-Locked Policy** | [`c53c4ac3...`](https://stellar.expert/explorer/testnet/tx/c53c4ac35be0541a32377ebcc71e4d832268935f75be6b60538829e43eb4a57b) |
| 6 | `spend` **Simulated Hot-Key Attack** (150 XLM > 60 cap) | **Timelock + Watchtower Alert** | [`7baca02c...`](https://stellar.expert/explorer/testnet/tx/7baca02c9df39c94c88d2c2ee1e6ac3a7f128436a92be64248733fbf10af287c) |
| 6b | **1-Bit Forged ML-DSA-65 Quorum Signature Proof** | **Rejected by `ml_dsa_65_verify`** | Verified live on Testnet RPC & Console Proof Lab |
| 7 | `pq_freeze_and_cancel` (**CFO+Legal ML-DSA-65** · 7.00M CPU) | **CAP-87 Quorum Kill-Switch** | [`18e1b1de...`](https://stellar.expert/explorer/testnet/tx/18e1b1deb5ffc2b060a945487e89b897c866e2e331bde706e08c2f7457733fa3) |
| 8 | `pq_unfreeze_and_rotate` (**CTO+Legal ML-DSA-65** · 6.66M CPU) | **CAP-87 Post-Quantum Recovery** | [`0affd087...`](https://stellar.expert/explorer/testnet/tx/0affd087271fa8a1ed4a67be429520f6312902c5bbb499bb1500e11916255d5d) |
| 9 | `create_vault` Vault #2 (**ML-DSA-87 NIST Level 5**) | **CAP-87 Max Quantum Tier** | [`24b9bcbe...`](https://stellar.expert/explorer/testnet/tx/24b9bcbec59432b3f336310fb2ada80a72ffdbc6f73fcf5324e6f82b59b2bcdf) |
| 10 | `pq_rotate_guardians` (**ML-DSA-44 → 2-of-3 ML-DSA-65**) | **CAP-87 Zero-Downtime Tier Upgrade** | [`1344fea2...`](https://stellar.expert/explorer/testnet/tx/1344fea23d01b362131359dcfe4156e4d9d1be4e2865d0c826e6b2f4b68a5c43) |

---

## Architecture & Repository Layout

<p align="center">
  <img src="assets/architecture.png" alt="QuantumVault v1.0 On-Chain Defense Architecture" width="100%" />
</p>

```text
quantum-vault/
├── .github/workflows/ci.yml   # Automated CI: Rust (18 tests), SDK (5 tests), Web build/lint
├── contracts/quantum-vault/   # Soroban Rust smart contract (soroban-sdk 30.0.0, 28.7 KB WASM)
│   ├── src/types.rs           # PqAlgorithm (44/65/87), GuardianProof, 12 typed #[contractevent]s
│   ├── src/lib.rs             # 17 exported fns: CAP-84 deposit_muxed, M-of-N CAP-87, bench_verify_pq
│   └── src/test.rs            # 18 Rust unit tests (44/65/87, 2-of-3 quorum, dup/replay/ctx/tier-upgrade)
├── docs/
│   ├── THREAT_MODEL.md        # Cryptographic threat matrix, benchmarks & canonical byte layouts
│   └── SCF_PROPOSAL.md        # Mainnet audit & Stellar Community Fund (SCF) roadmap
├── sdk/                       # Reusable @quantum-vault/sdk + Air-Gapped CLI + Live Watchtower
│   ├── index.mjs / index.d.ts # CAP-84 W... encoder/decoder + ML-DSA-44/65/87 payload builders & signers
│   ├── cli.mjs                # inspect, encode, decode, keygen --alg 44|65|87, offline sign, benchmark
│   ├── watchtower.mjs         # Real-time Soroban getEvents monitor + Telegram/Slack webhook alerts
│   └── test.mjs               # 5 Node unit tests covering all 3 FIPS 204 tiers
├── scripts/
│   └── verify-testnet.mjs     # Live Testnet E2E verifier (2-of-3 ML-DSA-65 + ML-DSA-87 + benchmark)
└── web/                       # Next.js 16 + React 19 + Tailwind CSS 4 Treasury Console (v1.0)
```

---

## How to Run

### 1. Start the Web Console (Single Command)
```bash
cd web && npm install && npm run dev
```
Open `http://localhost:3000` → pick **`ML-DSA-65 · 2-of-3 Quorum`** (or **`ML-DSA-44`** / **`ML-DSA-87`**) → click **Launch 1-Click Testnet Sandbox** (or click **Benchmark ML-DSA-44/65/87** / **Inspect On-Chain** on Vault `#1`).

### 2. Run Smart Contract Tests & Build WASM (18 Unit Tests, 0 Warnings)
```bash
cargo test
stellar contract build
```

### 3. Run SDK Tests, Live 3-Tier Benchmark, Air-Gapped Signer & Live Watchtower
```bash
cd sdk && npm install && npm test

# Run live empirical Protocol 30 benchmark across ML-DSA-44, 65, and 87
node cli.mjs benchmark

# Inspect live on-chain Vault #1 (2-of-3 ML-DSA-65 Quorum)
node cli.mjs inspect 1

# Stream live Soroban contract events & WithdrawalQueued timelock alerts
node watchtower.mjs --once --lookback 200

# Air-gapped offline ML-DSA-65 key generation & signing (zero network calls)
node cli.mjs keygen --alg 65 --out cfo-guardian.json
node cli.mjs sign <payload_hex> --keyfile cfo-guardian.json
```

---

## Security Scope, Known Limitations & Mainnet Roadmap
Read our cryptographic threat model — including **Section 5: Known Limitations & v1.1 Mainnet Audit Scope** (per-tx vs. rolling velocity caps, CAP-84 `deposit_muxed` vs. raw SAC transfers, contract-ID preimage binding, and pagination) — in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md), and our post-hackathon **Stellar Community Fund (SCF)** roadmap in [docs/SCF_PROPOSAL.md](docs/SCF_PROPOSAL.md).

- **Testnet Scope:** Deployed and verified on **Stellar Testnet** (Protocol 30 "Bell") using the Testnet native XLM SAC (`CDLZ...CYSC`); `create_vault` accepts any Stellar Asset Contract (`USDC`, `EURC`, `PYUSD`). In 1-Click Sandbox mode, ephemeral keys stay in browser `localStorage` strictly for Testnet evaluation; production deployments use the **Air-Gapped Cold Signer (`sdk/cli.mjs sign`)** and **Watchtower (`sdk/watchtower.mjs`)**.
- **License:** MIT.
