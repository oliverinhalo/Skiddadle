// Redraws src/client/art/looks, the small pictures to choose how the map looks by. Needs the internet, for the map itself.
// Run with: node scripts/looks.mjs
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { build } from 'vite';

/** A station, a garden, a wide road and a river, all in one small picture. */
const AT = { center: [-0.11343, 51.51105], zoom: 14.76 };
const SIZE = { width: 112, height: 92 };
const OUT = 'src/client/art/looks';
const LIBRARY = 'node_modules/maplibre-gl/dist/';

// The same code that draws the map in the game.
const built = await build({
  configFile: false, logLevel: 'error',
  build: { write: false, rollupOptions: { input: 'looks', preserveEntrySignatures: 'strict' } },
  plugins: [{
    name: 'looks',
    resolveId: (id) => (id === 'looks' ? '\0looks' : null),
    load: (id) => (id === '\0looks' ? `export { mapStyle } from '${process.cwd()}/src/client/map/style.ts'; export { spotImages } from '${process.cwd()}/src/client/map/spots.ts'; export { LOOKS } from '${process.cwd()}/src/client/map/skin.ts';` : null),
  }],
});
const { code } = built.output[0];
const server = createServer((request, response) => {
  const file = request.url.slice(1);
  response.setHeader('content-type', file ? 'text/javascript' : 'text/html');
  response.end(!file ? '<!doctype html><style>body { margin: 0 } #map { width: 100vw; height: 100vh }</style><div id="map"></div>'
    : file === 'looks.js' ? code : readFileSync(LIBRARY + file));
}).listen(0);

const proxy = process.env.HTTPS_PROXY && { server: process.env.HTTPS_PROXY, bypass: 'localhost' };
const browser = await chromium.launch({ proxy, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: SIZE, deviceScaleFactor: 3 });
await page.goto(`http://localhost:${server.address().port}/`);
mkdirSync(OUT, { recursive: true });
for (const look of await page.evaluate(async () => (await import('/looks.js')).LOOKS)) {
  for (const theme of ['day', 'night']) {
    await page.evaluate(async ([at, look, theme]) => {
      const { Map, setWorkerUrl } = await import('/maplibre-gl.mjs');
      const { mapStyle, spotImages } = await import('/looks.js');
      setWorkerUrl(new URL('/maplibre-gl-worker.mjs', location.href).href);
      globalThis.shown?.remove();
      const map = globalThis.shown = new Map({
        container: 'map', style: mapStyle({ theme, look, flat: false, large: false }), ...at, attributionControl: false, interactive: false, fadeDuration: 0,
      });
      map.on('style.load', () => {
        for (const [id, picture, pixelRatio] of spotImages(theme)) map.addImage(id, picture, { pixelRatio });
      });
      await new Promise((done) => map.once('idle', done));
    }, [AT, look, theme]);
    await sharp(await page.screenshot()).webp({ quality: 76, effort: 6 }).toFile(`${OUT}/${look}-${theme}.webp`);
  }
}
await browser.close();
server.close();
