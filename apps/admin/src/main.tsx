// The console's entry: the panel's look (its tokens and rules, the same brand), then the admin's few rules, then the app.
// Everything here is a file the policy allows: no inline script, no inline style.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../panel/src/styles/tokens.css';
import '../../panel/src/styles/panel.css';
import './admin.css';
import { App } from './app.tsx';

document.documentElement.setAttribute('data-theme', 'light');
const root = document.getElementById('root');
if (root === null) throw new Error('the admin page has no #root');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
