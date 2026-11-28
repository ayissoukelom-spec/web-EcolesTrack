import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getFileStorageConfig, getS3Client } from './fileStorage.ts';
import type {
  OfficialBulletinPersistedId,
} from './officialBulletinFoundation.ts';

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const OFFICIAL_NUMBER_PATTERN = /^ETB-[0-9]{9}$/;

export type OfficialBulletinArchiveWriteDisposition = 'created' | 'already_present';
export type OfficialBulletinArchiveVerificationBasis =
  | 'provided_pdf_bytes'
  | 'expected_sha256'
  | 'stored_bytes_only';

export interface OfficialBulletinArchiveIdentity {
  readonly schoolId: number;
  readonly officialBulletinId: OfficialBulletinPersistedId;
  readonly officialNumber: string;
  readonly versionId: OfficialBulletinPersistedId;
  readonly versionNumber: number;
  readonly issuanceId: OfficialBulletinPersistedId;
  readonly copyNumber: number;
  readonly copyKind: 'first' | 'duplicate';
  readonly idempotencyKey: string;
}

export interface OfficialBulletinArchiveStorage {
  /**
   * Must atomically create the key only if absent. It must never overwrite an
   * existing object and must return already_present when the key exists.
   */
  putIfAbsent(
    key: string,
    pdfBytes: Buffer,
  ): Promise<OfficialBulletinArchiveWriteDisposition>;
  read(key: string): Promise<Buffer | null>;
}

export interface OfficialBulletinArchiveAttestation {
  readonly storageKey: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly verifiedAt: string;
  readonly writeDisposition: OfficialBulletinArchiveWriteDisposition;
  readonly verificationBasis: OfficialBulletinArchiveVerificationBasis;
}

export interface OfficialBulletinArchiveCommit {
  readonly storageKey: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly committedAt: string;
}

export interface RecoveredOfficialBulletinPdf {
  readonly pdfBytes: Buffer;
  readonly attestation: OfficialBulletinArchiveAttestation;
}

export type OfficialBulletinArchiveErrorCode =
  | 'INVALID_ARCHIVE_IDENTITY'
  | 'INVALID_PDF_BYTES'
  | 'INVALID_EXPECTED_HASH'
  | 'ARCHIVE_CONTENT_MISMATCH'
  | 'ARCHIVE_READBACK_MISSING';

export class OfficialBulletinArchiveError extends Error {
  constructor(
    readonly code: OfficialBulletinArchiveErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OfficialBulletinArchiveError';
  }
}

export interface OfficialBulletinArchiveService {
  prepareArchiveCommit(input: OfficialBulletinArchiveIdentity & {
    readonly pdfBytes: Uint8Array;
  }): OfficialBulletinArchiveCommit;
  archivePdf(input: OfficialBulletinArchiveIdentity & {
    readonly pdfBytes: Uint8Array;
  }): Promise<OfficialBulletinArchiveAttestation>;
  recoverPdf(input: OfficialBulletinArchiveIdentity & {
    readonly expectedSha256?: string;
  }): Promise<RecoveredOfficialBulletinPdf | null>;
}

export interface OfficialBulletinArchiveEncryptionEnvironment {
  readonly OFFICIAL_BULLETIN_ARCHIVE_ENCRYPTION_ACTIVE_KEY_ID?: string;
  readonly OFFICIAL_BULLETIN_ARCHIVE_ENCRYPTION_KEYS_JSON?: string;
}

export type OfficialBulletinEncryptedArchiveKind = 'render_resources' | 'pdf';

export interface OfficialBulletinEncryptedArchiveIdentity {
  readonly archiveKind: OfficialBulletinEncryptedArchiveKind;
  readonly preparationId: string | null;
  readonly issuanceId: OfficialBulletinPersistedId | null;
  readonly schoolId: number;
  readonly officialBulletinId: OfficialBulletinPersistedId | null;
  readonly versionId: OfficialBulletinPersistedId | null;
  readonly encryptionKeyId: string;
  readonly nonce: string;
  readonly storageKey: string;
  readonly aadVersion: 1;
}

export interface OfficialBulletinEncryptedArchiveReservation
  extends OfficialBulletinEncryptedArchiveIdentity {}

export interface OfficialBulletinEncryptedArchiveMetadata
  extends OfficialBulletinEncryptedArchiveIdentity {
  readonly plaintextSha256: string;
  readonly plaintextSizeBytes: number;
  readonly ciphertextSha256: string;
  readonly ciphertextSizeBytes: number;
  readonly authTag: string;
}

export interface OfficialBulletinEncryptedArchiveEnvelope
  extends OfficialBulletinEncryptedArchiveMetadata {
  readonly ciphertext: Buffer;
}

