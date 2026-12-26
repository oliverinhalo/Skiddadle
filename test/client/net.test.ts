import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A server that may be out of reach: refused at once, or simply never answering. */
let signal: 'good' | 'refused' | 'hangs' = 'good';
let sockets: Socket[] = [];
let store: Record<string, unknown> = {};
let on: Record<string, (() => void)[]> = {};

class Socket {
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  at = Date.now();
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (e: { data: string }) => void;
  constructor() {
    sockets.push(this);
    if (signal === 'good') {
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.();
      }, 50);
    }
    if (signal === 'refused') setTimeout(() => this.drop(), 20);
  }
  send(m: string) {
    this.sent.push(m);
    if (signal !== 'good') return;
    if (m === 'ping') return this.hear('pong');
    const { t } = JSON.parse(m) as { t: string };
    if (t !== 'join' && t !== 'resume') return;
    this.hear(JSON.stringify({ t: 'welcome', id: 'me', token: 'secret' }));
    this.hear(JSON.stringify({ t: 'state', now: Date.now(), live: {}, game: { phase: 'active' } }));
  }
  hear(data: string) {
    setTimeout(() => this.onmessage?.({ data }), 10);
  }
  close() {
    this.readyState = 3;
  }
  drop() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }
}

vi.mock('../../src/client/platform', () => ({
  SERVER: 'https://game.test',
  store: { get: (k: string, d: unknown) => store[k] ?? d, set: (k: string, v: unknown) => void (store[k] = v) },
}));
vi.mock('react', () => ({}));

async function inGame() {
  const { net } = await import('../../src/client/net');
  net.visit('BCDFG');
  net.join('Ada');
  await vi.advanceTimersByTimeAsync(200);
  expect(net.get().link).toBe('open');
  return net;
}

const ask = vi.fn(async (_url: string, _init: object) => {
  if (signal !== 'good') throw new TypeError('Failed to fetch');
  return { status: 200 };
});

beforeEach(() => {
  vi.resetModules();
  ask.mockClear();
  vi.stubGlobal('fetch', ask);
  vi.useFakeTimers();
  signal = 'good';
  sockets = [];
  store = {};
  on = {};
  const listen = (type: string, fn: () => void) => void (on[type] ??= []).push(fn);
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: listen });
  vi.stubGlobal('window', { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), addEventListener: listen });
  vi.stubGlobal('location', { pathname: '/' });
  vi.stubGlobal('history', { pushState: () => {} });
  vi.stubGlobal('WebSocket', Socket);
});

describe('losing signal', () => {
  it('backs off instead of hammering, and slips back into the same game', async () => {
    const net = await inGame();
    signal = 'refused';
    sockets[0].drop();
    expect(net.get()).toMatchObject({ code: 'BCDFG', link: 'lost' });
    await vi.advanceTimersByTimeAsync(120_000);
    const tries = sockets.slice(1).map((s) => s.at);
    expect(tries.length).toBeGreaterThan(10);
    expect(tries.length).toBeLessThan(30);
    const gaps = tries.slice(1).map((t, i) => t - tries[i]);
    expect(gaps[0]).toBeLessThan(1200);
    expect(Math.min(...gaps.slice(5))).toBeGreaterThan(5000);
    expect(Math.max(...gaps)).toBeLessThan(11_000);

    signal = 'good';
    await vi.advanceTimersByTimeAsync(11_000);
    expect(net.get().link).toBe('open');
    expect(JSON.parse(sockets.at(-1)!.sent[0])).toEqual({ t: 'resume', token: 'secret' });
  });

  it('gives up on a connection that never answers, so it is back soon after the signal is', async () => {
    const net = await inGame();
    signal = 'hangs';
    sockets[0].drop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(net.get().link).toBe('lost');
    // Never two at once, and not many.
    expect(sockets.filter((s) => s.readyState !== 3).length).toBeLessThanOrEqual(1);
    expect(sockets.length).toBeLessThan(8);
    signal = 'good';
    await vi.advanceTimersByTimeAsync(26_000);
    expect(net.get().link).toBe('open');
  });

  it('tries at once when the phone says it is back online', async () => {
    const net = await inGame();
    signal = 'hangs';
    sockets[0].drop();
    await vi.advanceTimersByTimeAsync(5000);
    signal = 'good';
    on.online.forEach((fn) => fn());
    await vi.advanceTimersByTimeAsync(200);
    expect(net.get().link).toBe('open');
  });

  it('notices a connection that went quiet without closing', async () => {
    const net = await inGame();
    signal = 'hangs';
    await vi.advanceTimersByTimeAsync(21_000);
    expect(net.get().link).toBe('lost');
    expect(sockets.length).toBe(2);
  });
});

describe('leaving', () => {
  const said = ['https://game.test/api/games/BCDFG/leave', { method: 'POST', headers: { authorization: 'Bearer secret' } }];

  it('is told once, and then forgotten', async () => {
    const net = await inGame();
    net.leave();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(net.get().code).toBeNull();
    expect(ask.mock.calls).toEqual([said]);
    expect(store).toMatchObject({ left: {}, games: {} });
  });

  it('is told as soon as there is signal again, even after the app was closed', async () => {
    const net = await inGame();
    signal = 'hangs';
    net.leave();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(store).toMatchObject({ left: { BCDFG: 'secret' }, games: {} });

    vi.resetModules();
    vi.clearAllTimers();
    await import('../../src/client/net');
    ask.mockClear();
    signal = 'good';
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ask.mock.calls).toEqual([said]);
    expect(store).toMatchObject({ left: {} });
  });
});
