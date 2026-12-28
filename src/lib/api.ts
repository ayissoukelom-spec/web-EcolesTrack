import type { BulletinDetail, BulletinListFilters, BulletinListResponse } from '../types.ts';
import type { ExamResultStatus, ExamType } from './examDecision.ts';
import type { ExamMention } from './examMention.ts';
import type { InterrogationBySubject } from './bulletinCalculation.ts';

export interface ClassExamConfiguration {
  id: number;
  classId: number;
  schoolId: number | null;
  academicYearId: number;
  examType: ExamType;
  isActive: boolean;
}

export interface ExamResultRow {
  id: number;
  studentId: number;
  academicYearId: number;
  examType: ExamType;
  resultStatus: ExamResultStatus;
  mention?: ExamMention | null;
  examSession?: string | null;
}

export interface ExamResultStudentRow {
  id: number;
  firstName: string;
  lastName: string;
  classId: number;
  schoolId: number;
  result: ExamResultRow | null;
}

export interface HomeroomClassSummary {
  id: number;
  name: string;
  schoolId: number;
  schoolName: string;
  academicYearId: number;
  yearName: string;
  levelId: number | null;
  levelName: string | null;
  teacherId: number;
  teacherName: string;
}

export interface HomeroomClassDetail {
  class: HomeroomClassSummary & { schoolAddress: string | null; schoolPhone: string | null; cycleCode: string | null };
  students: Array<{
    id: number; firstName: string; lastName: string; birthDate: string | null; gender: string | null;
    isActive: boolean; withdrawnAt: string | null; studentStatus: string | null;
    parentId: number | null; parentName: string | null; parentEmail: string | null;
    parentPhone: string | null; parentAddress: string | null;
  }>;
  evaluations: Array<Record<string, any>>;
  grades: Array<Record<string, any>>;
  absences: Array<Record<string, any>>;
  lateArrivals: Array<Record<string, any>>;
  bulletins: Array<Record<string, any>>;
  examResults: Array<Record<string, any>>;
}

export interface SchoolHomeroomAssignment {
  classId: number;
  teacherId: number;
  teacherName: string;
}

// Client-side name validation utils
const NAME_CHARACTERS_REGEX = /^[\p{L}\p{N} '’().&/-]+$/u;

export function validateClientNames(payload: any) {
  if (!payload || typeof payload !== 'object') return null;
  const fields = ['name', 'firstName', 'firstNames', 'lastName'];
  for (const field of fields) {
    if (!(field in payload)) continue;
    const v = payload[field];
    if (v == null) continue;
    if (typeof v !== 'string') continue;
    const trimmed = v.trim();
    if (trimmed.length === 0) continue;
    if (!NAME_CHARACTERS_REGEX.test(trimmed)) {
      const err: any = new Error(`Le champ '${field}' contient des caractères invalides. Seules les lettres, les chiffres, les espaces et la ponctuation courante sont autorisés.`);
      err.field = field;
      throw err;
    }
  }
  return null;
}

// helper to communicate with the full-stack backend
const LOCAL_STORAGE_ROLE_KEY = 'ecoletrack_simulated_role';
const LOCAL_STORAGE_USER_KEY = 'ecoletrack_simulated_user';
const LOCAL_STORAGE_ACTIVE_SCHOOL_KEY = 'ecoletrack_active_school_id';
const LOCAL_STORAGE_ACCESS_TOKEN_KEY = 'ecoletrack_jwt_access';
const SESSION_EXPIRED_MESSAGE_KEY = 'ecoletrack_session_expired_message';
const SESSION_EXPIRED_MESSAGE = 'Votre session a expiré. Veuillez vous reconnecter.';
const PASSWORD_CHANGED_MESSAGE = 'Mot de passe modifié avec succès. Toutes vos anciennes sessions ont été fermées. Veuillez vous connecter avec votre nouveau mot de passe.';
const PASSWORD_CHANGED_FLASH_KEY = 'ecoletrack_password_changed_flash';
const ACCOUNT_DISABLED_MESSAGE = 'Ce compte est désactivé. Contactez votre administrateur.';
const redirectedLocations = new WeakSet<Location>();
const API_BASE_URL = typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL
  ? String(import.meta.env.VITE_API_BASE_URL)
  : '';

function isSuppressedSystemError(message: string): boolean {
  return /Unauthorized:\s*Missing token/i.test(message);
}

function isStaleAuthenticationResponse(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === 'object'
    && 'code' in error
    && (error as { code?: unknown }).code === 'STALE_AUTH_RESPONSE',
  );
}