export interface OfficialBulletinEncryptedArchiveAttestation {
  readonly archiveKind: OfficialBulletinEncryptedArchiveKind;
  readonly storageKey: string;
  readonly plaintextSha256: string;
  readonly plaintextSizeBytes: number;
  readonly ciphertextSha256: string;
  readonly ciphertextSizeBytes: number;
  readonly encryptionKeyId: string;
  readonly nonce: string;
  readonly authTag: string;
  readonly aadVersion: 1;
  readonly verifiedAt: string;
  readonly writeDisposition: OfficialBulletinArchiveWriteDisposition;
  readonly verificationBasis: 'readback_and_decryption';
}

export interface OfficialBulletinEncryptedArchiveRecoveryVerification {
  readonly archiveKind: OfficialBulletinEncryptedArchiveKind;
  readonly storageKey: string;
  readonly plaintextSha256: string;
  readonly plaintextSizeBytes: number;
  readonly ciphertextSha256: string;
  readonly ciphertextSizeBytes: number;
  readonly encryptionKeyId: string;
  readonly nonce: string;
  readonly authTag: string;
  readonly aadVersion: 1;
  readonly verifiedAt: string;
  readonly verificationBasis: 'readback_and_decryption';
}

export interface OfficialBulletinEncryptedArchiveStorage {
  putIfAbsent(key: string, bytes: Buffer): Promise<OfficialBulletinArchiveWriteDisposition>;
  read(key: string): Promise<Buffer | null>;
}

export type OfficialBulletinEncryptedArchiveDiagnosticSubstage =
  | 'archive_object_write'
  | 'archive_object_readback'
  | 'archive_object_decrypt_verify';

export interface OfficialBulletinEncryptedArchiveService {
  createReservation(input:
    | {
      readonly archiveKind: 'render_resources';
      readonly preparationId: string;
      readonly schoolId: number;
    }
    | {
      readonly archiveKind: 'pdf';
      readonly issuanceId: OfficialBulletinPersistedId;
      readonly schoolId: number;
      readonly officialBulletinId: OfficialBulletinPersistedId;
      readonly versionId: OfficialBulletinPersistedId;
    }
  ): OfficialBulletinEncryptedArchiveReservation;
  encrypt(input: {
    readonly reservation: OfficialBulletinEncryptedArchiveReservation;
    readonly plaintext: Uint8Array;
  }): OfficialBulletinEncryptedArchiveEnvelope;
  archiveAndVerify(
    envelope: OfficialBulletinEncryptedArchiveEnvelope,
    onSubstage?: (substage: OfficialBulletinEncryptedArchiveDiagnosticSubstage) => void,
  ): Promise<OfficialBulletinEncryptedArchiveAttestation>;
  recover(input: OfficialBulletinEncryptedArchiveMetadata): Promise<Buffer>;
  recoverAndVerify(
    input: OfficialBulletinEncryptedArchiveMetadata,
    onSubstage?: (substage: OfficialBulletinEncryptedArchiveDiagnosticSubstage) => void,
  ): Promise<{
    readonly plaintext: Buffer;
    readonly ciphertext: Buffer;
    readonly verification: OfficialBulletinEncryptedArchiveRecoveryVerification;
  }>;
}

export type OfficialBulletinEncryptedArchiveErrorCode =
  | 'MISSING_ARCHIVE_ENCRYPTION_KEY_ID'
  | 'MISSING_ARCHIVE_ENCRYPTION_KEYRING'
  | 'INVALID_ARCHIVE_ENCRYPTION_KEYRING'
  | 'INVALID_ARCHIVE_ENCRYPTION_KEY'
  | 'UNKNOWN_ARCHIVE_ENCRYPTION_KEY'
  | 'INVALID_ENCRYPTED_ARCHIVE_IDENTITY'
  | 'INVALID_ENCRYPTED_ARCHIVE_BYTES'
  | 'ENCRYPTED_ARCHIVE_OBJECT_MISSING'
  | 'ENCRYPTED_ARCHIVE_CIPHERTEXT_MISMATCH'
  | 'ENCRYPTED_ARCHIVE_AUTHENTICATION_FAILED'
  | 'ENCRYPTED_ARCHIVE_PLAINTEXT_MISMATCH';

export class OfficialBulletinEncryptedArchiveError extends Error {
  constructor(
    readonly code: OfficialBulletinEncryptedArchiveErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OfficialBulletinEncryptedArchiveError';
  }
}

function assertPositiveSafeInteger(
  value: number,
  fieldName: string,
): asserts value is OfficialBulletinPersistedId {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new OfficialBulletinArchiveError(
      'INVALID_ARCHIVE_IDENTITY',
      `${fieldName} must be a positive safe integer.`,
    );
  }
}

