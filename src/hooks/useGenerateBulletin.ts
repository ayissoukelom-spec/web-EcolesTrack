import { useRef, useState } from 'react';
import {
  generateBulletin,
  generateBulletinClass,
  generateMonthlyBulletin,
  type MonthlyBulletinGenerationInput,
  type MonthlyBulletinGenerationResult,
} from '../lib/api.ts';
import type { InterrogationBySubject, InterrogationRule } from '../lib/bulletinCalculation.ts';

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
    const random = Math.floor(Math.random() * 16);
    return (character === 'x' ? random : (random & 0x3) | 0x8).toString(16);
  });
}

function getGenerationErrorMessage(error: unknown, fallback: string): string {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : null;
  const code = typeof record?.code === 'string' ? record.code : '';
  if (code === 'OFFICIAL_BULLETIN_GENERATION_DATABASE_ERROR') {
    return typeof record?.message === 'string'
      && record.message.startsWith('La génération du bulletin officiel')
      ? record.message
      : 'La génération du bulletin a rencontré une erreur technique. Réessayez.';
  }
  if (/^[0-9A-Z]{5}$/.test(code)) {
    return `La génération du bulletin a rencontré une erreur technique (code PostgreSQL ${code}).`;
  }
  const message = record?.message;
  if (typeof message !== 'string' || !message.trim()) return fallback;
  if (/failed to generate|generation impossible|automatic official bulletin issuance failed/i.test(message)) {
    return fallback;
  }
  return message;
}

function canResumeGenerationAfterError(error: unknown): boolean {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : null;
  return ![
    'OFFICIAL_BULLETIN_CALCULATION_SOURCE_CHANGED',
    'OFFICIAL_BULLETIN_IDEMPOTENCY_CONFLICT',
  ].includes(typeof record?.code === 'string' ? record.code : '');
}

function getPendingKey(keys: Map<string, string>, scope: string): string {
  const inMemory = keys.get(scope);
  if (inMemory) return inMemory;
  if (typeof localStorage !== 'undefined') {
    try {
      const persisted = localStorage.getItem(`ecoletrack_bulletin_generation_key:${scope}`);
      if (persisted) {
        keys.set(scope, persisted);
        return persisted;
      }
    } catch {
      // PostgreSQL remains authoritative; this storage only preserves request idempotency.
    }
  }
  const created = createIdempotencyKey();
  keys.set(scope, created);
  try {
    localStorage.setItem(`ecoletrack_bulletin_generation_key:${scope}`, created);
  } catch {
    // Keep the key in memory when browser storage is unavailable.
  }
  return created;
}

function clearPendingKey(keys: Map<string, string>, scope: string): void {
  keys.delete(scope);
  try {
    localStorage.removeItem(`ecoletrack_bulletin_generation_key:${scope}`);
  } catch {
    // The in-memory key is still cleared; the server remains the source of truth.
  }
}

function getInterrogationRulesScopeSuffix(rules?: InterrogationBySubject): string {
  const bestRules = Object.entries(rules ?? {})
    .filter((entry): entry is [string, Extract<InterrogationRule, { mode: 'best_n' }>] => entry[1].mode === 'best_n')
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([subjectKey, rule]) => `${subjectKey}=${rule.count}`);
  return bestRules.length > 0 ? `:rules:${bestRules.join(',')}` : '';
}

function isPreflightGenerationRejection(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'generationStage' in error
    && error.generationStage === 'preflight_rejected';
}

