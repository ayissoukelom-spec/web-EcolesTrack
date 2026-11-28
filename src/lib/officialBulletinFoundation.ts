import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const OFFICIAL_BULLETIN_CANONICALIZATION_VERSION = 2 as const;
export const OFFICIAL_BULLETIN_CANONICALIZATION_SPEC =
  'v2: UTF-8 compact JSON; object keys sorted by JavaScript string order; array order retained; safe integer numbers only; exact decimals use {$ecoletrack:"decimal",value:"..."} as base-10 strings (max 256 chars, no exponent or leading zeros, scale preserved); UTC dates use {$ecoletrack:"utc-date",value:"YYYY-MM-DDTHH:mm:ss.sssZ"}.' as const;
export const OFFICIAL_BULLETIN_MANIFEST_VERSION = 1 as const;
export const OFFICIAL_BULLETIN_MANIFEST_DOMAIN = 'ecoletrack.official-bulletin' as const;
export const OFFICIAL_BULLETIN_QR_TOKEN_BYTES = 32;
export const OFFICIAL_BULLETIN_QR_ENVELOPE_VERSION = 1 as const;

export type OfficialBulletinPersistedId = number;
export type OfficialBulletinReferenceId = number | string;
export type OfficialBulletinId = OfficialBulletinReferenceId;
export type OfficialBulletinVersionState = 'prepared' | 'published' | 'issued' | 'replaced' | 'revoked';
export type OfficialBulletinStatusEventType =
  | 'prepared'
  | 'published'
  | 'first_issuance_succeeded'
  | 'replaced'
  | 'revoked';
export type OfficialBulletinIssuanceState = 'pending' | 'blocked' | 'completed' | 'failed';
export type OfficialBulletinCopyKind = 'first' | 'duplicate';

export type OfficialBulletinBlockedReasonCode =
  | 'BEFORE_ARCHIVE'
  | 'ARCHIVE_NOT_VERIFIED'
  | 'ARCHIVE_PROOF_MISSING'
  | 'ARCHIVE_PROOF_MISMATCH'
  | 'FINALIZATION_UNAVAILABLE'
  | 'IRRECOVERABLE_PDF';

export interface OfficialBulletinArchiveCommit {
  readonly sha256: string;
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly committedAt: string;
}

export interface OfficialBulletinArchiveProof {
  readonly sha256: string;
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly verifiedAt: string;
  readonly verificationBasis: 'provided_pdf_bytes' | 'expected_sha256';
  readonly writeDisposition: 'created' | 'already_present';
  readonly attestationNumber: 1;
}

export type OfficialBulletinJsonPrimitive = string | number | boolean | null;
export type OfficialBulletinJsonValue =
  | OfficialBulletinJsonPrimitive
  | readonly OfficialBulletinJsonValue[]
  | { readonly [key: string]: OfficialBulletinJsonValue };

export interface OfficialBulletinExactDecimal {
  readonly $ecoletrack: 'decimal';
  readonly value: string;
}

export interface OfficialBulletinUtcDate {
  readonly $ecoletrack: 'utc-date';
  readonly value: string;
}

export interface OfficialBulletinQrTokenEnvelope {
  readonly version: typeof OFFICIAL_BULLETIN_QR_ENVELOPE_VERSION;
  readonly algorithm: 'AES-256-GCM';
  readonly keyId: string;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly authTag: string;
}

export interface OfficialBulletinRecord {
  readonly id: OfficialBulletinPersistedId;
  readonly schoolId: number;
  readonly studentId: number;
  readonly academicYearId: number;
  readonly termId: number;
  readonly officialNumber: string;
  readonly createdAt: string;
  readonly createdByUserId: number | null;
}

export interface OfficialBulletinVersionRecord {
  readonly id: OfficialBulletinPersistedId;
  readonly officialBulletinId: OfficialBulletinPersistedId;
  readonly versionNumber: number;
  readonly sourceBulletinId: number | null;
  readonly snapshot: OfficialBulletinJsonValue;
  readonly snapshotSchemaVersion: number;
  readonly canonicalizationVersion: number;
  readonly snapshotSha256: string;
  readonly manifest: OfficialBulletinManifest;
  readonly signature: string;
  readonly keyId: string;
  readonly verificationTokenHash: string;
  readonly verificationTokenEnvelope: OfficialBulletinQrTokenEnvelope;
  readonly createdAt: string;
  readonly createdByUserId: number | null;
}

