import React, { useEffect, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { getNewPasswordPolicyError } from '../lib/passwordPolicy';

interface Props {
  mode: 'required' | 'voluntary';
  onSuccess: (accessToken?: string) => void | Promise<void>;
  onCancel?: () => void;
  showTitle?: boolean;
}

export default function PasswordChangeForm({ mode, onSuccess, onCancel, showTitle = true }: Props) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [visible, setVisible] = useState({ current: false, next: false, confirm: false });
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);
  const policyError = newPassword ? getNewPasswordPolicyError(newPassword) : null;

  useEffect(() => {
    if (success && mode === 'voluntary') void onSuccess();
  }, [mode, onSuccess, success]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loading) return;
    setError(null);
    if (!currentPassword) return setError('Le mot de passe actuel est requis.');
    if (!newPassword) return setError('Le nouveau mot de passe est requis.');
    if (policyError) return setError(policyError);
    if (newPassword !== confirmPassword) return setError('Le nouveau mot de passe et sa confirmation doivent être identiques.');
    try {
      setLoading(true);
      const result = await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
      });
      setCurrentPassword(''); setNewPassword(''); setConfirmPassword('');
      if (mode === 'voluntary' && result?.reauthenticationRequired === true) {
        setSuccess(true);
        return;
      }
      if (typeof result?.token !== 'string' || !result.token.trim()) {
        throw new Error('Mot de passe modifié, mais la nouvelle session est indisponible. Veuillez vous reconnecter.');
      }
      await onSuccess(result.token);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de modifier le mot de passe.');
    } finally {
      setLoading(false);
    }
  };

  if (success && mode === 'voluntary') return null;

  return <form onSubmit={submit} className={mode === 'required' ? 'bg-slate-900 text-slate-100 p-6 rounded-xl shadow-2xl w-full max-w-sm border border-slate-800' : 'space-y-4 p-6'}>
    {showTitle && <h2 className="text-xl font-semibold">{mode === 'required' ? 'Changer le mot de passe' : 'Modifier mon mot de passe'}</h2>}
    {mode === 'required' && <p className="text-sm text-slate-400">Vous devez remplacer le mot de passe par défaut avant de continuer.</p>}
    {error && <div role="alert" className="text-rose-500">{error}</div>}
    {([
      ['current', 'Mot de passe actuel', currentPassword, setCurrentPassword],
      ['next', 'Nouveau mot de passe', newPassword, setNewPassword],
      ['confirm', 'Confirmer le nouveau mot de passe', confirmPassword, setConfirmPassword],
    ] as const).map(([key, label, value, setter]) => <label key={key} className="block text-sm">
      <span className={`inline-flex items-center gap-1 font-semibold ${mode === 'required' ? 'text-slate-100' : 'text-slate-700'}`}>
        {label}<span className="text-rose-500" aria-hidden="true">*</span>
      </span>
      <div className="relative mt-1">
        <input autoComplete={key === 'current' ? 'current-password' : 'new-password'} maxLength={1024} className={`w-full rounded border p-2 pr-12 focus:outline-none focus:ring-2 focus:ring-indigo-500 ${mode === 'required' ? 'border-slate-600 bg-slate-800 text-slate-100' : 'border-slate-300 bg-white text-slate-900'}`} type={visible[key] ? 'text' : 'password'} value={value} onChange={(event) => { setter(event.target.value); setError(null); }} required />
        <button type="button" aria-label={`${visible[key] ? 'Masquer' : 'Afficher'} ${label.toLowerCase()}`} aria-pressed={visible[key]} onClick={(event) => { event.preventDefault(); setVisible((prior) => ({ ...prior, [key]: !prior[key] })); }} className={`absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${mode === 'required' ? 'text-slate-200 hover:bg-slate-700' : 'text-slate-700 hover:bg-slate-100'}`}>
          {visible[key] ? <EyeOff aria-hidden="true" className="h-5 w-5" /> : <Eye aria-hidden="true" className="h-5 w-5" />}
        </button>
      </div>
      {key === 'next' && <p className="mt-1 text-xs text-slate-500">8 caractères minimum, au moins une lettre majuscule et un chiffre.</p>}
    </label>)}
    {policyError && <p role="alert" className="text-sm text-rose-500">{policyError}</p>}
    <div className="flex gap-3">
      {mode === 'voluntary' && <button type="button" disabled={loading} onClick={onCancel} className="flex-1 rounded-xl border border-slate-300 bg-white px-4 py-2 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50">Annuler</button>}
      <button type="submit" disabled={loading} className="flex-1 rounded-xl bg-indigo-600 px-4 py-2 font-medium text-white disabled:cursor-not-allowed disabled:opacity-50">{loading ? 'Modification en cours…' : mode === 'voluntary' ? 'Modifier le mot de passe' : 'Modifier mon mot de passe'}</button>
    </div>
  </form>;
}
