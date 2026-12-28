// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PasswordChangeForm from './PasswordChangeForm';

const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock('../lib/api.ts', () => ({ apiFetch: apiFetchMock }));

describe('PasswordChangeForm', () => {
  beforeEach(() => apiFetchMock.mockReset());
  afterEach(() => cleanup());
  const fields = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]'));
  it('sends all values and immediately runs the post-success redirect callback', async () => {
    apiFetchMock.mockResolvedValueOnce({ success: true, reauthenticationRequired: true });
    const onSuccess = vi.fn();
    render(<PasswordChangeForm mode="voluntary" onSuccess={onSuccess} onCancel={() => undefined} />);
    fields().forEach((field, index) => fireEvent.change(field, { target: { value: ['OldPass1', 'NewPass2', 'NewPass2'][index] } }));
    fireEvent.click(screen.getByRole('button', { name: 'Modifier le mot de passe' }));

    await waitFor(() => expect(apiFetchMock).toHaveBeenCalledOnce());
    expect(JSON.parse(apiFetchMock.mock.calls[0][1].body)).toEqual({
      currentPassword: 'OldPass1', newPassword: 'NewPass2', confirmPassword: 'NewPass2',
    });
    await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
    expect(screen.queryByRole('button', { name: 'Me reconnecter' })).toBeNull();
  });

  it('keeps the user in the form and does not call success when the server rejects the old password', async () => {
    apiFetchMock.mockRejectedValueOnce(new Error('Mot de passe actuel incorrect.'));
    const onSuccess = vi.fn();
    render(<PasswordChangeForm mode="voluntary" onSuccess={onSuccess} />);
    fields().forEach((field, index) => fireEvent.change(field, { target: { value: ['wrong', 'NewPass2', 'NewPass2'][index] } }));
    fireEvent.click(screen.getByRole('button', { name: 'Modifier le mot de passe' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Mot de passe actuel incorrect.');
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('toggles each field independently without changing its value or submitting', () => {
    apiFetchMock.mockClear();
    render(<PasswordChangeForm mode="voluntary" onSuccess={() => undefined} />);
    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[autocomplete]'));
    inputs.forEach((input, index) => fireEvent.change(input, { target: { value: `Value${index}A1` } }));
    fireEvent.click(screen.getByRole('button', { name: 'Afficher mot de passe actuel' }));
    expect(inputs.map((input) => input.type)).toEqual(['text', 'password', 'password']);
    expect(inputs.map((input) => input.value)).toEqual(['Value0A1', 'Value1A1', 'Value2A1']);
    expect(apiFetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Masquer mot de passe actuel' }));
    expect(inputs[0].type).toBe('password');
    expect(inputs[0].value).toBe('Value0A1');
  });

  it('preserves the required first-login token flow', async () => {
    apiFetchMock.mockResolvedValueOnce({ success: true, token: 'new-access-token' });
    const onSuccess = vi.fn();
    render(<PasswordChangeForm mode="required" onSuccess={onSuccess} />);
    fields().forEach((field, index) => fireEvent.change(field, { target: { value: ['OldPass1', 'NewPass2', 'NewPass2'][index] } }));
    fireEvent.click(screen.getByRole('button', { name: 'Modifier mon mot de passe' }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith('new-access-token'));
  });

  it('allows cancellation without making a request', () => {
    const onCancel = vi.fn();
    render(<PasswordChangeForm mode="voluntary" onSuccess={() => undefined} onCancel={onCancel} />);
    const cancel = screen.getByRole('button', { name: 'Annuler' });
    expect(cancel.className).toContain('text-slate-700');
    fireEvent.click(cancel);
    expect(onCancel).toHaveBeenCalledOnce();
    expect(apiFetchMock).not.toHaveBeenCalled();
  });
});
