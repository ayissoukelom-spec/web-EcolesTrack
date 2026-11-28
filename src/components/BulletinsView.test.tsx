import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BulletinsView from './BulletinsView';
import ParentNotesView from './ParentNotesView';
import { apiFetch, fetchBulletinDetail } from '../lib/api.ts';
import type { BulletinDetail, BulletinListItem } from '../types.ts';

const mockRole = vi.hoisted(() => ({ value: 'super_admin' }));
const mockResetBulletinDetail = vi.hoisted(() => vi.fn());
const mockBulletinItems = vi.hoisted(() => ({ value: [] as BulletinListItem[] }));
const mockRunOfficialMany = vi.hoisted(() => vi.fn());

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
    refresh: vi.fn(),
  }),
}));

vi.mock('../hooks/useBulletinDetail.ts', () => ({
  useBulletinDetail: () => ({
    detail: null,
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
    run: vi.fn(),
    runMany: vi.fn(),
    runClass: vi.fn(),
  }),
}));

vi.mock('../hooks/useDownloadBulletinPDF.ts', () => ({
  useDownloadBulletinPDF: () => ({
    batchLoading: false,
    error: null,
    isDownloading: () => false,
    setError: vi.fn(),
    run: vi.fn(),
    runMany: vi.fn(),
    runOfficialMany: mockRunOfficialMany,
  }),
}));

vi.mock('../lib/api.ts', () => ({
  apiFetch: vi.fn(() => Promise.resolve([])),
  fetchBulletinDetail: vi.fn(),
}));

describe('BulletinsView', () => {
  afterEach(() => cleanup());

  beforeEach(() => {
    vi.clearAllMocks();
    mockRole.value = 'super_admin';
    mockBulletinItems.value = [];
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
      return [] as any;
    });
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