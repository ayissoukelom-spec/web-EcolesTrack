import { createHash } from 'node:crypto';
import { toBuffer as encodeQrToPngBuffer } from 'qrcode';
import {
  createOfficialBulletinPdfFromSnapshotV1,
} from './bulletinPdfApi.ts';
import {
  verifyOfficialBulletinSnapshotRenderAssetsV1,
} from './officialBulletinSnapshotProducer.ts';
import type {
  OfficialBulletinSnapshotRenderAssetsV1,
} from './officialBulletinSnapshotProducer.ts';
import {
  validateOfficialBulletinRenderTemplateV1,
  validateOfficialBulletinSnapshotV1,
} from './officialBulletinSnapshotV1.ts';
import type { OfficialBulletinSnapshotV1 } from './officialBulletinSnapshotV1.ts';

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export type OfficialBulletinPdfCopyKind = 'first' | 'duplicate';

export interface OfficialBulletinPdfRendererInput {
  readonly snapshot: unknown;
  readonly renderAssets: OfficialBulletinSnapshotRenderAssetsV1;
  readonly copyKind: OfficialBulletinPdfCopyKind;
  readonly verificationToken: string;
  readonly verificationUrl: string;
  readonly verificationOrigin: string;
  readonly officialBulletinId: number;
  readonly officialNumber: string;
  readonly versionId: number;
  readonly versionNumber: number;
  readonly copyNumber: number;
  readonly copyLabel: 'DUPLICATA' | null;
  readonly qrPngBytes: Uint8Array;
  readonly qrPngSha256: string;
}

export interface OfficialBulletinPdfRenderRequest {
  readonly officialBulletinId: number;
  readonly officialNumber: string;
  readonly versionId: number;
  readonly versionNumber: number;
  readonly copyKind: 'first' | 'duplicate';
  readonly copyNumber: number;
  readonly copyLabel: 'DUPLICATA' | null;
  readonly verificationToken: string;
}

export interface OfficialBulletinPdfRendererFactoryDependencies {
  readonly snapshot: unknown;
  readonly renderAssets: OfficialBulletinSnapshotRenderAssetsV1;
  readonly verificationOrigin?: string;
  readonly buildVerificationUrl?: (verificationToken: string) => string;
  readonly verificationPath?: string;
}

export interface OfficialBulletinPdfQrPlaceholder {
  readonly pageNumber: 1;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface OfficialBulletinPdfRendererResult {
  readonly pdfBytes: Uint8Array;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly qrPlaceholder: OfficialBulletinPdfQrPlaceholder;
}

export type OfficialBulletinPdfRendererErrorCode =
  | 'INVALID_SNAPSHOT'
  | 'RESOURCE_MISMATCH'
  | 'INVALID_TEMPLATE'
  | 'INVALID_LOGO'
  | 'FONT_EMBEDDING_UNAVAILABLE'
  | 'PDF_RENDER_FAILED';

export class OfficialBulletinPdfRendererError extends Error {
  constructor(
    readonly code: OfficialBulletinPdfRendererErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OfficialBulletinPdfRendererError';
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function resolveOfficialBulletinVerificationOrigin(
  environment: Record<string, string | undefined> = process.env,
): string | null {
  const raw = String(environment.OFFICIAL_BULLETIN_VERIFICATION_ORIGIN ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== 'https:'
      || url.username
      || url.password
      || url.hash
      || url.pathname !== '/'
      || url.search
    ) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function buildOfficialBulletinVerificationUrl(
  verificationOrigin: string,
  verificationToken: string,
  verificationPath = '/verify-official-bulletin',
): string {
  if (!TOKEN_PATTERN.test(verificationToken)) {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The official verification token format is invalid.',
    );
  }
  let origin: URL;
  try {
    origin = new URL(verificationOrigin);
  } catch {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The official verification origin is malformed.',
    );
  }
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.hash) {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The official verification origin must be credential-free HTTPS.',
    );
  }
  if (!verificationPath.startsWith('/') || verificationPath.includes('?') || verificationPath.includes('#')) {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The official verification path must be a path only.',
    );
  }
  const url = new URL(verificationPath, origin);
  url.searchParams.set('token', verificationToken);
  return url.toString();
}

export async function encodeOfficialBulletinQrPng(
  verificationUrl: string,
): Promise<Uint8Array> {
  let url: URL;
  try {
    url = new URL(verificationUrl);
  } catch {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The official verification URL is malformed.',
    );
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The official verification URL must be HTTPS without credentials or fragments.',
    );
  }
  const png = await encodeQrToPngBuffer(url.toString(), {
    type: 'png',
    errorCorrectionLevel: 'M',
    margin: 4,
    width: 272,
  });
  if (!Buffer.isBuffer(png) || png.byteLength === 0) {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The QR encoder did not return PNG bytes.',
    );
  }
  if (!PNG_SIGNATURE.every((byte, index) => png[index] === byte)) {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The QR encoder did not return a valid PNG signature.',
    );
  }
  return new Uint8Array(png);
}

