import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { BulletinPdfData, BulletinPdfLine } from './bulletinPdfApi.ts';
import type { VerifiedAccessContext } from '../server/verifiedAccessContext.ts';
import {
  OfficialBulletinFoundationError,
  createOfficialBulletinExactDecimal,
} from './officialBulletinFoundation.ts';
import type { OfficialBulletinExactDecimal } from './officialBulletinFoundation.ts';
import {
  OFFICIAL_BULLETIN_SNAPSHOT_SCHEMA_VERSION,
  assertOfficialBulletinSnapshotV1Identity,
  validateOfficialBulletinRenderTemplateV1,
} from './officialBulletinSnapshotV1.ts';
import type {
  OfficialBulletinSnapshotV1,
  OfficialBulletinSnapshotV1Identity,
  OfficialBulletinSnapshotV1Line,
  OfficialBulletinSnapshotV1PdfData,
  OfficialBulletinSnapshotV1RenderResources,
  OfficialBulletinSnapshotV1ResourceReference,
  OfficialBulletinSnapshotV1School,
  OfficialBulletinSnapshotV1SubjectGroup,
} from './officialBulletinSnapshotV1.ts';

const DECIMAL_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isByteArray(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array || Buffer.isBuffer(value);
}

export interface OfficialBulletinSnapshotProducerIdentity extends OfficialBulletinSnapshotV1Identity {
  readonly sourceBulletinId: number;
}

export interface OfficialBulletinServerSchoolProvenance {
  readonly authenticatedUserId: number;
  readonly accessContext: VerifiedAccessContext;
  readonly schoolId: number;
  readonly simulated?: boolean;
}

export interface OfficialBulletinSnapshotRenderResourceInput {
  readonly templateBytes: Uint8Array;
  readonly fonts: {
    readonly regular: Uint8Array;
    readonly bold: Uint8Array;
    readonly boldItalic: Uint8Array;
  };
  readonly logo?: {
    readonly sourcePath: string;
    readonly bytes: Uint8Array;
  } | null;
}

export interface OfficialBulletinSnapshotProducerInput {
  readonly pdfData: BulletinPdfData;
  readonly identity: OfficialBulletinSnapshotProducerIdentity;
  readonly provenance: OfficialBulletinServerSchoolProvenance;
  readonly renderResources: OfficialBulletinSnapshotRenderResourceInput;
}

export function bindOfficialBulletinPdfDataToRenderResources(
  pdfData: BulletinPdfData,
  renderResources: Pick<OfficialBulletinSnapshotRenderResourceInput, 'logo'>,
): BulletinPdfData {
  const school = pdfData.school ?? { name: pdfData.schoolName };
  return {
    ...pdfData,
    school: {
      ...school,
      logoPath: renderResources.logo?.sourcePath ?? null,
    },
  };
}

export interface OfficialBulletinSnapshotRenderAssetBytesV1 extends OfficialBulletinSnapshotV1ResourceReference {
  readonly bytes: Uint8Array;
}

export interface OfficialBulletinSnapshotLogoAssetV1 extends OfficialBulletinSnapshotRenderAssetBytesV1 {
  readonly sourcePath: string;
  readonly mediaType: 'image/png' | 'image/jpeg';
}

export interface OfficialBulletinSnapshotRenderAssetsV1 {
  readonly template: OfficialBulletinSnapshotRenderAssetBytesV1;
  readonly fonts: {
    readonly regular: OfficialBulletinSnapshotRenderAssetBytesV1;
    readonly bold: OfficialBulletinSnapshotRenderAssetBytesV1;
    readonly boldItalic: OfficialBulletinSnapshotRenderAssetBytesV1;
  };
  readonly logo: OfficialBulletinSnapshotLogoAssetV1 | null;
}

export interface OfficialBulletinSnapshotProducerResult {
  readonly snapshot: OfficialBulletinSnapshotV1;
  readonly renderAssets: OfficialBulletinSnapshotRenderAssetsV1;
}

