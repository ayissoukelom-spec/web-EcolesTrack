// Test-time stub for bulletin service to avoid loading heavy/optional runtime
// dependencies when running unit/E2E tests. This file is intentionally minimal
// and should not change application semantics in production.
export async function generateBulletinSnapshot(..._args: any[]) {
  return null;
}

export async function createBulletinPdf(..._args: any[]) {
  return null;
}
export interface BulletinTermLike {
  id: number;
}

export interface BulletinStudentLike {
  id: number;
  schoolId?: number | null;
  classId: number;
  firstName?: string;
  lastName?: string;
}

export type BulletinEvaluationType = 'interrogation' | 'devoir' | 'evaluation_mensuelle' | 'composition';
export type BulletinCalculationType = Exclude<BulletinEvaluationType, 'evaluation_mensuelle'>;

export interface BulletinEvaluationLike {
  id: number;
  classId: number;
  schoolId?: number | null;
  teacherId?: number | null;
  termId?: number | null;
  subjectId?: number | null;
  subject: string;
  title: string;
  type?: string | null;
  date?: string | null;
  coefficient: number;
  maxScore: number;
  countInBulletin?: boolean;
}

export interface BulletinGradeLike {
  id: number;
  evaluationId: number;
  studentId: number;
  score: string;
}

export interface BulletinEvaluationSnapshot {
  evaluationId: number;
  title: string;
  subject: string;
  type?: BulletinEvaluationType | null;
  coefficient: number;
  maxScore: number;
  rawScore: number | null;
  normalizedScore: number | null;
  weightedScore: number | null;
  countedInAverage: boolean;
  excludedReason?: 'excluded-from-bulletin' | 'missing-grade' | 'invalid-score' | 'invalid-max-score';
}

export interface BulletinTypeAverageSummary {
  interrogation: number | null;
  devoir: number | null;
  composition: number | null;
}

export interface BulletinMonthlyTypeAverageSummary {
  interrogation: number | null;
  devoir: number | null;
  evaluationMensuelle: number | null;
}

export interface BulletinMonthSelection {
  month: number;
  year: number;
  schoolId: number;
  classId: number;
  termId: number;
  selectedEvaluationIds: readonly number[];
}

interface BulletinAverageInputBase {
  term: BulletinTermLike;
  student: BulletinStudentLike;
  evaluations: BulletinEvaluationLike[];
  grades: BulletinGradeLike[];
}

export interface BulletinAverageInput extends BulletinAverageInputBase {
  mode?: 'classic';
}

export interface BulletinMonthlyAverageInput extends BulletinAverageInputBase {
  mode: 'monthly';
  selection: BulletinMonthSelection;
}

export const normalizeEvaluationType = (value?: string | null): BulletinEvaluationType | null => {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === 'interrogation') return 'interrogation';
  if (normalized === 'devoir') return 'devoir';
  if (normalized === 'evaluation_mensuelle') return 'evaluation_mensuelle';
  if (normalized === 'composition') return 'composition';
  return null;
};

export const getBulletinCalculationType = (value?: string | null): BulletinCalculationType | null => {
  const type = normalizeEvaluationType(value);
  return type === 'evaluation_mensuelle' ? 'devoir' : type;
};

export const calculateTypeWeightedAverage = (entries: Array<{ coefficient: number; normalizedScore: number | null }>): number | null => {
  let totalWeightedScore = 0;
  let totalCoefficient = 0;

  for (const entry of entries) {
    const coefficient = Number(entry.coefficient ?? 0);
    const normalizedScore = entry.normalizedScore;
    if (!Number.isFinite(coefficient) || coefficient <= 0 || normalizedScore == null) continue;
    totalWeightedScore += normalizedScore * coefficient;
    totalCoefficient += coefficient;
  }

  return totalCoefficient > 0 ? totalWeightedScore / totalCoefficient : null;
};

export const calculateClassAverage = (
  interrogation: number | null | undefined,
  devoir: number | null | undefined,
): number | null => {
  if (interrogation != null && devoir != null) return (interrogation + devoir) / 2;
  return interrogation ?? devoir ?? null;
};

