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
import type { BulletinPdfData } from './bulletinPdfApi.ts';
import { loadOfficialBulletinSnapshotRenderResources } from './bulletinPdfApi.ts';
import type {
  OfficialBulletinIssuanceRegistry,
  OfficialBulletinPublicationRegistry,
  OfficialBulletinRectificationService,
  RectifyOfficialBulletinInput,
} from './officialBulletinIssuanceService.ts';
import type { OfficialBulletinArchiveIdentity } from './officialBulletinArchiveService.ts';
import type { OfficialBulletinIssuanceRecord } from './officialBulletinFoundation.ts';
import { createOfficialBulletinAcademicFingerprintV2 } from './officialBulletinSnapshotV1.ts';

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

function schoolAdminRequest(schoolId: number): AuthRequest {
  const user = superAdminRequest().user!;
  return {
    user: {
      ...user,
      role: 'school_admin',
      schoolId,
      accessContext: {
        kind: 'local',
        identity: { userId: user.id },
        active: { schoolId, role: 'school_admin' },
        membershipId: 3,
      } as never,
    },
  } as unknown as AuthRequest;
}

const automaticIdempotencyKey = 'b6dbb8b2-9eb3-4ee2-86f0-c55151dd9f6b';
const reservedPreparationId = 'c6dbb8b2-9eb3-4ee2-86f0-c55151dd9f6b';
const reservedVersionId = 901;

function automaticIssuanceSource(): BulletinPdfData {
  return {
    id: 41,
    schoolId: 5,
    studentId: 12,
    studentName: 'Test Student',
    studentGender: null,
    studentStatus: null,
    classId: 6,
    className: '6e A',
    classStudentCount: 1,
    schoolName: 'Test School',
    school: { name: 'Test School', officialName: 'Test School' },
    schoolYearId: 3,
    schoolYearName: '2025-2026',
    termId: 2,
    termName: 'Trimestre 1',
    average: 12,
    totalPoints: 12,
    totalCoefficients: 1,
    rank: 1,
    mention: null,
    appreciation: null,
    absences: 0,
    retards: 0,
    generatedAt: null,
    lines: [],
  };
}

function hostedAutomaticIssuanceEnvironment() {
  return {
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
  };
}

function automaticIssuanceHistory(
  preparations: Array<Record<string, unknown>>,
  versions: Array<Record<string, unknown>> = [],
) {
  return {
    identity: {
      school_id: 5,
      student_id: 12,
      academic_year_id: 3,
      term_id: 2,
    },
    preparations,
    issuances: [],
    versions,
    events: [],
  };
}

function automaticPreparationRecord(
  state: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    preparationId: reservedPreparationId,
    preparationKey: automaticIdempotencyKey,
    requestSha256: createOfficialBulletinAcademicFingerprintV2(automaticIssuanceSource()),
    versionId: reservedVersionId,
    state,
    ...overrides,
  };
}

