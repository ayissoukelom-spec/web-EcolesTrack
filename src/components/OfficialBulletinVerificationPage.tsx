import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';

type VerificationStatus =
  | 'valid'
  | 'replaced'
  | 'revoked'
  | 'unrecognized'
  | 'malformed_reference'
  | 'temporarily_unavailable'
  | 'rate_limited';

interface OfficialBulletinPublicInformation {
  readonly school: string;
  readonly student: string;
  readonly class: string;
  readonly academicYear: string;
  readonly period: string;
  readonly promotionDecision: string;
  readonly sanctions: string;
  readonly headAppreciation: string;
  readonly officialNumber: string;
  readonly versionNumber: number;
  readonly status: 'valid' | 'replaced' | 'revoked';
  readonly generalAverage: string;
  readonly rank: number | null;
  readonly classStudentCount: number | null;
}

interface VerificationResult {
  readonly status: VerificationStatus;
  readonly bulletin?: OfficialBulletinPublicInformation;
}

function isVerificationStatus(value: unknown): value is VerificationStatus {
  return value === 'valid'
    || value === 'replaced'
    || value === 'revoked'
    || value === 'unrecognized'
    || value === 'malformed_reference'
    || value === 'temporarily_unavailable'
    || value === 'rate_limited';
}

function isPublicBulletin(value: unknown): value is OfficialBulletinPublicInformation {
  if (!value || typeof value !== 'object') return false;
  const bulletin = value as Record<string, unknown>;
  const expectedKeys = [
    'academicYear',
    'class',
    'classStudentCount',
    'generalAverage',
    'headAppreciation',
    'officialNumber',
    'period',
    'promotionDecision',
    'rank',
    'sanctions',
    'school',
    'status',
    'student',
    'versionNumber',
  ].sort();
  if (Object.keys(bulletin).sort().join('\0') !== expectedKeys.join('\0')) return false;
  return typeof bulletin.school === 'string'
    && typeof bulletin.student === 'string'
    && typeof bulletin.class === 'string'
    && typeof bulletin.academicYear === 'string'
    && typeof bulletin.period === 'string'
    && typeof bulletin.promotionDecision === 'string'
    && typeof bulletin.sanctions === 'string'
    && typeof bulletin.headAppreciation === 'string'
    && typeof bulletin.officialNumber === 'string'
    && typeof bulletin.versionNumber === 'number'
    && (bulletin.status === 'valid' || bulletin.status === 'replaced' || bulletin.status === 'revoked')
    && typeof bulletin.generalAverage === 'string'
    && (bulletin.rank === null || (typeof bulletin.rank === 'number' && Number.isSafeInteger(bulletin.rank) && bulletin.rank > 0))
    && (bulletin.classStudentCount === null || (typeof bulletin.classStudentCount === 'number' && Number.isSafeInteger(bulletin.classStudentCount) && bulletin.classStudentCount > 0));
}

function formatRecordedRank(rank: number | null, classStudentCount: number | null): string {
  if (rank === null) return 'Rang non disponible';
  const ordinal = rank === 1 ? '1er' : `${rank}e`;
  return classStudentCount === null ? ordinal : `${ordinal} / ${classStudentCount}`;
}

function parseVerificationResult(value: unknown): VerificationResult | null {
  if (!value || typeof value !== 'object') return null;
  const result = value as Record<string, unknown>;
  if (!isVerificationStatus(result.status)) return null;
  if (result.status === 'valid' || result.status === 'replaced') {
    if (!isPublicBulletin(result.bulletin)) return null;
    if (result.bulletin.status !== result.status) return null;
    return { status: result.status, bulletin: result.bulletin };
  }
  if (result.status === 'revoked' && result.bulletin !== undefined) {
    if (!isPublicBulletin(result.bulletin)) return null;
    if (result.bulletin.status !== result.status) return null;
    return { status: result.status, bulletin: result.bulletin };
  }
  return { status: result.status };
}

const statusMessage: Record<VerificationStatus, string> = {
  valid: 'Bulletin officiel valide.',
  replaced: 'Cette version a été remplacée.',
  revoked: 'Ce bulletin officiel a été révoqué.',
  unrecognized: 'Code de vérification inconnu.',
  malformed_reference: 'La référence ou le QR fourni est invalide.',
  temporarily_unavailable: 'Service temporairement indisponible. Réessayez plus tard.',
  rate_limited: 'Trop de vérifications ont été effectuées. Réessayez plus tard.',
};

