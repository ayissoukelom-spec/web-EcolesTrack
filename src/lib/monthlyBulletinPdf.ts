import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { normalizeSchoolLogoReference, readStoredFile } from './fileStorage';
import { resolvePrincipalTitle } from './bulletinPdfApi';

export interface MonthlyBulletinPdfData {
  id: string;
  schoolId: number;
  studentId: number;
  studentName: string;
  className: string;
  classSize: number;
  schoolName: string;
  schoolOfficialName: string | null;
  schoolAbbreviation: string | null;
  schoolAddress: string | null;
  schoolPhone: string | null;
  schoolEmail: string | null;
  principalName: string | null;
  principalGender: string | null;
  schoolHasLycee: boolean;
  logoPath: string | null;
  schoolYearName: string;
  termName: string | null;
  termStartDate: string | null;
  termEndDate: string | null;
  periodMonth: string;
  average: number | null;
  classAverage: number | null;
  rank: number | null;
  totalPoints: number;
  totalCoefficients: number;
  appreciation: string | null;
  unjustifiedAbsencesCount: number;
  unjustifiedLateArrivalMinutes: number;
  evaluationSelectionSnapshot: Array<Record<string, unknown>>;
  subjectResultsSnapshot: Array<Record<string, unknown>>;
  subjectCodes: Record<string, string>;
}

const sanitizePdfText = (value: unknown): string => String(value ?? '')
  .replace(/[\r\n\t]+/g, ' ')
  .replace(/[^\x20-\x7E\u00C0-\u024F\u0370-\u03FF\u1E00-\u1EFF\u2013\u2014]/g, '?')
  .trim();

const monthLabel = (periodMonth: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(periodMonth);
  if (!match) return periodMonth;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  return date.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};

const formatNumber = (value: unknown, digits = 2): string => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return value.toFixed(digits).replace('.', ',');
};

const normalizeCategory = (value: unknown): string | null => {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === 'interrogation') return 'interrogation';
  if (normalized === 'devoir') return 'devoir';
  if (normalized === 'evaluation_mensuelle') return 'evaluationMensuelle';
  return null;
};

const fitText = (
  text: string,
  font: PDFFont,
  maxWidth: number,
  initialSize: number,
  minimumSize: number,
): { text: string; size: number } => {
  let size = initialSize;
  let current = sanitizePdfText(text);
  while (size > minimumSize && font.widthOfTextAtSize(current, size) > maxWidth) size -= 0.25;
  if (font.widthOfTextAtSize(current, size) <= maxWidth) return { text: current, size };
  while (current.length > 1 && font.widthOfTextAtSize(`${current}...`, size) > maxWidth) {
    current = current.slice(0, -1);
  }
  return { text: `${current}...`, size };
};

const drawText = (
  page: PDFPage,
  text: string,
  x: number,
  y: number,
  size: number,
  font: PDFFont,
  color = rgb(0, 0, 0),
) => {
  page.drawText(sanitizePdfText(text), { x, y, size, font, color });
};

