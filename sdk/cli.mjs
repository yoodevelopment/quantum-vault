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
  generateMlDsaKeypair,
  getPqSpec,
  signMlDsa,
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
  console.log(`QuantumVault CLI v1.0 (Stellar Protocol 30 "Bell" · CAP-84 + CAP-87)

Usage:
  node sdk/cli.mjs inspect <vault_id>                                 Fetch live on-chain vault, M-of-N ML-DSA quorum & W... envelopes
  node sdk/cli.mjs encode <envelope_id>                               Encode a CAP-84 W... Muxed Contract Address
  node sdk/cli.mjs decode <W...address>                               Decode a CAP-84 W... address into C... contract + u64 ID
  node sdk/cli.mjs keygen [--alg 44|65|87] [--out guardian.json]      Generate offline NIST FIPS 204 ML-DSA guardian keypair
  node sdk/cli.mjs sign <payload_hex> --keyfile <file>                Air-gapped offline ML-DSA signing (zero network calls)
  node sdk/cli.mjs sign <payload_hex> --secret <sk_hex> [--alg 65]    Air-gapped offline ML-DSA signing with raw secret key hex
  node sdk/cli.mjs benchmark                                          Run live Protocol 30 RPC benchmark across ML-DSA-44 / 65 / 87`);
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
  const minResourceFeeStroops = Number(
    sim.minResourceFee ?? built?.resource_fee ?? 0
  );
  return {
    instructions,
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
  let vaultId;
  try {
    vaultId = BigInt(idArg || "1");
    if (vaultId < 1n) throw new Error();
  } catch {
    throw new Error(`Invalid vault_id "${idArg}". Expected a positive integer (e.g. 1).`);
  }
  const server = new rpc.Server(RPC_URL);
  const contract = new Contract(CONTRACT_ID);
  const account = await server.getAccount(ANCHOR_ACCOUNT);
  const arg = [nativeToScVal(vaultId, { type: "u64" })];

  let vaultRes, envelopesRes, withdrawalsRes;
  try {
    [vaultRes, envelopesRes, withdrawalsRes] = await Promise.all([
      simRead(server, contract, account, "get_vault", arg),
      simRead(server, contract, account, "get_vault_envelopes", arg),
      simRead(server, contract, account, "get_vault_withdrawals", arg),
    ]);
  } catch (err) {
    if (String(err.message || err).includes("Error(Contract, #1)")) {
      throw new Error(`Vault #${vaultId} does not exist on contract ${CONTRACT_ID}`);
    }
    throw err;
  }

  const vault = vaultRes.value;
  const envelopes = envelopesRes.value;
  const withdrawals = withdrawalsRes.value;
  const spec = getPqSpec(Number(vault.pq_algorithm));

  console.log(`\n=== QuantumVault #${vault.id} (Stellar Protocol 30 v1.0) ===`);
  console.log(`Contract:    ${CONTRACT_ID}`);
  console.log(`Status:      ${vault.frozen ? "FROZEN (PQ)" : "ACTIVE"}`);
  console.log(`Hot Owner:   ${vault.owner}`);
  console.log(`Timelock:    ${vault.timelock_secs}s`);
  console.log(`PQ Scheme:   ${spec.name} (${spec.nistLevel} · ${spec.hostFn})`);
  console.log(`PQ Quorum:   ${vault.pq_threshold}-of-${vault.pq_guardians.length} guardians`);
  console.log(`PQ Nonce:    #${vault.pq_nonce}`);
  console.log(`Context:     ${PQ_CONTEXT_LABEL}`);

  console.log(`\n--- Post-Quantum Guardians (${vault.pq_guardians.length}) ---`);
  vault.pq_guardians.forEach((pk, idx) => {
    const hex = Buffer.from(pk).toString("hex");
    console.log(
      `  Guardian #${idx}: 0x${hex.slice(0, 28)}...${hex.slice(-16)} (${pk.length} bytes)`
    );
  });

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
  const algIdx = args.indexOf("--alg");
  const alg = algIdx >= 0 ? Number(args[algIdx + 1]) : 44;
  if (![44, 65, 87].includes(alg)) {
    throw new Error(`Unsupported --alg "${args[algIdx + 1]}". Choose 44, 65, or 87.`);
  }
  const spec = getPqSpec(alg);
  const outIdx = args.indexOf("--out");
  const outFile = outIdx >= 0 ? args[outIdx + 1] : null;

  const t0 = performance.now();
  const { publicKey, secretKey } = generateMlDsaKeypair(spec.code);
  const elapsedMs = (performance.now() - t0).toFixed(2);
  const pkHex = Buffer.from(publicKey).toString("hex");
  const skHex = Buffer.from(secretKey).toString("hex");

  console.log(`Algorithm:   ${spec.name} (${spec.nistLevel} · CAP-87 ${spec.hostFn})`);
  console.log(`Context:     ${PQ_CONTEXT_LABEL}`);
  console.log(`Keygen Time: ${elapsedMs} ms`);
  console.log(`Public Key:  ${publicKey.length} bytes (0x${pkHex.slice(0, 32)}...${pkHex.slice(-16)})`);
  console.log(`Secret Key:  ${secretKey.length} bytes (keep offline / air-gapped)`);

  if (outFile) {
    const bundle = {
      format: "quantum-vault-guardian-v2",
      algorithm: spec.name,
      pqAlgorithm: spec.code,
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
    throw new Error(
      "Missing <payload_hex>. Copy the canonical payload hex from the QuantumVault Console."
    );
  }
  let secretKeyHex = null;
  let publicKeyHex = null;
  const algIdx = args.indexOf("--alg");
  let alg = algIdx >= 0 ? Number(args[algIdx + 1]) : 44;

  const keyfileIdx = args.indexOf("--keyfile");
  const secretIdx = args.indexOf("--secret");
  if (keyfileIdx >= 0 && args[keyfileIdx + 1]) {
    const parsed = JSON.parse(readFileSync(args[keyfileIdx + 1], "utf8"));
    secretKeyHex = parsed.pqSecretKeyHex;
    publicKeyHex = parsed.pqPublicKeyHex || null;
    if (parsed.pqAlgorithm) alg = Number(parsed.pqAlgorithm);
  } else if (secretIdx >= 0 && args[secretIdx + 1]) {
    secretKeyHex = args[secretIdx + 1];
  } else {
    throw new Error("Provide --keyfile <guardian.json> or --secret <hex>");
  }

  const spec = getPqSpec(alg);
  const t0 = performance.now();
  const sigHex = signPayloadHex(payloadHex, secretKeyHex, spec.code);
  const signMs = (performance.now() - t0).toFixed(2);

  console.log(`\n=== Air-Gapped ${spec.name} Signature (Zero Network Calls) ===`);
  console.log(`Algorithm:      ${spec.name} (${spec.nistLevel} · CAP-87 ${spec.hostFn})`);
  console.log(`Domain Context: ${PQ_CONTEXT_LABEL}`);
  console.log(`Payload Bytes:  ${payloadHex.replace(/^0x/, "").length / 2} bytes`);
  console.log(`Signature Size: ${(sigHex.length / 2).toLocaleString("en-US")} bytes (${signMs} ms)`);
  if (publicKeyHex) {
    const selfOk = verifyPayloadHex(sigHex, payloadHex, publicKeyHex, spec.code);
    console.log(`Local Verify:   ${selfOk ? "PASS" : "FAIL"}`);
  }
  console.log(`\nSignature Hex (paste into QuantumVault Air-Gapped Relayer):\n${sigHex}\n`);
}

async function cmdBenchmark() {
  const server = new rpc.Server(RPC_URL);
  const contract = new Contract(CONTRACT_ID);
  const account = await server.getAccount(ANCHOR_ACCOUNT);
  const testMsg = new TextEncoder().encode("BENCH:quantum-vault-protocol-30");

  console.log(`\n=== Live Stellar Protocol 30 (CAP-87) ML-DSA-44 / 65 / 87 Benchmark ===`);
  console.log(`RPC:      ${RPC_URL}`);
  console.log(`Contract: ${CONTRACT_ID}\n`);

  for (const code of [44, 65, 87]) {
    const spec = getPqSpec(code);
    const { publicKey, secretKey } = generateMlDsaKeypair(code);
    const t0 = performance.now();
    const sig = signMlDsa(code, testMsg, secretKey);
    const signMs = performance.now() - t0;

    const res = await simRead(server, contract, account, "bench_verify_pq", [
      nativeToScVal(code, { type: "u32" }),
      nativeToScVal(Buffer.from(publicKey), { type: "bytes" }),
      nativeToScVal(Buffer.from(testMsg), { type: "bytes" }),
      nativeToScVal(Buffer.from(sig), { type: "bytes" }),
    ]);

    console.log(
      `  ${spec.name} (${spec.nistLevel.padEnd(23)}) | pk=${spec.pkBytes}B | sig=${spec.sigBytes}B | sign=${signMs.toFixed(1)}ms | on-chain=${(res.metrics.instructions / 1e6).toFixed(2)}M CPU | fee=${res.metrics.minResourceFeeXlm} XLM | ok=${res.value}`
    );
  }
  console.log("");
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
    await cmdBenchmark();
    return;
  }
  usage();
}

main().catch((err) => {
  console.error("Error:", err.message || err);
  process.exit(1);
});
