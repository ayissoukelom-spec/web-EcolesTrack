import React from 'react';
import { calculateFinalSubjectAverage } from '../../lib/bulletinService';
import { Download, Eye, LoaderCircle } from 'lucide-react';
import { getTeacherDisplayName, type BulletinDetail as BulletinDetailType } from '../../types.ts';
import { getGradeBadgeClass, getGradeBand } from '../../lib/gradeColor';
import type { MonthlyBulletinDetail } from '../../lib/api.ts';

interface BulletinDetailProps {
  detail: BulletinDetailType | null;
  monthlyDetail: MonthlyBulletinDetail | null;
  loading: boolean;
  monthlyLoading: boolean;
  error: string | null;
  monthlyError: string | null;
  selectedId: number | null;
  selectedMonthlyId: string | null;
  liveNotes: Array<{ id: string; subject: string; title: string; score: string; maxScore: number | null; date: string | null }>;
  subjectBreakdown?: Record<string, { interrogation: number | null; devoir: number | null; composition: number | null; average: number | null; classAverage: number | null }>;
  classTeacherName?: string | null;
  pdfLoading: boolean;
  onDownloadPdf: () => void;
  monthlyPdfLoading?: boolean;
  onDownloadMonthlyPdf: () => void;
}

const formatValue = (value: number | null): string => value == null ? '—' : value.toFixed(2);

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

const recordArray = (value: unknown): Array<Record<string, unknown>> => (
  Array.isArray(value) ? value.filter(isRecord) : []
);

const idSet = (value: unknown): Set<number> => (
  Array.isArray(value)
    ? new Set(value.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))
    : new Set()
);

const idsFromMap = (value: unknown): Set<number> => {
  if (!isRecord(value)) return new Set();
  return new Set(Object.values(value).flatMap((ids) => (
    Array.isArray(ids)
      ? ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)
      : []
  )));
};

const isInterrogationTrace = (trace: Record<string, unknown>): boolean => (
  String(trace.type ?? trace.evaluationType ?? '').toLowerCase() === 'interrogation'
);

