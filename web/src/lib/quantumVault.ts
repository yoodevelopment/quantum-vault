import { Buffer } from "buffer";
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
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import freighterApi from "@stellar/freighter-api";

export const STELLAR_RPC_URL =
  process.env.NEXT_PUBLIC_STELLAR_RPC_URL ||
  "https://soroban-testnet.stellar.org";

export const CONTRACT_ID =
  process.env.NEXT_PUBLIC_QUANTUM_VAULT_CONTRACT_ID ||
  "CAZNS5YB7LZ4KV43UVOE3L2432GO43Q3W576LG5RXWWH2IAFFJPTEBFH";

export const XLM_SAC_ID =
  process.env.NEXT_PUBLIC_XLM_SAC_CONTRACT_ID ||
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

export const PQ_CONTEXT_LABEL = "quantum-vault:v1:testnet";
export const PQ_CONTEXT_BYTES = new TextEncoder().encode(PQ_CONTEXT_LABEL);
export const STROOPS_PER_XLM = 10_000_000;

export type SignerMode = "sandbox" | "freighter" | "readonly";

export interface VaultState {
  id: number;
  owner: string;
  token: string;
  pqPublicKeyHex: string;
  pqPublicKeyBytes: number;
  timelockSecs: number;
  frozen: boolean;
  pqNonce: number;
  createdAt: number;
}

export interface EnvelopeState {
  id: number;
  vaultId: number;
  label: string;
  spendLimitStroops: bigint;
  balanceStroops: bigint;
  totalSpentStroops: bigint;
  createdAt: number;
  muxedWAddress: string;
}

export type WithdrawalStatusLabel =
  | "Pending"
  | "Executed"
  | "CancelledByPq"
  | "ApprovedByPq";

export interface WithdrawalState {
  id: number;
  vaultId: number;
  envelopeId: number;
  to: string;
  amountStroops: bigint;
  createdAt: number;
  unlockAt: number;
  status: WithdrawalStatusLabel;
}

export interface TxTelemetry {
  instructions: number;
  diskReadBytes: number;
  writeBytes: number;
  minResourceFeeStroops: number;
  mlDsaSignMs?: number;
}

export interface AuditEntry {
  id: string;
  action: string;
  capTag: "CAP-84" | "CAP-87" | "TIMELOCK" | "PROTOCOL 30";
  detail: string;
  txHash: string;
  timestamp: number;
  meta?: string;
  telemetry?: TxTelemetry;
}

export interface SandboxKeys {
  vaultId: number;
  hotSecret: string;
  hotPublic: string;
  vendorPublic: string;
  recoverySecret: string;
  recoveryPublic: string;
  pqPublicKeyHex: string;
  pqSecretKeyHex: string;
}

const server = new rpc.Server(STELLAR_RPC_URL);
const contract = new Contract(CONTRACT_ID);

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function formatXlm(stroops: bigint): string {
  const whole = stroops / BigInt(STROOPS_PER_XLM);
  const frac = stroops % BigInt(STROOPS_PER_XLM);
  const fracStr = frac.toString().padStart(7, "0").replace(/0+$/, "");
  return fracStr ? `${whole.toLocaleString("en-US")}.${fracStr}` : whole.toLocaleString("en-US");
}

export function xlmToStroops(xlm: number | string): bigint {
  const n = typeof xlm === "string" ? parseFloat(xlm) : xlm;
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error("Amount must be greater than 0");
  }
  return BigInt(Math.round(n * STROOPS_PER_XLM));
}

export function shortenAddress(addr: string, start = 6, end = 6): string {
  if (!addr || addr.length <= start + end + 3) return addr;
  return `${addr.slice(0, start)}...${addr.slice(-end)}`;
}

export function stellarExpertTxUrl(hash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${hash}`;
}

export function stellarLabContractUrl(contractId = CONTRACT_ID): string {
  return `https://lab.stellar.org/r/testnet/contract/${contractId}`;
}

/**
 * Encodes a Protocol 30 CAP-84 `W...` Muxed Contract Address combining
 * the vault contract ID (`C...`) and the envelope `u64` routing ID.
 */
