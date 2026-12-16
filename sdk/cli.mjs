#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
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
  signPayloadHex,
  verifyPayloadHex,
} from "./index.mjs";

const RPC_URL =
  process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const CONTRACT_ID =
  process.env.QUANTUM_VAULT_CONTRACT_ID || DEFAULT_TESTNET_CONTRACT_ID;
const ANCHOR_ACCOUNT =
  "GBZRSPDBL3W5TXPWQSPBPBHY5MW7SLMTSQQNK5PAT3ZMD6DTQ62XLB32";

function usage() {
  console.log(`QuantumVault CLI v0.3 (Stellar Protocol 30 "Bell")

Usage:
  node sdk/cli.mjs inspect <vault_id>                       Fetch live on-chain vault, CAP-84 W... envelopes & withdrawals
  node sdk/cli.mjs encode <envelope_id>                     Encode a CAP-84 W... Muxed Contract Address
  node sdk/cli.mjs decode <W...address>                     Decode a CAP-84 W... address into C... contract + u64 ID
  node sdk/cli.mjs keygen [--out guardian.json]             Generate an offline NIST FIPS 204 ML-DSA-44 guardian keypair
  node sdk/cli.mjs sign <payload_hex> --keyfile <file>      Air-gapped offline ML-DSA-44 signing (returns 2,420 B hex sig)
  node sdk/cli.mjs sign <payload_hex> --secret <sk_hex>     Air-gapped offline ML-DSA-44 signing with raw secret key hex
  node sdk/cli.mjs benchmark [vault_id]                     Measure live Protocol 30 Soroban CPU & fee telemetry via RPC`);
}

function fmtXlm(stroops) {
  return (Number(BigInt(stroops)) / 1e7).toLocaleString("en-US", {
    maximumFractionDigits: 7,
  });
}

function extractSimMetrics(sim) {
  const built = sim.transactionData?.build?.();
  const res = built?.resources ?? {};
  const instructions = Number(res.instructions ?? 0);
  const diskReadBytes = Number(res.disk_read_bytes ?? res.diskReadBytes ?? 0);
  const writeBytes = Number(res.write_bytes ?? res.writeBytes ?? 0);
  const minResourceFeeStroops = Number(sim.minResourceFee ?? built?.resource_fee ?? 0);
  return {
    instructions,
    diskReadBytes,
    writeBytes,
    minResourceFeeStroops,
    minResourceFeeXlm: (minResourceFeeStroops / 1e7).toFixed(6),
  };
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
  return {
    value: sim.result?.retval ? scValToNative(sim.result.retval) : null,
    metrics: extractSimMetrics(sim),
  };
}

