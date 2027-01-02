import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveView } from '../../src/client/platform';
import { offset } from '../../src/shared/geo';
import type { LivePositions, PublicPlayer, StateMsg } from '../../src/shared/protocol';
import { DEFAULTS } from '../../src/shared/settings';

const MIN = 60_000;
/** The server's clock is 5 seconds ahead of this phone's. */
const AHEAD = 5000;
const T = 1_800_000_000_000;
const home = { lat: 51.5, lng: -0.16 };

const Live = {
  show: vi.fn(async (_: LiveView) => {}),
  end: vi.fn(async () => {}),
  floating: vi.fn(async (_: { on: boolean }) => {}),
  addListener: vi.fn(async (_: string, fn: (e: { on: boolean }) => void) => void (shrink = fn)),
};
let shrink: (e: { on: boolean }) => void = () => {};
let has = true;
let iPhone = false;
const kept: Record<string, unknown> = {};
const net = {
  state: null as StateMsg | null, live: {} as LivePositions, fn: () => {},
  get: () => ({ state: net.state }), now: () => Date.now() + AHEAD,
  subscribe: (fn: () => void) => { net.fn = fn; return () => { net.fn = () => {}; }; },
};
const here = { me: home as typeof home | null, get: () => ({ me: here.me }), subscribe: () => () => {} };
const minimizeApp = vi.fn(async () => {});

vi.hoisted(() => vi.stubGlobal('navigator', { language: 'en-GB' }));
vi.mock('../../src/client/platform', () => ({
  Live, get hasLive() { return has; }, get isIOS() { return iPhone; },
  store: { get: (k: string, d: unknown) => kept[k] ?? d, set: (k: string, v: unknown) => void (kept[k] = v) },
}));
vi.mock('../../src/client/net', () => ({ net }));
vi.mock('../../src/client/location', () => ({ locator: here }));
vi.mock('@capacitor/app', () => ({ App: { minimizeApp } }));
vi.mock('react', () => ({ useSyncExternalStore: (_: unknown, get: () => unknown) => get() }));

const player = (id: string, role: PublicPlayer['role'], more: Partial<PublicPlayer> = {}): PublicPlayer => ({
  id, name: id, role, startRole: role, pin: 'auto', online: true, gps: 'ok', bot: false, lost: false, exposed: false, waiting: false,
  catches: 0, distance: 0, caughtAt: null, caughtBy: null, caughtHow: null, caughtProof: null, points: 0, witness: false, team: null, battery: null, stops: false, ...more,
});

/** Ten minutes into a half-hour game, with one hunter and two runners. */
function game(role: 'hunter' | 'runner' | 'out', change: { game?: Partial<StateMsg['game']>; you?: Partial<StateMsg['you']>; players?: PublicPlayer[]; pings?: StateMsg['pings'] } = {}): StateMsg {
  const circle = { c: home, r: 500 };
  return {
    t: 'state', now: T,
    game: {
      code: 'BCDFG', phase: 'active', practice: false, settings: DEFAULTS, zone: { type: 'circle', center: home, radius: 500 },
      live: { base: { type: 'circle', center: home, radius: 500 }, from: circle, to: circle, start: 0, end: 0, stage: 0, stages: 0 },
      hostId: 'Ana', startedAt: T - 12 * MIN, hideUntil: T - 10 * MIN, endsAt: T + 20 * MIN, endedAt: 0, nextPing: T + MIN,
      drop: null, surprise: null, objectives: null, asking: null, vip: null, waiting: [], floor: { speakers: [], asking: [] }, winner: null, winners: null, swapAt: 0, pause: null, claims: [], houseRules: '', meetAt: 0, savedBy: 0, rounds: 0, teams: null, ...change.game,
    },
    you: { id: 'Me', role, host: false, tag: '', powerups: { ghost: 0, decoy: 0, scan: 0 }, armed: null, lastPing: null, outsideSince: null, lingers: null, lead: null, safeUntil: null, grab: null, beacon: null, listen: [], warmth: null, thaw: null, saved: false, reminded: false, ...change.you },
    players: change.players ?? [player('Me', role), player('Ana', role === 'hunter' ? 'runner' : 'hunter'), player('Ben', 'runner')],
    pings: change.pings ?? {}, marks: {}, live: {},
  };
}
const at = (metres: number, way: number): [number, number, number] => {
  const p = offset(home, metres, way);
  return [p.lat, p.lng, 5];
};
const ping = (metres: number, way: number) => [{ ...offset(home, metres, way), at: T - 30_000, age: 0 }];

