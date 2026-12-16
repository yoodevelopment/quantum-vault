import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TESTNET_CONTRACT_ID,
  buildApproveMessage,
  buildFreezeMessage,
  buildGuardianRotateMessage,
  buildLimitMessage,
  buildPanicMessage,
  buildRotateMessage,
  decodeMuxedContractAddress,
  encodeMuxedContractAddress,
  generateMlDsa44Keypair,
  signMlDsa44,
  signPayloadHex,
  verifyMlDsa44,
  verifyPayloadHex,
} from "./index.mjs";

test("CAP-84 W... muxed contract address round-trips cleanly", () => {
  const wAddr = encodeMuxedContractAddress(42n, DEFAULT_TESTNET_CONTRACT_ID);
  assert.ok(wAddr.startsWith("W"), "Muxed contract strkey must start with W");
  const decoded = decodeMuxedContractAddress(wAddr);
  assert.equal(decoded.contractId, DEFAULT_TESTNET_CONTRACT_ID);
  assert.equal(decoded.envelopeId, 42n);
  assert.equal(decoded.contractHex.length, 64);
});

test("CAP-87 ML-DSA-44 sign/verify passes and detects 1-bit tampering", () => {
  const { publicKey, secretKey } = generateMlDsa44Keypair();
  assert.equal(publicKey.length, 1312);

  const msg = buildFreezeMessage(1, 7, 0);
  assert.equal(msg.length, 31);

  const sig = signMlDsa44(msg, secretKey);
  assert.equal(sig.length, 2420);
  assert.equal(verifyMlDsa44(sig, msg, publicKey), true);

  // 1-bit forgery must fail
  const forged = new Uint8Array(sig);
  forged[0] ^= 0x01;
  assert.equal(verifyMlDsa44(forged, msg, publicKey), false);

  // Wrong domain context must fail
  assert.equal(
    verifyMlDsa44(sig, msg, publicKey, new TextEncoder().encode("wrong-ctx")),
    false
  );
});

test("Canonical message builders match Soroban contract byte layouts", () => {
  assert.equal(buildPanicMessage(1, 0).length, 6 + 8 + 8);
  assert.equal(buildApproveMessage(1, 3, 2).length, 8 + 8 + 8 + 8);
  assert.equal(buildLimitMessage(1, 2, 500_000_000n, 3).length, 6 + 8 + 8 + 16 + 8);
  const owner = "GBZRSPDBL3W5TXPWQSPBPBHY5MW7SLMTSQQNK5PAT3ZMD6DTQ62XLB32";
  assert.equal(buildRotateMessage(1, 4, owner).length, 7 + 8 + 8 + 56);
});

test("buildGuardianRotateMessage hashes 1,312-byte ML-DSA-44 public key into 57-byte payload", () => {
  const { publicKey } = generateMlDsa44Keypair();
  const msg = buildGuardianRotateMessage(1, 5, publicKey);
  // "GUARDIAN:" (9) + vault_id (8) + nonce (8) + sha256 (32) = 57 bytes
  assert.equal(msg.length, 57);
  assert.throws(() => buildGuardianRotateMessage(1, 5, new Uint8Array(32)));
});

test("Air-gapped hex signing helpers produce verifiable 2,420-byte ML-DSA-44 signatures", () => {
  const { publicKey, secretKey } = generateMlDsa44Keypair();
  const payloadHex = Buffer.from(buildPanicMessage(7, 2)).toString("hex");
  const pkHex = Buffer.from(publicKey).toString("hex");
  const skHex = Buffer.from(secretKey).toString("hex");

  const sigHex = signPayloadHex(payloadHex, skHex);
  assert.equal(sigHex.length, 2420 * 2);
  assert.equal(verifyPayloadHex(sigHex, payloadHex, pkHex), true);

  // Flip first nibble -> must fail verification
  const badFirst = sigHex[0] === "0" ? "1" : "0";
  assert.equal(verifyPayloadHex(badFirst + sigHex.slice(1), payloadHex, pkHex), false);
});