export type OfficialBulletinSnapshotProducerErrorCode =
  | 'IDENTITY_MISMATCH'
  | 'INVALID_PROVENANCE'
  | 'INVALID_PDF_VALUE'
  | 'INCONSISTENT_PDF_LINES'
  | 'MISSING_PDF_SUBJECT_GROUPS'
  | 'MISSING_LOGO_BYTES'
  | 'UNEXPECTED_LOGO_BYTES'
  | 'INVALID_LOGO_BYTES'
  | 'MISSING_RENDER_RESOURCE'
  | 'INVALID_RENDER_RESOURCE';

export class OfficialBulletinSnapshotProducerError extends Error {
  constructor(
    readonly code: OfficialBulletinSnapshotProducerErrorCode,
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
    this.name = 'OfficialBulletinSnapshotProducerError';
  }
}

function invalid(
  path: string,
  message: string,
  code: OfficialBulletinSnapshotProducerErrorCode = 'INVALID_PDF_VALUE',
): never {
  throw new OfficialBulletinSnapshotProducerError(code, path, message);
}

function decimalFromString(value: string, path: string): OfficialBulletinExactDecimal {
  if (!DECIMAL_PATTERN.test(value)) {
    return invalid(path, 'cannot be represented as a plain exact decimal');
  }
  try {
    return createOfficialBulletinExactDecimal(value);
  } catch (error) {
    if (error instanceof OfficialBulletinFoundationError) {
      return invalid(path, 'is outside the supported exact decimal format');
    }
    throw error;
  }
}

function fixedDisplayDecimal(value: number | null | undefined, path: string): OfficialBulletinExactDecimal | null {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return invalid(path, 'must be a finite number to match PDF formatting');
  }
  return decimalFromString(value.toFixed(2), path);
}

function requiredFixedDisplayDecimal(value: number | null, path: string): OfficialBulletinExactDecimal {
  if (value == null) return invalid(path, 'is missing and cannot be fixed in an official snapshot');
  const result = fixedDisplayDecimal(value, path);
  if (result === null) return invalid(path, 'is missing and cannot be fixed in an official snapshot');
  return result;
}

function rawDisplayDecimal(value: number | null | undefined, path: string): OfficialBulletinExactDecimal | null {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return invalid(path, 'must be finite to match the PDF coefficient display');
  }
  return decimalFromString(String(value), path);
}

function variableDisplayDecimal(value: number | null | undefined, path: string): OfficialBulletinExactDecimal | null {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return invalid(path, 'must be finite to match the PDF average-table formatter');
  }
  const formatted = Number.isInteger(value)
    ? String(value)
    : value.toFixed(2).replace('.', ',').replace(/,?0+$/, '');
  return decimalFromString(formatted.replace(',', '.'), path);
}

function safeNumber(value: number, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return invalid(path, 'must be finite');
  }
  return value;
}

function rankLabel(value: number | null | undefined, path: string): string {
  if (value == null) return '-';
  if (!Number.isSafeInteger(value) || value <= 0) {
    return invalid(path, 'must be a positive safe integer to match the PDF rank formatter');
  }
  return `${value}${value === 1 ? 'er' : 'ème'}`;
}

function toSnapshotLine(line: BulletinPdfLine, path: string): OfficialBulletinSnapshotV1Line {
  return {
    id: line.id,
    bulletinId: line.bulletinId,
    subjectId: line.subjectId ?? null,
    subjectName: line.subjectName,
    subjectCode: line.subjectCode ?? null,
    subjectTypeId: line.subjectTypeId ?? null,
    subjectTypeName: line.subjectTypeName ?? null,
    sortOrder: line.sortOrder ?? null,
    coefficient: rawDisplayDecimal(line.coefficient, `${path}.coefficient`),
    average: fixedDisplayDecimal(line.average, `${path}.average`),
    // Match the PDF formula using the original value, never the rounded snapshot average.
    noteCoefficient: line.average == null || line.coefficient == null
      ? null
      : fixedDisplayDecimal(
        Number.parseFloat(String(safeNumber(line.average, `${path}.average`)))
          * safeNumber(line.coefficient, `${path}.coefficient`),
        `${path}.noteCoefficient`,
      ),
    teacherName: line.teacherName ?? null,
    teacherLastName: line.teacherLastName ?? null,
    teacherFirstNames: line.teacherFirstNames ?? null,
    interrogation: fixedDisplayDecimal(line.interrogation, `${path}.interrogation`),
    devoir: fixedDisplayDecimal(line.devoir, `${path}.devoir`),
    composition: fixedDisplayDecimal(line.composition, `${path}.composition`),
    classAverage: fixedDisplayDecimal(line.classAverage, `${path}.classAverage`),
    teacherComment: line.teacherComment ?? null,
    rank: line.rank ?? null,
    rankLabel: rankLabel(line.rank, `${path}.rank`),
  };
}

