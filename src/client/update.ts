import { net } from './net';
import { store } from './platform';

declare const __BUILD__: string;

/** The same number as the release on GitHub. Only what the Ship workflow puts online has one. */
export const VERSION = (import.meta.env.VITE_VERSION as string | undefined) || null;

const EVERY = 5 * 60_000;
let checkedAt = Date.now();
let stale = false;

const busy = () => {
  const phase = net.get().state?.game.phase;
  // Never interrupt a game, or somebody halfway through typing or drawing.
  return phase === 'hiding' || phase === 'active' || !!document.querySelector('dialog[open], .editor, input:focus');
};

/** Finds out whether there is a new version. False if the server did not say. */
async function look(): Promise<boolean> {
  checkedAt = Date.now();
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    stale = ((await res.json()) as { build: string }).build !== __BUILD__;
    return true;
  } catch {
    // Offline, or running in development. Try again later.
    return false;
  }
}

/** Moves to a newly deployed version at the next quiet moment. */
async function check() {
  if (!stale && Date.now() - checkedAt > EVERY) await look();
  if (stale && !busy()) reload();
}

/** A while, or until the signal is back. */
const pause = (ms: number) => new Promise<void>((done) => {
  const go = () => {
    clearTimeout(timer);
    removeEventListener('online', go);
    done();
  };
  const timer = setTimeout(go, ms);
  addEventListener('online', go);
});
/** Between one try and the next, for what nobody can ask for again with a button. */
export const rest = (tries: number) => pause(Math.min(2000 * 2 ** tries, 30_000));

/**
 * Fetches a part of the app that was not in the first download. Without signal it goes on trying. Loading the page again
 * only helps if there is a new version, and without signal it would leave nothing but the browser's own error.
 */
export const part = <T,>(get: () => Promise<T>) => async (): Promise<T> => {
  for (let without = 0, refused = 0; ;) {
    try {
      return await get();
    } catch {
      // Some browsers never ask again for a file that failed once. A try without signal says nothing about that, and
      // somebody may be filling something in by the time the signal is back. Then it does not take long to ask again either.
      const signal = await look();
      if (signal && (stale || refused > 1)) reload();
      await pause(Math.min(1000 * 2 ** (signal ? refused++ : without++), 10_000));
    }
  }
};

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
  // Either a new version has replaced the files that this page still needs, or there is no signal.
  window.addEventListener('vite:preloadError', () => void look().then(check));
}
