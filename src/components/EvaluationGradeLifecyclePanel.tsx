import React, { useMemo, useState } from 'react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import type { Evaluation, Grade } from '../types';

interface EvaluationGradeLifecyclePanelProps {
  evaluations: Evaluation[];
  grades: Grade[];
  selectedEvaluationId: number | null;
  onComplete?: () => void | Promise<void>;
}

type OperationMode = 'transfer' | 'reset' | 'delete';

export default function EvaluationGradeLifecyclePanel({
  evaluations,
  grades,
  selectedEvaluationId,
  onComplete,
}: EvaluationGradeLifecyclePanelProps) {
  const { role } = useAuth();
  const [mode, setMode] = useState<OperationMode | null>(null);
  const [destinationId, setDestinationId] = useState('');
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const evaluation = evaluations.find((item) => item.id === selectedEvaluationId);
  const sourceGrades = grades.filter((grade) => grade.evaluationId === selectedEvaluationId);
  const destinationOptions = useMemo(() => evaluations.filter((candidate) => (
    evaluation != null
    && candidate.id !== evaluation.id
    && candidate.schoolId === evaluation.schoolId
    && candidate.classId === evaluation.classId
    && candidate.termId === evaluation.termId
    && candidate.maxScore === evaluation.maxScore
    && !grades.some((grade) => grade.evaluationId === candidate.id)
  )), [evaluations, evaluation, grades]);

  if (role !== 'super_admin' || !evaluation || evaluation.schoolId == null) return null;

  const close = () => {
    if (busy) return;
    setMode(null);
    setReason('');
    setDestinationId('');
    setConfirmed(false);
    setError('');
  };

  const runOperation = async () => {
    if (!mode || reason.trim().length < 5 || !confirmed) return;
    setBusy(true);
    setError('');
    try {
      if (mode === 'transfer') {
        if (!destinationId) throw new Error('Sélectionnez une évaluation destination.');
        const response = await apiFetch(`/api/evaluations/${evaluation.id}/grade-transfer`, {
          method: 'POST',
          body: JSON.stringify({ destinationEvaluationId: Number(destinationId), reason: reason.trim(), confirmed: true }),
        });
        setSuccess(`${response.transferredCount} note(s) transférée(s).`);
      } else if (mode === 'reset') {
        const response = await apiFetch(`/api/evaluations/${evaluation.id}/grade-reset`, {
          method: 'POST',
          body: JSON.stringify({ reason: reason.trim(), confirmed: true }),
        });
        setSuccess(`${response.deletedGradeCount} note(s) réinitialisée(s). L’évaluation est conservée.`);
      } else {
        await apiFetch(`/api/evaluations/${evaluation.id}`, {
          method: 'DELETE',
          body: JSON.stringify({ reason: reason.trim(), confirmed: true }),
        });
        setSuccess('Évaluation supprimée.');
      }
      setMode(null);
      setReason('');
      setDestinationId('');
      setConfirmed(false);
      await onComplete?.();
    } catch (operationError) {
      setError(operationError instanceof Error ? operationError.message : 'L’opération a été refusée.');
    } finally {
      setBusy(false);
    }
  };

  const destination = destinationOptions.find((item) => String(item.id) === destinationId);
  const deleteAllowedByKnownState = evaluation.gradeHistoryState === 'never';
  const confirmationText = mode === 'transfer'
    ? `Transférer les ${sourceGrades.length} note(s) de « ${evaluation.subject} — ${evaluation.title} » vers « ${destination?.subject ?? '—'} — ${destination?.title ?? '—'} » ? Le barème reste sur ${evaluation.maxScore} et aucune conversion ne sera faite.`
    : mode === 'reset'
      ? `Effacer les ${sourceGrades.length} note(s) courantes de « ${evaluation.subject} — ${evaluation.title} » ? L’évaluation et la preuve de notation passée seront conservées.`
      : `Supprimer définitivement « ${evaluation.subject} — ${evaluation.title} » ? Cette action est autorisée uniquement si la base prouve que l’évaluation n’a jamais eu de note et qu’aucune dépendance ne l’interdit.`;

  return (
    <section className="rounded-xl border border-amber-200 bg-amber-50 p-4" aria-label="Opérations Super Admin sur les notes">
      <h3 className="text-sm font-bold text-amber-950">Opérations Super Admin sur cette évaluation</h3>
      <p className="mt-1 text-xs text-amber-900">Échelle : {evaluation.maxScore}. Les opérations sont vérifiées et journalisées côté serveur.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={sourceGrades.length === 0} onClick={() => { setMode('transfer'); setError(''); setSuccess(''); }} className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-950 disabled:opacity-50">Transférer toutes les notes</button>
        <button type="button" disabled={sourceGrades.length === 0} onClick={() => { setMode('reset'); setError(''); setSuccess(''); }} className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-950 disabled:opacity-50">Réinitialiser les notes</button>
        <button type="button" disabled={!deleteAllowedByKnownState} onClick={() => { setMode('delete'); setError(''); setSuccess(''); }} className="rounded-lg border border-rose-300 bg-white px-3 py-2 text-xs font-semibold text-rose-800 disabled:opacity-50">Supprimer l’évaluation</button>
      </div>
      {!deleteAllowedByKnownState && <p className="mt-2 text-xs text-slate-700">Suppression indisponible : historique {evaluation.gradeHistoryState === 'ever' ? 'de notation déjà prouvé' : 'legacy indéterminé'}.</p>}
      {success && <p className="mt-2 text-sm font-semibold text-emerald-800" role="status">{success}</p>}
      {mode && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/50 p-4" role="presentation">
          <section role="dialog" aria-modal="true" aria-labelledby="evaluation-grade-lifecycle-title" className="w-full max-w-xl rounded-2xl bg-white p-5 shadow-2xl">
            <h4 id="evaluation-grade-lifecycle-title" className="text-lg font-bold text-slate-900">
              {mode === 'transfer' ? 'Transférer les notes' : mode === 'reset' ? 'Réinitialiser les notes' : 'Supprimer une évaluation jamais notée'}
            </h4>
            {mode === 'transfer' && (
              <label className="mt-4 block text-sm font-semibold text-slate-800" htmlFor="grade-transfer-destination">
                Évaluation destination — même école, classe, année, période et barème
                <select id="grade-transfer-destination" value={destinationId} onChange={(event) => { setDestinationId(event.target.value); setConfirmed(false); }} className="mt-1 block w-full rounded-lg border border-slate-300 p-2 font-normal">
                  <option value="">Sélectionner une destination vide</option>
                  {destinationOptions.map((item) => <option key={item.id} value={item.id}>{item.subject} — {item.title} · {item.type ?? 'type non précisé'} · coef. {item.coefficient} · /{item.maxScore}</option>)}
                </select>
              </label>
            )}
            {mode === 'transfer' && destinationOptions.length === 0 && <p className="mt-2 text-sm text-rose-700">Aucune destination vide au même périmètre et avec le même barème.</p>}
            <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-800">{confirmationText}</p>
            <label className="mt-4 block text-sm font-semibold text-slate-800" htmlFor="grade-lifecycle-reason">Motif obligatoire
              <textarea id="grade-lifecycle-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} rows={3} className="mt-1 block w-full rounded-lg border border-slate-300 p-2 font-normal" />
            </label>
            <label className="mt-3 flex items-start gap-2 text-sm text-slate-800">
              <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-1" />
              <span>Je confirme cette opération après vérification du périmètre affiché.</span>
            </label>
            {error && <p role="alert" className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={busy} onClick={close} className="rounded-lg border border-slate-300 px-4 py-2 text-sm">Annuler</button>
              <button type="button" disabled={busy || reason.trim().length < 5 || !confirmed || (mode === 'transfer' && !destinationId)} onClick={runOperation} className="rounded-lg bg-rose-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{busy ? 'Opération en cours…' : 'Confirmer l’opération'}</button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
