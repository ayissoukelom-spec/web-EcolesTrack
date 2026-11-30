import type express from 'express';
import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { requireRole, verifyToken } from '../middleware/auth.ts';
import studentAccess, { isApprovedClassForSchool } from './studentAccess';
import { bulletinGenerations } from '../db/schema.ts';
import {
  absences,
  bulletinLines,
  bulletins,
  classes,
  evaluations,
  grades,
  lateArrivals,
  schoolSubjects,
  schoolTerms,
  students,
  subjects,
  teachers,
  users,
} from '../db/schema.ts';
import {
  calculateStudentTermAverage,
  calculateClassAverage,
  calculateFinalSubjectAverage,
  calculateTypeWeightedAverage,
  calculateWeightedSubjectAverage,
  findSubjectsMissingValidComposition,
  getBulletinCalculationType,
  formatMissingCompositionMessage,
  resolveSubjectCoefficientFromPublishedComposition,
  type BulletinEvaluationLike,
  type BulletinGradeLike,
  type BulletinStudentLike,
} from './bulletinService';
import { getGradeAppreciation } from './gradeColor';
import { resolveSchoolTermForClass } from './educationStructure.ts';
import { assertSchoolActiveInTransaction, SchoolSuspendedError } from './schoolSuspension.ts';
import { sortStudentsAlphabetically } from './studentOrdering';
import {
  InvalidBulletinTermPeriodError,
  unjustifiedAbsenceCondition,
  unjustifiedLateArrivalCondition,
  validateBulletinTermPeriod,
} from './bulletinAttendance';
import {
  appendAuditEvent as writeAuditEvent,
  createAuditSnapshot,
  type AuditEventActor,
  type AuditEventInput,
} from './auditEvents.ts';
import type { OfficialBulletinSafeErrorDiagnostics } from './officialBulletinIssuanceService.ts';

export interface BulletinLineSnapshotInput {
  subjectId: number | null;
  subjectName: string;
  subjectTypeName?: string | null;
  coefficient: number | null;
  average: number | null;
  interrogation?: number | null;
  devoir?: number | null;
  composition?: number | null;
  classAverage?: number | null;
  noteCoef?: number | null;
  teacherName?: string | null;
  teacherComment?: string | null;
  rank?: number | null;
  signature?: string | null;
  subjectTypeId?: number | null;
  sortOrder?: number | null;
}

export interface BulletinSubjectGroup<T> {
  subjectTypeId: number | null;
  subjectTypeName: string;
  sortOrder: number;
  lines: T[];
}

export const groupBulletinLinesBySubjectType = <T extends {
  subjectTypeName?: string | null;
  subjectTypeId?: number | null;
  sortOrder?: number | null;
}>(
  lines: T[],
): BulletinSubjectGroup<T>[] => {
  const groups = new Map<string, BulletinSubjectGroup<T>>();

  for (const line of lines) {
    const subjectTypeId = typeof line.subjectTypeId === 'number'
      ? line.subjectTypeId
      : null;
    const subjectTypeName = line.subjectTypeName?.trim() || 'Matières sans type';
    const sortOrder = Number(line.sortOrder ?? 0);
    const groupKey = subjectTypeId == null ? 'null' : String(subjectTypeId);
    const group = groups.get(groupKey) ?? {
      subjectTypeId,
      subjectTypeName,
      sortOrder: Number.isFinite(sortOrder) ? sortOrder : 0,
      lines: [],
    };
    group.lines.push(line);
    groups.set(groupKey, group);
  }

  return [...groups.values()].sort((a, b) => {
    if (a.subjectTypeId == null) return 1;
    if (b.subjectTypeId == null) return -1;
    return a.sortOrder - b.sortOrder || a.subjectTypeId - b.subjectTypeId;
  });
};

export interface SubjectTypeMetadata {
  subjectTypeId: number;
  subjectTypeName: string;
  sortOrder: number;
}

export interface CreateBulletinInput {
  studentId: number;
  classId: number;
  schoolYearId: number;
  termId: number;
  termStartDateSnapshot: string;
  termEndDateSnapshot: string;
  unjustifiedAbsencesCount: number;
  unjustifiedLateArrivalMinutes: number;
  generationId?: number | null;
  schoolScopeVersion?: number;
  average: number | null;
  classHighestAverage?: number | null;
  classLowestAverage?: number | null;
  classAverage?: number | null;
  totalPoints: number;
  totalCoefficients: number;
  rank: number | null;
  mention: string | null;
  appreciation: string | null;
  generatedAt: Date;
}

export interface BulletinSnapshotResult {
  bulletinId: number;
  studentId: number;
  termId: number;
  average: number | null;
  totalPoints: number;
  totalCoefficients: number;
  rank: number | null;
  mention: string | null;
  appreciation: string | null;
  linesCount: number;
  subjectGroups: BulletinSubjectGroup<BulletinLineSnapshotInput>[];
}

export interface BulletinSnapshotContext {
  appendAuditEvent?(event: AuditEventInput): Promise<void>;
  getStudentById(studentId: number): Promise<{ id: number; classId: number; schoolId: number; firstName: string; lastName: string } | null>;
  getClassById(classId: number): Promise<{ id: number; academicYearId: number } | null>;
  getTermById(termId: number): Promise<{
    id: number;
    academicYearId: number;
    periodType?: string | null;
    startDate?: string | null;
    endDate?: string | null;
  } | null>;
  getUnjustifiedAbsencesCount(studentId: number, classId: number, schoolId: number, startDate: string, endDate: string): Promise<number>;
  getUnjustifiedLateArrivalMinutes(studentId: number, classId: number, schoolId: number, startDate: string, endDate: string): Promise<number>;
  getClassStudents(classId: number, schoolId: number): Promise<Array<{ id: number; classId: number; schoolId: number; firstName: string; lastName: string }>>;
  getClassTermEvaluations(classId: number, termId: number, schoolId: number): Promise<BulletinEvaluationLike[]>;
  getGradesForStudents(studentIds: number[], evaluationIds: number[]): Promise<BulletinGradeLike[]>;
  getTeacherNames(teacherIds: number[]): Promise<Map<number, string>>;
  getSubjectTypes(schoolId: number): Promise<Map<string, SubjectTypeMetadata>>;
  getSubjectIdsByName(schoolId: number, subjectNames: string[]): Promise<Map<string, number>>;
  getSubjectMetadataByName(schoolId: number, subjectNames: string[]): Promise<Map<string, { id: number; name: string }>>;
  getSubjectMetadataByIds(subjectIds: number[]): Promise<Map<number, { id: number; name: string }>>;
  insertBulletin(payload: CreateBulletinInput): Promise<{ id: number }>;
  insertBulletinLines(bulletinId: number, lines: BulletinLineSnapshotInput[]): Promise<void>;
}

const countUnjustifiedAbsences = async (
  tx: any,
  studentId: number,
  classId: number,
  schoolId: number,
  startDate: string,
  endDate: string,
): Promise<number> => {
  const [row] = await tx.select({
    count: sql<number>`count(distinct ${absences.id})::int`,
  }).from(absences).where(and(
    eq(absences.studentId, studentId),
    eq(absences.classId, classId),
    eq(absences.schoolId, schoolId),
    sql`${absences.date} >= ${startDate}`,
    sql`${absences.date} <= ${endDate}`,
    unjustifiedAbsenceCondition(),
  ));
  return Number(row?.count ?? 0);
};

const countUnjustifiedLateArrivalMinutes = async (
  tx: any,
  studentId: number,
  classId: number,
  schoolId: number,
  startDate: string,
  endDate: string,
): Promise<number> => {
  const [row] = await tx.select({
    total: sql<number>`coalesce(sum(${lateArrivals.lateMinutes}), 0)::int`,
  }).from(lateArrivals).where(and(
    eq(lateArrivals.studentId, studentId),
    eq(lateArrivals.classId, classId),
    eq(lateArrivals.schoolId, schoolId),
    sql`${lateArrivals.date} >= ${startDate}`,
    sql`${lateArrivals.date} <= ${endDate}`,
    unjustifiedLateArrivalCondition(),
  ));
  const totalMinutes = Number(row?.total ?? 0);
  if (!Number.isInteger(totalMinutes) || totalMinutes < 0) {
    throw new Error('Unjustified late-arrival minutes must be a non-negative integer.');
  }
  return totalMinutes;
};

export const loadSubjectTypeNames = async (tx: any, schoolId: number): Promise<Map<string, SubjectTypeMetadata>> => {
  const result = await tx.execute(sql`
    SELECT
      s.name AS "subjectName",
      COALESCE(st_school.id, st_local.id) AS "subjectTypeId",
      COALESCE(st_school.name, st_local.name) AS "subjectTypeName",
      COALESCE(st_school.sort_order, st_local.sort_order, 0) AS "sortOrder"
    FROM subjects s
    INNER JOIN school_subjects ss
      ON ss.subject_id = s.id
     AND ss.school_id = ${schoolId}
     AND ss.status = 'approved'
    LEFT JOIN subject_types st_school ON st_school.id = ss.subject_type_id
    LEFT JOIN subject_types st_local ON st_local.id = s.subject_type_id
    ORDER BY s.id
  `);
  const rows = (result?.rows ?? result) as Array<{ subjectName: string; subjectTypeId?: number | null; subjectTypeName?: string | null; sortOrder?: number | null }>;

  return new Map(rows
    .filter((row) => row.subjectTypeId != null && row.subjectTypeName != null)
    .map((row) => [row.subjectName, {
      subjectTypeId: Number(row.subjectTypeId),
      subjectTypeName: row.subjectTypeName as string,
      sortOrder: Number(row.sortOrder ?? 0),
    }]));
};

const normalizeSubjectResolutionKey = (value: string | null | undefined): string => String(value ?? '')
  .trim()
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const buildSubjectResolutionKeys = (value: string | null | undefined): string[] => {
  const normalized = normalizeSubjectResolutionKey(value);
  if (!normalized) return [];

  const keys = new Set<string>([normalized]);
  const words = normalized.split(' ');
  const lastWord = words.at(-1);
  if (!lastWord) return [...keys];

  const singularWithoutS = lastWord.replace(/s$/, '');
  const singularWithoutEs = lastWord.replace(/es$/, '');

  if (singularWithoutS && singularWithoutS !== lastWord) {
    keys.add([...words.slice(0, -1), singularWithoutS].join(' '));
  }
  if (singularWithoutEs && singularWithoutEs !== lastWord) {
    keys.add([...words.slice(0, -1), singularWithoutEs].join(' '));
  }

  return [...keys];
};

