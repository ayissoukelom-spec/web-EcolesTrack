import { describe, expect, it } from 'vitest';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { classes, evaluations, subjects } from '../db/schema';
import {
  canDeleteEvaluationWithGradeHistory,
  evaluationTransferLockConfig,
  isGradeHistoryTransitionAllowed,
  resolveLegacyGradeHistoryState,
  validateEvaluationGradeTransfer,
} from './evaluationGradeLifecycle';

const source = { id: 1, schoolId: 10, classId: 20, academicYearId: 30, termId: 40, maxScore: 20 };
const destination = { ...source, id: 2 };

describe('evaluation grade lifecycle rules', () => {
  it('generates FOR UPDATE OF evaluations and classes, excluding the nullable subjects side of the left join', () => {
    const query = drizzle.mock().select({
      id: evaluations.id,
      subject: sql<string>`COALESCE(${subjects.name}, ${evaluations.subject})`,
    }).from(evaluations)
      .innerJoin(classes, eq(classes.id, evaluations.classId))
      .leftJoin(subjects, eq(subjects.id, evaluations.subjectId))
      .where(inArray(evaluations.id, [1, 2]))
      .orderBy(asc(evaluations.id))
      .for('update', evaluationTransferLockConfig());

    const generatedSql = query.toSQL().sql;
    expect(generatedSql).toContain('for update of "evaluations", "classes"');
    expect(generatedSql).not.toContain('for update of "evaluations", "classes", "subjects"');
  });

  it('permits an integral transfer across different evaluation metadata with the same scope and scale', () => {
    expect(validateEvaluationGradeTransfer({
      source, destination,
      sourceGrades: [{ studentId: 7 }, { studentId: 8 }],
      destinationGradeCount: 0,
      sourceParticipationByStudent: new Map([[7, 'graded'], [8, 'pending']]),
      destinationParticipationByStudent: new Map([[7, 'pending']]),
    })).toEqual({ ok: true });
  });

  it.each([
    ['school', { ...destination, schoolId: 11 }],
    ['class', { ...destination, classId: 21 }],
    ['year', { ...destination, academicYearId: 31 }],
    ['period', { ...destination, termId: 41 }],
  ])('rejects a transfer with a different %s', (_label, differentDestination) => {
    expect(validateEvaluationGradeTransfer({
      source, destination: differentDestination,
      sourceGrades: [{ studentId: 7 }], destinationGradeCount: 0,
      sourceParticipationByStudent: new Map(), destinationParticipationByStudent: new Map(),
    })).toEqual({ ok: false, conflict: 'scope_mismatch' });
  });

  it('rejects incompatible scales and a non-empty destination without overwriting', () => {
    const input = {
      source, destination: { ...destination, maxScore: 100 }, sourceGrades: [{ studentId: 7 }],
      destinationGradeCount: 0, sourceParticipationByStudent: new Map<number, string>(),
      destinationParticipationByStudent: new Map<number, string>(),
    };
    expect(validateEvaluationGradeTransfer(input).conflict).toBe('incompatible_scale');
    expect(validateEvaluationGradeTransfer({ ...input, destination: { ...destination }, destinationGradeCount: 1 }).conflict)
      .toBe('destination_not_empty');
  });

  it('rejects duplicate source rows and participation states that would overwrite an absence', () => {
    const base = {
      source, destination, destinationGradeCount: 0,
      sourceParticipationByStudent: new Map<number, string>(),
      destinationParticipationByStudent: new Map<number, string>(),
    };
    expect(validateEvaluationGradeTransfer({ ...base, sourceGrades: [{ studentId: 7 }, { studentId: 7 }] }).conflict)
      .toBe('duplicate_source_pair');
    expect(validateEvaluationGradeTransfer({
      ...base, sourceGrades: [{ studentId: 7 }], destinationParticipationByStudent: new Map([[7, 'absent']]),
    }).conflict).toBe('incompatible_destination_participation');
    expect(validateEvaluationGradeTransfer({
      ...base, sourceGrades: [{ studentId: 7 }], sourceParticipationByStudent: new Map([[7, 'absent']]),
    }).conflict).toBe('incompatible_source_participation');
  });

  it('treats empty legacy evaluations as unknown unless positive evidence exists', () => {
    expect(resolveLegacyGradeHistoryState({ currentGradeCount: 1, hasPositiveHistoricalEvidence: false })).toBe('ever');
    expect(resolveLegacyGradeHistoryState({ currentGradeCount: 0, hasPositiveHistoricalEvidence: true })).toBe('ever');
    expect(resolveLegacyGradeHistoryState({ currentGradeCount: 0, hasPositiveHistoricalEvidence: false })).toBe('unknown');
  });

  it('allows deletion only for known never-graded rows with no official or dependent references', () => {
    const safe = { state: 'never' as const, currentGradeCount: 0, hasOfficialBulletinReference: false, hasBlockingDependency: false };
    expect(canDeleteEvaluationWithGradeHistory(safe)).toBe(true);
    expect(canDeleteEvaluationWithGradeHistory({ ...safe, state: 'unknown' })).toBe(false);
    expect(canDeleteEvaluationWithGradeHistory({ ...safe, state: 'ever' })).toBe(false);
    expect(canDeleteEvaluationWithGradeHistory({ ...safe, hasOfficialBulletinReference: true })).toBe(false);
    expect(canDeleteEvaluationWithGradeHistory({ ...safe, hasBlockingDependency: true })).toBe(false);
  });

  it('allows only monotone transitions to ever', () => {
    expect(isGradeHistoryTransitionAllowed('never', 'ever')).toBe(true);
    expect(isGradeHistoryTransitionAllowed('unknown', 'ever')).toBe(true);
    expect(isGradeHistoryTransitionAllowed('ever', 'never')).toBe(false);
    expect(isGradeHistoryTransitionAllowed('unknown', 'never')).toBe(false);
  });
});
