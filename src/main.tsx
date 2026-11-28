import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { AuthProvider } from './contexts/AuthContext.tsx';
import PrivacyPolicyPage from './components/PrivacyPolicyPage.tsx';
import OfficialBulletinVerificationPage from './components/OfficialBulletinVerificationPage.tsx';
import './index.css';

const isPrivacyPolicyPath = window.location.pathname === '/politique-confidentialite';
const isOfficialBulletinVerificationPath = window.location.pathname === '/verify-official-bulletin';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isPrivacyPolicyPath ? (
      <PrivacyPolicyPage />
    ) : isOfficialBulletinVerificationPath ? (
      <OfficialBulletinVerificationPage />
    ) : (
      <AuthProvider>
        <App />
      </AuthProvider>
    )}
  </StrictMode>,
);
