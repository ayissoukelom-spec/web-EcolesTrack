import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { db } from '../db/index.ts';
import { absences, bulletinLines, bulletins, lateArrivals } from '../db/schema.ts';
import {
  createDbBulletinReadService,
  registerBulletinReadRoutes,
  type BulletinDetailResponse,
  type BulletinListResponse,
  type BulletinReadActor,
  type BulletinReadService,
} from './bulletinReadApi';

const { mockedDb } = vi.hoisted(() => ({
  mockedDb: {
    select: vi.fn(),
  },
}));

vi.mock('../db/index.ts', () => ({ db: mockedDb }));

const baseActor: BulletinReadActor = {
  role: 'school_admin',
  schoolId: 1,
};

const baseListResponse: BulletinListResponse = {
  page: 1,
  pageSize: 20,
  total: 1,
  items: [
    {
      id: 1,
      studentId: 10,
      studentName: 'Alice Dupont',
      classId: 3,
      className: '3ème A',
      schoolYearId: 100,
      schoolYearName: '2025-2026',
      termId: 7,
      termName: 'Trimestre 1',
      average: 14.5,
      rank: 2,
      mention: 'Bien',
      appreciation: 'Très bon trimestre',
      generatedAt: '2026-06-26T08:00:00.000Z',
      createdAt: '2026-06-26T08:00:00.000Z',
      updatedAt: '2026-06-26T08:00:00.000Z',
    },
  ],
};

const baseDetailResponse: BulletinDetailResponse = {
  id: 1,
  studentId: 10,
  studentName: 'Alice Dupont',
  classId: 3,
  className: '3ème A',
  schoolYearId: 100,
  schoolYearName: '2025-2026',
  termId: 7,
  termName: 'Trimestre 1',
  termStartDate: null,
  termEndDate: null,
  average: 14.5,
  totalPoints: 58,
  totalCoefficients: 4,
  rank: 2,
  mention: 'Bien',
  appreciation: 'Très bon trimestre',
  absences: 0,
  retards: 0,
  generatedAt: '2026-06-26T08:00:00.000Z',
  createdAt: '2026-06-26T08:00:00.000Z',
  updatedAt: '2026-06-26T08:00:00.000Z',
  lines: [
    {
      id: 1,
      bulletinId: 1,
      subjectId: null,
      subjectName: 'Mathématiques',
      coefficient: 2,
      average: 15,
      teacherComment: null,
      rank: null,
      createdAt: '2026-06-26T08:00:00.000Z',
    },
  ],
};

const createApp = (
  service: BulletinReadService,
  options?: {
    actor?: BulletinReadActor;
    listAccessAllowed?: boolean;
    detailAccessAllowed?: boolean;
  },
) => {
  const app = express();

  const actor = options?.actor ?? baseActor;
  const listAccessAllowed = options?.listAccessAllowed ?? true;
  const detailAccessAllowed = options?.detailAccessAllowed ?? true;

  registerBulletinReadRoutes(app, {
    verifyMiddleware: (req: any, _res, next) => {
      req.user = { uid: 'test-user' };
      next();
    },
    listAccessMiddleware: (_req: any, res: any, next: any) => {
      if (!listAccessAllowed) return res.status(403).json({ error: 'Forbidden' });
      return next();
    },
    detailAccessMiddleware: (_req: any, res: any, next: any) => {
      if (!detailAccessAllowed) return res.status(403).json({ error: 'Forbidden' });
      return next();
    },
    resolveActor: async () => actor,
    readService: service,
  });

  return app;
};

let activeServer: any = null;

afterEach(async () => {
  if (activeServer) {
    await new Promise<void>((resolve) => activeServer.close(() => resolve()));
    activeServer = null;
  }
});

const withServer = async (app: express.Express): Promise<string> => {
  await new Promise<void>((resolve) => {
    activeServer = app.listen(0, () => resolve());
  });
  const address = activeServer.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return `http://127.0.0.1:${port}`;
};

