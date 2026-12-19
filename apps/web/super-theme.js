/* Before the first paint: the system's theme, so no frame is drawn in the wrong one. A file of its own, not inline, so the page's
   content security policy can say `script-src 'self'` and nothing else. */
try { document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch { /* light */ }