function orderSubjectGroups(
  groups: NonNullable<BulletinPdfData['subjectGroups']>,
): NonNullable<BulletinPdfData['subjectGroups']> {
  return [...groups].sort((a, b) => {
    if (a.subjectTypeId == null) return 1;
    if (b.subjectTypeId == null) return -1;
    return a.sortOrder - b.sortOrder || a.subjectTypeId - b.subjectTypeId;
  });
}

function createSnapshotGroups(
  data: BulletinPdfData,
): readonly OfficialBulletinSnapshotV1SubjectGroup[] {
  if (data.subjectGroups === undefined) {
    if (data.lines.length > 0) {
      return invalid(
        '$.pdf.subjectGroups',
        'must be supplied to preserve the grouping used by the PDF renderer',
        'MISSING_PDF_SUBJECT_GROUPS',
      );
    }
    return [];
  }

  const groups = orderSubjectGroups(data.subjectGroups);
  const groupedLines = groups.flatMap((group) => group.lines);
  if (groupedLines.length !== data.lines.length) {
    return invalid(
      '$.pdf.subjectGroups',
      'does not contain exactly the lines supplied to the PDF renderer',
      'INCONSISTENT_PDF_LINES',
    );
  }

  const linesById = new Map<number, BulletinPdfLine>();
  for (const [index, line] of data.lines.entries()) {
    if (linesById.has(line.id)) {
      return invalid(`$.pdf.lines[${index}].id`, 'is duplicated', 'INCONSISTENT_PDF_LINES');
    }
    linesById.set(line.id, line);
  }

  const groupedIds = new Set<number>();
  for (const [groupIndex, group] of groups.entries()) {
    for (const [lineIndex, line] of group.lines.entries()) {
      const sourceLine = linesById.get(line.id);
      if (
        !sourceLine
        || groupedIds.has(line.id)
        || sourceLine.subjectTypeId !== line.subjectTypeId
        || (sourceLine.subjectTypeName ?? null) !== (line.subjectTypeName ?? null)
      ) {
        return invalid(
          `$.pdf.subjectGroups[${groupIndex}].lines[${lineIndex}]`,
          'does not match the corresponding PDF line',
          'INCONSISTENT_PDF_LINES',
        );
      }
      groupedIds.add(line.id);
    }
  }

  return groups.map((group, groupIndex) => {
    const lines = group.lines.map((line, lineIndex) => (
      toSnapshotLine(line, `$.pdf.subjectGroups[${groupIndex}].lines[${lineIndex}]`)
    ));
    const subtotalCoefficients = group.lines.reduce(
      (total, line, lineIndex) => (
        total + safeNumber(line.coefficient ?? 0, `$.pdf.subjectGroups[${groupIndex}].lines[${lineIndex}].coefficient`)
      ),
      0,
    );
    const subtotalPoints = group.lines.reduce((total, line, lineIndex) => {
      if (line.average == null || line.coefficient == null) return total;
      return total
        + safeNumber(line.average, `$.pdf.subjectGroups[${groupIndex}].lines[${lineIndex}].average`)
        * safeNumber(line.coefficient, `$.pdf.subjectGroups[${groupIndex}].lines[${lineIndex}].coefficient`);
    }, 0);
    return {
      subjectTypeId: group.subjectTypeId ?? null,
      subjectTypeName: group.subjectTypeName,
      sortOrder: group.sortOrder,
      subtotalPoints: requiredFixedDisplayDecimal(subtotalPoints, `$.pdf.subjectGroups[${groupIndex}].subtotalPoints`),
      subtotalCoefficients: requiredFixedDisplayDecimal(
        subtotalCoefficients,
        `$.pdf.subjectGroups[${groupIndex}].subtotalCoefficients`,
      ),
      lines,
    };
  });
}