export const resolveCurrentSubjectMetadataByName = async (
  tx: any,
  schoolId: number,
  subjectNames: string[],
): Promise<Map<string, { id: number; name: string }>> => {
  const uniqueNames = Array.from(new Set(subjectNames
    .map((name) => String(name ?? '').trim())
    .filter(Boolean)));
  if (uniqueNames.length === 0) return new Map();

  const approvedRows = await tx.select({
    id: subjects.id,
    name: subjects.name,
    schoolId: subjects.schoolId,
  })
    .from(subjects)
    .innerJoin(schoolSubjects, eq(schoolSubjects.subjectId, subjects.id))
    .where(and(
      eq(schoolSubjects.schoolId, schoolId),
      eq(schoolSubjects.status, 'approved'),
    ));

  const approvedByKey = new Map<string, { id: number; name: string }[]>();
  for (const row of approvedRows) {
    const currentName = String(row.name ?? '').trim();
    if (!currentName) continue;
    for (const key of buildSubjectResolutionKeys(currentName)) {
      const existing = approvedByKey.get(key) ?? [];
      existing.push({ id: row.id, name: currentName });
      approvedByKey.set(key, existing);
    }
  }

  const result = new Map<string, { id: number; name: string }>();

  for (const legacyName of uniqueNames) {
    if (result.has(legacyName)) continue;

    const candidateMatches = Array.from(new Set(
      buildSubjectResolutionKeys(legacyName)
        .flatMap((key) => approvedByKey.get(key) ?? [])
        .map((match) => `${match.id}:${match.name}`),
    )).map((key) => {
      const [id, ...nameParts] = key.split(':');
      return { id: Number(id), name: nameParts.join(':') };
    });

    if (candidateMatches.length !== 1) continue;
    result.set(legacyName, candidateMatches[0]);
  }

  return result;
};

export const resolveCurrentSubjectIdsByName = async (
  tx: any,
  schoolId: number,
  subjectNames: string[],
): Promise<Map<string, number>> => {
  const metadata = await resolveCurrentSubjectMetadataByName(tx, schoolId, subjectNames);
  return new Map(Array.from(metadata.entries()).map(([legacyName, subject]) => [legacyName, subject.id]));
};

export interface BulletinSnapshotPersistence {
  transaction<T>(run: (ctx: BulletinSnapshotContext) => Promise<T>): Promise<T>;
}

const toStoredNumber = (value: number | null): string | null => {
  if (value == null || !Number.isFinite(value)) return null;
  return value.toFixed(4);
};

const toStoredStrictNumber = (value: number): string => {
  if (!Number.isFinite(value)) return '0.0000';
  return value.toFixed(4);
};

const resolveMention = (average: number | null): string | null => {
  if (average == null) return null;
  if (average >= 16) return 'Très bien';
  if (average >= 14) return 'Bien';
  if (average >= 12) return 'Assez bien';
  if (average >= 10) return 'Passable';
  return 'Insuffisant';
};

const resolveAppreciation = (average: number | null, periodType: string | null | undefined = 'trimester'): string | null => {
  const periodLabel = periodType === 'semester' ? 'semestre' : 'trimestre';
  if (average == null) return `Aucune note disponible pour ce ${periodLabel}.`;
  if (average >= 16) return `Excellent ${periodLabel}, continuez ainsi.`;
  if (average >= 14) return `Très bon ${periodLabel}, avec des résultats solides.`;
  if (average >= 12) return `Bon ${periodLabel}, efforts réguliers.`;
  if (average >= 10) return `${periodLabel.charAt(0).toUpperCase()}${periodLabel.slice(1)} satisfaisant, peut progresser.`;
  return 'Des efforts supplémentaires sont attendus.';
};

export interface AnnualPeriodLike {
  id: number;
  name: string;
  periodType?: string | null;
  orderIndex?: number | null;
  academicYearId?: number | null;
  cycleId?: number | null;
  startDate?: string | null;
  endDate?: string | null;
}

export interface AnnualBulletinLike {
  id: number;
  studentId: number;
  schoolYearId: number;
  termId: number;
  average: number | string | null;
}

const inferAnnualPeriodType = (term: AnnualPeriodLike): string | null => {
  if (term.periodType) return term.periodType;
  const normalizedName = String(term.name ?? '').trim();
  if (/semestre/i.test(normalizedName)) return 'semester';
  if (/trimestre/i.test(normalizedName)) return 'trimester';
  return null;
};

export const resolveAnnualPeriodScope = (
  currentTermId: number,
  terms: AnnualPeriodLike[],
  schoolYearId: number,
): { periods: AnnualPeriodLike[]; availablePeriods: AnnualPeriodLike[]; isLastPeriod: boolean } => {
  const currentTerm = terms.find((term) => term.id === currentTermId);
  if (!currentTerm) return { periods: [], availablePeriods: [], isLastPeriod: false };

  const currentType = inferAnnualPeriodType(currentTerm);
  const scopedTerms = terms.filter((term) => (
    (term.academicYearId == null || term.academicYearId === schoolYearId)
    && (!currentType || inferAnnualPeriodType(term) === currentType)
    && (currentTerm.cycleId == null || term.cycleId == null || term.cycleId === currentTerm.cycleId)
  ));
  const hasCompleteDates = scopedTerms.every((term) => term.startDate && term.endDate);
  const orderedTerms = [...scopedTerms].sort((a, b) => {
    if (hasCompleteDates && a.startDate !== b.startDate) return String(a.startDate).localeCompare(String(b.startDate));
    if (hasCompleteDates && a.endDate !== b.endDate) return String(a.endDate).localeCompare(String(b.endDate));
    return (a.orderIndex ?? 0) - (b.orderIndex ?? 0) || a.id - b.id;
  });
  const expectedPeriodCount = currentType === 'semester' ? 2 : currentType === 'trimester' ? 3 : orderedTerms.length;
  const annualTerms = orderedTerms.length > expectedPeriodCount
    ? currentType === 'semester'
      ? [orderedTerms[0], orderedTerms.at(-1)!]
      : orderedTerms.slice(-expectedPeriodCount)
    : orderedTerms;
  const currentTermIndex = orderedTerms.findIndex((term) => term.id === currentTermId);
  const availablePeriods = currentTermIndex < 0 ? [] : orderedTerms.slice(0, currentTermIndex + 1);

  return {
    periods: annualTerms,
    availablePeriods,
    isLastPeriod: annualTerms.at(-1)?.id === currentTermId,
  };
};

const parseAnnualAverage = (value: number | string | null): number | null => {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export const calculateAnnualBulletinResults = ({
  targetStudentId,
  classStudentIds,
  periods,
  bulletins,
}: {
  targetStudentId: number;
  classStudentIds: number[];
  periods: AnnualPeriodLike[];
  bulletins: AnnualBulletinLike[];
}): { annualAverage: number | null; annualRank: number | null } => {
  if (periods.length === 0) return { annualAverage: null, annualRank: null };

  const latestByStudentTerm = new Map<string, AnnualBulletinLike>();
  for (const bulletin of bulletins) {
    if (!periods.some((period) => period.id === bulletin.termId)) continue;
    const key = `${bulletin.studentId}:${bulletin.termId}`;
    const current = latestByStudentTerm.get(key);
    if (!current || bulletin.id > current.id) latestByStudentTerm.set(key, bulletin);
  }

  const annualAverages = classStudentIds.map((studentId) => {
    const periodAverages = periods
      .map((period) => parseAnnualAverage(latestByStudentTerm.get(`${studentId}:${period.id}`)?.average ?? null))
      .filter((value): value is number => value != null);
    const average = periodAverages.length > 0
      ? periodAverages.reduce((sum, value) => sum + value, 0) / periodAverages.length
      : null;
    return { studentId, average };
  }).filter((entry): entry is { studentId: number; average: number } => entry.average != null);

  annualAverages.sort((a, b) => b.average - a.average);
  const targetIndex = annualAverages.findIndex((entry) => entry.studentId === targetStudentId);
  if (targetIndex < 0) return { annualAverage: null, annualRank: null };

  return {
    annualAverage: annualAverages[targetIndex].average,
    annualRank: targetIndex + 1,
  };
};

const buildTeacherNameMap = async (
  tx: any,
  teacherIds: number[],
): Promise<Map<number, string>> => {
  if (teacherIds.length === 0) return new Map();

  const rows = await tx
    .select({
      teacherId: teachers.id,
      name: users.name,
    })
    .from(teachers)
    .innerJoin(users, eq(teachers.userId, users.id))
    .where(inArray(teachers.id, Array.from(new Set(teacherIds))));

  const map = new Map<number, string>();
  for (const row of rows) {
    map.set(row.teacherId, row.name || `Teacher ${row.teacherId}`);
  }
  return map;
};

export const resolveSubjectTeacherName = <T>(
  teacherIds: number[],
  teacherNameMap: Map<number, T>,
): T | null => {
  if (!teacherIds || teacherIds.length === 0) return null;

  const counts = new Map<number, number>();
  for (const teacherId of teacherIds) {
    if (teacherId == null) continue;
    counts.set(teacherId, (counts.get(teacherId) ?? 0) + 1);
  }

  const bestTeacher = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  if (!bestTeacher) return null;

  return teacherNameMap.get(bestTeacher[0]) ?? null;
};

export const buildSubjectTeacherNameMap = async (
  classId: number,
  termId: number,
): Promise<Map<string, { name: string; lastName: string | null; firstNames: string | null }>> => {
  const rows = await db
    .select({
      subject: evaluations.subject,
      teacherId: evaluations.teacherId,
    })
    .from(evaluations)
    .where(and(
      eq(evaluations.classId, classId),
      eq(evaluations.termId, termId),
      eq(evaluations.countInBulletin, true),
    ));

  if (rows.length === 0) {
    return new Map();
  }

  const teacherIds = Array.from(new Set(rows.map((row) => row.teacherId).filter((id): id is number => Number.isInteger(id) && id > 0)));
  if (teacherIds.length === 0) {
    return new Map();
  }

  const teacherRows = await db
    .select({
      teacherId: teachers.id,
      name: users.name,
      lastName: users.lastName,
      firstNames: users.firstNames,
    })
    .from(teachers)
    .innerJoin(users, eq(teachers.userId, users.id))
    .where(inArray(teachers.id, teacherIds));

  const teacherNameMap = new Map<number, { name: string; lastName: string | null; firstNames: string | null }>();
  for (const row of teacherRows) {
    teacherNameMap.set(row.teacherId, {
      name: row.name || `Teacher ${row.teacherId}`,
      lastName: row.lastName,
      firstNames: row.firstNames,
    });
  }

  const bySubject = new Map<string, number[]>();
  for (const row of rows) {
    if (row.teacherId == null) continue;
    const current = bySubject.get(row.subject) ?? [];
    current.push(row.teacherId);
    bySubject.set(row.subject, current);
  }

  const result = new Map<string, { name: string; lastName: string | null; firstNames: string | null }>();
  for (const [subject, teacherIdsForSubject] of bySubject.entries()) {
    const teacherName = resolveSubjectTeacherName(teacherIdsForSubject, teacherNameMap);
    if (teacherName) result.set(subject, teacherName);
  }

  return result;
};

const computeSubjectLines = (
  evaluations: BulletinEvaluationLike[],
  snapshots: ReturnType<typeof calculateStudentTermAverage>['snapshots'],
  classStudents: BulletinStudentLike[],
  allGrades: BulletinGradeLike[],
  targetStudentId: number,
  classId: number,
  termId: number,
  termEvaluations: BulletinEvaluationLike[],
  teacherNameMap: Map<number, string> = new Map(),
  subjectTypeNames: Map<string, SubjectTypeMetadata> = new Map(),
  subjectIdsByName: Map<string, number> = new Map(),
  subjectMetadataByName: Map<string, { id: number; name: string }> = new Map(),
  subjectMetadataById: Map<number, { id: number; name: string }> = new Map(),
): BulletinLineSnapshotInput[] => {
  const bySubject = new Map<string, {
    coefficient: number;
    weighted: number;
    weightedCoefficient: number;
    byType: Record<'interrogation' | 'devoir' | 'composition', Array<{ coefficient: number; score: number }>>;
    teacherIds: number[];
  }>();

  // Aggregate evaluations by subject and type
  for (const evaluation of evaluations) {
    const current = bySubject.get(evaluation.subject) ?? {
      coefficient: 0,
      weighted: 0,
      weightedCoefficient: 0,
      byType: { interrogation: [], devoir: [], composition: [] },
      teacherIds: [],
    };
    if (evaluation.teacherId) current.teacherIds.push(evaluation.teacherId);
    bySubject.set(evaluation.subject, current);
  }

  // Calculate per-type averages for the target student
  for (const snapshot of snapshots) {
    if (!snapshot.countedInAverage || snapshot.normalizedScore == null) continue;
    const current = bySubject.get(snapshot.subject) ?? {
      coefficient: 0,
      weighted: 0,
      weightedCoefficient: 0,
      byType: { interrogation: [], devoir: [], composition: [] },
      teacherIds: [],
    };
    current.weighted += snapshot.normalizedScore * snapshot.coefficient;
    current.weightedCoefficient += snapshot.coefficient;

    const calculationType = getBulletinCalculationType(snapshot.type);
    if (calculationType) {
      current.byType[calculationType].push({ coefficient: snapshot.coefficient, score: snapshot.normalizedScore });
    }
    bySubject.set(snapshot.subject, current);
  }

  return Array.from(bySubject.entries()).map(([legacySubjectName, agg]) => {
    const subjectIdFromEvaluation = evaluations
      .filter((evaluation) => evaluation.subject === legacySubjectName && evaluation.subjectId != null)
      .map((evaluation) => evaluation.subjectId as number)
      .find((subjectId) => subjectId != null) ?? null;
    const subjectMetadataFromId = subjectIdFromEvaluation != null ? subjectMetadataById.get(subjectIdFromEvaluation) ?? null : null;
    const subjectMetadata = subjectMetadataFromId ?? subjectMetadataByName.get(legacySubjectName) ?? null;
    const subjectName = subjectMetadataFromId?.name ?? subjectMetadata?.name ?? legacySubjectName;
    const subjectId = subjectIdFromEvaluation ?? subjectMetadata?.id ?? subjectIdsByName.get(legacySubjectName) ?? null;

    const interrogationAvg = calculateTypeWeightedAverage(
      agg.byType.interrogation.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score })),
    );
    const devoirAvg = calculateTypeWeightedAverage(
      agg.byType.devoir.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score })),
    );
    const compositionAvg = calculateTypeWeightedAverage(
      agg.byType.composition.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score })),
    );
    const classAverage = calculateClassAverage(interrogationAvg, devoirAvg);
    const subjectAverage = calculateFinalSubjectAverage(classAverage, compositionAvg);
    const subjectCoefficient = resolveSubjectCoefficientFromPublishedComposition(
      termEvaluations,
      legacySubjectName,
      classId,
      termId,
    );
    const noteCoef = subjectAverage != null && subjectCoefficient != null
      ? subjectAverage * subjectCoefficient
      : null;

    const teacherName = resolveSubjectTeacherName(agg.teacherIds, teacherNameMap);

    // Calculate subject rank
    const rank = computeSubjectRank(legacySubjectName, targetStudentId, classStudents, termEvaluations, allGrades);

    return {
      subjectId: subjectId,
      subjectName,
      coefficient: subjectCoefficient,
      average: subjectAverage,
      interrogation: interrogationAvg,
      devoir: devoirAvg,
      composition: compositionAvg,
      classAverage,
      noteCoef,
      teacherName,
      teacherComment: getGradeAppreciation(subjectAverage),
      rank,
      signature: null,
      subjectTypeId: subjectTypeNames.get(subjectName)?.subjectTypeId ?? null,
      subjectTypeName: subjectTypeNames.get(subjectName)?.subjectTypeName ?? null,
      sortOrder: subjectTypeNames.get(subjectName)?.sortOrder ?? null,
    };
  });
};

