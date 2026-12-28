import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LoginView from './LoginView';
import { markPasswordChanged } from '../lib/api';

const mockOnLogin = vi.fn();

const localStorageMock = (() => {
  const store: Record<string, string> = {};
  return {
    clear() {
      for (const key in store) delete store[key];
    },
    getItem(key: string) {
      return store[key] ?? null;
    },
    setItem(key: string, value: string) {
      store[key] = String(value);
    },
    removeItem(key: string) {
      delete store[key];
    },
  };
})();

function createFetchMock(responses: any[]) {
  const fetchMock = vi.fn();
  responses.forEach((response) => {
    fetchMock.mockResolvedValueOnce({
      ok: response.ok !== false,
      status: response.status ?? 200,
      json: () => Promise.resolve(response.body ?? response),
    } as any);
  });
  return fetchMock;
}

describe('LoginView', () => {
  beforeEach(() => {
    cleanup();
    mockOnLogin.mockClear();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorageMock,
    });
    localStorageMock.clear();
  });

  it('explains which account types can sign in with a phone number', () => {
    render(<LoginView onLogin={mockOnLogin} />);

    expect(screen.getByText(
      'Le numéro de téléphone est réservé à la connexion des parents. Pour les autres comptes (enseignant, administrateur, surveillant), utilisez votre adresse e-mail.',
    )).toBeTruthy();
  });

  it('shows the one-time password-change message only after the success marker exists', async () => {
    render(<LoginView onLogin={mockOnLogin} />);
    expect(screen.queryByText(/Toutes vos anciennes sessions ont été fermées/)).toBeNull();
    cleanup();
    markPasswordChanged();
    render(<LoginView onLogin={mockOnLogin} />);
    expect(await screen.findByText(/Mot de passe modifié avec succès\. Toutes vos anciennes sessions ont été fermées\./)).toBeTruthy();
    expect(sessionStorage.getItem('ecoletrack_password_changed_flash')).toBeNull();
  });

  it('stores JWT token from local-login response', async () => {
    window.fetch = createFetchMock([
      { id: 1, uid: 'user_1', email: 'test@example.com', name: 'Test User', role: 'parent', token: 'jwt-token', mustReset: false },
      {},
    ]);

    render(<LoginView onLogin={mockOnLogin} />);

    fireEvent.change(screen.getByRole('textbox', { name: /Email ou numéro de téléphone/i }), { target: { value: 'test@example.com' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i, { selector: 'input' }), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));

    await waitFor(() => {
      expect(localStorage.getItem('ecoletrack_jwt_access')).toBe('jwt-token');
    });
    expect(JSON.parse((window.fetch as any).mock.calls[0][1].body)).toEqual({ identifier: 'test@example.com', password: '123456' });
  });

  it('activates the single active school function directly after login', async () => {
    window.fetch = createFetchMock([
      { id: 3, uid: 'user_3', email: 'parent@example.com', name: 'Parent', role: 'parent', token: 'initial-jwt', mustReset: false },
      {
        schools: [{ id: 5, name: 'École A', isSuspended: false }],
        memberships: [
          { membershipId: 31, schoolId: 5, role: 'parent', isActive: true },
          { membershipId: 32, schoolId: 5, role: 'teacher', isActive: false },
        ],
      },
      { token: 'parent-context-jwt', role: 'parent', schoolId: 5 },
      {},
    ]);

    render(<LoginView onLogin={mockOnLogin} />);
    fireEvent.change(screen.getByRole('textbox', { name: /Email ou numéro de téléphone/i }), { target: { value: 'parent@example.com' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i, { selector: 'input' }), { target: { value: 'password' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));

    await waitFor(() => {
      expect(mockOnLogin).toHaveBeenCalledWith('parent');
      expect(localStorage.getItem('ecoletrack_jwt_access')).toBe('parent-context-jwt');
    });
    expect(screen.queryByText('Choisir votre espace')).toBeNull();
    const contextRequest = (window.fetch as any).mock.calls.find(
      (call: any[]) => call[1]?.body && JSON.parse(call[1].body).kind === 'local',
    );
    expect(JSON.parse(contextRequest[1].body)).toEqual({ kind: 'local', schoolId: 5, role: 'parent' });
  });

  it('lets a multi-role account choose an assigned function and activates that context', async () => {
    window.fetch = createFetchMock([
      { id: 8, uid: 'user_8', email: 'multi@example.com', name: 'Multi Role', role: 'parent', token: 'initial-jwt', mustReset: false },
      {
        schools: [{ id: 5, name: 'École A', isSuspended: false }],
        memberships: [
          { membershipId: 31, schoolId: 5, role: 'parent' },
          { membershipId: 32, schoolId: 5, role: 'teacher' },
        ],
      },
      { token: 'teacher-context-jwt', role: 'teacher', schoolId: 5 },
      {},
    ]);

    render(<LoginView onLogin={mockOnLogin} />);
    fireEvent.change(screen.getByRole('textbox', { name: /Email ou numéro de téléphone/i }), { target: { value: 'multi@example.com' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i, { selector: 'input' }), { target: { value: 'password' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));

    const roleSelect = await screen.findByLabelText(/Fonction/i) as HTMLSelectElement;
    fireEvent.change(roleSelect, { target: { value: 'teacher' } });
    fireEvent.click(screen.getByRole('button', { name: /Continuer/i }));

    await waitFor(() => {
      expect(mockOnLogin).toHaveBeenCalledWith('teacher');
      expect(localStorage.getItem('ecoletrack_jwt_access')).toBe('teacher-context-jwt');
    });
    const contextRequest = (window.fetch as any).mock.calls.find(
      (call: any[]) => call[1]?.body && JSON.parse(call[1].body).kind === 'local',
    );
    expect(JSON.parse(contextRequest[1].body)).toEqual({ kind: 'local', schoolId: 5, role: 'teacher' });
  });

  it('lets a single-function multi-school account choose only its school', async () => {
    window.fetch = createFetchMock([
      { id: 11, uid: 'user_11', email: 'multi-school@example.com', name: 'Multi School', role: 'parent', token: 'initial-jwt', mustReset: false },
      {
        schools: [
          { id: 5, name: 'École A', isSuspended: false },
          { id: 9, name: 'École B', isSuspended: false },
        ],
        memberships: [
          { membershipId: 51, schoolId: 5, role: 'parent', isActive: true },
          { membershipId: 91, schoolId: 9, role: 'parent', isActive: true },
        ],
      },
      { token: 'school-b-context-jwt', role: 'parent', schoolId: 9 },
      {},
    ]);

    render(<LoginView onLogin={mockOnLogin} />);
    fireEvent.change(screen.getByRole('textbox', { name: /Email ou numéro de téléphone/i }), { target: { value: 'multi-school@example.com' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i, { selector: 'input' }), { target: { value: 'password' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));

    const schoolSelect = await screen.findByLabelText(/École/i) as HTMLSelectElement;
    expect(screen.queryByLabelText(/Fonction/i)).toBeNull();
    fireEvent.change(schoolSelect, { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: /Continuer/i }));

    await waitFor(() => {
      expect(mockOnLogin).toHaveBeenCalledWith('parent');
      expect(localStorage.getItem('ecoletrack_jwt_access')).toBe('school-b-context-jwt');
    });
    const contextRequest = (window.fetch as any).mock.calls.find(
      (call: any[]) => call[1]?.body && JSON.parse(call[1].body).kind === 'local',
    );
    expect(JSON.parse(contextRequest[1].body)).toEqual({ kind: 'local', schoolId: 9, role: 'parent' });
  });

  it('requires school selection before function selection across schools', async () => {
    window.fetch = createFetchMock([
      { id: 9, uid: 'user_9', email: 'schools@example.com', name: 'Multi School', role: 'parent', token: 'initial-jwt', mustReset: false },
      {
        schools: [
          { id: 5, name: 'École A', isSuspended: false },
          { id: 9, name: 'École B', isSuspended: false },
        ],
        memberships: [
          { membershipId: 51, schoolId: 5, role: 'parent' },
          { membershipId: 91, schoolId: 9, role: 'teacher' },
          { membershipId: 92, schoolId: 9, role: 'surveillant' },
        ],
      },
      { token: 'surveillant-context-jwt', role: 'surveillant', schoolId: 9 },
      {},
    ]);

    render(<LoginView onLogin={mockOnLogin} />);
    fireEvent.change(screen.getByRole('textbox', { name: /Email ou numéro de téléphone/i }), { target: { value: 'schools@example.com' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i, { selector: 'input' }), { target: { value: 'password' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));

    const schoolSelect = await screen.findByLabelText(/École/i) as HTMLSelectElement;
    expect(screen.queryByLabelText(/Fonction/i)).toBeNull();
    fireEvent.change(schoolSelect, { target: { value: '9' } });
    const roleSelect = await screen.findByLabelText(/Fonction/i) as HTMLSelectElement;
    fireEvent.change(roleSelect, { target: { value: 'surveillant' } });
    fireEvent.click(screen.getByRole('button', { name: /Continuer/i }));

    await waitFor(() => expect(mockOnLogin).toHaveBeenCalledWith('surveillant'));
    const contextRequest = (window.fetch as any).mock.calls.find(
      (call: any[]) => call[1]?.body && JSON.parse(call[1].body).kind === 'local',
    );
    expect(JSON.parse(contextRequest[1].body)).toEqual({ kind: 'local', schoolId: 9, role: 'surveillant' });
  });

  it('selects the global context for a super administrator without changing account identity', async () => {
    window.fetch = createFetchMock([
      { id: 10, uid: 'super_10', email: 'super@example.com', name: 'Super Admin', role: 'super_admin', token: 'initial-jwt', mustReset: false },
      { token: 'global-context-jwt', role: 'super_admin', schoolId: null },
      {},
    ]);

    render(<LoginView onLogin={mockOnLogin} />);
    fireEvent.change(screen.getByRole('textbox', { name: /Email ou numéro de téléphone/i }), { target: { value: 'super@example.com' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i, { selector: 'input' }), { target: { value: 'password' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));

    await waitFor(() => {
      expect(mockOnLogin).toHaveBeenCalledWith('super_admin');
      expect(localStorage.getItem('ecoletrack_jwt_access')).toBe('global-context-jwt');
    });
    const contextRequest = (window.fetch as any).mock.calls.find(
      (call: any[]) => call[1]?.body && JSON.parse(call[1].body).kind === 'global',
    );
    expect(JSON.parse(contextRequest[1].body)).toEqual({ kind: 'global' });
  });

  it('does not publish the super administrator before global context and initial sync complete', async () => {
    let resolveContext!: (response: unknown) => void;
    let resolveRegisterSync!: (response: unknown) => void;
    const apiRequests: Array<{ url: string; storedToken: string | null; authorization?: string }> = [];
    window.fetch = vi.fn((input: RequestInfo | URL, options?: RequestInit) => {
      const requestUrl = String(input);
      const pathname = new URL(requestUrl, window.location.origin).pathname;
      if (pathname === '/api/auth/local-login') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({
            id: 10,
            uid: 'super_10',
            email: 'super@example.com',
            name: 'Super Admin',
            role: 'super_admin',
            token: 'initial-jwt',
            mustReset: false,
          }),
        } as Response);
      }

      const headers = options?.headers as Record<string, string> | undefined;
      apiRequests.push({
        url: pathname,
        storedToken: localStorage.getItem('ecoletrack_jwt_access'),
        authorization: headers?.Authorization,
      });
      if (pathname === '/api/auth/context/active') {
        return new Promise((resolve) => {
          resolveContext = resolve;
        });
      }
      if (pathname === '/api/auth/register-or-login') {
        return new Promise((resolve) => {
          resolveRegisterSync = resolve;
        });
      }
      throw new Error(`Unexpected request: ${pathname}`);
    }) as typeof fetch;

    render(<LoginView onLogin={mockOnLogin} />);
    fireEvent.change(screen.getByRole('textbox', { name: /Email ou numéro de téléphone/i }), { target: { value: 'super@example.com' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i, { selector: 'input' }), { target: { value: 'password' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));

    await waitFor(() => expect(resolveContext).toBeTypeOf('function'));
    expect(apiRequests.map(({ url }) => url)).toEqual(['/api/auth/context/active']);
    expect(apiRequests[0].authorization).toBe(`Bearer ${apiRequests[0].storedToken}`);
    expect(apiRequests[0].storedToken).not.toBeNull();
    expect(localStorage.getItem('ecoletrack_simulated_role')).toBeNull();
    expect(localStorage.getItem('ecoletrack_simulated_user')).toBeNull();
    expect(mockOnLogin).not.toHaveBeenCalled();

    resolveContext({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ token: 'global-context-jwt', role: 'super_admin', schoolId: null }),
    });
    await waitFor(() => expect(resolveRegisterSync).toBeTypeOf('function'));
    expect(localStorage.getItem('ecoletrack_jwt_access')).toBe('global-context-jwt');
    expect(localStorage.getItem('ecoletrack_simulated_role')).toBeNull();
    expect(localStorage.getItem('ecoletrack_simulated_user')).toBeNull();
    expect(mockOnLogin).not.toHaveBeenCalled();

    resolveRegisterSync({
      ok: true,
      status: 200,
      json: () => Promise.resolve({}),
    });
    await waitFor(() => expect(mockOnLogin).toHaveBeenCalledWith('super_admin'));

    expect(apiRequests.map(({ url }) => url)).toEqual([
      '/api/auth/context/active',
      '/api/auth/register-or-login',
    ]);
    expect(apiRequests[1].storedToken).toBe(localStorage.getItem('ecoletrack_jwt_access'));
    expect(apiRequests[1].storedToken).not.toBe(apiRequests[0].storedToken);
    expect(apiRequests[1].authorization).toBe(`Bearer ${apiRequests[1].storedToken}`);
    expect(localStorage.getItem('ecoletrack_simulated_role')).toBe('super_admin');
    expect(JSON.parse(localStorage.getItem('ecoletrack_simulated_user') || 'null')).toMatchObject({
      uid: 'super_10',
      role: 'super_admin',
    });
  });

  it('activates a single school administrator context before publishing the account', async () => {
    window.fetch = createFetchMock([
      { id: 12, uid: 'school_admin_12', email: 'admin@example.com', name: 'School Admin', role: 'school_admin', token: 'initial-admin-jwt', mustReset: false },
      {
        schools: [{ id: 7, name: 'École Admin', isSuspended: false }],
        memberships: [{ membershipId: 71, schoolId: 7, role: 'school_admin', isActive: true }],
      },
      { token: 'school-admin-context-jwt', role: 'school_admin', schoolId: 7 },
      {},
    ]);

    render(<LoginView onLogin={mockOnLogin} />);
    fireEvent.change(screen.getByRole('textbox', { name: /Email ou numéro de téléphone/i }), { target: { value: 'admin@example.com' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i, { selector: 'input' }), { target: { value: 'password' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));

    await waitFor(() => {
      expect(mockOnLogin).toHaveBeenCalledWith('school_admin');
      expect(localStorage.getItem('ecoletrack_jwt_access')).toBe('school-admin-context-jwt');
    });
    expect(localStorage.getItem('ecoletrack_simulated_role')).toBe('school_admin');
    expect(JSON.parse(localStorage.getItem('ecoletrack_simulated_user') || 'null')).toMatchObject({
      uid: 'school_admin_12',
      role: 'school_admin',
      schoolId: 7,
    });
  });

  it('submits a phone number in the shared identifier field without email-only browser validation', async () => {
    window.fetch = createFetchMock([
      { id: 2, uid: 'parent_2', email: 'parent@example.com', name: 'Parent Example', role: 'parent', token: 'parent-jwt', mustReset: false },
      {},
    ]);

    render(<LoginView onLogin={mockOnLogin} />);

    const identifierInput = screen.getByRole('textbox', { name: /Email ou numéro de téléphone/i }) as HTMLInputElement;
    expect(identifierInput.tagName).toBe('INPUT');
    expect(identifierInput.type).toBe('text');
    fireEvent.change(identifierInput, { target: { value: '90123456' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i, { selector: 'input' }), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));

    await waitFor(() => expect(localStorage.getItem('ecoletrack_jwt_access')).toBe('parent-jwt'));
    expect(JSON.parse((window.fetch as any).mock.calls[0][1].body)).toEqual({ identifier: '90123456', password: '123456', phoneCountryCode: '+228' });
  });

  it('submits the selected country code so equal local numbers identify different accounts', async () => {
    window.fetch = createFetchMock([
      { id: 3, uid: 'parent_benin', email: 'benin@example.com', name: 'Parent Benin', role: 'parent', token: 'benin-jwt', mustReset: false },
      {},
    ]);

    render(<LoginView onLogin={mockOnLogin} />);
    fireEvent.change(screen.getByLabelText(/Indicatif du pays/i), { target: { value: '+229' } });
    fireEvent.change(screen.getByRole('textbox', { name: /Email ou numéro de téléphone/i }), { target: { value: '78 23 45 67' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i, { selector: 'input' }), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));

    await waitFor(() => expect(localStorage.getItem('ecoletrack_jwt_access')).toBe('benin-jwt'));
    expect(JSON.parse((window.fetch as any).mock.calls[0][1].body)).toEqual({ identifier: '78 23 45 67', password: '123456', phoneCountryCode: '+229' });
  });

  it('allows a parent without email to complete the required password change', async () => {
    window.fetch = createFetchMock([
      {
        id: 35,
        uid: 'parent_without_email',
        email: null,
        name: 'Parent sans email',
        role: 'parent',
        token: 'parent-without-email-jwt',
        mustReset: true,
      },
      { success: true, reauthenticationRequired: false, token: 'fresh-parent-session-jwt' },
      {
        schools: [{ id: 5, name: 'École A', isSuspended: false }],
        memberships: [{ membershipId: 35, schoolId: 5, role: 'parent', isActive: true }],
      },
      { token: 'parent-context-jwt', role: 'parent', schoolId: 5 },
      {},
    ]);

    render(<LoginView onLogin={mockOnLogin} />);

    fireEvent.change(screen.getByRole('textbox', { name: /Email ou numéro de téléphone/i }), { target: { value: '90000035' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i, { selector: 'input' }), { target: { value: 'temporary-password' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));
    expect(await screen.findByText(/Vous devez remplacer le mot de passe par défaut/i)).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Mot de passe actuel/i, { selector: 'input' }), { target: { value: 'temporary-password' } });
    fireEvent.change(screen.getByLabelText(/^Nouveau mot de passe/i, { selector: 'input' }), { target: { value: 'Changed-Password-2026!' } });
    fireEvent.change(screen.getByLabelText(/Confirmer le nouveau mot de passe/i, { selector: 'input' }), { target: { value: 'Changed-Password-2026!' } });
    fireEvent.click(screen.getByRole('button', { name: /Modifier mon mot de passe/i }));

    await waitFor(() => expect(mockOnLogin).toHaveBeenCalledWith('parent'));
    const calls = (window.fetch as any).mock.calls;
    expect(calls).toHaveLength(5);
    expect(JSON.parse(calls[1][1].body)).toEqual({
      currentPassword: 'temporary-password',
      newPassword: 'Changed-Password-2026!',
      confirmPassword: 'Changed-Password-2026!',
    });
    expect(calls[1][1].headers.Authorization).toBe('Bearer parent-without-email-jwt');
    expect(calls[2][1].headers.Authorization).toBe('Bearer fresh-parent-session-jwt');
    expect(JSON.parse(calls[3][1].body)).toEqual({ kind: 'local', schoolId: 5, role: 'parent' });
    expect(calls[3][1].headers.Authorization).toBe('Bearer fresh-parent-session-jwt');
    expect(localStorage.getItem('ecoletrack_jwt_access')).toBe('parent-context-jwt');
  });

  it('preserves school and function selection after a required password change', async () => {
    window.fetch = createFetchMock([
      {
        id: 36,
        uid: 'multi_role_user',
        email: 'multi@example.com',
        name: 'Multi Role',
        role: 'parent',
        token: 'temporary-multi-session-jwt',
        mustReset: true,
      },
      { success: true, reauthenticationRequired: false, token: 'fresh-multi-session-jwt' },
      {
        schools: [{ id: 5, name: 'École A', isSuspended: false }],
        memberships: [
          { membershipId: 36, schoolId: 5, role: 'parent', isActive: true },
          { membershipId: 37, schoolId: 5, role: 'teacher', isActive: true },
        ],
      },
      { token: 'teacher-context-jwt', role: 'teacher', schoolId: 5 },
      {},
    ]);

    render(<LoginView onLogin={mockOnLogin} />);
    fireEvent.change(screen.getByRole('textbox', { name: /Email ou numéro de téléphone/i }), { target: { value: 'multi@example.com' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i, { selector: 'input' }), { target: { value: 'temporary-password' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));

    await screen.findByText(/Vous devez remplacer le mot de passe par défaut/i);
    fireEvent.change(screen.getByLabelText(/Mot de passe actuel/i, { selector: 'input' }), { target: { value: 'temporary-password' } });
    fireEvent.change(screen.getByLabelText(/^Nouveau mot de passe/i, { selector: 'input' }), { target: { value: 'Changed-Password-2026!' } });
    fireEvent.change(screen.getByLabelText(/Confirmer le nouveau mot de passe/i, { selector: 'input' }), { target: { value: 'Changed-Password-2026!' } });
    fireEvent.click(screen.getByRole('button', { name: /Modifier mon mot de passe/i }));

    const roleSelect = await screen.findByLabelText(/Fonction/i) as HTMLSelectElement;
    expect(localStorage.getItem('ecoletrack_jwt_access')).toBe('fresh-multi-session-jwt');
    fireEvent.change(roleSelect, { target: { value: 'teacher' } });
    fireEvent.click(screen.getByRole('button', { name: /Continuer/i }));

    await waitFor(() => expect(mockOnLogin).toHaveBeenCalledWith('teacher'));
    const calls = (window.fetch as any).mock.calls;
    expect(calls).toHaveLength(5);
    expect(calls[2][1].headers.Authorization).toBe('Bearer fresh-multi-session-jwt');
    expect(JSON.parse(calls[3][1].body)).toEqual({ kind: 'local', schoolId: 5, role: 'teacher' });
    expect(calls[3][1].headers.Authorization).toBe('Bearer fresh-multi-session-jwt');
    expect(localStorage.getItem('ecoletrack_jwt_access')).toBe('teacher-context-jwt');
  });

  it('does not store access token when login response is missing token', async () => {
    window.fetch = createFetchMock([
      { id: 1, uid: 'user_1', email: 'test@example.com', name: 'Test User', role: 'parent', mustReset: false },
      {},
    ]);

    render(<LoginView onLogin={mockOnLogin} />);

    fireEvent.change(screen.getByRole('textbox', { name: /Email ou numéro de téléphone/i }), { target: { value: 'test@example.com' } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/i, { selector: 'input' }), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Se connecter/i }));

    await waitFor(() => {
      expect(localStorage.getItem('ecoletrack_jwt_access')).toBeNull();
    });
  });

  it('toggles password visibility when clicking the eye icon', () => {
    render(<LoginView onLogin={mockOnLogin} />);

    const passwordInput = screen.getByLabelText(/Mot de passe/i, { selector: 'input' }) as HTMLInputElement;
    const toggleButton = screen.getByRole('button', { name: /Afficher le mot de passe/i });

    expect(passwordInput.type).toBe('password');

    fireEvent.click(toggleButton);
    expect(passwordInput.type).toBe('text');
    expect(toggleButton.getAttribute('aria-label')).toBe('Masquer le mot de passe');

    fireEvent.click(toggleButton);
    expect(passwordInput.type).toBe('password');
    expect(toggleButton.getAttribute('aria-label')).toBe('Afficher le mot de passe');
  });

  it('keeps the decorative school background hidden from assistive technology', () => {
    const { container } = render(<LoginView onLogin={mockOnLogin} />);
    const decorations = container.querySelector('[aria-hidden="true"]');

    expect(decorations?.getAttribute('style')).toContain('school-doodle-background.png');
    expect(decorations?.className).toContain('absolute inset-0');
    expect(decorations?.className).toContain('bg-repeat');
    expect(decorations?.className).toContain('bg-[length:360px_auto]');
    expect(decorations?.className).toContain('md:bg-[length:640px_auto]');

    const imagePreload = document.querySelector('link[rel="preload"][as="image"]');
    expect(imagePreload?.getAttribute('href')).toBe('/images/school-doodle-background.png');
    expect(imagePreload?.getAttribute('fetchpriority')).toBe('high');
  });

  it('displays the session expired message when redirected after 401', () => {
    localStorage.setItem('ecoletrack_session_expired_message', 'Votre session a expiré. Veuillez vous reconnecter.');
    render(<LoginView onLogin={mockOnLogin} />);
    expect(screen.getByText(/Votre session a expiré/i)).toBeTruthy();
  });});\n