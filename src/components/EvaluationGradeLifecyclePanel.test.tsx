import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EvaluationGradeLifecyclePanel from './EvaluationGradeLifecyclePanel';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch } from '../lib/api';
import type { Evaluation, Grade } from '../types';

vi.mock('../contexts/AuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }));

const source: Evaluation = {
  id: 1, schoolId: 10, classId: 20, termId: 40, teacherId: null, subjectId: 2,
  subject: 'Français', title: 'Devoir', type: 'devoir', coefficient: 1,
  maxScore: 20, date: '2026-11-01', gradeHistoryState: 'ever',
};
const destination: Evaluation = {
  ...source, id: 2, subjectId: 3, subject: 'Anglais', title: 'Composition',
  type: 'composition', coefficient: 3, gradeHistoryState: 'never',
};
const grades: Grade[] = [{ id: 5, evaluationId: 1, studentId: 7, score: '14', remarks: 'note' }];

describe('EvaluationGradeLifecyclePanel', () => {
  afterEach(() => cleanup());

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useAuth).mockReturnValue({ role: 'super_admin' } as any);
    vi.mocked(apiFetch).mockResolvedValue({ transferredCount: 1, deletedGradeCount: 1 });
  });

  it('is hidden from non-Super-Admin users', () => {
    vi.mocked(useAuth).mockReturnValue({ role: 'school_admin' } as any);
    const { container } = render(<EvaluationGradeLifecyclePanel evaluations={[source, destination]} grades={grades} selectedEvaluationId={1} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('offers transfer targets with different subjects, types and coefficients when scope and scale match', () => {
    render(<EvaluationGradeLifecyclePanel evaluations={[source, destination]} grades={grades} selectedEvaluationId={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Transférer toutes les notes' }));
    const select = screen.getByLabelText(/Évaluation destination/);
    expect(select).toHaveTextContent('Anglais — Composition');
    expect(select).toHaveTextContent('composition');
    expect(select).toHaveTextContent('coef. 3');
  });

  it('requires a reason and an explicit confirmation before calling the transfer route', async () => {
    const onComplete = vi.fn();
    render(<EvaluationGradeLifecyclePanel evaluations={[source, destination]} grades={grades} selectedEvaluationId={1} onComplete={onComplete} />);
    fireEvent.click(screen.getByRole('button', { name: 'Transférer toutes les notes' }));
    fireEvent.change(screen.getByLabelText(/Évaluation destination/), { target: { value: '2' } });
    const confirmButton = screen.getByRole('button', { name: 'Confirmer l’opération' });
    expect(confirmButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Motif obligatoire'), { target: { value: 'Correction de matière' } });
    fireEvent.click(screen.getByRole('checkbox'));
    expect(confirmButton).toBeEnabled();
    fireEvent.click(confirmButton);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/evaluations/1/grade-transfer', expect.objectContaining({ method: 'POST' })));
    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
  });

  it('does not offer deletion when legacy history is unknown', () => {
    const unknown = { ...source, gradeHistoryState: 'unknown' as const };
    render(<EvaluationGradeLifecyclePanel evaluations={[unknown, destination]} grades={grades} selectedEvaluationId={1} />);
    expect(screen.getByRole('button', { name: 'Supprimer l’évaluation' })).toBeDisabled();
    expect(screen.getByText(/historique legacy indéterminé/i)).toBeInTheDocument();
  });

  it('allows confirmed deletion of a never-graded evaluation without current participation', async () => {
    const neverGraded = { ...source, gradeHistoryState: 'never' as const };
    render(<EvaluationGradeLifecyclePanel evaluations={[neverGraded, destination]} grades={[]} selectedEvaluationId={1} />);
    const deleteButton = screen.getByRole('button', { name: 'Supprimer l’évaluation' });
    expect(deleteButton).toBeEnabled();
    fireEvent.click(deleteButton);
    const confirmButton = screen.getByRole('button', { name: 'Confirmer l’opération' });
    fireEvent.change(screen.getByLabelText('Motif obligatoire'), { target: { value: 'Evaluation créée par erreur' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(confirmButton);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/evaluations/1', expect.objectContaining({ method: 'DELETE' })));
  });

  it('shows successful reset feedback and refreshes data', async () => {
    vi.mocked(apiFetch).mockResolvedValue({ deletedGradeCount: 1 });
    const onComplete = vi.fn();
    render(<EvaluationGradeLifecyclePanel evaluations={[source, destination]} grades={grades} selectedEvaluationId={1} onComplete={onComplete} />);
    fireEvent.click(screen.getByRole('button', { name: 'Réinitialiser les notes' }));
    fireEvent.change(screen.getByLabelText('Motif obligatoire'), { target: { value: 'Réinitialisation validée' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmer l’opération' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/1 note\(s\) réinitialisée/));
    expect(apiFetch).toHaveBeenCalledWith('/api/evaluations/1/grade-reset', expect.objectContaining({ method: 'POST' }));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});
