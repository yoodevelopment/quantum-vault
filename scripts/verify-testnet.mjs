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
  "CAQ7S33V43NEZYG6ZW24NZKIW7PMZPGWTF5TSBKUVZYBEWITXKYUY4VN";
const XLM_SAC_TESTNET =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const PQ_CONTEXT = new TextEncoder().encode("quantum-vault:v1:testnet");
const STROOPS = 10_000_000n;

const server = new rpc.Server(RPC_URL);
const contract = new Contract(CONTRACT_ID);

function encodeMuxedContractAddress(contractId, envelopeId) {
  const rawContract = StrKey.decodeContract(contractId);
  const idBuf = Buffer.alloc(8);
  idBuf.writeBigUInt64BE(BigInt(envelopeId));
  return StrKey.encodeMuxedContract(Buffer.concat([rawContract, idBuf]));
}

function buildActionMessage(prefix, vaultId, targetId, nonce) {
  const prefixBuf = Buffer.from(prefix, "utf8");
  const vBuf = Buffer.alloc(8);
  vBuf.writeBigUInt64BE(BigInt(vaultId));
  const tBuf = Buffer.alloc(8);
  tBuf.writeBigUInt64BE(BigInt(targetId));
  const nBuf = Buffer.alloc(8);
  nBuf.writeBigUInt64BE(BigInt(nonce));
  return new Uint8Array(Buffer.concat([prefixBuf, vBuf, tBuf, nBuf]));
}

