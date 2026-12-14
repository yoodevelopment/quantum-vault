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