describe('bulletin read API routes', () => {
  it('récupère la liste paginée des bulletins persistés', async () => {
    const service: BulletinReadService = {
      list: async () => baseListResponse,
      getById: async () => baseDetailResponse,
    };

    const app = createApp(service);
    const baseUrl = await withServer(app);

    const response = await fetch(`${baseUrl}/api/bulletins?page=1&pageSize=20&termId=7`);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.total).toBe(1);
    expect(payload.items[0].id).toBe(1);
    expect(payload.items[0].termId).toBe(7);
  });

  it('keeps a former student bulletin available through the history read route', async () => {
    const formerBulletin = {
      ...baseListResponse,
      items: [{ ...baseListResponse.items[0], id: 15, studentId: 15, studentName: 'Former Student' }],
    };
    const service: BulletinReadService = {
      list: async (_actor, filters) => {
        expect(filters.studentId).toBe(15);
        return formerBulletin;
      },
      getById: async () => baseDetailResponse,
    };

    const app = createApp(service);
    const baseUrl = await withServer(app);
    const response = await fetch(`${baseUrl}/api/bulletins?studentId=15`);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.items[0]).toMatchObject({ studentId: 15, studentName: 'Former Student' });
  });

  it('récupère un bulletin complet avec ses lignes', async () => {
    const service: BulletinReadService = {
      list: async () => baseListResponse,
      getById: async (actor, id) => (actor.schoolId === 1 && id === 1 ? baseDetailResponse : null),
    };

    const app = createApp(service);
    const baseUrl = await withServer(app);

    const response = await fetch(`${baseUrl}/api/bulletins/1`);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.id).toBe(1);
    expect(payload.lines).toHaveLength(1);
    expect(payload.lines[0].subjectName).toBe('Mathématiques');
  });

  it('retourne 404 si le bulletin n existe pas', async () => {
    const service: BulletinReadService = {
      list: async () => baseListResponse,
      getById: async () => null,
    };

    const app = createApp(service);
    const baseUrl = await withServer(app);

    const response = await fetch(`${baseUrl}/api/bulletins/99999`);
    const payload = await response.json();

    expect(response.status).toBe(404);
    expect(payload.error).toBe('Bulletin not found');
  });

  it('refuse la liste quand le rôle n est pas autorisé', async () => {
    const service: BulletinReadService = {
      list: async () => baseListResponse,
      getById: async () => null,
    };

    const app = createApp(service, {
      actor: { role: 'parent', schoolId: 1 },
      listAccessAllowed: false,
    });
    const baseUrl = await withServer(app);

    const response = await fetch(`${baseUrl}/api/bulletins`);
    const payload = await response.json();

    expect(response.status).toBe(403);
    expect(payload.error).toBe('Forbidden');
  });

  it('autorise la lecture détail pour owner', async () => {
    const service: BulletinReadService = {
      list: async () => baseListResponse,
      getById: async () => baseDetailResponse,
    };

    const app = createApp(service, {
      actor: { role: 'parent', schoolId: 1 },
      detailAccessAllowed: true,
    });
    const baseUrl = await withServer(app);

    const response = await fetch(`${baseUrl}/api/bulletins/1`);
    expect(response.status).toBe(200);
  });

  it('interdit la lecture détail d un bulletin autre élève', async () => {
    const service: BulletinReadService = {
      list: async () => baseListResponse,
      getById: async () => baseDetailResponse,
    };

    const app = createApp(service, {
      actor: { role: 'parent', schoolId: 1 },
      detailAccessAllowed: false,
    });
    const baseUrl = await withServer(app);

    const response = await fetch(`${baseUrl}/api/bulletins/1`);
    const payload = await response.json();

    expect(response.status).toBe(403);
    expect(payload.error).toBe('Forbidden');
  });
});

