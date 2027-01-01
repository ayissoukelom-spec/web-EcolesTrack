import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import OfficialBulletinVerificationPage from './OfficialBulletinVerificationPage.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('OfficialBulletinVerificationPage', () => {
  it('displays the student name and PDF-derived sanctions from the verified projection', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      status: 200,
      json: async () => ({
        status: 'valid',
        bulletin: {
          school: 'Lycée Central',
          student: 'Élève Exemple',
          class: '3ème',
          academicYear: '2025-2026',
          period: 'Trimestre 1',
          generalAverage: '8,99',
          promotionDecision: '',
          sanctions: 'Avertissement pour le travail',
          headAppreciation: 'Travail Insuffisant',
          officialNumber: 'ETB-000000051',
          versionNumber: 1,
          status: 'valid',
          rank: 3,
          classStudentCount: 45,
        },
      }),
    })));
    render(<OfficialBulletinVerificationPage />);

    fireEvent.change(screen.getByLabelText('Code de vérification ou lien du QR code'), {
      target: { value: 'random-verification-token' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Vérifier' }));

    await waitFor(() => {
      expect(screen.getByText('Élève Exemple')).toBeTruthy();
      expect(screen.getByText('Avertissement pour le travail')).toBeTruthy();
      expect(screen.getByText('3e / 45')).toBeTruthy();
    });
  });

  it.each(['replaced', 'revoked'] as const)(
    'shows the signed rank only with the verified %s status',
    async (status) => {
      vi.stubGlobal('fetch', vi.fn(async () => ({
        status: 200,
        json: async () => ({
          status,
          bulletin: {
            school: 'Lycée Central',
            student: 'Élève Exemple',
            class: '3ème',
            academicYear: '2025-2026',
            period: 'Trimestre 1',
            generalAverage: '12,50',
            promotionDecision: '',
            sanctions: '',
            headAppreciation: '',
            officialNumber: 'ETB-000000051',
            versionNumber: 1,
            status,
            rank: 3,
            classStudentCount: 45,
          },
        }),
      })));
      render(<OfficialBulletinVerificationPage />);

      fireEvent.change(screen.getByLabelText('Code de vérification ou lien du QR code'), {
        target: { value: 'random-verification-token' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Vérifier' }));

      await waitFor(() => {
        expect(screen.getByText('3e / 45')).toBeTruthy();
        expect(screen.getByText(status === 'replaced'
          ? 'Cette version a été remplacée.'
          : 'Ce bulletin officiel a été révoqué.')).toBeTruthy();
      });
    },
  );

  it('keeps every authorized information heading visible when optional values are empty', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      status: 200,
      json: async () => ({
        status: 'valid',
        bulletin: {
          school: 'Lycée Central',
          student: '',
          class: '3ème',
          academicYear: '2025-2026',
          period: 'Trimestre 1',
          generalAverage: '12,50',
          promotionDecision: '',
          sanctions: '',
          headAppreciation: '',
          officialNumber: 'ETB-000000051',
          versionNumber: 1,
          status: 'valid',
          rank: null,
          classStudentCount: 45,
        },
      }),
    })));
    render(<OfficialBulletinVerificationPage />);

    fireEvent.change(screen.getByLabelText('Code de vérification ou lien du QR code'), {
      target: { value: 'random-verification-token' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Vérifier' }));

    await waitFor(() => {
      expect(screen.getByText('Référence officielle')).toBeTruthy();
      expect(screen.getByText('Numéro de version')).toBeTruthy();
      expect(screen.getByText('Statut d’authenticité')).toBeTruthy();
      expect(screen.getByText('Nom et prénoms de l’élève')).toBeTruthy();
      expect(screen.getByText('Établissement')).toBeTruthy();
      expect(screen.getByText('Classe')).toBeTruthy();
      expect(screen.getByText('Année scolaire')).toBeTruthy();
      expect(screen.getByText('Période scolaire')).toBeTruthy();
      expect(screen.getByText('Moyenne générale')).toBeTruthy();
      expect(screen.getByText('Rang')).toBeTruthy();
      expect(screen.getByText('Rang non disponible')).toBeTruthy();
      expect(screen.getByText('Décision du conseil de classe')).toBeTruthy();
      expect(screen.getByText('Sanctions')).toBeTruthy();
      expect(screen.getByText('Appréciation du chef d’établissement')).toBeTruthy();
    });

    const sanctionsHeading = screen.getByText('Sanctions');
    expect(sanctionsHeading.parentElement?.querySelector('dd')?.textContent).toBe('');
    expect(screen.queryByText('Aucune sanction')).toBeNull();
    expect(screen.queryByText('Non renseigné')).toBeNull();
    expect(screen.queryByText('-')).toBeNull();
  });
});
