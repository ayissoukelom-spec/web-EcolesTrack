import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Express, Request, RequestHandler, Response } from 'express';
import { PDFDocument } from 'pdf-lib';
import { requireAuth, requireRole, type AuthRequest } from '../middleware/auth.ts';
import { db } from '../db/index.ts';
import {
  createOfficialBulletinManifest,
  createOfficialBulletinSnapshotIntegrity,
  createOfficialBulletinVerificationToken,
  canonicalizeOfficialBulletinSnapshot,
  hashOfficialBulletinManifest,
  assertOfficialBulletinIssuanceTransition,
  verifyOfficialBulletinSnapshotIntegrity,
} from './officialBulletinFoundation.ts';
import type {
  OfficialBulletinCopyKind,
  OfficialBulletinIssuanceRecord,
  OfficialBulletinJsonValue,
  OfficialBulletinManifest,
  OfficialBulletinPersistedId,
  OfficialBulletinQrTokenEnvelope,
  OfficialBulletinRecord,
  OfficialBulletinVersionState,
  OfficialBulletinVersionRecord,
  OfficialBulletinExactDecimal,
} from './officialBulletinFoundation.ts';
import {
  createOfficialBulletinKeyring,
  loadOfficialBulletinQrTokenCipher,
  loadOfficialBulletinTrustRegistry,
} from './officialBulletinKeyring.ts';
import type {
  OfficialBulletinKeyring,
  OfficialBulletinKeyringEnvironment,
  OfficialBulletinQrTokenCipher,
  OfficialBulletinTrustRegistry,
} from './officialBulletinKeyring.ts';
import type {
  OfficialBulletinArchiveAttestation,
  OfficialBulletinArchiveIdentity,
  OfficialBulletinArchiveService,
  OfficialBulletinEncryptedArchiveEnvelope,
  OfficialBulletinEncryptedArchiveMetadata,
  OfficialBulletinEncryptedArchiveRecoveryVerification,
  OfficialBulletinEncryptedArchiveService,
} from './officialBulletinArchiveService.ts';
import {
  createOfficialBulletinPdfRenderCallback,
  type OfficialBulletinPdfRenderRequest,
} from './officialBulletinPdfRenderer.ts';
import {
  OfficialBulletinEncryptedArchiveError,
  isLocalOfficialArchiveEnvironmentAllowed,
} from './officialBulletinArchiveService.ts';
import {
  OFFICIAL_BULLETIN_SNAPSHOT_SCHEMA_VERSION,
  createOfficialBulletinAcademicFingerprint,
  createOfficialBulletinAcademicFingerprintV2,
  validateOfficialBulletinSnapshotV1,
} from './officialBulletinSnapshotV1.ts';
import type { OfficialBulletinSnapshotV1 } from './officialBulletinSnapshotV1.ts';
import {
  loadOfficialBulletinSnapshotRenderResources,
} from './bulletinPdfApi.ts';
import { preflightOfficialBulletinStandardFonts } from './officialBulletinStandardFonts.ts';
import type {
  BulletinPdfActor,
  BulletinPdfData,
  BulletinPdfDataProvider,
  BulletinPdfLine,
} from './bulletinPdfApi.ts';
import {
  bindOfficialBulletinPdfDataToRenderResources,
  prepareOfficialBulletinSnapshotV1,
  verifyOfficialBulletinSnapshotRenderAssetsV1,
} from './officialBulletinSnapshotProducer.ts';
import type {
  OfficialBulletinSnapshotRenderAssetsV1,
  OfficialBulletinSnapshotRenderResourceInput,
} from './officialBulletinSnapshotProducer.ts';
import {
  loadOfficialBulletinAssertionKeyring,
  resolveVerifiedAssertionIdentity,
} from './officialBulletinAssertion.ts';
import type {
  OfficialBulletinAssertionKeyring,
  OfficialBulletinAssertionV2Fields,
} from './officialBulletinAssertion.ts';
import {
  getOfficialBulletinLocalIssuanceGateState,
} from './officialBulletinLocalIssuanceGuard.ts';
import {
  getOfficialBulletinAutomaticIssuanceGateState,
} from './officialBulletinAutomaticIssuanceGuard.ts';

export const OFFICIAL_BULLETIN_REGISTRY_WRITES_ENABLED = false;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export type OfficialBulletinAdministrativeAction =
  | 'create'
  | 'publish'
  | 'issue'
  | 'rectify'
  | 'revoke';

export interface OfficialBulletinAuthorizedActor {
  readonly userId: number;
  readonly role: 'school_admin' | 'super_admin';
  readonly schoolId: number;
}

export type OfficialBulletinIssuanceServiceErrorCode =
  | 'UNAUTHENTICATED_ACTOR'
  | 'OFFICIAL_BULLETIN_ACTION_FORBIDDEN'
  | 'ADMINISTRATIVE_REASON_REQUIRED'
  | 'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED'
  | 'OFFICIAL_BULLETIN_LOCAL_ISSUANCE_NOT_ALLOWED'
  | 'OFFICIAL_BULLETIN_ALREADY_ISSUED'
  | 'OFFICIAL_BULLETIN_HISTORY_UNAVAILABLE'
  | 'OFFICIAL_BULLETIN_NOT_FOUND'
  | 'OFFICIAL_BULLETIN_NOT_PUBLISHED'
  | 'OFFICIAL_BULLETIN_SCOPE_MISMATCH'
  | 'OFFICIAL_BULLETIN_INTEGRITY_FAILURE'
  | 'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH'
  | 'OFFICIAL_BULLETIN_SOURCE_REQUIRED'
  | 'OFFICIAL_BULLETIN_SOURCE_MISMATCH'
  | 'OFFICIAL_BULLETIN_ISSUANCE_NOT_PENDING'
  | 'OFFICIAL_BULLETIN_ISSUANCE_BLOCKED'
  | 'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE'
  | 'OFFICIAL_BULLETIN_PDF_RECOVERY_UNAVAILABLE'
  | 'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE'
  | 'OFFICIAL_BULLETIN_PENDING_ARCHIVE_UNVERIFIED'
  | 'OFFICIAL_BULLETIN_ARCHIVE_ATTESTATION_INVALID'
  | 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED'
  | 'OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_DISABLED'
  | 'OFFICIAL_BULLETIN_OPERATION_IN_PROGRESS'
  | 'OFFICIAL_BULLETIN_RECTIFICATION_REQUIRED'
  | 'OFFICIAL_BULLETIN_VERSION_REVOKED'
  | 'OFFICIAL_BULLETIN_OPERATION_ABANDONED'
  | 'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT';

export class OfficialBulletinIssuanceServiceError extends Error {
  constructor(
    readonly code: OfficialBulletinIssuanceServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OfficialBulletinIssuanceServiceError';
  }
}

export interface OfficialBulletinVersionContext {
  readonly identity: OfficialBulletinRecord;
  readonly version: OfficialBulletinVersionRecord;
  readonly state: OfficialBulletinVersionState | null;
}

export interface OfficialBulletinIssuanceRegistry {
  /**
   * Implement only through the approved PostgreSQL routines. Never use direct
   * inserts or updates against the append-only registry tables.
   */
  loadVersionContext(
    versionId: OfficialBulletinPersistedId,
    assertion: string,
  ): Promise<OfficialBulletinVersionContext | null>;
  reserveIssuance(
    versionId: OfficialBulletinPersistedId,
    idempotencyKey: string,
    assertion: string,
  ): Promise<OfficialBulletinIssuanceRecord>;
  commitArchiveCommit(input: {
    readonly issuanceId: OfficialBulletinPersistedId;
    readonly versionId: OfficialBulletinPersistedId;
    readonly idempotencyKey: string;
    readonly commitment: import('./officialBulletinArchiveService.ts').OfficialBulletinArchiveCommit;
    readonly assertion: string;
  }): Promise<void>;
  recordArchiveProof(input: {
    readonly issuanceId: OfficialBulletinPersistedId;
    readonly versionId: OfficialBulletinPersistedId;
    readonly idempotencyKey: string;
    readonly proof: OfficialBulletinArchiveAttestation;
    readonly assertion: string;
  }): Promise<void>;
  markIssuanceBlocked(input: {
    readonly issuanceId: OfficialBulletinPersistedId;
    readonly reasonCode: import('./officialBulletinFoundation.ts').OfficialBulletinBlockedReasonCode;
    readonly assertion: string;
  }): Promise<void>;
  resumeIssuance?: (input: ResumeOfficialBulletinIssuanceInput) => Promise<OfficialBulletinIssuanceRecord>;
  failIssuance?: (input: FailOfficialBulletinIssuanceInput) => Promise<void>;
  rectifyIssuance?: (input: {
    readonly previousVersionId: OfficialBulletinPersistedId;
    readonly successorVersionId: OfficialBulletinPersistedId;
    readonly reason: string;
    readonly assertion: string;
  }) => Promise<void>;
  revokeIssuance?: (input: {
    readonly versionId: OfficialBulletinPersistedId;
    readonly reason: string;
    readonly assertion: string;
  }) => Promise<void>;
  /**
   * Completes one issuance. A successor remains inactive until Super Admin
   * rectification atomically appends its issuance and replacement events.
   */
  completeIssuance(input: {
    readonly issuanceId: OfficialBulletinPersistedId;
    readonly versionId: OfficialBulletinPersistedId;
    readonly idempotencyKey: string;
    readonly pdfSha256: string;
    readonly pdfStorageKey: string;
    readonly archiveAttestation: OfficialBulletinArchiveAttestation;
    readonly assertion: string;
  }): Promise<void>;
}

function mapOfficialIssuanceRow(row: {
  readonly id: number;
  readonly versionId: number;
  readonly attemptNumber: number;
  readonly copyNumber: number;
  readonly copyKind: OfficialBulletinCopyKind;
  readonly idempotencyKey: string;
  readonly state: 'pending' | 'blocked' | 'completed' | 'failed';
  readonly pdfSha256: string | null;
  readonly pdfStorageKey: string | null;
  readonly createdAt: Date | string;
  readonly completedAt: Date | string | null;
  readonly failedAt: Date | string | null;
  readonly blockedAt: Date | string | null;
  readonly blockedReasonCode: string | null;
  readonly archiveCommitSha256: string | null;
  readonly archiveCommitStorageKey: string | null;
  readonly archiveCommitSizeBytes: number | null;
  readonly archiveCommitCreatedAt: Date | string | null;
  readonly archiveSha256: string | null;
  readonly archiveStorageKey: string | null;
  readonly archiveSizeBytes: number | null;
  readonly archiveVerifiedAt: Date | string | null;
  readonly archiveVerificationBasis: 'provided_pdf_bytes' | 'expected_sha256' | null;
  readonly archiveWriteDisposition: 'created' | 'already_present' | null;
  readonly archiveAttestationNumber: number | null;
  readonly createdByUserId: number | null;
}): OfficialBulletinIssuanceRecord {
  const toCanonical = (value: Date | string | null): string | null => {
    if (value === null) return null;
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) throw new Error('Invalid official issuance timestamp.');
    return date.toISOString();
  };
  return {
    id: row.id,
    versionId: row.versionId,
    attemptNumber: row.attemptNumber,
    copyNumber: row.copyNumber,
    copyKind: row.copyKind,
    idempotencyKey: row.idempotencyKey,
    state: row.state,
    pdfSha256: row.pdfSha256,
    pdfStorageKey: row.pdfStorageKey,
    createdAt: toCanonical(row.createdAt)!,
    completedAt: toCanonical(row.completedAt),
    failedAt: toCanonical(row.failedAt),
    blockedAt: toCanonical(row.blockedAt),
    blockedReasonCode: row.blockedReasonCode as OfficialBulletinIssuanceRecord['blockedReasonCode'],
    archiveCommit: row.archiveCommitSha256
      && row.archiveCommitStorageKey
      && row.archiveCommitSizeBytes
      && row.archiveCommitCreatedAt
      ? {
        sha256: row.archiveCommitSha256,
        storageKey: row.archiveCommitStorageKey,
        sizeBytes: row.archiveCommitSizeBytes,
        committedAt: toCanonical(row.archiveCommitCreatedAt)!,
      }
      : null,
    archiveProof: row.archiveSha256
      && row.archiveStorageKey
      && row.archiveSizeBytes
      && row.archiveVerifiedAt
      && row.archiveVerificationBasis
      && row.archiveWriteDisposition
      && row.archiveAttestationNumber === 1
      ? {
        sha256: row.archiveSha256,
        storageKey: row.archiveStorageKey,
        sizeBytes: row.archiveSizeBytes,
        verifiedAt: toCanonical(row.archiveVerifiedAt)!,
        verificationBasis: row.archiveVerificationBasis,
        writeDisposition: row.archiveWriteDisposition,
        attestationNumber: 1,
      }
      : null,
    createdByUserId: row.createdByUserId,
  };
}

export interface OfficialBulletinSafeErrorDiagnostics {
  readonly errorCode: string | null;
  readonly exceptionCategory: string;
  readonly sqlState: string | null;
  readonly diagnosticId: string | null;
  readonly systemError: {
    readonly systemCode: string;
    readonly syscall?: string;
  } | null;
  readonly storageError: {
    readonly serviceErrorName?: string;
    readonly serviceHttpStatus?: number;
  } | null;
  readonly cause: Record<string, string> | null;
  readonly sqlContext: Array<{ function: string; line: number }>;
}

export function getSafeOfficialBulletinErrorDiagnostics(
  error: unknown,
): OfficialBulletinSafeErrorDiagnostics {
  const sqlState = getSafeOfficialBulletinSqlState(error);
  const diagnosticId = getSafeOfficialBulletinDiagnosticId(error, sqlState);
  return {
    errorCode: getSafeOfficialBulletinErrorCode(error),
    exceptionCategory: getSafeOfficialBulletinErrorCategory(error),
    sqlState,
    diagnosticId,
    systemError: getSafeOfficialBulletinSystemError(error),
    storageError: getSafeOfficialBulletinStorageError(error),
    cause: getSafeOfficialBulletinCause(error, sqlState, diagnosticId),
    sqlContext: getSafeOfficialBulletinSqlContext(error),
  };
}

export function createPostgresOfficialBulletinIssuanceRegistry():
  OfficialBulletinIssuanceRegistry {
  const executeRow = (result: unknown): unknown => {
    const rows = (result as { rows?: unknown[] }).rows;
    const row = rows?.[0];
    if (!row || typeof row !== 'object') return null;
    const raw = row as Record<string, unknown>;
    return {
      id: raw.id,
      versionId: raw.version_id,
      attemptNumber: raw.attempt_number,
      copyNumber: raw.copy_number,
      copyKind: raw.copy_kind,
      idempotencyKey: raw.idempotency_key,
      state: raw.state,
      pdfSha256: raw.pdf_sha256,
      pdfStorageKey: raw.pdf_storage_key,
      createdAt: raw.created_at,
      completedAt: raw.completed_at,
      failedAt: raw.failed_at,
      blockedAt: raw.blocked_at,
      blockedReasonCode: raw.blocked_reason_code,
      archiveCommitSha256: raw.archive_commit_sha256,
      archiveCommitStorageKey: raw.archive_commit_storage_key,
      archiveCommitSizeBytes: raw.archive_commit_size_bytes == null ? null : Number(raw.archive_commit_size_bytes),
      archiveCommitCreatedAt: raw.archive_commit_created_at,
      archiveSha256: raw.archive_sha256,
      archiveStorageKey: raw.archive_storage_key,
      archiveSizeBytes: raw.archive_size_bytes == null ? null : Number(raw.archive_size_bytes),
      archiveVerifiedAt: raw.archive_verified_at,
      archiveVerificationBasis: raw.archive_verification_basis,
      archiveWriteDisposition: raw.archive_write_disposition,
      archiveAttestationNumber: raw.archive_attestation_number,
      createdByUserId: raw.created_by_user_id,
    };
  };

  return {
    async loadVersionContext(versionId, assertion) {
      const row = firstDatabaseRow(await db.execute(sql`
        SELECT public.read_authorized_official_bulletin_version_v2(
          ${versionId},
          ${assertion}
        ) AS result
      `));
      const raw = row.result;
      if (raw == null) return null;
      const result = parseRegistryObject(raw, 'authorized bulletin version');
      const identity = parseRegistryObject(result.identity, 'bulletin identity');
      const version = parseRegistryObject(result.version, 'bulletin version');
      const state = result.state;
      if (state !== null && state !== undefined && (
        typeof state !== 'string'
        || !['prepared', 'published', 'first_issuance_succeeded', 'replaced', 'revoked'].includes(state)
      )) {
        throw new Error('The authorized bulletin version returned an invalid state.');
      }
      const createdAt = parseRegistryTimestamp(identity.created_at, 'identity creation time');
      const versionCreatedAt = parseRegistryTimestamp(version.created_at, 'version creation time');
      return {
        identity: {
          id: parseRegistryInteger(identity.id, 'official bulletin ID'),
          schoolId: parseRegistryInteger(identity.school_id, 'school ID'),
          studentId: parseRegistryInteger(identity.student_id, 'student ID'),
          academicYearId: parseRegistryInteger(identity.academic_year_id, 'academic year ID'),
          termId: parseRegistryInteger(identity.term_id, 'term ID'),
          officialNumber: parseRegistryString(identity.official_number, 'official number'),
          createdAt,
          createdByUserId: parseOptionalRegistryInteger(identity.created_by_user_id, 'identity creator'),
        },
        version: {
          id: parseRegistryInteger(version.id, 'version ID'),
          officialBulletinId: parseRegistryInteger(version.official_bulletin_id, 'official bulletin ID'),
          versionNumber: parseRegistryInteger(version.version_number, 'version number'),
          sourceBulletinId: parseOptionalRegistryInteger(version.source_bulletin_id, 'source bulletin ID'),
          snapshot: parseRegistryJsonValue(version.snapshot, 'snapshot'),
          snapshotSchemaVersion: parseRegistryInteger(version.snapshot_schema_version, 'snapshot schema version'),
          canonicalizationVersion: parseRegistryInteger(version.canonicalization_version, 'canonicalization version'),
          snapshotSha256: parseRegistryString(version.snapshot_sha256, 'snapshot SHA-256'),
          manifest: parseRegistryManifest(version.manifest),
          signature: parseRegistryString(version.signature, 'manifest signature'),
          keyId: parseRegistryString(version.key_id, 'manifest key ID'),
          verificationTokenHash: parseRegistryString(version.verification_token_hash, 'verification token hash'),
          verificationTokenEnvelope: parseRegistryQrTokenEnvelope(version.verification_token_envelope),
          createdAt: versionCreatedAt,
          createdByUserId: parseOptionalRegistryInteger(version.created_by_user_id, 'version creator'),
        },
        state: state === 'first_issuance_succeeded'
          ? 'issued'
          : state === 'prepared' || state === 'published' || state === 'replaced' || state === 'revoked'
            ? state
            : null,
      };
    },
    async reserveIssuance(versionId, idempotencyKey, assertion) {
      const result = await db.execute(sql`
        SELECT *
        FROM public.reserve_official_bulletin_issuance(
          ${versionId},
          ${idempotencyKey},
          ${assertion}
        )
      `);
      const row = executeRow(result) as Parameters<typeof mapOfficialIssuanceRow>[0] | null;
      if (!row) throw new Error('Official bulletin reservation did not return a row.');
      return mapOfficialIssuanceRow(row);
    },
    async commitArchiveCommit(input) {
      await db.execute(sql`
        SELECT public.commit_official_bulletin_archive(
          ${input.issuanceId},
          ${input.versionId},
          ${input.idempotencyKey},
          ${input.commitment.sha256},
          ${input.commitment.storageKey},
          ${input.commitment.sizeBytes},
          ${input.assertion}
        )
      `);
    },
    async recordArchiveProof(input) {
      await db.execute(sql`
        SELECT public.record_official_bulletin_archive_proof(
          ${input.issuanceId},
          ${input.versionId},
          ${input.idempotencyKey},
          ${input.proof.sha256},
          ${input.proof.storageKey},
          ${input.proof.sizeBytes},
          ${input.proof.verifiedAt}::timestamptz,
          ${input.proof.verificationBasis},
          ${input.proof.writeDisposition},
          ${input.assertion}
        )
      `);
    },
    async markIssuanceBlocked(input) {
      await db.execute(sql`
        SELECT public.mark_official_bulletin_issuance_blocked(
          ${input.issuanceId},
          ${input.reasonCode},
          ${input.assertion}
        )
      `);
    },
    async resumeIssuance(input) {
      const result = await db.execute(sql`
        SELECT *
        FROM public.resume_official_bulletin_issuance(
          ${input.issuanceId},
          ${input.idempotencyKey},
          ${input.assertion}
        )
      `);
      const row = executeRow(result) as Parameters<typeof mapOfficialIssuanceRow>[0] | null;
      if (!row) throw new Error('Official bulletin resume did not return a row.');
      return mapOfficialIssuanceRow(row);
    },
    async failIssuance(input) {
      await db.execute(sql`
        SELECT public.fail_official_bulletin_issuance(
          ${input.issuanceId},
          ${input.assertion}
        )
      `);
    },
    async rectifyIssuance(input) {
      await db.execute(sql`
        SELECT public.rectify_official_bulletin(
          ${input.previousVersionId},
          ${input.successorVersionId},
          ${input.reason},
          ${input.assertion}
        )
      `);
    },
    async revokeIssuance(input) {
      await db.execute(sql`
        SELECT public.revoke_official_bulletin(
          ${input.versionId},
          ${input.reason},
          ${input.assertion}
        )
      `);
    },
    async completeIssuance(input) {
      await db.execute(sql`
        SELECT public.complete_official_bulletin_issuance(
          ${input.issuanceId},
          ${input.versionId},
          ${input.idempotencyKey},
          ${input.pdfSha256},
          ${input.pdfStorageKey},
          ${input.assertion}
        )
      `);
    },
  };
}

export interface OfficialBulletinPreparationReservation {
  readonly preparationId: string;
  readonly officialBulletinId: number;
  readonly officialNumber: string;
  readonly versionId: number;
  readonly versionNumber: number;
  readonly previousManifestSha256: string | null;
  readonly state: 'reserved' | 'prepared' | 'published' | 'completed' | 'abandoned';
}

export type OfficialBulletinAutomaticDecision =
  | 'first_issuance_reserved'
  | 'new_version_reserved'
  | 'recovered_preparation'
  | 'already_completed'
  | 'operation_abandoned'
  | 'duplicate_reserved'
  | 'recovered_issuance'
  | 'operation_failed'
  | 'operation_in_progress'
  | 'rectification_in_progress'
  | 'rectification_required'
  | 'version_revoked'
  | 'inconsistent';

export interface OfficialBulletinAutomaticReservation {
  readonly decision: OfficialBulletinAutomaticDecision;
  readonly preparationId: string | null;
  readonly issuanceId: number | null;
  readonly officialBulletinId: number | null;
  readonly officialNumber: string | null;
  readonly versionId: number | null;
  readonly versionNumber: number | null;
  readonly copyKind: 'first' | 'duplicate' | null;
  readonly copyNumber: number | null;
  readonly operationState: string | null;
  readonly replayed: boolean;
}

export interface OfficialBulletinPublicationRegistry {
  reserveAutomaticOperation(input: {
    readonly schoolId: number;
    readonly studentId: number;
    readonly academicYearId: number;
    readonly termId: number;
    readonly idempotencyKey: string;
    readonly requestSha256: string;
    readonly assertion: string;
  }): Promise<OfficialBulletinAutomaticReservation>;
  reservePreparation(input: {
    readonly schoolId: number;
    readonly studentId: number;
    readonly academicYearId: number;
    readonly termId: number;
    readonly preparationKey: string;
    readonly requestSha256: string;
    readonly assertion: string;
  }): Promise<OfficialBulletinPreparationReservation>;
  reserveEncryptionNonce(input: {
    readonly archiveKind: 'render_resources' | 'pdf';
    readonly preparationId: string | null;
    readonly issuanceId: number | null;
    readonly encryptionKeyId: string;
    readonly nonce: string;
    readonly storageKey: string;
    readonly assertion: string;
  }): Promise<void>;
  commitRenderArchive(input: {
    readonly preparationId: string;
    readonly storageKey: string;
    readonly plaintextSha256: string;
    readonly plaintextSizeBytes: number;
    readonly ciphertextSha256: string;
    readonly ciphertextSizeBytes: number;
    readonly encryptionKeyId: string;
    readonly nonce: string;
    readonly authTag: string;
    readonly assertion: string;
  }): Promise<void>;
  proveRenderArchive(input: {
    readonly preparationId: string;
    readonly ciphertextSha256: string;
    readonly ciphertextSizeBytes: number;
    readonly writeDisposition: 'created' | 'already_present';
    readonly assertion: string;
  }): Promise<void>;
  prepareVersion(input: {
    readonly preparationId: string;
    readonly preparationKey: string;
    readonly snapshot: unknown;
    readonly snapshotSchemaVersion: number;
    readonly snapshotSha256: string;
    readonly manifest: OfficialBulletinManifest;
    readonly signature: string;
    readonly manifestKeyId: string;
    readonly verificationTokenHash: string;
    readonly verificationTokenEnvelope: unknown;
    readonly assertion: string;
  }): Promise<{
    readonly officialBulletinId: number;
    readonly officialNumber: string;
    readonly versionId: number;
    readonly versionNumber: number;
    readonly state: 'prepared' | 'published' | 'completed';
  }>;
  commitArchiveEnvelope(input: {
    readonly issuanceId: number;
    readonly versionId: number;
    readonly idempotencyKey: string;
    readonly pdfSha256: string;
    readonly pdfSizeBytes: number;
    readonly storageKey: string;
    readonly ciphertextSha256: string;
    readonly ciphertextSizeBytes: number;
    readonly encryptionKeyId: string;
    readonly nonce: string;
    readonly authTag: string;
    readonly assertion: string;
  }): Promise<void>;
  proveArchiveEnvelope(input: {
    readonly issuanceId: number;
    readonly versionId: number;
    readonly idempotencyKey: string;
    readonly ciphertextSha256: string;
    readonly ciphertextSizeBytes: number;
    readonly writeDisposition: 'created' | 'already_present';
    readonly assertion: string;
  }): Promise<void>;
  closePreparation(input: {
    readonly preparationId: string;
    readonly reasonCode: 'IRRECOVERABLE_RENDER' | 'SOURCE_DATA_INVALID' | 'POLICY_ABORTED' | 'OTHER';
    readonly assertion: string;
  }): Promise<void>;
  readVersion(versionId: number, assertion: string): Promise<unknown | null>;
  readPreparationRecovery?(input: {
    readonly preparationId: string;
    readonly assertion: string;
  }): Promise<unknown | null>;
  readIssuanceRecovery?(input: {
    readonly versionId: number;
    readonly issuanceId: number;
    readonly assertion: string;
  }): Promise<unknown | null>;
  readHistory(input: {
    readonly schoolId: number;
    readonly studentId: number;
    readonly academicYearId: number;
    readonly termId: number;
    readonly assertion: string;
  }): Promise<unknown | null>;
}

export interface OfficialBulletinSecureIssuanceInput {
  readonly request: AuthRequest;
  readonly targetSchoolId: number;
  readonly sourceBulletinId: number;
  readonly idempotencyKey: string;
  readonly recoverExisting?: boolean;
  readonly trustedSourceData?: BulletinPdfData;
  readonly automaticRequestSha256?: string;
  readonly resume?: {
    readonly preparationId: string;
    readonly issuanceId?: number;
  };
}

export interface OfficialBulletinSecureDuplicateInput {
  readonly request: AuthRequest;
  readonly targetSchoolId: number;
  readonly sourceBulletinId?: number;
  readonly versionId: number;
  readonly idempotencyKey: string;
}

export interface OfficialBulletinSecureIssuanceResult {
  readonly issuance: OfficialBulletinIssuanceRecord;
  readonly preparationId: string | null;
  readonly officialBulletinId: number;
  readonly pdfBytes: Buffer;
  readonly resumed: boolean;
}

export interface OfficialBulletinSecureAutomaticIssuanceInput {
  readonly request: AuthRequest;
  readonly targetSchoolId: number;
  readonly studentId: number;
  readonly academicYearId: number;
  readonly termId: number;
  readonly sourceBulletinId?: number;
  readonly idempotencyKey: string;
}

export interface OfficialBulletinSecureAutomaticIssuanceResult
  extends OfficialBulletinSecureIssuanceResult {
  readonly decision: OfficialBulletinAutomaticDecision;
}

export interface OfficialBulletinSecureIssuanceOrchestrator {
  issueFirst(
    input: OfficialBulletinSecureIssuanceInput,
    onDiagnosticStage?: (
      stage: OfficialBulletinIssuanceDiagnosticStage,
      substage?: string,
    ) => void,
  ): Promise<OfficialBulletinSecureIssuanceResult>;
  issueDuplicate(
    input: OfficialBulletinSecureDuplicateInput,
  ): Promise<OfficialBulletinSecureIssuanceResult>;
  issueAutomatically(
    input: OfficialBulletinSecureAutomaticIssuanceInput,
    onDiagnosticStage?: (
      stage: OfficialBulletinIssuanceDiagnosticStage,
      substage?: string,
    ) => void,
  ): Promise<OfficialBulletinSecureAutomaticIssuanceResult>;
}

export interface OfficialBulletinSecureIssuanceDependencies {
  readonly issuanceRegistry: OfficialBulletinIssuanceRegistry;
  readonly publicationRegistry: OfficialBulletinPublicationRegistry;
  readonly encryptedArchive: OfficialBulletinEncryptedArchiveService;
  readonly dataProvider: BulletinPdfDataProvider;
  readonly environment?: OfficialBulletinIssuanceEnvironment;
  readonly keyring?: OfficialBulletinKeyring;
  readonly assertionKeyring?: OfficialBulletinAssertionKeyring;
  readonly qrTokenCipher?: OfficialBulletinQrTokenCipher;
  readonly renderResourceLoader?: (
    data: BulletinPdfData,
    onDiagnosticSubstage?: (substage: string) => void,
  ) => Promise<OfficialBulletinSnapshotRenderResourceInput>;
}

export type OfficialBulletinIssuanceEnvironment = OfficialBulletinKeyringEnvironment
  & Readonly<Record<string, string | undefined>>;

function firstDatabaseRow(result: unknown): Record<string, unknown> {
  if (!result || typeof result !== 'object' || !('rows' in result)) {
    throw new Error('The official bulletin registry returned an invalid result.');
  }
  const rows = result.rows;
  if (!Array.isArray(rows) || rows.length !== 1) {
    throw new Error('The official bulletin registry did not return exactly one row.');
  }
  const row: unknown = rows[0];
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    throw new Error('The official bulletin registry returned an invalid row.');
  }
  return row as Record<string, unknown>;
}

function parseRegistryInteger(value: unknown, field: string): number {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^[1-9]\d*$/.test(value)
      ? Number(value)
      : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`The official bulletin registry returned an invalid ${field}.`);
  }
  return parsed;
}

function parseRegistryObject(value: unknown, field: string): Record<string, unknown> {
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new Error(`The official bulletin registry returned invalid JSON for ${field}.`);
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`The official bulletin registry returned an invalid ${field}.`);
  }
  return parsed as Record<string, unknown>;
}

function parseRegistryString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`The official bulletin registry returned an invalid ${field}.`);
  }
  return value;
}

function parseRegistryQrTokenEnvelope(value: unknown): OfficialBulletinQrTokenEnvelope {
  const envelope = parseRegistryObject(value, 'verification token envelope');
  if (
    envelope.version !== 1
    || envelope.algorithm !== 'AES-256-GCM'
    || typeof envelope.keyId !== 'string'
    || typeof envelope.nonce !== 'string'
    || typeof envelope.ciphertext !== 'string'
    || typeof envelope.authTag !== 'string'
  ) {
    throw new Error('The official bulletin registry returned an invalid verification token envelope.');
  }
  return {
    version: 1,
    algorithm: 'AES-256-GCM',
    keyId: envelope.keyId,
    nonce: envelope.nonce,
    ciphertext: envelope.ciphertext,
    authTag: envelope.authTag,
  };
}

function parseOptionalRegistryString(value: unknown, field: string): string | null {
  return value == null ? null : parseRegistryString(value, field);
}

function parseRegistryJsonValue(value: unknown, field: string): OfficialBulletinJsonValue {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    return value.map((entry) => parseRegistryJsonValue(entry, field));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, parseRegistryJsonValue(entry, field)]),
    );
  }
  throw new Error(`The official bulletin registry returned invalid JSON for ${field}.`);
}

function parseOptionalRegistryInteger(value: unknown, field: string): number | null {
  return value == null ? null : parseRegistryInteger(value, field);
}

function parseRegistryTimestamp(value: unknown, field: string): string {
  const parsed = value instanceof Date
    ? value
    : typeof value === 'string'
      ? new Date(value)
      : null;
  if (!parsed || !Number.isFinite(parsed.getTime())) {
    throw new Error(`The official bulletin registry returned an invalid ${field}.`);
  }
  return parsed.toISOString();
}

function parseRegistryManifest(value: unknown): OfficialBulletinManifest {
  const manifest = parseRegistryObject(value, 'signed manifest');
  if (
    manifest.domain !== 'ecoletrack.official-bulletin'
    || manifest.manifestVersion !== 1
    || manifest.canonicalizationVersion !== 2
    || manifest.signatureAlgorithm !== 'Ed25519'
    || typeof manifest.officialNumber !== 'string'
    || (manifest.previousManifestSha256 !== null
      && typeof manifest.previousManifestSha256 !== 'string')
    || typeof manifest.signedAt !== 'string'
    || typeof manifest.keyId !== 'string'
  ) {
    throw new Error('The official bulletin registry returned an invalid signed manifest.');
  }
  return {
    domain: manifest.domain,
    manifestVersion: manifest.manifestVersion,
    canonicalizationVersion: manifest.canonicalizationVersion,
    signatureAlgorithm: manifest.signatureAlgorithm,
    officialBulletinId: parseRegistryInteger(manifest.officialBulletinId, 'manifest bulletin ID'),
    officialNumber: manifest.officialNumber,
    versionNumber: parseRegistryInteger(manifest.versionNumber, 'manifest version number'),
    snapshotSchemaVersion: parseRegistryInteger(manifest.snapshotSchemaVersion, 'manifest snapshot schema version'),
    schoolId: parseRegistryInteger(manifest.schoolId, 'manifest school ID'),
    studentId: parseRegistryInteger(manifest.studentId, 'manifest student ID'),
    academicYearId: parseRegistryInteger(manifest.academicYearId, 'manifest academic year ID'),
    termId: parseRegistryInteger(manifest.termId, 'manifest term ID'),
    snapshotSha256: parseRegistryString(manifest.snapshotSha256, 'manifest snapshot SHA-256'),
    previousManifestSha256: parseOptionalRegistryString(
      manifest.previousManifestSha256,
      'previous manifest SHA-256',
    ),
    signedAt: manifest.signedAt,
    keyId: manifest.keyId,
  };
}

function stringifyRegistryJson(value: unknown, field: string): string {
  const serialized = JSON.stringify(value);
  if (typeof serialized !== 'string') {
    throw new Error(`The official bulletin ${field} is not JSON serializable.`);
  }
  return serialized;
}

function canonicalBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

function decodeCanonicalBase64Url(value: unknown, field: string): Buffer {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      `The recovered render resource ${field} is not canonical base64url.`,
    );
  }
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      `The recovered render resource ${field} is not canonical base64url.`,
    );
  }
  return bytes;
}

