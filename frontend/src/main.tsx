import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createDefaultServices } from './state/services';
import '@fontsource-variable/geist';
import '@fontsource-variable/literata';
import './ui/tokens.css';
import './ui/styles.css';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

createRoot(container).render(
  <StrictMode>
    <App services={createDefaultServices()} />
  </StrictMode>,
);
