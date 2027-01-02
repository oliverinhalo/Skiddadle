/// <reference types="vitest/config" />
import { readFileSync, writeFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { shellId } from './scripts/shell.ts';
import { SITE_NAME } from './src/shared/vars.ts';

/** Names this build, so open pages can tell when a newer one has been deployed. */
const build = process.env.GITHUB_SHA?.slice(0, 12) ?? Date.now().toString(36);

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'site-name',
      // As an entity, a quotation mark in the name ends neither an attribute nor the script.
      transformIndexHtml: { order: 'pre', handler: (html) => html.replaceAll('Skidaddle', SITE_NAME.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)) },
      closeBundle() {
        const file = 'dist/manifest.webmanifest';
        if (this.environment.mode === 'build') writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), name: SITE_NAME, short_name: SITE_NAME }));
      },
    },
    {
      name: 'version-file',
      apply: 'build',
      closeBundle: () => writeFileSync('dist/version.json', JSON.stringify({ build })),
    },
    {
      name: 'offline-copy',
      apply: 'build',
      generateBundle(_, bundle) {
        // Everything a browser needs to play. The rest is for the apps, or for alphabets few names use.
        const files = Object.keys(bundle)
          .filter((f) => /\.(m?js|css|woff2)$/.test(f) && !/\/(esm|web)-|-(latin-ext|vietnamese|extra)-/.test(f))
          .map((f) => `/${f}`);
        const source = readFileSync('src/client/sw.js', 'utf8')
          .replace('__BUILD__', build)
          .replace("['__FILES__']", JSON.stringify(files))
          .replace('__SITE__', SITE_NAME);
        this.emitFile({ type: 'asset', fileName: 'sw.js', source });
      },
    },
  ],
  define: { __BUILD__: JSON.stringify(build), __SHELL__: JSON.stringify(shellId()) },
  test: { dir: 'test' },
  server: { proxy: { '/api': { target: 'http://127.0.0.1:8787', ws: true } } },
  build: {
    chunkSizeWarningLimit: 1300,
    rolldownOptions: {
      output: {
        // Libraries hardly ever change, so on their own they are not fetched again with every update.
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules\/(react|react-dom|scheduler)\// },
            { name: 'maplibre', test: /node_modules\/maplibre-gl\// },
          ],
        },
      },
    },
  },
});
