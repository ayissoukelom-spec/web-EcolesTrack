import type { User } from '../types.ts';
import PasswordChangeForm from './PasswordChangeForm';
import togoFlag from '../assets/flags/togo_drap.jpg';

interface Props {
  user: User;
  onSuccess: (accessToken: string) => void | Promise<void>;
}

export default function ChangePasswordView({ onSuccess }: Props) {
  return <div className="relative flex min-h-screen items-center justify-center bg-slate-950 px-4">
    <img src={togoFlag} alt="Drapeau du Togo" className="absolute left-6 top-6 w-20 object-contain md:w-24 lg:w-28" />
    <PasswordChangeForm mode="required" onSuccess={(token) => token ? onSuccess(token) : undefined} />
  </div>;
}
