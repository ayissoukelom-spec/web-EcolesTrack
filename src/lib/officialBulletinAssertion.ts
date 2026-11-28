import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AccessJwtClaims } from '../server/accessJwtContract.ts';
import type { VerifiedAccessContext } from '../server/verifiedAccessContext.ts';

export type OfficialBulletinAssertionOperation =
  | 'reserve'
  | 'commit_archive'
  | 'record_archive_proof'
  | 'block'
  | 'complete'
  | 'fail'
  | 'resume'
  | 'rectify'
  | 'revoke';

export interface OfficialBulletinAssertionKeyringEnvironment {
  readonly OFFICIAL_BULLETIN_ASSERTION_ACTIVE_KEY_ID?: string;
  readonly OFFICIAL_BULLETIN_ASSERTION_KEYS_JSON?: string;
}

export interface OfficialBulletinAssertionIdentity {
  readonly userId: number;
  readonly sessionId: string;
  readonly contextVersion: number;
  readonly membershipId: number | null;
  readonly schoolId: number | null;
  readonly effectiveRole: 'school_admin' | 'super_admin';
}

export interface OfficialBulletinAssertionPayload extends OfficialBulletinAssertionIdentity {
  readonly v: 1;
  readonly keyId: string;
  readonly operation: OfficialBulletinAssertionOperation;
  readonly versionId: number | null;
  readonly issuanceId: number | null;
  readonly idempotencyKey: string | null;
  readonly targetSchoolId: number | null;
  readonly copyNumber: number | null;
  readonly copyKind: 'first' | 'duplicate' | null;
  readonly archiveCommitSha256: string | null;
  readonly archiveCommitStorageKey: string | null;
  readonly archiveCommitSizeBytes: number | null;
  readonly archiveProofSha256: string | null;
  readonly archiveProofStorageKey: string | null;
  readonly archiveProofSizeBytes: number | null;
  readonly archiveProofVerifiedAt: string | null;
  readonly archiveProofVerificationBasis: 'provided_pdf_bytes' | 'expected_sha256' | null;
  readonly archiveProofWriteDisposition: 'created' | 'already_present' | null;
  readonly pdfSha256: string | null;
  readonly pdfStorageKey: string | null;
  readonly reason: string | null;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly assertionId: string;
}

export type OfficialBulletinAssertionV2Operation =
  | 'reserve_preparation'
  | 'prepare_version'
  | 'render_archive_commit'
  | 'render_archive_proof'
  | 'reserve_archive_nonce'
  | 'close_preparation'
  | 'commit_archive_envelope'
  | 'prove_archive_envelope'
  | 'read_version'
  | 'read_history'
  | 'read_preparation_recovery'
  | 'read_issuance_recovery'
  | 'reserve_official_bulletin_operation';

export interface OfficialBulletinAssertionV2Fields {
  readonly aadVersion: number | null;
  readonly archiveKind: string | null;
  readonly authTag: string | null;
  readonly cipherSha256: string | null;
  readonly cipherSizeBytes: number | null;
  readonly closureReasonCode: string | null;
  readonly encryptionKeyId: string | null;
  readonly idempotencyKey: string | null;
  readonly issuanceId: number | null;
  readonly manifestKeyId: string | null;
  readonly manifestSha256: string | null;
  readonly nonce: string | null;
  readonly officialBulletinId: number | null;
  readonly officialNumber: string | null;
  readonly pdfSha256: string | null;
  readonly pdfSizeBytes: number | null;
  readonly preparationId: string | null;
  readonly preparationKey: string | null;
  readonly previousManifestSha256: string | null;
  readonly renderAuthTag: string | null;
  readonly renderCipherSha256: string | null;
  readonly renderCipherSizeBytes: number | null;
  readonly renderEncryptionKeyId: string | null;
  readonly renderNonce: string | null;
  readonly renderPlainSha256: string | null;
  readonly renderPlainSizeBytes: number | null;
  readonly renderStorageKey: string | null;
  readonly requestSha256: string | null;
  readonly previousAcademicFingerprintSha256: string | null;
  readonly legacyRequestSha256: string | null;
  readonly signature: string | null;
  readonly snapshotSha256: string | null;
  readonly storageKey: string | null;
  readonly studentId: number | null;
  readonly targetSchoolId: number | null;
  readonly academicYearId: number | null;
  readonly termId: number | null;
  readonly tokenEnvelopeSha256: string | null;
  readonly verificationTokenHash: string | null;
  readonly versionId: number | null;
  readonly versionNumber: number | null;
  readonly writeDisposition: string | null;
}

export interface OfficialBulletinAssertionV2Payload
  extends OfficialBulletinAssertionIdentity, OfficialBulletinAssertionV2Fields {
  readonly v: 2;
  readonly keyId: string;
  readonly operation: OfficialBulletinAssertionV2Operation;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly assertionId: string;
}

export interface OfficialBulletinAssertionV2 {
  readonly payload: OfficialBulletinAssertionV2Payload;
  readonly signature: string;
  readonly encoded: string;
}