function createResourceAsset(
  bytesValue: Uint8Array,
  path: string,
): OfficialBulletinSnapshotRenderAssetBytesV1 {
  if (!isByteArray(bytesValue) || bytesValue.byteLength === 0) {
    return invalid(path, 'actual resource bytes are required to calculate its SHA-256 reference', 'MISSING_RENDER_RESOURCE');
  }
  const bytes = Uint8Array.from(bytesValue);
  return Object.freeze({
    sha256: createHash('sha256').update(bytes).digest('hex'),
    sizeBytes: bytes.byteLength,
    bytes,
  });
}

function getLogoAsset(
  logoPath: string | null,
  logo: OfficialBulletinSnapshotRenderResourceInput['logo'],
): OfficialBulletinSnapshotLogoAssetV1 | null {
  if (!logoPath) {
    if (logo != null) {
      return invalid(
        '$.renderResources.logo',
        'cannot be supplied when the PDF has no logo path',
        'UNEXPECTED_LOGO_BYTES',
      );
    }
    return null;
  }
  if (
    !logo
    || typeof logo.sourcePath !== 'string'
    || logo.sourcePath.trim().replace(/\\/g, '/') !== logoPath.replace(/\\/g, '/')
    || !isByteArray(logo.bytes)
    || logo.bytes.byteLength === 0
  ) {
    return invalid(
      '$.renderResources.logo',
      'matching actual logo bytes are required; a storage path is not proof of content',
      'MISSING_LOGO_BYTES',
    );
  }

  const normalizedPath = logoPath.replace(/\\/g, '/');
  const extension = normalizedPath.slice(normalizedPath.lastIndexOf('.') + 1).toLowerCase();
  const mediaType = extension === 'png'
    ? 'image/png'
    : extension === 'jpg' || extension === 'jpeg'
      ? 'image/jpeg'
      : null;
  const bytes = Uint8Array.from(logo.bytes);
  const hasPngSignature = PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
  const hasJpegSignature = bytes[0] === 0xff && bytes[1] === 0xd8;
  if (
    mediaType === null
    || (mediaType === 'image/png' && !hasPngSignature)
    || (mediaType === 'image/jpeg' && !hasJpegSignature)
  ) {
    return invalid(
      '$.renderResources.logo.bytes',
      'does not match a supported image format and its file extension',
      'INVALID_LOGO_BYTES',
    );
  }

  const asset = createResourceAsset(bytes, '$.renderResources.logo.bytes');
  return Object.freeze({
    sourcePath: normalizedPath,
    mediaType,
    sha256: asset.sha256,
    sizeBytes: asset.sizeBytes,
    bytes: asset.bytes,
  });
}

function assetMatchesReference(
  reference: OfficialBulletinSnapshotV1ResourceReference,
  asset: OfficialBulletinSnapshotRenderAssetBytesV1,
): boolean {
  return isByteArray(asset.bytes)
    && asset.sizeBytes === reference.sizeBytes
    && asset.sha256 === reference.sha256
    && asset.sizeBytes === asset.bytes.byteLength
    && SHA256_PATTERN.test(reference.sha256)
    && createHash('sha256').update(asset.bytes).digest('hex') === reference.sha256;
}

export function verifyOfficialBulletinSnapshotRenderAssetsV1(
  snapshot: OfficialBulletinSnapshotV1,
  assets: OfficialBulletinSnapshotRenderAssetsV1,
): boolean {
  const { renderResources } = snapshot;
  const matchingLogo = renderResources.logo === null
    ? assets.logo === null
    : assets.logo !== null
      && assets.logo.mediaType === renderResources.logo.mediaType
      && assets.logo.sourcePath.replace(/\\/g, '/') === snapshot.pdf.school.logoPath?.replace(/\\/g, '/')
      && assetMatchesReference(renderResources.logo, assets.logo);
  return matchingLogo
    && assetMatchesReference(renderResources.template, assets.template)
    && assetMatchesReference(renderResources.fonts.regular, assets.fonts.regular)
    && assetMatchesReference(renderResources.fonts.bold, assets.fonts.bold)
    && assetMatchesReference(renderResources.fonts.boldItalic, assets.fonts.boldItalic);
}

