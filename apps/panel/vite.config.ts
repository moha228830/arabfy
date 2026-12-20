// The store panel's build (spec 13.4). Output goes to apps/panel/dist, which the platform host serves at
// /panel/ under a policy with no inline script (src/modules/compat/http/panel-page.ts): so the build
// inlines nothing, no polyfill is written into the page, and every asset is a file with a hash in its name.
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/panel/',
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    // A file under this size would be written into the stylesheet or script as a data: address.
    assetsInlineLimit: 0,
    // The polyfill for browsers without <link rel="modulepreload"> is an inline script otherwise.
    modulePreload: { polyfill: false },
    cssCodeSplit: false,
  },
});
