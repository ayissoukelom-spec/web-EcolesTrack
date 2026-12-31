import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, LoaderCircle, ShieldCheck } from 'lucide-react';
import type {
  BulletinDetail,
  BulletinListFilters,
  BulletinListItem,
  BulletinTermOption,
  Class,
  Evaluation,
  Grade,
  School,
  Student,
  UserRole,
} from '../types.ts';
import {
  fetchBulletinDetail,
  fetchOfficialBulletinIssuanceStatus,
  apiFetch,
  apiFetchBlob,
  type OfficialBulletinIssuanceDownloadReference,
  type MonthlyBulletinDetail,
  type MonthlyBulletinGenerationResult,
  type MonthlyBulletinListItem,
} from '../lib/api.ts';
import { assertOfficialPdfBlob, downloadBlob } from '../lib/downloadBlob.ts';
import { useAuth } from '../contexts/AuthContext.tsx';
import { useBulletinsList } from '../hooks/useBulletinsList.ts';
import { useBulletinDetail } from '../hooks/useBulletinDetail.ts';
import { useGenerateBulletin } from '../hooks/useGenerateBulletin.ts';
import { useDownloadBulletinPDF } from '../hooks/useDownloadBulletinPDF.ts';
import BulletinsList from './bulletins/BulletinsList.tsx';
import BulletinDetailView from './bulletins/BulletinDetail.tsx';
import BulletinActions from './bulletins/BulletinActions.tsx';
import {
  calculateClassAverage,
  calculateSubjectBreakdownFromCalculationSnapshot,
  calculateTypeWeightedAverage,
  findSubjectsMissingValidComposition,
  formatMissingCompositionMessage,
  getBulletinCalculationType,
  normalizeEvaluationSchoolDate,
  normalizeEvaluationType,
  findSubjectsMissingValidMonthlyEvaluation,
  resolveSubjectCoefficientFromMonthlyEvaluations,
  selectBulletinEvaluationsForMonth,
} from '../lib/bulletinService.ts';
import {
  subjectRuleKey,
  type InterrogationBySubject,
  type InterrogationRule,
} from '../lib/bulletinCalculation.ts';

interface BulletinsViewProps {
  schoolsList: School[];
  schoolFilterId?: number | null;
  onSchoolFilterChange?: (schoolId: number | null) => void;
  classesList: Class[];
  studentsList: Student[];
  evaluationsList: Evaluation[];
  gradesList: Grade[];
  teacherClassIds?: number[];
  studentsLoadState?: 'loading' | 'ready' | 'error';
  studentLoadError?: string | null;
  classesLoadState?: 'loading' | 'ready' | 'error';
  classLoadError?: string | null;
  evaluationsLoadState?: 'loading' | 'ready' | 'error';
  evaluationLoadError?: string | null;
  gradesLoadState?: 'loading' | 'ready' | 'error';
  gradeLoadError?: string | null;
}

const parentCacheKey = (uid: string) => `ecoletrack_parent_bulletin_ids_${uid}`;

const isPositiveSubjectId = (value: number | null | undefined): value is number => (
  Number.isSafeInteger(value) && Number(value) > 0
);

type InterrogationCandidateEvaluation = Pick<Evaluation, 'id' | 'subjectId'>;

const createAllInterrogationRules = (evaluations: InterrogationCandidateEvaluation[]): InterrogationBySubject => {
  const rules: InterrogationBySubject = {};
  evaluations.forEach((evaluation) => {
    if (isPositiveSubjectId(evaluation.subjectId)) {
      rules[subjectRuleKey(evaluation.subjectId)] = { mode: 'all' };
    }
  });
  return rules;
};

const getInterrogationCandidateCounts = (evaluations: InterrogationCandidateEvaluation[]): Map<number, number> => {
  const evaluationIdsBySubject = new Map<number, Set<number>>();
  evaluations.forEach((evaluation) => {
    if (!isPositiveSubjectId(evaluation.subjectId)) return;
    const ids = evaluationIdsBySubject.get(evaluation.subjectId) ?? new Set<number>();
    ids.add(evaluation.id);
    evaluationIdsBySubject.set(evaluation.subjectId, ids);
  });
  return new Map(Array.from(evaluationIdsBySubject, ([subjectId, ids]) => [subjectId, ids.size]));
};

const reconcileInterrogationRules = (
  evaluations: InterrogationCandidateEvaluation[],
  existingRules: InterrogationBySubject,
): { rules: InterrogationBySubject; adjusted: boolean } => {
  const rules: InterrogationBySubject = {};
  const candidateCounts = getInterrogationCandidateCounts(evaluations);
  let adjusted = false;
  candidateCounts.forEach((count, subjectId) => {
    const key = subjectRuleKey(subjectId);
    const existing = existingRules[key];
    if (existing?.mode === 'best_n' && existing.count >= count) {
      rules[key] = { mode: 'all' };
      adjusted = true;
      return;
    }
    rules[key] = existing ?? { mode: 'all' };
  });
  if (Object.entries(existingRules).some(([key, rule]) => !(key in rules) && rule.mode === 'best_n')) adjusted = true;
  return { rules, adjusted };
};

const getEffectiveInterrogationRules = (
  evaluations: InterrogationCandidateEvaluation[],
  configuredRules: InterrogationBySubject,
): InterrogationBySubject => {
  const effective: InterrogationBySubject = {};
  const candidateCounts = getInterrogationCandidateCounts(evaluations);
  candidateCounts.forEach((count, subjectId) => {
    const key = subjectRuleKey(subjectId);
    const rule = configuredRules[key];
    effective[key] = rule?.mode === 'best_n' && rule.count < count
      ? rule
      : { mode: 'all' };
  });
  return effective;
};

interface OfficialBulletinAvailability {
  canReadHistory: boolean;
  canIssue: boolean;
  issueCode: string | null;
}

type OfficialBulletinHistoryState =
  | 'not_issued_confirmed'
  | 'not_finalized'
  | 'issued'
  | 'replaced'
  | 'revoked';

interface OfficialBulletinHistoryIssuance {
  versionId: number;
  issuanceId: number;
  attemptNumber: number;
  copyKind: 'first' | 'duplicate';
  copyNumber: number;
  status: string;
  idempotencyKey: string;
  downloadStatus: string;
}

interface OfficialBulletinPreparation {
  preparationId: string;
  state: 'reserved' | 'prepared' | 'published' | 'completed' | 'abandoned';
  createdAt: string;
  closureReasonCode: string | null;
  canResumeByCurrentActor: boolean;
  canAbandonByCurrentActor: boolean;
}

interface OfficialBulletinHistory {
  state: OfficialBulletinHistoryState;
  officialBulletinId: number | null;
  versions: Array<{
    id: number;
    versionNumber: number;
    status: string;
  }>;
  issuances: OfficialBulletinHistoryIssuance[];
  preparations: OfficialBulletinPreparation[];
}

type BulletinHistoryType = 'all' | 'classic' | 'monthly';
type MonthlyEvaluationTypeFilter = 'all' | 'interrogation' | 'devoir' | 'evaluation_mensuelle' | 'composition';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function parseRecordArray(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) throw new Error('Le snapshot du bulletin mensuel est invalide.');
  const records: Array<Record<string, unknown>> = [];
  value.forEach((entry) => {
    if (!isRecord(entry)) throw new Error('Le snapshot du bulletin mensuel est invalide.');
    records.push(entry);
  });
  return records;
}

function parseStringField(value: unknown): string {
  if (typeof value !== 'string') throw new Error('La réponse mensuelle est invalide.');
  return value;
}

function parseNullableStringField(value: unknown): string | null {
  return value === null ? null : parseStringField(value);
}

function parsePositiveIntegerField(value: unknown): number {
  if (!isPositiveInteger(value)) throw new Error('La réponse mensuelle est invalide.');
  return value;
}

function parseNullablePositiveIntegerField(value: unknown): number | null {
  return value === null ? null : parsePositiveIntegerField(value);
}

function parseFiniteNumberField(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('La réponse mensuelle est invalide.');
  return value;
}

function parseNullableFiniteNumberField(value: unknown): number | null {
  return value === null ? null : parseFiniteNumberField(value);
}

function parseNonNegativeIntegerField(value: unknown): number {
  if (!isNonNegativeSafeInteger(value)) throw new Error('La réponse mensuelle est invalide.');
  return value;
}

function parseMonthlyBulletinListItem(value: unknown): MonthlyBulletinListItem {
  if (!isRecord(value)) {
    throw new Error('La réponse de l’historique mensuel est invalide.');
  }
  const id = parseStringField(value.id);
  if (!id) throw new Error('La réponse de l’historique mensuel est invalide.');
  const schoolId = parsePositiveIntegerField(value.schoolId);
  const studentId = parsePositiveIntegerField(value.studentId);
  const studentName = parseStringField(value.studentName);
  const classId = parsePositiveIntegerField(value.classId);
  const className = parseStringField(value.className);
  const schoolYearId = parsePositiveIntegerField(value.schoolYearId);
  const schoolYearName = parseStringField(value.schoolYearName);
  const termId = parseNullablePositiveIntegerField(value.termId);
  const termName = parseNullableStringField(value.termName);
  const periodMonth = parseStringField(value.periodMonth);
  if (!/^\d{4}-\d{2}-01$/.test(periodMonth)) throw new Error('La réponse de l’historique mensuel est invalide.');
  const average = parseNullableFiniteNumberField(value.average);
  const rank = parseNullablePositiveIntegerField(value.rank);
  const generatedAt = parseStringField(value.generatedAt);
  const createdAt = parseStringField(value.createdAt);

  return {
    id,
    schoolId,
    studentId,
    studentName,
    classId,
    className,
    schoolYearId,
    schoolYearName,
    termId,
    termName,
    periodMonth,
    average,
    rank,
    generatedAt,
    createdAt,
  };
}

function parseMonthlyBulletinDetail(value: unknown): MonthlyBulletinDetail {
  if (!isRecord(value)) {
    throw new Error('Le détail du bulletin mensuel est invalide.');
  }
  const evaluationSelectionSnapshot = parseRecordArray(value.evaluationSelectionSnapshot);
  const subjectResultsSnapshot = parseRecordArray(value.subjectResultsSnapshot);
  const calculationParametersSnapshot = value.calculationParametersSnapshot;
  if (!isRecord(calculationParametersSnapshot)) throw new Error('Le détail du bulletin mensuel est invalide.');
  const classHighestAverage = parseNullableFiniteNumberField(value.classHighestAverage);
  const classLowestAverage = parseNullableFiniteNumberField(value.classLowestAverage);
  const classAverage = parseNullableFiniteNumberField(value.classAverage);
  const totalPoints = parseFiniteNumberField(value.totalPoints);
  const totalCoefficients = parseFiniteNumberField(value.totalCoefficients);
  const unjustifiedAbsencesCount = parseNonNegativeIntegerField(value.unjustifiedAbsencesCount);
  const unjustifiedLateArrivalMinutes = parseNonNegativeIntegerField(value.unjustifiedLateArrivalMinutes);
  const appreciation = parseNullableStringField(value.appreciation);
  const generationId = parseNullablePositiveIntegerField(value.generationId);

  return {
    ...parseMonthlyBulletinListItem(value),
    classHighestAverage,
    classLowestAverage,
    classAverage,
    totalPoints,
    totalCoefficients,
    unjustifiedAbsencesCount,
    unjustifiedLateArrivalMinutes,
    appreciation,
    evaluationSelectionSnapshot,
    subjectResultsSnapshot,
    calculationParametersSnapshot,
    generationId,
  };
}

function isOfficialCopyKind(value: unknown): value is 'first' | 'duplicate' {
  return value === 'first' || value === 'duplicate';
}

function latestOfficialDownloadReference(
  history: OfficialBulletinHistory,
  schoolId: number,
): OfficialBulletinIssuanceDownloadReference | null {
  if (!['issued', 'replaced'].includes(history.state) || !history.officialBulletinId) return null;
  const latestValidVersion = history.versions
    .filter((version) => ['issued', 'replaced'].includes(version.status))
    .sort((left, right) => right.versionNumber - left.versionNumber)[0];
  if (!latestValidVersion) return null;
  const issuance = history.issuances
    .filter((entry) => entry.versionId === latestValidVersion.id
      && entry.status === 'completed'
      && (entry.copyKind === 'first' || entry.copyKind === 'duplicate'))
    .sort((left, right) => right.copyNumber - left.copyNumber
      || right.attemptNumber - left.attemptNumber)[0];
  if (!issuance) return null;
  return {
    schoolId,
    officialBulletinId: history.officialBulletinId,
    versionId: issuance.versionId,
    issuanceId: issuance.issuanceId,
    idempotencyKey: issuance.idempotencyKey,
    copyKind: issuance.copyKind,
    copyNumber: issuance.copyNumber,
  };
}

function noOfficialDownloadMessage(history: OfficialBulletinHistory, bulletinId: number): string {
  if (history.state === 'not_issued_confirmed') {
    return `Aucune émission officielle n’existe pour le bulletin ${bulletinId}.`;
  }
  if (history.state === 'not_finalized') {
    return `L’émission officielle du bulletin ${bulletinId} n’est pas encore finalisée ou publiée.`;
  }
  if (history.state === 'revoked') {
    return `L’émission officielle du bulletin ${bulletinId} a été révoquée; son PDF n’est pas disponible.`;
  }
  const latestVersion = history.versions
    .filter((version) => ['issued', 'replaced'].includes(version.status))
    .sort((left, right) => right.versionNumber - left.versionNumber)[0];
  if (!latestVersion) {
    return `L’historique officiel du bulletin ${bulletinId} ne confirme aucune version publiée.`;
  }
  return `La version officielle ${latestVersion.versionNumber} du bulletin ${bulletinId} ne possède aucune émission terminée confirmée.`;
}

