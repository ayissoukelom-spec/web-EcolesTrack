// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BulletinDetail from './BulletinDetail';

describe('BulletinDetail PDF download action', () => {
  afterEach(() => {
    cleanup();
  });

  it('uses the monthly PDF action for a selected monthly bulletin', () => {
    const onDownloadPdf = vi.fn();
    const onDownloadMonthlyPdf = vi.fn();
    render(
      <BulletinDetail
        detail={null}
        monthlyDetail={{
          id: 'monthly-bulletin-id',
          schoolId: 1,
          studentId: 1,
          studentName: 'Élève Test',
          classId: 1,
          className: 'Classe Test',
          schoolYearId: 1,
          schoolYearName: '2026-2027',
          termId: 1,
          termName: 'Trimestre 1',
          periodMonth: '2026-06-01',
          average: 14,
          rank: 1,
          generatedAt: '2026-06-30T12:00:00.000Z',
          createdAt: '2026-06-30T12:00:00.000Z',
          classHighestAverage: 14,
          classLowestAverage: 11,
          classAverage: 12,
          totalPoints: 28,
          totalCoefficients: 2,
          unjustifiedAbsencesCount: 0,
          unjustifiedLateArrivalMinutes: 0,
          appreciation: null,
          evaluationSelectionSnapshot: [],
          subjectResultsSnapshot: [],
          calculationParametersSnapshot: { generationMode: 'individual' },
          generationId: 12,
        }}
        loading={false}
        monthlyLoading={false}
        error={null}
        monthlyError={null}
        selectedId={null}
        selectedMonthlyId="monthly-bulletin-id"
        liveNotes={[]}
        pdfLoading={false}
        onDownloadPdf={onDownloadPdf}
        onDownloadMonthlyPdf={onDownloadMonthlyPdf}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Télécharger le PDF' }));

    expect(onDownloadMonthlyPdf).toHaveBeenCalledOnce();
    expect(onDownloadPdf).not.toHaveBeenCalled();
    expect(screen.queryByText(/QR|DUPLICATA|ORIGINAL/)).not.toBeInTheDocument();
  });

  it('does not expose monthly download actions before a saved detail is loaded', () => {
    render(
      <BulletinDetail
        detail={null}
        monthlyDetail={null}
        loading={false}
        monthlyLoading={false}
        error={null}
        monthlyError={null}
        selectedId={null}
        selectedMonthlyId="not-yet-loaded"
        liveNotes={[]}
        pdfLoading={false}
        onDownloadPdf={() => undefined}
        onDownloadMonthlyPdf={() => undefined}
      />
    );

    expect(screen.queryByRole('button', { name: 'Télécharger le PDF' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Télécharger les bulletins de la classe' })).not.toBeInTheDocument();
  });

  it('shows progress and disables the button while the PDF is downloading', () => {
    const onDownloadPdf = vi.fn();
    render(
      <BulletinDetail
        detail={null}
        monthlyDetail={null}
        loading={false}
        monthlyLoading={false}
        error={null}
        monthlyError={null}
        selectedId={3}
        selectedMonthlyId={null}
        liveNotes={[]}
        pdfLoading
        onDownloadPdf={onDownloadPdf}
        onDownloadMonthlyPdf={() => undefined}
      />
    );

    const button = screen.getByRole('button', { name: 'Téléchargement en cours…' });
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(button.querySelector('svg')?.classList.contains('animate-spin')).toBe(true);
    fireEvent.click(button);
    expect(onDownloadPdf).not.toHaveBeenCalled();
  });
});
