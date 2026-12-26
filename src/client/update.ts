import { net } from './net';
import { store } from './platform';

declare const __BUILD__: string;

const EVERY = 5 * 60_000;
let checkedAt = Date.now();
let stale = false;

const busy = () => {
  const phase = net.get().state?.game.phase;
  // Never interrupt a game, or somebody halfway through typing or drawing.
  return phase === 'hiding' || phase === 'active' || !!document.querySelector('dialog[open], .editor, input:focus');
};

/** Moves to a newly deployed version at the next quiet moment. */
async function check() {
  if (!stale && Date.now() - checkedAt > EVERY) {
    checkedAt = Date.now();
    try {
      const res = await fetch('/version.json', { cache: 'no-store' });
      stale = ((await res.json()) as { build: string }).build !== __BUILD__;
    } catch {
      // Offline, or running in development. Try again later.
    }
  }
  if (stale && !busy()) reload();
}

function reload() {
  // One try a minute at most, in case a cache keeps handing back the old version.
  if (store.get('reloadedAt', 0) > Date.now() - 60_000) return;
  store.set('reloadedAt', Date.now());
  location.reload();
}

export function keepUpToDate() {
  if (import.meta.env.DEV) return;
  setInterval(check, 20_000);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void check());
  // The files this page still needs were replaced by a new version.
  window.addEventListener('vite:preloadError', (e) => {
    e.preventDefault();
    reload();
  });
}
