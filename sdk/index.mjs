import { createHash } from "node:crypto";
import { StrKey } from "@stellar/stellar-sdk";
import { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";

export const DEFAULT_TESTNET_CONTRACT_ID =
  "CBBCSICSATLGDPH7QPOXDACNRES2RN4NB6UGYULQWMFXJF4K2DRH7HUF";
export const DEFAULT_TESTNET_XLM_SAC =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const PQ_CONTEXT_LABEL = "quantum-vault:v1:testnet";
export const PQ_CONTEXT_BYTES = new TextEncoder().encode(PQ_CONTEXT_LABEL);

export const PQ_ALGORITHMS = {
  44: {
    code: 44,
    name: "ML-DSA-44",
    nistLevel: "NIST Level 2",
    pkBytes: 1312,
    skBytes: 2560,
    sigBytes: 2420,
    hostFn: "ml_dsa_44_verify",
    impl: ml_dsa44,
  },
  65: {
    code: 65,
    name: "ML-DSA-65",
    nistLevel: "NIST Level 3 (CNSA 2.0)",
    pkBytes: 1952,
    skBytes: 4032,
    sigBytes: 3309,
    hostFn: "ml_dsa_65_verify",
    impl: ml_dsa65,
  },
  87: {
    code: 87,
    name: "ML-DSA-87",
    nistLevel: "NIST Level 5 (Max PQ)",
    pkBytes: 2592,
    skBytes: 4896,
    sigBytes: 4627,
    hostFn: "ml_dsa_87_verify",
    impl: ml_dsa87,
  },
};

export function getPqSpec(alg = 44) {
  const spec = PQ_ALGORITHMS[Number(alg)];
  if (!spec) {
    throw new Error(`Unsupported ML-DSA tier: ${alg}. Expected 44, 65, or 87.`);
  }
  return spec;
}

/**
 * Encodes a Stellar Protocol 30 CAP-84 `W...` Muxed Contract Address from a `C...` contract ID and `u64` envelope ID.
 */
export function encodeMuxedContractAddress(
  envelopeId,
  contractId = DEFAULT_TESTNET_CONTRACT_ID
) {
  const rawContract = StrKey.decodeContract(contractId);
  const idBuf = Buffer.alloc(8);
  idBuf.writeBigUInt64BE(BigInt(envelopeId));
  return StrKey.encodeMuxedContract(
    Buffer.concat([Buffer.from(rawContract), idBuf])
  );
}

/**
 * Decodes a Protocol 30 CAP-84 `W...` Muxed Contract Address back into its underlying `C...` contract ID and `u64` routing ID.
 */
export function decodeMuxedContractAddress(wAddress) {
  const raw = Buffer.from(StrKey.decodeMuxedContract(wAddress));
  if (raw.length !== 40) {
    throw new Error(`Invalid muxed contract payload length: ${raw.length}`);
  }
  const contractBytes = raw.subarray(0, 32);
  const idBytes = raw.subarray(32, 40);
  return {
    contractId: StrKey.encodeContract(contractBytes),
    envelopeId: idBytes.readBigUInt64BE(0),
    contractHex: contractBytes.toString("hex"),
  };
}

function u32BE(val) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(Number(val));
  return b;
}

function u64BE(val) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(val));
  return b;
}

function i128BE(val) {
  const v = BigInt(val);
  if (v < 0n) throw new Error("Negative i128 values are not supported");
  const hi = v >> 64n;
  const lo = v & 0xffffffffffffffffn;
  const b = Buffer.alloc(16);
  b.writeBigUInt64BE(hi, 0);
  b.writeBigUInt64BE(lo, 8);
  return b;
}

export function buildFreezeMessage(vaultId, withdrawalId, nonce) {
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("FREEZE:", "utf8"),
      u64BE(vaultId),
      u64BE(withdrawalId),
      u64BE(nonce),
    ])
  );
}

export function buildApproveMessage(vaultId, withdrawalId, nonce) {
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("APPROVE:", "utf8"),
      u64BE(vaultId),
      u64BE(withdrawalId),
      u64BE(nonce),
    ])
  );
}

