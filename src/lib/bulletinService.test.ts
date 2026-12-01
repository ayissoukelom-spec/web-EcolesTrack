import { describe, expect, it } from 'vitest';
import {
  calculateStudentTermAverage,
  calculateClassAverage,
  calculateFinalSubjectAverage,
  calculateMonthlySubjectBreakdown,
  calculateWeightedSubjectAverage,
  findSubjectsMissingValidMonthlyEvaluation,
  findSubjectsMissingValidComposition,
  formatMissingCompositionMessage,
  normalizeEvaluationSchoolDate,
  resolveSubjectCoefficientFromMonthlyEvaluations,
  resolveSubjectCoefficientFromPublishedComposition,
  selectBulletinEvaluationsForMonth,
  selectBulletinEvaluationsForTerm,
  summarizeTypeAveragesBySubject,
} from './bulletinService';
import type { Evaluation, Grade, SchoolTerm, Student } from '../types';

const term: SchoolTerm = {
  id: 7,
  academicYearId: 1,
  name: 'Trimestre 1',
  orderIndex: 1,
  isActive: true,
};

const student: Student = {
  id: 1,
  schoolId: 1,
  classId: 10,
  className: '3ème A',
  firstName: 'Alice',
  lastName: 'Dupont',
  enrolledAt: '2026-06-01T08:00:00Z',
};

