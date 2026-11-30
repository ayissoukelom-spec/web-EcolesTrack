export function resolveOfficialBulletinVerificationOrigin(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const raw = String(environment.OFFICIAL_BULLETIN_VERIFICATION_ORIGIN ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== 'https:'
      || url.username
      || url.password
      || url.hash
      || url.pathname !== '/'
      || url.search
    ) return null;
    return url.origin;
  } catch {
    return null;
  }
}
