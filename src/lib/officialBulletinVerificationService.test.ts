import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import {
  createOfficialBulletinVerificationService,
  registerOfficialBulletinVerificationRoute,
} from './officialBulletinVerificationService.ts';
import { projectOfficialBulletinSnapshotV1 } from './officialBulletinSnapshotV1.ts';
import {
  OFFICIAL_BULLETIN_CANONICALIZATION_VERSION,
  OFFICIAL_BULLETIN_MANIFEST_DOMAIN,
  createOfficialBulletinSnapshotIntegrity,
} from './officialBulletinFoundation.ts';
import type {
  OfficialBulletinVerificationRepository,
} from './officialBulletinVerificationService.ts';
import type { OfficialBulletinTrustRegistry } from './officialBulletinKeyring.ts';

vi.mock('../db/index.ts', () => ({ db: {} }));

afterEach(() => {
  vi.restoreAllMocks();
});

function createRequest(): Request {
  return { ip: '127.0.0.1' } as Request;
}

function signedSnapshot(rank: number | null, classStudentCount: number) {
  const school = {
    abbreviation: null,
    address: null,
    city: null,
    educationDirection: null,
    email: null,
    logoPath: null,
    ministryName: null,
    motto: null,
    name: 'Lycée Central',
    officialName: null,
    phone: null,
    phone2: null,
    postalBox: null,
    region: null,
  };
  const decimal = { $ecoletrack: 'decimal', value: '12.50' };
  const resource = { sha256: 'a'.repeat(64), sizeBytes: 10 };
  return {
    snapshotSchemaVersion: 1,
    schoolId: 5,
    renderResources: {
      fonts: { regular: resource, bold: resource, boldItalic: resource },
      logo: null,
      template: resource,
    },
    pdf: {
      id: 560,
      studentId: 19,
      studentName: 'Élève Exemple',
      studentMatricule: null,
      studentGender: null,
      studentStatus: null,
      classId: 7,
      className: '3ème',
      classTeacherName: null,
      classTeacherLastName: null,
      classTeacherFirstNames: null,
      classStudentCount,
      schoolName: 'Lycée Central',
      principalName: null,
      principalGender: null,
      schoolHasLycee: null,
      school,
      schoolYearId: 23,
      schoolYearName: '2025-2026',
      termId: 29,
      termName: 'Trimestre 1',
      termStartDate: null,
      termEndDate: null,
      average: decimal,
      totalPoints: decimal,
      totalCoefficients: decimal,
      rank,
      rankLabel: rank === null ? '-' : `${rank}${rank === 1 ? 'er' : 'ème'}`,
      annualAverage: null,
      annualRank: null,
      annualRankLabel: '-',
      promotionThreshold: null,
      promotionDecision: null,
      examMention: null,
      mention: null,
      appreciation: null,
      absences: 0,
      retards: 0,
      classHighestAverage: null,
      classLowestAverage: null,
      classAverage: null,
      generatedAt: '2026-01-01T00:00:00.000Z',
      subjectGroups: [],
      previousPeriodSummaries: [],
    },
  };
}

function registeredPublicBundle(targetStatus: 'first_issuance_succeeded' | 'replaced' | 'revoked') {
  const snapshot = signedSnapshot(3, 45);
  const integrity = createOfficialBulletinSnapshotIntegrity(snapshot);
  const manifest = {
    domain: OFFICIAL_BULLETIN_MANIFEST_DOMAIN,
    manifestVersion: 1,
    canonicalizationVersion: OFFICIAL_BULLETIN_CANONICALIZATION_VERSION,
    signatureAlgorithm: 'Ed25519',
    officialBulletinId: 31,
    officialNumber: 'ETB-000000051',
    versionNumber: 1,
    snapshotSchemaVersion: 1,
    schoolId: 5,
    studentId: 19,
    academicYearId: 23,
    termId: 29,
    snapshotSha256: integrity.snapshotSha256,
    previousManifestSha256: null,
    signedAt: '2026-01-01T00:00:00.000Z',
    keyId: 'test-key',
  } as const;
  return {
    canonicalizationVersion: integrity.canonicalizationVersion,
    keyId: 'test-key',
    manifest,
    officialBulletinId: 31,
    officialNumber: 'ETB-000000051',
    snapshot,
    snapshotSchemaVersion: 1,
    signature: 'mock-signature',
    snapshotSha256: integrity.snapshotSha256,
    sourceBulletinId: 560,
    targetStatus,
    versionNumber: 1,
  };
}

