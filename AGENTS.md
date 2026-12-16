# AGENTS.md — QuantumVault (Stellar Protocol 30 · v0.2)

Quick verification & runbook for automated reviewers and coding agents.

## Environment
- **Live Demo URL:** `https://quantum-vault-nine.vercel.app`
- **Network:** Stellar Testnet (`https://soroban-testnet.stellar.org`, Protocol 30 "Bell")
- **Deployed Contract ID (v0.2):** `CAZNS5YB7LZ4KV43UVOE3L2432GO43Q3W576LG5RXWWH2IAFFJPTEBFH`
- **Native XLM SAC (Testnet):** `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- **Required Env Vars:** None required for local demo (defaults point to live Testnet v0.2; optional overrides in `web/.env.example`).

## Single-Command Start (Web Demo)
```bash
cd web && npm install && npm run dev
```
Open `http://localhost:3000` and click **Launch 1-Click Testnet Sandbox** (or click **Inspect On-Chain** for Vault `#1`).

## Verification Commands
```bash
# 1. Rust smart contract unit tests (9 tests: real FIPS 204 ML-DSA-44, forged-sig & replay panics)
cargo test

# 2. Optimize & build Soroban Protocol 30 WASM (16 exported functions)
stellar contract build

# 3. Reusable @quantum-vault/sdk unit tests (3 tests: CAP-84 W... round-trip & ML-DSA-44)
cd sdk && npm install && npm test

# 4. Live 9-transaction + forged-signature Testnet E2E verifier
cd scripts && npm install && node verify-testnet.mjs

# 5. Web TypeScript, production build & ESLint
cd web && npx tsc --noEmit && npm run build && npm run lint
```
