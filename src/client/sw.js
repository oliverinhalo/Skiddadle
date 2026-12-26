// Keeps a copy of the site on the phone, so that it opens with no signal instead of a blank page.
// The build fills in its own name and files. See vite.config.ts.
const BUILD = '__BUILD__';
const FILES = ['__FILES__'];
const PATIENCE = 3000;

addEventListener('install', (e) => {
  skipWaiting();
  e.waitUntil(keep());
});

async function keep() {
  const cache = await caches.open(BUILD);
  await Promise.all(['/', ...FILES].map(async (url) => {
    // A file's name changes whenever the file does, so only new ones need fetching.
    const res = (url !== '/' && (await caches.match(url))) || (await fetch(url));
    // Asked for a file it does not have, the server answers with the page.
    const page = res.headers.get('content-type')?.startsWith('text/html');
    if (!res.ok || page !== (url === '/')) throw new Error(`Could not keep ${url}`);
    await cache.put(url, res);
  }));
}

addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((names) => Promise.all(names.filter((name) => name !== BUILD).map((name) => caches.delete(name)))),
));

addEventListener('fetch', (e) => {
  const { pathname, origin } = new URL(e.request.url);
  if (e.request.method !== 'GET' || origin !== location.origin) return;
  // The page itself, at / or at a game code.
  if (e.request.mode === 'navigate' && /^\/[^/.]*$/.test(pathname)) e.respondWith(open(e.request));
  else if (FILES.includes(pathname)) e.respondWith(caches.match(pathname).then((kept) => kept ?? fetch(e.request)));
});

/** The newest page if it comes soon. Otherwise the kept one, which connects as soon as it can. */
async function open(request) {
  const kept = await caches.match('/');
  if (!kept) return fetch(request);
  const late = new Promise((done) => setTimeout(done, PATIENCE, kept));
  return Promise.race([fetch(request).then((res) => (res.status >= 500 ? kept : res)), late]).catch(() => kept);
}