export function buildOfficialBulletinArchiveStorageKey(identity: OfficialBulletinArchiveIdentity): string {
  assertPositiveSafeInteger(identity.schoolId, 'schoolId');
  assertPositiveSafeInteger(identity.officialBulletinId, 'officialBulletinId');
  assertPositiveSafeInteger(identity.versionId, 'versionId');
  assertPositiveSafeInteger(identity.versionNumber, 'versionNumber');
  assertPositiveSafeInteger(identity.issuanceId, 'issuanceId');
  if (!OFFICIAL_NUMBER_PATTERN.test(identity.officialNumber)) {
    throw new OfficialBulletinArchiveError(
      'INVALID_ARCHIVE_IDENTITY',
      'officialNumber must use the ETB-######### format.',
    );
  }
  assertPositiveSafeInteger(identity.copyNumber, 'copyNumber');
  if (
    typeof identity.idempotencyKey !== 'string'
    || !identity.idempotencyKey.trim()
    || identity.idempotencyKey !== identity.idempotencyKey.trim()
    || identity.idempotencyKey.length > 256
  ) {
    throw new OfficialBulletinArchiveError(
      'INVALID_ARCHIVE_IDENTITY',
      'idempotencyKey must be non-empty, trimmed, and at most 256 characters.',
    );
  }
  if (
    (identity.copyNumber === 1 && identity.copyKind !== 'first')
    || (identity.copyNumber > 1 && identity.copyKind !== 'duplicate')
  ) {
    throw new OfficialBulletinArchiveError(
      'INVALID_ARCHIVE_IDENTITY',
      'copyKind and copyNumber are inconsistent.',
    );
  }
  const idempotencyFingerprint = createHash('sha256')
    .update(identity.idempotencyKey, 'utf8')
    .digest('hex')
    .slice(0, 16);

  return [
    'official-bulletins',
    `schools/${identity.schoolId}`,
    `identities/${identity.officialBulletinId}-${identity.officialNumber}`,
    `versions/${identity.versionId}-${identity.versionNumber}`,
    `issuances/${identity.issuanceId}-${identity.copyKind}-${identity.copyNumber}-${idempotencyFingerprint}.pdf`,
  ].join('/');
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function assertPdfBytes(value: Uint8Array): Buffer {
  if (!(value instanceof Uint8Array) || value.byteLength === 0) {
    throw new OfficialBulletinArchiveError(
      'INVALID_PDF_BYTES',
      'The generated PDF must contain at least one byte.',
    );
  }
  return Buffer.from(value);
}

function assertExpectedSha256(value: string): void {
  if (!SHA256_PATTERN.test(value)) {
    throw new OfficialBulletinArchiveError(
      'INVALID_EXPECTED_HASH',
      'expectedSha256 must be a lowercase 64-character SHA-256 digest.',
    );
  }
}

function createAttestation(input: {
  readonly storageKey: string;
  readonly pdfBytes: Buffer;
  readonly writeDisposition: OfficialBulletinArchiveWriteDisposition;
  readonly verificationBasis: OfficialBulletinArchiveVerificationBasis;
}): OfficialBulletinArchiveAttestation {
  return {
    storageKey: input.storageKey,
    sha256: sha256(input.pdfBytes),
    sizeBytes: input.pdfBytes.byteLength,
    verifiedAt: new Date().toISOString(),
    writeDisposition: input.writeDisposition,
    verificationBasis: input.verificationBasis,
  };
}

export function createOfficialBulletinArchiveService(
  storage: OfficialBulletinArchiveStorage,
): OfficialBulletinArchiveService {
  return {
    prepareArchiveCommit(input) {
      const expectedBytes = assertPdfBytes(input.pdfBytes);
      return {
        storageKey: buildOfficialBulletinArchiveStorageKey(input),
        sha256: sha256(expectedBytes),
        sizeBytes: expectedBytes.byteLength,
        committedAt: new Date().toISOString(),
      };
    },
    async archivePdf(input) {
      const key = buildOfficialBulletinArchiveStorageKey(input);
      const expectedBytes = assertPdfBytes(input.pdfBytes);
      const expectedHash = sha256(expectedBytes);
      const writeDisposition = await storage.putIfAbsent(key, expectedBytes);
      const archivedBytes = await storage.read(key);

      if (archivedBytes === null) {
        throw new OfficialBulletinArchiveError(
          'ARCHIVE_READBACK_MISSING',
          'The PDF archive object was not available after the write attempt.',
        );
      }

      if (
        archivedBytes.byteLength !== expectedBytes.byteLength
        || sha256(archivedBytes) !== expectedHash
      ) {
        throw new OfficialBulletinArchiveError(
          'ARCHIVE_CONTENT_MISMATCH',
          'An object already exists for this issuance but its bytes do not match the generated PDF.',
        );
      }

      return createAttestation({
        storageKey: key,
        pdfBytes: archivedBytes,
        writeDisposition,
        verificationBasis: 'provided_pdf_bytes',
      });
    },

    async recoverPdf(input) {
      const key = buildOfficialBulletinArchiveStorageKey(input);
      if (input.expectedSha256 !== undefined) {
        assertExpectedSha256(input.expectedSha256);
      }
      const archivedBytes = await storage.read(key);
      if (archivedBytes === null) return null;

      const archivedHash = sha256(archivedBytes);
      if (
        input.expectedSha256 !== undefined
        && archivedHash !== input.expectedSha256
      ) {
        throw new OfficialBulletinArchiveError(
          'ARCHIVE_CONTENT_MISMATCH',
          'The archived PDF does not match the expected SHA-256 digest.',
        );
      }

      return {
        pdfBytes: Buffer.from(archivedBytes),
        attestation: createAttestation({
          storageKey: key,
          pdfBytes: archivedBytes,
          writeDisposition: 'already_present',
          verificationBasis: input.expectedSha256 === undefined
            ? 'stored_bytes_only'
            : 'expected_sha256',
        }),
      };
    },
  };
}

function getS3StatusCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('$metadata' in error)) {
    return undefined;
  }
  const metadata = error.$metadata;
  if (typeof metadata !== 'object' || metadata === null || !('httpStatusCode' in metadata)) {
    return undefined;
  }
  return typeof metadata.httpStatusCode === 'number' ? metadata.httpStatusCode : undefined;
}

