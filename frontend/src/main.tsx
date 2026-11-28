import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import '@fontsource-variable/epilogue';
import '@fontsource-variable/nunito';
import './styles/tokens.css';
import './styles/base.css';
import { createAppRouter } from './router';
import { createDefaultServices } from './state/services';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

const router = createAppRouter({ services: createDefaultServices() });

createRoot(container).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