function assertCopyKind(value: unknown): asserts value is OfficialBulletinPdfCopyKind {
  if (value !== 'first' && value !== 'duplicate') {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'copyKind must be first or duplicate.',
    );
  }
}

function validateOfficialQrInput(input: OfficialBulletinPdfRendererInput): void {
  if (typeof input.verificationToken !== 'string' || !TOKEN_PATTERN.test(input.verificationToken)) {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The official verification token must be a valid server-provided token.',
    );
  }
  if (typeof input.officialNumber !== 'string' || input.officialNumber.trim() === '') {
    throw new OfficialBulletinPdfRendererError('PDF_RENDER_FAILED', 'The registry official number is required.');
  }
  if (!Number.isSafeInteger(input.officialBulletinId) || input.officialBulletinId <= 0) {
    throw new OfficialBulletinPdfRendererError('PDF_RENDER_FAILED', 'The registry official bulletin ID is required.');
  }
  if (!Number.isSafeInteger(input.versionId) || input.versionId <= 0) {
    throw new OfficialBulletinPdfRendererError('PDF_RENDER_FAILED', 'The registry version ID is required.');
  }
  if (!Number.isSafeInteger(input.versionNumber) || input.versionNumber < 1) {
    throw new OfficialBulletinPdfRendererError('PDF_RENDER_FAILED', 'The registry version number is required.');
  }
  if (!Number.isSafeInteger(input.copyNumber) || input.copyNumber < 1) {
    throw new OfficialBulletinPdfRendererError('PDF_RENDER_FAILED', 'The registry copy number is required.');
  }
  if (
    (input.copyKind === 'first' && (input.copyNumber !== 1 || input.copyLabel !== null))
    || (input.copyKind === 'duplicate' && (input.copyNumber <= 1 || input.copyLabel !== 'DUPLICATA'))
  ) {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The copy kind, copy number, and copy label are inconsistent.',
    );
  }
  if (!(input.qrPngBytes instanceof Uint8Array) || input.qrPngBytes.byteLength === 0) {
    throw new OfficialBulletinPdfRendererError('PDF_RENDER_FAILED', 'A real QR PNG is required.');
  }
  if (!PNG_SIGNATURE.every((byte, index) => input.qrPngBytes[index] === byte)) {
    throw new OfficialBulletinPdfRendererError('PDF_RENDER_FAILED', 'The official QR payload is not a PNG image.');
  }
  if (!SHA256_PATTERN.test(input.qrPngSha256) || sha256(input.qrPngBytes) !== input.qrPngSha256) {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The QR PNG bytes do not match the server-provided SHA-256.',
    );
  }

  let url: URL;
  let origin: URL;
  try {
    url = new URL(input.verificationUrl);
    origin = new URL(input.verificationOrigin);
  } catch {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The official QR URL or verification origin is malformed.',
    );
  }
  if (
    url.protocol !== 'https:'
    || origin.protocol !== 'https:'
    || url.origin !== origin.origin
    || url.username
    || url.password
    || url.hash
    || origin.username
    || origin.password
    || origin.hash
  ) {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The official QR URL must use the configured credential-free HTTPS origin.',
    );
  }
  const tokens = url.searchParams.getAll('token');
  if (tokens.length !== 1 || tokens[0] !== input.verificationToken) {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The official QR URL does not contain exactly the server-provided verification token.',
    );
  }
}