export const resolveSubjectCoefficientFromPublishedComposition = (
  evaluations: Array<{
    subject: string;
    classId?: number | null;
    termId?: number | null;
    type?: string | null;
    coefficient: number;
    countInBulletin?: boolean;
  }>,
  subjectName: string,
  classId?: number | null,
  termId?: number | null,
): number | null => {
  const coefficients = Array.from(new Set(
    evaluations
      .filter((evaluation) => (
        evaluation.subject === subjectName
        && normalizeEvaluationType(evaluation.type) === 'composition'
        && evaluation.countInBulletin === true
        && (classId == null || evaluation.classId == null || evaluation.classId === classId)
        && (termId == null || evaluation.termId == null || evaluation.termId === termId)
      ))
      .map((evaluation) => Number(evaluation.coefficient))
      .filter((coefficient) => Number.isFinite(coefficient) && coefficient >= 0),
  ));

  if (coefficients.length === 0) return null;
  if (coefficients.length === 1) return coefficients[0];

  const [first, ...rest] = coefficients;
  return rest.every((value) => value === first) ? first : null;
};

export const resolveSubjectCoefficientFromMonthlyEvaluations = (
  evaluations: BulletinEvaluationLike[],
  subjectName: string,
  classId: number,
  termId: number,
  schoolId?: number | null,
): number | null => {
  const coefficients = Array.from(new Set(
    evaluations
      .filter((evaluation) => (
        evaluation.subject === subjectName
        && evaluation.classId === classId
        && evaluation.termId === termId
        && (schoolId == null || evaluation.schoolId === schoolId)
        && normalizeEvaluationType(evaluation.type) === 'evaluation_mensuelle'
      ))
      .map((evaluation) => Number(evaluation.coefficient))
      .filter((coefficient) => Number.isFinite(coefficient) && coefficient >= 0),
  ));

  if (coefficients.length === 0) return null;
  if (coefficients.length === 1) return coefficients[0];

  const [first, ...rest] = coefficients;
  return rest.every((value) => value === first) ? first : null;
};

const isEvaluationSelectedForBulletinTerm = (
  evaluation: BulletinEvaluationLike,
  classId: number,
  termId: number,
): boolean => (
  evaluation.classId === classId
  && evaluation.countInBulletin !== false
  && (evaluation.termId === termId || evaluation.termId == null)
);

export const findSubjectsMissingValidComposition = (
  evaluations: BulletinEvaluationLike[],
  classId: number,
  termId: number,
): string[] => {
  const selectedSubjects = Array.from(new Set(evaluations
    .filter((evaluation) => isEvaluationSelectedForBulletinTerm(evaluation, classId, termId))
    .map((evaluation) => String(evaluation.subject ?? '').trim())
    .filter(Boolean)));

  return selectedSubjects.filter((subjectName) => (
    resolveSubjectCoefficientFromPublishedComposition(evaluations, subjectName, classId, termId) == null
  ));
};

export const normalizeEvaluationSchoolDate = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;

  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12) return null;

  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const monthDayLimit = daysInMonth[month - 1];
  if (monthDayLimit == null || day < 1 || day > monthDayLimit) return null;

  if (match[4] != null && (Number(match[4]) > 23 || Number(match[5]) > 59)) {
    return null;
  }

  return `${match[1]}-${match[2]}-${match[3]}`;
};

export const selectBulletinEvaluationsForMonth = (
  evaluations: BulletinEvaluationLike[],
  selection: BulletinMonthSelection,
): BulletinEvaluationLike[] => {
  const { month, year, schoolId, classId, termId, selectedEvaluationIds } = selection;
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(year) || year < 1) {
    throw new RangeError('Le mois et l’année du bulletin mensuel doivent être valides.');
  }

  const selectedIds = new Set(selectedEvaluationIds);
  return evaluations.filter((evaluation) => {
    if (
      !selectedIds.has(evaluation.id)
      || evaluation.classId !== classId
      || evaluation.schoolId !== schoolId
      || evaluation.termId !== termId
      || !['evaluation_mensuelle', 'devoir', 'interrogation'].includes(normalizeEvaluationType(evaluation.type) ?? '')
    ) {
      return false;
    }

    const schoolDate = normalizeEvaluationSchoolDate(evaluation.date);
    if (!schoolDate) return false;
    return schoolDate.slice(0, 4) === String(year).padStart(4, '0')
      && Number(schoolDate.slice(5, 7)) === month;
  });
};

