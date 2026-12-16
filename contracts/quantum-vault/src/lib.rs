#![no_std]

mod types;

use soroban_sdk::{
    contract, contractimpl, token, Address, Bytes, BytesN, Env, MuxedAddress, String, Vec,
};

pub use types::{
    DataKey, Envelope, EnvelopeCreated, GuardianProof, InstantSpent, MuxedDeposited,
    PendingWithdrawal, PqAlgorithm, PqFreezeCancelled, PqGuardiansRotated, PqLimitUpdated,
    PqOwnerRotated, PqPanicFrozen, PqWithdrawalApproved, SpendResult, VaultConfig, VaultCreated,
    VaultError, WithdrawalExecuted, WithdrawalQueued, WithdrawalStatus, MAX_GUARDIANS,
    MAX_TIMELOCK_SECS, MIN_TIMELOCK_SECS, PQ_CONTEXT,
};

const LEDGER_TTL_THRESHOLD: u32 = 17_280; // ~1 day
const LEDGER_TTL_BUMP: u32 = 518_400; // ~30 days

#[contract]
pub struct QuantumVaultContract;

impl QuantumVaultContract {
    fn bump_instance(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(LEDGER_TTL_THRESHOLD, LEDGER_TTL_BUMP);
    }

    fn bump_persistent(env: &Env, key: &DataKey) {
        env.storage()
            .persistent()
            .extend_ttl(key, LEDGER_TTL_THRESHOLD, LEDGER_TTL_BUMP);
    }

    fn next_id(env: &Env, key: DataKey) -> u64 {
        let current: u64 = env.storage().instance().get(&key).unwrap_or(0);
        let next = current + 1;
        env.storage().instance().set(&key, &next);
        Self::bump_instance(env);
        next
    }

    fn load_vault(env: &Env, vault_id: u64) -> Result<VaultConfig, VaultError> {
        let key = DataKey::Vault(vault_id);
        let vault = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(VaultError::VaultNotFound)?;
        Self::bump_persistent(env, &key);
        Ok(vault)
    }

    fn save_vault(env: &Env, vault: &VaultConfig) {
        let key = DataKey::Vault(vault.id);
        env.storage().persistent().set(&key, vault);
        Self::bump_persistent(env, &key);
    }

    fn load_envelope(env: &Env, envelope_id: u64) -> Result<Envelope, VaultError> {
        let key = DataKey::Envelope(envelope_id);
        let envelope = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(VaultError::EnvelopeNotFound)?;
        Self::bump_persistent(env, &key);
        Ok(envelope)
    }

    fn save_envelope(env: &Env, envelope: &Envelope) {
        let key = DataKey::Envelope(envelope.id);
        env.storage().persistent().set(&key, envelope);
        Self::bump_persistent(env, &key);
    }

    fn load_withdrawal(env: &Env, withdrawal_id: u64) -> Result<PendingWithdrawal, VaultError> {
        let key = DataKey::Withdrawal(withdrawal_id);
        let withdrawal = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(VaultError::WithdrawalNotFound)?;
        Self::bump_persistent(env, &key);
        Ok(withdrawal)
    }

    fn save_withdrawal(env: &Env, withdrawal: &PendingWithdrawal) {
        let key = DataKey::Withdrawal(withdrawal.id);
        env.storage().persistent().set(&key, withdrawal);
        Self::bump_persistent(env, &key);
    }

    fn validate_guardian_set(
        alg: PqAlgorithm,
        guardians: &Vec<Bytes>,
        threshold: u32,
    ) -> Result<(), VaultError> {
        let count = guardians.len();
        if count == 0 || count > MAX_GUARDIANS || threshold == 0 || threshold > count {
            return Err(VaultError::InvalidGuardianSet);
        }
        let expected_len = alg.expected_pk_len();
        for i in 0..count {
            let pk = guardians.get(i).ok_or(VaultError::InvalidGuardianSet)?;
            if pk.len() != expected_len {
                return Err(VaultError::InvalidPqKeyLength);
            }
            for j in (i + 1)..count {
                let other = guardians.get(j).ok_or(VaultError::InvalidGuardianSet)?;
                if pk == other {
                    return Err(VaultError::InvalidGuardianSet);
                }
            }
        }
        Ok(())
    }