function isMissingS3Object(error: unknown): boolean {
  return getS3StatusCode(error) === 404
    || (error instanceof Error && (error.name === 'NoSuchKey' || error.name === 'NotFound'));
}

export function createS3OfficialBulletinArchiveStorage(): OfficialBulletinArchiveStorage {
  const config = getFileStorageConfig();
  if (config.mode !== 's3' || !config.bucket) {
    throw new Error(
      'Official bulletin PDF archives require the configured S3-compatible FILE_STORAGE_PROVIDER and bucket.',
    );
  }
  const client = getS3Client();
  if (!client) {
    throw new Error('The configured S3-compatible archive storage is unavailable.');
  }

  return {
    async putIfAbsent(key, pdfBytes) {
      try {
        await client.send(new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: pdfBytes,
          ContentType: 'application/pdf',
          IfNoneMatch: '*',
        }));
        return 'created';
      } catch (error) {
        if (getS3StatusCode(error) === 412) return 'already_present';
        throw error;
      }
    },

    async read(key) {
      try {
        const result = await client.send(new GetObjectCommand({
          Bucket: config.bucket,
          Key: key,
        }));
        if (!result.Body) return null;
        return Buffer.from(await result.Body.transformToByteArray());
      } catch (error) {
        if (isMissingS3Object(error)) return null;
        throw error;
      }
    },
  };
}

const ARCHIVE_KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ARCHIVE_NONCE_PATTERN = /^[A-Za-z0-9_-]{16}$/;
const ARCHIVE_AUTH_TAG_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const ARCHIVE_PREPARATION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RENDER_ARCHIVE_AAD_DOMAIN = 'ecoletrack.official-bulletin.archive.render.v1';
const PDF_ARCHIVE_AAD_DOMAIN = 'ecoletrack.official-bulletin.archive.pdf.v1';

function decodeArchiveKey(keyId: string, value: unknown): Buffer {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new OfficialBulletinEncryptedArchiveError(
      'INVALID_ARCHIVE_ENCRYPTION_KEY',
      `Archive encryption key ${keyId} must be unpadded base64url.`,
    );
  }
  const key = Buffer.from(value, 'base64url');
  if (key.byteLength !== 32 || key.toString('base64url') !== value) {
    throw new OfficialBulletinEncryptedArchiveError(
      'INVALID_ARCHIVE_ENCRYPTION_KEY',
      `Archive encryption key ${keyId} must encode exactly 256 bits.`,
    );
  }
  return key;
}

function assertEncryptedArchiveIdentity(
  identity: OfficialBulletinEncryptedArchiveIdentity,
): void {
  const expectedStorageKey = identity.archiveKind === 'render_resources'
    && identity.preparationId !== null
    && identity.issuanceId === null
    && identity.officialBulletinId === null
    && identity.versionId === null
    ? `official-bulletins/render/${identity.preparationId}/${identity.encryptionKeyId}/${identity.nonce}.enc`
    : identity.archiveKind === 'pdf'
      && identity.preparationId === null
      && identity.issuanceId !== null
      && identity.officialBulletinId !== null
      && identity.versionId !== null
      ? `official-bulletins/pdf/${identity.issuanceId}/${identity.encryptionKeyId}/${identity.nonce}.enc`
      : null;
  if (
    !ARCHIVE_KEY_ID_PATTERN.test(identity.encryptionKeyId)
    || !ARCHIVE_NONCE_PATTERN.test(identity.nonce)
    || identity.aadVersion !== 1
    || expectedStorageKey === null
    || identity.storageKey !== expectedStorageKey
    || !Number.isSafeInteger(identity.schoolId)
    || identity.schoolId <= 0
    || (
      identity.preparationId !== null
      && !ARCHIVE_PREPARATION_ID_PATTERN.test(identity.preparationId)
    )
    || (
      identity.issuanceId !== null
      && (!Number.isSafeInteger(identity.issuanceId) || identity.issuanceId <= 0)
    )
    || (
      identity.officialBulletinId !== null
      && (!Number.isSafeInteger(identity.officialBulletinId) || identity.officialBulletinId <= 0)
    )
    || (
      identity.versionId !== null
      && (!Number.isSafeInteger(identity.versionId) || identity.versionId <= 0)
    )
  ) {
    throw new OfficialBulletinEncryptedArchiveError(
      'INVALID_ENCRYPTED_ARCHIVE_IDENTITY',
      'The encrypted archive identity does not match the 0163 key and nonce contract.',
    );
  }
}

