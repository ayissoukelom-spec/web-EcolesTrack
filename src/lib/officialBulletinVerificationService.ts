import type { Express, Request, Response } from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  OFFICIAL_BULLETIN_CANONICALIZATION_VERSION,
  OFFICIAL_BULLETIN_MANIFEST_DOMAIN,
  OFFICIAL_BULLETIN_MANIFEST_VERSION,
  OfficialBulletinFoundationError,
  hashOfficialBulletinManifest,
  hashOfficialBulletinVerificationToken,
  transitionOfficialBulletinVersionState,
  verifyOfficialBulletinSnapshotIntegrity,
} from './officialBulletinFoundation.ts';
import {
  OFFICIAL_BULLETIN_SNAPSHOT_SCHEMA_VERSION,
  projectOfficialBulletinSnapshotV1,
  validateOfficialBulletinSnapshotV1,
} from './officialBulletinSnapshotV1.ts';
import type { OfficialBulletinSnapshotV1 } from './officialBulletinSnapshotV1.ts';
import type {
  OfficialBulletinFirstIssuanceEvidence,
  OfficialBulletinIssuanceRecord,
  OfficialBulletinRecord,
  OfficialBulletinStatusEventRecord,
  OfficialBulletinVersionRecord,
  OfficialBulletinVersionState,
  OfficialBulletinManifest,
} from './officialBulletinFoundation.ts';
import {
  OfficialBulletinKeyringError,
  loadOfficialBulletinTrustRegistry,
} from './officialBulletinKeyring.ts';
import type {
  OfficialBulletinKeyringEnvironment,
  OfficialBulletinTrustRegistry,
} from './officialBulletinKeyring.ts';
import type {
  OfficialBulletinArchiveAttestation,
  OfficialBulletinArchiveService,
} from './officialBulletinArchiveService.ts';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const OFFICIAL_NUMBER_PATTERN = /^ETB-[0-9]{9}$/;
const MAX_QR_VALUE_LENGTH = 4096;
const MAX_VERSION_CHAIN_LENGTH = 100;
const MAX_STATUS_EVENT_COUNT = 1000;
const MAX_ISSUANCE_ATTEMPT_COUNT = 1000;
const PUBLIC_MANIFEST_KEYS = [
  'academicYearId',
  'canonicalizationVersion',
  'domain',
  'keyId',
  'manifestVersion',
  'officialBulletinId',
  'officialNumber',
  'previousManifestSha256',
  'schoolId',
  'signatureAlgorithm',
  'signedAt',
  'snapshotSchemaVersion',
  'snapshotSha256',
  'studentId',
  'termId',
  'versionNumber',
].sort();

export type OfficialBulletinPublicVerificationStatus =
  | 'valid'
  | 'replaced'
  | 'revoked'
  | 'unrecognized'
  | 'malformed_reference'
  | 'temporarily_unavailable'
  | 'rate_limited';

export interface OfficialBulletinPublicInformation {
  readonly school: string;
  readonly student: string;
  readonly class: string;
  readonly academicYear: string;
  readonly period: string;
  readonly promotionDecision: string;
  readonly sanctions: string;
  readonly headAppreciation: string;
  readonly officialNumber: string;
  readonly versionNumber: number;
  readonly status: 'valid' | 'replaced' | 'revoked';
  readonly generalAverage: string;
  readonly rank: number | null;
  readonly classStudentCount: number | null;
}

export type OfficialBulletinPublicVerificationResult =
  | {
    readonly status: 'valid' | 'replaced';
    readonly bulletin: OfficialBulletinPublicInformation;
  }
  | {
    readonly status: 'revoked';
    readonly bulletin?: OfficialBulletinPublicInformation;
  }
  | {
    readonly status:
      | 'unrecognized'
      | 'malformed_reference'
      | 'temporarily_unavailable'
      | 'rate_limited';
  };

export interface OfficialBulletinVerificationBundle {
  readonly identity: OfficialBulletinVerificationIdentity;
  readonly versions: readonly OfficialBulletinVerificationVersion[];
  readonly issuances: readonly OfficialBulletinVerificationIssuance[];
  readonly events: readonly OfficialBulletinVerificationEvent[];
}

export type OfficialBulletinVerificationIdentity = Pick<
  OfficialBulletinRecord,
  'id' | 'schoolId' | 'studentId' | 'academicYearId' | 'termId' | 'officialNumber'
>;
export type OfficialBulletinVerificationVersion = Pick<
  OfficialBulletinVersionRecord,
  | 'id'
  | 'officialBulletinId'
  | 'versionNumber'
  | 'snapshot'
  | 'snapshotSchemaVersion'
  | 'canonicalizationVersion'
  | 'snapshotSha256'
  | 'manifest'
  | 'signature'
  | 'keyId'
  | 'verificationTokenHash'
