// @vitest-environment jsdom
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AuthProvider } from '../contexts/AuthContext.tsx';
import AdminModal from './AdminModal';
import AdminView from './AdminView';
import type { Teacher } from '../types.ts';

const schools = [
  { id: 1, name: 'École A', address: '', phone: '' },
  { id: 2, name: 'École B', address: '', phone: '' },
];
const sharedClass = { id: 70, name: 'Classe partagée', schoolId: null, academicYearId: 10, status: 'approved' };
const sameNameDifferentIdClass = { id: 71, name: 'Classe partagée', schoolId: 2, academicYearId: 10, status: 'approved' };
const classWithoutTeachers = { id: 72, name: 'Classe sans enseignant', schoolId: 2, academicYearId: 10, status: 'approved' };
const teachers = [
  {
    id: 11,
    userId: 101,
    name: 'Enseignant A',
    email: 'a@example.test',
    schoolId: 1,
    classIds: [70],
    teachingAssignments: [{ id: 1, schoolId: 1, classId: 70, subjectId: 20, isActive: true }],
  },
  {
    id: 22,
    userId: 202,
    name: 'Enseignant B',
    email: 'b@example.test',
    schoolId: 1,
    schoolIds: [1, 2],
    classIds: [70],
    teachingAssignments: [
      { id: 2, schoolId: 1, classId: 70, subjectId: 21, isActive: true },
      { id: 3, schoolId: 2, classId: 70, subjectId: 22, isActive: true },
    ],
  },
  {
    id: 33,
    userId: 303,
    name: 'Enseignant C',
    email: 'c@example.test',
    schoolId: 2,
    teachingAssignments: [{ id: 4, schoolId: 2, classId: 71, subjectId: 23, isActive: true }],
  },
] as Teacher[];

const jsonResponse = (value: unknown) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { 'Content-Type': 'application/json' },
});

function installFetchMock() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/teachers') {
      const schoolId = Number(url.searchParams.get('schoolId'));
      return jsonResponse(teachers.filter((teacher) => (
        teacher.teachingAssignments?.some((assignment) => assignment.schoolId === schoolId)
      )));
    }
    if (url.pathname === '/api/classes') return jsonResponse([sharedClass, sameNameDifferentIdClass, classWithoutTeachers]);
    return jsonResponse([]);
  });
}

function CreationFormHarness({
  userRole,
  initialSchoolId,
  teachersList,
}: {
  userRole: 'super_admin' | 'school_admin';
  initialSchoolId: number;
  teachersList: Teacher[];
}) {
  const [studentForm, setStudentForm] = useState({
    firstName: '',
    lastName: '',
    birthDate: '',
    schoolId: String(initialSchoolId),
    classId: '',
    parentId: '',
    academicYearId: '10',
    teacherIds: [] as number[],
    schoolAdminId: '',
    gender: '',
  });

  return (
    <AuthProvider>
      <output data-testid="selected-teacher-ids">{studentForm.teacherIds.join(',')}</output>
      <AdminModal
        isModalOpen
        onClose={() => undefined}
        activeTab="students"
        handleFormSubmit={() => undefined}
        schoolForm={{ name: '', address: '', phone: '', phoneDigits: '', selectedClassNames: [], subjectNames: '', selectedSubjectNames: [] }}
        setSchoolForm={() => undefined}
        yearForm={{ name: '', isActive: false, schoolId: '' }}
        setYearForm={() => undefined}
        classForm={{ cycle: '', stream: '', section: '', group: '', schoolId: '' }}
        setClassForm={() => undefined}
        teacherForm={{ name: '', email: '', phone: '', specializations: [], schoolId: '', assignedClassIds: [], gender: '' }}
        setTeacherForm={() => undefined}
        parentForm={{ name: '', email: '', phonePrefix: '+228', phone: '', address: '', schoolId: '', studentId: '', gender: '' }}
        setParentForm={() => undefined}
        studentForm={studentForm}
        setStudentForm={setStudentForm}
        studentError={null}
        newParentMode={false}
        setNewParentMode={() => undefined}
        newParentForm={{ name: '', email: '', phonePrefix: '+228', phone: '', address: '', schoolId: String(initialSchoolId), gender: '' }}
        setNewParentForm={() => undefined}
        newTeacherMode={false}
        setNewTeacherMode={() => undefined}
        newTeacherForm={{ name: '', email: '', phone: '', specializations: [], schoolId: String(initialSchoolId), assignedClassIds: [], gender: '' }}
        setNewTeacherForm={() => undefined}
        allowSelectOverflow={false}
        setAllowSelectOverflow={() => undefined}
        sortedParentPhonePrefixes={['+228']}
        teacherSpecializations={[]}
        schoolsList={schools}
        yearsList={[{ id: 10, name: '2026-2027', isActive: true, schoolId: initialSchoolId }]}
        teachersList={teachersList}
        parentsList={[]}
        studentsList={[]}
        availableSchoolAdmins={[]}
        sortedClasses={[sharedClass, sameNameDifferentIdClass, classWithoutTeachers]}
        defaultAcademicYearId={10}
        handleSaveNewParent={() => undefined}
        handleSaveNewTeacher={() => undefined}
        userRole={userRole}
        currentSchoolId={userRole === 'school_admin' ? initialSchoolId : null}
      />
    </AuthProvider>
  );
}