function archiveAdditionalData(
  identity: OfficialBulletinEncryptedArchiveIdentity,
  plaintextSha256: string,
  plaintextSizeBytes: number,
): Buffer {
  const aad = identity.archiveKind === 'render_resources'
    ? {
      domain: RENDER_ARCHIVE_AAD_DOMAIN,
      encryptionKeyId: identity.encryptionKeyId,
      preparationId: identity.preparationId,
      renderPlainSha256: plaintextSha256,
      renderPlainSizeBytes: plaintextSizeBytes,
      schoolId: identity.schoolId,
    }
    : {
      domain: PDF_ARCHIVE_AAD_DOMAIN,
      encryptionKeyId: identity.encryptionKeyId,
      issuanceId: identity.issuanceId,
      officialBulletinId: identity.officialBulletinId,
      pdfSha256: plaintextSha256,
      pdfSizeBytes: plaintextSizeBytes,
      schoolId: identity.schoolId,
      versionId: identity.versionId,
    };
  return Buffer.from(JSON.stringify(aad), 'utf8');
}

function archiveDigest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function loadOfficialBulletinArchiveEncryptionService(
  storage: OfficialBulletinEncryptedArchiveStorage,
  environment: OfficialBulletinArchiveEncryptionEnvironment = process.env,
): OfficialBulletinEncryptedArchiveService {
  const activeKeyId = environment.OFFICIAL_BULLETIN_ARCHIVE_ENCRYPTION_ACTIVE_KEY_ID?.trim();
  if (!activeKeyId) {
    throw new OfficialBulletinEncryptedArchiveError(
      'MISSING_ARCHIVE_ENCRYPTION_KEY_ID',
      'OFFICIAL_BULLETIN_ARCHIVE_ENCRYPTION_ACTIVE_KEY_ID is required.',
    );
  }
  if (!ARCHIVE_KEY_ID_PATTERN.test(activeKeyId)) {
    throw new OfficialBulletinEncryptedArchiveError(
      'INVALID_ARCHIVE_ENCRYPTION_KEY',
      'OFFICIAL_BULLETIN_ARCHIVE_ENCRYPTION_ACTIVE_KEY_ID has an invalid format.',
    );
  }
  const serializedKeyring = environment.OFFICIAL_BULLETIN_ARCHIVE_ENCRYPTION_KEYS_JSON?.trim();
  if (!serializedKeyring) {
    throw new OfficialBulletinEncryptedArchiveError(
      'MISSING_ARCHIVE_ENCRYPTION_KEYRING',
      'OFFICIAL_BULLETIN_ARCHIVE_ENCRYPTION_KEYS_JSON is required for archive encryption and key rotation.',
    );
  }

  let parsedKeyring: unknown;
  try {
    parsedKeyring = JSON.parse(serializedKeyring);
  } catch {
    throw new OfficialBulletinEncryptedArchiveError(
      'INVALID_ARCHIVE_ENCRYPTION_KEYRING',
      'OFFICIAL_BULLETIN_ARCHIVE_ENCRYPTION_KEYS_JSON must be valid JSON.',
    );
  }
  if (
    parsedKeyring === null
    || typeof parsedKeyring !== 'object'
    || Array.isArray(parsedKeyring)
  ) {
    throw new OfficialBulletinEncryptedArchiveError(
      'INVALID_ARCHIVE_ENCRYPTION_KEYRING',
      'The archive encryption keyring must be an object keyed by key ID.',
    );
  }

  const keys = new Map<string, Buffer>();
  for (const [keyId, keyValue] of Object.entries(parsedKeyring)) {
    if (!ARCHIVE_KEY_ID_PATTERN.test(keyId)) {
      throw new OfficialBulletinEncryptedArchiveError(
        'INVALID_ARCHIVE_ENCRYPTION_KEYRING',
        'The archive encryption keyring contains an invalid key ID.',
      );
    }
    keys.set(keyId, decodeArchiveKey(keyId, keyValue));
  }
  if (keys.size === 0 || !keys.has(activeKeyId)) {
    throw new OfficialBulletinEncryptedArchiveError(
      'UNKNOWN_ARCHIVE_ENCRYPTION_KEY',
      'The active archive encryption key ID is absent from the configured keyring.',
    );
  }
  const activeKey = keys.get(activeKeyId)!;

  const decryptAndVerify = (
    metadata: OfficialBulletinEncryptedArchiveMetadata,
    ciphertext: Buffer,
  ): Buffer => {
    assertEncryptedArchiveIdentity(metadata);
    if (
      !SHA256_PATTERN.test(metadata.plaintextSha256)
      || !SHA256_PATTERN.test(metadata.ciphertextSha256)
      || !Number.isSafeInteger(metadata.plaintextSizeBytes)
      || metadata.plaintextSizeBytes <= 0
      || !Number.isSafeInteger(metadata.ciphertextSizeBytes)
      || metadata.ciphertextSizeBytes <= 0
      || !ARCHIVE_AUTH_TAG_PATTERN.test(metadata.authTag)
      || ciphertext.byteLength !== metadata.ciphertextSizeBytes
      || archiveDigest(ciphertext) !== metadata.ciphertextSha256
    ) {
      throw new OfficialBulletinEncryptedArchiveError(
        'ENCRYPTED_ARCHIVE_CIPHERTEXT_MISMATCH',
        'The archived ciphertext does not match its persisted hash and size.',
      );
    }
    const key = keys.get(metadata.encryptionKeyId);
    if (!key) {
      throw new OfficialBulletinEncryptedArchiveError(
        'UNKNOWN_ARCHIVE_ENCRYPTION_KEY',
        `Archive decryption key ID ${metadata.encryptionKeyId} is unavailable.`,
      );
    }

    let plaintext: Buffer;
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(metadata.nonce, 'base64url'),
        { authTagLength: 16 },
      );
      decipher.setAAD(archiveAdditionalData(
        metadata,
        metadata.plaintextSha256,
        metadata.plaintextSizeBytes,
      ));
      decipher.setAuthTag(Buffer.from(metadata.authTag, 'base64url'));
      plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new OfficialBulletinEncryptedArchiveError(
        'ENCRYPTED_ARCHIVE_AUTHENTICATION_FAILED',
        'The encrypted archive failed AES-256-GCM authentication.',
      );
    }

    if (
      plaintext.byteLength !== metadata.plaintextSizeBytes
      || archiveDigest(plaintext) !== metadata.plaintextSha256
    ) {
      throw new OfficialBulletinEncryptedArchiveError(
        'ENCRYPTED_ARCHIVE_PLAINTEXT_MISMATCH',
        'The decrypted archive does not match its persisted plaintext hash and size.',
      );
    }
    return plaintext;
  };

  const recoverAndVerify = async (
    metadata: OfficialBulletinEncryptedArchiveMetadata,
    onSubstage?: (substage: OfficialBulletinEncryptedArchiveDiagnosticSubstage) => void,
  ): Promise<{
    readonly plaintext: Buffer;
    readonly ciphertext: Buffer;
    readonly verification: OfficialBulletinEncryptedArchiveRecoveryVerification;
  }> => {
    onSubstage?.('archive_object_readback');
    const ciphertext = await storage.read(metadata.storageKey);
    if (ciphertext === null) {
      throw new OfficialBulletinEncryptedArchiveError(
        'ENCRYPTED_ARCHIVE_OBJECT_MISSING',
        'The encrypted archive object is not present in the configured archive storage.',
      );
    }
    onSubstage?.('archive_object_decrypt_verify');
    const plaintext = decryptAndVerify(metadata, ciphertext);
    return {
      plaintext,
      ciphertext: Buffer.from(ciphertext),
      verification: {
        archiveKind: metadata.archiveKind,
        storageKey: metadata.storageKey,
        plaintextSha256: metadata.plaintextSha256,
        plaintextSizeBytes: metadata.plaintextSizeBytes,
        ciphertextSha256: metadata.ciphertextSha256,
        ciphertextSizeBytes: metadata.ciphertextSizeBytes,
        encryptionKeyId: metadata.encryptionKeyId,
        nonce: metadata.nonce,
        authTag: metadata.authTag,
        aadVersion: metadata.aadVersion,
        verifiedAt: new Date().toISOString(),
        verificationBasis: 'readback_and_decryption',
      },
    };
  };

  return {
    createReservation(input) {
      if (
        input.archiveKind === 'render_resources'
          ? !ARCHIVE_PREPARATION_ID_PATTERN.test(input.preparationId)
            || !Number.isSafeInteger(input.schoolId)
            || input.schoolId <= 0
          : !Number.isSafeInteger(input.issuanceId)
            || input.issuanceId <= 0
            || !Number.isSafeInteger(input.schoolId)
            || input.schoolId <= 0
            || !Number.isSafeInteger(input.officialBulletinId)
            || input.officialBulletinId <= 0
            || !Number.isSafeInteger(input.versionId)
            || input.versionId <= 0
      ) {
        throw new OfficialBulletinEncryptedArchiveError(
          'INVALID_ENCRYPTED_ARCHIVE_IDENTITY',
          'A valid preparation ID or issuance ID is required for an archive nonce reservation.',
        );
      }
      const nonce = randomBytes(12).toString('base64url');
      const storageKey = input.archiveKind === 'render_resources'
        ? `official-bulletins/render/${input.preparationId}/${activeKeyId}/${nonce}.enc`
        : `official-bulletins/pdf/${input.issuanceId}/${activeKeyId}/${nonce}.enc`;
      const reservation: OfficialBulletinEncryptedArchiveReservation = {
        archiveKind: input.archiveKind,
        preparationId: input.archiveKind === 'render_resources' ? input.preparationId : null,
        issuanceId: input.archiveKind === 'pdf' ? input.issuanceId : null,
        schoolId: input.schoolId,
        officialBulletinId: input.archiveKind === 'pdf' ? input.officialBulletinId : null,
        versionId: input.archiveKind === 'pdf' ? input.versionId : null,
        encryptionKeyId: activeKeyId,
        nonce,
        storageKey,
        aadVersion: 1,
      };
      assertEncryptedArchiveIdentity(reservation);
      return reservation;
    },
    encrypt({ reservation, plaintext }) {
      assertEncryptedArchiveIdentity(reservation);
      if (
        reservation.encryptionKeyId !== activeKeyId
        || !(plaintext instanceof Uint8Array)
        || plaintext.byteLength === 0
      ) {
        throw new OfficialBulletinEncryptedArchiveError(
          'INVALID_ENCRYPTED_ARCHIVE_BYTES',
          'Encryption requires non-empty bytes and a reservation for the active encryption key.',
        );
      }
      const cipher = createCipheriv(
        'aes-256-gcm',
        activeKey,
        Buffer.from(reservation.nonce, 'base64url'),
        { authTagLength: 16 },
      );
      const plaintextSha256 = archiveDigest(plaintext);
      const plaintextSizeBytes = plaintext.byteLength;
      cipher.setAAD(archiveAdditionalData(
        reservation,
        plaintextSha256,
        plaintextSizeBytes,
      ));
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const metadata: OfficialBulletinEncryptedArchiveMetadata = {
        ...reservation,
        plaintextSha256,
        plaintextSizeBytes,
        ciphertextSha256: archiveDigest(ciphertext),
        ciphertextSizeBytes: ciphertext.byteLength,
        authTag: cipher.getAuthTag().toString('base64url'),
      };
      return { ...metadata, ciphertext };
    },
    async archiveAndVerify(envelope, onSubstage) {
      onSubstage?.('archive_object_write');
      const writeDisposition = await storage.putIfAbsent(envelope.storageKey, envelope.ciphertext);
      onSubstage?.('archive_object_readback');
      const archivedCiphertext = await storage.read(envelope.storageKey);
      if (archivedCiphertext === null) {
        throw new OfficialBulletinEncryptedArchiveError(
          'ENCRYPTED_ARCHIVE_OBJECT_MISSING',
          'The encrypted archive object was not available after the write attempt.',
        );
      }
      onSubstage?.('archive_object_decrypt_verify');
      decryptAndVerify(envelope, archivedCiphertext);
      return {
        archiveKind: envelope.archiveKind,
        storageKey: envelope.storageKey,
        plaintextSha256: envelope.plaintextSha256,
        plaintextSizeBytes: envelope.plaintextSizeBytes,
        ciphertextSha256: envelope.ciphertextSha256,
        ciphertextSizeBytes: envelope.ciphertextSizeBytes,
        encryptionKeyId: envelope.encryptionKeyId,
        nonce: envelope.nonce,
        authTag: envelope.authTag,
        aadVersion: 1,
        verifiedAt: new Date().toISOString(),
        writeDisposition,
        verificationBasis: 'readback_and_decryption',
      };
    },
    recoverAndVerify,
    async recover(metadata) {
      return (await recoverAndVerify(metadata)).plaintext;
    },
  };
}