>;
export type OfficialBulletinVerificationIssuance = Pick<
  OfficialBulletinIssuanceRecord,
  | 'id'
  | 'versionId'
  | 'attemptNumber'
  | 'copyNumber'
  | 'copyKind'
  | 'state'
  | 'pdfSha256'
  | 'pdfStorageKey'
  | 'completedAt'
  | 'failedAt'
  | 'idempotencyKey'
>;
export type OfficialBulletinVerificationEvent = Pick<
  OfficialBulletinStatusEventRecord,
  | 'officialBulletinId'
  | 'versionId'
  | 'relatedVersionId'
  | 'eventNumber'
  | 'eventType'
  | 'occurredAt'
>;

export interface OfficialBulletinVerificationRepository {
  /**
   * Uses the narrowly scoped public reader installed by migration 0163.
   * It returns no record unless the version has a completed first issuance
   * and a persisted archive proof.
   */
  findRegisteredPublicBundleByVerificationTokenHash?(
    tokenHash: string,
  ): Promise<unknown | null>;
  /**
   * Legacy compatibility path for repositories that have not yet adopted the
   * 0163 public reader.
   */
  findByVerificationTokenHash?(
    tokenHash: string,
  ): Promise<OfficialBulletinVerificationBundle | null>;
}

interface RegisteredPublicBundle {
  readonly officialBulletinId: number;
  readonly officialNumber: string;
  readonly targetStatus: 'first_issuance_succeeded' | 'replaced' | 'revoked';
  readonly versionNumber: number;
  readonly snapshot: unknown;
  readonly snapshotSchemaVersion: number;
  readonly canonicalizationVersion: number;
  readonly snapshotSha256: string;
  readonly sourceBulletinId: number | null;
  readonly manifest: OfficialBulletinManifest;
  readonly signature: string;
  readonly keyId: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function parseRegisteredPublicBundle(value: unknown): RegisteredPublicBundle | null {
  if (!isPlainRecord(value)) return null;
  const bundleKeys = [
    'canonicalizationVersion',
    'keyId',
    'manifest',
    'officialBulletinId',
    'officialNumber',
    'snapshot',
    'snapshotSchemaVersion',
    'signature',
    'snapshotSha256',
    'sourceBulletinId',
    'targetStatus',
    'versionNumber',
  ].sort();
  const keys = Object.keys(value).sort();
  if (
    keys.length !== bundleKeys.length
    || keys.some((key, index) => key !== bundleKeys[index])
    || typeof value.officialNumber !== 'string'
    || !OFFICIAL_NUMBER_PATTERN.test(value.officialNumber)
    || !Number.isSafeInteger(value.officialBulletinId)
    || (value.officialBulletinId as number) <= 0
    || !Number.isSafeInteger(value.versionNumber)
    || (value.versionNumber as number) <= 0
    || !Number.isSafeInteger(value.snapshotSchemaVersion)
    || (value.snapshotSchemaVersion as number) <= 0
    || value.canonicalizationVersion !== OFFICIAL_BULLETIN_CANONICALIZATION_VERSION
    || (
      value.sourceBulletinId !== null
      && (!Number.isSafeInteger(value.sourceBulletinId) || (value.sourceBulletinId as number) <= 0)
    )
    || typeof value.snapshotSha256 !== 'string'
    || !/^[0-9a-f]{64}$/.test(value.snapshotSha256)
    || typeof value.signature !== 'string'
    || typeof value.keyId !== 'string'
    || (
      value.targetStatus !== 'first_issuance_succeeded'
      && value.targetStatus !== 'replaced'
      && value.targetStatus !== 'revoked'
    )
    || !isPlainRecord(value.manifest)
  ) {
    return null;
  }

  const manifest = value.manifest;
  const manifestKeys = Object.keys(manifest).sort();
  if (
    manifestKeys.length !== PUBLIC_MANIFEST_KEYS.length
    || manifestKeys.some((key, index) => key !== PUBLIC_MANIFEST_KEYS[index])
    || manifest.domain !== OFFICIAL_BULLETIN_MANIFEST_DOMAIN
    || manifest.manifestVersion !== OFFICIAL_BULLETIN_MANIFEST_VERSION
    || manifest.canonicalizationVersion !== OFFICIAL_BULLETIN_CANONICALIZATION_VERSION
    || manifest.signatureAlgorithm !== 'Ed25519'
    || !Number.isSafeInteger(manifest.officialBulletinId)
    || !Number.isSafeInteger(manifest.versionNumber)
    || !Number.isSafeInteger(manifest.snapshotSchemaVersion)
    || !Number.isSafeInteger(manifest.schoolId)
    || !Number.isSafeInteger(manifest.studentId)
    || !Number.isSafeInteger(manifest.academicYearId)
    || !Number.isSafeInteger(manifest.termId)
    || manifest.officialNumber !== value.officialNumber
    || manifest.officialBulletinId !== value.officialBulletinId
    || manifest.versionNumber !== value.versionNumber
    || manifest.snapshotSchemaVersion !== value.snapshotSchemaVersion
    || manifest.canonicalizationVersion !== value.canonicalizationVersion
    || manifest.snapshotSha256 !== value.snapshotSha256
    || manifest.keyId !== value.keyId
    || typeof manifest.keyId !== 'string'
    || typeof manifest.officialNumber !== 'string'
    || typeof manifest.snapshotSha256 !== 'string'
    || typeof manifest.signedAt !== 'string'
    || (
      manifest.previousManifestSha256 !== null
      && typeof manifest.previousManifestSha256 !== 'string'
    )
  ) {
    return null;
  }

  return {
    officialBulletinId: value.officialBulletinId as number,
    officialNumber: value.officialNumber,
    targetStatus: value.targetStatus,
    versionNumber: value.versionNumber as number,
    snapshot: value.snapshot,
    snapshotSchemaVersion: value.snapshotSchemaVersion as number,
    canonicalizationVersion: value.canonicalizationVersion as number,
    snapshotSha256: value.snapshotSha256,
    sourceBulletinId: value.sourceBulletinId as number | null,
    manifest: {
      domain: OFFICIAL_BULLETIN_MANIFEST_DOMAIN,
      manifestVersion: OFFICIAL_BULLETIN_MANIFEST_VERSION,
      canonicalizationVersion: OFFICIAL_BULLETIN_CANONICALIZATION_VERSION,
      signatureAlgorithm: 'Ed25519',
      officialBulletinId: manifest.officialBulletinId as number,
      officialNumber: manifest.officialNumber,
      versionNumber: manifest.versionNumber as number,
      snapshotSchemaVersion: manifest.snapshotSchemaVersion as number,
      schoolId: manifest.schoolId as number,
      studentId: manifest.studentId as number,
      academicYearId: manifest.academicYearId as number,
      termId: manifest.termId as number,
      snapshotSha256: manifest.snapshotSha256,
      previousManifestSha256: manifest.previousManifestSha256 as string | null,
      signedAt: manifest.signedAt,
      keyId: manifest.keyId,
    },
    signature: value.signature,
    keyId: value.keyId,
  };
}

export interface OfficialBulletinVerificationAbuseGuard {
  allow(input: OfficialBulletinVerificationRateLimitRequest): Promise<boolean>;
}

export interface OfficialBulletinVerificationRateLimitRequest {
  readonly scope: 'official-bulletin-verification';
  /** Must come from Express's configured request.ip, never a raw forwarding header. */
  readonly clientIp: string;
}

export interface OfficialBulletinPublicSnapshotFields {
  readonly school: string;
  readonly student: string;
  readonly class: string;
  readonly academicYear: string;
  readonly period: string;
  readonly generalAverage: string;
  readonly rank: number | null;
  readonly classStudentCount: number | null;
  readonly promotionDecision: string;
  readonly sanctions: string;
  readonly headAppreciation: string;
}

export interface OfficialBulletinPublicSnapshotProjector {
  /**
   * No built-in projector is safe until snapshotSchemaVersion has a concrete,
   * versioned contract; implementations must fail closed for unknown versions.
   * Project only public values encoded in this signed snapshot. Implementations
   * must not query current school, student, class, grade, or bulletin tables.
   */
  project(
    snapshot: VersionedOfficialBulletinSnapshot,
  ): unknown | null;
}

export interface VersionedOfficialBulletinSnapshot {
  readonly snapshot: OfficialBulletinVersionRecord['snapshot'];
  readonly snapshotSchemaVersion: number;
}

export interface OfficialBulletinVerificationServiceDependencies {
  readonly repository?: OfficialBulletinVerificationRepository;
  readonly archive?: OfficialBulletinArchiveService;
  readonly abuseGuard: OfficialBulletinVerificationAbuseGuard;
  readonly publicSnapshotProjector?: OfficialBulletinPublicSnapshotProjector;
  readonly trustRegistry?: OfficialBulletinTrustRegistry;
  readonly environment?: OfficialBulletinKeyringEnvironment;
}

export interface OfficialBulletinVerificationService {
  verifyQr(
    qrValue: unknown,
    request: Request,
  ): Promise<OfficialBulletinPublicVerificationResult>;
}

export function createPostgresOfficialBulletinVerificationRepository():
  OfficialBulletinVerificationRepository {
  return {
    async findRegisteredPublicBundleByVerificationTokenHash(tokenHash) {
      const result = await db.execute(sql`
        SELECT public.read_public_official_bulletin_bundle(${tokenHash}) AS bundle
      `);
      const queryResult = result as { rows?: unknown[] };
      const rows = queryResult.rows ?? (Array.isArray(result) ? result : []);
      if (rows.length === 0) return null;
      if (rows.length !== 1) {
        throw new Error('The official bulletin public reader returned an unexpected row count.');
      }
      const row = rows[0];
      if (!row || typeof row !== 'object' || !('bundle' in row)) {
        throw new Error('The official bulletin public reader returned an invalid row.');
      }
      return row.bundle ?? null;
    },
  };
}

export function createOfficialBulletinVerificationAbuseGuard(input: {
  readonly windowMs?: number;
  readonly maxRequests?: number;
} = {}): OfficialBulletinVerificationAbuseGuard {
  const windowMs = input.windowMs ?? 60_000;
  const maxRequests = input.maxRequests ?? 30;
  const attempts = new Map<string, { readonly startedAt: number; count: number }>();

  return {
    async allow({ clientIp }) {
      const now = Date.now();
      const current = attempts.get(clientIp);
      if (!current || now - current.startedAt >= windowMs) {
        attempts.set(clientIp, { startedAt: now, count: 1 });
      } else {
        current.count += 1;
        if (current.count > maxRequests) return false;
      }

      if (attempts.size > 10_000) {
        const cutoff = now - windowMs;
        for (const [ip, record] of attempts) {
          if (record.startedAt < cutoff) attempts.delete(ip);
        }
      }
      return true;
    },
  };
}

export interface OfficialBulletinVerificationRouteOptions {
  readonly path?: string;
}

export function registerOfficialBulletinVerificationRoute(
  app: Express,
  verificationService: OfficialBulletinVerificationService,
  options: OfficialBulletinVerificationRouteOptions = {},
): void {
  const path = options.path ?? '/api/official-bulletins/verify';
  const setVerificationResponseHeaders = (res: Response): void => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  };

