import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  root: resolve(process.cwd(), 'web'),
  build: {
    outDir: 'dist',
    emptyOutDir: true
  },
  server: {
    host: '::1',
    port: 5173,
    strictPort: true
  }
});
