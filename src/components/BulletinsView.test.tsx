import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BulletinsView from './BulletinsView';
import ParentNotesView from './ParentNotesView';
import {
  apiFetch,
  fetchBulletinDetail,
} from '../lib/api.ts';
import type { BulletinDetail, BulletinListItem, Evaluation } from '../types.ts';

const mockRole = vi.hoisted(() => ({ value: 'super_admin' }));
const mockResetBulletinDetail = vi.hoisted(() => vi.fn());
const mockBulletinItems = vi.hoisted(() => ({ value: [] as BulletinListItem[] }));
const mockBulletinDetail = vi.hoisted(() => ({ value: null as BulletinDetail | null }));
const mockResetIndividualGenerationKeys = vi.hoisted(() => vi.fn());
const mockRunOfficialMany = vi.hoisted(() => vi.fn());
const mockRunMonthly = vi.hoisted(() => vi.fn());
const mockRunClassic = vi.hoisted(() => vi.fn());
const mockRunClass = vi.hoisted(() => vi.fn());
const mockRunMonthlyPdf = vi.hoisted(() => vi.fn());
const mockRunMonthlyPdfBatch = vi.hoisted(() => vi.fn());
const mockHasPendingMonthlyGeneration = vi.hoisted(() => vi.fn(() => false));

vi.mock('../contexts/AuthContext.tsx', () => ({
  useAuth: () => ({
    role: mockRole.value,
    activeSchoolId: mockRole.value === 'school_admin' ? 1 : null,
    user: {
      uid: 'sim-super-admin',
      email: 'superadmin@example.com',
      name: 'Super Admin',
      schoolId: null,
      role: 'super_admin',
      id: 1,
    },
  }),
}));