export interface OfficialBulletinIssuanceRecord {
  readonly id: OfficialBulletinPersistedId;
  readonly versionId: OfficialBulletinPersistedId;
  readonly attemptNumber: number;
  readonly copyNumber: number;
  readonly copyKind: OfficialBulletinCopyKind;
  readonly idempotencyKey: string;
  readonly state: OfficialBulletinIssuanceState;
  readonly pdfSha256: string | null;
  readonly pdfStorageKey: string | null;
  readonly createdAt: string;
  readonly completedAt: string | null;
  readonly failedAt: string | null;
  readonly blockedAt?: string | null;
  readonly blockedReasonCode?: OfficialBulletinBlockedReasonCode | null;
  readonly archiveCommit?: OfficialBulletinArchiveCommit | null;
  readonly archiveProof?: OfficialBulletinArchiveProof | null;
  readonly createdByUserId: number | null;
}

export interface OfficialBulletinStatusEventRecord {
  readonly id: OfficialBulletinPersistedId;
  readonly officialBulletinId: OfficialBulletinPersistedId;
  readonly versionId: OfficialBulletinPersistedId;
  readonly relatedVersionId: OfficialBulletinPersistedId | null;
  readonly eventNumber: number;
  readonly eventType: OfficialBulletinStatusEventType;
  readonly occurredAt: string;
  readonly actorUserId: number | null;
  readonly actorRole: string | null;
  readonly reason: string | null;
}

export interface OfficialBulletinFirstIssuanceEvidence {
  readonly versionId: OfficialBulletinPersistedId;
  readonly issuanceId: OfficialBulletinPersistedId;
  readonly state: 'completed';
  readonly copyKind: 'first';
  readonly copyNumber: 1;
  readonly pdfArtifactArchived: true;
  readonly pdfStorageKey: string;
  readonly pdfSha256: string;
  readonly archivedAt: string;
}

// A future persistence layer must source this contract from a committed issuance transaction.
export interface OfficialBulletinVersionTransitionContext {
  readonly versionId: OfficialBulletinPersistedId;
  readonly firstIssuanceEvidence?: OfficialBulletinFirstIssuanceEvidence;
}

// A future public-verification layer must obtain this proof from persisted state.
export interface OfficialBulletinDeliveryProof {
  readonly versionId: OfficialBulletinPersistedId;
  readonly versionState: 'issued';
  readonly firstIssuance: OfficialBulletinFirstIssuanceEvidence;
}

export interface OfficialBulletinManifest {
  readonly domain: typeof OFFICIAL_BULLETIN_MANIFEST_DOMAIN;
  readonly manifestVersion: typeof OFFICIAL_BULLETIN_MANIFEST_VERSION;
  readonly canonicalizationVersion: typeof OFFICIAL_BULLETIN_CANONICALIZATION_VERSION;
  readonly signatureAlgorithm: 'Ed25519';
  readonly officialBulletinId: OfficialBulletinPersistedId;
  readonly officialNumber: string;
  readonly versionNumber: number;
  readonly snapshotSchemaVersion: number;
  readonly schoolId: number;
  readonly studentId: number;
  readonly academicYearId: number;
  readonly termId: number;
  readonly snapshotSha256: string;
  readonly previousManifestSha256: string | null;
  readonly signedAt: string;
  readonly keyId: string;
}

export interface CreateOfficialBulletinManifestInput {
  readonly officialBulletinId: OfficialBulletinPersistedId;
  readonly officialNumber: string;
  readonly versionNumber: number;
  readonly snapshotSchemaVersion: number;
  readonly schoolId: number;
  readonly studentId: number;
  readonly academicYearId: number;
  readonly termId: number;
  readonly snapshotSha256: string;
  readonly previousManifestSha256: string | null;
  readonly signedAt: string;
  readonly keyId: string;
}

export type OfficialBulletinFoundationErrorCode =
  | 'INVALID_SNAPSHOT'
  | 'UNSUPPORTED_CANONICALIZATION_VERSION'
  | 'INVALID_HASH'
  | 'INVALID_TOKEN'
  | 'INVALID_MANIFEST'
  | 'INVALID_VERSION_TRANSITION'
  | 'INVALID_ISSUANCE_TRANSITION'
  | 'MISSING_FIRST_ISSUANCE_EVIDENCE'
  | 'INVALID_FIRST_ISSUANCE_EVIDENCE';

