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
import { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import freighterApi from "@stellar/freighter-api";

export const STELLAR_RPC_URL =
  process.env.NEXT_PUBLIC_STELLAR_RPC_URL ||
  "https://soroban-testnet.stellar.org";

export const CONTRACT_ID =
  process.env.NEXT_PUBLIC_QUANTUM_VAULT_CONTRACT_ID ||
  "CBBCSICSATLGDPH7QPOXDACNRES2RN4NB6UGYULQWMFXJF4K2DRH7HUF";

export const XLM_SAC_ID =
  process.env.NEXT_PUBLIC_XLM_SAC_CONTRACT_ID ||
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

export const PQ_CONTEXT_LABEL = "quantum-vault:v1:testnet";
export const PQ_CONTEXT_BYTES = new TextEncoder().encode(PQ_CONTEXT_LABEL);
export const STROOPS_PER_XLM = 10_000_000;

export type PqAlgCode = 44 | 65 | 87;
export type SignerMode = "sandbox" | "freighter" | "readonly";

export interface PqAlgorithmSpec {
  code: PqAlgCode;
  name: string;
  nistLevel: string;
  pkBytes: number;
  skBytes: number;
  sigBytes: number;
  hostFn: string;
}

export const PQ_SPECS: Record<PqAlgCode, PqAlgorithmSpec> = {
  44: {
    code: 44,
    name: "ML-DSA-44",
    nistLevel: "NIST L2",
    pkBytes: 1312,
    skBytes: 2560,
    sigBytes: 2420,
    hostFn: "ml_dsa_44_verify",
  },
  65: {
    code: 65,
    name: "ML-DSA-65",
    nistLevel: "NIST L3 · CNSA 2.0",
    pkBytes: 1952,
    skBytes: 4032,
    sigBytes: 3309,
    hostFn: "ml_dsa_65_verify",
  },
  87: {
    code: 87,
    name: "ML-DSA-87",
    nistLevel: "NIST L5 · Max PQ",
    pkBytes: 2592,
    skBytes: 4896,
    sigBytes: 4627,
    hostFn: "ml_dsa_87_verify",
  },
};

export function getPqSpec(code: number): PqAlgorithmSpec {
  if (code === 65) return PQ_SPECS[65];
  if (code === 87) return PQ_SPECS[87];
  return PQ_SPECS[44];
}

function getMlDsaImpl(code: PqAlgCode) {
  if (code === 65) return ml_dsa65;
  if (code === 87) return ml_dsa87;
  return ml_dsa44;
}

export interface GuardianKeyEntry {
  index: number;
  role: string;
  publicKeyHex: string;
  secretKeyHex: string;
}

export interface VaultState {
  id: number;
  owner: string;
  token: string;
  pqAlgorithm: PqAlgCode;
  pqGuardiansHex: string[];
  pqThreshold: number;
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

export interface WatchtowerEventItem {
  id: string;
  ledger: number;
  closedAt: string;
  eventName: string;
  vaultId: number | null;
  txHash: string;
  summary: string;
  severity: "alert" | "pq" | "info";
}

export interface PqBenchmarkRow {
  code: PqAlgCode;
  name: string;
  nistLevel: string;
  pkBytes: number;
  sigBytes: number;
  signMs: number;
  cpuInsns: number;
  feeStroops: number;
  verifiedOnChain: boolean;
}

export interface SandboxKeys {
  vaultId: number;
  pqAlgorithm: PqAlgCode;
  pqThreshold: number;
  hotSecret: string;
  hotPublic: string;
  vendorPublic: string;
  recoverySecret: string;
  recoveryPublic: string;
  guardians: GuardianKeyEntry[];
}

export interface SandboxPreset {
  id: "quorum65" | "solo44" | "sovereign87";
  label: string;
  sublabel: string;
  alg: PqAlgCode;
  threshold: number;
  roles: string[];
}

export const SANDBOX_PRESETS: SandboxPreset[] = [
  {
    id: "quorum65",
    label: "ML-DSA-65 · 2-of-3 Quorum",
    sublabel: "CNSA 2.0 · CFO + CTO + Legal",
    alg: 65,
    threshold: 2,
    roles: ["CFO Cold Key", "CTO Cold Key", "Legal Guardian"],
  },
  {
    id: "solo44",
    label: "ML-DSA-44 · 1-of-1",
    sublabel: "NIST L2 · Fastest Startup",
    alg: 44,
    threshold: 1,
    roles: ["Primary Guardian"],
  },
  {
    id: "sovereign87",
    label: "ML-DSA-87 · 1-of-1",
    sublabel: "NIST L5 · Max Quantum",
    alg: 87,
    threshold: 1,
    roles: ["Sovereign Guardian"],
  },
];

const server = new rpc.Server(STELLAR_RPC_URL);
const contract = new Contract(CONTRACT_ID);

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/i, "");
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error("Invalid hex payload: must contain an even number of hexadecimal characters");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function isValidStellarAddress(addr: string): boolean {
  const trimmed = addr.trim();
  return (
    StrKey.isValidEd25519PublicKey(trimmed) || StrKey.isValidContract(trimmed)
  );
}

export function formatXlm(stroops: bigint): string {
  const whole = stroops / BigInt(STROOPS_PER_XLM);
  const frac = stroops % BigInt(STROOPS_PER_XLM);
  const fracStr = frac.toString().padStart(7, "0").replace(/0+$/, "");
  return fracStr
    ? `${whole.toLocaleString("en-US")}.${fracStr}`
    : whole.toLocaleString("en-US");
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

export function encodeMuxedContractAddress(
  envelopeId: number | bigint,
  contractId = CONTRACT_ID
): string {
  const rawContract = StrKey.decodeContract(contractId);
  const idBuf = Buffer.alloc(8);
  idBuf.writeBigUInt64BE(BigInt(envelopeId));
  return StrKey.encodeMuxedContract(
    Buffer.concat([Buffer.from(rawContract), idBuf])
  );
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

export async function buildGuardiansRotateMessage(
  vaultId: number,
  nonce: number,
  newAlg: PqAlgCode,
  newThreshold: number,
  newGuardiansHex: string[]
): Promise<Uint8Array> {
  const spec = getPqSpec(newAlg);
  const keyBufs = newGuardiansHex.map((hex) => {
    const bytes = hexToBytes(hex);
    if (bytes.length !== spec.pkBytes) {
      throw new Error(`Expected ${spec.pkBytes}-byte ${spec.name} key`);
    }
    return Buffer.from(bytes);
  });
  const concat = Buffer.concat(keyBufs);
  const hashBuf = await crypto.subtle.digest("SHA-256", new Uint8Array(concat));

  const prefixBuf = Buffer.from("GUARDIANS:", "utf8");
  const vBuf = Buffer.alloc(8);
  vBuf.writeBigUInt64BE(BigInt(vaultId));
  const nBuf = Buffer.alloc(8);
  nBuf.writeBigUInt64BE(BigInt(nonce));
  const algBuf = Buffer.alloc(4);
  algBuf.writeUInt32BE(newAlg);
  const thrBuf = Buffer.alloc(4);
  thrBuf.writeUInt32BE(newThreshold);
  return new Uint8Array(
    Buffer.concat([prefixBuf, vBuf, nBuf, algBuf, thrBuf, Buffer.from(hashBuf)])
  );
}

export function generateMlDsaKeypair(alg: PqAlgCode = 44): {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  publicKeyHex: string;
  secretKeyHex: string;
} {
  const keys = getMlDsaImpl(alg).keygen();
  return {
    publicKey: keys.publicKey,
    secretKey: keys.secretKey,
    publicKeyHex: bytesToHex(keys.publicKey),
    secretKeyHex: bytesToHex(keys.secretKey),
  };
}

export function signMlDsaTimed(
  alg: PqAlgCode,
  message: Uint8Array,
  secretKeyHex: string
): { signature: Uint8Array; signMs: number } {
  const sk = hexToBytes(secretKeyHex);
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const signature = getMlDsaImpl(alg).sign(message, sk, {
    context: PQ_CONTEXT_BYTES,
  });
  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  return { signature, signMs: Number((t1 - t0).toFixed(2)) };
}

export function verifyMlDsaLocal(
  alg: PqAlgCode,
  signatureHex: string,
  payloadHex: string,
  publicKeyHex: string
): boolean {
  try {
    const spec = getPqSpec(alg);
    const sig = hexToBytes(signatureHex);
    const msg = hexToBytes(payloadHex);
    const pk = hexToBytes(publicKeyHex);
    if (sig.length !== spec.sigBytes || pk.length !== spec.pkBytes) return false;
    return getMlDsaImpl(alg).verify(sig, msg, pk, { context: PQ_CONTEXT_BYTES });
  } catch {
    return false;
  }
}

export interface SignedGuardianProof {
  guardianIndex: number;
  signature: Uint8Array;
}

function guardiansToScVal(publicKeyHexList: string[]): xdr.ScVal {
  return xdr.ScVal.scvVec(
    publicKeyHexList.map((hex) =>
      nativeToScVal(Buffer.from(hexToBytes(hex)), { type: "bytes" })
    )
  );
}

function proofsToScVal(proofs: SignedGuardianProof[]): xdr.ScVal {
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

export function signQuorumTimed(
  alg: PqAlgCode,
  message: Uint8Array,
  signers: GuardianKeyEntry[]
): { proofs: SignedGuardianProof[]; totalSignMs: number; totalSigBytes: number } {
  let totalSignMs = 0;
  let totalSigBytes = 0;
  const proofs: SignedGuardianProof[] = signers.map((g) => {
    const { signature, signMs } = signMlDsaTimed(alg, message, g.secretKeyHex);
    totalSignMs += signMs;
    totalSigBytes += signature.length;
    return { guardianIndex: g.index, signature };
  });
  return {
    proofs,
    totalSignMs: Number(totalSignMs.toFixed(2)),
    totalSigBytes,
  };
}

export async function fundTestnetAccount(publicKey: string): Promise<void> {
  const res = await fetch(
    `https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`
  );
  if (!res.ok) {
    const body = await res.text();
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
  if (net.network && !net.network.toUpperCase().includes("TESTNET")) {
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
): Promise<{ value: unknown; telemetry: TxTelemetry }> {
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
  return {
    value: sim.result?.retval ? scValToNative(sim.result.retval) : null,
    telemetry: extractTelemetry(sim),
  };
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

function parsePqAlgorithm(raw: unknown): PqAlgCode {
  const num = Number(raw);
  if (num === 65) return 65;
  if (num === 87) return 87;
  return 44;
}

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
  let rawVaultRes: { value: unknown; telemetry: TxTelemetry };
  let rawEnvelopesRes: { value: unknown; telemetry: TxTelemetry };
  let rawWithdrawalsRes: { value: unknown; telemetry: TxTelemetry };
  try {
    [rawVaultRes, rawEnvelopesRes, rawWithdrawalsRes] = await Promise.all([
      simulateRead(sourceAccount, "get_vault", [vIdVal]),
      simulateRead(sourceAccount, "get_vault_envelopes", [vIdVal]),
      simulateRead(sourceAccount, "get_vault_withdrawals", [vIdVal]),
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("Error(Contract, #1)")) {
      throw new Error(
        `Vault #${vaultId} does not exist on Testnet yet (try inspecting Vault #1 or #2).`
      );
    }
    throw err;
  }

  const v = rawVaultRes.value as Record<string, unknown>;
  const alg = parsePqAlgorithm(v.pq_algorithm);
  const rawGuardians = (v.pq_guardians as Array<Uint8Array | Buffer>) || [];
  const pqGuardiansHex = rawGuardians.map((g) => bytesToHex(new Uint8Array(g)));

  const vault: VaultState = {
    id: Number(v.id),
    owner: String(v.owner),
    token: String(v.token),
    pqAlgorithm: alg,
    pqGuardiansHex,
    pqThreshold: Number(v.pq_threshold ?? 1),
    pqPublicKeyBytes: getPqSpec(alg).pkBytes,
    timelockSecs: Number(v.timelock_secs),
    frozen: Boolean(v.frozen),
    pqNonce: Number(v.pq_nonce),
    createdAt: Number(v.created_at),
  };

  const envelopes: EnvelopeState[] = (
    (rawEnvelopesRes.value as Record<string, unknown>[]) || []
  ).map((e) => {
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
  });

  const withdrawals: WithdrawalState[] = (
    (rawWithdrawalsRes.value as Record<string, unknown>[]) || []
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

/**
 * Runs a live empirical Stellar Protocol 30 CAP-87 benchmark comparing
 * `ml_dsa_44_verify`, `ml_dsa_65_verify`, and `ml_dsa_87_verify` via read-only RPC simulation.
 */
export async function runLiveProtocol30Benchmark(): Promise<PqBenchmarkRow[]> {
  const testMsg = new TextEncoder().encode("BENCH:quantum-vault-protocol-30");
  const tiers: PqAlgCode[] = [44, 65, 87];

  const rows = await Promise.all(
    tiers.map(async (code) => {
      const spec = getPqSpec(code);
      const kp = generateMlDsaKeypair(code);
      const { signature, signMs } = signMlDsaTimed(
        code,
        testMsg,
        kp.secretKeyHex
      );

      const res = await simulateRead(READ_ANCHOR_ACCOUNT, "bench_verify_pq", [
        nativeToScVal(code, { type: "u32" }),
        nativeToScVal(Buffer.from(kp.publicKey), { type: "bytes" }),
        nativeToScVal(Buffer.from(testMsg), { type: "bytes" }),
        nativeToScVal(Buffer.from(signature), { type: "bytes" }),
      ]);

      return {
        code,
        name: spec.name,
        nistLevel: spec.nistLevel,
        pkBytes: spec.pkBytes,
        sigBytes: spec.sigBytes,
        signMs,
        cpuInsns: res.telemetry.instructions,
        feeStroops: res.telemetry.minResourceFeeStroops,
        verifiedOnChain: Boolean(res.value),
      };
    })
  );

  return rows;
}

/**
 * Fetches live Soroban `#[contractevent]` emissions from Stellar Protocol 30 RPC (`getEvents`)
 * powering the built-in Watchtower security monitor.
 */
export async function fetchWatchtowerEvents(
  filterVaultId?: number
): Promise<{ latestLedger: number; events: WatchtowerEventItem[] }> {
  const latest = await server.getLatestLedger();
  const startLedger = Math.max(1, latest.sequence - 2500);
  const res = await server.getEvents({
    startLedger,
    filters: [{ type: "contract", contractIds: [CONTRACT_ID] }],
    limit: 50,
  });

  const items: WatchtowerEventItem[] = [];
  for (const ev of res.events || []) {
    const topics = (ev.topic || []).map((t) => {
      try {
        return scValToNative(t);
      } catch {
        return String(t);
      }
    });
    let val: Record<string, unknown> = {};
    try {
      const decoded = scValToNative(ev.value);
      if (decoded && typeof decoded === "object") {
        val = decoded as Record<string, unknown>;
      }
    } catch {
      val = {};
    }

    const eventName = String(topics[0] || "event");
    const vId = topics[1] !== undefined ? Number(topics[1]) : null;
    if (filterVaultId !== undefined && vId !== null && vId !== filterVaultId) {
      continue;
    }

    let summary = `Vault #${vId ?? "?"}`;
    let severity: "alert" | "pq" | "info" = "info";

    if (eventName === "withdrawal_queued") {
      severity = "alert";
      const amt = val.amount ? formatXlm(BigInt(val.amount as bigint | string | number)) : "?";
      summary = `ALERT: ${amt} XLM trapped in timelock (Withdrawal #${topics[2] ?? "?"})`;
    } else if (eventName === "pq_freeze_cancelled") {
      severity = "pq";
      const amt = val.refunded_amount
        ? formatXlm(BigInt(val.refunded_amount as bigint | string | number))
        : "?";
      summary = `PQ Kill-Switch (${val.quorum_verified ?? 1} sigs): cancelled #${topics[2] ?? "?"}, refunded ${amt} XLM`;
    } else if (eventName === "pq_owner_rotated") {
      severity = "pq";
      summary = `PQ Recovery (${val.quorum_verified ?? 1} sigs): rotated owner → ${shortenAddress(String(val.new_owner ?? ""))}`;
    } else if (eventName === "pq_limit_updated") {
      severity = "pq";
      const lim = val.new_limit ? formatXlm(BigInt(val.new_limit as bigint | string | number)) : "?";
      summary = `PQ Policy (${val.quorum_verified ?? 1} sigs): Envelope #${topics[2] ?? "?"} cap → ${lim} XLM`;
    } else if (eventName === "pq_panic_frozen") {
      severity = "pq";
      summary = `Proactive PQ Panic Freeze (${val.quorum_verified ?? 1} sigs) · nonce #${val.pq_nonce ?? "?"}`;
    } else if (eventName === "muxed_deposited") {
      const amt = val.amount ? formatXlm(BigInt(val.amount as bigint | string | number)) : "?";
      summary = `CAP-84 W... deposit: +${amt} XLM → Envelope #${topics[2] ?? "?"}`;
    } else if (eventName === "instant_spent") {
      const amt = val.amount ? formatXlm(BigInt(val.amount as bigint | string | number)) : "?";
      summary = `Instant spend: ${amt} XLM from Envelope #${topics[2] ?? "?"}`;
    } else if (eventName === "vault_created") {
      summary = `Vault #${vId ?? "?"} created · ML-DSA-${val.pq_algorithm ?? 44} (${val.pq_threshold ?? 1}-of-${val.guardian_count ?? 1})`;
    } else if (eventName === "envelope_created") {
      summary = `Envelope #${topics[2] ?? "?"} '${String(val.label ?? "")}' created`;
    }

    items.push({
      id: ev.id,
      ledger: ev.ledger,
      closedAt: ev.ledgerClosedAt || "",
      eventName,
      vaultId: vId,
      txHash: ev.txHash || "",
      summary,
      severity,
    });
  }

  return {
    latestLedger: Number(res.latestLedger || latest.sequence),
    events: items.reverse(),
  };
}

export async function createVaultOnChain(
  signer: TxSigner,
  ownerAddress: string,
  pqAlgorithm: PqAlgCode,
  pqGuardiansHex: string[],
  pqThreshold: number,
  timelockSecs: number
): Promise<{ vaultId: number; hash: string; telemetry: TxTelemetry }> {
  const res = await invokeContract(signer, "create_vault", [
    new Address(ownerAddress).toScVal(),
    new Address(XLM_SAC_ID).toScVal(),
    nativeToScVal(pqAlgorithm, { type: "u32" }),
    guardiansToScVal(pqGuardiansHex),
    nativeToScVal(pqThreshold, { type: "u32" }),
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
  alg: PqAlgCode,
  quorumSigners: GuardianKeyEntry[]
): Promise<{
  hash: string;
  totalSigBytes: number;
  quorumCount: number;
  telemetry: TxTelemetry;
}> {
  const msg = buildActionMessage("FREEZE:", vaultId, withdrawalId, pqNonce);
  const { proofs, totalSignMs, totalSigBytes } = signQuorumTimed(
    alg,
    msg,
    quorumSigners
  );
  const res = await invokeContract(signer, "pq_freeze_and_cancel", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(BigInt(withdrawalId), { type: "u64" }),
    proofsToScVal(proofs),
  ]);
  return {
    hash: res.hash,
    totalSigBytes,
    quorumCount: proofs.length,
    telemetry: { ...res.telemetry, mlDsaSignMs: totalSignMs },
  };
}

export async function pqApproveWithdrawalOnChain(
  signer: TxSigner,
  vaultId: number,
  withdrawalId: number,
  pqNonce: number,
  alg: PqAlgCode,
  quorumSigners: GuardianKeyEntry[]
): Promise<{
  hash: string;
  totalSigBytes: number;
  quorumCount: number;
  telemetry: TxTelemetry;
}> {
  const msg = buildActionMessage("APPROVE:", vaultId, withdrawalId, pqNonce);
  const { proofs, totalSignMs, totalSigBytes } = signQuorumTimed(
    alg,
    msg,
    quorumSigners
  );
  const res = await invokeContract(signer, "pq_approve_withdrawal", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(BigInt(withdrawalId), { type: "u64" }),
    proofsToScVal(proofs),
  ]);
  return {
    hash: res.hash,
    totalSigBytes,
    quorumCount: proofs.length,
    telemetry: { ...res.telemetry, mlDsaSignMs: totalSignMs },
  };
}

export async function pqUnfreezeAndRotateOnChain(
  signer: TxSigner,
  vaultId: number,
  newOwnerAddress: string,
  pqNonce: number,
  alg: PqAlgCode,
  quorumSigners: GuardianKeyEntry[]
): Promise<{
  hash: string;
  totalSigBytes: number;
  quorumCount: number;
  telemetry: TxTelemetry;
}> {
  const msg = buildRotateMessage(vaultId, pqNonce, newOwnerAddress);
  const { proofs, totalSignMs, totalSigBytes } = signQuorumTimed(
    alg,
    msg,
    quorumSigners
  );
  const res = await invokeContract(signer, "pq_unfreeze_and_rotate", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    new Address(newOwnerAddress).toScVal(),
    proofsToScVal(proofs),
  ]);
  return {
    hash: res.hash,
    totalSigBytes,
    quorumCount: proofs.length,
    telemetry: { ...res.telemetry, mlDsaSignMs: totalSignMs },
  };
}

export async function pqUpdateLimitOnChain(
  signer: TxSigner,
  vaultId: number,
  envelopeId: number,
  newLimitXlm: number,
  pqNonce: number,
  alg: PqAlgCode,
  quorumSigners: GuardianKeyEntry[]
): Promise<{
  hash: string;
  totalSigBytes: number;
  quorumCount: number;
  telemetry: TxTelemetry;
}> {
  const newLimitStroops = xlmToStroops(newLimitXlm);
  const msg = buildLimitMessage(vaultId, envelopeId, newLimitStroops, pqNonce);
  const { proofs, totalSignMs, totalSigBytes } = signQuorumTimed(
    alg,
    msg,
    quorumSigners
  );
  const res = await invokeContract(signer, "pq_update_limit", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(BigInt(envelopeId), { type: "u64" }),
    nativeToScVal(newLimitStroops, { type: "i128" }),
    proofsToScVal(proofs),
  ]);
  return {
    hash: res.hash,
    totalSigBytes,
    quorumCount: proofs.length,
    telemetry: { ...res.telemetry, mlDsaSignMs: totalSignMs },
  };
}

export async function pqEmergencyFreezeVaultOnChain(
  signer: TxSigner,
  vaultId: number,
  pqNonce: number,
  alg: PqAlgCode,
  quorumSigners: GuardianKeyEntry[]
): Promise<{
  hash: string;
  totalSigBytes: number;
  quorumCount: number;
  telemetry: TxTelemetry;
}> {
  const msg = buildPanicMessage(vaultId, pqNonce);
  const { proofs, totalSignMs, totalSigBytes } = signQuorumTimed(
    alg,
    msg,
    quorumSigners
  );
  const res = await invokeContract(signer, "pq_emergency_freeze_vault", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    proofsToScVal(proofs),
  ]);
  return {
    hash: res.hash,
    totalSigBytes,
    quorumCount: proofs.length,
    telemetry: { ...res.telemetry, mlDsaSignMs: totalSignMs },
  };
}

/**
 * Live zero-downtime post-quantum security tier & quorum upgrade (`pq_rotate_guardians`):
 * Upgrades an active vault across NIST FIPS 204 tiers (e.g. ML-DSA-44 -> 2-of-3 ML-DSA-65 -> ML-DSA-87)
 * without moving funds or changing CAP-84 W... deposit addresses.
 */
export async function pqRotateGuardiansOnChain(
  signer: TxSigner,
  vaultId: number,
  currentNonce: number,
  currentAlg: PqAlgCode,
  currentQuorumSigners: GuardianKeyEntry[],
  targetAlg: PqAlgCode,
  targetRoles: string[],
  targetThreshold: number
): Promise<{
  hash: string;
  newGuardians: GuardianKeyEntry[];
  totalSigBytes: number;
  quorumCount: number;
  telemetry: TxTelemetry;
}> {
  const newGuardians: GuardianKeyEntry[] = targetRoles.map((role, index) => {
    const kp = generateMlDsaKeypair(targetAlg);
    return {
      index,
      role,
      publicKeyHex: kp.publicKeyHex,
      secretKeyHex: kp.secretKeyHex,
    };
  });
  const newGuardiansHex = newGuardians.map((g) => g.publicKeyHex);
  const msg = await buildGuardiansRotateMessage(
    vaultId,
    currentNonce,
    targetAlg,
    targetThreshold,
    newGuardiansHex
  );
  const { proofs, totalSignMs, totalSigBytes } = signQuorumTimed(
    currentAlg,
    msg,
    currentQuorumSigners
  );
  const res = await invokeContract(signer, "pq_rotate_guardians", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    nativeToScVal(targetAlg, { type: "u32" }),
    guardiansToScVal(newGuardiansHex),
    nativeToScVal(targetThreshold, { type: "u32" }),
    proofsToScVal(proofs),
  ]);
  return {
    hash: res.hash,
    newGuardians,
    totalSigBytes,
    quorumCount: proofs.length,
    telemetry: { ...res.telemetry, mlDsaSignMs: totalSignMs },
  };
}

/**
 * Permissionless Air-Gapped Relayer: combines an offline-signed primary ML-DSA hex signature
 * (from `sdk/cli.mjs sign`) with any required co-signers for M-of-N quorums and broadcasts on-chain.
 */
export async function relayPreSignedQuorumOnChain(
  signer: TxSigner,
  action: "panic" | "rotate" | "freeze",
  vaultId: number,
  proofs: SignedGuardianProof[],
  opts?: { newOwnerAddress?: string; withdrawalId?: number }
): Promise<{ hash: string; totalSigBytes: number; telemetry: TxTelemetry }> {
  const totalSigBytes = proofs.reduce((acc, p) => acc + p.signature.length, 0);
  if (action === "freeze" && opts?.withdrawalId !== undefined) {
    const res = await invokeContract(signer, "pq_freeze_and_cancel", [
      nativeToScVal(BigInt(vaultId), { type: "u64" }),
      nativeToScVal(BigInt(opts.withdrawalId), { type: "u64" }),
      proofsToScVal(proofs),
    ]);
    return { hash: res.hash, totalSigBytes, telemetry: res.telemetry };
  }
  if (action === "rotate" && opts?.newOwnerAddress) {
    const res = await invokeContract(signer, "pq_unfreeze_and_rotate", [
      nativeToScVal(BigInt(vaultId), { type: "u64" }),
      new Address(opts.newOwnerAddress).toScVal(),
      proofsToScVal(proofs),
    ]);
    return { hash: res.hash, totalSigBytes, telemetry: res.telemetry };
  }
  const res = await invokeContract(signer, "pq_emergency_freeze_vault", [
    nativeToScVal(BigInt(vaultId), { type: "u64" }),
    proofsToScVal(proofs),
  ]);
  return { hash: res.hash, totalSigBytes, telemetry: res.telemetry };
}

/**
 * Live negative cryptographic proof: flips 1 bit in a real NIST FIPS 204 ML-DSA signature
 * (44, 65, or 87) and simulates `pq_emergency_freeze_vault` against live Stellar Protocol 30 RPC.
 */
export async function testForgedMlDsaSignatureOnChain(
  sourcePublicKey: string,
  vaultId: number,
  pqNonce: number,
  alg: PqAlgCode,
  quorumSigners: GuardianKeyEntry[]
): Promise<{ rejected: boolean; rpcError: string; flippedByteHex: string; algName: string }> {
  const spec = getPqSpec(alg);
  const msg = buildPanicMessage(vaultId, pqNonce);
  const { proofs } = signQuorumTimed(alg, msg, quorumSigners);

  const forged0 = new Uint8Array(proofs[0].signature);
  const origByte = forged0[0];
  forged0[0] ^= 0x01;
  const flippedByteHex = `0x${origByte.toString(16).padStart(2, "0")} -> 0x${forged0[0].toString(16).padStart(2, "0")}`;
  proofs[0] = { guardianIndex: proofs[0].guardianIndex, signature: forged0 };

  const account = await server.getAccount(sourcePublicKey);
  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      contract.call(
        "pq_emergency_freeze_vault",
        nativeToScVal(BigInt(vaultId), { type: "u64" }),
        proofsToScVal(proofs)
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
      algName: spec.name,
    };
  }
  return {
    rejected: false,
    rpcError: "Unexpectedly accepted!",
    flippedByteHex,
    algName: spec.name,
  };
}

export async function launchOneClickSandbox(
  preset: SandboxPreset,
  onProgress: (step: string) => void
): Promise<{ keys: SandboxKeys; audits: AuditEntry[] }> {
  const audits: AuditEntry[] = [];
  const spec = getPqSpec(preset.alg);

  onProgress("Generating & funding 3 fresh Stellar Testnet accounts via Friendbot...");
  const hot = Keypair.random();
  const vendor = Keypair.random();
  const recovery = Keypair.random();

  await Promise.all([
    fundTestnetAccount(hot.publicKey()),
    fundTestnetAccount(vendor.publicKey()),
    fundTestnetAccount(recovery.publicKey()),
  ]);

  onProgress(
    `Generating ${preset.roles.length}× ${spec.name} (${spec.nistLevel}, ${spec.pkBytes.toLocaleString("en-US")} B pk) guardian keys...`
  );
  const guardians: GuardianKeyEntry[] = preset.roles.map((role, index) => {
    const kp = generateMlDsaKeypair(preset.alg);
    return {
      index,
      role,
      publicKeyHex: kp.publicKeyHex,
      secretKeyHex: kp.secretKeyHex,
    };
  });

  const hotSigner: TxSigner = { type: "keypair", keypair: hot };

  onProgress(
    `Deploying ${preset.threshold}-of-${guardians.length} ${spec.name} QuantumVault on Stellar Testnet (Protocol 30)...`
  );
  const v = await createVaultOnChain(
    hotSigner,
    hot.publicKey(),
    preset.alg,
    guardians.map((g) => g.publicKeyHex),
    preset.threshold,
    90
  );
  audits.unshift({
    id: crypto.randomUUID(),
    action: "create_vault",
    capTag: "PROTOCOL 30",
    detail: `Vault #${v.vaultId} initialized · ${preset.threshold}-of-${guardians.length} ${spec.name} quorum · 90s timelock`,
    txHash: v.hash,
    timestamp: Date.now(),
    meta: `${guardians.length}× ${spec.pkBytes.toLocaleString("en-US")} B pk`,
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
      pqAlgorithm: preset.alg,
      pqThreshold: preset.threshold,
      hotSecret: hot.secret(),
      hotPublic: hot.publicKey(),
      vendorPublic: vendor.publicKey(),
      recoverySecret: recovery.secret(),
      recoveryPublic: recovery.publicKey(),
      guardians,
    },
    audits,
  };
}

export { Keypair };