function parseOfficialBulletinHistory(value: unknown): OfficialBulletinHistory {
  const identityMissing = isRecord(value) && value.officialBulletinId == null;
  if (!isRecord(value)
    || ![
      'not_issued_confirmed',
      'not_finalized',
      'issued',
      'replaced',
      'revoked',
    ].includes(String(value.state))
    || (!identityMissing && !isPositiveInteger(value.officialBulletinId))
    || (identityMissing
      && !['not_issued_confirmed', 'not_finalized'].includes(String(value.state)))
    || !Array.isArray(value.versions)
    || !Array.isArray(value.issuances)
    || !Array.isArray(value.preparations)
  ) {
    throw new Error('La réponse d’historique officiel est invalide.');
  }

  const versions = value.versions.map((entry) => {
    if (!isRecord(entry)
      || !isPositiveInteger(entry.id)
      || !isPositiveInteger(entry.versionNumber)
      || typeof entry.status !== 'string'
    ) throw new Error('La réponse contient une version officielle invalide.');
    return {
      id: entry.id,
      versionNumber: entry.versionNumber,
      status: entry.status,
    };
  });
  const issuances = value.issuances.map((entry) => {
    if (!isRecord(entry)
      || !isPositiveInteger(entry.id)
      || !isPositiveInteger(entry.versionId)
      || !isPositiveInteger(entry.attemptNumber)
      || !isOfficialCopyKind(entry.copyKind)
      || !isPositiveInteger(entry.copyNumber)
      || typeof entry.status !== 'string'
      || typeof entry.idempotencyKey !== 'string'
      || !entry.idempotencyKey
      || typeof entry.downloadStatus !== 'string'
    ) throw new Error('La réponse contient une émission officielle invalide.');
    return {
      versionId: entry.versionId,
      issuanceId: entry.id,
      attemptNumber: entry.attemptNumber,
      copyKind: entry.copyKind,
      copyNumber: entry.copyNumber,
      status: entry.status,
      idempotencyKey: entry.idempotencyKey,
      downloadStatus: entry.downloadStatus,
    };
  });
  const preparations = value.preparations.map((entry) => {
    if (!isRecord(entry)
      || typeof entry.preparationId !== 'string'
      || !entry.preparationId
      || !['reserved', 'prepared', 'published', 'completed', 'abandoned'].includes(String(entry.state))
      || typeof entry.createdAt !== 'string'
      || !(entry.closureReasonCode === null || typeof entry.closureReasonCode === 'string')
      || typeof entry.canResumeByCurrentActor !== 'boolean'
      || typeof entry.canAbandonByCurrentActor !== 'boolean'
    ) throw new Error('La réponse contient une préparation officielle invalide.');
    return {
      preparationId: entry.preparationId,
      state: entry.state as OfficialBulletinPreparation['state'],
      createdAt: entry.createdAt,
      closureReasonCode: typeof entry.closureReasonCode === 'string' ? entry.closureReasonCode : null,
      canResumeByCurrentActor: entry.canResumeByCurrentActor,
      canAbandonByCurrentActor: entry.canAbandonByCurrentActor,
    };
  });

  return {
    state: value.state as OfficialBulletinHistoryState,
    officialBulletinId: identityMissing ? null : value.officialBulletinId as number,
    versions,
    issuances,
    preparations,
  };
}

function officialBulletinErrorMessage(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code ?? '')
    : '';
  if (code === 'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED') {
    return 'Les écritures officielles sont verrouillées par configuration serveur.';
  }
  if (code === 'OFFICIAL_BULLETIN_LOCAL_ISSUANCE_NOT_ALLOWED') {
    return 'L’activation locale est refusée : vérifiez l’autorisation, la base locale et les clés sécurisées.';
  }
  if (code === 'OFFICIAL_BULLETIN_CONFIGURATION_REQUIRED') {
    return 'La configuration sécurisée du registre officiel est incomplète.';
  }
  if (code === 'OFFICIAL_BULLETIN_ISSUANCE_BLOCKED') {
    return 'Cette opération est bloquée et ne peut pas être reprise automatiquement.';
  }
  if (code === 'OFFICIAL_BULLETIN_NOT_FOUND') {
    return 'Aucune opération officielle correspondante n’a été trouvée pour cet établissement.';
  }
  if (code === 'OFFICIAL_BULLETIN_ALREADY_ISSUED') {
    return 'Une première émission officielle existe déjà pour ce bulletin.';
  }
  if (code === 'OFFICIAL_BULLETIN_ISSUANCE_MISMATCH') {
    return error instanceof Error && error.message.startsWith('Le DUPLICATA est refusé')
      ? error.message
      : 'La version officielle ne correspond pas au bulletin ou à l’établissement autorisé.';
  }
  if (code === 'OFFICIAL_BULLETIN_HISTORY_UNAVAILABLE') {
    return 'L’historique officiel ne permet pas de confirmer l’absence d’une préparation en cours.';
  }
  if (code === 'OFFICIAL_BULLETIN_ARCHIVE_UNAVAILABLE'
    || code === 'OFFICIAL_BULLETIN_OPERATION_UNAVAILABLE'
    || code === 'OFFICIAL_BULLETIN_RECOVERY_UNAVAILABLE'
    || code === 'OFFICIAL_BULLETIN_HISTORY_UNAVAILABLE') {
    return 'Le service officiel est temporairement indisponible.';
  }
  if (code === 'OFFICIAL_BULLETIN_ARCHIVE_RECOVERY_UNVERIFIABLE') {
    return 'L’archive officielle ne peut pas être vérifiée; aucun PDF n’a été remis.';
  }
  if (code === 'OFFICIAL_BULLETIN_PDF_RECOVERY_UNAVAILABLE') {
    return 'Le serveur ne peut pas confirmer la récupération du PDF officiel; aucun PDF n’a été remis.';
  }
  return error instanceof Error && error.message
    ? error.message
    : 'Une erreur est survenue pendant l’opération officielle.';
}

const parseNumericScore = (score: string | number | null | undefined): number | null => {
  if (score == null) return null;
  const normalized = String(score).trim().replace(',', '.');
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
};

const toParentListItem = (detail: BulletinDetail): BulletinListItem => ({
  id: detail.id,
  studentId: detail.studentId,
  studentName: detail.studentName,
  classId: detail.classId,
  className: detail.className,
  schoolYearId: detail.schoolYearId,
  schoolYearName: detail.schoolYearName,
  termId: detail.termId,
  termName: detail.termName,
  average: detail.average,
  rank: detail.rank,
  mention: detail.mention,
  appreciation: detail.appreciation,
  generatedAt: detail.generatedAt,
  createdAt: detail.createdAt,
  updatedAt: detail.updatedAt,
});

