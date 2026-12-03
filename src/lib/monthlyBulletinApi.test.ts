import express from 'express';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { PDFDocument } from 'pdf-lib';
import {
  absences,
  academicYears,
  bulletinGenerations,
  bulletinLines,
  bulletins,
  classes,
  evaluations,
  grades,
  lateArrivals,
  monthlyBulletins,
  officialBulletins,
  schoolTerms,
  schools,
  students,
} from '../db/schema.ts';
import { db } from '../db/index.ts';
import studentAccess, { isApprovedClassForSchool } from './studentAccess';
import {
  calculateMonthlyResults,
  fingerprintMonthlyInputs,
  registerMonthlyBulletinRoutes,
  resolveMonthlyPeriodDates,
} from './monthlyBulletinApi';
import type {
  BulletinEvaluationLike,
  BulletinGradeLike,
  BulletinStudentLike,
} from './bulletinService';

const { mockedDb } = vi.hoisted(() => ({
  mockedDb: {
    select: vi.fn(),
    insert: vi.fn(),
    transaction: vi.fn(),
  },
}));

vi.mock('../db/index.ts', () => ({ db: mockedDb }));
vi.mock('./studentAccess', () => ({
  default: { getAuthorizedStudents: vi.fn() },
  isApprovedClassForSchool: vi.fn(),
}));
vi.mock('./educationStructure.ts', () => ({
  resolveSchoolTermForClass: vi.fn(async () => ({
    term: { id: 7 },
    education: { cycleId: null },
  })),
}));

let activeServer: Server | null = null;
let fixture: MonthlyApiFixture;

interface MonthlyApiFixture {
  monthlyRows: Array<Record<string, any>>;
  monthlyWrites: Array<Record<string, any>>;
  generation: Record<string, any> | null;
  historyRows: Array<Record<string, any>>;
  selectCalls: unknown[];
  insertTables: unknown[];
  updatePayloads: Array<Record<string, unknown>>;
  historySelectResults?: unknown[][];
  gradeRows?: Array<Record<string, unknown>>;
  evaluationRows?: Array<Record<string, any>>;
  schoolTermDates?: { startDate: string; endDate: string };
  classRecord?: Record<string, any>;
  availableSchoolIds?: number[];
  authorizedStudents?: Array<Record<string, any>>;
}

const classStudents: BulletinStudentLike[] = [
  { id: 1, schoolId: 1, classId: 10, firstName: 'Alice', lastName: 'A' },
  { id: 2, schoolId: 1, classId: 10, firstName: 'Binta', lastName: 'B' },
];

const monthlyEvaluations = [
  {
    id: 1, schoolId: 1, classId: 10, termId: 7, subjectId: 4, subject: 'Math',
    title: 'Mensuelle', type: 'evaluation_mensuelle', coefficient: 2, maxScore: 40,
    countInBulletin: false, date: '2026-06-10',
  },
  {
    id: 2, schoolId: 1, classId: 10, termId: 7, subjectId: 4, subject: 'Math',
    title: 'Interrogation', type: 'interrogation', coefficient: 1, maxScore: 20,
    countInBulletin: false, date: '2026-06-11',
  },
  {
    id: 3, schoolId: 1, classId: 10, termId: 7, subjectId: 4, subject: 'Math',
    title: 'Devoir', type: 'devoir', coefficient: 1, maxScore: 20,
    countInBulletin: true, date: '2026-06-12',
  },
];

const defaultGradeRows = [
  { id: 1, evaluationId: 1, studentId: 1, score: '30' },
  { id: 2, evaluationId: 2, studentId: 1, score: '10' },
  { id: 3, evaluationId: 3, studentId: 1, score: '14' },
  { id: 4, evaluationId: 1, studentId: 2, score: '16' },
  { id: 5, evaluationId: 2, studentId: 2, score: '18' },
  { id: 6, evaluationId: 3, studentId: 2, score: '16' },
];

const createSelectBuilder = (resolveRows: (table: unknown) => unknown[]) => {
  let table: unknown;
  const builder: any = {
    from(value: unknown) { table = value; return builder; },
    innerJoin() { return builder; },
    leftJoin() { return builder; },
    where(condition: unknown) { fixture.selectCalls.push(condition); return builder; },
    orderBy() { return builder; },
    limit() { return builder; },
    offset() { return builder; },
    for() { return Promise.resolve(resolveRows(table)); },
    then(resolve: (value: unknown[]) => unknown, reject: (reason: unknown) => unknown) {
      return Promise.resolve(resolveRows(table)).then(resolve, reject);
    },
  };
  return builder;
};

