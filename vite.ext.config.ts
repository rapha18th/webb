import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  publicDir: 'public-ext',
  build: {
    outDir: 'dist-ext',
    emptyOutDir: true,
    target: 'es2022',
    modulePreload: false,
    rollupOptions: {
      input: { sidepanel: resolve(__dirname, 'sidepanel.html'), background: resolve(__dirname, 'src/ext/background.ts') },
      output: { entryFileNames: c => (c.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js') },
    },
  },
});
