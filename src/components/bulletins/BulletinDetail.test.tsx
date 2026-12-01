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

describe('BulletinDetail calculation traces', () => {
  afterEach(() => {
    cleanup();
  });

  const renderDetail = (calculationSnapshot: Record<string, unknown> | null) => render(
    <BulletinDetail
      detail={{
        id: 1,
        studentId: 2,
        studentName: 'Élève Test',
        classId: 3,
        className: 'Classe Test',
        schoolYearId: 4,
        schoolYearName: '2026-2027',
        termId: 5,
        termName: 'Trimestre 1',
        average: 14,
        rank: 1,
        mention: null,
        appreciation: null,
        generatedAt: null,
        createdAt: null,
        updatedAt: null,
        totalPoints: 14,
        totalCoefficients: 1,
        absences: 0,
        retards: 0,
        calculationSnapshot,
        lines: [],
      }}
      monthlyDetail={null}
      loading={false}
      monthlyLoading={false}
      error={null}
      monthlyError={null}
      selectedId={1}
      selectedMonthlyId={null}
      liveNotes={[]}
      pdfLoading={false}
      onDownloadPdf={() => undefined}
      onDownloadMonthlyPdf={() => undefined}
    />,
  );

  it('distinguishes retained, non-retained, absent, and invalid interrogations from the classic snapshot', () => {
    renderDetail({
      candidateEvaluationIdsBySubject: { 'subject:12': [11, 12, 13, 14] },
      retainedEvaluationIdsBySubject: { 'subject:12': [11] },
      evaluations: [
        { evaluationId: 11, type: 'interrogation', title: 'Retenue', subject: 'Maths', subjectId: 12, rawScore: 15, originalScore: '15', maxScore: 20, coefficient: 2, countedInAverage: true },
        { evaluationId: 12, type: 'interrogation', title: 'Non retenue', subject: 'Maths', subjectId: 12, rawScore: 12, originalScore: '12', maxScore: 20, coefficient: 1, countedInAverage: false, excludedReason: 'not-selected-best-n' },
        { evaluationId: 13, type: 'interrogation', title: 'Absente', subject: 'Maths', subjectId: 12, rawScore: null, originalScore: null, maxScore: 20, coefficient: 1, countedInAverage: false, excludedReason: 'missing-grade' },
        { evaluationId: 14, type: 'interrogation', title: 'Invalide', subject: 'Maths', subjectId: 12, rawScore: 25, originalScore: '25', maxScore: 20, coefficient: 1, countedInAverage: false, excludedReason: 'score-out-of-range' },
      ],
    });

    expect(screen.getByText('Retenue · Maths')).toBeInTheDocument();
    expect(screen.getByText('Candidate · Retenue')).toBeInTheDocument();
    expect(screen.getByText('Candidate · Non retenue')).toBeInTheDocument();
    expect(screen.getByText('Candidate · Absente')).toBeInTheDocument();
    expect(screen.getByText('Candidate · Invalide')).toBeInTheDocument();
    expect(screen.getByText('Note originale : 25')).toBeInTheDocument();
    expect(screen.getAllByText('Barème : 20')).toHaveLength(4);
    expect(screen.getByText('Coefficient : 2')).toBeInTheDocument();
  });

  it('does not reconstruct a trace for a historical classic bulletin without a snapshot', () => {
    renderDetail(null);

    expect(screen.getByText('La traçabilité du calcul n’est pas disponible pour ce bulletin historique.')).toBeInTheDocument();
    expect(screen.queryByText('Traçabilité des interrogations')).not.toBeInTheDocument();
  });

  it('reads monthly interrogation trace data from the saved subject-result snapshot', () => {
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
          evaluationSelectionSnapshot: [
            { evaluationId: 21, subjectId: 12, subject: 'Maths', title: 'Interrogation 1', type: 'interrogation', coefficient: 2, maxScore: 20 },
            { evaluationId: 22, subjectId: 12, subject: 'Maths', title: 'Interrogation 2', type: 'interrogation', coefficient: 1, maxScore: 20 },
          ],
          subjectResultsSnapshot: [{
            subject: 'Maths',
            interrogationCandidateEvaluationIds: [21, 22],
            retainedInterrogationEvaluationIds: [21],
            evaluationResults: [
              { evaluationId: 21, subjectId: 12, subject: 'Maths', title: 'Interrogation 1', type: 'interrogation', coefficient: 2, maxScore: 20, originalScore: '16', rawScore: 16, countedInAverage: true },
              { evaluationId: 22, subjectId: 12, subject: 'Maths', title: 'Interrogation 2', type: 'interrogation', coefficient: 1, maxScore: 20, originalScore: '12', rawScore: 12, countedInAverage: false, excludedReason: 'not-selected-best-n' },
            ],
          }],
          calculationParametersSnapshot: { calculationVersion: 2, interrogationBySubject: { 'subject:12': { mode: 'best_n', count: 1 } } },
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
        onDownloadPdf={() => undefined}
        onDownloadMonthlyPdf={() => undefined}
      />,
    );

    expect(screen.getByText('Candidate · Retenue')).toBeInTheDocument();
    expect(screen.getByText('Candidate · Non retenue')).toBeInTheDocument();
    expect(screen.getByText('Note originale : 16')).toBeInTheDocument();
  });

  it('keeps older monthly selection snapshots visible without inventing score traces', () => {
    render(
      <BulletinDetail
        detail={null}
        monthlyDetail={{
          id: 'monthly-historical-id',
          schoolId: 1,
          studentId: 1,
          studentName: 'Élève Test',
          classId: 1,
          className: 'Classe Test',
          schoolYearId: 1,
          schoolYearName: '2025-2026',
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
          evaluationSelectionSnapshot: [
            { evaluationId: 21, subject: 'Maths', title: 'Interrogation historique', type: 'interrogation' },
          ],
          subjectResultsSnapshot: [{ subject: 'Maths', interrogation: 14, evaluationResults: [] }],
          calculationParametersSnapshot: { calculationVersion: 1 },
          generationId: 12,
        }}
        loading={false}
        monthlyLoading={false}
        error={null}
        monthlyError={null}
        selectedId={null}
        selectedMonthlyId="monthly-historical-id"
        liveNotes={[]}
        pdfLoading={false}
        onDownloadPdf={() => undefined}
        onDownloadMonthlyPdf={() => undefined}
      />,
    );

    expect(screen.getByText('Interrogation historique')).toBeInTheDocument();
    expect(screen.getByText('Le snapshot ne contient pas de trace détaillée des notes d’interrogation.')).toBeInTheDocument();
    expect(screen.queryByText('Note originale :')).not.toBeInTheDocument();
  });
});
