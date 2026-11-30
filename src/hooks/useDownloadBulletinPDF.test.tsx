import { act, renderHook } from '@testing-library/react';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  downloadBulletinPdf,
  downloadBulletinsPdfBatch,
  downloadMonthlyBulletinPdf,
  downloadMonthlyBulletinsPdfBatch,
  downloadOfficialBulletinPdf,
  downloadOfficialBulletinsPdfBatch,
  type OfficialBulletinIssuanceDownloadReference,
} from '../lib/api.ts';
import * as downloadBlobModule from '../lib/downloadBlob.ts';
import { useDownloadBulletinPDF } from './useDownloadBulletinPDF';

vi.mock('../lib/api.ts', () => ({
  downloadBulletinPdf: vi.fn(),
  downloadBulletinsPdfBatch: vi.fn(),
  downloadMonthlyBulletinPdf: vi.fn(),
  downloadMonthlyBulletinsPdfBatch: vi.fn(),
  downloadOfficialBulletinPdf: vi.fn(),
  downloadOfficialBulletinsPdfBatch: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.clearAllMocks();
});

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

describe('useDownloadBulletinPDF', () => {
  it('downloads a valid monthly PDF without showing an error and rejects an invalid response', async () => {
    const downloadBlobSpy = vi.spyOn(downloadBlobModule, 'downloadBlob').mockImplementation(() => {});
    vi.mocked(downloadMonthlyBulletinPdf)
      .mockResolvedValueOnce(new Blob(['%PDF-1.7\n'], { type: 'application/pdf' }))
      .mockResolvedValueOnce(new Blob(['not a PDF'], { type: 'application/pdf' }));
    const { result } = renderHook(() => useDownloadBulletinPDF());

    await act(async () => {
      await result.current.runMonthly('monthly-id');
    });

    expect(downloadBlobSpy).toHaveBeenCalledOnce();
    expect(downloadBlobSpy).toHaveBeenCalledWith(
      expect.any(Blob),
      'bulletin-mensuel-monthly-id.pdf',
    );
    expect(result.current.monthlyError).toBeNull();

    await act(async () => {
      await result.current.runMonthly('invalid-monthly-id');
    });

    expect(downloadMonthlyBulletinPdf).toHaveBeenCalledTimes(2);
    expect(downloadBlobSpy).toHaveBeenCalledOnce();
    expect(result.current.monthlyError).toBe('Le serveur n’a pas renvoyé un document PDF.');
  });

  it('clears a previous monthly error on success and prevents duplicate downloads', async () => {
    const downloadBlobSpy = vi.spyOn(downloadBlobModule, 'downloadBlob').mockImplementation(() => {});
    const pending = deferred<Blob>();
    vi.mocked(downloadMonthlyBulletinPdf)
      .mockResolvedValueOnce(new Blob(['invalid'], { type: 'application/pdf' }))
      .mockReturnValueOnce(pending.promise);
    const { result } = renderHook(() => useDownloadBulletinPDF());

    await act(async () => {
      await result.current.runMonthly('monthly-id');
    });
    expect(result.current.monthlyError).not.toBeNull();

    act(() => {
      void result.current.runMonthly('monthly-id');
      void result.current.runMonthly('monthly-id');
    });
    expect(downloadMonthlyBulletinPdf).toHaveBeenCalledTimes(2);
    expect(result.current.monthlyLoading).toBe(true);

    await act(async () => {
      pending.resolve(new Blob(['%PDF-1.7\n'], { type: 'application/pdf' }));
      await pending.promise;
    });

    expect(downloadBlobSpy).toHaveBeenCalledOnce();
    expect(result.current.monthlyError).toBeNull();
    expect(result.current.monthlyLoading).toBe(false);
  });

  it('validates and downloads one collective monthly PDF for the generation', async () => {
    const downloadBlobSpy = vi.spyOn(downloadBlobModule, 'downloadBlob').mockImplementation(() => {});
    const pending = deferred<Blob>();
    vi.mocked(downloadMonthlyBulletinsPdfBatch).mockReturnValue(pending.promise);
    const { result } = renderHook(() => useDownloadBulletinPDF());

    act(() => {
      void result.current.runMonthlyMany(42);
      void result.current.runMonthlyMany(42);
    });
    expect(downloadMonthlyBulletinsPdfBatch).toHaveBeenCalledOnce();
    expect(result.current.batchLoading).toBe(true);

    await act(async () => {
      pending.resolve(new Blob(['%PDF-1.7\n'], { type: 'application/pdf' }));
      await pending.promise;
    });

    expect(downloadMonthlyBulletinsPdfBatch).toHaveBeenCalledOnce();
    expect(downloadMonthlyBulletinsPdfBatch).toHaveBeenCalledWith(42);
    expect(downloadBlobSpy).toHaveBeenCalledOnce();
    expect(downloadBlobSpy).toHaveBeenCalledWith(
      expect.any(Blob),
      'bulletins-mensuels-generation-42.pdf',
    );
    expect(result.current.monthlyError).toBeNull();
    expect(result.current.batchLoading).toBe(false);
    expect(downloadBlobSpy).toHaveBeenCalledOnce();
  });

  it('preserves classic individual downloads without applying the monthly PDF validator', async () => {
    const downloadBlobSpy = vi.spyOn(downloadBlobModule, 'downloadBlob').mockImplementation(() => {});
    vi.mocked(downloadBulletinPdf).mockResolvedValue(new Blob(['legacy PDF response']));
    const { result } = renderHook(() => useDownloadBulletinPDF());

    await act(async () => {
      await result.current.run(12);
    });

    expect(downloadBulletinPdf).toHaveBeenCalledWith(12);
    expect(downloadBlobSpy).toHaveBeenCalledOnce();
    expect(result.current.error).toBeNull();
  });

  it('sends every distinct class issuance to the server and downloads its single merged PDF', async () => {
    const downloadBlobSpy = vi.spyOn(downloadBlobModule, 'downloadBlob').mockImplementation(() => {});
    const references = Array.from({ length: 13 }, (_, index): OfficialBulletinIssuanceDownloadReference => ({
      schoolId: 2,
      officialBulletinId: 100 + index,
      versionId: 200 + index,
      issuanceId: 300 + index,
      idempotencyKey: `class-issuance-${index}`,
      copyKind: 'duplicate',
      copyNumber: 2,
    }));
    const merged = await PDFDocument.create();
    references.forEach((_, index) => merged.addPage([300 + index, 500 + index]));
    const serverPdfBlob = new Blob([await merged.save()], { type: 'application/pdf' });
    vi.mocked(downloadOfficialBulletinsPdfBatch).mockResolvedValue(serverPdfBlob);
    const { result } = renderHook(() => useDownloadBulletinPDF());

    await act(async () => {
      await result.current.runOfficialMany(references);
    });

    expect(downloadOfficialBulletinsPdfBatch).toHaveBeenCalledTimes(1);
    expect(downloadOfficialBulletinsPdfBatch).toHaveBeenCalledWith(references);
    expect(downloadBlobSpy).toHaveBeenCalledTimes(1);
    const downloadedBlob = downloadBlobSpy.mock.calls[0][0];
    const downloaded = await PDFDocument.load(await downloadedBlob.arrayBuffer());
    expect(downloaded.getPageCount()).toBe(13);
    expect(downloaded.getPages().map((page) => page.getWidth()))
      .toEqual(references.map((_, index) => 300 + index));
  });

  it('does not download when the server cannot assemble the complete official batch', async () => {
    const downloadBlobSpy = vi.spyOn(downloadBlobModule, 'downloadBlob').mockImplementation(() => {});
    const references = [1, 2, 3].map((id): OfficialBulletinIssuanceDownloadReference => ({
      schoolId: 2,
      officialBulletinId: 100 + id,
      versionId: 200 + id,
      issuanceId: 300 + id,
      idempotencyKey: `class-issuance-${id}`,
      copyKind: 'duplicate',
      copyNumber: 2,
    }));
    vi.mocked(downloadOfficialBulletinsPdfBatch)
      .mockRejectedValueOnce(new Error('Official PDF batch incomplete'));
    const { result } = renderHook(() => useDownloadBulletinPDF());

    await act(async () => {
      await result.current.runOfficialMany(references);
    });

    expect(downloadBlobSpy).not.toHaveBeenCalled();
    expect(result.current.error).toBe('Official PDF batch incomplete');
  });

  it('tracks individual downloads independently and ignores a duplicate click', async () => {
    const first = deferred<Blob>();
    const second = deferred<Blob>();
    vi.mocked(downloadBulletinPdf)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useDownloadBulletinPDF());

    act(() => {
      void result.current.run(10);
      void result.current.run(10);
      void result.current.run(11);
    });

    expect(downloadBulletinPdf).toHaveBeenCalledTimes(2);
    expect(result.current.isDownloading(10)).toBe(true);
    expect(result.current.isDownloading(11)).toBe(true);

    await act(async () => {
      first.resolve(new Blob());
      await first.promise;
    });
    expect(result.current.isDownloading(10)).toBe(false);
    expect(result.current.isDownloading(11)).toBe(true);

    await act(async () => {
      second.resolve(new Blob());
      await second.promise;
    });
    expect(result.current.isDownloading(11)).toBe(false);
  });

  it('resets the individual and batch states after completion or failure', async () => {
    const failed = deferred<Blob>();
    vi.mocked(downloadBulletinPdf).mockReturnValueOnce(failed.promise);
    vi.mocked(downloadBulletinsPdfBatch).mockResolvedValue(new Blob());
    const { result } = renderHook(() => useDownloadBulletinPDF());

    act(() => {
      void result.current.run(10);
    });
    expect(result.current.isDownloading(10)).toBe(true);
    await act(async () => {
      failed.reject(new Error('Download failed'));
      await failed.promise.catch(() => undefined);
    });
    expect(result.current.isDownloading(10)).toBe(false);
    expect(result.current.error).toBe('Download failed');

    await act(async () => {
      await result.current.runMany([10, 11]);
    });
    expect(downloadBulletinsPdfBatch).toHaveBeenCalledWith([10, 11]);
    expect(result.current.batchLoading).toBe(false);
  });

  it('keeps individual and collective PDF links available until delayed cleanup', async () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn()
      .mockReturnValueOnce('blob:official-individual')
      .mockReturnValueOnce('blob:official-batch')
      .mockReturnValueOnce('blob:legacy-batch');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
    const clicks: Array<{ download: string; href: string; connected: boolean }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicks.push({
        download: this.download,
        href: this.href,
        connected: this.isConnected,
      });
    });

    const pdf = await PDFDocument.create();
    pdf.addPage();
    const officialPdf = new Blob([await pdf.save()], { type: 'application/pdf' });
    vi.mocked(downloadOfficialBulletinPdf).mockResolvedValue(officialPdf);
    vi.mocked(downloadOfficialBulletinsPdfBatch).mockResolvedValue(officialPdf);
    vi.mocked(downloadBulletinsPdfBatch).mockResolvedValue(new Blob(
      ['%PDF-1.7'],
      { type: 'application/pdf' },
    ));

    const reference: OfficialBulletinIssuanceDownloadReference = {
      schoolId: 2,
      officialBulletinId: 17,
      versionId: 17,
      issuanceId: 1,
      idempotencyKey: 'test-idempotency-key',
      copyKind: 'first',
      copyNumber: 1,
    };
    const { result } = renderHook(() => useDownloadBulletinPDF());

    await act(async () => {
      await result.current.runOfficial(reference);
    });
    expect(clicks[0]).toMatchObject({
      download: 'bulletin-official-17-1.pdf',
      href: 'blob:official-individual',
      connected: true,
    });
    expect(revokeObjectURL).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:official-individual');
    expect(document.querySelector('a[download="bulletin-official-17-1.pdf"]')).toBeNull();

    await act(async () => {
      await result.current.runOfficialMany([reference]);
    });
    expect(clicks[1]).toMatchObject({
      href: 'blob:official-batch',
      connected: true,
    });
    expect(clicks[1].download).toMatch(/^bulletins-officiels-\d+\.pdf$/);

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await result.current.runMany([10, 11]);
    });
    expect(downloadBulletinsPdfBatch).toHaveBeenCalledWith([10, 11]);
    expect(clicks[2]).toMatchObject({
      href: 'blob:legacy-batch',
      connected: true,
    });
    expect(clicks[2].download).toMatch(/^bulletins-batch-\d+\.pdf$/);
    expect(revokeObjectURL).not.toHaveBeenCalledWith('blob:legacy-batch');

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:official-batch');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:legacy-batch');
  });
});