export function createS3OfficialBulletinEncryptedArchiveStorage():
  OfficialBulletinEncryptedArchiveStorage {
  const config = getFileStorageConfig();
  if (config.mode !== 's3' || !config.bucket) {
    throw new Error(
      'Official bulletin encrypted archives require FILE_STORAGE_PROVIDER=s3 and S3_BUCKET.',
    );
  }
  const client = getS3Client();
  if (!client) {
    throw new Error('Configured S3-compatible archive storage is unavailable.');
  }

  return {
    async putIfAbsent(key, bytes) {
      try {
        await client.send(new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: bytes,
          ContentType: 'application/octet-stream',
          IfNoneMatch: '*',
        }));
        return 'created';
      } catch (error) {
        if (getS3StatusCode(error) === 412) return 'already_present';
        throw error;
      }
    },
    async read(key) {
      try {
        const result = await client.send(new GetObjectCommand({
          Bucket: config.bucket,
          Key: key,
        }));
        if (!result.Body) return null;
        return Buffer.from(await result.Body.transformToByteArray());
      } catch (error) {
        if (isMissingS3Object(error)) return null;
        throw error;
      }
    },
  };
}

const LOCAL_ENCRYPTED_ARCHIVE_KEY_PATTERN =
  /^official-bulletins\/(?:render\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|pdf\/[1-9][0-9]*)\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/[A-Za-z0-9_-]{16}\.enc$/;
