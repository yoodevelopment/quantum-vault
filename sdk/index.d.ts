export declare const DEFAULT_TESTNET_CONTRACT_ID: string;
export declare const DEFAULT_TESTNET_XLM_SAC: string;
export declare const PQ_CONTEXT_LABEL: string;
export declare const PQ_CONTEXT_BYTES: Uint8Array;

export declare function encodeMuxedContractAddress(
  envelopeId: number | bigint,
  contractId?: string
): string;

export declare function decodeMuxedContractAddress(wAddress: string): {
  contractId: string;
  envelopeId: bigint;
  contractHex: string;
};

export declare function buildFreezeMessage(
  vaultId: number | bigint,
  withdrawalId: number | bigint,
  nonce: number | bigint
): Uint8Array;

export declare function buildApproveMessage(
  vaultId: number | bigint,
  withdrawalId: number | bigint,
  nonce: number | bigint
): Uint8Array;

export declare function buildRotateMessage(
  vaultId: number | bigint,
  nonce: number | bigint,
  newOwnerStrkey: string
): Uint8Array;

export declare function buildLimitMessage(
  vaultId: number | bigint,
  envelopeId: number | bigint,
  newLimitStroops: number | bigint,
  nonce: number | bigint
): Uint8Array;

export declare function buildPanicMessage(
  vaultId: number | bigint,
  nonce: number | bigint
): Uint8Array;

export declare function buildGuardianRotateMessage(
  vaultId: number | bigint,
  nonce: number | bigint,
  newPqPublicKey: Uint8Array | string
): Uint8Array;

export declare function generateMlDsa44Keypair(): {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
};

export declare function signMlDsa44(
  message: Uint8Array,
  secretKey: Uint8Array,
  context?: Uint8Array
): Uint8Array;

export declare function verifyMlDsa44(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
  context?: Uint8Array
): boolean;

export declare function signPayloadHex(
  payloadHex: string,
  secretKeyHex: string,
  context?: Uint8Array
): string;

export declare function verifyPayloadHex(
  signatureHex: string,
  payloadHex: string,
  publicKeyHex: string,
  context?: Uint8Array
): boolean;
