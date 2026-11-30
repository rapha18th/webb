import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => ({
  // restricted Firebase key from .env.local (not committed); see README
  define: {
    __WEBB_KEY__: JSON.stringify(loadEnv(mode, process.cwd(), 'WEBB_').WEBB_WEB_KEY ?? ''),
    __WEBB_APPCHECK__: JSON.stringify({ site: loadEnv(mode, process.cwd(), 'WEBB_').WEBB_RECAPTCHA_SITE }),
  },
  publicDir: 'public-web',
  build: { outDir: 'dist-web', emptyOutDir: true, target: 'es2022' },
}));
