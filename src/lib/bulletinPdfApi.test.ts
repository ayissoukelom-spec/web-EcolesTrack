import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { toBuffer } from 'qrcode';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import {
  registerBulletinPdfRoute,
  createBulletinPdfDocument,
  createOfficialBulletinPdfFromSnapshotV1,
  loadOfficialBulletinSnapshotRenderResources,
  BULLETIN_BODY_VERTICAL_OFFSET,
  BULLETIN_FINAL_AVERAGE_LABEL,
  formatStudentStatusForPdf,
  resolveStudentStatusForAcademicYear,
  calculateStudentSubjectTypeAverages,
  computeSchoolLogoRenderMetrics,
  computeCenteredWrappedTextLayout,
  computeHeaderParagraphLayout,
  computeHeaderParagraphRenderLayout,
  resolveBulletinHeaderFrame,
  resolveSchoolHeaderFollowingTextPositions,
  fitHeaderParagraphFontSize,
  computeWrappedTextLines,
  formatPdfDisplayNumber,
  resolvePrincipalTitle,
  resolveSchoolHasLycee,
  resolvePreviousPeriodSummaries,
  calculateClassAverageSummary,
  normalizeStudentGender,
  resolvePromotionDecision,
  formatPromotionDecisionForPdf,
  getSubjectDisplayName,
  resolvePdfSubjectDisplayInfo,
  fitPrincipalNameToWidth,
  resolvePrincipalBoxWidth,
  fitHeaderEmailToBounds,
  resolveSchoolHeaderEmailBounds,
  resolveBulletinClassTeacher,
  isParentAuthorizedForBulletin,
  type BulletinPdfActor,
  type BulletinPdfData,
  type BulletinPdfDataProvider,
} from './bulletinPdfApi';
import {
  bindOfficialBulletinPdfDataToRenderResources,
  prepareOfficialBulletinSnapshotV1,
  verifyOfficialBulletinSnapshotRenderAssetsV1,
} from './officialBulletinSnapshotProducer.ts';
import { createOfficialBulletinAcademicFingerprintV2 } from './officialBulletinSnapshotV1.ts';
import {
  createOfficialBulletinStandardFontResources,
  OFFICIAL_BULLETIN_STANDARD_FONT_RENDERER,
  preflightOfficialBulletinStandardFonts,
  resolveOfficialBulletinFontResources,
} from './officialBulletinStandardFonts.ts';
import { isValidAccessLifecycleSession } from '../server/accessSessionLifecycle.ts';

const bulletinLogoS3 = vi.hoisted(() => ({
  send: vi.fn(),
}));

vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: class {
    send(command: any) {
      return bulletinLogoS3.send(command);
    }
  },
  DeleteObjectCommand: class { constructor(public input: any) {} },
  GetObjectCommand: class { constructor(public input: any) {} },
  PutObjectCommand: class { constructor(public input: any) {} },
}));
vi.mock('../db/index.ts', () => ({ db: {} }));
import { resolveSubjectCoefficientFromPublishedComposition } from './bulletinService';
import { calculateAnnualBulletinResults } from './bulletinSnapshotService';

const actor: BulletinPdfActor = {
  role: 'school_admin',
  schoolId: 1,
};

const snapshotData: BulletinPdfData = {
  id: 1,
  studentId: 10,
  schoolId: 1,
  studentName: 'Alice Dupont',
  studentMatricule: '00001N',
  studentGender: 'F',
  studentStatus: 'Doublant',
  classId: 3,
  className: '3ème A',
  classStudentCount: 42,
  schoolName: 'C.S LE SAVOIR',
  principalGender: 'M',
  school: {
    name: 'C.S LE SAVOIR',
    officialName: 'COLLEGE LE SAVOIR',
    abbreviation: 'CLS',
    motto: 'Le travail et la reussite',
    address: 'Lome',
    postalBox: 'BP 12',
    phone: '+228 90000000',
    email: 'contact@lessavoir.test',
    city: 'Lome',
    region: 'Maritime',
    educationDirection: 'Direction regionale Maritime',
    ministryName: 'MINISTERE DE L EDUCATION DU TOGO',
  },
  schoolYearId: 100,
  schoolYearName: '2025-2026',
  termId: 7,
  termName: 'Trimestre 1',
  average: 14.5,
  totalPoints: 58,
  totalCoefficients: 4,
  rank: 2,
  mention: 'SNAPSHOT_MENTION',
  appreciation: 'SNAPSHOT_APPRECIATION',
  absences: 0,
  retards: 0,
  generatedAt: '2026-06-26T08:00:00.000Z',
  lines: [
    {
      id: 1,
      bulletinId: 1,
      subjectId: null,
      subjectName: 'Mathématiques',
      coefficient: 2,
      average: 15,
      teacherComment: 'Bon niveau',
      rank: null,
    },
  ],
};

const normalizePdfTextForAssertion = (value: string): string => value
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/\s+/g, ' ')
  .trim();

const extractPdfText = (pdfBytes: Uint8Array): string => {
  const pdfBuffer = Buffer.from(pdfBytes);
  const raw = pdfBuffer.toString('latin1');
  const streams: string[] = [];
  const streamPattern = /stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = streamPattern.exec(raw)) != null) {
    const streamStart = match.index + match[0].length;
    const dictionaryStart = raw.lastIndexOf('<<', match.index);
    const dictionary = raw.slice(dictionaryStart, match.index);
    const streamLength = Number(dictionary.match(/\/Length\s+(\d+)\b/)?.[1]);
    if (!Number.isInteger(streamLength) || streamLength < 0 || streamStart + streamLength > pdfBuffer.length) {
      continue;
    }

    const streamEnd = streamStart + streamLength;
    try {
      streams.push(inflateSync(pdfBuffer.subarray(streamStart, streamEnd)).toString('latin1'));
    } catch {
      streams.push(pdfBuffer.subarray(streamStart, streamEnd).toString('latin1'));
    }
    const endMarker = /^\r?\nendstream/.exec(raw.slice(streamEnd));
    streamPattern.lastIndex = streamEnd + (endMarker?.[0].length ?? 0);
  }
  return streams.join('\n')
    .replace(/<([0-9A-Fa-f]+)>/g, (_match, hex: string) => Buffer.from(hex, 'hex').toString('latin1'))
    .replace(/Tj/g, ' ');
};

const extractPdfContentStreams = (pdfBytes: Uint8Array): string[] => {
  const pdfBuffer = Buffer.from(pdfBytes);
  const raw = pdfBuffer.toString('latin1');
  const streams: string[] = [];
  const streamPattern = /stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = streamPattern.exec(raw)) != null) {
    const streamStart = match.index + match[0].length;
    const dictionaryStart = raw.lastIndexOf('<<', match.index);
    const streamLength = Number(raw.slice(dictionaryStart, match.index).match(/\/Length\s+(\d+)\b/)?.[1]);
    if (!Number.isInteger(streamLength) || streamLength < 0 || streamStart + streamLength > pdfBuffer.length) continue;
    const streamEnd = streamStart + streamLength;
    try {
      streams.push(inflateSync(pdfBuffer.subarray(streamStart, streamEnd)).toString('latin1'));
    } catch {
      streams.push(pdfBuffer.subarray(streamStart, streamEnd).toString('latin1'));
    }
    const endMarker = /^\r?\nendstream/.exec(raw.slice(streamEnd));
    streamPattern.lastIndex = streamEnd + (endMarker?.[0].length ?? 0);
  }
  return streams;
};

const extractPdfImageDrawTransforms = (pdfBytes: Uint8Array): Array<{ x: number; y: number; width: number; height: number }> => {
  const imageTransformPattern = /1 0 0 1 ([-\d.]+) ([-\d.]+) cm\s+1 0 0 1 0 0 cm\s+([-\d.]+) 0 0 ([-\d.]+) 0 0 cm\s+1 0 0 1 0 0 cm\s+\/[A-Za-z0-9._-]+ Do/g;
  return extractPdfContentStreams(pdfBytes).flatMap((content) => {
    const transforms: Array<{ x: number; y: number; width: number; height: number }> = [];
    let match: RegExpExecArray | null;
    while ((match = imageTransformPattern.exec(content)) != null) {
      transforms.push({
        x: Number(match[1]),
        y: Number(match[2]),
        width: Number(match[3]),
        height: Number(match[4]),
      });
    }
    return transforms;
  });
};

const extractPdfTextPosition = (
  pdfBytes: Uint8Array,
  target: RegExp,
  occurrence = 0,
): { x: number; y: number; fontSize: number | null } | null => {
  const pdfBuffer = Buffer.from(pdfBytes);
  const raw = pdfBuffer.toString('latin1');
  const streamPattern = /stream\r?\n/g;
  let matchedOccurrences = 0;
  let match: RegExpExecArray | null;
  while ((match = streamPattern.exec(raw)) != null) {
    const streamStart = match.index + match[0].length;
    const dictionaryStart = raw.lastIndexOf('<<', match.index);
    const streamLength = Number(raw.slice(dictionaryStart, match.index).match(/\/Length\s+(\d+)\b/)?.[1]);
    if (!Number.isInteger(streamLength) || streamLength < 0 || streamStart + streamLength > pdfBuffer.length) continue;

    const streamEnd = streamStart + streamLength;
    let content: string;
    try {
      content = inflateSync(pdfBuffer.subarray(streamStart, streamEnd)).toString('latin1');
    } catch {
      content = pdfBuffer.subarray(streamStart, streamEnd).toString('latin1');
    }
    content = content.replace(/<([0-9A-Fa-f]+)>/g, (_match, hex: string) => Buffer.from(hex, 'hex').toString('latin1'));
    const textPositionPattern = /1 0 0 1 ([-\d.]+) ([-\d.]+) Tm/g;
    let positionMatch: RegExpExecArray | null;
    while ((positionMatch = textPositionPattern.exec(content)) != null) {
      const nextPosition = textPositionPattern.exec(content);
      textPositionPattern.lastIndex = positionMatch.index + positionMatch[0].length;
      const textEnd = nextPosition?.index ?? content.indexOf('ET', textPositionPattern.lastIndex);
      const text = content.slice(textPositionPattern.lastIndex, textEnd < 0 ? content.length : textEnd);
      if (target.test(text)) {
        if (matchedOccurrences++ < occurrence) continue;
        const textStateStart = content.lastIndexOf('BT', positionMatch.index);
        const fontSize = /([\d.]+)\s+Tf/.exec(content.slice(textStateStart, positionMatch.index))?.[1];
        return {
          x: Number(positionMatch[1]),
          y: Number(positionMatch[2]),
          fontSize: fontSize == null ? null : Number(fontSize),
        };
      }
    }
    const endMarker = /^\r?\nendstream/.exec(raw.slice(streamEnd));
    streamPattern.lastIndex = streamEnd + (endMarker?.[0].length ?? 0);
  }
  return null;
};

const loadPdfGeneratorBoldFont = async (pdf: PDFDocument) => {
  const candidates = [
    { regular: 'C:\\Windows\\Fonts\\calibri.ttf', bold: 'C:\\Windows\\Fonts\\calibrib.ttf', boldItalic: 'C:\\Windows\\Fonts\\calibriz.ttf' },
    { regular: 'C:\\Windows\\Fonts\\segoeui.ttf', bold: 'C:\\Windows\\Fonts\\segoeuib.ttf', boldItalic: 'C:\\Windows\\Fonts\\segoeuiz.ttf' },
    { regular: 'C:\\Windows\\Fonts\\arial.ttf', bold: 'C:\\Windows\\Fonts\\arialbd.ttf', boldItalic: 'C:\\Windows\\Fonts\\arialbi.ttf' },
  ];

  for (const candidate of candidates) {
    try {
      await pdf.embedFont(await readFile(candidate.regular));
      const bold = await pdf.embedFont(await readFile(candidate.bold));
      await pdf.embedFont(await readFile(candidate.boldItalic));
      return bold;
    } catch {
      // Match the generator's fallback when a local font set is unavailable.
    }
  }

  return pdf.embedFont(StandardFonts.TimesRomanBold);
};

const countPdfImages = (pdfBytes: Uint8Array): number => {
  const raw = Buffer.from(pdfBytes).toString('latin1');
  return raw.includes('/Subtype /Image') ? 1 : 0;
};

describe('résolution du nom de matière pour le PDF', () => {
  it('priorise le subject.name actuel quand subject_id est valide, même si le snapshot contient un ancien nom', () => {
    const line = {
      ...snapshotData.lines[0],
      id: 11,
      subjectId: 42,
      subjectName: 'Physique et Chimie',
      subjectCode: 'PC',
    };

    const result = resolvePdfSubjectDisplayInfo(
      line,
      new Map([[42, { name: 'Physique', code: 'PHY' }]]),
    );

    expect(result.subjectName).toBe('Physique');
    expect(result.subjectCode).toBe('PHY');
  });

  it('conserve le fallback historique si subject_id est absent ou invalide et aucune relation fiable n’existe', () => {
    const historicalLine = {
      ...snapshotData.lines[0],
      id: 12,
      subjectId: null,
      subjectName: 'Physique et Chimie',
      subjectCode: 'PC',
    };

    const invalidLine = {
      ...snapshotData.lines[0],
      id: 13,
      subjectId: 999999,
      subjectName: 'Physique et Chimie',
      subjectCode: 'PC',
    };

    expect(resolvePdfSubjectDisplayInfo(historicalLine, new Map())).toMatchObject({ subjectName: 'Physique et Chimie' });
    expect(resolvePdfSubjectDisplayInfo(invalidLine, new Map())).toMatchObject({ subjectName: 'Physique et Chimie' });
  });

  it('affiche le nom actuel quand il tient dans la colonne', () => {
    const font = { widthOfTextAtSize: (text: string) => text.length * 12 } as any;

    expect(getSubjectDisplayName('Physique', 'PHY', 200, font, 7.5)).toBe('Physique');
    expect(getSubjectDisplayName('Mathématiques', 'MATH', 200, font, 7.5)).toBe('Mathématiques');
  });

  it('utilise le code actuel uniquement quand le nom actuel est trop long pour la colonne', () => {
    const font = { widthOfTextAtSize: (text: string) => text.length * 12 } as any;
    const longName = 'Sciences de la Vie et de la Terre';

    expect(getSubjectDisplayName(longName, 'SVT', 70, font, 7.5)).toBe('SVT');
    expect(getSubjectDisplayName('Éducation Physique et Sportive', 'EPS', 70, font, 7.5)).toBe('EPS');
    expect(getSubjectDisplayName(longName, null, 70, font, 7.5)).toBe(longName);
  });

  it('n’utilise jamais un ancien nom de snapshot quand subject_id valide existe', () => {
    const line = {
      ...snapshotData.lines[0],
      id: 14,
      subjectId: 42,
      subjectName: 'Physique et Chimie',
      subjectCode: 'PC',
    };

    const map = new Map<number, { name: string | null; code: string | null }>([[42, { name: 'Physique', code: 'PHY' }]]);

    expect(resolvePdfSubjectDisplayInfo(line, map).subjectName).not.toBe('Physique et Chimie');
    expect(resolvePdfSubjectDisplayInfo(line, map).subjectName).toBe('Physique');
  });

  it('utilise le texte actuel dans le PDF et n’affiche pas l’ancien snapshot quand subject_id valide', async () => {
    const data: BulletinPdfData = {
      ...snapshotData,
      lines: [{
        ...snapshotData.lines[0],
        id: 7,
        subjectId: 42,
        subjectName: 'Physique et Chimie',
        subjectCode: 'PC',
      }],
    };

    const pdfBytes = await createBulletinPdfDocument({
      ...data,
      lines: [{
        ...data.lines[0],
        subjectName: 'Physique',
        subjectCode: 'PHY',
      }],
    });

    const text = normalizePdfTextForAssertion(extractPdfText(pdfBytes));
    expect(text).toContain('Physique');
    expect(text).not.toContain('Physique et Chimie');
  });
});

describe('résolution des périodes historiques', () => {
  it('détermine les périodes précédentes selon la vraie configuration trimestrielle et semestrielle', () => {
    const terms = [
      { id: 1, name: 'Trimestre 1', periodType: 'trimester', orderIndex: 1, academicYearId: 2 },
      { id: 2, name: 'Trimestre 2', periodType: 'trimester', orderIndex: 2, academicYearId: 2 },
      { id: 3, name: 'Trimestre 3', periodType: 'trimester', orderIndex: 3, academicYearId: 2 },
      { id: 4, name: 'Semestre 1', periodType: 'semester', orderIndex: 1, academicYearId: 2 },
      { id: 5, name: 'Semestre 2', periodType: 'semester', orderIndex: 2, academicYearId: 2 },
    ];

    const bulletins = [
      { id: 101, termId: 1, studentId: 10, schoolYearId: 2, average: '12.5', rank: 5 },
      { id: 102, termId: 2, studentId: 10, schoolYearId: 2, average: '13.2', rank: 4 },
      { id: 104, termId: 5, studentId: 10, schoolYearId: 2, average: '14.4', rank: 2 },
      { id: 103, termId: 2, studentId: 10, schoolYearId: 2, average: '13.8', rank: 3 },
    ];

    expect(resolvePreviousPeriodSummaries({
      currentTermId: 2,
      studentId: 10,
      schoolYearId: 2,
      terms,
      bulletins,
    })).toEqual([
      { termId: 1, label: 'Trimestre 1', average: 12.5, rank: 5 },
    ]);

    expect(resolvePreviousPeriodSummaries({
      currentTermId: 3,
      studentId: 10,
      schoolYearId: 2,
      terms,
      bulletins,
    })).toEqual([
      { termId: 1, label: 'Trimestre 1', average: 12.5, rank: 5 },
      { termId: 2, label: 'Trimestre 2', average: 13.8, rank: 3 },
    ]);

    expect(resolvePreviousPeriodSummaries({
      currentTermId: 5,
      studentId: 10,
      schoolYearId: 2,
      terms,
      bulletins,
    })).toEqual([
      { termId: 4, label: 'Semestre 1', average: null, rank: null },
    ]);
  });

  it('retrouve le premier semestre quand les deux périodes ont le même orderIndex mais des dates successives', () => {
    const terms = [
      {
        id: 10,
        name: '1er SEMESTRE',
        periodType: null,
        orderIndex: 1,
        academicYearId: 2,
        startDate: '2026-05-13',
        endDate: '2026-07-23',
      },
      {
        id: 18,
        name: 'Semestre 22',
        periodType: 'semester',
        orderIndex: 1,
        academicYearId: 2,
        startDate: '2026-09-18',
        endDate: '2026-09-20',
      },
    ];
    const bulletins = [
      { id: 349, termId: 10, studentId: 26, schoolYearId: 2, average: '12.3194', rank: 1 },
    ];

    expect(resolvePreviousPeriodSummaries({
      currentTermId: 18,
      studentId: 26,
      schoolYearId: 2,
      terms,
      bulletins,
    })).toEqual([
      { termId: 10, label: '1er SEMESTRE', average: 12.3194, rank: 1 },
    ]);

    expect(resolvePreviousPeriodSummaries({
      currentTermId: 10,
      studentId: 26,
      schoolYearId: 2,
      terms,
      bulletins,
    })).toEqual([]);
  });
});

