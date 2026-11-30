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
      generated = await result.current.runClass(4, 8);
    });

    expect(generated?.bulletins).toHaveLength(13);
    expect(generateBulletinClass).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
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
});
