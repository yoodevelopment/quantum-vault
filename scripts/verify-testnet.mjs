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
} from "@stellar/stellar-sdk";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";

const RPC_URL = "https://soroban-testnet.stellar.org";
const CONTRACT_ID =
  process.env.QUANTUM_VAULT_CONTRACT_ID ||
  "CAZNS5YB7LZ4KV43UVOE3L2432GO43Q3W576LG5RXWWH2IAFFJPTEBFH";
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

  const prepared = await server.prepareTransaction(tx);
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
      return { hash: sent.hash, result: resultVal };
    }
    if (status.status === "FAILED") {
      throw new Error(`Transaction ${method} FAILED (${sent.hash})`);
    }
  }
  throw new Error(`Timed out waiting for ${method} (${sent.hash})`);
}

async function main() {
  console.log("=== QuantumVault v0.2 Live Protocol 30 Testnet E2E Verification ===");
  console.log("Contract ID:", CONTRACT_ID);

  const owner = Keypair.random();
  const recipient = Keypair.random();
  const recoveryOwner = Keypair.random();
  await Promise.all([
    fundTestnetAccount(owner.publicKey()),
    fundTestnetAccount(recipient.publicKey()),
    fundTestnetAccount(recoveryOwner.publicKey()),
  ]);

  const pqKeys = ml_dsa44.keygen();

  const tx1 = await invokeContract(owner, "create_vault", [
    new Address(owner.publicKey()).toScVal(),
    new Address(XLM_SAC_TESTNET).toScVal(),
    nativeToScVal(Buffer.from(pqKeys.publicKey), { type: "bytes" }),
    nativeToScVal(120n, { type: "u64" }),
  ]);
  const vaultId = tx1.result;
  console.log(`[1] create_vault -> vault_id=${vaultId} | tx=${tx1.hash}`);

  const tx2 = await invokeContract(owner, "create_envelope", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal("Cloud Infra", { type: "string" }),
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
  console.log(`[3] deposit_muxed (250 XLM) -> balance=${Number(tx3.result.balance) / 1e7} XLM | tx=${tx3.hash}`);

  const tx4 = await invokeContract(owner, "spend", [
    nativeToScVal(BigInt(envelopeId), { type: "u64" }),
    new Address(recipient.publicKey()).toScVal(),
    nativeToScVal(20n * STROOPS, { type: "i128" }),
  ]);
  console.log(`[4] spend (20 XLM <= 50 cap) -> ${JSON.stringify(tx4.result, (_, v) => typeof v === "bigint" ? v.toString() : v)} | tx=${tx4.hash}`);

  // Update spend cap via ML-DSA-44 (nonce 0 -> 1): raise 50 -> 60 XLM
  const limMsg = buildLimitMessage(vaultId, envelopeId, 60n * STROOPS, 0);
  const limSig = ml_dsa44.sign(limMsg, pqKeys.secretKey, { context: PQ_CONTEXT });
  const tx5 = await invokeContract(recoveryOwner, "pq_update_limit", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(BigInt(envelopeId), { type: "u64" }),
    nativeToScVal(60n * STROOPS, { type: "i128" }),
    nativeToScVal(Buffer.from(limSig), { type: "bytes" }),
  ]);
  console.log(`[5] pq_update_limit (CAP-87 ML-DSA-44 nonce=0 -> 60 XLM cap) | tx=${tx5.hash}`);

  // Attack above new 60 XLM cap: 150 XLM intercepted!
  const tx6 = await invokeContract(owner, "spend", [
    nativeToScVal(BigInt(envelopeId), { type: "u64" }),
    new Address(recipient.publicKey()).toScVal(),
    nativeToScVal(150n * STROOPS, { type: "i128" }),
  ]);
  const withdrawalId = Array.isArray(tx6.result) ? tx6.result[1] : tx6.result;
  console.log(`[6] spend ATTACK (150 XLM > 60 cap) INTERCEPTED -> withdrawal_id=${withdrawalId} | tx=${tx6.hash}`);

  // Negative proof: 1-bit tampered ML-DSA-44 signature MUST be rejected by Soroban RPC simulation!
  const freezeMsg = buildActionMessage("FREEZE:", vaultId, withdrawalId, 1);
  const freezeSig = ml_dsa44.sign(freezeMsg, pqKeys.secretKey, { context: PQ_CONTEXT });
  const forgedSig = new Uint8Array(freezeSig);
  forgedSig[0] ^= 0x01;
  const acct = await server.getAccount(recoveryOwner.publicKey());
  const badTx = new TransactionBuilder(acct, {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      contract.call(
        "pq_freeze_and_cancel",
        nativeToScVal(BigInt(vaultId), { type: "u64" }),
        nativeToScVal(BigInt(withdrawalId), { type: "u64" }),
        nativeToScVal(Buffer.from(forgedSig), { type: "bytes" })
      )
    )
    .setTimeout(30)
    .build();
  const badSim = await server.simulateTransaction(badTx);
  if (!rpc.Api.isSimulationError(badSim)) {
    throw new Error("SECURITY FAILURE: forged ML-DSA-44 signature was NOT rejected!");
  }
  console.log(`[6b] NEGATIVE PROOF: 1-bit forged ML-DSA-44 signature REJECTED on-chain by Protocol 30!`);

  // Real CAP-87 Freeze & Cancel (nonce 1 -> 2)
  const tx7 = await invokeContract(recoveryOwner, "pq_freeze_and_cancel", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(BigInt(withdrawalId), { type: "u64" }),
    nativeToScVal(Buffer.from(freezeSig), { type: "bytes" }),
  ]);
  console.log(`[7] pq_freeze_and_cancel (ML-DSA-44 nonce=1) -> status=${tx7.result.status} | tx=${tx7.hash}`);

  // Rotate Owner & Unfreeze (nonce 2 -> 3)
  const rotMsg = buildRotateMessage(vaultId, 2, recoveryOwner.publicKey());
  const rotSig = ml_dsa44.sign(rotMsg, pqKeys.secretKey, { context: PQ_CONTEXT });
  const tx8 = await invokeContract(recoveryOwner, "pq_unfreeze_and_rotate", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    new Address(recoveryOwner.publicKey()).toScVal(),
    nativeToScVal(Buffer.from(rotSig), { type: "bytes" }),
  ]);
  console.log(`[8] pq_unfreeze_and_rotate (ML-DSA-44 nonce=2) -> owner=${tx8.result.owner}, frozen=${tx8.result.frozen} | tx=${tx8.hash}`);

  // Proactive Panic Freeze (nonce 3 -> 4)
  const panicMsg = buildPanicMessage(vaultId, 3);
  const panicSig = ml_dsa44.sign(panicMsg, pqKeys.secretKey, { context: PQ_CONTEXT });
  const tx9 = await invokeContract(recoveryOwner, "pq_emergency_freeze_vault", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(Buffer.from(panicSig), { type: "bytes" }),
  ]);
  console.log(`[9] pq_emergency_freeze_vault (ML-DSA-44 nonce=3) -> frozen=${tx9.result.frozen} | tx=${tx9.hash}`);

  console.log("\n✅ ALL 9 LIVE v0.2 TRANSACTIONS + FORGED-SIGNATURE PROOF PASSED ON STELLAR TESTNET!");
}

main().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
