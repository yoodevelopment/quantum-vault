<p align="center">
  <img src="assets/banner.png" alt="QuantumVault — Post-Quantum Treasury on Stellar Protocol 30" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/yoodevelopment/quantum-vault/actions/workflows/ci.yml">
    <img src="https://github.com/yoodevelopment/quantum-vault/actions/workflows/ci.yml/badge.svg" alt="QuantumVault CI" />
  </a>
  <a href="https://quantum-vault-nine.vercel.app">
    <img src="https://img.shields.io/badge/Live%20Demo-quantum--vault--nine.vercel.app-10B981?style=flat" alt="Live Demo" />
  </a>
  <a href="https://lab.stellar.org/r/testnet/contract/CAZNS5YB7LZ4KV43UVOE3L2432GO43Q3W576LG5RXWWH2IAFFJPTEBFH">
    <img src="https://img.shields.io/badge/Stellar%20Protocol%2030-CAP--84%20%2B%20CAP--87-18181B?style=flat" alt="Stellar Protocol 30" />
  </a>
</p>

# QuantumVault — Post-Quantum Treasury & Muxed Envelopes on Stellar Protocol 30 ("Bell")

> **Live Production Console (v0.3):** **[https://quantum-vault-nine.vercel.app](https://quantum-vault-nine.vercel.app)** *(Click **Launch 1-Click Testnet Sandbox** — zero wallet extension required!)*  
> **63-Second 1080p HD Live Testnet Demo Video:** **[Watch / Download `QuantumVault_Demo.mp4`](https://github.com/yoodevelopment/quantum-vault/raw/main/assets/QuantumVault_Demo.mp4)**  
> **Built for Stellar Hacks: Full Orbit (December 2026).**  
> A multi-envelope corporate treasury on Stellar Protocol 30 that survives both **compromised hot keys** and **future quantum attacks** by combining **CAP-84 `W...` Muxed Contract Addresses**, **PQ-locked per-envelope spend caps with timelock interception**, **CAP-87 native on-chain NIST FIPS 204 `ML-DSA-44` emergency recovery**, an **Air-Gapped Cold Signer / Permissionless Relayer**, and **live Protocol 30 CPU & fee telemetry**.

---

## Live On-Chain Verification (Stellar Testnet · Protocol 30)

- **Contract ID (16 exported functions, 24.5 KB optimized WASM):** `CAZNS5YB7LZ4KV43UVOE3L2432GO43Q3W576LG5RXWWH2IAFFJPTEBFH`  
  [Inspect on Stellar Lab](https://lab.stellar.org/r/testnet/contract/CAZNS5YB7LZ4KV43UVOE3L2432GO43Q3W576LG5RXWWH2IAFFJPTEBFH)
- **Native XLM SAC (Testnet):** `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` *(supports any Stellar Asset Contract, including USDC/EURC SACs)*
- **Verified CAP-84 `W...` Muxed Contract Address (Envelope #1):**  
  `WAZNS5YB7LZ4KV43UVOE3L2432GO43Q3W576LG5RXWWH2IAFFJPTEAAAAAAAAAAAAG4QK`

### Verified End-to-End Testnet Transaction Proofs (9/9 Live + Negative Forgery Proof)
| Step | Action | Protocol 30 Feature | Live Stellar Expert Proof |
| :--- | :--- | :--- | :--- |
| 1 | `create_vault` (1,312-byte ML-DSA-44 guardian pk) | Protocol 30 / CAP-87 | [`6945f672...`](https://stellar.expert/explorer/testnet/tx/6945f67253a2e03c5163f093e5c06b3004637f2106ee974845b8c2c34942814f) |
| 2 | `create_envelope` ("Cloud Infra", 50 XLM cap) | CAP-84 Envelope ID | [`cd6b5a2c...`](https://stellar.expert/explorer/testnet/tx/cd6b5a2c759b50cf001f13fb3015863c20efa1c502e0c99c6f6363b1f36483ea) |
| 3 | `deposit_muxed` (250 XLM routed via `W...` address) | **CAP-84 (`W...` Muxed Contract)** | [`f4c0027f...`](https://stellar.expert/explorer/testnet/tx/f4c0027fe0845789a5020cdbb97fa57bdea707e13aee6d3adce37ed8110abd0c) |
| 4 | `spend` (20 XLM <= 50 XLM cap → instant transfer) | Instant Envelope Spend | [`51b3c07d...`](https://stellar.expert/explorer/testnet/tx/51b3c07d59e8cce596751043c75f5ebadbcb6a59d711660fe32d7c85349263f8) |
| 5 | `pq_update_limit` (50 → 60 XLM cap via ML-DSA-44) | **CAP-87 PQ-Locked Policy** | [`93b420b9...`](https://stellar.expert/explorer/testnet/tx/93b420b99cafd00805288ac8c28e03c02457016801985b06040481604b1138e0) |
| 6 | `spend` **Simulated Hot-Key Attack** (150 XLM > 60 cap) | **Timelock Interception (`Queued`)** | [`b4771a41...`](https://stellar.expert/explorer/testnet/tx/b4771a413624a7812a1bba1ca75ee7f5b45b45d5b02f950d710d4f547d886ced) |
| 6b | **1-Bit Forged ML-DSA-44 Signature Simulation** | **Rejected by `ml_dsa_44_verify`** | Verified via live RPC simulation & UI Proof Lab |
| 7 | `pq_freeze_and_cancel` (2,420-byte ML-DSA-44 sig, nonce=1) | **CAP-87 Emergency Kill-Switch** | [`dfdb6a62...`](https://stellar.expert/explorer/testnet/tx/dfdb6a622170bbf14aa8ddd0b5d841de9ca3e09f6be8cf50ce8f325604b75d4d) |
| 8 | `pq_unfreeze_and_rotate` (ML-DSA-44 nonce=2 owner rotation) | **CAP-87 Post-Quantum Recovery** | [`4e73c43b...`](https://stellar.expert/explorer/testnet/tx/4e73c43b285f2318455861d7d293273dfdf81e6b5b95b66acc3e5e69407bfd0d) |
| 9 | `pq_emergency_freeze_vault` (ML-DSA-44 nonce=3 panic lock) | **CAP-87 Proactive Panic Freeze** | [`b5a8a0e4...`](https://stellar.expert/explorer/testnet/tx/b5a8a0e41a2587f68c9d494805a150bf98caa6b858885ee2da35ac02eb6e57cf) |

---

## Why QuantumVault? (Problem, Security Model & Market Fit)

Crypto teams, DAOs, and Stellar Anchors face two real treasury threats:
1. **Hot-Key Compromise Today:** Operational wallets on developer laptops or payment servers leak constantly — once an Ed25519 hot key leaks, an entire treasury can be drained in one ledger.
2. **Post-Quantum Risk Tomorrow:** Traditional elliptic-curve keys (`Ed25519`) are exposed to future quantum forging ("harvest now, break later").

### Who Uses QuantumVault & Why Stellar Protocol 30 Wins
| Customer Segment | Operational Pain Today | How QuantumVault Solves It on Stellar Protocol 30 |
| :--- | :--- | :--- |
| **Stellar Anchors & Payment Ramps** | Separate hot wallets per corridor/department cause messy accounting & single-key drain risk. | **CAP-84 `W...` Muxed Envelopes** partition one SAC treasury into deterministic per-department deposit addresses with zero extra contract deployments. |
| **DAOs & Protocol Treasuries** | Multisigs slow down routine payments, while single-sig ops wallets risk total loss. | Routine ops settle **instantly** below each envelope's cap; anomalous drains hit an on-chain **timelock** where only the **CAP-87 ML-DSA-44** guardian can cancel, adjust caps, or rotate ownership. |
| **Global Dev Teams & Payroll Ops** | High EVM gas makes granular timelocks + post-quantum verification prohibitive. | Stellar's native **CAP-87 `ml_dsa_44_verify`** host function executes NIST FIPS 204 lattice verification in fractions of a cent — measurable live inside our Console telemetry. |

Read the complete security specification in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

---

## Architecture

<p align="center">
  <img src="assets/architecture.png" alt="QuantumVault On-Chain Defense Architecture" width="100%" />
</p>

```text
quantum-vault/
├── .github/workflows/ci.yml   # Automated CI: Rust (15 tests), SDK (5 tests), Web build/lint
├── contracts/quantum-vault/   # Soroban Rust smart contract (soroban-sdk 30.0.0, 24.5 KB WASM)
│   ├── src/types.rs           # VaultConfig, Envelope, PendingWithdrawal, 12 typed #[contractevent]s
│   ├── src/lib.rs             # 16 exported functions: CAP-84 deposit_muxed, timelock, CAP-87 ML-DSA-44
│   └── src/test.rs            # 15 Rust unit tests (FIPS 204, cross-vault replay, domain ctx, boundaries)
├── docs/
│   └── THREAT_MODEL.md        # Threat matrix, canonical CAP-87 byte layouts & air-gapped spec
├── sdk/                       # Reusable @quantum-vault/sdk + Air-Gapped Offline CLI
│   ├── index.mjs / index.d.ts # CAP-84 W... encoder/decoder + all 6 CAP-87 payload builders + hex signer
│   ├── cli.mjs                # inspect, encode, decode, keygen --out, offline sign, live RPC benchmark
│   └── test.mjs               # 5 Node unit tests (node --test)
├── scripts/
│   └── verify-testnet.mjs     # Live 9-tx + negative-proof Protocol 30 Testnet E2E verifier
└── web/                       # Next.js 16 + React 19 + Tailwind CSS 4 Treasury Console (v0.3)
    ├── src/lib/quantumVault.ts
    └── src/components/VaultConsole.tsx
```

### Key Interactive Features in the Web Console (`web/`)
- **1-Click Live Testnet Sandbox:** Zero extension needed — funds 3 real Testnet accounts via Friendbot, generates a live 1,312-byte ML-DSA-44 keypair in-browser, deploys your own Vault + `W...` Envelope, and guides you through all 5 Attack-Defense steps with real Stellar Expert links.
- **Air-Gapped Cold Signer & Permissionless Relayer:** Export your guardian bundle (`guardian.json`), inspect the canonical CAP-87 payload hex, sign completely offline via `node sdk/cli.mjs sign` (or local FIPS 204 simulator), verify locally, and broadcast permissionlessly on-chain.
- **Live Protocol 30 Host-Function Telemetry:** Every transaction extracts exact Soroban RPC simulation `CPU instructions`, `minResourceFee (XLM)`, and client-side NIST FIPS 204 signing latency (`ms`), comparing CAP-84 vs CAP-87 live inside the Guardian card and Audit Feed.
- **Live Cryptographic Proof Lab:** Click **Test Forged Sig** to flip 1 bit in a real 2,420-byte ML-DSA-44 signature and watch Stellar Protocol 30 RPC reject it (`HostError: Error(Crypto, InvalidInput)`).
- **CAP-84 `W...` Live StrKey Decoder + SDK/CLI Drawer + Freighter / Varial Wallet Mode + Compliance Audit JSON Export.**

---

## How to Run

### 1. Start the Web App (Single Command)
No secrets required — defaults point to our live Stellar Testnet Protocol 30 contract:

```bash
cd web && npm install && npm run dev
```

Open `http://localhost:3000` and click **Launch 1-Click Testnet Sandbox** (or **Inspect On-Chain** on Vault `#1`).

### 2. Run Smart Contract Tests & Build WASM (15 Unit Tests, 0 Warnings)
Requires Rust (`wasm32v1-none` target) and Stellar CLI `30.0.1`:

```bash
cargo test
stellar contract build
```

### 3. Run Reusable SDK Unit Tests, Air-Gapped Offline Signer & Live Benchmark CLI
```bash
cd sdk && npm install && npm test

# Inspect live on-chain Vault #1 & benchmark Protocol 30 RPC CPU/fees
node cli.mjs inspect 1
node cli.mjs benchmark 1

# Encode / decode CAP-84 W... Muxed Contract Addresses
node cli.mjs encode 1
node cli.mjs decode WAZNS5YB7LZ4KV43UVOE3L2432GO43Q3W576LG5RXWWH2IAFFJPTEAAAAAAAAAAAAG4QK

# Air-gapped offline ML-DSA-44 key generation & signing (zero network calls)
node cli.mjs keygen --out guardian.json
node cli.mjs sign <payload_hex> --keyfile guardian.json
```

### 4. Run the Live 9-Transaction Testnet E2E Verifier
```bash
cd scripts && npm install && node verify-testnet.mjs
```

---

## Honest Scope & Notes
- Deployed and verified on **Stellar Testnet** (Protocol 30 "Bell") using the Testnet native XLM SAC (`CDLZ...CYSC`). Any Stellar Asset Contract (e.g., USDC SAC) is supported via `create_vault`'s `token` parameter.
- In **1-Click Testnet Sandbox** mode, ephemeral Testnet keys and the demo ML-DSA-44 secret key are kept in browser `localStorage` purely for zero-friction Testnet evaluation. For production security separation, use the **Air-Gapped Cold Signer** (`sdk/cli.mjs keygen --out` + `sdk/cli.mjs sign`) and permissionless relay flow.
- License: MIT.
