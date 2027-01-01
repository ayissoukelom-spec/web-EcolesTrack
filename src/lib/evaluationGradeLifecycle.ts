import { classes, evaluations } from '../db/schema';

export type GradeHistoryState = 'never' | 'ever' | 'unknown';

/** Lock the required non-nullable evaluation scope while leaving optional subject metadata unlocked. */
export function evaluationTransferLockConfig() {
  return { of: [evaluations, classes] };
}

export interface EvaluationGradeScope {
  id: number;
  schoolId: number | null;
  classId: number;
  academicYearId: number;
  termId: number | null;
  maxScore: number;
}

export type GradeLifecycleConflict =
  | 'same_evaluation'
  | 'scope_mismatch'
  | 'incompatible_scale'
  | 'destination_not_empty'
  | 'duplicate_source_pair'
  | 'incompatible_destination_participation'
  | 'incompatible_source_participation';

export interface GradeLifecycleValidation {
  ok: boolean;
  conflict?: GradeLifecycleConflict;
}

export function validateEvaluationGradeTransfer(input: {
  source: EvaluationGradeScope;
  destination: EvaluationGradeScope;
  sourceGrades: Array<{ studentId: number }>;
  destinationGradeCount: number;
  sourceParticipationByStudent: Map<number, string>;
  destinationParticipationByStudent: Map<number, string>;
}): GradeLifecycleValidation {
  const { source, destination, sourceGrades } = input;
  if (source.id === destination.id) return { ok: false, conflict: 'same_evaluation' };
  if (source.schoolId == null
    || destination.schoolId !== source.schoolId
    || destination.classId !== source.classId
    || destination.academicYearId !== source.academicYearId
    || source.termId == null
    || destination.termId !== source.termId) {
    return { ok: false, conflict: 'scope_mismatch' };
  }
  if (source.maxScore !== destination.maxScore) return { ok: false, conflict: 'incompatible_scale' };
  if (input.destinationGradeCount !== 0) return { ok: false, conflict: 'destination_not_empty' };

  const seen = new Set<number>();
  for (const grade of sourceGrades) {
    if (seen.has(grade.studentId)) return { ok: false, conflict: 'duplicate_source_pair' };
    seen.add(grade.studentId);
    const sourceStatus = input.sourceParticipationByStudent.get(grade.studentId);
    if (sourceStatus != null && sourceStatus !== 'pending' && sourceStatus !== 'graded') {
      return { ok: false, conflict: 'incompatible_source_participation' };
    }
    const destinationStatus = input.destinationParticipationByStudent.get(grade.studentId);
    if (destinationStatus != null && destinationStatus !== 'pending') {
      return { ok: false, conflict: 'incompatible_destination_participation' };
    }
  }
  return { ok: true };
}

export function resolveLegacyGradeHistoryState(input: {
  currentGradeCount: number;
  hasPositiveHistoricalEvidence: boolean;
}): GradeHistoryState {
  return input.currentGradeCount > 0 || input.hasPositiveHistoricalEvidence ? 'ever' : 'unknown';
}

export function canDeleteEvaluationWithGradeHistory(input: {
  state: GradeHistoryState;
  currentGradeCount: number;
  hasOfficialBulletinReference: boolean;
  hasBlockingDependency: boolean;
}): boolean {
  return input.state === 'never'
    && input.currentGradeCount === 0
    && !input.hasOfficialBulletinReference
    && !input.hasBlockingDependency;
}

export function isGradeHistoryTransitionAllowed(
  current: GradeHistoryState,
  next: GradeHistoryState,
): boolean {
  if (current === next) return true;
  return next === 'ever' && (current === 'never' || current === 'unknown');
}
