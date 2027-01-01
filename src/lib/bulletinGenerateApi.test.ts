import express from 'express';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/index.ts';
import { bulletinGenerations, evaluations, schools } from '../db/schema.ts';
import {
  createDbBulletinSnapshotPersistence,
  registerBulletinGenerateRoute,
} from './bulletinSnapshotService.ts';
import { registerBulletinPdfRoute } from './bulletinPdfApi.ts';
import { getSafeOfficialBulletinErrorDiagnostics } from './officialBulletinIssuanceService.ts';

const { mockedDb } = vi.hoisted(() => ({
  mockedDb: {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    transaction: vi.fn(),
  },
}));

vi.mock('../db/index.ts', () => ({
  db: mockedDb,
  withEvaluationGradeLocks: vi.fn((_ids: number[], action: () => Promise<unknown>) => action()),
}));

vi.mock('./studentAccess', () => ({
  default: {
    getAuthorizedStudents: vi.fn(),
  },
  isApprovedClassForSchool: vi.fn(),
}));

let studentAccessMock: any;
let isApprovedClassForSchoolMock: any;
let activeServer: any = null;

type MockSelectResponse = Record<string, unknown>[]
  | ((table: unknown, condition: unknown) => Record<string, unknown>[]);

const mockAutomaticGenerationDatabase = (
  selectRows: MockSelectResponse[],
  transactionSelectRows: any[] = [],
  validSchoolIds?: number[],
) => {
  let generationId = 700;
  const generationRows: any[] = [];
  const generationInserts: any[] = [];
  const selectQueries: Array<{ table: unknown; condition: unknown; numbers: number[] }> = [];
  const transactionEvents: string[] = [];
  let transactionCount = 0;
  const collectQueryValues = (value: any, strings: string[] = [], numbers: number[] = [], seen = new Set<object>()) => {
    if (typeof value === 'string') strings.push(value);
    if (typeof value === 'number') numbers.push(value);
    if (!value || typeof value !== 'object' || seen.has(value)) return { strings, numbers };
    seen.add(value);
    Object.values(value).forEach((nested) => collectQueryValues(nested, strings, numbers, seen));
    return { strings, numbers };
  };
  const selectSpy = vi.spyOn(db, 'select').mockImplementation(() => ({
    from: (table: unknown) => ({
      where: (condition: unknown) => {
        const queryValues = collectQueryValues(condition);
        selectQueries.push({ table, condition, numbers: queryValues.numbers });
        if (table === schools) {
          const id = queryValues.numbers[queryValues.numbers.length - 1];
          return Promise.resolve(
            id != null && (validSchoolIds == null || validSchoolIds.includes(id)) ? [{ id }] : [],
          );
        }
        const next = selectRows.shift();
        return Promise.resolve(typeof next === 'function' ? next(table, condition) : next || []);
      },
    }),
  } as any));
  const insertSpy = vi.spyOn(db, 'insert').mockImplementation((table: any) => ({
    values: (values: any) => {
      generationInserts.push({ table, values });
      return ({
      returning: async () => [{ id: ++generationId, ...values }],
      });
    },
  } as any));
  let transactionTail = Promise.resolve();
  let failNextTransaction = false;
  const transactionSpy = vi.spyOn(db, 'transaction').mockImplementation(async (run: any) => {
    transactionCount += 1;
    let release!: () => void;
    const previous = transactionTail;
    transactionTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      if (failNextTransaction) {
        failNextTransaction = false;
        throw new Error('mock transaction failure');
      }
      return await run({
        execute: async () => {
          transactionEvents.push('advisory-lock');
          return { rows: [{ is_suspended: false }] };
        },
        select: () => ({
          from: (table: unknown) => ({
            where: (condition: any) => {
              const { strings, numbers: numericParams } = collectQueryValues(condition);
              const operationKey = strings.find((value) => /^[a-f0-9]{64}$/.test(value));
              const rows = table === bulletinGenerations
                ? operationKey
                  ? generationRows.filter((row) => row.calculationSnapshot?.officialOperationKey === operationKey)
                  : generationRows.filter((row) => numericParams.includes(row.id))
                : transactionSelectRows;
              return {
                limit: async (count: number) => rows.slice(0, count),
                for: async () => {
                  transactionEvents.push('for-update');
                  return rows.length
                    ? rows
                    : table === bulletinGenerations
                      ? (generationRows[0] ? [generationRows[0]] : [{
                        id: generationId,
                        completedCount: 0,
                        status: 'running',
                      }])
                      : [];
                },
                then: (resolve: any, reject: any) => {
                  transactionEvents.push('select');
                  return Promise.resolve(rows).then(resolve, reject);
                },
              };
            },
          }),
        }),
        update: (table: unknown) => ({
          set: (updates: any) => ({
            where: (condition: any) => ({
              returning: async () => {
                const { numbers: numericParams } = collectQueryValues(condition);
                const row = table === bulletinGenerations
                  ? generationRows.find((candidate) => numericParams.includes(candidate.id))
                    ?? generationRows[0]
                  : undefined;
                if (!row) return [{ id: generationId, ...updates }];
                Object.assign(row, updates);
                return [row];
              },
            }),
          }),
        }),
        insert: (table: unknown) => ({
          values: (values: any) => ({
            returning: async () => {
              transactionEvents.push(table === bulletinGenerations ? 'insert-generation' : 'insert-source');
              const inserted = { id: ++generationId, ...values };
              if (table === bulletinGenerations) generationRows.push(inserted);
              return [inserted];
            },
          }),
        }),
      } as any);
    } finally {
      release();
    }
  });

  const restore = Object.assign(() => {
    selectSpy.mockRestore();
    insertSpy.mockRestore();
    transactionSpy.mockRestore();
  }, {
    generationRows,
    generationInserts,
    selectQueries,
    transactionEvents,
    getTransactionCount: () => transactionCount,
    failNextTransaction: () => {
      failNextTransaction = true;
    },
  });
  return restore;
};

const mockSelectRows = (selectRows: any[]) => vi.spyOn(db, 'select').mockImplementation(() => ({
  from: () => ({ where: () => Promise.resolve(selectRows.shift() || []) }),
} as any));

const resolveTestTerm = async (input: { requestedTermId?: number }) => ({
  term: { id: input.requestedTermId! },
  education: {},
} as any);

afterEach(async () => {
  if (activeServer) {
    await new Promise<void>((resolve) => activeServer.close(() => resolve()));
    activeServer = null;
  }
  vi.unstubAllEnvs();
});

