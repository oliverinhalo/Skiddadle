import { beforeEach, expect, it, vi } from 'vitest';

/** The Android app: positions come from the system, which carries on while the page is hidden. */
let fix: (p: object) => void;
let line: { open: boolean; lively: boolean };
const post = vi.fn(async () => {});
const send = vi.fn(() => line.open);
const beat = vi.fn();

vi.mock('@capacitor/core', () => ({
  CapacitorHttp: { post: () => post() },
  registerPlugin: () => ({
    addWatcher: async (_: object, fn: (p: object) => void) => {
      fix = fn;
      return 'id';
    },
  }),
}));
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: { requestPermissions: async () => {} } }));
vi.mock('../../src/client/platform', () => ({ SERVER: 'https://game.test', native: true }));
vi.mock('../../src/client/net', () => ({
  net: { subscribe: () => {}, send: () => send(), beat: () => beat(), get: () => ({ code: 'BCDFG' }), token: () => 'secret', get lively() { return line.lively; } },
}));
vi.mock('react', () => ({}));

/** Walks for this many seconds, with a new position each one. */
async function walk(seconds: number) {
  for (let s = 0; s < seconds; s++) {
    fix({ latitude: 51.5 + (Date.now() % 1e8) * 2e-8, longitude: 0, accuracy: 5, bearing: null });
    await vi.advanceTimersByTimeAsync(1000);
  }
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.clearAllMocks();
  line = { open: true, lively: true };
  vi.stubGlobal('document', { hidden: true });
  vi.stubGlobal('window', { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), setInterval: () => 0 });
  const { locator } = await import('../../src/client/location');
  await locator.start();
  locator.share(true);
});

it('keeps to one line in a pocket while that line works', async () => {
  await walk(60);
  expect(send.mock.calls.length).toBeGreaterThan(25);
  // Timers may be asleep in there, so every position checks the line too.
  expect(beat.mock.calls.length).toBe(send.mock.calls.length);
  expect(post).not.toHaveBeenCalled();
});

it.each([
  ['has gone quiet', { open: true, lively: false }],
  ['is gone', { open: false, lively: false }],
])('goes through the system when the line %s, but not too often', async (_, state) => {
  line = state;
  await walk(60);
  expect(post.mock.calls.length).toBeGreaterThanOrEqual(9);
  expect(post.mock.calls.length).toBeLessThanOrEqual(12);
});
