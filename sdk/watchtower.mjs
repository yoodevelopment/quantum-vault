#!/usr/bin/env node
/**
 * QuantumVault Live Watchtower — Real-Time Stellar Protocol 30 Event Monitor
 *
 * Streams live Soroban `#[contractevent]` emissions (`WithdrawalQueued`, `PqFreezeCancelled`,
 * `MuxedDeposited`, `VaultCreated`) via `rpc.Server.getEvents`.
 * When an anomalous `WithdrawalQueued` timelock event is detected, Watchtower prints
 * the exact canonical CAP-87 `FREEZE:` payload hex & offline CLI command and optionally
 * dispatches an alert to Telegram / Slack / Discord webhooks.
 *
 * Usage:
 *   node sdk/watchtower.mjs [--once] [--lookback 1200]
 *   ALERT_WEBHOOK_URL=https://... node sdk/watchtower.mjs
 */
import { Contract, Networks, TransactionBuilder, nativeToScVal, rpc, scValToNative } from "@stellar/stellar-sdk";
import { DEFAULT_TESTNET_CONTRACT_ID, buildFreezeMessage } from "./index.mjs";

const RPC_URL = process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const CONTRACT_ID = process.env.QUANTUM_VAULT_CONTRACT_ID || DEFAULT_TESTNET_CONTRACT_ID;
const WEBHOOK_URL = process.env.ALERT_WEBHOOK_URL || "";
const ANCHOR_ACCOUNT = "GBZRSPDBL3W5TXPWQSPBPBHY5MW7SLMTSQQNK5PAT3ZMD6DTQ62XLB32";

const server = new rpc.Server(RPC_URL);
const contract = new Contract(CONTRACT_ID);

function fmtXlm(stroops) {
  return (Number(BigInt(stroops)) / 1e7).toLocaleString("en-US", { maximumFractionDigits: 4 });
}

async function fetchVaultNonce(vaultId) {
  try {
    const acc = await server.getAccount(ANCHOR_ACCOUNT);
    const tx = new TransactionBuilder(acc, { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(contract.call("get_vault", nativeToScVal(BigInt(vaultId), { type: "u64" })))
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationError(sim) && sim.result?.retval) {
      const v = scValToNative(sim.result.retval);
      return { pqNonce: Number(v.pq_nonce), pqAlg: Number(v.pq_algorithm), threshold: Number(v.pq_threshold) };
    }
  } catch {
    // ignore read error
  }
  return { pqNonce: 0, pqAlg: 44, threshold: 1 };
}

async function sendWebhook(text) {
  if (!WEBHOOK_URL) return;
  try {
    await fetch(WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: text, text }),
    });
  } catch (err) {
    console.warn("Webhook delivery warning:", err.message);
  }
}

async function pollEvents(startLedger, seenIds) {
  const res = await server.getEvents({
    startLedger,
    filters: [{ type: "contract", contractIds: [CONTRACT_ID] }],
    limit: 50,
  });

  for (const ev of res.events || []) {
    if (seenIds.has(ev.id)) continue;
    seenIds.add(ev.id);

    const topics = (ev.topic || []).map((t) => {
      try {
        return scValToNative(t);
      } catch {
        return String(t);
      }
    });
    let val = {};
    try {
      val = scValToNative(ev.value);
    } catch {
      val = {};
    }

    const eventName = String(topics[0] || "event");
    const vaultId = topics[1] !== undefined ? Number(topics[1]) : null;
    const ledger = ev.ledger;
    const closedAt = ev.ledgerClosedAt || "";

    if (eventName === "withdrawal_queued") {
      const wdId = Number(topics[2] ?? 0);
      const amountXlm = val.amount ? fmtXlm(val.amount) : "?";
      const { pqNonce, pqAlg, threshold } = vaultId ? await fetchVaultNonce(vaultId) : { pqNonce: 0, pqAlg: 44, threshold: 1 };
      const freezeHex = Buffer.from(buildFreezeMessage(vaultId ?? 1, wdId, pqNonce)).toString("hex");

      const alert = [
        `🚨 [WATCHTOWER ALERT] Ledger #${ledger} (${closedAt})`,
        `   Event:      WithdrawalQueued (Vault #${vaultId}, Withdrawal #${wdId})`,
        `   Amount:     ${amountXlm} XLM -> ${val.to ?? "unknown"}`,
        `   Action:     Sign ML-DSA-${pqAlg} (${threshold}-of-N quorum) FREEZE payload offline:`,
        `   CLI Cmd:    node sdk/cli.mjs sign ${freezeHex} --keyfile guardian.json`,
      ].join("\n");
      console.log("\n" + alert + "\n");
      await sendWebhook(alert);
    } else {
      console.log(
        `[Ledger #${ledger} | ${closedAt}] ${eventName} | vault=${vaultId ?? "-"} | tx=${ev.txHash?.slice(0, 14)}...`
      );
    }
  }

  return Number(res.latestLedger || startLedger);
}

async function main() {
  const args = process.argv.slice(2);
  const runOnce = args.includes("--once");
  const lbIdx = args.indexOf("--lookback");
  const lookback = lbIdx >= 0 ? Number(args[lbIdx + 1]) : 800;

  const latest = await server.getLatestLedger();
  let cursor = Math.max(1, latest.sequence - lookback);
  const seenIds = new Set();

  console.log(`=== QuantumVault Live Watchtower (Stellar Protocol 30) ===`);
  console.log(`Contract: ${CONTRACT_ID}`);
  console.log(`RPC:      ${RPC_URL}`);
  console.log(`Scanning from ledger #${cursor} (latest #${latest.sequence})...\n`);

  const nextLedger = await pollEvents(cursor, seenIds);
  if (runOnce) {
    console.log(`\nWatchtower scan complete (${seenIds.size} on-chain events decoded).`);
    return;
  }

  cursor = nextLedger;
  console.log(`\nStreaming new Stellar ledgers every 5s (Ctrl+C to stop)...`);
  while (true) {
    await new Promise((r) => setTimeout(r, 5000));
    try {
      cursor = await pollEvents(cursor, seenIds);
    } catch (err) {
      console.warn("Poll warning:", err.message);
    }
  }
}

main().catch((err) => {
  console.error("Watchtower error:", err.message || err);
  process.exit(1);
});