const parseNumericScore = (score: string | number | null | undefined): number | null => {
  if (score == null) return null;
  const normalized = String(score).trim().replace(',', '.');
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * Calculates the rank of a student within their subject and class for the term.
 * Uses the same average calculation as the bulletin line.
 *
 * Rule: Students with identical averages share the same rank,
 * and the next rank accounts for all students above (e.g., 1, 1, 3).
 *
 * @param subjectName - The subject for which to calculate rank
 * @param targetStudentId - The student whose rank we want
 * @param classStudents - All students in the class
 * @param termEvaluations - Evaluations for the term
 * @param allGrades - All grades for the class
 * @returns The rank (1-based) or null if no valid average
 */
const computeSubjectRank = (
  subjectName: string,
  targetStudentId: number,
  classStudents: BulletinStudentLike[],
  termEvaluations: BulletinEvaluationLike[],
  allGrades: BulletinGradeLike[],
): number | null => {
  // Filter evaluations for this subject only
  const subjectEvaluations = termEvaluations.filter((e) => e.subject === subjectName);
  if (subjectEvaluations.length === 0) return null;

  // Calculate average for each student in the subject
  const studentAverages: Array<{ studentId: number; average: number | null }> = [];

  for (const classStudent of classStudents) {
    // Collect grades for this student in this subject
    const studentSubjectGrades = allGrades.filter(
      (grade) => grade.studentId === classStudent.id &&
                 subjectEvaluations.some((e) => e.id === grade.evaluationId)
    );

    const entriesByType: Record<'interrogation' | 'devoir' | 'composition', Array<{ coefficient: number; score: number }>> = {
      interrogation: [],
      devoir: [],
      composition: [],
    };

    for (const evaluation of subjectEvaluations) {
      const grade = studentSubjectGrades.find((g) => g.evaluationId === evaluation.id);
      if (!grade) continue;

      const rawScore = parseNumericScore(grade.score);
      if (rawScore == null) continue;

      // Normalize to /20 scale
      const normalized = (rawScore / (evaluation.maxScore || 20)) * 20;
      const coefficient = Number(evaluation.coefficient || 0);
      const type = getBulletinCalculationType(evaluation.type);
      if (!Number.isFinite(coefficient) || coefficient <= 0) continue;
      if (type) {
        entriesByType[type].push({ coefficient, score: normalized });
      }
    }

    const classAverage = calculateClassAverage(
      calculateTypeWeightedAverage(entriesByType.interrogation.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score }))),
      calculateTypeWeightedAverage(entriesByType.devoir.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score }))),
    );
    const average = calculateFinalSubjectAverage(
      classAverage,
      calculateTypeWeightedAverage(entriesByType.composition.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score }))),
    );
    studentAverages.push({ studentId: classStudent.id, average });
  }

  // Filter students with valid averages
  const validAverages = studentAverages.filter((entry) => entry.average != null);
  if (validAverages.length === 0) return null;

  // Sort by average descending
  validAverages.sort((a, b) => (b.average as number) - (a.average as number));

  // Find the target student and compute rank (accounting for ties)
  let currentRank = 1;
  for (let i = 0; i < validAverages.length; i++) {
    if (validAverages[i].studentId === targetStudentId) {
      return currentRank;
    }
    // Next rank increments by 1 for each new student
    currentRank = i + 2;
  }

  return null;
};

export const computeRank = (
  targetStudentId: number,
  officialAverages: Array<{ studentId: number; average: number | null }>,
): number | null => {
  const rankedAverages = officialAverages
    .filter((entry): entry is { studentId: number; average: number } => entry.average != null)
    .sort((a, b) => b.average - a.average);
  const targetIndex = rankedAverages.findIndex((entry) => entry.studentId === targetStudentId);
  if (targetIndex < 0) return null;

  const previousAverage = rankedAverages[targetIndex - 1]?.average;
  return targetIndex > 0 && previousAverage === rankedAverages[targetIndex].average
    ? rankedAverages.findIndex((entry) => entry.average === rankedAverages[targetIndex].average) + 1
    : targetIndex + 1;
};

export interface OfficialStudentAverageInput {
  student: BulletinStudentLike;
  classStudents: BulletinStudentLike[];
  termId: number;
  termEvaluations: BulletinEvaluationLike[];
  allGrades: BulletinGradeLike[];
  teacherNameMap?: Map<number, string>;
  subjectTypeNames?: Map<string, SubjectTypeMetadata>;
  subjectIdsByName?: Map<string, number>;
  subjectMetadataByName?: Map<string, { id: number; name: string }>;
  subjectMetadataById?: Map<number, { id: number; name: string }>;
}

export const calculateOfficialStudentAverage = ({
  student,
  classStudents,
  termId,
  termEvaluations,
  allGrades,
  teacherNameMap = new Map(),
  subjectTypeNames = new Map(),
  subjectIdsByName = new Map(),
  subjectMetadataByName = new Map(),
  subjectMetadataById = new Map(),
}: OfficialStudentAverageInput) => {
  const calculation = calculateStudentTermAverage({
    term: { id: termId },
    student,
    evaluations: termEvaluations,
    grades: allGrades.filter((grade) => grade.studentId === student.id),
  });
  const lines = computeSubjectLines(
    calculation.selectedEvaluations,
    calculation.snapshots,
    classStudents,
    allGrades,
    student.id,
    student.classId,
    termId,
    termEvaluations,
    teacherNameMap,
    subjectTypeNames,
    subjectIdsByName,
    subjectMetadataByName,
    subjectMetadataById,
  );

  return {
    calculation,
    lines,
    subjectAverage: calculateWeightedSubjectAverage(lines),
  };
};

export interface OfficialClassResult {
  studentId: number;
  firstName: string;
  lastName: string;
  average: number | null;
  rank: number | null;
}

export const calculateOfficialClassResults = (
  classStudents: BulletinStudentLike[],
  termId: number,
  termEvaluations: BulletinEvaluationLike[],
  allGrades: BulletinGradeLike[],
): OfficialClassResult[] => {
  const collator = new Intl.Collator('fr', { sensitivity: 'base' });
  const results: OfficialClassResult[] = classStudents.map((student) => {
    const { subjectAverage } = calculateOfficialStudentAverage({
      student,
      classStudents,
      termId,
      termEvaluations,
      allGrades,
    });
    const average = subjectAverage.average;
    return {
      studentId: student.id,
      firstName: student.firstName ?? '',
      lastName: student.lastName ?? '',
      average: average != null && Number.isFinite(average) ? average : null,
      rank: null,
    };
  });

  const officialAverages = results.map(({ studentId, average }) => ({ studentId, average }));
  for (const result of results) {
    result.rank = computeRank(result.studentId, officialAverages);
  }

  return results.sort((a, b) => {
    if (a.average == null) return b.average == null
      ? collator.compare(a.lastName, b.lastName)
        || collator.compare(a.firstName, b.firstName)
        || a.studentId - b.studentId
      : 1;
    if (b.average == null) return -1;
    return b.average - a.average
      || collator.compare(a.lastName, b.lastName)
      || collator.compare(a.firstName, b.firstName)
      || a.studentId - b.studentId;
  });
};

