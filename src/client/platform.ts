import { Capacitor, type PluginListenerHandle, registerPlugin } from '@capacitor/core';

export const native = Capacitor.isNativePlatform();
export const isIOS =
  Capacitor.getPlatform() === 'ios' ||
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** The apps open the live site too, so this is always the game's own server. */
export const SERVER = location.origin;

/** Where the newest Android app is. Set by the Ship workflow. */
export const LATEST_APK = (import.meta.env.VITE_APK_URL as string | undefined) || null;
/** Offered only where it can be installed. */
export const APK_URL = !native && /Android/.test(navigator.userAgent) ? LATEST_APK : null;

/** The Android app's own abilities, in ShellPlugin.java. */
export interface ShellPlugin {
  about(): Promise<{ version: number; shell: string; allowed: boolean; quiet: boolean }>;
  allow(): Promise<{ allowed: boolean }>;
  download(o: { url: string; version: number }): Promise<void>;
  install(o: { version: number }): Promise<void>;
  buzz(o: { pattern: number[] }): Promise<void>;
  /** No text means stop talking. */
  speak(o: { text: string; now: boolean }): Promise<void>;
  addListener(event: 'progress', fn: (e: { percent: number }) => void): Promise<PluginListenerHandle>;
}
export const Shell = registerPlugin<ShellPlugin>('Shell');
/** Apps installed before it existed do not have it. */
export const hasShell = native && Capacitor.isPluginAvailable('Shell');
/** Whether the installed app is new enough to have a given ability. */
export const shellCan = (what: keyof ShellPlugin): boolean => {
  const { PluginHeaders } = Capacitor as { PluginHeaders?: { name: string; methods: { name: string }[] }[] };
  return hasShell && !!PluginHeaders?.find((p) => p.name === 'Shell')?.methods.some((m) => m.name === what);
};

/** What someone sees of the game while the app is not in front. */
export interface LiveView {
  side: 'hunter' | 'runner' | 'out';
  /** The big words, such as "Hunter 70 m" or "12 minutes left". */
  title: string;
  /** One short line under them. */
  detail: string;
  /** What the clock counts down to, and what it is called: "Time left" or "Head start". */
  clock: string;
  startedAt: number;
  endsAt: number;
  /** The next ping, or 0 for none. */
  pingAt: number;
  /** Something is wrong right now, such as being outside the zone. */
  urgent: boolean;
  /** When the game was stopped, or 0 while it runs. The clock stands still at this moment. */
  pausedAt: number;
}

/**
 * The game outside the app. On Android, LivePlugin.java: a live notification, and a small floating map when
 * the app is left. On iPhones, LivePlugin.swift: a Live Activity on the lock screen and Dynamic Island.
 */
export interface LivePlugin {
  /** Starts it, or changes what it says. Times are this phone's own clock, in milliseconds. */
  show(view: LiveView): Promise<void>;
  end(): Promise<void>;
  /** Whether leaving the app should shrink it to a small floating map. Android only. Java will not have a method called float. */
  floating(o: { on: boolean }): Promise<void>;
  /** The app has become a small floating window, or stopped being one. */
  addListener(event: 'mini', fn: (e: { on: boolean }) => void): Promise<PluginListenerHandle>;
}
export const Live = registerPlugin<LivePlugin>('Live');
export const hasLive = native && Capacitor.isPluginAvailable('Live');
/** Apps from before the live view never asked for the microphone, so nothing in the phone's settings can allow it. */
export const tooOldToTalk = native && !hasLive;

/** An iPhone showing the website in a browser, rather than from its own icon. */
export const iPhoneBrowser =
  !native && isIOS && !matchMedia('(display-mode: standalone)').matches && !(navigator as { standalone?: boolean }).standalone;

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
