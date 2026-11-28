import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import {
  createOfficialBulletinVerificationService,
  registerOfficialBulletinVerificationRoute,
} from './officialBulletinVerificationService.ts';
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

describe('official bulletin public verification', () => {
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