describe('bulletin absence classification', () => {
  it('excludes a declaration-linked absence from the unjustified bulletin count', async () => {
    let absenceCondition: any;
    const header = {
      id: 1,
      studentId: 10,
      studentFirstName: 'Alice',
      studentLastName: 'Dupont',
      classId: 3,
      className: '3ème A',
      schoolYearId: 100,
      schoolYearName: '2025-2026',
      termId: 7,
      termName: 'Trimestre 1',
      termStartDateSnapshot: null,
      termEndDateSnapshot: null,
      unjustifiedAbsencesCount: null,
      unjustifiedLateArrivalMinutes: null,
      currentTermStartDate: '2026-01-01',
      currentTermEndDate: '2026-06-30',
      average: 14.5,
      totalPoints: 58,
      totalCoefficients: 4,
      rank: 2,
      mention: 'Bien',
      appreciation: 'Très bon trimestre',
      calculationSnapshot: {
        calculationVersion: 1,
        sourceFingerprint: 'a'.repeat(64),
      },
      generatedAt: null,
      createdAt: null,
      updatedAt: null,
    };
    const selectSpy = vi.spyOn(db, 'select').mockImplementation((() => {
      let table: any;
      const query: any = {
        from(value: any) { table = value; return query; },
        innerJoin() { return query; },
        where(condition: any) {
          if (table === absences) absenceCondition = condition;
          return query;
        },
        orderBy() { return query; },
        limit() { return query; },
        offset() { return query; },
        then(resolve: (value: any) => void, reject: (reason?: any) => void) {
          const rows = table === bulletins ? [header]
            : table === absences ? [{ count: 0 }]
              : table === lateArrivals ? [{ total: 0 }]
                : table === bulletinLines ? [] : [];
          return Promise.resolve(rows).then(resolve, reject);
        },
      };
      return query;
    }) as any);

    try {
      const result = await createDbBulletinReadService().getById({ role: 'school_admin', schoolId: 1 }, 1);
      const generatedSql = new PgDialect().sqlToQuery(absenceCondition).sql.toLowerCase();

      expect(result?.absences).toBe(0);
      expect(result?.calculationSnapshot).toEqual({
        calculationVersion: 1,
        sourceFingerprint: 'a'.repeat(64),
      });
      expect(generatedSql).toContain('declaration_id');
      expect(generatedSql).toMatch(/declaration_id"\s+is null/);
    } finally {
      selectSpy.mockRestore();
    }
  });

  it('excludes approved late-arrival justifications through a correlated anti-join', async () => {
    let lateArrivalCondition: any;
    const header = {
      id: 1,
      studentId: 10,
      studentFirstName: 'Alice',
      studentLastName: 'Dupont',
      studentMatricule: null,
      studentGender: null,
      studentStatus: null,
      classId: 3,
      className: '3ème A',
      schoolYearId: 100,
      schoolYearName: '2025-2026',
      termId: 7,
      termName: 'Trimestre 1',
      termStartDateSnapshot: null,
      termEndDateSnapshot: null,
      unjustifiedAbsencesCount: null,
      unjustifiedLateArrivalMinutes: null,
      currentTermStartDate: '2026-01-01',
      currentTermEndDate: '2026-06-30',
      average: 14.5,
      totalPoints: 58,
      totalCoefficients: 4,
      rank: 2,
      mention: 'Bien',
      appreciation: null,
      generatedAt: null,
      createdAt: null,
      updatedAt: null,
    };
    const selectSpy = vi.spyOn(db, 'select').mockImplementation((() => {
      let table: any;
      const query: any = {
        from(value: any) { table = value; return query; },
        innerJoin() { return query; },
        where(condition: any) {
          if (table === lateArrivals) lateArrivalCondition = condition;
          return query;
        },
        orderBy() { return query; },
        limit() { return query; },
        offset() { return query; },
        then(resolve: (value: any) => void, reject: (reason?: any) => void) {
          const rows = table === bulletins ? [header]
            : table === lateArrivals ? [{ total: 15 }]
              : table === bulletinLines ? [] : [];
          return Promise.resolve(rows).then(resolve, reject);
        },
      };
      return query;
    }) as any);

    try {
      const result = await createDbBulletinReadService().getById({ role: 'super_admin' }, 1);
      const generated = new PgDialect().sqlToQuery(lateArrivalCondition);
      const generatedSql = generated.sql.toLowerCase();

      expect(result?.retards).toBe(15);
      expect(generatedSql).toContain('not exists');
      expect(generatedSql).toContain('late_arrival_justifications');
      expect(generatedSql).toContain('late_arrival_id');
      expect(generatedSql).toContain('status in');
      expect(generated.params).toContain('APPROVED');
      expect(generatedSql).not.toContain('late_arrival_justification_events');
    } finally {
      selectSpy.mockRestore();
    }
  });
});
