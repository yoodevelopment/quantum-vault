import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TESTNET_CONTRACT_ID,
  buildApproveMessage,
  buildFreezeMessage,
  buildGuardiansRotateMessage,
  buildLimitMessage,
  buildPanicMessage,
  buildRotateMessage,
  decodeMuxedContractAddress,
  encodeMuxedContractAddress,
  generateMlDsaKeypair,
  getPqSpec,
  signMlDsa,
  signPayloadHex,
  verifyMlDsa,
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

test("All three NIST FIPS 204 ML-DSA tiers (44 / 65 / 87) sign, verify, and catch 1-bit forgery", () => {
  for (const code of [44, 65, 87]) {
    const spec = getPqSpec(code);
    const { publicKey, secretKey } = generateMlDsaKeypair(code);
    assert.equal(publicKey.length, spec.pkBytes);
    assert.equal(secretKey.length, spec.skBytes);

    const msg = buildFreezeMessage(1, 7, 0);
    const sig = signMlDsa(code, msg, secretKey);
    assert.equal(sig.length, spec.sigBytes);
    assert.equal(verifyMlDsa(code, sig, msg, publicKey), true);

    const forged = new Uint8Array(sig);
    forged[0] ^= 0x01;
    assert.equal(verifyMlDsa(code, forged, msg, publicKey), false);

    assert.equal(
      verifyMlDsa(code, sig, msg, publicKey, new TextEncoder().encode("wrong-ctx")),
      false
    );
  }
});

test("Canonical message builders match Soroban v1.0 contract byte layouts", () => {
  assert.equal(buildFreezeMessage(1, 7, 0).length, 7 + 8 + 8 + 8);
  assert.equal(buildApproveMessage(1, 3, 2).length, 8 + 8 + 8 + 8);
  assert.equal(buildPanicMessage(1, 0).length, 6 + 8 + 8);
  assert.equal(buildLimitMessage(1, 2, 500_000_000n, 3).length, 6 + 8 + 8 + 16 + 8);
  const owner = "GBZRSPDBL3W5TXPWQSPBPBHY5MW7SLMTSQQNK5PAT3ZMD6DTQ62XLB32";
  assert.equal(buildRotateMessage(1, 4, owner).length, 7 + 8 + 8 + 56);
});

test("buildGuardiansRotateMessage encodes M-of-N tier upgrades into exact 66-byte payload", () => {
  const g0 = generateMlDsaKeypair(65).publicKey;
  const g1 = generateMlDsaKeypair(65).publicKey;
  const g2 = generateMlDsaKeypair(65).publicKey;
  const msg = buildGuardiansRotateMessage(1, 2, 65, 2, [g0, g1, g2]);
  // "GUARDIANS:" (10) + vault_id (8) + nonce (8) + alg (4) + threshold (4) + sha256 (32) = 66 bytes
  assert.equal(msg.length, 66);
  assert.throws(() => buildGuardiansRotateMessage(1, 2, 65, 2, [new Uint8Array(32)]));
});

test("Air-gapped hex signing helpers work cleanly for ML-DSA-65 CNSA 2.0", () => {
  const { publicKey, secretKey } = generateMlDsaKeypair(65);
  const payloadHex = Buffer.from(buildPanicMessage(7, 2)).toString("hex");
  const pkHex = Buffer.from(publicKey).toString("hex");
  const skHex = Buffer.from(secretKey).toString("hex");

  const sigHex = signPayloadHex(payloadHex, skHex, 65);
  assert.equal(sigHex.length, 3309 * 2);
  assert.equal(verifyPayloadHex(sigHex, payloadHex, pkHex, 65), true);

  const badFirst = sigHex[0] === "0" ? "1" : "0";
  assert.equal(verifyPayloadHex(badFirst + sigHex.slice(1), payloadHex, pkHex, 65), false);
});