  app.get(path, async (req: Request, res: Response) => {
    setVerificationResponseHeaders(res);
    const qrValue = typeof req.query.token === 'string'
      ? req.query.token
      : typeof req.query.qr === 'string'
        ? req.query.qr
        : null;

    const result = await verificationService.verifyQr(qrValue, req);
    if (result.status === 'valid' || result.status === 'replaced' || result.status === 'revoked') {
      res.status(200).json({
        status: result.status,
        bulletin: result.bulletin,
      });
      return;
    }
    if (result.status === 'rate_limited') {
      res.status(429).json({ status: 'rate_limited' });
      return;
    }
    if (result.status === 'temporarily_unavailable') {
      res.status(503).json({ status: 'temporarily_unavailable' });
      return;
    }
    if (result.status === 'malformed_reference') {
      res.status(400).json({ status: 'malformed_reference' });
      return;
    }
    res.status(404).json({ status: 'unrecognized' });
  });

  app.post(path, async (req: Request, res: Response) => {
    setVerificationResponseHeaders(res);
    const body = req.body as { qrValue?: unknown } | undefined;
    const result = await verificationService.verifyQr(body?.qrValue ?? null, req);
    if (result.status === 'valid' || result.status === 'replaced' || result.status === 'revoked') {
      res.status(200).json({ status: result.status, bulletin: result.bulletin });
      return;
    }
    if (result.status === 'rate_limited') {
      res.status(429).json({ status: 'rate_limited' });
      return;
    }
    if (result.status === 'temporarily_unavailable') {
      res.status(503).json({ status: 'temporarily_unavailable' });
      return;
    }
    if (result.status === 'malformed_reference') {
      res.status(400).json({ status: 'malformed_reference' });
      return;
    }
    res.status(404).json({ status: 'unrecognized' });
  });
}

