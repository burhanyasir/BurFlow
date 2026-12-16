import React from 'react';
import ReactDOM from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import App from './App';
import './styles/reset.css';
import './theme/theme.css';
import './styles/typography.css';
import './styles/effects.css';
import './styles/landing.css';
import './styles/dashboard.css';
import './styles/accessibility.css';
import { initDisplayPreferences } from './lib/display-preferences';

// Apply saved display preferences before first paint (no flash of motion/
// default text size for users who turned them off/up).
initDisplayPreferences();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <HelmetProvider>
      <App />
    </HelmetProvider>
  </React.StrictMode>
);
