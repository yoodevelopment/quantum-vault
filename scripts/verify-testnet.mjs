import {
  Address,
  Contract,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { performance } from "node:perf_hooks";

const RPC_URL = "https://soroban-testnet.stellar.org";
const CONTRACT_ID =
  process.env.QUANTUM_VAULT_CONTRACT_ID ||
  "CBBCSICSATLGDPH7QPOXDACNRES2RN4NB6UGYULQWMFXJF4K2DRH7HUF";
const XLM_SAC_TESTNET =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const PQ_CONTEXT = new TextEncoder().encode("quantum-vault:v1:testnet");
const STROOPS = 10_000_000n;

const server = new rpc.Server(RPC_URL);
const contract = new Contract(CONTRACT_ID);

function u64BE(val) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(val));
  return b;
}

function i128BE(val) {
  const v = BigInt(val);
  const b = Buffer.alloc(16);
  b.writeBigUInt64BE(v >> 64n, 0);
  b.writeBigUInt64BE(v & 0xffffffffffffffffn, 8);
  return b;
}

function encodeMuxedContractAddress(contractId, envelopeId) {
  const rawContract = StrKey.decodeContract(contractId);
  return StrKey.encodeMuxedContract(Buffer.concat([rawContract, u64BE(envelopeId)]));
}

function buildActionMessage(prefix, vaultId, targetId, nonce) {
  return new Uint8Array(
    Buffer.concat([Buffer.from(prefix, "utf8"), u64BE(vaultId), u64BE(targetId), u64BE(nonce)])
  );
}

function buildRotateMessage(vaultId, nonce, newOwnerStrkey) {
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("ROTATE:", "utf8"),
      u64BE(vaultId),
      u64BE(nonce),
      Buffer.from(newOwnerStrkey, "utf8"),
    ])
  );
}

function buildLimitMessage(vaultId, envelopeId, newLimit, nonce) {
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("LIMIT:", "utf8"),
      u64BE(vaultId),
      u64BE(envelopeId),
      i128BE(newLimit),
      u64BE(nonce),
    ])
  );
}

function buildPanicMessage(vaultId, nonce) {
  return new Uint8Array(
    Buffer.concat([Buffer.from("PANIC:", "utf8"), u64BE(vaultId), u64BE(nonce)])
  );
}

function guardiansToScVal(keys) {
  return xdr.ScVal.scvVec(
    keys.map((pk) => nativeToScVal(Buffer.from(pk), { type: "bytes" }))
  );
}

function proofsToScVal(proofs) {
  return xdr.ScVal.scvVec(
    proofs.map((p) =>
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("guardian_index"),
          val: nativeToScVal(p.guardianIndex, { type: "u32" }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("signature"),
          val: nativeToScVal(Buffer.from(p.signature), { type: "bytes" }),
        }),
      ])
    )
  );
}

function extractMetrics(sim) {
  const built = sim.transactionData?.build?.();
  const r = built?.resources ?? {};
  return {
    instructions: Number(r.instructions ?? 0),
    feeStroops: Number(sim.minResourceFee ?? built?.resource_fee ?? 0),
  };
}

async function fundTestnetAccount(publicKey) {
  const res = await fetch(
    `https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`
  );
  if (!res.ok) {
    throw new Error(`Friendbot failed (${res.status}): ${await res.text()}`);
  }
}