export const createMonthlyBulletinPdfDocument = async (
  data: MonthlyBulletinPdfData,
): Promise<Uint8Array> => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const subjectResults = data.subjectResultsSnapshot
    .filter((row) => typeof row.subject === 'string' && row.subject.trim().length > 0)
    .map((row) => ({
      subject: String(row.subject).trim(),
      interrogation: typeof row.interrogation === 'number' ? row.interrogation : null,
      devoir: typeof row.devoir === 'number' ? row.devoir : null,
      evaluationMensuelle: typeof row.evaluationMensuelle === 'number' ? row.evaluationMensuelle : null,
      average: typeof row.average === 'number' ? row.average : null,
      coefficient: typeof row.coefficient === 'number' ? row.coefficient : null,
      points: typeof row.points === 'number' ? row.points : null,
    }));
  const categoryTypes = new Set(
    data.evaluationSelectionSnapshot
      .map((evaluation) => normalizeCategory(evaluation.type))
      .filter((category): category is string => category != null),
  );
  const showInterrogations = categoryTypes.has('interrogation');
  const showDevoirs = categoryTypes.has('devoir');
  const showMonthlyAverage = !(categoryTypes.size === 1 && categoryTypes.has('evaluationMensuelle'));
  const subjectCount = subjectResults.length;
  const tableRows = 2 + (showInterrogations ? 1 : 0) + (showDevoirs ? 1 : 0)
    + 1 + (showMonthlyAverage ? 1 : 0) + 1 + 1;
  const rowHeight = 17;
  const margin = 24;
  const labelWidth = 105;
  const compactPageWidth = 595.28;
  const compactSubjectWidth = subjectCount > 0
    ? (compactPageWidth - margin * 2 - labelWidth) / subjectCount
    : compactPageWidth - margin * 2 - labelWidth;
  const pageWidth = compactSubjectWidth >= 58
    ? compactPageWidth
    : margin * 2 + labelWidth + subjectCount * 58;
  const pageHeight = Math.max(419.53, 300 + tableRows * rowHeight + Math.max(0, subjectCount - 8) * 4);
  const page = pdf.addPage([pageWidth, pageHeight]);
  let logoImage: Awaited<ReturnType<PDFDocument['embedPng']>> | Awaited<ReturnType<PDFDocument['embedJpg']>> | null = null;
  if (data.logoPath) {
    const normalizedLogoPath = normalizeSchoolLogoReference(data.logoPath);
    if (normalizedLogoPath) {
      try {
        const stored = await readStoredFile('school-logos', normalizedLogoPath);
        if (stored) {
          const extension = normalizedLogoPath.toLowerCase();
          if (extension.endsWith('.png')) logoImage = await pdf.embedPng(stored);
          if (extension.endsWith('.jpg') || extension.endsWith('.jpeg')) logoImage = await pdf.embedJpg(stored);
        }
      } catch {
        logoImage = null;
      }
    }
  }

  const black = rgb(0, 0, 0);
  const top = pageHeight - 18;
  if (logoImage) {
    page.drawImage(logoImage, { x: margin, y: top - 52, width: 52, height: 52 });
  }
  const schoolName = data.schoolOfficialName?.trim() || data.schoolName;
  const schoolNameSize = 12;
  const schoolNameWidth = bold.widthOfTextAtSize(sanitizePdfText(schoolName), schoolNameSize);
  drawText(page, schoolName, pageWidth / 2 - schoolNameWidth / 2, top - 10, schoolNameSize, bold);
  page.drawLine({
    start: { x: pageWidth / 2 - schoolNameWidth / 2, y: top - 13 },
    end: { x: pageWidth / 2 + schoolNameWidth / 2, y: top - 13 },
    color: black,
    thickness: 0.7,
  });
  if (data.schoolAbbreviation) {
    const abbreviationWidth = bold.widthOfTextAtSize(sanitizePdfText(data.schoolAbbreviation), 9);
    drawText(page, data.schoolAbbreviation, pageWidth / 2 - abbreviationWidth / 2, top - 26, 9, bold);
  }
  const title = 'BULLETIN MENSUEL';
  const titleWidth = bold.widthOfTextAtSize(title, 13);
  drawText(page, title, pageWidth - margin - titleWidth, top - 12, 13, bold);

  let y = top - 64;
  const headerRows = [
    [`Mois : ${monthLabel(data.periodMonth)}`, `Année scolaire : ${data.schoolYearName}`],
    [`Élève : ${data.studentName}`, `Classe : ${data.className} — Effectif : ${data.classSize}`],
    [`Période : ${data.termName || '—'}`, data.termStartDate && data.termEndDate
      ? `Du ${data.termStartDate} au ${data.termEndDate}`
      : ''],
  ];
  headerRows.forEach((columns) => {
    columns.forEach((text, index) => {
      if (text) drawText(page, text, margin + index * ((pageWidth - margin * 2) / 2), y, 8.5, bold);
    });
    y -= 15;
  });

  y -= 4;
  const subjectWidth = subjectCount > 0
    ? (pageWidth - margin * 2 - labelWidth) / subjectCount
    : pageWidth - margin * 2;
  const tableLeft = margin;
  const tableWidth = subjectCount > 0
    ? labelWidth + subjectWidth * subjectCount
    : pageWidth - margin * 2;

  const drawCell = (text: string, x: number, cellY: number, width: number, height: number, textFont: PDFFont, align: 'left' | 'center' = 'left') => {
    const fitted = fitText(text, textFont, width - 6, 7.5, 5.5);
    const textWidth = textFont.widthOfTextAtSize(fitted.text, fitted.size);
    const textX = align === 'center' ? x + (width - textWidth) / 2 : x + 3;
    drawText(page, fitted.text, textX, cellY - height + 5.5, fitted.size, textFont);
  };

  const tableTop = y;
  page.drawRectangle({
    x: tableLeft,
    y: tableTop - rowHeight,
    width: tableWidth,
    height: rowHeight,
    borderColor: black,
    borderWidth: 0.7,
  });
  drawCell('Matières', tableLeft, tableTop, labelWidth, rowHeight, bold);
  subjectResults.forEach((result, index) => {
    const x = tableLeft + labelWidth + index * subjectWidth;
    page.drawRectangle({ x, y: tableTop - rowHeight, width: subjectWidth, height: rowHeight, borderColor: black, borderWidth: 0.7 });
    const code = data.subjectCodes[result.subject]?.trim();
    drawCell(code || result.subject, x, tableTop, subjectWidth, rowHeight, bold, 'center');
  });

  let currentRowY = tableTop - rowHeight;
  const rows: Array<{ label: string; getValue: (result: (typeof subjectResults)[number]) => unknown }> = [];
  if (showInterrogations) rows.push({ label: 'Interrogations', getValue: (result) => result.interrogation });
  if (showDevoirs) rows.push({ label: 'Devoirs', getValue: (result) => result.devoir });
  rows.push({ label: 'Évaluation mensuelle', getValue: (result) => result.evaluationMensuelle });
  if (showMonthlyAverage) rows.push({ label: 'Moyenne / matière', getValue: (result) => result.average });
  rows.push({ label: 'Coefficient', getValue: (result) => result.coefficient });
  rows.push({ label: 'Points', getValue: (result) => result.points });

  rows.forEach((row) => {
    currentRowY -= rowHeight;
    page.drawRectangle({
      x: tableLeft,
      y: currentRowY,
      width: labelWidth,
      height: rowHeight,
      borderColor: black,
      borderWidth: 0.7,
    });
    drawCell(row.label, tableLeft, currentRowY + rowHeight, labelWidth, rowHeight, bold);
    subjectResults.forEach((result, index) => {
      const x = tableLeft + labelWidth + index * subjectWidth;
      page.drawRectangle({ x, y: currentRowY, width: subjectWidth, height: rowHeight, borderColor: black, borderWidth: 0.7 });
      const value = row.getValue(result);
      drawCell(value == null ? '—' : formatNumber(value), x, currentRowY + rowHeight, subjectWidth, rowHeight, font, 'center');
    });
  });

  y = currentRowY - 14;
  const resultColumns = [
    `Total des points : ${formatNumber(data.totalPoints, 2)}`,
    `Total des coefficients : ${formatNumber(data.totalCoefficients, 2)}`,
    `Moyenne générale : ${formatNumber(data.average)}`,
    `Rang : ${data.rank == null ? '—' : data.rank}`,
  ];
  resultColumns.forEach((text, index) => drawText(page, text, margin + index * 130, y, 8, bold));
  y -= 14;
  drawText(page, `Moyenne de classe : ${formatNumber(data.classAverage)}`, margin, y, 8.5, bold);
  drawText(page, `Absences injustifiées : ${data.unjustifiedAbsencesCount}`, margin + 180, y, 8.5, bold);
  drawText(page, `Retards injustifiés : ${data.unjustifiedLateArrivalMinutes} min`, margin + 360, y, 8.5, bold);
  y -= 15;
  drawText(page, `Appréciation : ${sanitizePdfText(data.appreciation || '—')}`, margin, y, 8.5, bold);

  const signatureY = 38;
  drawText(page, 'Visa du parent', margin, signatureY + 28, 8.5, bold);
  page.drawRectangle({ x: margin, y: 12, width: 150, height: 46, borderColor: black, borderWidth: 0.7 });
  const rightCenter = pageWidth - 92;
  drawText(page, resolvePrincipalTitle(data.schoolHasLycee, data.principalGender), rightCenter - 45, signatureY + 28, 8.5, bold);
  page.drawRectangle({ x: rightCenter - 70, y: 12, width: 140, height: 46, borderColor: black, borderWidth: 0.7 });
  if (data.principalName) {
    const nameLayout = fitText(data.principalName, bold, 130, 8.5, 6);
    drawText(page, nameLayout.text, rightCenter - 65, 8, nameLayout.size, bold);
  }

  return pdf.save({ useObjectStreams: false });
};