function serializeRenderResourceBundle(
  resources: OfficialBulletinSnapshotRenderResourceInput,
): Buffer {
  return Buffer.from(`ECOLETRACK_RENDER_RESOURCES_V1\n${JSON.stringify({
    template: canonicalBase64Url(resources.templateBytes),
    fonts: {
      regular: canonicalBase64Url(resources.fonts.regular),
      bold: canonicalBase64Url(resources.fonts.bold),
      boldItalic: canonicalBase64Url(resources.fonts.boldItalic),
    },
    logo: resources.logo
      ? {
        sourcePath: resources.logo.sourcePath,
        bytes: canonicalBase64Url(resources.logo.bytes),
      }
      : null,
  })}`, 'utf8');
}

function deserializeRenderResourceBundle(bytes: Uint8Array): OfficialBulletinSnapshotRenderResourceInput {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const prefix = 'ECOLETRACK_RENDER_RESOURCES_V1\n';
  if (!text.startsWith(prefix)) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The encrypted render archive uses an unsupported resource bundle format.',
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text.slice(prefix.length));
  } catch {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The encrypted render archive does not contain valid resource metadata.',
    );
  }
  const bundle = parseRegistryObject(value, 'render resource bundle');
  const fonts = parseRegistryObject(bundle.fonts, 'render fonts');
  const logo = bundle.logo == null ? null : parseRegistryObject(bundle.logo, 'render logo');
  const resources: OfficialBulletinSnapshotRenderResourceInput = {
    templateBytes: decodeCanonicalBase64Url(bundle.template, 'template'),
    fonts: {
      regular: decodeCanonicalBase64Url(fonts.regular, 'regular font'),
      bold: decodeCanonicalBase64Url(fonts.bold, 'bold font'),
      boldItalic: decodeCanonicalBase64Url(fonts.boldItalic, 'bold-italic font'),
    },
    logo: logo === null
      ? null
      : {
        sourcePath: parseRegistryString(logo.sourcePath, 'render logo source path'),
        bytes: decodeCanonicalBase64Url(logo.bytes, 'logo'),
      },
  };
  if (!serializeRenderResourceBundle(resources).equals(Buffer.from(bytes))) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The encrypted render resource bundle is not in its canonical form.',
    );
  }
  return resources;
}

function parseRecoveryObject(value: unknown, field: string): Record<string, unknown> {
  if (value == null) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
      `The 0164 ${field} recovery result is unavailable.`,
    );
  }
  return parseRegistryObject(value, field);
}

function parseEncryptedArchiveMetadata(
  value: unknown,
  identity: {
    readonly archiveKind: 'render_resources' | 'pdf';
    readonly preparationId: string | null;
    readonly issuanceId: number | null;
    readonly schoolId: number;
    readonly officialBulletinId: number | null;
    readonly versionId: number | null;
  },
): OfficialBulletinEncryptedArchiveMetadata {
  const row = parseRecoveryObject(value, 'encrypted archive commitment');
  if (
    row.encryptionAlgorithm !== 'AES-256-GCM'
    || row.aadVersion !== 1
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The persisted encrypted archive algorithm or AAD version is unsupported.',
    );
  }
  return {
    ...identity,
    encryptionKeyId: parseRegistryString(row.encryptionKeyId, 'archive encryption key ID'),
    nonce: parseRegistryString(row.nonce, 'archive nonce'),
    storageKey: parseRegistryString(row.storageKey, 'archive storage key'),
    aadVersion: 1,
    plaintextSha256: parseRegistryString(row.plaintextSha256, 'archive plaintext SHA-256'),
    plaintextSizeBytes: parseRegistryInteger(row.plaintextSizeBytes, 'archive plaintext size'),
    ciphertextSha256: parseRegistryString(row.ciphertextSha256, 'archive ciphertext SHA-256'),
    ciphertextSizeBytes: parseRegistryInteger(row.ciphertextSizeBytes, 'archive ciphertext size'),
    authTag: parseRegistryString(row.authTag, 'archive authentication tag'),
  };
}

function archiveWriteDisposition(value: unknown): 'created' | 'already_present' {
  if (value !== 'created' && value !== 'already_present') {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The persisted archive proof has no valid storage write disposition.',
    );
  }
  return value;
}

interface RecoveredPlainArchiveProof {
  readonly verificationBasis: 'provided_pdf_bytes' | 'expected_sha256';
  readonly writeDisposition: 'created' | 'already_present';
  readonly verifiedAt: string;
}

function recoverPlainArchiveProof(
  issuance: Record<string, unknown>,
  commitment: OfficialBulletinEncryptedArchiveMetadata,
): RecoveredPlainArchiveProof | null {
  if (issuance.archiveSha256 == null) {
    if (
      issuance.archiveStorageKey != null
      || issuance.archiveSizeBytes != null
      || issuance.archiveVerifiedAt != null
      || issuance.archiveVerificationBasis != null
      || issuance.archiveWriteDisposition != null
      || issuance.archiveAttestationNumber != null
    ) {
      throw new OfficialBulletinIssuanceServiceError(
        'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
        'The persisted plaintext archive proof is incomplete.',
      );
    }
    return null;
  }
  const verifiedAt = typeof issuance.archiveVerifiedAt === 'string'
    ? new Date(issuance.archiveVerifiedAt)
    : new Date(Number.NaN);
  const verificationBasis = issuance.archiveVerificationBasis;
  if (
    issuance.archiveSha256 !== commitment.plaintextSha256
    || issuance.archiveStorageKey !== commitment.storageKey
    || parseRegistryInteger(issuance.archiveSizeBytes, 'recovered plaintext archive size')
      !== commitment.plaintextSizeBytes
    || (verificationBasis !== 'provided_pdf_bytes' && verificationBasis !== 'expected_sha256')
    || !Number.isFinite(verifiedAt.getTime())
    || parseRegistryInteger(issuance.archiveAttestationNumber, 'recovered archive attestation number') !== 1
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The persisted plaintext archive proof does not match the encrypted archive commitment.',
    );
  }
  return {
    verificationBasis,
    writeDisposition: archiveWriteDisposition(issuance.archiveWriteDisposition),
    verifiedAt: verifiedAt.toISOString(),
  };
}

function buildAssertionV2(
  keyring: OfficialBulletinAssertionKeyring,
  identity: ReturnType<typeof resolveVerifiedAssertionIdentity>,
  operation: Parameters<OfficialBulletinAssertionKeyring['createV2']>[0]['operation'],
  fields: Parameters<OfficialBulletinAssertionKeyring['createV2']>[0]['fields'],
): string {
  return keyring.createV2({ ...identity, operation, fields }).encoded;
}

export function createPostgresOfficialBulletinPublicationRegistry():
  OfficialBulletinPublicationRegistry {
  const readJsonResult = async (result: unknown): Promise<unknown | null> => {
    const row = firstDatabaseRow(result);
    if (!('result' in row)) {
      throw new Error('The official bulletin registry read returned an invalid row.');
    }
    return row.result ?? null;
  };

  return {
    async reservePreparation(input) {
      const row = firstDatabaseRow(await db.execute(sql`
        SELECT *
        FROM public.reserve_official_bulletin_preparation(
          ${input.schoolId},
          ${input.studentId},
          ${input.academicYearId},
          ${input.termId},
          ${input.preparationKey},
          ${input.requestSha256},
          ${input.assertion}
        )
      `));
      if (
        typeof row.preparation_id !== 'string'
        || typeof row.official_number !== 'string'
        || typeof row.state !== 'string'
        || (
          row.previous_manifest_sha256 !== null
          && typeof row.previous_manifest_sha256 !== 'string'
        )
        || !['reserved', 'prepared', 'published', 'completed', 'abandoned'].includes(row.state)
      ) {
        throw new Error('The official bulletin preparation reservation is malformed.');
      }
      return {
        preparationId: row.preparation_id,
        officialBulletinId: parseRegistryInteger(row.official_bulletin_id, 'official bulletin ID'),
        officialNumber: row.official_number,
        versionId: parseRegistryInteger(row.version_id, 'version ID'),
        versionNumber: parseRegistryInteger(row.version_number, 'version number'),
        previousManifestSha256: parseOptionalRegistryString(
          row.previous_manifest_sha256,
          'previous manifest SHA-256',
        ),
        state: row.state as OfficialBulletinPreparationReservation['state'],
      };
    },
    async reserveAutomaticOperation(input) {
      const row = firstDatabaseRow(await db.execute(sql`
        SELECT *
        FROM public.reserve_official_bulletin_operation_v1(
          ${input.schoolId},
          ${input.studentId},
          ${input.academicYearId},
          ${input.termId},
          ${input.idempotencyKey},
          ${input.requestSha256},
          ${input.assertion}
        )
      `));
      const decisions: readonly OfficialBulletinAutomaticDecision[] = [
        'first_issuance_reserved',
        'new_version_reserved',
        'recovered_preparation',
        'already_completed',
        'operation_abandoned',
        'duplicate_reserved',
        'recovered_issuance',
        'operation_failed',
        'operation_in_progress',
        'rectification_in_progress',
        'rectification_required',
        'version_revoked',
        'inconsistent',
      ];
      if (
        typeof row.operation_decision !== 'string'
        || !decisions.includes(row.operation_decision as OfficialBulletinAutomaticDecision)
        || typeof row.replayed !== 'boolean'
        || (
          row.preparation_id !== null
          && typeof row.preparation_id !== 'string'
        )
        || (
          row.official_number !== null
          && typeof row.official_number !== 'string'
        )
        || (
          row.copy_kind !== null
          && row.copy_kind !== 'first'
          && row.copy_kind !== 'duplicate'
        )
        || (
          row.operation_state !== null
          && typeof row.operation_state !== 'string'
        )
      ) {
        throw new Error('The automatic official bulletin reservation returned an invalid row.');
      }
      const optionalInteger = (value: unknown, field: string): number | null => (
        value === null ? null : parseRegistryInteger(value, field)
      );
      const nullableString = (value: unknown, field: string): string | null => (
        value === null ? null : parseRegistryString(value, field)
      );
      const parseCopyKind = (value: unknown): 'first' | 'duplicate' | null => {
        if (value === null) return null;
        if (value === 'first' || value === 'duplicate') return value;
        throw new Error('The automatic official bulletin reservation returned an invalid copy kind.');
      };
      return {
        decision: row.operation_decision as OfficialBulletinAutomaticDecision,
        preparationId: nullableString(row.preparation_id, 'preparation ID'),
        issuanceId: optionalInteger(row.issuance_id, 'issuance ID'),
        officialBulletinId: optionalInteger(row.official_bulletin_id, 'official bulletin ID'),
        officialNumber: nullableString(row.official_number, 'official number'),
        versionId: optionalInteger(row.version_id, 'version ID'),
        versionNumber: optionalInteger(row.version_number, 'version number'),
        copyKind: parseCopyKind(row.copy_kind),
        copyNumber: optionalInteger(row.copy_number, 'copy number'),
        operationState: nullableString(row.operation_state, 'operation state'),
        replayed: row.replayed,
      };
    },
    async reserveEncryptionNonce(input) {
      await db.execute(sql`
        SELECT public.reserve_official_bulletin_encryption_nonce_v2(
          ${input.archiveKind},
          ${input.preparationId}::uuid,
          ${input.issuanceId},
          ${input.encryptionKeyId},
          ${input.nonce},
          ${input.storageKey},
          ${input.assertion}
        )
      `);
    },
    async commitRenderArchive(input) {
      await db.execute(sql`
        SELECT public.commit_official_bulletin_render_archive_v2(
          ${input.preparationId}::uuid,
          ${input.storageKey},
          ${input.plaintextSha256},
          ${input.plaintextSizeBytes},
          ${input.ciphertextSha256},
          ${input.ciphertextSizeBytes},
          ${input.encryptionKeyId},
          ${input.nonce},
          ${input.authTag},
          ${input.assertion}
        )
      `);
    },
    async proveRenderArchive(input) {
      await db.execute(sql`
        SELECT public.prove_official_bulletin_render_archive_v2(
          ${input.preparationId}::uuid,
          ${input.ciphertextSha256},
          ${input.ciphertextSizeBytes},
          ${input.writeDisposition},
          ${input.assertion}
        )
      `);
    },
    async prepareVersion(input) {
      const row = firstDatabaseRow(await db.execute(sql`
        SELECT *
        FROM public.prepare_official_bulletin_version_v2(
          ${input.preparationId}::uuid,
          ${input.preparationKey},
          ${stringifyRegistryJson(input.snapshot, 'snapshot')}::jsonb,
          ${input.snapshotSchemaVersion},
          ${input.snapshotSha256},
          ${stringifyRegistryJson(input.manifest, 'manifest')}::jsonb,
          ${input.signature},
          ${input.manifestKeyId},
          ${input.verificationTokenHash},
          ${stringifyRegistryJson(input.verificationTokenEnvelope, 'verification token envelope')}::jsonb,
          ${input.assertion}
        )
      `));
      if (
        typeof row.official_number !== 'string'
        || typeof row.state !== 'string'
        || !['prepared', 'published', 'completed'].includes(row.state)
      ) {
        throw new Error('The official bulletin version preparation result is malformed.');
      }
      return {
        officialBulletinId: parseRegistryInteger(row.official_bulletin_id, 'official bulletin ID'),
        officialNumber: row.official_number,
        versionId: parseRegistryInteger(row.version_id, 'version ID'),
        versionNumber: parseRegistryInteger(row.version_number, 'version number'),
        state: row.state as 'prepared' | 'published' | 'completed',
      };
    },
    async commitArchiveEnvelope(input) {
      await db.execute(sql`
        SELECT public.commit_official_bulletin_archive_envelope_v2(
          ${input.issuanceId},
          ${input.versionId},
          ${input.idempotencyKey},
          ${input.pdfSha256},
          ${input.pdfSizeBytes},
          ${input.storageKey},
          ${input.ciphertextSha256},
          ${input.ciphertextSizeBytes},
          ${input.encryptionKeyId},
          ${input.nonce},
          ${input.authTag},
          ${input.assertion}
        )
      `);
    },
    async proveArchiveEnvelope(input) {
      await db.execute(sql`
        SELECT public.prove_official_bulletin_archive_envelope_v2(
          ${input.issuanceId},
          ${input.versionId},
          ${input.idempotencyKey},
          ${input.ciphertextSha256},
          ${input.ciphertextSizeBytes},
          ${input.writeDisposition},
          ${input.assertion}
        )
      `);
    },
    async closePreparation(input) {
      await db.execute(sql`
        SELECT public.close_official_bulletin_preparation_v2(
          ${input.preparationId}::uuid,
          ${input.reasonCode},
          ${input.assertion}
        )
      `);
    },
    async readVersion(versionId, assertion) {
      return readJsonResult(await db.execute(sql`
        SELECT public.read_authorized_official_bulletin_version_v2(
          ${versionId},
          ${assertion}
        ) AS result
      `));
    },
    async readPreparationRecovery(input) {
      return readJsonResult(await db.execute(sql`
        SELECT public.read_authorized_official_bulletin_preparation_recovery_v2(
          ${input.preparationId}::uuid,
          ${input.assertion}
        ) AS result
      `));
    },
    async readIssuanceRecovery(input) {
      return readJsonResult(await db.execute(sql`
        SELECT public.read_authorized_official_bulletin_issuance_recovery_v2(
          ${input.versionId},
          ${input.issuanceId},
          ${input.assertion}
        ) AS result
      `));
    },
    async readHistory(input) {
      return readJsonResult(await db.execute(sql`
        SELECT public.read_authorized_official_bulletin_history_v3(
          ${input.schoolId},
          ${input.studentId},
          ${input.academicYearId},
          ${input.termId},
          ${input.assertion}
        ) AS result
      `));
    },
  };
}

export interface ReadOfficialBulletinPreparationRecoveryInput {
  readonly request: AuthRequest;
  readonly targetSchoolId: number;
  readonly preparationId: string;
  readonly preparationKey: string;
  readonly requestSha256: string;
  readonly studentId: number;
  readonly academicYearId: number;
  readonly termId: number;
}

export interface ReadOfficialBulletinIssuanceRecoveryInput {
  readonly request: AuthRequest;
  readonly targetSchoolId: number;
  readonly officialBulletinId: number;
  readonly versionId: number;
  readonly issuanceId: number;
  readonly idempotencyKey: string;
}

export interface ReadOfficialBulletinHistoryInput {
  readonly request: AuthRequest;
  readonly targetSchoolId: number;
  readonly studentId: number;
  readonly academicYearId: number;
  readonly termId: number;
}

export interface CloseOfficialBulletinPreparationInput
  extends ReadOfficialBulletinHistoryInput {
  readonly preparationId: string;
  readonly reasonCode: 'IRRECOVERABLE_RENDER' | 'SOURCE_DATA_INVALID' | 'POLICY_ABORTED' | 'OTHER';
}

export function createOfficialBulletinRecoveryReader(dependencies: {
  readonly registry: OfficialBulletinPublicationRegistry;
  readonly environment?: OfficialBulletinKeyringEnvironment;
  readonly assertionKeyring?: OfficialBulletinAssertionKeyring;
}) {
  const environment = dependencies.environment ?? process.env;
  const getAssertionKeyring = () => dependencies.assertionKeyring
    ?? loadOfficialBulletinAssertionKeyring(environment);

  return {
    async readPreparation(input: ReadOfficialBulletinPreparationRecoveryInput): Promise<unknown | null> {
      assertAuthorizedOfficialBulletinAction({
        request: input.request,
        targetSchoolId: input.targetSchoolId,
        action: 'issue',
      });
      if (!dependencies.registry.readPreparationRecovery) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The PostgreSQL registry does not expose the 0164 preparation recovery reader.',
        );
      }
      const assertionIdentity = resolveVerifiedAssertionIdentity({
        context: input.request.user?.accessContext,
        claims: input.request.user?.accessClaims,
      });
      const assertion = getAssertionKeyring().createV2({
        ...assertionIdentity,
        operation: 'read_preparation_recovery',
        fields: {
          preparationId: input.preparationId,
          preparationKey: input.preparationKey,
          requestSha256: input.requestSha256,
          targetSchoolId: input.targetSchoolId,
          studentId: input.studentId,
          academicYearId: input.academicYearId,
          termId: input.termId,
        },
      }).encoded;
      return dependencies.registry.readPreparationRecovery({
        preparationId: input.preparationId,
        assertion,
      });
    },
    async readIssuance(input: ReadOfficialBulletinIssuanceRecoveryInput): Promise<unknown | null> {
      assertAuthorizedOfficialBulletinAction({
        request: input.request,
        targetSchoolId: input.targetSchoolId,
        action: 'issue',
      });
      if (!dependencies.registry.readIssuanceRecovery) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The PostgreSQL registry does not expose the 0164 issuance recovery reader.',
        );
      }
      const assertionIdentity = resolveVerifiedAssertionIdentity({
        context: input.request.user?.accessContext,
        claims: input.request.user?.accessClaims,
      });
      const assertion = getAssertionKeyring().createV2({
        ...assertionIdentity,
        operation: 'read_issuance_recovery',
        fields: {
          versionId: input.versionId,
          issuanceId: input.issuanceId,
          officialBulletinId: input.officialBulletinId,
          targetSchoolId: input.targetSchoolId,
          idempotencyKey: input.idempotencyKey,
        },
      }).encoded;
      return dependencies.registry.readIssuanceRecovery({
        versionId: input.versionId,
        issuanceId: input.issuanceId,
        assertion,
      });
    },
    async readHistory(input: ReadOfficialBulletinHistoryInput): Promise<unknown | null> {
      assertAuthorizedOfficialBulletinAction({
        request: input.request,
        targetSchoolId: input.targetSchoolId,
        action: 'issue',
      });
      if (!dependencies.registry.readHistory) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The PostgreSQL registry does not expose the authorized bulletin history reader.',
        );
      }
      const assertionIdentity = resolveVerifiedAssertionIdentity({
        context: input.request.user?.accessContext,
        claims: input.request.user?.accessClaims,
      });
      const assertion = getAssertionKeyring().createV2({
        ...assertionIdentity,
        operation: 'read_history',
        fields: {
          targetSchoolId: input.targetSchoolId,
          studentId: input.studentId,
          academicYearId: input.academicYearId,
          termId: input.termId,
        },
      }).encoded;
      return dependencies.registry.readHistory({
        schoolId: input.targetSchoolId,
        studentId: input.studentId,
        academicYearId: input.academicYearId,
        termId: input.termId,
        assertion,
      });
    },
    async closePreparation(input: CloseOfficialBulletinPreparationInput): Promise<void> {
      const actor = assertAuthorizedOfficialBulletinAction({
        request: input.request,
        targetSchoolId: input.targetSchoolId,
        action: 'issue',
      });
      if (actor.role !== 'super_admin') {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ACTION_FORBIDDEN',
          'Only a Super Admin may explicitly abandon an official preparation.',
        );
      }
      if (!dependencies.registry.closePreparation || !dependencies.registry.readHistory) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The PostgreSQL registry does not expose preparation closure and history readers.',
        );
      }
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
          .test(input.preparationId)
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
          'The preparation identifier is invalid.',
        );
      }
      const assertionIdentity = resolveVerifiedAssertionIdentity({
        context: input.request.user?.accessContext,
        claims: input.request.user?.accessClaims,
      });
      const historyAssertion = getAssertionKeyring().createV2({
        ...assertionIdentity,
        operation: 'read_history',
        fields: {
          targetSchoolId: input.targetSchoolId,
          studentId: input.studentId,
          academicYearId: input.academicYearId,
          termId: input.termId,
        },
      }).encoded;
      const historyValue = await dependencies.registry.readHistory({
        schoolId: input.targetSchoolId,
        studentId: input.studentId,
        academicYearId: input.academicYearId,
        termId: input.termId,
        assertion: historyAssertion,
      });
      if (historyValue == null) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_NOT_FOUND',
          'No official preparation exists for the requested identity.',
        );
      }
      const history = parseRecoveryObject(historyValue, 'official bulletin history');
      const preparations = historyRows(history.preparations, 'preparations');
      const preparation = preparations.find(
        (row) => row.preparationId === input.preparationId,
      );
      if (
        !preparation
        || typeof preparation.preparationKey !== 'string'
        || typeof preparation.requestSha256 !== 'string'
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_NOT_FOUND',
          'The preparation is not part of the authorized bulletin identity.',
        );
      }
      const assertion = getAssertionKeyring().createV2({
        ...assertionIdentity,
        operation: 'close_preparation',
        fields: {
          preparationId: input.preparationId,
          preparationKey: preparation.preparationKey,
          requestSha256: preparation.requestSha256,
          officialBulletinId: parseRegistryInteger(
            preparation.officialBulletinId,
            'preparation official bulletin ID',
          ),
          officialNumber: parseRegistryString(
            preparation.officialNumber,
            'preparation official number',
          ),
          versionId: parseRegistryInteger(preparation.versionId, 'preparation version ID'),
          versionNumber: parseRegistryInteger(
            preparation.versionNumber,
            'preparation version number',
          ),
          targetSchoolId: input.targetSchoolId,
          studentId: input.studentId,
          academicYearId: input.academicYearId,
          termId: input.termId,
          closureReasonCode: input.reasonCode,
        },
      }).encoded;
      await dependencies.registry.closePreparation({
        preparationId: input.preparationId,
        reasonCode: input.reasonCode,
        assertion,
      });
    },
  };
}

export interface OfficialBulletinIssuanceServiceDependencies {
  readonly registry: OfficialBulletinIssuanceRegistry;
  readonly archive?: OfficialBulletinArchiveService;
  readonly renderPdf: (request: OfficialBulletinPdfRenderRequest) => Promise<Uint8Array>;
  readonly publicationRegistry?: OfficialBulletinPublicationRegistry;
  readonly encryptedArchive?: OfficialBulletinEncryptedArchiveService;
  readonly dataProvider?: BulletinPdfDataProvider;
  readonly environment?: OfficialBulletinIssuanceEnvironment;
  readonly trustRegistry?: OfficialBulletinTrustRegistry;
  readonly qrTokenCipher?: OfficialBulletinQrTokenCipher;
  readonly assertionKeyring?: OfficialBulletinAssertionKeyring;
}

export interface ResumeOfficialBulletinIssuanceInput {
  readonly issuanceId: OfficialBulletinPersistedId;
  readonly versionId: OfficialBulletinPersistedId;
  readonly idempotencyKey: string;
  readonly assertion: string;
}

export interface FailOfficialBulletinIssuanceInput {
  readonly issuanceId: OfficialBulletinPersistedId;
  readonly assertion: string;
}

export interface RectifyOfficialBulletinInput {
  readonly request: AuthRequest;
  readonly targetSchoolId: OfficialBulletinPersistedId;
  readonly previousVersionId: OfficialBulletinPersistedId;
  readonly successorVersionId: OfficialBulletinPersistedId;
  readonly reason: string;
}

export interface RevokeOfficialBulletinInput {
  readonly request: AuthRequest;
  readonly targetSchoolId: OfficialBulletinPersistedId;
  readonly versionId: OfficialBulletinPersistedId;
  readonly reason: string;
}

export interface IssueOfficialBulletinInput {
  readonly request: AuthRequest;
  readonly targetSchoolId: number;
  readonly versionId: OfficialBulletinPersistedId;
  readonly requestedCopyKind: OfficialBulletinCopyKind;
  readonly idempotencyKey: string;
}

export interface OfficialBulletinIssuanceResult {
  readonly issuance: OfficialBulletinIssuanceRecord;
  readonly archive: OfficialBulletinArchiveAttestation;
  readonly resumed: boolean;
  readonly officialStatus: 'valid' | 'awaiting_rectification';
}

function isPositiveSafeInteger(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0;
}

export function resolveCompletedOfficialBulletinStatus(input: {
  readonly copyKind: OfficialBulletinCopyKind;
  readonly versionNumber: number;
  readonly versionState: OfficialBulletinVersionState | null;
}): OfficialBulletinIssuanceResult['officialStatus'] | null {
  if (input.versionState === 'issued') return 'valid';
  if (
    input.versionState === 'published'
    && input.versionNumber > 1
    && input.copyKind === 'first'
  ) {
    return 'awaiting_rectification';
  }
  return null;
}

export function assertAuthorizedOfficialBulletinAction(input: {
  readonly request: AuthRequest;
  readonly targetSchoolId: number;
  readonly action: OfficialBulletinAdministrativeAction;
  readonly reason?: string;
}): OfficialBulletinAuthorizedActor {
  const { request, targetSchoolId, action, reason } = input;
  const user = request.user;
  const context = user?.accessContext;
  const claims = user?.accessClaims;

  if (
    !user
    || user.simulated === true
    || !isPositiveSafeInteger(user.id)
    || !claims
    || claims.sub !== String(user.id)
    || !claims.sid
    || !Number.isSafeInteger(claims.exp)
    || claims.exp <= Math.floor(Date.now() / 1000)
    || !context
    || context.identity.userId !== user.id
    || !isPositiveSafeInteger(targetSchoolId)
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'UNAUTHENTICATED_ACTOR',
      'An active, non-simulated server-authenticated access context is required.',
    );
  }

  if (action === 'rectify' || action === 'revoke') {
    if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 1000) {
      throw new OfficialBulletinIssuanceServiceError(
        'ADMINISTRATIVE_REASON_REQUIRED',
        'Rectification and revocation require a non-empty reason of at most 1000 characters.',
      );
    }
  }

  if (context.kind === 'local') {
    if (
      user.role !== 'school_admin'
      || context.active.role !== 'school_admin'
      || user.role !== context.active.role
      || context.active.schoolId !== targetSchoolId
      || user.schoolId !== targetSchoolId
      || !isPositiveSafeInteger(context.membershipId)
      || action === 'rectify'
      || action === 'revoke'
    ) {
      throw new OfficialBulletinIssuanceServiceError(
        'OFFICIAL_BULLETIN_ACTION_FORBIDDEN',
        'This action is not authorized for the active school context.',
      );
    }

    return {
      userId: user.id,
      role: 'school_admin',
      schoolId: targetSchoolId,
    };
  }

  if (
    context.kind !== 'global'
    || context.globalRole !== 'super_admin'
    || user.role !== 'super_admin'
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ACTION_FORBIDDEN',
      'A verified Super Admin context is required for this action.',
    );
  }

  return {
    userId: user.id,
    role: 'super_admin',
    schoolId: targetSchoolId,
  };
}

function assertRegistryWritesEnabled(): void {
  if (!OFFICIAL_BULLETIN_REGISTRY_WRITES_ENABLED) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED',
      'Official bulletin issuance is disabled until the PostgreSQL registry routines are authorized and enabled.',
    );
  }
}

function assertLocalOfficialBulletinIssuanceEnabled(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): void {
  const gateState = getOfficialBulletinLocalIssuanceGateState(environment);
  if (gateState === 'authorization_required') {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED',
      'Local official bulletin issuance requires its separate explicit authorization.',
    );
  }
  if (gateState !== 'enabled') {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_LOCAL_ISSUANCE_NOT_ALLOWED',
      'Local official bulletin issuance preconditions are not satisfied.',
    );
  }
}

function assertAutomaticOfficialBulletinIssuanceEnabled(
  gateState: ReturnType<typeof getOfficialBulletinAutomaticIssuanceGateState>,
): void {
  if (gateState === 'enabled') return;
  if (gateState === 'automatic_disabled') {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_DISABLED',
      'Automatic official bulletin issuance is disabled by the server configuration.',
    );
  }
  if (gateState === 'local_authorization_required') {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED',
      'Local official bulletin issuance requires its separate explicit authorization.',
    );
  }
  if (gateState === 'local_preconditions_failed') {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_LOCAL_ISSUANCE_NOT_ALLOWED',
      'Local official bulletin issuance preconditions are not satisfied.',
    );
  }
  throw new OfficialBulletinIssuanceServiceError(
    'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED',
    'Hosted automatic issuance requires the authorized runtime, S3 archive, keyrings and public verification configuration.',
  );
}

type OfficialBulletinRectificationRegistry = Pick<
  OfficialBulletinIssuanceRegistry,
  'loadVersionContext' | 'rectifyIssuance'
>;

export interface OfficialBulletinRectificationService {
  rectify(input: RectifyOfficialBulletinInput): Promise<void>;
}

export function createOfficialBulletinRectificationService(dependencies: {
  readonly registry: OfficialBulletinRectificationRegistry;
  readonly environment?: OfficialBulletinKeyringEnvironment;
  readonly assertionKeyring?: OfficialBulletinAssertionKeyring;
}): OfficialBulletinRectificationService {
  const environment = dependencies.environment ?? process.env;
  const getAssertionKeyring = () => dependencies.assertionKeyring
    ?? loadOfficialBulletinAssertionKeyring(environment);

  return {
    async rectify(input) {
      assertAuthorizedOfficialBulletinAction({
        request: input.request,
        targetSchoolId: input.targetSchoolId,
        action: 'rectify',
        reason: input.reason,
      });
      if (
        !isPositiveSafeInteger(input.previousVersionId)
        || !isPositiveSafeInteger(input.successorVersionId)
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
          'Rectification version identifiers must be positive safe integers.',
        );
      }
      assertRegistryWritesEnabled();
      if (!dependencies.registry.rectifyIssuance) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED',
          'Rectification is not connected to a PostgreSQL registry implementation.',
        );
      }

      const assertionIdentity = resolveVerifiedAssertionIdentity({
        context: input.request.user?.accessContext,
        claims: input.request.user?.accessClaims,
      });
      const readAssertion = (versionId: number) => getAssertionKeyring().createV2({
        ...assertionIdentity,
        operation: 'read_version',
        fields: {
          versionId,
          targetSchoolId: input.targetSchoolId,
        },
      }).encoded;
      const [previous, successor] = await Promise.all([
        dependencies.registry.loadVersionContext(input.previousVersionId, readAssertion(input.previousVersionId)),
        dependencies.registry.loadVersionContext(input.successorVersionId, readAssertion(input.successorVersionId)),
      ]);
      if (!previous || !successor) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_NOT_FOUND',
          'One or both official bulletin versions were not found.',
        );
      }
      if (
        previous.identity.id !== successor.identity.id
        || previous.identity.schoolId !== input.targetSchoolId
        || successor.identity.schoolId !== input.targetSchoolId
        || successor.version.versionNumber !== previous.version.versionNumber + 1
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_SCOPE_MISMATCH',
          'The versions do not form a successor pair within the authorized school.',
        );
      }

      const assertion = getAssertionKeyring().create({
        ...assertionIdentity,
        operation: 'rectify',
        versionId: input.successorVersionId,
        issuanceId: null,
        idempotencyKey: null,
        targetSchoolId: input.targetSchoolId,
        reason: input.reason,
      }).encoded;

      await dependencies.registry.rectifyIssuance({
        previousVersionId: input.previousVersionId,
        successorVersionId: input.successorVersionId,
        reason: input.reason,
        assertion,
      });
    },
  };
}

export interface OfficialBulletinRevocationService {
  revoke(input: RevokeOfficialBulletinInput): Promise<void>;
}

export function createOfficialBulletinRevocationService(dependencies: {
  readonly registry: Pick<OfficialBulletinIssuanceRegistry, 'revokeIssuance'>;
  readonly environment?: OfficialBulletinKeyringEnvironment;
  readonly assertionKeyring?: OfficialBulletinAssertionKeyring;
}): OfficialBulletinRevocationService {
  const environment = dependencies.environment ?? process.env;
  const getAssertionKeyring = () => dependencies.assertionKeyring
    ?? loadOfficialBulletinAssertionKeyring(environment);

  return {
    async revoke(input) {
      assertAuthorizedOfficialBulletinAction({
        request: input.request,
        targetSchoolId: input.targetSchoolId,
        action: 'revoke',
        reason: input.reason,
      });
      if (!isPositiveSafeInteger(input.versionId)) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
          'Revocation versionId must be a positive safe integer.',
        );
      }
      assertRegistryWritesEnabled();
      if (!dependencies.registry.revokeIssuance) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED',
          'Revocation is not connected to a PostgreSQL registry implementation.',
        );
      }
      const assertionIdentity = resolveVerifiedAssertionIdentity({
        context: input.request.user?.accessContext,
        claims: input.request.user?.accessClaims,
      });
      const assertion = getAssertionKeyring().create({
        ...assertionIdentity,
        operation: 'revoke',
        versionId: input.versionId,
        issuanceId: null,
        idempotencyKey: null,
        targetSchoolId: input.targetSchoolId,
        reason: input.reason,
      }).encoded;
      await dependencies.registry.revokeIssuance({
        versionId: input.versionId,
        reason: input.reason,
        assertion,
      });
    },
  };
}

function parsePositiveSafeInteger(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return isPositiveSafeInteger(value) ? value : undefined;
  }
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return undefined;
  const parsed = Number(value);
  return isPositiveSafeInteger(parsed) ? parsed : undefined;
}

function rectificationErrorStatus(error: OfficialBulletinIssuanceServiceError): number {
  switch (error.code) {
    case 'UNAUTHENTICATED_ACTOR':
      return 401;
    case 'OFFICIAL_BULLETIN_ACTION_FORBIDDEN':
    case 'OFFICIAL_BULLETIN_SCOPE_MISMATCH':
      return 403;
    case 'ADMINISTRATIVE_REASON_REQUIRED':
      return 400;
    case 'OFFICIAL_BULLETIN_NOT_FOUND':
      return 404;
    case 'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH':
    case 'OFFICIAL_BULLETIN_SOURCE_REQUIRED':
    case 'OFFICIAL_BULLETIN_SOURCE_MISMATCH':
      return 409;
    case 'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED':
    case 'OFFICIAL_BULLETIN_LOCAL_ISSUANCE_NOT_ALLOWED':
      return 503;
    default:
      return 500;
  }
}

