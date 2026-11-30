const DOWNLOAD_LINK_CLEANUP_DELAY_MS = 1000;

export async function assertOfficialPdfBlob(blob: Blob): Promise<void> {
  const mediaType = blob.type.split(';', 1)[0].trim().toLowerCase();
  const signature = await blob.slice(0, 5).text();
  if (mediaType !== 'application/pdf' || signature !== '%PDF-') {
    throw new Error('Le serveur n’a pas renvoyé un document PDF officiel.');
  }
}

export async function assertPdfBlob(blob: Blob): Promise<void> {
  const mediaType = blob.type.split(';', 1)[0].trim().toLowerCase();
  const signature = await blob.slice(0, 5).text();
  if (mediaType !== 'application/pdf' || signature !== '%PDF-') {
    throw new Error('Le serveur n’a pas renvoyé un document PDF.');
  }
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    window.setTimeout(() => {
      anchor.remove();
      URL.revokeObjectURL(url);
    }, DOWNLOAD_LINK_CLEANUP_DELAY_MS);
  }
}
