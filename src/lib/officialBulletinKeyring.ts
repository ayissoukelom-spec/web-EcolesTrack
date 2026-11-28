import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign as signBytes,
  timingSafeEqual,
  verify as verifyBytes,
} from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import {
  OFFICIAL_BULLETIN_QR_ENVELOPE_VERSION,
  canonicalizeOfficialBulletinManifest,
  hashOfficialBulletinVerificationToken,
} from './officialBulletinFoundation.ts';
import type {
  OfficialBulletinManifest,
  OfficialBulletinQrTokenEnvelope,
} from './officialBulletinFoundation.ts';

const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const QR_ENCRYPTION_KEY_BYTES = 32;
const QR_ENCRYPTION_NONCE_BYTES = 12;
const QR_ENCRYPTION_TAG_BYTES = 16;
const QR_ENCRYPTION_PLAINTEXT_BYTES = 32;
const QR_ENVELOPE_FIELDS = ['algorithm', 'authTag', 'ciphertext', 'keyId', 'nonce', 'version'].sort();

export interface OfficialBulletinKeyringEnvironment {
  readonly BULLETIN_SIGNING_KEY_ID?: string;
  readonly BULLETIN_SIGNING_PRIVATE_KEY_PEM?: string;
  readonly BULLETIN_TRUSTED_PUBLIC_KEYS_JSON?: string;
  readonly BULLETIN_QR_ENCRYPTION_ACTIVE_KEY_ID?: string;
  /** Dedicated random AES keys; never reuse or derive them from the Ed25519 signing key. */
  readonly BULLETIN_QR_ENCRYPTION_KEYS_JSON?: string;
  readonly OFFICIAL_BULLETIN_ASSERTION_ACTIVE_KEY_ID?: string;
  readonly OFFICIAL_BULLETIN_ASSERTION_KEYS_JSON?: string;
}

export type OfficialBulletinKeyringErrorCode =
  | 'MISSING_TRUSTED_KEY_REGISTRY'
  | 'INVALID_TRUSTED_KEY_REGISTRY'
  | 'MISSING_ACTIVE_KEY_ID'
  | 'MISSING_ACTIVE_PRIVATE_KEY'
  | 'INCOMPLETE_ACTIVE_KEY_CONFIGURATION'
  | 'INVALID_KEY_ID'
  | 'INVALID_PUBLIC_KEY'
  | 'INVALID_PRIVATE_KEY'
  | 'UNKNOWN_KEY_ID'
  | 'ACTIVE_KEY_MISMATCH'
  | 'MISSING_QR_ENCRYPTION_KEY_ID'
  | 'MISSING_QR_ENCRYPTION_KEYRING'
  | 'INVALID_QR_ENCRYPTION_KEYRING'
  | 'INVALID_QR_ENCRYPTION_KEY'
  | 'UNKNOWN_QR_ENCRYPTION_KEY'
  | 'INVALID_QR_TOKEN_ENVELOPE'
  | 'INVALID_QR_TOKEN_FINGERPRINT'
  | 'QR_TOKEN_FINGERPRINT_MISMATCH';

export class OfficialBulletinKeyringError extends Error {
  constructor(
    readonly code: OfficialBulletinKeyringErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OfficialBulletinKeyringError';
  }
}

export type OfficialBulletinSignatureVerificationResult =
  | { readonly valid: true; readonly keyId: string }
  | { readonly valid: false; readonly reason: 'malformed_signature' | 'invalid_signature' };

export interface OfficialBulletinTrustRegistry {
  readonly keyIds: readonly string[];
  verifyManifest(
    manifest: OfficialBulletinManifest,
    signature: string,
  ): OfficialBulletinSignatureVerificationResult;
  assertPublicKeyMatches(keyId: string, publicKey: KeyObject): void;
}

export interface OfficialBulletinSigner {
  readonly activeKeyId: string;
  signManifest(manifest: OfficialBulletinManifest): string;
}

export interface OfficialBulletinKeyring extends OfficialBulletinTrustRegistry, OfficialBulletinSigner {}

export interface OfficialBulletinQrTokenCipher {
  readonly activeKeyId: string;
  encryptVerificationToken(token: string): OfficialBulletinQrTokenEnvelope;
  recoverVerificationToken(
    envelope: unknown,
    expectedTokenHash: string,
  ): string;
}