async function open() {
  vi.resetModules();
  return import('../../src/client/live');
}
const says = async (s: StateMsg, live: LivePositions = {}, now = T) => (await open()).liveView(s, home, live, now, AHEAD);

beforeEach(() => {
  vi.useFakeTimers({ now: T - AHEAD });
  vi.clearAllMocks();
  has = true;
  iPhone = false;
  delete kept.float;
  Object.assign(net, { state: null, live: {}, fn: () => {} });
  here.me = home;
  vi.stubGlobal('document', { documentElement: { toggleAttribute: vi.fn() } });
});

describe('what the lock screen says', () => {
  it('says when somebody is waiting for an answer about a catch, before anything else about the game', async () => {
    const claim = { by: 'Ana', id: 'Me', judge: null, said: null, metres: null, until: T + 20_000 };
    const outside = { outsideSince: T - 5000 };
    expect(await says(game('runner', { game: { claims: [claim] }, you: outside }))).toMatchObject({ title: 'Were you caught?', detail: 'Ana says so. Open the game to answer', urgent: true });
    expect(await says(game('runner', { game: { claims: [{ ...claim, id: 'Ben', judge: 'Me', said: 'no' }] } }))).toMatchObject({ title: 'You decide', urgent: true });
    // Somebody else decides now, so there is nothing to answer.
    expect((await says(game('runner', { game: { claims: [{ ...claim, judge: 'Ben', said: 'no' }] } })))?.title).not.toBe('Were you caught?');
    expect(await says(game('runner', { you: { grab: { by: 'Ana', at: T + 4000 } } }))).toMatchObject({ title: 'Get away!', detail: 'Ana is right next to you', urgent: true });
  });

  it('tells a runner how near the nearest hunter is, on this phone’s own clock', async () => {
    const view = await says(game('runner'), { Ana: at(152, 45) });
    expect(view).toEqual({
      side: 'runner', title: 'Hunter 150 m', detail: 'North east of you', clock: 'Time left', urgent: false, pausedAt: 0,
      startedAt: T - 10 * MIN - AHEAD, endsAt: T + 20 * MIN - AHEAD, pingAt: T + MIN - AHEAD,
    });
  });

  it('is urgent for a runner once a hunter is close', async () => {
    expect(await says(game('runner'), { Ana: at(41, 180) })).toMatchObject({ title: 'Hunter 40 m', detail: 'South of you', urgent: true });
  });

  it('has something to say to a runner who cannot see the hunters', async () => {
    expect(await says(game('runner'))).toMatchObject({ title: '2 runners left', detail: 'Stay in the zone until the clock runs out' });
    expect(await says(game('runner', { players: [player('Me', 'runner'), player('Ana', 'hunter')] }))).toMatchObject({ title: 'You are the last runner' });
  });

  it('keeps a caught runner calm, and never says how a rescue is going', async () => {
    const mine = player('Me', 'out', { startRole: 'runner', caughtAt: T - MIN, caughtBy: 'Ana', caughtHow: 'tag', waiting: true });
    const wait = (held: number) => says(game('out', { players: [mine, player('Ana', 'hunter'), player('Ben', 'runner')], game: { waiting: [{ id: 'Me', held, ...home }] } }), { Ana: at(5, 0) });
    expect(await wait(0)).toMatchObject({ title: 'Stay where you are', detail: 'You are caught. A friend can set you free. 1 runner left', urgent: false });
    expect(await wait(0.8)).toEqual(await wait(0));
    expect(await says(game('out', { players: [{ ...mine, waiting: false }, player('Ben', 'runner')] }))).toMatchObject({ detail: 'You are out of this one. Watch the hunt' });
  });

  it('tells a runner who was just set free to go, and the others who is waiting', async () => {
    const free = game('runner', { you: { safeUntil: T + 5000 } });
    expect(await says(free, { Ana: at(10, 0) })).toMatchObject({ title: 'You are free. Go!' });
    expect(await says(free, { Ana: at(10, 0) }, T + 5001)).toMatchObject({ title: 'Hunter 10 m', urgent: true });
    const caught = ['Ben', 'Cat'].map((id) => player(id, 'out', { startRole: 'runner', waiting: true }));
    const watch = (n: number, role: 'runner' | 'hunter') => says(game(role, { players: [player('Me', role), player('Ana', role === 'runner' ? 'hunter' : 'runner'), ...caught.slice(0, n)] }), { Ana: at(152, 45) });
    expect(await watch(1, 'runner')).toMatchObject({ detail: 'North east of you. Ben to set free' });
    expect(await watch(2, 'runner')).toMatchObject({ detail: 'North east of you. 2 friends to set free' });
    expect((await watch(2, 'hunter'))!.detail).toBe('North east of you');
  });

  it('gives a hunter the nearest runner, and says when that was only a ping', async () => {
    const s = game('hunter', { pings: { Ana: ping(300, 270), Ben: ping(120, 0) } });
    expect(await says(s)).toMatchObject({ side: 'hunter', title: 'Ben 100 m', detail: 'North at the last ping', urgent: false });
    expect(await says(s, { Ana: at(20, 90) })).toMatchObject({ title: 'Ana 20 m', detail: 'East of you', urgent: false });
    expect(await says(game('hunter'))).toMatchObject({ title: '2 runners left', detail: 'Nobody on the map yet' });
  });

  it('gives a hunter in a compass game a way to go', async () => {
    const s = game('hunter', { you: { lead: { bearing: 44, metres: 150, at: T - 1000 } } });
    expect(await says(s)).toMatchObject({ title: 'Nearest runner 150 m', detail: 'North east at the last ping' });
  });

  it('counts the objectives', async () => {
    const objectives = { total: 5, taken: 2, open: [] };
    expect(await says(game('runner', { game: { objectives } }))).toMatchObject({ detail: '2 of 5 objectives taken' });
    expect(await says(game('runner', { game: { objectives } }), { Ana: at(200, 0) })).toMatchObject({ detail: 'North of you. 2 of 5 objectives taken' });
    expect(await says(game('hunter', { game: { objectives } }))).toMatchObject({ detail: '2 of 5 objectives taken' });
  });

  it('counts down the head start, and does not say who is near during it', async () => {
    const hiding = { phase: 'hiding' as const, startedAt: T - MIN, hideUntil: T + MIN, nextPing: T + 3 * MIN };
    expect(await says(game('runner', { game: hiding }), { Ana: at(10, 0) })).toMatchObject({
      title: 'Get away and hide', clock: 'Head start', startedAt: T - MIN - AHEAD, endsAt: T + MIN - AHEAD, urgent: false,
    });
    expect(await says(game('hunter', { game: hiding }))).toMatchObject({ title: 'Stay put', clock: 'Head start' });
  });

  it('sends a runner back into the zone', async () => {
    here.me = null;
    const lost = { you: { outsideSince: T - 5000 } };
    const { liveView } = await open();
    const outside = offset(home, 700, 180);
    expect(liveView(game('runner', lost), outside, { Ana: at(700, 180) }, T, 0)).toMatchObject({
      title: 'Get back in the zone', detail: 'Go north, or hunters will see you live', urgent: true,
    });
    expect(liveView(game('runner', { ...lost, game: { settings: { ...DEFAULTS, penalty: 'out' } } }), null, {}, T, 0))
      .toMatchObject({ detail: 'Hurry, or you are caught', urgent: true });
    const seen = [player('Me', 'runner', { exposed: true }), player('Ana', 'hunter')];
    expect(liveView(game('runner', { ...lost, players: seen }), outside, {}, T, 0)).toMatchObject({ detail: 'Go north. Hunters can see you live' });
  });

  it('tells a runner who has stayed in one place for too long to move on', async () => {
    const { liveView } = await open();
    const s = (left: number) => game('runner', { you: { lingers: { ...home, until: T + left } } });
    expect(liveView(s(20_000), home, {}, T, 0)).toMatchObject({ title: 'Move on', detail: 'If you stay here, hunters will see you live', urgent: true });
    expect(liveView(s(-1000), home, {}, T, 0)).toMatchObject({ title: 'Move on', detail: 'Hunters can see you live until you do', urgent: true });
  });

  it('tells runners that the lights are on, for as long as they are', async () => {
    const { liveView } = await open();
    const s = (role: 'runner' | 'hunter', left: number) => game(role, { game: { surprise: { what: 'lights', until: T + left } } });
    expect(liveView(s('runner', 9000), home, {}, T, 0)).toMatchObject({ title: 'Lights on', detail: 'Hunters can see you live', urgent: true });
    expect(liveView(s('runner', -1), home, {}, T, 0)?.title).not.toBe('Lights on');
    expect(liveView(s('hunter', 9000), home, {}, T, 0)?.title).not.toBe('Lights on');
  });

  it('sends a runner the short way out of somewhere off limits', async () => {
    here.me = null;
    const { liveView } = await open();
    const s = game('runner', { you: { outsideSince: T - 5000 } });
    const pond = [[-20, -100], [40, -100], [40, 100], [-20, 100]].map(([x, y]) => offset(offset(home, x, 90), y, 0));
    const live = { ...s.game.live!, base: { ...s.game.live!.base, off: [pond] } };
    const lost = { ...s, game: { ...s.game, live } };
    expect(liveView(lost, home, {}, T, 0)).toMatchObject({ title: 'Off limits', detail: 'Go west, or hunters will see you live', urgent: true });
    // They are out, and the game is about to notice.
    expect(liveView(lost, offset(home, 24, 270), {}, T, 0)).toMatchObject({ title: 'Off limits', detail: 'Hurry, or hunters will see you live' });
    // Walking out of the zone itself is not the same.
    expect(liveView(lost, offset(home, 700, 180), {}, T, 0)).toMatchObject({ title: 'Get back in the zone', detail: 'Go north, or hunters will see you live' });
  });

  it('stands still while the game is paused, and says who needs help', async () => {
    const pause = { at: T - 3 * MIN, by: 'Ana', help: [] as string[] };
    expect(await says(game('runner', { game: { pause } }), { Ana: at(20, 0) })).toMatchObject({
      title: 'Paused', detail: 'Stay where you are', pausedAt: T - 3 * MIN - AHEAD, urgent: false,
    });
    expect(await says(game('runner', { game: { pause: { ...pause, help: ['Ben'] } } }))).toMatchObject({ title: 'Ben needs help', urgent: true });
    expect(await says(game('runner', { game: { pause: { ...pause, help: ['Me'] } } }))).toMatchObject({ title: 'Everyone can see you', urgent: true });
  });

  it('says when the last minute starts', async () => {
    expect(await says(game('runner'), {}, T + 19 * MIN)).toMatchObject({ clock: 'Time left' });
    expect(await says(game('runner'), {}, T + 19 * MIN + 1)).toMatchObject({ clock: 'Last minute' });
  });

  it('leaves out a ping that will never come', async () => {
    const { nextPingOf } = await import('../../src/client/live');
    expect(nextPingOf({ nextPing: T + 19 * MIN, endsAt: T + 20 * MIN })).toBe(T + 19 * MIN);
    // The one that falls on the last second is not sent either.
    expect(nextPingOf({ nextPing: T + 20 * MIN, endsAt: T + 20 * MIN })).toBeNull();
    expect(await says(game('runner', { game: { nextPing: T + 21 * MIN } }))).toMatchObject({ pingAt: 0 });
  });

  it('lets somebody who is out follow along, and nobody else’s place', async () => {
    expect(await says(game('out'), { Ana: at(20, 0) })).toMatchObject({ side: 'out', title: '1 runner left', detail: 'You are out of this one. Watch the hunt' });
  });

  it('has nothing to say in the lobby or when it is over', async () => {
    expect(await says(game('runner', { game: { phase: 'lobby' } }))).toBeNull();
    expect(await says(game('runner', { game: { phase: 'ended' } }))).toBeNull();
  });
});

