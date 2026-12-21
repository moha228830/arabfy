// The panel's entry: the page's look first (tokens, then the panel's own rules), the page's light theme set
// before the first paint, then the app. Everything here is a file the policy allows: no inline script.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import { applyDocumentLanguage, captureEntryFragment, readLanguage } from './lib/session.ts';
import './styles/tokens.css';
import './styles/panel.css';
import './styles/home.css';
import './styles/customize.css';

// Light only for now, as the page is (#212): set before anything paints, so a dark system never flashes.
document.documentElement.setAttribute('data-theme', 'light');
applyDocumentLanguage(document, readLanguage(globalThis.localStorage));
captureEntryFragment(globalThis.location, globalThis.sessionStorage, globalThis.history);

const root = document.getElementById('root');
if (root === null) throw new Error('the panel page has no #root');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
