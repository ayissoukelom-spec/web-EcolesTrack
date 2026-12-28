// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SimulatorHeader from './SimulatorHeader';

const mockAuthState = vi.hoisted(() => ({
  user: { id: 1, uid: 'super-admin', email: 'super@example.test', name: 'Super Admin' } as {
    id: number;
    uid: string;
    email: string;
    name: string;
    schoolId?: number;
  },
  role: 'super_admin',
  token: 'access-token' as string | null,
  activeSchoolId: null as number | null,
}));

vi.mock('../contexts/AuthContext.tsx', () => ({
  useAuth: () => mockAuthState,
}));

const schools = [
  { id: 25, name: 'École A', address: '', phone: '' },
  { id: 26, name: 'École B', address: '', phone: '' },
];

const subjectsBySchool: Record<string, any[]> = {
  '25': [
    { id: 501, name: 'Mathématiques', schoolId: null, status: 'approved' },
    { id: 502, name: 'Français', schoolId: null, status: 'approved' },
  ],
  '26': [
    { id: 501, name: 'Mathématiques', schoolId: null, status: 'approved' },
    { id: 503, name: 'Physique', schoolId: null, status: 'approved' },
  ],
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockApi(
  subjectRows: Record<string, any[]> = subjectsBySchool,
  classRowsBySchool: Record<string, any[]> = {},
) {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), window.location.origin);
    requests.push({ url: url.toString(), init });

    if (url.pathname === '/api/classes') {
      const schoolId = url.searchParams.get('schoolId') || '';
      return jsonResponse(classRowsBySchool[schoolId] || [
        { id: 53, name: 'Classe de test', schoolId: Number(schoolId) },
      ]);
    }
    if (url.pathname === '/api/subjects') {
      return jsonResponse(subjectRows[url.searchParams.get('schoolId') || ''] || []);
    }
    if (url.pathname === '/api/admin/users') {
      const payload = JSON.parse(String(init?.body));
      return jsonResponse({
        id: 80,
        uid: payload.role === 'parent' ? 'sim_parent_80' : 'sim_teacher_80',
        name: payload.name,
        email: payload.email,
        phone: payload.phone,
        role: payload.role,
        temporaryPassword: 'K7mP4xQ8',
        mustReset: true,
      }, 201);
    }
    return jsonResponse([]);
  });
  return requests;
}

function renderHeader(props: {
  onRefreshData?: () => void | Promise<void>;
  onLogout?: () => void;
  approvedSubjectsList?: Array<{ id: number; name: string; status?: string }>;
  currentRole?: string;
} = {}) {
  return render(
    <SimulatorHeader
      currentRole={props.currentRole || 'super_admin'}
      schoolsList={schools as any}
      classesList={[]}
      teachersList={[]}
      usersList={[]}
      studentsList={[]}
      parentsList={[]}
      yearsList={[]}
      approvedSubjectsList={props.approvedSubjectsList || []}
      onRoleChange={() => undefined}
      onRefreshData={props.onRefreshData || (() => undefined)}
      isSyncing={false}
      onLogout={props.onLogout}
    />,
  );
}

function mockAuthorizedMemberships(memberships: Array<{
  schoolId: number;
  role: string;
  isActive?: boolean | null;
}>) {
  const requests: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), window.location.origin);
    requests.push(url.pathname);
    if (url.pathname === '/api/auth/schools') {
      return jsonResponse({
        schools,
        memberships,
        isSuperAdmin: mockAuthState.role === 'super_admin',
      });
    }
    return jsonResponse([]);
  });
  return requests;
}

function openProfileMenu() {
  fireEvent.click(document.getElementById('btn-sim-profile')!);
}

function renderLocalRoleHeader(activeSchoolId: number | null) {
  mockAuthState.user = {
    id: 1,
    uid: 'teacher-user',
    email: 'teacher@example.test',
    name: 'Teacher',
  };
  mockAuthState.role = 'teacher';
  mockAuthState.token = 'access-token';
  mockAuthState.activeSchoolId = activeSchoolId;
  return renderHeader();
}