export class OfficialBulletinFoundationError extends Error {
  constructor(
    readonly code: OfficialBulletinFoundationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OfficialBulletinFoundationError';
  }
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const EXACT_DECIMAL_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const UTC_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MANIFEST_KEYS = [
  'academicYearId',
  'canonicalizationVersion',
  'domain',
  'keyId',
  'manifestVersion',
  'officialBulletinId',
  'officialNumber',
  'previousManifestSha256',
  'schoolId',
  'signedAt',
  'signatureAlgorithm',
  'snapshotSha256',
  'snapshotSchemaVersion',
  'studentId',
  'termId',
  'versionNumber',
].sort();

function invalidSnapshot(path: string, reason: string): never {
  throw new OfficialBulletinFoundationError(
    'INVALID_SNAPSHOT',
    `Snapshot value at ${path} ${reason}.`,
  );
}

function validateExactDecimal(value: string, path: string): void {
  if (
    value.length > 256
    || !EXACT_DECIMAL_PATTERN.test(value)
  ) {
    invalidSnapshot(path, 'must use a canonical exact-decimal string');
  }
}

function validateUtcDate(value: string, path: string): void {
  if (!UTC_DATE_PATTERN.test(value)) {
    invalidSnapshot(path, 'must use YYYY-MM-DDTHH:mm:ss.sssZ UTC format');
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    invalidSnapshot(path, 'must be a valid canonical UTC date');
  }
}

export function createOfficialBulletinExactDecimal(value: string): OfficialBulletinExactDecimal {
  validateExactDecimal(value, '$decimal');
  return { $ecoletrack: 'decimal', value };
}

export function createOfficialBulletinUtcDate(value: string): OfficialBulletinUtcDate {
  validateUtcDate(value, '$date');
  return { $ecoletrack: 'utc-date', value };
}

function canonicalizeValue(
  value: unknown,
  path: string,
  ancestors: WeakSet<object>,
): string {
  if (value === null) return 'null';

  if (typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }

  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) {
      invalidSnapshot(path, 'must be a safe integer; encode exact decimals with a tagged decimal value');
    }
    return JSON.stringify(value);
  }

  if (typeof value !== 'object') {
    invalidSnapshot(path, 'is not a JSON value');
  }

  if (ancestors.has(value)) invalidSnapshot(path, 'contains a circular reference');
  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      const ownNames = Object.getOwnPropertyNames(value);
      const keys = Object.keys(value);
      if (
        Object.getPrototypeOf(value) !== Array.prototype
        || Object.getOwnPropertySymbols(value).length > 0
        || keys.length !== value.length
        || ownNames.length !== value.length + 1
        || keys.some((key, index) => key !== String(index))
      ) {
        invalidSnapshot(path, 'must be a dense plain array without extra properties');
      }

      const items: string[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !('value' in descriptor)) {
          invalidSnapshot(`${path}[${index}]`, 'must be a data property');
        }
        items.push(canonicalizeValue(descriptor.value, `${path}[${index}]`, ancestors));
      }
      return `[${items.join(',')}]`;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      invalidSnapshot(path, 'must be a plain object');
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      invalidSnapshot(path, 'must not contain symbol properties');
    }

    const keys = Object.keys(value).sort();
    if (Object.getOwnPropertyNames(value).length !== keys.length) {
      invalidSnapshot(path, 'must not contain non-enumerable properties');
    }

    const tagDescriptor = Object.getOwnPropertyDescriptor(value, '$ecoletrack');
    if (tagDescriptor && 'value' in tagDescriptor) {
      if (tagDescriptor.value === 'decimal' || tagDescriptor.value === 'utc-date') {
        if (keys.length !== 2 || keys[0] !== '$ecoletrack' || keys[1] !== 'value') {
          invalidSnapshot(path, 'tagged decimal and date values must contain exactly the tag and value fields');
        }
        const valueDescriptor = Object.getOwnPropertyDescriptor(value, 'value');
        if (!valueDescriptor || !('value' in valueDescriptor) || typeof valueDescriptor.value !== 'string') {
          invalidSnapshot(path, 'tagged decimal and date values must contain a string value');
        }
        if (tagDescriptor.value === 'decimal') {
          validateExactDecimal(valueDescriptor.value, `${path}.value`);
        } else {
          validateUtcDate(valueDescriptor.value, `${path}.value`);
        }
      } else {
        invalidSnapshot(path, '$ecoletrack is reserved for tagged decimal and date values');
      }
    } else if (Object.prototype.hasOwnProperty.call(value, '$ecoletrack')) {
      invalidSnapshot(path, 'tagged values must use data properties');
    }

    const members: string[] = [];
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor)) {
        invalidSnapshot(`${path}.${key}`, 'must be a data property');
      }
      members.push(`${JSON.stringify(key)}:${canonicalizeValue(descriptor.value, `${path}.${key}`, ancestors)}`);
    }
    return `{${members.join(',')}}`;
  } finally {
    ancestors.delete(value);
  }
}