export const createDbBulletinSnapshotPersistence = (): BulletinSnapshotPersistence => ({
  transaction: async <T>(run: (ctx: BulletinSnapshotContext) => Promise<T>) => {
    return db.transaction(async (tx) => {
      const ctx: BulletinSnapshotContext = {
        async appendAuditEvent(event) {
          await writeAuditEvent(tx, event);
        },
        async getStudentById(studentId) {
          const [row] = await tx.select({
            id: students.id,
            classId: students.classId,
            schoolId: students.schoolId,
            firstName: students.firstName,
            lastName: students.lastName,
          }).from(students).where(eq(students.id, studentId));
          if (row?.schoolId != null) await assertSchoolActiveInTransaction(tx, row.schoolId);
          return row ?? null;
        },
        async getClassById(classId) {
          const [row] = await tx.select({
            id: classes.id,
            academicYearId: classes.academicYearId,
          }).from(classes).where(eq(classes.id, classId));
          return row ?? null;
        },
        async getTermById(termId) {
          const [row] = await tx.select({
            id: schoolTerms.id,
            academicYearId: schoolTerms.academicYearId,
            periodType: schoolTerms.periodType,
            startDate: schoolTerms.startDate,
            endDate: schoolTerms.endDate,
          }).from(schoolTerms).where(eq(schoolTerms.id, termId));
          return row ?? null;
        },
        async getUnjustifiedAbsencesCount(studentId, classId, schoolId, startDate, endDate) {
          return countUnjustifiedAbsences(tx, studentId, classId, schoolId, startDate, endDate);
        },
        async getUnjustifiedLateArrivalMinutes(studentId, classId, schoolId, startDate, endDate) {
          return countUnjustifiedLateArrivalMinutes(tx, studentId, classId, schoolId, startDate, endDate);
        },
        async getClassStudents(classId, schoolId) {
          await assertSchoolActiveInTransaction(tx, schoolId);
          return tx.select({
            id: students.id,
            classId: students.classId,
            schoolId: students.schoolId,
            firstName: students.firstName,
            lastName: students.lastName,
          }).from(students).where(and(
            eq(students.classId, classId),
            eq(students.schoolId, schoolId),
            eq(students.isActive, true),
          ));
        },
        async getClassTermEvaluations(classId, termId, schoolId) {
          return tx.select({
            id: evaluations.id,
            classId: evaluations.classId,
            teacherId: evaluations.teacherId,
            termId: evaluations.termId,
            subjectId: evaluations.subjectId,
            subject: evaluations.subject,
            title: evaluations.title,
            type: evaluations.type,
            coefficient: evaluations.coefficient,
            maxScore: evaluations.maxScore,
            countInBulletin: evaluations.countInBulletin,
          }).from(evaluations).where(and(
            eq(evaluations.classId, classId),
            eq(evaluations.schoolId, schoolId),
            or(
              eq(evaluations.termId, termId),
              and(
                sql`${evaluations.termId} IS NULL`,
                sql`EXISTS (
                  SELECT 1
                  FROM school_terms st
                  WHERE st.id = ${termId}
                    AND st.start_date IS NOT NULL
                    AND st.end_date IS NOT NULL
                    AND ${evaluations.date} >= st.start_date
                    AND ${evaluations.date} <= st.end_date
                )`,
              ),
            ),
          ));
        },
        async getGradesForStudents(studentIds, evaluationIds) {
          if (studentIds.length === 0 || evaluationIds.length === 0) return [];
          return tx.select({
            id: grades.id,
            evaluationId: grades.evaluationId,
            studentId: grades.studentId,
            score: grades.score,
          }).from(grades).where(and(inArray(grades.studentId, studentIds), inArray(grades.evaluationId, evaluationIds)));
        },
        async getTeacherNames(teacherIds) {
          if (teacherIds.length === 0) return new Map();
          const rows = await tx
            .select({
              teacherId: teachers.id,
              name: users.name,
            })
            .from(teachers)
            .innerJoin(users, eq(teachers.userId, users.id))
            .where(inArray(teachers.id, Array.from(new Set(teacherIds))));
          const map = new Map<number, string>();
          for (const row of rows) {
            map.set(row.teacherId, row.name || `Teacher ${row.teacherId}`);
          }
          return map;
        },
        async getSubjectTypes(schoolId) {
          return loadSubjectTypeNames(tx, schoolId);
        },
        async getSubjectIdsByName(schoolId, subjectNames) {
          return resolveCurrentSubjectIdsByName(tx, schoolId, subjectNames);
        },
        async getSubjectMetadataByName(schoolId, subjectNames) {
          return resolveCurrentSubjectMetadataByName(tx, schoolId, subjectNames);
        },
        async getSubjectMetadataByIds(subjectIds) {
          if (subjectIds.length === 0) return new Map();
          const rows = await tx.select({ id: subjects.id, name: subjects.name }).from(subjects).where(inArray(subjects.id, Array.from(new Set(subjectIds))));
          const result = new Map<number, { id: number; name: string }>();
          for (const row of rows) {
            result.set(row.id, { id: row.id, name: row.name });
          }
          return result;
        },
        async insertBulletin(payload) {
          const [inserted] = await tx.insert(bulletins).values({
            studentId: payload.studentId,
            classId: payload.classId,
            schoolYearId: payload.schoolYearId,
            termId: payload.termId,
            generationId: payload.generationId ?? null,
            schoolScopeVersion: payload.schoolScopeVersion ?? 0,
            termStartDateSnapshot: payload.termStartDateSnapshot,
            termEndDateSnapshot: payload.termEndDateSnapshot,
            unjustifiedAbsencesCount: payload.unjustifiedAbsencesCount,
            unjustifiedLateArrivalMinutes: payload.unjustifiedLateArrivalMinutes,
            average: toStoredNumber(payload.average),
            classHighestAverage: toStoredNumber(payload.classHighestAverage),
            classLowestAverage: toStoredNumber(payload.classLowestAverage),
            classAverage: toStoredNumber(payload.classAverage),
            totalPoints: toStoredStrictNumber(payload.totalPoints),
            totalCoefficients: toStoredStrictNumber(payload.totalCoefficients),
            rank: payload.rank,
            mention: payload.mention,
            appreciation: payload.appreciation,
            generatedAt: payload.generatedAt,
          }).returning({ id: bulletins.id });
          return inserted;
        },
        async insertBulletinLines(bulletinId, lines) {
          if (lines.length === 0) return;
          await tx.insert(bulletinLines).values(lines.map((line) => ({
            bulletinId,
            subjectId: line.subjectId,
            subjectName: line.subjectName,
            coefficient: line.coefficient,
            average: toStoredNumber(line.average),
            teacherComment: line.teacherComment ?? null,
            rank: line.rank ?? null,
          })));
        },
      };

      return run(ctx);
    });
  },
});

interface RegisterBulletinGenerateRouteOptions {
  resolveActor: (req: any) => Promise<{
    id?: number | null;
    role: string;
    schoolId?: number | null;
    email?: string | null;
    name?: string | null;
  } | null>;
  verifyMiddleware?: express.RequestHandler;
  accessMiddleware?: express.RequestHandler;
  generateHandler?: (
    studentId: number,
    termId: number,
    persistence?: BulletinSnapshotPersistence,
    generationId?: number | null,
    auditActor?: AuditEventActor,
  ) => Promise<BulletinSnapshotResult>;
  resolveAvailableTerm?: typeof resolveSchoolTermForClass;
  readOfficialHistory?: (input: {
    request: any;
    targetSchoolId: number;
    studentId: number;
    academicYearId: number;
    termId: number;
  }) => Promise<unknown | null>;
  issueOfficialAutomatically?: (
    input: {
      request: any;
      targetSchoolId: number;
      studentId: number;
      academicYearId: number;
      termId: number;
      sourceBulletinId?: number;
      idempotencyKey: string;
    },
    onDiagnosticStage?: (stage: string, substage?: string) => void,
  ) => Promise<{
    decision: string;
    preparationId: string | null;
    officialBulletinId: number;
    issuance: {
      id: number;
      state: string;
      copyKind: 'first' | 'duplicate';
      copyNumber: number;
      versionId: number;
    };
    resumed: boolean;
  }>;
  getOfficialBulletinErrorDiagnostics?: (
    error: unknown,
  ) => OfficialBulletinSafeErrorDiagnostics;
}

class StudentAuthorizationError extends Error {
  constructor(message?: string) {
    super(message ?? 'Student authorization failed');
    this.name = 'StudentAuthorizationError';
  }
}

const requireBulletinSuperAdmin: express.RequestHandler = (req: any, res, next) => {
  if (req.user?.role !== 'super_admin' && req.user?.role !== 'school_admin' && req.user?.role !== 'school_accountant') {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return next();
};

const createBulletinGeneration = async (payload: {
  classId: number;
  schoolYearId: number;
  termId: number;
  generationType: 'class' | 'individual';
  expectedCount: number;
}) => {
  const [generation] = await db.insert(bulletinGenerations).values({
    classId: payload.classId,
    schoolYearId: payload.schoolYearId,
    termId: payload.termId,
    generationType: payload.generationType,
    expectedCount: payload.expectedCount,
    completedCount: 0,
    status: 'running',
  }).returning();
  return generation;
};

const updateBulletinGeneration = async (generationId: number, values: {
  completedCount: number;
  status: 'completed' | 'incomplete' | 'failed';
}, audit?: { actor: AuditEventActor; schoolId: number | null }) => {
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(bulletinGenerations)
      .where(eq(bulletinGenerations.id, generationId))
      .for('update');
    if (!before) throw new Error('Bulletin generation record was not found.');
    const [after] = await tx.update(bulletinGenerations).set({
      completedCount: values.completedCount,
      status: values.status,
      completedAt: values.status === 'completed' ? new Date() : null,
    }).where(eq(bulletinGenerations.id, generationId)).returning();
    if (!after || !audit) return;
    await writeAuditEvent(tx, {
      actor: audit.actor,
      targetSchool: { id: audit.schoolId },
      module: 'report_cards',
      action: 'generation_result',
      resourceType: 'bulletin_generation',
      resourceId: after.id,
      beforeValues: createAuditSnapshot(before, ['generationType', 'classId', 'termId', 'expectedCount', 'completedCount', 'status']),
      afterValues: createAuditSnapshot(after, ['generationType', 'classId', 'termId', 'expectedCount', 'completedCount', 'status']),
      result: values.status === 'completed' ? 'success' : values.status === 'incomplete' ? 'partial' : 'failure',
      source: 'web',
      description: values.status === 'completed'
        ? 'Bulletin generation completed.'
        : values.status === 'incomplete'
          ? 'Bulletin generation partially completed.'
          : 'Bulletin generation failed.',
    });
  });
};

