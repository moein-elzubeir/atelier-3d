import { fileURLToPath, URL } from 'node:url';
import { crx } from '@crxjs/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import manifest from './src/manifest';

const srcDir = fileURLToPath(new URL('./src', import.meta.url));
const sidepanelHtml = fileURLToPath(new URL('./src/sidepanel/index.html', import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss(), crx({ manifest })],
  resolve: {
    alias: {
      '@': srcDir,
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        sidepanel: sidepanelHtml,
      },
    },
  },
});