export async function renderOfficialBulletinPdfV1(
  input: OfficialBulletinPdfRendererInput,
): Promise<OfficialBulletinPdfRendererResult> {
  if (!input || typeof input !== 'object') {
    throw new OfficialBulletinPdfRendererError('PDF_RENDER_FAILED', 'Renderer input is required.');
  }
  assertCopyKind(input.copyKind);
  validateOfficialQrInput(input);

  let snapshot: OfficialBulletinSnapshotV1;
  try {
    snapshot = validateOfficialBulletinSnapshotV1(input.snapshot);
  } catch (error) {
    throw new OfficialBulletinPdfRendererError(
      'INVALID_SNAPSHOT',
      `The official snapshot is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let resourcesMatch: boolean;
  try {
    resourcesMatch = verifyOfficialBulletinSnapshotRenderAssetsV1(snapshot, input.renderAssets);
  } catch (error) {
    throw new OfficialBulletinPdfRendererError(
      'RESOURCE_MISMATCH',
      `The supplied render resources are invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!resourcesMatch) {
    throw new OfficialBulletinPdfRendererError(
      'RESOURCE_MISMATCH',
      'The supplied template, font, or logo bytes do not match the signed snapshot references.',
    );
  }

  try {
    validateOfficialBulletinRenderTemplateV1(input.renderAssets.template.bytes);
  } catch (error) {
    throw new OfficialBulletinPdfRendererError(
      'INVALID_TEMPLATE',
      `The verified render template is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const creationDate = new Date(snapshot.pdf.generatedAt);
  if (
    !Number.isFinite(creationDate.getTime())
    || creationDate.toISOString() !== snapshot.pdf.generatedAt
  ) {
    throw new OfficialBulletinPdfRendererError(
      'INVALID_SNAPSHOT',
      'The frozen PDF generation date must be a canonical UTC timestamp.',
    );
  }

  let pdfBytes: Uint8Array;
  try {
    pdfBytes = await createOfficialBulletinPdfFromSnapshotV1({
      snapshot,
      renderAssets: input.renderAssets,
      qrPngBytes: input.qrPngBytes,
      officialNumber: input.officialNumber,
      copyLabel: input.copyLabel,
    });
  } catch (error) {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      `The historic bulletin renderer could not render the official snapshot: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const digest = sha256(pdfBytes);
  if (!SHA256_PATTERN.test(digest)) {
    throw new OfficialBulletinPdfRendererError(
      'PDF_RENDER_FAILED',
      'The generated PDF hash could not be represented as SHA-256.',
    );
  }
  return {
    pdfBytes,
    sha256: digest,
    sizeBytes: pdfBytes.byteLength,
    qrPlaceholder: { pageNumber: 1, x: 16, y: 2, width: 40, height: 40 },
  };
}

export function createOfficialBulletinPdfRenderCallback(
  dependencies: OfficialBulletinPdfRendererFactoryDependencies,
): (request: OfficialBulletinPdfRenderRequest) => Promise<Uint8Array> {
  return async (request) => {
    if (!request || typeof request.verificationToken !== 'string' || request.verificationToken.trim() === '') {
      throw new OfficialBulletinPdfRendererError(
        'PDF_RENDER_FAILED',
        'The server emission service must provide a verification token for the official QR.',
      );
    }
    if (
      !Number.isSafeInteger(request.officialBulletinId)
      || request.officialBulletinId <= 0
      || !Number.isSafeInteger(request.versionId)
      || request.versionId <= 0
      || !Number.isSafeInteger(request.versionNumber)
      || request.versionNumber <= 0
      || typeof request.officialNumber !== 'string'
      || request.officialNumber.trim() === ''
    ) {
      throw new OfficialBulletinPdfRendererError(
        'PDF_RENDER_FAILED',
        'The renderer requires official bulletin and version identifiers from the registry.',
      );
    }
    const verificationOrigin = dependencies.verificationOrigin
      ?? resolveOfficialBulletinVerificationOrigin();
    if (!verificationOrigin) {
      throw new OfficialBulletinPdfRendererError(
        'PDF_RENDER_FAILED',
        'The server must configure OFFICIAL_BULLETIN_VERIFICATION_ORIGIN.',
      );
    }
    let origin: URL;
    try {
      origin = new URL(verificationOrigin);
    } catch {
      throw new OfficialBulletinPdfRendererError('PDF_RENDER_FAILED', 'The server verification origin is malformed.');
    }
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.hash) {
      throw new OfficialBulletinPdfRendererError(
        'PDF_RENDER_FAILED',
        'The server verification origin must be a credential-free HTTPS origin.',
      );
    }
    const verificationUrl = dependencies.buildVerificationUrl
      ? dependencies.buildVerificationUrl(request.verificationToken)
      : buildOfficialBulletinVerificationUrl(
        verificationOrigin,
        request.verificationToken,
        dependencies.verificationPath,
      );
    let url: URL;
    try {
      url = new URL(verificationUrl);
    } catch {
      throw new OfficialBulletinPdfRendererError('PDF_RENDER_FAILED', 'The server verification URL is malformed.');
    }
    if (
      url.origin !== origin.origin
      || url.protocol !== 'https:'
      || url.username
      || url.password
      || url.hash
    ) {
      throw new OfficialBulletinPdfRendererError(
        'PDF_RENDER_FAILED',
        'The server verification URL must use the configured official HTTPS origin.',
      );
    }
    const qrPngBytes = await encodeOfficialBulletinQrPng(verificationUrl);
    if (!(qrPngBytes instanceof Uint8Array) || qrPngBytes.byteLength === 0) {
      throw new OfficialBulletinPdfRendererError(
        'PDF_RENDER_FAILED',
        'The server QR encoder did not return a valid PNG.',
      );
    }
    return (await renderOfficialBulletinPdfV1({
      snapshot: dependencies.snapshot,
      renderAssets: dependencies.renderAssets,
      copyKind: request.copyKind,
      copyNumber: request.copyNumber,
      copyLabel: request.copyLabel,
      verificationToken: request.verificationToken,
      verificationUrl,
      verificationOrigin,
      officialBulletinId: request.officialBulletinId,
      officialNumber: request.officialNumber,
      versionId: request.versionId,
      versionNumber: request.versionNumber,
      qrPngBytes,
      qrPngSha256: sha256(qrPngBytes),
    })).pdfBytes;
  };
}