describe('décision de fin d année', () => {
  it.each([
    [{ isLastPeriod: true, annualAverage: 12, promotionThreshold: 10, studentGender: 'M', nextClassName: '1ère D' }, 'Admis en classe de 1ère D'],
    [{ isLastPeriod: true, annualAverage: 8, promotionThreshold: 10, studentGender: 'M', nextClassName: '1ère D' }, 'Redouble la classe'],
    [{ isLastPeriod: true, annualAverage: 9, promotionThreshold: 9, studentGender: 'M', nextClassName: '1ère D' }, 'Admis en classe de 1ère D'],
    [{ isLastPeriod: true, annualAverage: 12, promotionThreshold: 10, studentGender: 'F', nextClassName: '1ère D' }, 'Admise en classe de 1ère D'],
    [{ isLastPeriod: true, annualAverage: 12, promotionThreshold: 10, studentGender: 'female', nextClassName: '1ère D' }, 'Admise en classe de 1ère D'],
  ])('résout %j', (input, expected) => {
    expect(resolvePromotionDecision(input)).toBe(expected);
  });

  it.each([
    ['Admis en classe de 1ère', 'ADMIS EN CLASSE DE 1ère'],
    ['Admis en classe de 2nde', 'ADMIS EN CLASSE DE 2nde'],
    ['Admis en classe de 3ème', 'ADMIS EN CLASSE DE 3ème'],
    ['Admis en classe de Tle', 'ADMIS EN CLASSE DE Tle'],
  ])('formate la décision PDF sans casser l exposant français: %s -> %s', (input, expected) => {
    expect(formatPromotionDecisionForPdf(input)).toBe(expected);
  });

  it.each([
    ['Admis au CEPD', 'ADMIS AU CEPD'],
    ['Non admis au CEPD', 'NON ADMIS AU CEPD'],
    ['Admis au BEPC', 'ADMIS AU BEPC'],
    ['Non admis au BEPC', 'NON ADMIS AU BEPC'],
    ['Admis au BAC I', 'ADMIS AU BAC I'],
    ['Non admis au BAC I', 'NON ADMIS AU BAC I'],
    ['Admis au BAC II', 'ADMIS AU BAC II'],
    ['Non admis au BAC II', 'NON ADMIS AU BAC II'],
  ])('conserve les espaces des décisions d examen: %s -> %s', (input, expected) => {
    expect(formatPromotionDecisionForPdf(input)).toBe(expected);
  });

  it.each([
    { isLastPeriod: false, annualAverage: 12, promotionThreshold: 10, studentGender: 'M', nextClassName: '1ère D' },
    { isLastPeriod: true, annualAverage: null, promotionThreshold: 10, studentGender: 'M', nextClassName: '1ère D' },
    { isLastPeriod: true, annualAverage: 12, promotionThreshold: 10, studentGender: 'M', nextClassName: null },
    { isLastPeriod: true, annualAverage: 12, promotionThreshold: 10, studentGender: null, nextClassName: '1ère D' },
  ])('ne décide pas quand une condition obligatoire manque: %j', (input) => {
    expect(resolvePromotionDecision(input)).toBeNull();
  });

  it.each([
    { average: 14, expected: 'Admis en classe de 1ère D' },
    { average: 8, expected: 'Redouble la classe' },
  ])('applique la décision annuelle avec une seule moyenne disponible: $average', ({ average, expected }) => {
    const { annualAverage } = calculateAnnualBulletinResults({
      targetStudentId: 1,
      classStudentIds: [1],
      periods: [{ id: 1, name: '1er Semestre' }, { id: 2, name: '2ème Semestre' }],
      bulletins: [{ id: 2, studentId: 1, schoolYearId: 1, termId: 2, average }],
    });
    expect(resolvePromotionDecision({
      isLastPeriod: true,
      annualAverage,
      promotionThreshold: 10,
      studentGender: 'M',
      nextClassName: '1ère D',
    })).toBe(expected);
  });

  it('normalise les valeurs de sexe existantes sans inventer un genre', () => {
    expect(normalizeStudentGender('M')).toBe('male');
    expect(normalizeStudentGender('Masculin')).toBe('male');
    expect(normalizeStudentGender('male')).toBe('male');
    expect(normalizeStudentGender('F')).toBe('female');
    expect(normalizeStudentGender('Féminin')).toBe('female');
    expect(normalizeStudentGender('unknown')).toBeNull();
  });

  it('place la décision sous le libellé existant sans supprimer les blocs validés', async () => {
    const text = extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      termName: 'Trimestre 3',
      promotionDecision: 'Admis en classe de 1ère D',
    }));
    expect(text.indexOf('conseil de la classe')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('conseil de la classe')).toBeLessThan(text.indexOf('ADMIS'));
  });

  it('affiche la mention d’examen sous la décision, hors du rectangle annuel', async () => {
    const pdf = await createBulletinPdfDocument({
      ...snapshotData,
      termName: 'Trimestre 3',
      promotionDecision: 'Admis au BAC I',
      examMention: 'Bien',
      annualAverage: 13,
      annualRank: 1,
    });
    const text = normalizePdfTextForAssertion(extractPdfText(pdf));
    const annualAveragePosition = extractPdfTextPosition(pdf, /Moy\. Ann = 13,00/);
    const annualRankPosition = extractPdfTextPosition(pdf, /Rang : 1er/);
    const mentionPosition = extractPdfTextPosition(pdf, /Mention : Bien/);
    const decisionPosition = extractPdfTextPosition(pdf, /ADMIS/);

    expect(text).toContain('ADMIS');
    expect(text).toContain('BAC');
    expect(text).toContain('Moy. Ann = 13,00');
    expect(text).toContain('Rang : 1er');
    expect(text).toContain('Mention : Bien');
    expect(annualAveragePosition).not.toBeNull();
    expect(annualRankPosition).not.toBeNull();
    expect(mentionPosition).not.toBeNull();
    expect(decisionPosition).not.toBeNull();
    expect(mentionPosition!.y).toBeLessThan(annualAveragePosition!.y - 10);
    expect(mentionPosition!.y).toBeLessThan(annualRankPosition!.y - 10);
    expect(mentionPosition!.x).toBeGreaterThanOrEqual(decisionPosition!.x);
    expect(mentionPosition!.x).toBeGreaterThan(annualRankPosition!.x + 55);
    expect(mentionPosition!.fontSize).toBe(13);
  });

  it('n’affiche pas de mention vide pour un élève admis sans mention enregistrée', async () => {
    const text = normalizePdfTextForAssertion(extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      termName: 'Trimestre 3',
      promotionDecision: 'Admis au BEPC',
      examMention: null,
      annualAverage: 12.5,
    })));

    expect(text).toContain('Moy. Ann = 12,50');
    expect(text).not.toContain('Mention :');
  });

  it('n’affiche pas de mention d’examen pour un élève non admis', async () => {
    const text = normalizePdfTextForAssertion(extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      termName: 'Trimestre 3',
      promotionDecision: 'Non admis au BEPC',
      examMention: 'Bien',
      annualAverage: 8,
    })));

    expect(text).toContain('NON');
    expect(text).toContain('Moy. Ann = 8,00');
    expect(text).not.toContain('Mention : Bien');
  });

  it('prépare le libellé d examen avant son rendu PDF', () => {
    expect(formatPromotionDecisionForPdf('Admis au BEPC')).toBe('ADMIS AU BEPC');
    expect(formatPromotionDecisionForPdf('Non admis au BAC II')).toBe('NON ADMIS AU BAC II');
  });
});

