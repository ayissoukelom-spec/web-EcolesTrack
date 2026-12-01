export type InterrogationRule =
  | { mode: 'all' }
  | { mode: 'best_n'; count: number };

export type InterrogationBySubject = Record<string, InterrogationRule>;

export interface BulletinCalculationEvaluationTrace {
  evaluationId: number;
  subjectId?: number | null;
  subject: string;
  title: string;
  type?: string | null;
  date?: string | null;
  coefficient: number;
  maxScore: number;
  originalScore?: string | null;
  rawScore: number | null;
  normalizedScore: number | null;
  weightedScore: number | null;
  countedInAverage: boolean;
  excludedReason?: string;
  interrogationRule?: InterrogationRule;
}

export interface BulletinGenerationCalculationSnapshot {
  calculationVersion: 1;
  officialOperationKey?: string;
  officialStudentIds?: number[];
  generationType: 'class' | 'individual';
  classId: number;
  schoolYearId: number;
  termId: number;
  schoolIds: number[];
  studentIds: number[];
  interrogationBySubject: InterrogationBySubject;
  candidateEvaluations: Array<{
    evaluationId: number;
    schoolId: number | null;
    subjectId: number | null;
    subject: string;
    title: string;
    type: string | null;
    date: string | null;
    coefficient: number;
    maxScore: number;
  }>;
  sourceFingerprint: string;
  schoolSourceFingerprints: Record<string, string>;
}

export interface BulletinCalculationSnapshot {
  calculationVersion: 1;
  generationId: number | null;
  sourceFingerprint: string;
  interrogationBySubject: InterrogationBySubject;
  candidateEvaluationIdsBySubject: Record<string, number[]>;
  retainedEvaluationIdsBySubject: Record<string, number[]>;
  evaluations: BulletinCalculationEvaluationTrace[];
}

export interface InterrogationEvaluationCandidate {
  id: number;
  subjectId?: number | null;
}

export interface InterrogationScoreCandidate {
  evaluationId: number;
  subjectId: number;
  normalizedScore: number;
  coefficient: number;
  date?: string | null;
}

export class InterrogationRuleValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InterrogationRuleValidationError';
  }
}

export const subjectRuleKey = (subjectId: number): string => `subject:${subjectId}`;

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

export const resolveInterrogationBySubject = (
  value: unknown,
  candidates: InterrogationEvaluationCandidate[],
): InterrogationBySubject => {
  if (value !== undefined && !isRecord(value)) {
    throw new InterrogationRuleValidationError('interrogationBySubject doit être un objet.');
  }

  const candidateCounts = new Map<number, Set<number>>();
  for (const candidate of candidates) {
    if (!Number.isSafeInteger(candidate.subjectId) || Number(candidate.subjectId) <= 0) continue;
    const evaluationIds = candidateCounts.get(candidate.subjectId as number) ?? new Set<number>();
    evaluationIds.add(candidate.id);
    candidateCounts.set(candidate.subjectId as number, evaluationIds);
  }

  const supplied = (value ?? {}) as Record<string, unknown>;
  const normalized = new Map<number, InterrogationRule>();
  for (const [key, rawRule] of Object.entries(supplied)) {
    const match = /^subject:([1-9]\d*)$/.exec(key);
    const subjectId = match ? Number(match[1]) : NaN;
    const availableCount = candidateCounts.get(subjectId)?.size ?? 0;
    if (!Number.isSafeInteger(subjectId) || availableCount === 0 || !isRecord(rawRule)) {
      throw new InterrogationRuleValidationError('Une règle d’interrogation référence une matière sans interrogation candidate.');
    }

    if (rawRule.mode === 'all' && Object.keys(rawRule).length === 1) {
      normalized.set(subjectId, { mode: 'all' });
      continue;
    }
    if (
      rawRule.mode === 'best_n'
      && Object.keys(rawRule).length === 2
      && Number.isSafeInteger(rawRule.count)
      && Number(rawRule.count) > 0
      && Number(rawRule.count) <= availableCount
    ) {
      normalized.set(subjectId, { mode: 'best_n', count: Number(rawRule.count) });
      continue;
    }

    throw new InterrogationRuleValidationError('Une règle de sélection des interrogations est invalide.');
  }

  const result: InterrogationBySubject = {};
  for (const subjectId of Array.from(candidateCounts.keys()).sort((a, b) => a - b)) {
    result[subjectRuleKey(subjectId)] = normalized.get(subjectId) ?? { mode: 'all' };
  }
  return result;
};

const compareEvaluationDates = (left: string | null | undefined, right: string | null | undefined): number => {
  const leftDate = typeof left === 'string' ? left.slice(0, 10) : '';
  const rightDate = typeof right === 'string' ? right.slice(0, 10) : '';
  if (!leftDate) return rightDate ? 1 : 0;
  if (!rightDate) return -1;
  return leftDate.localeCompare(rightDate);
};

export const selectBestInterrogationEvaluationIds = (
  candidates: InterrogationScoreCandidate[],
  interrogationBySubject: InterrogationBySubject,
): Set<number> => {
  const candidatesBySubject = new Map<number, InterrogationScoreCandidate[]>();
  for (const candidate of candidates) {
    const group = candidatesBySubject.get(candidate.subjectId) ?? [];
    group.push(candidate);
    candidatesBySubject.set(candidate.subjectId, group);
  }

  const selectedIds = new Set<number>();
  for (const [subjectId, subjectCandidates] of candidatesBySubject) {
    const ordered = [...subjectCandidates].sort((left, right) => (
      right.normalizedScore - left.normalizedScore
      || right.coefficient - left.coefficient
      || compareEvaluationDates(left.date, right.date)
      || left.evaluationId - right.evaluationId
    ));
    const rule = interrogationBySubject[subjectRuleKey(subjectId)] ?? { mode: 'all' as const };
    const selected = rule.mode === 'best_n' ? ordered.slice(0, rule.count) : ordered;
    for (const candidate of selected) selectedIds.add(candidate.evaluationId);
  }
  return selectedIds;
};