export interface OfficialBulletinAssertionV2Input extends OfficialBulletinAssertionIdentity {
  readonly operation: OfficialBulletinAssertionV2Operation;
  readonly fields?: Partial<OfficialBulletinAssertionV2Fields>;
  readonly issuedAt?: number;
}

export interface OfficialBulletinAssertion {
  readonly payload: OfficialBulletinAssertionPayload;
  readonly signature: string;
  readonly encoded: string;
}

export interface OfficialBulletinAssertionAntiReplayRecord {
  readonly assertionId: string;
  readonly keyId: string;
  readonly userId: number;
  readonly operation: OfficialBulletinAssertionOperation;
  readonly issuanceId: number | null;
  readonly consumedAt: string;
}

export type OfficialBulletinAssertionErrorCode =
  | 'MISSING_ASSERTION_KEY_ID'
  | 'MISSING_ASSERTION_KEYRING'
  | 'INVALID_ASSERTION_KEYRING'
  | 'INVALID_ASSERTION_KEY'
  | 'UNKNOWN_ASSERTION_KEY'
  | 'INVALID_ASSERTION_CONTEXT'
  | 'INVALID_ASSERTION'
  | 'ASSERTION_EXPIRED';

export class OfficialBulletinAssertionError extends Error {
  constructor(
    readonly code: OfficialBulletinAssertionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OfficialBulletinAssertionError';
  }
}

const ASSERTION_TTL_SECONDS = 60;
const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ASSERTION_ID_PATTERN = /^[0-9a-f]{32}$/;
const ASSERTION_KEY_BYTES = 32;
const SIGNATURE_PATTERN = /^[0-9a-f]{64}$/;
const PREPARATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const V2_DOMAIN = 'ecoletrack.official-bulletin.assertion.v2\n';
const V2_OPERATIONS: readonly OfficialBulletinAssertionV2Operation[] = [
  'reserve_preparation',
  'prepare_version',
  'render_archive_commit',
  'render_archive_proof',
  'reserve_archive_nonce',
  'close_preparation',
  'commit_archive_envelope',
  'prove_archive_envelope',
  'read_version',
  'read_history',
  'read_preparation_recovery',
  'read_issuance_recovery',
  'reserve_official_bulletin_operation',
];
const V2_HASH_FIELDS: readonly (keyof OfficialBulletinAssertionV2Fields)[] = [
  'cipherSha256',
  'manifestSha256',
  'previousManifestSha256',
  'previousAcademicFingerprintSha256',
  'legacyRequestSha256',
  'pdfSha256',
  'renderCipherSha256',
  'renderPlainSha256',
  'requestSha256',
  'snapshotSha256',
  'tokenEnvelopeSha256',
  'verificationTokenHash',
];

function assertPostgresCompatibleString(value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit === 0) {
      throw new OfficialBulletinAssertionError(
        'INVALID_ASSERTION',
        'Assertion strings cannot contain U+0000.',
      );
    }
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const nextCodeUnit = value.charCodeAt(index + 1);
      if (nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff) {
        index += 1;
        continue;
      }
      throw new OfficialBulletinAssertionError(
        'INVALID_ASSERTION',
        'Assertion strings cannot contain unpaired UTF-16 surrogates.',
      );
    }
    if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      throw new OfficialBulletinAssertionError(
        'INVALID_ASSERTION',
        'Assertion strings cannot contain unpaired UTF-16 surrogates.',
      );
    }
  }
}

function canonicalJson(value: unknown): string {
  if (typeof value === 'string') {
    assertPostgresCompatibleString(value);
    return JSON.stringify(value);
  }
  if (value === null || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new OfficialBulletinAssertionError(
      'INVALID_ASSERTION',
      'Assertion payload numbers must be safe integers.',
    );
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    for (const key of keys) assertPostgresCompatibleString(key);
    return `{${keys.sort().map((key) =>
      `${JSON.stringify(key)}:${canonicalJson(record[key])}`,
    ).join(',')}}`;
  }
  throw new OfficialBulletinAssertionError('INVALID_ASSERTION', 'Assertion payload contains a non-JSON value.');
}

function decodeKey(encoded: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw new OfficialBulletinAssertionError('INVALID_ASSERTION_KEY', 'Assertion key must use unpadded base64url.');
  }
  const canonical = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padding = canonical.length % 4 === 0 ? '' : '='.repeat(4 - (canonical.length % 4));
  const bytes = Buffer.from(`${canonical}${padding}`, 'base64');
  if (
    bytes.byteLength !== ASSERTION_KEY_BYTES
    || bytes.toString('base64url') !== encoded
  ) {
    throw new OfficialBulletinAssertionError(
      'INVALID_ASSERTION_KEY',
      'Assertion key must encode exactly 32 bytes.',
    );
  }
  return bytes;
}

