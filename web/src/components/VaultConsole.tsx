"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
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
  Wallet,
  Zap,
} from "lucide-react";
import {
  CONTRACT_ID,
  Keypair,
  PQ_CONTEXT_LABEL,
  type AuditEntry,
  type EnvelopeState,
  type SandboxKeys,
  type SignerMode,
  type VaultState,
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
  formatCpuInsns,
  formatFeeXlm,
  formatXlm,
  generateMlDsa44Keypair,
  launchOneClickSandbox,
  pqApproveWithdrawalOnChain,
  pqEmergencyFreezeVaultOnChain,
  pqFreezeAndCancelOnChain,
  pqUnfreezeAndRotateOnChain,
  pqUpdateLimitOnChain,
  relayPreSignedPqFreezeWithdrawalOnChain,
  relayPreSignedPqPanicFreezeOnChain,
  relayPreSignedPqRotateOnChain,
  shortenAddress,
  signMlDsa44Timed,
  spendOnChain,
  stellarExpertTxUrl,
  stellarLabContractUrl,
  testForgedMlDsaSignatureOnChain,
  verifyMlDsa44Local,
} from "@/lib/quantumVault";

const STORAGE_KEY = "quantum-vault:sandbox:v2";

interface PersistedSession {
  mode: SignerMode;
  sandboxKeys: SandboxKeys | null;
  freighterAddress: string | null;
  freighterPqSecret: string | null;
  vaultId: number;
  audits: AuditEntry[];
}

interface ForgedProofState {
  rejected: boolean;
  rpcError: string;
  flippedByteHex: string;
}

