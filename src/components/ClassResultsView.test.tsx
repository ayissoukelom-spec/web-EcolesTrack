import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ClassResultsView from './ClassResultsView';

const { apiFetchMock, buildClassRankingExcelMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  buildClassRankingExcelMock: vi.fn(),
}));

vi.mock('../lib/api.ts', () => ({
  apiFetch: apiFetchMock,
  getUiErrorMessage: (error: unknown, fallback?: string) => error instanceof Error ? error.message : fallback ?? null,
}));

vi.mock('../contexts/AuthContext.tsx', () => ({
  useAuth: () => ({ role: 'super_admin' }),
}));

vi.mock('../lib/classRankingExcel.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/classRankingExcel.ts')>(),
  buildClassRankingExcel: buildClassRankingExcelMock,
}));

describe('ClassResultsView', () => {
  let downloadFilename = '';
  let anchorClickSpy: ReturnType<typeof vi.spyOn>;
  let originalCreateObjectUrl: typeof URL.createObjectURL | undefined;
  let originalRevokeObjectUrl: typeof URL.revokeObjectURL | undefined;

  beforeEach(() => {
    downloadFilename = '';
    originalCreateObjectUrl = URL.createObjectURL;
    originalRevokeObjectUrl = URL.revokeObjectURL;
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:ranking') });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) {
      downloadFilename = this.download;
    });
    apiFetchMock.mockReset();
    buildClassRankingExcelMock.mockReset().mockResolvedValue(new Uint8Array([1]));
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/classes?')) {
        return [{ id: 5, name: '3ème A', schoolId: 9, academicYearId: 4 }];
      }
      if (url.startsWith('/api/school-terms?')) {
        return [
          { id: 21, name: 'Trimestre 1', periodType: 'trimester' },
          { id: 22, name: 'Semestre 1', periodType: 'semester' },
        ];
      }
      if (url.startsWith('/api/results/class-ranking?')) {
        const periodId = new URLSearchParams(url.split('?')[1]).get('periodId');
        return {
          school: { id: 9, name: 'École A' },
          class: { id: 5, name: '3ème A' },
          period: { id: Number(periodId), name: periodId === '21' ? 'Trimestre 1' : 'Semestre 1', periodType: null },
          students: [{
            studentId: 1,
            firstName: 'Alice',
            lastName: 'Akakpo',
            average: periodId === '21' ? 15 : 12,
            rank: 1,
          }],
        };
      }
      throw new Error(`Unexpected request: ${url}`);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    if (originalCreateObjectUrl) {
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: originalCreateObjectUrl });
    } else {
      Reflect.deleteProperty(URL, 'createObjectURL');
    }
    if (originalRevokeObjectUrl) {
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: originalRevokeObjectUrl });
    } else {
      Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('reloads the class ranking for the selected period', async () => {
    render(<ClassResultsView schoolsList={[{ id: 9, name: 'École A' }]} />);

    expect(screen.queryByRole('button', { name: 'Télécharger Excel' })).toBeNull();
    fireEvent.change(screen.getByLabelText('École'), { target: { value: '9' } });
    fireEvent.change(await screen.findByLabelText('Classe'), { target: { value: '5' } });

    expect(await screen.findByText('15,00')).toBeTruthy();
    const exportButton = await screen.findByRole('button', { name: 'Télécharger Excel' });
    fireEvent.click(exportButton);
    await waitFor(() => expect(anchorClickSpy).toHaveBeenCalled());
    expect(downloadFilename).toBe('classement-officiel_3eme-a_trimestre-1.xlsx');

    fireEvent.change(screen.getByLabelText('Période'), { target: { value: '22' } });
    expect(screen.queryByRole('button', { name: 'Télécharger Excel' })).toBeNull();

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(expect.stringContaining('periodId=22'));
      expect(screen.getByText('12,00')).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: 'Télécharger Excel' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Mode de classement'), { target: { value: 'custom' } });
    expect(screen.queryByRole('button', { name: 'Télécharger Excel' })).toBeNull();
  });

  it('shows a clear message when Excel generation fails', async () => {
    render(<ClassResultsView schoolsList={[{ id: 9, name: 'École A' }]} />);

    fireEvent.change(screen.getByLabelText('École'), { target: { value: '9' } });
    fireEvent.change(await screen.findByLabelText('Classe'), { target: { value: '5' } });
    const exportButton = await screen.findByRole('button', { name: 'Télécharger Excel' });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: () => { throw new Error('Excel generation failed'); },
    });

    fireEvent.click(exportButton);

    expect(await screen.findByRole('alert')).toHaveTextContent('Excel generation failed');
    expect(anchorClickSpy).not.toHaveBeenCalled();
  });

  it('calculates the non-official ranking from selected evaluations and resets it when the period changes', async () => {
    const availableEvaluations = [
      {
        id: 31,
        subjectId: 7,
        subject: 'Mathématiques',
        title: 'Devoir 1',
        type: 'devoir',
        coefficient: 2,
        maxScore: 40,
        countInBulletin: false,
        date: '2026-10-10',
      },
      {
        id: 32,
        subjectId: 8,
        subject: 'Informatique',
        title: 'Devoir 2',
        type: 'devoir',
        coefficient: 1,
        maxScore: 20,
        countInBulletin: true,
        date: '2026-10-11',
      },
      {
        id: 33,
        subjectId: 9,
        subject: 'Technique Commerciale',
        title: 'Composition 1',
        type: 'composition',
        coefficient: 3,
        maxScore: 20,
        countInBulletin: true,
        date: '2026-10-12',
      },
    ];
    apiFetchMock.mockImplementation(async (url: string, options?: { method?: string; body?: string }) => {
      if (url.startsWith('/api/classes?')) {
        return [{ id: 5, name: '3ème A', schoolId: 9, academicYearId: 4 }];
      }
      if (url.startsWith('/api/school-terms?')) {
        return [
          { id: 21, name: 'Trimestre 1', periodType: 'trimester' },
          { id: 22, name: 'Trimestre 2', periodType: 'trimester' },
        ];
      }
      if (url.startsWith('/api/results/class-ranking/available-evaluations?')) return availableEvaluations;
      if (url === '/api/results/class-ranking/custom' && options?.method === 'POST') {
        return {
          school: { id: 9, name: 'École A' },
          class: { id: 5, name: '3ème A' },
          period: { id: 21, name: 'Trimestre 1', periodType: 'trimester' },
          evaluations: availableEvaluations,
          rankedStudentCount: 1,
          calculatedAt: '2026-11-10T12:00:00.000Z',
          students: [
            {
              studentId: 1,
              matricule: 'E001',
              firstName: 'Alice',
              lastName: 'Akakpo',
              subjectAverages: [
                { subjectId: 7, subjectName: 'Mathématiques', average: 11 },
                { subjectId: 8, subjectName: 'Informatique', average: 15 },
                { subjectId: 9, subjectName: 'Technique Commerciale', average: 18 },
              ],
              missingSubjects: [],
              missingEvaluations: [],
              average: 91 / 6,
              rank: 1,
            },
            {
              studentId: 2,
              matricule: 'E002',
              firstName: 'Benoît',
              lastName: 'Zinsou',
              subjectAverages: [
                { subjectId: 7, subjectName: 'Mathématiques', average: null },
                { subjectId: 8, subjectName: 'Informatique', average: null },
                { subjectId: 9, subjectName: 'Technique Commerciale', average: null },
              ],
              missingSubjects: ['Mathématiques', 'Informatique', 'Technique Commerciale'],
              missingEvaluations: [
                'Mathématiques — Devoir 1',
                'Informatique — Devoir 2',
                'Technique Commerciale — Composition 1',
              ],
              average: null,
              rank: null,
            },
          ],
        };
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    render(<ClassResultsView schoolsList={[{ id: 9, name: 'École A' }]} />);

    fireEvent.change(screen.getByLabelText('Mode de classement'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('École'), { target: { value: '9' } });
    fireEvent.change(await screen.findByLabelText('Classe'), { target: { value: '5' } });
    const firstEvaluation = await screen.findByLabelText('Mathématiques — Devoir 1');
    const secondEvaluation = await screen.findByLabelText('Informatique — Devoir 2');
    const thirdEvaluation = await screen.findByLabelText('Technique Commerciale — Composition 1');
    expect(screen.getByText(/compositions à prendre en compte/)).toBeTruthy();
    expect(await screen.findByText(/hors bulletin/)).toBeTruthy();
    fireEvent.click(firstEvaluation);
    fireEvent.click(secondEvaluation);
    fireEvent.click(thirdEvaluation);
    fireEvent.click(screen.getByRole('button', { name: 'Calculer les rangs' }));

    expect(await screen.findByText('E001')).toBeTruthy();
    expect(screen.getAllByText('Classement personnalisé — non officiel')).toHaveLength(2);
    expect(screen.getByText('15,17')).toBeTruthy();
    const rowWithWeightedAverage = screen.getByText('E001').closest('tr');
    expect(rowWithWeightedAverage?.querySelectorAll('td')[3].textContent).toBe('11,00');
    expect(rowWithWeightedAverage?.querySelectorAll('td')[4].textContent).toBe('15,00');
    expect(rowWithWeightedAverage?.querySelectorAll('td')[5].textContent).toBe('18,00');
    expect(rowWithWeightedAverage?.querySelectorAll('td')[6].textContent).toBe('15,17');
    const exportButton = screen.getByRole('button', { name: 'Télécharger Excel' });
    fireEvent.click(exportButton);
    await waitFor(() => expect(anchorClickSpy).toHaveBeenCalled());
    expect(downloadFilename).toBe('classement-personnalise_3eme-a_trimestre-1.xlsx');
    expect(buildClassRankingExcelMock).toHaveBeenCalledWith(expect.objectContaining({
      rankingType: 'custom',
      subjectNames: ['Mathématiques', 'Informatique', 'Technique Commerciale'],
      students: expect.arrayContaining([
        expect.objectContaining({
          rank: '1er',
          subjectAverages: [11, 15, 18],
          average: 91 / 6,
        }),
        expect.objectContaining({
          rank: '—',
          subjectAverages: [null, null, null],
          average: null,
        }),
      ]),
    }));
    expect(screen.queryByText('Notes / matières manquantes')).toBeNull();
    const rowWithoutGrade = screen.getByText('E002').closest('tr');
    expect(rowWithoutGrade?.querySelectorAll('td')).toHaveLength(7);
    expect(rowWithoutGrade?.querySelectorAll('td')[3].textContent).toBe('—');
    expect(rowWithoutGrade?.querySelectorAll('td')[4].textContent).toBe('—');
    expect(rowWithoutGrade?.querySelectorAll('td')[5].textContent).toBe('—');
    expect(rowWithoutGrade?.querySelectorAll('td')[6].textContent).toBe('—');
    expect(apiFetchMock).toHaveBeenCalledWith('/api/results/class-ranking/custom', {
      method: 'POST',
      body: JSON.stringify({
        schoolId: 9,
        classId: 5,
        periodId: 21,
        evaluationIds: [31, 32, 33],
      }),
    });

    fireEvent.change(screen.getByLabelText('Période'), { target: { value: '22' } });
    expect(screen.queryByRole('button', { name: 'Télécharger Excel' })).toBeNull();
    await waitFor(() => {
      expect(screen.queryByText('E001')).toBeNull();
      expect(screen.getByLabelText('Mathématiques — Devoir 1')).not.toBeChecked();
      expect(screen.getByLabelText('Informatique — Devoir 2')).not.toBeChecked();
      expect(screen.getByLabelText('Technique Commerciale — Composition 1')).not.toBeChecked();
      expect(apiFetchMock).toHaveBeenCalledWith(expect.stringContaining('periodId=22'));
    });
  });
});
