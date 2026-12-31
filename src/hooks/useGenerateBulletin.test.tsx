import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateBulletin, generateBulletinClass, generateMonthlyBulletin } from '../lib/api.ts';
import { useGenerateBulletin } from './useGenerateBulletin';

vi.mock('../lib/api.ts', () => ({
  generateBulletin: vi.fn(),
  generateBulletinClass: vi.fn(),
  generateMonthlyBulletin: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  if (typeof localStorage !== 'undefined') {
    localStorage.clear();
  }
});

describe('useGenerateBulletin', () => {
  it('reuses the same idempotency key after a technical retry without a confirmation prompt', async () => {
    const generateBulletinMock = vi.mocked(generateBulletin);
    generateBulletinMock
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce({ id: 560 });
    const confirm = vi.spyOn(window, 'confirm');
    const { result } = renderHook(() => useGenerateBulletin());

    await act(async () => {
      await result.current.run(10, 8);
    });
    await act(async () => {
      await result.current.run(10, 8);
    });

    expect(generateBulletinMock).toHaveBeenCalledTimes(2);
    expect(generateBulletinMock.mock.calls[0]?.[2]).toBe(generateBulletinMock.mock.calls[1]?.[2]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('uses a distinct idempotency identity when best-N parameters change', async () => {
    const generateBulletinMock = vi.mocked(generateBulletin);
    generateBulletinMock
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockRejectedValueOnce(new Error('temporary failure'));
    const { result } = renderHook(() => useGenerateBulletin());
    const firstRules = { 'subject:12': { mode: 'best_n' as const, count: 1 } };
    const changedRules = { 'subject:12': { mode: 'best_n' as const, count: 2 } };

    await act(async () => {
      await result.current.run(10, 8, firstRules);
      await result.current.run(10, 8, firstRules);
      await result.current.run(10, 8, changedRules);
    });

    const keys = generateBulletinMock.mock.calls.map((call) => call[2]);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('uses a new key after the server rejects a retry because source data changed', async () => {
    const generateBulletinMock = vi.mocked(generateBulletin);
    generateBulletinMock
      .mockRejectedValueOnce(Object.assign(new Error('Les sources ont changé.'), {
        code: 'OFFICIAL_BULLETIN_CALCULATION_SOURCE_CHANGED',
      }))
      .mockResolvedValueOnce({ id: 560 });
    const { result } = renderHook(() => useGenerateBulletin());

    await act(async () => {
      await result.current.run(10, 8);
      await result.current.run(10, 8);
    });

    expect(generateBulletinMock.mock.calls[0]?.[2]).not.toBe(generateBulletinMock.mock.calls[1]?.[2]);
  });

  it('rotates only the individual retry key after an audited preparation abandonment', async () => {
    const generateBulletinMock = vi.mocked(generateBulletin)
      .mockRejectedValueOnce(new Error('interrupted after reservation'))
      .mockResolvedValueOnce({ id: 560 });
    const { result } = renderHook(() => useGenerateBulletin());

    await act(async () => {
      await result.current.run(889, 9);
    });
    const previousKey = generateBulletinMock.mock.calls[0]?.[2];

    act(() => result.current.resetIndividualGenerationKeys(889, 9));

    await act(async () => {
      await result.current.run(889, 9);
    });
    expect(generateBulletinMock.mock.calls[1]?.[2]).not.toBe(previousKey);
  });

  it('uses a fresh idempotency key for each intentional generation after success', async () => {
    const generateBulletinMock = vi.mocked(generateBulletin)
      .mockResolvedValue({ id: 560 });
    const { result } = renderHook(() => useGenerateBulletin());

    for (let index = 0; index < 5; index += 1) {
      await act(async () => {
        await result.current.run(10, 8);
      });
    }

    const keys = generateBulletinMock.mock.calls.map((call) => call[2]);
    expect(keys).toHaveLength(5);
    expect(new Set(keys).size).toBe(5);
  });

  it('generates a selected set as separate individual requests', async () => {
    const generateBulletinMock = vi.mocked(generateBulletin)
      .mockImplementation(async (studentId) => ({ id: studentId + 100 }));
    const { result } = renderHook(() => useGenerateBulletin());

    let generated: Array<{ id?: number; studentId: number }> = [];
    await act(async () => {
      generated = await result.current.runMany([10, 11, 12], 8);
    });

    expect(generated).toEqual([
      { id: 110, studentId: 10 },
      { id: 111, studentId: 11 },
      { id: 112, studentId: 12 },
    ]);
    expect(generateBulletinMock).toHaveBeenCalledTimes(3);
    expect(new Set(generateBulletinMock.mock.calls.map((call) => call[0]))).toEqual(
      new Set([10, 11, 12]),
    );
  });

  it('submits a class as one collective request and does not prompt for recovery', async () => {
    const resultForClass = {
      generationId: 9,
      status: 'completed' as const,
      expectedCount: 13,
      completedCount: 13,
      bulletinIds: Array.from({ length: 13 }, (_, index) => index + 1),
      bulletins: Array.from({ length: 13 }, (_, index) => ({
        id: index + 1,
        studentId: index + 101,
      })),
    };
    vi.mocked(generateBulletinClass).mockResolvedValue(resultForClass);
    const confirm = vi.spyOn(window, 'confirm');
    const { result } = renderHook(() => useGenerateBulletin());

    let generated: Awaited<ReturnType<typeof generateBulletinClass>> | null = null;
    await act(async () => {
      generated = await result.current.runClass(4, 8, 21, 3);
    });

    expect(generated?.bulletins).toHaveLength(13);
    expect(generateBulletinClass).toHaveBeenCalledWith(
      4,
      8,
      21,
      expect.any(String),
      undefined,
    );
    expect(confirm).not.toHaveBeenCalled();
  });

  it('scopes a class request key by school, academic year, class and period', async () => {
    vi.mocked(generateBulletinClass).mockRejectedValue(new Error('temporary failure'));
    const { result } = renderHook(() => useGenerateBulletin());

    await act(async () => {
      await result.current.runClass(4, 8, 21, 3);
      await result.current.runClass(4, 8, 22, 3);
      await result.current.runClass(4, 8, 21, 4);
      await result.current.runClass(4, 9, 21, 3);
      await result.current.runClass(5, 8, 21, 3);
      await result.current.runClass(4, 8, 21, 3, {
        'subject:12': { mode: 'best_n', count: 1 },
      });
    });

    const keys = vi.mocked(generateBulletinClass).mock.calls.map((call) => call[3]);
    expect(new Set(keys).size).toBe(6);
  });

  it('reuses a class key for a partial retry and rotates it after an explicit server idempotency conflict', async () => {
    const classMock = vi.mocked(generateBulletinClass);
    classMock
      .mockResolvedValueOnce({
        generationId: 21,
        status: 'incomplete',
        expectedCount: 2,
        completedCount: 1,
        bulletinIds: [110],
        bulletins: [{ id: 110, studentId: 10 }],
        failedBulletins: [{
          studentId: 11,
          code: 'OFFICIAL_BULLETIN_GENERATION_FAILED',
          message: 'Échec technique.',
        }],
      })
      .mockResolvedValueOnce({
        generationId: 21,
        status: 'completed',
        expectedCount: 2,
        completedCount: 2,
        bulletinIds: [110, 111],
        bulletins: [{ id: 110, studentId: 10 }, { id: 111, studentId: 11 }],
      })
      .mockResolvedValueOnce({
        generationId: 21,
        status: 'failed',
        expectedCount: 2,
        completedCount: 0,
        bulletinIds: [],
        bulletins: [],
        failedBulletins: [{
          studentId: 11,
          code: 'OFFICIAL_BULLETIN_IDEMPOTENCY_CONFLICT',
          message: 'Cette demande ne correspond plus aux paramètres précédents.',
        }],
      })
      .mockResolvedValueOnce({
        generationId: 22,
        status: 'completed',
        expectedCount: 2,
        completedCount: 2,
        bulletinIds: [110, 111],
        bulletins: [{ id: 110, studentId: 10 }, { id: 111, studentId: 11 }],
      });
    const { result } = renderHook(() => useGenerateBulletin());

    await act(async () => {
      await result.current.runClass(4, 8, 21, 3);
      await result.current.runClass(4, 8, 21, 3);
    });
    expect(classMock.mock.calls[0]?.[3]).toBe(classMock.mock.calls[1]?.[3]);

    await act(async () => {
      await result.current.runClass(4, 8, 21, 3);
      await result.current.runClass(4, 8, 21, 3);
    });
    expect(classMock.mock.calls[2]?.[3]).not.toBe(classMock.mock.calls[1]?.[3]);
  });

  it('clears only the preflight UI marker and reuses the same key through uncertain retries', async () => {
    const classMock = vi.mocked(generateBulletinClass);
    classMock
      .mockRejectedValueOnce(Object.assign(new Error('School scope is required.'), {
        code: 'BULLETIN_SCHOOL_SCOPE_REQUIRED',
        generationStage: 'preflight_rejected',
      }))
      .mockRejectedValueOnce(new Error('Network request failed'))
      .mockResolvedValueOnce({
        generationId: 19,
        status: 'completed',
        expectedCount: 1,
        completedCount: 1,
        bulletinIds: [101],
        bulletins: [{ id: 101, studentId: 10 }],
      });
    const onPreflightRejection = vi.fn();
    const { result } = renderHook(() => useGenerateBulletin());

    await act(async () => {
      await result.current.runClass(4, 8, 21, 3, undefined, onPreflightRejection);
    });
    expect(onPreflightRejection).toHaveBeenCalledOnce();

    await act(async () => {
      await result.current.runClass(4, 8, 21, 3, undefined, onPreflightRejection);
    });
    expect(onPreflightRejection).toHaveBeenCalledOnce();

    await act(async () => {
      await result.current.runClass(4, 8, 21, 3, undefined, onPreflightRejection);
    });

    const keys = classMock.mock.calls.map((call) => call[3]);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[1]).toBe(keys[2]);
  });

  it('reuses the persisted class key after an older unclassified validation failure', async () => {
    const classMock = vi.mocked(generateBulletinClass);
    classMock
      .mockRejectedValueOnce(new Error('Selected term is not compatible with the class cycle'))
      .mockResolvedValueOnce({
        generationId: 20,
        status: 'completed',
        expectedCount: 1,
        completedCount: 1,
        bulletinIds: [101],
        bulletins: [{ id: 101, studentId: 10 }],
      });
    const onPreflightRejection = vi.fn();
    const { result } = renderHook(() => useGenerateBulletin());

    await act(async () => {
      await result.current.runClass(4, 8, 21, 3, undefined, onPreflightRejection);
    });
    await act(async () => {
      await result.current.runClass(4, 8, 21, 3, undefined, onPreflightRejection);
    });

    expect(onPreflightRejection).not.toHaveBeenCalled();
    expect(classMock.mock.calls[0]?.[3]).toBe(classMock.mock.calls[1]?.[3]);
  });

  it('resumes the same monthly generation ID after an incomplete request', async () => {
    const monthlyMock = vi.mocked(generateMonthlyBulletin);
    const failure = Object.assign(new Error('Génération mensuelle incomplète.'), { generationId: 73 });
    monthlyMock
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({
        generationId: 73,
        generationType: 'monthly',
        status: 'completed',
        expectedCount: 1,
        completedCount: 1,
        bulletins: [{ id: 'monthly-uuid', studentId: 10 }],
        failedBulletins: [],
      });
    const { result } = renderHook(() => useGenerateBulletin());
    const input = {
      studentId: 10,
      termId: 8,
      month: 6,
      year: 2026,
      selectedEvaluationIds: [4, 5],
    };

    await act(async () => {
      await result.current.runMonthly('individual', 'scope-monthly-individual', input);
    });
    await act(async () => {
      await result.current.runMonthly('individual', 'scope-monthly-individual', input);
    });

    expect(monthlyMock).toHaveBeenNthCalledWith(1, 'individual', input);
    expect(monthlyMock).toHaveBeenNthCalledWith(2, 'individual', { ...input, generationId: 73 });
    expect(result.current.hasPendingMonthlyGeneration('scope-monthly-individual')).toBe(false);
  });

  it('resumes monthly requests only when their best-N parameters match', async () => {
    const monthlyMock = vi.mocked(generateMonthlyBulletin);
    const firstRules = { 'subject:12': { mode: 'best_n' as const, count: 1 } };
    const changedRules = { 'subject:12': { mode: 'best_n' as const, count: 2 } };
    monthlyMock
      .mockRejectedValueOnce(Object.assign(new Error('incomplete'), { generationId: 73 }))
      .mockResolvedValueOnce({
        generationId: 73,
        generationType: 'monthly',
        status: 'completed',
        expectedCount: 1,
        completedCount: 1,
        bulletins: [{ id: 'monthly-uuid', studentId: 10 }],
        failedBulletins: [],
      })
      .mockRejectedValueOnce(Object.assign(new Error('incomplete'), { generationId: 74 }));
    const { result } = renderHook(() => useGenerateBulletin());
    const input = {
      studentId: 10,
      termId: 8,
      month: 6,
      year: 2026,
      selectedEvaluationIds: [4, 5],
      interrogationBySubject: firstRules,
    };

    await act(async () => {
      await result.current.runMonthly('individual', 'scope-monthly-rule-change', input);
    });
    expect(result.current.hasPendingMonthlyGeneration('scope-monthly-rule-change', firstRules)).toBe(true);

    await act(async () => {
      await result.current.runMonthly('individual', 'scope-monthly-rule-change', input);
    });
    expect(monthlyMock.mock.calls[1]?.[1].generationId).toBe(73);
    expect(result.current.hasPendingMonthlyGeneration('scope-monthly-rule-change', firstRules)).toBe(false);

    await act(async () => {
      await result.current.runMonthly('individual', 'scope-monthly-rule-change', {
        ...input,
        interrogationBySubject: changedRules,
      });
    });
    expect(monthlyMock.mock.calls[2]?.[1].generationId).toBeUndefined();
    expect(monthlyMock.mock.calls[2]?.[1].interrogationBySubject).toEqual(changedRules);
  });

  it('clears a stale monthly class generation ID only when the server confirms it is missing', async () => {
    const monthlyMock = vi.mocked(generateMonthlyBulletin);
    monthlyMock
      .mockRejectedValueOnce(Object.assign(new Error('incomplete'), { generationId: 73 }))
      .mockRejectedValueOnce(Object.assign(new Error('not found'), {
        code: 'MONTHLY_GENERATION_NOT_FOUND',
      }))
      .mockResolvedValueOnce({
        generationId: 74,
        generationType: 'monthly',
        status: 'completed',
        expectedCount: 1,
        completedCount: 1,
        bulletins: [{ id: 'monthly-uuid', studentId: 10 }],
        failedBulletins: [],
      });
    const { result } = renderHook(() => useGenerateBulletin());
    const input = {
      schoolId: 21,
      classId: 4,
      termId: 8,
      month: 6,
      year: 2026,
      selectedEvaluationIds: [1],
    };

    await act(async () => {
      await result.current.runMonthly('class', 'scope-monthly-class', input);
    });
    await act(async () => {
      await result.current.runMonthly('class', 'scope-monthly-class', input);
    });
    expect(result.current.hasPendingMonthlyGeneration('scope-monthly-class')).toBe(false);

    await act(async () => {
      await result.current.runMonthly('class', 'scope-monthly-class', input);
    });
    expect(monthlyMock.mock.calls[0]?.[1].generationId).toBeUndefined();
    expect(monthlyMock.mock.calls[1]?.[1].generationId).toBe(73);
    expect(monthlyMock.mock.calls[2]?.[1].generationId).toBeUndefined();
  });
});