export function registerOfficialBulletinRevocationRoute(
  app: Express,
  service: OfficialBulletinRevocationService,
  options: { readonly verifyMiddleware?: RequestHandler } = {},
): void {
  app.post(
    '/api/official-bulletins/versions/:versionId/revoke',
    options.verifyMiddleware ?? requireAuth,
    requireRole(['super_admin']),
    async (req, res, next) => {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({ error: 'Invalid revocation request.' });
      }
      const requestBody = body as Record<string, unknown>;
      const versionId = parsePositiveSafeInteger(req.params.versionId);
      const targetSchoolId = parsePositiveSafeInteger(requestBody.targetSchoolId);
      if (
        versionId === undefined
        || targetSchoolId === undefined
        || typeof requestBody.reason !== 'string'
      ) {
        return res.status(400).json({ error: 'Invalid revocation request.' });
      }

      try {
        await service.revoke({
          request: req as AuthRequest,
          targetSchoolId,
          versionId,
          reason: requestBody.reason,
        });
        return res.status(200).json({ status: 'revoked', versionId });
      } catch (error) {
        if (error instanceof OfficialBulletinIssuanceServiceError) {
          return res.status(rectificationErrorStatus(error)).json({
            error: error.message,
            code: error.code,
          });
        }
        return next(error);
      }
    },
  );
}

export function registerOfficialBulletinRectificationRoute(
  app: Express,
  service: OfficialBulletinRectificationService,
  options: { readonly verifyMiddleware?: RequestHandler } = {},
): void {
  app.post(
    '/api/official-bulletins/versions/:successorVersionId/rectify',
    options.verifyMiddleware ?? requireAuth,
    requireRole(['super_admin']),
    async (req, res, next) => {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({ error: 'Invalid rectification request.' });
      }
      const requestBody = body as Record<string, unknown>;
      const successorVersionId = parsePositiveSafeInteger(req.params.successorVersionId);
      const previousVersionId = parsePositiveSafeInteger(requestBody.previousVersionId);
      const targetSchoolId = parsePositiveSafeInteger(requestBody.targetSchoolId);
      if (
        successorVersionId === undefined
        || previousVersionId === undefined
        || targetSchoolId === undefined
        || typeof requestBody.reason !== 'string'
      ) {
        return res.status(400).json({ error: 'Invalid rectification request.' });
      }

      try {
        await service.rectify({
          request: req as AuthRequest,
          targetSchoolId,
          previousVersionId,
          successorVersionId,
          reason: requestBody.reason,
        });
        return res.status(200).json({
          status: 'rectified',
          successorVersionId,
        });
      } catch (error) {
        if (error instanceof OfficialBulletinIssuanceServiceError) {
          return res.status(rectificationErrorStatus(error)).json({
            error: error.message,
            code: error.code,
          });
        }
        return next(error);
      }
    },
  );
}

interface OfficialBulletinRouteRecoveryInput {
  readonly request: AuthRequest;
  readonly targetSchoolId: number;
  readonly officialBulletinId: number;
  readonly versionId: number;
  readonly issuanceId: number;
  readonly idempotencyKey: string;
}

interface VerifiedOfficialBulletinRouteRecovery {
  readonly identity: Record<string, unknown>;
  readonly version: Record<string, unknown>;
  readonly issuance: Record<string, unknown>;
  readonly value: Record<string, unknown>;
}

async function loadVerifiedOfficialBulletinRouteRecovery(
  reader: ReturnType<typeof createOfficialBulletinRecoveryReader>,
  input: OfficialBulletinRouteRecoveryInput,
): Promise<VerifiedOfficialBulletinRouteRecovery | null> {
  const raw = await reader.readIssuance(input);
  if (raw == null) return null;
  const value = parseRecoveryObject(raw, 'issuance recovery');
  const identity = parseRecoveryObject(value.identity, 'bulletin identity');
  const version = parseRecoveryObject(value.version, 'bulletin version');
  const issuance = parseRecoveryObject(value.issuance, 'issuance metadata');
  const copyKind = issuance.copyKind;
  const copyNumber = parseRegistryInteger(issuance.copyNumber, 'recovered copy number');
  if (
    parseRegistryInteger(identity.schoolId, 'recovered school ID') !== input.targetSchoolId
    || parseRegistryInteger(identity.officialBulletinId, 'recovered bulletin ID')
      !== input.officialBulletinId
    || parseRegistryInteger(version.versionId, 'recovered version ID') !== input.versionId
    || parseRegistryInteger(issuance.versionId, 'recovered issuance version ID') !== input.versionId
    || parseRegistryInteger(issuance.issuanceId, 'recovered issuance ID') !== input.issuanceId
    || issuance.idempotencyKey !== input.idempotencyKey
    || !(
      (copyKind === 'first' && copyNumber === 1)
      || (copyKind === 'duplicate' && copyNumber > 1)
    )
  ) {
    return null;
  }
  return { identity, version, issuance, value };
}

type OfficialBulletinHistoryState =
  | 'not_issued_confirmed'
  | 'not_finalized'
  | 'issued'
  | 'replaced'
  | 'revoked';

function historyRows(value: unknown, field: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
      `The official bulletin history returned invalid ${field}.`,
    );
  }
  return value.map((row) => parseRecoveryObject(row, `history ${field}`));
}

function historyTimestamp(value: unknown, field: string): string | null {
  if (value == null) return null;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
      `The official bulletin history returned an invalid ${field}.`,
    );
  }
  return new Date(value).toISOString();
}

function officialPdfRecoveryStatus(
  completedAt: unknown,
  now: Date,
): 'available' | 'not_available' {
  const completedAtMs = completedAt instanceof Date
    ? completedAt.getTime()
    : typeof completedAt === 'string'
      ? Date.parse(completedAt)
      : Number.NaN;
  const nowMs = now.getTime();
  if (!Number.isFinite(completedAtMs) || !Number.isFinite(nowMs) || completedAtMs > nowMs) {
    return 'not_available';
  }
  return 'available';
}

interface RecoveredOfficialBulletinPdf {
  readonly plaintext: Uint8Array;
  readonly officialNumber: string;
  readonly copyKind: 'first' | 'duplicate';
  readonly copyNumber: number;
}

async function recoverVerifiedOfficialBulletinPdf(
  dependencies: {
    readonly recoveryReader: ReturnType<typeof createOfficialBulletinRecoveryReader> | null;
    readonly encryptedArchive: OfficialBulletinEncryptedArchiveService | null;
    readonly configurationIssues?: readonly string[];
  },
  input: OfficialBulletinRouteRecoveryInput,
): Promise<RecoveredOfficialBulletinPdf> {
  assertAuthorizedOfficialBulletinAction({
    request: input.request,
    targetSchoolId: input.targetSchoolId,
    action: 'issue',
  });
  if (!dependencies.recoveryReader || !dependencies.encryptedArchive) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED',
      'Verified official PDF storage or the authorized recovery reader is not configured.',
    );
  }
  const recovered = await loadVerifiedOfficialBulletinRouteRecovery(
    dependencies.recoveryReader,
    input,
  );
  if (!recovered) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_NOT_FOUND',
      'The official issuance was not found in the authorized school.',
    );
  }
  if (
    recovered.issuance.state !== 'completed'
    || !['first_issuance_succeeded', 'replaced'].includes(String(recovered.version.state))
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_NOT_PUBLISHED',
      'The official PDF is unavailable because its issuance is not completed and published.',
    );
  }
  if (officialPdfRecoveryStatus(recovered.issuance.completedAt, new Date()) !== 'available') {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_PDF_RECOVERY_UNAVAILABLE',
      'The official issuance completion time cannot be confirmed.',
    );
  }

  const commitment = parseEncryptedArchiveMetadata(recovered.value.pdfArchiveCommitment, {
    archiveKind: 'pdf',
    preparationId: null,
    issuanceId: input.issuanceId,
    schoolId: input.targetSchoolId,
    officialBulletinId: input.officialBulletinId,
    versionId: input.versionId,
  });
  const proofDisposition = assertRecoveryCommitmentProof(
    commitment,
    recovered.value.pdfArchiveProof,
  );
  const plaintextProof = recoverPlainArchiveProof(recovered.issuance, commitment);
  if (
    proofDisposition === null
    || plaintextProof === null
    || recovered.issuance.pdfSha256 !== commitment.plaintextSha256
    || recovered.issuance.pdfStorageKey !== commitment.storageKey
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The official PDF has no matching persisted archive commitment and proof.',
    );
  }
  const archive = await dependencies.encryptedArchive.recoverAndVerify(commitment);
  assertEncryptedArchiveRecoveryMatches(commitment, archive);
  if (
    createHashSha256(archive.plaintext) !== commitment.plaintextSha256
    || archive.plaintext.byteLength !== commitment.plaintextSizeBytes
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The recovered PDF bytes do not match the persisted plaintext proof.',
    );
  }
  const officialNumber = parseRegistryString(
    recovered.identity.officialNumber,
    'official bulletin number',
  );
  if (!/^ETB-[0-9]{9}$/.test(officialNumber)) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The official bulletin number is invalid.',
    );
  }
  const copyKind = recovered.issuance.copyKind;
  if (copyKind !== 'first' && copyKind !== 'duplicate') {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The official PDF copy type is invalid.',
    );
  }
  return {
    plaintext: archive.plaintext,
    officialNumber,
    copyKind,
    copyNumber: parseRegistryInteger(recovered.issuance.copyNumber, 'PDF copy number'),
  };
}

export async function mergeOfficialBulletinPdfBatch(
  documents: Array<{ readonly officialBulletinId: number; readonly plaintext: Uint8Array }>,
): Promise<Uint8Array> {
  if (documents.length === 0) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
      'At least one official PDF is required for a batch download.',
    );
  }
  const bulletinIds = new Set(documents.map((document) => document.officialBulletinId));
  if (bulletinIds.size !== documents.length) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
      'The official PDF batch contains duplicate bulletin identities.',
    );
  }

  const mergedPdf = await PDFDocument.create();
  let expectedPageCount = 0;
  for (const document of documents) {
    const sourcePdf = await PDFDocument.load(document.plaintext);
    const pageIndices = sourcePdf.getPageIndices();
    if (pageIndices.length === 0) {
      throw new OfficialBulletinIssuanceServiceError(
        'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
        `Official bulletin ${document.officialBulletinId} contains no PDF pages.`,
      );
    }
    const copiedPages = await mergedPdf.copyPages(sourcePdf, pageIndices);
    if (copiedPages.length !== pageIndices.length) {
      throw new OfficialBulletinIssuanceServiceError(
        'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
        `Official bulletin ${document.officialBulletinId} could not be copied completely.`,
      );
    }
    expectedPageCount += pageIndices.length;
    for (const page of copiedPages) mergedPdf.addPage(page);
  }
  if (mergedPdf.getPageCount() !== expectedPageCount) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The official PDF batch was not assembled completely.',
    );
  }
  return mergedPdf.save({ useObjectStreams: false });
}

function projectOfficialBulletinHistory(value: unknown, input: {
  readonly schoolId: number;
  readonly studentId: number;
  readonly academicYearId: number;
  readonly termId: number;
  readonly now: Date;
}) {
  const history = parseRecoveryObject(value, 'official bulletin history');
  const outcome = history.outcome;
  if (
    outcome !== 'not_found_confirmed'
    && outcome !== 'preparation_only'
    && outcome !== 'history_found'
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
      'The official bulletin history returned an unsupported outcome.',
    );
  }

  if (history.identity == null) {
    if (outcome === 'history_found') {
      throw new OfficialBulletinIssuanceServiceError(
        'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
        'The official bulletin history is missing its identity.',
      );
    }
    const preparations = historyRows(history.preparations, 'preparations').map((preparation) => {
      const state = preparation.state;
      if (
        typeof state !== 'string'
        || !['reserved', 'prepared', 'published', 'completed', 'abandoned'].includes(state)
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The official bulletin history returned an unsupported preparation state.',
        );
      }
      return {
        preparationKey: typeof preparation.preparationKey === 'string'
          ? preparation.preparationKey
          : null,
        preparationId: typeof preparation.preparationId === 'string'
          ? preparation.preparationId
          : null,
        state,
        createdAt: historyTimestamp(preparation.createdAt, 'preparation time'),
        closureReasonCode: typeof preparation.closureReasonCode === 'string'
          ? preparation.closureReasonCode
          : null,
        canResumeByCurrentActor: preparation.canResumeByCurrentActor === true,
        canAbandonByCurrentActor: preparation.canAbandonByCurrentActor === true,
      };
    });
    const activePreparations = preparations.some(
      (preparation) => ['reserved', 'prepared', 'published'].includes(preparation.state),
    );
    if ((outcome === 'preparation_only') !== activePreparations) {
      throw new OfficialBulletinIssuanceServiceError(
        'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
        'The history outcome does not match the preparations returned by PostgreSQL.',
      );
    }
    return {
      state: activePreparations ? 'not_finalized' as const : 'not_issued_confirmed' as const,
      officialBulletinId: null,
      officialNumber: null,
      versions: [],
      events: [],
      preparations,
      issuances: [],
    };
  }

  const identity = parseRecoveryObject(history.identity, 'official bulletin history identity');
  if (
    parseRegistryInteger(identity.school_id, 'history school ID') !== input.schoolId
    || parseRegistryInteger(identity.student_id, 'history student ID') !== input.studentId
    || parseRegistryInteger(identity.academic_year_id, 'history academic year ID') !== input.academicYearId
    || parseRegistryInteger(identity.term_id, 'history term ID') !== input.termId
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_SCOPE_MISMATCH',
      'The official bulletin history does not match the authorized identity.',
    );
  }

  const versions = historyRows(history.versions, 'versions').map((version) => ({
    id: parseRegistryInteger(version.id, 'history version ID'),
    versionNumber: parseRegistryInteger(version.version_number, 'history version number'),
    sourceBulletinId: parseOptionalRegistryInteger(version.source_bulletin_id, 'history source bulletin ID'),
  }));
  const versionNumbers = new Map(versions.map((version) => [version.id, version.versionNumber]));

  const allowedEvents = new Set([
    'prepared',
    'published',
    'first_issuance_succeeded',
    'preparation_abandoned',
    'replaced',
    'revoked',
  ]);
  const latestEventByVersion = new Map<number, { eventType: string; eventNumber: number }>();
  const events = historyRows(history.events, 'events').map((event) => {
    const versionId = parseRegistryInteger(event.version_id, 'history event version ID');
    const eventType = event.event_type;
    if (typeof eventType !== 'string' || !allowedEvents.has(eventType)) {
      throw new OfficialBulletinIssuanceServiceError(
        'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
        'The official bulletin history returned an unsupported event type.',
      );
    }
    const eventNumber = parseRegistryInteger(event.event_number, 'history event number');
    const previous = latestEventByVersion.get(versionId);
    if (!previous || eventNumber > previous.eventNumber) {
      latestEventByVersion.set(versionId, { eventType, eventNumber });
    }
    return {
      versionId,
      versionNumber: versionNumbers.get(versionId) ?? null,
      eventType,
      occurredAt: historyTimestamp(event.occurred_at, 'event time'),
    };
  });

  const preparations = historyRows(history.preparations, 'preparations').map((preparation) => {
    const state = preparation.state;
    if (
      typeof state !== 'string'
      || !['reserved', 'prepared', 'published', 'completed', 'abandoned'].includes(state)
    ) {
      throw new OfficialBulletinIssuanceServiceError(
        'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
        'The official bulletin history returned an unsupported preparation state.',
      );
    }
    return {
      preparationKey: typeof preparation.preparationKey === 'string'
        ? preparation.preparationKey
        : null,
      preparationId: typeof preparation.preparationId === 'string'
        ? preparation.preparationId
        : null,
      state,
      createdAt: historyTimestamp(preparation.createdAt, 'preparation time'),
      closureReasonCode: typeof preparation.closureReasonCode === 'string'
        ? preparation.closureReasonCode
        : null,
      canResumeByCurrentActor: preparation.canResumeByCurrentActor === true,
      canAbandonByCurrentActor: preparation.canAbandonByCurrentActor === true,
    };
  });

  const issuances = historyRows(history.issuances, 'issuances').map((issuance) => {
    const id = parseRegistryInteger(issuance.id, 'history issuance ID');
    const versionId = parseRegistryInteger(issuance.version_id, 'history issuance version ID');
    const attemptNumber = parseRegistryInteger(issuance.attempt_number, 'history issuance attempt number');
    const copyNumber = parseRegistryInteger(issuance.copy_number, 'history issuance copy number');
    const copyKind = issuance.copy_kind;
    const state = issuance.state;
    const idempotencyKey = issuance.idempotency_key;
    if (
      (copyKind !== 'first' && copyKind !== 'duplicate')
      || (copyNumber === 1 && copyKind !== 'first')
      || (copyNumber > 1 && copyKind !== 'duplicate')
      || typeof state !== 'string'
      || !['pending', 'blocked', 'completed', 'failed'].includes(state)
      || typeof idempotencyKey !== 'string'
      || idempotencyKey.length === 0
      || idempotencyKey.length > 256
    ) {
      throw new OfficialBulletinIssuanceServiceError(
        'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
        'The official bulletin history returned invalid issuance metadata.',
      );
    }
    const completedAt = historyTimestamp(issuance.completed_at, 'issuance completion time');
    return {
      id,
      versionId,
      versionNumber: versionNumbers.get(versionId) ?? null,
      attemptNumber,
      copyKind,
      copyNumber,
      status: state,
      idempotencyKey,
      createdAt: historyTimestamp(issuance.created_at, 'issuance time'),
      completedAt,
      downloadStatus: state !== 'completed'
        ? 'not_available'
        : officialPdfRecoveryStatus(completedAt, input.now),
      blockedReasonCode: typeof issuance.blocked_reason_code === 'string'
        ? issuance.blocked_reason_code
        : null,
    };
  });

  const versionStates = versions.map((version) => {
    const eventType = latestEventByVersion.get(version.id)?.eventType;
    const status = eventType === 'first_issuance_succeeded'
      ? 'issued'
      : eventType === 'replaced'
        ? 'replaced'
        : eventType === 'revoked'
          ? 'revoked'
          : eventType === 'preparation_abandoned'
            ? 'abandoned'
          : eventType === 'prepared' || eventType === 'published'
            ? 'not_finalized'
            : 'unknown';
    return { ...version, status };
  });
  const latestVersion = [...versionStates].sort((left, right) => right.versionNumber - left.versionNumber)[0];
  const hasCompletedFirstIssuance = issuances.some(
    (issuance) => issuance.copyKind === 'first'
      && issuance.copyNumber === 1
      && issuance.status === 'completed',
  );
  const hasOpenPreparation = preparations.some(
    (preparation) => ['reserved', 'prepared', 'published'].includes(preparation.state),
  );
  const hasPendingIssuance = issuances.some(
    (issuance) => ['pending', 'blocked'].includes(issuance.status),
  );
  const hasUnresolvedVersion = versionStates.some(
    (version) => version.status === 'not_finalized',
  );

  let state: OfficialBulletinHistoryState;
  if (latestVersion?.status === 'revoked') {
    state = 'revoked';
  } else if (latestVersion?.status === 'replaced') {
    state = 'replaced';
  } else if (latestVersion?.status === 'issued' || hasCompletedFirstIssuance) {
    state = 'issued';
  } else if (
    hasOpenPreparation
    || hasPendingIssuance
    || hasUnresolvedVersion
  ) {
    state = 'not_finalized';
  } else {
    state = 'not_issued_confirmed';
  }

  return {
    state,
    officialBulletinId: parseRegistryInteger(identity.id, 'history official bulletin ID'),
    officialNumber: parseRegistryString(identity.official_number, 'history official number'),
    versions: versionStates,
    events,
    preparations,
    issuances,
  };
}

function officialBulletinRouteErrorStatus(error: OfficialBulletinIssuanceServiceError): number {
  switch (error.code) {
    case 'UNAUTHENTICATED_ACTOR':
      return 401;
    case 'OFFICIAL_BULLETIN_ACTION_FORBIDDEN':
    case 'OFFICIAL_BULLETIN_SCOPE_MISMATCH':
      return 403;
    case 'OFFICIAL_BULLETIN_NOT_FOUND':
      return 404;
    case 'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH':
    case 'OFFICIAL_BULLETIN_SOURCE_REQUIRED':
    case 'OFFICIAL_BULLETIN_SOURCE_MISMATCH':
    case 'OFFICIAL_BULLETIN_ISSUANCE_NOT_PENDING':
    case 'OFFICIAL_BULLETIN_ISSUANCE_BLOCKED':
    case 'OFFICIAL_BULLETIN_ALREADY_ISSUED':
    case 'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE':
    case 'OFFICIAL_BULLETIN_ARCHIVE_ATTESTATION_INVALID':
    case 'OFFICIAL_BULLETIN_OPERATION_IN_PROGRESS':
    case 'OFFICIAL_BULLETIN_RECTIFICATION_REQUIRED':
    case 'OFFICIAL_BULLETIN_VERSION_REVOKED':
    case 'OFFICIAL_BULLETIN_OPERATION_ABANDONED':
    case 'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT':
      return 409;
    case 'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED':
    case 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED':
    case 'OFFICIAL_BULLETIN_LOCAL_ISSUANCE_NOT_ALLOWED':
    case 'OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_DISABLED':
    case 'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE':
    case 'OFFICIAL_BULLETIN_HISTORY_UNAVAILABLE':
    case 'OFFICIAL_BULLETIN_PENDING_ARCHIVE_UNVERIFIED':
      return 503;
    default:
      return 500;
  }
}

type OfficialBulletinRouteDiagnosticPhase =
  | 'first_issuance'
  | 'issuance_resume'
  | 'duplicate_issuance'
  | 'issuance_status_read'
  | 'official_history_read'
  | 'preparation_abandon'
  | 'official_pdf_download';

export type OfficialBulletinIssuanceDiagnosticStage =
  | 'route_preconditions'
  | 'authorization'
  | 'source_bulletin_read'
  | 'assertion_identity'
  | 'history_assertion'
  | 'history_read'
  | 'preparation_recovery'
  | 'preparation_reservation_assertion'
  | 'preparation_reservation'
  | 'automatic_operation_assertion'
  | 'automatic_operation_reservation'
  | 'render_resource_archive'
  | 'snapshot_signature'
  | 'version_preparation'
  | 'version_read'
  | 'issuance_reservation'
  | 'issuance_recovery'
  | 'pdf_render'
  | 'pdf_archive'
  | 'finalization';

export type OfficialBulletinIssuanceDiagnosticSubstage =
  | 'render_standard_font_preflight'
  | 'render_descriptor_validation'
  | 'render_font_probe_create'
  | 'render_fontkit_register'
  | 'render_font_file_read'
  | 'render_font_embed_regular'
  | 'render_font_embed_bold'
  | 'render_font_embed_bold_italic'
  | 'render_logo_read'
  | 'render_template_serialize'
  | 'render_bundle_serialize'
  | 'render_archive_reservation'
  | 'render_nonce_assertion'
  | 'render_nonce_reservation'
  | 'render_encryption'
  | 'render_commit_assertion'
  | 'render_commit'
  | 'render_archive_object_write'
  | 'render_archive_object_readback'
  | 'render_archive_decrypt_verify'
  | 'render_proof_assertion'
  | 'render_proof'
  | 'render_recovery_metadata'
  | 'render_recovery_read'
  | 'render_recovery_decrypt_verify'
  | 'render_recovery_attestation'
  | 'render_recovery_proof_assertion'
  | 'render_recovery_proof'
  | 'render_bundle_deserialize';

const OFFICIAL_BULLETIN_DIAGNOSTIC_SUBSTAGES: ReadonlySet<string> = new Set([
    'render_standard_font_preflight',
    'render_descriptor_validation',
    'render_font_probe_create',
    'render_fontkit_register',
    'render_font_file_read',
    'render_font_embed_regular',
    'render_font_embed_bold',
    'render_font_embed_bold_italic',
    'render_logo_read',
    'render_template_serialize',
    'render_bundle_serialize',
    'render_archive_reservation',
    'render_nonce_assertion',
    'render_nonce_reservation',
    'render_encryption',
    'render_commit_assertion',
    'render_commit',
    'render_archive_object_write',
    'render_archive_object_readback',
    'render_archive_decrypt_verify',
    'render_proof_assertion',
    'render_proof',
    'render_recovery_metadata',
    'render_recovery_read',
    'render_recovery_decrypt_verify',
    'render_recovery_attestation',
    'render_recovery_proof_assertion',
    'render_recovery_proof',
    'render_bundle_deserialize',
  ]);

function isOfficialBulletinIssuanceDiagnosticSubstage(
  value: string,
): value is OfficialBulletinIssuanceDiagnosticSubstage {
  return OFFICIAL_BULLETIN_DIAGNOSTIC_SUBSTAGES.has(value);
}

function isLocalOfficialBulletinDiagnosticsEnabled(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return environment.OFFICIAL_BULLETIN_ARCHIVE_STORAGE?.trim().toLowerCase() === 'local'
    && isLocalOfficialArchiveEnvironmentAllowed(environment);
}

function getOfficialBulletinErrorChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  const seen = new Set<object>();
  const pending: unknown[] = [error];
  while (pending.length > 0 && chain.length < 10) {
    const current = pending.shift();
    if (typeof current !== 'object' || current === null || seen.has(current)) continue;
    seen.add(current);
    chain.push(current);
    const wrapped = current as {
      cause?: unknown;
      originalError?: unknown;
      driverError?: unknown;
    };
    pending.push(wrapped.cause, wrapped.originalError, wrapped.driverError);
  }
  return chain;
}

function getSafeErrorProperty(error: unknown, property: string): unknown {
  if (typeof error !== 'object' || error === null || !(property in error)) return undefined;
  return (error as Record<string, unknown>)[property];
}

function getSafeOfficialBulletinErrorCode(error: unknown): string | null {
  for (const candidate of getOfficialBulletinErrorChain(error)) {
    const code = getSafeErrorProperty(candidate, 'code');
    if (
      typeof code === 'string'
      && /^(?:[0-9A-Z]{5}|OFFICIAL_BULLETIN_[A-Z0-9_]{1,48})$/.test(code)
    ) return code;
  }
  return null;
}