function formatCountdown(secondsRemaining: number): string {
  if (secondsRemaining <= 0) return "00:00";
  const mins = Math.floor(secondsRemaining / 60);
  const secs = secondsRemaining % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function VaultConsole() {
  const [mode, setMode] = useState<SignerMode | null>(null);
  const [sandboxKeys, setSandboxKeys] = useState<SandboxKeys | null>(null);
  const [freighterAddress, setFreighterAddress] = useState<string | null>(null);
  const [freighterPqSecret, setFreighterPqSecret] = useState<string | null>(
    null
  );

  const [vault, setVault] = useState<VaultState | null>(null);
  const [envelopes, setEnvelopes] = useState<EnvelopeState[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalState[]>([]);
  const [audits, setAudits] = useState<AuditEntry[]>([]);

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

  // Live forged ML-DSA-44 RPC rejection proof
  const [forgedProof, setForgedProof] = useState<ForgedProofState | null>(null);

  // Air-gapped cold signer / permissionless relayer drawer
  const [showAirGap, setShowAirGap] = useState(false);
  const [airGapAction, setAirGapAction] = useState<"panic" | "rotate" | "freeze">(
    "panic"
  );
  const [airGapSigHex, setAirGapSigHex] = useState("");
  const [airGapSignMs, setAirGapSignMs] = useState<number | null>(null);

  // Collapsible SDK & CLI integration drawer
  const [showSdkPanel, setShowSdkPanel] = useState(false);

  useEffect(() => {
    const tick = () => setNowSecs(Math.floor(Date.now() / 1000));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, []);

  const refreshChainState = useCallback(
    async (targetVaultId: number, readSource?: string) => {
      const state = await fetchFullVaultState(targetVaultId, readSource);
      setVault(state.vault);
      setEnvelopes(state.envelopes);
      setWithdrawals(state.withdrawals);
    },
    []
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
        setFreighterPqSecret(saved.freighterPqSecret);
        setAudits(saved.audits || []);
        setVault(state.vault);
        setEnvelopes(state.envelopes);
        setWithdrawals(state.withdrawals);
      } catch {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    }
    void restore();
    return () => {
      active = false;
    };
  }, []);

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
            freighterPqSecret,
            vaultId: vault.id,
            audits: updated,
          });
        }
        return updated;
      });
    },
    [vault, mode, sandboxKeys, freighterAddress, freighterPqSecret, persistSession]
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

  const pqSecretHex =
    mode === "sandbox"
      ? sandboxKeys?.pqSecretKeyHex ?? null
      : mode === "freighter"
        ? freighterPqSecret
        : null;

  async function handleLaunchSandbox() {
    setErrorMsg(null);
    setForgedProof(null);
    setBusyLabel("Initializing Stellar Protocol 30 sandbox...");
    try {
      const { keys, audits: initAudits } = await launchOneClickSandbox(
        (step) => setBusyLabel(step)
      );
      setMode("sandbox");
      setSandboxKeys(keys);
      setFreighterAddress(null);
      setFreighterPqSecret(null);
      setAudits(initAudits);
      setCustomSpendTo(keys.vendorPublic);
      await refreshChainState(keys.vaultId, keys.hotPublic);
      persistSession({
        mode: "sandbox",
        sandboxKeys: keys,
        freighterAddress: null,
        freighterPqSecret: null,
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
      setBusyLabel(
        "Generating ML-DSA-44 guardian key & creating Vault via Freighter..."
      );
      const pq = generateMlDsa44Keypair();
      const signer = { type: "freighter" as const, publicKey: address };
      const created = await createVaultOnChain(
        signer,
        address,
        pq.publicKeyHex,
        90
      );
      const initAudit: AuditEntry = {
        id: crypto.randomUUID(),
        action: "create_vault",
        capTag: "PROTOCOL 30",
        detail: `Vault #${created.vaultId} initialized via Freighter (${shortenAddress(address)})`,
        txHash: created.hash,
        timestamp: Date.now(),
        meta: "1,312 B ML-DSA-44 pk",
        telemetry: created.telemetry,
      };
      setMode("freighter");
      setFreighterAddress(address);
      setFreighterPqSecret(pq.secretKeyHex);
      setSandboxKeys(null);
      setAudits([initAudit]);
      await refreshChainState(created.vaultId, address);
      persistSession({
        mode: "freighter",
        sandboxKeys: null,
        freighterAddress: address,
        freighterPqSecret: pq.secretKeyHex,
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
      setFreighterPqSecret(null);
      setAudits([]);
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
    setFreighterPqSecret(null);
    setVault(null);
    setEnvelopes([]);
    setWithdrawals([]);
    setAudits([]);
    setForgedProof(null);
    setErrorMsg(null);
  }

  async function handleCreateEnvelope(e: React.FormEvent) {
    e.preventDefault();
    if (!vault) return;
    setErrorMsg(null);
    setBusyLabel(`Creating CAP-84 W... envelope '${newEnvLabel}' on-chain...`);
    try {
      const signer = getActiveOwnerSigner();
      const limitNum = parseFloat(newEnvLimit);
      const res = await createEnvelopeOnChain(
        signer,
        vault.id,
        newEnvLabel.trim(),
        limitNum
      );
      pushAudit({
        action: "create_envelope",
        capTag: "CAP-84",
        detail: `Created '${newEnvLabel.trim()}' (cap ${limitNum} XLM) → ${shortenAddress(res.muxedWAddress, 8, 6)}`,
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
    setErrorMsg(null);
    setBusyLabel(
      isAttackSim
        ? `Simulating compromised hot-key drain (${amountXlm} XLM > cap)...`
        : `Sending ${amountXlm} XLM from '${envItem.label}'...`
    );
    try {
      const signer = getActiveOwnerSigner();
      const destination =
        explicitRecipient?.trim() ||
        sandboxKeys?.vendorPublic ||
        Keypair.random().publicKey();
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
    if (!vault || !pqSecretHex) return;
    setErrorMsg(null);
    setBusyLabel(
      `Signing LIMIT policy update (${newCapXlm} XLM) with ML-DSA-44 & submitting on-chain...`
    );
    try {
      const submitter = getGuardianSubmitterSigner();
      const res = await pqUpdateLimitOnChain(
        submitter,
        vault.id,
        envItem.id,
        newCapXlm,
        vault.pqNonce,
        pqSecretHex
      );
      pushAudit({
        action: "pq_update_limit",
        capTag: "CAP-87",
        detail: `ML-DSA-44 updated '${envItem.label}' instant cap → ${newCapXlm} XLM`,
        txHash: res.hash,
        meta: `${res.signatureBytes.toLocaleString("en-US")} B ML-DSA-44 sig`,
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
    if (!vault || !pqSecretHex) return;
    setErrorMsg(null);
    setBusyLabel(
      "Signing proactive PANIC freeze with ML-DSA-44 (2,420 B) & locking vault on-chain..."
    );
    try {
      const submitter = getGuardianSubmitterSigner();
      const res = await pqEmergencyFreezeVaultOnChain(
        submitter,
        vault.id,
        vault.pqNonce,
        pqSecretHex
      );
      pushAudit({
        action: "pq_emergency_freeze_vault",
        capTag: "CAP-87",
        detail: `Proactive ML-DSA-44 panic freeze locked Vault #${vault.id} on-chain`,
        txHash: res.hash,
        meta: `${res.signatureBytes.toLocaleString("en-US")} B ML-DSA-44 sig`,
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
    if (!vault || !pqSecretHex) return;
    setErrorMsg(null);
    setBusyLabel(
      "Flipping 1 bit in ML-DSA-44 signature & simulating against live Stellar Protocol 30 RPC..."
    );
    try {
      const proof = await testForgedMlDsaSignatureOnChain(
        vault.owner,
        vault.id,
        vault.pqNonce,
        pqSecretHex
      );
      setForgedProof(proof);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  async function handlePqFreeze(w: WithdrawalState) {
    if (!vault || !pqSecretHex) return;
    setErrorMsg(null);
    setBusyLabel(
      "Signing FREEZE payload with ML-DSA-44 (2,420 B) & verifying natively on Stellar Protocol 30..."
    );
    try {
      const submitter = getGuardianSubmitterSigner();
      const res = await pqFreezeAndCancelOnChain(
        submitter,
        vault.id,
        w.id,
        vault.pqNonce,
        pqSecretHex
      );
      pushAudit({
        action: "pq_freeze_and_cancel",
        capTag: "CAP-87",
        detail: `ML-DSA-44 verified on-chain: Withdrawal #${w.id} cancelled, ${formatXlm(w.amountStroops)} XLM refunded, vault FROZEN`,
        txHash: res.hash,
        meta: `${res.signatureBytes.toLocaleString("en-US")} B ML-DSA-44 sig`,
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
    if (!vault || !pqSecretHex) return;
    setErrorMsg(null);
    setBusyLabel("Signing APPROVE payload with ML-DSA-44 & releasing funds...");
    try {
      const submitter = getGuardianSubmitterSigner();
      const res = await pqApproveWithdrawalOnChain(
        submitter,
        vault.id,
        w.id,
        vault.pqNonce,
        pqSecretHex
      );
      pushAudit({
        action: "pq_approve_withdrawal",
        capTag: "CAP-87",
        detail: `ML-DSA-44 verified on-chain: fast-approved Withdrawal #${w.id} (${formatXlm(w.amountStroops)} XLM)`,
        txHash: res.hash,
        meta: `${res.signatureBytes.toLocaleString("en-US")} B ML-DSA-44 sig`,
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
    if (!vault || !pqSecretHex) return;
    setErrorMsg(null);
    setBusyLabel(
      "Signing ROTATE payload with ML-DSA-44 (new nonce) & restoring vault to recovery wallet..."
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
        pqSecretHex
      );
      pushAudit({
        action: "pq_unfreeze_and_rotate",
        capTag: "CAP-87",
        detail: `ML-DSA-44 verified on-chain: rotated owner → ${shortenAddress(newOwner)} & unfroze vault`,
        txHash: res.hash,
        meta: `${res.signatureBytes.toLocaleString("en-US")} B ML-DSA-44 sig`,
        telemetry: res.telemetry,
      });
      await refreshChainState(vault.id, newOwner);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  function handleExportAuditJson() {
    if (!vault) return;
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
        pqAlgorithm: "ML-DSA-44 (NIST FIPS 204 / CAP-87)",
        pqDomainContext: PQ_CONTEXT_LABEL,
        pqPublicKeyHex: vault.pqPublicKeyHex,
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
    if (!vault || !pqSecretHex) return;
    const bundle = {
      format: "quantum-vault-guardian-v1",
      algorithm: "ML-DSA-44 (NIST FIPS 204 / Stellar CAP-87)",
      domainContext: PQ_CONTEXT_LABEL,
      vaultId: vault.id,
      contractId: CONTRACT_ID,
      exportedAt: new Date().toISOString(),
      pqPublicKeyHex: vault.pqPublicKeyHex,
      pqSecretKeyHex: pqSecretHex,
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `quantum-vault-${vault.id}-guardian.json`;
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

  const airGapPayloadHex = useMemo(() => {
    if (!vault) return "";
    if (airGapAction === "freeze" && airGapFirstPending) {
      return bytesToHex(
        buildActionMessage("FREEZE:", vault.id, airGapFirstPending.id, vault.pqNonce)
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
    if (!vault || !airGapSigHex.trim() || !airGapPayloadHex) return null;
    const clean = airGapSigHex.trim().replace(/^0x/, "");
    if (clean.length !== 4840) return false;
    return verifyMlDsa44Local(clean, airGapPayloadHex, vault.pqPublicKeyHex);
  }, [vault, airGapSigHex, airGapPayloadHex]);

  function handleSimulateAirGapSign() {
    if (!pqSecretHex || !airGapPayloadHex) return;
    const msg = new Uint8Array(
      airGapPayloadHex.match(/.{1,2}/g)?.map((h) => parseInt(h, 16)) ?? []
    );
    const { signature, signMs } = signMlDsa44Timed(msg, pqSecretHex);
    setAirGapSigHex(bytesToHex(signature));
    setAirGapSignMs(signMs);
  }

  async function handleBroadcastAirGapSig() {
    if (!vault || !airGapSigHex.trim()) return;
    setErrorMsg(null);
    setBusyLabel(
      "Permissionlessly broadcasting pre-signed 2,420 B ML-DSA-44 signature to Stellar Protocol 30..."
    );
    try {
      const submitter = getGuardianSubmitterSigner();
      if (airGapAction === "freeze" && airGapFirstPending) {
        const res = await relayPreSignedPqFreezeWithdrawalOnChain(
          submitter,
          vault.id,
          airGapFirstPending.id,
          airGapSigHex
        );
        pushAudit({
          action: "air_gapped_freeze_cancel",
          capTag: "CAP-87",
          detail: `Permissionless relay verified 2,420 B offline ML-DSA-44 sig: cancelled Withdrawal #${airGapFirstPending.id} & froze vault`,
          txHash: res.hash,
          meta: "Air-gapped relay · 2,420 B sig",
          telemetry: {
            ...res.telemetry,
            mlDsaSignMs: airGapSignMs ?? undefined,
          },
        });
        await refreshChainState(vault.id, vault.owner);
      } else if (airGapAction === "rotate" && airGapRecoveryTarget.length === 56) {
        const res = await relayPreSignedPqRotateOnChain(
          submitter,
          vault.id,
          airGapRecoveryTarget,
          airGapSigHex
        );
        pushAudit({
          action: "air_gapped_rotate_owner",
          capTag: "CAP-87",
          detail: `Permissionless relay verified offline ML-DSA-44 sig: rotated owner → ${shortenAddress(airGapRecoveryTarget)}`,
          txHash: res.hash,
          meta: "Air-gapped relay · 2,420 B sig",
          telemetry: {
            ...res.telemetry,
            mlDsaSignMs: airGapSignMs ?? undefined,
          },
        });
        await refreshChainState(vault.id, airGapRecoveryTarget);
      } else {
        const res = await relayPreSignedPqPanicFreezeOnChain(
          submitter,
          vault.id,
          airGapSigHex
        );
        pushAudit({
          action: "air_gapped_panic_freeze",
          capTag: "CAP-87",
          detail: `Permissionless relay verified offline ML-DSA-44 sig: Vault #${vault.id} locked`,
          txHash: res.hash,
          meta: "Air-gapped relay · 2,420 B sig",
          telemetry: {
            ...res.telemetry,
            mlDsaSignMs: airGapSignMs ?? undefined,
          },
        });
        await refreshChainState(vault.id, vault.owner);
      }
      setAirGapSigHex("");
      setAirGapSignMs(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  const latestCap84Telemetry = useMemo(
    () => audits.find((a) => a.capTag === "CAP-84" && a.telemetry?.instructions)?.telemetry ?? null,
    [audits]
  );

  const latestCap87Telemetry = useMemo(
    () => audits.find((a) => a.capTag === "CAP-87" && a.telemetry?.instructions)?.telemetry ?? null,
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

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#09090B]/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-5 sm:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.12] bg-[#141418]">
              <Shield className="h-4 w-4 text-zinc-100" strokeWidth={1.5} />
            </div>
            <div className="flex items-baseline gap-2.5">
              <span className="font-mono text-sm font-semibold tracking-tight text-zinc-50">
                QuantumVault
              </span>
              <span className="hidden rounded border border-white/[0.08] bg-[#111114] px-2 py-0.5 font-mono text-[11px] text-zinc-400 sm:inline-block">
                Protocol 30 · Bell · v0.3
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5">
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
              className="hidden items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#111114] px-3 py-1.5 font-mono text-xs text-zinc-400 transition-colors hover:border-white/[0.18] hover:text-zinc-100 md:inline-flex"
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
                <span>Switch / Reset</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-5 py-10 sm:px-8 sm:py-14">
        {/* Collapsible Drop-In SDK & Air-Gapped CLI Drawer */}
        {showSdkPanel && (
          <section className="mb-8 overflow-hidden rounded-xl border border-white/[0.1] bg-[#111114]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#141418] px-5 py-3">
              <div className="flex items-center gap-2 font-mono text-xs text-zinc-200">
                <Code2 className="h-3.5 w-3.5 text-emerald-400" strokeWidth={1.5} />
                <span>@quantum-vault/sdk · Drop-In Treasury &amp; Air-Gapped CLI</span>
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
                  1. Encode CAP-84 W... &amp; Sign CAP-87 Recovery
                </p>
                <pre className="mt-2 overflow-x-auto rounded-lg border border-white/[0.06] bg-[#09090B] p-3.5 font-mono text-[11px] leading-relaxed text-zinc-300">
{`import { encodeMuxedContractAddress, buildFreezeMessage, signMlDsa44 } from "@quantum-vault/sdk";

// Deterministic CAP-84 deposit address for Envelope #1
const wAddr = encodeMuxedContractAddress(1n, "${CONTRACT_ID}");

// Offline NIST FIPS 204 ML-DSA-44 emergency freeze signature (2,420 B)
const msg = buildFreezeMessage(vaultId, withdrawalId, pqNonce);
const sig = signMlDsa44(msg, offlineGuardianSecretKey);`}
                </pre>
              </div>
              <div>
                <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                  2. Air-Gapped CLI (Zero Network Calls Required for Sign)
                </p>
                <pre className="mt-2 overflow-x-auto rounded-lg border border-white/[0.06] bg-[#09090B] p-3.5 font-mono text-[11px] leading-relaxed text-zinc-300">
{`# Generate offline ML-DSA-44 guardian keypair
node sdk/cli.mjs keygen --out guardian.json

# Sign canonical hex payload on air-gapped machine
node sdk/cli.mjs sign <payload_hex> --keyfile guardian.json

# Inspect live Testnet vault & benchmark Protocol 30 CPU/fees
node sdk/cli.mjs inspect ${vault?.id ?? 1}
node sdk/cli.mjs benchmark ${vault?.id ?? 1}`}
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
                <span>Live on Stellar Testnet · Protocol 30 (CAP-84 + CAP-87)</span>
              </div>

              <h1 className="mt-7 text-3xl font-semibold tracking-tight text-zinc-50 sm:text-5xl sm:leading-[1.08]">
                Post-quantum treasury vaults.
                <br />
                <span className="text-zinc-400">
                  Built to survive a compromised hot key.
                </span>
              </h1>

              <p className="mt-6 max-w-2xl text-base leading-relaxed text-zinc-400 sm:text-lg">
                Partition one Soroban treasury into isolated budget envelopes
                using CAP-84 <code className="font-mono text-zinc-200">W...</code>{" "}
                muxed contract addresses. Routine payments settle instantly;
                anomalous drains hit an on-chain timelock where a NIST FIPS 204{" "}
                <code className="font-mono text-zinc-200">ML-DSA-44</code>{" "}
                post-quantum guardian cancels theft, updates spend caps, and
                rotates ownership natively on-chain.
              </p>

              <div className="mt-8 flex flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-center">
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
              </div>

              <p className="mt-5 font-mono text-xs text-zinc-500">
                1-Click Sandbox automatically funds 3 real Testnet accounts via
                Friendbot, generates a live 1,312-byte ML-DSA-44 guardian key in
                your browser, and executes real on-chain transactions — zero
                extension required.
              </p>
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
                    BELL · 16 FNS
                  </span>
                </div>

                <div className="divide-y divide-white/[0.06] p-5">
                  <div className="pb-4">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs text-zinc-200">
                        01 / CAP-84 Muxed Envelopes
                      </span>
                      <span className="rounded bg-[#18181B] px-2 py-0.5 font-mono text-[11px] text-zinc-400">
                        W... strkey
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                      One contract issues deterministic{" "}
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
                        02 / PQ-Locked Caps + Timelock
                      </span>
                      <span className="shrink-0 rounded bg-[#18181B] px-2 py-0.5 font-mono text-[11px] text-zinc-400">
                        ML-DSA cap guard
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                      Spends above an envelope cap hit a countdown timelock. Only
                      the ML-DSA-44 guardian can modify caps via{" "}
                      <code className="font-mono text-zinc-300">
                        pq_update_limit
                      </code>
                      .
                    </p>
                  </div>

                  <div className="pt-4">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs text-zinc-200">
                        03 / CAP-87 Native ML-DSA-44 Guardian
                      </span>
                      <span className="rounded bg-[#18181B] px-2 py-0.5 font-mono text-[11px] text-zinc-400">
                        FIPS 204
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                      Emergency cancellation, proactive panic freeze, and
                      owner/guardian rotation verified natively by{" "}
                      <code className="font-mono text-zinc-300">
                        env.crypto().ml_dsa_44_verify
                      </code>
                      .
                    </p>
                  </div>
                </div>

                <div className="border-t border-white/[0.08] bg-[#0D0D10] px-5 py-3 font-mono text-[11px] text-zinc-500">
                  Contract v0.2: {CONTRACT_ID}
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
                  {mode === "sandbox"
                    ? "1-Click Live Testnet Sandbox"
                    : mode === "freighter"
                      ? "Freighter / Varial Testnet"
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
                      Vault Frozen by ML-DSA-44 Post-Quantum Guardian
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-red-200/80">
                      {isReadOnly
                        ? `Vault #${vault.id} is frozen on-chain by its ML-DSA-44 guardian (nonce #${vault.pqNonce}). Switch to the 1-Click Testnet Sandbox to test live ML-DSA-44 unfreeze and owner key rotation.`
                        : `All hot-key operations are blocked on-chain. Sign a recovery rotation with your ML-DSA-44 key (nonce #${vault.pqNonce}) to transfer ownership to your safe recovery wallet and resume operations.`}
                    </p>
                  </div>
                </div>

                {!isReadOnly && pqSecretHex && (
                  <button
                    type="button"
                    onClick={handlePqRotateAndUnfreeze}
                    disabled={Boolean(busyLabel)}
                    className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-zinc-100 px-4 py-2.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-white disabled:opacity-50"
                  >
                    <KeyRound className="h-4 w-4" strokeWidth={1.5} />
                    <span>Rotate Owner &amp; Unfreeze (ML-DSA-44)</span>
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

                            {/* Live CAP-84 W... StrKey Decoder */}
                            {decoded && (
                              <div className="mt-3 rounded-md border border-white/[0.08] bg-[#0B0B0E] p-3 font-mono text-[11px]">
                                <p className="text-[10px] uppercase tracking-wider text-zinc-500">
                                  CAP-84 Muxed Contract StrKey Breakdown
                                </p>
                                <div className="mt-1.5 space-y-1 text-zinc-300">
                                  <div className="overflow-x-auto whitespace-nowrap">
                                    <span className="text-zinc-500">W-Address: </span>
                                    {envItem.muxedWAddress}
                                  </div>
                                  <div className="overflow-x-auto whitespace-nowrap">
                                    <span className="text-zinc-500">Contract (C...): </span>
                                    {decoded.contractId}
                                  </div>
                                  <div>
                                    <span className="text-zinc-500">Muxed u64 ID: </span>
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

                            {/* Custom Spend + Post-Quantum Spend Limit Editor */}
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

                                {pqSecretHex && (
                                  <div className="space-y-2 border-t border-white/[0.06] pt-3 sm:border-l sm:border-t-0 sm:pl-3 sm:pt-0">
                                    <p className="font-mono text-[10px] uppercase tracking-wider text-emerald-400">
                                      Update Instant Cap (ML-DSA-44 Only)
                                    </p>
                                    <p className="text-[11px] text-zinc-500">
                                      Hot key cannot change caps — requires
                                      CAP-87 post-quantum signature.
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
                                        Sign ML-DSA Cap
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
                        Timelock Queue &amp; ML-DSA-44 Kill-Switch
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
                                      ? "Cancelled by ML-DSA-44"
                                      : w.status === "ApprovedByPq"
                                        ? "Approved by ML-DSA-44"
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
                                {pqSecretHex && (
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
                                        Emergency Freeze &amp; Cancel (ML-DSA-44)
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
                                      <span>Fast-Approve (ML-DSA-44)</span>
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

              {/* RIGHT COLUMN: PQ Guardian Proof Lab + On-Chain Audit Feed */}
              <div className="space-y-6 lg:col-span-5">
                {/* Post-Quantum Guardian + Live Forged-Signature Proof Lab */}
                <section className="rounded-xl border border-white/[0.08] bg-[#111114] p-5">
                  <div className="flex items-center justify-between border-b border-white/[0.06] pb-3.5">
                    <div className="flex items-center gap-2">
                      <KeyRound
                        className="h-4 w-4 text-zinc-400"
                        strokeWidth={1.5}
                      />
                      <h2 className="text-sm font-medium text-zinc-100">
                        ML-DSA-44 Post-Quantum Guardian
                      </h2>
                    </div>
                    <span className="rounded border border-white/[0.08] bg-[#18181B] px-2 py-0.5 font-mono text-[10px] text-zinc-300">
                      NIST FIPS 204
                    </span>
                  </div>

                  <dl className="mt-4 space-y-2.5 font-mono text-xs">
                    <div className="flex items-center justify-between">
                      <dt className="text-zinc-500">Algorithm</dt>
                      <dd className="text-zinc-200">
                        CAP-87 ml_dsa_44_verify
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-zinc-500">Public Key Size</dt>
                      <dd className="tabular-nums text-zinc-200">
                        {vault.pqPublicKeyBytes.toLocaleString("en-US")} bytes
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-zinc-500">Signature Size</dt>
                      <dd className="tabular-nums text-zinc-200">2,420 bytes</dd>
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

                  <div className="mt-4 rounded-lg border border-white/[0.06] bg-[#0D0D10] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                        On-Chain Public Key Fingerprint
                      </p>
                      {!isReadOnly && pqSecretHex && (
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
                    <p className="mt-1 break-all font-mono text-[11px] leading-relaxed text-zinc-400">
                      0x{vault.pqPublicKeyHex.slice(0, 44)}...
                      {vault.pqPublicKeyHex.slice(-24)}
                    </p>
                  </div>

                  {/* Live Protocol 30 Host-Function CPU & Fee Telemetry */}
                  {(latestCap84Telemetry || latestCap87Telemetry) && (
                    <div className="mt-3 rounded-lg border border-white/[0.06] bg-[#0D0D10] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                          <Cpu className="h-3 w-3 text-emerald-400" strokeWidth={1.5} />
                          <span>Live Protocol 30 Host Telemetry</span>
                        </span>
                        <span className="font-mono text-[10px] text-zinc-500">
                          RPC Simulation
                        </span>
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px]">
                        <div className="rounded border border-white/[0.06] bg-[#111114] px-2.5 py-2">
                          <p className="text-[10px] text-zinc-500">CAP-84 Muxed</p>
                          <p className="mt-0.5 tabular-nums text-zinc-200">
                            {latestCap84Telemetry
                              ? formatCpuInsns(latestCap84Telemetry.instructions)
                              : "Pending"}
                          </p>
                          <p className="text-[10px] tabular-nums text-zinc-500">
                            {latestCap84Telemetry
                              ? formatFeeXlm(latestCap84Telemetry.minResourceFeeStroops)
                              : "—"}
                          </p>
                        </div>
                        <div className="rounded border border-emerald-500/20 bg-emerald-950/15 px-2.5 py-2">
                          <p className="text-[10px] text-emerald-400/90">
                            CAP-87 ML-DSA-44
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

                  {/* Interactive Cryptographic Proof Lab */}
                  {!isReadOnly && pqSecretHex && (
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
                        <Radio className="h-3.5 w-3.5 shrink-0 text-emerald-400" strokeWidth={1.5} />
                        <span>
                          {showAirGap
                            ? "Hide Air-Gapped Cold Signer"
                            : "Air-Gapped Cold Signer / Relayer"}
                        </span>
                      </button>

                      {/* Air-Gapped Cold Signer & Permissionless Relayer */}
                      {showAirGap && (
                        <div className="space-y-3 rounded-lg border border-white/[0.1] bg-[#0B0B0E] p-3.5 font-mono text-[11px]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[10px] uppercase tracking-wider text-emerald-400">
                              Air-Gapped ML-DSA-44 Relay
                            </span>
                            <span className="text-[10px] text-zinc-500">
                              Nonce #{vault.pqNonce}
                            </span>
                          </div>
                          <p className="font-sans text-[11px] leading-relaxed text-zinc-400">
                            Sign canonical payloads completely offline with{" "}
                            <code className="font-mono text-zinc-300">sdk/cli.mjs sign</code>.
                            Any relayer can broadcast the 2,420 B signature on-chain — the guardian key never touches the hot machine.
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
                                    `node sdk/cli.mjs sign ${airGapPayloadHex} --keyfile quantum-vault-${vault.id}-guardian.json`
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
                                2,420 B ML-DSA-44 Signature Hex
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
                              placeholder="Paste 4,840-char hex signature from air-gapped CLI or click Sign Offline..."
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
                                  ? `LOCAL FIPS 204 VERIFY PASS · 2,420 B${airGapSignMs ? ` (${airGapSignMs}ms)` : ""}`
                                  : "Invalid signature length or failed local ML-DSA-44 verification"}
                              </p>
                            )}
                          </div>

                          <button
                            type="button"
                            disabled={
                              Boolean(busyLabel) || !airGapSigValidLocal
                            }
                            onClick={handleBroadcastAirGapSig}
                            className="w-full rounded-md bg-zinc-100 px-3 py-2 text-xs font-medium text-zinc-950 transition-colors hover:bg-white disabled:opacity-40"
                          >
                            Broadcast Pre-Signed Sig On-Chain
                          </button>
                        </div>
                      )}

                      {forgedProof && (
                        <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3 font-mono text-[11px]">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-emerald-300">
                            <span className="font-semibold">
                              {forgedProof.rejected
                                ? "VERIFIED: 1-bit forgery rejected"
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

                {/* Live On-Chain Audit Feed + JSON Export */}
                <section className="rounded-xl border border-white/[0.08] bg-[#111114] p-5">
                  <div className="flex items-center justify-between border-b border-white/[0.06] pb-3.5">
                    <div className="flex items-center gap-2">
                      <Terminal
                        className="h-4 w-4 text-zinc-400"
                        strokeWidth={1.5}
                      />
                      <h2 className="text-sm font-medium text-zinc-100">
                        On-Chain Verification Feed
                      </h2>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                        {audits.length} txs
                      </span>
                      <button
                        type="button"
                        onClick={handleExportAuditJson}
                        title="Export verifiable compliance audit report (JSON)"
                        className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#18181B] px-2 py-1 font-mono text-[10px] text-zinc-300 hover:border-white/[0.22] hover:text-white"
                      >
                        <Download className="h-3 w-3" strokeWidth={1.5} />
                        <span>Export JSON</span>
                      </button>
                    </div>
                  </div>

                  <div className="mt-4 max-h-[460px] space-y-2.5 overflow-y-auto pr-1">
                    {audits.length === 0 ? (
                      <p className="py-6 text-center text-xs text-zinc-500">
                        Transactions executed on Stellar Testnet will appear
                        here with live explorer links.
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
                                ? ` · ${a.telemetry.mlDsaSignMs}ms FIPS-204 sign`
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
                </section>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
