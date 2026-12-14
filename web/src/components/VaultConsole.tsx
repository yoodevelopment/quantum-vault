"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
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
  connectFreighterWallet,
  createEnvelopeOnChain,
  createVaultOnChain,
  depositMuxedOnChain,
  executeWithdrawalOnChain,
  fetchFullVaultState,
  formatXlm,
  generateMlDsa44Keypair,
  launchOneClickSandbox,
  pqApproveWithdrawalOnChain,
  pqFreezeAndCancelOnChain,
  pqUnfreezeAndRotateOnChain,
  shortenAddress,
  spendOnChain,
  stellarExpertTxUrl,
  stellarLabContractUrl,
} from "@/lib/quantumVault";

const STORAGE_KEY = "quantum-vault:sandbox:v1";

interface PersistedSession {
  mode: SignerMode;
  sandboxKeys: SandboxKeys | null;
  freighterAddress: string | null;
  freighterPqSecret: string | null;
  vaultId: number;
  audits: AuditEntry[];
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

  // New envelope form state
  const [showNewEnv, setShowNewEnv] = useState(false);
  const [newEnvLabel, setNewEnvLabel] = useState("Contractors");
  const [newEnvLimit, setNewEnvLimit] = useState("40");

  // Tick every second for live timelock countdowns (initialized client-side for Next.js 16 prerendering)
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

  // Restore saved sandbox session from localStorage after confirming on-chain state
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
      // ignore quota errors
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
        const updated = [full, ...prev].slice(0, 30);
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

