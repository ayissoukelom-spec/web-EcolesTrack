import { describe, expect, it } from 'vitest';
import {
  formatOfficialBulletinPdfAverage,
  formatPromotionDecisionForPdf,
  resolveOfficialBulletinPdfHeadAppreciation,
  resolveOfficialBulletinPdfSanctions,
} from './officialBulletinPdfText.ts';

describe('official bulletin PDF text rules', () => {
  it('preserves the strict warning threshold and displayed average format', () => {
    expect(resolveOfficialBulletinPdfSanctions(8.99)).toBe('Avertissement pour le travail');
    expect(resolveOfficialBulletinPdfSanctions(9)).toBeNull();
    expect(formatOfficialBulletinPdfAverage('12.5')).toBe('12,50');
  });

  it.each([
    [7.99, 'Travail faible'],
    [8, 'Travail Insuffisant'],
    [10, 'Travail Passable'],
    [12, 'Travail Assez Bien'],
    [14, 'Travail Bien'],
    [16, 'Travail Très bon Travail'],
    [18, 'Travail excellent'],
  ] as const)('uses the historical appreciation for a mean of %s', (average, expected) => {
    expect(resolveOfficialBulletinPdfHeadAppreciation(average)).toBe(expected);
  });

  it('keeps the existing promotion decision capitalization and school-level token', () => {
    expect(formatPromotionDecisionForPdf('Admis en classe de 1ère D'))
      .toBe('ADMIS EN CLASSE DE 1ère D');
  });
});