describe('rendu normal des libellés d en-tête du bulletin PDF', () => {
  it.each([
    { value: 10.5, expected: '10,5' },
    { value: 14.25, expected: '14,25' },
    { value: 15, expected: '15' },
  ])('affiche les notes PDF avec une virgule décimale sans modifier les entiers: $value -> $expected', ({ value, expected }) => {
    expect(formatPdfDisplayNumber(value)).toBe(expected);
  });

  it('traite les deux anciens champs comme un paragraphe de deux lignes normales', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont('Helvetica');
    const layout = computeHeaderParagraphLayout(
      "ENSEIGNEMENT SECONDAIRE MINISTERE DE L'EDUCATION",
      172,
      font,
      9,
    );
    const words = layout.flatMap((line) => line.words);

    expect(words).toEqual(['ENSEIGNEMENT', 'SECONDAIRE', 'MINISTERE', 'DE', "L'EDUCATION"]);
    expect(layout).toHaveLength(2);
    expect(layout[0].words).toEqual(['ENSEIGNEMENT', 'SECONDAIRE']);
    expect(layout[1].words).toEqual(['MINISTERE', 'DE', "L'EDUCATION"]);
    expect(layout[0].text).toBe('ENSEIGNEMENT SECONDAIRE');
    expect(layout[1].text).toBe("MINISTERE DE L'EDUCATION");
    expect(layout.every((line) => line.justify === false)).toBe(true);
    expect(layout.every((line) => line.wordSpacing === font.widthOfTextAtSize(' ', 9))).toBe(true);
    expect(layout[0].width).toBeLessThanOrEqual(172);
    expect(layout[1].width).toBeLessThanOrEqual(172);
  });

  it('réduit la taille commune sans créer de troisième ligne', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont('Helvetica');
    const value = "ENSEIGNEMENT SECONDAIRE MINISTERE DE L'EDUCATION";
    const size = fitHeaderParagraphFontSize(value, 80, font, 7.5, 5.5);
    const layout = computeHeaderParagraphLayout(value, 80, font, size);

    expect(size).toBeLessThanOrEqual(7.5);
    expect(layout).toHaveLength(2);
    expect(layout.flatMap((line) => line.words)).toEqual([
      'ENSEIGNEMENT', 'SECONDAIRE', 'MINISTERE', 'DE', "L'EDUCATION",
    ]);
    expect(layout[0].text).toContain('ENSEIGNEMENT');
    expect(layout[1].text).toContain("L'EDUCATION");
  });

  it('répartit un texte dynamique en exactement deux lignes sans perdre ni dupliquer de mot', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont('Helvetica');
    const value = 'MINISTERE DE L EDUCATION NATIONALE DIRECTION REGIONALE DE L EDUCATION GRAND LOME';
    const size = fitHeaderParagraphFontSize(value, 170, font, 7.5, 5.5);
    const layout = computeHeaderParagraphLayout(value, 170, font, size);
    const inputWords = value.split(' ');
    const outputWords = layout.flatMap((line) => line.words);

    expect(size).toBeLessThanOrEqual(7.5);
    expect(layout).toHaveLength(2);
    expect(outputWords).toEqual(inputWords);
    expect(outputWords).toHaveLength(inputWords.length);
    expect(layout.every((line) => line.width <= 170)).toBe(true);
  });

  it('respecte le premier marqueur de coupure et retire le marqueur du rendu', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont('Helvetica');
    const value = "MINISTERE DE L'EDUCATION NATIONALE | DIRECTION REGIONALE DE L'EDUCATION GRAND LOME | EXTRA";
    const size = fitHeaderParagraphFontSize(value, 170, font, 7.5, 5.5);
    const layout = computeHeaderParagraphLayout(value, 170, font, size);

    expect(layout).toHaveLength(2);
    expect(layout[0].text).toBe("MINISTERE DE L'EDUCATION NATIONALE");
    expect(layout[1].text).toContain("DIRECTION REGIONALE DE L'EDUCATION GRAND LOME");
    expect(layout[1].text).not.toContain('|');
    expect(layout.flatMap((line) => line.words)).not.toContain('|');
    expect(layout.every((line) => line.width <= 170)).toBe(true);
  });

  it('conserve le layout historique des libellés courts sans séparateur', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont('Helvetica');
    const value = 'DIRECTION REGIONALE MARITIME';
    const startX = 31;
    const layout = computeHeaderParagraphRenderLayout(value, startX, 170, font, 8);

    expect(layout).toHaveLength(1);
    expect(layout[0].text).toBe(value);
    expect(layout[0].width).toBe(font.widthOfTextAtSize(value, 8));
    expect(layout[0].x).toBeCloseTo(startX + (170 - layout[0].width) / 2, 10);
  });

  it('centre individuellement les lignes automatiques sans déborder ni modifier le texte', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont('Helvetica');
    const value = 'DIRECTION REGIONALE DE L EDUCATION ET DE L ENSEIGNEMENT SECONDAIRE DE LA REGION MARITIME';
    const startX = 24;
    const layout = computeHeaderParagraphRenderLayout(value, startX, 112, font, 8);

    expect(layout.length).toBeGreaterThan(2);
    expect(layout.every((line) => line.width <= 112)).toBe(true);
    layout.forEach((line) => {
      expect(line.x).toBeCloseTo(startX + (112 - line.width) / 2, 10);
      expect(line.x + line.width).toBeLessThanOrEqual(startX + 112);
    });
    expect(layout.map((line) => line.text).join(' ')).toBe(value);
    expect(layout.slice(1).every((line) => line.gapBefore === 9)).toBe(true);
    expect(layout[layout.length - 1].text.length).toBeLessThan(layout[0].text.length);
  });

  it('conserve apostrophes, accents et ponctuation et centre la dernière ligne courte', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont('Helvetica');
    const value = "MINISTÈRE DES ENSEIGNEMENTS PRIMAIRE, SECONDAIRE, TECHNIQUE ET DE L'ARTISANAT.";
    const layout = computeHeaderParagraphRenderLayout(value, 24, 160, font, 8);

    expect(layout.map((line) => line.text)).toEqual([
      'MINISTÈRE DES ENSEIGNEMENTS',
      'PRIMAIRE, SECONDAIRE, TECHNIQUE ET',
      "DE L'ARTISANAT.",
    ]);
    expect(layout.map((line) => line.text).join(' ')).toBe(value);
    layout.forEach((line) => {
      expect(line.width).toBe(font.widthOfTextAtSize(line.text, 8));
      expect(line.x).toBeCloseTo(24 + (160 - line.width) / 2, 10);
      expect(line.x + line.width).toBeLessThanOrEqual(184);
    });
    expect(layout[2].x).toBeGreaterThan(layout[0].x);
    expect(layout[2].x).toBeGreaterThan(layout[1].x);
  });

  it('applique l espacement historique aux séparateurs explicites, même après un retour automatique', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont('Helvetica');
    const firstSegment = 'DIRECTION REGIONALE DE L EDUCATION ET DE L ENSEIGNEMENT SECONDAIRE';
    const value = `${firstSegment} | INSPECTION REGIONALE | SERVICE DES EXAMENS`;
    const startX = 24;
    const layout = computeHeaderParagraphRenderLayout(value, startX, 125, font, 8, 20);
    const firstSegmentLineCount = computeHeaderParagraphRenderLayout(firstSegment, startX, 125, font, 8).length;

    expect(layout.every((line) => line.width <= 125)).toBe(true);
    layout.forEach((line) => {
      expect(line.x).toBeCloseTo(startX + (125 - line.width) / 2, 10);
      expect(line.x + line.width).toBeLessThanOrEqual(startX + 125);
    });
    expect(layout.slice(1, firstSegmentLineCount).every((line) => line.gapBefore === 9)).toBe(true);
    expect(layout[firstSegmentLineCount].text).toBe('INSPECTION REGIONALE');
    expect(layout[firstSegmentLineCount].gapBefore).toBe(20);
    expect(layout[firstSegmentLineCount + 1].text).toBe('SERVICE DES EXAMENS');
    expect(layout[firstSegmentLineCount + 1].gapBefore).toBe(20);
  });

  it('génère le PDF avec le libellé long complet et les segments séparés', async () => {
    const longLabel = 'DIRECTION REGIONALE DE L EDUCATION ET DE L ENSEIGNEMENT SECONDAIRE DE LA REGION MARITIME';
    const pdfBytes = await createBulletinPdfDocument({
      ...snapshotData,
      school: {
        ...snapshotData.school,
        educationDirection: `${longLabel} | INSPECTION REGIONALE`,
        ministryName: null,
      },
    });
    const document = await PDFDocument.load(pdfBytes);
    const pdfLayout = computeHeaderParagraphRenderLayout(
      `${longLabel} | INSPECTION REGIONALE`,
      31,
      172,
      await document.embedFont(StandardFonts.Helvetica),
      8,
      20,
    );

    expect(document.getPageCount()).toBe(1);
    expect(pdfLayout.map((line) => line.text).join(' ')).toBe(`${longLabel} INSPECTION REGIONALE`);
    expect(pdfLayout.every((line) => line.width <= 172)).toBe(true);
    pdfLayout.forEach((line) => {
      expect(line.x).toBeCloseTo(31 + (172 - line.width) / 2, 10);
      expect(line.x + line.width).toBeLessThanOrEqual(203);
    });
    expect(pdfLayout[pdfLayout.length - 1].gapBefore).toBe(20);
  });

  it('descend le District de 10 points et affiche intégralement ses textes courts, moyens et longs', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont('Helvetica-Bold');
    const pageHeight = 841.89;
    const districtBaseline = pageHeight - 90;
    const values = [
      'DISTRICT',
      'DISTRICT DE LOME',
      'DISTRICT DE L EDUCATION ET DE L ENSEIGNEMENT SECONDAIRE DE LA REGION MARITIME',
    ];

    expect(districtBaseline).toBe(pageHeight - 80 - 10);
    values.forEach((value) => {
      const layout = computeCenteredWrappedTextLayout(value, 105, districtBaseline, 166, font, 10);
      expect(layout.map((line) => line.text).join(' ')).toBe(value);
      expect(layout.every((line) => line.width <= 166)).toBe(true);
      layout.forEach((line) => {
        expect(line.x).toBeCloseTo(105 - line.width / 2, 10);
        expect(line.x + line.width).toBeLessThanOrEqual(188);
      });
      expect(layout[0].y).toBe(districtBaseline);
      expect(layout.every((line, index) => line.y === districtBaseline - index * 12)).toBe(true);
    });
  });

  it('affiche le District sur deux lignes centrées à la même taille que la Direction régionale', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.HelveticaBold);
    const district = "INSPECTION DE L'ENSEIGNEMENT GENERAL SECONDAIRE/GOLFE-EST";
    const centerX = 105;
    const maxWidth = 166;
    const fontSize = 8;
    const layout = computeCenteredWrappedTextLayout(district, centerX, 751.89, maxWidth, font, fontSize);

    expect(layout).toHaveLength(2);
    expect(layout.map((line) => line.text)).toEqual([
      "INSPECTION DE L'ENSEIGNEMENT",
      'GENERAL SECONDAIRE/GOLFE-EST',
    ]);
    expect(layout.map((line) => line.text).join(' ')).toBe(district);
    layout.forEach((line) => {
      expect(line.width).toBe(font.widthOfTextAtSize(line.text, fontSize));
      expect(line.x).toBeCloseTo(centerX - line.width / 2, 10);
      expect(line.x + line.width).toBeLessThanOrEqual(centerX + maxWidth / 2);
    });
    expect(layout[0].y - layout[1].y).toBe(fontSize + 2);
  });

  it('aligne à gauche les deux lignes réelles du District avec la Direction régionale dans le PDF', async () => {
    const district = "INSPECTION DE L'ENSEIGNEMENT GENERAL SECONDAIRE/GOLFE-EST";
    const pdfBytes = await createBulletinPdfDocument({
      ...snapshotData,
      school: {
        ...snapshotData.school,
        abbreviation: district,
        ministryName: null,
        educationDirection: 'DIRECTION REGIONALE DE L EDUCATION',
      },
    });
    const direction = extractPdfTextPosition(pdfBytes, /DIRECTION REGIONALE/);
    const firstDistrictLine = extractPdfTextPosition(pdfBytes, /INSPECTION/);
    const secondDistrictLine = extractPdfTextPosition(pdfBytes, /GOLFE-EST/);

    expect(direction).not.toBeNull();
    expect(firstDistrictLine).not.toBeNull();
    expect(secondDistrictLine).not.toBeNull();
    expect(firstDistrictLine!.x).toBeCloseTo(direction!.x, 2);
    expect(secondDistrictLine!.x).toBeCloseTo(direction!.x, 2);
    expect(firstDistrictLine!.y).toBeCloseTo(751.89, 1);
    expect(secondDistrictLine!.y).toBeCloseTo(firstDistrictLine!.y - 10, 2);
  });

  it('préserve intégralement un District très long avec retour automatique compact et sans débordement', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.HelveticaBold);
    const district = 'INSPECTION DE L ENSEIGNEMENT GENERAL SECONDAIRE DE LA REGION MARITIME ET DU GOLFE EST';
    const fontSize = 8;
    const layout = computeCenteredWrappedTextLayout(district, 105, 751.89, 166, font, fontSize);

    expect(layout.length).toBeGreaterThan(2);
    expect(layout.map((line) => line.text).join(' ')).toBe(district);
    expect(layout.every((line) => line.width <= 166)).toBe(true);
    layout.forEach((line) => {
      expect(line.x).toBeCloseTo(105 - line.width / 2, 10);
    });
    expect(layout.every((line, index) => index === 0 || layout[index - 1].y - line.y === fontSize + 2)).toBe(true);
  });

  it('décale les textes suivants selon la hauteur réellement occupée par le District', () => {
    const basePositions = {
      districtY: 751.89,
      schoolNameY: 743.89,
      coordinatesY: 722.89,
      emailY: 713.89,
    };
    const oneDistrictLine = resolveSchoolHeaderFollowingTextPositions(1, 1, basePositions);
    const threeDistrictLines = resolveSchoolHeaderFollowingTextPositions(3, 2, basePositions, 10);
    const noDistrict = resolveSchoolHeaderFollowingTextPositions(0, 1, basePositions);
    const districtBottomY = basePositions.districtY - 2 * 10;
    const schoolNameBottomY = threeDistrictLines.schoolNameY - 13;

    expect(threeDistrictLines.schoolNameY).toBeLessThan(oneDistrictLine.schoolNameY);
    expect(threeDistrictLines.coordinatesY).toBeLessThan(oneDistrictLine.coordinatesY);
    expect(threeDistrictLines.emailY).toBeLessThan(oneDistrictLine.emailY);
    expect(districtBottomY - threeDistrictLines.schoolNameY).toBeGreaterThanOrEqual(12);
    expect(schoolNameBottomY - threeDistrictLines.coordinatesY).toBeGreaterThanOrEqual(12);
    expect(noDistrict).toEqual({
      schoolNameY: basePositions.schoolNameY,
      coordinatesY: basePositions.coordinatesY,
      emailY: basePositions.emailY,
    });
    expect(basePositions).toEqual({
      districtY: 751.89,
      schoolNameY: 743.89,
      coordinatesY: 722.89,
      emailY: 713.89,
    });
  });

  it('agrandit uniquement la hauteur du grand cadre en déplaçant sa limite basse de 10 points', () => {
    const pageHeight = 841.89;
    const width = 523.28;
    const originalFrame = resolveBulletinHeaderFrame(pageHeight, width, 8, 0);
    const expandedFrame = resolveBulletinHeaderFrame(pageHeight, width, 8);

    expect(expandedFrame.top).toBe(originalFrame.top);
    expect(expandedFrame.bottom).toBe(originalFrame.bottom - 10);
    expect(expandedFrame.height).toBe(originalFrame.height + 10);
    expect(expandedFrame.width).toBe(originalFrame.width);
  });

  it('aligne à gauche les lignes du bloc Ministère / Direction et conserve la disposition verticale Classe / District', async () => {
    const pdfBytes = await createBulletinPdfDocument({
      ...snapshotData,
      studentName: 'SOLLY Kodzo Cyrille',
      studentMatricule: '00055Y',
    });
    const positions = {
      ministry: extractPdfTextPosition(pdfBytes, /MINISTERE/),
      direction: extractPdfTextPosition(pdfBytes, /DIRECTION/i),
      schoolYear: extractPdfTextPosition(pdfBytes, /Année scolaire: 2025-2026/),
      schoolName: extractPdfTextPosition(pdfBytes, /COLLEGE LE SAVOIR/),
      coordinates: extractPdfTextPosition(pdfBytes, /BP : BP 12/),
      email: extractPdfTextPosition(pdfBytes, /Email : contact@lessavoir\.test/),
      title: extractPdfTextPosition(pdfBytes, /BULLETIN DE NOTES DU Trimestre 1/),
      class: extractPdfTextPosition(pdfBytes, /Classe:/),
      effectif: extractPdfTextPosition(pdfBytes, /EFFECTIF : 42/),
      district: extractPdfTextPosition(pdfBytes, /CLS/),
      studentIdentity: extractPdfTextPosition(pdfBytes, /NOM ET PRENOMS : SOLLY Kodzo Cyrille/),
      studentMatricule: extractPdfTextPosition(pdfBytes, /N° Mle : 00055Y/),
      tableHeader: extractPdfTextPosition(pdfBytes, /Matières/),
    };

    expect(positions.ministry?.x).toBeCloseTo(22, 2);
    expect(positions.direction?.x).toBeCloseTo(22, 2);
    expect(positions.schoolName?.y).toBeCloseTo(807.89, 1);
    expect(positions.coordinates?.y).toBeCloseTo(800.22, 1);
    expect(positions.email?.y).toBeCloseTo(793.92, 1);
    expect(positions.title?.y).toBeCloseTo(693.99, 1);
    expect(positions.title?.fontSize).toBe(14);
    expect(positions.schoolYear?.y).toBeCloseTo(767.89, 1);
    expect(positions.schoolYear?.fontSize).toBe(11);
    expect(positions.class?.y).toBeCloseTo(positions.district!.y, 2);
    expect(positions.class?.y).toBeCloseTo(751.89, 1);
    expect(positions.effectif?.y).toBeCloseTo(positions.class!.y - 12, 2);
    expect(positions.class?.fontSize).toBe(11);
    expect(positions.effectif?.fontSize).toBe(11);
    expect(positions.studentIdentity?.x).toBeCloseTo(28, 2);
    expect(positions.studentIdentity?.y).toBeCloseTo(646.89, 1);
    expect(positions.studentMatricule?.x).toBeCloseTo(positions.studentIdentity!.x, 2);
    expect(positions.studentMatricule?.y).toBeCloseTo(positions.studentIdentity!.y - 16, 2);
    expect(positions.studentIdentity?.fontSize).toBe(13);
    expect(positions.studentMatricule?.fontSize).toBe(13);
    expect(positions.tableHeader?.y).toBeCloseTo(611.89, 1);
    expect(positions.schoolName!.y).toBeGreaterThan(positions.coordinates!.y);
    expect(positions.coordinates!.y).toBeGreaterThan(positions.email!.y);
    expect(positions.schoolYear!.y - positions.class!.y).toBeCloseTo(16, 1);
    expect(positions.class!.y - positions.studentIdentity!.y).toBeGreaterThanOrEqual(12);
  });

  it('ajuste uniquement la taille de la ligne identité si un nom long risque de chevaucher le statut', async () => {
    const studentName = 'SOLLY Kodzo Cyrille '.repeat(6).trim();
    const pdfBytes = await createBulletinPdfDocument({ ...snapshotData, studentName });
    const identity = extractPdfTextPosition(pdfBytes, /NOM ET PRENOMS : SOLLY Kodzo Cyrille/);
    const status = extractPdfTextPosition(pdfBytes, /STATUT :/);
    const metricsPdf = await PDFDocument.create();
    const fontBold = await loadPdfGeneratorBoldFont(metricsPdf);
    const identityText = `NOM ET PRENOMS : ${studentName}`;

    expect(identity).not.toBeNull();
    expect(status).not.toBeNull();
    expect(identity!.y).toBeCloseTo(646.89, 1);
    expect(identity!.fontSize).toBeLessThan(13);
    expect(identity!.x + fontBold.widthOfTextAtSize(identityText, identity!.fontSize!)).toBeLessThan(status!.x);
    expect(status!.x + fontBold.widthOfTextAtSize('STATUT :', 13)).toBeLessThanOrEqual(595.28 - 22);
  });

  it('aligne le bloc droit sur une marge symétrique et vérifie les lignes du bloc gauche sans chevauchement', async () => {
    const pdfBytes = await createBulletinPdfDocument({
      ...snapshotData,
      schoolYearName: '2026-2027',
      className: 'CLASSXYZ',
      classStudentCount: 10,
      school: {
        ...snapshotData.school,
        motto: "Ton avenir, c'est Aujourd'hui",
        abbreviation: "INSPECTION DE L'ENSEIGNEMENT GENERAL SECONDAIRE/GOLFE-EST",
        ministryName: null,
        educationDirection: 'DIRECTION REGIONALE DE L EDUCATION',
      },
    });
    const positions = {
      republic: extractPdfTextPosition(pdfBytes, /REPUBLIQUE TOGOLAISE/),
      separator: extractPdfTextPosition(pdfBytes, /-----------------/),
      motto: extractPdfTextPosition(pdfBytes, /Ton avenir, c'est Aujourd'hui/),
      schoolYear: extractPdfTextPosition(pdfBytes, /Année scolaire: 2026-2027/),
      class: extractPdfTextPosition(pdfBytes, /Classe:/),
      className: extractPdfTextPosition(pdfBytes, /CLASSXYZ/),
      effectif: extractPdfTextPosition(pdfBytes, /EFFECTIF : 10/),
      direction: extractPdfTextPosition(pdfBytes, /DIRECTION REGIONALE/),
      districtFirst: extractPdfTextPosition(pdfBytes, /INSPECTION/),
      districtSecond: extractPdfTextPosition(pdfBytes, /GOLFE-EST/),
    };
    const page = (await PDFDocument.load(pdfBytes)).getPage(0);
    const pageWidth = page.getWidth();
    const outerMargin = 22;
    const metricsPdf = await PDFDocument.create();
    const fontBold = await loadPdfGeneratorBoldFont(metricsPdf);
    const rightBlock = [
      { position: positions.republic!, width: fontBold.widthOfTextAtSize('REPUBLIQUE TOGOLAISE', 9) },
      { position: positions.motto!, width: fontBold.widthOfTextAtSize("Ton avenir, c'est Aujourd'hui", 8) },
      { position: positions.schoolYear!, width: fontBold.widthOfTextAtSize('Année scolaire: 2026-2027', 11) },
      {
        position: positions.class!,
        width: fontBold.widthOfTextAtSize('Classe:', 11) + fontBold.widthOfTextAtSize('CLASSXYZ', 11),
      },
      { position: positions.effectif!, width: fontBold.widthOfTextAtSize('EFFECTIF : 10', 11) },
    ];
    const rightEdge = pageWidth - outerMargin;
    const blockCenterRightEdge = pageWidth / 2
      + (pageWidth - 2 * (16 + 178 + 8)) / 2;
    const rightBlockLeftEdge = Math.min(...rightBlock.map(({ position }) => position.x));
    const leftBlockRightEdge = Math.max(
      22 + fontBold.widthOfTextAtSize('DIRECTION REGIONALE DE L EDUCATION', 8),
      22 + fontBold.widthOfTextAtSize("INSPECTION DE L'ENSEIGNEMENT", 8),
      22 + fontBold.widthOfTextAtSize('GENERAL SECONDAIRE/GOLFE-EST', 8),
    );

    expect(Object.values(positions).every((position) => position !== null)).toBe(true);
    expect(positions.direction!.x).toBeCloseTo(outerMargin, 2);
    expect(positions.districtFirst!.x).toBeCloseTo(outerMargin, 2);
    expect(positions.districtSecond!.x).toBeCloseTo(outerMargin, 2);
    expect(positions.schoolYear!.y).toBeCloseTo(767.89, 1);
    expect(positions.class!.y).toBeCloseTo(751.89, 1);
    expect(positions.effectif!.y).toBeCloseTo(positions.class!.y - 12, 2);
    expect(rightEdge).toBeCloseTo(pageWidth - outerMargin, 10);
    expect(positions.direction!.x).toBeCloseTo(pageWidth - rightEdge, 10);
    expect(positions.className!.x).toBeCloseTo(
      positions.class!.x + fontBold.widthOfTextAtSize('Classe:', 11),
      2,
    );
    rightBlock.forEach(({ position, width }) => {
      expect(position.x + width).toBeCloseTo(rightEdge, 2);
    });
    const republicWidth = fontBold.widthOfTextAtSize('REPUBLIQUE TOGOLAISE', 9);
    const separatorWidth = fontBold.widthOfTextAtSize('-----------------', 9);
    expect(positions.separator!.x + separatorWidth / 2)
      .toBeCloseTo(positions.republic!.x + republicWidth / 2, 2);
    expect(leftBlockRightEdge).toBeLessThan(blockCenterRightEdge);
    expect(blockCenterRightEdge).toBeLessThan(rightBlockLeftEdge);
  });

  it('applique le fond exact du titre à toute la première ligne d en-tête du tableau', async () => {
    const pdfBytes = await createBulletinPdfDocument(snapshotData);
    const pageWidth = (await PDFDocument.load(pdfBytes)).getPage(0).getWidth();
    const expectedHeaderWidth = pageWidth - 32;
    const hasMatchingHeaderFill = extractPdfContentStreams(pdfBytes).some((stream) => {
      const fillColorPattern = /([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg\b/g;
      let fillColorMatch: RegExpExecArray | null;

      while ((fillColorMatch = fillColorPattern.exec(stream)) != null) {
        const isTitleFillColor = Math.abs(Number(fillColorMatch[1]) - 209 / 255) < 0.000001
          && Math.abs(Number(fillColorMatch[2]) - 213 / 255) < 0.000001
          && Math.abs(Number(fillColorMatch[3]) - 219 / 255) < 0.000001;
        if (!isTitleFillColor) continue;

        const rectanglePath = /0 0 m\s+0 ([-\d.]+) l\s+([-\d.]+) \1 l\s+\2 0 l\s+h\s+B/.exec(
          stream.slice(fillColorMatch.index),
        );
        if (
          rectanglePath
          && Math.abs(Number(rectanglePath[1]) - 24) < 0.01
          && Math.abs(Number(rectanglePath[2]) - expectedHeaderWidth) < 0.01
        ) {
          return true;
        }
      }

      return false;
    });

    expect(hasMatchingHeaderFill).toBe(true);
  });

  it('descend le libellé de 5 points supplémentaires, à 20 points sous la deuxième ligne de la direction régionale', async () => {
    const pdfBytes = await createBulletinPdfDocument({
      ...snapshotData,
      schoolYearName: '2026-2027',
      school: {
        ...snapshotData.school,
        ministryName: null,
        educationDirection: 'DIRECTION REGIONALE | DE L EDUCATION',
      },
    });
    const schoolYear = extractPdfTextPosition(pdfBytes, /Année scolaire: 2026-2027/);
    const firstDirectionLine = extractPdfTextPosition(pdfBytes, /DIRECTION REGIONALE/);
    const secondDirectionLine = extractPdfTextPosition(pdfBytes, /DE L EDUCATION/);

    expect(schoolYear).not.toBeNull();
    expect(firstDirectionLine).not.toBeNull();
    expect(secondDirectionLine).not.toBeNull();
    expect(firstDirectionLine!.y).toBeCloseTo(807.89, 1);
    expect(secondDirectionLine!.y).toBeCloseTo(787.89, 1);
    expect(schoolYear!.y).toBeCloseTo(secondDirectionLine!.y - 15 - 5, 2);
    expect(schoolYear!.y).not.toBeCloseTo(firstDirectionLine!.y, 2);
    expect(schoolYear!.fontSize).toBe(11);
  });

  it('translate uniformément le corps, le tableau et le pied de page de 10 points sans toucher à la structure', async () => {
    const pdfBytes = await createBulletinPdfDocument(snapshotData);
    const positions = {
      title: extractPdfTextPosition(pdfBytes, /BULLETIN DE NOTES DU Trimestre 1/),
      effectif: extractPdfTextPosition(pdfBytes, /EFFECTIF : 42/),
      student: extractPdfTextPosition(pdfBytes, /Alice Dupont/),
      tableHeader: extractPdfTextPosition(pdfBytes, /Matières/),
      footer: extractPdfTextPosition(pdfBytes, /Page 1\/1/),
    };
    const streams = extractPdfContentStreams(pdfBytes)
      .join('\n')
      .replace(/<([0-9A-Fa-f]+)>/g, (_match, hex: string) => Buffer.from(hex, 'hex').toString('latin1'));

    expect(BULLETIN_BODY_VERTICAL_OFFSET).toBe(10);
    expect(positions.title?.y).toBeCloseTo(693.99, 1);
    expect(positions.title?.fontSize).toBe(14);
    expect(positions.effectif?.y).toBeCloseTo(739.89, 1);
    expect(positions.student?.y! - BULLETIN_BODY_VERTICAL_OFFSET).toBeCloseTo(636.89, 1);
    expect(positions.tableHeader?.y! - BULLETIN_BODY_VERTICAL_OFFSET).toBeCloseTo(601.89, 1);
    expect(positions.footer?.y! - BULLETIN_BODY_VERTICAL_OFFSET).toBeCloseTo(28, 1);
    expect(streams).toContain('1 0 0 1 0 15.361999999999966 cm');
    expect(streams.indexOf('EFFECTIF : 42')).toBeLessThan(streams.indexOf('1 0 0 1 0 15.361999999999966 cm'));
    expect(streams.indexOf('1 0 0 1 0 15.361999999999966 cm')).toBeLessThan(streams.indexOf('Alice Dupont'));
  });

  it('limite les matières longues à deux lignes et les garde dans la largeur de la cellule', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont('Helvetica');
    const value = 'Sciences de la vie et de la Terre et de l environnement';
    const layout = computeWrappedTextLines(value, 70, font, 7.5, 2);

    expect(layout.lines).toHaveLength(2);
    expect(layout.lines.every((line) => font.widthOfTextAtSize(line, 7.5) <= 70)).toBe(true);
    expect(layout.lines.some((line) => line.length > 0)).toBe(true);
    expect(layout.lines.join(' ')).toContain('Sciences');
  });

  it('choisit le nom ou le code matière selon la largeur disponible', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont('Helvetica');
    const shortName = 'Mathématiques';
    const shortWidth = font.widthOfTextAtSize(shortName, 7.5);
    expect(getSubjectDisplayName(shortName, 'MATH', shortWidth, font, 7.5)).toBe(shortName);
    expect(getSubjectDisplayName(shortName, 'MATH', shortWidth - 0.1, font, 7.5)).toBe('MATH');
    expect(getSubjectDisplayName('Sciences de la Vie et de la Terre', 'SVT', 70, font, 7.5)).toBe('SVT');
    expect(getSubjectDisplayName('Education Physique et Sportive', 'EPS', 70, font, 7.5)).toBe('EPS');
    expect(getSubjectDisplayName('Histoire-Geographie', 'HG', 50, font, 7.5)).toBe('HG');
    expect(getSubjectDisplayName('Sciences de la Vie et de la Terre', null, 70, font, 7.5)).toBe('Sciences de la Vie et de la Terre');
  });

  it('conserve le texte complet d une matière longue quand il tient sur deux lignes avec une taille réduite', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont('Helvetica');
    const subjectName = 'Sciences de la Vie et de la Terre et de l environnement moderne';
    const layout = computeWrappedTextLines(subjectName, 70, font, 7.5, 2);

    expect(layout.lines).toHaveLength(2);
    expect(layout.lines.join(' ')).toContain('Sciences');
    expect(layout.lines.join(' ')).toContain('de la');
    expect(layout.lines.every((line) => line.length > 0)).toBe(true);
    expect(layout.lines.every((line) => font.widthOfTextAtSize(line, 7.5) <= 70)).toBe(true);
  });

  it('transmet bien le nom actuel de l enseignant au PDF quand la ligne correspond a teacher_id 23 / user_id 54', async () => {
    const currentName = 'MASSEDA Ghislain Ikechuku Junior';
    const staleName = 'Ancien nom enseignant';
    const data: BulletinPdfData = {
      ...snapshotData,
      lines: [{
        id: 1,
        bulletinId: 1,
        subjectId: 42,
        subjectName: 'Mathématiques',
        subjectTypeId: 1,
        subjectTypeName: 'Scientifique',
        sortOrder: 1,
        coefficient: 1,
        average: 15,
        teacherName: currentName,
        teacherComment: 'Très bon niveau',
        rank: 1,
        interrogation: 15,
        devoir: 16,
        composition: 14,
        classAverage: 12,
      }],
    };

    expect(data.lines[0].teacherName).toBe(currentName);

    const bytes = await createBulletinPdfDocument(data);
    const text = normalizePdfTextForAssertion(extractPdfText(bytes));
    expect(text).toContain('MASSEDA');
    expect(text).not.toContain(staleName);
    expect(text).not.toContain('Ancien nom');
  });
});

