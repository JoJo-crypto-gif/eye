import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { hydrateUiPreferences } from './features/settings/preferences.js';
import './styles/tokens.css';
import './styles/transitions.css';
import './styles/index.css';

// Enables :active press feedback on iOS Safari (Transitions.dev button-press-and-hover).
document.addEventListener('touchstart', () => {}, { passive: true });

// Hydrate non-sensitive UI display preferences (appearance, contrast, motion, sizing).
void hydrateUiPreferences();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