export function getUiErrorMessage(error: unknown, fallback?: string): string | null {
  if (isStaleAuthenticationResponse(error)) return null;
  if (error == null) return fallback ?? null;

  if (typeof error === 'string') {
    const message = error.trim();
    if (!message) return fallback ?? null;
    return isSuppressedSystemError(message) ? null : message;
  }

  if (error instanceof Error) {
    const message = error.message?.trim();
    if (!message) return fallback ?? null;
    return isSuppressedSystemError(message) ? null : message;
  }

  if (typeof error === 'object' && 'message' in error) {
    const message = String((error as { message?: unknown }).message ?? '').trim();
    if (!message) return fallback ?? null;
    return isSuppressedSystemError(message) ? null : message;
  }

  return fallback ?? null;
}

export function isUnauthorizedError(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === 'object' &&
    ((error as any).status === 401 || (error as any).isUnauthorized === true)
  );
}

function isTokenSessionError(errorMessage: string | null, errorCode: unknown): boolean {
  const sessionErrorCodes = new Set([
    'ACCESS_TOKEN_INVALID',
    'ACCESS_SESSION_NOT_FOUND',
    'ACCESS_SESSION_INVALID',
    'ACCESS_SESSION_EXPIRED',
    'ACCESS_SESSION_REVOKED',
    'ACCESS_SESSION_IDENTITY_MISMATCH',
  ]);
  if (typeof errorCode === 'string' && sessionErrorCodes.has(errorCode)) return true;
  if (!errorMessage) return false;
  const normalized = errorMessage.trim();
  return /^(Unauthorized: Missing token|Unauthorized: Invalid token|Unauthorized: Token revoked|Unauthorized: Access session not found|Unauthorized: Access session invalid|Unauthenticated)$/i.test(normalized);
}

export function getSimulatedRole(): string | null {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem(LOCAL_STORAGE_ROLE_KEY) || null;
}

export function setSimulatedRole(role: string) {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(LOCAL_STORAGE_ROLE_KEY, role);
}

export function clearSimulatedRole() {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(LOCAL_STORAGE_ROLE_KEY);
}

export function getSimulatedUser() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const user = localStorage.getItem(LOCAL_STORAGE_USER_KEY);
    return user ? JSON.parse(user) : null;
  } catch {
    return null;
  }
}

export function setSimulatedUser(user: any) {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(LOCAL_STORAGE_USER_KEY, JSON.stringify(user));
  // Emit custom event so all components can sync without props drilling
  try {
    window.dispatchEvent(new CustomEvent('simulatedUserChanged', { detail: user }));
  } catch (e) {
    console.warn('Failed to dispatch simulatedUserChanged event:', e);
  }
}

export function clearSimulatedUser() {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(LOCAL_STORAGE_USER_KEY);
  localStorage.removeItem(LOCAL_STORAGE_ACTIVE_SCHOOL_KEY);
}

export function clearAccessToken() {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(LOCAL_STORAGE_ACCESS_TOKEN_KEY);
}

export function clearAuthSession() {
  clearAccessToken();
  clearSimulatedRole();
  clearSimulatedUser();
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new Event('simulatedUserChanged'));
    } catch {
      // ignore
    }
  }
}

export function markSessionExpired(message = SESSION_EXPIRED_MESSAGE) {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(SESSION_EXPIRED_MESSAGE_KEY, message);
}

export function getSessionExpiredMessage(): string | null {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem(SESSION_EXPIRED_MESSAGE_KEY);
}

export function clearSessionExpiredMessage() {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(SESSION_EXPIRED_MESSAGE_KEY);
}

export function markPasswordChanged() {
  if (typeof sessionStorage === 'undefined') return;
  sessionStorage.setItem(PASSWORD_CHANGED_FLASH_KEY, '1');
}

export function consumePasswordChangedMessage(): string | null {
  if (typeof sessionStorage === 'undefined') return null;
  const changed = sessionStorage.getItem(PASSWORD_CHANGED_FLASH_KEY) === '1';
  sessionStorage.removeItem(PASSWORD_CHANGED_FLASH_KEY);
  return changed ? PASSWORD_CHANGED_MESSAGE : null;
}

