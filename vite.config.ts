import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

/**
 * `vite build` makes the website, which `wrangler deploy` uploads next to the server.
 * `vite build --mode app` makes the files bundled inside the Android and iOS apps,
 * which need to be told where that server lives.
 */
export default defineConfig(({ mode }) => {
  const app = mode === 'app';
  const server = { ...loadEnv(mode, process.cwd(), 'VITE_'), ...process.env }.VITE_SERVER_URL;
  if (app && !/^https?:\/\/[^/]+$/.test(server ?? '')) {
    throw new Error(
      'Set VITE_SERVER_URL to your deployed address, with no trailing slash, before building the app.\n' +
        'For example: VITE_SERVER_URL=https://skiddadle.you.workers.dev npm run build:app',
    );
  }
  return {
    plugins: [react()],
    server: { proxy: { '/api': { target: 'http://127.0.0.1:8787', ws: true } } },
    build: { outDir: app ? 'dist-app' : 'dist', chunkSizeWarningLimit: 1300 },
  };
});
