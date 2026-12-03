import type express from 'express';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { db } from '../db/index.ts';
import { verifyToken } from '../middleware/auth.ts';
import {
  absences,
  academicYears,
  bulletinGenerations,
  classes,
  evaluations,
  grades,
  lateArrivals,
  monthlyBulletins,
  schoolTerms,
  schools,
  schoolCycles,
  cycles,
  subjects,
  students,
} from '../db/schema.ts';
import { isApprovedClassForSchool } from './studentAccess';
import studentAccess from './studentAccess';
import {
  calculateMonthlySubjectBreakdown,
  calculateStudentTermAverage,
  calculateWeightedSubjectAverage,
  findSubjectsMissingValidMonthlyEvaluation,
  normalizeEvaluationSchoolDate,
  normalizeEvaluationType,
  resolveSubjectCoefficientFromMonthlyEvaluations,
  selectBulletinEvaluationsForMonth,
  type BulletinEvaluationLike,
  type BulletinEvaluationSnapshot,
  type BulletinGradeLike,
  type BulletinMonthSelection,
  type BulletinStudentLike,
} from './bulletinService';
import {
  InterrogationRuleValidationError,
  resolveInterrogationBySubject,
  subjectRuleKey,
  type InterrogationBySubject,
} from './bulletinCalculation';
import { computeRank } from './bulletinSnapshotService';
import { resolveSchoolTermForClass } from './educationStructure.ts';
import {
  InvalidBulletinTermPeriodError,
  unjustifiedAbsenceCondition,
  unjustifiedLateArrivalCondition,
  validateBulletinTermPeriod,
} from './bulletinAttendance';
import { createMonthlyBulletinPdfDocument, type MonthlyBulletinPdfData } from './monthlyBulletinPdf';

type MonthlyGenerationMode = 'individual' | 'class';

export interface MonthlyEvaluationSnapshot extends Record<string, unknown> {
  evaluationId: number;
  classId: number;
  schoolId: number;
  termId: number;
  subjectId?: number | null;
  subject: string;
  title: string;
  type: string | null;
  coefficient: number;
  maxScore: number;
  date: string;
}

export interface MonthlyGenerationParameters extends Record<string, unknown> {
  generationMode: MonthlyGenerationMode;
  schoolId: number;
  classId: number;
  schoolYearId: number;
  termId: number;
  periodMonth: string;
  periodStartDate: string;
  periodEndDate: string;
  classSize: number;
  studentIds: number[];
  targetStudentId: number | null;
  sourceFingerprint: string;
  calculationVersion: 1 | 2;
  interrogationBySubject?: InterrogationBySubject;
}

export interface MonthlySelectionSnapshot {
  evaluationSelection: MonthlyEvaluationSnapshot[];
  calculationParameters: MonthlyGenerationParameters;
}

export interface MonthlyAttendanceSummary {
  studentId: number;
  unjustifiedAbsencesCount: number;
  unjustifiedLateArrivalMinutes: number;
}

export interface MonthlyComputedResult {
  studentId: number;
  average: number | null;
  totalPoints: number;
  totalCoefficients: number;
  rank: number | null;
  classHighestAverage: number | null;
  classLowestAverage: number | null;
  classAverage: number | null;
  unjustifiedAbsencesCount: number;
  unjustifiedLateArrivalMinutes: number;
  subjectResults: Array<Record<string, unknown>>;
  evaluationResults: BulletinEvaluationSnapshot[];
}

