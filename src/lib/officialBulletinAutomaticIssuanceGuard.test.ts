import { describe, expect, it } from 'vitest';
import { getOfficialBulletinAutomaticIssuanceGateState } from './officialBulletinAutomaticIssuanceGuard.ts';

function validHostedEnvironment(): Record<string, string> {
  return {
    NODE_ENV: 'production',
    APP_ENV: 'staging',
    DEPLOYMENT_ENV: 'staging',
    SQL_HOST: 'ecolestaging-db.internal',
    SQL_DB_NAME: 'ecoletrack_staging_db',
    SQL_USER: 'ecoletrack_web_runtime',
    ECOLETRACK_RESTRICTED_DB_RUNTIME: 'true',
    FILE_STORAGE_PROVIDER: 's3',
    OFFICIAL_BULLETIN_ARCHIVE_STORAGE: 's3',
    S3_BUCKET: 'ecoletrack-staging',
    S3_REGION: 'auto',
    S3_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
    S3_ACCESS_KEY_ID: 'test-access-key',
    S3_SECRET_ACCESS_KEY: 'test-secret-key',
    S3_FORCE_PATH_STYLE: 'true',
    OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED: 'true',
    OFFICIAL_BULLETIN_PUBLIC_VERIFICATION_ENABLED: 'true',
    OFFICIAL_BULLETIN_VERIFICATION_ORIGIN: 'https://staging.example.test',
  };
}

describe('hosted automatic official bulletin issuance gate', () => {
  it('remains disabled unless automatic issuance is explicitly enabled', () => {
    expect(getOfficialBulletinAutomaticIssuanceGateState(
      { ...validHostedEnvironment(), OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED: 'false' },
      true,
    )).toBe('automatic_disabled');
  });

  it('allows a configured hosted runtime without local issuance authorization', () => {
    const environment = validHostedEnvironment();
    delete environment.OFFICIAL_BULLETIN_LOCAL_ISSUANCE_ENABLED;

    expect(getOfficialBulletinAutomaticIssuanceGateState(environment, true)).toBe('enabled');
  });

  it.each([
    ['unavailable runtime services', {}, false],
    ['wrong database role', { SQL_USER: 'ecolestaging_db_admin' }, true],
    ['unrestricted runtime', { ECOLETRACK_RESTRICTED_DB_RUNTIME: 'false' }, true],
    ['local archive fallback', { OFFICIAL_BULLETIN_ARCHIVE_STORAGE: 'local' }, true],
    ['non-S3 upload provider', { FILE_STORAGE_PROVIDER: 'local' }, true],
    ['disabled public verification', { OFFICIAL_BULLETIN_PUBLIC_VERIFICATION_ENABLED: 'false' }, true],
    ['invalid verification origin', { OFFICIAL_BULLETIN_VERIFICATION_ORIGIN: 'http://staging.example.test' }, true],
    ['local authorization enabled on hosted runtime', { OFFICIAL_BULLETIN_LOCAL_ISSUANCE_ENABLED: 'true' }, true],
    ['missing S3-compatible endpoint', { S3_ENDPOINT: '' }, true],
    ['incomplete S3 credentials', { S3_SECRET_ACCESS_KEY: '' }, true],
  ])('fails closed for %s', (_caseName, changes, servicesReady) => {
    expect(getOfficialBulletinAutomaticIssuanceGateState({
      ...validHostedEnvironment(),
      ...changes,
    }, servicesReady)).toBe('hosted_configuration_required');
  });

});
