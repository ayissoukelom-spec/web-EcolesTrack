// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../contexts/AuthContext.tsx';
import AdminView from './AdminView';
import AdminModal from './AdminModal';
import type { AcademicYear, Class, Parent, School, Student, Teacher, User } from '../types';
import { readFirstExcelSheetRecords } from '../lib/excelImport';
import { apiFetch } from '../lib/api';
import ExcelJS from 'exceljs';

const renderWithAuth = (ui: React.ReactElement) => render(<AuthProvider>{ui}</AuthProvider>);
const getPrimarySchoolPhoneInput = () => screen.getAllByPlaceholderText('90000000')[0] as HTMLInputElement;

function renderParentDetail(parent: Parent, students: Student[]) {
  renderWithAuth(
    <AdminView
      userRole="super_admin"
      schoolsList={[]}
      yearsList={[]}
      classesList={[]}
      teachersList={[]}
      studentsList={students}
      parentsList={[parent]}
      usersList={[]}
      onAddSchool={async () => ({})}
      onAddYear={() => undefined}
      onAddClass={async () => undefined}
      onAddTeacher={async () => ({})}
      onAddParent={async () => ({})}
      onAddStudent={() => undefined}
      onDeleteClass={() => undefined}
      onDeleteSchool={() => undefined}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: /Parents & Tuteurs/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Voir' }));
  return screen.getByRole('dialog', { name: 'Détails du parent' });
}

describe('AdminView school term cycle availability', () => {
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

    describe('AdminView teacher class representation', () => {
      afterEach(() => {
        cleanup();
      });

      it('shows teaching, homeroom, and administrative class links as distinct categories', () => {
        renderWithAuth(
          <AdminView
            userRole="super_admin"
            schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
            yearsList={[]}
            classesList={[
              { id: 11, schoolId: 1, name: 'Classe enseignée' },
              { id: 12, schoolId: 1, name: 'Classe titulaire' },
              { id: 13, schoolId: 1, name: 'Rattachement général' },
            ] as any}
            teachersList={[{
              id: 1,
              userId: 2,
              name: 'Ada Lovelace',
              email: 'ada@example.test',
              schoolId: 1,
              classIds: [11],
              teachingClassIds: [11],
              homeroomClassIds: [12],
              administrativeClassIds: [13],
              teachingAssignments: [{ id: 1, classId: 11, subjectId: 5, schoolId: 1, isActive: true }],
            }]}
            studentsList={[]}
            parentsList={[]}
            usersList={[]}
            onAddSchool={async () => ({})}
            onAddYear={() => undefined}
            onAddClass={async () => undefined}
            onAddTeacher={async () => ({})}
            onAddParent={async () => ({})}
            onAddStudent={() => undefined}
            onDeleteClass={() => undefined}
            onDeleteSchool={() => undefined}
          />,
        );

        fireEvent.click(screen.getByRole('button', { name: /Enseignants/i }));
        fireEvent.click(screen.getByRole('button', { name: 'Voir' }));

        const dialog = screen.getByRole('dialog', { name: "Détails de l'enseignant" });
        expect(within(dialog).getByText(/Classes d’enseignement:/)).toHaveTextContent('Classe enseignée');
        expect(within(dialog).getByText(/Classes de titulariat:/)).toHaveTextContent('Classe titulaire');
        expect(within(dialog).getByText(/Rattachements administratifs:/)).toHaveTextContent('Rattachement général');
      });

      it('does not fall back to legacy classIds for the teaching class display', () => {
        renderWithAuth(
          <AdminView
            userRole="super_admin"
            schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
            yearsList={[]}
            classesList={[{ id: 11, schoolId: 1, name: 'Ancienne association' }] as any}
            teachersList={[{
              id: 1,
              userId: 2,
              name: 'Ada Lovelace',
              email: 'ada@example.test',
              schoolId: 1,
              classIds: [11],
              teachingClassIds: [],
              homeroomClassIds: [],
              administrativeClassIds: [11],
              teachingAssignments: [],
            }]}
            studentsList={[]}
            parentsList={[]}
            usersList={[]}
            onAddSchool={async () => ({})}
            onAddYear={() => undefined}
            onAddClass={async () => undefined}
            onAddTeacher={async () => ({})}
            onAddParent={async () => ({})}
            onAddStudent={() => undefined}
            onDeleteClass={() => undefined}
            onDeleteSchool={() => undefined}
          />,
        );

        fireEvent.click(screen.getByRole('button', { name: /Enseignants/i }));
        fireEvent.click(screen.getByRole('button', { name: 'Voir' }));

        const dialog = screen.getByRole('dialog', { name: "Détails de l'enseignant" });
        expect(within(dialog).getByText(/Classes d’enseignement:/)).toHaveTextContent('Aucune');
        expect(within(dialog).getByText(/Rattachements administratifs:/)).toHaveTextContent('Ancienne association');
      });
    });
  });

  describe('student birth date editing', () => {
    const renderStudentEditor = (userRole: 'super_admin' | 'school_admin', onUpdateStudent = vi.fn(async () => undefined)) => {
      renderWithAuth(
        <AdminView
          userRole={userRole}
          schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
          yearsList={[{ id: 1, name: '2026-2027', isActive: true, schoolId: 1 }]}
          classesList={[{ id: 11, schoolId: 1, academicYearId: 1, name: 'CM2' }]}
          teachersList={[]}
          studentsList={[{
            id: 5,
            firstName: 'Awa',
            lastName: 'Amani',
            birthDate: '2015-04-12',
            schoolId: 1,
            classId: 11,
            className: 'CM2',
            parentId: 7,
            parentName: 'Parent Amani',
          }]}
          parentsList={[{ id: 7, userId: 17, name: 'Parent Amani', schoolId: 1 }]}
          usersList={[]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onUpdateStudent={onUpdateStudent}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          currentSchoolId={1}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: /Élèves/i }));
      fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));
      return screen.getByRole('dialog', { name: "Modifier l'élève" });
    };

    afterEach(() => {
      cleanup();
    });

    it.each(['super_admin', 'school_admin'] as const)('%s can open the day, month, and year selectors', (userRole) => {
      const dialog = renderStudentEditor(userRole);
      const selectors = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]'));
      expect(selectors).toHaveLength(3);

      for (const selector of selectors) {
        fireEvent.click(selector);
        expect(screen.getByRole('listbox')).toBeInTheDocument();
        fireEvent.click(selector);
        expect(screen.queryByRole('listbox')).toBeNull();
      }

      fireEvent.click(selectors[2]);
      const yearList = screen.getByRole('listbox');
      expect(within(yearList).queryByText(String(new Date().getFullYear()))).toBeNull();
    });

    it.each(['super_admin', 'school_admin'] as const)('%s can dismiss the birth date selector without changing its value', (userRole) => {
      const dialog = renderStudentEditor(userRole);
      const [daySelector, monthSelector, yearSelector] = Array.from(
        dialog.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]'),
      );

      fireEvent.click(daySelector);
      expect(screen.getByRole('listbox')).toBeInTheDocument();
      fireEvent.pointerDown(document.body);
      expect(screen.queryByRole('listbox')).toBeNull();

      fireEvent.click(daySelector);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('listbox')).toBeNull();

      expect(daySelector).toHaveTextContent('12');
      expect(monthSelector).toHaveTextContent('avril');
      expect(yearSelector).toHaveTextContent('2015');
    });

    it('saves a selected birth date for a school admin without changing the school scope', async () => {
      const onUpdateStudent = vi.fn(async () => undefined);
      const dialog = renderStudentEditor('school_admin', onUpdateStudent);
      const [daySelector, monthSelector, yearSelector] = Array.from(
        dialog.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]'),
      );

      fireEvent.click(daySelector);
      fireEvent.click(within(screen.getByRole('listbox')).getByText('22'));
      fireEvent.click(monthSelector);
      fireEvent.click(within(screen.getByRole('listbox')).getByText('septembre'));
      fireEvent.click(yearSelector);
      fireEvent.click(within(screen.getByRole('listbox')).getByText('2014'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));

      await waitFor(() => {
        expect(onUpdateStudent).toHaveBeenCalledWith(5, expect.objectContaining({
          birthDate: '2014-09-22',
          schoolId: 1,
        }));
      });
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('does not label a period available when its cycle is inactive for the school', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      let payload: unknown = [];
      if (url.endsWith('/api/education/cycles')) {
        payload = [
          { id: 1, code: 'college', name: 'Collège' },
          { id: 2, code: 'primaire', name: 'Primaire' },
        ];
      } else if (url.endsWith('/api/schools/1/cycles')) {
        payload = [{ schoolId: 1, cycleId: 1, cycleCode: 'college', isActive: true }];
      } else if (url.endsWith('/api/schools/1/period-type-approvals')) {
        payload = [
          {
            periodType: 'trimester',
            cycleCode: 'college',
            cycleId: 1,
            activeCycleIds: [1],
            cycleActive: true,
            status: 'approved',
            available: true,
          },
          {
            periodType: 'semester',
            cycleCode: 'lycee',
            cycleId: null,
            activeCycleIds: [],
            cycleActive: false,
            status: 'pending',
            available: false,
          },
        ];
      } else if (url.endsWith('/api/education/cycle-period-templates')) {
        payload = [
          { id: 1, cycleId: 1, periodType: 'trimester', name: 'Trimestre 1', orderIndex: 1 },
          { id: 2, cycleId: 2, periodType: 'trimester', name: 'Trimestre 1', orderIndex: 1 },
        ];
      } else if (url.includes('/api/school-terms?academicYearId=1')) {
        payload = [
          { id: 1, name: 'Collège - Trimestre 1', schoolId: null, academicYearId: 1, cycleId: 1, periodType: 'trimester', isActive: true },
          { id: 2, name: 'Primaire - Trimestre 1', schoolId: null, academicYearId: 1, cycleId: 2, periodType: 'trimester', isActive: true },
        ];
      }
      return new Response(JSON.stringify(payload), { status: 200 });
    });

    try {
      renderWithAuth(
        <AdminView
          userRole="school_admin"
          schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
          yearsList={[{ id: 1, name: '2026-2027', isActive: true, schoolId: 1 }]}
          classesList={[]}
          teachersList={[]}
          studentsList={[]}
          parentsList={[]}
          usersList={[]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          currentSchoolId={1}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Années Scolaires/i }));
      const primaryPeriod = await screen.findByText('Primaire - Trimestre 1');
      const collegePeriod = await screen.findByText('Collège - Trimestre 1');

      expect(within(primaryPeriod.closest('li')!).getByText('Cycle inactif')).toBeTruthy();
      expect(within(collegePeriod.closest('li')!).getByText('Type approuvé · classes compatibles')).toBeTruthy();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('AdminView parent detail students', () => {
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

  afterEach(() => {
    cleanup();
  });

  const parent: Parent = {
    id: 21,
    userId: 121,
    name: 'Parent Test',
    email: 'parent@example.test',
  };

  it('continues to show one associated student with their class', () => {
    const dialog = renderParentDetail(parent, [
      { id: 1, parentId: parent.id, firstName: 'Yayra', lastName: 'Edoh', className: '6ème', schoolId: 1, classId: 10 },
    ]);

    expect(within(dialog).getByText('Edoh Yayra (6ème)')).toBeTruthy();
  });

  it('shows every associated student with their own class on separate lines', () => {
    const dialog = renderParentDetail(parent, [
      { id: 1, parentId: parent.id, firstName: 'Yayra', lastName: 'Edoh', className: '6ème', schoolId: 1, classId: 10 },
      { id: 2, parentId: parent.id, firstName: 'Kossi', lastName: 'Afi', className: '5ème', schoolId: 1, classId: 11 },
    ]);

    expect(within(dialog).getByText('Edoh Yayra (6ème)').tagName).toBe('LI');
    expect(within(dialog).getByText('Afi Kossi (5ème)').tagName).toBe('LI');
  });

  it('does not show a student associated with another parent', () => {
    const dialog = renderParentDetail(parent, [
      { id: 1, parentId: parent.id, firstName: 'Yayra', lastName: 'Edoh', className: '6ème', schoolId: 1, classId: 10 },
      { id: 2, parentId: 22, firstName: 'Kossi', lastName: 'Afi', className: '5ème', schoolId: 1, classId: 11 },
    ]);

    expect(within(dialog).getByText('Edoh Yayra (6ème)')).toBeTruthy();
    expect(within(dialog).queryByText('Afi Kossi (5ème)')).toBeNull();
  });

  it('shows an explicit message when no student is associated', () => {
    const dialog = renderParentDetail({
      ...parent,
      studentFirstName: 'Ancien',
      studentLastName: 'Lien',
    }, []);

    expect(within(dialog).getByText('Aucun élève associé')).toBeTruthy();
    expect(within(dialog).queryByText('Lien Ancien')).toBeNull();
  });

  it('uses a clear fallback when an associated student has no class', () => {
    const dialog = renderParentDetail(parent, [
      { id: 1, parentId: parent.id, firstName: 'Yayra', lastName: 'Edoh', className: '', schoolId: 1, classId: null },
    ]);

    expect(within(dialog).getByText('Edoh Yayra (Classe non renseignée)')).toBeTruthy();
  });
});