function handleStaleAuthenticationResponse(
  status: number,
  errorBody: { code?: unknown; error?: unknown },
  requestAccessToken: string | null,
): boolean {
  const isContextVersionConflict = status === 409 && errorBody.code === 'CONTEXT_VERSION_STALE';
  if (status !== 401 && !isContextVersionConflict) return false;

  const currentAccessToken = typeof localStorage === 'undefined'
    ? null
    : localStorage.getItem(LOCAL_STORAGE_ACCESS_TOKEN_KEY);
  if (requestAccessToken !== currentAccessToken) return true;
  if (status !== 401) return false;

  const isDisabledAccount = errorBody.code === 'ACCOUNT_DISABLED';
  const errorMessage = typeof errorBody.error === 'string' ? errorBody.error : String(errorBody.error ?? '');
  if (!isDisabledAccount && !isTokenSessionError(errorMessage, errorBody.code)) return false;

  clearAuthSession();
  markSessionExpired(
    isDisabledAccount && errorMessage.trim()
      ? errorMessage
      : isDisabledAccount
        ? ACCOUNT_DISABLED_MESSAGE
        : SESSION_EXPIRED_MESSAGE,
  );

  if (typeof window === 'undefined' || window.location.pathname === '/login') return false;
  if (redirectedLocations.has(window.location)) return false;

  redirectedLocations.add(window.location);
  window.location.replace('/login');
  return false;
}

function getRequestAccessToken(headers: Record<string, string>): string | null {
  const authorizationHeader = headers.Authorization ?? headers.authorization;
  if (typeof authorizationHeader !== 'string') return null;
  return /^Bearer\s+(.+)$/i.exec(authorizationHeader)?.[1] ?? null;
}