const configureMockDatabase = () => {
  fixture = {
    monthlyRows: [],
    monthlyWrites: [],
    generation: null,
    historyRows: [],
    selectCalls: [],
    insertTables: [],
    updatePayloads: [],
  };
  const mainSelectCounts = new Map<unknown, number>();

  vi.mocked(db.select).mockImplementation(() => createSelectBuilder((table) => {
    const tableCall = mainSelectCounts.get(table) ?? 0;
    mainSelectCounts.set(table, tableCall + 1);
    if (fixture.historySelectResults && table === monthlyBulletins) {
      return fixture.historySelectResults.shift() ?? [];
    }
    if (table === students) {
      return [{ id: 1, classId: 10, schoolId: 1 }];
    }
    if (table === schools) {
      return (fixture.availableSchoolIds ?? [1]).map((id) => ({ id }));
    }
    if (table === classes) {
      return [fixture.classRecord ?? { id: 10, academicYearId: 3, schoolId: 1 }];
    }
    if (table === schoolTerms) {
      return [{
        id: 7,
        academicYearId: 3,
        ...(fixture.schoolTermDates ?? { startDate: '2026-06-01', endDate: '2026-06-30' }),
      }];
    }
    if (table === evaluations) return fixture.evaluationRows ?? monthlyEvaluations;
    if (table === grades) return fixture.gradeRows ?? defaultGradeRows;
    if (table === absences) return [{ count: 0 }];
    if (table === lateArrivals) return [{ total: 0 }];
    if (table === bulletinGenerations) return fixture.generation ? [fixture.generation] : [];
    if (table === monthlyBulletins) return fixture.monthlyRows;
    return [];
  }) as any);

  vi.mocked(db.insert).mockImplementation((table: unknown) => {
    fixture.insertTables.push(table);
    let values: Record<string, any>;
    const builder: any = {
      values(payload: Record<string, any>) { values = payload; return builder; },
      onConflictDoNothing() { return builder; },
      returning: async () => {
        if (table === bulletinGenerations) {
          fixture.generation = { id: 700, ...values };
          return [{ id: 700 }];
        }
        if (table === monthlyBulletins) {
          fixture.monthlyWrites.push(values);
          const row = {
            id: `00000000-0000-4000-8000-${String(fixture.monthlyRows.length + 1).padStart(12, '0')}`,
            ...values,
          };
          fixture.monthlyRows.push(row);
          return [{ id: row.id }];
        }
        return [];
      },
    };
    return builder;
  });

  vi.mocked(db.transaction).mockImplementation(async (run: any) => run({
    select: () => createSelectBuilder((table) => (
      table === bulletinGenerations
        ? [{ expectedCount: fixture.generation?.expectedCount ?? 0 }]
        : table === monthlyBulletins
          ? [{ count: fixture.monthlyRows.length }]
          : []
    )),
    update: () => ({
      set: (payload: Record<string, unknown>) => {
        fixture.updatePayloads.push(payload);
        return { where: async () => undefined };
      },
    }),
  }) as any);

  vi.mocked(studentAccess.getAuthorizedStudents).mockImplementation(async () => (
    (fixture.authorizedStudents ?? classStudents) as any
  ));
  vi.mocked(isApprovedClassForSchool).mockResolvedValue(true);
};

const createMonthlyApiServer = async (actor: { id: number; role: string; schoolId: number | null }) => {
  const app = express();
  app.use(express.json());
  registerMonthlyBulletinRoutes(app, {
    resolveActor: async () => actor,
    verifyMiddleware: ((req: any, _res: any, next: any) => {
      req.user = actor;
      next();
    }) as any,
  });
  const server = app.listen(0);
  activeServer = server;
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return `http://127.0.0.1:${port}`;
};

const closeActiveServer = async () => {
  if (!activeServer) return;
  await new Promise<void>((resolve) => activeServer?.close(() => resolve()));
  activeServer = null;
};

const createMonthlyPdfRow = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  schoolId: 1,
  studentId: 1,
  studentFirstName: 'Alice',
  studentLastName: 'A',
  classId: 10,
  className: '3ème A',
  schoolName: 'École Test',
  schoolOfficialName: null,
  schoolAbbreviation: null,
  schoolAddress: null,
  schoolPhone: null,
  schoolEmail: null,
  principalName: 'KOUASSI Jean',
  principalGender: 'M',
  logoPath: null,
  schoolYearName: '2026-2027',
  termName: 'Trimestre 1',
  termStartDate: '2026-06-01',
  termEndDate: '2026-08-31',
  periodMonth: '2026-06-01',
  average: '13.5000',
  classAverage: '12.7500',
  rank: 1,
  totalPoints: '27.0000',
  totalCoefficients: '2.0000',
  appreciation: 'Bonne progression.',
  unjustifiedAbsencesCount: 1,
  unjustifiedLateArrivalMinutes: 5,
  evaluationSelectionSnapshot: [{ evaluationId: 1, type: 'evaluation_mensuelle' }],
  subjectResultsSnapshot: [{
    subject: 'Mathématiques',
    interrogation: null,
    devoir: null,
    evaluationMensuelle: 13.5,
    average: 13.5,
    coefficient: 2,
    points: 27,
  }],
  calculationParametersSnapshot: {
    classSize: 2,
    periodStartDate: '2026-06-01',
    periodEndDate: '2026-06-30',
  },
  ...overrides,
});

afterEach(async () => {
  await closeActiveServer();
});

beforeEach(() => {
  vi.clearAllMocks();
  configureMockDatabase();
});