describe('telling the phone', () => {
  const change = (s: StateMsg | null, live: LivePositions = net.live) => {
    Object.assign(net, { state: s, live });
    net.fn();
  };

  it('speaks up only when the words change', async () => {
    const { followGame } = await open();
    change(game('runner'), { Ana: at(300, 0) });
    followGame();
    expect(Live.show).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    change(game('runner'), { Ana: at(303, 1) });
    vi.advanceTimersByTime(30_000);
    expect(Live.show).toHaveBeenCalledTimes(1);
    change(game('runner'), { Ana: at(200, 0) });
    expect(Live.show).toHaveBeenCalledTimes(2);
    expect(Live.show).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Hunter 200 m' }));
  });

  it('lets small news wait a moment, but not a warning', async () => {
    const { followGame } = await open();
    change(game('runner'), { Ana: at(300, 0) });
    followGame();
    change(game('runner'), { Ana: at(250, 0) });
    expect(Live.show).toHaveBeenCalledTimes(1);
    change(game('runner'), { Ana: at(30, 0) });
    expect(Live.show).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Hunter 30 m', urgent: true }));
    change(game('runner'), { Ana: at(20, 0) });
    expect(Live.show).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(3000);
    expect(Live.show).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Hunter 20 m' }));
  });

  it('floats only while a game runs, and tidies up after it', async () => {
    const { followGame } = await open();
    change(game('runner', { game: { phase: 'lobby' } }));
    const stop = followGame()!;
    expect(Live.floating).not.toHaveBeenCalled();
    change(game('runner'));
    expect(Live.floating).toHaveBeenLastCalledWith({ on: true });
    change(game('runner', { game: { phase: 'ended' } }));
    expect(Live.floating).toHaveBeenLastCalledWith({ on: false });
    expect(Live.end).toHaveBeenCalledTimes(1);
    change(game('runner'));
    stop();
    expect(Live.floating).toHaveBeenLastCalledWith({ on: false });
    expect(Live.end).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(10_000);
    expect(Live.show).toHaveBeenCalledTimes(2);
    expect(minimizeApp).not.toHaveBeenCalled();
  });

  it('can be told not to float', async () => {
    const { followGame, setFloat } = await open();
    change(game('runner'));
    followGame();
    setFloat(false);
    expect(Live.floating).toHaveBeenLastCalledWith({ on: false });
    expect(kept.float).toBe(false);
    expect(Live.end).not.toHaveBeenCalled();
  });

  it('puts the small window away when its game has gone', async () => {
    const { followGame, useMini } = await open();
    change(game('runner'));
    const stop = followGame()!;
    shrink({ on: true });
    expect(useMini()).toBe(true);
    stop();
    vi.useRealTimers();
    await vi.waitFor(() => expect(minimizeApp).toHaveBeenCalled());
  });

  it('does not float on an iPhone', async () => {
    iPhone = true;
    const { followGame, canFloat } = await open();
    change(game('runner'));
    followGame();
    expect(canFloat).toBe(false);
    expect(Live.show).toHaveBeenCalledTimes(1);
    expect(Live.floating).not.toHaveBeenCalled();
  });

  it('does nothing in a browser or an older app', async () => {
    has = false;
    const { followGame } = await open();
    change(game('runner'));
    expect(followGame()).toBeUndefined();
    vi.advanceTimersByTime(5000);
    for (const fn of Object.values(Live)) expect(fn).not.toHaveBeenCalled();
  });
});

describe('the Android app', () => {
  it('shares a notification with the location plugin, so their numbers have to match', () => {
    const service = readFileSync('node_modules/@capacitor-community/background-geolocation/android/src/main/java/com/equimaps/capacitor_background_geolocation/BackgroundGeolocationService.java', 'utf8');
    const ours = readFileSync('android/app/src/main/java/app/skiddadle/LivePlugin.java', 'utf8');
    const number = /NOTIFICATION_ID = (\d+)/.exec(service)?.[1];
    expect(number).toBeTruthy();
    expect(/SLOT = (\d+)/.exec(ours)?.[1]).toBe(number);
  });
});