export interface OfficialBulletinAssertionKeyring {
  readonly create: (payload: Omit<OfficialBulletinAssertionPayload,
    'v'
    | 'keyId'
    | 'issuedAt'
    | 'expiresAt'
    | 'assertionId'
    | 'targetSchoolId'
    | 'copyNumber'
    | 'copyKind'
    | 'archiveCommitSha256'
    | 'archiveCommitStorageKey'
    | 'archiveCommitSizeBytes'
    | 'archiveProofSha256'
    | 'archiveProofStorageKey'
    | 'archiveProofSizeBytes'
    | 'archiveProofVerifiedAt'
    | 'archiveProofVerificationBasis'
    | 'archiveProofWriteDisposition'
    | 'pdfSha256'
    | 'pdfStorageKey'
    | 'reason'
  > & Partial<Pick<OfficialBulletinAssertionPayload,
    'targetSchoolId'
    | 'copyNumber'
    | 'copyKind'
    | 'archiveCommitSha256'
    | 'archiveCommitStorageKey'
    | 'archiveCommitSizeBytes'
    | 'archiveProofSha256'
    | 'archiveProofStorageKey'
    | 'archiveProofSizeBytes'
    | 'archiveProofVerifiedAt'
    | 'archiveProofVerificationBasis'
    | 'archiveProofWriteDisposition'
    | 'pdfSha256'
    | 'pdfStorageKey'
    | 'reason'
  >> & {
    readonly issuedAt?: number;
  }) => OfficialBulletinAssertion;
  readonly createV2: (input: OfficialBulletinAssertionV2Input) => OfficialBulletinAssertionV2;
  readonly verify: (encoded: string) => OfficialBulletinAssertionPayload;
}