const LOCAL_DATABASE_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const DEPLOYMENT_MARKERS = [
  'RENDER',
  'VERCEL',
  'FLY_APP_NAME',
  'DYNO',
  'K_SERVICE',
  'RAILWAY_ENVIRONMENT_NAME',
  'AWS_EXECUTION_ENV',
] as const;

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

export function isLocalOfficialArchiveEnvironmentAllowed(
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  const databaseHost = (environment.SQL_HOST ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const databaseName = (environment.SQL_DB_NAME ?? '').trim();
  const deploymentEnvironments = [
    environment.APP_ENV,
    environment.DEPLOYMENT_ENV,
  ].map((value) => (value ?? '').trim().toLowerCase());
  return environment.NODE_ENV === 'development'
    && LOCAL_DATABASE_HOSTS.has(databaseHost)
    && Boolean(databaseName)
    && !/prod|stag/i.test(databaseName)
    && deploymentEnvironments.every((value) => !/prod|stag/i.test(value))
    && DEPLOYMENT_MARKERS.every((marker) => !environment[marker]?.trim());
}

function resolveLocalArchiveFile(rootDirectory: string, key: string): string {
  if (!LOCAL_ENCRYPTED_ARCHIVE_KEY_PATTERN.test(key)) {
    throw new Error('The official bulletin archive storage key is invalid.');
  }
  const root = path.resolve(rootDirectory);
  const file = path.resolve(root, ...key.split('/'));
  if (!file.startsWith(`${root}${path.sep}`)) {
    throw new Error('The official bulletin archive storage key escapes its local directory.');
  }
  return file;
}

async function ensureLocalArchiveDirectoryTree(rootDirectory: string, targetDirectory: string): Promise<void> {
  await fs.mkdir(rootDirectory, { recursive: true, mode: 0o700 });
  const rootStat = await fs.lstat(rootDirectory);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('The local official bulletin archive root must be a real directory.');
  }

  const relativeDirectory = path.relative(rootDirectory, targetDirectory);
  let currentDirectory = rootDirectory;
  for (const segment of relativeDirectory.split(path.sep).filter(Boolean)) {
    currentDirectory = path.join(currentDirectory, segment);
    try {
      await fs.mkdir(currentDirectory, { mode: 0o700 });
    } catch (error) {
      if (!isNodeError(error) || error.code !== 'EEXIST') throw error;
    }
    const directoryStat = await fs.lstat(currentDirectory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
      throw new Error('A local official bulletin archive path component is not a real directory.');
    }
  }
}