vi.mock('../hooks/useBulletinsList.ts', () => ({
  useBulletinsList: () => ({
    items: mockBulletinItems.value,
    total: 0,
    loading: false,
    error: null,
    setError: vi.fn(),
    setSuccess: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock('../hooks/useBulletinDetail.ts', () => ({
  useBulletinDetail: () => ({
    detail: mockBulletinDetail.value,
    loading: false,
    error: null,
    setError: vi.fn(),
    loadDetail: vi.fn(),
    reset: mockResetBulletinDetail,
  }),
}));

vi.mock('../hooks/useGenerateBulletin.ts', () => ({
  useGenerateBulletin: () => ({
    loading: false,
    error: null,
    success: null,
    setError: vi.fn(),
    setSuccess: vi.fn(),
    run: mockRunClassic,
    runMany: vi.fn(),
    runClass: mockRunClass,
    resetIndividualGenerationKeys: mockResetIndividualGenerationKeys,
    runMonthly: mockRunMonthly,
    hasPendingMonthlyGeneration: mockHasPendingMonthlyGeneration,
  }),
}));

vi.mock('../hooks/useDownloadBulletinPDF.ts', () => ({
  useDownloadBulletinPDF: () => ({
    batchLoading: false,
    monthlyLoading: false,
    monthlyError: null,
    setMonthlyError: vi.fn(),
    error: null,
    isDownloading: () => false,
    setError: vi.fn(),
    setSuccess: vi.fn(),
    run: vi.fn(),
    runMany: vi.fn(),
    runOfficialMany: mockRunOfficialMany,
    runMonthly: mockRunMonthlyPdf,
    runMonthlyMany: mockRunMonthlyPdfBatch,
  }),
}));

vi.mock('../lib/api.ts', () => ({
  apiFetch: vi.fn(() => Promise.resolve([])),
  fetchBulletinDetail: vi.fn(),
}));

vi.mock('../lib/downloadBlob.ts', () => ({
  assertOfficialPdfBlob: vi.fn(),
  assertPdfBlob: vi.fn(),
  downloadBlob: vi.fn(),
}));

describe('BulletinsView', () => {
  afterEach(() => cleanup());

  beforeEach(() => {
    vi.clearAllMocks();
    mockRunMonthly.mockReset();
    mockRunClassic.mockReset();
    mockRunClass.mockReset();
    mockRunMonthlyPdf.mockReset();
    mockRunMonthlyPdfBatch.mockReset();
    mockHasPendingMonthlyGeneration.mockReset().mockReturnValue(false);
    mockRole.value = 'super_admin';
    mockBulletinItems.value = [];
    mockBulletinDetail.value = null;
    mockResetIndividualGenerationKeys.mockReset();
    vi.mocked(fetchBulletinDetail).mockReset();
    vi.mocked(apiFetch).mockReset().mockImplementation(async (endpoint: string) => {
      if (endpoint === '/api/bulletins/generation-mode') {
        return { automaticIssuanceEnabled: false } as any;
      }
      if (endpoint === '/api/school-terms') {
        return [{ id: 7, name: 'Trimestre 1', startDate: '2026-01-01', endDate: '2026-12-31' }] as any;
      }
      if (endpoint.startsWith('/api/school-terms?')) return [{ id: 7 }] as any;
      if (endpoint === '/api/classes?schoolId=1') {
        return [{ id: 10, schoolId: 1, academicYearId: 1, name: '2nde CD' }] as any;
      }
      if (endpoint.startsWith('/api/monthly-bulletins?')) {
        return { page: 1, pageSize: 20, total: 0, items: [] } as any;
      }
      return [] as any;
    });
  });

  const monthlyTestEvaluations = [
    {
      id: 501,
      classId: 10,
      schoolId: 1,
      teacherId: 2,
      termId: 7,
      subject: 'Mathématiques',
      title: 'Évaluation mensuelle',
      type: 'evaluation_mensuelle',
      subjectId: 12,
      coefficient: 2,
      maxScore: 20,
      countInBulletin: false,
      date: '2026-06-10',
    },
    {
      id: 502,
      classId: 10,
      schoolId: 1,
      teacherId: 2,
      termId: 7,
      subject: 'Mathématiques',
      title: 'Devoir de juin',
      type: 'devoir',
      subjectId: 12,
      coefficient: 1,
      maxScore: 20,
      countInBulletin: true,
      date: '2026-06-12',
    },
    {
      id: 503,
      classId: 10,
      schoolId: 1,
      teacherId: 2,
      termId: 7,
      subjectId: 12,
      subject: 'Mathématiques',
      title: 'Interrogation 1',
      type: 'interrogation',
      coefficient: 1,
      maxScore: 20,
      countInBulletin: true,
      date: '2026-06-15',
    },
    {
      id: 504,
      classId: 10,
      schoolId: 1,
      teacherId: 2,
      termId: 7,
      subjectId: 12,
      subject: 'Mathématiques',
      title: 'Interrogation 2',
      type: 'interrogation',
      coefficient: 1,
      maxScore: 20,
      countInBulletin: true,
      date: '2026-06-20',
    },
  ];

  const renderMonthlyGeneration = (generationStudents = [{
    id: 30,
    schoolId: 1,
    classId: 10,
    className: '2nde CD',
    firstName: 'Alice',
    lastName: 'Dupont',
  }]) => render(
    <BulletinsView
      schoolsList={[{ id: 1, name: 'École A' }]}
      classesList={[{ id: 10, schoolId: 1, academicYearId: 1, yearName: '2026', name: '2nde CD' }]}
      studentsList={generationStudents}
      evaluationsList={monthlyTestEvaluations}
      gradesList={[]}
    />,
  );

  const selectMonthlyGenerationContext = async () => {
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '1' } });
    await waitFor(() => expect(screen.getAllByRole('combobox')[1]).toHaveTextContent('2nde CD'));
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '10' } });
    await waitFor(() => expect(screen.getAllByRole('combobox')[3]).toHaveValue('7'));
    fireEvent.change(screen.getAllByRole('combobox')[2], { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Mois'), { target: { value: '2026-06-01' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sélection mensuelle : Évaluation mensuelle' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sélection mensuelle : Devoir de juin' }));
  };

  const classicInterrogationEvaluations: Evaluation[] = [
    ...[1, 2, 3, 4].map((id) => ({
      id,
      classId: 10,
      schoolId: 1,
      teacherId: 2,
      termId: 7,
      subjectId: 12,
      subject: 'Mathématiques',
      title: `Interrogation ${id}`,
      type: 'interrogation',
      coefficient: 1,
      maxScore: 20,
      countInBulletin: true,
      date: `2026-02-${String(id).padStart(2, '0')}`,
    })),
    ...[1, 2].map((id) => ({
      id: id + 20,
      classId: 10,
      schoolId: 1,
      teacherId: 2,
      termId: 7,
      subjectId: 22,
      subject: 'Biologie',
      title: `Interrogation Biologie ${id}`,
      type: 'interrogation',
      coefficient: 1,
      maxScore: 20,
      countInBulletin: true,
      date: `2026-03-0${id}`,
    })),
    {
      id: 5,
      classId: 10,
      schoolId: 1,
      teacherId: 2,
      termId: 7,
      subjectId: 18,
      subject: 'Physique',
      title: 'Interrogation unique',
      type: 'interrogation',
      coefficient: 1,
      maxScore: 20,
      countInBulletin: true,
      date: '2026-02-05',
    },
    {
      id: 6,
      classId: 10,
      schoolId: 1,
      teacherId: 2,
      termId: 7,
      subject: 'Histoire',
      title: 'Interrogation sans identifiant de matière',
      type: 'interrogation',
      coefficient: 1,
      maxScore: 20,
      countInBulletin: true,
      date: '2026-02-06',
    },
    ...[
      { id: 7, subjectId: 12, subject: 'Mathématiques' },
      { id: 8, subjectId: 18, subject: 'Physique' },
      { id: 9, subjectId: undefined, subject: 'Histoire' },
      { id: 10, subjectId: 22, subject: 'Biologie' },
      { id: 11, subjectId: 31, subject: 'Chimie' },
    ].map(({ id, subjectId, subject }) => ({
      id,
      classId: 10,
      schoolId: 1,
      teacherId: 2,
      termId: 7,
      subjectId,
      subject,
      title: `Composition ${subject}`,
      type: 'composition',
      coefficient: 2,
      maxScore: 20,
      countInBulletin: true,
      date: '2026-06-30',
    })),
  ];

  const renderClassicRuleConfiguration = (classIds = [10], automaticIssuance = false) => {
    vi.mocked(apiFetch).mockImplementation(async (endpoint: string) => {
      if (endpoint === '/api/bulletins/generation-mode') return { automaticIssuanceEnabled: automaticIssuance } as any;
      if (endpoint === '/api/official-bulletins/issuances/availability') {
        return { canReadHistory: true, canIssue: true, issueCode: null } as any;
      }
      if (endpoint === '/api/school-terms') return [{ id: 7, name: 'Trimestre 1', startDate: '2026-01-01', endDate: '2026-12-31' }] as any;
      if (endpoint.startsWith('/api/school-terms?')) return [{ id: 7 }] as any;
      if (endpoint === '/api/classes?schoolId=1') {
        return classIds.map((id) => ({ id, schoolId: 1, academicYearId: 1, name: `Classe ${id}` })) as any;
      }
      if (endpoint.startsWith('/api/monthly-bulletins?')) return { page: 1, pageSize: 20, total: 0, items: [] } as any;
      return [] as any;
    });
    return render(
      <BulletinsView
        schoolsList={[{ id: 1, name: 'École A' }]}
        classesList={classIds.map((id) => ({
          id,
          schoolId: 1,
          academicYearId: 1,
          yearName: '2026',
          name: `Classe ${id}`,
        }))}
        studentsList={[{ id: 30, schoolId: 1, classId: classIds[0], className: `Classe ${classIds[0]}`, firstName: 'Alice', lastName: 'Dupont' }]}
        evaluationsList={[
          ...classicInterrogationEvaluations,
          ...classIds.filter((id) => id !== 10).flatMap((classId) => (
            classicInterrogationEvaluations
              .filter((evaluation) => evaluation.subjectId === 12)
              .map((evaluation) => ({ ...evaluation, id: evaluation.id + classId * 100, classId }))
          )),
        ]}
        gradesList={[]}
      />,
    );
  };

  const selectClassicContext = async (classId = 10) => {
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '1' } });
    await waitFor(() => expect(screen.getAllByRole('combobox')[1]).toHaveTextContent(`Classe ${classId}`));
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: String(classId) } });
    await waitFor(() => expect(screen.getAllByRole('combobox')[3]).toHaveValue('7'));
  };

  it('keeps monthly evaluation selection independent of countInBulletin and visible across month/type filters', async () => {
    renderMonthlyGeneration();
    await selectMonthlyGenerationContext();

    expect(apiFetch).not.toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/evaluations\/\d+\/bulletin-status/),
      expect.anything(),
    );
    expect(screen.getByLabelText('Évaluations sélectionnées pour le bulletin mensuel')).toHaveTextContent('Évaluation mensuelle');
    expect(screen.getByLabelText('Évaluations sélectionnées pour le bulletin mensuel')).toHaveTextContent('Devoir de juin');
    expect(screen.getByRole('button', { name: 'Générer le bulletin mensuel' })).toBeEnabled();

    fireEvent.change(screen.getByLabelText('Mois'), { target: { value: '2026-07-01' } });
    fireEvent.change(screen.getByLabelText('Filtrer les évaluations par type'), { target: { value: 'devoir' } });
    expect(screen.getByLabelText('Évaluations sélectionnées pour le bulletin mensuel')).toHaveTextContent('Évaluation mensuelle');
    expect(screen.getByLabelText('Évaluations sélectionnées pour le bulletin mensuel')).toHaveTextContent('Devoir de juin');
    expect(screen.getByRole('button', { name: 'Générer le bulletin mensuel' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Aucune évaluation n’a été retirée automatiquement');
  });

  it('clears incompatible class, student, period, and month selections when the school changes', async () => {
    vi.mocked(apiFetch).mockImplementation(async (endpoint: string) => {
      if (endpoint === '/api/bulletins/generation-mode') return { automaticIssuanceEnabled: false } as any;
      if (endpoint === '/api/school-terms') {
        return [
          { id: 7, name: 'Trimestre A', startDate: '2026-01-01', endDate: '2026-12-31' },
          { id: 8, name: 'Trimestre B', startDate: '2026-01-01', endDate: '2026-12-31' },
        ] as any;
      }
      if (endpoint.startsWith('/api/school-terms?')) {
        return endpoint.includes('schoolId=2') ? [{ id: 8 }] as any : [{ id: 7 }] as any;
      }
      if (endpoint === '/api/classes?schoolId=1') {
        return [{ id: 10, schoolId: 1, academicYearId: 1, name: 'Classe A' }] as any;
      }
      if (endpoint === '/api/classes?schoolId=2') {
        return [{ id: 20, schoolId: 2, academicYearId: 2, name: 'Classe B' }] as any;
      }
      if (endpoint.startsWith('/api/monthly-bulletins?')) {
        return { page: 1, pageSize: 20, total: 0, items: [] } as any;
      }
      return [] as any;
    });

    render(
      <BulletinsView
        schoolsList={[{ id: 1, name: 'École A' }, { id: 2, name: 'École B' }]}
        classesList={[
          { id: 10, schoolId: 1, academicYearId: 1, name: 'Classe A' },
          { id: 20, schoolId: 2, academicYearId: 2, name: 'Classe B' },
        ]}
        studentsList={[
          { id: 30, schoolId: 1, classId: 10, className: 'Classe A', firstName: 'Alice', lastName: 'A' },
          { id: 40, schoolId: 2, classId: 20, className: 'Classe B', firstName: 'Binta', lastName: 'B' },
        ]}
        evaluationsList={[
          ...monthlyTestEvaluations,
          ...monthlyTestEvaluations.map((evaluation) => ({
            ...evaluation,
            id: evaluation.id + 100,
            classId: 20,
            schoolId: 2,
            termId: 8,
          })),
        ]}
        gradesList={[]}
      />,
    );

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '1' } });
    await waitFor(() => expect(screen.getAllByRole('combobox')[1]).toHaveTextContent('Classe A'));
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '10' } });
    await waitFor(() => expect(screen.getAllByRole('combobox')[3]).toHaveValue('7'));
    fireEvent.change(screen.getAllByRole('combobox')[2], { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Mois'), { target: { value: '2026-06-01' } });

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '2' } });
    await waitFor(() => expect(screen.getAllByRole('combobox')[1]).toHaveTextContent('Classe B'));
    expect(screen.getAllByRole('combobox')[1]).toHaveValue('');
    expect(screen.getAllByRole('combobox')[2]).toHaveValue('');
    expect(screen.getAllByRole('combobox')[3]).toHaveValue('');
    expect(screen.getByLabelText('Mois')).toHaveValue('');

    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '20' } });
    await waitFor(() => expect(screen.getAllByRole('combobox')[3]).toHaveValue('8'));
  });

  it('defaults to all and offers only best-N choices below each subject candidate count', async () => {
    renderClassicRuleConfiguration();
    await selectClassicContext();

    const mathsRule = screen.getByLabelText('Interrogations à retenir — Mathématiques');
    expect(mathsRule).toHaveValue('all');
    expect(within(mathsRule).getAllByRole('option').map((option) => (option as HTMLOptionElement).value))
      .toEqual(['all', '1', '2', '3']);
    expect(screen.getByText('4 candidates')).toBeInTheDocument();
    expect(within(screen.getByLabelText('Interrogations à retenir — Biologie'))
      .getAllByRole('option').map((option) => (option as HTMLOptionElement).value))
      .toEqual(['all', '1']);
    expect(screen.getByText(/1 interrogation candidate/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Interrogations à retenir — Physique')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Interrogations à retenir — Histoire')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Interrogations à retenir — Chimie')).not.toBeInTheDocument();
  });

  it('keeps per-subject rules when display filters change and resets them when class context changes', async () => {
    renderClassicRuleConfiguration([10, 11]);
    await selectClassicContext();

    const mathsRule = screen.getByLabelText('Interrogations à retenir — Mathématiques');
    fireEvent.change(mathsRule, { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Filtrer les évaluations par type'), {
      target: { value: 'evaluation_mensuelle' },
    });
    expect(screen.getByLabelText('Interrogations à retenir — Mathématiques')).toHaveValue('2');

    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '11' } });
    await waitFor(() => expect(screen.getByLabelText('Interrogations à retenir — Mathématiques')).toHaveValue('all'));
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '10' } });
    await waitFor(() => expect(screen.getByLabelText('Interrogations à retenir — Mathématiques')).toHaveValue('all'));
  });

  it('resets and explains a best-N rule when the candidate count decreases', async () => {
    renderClassicRuleConfiguration();
    await selectClassicContext();
    fireEvent.change(screen.getByLabelText('Interrogations à retenir — Mathématiques'), {
      target: { value: '3' },
    });

    fireEvent.click(screen.getByRole('checkbox', { name: 'Validation classique : Interrogation 1' }));

    await waitFor(() => {
      expect(screen.getByLabelText('Interrogations à retenir — Mathématiques')).toHaveValue('all');
      expect(screen.getByText(/règles devenues incompatibles/)).toBeInTheDocument();
    });
  });

  it('sends independent classical rules to individual and official collective generation', async () => {
    mockRunClassic.mockResolvedValue(null);
    mockRunClass.mockResolvedValue({
      generationId: 9,
      status: 'completed',
      expectedCount: 1,
      completedCount: 1,
      bulletinIds: [701],
      bulletins: [{ id: 701, studentId: 30 }],
    });
    renderClassicRuleConfiguration([10], true);
    await selectClassicContext();
    fireEvent.change(screen.getByLabelText('Interrogations à retenir — Mathématiques'), {
      target: { value: '1' },
    });
    expect(screen.getByLabelText('Interrogations à retenir — Biologie')).toHaveValue('all');
    fireEvent.change(screen.getAllByRole('combobox')[2], { target: { value: '30' } });

    fireEvent.click(screen.getByRole('button', { name: 'Générer le bulletin' }));
    await waitFor(() => expect(mockRunClassic).toHaveBeenCalledWith(
      30,
      7,
      expect.objectContaining({
        'subject:12': { mode: 'best_n', count: 1 },
        'subject:22': { mode: 'all' },
      }),
    ));

    fireEvent.click(screen.getByRole('button', { name: 'Générer la classe (1)' }));
    await waitFor(() => expect(mockRunClass).toHaveBeenCalledWith(
      10,
      7,
      1,
      expect.objectContaining({
        'subject:12': { mode: 'best_n', count: 1 },
        'subject:22': { mode: 'all' },
      }),
      expect.any(Function),
    ));
    fireEvent.click(screen.getByRole('button', { name: 'Réinitialiser toutes les matières' }));
    expect(screen.getByLabelText('Interrogations à retenir — Mathématiques')).toHaveValue('all');
  });

  it('keeps resume state for uncertain requests and clears it only on an explicit preflight rejection', async () => {
    mockRunClass
      .mockImplementationOnce(async (...args: any[]) => {
        args[4]?.();
        return null;
      })
      .mockResolvedValueOnce({
        generationId: 9,
        status: 'completed',
        expectedCount: 1,
        completedCount: 1,
        bulletinIds: [701],
        bulletins: [{ id: 701, studentId: 30 }],
      })
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(async (...args: any[]) => {
        args[4]?.();
        return null;
      })
      .mockResolvedValueOnce({
        generationId: 9,
        status: 'completed',
        expectedCount: 1,
        completedCount: 1,
        bulletinIds: [701],
        bulletins: [{ id: 701, studentId: 30 }],
      });
    renderClassicRuleConfiguration([10], true);
    await selectClassicContext();

    fireEvent.click(screen.getByRole('button', { name: 'Générer la classe (1)' }));
    await waitFor(() => expect(screen.getByRole('button', {
      name: 'Générer la classe (1)',
    })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Générer la classe (1)' }));
    await waitFor(() => expect(screen.getByRole('button', {
      name: 'Générer la classe (1)',
    })).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Générer la classe (1)' }));
    const resumeButton = await screen.findByRole('button', {
      name: 'Reprendre la génération incomplète',
    });
    fireEvent.click(resumeButton);
    await waitFor(() => expect(screen.getByRole('button', {
      name: 'Reprendre la génération incomplète',
    })).toBeInTheDocument());
    expect(mockRunClass.mock.calls[0]?.[4]).toEqual(expect.any(Function));
    expect(mockRunClass.mock.calls[3]?.[4]).toEqual(expect.any(Function));

    fireEvent.click(screen.getByRole('button', { name: 'Reprendre la génération incomplète' }));
    await waitFor(() => expect(screen.getByRole('button', {
      name: 'Générer la classe (1)',
    })).toBeInTheDocument());
    expect(mockRunClass).toHaveBeenCalledTimes(5);
  });

  it('allows a legacy resume marker to retry and clears it after the server completes generation', async () => {
    mockRunClass
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        generationId: 9,
        status: 'completed',
        expectedCount: 1,
        completedCount: 1,
        bulletinIds: [701],
        bulletins: [{ id: 701, studentId: 30 }],
      });
    renderClassicRuleConfiguration([10], true);
    await selectClassicContext();

    fireEvent.click(screen.getByRole('button', { name: 'Générer la classe (1)' }));
    fireEvent.click(await screen.findByRole('button', {
      name: 'Reprendre la génération incomplète',
    }));

    await waitFor(() => expect(screen.getByRole('button', {
      name: 'Générer la classe (1)',
    })).toBeInTheDocument());
    expect(mockRunClass).toHaveBeenCalledTimes(2);
  });

  it('counts only explicitly selected monthly interrogations and passes their rules to both monthly modes', async () => {
    mockRunMonthly.mockResolvedValue(null);
    renderMonthlyGeneration();
    await selectMonthlyGenerationContext();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sélection mensuelle : Interrogation 1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sélection mensuelle : Interrogation 2' }));
    fireEvent.change(screen.getByLabelText('Règles d’interrogation pour'), { target: { value: 'monthly' } });

    const monthlyRule = await screen.findByLabelText('Interrogations à retenir — Mathématiques');
    expect(monthlyRule).toHaveValue('all');
    expect(within(monthlyRule).getAllByRole('option').map((option) => (option as HTMLOptionElement).value))
      .toEqual(['all', '1']);
    fireEvent.change(monthlyRule, { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Mois'), { target: { value: '2026-07-01' } });
    fireEvent.change(screen.getByLabelText('Mois'), { target: { value: '2026-06-01' } });
    await waitFor(() => expect(screen.getByLabelText('Interrogations à retenir — Mathématiques')).toHaveValue('all'));
    fireEvent.change(screen.getByLabelText('Interrogations à retenir — Mathématiques'), {
      target: { value: '1' },
    });
    fireEvent.change(screen.getByLabelText('Règles d’interrogation pour'), { target: { value: 'classic' } });
    expect(screen.getByLabelText('Interrogations à retenir — Mathématiques')).toHaveValue('all');
    fireEvent.change(screen.getByLabelText('Règles d’interrogation pour'), { target: { value: 'monthly' } });
    expect(screen.getByLabelText('Interrogations à retenir — Mathématiques')).toHaveValue('1');
    fireEvent.change(screen.getAllByRole('combobox')[2], { target: { value: '30' } });

    fireEvent.click(screen.getByRole('button', { name: 'Générer les bulletins mensuels' }));
    await waitFor(() => expect(mockRunMonthly).toHaveBeenCalledWith(
      'class',
      expect.any(String),
      expect.objectContaining({
        schoolId: 1,
        classId: 10,
        interrogationBySubject: { 'subject:12': { mode: 'best_n', count: 1 } },
      }),
    ));

    fireEvent.click(screen.getByRole('button', { name: 'Générer le bulletin mensuel' }));
    await waitFor(() => expect(mockRunMonthly).toHaveBeenCalledWith(
      'individual',
      expect.any(String),
      expect.objectContaining({ interrogationBySubject: { 'subject:12': { mode: 'best_n', count: 1 } } }),
    ));
  });

  it('generates individually, refreshes history, selects the returned bulletin, and downloads it', async () => {
    mockRole.value = 'school_admin';
    const monthlyId = 'c3d2c955-71e2-49a7-b011-30b2d8d406bb';
    const monthlyListItem = {
      id: monthlyId,
      schoolId: 1,
      studentId: 30,
      studentName: 'Dupont Alice',
      classId: 10,
      className: '2nde CD',
      schoolYearId: 1,
      schoolYearName: '2026',
      termId: 7,
      termName: 'Trimestre 1',
      periodMonth: '2026-06-01',
      average: 14.5,
      rank: 1,
      generatedAt: '2026-06-30T12:00:00.000Z',
      createdAt: '2026-06-30T12:00:00.000Z',
    };
    const monthlyDetail = {
      ...monthlyListItem,
      classHighestAverage: 14.5,
      classLowestAverage: 11,
      classAverage: 12.75,
      totalPoints: 29,
      totalCoefficients: 2,
      unjustifiedAbsencesCount: 0,
      unjustifiedLateArrivalMinutes: 0,
      appreciation: null,
      evaluationSelectionSnapshot: [],
      subjectResultsSnapshot: [],
      calculationParametersSnapshot: { generationMode: 'individual' },
      generationId: 41,
    };
    let historyIsRefreshed = false;
    const refreshedHistoryRequests: string[] = [];
    mockRunMonthly.mockImplementation(async () => {
      historyIsRefreshed = true;
      return {
        generationId: 41,
        generationType: 'monthly',
        status: 'completed',
        expectedCount: 1,
        completedCount: 1,
        bulletins: [{ id: monthlyId, studentId: 30 }],
        failedBulletins: [],
      };
    });
    vi.mocked(apiFetch).mockImplementation(async (endpoint: string) => {
      if (endpoint.startsWith('/api/monthly-bulletins?')) {
        if (historyIsRefreshed) refreshedHistoryRequests.push(endpoint);
        return {
          page: 1,
          pageSize: 20,
          total: historyIsRefreshed ? 1 : 0,
          items: historyIsRefreshed ? [monthlyListItem] : [],
        } as any;
      }
      if (endpoint === `/api/monthly-bulletins/${monthlyId}`) return monthlyDetail as any;
      if (endpoint === '/api/bulletins/generation-mode') {
        return { automaticIssuanceEnabled: false } as any;
      }
      if (endpoint === '/api/school-terms') {
        return [{ id: 7, name: 'Trimestre 1', startDate: '2026-01-01', endDate: '2026-12-31' }] as any;
      }
      if (endpoint.startsWith('/api/school-terms?')) return [{ id: 7 }] as any;
      if (endpoint === '/api/classes?schoolId=1') {
        return [{ id: 10, schoolId: 1, academicYearId: 1, name: '2nde CD' }] as any;
      }
      return [] as any;
    });
    renderMonthlyGeneration();
    await selectMonthlyGenerationContext();

    fireEvent.click(screen.getByRole('button', { name: 'Générer le bulletin mensuel' }));

    await waitFor(() => expect(mockRunMonthly).toHaveBeenCalledWith(
      'individual',
      expect.stringContaining('individual'),
      {
        studentId: 30,
        termId: 7,
        month: 6,
        year: 2026,
        selectedEvaluationIds: [501, 502],
        interrogationBySubject: {},
      },
    ));
    expect(await screen.findByText('Évaluations enregistrées')).toBeInTheDocument();
    expect(refreshedHistoryRequests.length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Télécharger le PDF' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Télécharger les bulletins de la classe' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Télécharger le PDF' }));
    await waitFor(() => expect(mockRunMonthlyPdf).toHaveBeenCalledWith(monthlyId));
  });

  it('generates a class, selects its first saved bulletin, exposes the batch action, and downloads each student', async () => {
    mockRole.value = 'school_admin';
    const firstMonthlyId = 'c3d2c955-71e2-49a7-b011-30b2d8d406bb';
    const secondMonthlyId = '2e3b2b00-3e42-4a46-955a-9551e32f9a42';
    const monthlyListItems = [
      {
        id: firstMonthlyId,
        schoolId: 1,
        studentId: 30,
        studentName: 'Dupont Alice',
        classId: 10,
        className: '2nde CD',
        schoolYearId: 1,
        schoolYearName: '2026',
        termId: 7,
        termName: 'Trimestre 1',
        periodMonth: '2026-06-01',
        average: 14.5,
        rank: 1,
        generatedAt: '2026-06-30T12:00:00.000Z',
        createdAt: '2026-06-30T12:00:00.000Z',
      },
      {
        id: secondMonthlyId,
        schoolId: 1,
        studentId: 31,
        studentName: 'Binta B',
        classId: 10,
        className: '2nde CD',
        schoolYearId: 1,
        schoolYearName: '2026',
        termId: 7,
        termName: 'Trimestre 1',
        periodMonth: '2026-06-01',
        average: 13,
        rank: 2,
        generatedAt: '2026-06-30T12:00:00.000Z',
        createdAt: '2026-06-30T12:00:00.000Z',
      },
    ];
    const makeMonthlyDetail = (item: typeof monthlyListItems[number]) => ({
      ...item,
      classHighestAverage: 14.5,
      classLowestAverage: 11,
      classAverage: 12.75,
      totalPoints: 29,
      totalCoefficients: 2,
      unjustifiedAbsencesCount: 0,
      unjustifiedLateArrivalMinutes: 0,
      appreciation: null,
      evaluationSelectionSnapshot: [],
      subjectResultsSnapshot: [],
      calculationParametersSnapshot: { generationMode: 'class' },
      generationId: 42,
    });
    let historyIsRefreshed = false;
    const refreshedHistoryRequests: string[] = [];
    mockRunMonthlyPdf.mockResolvedValue(undefined);
    mockRunMonthlyPdfBatch.mockResolvedValue(undefined);
    mockRunMonthly.mockImplementation(async () => {
      historyIsRefreshed = true;
      return {
        generationId: 42,
        generationType: 'monthly',
        status: 'completed',
        expectedCount: 2,
        completedCount: 2,
        bulletins: [
          { id: firstMonthlyId, studentId: 30 },
          { id: secondMonthlyId, studentId: 31 },
        ],
        failedBulletins: [],
      };
    });
    vi.mocked(apiFetch).mockImplementation(async (endpoint: string) => {
      if (endpoint.startsWith('/api/monthly-bulletins?')) {
        if (historyIsRefreshed) refreshedHistoryRequests.push(endpoint);
        return {
          page: 1,
          pageSize: 20,
          total: historyIsRefreshed ? 2 : 0,
          items: historyIsRefreshed ? monthlyListItems : [],
        } as any;
      }
      if (endpoint === `/api/monthly-bulletins/${firstMonthlyId}`) {
        return makeMonthlyDetail(monthlyListItems[0]) as any;
      }
      if (endpoint === `/api/monthly-bulletins/${secondMonthlyId}`) {
        return makeMonthlyDetail(monthlyListItems[1]) as any;
      }
      if (endpoint === '/api/bulletins/generation-mode') {
        return { automaticIssuanceEnabled: false } as any;
      }
      if (endpoint === '/api/school-terms') {
        return [{ id: 7, name: 'Trimestre 1', startDate: '2026-01-01', endDate: '2026-12-31' }] as any;
      }
      if (endpoint.startsWith('/api/school-terms?')) return [{ id: 7 }] as any;
      if (endpoint === '/api/classes?schoolId=1') {
        return [{ id: 10, schoolId: 1, academicYearId: 1, name: '2nde CD' }] as any;
      }
      return [] as any;
    });
    renderMonthlyGeneration([
      { id: 30, schoolId: 1, classId: 10, className: '2nde CD', firstName: 'Alice', lastName: 'Dupont' },
      { id: 31, schoolId: 1, classId: 10, className: '2nde CD', firstName: 'Binta', lastName: 'B' },
    ]);
    await selectMonthlyGenerationContext();

    fireEvent.click(screen.getByRole('button', { name: 'Générer les bulletins mensuels' }));

    await waitFor(() => expect(mockRunMonthly).toHaveBeenCalledWith(
      'class',
      expect.stringContaining('class'),
      {
        schoolId: 1,
        classId: 10,
        termId: 7,
        month: 6,
        year: 2026,
        selectedEvaluationIds: [501, 502],
        interrogationBySubject: {},
      },
    ));
    expect(await screen.findByText('Évaluations enregistrées')).toBeInTheDocument();
    expect(refreshedHistoryRequests.length).toBeGreaterThan(0);
    const batchButton = screen.getByRole('button', { name: 'Télécharger les bulletins de la classe' });
    expect(batchButton.closest('section')).not.toBe(
      screen.getByText('Page detail bulletin').closest('section'),
    );
    fireEvent.click(batchButton);
    await waitFor(() => expect(mockRunMonthlyPdfBatch).toHaveBeenCalledWith(42));

    const monthlyItems = await screen.findAllByRole('button', { name: /Bulletin mensuel · juin 2026/ });
    fireEvent.click(monthlyItems[1]);
    expect(await screen.findByText('Binta B')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Télécharger le PDF' }));
    await waitFor(() => expect(mockRunMonthlyPdf).toHaveBeenCalledWith(secondMonthlyId));
  });

  it('loads stored monthly history without exposing a classic PDF action', async () => {
    mockRole.value = 'school_admin';
    const monthlyId = 'c3d2c955-71e2-49a7-b011-30b2d8d406bb';
    mockRunMonthlyPdf.mockResolvedValue(undefined);
    mockRunMonthlyPdfBatch.mockResolvedValue(undefined);
    const monthlyListItem = {
      id: monthlyId,
      schoolId: 1,
      studentId: 30,
      studentName: 'Dupont Alice',
      classId: 10,
      className: '2nde CD',
      schoolYearId: 1,
      schoolYearName: '2026',
      termId: 7,
      termName: 'Trimestre 1',
      periodMonth: '2026-06-01',
      average: 14.5,
      rank: 1,
      generatedAt: '2026-06-30T12:00:00.000Z',
      createdAt: '2026-06-30T12:00:00.000Z',
    };
    vi.mocked(apiFetch).mockImplementation(async (endpoint: string) => {
      if (endpoint.startsWith('/api/monthly-bulletins?')) {
        return { page: 1, pageSize: 20, total: 1, items: [monthlyListItem] } as any;
      }
      if (endpoint === `/api/monthly-bulletins/${monthlyId}`) {
        return {
          ...monthlyListItem,
          classHighestAverage: 14.5,
          classLowestAverage: 11,
          classAverage: 12.75,
          totalPoints: 29,
          totalCoefficients: 2,
          unjustifiedAbsencesCount: 0,
          unjustifiedLateArrivalMinutes: 0,
          appreciation: null,
          evaluationSelectionSnapshot: [{
            evaluationId: 501,
            title: 'Évaluation mensuelle',
            subject: 'Mathématiques',
            date: '2026-06-10',
          }],
          subjectResultsSnapshot: [{
            subject: 'Mathématiques',
            interrogation: null,
            devoir: null,
            evaluationMensuelle: 14.5,
            average: 14.5,
            coefficient: 2,
          }],
          calculationParametersSnapshot: { generationMode: 'class' },
          generationId: 41,
        } as any;
      }
      if (endpoint === '/api/bulletins/generation-mode') {
        return { automaticIssuanceEnabled: false } as any;
      }
      if (endpoint === '/api/school-terms') {
        return [{ id: 7, name: 'Trimestre 1', startDate: '2026-01-01', endDate: '2026-12-31' }] as any;
      }
      if (endpoint.startsWith('/api/school-terms?')) return [{ id: 7 }] as any;
      if (endpoint === '/api/classes?schoolId=1') {
        return [{ id: 10, schoolId: 1, academicYearId: 1, name: '2nde CD' }] as any;
      }
      return [] as any;
    });
    renderMonthlyGeneration();

    const monthlyItem = await screen.findByRole('button', { name: /Bulletin mensuel · juin 2026/ });
    fireEvent.click(monthlyItem);

    expect(await screen.findByText('Moyenne générale')).toBeInTheDocument();
    expect(screen.getByText('Évaluations enregistrées')).toBeInTheDocument();
    const pdfButton = screen.getByRole('button', { name: 'Télécharger le PDF' });
    expect(pdfButton).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /DUPLICATA|rectification/i })).not.toBeInTheDocument();
    fireEvent.click(pdfButton);
    await waitFor(() => expect(mockRunMonthlyPdf).toHaveBeenCalledWith(monthlyId));

    const batchButton = screen.getByRole('button', { name: 'Télécharger les bulletins de la classe' });
    fireEvent.click(batchButton);
    await waitFor(() => expect(mockRunMonthlyPdfBatch).toHaveBeenCalledWith(41));
  });

  it('keeps individual PDF downloads available for older monthly bulletins without a generation ID', async () => {
    mockRole.value = 'school_admin';
    const monthlyId = '2e3b2b00-3e42-4a46-955a-9551e32f9a42';
    mockRunMonthlyPdf.mockResolvedValue(undefined);
    const monthlyListItem = {
      id: monthlyId,
      schoolId: 1,
      studentId: 30,
      studentName: 'Dupont Alice',
      classId: 10,
      className: '2nde CD',
      schoolYearId: 1,
      schoolYearName: '2026',
      termId: 7,
      termName: 'Trimestre 1',
      periodMonth: '2026-06-01',
      average: 14.5,
      rank: 1,
      generatedAt: '2026-06-30T12:00:00.000Z',
      createdAt: '2026-06-30T12:00:00.000Z',
    };
    vi.mocked(apiFetch).mockImplementation(async (endpoint: string) => {
      if (endpoint.startsWith('/api/monthly-bulletins?')) {
        return { page: 1, pageSize: 20, total: 1, items: [monthlyListItem] } as any;
      }
      if (endpoint === `/api/monthly-bulletins/${monthlyId}`) {
        return {
          ...monthlyListItem,
          classHighestAverage: 14.5,
          classLowestAverage: 11,
          classAverage: 12.75,
          totalPoints: 29,
          totalCoefficients: 2,
          unjustifiedAbsencesCount: 0,
          unjustifiedLateArrivalMinutes: 0,
          appreciation: null,
          evaluationSelectionSnapshot: [],
          subjectResultsSnapshot: [],
          calculationParametersSnapshot: { generationMode: 'individual' },
          generationId: null,
        } as any;
      }
      if (endpoint === '/api/bulletins/generation-mode') {
        return { automaticIssuanceEnabled: false } as any;
      }
      if (endpoint === '/api/school-terms') {
        return [{ id: 7, name: 'Trimestre 1', startDate: '2026-01-01', endDate: '2026-12-31' }] as any;
      }
      if (endpoint.startsWith('/api/school-terms?')) return [{ id: 7 }] as any;
      if (endpoint === '/api/classes?schoolId=1') {
        return [{ id: 10, schoolId: 1, academicYearId: 1, name: '2nde CD' }] as any;
      }
      return [] as any;
    });
    renderMonthlyGeneration();

    fireEvent.click(await screen.findByRole('button', { name: /Bulletin mensuel · juin 2026/ }));
    await screen.findByText('Évaluations enregistrées');

    expect(screen.getByRole('button', { name: 'Télécharger le PDF' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Télécharger les bulletins de la classe' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Télécharger le PDF' }));
    await waitFor(() => expect(mockRunMonthlyPdf).toHaveBeenCalledWith(monthlyId));
  });

  it('keeps all schools visible to super_admin even when a school has no class yet', () => {
    render(
      <BulletinsView
        schoolsList={[
          { id: 1, name: 'École A' },
          { id: 2, name: 'École sans classe' },
        ]}
        classesList={[
          { id: 10, schoolId: 1, academicYearId: 1, name: '6A' },
        ]}
        studentsList={[]}
        evaluationsList={[]}
        gradesList={[]}
      />,
    );

    const schoolSelect = screen.getAllByRole('combobox')[0];
    expect(schoolSelect).toHaveTextContent('École A');
    expect(schoolSelect).toHaveTextContent('École sans classe');
  });

  it('uses the selected school scope for official batch downloads of shared classes', async () => {
    const bulletins: BulletinListItem[] = Array.from({ length: 13 }, (_, index) => ({
      id: 570 + index,
      studentId: 10 + index,
      studentName: `Élève ${index + 1}`,
      classId: 53,
      className: '5ème',
      schoolYearId: 2,
      schoolYearName: '2026',
      termId: 8,
      termName: '1er Trimestre',
      average: 11.92,
      rank: null,
      mention: 'Passable',
      appreciation: null,
      generatedAt: null,
      createdAt: null,
      updatedAt: null,
    }));
    mockBulletinItems.value = bulletins;
    const bulletinsById = new Map(bulletins.map((bulletin) => [bulletin.id, bulletin]));
    vi.mocked(fetchBulletinDetail).mockImplementation(async (id) => {
      const selectedBulletin = bulletinsById.get(id);
      if (!selectedBulletin) throw new Error(`Unexpected bulletin ${id}.`);
      return {
        ...selectedBulletin,
        totalPoints: 0,
        totalCoefficients: 0,
        absences: 0,
        retards: 0,
        lines: [],
      } satisfies BulletinDetail;
    });
    vi.mocked(apiFetch).mockImplementation(async (endpoint: string) => {
      if (endpoint === '/api/bulletins/generation-mode') {
        return { automaticIssuanceEnabled: true } as any;
      }
      if (endpoint === '/api/official-bulletins/issuances/availability') {
        return {
          canReadHistory: true,
          canIssue: true,
          issueCode: null,
        } as any;
      }
      if (endpoint.startsWith('/api/official-bulletins/history?')) {
        const studentId = Number(new URLSearchParams(endpoint.split('?')[1]).get('studentId'));
        const index = studentId - 10;
        const officialBulletinId = 17 + index;
        const issuanceId = 23 + index;
        return {
          state: 'issued',
          officialBulletinId,
          officialNumber: `ETB-${String(officialBulletinId).padStart(9, '0')}`,
          versions: [{
            id: issuanceId,
            versionNumber: 1,
            sourceBulletinId: index % 2 === 0 ? 546 + index : null,
            status: 'issued',
          }],
          events: [],
          preparations: [],
          issuances: [{
            id: issuanceId,
            versionId: issuanceId,
            versionNumber: 1,
            attemptNumber: 1,
            copyKind: 'first',
            copyNumber: 1,
            issuanceId,
            status: 'completed',
            idempotencyKey: `issuance-key-${issuanceId}`,
            createdAt: null,
            completedAt: null,
            downloadStatus: 'available',
            blockedReasonCode: null,
          }],
        };
      }
      return [] as any;
    });

    render(
      <BulletinsView
        schoolsList={[{ id: 2, name: 'École B' }]}
        schoolFilterId={2}
        classesList={[{ id: 53, schoolId: null, academicYearId: 2, name: '5ème' }]}
        studentsList={bulletins.map((bulletin) => ({
          id: bulletin.studentId,
          schoolId: 2,
          classId: 53,
          className: '5ème',
          firstName: 'Élève',
          lastName: String(bulletin.studentId),
        }))}
        evaluationsList={[]}
        gradesList={[]}
      />,
    );

    await waitFor(() => {
      expect(screen.queryByText('Bulletins officiels')).not.toBeInTheDocument();
      expect(screen.queryByText('Registre des bulletins officiels')).not.toBeInTheDocument();
      expect(screen.queryByText(/Historique officiel/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Télécharger le PDF officiel' })).not.toBeInTheDocument();
    });
    bulletins.forEach((bulletin) => {
      fireEvent.click(within(
        screen.getByRole('button', { name: new RegExp(`ID ${bulletin.id}`) }),
      ).getByRole('checkbox'));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Telecharger la selection (13)' }));

    await waitFor(() => {
      const [references] = mockRunOfficialMany.mock.calls[0];
      expect(references).toHaveLength(13);
      expect(new Set(references.map((reference) => reference.issuanceId)).size).toBe(13);
      expect(new Set(references.map((reference) => reference.officialBulletinId)).size).toBe(13);
      expect(references).toEqual(expect.arrayContaining(bulletins.map((bulletin, index) => (
        expect.objectContaining({
          schoolId: 2,
          officialBulletinId: 17 + index,
          issuanceId: 23 + index,
        })
      ))));
    });
    expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('schoolId=2'));
  });

  it('uses loaded School Admin classes and students without resetting the context while bulletin data loads', async () => {
    mockRole.value = 'school_admin';
    const onSchoolFilterChange = vi.fn();
    render(
      <BulletinsView
        schoolsList={[{ id: 1, name: 'École A' }]}
        classesList={[{ id: 10, schoolId: 1, academicYearId: 1, name: '6A' }]}
        studentsList={[{ id: 30, schoolId: 1, classId: 10, className: '6A', firstName: 'Alice', lastName: 'Dupont' }]}
        evaluationsList={[]}
        gradesList={[]}
        classesLoadState="ready"
        studentsLoadState="ready"
        evaluationsLoadState="loading"
        gradesLoadState="loading"
        onSchoolFilterChange={onSchoolFilterChange}
      />,
    );

    const [schoolSelect, classSelect, studentSelect] = screen.getAllByRole('combobox');
    fireEvent.change(schoolSelect, { target: { value: '1' } });

    expect(onSchoolFilterChange).not.toHaveBeenCalled();
    expect(classSelect).toBeEnabled();
    expect(classSelect).toHaveTextContent('6A');
    expect(apiFetch).not.toHaveBeenCalledWith('/api/classes?schoolId=1');

    fireEvent.change(classSelect, { target: { value: '10' } });
    expect(studentSelect).toBeEnabled();
    expect(studentSelect).toHaveTextContent('Dupont Alice - 6A');
    expect(screen.getByText('Chargement des évaluations et des notes…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Générer le bulletin' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Générer la classe (1)' })).toBeDisabled();
  });

  it('offers a server-confirmed retry for an interrupted official preparation after reload', async () => {
    mockBulletinDetail.value = {
      id: 900,
      studentId: 889,
      classId: 61,
      schoolYearId: 2,
      termId: 9,
      schoolId: 21,
      studentName: 'Eleve Test',
      className: '5eme',
      schoolYearName: '2026-2027',
      termName: 'Trimestre 3',
      average: null,
      rank: null,
      mention: null,
      appreciation: null,
      generatedAt: null,
      createdAt: null,
      updatedAt: null,
      totalPoints: 0,
      totalCoefficients: 0,
      absences: 0,
      retards: 0,
      lines: [],
    } as BulletinDetail;
    vi.mocked(apiFetch).mockImplementation(async (endpoint: string) => {
      if (endpoint === '/api/bulletins/generation-mode') return { automaticIssuanceEnabled: true } as any;
      if (endpoint === '/api/official-bulletins/issuances/availability') {
        return { canReadHistory: true, canIssue: true, issueCode: null } as any;
      }
      if (endpoint.startsWith('/api/official-bulletins/history?')) {
        return {
          state: 'not_finalized',
          officialBulletinId: null,
          versions: [],
          events: [],
          issuances: [],
          preparations: [{
            preparationId: '71a66e28-cc05-4b16-aa14-4f4eba7c7783',
            state: 'reserved',
            createdAt: '2026-12-31T13:37:44Z',
            closureReasonCode: null,
            canResumeByCurrentActor: true,
            canAbandonByCurrentActor: false,
          }],
        } as any;
      }
      if (endpoint === '/api/official-bulletins/issuances/first/recover') {
        return { status: 'completed', resumed: true } as any;
      }
      return [] as any;
    });

    render(
      <BulletinsView
        schoolsList={[{ id: 21, name: 'Ecole test' }]}
        schoolFilterId={21}
        classesList={[{ id: 61, schoolId: null, academicYearId: 2, name: '5eme' }]}
        studentsList={[{ id: 889, schoolId: 21, classId: 61, className: '5eme', firstName: 'Test', lastName: 'Eleve' }]}
        evaluationsList={[]}
        gradesList={[]}
      />,
    );

    const resumeButton = await screen.findByRole('button', { name: 'Reprendre cette préparation' });
    fireEvent.click(resumeButton);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(
      '/api/official-bulletins/issuances/first/recover',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ targetSchoolId: 21, sourceBulletinId: 900 }),
      }),
    ));
  });

  it('shows audited abandonment only to a Super Admin and resets that student retry key after server success', async () => {
    mockRole.value = 'school_admin';
    mockBulletinDetail.value = {
      id: 901,
      studentId: 889,
      classId: 61,
      schoolYearId: 2,
      termId: 9,
      schoolId: 21,
      studentName: 'Eleve Test',
      className: '5eme',
      schoolYearName: '2026-2027',
      termName: 'Trimestre 3',
      average: null,
      rank: null,
      mention: null,
      appreciation: null,
      generatedAt: null,
      createdAt: null,
      updatedAt: null,
      totalPoints: 0,
      totalCoefficients: 0,
      absences: 0,
      retards: 0,
      lines: [],
    } as BulletinDetail;
    vi.mocked(apiFetch).mockImplementation(async (endpoint: string) => {
      if (endpoint === '/api/bulletins/generation-mode') return { automaticIssuanceEnabled: true } as any;
      if (endpoint === '/api/official-bulletins/issuances/availability') {
        return { canReadHistory: true, canIssue: true, issueCode: null } as any;
      }
      if (endpoint.startsWith('/api/official-bulletins/history?')) {
        return {
          state: 'not_finalized',
          officialBulletinId: null,
          versions: [],
          events: [],
          issuances: [],
          preparations: [{
            preparationId: '71a66e28-cc05-4b16-aa14-4f4eba7c7783',
            state: 'reserved',
            createdAt: '2026-12-31T13:37:44Z',
            closureReasonCode: null,
            canResumeByCurrentActor: false,
            canAbandonByCurrentActor: true,
          }],
        } as any;
      }
      if (endpoint.includes('/recovery-status?')) {
        return {
          state: 'reserved',
          renderArchiveCommitted: true,
          renderArchiveProofRecorded: true,
          renderNonceReservationCount: 1,
        } as any;
      }
      return [] as any;
    });
    const props = {
      schoolsList: [{ id: 1, name: 'Ecole test' }],
      schoolFilterId: 1,
      classesList: [{ id: 61, schoolId: null, academicYearId: 2, name: '5eme' }],
      studentsList: [{ id: 889, schoolId: 1, classId: 61, className: '5eme', firstName: 'Test', lastName: 'Eleve' }],
      evaluationsList: [],
      gradesList: [],
    };
    const { rerender } = render(<BulletinsView {...props} />);

    await screen.findByText(/Préparation officielle à traiter/);
    expect(screen.queryByRole('button', { name: 'Abandonner avec audit' })).not.toBeInTheDocument();

    mockRole.value = 'super_admin';
    props.schoolFilterId = 21;
    rerender(<BulletinsView {...props} />);
    const abandonButton = await screen.findByRole('button', { name: 'Abandonner avec audit' });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(abandonButton);

    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/official-bulletins/preparations/71a66e28-cc05-4b16-aa14-4f4eba7c7783/recovery-status?'),
    ));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('archive chiffrée'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(
      '/api/official-bulletins/preparations/71a66e28-cc05-4b16-aa14-4f4eba7c7783/abandon',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          targetSchoolId: 21,
          studentId: 889,
          academicYearId: 2,
          termId: 9,
          reasonCode: 'SOURCE_DATA_INVALID',
        }),
      }),
    ));
    expect(mockResetIndividualGenerationKeys).toHaveBeenCalledWith(889, 9);
    confirm.mockRestore();
  });

  it('does not offer abandonment for a completed official preparation', async () => {
    mockBulletinDetail.value = {
      id: 902,
      studentId: 890,
      classId: 61,
      schoolYearId: 2,
      termId: 9,
      schoolId: 21,
      studentName: 'Eleve Test',
      className: '5eme',
      schoolYearName: '2026-2027',
      termName: 'Trimestre 3',
      average: 15,
      rank: 1,
      mention: 'Bien',
      appreciation: null,
      generatedAt: '2026-12-31T13:37:44Z',
      createdAt: '2026-12-31T13:37:44Z',
      updatedAt: '2026-12-31T13:37:44Z',
      totalPoints: 15,
      totalCoefficients: 1,
      absences: 0,
      retards: 0,
      lines: [],
    } as BulletinDetail;
    vi.mocked(apiFetch).mockImplementation(async (endpoint: string) => {
      if (endpoint === '/api/bulletins/generation-mode') return { automaticIssuanceEnabled: true } as any;
      if (endpoint === '/api/official-bulletins/issuances/availability') {
        return { canReadHistory: true, canIssue: true, issueCode: null } as any;
      }
      if (endpoint.startsWith('/api/official-bulletins/history?')) {
        return {
          state: 'issued',
          officialBulletinId: 65,
          versions: [{ id: 67, versionNumber: 1, status: 'issued' }],
          events: [],
          issuances: [],
          preparations: [{
            preparationId: '71a66e28-cc05-4b16-aa14-4f4eba7c7784',
            state: 'completed',
            createdAt: '2026-12-31T13:37:44Z',
            closureReasonCode: null,
            canResumeByCurrentActor: false,
            canAbandonByCurrentActor: false,
          }],
        } as any;
      }
      return [] as any;
    });
    render(
      <BulletinsView
        schoolsList={[{ id: 21, name: 'Ecole test' }]}
        schoolFilterId={21}
        classesList={[{ id: 61, schoolId: null, academicYearId: 2, name: '5eme' }]}
        studentsList={[{ id: 890, schoolId: 21, classId: 61, className: '5eme', firstName: 'Test', lastName: 'Eleve' }]}
        evaluationsList={[]}
        gradesList={[]}
      />,
    );

    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('/api/official-bulletins/history?')));
    expect(screen.queryByRole('button', { name: 'Abandonner avec audit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reprendre cette préparation' })).not.toBeInTheDocument();
  });

  it('distinguishes loading, empty, and failed student lookups without evaluations or grades', () => {
    const props = {
      schoolsList: [],
      classesList: [{ id: 10, schoolId: 1, academicYearId: 1, name: '6A' }],
      studentsList: [],
      evaluationsList: [],
      gradesList: [],
    };
    const { rerender } = render(
      <BulletinsView {...props} classesLoadState="ready" studentsLoadState="loading" />,
    );

    const classSelect = screen.getAllByRole('combobox')[1];
    const studentSelect = screen.getAllByRole('combobox')[2];
    expect(classSelect).toBeEnabled();
    expect(studentSelect).toBeDisabled();
    expect(screen.getAllByText('Chargement des élèves…').length).toBeGreaterThan(0);

    rerender(<BulletinsView {...props} classesLoadState="ready" studentsLoadState="ready" />);
    expect(classSelect).toBeEnabled();
    expect(studentSelect).toBeEnabled();
    expect(screen.getByText('Aucun élève correspondant aux filtres.')).toBeInTheDocument();

    rerender(
      <BulletinsView
        {...props}
        classesLoadState="ready"
        studentsLoadState="error"
        studentLoadError="Échec du chargement des élèves."
      />,
    );
    expect(studentSelect).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Échec du chargement des élèves.');
  });

  it('loads available school periods with the selected class academic year', async () => {
    const onSchoolFilterChange = vi.fn();
    vi.mocked(apiFetch).mockImplementation(async (endpoint: string) => {
      if (endpoint === '/api/school-terms') {
        return [{ id: 20, name: 'Trimestre global' }] as any;
      }
      if (endpoint.startsWith('/api/school-terms?')) {
        const params = new URLSearchParams(endpoint.split('?')[1]);
        expect(params.get('schoolId')).toBe('1');
        expect(params.get('classId')).toBe('10');
        expect(params.get('academicYearId')).toBe('4');
        expect(params.get('availableOnly')).toBe('true');
        return [{ id: 20 }] as any;
      }
      if (endpoint === '/api/classes?schoolId=1') {
        return [{ id: 10, schoolId: 1, academicYearId: 4, name: '6A' }] as any;
      }
      return [] as any;
    });

    render(
      <BulletinsView
        schoolsList={[{ id: 1, name: 'École A' }]}
        classesList={[]}
        studentsList={[{ id: 30, schoolId: 1, classId: 10, className: '6A', firstName: 'Alice', lastName: 'Dupont' }]}
        evaluationsList={[]}
        gradesList={[]}
        onSchoolFilterChange={onSchoolFilterChange}
      />,
    );

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '1' } });
    expect(onSchoolFilterChange).toHaveBeenCalledWith(1);
    expect(apiFetch).toHaveBeenCalledWith('/api/classes?schoolId=1');
    await waitFor(() => expect(screen.getAllByRole('combobox')[1]).toHaveTextContent('6A'));
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '10' } });

    await waitFor(() => {
      expect(screen.getAllByRole('combobox')[3]).toHaveTextContent('Trimestre global');
    });
  });

  it('shows the missing-composition message and disables both generation actions', async () => {
    render(
      <BulletinsView
        schoolsList={[{ id: 1, name: 'École A' }]}
        classesList={[{ id: 10, schoolId: 1, academicYearId: 1, name: '2nde CD' }]}
        studentsList={[{ id: 1, schoolId: 1, classId: 10, className: '2nde CD', firstName: 'Alice', lastName: 'Dupont' }]}
        evaluationsList={[
          { id: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Mathématiques', title: 'Devoir', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
        ]}
        gradesList={[]}
      />,
    );

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '1' } });
    await waitFor(() => expect(screen.getAllByRole('combobox')[1]).toHaveTextContent('2nde CD'));
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '10' } });

    expect(await screen.findByRole('alert')).toHaveTextContent('Mathématiques');
    expect(screen.getByRole('button', { name: 'Générer le bulletin' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Générer la classe (1)' })).toBeDisabled();
  });

  it('allows generation with excluded exercises when every selected subject has a composition', async () => {
    render(
      <BulletinsView
        schoolsList={[{ id: 1, name: 'École A' }]}
        classesList={[{ id: 10, schoolId: 1, academicYearId: 1, name: '2nde CD' }]}
        studentsList={[{ id: 1, schoolId: 1, classId: 10, className: '2nde CD', firstName: 'Alice', lastName: 'Dupont' }]}
        evaluationsList={[
          { id: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Mathématiques', title: 'Devoir', type: 'devoir', coefficient: 1, maxScore: 20, countInBulletin: false, date: '2026-06-10' },
          { id: 2, classId: 10, teacherId: 2, termId: 7, subject: 'Mathématiques', title: 'Composition', type: 'composition', coefficient: 2, maxScore: 20, countInBulletin: true, date: '2026-06-11' },
        ]}
        gradesList={[]}
      />,
    );

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '1' } });
    await waitFor(() => expect(screen.getAllByRole('combobox')[1]).toHaveTextContent('2nde CD'));
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '10' } });

    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('button', { name: 'Générer le bulletin' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Générer la classe (1)' })).toBeEnabled();
    });
  });

  it('recognizes monthly evaluations for bulletin generation without replacing composition', async () => {
    render(
      <BulletinsView
        schoolsList={[{ id: 1, name: 'École A' }]}
        classesList={[{ id: 10, schoolId: 1, academicYearId: 1, name: '2nde CD' }]}
        studentsList={[{ id: 1, schoolId: 1, classId: 10, className: '2nde CD', firstName: 'Alice', lastName: 'Dupont' }]}
        evaluationsList={[
          { id: 1, classId: 10, teacherId: 2, termId: 7, subject: 'Mathématiques', title: 'Évaluation mensuelle', type: 'evaluation_mensuelle', coefficient: 1, maxScore: 20, countInBulletin: true, date: '2026-06-10' },
          { id: 2, classId: 10, teacherId: 2, termId: 7, subject: 'Mathématiques', title: 'Composition', type: 'composition', coefficient: 2, maxScore: 20, countInBulletin: true, date: '2026-06-11' },
        ]}
        gradesList={[]}
      />,
    );

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '1' } });
    await waitFor(() => expect(screen.getAllByRole('combobox')[1]).toHaveTextContent('2nde CD'));
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '10' } });

    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('button', { name: 'Générer le bulletin' })).toBeEnabled();
    });
  });

  it('keeps parent notes limited to attached children while showing per-evaluation bounds', () => {
    render(
      <ParentNotesView
        currentRole="parent"
        parentsList={[{ id: 7, userId: 1, name: 'Parent', email: 'superadmin@example.com', studentId: 10 }]}
        studentsList={[
          { id: 10, schoolId: 1, classId: 3, className: '3A', firstName: 'Alice', lastName: 'Rattachee', parentId: 7 },
          { id: 11, schoolId: 1, classId: 3, className: '3A', firstName: 'Bob', lastName: 'NonRattache', parentId: 8 },
        ]}
        evaluationsList={[
          { id: 1, classId: 3, teacherId: 1, subject: 'Maths', title: 'Devoir 1', type: 'devoir', coefficient: 1, maxScore: 20, date: '2026-01-01' },
          { id: 2, classId: 3, teacherId: 1, subject: 'Francais', title: 'Interro 1', type: 'interrogation', coefficient: 1, maxScore: 10, date: '2026-01-02' },
          { id: 3, classId: 3, teacherId: 1, subject: 'Sciences', title: 'Compo 1', type: 'composition', coefficient: 1, maxScore: 20, date: '2026-01-03' },
        ]}
        gradesList={[
          { id: 1, evaluationId: 1, studentId: 10, score: '14', evaluationMaximumScore: 19, evaluationMinimumScore: 7 },
          { id: 2, evaluationId: 2, studentId: 10, score: '8', evaluationMaximumScore: 18, evaluationMinimumScore: 10 },
          { id: 3, evaluationId: 3, studentId: 10, score: '12', evaluationMaximumScore: 12, evaluationMinimumScore: 12 },
          { id: 4, evaluationId: 1, studentId: 11, score: '20', evaluationMaximumScore: 20, evaluationMinimumScore: 7 },
        ]}
      />,
    );

    expect(screen.getByText('Devoir 1')).toBeInTheDocument();
    expect(screen.getByText('Interro 1')).toBeInTheDocument();
    expect(screen.getByText('Compo 1')).toBeInTheDocument();
    expect(screen.getByText('19.00 / 20')).toBeInTheDocument();
    expect(screen.getByText('7.00 / 20')).toBeInTheDocument();
    expect(screen.queryByText('20 / 20')).toBeNull();
  });
});
