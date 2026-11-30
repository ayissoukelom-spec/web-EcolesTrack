import React from 'react';
import { Filter, RefreshCw } from 'lucide-react';
import type { BulletinListItem, BulletinTermOption, Class, Student } from '../../types.ts';
import type { MonthlyBulletinListItem } from '../../lib/api.ts';

type BulletinHistoryType = 'all' | 'classic' | 'monthly';

interface BulletinsListProps {
  canList: boolean;
  loading: boolean;
  error: string | null;
  items: BulletinListItem[];
  monthlyItems: MonthlyBulletinListItem[];
  monthlyLoading: boolean;
  monthlyError: string | null;
  monthlyTotal: number;
  total: number;
  page: number;
  selectedId: number | null;
  selectedMonthlyId: string | null;
  canAccessMonthlyHistory: boolean;
  visibleClasses: Class[];
  visibleStudents: Student[];
  termOptions: BulletinTermOption[];
  historyTypeFilter: BulletinHistoryType;
  historySchoolYearId: string;
  historyAcademicYearOptions: Array<{ id: number; name: string }>;
  historyPeriodMonth: string;
  filters: { classId?: number; studentId?: number; termId?: number };
  onRefresh: () => void;
  onSelect: (id: number) => void;
  onSelectMonthly: (id: string) => void;
  onHistoryTypeChange: (value: BulletinHistoryType) => void;
  onHistorySchoolYearChange: (value: string) => void;
  onHistoryPeriodMonthChange: (value: string) => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  onResetFilters: () => void;
  onFilterClassChange: (value: string) => void;
  onFilterStudentChange: (value: string) => void;
  onFilterTermChange: (value: string) => void;
  selectedForBatchIds: number[];
  onToggleBatchSelection: (id: number, checked: boolean) => void;
  onToggleSelectAllVisible: (checked: boolean) => void;
}