function getTermMonthOptions(startDate?: string | null, endDate?: string | null) {
  const start = String(startDate ?? '').slice(0, 10);
  const end = String(endDate ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) {
    return [];
  }
  const startParts = start.split('-').map(Number);
  const endParts = end.split('-').map(Number);
  const isValidDate = (parts: number[]) => {
    const parsed = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return parsed.getUTCFullYear() === parts[0]
      && parsed.getUTCMonth() + 1 === parts[1]
      && parsed.getUTCDate() === parts[2];
  };
  if (!isValidDate(startParts) || !isValidDate(endParts)) return [];
  const cursor = new Date(Date.UTC(startParts[0], startParts[1] - 1, 1));
  const last = Date.UTC(endParts[0], endParts[1] - 1, 1);
  const options: Array<{ value: string; label: string }> = [];
  while (cursor.getTime() <= last) {
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth() + 1;
    const value = `${year}-${String(month).padStart(2, '0')}-01`;
    options.push({
      value,
      label: cursor.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    });
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return options;
}

export default function BulletinsView({
  schoolsList,
  schoolFilterId,
  onSchoolFilterChange,
  classesList,
  studentsList: allStudentsList,
  evaluationsList: allEvaluationsList,
  gradesList: allGradesList,
  teacherClassIds = [],
  studentsLoadState = 'ready',
  studentLoadError = null,
  classesLoadState = 'ready',
  classLoadError = null,
  evaluationsLoadState = 'ready',
  evaluationLoadError = null,
  gradesLoadState = 'ready',
  gradeLoadError = null,
}: BulletinsViewProps) {
  const { role, user: simulated, activeSchoolId } = useAuth();
  const currentRole: UserRole = role as UserRole;
  const canGenerate = currentRole === 'school_admin' || currentRole === 'school_accountant' || currentRole === 'super_admin';
  const canList = currentRole === 'school_admin' || currentRole === 'school_accountant' || currentRole === 'super_admin' || currentRole === 'teacher' || currentRole === 'parent';
  const isTeacher = currentRole === 'teacher';
  const isParent = currentRole === 'parent';
  const canAccessMonthlyHistory = currentRole === 'super_admin' || currentRole === 'school_admin';
  const selectedSchoolId = currentRole === 'super_admin' ? schoolFilterId ?? null : null;
  const studentsList = selectedSchoolId == null
    ? allStudentsList
    : allStudentsList.filter((student) => student.schoolId === selectedSchoolId);
  const evaluationsList = selectedSchoolId == null
    ? allEvaluationsList
    : allEvaluationsList.filter((evaluation) => evaluation.schoolId === selectedSchoolId);
  const evaluationIds = new Set(evaluationsList.map((evaluation) => evaluation.id));
  const studentIds = new Set(studentsList.map((student) => student.id));
  const gradesList = selectedSchoolId == null
    ? allGradesList
    : allGradesList.filter((grade) => evaluationIds.has(grade.evaluationId) && studentIds.has(grade.studentId));

  const [filters, setFilters] = useState<{ classId?: number; studentId?: number; termId?: number }>({});
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedMonthlyId, setSelectedMonthlyId] = useState<string | null>(null);
  const [monthlyDetail, setMonthlyDetail] = useState<MonthlyBulletinDetail | null>(null);
  const [monthlyDetailLoading, setMonthlyDetailLoading] = useState(false);
  const [monthlyDetailError, setMonthlyDetailError] = useState<string | null>(null);
  const monthlyDetailRequestRef = useRef(0);
  const [selectedBatchIds, setSelectedBatchIds] = useState<number[]>([]);
  const [localGenerateSchoolId, setLocalGenerateSchoolId] = useState<string>('');
  const generateSchoolId = currentRole === 'super_admin' && schoolFilterId !== undefined
    ? schoolFilterId == null ? '' : String(schoolFilterId)
    : localGenerateSchoolId;
  const updateGenerateSchoolId = (value: string) => {
    setLocalGenerateSchoolId(value);
    if (currentRole === 'super_admin') {
      onSchoolFilterChange?.(value ? Number(value) : null);
    }
  };
  const [generateClassId, setGenerateClassId] = useState<string>('');
  const [generateStudentId, setGenerateStudentId] = useState<string>('');
  const [generateTermId, setGenerateTermId] = useState<string>('');
  const [generateMonthId, setGenerateMonthId] = useState<string>('');
  const [evaluationTypeFilter, setEvaluationTypeFilter] = useState<MonthlyEvaluationTypeFilter>('all');
  const [interrogationRuleConfiguration, setInterrogationRuleConfiguration] = useState<'classic' | 'monthly'>('classic');
  const [classicInterrogationRulesState, setClassicInterrogationRulesState] = useState<{
    contextKey: string;
    rules: InterrogationBySubject;
  }>({ contextKey: '', rules: {} });
  const [monthlyInterrogationRulesState, setMonthlyInterrogationRulesState] = useState<{
    contextKey: string;
    rules: InterrogationBySubject;
  }>({ contextKey: '', rules: {} });
  const [interrogationRulesNotice, setInterrogationRulesNotice] = useState<string | null>(null);
  const [monthlySelectionState, setMonthlySelectionState] = useState<{ contextKey: string; ids: number[] }>({
    contextKey: '',
    ids: [],
  });
  const [historyTypeFilter, setHistoryTypeFilter] = useState<BulletinHistoryType>('all');
  const [historySchoolYearId, setHistorySchoolYearId] = useState('');
  const [historyPeriodMonth, setHistoryPeriodMonth] = useState('');
  const [monthlyHistoryItems, setMonthlyHistoryItems] = useState<MonthlyBulletinListItem[]>([]);
  const [monthlyHistoryTotal, setMonthlyHistoryTotal] = useState(0);
  const [monthlyHistoryLoading, setMonthlyHistoryLoading] = useState(false);
  const [monthlyHistoryError, setMonthlyHistoryError] = useState<string | null>(null);
  const monthlyHistoryRequestRef = useRef(0);
  const [monthlyHistoryRefreshKey, setMonthlyHistoryRefreshKey] = useState(0);
  const [pendingClassGenerationScopes, setPendingClassGenerationScopes] = useState<Record<string, boolean>>({});
  const [schoolScopedClasses, setSchoolScopedClasses] = useState<Class[] | null>(null);
  const [schoolScopedClassesLoading, setSchoolScopedClassesLoading] = useState(false);
  const [schoolScopedClassesError, setSchoolScopedClassesError] = useState<string | null>(null);
  const schoolClassesRequestRef = useRef(0);
  const [lookupIdInput, setLookupIdInput] = useState('');
  const [termsFromApi, setTermsFromApi] = useState<Array<{ id: number; name: string; startDate?: string | null; endDate?: string | null }>>([]);
  const [availableTermIds, setAvailableTermIds] = useState<number[]>([]);
  useEffect(() => {
    setGenerateClassId('');
    setGenerateStudentId('');
    setGenerateTermId('');
    setGenerateMonthId('');
    setAvailableTermIds([]);
    setSchoolScopedClasses(null);
  }, [generateSchoolId]);
  const [parentKnownItems, setParentKnownItems] = useState<BulletinListItem[]>([]);
  const [lastGeneratedClassSummary, setLastGeneratedClassSummary] = useState<Array<{ id: number; studentName: string; className: string; termName: string }>>([]);
  const [lastGeneratedClassIds, setLastGeneratedClassIds] = useState<number[]>([]);
  const [evaluationValidationOverrides, setEvaluationValidationOverrides] = useState<Record<number, boolean>>({});
  const [validationBusyId, setValidationBusyId] = useState<number | null>(null);
  const [openEvaluationSubjects, setOpenEvaluationSubjects] = useState<Record<string, boolean>>({});
  const allEvaluationsCheckboxRef = useRef<HTMLInputElement | null>(null);

  const visibleClasses = useMemo(() => {
    const schoolScopedClasses = selectedSchoolId == null
      ? classesList
      : classesList.filter((klass) => klass.schoolId === selectedSchoolId
        || (klass.schoolId == null && klass.status?.toLowerCase() === 'approved'));
    if (!isTeacher) return schoolScopedClasses;
    return schoolScopedClasses.filter((c) => teacherClassIds.includes(c.id));
  }, [classesList, isTeacher, selectedSchoolId, teacherClassIds]);

  const historyAcademicYearOptions = useMemo(() => {
    const years = new Map<number, string>();
    visibleClasses.forEach((klass) => {
      if (!Number.isSafeInteger(klass.academicYearId) || klass.academicYearId <= 0) return;
      years.set(klass.academicYearId, klass.yearName || `Année scolaire ${klass.academicYearId}`);
    });
    return Array.from(years.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((left, right) => left.id - right.id);
  }, [visibleClasses]);

  const visibleStudents = useMemo(() => {
    const scopedByClass = filters.classId
      ? studentsList.filter((s) => s.classId === filters.classId)
      : studentsList;

    if (!isTeacher) return scopedByClass;
    return scopedByClass.filter((s) => teacherClassIds.includes(s.classId));
  }, [filters.classId, isTeacher, selectedSchoolId, studentsList, teacherClassIds]);

  const visibleStudentIds = useMemo(() => new Set(visibleStudents.map((student) => student.id)), [visibleStudents]);

  const generateSchools = useMemo(() => {
    if (currentRole === 'super_admin') {
      return schoolsList;
    }
    if (currentRole === 'school_admin' || currentRole === 'school_accountant') {
      return activeSchoolId == null ? [] : schoolsList.filter((school) => school.id === activeSchoolId);
    }

    const classSchoolIds = new Set(
      classesList
        .map((klass) => klass.schoolId)
        .filter((schoolId): schoolId is number => schoolId != null),
    );
    return schoolsList.filter((school) => classSchoolIds.has(school.id));
  }, [activeSchoolId, classesList, currentRole, schoolsList]);

  const generateClasses = useMemo(() => {
    if (currentRole === 'school_admin') {
      return !generateSchoolId || Number(generateSchoolId) === activeSchoolId ? classesList : [];
    }
    if (!generateSchoolId) return classesList;
    return schoolScopedClasses ?? [];
  }, [activeSchoolId, classesList, currentRole, generateSchoolId, schoolScopedClasses]);

  const generateStudents = useMemo(() => {
    const classId = generateClassId ? Number(generateClassId) : null;
    const schoolId = generateSchoolId ? Number(generateSchoolId) : null;

    return studentsList.filter((student) => {
      if (student.isActive === false) return false;
      if (classId != null && student.classId !== classId) return false;
      if (schoolId != null && student.schoolId !== schoolId) return false;
      return true;
    });
  }, [generateClassId, generateSchoolId, studentsList]);

  useEffect(() => {
    setAvailableTermIds([]);
    const schoolId = Number(generateSchoolId);
    if (currentRole === 'school_admin' || !generateSchoolId || !Number.isInteger(schoolId) || schoolId <= 0) {
      schoolClassesRequestRef.current += 1;
      setSchoolScopedClasses(null);
      setSchoolScopedClassesLoading(false);
      setSchoolScopedClassesError(null);
      return;
    }

    const requestId = schoolClassesRequestRef.current + 1;
    schoolClassesRequestRef.current = requestId;
    setSchoolScopedClasses(null);
    setSchoolScopedClassesLoading(true);
    setSchoolScopedClassesError(null);

    apiFetch(`/api/classes?schoolId=${schoolId}`)
      .then((payload) => {
        if (schoolClassesRequestRef.current !== requestId) return;
        setSchoolScopedClasses(Array.isArray(payload) ? payload : []);
      })
      .catch((error: any) => {
        if (schoolClassesRequestRef.current !== requestId) return;
        setSchoolScopedClasses([]);
        setSchoolScopedClassesError(error?.message || 'Impossible de charger les classes de cette ecole.');
      })
      .finally(() => {
        if (schoolClassesRequestRef.current === requestId) {
          setSchoolScopedClassesLoading(false);
        }
      });
  }, [currentRole, generateSchoolId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const selectedClass = generateClasses.find((klass) => String(klass.id) === generateClassId);
        const academicYearId = Number(selectedClass?.academicYearId);
        const hasAcademicYear = Number.isInteger(academicYearId) && academicYearId > 0;
        const availableTermsParams = new URLSearchParams({
          schoolId: String(Number(generateSchoolId)),
          classId: String(Number(generateClassId)),
          availableOnly: 'true',
        });
        if (hasAcademicYear) availableTermsParams.set('academicYearId', String(academicYearId));

        const [list, availableList] = await Promise.all([
          apiFetch('/api/school-terms'),
          generateSchoolId && generateClassId && hasAcademicYear
            ? apiFetch(`/api/school-terms?${availableTermsParams.toString()}`)
            : Promise.resolve([]),
        ]);
        if (cancelled) return;
        if (Array.isArray(list)) {
          setTermsFromApi(list.map((t: any) => ({
            id: t.id,
            name: t.name,
            startDate: t.startDate ?? null,
            endDate: t.endDate ?? null,
          })));
        }
        setAvailableTermIds(Array.isArray(availableList) ? availableList.map((term: any) => Number(term.id)).filter((id: number) => Number.isInteger(id)) : []);
      } catch (e) {
        if (!cancelled) setAvailableTermIds([]);
      }
    })();
    return () => { cancelled = true; };
  }, [generateClassId, generateClasses, generateSchoolId]);

  const termOptions = useMemo<BulletinTermOption[]>(() => {
    return termsFromApi
      .filter((term) => availableTermIds.includes(term.id))
      .map((term) => ({ id: term.id, name: term.name }))
      .sort((a, b) => a.id - b.id);
  }, [availableTermIds, termsFromApi]);

  const selectedGenerateTerm = termsFromApi.find((term) => String(term.id) === generateTermId);
  const generateMonthOptions = useMemo(
    () => getTermMonthOptions(selectedGenerateTerm?.startDate, selectedGenerateTerm?.endDate),
    [selectedGenerateTerm?.endDate, selectedGenerateTerm?.startDate],
  );

  useEffect(() => {
    if (generateTermId && !termOptions.some((term) => String(term.id) === generateTermId)) {
      setGenerateTermId('');
    }
  }, [generateTermId, termOptions]);

  useEffect(() => {
    if (generateMonthId && !generateMonthOptions.some((month) => month.value === generateMonthId)) {
      setGenerateMonthId('');
    }
  }, [generateMonthId, generateMonthOptions]);

  const generateEvaluations = useMemo(() => {
    const classId = generateClassId ? Number(generateClassId) : null;
    const termId = generateTermId ? Number(generateTermId) : null;
    if (classId == null || termId == null) return [];
    const selectedTerm = termsFromApi.find((term) => term.id === termId);
    return evaluationsList.filter((evaluation) => {
      if (evaluation.classId !== classId) return false;
      if (evaluation.termId != null) return evaluation.termId === termId;
      if (!selectedTerm?.startDate || !selectedTerm.endDate) return false;
      const date = String(evaluation.date || '').slice(0, 10);
      return date >= selectedTerm.startDate && date <= selectedTerm.endDate;
    });
  }, [evaluationsList, generateClassId, generateTermId, termsFromApi]);

  const selectedGenerateClass = generateClasses.find((klass) => String(klass.id) === generateClassId);
  const selectedGenerateSchoolId = Number(generateSchoolId);
  const hasSelectedGenerateSchool = Number.isSafeInteger(selectedGenerateSchoolId)
    && selectedGenerateSchoolId > 0;
  const monthlySchoolId = Number(generateSchoolId)
    || selectedGenerateClass?.schoolId
    || (currentRole === 'school_admin' ? activeSchoolId : null);
  const monthlySelectionContextKey = monthlySchoolId && selectedGenerateClass && generateTermId
    ? `${monthlySchoolId}:${selectedGenerateClass.id}:${selectedGenerateClass.academicYearId}:${generateTermId}`
    : '';
  const classicInterrogationContextKey = monthlySelectionContextKey;
  const monthlyInterrogationContextKey = monthlySelectionContextKey && generateMonthId
    ? `${monthlySelectionContextKey}:${generateMonthId.slice(0, 7)}`
    : '';
  const monthlySelectedEvaluationIds = monthlySelectionState.contextKey === monthlySelectionContextKey
    ? monthlySelectionState.ids
    : [];
  const monthlySelectedIdSet = useMemo(
    () => new Set(monthlySelectedEvaluationIds),
    [monthlySelectedEvaluationIds],
  );

  useEffect(() => {
    if (monthlySelectionState.contextKey !== monthlySelectionContextKey) {
      setMonthlySelectionState({ contextKey: monthlySelectionContextKey, ids: [] });
    }
  }, [monthlySelectionContextKey, monthlySelectionState.contextKey]);

  const displayedEvaluations = useMemo(() => generateEvaluations.filter((evaluation) => {
    if (generateMonthId) {
      const schoolDate = normalizeEvaluationSchoolDate(evaluation.date);
      if (!schoolDate || schoolDate.slice(0, 7) !== generateMonthId.slice(0, 7)) return false;
    }
    if (evaluationTypeFilter !== 'all' && normalizeEvaluationType(evaluation.type) !== evaluationTypeFilter) return false;
    return true;
  }), [evaluationTypeFilter, generateEvaluations, generateMonthId]);

  const classicInterrogationCandidates = useMemo(() => generateEvaluations.filter((evaluation) => (
    normalizeEvaluationType(evaluation.type) === 'interrogation'
    && (evaluationValidationOverrides[evaluation.id] ?? evaluation.countInBulletin !== false)
    && isPositiveSubjectId(evaluation.subjectId)
  )), [evaluationValidationOverrides, generateEvaluations]);

  const monthlyInterrogationCandidates = useMemo(() => {
    if (!monthlySelectionContextKey || !monthlySchoolId || !selectedGenerateClass || !generateTermId) return [];
    const [yearText, monthText] = generateMonthId.split('-');
    const year = Number(yearText);
    const month = Number(monthText);
    if (!Number.isSafeInteger(year) || year <= 0 || !Number.isSafeInteger(month) || month < 1 || month > 12) return [];
    return selectBulletinEvaluationsForMonth(evaluationsList, {
      year,
      month,
      schoolId: monthlySchoolId,
      classId: selectedGenerateClass.id,
      termId: Number(generateTermId),
      selectedEvaluationIds: monthlySelectedEvaluationIds,
    }).filter((evaluation) => (
      normalizeEvaluationType(evaluation.type) === 'interrogation'
      && isPositiveSubjectId(evaluation.subjectId)
    ));
  }, [
    evaluationsList,
    generateMonthId,
    generateTermId,
    monthlySchoolId,
    monthlySelectedEvaluationIds,
    monthlySelectionContextKey,
    selectedGenerateClass,
  ]);

  useEffect(() => {
    if (classicInterrogationRulesState.contextKey !== classicInterrogationContextKey) {
      setClassicInterrogationRulesState({
        contextKey: classicInterrogationContextKey,
        rules: createAllInterrogationRules(classicInterrogationCandidates),
      });
      setInterrogationRulesNotice(null);
      return;
    }
    const reconciled = reconcileInterrogationRules(classicInterrogationCandidates, classicInterrogationRulesState.rules);
    if (JSON.stringify(reconciled.rules) !== JSON.stringify(classicInterrogationRulesState.rules)) {
      setClassicInterrogationRulesState({
        contextKey: classicInterrogationContextKey,
        rules: reconciled.rules,
      });
    }
    if (reconciled.adjusted) {
      setInterrogationRulesNotice('Le nombre d’interrogations candidates a changé. Les règles devenues incompatibles ont été réinitialisées sur « Toutes les interrogations ».');
    }
  }, [classicInterrogationCandidates, classicInterrogationContextKey, classicInterrogationRulesState]);

  useEffect(() => {
    if (monthlyInterrogationRulesState.contextKey !== monthlyInterrogationContextKey) {
      setMonthlyInterrogationRulesState({
        contextKey: monthlyInterrogationContextKey,
        rules: createAllInterrogationRules(monthlyInterrogationCandidates),
      });
      setInterrogationRulesNotice(null);
      return;
    }
    const reconciled = reconcileInterrogationRules(monthlyInterrogationCandidates, monthlyInterrogationRulesState.rules);
    if (JSON.stringify(reconciled.rules) !== JSON.stringify(monthlyInterrogationRulesState.rules)) {
      setMonthlyInterrogationRulesState({
        contextKey: monthlyInterrogationContextKey,
        rules: reconciled.rules,
      });
    }
    if (reconciled.adjusted) {
      setInterrogationRulesNotice('Le nombre d’interrogations candidates a changé. Les règles devenues incompatibles ont été réinitialisées sur « Toutes les interrogations ».');
    }
  }, [monthlyInterrogationCandidates, monthlyInterrogationContextKey, monthlyInterrogationRulesState]);

  const configuredClassicInterrogationRules = classicInterrogationRulesState.contextKey === classicInterrogationContextKey
    ? classicInterrogationRulesState.rules
    : createAllInterrogationRules(classicInterrogationCandidates);
  const configuredMonthlyInterrogationRules = monthlyInterrogationRulesState.contextKey === monthlyInterrogationContextKey
    ? monthlyInterrogationRulesState.rules
    : createAllInterrogationRules(monthlyInterrogationCandidates);
  const classicInterrogationRules = getEffectiveInterrogationRules(
    classicInterrogationCandidates,
    configuredClassicInterrogationRules,
  );
  const monthlyInterrogationRules = getEffectiveInterrogationRules(
    monthlyInterrogationCandidates,
    configuredMonthlyInterrogationRules,
  );
  const activeInterrogationCandidates = interrogationRuleConfiguration === 'classic'
    ? classicInterrogationCandidates
    : monthlyInterrogationCandidates;
  const activeInterrogationRules = interrogationRuleConfiguration === 'classic'
    ? classicInterrogationRules
    : monthlyInterrogationRules;

  const evaluationGroups = useMemo(() => {
    const displayedIds = new Set(displayedEvaluations.map((evaluation) => evaluation.id));
    const candidateCounts = getInterrogationCandidateCounts(activeInterrogationCandidates);
    const groups = new Map<string, {
      key: string;
      subject: string;
      evaluations: Evaluation[];
      candidateCount: number;
      subjectId: number | null;
    }>();
    generateEvaluations.forEach((evaluation) => {
      const subject = String(evaluation.subject || '').trim() || 'Matiere non renseignee';
      const subjectId = isPositiveSubjectId(evaluation.subjectId) ? evaluation.subjectId : null;
      const key = subjectId == null ? `legacy:${subject}` : `subject:${subjectId}`;
      const group = groups.get(key) ?? {
        key,
        subject,
        evaluations: [],
        candidateCount: subjectId == null ? 0 : candidateCounts.get(subjectId) ?? 0,
        subjectId,
      };
      if (displayedIds.has(evaluation.id)) group.evaluations.push(evaluation);
      groups.set(key, group);
    });
    return Array.from(groups.values()).filter((group) => (
      group.evaluations.length > 0 || group.candidateCount > 0
    ));
  }, [activeInterrogationCandidates, displayedEvaluations, generateEvaluations]);

  const isEvaluationValidated = (evaluation: Evaluation) =>
    evaluationValidationOverrides[evaluation.id] ?? evaluation.countInBulletin !== false;

  const setInterrogationRuleForSubject = (subjectId: number, rule: InterrogationRule) => {
    const key = subjectRuleKey(subjectId);
    const rules = { ...activeInterrogationRules, [key]: rule };
    if (interrogationRuleConfiguration === 'classic') {
      setClassicInterrogationRulesState({
        contextKey: classicInterrogationContextKey,
        rules,
      });
    } else {
      setMonthlyInterrogationRulesState({
        contextKey: monthlyInterrogationContextKey,
        rules,
      });
    }
    setInterrogationRulesNotice(null);
  };

  const resetInterrogationRules = () => {
    setClassicInterrogationRulesState({
      contextKey: classicInterrogationContextKey,
      rules: createAllInterrogationRules(classicInterrogationCandidates),
    });
    setMonthlyInterrogationRulesState({
      contextKey: monthlyInterrogationContextKey,
      rules: createAllInterrogationRules(monthlyInterrogationCandidates),
    });
    setInterrogationRulesNotice(null);
  };

  const missingGradeCount = (evaluation: Evaluation) => {
    const classStudents = generateStudents.filter((student) => student.classId === evaluation.classId);
    const gradedStudentIds = new Set(
      gradesList.filter((grade) => grade.evaluationId === evaluation.id).map((grade) => grade.studentId),
    );
    return Math.max(0, classStudents.length - classStudents.filter((student) => gradedStudentIds.has(student.id)).length);
  };

  const handleToggleEvaluation = async (evaluation: Evaluation) => {
    const nextValue = !isEvaluationValidated(evaluation);
    setValidationBusyId(evaluation.id);
    try {
      await apiFetch(`/api/evaluations/${evaluation.id}/bulletin-status`, {
        method: 'PUT',
        body: JSON.stringify({ countInBulletin: nextValue }),
      });
      setEvaluationValidationOverrides((previous) => ({ ...previous, [evaluation.id]: nextValue }));
    } catch (error: any) {
      generateHook.setError(error?.message || 'Impossible de modifier la validation de l evaluation.');
    } finally {
      setValidationBusyId(null);
    }
  };

  const setEvaluationsValidation = async (evaluations: Evaluation[], countInBulletin: boolean) => {
    if (evaluations.length === 0) return;
    setValidationBusyId(evaluations[0].id);
    try {
      await Promise.all(evaluations.map((evaluation) => apiFetch(`/api/evaluations/${evaluation.id}/bulletin-status`, {
        method: 'PUT',
        body: JSON.stringify({ countInBulletin }),
      })));
      setEvaluationValidationOverrides((previous) => {
        const next = { ...previous };
        evaluations.forEach((evaluation) => {
          next[evaluation.id] = countInBulletin;
        });
        return next;
      });
    } catch (error: any) {
      generateHook.setError(error?.message || 'Impossible de modifier la validation des evaluations.');
    } finally {
      setValidationBusyId(null);
    }
  };

  const toggleMonthlyEvaluationSelection = (evaluationId: number) => {
    if (!monthlySelectionContextKey) return;
    setMonthlySelectionState((current) => {
      const ids = current.contextKey === monthlySelectionContextKey ? current.ids : [];
      return {
        contextKey: monthlySelectionContextKey,
        ids: ids.includes(evaluationId)
          ? ids.filter((id) => id !== evaluationId)
          : [...ids, evaluationId],
      };
    });
  };

  const selectedEvaluationCount = displayedEvaluations.filter(isEvaluationValidated).length;
  const hasSelectedBulletinEvaluations = generateEvaluations.some((evaluation) => (
    isEvaluationValidated(evaluation) && normalizeEvaluationType(evaluation.type) != null
  ));
  const generationDataLoadState = evaluationsLoadState === 'error' || gradesLoadState === 'error'
    ? 'error'
    : evaluationsLoadState === 'loading' || gradesLoadState === 'loading'
      ? 'loading'
      : 'ready';
  const generationDataLoadError = evaluationLoadError || gradeLoadError;
  const targetStudent = studentsList.find((student) => String(student.id) === generateStudentId);
  const monthlySelectionMessage = useMemo(() => {
    if (!monthlySelectionContextKey || !monthlySchoolId || !selectedGenerateClass || !generateTermId) {
      if (!generateSchoolId && !generateClassId && !generateStudentId && !generateTermId) return null;
      return 'Sélectionnez un établissement, une classe et une période scolaire avant de préparer un bulletin mensuel.';
    }
    if (!generateMonthId || !generateMonthOptions.some((month) => month.value === generateMonthId)) {
      return 'Choisissez un mois précis compris dans la période scolaire.';
    }
    if (monthlySelectedEvaluationIds.length === 0) {
      return 'Sélectionnez les évaluations mensuelles à retenir. Cette sélection est indépendante de la validation classique.';
    }

    const [year, month] = generateMonthId.split('-').map(Number);
    const selection = {
      month,
      year,
      schoolId: monthlySchoolId,
      classId: selectedGenerateClass.id,
      termId: Number(generateTermId),
      selectedEvaluationIds: monthlySelectedEvaluationIds,
    };
    const selectedRows = evaluationsList.filter((evaluation) => monthlySelectedIdSet.has(evaluation.id));
    if (selectedRows.length !== monthlySelectedEvaluationIds.length) {
      return 'Certaines évaluations sélectionnées ne sont plus disponibles. Retirez-les et sélectionnez à nouveau les évaluations du contexte courant.';
    }
    const validRows = selectBulletinEvaluationsForMonth(evaluationsList, selection);
    if (validRows.length !== monthlySelectedEvaluationIds.length) {
      const containsComposition = selectedRows.some(
        (evaluation) => normalizeEvaluationType(evaluation.type) === 'composition',
      );
      return containsComposition
        ? 'Les compositions ne peuvent pas être incluses dans un bulletin mensuel. Retirez-les de la sélection.'
        : 'La sélection contient des évaluations hors établissement, classe, période ou mois, ou un type non autorisé. Aucune évaluation n’a été retirée automatiquement.';
    }
    if (validRows.some((evaluation) => (
      !Number.isFinite(Number(evaluation.coefficient))
      || Number(evaluation.coefficient) <= 0
      || !Number.isFinite(Number(evaluation.maxScore))
      || Number(evaluation.maxScore) <= 0
      || !String(evaluation.subject ?? '').trim()
    ))) {
      return 'Chaque évaluation retenue doit avoir une matière renseignée, un coefficient et un barème strictement positifs.';
    }
    const missingSubjects = findSubjectsMissingValidMonthlyEvaluation(validRows, selection);
    if (missingSubjects.length > 0) {
      return `Ajoutez une évaluation mensuelle valide et cohérente pour chaque matière retenue : ${missingSubjects.join(', ')}.`;
    }
    const invalidCoefficientSubjects = Array.from(new Set(validRows.map((evaluation) => evaluation.subject.trim())))
      .filter((subject) => {
        const coefficient = resolveSubjectCoefficientFromMonthlyEvaluations(
          validRows,
          subject,
          selection.classId,
          selection.termId,
          selection.schoolId,
        );
        return coefficient == null || coefficient <= 0;
      });
    if (invalidCoefficientSubjects.length > 0) {
      return `Les coefficients des évaluations mensuelles sont absents, nuls ou incohérents pour : ${invalidCoefficientSubjects.join(', ')}.`;
    }
    return null;
  }, [
    evaluationsList,
    generateClassId,
    generateMonthId,
    generateMonthOptions,
    generateSchoolId,
    generateStudentId,
    generateTermId,
    monthlySchoolId,
    monthlySelectedEvaluationIds,
    monthlySelectedIdSet,
    monthlySelectionContextKey,
    selectedGenerateClass,
  ]);
  const monthlyGenerationScope = (mode: 'individual' | 'class', studentId?: number) => {
    const selectedMonth = generateMonthId.slice(0, 7);
    const selectedIds = [...monthlySelectedEvaluationIds].sort((a, b) => a - b).join(',');
    return [
      currentRole,
      simulated?.uid ?? simulated?.id ?? 'unknown-user',
      mode,
      monthlySchoolId,
      selectedGenerateClass?.id,
      selectedGenerateClass?.academicYearId,
      generateTermId,
      selectedMonth,
      studentId ?? 'class',
      selectedIds,
    ].join(':');
  };
  const compositionValidationClassId = generateClassId ? Number(generateClassId) : targetStudent?.classId ?? null;
  const compositionValidationEvaluations = useMemo(() => {
    const classId = compositionValidationClassId;
    const termId = generateTermId ? Number(generateTermId) : null;
    if (classId == null || !Number.isInteger(classId) || termId == null || !Number.isInteger(termId)) return [];

    const selectedTerm = termsFromApi.find((term) => term.id === termId);
    return evaluationsList.filter((evaluation) => {
      if (evaluation.classId !== classId) return false;
      if (evaluation.termId != null) return evaluation.termId === termId;
      if (!selectedTerm?.startDate || !selectedTerm.endDate) return false;
      const date = String(evaluation.date || '').slice(0, 10);
      return date >= selectedTerm.startDate && date <= selectedTerm.endDate;
    });
  }, [compositionValidationClassId, evaluationsList, generateTermId, termsFromApi]);
  const compositionValidationMessage = useMemo(() => {
    const classId = compositionValidationClassId;
    const termId = generateTermId ? Number(generateTermId) : null;
    if (classId == null || termId == null || !Number.isInteger(classId) || !Number.isInteger(termId)) return null;

    const evaluationsWithCurrentSelection = compositionValidationEvaluations.map((evaluation) => ({
      ...evaluation,
      countInBulletin: evaluationValidationOverrides[evaluation.id] ?? evaluation.countInBulletin !== false,
    }));
    const missingSubjects = findSubjectsMissingValidComposition(evaluationsWithCurrentSelection, classId, termId);
    return missingSubjects.length > 0 ? formatMissingCompositionMessage(missingSubjects) : null;
  }, [compositionValidationClassId, compositionValidationEvaluations, evaluationValidationOverrides, generateTermId]);

  useEffect(() => {
    if (!allEvaluationsCheckboxRef.current) return;
    allEvaluationsCheckboxRef.current.indeterminate = selectedEvaluationCount > 0
      && selectedEvaluationCount < displayedEvaluations.length;
  }, [displayedEvaluations.length, selectedEvaluationCount]);

  const suggestedParentStudentId = useMemo(() => {
    if (!isParent) return null;
    const parentName = String(simulated?.name || '').trim().toLowerCase();
    const parentEmail = String(simulated?.email || '').trim().toLowerCase();

    const byParentName = studentsList.find((s) => String(s.parentName || '').trim().toLowerCase() === parentName);
    if (byParentName) return byParentName.id;

    const byEmailHint = studentsList.find((s) => {
      const compactParentName = String(s.parentName || '').toLowerCase().replace(/\s+/g, '');
      return compactParentName && parentEmail.includes(compactParentName);
    });

    return byEmailHint?.id ?? null;
  }, [isParent, studentsList]);

  useEffect(() => {
    if (!canGenerate) return;

    if (generateClassId) {
      const classExists = generateClasses.some((klass) => String(klass.id) === generateClassId);
      if (!classExists) {
        setGenerateClassId('');
      }
    }

    if (generateStudentId) {
      const studentExists = generateStudents.some((student) => String(student.id) === generateStudentId);
      if (!studentExists) {
        setGenerateStudentId('');
      }
    }
  }, [canGenerate, generateClassId, generateClasses, generateStudentId, generateStudents]);

  useEffect(() => {
    if (canGenerate && termOptions.length > 0 && !generateTermId) {
      setGenerateTermId(String(termOptions[0].id));
    }
  }, [canGenerate, generateTermId, termOptions]);

  useEffect(() => {
    if (isParent && suggestedParentStudentId && !filters.studentId) {
      setFilters((prev) => ({ ...prev, studentId: suggestedParentStudentId }));
    }
  }, [filters.studentId, isParent, suggestedParentStudentId]);

  const listFilters = useMemo<BulletinListFilters>(() => ({
    page,
    pageSize,
    schoolId: selectedSchoolId ?? undefined,
    classId: filters.classId,
    studentId: filters.studentId,
    termId: filters.termId,
  }), [filters.classId, filters.studentId, filters.termId, page, pageSize, selectedSchoolId]);

  const listHook = useBulletinsList({ enabled: canList, filters: listFilters });
  const detailHook = useBulletinDetail();
  const generateHook = useGenerateBulletin();
  const pdfHook = useDownloadBulletinPDF();
  useEffect(() => {
    if (!canAccessMonthlyHistory && historyTypeFilter === 'monthly') {
      setHistoryTypeFilter('all');
      setSelectedId(null);
      setSelectedMonthlyId(null);
      setMonthlyDetail(null);
      setMonthlyDetailLoading(false);
      setMonthlyDetailError(null);
      monthlyDetailRequestRef.current += 1;
      detailHook.reset();
    }
  }, [canAccessMonthlyHistory, detailHook.reset, historyTypeFilter]);

  useEffect(() => {
    if (!canAccessMonthlyHistory || historyTypeFilter === 'classic') {
      monthlyHistoryRequestRef.current += 1;
      setMonthlyHistoryLoading(false);
      if (!canAccessMonthlyHistory) {
        setMonthlyHistoryItems([]);
        setMonthlyHistoryTotal(0);
        setMonthlyHistoryError(null);
      }
      return;
    }

    const requestId = monthlyHistoryRequestRef.current + 1;
    monthlyHistoryRequestRef.current = requestId;
    setMonthlyHistoryLoading(true);
    setMonthlyHistoryError(null);
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
    });
    if (selectedSchoolId != null) params.set('schoolId', String(selectedSchoolId));
    if (filters.classId) params.set('classId', String(filters.classId));
    if (filters.studentId) params.set('studentId', String(filters.studentId));
    if (filters.termId) params.set('termId', String(filters.termId));
    if (historySchoolYearId) params.set('schoolYearId', historySchoolYearId);
    if (historyPeriodMonth) params.set('periodMonth', `${historyPeriodMonth}-01`);

    apiFetch(`/api/monthly-bulletins?${params.toString()}`)
      .then((value: unknown) => {
        if (monthlyHistoryRequestRef.current !== requestId) return;
        if (!isRecord(value)
          || !Array.isArray(value.items)
          || !isPositiveInteger(value.page)
          || !isPositiveInteger(value.pageSize)
          || !Number.isSafeInteger(value.total)
          || Number(value.total) < 0
        ) throw new Error('La réponse de l’historique mensuel est invalide.');
        setMonthlyHistoryItems(value.items.map(parseMonthlyBulletinListItem));
        setMonthlyHistoryTotal(Number(value.total));
      })
      .catch((error: unknown) => {
        if (monthlyHistoryRequestRef.current !== requestId) return;
        setMonthlyHistoryItems([]);
        setMonthlyHistoryTotal(0);
        setMonthlyHistoryError(error instanceof Error
          ? error.message
          : 'Impossible de charger l’historique mensuel.');
      })
      .finally(() => {
        if (monthlyHistoryRequestRef.current === requestId) setMonthlyHistoryLoading(false);
      });

    return () => {
      if (monthlyHistoryRequestRef.current === requestId) monthlyHistoryRequestRef.current += 1;
    };
  }, [
    canAccessMonthlyHistory,
    filters.classId,
    filters.studentId,
    filters.termId,
    historyPeriodMonth,
    historySchoolYearId,
    historyTypeFilter,
    page,
    pageSize,
    selectedSchoolId,
    monthlyHistoryRefreshKey,
  ]);
  const isOfficialAdmin = currentRole === 'school_admin' || currentRole === 'super_admin';
  const officialSchoolId = currentRole === 'school_admin' ? activeSchoolId : selectedSchoolId;
  const [officialAvailability, setOfficialAvailability] = useState<OfficialBulletinAvailability | null>(null);
  const [officialAvailabilityState, setOfficialAvailabilityState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [automaticIssuanceMode, setAutomaticIssuanceMode] = useState<boolean | null>(null);
  const [automaticIssuanceModeError, setAutomaticIssuanceModeError] = useState<string | null>(null);
  const [officialHistory, setOfficialHistory] = useState<OfficialBulletinHistory | null>(null);
  const [officialHistoryState, setOfficialHistoryState] = useState<'idle' | 'loading' | 'ready' | 'unavailable'>('idle');
  const [officialHistoryRefreshKey, setOfficialHistoryRefreshKey] = useState(0);
  const [preparationActionId, setPreparationActionId] = useState<string | null>(null);
  const [preparationClosureReason, setPreparationClosureReason] = useState<
    'IRRECOVERABLE_RENDER' | 'SOURCE_DATA_INVALID' | 'POLICY_ABORTED' | 'OTHER'
  >('SOURCE_DATA_INVALID');
  const officialHistoryScopeRef = useRef<string | null>(null);
  const officialDownloadInFlightRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const generationRole = ['school_admin', 'school_accountant', 'super_admin'].includes(currentRole ?? '');
    if (!generationRole) {
      setAutomaticIssuanceMode(false);
      setAutomaticIssuanceModeError(null);
      return () => { cancelled = true; };
    }
    setAutomaticIssuanceMode(null);
    setAutomaticIssuanceModeError(null);
    apiFetch('/api/bulletins/generation-mode', { cache: 'no-store' })
      .then((value: unknown) => {
        if (cancelled) return;
        if (!isRecord(value) || typeof value.automaticIssuanceEnabled !== 'boolean') {
          throw new Error('La réponse de mode de génération est invalide.');
        }
        setAutomaticIssuanceMode(value.automaticIssuanceEnabled);
        setAutomaticIssuanceModeError(null);
      })
      .catch(() => {
        if (!cancelled) {
          setAutomaticIssuanceMode(null);
          setAutomaticIssuanceModeError(
            'Le serveur n’a pas confirmé le mode de génération. Vérifiez la connexion et actualisez la page; aucune génération historique de secours ne sera lancée.',
          );
        }
      });
    return () => { cancelled = true; };
  }, [currentRole]);

  useEffect(() => {
    let cancelled = false;
    if (!isOfficialAdmin) {
      setOfficialAvailability(null);
      setOfficialAvailabilityState('unavailable');
      return () => { cancelled = true; };
    }
    setOfficialAvailabilityState('loading');
    apiFetch('/api/official-bulletins/issuances/availability')
      .then((value: unknown) => {
        if (cancelled) return;
        if (
          !isRecord(value)
          || typeof value.canReadHistory !== 'boolean'
          || typeof value.canIssue !== 'boolean'
          || !isNullableString(value.issueCode)
        ) {
          throw new Error('Réponse de disponibilité officielle invalide.');
        }
        setOfficialAvailability({
          canReadHistory: value.canReadHistory,
          canIssue: value.canIssue,
          issueCode: value.issueCode,
        });
        setOfficialAvailabilityState('ready');
      })
      .catch(() => {
        if (cancelled) return;
        setOfficialAvailability(null);
        setOfficialAvailabilityState('unavailable');
      });
    return () => { cancelled = true; };
  }, [isOfficialAdmin]);

  useEffect(() => {
    let cancelled = false;
    const detail = detailHook.detail;
    const historyScope = isOfficialAdmin && detail && officialSchoolId
      ? `${officialSchoolId}:${detail.studentId}:${detail.schoolYearId}:${detail.termId}`
      : null;
    if (officialHistoryScopeRef.current !== historyScope) {
      officialHistoryScopeRef.current = historyScope;
      setOfficialHistory(null);
    }
    if (!isOfficialAdmin || !detail || !officialSchoolId) {
      setOfficialHistoryState('idle');
      return () => { cancelled = true; };
    }
    if (officialAvailabilityState === 'loading') {
      setOfficialHistoryState('loading');
      return () => { cancelled = true; };
    }
    if (!officialAvailability?.canReadHistory) {
      setOfficialHistory(null);
      setOfficialHistoryState('unavailable');
      return () => { cancelled = true; };
    }

    setOfficialHistoryState('loading');
    const params = new URLSearchParams({
      schoolId: String(officialSchoolId),
      studentId: String(detail.studentId),
      academicYearId: String(detail.schoolYearId),
      termId: String(detail.termId),
    });
    apiFetch(`/api/official-bulletins/history?${params.toString()}`)
      .then((value: unknown) => {
        if (cancelled) return;
        const history = parseOfficialBulletinHistory(value);
        setOfficialHistory(history);
        setOfficialHistoryState('ready');
      })
      .catch(() => {
        if (!cancelled) {
          setOfficialHistory(null);
          setOfficialHistoryState('unavailable');
        }
      });
    return () => { cancelled = true; };
  }, [
    detailHook.detail?.studentId,
    detailHook.detail?.schoolYearId,
    detailHook.detail?.termId,
    officialAvailability?.canReadHistory,
    officialAvailabilityState,
    officialSchoolId,
    isOfficialAdmin,
    officialHistoryRefreshKey,
  ]);

  useEffect(() => {
    setSelectedId(null);
    setSelectedMonthlyId(null);
    setMonthlyDetail(null);
    setMonthlyDetailLoading(false);
    setMonthlyDetailError(null);
    monthlyDetailRequestRef.current += 1;
    setSelectedBatchIds([]);
    setPage(1);
    detailHook.reset();
  }, [detailHook.reset, selectedSchoolId]);

  const liveNotesForDetail = useMemo(() => {
    const detail = detailHook.detail;
    if (!detail) return [] as Array<{ id: string; subject: string; title: string; score: string; maxScore: number | null; date: string | null }>;

    const selectedTerm = termsFromApi.find((t) => t.id === detail.termId);
    const startDate = selectedTerm?.startDate ?? null;
    const endDate = selectedTerm?.endDate ?? null;

    const notes = evaluationsList
      .filter((ev) => {
        if (ev.classId !== detail.classId) return false;
        if (ev.countInBulletin === false) return false;

        if (ev.termId != null) return ev.termId === detail.termId;

        if (!startDate || !endDate || !ev.date) return false;
        const evalDate = String(ev.date).slice(0, 10);
        return evalDate >= startDate && evalDate <= endDate;
      })
      .map((ev) => {
        const grade = gradesList.find((g) => g.evaluationId === ev.id && g.studentId === detail.studentId);
        if (!grade) return null;

        return {
          id: `${ev.id}-${detail.studentId}`,
          subject: ev.subject,
          title: ev.title,
          score: String(grade.score ?? '-'),
          maxScore: ev.maxScore ?? null,
          date: ev.date ?? null,
        };
      })
      .filter((row): row is { id: string; subject: string; title: string; score: string; maxScore: number | null; date: string | null } => !!row)
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

    return notes;
  }, [detailHook.detail, evaluationsList, gradesList, termsFromApi]);

  const subjectBreakdownForDetail = useMemo(() => {
    const detail = detailHook.detail;
    if (!detail) return {} as Record<string, { interrogation: number | null; devoir: number | null; composition: number | null; average: number | null; classAverage: number | null }>;

    const snapshotBreakdown = calculateSubjectBreakdownFromCalculationSnapshot(detail.calculationSnapshot);
    if (snapshotBreakdown) return snapshotBreakdown;

    const selectedTerm = termsFromApi.find((t) => t.id === detail.termId);
    const startDate = selectedTerm?.startDate ?? null;
    const endDate = selectedTerm?.endDate ?? null;
    const relevantEvaluations = evaluationsList.filter((ev) => {
      if (ev.classId !== detail.classId) return false;
      if (ev.countInBulletin === false) return false;
      if (ev.termId != null) return ev.termId === detail.termId;
      if (!startDate || !endDate || !ev.date) return false;
      const evalDate = String(ev.date).slice(0, 10);
      return evalDate >= startDate && evalDate <= endDate;
    });

    const subjectMap = new Map<string, Record<'interrogation' | 'devoir' | 'composition', Array<{ coefficient: number; score: number }>>>();

    for (const subjectName of Array.from(new Set(relevantEvaluations.map((ev) => ev.subject.trim() || 'Matiere non renseignee')))) {
      const byType: Record<'interrogation' | 'devoir' | 'composition', Array<{ coefficient: number; score: number }>> = {
        interrogation: [],
        devoir: [],
        composition: [],
      };

      for (const ev of relevantEvaluations.filter((evaluation) => evaluation.subject === subjectName)) {
        const type = getBulletinCalculationType(ev.type);
        if (!type) continue;

        const scoreForStudent = gradesList.find((grade) => grade.evaluationId === ev.id && grade.studentId === detail.studentId);
        const rawScore = scoreForStudent ? parseNumericScore(scoreForStudent.score) : null;
        if (rawScore == null) continue;

        const normalizedScore = (rawScore / (ev.maxScore || 20)) * 20;
        byType[type].push({ coefficient: Number(ev.coefficient || 0), score: normalizedScore });
      }

      subjectMap.set(subjectName, byType);
    }

    const result: Record<string, { interrogation: number | null; devoir: number | null; composition: number | null; average: number | null; classAverage: number | null }> = {};
    for (const [subjectName, groups] of subjectMap.entries()) {
      const allEntries = Array.from(new Set([
        ...groups.interrogation,
        ...groups.devoir,
        ...groups.composition,
      ]));
      const currentAverage = calculateTypeWeightedAverage(allEntries.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score })));
      const classAverage = calculateClassAverage(
        calculateTypeWeightedAverage(groups.interrogation.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score }))),
        calculateTypeWeightedAverage(groups.devoir.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score }))),
      );
      result[subjectName] = {
        interrogation: calculateTypeWeightedAverage(groups.interrogation.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score }))),
        devoir: calculateTypeWeightedAverage(groups.devoir.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score }))),
        composition: calculateTypeWeightedAverage(groups.composition.map((entry) => ({ coefficient: entry.coefficient, normalizedScore: entry.score }))),
        average: currentAverage,
        classAverage,
      };
    }

    return result;
  }, [detailHook.detail, evaluationsList, gradesList, studentsList, termsFromApi]);

  const classTeacherNameForDetail = detailHook.detail
    ? classesList.find((klass) => klass.id === detailHook.detail?.classId)?.teacherName ?? null
    : null;

  useEffect(() => {
    if (listHook.error && isParent) {
      listHook.setError('Votre profil parent ne peut pas afficher la liste globale. Utilisez la consultation detaillee par ID autorise.');
    }
  }, [isParent, listHook.error]);

  const loadDetailAndMaybeCache = async (id: number) => {
    setSelectedMonthlyId(null);
    setMonthlyDetail(null);
    setMonthlyDetailLoading(false);
    setMonthlyDetailError(null);
    monthlyDetailRequestRef.current += 1;
    setSelectedId(id);
    const detail = await detailHook.loadDetail(id);
    if (!detail || !isParent) return;

    const uid = simulated?.uid;
    if (!uid) return;

    const nextItems = [toParentListItem(detail), ...parentKnownItems.filter((it) => it.id !== detail.id)].slice(0, 20);
    setParentKnownItems(nextItems);
    localStorage.setItem(parentCacheKey(uid), JSON.stringify(nextItems.map((it) => it.id)));
  };

  const loadMonthlyDetail = async (id: string, generationId?: number) => {
    const requestId = monthlyDetailRequestRef.current + 1;
    monthlyDetailRequestRef.current = requestId;
    pdfHook.setMonthlyError(null);
    setSelectedId(null);
    setSelectedMonthlyId(id);
    setSelectedBatchIds([]);
    detailHook.reset();
    setMonthlyDetail(null);
    setMonthlyDetailError(null);
    setMonthlyDetailLoading(true);
    try {
      const value = await apiFetch(`/api/monthly-bulletins/${encodeURIComponent(id)}`);
      if (monthlyDetailRequestRef.current !== requestId) return;
      const detail = parseMonthlyBulletinDetail(value);
      if (generationId != null && detail.generationId != null && detail.generationId !== generationId) {
        throw new Error('La génération du bulletin mensuel ne correspond pas au résultat reçu.');
      }
      setMonthlyDetail(detail.generationId == null && generationId != null
        ? { ...detail, generationId }
        : detail);
    } catch (error) {
      if (monthlyDetailRequestRef.current !== requestId) return;
      setMonthlyDetailError(error instanceof Error
        ? error.message
        : 'Impossible de charger le détail du bulletin mensuel.');
    } finally {
      if (monthlyDetailRequestRef.current === requestId) setMonthlyDetailLoading(false);
    }
  };

  const loadParentCached = async () => {
    if (!isParent) return;

    const uid = simulated?.uid;
    if (!uid) return;

    const raw = localStorage.getItem(parentCacheKey(uid));
    if (!raw) {
      setParentKnownItems([]);
      return;
    }

    let ids: number[] = [];
    try {
      const parsed = JSON.parse(raw);
      ids = Array.isArray(parsed)
        ? parsed.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0)
        : [];
    } catch {
      ids = [];
    }

    if (ids.length === 0) {
      setParentKnownItems([]);
      return;
    }

    const loaded: BulletinListItem[] = [];
    for (const id of ids.slice(0, 20)) {
      try {
        const detail = await fetchBulletinDetail(id);
        loaded.push(toParentListItem(detail));
      } catch {
        // ignore inaccessible cache ids
      }
    }
    setParentKnownItems(loaded);
  };

  useEffect(() => {
    if (isParent) {
      loadParentCached();
    }
  }, [isParent]);

  const handleGenerateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const studentId = Number(generateStudentId);
    const termId = Number(generateTermId);

    if (!Number.isInteger(studentId) || studentId <= 0 || !Number.isInteger(termId) || termId <= 0) {
      generateHook.setError('Selectionnez un eleve et une période valides.');
      return;
    }

    const created = await generateHook.run(studentId, termId, classicInterrogationRules);
    setLastGeneratedClassSummary([]);
    setLastGeneratedClassIds([]);
    await listHook.refresh();
    if (
      automaticIssuanceMode === true
      && created?.officialIssuance?.status === 'completed'
    ) {
      try {
        const status = await fetchOfficialBulletinIssuanceStatus(created.officialIssuance);
        if (
          status.status !== 'completed'
          || status.officialBulletinId !== created.officialIssuance.officialBulletinId
          || status.versionId !== created.officialIssuance.versionId
          || status.issuanceId !== created.officialIssuance.issuanceId
          || status.copyKind !== created.officialIssuance.copyKind
          || status.copyNumber !== created.officialIssuance.copyNumber
        ) {
          throw new Error('Le statut de récupération PDF ne correspond pas à l’émission officielle.');
        }
        if (status.downloadStatus === 'available') {
          await pdfHook.runOfficial(created.officialIssuance);
        } else {
          pdfHook.setError('Le serveur ne confirme pas que le PDF officiel est récupérable.');
        }
      } catch (error) {
        pdfHook.setError(officialBulletinErrorMessage(error));
      }
    }
    if (created?.id) {
      await loadDetailAndMaybeCache(Number(created.id));
    }
  };

  const getOfficialPdfDownloadStatus = async (
    reference: OfficialBulletinIssuanceDownloadReference,
  ): Promise<'available' | 'unavailable'> => {
    const status = await fetchOfficialBulletinIssuanceStatus(reference);
    if (
      status.status !== 'completed'
      || status.officialBulletinId !== reference.officialBulletinId
      || status.versionId !== reference.versionId
      || status.issuanceId !== reference.issuanceId
      || status.copyKind !== reference.copyKind
      || status.copyNumber !== reference.copyNumber
    ) {
      throw new Error('Le statut de récupération PDF ne correspond pas à l’émission officielle.');
    }
    if (status.downloadStatus === 'available') return 'available';
    return 'unavailable';
  };

  const handleGenerateClassSubmit = async () => {
    const classId = Number(generateClassId);
    const termId = Number(generateTermId);
    const schoolId = Number(generateSchoolId);

    if (!Number.isSafeInteger(schoolId) || schoolId <= 0) {
      generateHook.setError('Selectionnez un établissement valide pour la generation collective.');
      return;
    }

    if (!Number.isInteger(classId) || classId <= 0) {
      generateHook.setError('Selectionnez une classe valide pour la generation en lot.');
      return;
    }

    const academicYearId = Number(selectedGenerateClass?.academicYearId);
    if (
      !selectedGenerateClass
      || selectedGenerateClass.id !== classId
      || !Number.isSafeInteger(academicYearId)
      || academicYearId <= 0
    ) {
      generateHook.setError('Selectionnez une classe et une annee scolaire valides pour la generation en lot.');
      return;
    }

    if (!Number.isInteger(termId) || termId <= 0) {
      generateHook.setError('Selectionnez une période valide pour la generation en lot.');
      return;
    }

    const classStudentCount = generateStudents.filter((student) => student.classId === classId).length;
    if (classStudentCount === 0) {
      generateHook.setError('Aucun eleve trouve dans cette classe.');
      return;
    }

    const generationScopeKey = `${schoolId}:${academicYearId}:${classId}:${termId}`;
    const hadPendingGeneration = pendingClassGenerationScopes[generationScopeKey] === true;
    if (automaticIssuanceMode === true) {
      setPendingClassGenerationScopes((current) => ({
        ...current,
        [generationScopeKey]: true,
      }));
    }
    const generation = await generateHook.runClass(
      classId,
      termId,
      schoolId,
      academicYearId,
      classicInterrogationRules,
      () => {
        if (hadPendingGeneration) return;
        setPendingClassGenerationScopes((current) => {
          const next = { ...current };
          delete next[generationScopeKey];
          return next;
        });
      },
    );

    setFilters((prev) => ({
      ...prev,
      classId,
      termId,
      studentId: undefined,
    }));
    setPage(1);
    setSelectedBatchIds([]);

    if (!generation) return;
    if (generation.status === 'completed') {
      setPendingClassGenerationScopes((current) => {
        const next = { ...current };
        delete next[generationScopeKey];
        return next;
      });
    }

    const className = classesList.find((klass) => klass.id === classId)?.name || `Classe ${classId}`;
    const termName = termOptions.find((term) => term.id === termId)?.name || `Période ${termId}`;
    const bulletinIds = generation.bulletinIds.map(Number);
    const bulletinsById = new Map(generation.bulletins.map((entry) => [Number(entry.id), entry]));
    const summary = bulletinIds
      .map((id) => {
        if (!Number.isInteger(id) || id <= 0) return null;
        const bulletinStudentId = bulletinsById.get(id)?.studentId;
        const bulletinStudent = studentsList.find((student) => student.id === bulletinStudentId);
        return {
          id,
          studentName: bulletinStudent ? `${bulletinStudent.lastName} ${bulletinStudent.firstName}`.trim() : 'Bulletin genere',
          className,
          termName,
        };
      })
      .filter((item): item is { id: number; studentName: string; className: string; termName: string } => !!item);

    setLastGeneratedClassSummary(summary);
    setLastGeneratedClassIds(summary.map((item) => item.id));
    setSelectedBatchIds(summary.map((item) => item.id));
    setSelectedId(null);

    await listHook.refresh({
      page: 1,
      pageSize,
      classId,
      termId,
      studentId: undefined,
    });
    if (automaticIssuanceMode === true && generation.status === 'completed') {
      const completedOfficialReferences = generation.bulletins
        .map((bulletin) => bulletin.officialIssuance)
        .filter((issuance): issuance is NonNullable<typeof issuance> => (
          issuance?.status === 'completed'
        ));
      const expectedCount = generation.expectedCount;
      const uniqueBulletinIds = new Set(bulletinIds);
      const idsMatchExpectedCount = expectedCount > 0
        && generation.completedCount === expectedCount
        && bulletinIds.length === expectedCount
        && uniqueBulletinIds.size === expectedCount
        && bulletinIds.every((id) => Number.isSafeInteger(id) && id > 0);
      const referencesMatchExpectedCount = completedOfficialReferences.length === expectedCount
        && new Set(completedOfficialReferences.map((reference) => reference.issuanceId)).size === expectedCount
        && new Set(completedOfficialReferences.map((reference) => reference.officialBulletinId)).size === expectedCount;
      if (!idsMatchExpectedCount) {
        pdfHook.setError(
          `La génération collective a retourné ${uniqueBulletinIds.size}/${expectedCount} bulletins et ${completedOfficialReferences.length}/${expectedCount} émissions officielles distinctes. Aucun PDF collectif incomplet n’a été téléchargé.`,
        );
        return;
      }
      if (!referencesMatchExpectedCount) {
        await handleDownloadBatch(bulletinIds);
        return;
      }
      try {
        const downloadStatuses = await Promise.all(
          completedOfficialReferences.map(getOfficialPdfDownloadStatus),
        );
        if (downloadStatuses.every((status) => status === 'available')) {
          await pdfHook.runOfficialMany(completedOfficialReferences);
        } else {
          pdfHook.setError('La génération est terminée, mais le serveur ne confirme pas la disponibilité de tous les PDF officiels. Aucun téléchargement groupé n’a été lancé.');
        }
      } catch (error) {
        pdfHook.setError(officialBulletinErrorMessage(error));
      }
    }
  };

  const finishMonthlyGeneration = async (
    classId: number,
    result: MonthlyBulletinGenerationResult,
    studentId?: number,
  ) => {
    setLastGeneratedClassSummary([]);
    setLastGeneratedClassIds([]);
    setSelectedBatchIds([]);
    setSelectedId(null);
    setSelectedMonthlyId(null);
    setMonthlyDetail(null);
    setMonthlyDetailLoading(false);
    setMonthlyDetailError(null);
    detailHook.reset();
    setHistoryTypeFilter('monthly');
    setHistoryPeriodMonth(generateMonthId.slice(0, 7));
    setHistorySchoolYearId(String(selectedGenerateClass?.academicYearId ?? ''));
    setFilters((previous) => ({
      ...previous,
      classId,
      termId: Number(generateTermId),
      studentId,
    }));
    setPage(1);
    setMonthlyHistoryRefreshKey((current) => current + 1);
    const firstGeneratedBulletin = result.bulletins.find(
      (bulletin) => typeof bulletin.id === 'string' && bulletin.id.trim().length > 0,
    );
    if (firstGeneratedBulletin) {
      await loadMonthlyDetail(firstGeneratedBulletin.id, result.generationId);
    }
  };

  const handleGenerateMonthlySubmit = async () => {
    const studentId = Number(generateStudentId);
    const classId = Number(generateClassId);
    const termId = Number(generateTermId);
    const [year, month] = generateMonthId.split('-').map(Number);
    if (monthlySelectionMessage) {
      generateHook.setError(monthlySelectionMessage);
      return;
    }
    if (!Number.isSafeInteger(studentId) || studentId <= 0
      || !Number.isSafeInteger(classId) || classId <= 0
      || !Number.isSafeInteger(termId) || termId <= 0
      || !Number.isSafeInteger(year) || !Number.isSafeInteger(month)
      || targetStudent?.classId !== classId
    ) {
      generateHook.setError('Sélectionnez un élève, une classe, une période et un mois valides pour la génération mensuelle.');
      return;
    }

    const scope = monthlyGenerationScope('individual', studentId);
    const result = await generateHook.runMonthly('individual', scope, {
      studentId,
      termId,
      month,
      year,
      selectedEvaluationIds: [...monthlySelectedEvaluationIds].sort((a, b) => a - b),
      interrogationBySubject: monthlyInterrogationRules,
    });
    if (!result) return;
    await finishMonthlyGeneration(classId, result, studentId);
  };

  const handleGenerateMonthlyClassSubmit = async () => {
    const classId = Number(generateClassId);
    const termId = Number(generateTermId);
    const schoolId = selectedGenerateSchoolId;
    const [year, month] = generateMonthId.split('-').map(Number);
    const classStudentCount = generateStudents.filter((student) => student.classId === classId).length;
    if (monthlySelectionMessage) {
      generateHook.setError(monthlySelectionMessage);
      return;
    }
    if (!Number.isSafeInteger(classId) || classId <= 0
      || typeof schoolId !== 'number' || !Number.isSafeInteger(schoolId) || schoolId <= 0
      || !Number.isSafeInteger(termId) || termId <= 0
      || !Number.isSafeInteger(year) || !Number.isSafeInteger(month)
      || classStudentCount === 0
    ) {
      generateHook.setError('Sélectionnez une classe, une période, un mois et des élèves valides pour la génération mensuelle collective.');
      return;
    }

    const scope = monthlyGenerationScope('class');
    const result = await generateHook.runMonthly('class', scope, {
      schoolId,
      classId,
      termId,
      month,
      year,
      selectedEvaluationIds: [...monthlySelectedEvaluationIds].sort((a, b) => a - b),
      interrogationBySubject: monthlyInterrogationRules,
    });
    if (!result) return;
    await finishMonthlyGeneration(classId, result);
  };

  const handleParentLookupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = Number(lookupIdInput);
    if (!Number.isInteger(id) || id <= 0) {
      detailHook.setError('Entrez un identifiant de bulletin valide.');
      return;
    }
    await loadDetailAndMaybeCache(id);
  };

  const handleDownloadPdf = async () => {
    if (!selectedId) return;
    if (['school_admin', 'school_accountant', 'super_admin'].includes(currentRole ?? '')) {
      if (automaticIssuanceMode === null) {
        pdfHook.setError('Le mode de génération du serveur est temporairement indisponible; aucun PDF historique ne sera substitué.');
        return;
      }
      if (automaticIssuanceMode) {
        if (officialHistoryState !== 'ready' || !officialHistory || !officialSchoolId) {
          pdfHook.setError('L’état officiel n’est pas confirmé par le serveur; le téléchargement est indisponible.');
          return;
        }
        const reference = latestOfficialDownloadReference(officialHistory, officialSchoolId);
        if (!reference) {
          pdfHook.setError('Aucune émission officielle téléchargeable n’est confirmée pour cette identité.');
          return;
        }
        const issuance = officialHistory.issuances.find((entry) => entry.issuanceId === reference.issuanceId);
        if (!issuance) {
          pdfHook.setError('Les informations de l’émission officielle sont indisponibles.');
          return;
        }
        if (issuance.downloadStatus !== 'available') {
          pdfHook.setError('La récupération du PDF officiel ne peut pas être confirmée par le serveur.');
          return;
        }
        await handleOfficialDownload(reference);
        return;
      }
    }
    await pdfHook.run(selectedId);
  };

  const handleResumeOfficialPreparation = async (preparation: OfficialBulletinPreparation) => {
    const detail = detailHook.detail;
    if (!detail || !officialSchoolId || !preparation.canResumeByCurrentActor) return;
    setPreparationActionId(preparation.preparationId);
    pdfHook.setError(null);
    try {
      const result = await apiFetch(
        '/api/official-bulletins/issuances/first/recover',
        {
          method: 'POST',
          body: JSON.stringify({
            targetSchoolId: officialSchoolId,
            sourceBulletinId: detail.id,
          }),
        },
      ) as { status?: string; resumed?: boolean };
      if (result.status !== 'completed') {
        throw new Error('Le serveur n’a pas confirmé la finalisation de la reprise.');
      }
      generateHook.setSuccess('La préparation officielle interrompue a été reprise et finalisée.');
      setOfficialHistoryRefreshKey((current) => current + 1);
      await listHook.refresh();
    } catch (error) {
      pdfHook.setError(officialBulletinErrorMessage(error));
      setOfficialHistoryRefreshKey((current) => current + 1);
    } finally {
      setPreparationActionId(null);
    }
  };

  const handleAbandonOfficialPreparation = async (preparation: OfficialBulletinPreparation) => {
    const detail = detailHook.detail;
    if (!detail || !officialSchoolId || currentRole !== 'super_admin'
      || !preparation.canAbandonByCurrentActor
      || !['reserved', 'prepared'].includes(preparation.state)) return;
    setPreparationActionId(preparation.preparationId);
    pdfHook.setError(null);
    try {
      const statusParams = new URLSearchParams({
        schoolId: String(officialSchoolId),
        studentId: String(detail.studentId),
        academicYearId: String(detail.schoolYearId),
        termId: String(detail.termId),
      });
      const recoveryStatus = await apiFetch(
        `/api/official-bulletins/preparations/${encodeURIComponent(preparation.preparationId)}/recovery-status?${statusParams.toString()}`,
      ) as {
        state?: string;
        renderArchiveCommitted?: boolean;
        renderArchiveProofRecorded?: boolean;
        renderNonceReservationCount?: number;
      };
      if (recoveryStatus.state !== preparation.state
        || typeof recoveryStatus.renderArchiveCommitted !== 'boolean'
        || typeof recoveryStatus.renderArchiveProofRecorded !== 'boolean'
        || !Number.isSafeInteger(recoveryStatus.renderNonceReservationCount)
        || Number(recoveryStatus.renderNonceReservationCount) < 0) {
        throw new Error('Le serveur n’a pas confirmé l’état complet de cette préparation; aucun abandon n’a été demandé.');
      }
      const archiveSummary = recoveryStatus.renderArchiveCommitted
        ? `Une archive chiffrée de ressources de rendu${recoveryStatus.renderArchiveProofRecorded ? ' avec preuve de lecture' : ' sans preuve de lecture confirmée'} est enregistrée; elle sera conservée.`
        : recoveryStatus.renderNonceReservationCount > 0
          ? `Aucun engagement d’archive n’est enregistré, mais ${recoveryStatus.renderNonceReservationCount} nonce(s) réservé(s) restent brûlés et un objet non engagé peut subsister dans le stockage; aucun objet ne sera supprimé.`
          : 'Le registre ne montre ni engagement d’archive ni réservation de nonce; l’abandon ne supprime aucun objet du stockage.';
      if (!window.confirm(
        `État serveur : ${recoveryStatus.state}. ${archiveSummary} Confirmer l’abandon audité de cette préparation ? Aucune version officielle émise ne sera supprimée.`,
      )) return;
      await apiFetch(`/api/official-bulletins/preparations/${encodeURIComponent(preparation.preparationId)}/abandon`, {
        method: 'POST',
        body: JSON.stringify({
          targetSchoolId: officialSchoolId,
          studentId: detail.studentId,
          academicYearId: detail.schoolYearId,
          termId: detail.termId,
          reasonCode: preparationClosureReason,
        }),
      });
      generateHook.resetIndividualGenerationKeys(detail.studentId, detail.termId);
      generateHook.setSuccess('La préparation a été abandonnée avec une trace d’audit. Vous pouvez corriger les paramètres puis lancer une nouvelle demande.');
      setOfficialHistoryRefreshKey((current) => current + 1);
    } catch (error) {
      pdfHook.setError(officialBulletinErrorMessage(error));
      setOfficialHistoryRefreshKey((current) => current + 1);
    } finally {
      setPreparationActionId(null);
    }
  };

  const handleDownloadMonthlyPdf = async () => {
    if (!selectedMonthlyId) return;
    await pdfHook.runMonthly(selectedMonthlyId);
  };

  const handleDownloadMonthlyBatch = async (generationId: number | null) => {
    if (generationId == null) return;
    await pdfHook.runMonthlyMany(generationId);
  };

  const handleDownloadBatch = async (ids: number[] = selectedBatchIds) => {
    if (ids.length === 0) return;
    if (['school_admin', 'school_accountant', 'super_admin'].includes(currentRole ?? '')) {
      if (automaticIssuanceMode === null) {
        pdfHook.setError('Le mode de génération du serveur est temporairement indisponible.');
        return;
      }
      try {
        const uniqueIds = Array.from(new Set(ids));
        const references: OfficialBulletinIssuanceDownloadReference[] = [];
        let confirmedHistoricalCount = 0;
        for (const id of uniqueIds) {
          const detail = await fetchBulletinDetail(id);
          const classRecord = classesList.find((item) => item.id === detail.classId);
          const student = studentsList.find((item) => item.id === detail.studentId);
          const schoolId = classRecord?.schoolId ?? (classRecord ? officialSchoolId : null);
          if (!classRecord || !student || !schoolId || student.schoolId !== schoolId) {
            throw new Error(`L’établissement du bulletin ${id} ne peut pas être confirmé.`);
          }
          const params = new URLSearchParams({
            schoolId: String(schoolId),
            studentId: String(detail.studentId),
            academicYearId: String(detail.schoolYearId),
            termId: String(detail.termId),
          });
          const history = parseOfficialBulletinHistory(
            await apiFetch(`/api/official-bulletins/history?${params.toString()}`),
          );
          const reference = latestOfficialDownloadReference(history, schoolId);
          if (!reference) {
            if (automaticIssuanceMode === false && history.state === 'not_issued_confirmed') {
              confirmedHistoricalCount += 1;
              continue;
            }
            throw new Error(noOfficialDownloadMessage(history, id));
          }
          const issuance = history.issuances.find((entry) => entry.issuanceId === reference.issuanceId);
          if (!issuance) {
            throw new Error(`La récupération du PDF officiel du bulletin ${id} ne peut pas être confirmée.`);
          }
          if (automaticIssuanceMode === true && issuance.downloadStatus !== 'available') {
            throw new Error(`La récupération du PDF officiel du bulletin ${id} ne peut pas être confirmée.`);
          }
          references.push(reference);
        }
        const allReferencesAreDistinct = new Set(
          references.map((reference) => reference.issuanceId),
        ).size === references.length
          && new Set(references.map((reference) => reference.officialBulletinId)).size === references.length;
        if (references.length === uniqueIds.length && allReferencesAreDistinct) {
          await pdfHook.runOfficialMany(references);
          return;
        }
        if (automaticIssuanceMode === false && references.length === 0
          && confirmedHistoricalCount === uniqueIds.length) {
          await pdfHook.runMany(uniqueIds);
          return;
        }
        throw new Error(
          'La sélection mélange des bulletins officiellement émis et des bulletins historiques. Séparez la sélection; aucun PDF n’a été téléchargé.',
        );
      } catch (error) {
        pdfHook.setError(officialBulletinErrorMessage(error));
      }
      return;
    }
    await pdfHook.runMany(ids);
  };

  const handleOfficialDownload = async (
    requestedOperation: OfficialBulletinIssuanceDownloadReference,
  ) => {
    if (
      !officialSchoolId
      || !requestedOperation.officialBulletinId
      || !requestedOperation.versionId
      || !requestedOperation.issuanceId
      || !requestedOperation.idempotencyKey.trim()
    ) {
      pdfHook.setError('Les identifiants du PDF officiel ne sont pas disponibles. Actualisez le bulletin et réessayez.');
      return;
    }
    if (officialDownloadInFlightRef.current) return;
    officialDownloadInFlightRef.current = true;
    pdfHook.setError(null);
    const params = new URLSearchParams({
      schoolId: String(officialSchoolId),
      officialBulletinId: String(requestedOperation.officialBulletinId),
    });
    try {
      const blob = await apiFetchBlob(
        `/api/official-bulletins/versions/${requestedOperation.versionId}/issuances/${requestedOperation.issuanceId}/pdf?${params.toString()}`,
        { headers: { 'Idempotency-Key': requestedOperation.idempotencyKey } },
      );
      await assertOfficialPdfBlob(blob);
      const copySuffix = requestedOperation.copyKind === 'duplicate'
        || requestedOperation.copyNumber !== 1
        ? 'duplicata'
        : 'officiel';
      downloadBlob(
        blob,
        `bulletin-${copySuffix}-${detailHook.detail?.id ?? requestedOperation.officialBulletinId}.pdf`,
      );
    } catch (error) {
      pdfHook.setError(officialBulletinErrorMessage(error));
    } finally {
      officialDownloadInFlightRef.current = false;
    }
  };

  const clearHistorySelection = () => {
    setSelectedId(null);
    setSelectedMonthlyId(null);
    setMonthlyDetail(null);
    setMonthlyDetailLoading(false);
    setMonthlyDetailError(null);
    monthlyDetailRequestRef.current += 1;
    detailHook.reset();
  };

  const renderedItems = canList
    ? (isTeacher
      ? listHook.items.filter((item) => teacherClassIds.includes(item.classId) && visibleStudentIds.has(item.studentId))
      : selectedSchoolId != null
        ? listHook.items.filter((item) => visibleStudentIds.has(item.studentId))
        : listHook.items)
    : parentKnownItems;
  const classicHistoryTotal = canList ? listHook.total : parentKnownItems.length;
  const total = canList
    ? (historyTypeFilter !== 'monthly' ? listHook.total : 0)
    + (historyTypeFilter !== 'classic' && canAccessMonthlyHistory ? monthlyHistoryTotal : 0)
    : parentKnownItems.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const automaticGenerationUnavailableReason = canGenerate
    ? automaticIssuanceMode === null
      ? automaticIssuanceModeError
        ?? 'Vérification du mode de génération auprès du serveur…'
      : automaticIssuanceMode === true && !isOfficialAdmin
        ? 'Votre rôle ne permet pas l’émission automatique. Demandez à un administrateur autorisé.'
        : automaticIssuanceMode === true && officialAvailabilityState === 'loading'
          ? 'Vérification des prérequis d’émission officielle auprès du serveur…'
          : automaticIssuanceMode === true
            && (officialAvailabilityState !== 'ready' || officialAvailability?.canIssue !== true)
            ? officialAvailability?.issueCode === 'OFFICIAL_BULLETIN_REGISTRY_WRITES_DISABLED'
              ? 'Les écritures du registre officiel sont verrouillées côté serveur.'
              : officialAvailability?.issueCode === 'OFFICIAL_BULLETIN_LOCAL_ISSUANCE_NOT_ALLOWED'
                ? 'Les prérequis sécurisés d’émission locale ne sont pas satisfaits.'
                : 'Le serveur ne confirme pas la disponibilité du registre et de son archivage; la génération est bloquée.'
            : null
    : null;
  const automaticGenerationUnavailable = automaticGenerationUnavailableReason !== null;
  const generationAvailabilityMessage = automaticGenerationUnavailableReason
    ?? (generateStudentId
      && generateTermId
      && generationDataLoadState === 'ready'
      && !hasSelectedBulletinEvaluations
      ? 'Sélectionnez au moins une évaluation admissible à inclure dans le bulletin.'
      : generateClassId
        && generateTermId
        && generationDataLoadState === 'ready'
        && !generateStudents.some((student) => String(student.classId) === generateClassId)
        ? 'Aucun élève n’est disponible dans cette classe pour la génération collective.'
        : null);
  return (
    <div className="space-y-6" id="bulletins-view">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-800">Bulletins scolaires</h2>
          <p className="text-sm text-slate-500">Bulletins classiques et mensuels.</p>
        </div>
        <div className="flex items-center gap-2">
          {selectedMonthlyId == null && historyTypeFilter !== 'monthly' && (
            <button
            type="button"
            onClick={() => handleDownloadBatch()}
            disabled={pdfHook.batchLoading || selectedBatchIds.length === 0}
            className="inline-flex items-center gap-2 text-xs px-3 py-2 rounded-xl border border-indigo-200 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50"
          >
            {pdfHook.batchLoading && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            {pdfHook.batchLoading ? 'Téléchargement en cours…' : `Telecharger la selection (${selectedBatchIds.length})`}
            </button>
          )}
          {selectedMonthlyId != null
            && monthlyDetail?.generationId != null
            && monthlyDetail.calculationParametersSnapshot.generationMode === 'class' && (
              <button
                type="button"
                onClick={() => handleDownloadMonthlyBatch(monthlyDetail.generationId)}
                disabled={pdfHook.batchLoading}
                className="inline-flex items-center gap-2 text-xs px-3 py-2 rounded-xl border border-indigo-200 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50"
              >
                {pdfHook.batchLoading && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                {pdfHook.batchLoading ? 'Téléchargement en cours…' : 'Télécharger les bulletins de la classe'}
              </button>
            )}
          <div className="flex items-center gap-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-100 px-3 py-2 rounded-xl">
            <ShieldCheck className="h-4 w-4" />
            <span>Securise par role et ownership</span>
          </div>
        </div>
      </div>

      <BulletinActions
        canGenerate={canGenerate}
        isParent={isParent}
        schoolsList={generateSchools}
        classesList={generateClasses}
        studentsList={generateStudents}
        termOptions={termOptions}
        monthOptions={generateMonthOptions}
        generateSchoolId={generateSchoolId}
        generateClassId={generateClassId}
        generateStudentId={generateStudentId}
        generateTermId={generateTermId}
        generateMonthId={generateMonthId}
        lookupIdInput={lookupIdInput}
        isGenerateLoading={generateHook.loading}
        hasSelectedBulletinEvaluations={
          hasSelectedBulletinEvaluations && !automaticGenerationUnavailable
        }
        generateError={generateHook.error}
        generateSuccess={generateHook.success}
        canGenerateClassBulk={
          Boolean(generateClassId)
          && hasSelectedGenerateSchool
          && Boolean(generateTermId)
          && generateStudents.some((student) => String(student.classId) === generateClassId)
          && !automaticGenerationUnavailable
        }
        generateClassStudentsCount={generateStudents.filter((student) => String(student.classId) === generateClassId).length}
        isResumingClassGeneration={
          automaticIssuanceMode === true
          && pendingClassGenerationScopes[`${selectedGenerateSchoolId}:${Number(generateClassId)}:${Number(generateTermId)}`] === true
        }
        compositionValidationMessage={compositionValidationMessage}
        monthlySelectionMessage={monthlySelectionMessage}
        canGenerateMonthlyClass={
          hasSelectedGenerateSchool
          && Boolean(generateClassId)
          && Boolean(generateTermId)
          && generateStudents.some((student) => String(student.classId) === generateClassId)
        }
        isResumingMonthlyIndividual={
          Boolean(generateStudentId)
          && generateHook.hasPendingMonthlyGeneration(
            monthlyGenerationScope('individual', Number(generateStudentId)),
            monthlyInterrogationRules,
          )
        }
        isResumingMonthlyGeneration={
          Boolean(monthlyGenerationScope('class'))
          && generateHook.hasPendingMonthlyGeneration(
            monthlyGenerationScope('class'),
            monthlyInterrogationRules,
          )
        }
        studentsLoadState={studentsLoadState}
        studentLoadError={studentLoadError}
        classesLoadState={classesLoadState}
        classLoadError={classLoadError}
        generationDataLoadState={generationDataLoadState}
        generationDataLoadError={generationDataLoadError}
        onGenerateSchoolChange={(value) => {
          updateGenerateSchoolId(value);
          setGenerateClassId('');
          setGenerateStudentId('');
          setGenerateTermId('');
          setGenerateMonthId('');
          setAvailableTermIds([]);
        }}
        onGenerateClassChange={(value) => {
          setGenerateClassId(value);
          setGenerateStudentId('');
          setGenerateTermId('');
          setGenerateMonthId('');
          setAvailableTermIds([]);
        }}
        onGenerateStudentChange={setGenerateStudentId}
        onGenerateTermChange={setGenerateTermId}
        onGenerateMonthChange={setGenerateMonthId}
        onGenerateClassSubmit={() => handleGenerateClassSubmit()}
        onGenerateMonthlySubmit={() => handleGenerateMonthlySubmit()}
        onGenerateMonthlyClassSubmit={() => handleGenerateMonthlyClassSubmit()}
        onLookupIdInputChange={setLookupIdInput}
        onGenerateSubmit={handleGenerateSubmit}
        onParentLookupSubmit={handleParentLookupSubmit}
        onReloadParentKnown={loadParentCached}
      />
      {canGenerate && generationAvailabilityMessage && (
        <p className="text-xs text-amber-800" role="status">
          {generationAvailabilityMessage}
        </p>
      )}

      {canGenerate && generationDataLoadState === 'loading' && (
        <p className="text-xs text-slate-500" role="status">
          Chargement des évaluations et des notes…
        </p>
      )}
      {canGenerate
        && (generationDataLoadState === 'ready' || monthlySelectedEvaluationIds.length > 0)
        && (generateEvaluations.length > 0 || monthlySelectedEvaluationIds.length > 0)
        && (
        <section className="bg-white border border-slate-100 rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-700">Evaluations a prendre en compte</h3>
              <p className="text-xs text-slate-500">La validation classique et la sélection mensuelle sont indépendantes.</p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-3">
              <label className="text-xs text-slate-600">
                Type d’évaluation
                <select
                  aria-label="Filtrer les évaluations par type"
                  value={evaluationTypeFilter}
                  onChange={(event) => setEvaluationTypeFilter(event.target.value as MonthlyEvaluationTypeFilter)}
                  className="ml-2 rounded-lg border border-slate-200 px-2 py-1"
                >
                  <option value="all">Tous les types</option>
                  <option value="evaluation_mensuelle">Évaluations mensuelles</option>
                  <option value="devoir">Devoirs</option>
                  <option value="interrogation">Interrogations</option>
                  <option value="composition">Compositions</option>
                </select>
              </label>
              <label className="text-xs text-slate-600">
                Règles à configurer
                <select
                  aria-label="Règles d’interrogation pour"
                  value={interrogationRuleConfiguration}
                  onChange={(event) => setInterrogationRuleConfiguration(event.target.value as 'classic' | 'monthly')}
                  className="ml-2 rounded-lg border border-slate-200 px-2 py-1"
                >
                  <option value="classic">Bulletin classique</option>
                  <option value="monthly">Bulletin mensuel</option>
                </select>
              </label>
              <button
                type="button"
                onClick={resetInterrogationRules}
                className="rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Réinitialiser toutes les matières
              </button>
              <label className="flex items-center gap-2 text-xs font-semibold text-indigo-700">
              <input
                ref={allEvaluationsCheckboxRef}
                type="checkbox"
                checked={displayedEvaluations.length > 0 && selectedEvaluationCount === displayedEvaluations.length}
                disabled={validationBusyId != null}
                onChange={() => setEvaluationsValidation(displayedEvaluations, selectedEvaluationCount !== displayedEvaluations.length)}
              />
              Toutes les evaluations
              </label>
            </div>
          </div>
          <p className="text-xs text-slate-500">
            Les meilleures notes sont déterminées automatiquement pour chaque élève. Les interrogations retenues peuvent donc être différentes d’un élève à l’autre.
          </p>
          {interrogationRulesNotice && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
              {interrogationRulesNotice}
            </p>
          )}
          {monthlySelectedEvaluationIds.length > 0 && (
            <div className="rounded-xl border border-violet-100 bg-violet-50 p-3" aria-label="Évaluations sélectionnées pour le bulletin mensuel">
              <p className="text-xs font-semibold text-violet-800">
                Sélection mensuelle ({monthlySelectedEvaluationIds.length}) — visible même si un filtre masque une évaluation
              </p>
              <ul className="mt-2 flex flex-wrap gap-2">
                {monthlySelectedEvaluationIds.map((id) => {
                  const evaluation = evaluationsList.find((item) => item.id === id);
                  return (
                    <li key={id} className="inline-flex items-center gap-2 rounded-lg bg-white px-2 py-1 text-xs text-slate-700">
                      <span>
                        {evaluation
                          ? `${evaluation.title || 'Évaluation sans titre'} · ${evaluation.date}`
                          : `Évaluation ${id} indisponible`}
                      </span>
                      <button
                        type="button"
                        aria-label={`Retirer l’évaluation ${id} de la sélection mensuelle`}
                        onClick={() => toggleMonthlyEvaluationSelection(id)}
                        className="font-bold text-violet-700"
                      >
                        ×
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <div className="space-y-2">
            {evaluationGroups.map(({ key, subject, evaluations, candidateCount, subjectId }) => {
              const selectedCount = evaluations.filter(isEvaluationValidated).length;
              const isOpen = openEvaluationSubjects[key] ?? true;
              const allSelected = selectedCount === evaluations.length;
              const ruleKey = subjectId == null ? null : subjectRuleKey(subjectId);
              const rule = ruleKey ? activeInterrogationRules[ruleKey] ?? { mode: 'all' as const } : null;
              return (
                <div key={key} className="rounded-xl border border-slate-200 overflow-hidden">
                  <div className="flex flex-col gap-2 bg-slate-50 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => setOpenEvaluationSubjects((previous) => ({ ...previous, [key]: !isOpen }))}
                        className="flex min-w-0 items-center gap-2 text-left text-sm font-semibold text-slate-700"
                        aria-expanded={isOpen}
                      >
                        <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${isOpen ? '' : '-rotate-90'}`} />
                        <span className="truncate">{subject}</span>
                      </button>
                      <span className="shrink-0 text-xs font-semibold text-slate-500 sm:hidden">
                        {candidateCount > 0
                          ? `${candidateCount} interrogation(s) candidate(s)`
                          : `${selectedCount}/${evaluations.length} selectionnees`}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
                      {candidateCount > 0 && subjectId != null && rule && (
                        candidateCount === 1 ? (
                          <span className="text-xs text-slate-600">
                            1 interrogation candidate — toutes les interrogations
                          </span>
                        ) : (
                          <label className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
                            <span>Interrogations à retenir</span>
                            <select
                              aria-label={`Interrogations à retenir — ${subject}`}
                              value={rule.mode === 'best_n' ? String(rule.count) : 'all'}
                              onChange={(event) => {
                                const value = event.target.value;
                                setInterrogationRuleForSubject(
                                  subjectId,
                                  value === 'all'
                                    ? { mode: 'all' }
                                    : { mode: 'best_n', count: Number(value) },
                                );
                              }}
                              className="rounded-lg border border-slate-200 bg-white px-2 py-1"
                            >
                              <option value="all">Toutes les interrogations</option>
                              {Array.from({ length: Math.max(0, candidateCount - 1) }, (_, index) => {
                                const count = index + 1;
                                return (
                                  <option key={count} value={count}>
                                    {count === 1 ? 'La meilleure interrogation' : `Les ${count} meilleures interrogations`}
                                  </option>
                                );
                              })}
                            </select>
                            <span className="text-slate-500">{candidateCount} candidates</span>
                          </label>
                        )
                      )}
                      {evaluations.length > 0 && (
                        <span className="hidden shrink-0 text-xs font-semibold text-slate-500 sm:inline">
                          {selectedCount}/{evaluations.length} selectionnees
                        </span>
                      )}
                    </div>
                  </div>
                  {isOpen && (
                    <div className="p-2">
                      <div className="mb-2 flex flex-wrap gap-2 px-1">
                        <button
                          type="button"
                          disabled={allSelected || validationBusyId != null}
                          onClick={() => setEvaluationsValidation(evaluations, true)}
                          className="rounded-lg border border-emerald-200 px-2 py-1 text-[11px] font-semibold text-emerald-700 disabled:opacity-50"
                        >
                          Tout selectionner
                        </button>
                        <button
                          type="button"
                          disabled={selectedCount === 0 || validationBusyId != null}
                          onClick={() => setEvaluationsValidation(evaluations, false)}
                          className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 disabled:opacity-50"
                        >
                          Tout deselectionner
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-2 px-1">
                        {evaluations.map((evaluation) => {
                          const validated = isEvaluationValidated(evaluation);
                          const monthlySelected = monthlySelectedIdSet.has(evaluation.id);
                          const missing = missingGradeCount(evaluation);
                          const gradeCount = gradesList.filter((grade) => grade.evaluationId === evaluation.id).length;
                          const classStudentCount = generateStudents.filter((student) => student.classId === evaluation.classId).length;
                          return (
                            <div key={evaluation.id} className="flex min-w-[14rem] flex-1 items-start gap-3 rounded-lg border border-slate-100 p-2">
                              <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
                                <input
                                  type="checkbox"
                                  checked={validated}
                                  disabled={validationBusyId != null}
                                  onChange={() => handleToggleEvaluation(evaluation)}
                                  aria-label={`Validation classique : ${evaluation.title || 'Évaluation sans titre'}`}
                                  className="mt-1"
                                />
                                <span className="min-w-0 text-sm text-slate-700">
                                  <span className="block font-semibold">{evaluation.title || 'Evaluation sans titre'}</span>
                                  <span className="block text-xs text-slate-500">{evaluation.date} · Coef. {evaluation.coefficient}</span>
                                  <span className={`block text-xs ${missing > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                                    {gradeCount}/{classStudentCount} notes{missing > 0 ? ` · ${missing} manquante(s)` : ''}
                                  </span>
                                </span>
                              </label>
                              <label className="flex shrink-0 cursor-pointer items-center gap-1 text-[11px] font-medium text-violet-700">
                                <input
                                  type="checkbox"
                                  checked={monthlySelected}
                                  disabled={!monthlySelectionContextKey}
                                  onChange={() => toggleMonthlyEvaluationSelection(evaluation.id)}
                                  aria-label={`Sélection mensuelle : ${evaluation.title || 'Évaluation sans titre'}`}
                                />
                                Mensuel
                              </label>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {generateSchoolId && (schoolScopedClassesLoading || schoolScopedClassesError) && (
        <p className="text-xs text-slate-500">
          {schoolScopedClassesLoading ? 'Chargement des classes de l ecole...' : schoolScopedClassesError}
        </p>
      )}

      {historyTypeFilter !== 'monthly' && lastGeneratedClassSummary.length > 0 && (
        <section className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 space-y-2">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm font-semibold text-emerald-800">
              Résultat de la génération : {lastGeneratedClassSummary.length} bulletin(s) terminé(s).
            </p>
            <button
              type="button"
              onClick={() => handleDownloadBatch(lastGeneratedClassIds)}
              disabled={pdfHook.batchLoading || lastGeneratedClassIds.length === 0}
              className="inline-flex items-center gap-2 text-xs px-3 py-2 rounded-xl border border-emerald-300 text-emerald-800 bg-white hover:bg-emerald-100 disabled:opacity-50"
            >
              {pdfHook.batchLoading && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {pdfHook.batchLoading ? 'Téléchargement en cours…' : `Telecharger les ${lastGeneratedClassIds.length} bulletins`}
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
            {lastGeneratedClassSummary.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => loadDetailAndMaybeCache(item.id)}
                className="text-left rounded-xl border border-emerald-200 bg-white/90 hover:bg-white px-3 py-2"
              >
                <p className="text-sm font-semibold text-slate-800">{item.studentName}</p>
                <p className="text-xs text-slate-600">{item.className} • {item.termName}</p>
                <p className="text-[11px] text-emerald-700">Bulletin ID {item.id}</p>
              </button>
            ))}
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <BulletinsList
          canList={canList}
          loading={listHook.loading}
          error={listHook.error}
          items={renderedItems}
          monthlyItems={monthlyHistoryItems}
          monthlyLoading={monthlyHistoryLoading}
          monthlyError={monthlyHistoryError}
          monthlyTotal={monthlyHistoryTotal}
          total={classicHistoryTotal}
          page={page}
          selectedId={selectedId}
          selectedMonthlyId={selectedMonthlyId}
          canAccessMonthlyHistory={canAccessMonthlyHistory}
          visibleClasses={visibleClasses}
          visibleStudents={visibleStudents}
          termOptions={termOptions}
          historyTypeFilter={historyTypeFilter}
          historySchoolYearId={historySchoolYearId}
          historyAcademicYearOptions={historyAcademicYearOptions}
          historyPeriodMonth={historyPeriodMonth}
          filters={filters}
          onRefresh={() => {
            setLastGeneratedClassSummary([]);
            setLastGeneratedClassIds([]);
            listHook.refresh();
            setMonthlyHistoryRefreshKey((current) => current + 1);
          }}
          onSelect={loadDetailAndMaybeCache}
          onSelectMonthly={loadMonthlyDetail}
          onHistoryTypeChange={(value) => {
            setHistoryTypeFilter(value);
            clearHistorySelection();
            setPage(1);
          }}
          onHistorySchoolYearChange={(value) => {
            setHistorySchoolYearId(value);
            clearHistorySelection();
            setPage(1);
          }}
          onHistoryPeriodMonthChange={(value) => {
            setHistoryPeriodMonth(value);
            clearHistorySelection();
            setPage(1);
          }}
          onPrevPage={() => setPage((prev) => Math.max(1, prev - 1))}
          onNextPage={() => setPage((prev) => Math.min(totalPages, prev + 1))}
          onResetFilters={() => {
            setLastGeneratedClassSummary([]);
            setLastGeneratedClassIds([]);
            setFilters({});
            setHistoryTypeFilter('all');
            setHistorySchoolYearId('');
            setHistoryPeriodMonth('');
            clearHistorySelection();
            setPage(1);
          }}
          onFilterClassChange={(value) => {
            setLastGeneratedClassSummary([]);
            setLastGeneratedClassIds([]);
            setFilters((prev) => ({ ...prev, classId: value ? Number(value) : undefined, studentId: undefined }));
            setPage(1);
          }}
          onFilterStudentChange={(value) => {
            setLastGeneratedClassSummary([]);
            setLastGeneratedClassIds([]);
            setFilters((prev) => ({ ...prev, studentId: value ? Number(value) : undefined }));
            setPage(1);
          }}
          onFilterTermChange={(value) => {
            setLastGeneratedClassSummary([]);
            setLastGeneratedClassIds([]);
            setFilters((prev) => ({ ...prev, termId: value ? Number(value) : undefined }));
            setPage(1);
          }}
          selectedForBatchIds={selectedBatchIds}
          onToggleBatchSelection={(id, checked) => {
            setSelectedBatchIds((prev) => {
              if (checked) return prev.includes(id) ? prev : [...prev, id];
              return prev.filter((value) => value !== id);
            });
          }}
          onToggleSelectAllVisible={(checked) => {
            setSelectedBatchIds((prev) => {
              const visibleIds = renderedItems.map((item) => item.id);
              if (checked) {
                return Array.from(new Set([...prev, ...visibleIds]));
              }
              return prev.filter((id) => !visibleIds.includes(id));
            });
          }}
        />

        {isOfficialAdmin && officialHistoryState === 'ready' && officialHistory && detailHook.detail
          && officialHistory.preparations.some((preparation) => (
            ['reserved', 'prepared', 'published'].includes(preparation.state)
          )) && (
          <section
            className="rounded-2xl border border-amber-200 bg-amber-50 p-4"
            aria-label="Reprise des préparations officielles"
            aria-live="polite"
          >
            <h3 className="text-sm font-semibold text-amber-950">Préparation officielle à traiter</h3>
            <p className="mt-1 text-xs text-amber-900">
              Le registre confirme une préparation non finalisée pour ce bulletin. Une reprise vérifie de nouveau l’identité et les données; aucun nouveau snapshot n’est lié avant cette vérification.
            </p>
            <ul className="mt-3 space-y-3">
              {officialHistory.preparations
                .filter((preparation) => ['reserved', 'prepared', 'published'].includes(preparation.state))
                .map((preparation) => (
                  <li key={preparation.preparationId} className="rounded-xl border border-amber-200 bg-white p-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="text-xs text-slate-700">
                        <span className="font-semibold">État : {preparation.state}</span>
                        <span className="ml-2 text-slate-500">
                          Créée le {new Date(preparation.createdAt).toLocaleString('fr-FR')}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {preparation.canResumeByCurrentActor && (
                          <button
                            type="button"
                            disabled={preparationActionId !== null}
                            onClick={() => void handleResumeOfficialPreparation(preparation)}
                            className="rounded-lg bg-indigo-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
                          >
                            {preparationActionId === preparation.preparationId ? 'Reprise en cours…' : 'Reprendre cette préparation'}
                          </button>
                        )}
                        {currentRole === 'super_admin'
                          && ['reserved', 'prepared'].includes(preparation.state)
                          && preparation.canAbandonByCurrentActor && (
                          <>
                            <label className="sr-only" htmlFor={`preparation-close-reason-${preparation.preparationId}`}>
                              Motif d’abandon de la préparation
                            </label>
                            <select
                              id={`preparation-close-reason-${preparation.preparationId}`}
                              value={preparationClosureReason}
                              disabled={preparationActionId !== null}
                              onChange={(event) => setPreparationClosureReason(
                                event.target.value as typeof preparationClosureReason,
                              )}
                              className="rounded-lg border border-amber-300 bg-white px-2 py-2 text-xs"
                            >
                              <option value="SOURCE_DATA_INVALID">Données source invalides</option>
                              <option value="IRRECOVERABLE_RENDER">Rendu irrécupérable</option>
                              <option value="POLICY_ABORTED">Interruption selon la politique</option>
                              <option value="OTHER">Autre motif</option>
                            </select>
                            <button
                              type="button"
                              disabled={preparationActionId !== null}
                              onClick={() => void handleAbandonOfficialPreparation(preparation)}
                              className="rounded-lg border border-rose-300 px-3 py-2 text-xs font-semibold text-rose-800 disabled:opacity-50"
                            >
                              {preparationActionId === preparation.preparationId ? 'Abandon en cours…' : 'Abandonner avec audit'}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    {!preparation.canResumeByCurrentActor && currentRole !== 'super_admin' && (
                      <p className="mt-2 text-xs text-slate-600">
                        Cette préparation n’est pas reprenable par votre session. Un Super Admin peut examiner la possibilité d’un abandon audité si le registre l’autorise.
                      </p>
                    )}
                  </li>
                ))}
            </ul>
          </section>
        )}

        <BulletinDetailView
          detail={detailHook.detail}
          monthlyDetail={monthlyDetail}
          loading={detailHook.loading}
          monthlyLoading={monthlyDetailLoading}
          error={detailHook.error || pdfHook.error}
          monthlyError={monthlyDetailError || pdfHook.monthlyError}
          selectedId={selectedId}
          selectedMonthlyId={selectedMonthlyId}
          liveNotes={liveNotesForDetail}
          subjectBreakdown={subjectBreakdownForDetail}
          classTeacherName={classTeacherNameForDetail}
          pdfLoading={selectedId != null && pdfHook.isDownloading(selectedId)}
          onDownloadPdf={handleDownloadPdf}
          monthlyPdfLoading={pdfHook.monthlyLoading}
          onDownloadMonthlyPdf={handleDownloadMonthlyPdf}
        />
      </div>
    </div>
  );
}