export function canonicalizeOfficialBulletinSnapshot(
  snapshot: unknown,
  version: number = OFFICIAL_BULLETIN_CANONICALIZATION_VERSION,
): string {
  if (version !== OFFICIAL_BULLETIN_CANONICALIZATION_VERSION) {
    throw new OfficialBulletinFoundationError(
      'UNSUPPORTED_CANONICALIZATION_VERSION',
      `Unsupported bulletin snapshot canonicalization version: ${version}.`,
    );
  }
  return canonicalizeValue(snapshot, '$', new WeakSet<object>());
}

export interface OfficialBulletinSnapshotIntegrity {
  readonly canonicalizationVersion: typeof OFFICIAL_BULLETIN_CANONICALIZATION_VERSION;
  readonly canonicalSnapshot: string;
  readonly snapshotSha256: string;
}

export function createOfficialBulletinSnapshotIntegrity(
  snapshot: unknown,
): OfficialBulletinSnapshotIntegrity {
  const canonicalSnapshot = canonicalizeOfficialBulletinSnapshot(snapshot);
  const snapshotSha256 = createHash('sha256').update(canonicalSnapshot, 'utf8').digest('hex');
  return {
    canonicalizationVersion: OFFICIAL_BULLETIN_CANONICALIZATION_VERSION,
    canonicalSnapshot,
    snapshotSha256,
  };
}

function assertSha256(value: string, fieldName: string): void {
  if (!SHA256_PATTERN.test(value)) {
    throw new OfficialBulletinFoundationError('INVALID_HASH', `${fieldName} must be a lowercase SHA-256 hex digest.`);
  }
}

export function verifyOfficialBulletinSnapshotIntegrity(
  snapshot: unknown,
  expectedSha256: string,
  version: number = OFFICIAL_BULLETIN_CANONICALIZATION_VERSION,
): boolean {
  assertSha256(expectedSha256, 'Expected snapshot hash');
  const actual = createHash('sha256')
    .update(canonicalizeOfficialBulletinSnapshot(snapshot, version), 'utf8')
    .digest();
  const expected = Buffer.from(expectedSha256, 'hex');
  return timingSafeEqual(actual, expected);
}

export function createOfficialBulletinVerificationToken(): {
  readonly token: string;
  readonly tokenHash: string;
} {
  const tokenBytes = randomBytes(OFFICIAL_BULLETIN_QR_TOKEN_BYTES);
  return {
    token: tokenBytes.toString('base64url'),
    tokenHash: createHash('sha256').update(tokenBytes).digest('hex'),
  };
}

function decodeVerificationToken(token: string): Buffer {
  if (!BASE64URL_PATTERN.test(token)) {
    throw new OfficialBulletinFoundationError('INVALID_TOKEN', 'Verification token must be canonical base64url.');
  }
  const tokenBytes = Buffer.from(token, 'base64url');
  if (
    tokenBytes.length !== OFFICIAL_BULLETIN_QR_TOKEN_BYTES
    || tokenBytes.toString('base64url') !== token
  ) {
    throw new OfficialBulletinFoundationError('INVALID_TOKEN', 'Verification token must contain exactly 256 bits.');
  }
  return tokenBytes;
}

export function hashOfficialBulletinVerificationToken(token: string): string {
  return createHash('sha256').update(decodeVerificationToken(token)).digest('hex');
}

function assertPersistedIdentifier(value: OfficialBulletinPersistedId, fieldName: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new OfficialBulletinFoundationError('INVALID_MANIFEST', `${fieldName} must be a positive safe integer.`);
  }
}

function assertPositiveSafeInteger(value: number, fieldName: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new OfficialBulletinFoundationError('INVALID_MANIFEST', `${fieldName} must be a positive safe integer.`);
  }
}

