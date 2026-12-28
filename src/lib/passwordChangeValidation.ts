import { getNewPasswordPolicyError } from './passwordPolicy';

export type PasswordChangeInputResult =
  | { ok: true; currentPassword: string; newPassword: string }
  | { ok: false; error: string };

export function validatePasswordChangeInput(input: unknown): PasswordChangeInputResult {
  if (!input || typeof input !== 'object') return { ok: false, error: 'Les champs du formulaire sont requis.' };
  const values = input as Record<string, unknown>;
  const currentPassword = values.currentPassword;
  const newPassword = values.newPassword;
  const confirmPassword = values.confirmPassword;
  if (typeof currentPassword !== 'string' || currentPassword.length === 0 || currentPassword.length > 1024) {
    return { ok: false, error: 'Le mot de passe actuel est requis.' };
  }
  if (typeof newPassword !== 'string' || newPassword.length === 0 || newPassword.length > 1024) {
    return { ok: false, error: 'Le nouveau mot de passe est requis.' };
  }
  if (typeof confirmPassword !== 'string' || confirmPassword.length === 0 || confirmPassword.length > 1024) {
    return { ok: false, error: 'La confirmation du nouveau mot de passe est requise.' };
  }
  if (newPassword !== confirmPassword) {
    return { ok: false, error: 'Le nouveau mot de passe et sa confirmation doivent être identiques.' };
  }
  if (newPassword === currentPassword) {
    return { ok: false, error: 'Le nouveau mot de passe doit être différent du mot de passe actuel.' };
  }
  const policyError = getNewPasswordPolicyError(newPassword);
  if (policyError) return { ok: false, error: policyError };
  return { ok: true, currentPassword, newPassword };
}