const OFFICIAL_BULLETIN_SYSTEM_ERROR_CODES = new Set([
  'ENOENT',
  'EACCES',
  'EPERM',
  'EEXIST',
  'ENOTDIR',
  'EISDIR',
  'EMFILE',
  'ENFILE',
  'EIO',
  'ENOSPC',
  'EROFS',
  'EXDEV',
  'ELOOP',
  'EBADF',
  'EBUSY',
  'ETXTBSY',
  'EINVAL',
  'ENAMETOOLONG',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);

const OFFICIAL_BULLETIN_SYSTEM_SYSCALLS = new Set([
  'open',
  'read',
  'write',
  'mkdir',
  'rename',
  'access',
  'stat',
  'lstat',
  'close',
  'fsync',
  'copyfile',
  'unlink',
  'connect',
  'lookup',
  'getaddrinfo',
]);

function getSafeOfficialBulletinSystemError(error: unknown): {
  readonly systemCode: string;
  readonly syscall?: string;
} | null {
  for (const candidate of getOfficialBulletinErrorChain(error)) {
    const code = getSafeErrorProperty(candidate, 'code');
    if (typeof code !== 'string' || !OFFICIAL_BULLETIN_SYSTEM_ERROR_CODES.has(code)) continue;
    const syscall = getSafeErrorProperty(candidate, 'syscall');
    return {
      systemCode: code,
      ...(typeof syscall === 'string' && OFFICIAL_BULLETIN_SYSTEM_SYSCALLS.has(syscall)
        ? { syscall }
        : {}),
    };
  }
  return null;
}

function getSafeOfficialBulletinSqlState(error: unknown): string | null {
  for (const candidate of getOfficialBulletinErrorChain(error)) {
    const code = getSafeErrorProperty(candidate, 'code');
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return null;
}

const OFFICIAL_BULLETIN_SQL_DIAGNOSTICS = new Map<string, string>([
  ['Official bulletin reservation assertion does not match the request', 'issuance_reservation_assertion_mismatch'],
  ['Official bulletin reservation assertion target is outside the registry', 'issuance_reservation_school_scope_denied'],
  ['Archive commitment assertion does not match the request', 'pdf_archive_commit_assertion_mismatch'],
  ['Archive proof assertion does not match the request', 'pdf_archive_proof_assertion_mismatch'],
  ['Completion assertion does not match the final PDF', 'issuance_completion_assertion_mismatch'],
  ['Completion target is outside the authorized school', 'issuance_completion_school_scope_denied'],
  ['Nonce reservation assertion does not match the request', 'nonce_reservation_assertion_mismatch'],
  ['Render nonce reservation is outside the active preparation', 'render_nonce_preparation_identity_mismatch'],
  ['PDF nonce reservation is outside a pending issuance', 'pdf_nonce_issuance_identity_mismatch'],
  ['Nonce reservation is outside the authorized school', 'nonce_reservation_school_scope_denied'],
  ['Render archive assertion does not match the commitment', 'render_commit_assertion_mismatch'],
  ['Render archive preparation is not available to this actor', 'render_commit_preparation_scope_denied'],
  ['Render archive proof assertion does not match the request', 'render_proof_assertion_mismatch'],
  ['Render archive proof is outside the reserved preparation', 'render_proof_preparation_scope_denied'],
  ['Version preparation assertion does not match the request', 'version_preparation_assertion_mismatch'],
  ['Version manifest or QR envelope hash does not match its assertion', 'version_preparation_content_hash_mismatch'],
  ['Version preparation reservation is invalid or out of scope', 'version_preparation_scope_denied'],
  ['Encrypted archive assertion does not match the commitment', 'pdf_envelope_commit_assertion_mismatch'],
  ['Encrypted archive target is outside the authorized school', 'pdf_envelope_commit_school_scope_denied'],
  ['Encrypted archive proof assertion does not match the request', 'pdf_envelope_proof_assertion_mismatch'],
  ['Encrypted archive proof assertion does not match the stored envelope', 'pdf_envelope_proof_commitment_mismatch'],
  ['Issuance recovery assertion does not match the request', 'issuance_recovery_assertion_mismatch'],
  ['Preparation recovery assertion does not match the request', 'preparation_recovery_assertion_mismatch'],
  ['Version read assertion does not match the request', 'version_read_assertion_mismatch'],
  ['Version is outside the authorized school scope', 'version_read_school_scope_denied'],
  ['History read assertion does not match the request', 'history_read_assertion_mismatch'],
  ['Preparation assertion does not match the request', 'preparation_assertion_mismatch'],
  ['Preparation identity is outside one school scope', 'preparation_identity_school_scope_denied'],
  ['Preparation key was already used for a different request', 'preparation_key_conflict'],
  ['Another official bulletin preparation is still open', 'preparation_already_open'],
  ['Preparation identity does not match the existing official bulletin', 'first_issuance_identity_conflict'],
  ['An official first issuance already succeeded for this bulletin identity', 'first_issuance_already_succeeded'],
  ['Preparation bulletin identifier belongs to another identity', 'first_issuance_identifier_conflict'],
  ['Official bulletin preparation request is invalid', 'preparation_request_invalid'],
  ['Official bulletin v2 assertion encoding is invalid', 'assertion_v2_encoding_invalid'],
  ['Official bulletin v2 assertion encoding is not canonical', 'assertion_v2_encoding_not_canonical'],
  ['Official bulletin v2 assertion structure is invalid', 'assertion_v2_structure_invalid'],
  ['Official bulletin v2 assertion payload is invalid', 'assertion_v2_payload_invalid'],
  ['Official bulletin v2 assertion contract or canonical form is invalid', 'assertion_v2_contract_or_canonical_form_invalid'],
  ['Official bulletin v2 assertion identity or operation is invalid', 'assertion_v2_identity_or_operation_invalid'],
  ['Official bulletin v2 assertion smallint field is out of range', 'assertion_v2_smallint_out_of_range'],
  ['Official bulletin v2 assertion preparation ID is invalid', 'assertion_v2_preparation_id_invalid'],
  ['Official bulletin v2 assertion key is unavailable', 'assertion_v2_key_unavailable'],
  ['Official bulletin v2 HMAC implementation is ambiguous', 'assertion_v2_hmac_ambiguous'],
  ['Official bulletin v2 assertion signature is invalid', 'assertion_v2_signature_invalid'],
  ['Official bulletin v2 assertion is expired or invalid', 'assertion_v2_expired_or_invalid'],
  ['Official bulletin assertion has no active authenticated session', 'assertion_session_inactive'],
  ['Official bulletin assertion user or session is disabled', 'assertion_user_or_session_disabled'],
  ['Official bulletin school-admin assertion context is invalid', 'assertion_school_admin_context_invalid'],
  ['Official bulletin school-admin membership is inactive', 'assertion_school_admin_membership_inactive'],
  ['Official bulletin Super Admin assertion context is invalid', 'assertion_super_admin_context_invalid'],
  ['Official bulletin assertion role is invalid', 'assertion_role_invalid'],
  ['Official bulletin v2 assertion must be a JSON object', 'assertion_v2_not_object'],
  ['Official bulletin v2 assertion values must be scalars', 'assertion_v2_non_scalar_value'],
]);

const OFFICIAL_BULLETIN_RENDER_DIAGNOSTIC_CODES = new Map<string, string>([
  ['OFFICIAL_BULLETIN_RENDER_FONTKIT_UNAVAILABLE', 'render_fontkit_unavailable'],
  ['OFFICIAL_BULLETIN_RENDER_FONT_RESOURCES_UNAVAILABLE', 'render_font_resources_unavailable'],
  ['OFFICIAL_BULLETIN_RENDER_FONT_DESCRIPTOR_INVALID', 'render_font_descriptor_invalid'],
  ['OFFICIAL_BULLETIN_RENDER_STANDARD_FONTS_UNAVAILABLE', 'render_standard_fonts_unavailable'],
  ['OFFICIAL_BULLETIN_RENDER_LOGO_UNAVAILABLE', 'render_logo_unavailable'],
]);

const OFFICIAL_BULLETIN_GENERIC_DIAGNOSTICS = new Map<string, string>([
  ['The authorized bulletin version returned an invalid state.', 'version_state_invalid'],
  ['Official bulletin reservation did not return a row.', 'issuance_reservation_row_missing'],
  ['Official bulletin resume did not return a row.', 'issuance_resume_row_missing'],
  ['The official bulletin registry returned an invalid result.', 'registry_result_invalid'],
  ['The official bulletin registry did not return exactly one row.', 'registry_row_count_invalid'],
  ['The official bulletin registry returned an invalid row.', 'registry_row_invalid'],
  ['The official bulletin registry read returned an invalid row.', 'registry_read_row_invalid'],
  ['The official bulletin registry returned an invalid verification token envelope.', 'registry_token_envelope_invalid'],
  ['The official bulletin registry returned an invalid signed manifest.', 'registry_signed_manifest_invalid'],
  ['The official bulletin preparation reservation is malformed.', 'preparation_reservation_result_invalid'],
  ['The automatic official bulletin reservation returned an invalid row.', 'automatic_reservation_row_invalid'],
  ['The automatic official bulletin reservation returned an invalid copy kind.', 'automatic_reservation_copy_kind_invalid'],
  ['The official bulletin version preparation result is malformed.', 'version_preparation_result_invalid'],
]);

const OFFICIAL_BULLETIN_STORAGE_ERROR_NAMES = new Set([
  'AccessDenied',
  'BadRequest',
  'InternalError',
  'InvalidAccessKeyId',
  'InvalidRequest',
  'NoSuchBucket',
  'NoSuchKey',
  'NotFound',
  'PermanentRedirect',
  'RequestTimeout',
  'ServiceUnavailable',
  'SignatureDoesNotMatch',
  'SlowDown',
]);

function getSafeOfficialBulletinStorageError(error: unknown): {
  readonly serviceErrorName?: string;
  readonly serviceHttpStatus?: number;
} | null {
  for (const candidate of getOfficialBulletinErrorChain(error)) {
    const name = getSafeErrorProperty(candidate, 'name');
    const code = getSafeErrorProperty(candidate, 'code');
    const serviceErrorName = typeof name === 'string'
      && OFFICIAL_BULLETIN_STORAGE_ERROR_NAMES.has(name)
      ? name
      : typeof code === 'string' && OFFICIAL_BULLETIN_STORAGE_ERROR_NAMES.has(code)
        ? code
        : undefined;
    const metadata = getSafeErrorProperty(candidate, '$metadata');
    const status = getSafeErrorProperty(metadata, 'httpStatusCode');
    const serviceHttpStatus = typeof status === 'number'
      && Number.isInteger(status)
      && status >= 400
      && status <= 599
      ? status
      : undefined;
    if (serviceErrorName || serviceHttpStatus) {
      return {
        ...(serviceErrorName ? { serviceErrorName } : {}),
        ...(serviceHttpStatus ? { serviceHttpStatus } : {}),
      };
    }
  }
  return null;
}

const OFFICIAL_BULLETIN_ASSERTION_V2_NUMERIC_FIELDS = new Set([
  'v', 'userId', 'contextVersion', 'issuedAt', 'expiresAt', 'aadVersion',
  'officialBulletinId', 'versionId', 'versionNumber', 'issuanceId', 'membershipId',
  'pdfSizeBytes', 'cipherSizeBytes', 'renderPlainSizeBytes', 'renderCipherSizeBytes',
  'targetSchoolId', 'schoolId', 'studentId', 'academicYearId', 'termId',
]);

const OFFICIAL_BULLETIN_ASSERTION_V2_STRING_FIELDS = new Set([
  'archiveKind', 'assertionId', 'authTag', 'cipherSha256', 'closureReasonCode',
  'effectiveRole', 'encryptionKeyId', 'idempotencyKey', 'keyId', 'manifestKeyId',
  'manifestSha256', 'nonce', 'officialNumber', 'operation', 'pdfSha256',
  'preparationId', 'preparationKey', 'previousManifestSha256', 'renderAuthTag',
  'renderCipherSha256', 'renderEncryptionKeyId', 'renderNonce', 'renderPlainSha256',
  'renderStorageKey', 'requestSha256', 'sessionId', 'signature', 'snapshotSha256',
  'storageKey', 'tokenEnvelopeSha256', 'verificationTokenHash', 'writeDisposition',
]);

const OFFICIAL_BULLETIN_ASSERTION_V2_HASH_FIELDS = new Set([
  'requestSha256', 'previousManifestSha256', 'snapshotSha256', 'manifestSha256',
  'verificationTokenHash', 'tokenEnvelopeSha256', 'renderPlainSha256',
  'renderCipherSha256', 'pdfSha256', 'cipherSha256',
]);

function getSafeOfficialBulletinDiagnosticId(
  error: unknown,
  sqlState: string | null,
): string | null {
  for (const candidate of getOfficialBulletinErrorChain(error)) {
    const code = getSafeErrorProperty(candidate, 'code');
    if (typeof code === 'string') {
      const renderDiagnostic = OFFICIAL_BULLETIN_RENDER_DIAGNOSTIC_CODES.get(code);
      if (renderDiagnostic) return renderDiagnostic;
    }
    const message = getSafeErrorProperty(candidate, 'message');
    if (typeof message !== 'string') continue;
    const exactDiagnostic = OFFICIAL_BULLETIN_SQL_DIAGNOSTICS.get(message);
    if (exactDiagnostic) return exactDiagnostic;
    const genericDiagnostic = OFFICIAL_BULLETIN_GENERIC_DIAGNOSTICS.get(message);
    if (genericDiagnostic) return genericDiagnostic;
    if (/^The official bulletin registry returned an invalid [A-Za-z0-9 _-]+ timestamp\.$/.test(message)) {
      return 'registry_timestamp_invalid';
    }
    if (/^The official bulletin registry returned an invalid [A-Za-z0-9 _-]+\.$/.test(message)) {
      return 'registry_field_invalid';
    }
    if (/^The official bulletin registry returned invalid JSON for [A-Za-z0-9 _-]+\.$/.test(message)) {
      return 'registry_json_invalid';
    }
    if (/^The official bulletin [A-Za-z0-9 _-]+ is not JSON serializable\.$/.test(message)) {
      return 'registry_value_not_serializable';
    }

    const numericField = /^Official bulletin v2 assertion numeric field ([A-Za-z][A-Za-z0-9]*) is (?:invalid|out of range)$/
      .exec(message)?.[1];
    if (numericField && OFFICIAL_BULLETIN_ASSERTION_V2_NUMERIC_FIELDS.has(numericField)) {
      return 'assertion_v2_numeric_field_invalid';
    }

    const integerField = /^Official bulletin v2 assertion integer field ([A-Za-z][A-Za-z0-9]*) is out of range$/
      .exec(message)?.[1];
    if (integerField && OFFICIAL_BULLETIN_ASSERTION_V2_NUMERIC_FIELDS.has(integerField)) {
      return 'assertion_v2_integer_field_out_of_range';
    }

    const stringField = /^Official bulletin v2 assertion string field ([A-Za-z][A-Za-z0-9]*) is invalid$/
      .exec(message)?.[1];
    if (stringField && OFFICIAL_BULLETIN_ASSERTION_V2_STRING_FIELDS.has(stringField)) {
      return 'assertion_v2_string_field_invalid';
    }

    const hashField = /^Official bulletin v2 assertion hash field ([A-Za-z][A-Za-z0-9]*) is invalid$/
      .exec(message)?.[1];
    if (hashField && OFFICIAL_BULLETIN_ASSERTION_V2_HASH_FIELDS.has(hashField)) {
      return 'assertion_v2_hash_field_invalid';
    }

    if (
      sqlState === '42501'
      && /^permission denied for (?:function|table|sequence|schema|database|relation)\b/i.test(message)
    ) {
      return 'postgres_object_privilege_denied';
    }
  }
  return sqlState === '42501' ? 'sqlstate_42501_unclassified' : null;
}

const OFFICIAL_BULLETIN_SQL_CONTEXT_FUNCTIONS = new Set([
  'close_official_bulletin_preparation_v2',
  'commit_official_bulletin_archive',
  'commit_official_bulletin_archive_envelope_v2',
  'commit_official_bulletin_render_archive_v2',
  'complete_official_bulletin_issuance',
  'consume_official_bulletin_assertion_v2',
  'consume_official_bulletin_assertion',
  'guard_official_bulletin_first_issuance_preparation_0165',
  'guard_official_bulletin_issuance',
  'guard_official_bulletin_preparation_update',
  'guard_official_bulletin_status_event',
  'official_bulletin_assertion_canonical_json_v2',
  'prepare_official_bulletin_version_v2',
  'prove_official_bulletin_archive_envelope_v2',
  'prove_official_bulletin_render_archive_v2',
  'read_authorized_official_bulletin_history_v2',
  'read_authorized_official_bulletin_history_v3',
  'read_authorized_official_bulletin_issuance_recovery_v2',
  'read_authorized_official_bulletin_preparation_recovery_v2',
  'read_authorized_official_bulletin_version_v2',
  'read_public_official_bulletin_bundle',
  'record_official_bulletin_archive_proof',
  'reserve_official_bulletin_issuance',
  'reserve_official_bulletin_encryption_nonce_v2',
  'reserve_official_bulletin_preparation',
  'resume_official_bulletin_issuance',
  'validate_official_bulletin_scope',
  'validate_official_bulletin_version_insert',
  'verify_official_bulletin_assertion',
  'verify_official_bulletin_assertion_identity',
  'verify_official_bulletin_assertion_v2',
]);

function getSafeOfficialBulletinSqlContext(
  error: unknown,
): Array<{ function: string; line: number }> {
  const contexts: Array<{ function: string; line: number }> = [];
  const seen = new Set<string>();
  const functionContextPattern = /PL\/pgSQL function (?:(?:[A-Za-z_][A-Za-z0-9_$]*)\.)?([A-Za-z_][A-Za-z0-9_$]*)(?:\([^)]*\))? line ([0-9]{1,5})/gi;
  for (const candidate of getOfficialBulletinErrorChain(error)) {
    const where = getSafeErrorProperty(candidate, 'where');
    if (typeof where !== 'string' || where.length > 4096) continue;
    for (const match of where.matchAll(functionContextPattern)) {
      const functionName = match[1]?.toLowerCase();
      const line = Number(match[2]);
      if (
        !functionName
        || !OFFICIAL_BULLETIN_SQL_CONTEXT_FUNCTIONS.has(functionName)
        || !Number.isSafeInteger(line)
        || line < 1
      ) continue;
      const key = `${functionName}:${line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      contexts.push({ function: functionName, line });
      if (contexts.length === 5) return contexts;
    }
  }
  return contexts;
}

function classifyOfficialBulletinSqlState(
  sqlState: string | null,
  diagnosticId: string | null,
): string | null {
  if (!sqlState) return null;
  switch (sqlState) {
    case '42501':
      if (diagnosticId === 'postgres_object_privilege_denied') return 'insufficient_privilege';
      if (
        diagnosticId
        && diagnosticId !== 'sqlstate_42501_unclassified'
      ) return 'explicit_security_or_contract_rejection';
      return 'sqlstate_42501_unclassified';
    case '42883':
      return 'undefined_function';
    case '42P01':
      return 'undefined_table';
    case '42703':
      return 'undefined_column';
    case '25P02':
      return 'transaction_aborted';
    case '40001':
      return 'serialization_failure';
    case '40P01':
      return 'deadlock_detected';
    case '28P01':
      return 'invalid_password';
    case '57014':
      return 'query_canceled';
    default:
      if (sqlState.startsWith('08')) return 'connection_exception';
      if (sqlState.startsWith('23')) return 'constraint_violation';
      if (sqlState.startsWith('25')) return 'transaction_state_error';
      if (sqlState.startsWith('42')) return 'sql_access_or_syntax_error';
      return 'database_error';
  }
}

function getSafeOfficialBulletinErrorCategory(error: unknown): string {
  if (!(error instanceof Error)) return 'NonErrorThrown';
  return /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name)
    ? error.name
    : 'Error';
}

function getSafeOfficialBulletinCause(
  error: unknown,
  sqlState: string | null,
  diagnosticId: string | null,
): Record<string, string> | null {
  const chain = getOfficialBulletinErrorChain(error);
  const cause = chain.length >= 2 ? chain[1] : error;
  if (chain.length < 2 && !sqlState) return null;
  const category = cause instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(cause.name)
    ? cause.name
    : 'WrappedError';
  const code = getSafeErrorProperty(cause, 'code');
  const diagnosis = classifyOfficialBulletinSqlState(sqlState, diagnosticId);
  return {
    category,
    ...(typeof code === 'string'
      && /^(?:[0-9A-Z]{5}|OFFICIAL_BULLETIN_[A-Z0-9_]{1,48})$/.test(code) ? { code } : {}),
    ...(diagnosis ? { diagnosis } : {}),
  };
}

function sendOfficialBulletinRouteError(
  request: Request,
  response: Response,
  error: unknown,
  phase: OfficialBulletinRouteDiagnosticPhase,
  stage?: OfficialBulletinIssuanceDiagnosticStage,
  substage?: OfficialBulletinIssuanceDiagnosticSubstage,
): void {
  const diagnosticsEnabled = isLocalOfficialBulletinDiagnosticsEnabled();
  if (diagnosticsEnabled) {
    const sqlState = getSafeOfficialBulletinSqlState(error);
    const diagnosticId = getSafeOfficialBulletinDiagnosticId(error, sqlState);
    const safeCause = getSafeOfficialBulletinCause(error, sqlState, diagnosticId);
    const sqlContext = getSafeOfficialBulletinSqlContext(error);
    const systemError = getSafeOfficialBulletinSystemError(error);
    const correlationId = randomUUID();
    const route = request.route?.path;
    const safeRoute = typeof route === 'string'
      && route.startsWith('/api/official-bulletins/')
      && /^[A-Za-z0-9/_:.-]{1,256}$/.test(route)
      ? route
      : 'unknown_official_bulletin_route';
    const method = /^[A-Z]{1,16}$/.test(request.method)
      ? request.method
      : 'UNKNOWN';
    response.setHeader('X-Correlation-ID', correlationId);
    console.error(JSON.stringify({
      event: 'official_bulletin_route_error',
      correlationId,
      method,
      route: safeRoute,
      phase,
      errorCode: getSafeOfficialBulletinErrorCode(error),
      exceptionCategory: getSafeOfficialBulletinErrorCategory(error),
      ...(stage ? { stage } : {}),
      ...(substage && isOfficialBulletinIssuanceDiagnosticSubstage(substage) ? { substage } : {}),
      ...(sqlState ? { sqlState } : {}),
      ...(systemError ? systemError : {}),
      ...(safeCause ? { cause: safeCause } : {}),
      ...(diagnosticId ? { diagnosticId } : {}),
      ...(sqlContext.length > 0 ? { sqlContext } : {}),
    }));
  }

  if (error instanceof OfficialBulletinIssuanceServiceError) {
    response.status(officialBulletinRouteErrorStatus(error)).json({
      error: error.message,
      code: error.code,
    });
    return;
  }
  if (error instanceof OfficialBulletinEncryptedArchiveError) {
    response.status(503).json({
      error: 'The encrypted archive or its retained AES-GCM key is unavailable; no PDF was returned.',
      code: 'OFFICIAL_BULLETIN_ARCHIVE_UNAVAILABLE',
    });
    return;
  }
  if (!diagnosticsEnabled) {
    console.error('Official bulletin API operation failed.');
  }
  response.status(503).json({
    error: 'The official bulletin operation is currently unavailable.',
    code: 'OFFICIAL_BULLETIN_OPERATION_UNAVAILABLE',
  });
}

export function registerOfficialBulletinSecureIssuanceRoutes(
  app: Express,
  dependencies: {
    readonly orchestrator: OfficialBulletinSecureIssuanceOrchestrator | null;
    readonly recoveryReader: ReturnType<typeof createOfficialBulletinRecoveryReader> | null;
    readonly encryptedArchive: OfficialBulletinEncryptedArchiveService | null;
    readonly configurationIssues?: readonly string[];
  },
  options: { readonly verifyMiddleware?: RequestHandler } = {},
): void {
  const verifyMiddleware = options.verifyMiddleware ?? requireAuth;
  const administrativeRoles = requireRole(['school_admin', 'super_admin']);
  const rejectManualIssuanceWhenAutomatic: RequestHandler = (_request, response, next) => {
    if (process.env.OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED === 'true') {
      response.status(409).json({
        error: 'Manual issuance actions are disabled while automatic classification is enabled.',
        code: 'OFFICIAL_BULLETIN_AUTOMATIC_CLASSIFICATION_REQUIRED',
      });
      return;
    }
    next();
  };
  const getRequest = (request: import('express').Request) => request as AuthRequest;

  app.get(
    '/api/official-bulletins/history',
    verifyMiddleware,
    administrativeRoles,
    async (request, response) => {
      const targetSchoolId = parsePositiveSafeInteger(request.query.schoolId);
      const studentId = parsePositiveSafeInteger(request.query.studentId);
      const academicYearId = parsePositiveSafeInteger(request.query.academicYearId);
      const termId = parsePositiveSafeInteger(request.query.termId);
      if (
        targetSchoolId === undefined
        || studentId === undefined
        || academicYearId === undefined
        || termId === undefined
      ) {
        response.status(400).json({
          error: 'School, student, academic year and term identifiers are required.',
          code: 'INVALID_OFFICIAL_BULLETIN_REQUEST',
        });
        return;
      }

      try {
        if (!dependencies.recoveryReader) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
            'The authorized official bulletin history reader is not configured.',
          );
        }
        const history = await dependencies.recoveryReader.readHistory({
          request: getRequest(request),
          targetSchoolId,
          studentId,
          academicYearId,
          termId,
        });
        if (history == null) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_HISTORY_UNAVAILABLE',
            'PostgreSQL did not return a confirmed official bulletin state for this identity.',
          );
        }
        const projectedHistory = projectOfficialBulletinHistory(history, {
          schoolId: targetSchoolId,
          studentId,
          academicYearId,
          termId,
          now: new Date(),
        });
        if (isLocalOfficialBulletinDiagnosticsEnabled()) {
          const events = projectedHistory.events;
          console.info(JSON.stringify({
            event: 'official_bulletin_history_read',
            versionCount: projectedHistory.versions.length,
            eventCount: events.length,
            eventTypes: Array.from(new Set(events.map((event) => event.eventType))).sort(),
            eventsWithVersionId: events.filter((event) => Number.isSafeInteger(event.versionId)).length,
            eventsWithType: events.filter((event) => typeof event.eventType === 'string').length,
            eventsWithTimestamp: events.filter((event) => typeof event.occurredAt === 'string').length,
          }));
        }
        response.setHeader('Cache-Control', 'private, no-store');
        response.json(projectedHistory);
      } catch (error) {
        sendOfficialBulletinRouteError(request, response, error, 'official_history_read');
      }
    },
  );

  app.post(
    '/api/official-bulletins/preparations/:preparationId/abandon',
    verifyMiddleware,
    requireRole(['super_admin']),
    async (request, response) => {
      const body = request.body;
      const input = body && typeof body === 'object' && !Array.isArray(body)
        ? body as Record<string, unknown>
        : null;
      const targetSchoolId = parsePositiveSafeInteger(input?.targetSchoolId);
      const studentId = parsePositiveSafeInteger(input?.studentId);
      const academicYearId = parsePositiveSafeInteger(input?.academicYearId);
      const termId = parsePositiveSafeInteger(input?.termId);
      const reasonCode = input?.reasonCode;
      const preparationId = request.params.preparationId;
      if (
        targetSchoolId === undefined
        || studentId === undefined
        || academicYearId === undefined
        || termId === undefined
        || typeof preparationId !== 'string'
        || !['IRRECOVERABLE_RENDER', 'SOURCE_DATA_INVALID', 'POLICY_ABORTED', 'OTHER']
          .includes(String(reasonCode))
      ) {
        response.status(400).json({
          error: 'A complete bulletin identity, preparation and valid closure reason are required.',
          code: 'INVALID_OFFICIAL_BULLETIN_REQUEST',
        });
        return;
      }

      try {
        if (!dependencies.recoveryReader) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
            'The official preparation closure reader is not configured.',
          );
        }
        await dependencies.recoveryReader.closePreparation({
          request: getRequest(request),
          targetSchoolId,
          studentId,
          academicYearId,
          termId,
          preparationId,
          reasonCode: reasonCode as CloseOfficialBulletinPreparationInput['reasonCode'],
        });
        response.setHeader('Cache-Control', 'private, no-store');
        response.status(200).json({ status: 'abandoned' });
      } catch (error) {
        sendOfficialBulletinRouteError(request, response, error, 'preparation_abandon');
      }
    },
  );

  app.get(
    '/api/official-bulletins/issuances/availability',
    verifyMiddleware,
    administrativeRoles,
    (_request, response) => {
      const canRead = Boolean(dependencies.recoveryReader && dependencies.encryptedArchive);
      const canReadHistory = Boolean(dependencies.recoveryReader);
      const localGateState = getOfficialBulletinLocalIssuanceGateState();
      const automaticIssuanceEnabled =
        process.env.OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED === 'true';
      const issuanceGateState = automaticIssuanceEnabled
        ? getOfficialBulletinAutomaticIssuanceGateState(
          process.env,
          Boolean(dependencies.orchestrator && dependencies.recoveryReader && dependencies.encryptedArchive),
        )
        : localGateState === 'enabled'
          ? 'enabled'
          : localGateState === 'authorization_required'
            ? 'local_authorization_required'
            : 'local_preconditions_failed';
      const canIssue = Boolean(
        issuanceGateState === 'enabled'
        && dependencies.orchestrator
        && canRead,
      );
      const gateCode = issuanceGateState === 'local_authorization_required'
        ? 'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED'
        : issuanceGateState === 'local_preconditions_failed'
          ? 'OFFICIAL_BULLETIN_LOCAL_ISSUANCE_NOT_ALLOWED'
          : issuanceGateState === 'hosted_configuration_required'
            ? 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED'
            : issuanceGateState === 'automatic_disabled'
              ? 'OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_DISABLED'
              : null;
      response.setHeader('Cache-Control', 'private, no-store');
      response.json({
        canRead,
        canReadHistory,
        canIssue,
        automaticIssuanceEnabled,
        verificationEnabled: process.env.OFFICIAL_BULLETIN_PUBLIC_VERIFICATION_ENABLED === 'true',
        issueCode: gateCode ?? (canIssue ? null : 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED'),
        duplicateAvailable: canIssue,
        duplicateCode: gateCode ?? (canIssue ? null : 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED'),
      });
    },
  );

  const parseOperationInput = (
    request: import('express').Request,
    bodyValue: unknown,
    mode: 'first' | 'resume' | 'recover',
  ): OfficialBulletinSecureIssuanceInput | null => {
    if (!bodyValue || typeof bodyValue !== 'object' || Array.isArray(bodyValue)) return null;
    const body = bodyValue as Record<string, unknown>;
    const targetSchoolId = parsePositiveSafeInteger(body.targetSchoolId);
    const sourceBulletinId = parsePositiveSafeInteger(body.sourceBulletinId);
    if (targetSchoolId === undefined || sourceBulletinId === undefined) return null;
    if (mode === 'recover') {
      return {
        request: getRequest(request),
        targetSchoolId,
        sourceBulletinId,
        idempotencyKey: randomUUID(),
        recoverExisting: true,
      };
    }
    if (typeof body.idempotencyKey !== 'string') return null;
    try {
      assertIdempotencyKey(body.idempotencyKey);
    } catch {
      return null;
    }
    if (mode === 'first') {
      return {
        request: getRequest(request),
        targetSchoolId,
        sourceBulletinId,
        idempotencyKey: body.idempotencyKey,
      };
    }
    const preparationId = body.preparationId;
    const issuanceId = parsePositiveSafeInteger(body.issuanceId);
    if (
      typeof preparationId !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        .test(preparationId)
      || issuanceId === undefined
    ) return null;
    return {
      request: getRequest(request),
      targetSchoolId,
      sourceBulletinId,
      idempotencyKey: body.idempotencyKey,
      resume: { preparationId, issuanceId },
    };
  };

  const issueHandler = (mode: 'first' | 'resume' | 'recover'): RequestHandler => async (request, response) => {
    const input = parseOperationInput(request, request.body, mode);
    if (!input) {
      response.status(400).json({
        error: 'A valid school, source bulletin and operation-specific resume data are required.',
        code: 'INVALID_OFFICIAL_BULLETIN_REQUEST',
      });
      return;
    }
    let diagnosticStage: OfficialBulletinIssuanceDiagnosticStage = 'route_preconditions';
    let diagnosticSubstage: OfficialBulletinIssuanceDiagnosticSubstage | undefined;
    try {
      assertAuthorizedOfficialBulletinAction({
        request: input.request,
        targetSchoolId: input.targetSchoolId,
        action: 'issue',
      });
      const localGateState = getOfficialBulletinLocalIssuanceGateState();
      if (localGateState !== 'enabled') {
        const code = localGateState === 'authorization_required'
          ? 'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED'
          : 'OFFICIAL_BULLETIN_LOCAL_ISSUANCE_NOT_ALLOWED';
        response.status(503).json({
          error: localGateState === 'authorization_required'
            ? 'Local official bulletin issuance requires its separate explicit authorization.'
            : 'Local official bulletin issuance preconditions are not satisfied.',
          code,
        });
        return;
      }
      if (!dependencies.orchestrator) {
        response.status(503).json({
          error: 'Secure official bulletin issuance is not configured.',
          code: 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED',
          missing: dependencies.configurationIssues ?? [],
        });
        return;
      }
      const requestedRecovery = input.recoverExisting === true;
      const result = await dependencies.orchestrator.issueFirst(
        input,
        (stage, substage) => {
          diagnosticStage = stage;
          diagnosticSubstage = substage && isOfficialBulletinIssuanceDiagnosticSubstage(substage)
            ? substage
            : undefined;
        },
      );
      response.status(result.resumed || requestedRecovery ? 200 : 201).json({
        status: result.issuance.state,
        preparationId: result.preparationId,
        officialBulletinId: result.officialBulletinId,
        versionId: result.issuance.versionId,
        issuanceId: result.issuance.id,
        copyKind: result.issuance.copyKind,
        copyNumber: result.issuance.copyNumber,
        resumed: result.resumed,
      });
    } catch (error) {
      sendOfficialBulletinRouteError(
        request,
        response,
        error,
        mode === 'first' ? 'first_issuance' : 'issuance_resume',
        diagnosticStage,
        diagnosticSubstage,
      );
    }
  };

  app.post(
    '/api/official-bulletins/issuances/first',
    verifyMiddleware,
    administrativeRoles,
    rejectManualIssuanceWhenAutomatic,
    issueHandler('first'),
  );
  app.post(
    '/api/official-bulletins/issuances/first/resume',
    verifyMiddleware,
    administrativeRoles,
    rejectManualIssuanceWhenAutomatic,
    issueHandler('resume'),
  );
  app.post(
    '/api/official-bulletins/issuances/first/recover',
    verifyMiddleware,
    administrativeRoles,
    rejectManualIssuanceWhenAutomatic,
    issueHandler('recover'),
  );

  app.post(
    '/api/official-bulletins/issuances/duplicate',
    verifyMiddleware,
    administrativeRoles,
    rejectManualIssuanceWhenAutomatic,
    async (request, response) => {
      const body = request.body;
      const targetSchoolId = body && typeof body === 'object' && !Array.isArray(body)
        ? parsePositiveSafeInteger((body as Record<string, unknown>).targetSchoolId)
        : undefined;
      const versionId = body && typeof body === 'object' && !Array.isArray(body)
        ? parsePositiveSafeInteger((body as Record<string, unknown>).versionId)
        : undefined;
      const idempotencyKey = body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>).idempotencyKey
        : undefined;
      if (
        targetSchoolId === undefined
        || versionId === undefined
        || typeof idempotencyKey !== 'string'
      ) {
        response.status(400).json({
          error: 'A valid school, issued version and idempotency key are required.',
          code: 'INVALID_OFFICIAL_BULLETIN_REQUEST',
        });
        return;
      }
      try {
        assertIdempotencyKey(idempotencyKey);
        assertAuthorizedOfficialBulletinAction({
          request: getRequest(request),
          targetSchoolId,
          action: 'issue',
        });
        const localGateState = getOfficialBulletinLocalIssuanceGateState();
        if (localGateState !== 'enabled') {
          const code = localGateState === 'authorization_required'
            ? 'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED'
            : 'OFFICIAL_BULLETIN_LOCAL_ISSUANCE_NOT_ALLOWED';
          response.status(503).json({
            error: localGateState === 'authorization_required'
              ? 'Local official bulletin issuance requires its separate explicit authorization.'
              : 'Local official bulletin issuance preconditions are not satisfied.',
            code,
          });
          return;
        }
        if (!dependencies.orchestrator) {
          response.status(503).json({
            error: 'Secure official bulletin issuance is not configured.',
            code: 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED',
          });
          return;
        }
        const result = await dependencies.orchestrator.issueDuplicate({
          request: getRequest(request),
          targetSchoolId,
          versionId,
          idempotencyKey,
        });
        response.status(result.resumed ? 200 : 201).json({
          status: result.issuance.state,
          preparationId: null,
          officialBulletinId: result.officialBulletinId,
          versionId: result.issuance.versionId,
          issuanceId: result.issuance.id,
          copyKind: result.issuance.copyKind,
          copyNumber: result.issuance.copyNumber,
          resumed: result.resumed,
        });
      } catch (error) {
        sendOfficialBulletinRouteError(request, response, error, 'duplicate_issuance');
      }
    },
  );

  const parseReadInput = (request: import('express').Request): OfficialBulletinRouteRecoveryInput | null => {
    const targetSchoolId = parsePositiveSafeInteger(request.query.schoolId);
    const officialBulletinId = parsePositiveSafeInteger(request.query.officialBulletinId);
    const versionId = parsePositiveSafeInteger(request.params.versionId);
    const issuanceId = parsePositiveSafeInteger(request.params.issuanceId);
    const idempotencyKey = request.get('Idempotency-Key');
    if (
      targetSchoolId === undefined
      || officialBulletinId === undefined
      || versionId === undefined
      || issuanceId === undefined
      || typeof idempotencyKey !== 'string'
    ) return null;
    try {
      assertIdempotencyKey(idempotencyKey);
    } catch {
      return null;
    }
    return {
      request: getRequest(request),
      targetSchoolId,
      officialBulletinId,
      versionId,
      issuanceId,
      idempotencyKey,
    };
  };

  app.get(
    '/api/official-bulletins/versions/:versionId/issuances/:issuanceId',
    verifyMiddleware,
    administrativeRoles,
    async (request, response) => {
      const input = parseReadInput(request);
      if (!input) {
        response.status(400).json({
          error: 'School, bulletin, issuance, version and idempotency identifiers are required.',
          code: 'INVALID_OFFICIAL_BULLETIN_REQUEST',
        });
        return;
      }
      try {
        assertAuthorizedOfficialBulletinAction({
          request: input.request,
          targetSchoolId: input.targetSchoolId,
          action: 'issue',
        });
        if (!dependencies.recoveryReader) {
          response.status(503).json({
            error: 'Official bulletin recovery readers are not configured.',
            code: 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED',
            missing: dependencies.configurationIssues ?? [],
          });
          return;
        }
        const recovered = await loadVerifiedOfficialBulletinRouteRecovery(
          dependencies.recoveryReader,
          input,
        );
        if (!recovered) {
          response.status(404).json({
            error: 'The official issuance was not found in the authorized school.',
            code: 'OFFICIAL_BULLETIN_NOT_FOUND',
          });
          return;
        }
        response.setHeader('Cache-Control', 'private, no-store');
        response.json({
          status: recovered.issuance.state,
          publicationStatus: recovered.version.state,
          officialBulletinId: input.officialBulletinId,
          versionId: input.versionId,
          issuanceId: input.issuanceId,
          copyKind: recovered.issuance.copyKind,
          copyNumber: recovered.issuance.copyNumber,
          createdAt: recovered.issuance.createdAt,
          completedAt: recovered.issuance.completedAt,
          blockedReasonCode: recovered.issuance.blockedReasonCode ?? null,
          downloadStatus: recovered.issuance.state !== 'completed'
            ? 'not_available'
            : officialPdfRecoveryStatus(recovered.issuance.completedAt, new Date()),
        });
      } catch (error) {
        sendOfficialBulletinRouteError(request, response, error, 'issuance_status_read');
      }
    },
  );

  app.post(
    '/api/official-bulletins/pdfs/batch',
    verifyMiddleware,
    administrativeRoles,
    async (request, response) => {
      const body = request.body && typeof request.body === 'object'
        ? request.body as Record<string, unknown>
        : null;
      const references = body?.references;
      if (!Array.isArray(references) || references.length === 0 || references.length > 500) {
        response.status(400).json({
          error: 'One to 500 official PDF references are required.',
          code: 'INVALID_OFFICIAL_BULLETIN_REQUEST',
        });
        return;
      }

      try {
        const documents: Array<{ officialBulletinId: number; plaintext: Uint8Array }> = [];
        const officialBulletinIds = new Set<number>();
        const issuanceIds = new Set<number>();
        let targetSchoolId: number | null = null;
        for (const rawReference of references) {
          const reference = parseRecoveryObject(rawReference, 'official PDF batch reference');
          const schoolId = parsePositiveSafeInteger(reference.schoolId);
          const officialBulletinId = parsePositiveSafeInteger(reference.officialBulletinId);
          const versionId = parsePositiveSafeInteger(reference.versionId);
          const issuanceId = parsePositiveSafeInteger(reference.issuanceId);
          const copyNumber = parsePositiveSafeInteger(reference.copyNumber);
          const idempotencyKey = reference.idempotencyKey;
          if (
            schoolId === null
            || officialBulletinId === null
            || versionId === null
            || issuanceId === null
            || copyNumber === null
            || (reference.copyKind !== 'first' && reference.copyKind !== 'duplicate')
            || typeof idempotencyKey !== 'string'
          ) {
            response.status(400).json({
              error: 'An official PDF batch reference is invalid.',
              code: 'INVALID_OFFICIAL_BULLETIN_REQUEST',
            });
            return;
          }
          assertIdempotencyKey(idempotencyKey);
          if (
            (targetSchoolId !== null && targetSchoolId !== schoolId)
            || officialBulletinIds.has(officialBulletinId)
            || issuanceIds.has(issuanceId)
          ) {
            throw new OfficialBulletinIssuanceServiceError(
              'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
              'The official PDF batch contains mixed schools or duplicate official identities.',
            );
          }
          targetSchoolId = schoolId;
          officialBulletinIds.add(officialBulletinId);
          issuanceIds.add(issuanceId);
          const recovered = await recoverVerifiedOfficialBulletinPdf(dependencies, {
            request: getRequest(request),
            targetSchoolId: schoolId,
            officialBulletinId,
            versionId,
            issuanceId,
            idempotencyKey,
          });
          if (
            recovered.copyKind !== reference.copyKind
            || recovered.copyNumber !== copyNumber
          ) {
            throw new OfficialBulletinIssuanceServiceError(
              'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
              'An official PDF batch reference does not match the confirmed issuance.',
            );
          }
          documents.push({ officialBulletinId, plaintext: recovered.plaintext });
        }

        const pdf = await mergeOfficialBulletinPdfBatch(documents);
        response.setHeader('Content-Type', 'application/pdf');
        response.setHeader(
          'Content-Disposition',
          `attachment; filename="bulletins-officiels-${documents.length}.pdf"`,
        );
        response.setHeader('Content-Length', String(pdf.byteLength));
        response.setHeader('Cache-Control', 'private, no-store');
        response.setHeader('X-Content-Type-Options', 'nosniff');
        response.send(Buffer.from(pdf));
      } catch (error) {
        sendOfficialBulletinRouteError(request, response, error, 'official_pdf_download');
      }
    },
  );

  app.get(
    '/api/official-bulletins/versions/:versionId/issuances/:issuanceId/pdf',
    verifyMiddleware,
    administrativeRoles,
    async (request, response) => {
      const input = parseReadInput(request);
      if (!input) {
        response.status(400).json({
          error: 'School, bulletin, issuance, version and idempotency identifiers are required.',
          code: 'INVALID_OFFICIAL_BULLETIN_REQUEST',
        });
        return;
      }
      try {
        const recovered = await recoverVerifiedOfficialBulletinPdf(dependencies, input);
        response.setHeader('Content-Type', 'application/pdf');
        const duplicateSuffix = recovered.copyKind === 'duplicate'
          ? `-DUPLICATA-${recovered.copyNumber}`
          : '';
        response.setHeader(
          'Content-Disposition',
          `attachment; filename="bulletin-${recovered.officialNumber}${duplicateSuffix}.pdf"`,
        );
        response.setHeader('Content-Length', String(recovered.plaintext.byteLength));
        response.setHeader('Cache-Control', 'private, no-store');
        response.setHeader('X-Content-Type-Options', 'nosniff');
        response.send(Buffer.from(recovered.plaintext));
      } catch (error) {
        sendOfficialBulletinRouteError(request, response, error, 'official_pdf_download');
      }
    },
  );
}

function assertManifestMatchesPersistedRows(
  identity: OfficialBulletinRecord,
  version: OfficialBulletinVersionRecord,
  manifest: OfficialBulletinManifest,
): void {
  if (
    version.officialBulletinId !== identity.id
    || manifest.officialBulletinId !== identity.id
    || manifest.officialNumber !== identity.officialNumber
    || manifest.schoolId !== identity.schoolId
    || manifest.studentId !== identity.studentId
    || manifest.academicYearId !== identity.academicYearId
    || manifest.termId !== identity.termId
    || manifest.versionNumber !== version.versionNumber
    || manifest.snapshotSchemaVersion !== version.snapshotSchemaVersion
    || manifest.canonicalizationVersion !== version.canonicalizationVersion
    || manifest.snapshotSha256 !== version.snapshotSha256
    || manifest.keyId !== version.keyId
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_INTEGRITY_FAILURE',
      'The persisted bulletin rows do not match the signed manifest.',
    );
  }
}

function verifyVersionAndRecoverQrToken(
  identity: OfficialBulletinRecord,
  version: OfficialBulletinVersionRecord,
  trustRegistry: OfficialBulletinTrustRegistry,
  qrTokenCipher: OfficialBulletinQrTokenCipher,
): string {
  assertManifestMatchesPersistedRows(identity, version, version.manifest);
  if (
    !verifyOfficialBulletinSnapshotIntegrity(
      version.snapshot,
      version.snapshotSha256,
      version.canonicalizationVersion,
    )
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_INTEGRITY_FAILURE',
      'The persisted snapshot does not match its signed SHA-256 digest.',
    );
  }

  const signatureResult = trustRegistry.verifyManifest(version.manifest, version.signature);
  if (!signatureResult.valid || signatureResult.keyId !== version.keyId) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_INTEGRITY_FAILURE',
      'The official bulletin manifest signature is invalid.',
    );
  }

  return qrTokenCipher.recoverVerificationToken(
    version.verificationTokenEnvelope,
    version.verificationTokenHash,
  );
}

function assertIdempotencyKey(value: string): void {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 256) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
      'The issuance idempotency key must be non-empty, trimmed, and at most 256 characters.',
    );
  }
}

function assertIssuanceMatchesRequest(
  issuance: OfficialBulletinIssuanceRecord,
  versionId: OfficialBulletinPersistedId,
  requestedCopyKind: OfficialBulletinCopyKind,
  idempotencyKey: string,
): void {
  if (
    issuance.versionId !== versionId
    || issuance.idempotencyKey !== idempotencyKey
    || !isPositiveSafeInteger(issuance.id)
    || !isPositiveSafeInteger(issuance.attemptNumber)
    || !isPositiveSafeInteger(issuance.copyNumber)
    || (issuance.copyNumber === 1 && issuance.copyKind !== 'first')
    || (issuance.copyNumber > 1 && issuance.copyKind !== 'duplicate')
    || issuance.copyKind !== requestedCopyKind
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
      'The reserved issuance does not match the requested version and copy intent.',
    );
  }
}

function assertArchiveAttestation(
  attestation: OfficialBulletinArchiveAttestation,
  expectedSha256: string,
  expectedVerificationBasis: 'provided_pdf_bytes' | 'expected_sha256',
  expectedStorageKey?: string,
): void {
  if (
    attestation.verificationBasis === 'stored_bytes_only'
    || attestation.verificationBasis !== expectedVerificationBasis
    || attestation.sha256 !== expectedSha256
    || !SHA256_PATTERN.test(attestation.sha256)
    || !attestation.storageKey.trim()
    || !Number.isSafeInteger(attestation.sizeBytes)
    || attestation.sizeBytes <= 0
    || !Number.isFinite(Date.parse(attestation.verifiedAt))
    || new Date(attestation.verifiedAt).toISOString() !== attestation.verifiedAt
    || !['created', 'already_present'].includes(attestation.writeDisposition)
    || (expectedStorageKey !== undefined && attestation.storageKey !== expectedStorageKey)
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_ATTESTATION_INVALID',
      'The PDF archive attestation is incomplete or does not match the expected content.',
    );
  }
}

export async function recoverCompletedOfficialBulletinIssuance(input: {
  readonly issuance: OfficialBulletinIssuanceRecord;
  readonly archive: Pick<OfficialBulletinArchiveService, 'recoverPdf'>;
  readonly archiveIdentity: OfficialBulletinArchiveIdentity;
  readonly officialStatus: OfficialBulletinIssuanceResult['officialStatus'];
}): Promise<OfficialBulletinIssuanceResult> {
  const { issuance } = input;
  if (
    issuance.state !== 'completed'
    || !issuance.pdfSha256
    || !issuance.pdfStorageKey
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
      'A completed issuance must contain its archived PDF reference and hash.',
    );
  }
  const recovered = await input.archive.recoverPdf({
    ...input.archiveIdentity,
    expectedSha256: issuance.pdfSha256,
  });
  if (!recovered) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_ATTESTATION_INVALID',
      'The archived PDF for this completed issuance could not be recovered.',
    );
  }
  assertArchiveAttestation(
    recovered.attestation,
    issuance.pdfSha256,
    'expected_sha256',
    issuance.pdfStorageKey,
  );
  return {
    issuance,
    archive: recovered.attestation,
    resumed: true,
    officialStatus: input.officialStatus,
  };
}

export function createOfficialBulletinIssuanceService(
  dependencies: OfficialBulletinIssuanceServiceDependencies,
) {
  const environment = dependencies.environment ?? process.env;
  const getTrustRegistry = () => dependencies.trustRegistry
    ?? loadOfficialBulletinTrustRegistry(environment);
  const getQrTokenCipher = () => dependencies.qrTokenCipher
    ?? loadOfficialBulletinQrTokenCipher(environment);
  const getAssertionKeyring = () => dependencies.assertionKeyring
    ?? loadOfficialBulletinAssertionKeyring(environment);
  const rectificationService = createOfficialBulletinRectificationService({
    registry: dependencies.registry,
    environment,
    assertionKeyring: dependencies.assertionKeyring,
  });
  const revocationService = createOfficialBulletinRevocationService({
    registry: dependencies.registry,
    environment,
    assertionKeyring: dependencies.assertionKeyring,
  });
  const secureOrchestrator = dependencies.publicationRegistry
    && dependencies.encryptedArchive
    && dependencies.dataProvider
    ? createOfficialBulletinSecureIssuanceOrchestrator({
      issuanceRegistry: dependencies.registry,
      publicationRegistry: dependencies.publicationRegistry,
      encryptedArchive: dependencies.encryptedArchive,
      dataProvider: dependencies.dataProvider,
      environment,
      assertionKeyring: dependencies.assertionKeyring,
      qrTokenCipher: dependencies.qrTokenCipher,
    })
    : null;

  return {
    async rectify(input: RectifyOfficialBulletinInput): Promise<void> {
      await rectificationService.rectify(input);
    },
    async revoke(input: RevokeOfficialBulletinInput): Promise<void> {
      await revocationService.revoke(input);
    },
    async issueFirst(
      input: OfficialBulletinSecureIssuanceInput,
      onDiagnosticStage?: (
        stage: OfficialBulletinIssuanceDiagnosticStage,
        substage?: string,
      ) => void,
    ): Promise<OfficialBulletinSecureIssuanceResult> {
      if (!secureOrchestrator) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The secure issuance path requires the 0163 publication registry, AES-GCM archive service, and authorized bulletin data provider.',
        );
      }
      return secureOrchestrator.issueFirst(input, onDiagnosticStage);
    },
    async issueDuplicate(input: OfficialBulletinSecureDuplicateInput): Promise<OfficialBulletinSecureIssuanceResult> {
      if (!secureOrchestrator) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The secure issuance path requires the 0163 publication registry, AES-GCM archive service, and authorized bulletin data provider.',
        );
      }
      return secureOrchestrator.issueDuplicate(input);
    },
    async issue(input: IssueOfficialBulletinInput): Promise<OfficialBulletinIssuanceResult> {
      const actor = assertAuthorizedOfficialBulletinAction({
        request: input.request,
        targetSchoolId: input.targetSchoolId,
        action: 'issue',
      });
      assertRegistryWritesEnabled();
      assertIdempotencyKey(input.idempotencyKey);
      const archive = dependencies.archive;
      if (!archive) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The legacy plaintext archive service is not configured; use the secure issueFirst path.',
        );
      }
      if (!isPositiveSafeInteger(input.versionId)) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
          'versionId must be a positive safe integer.',
        );
      }

      setDiagnosticStage('assertion_identity');
      const assertionIdentity = resolveVerifiedAssertionIdentity({
        context: input.request.user?.accessContext,
        claims: input.request.user?.accessClaims,
      });
      const readAssertion = getAssertionKeyring().createV2({
        ...assertionIdentity,
        operation: 'read_version',
        fields: {
          versionId: input.versionId,
          targetSchoolId: input.targetSchoolId,
        },
      }).encoded;
      const context = await dependencies.registry.loadVersionContext(input.versionId, readAssertion);
      if (!context) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_NOT_FOUND',
          'The official bulletin version was not found.',
        );
      }
      if (
        context.identity.schoolId !== input.targetSchoolId
        || context.version.id !== input.versionId
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_SCOPE_MISMATCH',
          'The official bulletin version is outside the authorized school scope.',
        );
      }

      const verificationToken = verifyVersionAndRecoverQrToken(
        context.identity,
        context.version,
        getTrustRegistry(),
        getQrTokenCipher(),
      );
      try {
        const snapshot = validateOfficialBulletinSnapshotV1(context.version.snapshot);
        if (
          snapshot.schoolId !== context.identity.schoolId
          || snapshot.pdf.studentId !== context.identity.studentId
          || snapshot.pdf.schoolYearId !== context.identity.academicYearId
          || snapshot.pdf.termId !== context.identity.termId
          || (
            context.version.sourceBulletinId != null
            && snapshot.pdf.id !== context.version.sourceBulletinId
          )
        ) {
          throw new Error('snapshot identity does not match the persisted official bulletin version');
        }
      } catch (error) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_INTEGRITY_FAILURE',
          `The persisted snapshot identity is invalid: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const reserveAssertion = getAssertionKeyring().create({
        ...assertionIdentity,
        operation: 'reserve',
        versionId: input.versionId,
        issuanceId: null,
        idempotencyKey: input.idempotencyKey,
        targetSchoolId: context.identity.schoolId,
      }).encoded;
      const createBlockAssertion = (issuanceId: OfficialBulletinPersistedId) =>
        getAssertionKeyring().create({
          ...assertionIdentity,
          operation: 'block',
          versionId: input.versionId,
          issuanceId,
          idempotencyKey: input.idempotencyKey,
        }).encoded;
      const issuance = await dependencies.registry.reserveIssuance(
        input.versionId,
        input.idempotencyKey,
        reserveAssertion,
      );
      assertIssuanceMatchesRequest(
        issuance,
        input.versionId,
        input.requestedCopyKind,
        input.idempotencyKey,
      );
      const completedOfficialStatus = issuance.state === 'completed'
        ? resolveCompletedOfficialBulletinStatus({
          copyKind: issuance.copyKind,
          versionNumber: context.version.versionNumber,
          versionState: context.state,
        })
        : null;
      const stateMatchesReservation = issuance.state === 'completed'
        ? completedOfficialStatus !== null
        : issuance.state === 'blocked'
          ? true
        : issuance.copyKind === 'first'
          ? context.state === 'published'
          : context.state === 'issued';
      if (!stateMatchesReservation) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
          'The version state is not eligible for the reserved copy type.',
        );
      }

      const archiveIdentity: OfficialBulletinArchiveIdentity = {
        schoolId: context.identity.schoolId,
        officialBulletinId: context.identity.id,
        officialNumber: context.identity.officialNumber,
        versionId: context.version.id,
        versionNumber: context.version.versionNumber,
        issuanceId: issuance.id,
        copyNumber: issuance.copyNumber,
        copyKind: issuance.copyKind,
        idempotencyKey: input.idempotencyKey,
      };

      if (issuance.state === 'completed') {
        if (!completedOfficialStatus) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
            'The completed issuance is not in a recoverable official bulletin state.',
          );
        }
        return recoverCompletedOfficialBulletinIssuance({
          issuance,
          archive,
          archiveIdentity,
          officialStatus: completedOfficialStatus,
        });
      }

      if (issuance.state === 'blocked') {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_BLOCKED',
          `The issuance reservation is blocked: ${issuance.blockedReasonCode ?? 'ARCHIVE_NOT_VERIFIED'}. Administrative resolution is required before reuse.`,
        );
      }

      if (issuance.state !== 'pending') {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_NOT_PENDING',
          'A failed issuance is retained; start a new intentional request with a new idempotency key.',
        );
      }

      if (issuance.pdfSha256 !== null || issuance.pdfStorageKey !== null) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
          'A pending issuance cannot contain finalized PDF metadata.',
        );
      }

      const recovered = await archive.recoverPdf(archiveIdentity);
      if (recovered) {
        await dependencies.registry.markIssuanceBlocked({
          issuanceId: issuance.id,
          reasonCode: 'ARCHIVE_PROOF_MISSING',
          assertion: createBlockAssertion(issuance.id),
        });
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_PENDING_ARCHIVE_UNVERIFIED',
          'A pending issuance archive exists, but its bytes are stored_bytes_only and cannot be finalized without an independently persisted expected hash.',
        );
      }

      let pdfBytes: Uint8Array;
      try {
        pdfBytes = await dependencies.renderPdf({
          officialBulletinId: context.identity.id,
          officialNumber: context.identity.officialNumber,
          versionId: context.version.id,
          versionNumber: context.version.versionNumber,
          copyKind: issuance.copyKind,
          copyNumber: issuance.copyNumber,
          copyLabel: issuance.copyKind === 'first' ? null : 'DUPLICATA',
          verificationToken,
        });
      } catch (error) {
        await dependencies.registry.markIssuanceBlocked({
          issuanceId: issuance.id,
          reasonCode: 'BEFORE_ARCHIVE',
          assertion: createBlockAssertion(issuance.id),
        });
        throw error;
      }
      const commitment = archive.prepareArchiveCommit({
        ...archiveIdentity,
        pdfBytes,
      });
      const commitAssertion = getAssertionKeyring().create({
        ...assertionIdentity,
        operation: 'commit_archive',
        versionId: context.version.id,
        issuanceId: issuance.id,
        idempotencyKey: input.idempotencyKey,
        targetSchoolId: context.identity.schoolId,
        copyNumber: issuance.copyNumber,
        copyKind: issuance.copyKind,
        archiveCommitSha256: commitment.sha256,
        archiveCommitStorageKey: commitment.storageKey,
        archiveCommitSizeBytes: commitment.sizeBytes,
      }).encoded;
      try {
        await dependencies.registry.commitArchiveCommit({
          issuanceId: issuance.id,
          versionId: context.version.id,
          idempotencyKey: input.idempotencyKey,
          commitment,
          assertion: commitAssertion,
        });
      } catch (error) {
        await dependencies.registry.markIssuanceBlocked({
          issuanceId: issuance.id,
          reasonCode: 'BEFORE_ARCHIVE',
          assertion: createBlockAssertion(issuance.id),
        });
        throw error;
      }
      let attestation: OfficialBulletinArchiveAttestation;
      try {
        attestation = await archive.archivePdf({
          ...archiveIdentity,
          pdfBytes,
        });
      } catch (error) {
        await dependencies.registry.markIssuanceBlocked({
          issuanceId: issuance.id,
          reasonCode: 'ARCHIVE_NOT_VERIFIED',
          assertion: createBlockAssertion(issuance.id),
        });
        throw error;
      }
      const pdfSha256 = createHashSha256(pdfBytes);
      assertArchiveAttestation(attestation, pdfSha256, 'provided_pdf_bytes');
      const archiveProofVerificationBasis: 'provided_pdf_bytes' | 'expected_sha256' =
        attestation.verificationBasis === 'provided_pdf_bytes'
          ? 'provided_pdf_bytes'
          : 'expected_sha256';
      if (
        attestation.sha256 !== commitment.sha256
        || attestation.storageKey !== commitment.storageKey
        || attestation.sizeBytes !== commitment.sizeBytes
      ) {
        await dependencies.registry.markIssuanceBlocked({
          issuanceId: issuance.id,
          reasonCode: 'ARCHIVE_PROOF_MISMATCH',
          assertion: createBlockAssertion(issuance.id),
        });
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ARCHIVE_ATTESTATION_INVALID',
          'The archive attestation does not match the persisted PDF commitment.',
        );
      }
      const proofAssertion = getAssertionKeyring().create({
        ...assertionIdentity,
        operation: 'record_archive_proof',
        versionId: context.version.id,
        issuanceId: issuance.id,
        idempotencyKey: input.idempotencyKey,
        targetSchoolId: context.identity.schoolId,
        copyNumber: issuance.copyNumber,
        copyKind: issuance.copyKind,
        archiveCommitSha256: commitment.sha256,
        archiveCommitStorageKey: commitment.storageKey,
        archiveCommitSizeBytes: commitment.sizeBytes,
        archiveProofSha256: attestation.sha256,
        archiveProofStorageKey: attestation.storageKey,
        archiveProofSizeBytes: attestation.sizeBytes,
        archiveProofVerifiedAt: attestation.verifiedAt,
        archiveProofVerificationBasis,
        archiveProofWriteDisposition: attestation.writeDisposition,
      }).encoded;
      try {
        await dependencies.registry.recordArchiveProof({
          issuanceId: issuance.id,
          versionId: context.version.id,
          idempotencyKey: input.idempotencyKey,
          proof: attestation,
          assertion: proofAssertion,
        });
      } catch (error) {
        await dependencies.registry.markIssuanceBlocked({
          issuanceId: issuance.id,
          reasonCode: 'ARCHIVE_PROOF_MISSING',
          assertion: createBlockAssertion(issuance.id),
        });
        throw error;
      }
      const completeAssertion = getAssertionKeyring().create({
        ...assertionIdentity,
        operation: 'complete',
        versionId: context.version.id,
        issuanceId: issuance.id,
        idempotencyKey: input.idempotencyKey,
        targetSchoolId: context.identity.schoolId,
        copyNumber: issuance.copyNumber,
        copyKind: issuance.copyKind,
        archiveCommitSha256: commitment.sha256,
        archiveCommitStorageKey: commitment.storageKey,
        archiveCommitSizeBytes: commitment.sizeBytes,
        archiveProofSha256: attestation.sha256,
        archiveProofStorageKey: attestation.storageKey,
        archiveProofSizeBytes: attestation.sizeBytes,
        archiveProofVerifiedAt: attestation.verifiedAt,
        archiveProofVerificationBasis,
        archiveProofWriteDisposition: attestation.writeDisposition,
        pdfSha256,
        pdfStorageKey: attestation.storageKey,
      }).encoded;
      assertOfficialBulletinIssuanceTransition('pending', 'completed');
      try {
        await dependencies.registry.completeIssuance({
          issuanceId: issuance.id,
          versionId: context.version.id,
          idempotencyKey: input.idempotencyKey,
          pdfSha256,
          pdfStorageKey: attestation.storageKey,
          archiveAttestation: attestation,
          assertion: completeAssertion,
        });
      } catch (error) {
        throw error;
      }
      return {
        issuance,
        archive: attestation,
        resumed: false,
        officialStatus: issuance.copyKind === 'first' && context.version.versionNumber > 1
          ? 'awaiting_rectification'
          : 'valid',
      };
    },
  };
}

