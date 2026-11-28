export interface FrenchLevelTokenDetails {
  readonly main: string;
  readonly suffix: string;
  readonly suffixSize: number;
  readonly suffixRise: number;
  readonly width: number;
}

const normalizeFrenchLevelToken = (value: string): string => value.trim().replace(/[\u00A0\s]+/g, '');

export const getFrenchLevelTokenDetails = (value: string): FrenchLevelTokenDetails | null => {
  const normalized = normalizeFrenchLevelToken(value).toLowerCase();

  if (/^[6543](?:e|eme|ème)$/.test(normalized)) {
    return { main: normalized[0], suffix: 'ème', suffixSize: 7.5, suffixRise: 4.5, width: 0 };
  }

  if (/^1(?:er|ere|ère)$/.test(normalized)) {
    return { main: '1', suffix: 'ère', suffixSize: 7.5, suffixRise: 4.5, width: 0 };
  }

  if (/^2(?:de|nde)$/.test(normalized)) {
    return { main: '2', suffix: 'nde', suffixSize: 7.5, suffixRise: 4.5, width: 0 };
  }

  if (/^2(?:e|eme|ème)$/.test(normalized)) {
    return { main: '2', suffix: 'ème', suffixSize: 7.5, suffixRise: 4.5, width: 0 };
  }

  if (/^(?:t(?:le|l[eé])|terminale)$/.test(normalized)) {
    return { main: 'T', suffix: 'le', suffixSize: 7.5, suffixRise: 4.5, width: 0 };
  }

  return null;
};

export const formatPromotionDecisionForPdf = (value: string): string => value
  .trim()
  .split(/\s+/)
  .filter(Boolean)
  .map((word) => getFrenchLevelTokenDetails(word) ? word : word.toLocaleUpperCase('fr-FR'))
  .join(' ');

export const formatOfficialBulletinPdfNumberFixed = (
  value: number | string | null | undefined,
): string => {
  if (value == null || value === '') return '-';
  if (typeof value === 'string' && value.trim() === '-') return '-';

  const numericValue = typeof value === 'string'
    ? Number(value.trim().replace(',', '.'))
    : Number(value);

  if (!Number.isFinite(numericValue)) return '-';
  return numericValue.toFixed(2);
};

export const formatOfficialBulletinPdfAverage = (
  value: number | string | null | undefined,
): string => formatOfficialBulletinPdfNumberFixed(value).replace('.', ',');

export const resolveOfficialBulletinPdfSanctions = (
  average: number | null | undefined,
): string | null => (
  average != null && Number.isFinite(average) && average < 9
    ? 'Avertissement pour le travail'
    : null
);

export const resolveOfficialBulletinPdfHeadAppreciation = (
  average: number | null | undefined,
): string | null => {
  if (average == null || !Number.isFinite(average)) return null;
  if (average < 8) return 'Travail faible';
  if (average < 10) return 'Travail Insuffisant';
  if (average < 12) return 'Travail Passable';
  if (average < 14) return 'Travail Assez Bien';
  if (average < 16) return 'Travail Bien';
  if (average < 18) return 'Travail Très bon Travail';
  return 'Travail excellent';
};
