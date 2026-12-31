import type express from 'express';
import { and, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import {
  PDFDocument,
  StandardFonts,
  concatTransformationMatrix,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  type PDFFont,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { db } from '../db/index.ts';
import { requireOwnership, requireRole, verifyToken } from '../middleware/auth.ts';
import { isBulletinOwnedByCurrentUser } from './bulletinAccess.ts';
import {
  absences,
  academicYears,
  bulletinGenerations,
  bulletinLines,
  bulletins,
  classes,
  classHomeroomAssignments,
  classProgressions,
  classSuccessions,
  classExamConfigurations,
  cycles,
  examResults,
  evaluations,
  grades,
  parents,
  schoolClasses,
  schoolCycles,
  schools,
  schoolTerms,
  subjects,
  students,
  lateArrivals,
  studentAcademicYearStatuses,
  teachers,
  users,
} from '../db/schema.ts';
import {
  buildSubjectTeacherNameMap,
  calculateAnnualBulletinResults,
  groupBulletinLinesBySubjectType,
  loadSubjectTypeNames,
  resolveAnnualPeriodScope,
  type BulletinSubjectGroup,
  type SubjectTypeMetadata,
} from './bulletinSnapshotService';
import {
  calculateClassAverage,
  calculateSubjectBreakdownFromCalculationSnapshot,
  calculateFinalSubjectAverage,
  calculateTypeWeightedAverage,
  getBulletinCalculationType,
  resolveSubjectCoefficientFromPublishedComposition,
} from './bulletinService';
import { getGradeAppreciation } from './gradeColor';
import { getTeacherDisplayName } from '../types.ts';
import { inferPeriodTypeFromLegacyName } from './educationStructure';
import studentAccess, { getActiveStudentsForClassScope } from './studentAccess';
import { normalizeClassProgressionCode } from './classProgression';
import { resolveExamPromotionDecision, isExamResultStatus, isExamType, type ExamResultStatus } from './examDecision';
import { selectPreferredClassExamConfiguration } from './classExamConfiguration';
import {
  formatOfficialBulletinPdfNumberFixed as formatPdfDisplayNumberFixed,
  formatPromotionDecisionForPdf,
  getFrenchLevelTokenDetails,
  resolveOfficialBulletinPdfHeadAppreciation,
  resolveOfficialBulletinPdfSanctions,
} from './officialBulletinPdfText.ts';
import {
  OFFICIAL_BULLETIN_RENDER_TEMPLATE_V1,
  createOfficialBulletinRenderTemplateV1,
  serializeOfficialBulletinRenderTemplateV1,
  validateOfficialBulletinRenderTemplateV1,
} from './officialBulletinSnapshotV1.ts';
import {
  createOfficialBulletinStandardFontResources,
  preflightOfficialBulletinStandardFonts,
  resolveOfficialBulletinFontResources,
} from './officialBulletinStandardFonts.ts';
import type {
  OfficialBulletinFontResourceBytes,
} from './officialBulletinStandardFonts.ts';
import type {
  OfficialBulletinSnapshotV1,
  OfficialBulletinSnapshotV1Line,
} from './officialBulletinSnapshotV1.ts';
import type {
  OfficialBulletinSnapshotRenderAssetsV1,
} from './officialBulletinSnapshotProducer.ts';
export {
  OFFICIAL_BULLETIN_RENDER_TEMPLATE_V1,
  createOfficialBulletinRenderTemplateV1,
  serializeOfficialBulletinRenderTemplateV1,
  validateOfficialBulletinRenderTemplateV1,
};
export type { OfficialBulletinRenderTemplateV1 } from './officialBulletinSnapshotV1.ts';
import {
  normalizeSchoolLogoReference,
  readStoredFile,
  readStoredFileWithStatus,
} from './fileStorage';
import { normalizeClassNameForDisplay } from './classDisplay';
import { getParentChildStudentIds } from './parentStudentAccess.ts';
export { formatPromotionDecisionForPdf } from './officialBulletinPdfText.ts';
import {
  getCompleteBulletinAttendanceSnapshot,
  unjustifiedAbsenceCondition,
  unjustifiedLateArrivalCondition,
} from './bulletinAttendance';

export const formatStudentStatusForPdf = (status: string | null | undefined): string | null => {
  const abbreviations: Record<string, string> = {
    Nouveau: 'N',
    Doublant: 'D',
    Triplant: 'T',
    Quadruplant: 'Q',
    Quintuplant: '5',
    Sextuplant: '6',
  };
  return status ? abbreviations[status] ?? null : null;
};

export const resolveStudentStatusForAcademicYear = (
  rows: Array<{ studentId: number; academicYearId: number; status: string | null }>,
  studentId: number,
  academicYearId: number,
): string | null => rows.find((row) => row.studentId === studentId && row.academicYearId === academicYearId)?.status ?? null;

export interface BulletinPdfActor {
  id?: number | null;
  role: string;
  schoolId?: number | null;
}

export const isParentAuthorizedForBulletin = (
  actor: BulletinPdfActor,
  header: { studentId: number; studentSchoolId: number | null; parentUserId: number | null },
  authorizedStudentIds: readonly number[],
): boolean => actor.role === 'parent'
  && actor.id != null
  && actor.schoolId != null
  && header.studentSchoolId === actor.schoolId
  && header.parentUserId === actor.id
  && authorizedStudentIds.includes(header.studentId);

export interface BulletinPdfLine {
  id: number;
  bulletinId: number;
  subjectId: number | null;
  subjectName: string;
  subjectCode?: string | null;
  subjectTypeId?: number | null;
  subjectTypeName?: string | null;
  sortOrder?: number | null;
  coefficient: number | null;
  average: number | null;
  teacherName?: string | null;
  teacherLastName?: string | null;
  teacherFirstNames?: string | null;
  interrogation?: number | null;
  devoir?: number | null;
  composition?: number | null;
  classAverage?: number | null;
  teacherComment: string | null;
  rank: number | null;
}

export const getSubjectDisplayName = (
  subjectName: string,
  subjectCode: string | null | undefined,
  availableWidth: number,
  font: any,
  size: number,
): string => {
  const normalizedName = subjectName.trim() || '-';
  if (font.widthOfTextAtSize(normalizedName, size) <= availableWidth) return normalizedName;
  const normalizedCode = subjectCode?.trim();
  return normalizedCode || normalizedName;
};

export const resolvePdfSubjectDisplayInfo = (
  line: Pick<BulletinPdfLine, 'subjectId' | 'subjectName' | 'subjectCode'>,
  subjectRecordsById: Map<number, { name: string | null; code: string | null }> = new Map(),
  subjectRecordsByName: Map<string, { id: number; name: string | null; code: string | null; schoolId: number | null }> = new Map(),
): { subjectName: string; subjectCode: string | null } => {
  const fallbackName = String(line.subjectName ?? '').trim() || '-';
  const fallbackCode = line.subjectCode ?? null;
  const subjectId = Number(line.subjectId);

  if (Number.isInteger(subjectId) && subjectId > 0) {
    const currentSubject = subjectRecordsById.get(subjectId);
    if (currentSubject) {
      const currentName = String(currentSubject.name ?? '').trim();
      const currentCode = String(currentSubject.code ?? '').trim() || fallbackCode;
      return {
        subjectName: currentName || fallbackName,
        subjectCode: currentCode || null,
      };
    }
  }

  const exactCurrentMatch = fallbackName ? subjectRecordsByName.get(fallbackName) : undefined;
  if (exactCurrentMatch) {
    const currentName = String(exactCurrentMatch.name ?? '').trim();
    const currentCode = String(exactCurrentMatch.code ?? '').trim() || fallbackCode;
    return {
      subjectName: currentName || fallbackName,
      subjectCode: currentCode || null,
    };
  }

  return { subjectName: fallbackName, subjectCode: fallbackCode };
};

export interface PreviousPeriodSummary {
  termId: number;
  label: string;
  average: number | null;
  rank: number | null;
}

export interface BulletinPdfData {
  id: number;
  schoolId?: number | null;
  studentId: number;
  studentName: string;
  studentMatricule?: string | null;
  studentGender: string | null;
  studentStatus: string | null;
  classId: number;
  className: string;
  classTeacherName?: string | null;
  classTeacherLastName?: string | null;
  classTeacherFirstNames?: string | null;
  classStudentCount: number;
  schoolName: string;
  principalName?: string | null;
  principalGender?: string | null;
  schoolHasLycee?: boolean | null;
  school?: {
    name: string;
    officialName?: string | null;
    abbreviation?: string | null;
    motto?: string | null;
    address?: string | null;
    postalBox?: string | null;
    phone?: string | null;
    phone2?: string | null;
    email?: string | null;
    city?: string | null;
    region?: string | null;
    educationDirection?: string | null;
    ministryName?: string | null;
    logoPath?: string | null;
    logo?: string | null;
  };
  schoolYearId: number;
  schoolYearName: string;
  termId: number;
  termName: string;
  termStartDate?: string | null;
  termEndDate?: string | null;
  average: number | null;
  totalPoints: number;
  totalCoefficients: number;
  rank: number | null;
  annualAverage?: number | null;
  annualRank?: number | null;
  promotionThreshold?: number | null;
  promotionDecision?: string | null;
  examMention?: string | null;
  mention: string | null;
  appreciation: string | null;
  absences: number;
  retards: number;
  classHighestAverage?: number | null;
  classLowestAverage?: number | null;
  classAverage?: number | null;
  generatedAt: string | null;
  lines: BulletinPdfLine[];
  subjectGroups?: BulletinSubjectGroup<BulletinPdfLine>[];
  previousPeriodSummaries?: PreviousPeriodSummary[];
}

export const normalizeStudentGender = (value: string | null | undefined): 'male' | 'female' | null => {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (['m', 'masculin', 'male'].includes(normalized)) return 'male';
  if (['f', 'féminin', 'feminin', 'female'].includes(normalized)) return 'female';
  return null;
};

export const resolvePromotionDecision = ({
  isLastPeriod,
  annualAverage,
  promotionThreshold,
  studentGender,
  nextClassName,
}: {
  isLastPeriod: boolean;
  annualAverage: number | null | undefined;
  promotionThreshold: number | string | null | undefined;
  studentGender: string | null | undefined;
  nextClassName: string | null | undefined;
}): string | null => {
  if (!isLastPeriod || annualAverage == null || !nextClassName?.trim()) return null;
  const threshold = Number(promotionThreshold);
  if (!Number.isFinite(threshold)) return null;
  if (annualAverage < threshold) return 'Redouble la classe';
  const gender = normalizeStudentGender(studentGender);
  if (gender === 'male') return `Admis en classe de ${nextClassName.trim()}`;
  if (gender === 'female') return `Admise en classe de ${nextClassName.trim()}`;
  return null;
};

export interface BulletinPdfDataProvider {
  getById(actor: BulletinPdfActor, bulletinId: number): Promise<BulletinPdfData | null>;
}

export interface BulletinPdfTemplate {
  primaryColor: string;
  secondaryColor: string;
  textColor: string;
  labels: {
    title: string;
    schoolYear: string;
    term: string;
    student: string;
    class: string;
    average: string;
    rank: string;
    mention: string;
    appreciation: string;
    generationDate: string;
    subject: string;
    coefficient: string;
    subjectAverage: string;
    teacherComment: string;
    signatureSchool: string;
    signatureParent: string;
  };
  logoFilePath?: string;
}

export const DEFAULT_TEMPLATE: BulletinPdfTemplate = {
  primaryColor: '#1f2937',
  secondaryColor: '#e5e7eb',
  textColor: '#111827',
  labels: {
    title: 'BULLETIN DE NOTES',
    schoolYear: 'Année scolaire',
    term: 'Trimestre',
    student: 'Élève',
    class: 'Classe',
    average: 'Moyenne générale',
    rank: 'Rang',
    mention: 'Mention',
    appreciation: 'Appréciation générale',
    generationDate: 'Date de génération',
    subject: 'Matière',
    coefficient: 'Coef',
    subjectAverage: 'Moyenne',
    teacherComment: 'Appréciation',
    signatureSchool: 'Signature de l établissement',
    signatureParent: 'Signature du parent',
  },
};

const parseNumber = (value: unknown): number | null => {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export interface ClassAverageSummary {
  highest: number | null;
  lowest: number | null;
  average: number | null;
}

export const calculateClassAverageSummary = (values: Array<number | string | null | undefined>): ClassAverageSummary => {
  const validValues = values
    .map((value) => parseNumber(value))
    .filter((value): value is number => value != null);

  if (validValues.length === 0) return { highest: null, lowest: null, average: null };

  return {
    highest: Math.max(...validValues),
    lowest: Math.min(...validValues),
    average: validValues.reduce((sum, value) => sum + value, 0) / validValues.length,
  };
};

export const formatPdfDisplayNumber = (value: number | string | null | undefined): string => {
  if (value == null || value === '') return '-';
  if (typeof value === 'string' && value.trim() === '-') return '-';

  const numericValue = typeof value === 'string'
    ? Number(value.trim().replace(',', '.'))
    : Number(value);

  if (!Number.isFinite(numericValue)) return '-';
  if (Number.isInteger(numericValue)) return String(numericValue);

  return numericValue.toFixed(2).replace('.', ',').replace(/,?0+$/, '');
};

const formatGeneralRankLabel = (value: number | string | null | undefined): string => {
  const numericValue = typeof value === 'string' ? Number(value.trim().replace(',', '.')) : Number(value);
  if (!Number.isFinite(numericValue) || numericValue <= 0) return '-';

  const ordinal = Math.trunc(numericValue);
  const suffixMap: Record<number, string> = {
    1: 'er',
    2: 'ème',
    3: 'ème',
    4: 'ème',
    5: 'ème',
    6: 'ème',
    7: 'ème',
    8: 'ème',
    9: 'ème',
    10: 'ème',
  };
  const suffix = suffixMap[ordinal] ?? 'ème';
  return `${ordinal}${suffix}`;
};

const formatPeriodSummaryLabel = (termName?: string | null): string => {
  const normalizedName = String(termName ?? '').trim();
  if (!normalizedName) return 'Période';

  const simpleMatch = normalizedName.match(/^(Trimestre|Semestre)\s+(\d+)/i);
  if (simpleMatch) {
    const periodType = simpleMatch[1].charAt(0).toUpperCase() + simpleMatch[1].slice(1).toLowerCase();
    const ordinal = Number(simpleMatch[2]);
    const ordinalLabel = ordinal === 1 ? '1er' : `${ordinal}ème`;
    return `${ordinalLabel} ${periodType}`;
  }

  const ordinalMatch = normalizedName.match(/^(\d+)(er|ère|eme|ème)?\s+(Trimestre|Semestre)$/i);
  if (ordinalMatch) {
    const ordinalNumber = Number(ordinalMatch[1]);
    const ordinalLabel = ordinalNumber === 1 ? '1er' : `${ordinalNumber}ème`;
    const periodType = ordinalMatch[3].charAt(0).toUpperCase() + ordinalMatch[3].slice(1).toLowerCase();
    return `${ordinalLabel} ${periodType}`;
  }

  return normalizedName;
};

export const resolvePreviousPeriodSummaries = ({
  currentTermId,
  studentId,
  schoolYearId,
  terms,
  bulletins,
}: {
  currentTermId: number;
  studentId: number;
  schoolYearId: number;
  terms: Array<{
    id: number;
    name: string;
    periodType?: string | null;
    orderIndex?: number | null;
    academicYearId?: number | null;
    startDate?: string | null;
    endDate?: string | null;
  }>;
  bulletins: Array<{ id: number; termId: number; studentId: number; schoolYearId: number; average: number | string | null; rank: number | string | null }>;
}): PreviousPeriodSummary[] => {
  const latestByTerm = new Map<number, { id: number; termId: number; studentId: number; schoolYearId: number; average: number | string | null; rank: number | string | null }>();

  for (const row of bulletins) {
    if (row.studentId !== studentId || row.schoolYearId !== schoolYearId) continue;
    const current = latestByTerm.get(row.termId);
    if (!current || Number(row.id) > Number(current.id)) {
      latestByTerm.set(row.termId, row);
    }
  }

  const currentTerm = terms.find((term) => term.id === currentTermId) ?? null;
  const inferHistoricalPeriodType = (termName?: string | null) => {
    const inferred = inferPeriodTypeFromLegacyName(termName);
    if (inferred) return inferred;
    const normalizedName = String(termName ?? '').trim();
    if (/semestre/i.test(normalizedName)) return 'semester';
    if (/trimestre/i.test(normalizedName)) return 'trimester';
    return null;
  };
  const currentType = currentTerm?.periodType ?? inferHistoricalPeriodType(currentTerm?.name);
  const currentOrder = currentTerm?.orderIndex ?? 0;
  const currentHasDateRange = Boolean(currentTerm?.startDate && currentTerm?.endDate);

  const previousTerms = terms
    .filter((term) => term.academicYearId == null || term.academicYearId === schoolYearId)
    .filter((term) => {
      if (term.id === currentTermId) return false;
      const inferredType = term.periodType ?? inferHistoricalPeriodType(term.name);
      if (currentType && inferredType && inferredType !== currentType) return false;
      if (currentType && inferredType === currentType) {
        if (currentHasDateRange && term.startDate && term.endDate) {
          return term.endDate < (currentTerm?.startDate ?? '');
        }
        return (term.orderIndex ?? 0) < currentOrder;
      }
      return false;
    })
    .sort((a, b) => {
      if (a.startDate && b.startDate && a.startDate !== b.startDate) {
        return a.startDate.localeCompare(b.startDate);
      }
      return (a.orderIndex ?? 0) - (b.orderIndex ?? 0);
    });

  return previousTerms.map((term) => {
    const latest = latestByTerm.get(term.id);
    return {
      termId: term.id,
      label: term.name,
      average: latest ? parseNumber(latest.average) : null,
      rank: latest && latest.rank != null ? Number(latest.rank) : null,
    };
  });
};

const parseNumericScore = (score: string): number | null => {
  const normalized = String(score || '').trim().replace(',', '.');
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
};

export const calculateStudentSubjectTypeAverages = (
  rows: Array<{
    subject: string;
    studentId: number;
    type?: string | null;
    coefficient: number | string;
    maxScore: number | string;
    score: number | string | null;
  }>,
  studentId: number,
  subjectName: string,
): { interrogation: number | null; devoir: number | null; composition: number | null } => {
  const result: { interrogation: number | null; devoir: number | null; composition: number | null } = {
    interrogation: null,
    devoir: null,
    composition: null,
  };

  for (const type of ['interrogation', 'devoir', 'composition'] as const) {
    const entries = rows
      .filter((row) => row.subject === subjectName && row.studentId === studentId && getBulletinCalculationType(row.type) === type)
      .map((row) => {
        const rawScore = parseNumericScore(String(row.score ?? ''));
        const maxScore = Number(row.maxScore);
        if (rawScore == null || !Number.isFinite(maxScore) || maxScore <= 0) return null;
        return {
          coefficient: Number(row.coefficient),
          normalizedScore: (rawScore / maxScore) * 20,
        };
      })
      .filter((entry): entry is { coefficient: number; normalizedScore: number } => entry != null);

    result[type] = calculateTypeWeightedAverage(entries);
  }

  return result;
};

const buildFallbackLinesFromGrades = (
  rows: Array<{ subject: string; coefficient: number; maxScore: number; score: string; type?: string | null }>,
): BulletinPdfLine[] => {
  const bySubject = new Map<string, { coefficient: number; weighted: number; weightedCoefficient: number; groups: Record<'interrogation' | 'devoir' | 'composition', Array<{ coefficient: number; score: number }>> }>();

  for (const row of rows) {
    const coefficient = Number(row.coefficient || 0);
    const maxScore = Number(row.maxScore || 0);
    const rawScore = parseNumericScore(row.score);
    if (!(coefficient > 0) || !(maxScore > 0) || rawScore == null) continue;
    const normalizedScore = (rawScore / maxScore) * 20;
    const key = getBulletinCalculationType(row.type);
    const current = bySubject.get(row.subject) ?? { coefficient: 0, weighted: 0, weightedCoefficient: 0, groups: { interrogation: [], devoir: [], composition: [] } };
    current.weighted += normalizedScore * coefficient;
    current.weightedCoefficient += coefficient;
    if (key) {
      current.groups[key].push({ coefficient, score: normalizedScore });
    }
    bySubject.set(row.subject, current);
  }

  let runningId = 1;
  return Array.from(bySubject.entries()).map(([subjectName, agg]) => {
    const interrogation = calculateTypeWeightedAverage(agg.groups.interrogation.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score })));
    const devoir = calculateTypeWeightedAverage(agg.groups.devoir.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score })));
    const composition = calculateTypeWeightedAverage(agg.groups.composition.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score })));
    const classAverage = calculateClassAverage(interrogation, devoir);

    return {
      id: runningId++,
      bulletinId: 0,
      subjectId: null,
      subjectName,
      coefficient: resolveSubjectCoefficientFromPublishedComposition(
        rows.map((row) => ({
          subject: row.subject,
          classId: undefined,
          termId: undefined,
          type: row.type,
          coefficient: row.coefficient,
          countInBulletin: true,
        })),
        subjectName,
        undefined,
        undefined,
      ),
      average: calculateFinalSubjectAverage(classAverage, composition),
      interrogation,
      devoir,
      composition,
      classAverage,
      teacherComment: null,
      rank: null,
    };
  });
};

