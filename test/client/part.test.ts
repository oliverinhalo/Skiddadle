import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/client/platform', () => ({ store: { get: (_: string, fallback: unknown) => fallback, set: () => true } }));
vi.mock('../../src/client/net', () => ({ net: { get: () => ({ state: null }) } }));

const reload = vi.fn();
let signal = true;
let build = 'here';

beforeEach(() => {
  vi.useFakeTimers();
  reload.mockReset();
  [signal, build] = [true, 'here'];
  vi.stubGlobal('__BUILD__', 'here');
  vi.stubGlobal('location', { reload });
  vi.stubGlobal('addEventListener', vi.fn());
  vi.stubGlobal('removeEventListener', vi.fn());
  vi.stubGlobal('fetch', async () => {
    if (!signal) throw new TypeError('Failed to fetch');
    return { json: async () => ({ build }) };
  });
});
afterEach(() => vi.useRealTimers());

/** Asks for a part of the app that fails this many times, and says how often it was asked for. */
async function ask(fails: number) {
  const { part } = await import('../../src/client/update');
  const it = { asked: 0, got: '' };
  void part(async () => {
    if (++it.asked <= fails || !signal) throw new TypeError('Failed to fetch dynamically imported module');
    return 'the part';
  })().then((got) => { it.got = got; });
  return it;
}

describe('a part of the app that does not come', () => {
  it('is asked for again when the signal is back, and the page with its half-filled form stays', async () => {
    signal = false;
    const it = await ask(6);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(it.asked).toBe(5);
    // The first try after that still fails, and the next one comes a second later.
    signal = true;
    await vi.advanceTimersByTimeAsync(9000);
    expect(it.asked).toBe(5);
    await vi.advanceTimersByTimeAsync(2500);
    expect(it.asked).toBe(7);
    expect(it.got).toBe('the part');
    expect(reload).not.toHaveBeenCalled();
  });

  it('takes the page with it once the server has answered three times and the part has not come', async () => {
    const it = await ask(100);
    await vi.advanceTimersByTimeAsync(1500);
    expect([it.asked, reload.mock.calls.length]).toEqual([2, 0]);
    await vi.advanceTimersByTimeAsync(2000);
    expect([it.asked, reload.mock.calls.length]).toEqual([3, 1]);
  });

  it('takes the page with it at once if there is a new version', async () => {
    build = 'newer';
    await ask(100);
    await vi.advanceTimersByTimeAsync(10);
    expect(reload).toHaveBeenCalledOnce();
  });
});
