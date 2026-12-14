import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TESTNET_CONTRACT_ID,
  buildFreezeMessage,
  buildLimitMessage,
  buildPanicMessage,
  buildRotateMessage,
  decodeMuxedContractAddress,
  encodeMuxedContractAddress,
  generateMlDsa44Keypair,
  signMlDsa44,
  verifyMlDsa44,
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
  assert.equal(buildLimitMessage(1, 2, 500_000_000n, 3).length, 6 + 8 + 8 + 16 + 8);
  const owner = "GBZRSPDBL3W5TXPWQSPBPBHY5MW7SLMTSQQNK5PAT3ZMD6DTQ62XLB32";
  assert.equal(buildRotateMessage(1, 4, owner).length, 7 + 8 + 8 + 56);
});
