import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { getOfficialBulletinLocalIssuanceGateState } from './officialBulletinLocalIssuanceGuard.ts';

function validLocalEnvironment(): Record<string, string> {
  const signingPair = generateKeyPairSync('ed25519');
  const signingKeyId = 'local-test-signing';
  const archiveKeyId = 'local-test-archive';
  const assertionKeyId = 'local-test-assertion';
  const qrKeyId = 'local-test-qr';
  const secret = () => randomBytes(32).toString('base64url');
  return {
    OFFICIAL_BULLETIN_LOCAL_ISSUANCE_ENABLED: 'true',
    NODE_ENV: 'development',
    OFFICIAL_BULLETIN_ARCHIVE_STORAGE: 'local',
    SQL_HOST: 'localhost',
    SQL_DB_NAME: 'ecoletrack',
    OFFICIAL_BULLETIN_ARCHIVE_ENCRYPTION_ACTIVE_KEY_ID: archiveKeyId,
    OFFICIAL_BULLETIN_ARCHIVE_ENCRYPTION_KEYS_JSON: JSON.stringify({
      [archiveKeyId]: secret(),
    }),
    OFFICIAL_BULLETIN_ASSERTION_ACTIVE_KEY_ID: assertionKeyId,
    OFFICIAL_BULLETIN_ASSERTION_KEYS_JSON: JSON.stringify({
      [assertionKeyId]: secret(),
    }),
    BULLETIN_SIGNING_KEY_ID: signingKeyId,
    BULLETIN_SIGNING_PRIVATE_KEY_PEM: signingPair.privateKey.export({
      type: 'pkcs8',
      format: 'pem',
    }).toString(),
    BULLETIN_TRUSTED_PUBLIC_KEYS_JSON: JSON.stringify({
      [signingKeyId]: signingPair.publicKey.export({
        type: 'spki',
        format: 'pem',
      }).toString(),
    }),
    BULLETIN_QR_ENCRYPTION_ACTIVE_KEY_ID: qrKeyId,
    BULLETIN_QR_ENCRYPTION_KEYS_JSON: JSON.stringify({
      [qrKeyId]: secret(),
    }),
    WEB_JWT_SECRET: secret(),
    JWT_SECRET: secret(),
  };
}

describe('local official bulletin issuance activation', () => {
  it('remains disabled until its separate explicit authorization is true', () => {
    const environment = validLocalEnvironment();
    delete environment.OFFICIAL_BULLETIN_LOCAL_ISSUANCE_ENABLED;

    expect(getOfficialBulletinLocalIssuanceGateState(environment)).toBe('authorization_required');
  });

  it('enables only with the explicit authorization and every validated local prerequisite', () => {
    expect(getOfficialBulletinLocalIssuanceGateState(validLocalEnvironment())).toBe('enabled');
  });

  it('allows local public QR verification alongside issuance when local prerequisites pass', () => {
    expect(getOfficialBulletinLocalIssuanceGateState({
      ...validLocalEnvironment(),
      OFFICIAL_BULLETIN_PUBLIC_VERIFICATION_ENABLED: 'true',
    })).toBe('enabled');
  });

  it.each([
    ['non-development runtime', { NODE_ENV: 'production' }],
    ['non-local archive storage', { OFFICIAL_BULLETIN_ARCHIVE_STORAGE: 's3' }],
    ['non-loopback database host', { SQL_HOST: 'db.internal' }],
    ['non-authorized database name', { SQL_DB_NAME: 'ecoletrack_test' }],
    ['staging deployment marker', { DEPLOYMENT_ENV: 'staging' }],
    ['cloud deployment marker', { RENDER: 'true' }],
    ['invalid archive keyring', { OFFICIAL_BULLETIN_ARCHIVE_ENCRYPTION_KEYS_JSON: '{}' }],
    ['invalid HMAC keyring', { OFFICIAL_BULLETIN_ASSERTION_KEYS_JSON: '{}' }],
    ['invalid signing key', { BULLETIN_SIGNING_PRIVATE_KEY_PEM: 'invalid' }],
    ['invalid QR keyring', { BULLETIN_QR_ENCRYPTION_KEYS_JSON: '{}' }],
    ['shared JWT secrets', { WEB_JWT_SECRET: 'same-secret', JWT_SECRET: 'same-secret' }],
  ])('fails closed for %s', (_caseName, changes) => {
    expect(getOfficialBulletinLocalIssuanceGateState({
      ...validLocalEnvironment(),
      ...changes,
    })).toBe('preconditions_failed');
  });
});