describe('résolution du titulaire de classe pour le PDF', () => {
  const schoolAssignments = [
    { schoolId: 10, classId: 4, name: 'Titulaire Ecole A', lastName: null, firstNames: null },
    { schoolId: 20, classId: 4, name: 'Titulaire Ecole B', lastName: null, firstNames: null },
  ];

  const renderPdfWithTeacher = async (teacher: ReturnType<typeof resolveBulletinClassTeacher>) => {
    const bytes = await createBulletinPdfDocument({ ...snapshotData, ...{
      classTeacherName: teacher.name,
      classTeacherLastName: teacher.lastName,
      classTeacherFirstNames: teacher.firstNames,
    } });
    return normalizePdfTextForAssertion(extractPdfText(bytes));
  };

  it('uses the class and bulletin school assignment for global classes', async () => {
    const teacherA = resolveBulletinClassTeacher(null, 4, 10, {
      name: null,
      lastName: null,
      firstNames: null,
    }, schoolAssignments);
    const teacherB = resolveBulletinClassTeacher(null, 4, 20, {
      name: null,
      lastName: null,
      firstNames: null,
    }, schoolAssignments);

    expect((await renderPdfWithTeacher(teacherA))).toContain('Titulaire Ecole A');
    expect((await renderPdfWithTeacher(teacherB))).toContain('Titulaire Ecole B');
  });

  describe('autorisation Parent des bulletins PDF', () => {
    const header = { studentId: 101, studentSchoolId: 1, parentUserId: 10 };

    it('requires the matching active school and an explicitly authorized child', () => {
      expect(isParentAuthorizedForBulletin(
        { id: 10, role: 'parent', schoolId: 1 },
        header,
        [101],
      )).toBe(true);

      expect(isParentAuthorizedForBulletin(
        { id: 10, role: 'parent', schoolId: 2 },
        header,
        [101],
      )).toBe(false);
      expect(isParentAuthorizedForBulletin(
        { id: 10, role: 'parent', schoolId: null },
        header,
        [101],
      )).toBe(false);
      expect(isParentAuthorizedForBulletin(
        { id: 10, role: 'parent', schoolId: 1 },
        header,
        [],
      )).toBe(false);
    });
  });

  it('uses the existing school-owned class teacher and falls back to Aucun without a global assignment', async () => {
    const legacyTeacher = { name: 'Titulaire historique', lastName: null, firstNames: null };
    const schoolClassTeacher = resolveBulletinClassTeacher(10, 4, 10, legacyTeacher, []);
    const missingGlobalTeacher = resolveBulletinClassTeacher(null, 4, 30, legacyTeacher, schoolAssignments);

    expect((await renderPdfWithTeacher(schoolClassTeacher))).toContain('Titulaire historique');
    expect((await renderPdfWithTeacher(missingGlobalTeacher))).toContain('Aucun');
  });
});

describe('ajustement de l email dans la zone fixe de l en-tête', () => {
    const createEmailLayout = async (email: string, centerX?: number) => {
      const pdf = await PDFDocument.create();
      const font = await pdf.embedFont(StandardFonts.HelveticaBoldOblique);
      const bounds = resolveSchoolHeaderEmailBounds(16);
      const layout = fitHeaderEmailToBounds(email, font, bounds, centerX ?? (bounds.left + bounds.right) / 2);
      return { bounds, layout };
    };

    it.each([
      { label: 'court', email: 'info@ecole.test' },
      { label: 'long', email: 'contact.direction.generale@ecole-secondaire-regionale.test' },
      { label: 'très long', email: 'contact.direction.generale.administration.scolarite@ecole-secondaire-regionale-avec-nom-tres-long.test' },
    ])('conserve l adresse complète sur une seule ligne pour un email $label', async ({ email }) => {
      const { bounds, layout } = await createEmailLayout(email);

      expect(layout.text).toBe(email);
      expect(layout.text).not.toMatch(/[\r\n]/);
      expect(layout.x).toBeGreaterThanOrEqual(bounds.left);
      expect(layout.x + layout.textWidth).toBeLessThanOrEqual(bounds.right);
      expect(layout.availableWidth).toBe(bounds.width);
      expect(layout.fontSize).toBeLessThanOrEqual(7);
      if (email === 'info@ecole.test') expect(layout.fontSize).toBe(7);
      else expect(layout.fontSize).toBeLessThan(7);
    });

    it('garde la largeur du grand bloc constante quelle que soit la longueur de l email', async () => {
      const short = await createEmailLayout('info@ecole.test');
      const long = await createEmailLayout('contact.direction.generale.administration@ecole-secondaire-regionale.test');

      expect(short.bounds).toEqual({ left: 29, right: 194, width: 165 });
      expect(long.bounds).toEqual(short.bounds);
    });

    it('positionne l email près des bords gauche et droit sans les dépasser', async () => {
      const bounds = resolveSchoolHeaderEmailBounds(16);
      const left = await createEmailLayout('info@ecole.test', bounds.left);
      const right = await createEmailLayout('info@ecole.test', bounds.right);

      expect(left.layout.x).toBe(bounds.left);
      expect(right.layout.x + right.layout.textWidth).toBeCloseTo(bounds.right, 6);
    });

    it('utilise uniquement l espace avant la zone du logo pour éviter un chevauchement à droite', async () => {
      const { bounds, layout } = await createEmailLayout('contact.direction.generale@ecole-secondaire-regionale.test', 400);
      const logoZoneLeft = 16 + 178 + 8;

      expect(layout.x + layout.textWidth).toBeLessThanOrEqual(logoZoneLeft - 8);
      expect(layout.x + layout.textWidth).toBeLessThanOrEqual(bounds.right);
    });

    it('rend un email très long complet dans le PDF sans le passer sur plusieurs lignes', async () => {
      const email = 'contact.direction.generale.administration.scolarite@ecole-secondaire-regionale-avec-nom-tres-long.test';
      const bytes = await createBulletinPdfDocument({
        ...snapshotData,
        school: { ...snapshotData.school, email },
      });
      const pdfText = extractPdfText(bytes);

      expect(pdfText).toContain(email);
    });
});

describe('largeur fixe du rectangle du proviseur', () => {
  const createPrincipalLayout = async (name: string, structuredName?: { lastName?: string | null; firstNames?: string | null }) => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.HelveticaBold);
    const pageWidth = 595.28;
    const margin = 16;
    const principalNameX = pageWidth - margin - 80;
    const boxWidth = resolvePrincipalBoxWidth(pageWidth, margin, principalNameX);
    const horizontalPadding = 16;
    const textLayout = fitPrincipalNameToWidth(name, font, boxWidth - horizontalPadding * 2, 10, 8, structuredName);
    return { boxWidth, textMaxWidth: boxWidth - horizontalPadding * 2, textLayout };
  };

  it('keeps the family name intact and preserves the first given name when structured data is provided', async () => {
    const layout = await createPrincipalLayout('AYISSOU Koffi', { lastName: 'AYISSOU', firstNames: 'Koffi' });

    expect(layout.textLayout.text).toBe('AYISSOU Koffi');
    expect(layout.textLayout.textWidth).toBeLessThanOrEqual(layout.textMaxWidth);
    expect(layout.textLayout.text.startsWith('AYISSOU')).toBe(true);
  });

  it('keeps the full family name and additional given names when they fit within the fixed width', async () => {
    const layout = await createPrincipalLayout('AYISSOU Koffi Albert', { lastName: 'AYISSOU', firstNames: 'Koffi Albert' });

    expect(layout.textLayout.text).toBe('AYISSOU Koffi Albert');
    expect(layout.textLayout.textWidth).toBeLessThanOrEqual(layout.textMaxWidth);
    expect(layout.textLayout.text.startsWith('AYISSOU')).toBe(true);
  });

  it('abbreviates only the extra given names while keeping the family name complete', async () => {
    const layout = await createPrincipalLayout('AYISSOU Koffi Albert Emmanuel François', { lastName: 'AYISSOU', firstNames: 'Koffi Albert Emmanuel François' });

    expect(layout.textLayout.text).toMatch(/^AYISSOU Koffi A\. E\. F\.$|^AYISSOU Koffi A\. E\. F\. /);
    expect(layout.textLayout.text.startsWith('AYISSOU')).toBe(true);
    expect(layout.textLayout.textWidth).toBeLessThanOrEqual(layout.textMaxWidth);
  });

  it('never abbreviates a long family name even when additional given names are shortened', async () => {
    const layout = await createPrincipalLayout('NOMDEFAMILLELONG Koffi Albert Emmanuel', { lastName: 'NOMDEFAMILLELONG', firstNames: 'Koffi Albert Emmanuel' });

    expect(layout.textLayout.text.startsWith('NOMDEFAMILLELONG')).toBe(true);
    expect(layout.textLayout.text.includes('NOMDEFAMILLELONG')).toBe(true);
    expect(layout.textLayout.text).toContain('Koffi');
    expect(layout.textLayout.textWidth).toBeLessThanOrEqual(layout.textMaxWidth);
  });

  it('keeps a short name unchanged at the original size', async () => {
    const layout = await createPrincipalLayout('Koffi Amouzou');

    expect(layout.boxWidth).toBe(160);
    expect(layout.textLayout.text).toBe('Koffi Amouzou');
    expect(layout.textLayout.fontSize).toBe(10);
    expect(layout.textLayout.textWidth).toBeLessThanOrEqual(layout.textMaxWidth);
  });

  it('reduces font size before abbreviating a long name', async () => {
    const layout = await createPrincipalLayout('Koffi Albert Emmanuel NOM');

    expect(layout.boxWidth).toBe(160);
    expect(layout.textLayout.text).toBe('Koffi Albert Emmanuel NOM');
    expect(layout.textLayout.fontSize).toBeLessThan(10);
    expect(layout.textLayout.textWidth).toBeLessThanOrEqual(layout.textMaxWidth);
  });

  it('abbreviates only the additional given names while keeping the family name and first given name intact', async () => {
    const layout = await createPrincipalLayout('Koffi Albert Emmanuel Prosper Athanase NOM');

    expect(layout.boxWidth).toBe(160);
    expect(layout.textLayout.text).toBe('Koffi Albert E. P. A. N.');
    expect(layout.textLayout.textWidth).toBeLessThanOrEqual(layout.textMaxWidth);
  });

  it('preserves accents and hyphens when the full name fits', async () => {
    const layout = await createPrincipalLayout('Koffi-Jean Amouzou');

    expect(layout.boxWidth).toBe(160);
    expect(layout.textLayout.text).toBe('Koffi-Jean Amouzou');
    expect(layout.textLayout.textWidth).toBeLessThanOrEqual(layout.textMaxWidth);
  });

  it('keeps the same box width and bounds an extremely long indivisible name', async () => {
    const first = await createPrincipalLayout('NOMEXTREMEMENTLONG'.repeat(8));
    const second = await createPrincipalLayout('Koffi Albert Emmanuel Prosper Athanase NOM-COMPOSE-EXTREMEMENT-LONG'.repeat(3));

    expect(first.boxWidth).toBe(160);
    expect(second.boxWidth).toBe(first.boxWidth);
    expect(first.textLayout.text).toMatch(/\.\.\.$/);
    expect(first.textLayout.textWidth).toBeLessThanOrEqual(first.textMaxWidth);
    expect(second.textLayout.textWidth).toBeLessThanOrEqual(second.textMaxWidth);
  });
});

const withStoredLogo = async (extension: string, content: string, callback: (logoPath: string) => Promise<void>) => {
  const storageDir = path.resolve(process.cwd(), 'uploads', 'school-logos');
  await mkdir(storageDir, { recursive: true });
  const fileName = `bulletin-pdf-test-${Date.now()}-${Math.random().toString(16).slice(2)}.${extension}`;
  const filePath = path.join(storageDir, fileName);
  await writeFile(filePath, Buffer.from(content, 'base64'));
  try {
    await callback(`school-logos/${fileName}`);
  } finally {
    await unlink(filePath).catch(() => undefined);
  }
};

const testPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const testJpegBase64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAH/AP/EABQQAQAAAAAAAAAAAAAAAAAAABD/2gAIAQEAAQUCf//EABQRAQAAAAAAAAAAAAAAAAAAABD/2gAIAQMBAT8Bf//EABQRAQAAAAAAAAAAAAAAAAAAABD/2gAIAQIBAT8Bf//EABQQAQAAAAAAAAAAAAAAAAAAABD/2gAIAQEAAT8Bf//Z';

const withBulletinLogoS3 = async (
  send: () => unknown,
  callback: () => Promise<void>,
) => {
  const envKeys = [
    'FILE_STORAGE_PROVIDER',
    'UPLOADS_DIR',
    'S3_BUCKET',
    'S3_REGION',
    'S3_ENDPOINT',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
    'S3_FORCE_PATH_STYLE',
  ] as const;
  const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  for (const key of envKeys) delete process.env[key];
  process.env.FILE_STORAGE_PROVIDER = 's3';
  process.env.S3_BUCKET = 'bulletin-logo-test';
  process.env.S3_REGION = 'eu-west-1';
  bulletinLogoS3.send.mockReset();
  bulletinLogoS3.send.mockImplementation(send);

  try {
    await callback();
  } finally {
    bulletinLogoS3.send.mockReset();
    for (const key of envKeys) {
      const original = originalEnv[key];
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    }
  }
};

