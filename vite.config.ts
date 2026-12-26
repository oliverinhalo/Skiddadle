import { writeFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Names this build, so open pages can tell when a newer one has been deployed. */
const build = process.env.GITHUB_SHA?.slice(0, 12) ?? Date.now().toString(36);

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'version-file',
      apply: 'build',
      closeBundle: () => writeFileSync('dist/version.json', JSON.stringify({ build })),
    },
  ],
  define: { __BUILD__: JSON.stringify(build) },
  server: { proxy: { '/api': { target: 'http://127.0.0.1:8787', ws: true } } },
  build: { chunkSizeWarningLimit: 1300 },
});
