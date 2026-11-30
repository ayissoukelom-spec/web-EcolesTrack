import { getOfficialBulletinLocalIssuanceGateState } from './officialBulletinLocalIssuanceGuard.ts';
import { resolveOfficialBulletinVerificationOrigin } from './officialBulletinVerificationOrigin.ts';

export type OfficialBulletinAutomaticIssuanceGateState =
  | 'enabled'
  | 'automatic_disabled'
  | 'local_authorization_required'
  | 'local_preconditions_failed'
  | 'hosted_configuration_required';

const HOSTING_MARKERS = [
  'RENDER',
  'VERCEL',
  'FLY_APP_NAME',
  'DYNO',
  'K_SERVICE',
  'RAILWAY_ENVIRONMENT_NAME',
  'AWS_EXECUTION_ENV',
] as const;

function isHostedEnvironment(environment: Readonly<Record<string, string | undefined>>): boolean {
  return environment.NODE_ENV === 'production'
    || HOSTING_MARKERS.some((marker) => Boolean(environment[marker]?.trim()))
    || [environment.APP_ENV, environment.DEPLOYMENT_ENV]
      .some((value) => /^(staging|production|prod)$/i.test((value ?? '').trim()));
}

function isHostedStorageConfigured(
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  const provider = (environment.FILE_STORAGE_PROVIDER ?? '').trim().toLowerCase();
  const archiveStorage = (environment.OFFICIAL_BULLETIN_ARCHIVE_STORAGE ?? '').trim().toLowerCase();
  const bucket = (environment.S3_BUCKET ?? '').trim();
  const endpoint = (environment.S3_ENDPOINT ?? '').trim();
  const accessKeyId = (environment.S3_ACCESS_KEY_ID ?? '').trim();
  const secretAccessKey = (environment.S3_SECRET_ACCESS_KEY ?? '').trim();
  const pathStyle = (environment.S3_FORCE_PATH_STYLE ?? 'true').trim().toLowerCase();

  if (
    provider !== 's3'
    || archiveStorage !== 's3'
    || !bucket
    || /[\s/\\]/.test(bucket)
    || (accessKeyId.length > 0) !== (secretAccessKey.length > 0)
    || !['true', 'false'].includes(pathStyle)
  ) {
    return false;
  }

  if (!endpoint) return false;
  if (!accessKeyId || !secretAccessKey) return false;

  try {
    const url = new URL(endpoint);
    return ['http:', 'https:'].includes(url.protocol)
      && !url.username
      && !url.password
      && !url.search
      && !url.hash;
  } catch {
    return false;
  }
}

function isHostedIssuanceConfigurationValid(
  environment: Readonly<Record<string, string | undefined>>,
  runtimeServicesConfigured: boolean,
): boolean {
  const databaseHost = (environment.SQL_HOST ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const deploymentValues = [environment.APP_ENV, environment.DEPLOYMENT_ENV]
    .map((value) => (value ?? '').trim().toLowerCase());

  return environment.NODE_ENV === 'production'
    && environment.SQL_USER?.trim() === 'ecoletrack_web_runtime'
    && environment.ECOLETRACK_RESTRICTED_DB_RUNTIME === 'true'
    && Boolean(databaseHost)
    && !['localhost', '127.0.0.1', '::1'].includes(databaseHost)
    && Boolean(environment.SQL_DB_NAME?.trim())
    && deploymentValues.every((value) => value !== 'local' && value !== 'development')
    && environment.OFFICIAL_BULLETIN_PUBLIC_VERIFICATION_ENABLED === 'true'
    && environment.OFFICIAL_BULLETIN_LOCAL_ISSUANCE_ENABLED !== 'true'
    && isHostedStorageConfigured(environment)
    && resolveOfficialBulletinVerificationOrigin(environment) !== null
    && runtimeServicesConfigured;
}

export function getOfficialBulletinAutomaticIssuanceGateState(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  runtimeServicesConfigured = false,
): OfficialBulletinAutomaticIssuanceGateState {
  if (environment.OFFICIAL_BULLETIN_AUTOMATIC_ISSUANCE_ENABLED !== 'true') {
    return 'automatic_disabled';
  }

  const localGateState = getOfficialBulletinLocalIssuanceGateState(environment);
  if (localGateState === 'enabled') return 'enabled';

  if (!isHostedEnvironment(environment)) {
    return localGateState === 'authorization_required'
      ? 'local_authorization_required'
      : 'local_preconditions_failed';
  }

  return isHostedIssuanceConfigurationValid(environment, runtimeServicesConfigured)
    ? 'enabled'
    : 'hosted_configuration_required';
}
