import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import { installClientErrorReporting } from './shared/api';
import './app/styles/globals.css';

const rootElement = document.getElementById('root');

// Uncaught errors and rejections of the page go to the server (#704)
installClientErrorReporting();

if (!rootElement) {
  throw new Error('Root element not found');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>
);
