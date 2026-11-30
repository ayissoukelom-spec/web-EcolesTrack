import { describe, expect, it } from 'vitest';
import { assertOfficialPdfBlob, assertPdfBlob } from './downloadBlob.ts';

describe('assertPdfBlob', () => {
  it('accepts a PDF signature and a parameterized PDF media type', async () => {
    await expect(
      assertPdfBlob(new Blob(['%PDF-1.7'], { type: 'Application/PDF; charset=binary' })),
    ).resolves.toBeUndefined();
  });

  it('rejects invalid signatures and non-PDF media types', async () => {
    await expect(
      assertPdfBlob(new Blob(['not a PDF'], { type: 'application/pdf' })),
    ).rejects.toThrow('Le serveur n’a pas renvoyé un document PDF.');
    await expect(
      assertPdfBlob(new Blob(['%PDF-1.7'], { type: 'application/octet-stream' })),
    ).rejects.toThrow('Le serveur n’a pas renvoyé un document PDF.');
  });
});

describe('assertOfficialPdfBlob', () => {
  it('accepts a PDF signature and a parameterized PDF media type', async () => {
    await expect(
      assertOfficialPdfBlob(new Blob(['%PDF-1.7'], { type: 'Application/PDF; charset=binary' })),
    ).resolves.toBeUndefined();
  });

  it('rejects a response with a PDF media type but a non-PDF body', async () => {
    await expect(
      assertOfficialPdfBlob(new Blob(['not a PDF'], { type: 'application/pdf' })),
    ).rejects.toThrow('Le serveur n’a pas renvoyé un document PDF officiel.');
  });

  it('rejects a PDF body served with a non-PDF media type', async () => {
    await expect(
      assertOfficialPdfBlob(new Blob(['%PDF-1.7'], { type: 'application/octet-stream' })),
    ).rejects.toThrow('Le serveur n’a pas renvoyé un document PDF officiel.');
  });
});