function createRenderResources(
  input: OfficialBulletinSnapshotRenderResourceInput,
  logoPath: string | null,
): {
  readonly references: OfficialBulletinSnapshotV1RenderResources;
  readonly assets: OfficialBulletinSnapshotRenderAssetsV1;
} {
  if (!input || !input.fonts) {
    return invalid(
      '$.renderResources',
      'actual template and font bytes are required before official snapshot preparation',
      'MISSING_RENDER_RESOURCE',
    );
  }
  try {
    validateOfficialBulletinRenderTemplateV1(input.templateBytes);
  } catch (error) {
    return invalid(
      '$.renderResources.templateBytes',
      `the template must be the canonical EcoleTrack historical rendering contract V1: ${error instanceof Error ? error.message : String(error)}`,
      'INVALID_RENDER_RESOURCE',
    );
  }
  const template = createResourceAsset(input.templateBytes, '$.renderResources.templateBytes');
  const regular = createResourceAsset(input.fonts.regular, '$.renderResources.fonts.regular');
  const bold = createResourceAsset(input.fonts.bold, '$.renderResources.fonts.bold');
  const boldItalic = createResourceAsset(input.fonts.boldItalic, '$.renderResources.fonts.boldItalic');
  const logo = getLogoAsset(logoPath, input.logo);
  const references: OfficialBulletinSnapshotV1RenderResources = {
    template: { sha256: template.sha256, sizeBytes: template.sizeBytes },
    fonts: {
      regular: { sha256: regular.sha256, sizeBytes: regular.sizeBytes },
      bold: { sha256: bold.sha256, sizeBytes: bold.sizeBytes },
      boldItalic: { sha256: boldItalic.sha256, sizeBytes: boldItalic.sizeBytes },
    },
    logo: logo
      ? {
        sha256: logo.sha256,
        sizeBytes: logo.sizeBytes,
        mediaType: logo.mediaType,
      }
      : null,
  };
  const assets: OfficialBulletinSnapshotRenderAssetsV1 = {
    template,
    fonts: { regular, bold, boldItalic },
    logo,
  };
  return { references, assets };
}