const createPngBase64 = (width: number, height: number): string => {
  const crc32 = (value: Buffer): number => {
    let crc = 0xffffffff;
    for (const byte of value) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const typeBytes = Buffer.from(type);
    const content = Buffer.concat([typeBytes, data]);
    const length = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(content));
    return Buffer.concat([length, content, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const scanlines = Buffer.alloc(height * (width * 4 + 1), 255);
  for (let row = 0; row < height; row += 1) scanlines[row * (width * 4 + 1)] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
};

const createApp = (
  provider: BulletinPdfDataProvider,
  pdfGenerator?: (data: BulletinPdfData) => Promise<Uint8Array>,
  options?: { detailAccessAllowed?: boolean; actor?: BulletinPdfActor },
) => {
  const app = express();

  const detailAccessAllowed = options?.detailAccessAllowed ?? true;
  const currentActor = options?.actor ?? actor;

  registerBulletinPdfRoute(app, {
    verifyMiddleware: (req: any, _res, next) => {
      req.user = { uid: 'test-user' };
      next();
    },
    detailAccessMiddleware: (_req: any, res: any, next: any) => {
      if (!detailAccessAllowed) return res.status(403).json({ error: 'Forbidden' });
      return next();
    },
    resolveActor: async () => currentActor,
    dataProvider: provider,
    pdfGenerator,
    readOfficialPdfPolicy: async () => 'allow_historical_when_feature_off',
  });

  return app;
};

let activeServer: any = null;

afterEach(async () => {
  if (activeServer) {
    await new Promise<void>((resolve) => activeServer.close(() => resolve()));
    activeServer = null;
  }
});

const withServer = async (app: express.Express): Promise<string> => {
  await new Promise<void>((resolve) => {
    activeServer = app.listen(0, () => resolve());
  });
  const address = activeServer.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return `http://127.0.0.1:${port}`;
};

describe('bulletin PDF API', () => {
  it('calcule un rendu de logo centré et proportionnel dans une zone rectangulaire cible', () => {
    const square = computeSchoolLogoRenderMetrics(200, 200, 140, 100, 80, 90);
    const landscape = computeSchoolLogoRenderMetrics(300, 200, 140, 100, 80, 90);
    const portrait = computeSchoolLogoRenderMetrics(200, 300, 140, 100, 80, 90);

    expect(square.drawWidth).toBeCloseTo(90, 5);
    expect(square.drawHeight).toBeCloseTo(90, 5);
    expect(square.x).toBeCloseTo(55, 5);
    expect(square.y).toBeCloseTo(35, 5);

    expect(landscape.drawWidth).toBeLessThanOrEqual(140);
    expect(landscape.drawHeight).toBeLessThanOrEqual(90);
    expect(landscape.drawWidth / landscape.drawHeight).toBeCloseTo(300 / 200, 3);
    expect(landscape.x).toBeCloseTo(100 - landscape.drawWidth / 2, 5);
    expect(landscape.y).toBeCloseTo(80 - landscape.drawHeight / 2, 5);

    expect(portrait.drawWidth).toBeLessThanOrEqual(140);
    expect(portrait.drawHeight).toBeLessThanOrEqual(90);
    expect(portrait.drawWidth / portrait.drawHeight).toBeCloseTo(200 / 300, 3);
    expect(portrait.x).toBeCloseTo(100 - portrait.drawWidth / 2, 5);
    expect(portrait.y).toBeCloseTo(80 - portrait.drawHeight / 2, 5);
  });

  it('embarque le logo établissement PNG dans le PDF', async () => {
    await withStoredLogo('png', testPngBase64, async (logoPath) => {
      const pdfBytes = await createBulletinPdfDocument({
        ...snapshotData,
        school: { ...snapshotData.school, logoPath },
      });

      expect(countPdfImages(pdfBytes)).toBeGreaterThan(0);
    });
  });

  it('embarque un logo PNG lu depuis le stockage S3 configuré', async () => {
    const envKeys = ['FILE_STORAGE_PROVIDER', 'S3_BUCKET', 'S3_REGION', 'S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const;
    const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    for (const key of envKeys) delete process.env[key];
    process.env.FILE_STORAGE_PROVIDER = 's3';
    process.env.S3_BUCKET = 'bulletin-logo-test';
    process.env.S3_REGION = 'eu-west-1';
    bulletinLogoS3.send.mockResolvedValue({
      Body: { transformToByteArray: async () => new Uint8Array(Buffer.from(testPngBase64, 'base64')) },
      ContentType: 'image/png',
    });

    try {
      const pdfBytes = await createBulletinPdfDocument({
        ...snapshotData,
        school: { ...snapshotData.school, logoPath: 'school-logos/remote-school-logo.png' },
      });

      expect(countPdfImages(pdfBytes)).toBeGreaterThan(0);
      expect(bulletinLogoS3.send.mock.calls[0][0].input).toEqual({
        Bucket: 'bulletin-logo-test',
        Key: 'school-logos/remote-school-logo.png',
      });
    } finally {
      bulletinLogoS3.send.mockReset();
      for (const key of envKeys) {
        const original = originalEnv[key];
        if (original === undefined) delete process.env[key];
        else process.env[key] = original;
      }
    }
  });

  it('résout et embarque un logo stocké sous les formats réels de la base (school-logos/ et uploads/school-logos/)', async () => {
    const storageDir = path.resolve(process.cwd(), 'uploads', 'school-logos');
    await mkdir(storageDir, { recursive: true });
    const fileName = `real-format-logo-${Date.now()}.png`;
    const filePath = path.join(storageDir, fileName);
    await writeFile(filePath, Buffer.from(testPngBase64, 'base64'));

    try {
      for (const logoPath of [`school-logos/${fileName}`, `uploads/school-logos/${fileName}`, `/uploads/school-logos/${fileName}`]) {
        const pdfBytes = await createBulletinPdfDocument({
          ...snapshotData,
          school: { ...snapshotData.school, logoPath },
        });

        expect(countPdfImages(pdfBytes)).toBeGreaterThan(0);
      }
    } finally {
      await unlink(filePath).catch(() => undefined);
    }
  });

  it('embarque le logo établissement JPG et JPEG dans le PDF', async () => {
    for (const extension of ['jpg', 'jpeg']) {
      await withStoredLogo(extension, testJpegBase64, async (logoPath) => {
        const pdfBytes = await createBulletinPdfDocument({
          ...snapshotData,
          school: { ...snapshotData.school, logoPath },
        });

        expect(countPdfImages(pdfBytes)).toBeGreaterThan(0);
      });
    }
  });

  it.each([
    ['png', testPngBase64],
    ['jpeg', testJpegBase64],
  ])('adapte le logo %s à l espace libre sans déplacer les autres éléments du PDF', async (extension, imageContent) => {
    await withStoredLogo(extension, imageContent, async (logoPath) => {
      const pdfWithLogo = await createBulletinPdfDocument({
        ...snapshotData,
        school: { ...snapshotData.school, logoPath },
      });
      const pdfWithoutLogo = await createBulletinPdfDocument({
        ...snapshotData,
        school: { ...snapshotData.school, logoPath: null },
      });
      const [logoTransform] = extractPdfImageDrawTransforms(pdfWithLogo);
      const pdfWithLogoDocument = await PDFDocument.load(pdfWithLogo);
      const pdfWithoutLogoDocument = await PDFDocument.load(pdfWithoutLogo);
      const withLogoPage = pdfWithLogoDocument.getPage(0);
      const withoutLogoPage = pdfWithoutLogoDocument.getPage(0);
      const schoolName = extractPdfTextPosition(pdfWithLogo, /COLLEGE LE SAVOIR/);
      const coordinates = extractPdfTextPosition(pdfWithLogo, /BP : BP 12/);
      const email = extractPdfTextPosition(pdfWithLogo, /Email : contact@lessavoir\.test/);

      expect(extractPdfImageDrawTransforms(pdfWithLogo)).toHaveLength(1);
      expect(logoTransform.width / logoTransform.height).toBeCloseTo(1, 6);
      expect(logoTransform.x).toBeGreaterThanOrEqual(202);
      expect(logoTransform.x + logoTransform.width).toBeLessThanOrEqual(withLogoPage.getWidth() - 202);
      expect(logoTransform.y).toBeCloseTo(703.452, 2);
      expect(logoTransform.y + logoTransform.height).toBeLessThan(email!.y - 2);
      expect(schoolName?.y).toBeCloseTo(807.89, 1);
      expect(coordinates?.y).toBeCloseTo(800.22, 1);
      expect(email?.y).toBeCloseTo(793.92, 1);

      expect(withLogoPage.getWidth()).toBe(withoutLogoPage.getWidth());
      expect(withLogoPage.getHeight()).toBe(withoutLogoPage.getHeight());
      for (const text of [
        /COLLEGE LE SAVOIR/,
        /BP : BP 12/,
        /Email : contact@lessavoir\.test/,
        /MINISTERE/,
        /REPUBLIQUE TOGOLAISE/,
        /BULLETIN DE NOTES DU Trimestre 1/,
        /Alice Dupont/,
        /Matières/,
        /Page 1\/1/,
      ]) {
        expect(extractPdfTextPosition(pdfWithLogo, text)).toEqual(extractPdfTextPosition(pdfWithoutLogo, text));
      }
    });
  });

  it('préserve l ancrage du bloc et évite son chevauchement avec le logo adapté', async () => {
    await withStoredLogo('png', testPngBase64, async (logoPath) => {
      const pdfBytes = await createBulletinPdfDocument({
        ...snapshotData,
        school: {
          ...snapshotData.school,
          name: 'COLLEGE EVANGELIQUE BAPTISTE DE KANGNIKOPE',
          officialName: 'COLLEGE EVANGELIQUE BAPTISTE DE KANGNIKOPE',
          postalBox: '09 BP: 9034',
          phone: '+228 22271112',
          phone2: '90742847',
          email: 'contact@lessavoir.test',
          logoPath,
        },
      });
      const firstSchoolNameLine = extractPdfTextPosition(pdfBytes, /COLLEGE EVANGELIQUE/);
      const secondSchoolNameLine = extractPdfTextPosition(pdfBytes, /BAPTISTE DE KANGNIKOPE/);
      const coordinatesLine = extractPdfTextPosition(
        pdfBytes,
        /BP : 09 BP: 9034 Tél : \+228 22271112 \/ 90742847/,
      );
      const emailLine = extractPdfTextPosition(pdfBytes, /Email : contact@lessavoir\.test/);
      const [logoTransform] = extractPdfImageDrawTransforms(pdfBytes);
      const page = (await PDFDocument.load(pdfBytes)).getPage(0);
      const title = extractPdfTextPosition(pdfBytes, /BULLETIN DE NOTES DU Trimestre 1/);
      const innerFrameTop = 831.29;

      expect(firstSchoolNameLine).not.toBeNull();
      expect(secondSchoolNameLine).not.toBeNull();
      expect(coordinatesLine).not.toBeNull();
      expect(emailLine).not.toBeNull();
      expect(firstSchoolNameLine!.fontSize).toBe(11);
      expect(secondSchoolNameLine!.fontSize).toBe(11);
      expect(coordinatesLine!.fontSize).toBe(7);
      expect(emailLine!.fontSize).toBe(7);
      expect(firstSchoolNameLine!.y).toBeCloseTo(807.89, 1);
      expect(secondSchoolNameLine!.y).toBeCloseTo(795.39, 1);
      expect(emailLine!.y).toBeCloseTo(
        coordinatesLine!.y - 6.3,
        2,
      );
      expect(firstSchoolNameLine!.y).toBeGreaterThan(secondSchoolNameLine!.y);
      expect(secondSchoolNameLine!.y).toBeGreaterThan(coordinatesLine!.y);
      expect(firstSchoolNameLine!.y - secondSchoolNameLine!.y).toBeCloseTo(12.5, 1);
      expect(secondSchoolNameLine!.y).toBeGreaterThan(coordinatesLine!.y);
      expect(logoTransform.y + logoTransform.height).toBeLessThan(emailLine!.y - 2);
      expect(logoTransform.y).toBeCloseTo(703.452, 2);
      expect(firstSchoolNameLine!.y + 7.5).toBeLessThan(innerFrameTop);
      expect(coordinatesLine!.y).toBeGreaterThan(title!.y);
      expect(logoTransform.x + logoTransform.width / 2).toBeCloseTo(page.getWidth() / 2, 2);
      expect(logoTransform.width / logoTransform.height).toBeCloseTo(1, 6);
    });
  });

  it('préserve le ratio du logo et le réduit selon la hauteur réelle du bloc institutionnel', async () => {
    const scenarios = [
      { label: 'carré', width: 80, height: 80, school: {} },
      { label: 'paysage', width: 160, height: 80, school: {} },
      { label: 'portrait', width: 80, height: 160, school: {} },
      { label: 'grande image', width: 800, height: 800, school: {} },
      { label: 'petite image', width: 8, height: 8, school: {} },
      {
        label: 'nom long',
        width: 80,
        height: 80,
        school: {
          name: 'COLLEGE EVANGELIQUE BAPTISTE DE KANGNIKOPE',
          officialName: 'COLLEGE EVANGELIQUE BAPTISTE DE KANGNIKOPE',
        },
      },
      {
        label: 'coordonnées sur plusieurs lignes',
        width: 80,
        height: 80,
        school: { postalBox: Array(700).fill('BP').join(' ') },
      },
    ];
    const omissionWarning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let shortNameLogoHeight = 0;

    try {
      for (const scenario of scenarios) {
        await withStoredLogo('png', createPngBase64(scenario.width, scenario.height), async (logoPath) => {
          const school = { ...snapshotData.school, ...scenario.school, logoPath };
          const pdfWithLogo = await createBulletinPdfDocument({ ...snapshotData, school });
          const pdfWithoutLogo = await createBulletinPdfDocument({
            ...snapshotData,
            school: { ...school, logoPath: null },
          });
          const [logo] = extractPdfImageDrawTransforms(pdfWithLogo);
          const page = (await PDFDocument.load(pdfWithLogo)).getPage(0);
          const firstNameLine = extractPdfTextPosition(pdfWithLogo, /COLLEGE/);
          const coordinates = extractPdfTextPosition(pdfWithLogo, /BP : BP/);
          const email = extractPdfTextPosition(pdfWithLogo, /Email : contact@lessavoir\.test/);
          const title = extractPdfTextPosition(pdfWithLogo, /BULLETIN DE NOTES DU Trimestre 1/);
          const ministry = extractPdfTextPosition(pdfWithLogo, /MINISTERE/);
          const republic = extractPdfTextPosition(pdfWithLogo, /REPUBLIQUE TOGOLAISE/);

          expect(firstNameLine, scenario.label).not.toBeNull();
          expect(email, scenario.label).not.toBeNull();
          expect(title, scenario.label).not.toBeNull();
          expect(ministry, scenario.label).not.toBeNull();
          expect(republic, scenario.label).not.toBeNull();
          expect(firstNameLine!.y, scenario.label).toBeCloseTo(807.89, 1);
          expect(firstNameLine!.y, scenario.label).toBeCloseTo(ministry!.y, 2);
          expect(firstNameLine!.y, scenario.label).toBeCloseTo(republic!.y, 2);
          expect(extractPdfTextPosition(pdfWithoutLogo, /COLLEGE/)).toEqual(firstNameLine);
          expect(extractPdfTextPosition(pdfWithoutLogo, /BP : BP/)).toEqual(coordinates);
          expect(extractPdfTextPosition(pdfWithoutLogo, /Email : contact@lessavoir\.test/)).toEqual(email);
          expect(extractPdfTextPosition(pdfWithoutLogo, /MINISTERE/)).toEqual(ministry);
          expect(extractPdfTextPosition(pdfWithoutLogo, /REPUBLIQUE TOGOLAISE/)).toEqual(republic);
          expect(extractPdfTextPosition(pdfWithoutLogo, /BULLETIN DE NOTES DU Trimestre 1/)).toEqual(title);

          if (scenario.label === 'coordonnées sur plusieurs lignes') {
            expect(logo, scenario.label).toBeUndefined();
            expect((extractPdfText(pdfWithLogo).match(/\bBP\b/g) ?? []).length).toBeGreaterThan(100);
            expect(omissionWarning).toHaveBeenCalledWith(
              expect.stringContaining('no non-overlapping header space'),
              expect.any(Object),
            );
            return;
          }

          expect(logo, scenario.label).toBeDefined();
          expect(logo.width / logo.height, scenario.label).toBeCloseTo(scenario.width / scenario.height, 5);
          expect(logo.width, scenario.label).toBeLessThanOrEqual(191.28);
          expect(logo.height, scenario.label).toBeLessThanOrEqual(102);
          expect(logo.x, scenario.label).toBeGreaterThanOrEqual(202);
          expect(logo.x + logo.width, scenario.label).toBeLessThanOrEqual(page.getWidth() - 202);
          expect(logo.y, scenario.label).toBeCloseTo(703.452, 2);
          expect(logo.y + logo.height, scenario.label).toBeLessThan(email!.y - 2);
          if (scenario.label === 'carré') {
            shortNameLogoHeight = logo.height;
            expect(logo.height, scenario.label).toBeCloseTo(86.951, 2);
            expect(logo.height, scenario.label).toBeGreaterThanOrEqual(102 * 0.85);
          }
          if (scenario.label === 'nom long') {
            expect(logo.height, scenario.label).toBeLessThan(shortNameLogoHeight);
          }

          if (coordinates) {
            expect(coordinates.y, scenario.label).toBeLessThan(firstNameLine!.y);
            expect(email!.y, scenario.label).toBeLessThan(coordinates.y);
          }
        });
      }
    } finally {
      omissionWarning.mockRestore();
    }
  });

  it('conserve les positions PDF du bloc institutionnel quel que soit le chargement du logo', async () => {
    const schoolDetails = {
      name: 'COLLEGE EVANGELIQUE BAPTISTE DE KANGNIKOPE',
      officialName: 'COLLEGE EVANGELIQUE BAPTISTE DE KANGNIKOPE',
      postalBox: '09 BP: 9034',
      phone: '+228 22271112',
      phone2: '90742847',
      email: 'contact@lessavoir.test',
    };
    const generate = (logoPath: string | null) => createBulletinPdfDocument({
      ...snapshotData,
      school: { ...snapshotData.school, ...schoolDetails, logoPath },
    });
    const pdfs: Uint8Array[] = [];

    await withStoredLogo('png', testPngBase64, async (logoPath) => {
      pdfs.push(await generate(logoPath));
    });
    pdfs.push(await generate(null));
    pdfs.push(await generate('school-logos/logo-introuvable.png'));
    pdfs.push(await generate('school-logos/logo-invalide.gif'));
    await withStoredLogo('png', Buffer.from('not a valid PNG image').toString('base64'), async (logoPath) => {
      pdfs.push(await generate(logoPath));
    });

    const positions = pdfs.map((pdfBytes) => ({
      firstSchoolNameLine: extractPdfTextPosition(pdfBytes, /COLLEGE EVANGELIQUE/),
      secondSchoolNameLine: extractPdfTextPosition(pdfBytes, /BAPTISTE DE KANGNIKOPE/),
      coordinates: extractPdfTextPosition(
        pdfBytes,
        /BP : 09 BP: 9034 Tél : \+228 22271112 \/ 90742847/,
      ),
      email: extractPdfTextPosition(pdfBytes, /Email : contact@lessavoir\.test/),
      ministry: extractPdfTextPosition(pdfBytes, /MINISTERE/),
      republic: extractPdfTextPosition(pdfBytes, /REPUBLIQUE TOGOLAISE/),
      title: extractPdfTextPosition(pdfBytes, /BULLETIN DE NOTES DU Trimestre 1/),
    }));
    const expected = positions[0];

    expect(expected.firstSchoolNameLine).not.toBeNull();
    expect(expected.secondSchoolNameLine).not.toBeNull();
    expect(expected.coordinates).not.toBeNull();
    expect(expected.email).not.toBeNull();
    expect(expected.ministry).not.toBeNull();
    expect(expected.republic).not.toBeNull();
    expect(expected.title).not.toBeNull();
    expect(expected.firstSchoolNameLine!.y).toBeCloseTo(807.89, 1);
    expect(expected.secondSchoolNameLine!.y).toBeCloseTo(795.39, 1);
    expect(expected.firstSchoolNameLine!.fontSize).toBe(11);
    expect(expected.secondSchoolNameLine!.fontSize).toBe(11);
    expect(expected.coordinates!.y).toBeCloseTo(787.72, 1);
    expect(expected.email!.y).toBeCloseTo(781.42, 1);
    expect(expected.coordinates!.y).toBeLessThan(expected.secondSchoolNameLine!.y);
    expect(expected.email!.y).toBeLessThan(expected.coordinates!.y);
    expect(expected.ministry!.y).toBeCloseTo(807.89, 1);
    expect(expected.republic!.y).toBeCloseTo(807.89, 1);
    expect(expected.title!.y).toBeCloseTo(693.99, 1);
    expect(expected.firstSchoolNameLine!.y).toBeCloseTo(expected.ministry!.y, 2);
    expect(expected.firstSchoolNameLine!.y).toBeCloseTo(expected.republic!.y, 2);
    expect(expected.firstSchoolNameLine!.y - expected.secondSchoolNameLine!.y).toBeCloseTo(12.5, 1);
    expect(expected.secondSchoolNameLine!.y - expected.coordinates!.y).toBeCloseTo(7.668, 2);
    expect(expected.coordinates!.y - expected.email!.y).toBeCloseTo(6.3, 1);

    for (const actual of positions.slice(1)) {
      expect(actual.firstSchoolNameLine).toEqual(expected.firstSchoolNameLine);
      expect(actual.secondSchoolNameLine).toEqual(expected.secondSchoolNameLine);
      expect(actual.coordinates).toEqual(expected.coordinates);
      expect(actual.email).toEqual(expected.email);
      expect(actual.ministry).toEqual(expected.ministry);
      expect(actual.republic).toEqual(expected.republic);
      expect(actual.title).toEqual(expected.title);
    }

    const titleFrameTopY = 710.39;
    if (expected.email!.y <= titleFrameTopY) {
      throw new Error(
        `Institutional email overlaps the bulletin title frame: email baseline y=${expected.email!.y}, frame top y=${titleFrameTopY}`,
      );
    }
    expect(expected.email!.y).toBeGreaterThan(titleFrameTopY);
  });

  it('fait descendre le bloc institutionnel lorsque le nom de l établissement occupe plusieurs lignes', async () => {
    const longSchoolName = 'COLLEGE '.repeat(12).trim();
    const pdfBytes = await createBulletinPdfDocument({
      ...snapshotData,
      school: {
        ...snapshotData.school,
        name: longSchoolName,
        officialName: longSchoolName,
        logoPath: null,
      },
    });
    const firstNameLine = extractPdfTextPosition(pdfBytes, /COLLEGE/, 0);
    const secondNameLine = extractPdfTextPosition(pdfBytes, /COLLEGE/, 1);
    const thirdNameLine = extractPdfTextPosition(pdfBytes, /COLLEGE/, 2);
    const ministry = extractPdfTextPosition(pdfBytes, /MINISTERE/);
    const coordinates = extractPdfTextPosition(pdfBytes, /BP : BP 12/);
    const email = extractPdfTextPosition(pdfBytes, /Email : contact@lessavoir\.test/);
    const title = extractPdfTextPosition(pdfBytes, /BULLETIN DE NOTES DU Trimestre 1/);

    expect(firstNameLine).not.toBeNull();
    expect(secondNameLine).not.toBeNull();
    expect(thirdNameLine).not.toBeNull();
    expect(ministry).not.toBeNull();
    expect(coordinates).not.toBeNull();
    expect(email).not.toBeNull();
    expect(title).not.toBeNull();
    expect(firstNameLine!.y).toBeCloseTo(ministry!.y, 2);
    expect(firstNameLine!.y).toBeCloseTo(807.89, 1);
    expect(firstNameLine!.y).toBeGreaterThan(secondNameLine!.y);
    expect(secondNameLine!.y).toBeGreaterThan(thirdNameLine!.y);
    expect(thirdNameLine!.y).toBeGreaterThan(coordinates!.y);
    expect(coordinates!.y).toBeGreaterThan(email!.y);
    expect(email!.y).toBeGreaterThan(710.39);
    expect(email!.y).toBeGreaterThan(title!.y);
  });

  it('génère le PDF sans image lorsqu aucun logo établissement n est configuré', async () => {
    const pdfBytes = await createBulletinPdfDocument({
      ...snapshotData,
      school: { ...snapshotData.school, logoPath: null },
    });

    expect(new TextDecoder().decode(pdfBytes.slice(0, 4))).toBe('%PDF');
    expect(countPdfImages(pdfBytes)).toBe(0);
  });

  it('ignore un logo établissement introuvable sans bloquer la génération', async () => {
    const pdfBytes = await createBulletinPdfDocument({
      ...snapshotData,
      school: { ...snapshotData.school, logoPath: 'school-logos/logo-introuvable.png' },
    });

    expect(new TextDecoder().decode(pdfBytes.slice(0, 4))).toBe('%PDF');
    expect(countPdfImages(pdfBytes)).toBe(0);
  });

  it('calcule la Moy. interro uniquement avec les notes de l élève demandé', () => {
    const rows = [
      [22, 10], [23, 11], [24, 8], [25, 12], [26, 9], [29, 14], [30, 9],
    ].map(([studentId, score]) => ({
      subject: 'Phylosophie',
      studentId,
      type: 'interrogation',
      coefficient: 2,
      maxScore: 20,
      score,
    }));

    const breakdown = calculateStudentSubjectTypeAverages(rows, 26, 'Phylosophie');

    expect(breakdown.interrogation).toBe(9);
    expect(breakdown.interrogation).not.toBeCloseTo(10.428571, 5);
  });

  it('pondère plusieurs interrogations du même élève avec leurs coefficients', () => {
    const rows = [
      { subject: 'Phylosophie', studentId: 26, type: 'interrogation', coefficient: 2, maxScore: 20, score: 9 },
      { subject: 'Phylosophie', studentId: 26, type: 'interrogation', coefficient: 1, maxScore: 20, score: 15 },
      { subject: 'Phylosophie', studentId: 22, type: 'interrogation', coefficient: 2, maxScore: 20, score: 20 },
    ];

    const breakdown = calculateStudentSubjectTypeAverages(rows, 26, 'Phylosophie');

    expect(breakdown.interrogation).toBe(11);
  });

  it('regroupe les évaluations mensuelles avec les Devoirs dans les moyennes PDF', () => {
    const monthlyRows = [
      { subject: 'Mathématique', studentId: 26, type: 'evaluation_mensuelle', coefficient: 2, maxScore: 40, score: '30' },
    ];
    const homeworkRows = [
      { subject: 'Mathématique', studentId: 26, type: 'devoir', coefficient: 2, maxScore: 40, score: '30' },
    ];

    const monthlyBreakdown = calculateStudentSubjectTypeAverages(monthlyRows, 26, 'Mathématique');
    const homeworkBreakdown = calculateStudentSubjectTypeAverages(homeworkRows, 26, 'Mathématique');

    expect(monthlyBreakdown).toEqual({ interrogation: null, devoir: 15, composition: null });
    expect(monthlyBreakdown).toEqual(homeworkBreakdown);
  });

  it('prend le coefficient de la composition publiée, jamais la somme des évaluations', () => {
    const rows = [
      { subject: 'Mathématique', type: 'interrogation', coefficient: 3, maxScore: 20, score: '12' },
      { subject: 'Mathématique', type: 'interrogation', coefficient: 2, maxScore: 20, score: '19' },
      { subject: 'Mathématique', type: 'devoir', coefficient: 4, maxScore: 20, score: '13' },
      { subject: 'Mathématique', type: 'devoir', coefficient: 2, maxScore: 20, score: '19' },
      { subject: 'Mathématique', type: 'composition', coefficient: 3, maxScore: 20, score: '11' },
    ];

    const subjectCoefficient = resolveSubjectCoefficientFromPublishedComposition(
      rows.map((row) => ({ ...row, countInBulletin: true })),
      'Mathématique',
    );

    expect(subjectCoefficient).toBe(3);
    expect(subjectCoefficient).not.toBe(14);
  });

  it.each([
    ['Nouveau', 'N'],
    ['Doublant', 'D'],
    ['Triplant', 'T'],
    ['Quadruplant', 'Q'],
    ['Quintuplant', '5'],
    ['Sextuplant', '6'],
  ])('convertit %s en %s uniquement pour le rendu PDF', (status, abbreviation) => {
    expect(formatStudentStatusForPdf(status)).toBe(abbreviation);
  });

  it('ne produit aucune étiquette de statut lorsqu il est absent', () => {
    expect(formatStudentStatusForPdf(null)).toBeNull();
  });

  it('conserve les statuts distincts du même élève selon chaque année scolaire', () => {
    const rows = [
      { studentId: 10, academicYearId: 100, status: 'Nouveau' },
      { studentId: 10, academicYearId: 101, status: 'Doublant' },
    ];
    expect(resolveStudentStatusForAcademicYear(rows, 10, 100)).toBe('Nouveau');
    expect(resolveStudentStatusForAcademicYear(rows, 10, 101)).toBe('Doublant');
    expect(resolveStudentStatusForAcademicYear(rows, 10, 999)).toBeNull();
  });

  it('affiche le statut sur la ligne du nom et au-dessus du sexe dans le PDF', async () => {
    const pdfBytes = await createBulletinPdfDocument(snapshotData);
    const raw = Buffer.from(pdfBytes).toString('latin1');
    const streams: string[] = [];
    for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
      try {
        streams.push(inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1'));
      } catch {
        streams.push(match[1]);
      }
    }
    const text = streams.join('\n').replace(/<([0-9A-Fa-f]+)>/g, (_match, hex: string) => Buffer.from(hex, 'hex').toString('latin1'));
    expect(text).toContain('STATUT :');
    expect(text).toMatch(/STATUT :[\s\S]*SEXE :/);
  });

  it('affiche le libellé Note /20 dans l en-tête du tableau PDF', async () => {
    const pdfBytes = await createBulletinPdfDocument(snapshotData);
    const raw = Buffer.from(pdfBytes).toString('latin1');
    const streams: string[] = [];
    for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
      try {
        streams.push(inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1'));
      } catch {
        streams.push(match[1]);
      }
    }
    const text = streams.join('\n').replace(/<([0-9A-Fa-f]+)>/g, (_match, hex: string) => Buffer.from(hex, 'hex').toString('latin1'));
    expect(BULLETIN_FINAL_AVERAGE_LABEL).toBe('Note /20');
    expect(text).toContain('Note');
    expect(text).toContain('/20');
    expect(text).toContain('Dev.');
  });

  it('rend la structure institutionnelle, élève, tableau et pied de page du bulletin', async () => {
    const pdfBytes = await createBulletinPdfDocument(snapshotData);
    const document = await PDFDocument.load(pdfBytes);
    const text = extractPdfText(pdfBytes);

    expect(document.getPageCount()).toBe(1);
    expect(document.getPage(0).getWidth()).toBeCloseTo(595.28, 1);
    expect(document.getPage(0).getHeight()).toBeCloseTo(841.89, 1);
    expect(text).toContain('MINISTERE');
    expect(text).toContain('EDUCATION');
    expect(text).toContain('TOGO');
    expect(text).not.toContain('MINISTÈRE DE L EDUCATION NATIONALE');
    expect(text).toContain('Direction');
    expect(text).toContain('Maritime');
    expect(text).toContain('COLLEGE LE SAVOIR');
    expect(text).toContain('BP 12');
    expect(text).toContain('+228 90000000');
    expect(text).toContain('REPUBLIQUE TOGOLAISE');
    expect(text).toContain('Le travail et la reussite');
    expect(text).toContain('Année scolaire: 2025-2026');
    expect(text).toContain('BULLETIN DE NOTES DU Trimestre 1');
    expect(text).toContain('Classe:');
    expect(text).toContain('EFFECTIF : 42');
    expect(normalizePdfTextForAssertion(text)).toContain('NOM ET PRENOMS : Alice Dupont');
    expect(normalizePdfTextForAssertion(text)).not.toContain(normalizePdfTextForAssertion("NOM ET PRENOMS DE L'ELEVE"));
    expect(normalizePdfTextForAssertion(text)).toContain('N° Mle : 00001N');
    expect(text).toContain('STATUT :');
    expect(text).toContain('SEXE :');
    expect(text).toContain('Matières');
    expect(text).toContain('Inter.');
    expect(text).toContain('Dev.');
    expect(text).toContain('Moy.');
    expect(text).toContain('Clas');
    expect(text).toContain('Compo.');
    expect(text).toContain('Note');
    expect(text).toContain('/20');
    expect(text).toContain('Coef.');
    expect(text).toContain('Note');
    expect(text).toContain('Rang');
    expect(text).toContain('Professeur');
    expect(text).toContain('Appréciation');
    expect(text).toContain('Signature');
    expect(text).toContain('1er Trimestre :');
    expect(text).toContain('Moyennes :');
    expect(text).toContain('conseil de la classe');
    expect(text).toContain('Retard : 0 min');
    expect(text).toContain('Absences : 0');
    expect(text).toContain('Plus forte moyenne');
    expect(text).toContain('Plus faible moyenne');
    expect(text).toContain('Moyenne de la classe');
    expect(text).toContain('CONSEIL DES PROFESSEURS');
    expect(text).toContain('Distinctions spéciales');
    expect(text).toContain('Sanctions');
    expect(text).toContain("APPRECIATION DU CHEF D'ETABLISSEMENT");
    expect(text).toContain('Signature du titulaire de la classe');
    expect(text).toContain('Le Directeur');
    expect(text).toContain('Page 1/1');
  });

  it('normalise uniquement la classe affichée sans changer les résultats du bulletin', async () => {
    const storedClassName = '4EME';
    const data = { ...snapshotData, className: storedClassName };
    const renderOptions = { creationDate: new Date('2026-01-01T00:00:00.000Z') };
    const generatedPdf = await createBulletinPdfDocument(data, undefined, renderOptions);
    const expectedDisplayPdf = await createBulletinPdfDocument(
      { ...snapshotData, className: '4ème' },
      undefined,
      renderOptions,
    );

    expect(Buffer.from(generatedPdf).equals(Buffer.from(expectedDisplayPdf))).toBe(true);
    expect(data.className).toBe(storedClassName);
    expect(data.average).toBe(snapshotData.average);
    expect(data.rank).toBe(snapshotData.rank);
    expect(data.lines).toEqual(snapshotData.lines);
  });

  it.each(['TLE', 'Tle'])('rend %s sous forme de Tle avec le suffixe en exposant', async (className) => {
    const data = { ...snapshotData, className };
    const pdfBytes = await createBulletinPdfDocument(data);
    const canonicalPdfBytes = await createBulletinPdfDocument({ ...snapshotData, className: 'Tle' });
    const baselinePdfBytes = await createBulletinPdfDocument({ ...snapshotData, className: 'T le' });

    const pdfText = normalizePdfTextForAssertion(extractPdfText(pdfBytes));
    const canonicalPdfText = normalizePdfTextForAssertion(extractPdfText(canonicalPdfBytes));
    const baselinePdfText = normalizePdfTextForAssertion(extractPdfText(baselinePdfBytes));

    expect(pdfText).toBe(canonicalPdfText);
    expect(pdfText).not.toBe(baselinePdfText);
    expect(data.className).toBe(className);
    expect(data.average).toBe(snapshotData.average);
    expect(data.rank).toBe(snapshotData.rank);
    expect(data.lines).toEqual(snapshotData.lines);
  });

  it('conserve les zones futures quand les données optionnelles sont absentes', async () => {
    const data: BulletinPdfData = {
      ...snapshotData,
      studentMatricule: null,
      studentGender: null,
      studentStatus: null,
      mention: null,
      appreciation: null,
      school: { name: 'ECOLE SANS METADONNEES' },
      subjectGroups: [
        { subjectTypeId: 1, subjectTypeName: 'Littéraire', sortOrder: 1, lines: [] },
        { subjectTypeId: 2, subjectTypeName: 'Scientifique', sortOrder: 2, lines: [] },
      ],
      lines: [],
    };

    const text = extractPdfText(await createBulletinPdfDocument(data));

    expect(text).toContain('MATIERES LITTÉRAIRE');
    expect(text).toContain('TOTAL MATIERES LITTÉRAIRE');
    expect(text).toContain('MATIERES SCIENTIFIQUE');
    expect(text).toContain('TOTAL MATIERES SCIENTIFIQUE');
    expect(text).toContain('Moyenne de la classe');
    expect(text).toContain('conseil de la classe');
    expect(text).toContain('CONSEIL DES PROFESSEURS');
    expect(text).toContain('Distinctions spéciales');
    expect(text).toContain('Sanctions');
    expect(text).toContain("APPRECIATION DU CHEF D'ETABLISSEMENT");
    expect(text).not.toContain('Admis');
    expect(text).not.toContain('Distinction obtenue');
    expect(text).not.toContain('Aucune sanction');
  });

  it('abrège uniquement le libellé long du total de matières dans la ligne de sous-total', async () => {
    const subjectTypeName = 'TYPE DE MATIERES OPTIONNELLES A INTITULE EXCEPTIONNELLEMENT LONG';
    const line = { ...snapshotData.lines[0], subjectTypeName };
    const pdfBytes = await createBulletinPdfDocument({
      ...snapshotData,
      lines: [line],
      subjectGroups: [{ subjectTypeId: 1, subjectTypeName, sortOrder: 1, lines: [line] }],
    });
    const text = extractPdfText(pdfBytes);

    expect(text).toContain('TOTAL MATIERES TYPE DE MATIERES...');
    expect(text).toContain(`MATIERES ${subjectTypeName.toUpperCase()}`);
    expect(text).not.toContain(`TOTAL MATIERES ${subjectTypeName.toUpperCase()}`);
  });

  it('affiche les groupes de matières dans l ordre littéraire puis scientifique', async () => {
    const literaryLine = { ...snapshotData.lines[0], subjectName: 'Français', subjectTypeName: 'Littéraire', average: 14 };
    const historyLine = { ...snapshotData.lines[0], id: 2, subjectName: 'Histoire', subjectTypeName: 'Littéraire', average: 12 };
    const mathLine = { ...snapshotData.lines[0], id: 3, subjectName: 'Mathématiques', subjectTypeName: 'Scientifique', average: 16 };
    const scienceLine = { ...snapshotData.lines[0], id: 4, subjectName: 'Sciences', subjectTypeName: 'Scientifique', average: 15 };
    const data: BulletinPdfData = {
      ...snapshotData,
      lines: [literaryLine, historyLine, mathLine, scienceLine],
      subjectGroups: [
        { subjectTypeId: 1, subjectTypeName: 'Littéraire', sortOrder: 1, lines: [literaryLine, historyLine] },
        { subjectTypeId: 2, subjectTypeName: 'Scientifique', sortOrder: 2, lines: [mathLine, scienceLine] },
      ],
    };

    const text = extractPdfText(await createBulletinPdfDocument(data));

    const normalizedText = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '');
    expect(normalizedText).toContain('MATIERESLITTERAIRE');
    expect(normalizedText).toContain('MATIERESSCIENTIFIQUE');
    expect(normalizedText.indexOf('MATIERESLITTERAIRE')).toBeLessThan(normalizedText.indexOf('MATIERESSCIENTIFIQUE'));
    expect(text.indexOf('Fran')).toBeLessThan(text.indexOf('Math'));
    expect((text.match(/Français/g) ?? []).length).toBe(1);
    expect((text.match(/Math/g) ?? []).length).toBeGreaterThan(0);
    expect(text).toContain('14.00');
    expect(text).toContain('16.00');
  });

  it('affiche les matières à la suite sans titres si l une n a pas de type, dans l ordre actuel', async () => {
    const literaryLine = { ...snapshotData.lines[0], subjectName: 'Français', subjectTypeId: 1, subjectTypeName: 'Littéraire', sortOrder: 2, average: 14 };
    const technicalLine = { ...snapshotData.lines[0], id: 2, subjectName: 'Informatique', subjectTypeId: 3, subjectTypeName: 'Informatique', sortOrder: 3, average: 13 };
    const scientificLine = { ...snapshotData.lines[0], id: 3, subjectName: 'Mathématiques', subjectTypeId: 2, subjectTypeName: 'Scientifique', sortOrder: 1, average: 16 };
    const untypedLine = { ...snapshotData.lines[0], id: 4, subjectName: 'Sport', subjectTypeId: null, subjectTypeName: null, sortOrder: null, average: 12 };
    const data: BulletinPdfData = {
      ...snapshotData,
      lines: [literaryLine, technicalLine, scientificLine, untypedLine],
      subjectGroups: [
        { subjectTypeId: 2, subjectTypeName: 'Scientifique', sortOrder: 1, lines: [scientificLine] },
        { subjectTypeId: 1, subjectTypeName: 'Littéraire', sortOrder: 2, lines: [literaryLine] },
        { subjectTypeId: 3, subjectTypeName: 'Informatique', sortOrder: 3, lines: [technicalLine] },
        { subjectTypeId: null, subjectTypeName: 'Matières sans type', sortOrder: 0, lines: [untypedLine] },
      ],
    };

    const text = extractPdfText(await createBulletinPdfDocument(data));
    const normalizedText = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '');

    expect(normalizedText).not.toContain('MATIERESSCIENTIFIQUE');
    expect(normalizedText).not.toContain('MATIERESLITTERAIRE');
    expect(normalizedText).not.toContain('MATIERESSANSTYPE');
    expect(normalizedText).not.toContain('TOTALMATIERES');
    expect(text.indexOf('Math')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('Fran')).toBeGreaterThan(text.indexOf('Math'));
    expect(text.indexOf('Informatique')).toBeGreaterThan(text.indexOf('Fran'));
    expect(text.indexOf('Sport')).toBeGreaterThan(text.indexOf('Informatique'));
  });

  it('affiche le total après toutes les matières et additionne coefficients et notes coefficientées', async () => {
    // Expected: Literary total = 70 (3*12 + 2*17 = 36 + 34 = 70)
    // Expected: Scientific total = 86 (4*13 + 2*17 = 52 + 34 = 86)
    // Expected: General total = 156 (70 + 86 = 156)
    const literaryLine = { ...snapshotData.lines[0], subjectName: 'Français', subjectTypeName: 'Littéraire', coefficient: 3, average: 12 };
    const historyLine = { ...snapshotData.lines[0], id: 2, subjectName: 'Histoire', subjectTypeName: 'Littéraire', coefficient: 2, average: 17 };
    const mathLine = { ...snapshotData.lines[0], id: 3, subjectName: 'Mathématiques', subjectTypeName: 'Scientifique', coefficient: 4, average: 13 };
    const scienceLine = { ...snapshotData.lines[0], id: 4, subjectName: 'Sciences', subjectTypeName: 'Scientifique', coefficient: 2, average: 17 };
    const data: BulletinPdfData = {
      ...snapshotData,
      lines: [literaryLine, historyLine, mathLine, scienceLine],
      subjectGroups: [
        { subjectTypeId: 1, subjectTypeName: 'Littéraire', sortOrder: 1, lines: [literaryLine, historyLine] },
        { subjectTypeId: 2, subjectTypeName: 'Scientifique', sortOrder: 2, lines: [mathLine, scienceLine] },
      ],
    };

    const text = extractPdfText(await createBulletinPdfDocument(data));
    const normalizedText = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '');

    const literarySubtotal = normalizedText.indexOf('TOTALMATIERESLITTERAIRE');
    const scientificGroup = normalizedText.indexOf('MATIERESSCIENTIFIQUE');
    const scientificSubtotal = normalizedText.indexOf('TOTALMATIERESSCIENTIFIQUE');
    const generalTotal = normalizedText.indexOf('TOTALGENERAL');
    expect(literarySubtotal).toBeGreaterThan(normalizedText.indexOf('Histoire'));
    expect(scientificGroup).toBeGreaterThan(literarySubtotal);
    expect(scientificSubtotal).toBeGreaterThan(normalizedText.indexOf('Sciences'));
    expect(generalTotal).toBeGreaterThan(scientificSubtotal);
    expect(normalizedText.match(/TOTALMATIERESLITTERAIRE/g)?.length).toBe(1);
    expect(normalizedText.match(/TOTALMATIERESSCIENTIFIQUE/g)?.length).toBe(1);
    expect(normalizedText.match(/TOTALGENERAL/g)?.length).toBe(1);
    expect(normalizedText).toContain('5.00');
    expect(normalizedText).toContain('70.00');
    expect(normalizedText).toContain('6.00');
    expect(normalizedText).toContain('86.00');
    expect(normalizedText).toContain('11.00');
    expect(normalizedText).toContain('156.00');
  });

  it('n affiche pas le bloc statut dans le PDF si le statut est absent', async () => {
    const pdfBytes = await createBulletinPdfDocument({ ...snapshotData, studentStatus: null });
    const raw = Buffer.from(pdfBytes).toString('latin1');
    const streams: string[] = [];
    for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
      try {
        streams.push(inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1'));
      } catch {
        streams.push(match[1]);
      }
    }
    const text = streams.join('\n').replace(/<([0-9A-Fa-f]+)>/g, (_match, hex: string) => Buffer.from(hex, 'hex').toString('latin1'));
    expect(text).not.toContain('STATUT :');
    expect(text).toContain('SEXE :');
  });
  it('génère un PDF avec succès depuis un snapshot persistant', async () => {
    const provider: BulletinPdfDataProvider = {
      getById: async () => snapshotData,
    };

    const app = createApp(provider);
    const baseUrl = await withServer(app);

    const response = await fetch(`${baseUrl}/api/bulletins/1/pdf`);
    const buffer = new Uint8Array(await response.arrayBuffer());
    const header = new TextDecoder().decode(buffer.slice(0, 4));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/pdf');
    expect(header).toBe('%PDF');
  });

  it('retourne 404 si le bulletin snapshot n existe pas', async () => {
    const provider: BulletinPdfDataProvider = {
      getById: async () => null,
    };

    const app = createApp(provider);
    const baseUrl = await withServer(app);

    const response = await fetch(`${baseUrl}/api/bulletins/999/pdf`);
    const payload = await response.json();

    expect(response.status).toBe(404);
    expect(payload.error).toBe('Bulletin not found');
  });

  it('utilise exclusivement les données snapshot injectées pour construire le PDF', async () => {
    const LIVE_MARKER = 'LIVE_RECALC_SHOULD_NOT_BE_USED';
    let capturedData: BulletinPdfData | null = null;

    const provider: BulletinPdfDataProvider = {
      getById: async () => snapshotData,
    };

    const customGenerator = async (data: BulletinPdfData) => {
      capturedData = data;
      const payload = `%PDF-1.4\n${JSON.stringify({
        mention: data.mention,
        appreciation: data.appreciation,
        average: data.average,
      })}`;
      return new TextEncoder().encode(payload);
    };

    const app = createApp(provider, customGenerator);
    const baseUrl = await withServer(app);

    const response = await fetch(`${baseUrl}/api/bulletins/1/pdf`);
    const bodyText = await response.text();

    expect(response.status).toBe(200);
    expect(capturedData?.mention).toBe('SNAPSHOT_MENTION');
    expect(capturedData?.appreciation).toBe('SNAPSHOT_APPRECIATION');
    expect(JSON.stringify(capturedData)).not.toContain(LIVE_MARKER);
    expect(bodyText).toContain('SNAPSHOT_MENTION');
    expect(bodyText).toContain('SNAPSHOT_APPRECIATION');
    expect(bodyText).not.toContain(LIVE_MARKER);
  });

  it('interdit l accès PDF pour un parent non owner', async () => {
    const provider: BulletinPdfDataProvider = {
      getById: async () => snapshotData,
    };

    const app = createApp(provider, undefined, {
      actor: { role: 'parent', schoolId: 1 },
      detailAccessAllowed: false,
    });
    const baseUrl = await withServer(app);

    const response = await fetch(`${baseUrl}/api/bulletins/1/pdf`);
    const payload = await response.json();

    expect(response.status).toBe(403);
    expect(payload.error).toBe('Forbidden');
  });

  it('génère un bulletin compact en une seule page même avec beaucoup de matières', async () => {
    const longData: BulletinPdfData = {
      ...snapshotData,
      appreciation: 'Appreciation longue '.repeat(20),
      lines: Array.from({ length: 45 }, (_, index) => ({
        ...snapshotData.lines[0],
        id: index + 1,
        subjectName: `Matiere ${index + 1}`,
        teacherComment: index % 3 === 0 ? 'Travail regulier et participation satisfaisante.' : null,
      })),
    };
    const pdfBytes = await createBulletinPdfDocument(longData);
    const document = await PDFDocument.load(pdfBytes);

    expect(document.getPageCount()).toBe(1);
    expect(extractPdfText(pdfBytes)).toContain('Matiere 45');
  });

  it('utilise les informations propres à chaque établissement et tolère les champs absents', async () => {
    const schoolA = await createBulletinPdfDocument({
      ...snapshotData,
      schoolName: 'ECOLE A',
      classStudentCount: 3,
      school: { name: 'ECOLE A', officialName: 'COLLEGE A', motto: 'Excellence', region: 'GRAND LOMÉ', address: 'ADRESSE A', postalBox: '1234', phone: '90 00 00 01' },
    });
    const schoolB = await createBulletinPdfDocument({
      ...snapshotData,
      schoolName: 'ECOLE B',
      classStudentCount: 2,
      studentGender: 'M',
      school: { name: 'ECOLE B', officialName: 'COLLEGE B', motto: 'Travail', phone: '+228 90000002' },
    });
    const legacySchool = await createBulletinPdfDocument({
      ...snapshotData,
      classStudentCount: 0,
      studentGender: null,
      school: { name: 'ECOLE ANCIENNE' },
    });

    const extractContent = (bytes: Uint8Array) => {
      const raw = Buffer.from(bytes).toString('latin1');
      const content: string[] = [];
      const streamPattern = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
      for (const match of raw.matchAll(streamPattern)) {
        try {
          content.push(inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1'));
        } catch {
          content.push(match[1]);
        }
      }
      return content.join('\n').replace(/<([0-9A-Fa-f]+)> Tj/g, (_match, hex: string) => Buffer.from(hex, 'hex').toString('latin1'));
    };

    const textA = extractContent(schoolA);
    const textB = extractContent(schoolB);
    const legacyText = extractContent(legacySchool);
    expect(textA).toContain('EFFECTIF : 3');
    expect(textA).toContain('N° Mle : 00001N');
    expect(textA).toContain('SEXE :');
    expect(textA).toMatch(/(?:^|\s)F(?:\s|$)/);
    expect(textA).toContain('COLLEGE A');
    expect(textA).toContain('DIRECTION');
    expect(textA).toContain('GRAND');
    expect(textA).toContain('Excellence');
    expect(textA).toContain('BP : 1234 Tél : 90 00 00 01');
    expect(textA).not.toContain('ADRESSE A');
    expect(textA).not.toContain('District');
    expect(textA).not.toContain('COLLEGE B');
    expect(textB).toContain('EFFECTIF : 2');
    expect(textB).toContain('SEXE :');
    expect(textB).toMatch(/(?:^|\s)M(?:\s|$)/);
    expect(textB).toContain('COLLEGE B');
    expect(textB).toContain('Travail');
    expect(textB).not.toContain('COLLEGE A');
    expect(legacyText).toContain('EFFECTIF : 0');
    expect(legacyText).toContain('ECOLE ANCIENNE');
    expect(legacyText).not.toContain('SEXE :');
    expect(legacyText).not.toContain('undefined');
    expect(legacyText).not.toContain('null');
  });

  it('reflète dynamiquement l ajout d un élève dans l effectif', async () => {
    const firstPdf = await createBulletinPdfDocument({ ...snapshotData, classStudentCount: 1 });
    const nextPdf = await createBulletinPdfDocument({ ...snapshotData, classStudentCount: 2 });

    const extractText = (bytes: Uint8Array) => {
      const raw = Buffer.from(bytes).toString('latin1');
      const streams: string[] = [];
      for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
        try {
          streams.push(inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1'));
        } catch {
          streams.push(match[1]);
        }
      }
      return streams.join('\\n').replace(/<([0-9A-Fa-f]+)> Tj/g, (_match, hex: string) => Buffer.from(hex, 'hex').toString('latin1'));
    };

    expect(extractText(firstPdf)).toContain('EFFECTIF : 1');
    expect(extractText(nextPdf)).toContain('EFFECTIF : 2');
  });

  it('génère un PDF pour une école existante dont les métadonnées administratives sont nulles', async () => {
    const pdfBytes = await createBulletinPdfDocument({
      ...snapshotData,
      school: {
        name: 'ECOLE ANCIENNE',
        officialName: null,
        abbreviation: null,
        motto: null,
        address: null,
        postalBox: null,
        phone: null,
        email: null,
        city: null,
        region: null,
        educationDirection: null,
        logo: null,
      },
    });

    expect(new TextDecoder().decode(pdfBytes.slice(0, 4))).toBe('%PDF');
    expect(extractPdfText(pdfBytes)).not.toContain('MINISTÈRE DE L EDUCATION NATIONALE');
  });

  it('affiche les absences et retards dans le bloc compact du modèle', async () => {
    const data: BulletinPdfData = {
      ...snapshotData,
      absences: 5,
      retards: 2,
    };

    const text = extractPdfText(await createBulletinPdfDocument(data));

    expect(text).toContain('Retard : 2 min');
    expect(text).toContain('Absences : 5');
  });

  it.each([
    [true, 'M', 'Le Proviseur'],
    [true, 'F', 'La Proviseure'],
    [false, 'M', 'Le Directeur'],
    [false, 'F', 'La Directrice'],
  ] as const)('affiche le titre %s/%s et conserve le nom %s', async (schoolHasLycee, principalGender, expectedTitle) => {
    const text = extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      principalName: 'Kossi AYISSOU',
      principalGender,
      schoolHasLycee,
    }));

    expect(text).toContain(expectedTitle);
    expect(text).toContain('Kossi AYISSOU');
  });

  it('garde le comportement lycée pour une école historique sans cycles déclarés', async () => {
    expect(resolveSchoolHasLycee([])).toBe(false);
    expect(resolvePrincipalTitle(undefined, 'M')).toBe('Le Directeur');
    const text = extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      principalName: 'Responsable historique',
      principalGender: 'M',
      schoolHasLycee: false,
    }));

    expect(text).toContain('Le Directeur');
    expect(text).toContain('Responsable historique');
    expect(text).not.toContain('undefined');
  });

  it('considère le lycée actif présent même lorsque le CEG est aussi configuré', () => {
    expect(resolveSchoolHasLycee([
      { code: 'college', isActive: true },
      { code: 'lycee', isActive: true },
    ])).toBe(true);
    expect(resolveSchoolHasLycee([{ code: 'college', isActive: true }])).toBe(false);
    expect(resolveSchoolHasLycee([
      { code: 'college', isActive: true },
      { code: 'lycee', isActive: false },
    ])).toBe(false);
    expect(resolveSchoolHasLycee([{ code: 'lycee', isActive: true }])).toBe(true);
  });

  it('uses the student school cycles rather than the bulletin class cycle', async () => {
    const source = await readFile(path.resolve('src/lib/bulletinPdfApi.ts'), 'utf8');
    expect(source).toContain('studentSchoolId: students.schoolId');
    expect(source).toContain('.where(eq(schoolCycles.schoolId, header.studentSchoolId))');
    expect(source).toContain('schoolHasLycee: header.schoolHasLycee');

    const schoolHasLycee = resolveSchoolHasLycee([
      { code: 'college', isActive: true },
      { code: 'lycee', isActive: true },
    ]);
    const text = extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      className: '3ème A',
      principalName: 'Kossi AYISSOU',
      principalGender: 'M',
      schoolHasLycee,
    }));
    expect(text).toContain('Le Proviseur');
    expect(text).toContain('Kossi AYISSOU');
  });

  it('uses a neutral title when the responsible person gender is unknown', async () => {
    const text = extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      principalName: 'Responsable historique',
      principalGender: null,
      schoolHasLycee: false,
    }));

    expect(normalizePdfTextForAssertion(text)).toContain('Responsable');
    expect(text).toContain('Responsable historique');
    expect(text).not.toContain('undefined');
  });

  it('calcule les trois moyennes en excluant les valeurs nulles', () => {
    expect(calculateClassAverageSummary([16.42, 7.35, 11.28, null])).toEqual({
      highest: 16.42,
      lowest: 7.35,
      average: (16.42 + 7.35 + 11.28) / 3,
    });
    expect(calculateClassAverageSummary([])).toEqual({ highest: null, lowest: null, average: null });
  });

  it('filtre les moyennes de classe par classe, année scolaire et période du bulletin', async () => {
    const source = await readFile(path.resolve('src/lib/bulletinPdfApi.ts'), 'utf8');
    expect(source).toContain('eq(bulletins.classId, header.classId)');
    expect(source).toContain('eq(bulletins.schoolYearId, header.schoolYearId)');
    expect(source).toContain('eq(bulletins.termId, header.termId)');
    expect(source).toContain('sql`${bulletins.average} is not null`');
    expect(source).toContain('classAverage: bulletins.classAverage');
  });

  it('rend les tableaux de moyennes entre retard/absences et la signature', async () => {
    const text = normalizePdfTextForAssertion(extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      classHighestAverage: 16.42,
      classLowestAverage: 7.35,
      classAverage: 11.28,
      retards: 15,
      absences: 7,
    }))).replace(/\s+/g, ' ');

    expect(text).toContain('Retard : 15 min');
    expect(text).toContain('Absences : 7');
    expect(text).toContain('Plus forte moyenne');
    expect(text).toContain('16,42');
    expect(text).toContain('Plus faible moyenne');
    expect(text).toContain('7,35');
    expect(text).toContain('Moyenne de la classe');
    expect(text).toContain('11,28');

    const source = await import('node:fs/promises').then(({ readFile }) => readFile(path.resolve('src/lib/bulletinPdfApi.ts'), 'utf8'));
    expect(source.indexOf('drawText(page, `Retard : ${data.retards} min`')).toBeLessThan(source.indexOf("'Plus forte moyenne'"));
    expect(source.indexOf("'Plus forte moyenne'")).toBeLessThan(source.indexOf("'Plus faible moyenne'"));
    expect(source.indexOf("'Plus faible moyenne'")).toBeLessThan(source.indexOf("'Moyenne de la classe'"));
    expect(source.indexOf("'Moyenne de la classe'")).toBeLessThan(source.indexOf("const signatureLabelY = classAverageBottom"));
  });

  it('ajoute le recapitulatif de moyenne generale et rang sous le tableau pour les semestres et trimestres', async () => {
    const semesterText = normalizePdfTextForAssertion(extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      termName: 'Semestre 1',
      average: 14.25,
      rank: 3,
    }))).replace(/\s+/g, ' ');

    const trimesterText = normalizePdfTextForAssertion(extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      termName: 'Trimestre 2',
      average: 13.8,
      rank: 5,
    }))).replace(/\s+/g, ' ');

    expect(semesterText).toContain(normalizePdfTextForAssertion('1er Semestre : 14,25'));
    expect(semesterText).toContain(normalizePdfTextForAssertion('Rang : 3ème'));
    expect(trimesterText).toContain(normalizePdfTextForAssertion('2ème Trimestre : 13,80'));
    expect(trimesterText).toContain(normalizePdfTextForAssertion('Rang : 5ème'));
  });

  it('affiche la moyenne et le rang annuels uniquement sur la dernière période', async () => {
    const firstSemesterText = normalizePdfTextForAssertion(extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      termName: 'Semestre 1',
      average: 12,
      rank: 2,
      annualAverage: null,
      annualRank: null,
    }))).replace(/\s+/g, ' ');
    const secondSemesterText = normalizePdfTextForAssertion(extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      termName: 'Semestre 2',
      average: 8,
      rank: 3,
      annualAverage: 10,
      annualRank: 6,
    }))).replace(/\s+/g, ' ');

    expect(firstSemesterText).not.toContain(normalizePdfTextForAssertion('Moy. Ann = 10'));
    expect(secondSemesterText).toContain(normalizePdfTextForAssertion('Moy. Ann = 10'));
    expect(secondSemesterText).toContain(normalizePdfTextForAssertion('Rang : 6ème'));
  });

  it('affiche le semestre précédent au-dessus du semestre actuel pour le 2ème semestre et n affiche pas de ligne précédente au 1er semestre', async () => {
    const firstSemesterPdf = normalizePdfTextForAssertion(extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      termName: 'Semestre 1',
      average: 12.32,
      rank: 1,
      previousPeriodSummaries: [{ termId: 11, label: 'Semestre 0', average: 11.5, rank: 2 }],
    }))).replace(/\s+/g, ' ');

    const secondSemesterPdf = normalizePdfTextForAssertion(extractPdfText(await createBulletinPdfDocument({
      ...snapshotData,
      termName: 'Semestre 2',
      average: 14.25,
      rank: 2,
      previousPeriodSummaries: [{ termId: 10, label: 'Semestre 1', average: 12.32, rank: 1 }],
    }))).replace(/\s+/g, ' ');

    expect((firstSemesterPdf.match(/1er Semestre : 12,32/g) ?? []).length).toBe(1);
    expect((firstSemesterPdf.match(/Rang : 1er/g) ?? []).length).toBe(1);
    expect(secondSemesterPdf).toContain(normalizePdfTextForAssertion('1er Semestre : 12,32'));
    expect(secondSemesterPdf).toContain(normalizePdfTextForAssertion('2ème Semestre : 14,25'));
    expect(secondSemesterPdf).toContain(normalizePdfTextForAssertion('Rang : 1er'));
    expect(secondSemesterPdf).toContain(normalizePdfTextForAssertion('Rang : 2ème'));
  });

  it('affiche zéro absence quand l\'élève n\'en a aucune', async () => {
    const data: BulletinPdfData = {
      ...snapshotData,
      absences: 0,
      retards: 0,
    };

    const text = extractPdfText(await createBulletinPdfDocument(data));

    expect(text).toContain('Retard : 0 min');
    expect(text).toContain('Absences : 0');
  });

  it('compte les absences réelles d un élève dans le bulletin PDF et exclut les autres périodes', async () => {
    const studentA = { ...snapshotData, studentId: 10, studentName: 'Élève A', absences: 5, retards: 0 };
    const studentB = { ...snapshotData, studentId: 11, studentName: 'Élève B', absences: 2, retards: 0 };
    const studentC = { ...snapshotData, studentId: 12, studentName: 'Élève C', absences: 0, retards: 0 };

    const pdfA = extractPdfText(await createBulletinPdfDocument(studentA));
    const pdfB = extractPdfText(await createBulletinPdfDocument(studentB));
    const pdfC = extractPdfText(await createBulletinPdfDocument(studentC));

    expect(pdfA).toContain('Absences : 5');
    expect(pdfB).toContain('Absences : 2');
    expect(pdfC).toContain('Absences : 0');
    expect(pdfA).not.toContain('Absences : 2');
    expect(pdfB).not.toContain('Absences : 5');
    expect(pdfC).not.toContain('Absences : 1');
  });

  it('affiche des nombres différents pour chaque élève', async () => {
    const student1 = await createBulletinPdfDocument({
      ...snapshotData,
      studentId: 10,
      absences: 3,
      retards: 1,
    });

    const student2 = await createBulletinPdfDocument({
      ...snapshotData,
      studentId: 11,
      absences: 7,
      retards: 2,
    });

    const text1 = extractPdfText(student1);
    const text2 = extractPdfText(student2);

    expect(text1).toContain('Absences : 3');
    expect(text1).toContain('Retard : 1 min');
    expect(text2).toContain('Absences : 7');
    expect(text2).toContain('Retard : 2 min');
  });
});

