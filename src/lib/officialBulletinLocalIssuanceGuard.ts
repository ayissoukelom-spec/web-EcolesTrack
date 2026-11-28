import {
  isLocalOfficialArchiveEnvironmentAllowed,
  loadOfficialBulletinArchiveEncryptionService,
} from './officialBulletinArchiveService.ts';
import type { OfficialBulletinEncryptedArchiveStorage } from './officialBulletinArchiveService.ts';
import { loadOfficialBulletinAssertionKeyring } from './officialBulletinAssertion.ts';
import {
  createOfficialBulletinKeyring,
  loadOfficialBulletinQrTokenCipher,
} from './officialBulletinKeyring.ts';

export const OFFICIAL_BULLETIN_LOCAL_ISSUANCE_AUTHORIZATION =
  'OFFICIAL_BULLETIN_LOCAL_ISSUANCE_ENABLED';

export type OfficialBulletinLocalIssuanceGateState =
  | 'authorization_required'
  | 'preconditions_failed'
  | 'enabled';

const LOCAL_ISSUANCE_DATABASES = new Set(['ecoletrack']);
const validationStorage: OfficialBulletinEncryptedArchiveStorage = {
  async putIfAbsent() {
    return 'created';
  },
  async read() {
    return null;
  },
};

export function getOfficialBulletinLocalIssuanceGateState(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): OfficialBulletinLocalIssuanceGateState {
  if (environment[OFFICIAL_BULLETIN_LOCAL_ISSUANCE_AUTHORIZATION] !== 'true') {
    return 'authorization_required';
  }

  const databaseName = (environment.SQL_DB_NAME ?? '').trim().toLowerCase();
  const webJwtSecret = environment.WEB_JWT_SECRET?.trim();
  if (
    !isLocalOfficialArchiveEnvironmentAllowed(environment)
    || environment.OFFICIAL_BULLETIN_ARCHIVE_STORAGE?.trim().toLowerCase() !== 'local'
    || !LOCAL_ISSUANCE_DATABASES.has(databaseName)
    || !webJwtSecret
    || webJwtSecret === environment.JWT_SECRET?.trim()
  ) {
    return 'preconditions_failed';
  }

  try {
    loadOfficialBulletinArchiveEncryptionService(validationStorage, environment);
    loadOfficialBulletinAssertionKeyring(environment);
    createOfficialBulletinKeyring(environment);
    loadOfficialBulletinQrTokenCipher(environment);
  } catch {
    return 'preconditions_failed';
  }

  return 'enabled';
}
