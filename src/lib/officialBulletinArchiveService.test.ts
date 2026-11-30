import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createConfiguredOfficialBulletinEncryptedArchiveStorage,
  createLocalOfficialBulletinEncryptedArchiveStorage,
  loadOfficialBulletinArchiveEncryptionService,
} from './officialBulletinArchiveService.ts';

const archiveKey = Buffer.alloc(32, 7).toString('base64url');
const archiveEnvironment = {
  OFFICIAL_BULLETIN_ARCHIVE_ENCRYPTION_ACTIVE_KEY_ID: 'local-test-key',
  OFFICIAL_BULLETIN_ARCHIVE_ENCRYPTION_KEYS_JSON: JSON.stringify({
    'local-test-key': archiveKey,
  }),
};

function useLocalDevelopmentEnvironment(): void {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('SQL_HOST', '127.0.0.1');
  vi.stubEnv('SQL_DB_NAME', 'ecoletrack_test');
  vi.stubEnv('APP_ENV', '');
  vi.stubEnv('DEPLOYMENT_ENV', '');
  for (const marker of [
    'RENDER',
    'VERCEL',
    'FLY_APP_NAME',
    'DYNO',
    'K_SERVICE',
    'RAILWAY_ENVIRONMENT_NAME',
    'AWS_EXECUTION_ENV',
  ]) {
    vi.stubEnv(marker, '');
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('official bulletin encrypted archive storage', () => {
  it('stores archives immutably and verifies AES-GCM readback from local disk', async () => {
    useLocalDevelopmentEnvironment();
    const root = await mkdtemp(path.join(os.tmpdir(), 'ecoletrack-official-archive-'));

    try {
      const storage = createLocalOfficialBulletinEncryptedArchiveStorage(root);
      const archive = loadOfficialBulletinArchiveEncryptionService(storage, archiveEnvironment);
      const reservation = archive.createReservation({
        archiveKind: 'pdf',
        issuanceId: 21,
        schoolId: 5,
        officialBulletinId: 8,
        versionId: 12,
      });
      const plaintext = new Uint8Array(Buffer.from('local encrypted official bulletin PDF'));
      const envelope = archive.encrypt({ reservation, plaintext });

      const attestation = await archive.archiveAndVerify(envelope);
      const recovered = await archive.recoverAndVerify(envelope);

      expect(attestation.verificationBasis).toBe('readback_and_decryption');
      expect(attestation.writeDisposition).toBe('created');
      expect(recovered.plaintext).toEqual(Buffer.from(plaintext));
      expect(recovered.verification.ciphertextSha256).toBe(envelope.ciphertextSha256);

      expect(await storage.putIfAbsent(envelope.storageKey, Buffer.from('different bytes')))
        .toBe('already_present');
      expect(await storage.read(envelope.storageKey)).toEqual(envelope.ciphertext);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not turn a failed official archive write into a successful verification', async () => {
    useLocalDevelopmentEnvironment();
    const storage = {
      putIfAbsent: vi.fn(async () => {
        throw new Error('mock archive write failure');
      }),
      read: vi.fn(async () => null),
    };
    const archive = loadOfficialBulletinArchiveEncryptionService(storage, archiveEnvironment);
    const reservation = archive.createReservation({
      archiveKind: 'render_resources',
      preparationId: '00000000-0000-4000-8000-000000000001',
      schoolId: 5,
    });
    const envelope = archive.encrypt({
      reservation,
      plaintext: new Uint8Array(Buffer.from('mock render resources')),
    });
    const stages: string[] = [];

    await expect(archive.archiveAndVerify(envelope, (stage) => stages.push(stage)))
      .rejects.toThrow('mock archive write failure');
    expect(stages).toEqual(['archive_object_write']);
    expect(storage.read).not.toHaveBeenCalled();
  });

  it('selects local storage explicitly without consulting S3 configuration', async () => {
    useLocalDevelopmentEnvironment();
    vi.stubEnv('OFFICIAL_BULLETIN_ARCHIVE_STORAGE', 'local');
    vi.stubEnv('FILE_STORAGE_PROVIDER', 's3');
    vi.stubEnv('S3_BUCKET', '');

    const storage = createConfiguredOfficialBulletinEncryptedArchiveStorage();
    await expect(storage.read(
      'official-bulletins/pdf/21/local-test-key/AAAAAAAAAAAAAAAA.enc',
    )).resolves.toBeNull();
  });

  it.each([
    ['production runtime', 'production', '127.0.0.1', 'ecoletrack'],
    ['staging database', 'development', '127.0.0.1', 'ecoletrack_staging'],
    ['non-loopback database', 'development', 'db.staging.internal', 'ecoletrack'],
  ])('refuses local storage for %s', (_caseName, nodeEnv, host, database) => {
    useLocalDevelopmentEnvironment();
    vi.stubEnv('NODE_ENV', nodeEnv);
    vi.stubEnv('SQL_HOST', host);
    vi.stubEnv('SQL_DB_NAME', database);

    expect(() => createLocalOfficialBulletinEncryptedArchiveStorage()).toThrow(
      /development and a loopback PostgreSQL database/i,
    );
  });

  it('rejects invalid archive keys rather than resolving paths outside the archive root', async () => {
    useLocalDevelopmentEnvironment();
    const root = await mkdtemp(path.join(os.tmpdir(), 'ecoletrack-official-archive-'));

    try {
      const storage = createLocalOfficialBulletinEncryptedArchiveStorage(root);
      await expect(storage.read('../outside.enc')).rejects.toThrow(/storage key is invalid/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
