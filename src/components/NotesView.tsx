import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { Evaluation, Grade, Student, Class, UserRole } from '../types';
import { sortClasses } from '../lib/classOrdering';
import { isClassVisibleToSchool } from '../lib/classVisibility';
import {
  Award,
  BookOpen,
  Plus,
  Calculator,
  Calendar,
  CheckCircle,
  HelpCircle,
  Edit2,
  LoaderCircle,
  X,
} from 'lucide-react';
import {
  getDateOnlyMs,
  getEligibleStudentsForEvaluation as getEligibleStudentsForEvaluationUtil,
  getEligibleStudentsForEvaluationWithGrades as getEligibleStudentsForEvaluationWithGradesUtil,
  getEligibleStudentsWithHistoryForEvaluation as getEligibleStudentsWithHistoryForEvaluationUtil,
  getEligibleGradesForEvaluation,
  getOverdueEvaluations,
  isEvaluationArchivedForSchoolAdminByAge,
  isEvaluationFullyGraded as isEvaluationFullyGradedUtil,
  isEvaluationCompleted as isEvaluationCompletedUtil,
  isStudentEligibleForEvaluation,
  parseDateValue,
} from '../lib/evaluationUtils';
import { validateGradeScore } from '../lib/gradeValidation';
import { getGradeBadgeClass, getGradeBand } from '../lib/gradeColor';
import { sortStudentsAlphabetically } from '../lib/studentOrdering';
import GroupedEvaluationPublicationForm from './GroupedEvaluationPublicationForm';
import EvaluationGradeLifecyclePanel from './EvaluationGradeLifecyclePanel';

interface NotesViewProps {
  evaluationsList: Evaluation[];
  gradesList: Grade[];
  studentsList: Student[];
  classesList: Class[];
  schoolsList: { id: number; name: string }[];
  schoolFilterId?: number | null;
  dataReady?: boolean;
  onSchoolFilterChange?: (schoolId: number | null) => void;
  teacherHomeroomClassIds?: number[];
  teacherTeachingAssignments?: Array<{ classId: number; subjectId: number; isActive?: boolean }>;
  approvedSubjectsList?: { id: number; name: string; status?: string }[];
  teacherId?: number;
  onAddEvaluation: (data: { classId: number; subject: string; subjectId?: number; type: string; coefficient: number; maxScore: number; date: string }) => void;
  onAddGrade: (data: { evaluationId: number; studentId: number; score: string; remarks: string }) => void;
  onUpdateGrade?: (data: { gradeId: number; evaluationId: number; studentId: number; score: string; remarks: string }) => void | Promise<void>;
  onAddClass?: (data: { name: string; schoolId?: number | null }) => void;
  // Test helper: optionally pre-select an evaluation by id
  initialSelectedEvalId?: number | null;
  // Test helper: directly trigger save for a student (tests only)
  testTriggerSaveForStudentId?: number | null;
  onGroupedEvaluationPublication?: () => void | Promise<void>;
  onGradeOperationsChanged?: () => void | Promise<void>;
}

const getEvaluationSubjectValue = (evaluation: Evaluation) => evaluation.subjectId != null
  ? `id:${evaluation.subjectId}`
  : `name:${String(evaluation.subject || '').trim().toLocaleLowerCase('fr-FR')}`;

const OVERDUE_EVALUATIONS_PAGE_SIZE = 10;