describe('bulletinService', () => {
  it.each([
    [14, 16, 15],
    [12, 10, 11],
    [14, null, 14],
    [null, 16, 16],
    [null, null, null],
  ])('calcule Moy. Général depuis Moy. Clas et Compo.', (classAverage, composition, expected) => {
    expect(calculateFinalSubjectAverage(classAverage, composition)).toBe(expected);
  });

  it('calcule la moyenne finale indépendamment pour chaque matière', () => {
    const lines = new Map([
      ['Math', calculateFinalSubjectAverage(14, 16)],
      ['Français', calculateFinalSubjectAverage(12, 10)],
    ]);

    expect(lines.get('Math')).toBe(15);
    expect(lines.get('Français')).toBe(11);
  });

  it('sélectionne uniquement les évaluations du trimestre comptabilisées dans le bulletin', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'DS 1', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
      { id: 2, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Bonus', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-11' },
      { id: 3, classId: 10, teacherId: 2, termId: 8, subject: 'Math', title: 'Autre trimestre', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-12' },
    ];

    expect(selectBulletinEvaluationsForTerm(7, evaluations).map((evaluation) => evaluation.id)).toEqual([1]);
  });

  it('filtre les évaluations mensuelles selon la sélection, la date et le périmètre sans lire countInBulletin', () => {
    const evaluations: Evaluation[] = [
      { id: 1, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Évaluation mensuelle', type: 'evaluation_mensuelle', coefficient: 2, maxScore: 20, countInBulletin: false, date: '2026-06-10' },
      { id: 2, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Mois précédent', type: 'devoir', coefficient: 1, maxScore: 20, date: '2026-05-31' },
      { id: 3, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Composition', type: 'composition', coefficient: 2, maxScore: 20, date: '2026-06-11' },
      { id: 4, schoolId: 2, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Autre établissement', type: 'devoir', coefficient: 1, maxScore: 20, date: '2026-06-12' },
      { id: 5, schoolId: 1, classId: 10, teacherId: null, termId: 8, subject: 'Math', title: 'Autre période', type: 'devoir', coefficient: 1, maxScore: 20, date: '2026-06-13' },
      { id: 6, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Non sélectionnée', type: 'devoir', coefficient: 1, maxScore: 20, date: '2026-06-14' },
    ];

    expect(selectBulletinEvaluationsForMonth(evaluations, {
      month: 6,
      year: 2026,
      schoolId: 1,
      classId: 10,
      termId: 7,
      selectedEvaluationIds: [1, 2, 3, 4, 5],
    }).map((evaluation) => evaluation.id)).toEqual([1]);
  });

  it('normalizes valid school dates without timezone conversion and rejects invalid date-times', () => {
    expect(normalizeEvaluationSchoolDate('2026-11-30')).toBe('2026-11-30');
    expect(normalizeEvaluationSchoolDate('2026-11-30T16:54')).toBe('2026-11-30');
    expect(normalizeEvaluationSchoolDate('2026-11-30T23:59')).toBe('2026-11-30');
    expect(normalizeEvaluationSchoolDate('2026-12-01T00:00')).toBe('2026-12-01');
    expect(normalizeEvaluationSchoolDate('2026-11-31T12:00')).toBeNull();
    expect(normalizeEvaluationSchoolDate('2026-11-30T24:00')).toBeNull();
    expect(normalizeEvaluationSchoolDate('2026-11-30T16:54:00Z')).toBeNull();
  });

  it('selects by the normalized school date at month boundaries', () => {
    const evaluations: Evaluation[] = [
      { id: 1, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Date seule', type: 'devoir', coefficient: 1, maxScore: 20, date: '2026-11-30' },
      { id: 2, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Heure locale', type: 'devoir', coefficient: 1, maxScore: 20, date: '2026-11-30T16:54' },
      { id: 3, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Dernière minute', type: 'devoir', coefficient: 1, maxScore: 20, date: '2026-11-30T23:59' },
      { id: 4, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Mois suivant', type: 'devoir', coefficient: 1, maxScore: 20, date: '2026-12-01T00:00' },
      { id: 5, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Date impossible', type: 'devoir', coefficient: 1, maxScore: 20, date: '2026-11-31T12:00' },
    ];

    expect(selectBulletinEvaluationsForMonth(evaluations, {
      month: 11,
      year: 2026,
      schoolId: 1,
      classId: 10,
      termId: 7,
      selectedEvaluationIds: [1, 2, 3, 4, 5],
    }).map((evaluation) => evaluation.id)).toEqual([1, 2, 3]);
  });

  it('calcule une moyenne simple', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'DS 1', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
      { id: 2, classId: 10, teacherId: 2, termId: 7, subject: 'Français', title: 'DS 2', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-11' },
    ];
    const grades: Grade[] = [
      { id: 1, evaluationId: 1, studentId: 1, score: '12' },
      { id: 2, evaluationId: 2, studentId: 1, score: '16' },
    ];

    const result = calculateStudentTermAverage({ term, student, evaluations, grades });

    expect(result.average).toBe(14);
    expect(result.totalCoefficient).toBe(2);
    expect(result.snapshots.filter((snapshot) => snapshot.countedInAverage)).toHaveLength(2);
  });

  it('retient les deux meilleures interrogations individuellement pour chaque élève', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: 7, subjectId: 4, subject: 'Math', title: 'A', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
      { id: 2, classId: 10, teacherId: 2, termId: 7, subjectId: 4, subject: 'Math', title: 'B', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-11' },
      { id: 3, classId: 10, teacherId: 2, termId: 7, subjectId: 4, subject: 'Math', title: 'C', type: 'interrogation', coefficient: 1, maxScore: 40, countInBulletin: true, date: '2026-06-12' },
      { id: 4, classId: 10, teacherId: 2, termId: 7, subjectId: 4, subject: 'Math', title: 'D', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-13' },
    ];
    const grades: Grade[] = [
      { id: 1, evaluationId: 1, studentId: 1, score: '16' },
      { id: 2, evaluationId: 2, studentId: 1, score: '8' },
      { id: 3, evaluationId: 3, studentId: 1, score: '20' },
      { id: 4, evaluationId: 4, studentId: 1, score: '18' },
      { id: 5, evaluationId: 1, studentId: 2, score: '9' },
      { id: 6, evaluationId: 2, studentId: 2, score: '17' },
      { id: 7, evaluationId: 3, studentId: 2, score: '24' },
      { id: 8, evaluationId: 4, studentId: 2, score: '15' },
      { id: 9, evaluationId: 1, studentId: 3, score: '7' },
      { id: 10, evaluationId: 2, studentId: 3, score: '10' },
      { id: 11, evaluationId: 3, studentId: 3, score: '36' },
      { id: 12, evaluationId: 4, studentId: 3, score: '16' },
    ];
    const rule = { 'subject:4': { mode: 'best_n' as const, count: 2 } };

    const results = [1, 2, 3].map((studentId) => calculateStudentTermAverage({
      term,
      student: { ...student, id: studentId },
      evaluations,
      grades,
      interrogationBySubject: rule,
    }));

    expect(results.map((result) => result.average)).toEqual([17, 16, 17]);
    expect(results.map((result) => result.snapshots
      .filter((snapshot) => snapshot.countedInAverage)
      .map((snapshot) => snapshot.evaluationId))).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
    ]);
  });

  it('garde les zéros valides et retient les notes disponibles si leur nombre est inférieur à N', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: 7, subjectId: 4, subject: 'Math', title: 'Zéro', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
      { id: 2, classId: 10, teacherId: 2, termId: 7, subjectId: 4, subject: 'Math', title: 'Absence', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-11' },
    ];
    const result = calculateStudentTermAverage({
      term,
      student,
      evaluations,
      grades: [{ id: 1, evaluationId: 1, studentId: 1, score: '0' }],
      interrogationBySubject: { 'subject:4': { mode: 'best_n', count: 2 } },
    });

    expect(result.average).toBe(0);
    expect(result.snapshots).toMatchObject([
      { evaluationId: 1, countedInAverage: true, normalizedScore: 0 },
      { evaluationId: 2, countedInAverage: false, excludedReason: 'missing-grade' },
    ]);
    expect(result.totalCoefficient).toBe(1);
    expect(result.snapshots.filter((snapshot) => snapshot.countedInAverage).length).toBe(1);
  });

  it('exclut les interrogations hors barème sans modifier leur trace originale', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: 7, subjectId: 4, subject: 'Math', title: 'Négative', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
      { id: 2, classId: 10, teacherId: 2, termId: 7, subjectId: 4, subject: 'Math', title: 'Au-dessus', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-11' },
      { id: 3, classId: 10, teacherId: 2, termId: 7, subjectId: 4, subject: 'Math', title: 'Maximum', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-12' },
      { id: 4, classId: 10, teacherId: 2, termId: 7, subjectId: 4, subject: 'Math', title: 'Zéro', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-13' },
      { id: 5, classId: 10, teacherId: 2, termId: 7, subjectId: 4, subject: 'Math', title: 'Devoir', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-14' },
    ];
    const grades: Grade[] = [
      { id: 1, evaluationId: 1, studentId: 1, score: '-1' },
      { id: 2, evaluationId: 2, studentId: 1, score: '21' },
      { id: 3, evaluationId: 3, studentId: 1, score: '20' },
      { id: 4, evaluationId: 4, studentId: 1, score: '0' },
      { id: 5, evaluationId: 5, studentId: 1, score: '21' },
    ];
    const result = calculateStudentTermAverage({
      term,
      student,
      evaluations,
      grades,
      interrogationBySubject: { 'subject:4': { mode: 'best_n', count: 2 } },
      validateInterrogationScoreBounds: true,
    });

    expect(result.snapshots).toMatchObject([
      { evaluationId: 1, rawScore: -1, originalScore: '-1', countedInAverage: false, excludedReason: 'score-out-of-range' },
      { evaluationId: 2, rawScore: 21, originalScore: '21', countedInAverage: false, excludedReason: 'score-out-of-range' },
      { evaluationId: 3, rawScore: 20, countedInAverage: true },
      { evaluationId: 4, rawScore: 0, countedInAverage: true },
      { evaluationId: 5, rawScore: 21, countedInAverage: true },
    ]);
  });

  it('applique plusieurs coefficients', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'DS 1', coefficient: 2, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
      { id: 2, classId: 10, teacherId: 2, termId: 7, subject: 'Français', title: 'DS 2', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-11' },
    ];
    const grades: Grade[] = [
      { id: 1, evaluationId: 1, studentId: 1, score: '10' },
      { id: 2, evaluationId: 2, studentId: 1, score: '16' },
    ];

    const result = calculateStudentTermAverage({ term, student, evaluations, grades });

    expect(result.average).toBeCloseTo(12, 5);
    expect(result.totalCoefficient).toBe(3);
    expect(result.totalWeightedScore).toBeCloseTo(36, 5);
  });

  it('pondère les devoirs groupés notés et exclut ceux qui n’ont pas encore de note', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Devoir groupé 1', type: 'devoir', coefficient: 2, maxScore: 20, countInBulletin: true, date: '2026-11-12' },
      { id: 2, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Devoir groupé 2', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-11-13' },
      { id: 3, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Devoir groupé sans note', type: 'devoir', coefficient: 5, maxScore: 20, countInBulletin: true, date: '2026-11-14' },
    ];
    const grades: Grade[] = [
      { id: 1, evaluationId: 1, studentId: 1, score: '10' },
      { id: 2, evaluationId: 2, studentId: 1, score: '20' },
    ];

    const result = calculateStudentTermAverage({ term, student, evaluations, grades });

    expect(result.average).toBeCloseTo(40 / 3, 5);
    expect(result.totalCoefficient).toBe(3);
    expect(result.totalWeightedScore).toBe(40);
    expect(result.snapshots[2]).toMatchObject({
      coefficient: 5,
      countedInAverage: false,
      excludedReason: 'missing-grade',
    });
  });

  it('normalise des barèmes différents', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'DS 1', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
      { id: 2, classId: 10, teacherId: 2, termId: 7, subject: 'Français', title: 'DS 2', coefficient: 1, maxScore: 10, countInBulletin: true, date: '2026-06-11' },
    ];
    const grades: Grade[] = [
      { id: 1, evaluationId: 1, studentId: 1, score: '10' },
      { id: 2, evaluationId: 2, studentId: 1, score: '5' },
    ];

    const result = calculateStudentTermAverage({ term, student, evaluations, grades });

    expect(result.average).toBe(10);
    expect(result.snapshots[0].normalizedScore).toBe(10);
    expect(result.snapshots[1].normalizedScore).toBe(10);
  });

  it('ignore une évaluation exclue du bulletin', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'DS 1', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
      { id: 2, classId: 10, teacherId: 2, termId: 7, subject: 'Français', title: 'DS 2', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-11' },
    ];
    const grades: Grade[] = [
      { id: 1, evaluationId: 1, studentId: 1, score: '12' },
      { id: 2, evaluationId: 2, studentId: 1, score: '18' },
    ];

    const result = calculateStudentTermAverage({ term, student, evaluations, grades });

    expect(result.average).toBe(12);
    expect(result.selectedEvaluations.map((evaluation) => evaluation.id)).toEqual([1]);
  });

  it('retourne une moyenne nulle quand l élève n a pas de note', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'DS 1', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
    ];

    const result = calculateStudentTermAverage({ term, student, evaluations, grades: [] });

    expect(result.average).toBeNull();
    expect(result.snapshots[0].countedInAverage).toBe(false);
    expect(result.snapshots[0].excludedReason).toBe('missing-grade');
  });

  it('valide un cas réaliste complet avec coefficients, barèmes différents, exclusion et note absente', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Interro 1', coefficient: 2, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
      { id: 2, classId: 10, teacherId: 2, termId: 7, subject: 'Français', title: 'Dictée', coefficient: 3, maxScore: 10, countInBulletin: true, date: '2026-06-11' },
      { id: 3, classId: 10, teacherId: 2, termId: 7, subject: 'SVT', title: 'TP', coefficient: 1, maxScore: 40, countInBulletin: true, date: '2026-06-12' },
      { id: 4, classId: 10, teacherId: 2, termId: 7, subject: 'Histoire', title: 'Exposé', coefficient: 2, maxScore: 20, countInBulletin: false, date: '2026-06-13' },
      { id: 5, classId: 10, teacherId: 2, termId: 7, subject: 'Anglais', title: 'Oral', coefficient: 4, maxScore: 20, countInBulletin: true, date: '2026-06-14' },
    ];

    const grades: Grade[] = [
      { id: 1, evaluationId: 1, studentId: 1, score: '14' },
      { id: 2, evaluationId: 2, studentId: 1, score: '8' },
      { id: 3, evaluationId: 3, studentId: 1, score: '30' },
      { id: 4, evaluationId: 4, studentId: 1, score: '20' },
      // Pas de note pour l'évaluation 5 (absente)
    ];

    const result = calculateStudentTermAverage({ term, student, evaluations, grades });

    expect(result.selectedEvaluations.map((evaluation) => evaluation.id)).toEqual([1, 2, 3, 5]);
    expect(result.totalWeightedScore).toBeCloseTo(91, 5);
    expect(result.totalCoefficient).toBe(6);
    expect(result.average).toBeCloseTo(15.1666666667, 5);

    const missingSnapshot = result.snapshots.find((snapshot) => snapshot.evaluationId === 5);
    expect(missingSnapshot?.countedInAverage).toBe(false);
    expect(missingSnapshot?.excludedReason).toBe('missing-grade');
  });

  it('inclut les évaluations sans termId lorsqu elles sont pré-filtrées pour le trimestre', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: null, subject: 'Math', title: 'DS 1', coefficient: 2, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
      { id: 2, classId: 10, teacherId: 2, termId: null, subject: 'Français', title: 'DS 2', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-11' },
    ];
    const grades: Grade[] = [
      { id: 1, evaluationId: 1, studentId: 1, score: '10' },
      { id: 2, evaluationId: 2, studentId: 1, score: '16' },
    ];

    const result = calculateStudentTermAverage({ term, student, evaluations, grades });

    expect(result.average).toBeCloseTo(12, 5);
    expect(result.totalCoefficient).toBe(3);
    expect(result.selectedEvaluations.map((evaluation) => evaluation.id)).toEqual([1, 2]);
  });

  it('préserve le type des évaluations pour le regroupement Inter./Dev./Compo.', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Interro 1', type: 'interrogation', coefficient: 2, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
      { id: 2, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Devoir 1', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-11' },
      { id: 3, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Compo 1', type: 'composition', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-12' },
    ];
    const grades: Grade[] = [
      { id: 1, evaluationId: 1, studentId: 1, score: '10' },
      { id: 2, evaluationId: 2, studentId: 1, score: '12' },
      { id: 3, evaluationId: 3, studentId: 1, score: '16' },
    ];

    const result = calculateStudentTermAverage({ term, student, evaluations, grades });
    expect(result.snapshots.map((snapshot) => snapshot.type)).toEqual(['interrogation', 'devoir', 'composition']);
    expect(summarizeTypeAveragesBySubject(result.snapshots)).toEqual({
      interrogation: 10,
      devoir: 12,
      composition: 16,
    });
  });

  it('calcule une évaluation mensuelle comme un Devoir, y compris quand elle est seule', () => {
    const monthlyEvaluation: Evaluation = {
      id: 10, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Évaluation mensuelle',
      type: 'evaluation_mensuelle', coefficient: 2, maxScore: 40, countInBulletin: true, date: '2026-06-10',
    };
    const equivalentHomework: Evaluation = { ...monthlyEvaluation, id: 11, type: 'devoir' };
    const monthlyResult = calculateStudentTermAverage({
      term,
      student,
      evaluations: [monthlyEvaluation],
      grades: [{ id: 10, evaluationId: 10, studentId: 1, score: '30' }],
    });
    const homeworkResult = calculateStudentTermAverage({
      term,
      student,
      evaluations: [equivalentHomework],
      grades: [{ id: 11, evaluationId: 11, studentId: 1, score: '30' }],
    });

    expect(monthlyResult.average).toBe(15);
    expect(monthlyResult.totalCoefficient).toBe(2);
    expect(monthlyResult.snapshots[0]?.type).toBe('evaluation_mensuelle');
    expect(summarizeTypeAveragesBySubject(monthlyResult.snapshots)).toEqual({
      interrogation: null,
      devoir: 15,
      composition: null,
    });
    expect(monthlyResult.average).toBe(homeworkResult.average);
    expect(monthlyResult.totalCoefficient).toBe(homeworkResult.totalCoefficient);
    expect(summarizeTypeAveragesBySubject(monthlyResult.snapshots)).toEqual(summarizeTypeAveragesBySubject(homeworkResult.snapshots));
  });

  it('calcule le bulletin mensuel sans countInBulletin et applique les pondérations validées', () => {
    const evaluations: Evaluation[] = [
      { id: 1, schoolId: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Évaluation mensuelle', type: 'evaluation_mensuelle', coefficient: 2, maxScore: 40, countInBulletin: false, date: '2026-06-10' },
      { id: 2, schoolId: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Interrogation', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-11' },
      { id: 3, schoolId: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Devoir', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-12' },
      { id: 4, schoolId: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Composition', type: 'composition', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-13' },
    ];
    const selection = {
      month: 6,
      year: 2026,
      schoolId: 1,
      classId: 10,
      termId: 7,
      selectedEvaluationIds: [1, 2, 3, 4],
    };
    const result = calculateStudentTermAverage({
      mode: 'monthly',
      term,
      student,
      evaluations,
      grades: [
        { id: 1, evaluationId: 1, studentId: 1, score: '30' },
        { id: 2, evaluationId: 2, studentId: 1, score: '10' },
        { id: 3, evaluationId: 3, studentId: 1, score: '14' },
        { id: 4, evaluationId: 4, studentId: 1, score: '20' },
      ],
      selection,
    });

    expect(result.selectedEvaluations.map((evaluation) => evaluation.id)).toEqual([1, 2, 3]);
    expect(result.snapshots[0]?.normalizedScore).toBe(15);
    expect(calculateMonthlySubjectBreakdown(result.snapshots).Math).toEqual({
      interrogation: 10,
      devoir: 14,
      evaluationMensuelle: 15,
      average: 13.5,
      classAverage: 12,
    });
    expect(resolveSubjectCoefficientFromMonthlyEvaluations(
      selectBulletinEvaluationsForMonth(evaluations, selection),
      'Math',
      10,
      7,
      1,
    )).toBe(2);
  });

  it('utilise les devoirs et interrogations disponibles si la note mensuelle individuelle manque', () => {
    const evaluations: Evaluation[] = [
      { id: 1, schoolId: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Évaluation mensuelle', type: 'evaluation_mensuelle', coefficient: 2, maxScore: 20, date: '2026-06-10' },
      { id: 2, schoolId: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Interrogation', type: 'interrogation', coefficient: 1, maxScore: 20, date: '2026-06-11' },
      { id: 3, schoolId: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Devoir', type: 'devoir', coefficient: 1, maxScore: 20, date: '2026-06-12' },
    ];
    const result = calculateStudentTermAverage({
      mode: 'monthly',
      term,
      student,
      evaluations,
      grades: [
        { id: 2, evaluationId: 2, studentId: 1, score: '10' },
        { id: 3, evaluationId: 3, studentId: 1, score: '14' },
      ],
      selection: {
        month: 6,
        year: 2026,
        schoolId: 1,
        classId: 10,
        termId: 7,
        selectedEvaluationIds: [1, 2, 3],
      },
    });

    expect(result.snapshots[0]).toMatchObject({ countedInAverage: false, excludedReason: 'missing-grade' });
    expect(calculateMonthlySubjectBreakdown(result.snapshots).Math).toEqual({
      interrogation: 10,
      devoir: 14,
      evaluationMensuelle: null,
      average: 12,
      classAverage: 12,
    });
  });

  it('calcule la moyenne d interrogations et de devoirs uniquement à partir des évaluations retenues pour le bulletin', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Interro 1', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
      { id: 2, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Interro 2', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-11' },
      { id: 3, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Interro 3', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-12' },
      { id: 4, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Devoir 1', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-13' },
      { id: 5, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Devoir 2', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-14' },
      { id: 6, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Devoir 3', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-15' },
      { id: 7, classId: 10, teacherId: 2, termId: 7, subject: 'Math', title: 'Compo 1', type: 'composition', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-16' },
    ];
    const grades: Grade[] = [
      { id: 1, evaluationId: 1, studentId: 1, score: '12' },
      { id: 2, evaluationId: 2, studentId: 1, score: '15' },
      { id: 3, evaluationId: 3, studentId: 1, score: '16' },
      { id: 4, evaluationId: 4, studentId: 1, score: '10' },
      { id: 5, evaluationId: 5, studentId: 1, score: '14' },
      { id: 6, evaluationId: 6, studentId: 1, score: '18' },
      { id: 7, evaluationId: 7, studentId: 1, score: '15' },
    ];

    const result = calculateStudentTermAverage({ term, student, evaluations, grades });
    const summary = summarizeTypeAveragesBySubject(result.snapshots);

    expect(summary.interrogation).toBeCloseTo(13.5, 5);
    expect(summary.devoir).toBeCloseTo(12, 5);
    expect(summary.composition).toBe(15);
    expect(result.selectedEvaluations.map((evaluation) => evaluation.id)).toEqual([1, 2, 4, 5, 7]);
  });

  it('calcule la moyenne d une matière selon la règle canonique bulletin et ignore les notes exclues', () => {
    const evaluations: Evaluation[] = [
      { id: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Philosophie', title: 'Interro 1', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
      { id: 2, classId: 10, teacherId: 2, termId: 7, subject: 'Philosophie', title: 'Interro 2', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-11' },
      { id: 3, classId: 10, teacherId: 2, termId: 7, subject: 'Philosophie', title: 'Devoir 1', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-12' },
      { id: 4, classId: 10, teacherId: 2, termId: 7, subject: 'Philosophie', title: 'Compo 1', type: 'composition', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-13' },
    ];
    const grades: Grade[] = [
      { id: 1, evaluationId: 1, studentId: 1, score: '9' },
      { id: 2, evaluationId: 2, studentId: 1, score: '15' },
      { id: 3, evaluationId: 3, studentId: 1, score: '13' },
      { id: 4, evaluationId: 4, studentId: 1, score: '11' },
    ];

    const result = calculateStudentTermAverage({ term, student, evaluations, grades });
    const summary = summarizeTypeAveragesBySubject(result.snapshots);

    expect(summary.interrogation).toBe(9);
    expect(summary.devoir).toBe(13);
    expect(calculateFinalSubjectAverage(
      summary.interrogation != null && summary.devoir != null ? (summary.interrogation + summary.devoir) / 2 : summary.interrogation ?? summary.devoir,
      summary.composition,
    )).toBe(11);
  });

  it('applique la formule canonique pour des moyennes interro, devoir et composition distinctes', () => {
    const interro = 11.07;
    const devoir = 11.21;
    const composition = 11.86;
    const expectedClassAverage = calculateClassAverage(interro, devoir);
    const expectedAverage = calculateFinalSubjectAverage(expectedClassAverage, composition);

    expect(expectedClassAverage).toBe(11.14);
    expect(expectedAverage).toBe(11.5);
  });

  it('utilise exclusivement le coefficient de la composition publiée comme coefficient matière', () => {
    const evaluations = [
      { subject: 'Math', classId: 10, termId: 7, type: 'interrogation', coefficient: 3, countInBulletin: true },
      { subject: 'Math', classId: 10, termId: 7, type: 'interrogation', coefficient: 2, countInBulletin: true },
      { subject: 'Math', classId: 10, termId: 7, type: 'devoir', coefficient: 4, countInBulletin: true },
      { subject: 'Math', classId: 10, termId: 7, type: 'devoir', coefficient: 2, countInBulletin: true },
      { subject: 'Math', classId: 10, termId: 7, type: 'composition', coefficient: 3, countInBulletin: true },
    ];

    expect(resolveSubjectCoefficientFromPublishedComposition(evaluations, 'Math', 10, 7)).toBe(3);
    expect(resolveSubjectCoefficientFromPublishedComposition(
      evaluations.map((evaluation) => ({ ...evaluation, countInBulletin: evaluation.type !== 'composition' })),
      'Math',
      10,
      7,
    )).toBeNull();
    expect(resolveSubjectCoefficientFromPublishedComposition(
      [
        { subject: 'Math', classId: 10, termId: 7, type: 'composition', coefficient: 3, countInBulletin: true },
        { subject: 'Math', classId: 11, termId: 7, type: 'composition', coefficient: 3, countInBulletin: true },
      ],
      'Math',
      10,
      7,
    )).toBe(3);
    expect(resolveSubjectCoefficientFromPublishedComposition(
      [
        { subject: 'Math', classId: 10, termId: 7, type: 'composition', coefficient: 3, countInBulletin: true },
        { subject: 'Math', classId: 10, termId: 8, type: 'composition', coefficient: 4, countInBulletin: true },
      ],
      'Math',
      10,
      7,
    )).toBe(3);
  });

  it('refuse un coefficient matière ambigu et pondère la moyenne générale par matière', () => {
    expect(resolveSubjectCoefficientFromPublishedComposition([
      { subject: 'Math', type: 'composition', coefficient: 3, countInBulletin: true },
      { subject: 'Math', type: 'composition', coefficient: 4, countInBulletin: true },
    ], 'Math')).toBeNull();

    const result = calculateWeightedSubjectAverage([
      { average: 13.375, coefficient: 3 },
      { average: 12, coefficient: 2 },
    ]);

    expect(result.totalPoints).toBe(64.125);
    expect(result.totalCoefficients).toBe(5);
    expect(result.average).toBe(12.825);
  });

  it('autorise une matière sélectionnée avec composition publiée même si des devoirs sont exclus', () => {
    const evaluations = [
      { id: 1, classId: 10, termId: 7, subject: 'Mathématiques', title: 'Devoir', type: 'devoir', coefficient: 2, maxScore: 20, countInBulletin: false },
      { id: 2, classId: 10, termId: 7, subject: 'Mathématiques', title: 'Composition', type: 'composition', coefficient: 3, maxScore: 20, countInBulletin: true },
    ];

    expect(findSubjectsMissingValidComposition(evaluations, 10, 7)).toEqual([]);
  });

  it('signale une matière sélectionnée sans composition publiée', () => {
    const evaluations = [
      { id: 1, classId: 10, termId: 7, subject: 'Dessin', title: 'Devoir', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: true },
    ];

    expect(findSubjectsMissingValidComposition(evaluations, 10, 7)).toEqual(['Dessin']);
    expect(formatMissingCompositionMessage(['Dessin'])).toBe(
      'Impossible de générer le bulletin. Les matières suivantes n’ont pas de composition valide : Dessin. Veuillez créer et valider une composition pour ces matières avant de générer le bulletin.',
    );
  });

  it('inclut plusieurs matières sans composition publiée dans le message', () => {
    const evaluations = [
      { id: 1, classId: 10, termId: 7, subject: 'Mathématiques', title: 'Devoir', type: 'devoir', coefficient: 2, maxScore: 20, countInBulletin: true },
      { id: 2, classId: 10, termId: 7, subject: 'Dessin', title: 'Interrogation', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true },
    ];

    const missing = findSubjectsMissingValidComposition(evaluations, 10, 7);
    expect(missing).toEqual(['Mathématiques', 'Dessin']);
    expect(formatMissingCompositionMessage(missing)).toContain('Mathématiques, Dessin');
  });

  it('ignore une matière sans composition quand ses évaluations sont toutes exclues', () => {
    const evaluations = [
      { id: 1, classId: 10, termId: 7, subject: 'Dessin', title: 'Devoir', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: false },
    ];

    expect(findSubjectsMissingValidComposition(evaluations, 10, 7)).toEqual([]);
  });

  it('exige une évaluation mensuelle cohérente par matière retenue sans dépendre de countInBulletin', () => {
    const evaluations: Evaluation[] = [
      { id: 1, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Évaluation mensuelle', type: 'evaluation_mensuelle', coefficient: 2, maxScore: 20, countInBulletin: false, date: '2026-06-10' },
      { id: 2, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Devoir', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-11' },
      { id: 3, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Français', title: 'Interrogation', type: 'interrogation', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-12' },
      { id: 4, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Français', title: 'Composition', type: 'composition', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-13' },
    ];
    const selection = {
      month: 6,
      year: 2026,
      schoolId: 1,
      classId: 10,
      termId: 7,
      selectedEvaluationIds: [1, 2, 3, 4],
    };

    expect(findSubjectsMissingValidMonthlyEvaluation(evaluations, selection)).toEqual(['Français']);
    expect(resolveSubjectCoefficientFromMonthlyEvaluations(
      selectBulletinEvaluationsForMonth(evaluations, selection),
      'Math',
      10,
      7,
      1,
    )).toBe(2);
  });

  it('refuse les coefficients divergents des évaluations mensuelles sélectionnées', () => {
    const evaluations: Evaluation[] = [
      { id: 1, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Mensuelle 1', type: 'evaluation_mensuelle', coefficient: 2, maxScore: 20, date: '2026-06-10' },
      { id: 2, schoolId: 1, classId: 10, teacherId: null, termId: 7, subject: 'Math', title: 'Mensuelle 2', type: 'evaluation_mensuelle', coefficient: 3, maxScore: 20, date: '2026-06-11' },
    ];
    const selection = {
      month: 6,
      year: 2026,
      schoolId: 1,
      classId: 10,
      termId: 7,
      selectedEvaluationIds: [1, 2],
    };

    expect(findSubjectsMissingValidMonthlyEvaluation(evaluations, selection)).toEqual(['Math']);
    expect(resolveSubjectCoefficientFromMonthlyEvaluations(
      selectBulletinEvaluationsForMonth(evaluations, selection),
      'Math',
      10,
      7,
      1,
    )).toBeNull();
  });

  it('utilise la somme des coefficients matière pour la moyenne générale du bulletin', () => {
    const result = calculateWeightedSubjectAverage([
      { average: 13.375, coefficient: 3 },
      { average: 12, coefficient: 2 },
      { average: 11.5, coefficient: 2 },
      { average: 10.25, coefficient: 2 },
    ]);

    expect(result.totalCoefficients).toBe(9);
    expect(result.totalPoints).toBeCloseTo(107.625, 5);
    expect(result.average).toBeCloseTo(11.9583333333, 5);
    expect((13.375 * 3)).toBeCloseTo(40.125, 5);
  });
});