export default function OfficialBulletinVerificationPage() {
  const [reference, setReference] = useState('');
  const [result, setResult] = useState<VerificationResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [noInitialReference, setNoInitialReference] = useState(false);
  const initialReferenceHandled = useRef(false);
  const requestId = useRef(0);

  const verifyReference = useCallback(async (value: string) => {
    const qrValue = value.trim();
    if (!qrValue) {
      setResult({ status: 'malformed_reference' });
      return;
    }

    const currentRequestId = ++requestId.current;
    setIsLoading(true);
    setResult(null);
    try {
      const response = await fetch('/api/official-bulletins/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qrValue }),
      });
      const payload: unknown = await response.json();
      const parsed = parseVerificationResult(payload);
      const expectedStatus = response.status === 200
        ? parsed?.status === 'valid' || parsed?.status === 'replaced' || parsed?.status === 'revoked'
        : response.status === 404
          ? parsed?.status === 'unrecognized'
          : response.status === 400
            ? parsed?.status === 'malformed_reference'
            : response.status === 429
              ? parsed?.status === 'rate_limited'
              : response.status === 503
                ? parsed?.status === 'temporarily_unavailable'
                : false;
      if (requestId.current === currentRequestId) {
        setResult(expectedStatus && parsed ? parsed : { status: 'temporarily_unavailable' });
      }
    } catch {
      if (requestId.current === currentRequestId) {
        setResult({ status: 'temporarily_unavailable' });
      }
    } finally {
      if (requestId.current === currentRequestId) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialReferenceHandled.current) return;
    initialReferenceHandled.current = true;

    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    const initialReference = url.searchParams.get('token')
      ?? url.searchParams.get('qr')
      ?? fragment.get('token')
      ?? fragment.get('qr');

    if (url.search || url.hash) {
      window.history.replaceState(null, '', url.pathname);
    }
    if (initialReference) {
      void verifyReference(initialReference);
    } else {
      setNoInitialReference(true);
    }
  }, [verifyReference]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const submittedReference = reference;
    setReference('');
    void verifyReference(submittedReference);
  };

  const resultClassName = result?.status === 'valid'
    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
    : result?.status === 'replaced' || result?.status === 'revoked'
      ? 'border-amber-200 bg-amber-50 text-amber-950'
      : 'border-slate-200 bg-slate-50 text-slate-800';

  return (
    <main className="min-h-screen bg-slate-100 px-4 py-10 text-slate-900">
      <meta name="referrer" content="no-referrer" />
      <section className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <p className="text-sm font-semibold uppercase tracking-wide text-indigo-700">EcoleTrack</p>
        <h1 className="mt-2 text-2xl font-bold">Vérification d’un bulletin officiel</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">
          La vérification consulte le registre officiel, le manifeste signé et l’intégrité du snapshot.
          Elle ne certifie pas l’intégrité physique du PDF archivé ni les signatures manuscrites, et ne
          donne aucun accès au PDF.
        </p>

        <form className="mt-6 space-y-3" onSubmit={handleSubmit}>
          <label htmlFor="official-bulletin-reference" className="block text-sm font-medium">
            Code de vérification ou lien du QR code
          </label>
          <input
            id="official-bulletin-reference"
            autoComplete="off"
            value={reference}
            onChange={(event) => {
              setReference(event.target.value);
              setNoInitialReference(false);
            }}
            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
            placeholder="Saisir le code ou coller le lien du QR code"
          />
          <button
            type="submit"
            disabled={isLoading || reference.trim().length === 0}
            className="rounded-xl bg-indigo-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isLoading ? 'Vérification…' : 'Vérifier'}
          </button>
        </form>

        {noInitialReference && (
          <p className="mt-4 text-sm text-slate-600" role="status">
            Aucun code n’a été fourni. Scannez un bulletin officiel ou saisissez son code de vérification.
          </p>
        )}

        {result && (
          <div
            className={`mt-6 rounded-xl border p-4 ${resultClassName}`}
            role="status"
            aria-live="polite"
          >
            <h2 className="font-semibold">{statusMessage[result.status]}</h2>
            {result.bulletin && (
              <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs uppercase tracking-wide opacity-70">Référence officielle</dt>
                  <dd className="mt-1 font-medium">{result.bulletin.officialNumber}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide opacity-70">Numéro de version</dt>
                  <dd className="mt-1 font-medium">{result.bulletin.versionNumber}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide opacity-70">Statut d’authenticité</dt>
                  <dd className="mt-1 font-medium">
                    {result.bulletin.status === 'valid'
                      ? 'Valide'
                      : result.bulletin.status === 'replaced'
                        ? 'Remplacé'
                        : 'Révoqué'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide opacity-70">Nom et prénoms de l’élève</dt>
                  <dd className="mt-1 font-medium">{result.bulletin.student}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide opacity-70">Établissement</dt>
                  <dd className="mt-1 font-medium">{result.bulletin.school}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide opacity-70">Classe</dt>
                  <dd className="mt-1 font-medium">{result.bulletin.class}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide opacity-70">Année scolaire</dt>
                  <dd className="mt-1 font-medium">{result.bulletin.academicYear}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide opacity-70">Période scolaire</dt>
                  <dd className="mt-1 font-medium">{result.bulletin.period}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide opacity-70">Moyenne générale</dt>
                  <dd className="mt-1 font-semibold">{result.bulletin.generalAverage}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide opacity-70">Rang</dt>
                  <dd className="mt-1 font-medium">
                    {formatRecordedRank(result.bulletin.rank, result.bulletin.classStudentCount)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide opacity-70">Décision du conseil de classe</dt>
                  <dd className="mt-1 font-medium">{result.bulletin.promotionDecision}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide opacity-70">Sanctions</dt>
                  <dd className="mt-1 font-medium">{result.bulletin.sanctions}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs uppercase tracking-wide opacity-70">Appréciation du chef d’établissement</dt>
                  <dd className="mt-1 font-medium">{result.bulletin.headAppreciation}</dd>
                </div>
              </dl>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