function renderStudentEditor(userRole: 'super_admin' | 'school_admin', fetchSpy?: ReturnType<typeof installFetchMock>) {
  const onUpdateStudent = vi.fn(async () => undefined);
  render(
    <AuthProvider>
      <AdminView
        userRole={userRole}
        schoolsList={schools}
        yearsList={[{ id: 10, name: '2026-2027', isActive: true, schoolId: 2 }]}
        classesList={[sharedClass, sameNameDifferentIdClass, classWithoutTeachers]}
        teachersList={userRole === 'super_admin' ? [teachers[0]] : teachers}
        studentsList={[{
          id: 5,
          firstName: 'Awa',
          lastName: 'Amani',
          birthDate: '2015-04-12',
          schoolId: 2,
          classId: 70,
          className: sharedClass.name,
          parentId: 7,
          parentName: 'Parent B',
          yearId: 10,
        }]}
        parentsList={[{ id: 7, userId: 17, name: 'Parent B', schoolId: 2 }]}
        usersList={[]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={async () => undefined}
        onUpdateStudent={onUpdateStudent}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        currentSchoolId={userRole === 'school_admin' ? 2 : null}
      />
    </AuthProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /Élèves/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));
  const dialog = screen.getByRole('dialog', { name: "Modifier l'élève" });
  return { dialog, onUpdateStudent, fetchSpy };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', {
    value: {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
    },
    configurable: true,
  });
});