interface VerifiedStatusHistory {
  readonly states: ReadonlyMap<number, OfficialBulletinVersionState>;
  readonly firstIssuanceByVersion: ReadonlyMap<number, OfficialBulletinVerificationIssuance>;
}

export function extractOfficialBulletinVerificationToken(qrValue: unknown): string | null {
  if (typeof qrValue !== 'string' || qrValue.length === 0 || qrValue.length > MAX_QR_VALUE_LENGTH) {
    return null;
  }

  let token: string | null = null;
  if (TOKEN_PATTERN.test(qrValue)) {
    token = qrValue;
  } else if (qrValue === qrValue.trim()) {
    try {
      const url = new URL(qrValue);
      if (
        (url.protocol === 'https:' || url.protocol === 'http:')
        && !url.username
        && !url.password
        && !url.hash
      ) {
        const values = url.searchParams.getAll('token');
        if (values.length === 1) token = values[0];
      }
    } catch {
      return null;
    }
  }

  if (!token || !TOKEN_PATTERN.test(token)) return null;
  try {
    hashOfficialBulletinVerificationToken(token);
    return token;
  } catch (error) {
    if (error instanceof OfficialBulletinFoundationError) return null;
    throw error;
  }
}

function isPositiveSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function isCanonicalUtcTimestamp(value: string): boolean {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function manifestMatchesPersistedRows(
  identity: OfficialBulletinVerificationIdentity,
  version: OfficialBulletinVerificationVersion,
): boolean {
  const { manifest } = version;
  return version.officialBulletinId === identity.id
    && manifest.officialBulletinId === identity.id
    && manifest.officialNumber === identity.officialNumber
    && manifest.schoolId === identity.schoolId
    && manifest.studentId === identity.studentId
    && manifest.academicYearId === identity.academicYearId
    && manifest.termId === identity.termId
    && manifest.versionNumber === version.versionNumber
    && manifest.snapshotSchemaVersion === version.snapshotSchemaVersion
    && manifest.canonicalizationVersion === version.canonicalizationVersion
    && manifest.snapshotSha256 === version.snapshotSha256
    && manifest.keyId === version.keyId
    && OFFICIAL_NUMBER_PATTERN.test(identity.officialNumber);
}

function completedFirstIssuance(
  versionId: number,
  issuances: readonly OfficialBulletinVerificationIssuance[],
): OfficialBulletinVerificationIssuance | null {
  const matches = issuances.filter((issuance) =>
    issuance.versionId === versionId
    && isPositiveSafeInteger(issuance.id)
    && isPositiveSafeInteger(issuance.attemptNumber)
    && issuance.state === 'completed'
    && issuance.copyNumber === 1
    && issuance.copyKind === 'first'
    && issuance.failedAt === null
    && issuance.completedAt !== null
    && isCanonicalUtcTimestamp(issuance.completedAt)
    && issuance.pdfSha256 !== null
    && /^[0-9a-f]{64}$/.test(issuance.pdfSha256)
    && issuance.pdfStorageKey !== null
    && issuance.pdfStorageKey.trim() !== '',
  );
  return matches.length === 1 ? matches[0] : null;
}

function firstIssuanceEvidence(
  versionId: number,
  issuance: OfficialBulletinVerificationIssuance,
): OfficialBulletinFirstIssuanceEvidence {
  return {
    versionId,
    issuanceId: issuance.id,
    state: 'completed',
    copyKind: 'first',
    copyNumber: 1,
    pdfArtifactArchived: true,
    pdfStorageKey: issuance.pdfStorageKey!,
    pdfSha256: issuance.pdfSha256!,
    archivedAt: issuance.completedAt!,
  };
}

function verifyEventHistory(
  bundle: OfficialBulletinVerificationBundle,
): VerifiedStatusHistory | null {
  const identityId = bundle.identity.id;
  const versionById = new Map<number, OfficialBulletinVerificationVersion>();
  for (const version of bundle.versions) {
    versionById.set(version.id, version);
  }
  if (versionById.size !== bundle.versions.length) return null;
  const stateByVersion = new Map<number, OfficialBulletinVersionState>();
  const firstIssuanceByVersion = new Map<number, OfficialBulletinVerificationIssuance>();

  const events = [...bundle.events].sort((a, b) => a.eventNumber - b.eventNumber);
  if (events.length === 0 || events.length > MAX_STATUS_EVENT_COUNT) return null;

  try {
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index];
      const version = versionById.get(event.versionId);
      if (
        event.eventNumber !== index + 1
        || event.officialBulletinId !== identityId
        || !version
        || !isCanonicalUtcTimestamp(event.occurredAt)
        || (
          event.relatedVersionId !== null
          && !versionById.has(event.relatedVersionId)
        )
      ) {
        return null;
      }

      const currentState = stateByVersion.get(event.versionId) ?? null;
      if (event.eventType === 'first_issuance_succeeded') {
        const issuance = completedFirstIssuance(event.versionId, bundle.issuances);
        if (!issuance || firstIssuanceByVersion.has(event.versionId)) return null;
        const evidence = firstIssuanceEvidence(event.versionId, issuance);
        const nextState = transitionOfficialBulletinVersionState(
          currentState,
          event.eventType,
          { versionId: event.versionId, firstIssuanceEvidence: evidence },
        );
        stateByVersion.set(event.versionId, nextState);
        firstIssuanceByVersion.set(event.versionId, issuance);
      } else {
        stateByVersion.set(
          event.versionId,
          transitionOfficialBulletinVersionState(currentState, event.eventType),
        );
      }
    }
  } catch (error) {
    if (error instanceof OfficialBulletinFoundationError) return null;
    throw error;
  }

  for (const event of events) {
    if (event.eventType === 'replaced') {
      if (event.relatedVersionId === null) return null;
      const successorEvent = events.find((candidate) =>
        candidate.eventType === 'first_issuance_succeeded'
        && candidate.versionId === event.relatedVersionId
        && candidate.relatedVersionId === event.versionId
        && candidate.eventNumber < event.eventNumber,
      );
      if (!successorEvent) return null;
      const oldVersion = versionById.get(event.versionId);
      const newVersion = versionById.get(event.relatedVersionId);
      if (!oldVersion || !newVersion || newVersion.versionNumber <= oldVersion.versionNumber) return null;
    } else if (
      event.eventType === 'first_issuance_succeeded'
      && event.relatedVersionId !== null
    ) {
      const replacementEvent = events.find((candidate) =>
        candidate.eventType === 'replaced'
        && candidate.versionId === event.relatedVersionId
        && candidate.relatedVersionId === event.versionId
        && candidate.eventNumber > event.eventNumber,
      );
      if (!replacementEvent) return null;
    } else if (
      event.eventType !== 'first_issuance_succeeded'
      && event.relatedVersionId !== null
    ) {
      return null;
    }
  }

  return { states: stateByVersion, firstIssuanceByVersion };
}

