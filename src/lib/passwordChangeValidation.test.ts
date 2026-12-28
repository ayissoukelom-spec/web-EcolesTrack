import { describe, expect, it } from 'vitest';
import { validatePasswordChangeInput } from './passwordChangeValidation';

describe('validatePasswordChangeInput', () => {
  it.each([
    [null, 'Les champs du formulaire sont requis.'],
    [{ currentPassword: '', newPassword: 'NewPass2', confirmPassword: 'NewPass2' }, 'Le mot de passe actuel est requis.'],
    [{ currentPassword: 'OldPass1', newPassword: '', confirmPassword: '' }, 'Le nouveau mot de passe est requis.'],
    [{ currentPassword: 'OldPass1', newPassword: 'NewPass2' }, 'La confirmation du nouveau mot de passe est requise.'],
    [{ currentPassword: 'OldPass1', newPassword: 'NewPass2', confirmPassword: 'OtherPass3' }, 'Le nouveau mot de passe et sa confirmation doivent être identiques.'],
    [{ currentPassword: 'SamePass1', newPassword: 'SamePass1', confirmPassword: 'SamePass1' }, 'Le nouveau mot de passe doit être différent du mot de passe actuel.'],
    [{ currentPassword: 'OldPass1', newPassword: 'short', confirmPassword: 'short' }, 'Le nouveau mot de passe doit contenir au moins 8 caractères, au moins une lettre majuscule et au moins un chiffre.'],
  ])('rejects invalid values', (input, error) => {
    expect(validatePasswordChangeInput(input)).toEqual({ ok: false, error });
  });

  it('accepts values that meet the current password policy', () => {
    expect(validatePasswordChangeInput({ currentPassword: 'OldPass1', newPassword: 'NewPass2', confirmPassword: 'NewPass2' }))
      .toEqual({ ok: true, currentPassword: 'OldPass1', newPassword: 'NewPass2' });
  });
});\n