import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A phone with version 7 of the app, and a release page. */
const phone = { version: 7, shell: 'old', allowed: true, quiet: true };
const game = { code: null as string | null };
const Shell = {
  about: vi.fn(async () => ({ ...phone })),
  allow: vi.fn(async () => ({ allowed: phone.allowed })),
  download: vi.fn(async () => {}),
  install: vi.fn(() => new Promise<void>(() => {})),
  addListener: vi.fn(async () => ({ remove: async () => {} })),
};
const toast = vi.fn();
const latest = 'https://github.com/someone/thing/releases/latest/download/skiddadle.apk';
let published = 8;
let has = true;
let view: (() => void)[] = [];
const doc = { visibilityState: 'visible', addEventListener: (_: string, fn: () => void) => view.push(fn) };
const kept: Record<string, unknown> = {};

vi.mock('../../src/client/platform', () => ({
  native: true, isIOS: false, LATEST_APK: latest, Shell,
  get hasShell() { return has; },
  store: { get: (k: string, d: unknown) => kept[k] ?? d, set: (k: string, v: unknown) => void (kept[k] = v) },
}));
vi.mock('../../src/client/net', () => ({ net: { get: () => game } }));
vi.mock('../../src/client/ui/kit', () => ({ toast }));
// Only what the screen would be told matters here.
vi.mock('react', () => ({ useSyncExternalStore: (_: unknown, get: () => unknown) => get() }));

async function open() {
  vi.resetModules();
  const app = await import('../../src/client/appUpdate');
  app.keepAppUpToDate();
  await vi.advanceTimersByTimeAsync(3000);
  return app;
}
const look = async (to: 'visible' | 'hidden', ms = 0) => {
  doc.visibilityState = to;
  view.forEach((fn) => fn());
  await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  Object.assign(phone, { version: 7, shell: 'old', allowed: true, quiet: true });
  game.code = null;
  published = 8;
  has = true;
  view = [];
  doc.visibilityState = 'visible';
  delete kept.updateAsked;
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    tag_name: `v1.0.${published}`,
    assets: [{ name: 'skiddadle-iphone-unsigned.ipa', browser_download_url: 'no' }, { name: 'skiddadle.apk', browser_download_url: 'https://files/8.apk' }],
  })));
});

describe('the Android app updating itself', () => {
  it('fetches the new app, then swaps once it has been put away for a moment', async () => {
    const app = await open();
    expect(fetch).toHaveBeenCalledWith('https://api.github.com/repos/someone/thing/releases/latest');
    expect(Shell.download).toHaveBeenCalledWith({ url: 'https://files/8.apk', version: 8 });
    expect(app.useAppUpdate()).toEqual({ step: 'ready', quiet: true });
    expect(Shell.install).not.toHaveBeenCalled();
    await look('hidden', 4000);
    await look('visible', 10_000);
    expect(Shell.install).not.toHaveBeenCalled();
    await look('hidden', 5100);
    expect(Shell.install).toHaveBeenCalledTimes(1);
  });

  it('never swaps during a game', async () => {
    await open();
    game.code = 'BCDFG';
    await look('hidden', 60_000);
    expect(Shell.install).not.toHaveBeenCalled();
  });

  it('does not even look while a game is open', async () => {
    game.code = 'BCDFG';
    await open();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(Shell.about).not.toHaveBeenCalled();
  });

  it('leaves an app alone that matches the website', async () => {
    const { shellId } = await import('../../scripts/shell.ts');
    phone.shell = shellId();
    const app = await open();
    expect(fetch).not.toHaveBeenCalled();
    expect(app.useAppUpdate()).toBeNull();
  });

  it('waits when the new app is not published yet, and finds it later', async () => {
    published = 7;
    const app = await open();
    expect(app.useAppUpdate()).toBeNull();
    published = 8;
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(app.useAppUpdate()).toEqual({ step: 'ready', quiet: true });
  });

  it('asks for permission once, then carries on by itself', async () => {
    Object.assign(phone, { allowed: false, quiet: false });
    const app = await open();
    expect(Shell.download).not.toHaveBeenCalled();
    await app.updateApp();
    expect(app.useAppUpdate()).toEqual({ step: 'permission' });
    Shell.allow.mockImplementationOnce(async () => {
      phone.allowed = true;
      return { allowed: true };
    });
    void app.updateApp(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(Shell.install).toHaveBeenCalledTimes(1);
    expect(app.useAppUpdate()).toEqual({ step: 'installing' });
  });

  it('carries on if giving permission restarted the app', async () => {
    kept.updateAsked = Date.now();
    await open();
    expect(Shell.install).toHaveBeenCalledTimes(1);
  });

  it('says so when it goes wrong, but not when the person said no', async () => {
    phone.quiet = false;
    const app = await open();
    Shell.install.mockRejectedValueOnce(Object.assign(new Error(), { code: 'CANCELLED' }));
    await app.updateApp();
    expect(toast).not.toHaveBeenCalled();
    Shell.download.mockRejectedValueOnce(new Error('offline'));
    await app.updateApp();
    expect(toast).toHaveBeenCalledTimes(1);
    expect(app.useAppUpdate()).toEqual({ step: 'ready', quiet: false });
  });

  it('points apps from before all this at the download', async () => {
    has = false;
    const app = await open();
    expect(app.useAppUpdate()).toEqual({ step: 'byHand', url: latest });
  });
});