function validatePublicSnapshotProjection(value: unknown): OfficialBulletinPublicSnapshotFields | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const object = value as Record<string, unknown>;
  const fields = [
    'academicYear',
    'class',
    'generalAverage',
    'headAppreciation',
    'classStudentCount',
    'period',
    'promotionDecision',
    'rank',
    'sanctions',
    'school',
    'student',
  ].sort();
  const ownKeys = Object.keys(object).sort();
  if (
    ownKeys.length !== fields.length
    || ownKeys.some((key, index) => key !== fields[index])
    || Object.getOwnPropertySymbols(value).length !== 0
    || Object.getOwnPropertyNames(value).length !== fields.length
  ) {
    return null;
  }
  for (const field of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(object, field);
    if (!descriptor || !('value' in descriptor)) return null;
  }

  for (const field of [
    'school',
    'student',
    'class',
    'academicYear',
    'period',
    'promotionDecision',
    'sanctions',
    'headAppreciation',
  ]) {
    const text = object[field];
    if (
      typeof text !== 'string'
      || text.length > 256
    ) {
      return null;
    }
  }

  const average = object.generalAverage;
  if (
    typeof average !== 'string'
    || average.length > 256
    || !/^-?(?:0|[1-9]\d*)(?:[.,]\d+)?$/.test(average)
  ) {
    return null;
  }

  const rank = object.rank;
  if (rank !== null && (typeof rank !== 'number' || !isPositiveSafeInteger(rank))) return null;
  const classStudentCount = object.classStudentCount;
  if (
    classStudentCount !== null
    && (typeof classStudentCount !== 'number' || !isPositiveSafeInteger(classStudentCount))
  ) return null;

  return {
    school: object.school as string,
    student: object.student as string,
    class: object.class as string,
    academicYear: object.academicYear as string,
    period: object.period as string,
    generalAverage: average,
    rank: rank as number | null,
    classStudentCount: classStudentCount as number | null,
    promotionDecision: object.promotionDecision as string,
    sanctions: object.sanctions as string,
    headAppreciation: object.headAppreciation as string,
  };
}