function validateKeyId(keyId: string): void {
  if (!KEY_ID_PATTERN.test(keyId)) {
    throw new OfficialBulletinKeyringError('INVALID_KEY_ID', 'Bulletin signing key id has an invalid format.');
  }
}

function normalizePem(pem: string): string {
  return pem.replace(/\\n/g, '\n').trim();
}

function parseEd25519PublicKey(keyId: string, pem: string): KeyObject {
  if (!pem.trim() || /PRIVATE KEY/.test(pem)) {
    throw new OfficialBulletinKeyringError(
      'INVALID_PUBLIC_KEY',
      `Trusted key ${keyId} must contain an Ed25519 public key, not private key material.`,
    );
  }

  try {
    const publicKey = createPublicKey(normalizePem(pem));
    if (publicKey.type !== 'public' || publicKey.asymmetricKeyType !== 'ed25519') {
      throw new Error('Unsupported key type.');
    }
    return publicKey;
  } catch {
    throw new OfficialBulletinKeyringError(
      'INVALID_PUBLIC_KEY',
      `Trusted key ${keyId} is not a valid Ed25519 public key.`,
    );
  }
}

function keyBytes(key: KeyObject): Buffer {
  return key.export({ type: 'spki', format: 'der' }) as Buffer;
}

function publicKeysMatch(left: KeyObject, right: KeyObject): boolean {
  const leftBytes = keyBytes(left);
  const rightBytes = keyBytes(right);
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function decodeSignature(signature: string): Buffer | null {
  if (!BASE64URL_PATTERN.test(signature)) return null;
  const bytes = Buffer.from(signature, 'base64url');
  if (bytes.length !== 64 || bytes.toString('base64url') !== signature) return null;
  return bytes;
}

function decodeCanonicalBase64Url(value: string, expectedLength: number): Buffer | null {
  if (!BASE64URL_PATTERN.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length !== expectedLength || bytes.toString('base64url') !== value) return null;
  return bytes;
}

function assertQrTokenEnvelope(value: unknown): asserts value is OfficialBulletinQrTokenEnvelope {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new OfficialBulletinKeyringError(
      'INVALID_QR_TOKEN_ENVELOPE',
      'Encrypted verification token envelope must be a plain object.',
    );
  }
  const prototype = Object.getPrototypeOf(value);
  const keys = Object.keys(value).sort();
  if (
    (prototype !== Object.prototype && prototype !== null)
    || Object.getOwnPropertySymbols(value).length > 0
    || Object.getOwnPropertyNames(value).length !== keys.length
    || keys.length !== QR_ENVELOPE_FIELDS.length
    || keys.some((key, index) => key !== QR_ENVELOPE_FIELDS[index])
  ) {
    throw new OfficialBulletinKeyringError(
      'INVALID_QR_TOKEN_ENVELOPE',
      'Encrypted verification token envelope has an invalid shape.',
    );
  }

  const envelope = value as Record<string, unknown>;
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) {
      throw new OfficialBulletinKeyringError(
        'INVALID_QR_TOKEN_ENVELOPE',
        'Encrypted verification token envelope fields must be data properties.',
      );
    }
  }
  if (
    envelope.version !== OFFICIAL_BULLETIN_QR_ENVELOPE_VERSION
    || envelope.algorithm !== 'AES-256-GCM'
    || typeof envelope.keyId !== 'string'
    || !KEY_ID_PATTERN.test(envelope.keyId)
    || typeof envelope.nonce !== 'string'
    || typeof envelope.ciphertext !== 'string'
    || typeof envelope.authTag !== 'string'
    || !decodeCanonicalBase64Url(envelope.nonce, QR_ENCRYPTION_NONCE_BYTES)
    || !decodeCanonicalBase64Url(envelope.ciphertext, QR_ENCRYPTION_PLAINTEXT_BYTES)
    || !decodeCanonicalBase64Url(envelope.authTag, QR_ENCRYPTION_TAG_BYTES)
  ) {
    throw new OfficialBulletinKeyringError(
      'INVALID_QR_TOKEN_ENVELOPE',
      'Encrypted verification token envelope contains malformed or unsupported fields.',
    );
  }
}

