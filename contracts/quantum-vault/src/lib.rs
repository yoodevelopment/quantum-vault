#![no_std]

mod types;

use soroban_sdk::{
    contract, contractimpl, token, Address, Bytes, BytesN, Env, MuxedAddress, String, Vec,
};

pub use types::{
    DataKey, Envelope, EnvelopeCreated, InstantSpent, MuxedDeposited, PendingWithdrawal,
    PqFreezeCancelled, PqGuardianRotated, PqLimitUpdated, PqOwnerRotated, PqPanicFrozen,
    PqWithdrawalApproved, SpendResult, VaultConfig, VaultCreated, VaultError, WithdrawalExecuted,
    WithdrawalQueued, WithdrawalStatus, MAX_TIMELOCK_SECS, MIN_TIMELOCK_SECS, PQ_CONTEXT,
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

    /// Builds deterministic canonical bytes: `b"GUARDIAN:" || vault_id (BE) || nonce (BE) || sha256(new_pq_public_key)`.
    fn build_guardian_rotate_message(
        env: &Env,
        vault_id: u64,
        nonce: u64,
        new_pq_public_key: &BytesN<1312>,
    ) -> Bytes {
        let pk_hash = env.crypto().sha256(&Bytes::from_slice(env, &new_pq_public_key.to_array()));
        let mut msg = Bytes::from_slice(env, b"GUARDIAN:");
        msg.append(&Bytes::from_slice(env, &vault_id.to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &nonce.to_be_bytes()));
        msg.append(&Bytes::from_slice(env, &pk_hash.to_array()));
        msg
    }

    /// Verifies a NIST FIPS 204 ML-DSA-44 signature natively via Protocol 30 (CAP-87).
    /// Panics immediately if verification fails.
    fn verify_pq_signature(
        env: &Env,
        public_key: &BytesN<1312>,
        message: &Bytes,
        signature: &BytesN<2420>,
    ) {
        let context = Bytes::from_slice(env, PQ_CONTEXT);
        env.crypto()
            .ml_dsa_44_verify(public_key, message, signature, &context);
    }
}

#[contractimpl]
impl QuantumVaultContract {
    /// Creates a new multi-envelope treasury vault protected by a post-quantum ML-DSA-44 guardian key.
    pub fn create_vault(
        env: Env,
        owner: Address,
        token: Address,
        pq_public_key: BytesN<1312>,
        timelock_secs: u64,
    ) -> Result<u64, VaultError> {
        owner.require_auth();

        if !(MIN_TIMELOCK_SECS..=MAX_TIMELOCK_SECS).contains(&timelock_secs) {
            return Err(VaultError::InvalidTimelock);
        }

        let vault_id = Self::next_id(&env, DataKey::NextVaultId);
        let vault = VaultConfig {
            id: vault_id,
            owner: owner.clone(),
            token: token.clone(),
            pq_public_key,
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
    /// - If `amount > envelope.spend_limit`: reserves funds and queues a timelocked withdrawal that the ML-DSA guardian can freeze/cancel.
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

    /// Post-quantum emergency kill-switch (CAP-87 ML-DSA-44).
    /// Permissionlessly submittable by any relayer/account if the hot key is compromised:
    /// verifies the ML-DSA-44 signature on-chain, cancels the pending withdrawal, refunds the envelope, and freezes the vault.
    pub fn pq_freeze_and_cancel(
        env: Env,
        vault_id: u64,
        withdrawal_id: u64,
        pq_sig: BytesN<2420>,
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
        Self::verify_pq_signature(&env, &vault.pq_public_key, &msg, &pq_sig);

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
        }
        .publish(&env);

        Ok(withdrawal)
    }

    /// Post-quantum fast approval (CAP-87 ML-DSA-44): allows the guardian to release a legitimate large withdrawal immediately without waiting for the timelock.
    pub fn pq_approve_withdrawal(
        env: Env,
        vault_id: u64,
        withdrawal_id: u64,
        pq_sig: BytesN<2420>,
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
        Self::verify_pq_signature(&env, &vault.pq_public_key, &msg, &pq_sig);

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
        }
        .publish(&env);

        Ok(withdrawal)
    }

    /// Post-quantum recovery (CAP-87 ML-DSA-44): rotates a compromised hot owner address to a safe new owner and unfreezes the vault.
    pub fn pq_unfreeze_and_rotate(
        env: Env,
        vault_id: u64,
        new_owner: Address,
        pq_sig: BytesN<2420>,
    ) -> Result<VaultConfig, VaultError> {
        let mut vault = Self::load_vault(&env, vault_id)?;

        let msg = Self::build_rotate_message(&env, vault_id, vault.pq_nonce, &new_owner)?;
        Self::verify_pq_signature(&env, &vault.pq_public_key, &msg, &pq_sig);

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
        }
        .publish(&env);

        Ok(vault)
    }

    /// Post-quantum spend policy update (CAP-87 ML-DSA-44):
    /// Only the ML-DSA-44 guardian can change an envelope's instant spend limit, preventing a compromised hot key from raising its own limit.
    pub fn pq_update_limit(
        env: Env,
        vault_id: u64,
        envelope_id: u64,
        new_limit: i128,
        pq_sig: BytesN<2420>,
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
        Self::verify_pq_signature(&env, &vault.pq_public_key, &msg, &pq_sig);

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
        }
        .publish(&env);

        Ok(envelope)
    }

    /// Proactive post-quantum panic freeze (CAP-87 ML-DSA-44):
    /// Immediately freezes the entire vault even before an attacker queues a withdrawal.
    pub fn pq_emergency_freeze_vault(
        env: Env,
        vault_id: u64,
        pq_sig: BytesN<2420>,
    ) -> Result<VaultConfig, VaultError> {
        let mut vault = Self::load_vault(&env, vault_id)?;
        let msg = Self::build_panic_message(&env, vault_id, vault.pq_nonce);
        Self::verify_pq_signature(&env, &vault.pq_public_key, &msg, &pq_sig);

        vault.pq_nonce += 1;
        vault.frozen = true;
        Self::save_vault(&env, &vault);

        PqPanicFrozen {
            vault_id,
            pq_nonce: vault.pq_nonce,
        }
        .publish(&env);

        Ok(vault)
    }

    /// Rotates the ML-DSA-44 post-quantum guardian key itself, authorized by the current guardian key.
    pub fn pq_rotate_guardian(
        env: Env,
        vault_id: u64,
        new_pq_public_key: BytesN<1312>,
        pq_sig: BytesN<2420>,
    ) -> Result<VaultConfig, VaultError> {
        let mut vault = Self::load_vault(&env, vault_id)?;
        let msg =
            Self::build_guardian_rotate_message(&env, vault_id, vault.pq_nonce, &new_pq_public_key);
        Self::verify_pq_signature(&env, &vault.pq_public_key, &msg, &pq_sig);

        vault.pq_nonce += 1;
        vault.pq_public_key = new_pq_public_key;
        Self::save_vault(&env, &vault);

        PqGuardianRotated {
            vault_id,
            pq_nonce: vault.pq_nonce,
        }
        .publish(&env);

        Ok(vault)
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