export default function NotesView({
  evaluationsList: allEvaluationsList,
  gradesList: allGradesList,
  studentsList: allStudentsList,
  classesList,
  schoolsList,
  schoolFilterId,
  dataReady = true,
  onSchoolFilterChange,
  teacherTeachingAssignments = [],
  approvedSubjectsList = [],
  teacherId,
  onAddEvaluation,
  onAddGrade,
  onUpdateGrade,
  initialSelectedEvalId,
  testTriggerSaveForStudentId,
  onAddClass,
  onGroupedEvaluationPublication,
  onGradeOperationsChanged,
}: NotesViewProps) {
  const { role, activeSchoolId } = useAuth();
  const userRole = role as UserRole;
  const isSchoolOperationsRole = userRole === 'school_admin' || userRole === 'school_accountant';
  const currentSchoolId = activeSchoolId;
  const selectedSchoolId = userRole === 'super_admin' ? schoolFilterId ?? null : null;
  const studentsList = selectedSchoolId == null
    ? allStudentsList
    : allStudentsList.filter((student) => student.schoolId === selectedSchoolId);
  const evaluationsList = selectedSchoolId == null
    ? allEvaluationsList
    : allEvaluationsList.filter((evaluation) => evaluation.schoolId === selectedSchoolId);
  const scopedEvaluationIds = useMemo(() => new Set(evaluationsList.map((evaluation) => evaluation.id)), [evaluationsList]);
  const scopedStudentIds = useMemo(() => new Set(studentsList.map((student) => student.id)), [studentsList]);
  const gradesList = selectedSchoolId == null
    ? allGradesList
    : allGradesList.filter((grade) => scopedEvaluationIds.has(grade.evaluationId)
      && scopedStudentIds.has(grade.studentId));
  const sortedClasses = useMemo(() => sortClasses(classesList || []), [classesList]);
  const isApprovedForSchool = (cls: Class, schoolId?: number | null) => isClassVisibleToSchool(cls, schoolId);
  const activeTeacherAssignments = userRole === 'teacher'
    ? teacherTeachingAssignments.filter((assignment) => assignment.isActive === true)
    : [];
  const teachingClassIds = new Set(activeTeacherAssignments.map((assignment) => Number(assignment.classId)));
  const readableTeacherClassIds = teachingClassIds;

  const availableClasses = useMemo(() => userRole === 'teacher'
    ? sortedClasses.filter((c) => readableTeacherClassIds.has(Number(c.id)))
    : isSchoolOperationsRole
      ? sortedClasses.filter((c) => isApprovedForSchool(c, currentSchoolId))
      : sortedClasses, [userRole, readableTeacherClassIds, sortedClasses, currentSchoolId]);
  const filteredClasses = useMemo(() => schoolFilterId
    ? availableClasses.filter((c) => isClassVisibleToSchool(c, schoolFilterId))
    : availableClasses, [availableClasses, schoolFilterId]);
  const filteredTeachingClasses = filteredClasses.filter((klass) => teachingClassIds.has(Number(klass.id)));

  const isTeacherEvaluationVisible = (evaluation: Evaluation) => {
    if (userRole !== 'teacher') return true;
    if (currentSchoolId == null || evaluation.schoolId !== currentSchoolId) return false;
    const evaluationClass = classesList.find((klass) => Number(klass.id) === Number(evaluation.classId));
    if (!evaluationClass || !isClassVisibleToSchool(evaluationClass, currentSchoolId)) return false;
    return evaluation.subjectId != null && activeTeacherAssignments.some((assignment) =>
      Number(assignment.classId) === Number(evaluation.classId)
        && Number(assignment.subjectId) === Number(evaluation.subjectId),
    );
  };

  const approvedEvaluations = userRole === 'teacher'
    ? evaluationsList.filter(isTeacherEvaluationVisible)
    : evaluationsList;
  const [selectedClassId, setSelectedClassId] = useState('');
  const [selectedEvalId, setSelectedEvalId] = useState('');
  const [selectedEvaluationType, setSelectedEvaluationType] = useState('');
  const [selectedEvaluationSubject, setSelectedEvaluationSubject] = useState('');
  const [overdueTypeFilter, setOverdueTypeFilter] = useState('');
  const [overdueClassFilter, setOverdueClassFilter] = useState('');
  const [overdueSubjectFilter, setOverdueSubjectFilter] = useState('');
  const [overduePage, setOverduePage] = useState(1);
  const selectedClassIdNumber = selectedClassId ? Number(selectedClassId) : null;
  const [isNewEvalFormOpen, setIsNewEvalFormOpen] = useState(false);
  const [gradeInputValues, setGradeInputValues] = useState<{ [studentId: number]: { score: string; remarks: string } }>({});
  const teacherGradeDrafts = useRef(new Map<string, Record<number, { score: string; remarks: string }>>());
  const suppressTeacherAutoSelection = useRef(false);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);
  const [gradeValidationErrors, setGradeValidationErrors] = useState<Record<number, string>>({});
  const [isSavingAllGrades, setIsSavingAllGrades] = useState(false);
  const isSavingAllGradesRef = useRef(false);
  const [pendingScrollTarget, setPendingScrollTarget] = useState<string | null>(null);
  const [isGroupedPublicationFormOpen, setIsGroupedPublicationFormOpen] = useState(false);

  useEffect(() => {
    setSelectedEvalId('');
    setGradeInputValues({});
    setGradeValidationErrors({});
    setPendingEvaluation(null);
  }, [selectedSchoolId]);

  // New Eval form states
  const formatLocalDatetime = (value = new Date()) => {
    const date = value instanceof Date ? value : new Date(value);
    const tzOffset = date.getTimezoneOffset() * 60000;
    const localDate = new Date(date.getTime() - tzOffset);
    return localDate.toISOString().slice(0, 16);
  };

  const [newEvalClassId, setNewEvalClassId] = useState('');
  const [newEvalSubject, setNewEvalSubject] = useState('');
  const [newEvalSubjectId, setNewEvalSubjectId] = useState<number | null>(null);
  const [newEvalType, setNewEvalType] = useState('');
  const [newEvalCoefficient, setNewEvalCoefficient] = useState('');
  const [newEvalCoefficientError, setNewEvalCoefficientError] = useState('');
  const [newEvalMaxScore, setNewEvalMaxScore] = useState(20);
  const [newEvalDate, setNewEvalDate] = useState(formatLocalDatetime());
  const [pendingEvaluation, setPendingEvaluation] = useState<{
    classId: number;
    subject: string;
    subjectId?: number;
    type: string;
    coefficient: number;
    maxScore: number;
    date: string;
  } | null>(null);

  const evaluationTypes = [
    { value: 'interrogation', label: 'Interrogation' },
    { value: 'devoir', label: 'Devoir' },
    { value: 'evaluation_mensuelle', label: 'Évaluation mensuelle' },
    { value: 'composition', label: 'Composition' },
  ];

  const availableSubjectOptions = userRole === 'teacher'
    ? approvedSubjectsList.filter((subject) => activeTeacherAssignments.some((assignment) =>
      Number(assignment.classId) === Number(newEvalClassId)
        && Number(assignment.subjectId) === Number(subject.id),
    ))
    : approvedSubjectsList.map((subject) => ({ id: subject.id, name: String(subject.name || '').trim() }));

  const isGradeModified = (grade: Grade) => {
    return grade.isModified ?? ((grade.editCount ?? 0) > 0);
  };

  const teacherGradeDraftKey = (evaluationId: string) => `${currentSchoolId ?? 'none'}:${evaluationId}`;

  const updateGradeInputValue = (
    studentId: number,
    value: { score: string; remarks: string },
  ) => {
    const nextValues = { ...gradeInputValues, [studentId]: value };
    setGradeInputValues(nextValues);
    if (userRole === 'teacher' && selectedEvalId) {
      teacherGradeDrafts.current.set(teacherGradeDraftKey(selectedEvalId), nextValues);
    }
  };

  const clearTeacherGradeDraft = (evaluationId: string, studentId: number) => {
    if (userRole !== 'teacher') return;
    const key = teacherGradeDraftKey(evaluationId);
    const draft = teacherGradeDrafts.current.get(key);
    if (!draft || !(studentId in draft)) return;
    const remaining = { ...draft };
    delete remaining[studentId];
    if (Object.keys(remaining).length === 0) teacherGradeDrafts.current.delete(key);
    else teacherGradeDrafts.current.set(key, remaining);
  };

  const populateGradeInputsForEvaluation = (evaluationId: string | null) => {
    if (!evaluationId) {
      setGradeInputValues({});
      return;
    }

    if (userRole === 'teacher') {
      const draft = teacherGradeDrafts.current.get(teacherGradeDraftKey(evaluationId));
      if (draft) {
        setGradeInputValues({ ...draft });
        return;
      }
    }

    const matchedGrades = gradesList.filter((g) => String(g.evaluationId) === evaluationId);
    const initialGrades: Record<number, { score: string; remarks: string }> = {};
    matchedGrades.forEach((g) => {
      initialGrades[g.studentId] = { score: g.score, remarks: g.remarks || '' };
    });
    setGradeInputValues(initialGrades);
  };

  const handleCreateEvaluation = (e: React.FormEvent) => {
    e.preventDefault();
    console.debug('NotesView: creating evaluation with subject', newEvalSubject, 'and type', newEvalType);
    const coefficient = Number(newEvalCoefficient);
    if (!newEvalCoefficient || !Number.isInteger(coefficient) || coefficient < 1 || coefficient > 9) {
      setNewEvalCoefficientError('Saisissez un coefficient entier compris entre 1 et 9.');
      return;
    }
    setNewEvalCoefficientError('');
    if (!newEvalClassId) {
      console.warn('NotesView: missing classId for evaluation');
      return;
    }
    if (!newEvalSubject) {
      console.warn('NotesView: missing subject for evaluation');
      return;
    }
    if (userRole === 'teacher' && (newEvalSubjectId == null || !activeTeacherAssignments.some((assignment) =>
      Number(assignment.classId) === Number(newEvalClassId)
        && Number(assignment.subjectId) === newEvalSubjectId,
    ))) {
      return;
    }
    if (!newEvalType) {
      console.warn('NotesView: missing type for evaluation');
      return;
    }

    setPendingEvaluation({
      classId: parseInt(newEvalClassId),
      subject: newEvalSubject,
      ...(newEvalSubjectId != null ? { subjectId: newEvalSubjectId } : {}),
      type: newEvalType,
      coefficient,
      maxScore: Number(newEvalMaxScore),
      date: newEvalDate,
    });
  };

  const handleConfirmCreateEvaluation = () => {
    if (!pendingEvaluation) return;
    onAddEvaluation(pendingEvaluation);
    setPendingEvaluation(null);
    setIsNewEvalFormOpen(false);
    setNewEvalClassId('');
    setNewEvalSubject('');
    setNewEvalSubjectId(null);
    setNewEvalType('');
    setNewEvalCoefficient('');
    setNewEvalCoefficientError('');
    setNewEvalMaxScore(20);
    setNewEvalDate(formatLocalDatetime());
  };

  const handleReturnToEvaluationForm = () => setPendingEvaluation(null);

  const handleSaveStudentGrade = async (studentId: number) => {
    const evaluationId = activeSelectedEvalId;
    if (!evaluationId) return;
    const input = gradeInputValues[studentId];
    if (!input || input.score === undefined) return;

    const existingGrade = gradesList.find(
      (g) => String(g.evaluationId) === evaluationId && g.studentId === studentId
    );

    if (existingGrade) {
      if (userRole === 'teacher') {
        const message = 'Cette note a déjà été saisie. Pour toute modification, veuillez contacter le school admin.';
        setSaveStatus(message);
        setTimeout(() => setSaveStatus(null), 4000);
        return;
      }

      if (isSchoolOperationsRole && isGradeModified(existingGrade)) {
        setSaveStatus('Cette note a déjà été modifiée. Veuillez contacter le super admin pour toute correction supplémentaire.');
        setTimeout(() => setSaveStatus(null), 4000);
        return;
      }

      if (isSchoolOperationsRole || userRole === 'super_admin') {
        if (onUpdateGrade && existingGrade.id != null) {
          try {
            await onUpdateGrade({
              gradeId: existingGrade.id,
              evaluationId: parseInt(evaluationId),
              studentId,
              score: input.score,
              remarks: input.remarks || '',
            });
            clearTeacherGradeDraft(evaluationId, studentId);
            setSaveStatus('Note mise à jour.');
          } catch (err: any) {
            setSaveStatus(err?.message || 'Erreur lors de la mise à jour de la note');
            console.error('Failed to update grade:', err);
          }
          setTimeout(() => setSaveStatus(null), 3000);
          return;
        }

        try {
          await onAddGrade({
            evaluationId: parseInt(evaluationId),
            studentId,
            score: input.score,
            remarks: input.remarks || '',
          });
          clearTeacherGradeDraft(evaluationId, studentId);
          setSaveStatus('Note mise à jour.');
        } catch (err: any) {
          setSaveStatus(err?.message || 'Erreur lors de la mise à jour de la note');
          console.error('Failed to save updated grade:', err);
        }
        setTimeout(() => setSaveStatus(null), 3000);
        return;
      }
    }

    const validation = validateGradeScore(input.score, currentEvaluation?.maxScore);
    if (!validation.isValid) {
      setSaveStatus(validation.error || 'Note invalide');
      setTimeout(() => setSaveStatus(null), 3000);
      return;
    }

    try {
      await onAddGrade({
        evaluationId: parseInt(evaluationId),
        studentId,
        score: input.score,
        remarks: input.remarks || '',
      });
      clearTeacherGradeDraft(evaluationId, studentId);
      setSaveStatus(`Note sauvegardée pour l’élève !`);
    } catch (err: any) {
      setSaveStatus(err?.message || 'Erreur lors de l’enregistrement de la note');
      console.error('Failed to save grade:', err);
    }
    setTimeout(() => setSaveStatus(null), 3000);
  };

  const normalizeDateToISODate = (value: string | Date | undefined | null): string | null => {
    const date = parseDateValue(value);
    if (!date) return null;
    return date.toISOString().slice(0, 10);
  };

  const handleSaveAllGrades = async () => {
    const evaluationId = activeSelectedEvalId;
    if (!evaluationId || isSavingAllGradesRef.current) return;

    const saveableGrades: Array<{
      gradeId?: number;
      evaluationId: number;
      studentId: number;
      score: string;
      remarks: string;
      isUpdate: boolean;
    }> = [];
    const validationErrors: Record<number, string> = {};

    for (const student of currentClassStudents) {
      const existingGrade = gradesList.find(
        (g) => String(g.evaluationId) === evaluationId && g.studentId === student.id
      );
      const input = gradeInputValues[student.id];
      if (!input || input.score === undefined || input.score === '') continue;

      if (existingGrade && (userRole === 'teacher' || (isSchoolOperationsRole && isGradeModified(existingGrade)))) {
        continue;
      }

      const validation = validateGradeScore(input.score, gradeMaximumScore);
      if (!validation.isValid) {
        validationErrors[student.id] = validation.error || 'Note invalide';
        continue;
      }

      saveableGrades.push(existingGrade
        ? {
            gradeId: existingGrade.id,
            evaluationId: parseInt(evaluationId),
            studentId: student.id,
            score: input.score,
            remarks: input.remarks || '',
            isUpdate: true,
          }
        : {
            evaluationId: parseInt(evaluationId),
            studentId: student.id,
            score: input.score,
            remarks: input.remarks || '',
            isUpdate: false,
          });
    }

    if (Object.keys(validationErrors).length > 0) {
      setGradeValidationErrors(validationErrors);
      setSaveStatus(null);
      return;
    }

    if (saveableGrades.length === 0) {
      setSaveStatus('Aucune nouvelle note à enregistrer.');
      setTimeout(() => setSaveStatus(null), 3000);
      return;
    }

    isSavingAllGradesRef.current = true;
    setGradeValidationErrors({});
    setIsSavingAllGrades(true);
    try {
      await Promise.all(saveableGrades.map(async (grade) => {
        if (grade.isUpdate && grade.gradeId != null && onUpdateGrade) {
          await onUpdateGrade({
            gradeId: grade.gradeId,
            evaluationId: grade.evaluationId,
            studentId: grade.studentId,
            score: grade.score,
            remarks: grade.remarks,
          });
        } else {
          await onAddGrade({
            evaluationId: grade.evaluationId,
            studentId: grade.studentId,
            score: grade.score,
            remarks: grade.remarks,
          });
        }
        clearTeacherGradeDraft(String(grade.evaluationId), grade.studentId);
      }));
      setSaveStatus(`Toutes les notes ont été enregistrées.`);
    } catch (err: any) {
      setSaveStatus('Erreur lors de l’enregistrement de certaines notes.');
      console.error('Failed to save all grades:', err);
    } finally {
      isSavingAllGradesRef.current = false;
      setIsSavingAllGrades(false);
    }

    setTimeout(() => setSaveStatus(null), 3000);
  };

  // Check if a student is eligible for an evaluation (was enrolled before or at the evaluation timestamp)
  const currentClassStudents = sortStudentsAlphabetically(studentsList.filter((st) => {
    if (st.isActive === false) return false;
    if (!selectedClassId) return true;
    return String(st.classId) === selectedClassId;
  }));

  // Get eligible students for currently selected evaluation
  const getEligibleStudentsForEvaluation = (evaluation: Evaluation | null): Student[] =>
    getEligibleStudentsForEvaluationUtil(evaluation, currentClassStudents);

  const getEligibleStudentsWithHistoryForEvaluation = (evaluation: Evaluation | null): Student[] =>
    getEligibleStudentsWithHistoryForEvaluationUtil(evaluation, currentClassStudents, gradesList);

  const isEvaluationFullyGraded = (ev: Evaluation) =>
    isEvaluationFullyGradedUtil(ev, studentsList, gradesList);

  const isEvaluationCompleted = (ev: Evaluation) =>
    isEvaluationCompletedUtil(ev, studentsList, gradesList);

  const openEvaluations = approvedEvaluations.filter((ev) => {
    if (!selectedClassId) return false;
    if (String(ev.classId) !== selectedClassId) return false;
    return !isEvaluationFullyGraded(ev);
  });

  const isSchoolAdminEvaluationLocked = (ev: Evaluation) => {
    const classStudents = studentsList.filter((st) => st.classId === ev.classId);
    const eligibleStudents = getEligibleStudentsForEvaluationWithGradesUtil(ev, classStudents, gradesList);
    if (!eligibleStudents.length) return false;

    const eligibleStudentIds = new Set(eligibleStudents.map((st) => st.id));
    const gradesForEval = gradesList.filter(
      (g) => g.evaluationId === ev.id && eligibleStudentIds.has(g.studentId)
    );
    if (!gradesForEval.length) return false;

    return gradesForEval.every((grade) => isGradeModified(grade));
  };

  const selectableEvaluations = useMemo(() => approvedEvaluations.filter((ev) => {
    // class filter (single source of truth)
    if (selectedClassIdNumber === null) return false;
    if (Number(ev.classId) !== selectedClassIdNumber) return false;

    if (userRole === 'teacher') return !isEvaluationCompleted(ev);

    if (isSchoolOperationsRole) {
      return !isSchoolAdminEvaluationLocked(ev)
        && !isEvaluationArchivedForSchoolAdminByAge(ev, studentsList, gradesList);
    }

    return true;
  }), [approvedEvaluations, selectedClassIdNumber, userRole, teacherId, studentsList, gradesList]);

  const evaluationSubjectOptions = useMemo(() => {
    const options = new Map<string, string>();
    if (userRole === 'teacher' && selectedClassIdNumber != null) {
      const assignedSubjectIds = new Set(activeTeacherAssignments
        .filter((assignment) => Number(assignment.classId) === selectedClassIdNumber)
        .map((assignment) => Number(assignment.subjectId)));
      for (const subjectId of assignedSubjectIds) {
        const label = approvedSubjectsList.find((subject) => Number(subject.id) === subjectId)?.name
          || selectableEvaluations.find((evaluation) => Number(evaluation.subjectId) === subjectId)?.subject;
        if (label?.trim()) options.set(`id:${subjectId}`, label.trim());
      }
    } else {
      for (const evaluation of selectableEvaluations) {
        const label = String(evaluation.subject || '').trim();
        if (!label) continue;
        const value = evaluation.subjectId != null
          ? `id:${evaluation.subjectId}`
          : `name:${label.toLocaleLowerCase('fr-FR')}`;
        if (!options.has(value)) options.set(value, label);
      }
    }
    return [...options.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((left, right) => left.label.localeCompare(right.label, 'fr', { sensitivity: 'base' }));
  }, [activeTeacherAssignments, approvedSubjectsList, selectableEvaluations, selectedClassIdNumber, userRole]);

  const filteredSelectableEvaluations = useMemo(() => selectableEvaluations.filter((evaluation) => {
    if (selectedEvaluationType && evaluation.type !== selectedEvaluationType) return false;
    if (selectedEvaluationSubject) {
      if (getEvaluationSubjectValue(evaluation) !== selectedEvaluationSubject) return false;
    }
    return true;
  }), [selectableEvaluations, selectedEvaluationType, selectedEvaluationSubject]);

  const activeSelectedEvaluation = filteredSelectableEvaluations.find(
    (evaluation) => String(evaluation.id) === selectedEvalId,
  ) || null;
  const activeSelectedEvalId = userRole === 'teacher'
    ? (activeSelectedEvaluation ? selectedEvalId : '')
    : selectedEvalId;
  const currentEvaluation = userRole === 'teacher'
    ? activeSelectedEvaluation
    : approvedEvaluations.find((evaluation) => String(evaluation.id) === selectedEvalId) || null;
  const scoreScaleSuffix = currentEvaluation?.maxScore != null ? `/${currentEvaluation.maxScore}` : '/20';
  const gradeMaximumScore = currentEvaluation?.maxScore ?? 20;
  const classAverageScaleSuffix = currentEvaluation?.maxScore != null ? `/${currentEvaluation.maxScore}` : '/20';
  const eligibleStudentsForSelectedEval = getEligibleStudentsForEvaluationWithGradesUtil(currentEvaluation, currentClassStudents, gradesList);
  const selectedEvalGrades = gradesList.filter((g) => String(g.evaluationId) === activeSelectedEvalId);
  const ineligibleStudentsForSelectedEval = currentClassStudents.filter(
    (st) => !eligibleStudentsForSelectedEval.includes(st) && !selectedEvalGrades.some((g) => g.studentId === st.id)
  );
  const displayStudentsForSelectedEval = eligibleStudentsForSelectedEval;

  useEffect(() => {
    if (pendingScrollTarget) {
      const target = document.getElementById(pendingScrollTarget);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      setPendingScrollTarget(null);
    }
  }, [pendingScrollTarget, selectedClassId, selectedEvalId]);

  useEffect(() => {
    if (!dataReady) return;

    if (!filteredClasses.length) {
      if (userRole === 'teacher') suppressTeacherAutoSelection.current = true;
      if (selectedClassId) setSelectedClassId('');
      if (selectedEvalId) setSelectedEvalId('');
      if (Object.keys(gradeInputValues).length > 0) setGradeInputValues({});
      return;
    }

    if (selectedClassId && !filteredClasses.some((c) => String(c.id) === selectedClassId)) {
      if (userRole === 'teacher') suppressTeacherAutoSelection.current = true;
      setSelectedClassId('');
      setSelectedEvalId('');
      setGradeInputValues({});
      return;
    }

    if (!selectedClassId) {
      const firstClassId = String(filteredClasses[0].id);
      setSelectedClassId(firstClassId);
      const firstSelectableEval = filteredSelectableEvaluations.find((ev) => String(ev.classId) === firstClassId);
      if (firstSelectableEval) {
        // If tests provided an initial selected evaluation, prefer it when applicable
        if (initialSelectedEvalId != null) {
          const match = filteredSelectableEvaluations.find((ev) => ev.id === initialSelectedEvalId && String(ev.classId) === firstClassId);
          if (match) {
            setSelectedEvalId(String(initialSelectedEvalId));
            populateGradeInputsForEvaluation(String(initialSelectedEvalId));
          } else {
            setSelectedEvalId(String(firstSelectableEval.id));
            populateGradeInputsForEvaluation(String(firstSelectableEval.id));
          }
        } else {
          setSelectedEvalId(String(firstSelectableEval.id));
          populateGradeInputsForEvaluation(String(firstSelectableEval.id));
        }
      } else {
        setSelectedEvalId('');
        if (Object.keys(gradeInputValues).length > 0) setGradeInputValues({});
      }
      return;
    }

    const selectedEvaluationIsValid = selectedEvalId
      && filteredSelectableEvaluations.some((evaluation) => String(evaluation.id) === selectedEvalId);
    if (selectedEvalId && !selectedEvaluationIsValid) {
      if (userRole === 'teacher') {
        suppressTeacherAutoSelection.current = true;
        setSelectedEvalId('');
        setGradeInputValues({});
        setGradeValidationErrors({});
        return;
      }
      const firstSelectableEval = filteredSelectableEvaluations.find((ev) => String(ev.classId) === selectedClassId);
      setSelectedEvalId(firstSelectableEval ? String(firstSelectableEval.id) : '');
      setGradeInputValues({});
      setGradeValidationErrors({});
      if (firstSelectableEval) populateGradeInputsForEvaluation(String(firstSelectableEval.id));
      return;
    }

    if (!selectedEvalId) {
      if (userRole === 'teacher' && suppressTeacherAutoSelection.current) {
        if (Object.keys(gradeInputValues).length > 0) setGradeInputValues({});
        return;
      }
      const firstSelectableEval = filteredSelectableEvaluations.find((ev) => String(ev.classId) === selectedClassId);
      if (firstSelectableEval) {
        if (initialSelectedEvalId != null) {
          const match = filteredSelectableEvaluations.find((ev) => ev.id === initialSelectedEvalId && String(ev.classId) === selectedClassId);
          if (match) {
            setSelectedEvalId(String(initialSelectedEvalId));
            populateGradeInputsForEvaluation(String(initialSelectedEvalId));
          } else {
            setSelectedEvalId(String(firstSelectableEval.id));
            populateGradeInputsForEvaluation(String(firstSelectableEval.id));
          }
        } else {
          setSelectedEvalId(String(firstSelectableEval.id));
          populateGradeInputsForEvaluation(String(firstSelectableEval.id));
        }
      } else {
        if (Object.keys(gradeInputValues).length > 0) setGradeInputValues({});
      }
    }
  }, [
    filteredClasses,
    filteredSelectableEvaluations,
    dataReady,
    selectedClassId,
    selectedEvalId,
    selectedEvaluationType,
    selectedEvaluationSubject,
    gradeInputValues,
    userRole,
  ]);

  const archivedEvaluations = approvedEvaluations
    .filter((ev) => {
      // super_admin should never see evaluations in the archive
      if (userRole === 'super_admin') return false;

      if (userRole === 'teacher') {
        if (!isTeacherEvaluationVisible(ev)) return false;
      }

      if (selectedClassIdNumber === null) return false;
      if (Number(ev.classId) !== selectedClassIdNumber) return false;

      if (userRole === 'teacher') {
        return isEvaluationCompleted(ev);
      }

      if (isSchoolOperationsRole) {
        return isSchoolAdminEvaluationLocked(ev)
          || isEvaluationArchivedForSchoolAdminByAge(ev, studentsList, gradesList);
      }

      return false;
    })
    .sort((a, b) => {
      const aDate = parseDateValue(a.date)?.getTime() ?? 0;
      const bDate = parseDateValue(b.date)?.getTime() ?? 0;
      if (aDate !== bDate) {
        return bDate - aDate;
      }

      const aCreated = parseDateValue(a.createdAt)?.getTime() ?? 0;
      const bCreated = parseDateValue(b.createdAt)?.getTime() ?? 0;
      return bCreated - aCreated;
    });

  const gradesForSelectedEval = gradesList.filter((g) => String(g.evaluationId) === activeSelectedEvalId);
  const eligibleStudentsWithHistory = getEligibleStudentsForEvaluationWithGradesUtil(currentEvaluation, currentClassStudents, gradesList);
  const eligibleGradesForSelectedEval = getEligibleGradesForEvaluation(currentEvaluation, currentClassStudents, gradesList);
  const saveableStudentCount = eligibleStudentsWithHistory.filter((student) => {
    const existingGrade = gradesForSelectedEval.find((g) => g.studentId === student.id);
    return !(userRole === 'teacher' && existingGrade);
  }).length;

  const today = new Date();
  const overdueEvaluations = getOverdueEvaluations(approvedEvaluations, studentsList, gradesList, userRole);
  const overdueCount = overdueEvaluations.length;
  const overdueEvaluationRows = overdueEvaluations
    .map((ev) => {
      const classInfo = classesList.find((cls) => cls.id === ev.classId);
      const schoolInfo = classInfo?.schoolId != null
        ? schoolsList.find((school) => school.id === classInfo.schoolId)
        : undefined;
      const classStudents = studentsList.filter((st) => st.classId === ev.classId);
      const evaluationTimestamp = parseDateValue(ev.createdAt || ev.date);
      const eligibleStudents = classStudents.filter((st) => {
        if (!st.enrolledAt || !evaluationTimestamp) return true;
        const enrollmentDate = parseDateValue(st.enrolledAt);
        return enrollmentDate ? enrollmentDate.getTime() <= evaluationTimestamp.getTime() : true;
      });
      const eligibleStudentIds = new Set(eligibleStudents.map((st) => st.id));
      const gradesForEval = gradesList.filter(
        (g) => g.evaluationId === ev.id && eligibleStudentIds.has(g.studentId)
      );
      const missingCount = eligibleStudents.length - gradesForEval.length;
      const evalDate = parseDateValue(ev.date);
      const daysOld = evalDate
        ? Math.max(1, Math.ceil((today.getTime() - evalDate.getTime()) / (1000 * 60 * 60 * 24)))
        : 0;

      return {
        ...ev,
        className: classInfo?.name || '—',
        schoolName: schoolInfo?.name || '—',
        missingCount,
        daysOld,
      };
    })
    .sort((a, b) => {
      const schoolCompare = (a.schoolName || '').localeCompare(b.schoolName || '');
      if (schoolCompare !== 0) return schoolCompare;
      const classCompare = (a.className || '').localeCompare(b.className || '');
      if (classCompare !== 0) return classCompare;
      return (a.title || '').localeCompare(b.title || '');
    });
  const overdueTypeOptions = Array.from(new Set(
    overdueEvaluationRows.map((evaluation) => String(evaluation.type ?? '').trim()).filter(Boolean),
  )).sort((left, right) => left.localeCompare(right));
  const overdueClassOptions = Array.from(new Map(
    overdueEvaluationRows.map((evaluation) => [
      String(evaluation.classId),
      { id: evaluation.classId, name: evaluation.className },
    ]),
  ).values()).sort((left, right) => left.name.localeCompare(right.name));
  const overdueSubjectOptions = Array.from(new Map(
    overdueEvaluationRows.map((evaluation) => [
      getEvaluationSubjectValue(evaluation),
      { value: getEvaluationSubjectValue(evaluation), name: evaluation.subject },
    ]),
  ).values()).sort((left, right) => left.name.localeCompare(right.name));
  const filteredOverdueEvaluationRows = overdueEvaluationRows.filter((evaluation) => (
    (!overdueTypeFilter || String(evaluation.type ?? '').trim() === overdueTypeFilter)
    && (!overdueClassFilter || String(evaluation.classId) === overdueClassFilter)
    && (!overdueSubjectFilter || getEvaluationSubjectValue(evaluation) === overdueSubjectFilter)
  ));
  const overduePageCount = Math.max(
    1,
    Math.ceil(filteredOverdueEvaluationRows.length / OVERDUE_EVALUATIONS_PAGE_SIZE),
  );
  const currentOverduePage = Math.min(overduePage, overduePageCount);
  const visibleOverdueEvaluationRows = filteredOverdueEvaluationRows.slice(
    (currentOverduePage - 1) * OVERDUE_EVALUATIONS_PAGE_SIZE,
    currentOverduePage * OVERDUE_EVALUATIONS_PAGE_SIZE,
  );

  useEffect(() => {
    setOverduePage(1);
  }, [overdueTypeFilter, overdueClassFilter, overdueSubjectFilter]);

  useEffect(() => {
    setOverduePage((currentPage) => Math.min(currentPage, overduePageCount));
  }, [overduePageCount]);

  const handleOpenOverdueEvaluation = (evaluation: Evaluation) => {
    setSelectedClassId(String(evaluation.classId));
    setSelectedEvalId(String(evaluation.id));
    populateGradeInputsForEvaluation(String(evaluation.id));
    setIsNewEvalFormOpen(false);
    setPendingScrollTarget('grades-table-container');
  };

  // Calculate averages
  const getStudentAverage = (studentId: number) => {
    let studentGrades = gradesList.filter((g) => g.studentId === studentId);
    if (userRole === 'teacher' && teacherId != null) {
      studentGrades = studentGrades.filter((g) => {
        return approvedEvaluations.some((evaluation) => evaluation.id === g.evaluationId);
      });
    }
    if (studentGrades.length === 0) return '—';

    let totalPoints = 0;
    let totalCoefficients = 0;

    studentGrades.forEach((g) => {
      const parsedScore = parseFloat(g.score);
      if (!isNaN(parsedScore)) {
        // Find coefficient in evaluations
        const evaluation = evaluationsList.find((ev) => ev.id === g.evaluationId);
        const coeff = evaluation?.coefficient || 1;
        totalPoints += parsedScore * coeff;
        totalCoefficients += coeff;
      }
    });

    if (totalCoefficients === 0) return '—';
    return (totalPoints / totalCoefficients).toFixed(2);
  };

  const getClassAverage = () => {
    if (!activeSelectedEvalId) return '—';
    const evalGrades = gradesList.filter((g) => String(g.evaluationId) === activeSelectedEvalId);
    const validScores = evalGrades.map((g) => parseFloat(g.score)).filter((s) => !isNaN(s));
    
    if (validScores.length === 0) return '—';
    const sum = validScores.reduce((acc, curr) => acc + curr, 0);
    return (sum / validScores.length).toFixed(2);
  };

  return (
    <div className="space-y-6" id="notes-view">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-800">Gestion des Notes & Évaluations</h2>
          <p className="text-sm text-slate-500">Planifiez les devoirs, saisissez les résultats et consultez les bulletins scolaires</p>
        </div>

        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          {(isSchoolOperationsRole || userRole === 'super_admin') && (
            <button
              type="button"
              aria-expanded={isGroupedPublicationFormOpen}
              aria-controls="grouped-evaluation-publication-panel"
              onClick={() => setIsGroupedPublicationFormOpen((isOpen) => !isOpen)}
              className="flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-md transition-colors hover:bg-indigo-700 sm:text-sm cursor-pointer"
              data-testid="btn-grouped-evaluation-publication"
            >
              <Plus className="h-4.5 w-4.5" />
              {isGroupedPublicationFormOpen ? 'Fermer la publication des évaluations' : 'Publication des évaluations'}
            </button>
          )}
          {['super_admin', 'school_accountant', 'teacher'].includes(userRole) && (
            <button
              type="button"
              onClick={() => {
                const initialClasses = filteredClasses.length > 0 ? filteredClasses : availableClasses;
                if (initialClasses.length > 0) {
                  setNewEvalClassId(String(initialClasses[0].id));
                }
                setNewEvalSubject('');
                setNewEvalSubjectId(null);
                setNewEvalType('');
                setNewEvalCoefficient('');
                setNewEvalCoefficientError('');
                setNewEvalMaxScore(20);
                setNewEvalDate(formatLocalDatetime());
                setIsNewEvalFormOpen(!isNewEvalFormOpen);
              }}
              disabled={userRole === 'teacher' && availableClasses.length === 0}
              className={`flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-md transition-colors hover:bg-indigo-700 sm:text-sm ${userRole === 'teacher' && availableClasses.length === 0 ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
              id="btn-new-eval-trigger"
            >
              <Plus className="h-4.5 w-4.5" />
              Créer un Devoir / Évaluation
            </button>
          )}
        </div>
      </div>

      {(isSchoolOperationsRole || userRole === 'super_admin') && isGroupedPublicationFormOpen && (
        <div id="grouped-evaluation-publication-panel">
          <GroupedEvaluationPublicationForm
            role={userRole}
            schools={schoolsList}
            onPublished={onGroupedEvaluationPublication}
          />
        </div>
      )}

      {overdueCount > 0 && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-2xl p-4 shadow-sm space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <HelpCircle className="h-4 w-4" />
            Alerte devoirs en retard
          </div>
          <p className="text-xs sm:text-sm text-amber-800">
            {overdueCount} devoir{overdueCount > 1 ? 's' : ''} publi{overdueCount > 1 ? 'és' : 'é'} il y a plus de 7 jours n'ont pas encore toutes les notes renseignées.
          </p>
          <div className="text-[11px] text-amber-700">
            {userRole === 'teacher'
              ? 'Veuillez compléter les notes manquantes ou demander à un administrateur de le faire pour vous.'
              : 'Les administrateurs peuvent consulter et compléter ces devoirs en retard.'}
          </div>
        </div>
      )}

      {['super_admin', 'school_admin', 'school_accountant', 'teacher'].includes(userRole) && overdueEvaluationRows.length > 0 && (
        <div className="bg-white border border-amber-100 rounded-2xl p-4 shadow-sm space-y-3">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-800">Devoirs en retard</h3>
              <p className="text-xs text-slate-500">Liste rapide des devoirs publiés depuis plus de 7 jours avec notes encore incomplètes.</p>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-[11px] font-semibold">
              {overdueEvaluationRows.length} à traiter
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-100 bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="space-y-1 text-xs font-medium text-slate-600">
              <span>Type de devoir</span>
              <select aria-label="Filtrer les rappels par type de devoir" value={overdueTypeFilter}
                onChange={(event) => setOverdueTypeFilter(event.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm">
                <option value="">Tous les types</option>
                {overdueTypeOptions.map((type) => (
                  <option key={type} value={type}>
                    {evaluationTypes.find((option) => option.value === type)?.label ?? type}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs font-medium text-slate-600">
              <span>Classe du rappel</span>
              <select aria-label="Filtrer les rappels par classe" value={overdueClassFilter}
                onChange={(event) => setOverdueClassFilter(event.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm">
                <option value="">Toutes les classes</option>
                {overdueClassOptions.map((klass) => (
                  <option key={klass.id} value={klass.id}>{klass.name}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs font-medium text-slate-600">
              <span>Matière du rappel</span>
              <select aria-label="Filtrer les rappels par matière" value={overdueSubjectFilter}
                onChange={(event) => setOverdueSubjectFilter(event.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm">
                <option value="">Toutes les matières</option>
                {overdueSubjectOptions.map((subject) => (
                  <option key={subject.value} value={subject.value}>{subject.name}</option>
                ))}
              </select>
            </label>
            <div className="flex items-end">
              <button type="button" onClick={() => {
                setOverdueTypeFilter('');
                setOverdueClassFilter('');
                setOverdueSubjectFilter('');
                setOverduePage(1);
              }} disabled={!overdueTypeFilter && !overdueClassFilter && !overdueSubjectFilter && overduePage === 1}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50">
                Réinitialiser les filtres
              </button>
            </div>
          </div>

          {filteredOverdueEvaluationRows.length === 0 ? (
            <p className="rounded-lg bg-slate-50 px-3 py-5 text-center text-sm text-slate-600">
              Aucun devoir ne correspond aux filtres sélectionnés.
            </p>
          ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 pr-3">École</th>
                  <th className="py-2 pr-3">Classe</th>
                  <th className="py-2 pr-3">Matière</th>
                  <th className="py-2 pr-3">Devoir</th>
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Manquantes</th>
                  <th className="py-2 pr-3">Âge</th>
                  <th className="py-2">Action</th>
                </tr>
              </thead>
              <tbody>
                {visibleOverdueEvaluationRows.map((ev) => (
                  <tr key={ev.id} className="border-b border-slate-100 last:border-b-0">
                    <td className="py-2 pr-3 text-slate-700">{ev.schoolName}</td>
                    <td className="py-2 pr-3 text-slate-700">{ev.className}</td>
                    <td className="py-2 pr-3 text-slate-700">{ev.subject}</td>
                    <td className="py-2 pr-3 text-slate-700">
                      <div className="font-medium">{ev.title}</div>
                    </td>
                    <td className="py-2 pr-3 text-slate-700">{ev.date}</td>
                    <td className="py-2 pr-3 text-amber-700 font-semibold">{ev.missingCount}</td>
                    <td className="py-2 pr-3 text-slate-700">{ev.daysOld} j</td>
                    <td className="py-2">
                      <button
                        type="button"
                        onClick={() => handleOpenOverdueEvaluation(ev)}
                        className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                      >
                        <Edit2 className="h-3.5 w-3.5" />
                        Ouvrir
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}

          <div className="flex flex-col gap-2 border-t border-slate-100 pt-3 sm:flex-row sm:items-center sm:justify-between">
            <p aria-live="polite" className="text-xs text-slate-600">
              Page {currentOverduePage} sur {overduePageCount}
              {' · '}{filteredOverdueEvaluationRows.length} devoir{filteredOverdueEvaluationRows.length > 1 ? 's' : ''} filtré{filteredOverdueEvaluationRows.length > 1 ? 's' : ''}
            </p>
            <div className="flex gap-2">
              <button type="button" onClick={() => setOverduePage((page) => Math.max(1, page - 1))}
                disabled={currentOverduePage <= 1}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50">
                Précédent
              </button>
              <button type="button" onClick={() => setOverduePage((page) => Math.min(overduePageCount, page + 1))}
                disabled={currentOverduePage >= overduePageCount}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50">
                Suivant
              </button>
            </div>
          </div>
        </div>
      )}

      {/* NEW EVALUATION CREATION FORM */}
      {isNewEvalFormOpen && (
        <div className="bg-slate-50 border border-slate-100 p-5 rounded-2xl animate-fade-in" id="box-eval-form">
          <h3 className="font-bold text-slate-800 mb-3 text-sm sm:text-base flex items-center gap-2">
            <Calendar className="h-5 w-5 text-indigo-600" />
            Planifier une nouvelle évaluation
          </h3>
          <form onSubmit={handleCreateEvaluation} className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Classe concernée</label>
              <select
                required
                value={newEvalClassId}
                onChange={(e) => {
                  setNewEvalClassId(e.target.value);
                  setNewEvalSubject('');
                  setNewEvalSubjectId(null);
                }}
                className="w-full px-3 py-2 bg-white border border-slate-200 text-xs sm:text-sm rounded-xl focus:outline-none placeholder-slate-400"
              >
                <option value="">-- Choisissez --</option>
                {(userRole === 'teacher' ? filteredTeachingClasses : filteredClasses).map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Matière</label>
              <select
                required
                value={userRole === 'teacher' ? newEvalSubjectId?.toString() ?? '' : newEvalSubject}
                onChange={(e) => {
                  const selectedSubject = userRole === 'teacher'
                    ? availableSubjectOptions.find((subject) => Number(subject.id) === Number(e.target.value))
                    : availableSubjectOptions.find((subject) => subject.name === e.target.value);
                  setNewEvalSubject(selectedSubject?.name ?? '');
                  setNewEvalSubjectId(selectedSubject?.id ?? null);
                }}
                className="w-full px-3 py-2 bg-white border border-slate-200 text-xs sm:text-sm rounded-xl focus:outline-none"
              >
                <option value="">-- Choisir une matière --</option>
                {availableSubjectOptions.length > 0 ? (
                  availableSubjectOptions.map((subject) => (
                    <option key={subject.id} value={userRole === 'teacher' ? subject.id : subject.name}>{subject.name}</option>
                  ))
                ) : (
                  <option value="" disabled>Aucune matière approuvée disponible</option>
                )}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Type de devoir</label>
              <select
                required
                value={newEvalType}
                onChange={(e) => setNewEvalType(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-200 text-xs sm:text-sm rounded-xl focus:outline-none"
              >
                <option value="">-- Choisir un type --</option>
                {evaluationTypes.map((et) => (
                  <option key={et.value} value={et.value}>{et.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="new-evaluation-coefficient" className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Coefficient</label>
              <input
                id="new-evaluation-coefficient"
                type="number"
                min="1"
                max="9"
                step="1"
                required
                value={newEvalCoefficient}
                onChange={(e) => {
                  setNewEvalCoefficient(e.target.value);
                  setNewEvalCoefficientError('');
                }}
                aria-invalid={Boolean(newEvalCoefficientError)}
                aria-describedby={newEvalCoefficientError ? 'new-evaluation-coefficient-error' : undefined}
                className="w-full px-3 py-2 bg-white border border-slate-200 text-xs sm:text-sm rounded-xl focus:outline-none"
              />
              {newEvalCoefficientError && (
                <p id="new-evaluation-coefficient-error" role="alert" className="mt-1 text-xs text-red-600">
                  {newEvalCoefficientError}
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Note maximale</label>
              <input
                type="number"
                value={newEvalMaxScore}
                onChange={(e) => setNewEvalMaxScore(parseInt(e.target.value) || 20)}
                className="w-full px-3 py-2 bg-white border border-slate-200 text-xs sm:text-sm rounded-xl focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Date et heure de l'évaluation</label>
              <input
                type="datetime-local"
                value={newEvalDate}
                onChange={(e) => setNewEvalDate(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-200 text-xs sm:text-sm rounded-xl focus:outline-none"
              />
            </div>
            <div className="md:col-span-3 flex justify-end gap-2 p-2">
              <button
                type="button"
                onClick={() => setIsNewEvalFormOpen(false)}
                className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="submit"
                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs sm:text-sm font-semibold shadow-md cursor-pointer"
              >
                Publier le Devoir
              </button>
            </div>
          </form>
        </div>
      )}

      {pendingEvaluation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="presentation">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="evaluation-publication-confirmation-title"
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"
          >
            <h2 id="evaluation-publication-confirmation-title" className="text-lg font-bold text-slate-900">
              Confirmer la publication
            </h2>
            <dl className="mt-4 space-y-2 text-sm text-slate-700">
              <div><dt className="inline font-semibold">Classe : </dt><dd className="inline">{classesList.find((item) => item.id === pendingEvaluation.classId)?.name ?? pendingEvaluation.classId}</dd></div>
              <div><dt className="inline font-semibold">Matière : </dt><dd className="inline">{pendingEvaluation.subject}</dd></div>
              <div><dt className="inline font-semibold">Type d’évaluation : </dt><dd className="inline">{evaluationTypes.find((item) => item.value === pendingEvaluation.type)?.label ?? pendingEvaluation.type}</dd></div>
              <div><dt className="inline font-semibold">Coefficient : </dt><dd className="inline">{pendingEvaluation.coefficient}</dd></div>
            </dl>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={handleReturnToEvaluationForm}
                className="rounded-xl bg-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-300"
              >
                Retour à la modification
              </button>
              <button
                type="button"
                onClick={handleConfirmCreateEvaluation}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                Confirmer la publication
              </button>
            </div>
          </section>
        </div>
      )}

      {/* FILTER PANEL */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-white p-4 border border-slate-50 rounded-2xl shadow-sm">
        {userRole === 'super_admin' && (
          <div>
            <label htmlFor="notes-school-filter" className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Filtrer par école</label>
            <select
              id="notes-school-filter"
              value={schoolFilterId ?? ''}
              onChange={(e) => {
                const value = e.target.value;
                if (onSchoolFilterChange) onSchoolFilterChange(value ? parseInt(value, 10) : null);
                setSelectedEvalId('');
                setGradeValidationErrors({});
              }}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-100 text-xs sm:text-sm rounded-xl focus:outline-none"
            >
              <option value="">Toutes les écoles</option>
              {schoolsList.map((school) => (
                <option key={school.id} value={school.id}>{school.name}</option>
              ))}
            </select>
          </div>
        )}
        <div>
          <label htmlFor="notes-class-filter" className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Division (Classe)</label>
          <select
            id="notes-class-filter"
            value={selectedClassId}
            onChange={(e) => {
              const nextClassId = e.target.value;
              if (userRole === 'teacher') {
                suppressTeacherAutoSelection.current = true;
                const subjectMatch = /^id:(\d+)$/.exec(selectedEvaluationSubject);
                const subjectRemainsAssigned = subjectMatch != null && activeTeacherAssignments.some((assignment) =>
                  Number(assignment.classId) === Number(nextClassId)
                    && Number(assignment.subjectId) === Number(subjectMatch[1]),
                );
                if (!subjectRemainsAssigned) setSelectedEvaluationSubject('');
              }
              setSelectedClassId(nextClassId);
              setGradeValidationErrors({});
              setSelectedEvalId('');
              setGradeInputValues({});
            }}
            disabled={userRole === 'teacher' && availableClasses.length === 0}
            className="w-full px-3 py-2 bg-slate-50 border border-slate-100 text-xs sm:text-sm rounded-xl focus:outline-none disabled:opacity-50"
          >
            <option value="">Sélectionner une classe</option>
            {filteredClasses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}{userRole === 'teacher' && !teachingClassIds.has(Number(c.id)) ? ' (titulaire)' : ''}
              </option>
            ))}
          </select>
          {userRole === 'teacher' && availableClasses.length === 0 && (
            <p className="mt-2 text-[11px] text-amber-600 italic">
              Vous n’avez actuellement aucune classe assignée. Contactez l’administrateur pour en ajouter.
            </p>
          )}

          {userRole === 'super_admin' && dataReady && schoolFilterId != null && filteredClasses.length === 0 && (
            <p className="mt-2 text-[11px] text-amber-600 italic">
              Aucune classe n’est autorisée pour cette école. Vérifiez son rattachement approuvé dans les associations d’écoles.
            </p>
          )}
        </div>

        <div>
          <label htmlFor="notes-evaluation-type-filter" className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Type d’évaluation</label>
          <select
            id="notes-evaluation-type-filter"
            value={selectedEvaluationType}
            onChange={(e) => {
              const nextType = e.target.value;
              if (userRole === 'teacher') {
                suppressTeacherAutoSelection.current = true;
                const selectedEvaluation = selectableEvaluations.find((evaluation) => String(evaluation.id) === selectedEvalId);
                if (selectedEvaluation && nextType && selectedEvaluation.type !== nextType) {
                  setSelectedEvalId('');
                  setGradeInputValues({});
                }
              }
              setSelectedEvaluationType(nextType);
              setGradeValidationErrors({});
            }}
            disabled={!selectedClassId}
            className="w-full px-3 py-2 bg-slate-50 border border-slate-100 text-xs sm:text-sm rounded-xl focus:outline-none disabled:opacity-50"
          >
            <option value="">Tous les types</option>
            {evaluationTypes.map((type) => (
              <option key={type.value} value={type.value}>{type.label}</option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="notes-evaluation-subject-filter" className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Matière</label>
          <select
            id="notes-evaluation-subject-filter"
            value={selectedEvaluationSubject}
            onChange={(e) => {
              const nextSubject = e.target.value;
              if (userRole === 'teacher') {
                suppressTeacherAutoSelection.current = true;
                const selectedEvaluation = selectableEvaluations.find((evaluation) => String(evaluation.id) === selectedEvalId);
                if (selectedEvaluation && nextSubject
                  && getEvaluationSubjectValue(selectedEvaluation) !== nextSubject) {
                  setSelectedEvalId('');
                  setGradeInputValues({});
                }
              }
              setSelectedEvaluationSubject(nextSubject);
              setGradeValidationErrors({});
            }}
            disabled={!selectedClassId}
            className="w-full px-3 py-2 bg-slate-50 border border-slate-100 text-xs sm:text-sm rounded-xl focus:outline-none disabled:opacity-50"
          >
            <option value="">Toutes les matières</option>
            {evaluationSubjectOptions.map((subject) => (
              <option key={subject.value} value={subject.value}>{subject.label}</option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="notes-evaluation-select" className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Évaluation (Devoir de la classe)</label>
          <select
            id="notes-evaluation-select"
            value={activeSelectedEvalId}
            onChange={(e) => {
              const evId = e.target.value;
              if (userRole === 'teacher') suppressTeacherAutoSelection.current = true;
              setSelectedEvalId(evId);
              setGradeValidationErrors({});
              populateGradeInputsForEvaluation(evId);
            }}
            disabled={!selectedClassId}
            className="w-full px-3 py-2 bg-slate-50 border border-slate-100 text-xs sm:text-sm rounded-xl focus:outline-none disabled:opacity-50"
          >
            <option value="">-- Sélectionnez un devoir --</option>
            {filteredSelectableEvaluations.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.subject} — {ev.title} ({ev.date}){isSchoolOperationsRole && isEvaluationCompleted(ev) ? ' — Archivée' : ''}
              </option>
            ))}
          </select>
          {selectedClassId && filteredSelectableEvaluations.length === 0 && (
            <p className="mt-2 text-[11px] text-slate-500 italic">Aucune évaluation correspondante</p>
          )}
        </div>
      </div>

      <EvaluationGradeLifecyclePanel
        evaluations={evaluationsList}
        grades={gradesList}
        selectedEvaluationId={activeSelectedEvalId ? Number(activeSelectedEvalId) : null}
        onComplete={onGradeOperationsChanged}
      />

      {saveStatus && (
        <div className="p-3 bg-emerald-50 text-emerald-700 text-xs border border-emerald-100 rounded-xl font-semibold animate-bounce">
          {saveStatus}
        </div>
      )}
      {Object.keys(gradeValidationErrors).length > 0 && (
        <div className="rounded-xl border-2 border-rose-300 bg-rose-50 p-4 text-sm text-rose-900 shadow-sm" role="alert">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-bold">Enregistrement impossible : une ou plusieurs notes sont invalides.</p>
              <p className="mt-1">Une note ne peut pas dépasser {gradeMaximumScore}. Vérifiez les notes signalées puis réessayez.</p>
            </div>
            <button
              type="button"
              aria-label="Fermer le message d’erreur"
              onClick={() => setGradeValidationErrors({})}
              className="rounded-md p-1 text-rose-800 hover:bg-rose-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {Object.entries(gradeValidationErrors).map(([studentId, error]) => {
              const student = currentClassStudents.find((item) => item.id === Number(studentId));
              const input = gradeInputValues[Number(studentId)];
              return (
                <li key={studentId}>
                  {student ? `${student.lastName} ${student.firstName}`.trim() : 'Élève'} — {currentEvaluation?.subject || 'Matière'} : {input?.score || '—'}/{currentEvaluation?.maxScore ?? 20} ({error})
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {selectedClassId && archivedEvaluations.length > 0 && (
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 mb-4">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-800">Archive des devoirs terminés</h3>
              <p className="text-xs text-slate-500">Les devoirs dont toutes les notes ont été saisies ne sont plus affichés dans la sélection principale.</p>
            </div>
            <span className="px-3 py-1 rounded-full bg-slate-200 text-slate-700 text-[11px] font-semibold">
              {archivedEvaluations.length} devoir{archivedEvaluations.length > 1 ? 's' : ''}
            </span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {archivedEvaluations.map((ev) => {
              const gradesForEval = gradesList.filter((g) => g.evaluationId === ev.id);
              return (
                <div key={ev.id} className="rounded-2xl border border-slate-100 bg-white p-3 shadow-sm">
                  <div className="text-xs uppercase tracking-[0.18em] text-slate-400 font-bold mb-1">{ev.subject}</div>
                  <div className="font-semibold text-slate-800">{ev.title}</div>
                  <div className="mt-2 text-[13px] text-slate-500">Date : {ev.date}</div>
                  <div className="mt-2 text-[13px] text-slate-500">État : <span className="font-semibold text-emerald-700">Toutes notes enregistrées</span></div>

                  <div className="mt-4 rounded-2xl bg-slate-50 border border-slate-100 p-3">
                    <div className="flex items-center justify-between gap-2 mb-3 text-[12px] text-slate-500 uppercase tracking-[0.14em] font-semibold">
                      <span>Notes</span>
                      <span>{gradesForEval.length} / {getEligibleStudentsForEvaluationUtil(ev, studentsList.filter((st) => st.classId === ev.classId)).length}</span>
                    </div>
                    {gradesForEval.length > 0 ? (
                      <div className="space-y-2 text-[13px] text-slate-700">
                        {gradesForEval.map((grade) => {
                          const student = studentsList.find((st) => st.id === grade.studentId);
                          const archivedGradeBand = getGradeBand(grade.score, ev.maxScore ?? 20);
                          const archivedGradeClass = getGradeBadgeClass(archivedGradeBand);
                          return (
                            <div key={grade.id} className="rounded-xl border border-slate-200 bg-white p-3">
                              <div className="font-semibold text-slate-800">{student ? `${student.lastName || ''} ${student.firstName || ''}`.trim() || 'Élève' : grade.studentName || 'Élève'}</div>
                              <div className="flex flex-col gap-1 mt-1 text-slate-600">
                                <span>
                                  Note :
                                  <span className={`ml-1 font-bold px-2 py-0.5 rounded-lg ${archivedGradeClass}`}>
                                    {grade.score}{ev.maxScore != null ? `/${ev.maxScore}` : '/20'}
                                  </span>
                                </span>
                                <span>Remarque : <span className="text-slate-700">{grade.remarks || '—'}</span></span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-[13px] text-slate-500 italic">Aucune note enregistrée.</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* MARKS RECORDING LIST */}
      <div className="bg-white border border-slate-50 rounded-2xl shadow-sm overflow-visible" id="grades-table-container">
        
        {selectedClassId ? (
          <div>
            {/* Header statistics block */}
            {activeSelectedEvalId && (
              <div className="bg-indigo-600 p-5 text-white flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                <div className="space-y-1">
                  <span className="text-[10px] font-bold text-indigo-200 uppercase tracking-wider">Statistiques du devoir</span>
                  <h4 className="text-sm sm:text-base font-bold">
                    Moyenne générale de la classe : <span className="font-mono text-lg font-black bg-white/20 px-2.5 py-1 rounded-xl text-yellow-300 ml-1">{getClassAverage()} {classAverageScaleSuffix}</span>
                  </h4>
                </div>
                <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 text-xs text-indigo-100">
                  <div>Total copies saisies : {eligibleGradesForSelectedEval.length} / {eligibleStudentsForSelectedEval.length}</div>
                  <div className="flex flex-col items-start gap-2">
                    <button
                      type="button"
                      onClick={handleSaveAllGrades}
                      disabled={isSavingAllGrades || (userRole === 'teacher' ? saveableStudentCount === 0 : eligibleStudentsForSelectedEval.length === 0)}
                      className="inline-flex items-center justify-center gap-2 whitespace-nowrap px-4 py-2 bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-400 disabled:cursor-not-allowed rounded-xl text-white text-xs font-semibold transition-colors"
                    >
                      {isSavingAllGrades && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {isSavingAllGrades ? 'Enregistrement en cours…' : 'Enregistrer tout'}
                    </button>
                    {isSavingAllGrades && (
                      <span className="text-xs text-indigo-100" role="status">
                        Enregistrement des notes en cours, veuillez patienter…
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm text-slate-600">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[10px] font-bold border-b border-slate-100">
                  <tr>
                    <th className="px-6 py-4">Nom de l'Élève</th>
                    <th className="px-6 py-4">Moyenne Générale de la Période</th>
                    {activeSelectedEvalId && (
                      <>
                        <th className="px-6 py-4">Note au devoir ({scoreScaleSuffix})</th>
                        <th className="px-6 py-4">Appréciation / Remarques</th>
                        {['super_admin', 'school_admin', 'school_accountant', 'teacher'].includes(userRole) && (
                          <th className="px-6 py-4 text-right">Actions</th>
                        )}
                      </>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayStudentsForSelectedEval.length > 0 ? (
                    displayStudentsForSelectedEval.map((st) => {
                      const studentAverage = getStudentAverage(st.id);
                      const isEvaluationSelected = !!activeSelectedEvalId;
                      const existingGrade = gradesList.find(
                        (g) => String(g.evaluationId) === activeSelectedEvalId && g.studentId === st.id
                      );
                      const canEditGrade = ['super_admin', 'school_admin', 'school_accountant', 'teacher'].includes(userRole);
                      const isLockedBySchoolAdmin = isSchoolOperationsRole ? (existingGrade ? isGradeModified(existingGrade) : false) : false;
                      const isEligible = eligibleStudentsForSelectedEval.some((s) => s.id === st.id);
                      const isIneligibleWithGrade = !isEligible && existingGrade;
                      const existingGradeBand = existingGrade ? getGradeBand(existingGrade.score, currentEvaluation?.maxScore ?? 20) : 'unknown';
                      const existingGradeClass = getGradeBadgeClass(existingGradeBand);

                    return (
                      <tr key={st.id} className="hover:bg-slate-50/60 transition-colors">
                        <td className="px-6 py-4 font-bold text-slate-800">{st.lastName} {st.firstName}</td>
                        <td className="px-6 py-4 font-bold text-slate-700">
                          <span className="bg-slate-100 px-2.5 py-1 rounded-lg text-xs">
                            {studentAverage} {scoreScaleSuffix}
                          </span>
                        </td>

                        {/* If evaluation is selected, show edit inputs */}
                        {isEvaluationSelected && (
                          <>
                            <td className="px-6 py-4">
                              {['super_admin', 'school_admin', 'school_accountant', 'teacher'].includes(userRole) ? (
                                existingGrade && userRole === 'teacher' ? (
                                  <div className="text-xs space-y-1">
                                    <div className={`inline-block font-mono font-bold px-2 py-1 rounded-lg ${existingGradeClass}`}>
                                      {existingGrade.score} {scoreScaleSuffix}
                                    </div>
                                    <div className="text-slate-400 text-[10px]">Note déjà enregistrée</div>
                                  </div>
                                ) : isEligible ? (
                                    <div className="flex flex-col items-start gap-1">
                                      <input
                                        type="number"
                                        inputMode="decimal"
                                        step="0.01"
                                        min="0"
                                        max={currentEvaluation?.maxScore ?? undefined}
                                        value={gradeInputValues[st.id]?.score || ''}
                                        onChange={(e) => {
                                          if (!canEditGrade) return;
                                          const val = e.target.value;
                                          updateGradeInputValue(st.id, {
                                            score: val,
                                            remarks: gradeInputValues[st.id]?.remarks || '',
                                          });
                                          setGradeValidationErrors((previous) => {
                                            if (!(st.id in previous)) return previous;
                                            const validation = validateGradeScore(val, gradeMaximumScore);
                                            if (!validation.isValid) {
                                              return { ...previous, [st.id]: validation.error || 'Note invalide' };
                                            }
                                            return Object.fromEntries(
                                              Object.entries(previous).filter(([studentId]) => Number(studentId) !== st.id)
                                            );
                                          });
                                        }}
                                        placeholder="ex. 15.5 or Abs"
                                        aria-invalid={!!gradeValidationErrors[st.id]}
                                        aria-describedby={gradeValidationErrors[st.id] ? `grade-error-${st.id}` : undefined}
                                        className={`w-24 px-2.5 py-1.5 bg-slate-50 border text-xs sm:text-sm rounded-lg focus:outline-indigo-500 text-center font-bold text-slate-800 ${gradeValidationErrors[st.id] ? 'border-rose-500 ring-2 ring-rose-200 bg-rose-50' : 'border-slate-200'}`}
                                      />
                                      {gradeValidationErrors[st.id] && (
                                        <span id={`grade-error-${st.id}`} className="max-w-48 text-[10px] font-semibold text-rose-700">
                                          {gradeValidationErrors[st.id]}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <div className="text-left text-xs text-amber-800 font-semibold">
                                      Non éligible<br />(inscrit après le devoir)
                                    </div>
                                  )
                              ) : (
                                <span className="font-mono text-xs font-extrabold text-indigo-700">
                                  {gradeInputValues[st.id]?.score || '—'} {scoreScaleSuffix}
                                </span>
                              )}
                            </td>

                            <td className="px-6 py-4">
                              {['super_admin', 'school_admin', 'school_accountant', 'teacher'].includes(userRole) ? (
                                existingGrade && userRole === 'teacher' ? (
                                  <div className="text-xs text-slate-500 italic">Remarque enregistrée</div>
                                ) : isEligible ? (
                                  <input
                                    type="text"
                                    value={gradeInputValues[st.id]?.remarks || ''}
                                    onChange={(e) => {
                                      if (!canEditGrade) return;
                                      const val = e.target.value;
                                      updateGradeInputValue(st.id, {
                                        score: gradeInputValues[st.id]?.score || '',
                                        remarks: val,
                                      });
                                    }}
                                    placeholder="Entrez vos remarques..."
                                    className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 text-xs rounded-lg focus:outline-indigo-500 text-slate-700"
                                  />
                                ) : (
                                  <span className="text-xs text-slate-500 italic">Aucune saisie requise</span>
                                )
                              ) : (
                                <span className="text-xs text-slate-500 italic">
                                  {gradeInputValues[st.id]?.remarks || 'Pas d’observation rédigée.'}
                                </span>
                              )}
                            </td>

                            {['super_admin', 'school_admin', 'school_accountant', 'teacher'].includes(userRole) && (
                              <td className="px-6 py-4 text-right">
                                {existingGrade ? (
                                  userRole === 'teacher' ? (
                                    <button
                                      type="button"
                                      disabled
                                      className="px-3 py-1.5 bg-slate-400 cursor-not-allowed text-white font-bold text-xs rounded-lg shadow-sm"
                                    >
                                      Enregistrée
                                    </button>
                                  ) : isLockedBySchoolAdmin ? (
                                    <button
                                      type="button"
                                      disabled
                                      className="px-3 py-1.5 bg-slate-400 cursor-not-allowed text-white font-bold text-xs rounded-lg shadow-sm"
                                    >
                                      Bloquée
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => handleSaveStudentGrade(st.id)}
                                      className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-lg shadow-sm transition-colors"
                                      id={`btn-save-grade-${st.id}`}
                                    >
                                      {userRole === 'super_admin' ? 'Mettre à jour' : 'Mettre à jour'}
                                    </button>
                                  )
                                ) : isEligible ? (
                                  <button
                                    type="button"
                                    onClick={() => handleSaveStudentGrade(st.id)}
                                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-lg shadow-sm transition-colors"
                                    id={`btn-save-grade-${st.id}`}
                                  >
                                    Enregistrer
                                  </button>
                                ) : (
                                  <span className="text-xs text-amber-700 font-semibold">Aucune action</span>
                                )}
                              </td>
                            )}
                          </>
                        )}
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={5} className="px-6 py-8 text-center text-slate-400 text-sm">
                      Sélectionnez un devoir pour afficher les notes
                    </td>
                  </tr>
                )}
                </tbody>
              </table>
              
              {/* Ineligible students notice */}
              {activeSelectedEvalId && ineligibleStudentsForSelectedEval.length > 0 && (
                <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <p className="text-xs font-semibold text-amber-900 mb-2">
                    ⚠️ {ineligibleStudentsForSelectedEval.length} élève(s) non éligible(s) pour cette évaluation (inscrit(s) après la date du devoir)
                  </p>
                  <div className="text-xs text-amber-800 space-y-1">
                    {ineligibleStudentsForSelectedEval.map((student) => (
                      <div key={student.id} className="flex justify-between">
                        <span>{student.lastName} {student.firstName}</span>
                        <span className="text-amber-700 font-mono">
                          Inscrit le {student.enrolledAt ? new Date(student.enrolledAt).toLocaleDateString('fr-FR') : 'date inconnue'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="p-8 text-center text-slate-400 text-xs space-y-2">
            <Calculator className="h-10 w-10 mx-auto text-slate-300" />
            <p>Veuillez sélectionner une division (une classe) ci-dessus pour afficher le carnet de notes.</p>
          </div>
        )}
      </div>
    </div>
  );
}