function qrEnvelopeAdditionalData(keyId: string): Buffer {
  return Buffer.from(
    `ecoletrack.official-bulletin.qr-token:AES-256-GCM:v${OFFICIAL_BULLETIN_QR_ENVELOPE_VERSION}:${keyId}`,
    'utf8',
  );
}

function parseQrEncryptionKey(keyId: string, encodedKey: unknown): Buffer {
  if (typeof encodedKey !== 'string') {
    throw new OfficialBulletinKeyringError(
      'INVALID_QR_ENCRYPTION_KEYRING',
      `QR encryption key ${keyId} must be a base64url string.`,
    );
  }
  const key = decodeCanonicalBase64Url(encodedKey, QR_ENCRYPTION_KEY_BYTES);
  if (!key) {
    throw new OfficialBulletinKeyringError(
      'INVALID_QR_ENCRYPTION_KEY',
      `QR encryption key ${keyId} must encode exactly 256 bits.`,
    );
  }
  return key;
}

export function loadOfficialBulletinQrTokenCipher(
  environment: OfficialBulletinKeyringEnvironment = process.env,
): OfficialBulletinQrTokenCipher {
  const activeKeyId = environment.BULLETIN_QR_ENCRYPTION_ACTIVE_KEY_ID?.trim();
  if (!activeKeyId) {
    throw new OfficialBulletinKeyringError(
      'MISSING_QR_ENCRYPTION_KEY_ID',
      'BULLETIN_QR_ENCRYPTION_ACTIVE_KEY_ID is required to encrypt verification tokens.',
    );
  }
  validateKeyId(activeKeyId);

  const serializedKeyring = environment.BULLETIN_QR_ENCRYPTION_KEYS_JSON?.trim();
  if (!serializedKeyring) {
    throw new OfficialBulletinKeyringError(
      'MISSING_QR_ENCRYPTION_KEYRING',
      'BULLETIN_QR_ENCRYPTION_KEYS_JSON must contain the QR encryption keyring.',
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(serializedKeyring);
  } catch {
    throw new OfficialBulletinKeyringError(
      'INVALID_QR_ENCRYPTION_KEYRING',
      'BULLETIN_QR_ENCRYPTION_KEYS_JSON is not valid JSON.',
    );
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OfficialBulletinKeyringError(
      'INVALID_QR_ENCRYPTION_KEYRING',
      'The QR encryption keyring must be a JSON object keyed by key_id.',
    );
  }

  const keys = new Map<string, Buffer>();
  for (const [keyId, encodedKey] of Object.entries(parsed)) {
    validateKeyId(keyId);
    keys.set(keyId, parseQrEncryptionKey(keyId, encodedKey));
  }
  if (keys.size === 0) {
    throw new OfficialBulletinKeyringError(
      'INVALID_QR_ENCRYPTION_KEYRING',
      'The QR encryption keyring must contain at least one key.',
    );
  }

  const activeKey = keys.get(activeKeyId);
  if (!activeKey) {
    throw new OfficialBulletinKeyringError(
      'UNKNOWN_QR_ENCRYPTION_KEY',
      `Active QR encryption key_id ${activeKeyId} is not in the configured keyring.`,
    );
  }

  return {
    activeKeyId,
    encryptVerificationToken(token) {
      hashOfficialBulletinVerificationToken(token);
      const tokenBytes = Buffer.from(token, 'base64url');
      if (tokenBytes.length !== QR_ENCRYPTION_PLAINTEXT_BYTES) {
        throw new OfficialBulletinKeyringError(
          'INVALID_QR_TOKEN_ENVELOPE',
          'Verification token must contain exactly 256 bits.',
        );
      }

      const nonce = randomBytes(QR_ENCRYPTION_NONCE_BYTES);
      const cipher = createCipheriv('aes-256-gcm', activeKey, nonce, {
        authTagLength: QR_ENCRYPTION_TAG_BYTES,
      });
      cipher.setAAD(qrEnvelopeAdditionalData(activeKeyId));
      const ciphertext = Buffer.concat([cipher.update(tokenBytes), cipher.final()]);
      const authTag = cipher.getAuthTag();
      return {
        version: OFFICIAL_BULLETIN_QR_ENVELOPE_VERSION,
        algorithm: 'AES-256-GCM',
        keyId: activeKeyId,
        nonce: nonce.toString('base64url'),
        ciphertext: ciphertext.toString('base64url'),
        authTag: authTag.toString('base64url'),
      };
    },
    recoverVerificationToken(envelope, expectedTokenHash) {
      assertQrTokenEnvelope(envelope);
      if (!SHA256_PATTERN.test(expectedTokenHash)) {
        throw new OfficialBulletinKeyringError(
          'INVALID_QR_TOKEN_FINGERPRINT',
          'Stored verification token fingerprint must be a lowercase SHA-256 digest.',
        );
      }
      const decryptionKey = keys.get(envelope.keyId);
      if (!decryptionKey) {
        throw new OfficialBulletinKeyringError(
          'UNKNOWN_QR_ENCRYPTION_KEY',
          `QR encryption key_id ${envelope.keyId} is not in the configured keyring.`,
        );
      }

      let tokenBytes: Buffer;
      try {
        const decipher = createDecipheriv(
          'aes-256-gcm',
          decryptionKey,
          Buffer.from(envelope.nonce, 'base64url'),
          { authTagLength: QR_ENCRYPTION_TAG_BYTES },
        );
        decipher.setAAD(qrEnvelopeAdditionalData(envelope.keyId));
        decipher.setAuthTag(Buffer.from(envelope.authTag, 'base64url'));
        tokenBytes = Buffer.concat([
          decipher.update(Buffer.from(envelope.ciphertext, 'base64url')),
          decipher.final(),
        ]);
      } catch {
        throw new OfficialBulletinKeyringError(
          'INVALID_QR_TOKEN_ENVELOPE',
          'Encrypted verification token authentication failed.',
        );
      }

      if (tokenBytes.length !== QR_ENCRYPTION_PLAINTEXT_BYTES) {
        throw new OfficialBulletinKeyringError(
          'INVALID_QR_TOKEN_ENVELOPE',
          'Decrypted verification token has an invalid length.',
        );
      }
      const token = tokenBytes.toString('base64url');
      const actualHash = Buffer.from(hashOfficialBulletinVerificationToken(token), 'hex');
      const expectedHash = Buffer.from(expectedTokenHash, 'hex');
      if (!timingSafeEqual(actualHash, expectedHash)) {
        throw new OfficialBulletinKeyringError(
          'QR_TOKEN_FINGERPRINT_MISMATCH',
          'Decrypted verification token does not match its stored fingerprint.',
        );
      }
      return token;
    },
  };
}

export function loadOfficialBulletinTrustRegistry(
  environment: OfficialBulletinKeyringEnvironment = process.env,
): OfficialBulletinTrustRegistry {
  const serializedRegistry = environment.BULLETIN_TRUSTED_PUBLIC_KEYS_JSON?.trim();
  if (!serializedRegistry) {
    throw new OfficialBulletinKeyringError(
      'MISSING_TRUSTED_KEY_REGISTRY',
      'BULLETIN_TRUSTED_PUBLIC_KEYS_JSON must contain the EcoleTrack trusted public key registry.',
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(serializedRegistry);
  } catch {
    throw new OfficialBulletinKeyringError(
      'INVALID_TRUSTED_KEY_REGISTRY',
      'BULLETIN_TRUSTED_PUBLIC_KEYS_JSON is not valid JSON.',
    );
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OfficialBulletinKeyringError(
      'INVALID_TRUSTED_KEY_REGISTRY',
      'The trusted public key registry must be a JSON object keyed by key_id.',
    );
  }

  const publicKeys = new Map<string, KeyObject>();
  for (const [keyId, value] of Object.entries(parsed)) {
    validateKeyId(keyId);
    if (typeof value !== 'string') {
      throw new OfficialBulletinKeyringError(
        'INVALID_TRUSTED_KEY_REGISTRY',
        `Trusted key ${keyId} must map to a PEM string.`,
      );
    }
    publicKeys.set(keyId, parseEd25519PublicKey(keyId, value));
  }

  if (publicKeys.size === 0) {
    throw new OfficialBulletinKeyringError(
      'INVALID_TRUSTED_KEY_REGISTRY',
      'The trusted public key registry must contain at least one key.',
    );
  }

  const getTrustedKey = (keyId: string): KeyObject => {
    const publicKey = publicKeys.get(keyId);
    if (!publicKey) {
      throw new OfficialBulletinKeyringError(
        'UNKNOWN_KEY_ID',
        `Bulletin signature key_id ${keyId} is not in the EcoleTrack trust registry.`,
      );
    }
    return publicKey;
  };

  return {
    keyIds: [...publicKeys.keys()].sort(),
    assertPublicKeyMatches(keyId, publicKey) {
      const trustedKey = getTrustedKey(keyId);
      if (!publicKeysMatch(trustedKey, publicKey)) {
        throw new OfficialBulletinKeyringError(
          'ACTIVE_KEY_MISMATCH',
          `Active private key does not match trusted public key ${keyId}.`,
        );
      }
    },
    verifyManifest(manifest, signature) {
      const trustedKey = getTrustedKey(manifest.keyId);
      const signatureBytes = decodeSignature(signature);
      if (!signatureBytes) return { valid: false, reason: 'malformed_signature' };

      const payload = Buffer.from(canonicalizeOfficialBulletinManifest(manifest), 'utf8');
      const valid = verifyBytes(null, payload, trustedKey, signatureBytes);
      return valid
        ? { valid: true, keyId: manifest.keyId }
        : { valid: false, reason: 'invalid_signature' };
    },
  };
}

export function createOfficialBulletinSigner(
  environment: OfficialBulletinKeyringEnvironment = process.env,
  trustRegistry: OfficialBulletinTrustRegistry = loadOfficialBulletinTrustRegistry(environment),
): OfficialBulletinSigner {
  const rawKeyId = environment.BULLETIN_SIGNING_KEY_ID?.trim();
  const rawPrivateKey = environment.BULLETIN_SIGNING_PRIVATE_KEY_PEM;

  if (!rawKeyId && !rawPrivateKey) {
    throw new OfficialBulletinKeyringError(
      'MISSING_ACTIVE_KEY_ID',
      'BULLETIN_SIGNING_KEY_ID and BULLETIN_SIGNING_PRIVATE_KEY_PEM are required to sign official bulletins.',
    );
  }
  if (!rawKeyId) {
    throw new OfficialBulletinKeyringError('MISSING_ACTIVE_KEY_ID', 'BULLETIN_SIGNING_KEY_ID is required.');
  }
  if (!rawPrivateKey?.trim()) {
    throw new OfficialBulletinKeyringError(
      'MISSING_ACTIVE_PRIVATE_KEY',
      'BULLETIN_SIGNING_PRIVATE_KEY_PEM is required to sign official bulletins.',
    );
  }
  validateKeyId(rawKeyId);

  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(normalizePem(rawPrivateKey));
  } catch {
    throw new OfficialBulletinKeyringError(
      'INVALID_PRIVATE_KEY',
      'BULLETIN_SIGNING_PRIVATE_KEY_PEM is not a valid Ed25519 private key.',
    );
  }
  if (privateKey.type !== 'private' || privateKey.asymmetricKeyType !== 'ed25519') {
    throw new OfficialBulletinKeyringError(
      'INVALID_PRIVATE_KEY',
      'BULLETIN_SIGNING_PRIVATE_KEY_PEM must be an Ed25519 private key.',
    );
  }

  const derivedPublicKey = createPublicKey(privateKey);
  trustRegistry.assertPublicKeyMatches(rawKeyId, derivedPublicKey);

  return {
    activeKeyId: rawKeyId,
    signManifest(manifest) {
      if (manifest.keyId !== rawKeyId) {
        throw new OfficialBulletinKeyringError(
          'ACTIVE_KEY_MISMATCH',
          'Manifest key_id must match the configured active signing key.',
        );
      }
      const payload = Buffer.from(canonicalizeOfficialBulletinManifest(manifest), 'utf8');
      return signBytes(null, payload, privateKey).toString('base64url');
    },
  };
}

export function createOfficialBulletinKeyring(
  environment: OfficialBulletinKeyringEnvironment = process.env,
): OfficialBulletinKeyring {
  const trustRegistry = loadOfficialBulletinTrustRegistry(environment);
  const signer = createOfficialBulletinSigner(environment, trustRegistry);
  return {
    activeKeyId: signer.activeKeyId,
    keyIds: trustRegistry.keyIds,
    assertPublicKeyMatches: trustRegistry.assertPublicKeyMatches,
    verifyManifest: trustRegistry.verifyManifest,
    signManifest: signer.signManifest,
  };
}