async function cmdInspect(idArg) {
  const vaultId = BigInt(idArg || "1");
  const server = new rpc.Server(RPC_URL);
  const contract = new Contract(CONTRACT_ID);
  const account = await server.getAccount(ANCHOR_ACCOUNT);
  const arg = [nativeToScVal(vaultId, { type: "u64" })];

  const [vaultRes, envelopesRes, withdrawalsRes] = await Promise.all([
    simRead(server, contract, account, "get_vault", arg),
    simRead(server, contract, account, "get_vault_envelopes", arg),
    simRead(server, contract, account, "get_vault_withdrawals", arg),
  ]);

  const vault = vaultRes.value;
  const envelopes = envelopesRes.value;
  const withdrawals = withdrawalsRes.value;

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

function cmdKeygen(args) {
  const outIdx = args.indexOf("--out");
  const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
  const t0 = performance.now();
  const { publicKey, secretKey } = generateMlDsa44Keypair();
  const elapsedMs = (performance.now() - t0).toFixed(2);
  const pkHex = Buffer.from(publicKey).toString("hex");
  const skHex = Buffer.from(secretKey).toString("hex");

  console.log(`Algorithm:   ML-DSA-44 (NIST FIPS 204 / Stellar CAP-87)`);
  console.log(`Context:     ${PQ_CONTEXT_LABEL}`);
  console.log(`Keygen Time: ${elapsedMs} ms`);
  console.log(`Public Key:  ${publicKey.length} bytes (0x${pkHex.slice(0, 32)}...${pkHex.slice(-16)})`);
  console.log(`Secret Key:  ${secretKey.length} bytes (keep offline / air-gapped)`);

  if (outFile) {
    const bundle = {
      format: "quantum-vault-guardian-v1",
      algorithm: "ML-DSA-44 (NIST FIPS 204)",
      domainContext: PQ_CONTEXT_LABEL,
      createdAt: new Date().toISOString(),
      pqPublicKeyHex: pkHex,
      pqSecretKeyHex: skHex,
    };
    writeFileSync(outFile, JSON.stringify(bundle, null, 2), "utf8");
    console.log(`Saved offline guardian bundle -> ${outFile}`);
  }
}

function cmdSign(args) {
  const payloadHex = args[0];
  if (!payloadHex) {
    throw new Error("Missing <payload_hex>. Copy the canonical payload hex from the QuantumVault Console.");
  }
  let secretKeyHex = null;
  let publicKeyHex = null;

  const keyfileIdx = args.indexOf("--keyfile");
  const secretIdx = args.indexOf("--secret");
  if (keyfileIdx >= 0 && args[keyfileIdx + 1]) {
    const parsed = JSON.parse(readFileSync(args[keyfileIdx + 1], "utf8"));
    secretKeyHex = parsed.pqSecretKeyHex;
    publicKeyHex = parsed.pqPublicKeyHex || null;
  } else if (secretIdx >= 0 && args[secretIdx + 1]) {
    secretKeyHex = args[secretIdx + 1];
  } else {
    throw new Error("Provide --keyfile <guardian.json> or --secret <2560-byte-hex>");
  }

  const t0 = performance.now();
  const sigHex = signPayloadHex(payloadHex, secretKeyHex);
  const signMs = (performance.now() - t0).toFixed(2);
  const sigBytes = sigHex.length / 2;

  console.log(`\n=== Air-Gapped ML-DSA-44 Signature (Zero Network Calls) ===`);
  console.log(`Algorithm:      NIST FIPS 204 ML-DSA-44 (CAP-87)`);
  console.log(`Domain Context: ${PQ_CONTEXT_LABEL}`);
  console.log(`Payload Bytes:  ${payloadHex.replace(/^0x/, "").length / 2} bytes`);
  console.log(`Signature Size: ${sigBytes.toLocaleString("en-US")} bytes (${signMs} ms)`);
  if (publicKeyHex) {
    const selfOk = verifyPayloadHex(sigHex, payloadHex, publicKeyHex);
    console.log(`Local Verify:   ${selfOk ? "PASS" : "FAIL"}`);
  }
  console.log(`\nSignature Hex (paste into QuantumVault Air-Gapped Relayer):\n${sigHex}\n`);
}

async function cmdBenchmark(idArg) {
  const vaultId = BigInt(idArg || "1");
  const server = new rpc.Server(RPC_URL);
  const contract = new Contract(CONTRACT_ID);
  const account = await server.getAccount(ANCHOR_ACCOUNT);
  const arg = [nativeToScVal(vaultId, { type: "u64" })];

  const [vRes, eRes, wRes] = await Promise.all([
    simRead(server, contract, account, "get_vault", arg),
    simRead(server, contract, account, "get_vault_envelopes", arg),
    simRead(server, contract, account, "get_vault_withdrawals", arg),
  ]);

  // Also benchmark client-side ML-DSA-44 keygen + sign + verify
  const k0 = performance.now();
  const { publicKey, secretKey } = generateMlDsa44Keypair();
  const keygenMs = performance.now() - k0;

  const s0 = performance.now();
  const sigHex = signPayloadHex("50414e49433a00000000000000010000000000000000", Buffer.from(secretKey).toString("hex"));
  const signMs = performance.now() - s0;

  const v0 = performance.now();
  const verified = verifyPayloadHex(sigHex, "50414e49433a00000000000000010000000000000000", Buffer.from(publicKey).toString("hex"));
  const verifyMs = performance.now() - v0;

  console.log(`\n=== QuantumVault Protocol 30 Telemetry Benchmark ===`);
  console.log(`RPC: ${RPC_URL}`);
  console.log(`Contract: ${CONTRACT_ID}\n`);
  console.log(`On-Chain Read Simulation (Vault #${vaultId}):`);
  console.log(`  get_vault             -> ${vRes.metrics.instructions.toLocaleString("en-US")} CPU insns | ${vRes.metrics.minResourceFeeXlm} XLM`);
  console.log(`  get_vault_envelopes   -> ${eRes.metrics.instructions.toLocaleString("en-US")} CPU insns | ${eRes.metrics.minResourceFeeXlm} XLM`);
  console.log(`  get_vault_withdrawals -> ${wRes.metrics.instructions.toLocaleString("en-US")} CPU insns | ${wRes.metrics.minResourceFeeXlm} XLM`);
  console.log(`\nClient-Side NIST FIPS 204 ML-DSA-44 (@noble/post-quantum):`);
  console.log(`  keygen (1,312 B pk)   -> ${keygenMs.toFixed(2)} ms`);
  console.log(`  sign   (2,420 B sig)  -> ${signMs.toFixed(2)} ms`);
  console.log(`  verify (local check)  -> ${verifyMs.toFixed(2)} ms (${verified ? "PASS" : "FAIL"})\n`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "-h" || cmd === "--help") {
    usage();
    return;
  }
  if (cmd === "inspect") {
    await cmdInspect(rest[0]);
    return;
  }
  if (cmd === "encode") {
    if (!rest[0]) throw new Error("Missing <envelope_id>");
    const w = encodeMuxedContractAddress(BigInt(rest[0]), CONTRACT_ID);
    console.log(`Contract:    ${CONTRACT_ID}`);
    console.log(`Envelope ID: ${rest[0]}`);
    console.log(`W-Address:   ${w}`);
    return;
  }
  if (cmd === "decode") {
    if (!rest[0]) throw new Error("Missing <W...address>");
    const decoded = decodeMuxedContractAddress(rest[0]);
    console.log(`W-Address:   ${rest[0]}`);
    console.log(`Contract:    ${decoded.contractId}`);
    console.log(`Envelope ID: ${decoded.envelopeId}`);
    return;
  }
  if (cmd === "keygen") {
    cmdKeygen(rest);
    return;
  }
  if (cmd === "sign") {
    cmdSign(rest);
    return;
  }
  if (cmd === "benchmark") {
    await cmdBenchmark(rest[0]);
    return;
  }
  usage();
}

main().catch((err) => {
  console.error("Error:", err.message || err);
  process.exit(1);
});