describe('registerBulletinGenerateRoute', () => {
  beforeEach(async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'false');
    const module = await import('./studentAccess');
    studentAccessMock = module.default;
    studentAccessMock.getAuthorizedStudents.mockReset().mockResolvedValue([
      { id: 10, classId: 53, schoolId: 25, firstName: 'Test', lastName: 'Student' },
    ]);
    isApprovedClassForSchoolMock = module.isApprovedClassForSchool;
    isApprovedClassForSchoolMock.mockReset().mockResolvedValue(true);
  });

  it('takes the advisory source lock before lookup and rejects incompatible snapshots without a row lock', async () => {
    const calculationSnapshot = {
      calculationVersion: 1 as const,
      generationId: 701,
      sourceFingerprint: 'a'.repeat(64),
      interrogationBySubject: { 'subject:4': { mode: 'all' as const } },
      candidateEvaluationIdsBySubject: { 'subject:4': [1] },
      retainedEvaluationIdsBySubject: { 'subject:4': [1] },
      evaluations: [],
    };
    const existing = {
      id: 1701,
      studentId: 10,
      classId: 53,
      schoolYearId: 4,
      termId: 2,
      generationId: 701,
      calculationSnapshot: {
        ...calculationSnapshot,
        sourceFingerprint: 'b'.repeat(64),
      },
    };
    const restoreDb = mockAutomaticGenerationDatabase([], [existing]);
    const persistence = createDbBulletinSnapshotPersistence();

    try {
      await expect(persistence.transaction((ctx) => ctx.insertBulletin({
        studentId: 10,
        classId: 53,
        schoolYearId: 4,
        termId: 2,
        termStartDateSnapshot: '2025-01-01',
        termEndDateSnapshot: '2025-03-31',
        unjustifiedAbsencesCount: 0,
        unjustifiedLateArrivalMinutes: 0,
        generationId: 701,
        officialOperationKey: 'c'.repeat(64),
        calculationSnapshot,
        average: 12,
        totalPoints: 12,
        totalCoefficients: 1,
        rank: 1,
        mention: null,
        appreciation: null,
        generatedAt: new Date('2025-03-31T00:00:00.000Z'),
      }))).rejects.toMatchObject({
        code: 'OFFICIAL_BULLETIN_IDEMPOTENCY_CONFLICT',
      });
      expect(restoreDb.transactionEvents).toEqual(['advisory-lock', 'advisory-lock', 'select']);
      expect(restoreDb.getTransactionCount()).toBe(1);
    } finally {
      restoreDb();
    }
  });

  it('returns the verifiable source id for a repeated source insertion', async () => {
    const calculationSnapshot = {
      calculationVersion: 1 as const,
      generationId: 701,
      sourceFingerprint: 'd'.repeat(64),
      interrogationBySubject: { 'subject:4': { mode: 'all' as const } },
      candidateEvaluationIdsBySubject: { 'subject:4': [1] },
      retainedEvaluationIdsBySubject: { 'subject:4': [1] },
      evaluations: [],
    };
    const restoreDb = mockAutomaticGenerationDatabase([], [{
      id: 1702,
      studentId: 10,
      classId: 53,
      schoolYearId: 4,
      termId: 2,
      generationId: 701,
      calculationSnapshot,
    }]);
    const persistence = createDbBulletinSnapshotPersistence();

    try {
      await expect(persistence.transaction((ctx) => ctx.insertBulletin({
        studentId: 10,
        classId: 53,
        schoolYearId: 4,
        termId: 2,
        termStartDateSnapshot: '2025-01-01',
        termEndDateSnapshot: '2025-03-31',
        unjustifiedAbsencesCount: 0,
        unjustifiedLateArrivalMinutes: 0,
        generationId: 701,
        officialOperationKey: 'e'.repeat(64),
        calculationSnapshot,
        average: 12,
        totalPoints: 12,
        totalCoefficients: 1,
        rank: 1,
        mention: null,
        appreciation: null,
        generatedAt: new Date('2025-03-31T00:00:00.000Z'),
      }))).rejects.toMatchObject({
        code: 'OFFICIAL_BULLETIN_SOURCE_ALREADY_EXISTS',
        bulletinId: 1702,
      });
      expect(restoreDb.transactionEvents).toEqual(['advisory-lock', 'advisory-lock', 'select']);
      expect(restoreDb.getTransactionCount()).toBe(1);
    } finally {
      restoreDb();
    }
  });

  it('inserts a new official source after the advisory lock and lookup in the same transaction', async () => {
    const calculationSnapshot = {
      calculationVersion: 1 as const,
      generationId: 701,
      sourceFingerprint: 'f'.repeat(64),
      interrogationBySubject: { 'subject:4': { mode: 'all' as const } },
      candidateEvaluationIdsBySubject: { 'subject:4': [1] },
      retainedEvaluationIdsBySubject: { 'subject:4': [1] },
      evaluations: [],
    };
    const restoreDb = mockAutomaticGenerationDatabase([]);
    const persistence = createDbBulletinSnapshotPersistence();

    try {
      await expect(persistence.transaction((ctx) => ctx.insertBulletin({
        studentId: 10,
        classId: 53,
        schoolYearId: 4,
        termId: 2,
        termStartDateSnapshot: '2025-01-01',
        termEndDateSnapshot: '2025-03-31',
        unjustifiedAbsencesCount: 0,
        unjustifiedLateArrivalMinutes: 0,
        generationId: 701,
        officialOperationKey: 'f'.repeat(64),
        calculationSnapshot,
        average: 12,
        totalPoints: 12,
        totalCoefficients: 1,
        rank: 1,
        mention: null,
        appreciation: null,
        generatedAt: new Date('2025-03-31T00:00:00.000Z'),
      }))).resolves.toMatchObject({ id: 701 });
      expect(restoreDb.transactionEvents).toEqual(['advisory-lock', 'advisory-lock', 'select', 'insert-source']);
      expect(restoreDb.getTransactionCount()).toBe(1);
    } finally {
      restoreDb();
    }
  });

  it('creates a bulletin snapshot via the generate endpoint', async () => {
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
    ]);

    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
      next();
    };

    registerBulletinGenerateRoute(app, {
      resolveActor: async (req) => ({ role: req.user?.role || 'admin', schoolId: req.user?.schoolId ?? null }),
      verifyMiddleware: verifyMiddleware as any,
      resolveAvailableTerm: resolveTestTerm,
      generateHandler: async (studentId, termId, persistence) => ({ id: 777, studentId, termId } as any),
    });

    await new Promise<void>((resolve) => {
      activeServer = app.listen(0, () => resolve());
    });

    const address = activeServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const response = await fetch(`${baseUrl}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2 }),
      });

      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        id: 777,
        studentId: 10,
        termId: 2,
        status: 'completed',
        expectedCount: 1,
        completedCount: 1,
      });
    } finally {
      restoreDb();
    }
  });

  it('uses the shared class approval helper before generating an individual bulletin', async () => {
    const app = express();
    app.use(express.json());

    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
      next();
    };
    const queryResults = [
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: null }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
    ];
    const selectSpy = vi.spyOn(db, 'select').mockImplementation(() => ({
      from: () => ({ where: () => Promise.resolve(queryResults.shift() || []) }),
    } as any));
    const generateHandler = vi.fn();
    isApprovedClassForSchoolMock.mockResolvedValue(false);

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: verifyMiddleware as any,
        generateHandler,
      });

      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2 }),
      });

      expect(response.status).toBe(403);
      expect(isApprovedClassForSchoolMock).toHaveBeenCalledWith(53, 25);
      expect(generateHandler).not.toHaveBeenCalled();
    } finally {
      selectSpy.mockRestore();
    }
  });

  it('refuses an unavailable or incompatible period before generating an individual bulletin', async () => {
    const app = express();
    app.use(express.json());
    const queryResults = [
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: null }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
    ];
    const selectSpy = vi.spyOn(db, 'select').mockImplementation(() => ({
      from: () => ({ where: () => Promise.resolve(queryResults.shift() || []) }),
    } as any));
    const generateHandler = vi.fn();
    isApprovedClassForSchoolMock.mockResolvedValue(true);

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((req: any, _res: any, next: any) => {
          req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
          next();
        }) as any,
        accessMiddleware: ((_req: any, _res: any, next: any) => next()) as any,
        resolveAvailableTerm: async () => ({ error: 'Selected term is not compatible with the class cycle' }),
        generateHandler,
      });

      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2 }),
      });

      expect(response.status).toBe(400);
      expect(generateHandler).not.toHaveBeenCalled();
    } finally {
      selectSpy.mockRestore();
    }
  });

  it('persists the individual bulletin scope version and downloads that bulletin for its school admin', async () => {
    const app = express();
    app.use(express.json());
    const persistedBulletins: any[] = [];
    const downloadedIds: number[] = [];
    const queryResults = [
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: null }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
    ];
    const selectSpy = vi.spyOn(db, 'select').mockImplementation(() => ({
      from: () => ({ where: () => Promise.resolve(queryResults.shift() || []) }),
    } as any));
    const insertSpy = vi.spyOn(db, 'insert').mockImplementation(() => ({
      values: (values: any) => ({
        returning: async () => [{ id: 900, ...values }],
      }),
    } as any));
    const updateSpy = vi.spyOn(db, 'update').mockImplementation(() => ({
      set: () => ({ where: async () => [] }),
    } as any));
    const transactionSpy = vi.spyOn(db, 'transaction').mockImplementation(async (run: any) => run({
      execute: async () => ({ rows: [] }),
      select: () => ({
        from: () => ({
          where: () => ({
            for: async () => [{ id: 900, completedCount: 0, status: 'running' }],
          }),
        }),
      }),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => [{ id: 900, status: 'completed', completedCount: 1 }],
          }),
        }),
      }),
      insert: () => ({
        values: (values: any) => ({
          returning: async () => {
            const bulletin = { id: 501, ...values };
            persistedBulletins.push(bulletin);
            return [bulletin];
          },
        }),
      }),
    } as any));
    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 8, uid: 'school-admin-25', role: 'school_admin', appRole: 'admin', schoolId: 25 };
      next();
    };

    try {
      isApprovedClassForSchoolMock.mockResolvedValue(true);
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 8, role: 'school_admin', schoolId: 25 }),
        verifyMiddleware: verifyMiddleware as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler: async (studentId, termId, persistence, generationId) => {
          const inserted = await persistence.transaction((context) => context.insertBulletin({
            studentId,
            classId: 53,
            schoolYearId: 4,
            termId,
            termStartDateSnapshot: '2025-01-01',
            termEndDateSnapshot: '2025-03-31',
            unjustifiedAbsencesCount: 0,
            unjustifiedLateArrivalMinutes: 0,
            generationId,
            schoolScopeVersion: 1,
            average: 12,
            totalPoints: 12,
            totalCoefficients: 1,
            rank: 1,
            mention: null,
            appreciation: null,
            generatedAt: new Date(),
          }));
          return {
            bulletinId: inserted.id,
            studentId,
            termId,
            average: 12,
            totalPoints: 12,
            totalCoefficients: 1,
            rank: 1,
            mention: null,
            appreciation: null,
            linesCount: 0,
            subjectGroups: [],
          };
        },
      });
      registerBulletinPdfRoute(app, {
        resolveActor: async () => ({ role: 'school_admin', schoolId: 25 }),
        verifyMiddleware: verifyMiddleware as any,
        readOfficialPdfPolicy: async () => 'allow_historical_when_feature_off',
        dataProvider: {
          getById: async (actor, bulletinId) => {
            downloadedIds.push(bulletinId);
            const bulletin = persistedBulletins.find((row) => row.id === bulletinId);
            if (!bulletin) return null;
            if (actor.role === 'school_admin' && bulletin.schoolScopeVersion < 1) return null;
            return {
              id: bulletin.id,
              schoolId: 25,
              studentId: bulletin.studentId,
              schoolYearId: 4,
              termId: bulletin.termId,
            } as any;
          },
        },
        pdfGenerator: async (bulletin) => new TextEncoder().encode(`%PDF-1.4\nBULLETIN:${bulletin.id}`),
      });

      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const baseUrl = `http://127.0.0.1:${port}`;
      const generateResponse = await fetch(`${baseUrl}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2 }),
      });
      const generated = await generateResponse.json();
      const persisted = persistedBulletins.find((bulletin) => bulletin.id === generated.id);
      const pdfResponse = await fetch(`${baseUrl}/api/bulletins/${generated.id}/pdf`);

      expect(generateResponse.status).toBe(201);
      expect(persisted).toMatchObject({ id: 501, schoolScopeVersion: 1 });
      expect(pdfResponse.status).toBe(200);
      expect(pdfResponse.headers.get('content-type')).toContain('application/pdf');
      expect(await pdfResponse.text()).toContain(`BULLETIN:${generated.id}`);
      expect(downloadedIds).toEqual([generated.id]);
    } finally {
      selectSpy.mockRestore();
      insertSpy.mockRestore();
      updateSpy.mockRestore();
      transactionSpy.mockRestore();
    }
  });

  it('returns 400 with a specific code when the student has no current class', async () => {
    const app = express();
    app.use(express.json());
    const selectSpy = mockSelectRows([[{ classId: null, schoolId: 10 }]]);

    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
      next();
    };

    registerBulletinGenerateRoute(app, {
      resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
      verifyMiddleware: verifyMiddleware as any,
      resolveAvailableTerm: resolveTestTerm,
      generateHandler: async () => {
        throw new Error('Student does not have a current class');
      },
    });

    await new Promise<void>((resolve) => {
      activeServer = app.listen(0, () => resolve());
    });
    const address = activeServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const response = await fetch(`${baseUrl}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2 }),
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: 'Student does not have a current class',
        code: 'STUDENT_WITHOUT_CURRENT_CLASS',
      });
    } finally {
      selectSpy.mockRestore();
    }
  });

  it('uses studentAccess to load authorized class students when an actor is present', async () => {
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ classId: 80, schoolId: 10 }],
      [{ id: 80, academicYearId: 2, schoolId: 10 }],
      [{ id: 2, academicYearId: 2, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
    ], [{
      id: 101,
      classId: 80,
      schoolId: 10,
      firstName: 'Alice',
      lastName: 'Smith',
    }]);

    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin', schoolId: 10 };
      next();
    };

    studentAccessMock.getAuthorizedStudents.mockResolvedValue([{ id: 101, classId: 80, schoolId: 10, firstName: 'Alice', lastName: 'Smith' }]);

    const actor = { id: 1, role: 'super_admin', schoolId: 10 };
    let loadedStudents: any = null;
    registerBulletinGenerateRoute(app, {
      resolveActor: async () => actor,
      verifyMiddleware: verifyMiddleware as any,
      accessMiddleware: (_req, _res, next) => next(),
      resolveAvailableTerm: resolveTestTerm,
      generateHandler: async (_studentId, _termId, persistence) => {
        const rows = await persistence.transaction(async (ctx) => ctx.getClassStudents(80, 10));
        loadedStudents = rows;
        return {
          bulletinId: 999,
          studentId: 1,
          termId: 2,
          average: 0,
          totalPoints: 0,
          totalCoefficients: 0,
          rank: null,
          mention: null,
          appreciation: null,
          linesCount: 0,
          subjectGroups: [],
        };
      },
    });

    await new Promise<void>((resolve) => {
      activeServer = app.listen(0, () => resolve());
    });
    const address = activeServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const response = await fetch(`${baseUrl}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 101, termId: 2 }),
      });

      expect(response.status).toBe(201);
      expect(loadedStudents).toEqual([{ id: 101, classId: 80, schoolId: 10, firstName: 'Alice', lastName: 'Smith' }]);
      expect(studentAccessMock.getAuthorizedStudents).toHaveBeenCalledWith(actor, { classIds: [80] });
    } finally {
      restoreDb();
    }
  });

  it('returns 403 when studentAccess authorization fails during bulletin generation', async () => {
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ classId: 80, schoolId: 10 }],
      [{ id: 80, academicYearId: 2, schoolId: 10 }],
      [{ id: 2, academicYearId: 2, startDate: '2025-01-01', endDate: '2025-03-31' }],
    ]);

    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin', schoolId: 10 };
      next();
    };

    studentAccessMock.getAuthorizedStudents.mockRejectedValue(new Error('not allowed'));

    registerBulletinGenerateRoute(app, {
      resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: 10 }),
      verifyMiddleware: verifyMiddleware as any,
      accessMiddleware: (_req, _res, next) => next(),
      resolveAvailableTerm: resolveTestTerm,
      generateHandler: async (_studentId, _termId, persistence) => {
        await persistence.transaction(async (ctx) => ctx.getClassStudents(80, 10));
        return {
          bulletinId: 999,
          studentId: 1,
          termId: 2,
          average: 0,
          totalPoints: 0,
          totalCoefficients: 0,
          rank: null,
          mention: null,
          appreciation: null,
          linesCount: 0,
          subjectGroups: [],
        };
      },
    });

    await new Promise<void>((resolve) => {
      activeServer = app.listen(0, () => resolve());
    });
    const address = activeServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const response = await fetch(`${baseUrl}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2 }),
      });

      expect(response.status).toBe(403);
      expect(studentAccessMock.getAuthorizedStudents).toHaveBeenCalled();
    } finally {
      restoreDb();
    }
  });

  it('refuses individual generation for a student outside the school_admin school', async () => {
    const app = express();
    app.use(express.json());

    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 8, uid: 'school-admin-1', role: 'school_admin', appRole: 'admin', schoolId: 1 };
      next();
    };
    const selectSpy = vi.spyOn(db, 'select').mockReturnValue({
      from: () => ({
        where: vi.fn().mockResolvedValue([{ classId: 80, schoolId: 2 }]),
      }),
    } as any);
    const generateHandler = vi.fn();

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 8, role: 'school_admin', schoolId: 1 }),
        verifyMiddleware: verifyMiddleware as any,
        generateHandler,
      });

      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const baseUrl = `http://127.0.0.1:${port}`;

      const response = await fetch(`${baseUrl}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2 }),
      });

      expect(response.status).toBe(403);
      expect(generateHandler).not.toHaveBeenCalled();
    } finally {
      selectSpy.mockRestore();
    }
  });

  it('bloque la génération de classe avant toute création si plusieurs matières sélectionnées manquent de composition', async () => {
    const app = express();
    app.use(express.json());

    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
      next();
    };
    const queryResults = [
      [{ id: 80, academicYearId: 2 }],
      [{ startDate: '2025-01-01', endDate: '2025-03-31' }],
      [
        { id: 1, classId: 80, termId: 2, subject: 'Mathématiques', type: 'devoir', coefficient: 2, maxScore: 20, countInBulletin: true },
        { id: 2, classId: 80, termId: 2, subject: 'Dessin', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true },
        { id: 3, classId: 80, termId: 2, subject: 'Histoire', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: false },
      ],
    ];
    let queryIndex = 0;
    const selectSpy = vi.spyOn(db, 'select').mockImplementation(() => ({
      from: (table: unknown) => ({
        where: vi.fn().mockResolvedValue(
          table === schools ? [{ id: 10 }] : queryResults[queryIndex++],
        ),
      }),
    } as any));
    const insertSpy = vi.spyOn(db, 'insert');
    studentAccessMock.getAuthorizedStudents.mockResolvedValue([
      { id: 101, classId: 80, schoolId: 10, firstName: 'Alice', lastName: 'Smith' },
    ]);

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: verifyMiddleware as any,
        resolveAvailableTerm: resolveTestTerm,
      });

      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate-class`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ classId: 80, termId: 2, schoolId: 10 }),
      });
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body).toEqual(expect.objectContaining({
        code: 'MISSING_VALID_COMPOSITION',
        subjects: ['Mathématiques', 'Dessin'],
        error: expect.stringContaining('Mathématiques, Dessin'),
      }));
      expect(body.error).toContain('Veuillez créer et valider une composition');
      expect(insertSpy).not.toHaveBeenCalled();
      expect(studentAccessMock.getAuthorizedStudents).toHaveBeenCalled();
    } finally {
      selectSpy.mockRestore();
      insertSpy.mockRestore();
    }
  });

  it.each([
    { role: 'super_admin', actorSchoolId: null, studentCount: 1 },
    { role: 'super_admin', actorSchoolId: null, studentCount: 2 },
    { role: 'school_admin', actorSchoolId: 21, studentCount: 1 },
  ])('scopes collective generation to the selected school for $role with $studentCount student(s)', async ({
    role,
    actorSchoolId,
    studentCount,
  }) => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ id: 61, academicYearId: 2027, schoolId: null }],
      [{ id: 7, startDate: '2026-09-01', endDate: '2027-06-30' }],
      [],
    ]);
    const scopedStudents = Array.from({ length: studentCount }, (_, index) => ({
      id: 101 + index,
      classId: 61,
      schoolId: 21,
      firstName: `Emmaus${index + 1}`,
      lastName: 'Student',
    }));
    studentAccessMock.getAuthorizedStudents.mockResolvedValue([
      ...scopedStudents,
      { id: 201, classId: 61, schoolId: 22, firstName: 'Other', lastName: 'School' },
      { id: 202, classId: 61, schoolId: 23, firstName: 'Another', lastName: 'School' },
    ]);
    const actor = { id: 1, role, schoolId: actorSchoolId };
    const resolveAvailableTerm = vi.fn(async (input: any): Promise<any> => (
      input.schoolId === 21
        ? { term: { id: input.requestedTermId }, education: {} }
        : { error: 'Selected term is not compatible with the class cycle' }
    ));
    const generateHandler = vi.fn(async (...args: any[]): Promise<any> => ({
      bulletinId: 800 + Number(args[0]),
      studentId: Number(args[0]),
      termId: Number(args[1]),
    }));
    const readOfficialHistory = vi.fn(async (_input: any) => ({
      issuances: [],
      versions: [],
      preparations: [],
    }));
    const issueOfficialAutomatically = vi.fn(async (input: any) => ({
      decision: 'first_issuance_reserved',
      preparationId: `preparation-${input.studentId}`,
      officialBulletinId: 5101,
      issuance: {
        id: 6101,
        state: 'completed',
        versionId: 7101,
        copyKind: 'first' as const,
        copyNumber: 1,
      },
      resumed: false,
      targetSchoolId: input.targetSchoolId,
    }));

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => actor as any,
        verifyMiddleware: ((_req: any, _res: any, next: any) => next()) as any,
        accessMiddleware: ((_req: any, _res: any, next: any) => next()) as any,
        resolveAvailableTerm,
        generateHandler,
        readOfficialHistory,
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate-class`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          classId: 61,
          termId: 7,
          schoolId: 21,
          idempotencyKey: '00000000-0000-4000-8000-000000000061',
        }),
      });
      const body = await response.json();

      expect(response.status, JSON.stringify(body)).toBe(201);
      expect(body).toMatchObject({
        status: 'completed',
        expectedCount: studentCount,
        completedCount: studentCount,
      });
      expect(studentAccessMock.getAuthorizedStudents).toHaveBeenCalledWith(actor, {
        classIds: [61],
        schoolId: 21,
      });
      expect(resolveAvailableTerm).toHaveBeenCalledTimes(1);
      expect(resolveAvailableTerm).toHaveBeenCalledWith(expect.objectContaining({
        classId: 61,
        academicYearId: 2027,
        schoolId: 21,
        requestedTermId: 7,
      }));
      expect(generateHandler.mock.calls.map(([studentId]) => Number(studentId)))
        .toEqual(scopedStudents.map((student) => student.id));
      expect(readOfficialHistory).toHaveBeenCalled();
      expect(readOfficialHistory.mock.calls.every(([input]) => (
        input.targetSchoolId === 21 && scopedStudents.some((student) => student.id === input.studentId)
      ))).toBe(true);
      expect(issueOfficialAutomatically.mock.calls.map(([input]) => input.studentId))
        .toEqual(scopedStudents.map((student) => student.id));
      const generationSnapshot = generateHandler.mock.calls[0]?.[6];
      expect(generationSnapshot).toMatchObject({
        schoolIds: [21],
        studentIds: scopedStudents.map((student) => student.id),
      });
      const evaluationQuery = restoreDb.selectQueries.find((query) => query.table === evaluations);
      expect(evaluationQuery?.numbers).toContain(21);
      expect(evaluationQuery?.numbers).not.toContain(22);
      expect(evaluationQuery?.numbers).not.toContain(23);
      expect(restoreDb.generationRows[0]?.calculationSnapshot.schoolIds).toEqual([21]);
    } finally {
      restoreDb();
    }
  });

  it('keeps automatic class issuance within the selected school and includes one local student only', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ id: 61, academicYearId: 2027, schoolId: null }],
      [{ id: 7, startDate: '2026-09-01', endDate: '2027-06-30' }],
      [],
    ]);
    studentAccessMock.getAuthorizedStudents.mockResolvedValue([
      { id: 101, classId: 61, schoolId: 21, firstName: 'Emmaus', lastName: 'Student' },
      { id: 201, classId: 61, schoolId: 22, firstName: 'Other', lastName: 'School' },
    ]);
    const readOfficialHistory = vi.fn(async () => ({ issuances: [], versions: [], preparations: [] }));
    const issueOfficialAutomatically = vi.fn(async (input: any) => ({
      decision: 'first_issuance_reserved',
      preparationId: 'emmaus-preparation',
      officialBulletinId: 5101,
      issuance: {
        id: 6101,
        state: 'completed',
        versionId: 7101,
        copyKind: 'first' as const,
        copyNumber: 1,
      },
      resumed: false,
      targetSchoolId: input.targetSchoolId,
    }));
    const generateHandler = vi.fn(async (studentId: number, termId: number) => ({
      bulletinId: 900 + studentId,
      studentId,
      termId,
    } as any));

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((_req: any, _res: any, next: any) => next()) as any,
        accessMiddleware: ((_req: any, _res: any, next: any) => next()) as any,
        resolveAvailableTerm: async (input: any): Promise<any> => ({
          term: { id: input.requestedTermId },
          education: {},
        }),
        generateHandler,
        readOfficialHistory,
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate-class`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          classId: 61,
          termId: 7,
          schoolId: 21,
          idempotencyKey: '00000000-0000-4000-8000-000000000061',
        }),
      });
      const body = await response.json();

      expect(response.status, JSON.stringify(body)).toBe(201);
      expect(body).toMatchObject({ status: 'completed', expectedCount: 1, completedCount: 1 });
      expect(readOfficialHistory).toHaveBeenCalled();
      expect(readOfficialHistory).toHaveBeenCalledWith(expect.objectContaining({
        targetSchoolId: 21,
        studentId: 101,
        academicYearId: 2027,
        termId: 7,
      }));
      expect(issueOfficialAutomatically).toHaveBeenCalledTimes(1);
      expect(issueOfficialAutomatically).toHaveBeenCalledWith(expect.objectContaining({
        targetSchoolId: 21,
        studentId: 101,
        academicYearId: 2027,
        termId: 7,
      }), expect.any(Function));
      expect(generateHandler.mock.calls.map(([studentId]) => studentId)).toEqual([101]);
      expect(restoreDb.generationRows[0]?.calculationSnapshot).toMatchObject({
        schoolIds: [21],
        officialStudentIds: [101],
      });
    } finally {
      restoreDb();
    }
  });

  it('retries a legacy resume marker after preflight rejection when no official operation exists', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ id: 61, academicYearId: 2027, schoolId: null }],
      [{ id: 7, startDate: '2026-09-01', endDate: '2027-06-30' }],
      [{ id: 61, academicYearId: 2027, schoolId: null }],
      [{ id: 7, startDate: '2026-09-01', endDate: '2027-06-30' }],
      [],
    ]);
    studentAccessMock.getAuthorizedStudents.mockResolvedValue([
      { id: 101, classId: 61, schoolId: 21, firstName: 'Emmaus', lastName: 'Student' },
    ]);
    const readOfficialHistory = vi.fn(async () => ({
      issuances: [],
      versions: [],
      preparations: [],
    }));
    const issueOfficialAutomatically = vi.fn(async (input: any) => ({
      decision: 'first_issuance_reserved',
      preparationId: 'emmaus-preparation',
      officialBulletinId: 5101,
      issuance: {
        id: 6101,
        state: 'completed',
        versionId: 7101,
        copyKind: 'first' as const,
        copyNumber: 1,
      },
      resumed: false,
      targetSchoolId: input.targetSchoolId,
    }));
    const generateHandler = vi.fn(async (studentId: number, termId: number) => ({
      bulletinId: 900 + studentId,
      studentId,
      termId,
    } as any));
    let termResolutionCount = 0;
    const resolveAvailableTerm = vi.fn(async (input: any): Promise<any> => {
      termResolutionCount += 1;
      return termResolutionCount === 1
        ? { error: 'Selected term is not compatible with the class cycle' }
        : { term: { id: input.requestedTermId }, education: {} };
    });

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((_req: any, _res: any, next: any) => next()) as any,
        accessMiddleware: ((_req: any, _res: any, next: any) => next()) as any,
        resolveAvailableTerm,
        generateHandler,
        readOfficialHistory,
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const url = `http://127.0.0.1:${port}/api/bulletins/generate-class`;
      const requestBody = {
        classId: 61,
        termId: 7,
        schoolId: 21,
        idempotencyKey: '00000000-0000-4000-8000-000000000062',
      };
      const send = () => fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });
      const response = await send();

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: 'Selected term is not compatible with the class cycle',
        generationStage: 'preflight_rejected',
      });
      expect(resolveAvailableTerm).toHaveBeenCalledTimes(1);
      expect(resolveAvailableTerm).toHaveBeenCalledWith(expect.objectContaining({ schoolId: 21 }));
      expect(restoreDb.generationInserts).toHaveLength(0);
      expect(restoreDb.generationRows).toHaveLength(0);
      expect(restoreDb.getTransactionCount()).toBe(0);
      expect(readOfficialHistory).not.toHaveBeenCalled();
      expect(issueOfficialAutomatically).not.toHaveBeenCalled();

      const retryResponse = await send();
      expect(retryResponse.status).toBe(201);
      expect(await retryResponse.json()).toMatchObject({
        status: 'completed',
        expectedCount: 1,
        completedCount: 1,
      });
      expect(resolveAvailableTerm).toHaveBeenCalledTimes(2);
      expect(readOfficialHistory).toHaveBeenCalledWith(expect.objectContaining({
        targetSchoolId: 21,
        studentId: 101,
      }));
      expect(issueOfficialAutomatically).toHaveBeenCalledTimes(1);
      expect(generateHandler.mock.calls.map(([studentId]) => studentId)).toEqual([101]);
      expect(restoreDb.generationRows).toHaveLength(1);
    } finally {
      restoreDb();
    }
  });

  it('requires an explicit Super Admin school and rejects a different School Admin school', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([]);
    let actor: any = { id: 1, role: 'super_admin', schoolId: null };
    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => actor,
        verifyMiddleware: ((_req: any, _res: any, next: any) => next()) as any,
        accessMiddleware: ((_req: any, _res: any, next: any) => next()) as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler: vi.fn(),
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const url = `http://127.0.0.1:${port}/api/bulletins/generate-class`;
      const send = (body: Record<string, unknown>) => fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      const missingSchool = await send({ classId: 61, termId: 7 });
      expect(missingSchool.status).toBe(400);
      expect(await missingSchool.json()).toMatchObject({
        code: 'BULLETIN_SCHOOL_SCOPE_REQUIRED',
        generationStage: 'preflight_rejected',
      });
      expect(restoreDb.selectQueries).toHaveLength(0);

      actor = { id: 2, role: 'school_admin', schoolId: 21 };
      const mismatchedSchool = await send({ classId: 61, termId: 7, schoolId: 22 });
      expect(mismatchedSchool.status).toBe(403);
      expect(restoreDb.selectQueries).toHaveLength(0);
    } finally {
      restoreDb();
    }
  });

  it('rejects a school not found in the database before class lookup', async () => {
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([], [], []);
    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((_req: any, _res: any, next: any) => next()) as any,
        accessMiddleware: ((_req: any, _res: any, next: any) => next()) as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler: vi.fn(),
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate-class`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ classId: 61, termId: 7, schoolId: 21 }),
      });

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: 'School not found' });
      expect(restoreDb.selectQueries.map((query) => query.table)).toEqual([schools]);
    } finally {
      restoreDb();
    }
  });

  it.each([
    { classSchoolId: 22, approved: true },
    { classSchoolId: null, approved: false },
  ])('rejects a private foreign class or an unapproved global class', async ({ classSchoolId, approved }) => {
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ id: 61, academicYearId: 2027, schoolId: classSchoolId }],
    ]);
    isApprovedClassForSchoolMock.mockResolvedValue(approved);
    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((_req: any, _res: any, next: any) => next()) as any,
        accessMiddleware: ((_req: any, _res: any, next: any) => next()) as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler: vi.fn(),
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate-class`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ classId: 61, termId: 7, schoolId: 21 }),
      });

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: 'Class is outside the school scope' });
      expect(studentAccessMock.getAuthorizedStudents).not.toHaveBeenCalled();
    } finally {
      restoreDb();
    }
  });

  it('bloque la génération individuelle avant toute création si une matière sélectionnée manque de composition', async () => {
    const app = express();
    app.use(express.json());

    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
      next();
    };
    const queryResults = [
      [{ classId: 80, schoolId: 10 }],
      [{ id: 80, academicYearId: 2 }],
      [{ id: 2, academicYearId: 2, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [{ id: 1, classId: 80, termId: 2, subject: 'Dessin', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: true }],
    ];
    let queryIndex = 0;
    const selectSpy = vi.spyOn(db, 'select').mockImplementation(() => ({
      from: () => ({ where: vi.fn().mockResolvedValue(queryResults[queryIndex++]) }),
    } as any));
    const insertSpy = vi.spyOn(db, 'insert');
    const generateHandler = vi.fn();

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: verifyMiddleware as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler,
      });

      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2 }),
      });
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body).toEqual(expect.objectContaining({
        code: 'MISSING_VALID_COMPOSITION',
        subjects: ['Dessin'],
        error: expect.stringContaining('Dessin'),
      }));
      expect(insertSpy).not.toHaveBeenCalled();
      expect(generateHandler).not.toHaveBeenCalled();
    } finally {
      selectSpy.mockRestore();
      insertSpy.mockRestore();
    }
  });

  it('permits five immediate individual generations and replays a technical retry idempotently', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const app = express();
    app.use(express.json());
    const selectRows: MockSelectResponse[] = Array.from({ length: 5 * 4 }, (_, index) => {
      const step = index % 4;
      if (step === 0) return [{ classId: 53, schoolId: 25 }];
      if (step === 1) return [{ id: 53, academicYearId: 4, schoolId: 25 }];
      if (step === 2) {
        return [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }];
      }
      return [];
    });
    const replaySnapshotRows: Array<Record<string, unknown>> = [{ calculationSnapshot: null }];
    const replaySourceRows: Array<Record<string, unknown>> = [];
    const replayGenerationRows: Array<Record<string, unknown>> = [];
    selectRows.push(
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
      () => replaySourceRows,
      (_table, condition) => {
        const numbers: number[] = [];
        const visit = (value: unknown, seen = new Set<object>()) => {
          if (typeof value === 'number') numbers.push(value);
          if (!value || typeof value !== 'object' || seen.has(value)) return;
          seen.add(value);
          Object.values(value).forEach((nested) => visit(nested, seen));
        };
        visit(condition);
        return replayGenerationRows.filter((row) => numbers.includes(Number(row.id)));
      },
      () => replaySourceRows,
    );
    const restoreDb = mockAutomaticGenerationDatabase(selectRows);
    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
      next();
    };
    const historyByStudent = new Map<number, {
      issuances: Array<Record<string, unknown>>;
      versions: Array<Record<string, unknown>>;
    }>();
    const completedByKey = new Map<string, any>();
    const sourceBulletinIds: number[] = [];
    const callsByStudent = new Map<number, number>();
    const generateHandler = vi.fn(async (
      studentId: number,
      termId: number,
      _persistence: unknown,
      _generationId: number,
      _auditActor: unknown,
      _rules: unknown,
      generationSnapshot: unknown,
    ) => {
      replaySnapshotRows[0]!.calculationSnapshot = generationSnapshot;
      const bulletinId = 1000 + sourceBulletinIds.length;
      sourceBulletinIds.push(bulletinId);
      replaySourceRows.push({
        id: bulletinId,
        studentId,
        classId: 53,
        schoolYearId: 4,
        termId,
        generationId: _generationId,
        calculationSnapshot: {
          calculationVersion: 1,
          sourceFingerprint: (generationSnapshot as any).sourceFingerprint,
          interrogationBySubject: (generationSnapshot as any).interrogationBySubject,
        },
      });
      replayGenerationRows.push({
        id: _generationId,
        classId: 53,
        schoolYearId: 4,
        termId,
        generationType: 'individual',
        expectedCount: 1,
        completedCount: 1,
        status: 'completed',
        calculationSnapshot: generationSnapshot,
      });
      return { bulletinId, studentId, termId } as any;
    });
    const issueOfficialAutomatically = vi.fn(async (input: any) => {
      const previous = completedByKey.get(input.idempotencyKey);
      if (previous) return previous.result;
      const copyNumber = (callsByStudent.get(input.studentId) ?? 0) + 1;
      callsByStudent.set(input.studentId, copyNumber);
      const sourceBulletinId = input.sourceBulletinId as number;
      const result = {
        decision: copyNumber === 1 ? 'first_issuance_reserved' : 'duplicate_reserved',
        sourceBulletinId,
        preparationId: `prep-${input.studentId}-${copyNumber}`,
        officialBulletinId: input.studentId + 5000,
        issuance: {
          id: copyNumber,
          state: 'completed',
          versionId: input.studentId + 9000 + copyNumber,
          copyKind: copyNumber === 1 ? 'first' : 'duplicate',
          copyNumber,
        },
        resumed: false,
      };
      completedByKey.set(input.idempotencyKey, { result, sourceBulletinId });
      const history = historyByStudent.get(input.studentId) ?? { issuances: [], versions: [] };
      history.issuances.push({
        idempotency_key: input.idempotencyKey,
        version_id: result.issuance.versionId,
        state: 'completed',
        copy_kind: result.issuance.copyKind,
        copy_number: copyNumber,
      });
      if (!history.versions.some((version) => version.id === result.issuance.versionId)) {
        history.versions.push({
          id: result.issuance.versionId,
          source_bulletin_id: sourceBulletinId,
        });
      }
      historyByStudent.set(input.studentId, history);
      return result;
    });

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: verifyMiddleware as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler,
        readOfficialHistory: async ({ studentId }) => ({
          identity: { id: studentId + 5000 },
          ...(historyByStudent.get(studentId) ?? { issuances: [], versions: [] }),
        }),
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const url = `http://127.0.0.1:${port}/api/bulletins/generate`;
      const results: any[] = [];
      const requestKeys = Array.from({ length: 5 }, (_, index) => (
        `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`
      ));

      for (const idempotencyKey of requestKeys) {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ studentId: 10, termId: 2, idempotencyKey }),
        });
        expect(response.status, await response.clone().text()).toBe(201);
        results.push(await response.json());
      }
      const retryResponse = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2, idempotencyKey: requestKeys[4] }),
      });
      const retryBody = await retryResponse.json();

      expect(results.map((result) => result.officialIssuance.copyKind))
        .toEqual(['first', 'duplicate', 'duplicate', 'duplicate', 'duplicate']);
      expect(retryResponse.status, JSON.stringify(retryBody)).toBe(201);
      expect(retryBody.officialIssuance.copyNumber).toBe(5);
      expect(generateHandler).toHaveBeenCalledTimes(5);
      expect(issueOfficialAutomatically).toHaveBeenCalledTimes(6);
      expect(callsByStudent.get(10)).toBe(5);
      expect(sourceBulletinIds).toHaveLength(5);
      expect((restoreDb as any).generationRows).toHaveLength(5);
      expect(replaySnapshotRows[0]!.calculationSnapshot).toMatchObject({
        calculationVersion: 1,
        generationType: 'individual',
        classId: 53,
        schoolYearId: 4,
        termId: 2,
        schoolIds: [25],
        studentIds: [10],
        candidateEvaluations: [],
      });
      expect((replaySnapshotRows[0]!.calculationSnapshot as any).sourceFingerprint)
        .toMatch(/^[a-f0-9]{64}$/);
    } finally {
      restoreDb();
    }
  });

  it('reuses one generation and source when identical official requests overlap', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const app = express();
    app.use(express.json());
    const routeRows = [
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
    ];
    const restoreDb = mockAutomaticGenerationDatabase([
      ...routeRows,
      ...routeRows,
    ]);
    const sourceByGeneration = new Map<string, number>();
    const historyByStudent = new Map<number, {
      issuances: Array<Record<string, unknown>>;
      versions: Array<Record<string, unknown>>;
    }>();
    const resultByKey = new Map<string, any>();
    let issueCount = 0;
    let releaseConcurrentIssues!: () => void;
    const bothIssuesStarted = new Promise<void>((resolve) => {
      releaseConcurrentIssues = resolve;
    });
    const generateHandler = vi.fn(async (
      studentId: number,
      termId: number,
      _persistence: unknown,
      generationId: number,
    ) => {
      const sourceKey = `${generationId}:${studentId}`;
      const existing = sourceByGeneration.get(sourceKey);
      if (existing !== undefined) {
        throw Object.assign(new Error('source already exists'), {
          code: 'OFFICIAL_BULLETIN_SOURCE_ALREADY_EXISTS',
          bulletinId: existing,
        });
      }
      const bulletinId = 1200 + sourceByGeneration.size;
      sourceByGeneration.set(sourceKey, bulletinId);
      return { bulletinId, studentId, termId } as any;
    });
    const issueOfficialAutomatically = vi.fn(async (input: any) => {
      issueCount += 1;
      if (issueCount === 2) releaseConcurrentIssues();
      if (issueCount === 1) {
        await Promise.race([
          bothIssuesStarted,
          new Promise<void>((resolve) => setTimeout(resolve, 200)),
        ]);
      }
      const previous = resultByKey.get(input.idempotencyKey);
      if (previous) return { ...previous, resumed: true };
      const result = {
        decision: 'first_issuance_reserved',
        preparationId: 'concurrent-preparation',
        officialBulletinId: 5010,
        issuance: {
          id: 31,
          state: 'completed',
          versionId: 9031,
          copyKind: 'first' as const,
          copyNumber: 1,
        },
        resumed: false,
      };
      resultByKey.set(input.idempotencyKey, result);
      const history = historyByStudent.get(input.studentId) ?? { issuances: [], versions: [] };
      history.issuances.push({
        idempotency_key: input.idempotencyKey,
        version_id: result.issuance.versionId,
        state: 'completed',
      });
      history.versions.push({
        id: result.issuance.versionId,
        source_bulletin_id: input.sourceBulletinId,
      });
      historyByStudent.set(input.studentId, history);
      return result;
    });
    const requestKey = '00000000-0000-4000-8000-000000000031';

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((req: any, _res: any, next: any) => {
          req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
          next();
        }) as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler,
        readOfficialHistory: async ({ studentId }) => (
          historyByStudent.get(studentId) ?? { issuances: [], versions: [], preparations: [] }
        ),
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const url = `http://127.0.0.1:${port}/api/bulletins/generate`;
      const sendRequest = () => fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2, idempotencyKey: requestKey }),
      });
      const [first, second] = await Promise.all([sendRequest(), sendRequest()]);

      expect([first.status, second.status].sort()).toEqual([200, 201]);
      expect((restoreDb as any).generationRows).toHaveLength(1);
      expect(sourceByGeneration.size).toBe(1);
      expect(issueOfficialAutomatically).toHaveBeenCalledTimes(2);
      expect(issueOfficialAutomatically.mock.calls.map(([input]) => input.sourceBulletinId))
        .toEqual([1200, 1200]);
    } finally {
      restoreDb();
    }
  });

  it('resumes an interrupted operation from its persisted generation and source', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const app = express();
    app.use(express.json());
    const routeRows = [
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
    ];
    let sourceRow: Record<string, unknown> | null = null;
    const restoreDb = mockAutomaticGenerationDatabase([
      ...routeRows,
      ...routeRows,
      () => sourceRow ? [sourceRow] : [],
    ]);
    const history: {
      issuances: Array<Record<string, unknown>>;
      versions: Array<Record<string, unknown>>;
      preparations: Array<Record<string, unknown>>;
    } = { issuances: [], versions: [], preparations: [] };
    const generateHandler = vi.fn(async (
      studentId: number,
      termId: number,
      _persistence: unknown,
      generationId: number,
      _actor: unknown,
      _rules: unknown,
      generationSnapshot: any,
    ) => {
      sourceRow = {
        id: 1300,
        studentId,
        classId: 53,
        schoolYearId: 4,
        termId,
        generationId,
        calculationSnapshot: {
          calculationVersion: 1,
          sourceFingerprint: generationSnapshot.sourceFingerprint,
          interrogationBySubject: generationSnapshot.interrogationBySubject,
        },
      };
      return { bulletinId: 1300, studentId, termId } as any;
    });
    let issueCount = 0;
    const issueOfficialAutomatically = vi.fn(async (input: any) => {
      issueCount += 1;
      if (issueCount === 1) {
        history.preparations = [{
          preparationKey: input.idempotencyKey,
          state: 'reserved',
        }];
        throw new Error('simulated interruption after reservation');
      }
      const result = {
        decision: 'first_issuance_reserved',
        sourceBulletinId: 1300,
        preparationId: 'resumed-preparation',
        officialBulletinId: 5010,
        issuance: {
          id: 32,
          state: 'completed',
          versionId: 9032,
          copyKind: 'first' as const,
          copyNumber: 1,
        },
        resumed: true,
      };
      history.issuances.push({
        idempotency_key: input.idempotencyKey,
        version_id: result.issuance.versionId,
        state: 'completed',
      });
      history.versions.push({
        id: result.issuance.versionId,
        source_bulletin_id: input.sourceBulletinId,
      });
      return result;
    });
    const requestKey = '00000000-0000-4000-8000-000000000032';

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((req: any, _res: any, next: any) => {
          req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
          next();
        }) as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler,
        readOfficialHistory: async () => history,
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const url = `http://127.0.0.1:${port}/api/bulletins/generate`;
      const sendRequest = () => fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2, idempotencyKey: requestKey }),
      });
      await sendRequest();
      const retryResponse = await sendRequest();
      const retryBody = await retryResponse.json();

      expect(retryResponse.status, JSON.stringify(retryBody)).toBe(200);
      expect(retryBody.id).toBe(1300);
      expect(generateHandler).toHaveBeenCalledTimes(1);
      expect(issueOfficialAutomatically).toHaveBeenCalledTimes(2);
      expect((restoreDb as any).generationRows).toHaveLength(1);
    } finally {
      restoreDb();
    }
  });

  it('rejects a reused key when its calculation rules change', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const app = express();
    app.use(express.json());
    const routeRows = [
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [
        {
          id: 1, classId: 53, schoolId: 25, termId: 2, subjectId: 4, subject: 'Math',
          title: 'Interrogation', type: 'interrogation', coefficient: 1, maxScore: 20,
          countInBulletin: true, date: '2025-01-10',
        },
        {
          id: 2, classId: 53, schoolId: 25, termId: 2, subjectId: 4, subject: 'Math',
          title: 'Composition', type: 'composition', coefficient: 1, maxScore: 20,
          countInBulletin: true, date: '2025-01-11',
        },
      ],
      [
        { id: 1, evaluationId: 1, studentId: 10, score: '15' },
        { id: 2, evaluationId: 2, studentId: 10, score: '12' },
      ],
    ];
    const restoreDb = mockAutomaticGenerationDatabase([...routeRows, ...routeRows]);
    const generateHandler = vi.fn(async (studentId: number, termId: number) => ({
      bulletinId: 1400,
      studentId,
      termId,
    } as any));
    const issueOfficialAutomatically = vi.fn(async () => {
      throw new Error('simulated unfinished issuance');
    });
    const requestKey = '00000000-0000-4000-8000-000000000033';

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((req: any, _res: any, next: any) => {
          req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
          next();
        }) as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler,
        readOfficialHistory: async () => ({ issuances: [], versions: [], preparations: [] }),
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const url = `http://127.0.0.1:${port}/api/bulletins/generate`;
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2, idempotencyKey: requestKey }),
      });
      const changedRequest = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentId: 10,
          termId: 2,
          idempotencyKey: requestKey,
          interrogationBySubject: { 'subject:4': { mode: 'best_n', count: 1 } },
        }),
      });

      const changedRequestBody = await changedRequest.json();
      expect(changedRequest.status, JSON.stringify(changedRequestBody)).toBe(409);
      expect(changedRequestBody).toMatchObject({
        code: 'OFFICIAL_BULLETIN_IDEMPOTENCY_CONFLICT',
      });
      expect(generateHandler).toHaveBeenCalledTimes(1);
      expect((restoreDb as any).generationRows).toHaveLength(1);
    } finally {
      restoreDb();
    }
  });

  it('releases the reservation transaction after an error and allows a safe retry', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const app = express();
    app.use(express.json());
    const routeRows = [
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
    ];
    const restoreDb = mockAutomaticGenerationDatabase([...routeRows, ...routeRows]);
    restoreDb.failNextTransaction();
    const generateHandler = vi.fn(async (studentId: number, termId: number) => ({
      bulletinId: 1500,
      studentId,
      termId,
    } as any));
    const issueOfficialAutomatically = vi.fn(async () => ({
      decision: 'first_issuance_reserved',
      preparationId: 'retry-preparation',
      officialBulletinId: 5010,
      issuance: {
        id: 34,
        state: 'completed',
        versionId: 9034,
        copyKind: 'first' as const,
        copyNumber: 1,
      },
      resumed: false,
    }));
    const requestKey = '00000000-0000-4000-8000-000000000034';

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((req: any, _res: any, next: any) => {
          req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
          next();
        }) as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler,
        readOfficialHistory: async () => ({ issuances: [], versions: [], preparations: [] }),
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const url = `http://127.0.0.1:${port}/api/bulletins/generate`;
      const sendRequest = () => fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2, idempotencyKey: requestKey }),
      });
      await sendRequest();
      const retryResponse = await sendRequest();

      expect(retryResponse.status).toBe(201);
      expect(generateHandler).toHaveBeenCalledTimes(1);
      expect((restoreDb as any).generationRows).toHaveLength(1);
    } finally {
      restoreDb();
    }
  });

  it('isolates identical request keys across different schools', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    studentAccessMock.getAuthorizedStudents.mockResolvedValue([
      { id: 10, classId: 53, schoolId: 25 },
      { id: 11, classId: 53, schoolId: 26 },
    ]);
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
      [{ classId: 53, schoolId: 26 }],
      [{ id: 53, academicYearId: 4, schoolId: 26 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
    ]);
    const generateHandler = vi.fn(async (studentId: number, termId: number) => ({
      bulletinId: 1600 + studentId,
      studentId,
      termId,
    } as any));
    const issueOfficialAutomatically = vi.fn(async (input: any) => ({
      decision: 'first_issuance_reserved',
      preparationId: `school-${input.targetSchoolId}`,
      officialBulletinId: input.studentId + 5000,
      issuance: {
        id: input.studentId,
        state: 'completed',
        versionId: input.studentId + 9000,
        copyKind: 'first' as const,
        copyNumber: 1,
      },
      resumed: false,
    }));
    const requestKey = '00000000-0000-4000-8000-000000000035';

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((req: any, _res: any, next: any) => {
          req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
          next();
        }) as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler,
        readOfficialHistory: async () => ({ issuances: [], versions: [], preparations: [] }),
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const url = `http://127.0.0.1:${port}/api/bulletins/generate`;
      const responses = [];
      for (const studentId of [10, 11]) {
        responses.push(await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ studentId, termId: 2, idempotencyKey: requestKey }),
        }));
      }

      expect(responses.map((response) => response.status)).toEqual([201, 201]);
      const operationKeys = (restoreDb as any).generationRows.map(
        (row: any) => row.calculationSnapshot.officialOperationKey,
      );
      expect(operationKeys).toHaveLength(2);
      expect(new Set(operationKeys).size).toBe(2);
      expect(issueOfficialAutomatically.mock.calls.map(([input]) => input.targetSchoolId))
        .toEqual([25, 26]);
    } finally {
      restoreDb();
    }
  });

  it('replays a completed historical issuance without requiring a calculation snapshot', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const requestKey = '00000000-0000-4000-8000-000000000021';
    const idempotencyKey = createHash('sha256')
      .update([requestKey, 25, 53, 4, 2, 10].join(':'))
      .digest('hex');
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
      [{
        id: 123,
        studentId: 10,
        classId: 53,
        schoolYearId: 4,
        termId: 2,
        generationId: 701,
        calculationSnapshot: null,
      }],
      [{
        id: 701,
        classId: 53,
        schoolYearId: 4,
        termId: 2,
        generationType: 'individual',
        expectedCount: 1,
        completedCount: 1,
        status: 'completed',
        calculationSnapshot: null,
      }],
      [{
        id: 123,
        studentId: 10,
        classId: 53,
        schoolYearId: 4,
        termId: 2,
        generationId: 701,
        calculationSnapshot: null,
      }],
    ]);
    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
      next();
    };
    const generateHandler = vi.fn();
    const issueOfficialAutomatically = vi.fn(async () => ({
      decision: 'first_issuance_reserved',
      sourceBulletinId: 123,
      preparationId: 'historical-preparation',
      officialBulletinId: 5010,
      issuance: {
        id: 21,
        state: 'completed',
        versionId: 9021,
        copyKind: 'first' as const,
        copyNumber: 1,
      },
      resumed: true,
    }));

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: verifyMiddleware as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler,
        readOfficialHistory: async () => ({
          identity: { id: 5010 },
          issuances: [{
            idempotency_key: idempotencyKey,
            state: 'completed',
            version_id: 9021,
          }],
          versions: [{ id: 9021, source_bulletin_id: null }],
        }),
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2, idempotencyKey: requestKey }),
      });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({ id: 123, studentId: 10 });
      expect(generateHandler).not.toHaveBeenCalled();
      expect((restoreDb as any).generationInserts).toHaveLength(0);
      expect(issueOfficialAutomatically).toHaveBeenCalledWith(
        expect.objectContaining({ sourceBulletinId: undefined, idempotencyKey }),
        expect.any(Function),
      );
    } finally {
      restoreDb();
    }
  });

  it.each([
    ['a signed snapshot with a contradictory source ID', async () => ({
      decision: 'duplicate_reserved',
      sourceBulletinId: 124,
      preparationId: 'verified-preparation',
      officialBulletinId: 5010,
      issuance: {
        id: 25,
        state: 'completed',
        versionId: 9025,
        copyKind: 'duplicate' as const,
        copyNumber: 2,
      },
      resumed: true,
    }), 'OFFICIAL_BULLETIN_HISTORY_UNAVAILABLE', 503],
    ['an unverifiable signed snapshot', async () => {
      throw Object.assign(new Error('The signed snapshot is invalid.'), {
        code: 'OFFICIAL_BULLETIN_INTEGRITY_FAILURE',
      });
    }, 'OFFICIAL_BULLETIN_INTEGRITY_FAILURE', 409],
  ] as const)('refuses a completed replay with %s before creating a generation', async (_label, issueResult, expectedCode, expectedStatus) => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const requestKey = '00000000-0000-4000-8000-000000000025';
    const idempotencyKey = createHash('sha256')
      .update([requestKey, 25, 53, 4, 2, 10].join(':'))
      .digest('hex');
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
    ]);
    const issueOfficialAutomatically = vi.fn(issueResult);
    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((req: any, _res: any, next: any) => {
          req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
          next();
        }) as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler: vi.fn(),
        readOfficialHistory: async () => ({
          identity: { school_id: 25, student_id: 10, academic_year_id: 4, term_id: 2 },
          issuances: [{
            idempotency_key: idempotencyKey,
            state: 'completed',
            version_id: 9025,
          }],
          versions: [{ id: 9025, source_bulletin_id: 123 }],
          events: [],
          preparations: [],
        }),
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2, idempotencyKey: requestKey }),
      });
      expect(response.status).toBe(expectedStatus);
      expect(await response.json()).toMatchObject({
        code: expectedCode,
      });
      expect(issueOfficialAutomatically).toHaveBeenCalledOnce();
      expect((restoreDb as any).generationInserts).toHaveLength(0);
    } finally {
      restoreDb();
    }
  });

  it('refuses a recovered source whose school, student, year, period, or generation scope differs', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const requestKey = '00000000-0000-4000-8000-000000000026';
    const idempotencyKey = createHash('sha256')
      .update([requestKey, 25, 53, 4, 2, 10].join(':'))
      .digest('hex');
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
      [{
        id: 123,
        studentId: 999,
        classId: 53,
        schoolYearId: 4,
        termId: 2,
        generationId: 701,
        calculationSnapshot: null,
      }],
    ]);
    const issueOfficialAutomatically = vi.fn(async () => ({
      decision: 'duplicate_reserved',
      sourceBulletinId: 123,
      preparationId: 'verified-preparation',
      officialBulletinId: 5010,
      issuance: {
        id: 26,
        state: 'completed',
        versionId: 9026,
        copyKind: 'duplicate' as const,
        copyNumber: 2,
      },
      resumed: true,
    }));
    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((req: any, _res: any, next: any) => {
          req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
          next();
        }) as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler: vi.fn(),
        readOfficialHistory: async () => ({
          identity: { school_id: 25, student_id: 10, academic_year_id: 4, term_id: 2 },
          issuances: [{ idempotency_key: idempotencyKey, state: 'completed', version_id: 9026 }],
          versions: [{ id: 9026, source_bulletin_id: null }],
          events: [],
          preparations: [],
        }),
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2, idempotencyKey: requestKey }),
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'OFFICIAL_BULLETIN_HISTORY_UNAVAILABLE' });
      expect((restoreDb as any).generationInserts).toHaveLength(0);
    } finally {
      restoreDb();
    }
  });

  it('does not replay an idempotent issuance whose version was replaced', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const requestKey = '00000000-0000-4000-8000-000000000024';
    const idempotencyKey = createHash('sha256')
      .update([requestKey, 25, 53, 4, 2, 10].join(':'))
      .digest('hex');
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
    ]);
    const issueOfficialAutomatically = vi.fn();
    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((req: any, _res: any, next: any) => {
          req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
          next();
        }) as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler: vi.fn(),
        readOfficialHistory: async () => ({
          identity: { school_id: 25, student_id: 10, academic_year_id: 4, term_id: 2 },
          issuances: [{
            idempotency_key: idempotencyKey,
            state: 'completed',
            version_id: 9021,
          }],
          versions: [{ id: 9021, source_bulletin_id: null, version_number: 1 }],
          events: [{ version_id: 9021, event_number: 2, event_type: 'replaced' }],
          preparations: [],
        }),
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2, idempotencyKey: requestKey }),
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: 'OFFICIAL_BULLETIN_IDEMPOTENCY_CONFLICT',
      });
      expect(issueOfficialAutomatically).not.toHaveBeenCalled();
      expect((restoreDb as any).generationInserts).toHaveLength(0);
    } finally {
      restoreDb();
    }
  });

  it('keeps an incomplete historical issuance without a calculation snapshot in conflict', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const requestKey = '00000000-0000-4000-8000-000000000022';
    const idempotencyKey = createHash('sha256')
      .update([requestKey, 25, 53, 4, 2, 10].join(':'))
      .digest('hex');
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
      [{
        id: 124,
        studentId: 10,
        classId: 53,
        schoolYearId: 4,
        termId: 2,
        generationId: 701,
        calculationSnapshot: null,
      }],
    ]);
    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
      next();
    };
    const generateHandler = vi.fn();
    const issueOfficialAutomatically = vi.fn();

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: verifyMiddleware as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler,
        readOfficialHistory: async () => ({
          identity: { id: 5010 },
          issuances: [{
            idempotency_key: idempotencyKey,
            state: 'pending',
            version_id: 9022,
          }],
          versions: [{ id: 9022, source_bulletin_id: 124 }],
        }),
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: 10, termId: 2, idempotencyKey: requestKey }),
      });

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: 'OFFICIAL_BULLETIN_CALCULATION_SOURCE_UNAVAILABLE',
      });
      expect(generateHandler).not.toHaveBeenCalled();
      expect(issueOfficialAutomatically).not.toHaveBeenCalled();
    } finally {
      restoreDb();
    }
  });

  it('does not treat a historical null-snapshot replay with new rules as an old request', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const requestKey = '00000000-0000-4000-8000-000000000023';
    const idempotencyKey = createHash('sha256')
      .update([requestKey, 25, 53, 4, 2, 10].join(':'))
      .digest('hex');
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [
        {
          id: 1, classId: 53, schoolId: 25, termId: 2, subjectId: 4, subject: 'Math',
          title: 'Interrogation', type: 'interrogation', coefficient: 1, maxScore: 20,
          countInBulletin: true, date: '2025-01-10',
        },
        {
          id: 2, classId: 53, schoolId: 25, termId: 2, subjectId: 4, subject: 'Math',
          title: 'Composition', type: 'composition', coefficient: 1, maxScore: 20,
          countInBulletin: true, date: '2025-01-11',
        },
      ],
      [
        { id: 1, evaluationId: 1, studentId: 10, score: '15' },
        { id: 2, evaluationId: 2, studentId: 10, score: '12' },
      ],
      [{
        id: 125,
        studentId: 10,
        classId: 53,
        schoolYearId: 4,
        termId: 2,
        generationId: 701,
        calculationSnapshot: null,
      }],
      [{
        id: 701,
        classId: 53,
        schoolYearId: 4,
        termId: 2,
        generationType: 'individual',
        expectedCount: 1,
        completedCount: 1,
        status: 'completed',
        calculationSnapshot: null,
      }],
    ]);
    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
      next();
    };
    const generateHandler = vi.fn();
    const issueOfficialAutomatically = vi.fn();

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: verifyMiddleware as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler,
        readOfficialHistory: async () => ({
          identity: { id: 5010 },
          issuances: [{
            idempotency_key: idempotencyKey,
            state: 'completed',
            version_id: 9023,
          }],
          versions: [{ id: 9023, source_bulletin_id: 125 }],
        }),
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentId: 10,
          termId: 2,
          idempotencyKey: requestKey,
          interrogationBySubject: { 'subject:4': { mode: 'best_n', count: 1 } },
        }),
      });

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: 'OFFICIAL_BULLETIN_CALCULATION_SOURCE_UNAVAILABLE',
      });
      expect(generateHandler).not.toHaveBeenCalled();
      expect(issueOfficialAutomatically).not.toHaveBeenCalled();
    } finally {
      restoreDb();
    }
  });

  it('issues all thirteen class members through one collective generation request', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ id: 80, academicYearId: 2, schoolId: 10 }],
      [{ startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
    ]);
    const studentsInClass = Array.from({ length: 13 }, (_, index) => ({
      id: 101 + index,
      classId: 80,
      schoolId: 10,
      firstName: `Student${index + 1}`,
      lastName: 'Test',
    }));
    studentAccessMock.getAuthorizedStudents.mockResolvedValue(studentsInClass);
    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
      next();
    };
    const generateHandler = vi.fn(async (studentId: number, termId: number) => ({
      bulletinId: studentId + 1000,
      studentId,
      termId,
    } as any));
    const issueOfficialAutomatically = vi.fn(async (input: any) => ({
      decision: 'first_issuance_reserved',
      preparationId: `prep-${input.studentId}`,
      officialBulletinId: input.studentId + 5000,
      issuance: {
        id: input.studentId,
        state: 'completed',
        versionId: input.studentId + 9000,
        copyKind: 'first' as const,
        copyNumber: 1,
      },
      resumed: false,
    }));

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: verifyMiddleware as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler,
        readOfficialHistory: async ({ studentId }) => ({
          identity: { id: studentId + 5000 },
          issuances: [],
          versions: [],
        }),
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate-class`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          classId: 80,
          termId: 2,
          schoolId: 10,
          idempotencyKey: '00000000-0000-4000-8000-000000000013',
        }),
      });
      const body = await response.json();

      expect(response.status).toBe(201);
      expect(body.status).toBe('completed');
      expect(body.expectedCount).toBe(13);
      expect(body.completedCount).toBe(13);
      expect(body.bulletinIds).toHaveLength(13);
      expect(body.bulletins).toHaveLength(13);
      expect(generateHandler).toHaveBeenCalledTimes(13);
      expect(issueOfficialAutomatically).toHaveBeenCalledTimes(13);
    } finally {
      restoreDb();
    }
  });

  it('reuses a failed collective generation and its immutable snapshot on retry with the same key', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const app = express();
    app.use(express.json());
    const routeRows = [
      [{ id: 80, academicYearId: 2, schoolId: 10 }],
      [{ startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
    ];
    const restoreDb = mockAutomaticGenerationDatabase([...routeRows, ...routeRows]);
    studentAccessMock.getAuthorizedStudents.mockResolvedValue([{
      id: 101,
      classId: 80,
      schoolId: 10,
      firstName: 'Student',
      lastName: 'Test',
    }]);
    let sourceAttempts = 0;
    const generateHandler = vi.fn(async (studentId: number, termId: number) => {
      sourceAttempts += 1;
      if (sourceAttempts === 1) {
        throw Object.assign(new Error('simulated source loading failure'), { code: '42501' });
      }
      return { bulletinId: 1101, studentId, termId } as any;
    });
    const issueOfficialAutomatically = vi.fn(async (input: any) => ({
      decision: 'first_issuance_reserved',
      preparationId: `prep-${input.studentId}`,
      officialBulletinId: input.studentId + 5000,
      issuance: {
        id: 41,
        state: 'completed',
        versionId: 9041,
        copyKind: 'first' as const,
        copyNumber: 1,
      },
      resumed: false,
    }));
    const requestKey = '00000000-0000-4000-8000-000000000014';

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: ((req: any, _res: any, next: any) => {
          req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
          next();
        }) as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler,
        readOfficialHistory: async () => ({ issuances: [], versions: [], preparations: [] }),
        issueOfficialAutomatically,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const url = `http://127.0.0.1:${port}/api/bulletins/generate-class`;
      const sendRequest = () => fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ classId: 80, termId: 2, schoolId: 10, idempotencyKey: requestKey }),
      });

      const firstResponse = await sendRequest();
      const firstBody = await firstResponse.json();
      expect(firstResponse.status).toBe(409);
      expect(firstBody).toMatchObject({
        status: 'failed',
        expectedCount: 1,
        completedCount: 0,
      });
      const failedGeneration = (restoreDb as any).generationRows[0];
      expect(failedGeneration).toMatchObject({
        id: firstBody.generationId,
        status: 'failed',
        completedCount: 0,
      });
      const storedSnapshot = JSON.stringify(failedGeneration.calculationSnapshot);

      const retryResponse = await sendRequest();
      const retryBody = await retryResponse.json();

      expect(retryResponse.status, JSON.stringify(retryBody)).toBe(201);
      expect(retryBody).toMatchObject({
        generationId: firstBody.generationId,
        status: 'completed',
        expectedCount: 1,
        completedCount: 1,
      });
      expect((restoreDb as any).generationRows).toHaveLength(1);
      expect(JSON.stringify(failedGeneration.calculationSnapshot)).toBe(storedSnapshot);
      expect((restoreDb as any).transactionEvents.filter((event: string) => event === 'for-update'))
        .toHaveLength(2);
      expect(generateHandler).toHaveBeenCalledTimes(2);
      expect(issueOfficialAutomatically).toHaveBeenCalledTimes(1);
    } finally {
      restoreDb();
    }
  });

  it('logs filtered automatic issuance diagnostics without exposing the original error message', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const app = express();
    app.use(express.json());
    const restoreDb = mockAutomaticGenerationDatabase([
      [{ classId: 53, schoolId: 25 }],
      [{ id: 53, academicYearId: 4, schoolId: 25 }],
      [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }],
      [],
    ]);
    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
      next();
    };
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const issueOfficialAutomatically = vi.fn(async (
      _input: any,
      onDiagnosticStage?: (stage: string, substage?: string) => void,
    ) => {
      onDiagnosticStage?.('render_resource_archive', 'render_nonce_reservation');
      throw Object.assign(new Error('private assertion and snapshot payload'), {
        code: 'ECONNRESET',
        syscall: 'connect',
        producerCode: 'MISSING_PDF_SUBJECT_GROUPS',
        producerPath: '$.pdf.subjectGroups',
      });
    });

    try {
      registerBulletinGenerateRoute(app, {
        resolveActor: async () => ({ id: 1, role: 'super_admin', schoolId: null }),
        verifyMiddleware: verifyMiddleware as any,
        resolveAvailableTerm: resolveTestTerm,
        generateHandler: async (studentId, termId) => ({
          bulletinId: 1001,
          studentId,
          termId,
        } as any),
        readOfficialHistory: async ({ studentId }) => ({
          identity: { id: studentId + 5000 },
          issuances: [],
          versions: [],
        }),
        issueOfficialAutomatically,
        getOfficialBulletinErrorDiagnostics: getSafeOfficialBulletinErrorDiagnostics,
      });
      await new Promise<void>((resolve) => {
        activeServer = app.listen(0, () => resolve());
      });
      const address = activeServer.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/api/bulletins/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentId: 10,
          termId: 2,
          idempotencyKey: '00000000-0000-4000-8000-000000000010',
        }),
      });
      const log = JSON.parse(String(consoleError.mock.calls[0]?.[0]));

      expect(response.status).toBe(409);
      expect(log).toMatchObject({
        event: 'official_bulletin_generation_error',
        step: 'official_issuance',
        stage: 'render_resource_archive',
        substage: 'render_nonce_reservation',
        diagnosticId: 'render_nonce_reservation_failed',
        systemCode: 'ECONNRESET',
        syscall: 'connect',
        producerCode: 'MISSING_PDF_SUBJECT_GROUPS',
        producerPath: '$.pdf.subjectGroups',
      });
      expect(JSON.stringify(log)).not.toContain('private assertion and snapshot payload');
      expect(JSON.stringify(log)).not.toContain('00000000-0000-4000-8000-000000000010');
      expect(issueOfficialAutomatically).toHaveBeenCalledTimes(1);
    } finally {
      consoleError.mockRestore();
      restoreDb();
    }
  });

  it('blocks legacy individual and batch PDF routes while official issuance is enabled', async () => {
    vi.stubEnv('OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED', 'true');
    const app = express();
    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { id: 1, uid: 'admin-1', role: 'super_admin', appRole: 'admin' };
      next();
    };
    const pdfGenerator = vi.fn(async () => new TextEncoder().encode('%PDF-1.4'));
    registerBulletinPdfRoute(app, {
      resolveActor: async () => ({ role: 'super_admin', schoolId: null }),
      verifyMiddleware: verifyMiddleware as any,
      automaticIssuanceEnabled: () => true,
      readOfficialPdfPolicy: async () => 'allow_historical_when_feature_off',
      dataProvider: {
        getById: async () => ({
          id: 7,
          schoolId: 25,
          studentId: 10,
          schoolYearId: 4,
          termId: 2,
        } as any),
      },
      pdfGenerator,
    });
    await new Promise<void>((resolve) => {
      activeServer = app.listen(0, () => resolve());
    });
    const address = activeServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    const individualResponse = await fetch(`${baseUrl}/api/bulletins/7/pdf`);
    const batchResponse = await fetch(`${baseUrl}/api/bulletins/pdf/batch?ids=7`);

    expect(individualResponse.status).toBe(409);
    expect(batchResponse.status).toBe(409);
    expect(pdfGenerator).not.toHaveBeenCalled();
  });
});