export function createLocalOfficialBulletinEncryptedArchiveStorage(
  rootDirectory = path.resolve(process.cwd(), 'local-official-bulletin-archives'),
): OfficialBulletinEncryptedArchiveStorage {
  if (!isLocalOfficialArchiveEnvironmentAllowed(process.env)) {
    throw new Error(
      'Local official bulletin archives require NODE_ENV=development and a loopback PostgreSQL database outside staging and production.',
    );
  }
  const root = path.resolve(rootDirectory);

  return {
    async putIfAbsent(key, bytes) {
      const file = resolveLocalArchiveFile(root, key);
      await ensureLocalArchiveDirectoryTree(root, path.dirname(file));

      let handle;
      try {
        handle = await fs.open(file, 'wx', 0o600);
      } catch (error) {
        if (isNodeError(error) && error.code === 'EEXIST') return 'already_present';
        throw error;
      }

      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      return 'created';
    },
    async read(key) {
      const file = resolveLocalArchiveFile(root, key);
      try {
        const fileStat = await fs.lstat(file);
        if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
          throw new Error('A local official bulletin archive must be a regular file.');
        }
        return await fs.readFile(file);
      } catch (error) {
        if (isNodeError(error) && error.code === 'ENOENT') return null;
        throw error;
      }
    },
  };
}

export function createConfiguredOfficialBulletinEncryptedArchiveStorage():
  OfficialBulletinEncryptedArchiveStorage {
  const mode = process.env.OFFICIAL_BULLETIN_ARCHIVE_STORAGE?.trim().toLowerCase() ?? 's3';
  if (mode === 'local') return createLocalOfficialBulletinEncryptedArchiveStorage();
  if (mode === 's3') return createS3OfficialBulletinEncryptedArchiveStorage();
  throw new Error('OFFICIAL_BULLETIN_ARCHIVE_STORAGE must be either "local" or "s3".');
}
