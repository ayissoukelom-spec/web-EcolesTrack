import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthRequest } from '../middleware/auth.ts';
import {
  createOfficialBulletinSecureIssuanceOrchestrator,
  createOfficialBulletinRectificationService,
  mergeOfficialBulletinPdfBatch,
  OfficialBulletinIssuanceServiceError,
  recoverCompletedOfficialBulletinIssuance,
  registerOfficialBulletinRectificationRoute,
  registerOfficialBulletinSecureIssuanceRoutes,
  resolveCompletedOfficialBulletinStatus,
} from './officialBulletinIssuanceService.ts';
import type {
  OfficialBulletinIssuanceRegistry,
  OfficialBulletinRectificationService,
  RectifyOfficialBulletinInput,
} from './officialBulletinIssuanceService.ts';
import type { OfficialBulletinArchiveIdentity } from './officialBulletinArchiveService.ts';
import type { OfficialBulletinIssuanceRecord } from './officialBulletinFoundation.ts';

vi.mock('../db/index.ts', () => ({ db: {} }));

describe('mergeOfficialBulletinPdfBatch', () => {
  it('includes every distinct source PDF in the server-assembled batch', async () => {
    const documents = await Promise.all(Array.from({ length: 13 }, async (_, index) => {
      const source = await PDFDocument.create();
      source.addPage([300 + index, 500 + index]);
      return {
        officialBulletinId: 100 + index,
        plaintext: await source.save(),
      };
    }));

    const merged = await PDFDocument.load(await mergeOfficialBulletinPdfBatch(documents));

    expect(merged.getPageCount()).toBe(13);
    expect(merged.getPages().map((page) => page.getWidth()))
      .toEqual(documents.map((_, index) => 300 + index));
  });

  it('rejects duplicate official bulletin identities instead of returning a partial batch', async () => {
    const source = await PDFDocument.create();
    source.addPage();
    const document = { officialBulletinId: 100, plaintext: await source.save() };

    await expect(mergeOfficialBulletinPdfBatch([document, document]))
      .rejects.toMatchObject({ code: 'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH' });
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function superAdminRequest(): AuthRequest {
  const now = Math.floor(Date.now() / 1000);
  return {
    user: {
      id: 7,
      uid: 'super-admin-7',
      role: 'super_admin',
      schoolId: null,
      accessContext: {
        kind: 'global',
        globalRole: 'super_admin',
        identity: { userId: 7 },
      } as never,
      accessClaims: {
        sub: '7',
        sid: 'session-7',
        cv: 1,
        jti: 'jti-7',
        iat: now,
        exp: now + 60,
        iss: 'ecoletrack-web',
        aud: 'ecoletrack-web-api',
      },
    },
  } as unknown as AuthRequest;
}

function useLocalOfficialBulletinDiagnosticEnvironment(): void {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('SQL_HOST', 'localhost');
  vi.stubEnv('SQL_DB_NAME', 'ecoletrack');
  vi.stubEnv('APP_ENV', 'local');
  vi.stubEnv('DEPLOYMENT_ENV', 'local');
  vi.stubEnv('OFFICIAL_BULLETIN_ARCHIVE_STORAGE', 'local');
  for (const marker of [
    'RENDER',
    'VERCEL',
    'FLY_APP_NAME',
    'DYNO',
    'K_SERVICE',
    'RAILWAY_ENVIRONMENT_NAME',
    'AWS_EXECUTION_ENV',
  ] as const) {
    vi.stubEnv(marker, '');
  }
}

function createFailingOfficialBulletinStatusApp(error: unknown) {
  const app = express();
  const recoveryReader = {
    async readPreparation() {
      return null;
    },
    async readIssuance() {
      throw error;
    },
    async readHistory() {
      return null;
    },
    async closePreparation() {},
  };
  const verifyForTest: RequestHandler = (request, _response, next) => {
    (request as AuthRequest).user = superAdminRequest().user;
    next();
  };
  registerOfficialBulletinSecureIssuanceRoutes(
    app,
    {
      orchestrator: null,
      recoveryReader,
      encryptedArchive: null,
    },
    { verifyMiddleware: verifyForTest },
  );
  return app;
}

describe('official bulletin issuance and rectification', () => {
  it('rejects invalid hosted signing configuration before reading or reserving an operation', async () => {
    const readHistory = vi.fn(async () => null);
    const reserveAutomaticOperation = vi.fn(async () => {
      throw new Error('Reservation must not be reached.');
    });
    const environment = {
      NODE_ENV: 'production',
      APP_ENV: 'staging',
      DEPLOYMENT_ENV: 'staging',
      SQL_HOST: 'ecolestaging-db.internal',
      SQL_DB_NAME: 'ecoletrack_staging_db',
      SQL_USER: 'ecoletrack_web_runtime',
      ECOLETRACK_RESTRICTED_DB_RUNTIME: 'true',
      FILE_STORAGE_PROVIDER: 's3',
      OFFICIAL_BULLETIN_ARCHIVE_STORAGE: 's3',
      S3_BUCKET: 'ecoletrack-staging',
      S3_REGION: 'auto',
      S3_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
      S3_ACCESS_KEY_ID: 'test-access-key',
      S3_SECRET_ACCESS_KEY: 'test-secret-key',
      S3_FORCE_PATH_STYLE: 'true',
      OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED: 'true',
      OFFICIAL_BULLETIN_PUBLIC_VERIFICATION_ENABLED: 'true',
      OFFICIAL_BULLETIN_VERIFICATION_ORIGIN: 'https://staging.example.test',
      OFFICIAL_BULLETIN_ASSERTION_ACTIVE_KEY_ID: 'assertion',
      OFFICIAL_BULLETIN_ASSERTION_KEYS_JSON: JSON.stringify({
        assertion: 'A'.repeat(43),
      }),
      BULLETIN_SIGNING_KEY_ID: 'signing',
      BULLETIN_SIGNING_PRIVATE_KEY_PEM: 'invalid signing key',
      BULLETIN_TRUSTED_PUBLIC_KEYS_JSON: '{}',
      BULLETIN_QR_ENCRYPTION_ACTIVE_KEY_ID: 'qr',
      BULLETIN_QR_ENCRYPTION_KEYS_JSON: JSON.stringify({
        qr: 'A'.repeat(43),
      }),
    };
    const orchestrator = createOfficialBulletinSecureIssuanceOrchestrator({
      issuanceRegistry: {} as never,
      publicationRegistry: {
        readHistory,
        readPreparationRecovery: vi.fn(async () => null),
        readIssuanceRecovery: vi.fn(async () => null),
        reserveAutomaticOperation,
      } as never,
      encryptedArchive: {} as never,
      dataProvider: { getById: vi.fn() } as never,
      environment,
    });

    const diagnosticStages: Array<[string, string | undefined]> = [];
    await expect(orchestrator.issueAutomatically({
      request: superAdminRequest(),
      targetSchoolId: 5,
      studentId: 12,
      academicYearId: 3,
      termId: 2,
      sourceBulletinId: 41,
      idempotencyKey: 'b6dbb8b2-9eb3-4ee2-86f0-c55151dd9f6b',
    }, (stage, substage) => diagnosticStages.push([stage, substage]))).rejects.toThrow();

    expect(diagnosticStages).toEqual([['authorization', undefined]]);
    expect(readHistory).not.toHaveBeenCalled();
    expect(reserveAutomaticOperation).not.toHaveBeenCalled();
  });

  it('reports hosted automatic issuance as available only with its complete runtime configuration', async () => {
    for (const [name, value] of Object.entries({
      NODE_ENV: 'production',
      APP_ENV: 'staging',
      DEPLOYMENT_ENV: 'staging',
      SQL_HOST: 'ecolestaging-db.internal',
      SQL_DB_NAME: 'ecoletrack_staging_db',
      SQL_USER: 'ecoletrack_web_runtime',
      ECOLETRACK_RESTRICTED_DB_RUNTIME: 'true',
      FILE_STORAGE_PROVIDER: 's3',
      OFFICIAL_BULLETIN_ARCHIVE_STORAGE: 's3',
      S3_BUCKET: 'ecoletrack-staging',
      S3_REGION: 'auto',
      S3_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
      S3_ACCESS_KEY_ID: 'test-access-key',
      S3_SECRET_ACCESS_KEY: 'test-secret-key',
      S3_FORCE_PATH_STYLE: 'true',
      OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED: 'true',
      OFFICIAL_BULLETIN_PUBLIC_VERIFICATION_ENABLED: 'true',
      OFFICIAL_BULLETIN_VERIFICATION_ORIGIN: 'https://staging.example.test',
    })) {
      vi.stubEnv(name, value);
    }

    const app = express();
    const verifyForTest: RequestHandler = (req, _res, next) => {
      (req as AuthRequest).user = superAdminRequest().user;
      next();
    };
    registerOfficialBulletinSecureIssuanceRoutes(
      app,
      {
        orchestrator: {} as never,
        recoveryReader: { readHistory: vi.fn(async () => null) } as never,
        encryptedArchive: {} as never,
      },
      { verifyMiddleware: verifyForTest },
    );

    const availableResponse = await request(app)
      .get('/api/official-bulletins/issuances/availability');
    expect(availableResponse.body).toMatchObject({
      canIssue: true,
      automaticIssuanceEnabled: true,
      verificationEnabled: true,
      issueCode: null,
      duplicateAvailable: true,
    });

    vi.stubEnv('OFFICIAL_BULLETIN_VERIFICATION_ORIGIN', 'http://staging.example.test');
    const invalidConfigurationResponse = await request(app)
      .get('/api/official-bulletins/issuances/availability');
    expect(invalidConfigurationResponse.body).toMatchObject({
      canIssue: false,
      issueCode: 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED',
      duplicateAvailable: false,
      duplicateCode: 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED',
    });
  });

  it('logs safe correlated diagnostics for route failures only in local development', async () => {
    useLocalOfficialBulletinDiagnosticEnvironment();
    const secretMessage = 'PRIVATE_ERROR_MESSAGE_MUST_NOT_BE_LOGGED';
    const idempotencyKey = 'PRIVATE_IDEMPOTENCY_KEY_MUST_NOT_BE_LOGGED';
    const internalError = Object.assign(new Error(secretMessage), {
      code: 'LOCAL_REGISTRY_FAILURE',
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = createFailingOfficialBulletinStatusApp(internalError);
    const response = await request(app)
      .get('/api/official-bulletins/versions/11/issuances/21?schoolId=5&officialBulletinId=8')
      .set('Idempotency-Key', idempotencyKey);

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      error: 'The official bulletin operation is currently unavailable.',
      code: 'OFFICIAL_BULLETIN_OPERATION_UNAVAILABLE',
    });
    expect(response.headers['x-correlation-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(consoleError).toHaveBeenCalledTimes(1);
    const loggedDiagnostic = String(consoleError.mock.calls[0]?.[0]);
    expect(JSON.parse(loggedDiagnostic)).toEqual({
      event: 'official_bulletin_route_error',
      correlationId: response.headers['x-correlation-id'],
      method: 'GET',
      route: '/api/official-bulletins/versions/:versionId/issuances/:issuanceId',
      phase: 'issuance_status_read',
      errorCode: null,
      exceptionCategory: 'Error',
    });
    expect(loggedDiagnostic).not.toContain(secretMessage);
    expect(loggedDiagnostic).not.toContain(idempotencyKey);
    expect(loggedDiagnostic).not.toContain('schoolId');
  });

  it.each([
    ['production runtime', { NODE_ENV: 'production' }],
    ['staging deployment marker', { DEPLOYMENT_ENV: 'staging' }],
  ])('does not emit structured diagnostics for %s', async (_name, environmentChanges) => {
    useLocalOfficialBulletinDiagnosticEnvironment();
    if ('NODE_ENV' in environmentChanges) {
      vi.stubEnv('NODE_ENV', environmentChanges.NODE_ENV);
    }
    if ('DEPLOYMENT_ENV' in environmentChanges) {
      vi.stubEnv('DEPLOYMENT_ENV', environmentChanges.DEPLOYMENT_ENV);
    }
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = createFailingOfficialBulletinStatusApp(new Error('do not log'));
    const response = await request(app)
      .get('/api/official-bulletins/versions/11/issuances/21?schoolId=5&officialBulletinId=8')
      .set('Idempotency-Key', 'test-idempotency-key');

    expect(response.status).toBe(503);
    expect(response.body.code).toBe('OFFICIAL_BULLETIN_OPERATION_UNAVAILABLE');
    expect(response.headers['x-correlation-id']).toBeUndefined();
    expect(consoleError).toHaveBeenCalledWith('Official bulletin API operation failed.');
    expect(consoleError.mock.calls.some(([entry]) => String(entry).includes(
      '"event":"official_bulletin_route_error"',
    ))).toBe(false);
  });

  it('classifies a completed successor as awaiting rectification until its status event exists', () => {
    expect(resolveCompletedOfficialBulletinStatus({
      copyKind: 'first',
      versionNumber: 2,
      versionState: 'published',
    })).toBe('awaiting_rectification');

    expect(resolveCompletedOfficialBulletinStatus({
      copyKind: 'first',
      versionNumber: 2,
      versionState: 'issued',
    })).toBe('valid');

    expect(resolveCompletedOfficialBulletinStatus({
      copyKind: 'first',
      versionNumber: 1,
      versionState: 'published',
    })).toBeNull();
    expect(resolveCompletedOfficialBulletinStatus({
      copyKind: 'first',
      versionNumber: 2,
      versionState: 'replaced',
    })).toBeNull();
  });

  it('recovers a completed successor from the existing archive without rendering or writing another archive', async () => {
    const pdfSha256 = 'a'.repeat(64);
    const archiveIdentity: OfficialBulletinArchiveIdentity = {
      schoolId: 5,
      officialBulletinId: 8,
      officialNumber: 'ETB-000000001',
      versionId: 11,
      versionNumber: 2,
      issuanceId: 21,
      copyNumber: 1,
      copyKind: 'first',
      idempotencyKey: 'idem-successor',
    };
    const issuance: OfficialBulletinIssuanceRecord = {
      id: 21,
      versionId: 11,
      attemptNumber: 1,
      copyNumber: 1,
      copyKind: 'first',
      idempotencyKey: 'idem-successor',
      state: 'completed',
      pdfSha256,
      pdfStorageKey: 'archive-key',
      createdAt: '2025-01-01T00:00:00.000Z',
      completedAt: '2025-01-01T00:01:00.000Z',
      failedAt: null,
      createdByUserId: 7,
    };
    const archive = {
      recoverPdf: vi.fn(async () => ({
        pdfBytes: Buffer.from('existing pdf'),
        attestation: {
          storageKey: 'archive-key',
          sha256: pdfSha256,
          sizeBytes: 11,
          verifiedAt: '2025-01-01T00:02:00.000Z',
          writeDisposition: 'already_present' as const,
          verificationBasis: 'expected_sha256' as const,
        },
      })),
    };

    const result = await recoverCompletedOfficialBulletinIssuance({
      issuance,
      archive,
      archiveIdentity,
      officialStatus: 'awaiting_rectification',
    });

    expect(result).toMatchObject({
      issuance,
      resumed: true,
      officialStatus: 'awaiting_rectification',
    });
    expect(archive.recoverPdf).toHaveBeenCalledWith({
      ...archiveIdentity,
      expectedSha256: pdfSha256,
    });
  });

  it('keeps registry writes disabled and rejects rectification without touching the registry', async () => {
    const registry: Pick<
      OfficialBulletinIssuanceRegistry,
      'loadVersionContext' | 'rectifyIssuance'
    > = {
      loadVersionContext: vi.fn(async () => null),
      rectifyIssuance: vi.fn(async () => undefined),
    };
    const service = createOfficialBulletinRectificationService({ registry });

    await expect(service.rectify({
      request: superAdminRequest(),
      targetSchoolId: 5,
      previousVersionId: 10,
      successorVersionId: 11,
      reason: 'Correction administrative',
    })).rejects.toMatchObject({
      code: 'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED',
    } satisfies Partial<OfficialBulletinIssuanceServiceError>);

    expect(registry.loadVersionContext).not.toHaveBeenCalled();
    expect(registry.rectifyIssuance).not.toHaveBeenCalled();
  });

  it('exposes rectification only to the Super Admin role', async () => {
    const rectify = vi.fn(async (_input: RectifyOfficialBulletinInput) => undefined);
    const service: OfficialBulletinRectificationService = { rectify };
    const app = express();
    app.use(express.json());
    const verifyForTest: RequestHandler = (req, _res, next) => {
      (req as AuthRequest).user = {
        uid: 'test-user',
        role: req.header('x-test-role') ?? '',
      };
      next();
    };
    registerOfficialBulletinRectificationRoute(app, service, {
      verifyMiddleware: verifyForTest,
    });

    const body = {
      previousVersionId: 10,
      targetSchoolId: 5,
      reason: 'Correction administrative',
    };
    const schoolAdminResponse = await request(app)
      .post('/api/official-bulletins/versions/11/rectify')
      .set('x-test-role', 'school_admin')
      .send(body);
    expect(schoolAdminResponse.status).toBe(403);
    expect(rectify).not.toHaveBeenCalled();

    const superAdminResponse = await request(app)
      .post('/api/official-bulletins/versions/11/rectify')
      .set('x-test-role', 'super_admin')
      .send(body);
    expect(superAdminResponse.status).toBe(200);
    expect(superAdminResponse.body).toMatchObject({
      status: 'rectified',
      successorVersionId: 11,
    });
    expect(rectify).toHaveBeenCalledTimes(1);
    expect(rectify.mock.calls[0]?.[0]).toMatchObject({
      targetSchoolId: 5,
      previousVersionId: 10,
      successorVersionId: 11,
      reason: body.reason,
    });
  });
});