export function getActiveSchoolId(): number | null {
  if (typeof localStorage === 'undefined') return null;
  const value = localStorage.getItem(LOCAL_STORAGE_ACTIVE_SCHOOL_KEY);
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function setActiveSchoolId(schoolId: number | null) {
  if (typeof localStorage === 'undefined') return;
  if (schoolId == null) {
    localStorage.removeItem(LOCAL_STORAGE_ACTIVE_SCHOOL_KEY);
    try {
      window.dispatchEvent(new CustomEvent('simulatedUserChanged', { detail: null }));
    } catch {
      // ignore
    }
    return;
  }
  localStorage.setItem(LOCAL_STORAGE_ACTIVE_SCHOOL_KEY, String(schoolId));
  try {
    window.dispatchEvent(new CustomEvent('simulatedUserChanged', { detail: { activeSchoolId: schoolId } }));
  } catch {
    // ignore
  }
}

export function findTeacherProfileFromSimulatedUser(
  currentRole: string,
  simulatedUser: any,
  teachersList: any[],
  usersList: any[] = [],
  activeSchoolId?: number | null,
) {
  if (currentRole !== 'teacher' || !simulatedUser || !teachersList?.length) {
    return undefined;
  }

  const simEmail = typeof simulatedUser.email === 'string'
    ? simulatedUser.email.toLowerCase()
    : null;
  const simUid = simulatedUser.uid ? String(simulatedUser.uid) : null;
  const currentSchoolId = activeSchoolId
    ?? getActiveSchoolId()
    ?? (simulatedUser?.schoolId != null ? Number(simulatedUser.schoolId) : null);
  if (currentSchoolId == null || !Number.isSafeInteger(currentSchoolId) || currentSchoolId <= 0) {
    return undefined;
  }
  const candidates = teachersList.filter((teacher) => Number(teacher?.schoolId) === currentSchoolId);

  if (simUid) {
    const byUid = candidates.find((teacher) => teacher.uid && String(teacher.uid) === simUid);
    if (byUid) return byUid;
  }

  if (simEmail) {
    const byEmail = candidates.find((teacher) => teacher.email && teacher.email.toLowerCase() === simEmail);
    if (byEmail) return byEmail;
  }

  const userIdFromUid = simUid?.startsWith('teacher_')
    ? Number(simUid.split('_')[1])
    : NaN;
  if (!Number.isNaN(userIdFromUid)) {
    const byUserId = candidates.find((teacher) => String(teacher.userId) === String(userIdFromUid));
    if (byUserId) return byUserId;
  }

  if (usersList?.length) {
    const matchedUser = usersList.find((user) => {
      const matchUid = simUid && String(user.uid) === simUid;
      const matchEmail = simEmail && user.email && user.email.toLowerCase() === simEmail;
      return Boolean(matchUid || matchEmail);
    });
    if (matchedUser) {
      const byUserId = candidates.find((teacher) => teacher.userId === matchedUser.id);
      if (byUserId) return byUserId;
    }
  }

  return undefined;
}

export function getSimulationHeaders(): Record<string, string> {
  const role = getSimulatedRole();

  let headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (!role) return headers;

  const simulatedUser = getSimulatedUser();
  const activeSchoolId = getActiveSchoolId();
  let uid = simulatedUser?.uid ?? 'sim_superadmin_123';
  let email = simulatedUser?.email ?? 'superadmin@ecoletrack.fr';
  let name = simulatedUser?.name ?? 'M. Jean-Marc Super-Admin';
  let schoolId = activeSchoolId != null ? String(activeSchoolId) : (simulatedUser?.schoolId ? String(simulatedUser.schoolId) : null);

  if (role === 'school_admin') {
    uid = simulatedUser?.uid ?? 'sim_schooladmin_123';
    email = simulatedUser?.email ?? 'valerie.admin@ecoletrack.fr';
    name = simulatedUser?.name ?? 'Directrice Valerie Bertrand';
    schoolId = activeSchoolId != null ? String(activeSchoolId) : (simulatedUser?.schoolId ? String(simulatedUser.schoolId) : null);
  } else if (role === 'teacher') {
    uid = simulatedUser?.uid ?? 'sim_teacher_123';
    email = simulatedUser?.email ?? 'f.martin.prof@ecoletrack.fr';
    name = simulatedUser?.name ?? 'M. Francois Martin';
    schoolId = activeSchoolId != null ? String(activeSchoolId) : (simulatedUser?.schoolId ? String(simulatedUser.schoolId) : null);
  } else if (role === 'surveillant') {
    uid = simulatedUser?.uid ?? 'sim_surveillant_123';
    email = simulatedUser?.email ?? 'surveillant@ecoletrack.fr';
    name = simulatedUser?.name ?? 'M. Karim Sarr';
    schoolId = activeSchoolId != null ? String(activeSchoolId) : (simulatedUser?.schoolId ? String(simulatedUser.schoolId) : null);
  } else if (role === 'parent') {
    uid = simulatedUser?.uid ?? 'sim_parent_123';
    email = simulatedUser?.email ?? 'marianne.dubois@gmail.com';
    name = simulatedUser?.name ?? 'Mme. Marianne Dubois';
    schoolId = activeSchoolId != null ? String(activeSchoolId) : (simulatedUser?.schoolId ? String(simulatedUser.schoolId) : null);
  }

  headers = {
    ...headers,
    'x-simulated-role': role,
    'x-simulated-uid': uid,
    'x-simulated-email': email,
    'x-simulated-name': name,
  };

  if (schoolId) {
    headers['x-simulated-school-id'] = schoolId;
  }

  return headers;
}

// Global api fetcher that transparently injects simulation headers
export async function apiFetch(endpoint: string, options: RequestInit = {}): Promise<any> {
  const headers = getSimulationHeaders();
  const storedAccessToken = localStorage.getItem(LOCAL_STORAGE_ACCESS_TOKEN_KEY);
  if (storedAccessToken) {
    headers.Authorization = `Bearer ${storedAccessToken}`;
  }

  const normalizedEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const bypassTeacherDataCache = normalizedEndpoint === '/api/teachers'
    || normalizedEndpoint.startsWith('/api/classes');
  const rawUrl = API_BASE_URL ? `${API_BASE_URL}${normalizedEndpoint}` : normalizedEndpoint;
  const apiUrl = (() => {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawUrl)) {
      return rawUrl;
    }
    const base = typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost';
    try {
      return new URL(rawUrl, base).toString();
    } catch {
      return rawUrl;
    }
  })();
  const mergedHeaders = {
    ...headers,
    ...(options.headers || {}),
  } as Record<string, string>;
  const requestAccessToken = getRequestAccessToken(mergedHeaders);
  const isFormDataBody = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (isFormDataBody) {
    delete mergedHeaders['Content-Type'];
    delete mergedHeaders['content-type'];
  }

  const mergedOptions = {
    ...options,
    ...(bypassTeacherDataCache ? { cache: 'no-store' as RequestCache } : {}),
    headers: mergedHeaders,
  };

  // Client-side validation: if sending JSON body for create/update, validate name fields.
  try {
    const method = (mergedOptions.method || 'GET').toString().toUpperCase();
    const contentType = (mergedOptions.headers as any)?.['Content-Type'] || (mergedOptions.headers as any)?.['content-type'] || '';
    const isClassEndpoint = normalizedEndpoint === '/api/classes' || normalizedEndpoint.startsWith('/api/classes/');
    const isSchoolTermsEndpoint = normalizedEndpoint === '/api/school-terms' || normalizedEndpoint.startsWith('/api/school-terms/');
    const isAcademicYearsEndpoint = normalizedEndpoint === '/api/academic-years' || normalizedEndpoint.startsWith('/api/academic-years/');

    const isJsonBody = ['POST', 'PUT', 'PATCH'].includes(method) && contentType.includes('application/json') && mergedOptions.body && typeof mergedOptions.body === 'string';
    if (isJsonBody) {
      try {
        const parsed = JSON.parse(mergedOptions.body as string);
        if (!isClassEndpoint && !isSchoolTermsEndpoint && !isAcademicYearsEndpoint) {
          validateClientNames(parsed);
        }

        if (isClassEndpoint && method === 'POST' && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsed.schoolId = parsed.schoolId ?? null;
          mergedOptions.body = JSON.stringify(parsed);
          console.log('🚀 FINAL REQUEST SENT =', parsed);
        }
      } catch (e) {
        if ((e as any).message && (e as any).field) throw e;
        // if JSON parse failed, let the request proceed (server will validate)
      }
    }
  } catch (e) {
    throw e;
  }

  const response = await fetch(apiUrl, mergedOptions);
  
  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    const error = new Error(errBody.error || `HTTP error! status: ${response.status}`);
    (error as any).status = response.status;
    if (typeof errBody.code === 'string') (error as any).code = errBody.code;
    if (errBody.generationStage === 'preflight_rejected') {
      (error as Error & { generationStage?: 'preflight_rejected' }).generationStage = 'preflight_rejected';
    }
    if (Number.isSafeInteger(errBody.generationId) && errBody.generationId > 0) {
      (error as any).generationId = errBody.generationId;
    }
    if (typeof errBody.schoolId === 'number') (error as any).schoolId = errBody.schoolId;
    if (Array.isArray(errBody.candidates)) (error as any).candidates = errBody.candidates;
    if (errBody.gpsDiagnostic
      && typeof errBody.gpsDiagnostic === 'object'
      && !Array.isArray(errBody.gpsDiagnostic)) {
      (error as Error & { gpsDiagnostic?: Record<string, unknown> }).gpsDiagnostic = errBody.gpsDiagnostic;
    }
    if (errBody.code === 'SCHOOL_SUSPENDED' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('schoolSuspended', { detail: { schoolId: errBody.schoolId } }));
    }
    if (response.status === 401 || (response.status === 409 && errBody.code === 'CONTEXT_VERSION_STALE')) {
      if (response.status === 401) (error as any).isUnauthorized = true;
      if (handleStaleAuthenticationResponse(response.status, errBody, requestAccessToken)) {
        error.message = 'La réponse d’authentification concerne une session précédente.';
        (error as any).code = 'STALE_AUTH_RESPONSE';
      }
    }
    throw error;
  }

  return response.json();
}