export function encodeMuxedContractAddress(
  envelopeId: number | bigint,
  contractId = CONTRACT_ID
): string {
  const rawContract = StrKey.decodeContract(contractId);
  const idBuf = Buffer.alloc(8);
  idBuf.writeBigUInt64BE(BigInt(envelopeId));
  return StrKey.encodeMuxedContract(Buffer.concat([Buffer.from(rawContract), idBuf]));
}

export function decodeMuxedContractAddress(wAddress: string): {
  contractId: string;
  envelopeId: string;
  contractHex: string;
} {
  const raw = Buffer.from(StrKey.decodeMuxedContract(wAddress));
  const contractBytes = raw.subarray(0, 32);
  const idBytes = raw.subarray(32, 40);
  return {
    contractId: StrKey.encodeContract(contractBytes),
    envelopeId: idBytes.readBigUInt64BE(0).toString(),
    contractHex: contractBytes.toString("hex"),
  };
}

function i128ToBE(val: bigint): Buffer {
  const b = Buffer.alloc(16);
  b.writeBigUInt64BE(val >> BigInt(64), 0);
  b.writeBigUInt64BE(val & BigInt("0xffffffffffffffff"), 8);
  return b;
}

export function buildLimitMessage(
  vaultId: number,
  envelopeId: number,
  newLimitStroops: bigint,
  nonce: number
): Uint8Array {
  const prefixBuf = Buffer.from("LIMIT:", "utf8");
  const vBuf = Buffer.alloc(8);
  vBuf.writeBigUInt64BE(BigInt(vaultId));
  const eBuf = Buffer.alloc(8);
  eBuf.writeBigUInt64BE(BigInt(envelopeId));
  const limBuf = i128ToBE(newLimitStroops);
  const nBuf = Buffer.alloc(8);
  nBuf.writeBigUInt64BE(BigInt(nonce));
  return new Uint8Array(Buffer.concat([prefixBuf, vBuf, eBuf, limBuf, nBuf]));
}

export function buildPanicMessage(vaultId: number, nonce: number): Uint8Array {
  const prefixBuf = Buffer.from("PANIC:", "utf8");
  const vBuf = Buffer.alloc(8);
  vBuf.writeBigUInt64BE(BigInt(vaultId));
  const nBuf = Buffer.alloc(8);
  nBuf.writeBigUInt64BE(BigInt(nonce));
  return new Uint8Array(Buffer.concat([prefixBuf, vBuf, nBuf]));
}

export function buildActionMessage(
  prefix: "FREEZE:" | "APPROVE:",
  vaultId: number,
  withdrawalId: number,
  nonce: number
): Uint8Array {
  const prefixBuf = Buffer.from(prefix, "utf8");
  const vBuf = Buffer.alloc(8);
  vBuf.writeBigUInt64BE(BigInt(vaultId));
  const tBuf = Buffer.alloc(8);
  tBuf.writeBigUInt64BE(BigInt(withdrawalId));
  const nBuf = Buffer.alloc(8);
  nBuf.writeBigUInt64BE(BigInt(nonce));
  return new Uint8Array(Buffer.concat([prefixBuf, vBuf, tBuf, nBuf]));
}

export function buildRotateMessage(
  vaultId: number,
  nonce: number,
  newOwnerStrkey: string
): Uint8Array {
  const prefixBuf = Buffer.from("ROTATE:", "utf8");
  const vBuf = Buffer.alloc(8);
  vBuf.writeBigUInt64BE(BigInt(vaultId));
  const nBuf = Buffer.alloc(8);
  nBuf.writeBigUInt64BE(BigInt(nonce));
  const ownerBuf = Buffer.from(newOwnerStrkey, "utf8");
  return new Uint8Array(Buffer.concat([prefixBuf, vBuf, nBuf, ownerBuf]));
}

