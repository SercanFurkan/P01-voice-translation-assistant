import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import '@fontsource-variable/epilogue';
import '@fontsource-variable/nunito';
import './styles/tokens.css';
import './styles/base.css';
import { ApiAuthService } from './auth/api-auth';
import { MockAuthService } from './auth/mock-auth';
import { DemoApiClient } from './meetings/demo-api';
import { demoMeetingSet, demoMeetingsApi } from './meetings/mock-meetings';
import { createAppRouter } from './router';
import { SpeakersApi } from './speakers/speakers-api';
import { createDefaultServices } from './state/services';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

// __AUTH_MODE__ is fixed at build time by vite.config.ts (resolveAuthMode).
const authMode = __AUTH_MODE__;
const services = createDefaultServices();
// Demo mode has no backend: past meetings come from a small in-memory set.
if (authMode === 'mock') {
  services.meetings = demoMeetingsApi(window.location.search);
  // A reopened demo meeting reads its session, notes, speakers and rows from memory too.
  const demoApi = new DemoApiClient({}, demoMeetingSet(window.location.search));
  services.api = demoApi;
  services.speakers = new SpeakersApi({}, demoApi);
}
const router = createAppRouter({
  services,
  auth: authMode === 'mock' ? new MockAuthService() : new ApiAuthService(),
  authMode,
});

createRoot(container).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