function verifyVersionChain(
  bundle: OfficialBulletinVerificationBundle,
  tokenHash: string,
  trustRegistry: OfficialBulletinTrustRegistry,
): { readonly target: OfficialBulletinVerificationVersion; readonly history: VerifiedStatusHistory } | null {
  const { identity } = bundle;
  if (
    !isPositiveSafeInteger(identity.id)
    || !isPositiveSafeInteger(identity.schoolId)
    || !isPositiveSafeInteger(identity.studentId)
    || !isPositiveSafeInteger(identity.academicYearId)
    || !isPositiveSafeInteger(identity.termId)
    || !OFFICIAL_NUMBER_PATTERN.test(identity.officialNumber)
    || bundle.versions.length === 0
    || bundle.versions.length > MAX_VERSION_CHAIN_LENGTH
    || bundle.issuances.length > MAX_ISSUANCE_ATTEMPT_COUNT
  ) {
    return null;
  }

  const versions = [...bundle.versions].sort((a, b) => a.versionNumber - b.versionNumber);
  let target: OfficialBulletinVerificationVersion | undefined;

  try {
    for (let index = 0; index < versions.length; index += 1) {
      const version = versions[index];
      const expectedPreviousHash = index === 0
        ? null
        : hashOfficialBulletinManifest(versions[index - 1].manifest);
      if (!/^[0-9a-f]{64}$/.test(version.verificationTokenHash)) return null;
      if (
        version.versionNumber !== index + 1
        || !isPositiveSafeInteger(version.id)
        || !manifestMatchesPersistedRows(identity, version)
        || version.manifest.previousManifestSha256 !== expectedPreviousHash
        || !verifyOfficialBulletinSnapshotIntegrity(
          version.snapshot,
          version.snapshotSha256,
          version.canonicalizationVersion,
        )
      ) {
        return null;
      }

      const signatureResult = trustRegistry.verifyManifest(version.manifest, version.signature);
      if (!signatureResult.valid || signatureResult.keyId !== version.keyId) return null;
      if (version.verificationTokenHash === tokenHash) {
        if (target) return null;
        target = version;
      }
    }
  } catch (error) {
    if (error instanceof OfficialBulletinFoundationError) return null;
    throw error;
  }

  if (!target) return null;
  const history = verifyEventHistory(bundle);
  return history ? { target, history } : null;
}