    /// Builds deterministic canonical bytes: `prefix || vault_id (BE) || target_id (BE) || nonce (BE)`.
    fn build_action_message(
        env: &Env,
        prefix: &[u8],
        vault_id: u64,
        target_id: u64,
        nonce: u64,
    ) -> Bytes {
        let mut msg = Bytes::from_slice(env, prefix);
        msg.append(&Bytes::from_slice(env, &vault_id.to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &target_id.to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &nonce.to_be_bytes()));
        msg
    }

    /// Builds deterministic canonical bytes: `b"ROTATE:" || vault_id (BE) || nonce (BE) || new_owner_strkey (56 ASCII bytes)`.
    fn build_rotate_message(
        env: &Env,
        vault_id: u64,
        nonce: u64,
        new_owner: &Address,
    ) -> Result<Bytes, VaultError> {
        let owner_str = new_owner.to_string();
        if owner_str.len() != 56 {
            return Err(VaultError::InvalidOwnerStrkey);
        }
        let mut strkey_buf = [0u8; 56];
        owner_str.copy_into_slice(&mut strkey_buf);

        let mut msg = Bytes::from_slice(env, b"ROTATE:");
        msg.append(&Bytes::from_slice(env, &vault_id.to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &nonce.to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &strkey_buf));
        Ok(msg)
    }

    /// Builds deterministic canonical bytes: `b"LIMIT:" || vault_id (BE) || envelope_id (BE) || new_limit (i128 BE) || nonce (BE)`.
    fn build_limit_message(
        env: &Env,
        vault_id: u64,
        envelope_id: u64,
        new_limit: i128,
        nonce: u64,
    ) -> Bytes {
        let mut msg = Bytes::from_slice(env, b"LIMIT:");
        msg.append(&Bytes::from_slice(env, &vault_id.to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &envelope_id.to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &new_limit.to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &nonce.to_be_bytes()));
        msg
    }

    /// Builds deterministic canonical bytes: `b"PANIC:" || vault_id (BE) || nonce (BE)`.
    fn build_panic_message(env: &Env, vault_id: u64, nonce: u64) -> Bytes {
        let mut msg = Bytes::from_slice(env, b"PANIC:");
        msg.append(&Bytes::from_slice(env, &vault_id.to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &nonce.to_be_bytes()));
        msg
    }

    /// Builds deterministic canonical bytes:
    /// `b"GUARDIANS:" || vault_id (BE) || nonce (BE) || new_alg (u32 BE) || new_threshold (u32 BE) || sha256(concat(new_guardians))`.
    fn build_guardians_rotate_message(
        env: &Env,
        vault_id: u64,
        nonce: u64,
        new_alg: PqAlgorithm,
        new_threshold: u32,
        new_guardians: &Vec<Bytes>,
    ) -> Bytes {
        let mut concat_keys = Bytes::new(env);
        for pk in new_guardians.iter() {
            concat_keys.append(&pk);
        }
        let keys_hash = env.crypto().sha256(&concat_keys);

        let mut msg = Bytes::from_slice(env, b"GUARDIANS:");
        msg.append(&Bytes::from_slice(env, &vault_id.to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &nonce.to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &new_alg.code().to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &new_threshold.to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &keys_hash.to_array()));
        msg
    }

    /// Verifies a single NIST FIPS 204 ML-DSA signature natively via Stellar Protocol 30 (CAP-87).
    /// Dispatches to `ml_dsa_44_verify`, `ml_dsa_65_verify`, or `ml_dsa_87_verify` according to `alg`.
    /// Panics immediately in the Stellar host if cryptographic verification fails.
    fn verify_single_pq(
        env: &Env,
        alg: PqAlgorithm,
        public_key: &Bytes,
        message: &Bytes,
        signature: &Bytes,
    ) -> Result<(), VaultError> {
        let context = Bytes::from_slice(env, PQ_CONTEXT);
        match alg {
            PqAlgorithm::MlDsa44 => {
                let pk_n: BytesN<1312> = public_key
                    .clone()
                    .try_into()
                    .map_err(|_| VaultError::InvalidPqKeyLength)?;
                let sig_n: BytesN<2420> = signature
                    .clone()
                    .try_into()
                    .map_err(|_| VaultError::InvalidPqSigLength)?;
                env.crypto()
                    .ml_dsa_44_verify(&pk_n, message, &sig_n, &context);
            }
            PqAlgorithm::MlDsa65 => {
                let pk_n: BytesN<1952> = public_key
                    .clone()
                    .try_into()
                    .map_err(|_| VaultError::InvalidPqKeyLength)?;
                let sig_n: BytesN<3309> = signature
                    .clone()
                    .try_into()
                    .map_err(|_| VaultError::InvalidPqSigLength)?;
                env.crypto()
                    .ml_dsa_65_verify(&pk_n, message, &sig_n, &context);
            }
            PqAlgorithm::MlDsa87 => {
                let pk_n: BytesN<2592> = public_key
                    .clone()
                    .try_into()
                    .map_err(|_| VaultError::InvalidPqKeyLength)?;
                let sig_n: BytesN<4627> = signature
                    .clone()
                    .try_into()
                    .map_err(|_| VaultError::InvalidPqSigLength)?;
                env.crypto()
                    .ml_dsa_87_verify(&pk_n, message, &sig_n, &context);
            }
        }
        Ok(())
    }

