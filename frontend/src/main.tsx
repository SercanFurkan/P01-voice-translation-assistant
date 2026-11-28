import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import '@fontsource-variable/epilogue';
import '@fontsource-variable/nunito';
import './styles/tokens.css';
import './styles/base.css';
import { ApiAuthService } from './auth/api-auth';
import { MockAuthService } from './auth/mock-auth';
import { createAppRouter } from './router';
import { createDefaultServices } from './state/services';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

// __AUTH_MODE__ is fixed at build time by vite.config.ts (resolveAuthMode).
const authMode = __AUTH_MODE__;
const router = createAppRouter({
  services: createDefaultServices(),
  auth: authMode === 'mock' ? new MockAuthService() : new ApiAuthService(),
  authMode,
});

createRoot(container).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