export const registerBulletinGenerateRoute = (
  app: express.Express,
  options: RegisterBulletinGenerateRouteOptions,
) => {
  const {
    resolveActor,
    verifyMiddleware = verifyToken as any,
    accessMiddleware = requireBulletinSuperAdmin as any,
    generateHandler = async (studentId, termId, persistence, generationId, auditActor) => generateBulletinSnapshot(studentId, termId, generationId, persistence, auditActor),
    resolveAvailableTerm = resolveSchoolTermForClass,
  } = options;
  const automaticIssuanceEnabled = () => (
    process.env.OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED === 'true'
  );
  const validAutomaticIdempotencyKey = (value: unknown): value is string => (
    typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
  type AutomaticGenerationStep = 'request' | 'read_history' | 'load_source_bulletin' | 'official_issuance' | 'item_generation';
  const asRecord = (value: unknown): Record<string, unknown> | null => (
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null
  );
  const asPositiveInteger = (value: unknown): number | null => {
    const parsed = typeof value === 'number' ? value : Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  };
  const automaticGenerationError = (
    code: string,
    message: string,
    status = 409,
  ): Error & { code: string; status: number } => Object.assign(new Error(message), { code, status });
  const automaticErrorStatus = (error: unknown): number => {
    const record = asRecord(error);
    const status = Number(record?.status);
    if (Number.isInteger(status) && status >= 400 && status <= 599) return status;
    const code = typeof record?.code === 'string' ? record.code : '';
    if (/^[0-9A-Z]{5}$/.test(code) || code.endsWith('_UNAVAILABLE')
      || code.endsWith('_DISABLED') || code === 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED') return 503;
    if (code === 'OFFICIAL_BULLETIN_ACTION_FORBIDDEN'
      || code === 'OFFICIAL_BULLETIN_SCOPE_MISMATCH') return 403;
    if (code === 'OFFICIAL_BULLETIN_NOT_FOUND') return 404;
    if (code.startsWith('OFFICIAL_BULLETIN_')) return 409;
    return 500;
  };
  const automaticErrorBody = (error: unknown) => {
    const record = asRecord(error);
    const code = typeof record?.code === 'string'
      && /^OFFICIAL_BULLETIN_[A-Z0-9_]{1,64}$/.test(record.code)
      ? record.code
      : /^[0-9A-Z]{5}$/.test(String(record?.code ?? ''))
        ? 'OFFICIAL_BULLETIN_GENERATION_DATABASE_ERROR'
        : 'OFFICIAL_BULLETIN_GENERATION_FAILED';
    const postgresCode = /^[0-9A-Z]{5}$/.test(String(record?.code ?? ''))
      ? String(record?.code)
      : null;
    const status = automaticErrorStatus(error);
    const message = postgresCode
      ? `La génération du bulletin officiel a rencontré une erreur technique (PostgreSQL ${postgresCode}). Réessayez; si le problème persiste, contactez l'administrateur.`
      : error instanceof Error && code !== 'OFFICIAL_BULLETIN_GENERATION_FAILED'
        ? error.message
        : 'La génération du bulletin officiel a échoué. Réessayez.';
    return { error: message, code, status };
  };
  const logAutomaticGenerationError = (
    step: AutomaticGenerationStep,
    error: unknown,
    stage: string | null,
    substage: string | null,
  ) => {
    const record = asRecord(error);
    const diagnostics = options.getOfficialBulletinErrorDiagnostics?.(error);
    const rawPostgresCode = typeof record?.postgresCode === 'string'
      && /^[0-9A-Z]{5}$/.test(record.postgresCode)
      ? record.postgresCode
      : null;
    const rawCode = typeof record?.code === 'string'
      && /^[0-9A-Z]{5}$/.test(record.code)
      ? record.code
      : null;
    const rawBusinessCode = typeof record?.code === 'string'
      && /^OFFICIAL_BULLETIN_[A-Z0-9_]{1,48}$/.test(record.code)
      ? record.code
      : null;
    const safeStage = stage && /^[a-z][a-z0-9_]{0,63}$/.test(stage) ? stage : null;
    const safeSubstage = substage && /^[a-z][a-z0-9_]{0,63}$/.test(substage)
      ? substage
      : null;
    const diagnosticId = diagnostics?.diagnosticId
      ?? (safeSubstage ? `${safeSubstage}_failed` : safeStage ? `${safeStage}_failed` : `${step}_failed`);
    const safeExceptionType = error instanceof Error
      && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name)
      ? error.name
      : typeof error;
    console.error(JSON.stringify({
      event: 'official_bulletin_generation_error',
      step,
      ...(safeStage ? { stage: safeStage } : {}),
      ...(safeSubstage ? { substage: safeSubstage } : {}),
      postgresCode: diagnostics?.sqlState ?? rawPostgresCode ?? rawCode,
      businessCode: diagnostics?.errorCode?.startsWith('OFFICIAL_BULLETIN_')
        ? diagnostics.errorCode
        : rawBusinessCode
          ? rawBusinessCode
        : null,
      exceptionType: diagnostics?.exceptionCategory ?? safeExceptionType,
      diagnosticId,
      ...(diagnostics?.systemError ?? {}),
      ...(diagnostics?.storageError ?? {}),
      ...(diagnostics?.cause ? { cause: diagnostics.cause } : {}),
      ...(diagnostics?.sqlContext.length ? { sqlContext: diagnostics.sqlContext } : {}),
    }));
  };
  const runAutomaticGeneration = async (input: {
    request: any;
    scope: { schoolId: number; classId: number; academicYearId: number; termId: number };
    generationType: 'individual' | 'class';
    studentIds: number[];
    requestKey: string;
    auditActor: AuditEventActor;
    onDiagnosticStep: (step: AutomaticGenerationStep) => void;
  }) => {
    let diagnosticStep: AutomaticGenerationStep = 'request';
    let diagnosticStage: string | null = null;
    let diagnosticSubstage: string | null = null;
    const setDiagnosticStep = (step: AutomaticGenerationStep) => {
      diagnosticStep = step;
      input.onDiagnosticStep(step);
    };
    if (!options.issueOfficialAutomatically || !options.readOfficialHistory) {
      throw automaticGenerationError(
        'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED',
        "Le registre officiel PostgreSQL n'est pas configuré.",
        503,
      );
    }
    const studentIds = Array.from(new Set(input.studentIds));
    if (studentIds.length === 0) {
      throw automaticGenerationError(
        'OFFICIAL_BULLETIN_GENERATION_UNAVAILABLE',
        'Aucun élève autorisé ne peut être généré.',
        400,
      );
    }
    const batch = await createBulletinGeneration({
      classId: input.scope.classId,
      schoolYearId: input.scope.academicYearId,
      termId: input.scope.termId,
      generationType: input.generationType,
      expectedCount: studentIds.length,
    });
    const generated: Array<{
      id: number;
      studentId: number;
      officialIssuance: {
        decision: string;
        schoolId: number;
        officialBulletinId: number;
        versionId: number;
        issuanceId: number;
        copyKind: 'first' | 'duplicate';
        copyNumber: number;
        status: string;
        resumed: boolean;
        idempotencyKey: string;
      };
    }> = [];
    const failed: Array<{ studentId: number; code: string | null; message: string }> = [];

    for (const studentId of studentIds) {
      const idempotencyKey = createHash('sha256')
        .update([
          input.requestKey,
          input.scope.schoolId,
          input.scope.classId,
          input.scope.academicYearId,
          input.scope.termId,
          studentId,
        ].join(':'))
        .digest('hex');
      try {
        setDiagnosticStep('read_history');
        const history = asRecord(await options.readOfficialHistory({
          request: input.request,
          targetSchoolId: input.scope.schoolId,
          studentId,
          academicYearId: input.scope.academicYearId,
          termId: input.scope.termId,
        }));
        if (!history || !Array.isArray(history.issuances)) {
          throw automaticGenerationError(
            'OFFICIAL_BULLETIN_HISTORY_UNAVAILABLE',
            'The server could not verify this student official history.',
            503,
          );
        }
        const completedIssuance = history.issuances
          .map(asRecord)
          .find((issuance) => (
            (issuance?.idempotency_key ?? issuance?.idempotencyKey) === idempotencyKey
              && issuance.state === 'completed'
          ));
        const completedVersionId = asPositiveInteger(
          completedIssuance?.version_id ?? completedIssuance?.versionId,
        );
        const completedVersion = completedVersionId !== null && Array.isArray(history.versions)
          ? history.versions.map(asRecord).find((version) => (
            asPositiveInteger(version?.id) === completedVersionId
          ))
          : undefined;
        const replaySourceBulletinId = asPositiveInteger(
          completedVersion?.sourceBulletinId ?? completedVersion?.source_bulletin_id,
        );
        let sourceBulletinId: number | undefined;
        if (!completedIssuance) {
          setDiagnosticStep('load_source_bulletin');
          const source = await generateHandler(
            studentId,
            input.scope.termId,
            undefined,
            batch.id,
            input.auditActor,
          );
          sourceBulletinId = source.bulletinId;
        } else if (replaySourceBulletinId === null) {
          throw automaticGenerationError(
            'OFFICIAL_BULLETIN_HISTORY_UNAVAILABLE',
            'The registry cannot confirm the source bulletin for this completed issuance.',
            503,
          );
        }

        setDiagnosticStep('official_issuance');
        const issued = await options.issueOfficialAutomatically({
          request: input.request,
          targetSchoolId: input.scope.schoolId,
          studentId,
          academicYearId: input.scope.academicYearId,
          termId: input.scope.termId,
          sourceBulletinId: sourceBulletinId ?? replaySourceBulletinId ?? undefined,
          idempotencyKey,
        }, (stage, substage) => {
          diagnosticStage = stage;
          diagnosticSubstage = substage ?? null;
        });
        if (issued.issuance.state !== 'completed') {
          throw automaticGenerationError(
            'OFFICIAL_BULLETIN_ISSUANCE_NOT_PENDING',
            'The official issuance for this student is not finalized.',
          );
        }
        const resolvedSourceId = sourceBulletinId ?? replaySourceBulletinId;
        if (resolvedSourceId === null || resolvedSourceId === undefined) {
          throw automaticGenerationError(
            'OFFICIAL_BULLETIN_HISTORY_UNAVAILABLE',
            'The registry cannot confirm the source bulletin for this issuance.',
            503,
          );
        }
        generated.push({
          id: resolvedSourceId,
          studentId,
          officialIssuance: {
            decision: issued.decision,
            schoolId: input.scope.schoolId,
            officialBulletinId: issued.officialBulletinId,
            versionId: issued.issuance.versionId,
            issuanceId: issued.issuance.id,
            copyKind: issued.issuance.copyKind,
            copyNumber: issued.issuance.copyNumber,
            status: issued.issuance.state,
            resumed: issued.resumed,
            idempotencyKey,
          },
        });
      } catch (error) {
        const failure = automaticErrorBody(error);
        logAutomaticGenerationError(
          diagnosticStep,
          error,
          diagnosticStage,
          diagnosticSubstage,
        );
        failed.push({ studentId, code: failure.code, message: failure.error });
      }
    }

    const completedCount = generated.length;
    const status = completedCount === studentIds.length
      ? 'completed'
      : completedCount === 0 ? 'failed' : 'incomplete';
    await updateBulletinGeneration(batch.id, { completedCount, status }, {
      actor: input.auditActor,
      schoolId: input.scope.schoolId,
    });
    setDiagnosticStep('request');
    return {
      generationId: batch.id,
      status,
      expectedCount: studentIds.length,
      completedCount,
      bulletins: generated,
      failedBulletins: failed,
    };
  };
  app.get('/api/bulletins/generation-mode', verifyMiddleware, accessMiddleware, async (req: any, res) => {
    const actor = await resolveActor(req);
    if (!actor) return res.status(404).json({ error: 'User not found' });
    if (!['super_admin', 'school_admin', 'school_accountant'].includes(actor.role || '')) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({ automaticIssuanceEnabled: automaticIssuanceEnabled() });
  });
  app.post('/api/bulletins/generate', verifyMiddleware, accessMiddleware, async (req: any, res) => {
    let generationId: number | null = null;
    let auditActor: AuditEventActor | undefined;
    let auditSchoolId: number | null = null;
    let auditAcademicYearId: number | null = null;
    let autoIssuance = false;
    let automaticGenerationStep: AutomaticGenerationStep = 'request';
    try {
      const actor = await resolveActor(req);
      if (!actor) return res.status(404).json({ error: 'User not found' });
      if (!['super_admin', 'school_admin', 'school_accountant'].includes(actor.role || '')) return res.status(403).json({ error: 'Forbidden' });
      const currentAuditActor: AuditEventActor = {
        userId: actor.id ?? null,
        role: actor.role,
        email: actor.email ?? null,
        name: actor.name ?? null,
        activeSchool: actor.schoolId == null ? null : { id: actor.schoolId },
      };
      auditActor = currentAuditActor;

      const studentId = Number(req.body?.studentId);
      const termId = Number(req.body?.termId);
      if (!Number.isInteger(studentId) || studentId <= 0 || !Number.isInteger(termId) || termId <= 0) {
        return res.status(400).json({ error: 'studentId and termId are required' });
      }
      autoIssuance = automaticIssuanceEnabled();
      if (autoIssuance && actor.role === 'school_accountant') {
        return res.status(403).json({
          error: 'Automatic official bulletin issuance is not authorized for this role.',
          code: 'OFFICIAL_BULLETIN_ACTION_FORBIDDEN',
        });
      }
      const idempotencyKey = req.body?.idempotencyKey;
      if (autoIssuance && !validAutomaticIdempotencyKey(idempotencyKey)) {
        return res.status(400).json({
          error: 'A valid idempotency key is required for automatic official issuance.',
          code: 'INVALID_OFFICIAL_BULLETIN_REQUEST',
        });
      }
      if (autoIssuance && !options.issueOfficialAutomatically) {
        return res.status(503).json({
          error: 'Automatic official bulletin issuance is not configured.',
          code: 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED',
        });
      }

      const [studentRecord] = await db.select({ classId: students.classId, schoolId: students.schoolId }).from(students).where(eq(students.id, studentId));
      if (actor.role !== 'super_admin' && (actor.schoolId == null || studentRecord?.schoolId !== actor.schoolId)) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      if (studentRecord) {
        if (studentRecord.classId == null) return res.status(400).json({ error: 'Student does not have a current class', code: 'STUDENT_WITHOUT_CURRENT_CLASS' });
        const [classRecord] = await db.select({ id: classes.id, academicYearId: classes.academicYearId, schoolId: classes.schoolId }).from(classes).where(eq(classes.id, studentRecord.classId));
        const [termRecord] = await db.select({
          id: schoolTerms.id,
          academicYearId: schoolTerms.academicYearId,
          startDate: schoolTerms.startDate,
          endDate: schoolTerms.endDate,
        }).from(schoolTerms).where(eq(schoolTerms.id, termId));
        if (classRecord && termRecord) {
          auditAcademicYearId = classRecord.academicYearId;
          try {
            validateBulletinTermPeriod(termRecord.startDate, termRecord.endDate);
          } catch (error) {
            if (error instanceof InvalidBulletinTermPeriodError) {
              return res.status(400).json({ error: error.message, code: 'INVALID_BULLETIN_TERM_PERIOD' });
            }
            throw error;
          }
          if (classRecord.academicYearId !== termRecord.academicYearId) {
            return res.status(400).json({ error: 'Term does not belong to student class academic year' });
          }
          const schoolId = studentRecord.schoolId ?? classRecord.schoolId ?? actor.schoolId ?? null;
          if (schoolId == null) return res.status(400).json({ error: 'School context is required to generate this bulletin' });
          auditSchoolId = schoolId;
          if (!(await isApprovedClassForSchool(classRecord.id, schoolId))) {
            return res.status(403).json({ error: 'Class is not approved for the student school' });
          }
          const termAvailability = await resolveAvailableTerm({
            classId: classRecord.id,
            academicYearId: classRecord.academicYearId,
            schoolId,
            date: '',
            requestedTermId: termId,
          });
          if ('error' in termAvailability) return res.status(400).json({ error: termAvailability.error });

          const termEvaluations = await db.select({
            id: evaluations.id,
            classId: evaluations.classId,
            termId: evaluations.termId,
            subject: evaluations.subject,
            title: evaluations.title,
            type: evaluations.type,
            coefficient: evaluations.coefficient,
            maxScore: evaluations.maxScore,
            countInBulletin: evaluations.countInBulletin,
          }).from(evaluations).where(and(
            eq(evaluations.classId, classRecord.id),
            eq(evaluations.schoolId, schoolId),
            or(
              eq(evaluations.termId, termId),
              and(
                sql`${evaluations.termId} IS NULL`,
                sql`EXISTS (
                  SELECT 1
                  FROM school_terms st
                  WHERE st.id = ${termId}
                    AND st.start_date IS NOT NULL
                    AND st.end_date IS NOT NULL
                    AND ${evaluations.date} >= st.start_date
                    AND ${evaluations.date} <= st.end_date
                )`,
              ),
            ),
          ));
          const missingSubjects = findSubjectsMissingValidComposition(termEvaluations, classRecord.id, termId);
          if (missingSubjects.length > 0) {
            return res.status(400).json({
              error: formatMissingCompositionMessage(missingSubjects),
              code: 'MISSING_VALID_COMPOSITION',
              subjects: missingSubjects,
            });
          }

          if (autoIssuance) {
            const result = await runAutomaticGeneration({
              request: req,
              scope: {
                schoolId,
                classId: classRecord.id,
                academicYearId: classRecord.academicYearId,
                termId,
              },
              generationType: 'individual',
              studentIds: [studentId],
              requestKey: idempotencyKey,
              auditActor: currentAuditActor,
              onDiagnosticStep: (step) => {
                automaticGenerationStep = step;
              },
            });
            automaticGenerationStep = 'request';
            generationId = result.generationId;
            const generated = result.bulletins[0];
            const failed = result.failedBulletins[0];
            if (!generated) {
              return res.status(409).json({
                error: failed?.message ?? 'Official bulletin generation did not complete.',
                code: failed?.code ?? 'OFFICIAL_BULLETIN_GENERATION_INCOMPLETE',
                generationId: result.generationId,
              });
            }
            return res.status(generated.officialIssuance.resumed ? 200 : 201).json({
              id: generated.id,
              studentId,
              termId,
              generationId: result.generationId,
              status: result.status,
              expectedCount: result.expectedCount,
              completedCount: result.completedCount,
              officialIssuance: generated.officialIssuance,
            });
          }

          const generation = await createBulletinGeneration({
            classId: classRecord.id,
            schoolYearId: classRecord.academicYearId,
            termId,
            generationType: 'individual',
            expectedCount: 1,
          });
          generationId = generation.id;
        }
      }

      if (autoIssuance) {
        return res.status(409).json({
          error: 'The official generation identity could not be confirmed from the student, class, and term records.',
          code: 'OFFICIAL_BULLETIN_GENERATION_IDENTITY_UNAVAILABLE',
        });
      }

      // Build a persistence that uses studentAccess.getAuthorizedStudents when an actor is present
      const persistence: BulletinSnapshotPersistence = {
        transaction: async <T>(run: (ctx: BulletinSnapshotContext) => Promise<T>) => {
          return db.transaction(async (tx) => {
            const ctx: BulletinSnapshotContext = {
              async appendAuditEvent(event) {
                await writeAuditEvent(tx, event);
              },
              async getStudentById(studentId) {
                const [row] = await tx.select({
                  id: students.id,
                  classId: students.classId,
                  schoolId: students.schoolId,
                  firstName: students.firstName,
                  lastName: students.lastName,
                }).from(students).where(eq(students.id, studentId));
                return row ?? null;
              },
              async getClassById(classId) {
                const [row] = await tx.select({ id: classes.id, academicYearId: classes.academicYearId }).from(classes).where(eq(classes.id, classId));
                return row ?? null;
              },
              async getTermById(termId) {
                const [row] = await tx.select({
                  id: schoolTerms.id,
                  academicYearId: schoolTerms.academicYearId,
                  periodType: schoolTerms.periodType,
                  startDate: schoolTerms.startDate,
                  endDate: schoolTerms.endDate,
                }).from(schoolTerms).where(eq(schoolTerms.id, termId));
                return row ?? null;
              },
              async getUnjustifiedAbsencesCount(studentId, classId, schoolId, startDate, endDate) {
                return countUnjustifiedAbsences(tx, studentId, classId, schoolId, startDate, endDate);
              },
              async getUnjustifiedLateArrivalMinutes(studentId, classId, schoolId, startDate, endDate) {
                return countUnjustifiedLateArrivalMinutes(tx, studentId, classId, schoolId, startDate, endDate);
              },
              async getClassStudents(classId, schoolId) {
                if (actor) {
                  try {
                    const rows = await studentAccess.getAuthorizedStudents(actor as any, { classIds: [classId] });
                    return (rows as any)
                      .filter((row: any) => row.schoolId === schoolId)
                      .map((r: any) => ({ id: r.id, classId: r.classId, schoolId: r.schoolId, firstName: r.firstName, lastName: r.lastName }));
                  } catch (e: any) {
                    console.error('Bulletin generation student authorization failed', {
                      classId,
                      actor,
                      error: e?.message || e,
                    });
                    throw new StudentAuthorizationError('Failed to authorize access to class students');
                  }
                }
                return tx.select({
                  id: students.id,
                  classId: students.classId,
                  schoolId: students.schoolId,
                  firstName: students.firstName,
                  lastName: students.lastName,
                }).from(students).where(and(
                  eq(students.classId, classId),
                  eq(students.schoolId, schoolId),
                  eq(students.isActive, true),
                ));
              },
              async getClassTermEvaluations(classId, termId, schoolId) {
                return tx.select({
                  id: evaluations.id,
                  classId: evaluations.classId,
                  teacherId: evaluations.teacherId,
                  termId: evaluations.termId,
                  subjectId: evaluations.subjectId,
                  subject: evaluations.subject,
                  title: evaluations.title,
                  type: evaluations.type,
                  coefficient: evaluations.coefficient,
                  maxScore: evaluations.maxScore,
                  countInBulletin: evaluations.countInBulletin,
                }).from(evaluations).where(and(
                  eq(evaluations.classId, classId),
                  eq(evaluations.schoolId, schoolId),
                  or(
                    eq(evaluations.termId, termId),
                    and(
                      sql`${evaluations.termId} IS NULL`,
                      sql`EXISTS (
                        SELECT 1
                        FROM school_terms st
                        WHERE st.id = ${termId}
                          AND st.start_date IS NOT NULL
                          AND st.end_date IS NOT NULL
                          AND ${evaluations.date} >= st.start_date
                          AND ${evaluations.date} <= st.end_date
                      )`,
                    ),
                  ),
                ));
              },
              async getGradesForStudents(studentIds, evaluationIds) {
                if (studentIds.length === 0 || evaluationIds.length === 0) return [];
                return tx.select({ id: grades.id, evaluationId: grades.evaluationId, studentId: grades.studentId, score: grades.score }).from(grades).where(and(inArray(grades.studentId, studentIds), inArray(grades.evaluationId, evaluationIds)));
              },
              async getTeacherNames(teacherIds) {
                if (teacherIds.length === 0) return new Map();
                const rows = await tx
                  .select({
                    teacherId: teachers.id,
                    name: users.name,
                  })
                  .from(teachers)
                  .innerJoin(users, eq(teachers.userId, users.id))
                  .where(inArray(teachers.id, Array.from(new Set(teacherIds))));
                const map = new Map<number, string>();
                for (const row of rows) {
                  map.set(row.teacherId, row.name || `Teacher ${row.teacherId}`);
                }
                return map;
              },
              async getSubjectTypes(schoolId) {
                return loadSubjectTypeNames(tx, schoolId);
              },
              async getSubjectIdsByName(schoolId, subjectNames) {
                return resolveCurrentSubjectIdsByName(tx, schoolId, subjectNames);
              },
              async getSubjectMetadataByName(schoolId, subjectNames) {
                return resolveCurrentSubjectMetadataByName(tx, schoolId, subjectNames);
              },
              async getSubjectMetadataByIds(subjectIds) {
                if (subjectIds.length === 0) return new Map();
                const rows = await tx.select({ id: subjects.id, name: subjects.name }).from(subjects).where(inArray(subjects.id, Array.from(new Set(subjectIds))));
                const result = new Map<number, { id: number; name: string }>();
                for (const row of rows) {
                  result.set(row.id, { id: row.id, name: row.name });
                }
                return result;
              },
              async insertBulletin(payload) {
                const [inserted] = await tx.insert(bulletins).values({
                  studentId: payload.studentId,
                  classId: payload.classId,
                  schoolYearId: payload.schoolYearId,
                  termId: payload.termId,
                  generationId: payload.generationId ?? null,
                  schoolScopeVersion: payload.schoolScopeVersion ?? 0,
                  termStartDateSnapshot: payload.termStartDateSnapshot,
                  termEndDateSnapshot: payload.termEndDateSnapshot,
                  unjustifiedAbsencesCount: payload.unjustifiedAbsencesCount,
                  unjustifiedLateArrivalMinutes: payload.unjustifiedLateArrivalMinutes,
                  average: toStoredNumber(payload.average),
                  classHighestAverage: toStoredNumber(payload.classHighestAverage),
                  classLowestAverage: toStoredNumber(payload.classLowestAverage),
                  classAverage: toStoredNumber(payload.classAverage),
                  totalPoints: toStoredStrictNumber(payload.totalPoints),
                  totalCoefficients: toStoredStrictNumber(payload.totalCoefficients),
                  rank: payload.rank,
                  mention: payload.mention,
                  appreciation: payload.appreciation,
                  generatedAt: payload.generatedAt,
                }).returning({ id: bulletins.id });
                return inserted;
              },
              async insertBulletinLines(bulletinId, lines) {
                if (lines.length === 0) return;
                await tx.insert(bulletinLines).values(lines.map((line) => ({ bulletinId, subjectId: line.subjectId, subjectName: line.subjectName, coefficient: line.coefficient, average: toStoredNumber(line.average), teacherComment: line.teacherComment ?? null, rank: line.rank ?? null })));
              },
            };

            return run(ctx);
          });
        },
      };

      const result = await generateHandler(studentId, termId, persistence, generationId, {
        ...currentAuditActor,
      });
      const createdId = (result as BulletinSnapshotResult & { id?: number }).id ?? result.bulletinId;
      if (generationId != null) {
        await updateBulletinGeneration(generationId, { completedCount: 1, status: 'completed' }, {
          actor: currentAuditActor,
          schoolId: auditSchoolId,
        });
      }
      return res.status(201).json({
        id: createdId,
        studentId: result.studentId,
        termId: result.termId,
        ...(generationId != null ? {
          generationId,
          status: 'completed',
          expectedCount: 1,
          completedCount: 1,
        } : {}),
        average: result.average,
        rank: result.rank,
        mention: result.mention,
        appreciation: result.appreciation,
      });
    } catch (err: any) {
      if (autoIssuance) {
        logAutomaticGenerationError(automaticGenerationStep, err);
        return res.status(automaticErrorStatus(err)).json(automaticErrorBody(err));
      }
      if (err instanceof SchoolSuspendedError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code, schoolId: err.schoolId });
      }
      if (generationId != null) {
        await updateBulletinGeneration(generationId, { completedCount: 0, status: 'failed' },
          auditActor ? { actor: auditActor, schoolId: auditSchoolId } : undefined)
          .catch((auditError) => console.error('Failed to record bulletin generation failure:', auditError));
      }
      if (err instanceof InvalidBulletinTermPeriodError) {
        return res.status(400).json({ error: err.message, code: 'INVALID_BULLETIN_TERM_PERIOD' });
      }
      if (err instanceof StudentAuthorizationError) {
        console.error('Bulletin generation authorization error:', err.message);
        return res.status(403).json({ error: 'Unauthorized to generate bulletin for this class' });
      }
      if (err instanceof Error && err.message === 'Student does not have a current class') {
        return res.status(400).json({ error: 'Student does not have a current class', code: 'STUDENT_WITHOUT_CURRENT_CLASS' });
      }
      console.error('Échec de la génération du bulletin historique.', err);
      return res.status(500).json({ error: 'La génération du bulletin a échoué.' });
    }
  });

  app.post('/api/bulletins/generate-class', verifyMiddleware, accessMiddleware, async (req: any, res) => {
    let generationId: number | null = null;
    let completedCount = 0;
    let auditActor: AuditEventActor | undefined;
    let auditSchoolId: number | null = null;
    let automaticGenerationStep: AutomaticGenerationStep = 'request';
    try {
      const actor = await resolveActor(req);
      if (!actor) return res.status(404).json({ error: 'User not found' });
      if (!['super_admin', 'school_admin', 'school_accountant'].includes(actor.role || '')) return res.status(403).json({ error: 'Forbidden' });
      const currentAuditActor: AuditEventActor = {
        userId: actor.id ?? null,
        role: actor.role,
        email: actor.email ?? null,
        name: actor.name ?? null,
        activeSchool: actor.schoolId == null ? null : { id: actor.schoolId },
      };
      auditActor = currentAuditActor;

      const classId = Number(req.body?.classId);
      const termId = Number(req.body?.termId);
      if (!Number.isInteger(classId) || classId <= 0 || !Number.isInteger(termId) || termId <= 0) {
        return res.status(400).json({ error: 'classId and termId are required' });
      }
      const autoIssuance = automaticIssuanceEnabled();
      if (autoIssuance && actor.role === 'school_accountant') {
        return res.status(403).json({
          error: 'Automatic official bulletin issuance is not authorized for this role.',
          code: 'OFFICIAL_BULLETIN_ACTION_FORBIDDEN',
        });
      }
      const batchIdempotencyKey = req.body?.idempotencyKey;
      if (autoIssuance && !validAutomaticIdempotencyKey(batchIdempotencyKey)) {
        return res.status(400).json({
          error: 'A valid batch idempotency key is required for automatic official issuance.',
          code: 'INVALID_OFFICIAL_BULLETIN_REQUEST',
        });
      }
      if (autoIssuance && !options.issueOfficialAutomatically) {
        return res.status(503).json({
          error: 'Automatic official bulletin issuance is not configured.',
          code: 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED',
        });
      }

      const [classRecord] = await db.select({ id: classes.id, academicYearId: classes.academicYearId, schoolId: classes.schoolId }).from(classes).where(eq(classes.id, classId));
      if (!classRecord) return res.status(404).json({ error: 'Class not found' });
      if ((actor.role === 'school_admin' || actor.role === 'school_accountant') && (
        actor.schoolId == null
        || !(await isApprovedClassForSchool(classId, actor.schoolId))
      )) return res.status(403).json({ error: 'Class is outside the school scope' });

      const [termRecord] = await db.select({
        startDate: schoolTerms.startDate,
        endDate: schoolTerms.endDate,
      }).from(schoolTerms).where(eq(schoolTerms.id, termId));
      try {
        validateBulletinTermPeriod(termRecord?.startDate, termRecord?.endDate);
      } catch (error) {
        if (error instanceof InvalidBulletinTermPeriodError) {
          return res.status(400).json({ error: error.message, code: 'INVALID_BULLETIN_TERM_PERIOD' });
        }
        throw error;
      }

      const classStudents = sortStudentsAlphabetically(
        await studentAccess.getAuthorizedStudents(actor as any, { classIds: [classId] }),
      );
      const studentIds = classStudents.map((student: any) => Number(student.id)).filter((id) => Number.isInteger(id) && id > 0);
      if (studentIds.length === 0) return res.status(400).json({ error: 'No authorized students found in class' });

      const schoolIds = classRecord.schoolId != null
        ? [classRecord.schoolId]
        : actor.schoolId != null
          ? [actor.schoolId]
          : Array.from(new Set(classStudents.map((student: any) => Number(student.schoolId)).filter((id: number) => Number.isInteger(id) && id > 0)));
      if (schoolIds.length === 0) return res.status(400).json({ error: 'School context is required to generate class bulletins' });
      auditSchoolId = schoolIds.length === 1 ? schoolIds[0] : null;
      if ((actor.role === 'school_admin' || actor.role === 'school_accountant') && (schoolIds.length !== 1 || schoolIds[0] !== actor.schoolId)) {
        return res.status(403).json({ error: 'Class bulletins must stay within the actor school' });
      }
      for (const schoolId of schoolIds) {
        const termAvailability = await resolveAvailableTerm({
          classId,
          academicYearId: classRecord.academicYearId,
          schoolId,
          date: '',
          requestedTermId: termId,
        });
        if ('error' in termAvailability) return res.status(400).json({ error: termAvailability.error });
      }

      for (const schoolId of schoolIds) {
        const termEvaluations = await db.select({
          id: evaluations.id,
          classId: evaluations.classId,
          termId: evaluations.termId,
          subject: evaluations.subject,
          title: evaluations.title,
          type: evaluations.type,
          coefficient: evaluations.coefficient,
          maxScore: evaluations.maxScore,
          countInBulletin: evaluations.countInBulletin,
        }).from(evaluations).where(and(
          eq(evaluations.classId, classId),
          eq(evaluations.schoolId, schoolId),
          or(
            eq(evaluations.termId, termId),
            and(
              sql`${evaluations.termId} IS NULL`,
              sql`EXISTS (
                SELECT 1
                FROM school_terms st
                WHERE st.id = ${termId}
                  AND st.start_date IS NOT NULL
                  AND st.end_date IS NOT NULL
                  AND ${evaluations.date} >= st.start_date
                  AND ${evaluations.date} <= st.end_date
              )`,
            ),
          ),
        ));
        const missingSubjects = findSubjectsMissingValidComposition(termEvaluations, classId, termId);
        if (missingSubjects.length > 0) {
          return res.status(400).json({
            error: formatMissingCompositionMessage(missingSubjects),
            code: 'MISSING_VALID_COMPOSITION',
            subjects: missingSubjects,
          });
        }
      }

      if (autoIssuance) {
        if (schoolIds.length !== 1) {
          return res.status(409).json({
            error: 'Automatic class generation requires a single authorized school scope.',
            code: 'OFFICIAL_BULLETIN_GENERATION_SINGLE_SCHOOL_REQUIRED',
          });
        }
        const result = await runAutomaticGeneration({
          request: req,
          scope: {
            schoolId: schoolIds[0],
            classId,
            academicYearId: classRecord.academicYearId,
            termId,
          },
          generationType: 'class',
          studentIds,
          requestKey: batchIdempotencyKey,
          auditActor: currentAuditActor,
          onDiagnosticStep: (step) => {
            automaticGenerationStep = step;
          },
        });
        automaticGenerationStep = 'request';
        generationId = result.generationId;
        const bulletinIds = result.bulletins
          .map((bulletin) => bulletin.id)
          .filter((id) => Number.isSafeInteger(id) && id > 0);
        return res.status(result.status === 'failed' ? 409 : 201).json({
          generationId: result.generationId,
          status: result.status,
          expectedCount: result.expectedCount,
          completedCount: result.completedCount,
          bulletinIds,
          bulletins: result.bulletins,
          failedBulletins: result.failedBulletins,
        });
      }

      const generation = await createBulletinGeneration({
        classId,
        schoolYearId: classRecord.academicYearId,
        termId,
        generationType: 'class',
        expectedCount: studentIds.length,
      });
      generationId = generation.id;

      const persistence = createDbBulletinSnapshotPersistence();
      const bulletinIds: number[] = [];
      const generatedBulletins: Array<{ id: number; studentId: number }> = [];
      for (const studentId of studentIds) {
        try {
          const result = await generateBulletinSnapshot(studentId, termId, generationId, persistence, {
            ...currentAuditActor,
          });
          bulletinIds.push(result.bulletinId);
          generatedBulletins.push({ id: result.bulletinId, studentId });
        } catch (error: any) {
          if (error instanceof SchoolSuspendedError || error instanceof InvalidBulletinTermPeriodError) throw error;
          console.warn('Échec de la génération historique d’un bulletin de classe.', {
            studentId,
            classId,
            termId,
          });
        }
      }

      completedCount = bulletinIds.length;
      const status = completedCount === studentIds.length
        ? 'completed'
        : completedCount === 0
          ? 'failed'
          : 'incomplete';
      await updateBulletinGeneration(generationId, { completedCount, status }, {
        actor: currentAuditActor,
        schoolId: auditSchoolId,
      });

      return res.status(status === 'failed' ? 500 : 201).json({
        generationId,
        status,
        expectedCount: studentIds.length,
        completedCount,
        bulletinIds,
        bulletins: generatedBulletins,
      });
    } catch (err: any) {
      if (automaticIssuanceEnabled()) {
        logAutomaticGenerationError(automaticGenerationStep, err);
        return res.status(automaticErrorStatus(err)).json(automaticErrorBody(err));
      }
      if (err instanceof SchoolSuspendedError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code, schoolId: err.schoolId });
      }
      if (generationId != null) {
        await updateBulletinGeneration(generationId, { completedCount, status: 'failed' },
          auditActor ? { actor: auditActor, schoolId: auditSchoolId } : undefined)
          .catch((auditError) => console.error('Failed to record bulletin generation failure:', auditError));
      }
      if (err instanceof InvalidBulletinTermPeriodError) {
        return res.status(400).json({ error: err.message, code: 'INVALID_BULLETIN_TERM_PERIOD' });
      }
      console.error('Échec de la génération historique des bulletins de classe.');
      return res.status(500).json({ error: 'La génération des bulletins de classe a échoué.' });
    }
  });
};