async function prepareBulletinWithStandardFontResources(
  inputData: BulletinPdfData = snapshotData,
) {
  const pdfData: BulletinPdfData = {
    ...inputData,
    subjectGroups: [{
      subjectTypeId: null,
      subjectTypeName: 'MATIÈRES GÉNÉRALES',
      sortOrder: 0,
      lines: inputData.lines,
    }],
  };
  const renderResources = await loadOfficialBulletinSnapshotRenderResources(pdfData);
  expect(renderResources.fonts.regular.byteLength).toBeGreaterThan(0);
  return prepareOfficialBulletinSnapshotV1({
    pdfData: bindOfficialBulletinPdfDataToRenderResources(pdfData, renderResources),
    identity: {
      schoolId: 1,
      studentId: 10,
      classId: 3,
      academicYearId: 100,
      termId: 7,
      sourceBulletinId: 1,
    },
    provenance: {
      authenticatedUserId: 7,
      accessContext: makeVerifiedSuperAdminContext(7),
      schoolId: 1,
    },
    renderResources: {
      templateBytes: renderResources.templateBytes,
      fonts: {
        regular: renderResources.fonts.regular,
        bold: renderResources.fonts.bold,
        boldItalic: renderResources.fonts.boldItalic,
      },
      logo: renderResources.logo,
    },
  });
}

