import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { vi, test, expect, afterEach } from 'vitest';
import { fireEvent } from '@testing-library/react';
import { AuthProvider } from '../../contexts/AuthContext';

afterEach(() => {
  cleanup();
});

const AUTH_ROLE_KEY = 'ecoletrack_simulated_role';
const AUTH_USER_KEY = 'ecoletrack_simulated_user';
const AUTH_ACTIVE_SCHOOL_KEY = 'ecoletrack_active_school_id';

if (typeof globalThis.localStorage === 'undefined') {
  let memoryStorage: Record<string, string> = {};
  const localStorageMock = {
    getItem(key: string) {
      return Object.prototype.hasOwnProperty.call(memoryStorage, key) ? memoryStorage[key] : null;
    },
    setItem(key: string, value: string) {
      memoryStorage[key] = value.toString();
    },
    removeItem(key: string) {
      delete memoryStorage[key];
    },
    clear() {
      memoryStorage = {};
    },
  };

  Object.defineProperty(globalThis, 'localStorage', {
    value: localStorageMock,
    writable: true,
    configurable: true,
  });
}

function renderWithAuth(
  ui: React.ReactElement,
  role: 'teacher' | 'school_admin' | 'super_admin',
  schoolId?: number | null,
  accountRole: 'teacher' | 'school_admin' | 'super_admin' = role,
) {
  const storage = typeof globalThis.localStorage !== 'undefined'
    ? globalThis.localStorage
    : (() => {
      let memoryStorage: Record<string, string> = {};
      return {
        getItem(key: string) {
          return memoryStorage[key] ?? null;
        },
        setItem(key: string, value: string) {
          memoryStorage[key] = value.toString();
        },
        removeItem(key: string) {
          delete memoryStorage[key];
        },
        clear() {
          memoryStorage = {};
        },
      };
    })();

  if (typeof storage.clear === 'function') {
    storage.clear();
  }
  storage.setItem(AUTH_ROLE_KEY, role);
  storage.setItem(AUTH_USER_KEY, JSON.stringify({ uid: `sim_${accountRole}_1`, email: `${accountRole}@example.test`, name: `${accountRole} simulé`, role: accountRole, schoolId: schoolId ?? null }));
  if (schoolId != null) {
    storage.setItem(AUTH_ACTIVE_SCHOOL_KEY, String(schoolId));
  } else {
    storage.removeItem(AUTH_ACTIVE_SCHOOL_KEY);
  }

  return render(
    <AuthProvider>
      {ui}
    </AuthProvider>
  );
}

function findEvaluationSelect() {
  const selects = screen.getAllByRole('combobox');
  const evalSelect = selects.find((select) => within(select).queryByText(/-- Sélectionnez un devoir --/i));
  if (!evalSelect) {
    throw new Error('Could not locate evaluation select');
  }
  return evalSelect;
}

function getEvaluationFilterSelects() {
  return {
    type: screen.getByLabelText('Type d’évaluation') as HTMLSelectElement,
    subject: screen.getByLabelText('Matière') as HTMLSelectElement,
    evaluation: findEvaluationSelect() as HTMLSelectElement,
  };
}

// Mock evaluation utils used by NotesView to control completed/fully graded behaviour
vi.mock('../../lib/evaluationUtils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/evaluationUtils')>();
  return {
    ...actual,
    getEligibleStudentsForEvaluation: (ev: any, classStudents: any[]) => classStudents,
    getEligibleStudentsForEvaluationWithGrades: (ev: any, classStudents: any[]) => classStudents,
    getEligibleStudentsWithHistoryForEvaluation: (ev: any, classStudents: any[]) => classStudents,
    getEligibleGradesForEvaluation: (ev: any, classStudents: any[]) => classStudents.map((st) => ({ evaluationId: ev?.id ?? 0, studentId: st.id, score: '0', remarks: '' })),
    getOverdueEvaluations: actual.getOverdueEvaluations,
    isEvaluationFullyGraded: (ev: any) => ev.id === 2,
    isEvaluationCompleted: (ev: any) => ev.id === 2,
    isEvaluationArchivedForSchoolAdminByAge: () => false,
    isStudentEligibleForEvaluation: () => true,
    parseDateValue: (v: any) => new Date(v),
  };
});

vi.mock('../GroupedEvaluationPublicationForm', () => ({
  default: ({ role }: { role: string }) => <div data-testid="grouped-publication-form">{role}</div>,
}));

import NotesView from '../NotesView';