function assertKeyId(keyId: string): void {
  if (!KEY_ID_PATTERN.test(keyId)) {
    throw new OfficialBulletinFoundationError('INVALID_MANIFEST', 'keyId has an invalid format.');
  }
}

function assertIsoTimestamp(value: string): void {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new OfficialBulletinFoundationError('INVALID_MANIFEST', 'signedAt must be a canonical UTC ISO timestamp.');
  }
}

function validateManifest(manifest: OfficialBulletinManifest): void {
  if (
    manifest.domain !== OFFICIAL_BULLETIN_MANIFEST_DOMAIN
    || manifest.manifestVersion !== OFFICIAL_BULLETIN_MANIFEST_VERSION
    || manifest.canonicalizationVersion !== OFFICIAL_BULLETIN_CANONICALIZATION_VERSION
    || manifest.signatureAlgorithm !== 'Ed25519'
  ) {
    throw new OfficialBulletinFoundationError('INVALID_MANIFEST', 'Manifest domain or version is unsupported.');
  }
  assertPersistedIdentifier(manifest.officialBulletinId, 'officialBulletinId');
  assertPositiveSafeInteger(manifest.versionNumber, 'versionNumber');
  assertPositiveSafeInteger(manifest.snapshotSchemaVersion, 'snapshotSchemaVersion');
  assertPositiveSafeInteger(manifest.schoolId, 'schoolId');
  assertPositiveSafeInteger(manifest.studentId, 'studentId');
  assertPositiveSafeInteger(manifest.academicYearId, 'academicYearId');
  assertPositiveSafeInteger(manifest.termId, 'termId');
  if (!manifest.officialNumber.trim() || manifest.officialNumber !== manifest.officialNumber.trim()) {
    throw new OfficialBulletinFoundationError('INVALID_MANIFEST', 'officialNumber must be a non-empty trimmed string.');
  }
  assertSha256(manifest.snapshotSha256, 'snapshotSha256');
  if (manifest.previousManifestSha256 !== null) {
    assertSha256(manifest.previousManifestSha256, 'previousManifestSha256');
  }
  assertIsoTimestamp(manifest.signedAt);
  assertKeyId(manifest.keyId);
}

function assertManifestShape(value: unknown): asserts value is OfficialBulletinManifest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new OfficialBulletinFoundationError('INVALID_MANIFEST', 'Manifest must be a plain object.');
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new OfficialBulletinFoundationError('INVALID_MANIFEST', 'Manifest must be a plain object.');
  }
  const keys = Object.keys(value).sort();
  if (
    Object.getOwnPropertySymbols(value).length > 0
    || Object.getOwnPropertyNames(value).length !== keys.length
    || keys.length !== MANIFEST_KEYS.length
    || keys.some((key, index) => key !== MANIFEST_KEYS[index])
  ) {
    throw new OfficialBulletinFoundationError('INVALID_MANIFEST', 'Manifest fields do not match the supported schema.');
  }
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) {
      throw new OfficialBulletinFoundationError('INVALID_MANIFEST', 'Manifest fields must be data properties.');
    }
  }
}

export function createOfficialBulletinManifest(
  input: CreateOfficialBulletinManifestInput,
): OfficialBulletinManifest {
  const manifest: OfficialBulletinManifest = {
    domain: OFFICIAL_BULLETIN_MANIFEST_DOMAIN,
    manifestVersion: OFFICIAL_BULLETIN_MANIFEST_VERSION,
    canonicalizationVersion: OFFICIAL_BULLETIN_CANONICALIZATION_VERSION,
    signatureAlgorithm: 'Ed25519',
    officialBulletinId: input.officialBulletinId,
    officialNumber: input.officialNumber,
    versionNumber: input.versionNumber,
    snapshotSchemaVersion: input.snapshotSchemaVersion,
    schoolId: input.schoolId,
    studentId: input.studentId,
    academicYearId: input.academicYearId,
    termId: input.termId,
    snapshotSha256: input.snapshotSha256,
    previousManifestSha256: input.previousManifestSha256,
    signedAt: input.signedAt,
    keyId: input.keyId,
  };
  assertManifestShape(manifest);
  validateManifest(manifest);
  return manifest;
}

export function canonicalizeOfficialBulletinManifest(manifest: unknown): string {
  assertManifestShape(manifest);
  validateManifest(manifest);
  return canonicalizeOfficialBulletinSnapshot(manifest);
}

