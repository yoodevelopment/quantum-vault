"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpCircle,
  ArrowUpRight,
  Binary,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  Cpu,
  Download,
  Eye,
  Gauge,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Users,
  Wallet,
  Zap,
} from "lucide-react";
import {
  CONTRACT_ID,
  Keypair,
  PQ_CONTEXT_LABEL,
  SANDBOX_PRESETS,
  type AuditEntry,
  type EnvelopeState,
  type GuardianKeyEntry,
  type PqAlgCode,
  type PqBenchmarkRow,
  type SandboxKeys,
  type SandboxPreset,
  type SignedGuardianProof,
  type SignerMode,
  type VaultState,
  type WatchtowerEventItem,
  type WithdrawalState,
  buildActionMessage,
  buildPanicMessage,
  buildRotateMessage,
  bytesToHex,
  connectFreighterWallet,
  createEnvelopeOnChain,
  createVaultOnChain,
  decodeMuxedContractAddress,
  depositMuxedOnChain,
  executeWithdrawalOnChain,
  fetchFullVaultState,
  fetchWatchtowerEvents,
  formatCpuInsns,
  formatFeeXlm,
  formatXlm,
  generateMlDsaKeypair,
  getPqSpec,
  hexToBytes,
  isValidStellarAddress,
  launchOneClickSandbox,
  pqApproveWithdrawalOnChain,
  pqEmergencyFreezeVaultOnChain,
  pqFreezeAndCancelOnChain,
  pqRotateGuardiansOnChain,
  pqUnfreezeAndRotateOnChain,
  pqUpdateLimitOnChain,
  relayPreSignedQuorumOnChain,
  runLiveProtocol30Benchmark,
  shortenAddress,
  signMlDsaTimed,
  spendOnChain,
  stellarExpertTxUrl,
  stellarLabContractUrl,
  testForgedMlDsaSignatureOnChain,
  verifyMlDsaLocal,
} from "@/lib/quantumVault";

const STORAGE_KEY = "quantum-vault:sandbox:v10";

interface PersistedSession {
  mode: SignerMode;
  sandboxKeys: SandboxKeys | null;
  freighterAddress: string | null;
  freighterGuardians: GuardianKeyEntry[] | null;
  vaultId: number;
  audits: AuditEntry[];
}

interface ForgedProofState {
  rejected: boolean;
  rpcError: string;
  flippedByteHex: string;
  algName: string;
}

interface UpgradeTargetOption {
  id: "sovereign87" | "board87" | "quorum65" | "solo44";
  alg: PqAlgCode;
  threshold: number;
  roles: string[];
  label: string;
  badge: string;
  detail: string;
}

const UPGRADE_TARGETS: UpgradeTargetOption[] = [
  {
    id: "sovereign87",
    alg: 87,
    threshold: 1,
    roles: ["Sovereign L5 Guardian"],
    label: "ML-DSA-87 · 1-of-1 Sovereign",
    badge: "NIST L5",
    detail: "Max PQ margin · 2,592 B pk / 4,627 B sig",
  },
  {
    id: "board87",
    alg: 87,
    threshold: 2,
    roles: ["CFO L5 Key", "CTO L5 Key", "Legal L5 Key"],
    label: "ML-DSA-87 · 2-of-3 Max PQ Board",
    badge: "NIST L5",
    detail: "2-of-3 quorum at highest FIPS 204 tier",
  },
  {
    id: "quorum65",
    alg: 65,
    threshold: 2,
    roles: ["CFO Cold Key", "CTO Cold Key", "Legal Guardian"],
    label: "ML-DSA-65 · 2-of-3 CNSA 2.0",
    badge: "NIST L3",
    detail: "Fresh rotated board keys · 1,952 B pk",
  },
  {
    id: "solo44",
    alg: 44,
    threshold: 1,
    roles: ["Primary Guardian"],
    label: "ML-DSA-44 · 1-of-1 Fast",
    badge: "NIST L2",
    detail: "Lowest fee (~0.0015 XLM) · 1,312 B pk",
  },
];