function createAutomaticIssuanceHarness(input: {
  readonly history: unknown;
  readonly reservation?: unknown;
  readonly request?: AuthRequest;
  readonly source?: BulletinPdfData;
}) {
  const source = input.source ?? automaticIssuanceSource();
  const digest = createOfficialBulletinAcademicFingerprintV2(source);
  const readHistory = vi.fn(async () => input.history);
  const readPreparationRecovery = vi.fn(async () => null);
  const readIssuanceRecovery = vi.fn(async () => null);
  const reserveAutomaticOperation = vi.fn(async (
    _reservationInput: Parameters<
      OfficialBulletinPublicationRegistry['reserveAutomaticOperation']
    >[0],
  ) => input.reservation ?? ({
    decision: 'recovered_preparation',
    preparationId: reservedPreparationId,
    issuanceId: null,
    officialBulletinId: 501,
    officialNumber: 'ETB-000000501',
    versionId: reservedVersionId,
    versionNumber: 1,
    copyKind: 'first',
    copyNumber: 1,
    operationState: 'reserved',
    replayed: true,
  }));
  const reservePreparation = vi.fn();
  const loadVersionContext = vi.fn(async () => {
    throw new Error('Version context should not be read in this test.');
  });
  const dataProviderGetById = vi.fn(async () => source);
  const renderResourceLoader = vi.fn(async (data: BulletinPdfData) => (
    loadOfficialBulletinSnapshotRenderResources(data)
  ));
  const orchestrator = createOfficialBulletinSecureIssuanceOrchestrator({
    issuanceRegistry: { loadVersionContext } as never,
    publicationRegistry: {
      readHistory,
      readPreparationRecovery,
      readIssuanceRecovery,
      reserveAutomaticOperation,
      reservePreparation,
    } as never,
    encryptedArchive: {} as never,
    dataProvider: { getById: dataProviderGetById } as never,
    renderResourceLoader,
    environment: hostedAutomaticIssuanceEnvironment(),
    assertionKeyring: {
      createV2: vi.fn(() => ({ encoded: 'test-assertion' })),
    } as never,
    keyring: {} as never,
    qrTokenCipher: {} as never,
  });

  return {
    digest,
    source,
    orchestrator,
    readHistory,
    reserveAutomaticOperation,
    reservePreparation,
    loadVersionContext,
    dataProviderGetById,
    renderResourceLoader,
    request: input.request ?? superAdminRequest(),
  };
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
  it('returns only archive-presence indicators for a scoped preparation recovery check', async () => {
    const preparationId = '71a66e28-cc05-4b16-aa14-4f4eba7c7783';
    const readHistory = vi.fn(async () => ({
      preparations: [{
        preparationId,
        preparationKey: 'recovery-key',
        requestSha256: 'a'.repeat(64),
      }],
    }));
    const readPreparation = vi.fn(async () => ({
      preparation: {
        preparationId,
        schoolId: 21,
        studentId: 889,
        academicYearId: 2,
        termId: 9,
        state: 'reserved',
      },
      renderNonceReservations: [{ encryptionKeyId: 'hidden', nonce: 'hidden' }],
      renderArchiveCommitment: { storageKey: 'must-not-leak' },
      renderArchiveProof: { ciphertextSha256: 'must-not-leak' },
    }));
    const app = express();
    const verifyForTest: RequestHandler = (req, _res, next) => {
      (req as AuthRequest).user = superAdminRequest().user;
      next();
    };
    registerOfficialBulletinSecureIssuanceRoutes(
      app,
      {
        orchestrator: null,
        recoveryReader: { readHistory, readPreparation } as never,
        encryptedArchive: null,
      },
      { verifyMiddleware: verifyForTest },
    );

    const response = await request(app)
      .get(`/api/official-bulletins/preparations/${preparationId}/recovery-status?schoolId=21&studentId=889&academicYearId=2&termId=9`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      state: 'reserved',
      renderArchiveCommitted: true,
      renderArchiveProofRecorded: true,
      renderNonceReservationCount: 1,
    });
    expect(JSON.stringify(response.body)).not.toContain('must-not-leak');
    expect(readPreparation).toHaveBeenCalledWith(expect.objectContaining({
      targetSchoolId: 21,
      studentId: 889,
      academicYearId: 2,
      termId: 9,
      preparationId,
      preparationKey: 'recovery-key',
      requestSha256: 'a'.repeat(64),
    }));
  });

  it('refuses preparation abandonment by a School Admin before invoking the audited closure', async () => {
    const closePreparation = vi.fn(async () => {});
    const app = express();
    app.use(express.json());
    const verifyForTest: RequestHandler = (req, _res, next) => {
      (req as AuthRequest).user = schoolAdminRequest(21).user;
      next();
    };
    registerOfficialBulletinSecureIssuanceRoutes(
      app,
      {
        orchestrator: null,
        recoveryReader: { closePreparation } as never,
        encryptedArchive: null,
      },
      { verifyMiddleware: verifyForTest },
    );

    const response = await request(app)
      .post(`/api/official-bulletins/preparations/${reservedPreparationId}/abandon`)
      .send({
        targetSchoolId: 21,
        studentId: 889,
        academicYearId: 2,
        termId: 9,
        reasonCode: 'SOURCE_DATA_INVALID',
      });

    expect(response.status).toBe(403);
    expect(closePreparation).not.toHaveBeenCalled();
  });

  it('rejects recovery status returned for a different school identity', async () => {
    const preparationId = '71a66e28-cc05-4b16-aa14-4f4eba7c7783';
    const readPreparation = vi.fn(async () => ({
      preparation: {
        preparationId,
        schoolId: 21,
        studentId: 889,
        academicYearId: 2,
        termId: 9,
        state: 'reserved',
      },
      renderNonceReservations: [],
      renderArchiveCommitment: null,
      renderArchiveProof: null,
    }));
    const app = express();
    app.use(express.json());
    const verifyForTest: RequestHandler = (req, _res, next) => {
      (req as AuthRequest).user = superAdminRequest().user;
      next();
    };
    registerOfficialBulletinSecureIssuanceRoutes(
      app,
      {
        orchestrator: null,
        recoveryReader: {
          readHistory: async () => ({
            preparations: [{
              preparationId,
              preparationKey: 'recovery-key',
              requestSha256: 'a'.repeat(64),
            }],
          }),
          readPreparation,
        } as never,
        encryptedArchive: null,
      },
      { verifyMiddleware: verifyForTest },
    );

    const response = await request(app)
      .get(`/api/official-bulletins/preparations/${preparationId}/recovery-status?schoolId=22&studentId=889&academicYearId=2&termId=9`);

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('OFFICIAL_BULLETIN_SCOPE_MISMATCH');
    expect(readPreparation).toHaveBeenCalledTimes(1);
  });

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
      OFFICIAL_BULLETIN_LOCAL_ISSUANCE_ENABLED: 'false',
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

  it('resumes a reserved preparation without reading its not-yet-created version', async () => {
    const harness = createAutomaticIssuanceHarness({
      history: automaticIssuanceHistory([
        automaticPreparationRecord('reserved'),
      ]),
    });
    const resumeReached = new Error('Stop after verifying the resume handoff.');
    const issueFirst = vi.spyOn(harness.orchestrator, 'issueFirst')
      .mockRejectedValue(resumeReached);

    await expect(harness.orchestrator.issueAutomatically({
      request: harness.request,
      targetSchoolId: 5,
      studentId: 12,
      academicYearId: 3,
      termId: 2,
      sourceBulletinId: 41,
      idempotencyKey: automaticIdempotencyKey,
    })).rejects.toBe(resumeReached);

    expect(harness.loadVersionContext).not.toHaveBeenCalled();
    expect(harness.reserveAutomaticOperation).toHaveBeenCalledTimes(1);
    expect(harness.reserveAutomaticOperation.mock.calls[0]?.[0]).toMatchObject({
      idempotencyKey: automaticIdempotencyKey,
      requestSha256: harness.digest,
    });
    expect(harness.reservePreparation).not.toHaveBeenCalled();
    expect(issueFirst).toHaveBeenCalledTimes(1);
    expect(issueFirst.mock.calls[0]?.[0]).toMatchObject({
      sourceBulletinId: 41,
      automaticRequestSha256: harness.digest,
      idempotencyKey: automaticIdempotencyKey,
      resume: { preparationId: reservedPreparationId },
    });
  });

  it('refuses to resume when the source no longer matches the reserved academic fingerprint', async () => {
    const harness = createAutomaticIssuanceHarness({
      history: automaticIssuanceHistory([
        automaticPreparationRecord('reserved', {
          requestSha256: '0'.repeat(64),
        }),
      ]),
    });

    await expect(harness.orchestrator.issueAutomatically({
      request: harness.request,
      targetSchoolId: 5,
      studentId: 12,
      academicYearId: 3,
      termId: 2,
      sourceBulletinId: 41,
      idempotencyKey: automaticIdempotencyKey,
    })).rejects.toMatchObject({ code: 'OFFICIAL_BULLETIN_SOURCE_MISMATCH' });

    expect(harness.loadVersionContext).not.toHaveBeenCalled();
    expect(harness.reserveAutomaticOperation).not.toHaveBeenCalled();
    expect(harness.reservePreparation).not.toHaveBeenCalled();
  });

  it('refuses an incompatible idempotency key before reserving or reading a version', async () => {
    const harness = createAutomaticIssuanceHarness({
      history: automaticIssuanceHistory([
        automaticPreparationRecord('reserved', {
          preparationKey: 'b6dbb8b2-9eb3-4ee2-86f0-c55151dd9f6c',
        }),
      ]),
    });

    await expect(harness.orchestrator.issueAutomatically({
      request: harness.request,
      targetSchoolId: 5,
      studentId: 12,
      academicYearId: 3,
      termId: 2,
      sourceBulletinId: 41,
      idempotencyKey: automaticIdempotencyKey,
    })).rejects.toMatchObject({
      code: 'OFFICIAL_BULLETIN_OPERATION_IN_PROGRESS',
      status: 409,
    });

    expect(harness.loadVersionContext).not.toHaveBeenCalled();
    expect(harness.dataProviderGetById).not.toHaveBeenCalled();
    expect(harness.reserveAutomaticOperation).not.toHaveBeenCalled();
  });

  it('rejects a school-admin context outside the requested school before reading history', async () => {
    const harness = createAutomaticIssuanceHarness({
      history: automaticIssuanceHistory([
        automaticPreparationRecord('reserved'),
      ]),
      request: schoolAdminRequest(6),
    });

    await expect(harness.orchestrator.issueAutomatically({
      request: harness.request,
      targetSchoolId: 5,
      studentId: 12,
      academicYearId: 3,
      termId: 2,
      sourceBulletinId: 41,
      idempotencyKey: automaticIdempotencyKey,
    })).rejects.toMatchObject({ code: 'OFFICIAL_BULLETIN_ACTION_FORBIDDEN' });

    expect(harness.readHistory).not.toHaveBeenCalled();
    expect(harness.loadVersionContext).not.toHaveBeenCalled();
    expect(harness.reserveAutomaticOperation).not.toHaveBeenCalled();
  });

  it.each(['prepared', 'published', 'completed'])(
    'still reads the materialized version for a %s preparation',
    async (state) => {
      const harness = createAutomaticIssuanceHarness({
        history: automaticIssuanceHistory([
          automaticPreparationRecord(state),
        ]),
      });

      await expect(harness.orchestrator.issueAutomatically({
        request: harness.request,
        targetSchoolId: 5,
        studentId: 12,
        academicYearId: 3,
        termId: 2,
        sourceBulletinId: 41,
        idempotencyKey: automaticIdempotencyKey,
      })).rejects.toThrow('Version context should not be read in this test.');

      expect(harness.loadVersionContext).toHaveBeenCalledWith(reservedVersionId, 'test-assertion');
      expect(harness.reserveAutomaticOperation).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['reserved without an allocated version ID', 'reserved', { versionId: null }],
    ['an unsupported state', 'preparing', {}],
  ])('refuses an incoherent preparation state: %s', async (_label, state, overrides) => {
    const harness = createAutomaticIssuanceHarness({
      history: automaticIssuanceHistory([
        automaticPreparationRecord(state, overrides),
      ]),
    });

    await expect(harness.orchestrator.issueAutomatically({
      request: harness.request,
      targetSchoolId: 5,
      studentId: 12,
      academicYearId: 3,
      termId: 2,
      sourceBulletinId: 41,
      idempotencyKey: automaticIdempotencyKey,
    })).rejects.toMatchObject({ code: 'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT' });

    expect(harness.loadVersionContext).not.toHaveBeenCalled();
    expect(harness.reserveAutomaticOperation).not.toHaveBeenCalled();
  });

  it('refuses a reserved preparation whose version is already present in history', async () => {
    const harness = createAutomaticIssuanceHarness({
      history: automaticIssuanceHistory(
        [automaticPreparationRecord('reserved')],
        [{ id: reservedVersionId, version_number: 1 }],
      ),
    });

    await expect(harness.orchestrator.issueAutomatically({
      request: harness.request,
      targetSchoolId: 5,
      studentId: 12,
      academicYearId: 3,
      termId: 2,
      sourceBulletinId: 41,
      idempotencyKey: automaticIdempotencyKey,
    })).rejects.toMatchObject({ code: 'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT' });

    expect(harness.loadVersionContext).not.toHaveBeenCalled();
    expect(harness.reserveAutomaticOperation).not.toHaveBeenCalled();
  });

  it.each([
    ['preparation', { preparationId: 'd6dbb8b2-9eb3-4ee2-86f0-c55151dd9f6b' }],
    ['version', { versionId: reservedVersionId + 1 }],
  ])('refuses a recovered reservation whose %s ID changed', async (_label, changedId) => {
    const harness = createAutomaticIssuanceHarness({
      history: automaticIssuanceHistory([
        automaticPreparationRecord('reserved'),
      ]),
      reservation: {
        decision: 'recovered_preparation',
        preparationId: reservedPreparationId,
        issuanceId: null,
        officialBulletinId: 501,
        officialNumber: 'ETB-000000501',
        versionId: reservedVersionId,
        versionNumber: 1,
        copyKind: 'first',
        copyNumber: 1,
        operationState: 'reserved',
        replayed: true,
        ...changedId,
      },
    });
    const issueFirst = vi.spyOn(harness.orchestrator, 'issueFirst');

    await expect(harness.orchestrator.issueAutomatically({
      request: harness.request,
      targetSchoolId: 5,
      studentId: 12,
      academicYearId: 3,
      termId: 2,
      sourceBulletinId: 41,
      idempotencyKey: automaticIdempotencyKey,
    })).rejects.toMatchObject({ code: 'OFFICIAL_BULLETIN_REGISTRY_INCONSISTENT' });

    expect(harness.loadVersionContext).not.toHaveBeenCalled();
    expect(harness.reservePreparation).not.toHaveBeenCalled();
    expect(issueFirst).not.toHaveBeenCalled();
  });

  it('keeps the normal first-issuance path when no preparation exists', async () => {
    const newPreparationId = 'd6dbb8b2-9eb3-4ee2-86f0-c55151dd9f6b';
    const harness = createAutomaticIssuanceHarness({
      history: automaticIssuanceHistory([]),
      reservation: {
        decision: 'first_issuance_reserved',
        preparationId: newPreparationId,
        issuanceId: null,
        officialBulletinId: 501,
        officialNumber: 'ETB-000000501',
        versionId: reservedVersionId,
        versionNumber: 1,
        copyKind: 'first',
        copyNumber: 1,
        operationState: 'reserved',
        replayed: false,
      },
    });
    const resumeReached = new Error('Stop after verifying the first-issuance handoff.');
    const issueFirst = vi.spyOn(harness.orchestrator, 'issueFirst')
      .mockRejectedValue(resumeReached);

    await expect(harness.orchestrator.issueAutomatically({
      request: harness.request,
      targetSchoolId: 5,
      studentId: 12,
      academicYearId: 3,
      termId: 2,
      sourceBulletinId: 41,
      idempotencyKey: automaticIdempotencyKey,
    })).rejects.toBe(resumeReached);

    expect(harness.loadVersionContext).not.toHaveBeenCalled();
    expect(issueFirst.mock.calls[0]?.[0]).toMatchObject({
      sourceBulletinId: 41,
      automaticRequestSha256: harness.digest,
      idempotencyKey: automaticIdempotencyKey,
      resume: { preparationId: newPreparationId },
    });
    expect(harness.reservePreparation).not.toHaveBeenCalled();
  });

  it('rejects a bulletin without a calculable overall average before reserving any official operation', async () => {
    const source = {
      ...automaticIssuanceSource(),
      average: null,
      totalPoints: 0,
      totalCoefficients: 0,
    };
    const harness = createAutomaticIssuanceHarness({
      history: automaticIssuanceHistory([]),
      source,
    });

    await expect(harness.orchestrator.issueAutomatically({
      request: harness.request,
      targetSchoolId: 5,
      studentId: 12,
      academicYearId: 3,
      termId: 2,
      sourceBulletinId: 41,
      idempotencyKey: automaticIdempotencyKey,
    })).rejects.toMatchObject({
      code: 'OFFICIAL_BULLETIN_SNAPSHOT_INVALID',
      status: 422,
      producerCode: 'INVALID_PDF_VALUE',
      producerPath: '$.pdf.average',
      message: 'La moyenne générale ne peut pas être calculée. Vérifiez les notes retenues avant l’émission officielle.',
    });

    expect(harness.renderResourceLoader).toHaveBeenCalledOnce();
    expect(harness.reserveAutomaticOperation).not.toHaveBeenCalled();
    expect(harness.reservePreparation).not.toHaveBeenCalled();
  });

  it('allows a corrected generation with the same idempotency key after prevalidation rejected without a reservation', async () => {
    const invalidSource = {
      ...automaticIssuanceSource(),
      average: null,
      totalPoints: 0,
      totalCoefficients: 0,
    };
    const validSource = automaticIssuanceSource();
    const harness = createAutomaticIssuanceHarness({
      history: automaticIssuanceHistory([]),
    });
    vi.mocked(harness.dataProviderGetById)
      .mockResolvedValueOnce(invalidSource)
      .mockResolvedValueOnce(validSource);
    const handoff = new Error('Stop after the corrected request reservation handoff.');
    const issueFirst = vi.spyOn(harness.orchestrator, 'issueFirst').mockRejectedValue(handoff);
    const request = {
      request: harness.request,
      targetSchoolId: 5,
      studentId: 12,
      academicYearId: 3,
      termId: 2,
      sourceBulletinId: 41,
      idempotencyKey: automaticIdempotencyKey,
    };

    await expect(harness.orchestrator.issueAutomatically(request)).rejects.toMatchObject({
      code: 'OFFICIAL_BULLETIN_SNAPSHOT_INVALID',
      producerPath: '$.pdf.average',
    });
    expect(harness.reserveAutomaticOperation).not.toHaveBeenCalled();

    await expect(harness.orchestrator.issueAutomatically(request)).rejects.toBe(handoff);
    expect(harness.reserveAutomaticOperation).toHaveBeenCalledOnce();
    expect(issueFirst).toHaveBeenCalledOnce();
  });

  it('prevalidates the overall average but permits a subject without a mark when the bulletin remains valid', async () => {
    const source = {
      ...automaticIssuanceSource(),
      average: 12,
      totalPoints: 12,
      totalCoefficients: 1,
      lines: [
        {
          id: 1,
          bulletinId: 41,
          subjectId: 1,
          subjectName: 'Mathématiques',
          coefficient: 1,
          average: 12,
          rank: 1,
          teacherName: null,
          teacherLastName: null,
          teacherFirstNames: null,
          interrogation: null,
          devoir: null,
          composition: null,
          classAverage: null,
          teacherComment: null,
        },
        {
          id: 2,
          bulletinId: 41,
          subjectId: 2,
          subjectName: 'Histoire',
          coefficient: null,
          average: null,
          rank: null,
          teacherName: null,
          teacherLastName: null,
          teacherFirstNames: null,
          interrogation: null,
          devoir: null,
          composition: null,
          classAverage: null,
          teacherComment: null,
        },
      ],
      subjectGroups: [{ subjectTypeId: null, subjectTypeName: 'Matières générales', sortOrder: 0, lines: [] }],
    } satisfies BulletinPdfData;
    source.subjectGroups[0].lines = source.lines;
    const harness = createAutomaticIssuanceHarness({ history: automaticIssuanceHistory([]), source });
    const handoff = new Error('Stop after the prevalidated reservation handoff.');
    const issueFirst = vi.spyOn(harness.orchestrator, 'issueFirst').mockRejectedValue(handoff);

    await expect(harness.orchestrator.issueAutomatically({
      request: harness.request,
      targetSchoolId: 5,
      studentId: 12,
      academicYearId: 3,
      termId: 2,
      sourceBulletinId: 41,
      idempotencyKey: automaticIdempotencyKey,
    })).rejects.toBe(handoff);

    expect(harness.reserveAutomaticOperation).toHaveBeenCalledOnce();
    expect(issueFirst).toHaveBeenCalledOnce();
    expect(issueFirst.mock.calls[0]?.[0].prevalidatedRenderResources).toBeDefined();
  });

  it('does not read a version for an abandoned preparation', async () => {
    const harness = createAutomaticIssuanceHarness({
      history: automaticIssuanceHistory([
        automaticPreparationRecord('abandoned'),
      ]),
      reservation: {
        decision: 'operation_abandoned',
        preparationId: reservedPreparationId,
        issuanceId: null,
        officialBulletinId: 501,
        officialNumber: 'ETB-000000501',
        versionId: reservedVersionId,
        versionNumber: 1,
        copyKind: 'first',
        copyNumber: 1,
        operationState: 'abandoned',
        replayed: true,
      },
    });

    await expect(harness.orchestrator.issueAutomatically({
      request: harness.request,
      targetSchoolId: 5,
      studentId: 12,
      academicYearId: 3,
      termId: 2,
      sourceBulletinId: 41,
      idempotencyKey: automaticIdempotencyKey,
    })).rejects.toMatchObject({ code: 'OFFICIAL_BULLETIN_OPERATION_ABANDONED' });

    expect(harness.loadVersionContext).not.toHaveBeenCalled();
    expect(harness.dataProviderGetById).toHaveBeenCalledTimes(1);
    expect(harness.reserveAutomaticOperation).toHaveBeenCalledTimes(1);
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