export function hashOfficialBulletinManifest(manifest: unknown): string {
  // The signature is a separate column; this hashes the canonical signed payload.
  return createHash('sha256')
    .update(canonicalizeOfficialBulletinManifest(manifest), 'utf8')
    .digest('hex');
}

export type OfficialBulletinVersionStateEvent = OfficialBulletinStatusEventType;

const VERSION_STATE_TRANSITIONS: Readonly<Record<
  OfficialBulletinVersionState | 'uncreated',
  Readonly<Partial<Record<OfficialBulletinVersionStateEvent, OfficialBulletinVersionState>>>
>> = {
  uncreated: { prepared: 'prepared' },
  prepared: { published: 'published', revoked: 'revoked' },
  published: { first_issuance_succeeded: 'issued', revoked: 'revoked' },
  issued: { replaced: 'replaced', revoked: 'revoked' },
  replaced: {},
  revoked: {},
};

export function transitionOfficialBulletinVersionState(
  currentState: OfficialBulletinVersionState | null,
  event: 'first_issuance_succeeded',
  context: OfficialBulletinVersionTransitionContext & {
    readonly firstIssuanceEvidence: OfficialBulletinFirstIssuanceEvidence;
  },
): OfficialBulletinVersionState;
export function transitionOfficialBulletinVersionState(
  currentState: OfficialBulletinVersionState | null,
  event: Exclude<OfficialBulletinVersionStateEvent, 'first_issuance_succeeded'>,
): OfficialBulletinVersionState;
export function transitionOfficialBulletinVersionState(
  currentState: OfficialBulletinVersionState | null,
  event: OfficialBulletinVersionStateEvent,
  context?: OfficialBulletinVersionTransitionContext,
): OfficialBulletinVersionState {
  if (event === 'first_issuance_succeeded') {
    const evidence = context?.firstIssuanceEvidence;
    if (!context || !evidence) {
      throw new OfficialBulletinFoundationError(
        'MISSING_FIRST_ISSUANCE_EVIDENCE',
        'A completed and archived first-issuance record is required for this transition.',
      );
    }
    assertPersistedIdentifier(context.versionId, 'versionId');
    assertPersistedIdentifier(evidence.versionId, 'evidence.versionId');
    assertPersistedIdentifier(evidence.issuanceId, 'issuanceId');
    if (
      evidence.versionId !== context.versionId
      || evidence.state !== 'completed'
      || evidence.copyKind !== 'first'
      || evidence.copyNumber !== 1
      || evidence.pdfArtifactArchived !== true
      || !evidence.pdfStorageKey.trim()
      || !SHA256_PATTERN.test(evidence.pdfSha256)
    ) {
      throw new OfficialBulletinFoundationError(
        'INVALID_FIRST_ISSUANCE_EVIDENCE',
        'First-issuance evidence must match the version and identify a completed, archived first PDF.',
      );
    }
    const archivedAt = new Date(evidence.archivedAt);
    if (!Number.isFinite(archivedAt.getTime()) || archivedAt.toISOString() !== evidence.archivedAt) {
      throw new OfficialBulletinFoundationError(
        'INVALID_FIRST_ISSUANCE_EVIDENCE',
        'First-issuance evidence must include a canonical UTC archive timestamp.',
      );
    }
  }

  const stateKey = currentState ?? 'uncreated';
  const nextState = VERSION_STATE_TRANSITIONS[stateKey][event];
  if (!nextState) {
    throw new OfficialBulletinFoundationError(
      'INVALID_VERSION_TRANSITION',
      `The ${event} event is not allowed from the ${stateKey} state.`,
    );
  }
  return nextState;
}

const ISSUANCE_STATE_TRANSITIONS: Readonly<Record<
  OfficialBulletinIssuanceState,
  Readonly<Partial<Record<OfficialBulletinIssuanceState, true>>>
>> = {
  pending: { blocked: true, completed: true, failed: true },
  blocked: { pending: true, failed: true },
  completed: {},
  failed: {},
};

export function assertOfficialBulletinIssuanceTransition(
  currentState: OfficialBulletinIssuanceState,
  nextState: OfficialBulletinIssuanceState,
): void {
  if (!ISSUANCE_STATE_TRANSITIONS[currentState][nextState]) {
    throw new OfficialBulletinFoundationError(
      'INVALID_ISSUANCE_TRANSITION',
      `An issuance cannot transition from ${currentState} to ${nextState}.`,
    );
  }
}