export async function apiFetchBlob(endpoint: string, options: RequestInit = {}): Promise<Blob> {
  const headers = getSimulationHeaders();
  const storedAccessToken = localStorage.getItem(LOCAL_STORAGE_ACCESS_TOKEN_KEY);
  if (storedAccessToken) {
    headers.Authorization = `Bearer ${storedAccessToken}`;
  }
  const normalizedEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const rawUrl = API_BASE_URL ? `${API_BASE_URL}${normalizedEndpoint}` : normalizedEndpoint;
  const apiUrl = (() => {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawUrl)) {
      return rawUrl;
    }
    const base = typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost';
    try {
      return new URL(rawUrl, base).toString();
    } catch {
      return rawUrl;
    }
  })();
  const mergedHeaders = {
    ...headers,
    ...(options.headers || {}),
  } as Record<string, string>;
  const requestAccessToken = getRequestAccessToken(mergedHeaders);

  if (
    mergedHeaders['Content-Type']
    && typeof FormData !== 'undefined'
    && options.body instanceof FormData
  ) {
    delete mergedHeaders['Content-Type'];
  }

  const response = await fetch(apiUrl, {
    ...options,
    headers: mergedHeaders,
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    const error = new Error(errBody.error || `HTTP error! status: ${response.status}`);
    (error as any).status = response.status;
    if (typeof errBody.code === 'string') (error as any).code = errBody.code;
    if (typeof errBody.schoolId === 'number') (error as any).schoolId = errBody.schoolId;
    if (errBody.code === 'SCHOOL_SUSPENDED' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('schoolSuspended', { detail: { schoolId: errBody.schoolId } }));
    }
    if (response.status === 401 || (response.status === 409 && errBody.code === 'CONTEXT_VERSION_STALE')) {
      if (response.status === 401) (error as any).isUnauthorized = true;
      if (handleStaleAuthenticationResponse(response.status, errBody, requestAccessToken)) {
        error.message = 'La réponse d’authentification concerne une session précédente.';
        (error as any).code = 'STALE_AUTH_RESPONSE';
      }
    }
    throw error;
  }

  return response.blob();
}

export async function downloadAbsenceJustification(absenceId: number): Promise<Blob> {
  return apiFetchBlob(`/api/absences/${absenceId}/justification/download`, {
    method: 'GET',
  });
}