export function generateMlDsa44Keypair(): {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  publicKeyHex: string;
  secretKeyHex: string;
} {
  const keys = ml_dsa44.keygen();
  return {
    publicKey: keys.publicKey,
    secretKey: keys.secretKey,
    publicKeyHex: bytesToHex(keys.publicKey),
    secretKeyHex: bytesToHex(keys.secretKey),
  };
}

export function signMlDsa44(
  message: Uint8Array,
  secretKeyHex: string
): Uint8Array {
  const sk = hexToBytes(secretKeyHex);
  return ml_dsa44.sign(message, sk, { context: PQ_CONTEXT_BYTES });
}

export function signMlDsa44Timed(
  message: Uint8Array,
  secretKeyHex: string
): { signature: Uint8Array; signMs: number } {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const signature = signMlDsa44(message, secretKeyHex);
  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  return { signature, signMs: Number((t1 - t0).toFixed(2)) };
}

export function verifyMlDsa44Local(
  signatureHex: string,
  payloadHex: string,
  publicKeyHex: string
): boolean {
  try {
    const sig = hexToBytes(signatureHex.trim());
    const msg = hexToBytes(payloadHex.trim());
    const pk = hexToBytes(publicKeyHex.trim());
    if (sig.length !== 2420 || pk.length !== 1312) return false;
    return ml_dsa44.verify(sig, msg, pk, { context: PQ_CONTEXT_BYTES });
  } catch {
    return false;
  }
}

export function formatCpuInsns(insns: number): string {
  if (!insns || insns <= 0) return "—";
  if (insns >= 1_000_000) return `${(insns / 1_000_000).toFixed(2)}M CPU`;
  if (insns >= 1_000) return `${(insns / 1_000).toFixed(0)}K CPU`;
  return `${insns} CPU`;
}

export function formatFeeXlm(stroops: number): string {
  if (!stroops || stroops <= 0) return "—";
  return `${(stroops / STROOPS_PER_XLM).toFixed(4)} XLM`;
}

export async function fundTestnetAccount(publicKey: string): Promise<void> {
  const res = await fetch(
    `https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`
  );
  if (!res.ok) {
    const body = await res.text();
    // Friendbot returns 400 if already funded; ignore if account already exists
    if (!body.toLowerCase().includes("createaccountalreadyexist")) {
      throw new Error(`Friendbot error (${res.status}): ${body.slice(0, 160)}`);
    }
  }
}

export async function connectFreighterWallet(): Promise<{
  address: string;
  network: string;
}> {
  const connected = await freighterApi.isConnected();
  if (!connected.isConnected) {
    throw new Error(
      "Freighter / Varial wallet extension was not detected. Use 1-Click Testnet Sandbox or install Freighter."
    );
  }
  const access = await freighterApi.requestAccess();
  if (access.error || !access.address) {
    throw new Error(access.error?.message || "Wallet access declined");
  }
  const net = await freighterApi.getNetwork();
  if (net.network && net.network.toUpperCase() !== "TESTNET") {
    throw new Error(
      `Wallet is on ${net.network}. Please switch Freighter / Varial to TESTNET.`
    );
  }
  return { address: access.address, network: net.network || "TESTNET" };
}

type TxSigner =
  | { type: "keypair"; keypair: Keypair }
  | { type: "freighter"; publicKey: string };

function extractTelemetry(
  sim: rpc.Api.SimulateTransactionSuccessResponse
): TxTelemetry {
  const rawBuilt = sim.transactionData?.build?.() as
    | {
        resources?: {
          instructions?: number;
          disk_read_bytes?: number;
          diskReadBytes?: number;
          write_bytes?: number;
          writeBytes?: number;
        };
        resource_fee?: string | number;
      }
    | undefined;
  const res = rawBuilt?.resources;
  return {
    instructions: Number(res?.instructions ?? 0),
    diskReadBytes: Number(res?.disk_read_bytes ?? res?.diskReadBytes ?? 0),
    writeBytes: Number(res?.write_bytes ?? res?.writeBytes ?? 0),
    minResourceFeeStroops: Number(sim.minResourceFee ?? rawBuilt?.resource_fee ?? 0),
  };
}