export function buildRotateMessage(vaultId, nonce, newOwnerStrkey) {
  if (newOwnerStrkey.length !== 56) {
    throw new Error("Expected 56-character Stellar strkey");
  }
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("ROTATE:", "utf8"),
      u64BE(vaultId),
      u64BE(nonce),
      Buffer.from(newOwnerStrkey, "utf8"),
    ])
  );
}

export function buildLimitMessage(vaultId, envelopeId, newLimitStroops, nonce) {
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("LIMIT:", "utf8"),
      u64BE(vaultId),
      u64BE(envelopeId),
      i128BE(newLimitStroops),
      u64BE(nonce),
    ])
  );
}

export function buildPanicMessage(vaultId, nonce) {
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("PANIC:", "utf8"),
      u64BE(vaultId),
      u64BE(nonce),
    ])
  );
}

export function buildGuardiansRotateMessage(
  vaultId,
  nonce,
  newAlg,
  newThreshold,
  newGuardians
) {
  const spec = getPqSpec(newAlg);
  const buffers = newGuardians.map((pk) => {
    const buf =
      typeof pk === "string"
        ? Buffer.from(pk.replace(/^0x/, ""), "hex")
        : Buffer.from(pk);
    if (buf.length !== spec.pkBytes) {
      throw new Error(
        `Expected ${spec.pkBytes}-byte ${spec.name} public key, got ${buf.length}`
      );
    }
    return buf;
  });
  const keysHash = createHash("sha256").update(Buffer.concat(buffers)).digest();
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("GUARDIANS:", "utf8"),
      u64BE(vaultId),
      u64BE(nonce),
      u32BE(spec.code),
      u32BE(newThreshold),
      keysHash,
    ])
  );
}

export function generateMlDsaKeypair(alg = 44) {
  return getPqSpec(alg).impl.keygen();
}

export function signMlDsa(alg, message, secretKey, context = PQ_CONTEXT_BYTES) {
  return getPqSpec(alg).impl.sign(message, secretKey, { context });
}

export function verifyMlDsa(
  alg,
  signature,
  message,
  publicKey,
  context = PQ_CONTEXT_BYTES
) {
  return getPqSpec(alg).impl.verify(signature, message, publicKey, { context });
}

// Backwards-compatible ML-DSA-44 helpers
export function generateMlDsa44Keypair() {
  return generateMlDsaKeypair(44);
}
export function signMlDsa44(message, secretKey, context = PQ_CONTEXT_BYTES) {
  return signMlDsa(44, message, secretKey, context);
}
export function verifyMlDsa44(
  signature,
  message,
  publicKey,
  context = PQ_CONTEXT_BYTES
) {
  return verifyMlDsa(44, signature, message, publicKey, context);
}

/**
 * Air-gapped helper: signs a hex-encoded canonical CAP-87 payload offline
 * for ML-DSA-44, ML-DSA-65, or ML-DSA-87 and returns the hex signature.
 */
export function signPayloadHex(
  payloadHex,
  secretKeyHex,
  alg = 44,
  context = PQ_CONTEXT_BYTES
) {
  const msg = new Uint8Array(Buffer.from(payloadHex.replace(/^0x/, ""), "hex"));
  const sk = new Uint8Array(Buffer.from(secretKeyHex.replace(/^0x/, ""), "hex"));
  const sig = signMlDsa(alg, msg, sk, context);
  return Buffer.from(sig).toString("hex");
}

/**
 * Air-gapped helper: verifies a hex-encoded ML-DSA signature against a hex payload & public key.
 */
export function verifyPayloadHex(
  signatureHex,
  payloadHex,
  publicKeyHex,
  alg = 44,
  context = PQ_CONTEXT_BYTES
) {
  const sig = new Uint8Array(Buffer.from(signatureHex.replace(/^0x/, ""), "hex"));
  const msg = new Uint8Array(Buffer.from(payloadHex.replace(/^0x/, ""), "hex"));
  const pk = new Uint8Array(Buffer.from(publicKeyHex.replace(/^0x/, ""), "hex"));
  return verifyMlDsa(alg, sig, msg, pk, context);
}
