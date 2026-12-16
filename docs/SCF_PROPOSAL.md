# QuantumVault — Stellar Community Fund (SCF) Mainnet & Ecosystem Roadmap

> Prepared alongside **QuantumVault v1.0** for **Stellar Hacks: Full Orbit (December 2026)** and future **Stellar Community Fund (SCF Build Award)** submission.

---

## 1. Executive Summary
**QuantumVault** brings institutional-grade **post-quantum treasury protection** and **single-contract budget partitioning** to Stellar Protocol 30 ("Bell"). By combining **CAP-84 `W...` Muxed Contract Addresses**, **PQ-locked per-envelope spend caps**, and **CAP-87 M-of-N NIST FIPS 204 ML-DSA (44 / 65 / 87) guardian quorums**, QuantumVault eliminates the single biggest operational vulnerability for Stellar DAOs, Anchors, and global payment teams: **hot-key compromise today** and **quantum key forgery tomorrow**.

---

## 2. Target Ecosystem Users & Demand
1. **Stellar Anchors & Payment Ramps:** Manage dozens of currency corridors (USDC, EURC, PYUSD, XLM) inside one audited contract using deterministic `W...` deposit addresses while capping hot operational exposure per corridor.
2. **Protocol & DAO Treasuries:** Replace slow day-to-day multisigs with instant capped envelope spends backed by an air-gapped **2-of-3 ML-DSA-65 (CNSA 2.0)** board kill-switch and 24/7 Watchtower alerts.
3. **Global Remote Engineering & Payroll Teams:** Automate contractor/cloud payouts below envelope limits with sub-cent Stellar fees and automatic timelock interception on anomalous outflows.

---

## 3. Mainnet Launch Milestones (Post-Hackathon SCF Build Plan)

| Milestone | Scope & Deliverables | Target Timeline | Verification Criteria |
| :--- | :--- | :--- | :--- |
| **M1 — Security Audit & Formal Verification** | External Soroban smart contract audit of `QuantumVaultContract` (CAP-84 + CAP-87 M-of-N quorum), invariant fuzzing, and Mainnet SAC compatibility suite (USDC, EURC, XLM). | Weeks 1–4 | Published third-party audit report, 0 critical/high findings. |
| **M2 — Multi-Asset Mainnet Deployment & Production Watchtower** | Deploy audited contract to Stellar Mainnet (`quantum-vault:v1:mainnet` context); launch hosted Watchtower alert relay (Telegram, Slack, PagerDuty webhooks) + hardware/air-gapped QR signer companion. | Weeks 5–8 | Live Mainnet contract ID, 3+ pilot treasuries onboarded, real-time Watchtower SLA. |
| **M3 — Ecosystem SDK & Smart Account Interop** | Publish `@quantum-vault/sdk` & CLI to npm, integrate Stellar Smart Account Kit (`__check_auth` delegation), and release Anchor/DAO onboarding templates. | Weeks 9–12 | Public npm package, integration docs, active Mainnet treasury volume. |

---

## 4. Open-Source & Security Commitment
- **License:** 100% MIT open-source (`https://github.com/yoodevelopment/quantum-vault`).
- **Continuous Verification:** Automated GitHub Actions CI covering all Soroban Rust contract tests, `@quantum-vault/sdk` unit tests, and Next.js console production builds.