async function invokeContract(
  signer: TxSigner,
  method: string,
  args: xdr.ScVal[]
): Promise<{ hash: string; result: unknown; telemetry: TxTelemetry }> {
  const publicKey =
    signer.type === "keypair" ? signer.keypair.publicKey() : signer.publicKey;
  const account = await server.getAccount(publicKey);

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Stellar RPC simulation failed for ${method}: ${sim.error}`);
  }
  const telemetry = extractTelemetry(sim);
  const prepared = rpc.assembleTransaction(tx, sim).build();

  let signedTx = prepared;
  if (signer.type === "keypair") {
    prepared.sign(signer.keypair);
  } else {
    const signed = await freighterApi.signTransaction(prepared.toXDR(), {
      networkPassphrase: Networks.TESTNET,
      address: signer.publicKey,
    });
    if (signed.error || !signed.signedTxXdr) {
      throw new Error(signed.error?.message || "Transaction signing cancelled");
    }
    signedTx = TransactionBuilder.fromXDR(
      signed.signedTxXdr,
      Networks.TESTNET
    ) as typeof prepared;
  }

  const sent = await server.sendTransaction(signedTx);
  if (sent.status === "ERROR") {
    throw new Error(
      `Stellar RPC rejected ${method}: ${JSON.stringify(sent.errorResult ?? sent)}`
    );
  }

  for (let i = 0; i < 35; i++) {
    await new Promise((r) => setTimeout(r, 1400));
    const status = await server.getTransaction(sent.hash);
    if (status.status === "SUCCESS") {
      const result = status.returnValue
        ? scValToNative(status.returnValue)
        : null;
      return { hash: sent.hash, result, telemetry };
    }
    if (status.status === "FAILED") {
      throw new Error(`On-chain transaction ${method} failed (${sent.hash})`);
    }
  }
  throw new Error(`Timed out waiting for ${method} (${sent.hash})`);
}

async function simulateRead(
  sourcePublicKey: string,
  method: string,
  args: xdr.ScVal[]
): Promise<unknown> {
  const account = await server.getAccount(sourcePublicKey);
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
  if (!sim.result?.retval) {
    return null;
  }
  return scValToNative(sim.result.retval);
}

function parseWithdrawalStatus(raw: unknown): WithdrawalStatusLabel {
  if (typeof raw === "number") {
    const map: WithdrawalStatusLabel[] = [
      "Pending",
      "Executed",
      "CancelledByPq",
      "ApprovedByPq",
    ];
    return map[raw] ?? "Pending";
  }
  if (Array.isArray(raw) && typeof raw[0] === "string") {
    return raw[0] as WithdrawalStatusLabel;
  }
  if (typeof raw === "string") {
    return raw as WithdrawalStatusLabel;
  }
  return "Pending";
}

// Public read-only anchor account on Testnet (from our verified deployer)
const READ_ANCHOR_ACCOUNT =
  "GBZRSPDBL3W5TXPWQSPBPBHY5MW7SLMTSQQNK5PAT3ZMD6DTQ62XLB32";

export async function fetchFullVaultState(
  vaultId: number,
  sourceAccount = READ_ANCHOR_ACCOUNT
): Promise<{
  vault: VaultState;
  envelopes: EnvelopeState[];
  withdrawals: WithdrawalState[];
}> {
  const vIdVal = nativeToScVal(BigInt(vaultId), { type: "u64" });
  const [rawVault, rawEnvelopes, rawWithdrawals] = await Promise.all([
    simulateRead(sourceAccount, "get_vault", [vIdVal]),
    simulateRead(sourceAccount, "get_vault_envelopes", [vIdVal]),
    simulateRead(sourceAccount, "get_vault_withdrawals", [vIdVal]),
  ]);

  const v = rawVault as Record<string, unknown>;
  const pkRaw = v.pq_public_key as Uint8Array | Buffer;
  const pkBytes = pkRaw ? new Uint8Array(pkRaw) : new Uint8Array();

  const vault: VaultState = {
    id: Number(v.id),
    owner: String(v.owner),
    token: String(v.token),
    pqPublicKeyHex: bytesToHex(pkBytes),
    pqPublicKeyBytes: pkBytes.length,
    timelockSecs: Number(v.timelock_secs),
    frozen: Boolean(v.frozen),
    pqNonce: Number(v.pq_nonce),
    createdAt: Number(v.created_at),
  };

  const envelopes: EnvelopeState[] = ((rawEnvelopes as Record<string, unknown>[]) || []).map(
    (e) => {
      const id = Number(e.id);
      return {
        id,
        vaultId: Number(e.vault_id),
        label: String(e.label),
        spendLimitStroops: BigInt(e.spend_limit as bigint | number | string),
        balanceStroops: BigInt(e.balance as bigint | number | string),
        totalSpentStroops: BigInt(e.total_spent as bigint | number | string),
        createdAt: Number(e.created_at),
        muxedWAddress: encodeMuxedContractAddress(id),
      };
    }
  );

  const withdrawals: WithdrawalState[] = (
    (rawWithdrawals as Record<string, unknown>[]) || []
  )
    .map((w) => ({
      id: Number(w.id),
      vaultId: Number(w.vault_id),
      envelopeId: Number(w.envelope_id),
      to: String(w.to),
      amountStroops: BigInt(w.amount as bigint | number | string),
      createdAt: Number(w.created_at),
      unlockAt: Number(w.unlock_at),
      status: parseWithdrawalStatus(w.status),
    }))
    .sort((a, b) => b.id - a.id);

  return { vault, envelopes, withdrawals };
}

export async function createVaultOnChain(
  signer: TxSigner,
  ownerAddress: string,
  pqPublicKeyHex: string,
  timelockSecs: number
): Promise<{ vaultId: number; hash: string; telemetry: TxTelemetry }> {
  const pkBytes = hexToBytes(pqPublicKeyHex);
  const res = await invokeContract(signer, "create_vault", [
    new Address(ownerAddress).toScVal(),
    new Address(XLM_SAC_ID).toScVal(),
    nativeToScVal(Buffer.from(pkBytes), { type: "bytes" }),
    nativeToScVal(BigInt(timelockSecs), { type: "u64" }),
  ]);
  return { vaultId: Number(res.result), hash: res.hash, telemetry: res.telemetry };
}

export async function createEnvelopeOnChain(
  signer: TxSigner,
  vaultId: number,
  label: string,
  spendLimitXlm: number
): Promise<{
  envelopeId: number;
  muxedWAddress: string;
  hash: string;
  telemetry: TxTelemetry;
}> {
  const res = await invokeContract(signer, "create_envelope", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(label, { type: "string" }),
    nativeToScVal(xlmToStroops(spendLimitXlm), { type: "i128" }),
  ]);
  const envelopeId = Number(res.result);
  return {
    envelopeId,
    muxedWAddress: encodeMuxedContractAddress(envelopeId),
    hash: res.hash,
    telemetry: res.telemetry,
  };
}

export async function depositMuxedOnChain(
  signer: TxSigner,
  fromAddress: string,
  muxedWAddress: string,
  amountXlm: number
): Promise<{ hash: string; telemetry: TxTelemetry }> {
  const res = await invokeContract(signer, "deposit_muxed", [
    new Address(fromAddress).toScVal(),
    Address.fromString(muxedWAddress).toScVal(),
    nativeToScVal(xlmToStroops(amountXlm), { type: "i128" }),
  ]);
  return { hash: res.hash, telemetry: res.telemetry };
}

export async function spendOnChain(
  signer: TxSigner,
  envelopeId: number,
  toAddress: string,
  amountXlm: number
): Promise<{
  outcome: "Instant" | "Queued";
  value: number;
  hash: string;
  telemetry: TxTelemetry;
}> {
  const res = await invokeContract(signer, "spend", [
    nativeToScVal(BigInt(envelopeId), { type: "u64" }),
    new Address(toAddress).toScVal(),
    nativeToScVal(xlmToStroops(amountXlm), { type: "i128" }),
  ]);
  if (Array.isArray(res.result)) {
    const tag = String(res.result[0]) === "Queued" ? "Queued" : "Instant";
    return {
      outcome: tag,
      value: Number(res.result[1]),
      hash: res.hash,
      telemetry: res.telemetry,
    };
  }
  return { outcome: "Instant", value: 0, hash: res.hash, telemetry: res.telemetry };
}

export async function executeWithdrawalOnChain(
  signer: TxSigner,
  withdrawalId: number
): Promise<{ hash: string; telemetry: TxTelemetry }> {
  const res = await invokeContract(signer, "execute_withdrawal", [
    nativeToScVal(BigInt(withdrawalId), { type: "u64" }),
  ]);
  return { hash: res.hash, telemetry: res.telemetry };
}

export async function pqFreezeAndCancelOnChain(
  signer: TxSigner,
  vaultId: number,
  withdrawalId: number,
  pqNonce: number,
  pqSecretKeyHex: string
): Promise<{ hash: string; signatureBytes: number; telemetry: TxTelemetry }> {
  const msg = buildActionMessage("FREEZE:", vaultId, withdrawalId, pqNonce);
  const { signature: sig, signMs } = signMlDsa44Timed(msg, pqSecretKeyHex);
  const res = await invokeContract(signer, "pq_freeze_and_cancel", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(BigInt(withdrawalId), { type: "u64" }),
    nativeToScVal(Buffer.from(sig), { type: "bytes" }),
  ]);
  return {
    hash: res.hash,
    signatureBytes: sig.length,
    telemetry: { ...res.telemetry, mlDsaSignMs: signMs },
  };
}

export async function pqApproveWithdrawalOnChain(
  signer: TxSigner,
  vaultId: number,
  withdrawalId: number,
  pqNonce: number,
  pqSecretKeyHex: string
): Promise<{ hash: string; signatureBytes: number; telemetry: TxTelemetry }> {
  const msg = buildActionMessage("APPROVE:", vaultId, withdrawalId, pqNonce);
  const { signature: sig, signMs } = signMlDsa44Timed(msg, pqSecretKeyHex);
  const res = await invokeContract(signer, "pq_approve_withdrawal", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(BigInt(withdrawalId), { type: "u64" }),
    nativeToScVal(Buffer.from(sig), { type: "bytes" }),
  ]);
  return {
    hash: res.hash,
    signatureBytes: sig.length,
    telemetry: { ...res.telemetry, mlDsaSignMs: signMs },
  };
}

export async function pqUnfreezeAndRotateOnChain(
  signer: TxSigner,
  vaultId: number,
  newOwnerAddress: string,
  pqNonce: number,
  pqSecretKeyHex: string
): Promise<{ hash: string; signatureBytes: number; telemetry: TxTelemetry }> {
  const msg = buildRotateMessage(vaultId, pqNonce, newOwnerAddress);
  const { signature: sig, signMs } = signMlDsa44Timed(msg, pqSecretKeyHex);
  const res = await invokeContract(signer, "pq_unfreeze_and_rotate", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    new Address(newOwnerAddress).toScVal(),
    nativeToScVal(Buffer.from(sig), { type: "bytes" }),
  ]);
  return {
    hash: res.hash,
    signatureBytes: sig.length,
    telemetry: { ...res.telemetry, mlDsaSignMs: signMs },
  };
}

export async function pqUpdateLimitOnChain(
  signer: TxSigner,
  vaultId: number,
  envelopeId: number,
  newLimitXlm: number,
  pqNonce: number,
  pqSecretKeyHex: string
): Promise<{ hash: string; signatureBytes: number; telemetry: TxTelemetry }> {
  const newLimitStroops = xlmToStroops(newLimitXlm);
  const msg = buildLimitMessage(vaultId, envelopeId, newLimitStroops, pqNonce);
  const { signature: sig, signMs } = signMlDsa44Timed(msg, pqSecretKeyHex);
  const res = await invokeContract(signer, "pq_update_limit", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(BigInt(envelopeId), { type: "u64" }),
    nativeToScVal(newLimitStroops, { type: "i128" }),
    nativeToScVal(Buffer.from(sig), { type: "bytes" }),
  ]);
  return {
    hash: res.hash,
    signatureBytes: sig.length,
    telemetry: { ...res.telemetry, mlDsaSignMs: signMs },
  };
}

export async function pqEmergencyFreezeVaultOnChain(
  signer: TxSigner,
  vaultId: number,
  pqNonce: number,
  pqSecretKeyHex: string
): Promise<{ hash: string; signatureBytes: number; telemetry: TxTelemetry }> {
  const msg = buildPanicMessage(vaultId, pqNonce);
  const { signature: sig, signMs } = signMlDsa44Timed(msg, pqSecretKeyHex);
  const res = await invokeContract(signer, "pq_emergency_freeze_vault", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(Buffer.from(sig), { type: "bytes" }),
  ]);
  return {
    hash: res.hash,
    signatureBytes: sig.length,
    telemetry: { ...res.telemetry, mlDsaSignMs: signMs },
  };
}

/**
 * Permissionless air-gapped relayer helpers: broadcast a 2,420-byte ML-DSA-44 signature
 * generated completely offline via `node sdk/cli.mjs sign` or cold storage without exposing the secret key.
 */
export async function relayPreSignedPqPanicFreezeOnChain(
  signer: TxSigner,
  vaultId: number,
  signatureHex: string
): Promise<{ hash: string; signatureBytes: number; telemetry: TxTelemetry }> {
  const sig = hexToBytes(signatureHex.trim());
  if (sig.length !== 2420) {
    throw new Error(`Expected 2,420-byte ML-DSA-44 signature (4,840 hex chars), got ${sig.length} bytes.`);
  }
  const res = await invokeContract(signer, "pq_emergency_freeze_vault", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(Buffer.from(sig), { type: "bytes" }),
  ]);
  return { hash: res.hash, signatureBytes: sig.length, telemetry: res.telemetry };
}

export async function relayPreSignedPqRotateOnChain(
  signer: TxSigner,
  vaultId: number,
  newOwnerAddress: string,
  signatureHex: string
): Promise<{ hash: string; signatureBytes: number; telemetry: TxTelemetry }> {
  const sig = hexToBytes(signatureHex.trim());
  if (sig.length !== 2420) {
    throw new Error(`Expected 2,420-byte ML-DSA-44 signature (4,840 hex chars), got ${sig.length} bytes.`);
  }
  const res = await invokeContract(signer, "pq_unfreeze_and_rotate", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    new Address(newOwnerAddress).toScVal(),
    nativeToScVal(Buffer.from(sig), { type: "bytes" }),
  ]);
  return { hash: res.hash, signatureBytes: sig.length, telemetry: res.telemetry };
}

export async function relayPreSignedPqFreezeWithdrawalOnChain(
  signer: TxSigner,
  vaultId: number,
  withdrawalId: number,
  signatureHex: string
): Promise<{ hash: string; signatureBytes: number; telemetry: TxTelemetry }> {
  const sig = hexToBytes(signatureHex.trim());
  if (sig.length !== 2420) {
    throw new Error(`Expected 2,420-byte ML-DSA-44 signature (4,840 hex chars), got ${sig.length} bytes.`);
  }
  const res = await invokeContract(signer, "pq_freeze_and_cancel", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(BigInt(withdrawalId), { type: "u64" }),
    nativeToScVal(Buffer.from(sig), { type: "bytes" }),
  ]);
  return { hash: res.hash, signatureBytes: sig.length, telemetry: res.telemetry };
}

/**
 * Live negative cryptographic proof: flips 1 bit in a real 2,420-byte ML-DSA-44 signature
 * and simulates `pq_emergency_freeze_vault` against live Stellar Protocol 30 RPC to prove on-chain rejection.
 */
export async function testForgedMlDsaSignatureOnChain(
  sourcePublicKey: string,
  vaultId: number,
  pqNonce: number,
  pqSecretKeyHex: string
): Promise<{ rejected: boolean; rpcError: string; flippedByteHex: string }> {
  const msg = buildPanicMessage(vaultId, pqNonce);
  const validSig = signMlDsa44(msg, pqSecretKeyHex);
  const forged = new Uint8Array(validSig);
  const origByte = forged[0];
  forged[0] ^= 0x01;
  const flippedByteHex = `0x${origByte.toString(16).padStart(2, "0")} -> 0x${forged[0].toString(16).padStart(2, "0")}`;

  const account = await server.getAccount(sourcePublicKey);
  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      contract.call(
        "pq_emergency_freeze_vault",
        nativeToScVal(BigInt(vaultId), { type: "u64" }),
        nativeToScVal(Buffer.from(forged), { type: "bytes" })
      )
    )
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    return {
      rejected: true,
      rpcError: sim.error,
      flippedByteHex,
    };
  }
  return {
    rejected: false,
    rpcError: "Unexpectedly accepted!",
    flippedByteHex,
  };
}

export async function launchOneClickSandbox(
  onProgress: (step: string) => void
): Promise<{ keys: SandboxKeys; audits: AuditEntry[] }> {
  const audits: AuditEntry[] = [];

  onProgress("Generating & funding 3 fresh Stellar Testnet accounts via Friendbot...");
  const hot = Keypair.random();
  const vendor = Keypair.random();
  const recovery = Keypair.random();

  await Promise.all([
    fundTestnetAccount(hot.publicKey()),
    fundTestnetAccount(vendor.publicKey()),
    fundTestnetAccount(recovery.publicKey()),
  ]);

  onProgress("Generating NIST FIPS 204 ML-DSA-44 post-quantum guardian keypair (1,312 B pk)...");
  const pq = generateMlDsa44Keypair();
  const hotSigner: TxSigner = { type: "keypair", keypair: hot };

  onProgress("Creating multi-envelope QuantumVault on Stellar Testnet (Protocol 30)...");
  const v = await createVaultOnChain(hotSigner, hot.publicKey(), pq.publicKeyHex, 90);
  audits.unshift({
    id: crypto.randomUUID(),
    action: "create_vault",
    capTag: "PROTOCOL 30",
    detail: `Vault #${v.vaultId} initialized · 90s timelock · ML-DSA-44 guardian bound`,
    txHash: v.hash,
    timestamp: Date.now(),
    meta: "1,312 B ML-DSA-44 pk",
    telemetry: v.telemetry,
  });

  onProgress("Creating budget envelope 'Cloud Infra' (50 XLM instant cap)...");
  const env1 = await createEnvelopeOnChain(hotSigner, v.vaultId, "Cloud Infra", 50);
  audits.unshift({
    id: crypto.randomUUID(),
    action: "create_envelope",
    capTag: "CAP-84",
    detail: `Envelope #${env1.envelopeId} ('Cloud Infra', cap 50 XLM) → ${shortenAddress(env1.muxedWAddress, 8, 6)}`,
    txHash: env1.hash,
    timestamp: Date.now(),
    telemetry: env1.telemetry,
  });

  onProgress("Routing 250 XLM deposit via CAP-84 W... Muxed Contract Address...");
  const dep = await depositMuxedOnChain(
    hotSigner,
    hot.publicKey(),
    env1.muxedWAddress,
    250
  );
  audits.unshift({
    id: crypto.randomUUID(),
    action: "deposit_muxed",
    capTag: "CAP-84",
    detail: `Deposited 250 XLM to W... muxed address (Envelope #${env1.envelopeId})`,
    txHash: dep.hash,
    timestamp: Date.now(),
    meta: shortenAddress(env1.muxedWAddress, 8, 6),
    telemetry: dep.telemetry,
  });

  return {
    keys: {
      vaultId: v.vaultId,
      hotSecret: hot.secret(),
      hotPublic: hot.publicKey(),
      vendorPublic: vendor.publicKey(),
      recoverySecret: recovery.secret(),
      recoveryPublic: recovery.publicKey(),
      pqPublicKeyHex: pq.publicKeyHex,
      pqSecretKeyHex: pq.secretKeyHex,
    },
    audits,
  };
}

export { Keypair };
