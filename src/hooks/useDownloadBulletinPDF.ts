import { useRef, useState } from 'react';
import {
  downloadBulletinPdf,
  downloadBulletinsPdfBatch,
  downloadMonthlyBulletinPdf,
  downloadMonthlyBulletinsPdfBatch,
  downloadOfficialBulletinPdf,
  downloadOfficialBulletinsPdfBatch,
  type OfficialBulletinIssuanceDownloadReference,
} from '../lib/api.ts';
import { assertOfficialPdfBlob, assertPdfBlob, downloadBlob } from '../lib/downloadBlob.ts';

function downloadErrorMessage(error: unknown, fallback: string): string {
  const record = error && typeof error === 'object'
    ? error as { code?: unknown; status?: unknown; message?: unknown }
    : null;
  if (record?.code === 'OFFICIAL_BULLETIN_PDF_RECOVERY_UNAVAILABLE') {
    return 'Le serveur ne peut pas confirmer la récupération du PDF officiel. Aucun DUPLICATA n’a été créé.';
  }
  return typeof record?.message === 'string' && record.message
    ? record.message
    : fallback;
}

export function useDownloadBulletinPDF() {
  const [downloadingIds, setDownloadingIds] = useState<Set<number>>(() => new Set());
  const downloadingIdsRef = useRef(new Set<number>());
  const [batchLoading, setBatchLoading] = useState(false);
  const batchLoadingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [monthlyLoading, setMonthlyLoading] = useState(false);
  const monthlyLoadingRef = useRef(false);
  const [monthlyError, setMonthlyError] = useState<string | null>(null);

  const downloadOne = async (id: number) => {
    const blob = await downloadBulletinPdf(id);
    downloadBlob(blob, `bulletin-${id}.pdf`);
  };

  const run = async (id: number) => {
    if (downloadingIdsRef.current.has(id)) return;
    downloadingIdsRef.current.add(id);
    setDownloadingIds(new Set(downloadingIdsRef.current));
    setError(null);
    try {
      await downloadOne(id);
    } catch (error) {
      setError(downloadErrorMessage(error, 'Impossible de télécharger le PDF.'));
    } finally {
      downloadingIdsRef.current.delete(id);
      setDownloadingIds(new Set(downloadingIdsRef.current));
    }
  };

  const runOfficial = async (reference: OfficialBulletinIssuanceDownloadReference) => {
    const loadingId = reference.issuanceId;
    if (downloadingIdsRef.current.has(loadingId)) return;
    downloadingIdsRef.current.add(loadingId);
    setDownloadingIds(new Set(downloadingIdsRef.current));
    setError(null);
    try {
      const blob = await downloadOfficialBulletinPdf(reference);
      await assertOfficialPdfBlob(blob);
      downloadBlob(blob, `bulletin-official-${reference.officialBulletinId}-${reference.copyNumber}.pdf`);
    } catch (error) {
      setError(downloadErrorMessage(error, 'Impossible de télécharger le PDF officiel.'));
    } finally {
      downloadingIdsRef.current.delete(loadingId);
      setDownloadingIds(new Set(downloadingIdsRef.current));
    }
  };

  const runOfficialMany = async (references: OfficialBulletinIssuanceDownloadReference[]) => {
    const uniqueReferences = Array.from(
      new Map(references.map((reference) => [reference.issuanceId, reference])).values(),
    );
    if (uniqueReferences.length === 0 || batchLoadingRef.current) return;
    batchLoadingRef.current = true;
    setBatchLoading(true);
    setError(null);
    try {
      if (new Set(uniqueReferences.map((reference) => reference.officialBulletinId)).size
        !== uniqueReferences.length) {
        throw new Error('La sélection contient plusieurs versions du même bulletin officiel.');
      }
      const blob = await downloadOfficialBulletinsPdfBatch(uniqueReferences);
      await assertOfficialPdfBlob(blob);
      downloadBlob(blob, `bulletins-officiels-${Date.now()}.pdf`);
    } catch (error) {
      setError(downloadErrorMessage(error, 'Impossible de télécharger les PDF officiels sélectionnés.'));
    } finally {
      batchLoadingRef.current = false;
      setBatchLoading(false);
    }
  };

  const runMany = async (ids: number[]) => {
    const uniqueIds = Array.from(new Set(ids.filter((id) => Number.isInteger(id) && id > 0)));
    if (uniqueIds.length === 0 || batchLoadingRef.current) return;

    batchLoadingRef.current = true;
    setBatchLoading(true);
    setError(null);
    try {
      const blob = await downloadBulletinsPdfBatch(uniqueIds);
      downloadBlob(blob, `bulletins-batch-${Date.now()}.pdf`);
    } catch (error) {
      setError(downloadErrorMessage(error, 'Impossible de télécharger les PDF sélectionnés.'));
    } finally {
      batchLoadingRef.current = false;
      setBatchLoading(false);
    }
  };

  const runMonthly = async (id: string) => {
    if (monthlyLoadingRef.current) return;
    monthlyLoadingRef.current = true;
    setMonthlyLoading(true);
    setMonthlyError(null);
    try {
      const blob = await downloadMonthlyBulletinPdf(id);
      await assertPdfBlob(blob);
      downloadBlob(blob, `bulletin-mensuel-${id}.pdf`);
    } catch (error) {
      setMonthlyError(downloadErrorMessage(error, 'Le PDF mensuel n’a pas pu être téléchargé.'));
    } finally {
      monthlyLoadingRef.current = false;
      setMonthlyLoading(false);
    }
  };

  const runMonthlyMany = async (generationId: number) => {
    if (monthlyLoadingRef.current || batchLoadingRef.current) return;
    monthlyLoadingRef.current = true;
    batchLoadingRef.current = true;
    setMonthlyLoading(true);
    setBatchLoading(true);
    setMonthlyError(null);
    try {
      const blob = await downloadMonthlyBulletinsPdfBatch(generationId);
      await assertPdfBlob(blob);
      downloadBlob(blob, `bulletins-mensuels-generation-${generationId}.pdf`);
    } catch (error) {
      setMonthlyError(downloadErrorMessage(error, 'Le téléchargement collectif mensuel a échoué.'));
    } finally {
      monthlyLoadingRef.current = false;
      batchLoadingRef.current = false;
      setMonthlyLoading(false);
      setBatchLoading(false);
    }
  };

  return {
    batchLoading,
    monthlyLoading,
    monthlyError,
    setMonthlyError,
    isDownloading: (id: number) => downloadingIds.has(id),
    error,
    setError,
    run,
    runMany,
    runMonthly,
    runMonthlyMany,
    runOfficial,
    runOfficialMany,
  };
}