export interface LateArrivalJustificationListItem {
  justification: {
    id: number;
    lateArrivalId: number;
    justificationReason: string;
    status: 'PENDING' | 'APPROVED' | 'REJECTED';
    rejectionReason: string | null;
    revision: number;
    createdAt: string | null;
    reviewedAt: string | null;
  };
  lateArrival: { id: number };
}

export interface LateArrivalJustificationDetail {
  id: number;
  lateArrivalId: number;
  justificationReason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  rejectionReason: string | null;
  revision: number;
  files: Array<{
    id: number;
    fileName: string;
    mimeType: string;
    fileSize: number;
    uploadedAt: string | null;
  }>;
}

export async function fetchLateArrivalJustifications(schoolId?: number): Promise<LateArrivalJustificationListItem[]> {
  const pageSize = 200;
  const justifications: LateArrivalJustificationListItem[] = [];
  let offset = 0;

  while (true) {
    const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
    if (schoolId != null) params.set('schoolId', String(schoolId));
    const page = await apiFetch(`/api/late-arrival-justifications?${params.toString()}`);
    if (!Array.isArray(page)) throw new Error('Réponse invalide lors du chargement des justifications de retard.');
    justifications.push(...page);
    if (page.length < pageSize) return justifications;
    offset += pageSize;
  }
}

export async function submitLateArrivalJustification(
  lateArrivalId: number,
  justificationReason: string,
  files: File[] = [],
): Promise<void> {
  const formData = new FormData();
  formData.append('justificationReason', justificationReason);
  files.forEach((file) => formData.append('files', file));
  await apiFetch(`/api/late-arrivals/${lateArrivalId}/justification`, {
    method: 'POST',
    body: formData,
  });
}

export async function reviewLateArrivalJustification(
  lateArrivalId: number,
  status: 'APPROVED' | 'REJECTED',
  rejectionReason?: string,
): Promise<void> {
  await apiFetch(`/api/late-arrivals/${lateArrivalId}/justification/review`, {
    method: 'PUT',
    body: JSON.stringify({ status, ...(status === 'REJECTED' ? { rejectionReason } : {}) }),
  });
}

export async function reexamineLateArrivalJustification(lateArrivalId: number): Promise<void> {
  await apiFetch(`/api/late-arrivals/${lateArrivalId}/justification/reexamine`, {
    method: 'PUT',
    body: JSON.stringify({}),
  });
}

export async function fetchLateArrivalJustificationDetail(lateArrivalId: number): Promise<LateArrivalJustificationDetail> {
  return apiFetch(`/api/late-arrivals/${lateArrivalId}/justification`);
}

export async function downloadLateArrivalJustificationFile(lateArrivalId: number, fileId: number): Promise<Blob> {
  return apiFetchBlob(`/api/late-arrivals/${lateArrivalId}/justification/files/${fileId}/download`);
}

export async function fetchBulletinsList(filters: BulletinListFilters): Promise<BulletinListResponse> {
  const params = new URLSearchParams();
  params.set('page', String(filters.page));
  params.set('pageSize', String(filters.pageSize));
  if (filters.schoolId) params.set('schoolId', String(filters.schoolId));
  if (filters.classId) params.set('classId', String(filters.classId));
  if (filters.studentId) params.set('studentId', String(filters.studentId));
  if (filters.termId) params.set('termId', String(filters.termId));

  return apiFetch(`/api/bulletins?${params.toString()}`);
}

export async function fetchBulletinDetail(id: number): Promise<BulletinDetail> {
  return apiFetch(`/api/bulletins/${id}`);
}

export interface OfficialBulletinIssuanceDownloadReference {
  schoolId: number;
  officialBulletinId: number;
  versionId: number;
  issuanceId: number;
  idempotencyKey: string;
  copyKind: 'first' | 'duplicate';
  copyNumber: number;
}

export interface OfficialBulletinGenerationResult {
  decision: string;
  schoolId: number;
  officialBulletinId: number;
  versionId: number;
  issuanceId: number;
  copyKind: 'first' | 'duplicate';
  copyNumber: number;
  status: string;
  resumed: boolean;
  idempotencyKey: string;
}

export async function generateBulletin(
  studentId: number,
  termId: number,
  idempotencyKey?: string,
  interrogationBySubject?: InterrogationBySubject,
): Promise<{ id?: number; officialIssuance?: OfficialBulletinGenerationResult }> {
  return apiFetch('/api/bulletins/generate', {
    method: 'POST',
    body: JSON.stringify({
      studentId,
      termId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(interrogationBySubject ? { interrogationBySubject } : {}),
    }),
  });
}

