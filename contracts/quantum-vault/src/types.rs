use soroban_sdk::{contracterror, contractevent, contracttype, Address, BytesN, String};

/// FIPS 204 domain separation context for ML-DSA-44 post-quantum signatures (CAP-87).
pub const PQ_CONTEXT: &[u8] = b"quantum-vault:v1:testnet";

/// Minimum timelock duration in seconds (10s allows fast interactive demos; production vaults can set 3600–86400s).
pub const MIN_TIMELOCK_SECS: u64 = 10;
/// Maximum timelock duration in seconds (7 days).
pub const MAX_TIMELOCK_SECS: u64 = 604_800;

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
    /// Post-quantum guardian ML-DSA-44 public key (NIST FIPS 204, 1312 bytes).
    pub pq_public_key: BytesN<1312>,
    pub timelock_secs: u64,
    pub frozen: bool,
    /// Monotonically increasing nonce preventing replay of ML-DSA-44 signatures.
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
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PqOwnerRotated {
    #[topic]
    pub vault_id: u64,
    pub old_owner: Address,
    pub new_owner: Address,
    pub pq_nonce: u64,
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
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PqPanicFrozen {
    #[topic]
    pub vault_id: u64,
    pub pq_nonce: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PqGuardianRotated {
    #[topic]
    pub vault_id: u64,
    pub pq_nonce: u64,
}
