import { defineConfig, loadEnv } from 'vite';
import { resolve } from 'node:path';

export default defineConfig(({ mode }) => ({
  // restricted Firebase key from .env.local (not committed); see README
  define: {
    __WEBB_KEY__: JSON.stringify(loadEnv(mode, process.cwd(), 'WEBB_').WEBB_EXT_KEY ?? ''),
    __WEBB_APPCHECK__: JSON.stringify({ debug: loadEnv(mode, process.cwd(), 'WEBB_').WEBB_APPCHECK_DEBUG }),
  },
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
}));
