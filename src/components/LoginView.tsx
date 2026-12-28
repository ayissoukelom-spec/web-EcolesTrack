import React, { useEffect, useState } from 'react';
import { apiFetch, clearAuthSession, setActiveSchoolId, setSimulatedRole, setSimulatedUser, getSessionExpiredMessage, clearSessionExpiredMessage, consumePasswordChangedMessage } from '../lib/api.ts';
import ChangePasswordView from './ChangePasswordView';
import RequiredLabel from './RequiredLabel';
import logoImage from '../assets/logo.png';
import togoFlag from '../assets/flags/togo_drap.jpg';
import SchoolSuspensionNotice from './SchoolSuspensionNotice';

const ACCESS_TOKEN_STORAGE_KEY = 'ecoletrack_jwt_access';

interface Props {
  onLogin: (role: string) => void;
}

function persistAccessToken(token: unknown) {
  if (typeof token === 'string' && token.trim()) {
    localStorage.setItem(ACCESS_TOKEN_STORAGE_KEY, token);
    return;
  }
  localStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
}

export default function LoginView({ onLogin }: Props) {
  const [identifier, setIdentifier] = useState('');
  const [phoneCountryCode, setPhoneCountryCode] = useState('+228');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [schools, setSchools] = useState<Array<{ id: number; name: string; isSuspended: boolean }>>([]);
  const [memberships, setMemberships] = useState<Array<{
    membershipId: number;
    schoolId: number;
    role: string;
    isActive?: boolean | null;
  }>>([]);
  const [selectedSchoolId, setSelectedSchoolId] = useState<number | ''>('');
  const [selectedRole, setSelectedRole] = useState('');
  const [loggedInUser, setLoggedInUser] = useState<any | null>(null);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [selectionPending, setSelectionPending] = useState(false);
  const [schoolsLoading, setSchoolsLoading] = useState(false);
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<string | null>(null);

  useEffect(() => {
    const message = consumePasswordChangedMessage() ?? getSessionExpiredMessage();
    if (message) {
      setSessionExpiredMessage(message);
      clearSessionExpiredMessage();
    }
  }, []);

  const loadSchools = async () => {
    setSchoolsLoading(true);
    try {
      const data = await apiFetch('/api/auth/schools');
      const activeMemberships = (data.memberships || [])
        .filter((membership: { isActive?: boolean | null }) => membership.isActive !== false);
      setSchools(data.schools || []);
      setMemberships(activeMemberships);
      if (data.activeSchoolId != null) {
        setSelectedSchoolId(data.activeSchoolId);
      } else {
        const availableSchoolIds = [...new Set<number>(
          activeMemberships.map((membership: { schoolId: number }) => membership.schoolId),
        )];
        setSelectedSchoolId(availableSchoolIds.length === 1 ? availableSchoolIds[0] : '');
      }
      setSelectedRole(data.activeRole || '');
      return { ...data, memberships: activeMemberships };
    } finally {
      setSchoolsLoading(false);
    }
  };

  const activateContext = async (
    selection: { kind: 'global' } | { kind: 'local'; schoolId: number; role: string },
    account: any = loggedInUser,
  ) => {
    try {
      const result = await apiFetch('/api/auth/context/active', {
        method: 'POST',
        body: JSON.stringify(selection),
      });
      if (typeof result?.token !== 'string' || !result.token) {
        throw new Error('Le serveur n’a pas émis de jeton pour ce nouvel espace.');
      }
      persistAccessToken(result.token);
      await apiFetch('/api/auth/register-or-login', { method: 'POST' });
      setActiveSchoolId(result.schoolId ?? null);
      setSimulatedRole(result.role);
      setSimulatedUser({
        id: account?.id,
        uid: account?.uid || `local_${Date.now()}`,
        email: account?.email,
        name: account?.name,
        role: result.role,
        schoolId: result.schoolId ?? undefined,
      });
      window.history.pushState(null, '', '/');
      onLogin(result.role);
    } catch (activationError) {
      clearAuthSession();
      setLoggedInUser(null);
      setSelectionPending(false);
      throw activationError;
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    let authenticatedSessionStarted = false;
    try {
      const response = await fetch('/api/auth/local-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier,
          password,
          ...(!identifier.trim().includes('@') ? { phoneCountryCode } : {}),
        }),
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Échec de la connexion');
      }

      const user = await response.json();
      clearAuthSession();
      setLoggedInUser(user);
      persistAccessToken(user.token);
      authenticatedSessionStarted = true;

      if (user.mustReset) {
        setShowChangePassword(true);
        setLoading(false);
        return;
      }

      if (user.role === 'super_admin') {
        await activateContext({ kind: 'global' }, user);
        return;
      }

      const schoolData = await loadSchools();
      const availableSchoolIds = [...new Set<number>(
        (schoolData.memberships || []).map((membership: { schoolId: number }) => membership.schoolId),
      )];
      if (availableSchoolIds.length > 1) {
        setSelectionPending(true);
        return;
      }

      const schoolId = availableSchoolIds[0];
      const roles = (schoolData.memberships || [])
        .filter((membership: { schoolId: number }) => membership.schoolId === schoolId)
        .map((membership: { role: string }) => membership.role);
      if (schoolId != null && roles.length === 1) {
        await activateContext({ kind: 'local', schoolId, role: roles[0] }, user);
        return;
      }

      setSelectionPending(true);
    } catch (err: any) {
      if (authenticatedSessionStarted) {
        clearAuthSession();
        setLoggedInUser(null);
        setSelectionPending(false);
      }
      setError(err?.message || 'Échec de la connexion');
    } finally {
      setLoading(false);
    }
  };

  const confirmSchoolSelection = async () => {
    if (!selectedSchoolId) {
      setError('Choisissez une école pour continuer.');
      return;
    }

    setError(null);
    setLoading(true);
    try {
      const roles = memberships
        .filter((membership) => membership.schoolId === Number(selectedSchoolId))
        .map((membership) => membership.role);
      const role = roles.includes(selectedRole) ? selectedRole : (roles.length === 1 ? roles[0] : '');
      if (!role) {
        setError('Choisissez une fonction pour cette école.');
        return;
      }
      await activateContext({
        kind: 'local',
        schoolId: Number(selectedSchoolId),
        role,
      });
      setSelectionPending(false);
    } catch (err: any) {
      clearAuthSession();
      setLoggedInUser(null);
      setError(err?.message || 'Impossible de sélectionner l’école.');
    } finally {
      setLoading(false);
    }
  };

  const finishLoginAfterPasswordChange = async (user: any, accessToken: string) => {
    clearAuthSession();
    persistAccessToken(accessToken);
    try {
      if (user.role === 'super_admin') {
        await activateContext({ kind: 'global' }, user);
        return;
      }

      const schoolData = await loadSchools();
      const availableSchoolIds = [...new Set<number>(
        (schoolData.memberships || []).map((membership: { schoolId: number }) => membership.schoolId),
      )];
      if (availableSchoolIds.length === 1) {
        const schoolId = availableSchoolIds[0];
        const roles = (schoolData.memberships || [])
          .filter((membership: { schoolId: number }) => membership.schoolId === schoolId)
          .map((membership: { role: string }) => membership.role);
        if (roles.length === 1) {
          await activateContext({ kind: 'local', schoolId, role: roles[0] }, user);
          return;
        }
      }

      setLoggedInUser(user);
      setSelectionPending(true);
    } catch (error) {
      clearAuthSession();
      setLoggedInUser(null);
      setSelectionPending(false);
      throw error;
    }
  };

  if (selectionPending) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 px-4">
        <div className="bg-slate-900 text-slate-100 p-6 rounded-xl shadow-2xl w-full max-w-sm border border-slate-800">
          <h2 className="text-lg font-bold mb-2">Choisir votre espace</h2>
          <p className="text-sm text-slate-400 mb-4">Choisissez une école, puis une fonction qui vous a été attribuée.</p>
          {sessionExpiredMessage && <div className="text-amber-300 mb-2">{sessionExpiredMessage}</div>}
          {(schools.find((school) => school.id === selectedSchoolId)?.isSuspended
            || (schools.length > 0 && schools.every((school) => school.isSuspended))) && (
            <SchoolSuspensionNotice />
          )}
          {error && <div className="text-rose-400 mb-2">{error}</div>}
          {schoolsLoading ? (
            <div className="text-sm text-slate-400">Chargement des écoles...</div>
          ) : schools.length === 0 ? (
            <div className="text-sm text-slate-400">Aucune école n’est encore disponible pour ce compte.</div>
          ) : (
            <>
              <label className="block text-sm mb-2">
                <RequiredLabel label="École" required />
                <select
                  className="w-full mt-1 p-2 border border-slate-700 rounded bg-slate-800 text-slate-100"
                  value={selectedSchoolId}
                  onChange={(e) => {
                    setSelectedSchoolId(e.target.value === '' ? '' : Number(e.target.value));
                    setSelectedRole('');
                  }}
                >
                  <option value="">-- Choisissez une école --</option>
                  {schools.filter((school) => memberships.some((membership) => membership.schoolId === school.id)).map((school) => (
                    <option key={school.id} value={school.id} disabled={school.isSuspended}>
                      {school.name}{school.isSuspended ? ' (suspendue)' : ''}
                    </option>
                  ))}
                </select>
              </label>
              {selectedSchoolId !== '' && memberships.filter((membership) => membership.schoolId === Number(selectedSchoolId)).length > 1 && (
                <label className="block text-sm mb-4">
                  <RequiredLabel label="Fonction" required />
                  <select
                    className="w-full mt-1 p-2 border border-slate-700 rounded bg-slate-800 text-slate-100"
                    value={selectedRole}
                    onChange={(e) => setSelectedRole(e.target.value)}
                  >
                    <option value="">-- Choisissez une fonction --</option>
                    {memberships.filter((membership) => membership.schoolId === Number(selectedSchoolId)).map((membership) => (
                      <option key={membership.membershipId} value={membership.role}>{membership.role}</option>
                    ))}
                  </select>
                </label>
              )}
              <button
                type="button"
                disabled={loading || schoolsLoading
                  || !schools.some((school) => school.id === selectedSchoolId && !school.isSuspended)
                  || memberships.filter((membership) => membership.schoolId === Number(selectedSchoolId)).length === 0
                  || (memberships.filter((membership) => membership.schoolId === Number(selectedSchoolId)).length > 1 && !selectedRole)}
                onClick={confirmSchoolSelection}
                className="w-full px-4 py-2 bg-indigo-600 text-white rounded font-medium hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {loading ? 'Validation...' : 'Continuer'}
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      {showChangePassword && loggedInUser ? (
        <ChangePasswordView user={loggedInUser} onSuccess={(accessToken) => finishLoginAfterPasswordChange(loggedInUser, accessToken)} />
      ) : (
        <div className="relative isolate min-h-screen flex items-center justify-center overflow-hidden bg-slate-950 px-4">
          <link
            rel="preload"
            as="image"
            href="/images/school-doodle-background.png"
            fetchPriority="high"
          />
          <div
            aria-hidden="true"
            data-testid="login-background"
            className="pointer-events-none absolute inset-0 z-0 bg-repeat bg-[length:360px_auto] md:bg-[length:640px_auto]"
            style={{ backgroundImage: "url('/images/school-doodle-background.png')" }}
          >
          </div>
          <img
            src={togoFlag}
            alt="Drapeau du Togo"
            className="absolute top-6 left-6 w-24 md:w-28 lg:w-32 h-auto object-contain rounded-md shadow-md z-10"
          />
          <form onSubmit={submit} className="relative z-10 bg-slate-900 text-slate-100 p-6 rounded-xl shadow-2xl w-full max-w-sm border border-slate-800">
            <div className="flex justify-center mb-6">
          <img src={logoImage} alt="ET Ecoles Track" className="w-24 h-24 object-contain" />
        </div>
        <h2 className="text-lg font-bold mb-4 text-center">Se connecter</h2>
        {sessionExpiredMessage && <div className="text-amber-300 mb-2">{sessionExpiredMessage}</div>}
        {error && <div className="text-rose-400 mb-2">{error}</div>}
        <label className="block text-sm mb-2">
          <RequiredLabel label="Email ou numéro de téléphone" required className="!text-slate-200" />
          <div className="mt-1 flex gap-2">
            <input
              aria-label="Indicatif du pays"
              className="w-24 p-2 border border-slate-700 rounded bg-slate-800 text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              value={phoneCountryCode}
              onChange={(e) => setPhoneCountryCode(e.target.value)}
              type="tel"
              placeholder="+228"
            />
            <input aria-label="Email ou numéro de téléphone" className="min-w-0 flex-1 p-2 border border-slate-700 rounded bg-slate-800 text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500" value={identifier} onChange={(e) => setIdentifier(e.target.value)} type="text" autoComplete="username" required />
          </div>
        </label>
        <p className="-mt-1 mb-4 text-xs leading-relaxed text-slate-400">
          Le numéro de téléphone est réservé à la connexion des parents. Pour les autres comptes (enseignant, administrateur, surveillant), utilisez votre adresse e-mail.
        </p>
        <label className="block text-sm mb-4">
          <RequiredLabel label="Mot de passe" required className="!text-slate-200" />
          <div className="relative mt-1">
            <input
              className="w-full pr-10 p-2 border border-slate-700 rounded bg-slate-800 text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type={showPassword ? 'text' : 'password'}
              required
            />
            <button
              type="button"
              aria-label={showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
              onClick={() => setShowPassword((current) => !current)}
              className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-100"
            >
              {showPassword ? (
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
                  <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20C7 20 2.73 16.11 1 12c.5-1.1 1.17-2.14 2-3.07" />
                  <path d="M9.88 9.88A3 3 0 0 0 14.12 14.12" />
                  <path d="M3 3l18 18" />
                </svg>
              ) : (
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              )}
            </button>
          </div>
        </label>
        <button type="submit" disabled={loading} className="w-full px-4 py-2 bg-indigo-600 text-white rounded font-medium hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
          {loading ? 'Connexion...' : 'Se connecter'}
        </button>
        <div className="mt-5 border-t border-slate-800 pt-4 text-center">
          <a
            href="/politique-confidentialite"
            className="text-sm text-slate-400 underline underline-offset-4 transition-colors hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
          >
            Politique de confidentialité
          </a>
        </div>
      </form>
    </div>
    )}
    </>
  );
}
