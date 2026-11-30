import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: 'public-web',
  build: { outDir: 'dist-web', emptyOutDir: true, target: 'es2022' },
});