export function loadOfficialBulletinAssertionKeyring(
  environment: OfficialBulletinAssertionKeyringEnvironment = process.env,
  nowEpochSeconds: () => number = () => Math.floor(Date.now() / 1000),
): OfficialBulletinAssertionKeyring {
  const activeKeyId = environment.OFFICIAL_BULLETIN_ASSERTION_ACTIVE_KEY_ID?.trim();
  if (!activeKeyId) {
    throw new OfficialBulletinAssertionError(
      'MISSING_ASSERTION_KEY_ID',
      'A dedicated official bulletin assertion key ID is required.',
    );
  }
  if (!KEY_ID_PATTERN.test(activeKeyId)) {
    throw new OfficialBulletinAssertionError('INVALID_ASSERTION_KEY', 'The official assertion key ID is invalid.');
  }
  const serialized = environment.OFFICIAL_BULLETIN_ASSERTION_KEYS_JSON?.trim();
  if (!serialized) {
    throw new OfficialBulletinAssertionError(
      'MISSING_ASSERTION_KEYRING',
      'A dedicated official bulletin assertion keyring is required.',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw new OfficialBulletinAssertionError(
      'INVALID_ASSERTION_KEYRING',
      'The official assertion keyring is not valid JSON.',
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OfficialBulletinAssertionError(
      'INVALID_ASSERTION_KEYRING',
      'The official assertion keyring must be a JSON object.',
    );
  }
  const keyring = parsed as Record<string, unknown>;
  const encodedActiveKey = keyring[activeKeyId];
  if (typeof encodedActiveKey !== 'string') {
    throw new OfficialBulletinAssertionError(
      'UNKNOWN_ASSERTION_KEY',
      'The active official assertion key ID is absent from the keyring.',
    );
  }
  const activeKey = decodeKey(encodedActiveKey);

  const sign = (payload: OfficialBulletinAssertionPayload): string => {
    const payloadJson = canonicalJson(payload);
    return createHmac('sha256', activeKey).update(payloadJson, 'utf8').digest('hex');
  };
  const signV2 = (payload: OfficialBulletinAssertionV2Payload): string => {
    const payloadJson = canonicalJson(payload);
    return createHmac('sha256', activeKey)
      .update(`${V2_DOMAIN}${payloadJson}`, 'utf8')
      .digest('hex');
  };

  return {
    create(input) {
      const now = nowEpochSeconds();
      const assertionId = randomBytes(16).toString('hex');
      if (
        !Number.isSafeInteger(input.userId)
        || input.userId <= 0
        || typeof input.sessionId !== 'string'
        || input.sessionId.length === 0
        || !Number.isSafeInteger(input.contextVersion)
        || input.contextVersion < 0
        || (
          input.membershipId !== null
          && (!Number.isSafeInteger(input.membershipId) || input.membershipId <= 0)
        )
        || (
          input.schoolId !== null
          && (!Number.isSafeInteger(input.schoolId) || input.schoolId <= 0)
        )
        || (input.versionId !== null && (!Number.isSafeInteger(input.versionId) || input.versionId <= 0))
        || (input.issuanceId !== null && (!Number.isSafeInteger(input.issuanceId) || input.issuanceId <= 0))
        || (
          input.idempotencyKey !== null
          && (
            typeof input.idempotencyKey !== 'string'
            || !input.idempotencyKey.trim()
            || input.idempotencyKey !== input.idempotencyKey.trim()
            || input.idempotencyKey.length > 256
          )
        )
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The assertion identity or reservation fields are invalid.',
        );
      }
      if (
        input.effectiveRole === 'school_admin'
          ? (input.membershipId === null || input.schoolId === null)
          : (input.effectiveRole !== 'super_admin' || input.membershipId !== null || input.schoolId !== null)
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The assertion role is inconsistent with its institution and membership.',
        );
      }
      if (
        input.effectiveRole === 'school_admin'
        && input.targetSchoolId != null
        && input.targetSchoolId !== input.schoolId
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The school-admin assertion target does not match the authenticated school context.',
        );
      }
      if (
        input.copyNumber != null
        && input.copyKind != null
        && (
          (input.copyNumber === 1 && input.copyKind !== 'first')
          || (input.copyNumber > 1 && input.copyKind !== 'duplicate')
        )
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The assertion copy number and copy kind are inconsistent.',
        );
      }
      if (
        input.targetSchoolId !== undefined
        && input.targetSchoolId !== null
        && (!Number.isSafeInteger(input.targetSchoolId) || input.targetSchoolId <= 0)
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The targeted official bulletin school ID is invalid.',
        );
      }
      if (
        input.copyNumber !== undefined
        && input.copyNumber !== null
        && (!Number.isSafeInteger(input.copyNumber) || input.copyNumber <= 0)
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The official copy number is invalid.',
        );
      }
      if (
        input.archiveCommitSha256 !== undefined
        && input.archiveCommitSha256 !== null
        && !/^[0-9a-f]{64}$/.test(input.archiveCommitSha256)
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The archive commitment SHA-256 is invalid.',
        );
      }
      if (
        input.archiveProofSha256 !== undefined
        && input.archiveProofSha256 !== null
        && !/^[0-9a-f]{64}$/.test(input.archiveProofSha256)
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The archive proof SHA-256 is invalid.',
        );
      }
      if (
        input.pdfSha256 !== undefined
        && input.pdfSha256 !== null
        && !/^[0-9a-f]{64}$/.test(input.pdfSha256)
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The final PDF SHA-256 is invalid.',
        );
      }
      const issuedAt = input.issuedAt ?? now;
      if (
        !Number.isSafeInteger(issuedAt)
        || issuedAt < 0
        || issuedAt > now
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The assertion issue time is invalid.',
        );
      }
      const payload: OfficialBulletinAssertionPayload = {
        v: 1,
        keyId: activeKeyId,
        userId: input.userId,
        sessionId: input.sessionId,
        contextVersion: input.contextVersion,
        membershipId: input.membershipId,
        schoolId: input.schoolId,
        effectiveRole: input.effectiveRole,
        operation: input.operation,
        versionId: input.versionId,
        issuanceId: input.issuanceId,
        idempotencyKey: input.idempotencyKey,
        issuedAt: input.issuedAt ?? now,
        expiresAt: (input.issuedAt ?? now) + ASSERTION_TTL_SECONDS,
        assertionId,
        targetSchoolId: input.targetSchoolId ?? null,
        copyNumber: input.copyNumber ?? null,
        copyKind: input.copyKind ?? null,
        archiveCommitSha256: input.archiveCommitSha256 ?? null,
        archiveCommitStorageKey: input.archiveCommitStorageKey ?? null,
        archiveCommitSizeBytes: input.archiveCommitSizeBytes ?? null,
        archiveProofSha256: input.archiveProofSha256 ?? null,
        archiveProofStorageKey: input.archiveProofStorageKey ?? null,
        archiveProofSizeBytes: input.archiveProofSizeBytes ?? null,
        archiveProofVerifiedAt: input.archiveProofVerifiedAt ?? null,
        archiveProofVerificationBasis: input.archiveProofVerificationBasis ?? null,
        archiveProofWriteDisposition: input.archiveProofWriteDisposition ?? null,
        pdfSha256: input.pdfSha256 ?? null,
        pdfStorageKey: input.pdfStorageKey ?? null,
        reason: input.reason ?? null,
      };
      if (!ASSERTION_ID_PATTERN.test(assertionId)) {
        throw new OfficialBulletinAssertionError('INVALID_ASSERTION', 'Assertion ID generation failed.');
      }
      const signature = sign(payload);
      return {
        payload,
        signature,
        encoded: Buffer.from(`${canonicalJson(payload)}.${signature}`, 'utf8').toString('base64url'),
      };
    },
    createV2(input) {
      const now = nowEpochSeconds();
      const issuedAt = input.issuedAt ?? now;
      const assertionId = randomBytes(16).toString('hex');
      if (
        !V2_OPERATIONS.includes(input.operation)
        || !Number.isSafeInteger(input.userId)
        || input.userId <= 0
        || typeof input.sessionId !== 'string'
        || input.sessionId.length === 0
        || !Number.isSafeInteger(input.contextVersion)
        || input.contextVersion < 0
        || (
          input.membershipId !== null
          && (!Number.isSafeInteger(input.membershipId) || input.membershipId <= 0)
        )
        || (
          input.schoolId !== null
          && (!Number.isSafeInteger(input.schoolId) || input.schoolId <= 0)
        )
        || (
          input.effectiveRole === 'school_admin'
            ? (input.membershipId === null || input.schoolId === null)
            : (input.effectiveRole !== 'super_admin'
              || input.membershipId !== null
              || input.schoolId !== null)
        )
        || (
          input.effectiveRole === 'school_admin'
          && input.fields?.targetSchoolId != null
          && input.fields.targetSchoolId !== input.schoolId
        )
        || !Number.isSafeInteger(issuedAt)
        || issuedAt < 0
        || issuedAt > now
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The v2 assertion identity, role, or lifetime is invalid.',
        );
      }

      const fields = input.fields ?? {};
      if (
        input.operation !== 'reserve_official_bulletin_operation'
        && (
          fields.previousAcademicFingerprintSha256 != null
          || fields.legacyRequestSha256 != null
        )
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'Academic snapshot fingerprints are only valid for automatic reservation assertions.',
        );
      }
      if (input.operation === 'read_preparation_recovery') {
        if (
          typeof fields.preparationId !== 'string'
          || !PREPARATION_ID_PATTERN.test(fields.preparationId)
          || typeof fields.preparationKey !== 'string'
          || fields.preparationKey.length === 0
          || fields.preparationKey !== fields.preparationKey.trim()
          || fields.preparationKey.length > 256
          || fields.targetSchoolId == null
          || !Number.isSafeInteger(fields.targetSchoolId)
          || fields.targetSchoolId <= 0
          || typeof fields.requestSha256 !== 'string'
          || !/^[0-9a-f]{64}$/.test(fields.requestSha256)
          || fields.studentId == null
          || !Number.isSafeInteger(fields.studentId)
          || fields.studentId <= 0
          || fields.academicYearId == null
          || !Number.isSafeInteger(fields.academicYearId)
          || fields.academicYearId <= 0
          || fields.termId == null
          || !Number.isSafeInteger(fields.termId)
          || fields.termId <= 0
        ) {
          throw new OfficialBulletinAssertionError(
            'INVALID_ASSERTION',
            'Preparation recovery assertions require the exact preparation, school, request, student, year, and term identifiers.',
          );
        }
      } else if (input.operation === 'read_issuance_recovery') {
        if (
          fields.versionId == null
          || !Number.isSafeInteger(fields.versionId)
          || fields.versionId <= 0
          || fields.issuanceId == null
          || !Number.isSafeInteger(fields.issuanceId)
          || fields.issuanceId <= 0
          || fields.officialBulletinId == null
          || !Number.isSafeInteger(fields.officialBulletinId)
          || fields.officialBulletinId <= 0
          || fields.targetSchoolId == null
          || !Number.isSafeInteger(fields.targetSchoolId)
          || fields.targetSchoolId <= 0
          || typeof fields.idempotencyKey !== 'string'
          || fields.idempotencyKey.length === 0
          || fields.idempotencyKey !== fields.idempotencyKey.trim()
          || fields.idempotencyKey.length > 256
        ) {
          throw new OfficialBulletinAssertionError(
            'INVALID_ASSERTION',
            'Issuance recovery assertions require the exact issuance, version, bulletin, school, and idempotency identifiers.',
          );
        }
      } else if (input.operation === 'reserve_official_bulletin_operation') {
        if (
          fields.targetSchoolId == null
          || !Number.isSafeInteger(fields.targetSchoolId)
          || fields.targetSchoolId <= 0
          || fields.studentId == null
          || !Number.isSafeInteger(fields.studentId)
          || fields.studentId <= 0
          || fields.academicYearId == null
          || !Number.isSafeInteger(fields.academicYearId)
          || fields.academicYearId <= 0
          || fields.termId == null
          || !Number.isSafeInteger(fields.termId)
          || fields.termId <= 0
          || typeof fields.idempotencyKey !== 'string'
          || fields.idempotencyKey.length === 0
          || fields.idempotencyKey !== fields.idempotencyKey.trim()
          || fields.idempotencyKey.length > 256
          || typeof fields.requestSha256 !== 'string'
          || !/^[0-9a-f]{64}$/.test(fields.requestSha256)
        ) {
          throw new OfficialBulletinAssertionError(
            'INVALID_ASSERTION',
            'Reservation assertions require the exact bulletin identity, idempotency key, and request digest.',
          );
        }
        const snapshotFields = [
          fields.versionId,
          fields.officialBulletinId,
          fields.versionNumber,
          fields.officialNumber,
          fields.snapshotSha256,
          fields.manifestSha256,
          fields.signature,
          fields.manifestKeyId,
          fields.verificationTokenHash,
          fields.tokenEnvelopeSha256,
        ];
        if (
          snapshotFields.some((value) => value != null)
          && (
            fields.versionId == null
            || !Number.isSafeInteger(fields.versionId)
            || fields.versionId <= 0
            || fields.officialBulletinId == null
            || !Number.isSafeInteger(fields.officialBulletinId)
            || fields.officialBulletinId <= 0
            || fields.versionNumber == null
            || !Number.isSafeInteger(fields.versionNumber)
            || fields.versionNumber <= 0
            || typeof fields.officialNumber !== 'string'
            || !fields.officialNumber
            || typeof fields.snapshotSha256 !== 'string'
            || !/^[0-9a-f]{64}$/.test(fields.snapshotSha256)
            || typeof fields.manifestSha256 !== 'string'
            || !/^[0-9a-f]{64}$/.test(fields.manifestSha256)
            || typeof fields.signature !== 'string'
            || !/^[A-Za-z0-9_-]{86}$/.test(fields.signature)
            || typeof fields.manifestKeyId !== 'string'
            || !fields.manifestKeyId
            || typeof fields.verificationTokenHash !== 'string'
            || !/^[0-9a-f]{64}$/.test(fields.verificationTokenHash)
            || typeof fields.tokenEnvelopeSha256 !== 'string'
            || !/^[0-9a-f]{64}$/.test(fields.tokenEnvelopeSha256)
          )
        ) {
          throw new OfficialBulletinAssertionError(
            'INVALID_ASSERTION',
            'Automatic reservation snapshot attestations must contain the complete verified version tuple and matching snapshot digest.',
          );
        }
      }
      const payload: OfficialBulletinAssertionV2Payload = {
        v: 2,
        keyId: activeKeyId,
        userId: input.userId,
        sessionId: input.sessionId,
        contextVersion: input.contextVersion,
        membershipId: input.membershipId,
        schoolId: input.schoolId,
        effectiveRole: input.effectiveRole,
        operation: input.operation,
        issuedAt,
        expiresAt: issuedAt + ASSERTION_TTL_SECONDS,
        assertionId,
        aadVersion: fields.aadVersion ?? null,
        archiveKind: fields.archiveKind ?? null,
        authTag: fields.authTag ?? null,
        cipherSha256: fields.cipherSha256 ?? null,
        cipherSizeBytes: fields.cipherSizeBytes ?? null,
        closureReasonCode: fields.closureReasonCode ?? null,
        encryptionKeyId: fields.encryptionKeyId ?? null,
        idempotencyKey: fields.idempotencyKey ?? null,
        issuanceId: fields.issuanceId ?? null,
        manifestKeyId: fields.manifestKeyId ?? null,
        manifestSha256: fields.manifestSha256 ?? null,
        nonce: fields.nonce ?? null,
        officialBulletinId: fields.officialBulletinId ?? null,
        officialNumber: fields.officialNumber ?? null,
        pdfSha256: fields.pdfSha256 ?? null,
        pdfSizeBytes: fields.pdfSizeBytes ?? null,
        preparationId: fields.preparationId ?? null,
        preparationKey: fields.preparationKey ?? null,
        previousManifestSha256: fields.previousManifestSha256 ?? null,
        previousAcademicFingerprintSha256:
          fields.previousAcademicFingerprintSha256 ?? null,
        legacyRequestSha256: fields.legacyRequestSha256 ?? null,
        renderAuthTag: fields.renderAuthTag ?? null,
        renderCipherSha256: fields.renderCipherSha256 ?? null,
        renderCipherSizeBytes: fields.renderCipherSizeBytes ?? null,
        renderEncryptionKeyId: fields.renderEncryptionKeyId ?? null,
        renderNonce: fields.renderNonce ?? null,
        renderPlainSha256: fields.renderPlainSha256 ?? null,
        renderPlainSizeBytes: fields.renderPlainSizeBytes ?? null,
        renderStorageKey: fields.renderStorageKey ?? null,
        requestSha256: fields.requestSha256 ?? null,
        signature: fields.signature ?? null,
        snapshotSha256: fields.snapshotSha256 ?? null,
        storageKey: fields.storageKey ?? null,
        studentId: fields.studentId ?? null,
        targetSchoolId: fields.targetSchoolId ?? null,
        academicYearId: fields.academicYearId ?? null,
        termId: fields.termId ?? null,
        tokenEnvelopeSha256: fields.tokenEnvelopeSha256 ?? null,
        verificationTokenHash: fields.verificationTokenHash ?? null,
        versionId: fields.versionId ?? null,
        versionNumber: fields.versionNumber ?? null,
        writeDisposition: fields.writeDisposition ?? null,
      };

      for (const [field, value] of Object.entries(payload)) {
        if (typeof value === 'string') {
          assertPostgresCompatibleString(value);
        } else if (
          typeof value === 'number'
          && (!Number.isSafeInteger(value) || Object.is(value, -0))
        ) {
          throw new OfficialBulletinAssertionError(
            'INVALID_ASSERTION',
            `The v2 assertion numeric field ${field} must be a safe integer.`,
          );
        } else if (value !== null && typeof value !== 'number' && typeof value !== 'boolean') {
          throw new OfficialBulletinAssertionError(
            'INVALID_ASSERTION',
            `The v2 assertion field ${field} must be a JSON scalar.`,
          );
        }
      }

      for (const field of V2_HASH_FIELDS) {
        const value = payload[field];
        if (value !== null && (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value))) {
          throw new OfficialBulletinAssertionError(
            'INVALID_ASSERTION',
            `The v2 assertion hash field ${field} is invalid.`,
          );
        }
      }
      if (
        (payload.preparationId !== null && !PREPARATION_ID_PATTERN.test(payload.preparationId))
        || (payload.aadVersion !== null && payload.aadVersion !== 1)
        || (payload.archiveKind !== null
          && payload.archiveKind !== 'render_resources'
          && payload.archiveKind !== 'pdf')
        || (payload.writeDisposition !== null
          && payload.writeDisposition !== 'created'
          && payload.writeDisposition !== 'already_present')
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The v2 archive assertion fields are invalid.',
        );
      }

      const payloadJson = canonicalJson(payload);
      const signature = signV2(payload);
      const encoded = Buffer.from(`${payloadJson}.${signature}`, 'utf8').toString('base64url');
      if (encoded.length > 32768) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The v2 assertion exceeds the PostgreSQL contract size limit.',
        );
      }
      return { payload, signature, encoded };
    },
    verify(encoded) {
      if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
        throw new OfficialBulletinAssertionError('INVALID_ASSERTION', 'The assertion encoding is invalid.');
      }
      let decoded: string;
      try {
        decoded = Buffer.from(encoded, 'base64url').toString('utf8');
      } catch {
        throw new OfficialBulletinAssertionError('INVALID_ASSERTION', 'The assertion encoding is invalid.');
      }
      if (Buffer.from(decoded, 'utf8').toString('base64url') !== encoded) {
        throw new OfficialBulletinAssertionError('INVALID_ASSERTION', 'The assertion encoding is not canonical base64url.');
      }
      const separator = decoded.lastIndexOf('.');
      if (separator <= 0) {
        throw new OfficialBulletinAssertionError('INVALID_ASSERTION', 'The assertion structure is invalid.');
      }
      const payloadJson = decoded.slice(0, separator);
      const signature = decoded.slice(separator + 1);
      if (!SIGNATURE_PATTERN.test(signature)) {
        throw new OfficialBulletinAssertionError('INVALID_ASSERTION', 'The assertion signature is invalid.');
      }
      let payload: OfficialBulletinAssertionPayload;
      try {
        payload = JSON.parse(payloadJson) as OfficialBulletinAssertionPayload;
      } catch {
        throw new OfficialBulletinAssertionError('INVALID_ASSERTION', 'The assertion payload is invalid.');
      }
      if (canonicalJson(payload) !== payloadJson) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The assertion payload is not canonically encoded.',
        );
      }
      if (
        payload.v !== 1
        || !KEY_ID_PATTERN.test(payload.keyId)
        || !ASSERTION_ID_PATTERN.test(payload.assertionId)
        || typeof payload.sessionId !== 'string'
        || payload.sessionId.length === 0
        || !Number.isSafeInteger(payload.userId)
        || payload.userId <= 0
        || !Number.isSafeInteger(payload.contextVersion)
        || payload.contextVersion < 0
        || !['school_admin', 'super_admin'].includes(payload.effectiveRole)
        || !['reserve', 'commit_archive', 'record_archive_proof', 'block', 'complete', 'fail', 'resume', 'rectify', 'revoke'].includes(payload.operation)
        || (payload.issuedAt !== undefined && !Number.isSafeInteger(payload.issuedAt))
        || (payload.expiresAt !== undefined && !Number.isSafeInteger(payload.expiresAt))
      ) {
        throw new OfficialBulletinAssertionError('INVALID_ASSERTION', 'The assertion contract is invalid.');
      }
      if (
        (payload.effectiveRole === 'school_admin'
          && (
            payload.membershipId === null
            || !Number.isSafeInteger(payload.membershipId)
            || payload.membershipId <= 0
            || payload.schoolId === null
            || !Number.isSafeInteger(payload.schoolId)
            || payload.schoolId <= 0
          ))
        || (payload.effectiveRole === 'super_admin'
          && (payload.membershipId !== null || payload.schoolId !== null))
        || (
          payload.operation === 'reserve'
          && (payload.versionId === null || payload.issuanceId !== null)
        )
        || (
          ['commit_archive', 'record_archive_proof', 'block', 'complete', 'fail', 'resume'].includes(payload.operation)
          && (payload.versionId === null || payload.issuanceId === null)
        )
        || (
          ['rectify', 'revoke'].includes(payload.operation)
          && (payload.versionId === null)
        )
        || (
          payload.targetSchoolId !== null
          && (!Number.isSafeInteger(payload.targetSchoolId) || payload.targetSchoolId <= 0)
        )
        || (
          payload.copyNumber !== null
          && (!Number.isSafeInteger(payload.copyNumber) || payload.copyNumber <= 0)
        )
        || (
          payload.copyKind !== null
          && !['first', 'duplicate'].includes(payload.copyKind)
        )
        || (
          payload.archiveCommitSha256 !== null
          && !/^[0-9a-f]{64}$/.test(payload.archiveCommitSha256)
        )
        || (
          payload.archiveCommitStorageKey !== null
          && (!payload.archiveCommitStorageKey.trim() || payload.archiveCommitStorageKey !== payload.archiveCommitStorageKey.trim())
        )
        || (
          payload.archiveCommitSizeBytes !== null
          && (!Number.isSafeInteger(payload.archiveCommitSizeBytes) || payload.archiveCommitSizeBytes <= 0)
        )
        || (
          payload.archiveProofSha256 !== null
          && !/^[0-9a-f]{64}$/.test(payload.archiveProofSha256)
        )
        || (
          payload.archiveProofStorageKey !== null
          && (!payload.archiveProofStorageKey.trim() || payload.archiveProofStorageKey !== payload.archiveProofStorageKey.trim())
        )
        || (
          payload.archiveProofSizeBytes !== null
          && (!Number.isSafeInteger(payload.archiveProofSizeBytes) || payload.archiveProofSizeBytes <= 0)
        )
        || (
          payload.archiveProofVerificationBasis !== null
          && !['provided_pdf_bytes', 'expected_sha256'].includes(payload.archiveProofVerificationBasis)
        )
        || (
          payload.archiveProofWriteDisposition !== null
          && !['created', 'already_present'].includes(payload.archiveProofWriteDisposition)
        )
        || (
          payload.pdfSha256 !== null
          && !/^[0-9a-f]{64}$/.test(payload.pdfSha256)
        )
        || (
          payload.pdfStorageKey !== null
          && (!payload.pdfStorageKey.trim() || payload.pdfStorageKey !== payload.pdfStorageKey.trim())
        )
        || (
          payload.reason !== null
          && (payload.reason !== payload.reason.trim() || payload.reason.length > 1000)
        )
      ) {
        throw new OfficialBulletinAssertionError(
          'INVALID_ASSERTION',
          'The assertion operation is inconsistent with its reservation identity.',
        );
      }
      const keyForPayload = keyring[payload.keyId];
      if (typeof keyForPayload !== 'string') {
        throw new OfficialBulletinAssertionError('UNKNOWN_ASSERTION_KEY', 'The assertion key is unknown.');
      }
      const key = decodeKey(keyForPayload);
      const actual = createHmac('sha256', key).update(payloadJson, 'utf8').digest('hex');
      const actualBuffer = Buffer.from(actual, 'hex');
      const providedBuffer = Buffer.from(signature, 'hex');
      if (
        actualBuffer.byteLength !== providedBuffer.byteLength
        || !timingSafeEqual(actualBuffer, providedBuffer)
      ) {
        throw new OfficialBulletinAssertionError('INVALID_ASSERTION', 'The assertion signature does not match.');
      }
      const now = nowEpochSeconds();
      if (
        payload.issuedAt > now
        || payload.expiresAt < payload.issuedAt
        || payload.expiresAt > payload.issuedAt + ASSERTION_TTL_SECONDS
        || payload.expiresAt <= now
      ) {
        throw new OfficialBulletinAssertionError('ASSERTION_EXPIRED', 'The assertion is expired or has an invalid lifetime.');
      }
      return payload;
    },
  };
}

