import { createBrowserRouter, createMemoryRouter, Outlet, type RouteObject } from 'react-router';
import { AuthProvider } from './auth/auth-context';
import type { AuthMode } from './auth/auth-mode';
import type { AuthService } from './auth/auth-service';
import { MeetingProvider } from './meeting/meeting-context';
import { RedirectIfAuthenticated, RequireAuth } from './auth/require-auth';
import { createPairingApi, type PairingApi } from './net/pairing';
import type { MeetingServices } from './state/services';
import AccountPage from './meetings/AccountPage';
import MeetingsPage from './meetings/MeetingsPage';
import AppHomePage from './pages/AppHomePage';
import AppLayout from './pages/app-layout';
import LandingPage from './pages/LandingPage';
import LoginPage from './pages/LoginPage';
import MeetingPage from './pages/MeetingPage';
import NotFoundPage from './pages/NotFoundPage';
import PairPage from './pages/PairPage';
import SetupPage from './pages/SetupPage';
import SignupPage from './pages/SignupPage';

export interface AppRouterOptions {
  services: MeetingServices;
  auth: AuthService;
  /** Overrides the mode derived from the service type (mock service means "mock"). */
  authMode?: AuthMode;
  /** Extension pairing client. Tests pass a fake. */
  pairing?: PairingApi;
  /** Tests only: render with an in-memory history instead of the browser URL. */
  initialEntries?: string[];
}

export function createAppRouter(opts: AppRouterOptions) {
  const pairing = opts.pairing ?? createPairingApi();
  const routes: RouteObject[] = [
    {
      element: (
        <AuthProvider service={opts.auth} mode={opts.authMode}>
          <Outlet />
        </AuthProvider>
      ),
      children: [
        { path: '/', element: <LandingPage /> },
        {
          path: '/signup',
          element: (
            <RedirectIfAuthenticated>
              <SignupPage />
            </RedirectIfAuthenticated>
          ),
        },
        {
          path: '/login',
          element: (
            <RedirectIfAuthenticated>
              <LoginPage />
            </RedirectIfAuthenticated>
          ),
        },
        {
          path: '/app',
          element: (
            <RequireAuth>
              <MeetingProvider services={opts.services}>
                <AppLayout />
              </MeetingProvider>
            </RequireAuth>
          ),
          children: [
            { index: true, element: <AppHomePage /> },
            { path: 'new', element: <SetupPage /> },
            { path: 'meetings', element: <MeetingsPage /> },
            { path: 'account', element: <AccountPage /> },
            { path: 'pair', element: <PairPage api={pairing} /> },
            { path: 'meeting/:sessionId', element: <MeetingPage /> },
          ],
        },
        { path: '*', element: <NotFoundPage /> },
      ],
    },
  ];
  return opts.initialEntries
    ? createMemoryRouter(routes, { initialEntries: opts.initialEntries })
    : createBrowserRouter(routes);
}