export const findSubjectsMissingValidMonthlyEvaluation = (
  evaluations: BulletinEvaluationLike[],
  selection: BulletinMonthSelection,
): string[] => {
  const selectedEvaluations = selectBulletinEvaluationsForMonth(evaluations, selection);
  const selectedSubjects = Array.from(new Set(selectedEvaluations
    .map((evaluation) => String(evaluation.subject ?? '').trim())
    .filter(Boolean)));

  return selectedSubjects.filter((subjectName) => (
    resolveSubjectCoefficientFromMonthlyEvaluations(
      selectedEvaluations,
      subjectName,
      selection.classId,
      selection.termId,
      selection.schoolId,
    ) == null
  ));
};

export const formatMissingCompositionMessage = (subjectNames: string[]): string => (
  `Impossible de générer le bulletin. Les matières suivantes n’ont pas de composition valide : ${subjectNames.join(', ')}. Veuillez créer et valider une composition pour ces matières avant de générer le bulletin.`
);

export const calculateWeightedSubjectAverage = (
  lines: Array<{ average: number | null; coefficient: number | null }>,
): { average: number | null; totalPoints: number; totalCoefficients: number } => {
  let totalPoints = 0;
  let totalCoefficients = 0;

  for (const line of lines) {
    if (line.average == null || line.coefficient == null || !Number.isFinite(line.coefficient) || line.coefficient <= 0) continue;
    totalPoints += line.average * line.coefficient;
    totalCoefficients += line.coefficient;
  }

  return {
    average: totalCoefficients > 0 ? totalPoints / totalCoefficients : null,
    totalPoints,
    totalCoefficients,
  };
};

export const calculateSubjectBreakdown = (
  snapshots: BulletinEvaluationSnapshot[],
  classAveragesBySubject: Record<string, number | null> = {},
): Record<string, { interrogation: number | null; devoir: number | null; composition: number | null; average: number | null; classAverage: number | null }> => {
  const bySubject = new Map<string, BulletinEvaluationSnapshot[]>();

  for (const snapshot of snapshots) {
    if (!snapshot.countedInAverage || snapshot.normalizedScore == null) continue;
    const list = bySubject.get(snapshot.subject) ?? [];
    list.push(snapshot);
    bySubject.set(snapshot.subject, list);
  }

  const result: Record<string, { interrogation: number | null; devoir: number | null; composition: number | null; average: number | null; classAverage: number | null }> = {};

  for (const [subjectName, subjectSnapshots] of bySubject.entries()) {
    const typeSummary = summarizeTypeAveragesBySubject(subjectSnapshots);
    const classAverage = classAveragesBySubject[subjectName] ?? calculateClassAverage(typeSummary.interrogation, typeSummary.devoir);

    result[subjectName] = {
      interrogation: typeSummary.interrogation,
      devoir: typeSummary.devoir,
      composition: typeSummary.composition,
      average: calculateFinalSubjectAverage(classAverage, typeSummary.composition),
      classAverage,
    };
  }

  return result;
};

export const summarizeTypeAveragesBySubject = (subjectSnapshots: BulletinEvaluationSnapshot[]): BulletinTypeAverageSummary => {
  const grouped: Record<BulletinCalculationType, Array<{ coefficient: number; normalizedScore: number | null }>> = {
    interrogation: [],
    devoir: [],
    composition: [],
  };

  for (const snapshot of subjectSnapshots) {
    const type = getBulletinCalculationType(snapshot.type ?? (snapshot as any).evaluationType ?? null);
    if (!type) continue;
    grouped[type].push({
      coefficient: Number(snapshot.coefficient ?? 0),
      normalizedScore: snapshot.normalizedScore,
    });
  }

  return {
    interrogation: calculateTypeWeightedAverage(grouped.interrogation),
    devoir: calculateTypeWeightedAverage(grouped.devoir),
    composition: calculateTypeWeightedAverage(grouped.composition),
  };
};