describe('official bulletin public verification', () => {
  it.each(['replaced', 'revoked'] as const)(
    'projects the snapshot rank for an authenticated %s version without changing its status',
    async (targetStatus) => {
      const service = createOfficialBulletinVerificationService({
        abuseGuard: { allow: async () => true },
        repository: {
          async findRegisteredPublicBundleByVerificationTokenHash() {
            return registeredPublicBundle(targetStatus);
          },
        },
        trustRegistry: {
          keyIds: ['test-key'],
          verifyManifest: () => ({ valid: true, keyId: 'test-key' }),
          assertPublicKeyMatches: () => {},
        },
      });
      const token = Buffer.alloc(32, 1).toString('base64url');

      await expect(service.verifyQr(token, createRequest())).resolves.toMatchObject({
        status: targetStatus,
        bulletin: { rank: 3, classStudentCount: 45, status: targetStatus },
      });
    },
  );

  it('does not disclose snapshot rank when the official signature is invalid', async () => {
    const service = createOfficialBulletinVerificationService({
      abuseGuard: { allow: async () => true },
      repository: {
        async findRegisteredPublicBundleByVerificationTokenHash() {
          return registeredPublicBundle('first_issuance_succeeded');
        },
      },
      trustRegistry: {
        keyIds: ['test-key'],
        verifyManifest: () => ({ valid: false, reason: 'invalid_signature' }),
        assertPublicKeyMatches: () => {},
      },
    });
    const token = Buffer.alloc(32, 1).toString('base64url');

    await expect(service.verifyQr(token, createRequest()))
      .resolves.toEqual({ status: 'temporarily_unavailable' });
  });

  it('projects the rank and class size exclusively from the validated snapshot', () => {
    expect(projectOfficialBulletinSnapshotV1({ snapshot: signedSnapshot(3, 45), snapshotSchemaVersion: 1 }))
      .toMatchObject({ rank: 3, classStudentCount: 45 });
    expect(projectOfficialBulletinSnapshotV1({ snapshot: signedSnapshot(null, 45), snapshotSchemaVersion: 1 }))
      .toMatchObject({ rank: null, classStudentCount: 45 });
    expect(projectOfficialBulletinSnapshotV1({ snapshot: signedSnapshot(3, 0), snapshotSchemaVersion: 1 }))
      .toMatchObject({ rank: 3, classStudentCount: null });
  });

  it('returns the recorded rank and class size through the public verification API', async () => {
    const app = express();
    const service = {
      async verifyQr() {
        return {
          status: 'valid' as const,
          bulletin: {
            school: 'Lycée Central',
            student: 'Élève Exemple',
            class: '3ème',
            academicYear: '2025-2026',
            period: 'Trimestre 1',
            generalAverage: '12,50',
            rank: 3,
            classStudentCount: 45,
            promotionDecision: '',
            sanctions: '',
            headAppreciation: '',
            officialNumber: 'ETB-000000051',
            versionNumber: 1,
            status: 'valid' as const,
          },
        };
      },
    };
    registerOfficialBulletinVerificationRoute(app, service);

    const response = await request(app)
      .post('/api/official-bulletins/verify')
      .send({ qrValue: Buffer.alloc(32, 1).toString('base64url') })
      .expect(200);

    expect(response.body.bulletin.rank).toBe(3);
    expect(response.body.bulletin.classStudentCount).toBe(45);
  });

  it('rejects sequential official numbers without querying the registry', async () => {
    const findBundle = vi.fn(async () => null);
    const service = createOfficialBulletinVerificationService({
      abuseGuard: { allow: async () => true },
      repository: {
        findRegisteredPublicBundleByVerificationTokenHash: findBundle,
      } as unknown as OfficialBulletinVerificationRepository,
    });

    await expect(service.verifyQr('ETB-000000051', createRequest()))
      .resolves.toEqual({ status: 'malformed_reference' });
    expect(findBundle).not.toHaveBeenCalled();
  });

  it('fails closed when the snapshot does not match the signed snapshot hash', async () => {
    const manifest = {
      domain: 'ecoletrack.official-bulletin.manifest.v1',
      manifestVersion: 1,
      canonicalizationVersion: 2,
      signatureAlgorithm: 'Ed25519',
      officialBulletinId: 31,
      officialNumber: 'ETB-000000051',
      versionNumber: 1,
      snapshotSchemaVersion: 1,
      schoolId: 5,
      studentId: 19,
      academicYearId: 23,
      termId: 29,
      snapshotSha256: 'a'.repeat(64),
      previousManifestSha256: null,
      signedAt: '2026-01-01T00:00:00.000Z',
      keyId: 'test-key',
    } as const;
    const repository: OfficialBulletinVerificationRepository = {
      async findRegisteredPublicBundleByVerificationTokenHash() {
        return {
          canonicalizationVersion: 2,
          keyId: 'test-key',
          manifest,
          officialBulletinId: 31,
          officialNumber: 'ETB-000000051',
          snapshot: { tampered: true },
          snapshotSchemaVersion: 1,
          signature: 'mock-signature',
          snapshotSha256: 'a'.repeat(64),
          sourceBulletinId: 560,
          targetStatus: 'first_issuance_succeeded',
          versionNumber: 1,
        };
      },
    };
    const trustRegistry: OfficialBulletinTrustRegistry = {
      keyIds: ['test-key'],
      verifyManifest: () => ({ valid: true, keyId: 'test-key' }),
      assertPublicKeyMatches: () => {},
    };
    const service = createOfficialBulletinVerificationService({
      abuseGuard: { allow: async () => true },
      repository,
      trustRegistry,
    });
    const token = Buffer.alloc(32, 1).toString('base64url');

    await expect(service.verifyQr(token, createRequest()))
      .resolves.toEqual({ status: 'temporarily_unavailable' });
  });

  it('sets no-store, no-referrer, and noindex headers on verification responses', async () => {
    const app = express();
    const service = {
      async verifyQr() {
        return { status: 'unrecognized' as const };
      },
    };
    registerOfficialBulletinVerificationRoute(app, service);

    const response = await request(app)
      .get('/api/official-bulletins/verify?token=invalid')
      .expect(404);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['x-robots-tag']).toBe('noindex, nofollow, noarchive');
  });
});