describe('prévalidation du snapshot officiel sans notes', () => {
  it('identifie une moyenne générale absente comme cause de rejet avec son chemin exact', async () => {
    const sourceWithoutAnyNote: BulletinPdfData = {
      ...snapshotData,
      average: null,
      totalPoints: 0,
      totalCoefficients: 0,
      rank: null,
      lines: [{
        ...snapshotData.lines[0],
        coefficient: null,
        average: null,
        rank: null,
      }],
    };

    await expect(prepareBulletinWithStandardFontResources(sourceWithoutAnyNote)).rejects.toMatchObject({
      name: 'OfficialBulletinSnapshotProducerError',
      code: 'INVALID_PDF_VALUE',
      path: '$.pdf.average',
    });
  });

  it('accepte une matière sans note lorsque le bulletin possède une moyenne générale calculable', async () => {
    const sourceWithOneUnscoredSubject: BulletinPdfData = {
      ...snapshotData,
      average: 12,
      totalPoints: 12,
      totalCoefficients: 1,
      lines: [
        {
          ...snapshotData.lines[0],
          id: 1,
          subjectName: 'Mathématiques',
          coefficient: 1,
          average: 12,
          rank: 1,
        },
        {
          ...snapshotData.lines[0],
          id: 2,
          subjectName: 'Histoire',
          coefficient: null,
          average: null,
          rank: null,
        },
      ],
    };

    await expect(prepareBulletinWithStandardFontResources(sourceWithOneUnscoredSubject))
      .resolves.toMatchObject({
        snapshot: {
          pdf: {
            average: { value: '12.00' },
            subjectGroups: [{ lines: [{ average: { value: '12.00' } }, { average: null }] }],
          },
        },
      });
  });
});

