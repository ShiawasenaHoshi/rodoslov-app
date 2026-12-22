import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({ root: 'src/app/renderer', base: './', plugins: [react()], build: { outDir: '../../../dist-app/renderer', emptyOutDir: true, chunkSizeWarningLimit: 3000 } });