export default function BulletinsList({
  canList,
  loading,
  error,
  items,
  monthlyItems,
  monthlyLoading,
  monthlyError,
  monthlyTotal,
  total,
  page,
  selectedId,
  selectedMonthlyId,
  canAccessMonthlyHistory,
  visibleClasses,
  visibleStudents,
  termOptions,
  historyTypeFilter,
  historySchoolYearId,
  historyAcademicYearOptions,
  historyPeriodMonth,
  filters,
  onRefresh,
  onSelect,
  onSelectMonthly,
  onHistoryTypeChange,
  onHistorySchoolYearChange,
  onHistoryPeriodMonthChange,
  onPrevPage,
  onNextPage,
  onResetFilters,
  onFilterClassChange,
  onFilterStudentChange,
  onFilterTermChange,
  selectedForBatchIds,
  onToggleBatchSelection,
  onToggleSelectAllVisible,
}: BulletinsListProps) {
  const showClassic = historyTypeFilter !== 'monthly';
  const showMonthly = historyTypeFilter !== 'classic';
  const allVisibleSelected = items.length > 0 && items.every((item) => selectedForBatchIds.includes(item.id));
  const classicLoading = showClassic && loading;
  const visibleMonthlyLoading = showMonthly && monthlyLoading;
  const classicError = showClassic ? error : null;
  const visibleMonthlyError = showMonthly ? monthlyError : null;
  const visibleTotal = (showClassic ? total : 0) + (showMonthly ? monthlyTotal : 0);
  const visibleTotalPages = Math.max(1, Math.ceil(visibleTotal / 20));
  const hasVisibleItems = (showClassic && items.length > 0) || (showMonthly && monthlyItems.length > 0);
  const anyLoading = classicLoading || visibleMonthlyLoading;

  return (
    <section className="bg-white border border-slate-100 rounded-2xl p-4 space-y-3 min-h-[420px]">
      {canList && (
        <div className="bg-white border border-slate-100 rounded-2xl p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-700">
            <Filter className="h-4.5 w-4.5 text-indigo-600" />
            Filtres de recherche
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            <select
              aria-label="Type de bulletin"
              value={historyTypeFilter}
              onChange={(e) => onHistoryTypeChange(e.target.value as BulletinHistoryType)}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            >
              <option value="all">Tous les types</option>
              <option value="classic">Bulletins classiques</option>
              {canAccessMonthlyHistory && <option value="monthly">Bulletins mensuels</option>}
            </select>

            <select
              aria-label="Année scolaire de l’historique mensuel"
              value={historySchoolYearId}
              onChange={(e) => onHistorySchoolYearChange(e.target.value)}
              className="min-w-0 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            >
              <option value="">Toutes les années scolaires</option>
              {historyAcademicYearOptions.map((year) => (
                <option key={year.id} value={year.id}>{year.name}</option>
              ))}
            </select>

            <input
              aria-label="Mois de l’historique mensuel"
              type="month"
              value={historyPeriodMonth}
              onChange={(e) => onHistoryPeriodMonthChange(e.target.value)}
              className="min-w-0 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />

            <select
              value={filters.classId || ''}
              onChange={(e) => onFilterClassChange(e.target.value)}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            >
              <option value="">Toutes les classes</option>
              {visibleClasses.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>

            <select
              value={filters.studentId || ''}
              onChange={(e) => onFilterStudentChange(e.target.value)}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            >
              <option value="">Tous les eleves</option>
              {visibleStudents.map((s) => (
                <option key={s.id} value={s.id}>{s.lastName} {s.firstName}</option>
              ))}
            </select>

            <select
              value={filters.termId || ''}
              onChange={(e) => onFilterTermChange(e.target.value)}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            >
              <option value="">Toutes les périodes</option>
              {termOptions.map((term) => (
                <option key={term.id} value={term.id}>{term.name}</option>
              ))}
            </select>

            <button
              type="button"
              onClick={onResetFilters}
              className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50"
            >
              Reinitialiser
            </button>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold text-slate-800">Page liste bulletins</h3>
        <div className="flex items-center gap-2">
          {showClassic && items.length > 0 && (
            <label className="inline-flex items-center gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={(e) => onToggleSelectAllVisible(e.target.checked)}
              />
              Tout selectionner (page)
            </label>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={!canList || anyLoading}
            className="text-xs px-2.5 py-1.5 border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            <span className="inline-flex items-center gap-1"><RefreshCw className="h-3.5 w-3.5" /> Actualiser</span>
          </button>
        </div>
      </div>

      {anyLoading && (
        <div className="text-sm text-slate-500 py-6 text-center">Chargement des bulletins...</div>
      )}

      {!classicLoading && !classicError && showClassic && selectedForBatchIds.length > 0 && (
        <div className="text-xs text-indigo-700 bg-indigo-50 border border-indigo-100 rounded-xl px-3 py-2">
          {selectedForBatchIds.length} bulletin(s) selectionne(s) pour telechargement.
        </div>
      )}

      {classicError && (
        <div className="text-sm text-rose-600 bg-rose-50 border border-rose-100 rounded-xl p-3">{classicError}</div>
      )}

      {visibleMonthlyError && (
        <div className="text-sm text-rose-600 bg-rose-50 border border-rose-100 rounded-xl p-3">{visibleMonthlyError}</div>
      )}

      {!classicLoading && !visibleMonthlyLoading && !classicError && !visibleMonthlyError && !hasVisibleItems && (
        <div className="text-sm text-slate-500 bg-slate-50 border border-slate-100 rounded-xl p-6 text-center">
          Aucun bulletin disponible pour ces filtres.
        </div>
      )}

      {!classicLoading && !classicError && showClassic && items.length > 0 && (
        <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              className={`w-full text-left border rounded-xl p-3 transition-all ${
                selectedId === item.id
                  ? 'border-indigo-300 bg-indigo-50/50'
                  : 'border-slate-100 hover:border-slate-200 hover:bg-slate-50/60'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    checked={selectedForBatchIds.includes(item.id)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => onToggleBatchSelection(item.id, e.target.checked)}
                    className="mt-1"
                  />
                  <div>
                    <p className="text-sm font-semibold text-slate-800">{item.studentName}</p>
                    <p className="text-xs text-slate-500">{item.className} • {item.termName}</p>
                  </div>
                </div>
                <span className="text-[11px] px-2 py-1 rounded-full bg-slate-100 text-slate-600">ID {item.id}</span>
              </div>
              <div className="mt-2 text-xs text-slate-500 flex items-center justify-between">
                <span>Moyenne: {item.average == null ? '-' : item.average.toFixed(2)}</span>
                <span>Mention: {item.mention || '-'}</span>
              </div>
            </button>
          ))}
        </div>
      )}

      {!visibleMonthlyLoading && !visibleMonthlyError && showMonthly && monthlyItems.length > 0 && (
        <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1" aria-label="Bulletins mensuels">
          {monthlyItems.map((item) => {
            const monthLabel = new Date(`${item.periodMonth}T00:00:00Z`).toLocaleDateString('fr-FR', {
              month: 'long',
              year: 'numeric',
              timeZone: 'UTC',
            });
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectMonthly(item.id)}
                className={`w-full text-left border rounded-xl p-3 transition-all ${
                  selectedMonthlyId === item.id
                    ? 'border-violet-300 bg-violet-50/50'
                    : 'border-slate-100 hover:border-slate-200 hover:bg-slate-50/60'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-slate-800">{item.studentName}</p>
                    <p className="text-xs text-slate-500">{item.className} • {item.termName}</p>
                    <p className="text-xs font-medium text-violet-700">Bulletin mensuel · {monthLabel}</p>
                  </div>
                  <span className="text-[11px] px-2 py-1 rounded-full bg-violet-100 text-violet-700">Mensuel</span>
                </div>
                <div className="mt-2 text-xs text-slate-500 flex items-center justify-between">
                  <span>Moyenne: {item.average == null ? '-' : item.average.toFixed(2)}</span>
                  <span>Rang: {item.rank ?? '-'}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {canList && visibleTotalPages > 1 && (
        <div className="pt-1 flex items-center justify-between text-xs">
          <span className="text-slate-500">Page {page} / {visibleTotalPages} • {visibleTotal} resultats</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={onPrevPage}
              className="px-2.5 py-1.5 border border-slate-200 rounded-lg disabled:opacity-50"
            >
              Precedent
            </button>
            <button
              type="button"
              disabled={page >= visibleTotalPages}
              onClick={onNextPage}
              className="px-2.5 py-1.5 border border-slate-200 rounded-lg disabled:opacity-50"
            >
              Suivant
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
