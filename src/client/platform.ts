import { Capacitor } from '@capacitor/core';

export const native = Capacitor.isNativePlatform();
export const isIOS =
  Capacitor.getPlatform() === 'ios' ||
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** The website talks to itself; the apps are told their server at build time. */
export const SERVER: string = (import.meta.env.VITE_SERVER_URL as string | undefined) || location.origin;

export const joinLink = (code: string) => `${SERVER}/${code}`;

export async function shareGame(code: string): Promise<'shared' | 'copied' | 'failed'> {
  const data = { title: 'Skiddadle', text: `Join my Skiddadle game. The code is ${code}.`, url: joinLink(code) };
  try {
    if (native) {
      const { Share } = await import('@capacitor/share');
      await Share.share(data);
      return 'shared';
    }
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      await navigator.share(data);
      return 'shared';
    }
  } catch (e) {
    // Closing the share sheet is not a failure.
    if ((e as Error).name === 'AbortError' || /cancel/i.test((e as Error).message)) return 'shared';
  }
  try {
    await navigator.clipboard.writeText(data.url);
    return 'copied';
  } catch {
    return 'failed';
  }
}

let lock: WakeLockSentinel | null = null;
let wantAwake = false;

/** Browsers stop GPS when the screen sleeps, so hold it on while a game is running. */
export async function keepAwake(on: boolean) {
  wantAwake = on;
  try {
    if (native) {
      const { KeepAwake } = await import('@capacitor-community/keep-awake');
      await (on ? KeepAwake.keepAwake() : KeepAwake.allowSleep());
    } else if (on) {
      if (!lock || lock.released) lock = await navigator.wakeLock?.request('screen');
    } else {
      await lock?.release();
      lock = null;
    }
  } catch {
    // Not supported, or refused in low-power mode. The game still works.
  }
}

document.addEventListener('visibilitychange', () => {
  if (wantAwake && document.visibilityState === 'visible') void keepAwake(true);
});

export const store = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(`skiddadle.${key}`);
      return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem(`skiddadle.${key}`, JSON.stringify(value));
    } catch {
      // Private browsing with storage off: nothing to remember, nothing to break.
    }
  },
};