    /// Verifies an M-of-N quorum of distinct NIST FIPS 204 ML-DSA guardian signatures.
    fn verify_pq_quorum(
        env: &Env,
        vault: &VaultConfig,
        message: &Bytes,
        proofs: &Vec<GuardianProof>,
    ) -> Result<u32, VaultError> {
        let proof_count = proofs.len();
        let guardian_count = vault.pq_guardians.len();
        if proof_count < vault.pq_threshold {
            return Err(VaultError::InsufficientQuorum);
        }
        if proof_count > guardian_count {
            return Err(VaultError::InvalidGuardianIndex);
        }

        let mut seen_mask: u32 = 0;
        for proof in proofs.iter() {
            if proof.guardian_index >= guardian_count {
                return Err(VaultError::InvalidGuardianIndex);
            }
            let bit = 1u32 << proof.guardian_index;
            if (seen_mask & bit) != 0 {
                return Err(VaultError::DuplicateGuardianProof);
            }
            seen_mask |= bit;

            let pk = vault
                .pq_guardians
                .get(proof.guardian_index)
                .ok_or(VaultError::InvalidGuardianIndex)?;
            Self::verify_single_pq(env, vault.pq_algorithm, &pk, message, &proof.signature)?;
        }

        Ok(proof_count)
    }
}

#[contractimpl]
impl QuantumVaultContract {
    /// Creates a new multi-envelope treasury vault protected by an M-of-N post-quantum ML-DSA guardian quorum
    /// supporting all three NIST FIPS 204 tiers on Stellar Protocol 30 (ML-DSA-44, ML-DSA-65, ML-DSA-87).
    pub fn create_vault(
        env: Env,
        owner: Address,
        token: Address,
        pq_algorithm: PqAlgorithm,
        pq_guardians: Vec<Bytes>,
        pq_threshold: u32,
        timelock_secs: u64,
    ) -> Result<u64, VaultError> {
        owner.require_auth();

        if !(MIN_TIMELOCK_SECS..=MAX_TIMELOCK_SECS).contains(&timelock_secs) {
            return Err(VaultError::InvalidTimelock);
        }
        Self::validate_guardian_set(pq_algorithm, &pq_guardians, pq_threshold)?;

        let guardian_count = pq_guardians.len();
        let vault_id = Self::next_id(&env, DataKey::NextVaultId);
        let vault = VaultConfig {
            id: vault_id,
            owner: owner.clone(),
            token: token.clone(),
            pq_algorithm,
            pq_guardians,
            pq_threshold,
            timelock_secs,
            frozen: false,
            pq_nonce: 0,
            created_at: env.ledger().timestamp(),
        };

        Self::save_vault(&env, &vault);

        let env_list_key = DataKey::VaultEnvelopes(vault_id);
        let empty_ids: Vec<u64> = Vec::new(&env);
        env.storage().persistent().set(&env_list_key, &empty_ids);
        Self::bump_persistent(&env, &env_list_key);

        let wd_list_key = DataKey::VaultWithdrawals(vault_id);
        env.storage().persistent().set(&wd_list_key, &empty_ids);
        Self::bump_persistent(&env, &wd_list_key);

        VaultCreated {
            vault_id,
            owner,
            token,
            pq_algorithm,
            pq_threshold,
            guardian_count,
            timelock_secs,
        }
        .publish(&env);

        Ok(vault_id)
    }