describe('student teacher selection by school and class', () => {
  it('scopes creation teachers to the selected school instead of the Super Admin global filter and refreshes teacherIds by class', async () => {
    const fetchSpy = installFetchMock();
    render(
      <CreationFormHarness userRole="super_admin" initialSchoolId={1} teachersList={[teachers[0]]} />,
    );

    const dialog = screen.getByRole('dialog');
    const schoolSelect = Array.from(dialog.querySelectorAll('select')).find((select) => (
      Array.from(select.options).some((option) => option.textContent === 'École B')
    ));
    expect(schoolSelect).toBeTruthy();
    fireEvent.change(schoolSelect!, { target: { value: '2' } });

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/teachers?schoolId=2'),
      expect.any(Object),
    ));
    await waitFor(() => expect(Array.from(dialog.querySelectorAll('select')).some((select) => (
      Array.from(select.options).some((option) => option.value === '70')
    ))).toBe(true));
    const classSelect = Array.from(dialog.querySelectorAll('select')).find((select) => (
      Array.from(select.options).some((option) => option.value === '70')
    ));
    expect(classSelect).toBeTruthy();
    fireEvent.change(classSelect!, { target: { value: '70' } });

    expect(await within(dialog).findByText('Enseignant B')).toBeTruthy();
    expect(within(dialog).queryByText('Enseignant A')).toBeNull();
    expect(screen.getByTestId('selected-teacher-ids').textContent).toBe('22');

    fireEvent.change(classSelect!, { target: { value: '71' } });
    expect(await within(dialog).findByText('Enseignant C')).toBeTruthy();
    expect(within(dialog).queryByText('Enseignant B')).toBeNull();
    expect(screen.getByTestId('selected-teacher-ids').textContent).toBe('33');

    fireEvent.change(classSelect!, { target: { value: '72' } });
    expect(await within(dialog).findByText('Aucun enseignant affecté à cette classe dans cet établissement.')).toBeTruthy();
    expect(screen.getByTestId('selected-teacher-ids').textContent).toBe('');

    fireEvent.change(schoolSelect!, { target: { value: '1' } });
    expect(screen.getByTestId('selected-teacher-ids').textContent).toBe('');
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/teachers?schoolId=1'),
      expect.any(Object),
    ));
    fireEvent.change(classSelect!, { target: { value: '70' } });
    expect(await within(dialog).findByText('Enseignant A')).toBeTruthy();
    expect(screen.getByTestId('selected-teacher-ids').textContent).toBe('11,22');
  });

  it('filters School Admin creation teachers from loaded exact assignments without a Super Admin scope request', async () => {
    const fetchSpy = installFetchMock();
    render(
      <CreationFormHarness userRole="school_admin" initialSchoolId={2} teachersList={teachers} />,
    );

    const dialog = screen.getByRole('dialog');
    const classSelect = Array.from(dialog.querySelectorAll('select')).find((select) => (
      Array.from(select.options).some((option) => option.value === '70')
    ));
    expect(classSelect).toBeTruthy();
    fireEvent.change(classSelect!, { target: { value: '70' } });

    expect(await within(dialog).findByText('Enseignant B')).toBeTruthy();
    expect(within(dialog).queryByText('Enseignant A')).toBeNull();
    expect(screen.getByTestId('selected-teacher-ids').textContent).toBe('22');
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/teachers?schoolId=2'),
      expect.any(Object),
    );
  });

  it('uses the exact school-scoped source when a Super Admin edits a student', async () => {
    const fetchSpy = installFetchMock();
    const { dialog } = renderStudentEditor('super_admin', fetchSpy);

    expect(await within(dialog).findByText('Enseignant B')).toBeTruthy();
    expect(within(dialog).queryByText('Enseignant A')).toBeNull();
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/teachers?schoolId=2'),
      expect.any(Object),
    );
  });

  it('clears stale edit selections on school and class changes and shows only exact assignments', async () => {
    const fetchSpy = installFetchMock();
    const { dialog, onUpdateStudent } = renderStudentEditor('super_admin', fetchSpy);

    const teacherB = await within(dialog).findByRole('checkbox', { name: 'Enseignant B' }) as HTMLInputElement;
    fireEvent.click(teacherB);
    expect(teacherB.checked).toBe(true);

    const classSelect = Array.from(dialog.querySelectorAll('select')).find((select) => (
      Array.from(select.options).some((option) => option.value === '71')
    ));
    expect(classSelect).toBeTruthy();
    fireEvent.change(classSelect!, { target: { value: '71' } });
    const teacherC = await within(dialog).findByRole('checkbox', { name: 'Enseignant C' }) as HTMLInputElement;
    expect(teacherC.checked).toBe(false);
    expect(within(dialog).queryByRole('checkbox', { name: 'Enseignant B' })).toBeNull();

    fireEvent.change(classSelect!, { target: { value: '72' } });
    expect(await within(dialog).findByText('Aucun enseignant assigné à cette classe')).toBeTruthy();

    const schoolSelect = Array.from(dialog.querySelectorAll('select')).find((select) => (
      Array.from(select.options).some((option) => option.textContent === 'École A')
    ));
    expect(schoolSelect).toBeTruthy();
    fireEvent.change(schoolSelect!, { target: { value: '1' } });
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/teachers?schoolId=1'),
      expect.any(Object),
    ));

    fireEvent.change(classSelect!, { target: { value: '70' } });
    const teacherA = await within(dialog).findByRole('checkbox', { name: 'Enseignant A' }) as HTMLInputElement;
    const multiSchoolTeacher = within(dialog).getByRole('checkbox', { name: 'Enseignant B' }) as HTMLInputElement;
    expect(teacherA.checked).toBe(false);
    expect(multiSchoolTeacher.checked).toBe(false);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(onUpdateStudent).toHaveBeenCalledWith(
      5,
      expect.objectContaining({ schoolId: 1, classId: 70, teacherIds: undefined }),
    ));
  });

  it('filters School Admin edit choices by the exact assignment school and class', async () => {
    const fetchSpy = installFetchMock();
    const { dialog } = renderStudentEditor('school_admin', fetchSpy);

    expect(await within(dialog).findByText('Enseignant B')).toBeTruthy();
    expect(within(dialog).queryByText('Enseignant A')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/teachers?schoolId=2'),
      expect.any(Object),
    );
  });
});