export function useGenerateBulletin() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const pendingKeys = useRef(new Map<string, string>());
  const pendingMonthlyGenerationIds = useRef(new Map<string, number>());
  const monthlyRequestInFlight = useRef(false);

  const getPendingMonthlyGenerationId = (scope: string): number | null => {
    const inMemory = pendingMonthlyGenerationIds.current.get(scope);
    if (inMemory) return inMemory;
    try {
      const persisted = Number(localStorage.getItem(`ecoletrack_monthly_bulletin_generation:${scope}`));
      if (Number.isSafeInteger(persisted) && persisted > 0) {
        pendingMonthlyGenerationIds.current.set(scope, persisted);
        return persisted;
      }
    } catch {
      return null;
    }
    return null;
  };

  const persistMonthlyGenerationId = (scope: string, generationId: number) => {
    pendingMonthlyGenerationIds.current.set(scope, generationId);
    try {
      localStorage.setItem(`ecoletrack_monthly_bulletin_generation:${scope}`, String(generationId));
    } catch {
      // The in-memory generation ID remains available for a same-page retry.
    }
  };

  const clearPendingMonthlyGeneration = (scope: string) => {
    pendingMonthlyGenerationIds.current.delete(scope);
    try {
      localStorage.removeItem(`ecoletrack_monthly_bulletin_generation:${scope}`);
    } catch {
      // A stale local key is harmless; the server remains authoritative.
    }
  };

  const hasPendingMonthlyGeneration = (scope: string, interrogationBySubject?: InterrogationBySubject) => (
    getPendingMonthlyGenerationId(`${scope}${getInterrogationRulesScopeSuffix(interrogationBySubject)}`) != null
  );

  const run = async (
    studentId: number,
    termId: number,
    interrogationBySubject?: InterrogationBySubject,
  ) => {
    setLoading(true);
    setError(null);
    setSuccess(null);
    const scope = `individual:${studentId}:${termId}${getInterrogationRulesScopeSuffix(interrogationBySubject)}`;
    const idempotencyKey = getPendingKey(pendingKeys.current, scope);
    try {
      const created = await generateBulletin(studentId, termId, idempotencyKey, interrogationBySubject);
      clearPendingKey(pendingKeys.current, scope);
      setSuccess(created.officialIssuance
        ? created.officialIssuance.resumed
          ? 'Opération officielle reprise et terminée.'
          : created.officialIssuance.copyKind === 'duplicate'
            ? `DUPLICATA n°${created.officialIssuance.copyNumber} émis officiellement.`
            : 'Première émission officielle terminée.'
        : 'Bulletin généré avec succès.');
      return created;
    } catch (err: any) {
      if (!canResumeGenerationAfterError(err)) clearPendingKey(pendingKeys.current, scope);
      setError(getGenerationErrorMessage(err, 'La génération du bulletin a échoué.'));
      return null;
    } finally {
      setLoading(false);
    }
  };

  const runMany = async (
    studentIds: number[],
    termId: number,
    interrogationBySubject?: InterrogationBySubject,
  ): Promise<Array<{ id?: number; studentId: number }>> => {
    const uniqueStudentIds = Array.from(new Set(studentIds.filter((id) => Number.isInteger(id) && id > 0)));
    if (uniqueStudentIds.length === 0) return [];

    setLoading(true);
    setError(null);
    setSuccess(null);
    const created: Array<{ id?: number; studentId: number }> = [];
    const failedStudentIds: number[] = [];
    try {
      for (const studentId of uniqueStudentIds) {
        const itemScope = `individual:${studentId}:${termId}${getInterrogationRulesScopeSuffix(interrogationBySubject)}`;
        const idempotencyKey = getPendingKey(pendingKeys.current, itemScope);
        try {
          const generated = await generateBulletin(studentId, termId, idempotencyKey, interrogationBySubject);
          created.push({ id: generated?.id, studentId });
          clearPendingKey(pendingKeys.current, itemScope);
        } catch {
          failedStudentIds.push(studentId);
        }
      }

      if (created.length > 0) {
        setSuccess(`${created.length} bulletin(s) généré(s) avec succès.`);
      }
      if (failedStudentIds.length > 0) {
        setError(`${failedStudentIds.length} élève(s) n’ont pas pu être généré(s).`);
      }
      return created;
    } catch (err: any) {
      setError(getGenerationErrorMessage(err, 'La génération en lot a échoué.'));
      return created;
    } finally {
      setLoading(false);
    }
  };

  const runClass = async (
    classId: number,
    termId: number,
    schoolId: number,
    academicYearId: number,
    interrogationBySubject?: InterrogationBySubject,
    onPreflightRejection?: () => void,
  ) => {
    if (
      !Number.isSafeInteger(classId) || classId <= 0
      || !Number.isSafeInteger(termId) || termId <= 0
      || !Number.isSafeInteger(schoolId) || schoolId <= 0
      || !Number.isSafeInteger(academicYearId) || academicYearId <= 0
    ) {
      setError('Sélectionnez une école, une année, une classe et une période valides.');
      return null;
    }
    setLoading(true);
    setError(null);
    setSuccess(null);
    const scope = `class:${schoolId}:${academicYearId}:${classId}:${termId}${getInterrogationRulesScopeSuffix(interrogationBySubject)}`;
    const idempotencyKey = getPendingKey(pendingKeys.current, scope);
    try {
      const result = await generateBulletinClass(classId, termId, schoolId, idempotencyKey, interrogationBySubject);
      if (result.status === 'completed') {
        clearPendingKey(pendingKeys.current, scope);
        setSuccess(result.bulletins.some((bulletin) => bulletin.officialIssuance)
          ? `${result.completedCount} émission(s) officielle(s) terminée(s).`
          : `${result.completedCount} bulletin(s) généré(s) avec succès.`);
      } else if (result.status === 'incomplete') {
        const failureCount = result.failedBulletins?.length ?? result.expectedCount - result.completedCount;
        const hasRequestConflict = result.failedBulletins?.some((failure) => [
          'OFFICIAL_BULLETIN_IDEMPOTENCY_CONFLICT',
          'OFFICIAL_BULLETIN_CALCULATION_SOURCE_CHANGED',
          'OFFICIAL_BULLETIN_CALCULATION_SOURCE_UNAVAILABLE',
        ].includes(failure.code)) ?? false;
        if (hasRequestConflict) clearPendingKey(pendingKeys.current, scope);
        const failures = result.failedBulletins?.slice(0, 3)
          .map((failure) => `Élève ${failure.studentId} : ${failure.message}`)
          .join('; ');
        setError(`Génération incomplète : ${result.completedCount}/${result.expectedCount} bulletin(s) généré(s).${failures ? ` ${failureCount} échec(s) : ${failures}` : ''}`);
      } else {
        const hasRequestConflict = result.failedBulletins?.some((failure) => [
          'OFFICIAL_BULLETIN_IDEMPOTENCY_CONFLICT',
          'OFFICIAL_BULLETIN_CALCULATION_SOURCE_CHANGED',
          'OFFICIAL_BULLETIN_CALCULATION_SOURCE_UNAVAILABLE',
        ].includes(failure.code)) ?? false;
        if (hasRequestConflict) clearPendingKey(pendingKeys.current, scope);
        const failures = result.failedBulletins?.slice(0, 3)
          .map((failure) => `Élève ${failure.studentId} : ${failure.message}`)
          .join('; ');
        setError(failures
          ? `Génération officielle impossible (${result.failedBulletins?.length ?? 0} échec(s)) : ${failures}`
          : 'La génération de classe a échoué.');
      }
      return result;
    } catch (err: any) {
      if (isPreflightGenerationRejection(err)) onPreflightRejection?.();
      if (!canResumeGenerationAfterError(err)) clearPendingKey(pendingKeys.current, scope);
      setError(getGenerationErrorMessage(err, 'La génération de classe a échoué.'));
      return null;
    } finally {
      setLoading(false);
    }
  };

  const resetIndividualGenerationKeys = (studentId: number, termId: number): void => {
    if (!Number.isSafeInteger(studentId) || studentId <= 0
      || !Number.isSafeInteger(termId) || termId <= 0) return;
    const scopePrefix = `individual:${studentId}:${termId}`;
    for (const scope of Array.from(pendingKeys.current.keys())) {
      if (scope === scopePrefix || scope.startsWith(`${scopePrefix}:rules:`)) {
        clearPendingKey(pendingKeys.current, scope);
      }
    }
    if (typeof localStorage === 'undefined') return;
    const storagePrefix = 'ecoletrack_bulletin_generation_key:';
    try {
      const keysToRemove: string[] = [];
      for (let index = 0; index < localStorage.length; index += 1) {
        const storageKey = localStorage.key(index);
        if (!storageKey?.startsWith(storagePrefix)) continue;
        const scope = storageKey.slice(storagePrefix.length);
        if (scope === scopePrefix || scope.startsWith(`${scopePrefix}:rules:`)) {
          keysToRemove.push(storageKey);
        }
      }
      keysToRemove.forEach((storageKey) => localStorage.removeItem(storageKey));
    } catch {
      // The server remains authoritative; a later request is still checked against the registry.
    }
  };

  const runMonthly = async (
    mode: 'individual' | 'class',
    scope: string,
    input: MonthlyBulletinGenerationInput,
  ): Promise<MonthlyBulletinGenerationResult | null> => {
    if (monthlyRequestInFlight.current || loading) return null;
    monthlyRequestInFlight.current = true;
    setLoading(true);
    setError(null);
    setSuccess(null);
    const scopedGenerationKey = `${scope}${getInterrogationRulesScopeSuffix(input.interrogationBySubject)}`;
    const pendingGenerationId = getPendingMonthlyGenerationId(scopedGenerationKey);
    try {
      const result = await generateMonthlyBulletin(mode, {
        ...input,
        ...(pendingGenerationId == null ? {} : { generationId: pendingGenerationId }),
      });
      if (result.generationId > 0 && result.status !== 'completed') {
        persistMonthlyGenerationId(scopedGenerationKey, result.generationId);
        setError(
          `Génération mensuelle incomplète : ${result.completedCount}/${result.expectedCount} bulletin(s). Une nouvelle tentative reprendra cette génération.`,
        );
      } else {
        clearPendingMonthlyGeneration(scopedGenerationKey);
        setSuccess(`${result.completedCount}/${result.expectedCount} bulletin(s) mensuel(s) généré(s).`);
      }
      return result;
    } catch (err) {
      const record = err && typeof err === 'object' ? err as Record<string, unknown> : null;
      const generationId = record?.generationId;
      if (typeof generationId === 'number' && Number.isSafeInteger(generationId) && generationId > 0) {
        persistMonthlyGenerationId(scopedGenerationKey, generationId);
      }
      if (
        record?.code === 'MONTHLY_GENERATION_SOURCE_CHANGED'
        || record?.code === 'MONTHLY_GENERATION_RULES_CHANGED'
      ) {
        clearPendingMonthlyGeneration(scopedGenerationKey);
      } else if (record?.code === 'MONTHLY_GENERATION_NOT_FOUND' && record.generationId == null) {
        clearPendingMonthlyGeneration(scopedGenerationKey);
      }
      setError(getGenerationErrorMessage(err, 'La génération mensuelle a échoué.'));
      return null;
    } finally {
      monthlyRequestInFlight.current = false;
      setLoading(false);
    }
  };

  return {
    loading,
    error,
    success,
    setError,
    setSuccess,
    run,
    runMany,
    runClass,
    resetIndividualGenerationKeys,
    runMonthly,
    hasPendingMonthlyGeneration,
  };
}
