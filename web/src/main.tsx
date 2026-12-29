import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import './styles/transitions.css';
import './styles/index.css';

// Enables :active press feedback on iOS Safari (Transitions.dev button-press-and-hover).
document.addEventListener('touchstart', () => {}, { passive: true });

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