function openCreateAccount() {
  const profileButton = document.getElementById('btn-sim-profile');
  if (!profileButton) throw new Error('Bouton profil absent');
  fireEvent.click(profileButton);
  fireEvent.click(screen.getByRole('button', { name: /Créer un compte/ }));
}

function selectAccountRole(role: string) {
  const roleSelect = screen.getAllByRole('combobox').find((element) => (
    element instanceof HTMLSelectElement
    && Array.from(element.options).some((option) => option.value === role)
  ));
  if (!roleSelect) throw new Error(`Rôle ${role} absent du formulaire`);
  fireEvent.change(roleSelect, { target: { value: role } });
}

function selectSchool(schoolId: number) {
  const schoolSelect = screen.getAllByRole('combobox').find((element) => (
    element instanceof HTMLSelectElement
    && Array.from(element.options).some((option) => option.value === String(schoolId))
  ));
  if (!schoolSelect) throw new Error(`École ${schoolId} absente du formulaire`);
  fireEvent.change(schoolSelect, { target: { value: String(schoolId) } });
}

async function selectTestClass() {
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Classe de test' }));
}

function fillRequiredTeacherFields() {
  fireEvent.change(screen.getByPlaceholderText('Dupont'), { target: { value: 'Dupont' } });
  fireEvent.change(screen.getByPlaceholderText('Jean'), { target: { value: 'Jean' } });
  fireEvent.change(screen.getByPlaceholderText('email@exemple.fr'), { target: { value: 'jean@example.test' } });
  fireEvent.change(screen.getByPlaceholderText('90000000'), { target: { value: '90000000' } });
  const genderSelect = screen.getAllByRole('combobox').find((element) => (
    element instanceof HTMLSelectElement && element.querySelector('option[value="M"]')
  ));
  if (!genderSelect) throw new Error('Sélecteur de sexe absent');
  fireEvent.change(genderSelect, { target: { value: 'M' } });
}

describe('password change entry for authenticated Web roles', () => {
  afterEach(() => cleanup());

  it.each(['super_admin', 'school_admin', 'school_accountant', 'teacher', 'surveillant', 'parent'])(
    'shows the self-service password option for %s',
    async (role) => {
      mockAuthState.role = role;
      mockApi();
      renderHeader({ currentRole: role });
      const profileButton = document.getElementById('btn-sim-profile');
      if (!profileButton) throw new Error('Profile menu button missing');
      fireEvent.click(profileButton);
      expect(await screen.findByRole('button', { name: 'Modifier mon mot de passe' })).toBeTruthy();
    },
  );
});

