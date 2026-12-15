import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import { installClientErrorReporting } from './shared/api';
import { registerServiceWorker } from './app/registerServiceWorker';
import './app/styles/globals.css';

const rootElement = document.getElementById('root');

// Uncaught errors and rejections of the page go to the server (#704)
installClientErrorReporting();

// Offline cache of the built app; only the built app has `sw.js` (#980: a network blip here is not an error report)
if (import.meta.env.PROD) registerServiceWorker();

if (!rootElement) {
  throw new Error('Root element not found');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>
);
