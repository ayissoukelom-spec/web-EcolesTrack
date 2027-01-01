import { createHash } from 'node:crypto';
import {
  OfficialBulletinFoundationError,
  canonicalizeOfficialBulletinSnapshot,
  createOfficialBulletinExactDecimal,
} from './officialBulletinFoundation.ts';
import {
  formatOfficialBulletinPdfAverage,
  formatPromotionDecisionForPdf,
  resolveOfficialBulletinPdfHeadAppreciation,
  resolveOfficialBulletinPdfSanctions,
} from './officialBulletinPdfText.ts';
import type {
  OfficialBulletinExactDecimal,
} from './officialBulletinFoundation.ts';
import { normalizeClassNameForDisplay } from './classDisplay.ts';

export const OFFICIAL_BULLETIN_SNAPSHOT_SCHEMA_VERSION = 1 as const;

export const OFFICIAL_BULLETIN_RENDER_TEMPLATE_V1 = 'ecoletrack-historic-render-v1' as const;

export interface OfficialBulletinRenderTemplateV1 {
  readonly renderTemplateContractVersion: typeof OFFICIAL_BULLETIN_RENDER_TEMPLATE_V1;
  readonly page: {
    readonly width: 595.28;
    readonly height: 841.89;
  };
  readonly effectiveColors: {
    readonly primary: '#000000';
    readonly secondary: '#000000';
    readonly text: '#000000';
  };
  readonly labels: {
    readonly title: 'BULLETIN DE NOTES';
    readonly schoolYear: 'Année scolaire';
    readonly term: 'Trimestre';
    readonly student: 'Élève';
    readonly class: 'Classe';
    readonly average: 'Moyenne générale';
    readonly rank: 'Rang';
  };
  readonly table: {
    readonly columns: readonly [
      'Matières',
      'Interro.',
      'Devoir',
      'Moy. classe',
      'Compo.',
      'Note /20',
      'Coef.',
      'Note coef.',
      'Rang',
      'Professeur',
      'Appréciation',
      'Signature',
    ];
  };
}

export function createOfficialBulletinRenderTemplateV1(): OfficialBulletinRenderTemplateV1 {
  return Object.freeze({
    renderTemplateContractVersion: OFFICIAL_BULLETIN_RENDER_TEMPLATE_V1,
    page: Object.freeze({ width: 595.28, height: 841.89 }),
    effectiveColors: Object.freeze({
      primary: '#000000',
      secondary: '#000000',
      text: '#000000',
    }),
    labels: Object.freeze({
      title: 'BULLETIN DE NOTES',
      schoolYear: 'Année scolaire',
      term: 'Trimestre',
      student: 'Élève',
      class: 'Classe',
      average: 'Moyenne générale',
      rank: 'Rang',
    }),
    table: Object.freeze({
      columns: Object.freeze([
        'Matières',
        'Interro.',
        'Devoir',
        'Moy. classe',
        'Compo.',
        'Note /20',
        'Coef.',
        'Note coef.',
        'Rang',
        'Professeur',
        'Appréciation',
        'Signature',
      ] as const),
    }),
  });
}

export function serializeOfficialBulletinRenderTemplateV1(): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(createOfficialBulletinRenderTemplateV1()));
}