describe('SimulatorHeader Super Admin teacher account subjects', () => {
  beforeEach(() => {
    mockAuthState.user = { id: 1, uid: 'super-admin', email: 'super@example.test', name: 'Super Admin' };
    mockAuthState.role = 'super_admin';
    mockAuthState.token = 'access-token';
    mockAuthState.activeSchoolId = null;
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

  it('shows one option when the school-scoped response repeats a subject ID', async () => {
    mockApi({
      '25': [
        { id: 501, name: 'Mathématiques', status: 'approved' },
        { id: 501, name: 'Mathématiques', status: 'approved' },
      ],
    });
    renderHeader();
    openCreateAccount();
    selectSchool(25);

    expect(await screen.findAllByRole('checkbox', { name: 'Mathématiques' })).toHaveLength(1);
  });

  it('requests and displays only the selected school approved subjects', async () => {
    const requests = mockApi();
    renderHeader();
    openCreateAccount();
    selectSchool(25);

    expect(await screen.findByRole('checkbox', { name: 'Français' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Mathématiques' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Physique' })).toBeNull();
    expect(requests.some(({ url }) => url.includes('/api/subjects?schoolId=25&approvedOnly=true'))).toBe(true);
  });

  it('removes selected subjects unavailable after changing schools', async () => {
    mockApi();
    renderHeader();
    openCreateAccount();
    selectSchool(25);

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Mathématiques' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Français' }));
    selectSchool(26);

    const physics = await screen.findByRole('checkbox', { name: 'Physique' });
    expect(physics).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Français' })).toBeNull();
    expect((screen.getByRole('checkbox', { name: 'Mathématiques' }) as HTMLInputElement).checked).toBe(true);
  });

  it('sends each selected subject ID once in the account creation payload', async () => {
    const requests = mockApi({
      '25': [
        { id: 501, name: 'Mathématiques', status: 'approved' },
        { id: 501, name: 'Mathématiques', status: 'approved' },
      ],
    });
    renderHeader();
    openCreateAccount();
    selectSchool(25);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Mathématiques' }));
    await selectTestClass();
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter une affectation' }));
    fireEvent.change(screen.getByLabelText('Classe de l’affectation 1'), { target: { value: '53' } });
    fireEvent.change(screen.getByLabelText('Matière de l’affectation 1'), { target: { value: '501' } });
    expect(screen.getByText('Affectations retenues :')).toBeTruthy();
    expect(screen.getByText('Classe de test — Mathématiques')).toBeTruthy();
    fillRequiredTeacherFields();
    fireEvent.click(screen.getByRole('button', { name: 'Créer' }));

    await waitFor(() => expect(requests.some(({ url }) => url.includes('/api/admin/users'))).toBe(true));
    const createRequest = requests.find(({ url }) => url.includes('/api/admin/users'));
    const payload = JSON.parse(String(createRequest?.init?.body));
    expect(payload).toMatchObject({
      role: 'teacher',
      schoolId: 25,
      subjectIds: [501],
      teachingAssignments: [{ classId: 53, subjectId: 501 }],
    });
  });

  it('creates several explicitly selected class-subject pairs without inferring combinations', async () => {
    const requests = mockApi(subjectsBySchool, {
      '25': [
        { id: 53, name: 'Classe A', schoolId: 25 },
        { id: 54, name: 'Classe B', schoolId: 25 },
      ],
    });
    renderHeader();
    openCreateAccount();
    selectSchool(25);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Mathématiques' }));
    await screen.findByRole('checkbox', { name: 'Classe A' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Classe A' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Classe B' }));

    fireEvent.click(screen.getByRole('button', { name: 'Ajouter une affectation' }));
    fireEvent.change(screen.getByLabelText('Classe de l’affectation 1'), { target: { value: '53' } });
    fireEvent.change(screen.getByLabelText('Matière de l’affectation 1'), { target: { value: '501' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter une affectation' }));
    fireEvent.change(screen.getByLabelText('Classe de l’affectation 2'), { target: { value: '54' } });
    fireEvent.change(screen.getByLabelText('Matière de l’affectation 2'), { target: { value: '502' } });
    fillRequiredTeacherFields();
    fireEvent.click(screen.getByRole('button', { name: 'Créer' }));

    await waitFor(() => expect(requests.some(({ url }) => url.includes('/api/admin/users'))).toBe(true));
    const createRequest = requests.find(({ url }) => url.includes('/api/admin/users'));
    const payload = JSON.parse(String(createRequest?.init?.body));
    expect(payload.teachingAssignments).toEqual([
      { classId: 53, subjectId: 501 },
      { classId: 54, subjectId: 502 },
    ]);
  });

  it('allows creating a teacher without exact assignments and warns explicitly', async () => {
    const requests = mockApi();
    renderHeader();
    openCreateAccount();
    selectSchool(25);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Mathématiques' }));
    await selectTestClass();
    expect(screen.getByRole('status')).toHaveTextContent(/Aucune affectation pédagogique exacte n’est définie/i);
    fillRequiredTeacherFields();
    fireEvent.click(screen.getByRole('button', { name: 'Créer' }));

    await waitFor(() => expect(requests.some(({ url }) => url.includes('/api/admin/users'))).toBe(true));
    const createRequest = requests.find(({ url }) => url.includes('/api/admin/users'));
    const payload = JSON.parse(String(createRequest?.init?.body));
    expect(payload.teachingAssignments).toEqual([]);
  });

  it('limits the editor to the selected school classes and subjects and clears stale pairs', async () => {
    const requests = mockApi({
      '25': [{ id: 501, name: 'Mathématiques', schoolId: 25, status: 'approved' }],
      '26': [{ id: 503, name: 'Physique', schoolId: 26, status: 'approved' }],
    }, {
      '25': [{ id: 53, name: 'Classe A', schoolId: 25 }],
      '26': [{ id: 54, name: 'Classe B', schoolId: 26 }],
    });
    renderHeader();
    openCreateAccount();
    selectSchool(25);
    await screen.findByRole('checkbox', { name: 'Classe A' });
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter une affectation' }));
    fireEvent.change(screen.getByLabelText('Classe de l’affectation 1'), { target: { value: '53' } });
    fireEvent.change(screen.getByLabelText('Matière de l’affectation 1'), { target: { value: '501' } });

    selectSchool(26);
    await screen.findByRole('checkbox', { name: 'Classe B' });
    await screen.findByRole('checkbox', { name: 'Physique' });
    expect(screen.queryByRole('checkbox', { name: 'Classe A' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Mathématiques' })).toBeNull();
    expect(screen.queryByLabelText('Classe de l’affectation 1')).toBeNull();
    expect(requests.some(({ url }) => url.includes('/api/classes?schoolId=25'))).toBe(true);
    expect(requests.some(({ url }) => url.includes('/api/classes?schoolId=26'))).toBe(true);
  });

  it('uses stable approved subject IDs for a school-admin teacher assignment', async () => {
    mockAuthState.user = {
      id: 2,
      uid: 'school-admin',
      email: 'admin@example.test',
      name: 'School Admin',
      schoolId: 25,
    };
    mockAuthState.role = 'school_admin';
    const requests = mockApi(subjectsBySchool, {
      '25': [{ id: 53, name: 'Classe A', schoolId: 25 }],
    });
    renderHeader({
      currentRole: 'school_admin',
      approvedSubjectsList: [
        { id: 501, name: 'Mathématiques', status: 'approved' },
        { id: 502, name: 'Français', status: 'approved' },
      ],
    });
    openCreateAccount();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Classe A' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mathématiques' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter une affectation' }));
    fireEvent.change(screen.getByLabelText('Classe de l’affectation 1'), { target: { value: '53' } });
    fireEvent.change(screen.getByLabelText('Matière de l’affectation 1'), { target: { value: '501' } });
    fillRequiredTeacherFields();
    fireEvent.click(screen.getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(requests.some(({ url }) => url.includes('/api/admin/users'))).toBe(true));
    const createRequest = requests.find(({ url }) => url.includes('/api/admin/users'));
    const payload = JSON.parse(String(createRequest?.init?.body));
    expect(payload).toMatchObject({
      schoolId: 25,
      teachingAssignments: [{ classId: 53, subjectId: 501 }],
    });
  });

  it('shows and copies the generated temporary password after profile teacher creation', async () => {
    const requests = mockApi();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    renderHeader();
    openCreateAccount();
    selectSchool(25);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Mathématiques' }));
    await selectTestClass();
    fillRequiredTeacherFields();
    fireEvent.click(screen.getByRole('button', { name: 'Créer' }));

    const temporaryPassword = 'K7mP4xQ8';
    expect(await screen.findByTestId('created-temporary-password')).toHaveTextContent(temporaryPassword);
    expect(screen.getByText('Mot de passe temporaire')).toBeTruthy();
    expect(screen.getByText(/choisir un nouveau mot de passe lors de sa première connexion/i)).toBeTruthy();
    expect(screen.getByText(/jean@example\.test/)).toBeTruthy();
    expect(screen.queryByText(/sim_teacher_80/)).toBeNull();

    const createRequest = requests.find(({ url }) => url.includes('/api/admin/users'));
    const payload = JSON.parse(String(createRequest?.init?.body));
    expect(payload.role).toBe('teacher');
    expect(payload.email).toBe('jean@example.test');
    expect(payload).not.toHaveProperty('password');
    expect(screen.queryByDisplayValue('123456')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Copier' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(temporaryPassword));
    expect(await screen.findByRole('status')).toHaveTextContent('copié');

    fireEvent.click(screen.getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByTestId('created-temporary-password')).toBeNull();
  });

  it('keeps the generated password visible if refreshing data fails after account creation', async () => {
    mockApi();
    renderHeader({ onRefreshData: () => Promise.reject(new Error('refresh failed')) });
    openCreateAccount();
    selectSchool(25);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Mathématiques' }));
    await selectTestClass();
    fillRequiredTeacherFields();
    fireEvent.click(screen.getByRole('button', { name: 'Créer' }));

    expect(await screen.findByTestId('created-temporary-password')).toHaveTextContent('K7mP4xQ8');
    expect(await screen.findByText(/Le compte est créé\. Le rechargement des données a échoué/i)).toBeTruthy();
  });

  it('creates a parent without an email and sends null in the payload', async () => {
    const requests = mockApi();
    renderHeader();
    openCreateAccount();
    selectAccountRole('parent');

    const emailLabel = screen.getByText('Email').closest('label');
    expect(emailLabel).toBeTruthy();
    expect(within(emailLabel as HTMLElement).queryByText('*')).toBeNull();

    selectSchool(25);
    const parentTypeSelect = screen.getAllByRole('combobox').find((element) => (
      element instanceof HTMLSelectElement
      && Array.from(element.options).some((option) => option.value === 'pere')
    ));
    if (!parentTypeSelect) throw new Error('Sélecteur du lien parental absent');
    fireEvent.change(parentTypeSelect, { target: { value: 'pere' } });
    fireEvent.change(screen.getByPlaceholderText('90000000'), { target: { value: '90000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Créer' }));

    await waitFor(() => expect(requests.some(({ url }) => url.includes('/api/admin/users'))).toBe(true));
    const createRequest = requests.find(({ url }) => url.includes('/api/admin/users'));
    const payload = JSON.parse(String(createRequest?.init?.body));
    expect(payload).toMatchObject({ role: 'parent', schoolId: 25, email: null });
    expect(screen.queryByText('L’email est requis')).toBeNull();
    expect(await screen.findByText(/\(\+22890000000\)/)).toBeTruthy();
    expect(screen.queryByText(/sim_parent_80/)).toBeNull();
  });

  it('creates a parent when an email is provided', async () => {
    const requests = mockApi();
    renderHeader();
    openCreateAccount();
    selectAccountRole('parent');
    selectSchool(25);

    const parentTypeSelect = screen.getAllByRole('combobox').find((element) => (
      element instanceof HTMLSelectElement
      && Array.from(element.options).some((option) => option.value === 'pere')
    ));
    if (!parentTypeSelect) throw new Error('Sélecteur du lien parental absent');
    fireEvent.change(parentTypeSelect, { target: { value: 'pere' } });
    fireEvent.change(screen.getByPlaceholderText('email@exemple.fr'), { target: { value: 'parent@example.test' } });
    fireEvent.change(screen.getByPlaceholderText('90000000'), { target: { value: '90000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Créer' }));

    await waitFor(() => expect(requests.some(({ url }) => url.includes('/api/admin/users'))).toBe(true));
    const createRequest = requests.find(({ url }) => url.includes('/api/admin/users'));
    const payload = JSON.parse(String(createRequest?.init?.body));
    expect(payload).toMatchObject({ role: 'parent', email: 'parent@example.test' });
    expect(await screen.findByText(/\(\+22890000000\)/)).toBeTruthy();
    expect(screen.queryByText(/sim_parent_80/)).toBeNull();
  });

  it('creates a school_admin without an academic year when none is selected', async () => {
    const requests = mockApi();
    renderHeader();
    openCreateAccount();
    selectAccountRole('school_admin');
    selectSchool(25);
    fireEvent.change(screen.getByPlaceholderText('Dupont'), { target: { value: 'Admin' } });
    fireEvent.change(screen.getByPlaceholderText('Jean'), { target: { value: 'École' } });
    fireEvent.change(screen.getByPlaceholderText('email@exemple.fr'), { target: { value: 'admin@ecole.test' } });
    fireEvent.change(screen.getByPlaceholderText('90000000'), { target: { value: '90000000' } });

    const academicYearLabel = screen.getByText('Année scolaire (facultative)').closest('label');
    expect(academicYearLabel).toBeTruthy();
    expect(within(academicYearLabel as HTMLElement).queryByText('*')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Créer' }));

    await waitFor(() => expect(requests.some(({ url }) => url.includes('/api/admin/users'))).toBe(true));
    const createRequest = requests.find(({ url }) => url.includes('/api/admin/users'));
    const payload = JSON.parse(String(createRequest?.init?.body));
    expect(payload).toMatchObject({ role: 'school_admin', schoolId: 25 });
    expect(payload).not.toHaveProperty('academicYearId');
  });

  it.each([
    ['teacher', 'Enseignant'],
    ['school_admin', 'Administrateur'],
  ])('%s still requires an email and displays the required marker', async (role) => {
    const requests = mockApi();
    renderHeader();
    openCreateAccount();
    selectAccountRole(role);

    const emailLabel = screen.getByText('Email').closest('label');
    expect(emailLabel).toBeTruthy();
    expect(within(emailLabel as HTMLElement).getByText('*')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('90000000'), { target: { value: '90000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Créer' }));

    expect(await screen.findByText('L’email est requis')).toBeTruthy();
    expect(requests.some(({ url }) => url.includes('/api/admin/users'))).toBe(false);
  });

  it('switches an authenticated account to an assigned local function without logging out', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const onLogout = vi.fn();
    mockAuthState.user = {
      id: 1,
      uid: 'teacher-user',
      email: 'teacher@example.test',
      name: 'Teacher',
    };
    mockAuthState.role = 'teacher';
    mockAuthState.activeSchoolId = 25;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), window.location.origin);
      requests.push({ url: url.toString(), init });
      if (url.pathname === '/api/auth/schools') {
        return jsonResponse({
          schools: [{ id: 25, name: 'École A', isSuspended: false }],
          memberships: [
            { membershipId: 7, schoolId: 25, role: 'teacher', isActive: true },
            { membershipId: 8, schoolId: 25, role: 'school_admin', isActive: true },
          ],
          isSuperAdmin: false,
        });
      }
      if (url.pathname === '/api/auth/context/active') {
        return jsonResponse({ token: 'teacher-context-token', role: 'teacher', schoolId: 25 });
      }
      return jsonResponse([]);
    });

    renderHeader({ onLogout });
    fireEvent.click(document.getElementById('btn-sim-profile')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Changer d’espace' }));

    const teacherChoice = await screen.findByRole('button', { name: /teacher.*École A/i });
    fireEvent.click(teacherChoice);

    await waitFor(() => {
      expect(localStorage.setItem).toHaveBeenCalledWith('ecoletrack_jwt_access', 'teacher-context-token');
      expect(localStorage.setItem).toHaveBeenCalledWith('ecoletrack_active_school_id', '25');
      expect(localStorage.setItem).toHaveBeenCalledWith('ecoletrack_simulated_role', 'teacher');
    });
    const transition = requests.find(({ url }) => url.endsWith('/api/auth/context/active'));
    expect(JSON.parse(String(transition?.init?.body))).toEqual({ kind: 'local', schoolId: 25, role: 'teacher' });
    expect(onLogout).not.toHaveBeenCalled();
    expect(requests
      .filter(({ init }) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(init?.method || 'GET'))
      .map(({ url }) => new URL(url).pathname))
      .toEqual(['/api/auth/context/active']);
  });

  it('hides the access switcher when the active school has one function, regardless of other schools', async () => {
    const requests = mockAuthorizedMemberships([
      { schoolId: 25, role: 'teacher', isActive: true },
      { schoolId: 26, role: 'parent', isActive: true },
    ]);
    renderLocalRoleHeader(25);
    await waitFor(() => expect(requests).toContain('/api/auth/schools'));

    openProfileMenu();
    expect(screen.queryByRole('button', { name: 'Changer d’espace' })).toBeNull();
  });

  it.each([
    ['two active functions', ['teacher', 'school_admin']],
    ['several active functions', ['teacher', 'school_admin', 'surveillant']],
  ])('shows the access switcher with %s', async (_description, roles) => {
    const requests = mockAuthorizedMemberships(roles.map((role) => ({
      schoolId: 25,
      role,
      isActive: true,
    })));
    renderLocalRoleHeader(25);
    await waitFor(() => expect(requests).toContain('/api/auth/schools'));

    openProfileMenu();
    expect(screen.getByRole('button', { name: 'Changer d’espace' })).toBeTruthy();
  });

  it('counts distinct roles rather than duplicate memberships', async () => {
    const requests = mockAuthorizedMemberships([
      { schoolId: 25, role: 'teacher', isActive: true },
      { schoolId: 25, role: 'teacher', isActive: true },
    ]);
    renderLocalRoleHeader(25);
    await waitFor(() => expect(requests).toContain('/api/auth/schools'));

    openProfileMenu();
    expect(screen.queryByRole('button', { name: 'Changer d’espace' })).toBeNull();
  });

  it('does not count inactive or removed functions when deciding switcher visibility', async () => {
    const requests = mockAuthorizedMemberships([
      { schoolId: 25, role: 'teacher', isActive: true },
      { schoolId: 25, role: 'school_admin', isActive: false },
      { schoolId: 25, role: 'parent', isActive: false },
    ]);
    renderLocalRoleHeader(25);
    await waitFor(() => expect(requests).toContain('/api/auth/schools'));

    openProfileMenu();
    expect(screen.queryByRole('button', { name: 'Changer d’espace' })).toBeNull();
  });

  it('recalculates visibility when the active school changes', async () => {
    const requests = mockAuthorizedMemberships([
      { schoolId: 25, role: 'teacher', isActive: true },
      { schoolId: 25, role: 'school_admin', isActive: true },
      { schoolId: 26, role: 'parent', isActive: true },
    ]);
    const view = renderLocalRoleHeader(25);
    await waitFor(() => expect(requests.filter((path) => path === '/api/auth/schools')).toHaveLength(1));
    openProfileMenu();
    expect(await screen.findByRole('button', { name: 'Changer d’espace' })).toBeTruthy();

    mockAuthState.activeSchoolId = 26;
    view.rerender(
      <SimulatorHeader
        currentRole="teacher"
        schoolsList={schools as any}
        classesList={[]}
        teachersList={[]}
        usersList={[]}
        studentsList={[]}
        parentsList={[]}
        yearsList={[]}
        approvedSubjectsList={[]}
        onRoleChange={() => undefined}
        onRefreshData={() => undefined}
        isSyncing={false}
      />,
    );

    await waitFor(() => expect(requests.filter((path) => path === '/api/auth/schools')).toHaveLength(2));
    expect(screen.queryByRole('button', { name: 'Changer d’espace' })).toBeNull();
  });

  it('keeps the switcher hidden while active-school permissions are loading', async () => {
    const requests: string[] = [];
    let resolveMemberships!: (response: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), window.location.origin);
      requests.push(url.pathname);
      if (url.pathname !== '/api/auth/schools') return Promise.resolve(jsonResponse([]));
      return new Promise((resolve) => {
        resolveMemberships = resolve;
      });
    });
    renderLocalRoleHeader(25);

    await waitFor(() => expect(requests).toContain('/api/auth/schools'));
    openProfileMenu();
    expect(screen.queryByRole('button', { name: 'Changer d’espace' })).toBeNull();
    resolveMemberships(jsonResponse({
      schools,
      memberships: [
        { schoolId: 25, role: 'teacher', isActive: true },
        { schoolId: 25, role: 'school_admin', isActive: true },
      ],
      isSuperAdmin: false,
    }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Changer d’espace' })).toBeTruthy());
  });
});