export function prepareOfficialBulletinSnapshotV1(
  input: OfficialBulletinSnapshotProducerInput,
): OfficialBulletinSnapshotProducerResult {
  if (!input || !input.identity || !input.pdfData) {
    return invalid('$.input', 'verified bulletin data and identity are required');
  }
  const provenance = input.provenance;
  const isAuthorizedSchoolContext = provenance?.accessContext?.kind === 'local'
    ? provenance.accessContext.active.schoolId === input.identity.schoolId
    : provenance?.accessContext?.kind === 'global'
      && provenance.accessContext.globalRole === 'super_admin';
  if (
    !provenance
    || !provenance.accessContext
    || !provenance.accessContext.identity
    || (provenance.simulated !== undefined && provenance.simulated !== false)
    || !Number.isSafeInteger(provenance.authenticatedUserId)
    || provenance.authenticatedUserId <= 0
    || provenance.accessContext.identity.userId !== provenance.authenticatedUserId
    || !isAuthorizedSchoolContext
    || provenance.schoolId !== input.identity.schoolId
  ) {
    return invalid(
      '$.provenance',
      'requires a non-simulated verified local access context for the same authenticated user and school',
      'INVALID_PROVENANCE',
    );
  }
  const data = input.pdfData;
  const groups = createSnapshotGroups(data);
  const renderedLines = data.subjectGroups === undefined
    ? data.lines
    : orderSubjectGroups(data.subjectGroups).flatMap((group) => group.lines);

  const totalCoefficients = renderedLines.reduce(
    (total, line, index) => total + safeNumber(line.coefficient ?? 0, `$.pdf.lines[${index}].coefficient`),
    0,
  );
  const totalPoints = renderedLines.reduce((total, line, index) => {
    if (line.average == null || line.coefficient == null) return total;
    return total + safeNumber(line.average, `$.pdf.lines[${index}].average`)
      * safeNumber(line.coefficient, `$.pdf.lines[${index}].coefficient`);
  }, 0);

  const school = data.school ?? { name: data.schoolName };
  const logoPath = school.logoPath?.trim() || null;
  const schoolSnapshot: OfficialBulletinSnapshotV1School = {
    name: school.name,
    officialName: school.officialName ?? null,
    abbreviation: school.abbreviation ?? null,
    motto: school.motto ?? null,
    address: school.address ?? null,
    postalBox: school.postalBox ?? null,
    phone: school.phone ?? null,
    phone2: school.phone2 ?? null,
    email: school.email ?? null,
    city: school.city ?? null,
    region: school.region ?? null,
    educationDirection: school.educationDirection ?? null,
    ministryName: school.ministryName ?? null,
    logoPath,
  };
  const renderResources = createRenderResources(input.renderResources, logoPath);
  if (data.generatedAt == null) {
    return invalid('$.pdf.generatedAt', 'is required to freeze the PDF generation date');
  }

  const pdf: OfficialBulletinSnapshotV1PdfData = {
    id: data.id,
    studentId: data.studentId,
    studentName: data.studentName,
    studentMatricule: data.studentMatricule ?? null,
    studentGender: data.studentGender ?? null,
    studentStatus: data.studentStatus ?? null,
    classId: data.classId,
    className: data.className,
    classTeacherName: data.classTeacherName ?? null,
    classTeacherLastName: data.classTeacherLastName ?? null,
    classTeacherFirstNames: data.classTeacherFirstNames ?? null,
    classStudentCount: data.classStudentCount,
    schoolName: data.schoolName,
    principalName: data.principalName ?? null,
    principalGender: data.principalGender ?? null,
    schoolHasLycee: data.schoolHasLycee ?? null,
    school: schoolSnapshot,
    schoolYearId: data.schoolYearId,
    schoolYearName: data.schoolYearName,
    termId: data.termId,
    termName: data.termName,
    termStartDate: data.termStartDate ?? null,
    termEndDate: data.termEndDate ?? null,
    average: requiredFixedDisplayDecimal(data.average, '$.pdf.average'),
    totalPoints: requiredFixedDisplayDecimal(totalPoints, '$.pdf.totalPoints'),
    totalCoefficients: requiredFixedDisplayDecimal(totalCoefficients, '$.pdf.totalCoefficients'),
    rank: data.rank ?? null,
    rankLabel: rankLabel(data.rank, '$.pdf.rank'),
    annualAverage: fixedDisplayDecimal(data.annualAverage, '$.pdf.annualAverage'),
    annualRank: data.annualRank ?? null,
    annualRankLabel: rankLabel(data.annualRank, '$.pdf.annualRank'),
    promotionThreshold: fixedDisplayDecimal(data.promotionThreshold, '$.pdf.promotionThreshold'),
    promotionDecision: data.promotionDecision ?? null,
    examMention: data.examMention ?? null,
    mention: data.mention ?? null,
    appreciation: data.appreciation ?? null,
    absences: data.absences,
    retards: data.retards,
    classHighestAverage: variableDisplayDecimal(data.classHighestAverage, '$.pdf.classHighestAverage'),
    classLowestAverage: variableDisplayDecimal(data.classLowestAverage, '$.pdf.classLowestAverage'),
    classAverage: variableDisplayDecimal(data.classAverage, '$.pdf.classAverage'),
    generatedAt: data.generatedAt,
    subjectGroups: groups,
    previousPeriodSummaries: (data.previousPeriodSummaries ?? []).map((period, index) => ({
      termId: period.termId,
      label: period.label,
      average: fixedDisplayDecimal(period.average, `$.pdf.previousPeriodSummaries[${index}].average`),
      rank: period.rank ?? null,
      rankLabel: rankLabel(period.rank, `$.pdf.previousPeriodSummaries[${index}].rank`),
    })),
  };
  const snapshot = assertOfficialBulletinSnapshotV1Identity({
    snapshotSchemaVersion: OFFICIAL_BULLETIN_SNAPSHOT_SCHEMA_VERSION,
    schoolId: input.identity.schoolId,
    renderResources: renderResources.references,
    pdf,
  }, input.identity);

  return Object.freeze({ snapshot, renderAssets: renderResources.assets });
}
