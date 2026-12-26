import { useSyncExternalStore } from 'react';
import { net } from './net';
import { LATEST_APK, Shell, hasShell, isIOS, native, store } from './platform';
import { toast } from './ui/kit';

/** Names the Android app this website was built alongside. See scripts/shell.ts. */
declare const __SHELL__: string;

/**
 * The app opens the live website, so nearly everything in it updates with every deploy.
 * This looks after the rest: the installed Android app itself. It only speaks up when the
 * app really has changed, and never during a game.
 */
export type AppUpdate =
  /** Installed before apps could update themselves, so it needs one last download by hand. */
  | { step: 'byHand'; url: string }
  /** `quiet` when it will go in by itself the next time the app is put away. */
  | { step: 'ready'; quiet: boolean }
  /** Android wants the person to allow it, once. */
  | { step: 'permission' }
  | { step: 'getting'; percent: number }
  | { step: 'installing' };

const EVERY = 10 * 60_000;
const ASKED = 'updateAsked';
let now: AppUpdate | null = null;
let next: { url: string; version: number } | null = null;
let checkedAt = 0;
const subs = new Set<() => void>();
const set = (to: AppUpdate | null) => {
  now = to;
  subs.forEach((fn) => fn());
};

export const useAppUpdate = () =>
  useSyncExternalStore((fn) => {
    subs.add(fn);
    return () => void subs.delete(fn);
  }, () => now);

const idle = () => !net.get().code;

/** The newest published app, from the address of its download. */
async function newest() {
  const api = LATEST_APK!.replace('https://github.com/', 'https://api.github.com/repos/').replace(/\/download\/.*$/, '');
  const res = await fetch(api);
  if (!res.ok) return null;
  const { tag_name, assets } = (await res.json()) as { tag_name: string; assets: { name: string; browser_download_url: string }[] };
  const url = assets.find((a) => a.name.endsWith('.apk'))?.browser_download_url;
  const version = Number(tag_name.split('.').pop());
  return url && version ? { url, version } : null;
}

async function check() {
  if (!idle() || (now && now.step !== 'byHand') || Date.now() - checkedAt < EVERY) return;
  checkedAt = Date.now();
  if (!hasShell) return set({ step: 'byHand', url: LATEST_APK! });
  try {
    const about = await Shell.about();
    if (about.shell === __SHELL__) return;
    const found = await newest();
    // The website goes live a few minutes before the app that goes with it.
    if (!found || found.version <= about.version) return;
    next = found;
    // Allowing it can restart the app, so carry on from there if that has just happened.
    if (about.allowed && Date.now() - store.get(ASKED, 0) < 3 * 60_000) return void updateApp();
    if (about.quiet) await Shell.download(found);
    set({ step: 'ready', quiet: about.quiet });
  } catch {
    // Offline, or GitHub is busy. Try again later.
  }
}

/** What the button does. */
export async function updateApp(sure = false) {
  if (!next) return;
  try {
    let { allowed } = await Shell.about();
    if (!allowed && !sure) return set({ step: 'permission' });
    if (!allowed) {
      store.set(ASKED, Date.now());
      ({ allowed } = await Shell.allow());
      if (!allowed) return set({ step: 'ready', quiet: false });
    }
    store.set(ASKED, 0);
    set({ step: 'getting', percent: 0 });
    const progress = await Shell.addListener('progress', ({ percent }) => set({ step: 'getting', percent }));
    await Shell.download(next).finally(() => progress.remove());
    set({ step: 'installing' });
    await Shell.install(next);
  } catch (e) {
    set({ step: 'ready', quiet: false });
    if ((e as { code?: string }).code !== 'CANCELLED') toast('The update did not go in. Check your signal and try again.', 'warn');
  }
}

export const dismissPermission = () => set({ step: 'ready', quiet: false });

export function keepAppUpToDate() {
  if (!native || isIOS || !LATEST_APK || !__SHELL__) return;
  setTimeout(check, 2500);
  setInterval(check, 30_000);
  let away = 0;
  document.addEventListener('visibilitychange', () => {
    clearTimeout(away);
    if (document.visibilityState === 'visible') return void check();
    // Put away with no game open: a good moment to swap versions. A quick look at a chat is not.
    away = window.setTimeout(() => {
      if (next && now?.step === 'ready' && now.quiet && idle()) void Shell.install(next).catch(() => set(null));
    }, 5000);
  });
}
