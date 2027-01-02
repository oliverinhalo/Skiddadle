import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A server that may be out of reach: refused at once, or simply never answering. */
let signal: 'good' | 'refused' | 'hangs' = 'good';
/** How long a good one takes to answer, in milliseconds. */
let slow = 10;
/** Where no line opens, a single request may still get through. */
let letters: Record<string, unknown>[] = [];
let answer: null | (() => object | null) = null;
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
    this.hear(JSON.stringify({ t: 'state', now: Date.now(), live: {}, you: {}, game: { phase: 'active' } }));
  }
  hear(data: string) {
    setTimeout(() => this.onmessage?.({ data }), slow);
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
  store: {
    get: (k: string, d: unknown) => store[k] ?? d,
    set: (k: string, v: unknown) => ((store[k] = JSON.parse(JSON.stringify(v))), true),
    drop: (k: string) => void delete store[k],
  },
  post: async (path: string, token: string, letter: object) => {
    letters.push({ path, token, ...JSON.parse(JSON.stringify(letter)) });
    await new Promise((done) => setTimeout(done, slow));
    return answer?.() ?? null;
  },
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
  slow = 10;
  letters = [];
  answer = null;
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

it('lets what somebody says grow in its place, among what people wrote', async () => {
  const net = await inGame();
  const hear = async (t: string, ...lines: object[]) => {
    sockets[0].hear(JSON.stringify({ t, lines }));
    await vi.advanceTimersByTimeAsync(20);
    return net.get().lines.map((l) => l.text);
  };
  await hear('lines', { id: 1, text: 'On my way' });
  expect(await hear('said', { id: 2, text: 'Behind', said: 'part' })).toEqual(['On my way', 'Behind']);
  await hear('lines', { id: 3, text: 'Where?' });
  expect(await hear('said', { id: 2, text: 'Behind the oak', said: 'whole' })).toEqual(['On my way', 'Behind the oak', 'Where?']);
  // However much people talk, what was written stays.
  const talk = Array.from({ length: 150 }, (_, i) => ({ id: 10 + i, text: `Talk ${i}`, said: 'whole' }));
  const all = await hear('said', ...talk);
  expect(all.slice(0, 2)).toEqual(['On my way', 'Where?']);
  expect(all).toHaveLength(102);
  expect(all.at(-1)).toBe('Talk 149');
});

it('puts the path of somebody who is back into the replay it has', async () => {
  const net = await inGame();
  const hear = async (m: object) => {
    sockets[0].hear(JSON.stringify(m));
    await vi.advanceTimersByTimeAsync(20);
    return net.get().replay;
  };
  const [old, longer] = [[[1000, 51, 0]], [[1000, 51, 0], [6000, 51.1, 0]]];
  // Nobody has looked at the replay yet. It has all of it once they do.
  expect(await hear({ t: 'route', id: 'bob', track: longer })).toBeNull();
  const whole = { tracks: { bob: old, cat: old }, freed: [], plan: null };
  expect(await hear({ t: 'replay', replay: whole })).toEqual(whole);
  expect(await hear({ t: 'route', id: 'bob', track: longer })).toEqual({ ...whole, tracks: { bob: longer, cat: old } });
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

describe('opening the page again with no signal', () => {
  const close = () => on.pagehide.forEach((fn) => fn());
  const again = async () => {
    vi.resetModules();
    vi.clearAllTimers();
    const { net } = await import('../../src/client/net');
    net.visit('BCDFG');
    return net;
  };

  it('shows the game as it was, and slips back in when it can', async () => {
    await inGame();
    close();
    signal = 'refused';
    const net = await again();
    expect(net.get().state).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(net.get()).toMatchObject({ link: 'lost', state: { game: { phase: 'active' } } });
    signal = 'good';
    await vi.advanceTimersByTimeAsync(5000);
    expect(net.get().link).toBe('open');
  });

  it('does not show one that is over, or from another version, or from yesterday', async () => {
    await inGame();
    close();
    const kept = store.last as { build: string; at: number; state: { game: { phase: string } } };
    signal = 'refused';
    for (const last of [{ ...kept, build: 'older' }, { ...kept, at: kept.at - 24 * 3600_000 }, { ...kept, code: 'GHJKL' }, null]) {
      store.last = last;
      const net = await again();
      await vi.advanceTimersByTimeAsync(50);
      expect(net.get()).toMatchObject({ link: 'connecting', state: null });
    }

    signal = 'good';
    const net = await again();
    await vi.advanceTimersByTimeAsync(200);
    sockets.at(-1)!.hear(JSON.stringify({ t: 'state', now: Date.now(), live: {}, game: { phase: 'ended' } }));
    await vi.advanceTimersByTimeAsync(50);
    expect(net.get().state!.game.phase).toBe('ended');
    close();
    expect(store.last).toBeNull();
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

describe('the game this phone is in', () => {
  const games: Record<string, { phase: string; practice?: boolean; meetAt?: number }> = {};
  const DAY = 24 * 3600_000;
  const inThem = async (...codes: string[]) => {
    store.games = Object.fromEntries(codes.map((code, i) => [code, { token: 'secret', at: Date.now() - i * 60_000 }]));
    return asked();
  };
  const asked = async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (signal !== 'good') throw new TypeError('Failed to fetch');
      const game = games[url.split('/').at(-1)!];
      return { ok: !!game, status: game ? 200 : 404, json: async () => ({ practice: false, host: 'Ada', meetAt: 0, ...game }) };
    });
    return (await import('../../src/client/net')).net;
  };
  beforeEach(() => {
    Object.assign(games, { BCDFG: { phase: 'ended' }, GHJKL: { phase: 'active' }, MNPQR: { phase: 'active', practice: true } });
  });

  it('is offered on the first screen for as long as it is on, unless it was only practice', async () => {
    expect((await (await inThem('BCDFG')).unfinished()).on).toBeNull();
    vi.resetModules();
    expect(await (await inThem('BCDFG', 'GHJKL')).unfinished()).toEqual({ on: { code: 'GHJKL', at: 0, host: 'Ada' }, planned: [], sure: true });
    vi.resetModules();
    expect((await (await inThem('MNPQR', 'BCDFG', 'STVWX')).unfinished()).on).toBeNull();
    expect(store.games).not.toHaveProperty('STVWX');
  });

  it('is not offered when there is no signal to ask with, and is once there is', async () => {
    const net = await inThem('BCDFG', 'GHJKL');
    signal = 'refused';
    expect(await net.unfinished()).toEqual({ on: null, planned: [], sure: false });
    signal = 'good';
    expect(await net.unfinished()).toEqual({ on: { code: 'GHJKL', at: 0, host: 'Ada' }, planned: [], sure: true });
  });

  it('is listed until its time if it was planned for later, however long ago this phone was in it', async () => {
    const [soon, later, moved] = [20 * 60_000, 3 * DAY, 5 * DAY].map((ms) => Date.now() + ms);
    store.games = {
      BCDFG: { token: 'secret', at: Date.now() - 2 * DAY, meet: moved },
      GHJKL: { token: 'secret', at: Date.now() - 2 * DAY, meet: later },
      MNPQR: { token: 'secret', at: Date.now() - 2 * DAY, meet: soon },
      STVWX: { token: 'secret', at: Date.now() - 2 * DAY },
    };
    Object.assign(games, { BCDFG: { phase: 'lobby', meetAt: later - DAY }, GHJKL: { phase: 'lobby', meetAt: later }, MNPQR: { phase: 'lobby', meetAt: soon }, STVWX: { phase: 'lobby' } });
    const net = await asked();
    expect(await net.unfinished()).toEqual({
      on: { code: 'MNPQR', at: soon, host: 'Ada' },
      planned: [{ code: 'BCDFG', at: later - DAY, host: 'Ada' }, { code: 'GHJKL', at: later, host: 'Ada' }],
      sure: true,
    });
    signal = 'refused';
    // It has learnt the new time.
    expect((await net.unfinished()).planned).toEqual([{ code: 'BCDFG', at: later - DAY, host: '' }, { code: 'GHJKL', at: later, host: '' }]);
  });
});

describe('what somebody does without signal', () => {
  const sent = (socket = sockets.at(-1)!) => socket.sent.filter((m) => m !== 'ping').map((m) => JSON.parse(m) as Record<string, unknown>);
  const numbered = (socket?: Socket) => sent(socket).filter((m) => m.n);
  const text = (words: string) => ({ t: 'text', to: 'team', text: words }) as const;
  /** The line goes, and stays away for this long. */
  const lose = async (ms: number) => {
    signal = 'refused';
    sockets.at(-1)!.drop();
    await vi.advanceTimersByTimeAsync(ms);
  };
  const back = async () => {
    signal = 'good';
    await vi.advanceTimersByTimeAsync(12_000);
  };
  const hear = async (m: object) => {
    sockets.at(-1)!.hear(JSON.stringify(m));
    await vi.advanceTimersByTimeAsync(slow + 1);
  };

  it('waits, and goes in order as soon as there is some, with when each was written', async () => {
    const net = await inGame();
    await lose(5000);
    const wrote = Date.now();
    expect(net.send(text('one'))).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(net.send(text('two'))).toBe(true);
    expect(net.get().unsent.map((u) => u.m)).toEqual([text('one'), text('two')]);
    await back();
    const [one, two] = numbered();
    expect([one, two]).toMatchObject([text('one'), text('two')]);
    // By the clock of the server, as far as it can be read from here. What it says takes `slow` to arrive.
    expect([one.when, two.when]).toEqual([wrote - slow, wrote + 30_000 - slow]);
    expect(two.n).toBeGreaterThan(one.n as number);
    expect(net.get().link).toBe('open');
    await hear({ t: 'got', n: one.n });
    expect(net.get().unsent.map((u) => u.m)).toEqual([text('two')]);
    await hear({ t: 'got', n: two.n });
    expect(net.get().unsent).toEqual([]);
  });

  it('goes again when the line dies before the server has said it has it, and not once it has', async () => {
    const net = await inGame();
    net.send(text('on its way'));
    net.send(text('there already'));
    const [first, second] = numbered();
    await lose(3000);
    signal = 'good';
    await vi.advanceTimersByTimeAsync(10_000);
    // Word for word, so it does not look any newer than it is.
    expect(numbered()).toEqual([first, second]);
    await hear({ t: 'got', n: first.n });
    await lose(3000);
    await back();
    expect(numbered().map((m) => m.n)).toEqual([second.n]);
    // The server can also say so when it greets this phone.
    await hear({ t: 'welcome', id: 'me', token: 'secret', got: second.n });
    expect(net.get().unsent).toEqual([]);
  });

  it('says nothing about it while the line is quick, and does when an answer takes long', async () => {
    const net = await inGame();
    net.send({ t: 'scan' });
    expect(net.get().unsent).toEqual([]);
    await vi.advanceTimersByTimeAsync(2600);
    expect(net.get().unsent).toHaveLength(1);
    await hear({ t: 'got', n: numbered()[0].n });
    expect(net.get().unsent).toEqual([]);
  });

  it('counts once when it is tapped again, and changes to the rules add up', async () => {
    const net = await inGame();
    await lose(2000);
    for (let i = 0; i < 5; i++) net.send({ t: 'scan' });
    net.send({ t: 'settings', patch: { duration: 20 } });
    net.send({ t: 'settings', patch: { duration: 30, drops: false } });
    for (const role of ['out', 'hunter'] as const) for (const id of ['a', 'b']) net.send({ t: 'role', id, role });
    expect(net.get().unsent.map((u) => u.m)).toEqual([
      { t: 'scan' }, { t: 'settings', patch: { duration: 30, drops: false } }, { t: 'role', id: 'a', role: 'hunter' }, { t: 'role', id: 'b', role: 'hunter' },
    ]);
  });

  it('is given up once it is of no use any more, and they are told', async () => {
    const net = await inGame();
    const told: string[] = [];
    net.onError((msg) => told.push(msg));
    await lose(2000);
    net.send({ t: 'scan' });
    net.send({ t: 'pause', help: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(told).toEqual(['Your scan never got through. There was no signal for too long.']);
    expect(net.get().unsent.map((u) => u.m.t)).toEqual(['pause']);
    await back();
    expect(numbered().map((m) => m.t)).toEqual(['pause']);
  });

  it('is not kept when there will soon be a newer one, or nothing to send it to', async () => {
    const net = await inGame();
    await lose(2000);
    expect(net.send({ t: 'loc', lat: 1, lng: 2, acc: 3 })).toBe(false);
    expect(net.send({ t: 'catch' })).toBe(false);
    net.visit(null);
    expect(net.send({ t: 'scan' })).toBe(false);
    expect(net.get().unsent).toEqual([]);
  });

  it('has an end, so that the server never takes it for a flood', async () => {
    const net = await inGame();
    await lose(2000);
    const went = Array.from({ length: 30 }, (_, i) => net.send(text(`line ${i}`)));
    expect(went.filter(Boolean)).toHaveLength(20);
    expect(went[19]).toBe(true);
  });

  it('is still there when the page was closed in between, and only in the same game', async () => {
    const net = await inGame();
    await lose(2000);
    net.send(text('before it closed'));
    on.pagehide.forEach((fn) => fn());
    const again = async (code: string) => {
      vi.resetModules();
      vi.clearAllTimers();
      const page = (await import('../../src/client/net')).net;
      page.visit(code);
      return page;
    };
    const kept = structuredClone(store);
    store.games = { ...(store.games as object), GHJKL: { token: 'other', at: Date.now() } };
    signal = 'good';
    await again('GHJKL');
    await vi.advanceTimersByTimeAsync(200);
    expect(numbered()).toEqual([]);
    store = kept;
    const page = await again('BCDFG');
    await vi.advanceTimersByTimeAsync(200);
    expect(numbered()).toMatchObject([text('before it closed')]);
    await hear({ t: 'got', n: numbered()[0].n });
    expect(page.get().unsent).toEqual([]);
    expect(store).not.toHaveProperty('unsent');
  });

  it('asks only for the lines it does not have all of', async () => {
    const net = await inGame();
    await hear({ t: 'lines', lines: [{ id: 3, text: 'Hello' }] });
    await hear({ t: 'said', lines: [{ id: 4, text: 'I am', said: 'part' }, { id: 5, text: 'Me too', said: 'whole' }] });
    await lose(1000);
    await back();
    expect(sent()[0]).toEqual({ t: 'resume', token: 'secret', since: 3 });
    await hear({ t: 'said', lines: [{ id: 4, text: 'I am here', said: 'whole' }] });
    expect(net.get().lines.map((l) => l.text)).toEqual(['Hello', 'I am here', 'Me too']);
  });
});

describe('where no line will open', () => {
  const state = (more: object = {}) => ({ t: 'state', now: Date.now(), live: { bob: [1, 2, 3] }, you: {}, game: { phase: 'active', ...more } });
  const noLine = async () => {
    const net = await inGame();
    signal = 'hangs';
    sockets.at(-1)!.drop();
    return net;
  };

  it('keeps the game going with letters, one at a time', async () => {
    const net = await noLine();
    net.cargo.push(() => ({ loc: { lat: 1, lng: 2, acc: 3 } }));
    net.send({ t: 'caught' });
    const { n } = net.get().unsent[0];
    answer = () => ({ state: state({ winner: null }), lines: [{ id: 1, text: 'Hi' }], got: n, problems: ['Too late.'] });
    const told: string[] = [];
    net.onError((msg) => told.push(msg));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(letters.length).toBeGreaterThanOrEqual(9);
    expect(letters.length).toBeLessThanOrEqual(13);
    expect(letters[0]).toMatchObject({ path: '/api/games/BCDFG/letter', token: 'secret', loc: { lat: 1 }, sent: [{ t: 'caught', n }] });
    expect(letters[1]).toMatchObject({ sent: [], since: 1 });
    // It is not a line, and the screen says so.
    expect(net.get()).toMatchObject({ link: 'lost', unsent: [], lines: [{ text: 'Hi' }], state: { game: { winner: null } } });
    expect(net.get().wordAt).toBeGreaterThan(net.get().lostAt);
    expect(net.live).toEqual({ bob: [1, 2, 3] });
    expect(told[0]).toBe('Too late.');
    slow = 18_000;
    letters = [];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(letters.length).toBeLessThanOrEqual(4);
  });

  it('opens a line at once when a letter is answered', async () => {
    const net = await inGame();
    signal = 'refused';
    sockets.at(-1)!.drop();
    await vi.advanceTimersByTimeAsync(90_000);
    answer = () => ({ state: state(), lines: [], got: 0, problems: [] });
    signal = 'good';
    for (let s = 0; s < 6 && net.get().link !== 'open'; s++) await vi.advanceTimersByTimeAsync(1000);
    expect(net.get().link).toBe('open');
  });

  it('never goes back to an older state, or to a game that was left', async () => {
    const net = await noLine();
    answer = () => ({ state: { ...state({ phase: 'lobby' }), now: Date.now() - 60_000 }, lines: [], got: 0, problems: [] });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(net.get().state!.game.phase).toBe('active');
    answer = () => ({ state: state(), lines: [], got: 0, problems: [] });
    slow = 3000;
    await vi.advanceTimersByTimeAsync(6000);
    net.visit(null);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(net.get()).toMatchObject({ code: null, state: null });
  });

  it('remembers where everyone was, and for how long that is still true', async () => {
    const net = await inGame();
    const bob = { bob: [1, 2, 3] };
    sockets.at(-1)!.hear(JSON.stringify({ t: 'pos', now: Date.now(), live: bob }));
    await vi.advanceTimersByTimeAsync(20);
    const then = Date.now() - 20;
    expect(net.staleSince).toBeNull();
    signal = 'refused';
    sockets.at(-1)!.drop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(net.staleSince).toBeNull();
    await vi.advanceTimersByTimeAsync(20_000);
    // Not forgotten each time a line is tried.
    expect(net.live).toEqual(bob);
    expect(net.staleSince).toBe(then);
    net.visit(null);
    expect(net.live).toEqual({});
  });

  it('gives a slow line longer to open every other time', async () => {
    await noLine();
    await vi.advanceTimersByTimeAsync(120_000);
    const open = sockets.slice(1).map((s, i, all) => (all[i + 1]?.at ?? 0) - s.at).slice(0, -1);
    expect(Math.max(...open)).toBeGreaterThan(15_000);
    expect(Math.min(...open)).toBeLessThan(16_000);
    expect(Math.max(...open) - Math.min(...open)).toBeGreaterThanOrEqual(4000);
  });
});

it('knows a poor line by how long the answers take, and tells the server', async () => {
  const net = await inGame();
  const told = () => sockets.at(-1)!.sent.filter((m) => m.includes('"line"')).map((m) => JSON.parse(m).weak);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(net.get().weak).toBe(false);
  slow = 3000;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(net.get().weak).toBe(false);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(net.get()).toMatchObject({ weak: true, link: 'open' });
  slow = 10;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(net.get().weak).toBe(true);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(net.get().weak).toBe(false);
  expect(told()).toEqual([true, false]);
});