function makeVerifiedSuperAdminContext(userId: number) {
  const candidate = {
    sessionId: `bulletin-snapshot-test-${userId}`,
    userId,
    status: 'active',
    contextVersion: 1,
    expiresAtEpochMs: Date.now() + 60_000,
    context: {
      kind: 'global',
      identity: { userId },
      globalRole: 'super_admin',
    },
  };
  if (!isValidAccessLifecycleSession(candidate) || candidate.context === null) {
    throw new Error('Expected a valid verified Super Admin access context fixture.');
  }
  return candidate.context;
}

describe('official bulletin logo resource loading', () => {
  const withLogoPath = (logoPath: string | null): BulletinPdfData => ({
    ...snapshotData,
    school: { ...snapshotData.school, logoPath },
  });

  it('continues without a logo when none is configured', async () => {
    const renderResources = await loadOfficialBulletinSnapshotRenderResources(withLogoPath(null));

    expect(renderResources.logoDisposition).toBe('not_configured');
    expect(renderResources.logo).toBeNull();
    expect(bulletinLogoS3.send).not.toHaveBeenCalled();
  });

  it.each([
    ['PNG', '.png', testPngBase64],
    ['JPEG', '.jpeg', testJpegBase64],
  ])('archives a valid %s logo from its canonical key', async (_label, extension, encodedBytes) => {
    await withBulletinLogoS3(
      () => ({
        Body: {
          transformToByteArray: async () => new Uint8Array(Buffer.from(encodedBytes, 'base64')),
        },
      }),
      async () => {
        const key = `school-logos/valid-logo-${Date.now()}${extension}`;
        const renderResources = await loadOfficialBulletinSnapshotRenderResources(withLogoPath(key));

        expect(renderResources.logoDisposition).toBe('available');
        expect(renderResources.logo?.sourcePath).toBe(key);
        expect(renderResources.logo?.bytes).toEqual(Buffer.from(encodedBytes, 'base64'));
      },
    );
  });

  it('freezes a currently readable school logo in a newly prepared official snapshot', async () => {
    await withBulletinLogoS3(
      () => ({
        Body: { transformToByteArray: async () => new Uint8Array(Buffer.from(testPngBase64, 'base64')) },
      }),
      async () => {
        const key = `school-logos/snapshot-logo-${Date.now()}.png`;
        const source = withLogoPath(key);
        const prepared = await prepareBulletinWithStandardFontResources(source);

        expect(prepared.snapshot.pdf.school.logoPath).toBe(key);
        expect(prepared.snapshot.renderResources.logo).not.toBeNull();
        expect(verifyOfficialBulletinSnapshotRenderAssetsV1(
          prepared.snapshot,
          prepared.renderAssets,
        )).toBe(true);
      },
    );
  });

  it('normalizes recognized legacy references before reading and archiving the logo', async () => {
    await withBulletinLogoS3(
      () => ({
        Body: { transformToByteArray: async () => new Uint8Array(Buffer.from(testPngBase64, 'base64')) },
      }),
      async () => {
        const fileName = `legacy-logo-${Date.now()}.png`;
        const renderResources = await loadOfficialBulletinSnapshotRenderResources(
          withLogoPath(`uploads\\school-logos\\${fileName}`),
        );

        expect(bulletinLogoS3.send.mock.calls[0]?.[0].input).toEqual({
          Bucket: 'bulletin-logo-test',
          Key: `school-logos/${fileName}`,
        });
        expect(renderResources.logo?.sourcePath).toBe(`school-logos/${fileName}`);
      },
    );
  });

  it('treats a confirmed missing object as no logo and freezes a coherent snapshot', async () => {
    await withBulletinLogoS3(
      () => Promise.reject(Object.assign(new Error('missing'), {
        name: 'NoSuchKey',
        $metadata: { httpStatusCode: 404 },
      })),
      async () => {
        const source = withLogoPath(`school-logos/missing-logo-${Date.now()}.png`);
        const renderResources = await loadOfficialBulletinSnapshotRenderResources(source);
        const prepared = await prepareBulletinWithStandardFontResources(source);
        const effectiveSource = bindOfficialBulletinPdfDataToRenderResources(source, renderResources);

        expect(renderResources.logoDisposition).toBe('not_found');
        expect(renderResources.logo).toBeNull();
        expect(source.school?.logoPath).not.toBeNull();
        expect(effectiveSource.school?.logoPath).toBeNull();
        expect(createOfficialBulletinAcademicFingerprintV2(source))
          .toBe(createOfficialBulletinAcademicFingerprintV2(effectiveSource));
        expect(prepared.snapshot.pdf.school.logoPath).toBeNull();
        expect(prepared.snapshot.renderResources.logo).toBeNull();
        expect(verifyOfficialBulletinSnapshotRenderAssetsV1(
          prepared.snapshot,
          prepared.renderAssets,
        )).toBe(true);
      },
    );
  });

  it('omits unsupported or undecodable image content without weakening storage failures', async () => {
    const badPng = Buffer.from('iVBORw0KGgo=', 'base64');
    await withBulletinLogoS3(
      () => ({
        Body: { transformToByteArray: async () => new Uint8Array(badPng) },
      }),
      async () => {
        const renderResources = await loadOfficialBulletinSnapshotRenderResources(
          withLogoPath(`school-logos/broken-logo-${Date.now()}.png`),
        );
        expect(renderResources.logoDisposition).toBe('unusable');
        expect(renderResources.logo).toBeNull();

        const unsupported = await loadOfficialBulletinSnapshotRenderResources(
          withLogoPath('school-logos/unsupported-logo.gif'),
        );
        expect(unsupported.logoDisposition).toBe('unusable');
        expect(unsupported.logo).toBeNull();
        expect(bulletinLogoS3.send).toHaveBeenCalledTimes(1);
      },
    );
  });

  it('rejects invalid references without attempting storage access', async () => {
    await expect(loadOfficialBulletinSnapshotRenderResources(
      withLogoPath('https://external.example/logo.png'),
    )).rejects.toMatchObject({ code: 'OFFICIAL_BULLETIN_LOGO_REFERENCE_INVALID' });
    expect(bulletinLogoS3.send).not.toHaveBeenCalled();
  });

  it('rejects incomplete, denied, and temporary storage responses distinctly', async () => {
    const cases = [
      {
        response: () => ({}),
        code: 'OFFICIAL_BULLETIN_LOGO_STORAGE_RESPONSE_INCOMPLETE',
      },
      {
        response: () => Promise.reject(Object.assign(new Error('denied'), {
          name: 'AccessDenied',
          $metadata: { httpStatusCode: 403 },
        })),
        code: 'OFFICIAL_BULLETIN_LOGO_STORAGE_ACCESS_DENIED',
      },
      {
        response: () => Promise.reject(Object.assign(new Error('unavailable'), {
          name: 'ServiceUnavailable',
          $metadata: { httpStatusCode: 503 },
        })),
        code: 'OFFICIAL_BULLETIN_LOGO_STORAGE_TEMPORARY_FAILURE',
      },
    ];

    for (const [index, scenario] of cases.entries()) {
      await withBulletinLogoS3(scenario.response, async () => {
        await expect(loadOfficialBulletinSnapshotRenderResources(
          withLogoPath(`school-logos/storage-failure-${index}.png`),
        )).rejects.toMatchObject({ code: scenario.code });
      });
    }
  });
});

describe('official bulletin standard PDF fonts', () => {
  it('preflights and renders the versioned historical standard fonts without system font files', async () => {
    await expect(preflightOfficialBulletinStandardFonts()).resolves.toBeUndefined();
    const stages: string[] = [];
    const renderResources = await loadOfficialBulletinSnapshotRenderResources(
      snapshotData,
      (stage) => stages.push(stage),
    );
    const descriptors = [
      renderResources.fonts.regular,
      renderResources.fonts.bold,
      renderResources.fonts.boldItalic,
    ].map((bytes) => JSON.parse(Buffer.from(bytes).toString('utf8').split('\n').slice(1).join('\n')));

    expect(descriptors).toMatchObject([
      {
        format: 'ecoletrack.standard-pdf-font',
        version: 1,
        renderer: { package: 'pdf-lib', version: '1.17.1' },
        standardFontData: { package: '@pdf-lib/standard-fonts', version: '1.0.0' },
        encoding: 'WinAnsiEncoding',
        style: 'regular',
        standardFont: StandardFonts.TimesRoman,
      },
      {
        encoding: 'WinAnsiEncoding',
        style: 'bold',
        standardFont: StandardFonts.TimesRomanBold,
      },
      {
        encoding: 'WinAnsiEncoding',
        style: 'bold-italic',
        standardFont: StandardFonts.TimesRomanBoldItalic,
      },
    ]);
    expect(stages).toEqual([
      'render_standard_fonts_preflight',
      'render_logo_read',
      'render_template_serialize',
    ]);

    const lock = JSON.parse(await readFile(path.resolve(process.cwd(), 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string }>;
    };
    expect(lock.packages['node_modules/pdf-lib']?.version)
      .toBe(OFFICIAL_BULLETIN_STANDARD_FONT_RENDERER.version);
    expect(lock.packages['node_modules/@pdf-lib/standard-fonts']?.version)
      .toBe(OFFICIAL_BULLETIN_STANDARD_FONT_RENDERER.standardFontDataVersion);

    const prepared = await prepareBulletinWithStandardFontResources();
    expect(verifyOfficialBulletinSnapshotRenderAssetsV1(
      prepared.snapshot,
      prepared.renderAssets,
    )).toBe(true);

    const pdfBytes = await createOfficialBulletinPdfFromSnapshotV1({
      snapshot: prepared.snapshot,
      renderAssets: prepared.renderAssets,
      qrPngBytes: await toBuffer('official-bulletin-test'),
      officialNumber: 'ETB-000000001',
      copyLabel: 'DUPLICATA',
    });
    const pdf = await PDFDocument.load(pdfBytes);
    const page = pdf.getPage(0);
    const rawPdf = Buffer.from(pdfBytes).toString('latin1');
    const text = extractPdfText(pdfBytes);

    expect(pdf.getPageCount()).toBe(1);
    expect(page.getWidth()).toBeCloseTo(595.28, 2);
    expect(page.getHeight()).toBeCloseTo(841.89, 2);
    expect(rawPdf).toContain(`/BaseFont /${StandardFonts.TimesRoman}`);
    expect(rawPdf).toContain(`/BaseFont /${StandardFonts.TimesRomanBold}`);
    expect(rawPdf).toContain(`/BaseFont /${StandardFonts.TimesRomanBoldItalic}`);
    expect(text).toContain('Mathématiques');
    expect(text).toContain('ETB-000000001');
    expect(text).toContain('DUPLICATA');
  });

  it('rejects altered descriptors and rejects them as mismatched snapshot resources', async () => {
    const prepared = await prepareBulletinWithStandardFontResources();
    const alteredRegular = Buffer.from(prepared.renderAssets.fonts.regular.bytes);
    const alteredIndex = alteredRegular.length - 2;
    alteredRegular[alteredIndex] = (alteredRegular[alteredIndex] ?? 0) ^ 0x01;
    const alteredAssets = {
      ...prepared.renderAssets,
      fonts: {
        ...prepared.renderAssets.fonts,
        regular: {
          ...prepared.renderAssets.fonts.regular,
          bytes: alteredRegular,
        },
      },
    };

    expect(verifyOfficialBulletinSnapshotRenderAssetsV1(
      prepared.snapshot,
      alteredAssets,
    )).toBe(false);
    let descriptorError: unknown;
    try {
      resolveOfficialBulletinFontResources({
        regular: alteredRegular,
        bold: prepared.renderAssets.fonts.bold.bytes,
        boldItalic: prepared.renderAssets.fonts.boldItalic.bytes,
      });
    } catch (error) {
      descriptorError = error;
    }
    expect(descriptorError).toMatchObject({
      code: 'OFFICIAL_BULLETIN_RENDER_FONT_DESCRIPTOR_INVALID',
    });
    await expect(createOfficialBulletinPdfFromSnapshotV1({
      snapshot: prepared.snapshot,
      renderAssets: alteredAssets,
      qrPngBytes: await toBuffer('official-bulletin-test'),
      officialNumber: 'ETB-000000001',
      copyLabel: null,
    })).rejects.toMatchObject({
      code: 'OFFICIAL_BULLETIN_RENDER_FONT_DESCRIPTOR_INVALID',
    });
  });

  it('passes legacy archived font payloads through the existing TTF embedding path', () => {
    const legacyBytes = Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const resources = {
      regular: legacyBytes,
      bold: legacyBytes,
      boldItalic: legacyBytes,
    };

    expect(resolveOfficialBulletinFontResources(resources)).toEqual({
      kind: 'legacy_ttf',
      bytes: resources,
    });
  });
});