export const summarizeMonthlyTypeAveragesBySubject = (
  subjectSnapshots: BulletinEvaluationSnapshot[],
): BulletinMonthlyTypeAverageSummary => {
  const grouped: Record<'interrogation' | 'devoir' | 'evaluation_mensuelle', Array<{ coefficient: number; normalizedScore: number | null }>> = {
    interrogation: [],
    devoir: [],
    evaluation_mensuelle: [],
  };

  for (const snapshot of subjectSnapshots) {
    const type = normalizeEvaluationType(snapshot.type ?? (snapshot as any).evaluationType ?? null);
    if (!type || type === 'composition') continue;
    grouped[type].push({
      coefficient: Number(snapshot.coefficient ?? 0),
      normalizedScore: snapshot.normalizedScore,
    });
  }

  return {
    interrogation: calculateTypeWeightedAverage(grouped.interrogation),
    devoir: calculateTypeWeightedAverage(grouped.devoir),
    evaluationMensuelle: calculateTypeWeightedAverage(grouped.evaluation_mensuelle),
  };
};

export const calculateMonthlySubjectBreakdown = (
  snapshots: BulletinEvaluationSnapshot[],
  classAveragesBySubject: Record<string, number | null> = {},
): Record<string, BulletinMonthlyTypeAverageSummary & { average: number | null; classAverage: number | null }> => {
  const bySubject = new Map<string, BulletinEvaluationSnapshot[]>();
  for (const snapshot of snapshots) {
    const list = bySubject.get(snapshot.subject) ?? [];
    list.push(snapshot);
    bySubject.set(snapshot.subject, list);
  }

  const result: Record<string, BulletinMonthlyTypeAverageSummary & { average: number | null; classAverage: number | null }> = {};
  for (const [subjectName, subjectSnapshots] of bySubject.entries()) {
    const typeSummary = summarizeMonthlyTypeAveragesBySubject(subjectSnapshots);
    const classAverage = classAveragesBySubject[subjectName]
      ?? calculateClassAverage(typeSummary.interrogation, typeSummary.devoir);

    result[subjectName] = {
      ...typeSummary,
      average: calculateFinalMonthlySubjectAverage(classAverage, typeSummary.evaluationMensuelle),
      classAverage,
    };
  }

  return result;
};

export const calculateFinalMonthlySubjectAverage = (
  classAverage: number | null | undefined,
  monthlyEvaluationAverage: number | null | undefined,
): number | null => calculateFinalSubjectAverage(classAverage, monthlyEvaluationAverage);

export const calculateFinalSubjectAverage = (
  classAverage: number | null | undefined,
  composition: number | null | undefined,
): number | null => {
  if (classAverage != null && composition != null) return (classAverage + composition) / 2;
  return classAverage ?? composition ?? null;
};

export interface BulletinTermAverageResult {
  termId: number;
  studentId: number;
  selectedEvaluations: BulletinEvaluationLike[];
  snapshots: BulletinEvaluationSnapshot[];
  totalCoefficient: number;
  totalWeightedScore: number;
  average: number | null;
}

export const selectBulletinEvaluationsForTerm = (termId: number, evaluations: BulletinEvaluationLike[]): BulletinEvaluationLike[] =>
  evaluations.filter((evaluation) => evaluation.termId === termId && evaluation.countInBulletin !== false);

const parseNumericScore = (score: string): number | null => {
  const normalized = String(score).trim().replace(',', '.');
  if (!normalized) return null;

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
};