export async function generateBulletinClass(
  classId: number,
  termId: number,
  schoolId: number,
  idempotencyKey?: string,
  interrogationBySubject?: InterrogationBySubject,
): Promise<{
  generationId: number;
  status: 'completed' | 'incomplete' | 'failed';
  expectedCount: number;
  completedCount: number;
  bulletinIds: number[];
  bulletins: Array<{
    id: number;
    studentId: number;
    officialIssuance?: OfficialBulletinGenerationResult;
  }>;
  failedBulletins?: Array<{ studentId: number; code: string | null; message: string }>;
}> {
  return apiFetch('/api/bulletins/generate-class', {
    method: 'POST',
    body: JSON.stringify({
      classId,
      termId,
      schoolId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(interrogationBySubject ? { interrogationBySubject } : {}),
    }),
  });
}

export interface MonthlyBulletinListItem {
  id: string;
  schoolId: number;
  studentId: number;
  studentName: string;
  classId: number;
  className: string;
  schoolYearId: number;
  schoolYearName: string;
  termId: number | null;
  termName: string | null;
  periodMonth: string;
  average: number | null;
  rank: number | null;
  generatedAt: string;
  createdAt: string;
}

export interface MonthlyBulletinDetail extends MonthlyBulletinListItem {
  classHighestAverage: number | null;
  classLowestAverage: number | null;
  classAverage: number | null;
  totalPoints: number;
  totalCoefficients: number;
  unjustifiedAbsencesCount: number;
  unjustifiedLateArrivalMinutes: number;
  appreciation: string | null;
  evaluationSelectionSnapshot: Array<Record<string, unknown>>;
  subjectResultsSnapshot: Array<Record<string, unknown>>;
  calculationParametersSnapshot: Record<string, unknown>;
  generationId: number | null;
}

export interface MonthlyBulletinGenerationInput {
  schoolId?: number;
  termId: number;
  month: number;
  year: number;
  selectedEvaluationIds: number[];
  interrogationBySubject?: InterrogationBySubject;
  studentId?: number;
  classId?: number;
  generationId?: number;
}

export interface MonthlyBulletinGenerationResult {
  generationId: number;
  generationType: 'monthly';
  status: 'completed' | 'incomplete' | 'failed';
  expectedCount: number;
  completedCount: number;
  bulletins: Array<{ id: string; studentId: number }>;
  failedBulletins: Array<{ studentId: number; message: string }>;
}

