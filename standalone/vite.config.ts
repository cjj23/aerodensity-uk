// Builds AeroDensity UK as a backend-free static site.
//   STANDALONE_SINGLEFILE=1  -> one self-contained HTML file (email-able)
//   otherwise                -> normal static build for GitHub Pages
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const root = path.resolve(import.meta.dirname, '..');
const single = process.env.STANDALONE_SINGLEFILE === '1';

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  plugins: [react(), tailwindcss(), ...(single ? [viteSingleFile()] : [])],
  resolve: {
    alias: [
      { find: /^node:fs$/, replacement: path.resolve(import.meta.dirname, 'shims/fs.ts') },
      { find: /^node:path$/, replacement: path.resolve(import.meta.dirname, 'shims/path.ts') },
      { find: /^node:url$/, replacement: path.resolve(import.meta.dirname, 'shims/url.ts') },
      { find: /^@google\/genai$/, replacement: path.resolve(import.meta.dirname, 'shims/genai.ts') },
      { find: '@', replacement: root },
    ],
  },
  define: {
    // No Google Maps key in the standalone build: the app uses its built-in UK radar map.
    'import.meta.env.VITE_GOOGLE_MAPS_API_KEY': 'undefined',
  },
  build: {
    outDir: path.resolve(root, single ? 'dist-standalone-single' : 'dist-standalone'),
    emptyOutDir: true,
        chunkSizeWarningLimit: 10000,
  },
});
