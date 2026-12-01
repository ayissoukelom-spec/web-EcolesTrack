import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  auditEvents,
  classes,
  classTeachers,
  schoolClasses,
  schoolSubjects,
  subjects,
  teacherClassSubjects,
  teacherSubjects,
  teachers,
  userSchools,
  users,
} from '../src/db/schema.ts';

const mockState: any = {
  users: [],
  teacherProfiles: [],
  memberships: [],
  classes: [],
  schoolClasses: [],
  subjects: [],
  schoolSubjects: [],
  teacherSubjects: [],
  teacherClassSubjects: [],
  classTeachers: [],
  auditEvents: [],
  executeCalls: [] as any[],
  failAssignmentInsert: false,
};

const tableRows = (table: any): any[] => {
  if (table === users) return mockState.users;
  if (table === teachers) return mockState.teacherProfiles;
  if (table === userSchools) return mockState.memberships;
  if (table === classes) return mockState.classes;
  if (table === schoolClasses) return mockState.schoolClasses;
  if (table === subjects) return mockState.subjects;
  if (table === schoolSubjects) return mockState.schoolSubjects;
  if (table === teacherSubjects) return mockState.teacherSubjects;
  if (table === teacherClassSubjects) return mockState.teacherClassSubjects;
  if (table === classTeachers) return mockState.classTeachers;
  if (table === auditEvents) return mockState.auditEvents;
  return [];
};

const conditionParts = (condition: any) => {
  if (!condition) return { sql: '', params: [] as any[] };
  return new PgDialect().sqlToQuery(condition);
};