function renderAssetsForSnapshot(
  snapshot: OfficialBulletinSnapshotV1,
  resources: OfficialBulletinSnapshotRenderResourceInput,
): OfficialBulletinSnapshotRenderAssetsV1 {
  if ((snapshot.renderResources.logo === null) !== (resources.logo == null)) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The decrypted logo resource presence differs from the immutable snapshot.',
    );
  }
  const asset = (bytes: Uint8Array) => ({
    bytes,
    sha256: createHashSha256(bytes),
    sizeBytes: bytes.byteLength,
  });
  const assets: OfficialBulletinSnapshotRenderAssetsV1 = {
    template: asset(resources.templateBytes),
    fonts: {
      regular: asset(resources.fonts.regular),
      bold: asset(resources.fonts.bold),
      boldItalic: asset(resources.fonts.boldItalic),
    },
    logo: resources.logo && snapshot.renderResources.logo
      ? {
        ...asset(resources.logo.bytes),
        sourcePath: resources.logo.sourcePath,
        mediaType: snapshot.renderResources.logo.mediaType,
      }
      : null,
  };
  if (!verifyOfficialBulletinSnapshotRenderAssetsV1(snapshot, assets)) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The decrypted render resources do not match the immutable snapshot fingerprints.',
    );
  }
  return assets;
}

function assertRecoveryCommitmentProof(
  commitment: OfficialBulletinEncryptedArchiveMetadata,
  proofValue: unknown,
): 'created' | 'already_present' | null {
  if (proofValue == null) return null;
  const proof = parseRecoveryObject(proofValue, 'encrypted archive proof');
  if (
    proof.ciphertextSha256 !== commitment.ciphertextSha256
    || parseRegistryInteger(proof.ciphertextSizeBytes, 'proof ciphertext size')
      !== commitment.ciphertextSizeBytes
    || typeof proof.verifiedAt !== 'string'
    || !Number.isFinite(Date.parse(proof.verifiedAt))
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The persisted encrypted archive proof does not match its commitment.',
    );
  }
  return archiveWriteDisposition(proof.writeDisposition);
}

function assertEncryptedArchiveAttestationMatches(
  metadata: OfficialBulletinEncryptedArchiveMetadata,
  attestation: import('./officialBulletinArchiveService.ts').OfficialBulletinEncryptedArchiveAttestation,
): void {
  if (
    attestation.archiveKind !== metadata.archiveKind
    || attestation.storageKey !== metadata.storageKey
    || attestation.plaintextSha256 !== metadata.plaintextSha256
    || attestation.plaintextSizeBytes !== metadata.plaintextSizeBytes
    || attestation.ciphertextSha256 !== metadata.ciphertextSha256
    || attestation.ciphertextSizeBytes !== metadata.ciphertextSizeBytes
    || attestation.encryptionKeyId !== metadata.encryptionKeyId
    || attestation.nonce !== metadata.nonce
    || attestation.authTag !== metadata.authTag
    || attestation.aadVersion !== metadata.aadVersion
    || attestation.verificationBasis !== 'readback_and_decryption'
    || !Number.isFinite(Date.parse(attestation.verifiedAt))
    || (attestation.writeDisposition !== 'created'
      && attestation.writeDisposition !== 'already_present')
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_ATTESTATION_INVALID',
      'The encrypted archive attestation does not match the committed envelope or prove read-back decryption.',
    );
  }
}

function assertEncryptedArchiveRecoveryMatches(
  metadata: OfficialBulletinEncryptedArchiveMetadata,
  recovered: {
    readonly plaintext: Buffer;
    readonly ciphertext: Buffer;
    readonly verification: OfficialBulletinEncryptedArchiveRecoveryVerification;
  },
): void {
  const verification = recovered.verification;
  if (
    createHashSha256(recovered.plaintext) !== metadata.plaintextSha256
    || recovered.plaintext.byteLength !== metadata.plaintextSizeBytes
    || createHashSha256(recovered.ciphertext) !== metadata.ciphertextSha256
    || recovered.ciphertext.byteLength !== metadata.ciphertextSizeBytes
    || verification.archiveKind !== metadata.archiveKind
    || verification.storageKey !== metadata.storageKey
    || verification.plaintextSha256 !== metadata.plaintextSha256
    || verification.plaintextSizeBytes !== metadata.plaintextSizeBytes
    || verification.ciphertextSha256 !== metadata.ciphertextSha256
    || verification.ciphertextSizeBytes !== metadata.ciphertextSizeBytes
    || verification.encryptionKeyId !== metadata.encryptionKeyId
    || verification.nonce !== metadata.nonce
    || verification.authTag !== metadata.authTag
    || verification.aadVersion !== metadata.aadVersion
    || verification.verificationBasis !== 'readback_and_decryption'
    || !Number.isFinite(Date.parse(verification.verifiedAt))
  ) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
      'The decrypted archive, read-back ciphertext, or recovery verification does not match the persisted commitment.',
    );
  }
}

function createPlainArchiveProof(input: {
  readonly storageKey: string;
  readonly plaintext: Uint8Array;
  readonly verifiedAt: string;
  readonly writeDisposition: 'created' | 'already_present';
  readonly verificationBasis: 'provided_pdf_bytes' | 'expected_sha256';
}): OfficialBulletinArchiveAttestation & {
  readonly verificationBasis: 'provided_pdf_bytes' | 'expected_sha256';
} {
  return {
    storageKey: input.storageKey,
    sha256: createHashSha256(input.plaintext),
    sizeBytes: input.plaintext.byteLength,
    verifiedAt: input.verifiedAt,
    writeDisposition: input.writeDisposition,
    verificationBasis: input.verificationBasis,
  };
}

function createFirstIssuanceRequestFingerprint(input: {
  readonly academicYearId: number;
  readonly schoolId: number;
  readonly sourceBulletinId: number;
  readonly studentId: number;
  readonly termId: number;
}): string {
  return JSON.stringify({
    academicYearId: input.academicYearId,
    schoolId: input.schoolId,
    sourceBulletinId: input.sourceBulletinId,
    studentId: input.studentId,
    termId: input.termId,
  });
}

function snapshotDecimalToNumber(value: OfficialBulletinExactDecimal | null): number | null {
  if (value === null) return null;
  const parsed = Number(value.value);
  if (!Number.isFinite(parsed)) {
    throw new OfficialBulletinIssuanceServiceError(
      'OFFICIAL_BULLETIN_INTEGRITY_FAILURE',
      'The persisted snapshot contains an invalid exact decimal.',
    );
  }
  return parsed;
}

function bulletinPdfDataFromSnapshot(snapshot: OfficialBulletinSnapshotV1): BulletinPdfData {
  const pdf = snapshot.pdf;
  const lines: BulletinPdfLine[] = pdf.subjectGroups.flatMap((group) => group.lines.map((line) => ({
    id: line.id,
    bulletinId: line.bulletinId,
    subjectId: line.subjectId,
    subjectName: line.subjectName,
    subjectCode: line.subjectCode,
    subjectTypeId: line.subjectTypeId,
    subjectTypeName: line.subjectTypeName,
    sortOrder: line.sortOrder,
    coefficient: snapshotDecimalToNumber(line.coefficient),
    average: snapshotDecimalToNumber(line.average),
    teacherName: line.teacherName,
    teacherLastName: line.teacherLastName,
    teacherFirstNames: line.teacherFirstNames,
    interrogation: snapshotDecimalToNumber(line.interrogation),
    devoir: snapshotDecimalToNumber(line.devoir),
    composition: snapshotDecimalToNumber(line.composition),
    classAverage: snapshotDecimalToNumber(line.classAverage),
    teacherComment: line.teacherComment,
    rank: line.rank,
  })));
  return {
    id: pdf.id,
    schoolId: snapshot.schoolId,
    studentId: pdf.studentId,
    studentName: pdf.studentName,
    studentMatricule: pdf.studentMatricule,
    studentGender: pdf.studentGender,
    studentStatus: pdf.studentStatus,
    classId: pdf.classId,
    className: pdf.className,
    classTeacherName: pdf.classTeacherName,
    classTeacherLastName: pdf.classTeacherLastName,
    classTeacherFirstNames: pdf.classTeacherFirstNames,
    classStudentCount: pdf.classStudentCount,
    schoolName: pdf.schoolName,
    principalName: pdf.principalName,
    principalGender: pdf.principalGender,
    schoolHasLycee: pdf.schoolHasLycee,
    school: pdf.school,
    schoolYearId: pdf.schoolYearId,
    schoolYearName: pdf.schoolYearName,
    termId: pdf.termId,
    termName: pdf.termName,
    termStartDate: pdf.termStartDate,
    termEndDate: pdf.termEndDate,
    average: snapshotDecimalToNumber(pdf.average),
    totalPoints: snapshotDecimalToNumber(pdf.totalPoints) ?? 0,
    totalCoefficients: snapshotDecimalToNumber(pdf.totalCoefficients) ?? 0,
    rank: pdf.rank,
    annualAverage: snapshotDecimalToNumber(pdf.annualAverage),
    annualRank: pdf.annualRank,
    promotionThreshold: snapshotDecimalToNumber(pdf.promotionThreshold),
    promotionDecision: pdf.promotionDecision,
    examMention: pdf.examMention,
    mention: pdf.mention,
    appreciation: pdf.appreciation,
    absences: pdf.absences,
    retards: pdf.retards,
    classHighestAverage: snapshotDecimalToNumber(pdf.classHighestAverage),
    classLowestAverage: snapshotDecimalToNumber(pdf.classLowestAverage),
    classAverage: snapshotDecimalToNumber(pdf.classAverage),
    generatedAt: pdf.generatedAt,
    lines,
    previousPeriodSummaries: pdf.previousPeriodSummaries.map((period) => ({
      termId: period.termId,
      label: period.label,
      average: snapshotDecimalToNumber(period.average),
      rank: period.rank,
    })),
  };
}