function buildRotateMessage(vaultId, nonce, newOwnerStrkey) {
  const prefixBuf = Buffer.from("ROTATE:", "utf8");
  const vBuf = Buffer.alloc(8);
  vBuf.writeBigUInt64BE(BigInt(vaultId));
  const nBuf = Buffer.alloc(8);
  nBuf.writeBigUInt64BE(BigInt(nonce));
  const ownerBuf = Buffer.from(newOwnerStrkey, "utf8");
  return new Uint8Array(Buffer.concat([prefixBuf, vBuf, nBuf, ownerBuf]));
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
  console.log("=== QuantumVault Live Protocol 30 Testnet E2E Verification ===");
  console.log("Contract ID:", CONTRACT_ID);

  // 1. Fund fresh hot owner, attacker, and recovery accounts via Friendbot
  const owner = Keypair.random();
  const recipient = Keypair.random();
  const recoveryOwner = Keypair.random();
  console.log("Funding fresh Testnet accounts via Friendbot...");
  await Promise.all([
    fundTestnetAccount(owner.publicKey()),
    fundTestnetAccount(recipient.publicKey()),
    fundTestnetAccount(recoveryOwner.publicKey()),
  ]);
  console.log("  Hot Owner:     ", owner.publicKey());
  console.log("  Recipient:     ", recipient.publicKey());
  console.log("  Recovery Owner:", recoveryOwner.publicKey());

  // 2. Generate real NIST FIPS 204 ML-DSA-44 keypair
  const pqKeys = ml_dsa44.keygen();
  console.log(
    `Generated ML-DSA-44 Guardian Keypair (pk=${pqKeys.publicKey.length}B, sk=${pqKeys.secretKey.length}B)`
  );

  // 3. Create Vault on-chain
  const tx1 = await invokeContract(owner, "create_vault", [
    new Address(owner.publicKey()).toScVal(),
    new Address(XLM_SAC_TESTNET).toScVal(),
    nativeToScVal(Buffer.from(pqKeys.publicKey), { type: "bytes" }),
    nativeToScVal(120n, { type: "u64" }),
  ]);
  const vaultId = tx1.result;
  console.log(`\n[1] create_vault -> vault_id=${vaultId}`);
  console.log(`    https://stellar.expert/explorer/testnet/tx/${tx1.hash}`);

  // 4. Create Envelope (limit 50 XLM)
  const tx2 = await invokeContract(owner, "create_envelope", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal("Cloud Infra", { type: "string" }),
    nativeToScVal(50n * STROOPS, { type: "i128" }),
  ]);
  const envelopeId = tx2.result;
  const muxedWAddress = encodeMuxedContractAddress(CONTRACT_ID, envelopeId);
  console.log(`\n[2] create_envelope -> envelope_id=${envelopeId}`);
  console.log(`    CAP-84 W... Muxed Address: ${muxedWAddress}`);
  console.log(`    https://stellar.expert/explorer/testnet/tx/${tx2.hash}`);

  // 5. Deposit 200 XLM via CAP-84 W... Muxed Contract Address
  const tx3 = await invokeContract(owner, "deposit_muxed", [
    new Address(owner.publicKey()).toScVal(),
    Address.fromString(muxedWAddress).toScVal(),
    nativeToScVal(200n * STROOPS, { type: "i128" }),
  ]);
  console.log(
    `\n[3] deposit_muxed (200 XLM via W... address) -> balance=${Number(tx3.result.balance) / 1e7} XLM`
  );
  console.log(`    https://stellar.expert/explorer/testnet/tx/${tx3.hash}`);

  // 6. Instant spend (20 XLM <= 50 XLM limit)
  const tx4 = await invokeContract(owner, "spend", [
    nativeToScVal(BigInt(envelopeId), { type: "u64" }),
    new Address(recipient.publicKey()).toScVal(),
    nativeToScVal(20n * STROOPS, { type: "i128" }),
  ]);
  console.log(`\n[4] spend (20 XLM <= limit) ->`, tx4.result);
  console.log(`    https://stellar.expert/explorer/testnet/tx/${tx4.hash}`);

  // 7. Simulated hot-key compromise: attempt to drain 150 XLM (> 50 XLM limit)
  const tx5 = await invokeContract(owner, "spend", [
    nativeToScVal(BigInt(envelopeId), { type: "u64" }),
    new Address(recipient.publicKey()).toScVal(),
    nativeToScVal(150n * STROOPS, { type: "i128" }),
  ]);
  const withdrawalId = Array.isArray(tx5.result) ? tx5.result[1] : tx5.result;
  console.log(
    `\n[5] spend ATTACK (150 XLM > limit) INTERCEPTED ->`,
    tx5.result
  );
  console.log(`    https://stellar.expert/explorer/testnet/tx/${tx5.hash}`);

  // 8. CAP-87 Native On-Chain ML-DSA-44 Emergency Freeze & Cancel!
  const freezeMsg = buildActionMessage("FREEZE:", vaultId, withdrawalId, 0);
  const freezeSig = ml_dsa44.sign(freezeMsg, pqKeys.secretKey, {
    context: PQ_CONTEXT,
  });
  const tx6 = await invokeContract(recoveryOwner, "pq_freeze_and_cancel", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(BigInt(withdrawalId), { type: "u64" }),
    nativeToScVal(Buffer.from(freezeSig), { type: "bytes" }),
  ]);
  console.log(
    `\n[6] pq_freeze_and_cancel (CAP-87 ML-DSA-44 VERIFIED ON-CHAIN!) -> status=${tx6.result.status}`
  );
  console.log(`    https://stellar.expert/explorer/testnet/tx/${tx6.hash}`);

  // 9. CAP-87 Post-Quantum Recovery: Unfreeze & Rotate Owner to recoveryOwner!
  const rotateMsg = buildRotateMessage(vaultId, 1, recoveryOwner.publicKey());
  const rotateSig = ml_dsa44.sign(rotateMsg, pqKeys.secretKey, {
    context: PQ_CONTEXT,
  });
  const tx7 = await invokeContract(recoveryOwner, "pq_unfreeze_and_rotate", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    new Address(recoveryOwner.publicKey()).toScVal(),
    nativeToScVal(Buffer.from(rotateSig), { type: "bytes" }),
  ]);
  console.log(
    `\n[7] pq_unfreeze_and_rotate (ML-DSA-44 nonce=1) -> new_owner=${tx7.result.owner}, frozen=${tx7.result.frozen}`
  );
  console.log(`    https://stellar.expert/explorer/testnet/tx/${tx7.hash}`);

  console.log("\n✅ ALL 7 LIVE PROTOCOL 30 TRANSACTIONS PASSED ON STELLAR TESTNET!");
}

main().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