  // Determine the active owner signer (sandbox hot OR rotated recovery key, OR Freighter)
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
    throw new Error("Read-only mode: launch Sandbox or connect Freighter to sign transactions.");
  }

  // Relayer/guardian transaction submitter (uses recovery account in sandbox to prove compromised hot key is NOT needed!)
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
    throw new Error("No guardian signer available.");
  }

  const pqSecretHex =
    mode === "sandbox"
      ? sandboxKeys?.pqSecretKeyHex ?? null
      : mode === "freighter"
        ? freighterPqSecret
        : null;

  async function handleLaunchSandbox() {
    setErrorMsg(null);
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
    setBusyLabel("Connecting Freighter / Varial wallet (Testnet)...");
    try {
      const { address } = await connectFreighterWallet();
      setBusyLabel(
        "Generating ML-DSA-44 post-quantum guardian key & creating Vault via Freighter..."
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

  async function handleInspectVerifiedVault() {
    setErrorMsg(null);
    setBusyLabel("Loading verified Protocol 30 Vault #1 from Stellar Testnet...");
    try {
      setMode("readonly");
      setSandboxKeys(null);
      setFreighterAddress(null);
      setFreighterPqSecret(null);
      setAudits([
        {
          id: "verified-rotate",
          action: "pq_unfreeze_and_rotate",
          capTag: "CAP-87",
          detail: "Post-quantum ML-DSA-44 owner rotation (nonce=1) & unfreeze",
          txHash:
            "4f291aa3492bcf63299a74a050cfb3b5a0eba82c10a781045184a26f70d24fd1",
          timestamp: Date.now() - 60_000,
          meta: "2,420 B ML-DSA-44 sig",
        },
        {
          id: "verified-freeze",
          action: "pq_freeze_and_cancel",
          capTag: "CAP-87",
          detail:
            "ML-DSA-44 verified on-chain: 150 XLM theft cancelled, refunded & vault frozen",
          txHash:
            "733f943c2c17a3fcc63e831115b496971a7cdc182c9f0650e3679485cd698a53",
          timestamp: Date.now() - 120_000,
          meta: "2,420 B ML-DSA-44 sig",
        },
        {
          id: "verified-attack",
          action: "spend (intercepted)",
          capTag: "TIMELOCK",
          detail: "150 XLM transfer exceeded 50 XLM cap → intercepted into timelock",
          txHash:
            "a56e450f43f913e7cac069ce6c0eb78f519523420964c60ce9373371b11340bc",
          timestamp: Date.now() - 180_000,
        },
        {
          id: "verified-deposit",
          action: "deposit_muxed",
          capTag: "CAP-84",
          detail: "200 XLM routed to Envelope #1 via W... Muxed Contract Address",
          txHash:
            "5697abb92c9551a6097a6c7ca8d0d28462979a336a01bd808e2adba27a6f35d9",
          timestamp: Date.now() - 240_000,
        },
      ]);
      await refreshChainState(1);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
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
    isAttackSim: boolean
  ) {
    if (!vault) return;
    setErrorMsg(null);
    setBusyLabel(
      isAttackSim
        ? `Simulating compromised hot-key drain (${amountXlm} XLM > cap)...`
        : `Sending instant transfer (${amountXlm} XLM <= cap)...`
    );
    try {
      const signer = getActiveOwnerSigner();
      const destination =
        sandboxKeys?.vendorPublic || Keypair.random().publicKey();
      const res = await spendOnChain(signer, envItem.id, destination, amountXlm);
      if (res.outcome === "Queued") {
        pushAudit({
          action: isAttackSim ? "ATTACK INTERCEPTED" : "spend (timelocked)",
          capTag: "TIMELOCK",
          detail: `${amountXlm} XLM from '${envItem.label}' exceeded cap → queued as Withdrawal #${res.value}`,
          txHash: res.hash,
          meta: `${vault.timelockSecs}s timelock`,
        });
      } else {
        pushAudit({
          action: "spend (instant)",
          capTag: "PROTOCOL 30",
          detail: `Settled ${amountXlm} XLM immediately from '${envItem.label}' to ${shortenAddress(destination)}`,
          txHash: res.hash,
        });
      }
      await refreshChainState(vault.id, vault.owner);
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
        meta: `${res.signatureBytes.toLocaleString()} B ML-DSA-44 sig`,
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
        meta: `${res.signatureBytes.toLocaleString()} B ML-DSA-44 sig`,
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
        meta: `${res.signatureBytes.toLocaleString()} B ML-DSA-44 sig`,
      });
      await refreshChainState(vault.id, newOwner);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  }

  const totalBalanceStroops = useMemo(
    () => envelopes.reduce((acc, e) => acc + e.balanceStroops, BigInt(0)),
    [envelopes]
  );

  const pendingWithdrawals = useMemo(
    () => withdrawals.filter((w) => w.status === "Pending"),
    [withdrawals]
  );

  // Walkthrough completion flags
  const stepDoneDeposit = envelopes.some((e) => e.balanceStroops > BigInt(0) || e.totalSpentStroops > BigInt(0));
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
                Stellar Protocol 30 · Bell
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3">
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
                Split one Soroban treasury into isolated budget envelopes using
                CAP-84 <code className="font-mono text-zinc-200">W...</code>{" "}
                muxed contract addresses. Routine payments settle instantly;
                anomalous drains hit a timelock where a NIST FIPS 204{" "}
                <code className="font-mono text-zinc-200">ML-DSA-44</code>{" "}
                post-quantum key cancels the theft and rotates ownership
                natively on-chain.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleLaunchSandbox}
                  disabled={Boolean(busyLabel)}
                  className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-5 py-3 text-sm font-medium text-zinc-950 transition-colors hover:bg-white disabled:opacity-50"
                >
                  <Zap className="h-4 w-4" strokeWidth={1.5} />
                  <span>Launch 1-Click Testnet Sandbox</span>
                </button>

                <button
                  type="button"
                  onClick={handleConnectFreighter}
                  disabled={Boolean(busyLabel)}
                  className="inline-flex items-center gap-2 rounded-lg border border-white/[0.12] bg-[#111114] px-4 py-3 text-sm text-zinc-200 transition-colors hover:border-white/[0.22] hover:bg-[#16161B] disabled:opacity-50"
                >
                  <Wallet className="h-4 w-4 text-zinc-400" strokeWidth={1.5} />
                  <span>Connect Freighter / Varial</span>
                </button>

                <button
                  type="button"
                  onClick={handleInspectVerifiedVault}
                  disabled={Boolean(busyLabel)}
                  className="inline-flex items-center gap-2 rounded-lg border border-white/[0.08] px-4 py-3 text-sm text-zinc-400 transition-colors hover:border-white/[0.18] hover:text-zinc-100 disabled:opacity-50"
                >
                  <Eye className="h-4 w-4" strokeWidth={1.5} />
                  <span>Inspect Live Vault #1</span>
                </button>
              </div>

              <p className="mt-5 font-mono text-xs text-zinc-500">
                1-Click Sandbox automatically funds real Testnet keys via
                Friendbot, generates a live 1,312-byte ML-DSA-44 guardian key in
                your browser, and runs real on-chain transactions — zero browser
                extension needed.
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
                    BELL · LIVE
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
                      One contract issues unlimited deterministic{" "}
                      <code className="font-mono text-zinc-300">W...</code>{" "}
                      deposit addresses routed natively via{" "}
                      <code className="font-mono text-zinc-300">
                        MuxedAddress::id()
                      </code>
                      .
                    </p>
                  </div>

                  <div className="py-4">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs text-zinc-200">
                        02 / Instant Cap + Timelock Queue
                      </span>
                      <span className="rounded bg-[#18181B] px-2 py-0.5 font-mono text-[11px] text-zinc-400">
                        Enforced on-chain
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                      Spends within an envelope cap settle immediately. Any
                      drain above the cap is intercepted into a countdown queue.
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
                      Permissionless emergency freeze, withdrawal cancellation,
                      and hot-key rotation verified natively by{" "}
                      <code className="font-mono text-zinc-300">
                        env.crypto().ml_dsa_44_verify
                      </code>
                      .
                    </p>
                  </div>
                </div>

                <div className="border-t border-white/[0.08] bg-[#0D0D10] px-5 py-3 font-mono text-[11px] text-zinc-500">
                  Contract: {CONTRACT_ID}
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
                      : "Read-Only Inspector (Vault #1)"}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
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
                    <span className="truncate">{s.label}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Vault Telemetry Row */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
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
                      All hot-key operations are permanently blocked on-chain.
                      Sign a recovery rotation with your ML-DSA-44 key (nonce #
                      {vault.pqNonce}) to move ownership to your safe recovery
                      wallet and resume operations.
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
                                <div className="mt-1.5 flex items-center gap-2">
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
                                </div>
                              </div>

                              <div className="text-right">
                                <p className="font-mono text-lg font-semibold tabular-nums text-zinc-50">
                                  {formatXlm(envItem.balanceStroops)} XLM
                                </p>
                                <p className="font-mono text-[11px] tabular-nums text-zinc-500">
                                  Instant cap:{" "}
                                  {formatXlm(envItem.spendLimitStroops)} XLM ·
                                  Spent: {formatXlm(envItem.totalSpentStroops)}
                                </p>
                              </div>
                            </div>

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
                                  <span>Instant Spend ({instantAmt} XLM)</span>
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
                                    Simulate Hack ({attackAmt > capXlm ? attackAmt : Math.ceil(capXlm * 2)} XLM)
                                  </span>
                                </button>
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
                        const remaining = Math.max(0, w.unlockAt - nowSecs);
                        const isPending = w.status === "Pending";
                        const canExec = isPending && remaining === 0 && !vault.frozen;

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
                                {isPending && (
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

              {/* RIGHT COLUMN: On-Chain Audit Feed + PQ Key Inspector */}
              <div className="space-y-6 lg:col-span-5">
                {/* Post-Quantum Key Inspector */}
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
                        {vault.pqPublicKeyBytes.toLocaleString()} bytes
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
                    <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                      On-Chain Public Key Fingerprint
                    </p>
                    <p className="mt-1 break-all font-mono text-[11px] leading-relaxed text-zinc-400">
                      0x{vault.pqPublicKeyHex.slice(0, 44)}...
                      {vault.pqPublicKeyHex.slice(-24)}
                    </p>
                  </div>
                </section>

                {/* Live On-Chain Audit Feed */}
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
                    <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                      {audits.length} txs
                    </span>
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