    /// Creates an isolated budget envelope whose unique `u64` ID maps directly to a CAP-84 `W...` muxed contract address.
    pub fn create_envelope(
        env: Env,
        vault_id: u64,
        label: String,
        spend_limit: i128,
    ) -> Result<u64, VaultError> {
        let vault = Self::load_vault(&env, vault_id)?;
        vault.owner.require_auth();

        if vault.frozen {
            return Err(VaultError::VaultFrozen);
        }
        if label.is_empty() || label.len() > 64 {
            return Err(VaultError::InvalidLabel);
        }
        if spend_limit <= 0 {
            return Err(VaultError::InvalidAmount);
        }

        let envelope_id = Self::next_id(&env, DataKey::NextEnvelopeId);
        let envelope = Envelope {
            id: envelope_id,
            vault_id,
            label: label.clone(),
            spend_limit,
            balance: 0,
            total_spent: 0,
            created_at: env.ledger().timestamp(),
        };

        Self::save_envelope(&env, &envelope);

        let list_key = DataKey::VaultEnvelopes(vault_id);
        let mut ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&list_key)
            .unwrap_or_else(|| Vec::new(&env));
        ids.push_back(envelope_id);
        env.storage().persistent().set(&list_key, &ids);
        Self::bump_persistent(&env, &list_key);

        EnvelopeCreated {
            vault_id,
            envelope_id,
            label,
            spend_limit,
        }
        .publish(&env);

