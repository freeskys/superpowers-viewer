import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: here,
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.join(here, 'src') } },
  build: {
    outDir: path.join(here, '../dist/web'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
    rolldownOptions: {
      input: { app: path.join(here, 'index.html'), mermaid: path.join(here, 'mermaid.html') },
    },
  },
  // `npm run dev:web` proxies the API to a running `spview --web`.
  server: { proxy: { '/api': 'http://127.0.0.1:4747' } },
});