export async function generateMonthlyBulletin(
  mode: 'individual' | 'class',
  input: MonthlyBulletinGenerationInput,
): Promise<MonthlyBulletinGenerationResult> {
  const endpoint = mode === 'class'
    ? '/api/bulletins/generate-monthly-class'
    : '/api/bulletins/generate-monthly';
  return apiFetch(endpoint, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function downloadMonthlyBulletinPdf(id: string): Promise<Blob> {
  return apiFetchBlob(`/api/monthly-bulletins/${encodeURIComponent(id)}/pdf`);
}

export async function downloadMonthlyBulletinsPdfBatch(generationId: number): Promise<Blob> {
  if (!Number.isSafeInteger(generationId) || generationId <= 0) {
    throw new Error('Identifiant de génération mensuelle invalide.');
  }
  return apiFetchBlob(`/api/monthly-bulletins/pdf/batch?generationId=${generationId}`);
}

export async function downloadBulletinPdf(id: number): Promise<Blob> {
  return apiFetchBlob(`/api/bulletins/${id}/pdf`);
}

export async function downloadBulletinsPdfBatch(ids: number[]): Promise<Blob> {
  const uniqueIds = Array.from(new Set(ids.filter((id) => Number.isInteger(id) && id > 0)));
  if (uniqueIds.length === 0) throw new Error('Aucun bulletin sélectionné');
  const params = new URLSearchParams();
  params.set('ids', uniqueIds.join(','));
  return apiFetchBlob(`/api/bulletins/pdf/batch?${params.toString()}`);
}

export async function downloadOfficialBulletinPdf(
  reference: OfficialBulletinIssuanceDownloadReference,
): Promise<Blob> {
  const params = new URLSearchParams({
    schoolId: String(reference.schoolId),
    officialBulletinId: String(reference.officialBulletinId),
  });
  return apiFetchBlob(
    `/api/official-bulletins/versions/${reference.versionId}/issuances/${reference.issuanceId}/pdf?${params.toString()}`,
    { headers: { 'Idempotency-Key': reference.idempotencyKey } },
  );
}

export async function downloadOfficialBulletinsPdfBatch(
  references: OfficialBulletinIssuanceDownloadReference[],
): Promise<Blob> {
  if (references.length === 0) throw new Error('Aucun bulletin officiel sélectionné');
  if (references.length > 500) throw new Error('La sélection dépasse le nombre maximal de bulletins.');
  const issuanceIds = new Set(references.map((reference) => reference.issuanceId));
  const bulletinIds = new Set(references.map((reference) => reference.officialBulletinId));
  if (issuanceIds.size !== references.length || bulletinIds.size !== references.length) {
    throw new Error('La sélection contient des références officielles dupliquées.');
  }
  return apiFetchBlob('/api/official-bulletins/pdfs/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ references }),
  });
}

export async function fetchOfficialBulletinIssuanceStatus(
  reference: OfficialBulletinIssuanceDownloadReference,
): Promise<{
  officialBulletinId: number;
  versionId: number;
  issuanceId: number;
  copyKind: 'first' | 'duplicate';
  copyNumber: number;
  status: string;
  downloadStatus: string;
}> {
  const params = new URLSearchParams({
    schoolId: String(reference.schoolId),
    officialBulletinId: String(reference.officialBulletinId),
  });
  return apiFetch(
    `/api/official-bulletins/versions/${reference.versionId}/issuances/${reference.issuanceId}?${params.toString()}`,
    { headers: { 'Idempotency-Key': reference.idempotencyKey } },
  );
}

export async function fetchClassExamConfigurations(filters: { schoolId?: number; academicYearId?: number } = {}): Promise<ClassExamConfiguration[]> {
  const params = new URLSearchParams();
  if (filters.schoolId) params.set('schoolId', String(filters.schoolId));
  if (filters.academicYearId) params.set('academicYearId', String(filters.academicYearId));
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return apiFetch(`/api/class-exam-configurations${suffix}`);
}

export async function saveClassExamConfiguration(payload: { classId: number; schoolId?: number | null; academicYearId: number; examType: ExamType }): Promise<ClassExamConfiguration> {
  return apiFetch('/api/class-exam-configurations', { method: 'POST', body: JSON.stringify(payload) });
}

export async function deleteClassExamConfiguration(id: number): Promise<{ success: boolean }> {
  return apiFetch(`/api/class-exam-configurations/${id}`, { method: 'DELETE' });
}

export async function fetchExamResults(filters: { classId: number; academicYearId: number; examType: ExamType; schoolId?: number }): Promise<ExamResultStudentRow[]> {
  const params = new URLSearchParams({ classId: String(filters.classId), academicYearId: String(filters.academicYearId), examType: filters.examType });
  if (filters.schoolId != null) params.set('schoolId', String(filters.schoolId));
  return apiFetch(`/api/exam-results?${params.toString()}`);
}

export async function fetchStudentExamHistory(studentId: number): Promise<ExamResultRow[]> {
  return apiFetch(`/api/exam-results?studentId=${encodeURIComponent(String(studentId))}`);
}

export async function fetchMyHomeroomClasses(): Promise<HomeroomClassSummary[]> {
  return apiFetch('/api/my-homeroom-classes');
}

export async function fetchMyHomeroomClass(classId: number): Promise<HomeroomClassDetail> {
  return apiFetch(`/api/my-homeroom-classes/${encodeURIComponent(String(classId))}`);
}

export async function fetchSchoolHomeroomAssignments(schoolId: number): Promise<SchoolHomeroomAssignment[]> {
  return apiFetch(`/api/schools/${schoolId}/homeroom-assignments`);
}

export async function saveSchoolHomeroomAssignment(schoolId: number, classId: number, teacherId: number | null): Promise<void> {
  await apiFetch(`/api/schools/${schoolId}/classes/${classId}/homeroom`, {
    method: 'PUT',
    body: JSON.stringify({ teacherId }),
  });
}

export async function deleteExamResult(id: number): Promise<{ success: boolean }> {
  return apiFetch(`/api/exam-results/${id}`, { method: 'DELETE' });
}

export async function saveExamResultsBatch(payload: { classId: number; schoolId?: number | null; academicYearId: number; examType: ExamType; results: Array<{ studentId: number; resultStatus: ExamResultStatus; mention?: ExamMention | null; examSession?: string | null }> }): Promise<ExamResultRow[]> {
  return apiFetch('/api/exam-results/batch', { method: 'PUT', body: JSON.stringify(payload) });
}

// Expose a small helper so UI components can read the simulated school id
// (used in the sandbox to default selects for school_admin/teacher/parent)
export function getSimulatedSchoolId(): number | null {
  const user = getSimulatedUser();
  if (!user) return null;
  // accept numeric or string schoolId
  const sid = user.schoolId ?? user.school?.id ?? null;
  if (!sid) return null;
  return typeof sid === 'number' ? sid : parseInt(sid, 10);
}