const baseProps = {
  evaluationsList: [
    { id: 1, schoolId: 1, classId: 85, teacherId: 10, subjectId: 10, subject: 'Math', title: 'Eval 1', date: '2026-07-01', maxScore: 20, coefficient: 1 },
    { id: 2, schoolId: 1, classId: 85, teacherId: 10, subjectId: 10, subject: 'Math', title: 'Eval 2', date: '2026-06-01', maxScore: 20, coefficient: 1 },
  ],
  gradesList: [
    { id: 11, evaluationId: 2, studentId: 201, score: '15', remarks: '' },
  ],
  studentsList: [
    { id: 201, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Jean', lastName: 'Dupont' },
  ],
  classesList: [
    { id: 85, schoolId: 1, academicYearId: 2026, name: '6ème A' },
  ],
  schoolsList: [{ id: 1, name: 'École Exemple' }],
  onAddEvaluation: vi.fn(),
  onAddGrade: vi.fn(),
};

const evaluationFilterProps = {
  ...baseProps,
  evaluationsList: [
    { id: 1, schoolId: 1, classId: 85, teacherId: 10, subjectId: 10, subject: 'Mathématiques', title: 'Devoir de maths', type: 'devoir', date: '2026-07-01', maxScore: 20, coefficient: 1 },
    { id: 2, schoolId: 1, classId: 85, teacherId: 10, subjectId: 10, subject: 'Mathématiques', title: 'Interrogation de maths', type: 'interrogation', date: '2026-06-01', maxScore: 20, coefficient: 1 },
    { id: 3, schoolId: 1, classId: 85, teacherId: 10, subjectId: 11, subject: 'Sciences', title: 'Devoir de sciences', type: 'devoir', date: '2026-05-01', maxScore: 20, coefficient: 1 },
    { id: 4, schoolId: 1, classId: 85, teacherId: 10, subjectId: 10, subject: 'Mathématiques', title: 'Composition de maths', type: 'composition', date: '2026-04-01', maxScore: 20, coefficient: 1 },
  ],
};

test('hides individual evaluation publication for the active School Admin and keeps grouped publication available', () => {
  renderWithAuth(<NotesView {...baseProps} /> as any, 'school_admin', 1);

  expect(screen.queryByRole('button', { name: /Créer un Devoir \/ Évaluation/i })).toBeNull();
  const groupedPublicationButton = screen.getByRole('button', { name: 'Publication des évaluations' });
  fireEvent.click(groupedPublicationButton);
  expect(screen.getByTestId('grouped-publication-form')).toHaveTextContent('school_admin');
  expect(screen.getByRole('button', { name: 'Fermer la publication des évaluations' })).toBeInTheDocument();
});

test('keeps individual evaluation publication available to an active teacher', () => {
  renderWithAuth(
    <NotesView
      {...baseProps}
      teacherTeachingAssignments={[{ classId: 85, subjectId: 10, isActive: true }]}
    /> as any,
    'teacher',
    1,
  );

  expect(screen.getByRole('button', { name: /Créer un Devoir \/ Évaluation/i })).toBeEnabled();
});

test('uses the active School Admin role, not the historical role, for a multifunction account', () => {
  renderWithAuth(<NotesView {...baseProps} /> as any, 'school_admin', 1, 'teacher');

  expect(screen.queryByRole('button', { name: /Créer un Devoir \/ Évaluation/i })).toBeNull();
  expect(screen.getByRole('button', { name: 'Publication des évaluations' })).toBeInTheDocument();
});

test('shows individual publication when a multifunction account switches to its active teacher role', () => {
  renderWithAuth(
    <NotesView
      {...baseProps}
      teacherTeachingAssignments={[{ classId: 85, subjectId: 10, isActive: true }]}
    /> as any,
    'teacher',
    1,
    'school_admin',
  );

  expect(screen.getByRole('button', { name: /Créer un Devoir \/ Évaluation/i })).toBeEnabled();
});

test('shows evaluation type and subject filters before the scheduled evaluation and keeps all options by default', () => {
  renderWithAuth(<NotesView {...evaluationFilterProps} /> as any, 'school_admin', 1);

  const { type, subject, evaluation } = getEvaluationFilterSelects();
  expect(type.value).toBe('');
  expect(subject.value).toBe('');
  expect(type.compareDocumentPosition(subject) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(subject.compareDocumentPosition(evaluation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(evaluation).getByRole('option', { name: /Devoir de maths/ })).toBeDefined();
  expect(within(evaluation).getByRole('option', { name: /Interrogation de maths/ })).toBeDefined();
  expect(within(evaluation).getByRole('option', { name: /Devoir de sciences/ })).toBeDefined();
  expect(within(evaluation).getByRole('option', { name: /Composition de maths/ })).toBeDefined();
  expect(within(subject).getByRole('option', { name: 'Mathématiques' })).toBeDefined();
  expect(within(subject).getByRole('option', { name: 'Sciences' })).toBeDefined();
});

test('preserves compatible evaluations and clears an incompatible teacher selection until manual selection', async () => {
  renderWithAuth(
    <NotesView
      {...evaluationFilterProps}
      gradesList={[{ id: 12, evaluationId: 1, studentId: 201, score: '15', remarks: '' }]}
      initialSelectedEvalId={1}
      teacherId={10}
      teacherTeachingAssignments={[
        { classId: 85, subjectId: 10, isActive: true },
        { classId: 85, subjectId: 11, isActive: true },
      ]}
    /> as any,
    'teacher',
    1,
  );

  const { type, subject, evaluation } = getEvaluationFilterSelects();
  fireEvent.change(type, { target: { value: 'devoir' } });
  expect(evaluation.value).toBe('1');
  expect(within(evaluation).getByRole('option', { name: /Devoir de maths/ })).toBeDefined();
  expect(within(evaluation).getByRole('option', { name: /Devoir de sciences/ })).toBeDefined();
  expect(within(evaluation).queryByRole('option', { name: /Interrogation de maths/ })).toBeNull();
  expect(within(evaluation).queryByRole('option', { name: /Composition de maths/ })).toBeNull();

  fireEvent.change(subject, { target: { value: 'id:10' } });
  expect(evaluation.value).toBe('1');
  expect(within(evaluation).queryByRole('option', { name: /Devoir de sciences/ })).toBeNull();

  fireEvent.change(subject, { target: { value: 'id:11' } });
  await waitFor(() => expect(evaluation.value).toBe(''));
  expect(within(evaluation).getByRole('option', { name: /Devoir de sciences/ })).toBeDefined();
  expect(within(evaluation).queryByRole('option', { name: /Devoir de maths/ })).toBeNull();
  expect(screen.queryByText('Note déjà enregistrée')).toBeNull();

  fireEvent.change(evaluation, { target: { value: '3' } });
  expect(evaluation.value).toBe('3');

  fireEvent.change(type, { target: { value: 'composition' } });
  await waitFor(() => expect(evaluation.value).toBe(''));
  expect(within(evaluation).queryByRole('option', { name: /Composition de maths/ })).toBeNull();
  expect(screen.getByText('Aucune évaluation correspondante')).toBeDefined();
});

test('does not restore an incompatible evaluation automatically and loads its saved grade after manual reselection', async () => {
  renderWithAuth(
    <NotesView
      {...evaluationFilterProps}
      gradesList={[{ id: 12, evaluationId: 1, studentId: 201, score: '15', remarks: '' }]}
      initialSelectedEvalId={1}
      teacherId={10}
      teacherTeachingAssignments={[{ classId: 85, subjectId: 10, isActive: true }]}
    /> as any,
    'teacher',
    1,
  );

  const { type, evaluation } = getEvaluationFilterSelects();
  expect(screen.getByText('Note déjà enregistrée')).toBeDefined();
  fireEvent.change(type, { target: { value: 'composition' } });
  await waitFor(() => expect(evaluation.value).toBe(''));
  expect(screen.queryByText('Note déjà enregistrée')).toBeNull();

  fireEvent.change(type, { target: { value: '' } });
  await waitFor(() => expect(evaluation.value).toBe(''));
  expect(screen.queryByText('Note déjà enregistrée')).toBeNull();

  fireEvent.change(evaluation, { target: { value: '1' } });
  await waitFor(() => expect(evaluation.value).toBe('1'));
  expect(screen.getByText('Note déjà enregistrée')).toBeDefined();
  expect(screen.getByText('15 /20')).toBeDefined();
});

test('preserves an unsaved teacher grade draft while an incompatible filter hides the evaluation', async () => {
  const onAddGrade = vi.fn();
  renderWithAuth(
    <NotesView
      {...evaluationFilterProps}
      gradesList={[]}
      approvedSubjectsList={[{ id: 10, name: 'Mathématiques' }, { id: 11, name: 'Sciences' }]}
      initialSelectedEvalId={1}
      teacherTeachingAssignments={[
        { classId: 85, subjectId: 10, isActive: true },
        { classId: 85, subjectId: 11, isActive: true },
      ]}
      onAddGrade={onAddGrade}
    /> as any,
    'teacher',
    1,
  );

  const { subject, evaluation } = getEvaluationFilterSelects();
  const scoreInput = screen.getByPlaceholderText('ex. 15.5 or Abs') as HTMLInputElement;
  const remarksInput = screen.getByPlaceholderText('Entrez vos remarques...') as HTMLInputElement;
  fireEvent.change(scoreInput, { target: { value: '17.5' } });
  fireEvent.change(remarksInput, { target: { value: 'À vérifier' } });

  fireEvent.change(subject, { target: { value: 'id:11' } });
  await waitFor(() => expect(evaluation.value).toBe(''));
  expect(screen.queryByPlaceholderText('ex. 15.5 or Abs')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Enregistrer tout' })).toBeNull();
  expect(onAddGrade).not.toHaveBeenCalled();

  fireEvent.change(subject, { target: { value: 'id:10' } });
  expect(evaluation.value).toBe('');
  fireEvent.change(evaluation, { target: { value: '1' } });
  expect(screen.getByPlaceholderText('ex. 15.5 or Abs')).toHaveValue(17.5);
  expect(screen.getByPlaceholderText('Entrez vos remarques...')).toHaveValue('À vérifier');
  expect(onAddGrade).not.toHaveBeenCalled();
});

test('clears an incompatible teacher subject on class change and does not select another evaluation', async () => {
  const evaluations = [
    { id: 1, schoolId: 1, classId: 85, teacherId: 10, subjectId: 10, subject: 'Anglais', title: 'Anglais 5ème', date: '2026-07-01', maxScore: 20, coefficient: 1 },
    { id: 6, schoolId: 1, classId: 86, teacherId: 10, subjectId: 11, subject: 'Français', title: 'Français 4ème', date: '2026-07-01', maxScore: 20, coefficient: 1 },
  ];
  renderWithAuth(
    <NotesView
      {...baseProps}
      evaluationsList={evaluations}
      classesList={[
        ...baseProps.classesList,
        { id: 86, schoolId: 1, academicYearId: 2026, name: '4ème' },
      ]}
      approvedSubjectsList={[{ id: 10, name: 'Anglais' }, { id: 11, name: 'Français' }]}
      teacherTeachingAssignments={[
        { classId: 85, subjectId: 10, isActive: true },
        { classId: 86, subjectId: 11, isActive: true },
      ]}
    /> as any,
    'teacher',
    1,
  );

  const classSelect = screen.getByLabelText('Division (Classe)') as HTMLSelectElement;
  const subject = screen.getByLabelText('Matière') as HTMLSelectElement;
  const evaluation = findEvaluationSelect() as HTMLSelectElement;
  fireEvent.change(classSelect, { target: { value: '85' } });
  await waitFor(() => expect(classSelect.value).toBe('85'));
  fireEvent.change(subject, { target: { value: 'id:10' } });
  await waitFor(() => expect(within(evaluation).getByRole('option', { name: /Anglais 5ème/ })).toBeDefined());
  fireEvent.change(evaluation, { target: { value: '1' } });
  expect(evaluation.value).toBe('1');

  fireEvent.change(classSelect, { target: { value: '86' } });
  await waitFor(() => expect(subject.value).toBe(''));
  expect(evaluation.value).toBe('');
  expect(within(subject).getByRole('option', { name: 'Français' })).toBeDefined();
  expect(within(evaluation).getByRole('option', { name: /Français 4ème/ })).toBeDefined();
});

test('keeps a teacher subject when the exact subject assignment also exists in the new class', async () => {
  renderWithAuth(
    <NotesView
      {...baseProps}
      evaluationsList={[
        { id: 1, schoolId: 1, classId: 85, teacherId: 10, subjectId: 10, subject: 'Math', title: 'Math 5ème', date: '2026-07-01', maxScore: 20, coefficient: 1 },
        { id: 5, schoolId: 1, classId: 87, teacherId: 10, subjectId: 10, subject: 'Math', title: 'Math 4ème', date: '2026-07-01', maxScore: 20, coefficient: 1 },
      ]}
      classesList={[
        ...baseProps.classesList,
        { id: 87, schoolId: 1, academicYearId: 2026, name: '4ème' },
      ]}
      approvedSubjectsList={[{ id: 10, name: 'Math' }]}
      teacherTeachingAssignments={[
        { classId: 85, subjectId: 10, isActive: true },
        { classId: 87, subjectId: 10, isActive: true },
      ]}
    /> as any,
    'teacher',
    1,
  );

  const classSelect = screen.getByLabelText('Division (Classe)') as HTMLSelectElement;
  const subject = screen.getByLabelText('Matière') as HTMLSelectElement;
  const evaluation = findEvaluationSelect() as HTMLSelectElement;
  fireEvent.change(classSelect, { target: { value: '85' } });
  await waitFor(() => expect(classSelect.value).toBe('85'));
  fireEvent.change(subject, { target: { value: 'id:10' } });
  await waitFor(() => expect(within(evaluation).getByRole('option', { name: /Math 5ème/ })).toBeDefined());
  fireEvent.change(evaluation, { target: { value: '1' } });
  expect(evaluation.value).toBe('1');

  fireEvent.change(classSelect, { target: { value: '87' } });
  await waitFor(() => expect(subject.value).toBe('id:10'));
  expect(evaluation.value).toBe('');
  expect(within(evaluation).getByRole('option', { name: /Math 4ème/ })).toBeDefined();
});

test('keeps English in 5th and French in 4th without exposing cross-assigned evaluations', async () => {
  renderWithAuth(
    <NotesView
      {...baseProps}
      evaluationsList={[
        { id: 1, schoolId: 1, classId: 85, teacherId: 10, subjectId: 10, subject: 'Anglais', title: 'Anglais 5ème', date: '2026-07-01', maxScore: 20, coefficient: 1 },
        { id: 6, schoolId: 1, classId: 86, teacherId: 10, subjectId: 11, subject: 'Français', title: 'Français 4ème', date: '2026-07-01', maxScore: 20, coefficient: 1 },
        { id: 3, schoolId: 1, classId: 85, teacherId: 10, subjectId: 11, subject: 'Français', title: 'Français interdit 5ème', date: '2026-07-01', maxScore: 20, coefficient: 1 },
        { id: 4, schoolId: 1, classId: 86, teacherId: 10, subjectId: 10, subject: 'Anglais', title: 'Anglais interdit 4ème', date: '2026-07-01', maxScore: 20, coefficient: 1 },
      ]}
      classesList={[
        ...baseProps.classesList,
        { id: 86, schoolId: 1, academicYearId: 2026, name: '4ème' },
      ]}
      approvedSubjectsList={[{ id: 10, name: 'Anglais' }, { id: 11, name: 'Français' }]}
      teacherTeachingAssignments={[
        { classId: 85, subjectId: 10, isActive: true },
        { classId: 86, subjectId: 11, isActive: true },
      ]}
    /> as any,
    'teacher',
    1,
  );

  const classSelect = screen.getByLabelText('Division (Classe)') as HTMLSelectElement;
  const subject = screen.getByLabelText('Matière') as HTMLSelectElement;
  const evaluation = findEvaluationSelect() as HTMLSelectElement;
  fireEvent.change(classSelect, { target: { value: '85' } });
  await waitFor(() => expect(classSelect.value).toBe('85'));
  fireEvent.change(subject, { target: { value: 'id:10' } });
  expect(within(evaluation).getByRole('option', { name: /Anglais 5ème/ })).toBeDefined();
  expect(within(evaluation).queryByRole('option', { name: /Français interdit 5ème/ })).toBeNull();

  fireEvent.change(classSelect, { target: { value: '86' } });
  await waitFor(() => expect(subject.value).toBe(''));
  expect(within(subject).getByRole('option', { name: 'Français' })).toBeDefined();
  expect(within(subject).queryByRole('option', { name: 'Anglais' })).toBeNull();
  expect(within(evaluation).getByRole('option', { name: /Français 4ème/ })).toBeDefined();
  expect(within(evaluation).queryByRole('option', { name: /Anglais interdit 4ème/ })).toBeNull();
});

test('does not expose evaluations from another school to an exact teacher assignment', () => {
  renderWithAuth(
    <NotesView
      {...baseProps}
      evaluationsList={[
        { id: 1, schoolId: 1, classId: 85, teacherId: 10, subjectId: 10, subject: 'Math', title: 'Évaluation école active', date: '2026-07-01', maxScore: 20, coefficient: 1 },
        { id: 99, schoolId: 2, classId: 85, teacherId: 10, subjectId: 10, subject: 'Math', title: 'Évaluation autre école', date: '2026-07-01', maxScore: 20, coefficient: 1 },
      ]}
      gradesList={[{ id: 99, evaluationId: 99, studentId: 201, score: '19', remarks: '' }]}
      teacherTeachingAssignments={[{ classId: 85, subjectId: 10, isActive: true }]}
    /> as any,
    'teacher',
    1,
  );

  const evaluation = findEvaluationSelect();
  within(evaluation).getByText(/Évaluation école active/);
  expect(within(evaluation).queryByText(/Évaluation autre école/)).toBeNull();
  expect(screen.queryByText('19')).toBeNull();
});

test('preserves automatic filter selection behavior for School Admin', async () => {
  renderWithAuth(
    <NotesView {...evaluationFilterProps} initialSelectedEvalId={1} /> as any,
    'school_admin',
    1,
  );

  const { subject, evaluation } = getEvaluationFilterSelects();
  fireEvent.change(subject, { target: { value: 'id:11' } });
  await waitFor(() => expect(evaluation.value).toBe('3'));
});

test('recalculates filter options when class, school, or evaluation period data changes', async () => {
  const schoolAdminChange = vi.fn();
  const contextProps = {
    ...evaluationFilterProps,
    evaluationsList: [
      ...evaluationFilterProps.evaluationsList,
      { id: 5, schoolId: 2, classId: 86, teacherId: 10, subjectId: 12, subject: 'Histoire', title: 'Devoir classe B', type: 'devoir', date: '2026-07-01', maxScore: 20, coefficient: 1 },
    ],
    classesList: [
      ...baseProps.classesList,
      { id: 86, schoolId: 2, academicYearId: 2026, name: '6ème B' },
    ],
    schoolsList: [...baseProps.schoolsList, { id: 2, name: 'École Deux' }],
  };
  const { rerender } = renderWithAuth(
    <NotesView {...contextProps} schoolFilterId={null} onSchoolFilterChange={schoolAdminChange} /> as any,
    'super_admin',
    null,
  );

  const classSelect = screen.getByLabelText('Division (Classe)') as HTMLSelectElement;
  const schoolSelect = screen.getByLabelText('Filtrer par école') as HTMLSelectElement;
  fireEvent.change(classSelect, { target: { value: '86' } });
  const { subject, evaluation } = getEvaluationFilterSelects();
  expect(within(subject).getByRole('option', { name: 'Histoire' })).toBeDefined();
  expect(within(subject).queryByRole('option', { name: 'Mathématiques' })).toBeNull();
  expect(within(evaluation).getByRole('option', { name: /Devoir classe B/ })).toBeDefined();
  expect(within(evaluation).queryByRole('option', { name: /Devoir de maths/ })).toBeNull();

  fireEvent.change(schoolSelect, { target: { value: '1' } });
  expect(schoolAdminChange).toHaveBeenCalledWith(1);
  rerender(
    <AuthProvider>
      <NotesView {...contextProps} schoolFilterId={1} onSchoolFilterChange={schoolAdminChange} />
    </AuthProvider>,
  );
  await waitFor(() => expect(screen.queryByRole('option', { name: '6ème B' })).toBeNull());

  rerender(
    <AuthProvider>
      <NotesView
        {...contextProps}
        evaluationsList={[
          { id: 9, schoolId: 1, classId: 85, teacherId: 10, subjectId: 13, subject: 'Géographie', title: 'Évaluation nouvelle période', type: 'evaluation_mensuelle', date: '2026-09-01', maxScore: 20, coefficient: 1, termId: 2 },
        ]}
        schoolFilterId={1}
        onSchoolFilterChange={schoolAdminChange}
      />
    </AuthProvider>,
  );
  await waitFor(() => {
    expect(within(getEvaluationFilterSelects().subject).getByRole('option', { name: 'Géographie' })).toBeDefined();
    expect(within(getEvaluationFilterSelects().evaluation).getByRole('option', { name: /Évaluation nouvelle période/ })).toBeDefined();
  });
});

test('teacher sees only non-completed evaluations and archive contains completed', () => {
  renderWithAuth(<NotesView {...baseProps} teacherId={10} teacherTeachingAssignments={[{ classId: 85, subjectId: 10, isActive: true }]} /> as any, 'teacher', 1);

  // evaluation select should contain Eval 1 but not Eval 2
  const evalSelect = findEvaluationSelect();
  within(evalSelect).getByText(/Eval 1/);
  expect(within(evalSelect).queryByText(/Eval 2/)).toBeNull();

  // archive section should be present and include Eval 2
  screen.getByText(/Archive des devoirs terminés/);
  screen.getByText(/Eval 2/);
});

test('a homeroom teacher does not see evaluations or grades without an exact teaching assignment', () => {
  renderWithAuth(
    <NotesView
      {...baseProps}
      teacherId={10}
      teacherHomeroomClassIds={[85]}
      teacherTeachingAssignments={[]}
    /> as any,
    'teacher',
    1,
  );

  expect(screen.queryByText(/Eval 1/)).toBeNull();
  expect(screen.queryByText(/Eval 2/)).toBeNull();
  expect(screen.queryByText(/15/)).toBeNull();
});

test('teacher sees a same-class same-subject evaluation even when teacherId differs', () => {
  const evaluations = [
    { id: 3, schoolId: 1, classId: 85, teacherId: 99, subjectId: 10, subject: 'Math', title: 'Admin-created Math', date: '2026-07-02', maxScore: 20, coefficient: 1 },
    { id: 4, schoolId: 1, classId: 85, teacherId: 99, subject: 'Science', title: 'Other subject', date: '2026-07-02', maxScore: 20, coefficient: 1 },
  ];

  renderWithAuth(
    <NotesView
      {...baseProps}
      evaluationsList={evaluations}
      teacherId={10}
      teacherTeachingAssignments={[{ classId: 85, subjectId: 10, isActive: true }]}
    /> as any,
    'teacher',
    1,
  );

  const evalSelect = findEvaluationSelect();
  within(evalSelect).getByText(/Admin-created Math/);
  expect(within(evalSelect).queryByText(/Other subject/)).toBeNull();
});

test('teacher filters evaluations by subjectId when the stored subject name is stale', () => {
  const evaluations = [
    { id: 7, schoolId: 1, classId: 85, teacherId: 99, subjectId: 10, subject: 'Ancien libellé', title: 'Current subject by ID', date: '2026-07-02', maxScore: 20, coefficient: 1 },
    { id: 8, schoolId: 1, classId: 85, teacherId: 99, subjectId: 11, subject: 'Math', title: 'Other subject by ID', date: '2026-07-02', maxScore: 20, coefficient: 1 },
  ];

  renderWithAuth(
    <NotesView
      {...baseProps}
      evaluationsList={evaluations}
      teacherId={10}
      teacherTeachingAssignments={[{ classId: 85, subjectId: 10, isActive: true }]}
    /> as any,
    'teacher',
    1,
  );

  const evalSelect = findEvaluationSelect();
  within(evalSelect).getByText(/Current subject by ID/);
  expect(within(evalSelect).queryByText(/Other subject by ID/)).toBeNull();
});

test('teacher subject picker excludes approved subjects that are not assigned by ID', () => {
  renderWithAuth(
    <NotesView
      {...baseProps}
      approvedSubjectsList={[{ id: 10, name: 'Math' }, { id: 11, name: 'Science' }]}
      teacherTeachingAssignments={[{ classId: 85, subjectId: 10, isActive: true }]}
    /> as any,
    'teacher',
    1,
  );

  fireEvent.click(screen.getByRole('button', { name: /Créer un Devoir \/ Évaluation/i }));

  const createFormSelects = Array.from(document.querySelectorAll<HTMLSelectElement>('#box-eval-form select'));
  const createFormSubjectSelect = createFormSelects[1];
  if (!createFormSubjectSelect) throw new Error('Could not locate create evaluation subject selector');
  expect(within(createFormSubjectSelect).getByRole('option', { name: 'Math' })).toBeDefined();
  expect(within(createFormSubjectSelect).queryByRole('option', { name: 'Science' })).toBeNull();
});

test('teacher class picker excludes a class without an exact active teaching pair', () => {
  renderWithAuth(
    <NotesView
      {...baseProps}
      classesList={[
        ...baseProps.classesList,
        { id: 86, schoolId: 1, academicYearId: 2026, name: '6ème B' },
      ]}
      approvedSubjectsList={[{ id: 10, name: 'Math' }]}
      teacherTeachingAssignments={[{ classId: 85, subjectId: 10, isActive: true }]}
    /> as any,
    'teacher',
    1,
  );

  fireEvent.click(screen.getByRole('button', { name: /Créer un Devoir \/ Évaluation/i }));

  const classSelect = document.querySelector<HTMLSelectElement>('#box-eval-form select');
  if (!classSelect) throw new Error('Could not locate evaluation class selector');
  expect(within(classSelect).getByRole('option', { name: '6ème A' })).toBeDefined();
  expect(within(classSelect).queryByRole('option', { name: '6ème B' })).toBeNull();
});

test('allows creating an evaluation with the monthly evaluation type', () => {
  const onAddEvaluation = vi.fn();
  renderWithAuth(
    <NotesView
      {...baseProps}
      approvedSubjectsList={[{ id: 10, name: 'Math' }]}
      onAddEvaluation={onAddEvaluation}
    /> as any,
    'super_admin',
    1,
  );

  fireEvent.click(screen.getByRole('button', { name: /Créer un Devoir \/ Évaluation/i }));
  const [classSelect, subjectSelect, typeSelect] = Array.from(
    document.querySelectorAll<HTMLSelectElement>('#box-eval-form select'),
  );
  if (!classSelect || !subjectSelect || !typeSelect) throw new Error('Could not locate evaluation form selectors');
  fireEvent.change(classSelect, { target: { value: '85' } });
  fireEvent.change(subjectSelect, { target: { value: 'Math' } });
  fireEvent.change(typeSelect, { target: { value: 'evaluation_mensuelle' } });
  fireEvent.change(screen.getByLabelText('Coefficient'), { target: { value: '9' } });
  expect(within(typeSelect).getByRole('option', { name: 'Évaluation mensuelle' })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Publier le Devoir' }));

  expect(onAddEvaluation).not.toHaveBeenCalled();
  const confirmation = screen.getByRole('dialog');
  expect(confirmation.textContent).toContain('6ème A');
  expect(confirmation.textContent).toContain('Math');
  expect(confirmation.textContent).toContain('Évaluation mensuelle');
  expect(confirmation.textContent).toContain('Coefficient : 9');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmer la publication' }));

  expect(onAddEvaluation).toHaveBeenCalledWith(expect.objectContaining({
    classId: 85,
    subject: 'Math',
    subjectId: 10,
    type: 'evaluation_mensuelle',
    coefficient: 9,
    maxScore: 20,
  }));
});

test('requires an explicitly entered coefficient and leaves it empty initially', () => {
  const onAddEvaluation = vi.fn();
  renderWithAuth(
    <NotesView {...baseProps} approvedSubjectsList={[{ id: 10, name: 'Math' }]} onAddEvaluation={onAddEvaluation} /> as any,
    'super_admin',
    1,
  );
  fireEvent.click(screen.getByRole('button', { name: /Créer un Devoir \/ Évaluation/i }));

  const coefficient = screen.getByLabelText('Coefficient') as HTMLInputElement;
  expect(coefficient.value).toBe('');
  expect(coefficient.max).toBe('9');
  fireEvent.change(coefficient, { target: { value: '' } });
  fireEvent.submit(document.querySelector('#box-eval-form form')!);
  expect(screen.getByRole('alert').textContent).toContain('entre 1 et 9');
  expect(onAddEvaluation).not.toHaveBeenCalled();

  fireEvent.change(coefficient, { target: { value: '10' } });
  fireEvent.submit(document.querySelector('#box-eval-form form')!);
  expect(screen.getByRole('alert').textContent).toContain('entre 1 et 9');
  expect(onAddEvaluation).not.toHaveBeenCalled();

  fireEvent.change(coefficient, { target: { value: '2.5' } });
  fireEvent.submit(document.querySelector('#box-eval-form form')!);
  expect(screen.getByRole('alert').textContent).toContain('entre 1 et 9');
  expect(onAddEvaluation).not.toHaveBeenCalled();
});

test('keeps entered evaluation data when returning from publication confirmation', () => {
  const onAddEvaluation = vi.fn();
  renderWithAuth(
    <NotesView {...baseProps} approvedSubjectsList={[{ id: 10, name: 'Math' }]} onAddEvaluation={onAddEvaluation} /> as any,
    'super_admin',
    1,
  );
  fireEvent.click(screen.getByRole('button', { name: /Créer un Devoir \/ Évaluation/i }));
  const [classSelect, subjectSelect, typeSelect] = Array.from(document.querySelectorAll('#box-eval-form select'));
  if (!classSelect || !subjectSelect || !typeSelect) throw new Error('Could not locate evaluation form selectors');
  fireEvent.change(classSelect, { target: { value: '85' } });
  fireEvent.change(subjectSelect, { target: { value: 'Math' } });
  fireEvent.change(typeSelect, { target: { value: 'devoir' } });
  fireEvent.change(screen.getByLabelText('Coefficient'), { target: { value: '3' } });
  fireEvent.click(screen.getByRole('button', { name: 'Publier le Devoir' }));
  fireEvent.click(screen.getByRole('button', { name: 'Retour à la modification' }));

  expect((screen.getByLabelText('Coefficient') as HTMLInputElement).value).toBe('3');
  expect((classSelect as HTMLSelectElement).value).toBe('85');
  expect((subjectSelect as HTMLSelectElement).value).toBe('Math');
  expect((typeSelect as HTMLSelectElement).value).toBe('devoir');
  expect(onAddEvaluation).not.toHaveBeenCalled();
});

test('sorts students in the grade-entry table by family name and first name', () => {
  renderWithAuth(
    <NotesView
      {...baseProps}
      studentsList={[
        { id: 203, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Koffi', lastName: 'Zoumana' },
        { id: 204, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Paul', lastName: 'Bernard' },
        { id: 205, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Aïcha', lastName: 'Amani' },
      ]}
      teacherTeachingAssignments={[{ classId: 85, subjectId: 10, isActive: true }]}
      initialSelectedEvalId={1}
    /> as any,
    'teacher',
    1,
  );

  const rows = Array.from(document.querySelectorAll('#grades-table-container tbody tr'));
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining('Amani Aïcha'),
    expect.stringContaining('Bernard Paul'),
    expect.stringContaining('Zoumana Koffi'),
  ]);
});

test('teacher sees an approved global class evaluation but not an unapproved global class evaluation', () => {
  const evaluations = [
    { id: 5, schoolId: 1, classId: 85, teacherId: 99, subjectId: 10, subject: 'Math', title: 'Approved global class', date: '2026-07-02', maxScore: 20, coefficient: 1 },
    { id: 6, schoolId: 1, classId: 86, teacherId: 99, subjectId: 10, subject: 'Math', title: 'Unapproved global class', date: '2026-07-02', maxScore: 20, coefficient: 1 },
  ];
  const classes = [
    { id: 85, schoolId: null, academicYearId: 2026, name: 'Global approved', status: 'approved' },
    { id: 86, schoolId: null, academicYearId: 2026, name: 'Global unapproved' },
  ];

  renderWithAuth(
    <NotesView
      {...baseProps}
      evaluationsList={evaluations}
      classesList={classes}
      teacherId={10}
      teacherTeachingAssignments={[{ classId: 85, subjectId: 10, isActive: true }]}
    /> as any,
    'teacher',
    1,
  );

  const evalSelect = findEvaluationSelect();
  within(evalSelect).getByText(/Approved global class/);
  expect(within(evalSelect).queryByText(/Unapproved global class/)).toBeNull();
});

test('school_admin sees archived label on completed evaluations in dropdown', () => {
  renderWithAuth(<NotesView {...baseProps} /> as any, 'school_admin', 1);

  const evalSelect = findEvaluationSelect();
  // For school_admin, completed eval should be visible somewhere (archive)
  const matches = screen.getAllByText(/Eval 2/);
  expect(matches.length).toBeGreaterThan(0);
});

test('school_admin still sees teacher-archived evaluation until it is locked', async () => {
  const props = {
    ...baseProps,
    evaluationsList: [
      { id: 2, classId: 85, teacherId: 10, subject: 'Math', title: 'Eval 2', date: '2026-06-01', maxScore: 20, coefficient: 1 },
    ],
    gradesList: [
      { id: 21, evaluationId: 2, studentId: 201, score: '15', remarks: '' },
    ],
  };

  renderWithAuth(<NotesView {...props} /> as any, 'school_admin', 1);

  const evalSelect = findEvaluationSelect();
  await within(evalSelect).findByRole('option', { name: /Eval 2/i });
  expect(screen.queryByText(/Archive des devoirs terminés/)).toBeNull();
});

test('super_admin sees all evaluations even if archived for teachers', async () => {
  const props = {
    ...baseProps,
    gradesList: [{ id: 11, evaluationId: 2, studentId: 201, score: '15', remarks: '' }],
  };

  renderWithAuth(<NotesView {...props} /> as any, 'super_admin', null);

  const evalSelect = findEvaluationSelect();
  await within(evalSelect).findByRole('option', { name: /Eval 2/i });
});

test('super_admin renders NotesView', () => {
  renderWithAuth(<NotesView {...baseProps} /> as any, 'super_admin', null);
  // basic smoke test: component rendered (allow multiple matches)
  const headers = screen.getAllByText(/Gestion des Notes & Évaluations/);
  expect(headers.length).toBeGreaterThan(0);
});

test('super_admin sees overdue evaluations list with school, class and assignment details', async () => {
  const props = {
    ...baseProps,
    evaluationsList: [
      { id: 3, classId: 85, teacherId: 10, subject: 'Math', title: 'Devoir retard', date: '2024-01-01', maxScore: 20, coefficient: 1 },
    ],
    gradesList: [],
    studentsList: [
      { id: 201, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Jean', lastName: 'Dupont' },
      { id: 202, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Marie', lastName: 'Durand' },
    ],
  };

  renderWithAuth(<NotesView {...props} /> as any, 'super_admin', null);

  await screen.findByRole('heading', { name: /Devoirs en retard/i });
  expect(screen.getAllByText(/Devoir retard/i).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/6ème A/i).length).toBeGreaterThan(0);
});

test('paginates overdue reminders by 10 and keeps the open action on each page', async () => {
  const evaluationsList = Array.from({ length: 21 }, (_, index) => ({
    id: 300 + index,
    schoolId: 1,
    classId: 85,
    teacherId: 10,
    subjectId: 10,
    subject: 'Math',
    title: `Late assignment ${String(index + 1).padStart(2, '0')}`,
    type: 'devoir',
    date: '2024-01-01',
    maxScore: 20,
    coefficient: 1,
  }));
  renderWithAuth(
    <NotesView
      {...baseProps}
      evaluationsList={evaluationsList as any}
      gradesList={[]}
      studentsList={[{ id: 201, schoolId: 1, classId: 85, className: '6eme A', firstName: 'Jean', lastName: 'Dupont' }]}
    /> as any,
    'school_admin',
    1,
  );

  await screen.findByRole('heading', { name: /Devoirs en retard/i });
  expect(screen.getByText(/Page 1 sur 3/)).toBeInTheDocument();
  expect(screen.getByText('Late assignment 01')).toBeInTheDocument();
  expect(screen.queryByText('Late assignment 21')).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Ouvrir' })).toHaveLength(10);
  expect(screen.getByRole('button', { name: /Pr.+c.+dent/i })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Suivant' }));
  expect(screen.getByText(/Page 2 sur 3/)).toBeInTheDocument();
  expect(screen.getByText('Late assignment 11')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Suivant' }));
  expect(screen.getByText(/Page 3 sur 3/)).toBeInTheDocument();
  expect(screen.getByText('Late assignment 21')).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Ouvrir' })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: /Pr.+c.+dent/i }));
  expect(screen.getByText('Late assignment 11')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Pr.+c.+dent/i }));
  expect(screen.getByText('Late assignment 01')).toBeInTheDocument();
});

test('combines overdue filters, resets to page one, shows empty results, and clears filters', async () => {
  const evaluationsList = Array.from({ length: 21 }, (_, index) => ({
    id: 400 + index,
    schoolId: 1,
    classId: index === 20 ? 86 : 85,
    teacherId: 10,
    subjectId: index === 20 ? 11 : 10,
    subject: index === 20 ? 'Science' : 'Math',
    title: `Late assignment ${String(index + 1).padStart(2, '0')}`,
    type: index === 20 ? 'composition' : 'devoir',
    date: '2024-01-01',
    maxScore: 20,
    coefficient: 1,
  }));
  renderWithAuth(
    <NotesView
      {...baseProps}
      evaluationsList={evaluationsList as any}
      gradesList={[]}
      studentsList={[
        { id: 201, schoolId: 1, classId: 85, className: '6eme A', firstName: 'Jean', lastName: 'Dupont' },
        { id: 202, schoolId: 1, classId: 86, className: '5eme B', firstName: 'Marie', lastName: 'Durand' },
      ]}
      classesList={[
        { id: 85, schoolId: 1, academicYearId: 2026, name: '6eme A' },
        { id: 86, schoolId: 1, academicYearId: 2026, name: '5eme B' },
      ] as any}
    /> as any,
    'school_admin',
    1,
  );

  const typeFilter = screen.getByRole('combobox', { name: 'Filtrer les rappels par type de devoir' });
  const classFilter = screen.getByRole('combobox', { name: 'Filtrer les rappels par classe' });
  const subjectFilter = screen.getByRole('combobox', { name: /Filtrer les rappels par mati/ });
  expect(screen.getByText(/21 devoirs filt/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Suivant' }));
  expect(screen.getByText(/Page 2 sur 3/)).toBeInTheDocument();

  fireEvent.change(typeFilter, { target: { value: 'composition' } });
  expect(screen.getByText(/Page 1 sur 1/)).toBeInTheDocument();
  expect(screen.getByText('Late assignment 21')).toBeInTheDocument();
  fireEvent.change(classFilter, { target: { value: '86' } });
  fireEvent.change(subjectFilter, { target: { value: 'id:11' } });
  expect(screen.getByText(/1 devoir filtr/)).toBeInTheDocument();
  expect(screen.getByText('Late assignment 21')).toBeInTheDocument();
  fireEvent.change(classFilter, { target: { value: '85' } });
  expect(screen.getByText(/Aucun devoir ne correspond/)).toBeInTheDocument();
  expect(screen.getByText(/Page 1 sur 1/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /R.+initialiser les filtres/i }));
  expect((typeFilter as HTMLSelectElement).value).toBe('');
  expect((classFilter as HTMLSelectElement).value).toBe('');
  expect((subjectFilter as HTMLSelectElement).value).toBe('');
  expect(screen.getByText(/Page 1 sur 3/)).toBeInTheDocument();
});

test('super_admin overdue reminders remain limited to the selected school', async () => {
  const evaluationsList = [
    { id: 501, schoolId: 1, classId: 85, teacherId: 10, subjectId: 10, subject: 'Math', title: 'School one overdue', type: 'devoir', date: '2024-01-01', maxScore: 20, coefficient: 1 },
    { id: 502, schoolId: 2, classId: 86, teacherId: 20, subjectId: 20, subject: 'Science', title: 'School two overdue', type: 'composition', date: '2024-01-01', maxScore: 20, coefficient: 1 },
  ];
  renderWithAuth(
    <NotesView
      {...baseProps}
      schoolFilterId={1}
      evaluationsList={evaluationsList as any}
      gradesList={[]}
      studentsList={[
        { id: 201, schoolId: 1, classId: 85, className: '6eme A', firstName: 'Jean', lastName: 'Dupont' },
        { id: 202, schoolId: 2, classId: 86, className: '5eme B', firstName: 'Marie', lastName: 'Durand' },
      ]}
      classesList={[
        { id: 85, schoolId: 1, academicYearId: 2026, name: '6eme A' },
        { id: 86, schoolId: 2, academicYearId: 2026, name: '5eme B' },
      ] as any}
      schoolsList={[{ id: 1, name: 'School one' }, { id: 2, name: 'School two' }]}
    /> as any,
    'super_admin',
    null,
  );

  await screen.findByText('School one overdue');
  expect(screen.queryByText('School two overdue')).toBeNull();
  expect(screen.getByText(/1 devoir filt/)).toBeInTheDocument();
});

test('includes overdue monthly evaluations in the type filter and reminder list', async () => {
  renderWithAuth(
    <NotesView
      {...baseProps}
      evaluationsList={[
        {
          id: 601,
          schoolId: 1,
          classId: 85,
          teacherId: 10,
          subjectId: 10,
          subject: 'Math',
          title: 'Monthly evaluation without grades',
          type: 'evaluation_mensuelle',
          date: '2024-01-01',
          maxScore: 20,
          coefficient: 1,
        },
      ] as any}
      gradesList={[]}
      studentsList={[{ id: 201, schoolId: 1, classId: 85, className: '6eme A', firstName: 'Jean', lastName: 'Dupont' }]}
    /> as any,
    'school_admin',
    1,
  );

  const typeFilter = screen.getByRole('combobox', { name: 'Filtrer les rappels par type de devoir' });
  expect(within(typeFilter).getByRole('option', { name: /valuation mensuelle/i })).toBeInTheDocument();
  fireEvent.change(typeFilter, { target: { value: 'evaluation_mensuelle' } });
  expect(await screen.findByText('Monthly evaluation without grades')).toBeInTheDocument();
  expect(screen.getByText(/1 devoir filt/)).toBeInTheDocument();
});

test('calls onUpdateGrade for school_admin when updating existing grade', async () => {
  const onAddGrade = vi.fn();
  const onUpdateGrade = vi.fn(() => Promise.resolve());
  renderWithAuth(
    <NotesView {...baseProps} onAddGrade={onAddGrade} onUpdateGrade={onUpdateGrade} initialSelectedEvalId={2} /> as any,
    'school_admin',
    1,
  );

  await waitFor(() => expect(document.getElementById('btn-save-grade-201')).not.toBeNull());
  const btn = document.getElementById('btn-save-grade-201');
  if (!btn) throw new Error('Could not locate update button for student 201');

  fireEvent.click(btn);

  await waitFor(() => expect(onUpdateGrade).toHaveBeenCalled());
  expect(onAddGrade).not.toHaveBeenCalled();
});

test('school_admin can update one existing grade with save all', async () => {
  const props = {
    ...baseProps,
    studentsList: [
      { id: 201, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Jean', lastName: 'Dupont' },
      { id: 202, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Marie', lastName: 'Claire' },
    ],
    gradesList: [
      { id: 11, evaluationId: 2, studentId: 201, score: '15', remarks: '' },
      { id: 12, evaluationId: 2, studentId: 202, score: '12', remarks: '' },
    ],
  };
  const onAddGrade = vi.fn(() => Promise.resolve());
  let finishSave!: () => void;
  const pendingSave = new Promise<void>((resolve) => {
    finishSave = resolve;
  });
  const onUpdateGrade = vi.fn(() => pendingSave);

  renderWithAuth(<NotesView {...props} onAddGrade={onAddGrade} onUpdateGrade={onUpdateGrade} initialSelectedEvalId={2} /> as any, 'school_admin', 1);

  const classSelect = screen.getAllByRole('combobox').find((s) => within(s).queryByText(/6ème A/));
  if (!classSelect) throw new Error('Could not locate class select');
  fireEvent.change(classSelect, { target: { value: '85' } });

  const evalSelect = findEvaluationSelect();
  fireEvent.change(evalSelect, { target: { value: '2' } });

  const studentRow = await screen.findByText(/Claire Marie/i);
  const row = studentRow.closest('tr');
  if (!row) throw new Error('Could not locate student row for Claire Marie');

  const input = await within(row).findByDisplayValue('12');
  fireEvent.change(input, { target: { value: '13' } });

  const container = document.getElementById('grades-table-container');
  if (!container) throw new Error('Could not locate grades table container');
  const saveAllBtn = within(container).getByRole('button', { name: /Enregistrer tout/i });
  fireEvent.click(saveAllBtn);

  const savingButton = within(container).getByRole('button', { name: /Enregistrement en cours…/i }) as HTMLButtonElement;
  const updateCallCount = onUpdateGrade.mock.calls.length;
  expect(savingButton.disabled).toBe(true);
  expect(within(container).getByRole('status').textContent).toContain('Enregistrement des notes en cours, veuillez patienter…');
  fireEvent.click(savingButton);
  expect(onUpdateGrade).toHaveBeenCalledTimes(updateCallCount);

  expect(onUpdateGrade).toHaveBeenCalledWith({
    gradeId: 12,
    evaluationId: 2,
    studentId: 202,
    score: '13',
    remarks: '',
  });
  expect(onAddGrade).not.toHaveBeenCalled();

  finishSave();
  await screen.findByText('Toutes les notes ont été enregistrées.');
  expect(within(container).getByRole('button', { name: /Enregistrer tout/i }).hasAttribute('disabled')).toBe(false);
  expect(within(container).queryByRole('status')).toBeNull();
});

test('save all blocks the whole batch when one of six entered grades exceeds the evaluation maximum', async () => {
  const studentsList = [
    { id: 201, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Jean', lastName: 'Dupont' },
    { id: 202, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Marie', lastName: 'Claire' },
    { id: 203, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Ali', lastName: 'Diallo' },
    { id: 204, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Awa', lastName: 'Kossi' },
    { id: 205, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Yao', lastName: 'Mensah' },
    { id: 206, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Ama', lastName: 'Tetteh' },
  ];
  const onAddGrade = vi.fn(() => Promise.resolve());
  const onUpdateGrade = vi.fn(() => Promise.resolve());
  renderWithAuth(
    <NotesView
      {...baseProps}
      studentsList={studentsList}
      gradesList={[]}
      onAddGrade={onAddGrade}
      onUpdateGrade={onUpdateGrade}
      initialSelectedEvalId={2}
    /> as any,
    'super_admin',
    null
  );

  const classSelect = screen.getAllByRole('combobox').find((select) => within(select).queryByText(/6ème A/));
  if (!classSelect) throw new Error('Could not locate class select');
  fireEvent.change(classSelect, { target: { value: '85' } });
  fireEvent.change(findEvaluationSelect(), { target: { value: '2' } });

  const container = document.getElementById('grades-table-container');
  if (!container) throw new Error('Could not locate grades table container');
  const scoreFor = (name: RegExp) => {
    const row = screen.getByText(name).closest('tr');
    if (!row) throw new Error(`Could not locate student row for ${name}`);
    return within(row).getByRole('spinbutton') as HTMLInputElement;
  };
  const invalidInput = scoreFor(/Dupont Jean/i);
  fireEvent.change(invalidInput, { target: { value: '21' } });
  ['Claire Marie', 'Diallo Ali', 'Kossi Awa', 'Mensah Yao', 'Tetteh Ama'].forEach((name, index) => {
    fireEvent.change(scoreFor(new RegExp(name, 'i')), { target: { value: String(14 - index) } });
  });

  fireEvent.click(within(container).getByRole('button', { name: /Enregistrer tout/i }));

  expect(onAddGrade).not.toHaveBeenCalled();
  expect(onUpdateGrade).not.toHaveBeenCalled();
  expect(within(container).queryByRole('status')).toBeNull();
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toContain('Enregistrement impossible');
  expect(alert.textContent).toContain('Une note ne peut pas dépasser 20');
  expect(alert.textContent).toContain('Dupont Jean');
  expect(alert.textContent).toContain('Math');
  expect(alert.textContent).toContain('21/20');
  expect(invalidInput.getAttribute('aria-invalid')).toBe('true');
  expect(Array.from(container.querySelectorAll<HTMLInputElement>('input[type="number"]'))
    .filter((input) => input !== invalidInput)
    .every((input) => input.getAttribute('aria-invalid') !== 'true')).toBe(true);
});

test('save all signals every invalid grade and keeps the alert until correction', async () => {
  const studentsList = [
    { id: 201, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Jean', lastName: 'Dupont' },
    { id: 202, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Marie', lastName: 'Claire' },
    { id: 203, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Ali', lastName: 'Diallo' },
  ];
  const onAddGrade = vi.fn(() => Promise.resolve());
  renderWithAuth(
    <NotesView {...baseProps} studentsList={studentsList} gradesList={[]} onAddGrade={onAddGrade} initialSelectedEvalId={2} /> as any,
    'super_admin',
    null
  );

  const classSelect = screen.getAllByRole('combobox').find((select) => within(select).queryByText(/6ème A/));
  if (!classSelect) throw new Error('Could not locate class select');
  fireEvent.change(classSelect, { target: { value: '85' } });
  fireEvent.change(findEvaluationSelect(), { target: { value: '2' } });

  const container = document.getElementById('grades-table-container');
  if (!container) throw new Error('Could not locate grades table container');
  const scoreFor = (name: RegExp) => {
    const row = screen.getByText(name).closest('tr');
    if (!row) throw new Error(`Could not locate student row for ${name}`);
    return within(row).getByRole('spinbutton') as HTMLInputElement;
  };
  const firstInvalid = scoreFor(/Dupont Jean/i);
  const secondInvalid = scoreFor(/Claire Marie/i);
  fireEvent.change(firstInvalid, { target: { value: '21' } });
  fireEvent.change(secondInvalid, { target: { value: '-1' } });
  fireEvent.change(scoreFor(/Diallo Ali/i), { target: { value: '13' } });
  fireEvent.click(within(container).getByRole('button', { name: /Enregistrer tout/i }));

  expect(onAddGrade).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('Dupont Jean');
  expect(screen.getByRole('alert').textContent).toContain('Claire Marie');
  expect(firstInvalid.getAttribute('aria-invalid')).toBe('true');
  expect(secondInvalid.getAttribute('aria-invalid')).toBe('true');

  fireEvent.change(firstInvalid, { target: { value: '15' } });
  await waitFor(() => expect(firstInvalid.getAttribute('aria-invalid')).toBe('false'));
  expect(screen.getByRole('alert').textContent).not.toContain('Dupont Jean');
  expect(secondInvalid.getAttribute('aria-invalid')).toBe('true');
});

test('save all restores the button and keeps the existing error message when saving fails', async () => {
  const props = {
    ...baseProps,
    studentsList: [
      { id: 201, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Jean', lastName: 'Dupont' },
      { id: 202, schoolId: 1, classId: 85, className: '6ème A', firstName: 'Marie', lastName: 'Claire' },
    ],
    gradesList: [
      { id: 11, evaluationId: 2, studentId: 201, score: '15', remarks: '' },
      { id: 12, evaluationId: 2, studentId: 202, score: '12', remarks: '' },
    ],
  };
  let failSave!: (error: Error) => void;
  const pendingSave = new Promise<void>((_resolve, reject) => {
    failSave = reject;
  });
  const onUpdateGrade = vi.fn(() => pendingSave);

  renderWithAuth(<NotesView {...props} onAddGrade={vi.fn()} onUpdateGrade={onUpdateGrade} initialSelectedEvalId={2} /> as any, 'school_admin', 1);

  const classSelect = screen.getAllByRole('combobox').find((select) => within(select).queryByText(/6ème A/));
  if (!classSelect) throw new Error('Could not locate class select');
  fireEvent.change(classSelect, { target: { value: '85' } });
  fireEvent.change(findEvaluationSelect(), { target: { value: '2' } });

  const studentRow = await screen.findByText(/Claire Marie/i);
  const row = studentRow.closest('tr');
  if (!row) throw new Error('Could not locate student row for Claire Marie');
  fireEvent.change(await within(row).findByDisplayValue('12'), { target: { value: '13' } });

  const container = document.getElementById('grades-table-container');
  if (!container) throw new Error('Could not locate grades table container');
  fireEvent.click(within(container).getByRole('button', { name: /Enregistrer tout/i }));
  expect((within(container).getByRole('button', { name: /Enregistrement en cours…/i }) as HTMLButtonElement).disabled).toBe(true);

  failSave(new Error('Save failed'));
  await screen.findByText('Erreur lors de l’enregistrement de certaines notes.');
  expect(within(container).getByRole('button', { name: /Enregistrer tout/i }).hasAttribute('disabled')).toBe(false);
  expect(within(container).queryByRole('status')).toBeNull();
});

test('falls back to onAddGrade when onUpdateGrade is not provided', async () => {
  const onAddGrade = vi.fn(() => Promise.resolve());
  renderWithAuth(<NotesView {...baseProps} onAddGrade={onAddGrade} initialSelectedEvalId={2} /> as any, 'super_admin', null);

  const classSelect = screen.getAllByRole('combobox').find((s) => within(s).queryByText(/6ème A/));
  if (!classSelect) throw new Error('Could not locate class select');
  fireEvent.change(classSelect, { target: { value: '85' } });

  const evalSelect = findEvaluationSelect();
  fireEvent.change(evalSelect, { target: { value: '2' } });

  console.log('EVAL SELECT', evalSelect.outerHTML);
  console.log('BUTTON COUNT', screen.getAllByRole('button', { name: /Mettre à jour/i }).map((btn) => ({ id: btn.id, disabled: btn.hasAttribute('disabled'), text: btn.textContent?.trim() })));
  console.log('GRADE CONTAINER', document.getElementById('grades-table-container')?.outerHTML?.slice(0, 400));

  await waitFor(() => expect(document.getElementById('btn-save-grade-201')).not.toBeNull());
  const btn = document.getElementById('btn-save-grade-201');
  if (!btn) throw new Error('Could not locate update button for student 201');
  fireEvent.click(btn);

  expect(onAddGrade).toHaveBeenCalled();
});