        Ok(envelope_id)
    }

    /// Routes an incoming token deposit to a specific budget envelope using a Protocol 30 CAP-84 `W...` Muxed Contract Address.
    pub fn deposit_muxed(
        env: Env,
        from: Address,
        destination: MuxedAddress,
        amount: i128,
    ) -> Result<Envelope, VaultError> {
        from.require_auth();

        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        if destination.address() != env.current_contract_address() {
            return Err(VaultError::InvalidDestination);
        }

        let envelope_id = destination.id().ok_or(VaultError::MissingMuxedId)?;
        let mut envelope = Self::load_envelope(&env, envelope_id)?;
        let vault = Self::load_vault(&env, envelope.vault_id)?;

        let token_client = token::Client::new(&env, &vault.token);
        token_client.transfer(&from, &env.current_contract_address(), &amount);

        envelope.balance += amount;
        Self::save_envelope(&env, &envelope);

        MuxedDeposited {
            vault_id: vault.id,
            envelope_id,
            from,
            amount,
            new_balance: envelope.balance,
        }
        .publish(&env);

        Ok(envelope)
    }

    /// Hot-key spend from an envelope.
    /// - If `amount <= envelope.spend_limit`: settles immediately.
    /// - If `amount > envelope.spend_limit`: reserves funds and queues a timelocked withdrawal that the ML-DSA guardian quorum can freeze/cancel.
    pub fn spend(
        env: Env,
        envelope_id: u64,
        to: Address,
        amount: i128,
    ) -> Result<SpendResult, VaultError> {
        let mut envelope = Self::load_envelope(&env, envelope_id)?;
        let vault = Self::load_vault(&env, envelope.vault_id)?;
        vault.owner.require_auth();

        if vault.frozen {
            return Err(VaultError::VaultFrozen);
        }
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        if envelope.balance < amount {
            return Err(VaultError::InsufficientEnvelopeBalance);
        }

        envelope.balance -= amount;

        if amount <= envelope.spend_limit {
            envelope.total_spent += amount;
            Self::save_envelope(&env, &envelope);

            let token_client = token::Client::new(&env, &vault.token);
            token_client.transfer(&env.current_contract_address(), &to, &amount);

            InstantSpent {
                vault_id: vault.id,
                envelope_id,
                to,
                amount,
            }
            .publish(&env);

            return Ok(SpendResult::Instant(amount));
        }

        // Amount exceeds instant limit -> intercept into timelocked withdrawal
        Self::save_envelope(&env, &envelope);

        let now = env.ledger().timestamp();
        let unlock_at = now + vault.timelock_secs;
        let withdrawal_id = Self::next_id(&env, DataKey::NextWithdrawalId);
        let withdrawal = PendingWithdrawal {
            id: withdrawal_id,
            vault_id: vault.id,
            envelope_id,
            to: to.clone(),
            amount,
            created_at: now,
            unlock_at,
            status: WithdrawalStatus::Pending,
        };

        Self::save_withdrawal(&env, &withdrawal);

        let wd_list_key = DataKey::VaultWithdrawals(vault.id);
        let mut wd_ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&wd_list_key)
            .unwrap_or_else(|| Vec::new(&env));
        wd_ids.push_back(withdrawal_id);
        env.storage().persistent().set(&wd_list_key, &wd_ids);
        Self::bump_persistent(&env, &wd_list_key);

        WithdrawalQueued {
            vault_id: vault.id,
            withdrawal_id,
            envelope_id,
            to,
            amount,
            unlock_at,
        }
        .publish(&env);

        Ok(SpendResult::Queued(withdrawal_id))
    }

    /// Finalizes a queued withdrawal once its timelock has elapsed and the vault has not been frozen.
    pub fn execute_withdrawal(
        env: Env,
        withdrawal_id: u64,
    ) -> Result<PendingWithdrawal, VaultError> {
        let mut withdrawal = Self::load_withdrawal(&env, withdrawal_id)?;
        if withdrawal.status != WithdrawalStatus::Pending {
            return Err(VaultError::WithdrawalAlreadyFinalized);
        }

        let vault = Self::load_vault(&env, withdrawal.vault_id)?;
        if vault.frozen {
            return Err(VaultError::VaultFrozen);
        }

        if env.ledger().timestamp() < withdrawal.unlock_at {
            return Err(VaultError::TimelockNotExpired);
        }

        let mut envelope = Self::load_envelope(&env, withdrawal.envelope_id)?;
        envelope.total_spent += withdrawal.amount;
        Self::save_envelope(&env, &envelope);

        withdrawal.status = WithdrawalStatus::Executed;
        Self::save_withdrawal(&env, &withdrawal);

        let token_client = token::Client::new(&env, &vault.token);
        token_client.transfer(
            &env.current_contract_address(),
            &withdrawal.to,
            &withdrawal.amount,
        );

        WithdrawalExecuted {
            vault_id: vault.id,
            withdrawal_id,
            to: withdrawal.to.clone(),
            amount: withdrawal.amount,
        }
        .publish(&env);

        Ok(withdrawal)
    }

    /// Post-quantum emergency kill-switch (CAP-87 ML-DSA-44 / 65 / 87 M-of-N Quorum).
    /// Permissionlessly submittable by any relayer if the hot key is compromised:
    /// verifies the M-of-N ML-DSA quorum natively on-chain, cancels the pending withdrawal, refunds the envelope, and freezes the vault.
    pub fn pq_freeze_and_cancel(
        env: Env,
        vault_id: u64,
        withdrawal_id: u64,
        proofs: Vec<GuardianProof>,
    ) -> Result<PendingWithdrawal, VaultError> {
        let mut vault = Self::load_vault(&env, vault_id)?;
        let mut withdrawal = Self::load_withdrawal(&env, withdrawal_id)?;

        if withdrawal.vault_id != vault_id {
            return Err(VaultError::WithdrawalVaultMismatch);
        }
        if withdrawal.status != WithdrawalStatus::Pending {
            return Err(VaultError::WithdrawalAlreadyFinalized);
        }

        let msg =
            Self::build_action_message(&env, b"FREEZE:", vault_id, withdrawal_id, vault.pq_nonce);
        let quorum_verified = Self::verify_pq_quorum(&env, &vault, &msg, &proofs)?;

        vault.pq_nonce += 1;
        vault.frozen = true;
        Self::save_vault(&env, &vault);

        let mut envelope = Self::load_envelope(&env, withdrawal.envelope_id)?;
        envelope.balance += withdrawal.amount;
        Self::save_envelope(&env, &envelope);

        withdrawal.status = WithdrawalStatus::CancelledByPq;
        Self::save_withdrawal(&env, &withdrawal);

        PqFreezeCancelled {
            vault_id,
            withdrawal_id,
            envelope_id: withdrawal.envelope_id,
            refunded_amount: withdrawal.amount,
            pq_nonce: vault.pq_nonce,
            quorum_verified,
        }
        .publish(&env);

        Ok(withdrawal)
    }

    /// Post-quantum fast approval (CAP-87 M-of-N ML-DSA Quorum): releases a legitimate large withdrawal immediately without waiting for the timelock.
    pub fn pq_approve_withdrawal(
        env: Env,
        vault_id: u64,
        withdrawal_id: u64,
        proofs: Vec<GuardianProof>,
    ) -> Result<PendingWithdrawal, VaultError> {
        let mut vault = Self::load_vault(&env, vault_id)?;
        if vault.frozen {
            return Err(VaultError::VaultFrozen);
        }

        let mut withdrawal = Self::load_withdrawal(&env, withdrawal_id)?;
        if withdrawal.vault_id != vault_id {
            return Err(VaultError::WithdrawalVaultMismatch);
        }
        if withdrawal.status != WithdrawalStatus::Pending {
            return Err(VaultError::WithdrawalAlreadyFinalized);
        }

        let msg =
            Self::build_action_message(&env, b"APPROVE:", vault_id, withdrawal_id, vault.pq_nonce);
        let quorum_verified = Self::verify_pq_quorum(&env, &vault, &msg, &proofs)?;

        vault.pq_nonce += 1;
        Self::save_vault(&env, &vault);

        let mut envelope = Self::load_envelope(&env, withdrawal.envelope_id)?;
        envelope.total_spent += withdrawal.amount;
        Self::save_envelope(&env, &envelope);

        withdrawal.status = WithdrawalStatus::ApprovedByPq;
        Self::save_withdrawal(&env, &withdrawal);

        let token_client = token::Client::new(&env, &vault.token);
        token_client.transfer(
            &env.current_contract_address(),
            &withdrawal.to,
            &withdrawal.amount,
        );

        PqWithdrawalApproved {
            vault_id,
            withdrawal_id,
            to: withdrawal.to.clone(),
            amount: withdrawal.amount,
            pq_nonce: vault.pq_nonce,
            quorum_verified,
        }
        .publish(&env);

        Ok(withdrawal)
    }

    /// Post-quantum recovery (CAP-87 M-of-N ML-DSA Quorum): rotates a compromised hot owner address to a safe new owner and unfreezes the vault.
    pub fn pq_unfreeze_and_rotate(
        env: Env,
        vault_id: u64,
        new_owner: Address,
        proofs: Vec<GuardianProof>,
    ) -> Result<VaultConfig, VaultError> {
        let mut vault = Self::load_vault(&env, vault_id)?;

        let msg = Self::build_rotate_message(&env, vault_id, vault.pq_nonce, &new_owner)?;
        let quorum_verified = Self::verify_pq_quorum(&env, &vault, &msg, &proofs)?;

        let old_owner = vault.owner.clone();
        vault.pq_nonce += 1;
        vault.owner = new_owner.clone();
        vault.frozen = false;
        Self::save_vault(&env, &vault);

        PqOwnerRotated {
            vault_id,
            old_owner,
            new_owner,
            pq_nonce: vault.pq_nonce,
            quorum_verified,
        }
        .publish(&env);

        Ok(vault)
    }

    /// Post-quantum spend policy update (CAP-87 M-of-N ML-DSA Quorum):
    /// Only the ML-DSA guardian quorum can change an envelope's instant spend limit, preventing a compromised hot key from raising its own limit.
    pub fn pq_update_limit(
        env: Env,
        vault_id: u64,
        envelope_id: u64,
        new_limit: i128,
        proofs: Vec<GuardianProof>,
    ) -> Result<Envelope, VaultError> {
        if new_limit <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        let mut vault = Self::load_vault(&env, vault_id)?;
        let mut envelope = Self::load_envelope(&env, envelope_id)?;
        if envelope.vault_id != vault_id {
            return Err(VaultError::EnvelopeNotFound);
        }

        let msg = Self::build_limit_message(&env, vault_id, envelope_id, new_limit, vault.pq_nonce);
        let quorum_verified = Self::verify_pq_quorum(&env, &vault, &msg, &proofs)?;

        vault.pq_nonce += 1;
        Self::save_vault(&env, &vault);

        let old_limit = envelope.spend_limit;
        envelope.spend_limit = new_limit;
        Self::save_envelope(&env, &envelope);

        PqLimitUpdated {
            vault_id,
            envelope_id,
            old_limit,
            new_limit,
            pq_nonce: vault.pq_nonce,
            quorum_verified,
        }
        .publish(&env);

        Ok(envelope)
    }

    /// Proactive post-quantum panic freeze (CAP-87 M-of-N ML-DSA Quorum):
    /// Immediately freezes the entire vault even before an attacker queues a withdrawal.
    pub fn pq_emergency_freeze_vault(
        env: Env,
        vault_id: u64,
        proofs: Vec<GuardianProof>,
    ) -> Result<VaultConfig, VaultError> {
        let mut vault = Self::load_vault(&env, vault_id)?;
        let msg = Self::build_panic_message(&env, vault_id, vault.pq_nonce);
        let quorum_verified = Self::verify_pq_quorum(&env, &vault, &msg, &proofs)?;

        vault.pq_nonce += 1;
        vault.frozen = true;
        Self::save_vault(&env, &vault);

        PqPanicFrozen {
            vault_id,
            pq_nonce: vault.pq_nonce,
            quorum_verified,
        }
        .publish(&env);

        Ok(vault)
    }

    /// Rotates the M-of-N ML-DSA guardian quorum and optionally upgrades the NIST FIPS 204 security tier
    /// (e.g., upgrading a startup 1-of-1 ML-DSA-44 vault to an enterprise 2-of-3 ML-DSA-65 CNSA 2.0 quorum).
    pub fn pq_rotate_guardians(
        env: Env,
        vault_id: u64,
        new_algorithm: PqAlgorithm,
        new_guardians: Vec<Bytes>,
        new_threshold: u32,
        proofs: Vec<GuardianProof>,
    ) -> Result<VaultConfig, VaultError> {
        Self::validate_guardian_set(new_algorithm, &new_guardians, new_threshold)?;
        let mut vault = Self::load_vault(&env, vault_id)?;

        let msg = Self::build_guardians_rotate_message(
            &env,
            vault_id,
            vault.pq_nonce,
            new_algorithm,
            new_threshold,
            &new_guardians,
        );
        Self::verify_pq_quorum(&env, &vault, &msg, &proofs)?;

        let new_guardian_count = new_guardians.len();
        vault.pq_nonce += 1;
        vault.pq_algorithm = new_algorithm;
        vault.pq_guardians = new_guardians;
        vault.pq_threshold = new_threshold;
        Self::save_vault(&env, &vault);

        PqGuardiansRotated {
            vault_id,
            new_algorithm,
            new_threshold,
            new_guardian_count,
            pq_nonce: vault.pq_nonce,
        }
        .publish(&env);

        Ok(vault)
    }

    /// Live Protocol 30 CAP-87 verification benchmark helper for comparing real Soroban CPU instructions
    /// and resource fees across ML-DSA-44, ML-DSA-65, and ML-DSA-87 via read-only RPC simulation.
    pub fn bench_verify_pq(
        env: Env,
        alg: PqAlgorithm,
        public_key: Bytes,
        message: Bytes,
        signature: Bytes,
    ) -> Result<bool, VaultError> {
        Self::verify_single_pq(&env, alg, &public_key, &message, &signature)?;
        Ok(true)
    }

    // --- Read-Only View Functions ---

    pub fn get_vault(env: Env, vault_id: u64) -> Result<VaultConfig, VaultError> {
        Self::load_vault(&env, vault_id)
    }

    pub fn get_envelope(env: Env, envelope_id: u64) -> Result<Envelope, VaultError> {
        Self::load_envelope(&env, envelope_id)
    }

    pub fn get_vault_envelopes(env: Env, vault_id: u64) -> Result<Vec<Envelope>, VaultError> {
        let _ = Self::load_vault(&env, vault_id)?;
        let list_key = DataKey::VaultEnvelopes(vault_id);
        let ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&list_key)
            .unwrap_or_else(|| Vec::new(&env));
        let mut result: Vec<Envelope> = Vec::new(&env);
        for id in ids.iter() {
            if let Ok(item) = Self::load_envelope(&env, id) {
                result.push_back(item);
            }
        }
        Ok(result)
    }

    pub fn get_withdrawal(env: Env, withdrawal_id: u64) -> Result<PendingWithdrawal, VaultError> {
        Self::load_withdrawal(&env, withdrawal_id)
    }

    pub fn get_vault_withdrawals(
        env: Env,
        vault_id: u64,
    ) -> Result<Vec<PendingWithdrawal>, VaultError> {
        let _ = Self::load_vault(&env, vault_id)?;
        let list_key = DataKey::VaultWithdrawals(vault_id);
        let ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&list_key)
            .unwrap_or_else(|| Vec::new(&env));
        let mut result: Vec<PendingWithdrawal> = Vec::new(&env);
        for id in ids.iter() {
            if let Ok(item) = Self::load_withdrawal(&env, id) {
                result.push_back(item);
            }
        }
        Ok(result)
    }
}

#[cfg(test)]
mod test;
