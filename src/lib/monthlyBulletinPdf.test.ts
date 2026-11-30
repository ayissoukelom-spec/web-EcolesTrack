import { describe, expect, it, vi } from 'vitest';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDocument,
  PDFRawStream,
} from 'pdf-lib';
import {
  createMonthlyBulletinPdfDocument,
  type MonthlyBulletinPdfData,
} from './monthlyBulletinPdf';

vi.mock('../db/index.ts', () => ({ db: {} }));

const baseData: MonthlyBulletinPdfData = {
  id: '00000000-0000-4000-8000-000000000001',
  schoolId: 1,
  studentId: 1,
  studentName: 'Dupont Alice',
  className: 'Terminale C',
  classSize: 32,
  schoolName: 'École Test',
  schoolOfficialName: 'École officielle Test',
  schoolAbbreviation: null,
  schoolAddress: null,
  schoolPhone: null,
  schoolEmail: null,
  principalName: 'KOUASSI Jean',
  principalGender: 'M',
  schoolHasLycee: true,
  logoPath: null,
  schoolYearName: '2026-2027',
  termName: 'Trimestre 2',
  termStartDate: '2026-11-01',
  termEndDate: '2026-12-31',
  periodMonth: '2026-11-01',
  average: 13.25,
  classAverage: 12.75,
  rank: 4,
  totalPoints: 39.75,
  totalCoefficients: 3,
  appreciation: 'Bonne progression.',
  unjustifiedAbsencesCount: 2,
  unjustifiedLateArrivalMinutes: 15,
  evaluationSelectionSnapshot: [
    { evaluationId: 1, type: 'evaluation_mensuelle', subject: 'Mathématiques' },
  ],
  subjectResultsSnapshot: [
    {
      subject: 'Mathématiques',
      interrogation: null,
      devoir: null,
      evaluationMensuelle: 14,
      average: 14,
      coefficient: 2,
      points: 28,
    },
  ],
  subjectCodes: { Mathématiques: 'MATH' },
};

const getPageContent = (pdf: PDFDocument, pageIndex = 0): string => {
  const contents = pdf.getPage(pageIndex).node.Contents();
  if (!contents) return '';
  const streams = contents instanceof PDFArray ? contents.asArray() : [contents];
  const encoded = streams.map((value) => {
    const stream = pdf.context.lookup(value);
    if (!(stream instanceof PDFRawStream)) throw new Error('Expected PDF content stream.');
    return new TextDecoder('windows-1252').decode(decodePDFRawStream(stream).decode());
  }).join('\n');
  return encoded.replace(/<([0-9a-f]+)> Tj/gi, (_match, hex: string) => (
    new TextDecoder('windows-1252').decode(
      Uint8Array.from(hex.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16)),
    )
  ));
};

const renderPdf = async (data: MonthlyBulletinPdfData) => {
  const bytes = await createMonthlyBulletinPdfDocument(data);
  const pdf = await PDFDocument.load(bytes);
  return { bytes, pdf, content: getPageContent(pdf) };
};

describe('monthlyBulletinPdf', () => {
  it('renders only monthly rows in the compact layout and uses stored snapshot results', async () => {
    const { pdf, content } = await renderPdf(baseData);
    const page = pdf.getPage(0);

    expect(page.getWidth()).toBe(595.28);
    expect(page.getHeight()).toBe(419.53);
    expect(content).toContain('BULLETIN MENSUEL');
    expect(content).toContain('novembre 2026');
    expect(content).toContain('Évaluation mensuelle');
    expect(content).not.toContain('Interrogations');
    expect(content).not.toContain('Devoirs');
    expect(content).not.toContain('Moyenne / matière');
    expect(content).toContain('Total des points');
    expect(content).toContain('Total des coefficients');
    expect(content).toContain('Moyenne générale');
    expect(content).toContain('Moyenne de classe');
    expect(content).toContain('Absences injustifiées');
    expect(content).toContain('Retards injustifiés');
    expect(content).toContain('Bonne progression.');
  });

  it.each([
    ['interrogation', 'Interrogations', 'Devoirs'],
    ['devoir', 'Devoirs', 'Interrogations'],
  ])('shows the %s row independently from the other selected category', async (type, visibleRow, hiddenRow) => {
    const { content } = await renderPdf({
      ...baseData,
      evaluationSelectionSnapshot: [{ evaluationId: 2, type, subject: 'Mathématiques' }],
    });

    expect(content).toContain(visibleRow);
    expect(content).not.toContain(hiddenRow);
  });

  it('renders both interrogation and devoir rows when both are in the snapshot', async () => {
    const { content } = await renderPdf({
      ...baseData,
      evaluationSelectionSnapshot: [
        { evaluationId: 1, type: 'interrogation', subject: 'Mathématiques' },
        { evaluationId: 2, type: 'devoir', subject: 'Mathématiques' },
        { evaluationId: 3, type: 'evaluation_mensuelle', subject: 'Mathématiques' },
      ],
    });

    expect(content).toContain('Interrogations');
    expect(content).toContain('Devoirs');
    expect(content).toContain('Évaluation mensuelle');
    expect(content).toContain('Moyenne / matière');
  });

  it('renders missing marks as dashes rather than zero or replacement characters', async () => {
    const { content } = await renderPdf({
      ...baseData,
      subjectResultsSnapshot: [{
        subject: 'Mathématiques',
        interrogation: null,
        devoir: null,
        evaluationMensuelle: null,
        average: null,
        coefficient: 2,
        points: null,
      }],
    });

    expect(content).not.toContain('(0,00) Tj');
    expect(content).not.toContain('(?) Tj');
    expect(content).toMatch(/\\227|\\226|[\u0096\u0097–—]/);
  });

  it('keeps long subject labels readable on a wide page and includes the required signatures', async () => {
    const subjects = Array.from({ length: 14 }, (_, index) => ({
      subject: `Matière très longue numéro ${index + 1} avec un intitulé détaillé`,
      interrogation: null,
      devoir: null,
      evaluationMensuelle: 10 + index / 10,
      average: 10 + index / 10,
      coefficient: 1,
      points: 10 + index / 10,
    }));
    const { pdf, content } = await renderPdf({
      ...baseData,
      subjectResultsSnapshot: subjects,
      subjectCodes: {},
    });
    const page = pdf.getPage(0);
    const minimumWidth = 24 * 2 + 105 + subjects.length * 58;

    expect(page.getWidth()).toBeGreaterThanOrEqual(minimumWidth);
    expect(content).toContain('Matière très longu...');
    expect(content).toContain('...');
    expect(content).toContain('Visa du parent');
    expect(content).toContain('Proviseur');
  });

  it('uses the director title for a non-lycée and excludes official marks and teacher signatures', async () => {
    const { content } = await renderPdf({
      ...baseData,
      schoolHasLycee: false,
      principalGender: 'F',
      principalName: 'KOUASSI Jeanne',
    });

    expect(content).toContain('Directrice');
    expect(content).toContain('Visa du parent');
    expect(content).not.toMatch(/QR|DUPLICATA|ORIGINAL|signature.*enseignant/i);
  });
});