const hexToRgb = (hexColor: string) => {
  const normalized = hexColor.replace('#', '').trim();
  const value = normalized.length === 3
    ? normalized.split('').map((c) => `${c}${c}`).join('')
    : normalized;

  const intValue = Number.parseInt(value, 16);
  const r = ((intValue >> 16) & 255) / 255;
  const g = ((intValue >> 8) & 255) / 255;
  const b = (intValue & 255) / 255;
  return rgb(r, g, b);
};

const bulletinTitleFillColor = hexToRgb('#d1d5db');

const toDateLabel = (iso: string | null): string => {
  if (!iso) return new Date().toLocaleDateString('fr-FR');
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return new Date().toLocaleDateString('fr-FR');
  return date.toLocaleDateString('fr-FR');
};

const computeSubjectBreakdown = async (
  studentId: number,
  classId: number,
  termId: number,
  schoolId: number,
  termStartDate: Date | string | null,
  termEndDate: Date | string | null,
): Promise<Map<string, { interrogation: number | null; devoir: number | null; composition: number | null; classAverage: number | null }>> => {
  const termScopeCondition: SQL = (termStartDate && termEndDate)
    ? sql`(
        ${evaluations.termId} = ${termId}
        or (
          ${evaluations.termId} is null
          and ${evaluations.date} >= ${termStartDate}
          and ${evaluations.date} <= ${termEndDate}
        )
      )`
    : sql`${evaluations.termId} = ${termId}`;

  const rows = await db
    .select({
      subject: evaluations.subject,
      studentId: grades.studentId,
      type: evaluations.type,
      coefficient: evaluations.coefficient,
      maxScore: evaluations.maxScore,
      score: grades.score,
    })
    .from(grades)
    .innerJoin(evaluations, eq(grades.evaluationId, evaluations.id))
    .innerJoin(students, eq(students.id, grades.studentId))
    .where(and(
      eq(evaluations.classId, classId),
      eq(evaluations.schoolId, schoolId),
      eq(students.schoolId, schoolId),
      eq(evaluations.countInBulletin, true),
      termScopeCondition,
    ));

  const bySubject = new Map<string, { studentEntries: Array<{ coefficient: number; score: number }>; byType: Record<'interrogation' | 'devoir' | 'composition', Array<{ coefficient: number; score: number }>>; allStudentAverages: number[] }>();

  for (const row of rows) {
    const subjectName = String(row.subject ?? '').trim();
    if (!subjectName) continue;
    const rawScore = parseNumericScore(row.score);
    const maxScore = Number(row.maxScore || 0);
    if (rawScore == null || maxScore <= 0) continue;
    const normalizedScore = (rawScore / maxScore) * 20;
    const asType = getBulletinCalculationType(row.type);

    const current = bySubject.get(subjectName) ?? { studentEntries: [], byType: { interrogation: [], devoir: [], composition: [] }, allStudentAverages: [] };
    current.studentEntries.push({ coefficient: Number(row.coefficient || 0), score: normalizedScore });
    if (asType) current.byType[asType].push({ coefficient: Number(row.coefficient || 0), score: normalizedScore });
    bySubject.set(subjectName, current);
  }

  const studentAverageMap = new Map<string, number>();
  for (const [subjectName, bucket] of bySubject.entries()) {
    const studentSpecific = bucket.studentEntries.filter((entry) => {
      const matchingRows = rows.filter((row) => row.subject === subjectName && row.studentId === studentId);
      const studentValues = matchingRows
        .map((row) => {
          const raw = parseNumericScore(row.score);
          const max = Number(row.maxScore || 0);
          return raw == null || max <= 0 ? null : (raw / max) * 20;
        })
        .filter((value): value is number => value != null);
      return studentValues.length > 0;
    });
    const studentAverage = calculateTypeWeightedAverage(
      (studentSpecific.length > 0 ? studentSpecific : bucket.studentEntries.filter((entry) => rows.some((row) => row.subject === subjectName && row.studentId === studentId && parseNumericScore(row.score) != null)))
        .map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score })),
    );
    if (studentAverage != null) studentAverageMap.set(subjectName, studentAverage);
  }

  const result = new Map<string, { interrogation: number | null; devoir: number | null; composition: number | null; classAverage: number | null }>();
  for (const [subjectName, bucket] of bySubject.entries()) {
    const studentTypeAverages = calculateStudentSubjectTypeAverages(rows, studentId, subjectName);
    result.set(subjectName, {
      ...studentTypeAverages,
      classAverage: calculateClassAverage(studentTypeAverages.interrogation, studentTypeAverages.devoir),
    });
  }

  return result;
};

const sanitizePdfText = (value: string): string => {
  const raw = String(value ?? '');
  return raw
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\p{L}\p{N}\p{P}\p{S}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};

const sanitizePdfTextPreservingAccents = sanitizePdfText;

interface BulletinPdfFontSet {
  readonly regular: PDFFont;
  readonly bold: PDFFont;
  readonly boldItalic: PDFFont;
}

interface BulletinPdfFontLoadOptions {
  readonly onSubstage?: (substage: string) => void;
  readonly onCandidateError?: (error: unknown) => void;
}

const loadBulletinPdfFontResources = async (
  pdf: PDFDocument,
  options: BulletinPdfFontLoadOptions = {},
): Promise<{ readonly bytes: OfficialBulletinFontResourceBytes; readonly fonts: BulletinPdfFontSet } | null> => {
  const candidates = [
    { regular: 'C:/Windows/Fonts/calibri.ttf', bold: 'C:/Windows/Fonts/calibrib.ttf', boldItalic: 'C:/Windows/Fonts/calibriz.ttf' },
    { regular: 'C:/Windows/Fonts/segoeui.ttf', bold: 'C:/Windows/Fonts/segoeuib.ttf', boldItalic: 'C:/Windows/Fonts/segoeuiz.ttf' },
    { regular: 'C:/Windows/Fonts/arial.ttf', bold: 'C:/Windows/Fonts/arialbd.ttf', boldItalic: 'C:/Windows/Fonts/arialbi.ttf' },
  ];

  for (const candidate of candidates) {
    try {
      options.onSubstage?.('render_font_file_read');
      const bytes = {
        regular: await readFile(candidate.regular),
        bold: await readFile(candidate.bold),
        boldItalic: await readFile(candidate.boldItalic),
      };
      options.onSubstage?.('render_font_embed_regular');
      const regular = await pdf.embedFont(bytes.regular);
      options.onSubstage?.('render_font_embed_bold');
      const bold = await pdf.embedFont(bytes.bold);
      options.onSubstage?.('render_font_embed_bold_italic');
      const boldItalic = await pdf.embedFont(bytes.boldItalic);
      const fonts = { regular, bold, boldItalic };
      return { bytes, fonts };
    } catch (error) {
      options.onCandidateError?.(error);
      continue;
    }
  }

  return null;
};

const loadPdfFonts = async (pdf: PDFDocument) => {
  const resources = await loadBulletinPdfFontResources(pdf);
  if (resources) return resources.fonts;

  return {
    regular: await pdf.embedFont(StandardFonts.TimesRoman),
    bold: await pdf.embedFont(StandardFonts.TimesRomanBold),
    boldItalic: await pdf.embedFont(StandardFonts.TimesRomanBoldItalic),
  };
};

export async function loadOfficialBulletinSnapshotRenderResources(
  data: BulletinPdfData,
  onDiagnosticSubstage?: (substage: string) => void,
): Promise<{
  readonly templateBytes: Uint8Array;
  readonly fonts: OfficialBulletinFontResourceBytes;
  readonly logo: { readonly sourcePath: string; readonly bytes: Uint8Array } | null;
  readonly logoDisposition: 'not_configured' | 'available' | 'not_found' | 'unusable';
}> {
  onDiagnosticSubstage?.('render_standard_fonts_preflight');
  await preflightOfficialBulletinStandardFonts();
  const fontResources = createOfficialBulletinStandardFontResources();

  const configuredLogoPath = data.school?.logoPath?.trim() || null;
  let logoPath: string | null = null;
  let logoBytes: Buffer | null = null;
  let logoDisposition: 'not_configured' | 'available' | 'not_found' | 'unusable' = 'not_configured';
  onDiagnosticSubstage?.('render_logo_read');

  if (configuredLogoPath) {
    const normalizedPath = normalizeSchoolLogoReference(configuredLogoPath);
    if (!normalizedPath) {
      throw createOfficialBulletinLogoError(
        'OFFICIAL_BULLETIN_LOGO_REFERENCE_INVALID',
        'The configured school logo reference is invalid.',
      );
    }

    const extension = path.posix.extname(normalizedPath).toLowerCase();
    if (!['.png', '.jpg', '.jpeg'].includes(extension)) {
      logoDisposition = 'unusable';
    } else {
      let storedLogo;
      try {
        storedLogo = await readStoredFileWithStatus('school-logos', normalizedPath);
      } catch (error) {
        const category = classifyOfficialBulletinLogoStorageError(error);
        const code = category === 'access_denied'
          ? 'OFFICIAL_BULLETIN_LOGO_STORAGE_ACCESS_DENIED'
          : category === 'temporary_failure'
            ? 'OFFICIAL_BULLETIN_LOGO_STORAGE_TEMPORARY_FAILURE'
            : 'OFFICIAL_BULLETIN_LOGO_STORAGE_READ_FAILED';
        const message = category === 'access_denied'
          ? 'Access to the configured school logo was denied.'
          : category === 'temporary_failure'
            ? 'The configured school logo storage is temporarily unavailable.'
            : 'The configured school logo could not be read from storage.';
        throw createOfficialBulletinLogoError(code, message, error);
      }

      if (storedLogo.status === 'incomplete_response') {
        throw createOfficialBulletinLogoError(
          'OFFICIAL_BULLETIN_LOGO_STORAGE_RESPONSE_INCOMPLETE',
          'The school logo storage returned an incomplete object response.',
        );
      }
      if (storedLogo.status === 'not_found') {
        logoDisposition = 'not_found';
      } else if (await isExploitableOfficialBulletinLogo(storedLogo.bytes, extension)) {
        logoPath = normalizedPath;
        logoBytes = storedLogo.bytes;
        logoDisposition = 'available';
      } else {
        logoDisposition = 'unusable';
      }
    }
  }

  onDiagnosticSubstage?.('render_template_serialize');
  return {
    templateBytes: serializeOfficialBulletinRenderTemplateV1(),
    fonts: fontResources,
    logo: logoPath && logoBytes
      ? { sourcePath: logoPath, bytes: logoBytes }
      : null,
    logoDisposition,
  };
}

function createOfficialBulletinLogoError(
  code: string,
  message: string,
  cause?: unknown,
): Error & { code: string } {
  const error = cause === undefined
    ? new Error(message)
    : new Error(message, { cause });
  return Object.assign(error, { code });
}

function classifyOfficialBulletinLogoStorageError(
  error: unknown,
): 'access_denied' | 'temporary_failure' | 'other' {
  if (error === null || typeof error !== 'object') return 'other';
  const record = error as Record<string, unknown>;
  const metadata = record.$metadata !== null && typeof record.$metadata === 'object'
    ? record.$metadata as Record<string, unknown>
    : {};
  const statusCode = metadata.httpStatusCode;
  const code = typeof record.Code === 'string'
    ? record.Code
    : typeof record.code === 'string'
      ? record.code
      : '';
  const name = typeof record.name === 'string' ? record.name : '';

  if (
    statusCode === 401
    || statusCode === 403
    || /^(AccessDenied|Forbidden|InvalidAccessKeyId)$/i.test(code)
    || /^(AccessDenied|Forbidden)$/i.test(name)
    || code === 'EACCES'
    || code === 'EPERM'
  ) {
    return 'access_denied';
  }
  if (
    typeof statusCode === 'number'
    && (statusCode === 408 || statusCode === 429 || statusCode >= 500)
    || /^(TimeoutError|NetworkingError|RequestTimeout|SlowDown|ServiceUnavailable|InternalError)$/i.test(code)
    || /^(TimeoutError|NetworkingError)$/i.test(name)
    || /^(ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|ETIMEDOUT|EPIPE|EIO)$/i.test(code)
  ) {
    return 'temporary_failure';
  }
  return 'other';
}

async function isExploitableOfficialBulletinLogo(
  bytes: Buffer,
  extension: string,
): Promise<boolean> {
  if (bytes.length === 0) return false;
  if (extension === '.png' && !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return false;
  }
  if (extension !== '.png' && !(bytes[0] === 0xff && bytes[1] === 0xd8)) {
    return false;
  }

  const probe = await PDFDocument.create();
  try {
    const imageBytes = Uint8Array.from(bytes);
    if (extension === '.png') await probe.embedPng(imageBytes);
    else await probe.embedJpg(imageBytes);
    return true;
  } catch {
    return false;
  }
}

export const BULLETIN_FINAL_AVERAGE_LABEL = 'Note /20';
export const BULLETIN_BODY_VERTICAL_OFFSET = 10;

export const resolvePrincipalTitle = (
  schoolHasLycee: boolean | null | undefined,
  principalGender: string | null | undefined,
): string => {
  const isLycee = schoolHasLycee === true;
  const gender = principalGender?.trim().toUpperCase();
  if (gender !== 'M' && gender !== 'F') return 'Responsable';
  if (isLycee) return gender === 'F' ? 'La Proviseure' : 'Le Proviseur';
  return gender === 'F' ? 'La Directrice' : 'Le Directeur';
};

export const resolvePrincipalBoxWidth = (pageWidth: number, rightMargin: number, centerX: number): number => (
  Math.max(0, 2 * (pageWidth - rightMargin - centerX))
);