export function validateOfficialBulletinRenderTemplateV1(
  bytes: Uint8Array,
): OfficialBulletinRenderTemplateV1 {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (error) {
    throw new OfficialBulletinSnapshotV1Error(
      'INVALID_SNAPSHOT',
      '$.renderResources.template',
      `template is not valid UTF-8 JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const expected = createOfficialBulletinRenderTemplateV1();
  if (JSON.stringify(value) !== JSON.stringify(expected)) {
    throw new OfficialBulletinSnapshotV1Error(
      'INVALID_SNAPSHOT',
      '$.renderResources.template',
      'template does not match the versioned EcoleTrack historic render contract V1',
    );
  }
  return expected;
}

export interface OfficialBulletinSnapshotV1School {
  readonly name: string;
  readonly officialName: string | null;
  readonly abbreviation: string | null;
  readonly motto: string | null;
  readonly address: string | null;
  readonly postalBox: string | null;
  readonly phone: string | null;
  readonly phone2: string | null;
  readonly email: string | null;
  readonly city: string | null;
  readonly region: string | null;
  readonly educationDirection: string | null;
  readonly ministryName: string | null;
  readonly logoPath: string | null;
}

export interface OfficialBulletinSnapshotV1Line {
  readonly id: number;
  readonly bulletinId: number;
  readonly subjectId: number | null;
  readonly subjectName: string;
  readonly subjectCode: string | null;
  readonly subjectTypeId: number | null;
  readonly subjectTypeName: string | null;
  readonly sortOrder: number | null;
  readonly coefficient: OfficialBulletinExactDecimal | null;
  readonly average: OfficialBulletinExactDecimal | null;
  readonly noteCoefficient: OfficialBulletinExactDecimal | null;
  readonly teacherName: string | null;
  readonly teacherLastName: string | null;
  readonly teacherFirstNames: string | null;
  readonly interrogation: OfficialBulletinExactDecimal | null;
  readonly devoir: OfficialBulletinExactDecimal | null;
  readonly composition: OfficialBulletinExactDecimal | null;
  readonly classAverage: OfficialBulletinExactDecimal | null;
  readonly teacherComment: string | null;
  readonly rank: number | null;
  readonly rankLabel: string;
}

export interface OfficialBulletinSnapshotV1ResourceReference {
  readonly sha256: string;
  readonly sizeBytes: number;
}

export interface OfficialBulletinSnapshotV1LogoReference extends OfficialBulletinSnapshotV1ResourceReference {
  readonly mediaType: 'image/png' | 'image/jpeg';
}

export interface OfficialBulletinSnapshotV1RenderResources {
  readonly template: OfficialBulletinSnapshotV1ResourceReference;
  readonly fonts: {
    readonly regular: OfficialBulletinSnapshotV1ResourceReference;
    readonly bold: OfficialBulletinSnapshotV1ResourceReference;
    readonly boldItalic: OfficialBulletinSnapshotV1ResourceReference;
  };
  readonly logo: OfficialBulletinSnapshotV1LogoReference | null;
}

export interface OfficialBulletinSnapshotV1SubjectGroup {
  readonly subjectTypeId: number | null;
  readonly subjectTypeName: string;
  readonly sortOrder: number;
  readonly subtotalPoints: OfficialBulletinExactDecimal;
  readonly subtotalCoefficients: OfficialBulletinExactDecimal;
  readonly lines: readonly OfficialBulletinSnapshotV1Line[];
}

export interface OfficialBulletinSnapshotV1PreviousPeriod {
  readonly termId: number;
  readonly label: string;
  readonly average: OfficialBulletinExactDecimal | null;
  readonly rank: number | null;
  readonly rankLabel: string;
}

export interface OfficialBulletinSnapshotV1PdfData {
  readonly id: number;
  readonly studentId: number;
  readonly studentName: string;
  readonly studentMatricule: string | null;
  readonly studentGender: string | null;
  readonly studentStatus: string | null;
  readonly classId: number;
  readonly className: string;
  readonly classTeacherName: string | null;
  readonly classTeacherLastName: string | null;
  readonly classTeacherFirstNames: string | null;
  readonly classStudentCount: number;
  readonly schoolName: string;
  readonly principalName: string | null;
  readonly principalGender: string | null;
  readonly schoolHasLycee: boolean | null;
  readonly school: OfficialBulletinSnapshotV1School;
  readonly schoolYearId: number;
  readonly schoolYearName: string;
  readonly termId: number;
  readonly termName: string;
  readonly termStartDate: string | null;
  readonly termEndDate: string | null;
  readonly average: OfficialBulletinExactDecimal;
  readonly totalPoints: OfficialBulletinExactDecimal;
  readonly totalCoefficients: OfficialBulletinExactDecimal;
  readonly rank: number | null;
  readonly rankLabel: string;
  readonly annualAverage: OfficialBulletinExactDecimal | null;
  readonly annualRank: number | null;
  readonly annualRankLabel: string;
  readonly promotionThreshold: OfficialBulletinExactDecimal | null;
  readonly promotionDecision: string | null;
  readonly examMention: string | null;
  readonly mention: string | null;
  readonly appreciation: string | null;
  readonly absences: number;
  readonly retards: number;
  readonly classHighestAverage: OfficialBulletinExactDecimal | null;
  readonly classLowestAverage: OfficialBulletinExactDecimal | null;
  readonly classAverage: OfficialBulletinExactDecimal | null;
  readonly generatedAt: string;
  readonly subjectGroups: readonly OfficialBulletinSnapshotV1SubjectGroup[];
  readonly previousPeriodSummaries: readonly OfficialBulletinSnapshotV1PreviousPeriod[];
}

export interface OfficialBulletinSnapshotV1 {
  readonly snapshotSchemaVersion: typeof OFFICIAL_BULLETIN_SNAPSHOT_SCHEMA_VERSION;
  readonly schoolId: number;
  readonly renderResources: OfficialBulletinSnapshotV1RenderResources;
  readonly pdf: OfficialBulletinSnapshotV1PdfData;
}

export interface OfficialBulletinSnapshotV1Identity {
  readonly schoolId: number;
  readonly studentId: number;
  readonly classId: number;
  readonly academicYearId: number;
  readonly termId: number;
  readonly sourceBulletinId?: number | null;
}

export interface OfficialBulletinPublicProjectionV1 {
  readonly school: string;
  readonly student: string;
  readonly class: string;
  readonly academicYear: string;
  readonly period: string;
  readonly generalAverage: string;
  readonly rank: number | null;
  readonly classStudentCount: number | null;
  readonly promotionDecision: string;
  readonly sanctions: string;
  readonly headAppreciation: string;
}

export type OfficialBulletinPublicStatusV1 = 'valid' | 'replaced' | 'revoked';

export interface OfficialBulletinPublicInformationV1 extends OfficialBulletinPublicProjectionV1 {
  readonly officialNumber: string;
  readonly versionNumber: number;
  readonly status: OfficialBulletinPublicStatusV1;
}

export type OfficialBulletinSnapshotV1ErrorCode =
  | 'INVALID_SNAPSHOT'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'IDENTITY_MISMATCH';

export class OfficialBulletinSnapshotV1Error extends Error {
  constructor(
    readonly code: OfficialBulletinSnapshotV1ErrorCode,
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
    this.name = 'OfficialBulletinSnapshotV1Error';
  }
}

const SNAPSHOT_KEYS = ['pdf', 'renderResources', 'schoolId', 'snapshotSchemaVersion'];
const RENDER_RESOURCE_KEYS = ['fonts', 'logo', 'template'].sort();
const FONT_RESOURCE_KEYS = ['bold', 'boldItalic', 'regular'].sort();
const RESOURCE_REFERENCE_KEYS = ['sha256', 'sizeBytes'];
const LOGO_REFERENCE_KEYS = ['mediaType', 'sha256', 'sizeBytes'];
const PDF_KEYS = [
  'absences',
  'annualAverage',
  'annualRank',
  'annualRankLabel',
  'appreciation',
  'average',
  'classAverage',
  'classHighestAverage',
  'classId',
  'classLowestAverage',
  'className',
  'classStudentCount',
  'classTeacherFirstNames',
  'classTeacherLastName',
  'classTeacherName',
  'examMention',
  'generatedAt',
  'id',
  'mention',
  'previousPeriodSummaries',
  'principalGender',
  'principalName',
  'promotionDecision',
  'promotionThreshold',
  'rank',
  'rankLabel',
  'retards',
  'school',
  'schoolHasLycee',
  'schoolName',
  'schoolYearId',
  'schoolYearName',
  'studentGender',
  'studentId',
  'studentMatricule',
  'studentName',
  'studentStatus',
  'subjectGroups',
  'termEndDate',
  'termId',
  'termName',
  'termStartDate',
  'totalCoefficients',
  'totalPoints',
].sort();
const SCHOOL_KEYS = [
  'abbreviation',
  'address',
  'city',
  'educationDirection',
  'email',
  'logoPath',
  'ministryName',
  'motto',
  'name',
  'officialName',
  'phone',
  'phone2',
  'postalBox',
  'region',
].sort();
const LINE_KEYS = [
  'average',
  'bulletinId',
  'classAverage',
  'coefficient',
  'composition',
  'devoir',
  'id',
  'interrogation',
  'noteCoefficient',
  'rank',
  'rankLabel',
  'sortOrder',
  'subjectCode',
  'subjectId',
  'subjectName',
  'subjectTypeId',
  'subjectTypeName',
  'teacherComment',
  'teacherFirstNames',
  'teacherLastName',
  'teacherName',
].sort();
const SUBJECT_GROUP_KEYS = [
  'lines',
  'sortOrder',
  'subjectTypeId',
  'subjectTypeName',
  'subtotalCoefficients',
  'subtotalPoints',
].sort();
const PREVIOUS_PERIOD_KEYS = ['average', 'label', 'rank', 'rankLabel', 'termId'].sort();
const DECIMAL_KEYS = ['$ecoletrack', 'value'].sort();
const DECIMAL_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

type JsonRecord = Record<string, unknown>;

function invalid(path: string, message: string): never {
  throw new OfficialBulletinSnapshotV1Error('INVALID_SNAPSHOT', path, message);
}

function exactObject(value: unknown, path: string, expectedKeys: readonly string[]): JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return invalid(path, 'must be a plain object');
  }

  const prototype = Object.getPrototypeOf(value);
  const keys = Object.keys(value).sort();
  if (
    (prototype !== Object.prototype && prototype !== null)
    || Object.getOwnPropertySymbols(value).length !== 0
    || Object.getOwnPropertyNames(value).length !== keys.length
    || keys.length !== expectedKeys.length
    || keys.some((key, index) => key !== expectedKeys[index])
  ) {
    return invalid(path, 'has missing, extra, or non-JSON properties');
  }

  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) {
      return invalid(`${path}.${key}`, 'must be a data property');
    }
  }
  return value as JsonRecord;
}

function arrayValue(value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return invalid(path, 'must be a plain array');
  }
  const keys = Object.keys(value);
  const names = Object.getOwnPropertyNames(value);
  if (
    Object.getOwnPropertySymbols(value).length !== 0
    || keys.length !== value.length
    || names.length !== value.length + 1
    || keys.some((key, index) => key !== String(index))
  ) {
    return invalid(path, 'must be a dense array without extra properties');
  }
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !('value' in descriptor)) {
      return invalid(`${path}[${index}]`, 'must be a data property');
    }
  }
  return value;
}

function text(value: unknown, path: string, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && (!value.trim() || value !== value.trim()))) {
    return invalid(path, allowEmpty ? 'must be a string' : 'must be a non-empty trimmed string');
  }
  return value;
}

function nullableText(value: unknown, path: string, allowEmpty = true): string | null {
  return value === null ? null : text(value, path, allowEmpty);
}

function positiveInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    return invalid(path, 'must be a positive safe integer');
  }
  return value as number;
}

function nullableSafeInteger(value: unknown, path: string): number | null {
  return value === null ? null : safeInteger(value, path);
}

function nonnegativeInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    return invalid(path, 'must be a non-negative safe integer');
  }
  return value as number;
}

function safeInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value)) {
    return invalid(path, 'must be a safe integer');
  }
  return value as number;
}

function nullablePositiveInteger(value: unknown, path: string): number | null {
  return value === null ? null : positiveInteger(value, path);
}

function nullableBoolean(value: unknown, path: string): boolean | null {
  if (value === null) return null;
  if (typeof value === 'boolean') return value;
  return invalid(path, 'must be a boolean or null');
}

function decimal(value: unknown, path: string): OfficialBulletinExactDecimal {
  const record = exactObject(value, path, DECIMAL_KEYS);
  if (record.$ecoletrack !== 'decimal' || typeof record.value !== 'string' || !DECIMAL_PATTERN.test(record.value)) {
    return invalid(path, 'must be an exact decimal tagged with $ecoletrack');
  }
  try {
    return createOfficialBulletinExactDecimal(record.value);
  } catch (error) {
    if (error instanceof OfficialBulletinFoundationError) {
      return invalid(path, 'contains an invalid exact decimal');
    }
    throw error;
  }
}

function nullableDecimal(value: unknown, path: string): OfficialBulletinExactDecimal | null {
  return value === null ? null : decimal(value, path);
}

function canonicalDate(value: unknown, path: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) {
    return invalid(path, 'must be a canonical YYYY-MM-DD date or null');
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return invalid(path, 'must be a valid calendar date');
  }
  return value;
}

function canonicalTimestamp(value: unknown, path: string): string {
  if (typeof value !== 'string' || !UTC_TIMESTAMP_PATTERN.test(value)) {
    return invalid(path, 'must be a canonical UTC timestamp');
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    return invalid(path, 'must be a valid canonical UTC timestamp');
  }
  return value;
}

function validateSchool(value: unknown): OfficialBulletinSnapshotV1School {
  const path = '$.pdf.school';
  const school = exactObject(value, path, SCHOOL_KEYS);
  text(school.name, `${path}.name`);
  for (const key of SCHOOL_KEYS) {
    if (key !== 'name') nullableText(school[key], `${path}.${key}`);
  }
  const officialName = school.officialName;
  if (
    typeof officialName === 'string'
    && officialName !== ''
    && officialName !== officialName.trim()
  ) {
    invalid(`${path}.officialName`, 'must be null, empty, or a trimmed display name');
  }
  return school as unknown as OfficialBulletinSnapshotV1School;
}

function validateLine(value: unknown, path: string): OfficialBulletinSnapshotV1Line {
  const line = exactObject(value, path, LINE_KEYS);
  positiveInteger(line.id, `${path}.id`);
  positiveInteger(line.bulletinId, `${path}.bulletinId`);
  nullablePositiveInteger(line.subjectId, `${path}.subjectId`);
  text(line.subjectName, `${path}.subjectName`);
  nullableText(line.subjectCode, `${path}.subjectCode`);
  nullablePositiveInteger(line.subjectTypeId, `${path}.subjectTypeId`);
  nullableText(line.subjectTypeName, `${path}.subjectTypeName`);
  nullableSafeInteger(line.sortOrder, `${path}.sortOrder`);
  const coefficient = nullableDecimal(line.coefficient, `${path}.coefficient`);
  const average = nullableDecimal(line.average, `${path}.average`);
  const noteCoefficient = nullableDecimal(line.noteCoefficient, `${path}.noteCoefficient`);
  if ((coefficient === null || average === null) !== (noteCoefficient === null)) {
    invalid(`${path}.noteCoefficient`, 'must be present exactly when its source average and coefficient are present');
  }
  nullableText(line.teacherName, `${path}.teacherName`);
  nullableText(line.teacherLastName, `${path}.teacherLastName`);
  nullableText(line.teacherFirstNames, `${path}.teacherFirstNames`);
  nullableDecimal(line.interrogation, `${path}.interrogation`);
  nullableDecimal(line.devoir, `${path}.devoir`);
  nullableDecimal(line.composition, `${path}.composition`);
  nullableDecimal(line.classAverage, `${path}.classAverage`);
  nullableText(line.teacherComment, `${path}.teacherComment`, true);
  const rank = nullablePositiveInteger(line.rank, `${path}.rank`);
  validateRankLabel(rank, line.rankLabel, `${path}.rankLabel`);
  return line as unknown as OfficialBulletinSnapshotV1Line;
}

function validateResourceReference(
  value: unknown,
  path: string,
  keys: readonly string[] = RESOURCE_REFERENCE_KEYS,
): OfficialBulletinSnapshotV1ResourceReference {
  const reference = exactObject(value, path, keys);
  if (typeof reference.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(reference.sha256)) {
    invalid(`${path}.sha256`, 'must be a lowercase SHA-256 digest of the resource bytes');
  }
  positiveInteger(reference.sizeBytes, `${path}.sizeBytes`);
  return reference as unknown as OfficialBulletinSnapshotV1ResourceReference;
}

function validateRankLabel(rank: number | null, value: unknown, path: string): string {
  const label = text(value, path);
  const expected = rank === null ? '-' : `${rank}${rank === 1 ? 'er' : 'ème'}`;
  if (label !== expected) invalid(path, 'does not match the official PDF rank formatter');
  return label;
}

function validateRenderResources(value: unknown): OfficialBulletinSnapshotV1RenderResources {
  const resources = exactObject(value, '$.renderResources', RENDER_RESOURCE_KEYS);
  const fonts = exactObject(resources.fonts, '$.renderResources.fonts', FONT_RESOURCE_KEYS);
  const logo = resources.logo === null
    ? null
    : validateResourceReference(
      resources.logo,
      '$.renderResources.logo',
      LOGO_REFERENCE_KEYS,
    ) as OfficialBulletinSnapshotV1LogoReference;
  if (
    logo !== null
    && logo.mediaType !== 'image/png'
    && logo.mediaType !== 'image/jpeg'
  ) {
    invalid('$.renderResources.logo.mediaType', 'must identify a supported embedded image type');
  }
  return {
    template: validateResourceReference(resources.template, '$.renderResources.template'),
    fonts: {
      regular: validateResourceReference(fonts.regular, '$.renderResources.fonts.regular'),
      bold: validateResourceReference(fonts.bold, '$.renderResources.fonts.bold'),
      boldItalic: validateResourceReference(fonts.boldItalic, '$.renderResources.fonts.boldItalic'),
    },
    logo,
  };
}

function validateSubjectGroups(
  value: unknown,
  bulletinId: number,
): readonly OfficialBulletinSnapshotV1SubjectGroup[] {
  const groups = arrayValue(value, '$.pdf.subjectGroups').map((rawGroup, groupIndex) => {
    const path = `$.pdf.subjectGroups[${groupIndex}]`;
    const group = exactObject(rawGroup, path, SUBJECT_GROUP_KEYS);
    const subjectTypeId = nullablePositiveInteger(group.subjectTypeId, `${path}.subjectTypeId`);
    text(group.subjectTypeName, `${path}.subjectTypeName`);
    const sortOrder = safeInteger(group.sortOrder, `${path}.sortOrder`);
    const subtotalPoints = decimal(group.subtotalPoints, `${path}.subtotalPoints`);
    const subtotalCoefficients = decimal(group.subtotalCoefficients, `${path}.subtotalCoefficients`);
    const lines = arrayValue(group.lines, `${path}.lines`)
      .map((line, lineIndex) => validateLine(line, `${path}.lines[${lineIndex}]`));
    if (lines.length === 0) invalid(`${path}.lines`, 'must contain at least one PDF line');
    for (const [lineIndex, line] of lines.entries()) {
      if (
        line.bulletinId !== bulletinId
        || line.subjectTypeId !== subjectTypeId
        || (
          subjectTypeId !== null
          && (
            line.subjectTypeName !== group.subjectTypeName
            || line.sortOrder !== sortOrder
          )
        )
      ) {
        invalid(`${path}.lines[${lineIndex}]`, 'does not match its bulletin or subject group');
      }
    }
    return {
      subjectTypeId,
      subjectTypeName: group.subjectTypeName as string,
      sortOrder,
      subtotalPoints,
      subtotalCoefficients,
      lines,
    };
  });

  const seenGroupIds = new Set<number | null>();
  const seenLineIds = new Set<number>();
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
    const group = groups[groupIndex];
    if (seenGroupIds.has(group.subjectTypeId)) {
      invalid(`$.pdf.subjectGroups[${groupIndex}].subjectTypeId`, 'must be unique');
    }
    seenGroupIds.add(group.subjectTypeId);
    for (const line of group.lines) {
      if (seenLineIds.has(line.id)) {
        invalid(`$.pdf.subjectGroups[${groupIndex}].lines`, 'contains a duplicate PDF line');
      }
      seenLineIds.add(line.id);
    }
    if (groupIndex > 0) {
      const previous = groups[groupIndex - 1];
      const outOfOrder = previous.subjectTypeId === null
        || (group.subjectTypeId !== null && (
          previous.sortOrder > group.sortOrder
          || (previous.sortOrder === group.sortOrder && previous.subjectTypeId >= group.subjectTypeId)
        ));
      if (outOfOrder) invalid(`$.pdf.subjectGroups[${groupIndex}]`, 'is not in PDF sort order');
    }
  }
  return groups;
}

function validatePreviousPeriods(value: unknown): readonly OfficialBulletinSnapshotV1PreviousPeriod[] {
  const periods = arrayValue(value, '$.pdf.previousPeriodSummaries').map((rawPeriod, index) => {
    const path = `$.pdf.previousPeriodSummaries[${index}]`;
    const period = exactObject(rawPeriod, path, PREVIOUS_PERIOD_KEYS);
    return {
      termId: positiveInteger(period.termId, `${path}.termId`),
      label: text(period.label, `${path}.label`),
      average: nullableDecimal(period.average, `${path}.average`),
      rank: nullablePositiveInteger(period.rank, `${path}.rank`),
      rankLabel: text(period.rankLabel, `${path}.rankLabel`),
    };
  });
  for (const [index, period] of periods.entries()) {
    validateRankLabel(period.rank, period.rankLabel, `$.pdf.previousPeriodSummaries[${index}].rankLabel`);
  }
  const termIds = periods.map((period) => period.termId);
  if (new Set(termIds).size !== termIds.length) {
    invalid('$.pdf.previousPeriodSummaries', 'must not contain duplicate term ids');
  }
  return periods;
}

function validatePdfData(value: unknown): OfficialBulletinSnapshotV1PdfData {
  const pdf = exactObject(value, '$.pdf', PDF_KEYS);
  const id = positiveInteger(pdf.id, '$.pdf.id');
  positiveInteger(pdf.studentId, '$.pdf.studentId');
  text(pdf.studentName, '$.pdf.studentName');
  nullableText(pdf.studentMatricule, '$.pdf.studentMatricule');
  nullableText(pdf.studentGender, '$.pdf.studentGender');
  nullableText(pdf.studentStatus, '$.pdf.studentStatus');
  positiveInteger(pdf.classId, '$.pdf.classId');
  text(pdf.className, '$.pdf.className');
  nullableText(pdf.classTeacherName, '$.pdf.classTeacherName');
  nullableText(pdf.classTeacherLastName, '$.pdf.classTeacherLastName');
  nullableText(pdf.classTeacherFirstNames, '$.pdf.classTeacherFirstNames');
  nonnegativeInteger(pdf.classStudentCount, '$.pdf.classStudentCount');
  text(pdf.schoolName, '$.pdf.schoolName');
  nullableText(pdf.principalName, '$.pdf.principalName');
  nullableText(pdf.principalGender, '$.pdf.principalGender');
  nullableBoolean(pdf.schoolHasLycee, '$.pdf.schoolHasLycee');
  const school = validateSchool(pdf.school);
  if (pdf.schoolName !== school.name) {
    invalid('$.pdf.schoolName', 'must match the PDF school name');
  }
  positiveInteger(pdf.schoolYearId, '$.pdf.schoolYearId');
  text(pdf.schoolYearName, '$.pdf.schoolYearName');
  positiveInteger(pdf.termId, '$.pdf.termId');
  text(pdf.termName, '$.pdf.termName');
  const termStartDate = canonicalDate(pdf.termStartDate, '$.pdf.termStartDate');
  const termEndDate = canonicalDate(pdf.termEndDate, '$.pdf.termEndDate');
  if ((termStartDate === null) !== (termEndDate === null)) {
    invalid('$.pdf.termStartDate', 'start and end dates must both be present or both be null');
  }
  if (termStartDate !== null && termEndDate !== null && termStartDate > termEndDate) {
    invalid('$.pdf.termEndDate', 'must not precede the period start date');
  }
  decimal(pdf.average, '$.pdf.average');
  decimal(pdf.totalPoints, '$.pdf.totalPoints');
  decimal(pdf.totalCoefficients, '$.pdf.totalCoefficients');
  const rank = nullablePositiveInteger(pdf.rank, '$.pdf.rank');
  validateRankLabel(rank, pdf.rankLabel, '$.pdf.rankLabel');
  nullableDecimal(pdf.annualAverage, '$.pdf.annualAverage');
  const annualRank = nullablePositiveInteger(pdf.annualRank, '$.pdf.annualRank');
  validateRankLabel(annualRank, pdf.annualRankLabel, '$.pdf.annualRankLabel');
  nullableDecimal(pdf.promotionThreshold, '$.pdf.promotionThreshold');
  nullableText(pdf.promotionDecision, '$.pdf.promotionDecision');
  nullableText(pdf.examMention, '$.pdf.examMention');
  nullableText(pdf.mention, '$.pdf.mention');
  nullableText(pdf.appreciation, '$.pdf.appreciation', true);
  nonnegativeInteger(pdf.absences, '$.pdf.absences');
  nonnegativeInteger(pdf.retards, '$.pdf.retards');
  nullableDecimal(pdf.classHighestAverage, '$.pdf.classHighestAverage');
  nullableDecimal(pdf.classLowestAverage, '$.pdf.classLowestAverage');
  nullableDecimal(pdf.classAverage, '$.pdf.classAverage');
  canonicalTimestamp(pdf.generatedAt, '$.pdf.generatedAt');
  const subjectGroups = validateSubjectGroups(pdf.subjectGroups, id);
  const previousPeriodSummaries = validatePreviousPeriods(pdf.previousPeriodSummaries);
  return {
    ...pdf,
    school,
    subjectGroups,
    previousPeriodSummaries,
  } as unknown as OfficialBulletinSnapshotV1PdfData;
}

function deepCloneAndFreeze<T>(value: T): T {
  if (Array.isArray(value)) {
    return Object.freeze(value.map((item) => deepCloneAndFreeze(item))) as T;
  }
  if (value !== null && typeof value === 'object') {
    const copy: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(value)) {
      copy[key] = deepCloneAndFreeze(member);
    }
    return Object.freeze(copy) as T;
  }
  return value;
}

function stableAcademicValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableAcademicValue);
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (
      record.$ecoletrack === 'decimal'
      && typeof record.value === 'string'
      && Object.keys(record).length === 2
    ) {
      return record.value;
    }
    return Object.keys(record).sort().reduce<Record<string, unknown>>((result, key) => {
      result[key] = stableAcademicValue(record[key]);
      return result;
    }, {});
  }
  return value;
}

export function createOfficialBulletinAcademicFingerprint(value: unknown): string {
  const record = value !== null && typeof value === 'object'
    ? value as Record<string, unknown>
    : null;
  if (!record) {
    throw new OfficialBulletinSnapshotV1Error(
      'INVALID_SNAPSHOT',
      '$',
      'cannot derive academic content without a snapshot or PDF payload',
    );
  }
  const isSnapshot = record.pdf !== null && typeof record.pdf === 'object';
  const pdf = isSnapshot
    ? record.pdf as Record<string, unknown>
    : record;
  const decimalValue = (input: unknown): number | null => {
    if (input == null) return null;
    if (typeof input === 'number' && Number.isFinite(input)) return input;
    if (input !== null && typeof input === 'object') {
      const decimal = input as Record<string, unknown>;
      if (decimal.$ecoletrack === 'decimal' && typeof decimal.value === 'string') {
        const parsed = Number(decimal.value);
        return Number.isFinite(parsed) ? parsed : null;
      }
    }
    if (typeof input === 'string' && DECIMAL_PATTERN.test(input)) {
      const parsed = Number(input);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  };
  const fixedDecimal = (input: unknown): string | null => {
    const parsed = decimalValue(input);
    return parsed === null ? null : parsed.toFixed(2);
  };
  const coefficientDecimal = (input: unknown): string | null => {
    const parsed = decimalValue(input);
    return parsed === null ? null : String(parsed);
  };
  const variableDecimal = (input: unknown): string | null => {
    const parsed = decimalValue(input);
    if (parsed === null) return null;
    return Number.isInteger(parsed)
      ? String(parsed)
      : parsed.toFixed(2).replace(/\.?0+$/, '');
  };

  const groups = Array.isArray(pdf.subjectGroups)
    ? [...pdf.subjectGroups].sort((leftValue, rightValue) => {
      const left = leftValue as Record<string, unknown>;
      const right = rightValue as Record<string, unknown>;
      const leftOrder = Number(left.sortOrder ?? 0);
      const rightOrder = Number(right.sortOrder ?? 0);
      return leftOrder - rightOrder
        || Number(left.subjectTypeId ?? 0) - Number(right.subjectTypeId ?? 0);
    }).map((groupValue) => {
      const group = groupValue as Record<string, unknown>;
      const lines = Array.isArray(group.lines) ? group.lines : [];
      return {
        name: group.subjectTypeName ?? null,
        lines: lines.map((lineValue) => {
          const line = lineValue as Record<string, unknown>;
          return {
            subjectName: line.subjectName ?? null,
            subjectCode: line.subjectCode ?? null,
            coefficient: coefficientDecimal(line.coefficient),
            average: fixedDecimal(line.average),
            teacherName: line.teacherName ?? null,
            teacherLastName: line.teacherLastName ?? null,
            teacherFirstNames: line.teacherFirstNames ?? null,
            interrogation: fixedDecimal(line.interrogation),
            devoir: fixedDecimal(line.devoir),
            composition: fixedDecimal(line.composition),
            classAverage: fixedDecimal(line.classAverage),
            teacherComment: line.teacherComment ?? null,
            rank: line.rank ?? null,
          };
        }),
      };
    })
    : Array.isArray(pdf.lines)
      ? [{
        name: null,
        lines: (pdf.lines as unknown[]).map((lineValue) => {
          const line = lineValue as Record<string, unknown>;
          return {
            subjectName: line.subjectName ?? null,
            subjectCode: line.subjectCode ?? null,
            coefficient: coefficientDecimal(line.coefficient),
            average: fixedDecimal(line.average),
            teacherName: line.teacherName ?? null,
            teacherLastName: line.teacherLastName ?? null,
            teacherFirstNames: line.teacherFirstNames ?? null,
            interrogation: fixedDecimal(line.interrogation),
            devoir: fixedDecimal(line.devoir),
            composition: fixedDecimal(line.composition),
            classAverage: fixedDecimal(line.classAverage),
            teacherComment: line.teacherComment ?? null,
            rank: line.rank ?? null,
          };
        }),
      }]
      : [];

  const sourceLineValues = Array.isArray(pdf.subjectGroups)
    ? [...pdf.subjectGroups]
      .sort((leftValue, rightValue) => {
        const left = leftValue as Record<string, unknown>;
        const right = rightValue as Record<string, unknown>;
        return Number(left.sortOrder ?? 0) - Number(right.sortOrder ?? 0)
          || Number(left.subjectTypeId ?? 0) - Number(right.subjectTypeId ?? 0);
      })
      .flatMap((groupValue) => {
        const group = groupValue as Record<string, unknown>;
        return Array.isArray(group.lines) ? group.lines : [];
      })
    : Array.isArray(pdf.lines) ? pdf.lines : [];
  const totalCoefficients = !isSnapshot
    ? sourceLineValues.reduce((total, lineValue) => {
      const line = lineValue as Record<string, unknown>;
      return total + Number(line.coefficient ?? 0);
    }, 0).toFixed(2)
    : fixedDecimal(pdf.totalCoefficients);
  const totalPoints = !isSnapshot
    ? sourceLineValues.reduce((total, lineValue) => {
      const line = lineValue as Record<string, unknown>;
      return line.average == null || line.coefficient == null
        ? total
        : total + Number(line.average) * Number(line.coefficient);
    }, 0).toFixed(2)
    : fixedDecimal(pdf.totalPoints);

  const previousPeriodSummaries = Array.isArray(pdf.previousPeriodSummaries)
    ? pdf.previousPeriodSummaries.map((periodValue) => {
      const period = periodValue as Record<string, unknown>;
      return {
        label: period.label ?? null,
        average: fixedDecimal(period.average),
        rank: period.rank ?? null,
      };
    })
    : [];

  const academicContent = {
    groups,
    average: fixedDecimal(pdf.average),
    totalPoints,
    totalCoefficients,
    rank: pdf.rank ?? null,
    annualAverage: fixedDecimal(pdf.annualAverage),
    annualRank: pdf.annualRank ?? null,
    promotionThreshold: fixedDecimal(pdf.promotionThreshold),
    promotionDecision: pdf.promotionDecision ?? null,
    examMention: pdf.examMention ?? null,
    mention: pdf.mention ?? null,
    appreciation: pdf.appreciation ?? null,
    absences: pdf.absences ?? null,
    retards: pdf.retards ?? null,
    classHighestAverage: variableDecimal(pdf.classHighestAverage),
    classLowestAverage: variableDecimal(pdf.classLowestAverage),
    classAverage: variableDecimal(pdf.classAverage),
    previousPeriodSummaries,
  };
  return createHash('sha256')
    .update(canonicalizeOfficialBulletinSnapshot(stableAcademicValue(academicContent)), 'utf8')
    .digest('hex');
}

export function createOfficialBulletinAcademicFingerprintV2(value: unknown): string {
  const record = value !== null && typeof value === 'object'
    ? value as Record<string, unknown>
    : null;
  if (!record) {
    throw new OfficialBulletinSnapshotV1Error(
      'INVALID_SNAPSHOT',
      '$',
      'cannot derive identity labels without a snapshot or PDF payload',
    );
  }
  const pdf = record.pdf !== null && typeof record.pdf === 'object'
    ? record.pdf as Record<string, unknown>
    : record;
  const school = pdf.school !== null && typeof pdf.school === 'object'
    ? pdf.school as Record<string, unknown>
    : null;
  const requiredText = (value: unknown, path: string): string => {
    if (typeof value !== 'string') {
      throw new OfficialBulletinSnapshotV1Error(
        'INVALID_SNAPSHOT',
        path,
        'must be a string to bind the identity label to the academic fingerprint',
      );
    }
    return value;
  };
  const schoolName = school
    ? school.officialName || school.name
    : pdf.schoolName;
  const identityLabels = {
    studentName: requiredText(pdf.studentName, '$.pdf.studentName'),
    schoolName: requiredText(schoolName, '$.pdf.school.officialName'),
    className: normalizeClassNameForDisplay(
      requiredText(pdf.className, '$.pdf.className'),
    ),
    schoolYearName: requiredText(pdf.schoolYearName, '$.pdf.schoolYearName'),
    termName: requiredText(pdf.termName, '$.pdf.termName'),
  };
  return createHash('sha256')
    .update(canonicalizeOfficialBulletinSnapshot({
      fingerprintVersion: 'ecoletrack.official-bulletin.academic-fingerprint.v2',
      academicFingerprintV1: createOfficialBulletinAcademicFingerprint(value),
      identityLabels,
    }), 'utf8')
    .digest('hex');
}

export function validateOfficialBulletinSnapshotV1(value: unknown): OfficialBulletinSnapshotV1 {
  const snapshot = exactObject(value, '$', SNAPSHOT_KEYS);
  if (snapshot.snapshotSchemaVersion !== OFFICIAL_BULLETIN_SNAPSHOT_SCHEMA_VERSION) {
    throw new OfficialBulletinSnapshotV1Error(
      'UNSUPPORTED_SCHEMA_VERSION',
      '$.snapshotSchemaVersion',
      'only official snapshot schema version 1 is supported',
    );
  }
  const schoolId = positiveInteger(snapshot.schoolId, '$.schoolId');
  const renderResources = validateRenderResources(snapshot.renderResources);
  const pdf = validatePdfData(snapshot.pdf);
  if ((pdf.school.logoPath !== null) !== (renderResources.logo !== null)) {
    invalid('$.renderResources.logo', 'must be present exactly when the snapshot has a logo path');
  }
  return deepCloneAndFreeze({
    snapshotSchemaVersion: OFFICIAL_BULLETIN_SNAPSHOT_SCHEMA_VERSION,
    schoolId,
    renderResources,
    pdf,
  });
}

export function assertOfficialBulletinSnapshotV1Identity(
  value: unknown,
  expected: OfficialBulletinSnapshotV1Identity,
): OfficialBulletinSnapshotV1 {
  const snapshot = validateOfficialBulletinSnapshotV1(value);
  const { pdf } = snapshot;
  if (
    snapshot.schoolId !== expected.schoolId
    || pdf.studentId !== expected.studentId
    || pdf.classId !== expected.classId
    || pdf.schoolYearId !== expected.academicYearId
    || pdf.termId !== expected.termId
    || (
      expected.sourceBulletinId != null
      && pdf.id !== expected.sourceBulletinId
    )
  ) {
    throw new OfficialBulletinSnapshotV1Error(
      'IDENTITY_MISMATCH',
      '$',
      'snapshot identity does not match the verified school, student, class, year, period, or source bulletin',
    );
  }
  return snapshot;
}

export function projectOfficialBulletinSnapshotV1(input: {
  readonly snapshot: unknown;
  readonly snapshotSchemaVersion: number;
}): OfficialBulletinPublicProjectionV1 | null {
  if (input.snapshotSchemaVersion !== OFFICIAL_BULLETIN_SNAPSHOT_SCHEMA_VERSION) return null;
  let snapshot: OfficialBulletinSnapshotV1;
  try {
    snapshot = validateOfficialBulletinSnapshotV1(input.snapshot);
  } catch (error) {
    if (error instanceof OfficialBulletinSnapshotV1Error) return null;
    throw error;
  }
  const school = snapshot.pdf.school.officialName || snapshot.pdf.school.name;
  const average = Number(snapshot.pdf.average.value);
  return Object.freeze({
    school,
    student: snapshot.pdf.studentName,
    class: normalizeClassNameForDisplay(snapshot.pdf.className),
    academicYear: snapshot.pdf.schoolYearName,
    period: snapshot.pdf.termName,
    generalAverage: formatOfficialBulletinPdfAverage(snapshot.pdf.average.value),
    rank: snapshot.pdf.rank,
    classStudentCount: snapshot.pdf.classStudentCount > 0
      ? snapshot.pdf.classStudentCount
      : null,
    promotionDecision: snapshot.pdf.promotionDecision
      ? formatPromotionDecisionForPdf(snapshot.pdf.promotionDecision)
      : '',
    sanctions: resolveOfficialBulletinPdfSanctions(average) ?? '',
    headAppreciation: resolveOfficialBulletinPdfHeadAppreciation(average) ?? '',
  });
}

export function projectOfficialBulletinPublicInformationV1(input: {
  readonly snapshot: unknown;
  readonly snapshotSchemaVersion: number;
  /** Supply only values already verified from the signed manifest and status ledger. */
  readonly officialNumber: string;
  readonly versionNumber: number;
  readonly status: OfficialBulletinPublicStatusV1;
}): OfficialBulletinPublicInformationV1 | null {
  const projection = projectOfficialBulletinSnapshotV1(input);
  if (
    !projection
    || !/^ETB-[0-9]{9}$/.test(input.officialNumber)
    || !Number.isSafeInteger(input.versionNumber)
    || input.versionNumber <= 0
    || !['valid', 'replaced', 'revoked'].includes(input.status)
  ) {
    return null;
  }
  return Object.freeze({
    ...projection,
    officialNumber: input.officialNumber,
    versionNumber: input.versionNumber,
    status: input.status,
  });
}