function InterrogationTraceDetails({
  traces,
  candidateIds,
  retainedIds,
  unavailableMessage,
}: {
  traces: Array<Record<string, unknown>>;
  candidateIds: Set<number>;
  retainedIds: Set<number>;
  unavailableMessage: string;
}) {
  const interrogations = traces.filter(isInterrogationTrace);
  return (
    <details className="rounded-xl border border-slate-200 bg-white">
      <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-slate-700">
        Traçabilité des interrogations
      </summary>
      <div className="space-y-2 border-t border-slate-100 p-3">
        <p className="text-xs text-slate-500">
          Les notes, barèmes et coefficients sont affichés tels qu’ils figurent dans le snapshot.
        </p>
        {interrogations.length === 0 ? (
          <p className="text-xs text-slate-500">{unavailableMessage}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {interrogations.map((trace, index) => {
              const evaluationId = Number(trace.evaluationId);
              const candidate = candidateIds.has(evaluationId);
              const hasTraceStatus = Object.prototype.hasOwnProperty.call(trace, 'countedInAverage')
                || Object.prototype.hasOwnProperty.call(trace, 'excludedReason')
                || Object.prototype.hasOwnProperty.call(trace, 'rawScore');
              const reason = typeof trace.excludedReason === 'string' ? trace.excludedReason : '';
              const rawScore = trace.rawScore;
              const status = !hasTraceStatus
                ? 'Trace non disponible'
                : reason === 'missing-grade'
                  ? 'Absente'
                  : ['invalid-score', 'invalid-max-score', 'score-out-of-range'].includes(reason)
                    ? 'Invalide'
                    : reason === 'not-selected-best-n'
                      ? 'Non retenue'
                      : retainedIds.has(evaluationId) || trace.countedInAverage === true
                        ? 'Retenue'
                        : rawScore == null && trace.originalScore == null
                          ? 'Absente'
                          : 'Non retenue';
              const originalScore = trace.originalScore ?? rawScore;
              const maxScore = typeof trace.maxScore === 'number' && Number.isFinite(trace.maxScore)
                ? trace.maxScore
                : null;
              const coefficient = typeof trace.coefficient === 'number' && Number.isFinite(trace.coefficient)
                ? trace.coefficient
                : null;
              const title = typeof trace.title === 'string' ? trace.title : `Interrogation ${evaluationId || index + 1}`;
              const subject = typeof trace.subject === 'string' ? trace.subject : '—';
              return (
                <li key={`${evaluationId || 'trace'}-${index}`} className="py-2 text-xs">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <span className="font-medium text-slate-800">{title} · {subject}</span>
                    <span className="text-slate-600">
                      {candidate ? 'Candidate' : trace.subjectId == null ? 'Matière sans identifiant' : 'Hors candidates best-N'}
                      {' · '}{status}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-slate-500">
                    <span>Note originale : {originalScore == null ? '—' : String(originalScore)}</span>
                    <span>Barème : {maxScore == null ? '—' : maxScore}</span>
                    <span>Coefficient : {coefficient == null ? '—' : coefficient}</span>
                    {reason && <span>Motif : {reason}</span>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </details>
  );
}

export default function BulletinDetail({
  detail,
  monthlyDetail,
  loading,
  monthlyLoading,
  error,
  monthlyError,
  selectedId,
  selectedMonthlyId,
  liveNotes,
  subjectBreakdown = {},
  classTeacherName,
  pdfLoading,
  onDownloadPdf,
  monthlyPdfLoading = false,
  onDownloadMonthlyPdf,
}: BulletinDetailProps) {
  const isMonthlySelected = selectedMonthlyId != null;
  return (
    <section className="bg-white border border-slate-100 rounded-2xl p-4 space-y-3 min-h-[420px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-slate-800">Page detail bulletin</h3>
        {isMonthlySelected ? (monthlyDetail && !monthlyLoading && !monthlyError ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={monthlyPdfLoading}
              onClick={onDownloadMonthlyPdf}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
            >
              {monthlyPdfLoading
                ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                : <Download className="h-3.5 w-3.5" aria-hidden="true" />}
              {monthlyPdfLoading ? 'Téléchargement en cours…' : 'Télécharger le PDF'}
            </button>
          </div>
        ) : null) : (
          <button
            type="button"
            disabled={!selectedId || pdfLoading}
            onClick={onDownloadPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
          >
            {pdfLoading
              ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              : <Download className="h-3.5 w-3.5" aria-hidden="true" />}
            {pdfLoading ? 'Téléchargement en cours…' : 'Télécharger le PDF'}
          </button>
        )}
      </div>

      {(isMonthlySelected ? monthlyLoading : loading) && (
        <div className="text-sm text-slate-500 py-6 text-center">Chargement du detail...</div>
      )}

      {!(isMonthlySelected ? monthlyLoading : loading) && (isMonthlySelected ? monthlyError : error) && (
        <div className="text-sm text-rose-600 bg-rose-50 border border-rose-100 rounded-xl p-3">
          {isMonthlySelected ? monthlyError : error}
        </div>
      )}

      {isMonthlySelected
        && !monthlyLoading
        && !monthlyError
        && monthlyDetail
        && (
          <MonthlyBulletinSnapshot detail={monthlyDetail} />
        )}

      {!isMonthlySelected && !loading && !error && !detail && (
        <div className="text-sm text-slate-500 bg-slate-50 border border-slate-100 rounded-xl p-6 text-center flex flex-col items-center gap-2">
          <Eye className="h-4.5 w-4.5 text-slate-400" />
          Selectionnez un bulletin pour afficher son detail.
        </div>
      )}

      {!isMonthlySelected && !loading && !error && detail && (
        <div className="space-y-4">
          {isRecord(detail.calculationSnapshot) ? (
            <InterrogationTraceDetails
              traces={recordArray(detail.calculationSnapshot.evaluations)}
              candidateIds={idsFromMap(detail.calculationSnapshot.candidateEvaluationIdsBySubject)}
              retainedIds={idsFromMap(detail.calculationSnapshot.retainedEvaluationIdsBySubject)}
              unavailableMessage="Aucune trace d’interrogation n’est présente dans ce snapshot."
            />
          ) : (
            <p className="rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs text-slate-500">
              La traçabilité du calcul n’est pas disponible pour ce bulletin historique.
            </p>
          )}
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
              <p className="text-slate-500">Eleve</p>
              <p className="font-semibold text-slate-800">{detail.studentName}</p>
            </div>
            <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
              <p className="text-slate-500">Classe</p>
              <p className="font-semibold text-slate-800">{detail.className}</p>
            </div>
            <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
              <p className="text-slate-500">Période</p>
              <p className="font-semibold text-slate-800">{detail.termName}</p>
            </div>
            <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
              <p className="text-slate-500">Moyenne</p>
              <p className="font-semibold text-slate-800">{detail.average == null ? '-' : detail.average.toFixed(2)}</p>
            </div>
          </div>

          <div className="text-xs grid grid-cols-2 gap-3">
            <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-3">
              <p className="text-indigo-600">Rang</p>
              <p className="font-semibold text-indigo-900">{detail.rank ?? '-'}</p>
            </div>
            <div className="bg-emerald-50 border border-emerald-100 rounded-xl p-3">
              <p className="text-emerald-600">Mention</p>
              <p className="font-semibold text-emerald-900">{detail.mention || '-'}</p>
            </div>
          </div>

          <div className="text-xs bg-slate-50 border border-slate-100 rounded-xl p-3">
            <p className="text-slate-500">Appreciation generale</p>
            <p className="font-medium text-slate-800 mt-1">{detail.appreciation || '-'}</p>
          </div>

          <div className="overflow-x-auto border border-slate-100 rounded-xl">
            <div className="px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-50 border-b border-slate-100">
              Notes detaillees
            </div>
            <table className="w-full text-xs">
              <thead className="bg-white text-slate-600">
                <tr>
                  <th className="text-left px-3 py-2">Matiere</th>
                  <th className="text-left px-3 py-2">Evaluation</th>
                  <th className="text-left px-3 py-2">Date</th>
                  <th className="text-left px-3 py-2">Note</th>
                </tr>
              </thead>
              <tbody>
                {liveNotes.length === 0 && (
                  <tr className="border-t border-slate-100">
                    <td colSpan={4} className="px-3 py-3 text-slate-500">
                      Aucune note detaillee trouvee pour ce bulletin.
                    </td>
                  </tr>
                )}
                {liveNotes.map((note) => (
                  (() => {
                    const band = getGradeBand(note.score, note.maxScore ?? 20);
                    const gradeClass = getGradeBadgeClass(band);
                    return (
                      <tr key={note.id} className="border-t border-slate-100">
                        <td className="px-3 py-2">{note.subject}</td>
                        <td className="px-3 py-2">{note.title}</td>
                        <td className="px-3 py-2">{note.date || '-'}</td>
                        <td className="px-3 py-2">
                          <span className={`font-semibold px-2 py-0.5 rounded-lg ${gradeClass}`}>
                            {note.maxScore == null ? note.score : `${note.score} / ${note.maxScore}`}
                          </span>
                        </td>
                      </tr>
                    );
                  })()
                ))}
              </tbody>
            </table>
          </div>

          {detail.lines.length === 0 && liveNotes.length > 0 && (
            <div className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-xl p-3">
              Le snapshot du bulletin est vide, mais des notes existent. Regenerer le bulletin pour synchroniser le tableau des moyennes par matiere et le PDF.
            </div>
          )}

          <div className="overflow-x-auto border border-slate-100 rounded-xl">
            <table className="w-full text-xs min-w-[1000px]">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="text-left px-2 py-2 whitespace-nowrap">Matières</th>
                  <th className="text-center px-2 py-2"><span className="block">Moy.</span><span className="block">interro</span></th>
                  <th className="text-center px-2 py-2">Devoir</th>
                  <th className="text-center px-2 py-2"><span className="block">Moy.</span><span className="block">Clas</span></th>
                  <th className="text-center px-2 py-2">Compo.</th>
                  <th className="text-center px-2 py-2">Moy. Général</th>
                  <th className="text-center px-2 py-2">Coef.</th>
                  <th className="text-center px-2 py-2"><span className="block">Note</span><span className="block">coef.</span></th>
                  <th className="text-center px-2 py-2">Rang</th>
                  <th className="text-center px-2 py-2">Prof.</th>
                  <th className="text-left px-2 py-2">Appréciation</th>
                  <th className="text-center px-2 py-2">Signature</th>
                </tr>
              </thead>
              <tbody>
                {detail.lines.map((line) => {
                  const breakdown = subjectBreakdown[line.subjectName] ?? {
                    interrogation: null,
                    devoir: null,
                    composition: null,
                    average: line.average,
                    classAverage: null,
                  };
                  const studentAverage = calculateFinalSubjectAverage(breakdown.classAverage, breakdown.composition) ?? line.average;
                  const noteCoef = studentAverage != null && line.coefficient != null
                    ? (parseFloat(String(studentAverage)) * line.coefficient).toFixed(2)
                    : '-';
                  return (
                    <tr key={line.id} className="border-t border-slate-100 align-top">
                      <td className="px-2 py-2">{line.subjectName}</td>
                      <td className="px-2 py-2 text-center">{formatValue(breakdown.interrogation)}</td>
                      <td className="px-2 py-2 text-center">{formatValue(breakdown.devoir)}</td>
                      <td className="px-2 py-2 text-center">{formatValue(breakdown.classAverage)}</td>
                      <td className="px-2 py-2 text-center">{formatValue(breakdown.composition)}</td>
                      <td className="px-2 py-2 text-center font-semibold">{formatValue(studentAverage)}</td>
                      <td className="px-2 py-2 text-center">{line.coefficient}</td>
                      <td className="px-2 py-2 text-center font-semibold">{noteCoef}</td>
                      <td className="px-2 py-2 text-center">{line.rank ?? '-'}</td>
                      <td className="px-2 py-2 text-center text-slate-500">{line.teacherName ? getTeacherDisplayName({ name: line.teacherName }) : '—'}</td>
                      <td className="px-2 py-2 max-w-xs truncate">{line.teacherComment || '-'}</td>
                      <td className="px-2 py-2 text-center">—</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex justify-end pt-6">
            <div className="relative -top-3 w-fit border border-slate-300 text-xs text-slate-700 mr-4 self-start">
              <div className="px-3 py-1.5 border-b border-slate-300 font-semibold">Retard : {detail.retards} min</div>
              <div className="px-3 py-1.5 font-semibold">Absences : {detail.absences}</div>
            </div>
            <div className="min-w-[220px] rounded-xl border-2 border-black p-3 text-center text-xs text-slate-700">
              <p className="font-semibold">Signature du titulaire de la classe</p>
              <div className="h-16" aria-hidden="true" />
              <p className="font-semibold underline">{classTeacherName ? getTeacherDisplayName({ name: classTeacherName }) : 'Aucun'}</p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function MonthlyBulletinSnapshot({ detail }: { detail: MonthlyBulletinDetail }) {
  const monthLabel = new Date(`${detail.periodMonth}T00:00:00Z`).toLocaleDateString('fr-FR', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const format = (value: unknown) => typeof value === 'number' && Number.isFinite(value)
    ? value.toFixed(2)
    : '—';
  const monthlyTraces = detail.subjectResultsSnapshot.flatMap((result) => (
    recordArray(result.evaluationResults)
  ));
  const monthlyCandidateIds = new Set<number>([
    ...detail.subjectResultsSnapshot.flatMap((result) => Array.from(idSet(result.interrogationCandidateEvaluationIds))),
    ...detail.evaluationSelectionSnapshot
      .filter(isInterrogationTrace)
      .map((evaluation) => Number(evaluation.evaluationId))
      .filter((id) => Number.isSafeInteger(id) && id > 0),
  ]);
  const monthlyRetainedIds = new Set<number>(detail.subjectResultsSnapshot.flatMap((result) => (
    Array.from(idSet(result.retainedInterrogationEvaluationIds))
  )));

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-violet-100 bg-violet-50 p-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-violet-700">Bulletin mensuel · {monthLabel}</p>
        <p className="mt-1 text-sm font-semibold text-slate-800">{detail.studentName} · {detail.className}</p>
        <p className="text-xs text-slate-600">{detail.schoolYearName} · {detail.termName}</p>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs">
        <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
          <p className="text-slate-500">Moyenne générale</p>
          <p className="font-semibold text-slate-800">{format(detail.average)}</p>
        </div>
        <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
          <p className="text-slate-500">Rang</p>
          <p className="font-semibold text-slate-800">{detail.rank ?? '—'}</p>
        </div>
        <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
          <p className="text-slate-500">Moyenne de classe</p>
          <p className="font-semibold text-slate-800">{format(detail.classAverage)}</p>
        </div>
        <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
          <p className="text-slate-500">Absences / retards injustifiés</p>
          <p className="font-semibold text-slate-800">
            {detail.unjustifiedAbsencesCount} / {detail.unjustifiedLateArrivalMinutes} min
          </p>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-100">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th className="px-3 py-2 text-left">Matière</th>
              <th className="px-3 py-2 text-right">Interrogation</th>
              <th className="px-3 py-2 text-right">Devoir</th>
              <th className="px-3 py-2 text-right">Évaluation mensuelle</th>
              <th className="px-3 py-2 text-right">Moyenne</th>
              <th className="px-3 py-2 text-right">Coef.</th>
            </tr>
          </thead>
          <tbody>
            {detail.subjectResultsSnapshot.map((result, index) => (
              <tr key={`${String(result.subject ?? 'matiere')}-${index}`} className="border-t border-slate-100">
                <td className="px-3 py-2">{typeof result.subject === 'string' ? result.subject : '—'}</td>
                <td className="px-3 py-2 text-right">{format(result.interrogation)}</td>
                <td className="px-3 py-2 text-right">{format(result.devoir)}</td>
                <td className="px-3 py-2 text-right">{format(result.evaluationMensuelle)}</td>
                <td className="px-3 py-2 text-right font-semibold">{format(result.average)}</td>
                <td className="px-3 py-2 text-right">{format(result.coefficient)}</td>
              </tr>
            ))}
            {detail.subjectResultsSnapshot.length === 0 && (
              <tr><td colSpan={6} className="px-3 py-3 text-slate-500">Aucune matière enregistrée dans le snapshot.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-100">
        <div className="border-b border-slate-100 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700">
          Évaluations enregistrées
        </div>
        <ul className="divide-y divide-slate-100">
          {detail.evaluationSelectionSnapshot.map((evaluation, index) => (
            <li key={`${String(evaluation.evaluationId ?? index)}`} className="px-3 py-2 text-xs">
              <span className="font-medium text-slate-800">{String(evaluation.title ?? 'Évaluation')}</span>
              <span className="text-slate-500"> · {String(evaluation.subject ?? '—')} · {String(evaluation.date ?? '—')}</span>
            </li>
          ))}
          {detail.evaluationSelectionSnapshot.length === 0 && (
            <li className="px-3 py-3 text-xs text-slate-500">Aucune évaluation enregistrée dans le snapshot.</li>
          )}
        </ul>
      </div>

      <InterrogationTraceDetails
        traces={monthlyTraces}
        candidateIds={monthlyCandidateIds}
        retainedIds={monthlyRetainedIds}
        unavailableMessage="Le snapshot ne contient pas de trace détaillée des notes d’interrogation."
      />
    </div>
  );
}