const rowsMatching = (table: any, rows: any[], condition: any) => {
  const query = conditionParts(condition);
  const equalityConditions = Array.from(
    query.sql.matchAll(/"[^"]+"\."([^"]+)"\s*=\s*\$(\d+)/g),
    (match: any) => ({
      key: match[1].replace(/_([a-z])/g, (_: string, letter: string) => letter.toUpperCase()),
      value: query.params[Number(match[2]) - 1],
    }),
  );
  let filtered = rows.filter((row) => equalityConditions.every(({ key, value }) => (
    !(key in row) || row[key] === value
  )));

  if (table === subjects) {
    const subjectIds = query.params.flat(Infinity).filter((value: any) => typeof value === 'number');
    if (query.sql.includes('"subjects"."id" in')) {
      filtered = filtered.filter((row) => subjectIds.includes(row.id));
    }
    filtered = filtered.filter((row) => (
      row.schoolId === 1
      || mockState.schoolSubjects.some((approval: any) => (
        approval.subjectId === row.id && approval.schoolId === 1 && approval.status === 'approved'
      ))
    ));
  }
  if (table === userSchools && query.sql.includes('is_active')) {
    filtered = filtered.filter((row) => row.isActive !== false);
  }
  return filtered;
};

const createSelectBuilder = () => {
  const builder: any = {
    table: null as any,
    condition: null as any,
    from(table: any) {
      builder.table = table;
      return builder;
    },
    where(condition: any) {
      builder.condition = condition;
      return builder;
    },
    leftJoin() { return builder; },
    innerJoin() { return builder; },
    limit() { return builder; },
    for() { return builder; },
    then(resolve: (value: any) => void, reject: (reason?: any) => void) {
      return Promise.resolve(rowsMatching(builder.table, tableRows(builder.table), builder.condition))
        .then(resolve, reject);
    },
    catch(reject: (reason?: any) => void) { return Promise.resolve([]).catch(reject); },
    finally(callback: () => void) { return Promise.resolve([]).finally(callback); },
  };
  return builder;
};

const nextRowId = (rows: any[]) => rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1;

const mockDb: any = {
  select: () => createSelectBuilder(),
  insert: (table: any) => ({
    values: (input: any) => ({
      returning: async () => {
        if (table === teacherClassSubjects && mockState.failAssignmentInsert) {
          throw new Error('simulated assignment persistence failure');
        }
        const values = Array.isArray(input) ? input : [input];
        const rows = tableRows(table);
        const created = values.map((value: any) => ({ id: nextRowId(rows), ...value }));
        rows.push(...created);
        return created;
      },
    }),
  }),
  update: (table: any) => ({
    set: (values: Record<string, any>) => ({
      where: (condition: any) => ({
        returning: async () => {
          const matching = rowsMatching(table, tableRows(table), condition);
          matching.forEach((row) => Object.assign(row, values));
          return matching;
        },
      }),
    }),
  }),
  delete: (table: any) => ({
    where: (condition: any) => ({
      returning: async () => {
        const rows = tableRows(table);
        const deleted = rowsMatching(table, rows, condition);
        for (const row of deleted) {
          const index = rows.indexOf(row);
          if (index >= 0) rows.splice(index, 1);
        }
        return deleted;
      },
    }),
  }),
  transaction: async (callback: (tx: any) => Promise<any>) => {
    const stateKeys = [
      'users', 'teacherProfiles', 'memberships', 'classes', 'schoolClasses', 'subjects',
      'schoolSubjects', 'teacherSubjects', 'teacherClassSubjects', 'classTeachers', 'auditEvents',
    ];
    const snapshot = Object.fromEntries(stateKeys.map((key) => (
      [key, JSON.parse(JSON.stringify(mockState[key]))]
    )));
    try {
      return await callback({ ...mockDb });
    } catch (error) {
      stateKeys.forEach((key) => { mockState[key] = snapshot[key]; });
      throw error;
    }
  },
  execute: async (query: any) => {
    mockState.executeCalls.push(query);
    return [];
  },
};

vi.mock('../src/db/index.ts', () => ({ db: mockDb }));
vi.mock('../src/db', () => ({ db: mockDb }));
vi.mock('src/db/index.ts', () => ({ db: mockDb }));
vi.mock('src/db', () => ({ db: mockDb }));

vi.mock('../src/middleware/auth.ts', async () => {
  const actual = await vi.importActual('../src/middleware/auth.ts');
  return {
    ...actual,
    requireAuth(req: any, _res: any, next: () => void) {
      const uid = String(req.headers['x-simulated-uid'] || 'actor-user');
      const role = String(req.headers['x-simulated-role'] || 'super_admin');
      const schoolId = req.headers['x-simulated-school-id']
        ? Number(req.headers['x-simulated-school-id'])
        : null;
      const id = req.headers['x-simulated-user-id'] ? Number(req.headers['x-simulated-user-id']) : 1;
      req.user = { uid, role, schoolId, id, simulated: true };
      if (!mockState.users.some((user: any) => user.uid === uid)) {
        mockState.users.unshift({ id, uid, role, schoolId, name: 'Actor', isDeleted: false });
      }
      next();
    },
  };
});

vi.mock('src/middleware/auth', async () => {
  const actual = await vi.importActual('../src/middleware/auth.ts');
  return {
    ...actual,
    requireAuth(req: any, _res: any, next: () => void) {
      const uid = String(req.headers['x-simulated-uid'] || 'actor-user');
      const role = String(req.headers['x-simulated-role'] || 'super_admin');
      const schoolId = req.headers['x-simulated-school-id']
        ? Number(req.headers['x-simulated-school-id'])
        : null;
      const id = req.headers['x-simulated-user-id'] ? Number(req.headers['x-simulated-user-id']) : 1;
      req.user = { uid, role, schoolId, id, simulated: true };
      if (!mockState.users.some((user: any) => user.uid === uid)) {
        mockState.users.unshift({ id, uid, role, schoolId, name: 'Actor', isDeleted: false });
      }
      next();
    },
  };
});

const makePayload = (account?: Record<string, unknown>) => ({
  ...(account ? { account } : {}),
  profile: { phone: '+22890000000', specialization: 'Mathématiques' },
  assignments: {
    subjectIds: [20],
    classIds: [10],
    classSelectionScopeIds: [10],
    teachingAssignments: [{ classId: 10, subjectId: 20 }],
    teachingAssignmentScope: [],
  },
});

const setupTarget = (
  role: string,
  extraMemberships: Array<{ role: string; schoolId?: number; isActive?: boolean | null }> = [],
) => {
  mockState.users = [
    { id: 1, uid: 'actor-user', role: 'super_admin', name: 'Actor', email: 'actor@example.test', isDeleted: false },
    {
      id: 2,
      uid: 'target-user',
      role,
      name: 'Target Teacher',
      email: role === 'parent' ? null : 'target@example.test',
      lastName: 'Target',
      firstNames: 'Teacher',
      phone: '+22890000001',
      gender: 'F',
      isDeleted: false,
    },
  ];
  mockState.teacherProfiles = [{
    id: 77,
    userId: 2,
    schoolId: 1,
    phone: '+22890000001',
    specialization: null,
  }];
  mockState.memberships = [
    { id: 1, userId: 2, schoolId: 1, role: 'teacher', isActive: true },
    ...extraMemberships.map((membership, index) => ({
      id: index + 2,
      userId: 2,
      schoolId: membership.schoolId ?? 1,
      role: membership.role,
      isActive: membership.isActive ?? true,
    })),
  ];
  mockState.classes = [{ id: 10, schoolId: 1, name: 'Class A' }];
  mockState.schoolClasses = [];
  mockState.subjects = [{ id: 20, schoolId: 1, name: 'Mathématiques' }];
  mockState.schoolSubjects = [];
  mockState.teacherSubjects = [];
  mockState.teacherClassSubjects = [];
  mockState.classTeachers = [];
  mockState.auditEvents = [];
  mockState.executeCalls = [];
  mockState.failAssignmentInsert = false;
};

describe('PUT /api/admin/teacher-profiles/:teacherProfileId', () => {
  let app: any;

  beforeAll(async () => {
    const serverModule = await import('../server.ts');
    app = await serverModule.createApp();
  });

  beforeEach(() => {
    setupTarget('teacher');
  });

  it.each([
    ['school_admin', [{ role: 'school_admin' }], false],
    ['school_accountant', [{ role: 'school_accountant' }], false],
    ['parent', [{ role: 'parent' }], true],
    ['teacher', [], true],
  ])('updates pedagogical fields for a %s account without changing its functions', async (role, functions, includeAccount) => {
    setupTarget(role, functions as any);
    const membershipsBefore = JSON.parse(JSON.stringify(mockState.memberships));
    const payload = makePayload(includeAccount ? {
      email: role === 'parent' ? '' : 'target@example.test',
      name: 'Target Teacher',
      lastName: 'Target',
      firstNames: 'Teacher',
      gender: 'F',
    } : undefined);

    const response = await request(app)
      .put('/api/admin/teacher-profiles/77')
      .set('x-simulated-role', 'super_admin')
      .send(payload)
      .expect(200);

    expect(response.body.teachingAssignments).toEqual([{ classId: 10, subjectId: 20 }]);
    expect(mockState.teacherProfiles[0]).toMatchObject({
      id: 77,
      userId: 2,
      schoolId: 1,
      phone: '+22890000000',
      specialization: 'Mathématiques',
    });
    expect(mockState.teacherClassSubjects).toEqual([
      expect.objectContaining({ teacherId: 77, schoolId: 1, classId: 10, subjectId: 20, isActive: true }),
    ]);
    expect(mockState.teacherSubjects).toEqual([
      expect.objectContaining({ teacherId: 77, schoolId: 1, subjectId: 20 }),
    ]);
    expect(mockState.classTeachers).toEqual([
      expect.objectContaining({ teacherId: 77, schoolId: 1, classId: 10 }),
    ]);
    expect(mockState.users.find((user: any) => user.id === 2).role).toBe(role);
    expect(mockState.memberships).toEqual(membershipsBefore);
    expect(mockState.executeCalls).toHaveLength(0);
  });

  it('accepts a NULL teacher-function isActive value as active', async () => {
    setupTarget('parent', [{ role: 'parent' }]);
    mockState.memberships[0].isActive = null;

    await request(app)
      .put('/api/admin/teacher-profiles/77')
      .set('x-simulated-role', 'super_admin')
      .send(makePayload())
      .expect(200);
  });

  it('rejects a teacher function that is inactive', async () => {
    mockState.memberships[0].isActive = false;

    await request(app)
      .put('/api/admin/teacher-profiles/77')
      .set('x-simulated-role', 'super_admin')
      .send(makePayload())
      .expect(409);

    expect(mockState.teacherClassSubjects).toHaveLength(0);
  });

  it('rejects cross-school edits by school operations roles', async () => {
    setupTarget('teacher');
    mockState.users[0] = {
      id: 1,
      uid: 'actor-user',
      role: 'school_admin',
      name: 'Actor',
      schoolId: 1,
      isDeleted: false,
    };
    mockState.memberships.push({ id: 3, userId: 1, schoolId: 1, role: 'school_admin', isActive: true });

    await request(app)
      .put('/api/admin/teacher-profiles/77')
      .set('x-simulated-role', 'school_admin')
      .set('x-simulated-school-id', '2')
      .send(makePayload())
      .expect(403);

    expect(mockState.teacherClassSubjects).toHaveLength(0);
  });

  it('requires an active same-school function for the editing school administrator', async () => {
    setupTarget('teacher');
    mockState.users[0] = {
      id: 1,
      uid: 'actor-user',
      role: 'school_admin',
      name: 'Actor',
      schoolId: 1,
      isDeleted: false,
    };
    mockState.memberships.push({ id: 3, userId: 1, schoolId: 1, role: 'school_admin', isActive: null });

    await request(app)
      .put('/api/admin/teacher-profiles/77')
      .set('x-simulated-role', 'school_admin')
      .set('x-simulated-school-id', '1')
      .send(makePayload())
      .expect(200);

    mockState.memberships.find((membership: any) => membership.userId === 1).isActive = false;
    await request(app)
      .put('/api/admin/teacher-profiles/77')
      .set('x-simulated-role', 'school_admin')
      .set('x-simulated-school-id', '1')
      .send(makePayload())
      .expect(403);
  });

  it('rejects a class that is not part of or approved for the teacher school', async () => {
    mockState.classes[0].schoolId = 2;

    await request(app)
      .put('/api/admin/teacher-profiles/77')
      .set('x-simulated-role', 'super_admin')
      .send(makePayload())
      .expect(400);

    expect(mockState.teacherClassSubjects).toHaveLength(0);
  });

  it('rejects role, function, school, and administrative attributes in the pedagogical payload', async () => {
    for (const extra of [
      { role: 'teacher' },
      { additionalRole: 'school_admin' },
      { schoolId: 2 },
      { account: { role: 'school_admin' } },
    ]) {
      await request(app)
        .put('/api/admin/teacher-profiles/77')
        .set('x-simulated-role', 'super_admin')
        .send({ ...makePayload(), ...extra })
        .expect(400);
    }
    expect(mockState.teacherClassSubjects).toHaveLength(0);
  });

  it('rejects account-identity updates on protected administrative accounts', async () => {
    setupTarget('school_admin', [{ role: 'school_admin' }]);

    await request(app)
      .put('/api/admin/teacher-profiles/77')
      .set('x-simulated-role', 'super_admin')
      .send(makePayload({
        email: 'changed@example.test',
        name: 'Changed',
        lastName: 'Changed',
        firstNames: 'Name',
        gender: 'F',
      }))
      .expect(403);

    expect(mockState.users.find((user: any) => user.id === 2).name).toBe('Target Teacher');
    expect(mockState.teacherProfiles[0].specialization).toBeNull();
  });

  it('protects shared account attributes when an administrative function is secondary', async () => {
    setupTarget('teacher', [{ role: 'school_admin', schoolId: 2 }]);

    await request(app)
      .put('/api/admin/teacher-profiles/77')
      .set('x-simulated-role', 'super_admin')
      .send(makePayload({
        email: 'changed@example.test',
        name: 'Changed',
        lastName: 'Changed',
        firstNames: 'Name',
        gender: 'F',
      }))
      .expect(403);

    const response = await request(app)
      .put('/api/admin/teacher-profiles/77')
      .set('x-simulated-role', 'super_admin')
      .send(makePayload())
      .expect(200);
    expect(response.body.teachingAssignments).toEqual([{ classId: 10, subjectId: 20 }]);
    expect(mockState.users.find((user: any) => user.id === 2).role).toBe('teacher');
  });

  it('rolls back profile changes if assignment persistence fails', async () => {
    setupTarget('teacher');
    mockState.failAssignmentInsert = true;

    await request(app)
      .put('/api/admin/teacher-profiles/77')
      .set('x-simulated-role', 'super_admin')
      .send(makePayload({
        email: 'changed@example.test',
        name: 'Changed Name',
        lastName: 'Changed',
        firstNames: 'Name',
        gender: 'F',
      }))
      .expect(500);

    expect(mockState.teacherProfiles[0].specialization).toBeNull();
    expect(mockState.users.find((user: any) => user.id === 2).name).toBe('Target Teacher');
    expect(mockState.teacherSubjects).toHaveLength(0);
  });
});