export const fitPrincipalNameToWidth = (
  value: string,
  font: any,
  maxWidth: number,
  initialFontSize = 10,
  minFontSize = 8,
  structuredName?: { lastName?: string | null; firstNames?: string | null },
): { text: string; fontSize: number; textWidth: number } => {
  const safeName = sanitizePdfText(value).trim();
  const normalizeVisibleTokens = (input: string) => sanitizePdfText(input).split(/\s+/).filter(Boolean);
  const getInitials = (token: string) => token
    .split(/[-'’]/)
    .filter(Boolean)
    .map((part) => `${Array.from(part)[0]?.toLocaleUpperCase('fr-FR') || ''}.`)
    .join('-');

  const lastName = structuredName?.lastName ? sanitizePdfText(structuredName.lastName).trim() : normalizeVisibleTokens(safeName)[0] ?? '';
  const firstNames = structuredName?.firstNames
    ? normalizeVisibleTokens(structuredName.firstNames)
    : normalizeVisibleTokens(safeName).slice(1);

  const buildName = (givenNames: string[]) => {
    if (!lastName) return safeName;
    if (givenNames.length === 0) return lastName;
    const [firstGivenName, ...rest] = givenNames;
    return [lastName, firstGivenName, ...rest.map((part) => getInitials(part))].filter(Boolean).join(' ');
  };

  const fitAtAnySize = (candidate: string) => {
    for (let fontSize = initialFontSize; fontSize >= minFontSize; fontSize = Math.max(minFontSize, Number((fontSize - 0.25).toFixed(2)))) {
      const textWidth = font.widthOfTextAtSize(candidate, fontSize);
      if (textWidth <= maxWidth) return { text: candidate, fontSize, textWidth };
      if (fontSize === minFontSize) break;
    }
    return null;
  };

  const fullNameLayout = fitAtAnySize(safeName);
  if (fullNameLayout) return fullNameLayout;

  const ellipsis = '...';
  const abbreviatedName = buildName(firstNames.length > 0 ? firstNames : []);
  const abbreviatedLayout = abbreviatedName !== safeName ? fitAtAnySize(abbreviatedName) : null;
  if (abbreviatedLayout) return abbreviatedLayout;

  if (lastName) {
    const fallbackCandidate = firstNames.length > 0 ? `${lastName} ${firstNames[0]}` : lastName;
    const fallbackText = `${fallbackCandidate}${ellipsis}`;
    const fallbackWidth = font.widthOfTextAtSize(fallbackText, minFontSize);
    if (fallbackWidth <= maxWidth) return { text: fallbackText, fontSize: minFontSize, textWidth: fallbackWidth };
  }

  const characters = Array.from(safeName);
  while (characters.length > 0) {
    const text = `${characters.join('').trimEnd()}${ellipsis}`;
    const textWidth = font.widthOfTextAtSize(text, minFontSize);
    if (textWidth <= maxWidth) return { text, fontSize: minFontSize, textWidth };
    characters.pop();
  }

  return { text: ellipsis, fontSize: minFontSize, textWidth: font.widthOfTextAtSize(ellipsis, minFontSize) };
};

export const resolveSchoolHasLycee = (
  configuredCycles: Array<{ code: string; isActive: boolean }>,
): boolean => configuredCycles.some((cycle) => cycle.code === 'lycee' && cycle.isActive);

type BulletinClassTeacher = {
  name: string | null;
  lastName: string | null;
  firstNames: string | null;
};

type SchoolHomeroomTeacher = BulletinClassTeacher & {
  schoolId: number;
  classId: number;
};

export const resolveBulletinClassTeacher = (
  classSchoolId: number | null,
  classId: number,
  studentSchoolId: number | null,
  legacyTeacher: BulletinClassTeacher,
  schoolHomeroomTeachers: SchoolHomeroomTeacher[],
): BulletinClassTeacher => {
  if (classSchoolId != null) return legacyTeacher;
  if (studentSchoolId == null) return { name: null, lastName: null, firstNames: null };

  const assignment = schoolHomeroomTeachers.find((teacher) => (
    teacher.classId === classId && teacher.schoolId === studentSchoolId
  ));
  return assignment
    ? { name: assignment.name, lastName: assignment.lastName, firstNames: assignment.firstNames }
    : { name: null, lastName: null, firstNames: null };
};

const loadAuthorizedBulletinHeader = async (actor: BulletinPdfActor, bulletinId: number) => {
  const [header] = await db
    .select({
      id: bulletins.id,
      studentId: bulletins.studentId,
      studentFirstName: students.firstName,
      studentLastName: students.lastName,
      studentMatricule: students.matricule,
      studentGender: students.gender,
      studentStatus: studentAcademicYearStatuses.status,
      classId: bulletins.classId,
      classSchoolId: classes.schoolId,
      schoolScopeVersion: bulletins.schoolScopeVersion,
      className: classes.name,
      schoolName: schools.name,
      principalName: schools.principalName,
      principalGender: schools.principalGender,
      school: {
        name: schools.name,
        officialName: schools.officialName,
        abbreviation: schools.abbreviation,
        motto: schools.motto,
        address: schools.address,
        postalBox: schools.postalBox,
        phone: schools.phone,
        phone2: schools.phone2,
        email: schools.email,
        city: schools.city,
        region: schools.region,
        educationDirection: schools.educationDirection,
        ministryName: schools.ministryName,
        logoPath: schools.logoPath,
      },
      promotionThreshold: schools.promotionThreshold,
      schoolYearId: bulletins.schoolYearId,
      attendanceSchoolId: academicYears.schoolId,
      schoolYearName: academicYears.name,
      termId: bulletins.termId,
      generationId: bulletins.generationId,
      termName: schoolTerms.name,
      termStartDate: schoolTerms.startDate,
      termEndDate: schoolTerms.endDate,
      termStartDateSnapshot: bulletins.termStartDateSnapshot,
      termEndDateSnapshot: bulletins.termEndDateSnapshot,
      unjustifiedAbsencesCount: bulletins.unjustifiedAbsencesCount,
      unjustifiedLateArrivalMinutes: bulletins.unjustifiedLateArrivalMinutes,
      termPeriodType: schoolTerms.periodType,
      termOrderIndex: schoolTerms.orderIndex,
      termCycleId: schoolTerms.cycleId,
      average: bulletins.average,
      classHighestAverage: bulletins.classHighestAverage,
      classLowestAverage: bulletins.classLowestAverage,
      classAverage: bulletins.classAverage,
      totalPoints: bulletins.totalPoints,
      totalCoefficients: bulletins.totalCoefficients,
      rank: bulletins.rank,
      mention: bulletins.mention,
      appreciation: bulletins.appreciation,
      calculationSnapshot: bulletins.calculationSnapshot,
      generatedAt: bulletins.generatedAt,
      studentSchoolId: students.schoolId,
      parentUserId: parents.userId,
      classTeacherName: users.name,
      classTeacherLastName: users.lastName,
      classTeacherFirstNames: users.firstNames,
    })
    .from(bulletins)
    .innerJoin(students, eq(bulletins.studentId, students.id))
    .leftJoin(parents, eq(students.parentId, parents.id))
    .innerJoin(classes, eq(bulletins.classId, classes.id))
    .leftJoin(teachers, eq(classes.teacherId, teachers.id))
    .leftJoin(users, eq(teachers.userId, users.id))
    .leftJoin(
      schoolClasses,
      and(
        eq(schoolClasses.classId, bulletins.classId),
        eq(schoolClasses.schoolId, students.schoolId),
        eq(schoolClasses.status, 'approved'),
      ),
    )
    .leftJoin(
      schools,
      or(
        eq(classes.schoolId, schools.id),
        eq(schoolClasses.schoolId, schools.id),
      ),
    )
    .innerJoin(academicYears, eq(bulletins.schoolYearId, academicYears.id))
    .innerJoin(schoolTerms, eq(bulletins.termId, schoolTerms.id))
    .leftJoin(
      studentAcademicYearStatuses,
      and(
        eq(studentAcademicYearStatuses.studentId, bulletins.studentId),
        eq(studentAcademicYearStatuses.academicYearId, bulletins.schoolYearId),
      ),
    )
    .where(eq(bulletins.id, bulletinId));

  if (!header) return null;
  if (actor.role !== 'super_admin' && header.classSchoolId == null && header.schoolScopeVersion < 1) return null;

  const schoolHomeroomTeachers = header.classSchoolId == null && header.studentSchoolId != null
    ? await db.select({
      schoolId: classHomeroomAssignments.schoolId,
      classId: classHomeroomAssignments.classId,
      name: users.name,
      lastName: users.lastName,
      firstNames: users.firstNames,
    })
      .from(classHomeroomAssignments)
      .innerJoin(teachers, eq(teachers.id, classHomeroomAssignments.teacherId))
      .innerJoin(users, eq(users.id, teachers.userId))
      .where(and(
        eq(classHomeroomAssignments.schoolId, header.studentSchoolId),
        eq(classHomeroomAssignments.classId, header.classId),
      ))
    : [];
  const classTeacher = resolveBulletinClassTeacher(
    header.classSchoolId,
    header.classId,
    header.studentSchoolId,
    {
      name: header.classTeacherName,
      lastName: header.classTeacherLastName,
      firstNames: header.classTeacherFirstNames,
    },
    schoolHomeroomTeachers,
  );
  const resolvedHeader = { ...header, ...{
    classTeacherName: classTeacher.name,
    classTeacherLastName: classTeacher.lastName,
    classTeacherFirstNames: classTeacher.firstNames,
  } };

  const configuredSchoolCycles = await db.select({
    code: cycles.code,
    isActive: schoolCycles.isActive,
  })
    .from(schoolCycles)
    .innerJoin(cycles, eq(schoolCycles.cycleId, cycles.id))
    .where(eq(schoolCycles.schoolId, header.studentSchoolId));
  const schoolHasLycee = resolveSchoolHasLycee(configuredSchoolCycles);

  const activeClassStudentRows = await getActiveStudentsForClassScope([header.classId], header.studentSchoolId);
  const classStudentCount = activeClassStudentRows.length;

  if (actor.role === 'super_admin') return { ...resolvedHeader, classStudentCount, schoolHasLycee };

  if (actor.role === 'teacher') {
    const authorizedStudentIds = await studentAccess.getAuthorizedStudentIds(actor as any);
    if (authorizedStudentIds.length === 0 || !authorizedStudentIds.includes(header.studentId)) return null;
    return { ...resolvedHeader, classStudentCount, schoolHasLycee };
  }

  if (actor.role === 'school_admin' || actor.role === 'school_accountant') {
    if (actor.schoolId == null || header.studentSchoolId !== actor.schoolId) return null;
    return { ...resolvedHeader, classStudentCount, schoolHasLycee };
  }

  if (actor.role === 'parent') {
    if (actor.id == null || actor.schoolId == null) return null;
    const authorizedStudentIds = await getParentChildStudentIds(actor.id, actor.schoolId);
    if (!isParentAuthorizedForBulletin(actor, header, authorizedStudentIds)) return null;
    return { ...resolvedHeader, classStudentCount, schoolHasLycee };
  }

  return null;
};

export const createDbBulletinPdfDataProvider = (): BulletinPdfDataProvider => ({
  async getById(actor, bulletinId) {
    const header = await loadAuthorizedBulletinHeader(actor, bulletinId);
    if (!header) return null;
    const attendanceSnapshot = getCompleteBulletinAttendanceSnapshot({
      termStartDateSnapshot: header.termStartDateSnapshot,
      termEndDateSnapshot: header.termEndDateSnapshot,
      unjustifiedAbsencesCount: header.unjustifiedAbsencesCount,
      unjustifiedLateArrivalMinutes: header.unjustifiedLateArrivalMinutes,
    });
    const termStartDate = attendanceSnapshot
      ? attendanceSnapshot.termStartDateSnapshot
      : header.termStartDate;
    const termEndDate = attendanceSnapshot
      ? attendanceSnapshot.termEndDateSnapshot
      : header.termEndDate;

    const lines = await db
      .select({
        id: bulletinLines.id,
        bulletinId: bulletinLines.bulletinId,
        subjectId: bulletinLines.subjectId,
        subjectName: bulletinLines.subjectName,
        coefficient: bulletinLines.coefficient,
        average: bulletinLines.average,
        teacherComment: bulletinLines.teacherComment,
        rank: bulletinLines.rank,
      })
      .from(bulletinLines)
      .where(eq(bulletinLines.bulletinId, bulletinId))
      .orderBy(bulletinLines.id);

    const subjectIds = lines.map((line) => line.subjectId).filter((id): id is number => id != null);
    const subjectRecordsById = subjectIds.length > 0
      ? new Map((await db.select({ id: subjects.id, name: subjects.name, code: subjects.code }).from(subjects).where(inArray(subjects.id, subjectIds)))
        .map((row) => [row.id, { name: row.name, code: row.code }] as const))
      : new Map<number, { name: string | null; code: string | null }>();

    const subjectNames = Array.from(new Set(lines.map((line) => String(line.subjectName ?? '').trim()).filter(Boolean)));
    const subjectRecordsByName = subjectNames.length > 0
      ? new Map<string, { id: number; name: string | null; code: string | null; schoolId: number | null }>(
        (await db.select({
          id: subjects.id,
          name: subjects.name,
          code: subjects.code,
          schoolId: subjects.schoolId,
        })
          .from(subjects)
          .where(and(
            inArray(subjects.name, subjectNames),
            header.studentSchoolId == null
              ? sql`${subjects.schoolId} IS NULL`
              : or(sql`${subjects.schoolId} IS NULL`, eq(subjects.schoolId, header.studentSchoolId)),
          )))
          .filter((row) => !!row.name)
          .sort((a, b) => Number(a.schoolId === header.studentSchoolId) - Number(b.schoolId === header.studentSchoolId))
          .map((row) => [String(row.name ?? '').trim(), { id: row.id, name: row.name, code: row.code, schoolId: row.schoolId }] as const),
      )
      : new Map<string, { id: number; name: string | null; code: string | null; schoolId: number | null }>();

    const subjectTeacherMap = await buildSubjectTeacherNameMap(
      header.studentSchoolId ?? header.classSchoolId ?? 0,
      header.classId,
      header.termId,
      header.schoolYearId,
    );

    const subjectTypeNames = header.studentSchoolId == null
      ? new Map<string, SubjectTypeMetadata>()
      : await loadSubjectTypeNames(db, header.studentSchoolId);

    let resolvedLines: BulletinPdfLine[] = lines.map((line) => {
      const resolvedSubject = resolvePdfSubjectDisplayInfo(line, subjectRecordsById, subjectRecordsByName);
      return {
        id: line.id,
        bulletinId: line.bulletinId,
        subjectId: line.subjectId,
        subjectName: resolvedSubject.subjectName,
        subjectCode: resolvedSubject.subjectCode,
        subjectTypeId: subjectTypeNames.get(resolvedSubject.subjectName)?.subjectTypeId ?? null,
        subjectTypeName: subjectTypeNames.get(resolvedSubject.subjectName)?.subjectTypeName ?? null,
        sortOrder: subjectTypeNames.get(resolvedSubject.subjectName)?.sortOrder ?? null,
        coefficient: line.coefficient,
        average: parseNumber(line.average),
        teacherName: (subjectTeacherMap.get(resolvedSubject.subjectName) ?? subjectTeacherMap.get(line.subjectName))?.name ?? null,
        teacherLastName: (subjectTeacherMap.get(resolvedSubject.subjectName) ?? subjectTeacherMap.get(line.subjectName))?.lastName ?? null,
        teacherFirstNames: (subjectTeacherMap.get(resolvedSubject.subjectName) ?? subjectTeacherMap.get(line.subjectName))?.firstNames ?? null,
        teacherComment: line.teacherComment,
        rank: line.rank,
      };
    });

    const snapshotBreakdown = calculateSubjectBreakdownFromCalculationSnapshot(header.calculationSnapshot);
    const breakdownBySubject = snapshotBreakdown
      ? new Map(Object.entries(snapshotBreakdown).map(([subject, breakdown]) => [subject, {
        interrogation: breakdown.interrogation,
        devoir: breakdown.devoir,
        composition: breakdown.composition,
        classAverage: breakdown.classAverage,
      }]))
      : await computeSubjectBreakdown(header.studentId, header.classId, header.termId, header.studentSchoolId, termStartDate ?? null, termEndDate ?? null);
    resolvedLines = resolvedLines.map((line) => {
      const subjectBreakdown = breakdownBySubject.get(line.subjectName) ?? null;
      const classAverage = subjectBreakdown?.classAverage ?? null;
      const composition = subjectBreakdown?.composition ?? null;
      const finalAverage = calculateFinalSubjectAverage(classAverage, composition) ?? line.average;
      return {
        ...line,
        average: finalAverage,
        teacherComment: finalAverage != null ? getGradeAppreciation(finalAverage) : line.teacherComment,
        interrogation: subjectBreakdown?.interrogation ?? null,
        devoir: subjectBreakdown?.devoir ?? null,
        composition,
        classAverage,
      };
    });

    if (resolvedLines.length === 0) {
      const termScopeCondition: SQL = (termStartDate && termEndDate)
        ? sql`(
            ${evaluations.termId} = ${header.termId}
            or (
              ${evaluations.termId} is null
              and ${evaluations.date} >= ${termStartDate}
              and ${evaluations.date} <= ${termEndDate}
            )
          )`
        : sql`${evaluations.termId} = ${header.termId}`;

      const gradeRows = await db
        .select({
          subject: evaluations.subject,
          coefficient: evaluations.coefficient,
          maxScore: evaluations.maxScore,
          score: grades.score,
            type: evaluations.type,
        })
        .from(grades)
        .innerJoin(evaluations, eq(grades.evaluationId, evaluations.id))
        .where(and(
          eq(grades.studentId, header.studentId),
          eq(evaluations.classId, header.classId),
          eq(evaluations.countInBulletin, true),
          termScopeCondition,
        ));

      resolvedLines = buildFallbackLinesFromGrades(gradeRows).map((line) => ({
        ...line,
        bulletinId: bulletinId,
        subjectCode: null,
        subjectTypeId: subjectTypeNames.get(line.subjectName)?.subjectTypeId ?? null,
        subjectTypeName: subjectTypeNames.get(line.subjectName)?.subjectTypeName ?? null,
        sortOrder: subjectTypeNames.get(line.subjectName)?.sortOrder ?? null,
      }));
    }

    const subjectNamesWithoutCode = resolvedLines
      .filter((line) => !line.subjectCode)
      .map((line) => line.subjectName);
    if (subjectNamesWithoutCode.length > 0) {
      const subjectCodeRows = await db
        .select({ name: subjects.name, code: subjects.code })
        .from(subjects)
        .where(and(
          inArray(subjects.name, Array.from(new Set(subjectNamesWithoutCode))),
          header.studentSchoolId == null
            ? sql`${subjects.schoolId} IS NULL`
            : or(sql`${subjects.schoolId} IS NULL`, eq(subjects.schoolId, header.studentSchoolId)),
        ));
      const subjectCodesByName = new Map<string, string | null>();
      for (const row of subjectCodeRows) {
        if (!subjectCodesByName.has(row.name) || row.code) subjectCodesByName.set(row.name, row.code);
      }
      resolvedLines = resolvedLines.map((line) => ({
        ...line,
        subjectCode: line.subjectCode ?? subjectCodesByName.get(line.subjectName) ?? null,
      }));
    }

    const subjectGroups = groupBulletinLinesBySubjectType(resolvedLines);

    const previousTerms = await db
      .select({
        id: schoolTerms.id,
        name: schoolTerms.name,
        periodType: schoolTerms.periodType,
        orderIndex: schoolTerms.orderIndex,
        academicYearId: schoolTerms.academicYearId,
        cycleId: schoolTerms.cycleId,
        startDate: schoolTerms.startDate,
        endDate: schoolTerms.endDate,
      })
      .from(schoolTerms)
      .where(eq(schoolTerms.academicYearId, header.schoolYearId))
      .orderBy(schoolTerms.orderIndex);

    const annualPeriodScope = resolveAnnualPeriodScope(header.termId, previousTerms, header.schoolYearId);
    const historicalBulletins = await db
      .select({
        id: bulletins.id,
        termId: bulletins.termId,
        studentId: bulletins.studentId,
        schoolYearId: bulletins.schoolYearId,
        average: bulletins.average,
        rank: bulletins.rank,
      })
      .from(bulletins)
      .where(and(
        eq(bulletins.studentId, header.studentId),
        eq(bulletins.schoolYearId, header.schoolYearId),
        inArray(bulletins.termId, annualPeriodScope.availablePeriods.map((period) => period.id)),
      ))
      .orderBy(desc(bulletins.id));

    const annualClassStudents = annualPeriodScope.isLastPeriod
      ? await db
        .selectDistinct({ id: bulletins.studentId })
        .from(bulletins)
        .where(and(
          eq(bulletins.classId, header.classId),
          eq(bulletins.schoolYearId, header.schoolYearId),
        ))
      : [];
    const annualBulletins = annualPeriodScope.isLastPeriod
      ? await db
        .select({
          id: bulletins.id,
          studentId: bulletins.studentId,
          schoolYearId: bulletins.schoolYearId,
          termId: bulletins.termId,
          average: bulletins.average,
        })
        .from(bulletins)
        .where(and(
          eq(bulletins.classId, header.classId),
          eq(bulletins.schoolYearId, header.schoolYearId),
          inArray(bulletins.termId, annualPeriodScope.periods.map((period) => period.id)),
        ))
      : [];
    const annualResults = annualPeriodScope.isLastPeriod
      ? calculateAnnualBulletinResults({
        targetStudentId: header.studentId,
        classStudentIds: annualClassStudents.map((student) => student.id),
        periods: annualPeriodScope.periods,
        bulletins: annualBulletins,
      })
      : { annualAverage: null, annualRank: null };

    const [sourceClass] = await db.select({ name: classes.name, progressionCode: classes.progressionCode, levelId: classes.levelId })
      .from(classes)
      .where(eq(classes.id, header.classId));
    const examConfigurations = await db.select({ examType: classExamConfigurations.examType, schoolId: classExamConfigurations.schoolId })
      .from(classExamConfigurations)
      .where(and(
        eq(classExamConfigurations.classId, header.classId),
        header.studentSchoolId == null
          ? sql`${classExamConfigurations.schoolId} IS NULL`
          : or(eq(classExamConfigurations.schoolId, header.studentSchoolId), sql`${classExamConfigurations.schoolId} IS NULL`),
        eq(classExamConfigurations.academicYearId, header.schoolYearId),
        eq(classExamConfigurations.isActive, true),
      ))
    const examConfiguration = selectPreferredClassExamConfiguration(examConfigurations, header.studentSchoolId)[0];
    const examType = examConfiguration && isExamType(examConfiguration.examType)
      ? examConfiguration.examType
      : null;
    const [examResult] = examType
      ? await db.select({ resultStatus: examResults.resultStatus, mention: examResults.mention })
        .from(examResults)
        .where(and(
          eq(examResults.studentId, header.studentId),
          eq(examResults.academicYearId, header.schoolYearId),
          eq(examResults.examType, examType),
        ))
      : [];
    const examDecision = examType && examResult && isExamResultStatus(examResult.resultStatus)
      ? resolveExamPromotionDecision({ examType, resultStatus: examResult.resultStatus as ExamResultStatus })
      : examType
        ? null
        : undefined;
    const sourceCode = examType ? null : sourceClass?.progressionCode || normalizeClassProgressionCode(sourceClass?.name);
    const [globalProgression] = sourceCode
      ? await db.select({ targetCode: classProgressions.targetCode })
        .from(classProgressions)
        .where(and(eq(classProgressions.sourceCode, sourceCode), eq(classProgressions.isActive, true)))
      : [];

    const yearRows = await db.select({ id: academicYears.id, name: academicYears.name })
      .from(academicYears);
    const currentYear = yearRows.find((year) => year.id === header.schoolYearId);
    const currentStartMatch = String(currentYear?.name ?? '').match(/^(\d{4})-/);
    const currentStart = currentStartMatch ? Number(currentStartMatch[1]) : null;
    const nextYear = currentStart != null
      ? yearRows.find((year) => String(year.name).startsWith(String(currentStart + 1)))
      : null;
    const targetAcademicYearId = nextYear?.id ?? header.schoolYearId;
    const targetCandidates = globalProgression
      ? await db.select({ name: classes.name, progressionCode: classes.progressionCode })
        .from(classes)
        .where(and(
          eq(classes.academicYearId, targetAcademicYearId),
          sql`${classes.schoolId} IS NULL`,
        ))
      : [];
    const nextClass = targetCandidates.find((candidate) => (
      (candidate.progressionCode || normalizeClassProgressionCode(candidate.name)) === globalProgression?.targetCode
    ));

    let resolvedNextClass: { name: string } | undefined = nextClass ? { name: nextClass.name } : undefined;
    if (!examType && !resolvedNextClass && header.studentSchoolId != null) {
      const [legacySuccession] = await db.select({ targetClassId: classSuccessions.targetClassId })
        .from(classSuccessions)
        .where(and(
          eq(classSuccessions.schoolId, header.studentSchoolId),
          eq(classSuccessions.academicYearId, header.schoolYearId),
          eq(classSuccessions.sourceClassId, header.classId),
        ));
      if (legacySuccession) {
        [resolvedNextClass] = await db.select({ name: classes.name }).from(classes).where(eq(classes.id, legacySuccession.targetClassId));
      }
    }
    const promotionDecision = examType
      ? examDecision ?? null
      : resolvePromotionDecision({
        isLastPeriod: annualPeriodScope.isLastPeriod,
        annualAverage: annualResults.annualAverage,
        promotionThreshold: header.promotionThreshold,
        studentGender: header.studentGender,
        nextClassName: resolvedNextClass?.name,
      });

    const previousPeriodSummaries = resolvePreviousPeriodSummaries({
      currentTermId: header.termId,
      studentId: header.studentId,
      schoolYearId: header.schoolYearId,
      terms: previousTerms,
      bulletins: historicalBulletins,
    });

    let classAverageSummary: ClassAverageSummary = {
      highest: parseNumber(header.classHighestAverage),
      lowest: parseNumber(header.classLowestAverage),
      average: parseNumber(header.classAverage),
    };

    if (header.generationId != null) {
      const [generation] = await db
        .select({ generationType: bulletinGenerations.generationType, status: bulletinGenerations.status })
        .from(bulletinGenerations)
        .where(eq(bulletinGenerations.id, header.generationId));

      if (generation?.generationType === 'class' && generation.status === 'completed' && classAverageSummary.highest == null && classAverageSummary.lowest == null && classAverageSummary.average == null) {
        const classBulletinRows = await db
          .select({ average: bulletins.average })
          .from(bulletins)
          .innerJoin(bulletinGenerations, eq(bulletins.generationId, bulletinGenerations.id))
          .where(and(
            eq(bulletins.classId, header.classId),
            eq(bulletins.schoolYearId, header.schoolYearId),
            eq(bulletins.termId, header.termId),
            eq(bulletins.generationId, header.generationId),
            eq(bulletinGenerations.generationType, 'class'),
            eq(bulletinGenerations.status, 'completed'),
            sql`${bulletins.average} is not null`,
          ));
        classAverageSummary = calculateClassAverageSummary(classBulletinRows.map((row) => row.average));
      }
    }

    let absencesCount = attendanceSnapshot?.unjustifiedAbsencesCount ?? 0;
    let lateMinutesTotal = attendanceSnapshot?.unjustifiedLateArrivalMinutes ?? 0;
    if (!attendanceSnapshot && termStartDate && termEndDate) {
      const absenceRows = await db
        .select({ count: sql<number>`count(distinct ${absences.id})::int` })
        .from(absences)
        .where(
          and(
            eq(absences.studentId, header.studentId),
            eq(absences.classId, header.classId),
            header.attendanceSchoolId != null ? eq(absences.schoolId, header.attendanceSchoolId) : sql`false`,
            sql`${absences.date} >= ${termStartDate}`,
            sql`${absences.date} <= ${termEndDate}`,
            unjustifiedAbsenceCondition(),
          ),
        );
      absencesCount = Number(absenceRows[0]?.count ?? 0);
      const lateRows = await db
        .select({ total: sql<number>`coalesce(sum(${lateArrivals.lateMinutes}), 0)::int` })
        .from(lateArrivals)
        .where(and(
          eq(lateArrivals.studentId, header.studentId),
          eq(lateArrivals.classId, header.classId),
          header.attendanceSchoolId != null ? eq(lateArrivals.schoolId, header.attendanceSchoolId) : sql`false`,
          sql`${lateArrivals.date} >= ${termStartDate}`,
          sql`${lateArrivals.date} <= ${termEndDate}`,
          unjustifiedLateArrivalCondition(),
        ));
      lateMinutesTotal = Number(lateRows[0]?.total ?? 0);
    }

    return {
      id: header.id,
      schoolId: header.studentSchoolId,
      studentId: header.studentId,
      studentName: `${header.studentLastName} ${header.studentFirstName}`.trim(),
      studentMatricule: header.studentMatricule,
      studentGender: header.studentGender,
      studentStatus: header.studentStatus,
      classId: header.classId,
      className: header.className,
      classTeacherName: header.classTeacherName,
      classTeacherLastName: header.classTeacherLastName,
      classTeacherFirstNames: header.classTeacherFirstNames,
      classStudentCount: header.classStudentCount,
      schoolName: header.schoolName,
      principalName: header.principalName,
      principalGender: header.principalGender,
      schoolHasLycee: header.schoolHasLycee,
      school: header.school ? { ...header.school, logoPath: header.school.logoPath ?? null, logo: null } : { name: header.schoolName },
      schoolYearId: header.schoolYearId,
      schoolYearName: header.schoolYearName,
      termId: header.termId,
      termName: header.termName,
      termStartDate,
      termEndDate,
      average: parseNumber(header.average),
      totalPoints: parseNumber(header.totalPoints) ?? 0,
      totalCoefficients: parseNumber(header.totalCoefficients) ?? 0,
      rank: header.rank,
      annualAverage: annualResults.annualAverage,
      annualRank: annualResults.annualRank,
      promotionThreshold: header.promotionThreshold == null ? null : Number(header.promotionThreshold),
      promotionDecision,
      examMention: examResult?.resultStatus === 'ADMITTED' ? examResult.mention : null,
      mention: header.mention,
      appreciation: header.appreciation,
      absences: absencesCount,
      retards: lateMinutesTotal,
      classHighestAverage: classAverageSummary.highest,
      classLowestAverage: classAverageSummary.lowest,
      classAverage: classAverageSummary.average,
      generatedAt: header.generatedAt ? header.generatedAt.toISOString() : null,
      lines: resolvedLines,
      subjectGroups,
      previousPeriodSummaries,
    };
  },
});

const drawText = (
  page: any,
  text: string,
  x: number,
  y: number,
  size: number,
  color: any,
  font: any,
) => {
  const safeText = sanitizePdfText(text);
  page.drawText(safeText, {
    x,
    y,
    size,
    color,
    font,
  });
};

const getFrenchLevelTokenWidth = (token: string, size: number, font: any): number => {
  const levelToken = getFrenchLevelTokenDetails(token);
  if (!levelToken) return font.widthOfTextAtSize(token, size);

  return font.widthOfTextAtSize(levelToken.main, size)
    + Math.max(1, size * 0.12)
    + font.widthOfTextAtSize(levelToken.suffix, levelToken.suffixSize);
};

const drawFrenchLevelToken = (
  page: any,
  token: string,
  x: number,
  y: number,
  size: number,
  color: any,
  font: any,
) => {
  const levelToken = getFrenchLevelTokenDetails(token);
  if (!levelToken) {
    drawText(page, token, x, y, size, color, font);
    return font.widthOfTextAtSize(token, size);
  }

  const mainText = levelToken.main;
  const suffixText = levelToken.suffix;
  const mainWidth = font.widthOfTextAtSize(mainText, size);
  const suffixWidth = font.widthOfTextAtSize(suffixText, levelToken.suffixSize);
  const gap = Math.max(1, size * 0.12);

  drawText(page, mainText, x, y, size, color, font);
  drawText(page, suffixText, x + mainWidth + gap, y + levelToken.suffixRise, levelToken.suffixSize, color, font);

  return mainWidth + gap + suffixWidth;
};

const drawPromotionDecisionText = (
  page: any,
  decisionText: string,
  x: number,
  y: number,
  size: number,
  color: any,
  font: any,
): number => {
  const trimmed = decisionText.trim();
  const words = trimmed.split(/\s+/).filter(Boolean);
  let cursorX = x;
  let totalWidth = 0;

  words.forEach((word, index) => {
    if (index > 0) {
      cursorX += font.widthOfTextAtSize(' ', size);
    }

    const upperWord = formatPromotionDecisionForPdf(word);
    const tokenWidth = getFrenchLevelTokenDetails(word)
      ? drawFrenchLevelToken(page, word, cursorX, y, size, color, font)
      : (() => {
        const upperText = upperWord.toLocaleUpperCase('fr-FR');
        drawText(page, upperText, cursorX, y, size, color, font);
        return font.widthOfTextAtSize(upperText, size);
      })();

    cursorX += tokenWidth;
    totalWidth = cursorX - x;
  });

  return totalWidth;
};

export const computeWrappedTextLines = (
  value: string,
  maxWidth: number,
  font: any,
  size: number,
  maxLines = 2,
): { lines: string[]; width: number } => {
  const rawValue = sanitizePdfText(value ?? '-');
  const normalized = rawValue.trim() ? rawValue : '-';
  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return { lines: ['-'], width: font.widthOfTextAtSize('-', size) };
  }

  const lines: string[] = [];
  let current = '';

  const pushCurrent = () => {
    if (current.trim()) {
      lines.push(current.trim());
    }
    current = '';
  };

  for (const word of words) {
    if (font.widthOfTextAtSize(word, size) > maxWidth && !current) {
      let fragment = '';
      for (const character of word) {
        const candidate = `${fragment}${character}`;
        if (font.widthOfTextAtSize(candidate, size) > maxWidth && fragment) {
          lines.push(fragment);
          fragment = character;
        } else {
          fragment = candidate;
        }
      }
      current = fragment;
      continue;
    }

    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
    } else if (current) {
      pushCurrent();
      const nextCandidate = word;
      if (font.widthOfTextAtSize(nextCandidate, size) <= maxWidth) {
        current = nextCandidate;
      } else {
        let fragment = '';
        for (const character of word) {
          const candidateChar = `${fragment}${character}`;
          if (font.widthOfTextAtSize(candidateChar, size) > maxWidth && fragment) {
            lines.push(fragment);
            fragment = character;
          } else {
            fragment = candidateChar;
          }
        }
        current = fragment;
      }
    } else {
      current = word;
    }
  }

  if (current.trim()) {
    lines.push(current.trim());
  }

  const clampedLines = lines.slice(0, maxLines).length > 0 ? lines.slice(0, maxLines) : ['-'];
  const lineWidth = clampedLines.reduce((maxValue, line) => Math.max(maxValue, font.widthOfTextAtSize(line, size)), 0);
  return { lines: clampedLines, width: lineWidth };
};

