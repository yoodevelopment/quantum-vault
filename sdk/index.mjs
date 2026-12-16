import { createHash } from "node:crypto";
import { StrKey } from "@stellar/stellar-sdk";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";

export const DEFAULT_TESTNET_CONTRACT_ID =
  "CAZNS5YB7LZ4KV43UVOE3L2432GO43Q3W576LG5RXWWH2IAFFJPTEBFH";
export const DEFAULT_TESTNET_XLM_SAC =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const PQ_CONTEXT_LABEL = "quantum-vault:v1:testnet";
export const PQ_CONTEXT_BYTES = new TextEncoder().encode(PQ_CONTEXT_LABEL);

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

export function buildGuardianRotateMessage(vaultId, nonce, newPqPublicKey) {
  const pkBytes =
    typeof newPqPublicKey === "string"
      ? Buffer.from(newPqPublicKey.replace(/^0x/, ""), "hex")
      : Buffer.from(newPqPublicKey);
  if (pkBytes.length !== 1312) {
    throw new Error(`Expected 1312-byte ML-DSA-44 public key, got ${pkBytes.length}`);
  }
  const pkHash = createHash("sha256").update(pkBytes).digest();
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("GUARDIAN:", "utf8"),
      u64BE(vaultId),
      u64BE(nonce),
      pkHash,
    ])
  );
}

export function generateMlDsa44Keypair() {
  return ml_dsa44.keygen();
}

export function signMlDsa44(message, secretKey, context = PQ_CONTEXT_BYTES) {
  return ml_dsa44.sign(message, secretKey, { context });
}

export function verifyMlDsa44(
  signature,
  message,
  publicKey,
  context = PQ_CONTEXT_BYTES
) {
  return ml_dsa44.verify(signature, message, publicKey, { context });
}

/**
 * Air-gapped helper: signs a hex-encoded canonical CAP-87 payload offline
 * using a hex-encoded ML-DSA-44 secret key and returns the 2,420-byte hex signature.
 */
export function signPayloadHex(payloadHex, secretKeyHex, context = PQ_CONTEXT_BYTES) {
  const msg = new Uint8Array(Buffer.from(payloadHex.replace(/^0x/, ""), "hex"));
  const sk = new Uint8Array(Buffer.from(secretKeyHex.replace(/^0x/, ""), "hex"));
  const sig = signMlDsa44(msg, sk, context);
  return Buffer.from(sig).toString("hex");
}

/**
 * Air-gapped helper: verifies a hex-encoded 2,420-byte ML-DSA-44 signature
 * against a hex payload and 1,312-byte public key.
 */
export function verifyPayloadHex(
  signatureHex,
  payloadHex,
  publicKeyHex,
  context = PQ_CONTEXT_BYTES
) {
  const sig = new Uint8Array(Buffer.from(signatureHex.replace(/^0x/, ""), "hex"));
  const msg = new Uint8Array(Buffer.from(payloadHex.replace(/^0x/, ""), "hex"));
  const pk = new Uint8Array(Buffer.from(publicKeyHex.replace(/^0x/, ""), "hex"));
  return verifyMlDsa44(sig, msg, pk, context);
}