function archiveIdentity(
  identity: OfficialBulletinVerificationIdentity,
  version: OfficialBulletinVerificationVersion,
  issuance: OfficialBulletinVerificationIssuance,
): {
  readonly schoolId: number;
  readonly officialBulletinId: number;
  readonly officialNumber: string;
  readonly versionId: number;
  readonly versionNumber: number;
  readonly issuanceId: number;
  readonly copyNumber: number;
  readonly copyKind: 'first' | 'duplicate';
  readonly idempotencyKey: string;
} {
  return {
    schoolId: identity.schoolId,
    officialBulletinId: identity.id,
    officialNumber: identity.officialNumber,
    versionId: version.id,
    versionNumber: version.versionNumber,
    issuanceId: issuance.id,
    copyNumber: issuance.copyNumber,
    copyKind: issuance.copyKind,
    idempotencyKey: issuance.idempotencyKey,
  };
}

async function verifyArchivedFirstIssuance(
  archive: OfficialBulletinArchiveService,
  identity: OfficialBulletinVerificationIdentity,
  version: OfficialBulletinVerificationVersion,
  issuance: OfficialBulletinVerificationIssuance,
): Promise<boolean> {
  const recovered = await archive.recoverPdf({
    ...archiveIdentity(identity, version, issuance),
    expectedSha256: issuance.pdfSha256!,
  });
  return recovered !== null
    && recovered.attestation.verificationBasis === 'expected_sha256'
    && recovered.attestation.sha256 === issuance.pdfSha256
    && recovered.attestation.storageKey === issuance.pdfStorageKey
    && recovered.attestation.sizeBytes > 0
    && /^[0-9a-f]{64}$/.test(recovered.attestation.sha256)
    && Number.isFinite(Date.parse(recovered.attestation.verifiedAt))
    && new Date(recovered.attestation.verifiedAt).toISOString()
      === recovered.attestation.verifiedAt;
}

function publicResult(
  status: 'valid' | 'replaced' | 'revoked',
  officialNumber: string,
  versionNumber: number,
  fields: OfficialBulletinPublicSnapshotFields,
): OfficialBulletinPublicVerificationResult {
  return {
    status,
    bulletin: {
      ...fields,
      officialNumber,
      versionNumber,
      status,
    },
  };
}