export function resolveVerifiedAssertionIdentity(input: {
  readonly context: VerifiedAccessContext | null | undefined;
  readonly claims: AccessJwtClaims | null | undefined;
}): OfficialBulletinAssertionIdentity {
  if (!input.context || !input.claims) {
    throw new OfficialBulletinAssertionError(
      'INVALID_ASSERTION_CONTEXT',
      'A verified server access context and session claims are required.',
    );
  }
  if (input.claims.sub !== String(input.context.identity.userId)) {
    throw new OfficialBulletinAssertionError(
      'INVALID_ASSERTION_CONTEXT',
      'The access session identity does not match the verified context.',
    );
  }
  if (input.context.kind === 'local') {
    if (
      input.context.active.role !== 'school_admin'
      || !Number.isSafeInteger(input.context.membershipId)
      || input.context.membershipId <= 0
      || !Number.isSafeInteger(input.context.active.schoolId)
      || input.context.active.schoolId <= 0
    ) {
      throw new OfficialBulletinAssertionError(
        'INVALID_ASSERTION_CONTEXT',
        'Official issuance assertions require an active school-admin context.',
      );
    }
    return {
      userId: input.context.identity.userId,
      sessionId: input.claims.sid,
      contextVersion: input.claims.cv,
      membershipId: input.context.membershipId,
      schoolId: input.context.active.schoolId,
      effectiveRole: 'school_admin',
    };
  }
  return {
    userId: input.context.identity.userId,
    sessionId: input.claims.sid,
    contextVersion: input.claims.cv,
    membershipId: null,
    schoolId: null,
    effectiveRole: 'super_admin',
  };
}