function formatCountdown(secondsRemaining: number): string {
  if (secondsRemaining <= 0) return "00:00";
  const mins = Math.floor(secondsRemaining / 60);
  const secs = secondsRemaining % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function VaultConsole() {
  const [mode, setMode] = useState<SignerMode | null>(null);
  const [selectedPresetId, setSelectedPresetId] =
    useState<SandboxPreset["id"]>("quorum65");
  const [sandboxKeys, setSandboxKeys] = useState<SandboxKeys | null>(null);
  const [freighterAddress, setFreighterAddress] = useState<string | null>(null);
  const [freighterGuardians, setFreighterGuardians] = useState<
    GuardianKeyEntry[] | null
  >(null);

  const [vault, setVault] = useState<VaultState | null>(null);
  const [envelopes, setEnvelopes] = useState<EnvelopeState[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalState[]>([]);
  const [audits, setAudits] = useState<AuditEntry[]>([]);

  // Active co-signers selected for M-of-N post-quantum quorum actions
  const [selectedGuardianIndices, setSelectedGuardianIndices] = useState<
    number[]
  >([0, 1]);

  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [nowSecs, setNowSecs] = useState<number>(0);

  // New envelope form
  const [showNewEnv, setShowNewEnv] = useState(false);
  const [newEnvLabel, setNewEnvLabel] = useState("Contractors");
  const [newEnvLimit, setNewEnvLimit] = useState("40");

  // Inspect Vault ID input
  const [inspectIdInput, setInspectIdInput] = useState("1");

  // Expanded per-envelope panels
  const [decodedEnvId, setDecodedEnvId] = useState<number | null>(null);
  const [customEnvId, setCustomEnvId] = useState<number | null>(null);
  const [customSpendTo, setCustomSpendTo] = useState("");
  const [customSpendAmount, setCustomSpendAmount] = useState("25");
  const [customNewCap, setCustomNewCap] = useState("75");

  // Live forged ML-DSA RPC rejection proof
  const [forgedProof, setForgedProof] = useState<ForgedProofState | null>(null);

  // Air-gapped cold signer / permissionless relayer drawer
  const [showAirGap, setShowAirGap] = useState(false);
  const [airGapAction, setAirGapAction] = useState<"panic" | "rotate" | "freeze">(
    "panic"
  );
  const [airGapSigHex, setAirGapSigHex] = useState("");
  const [airGapSignMs, setAirGapSignMs] = useState<number | null>(null);

  // Zero-downtime PQ Security Tier Upgrade / Guardian Rotation drawer
  const [showUpgradeTier, setShowUpgradeTier] = useState(false);
  const [upgradeTargetId, setUpgradeTargetId] =
    useState<UpgradeTargetOption["id"]>("sovereign87");

  // Collapsible SDK & Benchmark drawers
  const [showSdkPanel, setShowSdkPanel] = useState(false);
  const [showBenchPanel, setShowBenchPanel] = useState(false);
  const [benchRows, setBenchRows] = useState<PqBenchmarkRow[] | null>(null);
  const [benchLoading, setBenchLoading] = useState(false);

  // Live Watchtower RPC Event Stream
  const [feedTab, setFeedTab] = useState<"txs" | "watchtower">("txs");
  const [watchtowerEvents, setWatchtowerEvents] = useState<WatchtowerEventItem[]>(
    []
  );
  const [watchtowerLedger, setWatchtowerLedger] = useState<number | null>(null);
  const [watchtowerLoading, setWatchtowerLoading] = useState(false);

  const selectedPreset = useMemo(
    () =>
      SANDBOX_PRESETS.find((p) => p.id === selectedPresetId) ??
      SANDBOX_PRESETS[0],
    [selectedPresetId]
  );

  useEffect(() => {
    const tick = () => setNowSecs(Math.floor(Date.now() / 1000));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, []);

  const refreshWatchtower = useCallback(async (targetVaultId?: number) => {
    setWatchtowerLoading(true);
    try {
      const res = await fetchWatchtowerEvents(targetVaultId);
      setWatchtowerEvents(res.events);
      setWatchtowerLedger(res.latestLedger);
    } catch {
      // keep existing events if RPC rate-limits
    } finally {
      setWatchtowerLoading(false);
    }
  }, []);

  const refreshChainState = useCallback(
    async (targetVaultId: number, readSource?: string) => {
      const state = await fetchFullVaultState(targetVaultId, readSource);
      setVault(state.vault);
      setEnvelopes(state.envelopes);
      setWithdrawals(state.withdrawals);
      void refreshWatchtower(targetVaultId);
    },
    [refreshWatchtower]
  );

  // Restore saved session after confirming live chain state
  useEffect(() => {
    let active = true;
    async function restore() {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const saved = JSON.parse(raw) as PersistedSession;
        if (!saved?.vaultId || !saved?.mode) return;
        const state = await fetchFullVaultState(
          saved.vaultId,
          saved.sandboxKeys?.hotPublic || saved.freighterAddress || undefined
        );
        if (!active) return;
        setMode(saved.mode);
        setSandboxKeys(saved.sandboxKeys);
        setFreighterAddress(saved.freighterAddress);
        setFreighterGuardians(saved.freighterGuardians);
        setAudits(saved.audits || []);
        setVault(state.vault);
        setEnvelopes(state.envelopes);
        setWithdrawals(state.withdrawals);
        setSelectedGuardianIndices(
          Array.from({ length: state.vault.pqThreshold }, (_, i) => i)
        );
        void refreshWatchtower(saved.vaultId);
      } catch {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    }
    void restore();
    return () => {
      active = false;
    };
  }, [refreshWatchtower]);

  const persistSession = useCallback((next: PersistedSession) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const pushAudit = useCallback(
    (entry: Omit<AuditEntry, "id" | "timestamp">) => {
      const full: AuditEntry = {
        ...entry,
        id: crypto.randomUUID(),
        timestamp: Date.now(),
      };
      setAudits((prev) => {
        const updated = [full, ...prev].slice(0, 40);
        if (vault && mode) {
          persistSession({
            mode,
            sandboxKeys,
            freighterAddress,
            freighterGuardians,
            vaultId: vault.id,
            audits: updated,
          });
        }
        return updated;
      });
    },
    [
      vault,
      mode,
      sandboxKeys,
      freighterAddress,
      freighterGuardians,
      persistSession,
    ]
  );

  async function handleCopy(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(key);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignore
    }
  }

  async function handleRunBenchmark() {
    setShowBenchPanel(true);
    setBenchLoading(true);
    setErrorMsg(null);
    try {
      const rows = await runLiveProtocol30Benchmark();
      setBenchRows(rows);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBenchLoading(false);
    }
  }

  function getActiveOwnerSigner() {
    if (mode === "sandbox" && sandboxKeys && vault) {
      const isRotated = vault.owner === sandboxKeys.recoveryPublic;
      const secret = isRotated
        ? sandboxKeys.recoverySecret
        : sandboxKeys.hotSecret;
      return {
        type: "keypair" as const,
        keypair: Keypair.fromSecret(secret),
      };
    }
    if (mode === "freighter" && freighterAddress) {
      return {
        type: "freighter" as const,
        publicKey: freighterAddress,
      };
    }
    throw new Error(
      "Read-only mode: launch 1-Click Sandbox or connect Freighter to sign."
    );
  }

  function getGuardianSubmitterSigner() {
    if (mode === "sandbox" && sandboxKeys) {
      return {
        type: "keypair" as const,
        keypair: Keypair.fromSecret(sandboxKeys.recoverySecret),
      };
    }
    if (mode === "freighter" && freighterAddress) {
      return {
        type: "freighter" as const,
        publicKey: freighterAddress,
      };
    }
    throw new Error("No guardian submitter available.");
  }

  const localGuardians: GuardianKeyEntry[] = useMemo(() => {
    if (mode === "sandbox" && sandboxKeys) return sandboxKeys.guardians;
    if (mode === "freighter" && freighterGuardians) return freighterGuardians;
    return [];
  }, [mode, sandboxKeys, freighterGuardians]);

  const activeQuorumSigners: GuardianKeyEntry[] = useMemo(() => {
    if (!vault || localGuardians.length === 0) return [];
    const chosen = selectedGuardianIndices
      .map((idx) => localGuardians.find((g) => g.index === idx))
      .filter((g): g is GuardianKeyEntry => Boolean(g));
    if (chosen.length >= vault.pqThreshold) {
      return chosen.slice(0, vault.pqThreshold);
    }
    return localGuardians.slice(0, vault.pqThreshold);
  }, [vault, localGuardians, selectedGuardianIndices]);

  function toggleGuardianCoSigner(idx: number) {
    if (!vault) return;
    setSelectedGuardianIndices((prev) => {
      if (prev.includes(idx)) {
        if (prev.length <= vault.pqThreshold) return prev;
        return prev.filter((i) => i !== idx);
      }
      const next = [...prev, idx];
      if (next.length > vault.pqThreshold) {
        return next.slice(next.length - vault.pqThreshold);
      }
      return next;
    });
  }

  async function handleLaunchSandbox() {
    setErrorMsg(null);
    setForgedProof(null);
    setBusyLabel(`Initializing ${selectedPreset.label} on Stellar Protocol 30...`);
    try {
      const { keys, audits: initAudits } = await launchOneClickSandbox(
        selectedPreset,
        (step) => setBusyLabel(step)
      );
      setMode("sandbox");
      setSandboxKeys(keys);
      setFreighterAddress(null);
      setFreighterGuardians(null);
      setAudits(initAudits);
      setCustomSpendTo(keys.vendorPublic);
      setSelectedGuardianIndices(
        Array.from({ length: keys.pqThreshold }, (_, i) => i)
      );
      await refreshChainState(keys.vaultId, keys.hotPublic);
      persistSession({
        mode: "sandbox",
        sandboxKeys: keys,
        freighterAddress: null,
        freighterGuardians: null,
        vaultId: keys.vaultId,
        audits: initAudits,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handleConnectFreighter() {
    setErrorMsg(null);
    setForgedProof(null);
    setBusyLabel("Connecting Freighter / Varial wallet (Testnet)...");
    try {
      const { address } = await connectFreighterWallet();
      const spec = getPqSpec(selectedPreset.alg);
      setBusyLabel(
        `Generating ${selectedPreset.roles.length}× ${spec.name} guardian keys & deploying Vault via Freighter...`
      );
      const guardians: GuardianKeyEntry[] = selectedPreset.roles.map(
        (role, index) => {
          const kp = generateMlDsaKeypair(selectedPreset.alg);
          return {
            index,
            role,
            publicKeyHex: kp.publicKeyHex,
            secretKeyHex: kp.secretKeyHex,
          };
        }
      );
      const signer = { type: "freighter" as const, publicKey: address };
      const created = await createVaultOnChain(
        signer,
        address,
        selectedPreset.alg,
        guardians.map((g) => g.publicKeyHex),
        selectedPreset.threshold,
        90
      );
      const initAudit: AuditEntry = {
        id: crypto.randomUUID(),
        action: "create_vault",
        capTag: "PROTOCOL 30",
        detail: `Vault #${created.vaultId} (${selectedPreset.threshold}-of-${guardians.length} ${spec.name}) initialized via Freighter`,
        txHash: created.hash,
        timestamp: Date.now(),
        meta: `${guardians.length}× ${spec.pkBytes.toLocaleString("en-US")} B pk`,
        telemetry: created.telemetry,
      };
      setMode("freighter");
      setFreighterAddress(address);
      setFreighterGuardians(guardians);
      setSandboxKeys(null);
      setAudits([initAudit]);
      setSelectedGuardianIndices(
        Array.from({ length: selectedPreset.threshold }, (_, i) => i)
      );
      await refreshChainState(created.vaultId, address);
      persistSession({
        mode: "freighter",
        sandboxKeys: null,
        freighterAddress: address,
        freighterGuardians: guardians,
        vaultId: created.vaultId,
        audits: [initAudit],
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handleInspectVault(targetId?: number) {
    const idNum = targetId ?? Math.max(1, parseInt(inspectIdInput, 10) || 1);
    setErrorMsg(null);
    setForgedProof(null);
    setBusyLabel(`Loading Vault #${idNum} live from Stellar Testnet...`);
    try {
      setMode("readonly");
      setSandboxKeys(null);
      setFreighterAddress(null);
      setFreighterGuardians(null);
      setAudits([]);
      setFeedTab("watchtower");
      await refreshChainState(idNum);
    } catch (err) {
      setMode(null);
      setErrorMsg(
        err instanceof Error
          ? err.message
          : `Could not load Vault #${idNum} from Testnet.`
      );
    } finally {
      setBusyLabel(null);
    }
  }

  function handleResetSession() {
    window.localStorage.removeItem(STORAGE_KEY);
    setMode(null);
    setSandboxKeys(null);
    setFreighterAddress(null);
    setFreighterGuardians(null);
    setVault(null);
    setEnvelopes([]);
    setWithdrawals([]);
    setAudits([]);
    setForgedProof(null);
    setShowAirGap(false);
    setShowUpgradeTier(false);
    setErrorMsg(null);
  }

  async function handleCreateEnvelope(e: React.FormEvent) {
    e.preventDefault();
    if (!vault) return;
    const labelClean = newEnvLabel.trim();
    const limitNum = parseFloat(newEnvLimit);
    if (!labelClean || labelClean.length > 64) {
      setErrorMsg("Envelope name must be 1–64 characters.");
      return;
    }
    if (!Number.isFinite(limitNum) || limitNum <= 0) {
      setErrorMsg("Instant cap must be a valid number greater than 0 XLM.");
      return;
    }
    setErrorMsg(null);
    setBusyLabel(`Creating CAP-84 W... envelope '${labelClean}' on-chain...`);
    try {
      const signer = getActiveOwnerSigner();
      const res = await createEnvelopeOnChain(
        signer,
        vault.id,
        labelClean,
        limitNum
      );
      pushAudit({
        action: "create_envelope",
        capTag: "CAP-84",
        detail: `Created '${labelClean}' (cap ${limitNum} XLM) → ${shortenAddress(res.muxedWAddress, 8, 6)}`,
        txHash: res.hash,
        meta: `Envelope #${res.envelopeId}`,
        telemetry: res.telemetry,
      });
      await refreshChainState(vault.id, vault.owner);
      setShowNewEnv(false);
      setNewEnvLabel("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handleDepositMuxed(envItem: EnvelopeState, amountXlm: number) {
    if (!vault) return;
    setErrorMsg(null);
    setBusyLabel(
      `Depositing ${amountXlm} XLM to CAP-84 W... address (${envItem.label})...`
    );
    try {
      const signer = getActiveOwnerSigner();
      const fromAddr =
        signer.type === "keypair" ? signer.keypair.publicKey() : signer.publicKey;
      const res = await depositMuxedOnChain(
        signer,
        fromAddr,
        envItem.muxedWAddress,
        amountXlm
      );
      pushAudit({
        action: "deposit_muxed",
        capTag: "CAP-84",
        detail: `Routed ${amountXlm} XLM via W... muxed contract address → '${envItem.label}'`,
        txHash: res.hash,
        meta: shortenAddress(envItem.muxedWAddress, 8, 6),
        telemetry: res.telemetry,
      });
      await refreshChainState(vault.id, vault.owner);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handleSpend(
    envItem: EnvelopeState,
    amountXlm: number,
    isAttackSim: boolean,
    explicitRecipient?: string
  ) {
    if (!vault) return;
    if (!Number.isFinite(amountXlm) || amountXlm <= 0) {
      setErrorMsg("Spend amount must be a valid number greater than 0 XLM.");
      return;
    }
    const destination =
      explicitRecipient?.trim() ||
      sandboxKeys?.vendorPublic ||
      Keypair.random().publicKey();
    if (!isValidStellarAddress(destination)) {
      setErrorMsg(
        "Recipient must be a valid Stellar account (G...) or contract (C...) address."
      );
      return;
    }
    setErrorMsg(null);
    setBusyLabel(
      isAttackSim
        ? `Simulating compromised hot-key drain (${amountXlm} XLM > cap)...`
        : `Sending ${amountXlm} XLM from '${envItem.label}'...`
    );
    try {
      const signer = getActiveOwnerSigner();
      const res = await spendOnChain(signer, envItem.id, destination, amountXlm);
      if (res.outcome === "Queued") {
        pushAudit({
          action: isAttackSim ? "ATTACK INTERCEPTED" : "spend (timelocked)",
          capTag: "TIMELOCK",
          detail: `${amountXlm} XLM from '${envItem.label}' exceeded cap → queued as Withdrawal #${res.value}`,
          txHash: res.hash,
          meta: `${vault.timelockSecs}s timelock`,
          telemetry: res.telemetry,
        });
      } else {
        pushAudit({
          action: "spend (instant)",
          capTag: "PROTOCOL 30",
          detail: `Settled ${amountXlm} XLM immediately from '${envItem.label}' to ${shortenAddress(destination)}`,
          txHash: res.hash,
          telemetry: res.telemetry,
        });
      }
      await refreshChainState(vault.id, vault.owner);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handlePqUpdateLimit(envItem: EnvelopeState, newCapXlm: number) {
    if (!vault || activeQuorumSigners.length < vault.pqThreshold) return;
    if (!Number.isFinite(newCapXlm) || newCapXlm <= 0) {
      setErrorMsg("New instant cap must be a valid number greater than 0 XLM.");
      return;
    }
    const spec = getPqSpec(vault.pqAlgorithm);
    setErrorMsg(null);
    setBusyLabel(
      `Signing LIMIT policy (${newCapXlm} XLM) with ${activeQuorumSigners.length}-of-${vault.pqGuardiansHex.length} ${spec.name} quorum...`
    );
    try {
      const submitter = getGuardianSubmitterSigner();
      const res = await pqUpdateLimitOnChain(
        submitter,
        vault.id,
        envItem.id,
        newCapXlm,
        vault.pqNonce,
        vault.pqAlgorithm,
        activeQuorumSigners
      );
      pushAudit({
        action: "pq_update_limit",
        capTag: "CAP-87",
        detail: `${res.quorumCount}-of-${vault.pqGuardiansHex.length} ${spec.name} updated '${envItem.label}' cap → ${newCapXlm} XLM`,
        txHash: res.hash,
        meta: `${res.totalSigBytes.toLocaleString("en-US")} B ${spec.name}`,
        telemetry: res.telemetry,
      });
      await refreshChainState(vault.id, vault.owner);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handlePqPanicFreezeVault() {
    if (!vault || activeQuorumSigners.length < vault.pqThreshold) return;
    const spec = getPqSpec(vault.pqAlgorithm);
    setErrorMsg(null);
    setBusyLabel(
      `Signing proactive PANIC freeze with ${activeQuorumSigners.length}-of-${vault.pqGuardiansHex.length} ${spec.name} quorum...`
    );
    try {
      const submitter = getGuardianSubmitterSigner();
      const res = await pqEmergencyFreezeVaultOnChain(
        submitter,
        vault.id,
        vault.pqNonce,
        vault.pqAlgorithm,
        activeQuorumSigners
      );
      pushAudit({
        action: "pq_emergency_freeze_vault",
        capTag: "CAP-87",
        detail: `Proactive ${res.quorumCount}-of-${vault.pqGuardiansHex.length} ${spec.name} panic freeze locked Vault #${vault.id}`,
        txHash: res.hash,
        meta: `${res.totalSigBytes.toLocaleString("en-US")} B ${spec.name}`,
        telemetry: res.telemetry,
      });
      await refreshChainState(vault.id, vault.owner);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handleTestForgedSignature() {
    if (!vault || activeQuorumSigners.length < vault.pqThreshold) return;
    const spec = getPqSpec(vault.pqAlgorithm);
    setErrorMsg(null);
    setBusyLabel(
      `Flipping 1 bit in ${spec.name} signature (${spec.sigBytes.toLocaleString("en-US")} B) & simulating on Stellar Protocol 30 RPC...`
    );
    try {
      const proof = await testForgedMlDsaSignatureOnChain(
        vault.owner,
        vault.id,
        vault.pqNonce,
        vault.pqAlgorithm,
        activeQuorumSigners
      );
      setForgedProof(proof);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handlePqFreeze(w: WithdrawalState) {
    if (!vault || activeQuorumSigners.length < vault.pqThreshold) return;
    const spec = getPqSpec(vault.pqAlgorithm);
    setErrorMsg(null);
    setBusyLabel(
      `Verifying ${activeQuorumSigners.length}-of-${vault.pqGuardiansHex.length} ${spec.name} quorum natively via CAP-87 ${spec.hostFn}...`
    );
    try {
      const submitter = getGuardianSubmitterSigner();
      const res = await pqFreezeAndCancelOnChain(
        submitter,
        vault.id,
        w.id,
        vault.pqNonce,
        vault.pqAlgorithm,
        activeQuorumSigners
      );
      const roles = activeQuorumSigners.map((g) => g.role.split(" ")[0]).join(" + ");
      pushAudit({
        action: "pq_freeze_and_cancel",
        capTag: "CAP-87",
        detail: `${spec.name} Quorum (${roles}) cancelled #${w.id}, refunded ${formatXlm(w.amountStroops)} XLM & froze vault`,
        txHash: res.hash,
        meta: `${res.totalSigBytes.toLocaleString("en-US")} B (${res.quorumCount} sigs)`,
        telemetry: res.telemetry,
      });
      await refreshChainState(vault.id, vault.owner);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handlePqApprove(w: WithdrawalState) {
    if (!vault || activeQuorumSigners.length < vault.pqThreshold) return;
    const spec = getPqSpec(vault.pqAlgorithm);
    setErrorMsg(null);
    setBusyLabel(
      `Signing APPROVE payload with ${activeQuorumSigners.length}-of-${vault.pqGuardiansHex.length} ${spec.name} quorum...`
    );
    try {
      const submitter = getGuardianSubmitterSigner();
      const res = await pqApproveWithdrawalOnChain(
        submitter,
        vault.id,
        w.id,
        vault.pqNonce,
        vault.pqAlgorithm,
        activeQuorumSigners
      );
      pushAudit({
        action: "pq_approve_withdrawal",
        capTag: "CAP-87",
        detail: `${spec.name} Quorum fast-approved Withdrawal #${w.id} (${formatXlm(w.amountStroops)} XLM)`,
        txHash: res.hash,
        meta: `${res.totalSigBytes.toLocaleString("en-US")} B (${res.quorumCount} sigs)`,
        telemetry: res.telemetry,
      });
      await refreshChainState(vault.id, vault.owner);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handleExecuteWithdrawal(w: WithdrawalState) {
    if (!vault) return;
    setErrorMsg(null);
    setBusyLabel(`Executing unlocked Withdrawal #${w.id}...`);
    try {
      const signer = getGuardianSubmitterSigner();
      const res = await executeWithdrawalOnChain(signer, w.id);
      pushAudit({
        action: "execute_withdrawal",
        capTag: "TIMELOCK",
        detail: `Timelock expired — released ${formatXlm(w.amountStroops)} XLM for Withdrawal #${w.id}`,
        txHash: res.hash,
        telemetry: res.telemetry,
      });
      await refreshChainState(vault.id, vault.owner);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handlePqRotateAndUnfreeze() {
    if (!vault || activeQuorumSigners.length < vault.pqThreshold) return;
    const spec = getPqSpec(vault.pqAlgorithm);
    setErrorMsg(null);
    setBusyLabel(
      `Signing ROTATE payload with ${activeQuorumSigners.length}-of-${vault.pqGuardiansHex.length} ${spec.name} quorum & restoring vault...`
    );
    try {
      const submitter = getGuardianSubmitterSigner();
      const newOwner =
        sandboxKeys?.recoveryPublic ||
        freighterAddress ||
        Keypair.random().publicKey();
      const res = await pqUnfreezeAndRotateOnChain(
        submitter,
        vault.id,
        newOwner,
        vault.pqNonce,
        vault.pqAlgorithm,
        activeQuorumSigners
      );
      pushAudit({
        action: "pq_unfreeze_and_rotate",
        capTag: "CAP-87",
        detail: `${spec.name} Quorum rotated owner → ${shortenAddress(newOwner)} & unfroze vault`,
        txHash: res.hash,
        meta: `${res.totalSigBytes.toLocaleString("en-US")} B (${res.quorumCount} sigs)`,
        telemetry: res.telemetry,
      });
      await refreshChainState(vault.id, newOwner);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handlePqUpgradeTier() {
    if (!vault || activeQuorumSigners.length < vault.pqThreshold) return;
    const target =
      UPGRADE_TARGETS.find((t) => t.id === upgradeTargetId) ??
      UPGRADE_TARGETS[0];
    const fromSpec = getPqSpec(vault.pqAlgorithm);
    const toSpec = getPqSpec(target.alg);
    setErrorMsg(null);
    setBusyLabel(
      `Signing GUARDIANS upgrade (${fromSpec.name} → ${target.threshold}-of-${target.roles.length} ${toSpec.name}) via CAP-87...`
    );
    try {
      const submitter = getGuardianSubmitterSigner();
      const res = await pqRotateGuardiansOnChain(
        submitter,
        vault.id,
        vault.pqNonce,
        vault.pqAlgorithm,
        activeQuorumSigners,
        target.alg,
        target.roles,
        target.threshold
      );

      const nextSandboxKeys =
        mode === "sandbox" && sandboxKeys
          ? {
              ...sandboxKeys,
              pqAlgorithm: target.alg,
              pqThreshold: target.threshold,
              guardians: res.newGuardians,
            }
          : sandboxKeys;
      const nextFreighterGuardians =
        mode === "freighter" ? res.newGuardians : freighterGuardians;

      setSandboxKeys(nextSandboxKeys);
      setFreighterGuardians(nextFreighterGuardians);
      setSelectedGuardianIndices(
        Array.from({ length: target.threshold }, (_, i) => i)
      );
      setAirGapSigHex("");
      setAirGapSignMs(null);
      setShowUpgradeTier(false);

      const auditItem: AuditEntry = {
        id: crypto.randomUUID(),
        action: "pq_rotate_guardians",
        capTag: "CAP-87",
        detail: `Upgraded quorum on-chain: ${vault.pqThreshold}-of-${vault.pqGuardiansHex.length} ${fromSpec.name} → ${target.threshold}-of-${target.roles.length} ${toSpec.name} (zero downtime)`,
        txHash: res.hash,
        timestamp: Date.now(),
        meta: `${toSpec.name} · ${res.totalSigBytes.toLocaleString("en-US")} B proof`,
        telemetry: res.telemetry,
      };

      setAudits((prev) => {
        const updated = [auditItem, ...prev].slice(0, 40);
        if (mode) {
          persistSession({
            mode,
            sandboxKeys: nextSandboxKeys,
            freighterAddress,
            freighterGuardians: nextFreighterGuardians,
            vaultId: vault.id,
            audits: updated,
          });
        }
        return updated;
      });

      await refreshChainState(vault.id, vault.owner);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  function handleExportAuditJson() {
    if (!vault) return;
    const spec = getPqSpec(vault.pqAlgorithm);
    const payload = {
      exportedAt: new Date().toISOString(),
      network: "Stellar Testnet (Protocol 30 Bell)",
      contractId: CONTRACT_ID,
      vault: {
        id: vault.id,
        owner: vault.owner,
        token: vault.token,
        frozen: vault.frozen,
        timelockSecs: vault.timelockSecs,
        pqNonce: vault.pqNonce,
        pqAlgorithm: `${spec.name} (${spec.nistLevel} / CAP-87 ${spec.hostFn})`,
        pqThreshold: `${vault.pqThreshold}-of-${vault.pqGuardiansHex.length}`,
        pqDomainContext: PQ_CONTEXT_LABEL,
        pqGuardiansHex: vault.pqGuardiansHex,
      },
      envelopes: envelopes.map((e) => ({
        id: e.id,
        label: e.label,
        muxedWAddress: e.muxedWAddress,
        balanceXlm: formatXlm(e.balanceStroops),
        spendLimitXlm: formatXlm(e.spendLimitStroops),
        totalSpentXlm: formatXlm(e.totalSpentStroops),
      })),
      withdrawals: withdrawals.map((w) => ({
        id: w.id,
        envelopeId: w.envelopeId,
        to: w.to,
        amountXlm: formatXlm(w.amountStroops),
        status: w.status,
        unlockAt: w.unlockAt,
      })),
      transactions: audits.map((a) => ({
        action: a.action,
        capTag: a.capTag,
        detail: a.detail,
        txHash: a.txHash,
        telemetry: a.telemetry ?? null,
        explorerUrl: stellarExpertTxUrl(a.txHash),
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `quantum-vault-${vault.id}-audit.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function handleExportGuardianKey() {
    if (!vault || localGuardians.length === 0) return;
    const primary = activeQuorumSigners[0] ?? localGuardians[0];
    const spec = getPqSpec(vault.pqAlgorithm);
    const bundle = {
      format: "quantum-vault-guardian-v2",
      algorithm: spec.name,
      pqAlgorithm: spec.code,
      role: primary.role,
      guardianIndex: primary.index,
      domainContext: PQ_CONTEXT_LABEL,
      vaultId: vault.id,
      contractId: CONTRACT_ID,
      exportedAt: new Date().toISOString(),
      pqPublicKeyHex: primary.publicKeyHex,
      pqSecretKeyHex: primary.secretKeyHex,
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `quantum-vault-${vault.id}-guardian-${primary.index}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const totalBalanceStroops = useMemo(
    () => envelopes.reduce((acc, e) => acc + e.balanceStroops, BigInt(0)),
    [envelopes]
  );

  const pendingWithdrawals = useMemo(
    () => withdrawals.filter((w) => w.status === "Pending"),
    [withdrawals]
  );

  const airGapRecoveryTarget =
    sandboxKeys?.recoveryPublic || freighterAddress || vault?.owner || "";

  const airGapFirstPending = pendingWithdrawals[0] ?? null;

  const airGapPrimaryGuardian = activeQuorumSigners[0] ?? localGuardians[0] ?? null;

  const airGapPayloadHex = useMemo(() => {
    if (!vault) return "";
    if (airGapAction === "freeze" && airGapFirstPending) {
      return bytesToHex(
        buildActionMessage(
          "FREEZE:",
          vault.id,
          airGapFirstPending.id,
          vault.pqNonce
        )
      );
    }
    if (airGapAction === "rotate" && airGapRecoveryTarget.length === 56) {
      return bytesToHex(
        buildRotateMessage(vault.id, vault.pqNonce, airGapRecoveryTarget)
      );
    }
    return bytesToHex(buildPanicMessage(vault.id, vault.pqNonce));
  }, [vault, airGapAction, airGapFirstPending, airGapRecoveryTarget]);

  const airGapSigValidLocal = useMemo(() => {
    if (!vault || !airGapSigHex.trim() || !airGapPayloadHex || !airGapPrimaryGuardian)
      return null;
    const spec = getPqSpec(vault.pqAlgorithm);
    const clean = airGapSigHex.trim().replace(/^0x/, "");
    if (clean.length !== spec.sigBytes * 2) return false;
    return verifyMlDsaLocal(
      vault.pqAlgorithm,
      clean,
      airGapPayloadHex,
      airGapPrimaryGuardian.publicKeyHex
    );
  }, [vault, airGapSigHex, airGapPayloadHex, airGapPrimaryGuardian]);

  function handleSimulateAirGapSign() {
    if (!vault || !airGapPrimaryGuardian || !airGapPayloadHex) return;
    const msg = hexToBytes(airGapPayloadHex);
    const { signature, signMs } = signMlDsaTimed(
      vault.pqAlgorithm,
      msg,
      airGapPrimaryGuardian.secretKeyHex
    );
    setAirGapSigHex(bytesToHex(signature));
    setAirGapSignMs(signMs);
  }

  async function handleBroadcastAirGapSig() {
    if (!vault || !airGapSigHex.trim() || !airGapPrimaryGuardian) return;
    const spec = getPqSpec(vault.pqAlgorithm);
    setErrorMsg(null);
    setBusyLabel(
      `Permissionlessly relaying pre-signed ${spec.name} quorum to Stellar Protocol 30...`
    );
    try {
      const submitter = getGuardianSubmitterSigner();
      const msg = hexToBytes(airGapPayloadHex);
      const proofs: SignedGuardianProof[] = [
        {
          guardianIndex: airGapPrimaryGuardian.index,
          signature: hexToBytes(airGapSigHex),
        },
      ];
      // Add remaining selected quorum co-signers for M-of-N vaults (e.g., 2-of-3)
      for (const co of activeQuorumSigners) {
        if (co.index === airGapPrimaryGuardian.index) continue;
        if (proofs.length >= vault.pqThreshold) break;
        const { signature } = signMlDsaTimed(
          vault.pqAlgorithm,
          msg,
          co.secretKeyHex
        );
        proofs.push({ guardianIndex: co.index, signature });
      }

      const res = await relayPreSignedQuorumOnChain(
        submitter,
        airGapAction,
        vault.id,
        proofs,
        {
          newOwnerAddress: airGapRecoveryTarget,
          withdrawalId: airGapFirstPending?.id,
        }
      );

      const actionLabel =
        airGapAction === "freeze"
          ? "air_gapped_freeze_cancel"
          : airGapAction === "rotate"
            ? "air_gapped_rotate_owner"
            : "air_gapped_panic_freeze";
      const detail =
        airGapAction === "rotate"
          ? `Permissionless relay verified offline ${spec.name} (${proofs.length}/${vault.pqGuardiansHex.length} quorum): rotated owner → ${shortenAddress(airGapRecoveryTarget)}`
          : airGapAction === "freeze" && airGapFirstPending
            ? `Permissionless relay verified offline ${spec.name}: cancelled Withdrawal #${airGapFirstPending.id} & froze vault`
            : `Permissionless relay verified offline ${spec.name}: Vault #${vault.id} locked`;

      pushAudit({
        action: actionLabel,
        capTag: "CAP-87",
        detail,
        txHash: res.hash,
        meta: `Air-gapped · ${res.totalSigBytes.toLocaleString("en-US")} B`,
        telemetry: { ...res.telemetry, mlDsaSignMs: airGapSignMs ?? undefined },
      });
      await refreshChainState(
        vault.id,
        airGapAction === "rotate" ? airGapRecoveryTarget : vault.owner
      );
      setAirGapSigHex("");
      setAirGapSignMs(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  const latestCap84Telemetry = useMemo(
    () =>
      audits.find((a) => a.capTag === "CAP-84" && a.telemetry?.instructions)
        ?.telemetry ?? null,
    [audits]
  );

  const latestCap87Telemetry = useMemo(
    () =>
      audits.find((a) => a.capTag === "CAP-87" && a.telemetry?.instructions)
        ?.telemetry ?? null,
    [audits]
  );

  const stepDoneDeposit = envelopes.some(
    (e) => e.balanceStroops > BigInt(0) || e.totalSpentStroops > BigInt(0)
  );
  const stepDoneInstant = envelopes.some((e) => e.totalSpentStroops > BigInt(0));
  const stepDoneAttack = withdrawals.length > 0;
  const stepDonePqFreeze = withdrawals.some((w) => w.status === "CancelledByPq");
  const stepDoneRotate = (vault?.pqNonce ?? 0) >= 2 && vault?.frozen === false;

  const isReadOnly = mode === "readonly";
  const activeSpec = vault ? getPqSpec(vault.pqAlgorithm) : getPqSpec(selectedPreset.alg);

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#09090B]/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-5 sm:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.12] bg-[#141418]">
              <Shield className="h-4 w-4 text-emerald-400" strokeWidth={1.5} />
            </div>
            <div className="flex items-baseline gap-2.5">
              <span className="font-mono text-sm font-semibold tracking-tight text-zinc-50">
                QuantumVault
              </span>
              <span className="hidden rounded border border-white/[0.08] bg-[#111114] px-2 py-0.5 font-mono text-[11px] text-zinc-400 sm:inline-block">
                Protocol 30 · Bell · v1.0
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (!showBenchPanel && !benchRows) {
                  void handleRunBenchmark();
                } else {
                  setShowBenchPanel((v) => !v);
                }
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-xs transition-colors ${
                showBenchPanel
                  ? "border-emerald-500/40 bg-emerald-950/25 text-emerald-300"
                  : "border-white/[0.08] bg-[#111114] text-zinc-400 hover:border-white/[0.18] hover:text-zinc-100"
              }`}
            >
              <Gauge className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span className="hidden sm:inline">PQ Benchmark</span>
              <span className="sm:hidden">Bench</span>
            </button>

            <button
              type="button"
              onClick={() => setShowSdkPanel((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-xs transition-colors ${
                showSdkPanel
                  ? "border-emerald-500/40 bg-emerald-950/25 text-emerald-300"
                  : "border-white/[0.08] bg-[#111114] text-zinc-400 hover:border-white/[0.18] hover:text-zinc-100"
              }`}
            >
              <Code2 className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>SDK / CLI</span>
            </button>

            <a
              href={stellarLabContractUrl()}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#111114] px-3 py-1.5 font-mono text-xs text-zinc-400 transition-colors hover:border-white/[0.18] hover:text-zinc-100 lg:inline-flex"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              <span>Testnet {shortenAddress(CONTRACT_ID, 6, 4)}</span>
              <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.5} />
            </a>

            {vault && (
              <button
                type="button"
                onClick={handleResetSession}
                disabled={Boolean(busyLabel)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111114] px-3 py-1.5 text-xs text-zinc-300 transition-colors hover:border-white/[0.2] hover:text-white disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span className="hidden sm:inline">Switch / Reset</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-5 py-10 sm:px-8 sm:py-12">
        {/* Collapsible Live Protocol 30 ML-DSA-44 / 65 / 87 Benchmark Lab */}
        {showBenchPanel && (
          <section className="mb-8 overflow-hidden rounded-xl border border-emerald-500/25 bg-[#111114]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#141418] px-5 py-3">
              <div className="flex items-center gap-2 font-mono text-xs text-zinc-100">
                <Gauge className="h-3.5 w-3.5 text-emerald-400" strokeWidth={1.5} />
                <span>
                  Live Stellar Protocol 30 (CAP-87) ML-DSA-44 vs 65 vs 87 On-Chain Benchmark
                </span>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={benchLoading}
                  onClick={handleRunBenchmark}
                  className="inline-flex items-center gap-1.5 rounded border border-white/[0.1] bg-[#18181B] px-2.5 py-1 font-mono text-[11px] text-zinc-200 hover:border-white/[0.22] disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${benchLoading ? "animate-spin" : ""}`}
                    strokeWidth={1.5}
                  />
                  <span>Re-Run Live RPC</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowBenchPanel(false)}
                  className="font-mono text-xs text-zinc-400 hover:text-white"
                >
                  Close
                </button>
              </div>
            </div>

            <div className="p-5">
              {benchLoading && !benchRows ? (
                <div className="flex items-center gap-3 py-6 font-mono text-xs text-zinc-300">
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                  <span>
                    Generating ephemeral ML-DSA-44 / 65 / 87 keys &amp; simulating native CAP-87 verification on Stellar Testnet RPC...
                  </span>
                </div>
              ) : benchRows ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left font-mono text-xs">
                    <thead>
                      <tr className="border-b border-white/[0.06] text-[10px] uppercase tracking-wider text-zinc-500">
                        <th className="pb-2.5 pr-4">NIST FIPS 204 Tier</th>
                        <th className="pb-2.5 pr-4">Key / Sig Size</th>
                        <th className="pb-2.5 pr-4">Client Sign</th>
                        <th className="pb-2.5 pr-4">On-Chain Soroban CPU</th>
                        <th className="pb-2.5 pr-4">Min Resource Fee</th>
                        <th className="pb-2.5 text-right">RPC Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] tabular-nums">
                      {benchRows.map((row) => {
                        const maxCpu = Math.max(...benchRows.map((r) => r.cpuInsns), 1);
                        const pct = Math.round((row.cpuInsns / maxCpu) * 100);
                        return (
                          <tr key={row.code}>
                            <td className="py-3 pr-4">
                              <span className="font-semibold text-zinc-100">
                                {row.name}
                              </span>
                              <span className="ml-2 text-[10px] text-zinc-500">
                                {row.nistLevel}
                              </span>
                            </td>
                            <td className="py-3 pr-4 text-zinc-300">
                              {row.pkBytes.toLocaleString("en-US")} B /{" "}
                              {row.sigBytes.toLocaleString("en-US")} B
                            </td>
                            <td className="py-3 pr-4 text-zinc-300">
                              {row.signMs} ms
                            </td>
                            <td className="py-3 pr-4">
                              <div className="flex items-center gap-2.5">
                                <span className="w-20 text-emerald-300">
                                  {formatCpuInsns(row.cpuInsns)}
                                </span>
                                <div className="hidden h-1.5 w-24 overflow-hidden rounded-full bg-white/[0.06] sm:block">
                                  <div
                                    className="h-full rounded-full bg-emerald-500"
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </div>
                            </td>
                            <td className="py-3 pr-4 text-zinc-300">
                              {(row.feeStroops / 1e7).toFixed(5)} XLM
                            </td>
                            <td className="py-3 text-right">
                              <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-300">
                                {row.verifiedOnChain ? "CAP-87 VERIFIED" : "FAIL"}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <p className="mt-3 font-sans text-xs text-zinc-500">
                    Measured live via <code className="font-mono text-zinc-300">bench_verify_pq()</code> against{" "}
                    <code className="font-mono text-zinc-300">soroban-testnet.stellar.org</code> — all three NIST FIPS 204 tiers consume under 6% of Soroban&apos;s 100M tx CPU budget for fractions of a cent.
                  </p>
                </div>
              ) : null}
            </div>
          </section>
        )}

        {/* Collapsible Drop-In SDK, Air-Gapped CLI & Watchtower Drawer */}
        {showSdkPanel && (
          <section className="mb-8 overflow-hidden rounded-xl border border-white/[0.1] bg-[#111114]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#141418] px-5 py-3">
              <div className="flex items-center gap-2 font-mono text-xs text-zinc-200">
                <Code2 className="h-3.5 w-3.5 text-emerald-400" strokeWidth={1.5} />
                <span>
                  @quantum-vault/sdk · Air-Gapped ML-DSA CLI &amp; Live Watchtower
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowSdkPanel(false)}
                className="font-mono text-xs text-zinc-400 hover:text-white"
              >
                Close
              </button>
            </div>
            <div className="grid grid-cols-1 gap-5 p-5 lg:grid-cols-2">
              <div>
                <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                  1. Encode CAP-84 W... &amp; Sign CAP-87 (44 / 65 / 87)
                </p>
                <pre className="mt-2 overflow-x-auto rounded-lg border border-white/[0.06] bg-[#09090B] p-3.5 font-mono text-[11px] leading-relaxed text-zinc-300">
{`import {
  encodeMuxedContractAddress,
  buildFreezeMessage,
  signMlDsa,
} from "@quantum-vault/sdk";

// Deterministic CAP-84 deposit address for Envelope #1
const wAddr = encodeMuxedContractAddress(1n);

// Offline NIST FIPS 204 ML-DSA-65 CNSA 2.0 signature (3,309 B)
const msg = buildFreezeMessage(vaultId, withdrawalId, pqNonce);
const sig = signMlDsa(65, msg, cfoOfflineSecretKey);`}
                </pre>
              </div>
              <div>
                <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                  2. Air-Gapped CLI Signer, Benchmark &amp; Watchtower Daemon
                </p>
                <pre className="mt-2 overflow-x-auto rounded-lg border border-white/[0.06] bg-[#09090B] p-3.5 font-mono text-[11px] leading-relaxed text-zinc-300">
{`# Generate offline ML-DSA-65 (CNSA 2.0) guardian bundle
node sdk/cli.mjs keygen --alg 65 --out cfo-guardian.json

# Sign canonical hex payload offline (zero network calls)
node sdk/cli.mjs sign <payload_hex> --keyfile cfo-guardian.json

# Benchmark ML-DSA-44 / 65 / 87 live on Stellar Protocol 30 RPC
node sdk/cli.mjs benchmark

# Stream live WithdrawalQueued timelock alerts (Telegram/Slack webhook)
ALERT_WEBHOOK_URL=https://... node sdk/watchtower.mjs`}
                </pre>
              </div>
            </div>
          </section>
        )}

        {/* Global Busy Banner */}
        {busyLabel && (
          <div className="mb-6 flex items-center gap-3 rounded-xl border border-white/[0.14] bg-[#141418] px-4 py-3.5 text-sm text-zinc-200">
            <Loader2
              className="h-4 w-4 shrink-0 animate-spin text-emerald-500"
              strokeWidth={1.5}
            />
            <span className="font-mono text-xs sm:text-sm">{busyLabel}</span>
          </div>
        )}

        {/* Global Error Banner */}
        {errorMsg && (
          <div className="mb-6 flex items-start justify-between gap-4 rounded-xl border border-red-500/30 bg-red-950/20 px-4 py-3.5 text-sm text-red-200">
            <div className="flex items-start gap-2.5">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-red-400"
                strokeWidth={1.5}
              />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="font-mono text-xs text-red-300 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* ================= PRE-LAUNCH COMMAND DECK ================= */}
        {!vault ? (
          <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12 lg:gap-12">
            <div className="lg:col-span-7">
              <div className="inline-flex items-center gap-2 rounded-full border border-white/[0.08] bg-[#111114] px-3.5 py-1.5 font-mono text-xs text-zinc-300">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                <span>
                  Stellar Protocol 30 (&quot;Bell&quot;) · CAP-84 + CAP-87 ML-DSA-44 / 65 / 87
                </span>
              </div>

              <h1 className="mt-6 text-3xl font-semibold tracking-tight text-zinc-50 sm:text-5xl sm:leading-[1.08]">
                Post-quantum treasury vaults.
                <br />
                <span className="text-zinc-400">
                  Built to survive a compromised hot key.
                </span>
              </h1>

              <p className="mt-5 max-w-2xl text-base leading-relaxed text-zinc-400 sm:text-lg">
                Partition one Soroban treasury into isolated budget envelopes
                using CAP-84 <code className="font-mono text-zinc-200">W...</code>{" "}
                muxed contract addresses. Routine payments settle instantly;
                anomalous drains hit an on-chain timelock where an{" "}
                <strong className="font-medium text-zinc-200">
                  M-of-N NIST FIPS 204 ML-DSA guardian quorum
                </strong>{" "}
                cancels theft, enforces spend caps, and rotates ownership
                natively on-chain.
              </p>

              {/* Post-Quantum Security Tier Preset Selector */}
              <div className="mt-7">
                <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                  Select NIST FIPS 204 Guardian Policy
                </p>
                <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {SANDBOX_PRESETS.map((preset) => {
                    const active = preset.id === selectedPresetId;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setSelectedPresetId(preset.id)}
                        className={`rounded-lg border p-3 text-left transition-colors ${
                          active
                            ? "border-emerald-500/50 bg-emerald-950/20 text-zinc-50"
                            : "border-white/[0.08] bg-[#111114] text-zinc-400 hover:border-white/[0.18] hover:text-zinc-200"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-mono text-xs font-semibold">
                            {preset.label}
                          </span>
                        </div>
                        <p className="mt-1 font-mono text-[10px] text-zinc-500">
                          {preset.sublabel}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-6 flex flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-center">
                <button
                  type="button"
                  onClick={handleLaunchSandbox}
                  disabled={Boolean(busyLabel)}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-100 px-5 py-3 text-sm font-medium text-zinc-950 transition-colors hover:bg-white disabled:opacity-50 sm:w-auto"
                >
                  <Zap className="h-4 w-4" strokeWidth={1.5} />
                  <span>Launch 1-Click Testnet Sandbox</span>
                </button>

                <button
                  type="button"
                  onClick={handleConnectFreighter}
                  disabled={Boolean(busyLabel)}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-white/[0.12] bg-[#111114] px-4 py-3 text-sm text-zinc-200 transition-colors hover:border-white/[0.22] hover:bg-[#16161B] disabled:opacity-50 sm:w-auto"
                >
                  <Wallet className="h-4 w-4 text-zinc-400" strokeWidth={1.5} />
                  <span>Connect Freighter / Varial</span>
                </button>

                <button
                  type="button"
                  onClick={handleRunBenchmark}
                  disabled={benchLoading}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-950/15 px-4 py-3 font-mono text-xs text-emerald-300 transition-colors hover:border-emerald-400/50 hover:bg-emerald-950/30 disabled:opacity-50 sm:w-auto"
                >
                  <Gauge className="h-4 w-4" strokeWidth={1.5} />
                  <span>Benchmark ML-DSA-44/65/87</span>
                </button>
              </div>

              {/* Inspect Any Live Vault ID */}
              <div className="mt-6 flex flex-wrap items-center gap-2.5 rounded-xl border border-white/[0.08] bg-[#111114] p-3 sm:w-fit">
                <span className="pl-1 font-mono text-xs text-zinc-400">
                  Inspect Live Vault #
                </span>
                <input
                  type="number"
                  min={1}
                  value={inspectIdInput}
                  onChange={(e) => setInspectIdInput(e.target.value)}
                  className="w-16 rounded-md border border-white/[0.1] bg-[#09090B] px-2.5 py-1 font-mono text-xs tabular-nums text-zinc-100 focus:border-zinc-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleInspectVault()}
                  disabled={Boolean(busyLabel)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#18181B] px-3 py-1 font-mono text-xs text-zinc-200 hover:border-white/[0.22] disabled:opacity-50"
                >
                  <Eye className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>Inspect On-Chain</span>
                </button>
                <span className="font-mono text-[10px] text-zinc-500">
                  (#1 = 2-of-3 ML-DSA-65 · #2 = ML-DSA-87)
                </span>
              </div>
            </div>

            {/* Defense Layers Spec Card */}
            <aside className="lg:col-span-5">
              <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#111114]">
                <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#141418] px-4 py-3">
                  <div className="flex items-center gap-2 font-mono text-xs text-zinc-400">
                    <Terminal className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>protocol30.defense_layers</span>
                  </div>
                  <span className="font-mono text-[11px] text-emerald-500">
                    BELL · 17 FNS
                  </span>
                </div>

                <div className="divide-y divide-white/[0.06] p-5">
                  <div className="pb-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs text-zinc-200">
                        01 / CAP-84 Muxed Envelopes
                      </span>
                      <span className="shrink-0 rounded bg-[#18181B] px-2 py-0.5 font-mono text-[11px] text-zinc-400">
                        W... strkey
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                      One Soroban contract issues deterministic{" "}
                      <code className="font-mono text-zinc-300">W...</code>{" "}
                      deposit addresses routed natively via{" "}
                      <code className="font-mono text-zinc-300">
                        MuxedAddress::id()
                      </code>
                      .
                    </p>
                  </div>

                  <div className="py-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs text-zinc-200">
                        02 / PQ-Locked Caps + Watchtower
                      </span>
                      <span className="shrink-0 rounded bg-[#18181B] px-2 py-0.5 font-mono text-[11px] text-zinc-400">
                        Timelock + RPC
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                      Anomalous spends hit a countdown timelock &amp; trigger
                      live <code className="font-mono text-zinc-300">getEvents</code>{" "}
                      Watchtower alerts. Hot keys cannot raise their own caps.
                    </p>
                  </div>

                  <div className="pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs text-zinc-200">
                        03 / CAP-87 M-of-N ML-DSA Quorum
                      </span>
                      <span className="shrink-0 rounded bg-[#18181B] px-2 py-0.5 font-mono text-[11px] text-emerald-400">
                        44 / 65 / 87
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                      Up to 5 offline guardians verified natively via{" "}
                      <code className="font-mono text-zinc-300">
                        ml_dsa_44 / 65 / 87_verify
                      </code>{" "}
                      — supporting air-gapped CLI signing &amp; tier upgrades.
                    </p>
                  </div>
                </div>

                <div className="border-t border-white/[0.08] bg-[#0D0D10] px-5 py-3 font-mono text-[11px] text-zinc-500">
                  Contract v1.0: {CONTRACT_ID}
                </div>
              </div>
            </aside>
          </div>
        ) : (
          /* ================= ACTIVE TREASURY CONSOLE ================= */
          <div className="space-y-6">
            {/* Guided 5-Step Judge Walkthrough Strip */}
            <div className="rounded-xl border border-white/[0.08] bg-[#111114] p-4 sm:px-5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
                <span className="font-mono text-xs uppercase tracking-wider text-zinc-400">
                  Interactive Attack-Defense Walkthrough
                </span>
                <span className="font-mono text-xs text-zinc-500">
                  {activeSpec.name} · {vault.pqThreshold}-of-
                  {vault.pqGuardiansHex.length} Quorum ·{" "}
                  {mode === "sandbox"
                    ? "Live Testnet Sandbox"
                    : mode === "freighter"
                      ? "Freighter Testnet"
                      : `Read-Only Inspector (Vault #${vault.id})`}
                </span>
              </div>
              <div className="flex flex-wrap gap-2 sm:grid sm:grid-cols-5">
                {[
                  { label: "1. W... Deposit", done: stepDoneDeposit },
                  { label: "2. Instant Spend", done: stepDoneInstant },
                  { label: "3. Simulate Hack", done: stepDoneAttack },
                  { label: "4. ML-DSA Freeze", done: stepDonePqFreeze },
                  { label: "5. Rotate Owner", done: stepDoneRotate },
                ].map((s) => (
                  <div
                    key={s.label}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2 font-mono text-xs ${
                      s.done
                        ? "border-emerald-500/30 bg-emerald-950/20 text-emerald-300"
                        : "border-white/[0.06] bg-[#141418] text-zinc-400"
                    }`}
                  >
                    <CheckCircle2
                      className={`h-3.5 w-3.5 shrink-0 ${
                        s.done ? "text-emerald-400" : "text-zinc-600"
                      }`}
                      strokeWidth={1.5}
                    />
                    <span className="whitespace-nowrap">{s.label}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Vault Telemetry Row */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-white/[0.08] bg-[#111114] p-4 sm:p-5">
                <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                  Vault #{vault.id} Balance
                </p>
                <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-zinc-50">
                  {formatXlm(totalBalanceStroops)}{" "}
                  <span className="text-sm font-normal text-zinc-400">XLM</span>
                </p>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#111114] p-4 sm:p-5">
                <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                  Security Status
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <span
                    className={`h-2.5 w-2.5 rounded-full ${
                      vault.frozen ? "bg-red-500" : "bg-emerald-500"
                    }`}
                  />
                  <span
                    className={`font-mono text-lg font-semibold ${
                      vault.frozen ? "text-red-400" : "text-emerald-400"
                    }`}
                  >
                    {vault.frozen ? "FROZEN (PQ)" : "ACTIVE"}
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#111114] p-4 sm:p-5">
                <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                  Timelock / PQ Nonce
                </p>
                <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-zinc-50">
                  {vault.timelockSecs}s{" "}
                  <span className="text-sm font-normal text-zinc-500">
                    / #{vault.pqNonce}
                  </span>
                </p>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#111114] p-4 sm:p-5">
                <div className="flex items-center justify-between">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                    Active Hot Owner
                  </p>
                  <button
                    type="button"
                    onClick={() => refreshChainState(vault.id)}
                    disabled={Boolean(busyLabel)}
                    title="Refresh from Stellar Testnet"
                    className="text-zinc-500 hover:text-zinc-200"
                  >
                    <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
                  </button>
                </div>
                <p className="mt-2 truncate font-mono text-sm text-zinc-200">
                  {shortenAddress(vault.owner, 7, 6)}
                </p>
                {sandboxKeys && vault.owner === sandboxKeys.recoveryPublic && (
                  <span className="mt-1 inline-block font-mono text-[11px] text-emerald-400">
                    Rotated to recovery wallet
                  </span>
                )}
              </div>
            </div>

            {/* FROZEN RECOVERY BANNER */}
            {vault.frozen && (
              <div className="flex flex-col justify-between gap-4 rounded-xl border border-red-500/35 bg-red-950/20 p-5 sm:flex-row sm:items-center">
                <div className="flex items-start gap-3">
                  <ShieldAlert
                    className="mt-0.5 h-5 w-5 shrink-0 text-red-400"
                    strokeWidth={1.5}
                  />
                  <div>
                    <h2 className="text-sm font-semibold text-red-200">
                      Vault Frozen by {vault.pqThreshold}-of-
                      {vault.pqGuardiansHex.length} {activeSpec.name} Guardian
                      Quorum
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-red-200/80">
                      {isReadOnly
                        ? `Vault #${vault.id} is locked on-chain by its ${activeSpec.name} guardian quorum (nonce #${vault.pqNonce}). Launch 1-Click Testnet Sandbox to test live recovery.`
                        : `All hot-key operations are blocked on-chain. Co-sign recovery with ${vault.pqThreshold} of ${vault.pqGuardiansHex.length} ${activeSpec.name} guardians (nonce #${vault.pqNonce}) to rotate ownership and resume operations.`}
                    </p>
                  </div>
                </div>

                {!isReadOnly && activeQuorumSigners.length >= vault.pqThreshold && (
                  <button
                    type="button"
                    onClick={handlePqRotateAndUnfreeze}
                    disabled={Boolean(busyLabel)}
                    className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-zinc-100 px-4 py-2.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-white disabled:opacity-50"
                  >
                    <KeyRound className="h-4 w-4" strokeWidth={1.5} />
                    <span>
                      Rotate Owner &amp; Unfreeze ({activeSpec.name})
                    </span>
                  </button>
                )}
              </div>
            )}

            {/* Main 2-Column Split */}
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              {/* LEFT COLUMN: Envelopes + Timelock Queue */}
              <div className="space-y-6 lg:col-span-7">
                {/* Budget Envelopes */}
                <section className="rounded-xl border border-white/[0.08] bg-[#111114] p-5 sm:p-6">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-4">
                    <div className="flex items-center gap-2.5">
                      <Layers
                        className="h-4 w-4 text-zinc-400"
                        strokeWidth={1.5}
                      />
                      <h2 className="text-base font-medium text-zinc-100">
                        CAP-84 Muxed Budget Envelopes
                      </h2>
                    </div>

                    {!isReadOnly && !vault.frozen && (
                      <button
                        type="button"
                        onClick={() => setShowNewEnv((v) => !v)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#18181B] px-3 py-1.5 font-mono text-xs text-zinc-200 transition-colors hover:border-white/[0.2]"
                      >
                        <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>New Envelope</span>
                      </button>
                    )}
                  </div>

                  {showNewEnv && !isReadOnly && (
                    <form
                      onSubmit={handleCreateEnvelope}
                      className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-white/[0.08] bg-[#141418] p-4 sm:grid-cols-12"
                    >
                      <div className="sm:col-span-5">
                        <label className="block font-mono text-[11px] text-zinc-400">
                          Envelope Name
                        </label>
                        <input
                          type="text"
                          required
                          maxLength={48}
                          value={newEnvLabel}
                          onChange={(e) => setNewEnvLabel(e.target.value)}
                          placeholder="e.g. Contractors"
                          className="mt-1 w-full rounded-md border border-white/[0.1] bg-[#09090B] px-3 py-1.5 text-sm text-zinc-100 focus:border-zinc-400 focus:outline-none"
                        />
                      </div>
                      <div className="sm:col-span-4">
                        <label className="block font-mono text-[11px] text-zinc-400">
                          Instant Cap (XLM)
                        </label>
                        <input
                          type="number"
                          required
                          min="1"
                          step="1"
                          value={newEnvLimit}
                          onChange={(e) => setNewEnvLimit(e.target.value)}
                          className="mt-1 w-full rounded-md border border-white/[0.1] bg-[#09090B] px-3 py-1.5 font-mono text-sm tabular-nums text-zinc-100 focus:border-zinc-400 focus:outline-none"
                        />
                      </div>
                      <div className="flex items-end sm:col-span-3">
                        <button
                          type="submit"
                          disabled={Boolean(busyLabel)}
                          className="w-full rounded-md bg-zinc-100 px-3 py-1.5 text-sm font-medium text-zinc-950 hover:bg-white disabled:opacity-50"
                        >
                          Create
                        </button>
                      </div>
                    </form>
                  )}

                  <div className="mt-4 space-y-3.5">
                    {envelopes.length === 0 ? (
                      <p className="py-6 text-center text-sm text-zinc-500">
                        No envelopes yet. Create one to generate a CAP-84 W...
                        deposit address.
                      </p>
                    ) : (
                      envelopes.map((envItem) => {
                        const balXlm = Number(envItem.balanceStroops) / 1e7;
                        const capXlm = Number(envItem.spendLimitStroops) / 1e7;
                        const instantAmt = Math.max(
                          1,
                          Math.min(20, Math.floor(capXlm * 0.5))
                        );
                        const attackAmt = Math.min(
                          Math.floor(balXlm),
                          Math.max(Math.ceil(capXlm * 3), Math.ceil(capXlm + 10))
                        );
                        const canInstant = balXlm >= instantAmt;
                        const canAttack = balXlm > capXlm && attackAmt > capXlm;
                        const isDecoded = decodedEnvId === envItem.id;
                        const isCustomOpen = customEnvId === envItem.id;
                        const decoded = isDecoded
                          ? decodeMuxedContractAddress(envItem.muxedWAddress)
                          : null;

                        return (
                          <div
                            key={envItem.id}
                            className="rounded-lg border border-white/[0.08] bg-[#141418] p-4"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-xs text-zinc-500">
                                    #{envItem.id}
                                  </span>
                                  <h3 className="text-sm font-medium text-zinc-100">
                                    {envItem.label}
                                  </h3>
                                </div>
                                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                                  <span className="font-mono text-xs text-zinc-400">
                                    {shortenAddress(envItem.muxedWAddress, 12, 8)}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleCopy(
                                        `env-${envItem.id}`,
                                        envItem.muxedWAddress
                                      )
                                    }
                                    className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#18181B] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 hover:border-white/[0.18]"
                                  >
                                    {copiedId === `env-${envItem.id}` ? (
                                      <>
                                        <Check className="h-3 w-3 text-emerald-400" />
                                        <span>Copied</span>
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="h-3 w-3" />
                                        <span>Copy W...</span>
                                      </>
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDecodedEnvId(
                                        isDecoded ? null : envItem.id
                                      )
                                    }
                                    className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#18181B] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 hover:border-white/[0.18] hover:text-zinc-200"
                                  >
                                    <Binary className="h-3 w-3" />
                                    <span>{isDecoded ? "Hide" : "Decode W..."}</span>
                                  </button>
                                </div>
                              </div>

                              <div className="text-right">
                                <p className="font-mono text-lg font-semibold tabular-nums text-zinc-50">
                                  {formatXlm(envItem.balanceStroops)} XLM
                                </p>
                                <p className="font-mono text-[11px] tabular-nums text-zinc-500">
                                  Instant cap:{" "}
                                  {formatXlm(envItem.spendLimitStroops)} XLM ·
                                  Spent: {formatXlm(envItem.totalSpentStroops)}{" "}
                                  XLM
                                </p>
                              </div>
                            </div>

                            {decoded && (
                              <div className="mt-3 rounded-md border border-white/[0.08] bg-[#0B0B0E] p-3 font-mono text-[11px]">
                                <p className="text-[10px] uppercase tracking-wider text-zinc-500">
                                  CAP-84 Muxed Contract StrKey Breakdown
                                </p>
                                <div className="mt-1.5 space-y-1 text-zinc-300">
                                  <div className="overflow-x-auto whitespace-nowrap">
                                    <span className="text-zinc-500">
                                      W-Address:{" "}
                                    </span>
                                    {envItem.muxedWAddress}
                                  </div>
                                  <div className="overflow-x-auto whitespace-nowrap">
                                    <span className="text-zinc-500">
                                      Contract (C...):{" "}
                                    </span>
                                    {decoded.contractId}
                                  </div>
                                  <div>
                                    <span className="text-zinc-500">
                                      Muxed u64 ID:{" "}
                                    </span>
                                    <span className="text-emerald-400">
                                      {decoded.envelopeId}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            )}

                            {!isReadOnly && (
                              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3.5">
                                <button
                                  type="button"
                                  disabled={Boolean(busyLabel)}
                                  onClick={() => handleDepositMuxed(envItem, 100)}
                                  className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#18181B] px-3 py-1.5 font-mono text-xs text-zinc-200 transition-colors hover:border-white/[0.2] disabled:opacity-40"
                                >
                                  <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                                  <span>Deposit 100 XLM (W...)</span>
                                </button>

                                <button
                                  type="button"
                                  disabled={
                                    Boolean(busyLabel) ||
                                    vault.frozen ||
                                    !canInstant
                                  }
                                  onClick={() =>
                                    handleSpend(envItem, instantAmt, false)
                                  }
                                  className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#18181B] px-3 py-1.5 font-mono text-xs text-zinc-200 transition-colors hover:border-white/[0.2] disabled:opacity-40"
                                >
                                  <Send className="h-3.5 w-3.5" strokeWidth={1.5} />
                                  <span>Instant ({instantAmt} XLM)</span>
                                </button>

                                <button
                                  type="button"
                                  disabled={
                                    Boolean(busyLabel) ||
                                    vault.frozen ||
                                    !canAttack
                                  }
                                  onClick={() =>
                                    handleSpend(envItem, attackAmt, true)
                                  }
                                  className="inline-flex items-center gap-1.5 rounded-md border border-red-500/35 bg-red-950/30 px-3 py-1.5 font-mono text-xs text-red-200 transition-colors hover:border-red-400/60 hover:bg-red-950/50 disabled:opacity-40"
                                >
                                  <ShieldAlert
                                    className="h-3.5 w-3.5 text-red-400"
                                    strokeWidth={1.5}
                                  />
                                  <span>
                                    Simulate Hack (
                                    {attackAmt > capXlm
                                      ? attackAmt
                                      : Math.ceil(capXlm * 2)}{" "}
                                    XLM)
                                  </span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    setCustomEnvId(
                                      isCustomOpen ? null : envItem.id
                                    )
                                  }
                                  className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] px-2.5 py-1.5 font-mono text-xs text-zinc-400 hover:border-white/[0.18] hover:text-zinc-100"
                                >
                                  <SlidersHorizontal
                                    className="h-3.5 w-3.5"
                                    strokeWidth={1.5}
                                  />
                                  <span>Custom / Policy</span>
                                </button>
                              </div>
                            )}

                            {isCustomOpen && !isReadOnly && (
                              <div className="mt-3.5 grid grid-cols-1 gap-3 rounded-md border border-white/[0.08] bg-[#0D0D10] p-3.5 sm:grid-cols-2">
                                <div className="space-y-2">
                                  <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                                    Custom Spend (Hot Key)
                                  </p>
                                  <input
                                    type="text"
                                    value={customSpendTo}
                                    onChange={(e) =>
                                      setCustomSpendTo(e.target.value)
                                    }
                                    placeholder="Recipient G... address"
                                    className="w-full rounded border border-white/[0.1] bg-[#09090B] px-2.5 py-1.5 font-mono text-xs text-zinc-200 focus:border-zinc-400 focus:outline-none"
                                  />
                                  <div className="flex gap-2">
                                    <input
                                      type="number"
                                      min="1"
                                      value={customSpendAmount}
                                      onChange={(e) =>
                                        setCustomSpendAmount(e.target.value)
                                      }
                                      placeholder="XLM"
                                      className="w-24 rounded border border-white/[0.1] bg-[#09090B] px-2.5 py-1.5 font-mono text-xs tabular-nums text-zinc-200 focus:border-zinc-400 focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      disabled={
                                        Boolean(busyLabel) || vault.frozen
                                      }
                                      onClick={() =>
                                        handleSpend(
                                          envItem,
                                          parseFloat(customSpendAmount),
                                          parseFloat(customSpendAmount) > capXlm,
                                          customSpendTo
                                        )
                                      }
                                      className="flex-1 rounded bg-zinc-100 px-3 py-1.5 font-mono text-xs font-medium text-zinc-950 hover:bg-white disabled:opacity-40"
                                    >
                                      Send XLM
                                    </button>
                                  </div>
                                </div>

                                {activeQuorumSigners.length >= vault.pqThreshold && (
                                  <div className="space-y-2 border-t border-white/[0.06] pt-3 sm:border-l sm:border-t-0 sm:pl-3 sm:pt-0">
                                    <p className="font-mono text-[10px] uppercase tracking-wider text-emerald-400">
                                      Update Instant Cap ({activeSpec.name} Quorum)
                                    </p>
                                    <p className="text-[11px] text-zinc-500">
                                      Hot key cannot raise caps — requires{" "}
                                      {vault.pqThreshold}-of-
                                      {vault.pqGuardiansHex.length} PQ signatures.
                                    </p>
                                    <div className="flex gap-2">
                                      <input
                                        type="number"
                                        min="1"
                                        value={customNewCap}
                                        onChange={(e) =>
                                          setCustomNewCap(e.target.value)
                                        }
                                        className="w-24 rounded border border-white/[0.1] bg-[#09090B] px-2.5 py-1.5 font-mono text-xs tabular-nums text-zinc-200 focus:border-zinc-400 focus:outline-none"
                                      />
                                      <button
                                        type="button"
                                        disabled={Boolean(busyLabel)}
                                        onClick={() =>
                                          handlePqUpdateLimit(
                                            envItem,
                                            parseFloat(customNewCap)
                                          )
                                        }
                                        className="flex-1 rounded border border-emerald-500/35 bg-emerald-950/30 px-3 py-1.5 font-mono text-xs text-emerald-200 hover:border-emerald-400/60 disabled:opacity-40"
                                      >
                                        Sign PQ Cap
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>

                {/* Timelock Security Queue */}
                <section className="rounded-xl border border-white/[0.08] bg-[#111114] p-5 sm:p-6">
                  <div className="flex items-center justify-between border-b border-white/[0.06] pb-4">
                    <div className="flex items-center gap-2.5">
                      <Clock className="h-4 w-4 text-zinc-400" strokeWidth={1.5} />
                      <h2 className="text-base font-medium text-zinc-100">
                        Timelock Queue &amp; {activeSpec.name} Kill-Switch
                      </h2>
                    </div>
                    {pendingWithdrawals.length > 0 && (
                      <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-xs text-amber-300">
                        {pendingWithdrawals.length} intercepted
                      </span>
                    )}
                  </div>

                  <div className="mt-4 space-y-3">
                    {withdrawals.length === 0 ? (
                      <p className="py-6 text-center text-sm text-zinc-500">
                        No intercepted withdrawals yet. Click{" "}
                        <span className="font-mono text-red-300">
                          Simulate Hack
                        </span>{" "}
                        on an envelope to trigger the timelock defense.
                      </p>
                    ) : (
                      withdrawals.map((w) => {
                        const remaining =
                          nowSecs > 0 ? Math.max(0, w.unlockAt - nowSecs) : 0;
                        const isPending = w.status === "Pending";
                        const canExec =
                          isPending &&
                          nowSecs > 0 &&
                          remaining === 0 &&
                          !vault.frozen;

                        return (
                          <div
                            key={w.id}
                            className={`rounded-lg border p-4 ${
                              isPending
                                ? "border-amber-500/35 bg-amber-950/15"
                                : "border-white/[0.06] bg-[#141418]"
                            }`}
                          >
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono text-xs text-zinc-400">
                                    Withdrawal #{w.id} · Envelope #{w.envelopeId}
                                  </span>
                                  <span
                                    className={`rounded px-2 py-0.5 font-mono text-[10px] uppercase ${
                                      w.status === "Pending"
                                        ? "bg-amber-500/20 text-amber-300"
                                        : w.status === "CancelledByPq"
                                          ? "bg-emerald-500/20 text-emerald-300"
                                          : w.status === "ApprovedByPq"
                                            ? "bg-zinc-200/15 text-zinc-200"
                                            : "bg-zinc-800 text-zinc-300"
                                    }`}
                                  >
                                    {w.status === "CancelledByPq"
                                      ? `Cancelled by ${activeSpec.name}`
                                      : w.status === "ApprovedByPq"
                                        ? `Approved by ${activeSpec.name}`
                                        : w.status}
                                  </span>
                                </div>
                                <p className="mt-1.5 font-mono text-xs text-zinc-400">
                                  To: {shortenAddress(w.to, 8, 6)}
                                </p>
                              </div>

                              <div className="text-right">
                                <p className="font-mono text-lg font-semibold tabular-nums text-zinc-100">
                                  {formatXlm(w.amountStroops)} XLM
                                </p>
                                {isPending && nowSecs > 0 && (
                                  <p className="font-mono text-xs tabular-nums text-amber-300">
                                    {remaining > 0
                                      ? `Unlocks in ${formatCountdown(remaining)}`
                                      : "Timelock expired"}
                                  </p>
                                )}
                              </div>
                            </div>

                            {isPending && !isReadOnly && (
                              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3.5">
                                {activeQuorumSigners.length >= vault.pqThreshold && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={Boolean(busyLabel)}
                                      onClick={() => handlePqFreeze(w)}
                                      className="inline-flex items-center gap-1.5 rounded-md bg-red-500 px-3.5 py-1.5 font-mono text-xs font-medium text-white transition-colors hover:bg-red-400 disabled:opacity-50"
                                    >
                                      <Lock
                                        className="h-3.5 w-3.5"
                                        strokeWidth={1.5}
                                      />
                                      <span>
                                        Emergency Freeze &amp; Cancel (
                                        {vault.pqThreshold}-of-
                                        {vault.pqGuardiansHex.length}{" "}
                                        {activeSpec.name})
                                      </span>
                                    </button>

                                    <button
                                      type="button"
                                      disabled={
                                        Boolean(busyLabel) || vault.frozen
                                      }
                                      onClick={() => handlePqApprove(w)}
                                      className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#18181B] px-3 py-1.5 font-mono text-xs text-zinc-200 hover:border-white/[0.22] disabled:opacity-40"
                                    >
                                      <ShieldCheck
                                        className="h-3.5 w-3.5 text-emerald-400"
                                        strokeWidth={1.5}
                                      />
                                      <span>Fast-Approve</span>
                                    </button>
                                  </>
                                )}

                                <button
                                  type="button"
                                  disabled={Boolean(busyLabel) || !canExec}
                                  onClick={() => handleExecuteWithdrawal(w)}
                                  className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] px-3 py-1.5 font-mono text-xs text-zinc-400 hover:border-white/[0.18] hover:text-zinc-100 disabled:opacity-35"
                                >
                                  <span>Execute</span>
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>
              </div>

              {/* RIGHT COLUMN: PQ Guardian Quorum Lab + Tabbed Feed / Watchtower */}
              <div className="space-y-6 lg:col-span-5">
                {/* Post-Quantum Guardian Quorum Card */}
                <section className="rounded-xl border border-white/[0.08] bg-[#111114] p-5">
                  <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] pb-3.5">
                    <div className="flex items-center gap-2">
                      <KeyRound
                        className="h-4 w-4 text-zinc-400"
                        strokeWidth={1.5}
                      />
                      <h2 className="text-sm font-medium text-zinc-100">
                        {activeSpec.name} Guardian Quorum
                      </h2>
                    </div>
                    <span className="rounded border border-emerald-500/30 bg-emerald-950/25 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                      {activeSpec.nistLevel}
                    </span>
                  </div>

                  <dl className="mt-4 space-y-2 font-mono text-xs">
                    <div className="flex items-center justify-between">
                      <dt className="text-zinc-500">CAP-87 Host Fn</dt>
                      <dd className="text-zinc-200">{activeSpec.hostFn}</dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-zinc-500">Quorum Policy</dt>
                      <dd className="tabular-nums text-emerald-400">
                        {vault.pqThreshold}-of-{vault.pqGuardiansHex.length}{" "}
                        Guardians
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-zinc-500">Key / Sig Size</dt>
                      <dd className="tabular-nums text-zinc-200">
                        {activeSpec.pkBytes.toLocaleString("en-US")} B /{" "}
                        {activeSpec.sigBytes.toLocaleString("en-US")} B
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-zinc-500">Domain Context</dt>
                      <dd className="text-zinc-300">{PQ_CONTEXT_LABEL}</dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-zinc-500">Replay Nonce</dt>
                      <dd className="tabular-nums text-emerald-400">
                        #{vault.pqNonce}
                      </dd>
                    </div>
                  </dl>

                  {/* Interactive M-of-N Guardian Co-Signer Roster */}
                  <div className="mt-4 rounded-lg border border-white/[0.06] bg-[#0D0D10] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                        <Users className="h-3 w-3" strokeWidth={1.5} />
                        <span>
                          {vault.pqGuardiansHex.length > 1
                            ? `Select ${vault.pqThreshold} Co-Signers`
                            : "On-Chain Guardian Key"}
                        </span>
                      </span>
                      {!isReadOnly && localGuardians.length > 0 && (
                        <button
                          type="button"
                          onClick={handleExportGuardianKey}
                          className="inline-flex items-center gap-1 font-mono text-[10px] text-zinc-400 hover:text-zinc-100"
                        >
                          <Download className="h-3 w-3" strokeWidth={1.5} />
                          <span>Export Key</span>
                        </button>
                      )}
                    </div>

                    <div className="mt-2 space-y-1.5">
                      {vault.pqGuardiansHex.map((pkHex, idx) => {
                        const localEntry = localGuardians.find(
                          (g) => g.index === idx
                        );
                        const isSelected = activeQuorumSigners.some(
                          (g) => g.index === idx
                        );
                        return (
                          <button
                            key={idx}
                            type="button"
                            disabled={isReadOnly || vault.pqGuardiansHex.length <= 1}
                            onClick={() => toggleGuardianCoSigner(idx)}
                            className={`flex w-full items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-left font-mono text-[11px] transition-colors ${
                              isSelected
                                ? "border-emerald-500/35 bg-emerald-950/20 text-zinc-100"
                                : "border-white/[0.05] bg-[#111114] text-zinc-500 hover:border-white/[0.15]"
                            }`}
                          >
                            <span className="flex items-center gap-1.5">
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  isSelected ? "bg-emerald-400" : "bg-zinc-600"
                                }`}
                              />
                              <span>
                                #{idx}{" "}
                                {localEntry?.role ?? `Guardian #${idx}`}
                              </span>
                            </span>
                            <span className="text-[10px] text-zinc-500">
                              0x{pkHex.slice(0, 10)}...{pkHex.slice(-6)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Live Protocol 30 Host-Function CPU & Fee Telemetry */}
                  {(latestCap84Telemetry || latestCap87Telemetry) && (
                    <div className="mt-3 rounded-lg border border-white/[0.06] bg-[#0D0D10] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                          <Cpu
                            className="h-3 w-3 text-emerald-400"
                            strokeWidth={1.5}
                          />
                          <span>Live Protocol 30 Host Telemetry</span>
                        </span>
                        <span className="font-mono text-[10px] text-zinc-500">
                          RPC Simulation
                        </span>
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px]">
                        <div className="rounded border border-white/[0.06] bg-[#111114] px-2.5 py-2">
                          <p className="text-[10px] text-zinc-500">
                            CAP-84 Muxed
                          </p>
                          <p className="mt-0.5 tabular-nums text-zinc-200">
                            {latestCap84Telemetry
                              ? formatCpuInsns(latestCap84Telemetry.instructions)
                              : "Pending"}
                          </p>
                          <p className="text-[10px] tabular-nums text-zinc-500">
                            {latestCap84Telemetry
                              ? formatFeeXlm(
                                  latestCap84Telemetry.minResourceFeeStroops
                                )
                              : "—"}
                          </p>
                        </div>
                        <div className="rounded border border-emerald-500/20 bg-emerald-950/15 px-2.5 py-2">
                          <p className="text-[10px] text-emerald-400/90">
                            CAP-87 {activeSpec.name}
                          </p>
                          <p className="mt-0.5 tabular-nums text-emerald-200">
                            {latestCap87Telemetry
                              ? formatCpuInsns(latestCap87Telemetry.instructions)
                              : "Run PQ action"}
                          </p>
                          <p className="text-[10px] tabular-nums text-emerald-400/75">
                            {latestCap87Telemetry
                              ? `${formatFeeXlm(latestCap87Telemetry.minResourceFeeStroops)}${
                                  latestCap87Telemetry.mlDsaSignMs
                                    ? ` · ${latestCap87Telemetry.mlDsaSignMs}ms`
                                    : ""
                                }`
                              : "Native host fn"}
                          </p>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Interactive Cryptographic Proof Lab + Air-Gapped Relayer */}
                  {!isReadOnly && activeQuorumSigners.length >= vault.pqThreshold && (
                    <div className="mt-4 space-y-2.5 border-t border-white/[0.06] pt-4">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <button
                          type="button"
                          disabled={Boolean(busyLabel)}
                          onClick={handleTestForgedSignature}
                          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-white/[0.12] bg-[#18181B] px-3 py-2 font-mono text-xs text-zinc-200 transition-colors hover:border-white/[0.24] disabled:opacity-40"
                        >
                          <ShieldAlert
                            className="h-3.5 w-3.5 shrink-0 text-amber-400"
                            strokeWidth={1.5}
                          />
                          <span>Test Forged Sig</span>
                        </button>

                        {!vault.frozen ? (
                          <button
                            type="button"
                            disabled={Boolean(busyLabel)}
                            onClick={handlePqPanicFreezeVault}
                            className="inline-flex items-center justify-center gap-1.5 rounded-md border border-red-500/35 bg-red-950/30 px-3 py-2 font-mono text-xs text-red-200 transition-colors hover:border-red-400/60 disabled:opacity-40"
                          >
                            <Lock
                              className="h-3.5 w-3.5 shrink-0"
                              strokeWidth={1.5}
                            />
                            <span>Panic Freeze</span>
                          </button>
                        ) : (
                          <div className="inline-flex items-center justify-center rounded-md border border-red-500/20 bg-red-950/15 px-3 py-2 font-mono text-xs text-red-300">
                            Vault Locked
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setShowAirGap((v) => !v);
                          setAirGapSigHex("");
                          setAirGapSignMs(null);
                        }}
                        className={`inline-flex w-full items-center justify-center gap-1.5 rounded-md border px-3 py-2 font-mono text-xs transition-colors ${
                          showAirGap
                            ? "border-emerald-500/40 bg-emerald-950/25 text-emerald-200"
                            : "border-white/[0.1] bg-[#141418] text-zinc-300 hover:border-white/[0.22] hover:text-white"
                        }`}
                      >
                        <Radio
                          className="h-3.5 w-3.5 shrink-0 text-emerald-400"
                          strokeWidth={1.5}
                        />
                        <span>
                          {showAirGap
                            ? "Hide Air-Gapped Cold Signer"
                            : "Air-Gapped Cold Signer / Relayer"}
                        </span>
                      </button>

                      {showAirGap && airGapPrimaryGuardian && (
                        <div className="space-y-3 rounded-lg border border-white/[0.1] bg-[#0B0B0E] p-3.5 font-mono text-[11px]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[10px] uppercase tracking-wider text-emerald-400">
                              Air-Gapped {activeSpec.name} Relay
                            </span>
                            <span className="text-[10px] text-zinc-500">
                              Nonce #{vault.pqNonce}
                            </span>
                          </div>
                          <p className="font-sans text-[11px] leading-relaxed text-zinc-400">
                            Sign with{" "}
                            <code className="font-mono text-zinc-300">
                              {airGapPrimaryGuardian.role}
                            </code>{" "}
                            completely offline via{" "}
                            <code className="font-mono text-zinc-300">
                              sdk/cli.mjs sign
                            </code>{" "}
                            and relay the {activeSpec.sigBytes.toLocaleString("en-US")} B
                            signature permissionlessly on-chain.
                            {vault.pqThreshold > 1 && (
                              <span className="mt-1 block text-zinc-500">
                                Sandbox quorum note: for {vault.pqThreshold}-of-
                                {vault.pqGuardiansHex.length} vaults, the remaining
                                selected sandbox co-signer(s) attach automatically on
                                broadcast; in production each guardian signs the same
                                canonical hex offline.
                              </span>
                            )}
                          </p>

                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setAirGapAction("panic");
                                setAirGapSigHex("");
                                setAirGapSignMs(null);
                              }}
                              className={`rounded border px-2 py-1 text-[10px] ${
                                airGapAction === "panic"
                                  ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
                                  : "border-white/[0.08] bg-[#141418] text-zinc-400"
                              }`}
                            >
                              PANIC Freeze
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setAirGapAction("rotate");
                                setAirGapSigHex("");
                                setAirGapSignMs(null);
                              }}
                              className={`rounded border px-2 py-1 text-[10px] ${
                                airGapAction === "rotate"
                                  ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
                                  : "border-white/[0.08] bg-[#141418] text-zinc-400"
                              }`}
                            >
                              ROTATE Owner
                            </button>
                            {airGapFirstPending && (
                              <button
                                type="button"
                                onClick={() => {
                                  setAirGapAction("freeze");
                                  setAirGapSigHex("");
                                  setAirGapSignMs(null);
                                }}
                                className={`rounded border px-2 py-1 text-[10px] ${
                                  airGapAction === "freeze"
                                    ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
                                    : "border-white/[0.08] bg-[#141418] text-zinc-400"
                                }`}
                              >
                                FREEZE #{airGapFirstPending.id}
                              </button>
                            )}
                          </div>

                          <div className="rounded border border-white/[0.06] bg-[#111114] p-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[10px] text-zinc-500">
                                Canonical Payload ({airGapPayloadHex.length / 2} B)
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopy(
                                    "airgap-cli",
                                    `node sdk/cli.mjs sign ${airGapPayloadHex} --keyfile quantum-vault-${vault.id}-guardian-${airGapPrimaryGuardian.index}.json`
                                  )
                                }
                                className="inline-flex items-center gap-1 text-[10px] text-zinc-300 hover:text-white"
                              >
                                {copiedId === "airgap-cli" ? (
                                  <>
                                    <Check className="h-3 w-3 text-emerald-400" />
                                    <span>Copied CLI</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    <span>Copy CLI Cmd</span>
                                  </>
                                )}
                              </button>
                            </div>
                            <p className="mt-1 break-all text-[10px] text-zinc-300">
                              0x{airGapPayloadHex}
                            </p>
                          </div>

                          <div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[10px] text-zinc-500">
                                {activeSpec.sigBytes.toLocaleString("en-US")} B{" "}
                                {activeSpec.name} Sig Hex
                              </span>
                              <button
                                type="button"
                                onClick={handleSimulateAirGapSign}
                                className="text-[10px] text-emerald-400 hover:text-emerald-300"
                              >
                                Sign Offline (Local FIPS 204)
                              </button>
                            </div>
                            <textarea
                              rows={2}
                              value={airGapSigHex}
                              onChange={(e) => {
                                setAirGapSigHex(e.target.value);
                                setAirGapSignMs(null);
                              }}
                              placeholder={`Paste ${(activeSpec.sigBytes * 2).toLocaleString("en-US")}-char hex sig or click Sign Offline...`}
                              className="mt-1 w-full rounded border border-white/[0.1] bg-[#09090B] p-2 font-mono text-[10px] text-zinc-200 focus:border-zinc-400 focus:outline-none"
                            />
                            {airGapSigValidLocal !== null && (
                              <p
                                className={`mt-1 text-[10px] ${
                                  airGapSigValidLocal
                                    ? "text-emerald-400"
                                    : "text-red-400"
                                }`}
                              >
                                {airGapSigValidLocal
                                  ? `LOCAL FIPS 204 VERIFY PASS · ${activeSpec.sigBytes.toLocaleString("en-US")} B${airGapSignMs ? ` (${airGapSignMs}ms)` : ""}`
                                  : `Invalid ${activeSpec.name} signature`}
                              </p>
                            )}
                          </div>

                          <button
                            type="button"
                            disabled={Boolean(busyLabel) || !airGapSigValidLocal}
                            onClick={handleBroadcastAirGapSig}
                            className="w-full rounded-md bg-zinc-100 px-3 py-2 text-xs font-medium text-zinc-950 transition-colors hover:bg-white disabled:opacity-40"
                          >
                            Broadcast Pre-Signed Sig On-Chain
                          </button>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setShowUpgradeTier((prev) => {
                            if (!prev) {
                              if (vault.pqAlgorithm === 44) {
                                setUpgradeTargetId("quorum65");
                              } else if (
                                vault.pqAlgorithm === 87 &&
                                vault.pqThreshold === 1
                              ) {
                                setUpgradeTargetId("board87");
                              } else {
                                setUpgradeTargetId("sovereign87");
                              }
                            }
                            return !prev;
                          });
                        }}
                        className={`inline-flex w-full items-center justify-center gap-1.5 rounded-md border px-3 py-2 font-mono text-xs transition-colors ${
                          showUpgradeTier
                            ? "border-emerald-500/40 bg-emerald-950/25 text-emerald-200"
                            : "border-white/[0.1] bg-[#141418] text-zinc-300 hover:border-white/[0.22] hover:text-white"
                        }`}
                      >
                        <ArrowUpCircle
                          className="h-3.5 w-3.5 shrink-0 text-emerald-400"
                          strokeWidth={1.5}
                        />
                        <span>
                          {showUpgradeTier
                            ? "Hide PQ Tier Upgrade"
                            : "Upgrade PQ Tier / Rotate Quorum"}
                        </span>
                      </button>

                      {showUpgradeTier && (
                        <div className="space-y-3 rounded-lg border border-white/[0.1] bg-[#0B0B0E] p-3.5 font-mono text-[11px]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[10px] uppercase tracking-wider text-emerald-400">
                              Zero-Downtime CAP-87 Tier Migration
                            </span>
                            <span className="text-[10px] text-zinc-500">
                              Nonce #{vault.pqNonce}
                            </span>
                          </div>
                          <p className="font-sans text-[11px] leading-relaxed text-zinc-400">
                            Authorize{" "}
                            <code className="font-mono text-zinc-300">
                              pq_rotate_guardians
                            </code>{" "}
                            with your current {vault.pqThreshold}-of-
                            {vault.pqGuardiansHex.length} {activeSpec.name}{" "}
                            quorum to migrate security tiers or rotate keys
                            without moving funds or changing{" "}
                            <code className="font-mono text-zinc-300">W...</code>{" "}
                            addresses.
                          </p>

                          <div className="space-y-1.5">
                            {UPGRADE_TARGETS.map((opt) => {
                              const active = upgradeTargetId === opt.id;
                              const isCurrent =
                                vault.pqAlgorithm === opt.alg &&
                                vault.pqThreshold === opt.threshold &&
                                vault.pqGuardiansHex.length === opt.roles.length;
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => setUpgradeTargetId(opt.id)}
                                  className={`w-full rounded border px-2.5 py-2 text-left transition-colors ${
                                    active
                                      ? "border-emerald-500/45 bg-emerald-950/25 text-zinc-100"
                                      : "border-white/[0.06] bg-[#141418] text-zinc-400 hover:border-white/[0.18] hover:text-zinc-200"
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-semibold">
                                      {opt.label}
                                    </span>
                                    <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[9px] text-zinc-300">
                                      {isCurrent ? "ROTATE KEYS" : opt.badge}
                                    </span>
                                  </div>
                                  <p className="mt-0.5 text-[10px] text-zinc-500">
                                    {opt.detail}
                                  </p>
                                </button>
                              );
                            })}
                          </div>

                          <button
                            type="button"
                            disabled={Boolean(busyLabel)}
                            onClick={handlePqUpgradeTier}
                            className="w-full rounded-md bg-emerald-500 px-3 py-2 text-xs font-semibold text-zinc-950 transition-colors hover:bg-emerald-400 disabled:opacity-40"
                          >
                            Sign &amp; Upgrade Quorum On-Chain
                          </button>
                        </div>
                      )}

                      {forgedProof && (
                        <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3 font-mono text-[11px]">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-emerald-300">
                            <span className="font-semibold">
                              {forgedProof.rejected
                                ? `VERIFIED: ${forgedProof.algName} 1-bit forgery rejected`
                                : "Unexpected acceptance"}
                            </span>
                            <span className="shrink-0 whitespace-nowrap rounded bg-emerald-950/60 px-1.5 py-0.5 text-[10px]">
                              {forgedProof.flippedByteHex}
                            </span>
                          </div>
                          <p className="mt-1.5 break-all text-[10px] leading-relaxed text-zinc-400">
                            RPC Host Trap: {forgedProof.rpcError.slice(0, 220)}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </section>

                {/* Tabbed On-Chain Verification Feed + Live Watchtower RPC Events */}
                <section className="rounded-xl border border-white/[0.08] bg-[#111114] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3.5">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setFeedTab("txs")}
                        className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-mono text-xs transition-colors ${
                          feedTab === "txs"
                            ? "bg-[#1C1C22] text-zinc-100"
                            : "text-zinc-500 hover:text-zinc-300"
                        }`}
                      >
                        <Terminal className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>Tx Feed ({audits.length})</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setFeedTab("watchtower");
                          void refreshWatchtower(vault.id);
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-mono text-xs transition-colors ${
                          feedTab === "watchtower"
                            ? "bg-[#1C1C22] text-emerald-300"
                            : "text-zinc-500 hover:text-zinc-300"
                        }`}
                      >
                        <Activity className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>Watchtower ({watchtowerEvents.length})</span>
                      </button>
                    </div>

                    {feedTab === "txs" ? (
                      <button
                        type="button"
                        onClick={handleExportAuditJson}
                        title="Export verifiable compliance audit report (JSON)"
                        className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#18181B] px-2 py-1 font-mono text-[10px] text-zinc-300 hover:border-white/[0.22] hover:text-white"
                      >
                        <Download className="h-3 w-3" strokeWidth={1.5} />
                        <span>Export JSON</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={watchtowerLoading}
                        onClick={() => refreshWatchtower(vault.id)}
                        className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#18181B] px-2 py-1 font-mono text-[10px] text-zinc-300 hover:border-white/[0.22]"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${watchtowerLoading ? "animate-spin" : ""}`}
                          strokeWidth={1.5}
                        />
                        <span>
                          {watchtowerLedger ? `#${watchtowerLedger}` : "Poll RPC"}
                        </span>
                      </button>
                    )}
                  </div>

                  {feedTab === "txs" ? (
                    <div className="mt-4 max-h-[440px] space-y-2.5 overflow-y-auto pr-1">
                      {audits.length === 0 ? (
                        <p className="py-6 text-center text-xs text-zinc-500">
                          Session transactions appear here. Switch to{" "}
                          <span className="font-mono text-emerald-400">
                            Watchtower
                          </span>{" "}
                          to inspect live on-chain RPC contract events.
                        </p>
                      ) : (
                        audits.map((a) => (
                          <div
                            key={a.id}
                            className="rounded-lg border border-white/[0.06] bg-[#141418] p-3.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-xs font-medium text-zinc-100">
                                {a.action}
                              </span>
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                                  a.capTag === "CAP-87"
                                    ? "bg-emerald-500/15 text-emerald-300"
                                    : a.capTag === "TIMELOCK"
                                      ? "bg-amber-500/15 text-amber-300"
                                      : "bg-zinc-800 text-zinc-300"
                                }`}
                              >
                                {a.capTag}
                              </span>
                            </div>
                            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                              {a.detail}
                            </p>
                            {a.telemetry && a.telemetry.instructions > 0 && (
                              <p className="mt-1.5 font-mono text-[10px] tabular-nums text-zinc-500">
                                {formatCpuInsns(a.telemetry.instructions)} ·{" "}
                                {formatFeeXlm(a.telemetry.minResourceFeeStroops)}
                                {a.telemetry.mlDsaSignMs
                                  ? ` · ${a.telemetry.mlDsaSignMs}ms FIPS-204`
                                  : ""}
                              </p>
                            )}
                            <div className="mt-2.5 flex items-center justify-between gap-2 font-mono text-[11px]">
                              <span className="text-zinc-500">
                                {a.meta || shortenAddress(a.txHash, 8, 6)}
                              </span>
                              <a
                                href={stellarExpertTxUrl(a.txHash)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-zinc-300 transition-colors hover:text-white"
                              >
                                <span>Stellar Expert</span>
                                <ArrowUpRight
                                  className="h-3 w-3"
                                  strokeWidth={1.5}
                                />
                              </a>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  ) : (
                    <div className="mt-4 max-h-[440px] space-y-2.5 overflow-y-auto pr-1">
                      {watchtowerEvents.length === 0 ? (
                        <p className="py-6 text-center text-xs text-zinc-500">
                          {watchtowerLoading
                            ? "Streaming live Soroban events via getEvents RPC..."
                            : "No recent ledger events found for this vault."}
                        </p>
                      ) : (
                        watchtowerEvents.map((ev) => (
                          <div
                            key={ev.id}
                            className={`rounded-lg border p-3 ${
                              ev.severity === "alert"
                                ? "border-amber-500/35 bg-amber-950/15"
                                : ev.severity === "pq"
                                  ? "border-emerald-500/25 bg-emerald-950/10"
                                  : "border-white/[0.06] bg-[#141418]"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                              <span className="font-medium text-zinc-100">
                                {ev.eventName}
                              </span>
                              <span className="tabular-nums text-[10px] text-zinc-500">
                                Ledger #{ev.ledger}
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-zinc-400">
                              {ev.summary}
                            </p>
                            <div className="mt-2 flex items-center justify-between gap-2 font-mono text-[10px]">
                              <span className="text-zinc-500">
                                {ev.closedAt.replace("T", " ").replace("Z", " UTC")}
                              </span>
                              {ev.txHash && (
                                <a
                                  href={stellarExpertTxUrl(ev.txHash)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-zinc-300 hover:text-white"
                                >
                                  <span>Tx</span>
                                  <ArrowUpRight className="h-3 w-3" />
                                </a>
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </section>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