export function createOfficialBulletinSecureIssuanceOrchestrator(
  dependencies: OfficialBulletinSecureIssuanceDependencies,
) {
  const environment = dependencies.environment ?? process.env;
  const getAssertionKeyring = () => dependencies.assertionKeyring
    ?? loadOfficialBulletinAssertionKeyring(environment);
  const getSigningKeyring = () => dependencies.keyring
    ?? createOfficialBulletinKeyring(environment);
  const getQrTokenCipher = () => dependencies.qrTokenCipher
    ?? loadOfficialBulletinQrTokenCipher(environment);
  const loadRenderResources = dependencies.renderResourceLoader
    ?? loadOfficialBulletinSnapshotRenderResources;
  const automaticRuntimeServicesConfigured = (): boolean => Boolean(
    dependencies.encryptedArchive
    && dependencies.dataProvider?.getById
    && dependencies.publicationRegistry.readHistory
    && dependencies.publicationRegistry.readPreparationRecovery
    && dependencies.publicationRegistry.readIssuanceRecovery
    && dependencies.publicationRegistry.reserveAutomaticOperation,
  );
  const assertSecureIssuancePathEnabled = (): void => {
    if (environment.OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED !== 'true') {
      assertLocalOfficialBulletinIssuanceEnabled(environment);
      return;
    }

    const gateState = getOfficialBulletinAutomaticIssuanceGateState(
      environment,
      automaticRuntimeServicesConfigured(),
    );
    assertAutomaticOfficialBulletinIssuanceEnabled(gateState);

    if (getOfficialBulletinLocalIssuanceGateState(environment) !== 'enabled') {
      getAssertionKeyring();
      getSigningKeyring();
      getQrTokenCipher();
    }
  };

  return {
    async issueFirst(
      input: OfficialBulletinSecureIssuanceInput,
      onDiagnosticStage?: (
        stage: OfficialBulletinIssuanceDiagnosticStage,
        substage?: string,
      ) => void,
    ): Promise<OfficialBulletinSecureIssuanceResult> {
      const setDiagnosticStage = (
        stage: OfficialBulletinIssuanceDiagnosticStage,
        substage?: string,
      ): void => {
        onDiagnosticStage?.(stage, substage);
      };
      setDiagnosticStage('authorization');
      const actor = assertAuthorizedOfficialBulletinAction({
        request: input.request,
        targetSchoolId: input.targetSchoolId,
        action: 'issue',
      });
      assertSecureIssuancePathEnabled();
      if (!input.recoverExisting) assertIdempotencyKey(input.idempotencyKey);
      if (
        !isPositiveSafeInteger(input.sourceBulletinId)
        || !isPositiveSafeInteger(input.targetSchoolId)
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
          'A positive source bulletin ID and target school ID are required.',
        );
      }
      if (
        !dependencies.publicationRegistry.readPreparationRecovery
        || !dependencies.publicationRegistry.readIssuanceRecovery
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'Both 0164 recovery readers must be configured before official issuance.',
        );
      }

      setDiagnosticStage('assertion_identity');
      const assertionIdentity = resolveVerifiedAssertionIdentity({
        context: input.request.user?.accessContext,
        claims: input.request.user?.accessClaims,
      });
      const requestActor: BulletinPdfActor = {
        id: actor.userId,
        role: actor.role,
        schoolId: input.targetSchoolId,
      };
      setDiagnosticStage('source_bulletin_read');
      const sourceData = input.trustedSourceData
        ?? await dependencies.dataProvider.getById(requestActor, input.sourceBulletinId);
      if (!sourceData || sourceData.id !== input.sourceBulletinId) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_NOT_FOUND',
          'The source bulletin is unavailable in the authorized school.',
        );
      }
      if (
        sourceData.schoolId !== input.targetSchoolId
        || sourceData.schoolId == null
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_SCOPE_MISMATCH',
          'The source bulletin does not belong to the authorized school.',
        );
      }

      const requestSha256 = input.automaticRequestSha256
        ?? createHash('sha256')
          .update(createFirstIssuanceRequestFingerprint({
            academicYearId: sourceData.schoolYearId,
            schoolId: input.targetSchoolId,
            sourceBulletinId: input.sourceBulletinId,
            studentId: sourceData.studentId,
            termId: sourceData.termId,
          }), 'utf8')
          .digest('hex');
      if (input.recoverExisting) {
        setDiagnosticStage('history_assertion');
        const historyAssertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'read_history',
          {
            targetSchoolId: input.targetSchoolId,
            studentId: sourceData.studentId,
            academicYearId: sourceData.schoolYearId,
            termId: sourceData.termId,
          },
        );
        setDiagnosticStage('history_read');
        const historyValue = await dependencies.publicationRegistry.readHistory({
          schoolId: input.targetSchoolId,
          studentId: sourceData.studentId,
          academicYearId: sourceData.schoolYearId,
          termId: sourceData.termId,
          assertion: historyAssertion,
        });
        if (historyValue == null) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_HISTORY_UNAVAILABLE',
            'PostgreSQL did not confirm the preparation history for this bulletin identity.',
          );
        }
        const history = parseRecoveryObject(historyValue, 'official bulletin history');
        const preparations = Array.isArray(history.preparations)
          ? history.preparations.map((preparation) => parseRecoveryObject(
            preparation,
            'history preparation',
          ))
          : [];
        const openPreparations = preparations.filter(
          (preparation) => ['reserved', 'prepared', 'published'].includes(String(preparation.state)),
        );
        if (openPreparations.length !== 1) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
            'The server did not find exactly one recoverable official preparation.',
          );
        }
        const existingPreparation = openPreparations[0];
        const preparationId = existingPreparation.preparationId;
        const preparationKey = existingPreparation.preparationKey;
        if (
          existingPreparation.canResumeByCurrentActor !== true
          || existingPreparation.reservationIntent !== 'first_issuance'
          || typeof preparationId !== 'string'
          || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
            .test(preparationId)
          || typeof preparationKey !== 'string'
          || preparationKey.length === 0
          || preparationKey.length > 256
          || existingPreparation.requestSha256 !== requestSha256
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
            'The preparation is not recoverable by this actor or does not match the current source identity.',
          );
        }
        assertIdempotencyKey(preparationKey);
        const versionId = parsePositiveSafeInteger(existingPreparation.versionId);
        if (!isPositiveSafeInteger(versionId)) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
            'The recoverable preparation has no valid version identifier.',
          );
        }
        const historyIssuances = Array.isArray(history.issuances)
          ? history.issuances.map((issuance) => parseRecoveryObject(
            issuance,
            'history issuance',
          ))
          : [];
        const matchingPendingIssuances = historyIssuances.filter(
          (issuance) => parsePositiveSafeInteger(issuance.version_id) === versionId
            && issuance.copy_kind === 'first'
            && parsePositiveSafeInteger(issuance.copy_number) === 1
            && issuance.state === 'pending'
            && issuance.idempotency_key === preparationKey,
        );
        if (matchingPendingIssuances.length > 1) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
            'The preparation has more than one pending first issuance.',
          );
        }
        const pendingIssuanceId = matchingPendingIssuances.length === 1
          ? parsePositiveSafeInteger(matchingPendingIssuances[0].id)
          : undefined;
        input = {
          ...input,
          idempotencyKey: preparationKey,
          recoverExisting: false,
          resume: {
            preparationId,
            ...(pendingIssuanceId === undefined ? {} : { issuanceId: pendingIssuanceId }),
          },
        };
      }
      if (!input.resume) {
        setDiagnosticStage('history_assertion');
        const historyAssertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'read_history',
          {
            targetSchoolId: input.targetSchoolId,
            studentId: sourceData.studentId,
            academicYearId: sourceData.schoolYearId,
            termId: sourceData.termId,
          },
        );
        setDiagnosticStage('history_read');
        const historyValue = await dependencies.publicationRegistry.readHistory({
          schoolId: input.targetSchoolId,
          studentId: sourceData.studentId,
          academicYearId: sourceData.schoolYearId,
          termId: sourceData.termId,
          assertion: historyAssertion,
        });
        if (historyValue != null) {
          const history = parseRecoveryObject(historyValue, 'official bulletin history');
          const historyIssuances = Array.isArray(history.issuances)
            ? history.issuances.map((issuance) => parseRecoveryObject(issuance, 'history issuance'))
            : [];
          const historyEvents = Array.isArray(history.events)
            ? history.events.map((event) => parseRecoveryObject(event, 'history event'))
            : [];
          const firstIssuanceSucceeded = historyEvents.some(
            (event) => event.event_type === 'first_issuance_succeeded',
          ) || historyIssuances.some(
            (issuance) => issuance.copy_kind === 'first'
              && parsePositiveSafeInteger(issuance.copy_number) === 1
              && issuance.state === 'completed',
          );
          const matchingFirstIssuance = historyIssuances.some(
            (issuance) => issuance.copy_kind === 'first'
              && parsePositiveSafeInteger(issuance.copy_number) === 1
              && issuance.idempotency_key === input.idempotencyKey,
          );
          if (firstIssuanceSucceeded && !matchingFirstIssuance) {
            throw new OfficialBulletinIssuanceServiceError(
              'OFFICIAL_BULLETIN_ALREADY_ISSUED',
              'An official first issuance already exists for this bulletin identity.',
            );
          }
          const historyPreparations = Array.isArray(history.preparations)
            ? history.preparations.map((preparation) => parseRecoveryObject(
              preparation,
              'history preparation',
            ))
            : [];
          const matchingExistingIssuance = historyIssuances.some(
            (issuance) => issuance.idempotency_key === input.idempotencyKey,
          );
          const openPreparations = historyPreparations.filter(
            (preparation) => ['reserved', 'prepared', 'published'].includes(String(preparation.state)),
          );
          if (
            openPreparations.length > 0
            && !matchingExistingIssuance
          ) {
            throw new OfficialBulletinIssuanceServiceError(
              'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
              'An existing preparation must be recovered or closed before a new first-issuance key can be reserved.',
            );
          }
        }
      }
      if (input.resume) {
        setDiagnosticStage('preparation_recovery');
        if (
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
            .test(input.resume.preparationId)
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
            'A valid existing preparation is required for a technical resume.',
          );
        }
        const resumePreparationAssertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'read_preparation_recovery',
          {
            preparationId: input.resume.preparationId,
            preparationKey: input.idempotencyKey,
            requestSha256,
            targetSchoolId: input.targetSchoolId,
            studentId: sourceData.studentId,
            academicYearId: sourceData.schoolYearId,
            termId: sourceData.termId,
          },
        );
        const resumePreparation = parseRecoveryObject(
          await dependencies.publicationRegistry.readPreparationRecovery({
            preparationId: input.resume.preparationId,
            assertion: resumePreparationAssertion,
          }),
          'preparation recovery',
        );
        const resumePreparationMetadata = parseRecoveryObject(
          resumePreparation.preparation,
          'preparation metadata',
        );
        if (
          resumePreparationMetadata.canResumeByCurrentActor !== true
          || resumePreparationMetadata.preparationId !== input.resume.preparationId
          || resumePreparationMetadata.preparationKey !== input.idempotencyKey
          || resumePreparationMetadata.requestSha256 !== requestSha256
          || parseRegistryInteger(resumePreparationMetadata.schoolId, 'preparation school ID')
            !== input.targetSchoolId
          || parseRegistryInteger(resumePreparationMetadata.studentId, 'preparation student ID')
            !== sourceData.studentId
          || parseRegistryInteger(resumePreparationMetadata.academicYearId, 'preparation school year ID')
            !== sourceData.schoolYearId
          || parseRegistryInteger(resumePreparationMetadata.termId, 'preparation term ID')
            !== sourceData.termId
          || parseRegistryInteger(resumePreparationMetadata.versionId, 'preparation version ID') <= 0
          || parseRegistryInteger(resumePreparationMetadata.officialBulletinId, 'preparation bulletin ID') <= 0
          || parseRegistryInteger(resumePreparationMetadata.versionNumber, 'preparation version number') <= 0
          || resumePreparationMetadata.state === 'abandoned'
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
            'The existing preparation is unavailable or cannot be resumed by this actor.',
          );
        }
        if (input.resume.issuanceId !== undefined) {
          if (!isPositiveSafeInteger(input.resume.issuanceId)) {
            throw new OfficialBulletinIssuanceServiceError(
              'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
              'The existing issuance identifier is invalid.',
            );
          }
          const resumeIssuanceAssertion = buildAssertionV2(
            getAssertionKeyring(),
            assertionIdentity,
            'read_issuance_recovery',
            {
              versionId: parseRegistryInteger(
                resumePreparationMetadata.versionId,
                'preparation version ID',
              ),
              issuanceId: input.resume.issuanceId,
              officialBulletinId: parseRegistryInteger(
                resumePreparationMetadata.officialBulletinId,
                'preparation bulletin ID',
              ),
              targetSchoolId: input.targetSchoolId,
              idempotencyKey: input.idempotencyKey,
            },
          );
          const resumeIssuance = parseRecoveryObject(
            await dependencies.publicationRegistry.readIssuanceRecovery({
              versionId: parseRegistryInteger(
                resumePreparationMetadata.versionId,
                'preparation version ID',
              ),
              issuanceId: input.resume.issuanceId,
              assertion: resumeIssuanceAssertion,
            }),
            'issuance recovery',
          );
          const resumeIssuanceMetadata = parseRecoveryObject(
            resumeIssuance.issuance,
            'issuance metadata',
          );
          if (
            parseRegistryInteger(resumeIssuanceMetadata.issuanceId, 'issuance ID')
              !== input.resume.issuanceId
            || parseRegistryInteger(resumeIssuanceMetadata.versionId, 'issuance version ID')
              !== parseRegistryInteger(resumePreparationMetadata.versionId, 'preparation version ID')
            || resumeIssuanceMetadata.idempotencyKey !== input.idempotencyKey
            || resumeIssuanceMetadata.copyKind !== 'first'
            || parseRegistryInteger(resumeIssuanceMetadata.copyNumber, 'issuance copy number') !== 1
          ) {
            throw new OfficialBulletinIssuanceServiceError(
              'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
              'The existing issuance is unavailable or does not match the idempotent request.',
            );
          }
        }
      }
      setDiagnosticStage('render_resource_archive', 'render_standard_font_preflight');
      await preflightOfficialBulletinStandardFonts();
      setDiagnosticStage('preparation_reservation_assertion');
      const preparationAssertion = buildAssertionV2(
        getAssertionKeyring(),
        assertionIdentity,
        'reserve_preparation',
        {
          preparationKey: input.idempotencyKey,
          requestSha256,
          targetSchoolId: input.targetSchoolId,
          studentId: sourceData.studentId,
          academicYearId: sourceData.schoolYearId,
          termId: sourceData.termId,
        },
      );
      setDiagnosticStage('preparation_reservation');
      const preparation = await dependencies.publicationRegistry.reservePreparation({
        schoolId: input.targetSchoolId,
        studentId: sourceData.studentId,
        academicYearId: sourceData.schoolYearId,
        termId: sourceData.termId,
        preparationKey: input.idempotencyKey,
        requestSha256,
        assertion: preparationAssertion,
      });
      if (
        input.resume
        && preparation.preparationId !== input.resume.preparationId
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The idempotent reservation does not match the existing preparation.',
        );
      }
      if (
        preparation.state === 'abandoned'
        || preparation.versionNumber < 1
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
          preparation.state === 'abandoned'
            ? 'The idempotent preparation was abandoned and cannot be issued.'
            : 'The first-issuance preparation returned an invalid version number.',
        );
      }
      if (
        preparation.officialBulletinId <= 0
        || preparation.versionId <= 0
        || preparation.officialNumber.trim() === ''
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
          'The PostgreSQL preparation reservation is incomplete.',
        );
      }

      setDiagnosticStage('preparation_recovery');
      const readPreparationAssertion = buildAssertionV2(
        getAssertionKeyring(),
        assertionIdentity,
        'read_preparation_recovery',
        {
          preparationId: preparation.preparationId,
          preparationKey: input.idempotencyKey,
          requestSha256,
          targetSchoolId: input.targetSchoolId,
          studentId: sourceData.studentId,
          academicYearId: sourceData.schoolYearId,
          termId: sourceData.termId,
        },
      );
      const preparationRecovery = parseRecoveryObject(
        await dependencies.publicationRegistry.readPreparationRecovery({
          preparationId: preparation.preparationId,
          assertion: readPreparationAssertion,
        }),
        'preparation recovery',
      );
      const recoveredPreparation = parseRecoveryObject(
        preparationRecovery.preparation,
        'preparation metadata',
      );
      if (
        recoveredPreparation.canResumeByCurrentActor !== true
        || recoveredPreparation.preparationId !== preparation.preparationId
        || recoveredPreparation.preparationKey !== input.idempotencyKey
        || recoveredPreparation.state !== preparation.state
        || recoveredPreparation.requestSha256 !== requestSha256
        || parseRegistryInteger(recoveredPreparation.schoolId, 'preparation school ID')
          !== input.targetSchoolId
        || parseRegistryInteger(recoveredPreparation.studentId, 'preparation student ID')
          !== sourceData.studentId
        || parseRegistryInteger(recoveredPreparation.academicYearId, 'preparation school year ID')
          !== sourceData.schoolYearId
        || parseRegistryInteger(recoveredPreparation.termId, 'preparation term ID')
          !== sourceData.termId
        || parseRegistryInteger(recoveredPreparation.officialBulletinId, 'preparation bulletin ID')
          !== preparation.officialBulletinId
        || recoveredPreparation.officialNumber !== preparation.officialNumber
        || parseRegistryInteger(recoveredPreparation.versionId, 'preparation version ID')
          !== preparation.versionId
        || parseRegistryInteger(recoveredPreparation.versionNumber, 'preparation version number')
          !== preparation.versionNumber
        || recoveredPreparation.previousManifestSha256 !== preparation.previousManifestSha256
        || (input.resume && (
          parseRegistryInteger(recoveredPreparation.officialBulletinId, 'preparation bulletin ID')
            <= 0
          || recoveredPreparation.preparationId !== input.resume.preparationId
        ))
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The recovered preparation does not match this idempotent request.',
        );
      }

      const encryptedRenderCommitment = preparationRecovery.renderArchiveCommitment;
      const renderPreparationAssertionFields = {
        preparationKey: input.idempotencyKey,
        requestSha256,
        targetSchoolId: input.targetSchoolId,
        officialBulletinId: preparation.officialBulletinId,
        officialNumber: preparation.officialNumber,
        versionId: preparation.versionId,
        versionNumber: preparation.versionNumber,
        studentId: sourceData.studentId,
        academicYearId: sourceData.schoolYearId,
        termId: sourceData.termId,
      };
      const snapshotIdentity = {
        schoolId: input.targetSchoolId,
        studentId: sourceData.studentId,
        classId: sourceData.classId,
        academicYearId: sourceData.schoolYearId,
        termId: sourceData.termId,
        sourceBulletinId: input.sourceBulletinId,
      };
      let renderResources: OfficialBulletinSnapshotRenderResourceInput;
      let renderAssets: OfficialBulletinSnapshotRenderAssetsV1;
      let snapshot: OfficialBulletinSnapshotV1;
      let renderArchiveMetadata: OfficialBulletinEncryptedArchiveMetadata | null = null;
      let verificationToken: string;
      setDiagnosticStage('snapshot_signature');
      const signingKeyring = getSigningKeyring();
      const qrTokenCipher = getQrTokenCipher();

      if (preparation.state === 'reserved') {
        if (encryptedRenderCommitment == null) {
          setDiagnosticStage('render_resource_archive', 'render_font_probe_create');
          renderResources = await loadRenderResources(
            sourceData,
            (substage) => setDiagnosticStage('render_resource_archive', substage),
          );
          setDiagnosticStage('render_resource_archive', 'render_bundle_serialize');
          const resourceBundle = serializeRenderResourceBundle(renderResources);
          setDiagnosticStage('render_resource_archive', 'render_archive_reservation');
          const reservation = dependencies.encryptedArchive.createReservation({
            archiveKind: 'render_resources',
            preparationId: preparation.preparationId,
            schoolId: input.targetSchoolId,
          });
          setDiagnosticStage('render_resource_archive', 'render_nonce_assertion');
          const nonceAssertion = buildAssertionV2(
            getAssertionKeyring(),
            assertionIdentity,
            'reserve_archive_nonce',
            {
              archiveKind: 'render_resources',
              preparationId: preparation.preparationId,
              issuanceId: null,
              encryptionKeyId: reservation.encryptionKeyId,
              nonce: reservation.nonce,
              renderStorageKey: reservation.storageKey,
              aadVersion: 1,
              ...renderPreparationAssertionFields,
            },
          );
          setDiagnosticStage('render_resource_archive', 'render_nonce_reservation');
          await dependencies.publicationRegistry.reserveEncryptionNonce({
            archiveKind: 'render_resources',
            preparationId: preparation.preparationId,
            issuanceId: null,
            encryptionKeyId: reservation.encryptionKeyId,
            nonce: reservation.nonce,
            storageKey: reservation.storageKey,
            assertion: nonceAssertion,
          });
          setDiagnosticStage('render_resource_archive', 'render_encryption');
          const envelope = dependencies.encryptedArchive.encrypt({
            reservation,
            plaintext: resourceBundle,
          });
          renderArchiveMetadata = envelope;
          setDiagnosticStage('render_resource_archive', 'render_commit_assertion');
          const commitAssertion = buildAssertionV2(
            getAssertionKeyring(),
            assertionIdentity,
            'render_archive_commit',
            {
              preparationId: preparation.preparationId,
              ...renderPreparationAssertionFields,
              renderStorageKey: envelope.storageKey,
              renderPlainSha256: envelope.plaintextSha256,
              renderPlainSizeBytes: envelope.plaintextSizeBytes,
              renderCipherSha256: envelope.ciphertextSha256,
              renderCipherSizeBytes: envelope.ciphertextSizeBytes,
              renderEncryptionKeyId: envelope.encryptionKeyId,
              renderNonce: envelope.nonce,
              renderAuthTag: envelope.authTag,
              aadVersion: 1,
            },
          );
          setDiagnosticStage('render_resource_archive', 'render_commit');
          await dependencies.publicationRegistry.commitRenderArchive({
            preparationId: preparation.preparationId,
            storageKey: envelope.storageKey,
            plaintextSha256: envelope.plaintextSha256,
            plaintextSizeBytes: envelope.plaintextSizeBytes,
            ciphertextSha256: envelope.ciphertextSha256,
            ciphertextSizeBytes: envelope.ciphertextSizeBytes,
            encryptionKeyId: envelope.encryptionKeyId,
            nonce: envelope.nonce,
            authTag: envelope.authTag,
            assertion: commitAssertion,
          });
          const renderAttestation = await dependencies.encryptedArchive.archiveAndVerify(
            envelope,
            (substage) => setDiagnosticStage(
              'render_resource_archive',
              substage === 'archive_object_write'
                ? 'render_archive_object_write'
                : substage === 'archive_object_readback'
                  ? 'render_archive_object_readback'
                  : 'render_archive_decrypt_verify',
            ),
          );
          assertEncryptedArchiveAttestationMatches(envelope, renderAttestation);
          setDiagnosticStage('render_resource_archive', 'render_proof_assertion');
          const renderProofAssertion = buildAssertionV2(
            getAssertionKeyring(),
            assertionIdentity,
            'render_archive_proof',
            {
              preparationId: preparation.preparationId,
              ...renderPreparationAssertionFields,
              renderStorageKey: envelope.storageKey,
              renderPlainSha256: envelope.plaintextSha256,
              renderPlainSizeBytes: envelope.plaintextSizeBytes,
              renderCipherSha256: renderAttestation.ciphertextSha256,
              renderCipherSizeBytes: renderAttestation.ciphertextSizeBytes,
              renderEncryptionKeyId: envelope.encryptionKeyId,
              renderNonce: envelope.nonce,
              renderAuthTag: envelope.authTag,
              aadVersion: 1,
              writeDisposition: renderAttestation.writeDisposition,
            },
          );
          setDiagnosticStage('render_resource_archive', 'render_proof');
          await dependencies.publicationRegistry.proveRenderArchive({
            preparationId: preparation.preparationId,
            ciphertextSha256: renderAttestation.ciphertextSha256,
            ciphertextSizeBytes: renderAttestation.ciphertextSizeBytes,
            writeDisposition: renderAttestation.writeDisposition,
            assertion: renderProofAssertion,
          });
        } else {
          setDiagnosticStage('render_resource_archive', 'render_recovery_metadata');
          const metadata = parseEncryptedArchiveMetadata(encryptedRenderCommitment, {
            archiveKind: 'render_resources',
            preparationId: preparation.preparationId,
            issuanceId: null,
            schoolId: input.targetSchoolId,
            officialBulletinId: null,
            versionId: null,
          });
          renderArchiveMetadata = metadata;
          const recovered = await dependencies.encryptedArchive.recoverAndVerify(
            metadata,
            (substage) => setDiagnosticStage(
              'render_resource_archive',
              substage === 'archive_object_readback'
                ? 'render_recovery_read'
                : 'render_recovery_decrypt_verify',
            ),
          );
          setDiagnosticStage('render_resource_archive', 'render_recovery_attestation');
          assertEncryptedArchiveRecoveryMatches(metadata, recovered);
          const recoveredEnvelope: OfficialBulletinEncryptedArchiveEnvelope = {
            ...metadata,
            ciphertext: recovered.ciphertext,
          };
          const attestation = await dependencies.encryptedArchive.archiveAndVerify(
            recoveredEnvelope,
            (substage) => setDiagnosticStage(
              'render_resource_archive',
              substage === 'archive_object_write'
                ? 'render_archive_object_write'
                : substage === 'archive_object_readback'
                  ? 'render_archive_object_readback'
                  : 'render_archive_decrypt_verify',
            ),
          );
          assertEncryptedArchiveAttestationMatches(recoveredEnvelope, attestation);
          const existingProofDisposition = assertRecoveryCommitmentProof(
            metadata,
            preparationRecovery.renderArchiveProof,
          );
          if (existingProofDisposition === null) {
            setDiagnosticStage('render_resource_archive', 'render_recovery_proof_assertion');
            const proofAssertion = buildAssertionV2(
              getAssertionKeyring(),
              assertionIdentity,
              'render_archive_proof',
              {
                preparationId: preparation.preparationId,
                ...renderPreparationAssertionFields,
                renderStorageKey: metadata.storageKey,
                renderPlainSha256: metadata.plaintextSha256,
                renderPlainSizeBytes: metadata.plaintextSizeBytes,
                renderCipherSha256: attestation.ciphertextSha256,
                renderCipherSizeBytes: attestation.ciphertextSizeBytes,
                renderEncryptionKeyId: metadata.encryptionKeyId,
                renderNonce: metadata.nonce,
                renderAuthTag: metadata.authTag,
                aadVersion: 1,
                writeDisposition: attestation.writeDisposition,
              },
            );
            setDiagnosticStage('render_resource_archive', 'render_recovery_proof');
            await dependencies.publicationRegistry.proveRenderArchive({
              preparationId: preparation.preparationId,
              ciphertextSha256: attestation.ciphertextSha256,
              ciphertextSizeBytes: attestation.ciphertextSizeBytes,
              writeDisposition: attestation.writeDisposition,
              assertion: proofAssertion,
            });
          }
          setDiagnosticStage('render_resource_archive', 'render_bundle_deserialize');
          renderResources = deserializeRenderResourceBundle(recovered.plaintext);
        }

        const generatedAtValue = sourceData.generatedAt ?? recoveredPreparation.createdAt;
        const generatedAt = typeof generatedAtValue === 'string'
          ? new Date(generatedAtValue)
          : new Date(Number.NaN);
        if (!Number.isFinite(generatedAt.getTime())) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
            'The source bulletin generation timestamp cannot be frozen.',
          );
        }
        const pdfDataWithGeneratedAt: BulletinPdfData = {
          ...sourceData,
          generatedAt: generatedAt.toISOString(),
        };
        const pdfData = bindOfficialBulletinPdfDataToRenderResources(
          pdfDataWithGeneratedAt,
          renderResources,
        );
        const accessContext = input.request.user?.accessContext;
        if (!accessContext) {
          throw new OfficialBulletinIssuanceServiceError(
            'UNAUTHENTICATED_ACTOR',
            'A verified access context is required to freeze the official snapshot.',
          );
        }
        setDiagnosticStage('snapshot_signature');
        const produced = prepareOfficialBulletinSnapshotV1({
          pdfData,
          identity: snapshotIdentity,
          provenance: {
            authenticatedUserId: actor.userId,
            accessContext,
            schoolId: input.targetSchoolId,
            simulated: input.request.user?.simulated,
          },
          renderResources,
        });
        snapshot = produced.snapshot;
        renderAssets = produced.renderAssets;
        const integrity = createOfficialBulletinSnapshotIntegrity(snapshot);
        const signedAt = new Date().toISOString();
        const manifest = createOfficialBulletinManifest({
          officialBulletinId: preparation.officialBulletinId,
          officialNumber: preparation.officialNumber,
          versionNumber: preparation.versionNumber,
          snapshotSchemaVersion: OFFICIAL_BULLETIN_SNAPSHOT_SCHEMA_VERSION,
          schoolId: input.targetSchoolId,
          studentId: sourceData.studentId,
          academicYearId: sourceData.schoolYearId,
          termId: sourceData.termId,
          snapshotSha256: integrity.snapshotSha256,
          previousManifestSha256: preparation.previousManifestSha256,
          signedAt,
          keyId: signingKeyring.activeKeyId,
        });
        const signature = signingKeyring.signManifest(manifest);
        const token = createOfficialBulletinVerificationToken();
        const tokenEnvelope = qrTokenCipher.encryptVerificationToken(token.token);
        if (!renderArchiveMetadata) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
            'The encrypted render-resource commitment is unavailable for version preparation.',
          );
        }
        const prepareVersionAssertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'prepare_version',
          {
            preparationId: preparation.preparationId,
            preparationKey: input.idempotencyKey,
            requestSha256,
            targetSchoolId: input.targetSchoolId,
            officialBulletinId: preparation.officialBulletinId,
            officialNumber: preparation.officialNumber,
            versionId: preparation.versionId,
            versionNumber: preparation.versionNumber,
            studentId: sourceData.studentId,
            academicYearId: sourceData.schoolYearId,
            termId: sourceData.termId,
            previousManifestSha256: preparation.previousManifestSha256,
            snapshotSha256: integrity.snapshotSha256,
            signature,
            manifestKeyId: signingKeyring.activeKeyId,
            manifestSha256: hashOfficialBulletinManifest(manifest),
            verificationTokenHash: token.tokenHash,
            tokenEnvelopeSha256: createHashSha256(Buffer.from(
              canonicalizeOfficialBulletinSnapshot(tokenEnvelope),
              'utf8',
            )),
            renderPlainSha256: renderArchiveMetadata.plaintextSha256,
            renderPlainSizeBytes: renderArchiveMetadata.plaintextSizeBytes,
            renderStorageKey: renderArchiveMetadata.storageKey,
            renderCipherSha256: renderArchiveMetadata.ciphertextSha256,
            renderCipherSizeBytes: renderArchiveMetadata.ciphertextSizeBytes,
            renderEncryptionKeyId: renderArchiveMetadata.encryptionKeyId,
            renderNonce: renderArchiveMetadata.nonce,
            renderAuthTag: renderArchiveMetadata.authTag,
            aadVersion: 1,
          },
        );
        setDiagnosticStage('version_preparation');
        await dependencies.publicationRegistry.prepareVersion({
          preparationId: preparation.preparationId,
          preparationKey: input.idempotencyKey,
          snapshot,
          snapshotSchemaVersion: OFFICIAL_BULLETIN_SNAPSHOT_SCHEMA_VERSION,
          snapshotSha256: integrity.snapshotSha256,
          manifest,
          signature,
          manifestKeyId: signingKeyring.activeKeyId,
          verificationTokenHash: token.tokenHash,
          verificationTokenEnvelope: tokenEnvelope,
          assertion: prepareVersionAssertion,
        });
        verificationToken = token.token;
      } else {
        if (!encryptedRenderCommitment) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
            'A prepared version has no persisted render archive commitment.',
          );
        }
        setDiagnosticStage('render_resource_archive', 'render_recovery_metadata');
        const metadata = parseEncryptedArchiveMetadata(encryptedRenderCommitment, {
          archiveKind: 'render_resources',
          preparationId: preparation.preparationId,
          issuanceId: null,
          schoolId: input.targetSchoolId,
          officialBulletinId: null,
          versionId: null,
        });
        renderArchiveMetadata = metadata;
        const recovered = await dependencies.encryptedArchive.recoverAndVerify(
          metadata,
          (substage) => setDiagnosticStage(
            'render_resource_archive',
            substage === 'archive_object_readback'
              ? 'render_recovery_read'
              : 'render_recovery_decrypt_verify',
          ),
        );
        setDiagnosticStage('render_resource_archive', 'render_recovery_attestation');
        assertEncryptedArchiveRecoveryMatches(metadata, recovered);
        const renderProofDisposition = assertRecoveryCommitmentProof(
          metadata,
          preparationRecovery.renderArchiveProof,
        );
        if (renderProofDisposition === null) {
          const recoveredEnvelope = {
            ...metadata,
            ciphertext: recovered.ciphertext,
          };
          const attestation = await dependencies.encryptedArchive.archiveAndVerify(
            recoveredEnvelope,
            (substage) => setDiagnosticStage(
              'render_resource_archive',
              substage === 'archive_object_write'
                ? 'render_archive_object_write'
                : substage === 'archive_object_readback'
                  ? 'render_archive_object_readback'
                  : 'render_archive_decrypt_verify',
            ),
          );
          assertEncryptedArchiveAttestationMatches(recoveredEnvelope, attestation);
          setDiagnosticStage('render_resource_archive', 'render_recovery_proof_assertion');
          const proofAssertion = buildAssertionV2(
            getAssertionKeyring(),
            assertionIdentity,
            'render_archive_proof',
            {
              preparationId: preparation.preparationId,
              ...renderPreparationAssertionFields,
              renderStorageKey: metadata.storageKey,
              renderPlainSha256: metadata.plaintextSha256,
              renderPlainSizeBytes: metadata.plaintextSizeBytes,
              renderCipherSha256: attestation.ciphertextSha256,
              renderCipherSizeBytes: attestation.ciphertextSizeBytes,
              renderEncryptionKeyId: metadata.encryptionKeyId,
              renderNonce: metadata.nonce,
              renderAuthTag: metadata.authTag,
              aadVersion: 1,
              writeDisposition: attestation.writeDisposition,
            },
          );
          setDiagnosticStage('render_resource_archive', 'render_recovery_proof');
          await dependencies.publicationRegistry.proveRenderArchive({
            preparationId: preparation.preparationId,
            ciphertextSha256: attestation.ciphertextSha256,
            ciphertextSizeBytes: attestation.ciphertextSizeBytes,
            writeDisposition: attestation.writeDisposition,
            assertion: proofAssertion,
          });
        }
        setDiagnosticStage('render_resource_archive', 'render_bundle_deserialize');
        renderResources = deserializeRenderResourceBundle(recovered.plaintext);
        setDiagnosticStage('version_read');
        const readVersionAssertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'read_version',
          {
            versionId: preparation.versionId,
            targetSchoolId: input.targetSchoolId,
          },
        );
        const context = await dependencies.issuanceRegistry.loadVersionContext(
          preparation.versionId,
          readVersionAssertion,
        );
        if (!context || context.identity.schoolId !== input.targetSchoolId) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
            'The prepared version cannot be read through the authorized 0163 reader.',
          );
        }
        snapshot = validateOfficialBulletinSnapshotV1(context.version.snapshot);
        if (
          !verifyOfficialBulletinSnapshotIntegrity(
            snapshot,
            context.version.snapshotSha256,
            context.version.canonicalizationVersion,
          )
          || snapshot.schoolId !== input.targetSchoolId
          || snapshot.pdf.id !== input.sourceBulletinId
          || snapshot.pdf.studentId !== sourceData.studentId
          || snapshot.pdf.classId !== sourceData.classId
          || snapshot.pdf.schoolYearId !== sourceData.schoolYearId
          || snapshot.pdf.termId !== sourceData.termId
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_INTEGRITY_FAILURE',
            'The recovered snapshot is invalid or outside the requested source identity.',
          );
        }
        setDiagnosticStage('render_resource_archive', 'render_descriptor_validation');
        renderAssets = renderAssetsForSnapshot(snapshot, renderResources);
        verificationToken = verifyVersionAndRecoverQrToken(
          context.identity,
          context.version,
          signingKeyring,
          qrTokenCipher,
        );
      }

      setDiagnosticStage('version_read');
      const readVersionAssertion = buildAssertionV2(
        getAssertionKeyring(),
        assertionIdentity,
        'read_version',
        {
          versionId: preparation.versionId,
          targetSchoolId: input.targetSchoolId,
        },
      );
      const versionContext = await dependencies.issuanceRegistry.loadVersionContext(
        preparation.versionId,
        readVersionAssertion,
      );
      if (
        !versionContext
        || versionContext.identity.schoolId !== input.targetSchoolId
        || versionContext.identity.id !== preparation.officialBulletinId
        || versionContext.identity.officialNumber !== preparation.officialNumber
        || versionContext.identity.studentId !== sourceData.studentId
        || versionContext.identity.academicYearId !== sourceData.schoolYearId
        || versionContext.identity.termId !== sourceData.termId
        || versionContext.version.id !== preparation.versionId
        || versionContext.version.versionNumber !== preparation.versionNumber
        || !(
          versionContext.state === 'prepared'
          || versionContext.state === 'published'
          || (versionContext.state === 'issued' && preparation.state === 'completed')
        )
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
          'The reserved version is not eligible for its first official issuance.',
        );
      }
      verificationToken = verifyVersionAndRecoverQrToken(
        versionContext.identity,
        versionContext.version,
        signingKeyring,
        qrTokenCipher,
      );
      const reserveIssuanceAssertion = getAssertionKeyring().create({
        ...assertionIdentity,
        operation: 'reserve',
        versionId: preparation.versionId,
        issuanceId: null,
        idempotencyKey: input.idempotencyKey,
        targetSchoolId: input.targetSchoolId,
      }).encoded;
      if (input.resume?.issuanceId !== undefined) {
        setDiagnosticStage('issuance_recovery');
        const resumeIssuanceAssertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'read_issuance_recovery',
          {
            versionId: preparation.versionId,
            issuanceId: input.resume.issuanceId,
            officialBulletinId: preparation.officialBulletinId,
            targetSchoolId: input.targetSchoolId,
            idempotencyKey: input.idempotencyKey,
          },
        );
        const existingIssuance = parseRecoveryObject(
          await dependencies.publicationRegistry.readIssuanceRecovery({
            versionId: preparation.versionId,
            issuanceId: input.resume.issuanceId,
            assertion: resumeIssuanceAssertion,
          }),
          'issuance recovery',
        );
        const existingIssuanceMetadata = parseRecoveryObject(
          existingIssuance.issuance,
          'issuance metadata',
        );
        if (
          parseRegistryInteger(existingIssuanceMetadata.issuanceId, 'issuance ID')
            !== input.resume.issuanceId
          || existingIssuanceMetadata.idempotencyKey !== input.idempotencyKey
          || parseRegistryInteger(existingIssuanceMetadata.versionId, 'issuance version ID')
            !== preparation.versionId
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
            'The existing issuance no longer matches this idempotent request.',
          );
        }
      }
      setDiagnosticStage('issuance_reservation');
      let issuance = await dependencies.issuanceRegistry.reserveIssuance(
        preparation.versionId,
        input.idempotencyKey,
        reserveIssuanceAssertion,
      );
      assertIssuanceMatchesRequest(
        issuance,
        preparation.versionId,
        'first',
        input.idempotencyKey,
      );
      if (
        input.resume?.issuanceId !== undefined
        && issuance.id !== input.resume.issuanceId
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The reserved issuance does not match the requested technical resume.',
        );
      }
      if (issuance.state === 'blocked') {
        if (!dependencies.issuanceRegistry.resumeIssuance) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
            'The issuance is blocked and the authorized 0162 resume function is unavailable.',
          );
        }
        const resumeAssertion = getAssertionKeyring().create({
          ...assertionIdentity,
          operation: 'resume',
          versionId: preparation.versionId,
          issuanceId: issuance.id,
          idempotencyKey: input.idempotencyKey,
          targetSchoolId: input.targetSchoolId,
        }).encoded;
        issuance = await dependencies.issuanceRegistry.resumeIssuance({
          issuanceId: issuance.id,
          versionId: preparation.versionId,
          idempotencyKey: input.idempotencyKey,
          assertion: resumeAssertion,
        });
      }
      if (issuance.state === 'failed') {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_NOT_PENDING',
          'A failed issuance is immutable; this idempotent operation cannot create a second issuance.',
        );
      }

      const readIssuanceAssertion = buildAssertionV2(
        getAssertionKeyring(),
        assertionIdentity,
        'read_issuance_recovery',
        {
          versionId: preparation.versionId,
          issuanceId: issuance.id,
          officialBulletinId: preparation.officialBulletinId,
          targetSchoolId: input.targetSchoolId,
          idempotencyKey: input.idempotencyKey,
        },
      );
      setDiagnosticStage('issuance_recovery');
      const issuanceRecovery = parseRecoveryObject(
        await dependencies.publicationRegistry.readIssuanceRecovery({
          versionId: preparation.versionId,
          issuanceId: issuance.id,
          assertion: readIssuanceAssertion,
        }),
        'issuance recovery',
      );
      const recoveredIssuance = parseRecoveryObject(issuanceRecovery.issuance, 'issuance metadata');
      if (
        parseRegistryInteger(recoveredIssuance.issuanceId, 'recovered issuance ID') !== issuance.id
        || parseRegistryInteger(recoveredIssuance.versionId, 'recovered version ID')
          !== preparation.versionId
        || recoveredIssuance.idempotencyKey !== input.idempotencyKey
        || recoveredIssuance.state !== issuance.state
        || recoveredIssuance.copyKind !== 'first'
        || parseRegistryInteger(recoveredIssuance.copyNumber, 'recovered copy number') !== 1
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The 0164 issuance recovery result does not match the reserved first copy.',
        );
      }

      const pdfCommitmentValue = issuanceRecovery.pdfArchiveCommitment;
      let pdfBytes: Buffer;
      let pdfAttestation: import('./officialBulletinArchiveService.ts').OfficialBulletinEncryptedArchiveAttestation;
      let pdfMetadata: OfficialBulletinEncryptedArchiveMetadata;
      let pdfProofBasis: 'provided_pdf_bytes' | 'expected_sha256' | null = null;
      let pdfProofWriteDisposition: 'created' | 'already_present' | null = null;
      let pdfProofVerifiedAt: string | null = null;
      let resumed = false;
      if (pdfCommitmentValue != null) {
        pdfMetadata = parseEncryptedArchiveMetadata(pdfCommitmentValue, {
          archiveKind: 'pdf',
          preparationId: null,
          issuanceId: issuance.id,
          schoolId: input.targetSchoolId,
          officialBulletinId: preparation.officialBulletinId,
          versionId: preparation.versionId,
        });
        const recovered = await dependencies.encryptedArchive.recoverAndVerify(pdfMetadata);
        assertEncryptedArchiveRecoveryMatches(pdfMetadata, recovered);
        const proofDisposition = assertRecoveryCommitmentProof(
          pdfMetadata,
          issuanceRecovery.pdfArchiveProof,
        );
        const persistedPlainProof = recoverPlainArchiveProof(recoveredIssuance, pdfMetadata);
        if (proofDisposition === null) {
          const verified = await dependencies.encryptedArchive.archiveAndVerify({
            ...pdfMetadata,
            ciphertext: recovered.ciphertext,
          });
          assertEncryptedArchiveAttestationMatches(pdfMetadata, verified);
          pdfAttestation = verified;
          const existingPlainCommitSha = recoveredIssuance.archiveCommitSha256;
          const existingPlainCommitKey = recoveredIssuance.archiveCommitStorageKey;
          const existingPlainCommitSize = parseRegistryInteger(
            recoveredIssuance.archiveCommitSizeBytes,
            'recovered plaintext archive commitment size',
          );
          if (
            existingPlainCommitSha !== pdfMetadata.plaintextSha256
            || existingPlainCommitKey !== pdfMetadata.storageKey
            || existingPlainCommitSize !== pdfMetadata.plaintextSizeBytes
          ) {
            throw new OfficialBulletinIssuanceServiceError(
              'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
              'The encrypted archive is not linked to the persisted plaintext commitment; finalization is blocked.',
            );
          }
          if (persistedPlainProof) {
            pdfProofBasis = persistedPlainProof.verificationBasis;
            pdfProofWriteDisposition = persistedPlainProof.writeDisposition;
            pdfProofVerifiedAt = persistedPlainProof.verifiedAt;
          } else {
            const proof = createPlainArchiveProof({
              storageKey: pdfMetadata.storageKey,
              plaintext: recovered.plaintext,
              verifiedAt: verified.verifiedAt,
              writeDisposition: verified.writeDisposition,
              verificationBasis: 'expected_sha256',
            });
            const plainProofAssertion = getAssertionKeyring().create({
              ...assertionIdentity,
              operation: 'record_archive_proof',
              versionId: preparation.versionId,
              issuanceId: issuance.id,
              idempotencyKey: input.idempotencyKey,
              targetSchoolId: input.targetSchoolId,
              copyNumber: 1,
              copyKind: 'first',
              archiveCommitSha256: pdfMetadata.plaintextSha256,
              archiveCommitStorageKey: pdfMetadata.storageKey,
              archiveCommitSizeBytes: pdfMetadata.plaintextSizeBytes,
              archiveProofSha256: proof.sha256,
              archiveProofStorageKey: proof.storageKey,
              archiveProofSizeBytes: proof.sizeBytes,
              archiveProofVerifiedAt: proof.verifiedAt,
              archiveProofVerificationBasis: proof.verificationBasis,
              archiveProofWriteDisposition: proof.writeDisposition,
            }).encoded;
            await dependencies.issuanceRegistry.recordArchiveProof({
              issuanceId: issuance.id,
              versionId: preparation.versionId,
              idempotencyKey: input.idempotencyKey,
              proof,
              assertion: plainProofAssertion,
            });
            pdfProofBasis = proof.verificationBasis;
            pdfProofWriteDisposition = proof.writeDisposition;
            pdfProofVerifiedAt = proof.verifiedAt;
          }
          const encryptedProofAssertion = buildAssertionV2(
            getAssertionKeyring(),
            assertionIdentity,
            'prove_archive_envelope',
            {
              issuanceId: issuance.id,
              versionId: preparation.versionId,
              idempotencyKey: input.idempotencyKey,
              targetSchoolId: input.targetSchoolId,
              pdfSha256: pdfMetadata.plaintextSha256,
              pdfSizeBytes: pdfMetadata.plaintextSizeBytes,
              storageKey: pdfMetadata.storageKey,
              cipherSha256: pdfMetadata.ciphertextSha256,
              cipherSizeBytes: pdfMetadata.ciphertextSizeBytes,
              encryptionKeyId: pdfMetadata.encryptionKeyId,
              nonce: pdfMetadata.nonce,
              authTag: pdfMetadata.authTag,
              aadVersion: 1,
              writeDisposition: verified.writeDisposition,
            },
          );
          await dependencies.publicationRegistry.proveArchiveEnvelope({
            issuanceId: issuance.id,
            versionId: preparation.versionId,
            idempotencyKey: input.idempotencyKey,
            ciphertextSha256: pdfMetadata.ciphertextSha256,
            ciphertextSizeBytes: pdfMetadata.ciphertextSizeBytes,
            writeDisposition: verified.writeDisposition,
            assertion: encryptedProofAssertion,
          });
        } else {
          const verified = await dependencies.encryptedArchive.archiveAndVerify({
            ...pdfMetadata,
            ciphertext: recovered.ciphertext,
          });
          assertEncryptedArchiveAttestationMatches(pdfMetadata, verified);
          pdfAttestation = verified;
          if (!persistedPlainProof) {
            throw new OfficialBulletinIssuanceServiceError(
              'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
              'The encrypted archive proof exists without its required SQL plaintext proof.',
            );
          }
          pdfProofBasis = persistedPlainProof.verificationBasis;
          pdfProofWriteDisposition = persistedPlainProof.writeDisposition;
          pdfProofVerifiedAt = persistedPlainProof.verifiedAt;
        }
        pdfBytes = recovered.plaintext;
        resumed = true;
      } else {
        if (issuance.state === 'completed' || issuance.archiveCommit) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
            'A plaintext commitment exists without its encrypted archive envelope; the reserved nonce cannot be reused.',
          );
        }
        setDiagnosticStage('pdf_render');
        const renderer = createOfficialBulletinPdfRenderCallback({
          snapshot,
          renderAssets,
        });
        pdfBytes = Buffer.from(await renderer({
          officialBulletinId: preparation.officialBulletinId,
          officialNumber: preparation.officialNumber,
          versionId: preparation.versionId,
          versionNumber: preparation.versionNumber,
          copyKind: 'first',
          copyNumber: 1,
          copyLabel: null,
          verificationToken,
        }));
        setDiagnosticStage('pdf_archive');
        const reservation = dependencies.encryptedArchive.createReservation({
          archiveKind: 'pdf',
          issuanceId: issuance.id,
          schoolId: input.targetSchoolId,
          officialBulletinId: preparation.officialBulletinId,
          versionId: preparation.versionId,
        });
        const nonceAssertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'reserve_archive_nonce',
          {
            archiveKind: 'pdf',
            preparationId: null,
            issuanceId: issuance.id,
            encryptionKeyId: reservation.encryptionKeyId,
            nonce: reservation.nonce,
            storageKey: reservation.storageKey,
            aadVersion: 1,
            versionId: preparation.versionId,
            idempotencyKey: input.idempotencyKey,
            targetSchoolId: input.targetSchoolId,
          },
        );
        await dependencies.publicationRegistry.reserveEncryptionNonce({
          archiveKind: 'pdf',
          preparationId: null,
          issuanceId: issuance.id,
          encryptionKeyId: reservation.encryptionKeyId,
          nonce: reservation.nonce,
          storageKey: reservation.storageKey,
          assertion: nonceAssertion,
        });
        const envelope = dependencies.encryptedArchive.encrypt({
          reservation,
          plaintext: pdfBytes,
        });
        const plainCommitment = {
          sha256: envelope.plaintextSha256,
          storageKey: envelope.storageKey,
          sizeBytes: envelope.plaintextSizeBytes,
          committedAt: new Date().toISOString(),
        };
        const plainCommitAssertion = getAssertionKeyring().create({
          ...assertionIdentity,
          operation: 'commit_archive',
          versionId: preparation.versionId,
          issuanceId: issuance.id,
          idempotencyKey: input.idempotencyKey,
          targetSchoolId: input.targetSchoolId,
          copyNumber: 1,
          copyKind: 'first',
          archiveCommitSha256: plainCommitment.sha256,
          archiveCommitStorageKey: plainCommitment.storageKey,
          archiveCommitSizeBytes: plainCommitment.sizeBytes,
        }).encoded;
        await dependencies.issuanceRegistry.commitArchiveCommit({
          issuanceId: issuance.id,
          versionId: preparation.versionId,
          idempotencyKey: input.idempotencyKey,
          commitment: plainCommitment,
          assertion: plainCommitAssertion,
        });
        const encryptedCommitAssertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'commit_archive_envelope',
          {
            issuanceId: issuance.id,
            versionId: preparation.versionId,
            idempotencyKey: input.idempotencyKey,
            targetSchoolId: input.targetSchoolId,
            pdfSha256: envelope.plaintextSha256,
            pdfSizeBytes: envelope.plaintextSizeBytes,
            storageKey: envelope.storageKey,
            cipherSha256: envelope.ciphertextSha256,
            cipherSizeBytes: envelope.ciphertextSizeBytes,
            encryptionKeyId: envelope.encryptionKeyId,
            nonce: envelope.nonce,
            authTag: envelope.authTag,
            aadVersion: 1,
          },
        );
        await dependencies.publicationRegistry.commitArchiveEnvelope({
          issuanceId: issuance.id,
          versionId: preparation.versionId,
          idempotencyKey: input.idempotencyKey,
          pdfSha256: envelope.plaintextSha256,
          pdfSizeBytes: envelope.plaintextSizeBytes,
          storageKey: envelope.storageKey,
          ciphertextSha256: envelope.ciphertextSha256,
          ciphertextSizeBytes: envelope.ciphertextSizeBytes,
          encryptionKeyId: envelope.encryptionKeyId,
          nonce: envelope.nonce,
          authTag: envelope.authTag,
          assertion: encryptedCommitAssertion,
        });
        pdfAttestation = await dependencies.encryptedArchive.archiveAndVerify(envelope);
        assertEncryptedArchiveAttestationMatches(envelope, pdfAttestation);
        const proof = createPlainArchiveProof({
          storageKey: envelope.storageKey,
          plaintext: pdfBytes,
          verifiedAt: pdfAttestation.verifiedAt,
          writeDisposition: pdfAttestation.writeDisposition,
          verificationBasis: 'provided_pdf_bytes',
        });
        const plainProofAssertion = getAssertionKeyring().create({
          ...assertionIdentity,
          operation: 'record_archive_proof',
          versionId: preparation.versionId,
          issuanceId: issuance.id,
          idempotencyKey: input.idempotencyKey,
          targetSchoolId: input.targetSchoolId,
          copyNumber: 1,
          copyKind: 'first',
          archiveCommitSha256: plainCommitment.sha256,
          archiveCommitStorageKey: plainCommitment.storageKey,
          archiveCommitSizeBytes: plainCommitment.sizeBytes,
          archiveProofSha256: proof.sha256,
          archiveProofStorageKey: proof.storageKey,
          archiveProofSizeBytes: proof.sizeBytes,
          archiveProofVerifiedAt: proof.verifiedAt,
          archiveProofVerificationBasis: proof.verificationBasis,
          archiveProofWriteDisposition: proof.writeDisposition,
        }).encoded;
        await dependencies.issuanceRegistry.recordArchiveProof({
          issuanceId: issuance.id,
          versionId: preparation.versionId,
          idempotencyKey: input.idempotencyKey,
          proof,
          assertion: plainProofAssertion,
        });
        pdfProofBasis = proof.verificationBasis;
        pdfProofWriteDisposition = proof.writeDisposition;
        pdfProofVerifiedAt = proof.verifiedAt;
        const encryptedProofAssertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'prove_archive_envelope',
          {
            issuanceId: issuance.id,
            versionId: preparation.versionId,
            idempotencyKey: input.idempotencyKey,
            targetSchoolId: input.targetSchoolId,
            pdfSha256: envelope.plaintextSha256,
            pdfSizeBytes: envelope.plaintextSizeBytes,
            storageKey: envelope.storageKey,
            cipherSha256: envelope.ciphertextSha256,
            cipherSizeBytes: envelope.ciphertextSizeBytes,
            encryptionKeyId: envelope.encryptionKeyId,
            nonce: envelope.nonce,
            authTag: envelope.authTag,
            aadVersion: 1,
            writeDisposition: pdfAttestation.writeDisposition,
          },
        );
        await dependencies.publicationRegistry.proveArchiveEnvelope({
          issuanceId: issuance.id,
          versionId: preparation.versionId,
          idempotencyKey: input.idempotencyKey,
          ciphertextSha256: envelope.ciphertextSha256,
          ciphertextSizeBytes: envelope.ciphertextSizeBytes,
          writeDisposition: pdfAttestation.writeDisposition,
          assertion: encryptedProofAssertion,
        });
      }

      const pdfSha256 = createHashSha256(pdfBytes);
      if (
        pdfSha256 !== pdfAttestation.plaintextSha256
        || pdfBytes.byteLength !== pdfAttestation.plaintextSizeBytes
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ARCHIVE_ATTESTATION_INVALID',
          'The PDF bytes differ from the AES-GCM verified archive plaintext.',
        );
      }
      if (pdfProofBasis === null || pdfProofWriteDisposition === null || pdfProofVerifiedAt === null) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
          'The verified PDF archive has no persisted SQL plaintext proof metadata.',
        );
      }
      const completeAssertion = getAssertionKeyring().create({
        ...assertionIdentity,
        operation: 'complete',
        versionId: preparation.versionId,
        issuanceId: issuance.id,
        idempotencyKey: input.idempotencyKey,
        targetSchoolId: input.targetSchoolId,
        copyNumber: 1,
        copyKind: 'first',
        archiveCommitSha256: pdfSha256,
        archiveCommitStorageKey: pdfAttestation.storageKey,
        archiveCommitSizeBytes: pdfBytes.byteLength,
        archiveProofSha256: pdfSha256,
        archiveProofStorageKey: pdfAttestation.storageKey,
        archiveProofSizeBytes: pdfBytes.byteLength,
        archiveProofVerifiedAt: pdfProofVerifiedAt,
        archiveProofVerificationBasis: pdfProofBasis,
        archiveProofWriteDisposition: pdfProofWriteDisposition,
        pdfSha256,
        pdfStorageKey: pdfAttestation.storageKey,
      }).encoded;
      setDiagnosticStage('finalization');
      assertOfficialBulletinIssuanceTransition('pending', 'completed');
      await dependencies.issuanceRegistry.completeIssuance({
        issuanceId: issuance.id,
        versionId: preparation.versionId,
        idempotencyKey: input.idempotencyKey,
        pdfSha256,
        pdfStorageKey: pdfAttestation.storageKey,
        archiveAttestation: createPlainArchiveProof({
          storageKey: pdfAttestation.storageKey,
          plaintext: pdfBytes,
          verifiedAt: pdfProofVerifiedAt,
          writeDisposition: pdfProofWriteDisposition,
          verificationBasis: pdfProofBasis,
        }),
        assertion: completeAssertion,
      });

      return {
        preparationId: preparation.preparationId,
        officialBulletinId: preparation.officialBulletinId,
        issuance: {
          ...issuance,
          state: 'completed',
          pdfSha256,
          pdfStorageKey: pdfAttestation.storageKey,
          completedAt: new Date().toISOString(),
          archiveCommit: {
            sha256: pdfSha256,
            storageKey: pdfAttestation.storageKey,
            sizeBytes: pdfBytes.byteLength,
            committedAt: new Date().toISOString(),
          },
          archiveProof: {
            sha256: pdfSha256,
            storageKey: pdfAttestation.storageKey,
            sizeBytes: pdfBytes.byteLength,
            verifiedAt: pdfProofVerifiedAt,
            verificationBasis: pdfProofBasis,
            writeDisposition: pdfProofWriteDisposition,
            attestationNumber: 1,
          },
        },
        pdfBytes,
        resumed,
      };
    },
    async issueDuplicate(
      input: OfficialBulletinSecureDuplicateInput,
    ): Promise<OfficialBulletinSecureIssuanceResult> {
      assertAuthorizedOfficialBulletinAction({
        request: input.request,
        targetSchoolId: input.targetSchoolId,
        action: 'issue',
      });
      assertSecureIssuancePathEnabled();
      assertIdempotencyKey(input.idempotencyKey);
      if (
        !isPositiveSafeInteger(input.versionId)
        || !isPositiveSafeInteger(input.targetSchoolId)
        || !dependencies.publicationRegistry.readHistory
        || !dependencies.publicationRegistry.readPreparationRecovery
        || !dependencies.publicationRegistry.readIssuanceRecovery
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The official version and authorized archive recovery readers are required for a duplicate.',
        );
      }

      const assertionIdentity = resolveVerifiedAssertionIdentity({
        context: input.request.user?.accessContext,
        claims: input.request.user?.accessClaims,
      });
      const readVersionAssertion = buildAssertionV2(
        getAssertionKeyring(),
        assertionIdentity,
        'read_version',
        { versionId: input.versionId, targetSchoolId: input.targetSchoolId },
      );
      const context = await dependencies.issuanceRegistry.loadVersionContext(
        input.versionId,
        readVersionAssertion,
      );
      if (!context) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_NOT_FOUND',
          'The requested official bulletin version was not found.',
        );
      }
      if (
        context.state !== 'issued'
        || context.identity.schoolId !== input.targetSchoolId
        || context.version.id !== input.versionId
        || context.version.officialBulletinId !== context.identity.id
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH',
          'Only the currently issued version in the authorized school can receive a duplicate.',
        );
      }

      const snapshot = validateOfficialBulletinSnapshotV1(context.version.snapshot);
      if (
        !verifyOfficialBulletinSnapshotIntegrity(
          snapshot,
          context.version.snapshotSha256,
          context.version.canonicalizationVersion,
        )
        || snapshot.schoolId !== context.identity.schoolId
        || snapshot.pdf.studentId !== context.identity.studentId
        || snapshot.pdf.schoolYearId !== context.identity.academicYearId
        || snapshot.pdf.termId !== context.identity.termId
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_INTEGRITY_FAILURE',
          'The immutable official snapshot does not match its official school, student, year and term identity.',
        );
      }

      const historyAssertion = buildAssertionV2(
        getAssertionKeyring(),
        assertionIdentity,
        'read_history',
        {
          targetSchoolId: input.targetSchoolId,
          studentId: context.identity.studentId,
          academicYearId: context.identity.academicYearId,
          termId: context.identity.termId,
        },
      );
      const historyValue = await dependencies.publicationRegistry.readHistory({
        schoolId: input.targetSchoolId,
        studentId: context.identity.studentId,
        academicYearId: context.identity.academicYearId,
        termId: context.identity.termId,
        assertion: historyAssertion,
      });
      if (historyValue == null) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_HISTORY_UNAVAILABLE',
          'PostgreSQL did not confirm the official identity and render archive history.',
        );
      }
      const history = parseRecoveryObject(historyValue, 'official bulletin history');
      const historyIdentity = parseRecoveryObject(history.identity, 'official bulletin history identity');
      if (
        parseRegistryInteger(historyIdentity.school_id, 'history school ID') !== input.targetSchoolId
        || parseRegistryInteger(historyIdentity.student_id, 'history student ID') !== context.identity.studentId
        || parseRegistryInteger(historyIdentity.academic_year_id, 'history academic year ID')
          !== context.identity.academicYearId
        || parseRegistryInteger(historyIdentity.term_id, 'history term ID') !== context.identity.termId
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_SCOPE_MISMATCH',
          'The official history does not match the authorized version identity.',
        );
      }
      if (!Array.isArray(history.preparations)) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The official history did not include preparation archive references.',
        );
      }
      const versionPreparations = history.preparations
        .map((preparation) => parseRecoveryObject(preparation, 'history preparation'))
        .filter((preparation) => (
          parseRegistryInteger(preparation.versionId, 'history preparation version ID')
          === input.versionId
        ));
      if (versionPreparations.length !== 1) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The official version does not have exactly one recoverable render-resource preparation.',
        );
      }
      const historyPreparation = versionPreparations[0];
      const preparationId = parseRegistryString(
        historyPreparation.preparationId,
        'history preparation ID',
      );
      const preparationKey = parseRegistryString(
        historyPreparation.preparationKey,
        'history preparation key',
      );
      const requestSha256 = parseRegistryString(
        historyPreparation.requestSha256,
        'history preparation request digest',
      );
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(preparationId)
        || !SHA256_PATTERN.test(requestSha256)
        || parseRegistryInteger(historyPreparation.officialBulletinId, 'history preparation bulletin ID')
          !== context.identity.id
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The official preparation reference does not match the issued version.',
        );
      }
      const preparationAssertion = buildAssertionV2(
        getAssertionKeyring(),
        assertionIdentity,
        'read_preparation_recovery',
        {
          preparationId,
          preparationKey,
          requestSha256,
          targetSchoolId: input.targetSchoolId,
          studentId: context.identity.studentId,
          academicYearId: context.identity.academicYearId,
          termId: context.identity.termId,
        },
      );
      const preparationRecoveryValue = await dependencies.publicationRegistry.readPreparationRecovery({
        preparationId,
        assertion: preparationAssertion,
      });
      if (preparationRecoveryValue == null) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'PostgreSQL did not return the authorized render-resource archive.',
        );
      }
      const preparationRecovery = parseRecoveryObject(
        preparationRecoveryValue,
        'official preparation recovery',
      );
      const recoveredPreparation = parseRecoveryObject(
        preparationRecovery.preparation,
        'official preparation metadata',
      );
      if (
        recoveredPreparation.preparationId !== preparationId
        || recoveredPreparation.preparationKey !== preparationKey
        || recoveredPreparation.requestSha256 !== requestSha256
        || parseRegistryInteger(recoveredPreparation.schoolId, 'preparation school ID')
          !== input.targetSchoolId
        || parseRegistryInteger(recoveredPreparation.studentId, 'preparation student ID')
          !== context.identity.studentId
        || parseRegistryInteger(recoveredPreparation.academicYearId, 'preparation academic year ID')
          !== context.identity.academicYearId
        || parseRegistryInteger(recoveredPreparation.termId, 'preparation term ID')
          !== context.identity.termId
        || parseRegistryInteger(recoveredPreparation.officialBulletinId, 'preparation bulletin ID')
          !== context.identity.id
        || parseRegistryInteger(recoveredPreparation.versionId, 'preparation version ID')
          !== input.versionId
        || parseRegistryInteger(recoveredPreparation.versionNumber, 'preparation version number')
          !== context.version.versionNumber
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_SCOPE_MISMATCH',
          'The recovered render-resource archive does not match the issued official version.',
        );
      }
      const renderCommitment = preparationRecovery.renderArchiveCommitment;
      if (renderCommitment == null) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
          'The issued version has no committed render-resource archive.',
        );
      }
      const renderMetadata = parseEncryptedArchiveMetadata(renderCommitment, {
        archiveKind: 'render_resources',
        preparationId,
        issuanceId: null,
        schoolId: input.targetSchoolId,
        officialBulletinId: null,
        versionId: null,
      });
      if (assertRecoveryCommitmentProof(renderMetadata, preparationRecovery.renderArchiveProof) === null) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
          'The render-resource archive lacks its persisted verification proof.',
        );
      }
      const recoveredRenderArchive = await dependencies.encryptedArchive.recoverAndVerify(
        renderMetadata,
      );
      assertEncryptedArchiveRecoveryMatches(renderMetadata, recoveredRenderArchive);
      const renderResources = deserializeRenderResourceBundle(recoveredRenderArchive.plaintext);
      const renderAssets = renderAssetsForSnapshot(snapshot, renderResources);

      const signingKeyring = getSigningKeyring();
      const qrTokenCipher = getQrTokenCipher();
      const verificationToken = verifyVersionAndRecoverQrToken(
        context.identity,
        context.version,
        signingKeyring,
        qrTokenCipher,
      );

      const reserveAssertion = getAssertionKeyring().create({
        ...assertionIdentity,
        operation: 'reserve',
        versionId: input.versionId,
        issuanceId: null,
        idempotencyKey: input.idempotencyKey,
        targetSchoolId: input.targetSchoolId,
      }).encoded;
      let issuance = await dependencies.issuanceRegistry.reserveIssuance(
        input.versionId,
        input.idempotencyKey,
        reserveAssertion,
      );
      assertIssuanceMatchesRequest(
        issuance,
        input.versionId,
        'duplicate',
        input.idempotencyKey,
      );
      if (issuance.state === 'blocked') {
        if (!dependencies.issuanceRegistry.resumeIssuance) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
            'The blocked duplicate cannot be resumed through the authorized 0162 function.',
          );
        }
        const resumeAssertion = getAssertionKeyring().create({
          ...assertionIdentity,
          operation: 'resume',
          versionId: input.versionId,
          issuanceId: issuance.id,
          idempotencyKey: input.idempotencyKey,
          targetSchoolId: input.targetSchoolId,
        }).encoded;
        issuance = await dependencies.issuanceRegistry.resumeIssuance({
          issuanceId: issuance.id,
          versionId: input.versionId,
          idempotencyKey: input.idempotencyKey,
          assertion: resumeAssertion,
        });
      }
      if (issuance.state === 'failed') {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ISSUANCE_NOT_PENDING',
          'A failed duplicate is immutable; use a new key only for a new voluntary duplicate request.',
        );
      }
      const issuanceAssertion = buildAssertionV2(
        getAssertionKeyring(),
        assertionIdentity,
        'read_issuance_recovery',
        {
          versionId: input.versionId,
          issuanceId: issuance.id,
          officialBulletinId: context.identity.id,
          targetSchoolId: input.targetSchoolId,
          idempotencyKey: input.idempotencyKey,
        },
      );
      const recovery = parseRecoveryObject(
        await dependencies.publicationRegistry.readIssuanceRecovery({
          versionId: input.versionId,
          issuanceId: issuance.id,
          assertion: issuanceAssertion,
        }),
        'issuance recovery',
      );
      const recoveredIssuance = parseRecoveryObject(recovery.issuance, 'issuance metadata');
      if (
        parseRegistryInteger(recoveredIssuance.issuanceId, 'recovered issuance ID') !== issuance.id
        || parseRegistryInteger(recoveredIssuance.versionId, 'recovered version ID') !== input.versionId
        || recoveredIssuance.idempotencyKey !== input.idempotencyKey
        || recoveredIssuance.state !== issuance.state
        || recoveredIssuance.copyKind !== 'duplicate'
        || parseRegistryInteger(recoveredIssuance.copyNumber, 'recovered copy number') !== issuance.copyNumber
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The 0164 recovery result does not match this duplicate reservation.',
        );
      }

      let pdfBytes: Buffer;
      let pdfMetadata: OfficialBulletinEncryptedArchiveMetadata;
      let pdfAttestation: import('./officialBulletinArchiveService.ts').OfficialBulletinEncryptedArchiveAttestation;
      let proofBasis: 'provided_pdf_bytes' | 'expected_sha256' | null = null;
      let proofWriteDisposition: 'created' | 'already_present' | null = null;
      let proofVerifiedAt: string | null = null;
      const commitmentValue = recovery.pdfArchiveCommitment;
      if (commitmentValue != null) {
        pdfMetadata = parseEncryptedArchiveMetadata(commitmentValue, {
          archiveKind: 'pdf',
          preparationId: null,
          issuanceId: issuance.id,
          schoolId: input.targetSchoolId,
          officialBulletinId: context.identity.id,
          versionId: input.versionId,
        });
        const recoveredArchive = await dependencies.encryptedArchive.recoverAndVerify(pdfMetadata);
        assertEncryptedArchiveRecoveryMatches(pdfMetadata, recoveredArchive);
        const encryptedProofDisposition = assertRecoveryCommitmentProof(
          pdfMetadata,
          recovery.pdfArchiveProof,
        );
        const persistedPlainProof = recoverPlainArchiveProof(recoveredIssuance, pdfMetadata);
        const pdfEnvelope = { ...pdfMetadata, ciphertext: recoveredArchive.ciphertext };
        pdfAttestation = await dependencies.encryptedArchive.archiveAndVerify(pdfEnvelope);
        assertEncryptedArchiveAttestationMatches(pdfEnvelope, pdfAttestation);
        if (
          recoveredIssuance.archiveCommitSha256 !== pdfMetadata.plaintextSha256
          || recoveredIssuance.archiveCommitStorageKey !== pdfMetadata.storageKey
          || parseRegistryInteger(
            recoveredIssuance.archiveCommitSizeBytes,
            'recovered plaintext archive commitment size',
          ) !== pdfMetadata.plaintextSizeBytes
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
            'The encrypted duplicate archive is not linked to its persisted plaintext commitment.',
          );
        }
        if (issuance.state === 'completed' && (!persistedPlainProof || encryptedProofDisposition === null)) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
            'The completed duplicate lacks one or more persisted archive proofs.',
          );
        }
        if (persistedPlainProof) {
          proofBasis = persistedPlainProof.verificationBasis;
          proofWriteDisposition = persistedPlainProof.writeDisposition;
          proofVerifiedAt = persistedPlainProof.verifiedAt;
        } else {
          const proof = createPlainArchiveProof({
            storageKey: pdfMetadata.storageKey,
            plaintext: recoveredArchive.plaintext,
            verifiedAt: pdfAttestation.verifiedAt,
            writeDisposition: pdfAttestation.writeDisposition,
            verificationBasis: 'expected_sha256',
          });
          const plainProofAssertion = getAssertionKeyring().create({
            ...assertionIdentity,
            operation: 'record_archive_proof',
            versionId: input.versionId,
            issuanceId: issuance.id,
            idempotencyKey: input.idempotencyKey,
            targetSchoolId: input.targetSchoolId,
            copyNumber: issuance.copyNumber,
            copyKind: 'duplicate',
            archiveCommitSha256: pdfMetadata.plaintextSha256,
            archiveCommitStorageKey: pdfMetadata.storageKey,
            archiveCommitSizeBytes: pdfMetadata.plaintextSizeBytes,
            archiveProofSha256: proof.sha256,
            archiveProofStorageKey: proof.storageKey,
            archiveProofSizeBytes: proof.sizeBytes,
            archiveProofVerifiedAt: proof.verifiedAt,
            archiveProofVerificationBasis: proof.verificationBasis,
            archiveProofWriteDisposition: proof.writeDisposition,
          }).encoded;
          await dependencies.issuanceRegistry.recordArchiveProof({
            issuanceId: issuance.id,
            versionId: input.versionId,
            idempotencyKey: input.idempotencyKey,
            proof,
            assertion: plainProofAssertion,
          });
          proofBasis = proof.verificationBasis;
          proofWriteDisposition = proof.writeDisposition;
          proofVerifiedAt = proof.verifiedAt;
        }
        if (encryptedProofDisposition === null) {
          const encryptedProofAssertion = buildAssertionV2(
            getAssertionKeyring(),
            assertionIdentity,
            'prove_archive_envelope',
            {
              issuanceId: issuance.id,
              versionId: input.versionId,
              idempotencyKey: input.idempotencyKey,
              targetSchoolId: input.targetSchoolId,
              pdfSha256: pdfMetadata.plaintextSha256,
              pdfSizeBytes: pdfMetadata.plaintextSizeBytes,
              storageKey: pdfMetadata.storageKey,
              cipherSha256: pdfMetadata.ciphertextSha256,
              cipherSizeBytes: pdfMetadata.ciphertextSizeBytes,
              encryptionKeyId: pdfMetadata.encryptionKeyId,
              nonce: pdfMetadata.nonce,
              authTag: pdfMetadata.authTag,
              aadVersion: 1,
              writeDisposition: pdfAttestation.writeDisposition,
            },
          );
          await dependencies.publicationRegistry.proveArchiveEnvelope({
            issuanceId: issuance.id,
            versionId: input.versionId,
            idempotencyKey: input.idempotencyKey,
            ciphertextSha256: pdfMetadata.ciphertextSha256,
            ciphertextSizeBytes: pdfMetadata.ciphertextSizeBytes,
            writeDisposition: pdfAttestation.writeDisposition,
            assertion: encryptedProofAssertion,
          });
        }
        pdfBytes = recoveredArchive.plaintext;
      } else {
        if (issuance.state === 'completed' || issuance.archiveCommit) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
            'The duplicate has no recoverable AES-GCM envelope; a reserved nonce will not be reused.',
          );
        }
        const renderer = createOfficialBulletinPdfRenderCallback({ snapshot, renderAssets });
        pdfBytes = Buffer.from(await renderer({
          officialBulletinId: context.identity.id,
          officialNumber: context.identity.officialNumber,
          versionId: input.versionId,
          versionNumber: context.version.versionNumber,
          copyKind: 'duplicate',
          copyNumber: issuance.copyNumber,
          copyLabel: 'DUPLICATA',
          verificationToken,
        }));
        const reservation = dependencies.encryptedArchive.createReservation({
          archiveKind: 'pdf',
          issuanceId: issuance.id,
          schoolId: input.targetSchoolId,
          officialBulletinId: context.identity.id,
          versionId: input.versionId,
        });
        const nonceAssertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'reserve_archive_nonce',
          {
            archiveKind: 'pdf',
            preparationId: null,
            issuanceId: issuance.id,
            encryptionKeyId: reservation.encryptionKeyId,
            nonce: reservation.nonce,
            storageKey: reservation.storageKey,
            aadVersion: 1,
            versionId: input.versionId,
            idempotencyKey: input.idempotencyKey,
            targetSchoolId: input.targetSchoolId,
          },
        );
        await dependencies.publicationRegistry.reserveEncryptionNonce({
          archiveKind: 'pdf',
          preparationId: null,
          issuanceId: issuance.id,
          encryptionKeyId: reservation.encryptionKeyId,
          nonce: reservation.nonce,
          storageKey: reservation.storageKey,
          assertion: nonceAssertion,
        });
        const envelope = dependencies.encryptedArchive.encrypt({ reservation, plaintext: pdfBytes });
        const plainCommitment = {
          sha256: envelope.plaintextSha256,
          storageKey: envelope.storageKey,
          sizeBytes: envelope.plaintextSizeBytes,
          committedAt: new Date().toISOString(),
        };
        const plainCommitAssertion = getAssertionKeyring().create({
          ...assertionIdentity,
          operation: 'commit_archive',
          versionId: input.versionId,
          issuanceId: issuance.id,
          idempotencyKey: input.idempotencyKey,
          targetSchoolId: input.targetSchoolId,
          copyNumber: issuance.copyNumber,
          copyKind: 'duplicate',
          archiveCommitSha256: plainCommitment.sha256,
          archiveCommitStorageKey: plainCommitment.storageKey,
          archiveCommitSizeBytes: plainCommitment.sizeBytes,
        }).encoded;
        await dependencies.issuanceRegistry.commitArchiveCommit({
          issuanceId: issuance.id,
          versionId: input.versionId,
          idempotencyKey: input.idempotencyKey,
          commitment: plainCommitment,
          assertion: plainCommitAssertion,
        });
        const encryptedCommitAssertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'commit_archive_envelope',
          {
            issuanceId: issuance.id,
            versionId: input.versionId,
            idempotencyKey: input.idempotencyKey,
            targetSchoolId: input.targetSchoolId,
            pdfSha256: envelope.plaintextSha256,
            pdfSizeBytes: envelope.plaintextSizeBytes,
            storageKey: envelope.storageKey,
            cipherSha256: envelope.ciphertextSha256,
            cipherSizeBytes: envelope.ciphertextSizeBytes,
            encryptionKeyId: envelope.encryptionKeyId,
            nonce: envelope.nonce,
            authTag: envelope.authTag,
            aadVersion: 1,
          },
        );
        await dependencies.publicationRegistry.commitArchiveEnvelope({
          issuanceId: issuance.id,
          versionId: input.versionId,
          idempotencyKey: input.idempotencyKey,
          pdfSha256: envelope.plaintextSha256,
          pdfSizeBytes: envelope.plaintextSizeBytes,
          storageKey: envelope.storageKey,
          ciphertextSha256: envelope.ciphertextSha256,
          ciphertextSizeBytes: envelope.ciphertextSizeBytes,
          encryptionKeyId: envelope.encryptionKeyId,
          nonce: envelope.nonce,
          authTag: envelope.authTag,
          assertion: encryptedCommitAssertion,
        });
        pdfAttestation = await dependencies.encryptedArchive.archiveAndVerify(envelope);
        assertEncryptedArchiveAttestationMatches(envelope, pdfAttestation);
        const proof = createPlainArchiveProof({
          storageKey: envelope.storageKey,
          plaintext: pdfBytes,
          verifiedAt: pdfAttestation.verifiedAt,
          writeDisposition: pdfAttestation.writeDisposition,
          verificationBasis: 'provided_pdf_bytes',
        });
        const plainProofAssertion = getAssertionKeyring().create({
          ...assertionIdentity,
          operation: 'record_archive_proof',
          versionId: input.versionId,
          issuanceId: issuance.id,
          idempotencyKey: input.idempotencyKey,
          targetSchoolId: input.targetSchoolId,
          copyNumber: issuance.copyNumber,
          copyKind: 'duplicate',
          archiveCommitSha256: plainCommitment.sha256,
          archiveCommitStorageKey: plainCommitment.storageKey,
          archiveCommitSizeBytes: plainCommitment.sizeBytes,
          archiveProofSha256: proof.sha256,
          archiveProofStorageKey: proof.storageKey,
          archiveProofSizeBytes: proof.sizeBytes,
          archiveProofVerifiedAt: proof.verifiedAt,
          archiveProofVerificationBasis: proof.verificationBasis,
          archiveProofWriteDisposition: proof.writeDisposition,
        }).encoded;
        await dependencies.issuanceRegistry.recordArchiveProof({
          issuanceId: issuance.id,
          versionId: input.versionId,
          idempotencyKey: input.idempotencyKey,
          proof,
          assertion: plainProofAssertion,
        });
        proofBasis = proof.verificationBasis;
        proofWriteDisposition = proof.writeDisposition;
        proofVerifiedAt = proof.verifiedAt;
        const encryptedProofAssertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'prove_archive_envelope',
          {
            issuanceId: issuance.id,
            versionId: input.versionId,
            idempotencyKey: input.idempotencyKey,
            targetSchoolId: input.targetSchoolId,
            pdfSha256: envelope.plaintextSha256,
            pdfSizeBytes: envelope.plaintextSizeBytes,
            storageKey: envelope.storageKey,
            cipherSha256: envelope.ciphertextSha256,
            cipherSizeBytes: envelope.ciphertextSizeBytes,
            encryptionKeyId: envelope.encryptionKeyId,
            nonce: envelope.nonce,
            authTag: envelope.authTag,
            aadVersion: 1,
            writeDisposition: pdfAttestation.writeDisposition,
          },
        );
        await dependencies.publicationRegistry.proveArchiveEnvelope({
          issuanceId: issuance.id,
          versionId: input.versionId,
          idempotencyKey: input.idempotencyKey,
          ciphertextSha256: envelope.ciphertextSha256,
          ciphertextSizeBytes: envelope.ciphertextSizeBytes,
          writeDisposition: pdfAttestation.writeDisposition,
          assertion: encryptedProofAssertion,
        });
        pdfMetadata = envelope;
      }

      if (
        createHashSha256(pdfBytes) !== pdfMetadata.plaintextSha256
        || pdfBytes.byteLength !== pdfMetadata.plaintextSizeBytes
        || createHashSha256(pdfBytes) !== pdfAttestation.plaintextSha256
        || proofBasis === null
        || proofWriteDisposition === null
        || proofVerifiedAt === null
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_ARCHIVE_ATTESTATION_INVALID',
          'The duplicate PDF bytes do not match the verified encrypted archive and persisted proof.',
        );
      }
      const resumed = issuance.state === 'completed'
        || issuance.archiveCommit != null
        || commitmentValue != null;
      if (issuance.state === 'completed') {
        return {
          preparationId: null,
          officialBulletinId: context.identity.id,
          issuance,
          pdfBytes,
          resumed: true,
        };
      }
      const completeAssertion = getAssertionKeyring().create({
        ...assertionIdentity,
        operation: 'complete',
        versionId: input.versionId,
        issuanceId: issuance.id,
        idempotencyKey: input.idempotencyKey,
        targetSchoolId: input.targetSchoolId,
        copyNumber: issuance.copyNumber,
        copyKind: 'duplicate',
        archiveCommitSha256: pdfMetadata.plaintextSha256,
        archiveCommitStorageKey: pdfMetadata.storageKey,
        archiveCommitSizeBytes: pdfMetadata.plaintextSizeBytes,
        archiveProofSha256: pdfMetadata.plaintextSha256,
        archiveProofStorageKey: pdfMetadata.storageKey,
        archiveProofSizeBytes: pdfMetadata.plaintextSizeBytes,
        archiveProofVerifiedAt: proofVerifiedAt,
        archiveProofVerificationBasis: proofBasis,
        archiveProofWriteDisposition: proofWriteDisposition,
        pdfSha256: pdfMetadata.plaintextSha256,
        pdfStorageKey: pdfMetadata.storageKey,
      }).encoded;
      assertOfficialBulletinIssuanceTransition('pending', 'completed');
      await dependencies.issuanceRegistry.completeIssuance({
        issuanceId: issuance.id,
        versionId: input.versionId,
        idempotencyKey: input.idempotencyKey,
        pdfSha256: pdfMetadata.plaintextSha256,
        pdfStorageKey: pdfMetadata.storageKey,
        archiveAttestation: createPlainArchiveProof({
          storageKey: pdfMetadata.storageKey,
          plaintext: pdfBytes,
          verifiedAt: proofVerifiedAt,
          writeDisposition: proofWriteDisposition,
          verificationBasis: proofBasis,
        }),
        assertion: completeAssertion,
      });
      return {
        preparationId: null,
        officialBulletinId: context.identity.id,
        issuance: {
          ...issuance,
          state: 'completed',
          pdfSha256: pdfMetadata.plaintextSha256,
          pdfStorageKey: pdfMetadata.storageKey,
          completedAt: new Date().toISOString(),
          archiveCommit: {
            sha256: pdfMetadata.plaintextSha256,
            storageKey: pdfMetadata.storageKey,
            sizeBytes: pdfMetadata.plaintextSizeBytes,
            committedAt: new Date().toISOString(),
          },
          archiveProof: {
            sha256: pdfMetadata.plaintextSha256,
            storageKey: pdfMetadata.storageKey,
            sizeBytes: pdfMetadata.plaintextSizeBytes,
            verifiedAt: proofVerifiedAt,
            verificationBasis: proofBasis,
            writeDisposition: proofWriteDisposition,
            attestationNumber: 1,
          },
        },
        pdfBytes,
        resumed,
      };
    },
    async issueAutomatically(
      input: OfficialBulletinSecureAutomaticIssuanceInput,
      onDiagnosticStage?: (
        stage: OfficialBulletinIssuanceDiagnosticStage,
        substage?: string,
      ) => void,
    ): Promise<OfficialBulletinSecureAutomaticIssuanceResult> {
      const setDiagnosticStage = (
        stage: OfficialBulletinIssuanceDiagnosticStage,
        substage?: string,
      ): void => {
        onDiagnosticStage?.(stage, substage);
      };
      setDiagnosticStage('authorization');
      assertAuthorizedOfficialBulletinAction({
        request: input.request,
        targetSchoolId: input.targetSchoolId,
        action: 'issue',
      });
      if (environment.OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED !== 'true') {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_DISABLED',
          'Automatic official bulletin issuance is disabled by the server configuration.',
        );
      }
      assertSecureIssuancePathEnabled();
      assertIdempotencyKey(input.idempotencyKey);
      if (
        !isPositiveSafeInteger(input.targetSchoolId)
        || !isPositiveSafeInteger(input.studentId)
        || !isPositiveSafeInteger(input.academicYearId)
        || !isPositiveSafeInteger(input.termId)
        || !dependencies.publicationRegistry.readHistory
        || !dependencies.publicationRegistry.readPreparationRecovery
        || !dependencies.publicationRegistry.reserveAutomaticOperation
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
          'The automatic issuance identity and all required PostgreSQL readers must be available.',
        );
      }

      setDiagnosticStage('assertion_identity');
      const assertionIdentity = resolveVerifiedAssertionIdentity({
        context: input.request.user?.accessContext,
        claims: input.request.user?.accessClaims,
      });
      const identity = {
        schoolId: input.targetSchoolId,
        studentId: input.studentId,
        academicYearId: input.academicYearId,
        termId: input.termId,
      };
      setDiagnosticStage('history_assertion');
      const historyAssertion = buildAssertionV2(
        getAssertionKeyring(),
        assertionIdentity,
        'read_history',
        {
          targetSchoolId: identity.schoolId,
          studentId: identity.studentId,
          academicYearId: identity.academicYearId,
          termId: identity.termId,
        },
      );
      setDiagnosticStage('history_read');
      const historyValue = await dependencies.publicationRegistry.readHistory({
        ...identity,
        assertion: historyAssertion,
      });
      if (historyValue == null) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_HISTORY_UNAVAILABLE',
          'PostgreSQL did not confirm the official state for this bulletin identity.',
        );
      }
      const history = parseRecoveryObject(historyValue, 'automatic issuance history');
      const historyIdentity = history.identity == null
        ? null
        : parseRecoveryObject(history.identity, 'automatic issuance identity');
      if (
        historyIdentity !== null
        && (
          parseRegistryInteger(historyIdentity.school_id, 'history school ID') !== identity.schoolId
          || parseRegistryInteger(historyIdentity.student_id, 'history student ID') !== identity.studentId
          || parseRegistryInteger(historyIdentity.academic_year_id, 'history academic year ID')
            !== identity.academicYearId
          || parseRegistryInteger(historyIdentity.term_id, 'history term ID') !== identity.termId
        )
      ) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_SCOPE_MISMATCH',
          'The server history does not match the requested official identity.',
        );
      }

      const preparations = Array.isArray(history.preparations)
        ? history.preparations.map((value) => parseRecoveryObject(value, 'automatic preparation'))
        : [];
      const issuances = Array.isArray(history.issuances)
        ? history.issuances.map((value) => parseRecoveryObject(value, 'automatic issuance'))
        : [];
      const versions = Array.isArray(history.versions)
        ? history.versions.map((value) => parseRecoveryObject(value, 'automatic version'))
        : [];
      const events = Array.isArray(history.events)
        ? history.events.map((value) => parseRecoveryObject(value, 'automatic event'))
        : [];
      const matchingPreparations = preparations.filter(
        (preparation) => preparation.preparationKey === input.idempotencyKey,
      );
      const matchingIssuances = issuances.filter(
        (issuance) => issuance.idempotency_key === input.idempotencyKey,
      );
      if (matchingPreparations.length > 1 || matchingIssuances.length > 1) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT',
          'The idempotency key is ambiguous in the server registry history.',
        );
      }
      const matchingPreparation = matchingPreparations[0] ?? null;
      const matchingIssuance = matchingIssuances[0] ?? null;
      const activePreparations = preparations.filter(
        (preparation) => ['reserved', 'prepared', 'published'].includes(String(preparation.state)),
      );
      const incompatibleActivePreparation = activePreparations.find(
        (preparation) => preparation.preparationKey !== input.idempotencyKey,
      );
      if (incompatibleActivePreparation) {
        throw Object.assign(
          new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_OPERATION_IN_PROGRESS',
            'Une préparation officielle incompatible est déjà en cours pour cette identité. Aucune nouvelle liaison de snapshot n’a été effectuée.',
          ),
          { status: 409 },
        );
      }
      const activePreparation = activePreparations.find(
        (preparation) => preparation.preparationKey === input.idempotencyKey,
      ) ?? null;
      const latestVersionRow = versions
        .slice()
        .sort((left, right) => (
          parseRegistryInteger(right.version_number, 'version number')
          - parseRegistryInteger(left.version_number, 'version number')
        ))[0] ?? null;
      const firstIssuanceSucceeded = events.some(
        (event) => event.event_type === 'first_issuance_succeeded',
      ) || issuances.some(
        (issuance) => issuance.copy_kind === 'first'
          && parsePositiveSafeInteger(issuance.copy_number) === 1
          && issuance.state === 'completed',
      );

      const loadVersionContext = async (
        versionId: number,
      ): Promise<OfficialBulletinVersionContext> => {
        setDiagnosticStage('version_read');
        const assertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'read_version',
          { versionId, targetSchoolId: identity.schoolId },
        );
        const context = await dependencies.issuanceRegistry.loadVersionContext(versionId, assertion);
        if (
          !context
          || context.identity.schoolId !== identity.schoolId
          || context.identity.studentId !== identity.studentId
          || context.identity.academicYearId !== identity.academicYearId
          || context.identity.termId !== identity.termId
          || context.version.id !== versionId
          || context.version.officialBulletinId !== context.identity.id
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_SCOPE_MISMATCH',
            'The official version does not match the authorized identity.',
          );
        }
        return context;
      };

      let context: OfficialBulletinVersionContext | null = null;
      let requestSha256: string;
      let legacyPreparationRequestSha256: string | undefined;
      let sourceBulletinId = input.sourceBulletinId;
      let trustedSourceData: BulletinPdfData | undefined;
      let matchingReservedPreparation: {
        readonly preparationId: string;
        readonly versionId: number;
      } | null = null;

      if (matchingPreparation) {
        requestSha256 = parseRegistryString(
          matchingPreparation.requestSha256,
          'existing preparation request digest',
        );
        if (!SHA256_PATTERN.test(requestSha256)) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT',
            'The persisted preparation request digest is invalid.',
          );
        }
        const preparationState = parseRegistryString(
          matchingPreparation.state,
          'existing preparation state',
        );
        const preparedVersionId = parsePositiveSafeInteger(matchingPreparation.versionId);
        const versionAlreadyMaterialized = preparedVersionId !== undefined
          && versions.some(
            (version) => parsePositiveSafeInteger(version.id) === preparedVersionId,
          );
        if (preparationState === 'reserved') {
          if (preparedVersionId === undefined) {
            throw new OfficialBulletinIssuanceServiceError(
              'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT',
              'A reserved preparation is missing its allocated version ID.',
            );
          }
          if (versionAlreadyMaterialized) {
            throw new OfficialBulletinIssuanceServiceError(
              'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT',
              'A reserved preparation already has a materialized official version.',
            );
          }
          matchingReservedPreparation = {
            preparationId: parseRegistryString(
              matchingPreparation.preparationId,
              'reserved preparation ID',
            ),
            versionId: preparedVersionId,
          };
        } else if (['prepared', 'published', 'completed'].includes(preparationState)) {
          if (preparedVersionId === undefined) {
            throw new OfficialBulletinIssuanceServiceError(
              'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT',
              'A materialized preparation is missing its version ID.',
            );
          }
          context = await loadVersionContext(preparedVersionId);
        } else if (preparationState !== 'abandoned') {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT',
            'The existing preparation has an unsupported state.',
          );
        } else if (versionAlreadyMaterialized) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT',
            'An abandoned preparation already has a materialized official version.',
          );
        }
        if (sourceBulletinId === undefined && context?.version.sourceBulletinId !== null) {
          sourceBulletinId = context?.version.sourceBulletinId ?? undefined;
        }
      } else if (matchingIssuance) {
        const issuanceVersionId = parseRegistryInteger(
          matchingIssuance.version_id,
          'matching issuance version ID',
        );
        context = await loadVersionContext(issuanceVersionId);
        requestSha256 = createOfficialBulletinAcademicFingerprintV2(context.version.snapshot);
      } else if (
        firstIssuanceSucceeded
        && latestVersionRow !== null
      ) {
        const latestVersionId = parseRegistryInteger(latestVersionRow.id, 'latest version ID');
        context = await loadVersionContext(latestVersionId);
        requestSha256 = '';
      } else if (activePreparation) {
        requestSha256 = parseRegistryString(
          activePreparation.requestSha256,
          'active preparation request digest',
        );
        if (!SHA256_PATTERN.test(requestSha256)) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT',
            'The active preparation request digest is invalid.',
          );
        }
      } else if (latestVersionRow !== null) {
        const latestVersionId = parseRegistryInteger(latestVersionRow.id, 'latest version ID');
        context = await loadVersionContext(latestVersionId);
        requestSha256 = '';
      } else {
        requestSha256 = '';
      }

      if (
        matchingPreparation !== null
        && matchingPreparation.state !== 'reserved'
        && matchingPreparation.state !== 'abandoned'
        && context !== null
      ) {
        const snapshot = validateOfficialBulletinSnapshotV1(context.version.snapshot);
        if (
          !verifyOfficialBulletinSnapshotIntegrity(
            snapshot,
            context.version.snapshotSha256,
            context.version.canonicalizationVersion,
          )
          || snapshot.schoolId !== identity.schoolId
          || snapshot.pdf.studentId !== identity.studentId
          || snapshot.pdf.schoolYearId !== identity.academicYearId
          || snapshot.pdf.termId !== identity.termId
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_INTEGRITY_FAILURE',
            'The persisted preparation snapshot does not match the official identity.',
          );
        }
        verifyVersionAndRecoverQrToken(
          context.identity,
          context.version,
          getSigningKeyring(),
          getQrTokenCipher(),
        );
        const snapshotSourceId = snapshot.pdf.id;
        const snapshotRequestSha256 = createOfficialBulletinAcademicFingerprint(snapshot);
        const snapshotRequestSha256V2 = createOfficialBulletinAcademicFingerprintV2(snapshot);
        const legacySnapshotRequestSha256 = createHash('sha256')
          .update(createFirstIssuanceRequestFingerprint({
            academicYearId: identity.academicYearId,
            schoolId: identity.schoolId,
            sourceBulletinId: snapshotSourceId,
            studentId: identity.studentId,
            termId: identity.termId,
          }), 'utf8')
          .digest('hex');
        if (
          snapshotRequestSha256 !== requestSha256
            && snapshotRequestSha256V2 !== requestSha256
            && legacySnapshotRequestSha256 !== requestSha256
          || (sourceBulletinId !== undefined && sourceBulletinId !== snapshotSourceId)
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_SOURCE_MISMATCH',
            'The persisted snapshot does not match the idempotent first-issuance request.',
          );
        }
        sourceBulletinId = snapshotSourceId;
        trustedSourceData = bulletinPdfDataFromSnapshot(snapshot);
      }

      const mustReadSource = trustedSourceData === undefined && (
        (matchingPreparation !== null && matchingPreparation.state !== 'abandoned')
        || (firstIssuanceSucceeded && matchingIssuance === null)
        || (!matchingIssuance && !firstIssuanceSucceeded && activePreparation === null)
      );
      if (mustReadSource) {
        if (!isPositiveSafeInteger(sourceBulletinId)) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_SOURCE_REQUIRED',
            'A source bulletin is required only when the server classifies this as a first-issuance or first-preparation recovery.',
          );
        }
        const actor = assertAuthorizedOfficialBulletinAction({
          request: input.request,
          targetSchoolId: identity.schoolId,
          action: 'issue',
        });
        setDiagnosticStage('source_bulletin_read');
        const source = await dependencies.dataProvider.getById(
          { id: actor.userId, role: actor.role, schoolId: identity.schoolId },
          sourceBulletinId,
        );
        if (
          !source
          || source.id !== sourceBulletinId
          || source.schoolId !== identity.schoolId
          || source.studentId !== identity.studentId
          || source.schoolYearId !== identity.academicYearId
          || source.termId !== identity.termId
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_SCOPE_MISMATCH',
            'The supplied source bulletin does not match the requested official identity.',
          );
        }
        trustedSourceData = source;
        const legacyAcademicFingerprint = createOfficialBulletinAcademicFingerprint(source);
        const academicFingerprint = createOfficialBulletinAcademicFingerprintV2(source);
        const legacySourceRequestSha256 = createHash('sha256')
          .update(createFirstIssuanceRequestFingerprint({
            academicYearId: identity.academicYearId,
            schoolId: identity.schoolId,
            sourceBulletinId: source.id,
            studentId: identity.studentId,
            termId: identity.termId,
          }), 'utf8')
          .digest('hex');
        if (matchingPreparation?.state === 'reserved'
          && requestSha256 !== academicFingerprint
          && (
            requestSha256 === legacyAcademicFingerprint
            || requestSha256 === legacySourceRequestSha256
          )) {
          legacyPreparationRequestSha256 = requestSha256;
        }
        if (
          matchingPreparation !== null
          && requestSha256 !== academicFingerprint
          && requestSha256 !== legacyAcademicFingerprint
          && requestSha256 !== legacySourceRequestSha256
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_SOURCE_MISMATCH',
            'The existing preparation is bound to different academic content and cannot be reused.',
          );
        }
        if (
          matchingPreparation !== null
          && matchingPreparation.state !== 'reserved'
          && matchingPreparation.state !== 'abandoned'
          && context !== null
          && createOfficialBulletinAcademicFingerprintV2(context.version.snapshot)
            !== academicFingerprint
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_SOURCE_MISMATCH',
            'The existing preparation is bound to different academic or identity content and cannot be reused.',
          );
        }
        requestSha256 = academicFingerprint;
      }
      if (
        firstIssuanceSucceeded
        && context !== null
        && trustedSourceData !== undefined
      ) {
        requestSha256 = createOfficialBulletinAcademicFingerprintV2(trustedSourceData);
      } else if (
        matchingPreparation !== null
        && matchingPreparation.state !== 'reserved'
        && matchingPreparation.state !== 'abandoned'
        && context !== null
      ) {
        requestSha256 = parseRegistryString(
          matchingPreparation.requestSha256,
          'existing preparation request digest',
        );
      }
      if (!SHA256_PATTERN.test(requestSha256)) {
        throw new OfficialBulletinIssuanceServiceError(
          'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT',
          'The server could not establish a valid request digest for the official operation.',
        );
      }
      let snapshotAttestationFields: Partial<OfficialBulletinAssertionV2Fields> = {};
      const preparationForVersion = context
        ? preparations.filter(
          (preparation) => parsePositiveSafeInteger(preparation.versionId) === context?.version.id,
        )
        : [];
      const needsSnapshotAttestation = context !== null && (
        matchingIssuance !== null
        || (matchingPreparation !== null
          && ['prepared', 'published', 'completed'].includes(String(matchingPreparation.state)))
        || (firstIssuanceSucceeded && context.state === 'issued')
      );
      if (needsSnapshotAttestation && context) {
        if (preparationForVersion.length !== 1) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
            'The official version does not have exactly one persisted render-resource preparation.',
          );
        }
        const preparation = preparationForVersion[0];
        const preparationId = parseRegistryString(
          preparation.preparationId,
          'render-resource preparation ID',
        );
        const preparationKey = parseRegistryString(
          preparation.preparationKey,
          'render-resource preparation key',
        );
        const preparationRequestSha256 = parseRegistryString(
          preparation.requestSha256,
          'render-resource preparation request digest',
        );
        if (
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
            .test(preparationId)
          || !SHA256_PATTERN.test(preparationRequestSha256)
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
            'The render-resource preparation reference is invalid.',
          );
        }
        const snapshot = validateOfficialBulletinSnapshotV1(context.version.snapshot);
        if (
          snapshot.schoolId !== identity.schoolId
          || snapshot.pdf.studentId !== identity.studentId
          || snapshot.pdf.schoolYearId !== identity.academicYearId
          || snapshot.pdf.termId !== identity.termId
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_INTEGRITY_FAILURE',
            'The official snapshot does not match the requested school, student, year, and term.',
          );
        }
        verifyVersionAndRecoverQrToken(
          context.identity,
          context.version,
          getSigningKeyring(),
          getQrTokenCipher(),
        );
        setDiagnosticStage('preparation_recovery');
        const recoveryAssertion = buildAssertionV2(
          getAssertionKeyring(),
          assertionIdentity,
          'read_preparation_recovery',
          {
            preparationId,
            preparationKey,
            requestSha256: preparationRequestSha256,
            targetSchoolId: identity.schoolId,
            studentId: identity.studentId,
            academicYearId: identity.academicYearId,
            termId: identity.termId,
          },
        );
        const recoveryValue = await dependencies.publicationRegistry.readPreparationRecovery({
          preparationId,
          assertion: recoveryAssertion,
        });
        if (recoveryValue == null) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
            'PostgreSQL did not return the authorized render-resource archive.',
          );
        }
        const recovery = parseRecoveryObject(recoveryValue, 'render-resource recovery');
        const recoveredPreparation = parseRecoveryObject(
          recovery.preparation,
          'render-resource preparation metadata',
        );
        if (
          recoveredPreparation.preparationId !== preparationId
          || recoveredPreparation.preparationKey !== preparationKey
          || recoveredPreparation.requestSha256 !== preparationRequestSha256
          || parseRegistryInteger(recoveredPreparation.schoolId, 'preparation school ID')
            !== identity.schoolId
          || parseRegistryInteger(recoveredPreparation.studentId, 'preparation student ID')
            !== identity.studentId
          || parseRegistryInteger(recoveredPreparation.academicYearId, 'preparation academic year ID')
            !== identity.academicYearId
          || parseRegistryInteger(recoveredPreparation.termId, 'preparation term ID')
            !== identity.termId
          || parseRegistryInteger(recoveredPreparation.officialBulletinId, 'preparation bulletin ID')
            !== context.identity.id
          || parseRegistryInteger(recoveredPreparation.versionId, 'preparation version ID')
            !== context.version.id
          || parseRegistryInteger(recoveredPreparation.versionNumber, 'preparation version number')
            !== context.version.versionNumber
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_SCOPE_MISMATCH',
            'The render-resource recovery does not match the verified official version.',
          );
        }
        const commitmentValue = recovery.renderArchiveCommitment;
        if (commitmentValue == null) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
            'The official version has no committed render-resource archive.',
          );
        }
        const metadata = parseEncryptedArchiveMetadata(commitmentValue, {
          archiveKind: 'render_resources',
          preparationId,
          issuanceId: null,
          schoolId: identity.schoolId,
          officialBulletinId: null,
          versionId: null,
        });
        if (assertRecoveryCommitmentProof(metadata, recovery.renderArchiveProof) === null) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE',
            'The render-resource archive has no persisted verification proof.',
          );
        }
        setDiagnosticStage('render_resource_archive', 'render_recovery_read');
        const recoveredArchive = await dependencies.encryptedArchive.recoverAndVerify(metadata);
        assertEncryptedArchiveRecoveryMatches(metadata, recoveredArchive);
        setDiagnosticStage('render_resource_archive', 'render_bundle_deserialize');
        const renderResources = deserializeRenderResourceBundle(recoveredArchive.plaintext);
        setDiagnosticStage('render_resource_archive', 'render_descriptor_validation');
        renderAssetsForSnapshot(snapshot, renderResources);

        snapshotAttestationFields = {
          versionId: context.version.id,
          officialBulletinId: context.identity.id,
          versionNumber: context.version.versionNumber,
          officialNumber: context.identity.officialNumber,
          snapshotSha256: context.version.snapshotSha256,
          manifestSha256: hashOfficialBulletinManifest(context.version.manifest),
          signature: context.version.signature,
          manifestKeyId: context.version.keyId,
          verificationTokenHash: context.version.verificationTokenHash,
          tokenEnvelopeSha256: createHashSha256(Buffer.from(
            canonicalizeOfficialBulletinSnapshot(context.version.verificationTokenEnvelope),
            'utf8',
          )),
          previousAcademicFingerprintSha256: (
            matchingPreparation !== null
            && matchingPreparation.state !== 'reserved'
            && matchingPreparation.requestSha256
              === createOfficialBulletinAcademicFingerprint(snapshot)
          )
            ? createOfficialBulletinAcademicFingerprint(snapshot)
            : createOfficialBulletinAcademicFingerprintV2(snapshot),
        };
      }

      setDiagnosticStage('render_resource_archive', 'render_standard_font_preflight');
      await preflightOfficialBulletinStandardFonts();
      setDiagnosticStage('automatic_operation_assertion');
      const reservationAssertion = buildAssertionV2(
        getAssertionKeyring(),
        assertionIdentity,
        'reserve_official_bulletin_operation',
        {
          ...identity,
          targetSchoolId: identity.schoolId,
          idempotencyKey: input.idempotencyKey,
          requestSha256,
          legacyRequestSha256: legacyPreparationRequestSha256,
          ...snapshotAttestationFields,
        },
      );
      setDiagnosticStage('automatic_operation_reservation');
      const reservation = await dependencies.publicationRegistry.reserveAutomaticOperation({
        ...identity,
        idempotencyKey: input.idempotencyKey,
        requestSha256,
        assertion: reservationAssertion,
      });

      if (
        matchingReservedPreparation !== null
        && [
          'first_issuance_reserved',
          'new_version_reserved',
          'recovered_preparation',
          'already_completed',
          'duplicate_reserved',
          'recovered_issuance',
        ]
          .includes(reservation.decision)
      ) {
        if (
          !(
            reservation.decision === 'recovered_preparation'
            || (
              reservation.decision === 'already_completed'
              && reservation.copyKind === 'first'
            )
          )
          || reservation.preparationId !== matchingReservedPreparation.preparationId
          || reservation.versionId !== matchingReservedPreparation.versionId
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT',
            'The reservation did not recover the existing reserved preparation and version IDs.',
          );
        }
      }

      if (
        reservation.decision === 'first_issuance_reserved'
        || reservation.decision === 'new_version_reserved'
        || reservation.decision === 'recovered_preparation'
        || (reservation.decision === 'already_completed' && reservation.copyKind === 'first')
      ) {
        if (
          !reservation.preparationId
          || !isPositiveSafeInteger(sourceBulletinId)
          || !trustedSourceData
        ) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE',
            'The first-issuance reservation cannot be continued without its matching preparation and authorized source bulletin.',
          );
        }
        const result = await this.issueFirst({
          request: input.request,
          targetSchoolId: identity.schoolId,
          sourceBulletinId,
          trustedSourceData,
          automaticRequestSha256: legacyPreparationRequestSha256 ?? requestSha256,
          idempotencyKey: input.idempotencyKey,
          ...(reservation.decision === 'already_completed'
            ? {}
            : { resume: { preparationId: reservation.preparationId } }),
        }, onDiagnosticStage);
        return { ...result, decision: reservation.decision };
      }

      if (
        reservation.decision === 'duplicate_reserved'
        || reservation.decision === 'recovered_issuance'
        || (reservation.decision === 'already_completed' && reservation.copyKind === 'duplicate')
      ) {
        if (!isPositiveSafeInteger(reservation.versionId)) {
          throw new OfficialBulletinIssuanceServiceError(
            'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT',
            'The duplicate reservation did not return a valid server-selected official version.',
          );
        }
        const result = await this.issueDuplicate({
          request: input.request,
          targetSchoolId: identity.schoolId,
          versionId: reservation.versionId,
          idempotencyKey: input.idempotencyKey,
        });
        return { ...result, decision: reservation.decision };
      }

      const decisionErrors: Partial<Record<OfficialBulletinAutomaticDecision, {
        readonly code: OfficialBulletinIssuanceServiceErrorCode;
        readonly message: string;
      }>> = {
        operation_failed: {
          code: 'OFFICIAL_BULLETIN_ISSUANCE_NOT_PENDING',
          message: 'Cette émission a échoué et ne peut pas créer une autre copie avec la même clé d’idempotence.',
        },
        operation_abandoned: {
          code: 'OFFICIAL_BULLETIN_OPERATION_ABANDONED',
          message: 'La préparation a été abandonnée et nécessite une nouvelle demande autorisée.',
        },
        operation_in_progress: {
          code: 'OFFICIAL_BULLETIN_OPERATION_IN_PROGRESS',
          message: 'Une autre opération officielle est déjà en cours pour cette identité. Aucune nouvelle émission n’a été lancée.',
        },
        rectification_in_progress: {
          code: 'OFFICIAL_BULLETIN_OPERATION_IN_PROGRESS',
          message: 'Une rectification est en cours; l’émission automatique est refusée.',
        },
        rectification_required: {
          code: 'OFFICIAL_BULLETIN_RECTIFICATION_REQUIRED',
          message: 'La version officielle nécessite une rectification explicite avant toute autre émission.',
        },
        version_revoked: {
          code: 'OFFICIAL_BULLETIN_VERSION_REVOKED',
          message: 'La version officielle actuelle est révoquée et ne peut pas être dupliquée.',
        },
        inconsistent: {
          code: 'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT',
          message: 'Le registre officiel a retourné un état d’opération incohérent.',
        },
      };
      const decisionError = decisionErrors[reservation.decision];
      if (decisionError) {
        throw new OfficialBulletinIssuanceServiceError(
          decisionError.code,
          decisionError.message,
        );
      }
      throw new OfficialBulletinIssuanceServiceError(
        'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT',
        `Unsupported automatic issuance decision: ${reservation.decision}.`,
      );
    },
  };
}

function createHashSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
