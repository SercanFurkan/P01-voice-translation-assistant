import { createBrowserRouter, createMemoryRouter, type RouteObject } from 'react-router';
import type { MeetingServices } from './state/services';
import AppHomePage from './pages/AppHomePage';
import AppLayout from './pages/app-layout';
import LandingPage from './pages/LandingPage';
import LoginPage from './pages/LoginPage';
import MeetingPage from './pages/MeetingPage';
import NotFoundPage from './pages/NotFoundPage';
import SetupPage from './pages/SetupPage';
import SignupPage from './pages/SignupPage';

export interface AppRouterOptions {
  services: MeetingServices;
  /** Tests only: render with an in-memory history instead of the browser URL. */
  initialEntries?: string[];
}

export function createAppRouter(opts: AppRouterOptions) {
  const routes: RouteObject[] = [
    { path: '/', element: <LandingPage /> },
    { path: '/signup', element: <SignupPage /> },
    { path: '/login', element: <LoginPage /> },
    {
      path: '/app',
      element: <AppLayout />,
      children: [
        { index: true, element: <AppHomePage /> },
        { path: 'new', element: <SetupPage /> },
        { path: 'meeting/:sessionId', element: <MeetingPage /> },
      ],
    },
    { path: '*', element: <NotFoundPage /> },
  ];
  return opts.initialEntries
    ? createMemoryRouter(routes, { initialEntries: opts.initialEntries })
    : createBrowserRouter(routes);
}
