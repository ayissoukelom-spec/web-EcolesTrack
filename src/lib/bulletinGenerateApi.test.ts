import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/index.ts';
import { registerBulletinGenerateRoute } from './bulletinSnapshotService.ts';
import { registerBulletinPdfRoute } from './bulletinPdfApi.ts';
import { getSafeOfficialBulletinErrorDiagnostics } from './officialBulletinIssuanceService.ts';

vi.mock('./studentAccess', () => ({
  default: {
    getAuthorizedStudents: vi.fn(),
  },
  isApprovedClassForSchool: vi.fn(),
}));

let studentAccessMock: any;
let isApprovedClassForSchoolMock: any;
let activeServer: any = null;

const mockAutomaticGenerationDatabase = (selectRows: any[], transactionSelectRows: any[] = []) => {
  let generationId = 700;
  const selectSpy = vi.spyOn(db, 'select').mockImplementation(() => ({
    from: () => ({ where: () => Promise.resolve(selectRows.shift() || []) }),
  } as any));
  const insertSpy = vi.spyOn(db, 'insert').mockImplementation(() => ({
    values: (values: any) => ({
      returning: async () => [{ id: ++generationId, ...values }],
    }),
  } as any));
  const transactionSpy = vi.spyOn(db, 'transaction').mockImplementation(async (run: any) => run({
    execute: async () => ({ rows: [{ is_suspended: false }] }),
    select: () => ({
      from: () => ({
        where: () => ({
          for: async () => [{ id: generationId, completedCount: 0, status: 'running' }],
          then: (resolve: any, reject: any) => (
            Promise.resolve(transactionSelectRows).then(resolve, reject)
          ),
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: () => ({
          returning: async () => [{ id: generationId, status: 'completed', completedCount: 1 }],
        }),
      }),
    }),
    insert: () => ({
      values: () => ({ returning: async () => [{}] }),
    }),
  } as any));

  return () => {
    selectSpy.mockRestore();
    insertSpy.mockRestore();
    transactionSpy.mockRestore();
  };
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
    studentAccessMock.getAuthorizedStudents.mockReset();
    isApprovedClassForSchoolMock = module.isApprovedClassForSchool;
    isApprovedClassForSchoolMock.mockReset().mockResolvedValue(true);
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
        body: JSON.stringify({ studentId: 10, termId: 2 }),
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
      from: () => ({ where: vi.fn().mockResolvedValue(queryResults[queryIndex++]) }),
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
        body: JSON.stringify({ classId: 80, termId: 2 }),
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
        body: JSON.stringify({ studentId: 101, termId: 2 }),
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
    const selectRows = Array.from({ length: 6 * 4 }, (_, index) => {
      const step = index % 4;
      if (step === 0) return [{ classId: 53, schoolId: 25 }];
      if (step === 1) return [{ id: 53, academicYearId: 4, schoolId: 25 }];
      if (step === 2) {
        return [{ id: 2, academicYearId: 4, startDate: '2025-01-01', endDate: '2025-03-31' }];
      }
      return [];
    });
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
    const generateHandler = vi.fn(async (studentId: number, termId: number) => {
      const bulletinId = 1000 + sourceBulletinIds.length;
      sourceBulletinIds.push(bulletinId);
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
        preparationId: `prep-${input.studentId}-${copyNumber}`,
        officialBulletinId: input.studentId + 5000,
        issuance: {
          id: copyNumber,
          state: 'completed',
          versionId: input.studentId + 9000,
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
        expect(response.status).toBe(201);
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
      expect(retryResponse.status).toBe(201);
      expect(retryBody.officialIssuance.copyNumber).toBe(5);
      expect(generateHandler).toHaveBeenCalledTimes(5);
      expect(issueOfficialAutomatically).toHaveBeenCalledTimes(6);
      expect(callsByStudent.get(10)).toBe(5);
      expect(sourceBulletinIds).toHaveLength(5);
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
