// The admin console's build (spec 13.5). Output goes to apps/admin/dist, which the admin host serves at
// /admin/ under a policy with no inline script (src/modules/admin/http/admin-page.ts): nothing is inlined,
// every asset is a file with a hash in its name. A separate app, not a section of the panel: it signs in
// with its own cookie session on its own host, and the merchant's bundle then never carries admin code.
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/admin/',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false, assetsInlineLimit: 0, modulePreload: { polyfill: false }, cssCodeSplit: false },
});
