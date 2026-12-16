#!/usr/bin/env node
import {
  Contract,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";
import {
  DEFAULT_TESTNET_CONTRACT_ID,
  PQ_CONTEXT_LABEL,
  decodeMuxedContractAddress,
  encodeMuxedContractAddress,
  generateMlDsa44Keypair,
} from "./index.mjs";

const RPC_URL =
  process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const CONTRACT_ID =
  process.env.QUANTUM_VAULT_CONTRACT_ID || DEFAULT_TESTNET_CONTRACT_ID;
const ANCHOR_ACCOUNT =
  "GBZRSPDBL3W5TXPWQSPBPBHY5MW7SLMTSQQNK5PAT3ZMD6DTQ62XLB32";

function usage() {
  console.log(`QuantumVault CLI (Stellar Protocol 30 "Bell")

Usage:
  node sdk/cli.mjs inspect <vault_id>       Fetch live on-chain vault, CAP-84 W... envelopes & withdrawals
  node sdk/cli.mjs encode <envelope_id>     Encode a CAP-84 W... Muxed Contract Address
  node sdk/cli.mjs decode <W...address>     Decode a CAP-84 W... address into C... contract + u64 ID
  node sdk/cli.mjs keygen                   Generate a NIST FIPS 204 ML-DSA-44 guardian keypair`);
}

function fmtXlm(stroops) {
  return (Number(BigInt(stroops)) / 1e7).toLocaleString("en-US", {
    maximumFractionDigits: 7,
  });
}

async function simRead(server, contract, account, method, args) {
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error);
  }
  return sim.result?.retval ? scValToNative(sim.result.retval) : null;
}

async function cmdInspect(idArg) {
  const vaultId = BigInt(idArg || "1");
  const server = new rpc.Server(RPC_URL);
  const contract = new Contract(CONTRACT_ID);
  const account = await server.getAccount(ANCHOR_ACCOUNT);
  const arg = [nativeToScVal(vaultId, { type: "u64" })];

  const [vault, envelopes, withdrawals] = await Promise.all([
    simRead(server, contract, account, "get_vault", arg),
    simRead(server, contract, account, "get_vault_envelopes", arg),
    simRead(server, contract, account, "get_vault_withdrawals", arg),
  ]);

  const pkHex = Buffer.from(vault.pq_public_key).toString("hex");
  console.log(`\n=== QuantumVault #${vault.id} (Stellar Testnet Protocol 30) ===`);
  console.log(`Contract:    ${CONTRACT_ID}`);
  console.log(`Status:      ${vault.frozen ? "FROZEN (ML-DSA-44)" : "ACTIVE"}`);
  console.log(`Hot Owner:   ${vault.owner}`);
  console.log(`Timelock:    ${vault.timelock_secs}s`);
  console.log(`PQ Nonce:    #${vault.pq_nonce}`);
  console.log(`ML-DSA-44:   0x${pkHex.slice(0, 32)}...${pkHex.slice(-16)} (${vault.pq_public_key.length} bytes)`);
  console.log(`Context:     ${PQ_CONTEXT_LABEL}`);

  console.log(`\n--- CAP-84 Muxed Envelopes (${envelopes.length}) ---`);
  for (const e of envelopes) {
    const w = encodeMuxedContractAddress(e.id, CONTRACT_ID);
    console.log(
      `  #${e.id} "${e.label}" | Balance: ${fmtXlm(e.balance)} XLM | Cap: ${fmtXlm(e.spend_limit)} XLM | Spent: ${fmtXlm(e.total_spent)} XLM`
    );
    console.log(`      W-Address: ${w}`);
  }

  console.log(`\n--- Timelock Withdrawals (${withdrawals.length}) ---`);
  for (const w of withdrawals) {
    console.log(
      `  #${w.id} Env #${w.envelope_id} | ${fmtXlm(w.amount)} XLM -> ${w.to} | status=${w.status}`
    );
  }
  console.log("");
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (!cmd || cmd === "-h" || cmd === "--help") {
    usage();
    return;
  }
  if (cmd === "inspect") {
    await cmdInspect(arg);
    return;
  }
  if (cmd === "encode") {
    if (!arg) throw new Error("Missing <envelope_id>");
    const w = encodeMuxedContractAddress(BigInt(arg), CONTRACT_ID);
    console.log(`Contract:    ${CONTRACT_ID}`);
    console.log(`Envelope ID: ${arg}`);
    console.log(`W-Address:   ${w}`);
    return;
  }
  if (cmd === "decode") {
    if (!arg) throw new Error("Missing <W...address>");
    const decoded = decodeMuxedContractAddress(arg);
    console.log(`W-Address:   ${arg}`);
    console.log(`Contract:    ${decoded.contractId}`);
    console.log(`Envelope ID: ${decoded.envelopeId}`);
    return;
  }
  if (cmd === "keygen") {
    const { publicKey, secretKey } = generateMlDsa44Keypair();
    const pkHex = Buffer.from(publicKey).toString("hex");
    console.log(`Algorithm:   ML-DSA-44 (NIST FIPS 204 / Stellar CAP-87)`);
    console.log(`Context:     ${PQ_CONTEXT_LABEL}`);
    console.log(`Public Key:  ${publicKey.length} bytes (0x${pkHex.slice(0, 32)}...${pkHex.slice(-16)})`);
    console.log(`Secret Key:  ${secretKey.length} bytes (keep offline)`);
    return;
  }
  usage();
}

main().catch((err) => {
  console.error("Error:", err.message || err);
  process.exit(1);
});
