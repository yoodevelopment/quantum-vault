# AGENTS.md — QuantumVault (Stellar Protocol 30)

Quick verification & runbook for automated reviewers and coding agents.

## Environment
- **Network:** Stellar Testnet (`https://soroban-testnet.stellar.org`, Protocol 30 "Bell")
- **Deployed Contract ID:** `CAQ7S33V43NEZYG6ZW24NZKIW7PMZPGWTF5TSBKUVZYBEWITXKYUY4VN`
- **Native XLM SAC (Testnet):** `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- **Required Env Vars:** None required for local demo (defaults are baked in; optional overrides in `web/.env.example`).

## Single-Command Start (Web Demo)
```bash
cd web && npm install && npm run dev
```
Then open `http://localhost:3000` and click **Launch 1-Click Testnet Sandbox** (or **Inspect Live Vault #1** for instant read-only inspection of verified on-chain state).

## Verification Commands
```bash
# 1. Rust smart contract unit tests (includes real FIPS 204 ML-DSA-44 verification & negative tests)
cargo test

# 2. Optimize & build Soroban Protocol 30 WASM
stellar contract build

# 3. Live 7-transaction end-to-end verification on Stellar Testnet
cd scripts && npm install && node verify-testnet.mjs

# 4. Web TypeScript, production build & lint
cd web && npx tsc --noEmit && npm run build && npm run lint
```