const findLatestGradeForStudent = (evaluationId: number, studentId: number, grades: BulletinGradeLike[]): BulletinGradeLike | null => {
  for (let index = grades.length - 1; index >= 0; index -= 1) {
    const grade = grades[index];
    if (grade.evaluationId === evaluationId && grade.studentId === studentId) {
      return grade;
    }
  }

  return null;
};

const normalizeScore = (rawScore: number, maxScore: number): number | null => {
  if (!Number.isFinite(maxScore) || maxScore <= 0) {
    return null;
  }

  return (rawScore / maxScore) * 20;
};

const resolveCoefficient = (evaluation: BulletinEvaluationLike): number => {
  const coefficient = Number(evaluation.coefficient ?? 1);
  return Number.isFinite(coefficient) && coefficient > 0 ? coefficient : 0;
};

export const calculateStudentTermAverage = (
  input: BulletinAverageInput | BulletinMonthlyAverageInput,
): BulletinTermAverageResult => {
  const { term, student, evaluations, grades } = input;
  let selectedEvaluations: BulletinEvaluationLike[];
  if (input.mode === 'monthly') {
    const { selection } = input;
    if (
      selection.termId !== term.id
      || selection.classId !== student.classId
      || (student.schoolId != null && selection.schoolId !== student.schoolId)
    ) {
      throw new RangeError('La sélection mensuelle ne correspond pas à l’élève et à la période de calcul.');
    }
    selectedEvaluations = selectBulletinEvaluationsForMonth(evaluations, selection);
  } else {
    selectedEvaluations = evaluations.filter((evaluation) => (
      isEvaluationSelectedForBulletinTerm(evaluation, student.classId, term.id)
    ));
  }

  const snapshots: BulletinEvaluationSnapshot[] = [];
  let totalWeightedScore = 0;
  let totalCoefficient = 0;

  for (const evaluation of selectedEvaluations) {
    const coefficient = resolveCoefficient(evaluation);
    const type = normalizeEvaluationType(evaluation.type);
    const latestGrade = findLatestGradeForStudent(evaluation.id, student.id, grades);

    if (!latestGrade) {
      snapshots.push({
        evaluationId: evaluation.id,
        title: evaluation.title,
        subject: evaluation.subject,
        type,
        coefficient,
        maxScore: evaluation.maxScore,
        rawScore: null,
        normalizedScore: null,
        weightedScore: null,
        countedInAverage: false,
        excludedReason: 'missing-grade',
      });
      continue;
    }

    const rawScore = parseNumericScore(latestGrade.score);
    if (rawScore == null) {
      snapshots.push({
        evaluationId: evaluation.id,
        title: evaluation.title,
        subject: evaluation.subject,
        type,
        coefficient,
        maxScore: evaluation.maxScore,
        rawScore: null,
        normalizedScore: null,
        weightedScore: null,
        countedInAverage: false,
        excludedReason: 'invalid-score',
      });
      continue;
    }

    const normalizedScore = normalizeScore(rawScore, evaluation.maxScore);
    if (normalizedScore == null || coefficient <= 0) {
      snapshots.push({
        evaluationId: evaluation.id,
        title: evaluation.title,
        subject: evaluation.subject,
        type,
        coefficient,
        maxScore: evaluation.maxScore,
        rawScore,
        normalizedScore,
        weightedScore: null,
        countedInAverage: false,
        excludedReason: coefficient <= 0 ? 'invalid-score' : 'invalid-max-score',
      });
      continue;
    }

    const weightedScore = normalizedScore * coefficient;
    totalCoefficient += coefficient;
    totalWeightedScore += weightedScore;

    snapshots.push({
      evaluationId: evaluation.id,
      title: evaluation.title,
      subject: evaluation.subject,
      type,
      coefficient,
      maxScore: evaluation.maxScore,
      rawScore,
      normalizedScore,
      weightedScore,
      countedInAverage: true,
    });
  }

  const average = totalCoefficient > 0 ? totalWeightedScore / totalCoefficient : null;

  return {
    termId: term.id,
    studentId: student.id,
    selectedEvaluations,
    snapshots,
    totalCoefficient,
    totalWeightedScore,
    average,
  };
};
