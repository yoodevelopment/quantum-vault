use soroban_sdk::{contracterror, contractevent, contracttype, Address, Bytes, String, Vec};

/// FIPS 204 domain separation context for ML-DSA post-quantum signatures (CAP-87).
pub const PQ_CONTEXT: &[u8] = b"quantum-vault:v1:testnet";

/// Minimum timelock duration in seconds (10s allows fast interactive demos; production vaults can set 3600–86400s).
pub const MIN_TIMELOCK_SECS: u64 = 10;
/// Maximum timelock duration in seconds (7 days).
pub const MAX_TIMELOCK_SECS: u64 = 604_800;
/// Maximum number of post-quantum guardians in an M-of-N quorum.
pub const MAX_GUARDIANS: u32 = 5;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    VaultNotFound = 1,
    EnvelopeNotFound = 2,
    WithdrawalNotFound = 3,
    VaultFrozen = 4,
    InvalidAmount = 5,
    InvalidDestination = 6,
    MissingMuxedId = 7,
    InsufficientEnvelopeBalance = 8,
    TimelockNotExpired = 9,
    WithdrawalAlreadyFinalized = 10,
    InvalidLabel = 11,
    InvalidTimelock = 12,
    WithdrawalVaultMismatch = 13,
    InvalidOwnerStrkey = 14,
    InvalidGuardianSet = 15,
    InvalidPqKeyLength = 16,
    InvalidPqSigLength = 17,
    InsufficientQuorum = 18,
    DuplicateGuardianProof = 19,
    InvalidGuardianIndex = 20,
}

/// NIST FIPS 204 ML-DSA security parameter sets supported natively by Stellar Protocol 30 (CAP-87).
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum PqAlgorithm {
    /// NIST Security Category 2 (1,312 B public key, 2,420 B signature).
    MlDsa44 = 44,
    /// NIST Security Category 3 / CNSA 2.0 enterprise standard (1,952 B public key, 3,309 B signature).
    MlDsa65 = 65,
    /// NIST Security Category 5 / maximum post-quantum security (2,592 B public key, 4,627 B signature).
    MlDsa87 = 87,
}

impl PqAlgorithm {
    pub fn expected_pk_len(self) -> u32 {
        match self {
            PqAlgorithm::MlDsa44 => 1312,
            PqAlgorithm::MlDsa65 => 1952,
            PqAlgorithm::MlDsa87 => 2592,
        }
    }

    pub fn expected_sig_len(self) -> u32 {
        match self {
            PqAlgorithm::MlDsa44 => 2420,
            PqAlgorithm::MlDsa65 => 3309,
            PqAlgorithm::MlDsa87 => 4627,
        }
    }

    pub fn code(self) -> u32 {
        match self {
            PqAlgorithm::MlDsa44 => 44,
            PqAlgorithm::MlDsa65 => 65,
            PqAlgorithm::MlDsa87 => 87,
        }
    }
}

/// One guardian's post-quantum signature proof inside an M-of-N CAP-87 quorum authorization.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardianProof {
    pub guardian_index: u32,
    pub signature: Bytes,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    NextVaultId,
    NextEnvelopeId,
    NextWithdrawalId,
    Vault(u64),
    VaultEnvelopes(u64),
    Envelope(u64),
    Withdrawal(u64),
    VaultWithdrawals(u64),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultConfig {
    pub id: u64,
    pub owner: Address,
    pub token: Address,
    /// Active NIST FIPS 204 ML-DSA security tier (44, 65, or 87).
    pub pq_algorithm: PqAlgorithm,
    /// Registered post-quantum guardian public keys (1..=5 guardians).
    pub pq_guardians: Vec<Bytes>,
    /// Required M-of-N distinct ML-DSA guardian signatures for emergency & policy actions.
    pub pq_threshold: u32,
    pub timelock_secs: u64,
    pub frozen: bool,
    /// Monotonically increasing nonce preventing replay of ML-DSA signatures.
    pub pq_nonce: u64,
    pub created_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Envelope {
    /// Global envelope ID, also used as the `u64` muxed ID in CAP-84 `W...` muxed contract addresses.
    pub id: u64,
    pub vault_id: u64,
    pub label: String,
    /// Instant-spend ceiling; any spend above this limit is intercepted by the timelock.
    pub spend_limit: i128,
    pub balance: i128,
    pub total_spent: i128,
    pub created_at: u64,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum WithdrawalStatus {
    Pending = 0,
    Executed = 1,
    CancelledByPq = 2,
    ApprovedByPq = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingWithdrawal {
    pub id: u64,
    pub vault_id: u64,
    pub envelope_id: u64,
    pub to: Address,
    pub amount: i128,
    pub created_at: u64,
    pub unlock_at: u64,
    pub status: WithdrawalStatus,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SpendResult {
    /// Completed immediately because amount <= envelope.spend_limit.
    Instant(i128),
    /// Intercepted because amount > envelope.spend_limit; returns the queued withdrawal ID.
    Queued(u64),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultCreated {
    #[topic]
    pub vault_id: u64,
    pub owner: Address,
    pub token: Address,
    pub pq_algorithm: PqAlgorithm,
    pub pq_threshold: u32,
    pub guardian_count: u32,
    pub timelock_secs: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EnvelopeCreated {
    #[topic]
    pub vault_id: u64,
    #[topic]
    pub envelope_id: u64,
    pub label: String,
    pub spend_limit: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MuxedDeposited {
    #[topic]
    pub vault_id: u64,
    #[topic]
    pub envelope_id: u64,
    pub from: Address,
    pub amount: i128,
    pub new_balance: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InstantSpent {
    #[topic]
    pub vault_id: u64,
    #[topic]
    pub envelope_id: u64,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawalQueued {
    #[topic]
    pub vault_id: u64,
    #[topic]
    pub withdrawal_id: u64,
    pub envelope_id: u64,
    pub to: Address,
    pub amount: i128,
    pub unlock_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawalExecuted {
    #[topic]
    pub vault_id: u64,
    #[topic]
    pub withdrawal_id: u64,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PqFreezeCancelled {
    #[topic]
    pub vault_id: u64,
    #[topic]
    pub withdrawal_id: u64,
    pub envelope_id: u64,
    pub refunded_amount: i128,
    pub pq_nonce: u64,
    pub quorum_verified: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PqWithdrawalApproved {
    #[topic]
    pub vault_id: u64,
    #[topic]
    pub withdrawal_id: u64,
    pub to: Address,
    pub amount: i128,
    pub pq_nonce: u64,
    pub quorum_verified: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PqOwnerRotated {
    #[topic]
    pub vault_id: u64,
    pub old_owner: Address,
    pub new_owner: Address,
    pub pq_nonce: u64,
    pub quorum_verified: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PqLimitUpdated {
    #[topic]
    pub vault_id: u64,
    #[topic]
    pub envelope_id: u64,
    pub old_limit: i128,
    pub new_limit: i128,
    pub pq_nonce: u64,
    pub quorum_verified: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PqPanicFrozen {
    #[topic]
    pub vault_id: u64,
    pub pq_nonce: u64,
    pub quorum_verified: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PqGuardiansRotated {
    #[topic]
    pub vault_id: u64,
    pub new_algorithm: PqAlgorithm,
    pub new_threshold: u32,
    pub new_guardian_count: u32,
    pub pq_nonce: u64,
}