export interface CenteredWrappedTextLineLayout {
  text: string;
  x: number;
  y: number;
  width: number;
}

export const computeCenteredWrappedTextLayout = (
  value: string,
  centerX: number,
  firstBaselineY: number,
  maxWidth: number,
  font: any,
  size: number,
  maxLines = Number.MAX_SAFE_INTEGER,
): CenteredWrappedTextLineLayout[] => {
  const { lines } = computeWrappedTextLines(value, maxWidth, font, size, maxLines);
  const lineSpacing = size + 2;
  return lines.map((line, index) => {
    const width = font.widthOfTextAtSize(sanitizePdfText(line), size);
    return {
      text: line,
      x: centerX - width / 2,
      y: firstBaselineY - index * lineSpacing,
      width,
    };
  });
};

export const resolveSchoolHeaderFollowingTextPositions = (
  districtLineCount: number,
  schoolNameLineCount: number,
  basePositions: { districtY: number; schoolNameY: number; coordinatesY: number; emailY: number },
  districtLineSpacing = 12,
  schoolNameLineSpacing = 13,
  minimumGap = 12,
): { schoolNameY: number; coordinatesY: number; emailY: number } => {
  const districtLastY = districtLineCount > 0
    ? basePositions.districtY - (districtLineCount - 1) * districtLineSpacing
    : null;
  const schoolNameY = districtLastY == null
    ? basePositions.schoolNameY
    : Math.min(basePositions.schoolNameY, districtLastY - minimumGap);
  const schoolNameLastY = schoolNameY - Math.max(0, schoolNameLineCount - 1) * schoolNameLineSpacing;
  const coordinatesY = districtLastY == null
    ? basePositions.coordinatesY
    : Math.min(basePositions.coordinatesY, schoolNameLastY - minimumGap);
  const downstreamOffset = coordinatesY - basePositions.coordinatesY;

  return {
    schoolNameY,
    coordinatesY,
    emailY: basePositions.emailY + downstreamOffset,
  };
};

export const computeSchoolLogoRenderMetrics = (
  imageWidth: number,
  imageHeight: number,
  targetWidth: number,
  centerX = 0,
  centerY = 0,
  targetHeight?: number,
) => {
  const safeTargetWidth = Math.max(1, Number.isFinite(targetWidth) ? targetWidth : 44);
  const safeTargetHeight = Number.isFinite(targetHeight) ? Math.max(1, targetHeight) : safeTargetWidth;
  const width = Math.max(1, Number.isFinite(imageWidth) ? imageWidth : 1);
  const height = Math.max(1, Number.isFinite(imageHeight) ? imageHeight : 1);
  const scale = Math.min(safeTargetWidth / width, safeTargetHeight / height);
  const drawWidth = width * scale;
  const drawHeight = height * scale;
  const x = centerX - drawWidth / 2;
  const y = centerY - drawHeight / 2;

  return {
    targetWidth: safeTargetWidth,
    targetHeight: safeTargetHeight,
    scale,
    drawWidth,
    drawHeight,
    x,
    y,
  };
};

export interface HeaderParagraphLineLayout {
  text: string;
  words: string[];
  wordSpacing: number;
  justify: boolean;
  width: number;
}

export const computeHeaderParagraphLayout = (
  value: string,
  maxWidth: number,
  font: any,
  size: number,
): HeaderParagraphLineLayout[] => {
  const rawValue = String(value ?? '');
  const createLine = (lineText: string): HeaderParagraphLineLayout => {
    const text = sanitizePdfText(lineText).replace(/\s+/g, ' ').trim();
    const words = text.split(/\s+/).filter(Boolean);
    return {
      text,
      words,
      wordSpacing: words.length > 1 ? font.widthOfTextAtSize(' ', size) : 0,
      justify: false,
      width: font.widthOfTextAtSize(text, size),
    };
  };

  const normalizedValue = sanitizePdfText(rawValue).replace(/\s+/g, ' ').trim();
  if (!normalizedValue) {
    return [
      { text: '', words: [], wordSpacing: 0, justify: false, width: 0 },
      { text: '', words: [], wordSpacing: 0, justify: false, width: 0 },
    ];
  }

  const explicitSegments = normalizedValue
    .split('|')
    .map((segment) => segment.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  if (explicitSegments.length > 1) {
    const [first, ...rest] = explicitSegments;
    const lines = [createLine(first), createLine(rest.join(' '))].filter((line) => line.text.length > 0);
    return lines.length > 0 ? lines : [
      { text: normalizedValue, words: normalizedValue.split(/\s+/).filter(Boolean), wordSpacing: 0, justify: false, width: font.widthOfTextAtSize(normalizedValue, size) },
    ];
  }

  const words = normalizedValue.split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [
      { text: '', words: [], wordSpacing: 0, justify: false, width: 0 },
      { text: '', words: [], wordSpacing: 0, justify: false, width: 0 },
    ];
  }

  if (words.length === 1) {
    return [createLine(words[0])];
  }

  let bestLeftWords: string[] = [];
  let bestRightWords: string[] = [];
  let bestScore = Number.POSITIVE_INFINITY;

  for (let cut = 1; cut < words.length; cut += 1) {
    const leftWords = words.slice(0, cut);
    const rightWords = words.slice(cut);
    const leftText = leftWords.join(' ');
    const rightText = rightWords.join(' ');

    const leftWidth = font.widthOfTextAtSize(leftText, size);
    const rightWidth = font.widthOfTextAtSize(rightText, size);
    if (leftWidth > maxWidth || rightWidth > maxWidth) continue;

    const widthGap = Math.abs((leftWidth + rightWidth) - maxWidth);
    const balancePenalty = Math.abs(leftWidth - rightWidth);
    const score = widthGap + balancePenalty * 0.1;

    if (score < bestScore) {
      bestLeftWords = leftWords;
      bestRightWords = rightWords;
      bestScore = score;
    }
  }

  if (bestLeftWords.length > 0 && bestRightWords.length > 0) {
    return [createLine(bestLeftWords.join(' ')), createLine(bestRightWords.join(' '))];
  }

  const midpoint = Math.ceil(words.length / 2);
  const fallbackLeftWords = words.slice(0, midpoint);
  const fallbackRightWords = words.slice(midpoint);
  return [
    createLine(fallbackLeftWords.join(' ')),
    createLine(fallbackRightWords.join(' ')),
  ].filter((line) => line.text.length > 0);
};

export interface HeaderParagraphRenderLineLayout {
  text: string;
  x: number;
  width: number;
  gapBefore: number;
}