export const generateBulletinSnapshot = async (
  studentId: number,
  termId: number,
  generationIdOrPersistence: number | null | BulletinSnapshotPersistence = null,
  persistence: BulletinSnapshotPersistence = createDbBulletinSnapshotPersistence(),
  auditActor?: AuditEventActor,
): Promise<BulletinSnapshotResult> => {
  const generationId = typeof generationIdOrPersistence === 'object'
    ? null
    : generationIdOrPersistence;
  const resolvedPersistence = typeof generationIdOrPersistence === 'object'
    ? generationIdOrPersistence
    : persistence;

  return resolvedPersistence.transaction(async (ctx) => {
    const student = await ctx.getStudentById(studentId);
    if (!student) throw new Error('Student not found');
    if (student.classId == null) throw new Error('Student does not have a current class');

    const klass = await ctx.getClassById(student.classId);
    if (!klass) throw new Error('Class not found');

    const term = await ctx.getTermById(termId);
    if (!term) throw new Error('Term not found');

    if (klass.academicYearId !== term.academicYearId) {
      throw new Error('Term does not belong to student class academic year');
    }

    const { startDate: termStartDateSnapshot, endDate: termEndDateSnapshot } =
      validateBulletinTermPeriod(term.startDate, term.endDate);
    const unjustifiedAbsencesCount = await ctx.getUnjustifiedAbsencesCount(
      student.id,
      student.classId,
      student.schoolId,
      termStartDateSnapshot,
      termEndDateSnapshot,
    );
    const unjustifiedLateArrivalMinutes = await ctx.getUnjustifiedLateArrivalMinutes(
      student.id,
      student.classId,
      student.schoolId,
      termStartDateSnapshot,
      termEndDateSnapshot,
    );

    const classStudents = await ctx.getClassStudents(student.classId, student.schoolId);
    const termEvaluations = await ctx.getClassTermEvaluations(student.classId, termId, student.schoolId);
    const subjectTypeNames = await ctx.getSubjectTypes(student.schoolId);
    const subjectMetadataByName = await ctx.getSubjectMetadataByName(student.schoolId, termEvaluations.map((evaluation) => evaluation.subject));
    const subjectIdsByName = await ctx.getSubjectIdsByName(student.schoolId, termEvaluations.map((evaluation) => evaluation.subject));
    const subjectIdsToLoad = Array.from(new Set(termEvaluations.map((evaluation) => evaluation.subjectId).filter((subjectId): subjectId is number => subjectId != null)));
    const subjectMetadataById = await ctx.getSubjectMetadataByIds(subjectIdsToLoad);

    const evaluationIds = termEvaluations.map((evaluation) => evaluation.id);
    const classStudentIds = classStudents.map((row) => row.id);
    const allGrades = await ctx.getGradesForStudents(classStudentIds, evaluationIds);
    // Load teacher names for all evaluations
    const teacherIds = Array.from(new Set(termEvaluations.map((e) => e.teacherId).filter((id) => id != null) as number[]));
    const teacherNameMap = await ctx.getTeacherNames(teacherIds);

    const { lines, subjectAverage } = calculateOfficialStudentAverage({
      student,
      classStudents,
      termId: term.id,
      termEvaluations,
      allGrades,
      teacherNameMap,
      subjectTypeNames,
      subjectIdsByName,
      subjectMetadataByName,
      subjectMetadataById,
    });
    const subjectGroups = groupBulletinLinesBySubjectType(lines);
    const finalAverage = subjectAverage.average;
    const officialAverages = classStudents
      .map((classStudent) => {
        if (classStudent.id === student.id) return { studentId: classStudent.id, average: finalAverage };

        const { subjectAverage: classStudentAverage } = calculateOfficialStudentAverage({
          student: classStudent,
          classStudents,
          termId: term.id,
          termEvaluations,
          allGrades,
          teacherNameMap,
          subjectTypeNames,
          subjectIdsByName,
          subjectMetadataByName,
          subjectMetadataById,
        });
        return { studentId: classStudent.id, average: classStudentAverage.average };
      })
      .filter((entry): entry is { studentId: number; average: number } => entry.average != null && Number.isFinite(entry.average));
    const classAverages = officialAverages.map((entry) => entry.average);
    const rank = computeRank(student.id, officialAverages);
    const classHighestAverage = classAverages.length > 0 ? Math.max(...classAverages) : null;
    const classLowestAverage = classAverages.length > 0 ? Math.min(...classAverages) : null;
    const classAverage = classAverages.length > 0
      ? classAverages.reduce((sum, average) => sum + average, 0) / classAverages.length
      : null;

    const generatedAt = new Date();
    const inserted = await ctx.insertBulletin({
      studentId: student.id,
      classId: student.classId,
      schoolYearId: klass.academicYearId,
      termId: term.id,
      termStartDateSnapshot,
      termEndDateSnapshot,
      unjustifiedAbsencesCount,
      unjustifiedLateArrivalMinutes,
      generationId,
      schoolScopeVersion: 1,
      average: finalAverage,
      classHighestAverage,
      classLowestAverage,
      classAverage,
      totalPoints: subjectAverage.totalPoints,
      totalCoefficients: subjectAverage.totalCoefficients,
      rank,
      mention: resolveMention(finalAverage),
      appreciation: resolveAppreciation(finalAverage, term.periodType),
      generatedAt,
    });

    await ctx.insertBulletinLines(inserted.id, lines);
    if (auditActor) {
      if (!ctx.appendAuditEvent) {
        throw new Error('Bulletin persistence must support transactional audit events.');
      }
      await ctx.appendAuditEvent({
        actor: auditActor,
        targetSchool: { id: student.schoolId },
        module: 'report_cards',
        action: 'generate',
        resourceType: 'bulletin',
        resourceId: inserted.id,
        afterValues: createAuditSnapshot({
          studentId: student.id,
          classId: student.classId,
          termId: term.id,
          average: finalAverage == null ? null : Number(finalAverage.toFixed(4)),
          rank,
          mention: resolveMention(finalAverage),
          generatedAt,
        }, ['studentId', 'classId', 'termId', 'average', 'rank', 'mention', 'generatedAt']),
        result: 'success',
        source: 'web',
        description: 'Bulletin generated.',
      });
    }

    return {
      bulletinId: inserted.id,
      studentId: student.id,
      termId: term.id,
      average: finalAverage,
      totalPoints: subjectAverage.totalPoints,
      totalCoefficients: subjectAverage.totalCoefficients,
      rank,
      mention: resolveMention(finalAverage),
      appreciation: resolveAppreciation(finalAverage, term.periodType),
      linesCount: lines.length,
      subjectGroups,
    };
  });
};
