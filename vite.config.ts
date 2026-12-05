import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json' with { type: 'json' };

// SPA statica: tutta l'elaborazione avviene nel browser (Web Worker + WASM).
// Due pagine: l'applicazione (index.html) e il prototipo della Fase 0 (prototype.html).
export default defineConfig({
  // percorsi relativi: l'app funziona anche sotto un sottopercorso del reverse proxy esistente
  base: './',
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [react()],
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['manifold-3d'] },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        prototype: resolve(__dirname, 'prototype.html'),
      },
    },
  },
});