export const computeHeaderParagraphRenderLayout = (
  value: string,
  x: number,
  maxWidth: number,
  font: any,
  size: number,
  explicitLineGap = size + 11,
): HeaderParagraphRenderLineLayout[] => {
  const normalizedValue = sanitizePdfText(String(value ?? '')).replace(/\s+/g, ' ').trim();
  if (!normalizedValue) return [];

  const wrapSegment = (segment: string): string[] => {
    const words = segment.split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let current = '';

    for (const word of words) {
      if (font.widthOfTextAtSize(word, size) > maxWidth) {
        if (current) {
          lines.push(current);
          current = '';
        }
        let fragment = '';
        for (const character of word) {
          const candidate = `${fragment}${character}`;
          if (font.widthOfTextAtSize(candidate, size) > maxWidth && fragment) {
            lines.push(fragment);
            fragment = character;
          } else {
            fragment = candidate;
          }
        }
        current = fragment;
        continue;
      }

      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
    return lines;
  };

  const createRenderLine = (text: string, gapBefore: number): HeaderParagraphRenderLineLayout => {
    const width = font.widthOfTextAtSize(text, size);
    return {
      text,
      x: x + (maxWidth - width) / 2,
      width,
      gapBefore,
    };
  };

  const segments = normalizedValue.split('|').map((segment) => segment.trim()).filter(Boolean);
  const lines: HeaderParagraphRenderLineLayout[] = [];
  segments.forEach((segment, segmentIndex) => {
    const wrappedLines = wrapSegment(segment);
    wrappedLines.forEach((text, lineIndex) => {
      lines.push(createRenderLine(
        text,
        lines.length === 0
          ? 0
          : lineIndex === 0 && segmentIndex > 0
            ? explicitLineGap
            : size + 1,
      ));
    });
  });
  return lines;
};

export const resolveBulletinHeaderFrame = (
  pageHeight: number,
  frameWidth: number,
  studentHeaderOffsetY: number,
  heightIncrease = 10,
): { top: number; bottom: number; width: number; height: number } => {
  const top = pageHeight - 18 + 8;
  const originalBottom = pageHeight - 148 - 25 - studentHeaderOffsetY + 2;
  const bottom = originalBottom - heightIncrease;
  return { top, bottom, width: frameWidth, height: top - bottom };
};

export const resolveSchoolHeaderEmailBounds = (margin: number): { left: number; right: number; width: number } => ({
  left: margin + 13,
  right: margin + 178,
  width: 165,
});

export const fitHeaderEmailToBounds = (
  value: string,
  font: any,
  bounds: { left: number; right: number },
  centerX: number,
  initialFontSize = 7,
): { text: string; x: number; fontSize: number; textWidth: number; availableWidth: number } => {
  const text = sanitizePdfText(value);
  const availableWidth = Math.max(0, bounds.right - bounds.left);
  let fontSize = initialFontSize;
  let textWidth = font.widthOfTextAtSize(text, fontSize);

  while (textWidth > availableWidth && fontSize > 0) {
    fontSize *= availableWidth / textWidth;
    textWidth = font.widthOfTextAtSize(text, fontSize);
  }

  const x = Math.max(bounds.left, Math.min(centerX - textWidth / 2, bounds.right - textWidth));
  return { text, x, fontSize, textWidth, availableWidth };
};

export const fitHeaderParagraphFontSize = (
  value: string,
  maxWidth: number,
  font: any,
  initialSize: number,
  minSize: number,
): number => {
  let size = initialSize;
  while (size >= minSize) {
    const lines = computeHeaderParagraphLayout(value, maxWidth, font, size);
    if (lines.every((line) => line.width <= maxWidth)) {
      return size;
    }
    if (size === minSize) {
      break;
    }
    size -= 0.2;
  }

  return minSize;
};

export const createBulletinPdfDocument = async (
  data: BulletinPdfData,
  templateOverrides?: Partial<BulletinPdfTemplate>,
  renderOptions?: {
    readonly archivedRenderAssets?: {
      readonly fonts?: {
        readonly regular: Uint8Array;
        readonly bold: Uint8Array;
        readonly boldItalic: Uint8Array;
      };
      readonly logo: {
        readonly bytes: Uint8Array;
        readonly mediaType: 'image/png' | 'image/jpeg';
      } | null;
    };
    readonly officialMark?: {
      readonly qrPngBytes: Uint8Array;
      readonly officialNumber: string;
      readonly copyLabel: 'DUPLICATA' | null;
    };
    readonly creationDate?: Date;
  },
): Promise<Uint8Array> => {
  const template: BulletinPdfTemplate = {
    ...DEFAULT_TEMPLATE,
    ...templateOverrides,
    labels: {
      ...DEFAULT_TEMPLATE.labels,
      ...(templateOverrides?.labels || {}),
    },
  };

  const black = rgb(0, 0, 0);
  const primary = black;
  const secondary = black;
  const text = black;
  const muted = black;

  const pdf = await PDFDocument.create();
  const pageSize: [number, number] = [595.28, 841.89];
  const margin = 16;

  let fontRegular: PDFFont;
  let fontBold: PDFFont;
  let fontBoldItalic: PDFFont;
  if (renderOptions?.archivedRenderAssets?.fonts) {
    const fontSelection = resolveOfficialBulletinFontResources(
      renderOptions.archivedRenderAssets.fonts,
    );
    if (fontSelection.kind === 'standard') {
      fontRegular = await pdf.embedFont(fontSelection.fonts.regular);
      fontBold = await pdf.embedFont(fontSelection.fonts.bold);
      fontBoldItalic = await pdf.embedFont(fontSelection.fonts.boldItalic);
    } else {
      pdf.registerFontkit(fontkit);
      fontRegular = await pdf.embedFont(fontSelection.bytes.regular);
      fontBold = await pdf.embedFont(fontSelection.bytes.bold);
      fontBoldItalic = await pdf.embedFont(fontSelection.bytes.boldItalic);
    }
  } else if (renderOptions?.archivedRenderAssets) {
    // The historical generator falls back to these base fonts when custom-font embedding is unavailable.
    fontRegular = await pdf.embedFont(StandardFonts.TimesRoman);
    fontBold = await pdf.embedFont(StandardFonts.TimesRomanBold);
    fontBoldItalic = await pdf.embedFont(StandardFonts.TimesRomanBoldItalic);
  } else {
    const fonts = await loadPdfFonts(pdf);
    fontRegular = fonts.regular;
    fontBold = fonts.bold;
    fontBoldItalic = fonts.boldItalic;
  }
  let logo: any = null;
  let resolvedLogoPath: string | null = null;
  const logoPath = data.school?.logoPath?.trim();
  if (renderOptions?.archivedRenderAssets) {
    const archivedLogo = renderOptions.archivedRenderAssets.logo;
    if (archivedLogo) {
      logo = archivedLogo.mediaType === 'image/png'
        ? await pdf.embedPng(archivedLogo.bytes)
        : await pdf.embedJpg(archivedLogo.bytes);
    }
  } else if (logoPath) {
    try {
      const normalizedLogoPath = logoPath.replace(/\\/g, '/');
      const logoExtension = path.extname(normalizedLogoPath).toLowerCase();
      const isSupportedType = ['.png', '.jpg', '.jpeg'].includes(logoExtension);
      if (!isSupportedType) throw new Error(`Unsupported school logo path: ${normalizedLogoPath}`);

      const logoBytes = await readStoredFile('school-logos', normalizedLogoPath);
      if (!logoBytes) throw new Error(`School logo file not found: ${normalizedLogoPath}`);
      logo = logoExtension === '.png'
        ? await pdf.embedPng(new Uint8Array(logoBytes))
        : await pdf.embedJpg(new Uint8Array(logoBytes));

      console.info('[bulletinPdf] LOGO_EMBEDDED_AND_DRAWN', {
        rawLogoPath: normalizedLogoPath,
        extension: logoExtension,
        width: logo.width,
        height: logo.height,
        size: logoBytes.length,
      });
    } catch (err) {
      console.warn('[bulletinPdf] school logo load failed', {
        rawLogoPath: logoPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const school = data.school ?? { name: data.schoolName };
  const white = rgb(1, 1, 1);
  const lightBorder = hexToRgb('#cbd5e1');
  const tableBorder = rgb(0, 0, 0);
  const tableBorderWidth = 1.0;
  const softBackground = hexToRgb('#f8fafc');
  const tableX = margin;
  const tableWidth = pageSize[0] - margin * 2;
  const notationColumnWidth = 30;
  const compoColumnWidth = 37;
  const noteCoefColumnWidth = 39;
  const signatureColumnWidth = 66;
  const appreciationColumnWidth = 54;
  const professorColumnWidth = tableWidth - (86 + notationColumnWidth * 6 + compoColumnWidth + noteCoefColumnWidth + appreciationColumnWidth + signatureColumnWidth);
  const columns = [
    { label: 'Matières', width: 86 },
    { label: 'Moy. interro', width: notationColumnWidth },
    { label: 'Devoir', width: notationColumnWidth },
    { label: 'Moy. Clas', width: notationColumnWidth },
    { label: 'Compo.', width: compoColumnWidth },
    { label: BULLETIN_FINAL_AVERAGE_LABEL, width: notationColumnWidth },
    { label: 'Coef.', width: notationColumnWidth },
    { label: 'Note coef.', width: noteCoefColumnWidth },
    { label: 'Rang', width: notationColumnWidth },
    { label: 'Professeur', width: professorColumnWidth },
    { label: 'Appréciation', width: appreciationColumnWidth },
    { label: 'Signature', width: signatureColumnWidth },
  ];

  // Define multi-line headers for better space usage
  const headerLines = [
    ['Matières'],
    ['Inter.'],
    ['Dev.'],
    ['Moy.', 'Clas'],
    ['Compo.'],
    ['Note', '/20'],
    ['Coef.'],
    ['Note', 'coef.'],
    ['Rang'],
    ['Professeur'],
    ['Appréciation'],
    ['Signature'],
  ];

  const wrapText = (value: string, maxWidth: number, font: any, size: number): string[] => computeWrappedTextLines(value, maxWidth, font, size, Number.MAX_SAFE_INTEGER).lines;

  const fitSubjectCellLayout = (value: string, maxWidth: number, initialSize = 7.5, minSize = 5.5, activeFont = fontBold): { lines: string[]; size: number } => {
    const normalizedValue = sanitizePdfText(value ?? '-').trim() || '-';
    const words = normalizedValue.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      return { lines: ['-'], size: initialSize };
    }

    const buildWordWrappedLines = (size: number): string[] => {
      const lines: string[] = [];
      let current = '';

      const pushCurrent = () => {
        if (current.trim()) {
          lines.push(current.trim());
        }
        current = '';
      };

      for (const word of words) {
        const candidate = current ? `${current} ${word}` : word;
        if (activeFont.widthOfTextAtSize(candidate, size) <= maxWidth) {
          current = candidate;
          continue;
        }

        if (current) {
          pushCurrent();
        }

        if (activeFont.widthOfTextAtSize(word, size) <= maxWidth) {
          current = word;
          continue;
        }

        let fragment = '';
        for (const character of word) {
          const fragmentCandidate = `${fragment}${character}`;
          if (activeFont.widthOfTextAtSize(fragmentCandidate, size) <= maxWidth || fragment.length === 0) {
            fragment = fragmentCandidate;
          } else {
            lines.push(fragment);
            fragment = character;
          }
        }
        current = fragment;
      }

      if (current.trim()) {
        lines.push(current.trim());
      }

      return lines.length > 0 ? lines : ['-'];
    };

    for (let size = initialSize; size >= minSize; size -= 0.2) {
      const candidateLines = buildWordWrappedLines(size);
      if (candidateLines.length <= 2 && candidateLines.every((line) => activeFont.widthOfTextAtSize(line, size) <= maxWidth)) {
        return { lines: candidateLines, size };
      }
    }

    const fallbackLines = buildWordWrappedLines(minSize);
    return {
      lines: fallbackLines.slice(0, 2),
      size: minSize,
    };
  };

  const drawWrappedText = (page: any, value: string, x: number, y: number, maxWidth: number, size: number, color: any, font: any, maxLines = 2) => {
    const lines = computeWrappedTextLines(value, maxWidth, font, size, maxLines).lines;
    lines.forEach((line, index) => drawText(page, line, x, y - index * (size + 2), size, color, font));
  };

  const drawCenteredWrappedText = (page: any, value: string, centerX: number, y: number, maxWidth: number, size: number, color: any, font: any, maxLines = 2) => {
    const lines = computeWrappedTextLines(value, maxWidth, font, size, maxLines).lines;
    lines.forEach((line, index) => {
      const lineWidth = font.widthOfTextAtSize(sanitizePdfText(line), size);
      drawText(page, line, centerX - lineWidth / 2, y - index * (size + 2), size, color, font);
    });
  };

  const drawCenteredSingleLine = (page: any, value: string, centerX: number, y: number, maxWidth: number, initialSize: number, minSize: number, color: any, font: any) => {
    let size = initialSize;
    const safeValue = sanitizePdfText(value);
    while (size > minSize && font.widthOfTextAtSize(safeValue, size) > maxWidth) {
      size -= 0.2;
    }
    if (font.widthOfTextAtSize(safeValue, size) <= maxWidth) {
      drawText(page, value, centerX - font.widthOfTextAtSize(safeValue, size) / 2, y, size, color, font);
      return;
    }
    drawCenteredWrappedText(page, value, centerX, y, maxWidth, minSize, color, font, 2);
  };

  const getVisualFontBounds = (font: any, size: number): { ascent: number; descent: number } => {
    const ascent = font.heightAtSize(size, { descender: false });
    const fullHeight = font.heightAtSize(size);
    return { ascent, descent: Math.max(0, fullHeight - ascent) };
  };

  const getCenteredBaseline = (cellCenterY: number, font: any, size: number): number => {
    const { ascent, descent } = getVisualFontBounds(font, size);
    return cellCenterY - (ascent - descent) / 2;
  };

  const getCenteredBlockFirstBaseline = (cellCenterY: number, font: any, size: number, lineSpacing: number, lineCount: number): number => {
    const { ascent, descent } = getVisualFontBounds(font, size);
    const totalInterline = Math.max(0, lineCount - 1) * lineSpacing;
    return cellCenterY - (ascent - descent - totalInterline) / 2;
  };

  const drawCenteredCellValue = (page: any, value: string, columnX: number, columnWidth: number, cellTopY: number, cellBottomY: number, size: number, color: any, font: any) => {
    const safeValue = sanitizePdfText(value);
    const textWidth = font.widthOfTextAtSize(safeValue, size);
    const textX = columnX + (columnWidth - textWidth) / 2;
    const cellCenterY = (cellTopY + cellBottomY) / 2;
    const textY = getCenteredBaseline(cellCenterY, font, size) - 0.5 - 0.4;
    drawText(page, value, textX, textY, size, color, font);
  };

  const drawCenteredRankValue = (page: any, value: string, columnX: number, columnWidth: number, cellTopY: number, cellBottomY: number, size: number, color: any, font: any) => {
    const rankLabel = formatGeneralRankLabel(value);
    if (rankLabel === '-') {
      drawCenteredCellValue(page, value, columnX, columnWidth, cellTopY, cellBottomY, size, color, font);
      return;
    }

    const suffix = rankLabel.endsWith('er') ? 'er' : 'ème';
    const mainText = rankLabel.slice(0, -suffix.length);
    const suffixSize = size * 0.65;
    const mainWidth = font.widthOfTextAtSize(mainText, size);
    const suffixWidth = font.widthOfTextAtSize(suffix, suffixSize);
    const suffixGap = 1;
    const totalWidth = mainWidth + suffixGap + suffixWidth;
    const textX = columnX + (columnWidth - totalWidth) / 2;
    const mainBounds = getVisualFontBounds(font, size);
    const suffixBounds = getVisualFontBounds(font, suffixSize);
    const suffixRise = mainBounds.ascent * 0.55;
    const cellCenterY = (cellTopY + cellBottomY) / 2;
    const visualTop = Math.max(mainBounds.ascent, suffixRise + suffixBounds.ascent);
    const visualBottom = Math.min(-mainBounds.descent, suffixRise - suffixBounds.descent);
    const mainY = cellCenterY - (visualTop + visualBottom) / 2 - 0.5 - 0.4;
    drawText(page, mainText, textX, mainY, size, color, font);
    drawText(page, suffix, textX + mainWidth + suffixGap, mainY + suffixRise, suffixSize, color, font);
  };

  const drawCenteredFittedCellText = (page: any, value: string, columnX: number, columnWidth: number, cellTopY: number, cellBottomY: number, initialSize: number, color: any, font: any) => {
    const cellPadding = 7;
    const maxWidth = columnWidth - cellPadding * 2;
    let size = initialSize;
    let lines = computeWrappedTextLines(value, maxWidth, font, size, 2).lines;
    while (size > 5.5 && lines.some((line) => font.widthOfTextAtSize(sanitizePdfText(line), size) > maxWidth)) {
      size = Math.max(5.5, size - 0.2);
      lines = computeWrappedTextLines(value, maxWidth, font, size, 2).lines;
    }

    const lineSpacing = size + 2;
    const cellCenterY = (cellTopY + cellBottomY) / 2;
    const firstBaselineY = getCenteredBlockFirstBaseline(cellCenterY, font, size, lineSpacing, lines.length);
    lines.forEach((line, index) => {
      const textWidth = font.widthOfTextAtSize(sanitizePdfText(line), size);
      const textX = columnX + (columnWidth - textWidth) / 2;
      const textY = firstBaselineY - index * lineSpacing - 0.5 - 0.4;
      drawText(page, line, textX, textY, size, color, font);
    });
  };

  const drawHeaderParagraph = (page: any, value: string, x: number, y: number, maxWidth: number, initialSize: number, minSize: number, color: any, font: any, lineSpacing = initialSize + 11, fitToWidth = true, align: 'center' | 'left' = 'center') => {
    const size = fitToWidth ? fitHeaderParagraphFontSize(value, maxWidth, font, initialSize, minSize) : initialSize;
    const lines = computeHeaderParagraphRenderLayout(value, x, maxWidth, font, size, lineSpacing);
    let lineY = y;
    lines.forEach((line, lineIndex) => {
      if (lineIndex > 0) lineY -= line.gapBefore;
      drawText(page, line.text, align === 'left' ? x : line.x, lineY, size, color, font);
    });
  };

  const titleBoxHeight = 26;
  const drawHeader = (page: any, _includeStudentBlock: boolean) => {
    const width = page.getWidth();
    const height = page.getHeight();
    const headerTop = height - 18;
    const headerBottom = height - 136;
    const leftX = margin + 6;
    const leftColumnCenter = margin + 89;
    const centerX = width / 2;
    const rightBlockRightX = width - leftX;
    const institutionBlockCenterX = centerX;
    const institutionBlockMaxWidth = 166;
    const institutionCoordinatesMaxWidth = width - 2 * (margin + 178 + 8);
    page.drawCircle({ x: centerX, y: height - 70, size: 26, borderColor: lightBorder, borderWidth: 0.8 });
    const leftHeaderWidth = 170;
    const institutionFontSize = 8;
    const ministryLabel = school.ministryName?.trim() ?? '';
    const educationDirectionLabel = school.educationDirection?.trim()
      || (school.region?.trim()
        ? `DIRECTION RÉGIONALE DE L'ÉDUCATION ${school.region.trim()}`
        : "DIRECTION RÉGIONALE DE L'ÉDUCATION");
    const headerInstitutionText = [ministryLabel, educationDirectionLabel].filter(Boolean).join(' ');
    const institutionHeaderWidth = margin + 178 - leftX;
    if (headerInstitutionText) drawHeaderParagraph(page, headerInstitutionText, leftX, height - 34, institutionHeaderWidth, institutionFontSize, 5.5, text, fontBold, 20, false, 'left');
    const districtY = height - 90;
    const districtLayout = school.abbreviation
      ? {
        lines: computeCenteredWrappedTextLayout(school.abbreviation, leftColumnCenter, districtY, 166, fontBold, institutionFontSize),
        fontSize: institutionFontSize,
        lineSpacing: institutionFontSize + 2,
      }
      : { lines: [], fontSize: institutionFontSize, lineSpacing: institutionFontSize + 2 };
    const districtLines = districtLayout.lines;
    const schoolName = school.officialName || school.name;
    const schoolNameFontSize = 11;
    const schoolNameLines = computeWrappedTextLines(
      schoolName,
      institutionBlockMaxWidth,
      fontBold,
      schoolNameFontSize,
      Number.MAX_SAFE_INTEGER,
    ).lines;
    const institutionCoordinatesFontSize = 7;
    const institutionCoordinatesBounds = getVisualFontBounds(fontBoldItalic, institutionCoordinatesFontSize);
    const schoolNameBounds = getVisualFontBounds(fontBold, schoolNameFontSize);
    const schoolNameLineSpacing = schoolNameFontSize + 1.5;
    const institutionSchoolNameY = height - 34;
    const lastSchoolNameY = institutionSchoolNameY - (schoolNameLines.length - 1) * schoolNameLineSpacing;
    const schoolNamePositions = schoolNameLines.map((line, index) => ({
      line,
      x: institutionBlockCenterX - fontBold.widthOfTextAtSize(sanitizePdfText(line), schoolNameFontSize) / 2,
      y: institutionSchoolNameY - index * schoolNameLineSpacing,
    }));
    const postalAndPhone = [
      school.postalBox?.trim() ? `BP : ${school.postalBox.trim()}` : null,
      school.phone?.trim()
        ? school.phone2?.trim()
          ? `Tél : ${school.phone.trim()} / ${school.phone2.trim().replace(/^\+228\s*/, '')}`
          : `Tél : ${school.phone.trim()}`
        : school.phone2?.trim() ? `Tél : ${school.phone2.trim()}` : null,
      school.email?.trim() ? `Email : ${school.email.trim()}` : null,
    ].filter((value): value is string => Boolean(value));
    const emailLine = school.email?.trim() ? `Email : ${school.email.trim()}` : null;
    const nonEmailLines = postalAndPhone.filter((value) => !value.startsWith('Email :'));
    const coordinateText = nonEmailLines.join(' ');
    const coordinateLines = coordinateText
      ? computeWrappedTextLines(
        coordinateText,
        institutionCoordinatesMaxWidth,
        fontBoldItalic,
        institutionCoordinatesFontSize,
        Number.MAX_SAFE_INTEGER,
      ).lines
      : [];
    const coordinatesY = lastSchoolNameY
      - schoolNameBounds.descent
      - 0.5
      - institutionCoordinatesBounds.ascent;
    const coordinateLineSpacing = institutionCoordinatesFontSize + 2;
    const coordinatePositions = coordinateLines.map((line, index) => ({
      line,
      x: institutionBlockCenterX - fontBoldItalic.widthOfTextAtSize(sanitizePdfText(line), institutionCoordinatesFontSize) / 2,
      y: coordinatesY - index * coordinateLineSpacing,
    }));
    let emailPosition: { text: string; x: number; y: number; fontSize: number } | null = null;
    if (emailLine) {
      const lastCoordinatesY = coordinatePositions.length > 0
        ? coordinatePositions[coordinatePositions.length - 1].y
        : lastSchoolNameY - schoolNameBounds.descent - 0.5;
      const emailFontSize = 7;
      const emailFontBounds = getVisualFontBounds(fontBoldItalic, emailFontSize);
      const emailY = lastCoordinatesY
        - (coordinatePositions.length > 0 ? institutionCoordinatesBounds.descent : 0)
        - emailFontBounds.ascent;
      const centeredEmailBounds = {
        left: institutionBlockCenterX - institutionCoordinatesMaxWidth / 2,
        right: institutionBlockCenterX + institutionCoordinatesMaxWidth / 2,
      };
      const emailLayout = fitHeaderEmailToBounds(
        emailLine,
        fontBoldItalic,
        centeredEmailBounds,
        institutionBlockCenterX,
        emailFontSize,
      );
      emailPosition = { text: emailLayout.text, x: emailLayout.x, y: emailY, fontSize: emailLayout.fontSize };
    }
    const institutionTextBottoms = [
      ...schoolNamePositions.map(({ y }) => y - schoolNameBounds.descent),
      ...coordinatePositions.map(({ y }) => y - institutionCoordinatesBounds.descent),
      ...(emailPosition
        ? [emailPosition.y - getVisualFontBounds(fontBoldItalic, emailPosition.fontSize).descent]
        : []),
    ];
    const institutionTextBottom = institutionTextBottoms.length > 0
      ? institutionTextBottoms.reduce((bottom, value) => Math.min(bottom, value), Infinity)
      : headerTop - 8;
    if (logo) {
      const centralRectLeft = margin + 178 + 8;
      const centralRectRight = width - margin - 178 - 8;
      const centralRectBottom = headerBottom + 8;
      const centralRectTop = headerTop - 8;
      const logoDrawY = outerBoxBottom + 25.2;
      const logoZoneBottom = logoDrawY;
      const logoZoneTop = Math.min(
        logoDrawY + (centralRectTop - centralRectBottom),
        institutionTextBottom - 2,
      );
      const logoZoneWidth = Math.max(0, centralRectRight - centralRectLeft);
      const logoZoneHeight = Math.max(0, logoZoneTop - logoZoneBottom);
      const targetWidth = logoZoneWidth;
      const targetHeight = logoZoneHeight;
      const minimumLogoSize = 12;

      if (targetWidth > 0 && targetHeight > 0) {
        const logoRender = computeSchoolLogoRenderMetrics(
          logo.width,
          logo.height,
          targetWidth,
          (centralRectLeft + centralRectRight) / 2,
          logoZoneBottom + targetHeight / 2,
          targetHeight,
        );
        if (Math.min(logoRender.drawWidth, logoRender.drawHeight) >= minimumLogoSize) {
          page.drawImage(logo, {
            x: logoRender.x,
            y: logoDrawY,
            width: logoRender.drawWidth,
            height: logoRender.drawHeight,
          });
          console.info('[bulletinPdf] LOGO_EMBEDDED_AND_DRAWN', {
            x: logoRender.x,
            y: logoRender.y,
            width: logoRender.drawWidth,
            height: logoRender.drawHeight,
            targetWidth: logoRender.targetWidth,
            targetHeight: logoRender.targetHeight,
            logoZone: {
              left: centralRectLeft,
              right: centralRectRight,
              top: logoZoneTop,
              bottom: logoZoneBottom,
              width: logoZoneWidth,
              height: logoZoneHeight,
            },
          });
        } else {
          console.warn('[bulletinPdf] school logo omitted: insufficient non-overlapping header space', {
            minimumLogoSize,
            availableWidth: targetWidth,
            availableHeight: targetHeight,
            renderedWidth: logoRender.drawWidth,
            renderedHeight: logoRender.drawHeight,
          });
        }
      } else {
        console.warn('[bulletinPdf] school logo omitted: no non-overlapping header space', {
          availableWidth: logoZoneWidth,
          availableHeight: logoZoneHeight,
        });
      }
    }
    if (school.abbreviation) {
      districtLines.forEach((line) => drawText(page, line.text, leftX, line.y, districtLayout.fontSize, text, fontBold));
    }
    schoolNamePositions.forEach(({ line, x, y }) => {
      drawText(
        page,
        line,
        x,
        y,
        schoolNameFontSize,
        text,
        fontBold,
      );
    });
    if (postalAndPhone.length > 0) {
      coordinatePositions.forEach(({ line, x, y }) => {
        drawText(
          page,
          line,
          x,
          y,
          institutionCoordinatesFontSize,
          text,
          fontBoldItalic,
        );
      });
      if (emailPosition) {
        drawText(page, emailPosition.text, emailPosition.x, emailPosition.y, emailPosition.fontSize, text, fontBoldItalic);
      }
    }
    const republicText = 'REPUBLIQUE TOGOLAISE';
    const republicTextWidth = fontBold.widthOfTextAtSize(republicText, 9);
    const republicMarker = '-----------------';
    const republicMarkerWidth = fontBold.widthOfTextAtSize(republicMarker, 9);
    const republicTextX = rightBlockRightX - republicTextWidth;
    const republicMarkerX = republicTextX + (republicTextWidth - republicMarkerWidth) / 2;
    drawText(page, republicText, republicTextX, height - 34, 9, text, fontBold);
    drawText(page, republicMarker, republicMarkerX, height - 47, 9, text, fontBold);
    const mottoText = school.motto?.trim() || 'Travail-Liberté-Patrie';
    const mottoWidth = fontBold.widthOfTextAtSize(sanitizePdfText(mottoText), 8);
    const mottoX = rightBlockRightX - mottoWidth;
    drawText(page, mottoText, mottoX, height - 56, 8, text, fontBold);
    const schoolYearText = `${template.labels.schoolYear}: ${data.schoolYearName}`;
    const schoolYearWidth = fontBold.widthOfTextAtSize(sanitizePdfText(schoolYearText), 11);
    const schoolYearX = rightBlockRightX - schoolYearWidth;
    drawText(page, schoolYearText, schoolYearX, height - 74, 11, text, fontBold);
    return height - 148;
  };

  const drawTableHeader = (page: any, y: number) => {
    // Header height accommodates up to 2 lines of text
    const headerHeight = 28;
    const headerBottomY = y - headerHeight + 4;
    const headerOuterOverlap = tableBorderWidth / 2;
    page.drawRectangle({ x: tableX, y: headerBottomY, width: tableWidth, height: headerHeight - 4, color: bulletinTitleFillColor, borderColor: tableBorder, borderWidth: tableBorderWidth });
    page.drawLine({ start: { x: tableX, y: y + headerOuterOverlap }, end: { x: tableX, y: headerBottomY - headerOuterOverlap }, color: tableBorder, thickness: tableBorderWidth });
    page.drawLine({ start: { x: tableX + tableWidth, y: y + headerOuterOverlap }, end: { x: tableX + tableWidth, y: headerBottomY - headerOuterOverlap }, color: tableBorder, thickness: tableBorderWidth });
    let x = tableX;
    columns.forEach((column, index) => {
      const lines = headerLines[index];
      const columnX = x;
      const columnWidth = column.width;
      if (lines.length === 1) {
        const line = lines[0];
        const lineWidth = fontBold.widthOfTextAtSize(line, 10);
        const headerSize = line === 'Appréciation' ? 9.0 : 10;
        const renderedWidth = fontBold.widthOfTextAtSize(line, headerSize);
        const textX = line === 'Signature'
          ? columnX + (tableX + tableWidth - columnX - renderedWidth) / 2
          : columnX + (columnWidth - renderedWidth) / 2;
        drawText(page, line, textX, y - 14, headerSize, text, fontBold);
      } else {
        const isNoteOverTwentyHeader = index === 5 && lines.length === 2 && lines[0] === 'Note' && lines[1] === '/20';
        const isNoteCoefHeader = index === 7 && lines.length === 2 && lines[0] === 'Note' && lines[1] === 'coef.';
        const isMoyClasHeader = index === 3 && lines.length === 2 && lines[0] === 'Moy.' && lines[1] === 'Clas';
        lines.forEach((line, lineIndex) => {
          const lineWidth = fontBold.widthOfTextAtSize(line, 9.5);
          const textX = columnX + (columnWidth - lineWidth) / 2;
          const verticalOffset = isNoteOverTwentyHeader
            ? 9 + lineIndex * 8
            : isNoteCoefHeader || isMoyClasHeader
              ? 9 + lineIndex * 8
              : 17 - lineIndex * 8;
          drawText(page, line, textX, y - verticalOffset, 9.5, text, fontBold);
        });
      }
      x += column.width;
    });
    let separatorX = tableX;
    columns.slice(0, -1).forEach((column) => {
      separatorX += column.width;
      page.drawLine({ start: { x: separatorX, y }, end: { x: separatorX, y: headerBottomY }, color: tableBorder, thickness: tableBorderWidth });
    });
    return headerBottomY;
  };

  const page = pdf.addPage(pageSize);
  if (renderOptions?.creationDate) {
    pdf.setCreationDate(renderOptions.creationDate);
    pdf.setModificationDate(renderOptions.creationDate);
  }
  const studentHeaderOffsetY = 8;
  const resolvedOuterBox = resolveBulletinHeaderFrame(page.getHeight(), tableWidth, studentHeaderOffsetY);
  const classLineY = page.getHeight() - 148 - 25 - studentHeaderOffsetY + 25;
  const classLineDescent = getVisualFontBounds(fontBold, 14).descent;
  const outerBoxBottom = classLineY - classLineDescent - 4 - 0.6;
  const contentVerticalShift = outerBoxBottom - resolvedOuterBox.bottom;
  const outerBox = {
    ...resolvedOuterBox,
    bottom: outerBoxBottom,
    height: resolvedOuterBox.top - outerBoxBottom,
  };
  page.drawSvgPath(
    `M 8,0 H ${outerBox.width - 8} Q ${outerBox.width},0 ${outerBox.width},8 V ${outerBox.height - 8} Q ${outerBox.width},${outerBox.height} ${outerBox.width - 8},${outerBox.height} H 8 Q 0,${outerBox.height} 0,${outerBox.height - 8} V 8 Q 0,0 8,0 Z`,
    {
      x: margin,
      y: outerBox.top,
      borderColor: hexToRgb('#000000'),
      borderWidth: 1.2,
    },
  );
  let cursorY = drawHeader(page, true);
  const bulletinHeaderY = cursorY;

  const title = `${template.labels.title} DU ${data.termName}`;
  const titleWidth = fontBold.widthOfTextAtSize(sanitizePdfText(title), 14);
  const titleBoxWidth = titleWidth + 16;
  const titleCenterX = margin + outerBox.width / 2;
  const titleBoxX = titleCenterX - titleBoxWidth / 2;
  const titleFontBounds = getVisualFontBounds(fontBold, 14);
  const titleBoxPaddingY = (titleBoxHeight - titleFontBounds.ascent - titleFontBounds.descent) / 2;
  const titleBoxY = outerBoxBottom + 6 + titleBoxHeight;
  const titleY = titleBoxY - titleFontBounds.ascent - titleBoxPaddingY;
  page.drawSvgPath(
    `M 5,0 H ${titleBoxWidth - 5} Q ${titleBoxWidth},0 ${titleBoxWidth},5 V ${titleBoxHeight - 5} Q ${titleBoxWidth},${titleBoxHeight} ${titleBoxWidth - 5},${titleBoxHeight} H 5 Q 0,${titleBoxHeight} 0,${titleBoxHeight - 5} V 5 Q 0,0 5,0 Z`,
    {
      x: titleBoxX,
      y: titleBoxY,
      color: bulletinTitleFillColor,
      borderColor: hexToRgb('#000000'),
      borderWidth: 1.2,
    },
  );
  drawText(page, title, titleCenterX - titleWidth / 2, titleY, 14, text, fontBold);
  const classNameDisplay = normalizeClassNameForDisplay(data.className);
  const classNameParts = classNameDisplay.split(/\s+/);
  const classLevel = classNameParts[0] || '';
  const classNameSuffix = classNameParts.slice(1).join(' ');
  const classLabelPrefix = `${template.labels.class}: `;
  const classFontSize = 11;
  const classLabelWidth = fontBold.widthOfTextAtSize(sanitizePdfText(classLabelPrefix), classFontSize);
  const classLineWidth = classLabelWidth
    + getFrenchLevelTokenWidth(classLevel, classFontSize, fontBold)
    + (classNameSuffix ? fontBold.widthOfTextAtSize(sanitizePdfText(classNameSuffix), classFontSize) : 0);
  const classEffectif = `EFFECTIF : ${data.classStudentCount}`;
  const classEffectifWidth = fontBold.widthOfTextAtSize(sanitizePdfText(classEffectif), classFontSize);
  const rightBlockRightX = page.getWidth() - (margin + 6);
  const classLineX = rightBlockRightX - classLineWidth;
  const effectifX = rightBlockRightX - classEffectifWidth;
  const classDisplayY = page.getHeight() - 90;
  const classNameX = classLineX + fontBold.widthOfTextAtSize(sanitizePdfText(classLabelPrefix), classFontSize);
  drawText(page, classLabelPrefix, classLineX, classDisplayY, classFontSize, text, fontBold);
  const classLevelWidth = drawFrenchLevelToken(page, classLevel, classNameX, classDisplayY, classFontSize, text, fontBold);
  if (classNameSuffix) {
    drawText(page, ` ${classNameSuffix}`, classNameX + classLevelWidth, classDisplayY, classFontSize, text, fontBold);
  }
  drawText(
    page,
    classEffectif,
    effectifX,
    classDisplayY - 12,
    classFontSize,
    text,
    fontBold,
  );
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(1, 0, 0, 1, 0, -BULLETIN_BODY_VERTICAL_OFFSET + contentVerticalShift),
  );
  const studentBlockY = cursorY + 12;
  const studentName = sanitizePdfText(data.studentName);
  const studentLabelSize = 8;
  const studentNameSize = 10.5;
  const studentGap = 4;
  const studentIdentityText = `NOM ET PRENOMS : ${studentName}`;
  const studentNameX = tableX + 12;
  if (data.studentMatricule?.trim()) {
    const matriculeText = `N° Mle : ${sanitizePdfTextPreservingAccents(data.studentMatricule)}`;
    drawText(page, matriculeText, studentNameX, studentBlockY - 67 - studentHeaderOffsetY, 13, text, fontBold);
  }
  const pdfStatus = formatStudentStatusForPdf(data.studentStatus);
  const statusValue = pdfStatus ? sanitizePdfText(pdfStatus) : null;
  const genderValue = data.studentGender?.trim() ? sanitizePdfText(data.studentGender) : null;
  const rightEdge = tableX + tableWidth - 12;
  const rightBlocks = [
    statusValue ? { label: 'STATUT :', value: statusValue } : null,
    genderValue ? { label: 'SEXE :', value: genderValue } : null,
  ].filter((block): block is { label: string; value: string } => block !== null);
  const firstRightBlock = rightBlocks[0];
  const firstRightBlockWidth = firstRightBlock
    ? fontBold.widthOfTextAtSize(firstRightBlock.label, 13)
      + studentGap
      + fontBold.widthOfTextAtSize(firstRightBlock.value, 13)
    : 0;
  const studentIdentityMaxWidth = rightEdge - studentNameX - firstRightBlockWidth - (firstRightBlock ? 12 : 0);
  const studentIdentityWidthAtDefaultSize = fontBold.widthOfTextAtSize(studentIdentityText, 13);
  const studentIdentityFontSize = Math.min(
    13,
    (studentIdentityMaxWidth / studentIdentityWidthAtDefaultSize) * 13,
  );
  const studentNameWidth = fontBold.widthOfTextAtSize(studentIdentityText, studentIdentityFontSize);
  drawText(page, studentIdentityText, studentNameX, studentBlockY - 51 - studentHeaderOffsetY, studentIdentityFontSize, text, fontBold);
  rightBlocks.forEach((block, index) => {
    const isStatusBlock = block.label === 'STATUT :';
    const isGenderBlock = block.label === 'SEXE :';
    const labelWidth = isStatusBlock || isGenderBlock
      ? fontBold.widthOfTextAtSize(block.label, 13)
      : fontRegular.widthOfTextAtSize(block.label, studentLabelSize);
    const valueWidth = isStatusBlock || isGenderBlock
      ? fontBold.widthOfTextAtSize(block.value, 13)
      : fontBold.widthOfTextAtSize(block.value, studentNameSize);
    const blockWidth = labelWidth + studentGap + valueWidth;
    const blockY = studentBlockY - 51 - index * 16 - (isStatusBlock || isGenderBlock ? studentHeaderOffsetY : 0);
    const rightAlignedX = rightEdge - blockWidth;
    const minimumX = index === 0 ? studentNameX + studentNameWidth + 12 : rightAlignedX;
    const blockX = Math.max(rightAlignedX, minimumX);
    drawText(page, block.label, blockX, blockY, isStatusBlock || isGenderBlock ? 13 : studentLabelSize, text, isStatusBlock || isGenderBlock ? fontBold : fontRegular);
    drawText(page, block.value, blockX + labelWidth + studentGap, blockY, isStatusBlock || isGenderBlock ? 13 : studentNameSize, text, fontBold);
  });
  cursorY -= 80;

  const tableSummaryY = cursorY;

  const tableTop = tableSummaryY - 12;
  const groupedDataAvailable = data.subjectGroups !== undefined;
  const orderedSubjectGroups = [...(data.subjectGroups ?? [])].sort((a, b) => {
    if (a.subjectTypeId == null) return 1;
    if (b.subjectTypeId == null) return -1;
    return a.sortOrder - b.sortOrder || a.subjectTypeId - b.subjectTypeId;
  });
  const allSubjectsHaveType = data.lines.every((line) => (
    line.subjectTypeId != null || Boolean(line.subjectTypeName?.trim())
  ));
  const renderEntries: Array<{ groupTitle?: string; subtotal?: { label: string; lines: BulletinPdfLine[] }; line?: BulletinPdfLine }> = groupedDataAvailable
    ? allSubjectsHaveType
      ? orderedSubjectGroups.flatMap((group) => [
        { groupTitle: `MATIERES ${group.subjectTypeName.toUpperCase()}` },
        ...group.lines.map((line) => ({ line })),
        { subtotal: { label: `TOTAL MATIERES ${group.subjectTypeName.toUpperCase()}`, lines: group.lines } },
      ])
      : orderedSubjectGroups.flatMap((group) => group.lines.map((line) => ({ line })))
    : data.lines.map((line) => ({ line }));
  const totalRowHeight = 19;
  const tableContentHeight = renderEntries.reduce((height, entry) => {
    if (entry.groupTitle || entry.subtotal) return height + totalRowHeight;
    const line = entry.line;
    if (!line) return height;
    const subjectDisplayName = getSubjectDisplayName(line.subjectName, line.subjectCode, columns[0].width - 14, fontRegular, 7.5);
    const subjectLines = wrapText(subjectDisplayName, columns[0].width - 14, fontRegular, 7.5).slice(0, 2);
    const commentLines = wrapText(line.teacherComment || '-', columns[4].width - 14, fontRegular, 7.5).slice(0, 2);
    const rowHeight = Math.max(17, Math.max(subjectLines.length, commentLines.length) * 8 + 4);
    return height + rowHeight;
  }, 0);
  const tableBottom = tableTop - (28 + 2) - tableContentHeight - totalRowHeight;
  const tableRenderOffsetY = 24;
  const tableHeaderCompressionY = 6;
  const tableRowCompressionY = 4;
  const tableInternalCompressionY = tableHeaderCompressionY + renderEntries.length * tableRowCompressionY;
  cursorY = drawTableHeader(page, tableTop + tableRenderOffsetY);

  for (const entry of renderEntries) {
    if (entry.groupTitle) {
      const groupRowLeftX = tableX;
      const groupRowRightX = tableX + tableWidth;
      const groupRowCenterX = (groupRowLeftX + groupRowRightX) / 2;
      const groupTitleFontSize = 11;
      const groupTitleTextWidth = fontBold.widthOfTextAtSize(entry.groupTitle, groupTitleFontSize);
      const groupTitleTextX = groupRowCenterX - groupTitleTextWidth / 2;
      const groupTitleBottomY = cursorY - totalRowHeight;
      drawText(page, entry.groupTitle, groupTitleTextX, getCenteredBaseline((cursorY + 4 + groupTitleBottomY) / 2, fontBold, groupTitleFontSize) - 0.5 - 0.4, groupTitleFontSize, primary, fontBold);
      const groupTitleOuterOverlap = tableBorderWidth / 2;
      page.drawLine({ start: { x: tableX, y: cursorY + 4 + groupTitleOuterOverlap }, end: { x: tableX, y: cursorY - totalRowHeight - groupTitleOuterOverlap }, color: tableBorder, thickness: tableBorderWidth });
      page.drawLine({ start: { x: tableX + tableWidth, y: cursorY + 4 + groupTitleOuterOverlap }, end: { x: tableX + tableWidth, y: cursorY - totalRowHeight - groupTitleOuterOverlap }, color: tableBorder, thickness: tableBorderWidth });
      cursorY -= totalRowHeight - tableRowCompressionY;
      continue;
    }

    if (entry.subtotal) {
      const subtotalCoefficients = entry.subtotal.lines.reduce((total, line) => total + (line.coefficient ?? 0), 0);
      const subtotalWeightedPoints = entry.subtotal.lines.reduce(
        (total, line) => total + (line.average != null && line.coefficient != null ? line.average * line.coefficient : 0),
        0,
      );
      page.drawRectangle({
        x: tableX,
        y: cursorY - totalRowHeight + 4,
        width: tableWidth,
        height: totalRowHeight - 4,
        borderColor: tableBorder,
        borderWidth: tableBorderWidth,
      });
      const subtotalCellBottomY = cursorY - totalRowHeight + 4;
      const subtotalLabelY = getCenteredBaseline((cursorY + subtotalCellBottomY) / 2, fontBold, 10) - 0.5 - 0.4;
      const subtotalCoefficientColumnX = tableX + columns.slice(0, 6).reduce((total, column) => total + column.width, 0);
      const subtotalLabelX = tableX + 7;
      const subtotalLabelMaxWidth = subtotalCoefficientColumnX - subtotalLabelX - 6;
      let subtotalLabel = entry.subtotal.label;
      if (fontBold.widthOfTextAtSize(subtotalLabel, 10) > subtotalLabelMaxWidth) {
        const labelWords = subtotalLabel.split(/\s+/);
        while (labelWords.length > 1 && fontBold.widthOfTextAtSize(`${labelWords.join(' ')}...`, 10) > subtotalLabelMaxWidth) {
          labelWords.pop();
        }
        subtotalLabel = `${labelWords.join(' ').replace(/\s+$/, '')}...`;
        while (subtotalLabel.length > 3 && fontBold.widthOfTextAtSize(subtotalLabel, 10) > subtotalLabelMaxWidth) {
          subtotalLabel = `${subtotalLabel.slice(0, -4)}...`;
        }
      }
      drawText(page, subtotalLabel, subtotalLabelX, subtotalLabelY, 10, primary, fontBold);
      const subtotalWeightedPointsColumnX = subtotalCoefficientColumnX + columns[6].width;
      drawCenteredCellValue(page, formatPdfDisplayNumberFixed(subtotalCoefficients), subtotalCoefficientColumnX, columns[6].width, cursorY, subtotalCellBottomY, 10, primary, fontBold);
      drawCenteredCellValue(page, formatPdfDisplayNumberFixed(subtotalWeightedPoints), subtotalWeightedPointsColumnX, columns[7].width, cursorY, subtotalCellBottomY, 10, primary, fontBold);
      [6, 7, 8].forEach((columnCount) => {
        const separatorX = tableX + columns.slice(0, columnCount).reduce((total, column) => total + column.width, 0);
        page.drawLine({ start: { x: separatorX, y: cursorY }, end: { x: separatorX, y: cursorY - totalRowHeight + 4 }, color: tableBorder, thickness: tableBorderWidth });
      });
      cursorY -= totalRowHeight - tableRowCompressionY;
      continue;
    }

    const line = entry.line;
    if (!line) continue;
    const subjectDisplayName = getSubjectDisplayName(line.subjectName, line.subjectCode, columns[0].width - 14, fontBold, 7.5);
    const subjectLayout = fitSubjectCellLayout(subjectDisplayName, columns[0].width - 14, 7.5, 5.5, fontBold);
    const subjectLines = subjectLayout.lines;
    const commentLines = wrapText(line.teacherComment || '-', columns[4].width - 14, fontBold, 7.5).slice(0, 2);
    const rowHeight = Math.max(17, Math.max(subjectLines.length, commentLines.length) * 8 + 4);
    page.drawRectangle({ x: tableX, y: cursorY - rowHeight + 4, width: tableWidth, height: rowHeight - 4, borderColor: tableBorder, borderWidth: tableBorderWidth });
    const cellTopY = cursorY;
    const cellBottomY = cursorY - rowHeight + 4;
    let x = tableX;
    const subjectBreakdown = {
      interrogation: line.interrogation ?? null,
      devoir: line.devoir ?? null,
      composition: line.composition ?? null,
      classAverage: line.classAverage ?? null,
    };
    const noteCoef = line.average != null && line.coefficient != null
      ? formatPdfDisplayNumberFixed(parseFloat(String(line.average)) * line.coefficient)
      : '-';

    // Column 1: Matières
    {
      const subjectCellWidth = columns[0].width;
      const subjectCellLeft = x;
      const subjectTextMaxWidth = subjectCellWidth - 14;
      const subjectLayout = fitSubjectCellLayout(subjectDisplayName, subjectTextMaxWidth, 7.5, 5.5, fontBold);
      const subjectTextLines = subjectLayout.lines;
      const subjectFontSize = subjectLayout.size + 2;
      const lineHeight = Math.max(8.5, subjectFontSize + 1.2);
      const textHeight = fontBold.heightAtSize(subjectFontSize, { descender: false });
      const lineSpacing = lineHeight + 1;
      const textBlockHeight = textHeight + Math.max(0, subjectTextLines.length - 1) * lineSpacing;
      const cellCenterY = (cellTopY + cellBottomY) / 2;
      const firstBaselineY = getCenteredBlockFirstBaseline(cellCenterY, fontBold, subjectFontSize, lineHeight + 1, subjectTextLines.length);
      subjectTextLines.forEach((subjectLine, index) => {
        const lineWidth = fontBold.widthOfTextAtSize(sanitizePdfText(subjectLine), subjectFontSize);
        const lineX = subjectCellLeft + (subjectCellWidth - lineWidth) / 2;
        const lineY = firstBaselineY - index * (lineHeight + 1) - 0.5 - 0.4;
        drawText(page, subjectLine, lineX, lineY, subjectFontSize, text, fontBold);
      });
    }
    x += columns[0].width;

    // Column 2: Inter.
    drawCenteredCellValue(page, subjectBreakdown.interrogation == null ? '-' : formatPdfDisplayNumberFixed(subjectBreakdown.interrogation), x, columns[1].width, cellTopY, cellBottomY, 9.5, text, fontBold);
    x += columns[1].width;

    // Column 3: Dev.
    drawCenteredCellValue(page, subjectBreakdown.devoir == null ? '-' : formatPdfDisplayNumberFixed(subjectBreakdown.devoir), x, columns[2].width, cellTopY, cellBottomY, 9.5, text, fontBold);
    x += columns[2].width;

    // Column 4: Moy. Clas
    drawCenteredCellValue(page, subjectBreakdown.classAverage == null ? '-' : formatPdfDisplayNumberFixed(subjectBreakdown.classAverage), x, columns[3].width, cellTopY, cellBottomY, 9.5, text, fontBold);
    x += columns[3].width;

    // Column 5: Compo.
    drawCenteredCellValue(page, subjectBreakdown.composition == null ? '-' : formatPdfDisplayNumberFixed(subjectBreakdown.composition), x, columns[4].width, cellTopY, cellBottomY, 9.5, text, fontBold);
    x += columns[4].width;

    // Column 6: Moy. Général
    drawCenteredCellValue(page, line.average == null ? '-' : formatPdfDisplayNumberFixed(line.average), x, columns[5].width, cellTopY, cellBottomY, 9.5, text, fontBold);
    x += columns[5].width;

    // Column 7: Coef.
    drawCenteredCellValue(page, line.coefficient == null ? '-' : String(line.coefficient), x, columns[6].width, cellTopY, cellBottomY, 9.5, text, fontBold);
    x += columns[6].width;

    // Column 8: Note coef.
    drawCenteredCellValue(page, String(noteCoef), x, columns[7].width, cellTopY, cellBottomY, 9.5, text, fontBold);
    x += columns[7].width;

    // Column 9: Rang
    drawCenteredRankValue(page, line.rank == null ? '-' : String(line.rank), x, columns[8].width, cellTopY, cellBottomY, 9.5, text, fontBold);
    x += columns[8].width;

    // Column 10: Prof. (Teacher name)
    const teacherName = sanitizePdfText(getTeacherDisplayName({
      name: line.teacherName,
      lastName: line.teacherLastName,
      firstNames: line.teacherFirstNames,
    }) || '-');
    const teacherNameSize = 9.2;
    const teacherColumnWidth = columns[9].width;
    const teacherTextMaxWidth = teacherColumnWidth - 14;
    const teacherColumnCenterX = x + teacherColumnWidth / 2;
    let renderedTeacherName = teacherName;
    if (fontBold.widthOfTextAtSize(renderedTeacherName, teacherNameSize) > teacherTextMaxWidth) {
      const ellipsis = '...';
      renderedTeacherName = '';
      for (const character of teacherName) {
        const candidate = `${renderedTeacherName}${character}${ellipsis}`;
        if (fontBold.widthOfTextAtSize(candidate, teacherNameSize) > teacherTextMaxWidth) break;
        renderedTeacherName += character;
      }
      renderedTeacherName = `${renderedTeacherName.trimEnd()}${ellipsis}`;
    }
    const renderedTeacherNameWidth = fontBold.widthOfTextAtSize(renderedTeacherName, teacherNameSize);
    drawText(page, renderedTeacherName, teacherColumnCenterX - renderedTeacherNameWidth / 2, getCenteredBaseline((cellTopY + cellBottomY) / 2, fontBold, teacherNameSize) - 0.5 - 0.4, teacherNameSize, text, fontBold);
    x += columns[9].width;

    // Column 11: Appréciation
    drawCenteredFittedCellText(page, line.teacherComment || '-', x, columns[10].width, cellTopY, cellBottomY, 8.2, text, fontBold);
    x += columns[10].width;

    // Column 12: Signature (leave empty for signature)
    drawText(page, '', x + 7, cursorY - 13, 7.5, text, fontBold);

    let separatorX = tableX;
    columns.slice(0, -1).forEach((column) => {
      separatorX += column.width;
      page.drawLine({ start: { x: separatorX, y: cursorY }, end: { x: separatorX, y: cursorY - rowHeight + 4 }, color: tableBorder, thickness: tableBorderWidth });
    });

    cursorY -= rowHeight - tableRowCompressionY;
  }

  const renderedLines = renderEntries.flatMap((entry) => entry.line ? [entry.line] : []);
  const totalCoefficients = renderedLines.reduce((total, line) => total + (line.coefficient ?? 0), 0);
  const totalWeightedPoints = renderedLines.reduce(
    (total, line) => total + (line.average != null && line.coefficient != null ? line.average * line.coefficient : 0),
    0,
  );
  const totalGeneralBottomY = cursorY - totalRowHeight + 4;
  page.drawRectangle({
    x: tableX,
    y: totalGeneralBottomY,
    width: columns.slice(0, 8).reduce((total, column) => total + column.width, 0),
    height: totalRowHeight - 4,
    color: hexToRgb('#d1d5db'),
    borderColor: tableBorder,
    borderWidth: tableBorderWidth,
  });
  drawText(page, 'TOTAL GENERAL', tableX + 7, getCenteredBaseline((cursorY + totalGeneralBottomY) / 2, fontBold, 11) - 0.5 - 0.4, 11, primary, fontBold);
  const totalCoefficientColumnX = tableX + columns.slice(0, 6).reduce((total, column) => total + column.width, 0);
  const totalWeightedPointsColumnX = totalCoefficientColumnX + columns[6].width;
  drawCenteredCellValue(page, formatPdfDisplayNumberFixed(totalCoefficients), totalCoefficientColumnX, columns[6].width, cursorY, totalGeneralBottomY, 10, primary, fontBold);
  drawCenteredCellValue(page, formatPdfDisplayNumberFixed(totalWeightedPoints), totalWeightedPointsColumnX, columns[7].width, cursorY, totalGeneralBottomY, 10, primary, fontBold);
  [6, 7, 8].forEach((columnCount) => {
    const separatorX = tableX + columns.slice(0, columnCount).reduce((total, column) => total + column.width, 0);
    page.drawLine({ start: { x: separatorX, y: cursorY }, end: { x: separatorX, y: totalGeneralBottomY }, color: tableBorder, thickness: tableBorderWidth });
  });
  cursorY -= totalRowHeight;
  cursorY -= tableInternalCompressionY;
  cursorY -= tableRenderOffsetY;

  const summaryLeftX = tableX + 5;
  const summaryRightX = tableX + 150 - 28.35;
  let excludedSummaryY: number;
  const summaryY = totalGeneralBottomY - 16;
  const summaryBlocks: Array<{ label: string; average: number | null; rank: number | null }> = [];
  const currentSummaryLabel = formatPeriodSummaryLabel(data.termName);
  const currentSummary = {
    label: currentSummaryLabel,
    average: data.average,
    rank: data.rank,
  };

  const currentPeriodMatch = currentSummaryLabel.match(/^(\d+)(?:er|ème)\s+(Semestre|Trimestre)$/i);
  const currentPeriodNumber = currentPeriodMatch ? Number(currentPeriodMatch[1]) : null;
  const currentPeriodType = currentPeriodMatch?.[2].toLowerCase() ?? null;
  const previousSummaries = (data.previousPeriodSummaries ?? [])
    .map((entry) => {
      const label = formatPeriodSummaryLabel(entry.label);
      const match = label.match(/^(\d+)(?:er|ème)\s+(Semestre|Trimestre)$/i);
      return match
        ? { entry, label, number: Number(match[1]), type: match[2].toLowerCase() }
        : null;
    })
    .filter((summary): summary is { entry: typeof data.previousPeriodSummaries[number]; label: string; number: number; type: string } => (
      summary != null
      && currentPeriodNumber != null
      && currentPeriodType != null
      && summary.type === currentPeriodType
      && summary.number < currentPeriodNumber
    ))
    .sort((a, b) => a.number - b.number);

  previousSummaries.forEach(({ entry, label }) => {
    summaryBlocks.push({
      label,
      average: entry.average,
      rank: entry.rank,
    });
  });

  summaryBlocks.push(currentSummary);

  const excludedSummaryBlockRows = summaryBlocks.length - 1 + (data.annualAverage != null || data.annualRank != null ? 1 : 0);
  const summaryBlockGapY = 2;
  excludedSummaryY = totalGeneralBottomY - summaryBlockGapY + excludedSummaryBlockRows * 16 - 22;

  const moyennesX = tableX + columns.slice(0, 6).reduce((total, column) => total + column.width, 0);
  const moyennesFontSize = 12;
  const moyennesText = 'Moyennes';
  const moyennesTextWidth = fontBoldItalic.widthOfTextAtSize(moyennesText, moyennesFontSize);
  drawText(page, 'Moyennes :', moyennesX, summaryY, moyennesFontSize, text, fontBoldItalic);
  page.drawLine({ start: { x: moyennesX, y: summaryY - 1.5 }, end: { x: moyennesX + moyennesTextWidth, y: summaryY - 1.5 }, color: text, thickness: 1 });
  const periodMatch = currentSummaryLabel.match(/^(\d+)(er|ème)\s+(Semestre|Trimestre)$/i);
  let decisionBaselineY: number | null = null;
  let decisionClassBottomY: number | null = null;
  let examDecisionTextX: number | null = null;
  if (periodMatch) {
    const periodNumber = periodMatch[1];
    const periodSuffix = periodMatch[2];
    const periodType = periodMatch[3].toLowerCase();
    const periodAverage = data.average == null ? '-' : formatPdfDisplayNumberFixed(data.average).replace('.', ',');
    const periodPrefix = 'Moyenne du ';
    const periodMain = periodNumber;
    const periodMainSize = 10;
    const periodSuffixSize = 6.5;
    const periodSuffixRise = 5;
    const periodPrefixWidth = fontBold.widthOfTextAtSize(periodPrefix, periodMainSize);
    const periodMainWidth = fontBold.widthOfTextAtSize(periodMain, periodMainSize);
    const periodSuffixWidth = fontBold.widthOfTextAtSize(periodSuffix, periodSuffixSize);
    const periodSuffixGap = 1;
    const periodRest = ` ${periodType} : ${periodAverage}`;
    const periodRestWidth = fontBold.widthOfTextAtSize(periodRest, periodMainSize);
    const periodTextWidth = periodPrefixWidth + periodMainWidth + periodSuffixGap + periodSuffixWidth + periodRestWidth;
    const periodLineY = summaryY - 27;
    const periodSuffixX = moyennesX + periodPrefixWidth + periodMainWidth + periodSuffixGap;
    const periodRestX = periodSuffixX + periodSuffixWidth;
    const periodMainHeight = fontBold.heightAtSize(periodMainSize, { descender: false });
    const periodSuffixHeight = fontBold.heightAtSize(periodSuffixSize, { descender: false });
    const textBounds = {
      left: moyennesX,
      right: periodRestX + periodRestWidth,
      top: Math.max(periodLineY + periodMainHeight, periodLineY + periodSuffixRise + periodSuffixHeight),
      bottom: periodLineY,
    };
    const horizontalPadding = 4;
    const verticalPadding = 4;
    const boxLeft = textBounds.left - horizontalPadding;
    const boxRight = textBounds.right + horizontalPadding;
    const boxTop = textBounds.top + verticalPadding;
    const boxBottom = textBounds.bottom - verticalPadding;
    const periodBoxWidth = boxRight - boxLeft;
    const periodBoxHeight = boxTop - boxBottom;
    page.drawSvgPath(
      `M 4,0 H ${periodBoxWidth - 4} Q ${periodBoxWidth},0 ${periodBoxWidth},4 V ${periodBoxHeight - 4} Q ${periodBoxWidth},${periodBoxHeight} ${periodBoxWidth - 4},${periodBoxHeight} H 4 Q 0,${periodBoxHeight} 0,${periodBoxHeight - 4} V 4 Q 0,0 4,0 Z`,
      {
        x: boxLeft,
        y: boxTop,
        color: hexToRgb('#d1d5db'),
        borderColor: hexToRgb('#000000'),
        borderWidth: 1.2,
      },
    );
    drawText(page, periodPrefix, moyennesX, periodLineY, periodMainSize, text, fontBold);
    drawText(page, periodMain, moyennesX + periodPrefixWidth, periodLineY, periodMainSize, text, fontBold);
    drawText(page, periodSuffix, periodSuffixX, periodLineY + periodSuffixRise, periodSuffixSize, text, fontBold);
    drawText(page, periodRest, periodRestX, periodLineY, periodMainSize, text, fontBold);
    const decisionText = 'Décision du conseil de la classe';
    const previousDecisionFontSize = 9;
    const decisionFontSize = previousDecisionFontSize + 3;
    const decisionTextWidth = fontBold.widthOfTextAtSize(decisionText, decisionFontSize);
    const previousDecisionTextHeight = fontBold.heightAtSize(previousDecisionFontSize, { descender: false });
    const decisionX = tableX + columns.slice(0, 4).reduce((total, column) => total + column.width, 0);
    examDecisionTextX = decisionX;
    const decisionGap = 6;
    const halfCentimeterInPdfPoints = 14.17;
    const decisionY = boxBottom - decisionGap - previousDecisionTextHeight - halfCentimeterInPdfPoints;
    decisionBaselineY = decisionY;
    decisionClassBottomY = decisionY;
    drawText(page, decisionText, decisionX, decisionY, decisionFontSize, text, fontBold);
    page.drawLine({ start: { x: decisionX, y: decisionY - 1.5 }, end: { x: decisionX + decisionTextWidth, y: decisionY - 1.5 }, color: text, thickness: 1 });
    if (data.promotionDecision) {
      const decisionResultFontSize = 11;
      const decisionResultY = decisionY - previousDecisionTextHeight - 10;
      const decisionResultTextWidth = drawPromotionDecisionText(
        page,
        data.promotionDecision,
        decisionX,
        decisionResultY,
        decisionResultFontSize,
        text,
        fontBold,
      );
      const decisionResultUnderlineY = decisionResultY - 2;
      page.drawLine({
        start: { x: decisionX, y: decisionResultUnderlineY },
        end: { x: decisionX + decisionResultTextWidth, y: decisionResultUnderlineY },
        color: text,
        thickness: 1,
      });
      decisionClassBottomY = decisionResultY;
    }
  }

  summaryBlocks.forEach((entry, index) => {
    const averageText = `${entry.label} : ${entry.average == null ? '-' : formatPdfDisplayNumberFixed(entry.average).replace('.', ',')}`;
    const rankText = `Rang : ${entry.rank == null ? '-' : formatGeneralRankLabel(entry.rank)}`;
    const y = summaryY - index * 16;
    drawText(page, averageText, summaryLeftX, y, 10, text, fontBold);
    drawText(page, rankText, summaryRightX, y, 10, text, fontBold);
  });

  let annualBoxLeft: number | null = null;
  let annualBoxBottom: number | null = null;
  if (data.annualAverage != null || data.annualRank != null) {
    const annualY = decisionBaselineY == null
      ? summaryY - summaryBlocks.length * 16 - 6
      : (decisionClassBottomY ?? decisionBaselineY) - 11 - 6 - 6;
    const annualAverageText = `Moy. Ann = ${data.annualAverage == null ? '-' : formatPdfDisplayNumberFixed(data.annualAverage).replace('.', ',')}`;
    const annualRankText = `Rang : ${data.annualRank == null ? '-' : formatGeneralRankLabel(data.annualRank)}`;
    const annualFontSize = 10;
    const annualExamMention = data.examMention && /^admis\b/i.test(data.promotionDecision ?? '')
      ? `Mention : ${data.examMention}`
      : null;
    const annualAverageWidth = fontBold.widthOfTextAtSize(annualAverageText, annualFontSize);
    const annualRankWidth = fontBold.widthOfTextAtSize(annualRankText, annualFontSize);
    const annualRankGap = 6;
    const annualRankX = summaryLeftX + annualAverageWidth + annualRankGap;
    const annualHorizontalPadding = 4;
    const annualTextBounds = {
      left: summaryLeftX,
      right: annualRankX + annualRankWidth,
      top: annualY + fontBold.heightAtSize(annualFontSize, { descender: false }),
      bottom: annualY,
    };
    const annualVerticalPadding = 4;
    annualBoxLeft = annualTextBounds.left - annualHorizontalPadding;
    const annualBoxRight = annualTextBounds.right + annualHorizontalPadding;
    const annualBoxTop = annualTextBounds.top + annualVerticalPadding;
    annualBoxBottom = annualTextBounds.bottom - annualVerticalPadding;
    const annualBoxWidth = annualBoxRight - annualBoxLeft;
    const annualBoxHeight = annualBoxTop - annualBoxBottom;
    page.drawSvgPath(
      `M 4,0 H ${annualBoxWidth - 4} Q ${annualBoxWidth},0 ${annualBoxWidth},4 V ${annualBoxHeight - 4} Q ${annualBoxWidth},${annualBoxHeight} ${annualBoxWidth - 4},${annualBoxHeight} H 4 Q 0,${annualBoxHeight} 0,${annualBoxHeight - 4} V 4 Q 0,0 4,0 Z`,
      {
        x: annualBoxLeft,
        y: annualBoxTop,
        color: hexToRgb('#d1d5db'),
        borderColor: hexToRgb('#000000'),
        borderWidth: 1.2,
      },
    );
    drawText(page, annualAverageText, summaryLeftX, annualY, annualFontSize, text, fontBold);
    drawText(page, annualRankText, annualRankX, annualY, annualFontSize, text, fontBold);
    if (annualExamMention) {
      const examMentionPositionFontSize = 9;
      const examMentionFontSize = examMentionPositionFontSize + 4;
      const examMentionX = Math.max(examDecisionTextX ?? summaryLeftX, annualBoxRight + 14);
      const availableWidth = Math.max(0, page.getWidth() - margin - 4 - examMentionX);
      const examMentionWidth = fontBold.widthOfTextAtSize(annualExamMention, examMentionFontSize);
      const fittedExamMentionFontSize = Math.min(
        examMentionFontSize,
        examMentionFontSize * availableWidth / Math.max(1, examMentionWidth),
      );
      const examMentionY = annualBoxBottom - fontBold.heightAtSize(examMentionPositionFontSize, { descender: false }) - 5;
      drawText(page, annualExamMention, examMentionX, examMentionY, fittedExamMentionFontSize, text, fontBold);
    }
  }

  const decisionProfessorText = 'DECISION DU CONSEIL DES PROFESSEURS';
  const decisionProfessorFontSize = 12;
  const decisionProfessorTextWidth = fontBold.widthOfTextAtSize(decisionProfessorText, decisionProfessorFontSize);
  const decisionProfessorTextHeight = fontBold.heightAtSize(decisionProfessorFontSize, { descender: false });
  const decisionProfessorX = annualBoxBottom == null ? summaryLeftX : annualBoxLeft;
  const decisionProfessorGap = 50;
  const decisionProfessorAnchorY = decisionClassBottomY ?? (annualBoxBottom ?? (summaryY - summaryBlocks.length * 16));
  const decisionProfessorY = decisionProfessorAnchorY - decisionProfessorGap - decisionProfessorTextHeight;
  drawText(page, decisionProfessorText, decisionProfessorX, decisionProfessorY, decisionProfessorFontSize, text, fontBold);
  page.drawLine({ start: { x: decisionProfessorX, y: decisionProfessorY - 1.5 }, end: { x: decisionProfessorX + decisionProfessorTextWidth, y: decisionProfessorY - 1.5 }, color: text, thickness: 1 });
  const distinctionsText = 'Distinctions spéciales';
  const sanctionsText = 'Sanctions';
  const distinctionFontSize = 10;
  const distinctionsWidth = fontBold.widthOfTextAtSize(distinctionsText, distinctionFontSize);
  const sanctionsWidth = fontBold.widthOfTextAtSize(sanctionsText, distinctionFontSize);
  const distinctionsY = decisionProfessorY - decisionProfessorTextHeight - 6;
  const sanctionsX = decisionProfessorX + decisionProfessorTextWidth - sanctionsWidth;
  drawText(page, distinctionsText, decisionProfessorX, distinctionsY, distinctionFontSize, text, fontBold);
  page.drawLine({ start: { x: decisionProfessorX, y: distinctionsY - 1.5 }, end: { x: decisionProfessorX + distinctionsWidth, y: distinctionsY - 1.5 }, color: text, thickness: 1 });
  drawText(page, "Tableau d'honneur", decisionProfessorX, distinctionsY - 14, distinctionFontSize, text, fontBold);
  drawText(page, 'Encouragements', decisionProfessorX, distinctionsY - 28, distinctionFontSize, text, fontBold);
  drawText(page, 'Félicitations', decisionProfessorX, distinctionsY - 42, distinctionFontSize, text, fontBold);
  drawText(page, sanctionsText, sanctionsX, distinctionsY, distinctionFontSize, text, fontBold);
  page.drawLine({ start: { x: sanctionsX, y: distinctionsY - 1.5 }, end: { x: sanctionsX + sanctionsWidth, y: distinctionsY - 1.5 }, color: text, thickness: 1 });

  const sanctionWarningText = resolveOfficialBulletinPdfSanctions(data.average);
  const sanctionWarningFontSize = 10;
  const sanctionWarningTextWidth = sanctionWarningText
    ? fontBold.widthOfTextAtSize(sanctionWarningText, sanctionWarningFontSize)
    : 0;
  const sanctionWarningTextHeight = sanctionWarningText
    ? fontBold.heightAtSize(sanctionWarningFontSize, { descender: false })
    : 0;
  const sanctionWarningY = distinctionsY - sanctionWarningTextHeight - 6;
  const sanctionWarningX = sanctionsX + sanctionsWidth / 2 - sanctionWarningTextWidth / 2;
  if (sanctionWarningText) {
    drawText(page, sanctionWarningText, sanctionWarningX, sanctionWarningY, sanctionWarningFontSize, text, fontBold);
  }

  const appreciationText = 'APPRECIATION DU CHEF D\'ETABLISSEMENT';
  const appreciationFontSize = 12;
  const appreciationTextWidth = fontBold.widthOfTextAtSize(appreciationText, appreciationFontSize);
  const appreciationTextHeight = fontBold.heightAtSize(appreciationFontSize, { descender: false });
  const appreciationY = decisionProfessorY - appreciationTextHeight - 80;
  drawText(page, appreciationText, decisionProfessorX, appreciationY, appreciationFontSize, text, fontBold);
  page.drawLine({ start: { x: decisionProfessorX, y: appreciationY - 1.5 }, end: { x: decisionProfessorX + appreciationTextWidth, y: appreciationY - 1.5 }, color: text, thickness: 1 });

  const currentBulletinAppreciation = resolveOfficialBulletinPdfHeadAppreciation(data.average);
  if (currentBulletinAppreciation != null) {
    const sentimentFontSize = 10;
    const sentimentTextY = appreciationY - appreciationTextHeight - 6;
    drawText(page, currentBulletinAppreciation, decisionProfessorX, sentimentTextY, sentimentFontSize, text, fontBold);
  }

  const lastSummaryY = excludedSummaryY - (summaryBlocks.length - 1 + (data.annualAverage != null || data.annualRank != null ? 1 : 0)) * 16;
  const summaryTableTop = lastSummaryY + 22;
  const summaryRowHeight = 14;
  const summaryTableWidth = 150;
  const signatureCenterX = page.getWidth() - margin - 85;
  const summaryTableLeft = signatureCenterX - summaryTableWidth / 2;
  const summaryTableBottom = summaryTableTop - summaryRowHeight * 2;
  page.drawRectangle({
    x: summaryTableLeft,
    y: summaryTableBottom,
    width: summaryTableWidth,
    height: summaryRowHeight * 2,
    borderColor: text,
    borderWidth: 0.8,
  });
  page.drawLine({
    start: { x: summaryTableLeft, y: summaryTableTop - summaryRowHeight },
    end: { x: summaryTableLeft + summaryTableWidth, y: summaryTableTop - summaryRowHeight },
    color: text,
    thickness: 0.8,
  });
  drawText(page, `Retard : ${data.retards} min`, summaryTableLeft + 5, summaryTableTop - 11, 9, text, fontBold);
  drawText(page, `Absences : ${data.absences}`, summaryTableLeft + 5, summaryTableBottom + 3, 9, text, fontBold);

  const averageTableHeight = 14;
  const averageTableGap = 4;
  const averageValueColumnWidth = 48;
  const drawAverageTable = (
    top: number,
    label: string,
    value: number | null | undefined,
    italicValue = false,
  ): number => {
    const bottom = top - averageTableHeight;
    page.drawRectangle({
      x: summaryTableLeft,
      y: bottom,
      width: summaryTableWidth,
      height: averageTableHeight,
      color: hexToRgb('#d1d5db'),
      borderColor: text,
      borderWidth: 0.8,
    });
    const dividerX = summaryTableLeft + summaryTableWidth - averageValueColumnWidth;
    page.drawLine({
      start: { x: dividerX, y: top },
      end: { x: dividerX, y: bottom },
      color: text,
      thickness: 0.8,
    });
    drawText(page, label, summaryTableLeft + 5, bottom + 3, 9, text, fontBoldItalic);
    drawText(page, value == null ? '-' : formatPdfDisplayNumber(value).replace('.', ','), dividerX + 5, bottom + 3, 9, text, italicValue ? fontBoldItalic : fontBold);
    return bottom;
  };

  const highestAverageBottom = drawAverageTable(summaryTableBottom - 8, 'Plus forte moyenne', data.classHighestAverage);
  const lowestAverageBottom = drawAverageTable(highestAverageBottom - averageTableGap, 'Plus faible moyenne', data.classLowestAverage);
  const classAverageBottom = drawAverageTable(lowestAverageBottom - averageTableGap, 'Moyenne de la classe', data.classAverage, true);

  const signatureLabelY = classAverageBottom - 14;
  const signatureNameY = signatureLabelY - 46;
  if (signatureNameY - BULLETIN_BODY_VERTICAL_OFFSET > 64) {
    const signatureLabel = 'Signature du titulaire de la classe';
    const signatureLabelWidth = fontBold.widthOfTextAtSize(signatureLabel, 9);
    drawText(page, signatureLabel, signatureCenterX - signatureLabelWidth / 2, signatureLabelY, 9, text, fontBold);
    const classTeacherName = sanitizePdfText(getTeacherDisplayName({
      name: data.classTeacherName,
      lastName: data.classTeacherLastName,
      firstNames: data.classTeacherFirstNames,
    }) || 'Aucun');
    const classTeacherNameWidth = fontBold.widthOfTextAtSize(classTeacherName, 9);
    const classTeacherNameX = signatureCenterX - classTeacherNameWidth / 2;
    const signatureBoxWidth = Math.max(signatureLabelWidth, classTeacherNameWidth) + 20;
    const signatureBoxHeight = signatureLabelY - signatureNameY + 14;
    const signatureBoxX = signatureCenterX - signatureBoxWidth / 2;
    const signatureBoxY = signatureLabelY + 10;
    page.drawSvgPath(
      `M 8,0 H ${signatureBoxWidth - 8} Q ${signatureBoxWidth},0 ${signatureBoxWidth},8 V ${signatureBoxHeight - 8} Q ${signatureBoxWidth},${signatureBoxHeight} ${signatureBoxWidth - 8},${signatureBoxHeight} H 8 Q 0,${signatureBoxHeight} 0,${signatureBoxHeight - 8} V 8 Q 0,0 8,0 Z`,
      {
        x: signatureBoxX,
        y: signatureBoxY,
        borderColor: hexToRgb('#000000'),
        borderWidth: 1.2,
      },
    );
    drawText(page, classTeacherName, classTeacherNameX, signatureNameY, 9, text, fontBold);
    page.drawLine({
      start: { x: classTeacherNameX, y: signatureNameY - 2 },
      end: { x: classTeacherNameX + classTeacherNameWidth, y: signatureNameY - 2 },
      color: text,
      thickness: 0.7,
    });

    const principalLabel = resolvePrincipalTitle(data.schoolHasLycee, data.principalGender);
    const principalLabelY = signatureNameY - 22;
    const principalNameY = principalLabelY - 37;
    const principalLabelFontSize = 9;
    const principalNameFontSize = 10;
    const principalLabelWidth = fontBold.widthOfTextAtSize(principalLabel, principalLabelFontSize);
    const principalLabelX = signatureCenterX + 5;
    const principalNameX = signatureCenterX + 5;
    const principalLabelHeight = fontBold.heightAtSize(principalLabelFontSize, { descender: false });
    const principalNameHeight = fontBold.heightAtSize(principalNameFontSize, { descender: false });
    const principalBoxPaddingX = 16;
    const principalBoxPaddingY = 8;
    const principalNameDisplay = data.principalName?.trim() ? sanitizePdfText(data.principalName) : null;
    const principalBoxWidth = resolvePrincipalBoxWidth(page.getWidth(), margin, principalNameX);
    const principalNameLayout = principalNameDisplay
      ? fitPrincipalNameToWidth(principalNameDisplay, fontBold, principalBoxWidth - principalBoxPaddingX * 2, principalNameFontSize)
      : null;
    const principalBoxLeft = principalNameX - principalBoxWidth / 2;
    const principalBoxTop = principalLabelY + principalLabelHeight + principalBoxPaddingY;
    const principalBoxBottom = principalNameY - principalNameHeight - principalBoxPaddingY;
    const principalBoxHeight = principalBoxTop - principalBoxBottom;
    page.drawSvgPath(
      `M 10,0 H ${principalBoxWidth - 10} Q ${principalBoxWidth},0 ${principalBoxWidth},10 V ${principalBoxHeight - 10} Q ${principalBoxWidth},${principalBoxHeight} ${principalBoxWidth - 10},${principalBoxHeight} H 10 Q 0,${principalBoxHeight} 0,${principalBoxHeight - 10} V 10 Q 0,0 10,0 Z`,
      {
        x: principalBoxLeft,
        y: principalBoxTop,
        borderColor: hexToRgb('#000000'),
        borderWidth: 0.8,
      },
    );
    drawText(page, principalLabel, principalLabelX - principalLabelWidth / 2, principalLabelY, principalLabelFontSize, text, fontBold);
    if (principalNameLayout) {
      drawText(page, principalNameLayout.text, principalNameX - principalNameLayout.textWidth / 2, principalNameY, principalNameLayout.fontSize, text, fontBold);
      page.drawLine({
        start: { x: principalNameX - principalNameLayout.textWidth / 2, y: principalNameY - 2 },
        end: { x: principalNameX + principalNameLayout.textWidth / 2, y: principalNameY - 2 },
        color: text,
        thickness: 0.7,
      });
    }
  }

  page.drawLine({ start: { x: margin, y: 54 }, end: { x: page.getWidth() - margin, y: 54 }, color: lightBorder, thickness: 0.7 });
  drawText(page, `${school.name} · ${template.labels.generationDate}: ${toDateLabel(data.generatedAt)}`, margin, 38, 7.5, muted, fontBold);
  drawText(page, 'Page 1/1', page.getWidth() - margin - 55, 38, 7.5, muted, fontBold);
  page.pushOperators(popGraphicsState());
  if (renderOptions?.officialMark) {
    const qrImage = await pdf.embedPng(Uint8Array.from(renderOptions.officialMark.qrPngBytes));
    const qrSize = 40;
    const qrX = margin;
    const qrY = 2;
    page.drawImage(qrImage, {
      x: qrX,
      y: qrY,
      width: qrSize,
      height: qrSize,
    });
    drawText(
      page,
      `Réf. officielle : ${renderOptions.officialMark.officialNumber}`,
      qrX + qrSize + 6,
      20,
      7.5,
      text,
      fontBold,
    );
    if (renderOptions.officialMark.copyLabel === 'DUPLICATA') {
      drawText(page, 'DUPLICATA', qrX + qrSize + 6, 8, 7.5, text, fontBold);
    }
  }

  return pdf.save({ useObjectStreams: false });
};

function snapshotDecimalToNumber(value: { readonly value: string } | null): number | null {
  if (value === null) return null;
  const parsed = Number(value.value);
  if (!Number.isFinite(parsed)) {
    throw new Error('The frozen bulletin snapshot contains a non-finite PDF value.');
  }
  return parsed;
}

function snapshotLineToBulletinPdfLine(line: OfficialBulletinSnapshotV1Line): BulletinPdfLine {
  return {
    id: line.id,
    bulletinId: line.bulletinId,
    subjectId: line.subjectId,
    subjectName: line.subjectName,
    subjectCode: line.subjectCode,
    subjectTypeId: line.subjectTypeId,
    subjectTypeName: line.subjectTypeName,
    sortOrder: line.sortOrder,
    coefficient: snapshotDecimalToNumber(line.coefficient),
    average: snapshotDecimalToNumber(line.average),
    teacherName: line.teacherName,
    teacherLastName: line.teacherLastName,
    teacherFirstNames: line.teacherFirstNames,
    interrogation: snapshotDecimalToNumber(line.interrogation),
    devoir: snapshotDecimalToNumber(line.devoir),
    composition: snapshotDecimalToNumber(line.composition),
    classAverage: snapshotDecimalToNumber(line.classAverage),
    teacherComment: line.teacherComment,
    rank: line.rank,
  };
}

export async function createOfficialBulletinPdfFromSnapshotV1(input: {
  readonly snapshot: OfficialBulletinSnapshotV1;
  readonly renderAssets: OfficialBulletinSnapshotRenderAssetsV1;
  readonly qrPngBytes: Uint8Array;
  readonly officialNumber: string;
  readonly copyLabel: 'DUPLICATA' | null;
}): Promise<Uint8Array> {
  const { pdf } = input.snapshot;
  const lines = pdf.subjectGroups.flatMap((group) => group.lines.map(snapshotLineToBulletinPdfLine));
  const data: BulletinPdfData = {
    id: pdf.id,
    schoolId: input.snapshot.schoolId,
    studentId: pdf.studentId,
    studentName: pdf.studentName,
    studentMatricule: pdf.studentMatricule,
    studentGender: pdf.studentGender,
    studentStatus: pdf.studentStatus,
    classId: pdf.classId,
    className: pdf.className,
    classTeacherName: pdf.classTeacherName,
    classTeacherLastName: pdf.classTeacherLastName,
    classTeacherFirstNames: pdf.classTeacherFirstNames,
    classStudentCount: pdf.classStudentCount,
    schoolName: pdf.schoolName,
    principalName: pdf.principalName,
    principalGender: pdf.principalGender,
    schoolHasLycee: pdf.schoolHasLycee,
    school: pdf.school,
    schoolYearId: pdf.schoolYearId,
    schoolYearName: pdf.schoolYearName,
    termId: pdf.termId,
    termName: pdf.termName,
    termStartDate: pdf.termStartDate,
    termEndDate: pdf.termEndDate,
    average: snapshotDecimalToNumber(pdf.average),
    totalPoints: Number(pdf.totalPoints.value),
    totalCoefficients: Number(pdf.totalCoefficients.value),
    rank: pdf.rank,
    annualAverage: snapshotDecimalToNumber(pdf.annualAverage),
    annualRank: pdf.annualRank,
    promotionThreshold: snapshotDecimalToNumber(pdf.promotionThreshold),
    promotionDecision: pdf.promotionDecision,
    examMention: pdf.examMention,
    mention: pdf.mention,
    appreciation: pdf.appreciation,
    absences: pdf.absences,
    retards: pdf.retards,
    classHighestAverage: snapshotDecimalToNumber(pdf.classHighestAverage),
    classLowestAverage: snapshotDecimalToNumber(pdf.classLowestAverage),
    classAverage: snapshotDecimalToNumber(pdf.classAverage),
    generatedAt: pdf.generatedAt,
    lines,
    subjectGroups: pdf.subjectGroups.map((group) => ({
      subjectTypeId: group.subjectTypeId,
      subjectTypeName: group.subjectTypeName,
      sortOrder: group.sortOrder,
      lines: group.lines.map(snapshotLineToBulletinPdfLine),
    })),
    previousPeriodSummaries: pdf.previousPeriodSummaries.map((period) => ({
      termId: period.termId,
      label: period.label,
      average: snapshotDecimalToNumber(period.average),
      rank: period.rank,
    })),
  };

  return createBulletinPdfDocument(data, undefined, {
    archivedRenderAssets: {
      fonts: {
        regular: input.renderAssets.fonts.regular.bytes,
        bold: input.renderAssets.fonts.bold.bytes,
        boldItalic: input.renderAssets.fonts.boldItalic.bytes,
      },
      logo: input.renderAssets.logo
        ? {
          bytes: input.renderAssets.logo.bytes,
          mediaType: input.renderAssets.logo.mediaType,
        }
        : null,
    },
    officialMark: {
      qrPngBytes: input.qrPngBytes,
      officialNumber: input.officialNumber,
      copyLabel: input.copyLabel,
    },
    creationDate: new Date(pdf.generatedAt),
  });
}

interface RegisterBulletinPdfRouteOptions {
  resolveActor: (req: any) => Promise<BulletinPdfActor | null>;
  automaticIssuanceEnabled?: () => boolean;
  readOfficialPdfPolicy?: (input: {
    request: any;
    schoolId: number;
    studentId: number;
    academicYearId: number;
    termId: number;
    sourceBulletinId: number;
  }) => Promise<'block_historical' | 'block_unknown_official' | 'allow_historical_when_feature_off'>;
  dataProvider?: BulletinPdfDataProvider;
  pdfGenerator?: (data: BulletinPdfData) => Promise<Uint8Array>;
  template?: Partial<BulletinPdfTemplate>;
  verifyMiddleware?: express.RequestHandler;
  detailAccessMiddleware?: express.RequestHandler;
  batchAccessMiddleware?: express.RequestHandler;
}

const requireBulletinSuperAdmin: express.RequestHandler = (req: any, res, next) => {
  if (req.user?.role !== 'super_admin' && req.user?.role !== 'school_admin' && req.user?.role !== 'school_accountant') {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return next();
};

export const registerBulletinPdfRoute = (app: express.Express, options: RegisterBulletinPdfRouteOptions) => {
  const {
    resolveActor,
    automaticIssuanceEnabled = () => false,
    readOfficialPdfPolicy,
    dataProvider = createDbBulletinPdfDataProvider(),
    pdfGenerator,
    template,
    verifyMiddleware = verifyToken as any,
    detailAccessMiddleware = requireBulletinSuperAdmin as any,
    batchAccessMiddleware = detailAccessMiddleware,
  } = options;

  const buildPdf = pdfGenerator ?? ((data: BulletinPdfData) => createBulletinPdfDocument(data, template));
  const historicalPdfAllowed = async (
    request: any,
    actor: BulletinPdfActor,
    bulletin: BulletinPdfData,
  ): Promise<{ allowed: boolean; status?: number; code?: string; error?: string }> => {
    if (!readOfficialPdfPolicy) {
      return {
        allowed: false,
        status: 503,
        code: 'OFFICIAL_BULLETIN_PDF_POLICY_UNAVAILABLE',
        error: 'The PostgreSQL historical PDF policy is not configured.',
      };
    }
    if (actor.role !== 'school_admin' && actor.role !== 'super_admin') {
      return {
        allowed: false,
        status: 403,
        code: 'OFFICIAL_BULLETIN_POLICY_AUTHORIZATION_REQUIRED',
        error: 'This role cannot sign the official registry PDF policy assertion.',
      };
    }
    if (
      !Number.isSafeInteger(bulletin.schoolId)
      || !Number.isSafeInteger(bulletin.studentId)
      || !Number.isSafeInteger(bulletin.schoolYearId)
      || !Number.isSafeInteger(bulletin.termId)
    ) {
      return {
        allowed: false,
        status: 503,
        code: 'OFFICIAL_BULLETIN_PDF_POLICY_UNAVAILABLE',
        error: 'The historical bulletin does not have a complete official identity.',
      };
    }
    let policy: Awaited<ReturnType<NonNullable<typeof readOfficialPdfPolicy>>>;
    try {
      policy = await readOfficialPdfPolicy({
        request,
        schoolId: bulletin.schoolId!,
        studentId: bulletin.studentId,
        academicYearId: bulletin.schoolYearId,
        termId: bulletin.termId,
        sourceBulletinId: bulletin.id,
      });
    } catch (error) {
      console.error('Official historical PDF policy lookup failed:', error);
      return {
        allowed: false,
        status: 503,
        code: 'OFFICIAL_BULLETIN_PDF_POLICY_UNAVAILABLE',
        error: 'The PostgreSQL historical PDF policy could not be confirmed.',
      };
    }
    const allowed = policy === 'allow_historical_when_feature_off'
      && !automaticIssuanceEnabled();
    return allowed
      ? { allowed: true }
      : {
        allowed: false,
        status: 409,
        code: policy === 'block_unknown_official'
          ? 'OFFICIAL_BULLETIN_HISTORICAL_PDF_BLOCKED_UNKNOWN_STATE'
          : 'OFFICIAL_BULLETIN_HISTORICAL_PDF_BLOCKED',
        error: 'The official registry policy does not allow this historical PDF.',
      };
  };

  app.get('/api/bulletins/pdf/batch', verifyMiddleware, batchAccessMiddleware, async (req: any, res) => {
    try {
      const actor = await resolveActor(req);
      if (!actor) return res.status(404).json({ error: 'User not found' });
      const rawIds = String(req.query.ids || '')
        .split(',')
        .map((value: string) => Number(value.trim()))
        .filter((value: number) => Number.isInteger(value) && value > 0);

      const bulletinIds = Array.from(new Set(rawIds));
      if (bulletinIds.length === 0) {
        return res.status(400).json({ error: 'At least one valid bulletin id is required' });
      }

      const mergedPdf = await PDFDocument.create();
      let mergedCount = 0;

      for (const bulletinId of bulletinIds) {
        const bulletin = await dataProvider.getById(actor, bulletinId);
        if (!bulletin) {
          if (actor.role === 'school_admin' || actor.role === 'school_accountant') {
            return res.status(403).json({ error: 'Forbidden' });
          }
          continue;
        }
        const pdfPolicy = await historicalPdfAllowed(req, actor, bulletin);
        if (!pdfPolicy.allowed) {
          return res.status(pdfPolicy.status ?? 503).json({
            error: pdfPolicy.error,
            code: pdfPolicy.code,
          });
        }

        const pdfBytes = await buildPdf(bulletin);
        const sourcePdf = await PDFDocument.load(pdfBytes);
        const copiedPages = await mergedPdf.copyPages(sourcePdf, sourcePdf.getPageIndices());
        copiedPages.forEach((page) => mergedPdf.addPage(page));
        mergedCount += 1;
      }

      if (mergedCount === 0) {
        return res.status(404).json({ error: 'No accessible bulletins found for provided ids' });
      }

      const mergedBytes = await mergedPdf.save({ useObjectStreams: false });
      const fileName = `bulletins-batch-${Date.now()}.pdf`;

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
      return res.status(200).send(Buffer.from(mergedBytes));
    } catch (err) {
      console.error('Failed to generate batch bulletin PDF:', err);
      const message = err instanceof Error && err.message
        ? `Failed to generate batch bulletin PDF: ${err.message}`
        : 'Failed to generate batch bulletin PDF';
      return res.status(500).json({ error: message });
    }
  });

  app.get('/api/bulletins/:id/pdf', verifyMiddleware, detailAccessMiddleware, async (req: any, res) => {
    try {
      const actor = await resolveActor(req);
      if (!actor) return res.status(404).json({ error: 'User not found' });
      const bulletinId = Number(req.params.id);
      if (!Number.isInteger(bulletinId) || bulletinId <= 0) {
        return res.status(400).json({ error: 'Invalid bulletin id' });
      }

      const bulletin = await dataProvider.getById(actor, bulletinId);
      if (!bulletin) {
        return res.status(404).json({ error: 'Bulletin not found' });
      }
      const pdfPolicy = await historicalPdfAllowed(req, actor, bulletin);
      if (!pdfPolicy.allowed) {
        return res.status(pdfPolicy.status ?? 503).json({
          error: pdfPolicy.error,
          code: pdfPolicy.code,
        });
      }

      const pdfBytes = await buildPdf(bulletin);
      const fileName = `bulletin-${bulletin.id}.pdf`;

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
      res.status(200).send(Buffer.from(pdfBytes));
    } catch (err) {
      console.error('Failed to generate bulletin PDF:', err);
      const message = err instanceof Error && err.message
        ? `Failed to generate bulletin PDF: ${err.message}`
        : 'Failed to generate bulletin PDF';
      res.status(500).json({ error: message });
    }
  });
};