export function createOfficialBulletinVerificationService(
  dependencies: OfficialBulletinVerificationServiceDependencies,
): OfficialBulletinVerificationService {
  const environment = dependencies.environment ?? process.env;
  const repository = dependencies.repository
    ?? createPostgresOfficialBulletinVerificationRepository();

  return {
    async verifyQr(qrValue, request): Promise<OfficialBulletinPublicVerificationResult> {
      let allowed: boolean;
      const clientIp = request.ip;
      if (
        typeof clientIp !== 'string'
        || !clientIp
        || clientIp !== clientIp.trim()
        || clientIp.length > 128
      ) {
        return { status: 'temporarily_unavailable' };
      }
      try {
        allowed = await dependencies.abuseGuard.allow({
          scope: 'official-bulletin-verification',
          clientIp,
        });
      } catch {
        return { status: 'temporarily_unavailable' };
      }
      if (!allowed) return { status: 'rate_limited' };

      const token = extractOfficialBulletinVerificationToken(qrValue);
      if (!token) return { status: 'malformed_reference' };
      const tokenHash = hashOfficialBulletinVerificationToken(token);
      const publicReader = repository.findRegisteredPublicBundleByVerificationTokenHash;
      if (publicReader) {
        let publicBundleValue: unknown | null;
        try {
          publicBundleValue = await publicReader.call(repository, tokenHash);
        } catch {
          return { status: 'temporarily_unavailable' };
        }
        if (!publicBundleValue) return { status: 'unrecognized' };

        const publicBundle = parseRegisteredPublicBundle(publicBundleValue);
        if (!publicBundle) return { status: 'temporarily_unavailable' };

        let trustRegistry: OfficialBulletinTrustRegistry;
        try {
          trustRegistry = dependencies.trustRegistry
            ?? loadOfficialBulletinTrustRegistry(environment);
        } catch {
          return { status: 'temporarily_unavailable' };
        }

        try {
          const signatureResult = trustRegistry.verifyManifest(
            publicBundle.manifest,
            publicBundle.signature,
          );
          if (!signatureResult.valid || signatureResult.keyId !== publicBundle.keyId) {
            return { status: 'temporarily_unavailable' };
          }
        } catch (error) {
          if (
            error instanceof OfficialBulletinKeyringError
            && error.code === 'UNKNOWN_KEY_ID'
          ) {
            return { status: 'unrecognized' };
          }
          return { status: 'temporarily_unavailable' };
        }

        if (
          !verifyOfficialBulletinSnapshotIntegrity(
            publicBundle.snapshot,
            publicBundle.snapshotSha256,
            publicBundle.canonicalizationVersion,
          )
        ) {
          return { status: 'temporarily_unavailable' };
        }

        let snapshot: OfficialBulletinSnapshotV1;
        try {
          snapshot = validateOfficialBulletinSnapshotV1(publicBundle.snapshot);
        } catch {
          return { status: 'temporarily_unavailable' };
        }
        if (
          publicBundle.snapshotSchemaVersion !== OFFICIAL_BULLETIN_SNAPSHOT_SCHEMA_VERSION
          || snapshot.snapshotSchemaVersion !== publicBundle.snapshotSchemaVersion
          || snapshot.schoolId !== publicBundle.manifest.schoolId
          || snapshot.pdf.studentId !== publicBundle.manifest.studentId
          || snapshot.pdf.schoolYearId !== publicBundle.manifest.academicYearId
          || snapshot.pdf.termId !== publicBundle.manifest.termId
          || (
            publicBundle.sourceBulletinId !== null
            && snapshot.pdf.id !== publicBundle.sourceBulletinId
          )
        ) {
          return { status: 'temporarily_unavailable' };
        }

        const projected = validatePublicSnapshotProjection(projectOfficialBulletinSnapshotV1({
          snapshot,
          snapshotSchemaVersion: publicBundle.snapshotSchemaVersion,
        }));
        if (!projected) return { status: 'temporarily_unavailable' };

        const status = publicBundle.targetStatus === 'first_issuance_succeeded'
          ? 'valid'
          : publicBundle.targetStatus;
        return publicResult(status, publicBundle.officialNumber, publicBundle.versionNumber, projected);
      }

      const legacyReader = repository.findByVerificationTokenHash;
      if (!legacyReader || !dependencies.archive || !dependencies.publicSnapshotProjector) {
        return { status: 'temporarily_unavailable' };
      }
      let bundle: OfficialBulletinVerificationBundle | null;
      try {
        bundle = await legacyReader.call(repository, tokenHash);
      } catch {
        return { status: 'temporarily_unavailable' };
      }
      if (!bundle) return { status: 'unrecognized' };

      let trustRegistry: OfficialBulletinTrustRegistry;
      try {
        trustRegistry = dependencies.trustRegistry
          ?? loadOfficialBulletinTrustRegistry(environment);
      } catch {
        return { status: 'temporarily_unavailable' };
      }

      let verified: ReturnType<typeof verifyVersionChain>;
      try {
        verified = verifyVersionChain(bundle, tokenHash, trustRegistry);
      } catch (error) {
        if (
          error instanceof OfficialBulletinKeyringError
          && error.code === 'UNKNOWN_KEY_ID'
        ) {
          return { status: 'unrecognized' };
        }
        return { status: 'temporarily_unavailable' };
      }
      if (!verified) return { status: 'unrecognized' };

      const version = verified.target;
      const state = verified.history.states.get(version.id);
      if (state !== 'issued' && state !== 'replaced' && state !== 'revoked') {
        return { status: 'unrecognized' };
      }

      const firstIssuance = verified.history.firstIssuanceByVersion.get(version.id);
      if (!firstIssuance && state === 'revoked') return { status: 'revoked' };
      if (!firstIssuance) return { status: 'unrecognized' };

      try {
        if (!await verifyArchivedFirstIssuance(
          dependencies.archive,
          bundle.identity,
          version,
          firstIssuance,
        )) {
          return { status: 'temporarily_unavailable' };
        }
      } catch {
        return { status: 'temporarily_unavailable' };
      }

      let projected: OfficialBulletinPublicSnapshotFields | null;
      try {
        projected = validatePublicSnapshotProjection(
          dependencies.publicSnapshotProjector.project({
            snapshot: version.snapshot,
            snapshotSchemaVersion: version.snapshotSchemaVersion,
          }),
        );
      } catch {
        return { status: 'temporarily_unavailable' };
      }
      if (!projected) return { status: 'temporarily_unavailable' };

      return publicResult(
        state === 'issued' ? 'valid' : state,
        bundle.identity.officialNumber,
        version.versionNumber,
        projected,
      );
    },
  };
}