describe('monthlyBulletinApi', () => {
  it('limits the calculation period to the intersection of the month and school term', () => {
    expect(resolveMonthlyPeriodDates('2026-06-15', '2026-08-10', '2026-06-01')).toEqual({
      periodStartDate: '2026-06-15',
      periodEndDate: '2026-06-30',
    });
    expect(resolveMonthlyPeriodDates('2026-06-15', '2026-08-10', '2026-08-01')).toEqual({
      periodStartDate: '2026-08-01',
      periodEndDate: '2026-08-10',
    });
    expect(() => resolveMonthlyPeriodDates('2026-06-15', '2026-08-10', '2026-05-01'))
      .toThrow('Le mois demandé ne chevauche pas le terme sélectionné.');
    expect(resolveMonthlyPeriodDates('2026-11-01', '2026-11-30', '2026-11-01')).toEqual({
      periodStartDate: '2026-11-01',
      periodEndDate: '2026-11-30',
    });
  });

  it('accepts valid date-only and local date-time values through November 30 and snapshots their school date', async () => {
    fixture.schoolTermDates = { startDate: '2026-11-01', endDate: '2026-11-30' };
    fixture.evaluationRows = monthlyEvaluations.map((evaluation, index) => ({
      ...evaluation,
      date: ['2026-11-30', '2026-11-30T16:54', '2026-11-30T23:59'][index],
    }));
    const baseUrl = await createMonthlyApiServer({ id: 5, role: 'school_admin', schoolId: 1 });
    const response = await fetch(`${baseUrl}/api/bulletins/generate-monthly`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        studentId: 1,
        termId: 7,
        month: 11,
        year: 2026,
        selectedEvaluationIds: [1, 2, 3],
      }),
    });

    expect(response.status).toBe(201);
    expect(fixture.generation?.monthlySelectionSnapshot.evaluationSelection.map(
      (evaluation: { date: string }) => evaluation.date,
    )).toEqual(['2026-11-30', '2026-11-30', '2026-11-30']);
    expect(fixture.evaluationRows?.map((evaluation) => evaluation.date)).toEqual([
      '2026-11-30',
      '2026-11-30T16:54',
      '2026-11-30T23:59',
    ]);
  });

  it.each([
    ['2026-12-01T00:00', '2026-11-01', '2026-11-30'],
    ['2026-11-31T12:00', '2026-11-01', '2026-11-30'],
    ['2026-11-30T24:00', '2026-11-01', '2026-11-30'],
    ['2026-11-14T09:00', '2026-11-15', '2026-11-30'],
  ])('rejects invalid or out-of-period school date %s', async (date, startDate, endDate) => {
    fixture.schoolTermDates = { startDate, endDate };
    fixture.evaluationRows = monthlyEvaluations.map((evaluation, index) => ({
      ...evaluation,
      date: index === 0 ? date : '2026-11-20',
    }));
    const baseUrl = await createMonthlyApiServer({ id: 5, role: 'school_admin', schoolId: 1 });
    const response = await fetch(`${baseUrl}/api/bulletins/generate-monthly`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        studentId: 1,
        termId: 7,
        month: 11,
        year: 2026,
        selectedEvaluationIds: [1, 2, 3],
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: 'Chaque évaluation sélectionnée doit être datée dans le mois et la période scolaire concernés.',
    });
    expect(fixture.insertTables).toEqual([]);
  });

  it('calculates each student from their own monthly inputs and ranks the shared class cohort', () => {
    const students: BulletinStudentLike[] = [
      { id: 1, schoolId: 1, classId: 10, firstName: 'Alice', lastName: 'A' },
      { id: 2, schoolId: 1, classId: 10, firstName: 'Binta', lastName: 'B' },
    ];
    const evaluations: BulletinEvaluationLike[] = [
      {
        id: 1, schoolId: 1, classId: 10, termId: 7, subject: 'Math', title: 'Mensuelle',
        type: 'evaluation_mensuelle', coefficient: 2, maxScore: 40, countInBulletin: false, date: '2026-06-10',
      },
      {
        id: 2, schoolId: 1, classId: 10, termId: 7, subject: 'Math', title: 'Interrogation',
        type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-11',
      },
      {
        id: 3, schoolId: 1, classId: 10, termId: 7, subject: 'Math', title: 'Devoir',
        type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-12',
      },
    ];
    const grades: BulletinGradeLike[] = [
      { id: 1, evaluationId: 1, studentId: 1, score: '30' },
      { id: 2, evaluationId: 2, studentId: 1, score: '10' },
      { id: 3, evaluationId: 3, studentId: 1, score: '14' },
      { id: 4, evaluationId: 1, studentId: 2, score: '16' },
      { id: 5, evaluationId: 2, studentId: 2, score: '18' },
      { id: 6, evaluationId: 3, studentId: 2, score: '16' },
    ];

    const results = calculateMonthlyResults({
      students,
      evaluations,
      grades,
      attendance: [],
      selection: {
        month: 6,
        year: 2026,
        schoolId: 1,
        classId: 10,
        termId: 7,
        selectedEvaluationIds: [1, 2, 3],
      },
    });

    expect(results.map(({ studentId, average, rank }) => ({ studentId, average, rank }))).toEqual([
      { studentId: 1, average: 13.5, rank: 1 },
      { studentId: 2, average: 12.5, rank: 2 },
    ]);
    expect(results.map((result) => result.classAverage)).toEqual([13, 13]);
    expect(results.map((result) => result.subjectResults[0])).toEqual([
      expect.objectContaining({ coefficient: 2, average: 13.5, points: 27, classAverage: 13 }),
      expect.objectContaining({ coefficient: 2, average: 12.5, points: 25, classAverage: 13 }),
    ]);
  });

  it('uses each student’s best-N interrogations for monthly averages, ranks and saved traces', () => {
    const evaluations: BulletinEvaluationLike[] = [
      { id: 11, schoolId: 1, classId: 10, termId: 7, subjectId: 4, subject: 'Math', title: 'A', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-10' },
      { id: 12, schoolId: 1, classId: 10, termId: 7, subjectId: 4, subject: 'Math', title: 'B', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-11' },
      { id: 13, schoolId: 1, classId: 10, termId: 7, subjectId: 4, subject: 'Math', title: 'C', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-12' },
      { id: 14, schoolId: 1, classId: 10, termId: 7, subjectId: 4, subject: 'Math', title: 'Mensuelle', type: 'evaluation_mensuelle', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-13' },
    ];
    const grades: BulletinGradeLike[] = [
      { id: 11, evaluationId: 11, studentId: 1, score: '8' },
      { id: 12, evaluationId: 12, studentId: 1, score: '14' },
      { id: 13, evaluationId: 13, studentId: 1, score: '18' },
      { id: 14, evaluationId: 14, studentId: 1, score: '16' },
      { id: 15, evaluationId: 11, studentId: 2, score: '18' },
      { id: 16, evaluationId: 12, studentId: 2, score: '5' },
      { id: 17, evaluationId: 13, studentId: 2, score: '10' },
      { id: 18, evaluationId: 14, studentId: 2, score: '14' },
    ];

    const results = calculateMonthlyResults({
      students: classStudents,
      evaluations,
      grades,
      attendance: [],
      selection: {
        month: 6,
        year: 2026,
        schoolId: 1,
        classId: 10,
        termId: 7,
        selectedEvaluationIds: [11, 12, 13, 14],
      },
      interrogationBySubject: { 'subject:4': { mode: 'best_n', count: 2 } },
    });

    expect(results.map((result) => ({ average: result.average, rank: result.rank }))).toEqual([
      { average: 16, rank: 1 },
      { average: 14, rank: 2 },
    ]);
    expect(results.map((result) => result.subjectResults[0])).toEqual([
      expect.objectContaining({
        interrogation: 16,
        average: 16,
        interrogationCandidateEvaluationIds: [11, 12, 13],
        retainedInterrogationEvaluationIds: [12, 13],
      }),
      expect.objectContaining({
        interrogation: 14,
        average: 14,
        interrogationCandidateEvaluationIds: [11, 12, 13],
        retainedInterrogationEvaluationIds: [11, 13],
      }),
    ]);
  });

  it('keeps the historical monthly version 1 score rules while version 2 excludes out-of-range interrogations', () => {
    const input = {
      students: [classStudents[0]!],
      evaluations: [
        {
          id: 1,
          classId: 10,
          schoolId: 1,
          termId: 7,
          subjectId: 4,
          subject: 'Math',
          title: 'Mensuelle',
          type: 'evaluation_mensuelle',
          coefficient: 1,
          maxScore: 20,
          countInBulletin: false,
          date: '2026-06-10',
        },
        {
          id: 2,
          classId: 10,
          schoolId: 1,
          termId: 7,
          subjectId: 4,
          subject: 'Math',
          title: 'Interrogation',
          type: 'interrogation',
          coefficient: 1,
          maxScore: 20,
          countInBulletin: false,
          date: '2026-06-11',
        },
      ],
      grades: [
        { id: 1, evaluationId: 1, studentId: 1, score: '10' },
        { id: 2, evaluationId: 2, studentId: 1, score: '21' },
      ],
      attendance: [],
      selection: {
        month: 6,
        year: 2026,
        schoolId: 1,
        classId: 10,
        termId: 7,
        selectedEvaluationIds: [1, 2],
      },
    };

    const historical = calculateMonthlyResults({ ...input, calculationVersion: 1 })[0]!;
    const current = calculateMonthlyResults({ ...input, calculationVersion: 2 })[0]!;

    expect(historical.evaluationResults.find((evaluation) => evaluation.evaluationId === 2)).toMatchObject({
      rawScore: 21,
      countedInAverage: true,
    });
    expect(current.evaluationResults.find((evaluation) => evaluation.evaluationId === 2)).toMatchObject({
      rawScore: 21,
      originalScore: '21',
      countedInAverage: false,
      excludedReason: 'score-out-of-range',
    });
  });

  it('fingerprints monthly inputs without depending on array ordering', () => {
    const base = {
      schoolId: 1,
      classId: 10,
      schoolYearId: 3,
      termId: 7,
      periodMonth: '2026-06-01',
      periodStartDate: '2026-06-01',
      periodEndDate: '2026-06-30',
      studentIds: [2, 1],
      evaluations: [
        { id: 2, classId: 10, schoolId: 1, termId: 7, subject: 'Math', title: 'Devoir', type: 'devoir', coefficient: 1, maxScore: 20, date: '2026-06-12' },
        { id: 1, classId: 10, schoolId: 1, termId: 7, subject: 'Math', title: 'Mensuelle', type: 'evaluation_mensuelle', coefficient: 2, maxScore: 20, date: '2026-06-10' },
      ],
      grades: [
        { id: 2, evaluationId: 2, studentId: 1, score: '14' },
        { id: 1, evaluationId: 1, studentId: 1, score: '15' },
      ],
      attendance: [{ studentId: 1, unjustifiedAbsencesCount: 1, unjustifiedLateArrivalMinutes: 5 }],
    };

    const reordered = {
      ...base,
      studentIds: [...base.studentIds].reverse(),
      evaluations: [...base.evaluations].reverse(),
      grades: [...base.grades].reverse(),
    };
    expect(fingerprintMonthlyInputs(base)).toBe(fingerprintMonthlyInputs(reordered));
    expect(fingerprintMonthlyInputs({
      ...base,
      evaluations: base.evaluations.map((evaluation) => (
        evaluation.id === 1 ? { ...evaluation, date: `${evaluation.date}T16:54` } : evaluation
      )),
    })).toBe(fingerprintMonthlyInputs(base));
    expect(fingerprintMonthlyInputs({
      ...base,
      grades: base.grades.map((grade) => (
        grade.id === 1 ? { ...grade, score: '16' } : grade
      )),
    })).not.toBe(fingerprintMonthlyInputs(base));
  });

  it('persists individual and collective runs only in the monthly result table', async () => {
    const actor = { id: 5, role: 'school_admin', schoolId: 1 };
    const baseRequest = {
      termId: 7,
      month: 6,
      year: 2026,
      selectedEvaluationIds: [1, 2, 3],
    };

    const individualBaseUrl = await createMonthlyApiServer(actor);
    const individualResponse = await fetch(`${individualBaseUrl}/api/bulletins/generate-monthly`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...baseRequest, studentId: 1 }),
    });
    const individualPayload = await individualResponse.json();

    expect(individualResponse.status).toBe(201);
    expect(individualPayload).toMatchObject({ generationType: 'monthly', expectedCount: 1, completedCount: 1 });
    expect(fixture.generation?.monthlySelectionSnapshot.calculationParameters).toMatchObject({
      generationMode: 'individual',
      targetStudentId: 1,
      classSize: 2,
    });
    expect(fixture.monthlyWrites.map((row) => row.studentId)).toEqual([1]);
    expect(fixture.insertTables).toEqual([bulletinGenerations, monthlyBulletins]);
    expect(fixture.insertTables).not.toContain(bulletins);
    expect(fixture.insertTables).not.toContain(bulletinLines);
    expect(fixture.insertTables).not.toContain(officialBulletins);
    expect(fixture.updatePayloads.every((payload) => !('monthlySelectionSnapshot' in payload))).toBe(true);
    expect(monthlyEvaluations.map((evaluation) => evaluation.countInBulletin)).toEqual([false, false, true]);

    await closeActiveServer();
    configureMockDatabase();

    const classBaseUrl = await createMonthlyApiServer(actor);
    const classResponse = await fetch(`${classBaseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...baseRequest, classId: 10 }),
    });
    const classPayload = await classResponse.json();

    expect(classResponse.status).toBe(201);
    expect(classPayload).toMatchObject({ generationType: 'monthly', expectedCount: 2, completedCount: 2 });
    expect(fixture.generation?.monthlySelectionSnapshot.calculationParameters).toMatchObject({
      generationMode: 'class',
      targetStudentId: null,
      studentIds: [1, 2],
    });
    expect(fixture.monthlyWrites.map((row) => row.studentId)).toEqual([1, 2]);
    expect(fixture.insertTables).toEqual([bulletinGenerations, monthlyBulletins, monthlyBulletins]);
    expect(fixture.insertTables).not.toContain(bulletins);
    expect(fixture.insertTables).not.toContain(bulletinLines);
    expect(fixture.insertTables).not.toContain(officialBulletins);
    expect(fixture.updatePayloads.every((payload) => !('monthlySelectionSnapshot' in payload))).toBe(true);
    expect(monthlyEvaluations.map((evaluation) => evaluation.countInBulletin)).toEqual([false, false, true]);
  });

  it('requires a selected school for Super Admin class generation without persisting the rejected attempt', async () => {
    fixture.classRecord = { id: 10, academicYearId: 3, schoolId: null };
    fixture.authorizedStudents = [
      { id: 1, classId: 10, schoolId: 1, firstName: 'Alice', lastName: 'A' },
      { id: 2, classId: 10, schoolId: 2, firstName: 'Binta', lastName: 'B' },
    ];
    const baseUrl = await createMonthlyApiServer({ id: 5, role: 'super_admin', schoolId: null });
    const request = {
      classId: 10,
      termId: 7,
      month: 6,
      year: 2026,
      selectedEvaluationIds: [1, 2, 3],
    };

    const rejectedResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });

    expect(rejectedResponse.status).toBe(400);
    expect(await rejectedResponse.json()).toMatchObject({
      code: 'MONTHLY_BULLETIN_SCHOOL_SCOPE_REQUIRED',
    });
    expect(fixture.insertTables).toEqual([]);
    expect(fixture.generation).toBeNull();

    const validResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request, schoolId: 1 }),
    });

    expect(validResponse.status).toBe(201);
    expect(fixture.monthlyWrites.map((row) => row.schoolId)).toEqual([1]);
    expect(fixture.monthlyWrites.map((row) => row.studentId)).toEqual([1]);
  });

  it('keeps monthly collective generation inside the School Admin server scope', async () => {
    const baseUrl = await createMonthlyApiServer({ id: 5, role: 'school_admin', schoolId: 1 });
    const response = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schoolId: 2,
        classId: 10,
        termId: 7,
        month: 6,
        year: 2026,
        selectedEvaluationIds: [1, 2, 3],
      }),
    });

    expect(response.status).toBe(403);
    expect(fixture.insertTables).toEqual([]);
    expect(studentAccess.getAuthorizedStudents).not.toHaveBeenCalled();
  });

  it.each([1, 2])(
    'isolates monthly collective results for a shared global class with %i selected-school student(s)',
    async (selectedStudentCount) => {
      fixture.classRecord = { id: 10, academicYearId: 3, schoolId: null };
      fixture.authorizedStudents = [
        { id: 1, classId: 10, schoolId: 1, firstName: 'Alice', lastName: 'A' },
        ...(selectedStudentCount === 2
          ? [{ id: 2, classId: 10, schoolId: 1, firstName: 'Binta', lastName: 'B' }]
          : []),
        { id: 3, classId: 10, schoolId: 2, firstName: 'Outside', lastName: 'School' },
      ];
      fixture.gradeRows = [
        ...defaultGradeRows,
        { id: 7, evaluationId: 1, studentId: 3, score: '40' },
        { id: 8, evaluationId: 2, studentId: 3, score: '20' },
        { id: 9, evaluationId: 3, studentId: 3, score: '20' },
      ];
      const baseUrl = await createMonthlyApiServer({ id: 5, role: 'super_admin', schoolId: null });
      const response = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schoolId: 1,
          classId: 10,
          termId: 7,
          month: 6,
          year: 2026,
          selectedEvaluationIds: [1, 2, 3],
        }),
      });

      expect(response.status).toBe(201);
      expect(vi.mocked(studentAccess.getAuthorizedStudents)).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'super_admin' }),
        { classIds: [10], schoolId: 1 },
      );
      expect(fixture.generation?.monthlySelectionSnapshot.calculationParameters).toMatchObject({
        schoolId: 1,
        classId: 10,
        classSize: selectedStudentCount,
        studentIds: selectedStudentCount === 1 ? [1] : [1, 2],
      });
      expect(fixture.monthlyWrites.map((row) => row.schoolId)).toEqual(
        Array(selectedStudentCount).fill(1),
      );
      expect(fixture.monthlyWrites.map((row) => row.studentId)).toEqual(
        selectedStudentCount === 1 ? [1] : [1, 2],
      );
      expect(fixture.monthlyWrites.map((row) => row.rank).sort((left, right) => left - right)).toEqual(
        Array.from({ length: selectedStudentCount }, (_, index) => index + 1),
      );
      const averages = fixture.monthlyWrites.map((row) => Number(row.average));
      expect(Number(fixture.monthlyWrites[0]?.classHighestAverage))
        .toBeCloseTo(Math.max(...averages), 4);
      expect(Number(fixture.monthlyWrites[0]?.classLowestAverage))
        .toBeCloseTo(Math.min(...averages), 4);
      expect(Number(fixture.monthlyWrites[0]?.classAverage))
        .toBeCloseTo(averages.reduce((sum, average) => sum + average, 0) / selectedStudentCount, 4);
      expect(fixture.monthlyWrites.every((row) => (
        row.evaluationSelectionSnapshot.every((evaluation: Record<string, unknown>) => evaluation.schoolId === 1)
      ))).toBe(true);
    },
  );

  it('saves monthly best-N averages and per-student retained interrogation traces', async () => {
    fixture.evaluationRows = [
      { id: 11, schoolId: 1, classId: 10, termId: 7, subjectId: 4, subject: 'Math', title: 'A', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-10' },
      { id: 12, schoolId: 1, classId: 10, termId: 7, subjectId: 4, subject: 'Math', title: 'B', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-11' },
      { id: 13, schoolId: 1, classId: 10, termId: 7, subjectId: 4, subject: 'Math', title: 'C', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-12' },
      { id: 14, schoolId: 1, classId: 10, termId: 7, subjectId: 4, subject: 'Math', title: 'Mensuelle', type: 'evaluation_mensuelle', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-13' },
    ];
    fixture.gradeRows = [
      { id: 11, evaluationId: 11, studentId: 1, score: '8' },
      { id: 12, evaluationId: 12, studentId: 1, score: '14' },
      { id: 13, evaluationId: 13, studentId: 1, score: '18' },
      { id: 14, evaluationId: 14, studentId: 1, score: '16' },
      { id: 15, evaluationId: 11, studentId: 2, score: '18' },
      { id: 16, evaluationId: 12, studentId: 2, score: '5' },
      { id: 17, evaluationId: 13, studentId: 2, score: '10' },
      { id: 18, evaluationId: 14, studentId: 2, score: '14' },
    ];
    const baseUrl = await createMonthlyApiServer({ id: 5, role: 'school_admin', schoolId: 1 });
    const response = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        classId: 10,
        termId: 7,
        month: 6,
        year: 2026,
        selectedEvaluationIds: [11, 12, 13, 14],
        interrogationBySubject: { 'subject:4': { mode: 'best_n', count: 2 } },
      }),
    });

    expect(response.status).toBe(201);
    expect(fixture.monthlyWrites.map((row) => row.studentId)).toEqual([1, 2]);
    expect(fixture.monthlyWrites.map((row) => row.average)).toEqual(['16.0000', '14.0000']);
    expect(fixture.monthlyWrites[0]?.subjectResultsSnapshot[0]).toMatchObject({
      interrogation: 16,
      average: 16,
      interrogationCandidateEvaluationIds: [11, 12, 13],
      retainedInterrogationEvaluationIds: [12, 13],
    });
    expect(fixture.monthlyWrites[1]?.subjectResultsSnapshot[0]).toMatchObject({
      interrogation: 14,
      average: 14,
      interrogationCandidateEvaluationIds: [11, 12, 13],
      retainedInterrogationEvaluationIds: [11, 13],
    });
  });

  it('reuses the initial snapshot and resumes without duplicating saved results', async () => {
    const baseUrl = await createMonthlyApiServer({ id: 5, role: 'school_admin', schoolId: 1 });
    const initialResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        classId: 10,
        termId: 7,
        month: 6,
        year: 2026,
        selectedEvaluationIds: [1, 2, 3],
      }),
    });
    expect(initialResponse.status).toBe(201);
    const initialSnapshot = JSON.parse(JSON.stringify(fixture.generation?.monthlySelectionSnapshot));
    const initialWriteCount = fixture.monthlyWrites.length;
    const initialInsertCount = fixture.insertTables.length;

    const resumeResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        generationId: 700,
        classId: 10,
        month: 11,
        year: 2025,
        selectedEvaluationIds: [999],
      }),
    });

    expect(resumeResponse.status).toBe(200);
    expect(fixture.generation?.monthlySelectionSnapshot).toEqual(initialSnapshot);
    expect(fixture.monthlyWrites).toHaveLength(initialWriteCount);
    expect(fixture.insertTables).toHaveLength(initialInsertCount);
    expect((await resumeResponse.json()).completedCount).toBe(2);
  });

  it('confirms a stale monthly class generation ID is absent before starting a fresh generation', async () => {
    const baseUrl = await createMonthlyApiServer({ id: 5, role: 'school_admin', schoolId: 1 });
    const request = {
      classId: 10,
      termId: 7,
      month: 6,
      year: 2026,
      selectedEvaluationIds: [1, 2, 3],
    };

    const missingResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request, generationId: 999 }),
    });

    expect(missingResponse.status).toBe(404);
    const missingBody = await missingResponse.json();
    expect(missingBody).toMatchObject({ code: 'MONTHLY_GENERATION_NOT_FOUND' });
    expect(missingBody).not.toHaveProperty('generationId');
    expect(fixture.insertTables).toEqual([]);

    const freshResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });

    expect(freshResponse.status).toBe(201);
    expect(fixture.generation?.id).toBe(700);
  });

  it('rejects resuming a generation after its calculation inputs have changed', async () => {
    const baseUrl = await createMonthlyApiServer({ id: 5, role: 'school_admin', schoolId: 1 });
    const initialResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        classId: 10,
        termId: 7,
        month: 6,
        year: 2026,
        selectedEvaluationIds: [1, 2, 3],
      }),
    });
    expect(initialResponse.status).toBe(201);
    const initialSnapshot = JSON.parse(JSON.stringify(fixture.generation?.monthlySelectionSnapshot));
    const initialWriteCount = fixture.monthlyWrites.length;
    fixture.gradeRows = defaultGradeRows.map((grade) => (
      grade.id === 1 ? { ...grade, score: '31' } : grade
    ));

    const resumeResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ generationId: 700 }),
    });

    expect(resumeResponse.status).toBe(409);
    expect(fixture.generation?.monthlySelectionSnapshot).toEqual(initialSnapshot);
    expect(fixture.monthlyWrites).toHaveLength(initialWriteCount);
  });

  it('resumes a monthly version 1 generation without rewriting its historical snapshot', async () => {
    const baseUrl = await createMonthlyApiServer({ id: 5, role: 'school_admin', schoolId: 1 });
    const initialResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        classId: 10,
        termId: 7,
        month: 6,
        year: 2026,
        selectedEvaluationIds: [1, 2, 3],
      }),
    });
    expect(initialResponse.status).toBe(201);
    const parameters = fixture.generation?.monthlySelectionSnapshot.calculationParameters;
    expect(parameters).toBeDefined();
    const historicalParameters = { ...parameters, calculationVersion: 1 };
    delete historicalParameters.interrogationBySubject;
    historicalParameters.sourceFingerprint = fingerprintMonthlyInputs({
      schoolId: 1,
      classId: 10,
      schoolYearId: 3,
      termId: 7,
      periodMonth: '2026-06-01',
      periodStartDate: '2026-06-01',
      periodEndDate: '2026-06-30',
      studentIds: [1, 2],
      evaluations: monthlyEvaluations,
      grades: defaultGradeRows,
      attendance: [1, 2].map((studentId) => ({
        studentId,
        unjustifiedAbsencesCount: 0,
        unjustifiedLateArrivalMinutes: 0,
      })),
    });
    fixture.generation!.monthlySelectionSnapshot.calculationParameters = historicalParameters;
    fixture.generation!.monthlySelectionSnapshot.evaluationSelection = (
      fixture.generation!.monthlySelectionSnapshot.evaluationSelection.map(
        ({ subjectId: _subjectId, ...evaluation }: Record<string, any>) => evaluation,
      )
    );
    for (const row of fixture.monthlyRows) {
      row.calculationParametersSnapshot = historicalParameters;
    }
    const storedGenerationSnapshot = JSON.parse(JSON.stringify(fixture.generation!.monthlySelectionSnapshot));
    const storedBulletins = JSON.parse(JSON.stringify(fixture.monthlyRows));
    const initialWrites = fixture.monthlyWrites.length;
    const initialInserts = fixture.insertTables.length;

    const resumeResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ generationId: 700 }),
    });

    expect(resumeResponse.status).toBe(200);
    expect(fixture.generation?.monthlySelectionSnapshot).toEqual(storedGenerationSnapshot);
    expect(fixture.monthlyRows).toEqual(storedBulletins);
    expect(fixture.monthlyWrites).toHaveLength(initialWrites);
    expect(fixture.insertTables).toHaveLength(initialInserts);
    expect((await resumeResponse.json()).completedCount).toBe(2);

    const rulesResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        generationId: 700,
        interrogationBySubject: { 'subject:4': { mode: 'best_n', count: 1 } },
      }),
    });
    expect(rulesResponse.status).toBe(409);
    expect(await rulesResponse.json()).toMatchObject({ code: 'MONTHLY_GENERATION_RULES_CHANGED' });
    expect(fixture.generation?.monthlySelectionSnapshot).toEqual(storedGenerationSnapshot);
  });

  it('rejects version 2 resumes when either the rules or source grades change', async () => {
    const baseUrl = await createMonthlyApiServer({ id: 5, role: 'school_admin', schoolId: 1 });
    const initialResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        classId: 10,
        termId: 7,
        month: 6,
        year: 2026,
        selectedEvaluationIds: [1, 2, 3],
      }),
    });
    expect(initialResponse.status).toBe(201);
    const storedSnapshot = JSON.parse(JSON.stringify(fixture.generation?.monthlySelectionSnapshot));
    const initialWrites = fixture.monthlyWrites.length;

    const rulesResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        generationId: 700,
        interrogationBySubject: { 'subject:4': { mode: 'best_n', count: 1 } },
      }),
    });
    expect(rulesResponse.status).toBe(409);
    expect(await rulesResponse.json()).toMatchObject({ code: 'MONTHLY_GENERATION_RULES_CHANGED' });
    expect(fixture.generation?.monthlySelectionSnapshot).toEqual(storedSnapshot);
    expect(fixture.monthlyWrites).toHaveLength(initialWrites);

    fixture.gradeRows = defaultGradeRows.map((grade) => (
      grade.id === 1 ? { ...grade, score: '31' } : grade
    ));
    const sourceResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ generationId: 700 }),
    });
    expect(sourceResponse.status).toBe(409);
    expect(await sourceResponse.json()).toMatchObject({ code: 'MONTHLY_GENERATION_SOURCE_CHANGED' });
    expect(fixture.generation?.monthlySelectionSnapshot).toEqual(storedSnapshot);
    expect(fixture.monthlyWrites).toHaveLength(initialWrites);
  });

  it('reads stored history without recalculating and scopes detail to the actor school', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const generatedAt = new Date('2026-07-01T10:00:00.000Z');
    const listRow = {
      id,
      schoolId: 1,
      studentId: 1,
      studentFirstName: 'Alice',
      studentLastName: 'A',
      classId: 10,
      className: '3ème A',
      schoolYearId: 3,
      schoolYearName: '2026',
      termId: 7,
      termName: 'Trimestre 1',
      periodMonth: '2026-06-01',
      average: '13.5000',
      rank: 1,
      generatedAt,
      createdAt: generatedAt,
    };
    const detailRow = {
      ...listRow,
      classHighestAverage: '13.5000',
      classLowestAverage: '12.5000',
      classAverage: '13.0000',
      totalPoints: '27.0000',
      totalCoefficients: '2.0000',
      unjustifiedAbsencesCount: 1,
      unjustifiedLateArrivalMinutes: 5,
      appreciation: null,
      evaluationSelectionSnapshot: [{ evaluationId: 1 }],
      subjectResultsSnapshot: [{ subject: 'Math', average: 13.5 }],
      calculationParametersSnapshot: { classSize: 2 },
      generationId: 700,
    };
    fixture.historySelectResults = [[{ count: 1 }], [listRow], [detailRow]];
    const baseUrl = await createMonthlyApiServer({ id: 5, role: 'school_admin', schoolId: 1 });

    const listResponse = await fetch(`${baseUrl}/api/monthly-bulletins?classId=10&termId=7&periodMonth=2026-06-01`);
    const listPayload = await listResponse.json();
    const detailResponse = await fetch(`${baseUrl}/api/monthly-bulletins/${id}`);
    const detailPayload = await detailResponse.json();

    expect(listResponse.status).toBe(200);
    expect(listPayload.items[0]).toMatchObject({ id, average: 13.5, rank: 1 });
    expect(detailResponse.status).toBe(200);
    expect(detailPayload).toMatchObject({
      id,
      average: 13.5,
      subjectResultsSnapshot: [{ subject: 'Math', average: 13.5 }],
    });
    expect(fixture.insertTables).toEqual([]);
    expect(db.transaction).not.toHaveBeenCalled();
    expect(fixture.selectCalls.every((condition) => condition != null)).toBe(true);
    expect(fixture.selectCalls).toHaveLength(3);

    fixture.historySelectResults = [[]];
    fixture.selectCalls = [];
    await closeActiveServer();
    const otherSchoolBaseUrl = await createMonthlyApiServer({ id: 6, role: 'school_admin', schoolId: 2 });
    const crossSchoolResponse = await fetch(`${otherSchoolBaseUrl}/api/monthly-bulletins/${id}`);

    expect(crossSchoolResponse.status).toBe(404);
    const detailWhere = fixture.selectCalls[0] as any;
    const compiledWhere = new PgDialect().sqlToQuery(detailWhere);
    expect(compiledWhere.sql).toContain('"monthly_bulletins"."school_id"');
    expect(compiledWhere.params).toContain(2);
  });

  it('downloads one stored-snapshot PDF without writes and enforces the actor school scope', async () => {
    const id = '00000000-0000-4000-8000-000000000011';
    fixture.historySelectResults = [[createMonthlyPdfRow(id)]];
    const baseUrl = await createMonthlyApiServer({ id: 5, role: 'school_admin', schoolId: 1 });
    const response = await fetch(`${baseUrl}/api/monthly-bulletins/${id}/pdf`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const pdf = await PDFDocument.load(bytes);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/pdf');
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe('%PDF-');
    expect(pdf.getPageCount()).toBe(1);
    expect(fixture.insertTables).toEqual([]);
    expect(db.transaction).not.toHaveBeenCalled();

    await closeActiveServer();
    fixture.historySelectResults = [[]];
    fixture.selectCalls = [];
    const otherSchoolBaseUrl = await createMonthlyApiServer({ id: 6, role: 'school_admin', schoolId: 2 });
    const crossSchoolResponse = await fetch(`${otherSchoolBaseUrl}/api/monthly-bulletins/${id}/pdf`);

    expect(crossSchoolResponse.status).toBe(404);
    expect(fixture.insertTables).toEqual([]);
    expect(db.transaction).not.toHaveBeenCalled();
    const compiledWhere = new PgDialect().sqlToQuery(fixture.selectCalls[0] as any);
    expect(compiledWhere.sql).toContain('"monthly_bulletins"."school_id"');
    expect(compiledWhere.params).toContain(2);
  });

  it('downloads the expected PDFs from one generation and rejects cross-school or ID-only batches', async () => {
    const firstId = '00000000-0000-4000-8000-000000000021';
    const secondId = '00000000-0000-4000-8000-000000000022';
    fixture.generation = { id: 700 };
    fixture.historySelectResults = [[
      { id: firstId },
      { id: secondId },
    ], [
      createMonthlyPdfRow(firstId),
    ], [
      createMonthlyPdfRow(secondId, { studentId: 2, studentFirstName: 'Binta' }),
    ]];
    const baseUrl = await createMonthlyApiServer({ id: 5, role: 'school_admin', schoolId: 1 });
    const response = await fetch(`${baseUrl}/api/monthly-bulletins/pdf/batch?generationId=700`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const pdf = await PDFDocument.load(bytes);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/pdf');
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe('%PDF-');
    expect(pdf.getPageCount()).toBe(2);
    expect(fixture.insertTables).toEqual([]);
    expect(db.transaction).not.toHaveBeenCalled();
    const schoolScopedQueries = fixture.selectCalls
      .map((condition) => new PgDialect().sqlToQuery(condition as any))
      .filter(({ sql: query }) => query.includes('"monthly_bulletins"."school_id"'));
    expect(schoolScopedQueries.length).toBeGreaterThanOrEqual(3);

    await closeActiveServer();
    fixture.historySelectResults = [[]];
    fixture.selectCalls = [];
    const otherSchoolBaseUrl = await createMonthlyApiServer({ id: 6, role: 'school_admin', schoolId: 2 });
    const crossSchoolResponse = await fetch(`${otherSchoolBaseUrl}/api/monthly-bulletins/pdf/batch?generationId=700`);
    expect(crossSchoolResponse.status).toBe(400);

    await closeActiveServer();
    const idOnlyBaseUrl = await createMonthlyApiServer({ id: 5, role: 'school_admin', schoolId: 1 });
    const idOnlyResponse = await fetch(
      `${idOnlyBaseUrl}/api/monthly-bulletins/pdf/batch?ids=${firstId},${secondId}`,
    );
    expect(idOnlyResponse.status).toBe(400);
    expect(fixture.insertTables).toEqual([]);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('refuses generation and history access for unauthorized roles before resolving the actor', async () => {
    const app = express();
    const resolveActor = vi.fn(async () => ({ id: 5, role: 'teacher', schoolId: 1 }));
    const verifyMiddleware = (req: any, _res: any, next: any) => {
      req.user = { role: 'teacher' };
      next();
    };
    app.use(express.json());
    registerMonthlyBulletinRoutes(app, { resolveActor, verifyMiddleware });

    const server = app.listen(0);
    activeServer = server;
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    const generationResponse = await fetch(`${baseUrl}/api/bulletins/generate-monthly`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const historyResponse = await fetch(`${baseUrl}/api/monthly-bulletins`);

    expect(generationResponse.status).toBe(403);
    expect(historyResponse.status).toBe(403);
    expect(resolveActor).not.toHaveBeenCalled();
  });
});