export class MonthlyBulletinRequestError extends Error {
  constructor(
    message: string,
    readonly statusCode: number = 400,
    readonly code: string = 'INVALID_MONTHLY_BULLETIN_REQUEST',
  ) {
    super(message);
    this.name = 'MonthlyBulletinRequestError';
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

const isPositiveId = (value: unknown): value is number => (
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
);

const isIsoDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() + 1 === month
    && date.getUTCDate() === day;
};

const formatUtcDate = (date: Date): string => (
  `${date.getUTCFullYear().toString().padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
);

export const resolveMonthlyPeriodDates = (
  termStartDate: string,
  termEndDate: string,
  periodMonth: string,
): { periodStartDate: string; periodEndDate: string } => {
  if (!isIsoDate(termStartDate) || !isIsoDate(termEndDate) || !isIsoDate(periodMonth)) {
    throw new MonthlyBulletinRequestError('Les dates de la période mensuelle sont invalides.');
  }
  if (periodMonth.slice(8) !== '01') {
    throw new MonthlyBulletinRequestError('periodMonth doit correspondre au premier jour du mois.');
  }

  const [year, month] = periodMonth.split('-').map(Number);
  const monthEnd = formatUtcDate(new Date(Date.UTC(year, month, 0)));
  const periodStartDate = termStartDate > periodMonth ? termStartDate : periodMonth;
  const periodEndDate = termEndDate < monthEnd ? termEndDate : monthEnd;
  if (periodStartDate > periodEndDate) {
    throw new MonthlyBulletinRequestError('Le mois demandé ne chevauche pas le terme sélectionné.');
  }

  return { periodStartDate, periodEndDate };
};

const stableStringify = (value: unknown): string => {
  const normalize = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(normalize);
    if (isRecord(entry)) {
      return Object.fromEntries(
        Object.keys(entry).sort().map((key) => [key, normalize(entry[key])]),
      );
    }
    return entry;
  };
  return JSON.stringify(normalize(value)) ?? 'null';
};

const isMonthlyEvaluationSnapshot = (value: unknown): value is MonthlyEvaluationSnapshot => (
  isRecord(value)
  && isPositiveId(value.evaluationId)
  && isPositiveId(value.classId)
  && isPositiveId(value.schoolId)
  && isPositiveId(value.termId)
  && (value.subjectId === undefined || value.subjectId === null || isPositiveId(value.subjectId))
  && typeof value.subject === 'string'
  && value.subject.trim().length > 0
  && typeof value.title === 'string'
  && (typeof value.type === 'string' || value.type === null)
  && typeof value.coefficient === 'number'
  && Number.isFinite(value.coefficient)
  && Number(value.coefficient) > 0
  && typeof value.maxScore === 'number'
  && Number.isFinite(value.maxScore)
  && Number(value.maxScore) > 0
  && isIsoDate(value.date)
);

export const fingerprintMonthlyInputs = (input: {
  schoolId: number;
  classId: number;
  schoolYearId: number;
  termId: number;
  periodMonth: string;
  periodStartDate: string;
  periodEndDate: string;
  studentIds: number[];
  evaluations: BulletinEvaluationLike[];
  grades: BulletinGradeLike[];
  attendance: MonthlyAttendanceSummary[];
  interrogationBySubject?: InterrogationBySubject;
}): string => {
  const canonical = {
    schoolId: input.schoolId,
    classId: input.classId,
    schoolYearId: input.schoolYearId,
    termId: input.termId,
    periodMonth: input.periodMonth,
    periodStartDate: input.periodStartDate,
    periodEndDate: input.periodEndDate,
    studentIds: [...input.studentIds].sort((a, b) => a - b),
    evaluations: input.evaluations
      .map((evaluation) => {
        const date = normalizeEvaluationSchoolDate(evaluation.date);
        if (!date) {
          throw requestError('Une date scolaire d’évaluation est invalide.');
        }
        return {
          id: evaluation.id,
          classId: evaluation.classId,
          schoolId: evaluation.schoolId,
          termId: evaluation.termId,
          subjectId: evaluation.subjectId ?? null,
          subject: evaluation.subject,
          title: evaluation.title,
          type: normalizeEvaluationType(evaluation.type),
          coefficient: evaluation.coefficient,
          maxScore: evaluation.maxScore,
          date,
        };
      })
      .sort((a, b) => a.id - b.id),
    grades: input.grades
      .map((grade) => ({
        id: grade.id,
        evaluationId: grade.evaluationId,
        studentId: grade.studentId,
        score: grade.score,
      }))
      .sort((a, b) => a.evaluationId - b.evaluationId || a.studentId - b.studentId || a.id - b.id),
    attendance: [...input.attendance].sort((a, b) => a.studentId - b.studentId),
    ...(input.interrogationBySubject === undefined
      ? {}
      : { interrogationBySubject: input.interrogationBySubject }),
  };
  return createHash('sha256').update(stableStringify(canonical)).digest('hex');
};

const mean = (values: Array<number | null>): number | null => {
  const valid = values.filter((value): value is number => value != null && Number.isFinite(value));
  return valid.length > 0 ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null;
};

export const calculateMonthlyResults = (input: {
  students: BulletinStudentLike[];
  evaluations: BulletinEvaluationLike[];
  grades: BulletinGradeLike[];
  attendance: MonthlyAttendanceSummary[];
  selection: BulletinMonthSelection;
  interrogationBySubject?: InterrogationBySubject;
  calculationVersion?: 1 | 2;
}): MonthlyComputedResult[] => {
  if (input.students.length === 0) {
    throw new MonthlyBulletinRequestError('Aucun élève autorisé ne peut être généré.', 400);
  }

  const byStudent = input.students.map((student) => {
    const calculation = calculateStudentTermAverage({
      mode: 'monthly',
      term: { id: input.selection.termId },
      student,
      evaluations: input.evaluations,
      grades: input.grades.filter((grade) => grade.studentId === student.id),
      selection: input.selection,
      interrogationBySubject: input.interrogationBySubject,
      validateInterrogationScoreBounds: input.calculationVersion !== 1,
    });
    return {
      student,
      calculation,
      monthlyBreakdown: calculateMonthlySubjectBreakdown(calculation.snapshots),
    };
  });

  const subjectNames = Array.from(new Set(byStudent.flatMap((entry) => (
    Object.keys(entry.monthlyBreakdown)
  ))));
  const classAveragesBySubject: Record<string, number | null> = {};
  for (const subjectName of subjectNames) {
    classAveragesBySubject[subjectName] = mean(
      byStudent.map((entry) => entry.monthlyBreakdown[subjectName]?.average ?? null),
    );
  }

  const baseResults = byStudent.map(({ student, calculation, monthlyBreakdown }) => {
    const subjectResults = Object.entries(monthlyBreakdown).map(([subject, result]) => {
      const subjectEvaluations = calculation.snapshots.filter((snapshot) => snapshot.subject === subject);
      const subjectId = subjectEvaluations.find((snapshot) => snapshot.subjectId != null)?.subjectId ?? null;
      const coefficient = resolveSubjectCoefficientFromMonthlyEvaluations(
        input.evaluations,
        subject,
        input.selection.classId,
        input.selection.termId,
        input.selection.schoolId,
      );
      if (coefficient == null || coefficient <= 0) {
        throw new MonthlyBulletinRequestError(
          `Le coefficient mensuel de la matière « ${subject} » est absent ou incohérent.`,
          400,
          'INVALID_MONTHLY_SUBJECT_COEFFICIENT',
        );
      }
      return {
        subject,
        interrogation: result.interrogation,
        devoir: result.devoir,
        evaluationMensuelle: result.evaluationMensuelle,
        classAverage: classAveragesBySubject[subject] ?? null,
        average: result.average,
        coefficient,
        points: result.average == null ? null : result.average * coefficient,
        rank: null as number | null,
        interrogationRule: subjectId == null
          ? { mode: 'all' as const }
          : input.interrogationBySubject?.[subjectRuleKey(subjectId)] ?? { mode: 'all' as const },
        interrogationCandidateEvaluationIds: subjectEvaluations
          .filter((snapshot) => snapshot.type === 'interrogation')
          .map((snapshot) => snapshot.evaluationId),
        retainedInterrogationEvaluationIds: subjectEvaluations
          .filter((snapshot) => snapshot.type === 'interrogation' && snapshot.countedInAverage)
          .map((snapshot) => snapshot.evaluationId),
        evaluationResults: subjectEvaluations,
      };
    });
    const weighted = calculateWeightedSubjectAverage(
      subjectResults.map((result) => ({ average: result.average, coefficient: result.coefficient })),
    );
    return {
      studentId: student.id,
      average: weighted.average,
      totalPoints: weighted.totalPoints,
      totalCoefficients: weighted.totalCoefficients,
      rank: null as number | null,
      classHighestAverage: null as number | null,
      classLowestAverage: null as number | null,
      classAverage: null as number | null,
      unjustifiedAbsencesCount: 0,
      unjustifiedLateArrivalMinutes: 0,
      subjectResults,
      evaluationResults: calculation.snapshots,
    };
  });

  const validClassAverages = baseResults
    .map((result) => result.average)
    .filter((average): average is number => average != null && Number.isFinite(average));
  const classHighestAverage = validClassAverages.length > 0 ? Math.max(...validClassAverages) : null;
  const classLowestAverage = validClassAverages.length > 0 ? Math.min(...validClassAverages) : null;
  const classAverage = mean(validClassAverages);
  const overallRanks = baseResults.map((result) => ({ studentId: result.studentId, average: result.average }));

  const allSubjects = Array.from(new Set(baseResults.flatMap((result) => result.subjectResults.map((subject) => String(subject.subject)))));
  for (const subjectName of allSubjects) {
    const subjectRanks = baseResults.map((result) => {
      const subject = result.subjectResults.find((entry) => entry.subject === subjectName);
      return { studentId: result.studentId, average: typeof subject?.average === 'number' ? subject.average : null };
    });
    for (const result of baseResults) {
      const subject = result.subjectResults.find((entry) => entry.subject === subjectName);
      if (subject) subject.rank = computeRank(result.studentId, subjectRanks);
    }
  }

  const attendanceByStudent = new Map(input.attendance.map((entry) => [entry.studentId, entry]));
  return baseResults.map((result) => ({
    ...result,
    rank: computeRank(result.studentId, overallRanks),
    classHighestAverage,
    classLowestAverage,
    classAverage,
    unjustifiedAbsencesCount: attendanceByStudent.get(result.studentId)?.unjustifiedAbsencesCount ?? 0,
    unjustifiedLateArrivalMinutes: attendanceByStudent.get(result.studentId)?.unjustifiedLateArrivalMinutes ?? 0,
  }));
};

interface MonthlyRouteActor {
  id?: number | null;
  role: string;
  schoolId?: number | null;
  email?: string | null;
  name?: string | null;
}

interface RegisterMonthlyBulletinRoutesOptions {
  resolveActor: (req: any) => Promise<MonthlyRouteActor | null>;
  verifyMiddleware?: express.RequestHandler;
}

interface PreparedMonthlyGeneration {
  schoolId: number;
  classId: number;
  schoolYearId: number;
  termId: number;
  periodMonth: string;
  periodStartDate: string;
  periodEndDate: string;
  month: number;
  year: number;
  generationMode: MonthlyGenerationMode;
  studentIds: number[];
  targetStudentId: number | null;
  students: BulletinStudentLike[];
  evaluations: BulletinEvaluationLike[];
  evaluationSelection: MonthlyEvaluationSnapshot[];
  grades: BulletinGradeLike[];
  attendance: MonthlyAttendanceSummary[];
  sourceFingerprint: string;
  results: MonthlyComputedResult[];
  interrogationBySubject: InterrogationBySubject;
  expectedStudentIds: number[];
  snapshot: MonthlySelectionSnapshot;
}

const requestError = (
  message: string,
  statusCode = 400,
  code = 'INVALID_MONTHLY_BULLETIN_REQUEST',
) => new MonthlyBulletinRequestError(message, statusCode, code);

const parsePositiveInteger = (value: unknown): number | null => {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const parseEvaluationIds = (value: unknown): number[] => {
  if (!Array.isArray(value) || value.length === 0) {
    throw requestError('selectedEvaluationIds doit contenir au moins une évaluation.');
  }
  const ids = value.map(parsePositiveInteger);
  if (ids.some((id) => id == null)) {
    throw requestError('La sélection contient un identifiant d’évaluation invalide.');
  }
  const parsedIds = ids as number[];
  if (new Set(parsedIds).size !== parsedIds.length) {
    throw requestError('La sélection contient des évaluations en double.');
  }
  return parsedIds;
};

const parsePeriodMonth = (monthValue: unknown, yearValue: unknown): string => {
  const month = parsePositiveInteger(monthValue);
  const year = parsePositiveInteger(yearValue);
  if (month == null || month > 12 || year == null || year > 9999) {
    throw requestError('Un mois civil et une année valides sont obligatoires.');
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
};

const parseMonthlySelectionSnapshot = (value: unknown): MonthlySelectionSnapshot => {
  if (!isRecord(value) || !Array.isArray(value.evaluationSelection) || !isRecord(value.calculationParameters)) {
    throw requestError('Le snapshot de génération mensuelle est absent ou invalide.', 409, 'MONTHLY_GENERATION_SNAPSHOT_INVALID');
  }
  const evaluationSelection = value.evaluationSelection;
  const calculationParameters = value.calculationParameters;
  if (evaluationSelection.length === 0 || !evaluationSelection.every(isMonthlyEvaluationSnapshot)) {
    throw requestError('Le snapshot de sélection mensuelle est invalide.', 409, 'MONTHLY_GENERATION_SNAPSHOT_INVALID');
  }
  const studentIdsValue = calculationParameters.studentIds;
  const studentIds = Array.isArray(studentIdsValue) ? studentIdsValue : [];
  const generationMode = calculationParameters.generationMode;
  if (
    (generationMode !== 'individual' && generationMode !== 'class')
    || !isPositiveId(calculationParameters.schoolId)
    || !isPositiveId(calculationParameters.classId)
    || !isPositiveId(calculationParameters.schoolYearId)
    || !isPositiveId(calculationParameters.termId)
    || !isIsoDate(calculationParameters.periodMonth)
    || calculationParameters.periodMonth.slice(8) !== '01'
    || !isIsoDate(calculationParameters.periodStartDate)
    || !isIsoDate(calculationParameters.periodEndDate)
    || calculationParameters.periodStartDate > calculationParameters.periodEndDate
    || !Number.isSafeInteger(calculationParameters.classSize)
    || Number(calculationParameters.classSize) <= 0
    || !studentIds.every(isPositiveId)
    || studentIds.length !== calculationParameters.classSize
    || new Set(studentIds).size !== studentIds.length
    || typeof calculationParameters.sourceFingerprint !== 'string'
    || !/^[0-9a-f]{64}$/.test(calculationParameters.sourceFingerprint)
    || (calculationParameters.calculationVersion !== 1 && calculationParameters.calculationVersion !== 2)
    || (generationMode === 'individual' && !isPositiveId(calculationParameters.targetStudentId))
    || (generationMode === 'class' && calculationParameters.targetStudentId !== null)
  ) {
    throw requestError('Les paramètres du snapshot de génération mensuelle sont invalides.', 409, 'MONTHLY_GENERATION_SNAPSHOT_INVALID');
  }
  if (calculationParameters.calculationVersion === 1 && calculationParameters.interrogationBySubject !== undefined) {
    throw requestError('Le snapshot mensuel version 1 ne peut pas contenir de nouvelles règles.', 409, 'MONTHLY_GENERATION_SNAPSHOT_INVALID');
  }
  if (calculationParameters.calculationVersion === 2) {
    try {
      const candidates = (evaluationSelection as MonthlyEvaluationSnapshot[])
        .filter((evaluation) => normalizeEvaluationType(evaluation.type) === 'interrogation')
        .map((evaluation) => ({ id: evaluation.evaluationId, subjectId: evaluation.subjectId }));
      const resolved = resolveInterrogationBySubject(calculationParameters.interrogationBySubject, candidates);
      if (stableStringify(resolved) !== stableStringify(calculationParameters.interrogationBySubject)) {
        throw new Error('Stored interrogation rules are not canonical.');
      }
    } catch {
      throw requestError('Les règles d’interrogation du snapshot mensuel sont invalides.', 409, 'MONTHLY_GENERATION_SNAPSHOT_INVALID');
    }
  }
  return {
    evaluationSelection: evaluationSelection as MonthlyEvaluationSnapshot[],
    calculationParameters: calculationParameters as unknown as MonthlyGenerationParameters,
  };
};

const serializeEvaluationSelection = (
  evaluationsForMonth: BulletinEvaluationLike[],
  includeSubjectId = true,
): MonthlyEvaluationSnapshot[] => evaluationsForMonth.map((evaluation) => {
  const date = normalizeEvaluationSchoolDate(evaluation.date);
  if (!date) throw requestError('Une date scolaire d’évaluation est invalide.');
  return {
    evaluationId: evaluation.id,
    classId: evaluation.classId,
    schoolId: Number(evaluation.schoolId),
    termId: Number(evaluation.termId),
    ...(includeSubjectId ? { subjectId: evaluation.subjectId ?? null } : {}),
    subject: evaluation.subject,
    title: evaluation.title,
    type: evaluation.type ?? null,
    coefficient: Number(evaluation.coefficient),
    maxScore: Number(evaluation.maxScore),
    date,
  };
});

const loadMonthlyAttendance = async (
  studentIds: number[],
  schoolId: number,
  classId: number,
  periodStartDate: string,
  periodEndDate: string,
): Promise<MonthlyAttendanceSummary[]> => Promise.all(studentIds.map(async (studentId) => {
  const [absenceSummary] = await db.select({
    count: sql<number>`count(distinct ${absences.id})::int`,
  }).from(absences).where(and(
    eq(absences.studentId, studentId),
    eq(absences.classId, classId),
    eq(absences.schoolId, schoolId),
    sql`${absences.date} >= ${periodStartDate}`,
    sql`${absences.date} <= ${periodEndDate}`,
    unjustifiedAbsenceCondition(),
  ));
  const [lateSummary] = await db.select({
    total: sql<number>`coalesce(sum(${lateArrivals.lateMinutes}), 0)::int`,
  }).from(lateArrivals).where(and(
    eq(lateArrivals.studentId, studentId),
    eq(lateArrivals.classId, classId),
    eq(lateArrivals.schoolId, schoolId),
    sql`${lateArrivals.date} >= ${periodStartDate}`,
    sql`${lateArrivals.date} <= ${periodEndDate}`,
    unjustifiedLateArrivalCondition(),
  ));
  return {
    studentId,
    unjustifiedAbsencesCount: Number(absenceSummary?.count ?? 0),
    unjustifiedLateArrivalMinutes: Number(lateSummary?.total ?? 0),
  };
}));

const loadMonthlyEvaluations = async (
  schoolId: number,
  classId: number,
  termId: number,
  selectedIds: number[],
  month: number,
  year: number,
  periodStartDate: string,
  periodEndDate: string,
): Promise<BulletinEvaluationLike[]> => {
  const rows = await db.select({
    id: evaluations.id,
    classId: evaluations.classId,
    schoolId: evaluations.schoolId,
    termId: evaluations.termId,
    subjectId: evaluations.subjectId,
    subject: evaluations.subject,
    title: evaluations.title,
    type: evaluations.type,
    coefficient: evaluations.coefficient,
    maxScore: evaluations.maxScore,
    date: evaluations.date,
  }).from(evaluations).where(and(
    inArray(evaluations.id, selectedIds),
    eq(evaluations.classId, classId),
    eq(evaluations.schoolId, schoolId),
    eq(evaluations.termId, termId),
  ));

  if (rows.length !== selectedIds.length) {
    throw requestError('Une ou plusieurs évaluations ne correspondent pas à l’établissement, la classe ou la période demandés.');
  }
  const byId = new Map(rows.map((row) => [row.id, row]));
  const orderedRows = selectedIds.map((id) => byId.get(id)).filter((row) => row != null);
  if (orderedRows.length !== selectedIds.length) {
    throw requestError('Une ou plusieurs évaluations sélectionnées sont introuvables.');
  }
  const normalizedRows = orderedRows.map((evaluation) => {
    const date = normalizeEvaluationSchoolDate(evaluation.date);
    if (!date || date < periodStartDate || date > periodEndDate) {
      throw requestError('Chaque évaluation sélectionnée doit être datée dans le mois et la période scolaire concernés.');
    }
    return { ...evaluation, date };
  });
  for (const evaluation of normalizedRows) {
    if (!String(evaluation.subject ?? '').trim()) {
      throw requestError('Une évaluation sélectionnée ne comporte pas de matière valide.');
    }
    if (!Number.isFinite(Number(evaluation.coefficient)) || Number(evaluation.coefficient) <= 0) {
      throw requestError('Les coefficients des évaluations sélectionnées doivent être positifs.');
    }
    if (!Number.isFinite(Number(evaluation.maxScore)) || Number(evaluation.maxScore) <= 0) {
      throw requestError('Les barèmes des évaluations sélectionnées doivent être positifs.');
    }
    if (normalizeEvaluationType(evaluation.type) === 'composition') {
      throw requestError('Les compositions ne peuvent pas être incluses dans un bulletin mensuel.');
    }
  }

  const selection: BulletinMonthSelection = {
    month,
    year,
    schoolId,
    classId,
    termId,
    selectedEvaluationIds: selectedIds,
  };
  const selected = selectBulletinEvaluationsForMonth(normalizedRows, selection);
  if (selected.length !== selectedIds.length) {
    throw requestError('Toutes les évaluations doivent appartenir au mois demandé et être des évaluations mensuelles, devoirs ou interrogations.');
  }
  const missingSubjects = findSubjectsMissingValidMonthlyEvaluation(selected, selection);
  if (missingSubjects.length > 0) {
    throw requestError(
      `Une évaluation mensuelle valide est requise pour chaque matière : ${missingSubjects.join(', ')}.`,
      400,
      'MISSING_VALID_MONTHLY_EVALUATION',
    );
  }
  const subjects = Array.from(new Set(selected.map((evaluation) => evaluation.subject.trim())));
  for (const subject of subjects) {
    const coefficient = resolveSubjectCoefficientFromMonthlyEvaluations(
      selected,
      subject,
      classId,
      termId,
      schoolId,
    );
    if (coefficient == null || coefficient <= 0) {
      throw requestError(
        `Les coefficients des évaluations mensuelles de « ${subject} » sont absents ou incohérents.`,
        400,
        'INVALID_MONTHLY_SUBJECT_COEFFICIENT',
      );
    }
  }
  return selected.map((evaluation) => ({ ...evaluation, subject: evaluation.subject.trim() }));
};

const hasCurrentSchoolAccess = async (
  actor: MonthlyRouteActor,
  schoolId: number,
  classId: number,
): Promise<boolean> => {
  if (actor.role !== 'super_admin' && actor.schoolId !== schoolId) return false;
  return isApprovedClassForSchool(classId, schoolId);
};

const getMonthlyGenerationAccessMiddleware: express.RequestHandler = (req: any, res, next) => {
  if (!['super_admin', 'school_admin', 'school_accountant'].includes(req.user?.role || '')) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return next();
};

const getMonthlyHistoryAccessMiddleware: express.RequestHandler = (req: any, res, next) => {
  if (!['super_admin', 'school_admin'].includes(req.user?.role || '')) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return next();
};

const isSameNumberArray = (left: number[], right: number[]): boolean => {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort((a, b) => a - b);
  const sortedRight = [...right].sort((a, b) => a - b);
  return sortedLeft.every((value, index) => value === sortedRight[index]);
};

const extractSnapshotEvaluationIds = (snapshot: MonthlySelectionSnapshot): number[] => (
  snapshot.evaluationSelection.map((entry) => entry.evaluationId)
);

const buildMonthlyCalculationParameters = (input: {
  generationMode: MonthlyGenerationMode;
  schoolId: number;
  classId: number;
  schoolYearId: number;
  termId: number;
  periodMonth: string;
  periodStartDate: string;
  periodEndDate: string;
  studentIds: number[];
  targetStudentId: number | null;
  sourceFingerprint: string;
  interrogationBySubject: InterrogationBySubject;
}): MonthlyGenerationParameters => ({
  generationMode: input.generationMode,
  schoolId: input.schoolId,
  classId: input.classId,
  schoolYearId: input.schoolYearId,
  termId: input.termId,
  periodMonth: input.periodMonth,
  periodStartDate: input.periodStartDate,
  periodEndDate: input.periodEndDate,
  classSize: input.studentIds.length,
  studentIds: [...input.studentIds].sort((a, b) => a - b),
  targetStudentId: input.targetStudentId,
  sourceFingerprint: input.sourceFingerprint,
  calculationVersion: 2,
  interrogationBySubject: input.interrogationBySubject,
});

const prepareMonthlyGeneration = async (
  actor: MonthlyRouteActor,
  generationMode: MonthlyGenerationMode,
  requestBody: Record<string, unknown>,
  existingGeneration?: {
    id: number;
    classId: number;
    schoolYearId: number;
    termId: number;
    periodMonth: string | null;
    generationType: string;
    expectedCount: number;
    monthlySelectionSnapshot: unknown;
  },
): Promise<PreparedMonthlyGeneration> => {
  const requestHasInterrogationRules = Object.prototype.hasOwnProperty.call(requestBody, 'interrogationBySubject');
  let storedSnapshot: MonthlySelectionSnapshot | null = null;
  let classId: number;
  let termId: number;
  let periodMonth: string;
  let selectedEvaluationIds: number[];
  let targetStudentId: number | null;
  let storedParameters: MonthlyGenerationParameters | null = null;
  const requestedSchoolId = requestBody.schoolId == null
    ? null
    : parsePositiveInteger(requestBody.schoolId);

  if (generationMode === 'class') {
    if (requestBody.schoolId != null && requestedSchoolId == null) {
      throw requestError('schoolId est invalide.');
    }
    if (actor.role === 'super_admin' && requestedSchoolId == null) {
      throw requestError(
        'Un établissement valide est obligatoire pour la génération mensuelle collective.',
        400,
        'MONTHLY_BULLETIN_SCHOOL_SCOPE_REQUIRED',
      );
    }
    if (actor.role !== 'super_admin') {
      if (!isPositiveId(actor.schoolId)) {
        throw requestError('Aucun établissement autorisé n’est associé à ce compte.', 403, 'MONTHLY_BULLETIN_FORBIDDEN');
      }
      if (requestedSchoolId != null && requestedSchoolId !== actor.schoolId) {
        throw requestError('Classe hors du périmètre de l’établissement.', 403, 'MONTHLY_BULLETIN_FORBIDDEN');
      }
    }
  }

  if (existingGeneration) {
    if (existingGeneration.generationType !== 'monthly') {
      throw requestError('La génération indiquée n’est pas mensuelle.', 409, 'MONTHLY_GENERATION_TYPE_MISMATCH');
    }
    storedSnapshot = parseMonthlySelectionSnapshot(existingGeneration.monthlySelectionSnapshot);
    storedParameters = storedSnapshot.calculationParameters;
    if (storedParameters.generationMode !== generationMode) {
      throw requestError('Le mode de reprise ne correspond pas à la génération enregistrée.', 409, 'MONTHLY_GENERATION_MODE_MISMATCH');
    }
    classId = existingGeneration.classId;
    termId = existingGeneration.termId;
    periodMonth = existingGeneration.periodMonth ?? '';
    selectedEvaluationIds = extractSnapshotEvaluationIds(storedSnapshot);
    targetStudentId = storedParameters.targetStudentId;
    if (
      storedParameters.classId !== classId
      || storedParameters.termId !== termId
      || storedParameters.periodMonth !== periodMonth
      || storedParameters.schoolYearId !== existingGeneration.schoolYearId
      || new Set(selectedEvaluationIds).size !== selectedEvaluationIds.length
      || existingGeneration.expectedCount !== (
        generationMode === 'class' ? storedParameters.studentIds.length : 1
      )
    ) {
      throw requestError('La portée de la génération ne correspond pas à son snapshot initial.', 409, 'MONTHLY_GENERATION_SCOPE_MISMATCH');
    }
    const requestedClassId = requestBody.classId == null ? null : parsePositiveInteger(requestBody.classId);
    const requestedStudentId = requestBody.studentId == null ? null : parsePositiveInteger(requestBody.studentId);
    if (
      (requestBody.classId != null && requestedClassId == null)
      || (requestBody.studentId != null && requestedStudentId == null)
    ) {
      throw requestError('La portée fournie pour la reprise est invalide.');
    }
    if (
      (requestedClassId != null && requestedClassId !== classId)
      || (generationMode === 'individual' && requestedStudentId != null && requestedStudentId !== targetStudentId)
      || (
        generationMode === 'class'
        && requestedSchoolId != null
        && requestedSchoolId !== storedParameters.schoolId
      )
    ) {
      throw requestError('La portée fournie ne correspond pas à la génération à reprendre.', 409, 'MONTHLY_GENERATION_SCOPE_MISMATCH');
    }
  } else {
    termId = parsePositiveInteger(requestBody.termId) ?? 0;
    if (!termId) throw requestError('termId est obligatoire.');
    periodMonth = parsePeriodMonth(requestBody.month, requestBody.year);
    selectedEvaluationIds = parseEvaluationIds(requestBody.selectedEvaluationIds);
    targetStudentId = null;
    if (generationMode === 'individual') {
      targetStudentId = parsePositiveInteger(requestBody.studentId);
      if (!targetStudentId) throw requestError('studentId est obligatoire.');
      const [targetStudent] = await db.select({
        classId: students.classId,
        schoolId: students.schoolId,
      }).from(students).where(eq(students.id, targetStudentId));
      if (!targetStudent) throw requestError('Élève introuvable.', 404, 'STUDENT_NOT_FOUND');
      if (targetStudent.classId == null) {
        throw requestError('L’élève ne possède pas de classe actuelle.', 400, 'STUDENT_WITHOUT_CURRENT_CLASS');
      }
      if (actor.role !== 'super_admin' && targetStudent.schoolId !== actor.schoolId) {
        throw requestError('Élève hors du périmètre de l’établissement.', 403, 'MONTHLY_BULLETIN_FORBIDDEN');
      }
      classId = targetStudent.classId;
    } else {
      classId = parsePositiveInteger(requestBody.classId) ?? 0;
      if (!classId) throw requestError('classId est obligatoire.');
    }
  }

  const [classRecord] = await db.select({
    id: classes.id,
    academicYearId: classes.academicYearId,
    schoolId: classes.schoolId,
  }).from(classes).where(eq(classes.id, classId));
  if (!classRecord) throw requestError('Classe introuvable.', 404, 'CLASS_NOT_FOUND');

  let requestedStudent: { id: number; classId: number | null; schoolId: number | null } | null = null;
  if (generationMode === 'individual' && targetStudentId != null) {
    const [row] = await db.select({
      id: students.id,
      classId: students.classId,
      schoolId: students.schoolId,
    }).from(students).where(eq(students.id, targetStudentId));
    if (!row) throw requestError('Élève introuvable.', 404, 'STUDENT_NOT_FOUND');
    requestedStudent = row;
    if (row.classId !== classId) {
      throw requestError('L’élève ne fait pas partie de la classe de la génération.', 403, 'MONTHLY_BULLETIN_FORBIDDEN');
    }
  }

  let schoolId = generationMode === 'class'
    ? storedParameters?.schoolId
      ?? (actor.role === 'super_admin' ? requestedSchoolId : actor.schoolId)
      ?? null
    : storedParameters?.schoolId
      ?? requestedStudent?.schoolId
      ?? classRecord.schoolId
      ?? actor.schoolId
      ?? null;
  if (schoolId != null && actor.role !== 'super_admin' && schoolId !== actor.schoolId) {
    throw requestError('Classe hors du périmètre de l’établissement.', 403, 'MONTHLY_BULLETIN_FORBIDDEN');
  }

  if (generationMode === 'class') {
    const [school] = await db.select({ id: schools.id }).from(schools).where(eq(schools.id, schoolId!));
    if (!school) throw requestError('Établissement introuvable.', 404, 'SCHOOL_NOT_FOUND');
  }

  const authorizedRows = await studentAccess.getAuthorizedStudents(
    actor as any,
    generationMode === 'class' ? { classIds: [classId], schoolId: schoolId! } : { classIds: [classId] },
  );
  let classStudents = authorizedRows
    .filter((row: any) => row.classId === classId)
    .map((row: any) => ({
      id: Number(row.id),
      classId: Number(row.classId),
      schoolId: row.schoolId == null ? null : Number(row.schoolId),
      firstName: String(row.firstName ?? ''),
      lastName: String(row.lastName ?? ''),
    }))
    .filter((row: BulletinStudentLike) => isPositiveId(row.id));

  if (schoolId == null) {
    if (generationMode === 'class') {
      throw requestError(
        'Un établissement valide est obligatoire pour la génération mensuelle collective.',
        400,
        'MONTHLY_BULLETIN_SCHOOL_SCOPE_REQUIRED',
      );
    }
    const schoolIds = Array.from(new Set(classStudents
      .map((student: BulletinStudentLike) => student.schoolId)
      .filter((value): value is number => isPositiveId(value))));
    if (schoolIds.length !== 1) {
      throw requestError('Un seul établissement doit être déterminé pour la génération mensuelle.', 400, 'MONTHLY_BULLETIN_SCHOOL_SCOPE_REQUIRED');
    }
    schoolId = schoolIds[0];
  }
  if (!(await hasCurrentSchoolAccess(actor, schoolId, classId))) {
    throw requestError('Classe hors du périmètre autorisé de l’établissement.', 403, 'MONTHLY_BULLETIN_FORBIDDEN');
  }
  classStudents = classStudents.filter((student: BulletinStudentLike) => student.schoolId === schoolId);
  if (classStudents.length === 0) {
    throw requestError('Aucun élève autorisé n’est disponible dans cette classe.', 400, 'MONTHLY_BULLETIN_NO_STUDENTS');
  }
  classStudents.sort((a: BulletinStudentLike, b: BulletinStudentLike) => a.id - b.id);
  const studentIds = classStudents.map((student: BulletinStudentLike) => student.id);

  if (generationMode === 'individual' && (
    targetStudentId == null || !studentIds.includes(targetStudentId)
  )) {
    throw requestError('L’élève n’est pas autorisé dans la classe sélectionnée.', 403, 'MONTHLY_BULLETIN_FORBIDDEN');
  }

  if (storedParameters && (
    storedParameters.schoolId !== schoolId
    || storedParameters.classId !== classId
    || storedParameters.schoolYearId !== classRecord.academicYearId
    || !isSameNumberArray(storedParameters.studentIds, studentIds)
  )) {
    throw requestError('La portée ou l’effectif a changé depuis la création; cette génération ne peut pas être reprise.', 409, 'MONTHLY_GENERATION_SOURCE_CHANGED');
  }

  const [termRecord] = await db.select({
    id: schoolTerms.id,
    academicYearId: schoolTerms.academicYearId,
    startDate: schoolTerms.startDate,
    endDate: schoolTerms.endDate,
  }).from(schoolTerms).where(eq(schoolTerms.id, termId));
  if (!termRecord) throw requestError('Période scolaire introuvable.', 404, 'TERM_NOT_FOUND');
  if (termRecord.academicYearId !== classRecord.academicYearId) {
    throw requestError('La période scolaire ne correspond pas à l’année de la classe.', 400, 'MONTHLY_BULLETIN_TERM_SCOPE_MISMATCH');
  }
  let termDates: { startDate: string; endDate: string };
  try {
    termDates = validateBulletinTermPeriod(termRecord.startDate, termRecord.endDate);
  } catch (error) {
    if (error instanceof InvalidBulletinTermPeriodError) {
      throw requestError(error.message, 400, 'INVALID_BULLETIN_TERM_PERIOD');
    }
    throw error;
  }
  const { periodStartDate, periodEndDate } = resolveMonthlyPeriodDates(
    termDates.startDate,
    termDates.endDate,
    periodMonth,
  );
  const termAvailability = await resolveSchoolTermForClass({
    classId,
    academicYearId: classRecord.academicYearId,
    schoolId,
    date: periodStartDate,
    requestedTermId: termId,
  });
  if ('error' in termAvailability) {
    throw requestError(termAvailability.error, 400, 'MONTHLY_BULLETIN_TERM_UNAVAILABLE');
  }
  if (storedParameters && (
    storedParameters.periodStartDate !== periodStartDate
    || storedParameters.periodEndDate !== periodEndDate
    || storedParameters.classSize !== studentIds.length
  )) {
    throw requestError('Les dates ou l’effectif de la période ont changé; cette génération ne peut pas être reprise.', 409, 'MONTHLY_GENERATION_SOURCE_CHANGED');
  }

  const month = Number(periodMonth.slice(5, 7));
  const year = Number(periodMonth.slice(0, 4));
  const evaluationsForMonth = await loadMonthlyEvaluations(
    schoolId,
    classId,
    termId,
    selectedEvaluationIds,
    month,
    year,
    periodStartDate,
    periodEndDate,
  );
  if (storedSnapshot) {
    const storedEvaluationIds = extractSnapshotEvaluationIds(storedSnapshot);
    const currentSelection = serializeEvaluationSelection(
      evaluationsForMonth,
      storedParameters?.calculationVersion !== 1,
    );
    if (
      !isSameNumberArray(storedEvaluationIds, evaluationsForMonth.map((evaluation) => evaluation.id))
      || stableStringify(storedSnapshot.evaluationSelection) !== stableStringify(currentSelection)
    ) {
      throw requestError('La sélection des évaluations de la génération est incohérente.', 409, 'MONTHLY_GENERATION_SNAPSHOT_INVALID');
    }
  }

  const interrogationCandidates = evaluationsForMonth
    .filter((evaluation) => normalizeEvaluationType(evaluation.type) === 'interrogation')
    .map((evaluation) => ({ id: evaluation.id, subjectId: evaluation.subjectId }));
  let interrogationBySubject: InterrogationBySubject;
  try {
    const defaultRules = resolveInterrogationBySubject(undefined, interrogationCandidates);
    if (storedParameters) {
      const storedRules = storedParameters.calculationVersion === 1
        ? defaultRules
        : resolveInterrogationBySubject(storedParameters.interrogationBySubject, interrogationCandidates);
      if (requestHasInterrogationRules) {
        const requestedRules = resolveInterrogationBySubject(
          requestBody.interrogationBySubject,
          interrogationCandidates,
        );
        if (stableStringify(requestedRules) !== stableStringify(storedRules)) {
          throw requestError(
            'Les règles d’interrogation diffèrent de celles figées au début de la génération.',
            409,
            'MONTHLY_GENERATION_RULES_CHANGED',
          );
        }
      }
      interrogationBySubject = storedRules;
    } else {
      interrogationBySubject = resolveInterrogationBySubject(
        requestBody.interrogationBySubject,
        interrogationCandidates,
      );
    }
  } catch (error) {
    if (error instanceof MonthlyBulletinRequestError) throw error;
    if (error instanceof InterrogationRuleValidationError) {
      throw requestError(error.message, 400, 'INVALID_INTERROGATION_RULES');
    }
    throw error;
  }

  const gradesForMonth = await db.select({
    id: grades.id,
    evaluationId: grades.evaluationId,
    studentId: grades.studentId,
    score: grades.score,
  }).from(grades).where(and(
    inArray(grades.studentId, studentIds),
    inArray(grades.evaluationId, selectedEvaluationIds),
  )).orderBy(sql`${grades.updatedAt} ASC NULLS FIRST`, asc(grades.id));

  const attendance = await loadMonthlyAttendance(
    studentIds,
    schoolId,
    classId,
    periodStartDate,
    periodEndDate,
  );
  const sourceFingerprint = fingerprintMonthlyInputs({
    schoolId,
    classId,
    schoolYearId: classRecord.academicYearId,
    termId,
    periodMonth,
    periodStartDate,
    periodEndDate,
    studentIds,
    evaluations: evaluationsForMonth,
    grades: gradesForMonth,
    attendance,
    ...(storedParameters?.calculationVersion === 1 ? {} : { interrogationBySubject }),
  });
  if (storedParameters && storedParameters.sourceFingerprint !== sourceFingerprint) {
    throw requestError(
      'Les évaluations, notes, effectifs ou données de présence ont changé depuis le début de la génération. Reprise interrompue pour éviter de mélanger les résultats.',
      409,
      'MONTHLY_GENERATION_SOURCE_CHANGED',
    );
  }

  const expectedStudentIds = generationMode === 'class'
    ? studentIds
    : targetStudentId == null ? [] : [targetStudentId];
  const calculationParameters = storedParameters ?? buildMonthlyCalculationParameters({
    generationMode,
    schoolId,
    classId,
    schoolYearId: classRecord.academicYearId,
    termId,
    periodMonth,
    periodStartDate,
    periodEndDate,
    studentIds,
    targetStudentId,
    sourceFingerprint,
    interrogationBySubject,
  });
  const evaluationSelection = storedSnapshot?.evaluationSelection
    ?? serializeEvaluationSelection(evaluationsForMonth);
  const selectionSnapshot: MonthlySelectionSnapshot = storedSnapshot ?? {
    evaluationSelection,
    calculationParameters,
  };
  const selection: BulletinMonthSelection = {
    month,
    year,
    schoolId,
    classId,
    termId,
    selectedEvaluationIds,
  };
  const results = calculateMonthlyResults({
    students: classStudents,
    evaluations: evaluationsForMonth,
    grades: gradesForMonth,
    attendance,
    selection,
    interrogationBySubject,
    calculationVersion: calculationParameters.calculationVersion,
  });

  return {
    schoolId,
    classId,
    schoolYearId: classRecord.academicYearId,
    termId,
    periodMonth,
    periodStartDate,
    periodEndDate,
    month,
    year,
    generationMode,
    studentIds,
    targetStudentId,
    students: classStudents,
    evaluations: evaluationsForMonth,
    evaluationSelection,
    grades: gradesForMonth,
    attendance,
    sourceFingerprint,
    results,
    interrogationBySubject,
    expectedStudentIds,
    snapshot: selectionSnapshot,
  };
};

const storedNumber = (value: number | null): string | null => (
  value == null || !Number.isFinite(value) ? null : value.toFixed(4)
);

const storedRequiredNumber = (value: number): string => (
  Number.isFinite(value) ? value.toFixed(4) : '0.0000'
);

const verifyExistingMonthlyRows = (
  rows: Array<typeof monthlyBulletins.$inferSelect>,
  generationId: number,
  prepared: PreparedMonthlyGeneration,
): Map<number, string> => {
  const expectedStudentIds = new Set(prepared.expectedStudentIds);
  const rowsByStudent = new Map<number, string>();
  for (const row of rows) {
    const calculation = row.calculationParametersSnapshot;
    if (
      row.generationId !== generationId
      || row.schoolId !== prepared.schoolId
      || row.classId !== prepared.classId
      || row.schoolYearId !== prepared.schoolYearId
      || row.termId !== prepared.termId
      || row.periodMonth !== prepared.periodMonth
      || !expectedStudentIds.has(row.studentId)
      || !isRecord(calculation)
      || calculation.sourceFingerprint !== prepared.sourceFingerprint
      || rowsByStudent.has(row.studentId)
    ) {
      throw requestError(
        'Un résultat existant ne correspond pas au snapshot initial de cette génération.',
        409,
        'MONTHLY_GENERATION_RESULT_MISMATCH',
      );
    }
    rowsByStudent.set(row.studentId, row.id);
  }
  return rowsByStudent;
};

const insertMonthlyResult = async (
  generationId: number,
  prepared: PreparedMonthlyGeneration,
  result: MonthlyComputedResult,
): Promise<string> => {
  const [inserted] = await db.insert(monthlyBulletins).values({
    schoolId: prepared.schoolId,
    studentId: result.studentId,
    classId: prepared.classId,
    schoolYearId: prepared.schoolYearId,
    termId: prepared.termId,
    periodMonth: prepared.periodMonth,
    generationId,
    average: storedNumber(result.average),
    classHighestAverage: storedNumber(result.classHighestAverage),
    classLowestAverage: storedNumber(result.classLowestAverage),
    classAverage: storedNumber(result.classAverage),
    totalPoints: storedRequiredNumber(result.totalPoints),
    totalCoefficients: storedRequiredNumber(result.totalCoefficients),
    rank: result.rank,
    unjustifiedAbsencesCount: result.unjustifiedAbsencesCount,
    unjustifiedLateArrivalMinutes: result.unjustifiedLateArrivalMinutes,
    appreciation: null,
    evaluationSelectionSnapshot: prepared.evaluationSelection,
    subjectResultsSnapshot: result.subjectResults,
    calculationParametersSnapshot: {
      ...prepared.snapshot.calculationParameters,
      generationId,
    },
  }).onConflictDoNothing().returning({ id: monthlyBulletins.id });

  if (inserted) return inserted.id;
  const [existing] = await db.select({
    id: monthlyBulletins.id,
    schoolId: monthlyBulletins.schoolId,
    studentId: monthlyBulletins.studentId,
    classId: monthlyBulletins.classId,
    schoolYearId: monthlyBulletins.schoolYearId,
    termId: monthlyBulletins.termId,
    periodMonth: monthlyBulletins.periodMonth,
    generationId: monthlyBulletins.generationId,
    calculationParametersSnapshot: monthlyBulletins.calculationParametersSnapshot,
  }).from(monthlyBulletins).where(and(
    eq(monthlyBulletins.generationId, generationId),
    eq(monthlyBulletins.studentId, result.studentId),
  ));
  if (
    !existing
    || existing.schoolId !== prepared.schoolId
    || existing.classId !== prepared.classId
    || existing.schoolYearId !== prepared.schoolYearId
    || existing.termId !== prepared.termId
    || existing.periodMonth !== prepared.periodMonth
    || !isRecord(existing.calculationParametersSnapshot)
    || existing.calculationParametersSnapshot.sourceFingerprint !== prepared.sourceFingerprint
  ) {
    throw requestError(
      'Un résultat concurrent ne correspond pas au snapshot initial de cette génération.',
      409,
      'MONTHLY_GENERATION_RESULT_MISMATCH',
    );
  }
  return existing.id;
};

const finalizeMonthlyGeneration = async (generationId: number) => db.transaction(async (tx) => {
  const [generation] = await tx.select({
    expectedCount: bulletinGenerations.expectedCount,
  }).from(bulletinGenerations)
    .where(eq(bulletinGenerations.id, generationId))
    .for('update');
  if (!generation) throw requestError('Génération mensuelle introuvable.', 404, 'MONTHLY_GENERATION_NOT_FOUND');
  const [countRow] = await tx.select({
    count: sql<number>`count(*)::int`,
  }).from(monthlyBulletins).where(eq(monthlyBulletins.generationId, generationId));
  const completedCount = Number(countRow?.count ?? 0);
  const status = completedCount === generation.expectedCount
    ? 'completed'
    : completedCount === 0 ? 'failed' : 'incomplete';
  await tx.update(bulletinGenerations).set({
    completedCount,
    status,
    completedAt: status === 'completed' ? new Date() : null,
  }).where(eq(bulletinGenerations.id, generationId));
  return { completedCount, expectedCount: generation.expectedCount, status };
});

const parseHistoryFilter = (value: unknown, name: string): number | undefined => {
  if (value == null || value === '') return undefined;
  const parsed = parsePositiveInteger(value);
  if (parsed == null) throw requestError(`${name} est invalide.`);
  return parsed;
};

const isUuid = (value: unknown): value is string => (
  typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
);

export const registerMonthlyBulletinRoutes = (
  app: express.Express,
  options: RegisterMonthlyBulletinRoutesOptions,
) => {
  const verifyMiddleware = options.verifyMiddleware ?? verifyToken as any;

  const generationHandler = (generationMode: MonthlyGenerationMode): express.RequestHandler => async (req: any, res) => {
    let generationId: number | null = null;
    let created = false;
    try {
      const actor = await options.resolveActor(req);
      if (!actor) return res.status(404).json({ error: 'User not found' });
      if (!['super_admin', 'school_admin', 'school_accountant'].includes(actor.role)) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      const requestBody = isRecord(req.body) ? req.body : {};
      let existingGeneration: {
        id: number;
        classId: number;
        schoolYearId: number;
        termId: number;
        periodMonth: string | null;
        generationType: string;
        expectedCount: number;
        monthlySelectionSnapshot: unknown;
      } | undefined;
      if (requestBody.generationId != null) {
        const requestedGenerationId = parsePositiveInteger(requestBody.generationId);
        if (requestedGenerationId == null) throw requestError('generationId est invalide.');
        const [row] = await db.select({
          id: bulletinGenerations.id,
          classId: bulletinGenerations.classId,
          schoolYearId: bulletinGenerations.schoolYearId,
          termId: bulletinGenerations.termId,
          periodMonth: bulletinGenerations.periodMonth,
          generationType: bulletinGenerations.generationType,
          expectedCount: bulletinGenerations.expectedCount,
          monthlySelectionSnapshot: bulletinGenerations.monthlySelectionSnapshot,
        }).from(bulletinGenerations).where(eq(bulletinGenerations.id, requestedGenerationId));
        if (!row) throw requestError('Génération mensuelle introuvable.', 404, 'MONTHLY_GENERATION_NOT_FOUND');
        existingGeneration = row;
        generationId = row.id;
      }

      const prepared = await prepareMonthlyGeneration(
        actor,
        generationMode,
        requestBody,
        existingGeneration,
      );

      if (!existingGeneration) {
        const [generation] = await db.insert(bulletinGenerations).values({
          classId: prepared.classId,
          schoolYearId: prepared.schoolYearId,
          termId: prepared.termId,
          periodMonth: prepared.periodMonth,
          monthlySelectionSnapshot: prepared.snapshot,
          generationType: 'monthly',
          expectedCount: prepared.expectedStudentIds.length,
          completedCount: 0,
          status: 'running',
        }).returning({ id: bulletinGenerations.id });
        if (!generation) throw new Error('La génération mensuelle n’a pas été créée.');
        generationId = generation.id;
        created = true;
      }

      const currentRows = await db.select().from(monthlyBulletins)
        .where(eq(monthlyBulletins.generationId, generationId));
      const existingIdsByStudent = verifyExistingMonthlyRows(currentRows, generationId, prepared);
      const computedByStudent = new Map(prepared.results.map((result) => [result.studentId, result]));
      const failures: Array<{ studentId: number; message: string }> = [];
      const bulletinIds = new Map(existingIdsByStudent);

      for (const studentId of prepared.expectedStudentIds) {
        if (bulletinIds.has(studentId)) continue;
        const result = computedByStudent.get(studentId);
        if (!result) {
          failures.push({ studentId, message: 'Aucun résultat calculé pour cet élève.' });
          continue;
        }
        try {
          bulletinIds.set(studentId, await insertMonthlyResult(generationId, prepared, result));
        } catch (error) {
          console.error('Échec de la persistance d’un bulletin mensuel.', {
            generationId,
            studentId,
            error,
          });
          failures.push({
            studentId,
            message: error instanceof MonthlyBulletinRequestError
              ? error.message
              : 'La persistance du résultat mensuel a échoué.',
          });
        }
      }

      const finalized = await finalizeMonthlyGeneration(generationId);
      const bulletins = prepared.expectedStudentIds
        .filter((studentId) => bulletinIds.has(studentId))
        .map((studentId) => ({ id: bulletinIds.get(studentId), studentId }));
      const responseStatus = finalized.status === 'failed' ? 409 : created ? 201 : 200;
      return res.status(responseStatus).json({
        generationId,
        generationType: 'monthly',
        status: finalized.status,
        expectedCount: finalized.expectedCount,
        completedCount: finalized.completedCount,
        bulletins,
        failedBulletins: failures,
      });
    } catch (error) {
      if (error instanceof MonthlyBulletinRequestError) {
        return res.status(error.statusCode).json({
          error: error.message,
          code: error.code,
          ...(generationId == null ? {} : { generationId }),
        });
      }
      console.error('Échec de la génération mensuelle des bulletins.', error);
      return res.status(500).json({ error: 'La génération mensuelle des bulletins a échoué.' });
    }
  };

  app.post(
    '/api/bulletins/generate-monthly',
    verifyMiddleware,
    getMonthlyGenerationAccessMiddleware,
    generationHandler('individual'),
  );
  app.post(
    '/api/bulletins/generate-monthly-class',
    verifyMiddleware,
    getMonthlyGenerationAccessMiddleware,
    generationHandler('class'),
  );

  app.get('/api/monthly-bulletins', verifyMiddleware, getMonthlyHistoryAccessMiddleware, async (req: any, res) => {
    try {
      const actor = await options.resolveActor(req);
      if (!actor) return res.status(404).json({ error: 'User not found' });
      if (!['super_admin', 'school_admin'].includes(actor.role)) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      const filters = {
        schoolId: parseHistoryFilter(req.query.schoolId, 'schoolId'),
        schoolYearId: parseHistoryFilter(req.query.schoolYearId, 'schoolYearId'),
        termId: parseHistoryFilter(req.query.termId, 'termId'),
        classId: parseHistoryFilter(req.query.classId, 'classId'),
        studentId: parseHistoryFilter(req.query.studentId, 'studentId'),
        periodMonth: req.query.periodMonth == null || req.query.periodMonth === ''
          ? undefined
          : String(req.query.periodMonth),
        page: parseHistoryFilter(req.query.page, 'page') ?? 1,
        pageSize: parseHistoryFilter(req.query.pageSize, 'pageSize') ?? 20,
      };
      if (
        filters.periodMonth != null
        && (!isIsoDate(filters.periodMonth) || filters.periodMonth.slice(8) !== '01')
      ) {
        throw requestError('periodMonth doit être une date valide au premier du mois.');
      }
      if (actor.role !== 'super_admin' && actor.schoolId == null) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      if (actor.role !== 'super_admin' && filters.schoolId != null && filters.schoolId !== actor.schoolId) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      const schoolId = actor.role === 'super_admin' ? filters.schoolId : actor.schoolId!;
      const conditions = [
        ...(schoolId == null ? [] : [eq(monthlyBulletins.schoolId, schoolId)]),
        ...(filters.schoolYearId == null ? [] : [eq(monthlyBulletins.schoolYearId, filters.schoolYearId)]),
        ...(filters.termId == null ? [] : [eq(monthlyBulletins.termId, filters.termId)]),
        ...(filters.classId == null ? [] : [eq(monthlyBulletins.classId, filters.classId)]),
        ...(filters.studentId == null ? [] : [eq(monthlyBulletins.studentId, filters.studentId)]),
        ...(filters.periodMonth == null ? [] : [eq(monthlyBulletins.periodMonth, filters.periodMonth)]),
      ];
      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const page = Math.max(1, filters.page);
      const pageSize = Math.min(100, Math.max(1, filters.pageSize));
      const offset = (page - 1) * pageSize;
      let countQuery = db.select({
        count: sql<number>`count(*)::int`,
      }).from(monthlyBulletins);
      if (whereClause) countQuery = countQuery.where(whereClause) as typeof countQuery;
      const [countRow] = await countQuery;

      let listQuery = db.select({
        id: monthlyBulletins.id,
        schoolId: monthlyBulletins.schoolId,
        studentId: monthlyBulletins.studentId,
        studentFirstName: students.firstName,
        studentLastName: students.lastName,
        classId: monthlyBulletins.classId,
        className: classes.name,
        schoolYearId: monthlyBulletins.schoolYearId,
        schoolYearName: academicYears.name,
        termId: monthlyBulletins.termId,
        termName: schoolTerms.name,
        periodMonth: monthlyBulletins.periodMonth,
        average: monthlyBulletins.average,
        rank: monthlyBulletins.rank,
        generatedAt: monthlyBulletins.generatedAt,
        createdAt: monthlyBulletins.createdAt,
      }).from(monthlyBulletins)
        .innerJoin(students, eq(monthlyBulletins.studentId, students.id))
        .innerJoin(classes, eq(monthlyBulletins.classId, classes.id))
        .innerJoin(academicYears, eq(monthlyBulletins.schoolYearId, academicYears.id))
        .leftJoin(schoolTerms, eq(monthlyBulletins.termId, schoolTerms.id))
        .orderBy(desc(monthlyBulletins.generatedAt), desc(monthlyBulletins.id))
        .limit(pageSize)
        .offset(offset);
      if (whereClause) listQuery = listQuery.where(whereClause) as typeof listQuery;
      const rows = await listQuery;
      res.setHeader('Cache-Control', 'private, no-store');
      return res.json({
        page,
        pageSize,
        total: Number(countRow?.count ?? 0),
        items: rows.map((row) => ({
          id: row.id,
          schoolId: row.schoolId,
          studentId: row.studentId,
          studentName: `${row.studentLastName} ${row.studentFirstName}`.trim(),
          classId: row.classId,
          className: row.className,
          schoolYearId: row.schoolYearId,
          schoolYearName: row.schoolYearName,
          termId: row.termId,
          termName: row.termName,
          periodMonth: row.periodMonth,
          average: row.average == null ? null : Number(row.average),
          rank: row.rank,
          generatedAt: row.generatedAt.toISOString(),
          createdAt: row.createdAt.toISOString(),
        })),
      });
    } catch (error) {
      if (error instanceof MonthlyBulletinRequestError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      console.error('Échec de la consultation de l’historique mensuel.', error);
      return res.status(500).json({ error: 'La consultation de l’historique mensuel a échoué.' });
    }
  });

  app.get('/api/monthly-bulletins/:id', verifyMiddleware, getMonthlyHistoryAccessMiddleware, async (req: any, res) => {
    try {
      const actor = await options.resolveActor(req);
      if (!actor) return res.status(404).json({ error: 'User not found' });
      if (!['super_admin', 'school_admin'].includes(actor.role)) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      const id = req.params.id;
      if (!isUuid(id)) return res.status(400).json({ error: 'Identifiant de bulletin mensuel invalide.' });
      if (actor.role !== 'super_admin' && actor.schoolId == null) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      const conditions = [
        eq(monthlyBulletins.id, id),
        ...(actor.role === 'super_admin' ? [] : [eq(monthlyBulletins.schoolId, actor.schoolId!)]),
      ];
      const [row] = await db.select({
        id: monthlyBulletins.id,
        schoolId: monthlyBulletins.schoolId,
        studentId: monthlyBulletins.studentId,
        studentFirstName: students.firstName,
        studentLastName: students.lastName,
        classId: monthlyBulletins.classId,
        className: classes.name,
        schoolYearId: monthlyBulletins.schoolYearId,
        schoolYearName: academicYears.name,
        termId: monthlyBulletins.termId,
        termName: schoolTerms.name,
        periodMonth: monthlyBulletins.periodMonth,
        average: monthlyBulletins.average,
        classHighestAverage: monthlyBulletins.classHighestAverage,
        classLowestAverage: monthlyBulletins.classLowestAverage,
        classAverage: monthlyBulletins.classAverage,
        totalPoints: monthlyBulletins.totalPoints,
        totalCoefficients: monthlyBulletins.totalCoefficients,
        rank: monthlyBulletins.rank,
        unjustifiedAbsencesCount: monthlyBulletins.unjustifiedAbsencesCount,
        unjustifiedLateArrivalMinutes: monthlyBulletins.unjustifiedLateArrivalMinutes,
        appreciation: monthlyBulletins.appreciation,
        evaluationSelectionSnapshot: monthlyBulletins.evaluationSelectionSnapshot,
        subjectResultsSnapshot: monthlyBulletins.subjectResultsSnapshot,
        calculationParametersSnapshot: monthlyBulletins.calculationParametersSnapshot,
        generationId: monthlyBulletins.generationId,
        generatedAt: monthlyBulletins.generatedAt,
        createdAt: monthlyBulletins.createdAt,
      }).from(monthlyBulletins)
        .innerJoin(students, eq(monthlyBulletins.studentId, students.id))
        .innerJoin(classes, eq(monthlyBulletins.classId, classes.id))
        .innerJoin(academicYears, eq(monthlyBulletins.schoolYearId, academicYears.id))
        .leftJoin(schoolTerms, eq(monthlyBulletins.termId, schoolTerms.id))
        .where(and(...conditions));
      if (!row) return res.status(404).json({ error: 'Bulletin mensuel introuvable.' });
      res.setHeader('Cache-Control', 'private, no-store');
      return res.json({
        ...row,
        studentName: `${row.studentLastName} ${row.studentFirstName}`.trim(),
        average: row.average == null ? null : Number(row.average),
        classHighestAverage: row.classHighestAverage == null ? null : Number(row.classHighestAverage),
        classLowestAverage: row.classLowestAverage == null ? null : Number(row.classLowestAverage),
        classAverage: row.classAverage == null ? null : Number(row.classAverage),
        totalPoints: Number(row.totalPoints),
        totalCoefficients: Number(row.totalCoefficients),
        generatedAt: row.generatedAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
      });
    } catch (error) {
      console.error('Échec de la lecture du bulletin mensuel.', error);
      return res.status(500).json({ error: 'La lecture du bulletin mensuel a échoué.' });
    }
  });

  const loadMonthlyPdfData = async (
    actor: MonthlyRouteActor,
    id: string,
  ): Promise<MonthlyBulletinPdfData | null> => {
    const conditions = [
      eq(monthlyBulletins.id, id),
      ...(actor.role === 'super_admin' ? [] : [eq(monthlyBulletins.schoolId, actor.schoolId!)]),
    ];
    const [row] = await db.select({
      id: monthlyBulletins.id,
      schoolId: monthlyBulletins.schoolId,
      studentId: monthlyBulletins.studentId,
      studentFirstName: students.firstName,
      studentLastName: students.lastName,
      classId: monthlyBulletins.classId,
      className: classes.name,
      schoolName: schools.name,
      schoolOfficialName: schools.officialName,
      schoolAbbreviation: schools.abbreviation,
      schoolAddress: schools.address,
      schoolPhone: schools.phone,
      schoolEmail: schools.email,
      principalName: schools.principalName,
      principalGender: schools.principalGender,
      logoPath: schools.logoPath,
      schoolYearName: academicYears.name,
      termName: schoolTerms.name,
      termStartDate: schoolTerms.startDate,
      termEndDate: schoolTerms.endDate,
      periodMonth: monthlyBulletins.periodMonth,
      average: monthlyBulletins.average,
      classAverage: monthlyBulletins.classAverage,
      rank: monthlyBulletins.rank,
      totalPoints: monthlyBulletins.totalPoints,
      totalCoefficients: monthlyBulletins.totalCoefficients,
      appreciation: monthlyBulletins.appreciation,
      unjustifiedAbsencesCount: monthlyBulletins.unjustifiedAbsencesCount,
      unjustifiedLateArrivalMinutes: monthlyBulletins.unjustifiedLateArrivalMinutes,
      evaluationSelectionSnapshot: monthlyBulletins.evaluationSelectionSnapshot,
      subjectResultsSnapshot: monthlyBulletins.subjectResultsSnapshot,
      calculationParametersSnapshot: monthlyBulletins.calculationParametersSnapshot,
    }).from(monthlyBulletins)
      .innerJoin(students, eq(monthlyBulletins.studentId, students.id))
      .innerJoin(classes, eq(monthlyBulletins.classId, classes.id))
      .innerJoin(schools, eq(monthlyBulletins.schoolId, schools.id))
      .innerJoin(academicYears, eq(monthlyBulletins.schoolYearId, academicYears.id))
      .leftJoin(schoolTerms, eq(monthlyBulletins.termId, schoolTerms.id))
      .where(and(...conditions));
    if (!row) return null;

    const calculations: Record<string, unknown> = isRecord(row.calculationParametersSnapshot)
      ? row.calculationParametersSnapshot
      : {};
    const classSize = typeof calculations.classSize === 'number' ? calculations.classSize : 0;
    const termStartDate = typeof calculations.periodStartDate === 'string'
      ? calculations.periodStartDate
      : row.termStartDate;
    const termEndDate = typeof calculations.periodEndDate === 'string'
      ? calculations.periodEndDate
      : row.termEndDate;

    const subjectNames = Array.from(new Set(
      row.subjectResultsSnapshot
        .map((result) => typeof result.subject === 'string' ? result.subject.trim() : '')
        .filter(Boolean),
    ));
    const subjectRows = subjectNames.length === 0
      ? []
      : await db.select({ name: subjects.name, code: subjects.code })
        .from(subjects)
        .where(and(eq(subjects.schoolId, row.schoolId), inArray(subjects.name, subjectNames)));
    const subjectCodes: Record<string, string> = {};
    subjectRows.forEach((subject) => {
      if (subject.code?.trim()) subjectCodes[subject.name] = subject.code.trim();
    });

    const lyceeRows = await db.select({ code: cycles.code, isActive: schoolCycles.isActive })
      .from(schoolCycles)
      .innerJoin(cycles, eq(schoolCycles.cycleId, cycles.id))
      .where(eq(schoolCycles.schoolId, row.schoolId));

    return {
      id: row.id,
      schoolId: row.schoolId,
      studentId: row.studentId,
      studentName: `${row.studentLastName} ${row.studentFirstName}`.trim(),
      className: row.className,
      classSize,
      schoolName: row.schoolName,
      schoolOfficialName: row.schoolOfficialName,
      schoolAbbreviation: row.schoolAbbreviation,
      schoolAddress: row.schoolAddress,
      schoolPhone: row.schoolPhone,
      schoolEmail: row.schoolEmail,
      principalName: row.principalName,
      principalGender: row.principalGender,
      schoolHasLycee: lyceeRows.some((cycle) => cycle.code === 'lycee' && cycle.isActive),
      logoPath: row.logoPath,
      schoolYearName: row.schoolYearName,
      termName: row.termName,
      termStartDate,
      termEndDate,
      periodMonth: row.periodMonth,
      average: row.average == null ? null : Number(row.average),
      classAverage: row.classAverage == null ? null : Number(row.classAverage),
      rank: row.rank,
      totalPoints: Number(row.totalPoints),
      totalCoefficients: Number(row.totalCoefficients),
      appreciation: row.appreciation,
      unjustifiedAbsencesCount: row.unjustifiedAbsencesCount,
      unjustifiedLateArrivalMinutes: row.unjustifiedLateArrivalMinutes,
      evaluationSelectionSnapshot: row.evaluationSelectionSnapshot,
      subjectResultsSnapshot: row.subjectResultsSnapshot,
      subjectCodes,
    };
  };

  app.get('/api/monthly-bulletins/:id/pdf', verifyMiddleware, getMonthlyHistoryAccessMiddleware, async (req: any, res) => {
    try {
      const actor = await options.resolveActor(req);
      if (!actor) return res.status(404).json({ error: 'User not found' });
      if (!['super_admin', 'school_admin'].includes(actor.role)) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      const id = req.params.id;
      if (!isUuid(id)) return res.status(400).json({ error: 'Identifiant de bulletin mensuel invalide.' });
      const data = await loadMonthlyPdfData(actor, id);
      if (!data) return res.status(404).json({ error: 'Bulletin mensuel introuvable.' });
      const bytes = await createMonthlyBulletinPdfDocument(data);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="bulletin-mensuel-${id}.pdf"`);
      return res.status(200).send(Buffer.from(bytes));
    } catch (error) {
      console.error('Échec de la génération du PDF mensuel.', error);
      return res.status(500).json({ error: 'La génération du PDF mensuel a échoué.' });
    }
  });

  app.get('/api/monthly-bulletins/pdf/batch', verifyMiddleware, getMonthlyHistoryAccessMiddleware, async (req: any, res) => {
    try {
      const actor = await options.resolveActor(req);
      if (!actor) return res.status(404).json({ error: 'User not found' });
      if (!['super_admin', 'school_admin'].includes(actor.role)) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      const generationId = parsePositiveInteger(req.query.generationId);
      if (generationId == null) {
        return res.status(400).json({ error: 'Identifiant de génération mensuelle invalide.' });
      }
      const [generation] = await db.select({
        id: bulletinGenerations.id,
        schoolYearId: bulletinGenerations.schoolYearId,
      }).from(bulletinGenerations).where(eq(bulletinGenerations.id, generationId));
      if (!generation) return res.status(404).json({ error: 'Génération mensuelle introuvable.' });
      const rows = await db.select({ id: monthlyBulletins.id })
        .from(monthlyBulletins)
        .where(and(
          eq(monthlyBulletins.generationId, generationId),
          ...(actor.role === 'super_admin' ? [] : [eq(monthlyBulletins.schoolId, actor.schoolId!)]),
        ));
      let bulletins: MonthlyBulletinPdfData[] = [];
      const ids = Array.from(new Set(rows.map((row) => row.id)));
      if (ids.length === 0) return res.status(400).json({ error: 'Aucun bulletin mensuel à télécharger.' });
      for (const id of ids) {
        const data = await loadMonthlyPdfData(actor, id);
        if (data) bulletins.push(data);
      }
      if (bulletins.length === 0) return res.status(404).json({ error: 'Aucun bulletin mensuel accessible.' });

      const mergedPdf = await PDFDocument.create();
      for (const data of bulletins) {
        const sourcePdf = await PDFDocument.load(await createMonthlyBulletinPdfDocument(data));
        const copiedPages = await mergedPdf.copyPages(sourcePdf, sourcePdf.getPageIndices());
        copiedPages.forEach((page) => mergedPdf.addPage(page));
      }
      const bytes = await mergedPdf.save({ useObjectStreams: false });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline; filename="bulletins-mensuels-generation.pdf"');
      return res.status(200).send(Buffer.from(bytes));
    } catch (error) {
      console.error('Échec du téléchargement collectif des bulletins mensuels.', error);
      return res.status(500).json({ error: 'La génération collective du PDF mensuel a échoué.' });
    }
  });
};