async function invokeContract(signer, method, args) {
  const account = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Simulation failed for ${method}: ${sim.error}`);
  }
  const metrics = extractMetrics(sim);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(signer);
  const sent = await server.sendTransaction(prepared);

  if (sent.status === "ERROR") {
    throw new Error(
      `sendTransaction ERROR for ${method}: ${JSON.stringify(sent.errorResult)}`
    );
  }

  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const status = await server.getTransaction(sent.hash);
    if (status.status === "SUCCESS") {
      const resultVal = status.returnValue
        ? scValToNative(status.returnValue)
        : null;
      return { hash: sent.hash, result: resultVal, metrics };
    }
    if (status.status === "FAILED") {
      throw new Error(`Transaction ${method} FAILED (${sent.hash})`);
    }
  }
  throw new Error(`Timed out waiting for ${method} (${sent.hash})`);
}

async function runBenchmarkSuite(sourcePublicKey) {
  console.log("\n=== LIVE PROTOCOL 30 ML-DSA-44 vs ML-DSA-65 vs ML-DSA-87 BENCHMARK ===");
  const account = await server.getAccount(sourcePublicKey);
  const testMsg = new TextEncoder().encode("BENCH:quantum-vault-protocol-30");
  const tiers = [
    { name: "ML-DSA-44 (NIST L2)", code: 44, impl: ml_dsa44 },
    { name: "ML-DSA-65 (NIST L3 / CNSA 2.0)", code: 65, impl: ml_dsa65 },
    { name: "ML-DSA-87 (NIST L5 / Max PQ)", code: 87, impl: ml_dsa87 },
  ];

  for (const t of tiers) {
    const k0 = performance.now();
    const { publicKey, secretKey } = t.impl.keygen();
    const keygenMs = performance.now() - k0;

    const s0 = performance.now();
    const sig = t.impl.sign(testMsg, secretKey, { context: PQ_CONTEXT });
    const signMs = performance.now() - s0;

    const tx = new TransactionBuilder(account, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        contract.call(
          "bench_verify_pq",
          nativeToScVal(t.code, { type: "u32" }),
          nativeToScVal(Buffer.from(publicKey), { type: "bytes" }),
          nativeToScVal(Buffer.from(testMsg), { type: "bytes" }),
          nativeToScVal(Buffer.from(sig), { type: "bytes" })
        )
      )
      .setTimeout(30)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(`Benchmark ${t.name} failed: ${sim.error}`);
    }
    const m = extractMetrics(sim);
    console.log(
      `  ${t.name.padEnd(32)} | pk=${publicKey.length}B | sig=${sig.length}B | sign=${signMs.toFixed(1)}ms | on-chain=${(m.instructions / 1e6).toFixed(2)}M CPU | fee=${(m.feeStroops / 1e7).toFixed(5)} XLM`
    );
  }
}

async function main() {
  console.log("=== QuantumVault v1.0 Live Protocol 30 Testnet E2E Verification ===");
  console.log("Contract ID:", CONTRACT_ID);

  const owner = Keypair.random();
  const recipient = Keypair.random();
  const recoveryOwner = Keypair.random();
  await Promise.all([
    fundTestnetAccount(owner.publicKey()),
    fundTestnetAccount(recipient.publicKey()),
    fundTestnetAccount(recoveryOwner.publicKey()),
  ]);

  // 0. Live on-chain CAP-87 benchmark across ML-DSA-44 / 65 / 87
  await runBenchmarkSuite(owner.publicKey());

  // PART A: Vault #1 — Enterprise 2-of-3 ML-DSA-65 (CNSA 2.0) Board Quorum!
  console.log("\n=== PART A: 2-of-3 ML-DSA-65 (CNSA 2.0) Board Quorum Treasury ===");
  const cfo = ml_dsa65.keygen();
  const cto = ml_dsa65.keygen();
  const legal = ml_dsa65.keygen();

  const tx1 = await invokeContract(owner, "create_vault", [
    new Address(owner.publicKey()).toScVal(),
    new Address(XLM_SAC_TESTNET).toScVal(),
    nativeToScVal(65, { type: "u32" }),
    guardiansToScVal([cfo.publicKey, cto.publicKey, legal.publicKey]),
    nativeToScVal(2, { type: "u32" }),
    nativeToScVal(120n, { type: "u64" }),
  ]);
  const vaultId = tx1.result;
  console.log(`[1] create_vault (2-of-3 ML-DSA-65) -> vault_id=${vaultId} | ${(tx1.metrics.instructions / 1e6).toFixed(2)}M CPU | tx=${tx1.hash}`);

  const tx2 = await invokeContract(owner, "create_envelope", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal("Anchor Settlement", { type: "string" }),
    nativeToScVal(50n * STROOPS, { type: "i128" }),
  ]);
  const envelopeId = tx2.result;
  const muxedWAddress = encodeMuxedContractAddress(CONTRACT_ID, envelopeId);
  console.log(`[2] create_envelope -> id=${envelopeId} | W=${muxedWAddress} | tx=${tx2.hash}`);

  const tx3 = await invokeContract(owner, "deposit_muxed", [
    new Address(owner.publicKey()).toScVal(),
    Address.fromString(muxedWAddress).toScVal(),
    nativeToScVal(250n * STROOPS, { type: "i128" }),
  ]);
  console.log(`[3] deposit_muxed (250 XLM) -> balance=${Number(tx3.result.balance) / 1e7} XLM | ${(tx3.metrics.instructions / 1e6).toFixed(2)}M CPU | tx=${tx3.hash}`);

  const tx4 = await invokeContract(owner, "spend", [
    nativeToScVal(BigInt(envelopeId), { type: "u64" }),
    new Address(recipient.publicKey()).toScVal(),
    nativeToScVal(20n * STROOPS, { type: "i128" }),
  ]);
  console.log(`[4] spend (20 XLM instant) -> tx=${tx4.hash}`);

  // Raise cap 50 -> 60 XLM with 2-of-3 ML-DSA-65 Quorum (CFO + CTO)
  const limMsg = buildLimitMessage(vaultId, envelopeId, 60n * STROOPS, 0);
  const tx5 = await invokeContract(recoveryOwner, "pq_update_limit", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(BigInt(envelopeId), { type: "u64" }),
    nativeToScVal(60n * STROOPS, { type: "i128" }),
    proofsToScVal([
      { guardianIndex: 0, signature: ml_dsa65.sign(limMsg, cfo.secretKey, { context: PQ_CONTEXT }) },
      { guardianIndex: 1, signature: ml_dsa65.sign(limMsg, cto.secretKey, { context: PQ_CONTEXT }) },
    ]),
  ]);
  console.log(`[5] pq_update_limit (2-of-3 ML-DSA-65, 6,618 B sigs) | ${(tx5.metrics.instructions / 1e6).toFixed(2)}M CPU | fee=${(tx5.metrics.feeStroops / 1e7).toFixed(5)} XLM | tx=${tx5.hash}`);

  // Attack 150 XLM > 60 cap -> intercepted!
  const tx6 = await invokeContract(owner, "spend", [
    nativeToScVal(BigInt(envelopeId), { type: "u64" }),
    new Address(recipient.publicKey()).toScVal(),
    nativeToScVal(150n * STROOPS, { type: "i128" }),
  ]);
  const withdrawalId = Array.isArray(tx6.result) ? tx6.result[1] : tx6.result;
  console.log(`[6] spend ATTACK (150 XLM) INTERCEPTED -> withdrawal_id=${withdrawalId} | tx=${tx6.hash}`);

  // Negative proof: 1-bit tampered ML-DSA-65 signature rejected on-chain!
  const freezeMsg = buildActionMessage("FREEZE:", vaultId, withdrawalId, 1);
  const cfoFreeze = ml_dsa65.sign(freezeMsg, cfo.secretKey, { context: PQ_CONTEXT });
  const legalFreeze = ml_dsa65.sign(freezeMsg, legal.secretKey, { context: PQ_CONTEXT });
  const forged = new Uint8Array(cfoFreeze);
  forged[0] ^= 0x01;

  const acct = await server.getAccount(recoveryOwner.publicKey());
  const badTx = new TransactionBuilder(acct, { fee: "100000", networkPassphrase: Networks.TESTNET })
    .addOperation(
      contract.call(
        "pq_freeze_and_cancel",
        nativeToScVal(BigInt(vaultId), { type: "u64" }),
        nativeToScVal(BigInt(withdrawalId), { type: "u64" }),
        proofsToScVal([
          { guardianIndex: 0, signature: forged },
          { guardianIndex: 2, signature: legalFreeze },
        ])
      )
    )
    .setTimeout(30)
    .build();
  const badSim = await server.simulateTransaction(badTx);
  if (!rpc.Api.isSimulationError(badSim)) {
    throw new Error("SECURITY FAILURE: forged ML-DSA-65 signature was NOT rejected!");
  }
  console.log(`[6b] NEGATIVE PROOF: 1-bit forged ML-DSA-65 quorum sig REJECTED on-chain!`);

  // Real 2-of-3 ML-DSA-65 Freeze & Cancel (CFO + Legal, nonce=1)
  const tx7 = await invokeContract(recoveryOwner, "pq_freeze_and_cancel", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(BigInt(withdrawalId), { type: "u64" }),
    proofsToScVal([
      { guardianIndex: 0, signature: cfoFreeze },
      { guardianIndex: 2, signature: legalFreeze },
    ]),
  ]);
  console.log(`[7] pq_freeze_and_cancel (2-of-3 ML-DSA-65) | ${(tx7.metrics.instructions / 1e6).toFixed(2)}M CPU | fee=${(tx7.metrics.feeStroops / 1e7).toFixed(5)} XLM | tx=${tx7.hash}`);

  // Real 2-of-3 ML-DSA-65 Owner Rotation & Unfreeze (CTO + Legal, nonce=2)
  const rotMsg = buildRotateMessage(vaultId, 2, recoveryOwner.publicKey());
  const tx8 = await invokeContract(recoveryOwner, "pq_unfreeze_and_rotate", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    new Address(recoveryOwner.publicKey()).toScVal(),
    proofsToScVal([
      { guardianIndex: 1, signature: ml_dsa65.sign(rotMsg, cto.secretKey, { context: PQ_CONTEXT }) },
      { guardianIndex: 2, signature: ml_dsa65.sign(rotMsg, legal.secretKey, { context: PQ_CONTEXT }) },
    ]),
  ]);
  console.log(`[8] pq_unfreeze_and_rotate (2-of-3 ML-DSA-65) | ${(tx8.metrics.instructions / 1e6).toFixed(2)}M CPU | tx=${tx8.hash}`);

  // PART B: Vault #2 — Level 5 ML-DSA-87 Sovereign Vault + Proactive Panic Freeze!
  console.log("\n=== PART B: ML-DSA-87 (NIST Level 5) Sovereign Vault ===");
  const sov = ml_dsa87.keygen();
  const tx9 = await invokeContract(owner, "create_vault", [
    new Address(owner.publicKey()).toScVal(),
    new Address(XLM_SAC_TESTNET).toScVal(),
    nativeToScVal(87, { type: "u32" }),
    guardiansToScVal([sov.publicKey]),
    nativeToScVal(1, { type: "u32" }),
    nativeToScVal(90n, { type: "u64" }),
  ]);
  const v2Id = tx9.result;
  const panicMsg = buildPanicMessage(v2Id, 0);
  const tx10 = await invokeContract(recoveryOwner, "pq_emergency_freeze_vault", [
    nativeToScVal(BigInt(v2Id), { type: "u64" }),
    proofsToScVal([
      { guardianIndex: 0, signature: ml_dsa87.sign(panicMsg, sov.secretKey, { context: PQ_CONTEXT }) },
    ]),
  ]);
  console.log(`[9-10] ML-DSA-87 Vault #${v2Id} created + Panic Frozen (4,627 B sig) | ${(tx10.metrics.instructions / 1e6).toFixed(2)}M CPU | fee=${(tx10.metrics.feeStroops / 1e7).toFixed(5)} XLM | tx=${tx10.hash}`);

  console.log("\n✅ ALL 10 LIVE v1.0 TESTNET TXS + 3-TIER BENCHMARK + FORGERY PROOF PASSED!");
}

main().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