describe('AdminView school deletion confirmation', () => {
  const onDeleteSchool = vi.fn();

  beforeEach(() => {
    onDeleteSchool.mockReset();
    Object.defineProperty(window, 'localStorage', {
      value: {
        getItem: vi.fn(() => null),
        setItem: vi.fn(),
        removeItem: vi.fn(),
        clear: vi.fn(),
      },
      configurable: true,
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('[]', { status: 200 }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const renderSchoolList = () => renderWithAuth(
    <AdminView
      userRole="super_admin"
      schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
      yearsList={[]}
      classesList={[]}
      teachersList={[]}
      studentsList={[]}
      parentsList={[]}
      usersList={[]}
      onAddSchool={async () => ({})}
      onAddYear={() => undefined}
      onAddClass={async () => undefined}
      onAddTeacher={async () => ({})}
      onAddParent={async () => ({})}
      onAddStudent={() => undefined}
      onDeleteClass={() => undefined}
      onDeleteSchool={onDeleteSchool}
    />,
  );

  it('opens a named confirmation dialog and cancellation does not request deletion', () => {
    renderSchoolList();

    fireEvent.click(screen.getByRole('button', { name: 'Supprimer École du Lac' }));

    expect(screen.getByRole('dialog', { name: 'Confirmation de suppression de l’école' })).toBeTruthy();
    expect(screen.getByText(/« École du Lac »/)).toBeTruthy();
    const passwordInput = screen.getByLabelText('Mot de passe du compte') as HTMLInputElement;
    expect(passwordInput.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Afficher le mot de passe' }));
    expect(passwordInput.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Masquer le mot de passe' }));
    expect(passwordInput.type).toBe('password');

    fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));

    expect(screen.queryByRole('dialog', { name: 'Confirmation de suppression de l’école' })).toBeNull();
    expect(onDeleteSchool).not.toHaveBeenCalled();
  });

  it('submits the password to the delete handler and displays server errors', async () => {
    onDeleteSchool.mockRejectedValueOnce(new Error('Mot de passe incorrect.'));
    renderSchoolList();

    fireEvent.click(screen.getByRole('button', { name: 'Supprimer École du Lac' }));
    fireEvent.change(screen.getByLabelText('Mot de passe du compte'), { target: { value: 'test-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmer la suppression' }));

    await waitFor(() => expect(onDeleteSchool).toHaveBeenCalledWith(1, 'test-password'));
    expect(await screen.findByText('Mot de passe incorrect.')).toBeTruthy();
    expect(screen.getByText('Configuration locale indisponible; envoi désactivé.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirmer la suppression' })).toBeEnabled();
  });

  it('disables confirmation during the delete request and closes after success', async () => {
    let resolveDelete: (() => void) | undefined;
    onDeleteSchool.mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveDelete = resolve;
    }));
    renderSchoolList();

    fireEvent.click(screen.getByRole('button', { name: 'Supprimer École du Lac' }));
    fireEvent.change(screen.getByLabelText('Mot de passe du compte'), { target: { value: 'test-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmer la suppression' }));

    expect(await screen.findByRole('button', { name: 'Suppression...' })).toBeDisabled();
    resolveDelete?.();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Confirmation de suppression de l’école' })).toBeNull());
  });
});

describe('student creation academic-year consistency', () => {
  const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
  const classes: Class[] = [
    { id: 10, name: 'CM1', schoolId: 1, academicYearId: 1 },
    { id: 20, name: 'CM2', schoolId: 1, academicYearId: 2 },
  ];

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
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('[]', { status: 200 }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const openStudentCreation = (yearsList: AcademicYear[], onAddStudent = vi.fn(async () => undefined)) => {
    renderWithAuth(
      <AdminView
        userRole="school_admin"
        schoolsList={schools}
        yearsList={yearsList}
        classesList={classes}
        teachersList={[]}
        studentsList={[]}
        parentsList={[]}
        usersList={[]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={onAddStudent}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        currentSchoolId={1}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Élèves' }));
    fireEvent.click(screen.getByRole('button', { name: 'Créer un élève' }));
    return onAddStudent;
  };

  it('uses the unique global active year by default, then submits the selected class year', async () => {
    const onAddStudent = openStudentCreation([
      { id: 1, name: '2024-2025', isActive: false, schoolId: 1 },
      { id: 2, name: '2025-2026', isActive: true, schoolId: null },
    ]);
    const dialog = screen.getByRole('dialog');

    expect(within(dialog).getByText('2025-2026')).toBeInTheDocument();

    const classSelect = within(dialog).getAllByRole('combobox').find((element): element is HTMLSelectElement =>
      element instanceof HTMLSelectElement
      && Array.from(element.options).some((option) => option.value === '10'),
    ) as HTMLSelectElement;
    fireEvent.change(classSelect, { target: { value: '10' } });
    expect(within(dialog).getByText('2024-2025')).toBeInTheDocument();
    fireEvent.change(classSelect, { target: { value: '20' } });
    expect(within(dialog).getByText('2025-2026')).toBeInTheDocument();
    fireEvent.change(classSelect, { target: { value: '10' } });
    expect(within(dialog).getByText('2024-2025')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('ABALO'), { target: { value: 'AMANI' } });
    fireEvent.change(screen.getByPlaceholderText('Koffi'), { target: { value: 'Awa' } });
    const genderSelect = within(dialog).getAllByRole('combobox').find((element): element is HTMLSelectElement =>
      element instanceof HTMLSelectElement
      && Array.from(element.options).some((option) => option.value === 'F'),
    ) as HTMLSelectElement;
    fireEvent.change(genderSelect, { target: { value: 'F' } });
    fireEvent.submit(dialog.querySelector('form')!);

    await waitFor(() => expect(onAddStudent).toHaveBeenCalledWith(expect.objectContaining({
      classId: 10,
      academicYearId: 1,
    })));
  });

  it('does not choose an arbitrary year when multiple global years are active', () => {
    openStudentCreation([
      { id: 1, name: '2024-2025', isActive: true, schoolId: null },
      { id: 2, name: '2025-2026', isActive: true, schoolId: null },
    ]);
    const dialog = screen.getByRole('dialog');

    expect(within(dialog).getByText('Déterminée par la classe sélectionnée')).toBeInTheDocument();

    const classSelect = within(dialog).getAllByRole('combobox').find((element): element is HTMLSelectElement =>
      element instanceof HTMLSelectElement
      && Array.from(element.options).some((option) => option.value === '20'),
    ) as HTMLSelectElement;
    fireEvent.change(classSelect, { target: { value: '20' } });
    expect(within(dialog).getByText('2025-2026')).toBeInTheDocument();
  });
});

describe('school-admin account academic year optionality', () => {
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
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('[]', { status: 200 }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('allows editing a school_admin account with no year and omits the absent field', async () => {
    const onUpdateUser = vi.fn(async (_userId: number, _payload: Record<string, unknown>) => undefined);
    const schoolAdmin = {
      id: 20,
      uid: 'school-admin-without-year',
      email: 'admin@example.test',
      name: 'École Admin',
      role: 'school_admin',
      schoolId: 1,
      functions: [{ role: 'school_admin', schoolId: 1 }],
    } as User;

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
        yearsList={[{ id: 1, name: '2025-2026', isActive: true, schoolId: 1 }]}
        classesList={[]}
        teachersList={[]}
        studentsList={[]}
        parentsList={[]}
        usersList={[schoolAdmin]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onUpdateUser={onUpdateUser}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Comptes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));
    const dialog = screen.getByRole('dialog');
    const yearSelect = within(dialog).getAllByRole('combobox').find((element): element is HTMLSelectElement =>
      element instanceof HTMLSelectElement
      && Array.from(element.options).some((option) => option.textContent === '2025-2026'),
    );
    expect(yearSelect).toBeDefined();
    expect(yearSelect?.value).toBe('');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(onUpdateUser).toHaveBeenCalledTimes(1));
    expect(onUpdateUser.mock.calls[0][1]).not.toHaveProperty('academicYearId');
    expect(onUpdateUser.mock.calls[0][1]).toHaveProperty('profileScope', { role: 'school_admin', schoolId: 1 });
  });
});

describe('AdminView create-user teacher form', () => {
  afterEach(() => {
    cleanup();
  });

  describe('AdminView disabled account lifecycle', () => {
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

    afterEach(() => {
      cleanup();
      vi.restoreAllMocks();
    });

    it('shows local function state and uses the exact membership routes to deactivate or reactivate', async () => {
      const targetUser: User = {
        id: 42,
        uid: 'target-parent',
        email: 'parent@example.test',
        name: 'Parent Forty-Two',
        role: 'parent',
        schoolId: 7,
        isDeleted: false,
      };
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        if (String(input).endsWith('/api/admin/users/42/functions')) {
          return new Response(JSON.stringify([
            { id: 901, schoolId: 7, role: 'parent', isActive: true },
            { id: 902, schoolId: 7, role: 'teacher', isActive: false },
          ]), { status: 200 });
        }
        return new Response('[]', { status: 200 });
      });

      renderWithAuth(
        <AdminView
          userRole="super_admin"
          schoolsList={[{ id: 7, name: 'École de Test', address: '', phone: '' }]}
          yearsList={[]}
          classesList={[]}
          teachersList={[]}
          studentsList={[]}
          parentsList={[]}
          usersList={[targetUser]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Comptes' }));
      fireEvent.click(screen.getByRole('button', { name: 'Gérer les fonctions' }));

      expect(await screen.findByText('Fonction active')).toBeTruthy();
      expect(screen.getByText('Fonction désactivée')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Désactiver la fonction' }));
      await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/admin/users/42/functions/901'),
        expect.objectContaining({ method: 'DELETE' }),
      ));

      fireEvent.click(screen.getByRole('button', { name: 'Réactiver la fonction' }));
      await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/admin/users/42/functions'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ schoolId: 7, role: 'teacher' }),
        }),
      ));
    });

    it.each(['teacher', 'parent'] as const)('moves the same %s account between active and disabled views', async (role) => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('[]', { status: 200 }));
      const activeTeacher: User = {
        id: 11,
        uid: 'active-teacher',
        email: 'active@example.test',
        name: 'Teacher Eleven',
        firstNames: 'Aïcha',
        lastName: 'Kossi',
        role,
        schoolId: 7,
        isDeleted: false,
      };
      const school = { id: 7, name: 'École de Test' } as School;
      const deactivatedAt = '2026-10-29T15:30:00.000Z';
      const onDeactivate = vi.fn();
      const onReactivate = vi.fn();

      const AccountLifecycleHarness = () => {
        const [activeUsers, setActiveUsers] = React.useState<User[]>([activeTeacher]);
        const [disabledUsers, setDisabledUsers] = React.useState<User[]>([]);
        const [auditEvents, setAuditEvents] = React.useState<any[]>([]);
        return (
          <AdminView
            userRole="super_admin"
            schoolsList={[school]}
            yearsList={[]}
            classesList={[]}
            teachersList={[]}
            studentsList={[]}
            parentsList={[]}
            usersList={activeUsers}
            disabledUsersList={disabledUsers}
            auditEvents={auditEvents}
            onAddSchool={async () => ({})}
            onAddYear={() => undefined}
            onAddClass={async () => undefined}
            onAddTeacher={async () => ({})}
            onAddParent={async () => ({})}
            onAddStudent={() => undefined}
            onDeleteClass={() => undefined}
            onDeleteSchool={() => undefined}
            onDeleteUser={async (id) => {
              onDeactivate(id);
              const user = activeUsers.find((candidate) => candidate.id === id);
              if (!user) throw new Error('Compte introuvable');
              setActiveUsers((current) => current.filter((candidate) => candidate.id !== id));
              setDisabledUsers((current) => [...current.filter((candidate) => candidate.id !== id), { ...user, isDeleted: true }]);
              setAuditEvents([{ id: 1, action: 'delete', resourceType: 'user', resourceId: id, createdAt: deactivatedAt }]);
            }}
            onReactivateUser={async (id) => {
              onReactivate(id);
              const user = disabledUsers.find((candidate) => candidate.id === id);
              if (!user) throw new Error('Compte introuvable');
              setDisabledUsers((current) => current.filter((candidate) => candidate.id !== id));
              setActiveUsers((current) => [...current.filter((candidate) => candidate.id !== id), { ...user, isDeleted: false }]);
            }}
          />
        );
      };

      renderWithAuth(<AccountLifecycleHarness />);

      fireEvent.click(screen.getByRole('button', { name: 'Comptes' }));
      expect(screen.getByText('Aïcha Kossi')).toBeTruthy();
      expect(screen.getAllByText('École de Test').length).toBeGreaterThan(0);
      expect(screen.getByRole('button', { name: /Comptes actifs \(1\)/ })).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: 'Désactiver' }));

      const deactivateDialog = screen.getByRole('dialog', { name: 'Confirmer la désactivation' });
      fireEvent.click(within(deactivateDialog).getByRole('button', { name: 'Désactiver' }));
      await waitFor(() => expect(onDeactivate).toHaveBeenCalledWith(activeTeacher.id));
      expect(screen.getByRole('button', { name: /Comptes désactivés \(1\)/ })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByText('Aïcha Kossi')).toBeTruthy();
      expect(screen.getAllByText('École de Test').length).toBeGreaterThan(0);
      expect(screen.getByText(new Date(deactivatedAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }))).toBeTruthy();

      fireEvent.click(within(deactivateDialog).getByRole('button', { name: 'Fermer' }));
      fireEvent.click(screen.getByRole('button', { name: 'Réactiver' }));
      const reactivateDialog = screen.getByRole('dialog', { name: 'Confirmer la réactivation' });
      fireEvent.click(within(reactivateDialog).getByRole('button', { name: 'Réactiver' }));

      await waitFor(() => expect(onReactivate).toHaveBeenCalledWith(activeTeacher.id));
      expect(screen.getByRole('button', { name: /Comptes actifs \(1\)/ })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByText('Aïcha Kossi')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Comptes désactivés \(0\)/ })).toBeTruthy();
      expect(onDeactivate).toHaveBeenCalledWith(11);
      expect(onReactivate).toHaveBeenCalledWith(11);
    });

    it('shows API errors when reactivation fails', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('[]', { status: 200 }));
      renderWithAuth(
        <AdminView
          userRole="super_admin"
          schoolsList={[]}
          yearsList={[]}
          classesList={[]}
          teachersList={[]}
          studentsList={[]}
          parentsList={[]}
          usersList={[]}
          disabledUsersList={[{
            id: 12,
            uid: 'disabled-teacher',
            email: 'disabled@example.test',
            name: 'Disabled Teacher',
            role: 'teacher',
            isDeleted: true,
          }]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          onReactivateUser={async () => { throw new Error('Réactivation refusée par le serveur'); }}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Comptes' }));
      fireEvent.click(screen.getByRole('button', { name: /Comptes désactivés/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Réactiver' }));
      const dialog = screen.getByRole('dialog', { name: 'Confirmer la réactivation' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Réactiver' }));

      expect(await within(dialog).findByText('Réactivation refusée par le serveur')).toBeTruthy();
    });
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
    if (!window.location?.origin) {
      Object.defineProperty(window, 'location', {
        value: new URL('http://localhost/'),
        configurable: true,
      });
    }
  });

  it('loads titular assignments in an explicit school scope', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/schools/1/homeroom-assignments')) {
        return new Response(JSON.stringify([{ classId: 10, teacherId: 22, teacherName: 'Titulaire' }]), { status: 200 });
      }
      if (url.includes('/api/classes?schoolId=1')) {
        return new Response(JSON.stringify([{ id: 10, name: 'CM1', schoolId: 1, academicYearId: 1, teacherId: 99 }]), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    try {
      renderWithAuth(
        <AdminView
          userRole="super_admin"
          schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
          yearsList={[]}
          classesList={[{ id: 10, name: 'CM1', schoolId: 1, academicYearId: 1, teacherId: 99 }]}
          teachersList={[{ id: 22, name: 'Titulaire', schoolId: 1 } as Teacher]}
          studentsList={[]}
          parentsList={[]}
          usersList={[]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          currentSchoolId={1}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Enseignants/i }));
      fireEvent.click(screen.getByRole('button', { name: /Assigner des enseignants titulaires/i }));
      fireEvent.change(screen.getByLabelText('Filtrer par école'), { target: { value: '1' } });

      expect(await screen.findByText('Titulaire : Titulaire')).toBeTruthy();
      expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('/api/schools/1/homeroom-assignments'), expect.anything());
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('shows the refreshed titular in the Classes table after saving an assignment', async () => {
    const refreshedClasses: Class[] = [{
      id: 10,
      name: 'CM1',
      schoolId: 1,
      academicYearId: 1,
      teacherId: 22,
      teacherName: 'Nouveau titulaire',
    }];
    const refreshClasses = vi.fn().mockResolvedValue(refreshedClasses);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/schools/1/homeroom-assignments')) {
        return new Response(JSON.stringify([{ classId: 10, teacherId: 99 }]), { status: 200 });
      }
      if (url.includes('/api/classes?schoolId=1')) {
        return new Response(JSON.stringify([{ id: 10, name: 'CM1', schoolId: 1, academicYearId: 1, teacherId: 99, teacherName: 'Ancien titulaire' }]), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    try {
      renderWithAuth(
        <AdminView
          userRole="school_admin"
          schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
          yearsList={[]}
          classesList={[{ id: 10, name: 'CM1', schoolId: 1, academicYearId: 1, teacherId: 99, teacherName: 'Ancien titulaire' }]}
          teachersList={[
            { id: 99, name: 'Ancien titulaire', schoolId: 1 } as Teacher,
            { id: 22, name: 'Nouveau titulaire', schoolId: 1 } as Teacher,
          ]}
          studentsList={[]}
          parentsList={[]}
          usersList={[]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          currentSchoolId={1}
          onRefreshClasses={refreshClasses}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Enseignants/i }));
      fireEvent.click(screen.getByRole('button', { name: /Assigner des enseignants titulaires/i }));
      expect(await screen.findByText('Titulaire : Ancien titulaire')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));
      const teacherSelect = screen.getAllByRole('combobox').find((select) => select.querySelector('option[value="22"]'));
      expect(teacherSelect).toBeTruthy();
      fireEvent.change(teacherSelect!, { target: { value: '22' } });
      fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));

      expect(await screen.findByText(/Classe mise à jour avec succès/)).toBeTruthy();
      expect(refreshClasses).toHaveBeenCalledWith(1);
      fireEvent.click(screen.getByRole('button', { name: /^Classes$/i }));
      expect(await screen.findByText('Nouveau titulaire')).toBeTruthy();
      expect(screen.queryByText('Ancien titulaire')).toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('renders birth date options in a portal so they stay visible inside the student modal', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [{ id: 10, name: 'CM1', schoolId: 1, academicYearId: 1 }];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [];

    render(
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
        studentForm={{ firstName: '', lastName: '', birthDate: '', schoolId: '1', classId: '10', parentId: '', academicYearId: '1', teacherIds: [], schoolAdminId: '', gender: '' }}
        setStudentForm={() => undefined}
        studentError={null}
        newParentMode={false}
        setNewParentMode={() => undefined}
        newParentForm={{ name: '', email: '', phonePrefix: '+228', phone: '', address: '', schoolId: '1', gender: '' }}
        setNewParentForm={() => undefined}
        newTeacherMode={false}
        setNewTeacherMode={() => undefined}
        newTeacherForm={{ name: '', email: '', phone: '', specializations: [], schoolId: '1', assignedClassIds: [], gender: '' }}
        setNewTeacherForm={() => undefined}
        allowSelectOverflow={false}
        setAllowSelectOverflow={() => undefined}
        sortedParentPhonePrefixes={['+228']}
        teacherSpecializations={[]}
        schoolsList={schools}
        yearsList={years}
        teachersList={teachers}
        parentsList={parents}
        studentsList={students}
        availableSchoolAdmins={users}
        sortedClasses={classes}
        defaultAcademicYearId={1}
        handleSaveNewParent={() => undefined}
        handleSaveNewTeacher={() => undefined}
        userRole="school_admin"
        currentSchoolId={1}
      />
    );

    const dialog = document.querySelector('[role="dialog"]');
    fireEvent.click(screen.getByRole('button', { name: /Jour/i }));
    const dayOption = screen.getByText('01');

    expect(dialog?.contains(dayOption)).toBe(false);
    expect(document.body.contains(dayOption)).toBe(true);
  });

  it('renders separate last-name and first-name fields for teacher creation', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [{ id: 10, name: 'CM1', schoolId: 1, academicYearId: 1 }, { id: 20, name: 'CM2', schoolId: 1, academicYearId: 1 }];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [];

    render(
      <AdminModal
        isModalOpen
        onClose={() => undefined}
        activeTab="teachers"
        handleFormSubmit={() => undefined}
        schoolForm={{ name: '', address: '', phone: '', phoneDigits: '', selectedClassNames: [], subjectNames: '', selectedSubjectNames: [] }}
        setSchoolForm={() => undefined}
        yearForm={{ name: '', isActive: false, schoolId: '' }}
        setYearForm={() => undefined}
        classForm={{ cycle: '', stream: '', section: '', group: '', schoolId: '' }}
        setClassForm={() => undefined}
        teacherForm={{ name: '', lastName: 'MASSEDA', firstNames: 'Ghislain Ikechuku', email: 'prof@ecoletrack.fr', phone: '90000000', specializations: [], schoolId: '1', assignedClassIds: [10], gender: 'M' }}
        setTeacherForm={() => undefined}
        parentForm={{ name: '', email: '', phonePrefix: '+228', phone: '', address: '', schoolId: '', studentId: '', gender: '' }}
        setParentForm={() => undefined}
        studentForm={{ firstName: '', lastName: '', birthDate: '', schoolId: '1', classId: '10', parentId: '', academicYearId: '1', teacherIds: [], schoolAdminId: '', gender: '' }}
        setStudentForm={() => undefined}
        studentError={null}
        newParentMode={false}
        setNewParentMode={() => undefined}
        newParentForm={{ name: '', email: '', phonePrefix: '+228', phone: '', address: '', schoolId: '1', gender: '' }}
        setNewParentForm={() => undefined}
        newTeacherMode={false}
        setNewTeacherMode={() => undefined}
        newTeacherForm={{ name: '', lastName: '', firstNames: '', email: '', phone: '', specializations: [], schoolId: '1', assignedClassIds: [10], gender: '' }}
        setNewTeacherForm={() => undefined}
        allowSelectOverflow={false}
        setAllowSelectOverflow={() => undefined}
        sortedParentPhonePrefixes={['+228']}
        teacherSpecializations={[]}
        schoolsList={schools}
        yearsList={years}
        teachersList={teachers}
        parentsList={parents}
        studentsList={students}
        availableSchoolAdmins={users}
        sortedClasses={classes}
        defaultAcademicYearId={1}
        handleSaveNewParent={() => undefined}
        handleSaveNewTeacher={() => undefined}
        userRole="super_admin"
        currentSchoolId={1}
      />
    );

    expect(screen.getByDisplayValue('MASSEDA')).toBeTruthy();
    expect(screen.getByDisplayValue('Ghislain Ikechuku')).toBeTruthy();
  });

  it('shows school-level parents even when they are not attached to the selected class', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [{ id: 10, name: 'CM1', schoolId: 1, academicYearId: 1 }, { id: 20, name: 'CM2', schoolId: 1, academicYearId: 1 }];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [{ id: 55, userId: 6, name: 'Jean Attiogbe', email: 'jean@example.com', phone: '+228 90000000', schoolId: 1, studentSchoolId: 1, studentClassId: 20 }];
    const users: User[] = [];

    render(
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
        studentForm={{ firstName: '', lastName: '', birthDate: '', schoolId: '1', classId: '10', parentId: '', academicYearId: '1', teacherIds: [], schoolAdminId: '', gender: '' }}
        setStudentForm={() => undefined}
        studentError={null}
        newParentMode={false}
        setNewParentMode={() => undefined}
        newParentForm={{ name: '', email: '', phonePrefix: '+228', phone: '', address: '', schoolId: '1', gender: '' }}
        setNewParentForm={() => undefined}
        newTeacherMode={false}
        setNewTeacherMode={() => undefined}
        newTeacherForm={{ name: '', email: '', phone: '', specializations: [], schoolId: '1', assignedClassIds: [], gender: '' }}
        setNewTeacherForm={() => undefined}
        allowSelectOverflow={false}
        setAllowSelectOverflow={() => undefined}
        sortedParentPhonePrefixes={['+228']}
        teacherSpecializations={[]}
        schoolsList={schools}
        yearsList={years}
        teachersList={teachers}
        parentsList={parents}
        studentsList={students}
        availableSchoolAdmins={users}
        sortedClasses={classes}
        defaultAcademicYearId={1}
        handleSaveNewParent={() => undefined}
        handleSaveNewTeacher={() => undefined}
        userRole="super_admin"
        currentSchoolId={1}
      />
    );

    expect(screen.getByText('Jean Attiogbe')).toBeTruthy();
  });

  it('keeps the reject action available for approved classes', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [
      { id: 10, name: 'CM1', schoolId: 1, academicYearId: 1, status: 'approved' },
    ];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [];

    renderWithAuth(
      <AdminView
        userRole="school_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
        onApproveClass={async () => undefined}
        onRejectClass={async () => undefined}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Classes/i }));

    expect(screen.getByRole('button', { name: /Refuser/i })).toBeTruthy();
  });

  it('filters the parents list by email case-insensitively', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const parents: Parent[] = [
      { id: 55, userId: 6, name: 'Awa Mensah', email: 'awa@gmail.com', phone: '+228 90000000', schoolId: 1 },
      { id: 56, userId: 7, name: 'Kossi Doe', email: 'kossi@example.com', phone: '+228 90000001', schoolId: 1 },
      { id: 57, userId: 8, name: 'Parent sans email', email: null, phone: '+228 90000002', schoolId: 1 },
    ];

    renderWithAuth(
      <AdminView
        userRole="school_admin"
        schoolsList={schools}
        yearsList={[]}
        classesList={[]}
        teachersList={[]}
        studentsList={[]}
        parentsList={parents}
        usersList={[]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Parents & Tuteurs/i }));
    expect(screen.getByText('Effectif total : 3 parents')).toBeTruthy();
    expect(screen.getByText('Awa Mensah')).toBeTruthy();
    expect(screen.getByText('Kossi Doe')).toBeTruthy();
    expect(screen.getByText('Parent sans email')).toBeTruthy();

    const emailSearch = screen.getByLabelText(/Rechercher par email/i);
    fireEvent.change(emailSearch, { target: { value: 'AWA@GMAIL.COM' } });
    expect(screen.getByText('Effectif total : 3 parents')).toBeTruthy();
    expect(screen.getByText('Awa Mensah')).toBeTruthy();
    expect(screen.queryByText('Kossi Doe')).toBeNull();
    expect(screen.queryByText('Parent sans email')).toBeNull();

    fireEvent.change(emailSearch, { target: { value: 'absent@example.com' } });
    expect(screen.queryByText('Awa Mensah')).toBeNull();
    expect(screen.queryByText('Kossi Doe')).toBeNull();
    expect(screen.queryByText('Parent sans email')).toBeNull();

    fireEvent.change(emailSearch, { target: { value: '' } });
    const parentSearch = screen.getByPlaceholderText('Nom, prénom ou téléphone...');
    fireEvent.change(parentSearch, { target: { value: '00 00 000' } });
    expect(screen.getByText('Awa Mensah')).toBeTruthy();
    expect(screen.queryByText('Kossi Doe')).toBeNull();
    expect(screen.queryByText('Parent sans email')).toBeNull();

    fireEvent.change(parentSearch, { target: { value: '22890000001' } });
    expect(screen.getByText('Kossi Doe')).toBeTruthy();
    expect(screen.queryByText('Awa Mensah')).toBeNull();

    fireEvent.change(parentSearch, { target: { value: 'Parent sans email' } });
    expect(screen.getByText('Parent sans email')).toBeTruthy();
    expect(screen.queryByText('Awa Mensah')).toBeNull();
  });

  it('preserves the parent country calling code when editing a stored international number', async () => {
    const onUpdateUser = vi.fn().mockResolvedValue({});
    const parent: Parent = {
      id: 55,
      userId: 6,
      name: 'Awa Mensah',
      email: 'awa@example.com',
      phone: '+229 78 23 45 67',
      schoolId: 1,
    };
    const user: User = { id: 6, uid: 'parent_6', email: 'awa@example.com', name: 'Awa Mensah', role: 'parent', schoolId: 1 };

    renderWithAuth(
      <AdminView
        userRole="school_admin"
        schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
        yearsList={[]}
        classesList={[]}
        teachersList={[]}
        studentsList={[]}
        parentsList={[parent]}
        usersList={[user]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onUpdateUser={onUpdateUser}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Parents & Tuteurs/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));

    const editDialog = screen.getByRole('dialog');
    expect((within(editDialog).getByLabelText('Indicatif du téléphone parent') as HTMLSelectElement).value).toBe('+229');
    fireEvent.click(within(editDialog).getByRole('button', { name: 'Enregistrer' }));

    expect(onUpdateUser).toHaveBeenCalledWith(6, expect.objectContaining({ phone: '+229 78234567' }));
  });

  it('sends updated teacher family and given names separately when editing', async () => {
    const onUpdateUser = vi.fn().mockResolvedValue({});
    const onUpdateTeacherProfile = vi.fn().mockResolvedValue({});
    const user: User = {
      id: 702,
      uid: 'teacher_702',
      email: 'teacher@example.test',
      name: 'KANGNI SOUKPE Parfait',
      lastName: 'KANGNI SOUKPE',
      firstNames: 'Parfait',
      role: 'teacher',
      schoolId: 1,
      phone: '+22890000000',
    };
    const teacher: Teacher = {
      id: 32,
      userId: 702,
      email: user.email!,
      name: user.name,
      lastName: user.lastName,
      firstNames: user.firstNames,
      schoolId: 1,
      phone: user.phone,
      classIds: [],
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => (
      new Response(JSON.stringify([]), { status: 200 })
    ));

    try {
      renderWithAuth(
        <AdminView
          userRole="super_admin"
          schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
          yearsList={[]}
          classesList={[]}
          teachersList={[teacher]}
          studentsList={[]}
          parentsList={[]}
          usersList={[user]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          onUpdateUser={onUpdateUser}
          onUpdateTeacherProfile={onUpdateTeacherProfile}
          currentSchoolId={1}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: /Enseignants/i }));
      fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));

      const editDialog = screen.getByRole('dialog');
      fireEvent.change(within(editDialog).getByPlaceholderText('Nom de famille'), { target: { value: 'KANGNI-SOUKPE' } });
      await waitFor(() => expect(within(editDialog).getByText('Aucune classe disponible pour cette école.')).toBeInTheDocument());
      fireEvent.click(within(editDialog).getByRole('button', { name: 'Enregistrer' }));

      await waitFor(() => {
        expect(onUpdateTeacherProfile).toHaveBeenCalledWith(32, expect.objectContaining({
          account: expect.objectContaining({
            name: 'KANGNI-SOUKPE Parfait',
            lastName: 'KANGNI-SOUKPE',
            firstNames: 'Parfait',
          }),
          assignments: expect.objectContaining({ classIds: [], teachingAssignments: [] }),
        }));
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('updates a teacher profile for an administrative account without sending role or account fields', async () => {
    const onUpdateTeacherProfile = vi.fn().mockResolvedValue({});
    const user: User = {
      id: 800,
      uid: 'school-admin-teacher',
      email: 'admin-teacher@example.test',
      name: 'School Administrator',
      role: 'school_admin',
      schoolId: 1,
      functions: [
        { role: 'school_admin', schoolId: 1 },
        { role: 'teacher', schoolId: 1 },
      ],
    };
    const teacher: Teacher = {
      id: 77,
      userId: 800,
      email: user.email!,
      name: user.name,
      schoolId: 1,
      phone: '+22890000000',
      teachingAssignments: [],
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => (
      new Response(JSON.stringify([]), { status: 200 })
    ));

    try {
      renderWithAuth(
        <AdminView
          userRole="super_admin"
          schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
          yearsList={[]}
          classesList={[]}
          teachersList={[teacher]}
          studentsList={[]}
          parentsList={[]}
          usersList={[user]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          onUpdateUser={vi.fn()}
          onUpdateTeacherProfile={onUpdateTeacherProfile}
          currentSchoolId={1}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: /Enseignants/i }));
      fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByPlaceholderText('Email')).toBeDisabled();
      expect(within(dialog).queryByRole('option', { name: 'Admin École' })).toBeNull();
      await waitFor(() => expect(within(dialog).getByText('Aucune classe disponible pour cette école.')).toBeInTheDocument());
      fireEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));

      await waitFor(() => {
        expect(onUpdateTeacherProfile).toHaveBeenCalledWith(77, expect.objectContaining({
          profile: { phone: '+22890000000', specialization: '' },
          assignments: {
            subjectIds: [],
            classIds: [],
            classSelectionScopeIds: [],
            teachingAssignments: [],
            teachingAssignmentScope: [],
          },
        }));
      });
      const payload = onUpdateTeacherProfile.mock.calls[0][1];
      expect(payload).not.toHaveProperty('role');
      expect(payload).not.toHaveProperty('schoolId');
      expect(payload).not.toHaveProperty('account');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('deduplicates repeated subject IDs and selects same-name subjects independently by ID', async () => {
    const onUpdateUser = vi.fn().mockResolvedValue({});
    const onUpdateTeacherProfile = vi.fn().mockResolvedValue({});
    const user: User = {
      id: 703,
      uid: 'teacher_703',
      email: 'teacher-assignments@example.test',
      name: 'Ada Lovelace',
      lastName: 'Lovelace',
      firstNames: 'Ada',
      role: 'teacher',
      schoolId: 1,
      phone: '+22890000000',
    };
    const teacher: Teacher = {
      id: 33,
      userId: 703,
      email: user.email!,
      name: user.name,
      lastName: user.lastName,
      firstNames: user.firstNames,
      schoolId: 1,
      phone: user.phone,
      classIds: [11],
      administrativeClassIds: [11, 12],
      assignedSubjects: [
        { id: 5, name: 'Math', schoolId: 1 },
        { id: 6, name: 'Math', schoolId: 1 },
        { id: 7, name: 'Physics', schoolId: 2 },
      ],
      teachingAssignments: [
        { id: 1, classId: 11, subjectId: 6, schoolId: 1, isActive: true },
        { id: 2, classId: 12, subjectId: 5, schoolId: 1, isActive: false },
      ],
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify([
      { id: 11, schoolId: 1, name: 'Class A' },
      { id: 12, schoolId: 1, name: 'Class B' },
      { id: 13, schoolId: 1, name: 'Class C' },
    ]), { status: 200 }));

    try {
      renderWithAuth(
        <AdminView
          userRole="super_admin"
          schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
          yearsList={[]}
          classesList={[
            { id: 11, schoolId: 1, academicYearId: 1, name: 'Class A' },
            { id: 12, schoolId: 1, academicYearId: 1, name: 'Class B' },
            { id: 13, schoolId: 1, academicYearId: 1, name: 'Class C' },
          ]}
          teachersList={[teacher]}
          studentsList={[]}
          parentsList={[]}
          usersList={[user]}
          subjectsList={[{ id: 5, schoolId: 1, name: 'Math' }, { id: 6, schoolId: 1, name: 'Science' }]}
          approvedSubjectsList={[
            { id: 5, schoolId: 1, name: 'Math' },
            { id: 5, schoolId: 2, name: 'Math' },
            { id: 6, schoolId: 1, name: 'Math' },
            { id: 7, schoolId: 2, name: 'Physics' },
          ]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          onUpdateUser={onUpdateUser}
          onUpdateTeacherProfile={onUpdateTeacherProfile}
          currentSchoolId={1}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: /Enseignants/i }));
      fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));

      const dialog = screen.getByRole('dialog');
      const mathCheckboxes = within(dialog).getAllByRole('checkbox', { name: 'Math' });
      expect(mathCheckboxes).toHaveLength(2);
      expect(mathCheckboxes.map((checkbox) => (checkbox as HTMLInputElement).checked)).toEqual([true, true]);
      const subjectSelect = within(dialog).getByRole('combobox', { name: 'Matière de l’affectation 1' });
      expect(within(subjectSelect).getAllByRole('option', { name: 'Math' })).toHaveLength(2);
      fireEvent.click(mathCheckboxes[0]);
      expect((mathCheckboxes[0] as HTMLInputElement).checked).toBe(false);
      expect((mathCheckboxes[1] as HTMLInputElement).checked).toBe(true);
      fireEvent.click(mathCheckboxes[1]);
      expect(mathCheckboxes.map((checkbox) => (checkbox as HTMLInputElement).checked)).toEqual([false, false]);
      await waitFor(() => expect(within(dialog).getByRole('checkbox', { name: 'Class A' })).toBeInTheDocument());
      expect((within(dialog).getByRole('checkbox', { name: 'Class A' }) as HTMLInputElement).checked).toBe(true);
      expect((within(dialog).getByRole('checkbox', { name: 'Class B' }) as HTMLInputElement).checked).toBe(true);

      fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Class C' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));

      await waitFor(() => {
        expect(onUpdateTeacherProfile).toHaveBeenCalledWith(33, expect.objectContaining({
          assignments: {
            classIds: [11, 12, 13],
            classSelectionScopeIds: [11, 12, 13],
            subjectIds: [],
            teachingAssignments: [{ classId: 11, subjectId: 6 }],
            teachingAssignmentScope: [{ classId: 11, subjectId: 6 }],
          },
        }));
      });

      fireEvent.click(screen.getByRole('button', { name: 'Comptes' }));
      fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));
      const accountDialog = screen.getByRole('dialog');
      await waitFor(() => expect(within(accountDialog).getByRole('checkbox', { name: 'Class A' })).toBeInTheDocument());
      expect(within(accountDialog).getAllByRole('checkbox', { name: 'Math' }))
        .toHaveLength(2);
      expect(within(accountDialog).getAllByRole('checkbox', { name: 'Math' })
        .map((checkbox) => (checkbox as HTMLInputElement).checked)).toEqual([true, true]);
      fireEvent.click(within(accountDialog).getByRole('button', { name: 'Enregistrer' }));
      await waitFor(() => {
        expect(onUpdateUser).toHaveBeenLastCalledWith(703, expect.objectContaining({
          classIds: [11, 12],
          classSelectionScopeIds: [11, 12, 13],
          subjectIds: [5, 6],
          teachingAssignments: [{ classId: 11, subjectId: 6 }],
          teachingAssignmentScope: [{ classId: 11, subjectId: 6 }],
        }));
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('preserves a legacy specialization name without inferring subject IDs', async () => {
    const onUpdateUser = vi.fn().mockResolvedValue({});
    const user: User = {
      id: 705,
      uid: 'teacher_705',
      email: 'legacy-specialization@example.test',
      name: 'Ada Lovelace',
      lastName: 'Lovelace',
      firstNames: 'Ada',
      role: 'teacher',
      schoolId: 1,
      phone: '+22890000000',
      specialization: 'Mathématiques',
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('[]', { status: 200 }));

    try {
      renderWithAuth(
        <AdminView
          userRole="super_admin"
          schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
          yearsList={[]}
          classesList={[]}
          teachersList={[]}
          studentsList={[]}
          parentsList={[]}
          usersList={[user]}
          approvedSubjectsList={[{ id: 5, schoolId: 1, name: 'Mathématiques' }]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          onUpdateUser={onUpdateUser}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Comptes' }));
      fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));
      const dialog = screen.getByRole('dialog');
      expect((within(dialog).getByRole('checkbox', { name: 'Mathématiques' }) as HTMLInputElement).checked).toBe(false);
      await waitFor(() => expect(within(dialog).getByText('Aucune classe disponible pour cette école.')).toBeTruthy());
      fireEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));

      await waitFor(() => {
        expect(onUpdateUser).toHaveBeenCalledWith(705, expect.objectContaining({
          specialization: 'Mathématiques',
        }));
        expect(onUpdateUser.mock.calls[0][1].subjectIds).toBeUndefined();
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps unavailable historical classes out of selections and distinguishes them in teacher details and edit', async () => {
    const onUpdateUser = vi.fn().mockResolvedValue({});
    const onUpdateTeacherProfile = vi.fn().mockResolvedValue({});
    const user: User = {
      id: 704,
      uid: 'teacher_704',
      email: 'legacy-teacher@example.test',
      name: 'Ada Lovelace',
      lastName: 'Lovelace',
      firstNames: 'Ada',
      role: 'teacher',
      schoolId: 1,
      phone: '+22890000000',
    };
    const teacher: Teacher = {
      id: 34,
      userId: 704,
      email: user.email!,
      name: user.name,
      lastName: user.lastName,
      firstNames: user.firstNames,
      schoolId: 1,
      phone: user.phone,
      classIds: [11],
      teachingClassIds: [11],
      administrativeClassIds: [11, 99],
      assignedSubjects: [{ id: 5, name: 'Math' }],
      teachingAssignments: [{ id: 4, classId: 11, subjectId: 5, schoolId: 1, isActive: true }],
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify([
      { id: 11, schoolId: 1, name: 'Class A' },
      { id: 12, schoolId: 1, name: 'Class B' },
    ]), { status: 200 }));

    try {
      renderWithAuth(
        <AdminView
          userRole="super_admin"
          schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
          yearsList={[]}
          classesList={[
            { id: 11, schoolId: 1, academicYearId: 1, name: 'Class A' },
            { id: 12, schoolId: 1, academicYearId: 1, name: 'Class B' },
            { id: 99, schoolId: null, academicYearId: 1, name: 'Ancienne classe rejetée' },
          ]}
          teachersList={[teacher]}
          studentsList={[]}
          parentsList={[]}
          usersList={[user]}
          approvedSubjectsList={[{ id: 5, schoolId: 1, name: 'Math' }]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          onUpdateUser={onUpdateUser}
          onUpdateTeacherProfile={onUpdateTeacherProfile}
          currentSchoolId={1}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: /Enseignants/i }));
      fireEvent.click(screen.getByRole('button', { name: 'Voir' }));
      const details = screen.getByRole('dialog', { name: "Détails de l'enseignant" });
      expect(within(details).getByText(/Rattachements administratifs:/).parentElement)
        .toHaveTextContent('Ancienne classe rejetée');
      fireEvent.click(within(details).getAllByRole('button', { name: 'Fermer' })[0]);

      fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));
      const editDialog = screen.getByRole('dialog');
      await waitFor(() => expect(within(editDialog).getByRole('checkbox', { name: 'Class A' })).toBeInTheDocument());
      expect(within(editDialog).queryByRole('checkbox', { name: 'Ancienne classe rejetée' })).toBeNull();
      expect(within(editDialog).getByTestId('teacher-unavailable-historical-classes'))
        .toHaveTextContent('Ancienne classe rejetée (#99)');
      expect((within(editDialog).getByRole('checkbox', { name: 'Class A' }) as HTMLInputElement).checked).toBe(true);

      fireEvent.click(within(editDialog).getByRole('checkbox', { name: 'Class B' }));
      fireEvent.click(within(editDialog).getByRole('button', { name: 'Enregistrer' }));

      await waitFor(() => expect(onUpdateTeacherProfile).toHaveBeenCalledWith(34, expect.objectContaining({
        assignments: expect.objectContaining({
          classIds: [11, 12],
          classSelectionScopeIds: [11, 12],
          teachingAssignments: [{ classId: 11, subjectId: 5 }],
          teachingAssignmentScope: [{ classId: 11, subjectId: 5 }],
        }),
      })));
      expect(JSON.stringify(onUpdateTeacherProfile.mock.calls[0][1])).not.toContain('99');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('updates a parent without an email or student without calling trim on null', async () => {
    const onUpdateUser = vi.fn().mockResolvedValue({});
    const parent: Parent = {
      id: 55,
      userId: 6,
      name: 'Awa Mensah',
      email: null,
      phone: '+228 90000000',
      schoolId: 1,
    };
    const user: User = { id: 6, uid: 'parent_6', email: null, name: 'Awa Mensah', role: 'parent', schoolId: 1 };

    renderWithAuth(
      <AdminView
        userRole="school_admin"
        schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
        yearsList={[]}
        classesList={[]}
        teachersList={[]}
        studentsList={[]}
        parentsList={[parent]}
        usersList={[user]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onUpdateUser={onUpdateUser}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Parents & Tuteurs/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));
    const editDialog = screen.getByRole('dialog');
    fireEvent.change(within(editDialog).getByPlaceholderText('M. Koffi'), { target: { value: 'Awa Updated' } });
    fireEvent.click(within(editDialog).getByRole('button', { name: 'Enregistrer' }));

    expect(onUpdateUser).toHaveBeenCalledWith(6, expect.objectContaining({
      email: '',
      name: 'Awa Updated',
      profileScope: { role: 'parent', schoolId: 1 },
      studentId: undefined,
    }));
  });

  it('recognizes a legacy full +228 number stored without a plus sign', async () => {
    const parent: Parent = {
      id: 55,
      userId: 6,
      name: 'Awa Mensah',
      email: 'awa@example.com',
      phone: '22878234567',
      schoolId: 1,
    };
    const user: User = { id: 6, uid: 'parent_6', email: 'awa@example.com', name: 'Awa Mensah', role: 'parent', schoolId: 1 };

    renderWithAuth(
      <AdminView
        userRole="school_admin"
        schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
        yearsList={[]}
        classesList={[]}
        teachersList={[]}
        studentsList={[]}
        parentsList={[parent]}
        usersList={[user]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onUpdateUser={async () => ({})}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Parents & Tuteurs/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));

    const editDialog = screen.getByRole('dialog');
    expect((within(editDialog).getByLabelText('Indicatif du téléphone parent') as HTMLSelectElement).value).toBe('+228');
    expect((within(editDialog).getByPlaceholderText('Numéro local') as HTMLInputElement).value).toBe('78234567');
  });

  it('sorts the visible parents list alphabetically by name in the DOM', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const parents: Parent[] = [
      { id: 55, userId: 6, name: 'tano Moussa', email: 'tano@example.com', phone: '+228 90000000', schoolId: 1 },
      { id: 56, userId: 7, name: 'Koffi Awa', email: 'koffi@example.com', phone: '+228 90000001', schoolId: 1 },
      { id: 57, userId: 8, name: 'amani Koffi', email: 'amani@example.com', phone: '+228 90000002', schoolId: 1 },
      { id: 58, userId: 9, name: 'Élodie Yao', email: 'elodie@example.com', phone: '+228 90000003', schoolId: 1 },
    ];

    renderWithAuth(
      <AdminView
        userRole="school_admin"
        schoolsList={schools}
        yearsList={[]}
        classesList={[]}
        teachersList={[]}
        studentsList={[]}
        parentsList={parents}
        usersList={[]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Parents & Tuteurs/i }));

    const renderedNames = Array.from(document.querySelectorAll('tbody tr'))
      .filter((row) => !row.querySelector('td[colspan]'))
      .map((row) => row.querySelector('td')?.textContent?.trim());

    expect(renderedNames).toEqual(['amani Koffi', 'Élodie Yao', 'Koffi Awa', 'tano Moussa']);
  });

  it('keeps student edit actions visible and exports the filtered roster', async () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const students: Student[] = [
      { id: 1, firstName: 'Moussa', lastName: 'Tano', schoolId: 1, classId: 11, className: 'CM2', yearName: '2024-2025', parentName: 'Parent Tano', gender: 'M', studentStatus: 'Doublant', birthDate: '2014-07-09' },
      { id: 2, firstName: 'Awa', lastName: 'Amani', schoolId: 1, classId: 10, className: 'CM1', yearName: '2024-2025', parentName: 'Parent Amani', gender: 'F', studentStatus: 'Nouveau', birthDate: '2015-04-12' },
      { id: 3, firstName: 'Kossi', lastName: 'Ancien', schoolId: 1, classId: null, className: '', parentName: 'Parent Ancien', isActive: false, withdrawnAt: '2026-09-01T10:00:00.000Z', gender: 'M', studentStatus: 'Nouveau' },
    ];
    const originalCreateObjectURL = (URL as typeof URL & { createObjectURL?: typeof URL.createObjectURL }).createObjectURL;
    const originalRevokeObjectURL = (URL as typeof URL & { revokeObjectURL?: typeof URL.revokeObjectURL }).revokeObjectURL;
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:students');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const clickedAnchors: HTMLAnchorElement[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedAnchors.push(this);
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('[]', { status: 200 }));

    try {
      renderWithAuth(
        <AdminView
          userRole="super_admin"
          schoolsList={schools}
          yearsList={[]}
          classesList={[]}
          teachersList={[]}
          studentsList={students}
          parentsList={[]}
          usersList={[]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          currentSchoolId={1}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Élèves/i }));
      const closeButton = screen.getByRole('button', { name: 'Clôturer' });
      const createButton = screen.getByRole('button', { name: 'Créer un élève' });
      expect(closeButton.className).toContain('shrink-0');
      expect(createButton.className).toContain('shrink-0');
      expect(closeButton.parentElement).toBe(createButton.parentElement);
      expect(closeButton.parentElement?.className).toContain('flex-wrap');
      const studentExportButton = screen.getByRole('button', { name: 'Télécharger Excel' });
      fireEvent.click(studentExportButton);
      expect(screen.getByRole('button', { name: /Téléchargement en cours…/i }).hasAttribute('disabled')).toBe(true);
      await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Télécharger Excel' }).hasAttribute('disabled')).toBe(false));
      const blob = createObjectURL.mock.calls[0][0];
      const rows = await readFirstExcelSheetRecords(await blob.arrayBuffer());

      expect(click).toHaveBeenCalled();
      expect(clickedAnchors[0]?.download).toBe('liste-eleves-actifs.xlsx');
      expect(Object.keys(rows[0])).toEqual([
        'Nom',
        'Prénom',
        'Classe',
        'Année scolaire',
        'Sexe',
        'Statut',
        'Date de naissance',
        'Tuteur',
      ]);
      expect(rows).toEqual([
        { Nom: 'Amani', 'Prénom': 'Awa', Classe: 'CM1', 'Année scolaire': '2024-2025', Sexe: 'F', Statut: 'Nouveau', 'Date de naissance': '12/04/2015', Tuteur: 'Parent Amani' },
        { Nom: 'Tano', 'Prénom': 'Moussa', Classe: 'CM2', 'Année scolaire': '2024-2025', Sexe: 'M', Statut: 'Doublant', 'Date de naissance': '09/07/2014', Tuteur: 'Parent Tano' },
      ]);

      fireEvent.change(screen.getByLabelText('Statut'), { target: { value: 'former' } });
      expect(screen.getByText(/Ancien élève/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Télécharger Excel' }));
      await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2));
      const formerBlob = createObjectURL.mock.calls[1][0];
      const formerRows = await readFirstExcelSheetRecords(await formerBlob.arrayBuffer());
      expect(clickedAnchors[1]?.download).toBe('liste-anciens-eleves.xlsx');
      expect(formerRows).toEqual([
        { Nom: 'Ancien', 'Prénom': 'Kossi', Classe: '', 'Année scolaire': '', Sexe: 'M', Statut: 'Nouveau', 'Date de naissance': '', Tuteur: 'Parent Ancien' },
      ]);

      fireEvent.change(screen.getByLabelText('Statut'), { target: { value: 'all' } });
      expect(screen.getByText(/Ancien élève/)).toBeTruthy();
      const allStudentRows = Array.from(document.querySelectorAll('tbody tr'))
        .filter((row) => !row.querySelector('td[colspan]'));
      expect(allStudentRows).toHaveLength(3);
      expect(allStudentRows.some((row) => row.textContent?.includes('Awa'))).toBe(true);
      expect(allStudentRows.some((row) => row.textContent?.includes('Kossi'))).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Télécharger Excel' }));
      await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(3));
      const allBlob = createObjectURL.mock.calls[2][0];
      const allRows = await readFirstExcelSheetRecords(await allBlob.arrayBuffer());
      expect(clickedAnchors[2]?.download).toBe('liste-eleves.xlsx');
      expect((allRows as Array<{ Nom: string }>).map((row) => row.Nom)).toEqual(expect.arrayContaining(['Amani', 'Ancien', 'Tano']));

      fireEvent.click(screen.getAllByRole('button', { name: 'Modifier' })[0]);
      const studentDialog = screen.getByRole('dialog', { name: "Modifier l'élève" });
      expect(within(studentDialog).getByRole('button', { name: 'Annuler' })).toBeTruthy();
      expect(within(studentDialog).getByRole('button', { name: 'Enregistrer' })).toBeTruthy();
      expect(within(studentDialog).getByRole('button', { name: 'Retirer de la classe' })).toBeTruthy();

      const scrollBody = studentDialog.querySelector('.overflow-y-auto');
      const footer = within(studentDialog).getByRole('button', { name: 'Annuler' }).parentElement;
      expect(scrollBody?.className).toContain('min-h-0');
      expect(scrollBody?.className).toContain('flex-1');
      expect(footer?.className).toContain('flex-wrap');
      expect(footer?.className).toContain('shrink-0');
    } finally {
      if (originalCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: originalCreateObjectURL });
      else delete (URL as typeof URL & { createObjectURL?: typeof URL.createObjectURL }).createObjectURL;
      if (originalRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: originalRevokeObjectURL });
      else delete (URL as typeof URL & { revokeObjectURL?: typeof URL.revokeObjectURL }).revokeObjectURL;
      click.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  it('exports the sorted visible parents as an Excel workbook', async () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const parents: Parent[] = [
      { id: 1, userId: 1, name: 'Tano Moussa', email: 'tano@example.com', phone: '+228 90000001', address: 'Rue Tano', schoolId: 1, studentFirstName: 'Kossi', studentLastName: 'Tano', schoolName: 'École du Lac' },
      { id: 2, userId: 2, name: 'Amani Awa', email: 'amani@example.com', phone: '+228 90000002', address: 'Rue Amani', schoolId: 1, studentFirstName: 'Ali', studentLastName: 'Amani', schoolName: 'École du Lac', lastLoginAt: '2026-09-24T09:00:00.000Z', lastMobileVisitAt: '2026-09-24T10:00:00.000Z' },
    ];
    const originalCreateObjectURL = (URL as typeof URL & { createObjectURL?: typeof URL.createObjectURL }).createObjectURL;
    const originalRevokeObjectURL = (URL as typeof URL & { revokeObjectURL?: typeof URL.revokeObjectURL }).revokeObjectURL;
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:parents');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const clickedAnchors: HTMLAnchorElement[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedAnchors.push(this);
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('[]', { status: 200 }));

    try {
      renderWithAuth(
        <AdminView
          userRole="school_admin"
          schoolsList={schools}
          yearsList={[]}
          classesList={[]}
          teachersList={[]}
          studentsList={[]}
          parentsList={parents}
          usersList={[]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          currentSchoolId={1}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Parents & Tuteurs/i }));
      expect(screen.getByText('Dernière connexion')).toBeTruthy();
      expect(screen.getByText('Dernière visite APK')).toBeTruthy();
      expect(screen.getByText(new Date('2026-09-24T10:00:00.000Z').toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }))).toBeTruthy();
      expect(screen.getByText('Non suivie')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Télécharger Excel' }));

      await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
      const blob = createObjectURL.mock.calls[0][0];
      const rows = await readFirstExcelSheetRecords(await blob.arrayBuffer());

      expect(click).toHaveBeenCalled();
      expect(clickedAnchors[0]?.download).toBe('liste-parents.xlsx');
      expect(rows).toEqual([
        {
          Nom: 'Amani Awa',
          Email: 'amani@example.com',
          Téléphone: '+228 90000002',
          Adresse: 'Rue Amani',
          'Élève associé': 'Amani Ali',
          'École de l’élève': 'École du Lac',
          'Dernière connexion': new Date('2026-09-24T09:00:00.000Z').toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }),
          'Dernière visite APK': new Date('2026-09-24T10:00:00.000Z').toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }),
        },
        {
          Nom: 'Tano Moussa',
          Email: 'tano@example.com',
          Téléphone: '+228 90000001',
          Adresse: 'Rue Tano',
          'Élève associé': 'Tano Kossi',
          'École de l’élève': 'École du Lac',
          'Dernière connexion': 'Jamais connecté',
          'Dernière visite APK': 'Non suivie',
        },
      ]);
    } finally {
      if (originalCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: originalCreateObjectURL });
      else delete (URL as typeof URL & { createObjectURL?: typeof URL.createObjectURL }).createObjectURL;
      if (originalRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: originalRevokeObjectURL });
      else delete (URL as typeof URL & { revokeObjectURL?: typeof URL.revokeObjectURL }).revokeObjectURL;
      click.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  it('counts teachers by scope and exports only the filtered visible teachers as Excel', async () => {
    const schools: School[] = [
      { id: 1, name: 'École du Lac', address: '', phone: '' },
      { id: 2, name: 'École du Nord', address: '', phone: '' },
    ];
    const teachers: Teacher[] = [
      { id: 11, userId: 101, name: 'ZOU Jean', lastName: 'ZOU', firstNames: 'Jean', email: 'jean@example.com', phone: '+22890000011', specialization: 'Mathématiques', schoolId: 1, teachingAssignments: [{ id: 1, schoolId: 1, classId: 101, subjectId: 201, isActive: true }] },
      { id: 12, userId: 102, name: 'KOFFI Awa', lastName: 'KOFFI', firstNames: 'Awa', email: 'awa@example.com', phone: '+22890000012', specialization: 'Sciences', schoolId: 1, lastLoginAt: '2026-10-28T16:30:00.000Z', teachingAssignments: [{ id: 2, schoolId: 1, classId: 102, subjectId: 201, isActive: true }, { id: 3, schoolId: 1, classId: 102, subjectId: 202, isActive: true }] },
      { id: 21, userId: 201, name: 'YAO Kossi', lastName: 'YAO', firstNames: 'Kossi', email: 'kossi@example.com', phone: '+22890000021', specialization: 'Histoire', schoolId: 2 },
    ];
    const originalCreateObjectURL = (URL as typeof URL & { createObjectURL?: typeof URL.createObjectURL }).createObjectURL;
    const originalRevokeObjectURL = (URL as typeof URL & { revokeObjectURL?: typeof URL.revokeObjectURL }).revokeObjectURL;
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:teachers');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const clickedAnchors: HTMLAnchorElement[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedAnchors.push(this);
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify([]), { status: 200 }));

    try {
      renderWithAuth(
        <AdminView
          userRole="super_admin"
          schoolsList={schools}
          yearsList={[]}
          classesList={[
            { id: 101, name: '6e A', schoolId: null, academicYearId: 1 },
            { id: 102, name: '5e B', schoolId: null, academicYearId: 1 },
          ]}
          teachersList={teachers}
          studentsList={[]}
          parentsList={[]}
          usersList={[]}
          subjectsList={[{ id: 201, name: 'Mathématiques' }, { id: 202, name: 'Sciences' }]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Enseignants/i }));
      expect(screen.getByTestId('teachers-total-count').textContent).toContain('3 enseignants');
      expect(screen.getByText('Dernière connexion')).toBeTruthy();
      expect(screen.getByText(new Date('2026-10-28T16:30:00.000Z').toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }))).toBeTruthy();
      expect(screen.getAllByText('Jamais connecté')).toHaveLength(2);

      fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '1' } });
      expect(screen.getByTestId('teachers-total-count').textContent).toContain('2 enseignants');

      fireEvent.click(screen.getByRole('button', { name: 'Télécharger Excel' }));
      await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
      const blob = createObjectURL.mock.calls[0][0];
      const rows = await readFirstExcelSheetRecords(await blob.arrayBuffer());
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(Buffer.from(await blob.arrayBuffer()));
      const assignmentDetails: unknown[][] = [];
      workbook.getWorksheet('Détail des affectations')?.eachRow((row, rowNumber) => {
        if (rowNumber > 1) assignmentDetails.push(row.values as unknown[]);
      });

      expect(click).toHaveBeenCalledTimes(1);
      expect(clickedAnchors[0]?.download).toBe('liste-enseignants.xlsx');
      expect(workbook.getWorksheet('Enseignants')?.rowCount).toBe(3);
      expect(assignmentDetails).toEqual([
        [undefined, 'École du Lac', 11, 'ZOU Jean', 201, 'Mathématiques', '6e A', 'Affectation exacte confirmée'],
        [undefined, 'École du Lac', 12, 'KOFFI Awa', 201, 'Mathématiques', '5e B', 'Affectation exacte confirmée'],
        [undefined, 'École du Lac', 12, 'KOFFI Awa', 202, 'Sciences', '5e B', 'Affectation exacte confirmée'],
      ]);
      expect(rows).toEqual([
        {
          'Nom complet': 'KOFFI Awa',
          'Adresse Email': 'awa@example.com',
          École: 'École du Lac',
          'Spécialité enseignée': 'Sciences',
          Téléphone: '+22890000012',
          'Dernière connexion': new Date('2026-10-28T16:30:00.000Z').toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }),
        },
        {
          'Nom complet': 'ZOU Jean',
          'Adresse Email': 'jean@example.com',
          École: 'École du Lac',
          'Spécialité enseignée': 'Mathématiques',
          Téléphone: '+22890000011',
          'Dernière connexion': 'Jamais connecté',
        },
      ]);
    } finally {
      if (originalCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: originalCreateObjectURL });
      else delete (URL as typeof URL & { createObjectURL?: typeof URL.createObjectURL }).createObjectURL;
      if (originalRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: originalRevokeObjectURL });
      else delete (URL as typeof URL & { revokeObjectURL?: typeof URL.revokeObjectURL }).revokeObjectURL;
      click.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  it('shows WEB last-login timestamps and never-connected status to a school admin', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('[]', { status: 200 }));
    const lastLoginAt = '2026-10-28T16:30:00.000Z';

    renderWithAuth(
      <AdminView
        userRole="school_admin"
        schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
        yearsList={[]}
        classesList={[]}
        teachersList={[
          { id: 11, userId: 101, name: 'ZOU Jean', email: 'jean@example.com', schoolId: 1, lastLoginAt },
          { id: 12, userId: 102, name: 'KOFFI Awa', email: 'awa@example.com', schoolId: 1, lastLoginAt: null },
        ]}
        studentsList={[]}
        parentsList={[]}
        usersList={[]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        currentSchoolId={1}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Enseignants/i }));

    expect(screen.getByText('Dernière connexion')).toBeTruthy();
    expect(screen.getByText(new Date(lastLoginAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }))).toBeTruthy();
    expect(screen.getByText('Jamais connecté')).toBeTruthy();
  });

  it('counts parents by selected school for super admin', () => {
    const schools: School[] = [
      { id: 1, name: 'École du Lac', address: '', phone: '' },
      { id: 2, name: 'École du Nord', address: '', phone: '' },
    ];
    const parents: Parent[] = [
      { id: 55, userId: 6, name: 'Awa Mensah', email: 'awa@gmail.com', schoolId: 1 },
      { id: 56, userId: 7, name: 'Kossi Doe', email: 'kossi@example.com', schoolId: 2 },
    ];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={[]}
        classesList={[]}
        teachersList={[]}
        studentsList={[]}
        parentsList={parents}
        usersList={[]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Parents & Tuteurs/i }));
    expect(screen.getByText('Effectif total : 2 parents')).toBeTruthy();

    fireEvent.change(screen.getByRole('combobox'), { target: { value: '1' } });
    expect(screen.getByText('Effectif total : 1 parents')).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Rechercher par email/i), { target: { value: 'awa@gmail.com' } });
    expect(screen.getByText('Effectif total : 1 parents')).toBeTruthy();
  });

  it('counts students by current scope and keeps the total stable under text search', () => {
    const schools: School[] = [
      { id: 1, name: 'École du Lac', address: '', phone: '' },
      { id: 2, name: 'École du Nord', address: '', phone: '' },
    ];
    const years: AcademicYear[] = [
      { id: 1, name: '2024-2025', isActive: true, schoolId: 1 },
      { id: 2, name: '2024-2025', isActive: true, schoolId: 2 },
    ];
    const classes: Class[] = [
      { id: 10, name: 'CM1', schoolId: 1, academicYearId: 1 },
      { id: 11, name: 'CM2', schoolId: 1, academicYearId: 1 },
      { id: 20, name: 'CP', schoolId: 2, academicYearId: 2 },
    ];
    const students: Student[] = [
      { id: 1, firstName: 'Koffi', lastName: 'Amani', schoolId: 1, classId: 10, className: 'CM1', yearId: 1, yearName: '2024-2025' },
      { id: 2, firstName: 'Awa', lastName: 'Kouassi', schoolId: 1, classId: 10, className: 'CM1', yearId: 1, yearName: '2024-2025' },
      { id: 3, firstName: 'Moussa', lastName: 'Tano', schoolId: 1, classId: 11, className: 'CM2', yearId: 1, yearName: '2024-2025' },
      { id: 4, firstName: 'Sonia', lastName: 'Yao', schoolId: 2, classId: 20, className: 'CP', yearId: 2, yearName: '2024-2025' },
    ];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={[]}
        studentsList={students}
        parentsList={[]}
        usersList={[]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Élèves/i }));
    expect(screen.getByTestId('students-total-count').textContent).toContain('4');

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '2' } });
    expect(screen.getByTestId('students-total-count').textContent).toContain('1');

    fireEvent.change(screen.getByPlaceholderText(/Rechercher parmi les étudiants/i), { target: { value: 'KOFFI' } });
    expect(screen.getByTestId('students-total-count').textContent).toContain('1');
    expect(screen.queryByText(/Amani\s+Koffi/i)).toBeNull();
    expect(screen.queryByText(/Koffi\s+Amani/i)).toBeNull();
  });

  it('respects the class filter when calculating the student total', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [
      { id: 10, name: 'CM1', schoolId: 1, academicYearId: 1 },
      { id: 11, name: 'CM2', schoolId: 1, academicYearId: 1 },
    ];
    const students: Student[] = [
      { id: 1, firstName: 'Koffi', lastName: 'Amani', schoolId: 1, classId: 10, className: 'CM1', yearId: 1, yearName: '2024-2025' },
      { id: 2, firstName: 'Awa', lastName: 'Kouassi', schoolId: 1, classId: 10, className: 'CM1', yearId: 1, yearName: '2024-2025' },
      { id: 3, firstName: 'Moussa', lastName: 'Tano', schoolId: 1, classId: 11, className: 'CM2', yearId: 1, yearName: '2024-2025' },
      { id: 4, firstName: 'Sana', lastName: 'Sansclasse', schoolId: 1, classId: null, className: '', yearId: 1, yearName: '2024-2025' },
    ];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={[]}
        studentsList={students}
        parentsList={[]}
        usersList={[]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Élèves/i }));
  expect(screen.getByTestId('students-total-count').textContent).toContain('4');
  expect(screen.getByText(/Sansclasse\s+Sana/i)).toBeTruthy();
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '10' } });
    expect(screen.getByTestId('students-total-count').textContent).toContain('2');
  expect(screen.queryByText(/Sansclasse\s+Sana/i)).toBeNull();

    fireEvent.change(screen.getByPlaceholderText(/Rechercher parmi les étudiants/i), { target: { value: 'KOFFI' } });
    expect(screen.getByTestId('students-total-count').textContent).toContain('2');
    expect(screen.getByText(/Amani\s+Koffi/i)).toBeTruthy();
  });

  it('sorts the visible students list alphabetically by last name then first name in the DOM', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [
      { id: 10, name: 'CM1', schoolId: 1, academicYearId: 1 },
      { id: 11, name: 'CM2', schoolId: 1, academicYearId: 1 },
    ];
    const students: Student[] = [
      { id: 1, firstName: 'Moussa', lastName: 'Tano', schoolId: 1, classId: 11, className: 'CM2', yearId: 1, yearName: '2024-2025' },
      { id: 2, firstName: 'Koffi', lastName: 'Amani', schoolId: 1, classId: 10, className: 'CM1', yearId: 1, yearName: '2024-2025' },
      { id: 3, firstName: 'Awa', lastName: 'Koffi', schoolId: 1, classId: 10, className: 'CM1', yearId: 1, yearName: '2024-2025' },
      { id: 4, firstName: 'Ali', lastName: 'Amani', schoolId: 1, classId: 10, className: 'CM1', yearId: 1, yearName: '2024-2025' },
    ];

    renderWithAuth(
      <AdminView
        userRole="school_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={[]}
        studentsList={students}
        parentsList={[]}
        usersList={[]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Élèves/i }));

    const renderedNames = Array.from(document.querySelectorAll('tbody tr')).filter((row) => !row.querySelector('td[colspan]')).map((row) => row.querySelector('td')?.textContent?.trim());

    expect(renderedNames).toEqual(['Amani Ali', 'Amani Koffi', 'Koffi Awa', 'Tano Moussa']);
  });

  it('displays mixed and successful parent import results clearly', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const baseProps = {
      userRole: 'school_admin' as const,
      schoolsList: schools,
      yearsList: [] as AcademicYear[],
      classesList: [] as Class[],
      teachersList: [] as Teacher[],
      studentsList: [] as Student[],
      parentsList: [] as Parent[],
      usersList: [] as User[],
      onAddSchool: async () => ({}),
      onAddYear: () => undefined,
      onAddClass: async () => undefined,
      onAddTeacher: async () => ({}),
      onAddParent: async () => ({}),
      onAddStudent: () => undefined,
      onDeleteClass: () => undefined,
      onDeleteSchool: () => undefined,
      currentSchoolId: 1,
    };

    const view = renderWithAuth(
      <AdminView
        {...baseProps}
        importResult={{
          insertedCount: 1,
          errors: [
            { row: 12, name: 'AWA KOFFI', email: 'awa@gmail.com', error: 'Cet email est déjà utilisé par un autre compte et ne peut pas être importé' },
            { row: 27, name: 'JOHN DOE', email: 'john@gmail.com', error: 'Cet email est déjà utilisé par un autre compte et ne peut pas être importé' },
          ],
        }}
      />
    );

    expect(screen.getByText('1 parent(s) importé(s).')).toBeTruthy();
    expect(screen.getByText('2 ligne(s) non importée(s).')).toBeTruthy();
    expect(screen.getByText(/Ligne 12 — AWA KOFFI — awa@gmail.com/)).toBeTruthy();
    expect(screen.getAllByText('Cet email est déjà utilisé par un autre compte et ne peut pas être importé')).toHaveLength(2);
    expect(screen.getByText(/Ligne 27 — JOHN DOE — john@gmail.com/)).toBeTruthy();

    view.rerender(
      <AuthProvider>
        <AdminView {...baseProps} importResult={{ insertedCount: 2, errors: [] }} />
      </AuthProvider>
    );
    expect(screen.getByText('Toutes les lignes ont été importées avec succès.')).toBeTruthy();
  });

  it('downloads import credentials only for administrators and clears them after download', async () => {
    const onClearImportResult = vi.fn();
    const createObjectUrl = vi.fn(() => 'blob:temporary-credentials');
    const revokeObjectUrl = vi.fn();
    const createObjectUrlDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const revokeObjectUrlDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    const clickAnchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectUrl, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectUrl, configurable: true });
    const props = {
      userRole: 'school_admin' as const,
      schoolsList: [] as School[],
      yearsList: [] as AcademicYear[],
      classesList: [] as Class[],
      teachersList: [] as Teacher[],
      studentsList: [] as Student[],
      parentsList: [] as Parent[],
      usersList: [] as User[],
      onAddSchool: async () => ({}),
      onAddYear: () => undefined,
      onAddClass: async () => undefined,
      onAddTeacher: async () => ({}),
      onAddParent: async () => ({}),
      onAddStudent: () => undefined,
      onDeleteClass: () => undefined,
      onDeleteSchool: () => undefined,
      onClearImportResult,
      importResult: {
        insertedCount: 1,
        errors: [{ row: 5, name: 'Rejected Parent', error: 'Rejected' }],
        inserted: [{
          user: { id: 1, name: 'Created Parent', email: 'created@example.test' },
          temporaryPassword: 'one-time-secret',
        }],
      },
    };

    try {
      renderWithAuth(<AdminView {...props} />);
      fireEvent.click(screen.getByRole('button', { name: /Télécharger le récapitulatif sécurisé/i }));
      await waitFor(() => expect(onClearImportResult).toHaveBeenCalledOnce());
      expect(createObjectUrl).toHaveBeenCalledOnce();
      expect(clickAnchor).toHaveBeenCalledOnce();
      await waitFor(() => expect(revokeObjectUrl).toHaveBeenCalledWith('blob:temporary-credentials'));
    } finally {
      clickAnchor.mockRestore();
      if (createObjectUrlDescriptor) Object.defineProperty(URL, 'createObjectURL', createObjectUrlDescriptor);
      else delete (URL as any).createObjectURL;
      if (revokeObjectUrlDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeObjectUrlDescriptor);
      else delete (URL as any).revokeObjectURL;
    }
  });

  it('does not expose the temporary-credentials download action to parents', () => {
    renderWithAuth(
      <AdminView
        userRole="parent"
        schoolsList={[]}
        yearsList={[]}
        classesList={[]}
        teachersList={[]}
        studentsList={[]}
        parentsList={[]}
        usersList={[]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        importResult={{
          insertedCount: 1,
          errors: [],
          inserted: [{ user: { id: 1, name: 'Created Parent', email: 'created@example.test' }, temporaryPassword: 'one-time-secret' }],
        }}
      />
    );

    expect(screen.queryByRole('button', { name: /Télécharger le récapitulatif sécurisé/i })).toBeNull();
    expect(screen.queryByText('one-time-secret')).toBeNull();
  });

  it.each([
    {
      role: 'parent' as const,
      tab: /Parents & Tuteurs/i,
      identifier: '+22890000001',
      uid: 'sim_parent_technical_uid',
      user: { id: 61, uid: 'sim_parent_technical_uid', email: null, name: 'Parent Test', role: 'parent' as const, schoolId: 1 },
      parent: { id: 71, userId: 61, name: 'Parent Test', phone: '+22890000001', schoolId: 1 } as Parent,
      teacher: undefined,
    },
    {
      role: 'teacher' as const,
      tab: /Enseignants/i,
      identifier: 'teacher@example.test',
      uid: 'teacher_technical_uid',
      user: { id: 62, uid: 'teacher_technical_uid', email: 'teacher@example.test', name: 'Teacher Test', role: 'teacher' as const, schoolId: 1 },
      parent: undefined,
      teacher: { id: 81, userId: 62, name: 'Teacher Test', email: 'teacher@example.test', schoolId: 1 } as Teacher,
    },
  ])('displays, copies, and clears the reset temporary password for $role', async ({ role, tab, identifier, uid, user, parent, teacher }) => {
    const temporaryPassword = 'K7mP4xQa';
    const writeText = vi.fn().mockResolvedValue(undefined);
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/admin/set-password')) {
        return new Response(JSON.stringify({ temporaryPassword, mustReset: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      renderWithAuth(
        <AdminView
          userRole="school_admin"
          schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
          yearsList={[]}
          classesList={[]}
          teachersList={teacher ? [teacher] : []}
          studentsList={[]}
          parentsList={parent ? [parent] : []}
          usersList={[user]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          onSetPassword={async (userId) => apiFetch('/api/admin/set-password', {
            method: 'POST',
            body: JSON.stringify({ userId }),
          })}
          currentSchoolId={1}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: tab }));
      fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Réinitialiser le mot de passe' }));

      const resetDialog = await screen.findByRole('dialog', { name: 'Mot de passe réinitialisé' });
      expect(screen.queryByRole('dialog', { name: 'Modifier le compte' })).toBeNull();
      expect(resetDialog).toBeTruthy();
      expect(within(resetDialog).getByText(identifier)).toBeTruthy();
      expect(within(resetDialog).getByText(temporaryPassword)).toBeTruthy();
      expect(within(resetDialog).getByText(/devra être changé lors de la prochaine connexion/i)).toBeTruthy();
      expect(within(resetDialog).queryByText(uid)).toBeNull();
      expect(within(resetDialog).queryByText(/passwordHash|salt/i)).toBeNull();
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/admin/set-password'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ userId: user.id }),
        }),
      );

      fireEvent.click(within(resetDialog).getByRole('button', { name: 'Copier' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(temporaryPassword));

      fireEvent.click(within(resetDialog).getByRole('button', { name: 'Fermer' }));
      await waitFor(() => expect(screen.queryByText(temporaryPassword)).toBeNull());
    } finally {
      fetchSpy.mockRestore();
      if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
      else delete (navigator as any).clipboard;
    }
  });

  it('shows configured class groups and filters classes when creating a school', async () => {
    const localStorageMock = window.localStorage as any;
    localStorageMock.getItem.mockImplementation((key: string) => {
      if (key === 'ecoletrack-class-groups:v2') {
        return JSON.stringify([{ id: 'ceg', name: 'CEG', classNames: ['6ème', '5ème', '3ème'] }]);
      }
      return null;
    });

    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [
      { id: 10, name: '6ème', schoolId: 1, academicYearId: 1 },
      { id: 11, name: '5ème', schoolId: 1, academicYearId: 1 },
      { id: 12, name: '3ème', schoolId: 1, academicYearId: 1 },
      { id: 13, name: '2nde', schoolId: 1, academicYearId: 1 },
    ];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={[]}
        studentsList={[]}
        parentsList={[]}
        usersList={[]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Créer une école/i }));
    const cegCheckbox = screen.getByRole('checkbox', { name: 'CEG' });
    fireEvent.click(cegCheckbox);

    const sixieme = screen.getByLabelText('6ème') as HTMLInputElement;
    const cinquieme = screen.getByLabelText('5ème') as HTMLInputElement;
    const troisieme = screen.getByLabelText('3ème') as HTMLInputElement;
    const seconde = screen.getByLabelText('2nde') as HTMLInputElement;

    expect(sixieme.checked).toBe(true);
    expect(cinquieme.checked).toBe(true);
    expect(troisieme.checked).toBe(true);
    expect(seconde.checked).toBe(false);
  });

  it('allows selecting multiple class groups at once', async () => {
    const localStorageMock = window.localStorage as any;
    localStorageMock.getItem.mockImplementation((key: string) => {
      if (key === 'ecoletrack-class-groups:v2') {
        return JSON.stringify([
          { id: 'ceg', name: 'CEG', classNames: ['6ème', '5ème', '3ème'] },
          { id: 'lycee', name: 'Lycée', classNames: ['2nde', '1ère', 'Tle'] },
        ]);
      }
      return null;
    });

    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [
      { id: 10, name: '6ème', schoolId: 1, academicYearId: 1 },
      { id: 11, name: '5ème', schoolId: 1, academicYearId: 1 },
      { id: 12, name: '3ème', schoolId: 1, academicYearId: 1 },
      { id: 13, name: '2nde', schoolId: 1, academicYearId: 1 },
      { id: 14, name: '1ère', schoolId: 1, academicYearId: 1 },
      { id: 15, name: 'Tle', schoolId: 1, academicYearId: 1 },
    ];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={[]}
        studentsList={[]}
        parentsList={[]}
        usersList={[]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Créer une école/i }));
    const cegCheckbox = screen.getByRole('checkbox', { name: 'CEG' });
    const lyceeCheckbox = screen.getByRole('checkbox', { name: 'Lycée' });
    fireEvent.click(cegCheckbox);
    fireEvent.click(lyceeCheckbox);

    expect(screen.getByLabelText('6ème')).toBeTruthy();
    expect(screen.getByLabelText('2nde')).toBeTruthy();
    expect(screen.getByLabelText('1ère')).toBeTruthy();
    expect(screen.getByLabelText('Tle')).toBeTruthy();
  });

  it('shows an error when creating a school without classes', async () => {
    const onAddSchool = vi.fn().mockResolvedValue({ id: 1, name: 'École du Lac' });
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        onAddSchool={onAddSchool}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Créer une école/i }));
    fireEvent.change(screen.getByPlaceholderText('Lycée de Lomé'), { target: { value: 'École du Lac' } });
    fireEvent.change(getPrimarySchoolPhoneInput(), { target: { value: '90000000' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Enregistrer$/i }));

    expect((await screen.findByRole('alert')).textContent).toContain('Veuillez sélectionner au moins une classe.');
    expect(onAddSchool).not.toHaveBeenCalled();
  });

  it('shows an error when creating a school without subjects', async () => {
    const onAddSchool = vi.fn().mockResolvedValue({ id: 1, name: 'École du Lac' });
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [{ id: 10, name: '6ème', schoolId: 1, academicYearId: 1 }];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        onAddSchool={onAddSchool}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Créer une école/i }));
    fireEvent.change(screen.getByPlaceholderText('Lycée de Lomé'), { target: { value: 'École du Lac' } });
    fireEvent.change(getPrimarySchoolPhoneInput(), { target: { value: '90000000' } });
    fireEvent.click(screen.getByLabelText('6ème'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Enregistrer$/i }));

    expect((await screen.findByRole('alert')).textContent).toContain('Veuillez sélectionner au moins une matière.');
    expect(onAddSchool).not.toHaveBeenCalled();
  });

  it('submits a school with required classes and subjects', async () => {
    const onAddSchool = vi.fn().mockResolvedValue({ id: 1, name: 'École du Lac' });
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [{ id: 10, name: '6ème', schoolId: 1, academicYearId: 1 }];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [];
    const subjects = [{ id: 1, name: 'Mathématiques', schoolId: 1 }];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        subjectsList={subjects}
        onAddSchool={onAddSchool}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Créer une école/i }));
    fireEvent.change(screen.getByPlaceholderText('Lycée de Lomé'), { target: { value: 'École du Lac' } });
    fireEvent.change(getPrimarySchoolPhoneInput(), { target: { value: '90000000' } });
    const createTimeZone = screen.getByLabelText('Fuseau horaire') as HTMLInputElement;
    expect(createTimeZone.value).toBe('Africa/Lome');
    fireEvent.change(createTimeZone, { target: { value: 'Europe/Paris' } });
    fireEvent.click(screen.getByLabelText('6ème'));
    fireEvent.click(screen.getByLabelText('Mathématiques'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Enregistrer$/i }));

    expect(onAddSchool).toHaveBeenCalledWith(expect.objectContaining({
      name: 'École du Lac',
      phone: '+228 90000000',
      classNames: ['6ème'],
      subjectNames: ['Mathématiques'],
    }));
  });

  it('shows school creation progress and prevents duplicate submits', async () => {
    let resolveCreation!: (school: School) => void;
    const creation = new Promise<School>((resolve) => {
      resolveCreation = resolve;
    });
    const onAddSchool = vi.fn()
      .mockReturnValue(creation);
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [{ id: 10, name: '6ème', schoolId: 1, academicYearId: 1 }];
    const subjects = [{ id: 1, name: 'Mathématiques', schoolId: 1 }];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={[]}
        studentsList={[]}
        parentsList={[]}
        usersList={[]}
        subjectsList={subjects}
        onAddSchool={onAddSchool}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Créer une école/i }));
    fireEvent.change(screen.getByLabelText('Fuseau horaire'), { target: { value: 'Europe/Paris' } });
    fireEvent.change(screen.getByPlaceholderText('Lycée de Lomé'), { target: { value: 'École du Lac' } });
    fireEvent.change(getPrimarySchoolPhoneInput(), { target: { value: '90000000' } });
    fireEvent.click(screen.getByLabelText('6ème'));
    fireEvent.click(screen.getByLabelText('Mathématiques'));

    const dialog = screen.getByRole('dialog');
    const form = dialog.querySelector('form');
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    fireEvent.submit(form!);

    const savingButton = within(dialog).getByRole('button', { name: 'Enregistrement…' });
    expect(savingButton).toBeDisabled();
    expect(savingButton).toHaveAttribute('aria-busy', 'true');
    expect(savingButton.querySelector('.animate-spin')).not.toBeNull();
    expect(onAddSchool).toHaveBeenCalledTimes(1);
    expect(onAddSchool).toHaveBeenCalledWith(expect.objectContaining({ timeZone: 'Europe/Paris' }));

    resolveCreation({ id: 1, name: 'École du Lac' });
    await screen.findByRole('button', { name: /Créer une école/i });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('updates an existing school while preserving the current phone when unchanged', async () => {
    const onUpdateSchool = vi.fn().mockResolvedValue({ id: 1, name: 'École du Lac' });
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: 'Ancienne adresse', phone: '+228 90000000', timeZone: 'Africa/Accra' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        onUpdateSchool={onUpdateSchool}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Créer une école/i }));
    fireEvent.click(screen.getByTitle('Éditer'));

    const editDialog = screen.getByRole('dialog', { name: /Modifier l'école/ });
    const editTimeZone = within(editDialog).getByLabelText('Fuseau horaire') as HTMLInputElement;
    expect(editTimeZone.value).toBe('Africa/Accra');
    fireEvent.change(editTimeZone, { target: { value: 'Europe/Paris' } });
    fireEvent.change(within(editDialog).getByPlaceholderText('C.S LE SAVOIR'), { target: { value: 'École du Lac Modifiée' } });
    fireEvent.click(within(editDialog).getByRole('button', { name: /^Enregistrer$/i }));

    expect(onUpdateSchool).toHaveBeenCalledWith(1, expect.objectContaining({
      name: 'École du Lac Modifiée',
      address: 'Ancienne adresse',
      phone: '+228 90000000',
      timeZone: 'Europe/Paris',
    }));
  });

  it('hydrates school associations in the selected school scope and only submits new additions', async () => {
    const onUpdateSchool = vi.fn().mockResolvedValue({ id: 1, name: 'École du Lac' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/classes?schoolId=1')) {
        return new Response(JSON.stringify([
          { id: 10, name: '4ème', schoolId: null, academicYearId: 1, status: 'approved' },
          { id: 11, name: '5ème', schoolId: null, academicYearId: 1, status: 'approved' },
          { id: 14, name: 'CM2', schoolId: 1, academicYearId: 1 },
        ]), { status: 200 });
      }
      if (url.includes('/api/subjects?schoolId=1&approvedOnly=true')) {
        return new Response(JSON.stringify([
          { id: 20, name: 'Mathématiques', schoolId: null, status: 'approved' },
          { id: 21, name: 'Français', schoolId: null, status: 'approved' },
        ]), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    try {
      renderWithAuth(
        <AdminView
          userRole="super_admin"
          schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '+228 90000000' }]}
          yearsList={[]}
          classesList={[
            { id: 10, name: '4ème', schoolId: null, academicYearId: 1 },
            { id: 11, name: '5ème', schoolId: null, academicYearId: 1 },
            { id: 12, name: '3ème', schoolId: null, academicYearId: 1 },
            { id: 13, name: 'Classe de l’autre école', schoolId: 2, academicYearId: 1 },
            { id: 14, name: 'CM2', schoolId: 1, academicYearId: 1 },
          ]}
          teachersList={[]}
          studentsList={[]}
          parentsList={[]}
          usersList={[]}
          subjectsList={[
            { id: 20, name: 'Mathématiques', schoolId: null },
            { id: 21, name: 'Français', schoolId: null },
            { id: 22, name: 'Sciences', schoolId: null },
            { id: 23, name: 'Matière de l’autre école', schoolId: 2 },
          ]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          onCreateUser={async () => ({})}
          onUpdateUser={async () => ({})}
          onSetPassword={async () => ({})}
          onDeleteUser={async () => undefined}
          onUpdateSchool={onUpdateSchool}
          currentSchoolId={1}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Créer une école/i }));
      fireEvent.click(screen.getByTitle('Éditer'));

      const editDialog = screen.getByRole('dialog', { name: /Modifier l'école/ });
      expect(await within(editDialog).findByText('4ème')).toBeTruthy();
      expect(within(editDialog).getByText('5ème')).toBeTruthy();
      expect(within(editDialog).getByText('CM2')).toBeTruthy();
      expect(within(editDialog).getByText('Mathématiques')).toBeTruthy();
      expect(within(editDialog).getByText('Français')).toBeTruthy();
      expect(within(editDialog).queryByLabelText('4ème')).toBeNull();
      expect(within(editDialog).queryByLabelText('5ème')).toBeNull();
      expect(within(editDialog).queryByLabelText('Mathématiques')).toBeNull();
      expect(within(editDialog).queryByLabelText('Français')).toBeNull();
      expect(within(editDialog).queryByText('Classe de l’autre école')).toBeNull();
      expect(within(editDialog).queryByText('Matière de l’autre école')).toBeNull();

      fireEvent.click(within(editDialog).getByLabelText('3ème'));
      fireEvent.click(within(editDialog).getByLabelText('Sciences'));
      fireEvent.click(within(editDialog).getByRole('button', { name: /^Enregistrer$/i }));

      expect(onUpdateSchool).toHaveBeenCalledWith(1, expect.objectContaining({
        classNames: ['3ème'],
        subjectNames: ['Sciences'],
      }));
      expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('/api/classes?schoolId=1'), expect.anything());
      expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('/api/subjects?schoolId=1&approvedOnly=true'), expect.anything());
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('shows an error when creating a school without a name', async () => {
    const onAddSchool = vi.fn().mockResolvedValue({ id: 1, name: 'École du Lac' });
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        onAddSchool={onAddSchool}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Créer une école/i }));
    fireEvent.change(getPrimarySchoolPhoneInput(), { target: { value: '90000000' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Enregistrer$/i }));

    expect((await screen.findByRole('alert')).textContent).toContain("Le nom de l'établissement est requis.");
    expect(onAddSchool).not.toHaveBeenCalled();
  });

  it('shows an error when creating a school with an invalid phone number', async () => {
    const onAddSchool = vi.fn().mockResolvedValue({ id: 1, name: 'École du Lac' });
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        onAddSchool={onAddSchool}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Créer une école/i }));
    fireEvent.change(screen.getByPlaceholderText('Lycée de Lomé'), { target: { value: 'École du Lac' } });
    fireEvent.change(getPrimarySchoolPhoneInput(), { target: { value: '123' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Enregistrer$/i }));

    expect((await screen.findByRole('alert')).textContent).toContain('Le numéro de téléphone doit contenir exactement 8 chiffres.');
    expect(onAddSchool).not.toHaveBeenCalled();
  });

  it('forwards selected existing subjects when creating a school', async () => {
    const onAddSchool = vi.fn().mockResolvedValue({ id: 1, name: 'École du Lac' });
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [{ id: 10, name: '6ème', schoolId: 1, academicYearId: 1 }];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [];
    const subjects = [{ id: 1, name: 'Mathématiques', schoolId: 1 }, { id: 2, name: 'Physique', schoolId: 1 }];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        subjectsList={subjects}
        onAddSchool={onAddSchool}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Créer une école/i }));
    fireEvent.change(screen.getByPlaceholderText('Lycée de Lomé'), { target: { value: 'École du Lac' } });
    fireEvent.change(getPrimarySchoolPhoneInput(), { target: { value: '90000000' } });
    fireEvent.click(screen.getByLabelText('6ème'));

    const subjectPanels = screen.getAllByText('Matières existantes');
    expect(subjectPanels.length).toBeGreaterThan(0);
    const createSchoolPanel = subjectPanels.find((node) => {
      return node.parentElement?.parentElement?.parentElement?.querySelector('input[placeholder="90000000"]');
    });
    expect(createSchoolPanel).toBeTruthy();
    if (createSchoolPanel) {
      const section = createSchoolPanel.closest('div');
      expect(section).toBeTruthy();
      if (section) {
        fireEvent.click(within(section).getByLabelText('Mathématiques'));
      }
    }
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Enregistrer$/i }));

    expect(onAddSchool).toHaveBeenCalledWith(expect.objectContaining({
      name: 'École du Lac',
      phone: '+228 90000000',
      classNames: ['6ème'],
      subjectNames: ['Mathématiques'],
    }));
  });

  it('does not show the create account button in the accounts tab', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [
      { id: 10, name: 'CM1', schoolId: 1, academicYearId: 1 },
      { id: 11, name: 'CM2', schoolId: 1, academicYearId: 1 },
    ];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Comptes/i }));

    expect(screen.queryByRole('button', { name: /Créer un compte/i })).toBeNull();
  });

  it('displays and filters accounts by active local functions instead of the legacy role', () => {
    const schools: School[] = [
      { id: 1, name: 'École du Lac', address: '', phone: '' },
      { id: 2, name: 'École du Nord', address: '', phone: '' },
    ];
    const users: User[] = [{
      id: 32,
      uid: 'multi-role',
      email: 'multi@example.com',
      name: 'Compte Multifonction',
      role: 'teacher',
      schoolId: 2,
      functions: [
        { role: 'parent', schoolId: 1 },
        { role: 'teacher', schoolId: 2 },
      ],
    }];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={[]}
        classesList={[]}
        teachersList={[]}
        studentsList={[]}
        parentsList={[]}
        usersList={users}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={() => undefined}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Comptes/i }));
    fireEvent.change(screen.getByLabelText('Filtrer par rôle'), { target: { value: 'parent' } });

    expect(screen.getByText('parent — École du Lac, teacher — École du Nord')).toBeTruthy();
  });

  it('shows the accountant function in the account edit dialog and not as teacher or parent', () => {
    const schools: School[] = [
      { id: 1, name: 'École du Lac', address: '', phone: '' },
    ];
    const users: User[] = [{
      id: 32,
      uid: 'accountant',
      email: 'accountant@example.com',
      name: 'Comptable Local',
      role: 'school_accountant',
      schoolId: 1,
      functions: [{ role: 'school_accountant', schoolId: 1 }],
    }];

    renderWithAuth(
      <AdminView
        userRole="school_admin"
        schoolsList={schools}
        yearsList={[]}
        classesList={[]}
        teachersList={[]}
        studentsList={[]}
        parentsList={[]}
        usersList={users}
        currentSchoolId={1}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={() => undefined}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Comptes/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Modifier' }));
    const dialog = screen.getByRole('dialog');

    expect(within(dialog).getByText('Secrétaire comptable')).toBeTruthy();
    expect(within(dialog).queryByText('Enseignant')).toBeNull();
    expect(within(dialog).queryByText('Parent')).toBeNull();
  });

  it('searches teachers by normalized names, email, and phone', () => {
    const teachers: Teacher[] = [
      { id: 1, userId: 11, name: 'Alice Diallo', firstNames: 'Alice', lastName: 'Diallo', email: 'alice.diallo@example.test', phone: '+225 01 23 45 67', schoolId: 1 },
      { id: 2, userId: 12, name: 'Bob Traoré', email: 'bob@example.test', schoolId: 1 },
    ];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={[]}
        yearsList={[]}
        classesList={[]}
        teachersList={teachers}
        studentsList={[]}
        parentsList={[]}
        usersList={[]}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Enseignants/i }));
    const search = screen.getByPlaceholderText('Rechercher par nom, téléphone ou e-mail…');

    fireEvent.change(search, { target: { value: '  aLiCe   diALLo  ' } });
    expect(screen.getByText('Diallo Alice')).toBeTruthy();
    expect(screen.queryByText('Bob Traoré')).toBeNull();

    fireEvent.change(search, { target: { value: '01 (23)-45' } });
    expect(screen.getByText('Diallo Alice')).toBeTruthy();
    expect(screen.queryByText('Bob Traoré')).toBeNull();

    fireEvent.change(search, { target: { value: 'ALICE.DIALLO@EXAMPLE.TEST' } });
    expect(screen.getByText('Diallo Alice')).toBeTruthy();
    expect(screen.queryByText('Bob Traoré')).toBeNull();

    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getByText('Diallo Alice')).toBeTruthy();
    expect(screen.getByText('Bob Traoré')).toBeTruthy();
  });

  it('searches accounts by phone and restores the list when cleared without removing other filters', () => {
    const users: User[] = [
      { id: 1, uid: 'u1', email: 'alice@example.test', name: 'Alice Diallo', firstNames: 'Alice', lastName: 'Diallo', role: 'teacher', phone: '+225 01-23-45.67' },
      { id: 2, uid: 'u2', email: 'clara@example.test', name: 'Clara Mensah', firstNames: 'Clara', lastName: 'Mensah', role: 'teacher' },
      { id: 3, uid: 'u3', email: 'bob@example.test', name: 'Bob Traoré', role: 'parent', phone: undefined },
    ];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={[]}
        yearsList={[]}
        classesList={[]}
        teachersList={[]}
        studentsList={[]}
        parentsList={[]}
        usersList={users}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Comptes/i }));
    fireEvent.change(screen.getByLabelText('Filtrer par rôle'), { target: { value: 'teacher' } });
    const search = screen.getByPlaceholderText('Rechercher par nom, téléphone ou e-mail…');

    fireEvent.change(search, { target: { value: '01 (23)-45' } });
    expect(screen.getByText('Alice Diallo')).toBeTruthy();
    expect(screen.queryByText('Clara Mensah')).toBeNull();
    expect(screen.queryByText('Bob Traoré')).toBeNull();

    fireEvent.change(search, { target: { value: 'CLARA@EXAMPLE.TEST' } });
    expect(screen.getByText('Clara Mensah')).toBeTruthy();
    expect(screen.queryByText('Alice Diallo')).toBeNull();

    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getByText('Alice Diallo')).toBeTruthy();
    expect(screen.getByText('Clara Mensah')).toBeTruthy();
    expect(screen.queryByText('Bob Traoré')).toBeNull();
  });

  it('shows the creation date column and filters accounts by creation date', () => {
    const currentYear = new Date().getFullYear();
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [
      { id: 1, uid: 'u1', email: 'alice@example.com', name: 'Alice Martin', role: 'teacher', schoolId: 1, createdAt: new Date(currentYear, 5, 1, 12, 0, 0).toISOString() },
      { id: 2, uid: 'u2', email: 'bob@example.com', name: 'Bob Durand', role: 'parent', schoolId: 1, createdAt: new Date(currentYear - 1, 5, 1, 12, 0, 0).toISOString() },
    ];

    renderWithAuth(
      <AdminView
        userRole="super_admin"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={() => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Comptes/i }));

    expect(screen.getByText('Date de création')).toBeTruthy();
    expect(screen.getByText((content, element) => content.startsWith(`01/06/${currentYear}`))).toBeTruthy();

    const dateFilter = screen.getByLabelText(/Filtrer par date de création/i);
    fireEvent.change(dateFilter, { target: { value: 'thisYear' } });

    expect(screen.getByText((content, element) => content.startsWith(`01/06/${currentYear}`))).toBeTruthy();
    expect(screen.queryByText((content, element) => content.startsWith(`01/06/${currentYear - 1}`))).toBeNull();
  });

  it('hides the edit button for teachers in the teachers list', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [{ id: 10, name: 'CM1', schoolId: 1, academicYearId: 1 }];
    const teachers: Teacher[] = [{ id: 1, userId: 2, name: 'Alice Martin', email: 'alice@example.com', schoolId: 1, classIds: [10] }];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [{ id: 2, uid: 'u2', email: 'alice@example.com', name: 'Alice Martin', role: 'teacher', schoolId: 1 }];

    renderWithAuth(
      <AdminView
        userRole="teacher"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Enseignants/i }));

    expect(screen.queryByRole('button', { name: /Modifier/i })).toBeNull();
  });

  it('hides the parents and tutors tab for the teacher role', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [];
    const teachers: Teacher[] = [];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [];

    renderWithAuth(
      <AdminView
        userRole="teacher"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />
    );

    expect(screen.queryByRole('button', { name: /Parents & Tuteurs/i })).toBeNull();
  });

  it('shows only teachers from the same class for a teacher role', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [{ id: 10, name: 'CM1', schoolId: 1, academicYearId: 1 }, { id: 20, name: 'CM2', schoolId: 1, academicYearId: 1 }];
    const teachers: Teacher[] = [
      { id: 1, userId: 2, name: 'Alice Martin', email: 'alice@example.com', schoolId: 1, classIds: [10], teachingClassIds: [10] },
      { id: 2, userId: 3, name: 'Bob Durand', email: 'bob@example.com', schoolId: 1, classIds: [20], teachingClassIds: [20] },
    ];
    const students: Student[] = [];
    const parents: Parent[] = [];
    const users: User[] = [
      { id: 2, uid: 'u2', email: 'alice@example.com', name: 'Alice Martin', role: 'teacher', schoolId: 1 },
    ];

    const storage = window.localStorage as any;
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'ecoletrack_simulated_role') return 'teacher';
      if (key === 'ecoletrack_simulated_user') return JSON.stringify({ uid: 'u2', email: 'alice@example.com', name: 'Alice Martin', schoolId: 1 });
      return null;
    });

    renderWithAuth(
      <AdminView
        userRole="teacher"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Enseignants/i }));

    expect(screen.getByText('Alice Martin')).toBeTruthy();
    expect(screen.queryByText('Bob Durand')).toBeNull();
  });

  it('filters teacher students by assigned class and keeps text search combined', () => {
    const schools: School[] = [{ id: 1, name: 'École du Lac', address: '', phone: '' }];
    const years: AcademicYear[] = [{ id: 1, name: '2024-2025', isActive: true, schoolId: 1 }];
    const classes: Class[] = [
      { id: 10, name: 'CM1', schoolId: 1, academicYearId: 1 },
      { id: 20, name: 'CM2', schoolId: 1, academicYearId: 1 },
      { id: 30, name: '6ème', schoolId: 1, academicYearId: 1 },
    ];
    const teachers: Teacher[] = [{ id: 1, userId: 2, name: 'Alice Martin', email: 'alice@example.com', schoolId: 1, classIds: [10, 20], teachingClassIds: [10, 20] }];
    const students: Student[] = [
      { id: 101, firstName: 'Alice', lastName: 'CM1', schoolId: 1, classId: 10, className: 'CM1', parentId: 1 } as Student,
      { id: 102, firstName: 'Bob', lastName: 'CM2', schoolId: 1, classId: 20, className: 'CM2', parentId: 2 } as Student,
      { id: 103, firstName: 'Claire', lastName: 'Sixième', schoolId: 1, classId: 30, className: '6ème', parentId: 3 } as Student,
    ];
    const parents: Parent[] = [];
    const users: User[] = [{ id: 2, uid: 'u2', email: 'alice@example.com', name: 'Alice Martin', role: 'teacher', schoolId: 1 }];

    const storage = window.localStorage as any;
    storage.getItem.mockImplementation((key: string) => {
      if (key === 'ecoletrack_simulated_role') return 'teacher';
      if (key === 'ecoletrack_simulated_user') return JSON.stringify({ uid: 'u2', email: 'alice@example.com', name: 'Alice Martin', schoolId: 1 });
      return null;
    });

    renderWithAuth(
      <AdminView
        userRole="teacher"
        schoolsList={schools}
        yearsList={years}
        classesList={classes}
        teachersList={teachers}
        studentsList={students}
        parentsList={parents}
        usersList={users}
        onAddSchool={async () => ({})}
        onAddYear={() => undefined}
        onAddClass={async () => undefined}
        onAddTeacher={async () => ({})}
        onAddParent={async () => ({})}
        onAddStudent={() => undefined}
        onDeleteClass={() => undefined}
        onDeleteSchool={() => undefined}
        onCreateUser={async () => ({})}
        onUpdateUser={async () => ({})}
        onSetPassword={async () => ({})}
        onDeleteUser={async () => undefined}
        currentSchoolId={1}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Élèves/i }));

    const classFilter = screen.getByLabelText('Classe');
    expect(within(classFilter).queryByText('6ème')).toBeNull();
    expect(screen.getByRole('option', { name: 'CM1' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'CM2' })).toBeTruthy();
    const studentRows = () => screen.getAllByRole('row').map((row) => row.textContent || '');
    expect(studentRows().some((text) => text.includes('Alice') && text.includes('CM1'))).toBe(true);
    expect(studentRows().some((text) => text.includes('Bob') && text.includes('CM2'))).toBe(true);
    expect(studentRows().some((text) => text.includes('Claire'))).toBe(false);

    fireEvent.change(classFilter, { target: { value: '10' } });
    expect(studentRows().some((text) => text.includes('Alice') && text.includes('CM1'))).toBe(true);
    expect(studentRows().some((text) => text.includes('Bob'))).toBe(false);

    const search = screen.getByPlaceholderText(/Rechercher parmi/i);
    fireEvent.change(search, { target: { value: 'Alice' } });
    expect(studentRows().some((text) => text.includes('Alice') && text.includes('CM1'))).toBe(true);
    expect(studentRows().some((text) => text.includes('Bob'))).toBe(false);
  });

  it('saves and reloads an exam mention only while the student is admitted', async () => {
    let savedResult: { resultStatus: string; mention: string | null } = {
      resultStatus: 'ADMITTED',
      mention: 'Bien',
    };
    const batchRequests: Array<{ results: Array<{ resultStatus: string; mention: string | null }> }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/class-exam-configurations')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/api/exam-results/batch') && init?.method === 'PUT') {
        const payload = JSON.parse(String(init.body));
        batchRequests.push(payload);
        savedResult = payload.results[0];
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/api/exam-results?')) {
        return new Response(JSON.stringify([{
          id: 101,
          firstName: 'Alice',
          lastName: 'Dupont',
          result: { id: 501, ...savedResult },
        }]), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    try {
      renderWithAuth(
        <AdminView
          userRole="school_admin"
          schoolsList={[{ id: 1, name: 'École du Lac', address: '', phone: '' }]}
          yearsList={[{ id: 1, name: '2025-2026', isActive: true, schoolId: 1 }]}
          classesList={[{ id: 10, name: '3ème A', schoolId: 1, academicYearId: 1 }]}
          teachersList={[]}
          studentsList={[]}
          parentsList={[]}
          usersList={[]}
          onAddSchool={async () => ({})}
          onAddYear={() => undefined}
          onAddClass={async () => undefined}
          onAddTeacher={async () => ({})}
          onAddParent={async () => ({})}
          onAddStudent={() => undefined}
          onDeleteClass={() => undefined}
          onDeleteSchool={() => undefined}
          currentSchoolId={1}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
      fireEvent.change(screen.getByRole('combobox', { name: 'Année scolaire de l’examen' }), { target: { value: '1' } });
      fireEvent.change(screen.getByRole('combobox', { name: 'Classe d’examen' }), { target: { value: '10' } });

      const mentionSelect = await screen.findByRole('combobox', { name: 'Mention de Alice Dupont' }) as HTMLSelectElement;
      expect(mentionSelect.value).toBe('Bien');
      expect(within(mentionSelect).getAllByRole('option').map((option) => option.textContent)).toEqual([
        'Mention (facultatif)',
        'Passable',
        'Assez bien',
        'Bien',
        'Très bien',
        'Excellent',
      ]);

      fireEvent.change(mentionSelect, { target: { value: 'Excellent' } });
      fireEvent.click(screen.getByRole('button', { name: 'Sauvegarder les résultats' }));
      await waitFor(() => expect(batchRequests).toHaveLength(1));
      expect(batchRequests[0].results[0]).toMatchObject({ resultStatus: 'ADMITTED', mention: 'Excellent' });
      const refreshedMentionSelect = await screen.findByRole('combobox', { name: 'Mention de Alice Dupont' }) as HTMLSelectElement;
      await waitFor(() => expect(refreshedMentionSelect.value).toBe('Excellent'));

      fireEvent.change(screen.getByRole('combobox', { name: 'Résultat de Alice Dupont' }), { target: { value: 'NOT_ADMITTED' } });
      expect(screen.queryByRole('combobox', { name: 'Mention de Alice Dupont' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Sauvegarder les résultats' }));
      await waitFor(() => expect(batchRequests).toHaveLength(2));
      expect(batchRequests[1].results[0]).toMatchObject({ resultStatus: 'NOT_ADMITTED', mention: null });
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
