import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GameData } from '../src/server/game';
import { type LatLng, distance, offset } from '../src/shared/geo';
import type { Replay } from '../src/shared/protocol';
import type { Settings } from '../src/shared/settings';
import { SITE_NAME } from '../src/shared/vars';
import { Room, type Socket } from './room';

const CENTER = { lat: 51.5073, lng: -0.1657 };
let room: Room;
let phones: Socket[];
let spots: LatLng[];

beforeEach(() => void vi.useFakeTimers({ now: 1_700_000_000_000 }));
afterEach(() => void vi.useRealTimers());

/** The first phone hosts and hunts. */
async function begin(players: number, patch: Partial<Settings> = {}, env?: Record<string, unknown>) {
  room = await Room.open(false, env);
  phones = [];
  for (let i = 0; i < players; i++) phones.push(await room.phone({ t: 'join', name: `P${i}`, hostKey: i ? undefined : room.hostKey }));
  await vi.advanceTimersByTimeAsync(1000);
  spots = phones.map((_, i) => offset(CENTER, i * 5, i * 40));
  const [ada] = phones;
  await ada.say({ t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
  await ada.say({ t: 'pin', id: ada.id, pin: 'hunter' });
  await ada.say({ t: 'settings', patch: { infection: false, ...patch } });
  await ada.say({ t: 'start' });
}

/** Everyone wanders, and says where they are every two seconds, as the app does. */
async function walk(seconds: number) {
  for (let s = 0; s < seconds; s++) {
    for (const [i, p] of phones.entries()) {
      if ((s + i) % 2) continue;
      spots[i] = offset(spots[i], 2, (s * 7 + i * 31) % 360);
      await p.say({ t: 'loc', ...spots[i], acc: 5 });
    }
    await vi.advanceTimersByTimeAsync(1000);
  }
}
const sleep = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
const replay = (p: Socket) => p.got.findLast((m): m is { t: 'replay'; replay: Replay } => m.t === 'replay')!.replay;

it('counts how long a game ran, and tells the admin once the free plan is nearly used up', async () => {
  const counted: number[] = [];
  const mails: { to: string[]; text: string }[] = [];
  const net = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => (mails.push(JSON.parse(init!.body as string)), Response.json({})));
  const played = async (seconds: number) => counted.push(seconds) === 2;
  const ACCOUNTS = { getByName: () => ({ played, recordModes: async () => {} }) };
  await begin(2, { duration: 15, headStart: 30 }, { FREE_HOSTING: 'true', ACCOUNTS, ADMIN_EMAIL: 'boss@example.com', RESEND_API_KEY: 'test' });
  await walk(700);
  expect(counted).toEqual([300, 300]);
  await walk(300);
  await room.settled();
  expect(phones[0].state.game.phase).toBe('ended');
  expect(counted).toHaveLength(4);
  const all = counted.reduce((a, b) => a + b);
  expect(all).toBeGreaterThanOrEqual(925);
  expect(all).toBeLessThanOrEqual(935);
  expect(mails).toEqual([expect.objectContaining({ to: ['boss@example.com'], text: expect.stringContaining('more than 19 hours today') })]);
  // Nobody pays for a lobby that only waits.
  await sleep(600);
  expect(counted).toHaveLength(4);
  net.mockRestore();
});

it('plays a big game on a small part of the free plan', async () => {
  await begin(25);
  const [ada] = phones;
  await walk(1000);
  await ada.say({ t: 'pause' });
  await walk(60);
  await ada.say({ t: 'carryOn' });
  await walk(930);
  const { phase, startedAt, endedAt } = ada.state.game;
  expect(phase).toBe('ended');
  await ada.say({ t: 'replay' });
  const { read } = room.rows;
  for (const p of phones) await p.say({ t: 'replay' });
  expect(room.rows.read, 'the replay was made again for every phone').toBe(read);
  await ada.say({ t: 'again' });
  await sleep(1);
  // Out of 100,000 written and 5,000,000 read in a day.
  expect(room.rows.written).toBeLessThan(1500);
  expect(room.rows.read).toBeLessThan(10_000);

  const { tracks } = replay(phones[24]);
  expect(Object.keys(tracks)).toHaveLength(25);
  for (const track of Object.values(tracks)) {
    expect(track[0][0] - startedAt).toBeLessThan(10_000);
    expect(endedAt - track.at(-1)![0]).toBeLessThan(10_000);
    for (let i = 1; i < track.length; i++) expect(track[i][0] - track[i - 1][0]).toBeLessThan(12_000);
  }
}, 30_000);

it('answers whoever made a change at once, so quick taps all count', async () => {
  await begin(3);
  const [ada, bob] = phones;
  await ada.say({ t: 'end' });
  await ada.say({ t: 'again' });
  await sleep(1);
  // Each tap goes one step on from what the screen shows, which is what the server last said.
  const from = ada.state.game.settings.pingEvery;
  const states = bob.count('state');
  for (let i = 0; i < 6; i++) {
    await ada.say({ t: 'settings', patch: { pingEvery: ada.state.game.settings.pingEvery + 10 } });
    await vi.advanceTimersByTimeAsync(50);
  }
  expect(ada.state.game.settings.pingEvery).toBe(from + 60);
  await sleep(1);
  expect(bob.state.game.settings.pingEvery).toBe(from + 60);
  expect(bob.count('state') - states).toBeLessThanOrEqual(3);
});

it('does not let one person tapping fast swamp everyone else', async () => {
  await begin(3);
  await sleep(5);
  const eve = await room.phone({ t: 'join', name: 'Eve' });
  await sleep(1);
  const states = phones[1].count('state');
  const { written } = room.rows;
  for (let i = 0; i < 250; i++) {
    await eve.say({ t: 'gps', gps: i % 2 ? 'ok' : 'denied' });
    await vi.advanceTimersByTimeAsync(40);
  }
  expect(phones[1].count('state') - states).toBeLessThanOrEqual(51);
  expect(room.rows.written - written).toBeLessThanOrEqual(15);
  await sleep(1);
  expect(phones[1].state.players.find((p) => p.name === 'Eve')!.gps).toBe('ok');
});

it('leaves a hunter\'s phone alone while there is nobody to see', async () => {
  await begin(5, { headStart: 0, pingEvery: 60 });
  await walk(120);
  expect(phones[1].count('pos')).toBeGreaterThan(100);
  expect(phones[0].count('pos')).toBe(0);
  // Nobody has moved, so there is nothing to say.
  const before = phones[1].count('pos');
  await sleep(30);
  expect(phones[1].count('pos') - before).toBeLessThanOrEqual(1);
});

it('gives hunters no sign that a runner has done something only runners may know', async () => {
  await begin(5, { headStart: 0, hunters: 2, pingEvery: 300, drops: false, powerups: 2 });
  await sleep(1);
  const [ada, eve, ...runners] = [...phones].sort((a, b) => Number(b.state.you.role === 'hunter') - Number(a.state.you.role === 'hunter'));
  const [bob, cat, dan] = runners;
  const at = (p: Socket, spot: LatLng) => p.say({ t: 'loc', ...spot, acc: 5 });
  await walk(5);
  await sleep(1);
  const [forAda, forEve] = [ada.got.length, eve.got.length];

  await bob.say({ t: 'ghost' });
  await cat.say({ t: 'mark', at: offset(CENTER, 50, 90) });
  await dan.say({ t: 'decoy', at: offset(CENTER, 80, 10) });
  // Out of the zone for a moment, though not for long enough to be shown.
  await at(cat, offset(CENTER, 600, 0));
  await sleep(2);
  expect(cat.state.you.outsideSince).not.toBeNull();
  await at(cat, offset(CENTER, 100, 0));
  await sleep(2);
  expect(cat.state.you.outsideSince).toBeNull();
  expect([bob.state.you.armed, dan.state.you.armed]).toEqual(['ghost', 'decoy']);
  expect(Object.keys(dan.state.marks)).toEqual([cat.id]);
  expect([ada.got.length - forAda, eve.got.length - forEve]).toEqual([0, 0]);

  // Another hunter who moves shows up at the next tick, and not sooner because a runner did something.
  await vi.advanceTimersByTimeAsync(300);
  await at(eve, offset(CENTER, 30, 0));
  await cat.say({ t: 'mark', at: null });
  await vi.advanceTimersByTimeAsync(300);
  expect(dan.state.marks).toEqual({});
  expect(ada.got.length - forAda).toBe(0);
  await sleep(1);
  expect(ada.got.slice(forAda)).toMatchObject([{ t: 'pos', live: { [eve.id]: [expect.any(Number), expect.any(Number), 5] } }]);
  expect(eve.got.length - forEve).toBe(0);
});

it('gives whoever is back everything at once, and then only what is new', async () => {
  await begin(4, { headStart: 0, hunters: 1, pingEvery: 300, drops: false });
  await walk(5);
  await sleep(1);
  const [ada, bob, cat] = phones;
  const { token } = bob.got.find((m) => m.t === 'welcome')!;
  const kinds = (p: Socket) => p.got.map((m) => m.t);
  // The old line never closed, as happens when a signal just goes.
  const back = await room.phone({ t: 'resume', token });
  await vi.advanceTimersByTimeAsync(250);
  expect(kinds(back)).toEqual(['welcome', 'lines', 'state']);
  expect(Object.keys(back.state.live).sort()).toEqual([ada.id, cat.id, phones[3].id].sort());
  await sleep(10);
  expect(kinds(back)).toEqual(['welcome', 'lines', 'state']);
  await cat.say({ t: 'loc', ...offset(CENTER, 60, 200), acc: 5 });
  await sleep(1);
  expect(kinds(back)).toEqual(['welcome', 'lines', 'state', 'pos']);
});

it('sleeps through a game everybody has walked away from, and is right when somebody is back', async () => {
  await begin(3, { headStart: 0, duration: 30, pingEvery: 60 });
  await walk(30);
  const { token } = phones[1].got.find((m) => m.t === 'welcome')!;
  const at = spots[1];
  for (const p of phones) await p.hangUp();
  await sleep(120);
  const { written } = room.rows;
  const { alarms } = room;
  await sleep(600);
  expect(room.rows.written - written).toBeLessThanOrEqual(2);
  expect(room.alarms - alarms).toBeLessThanOrEqual(1);

  // Cloudflare takes an idle object out of memory.
  await room.wake();
  const bob = await room.phone({ t: 'resume', token });
  await sleep(1);
  expect(bob.state.game.phase).toBe('active');
  expect(bob.state.game.nextPing).toBeGreaterThan(Date.now());
  expect(bob.state.you.lastPing).toMatchObject({ lat: expect.closeTo(at.lat, 5) });
  const pings = () => bob.got.filter((m) => m.t === 'event' && m.e.kind === 'pinged').length;
  const before = pings();
  await sleep(60);
  expect(pings()).toBe(before + 1);

  await bob.hangUp();
  await sleep(1200);
  expect(room.object.info()?.phase).toBe('ended');
});

it('carries on after an update, with the routes a version before kept another way', async () => {
  await begin(3, { headStart: 0 });
  await walk(60);
  const { startedAt } = phones[0].state.game;
  await sleep(10);
  const rows = room.db.prepare('SELECT steps FROM trail').all() as { steps: string }[];
  room.db.exec('DROP TABLE trail; CREATE TABLE track (player TEXT, at INTEGER, lat REAL, lng REAL)');
  for (const { steps } of rows) {
    for (const [id, at, lat, lng] of JSON.parse(steps)) room.db.prepare('INSERT INTO track VALUES (?, ?, ?, ?)').run(id, startedAt + at, lat, lng);
  }
  await room.wake();
  await walk(60);
  await phones[0].say({ t: 'end' });
  await phones[0].say({ t: 'replay' });
  const { tracks } = replay(phones[0]);
  for (const p of phones) {
    const times = tracks[p.id].map(([at]) => Math.round((at - startedAt) / 1000));
    expect(times[0]).toBeLessThan(3);
    expect(times.at(-1)).toBeGreaterThan(120);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times.length).toBeGreaterThan(18);
  }
});

it('tells whoever has the code whose game it is and how far it has got, and nothing else', async () => {
  await begin(3, { headStart: 0 });
  const [ada] = phones;
  await sleep(180);
  expect(room.object.info()).toEqual({ phase: 'active', practice: false, indoors: false, host: ada.state.players.find((p) => p.id === ada.state.game.hostId)!.name, players: 3, full: false, ago: expect.closeTo(180_000, -4), meetAt: 0 });
  await ada.say({ t: 'end' });
  expect(room.object.info()).toMatchObject({ phase: 'ended', players: 3 });
  await ada.say({ t: 'again' });
  expect(room.object.info()).toMatchObject({ phase: 'lobby', players: 3, ago: 0 });
});

it('hands a lobby on while it sleeps, and forgets a finished game', async () => {
  await begin(2, { headStart: 0 });
  const [ada, bob] = phones;
  await ada.say({ t: 'end' });
  await ada.say({ t: 'again' });
  await ada.hangUp();
  await sleep(2);
  await room.wake();
  await sleep(100);
  expect(bob.state.you.host).toBe(true);

  await room.phone({ t: 'join', name: 'Cat' });
  await bob.say({ t: 'start' });
  await sleep(5);
  await bob.say({ t: 'end' });
  await sleep(5 * 3600);
  expect((room.kv.get('game') as GameData).phase).toBe('ended');
  await sleep(3700);
  expect(room.kv.size).toBe(0);
  expect(room.object.info()).toBeNull();
});

it('keeps a planned game while everyone is away, and puts it in their calendar', async () => {
  await begin(3);
  const [ada] = phones;
  await ada.say({ t: 'end' });
  await ada.say({ t: 'again' });
  const at = Date.now() + 10 * 24 * 3600_000;
  expect(room.object.calendar('https://example.com')).toBeNull();
  await ada.say({ t: 'meet', at });
  await sleep(2);
  const file = room.object.calendar('https://example.com')!;
  for (const line of file.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  const stamp = (at: number) => new Date(at).toISOString().replace(/[-:]|\.\d+/g, '');
  const { duration, headStart } = ada.state.game.settings;
  const whole = file.replace(/\r\n /g, '');
  for (const line of [`DTSTART:${stamp(at)}`, `DTEND:${stamp(at + duration * 60_000 + headStart * 1000)}`, `SUMMARY:${SITE_NAME} with P0`, 'URL:https://example.com/BCDFG']) {
    expect(whole.split('\r\n')).toContain(line);
  }
  expect(whole).toContain('DESCRIPTION:The code is BCDFG. Open this to join: https://example.com/BCDFG');

  const { token } = ada.last('welcome')!;
  for (const p of phones) await p.hangUp();
  const { alarms } = room;
  await sleep(5 * 24 * 3600);
  expect(room.alarms - alarms).toBeLessThanOrEqual(2);
  expect(room.object.info()).toMatchObject({ phase: 'lobby', players: 3, meetAt: at });
  await room.wake();
  const back = await room.phone({ t: 'resume', token });
  expect(back.state.you.host).toBe(true);
  await back.hangUp();
  await sleep((at + 24 * 3600_000 - Date.now()) / 1000 - 60);
  expect(room.object.info()).not.toBeNull();
  await sleep(120);
  expect(room.object.info()).toBeNull();
});

const talks = (p: Socket) => p.got.filter((m) => m.t === 'talk').map(({ id, n, to, on }) => ({ who: phones.findIndex((q) => q.id === id), n, to, on }));
const heard = (p: Socket) => p.heard.splice(0).map((f) => [...f]);

it('passes sound to the talker\'s own side, live, and to nobody else', async () => {
  // 0 hunts, 1 to 3 run, and Eve only has the code.
  await begin(4, { headStart: 0 });
  await walk(5);
  const eve = await room.phone({ t: 'join', name: 'Eve' });
  const [ada, bob, cat, dan] = phones;
  const { written } = room.rows;
  const states = cat.count('state');
  await bob.say({ t: 'talk', to: 'team', on: true });
  await bob.sound(1, 2, 3, 4, 5, 250);
  expect(heard(cat)).toEqual([[0, 1, 2, 3, 4, 5, 250]]);
  expect(heard(dan)).toEqual([[0, 1, 2, 3, 4, 5, 250]]);
  for (const p of [ada, bob, eve]) expect([heard(p), talks(p)]).toEqual([[], []]);
  expect(talks(cat)).toEqual([{ who: 1, n: 0, to: 'team', on: true }]);

  // Two at once can be told apart, and a number is used again once it is free.
  await cat.say({ t: 'talk', to: 'team', on: true });
  await cat.sound(9, 9, 9, 9, 9);
  expect(heard(dan)).toEqual([[1, 9, 9, 9, 9, 9]]);
  await bob.say({ t: 'talk', to: 'team', on: false });
  await bob.sound(1, 2, 3, 4, 5);
  expect(heard(dan)).toEqual([]);
  expect(talks(dan).at(-1)).toEqual({ who: 1, n: 0, to: 'team', on: false });
  await ada.say({ t: 'talk', to: 'all', on: true });
  await ada.sound(7, 7, 7, 7, 7);
  for (const p of [bob, cat, dan, eve]) expect(heard(p).at(-1)).toEqual([0, 7, 7, 7, 7, 7]);

  // Live and gone: nothing was written down, and nobody was sent a full state for it.
  expect(room.rows.written).toBe(written);
  expect(cat.count('state')).toBe(states);
  await sleep(11);
  expect(JSON.stringify([...room.kv])).not.toMatch(/talk|sound/);
});

it('stops both ways the moment somebody is caught in the middle of a sentence', async () => {
  await begin(4, { headStart: 0, infection: true });
  await walk(3);
  const [ada, bob, cat, dan] = phones;
  await bob.say({ t: 'talk', to: 'team', on: true });
  await cat.say({ t: 'talk', to: 'team', on: true });
  await bob.sound(1, 1, 1, 1, 1);
  for (const p of phones) heard(p);
  await ada.say({ t: 'catch', tag: bob.state.you.tag });

  // What Bob was telling the runners does not carry on to the hunters, or to the runners.
  await bob.sound(2, 2, 2, 2, 2);
  for (const p of [ada, cat, dan]) expect(heard(p)).toEqual([]);
  expect(talks(bob).at(-1)).toMatchObject({ who: 1, on: false });
  expect(talks(ada)).toEqual([]);
  // And Bob, now a hunter, no longer hears Cat.
  await cat.sound(3, 3, 3, 3, 3);
  expect(heard(bob)).toEqual([]);
  expect(heard(dan)).toEqual([[1, 3, 3, 3, 3, 3]]);
  expect(talks(bob).filter((t) => t.who === 2).map((t) => t.on)).toEqual([true, false]);
});

it('lets people talk to everyone only with the host\'s say, in any phase, and ends it when that goes', async () => {
  await begin(3, { headStart: 0 });
  const [ada, bob, cat] = phones;
  await ada.say({ t: 'end' });
  await sleep(1);
  const refused = (p: Socket) => p.got.findLast((m) => m.t === 'error')?.msg;
  await bob.say({ t: 'talk', to: 'team', on: true });
  expect(refused(bob)).toMatch(/once the game starts/);
  await bob.say({ t: 'talk', to: 'all', on: true });
  expect(refused(bob)).toMatch(/Ask the host/);
  await bob.sound(1, 1, 1, 1, 1);
  expect(heard(cat)).toEqual([]);

  await ada.say({ t: 'grant', id: bob.id, ok: true });
  await bob.say({ t: 'talk', to: 'all', on: true });
  await bob.sound(1, 1, 1, 1, 1);
  expect(heard(cat)).toHaveLength(1);
  await ada.say({ t: 'grant', id: bob.id, ok: false });
  await bob.sound(1, 1, 1, 1, 1);
  expect(heard(cat)).toEqual([]);
  expect(talks(cat).at(-1)).toMatchObject({ who: 1, on: false });
  expect(talks(bob).at(-1)).toMatchObject({ who: 1, on: false });
});

it('ends a talk after a minute, at the end of a round, and when the talker is gone', async () => {
  await begin(4, { headStart: 0 });
  await walk(3);
  const [ada, bob, cat, dan] = phones;
  const last = () => talks(dan).at(-1);
  await bob.say({ t: 'talk', to: 'team', on: true });
  await sleep(59);
  expect(last()).toMatchObject({ who: 1, on: true });
  await sleep(1);
  expect(last()).toMatchObject({ who: 1, on: false });
  expect(talks(bob).at(-1)).toMatchObject({ who: 1, on: false });

  await cat.say({ t: 'talk', to: 'team', on: true });
  expect(last()).toMatchObject({ who: 2, on: true });
  await cat.hangUp();
  expect(last()).toMatchObject({ who: 2, on: false });

  await bob.say({ t: 'talk', to: 'team', on: true });
  await ada.say({ t: 'end' });
  expect(last()).toMatchObject({ who: 1, on: false });
});

it('never leaves anyone thinking they are talking when nobody can hear', async () => {
  await begin(3, { headStart: 0 });
  await walk(3);
  const [ada, bob, cat] = phones;
  /** Presses the button, and says what came of it. */
  const press = async (p: Socket, to: 'team' | 'all', listener: Socket) => {
    p.got = p.got.filter((m) => m.t === 'state');
    listener.heard = [];
    await p.say({ t: 'talk', to, on: true });
    const told = talks(p).some((t) => t.who === phones.indexOf(p) && !t.on);
    const why = p.got.find((m) => m.t === 'error')?.msg;
    await p.sound(1, 2, 3, 4, 5);
    return { heard: heard(listener).length === 1, told, why };
  };
  const works = { heard: true, told: false, why: undefined };
  expect(await press(bob, 'team', cat)).toEqual(works);
  expect(await press(ada, 'all', cat)).toEqual(works);
  expect(await press(bob, 'all', cat)).toEqual({ heard: false, told: true, why: expect.stringMatching(/Ask the host/) });
  expect(await press(bob, 'nobody' as 'all', cat)).toEqual({ heard: false, told: true, why: expect.any(String) });

  // Clicking away at it uses up the allowance, and then every press is still answered.
  await sleep(10);
  const all = [];
  for (let i = 0; i < 25; i++) all.push(await press(bob, 'team', cat));
  expect(all.every((r) => r.heard !== r.told)).toBe(true);
  expect(all[0]).toEqual(works);
  expect(all.at(-1)).toEqual({ heard: false, told: true, why: expect.stringMatching(/Wait a moment/) });
  await sleep(2);
  expect(await press(bob, 'team', cat)).toEqual(works);

  await ada.say({ t: 'end' });
  expect(await press(bob, 'team', cat)).toEqual({ heard: false, told: true, why: expect.stringMatching(/once the game starts/) });
});

it('drops sound that is too big, too small, too fast, or meant for a phone that cannot keep up', async () => {
  await begin(3, { headStart: 0 });
  await walk(3);
  const [, bob, cat] = phones;
  await bob.say({ t: 'talk', to: 'team', on: true });
  await bob.sound(1, 2, 3, 4);
  await bob.sound(...Array(1401).fill(1));
  expect(heard(cat)).toEqual([]);
  await bob.sound(...Array(1400).fill(1));
  expect(heard(cat)[0]).toHaveLength(1401);
  cat.bufferedAmount = 100_000;
  await bob.sound(1, 2, 3, 4, 5);
  expect(heard(cat)).toEqual([]);
  cat.bufferedAmount = 0;

  await sleep(10);
  for (let i = 0; i < 200; i++) await bob.sound(1, 2, 3, 4, 5);
  expect(heard(cat).length).toBeLessThanOrEqual(40);
  // The usual pace gets through whole.
  await sleep(10);
  for (let i = 0; i < 100; i++) {
    await bob.sound(1, 2, 3, 4, 5);
    await vi.advanceTimersByTimeAsync(160);
  }
  expect(heard(cat)).toHaveLength(100);
  expect(bob.readyState).toBe(WebSocket.OPEN);
});

it('gives lines back to whoever returns, and only theirs', async () => {
  await begin(3, { headStart: 0 });
  await walk(3);
  const [ada, bob, cat] = phones;
  const lines = (p: Socket) => p.got.filter((m) => m.t === 'lines').map((m) => m.lines.map((l) => l.text));
  expect(lines(cat)).toEqual([[]]);
  const { written } = room.rows;
  await bob.say({ t: 'text', to: 'team', text: 'under the bridge' });
  await ada.say({ t: 'text', to: 'all', text: 'ten minutes left' });
  await sleep(1);
  expect(lines(cat)).toEqual([[], ['under the bridge'], ['ten minutes left']]);
  expect(lines(ada)).toEqual([[], ['ten minutes left']]);
  expect(room.rows.written - written).toBeLessThanOrEqual(2);
  await sleep(11);

  await room.wake();
  const back = async (p: Socket) => {
    const { token } = p.got.find((m) => m.t === 'welcome')!;
    return lines(await room.phone({ t: 'resume', token }));
  };
  expect(await back(bob)).toEqual([['under the bridge', 'ten minutes left']]);
  expect(await back(ada)).toEqual([['ten minutes left']]);
  expect(lines(await room.phone({ t: 'join', name: 'Eve' }))).toEqual([['ten minutes left']]);
});

it('tells runners how an objective is going without a flood', async () => {
  await begin(10, { headStart: 0, hunters: 1, objectives: 3 });
  await sleep(1);
  const [ada, bob] = phones;
  const { open } = bob.state.game.objectives!;
  const [spot] = open;
  // Objectives open anywhere, so the others keep clear of them, or they would take one too.
  const clear = [...Array(36).keys()].map((i) => offset(CENTER, 200, i * 10)).find((c) => open.every((o) => distance(c, o) > 100))!;
  spots = phones.map((_, i) => offset(clear, i * 2, i * 40));
  await walk(2);
  expect(bob.state.game.objectives!.open.map((o) => o.held)).toEqual([0, 0, 0]);
  const counts = () => [ada.count('state'), bob.count('state')];
  const [forAda, forBob] = counts();
  for (let s = 0; s < 14; s++) {
    if (s % 2 === 0) await bob.say({ t: 'loc', lat: spot.lat, lng: spot.lng, acc: 5 });
    await sleep(1);
  }
  const [ada2, bob2] = counts();
  expect(ada2 - forAda).toBe(0);
  expect(bob2 - forBob).toBe(4);
  expect(bob.state.game.objectives!.open[0].held).toBeGreaterThan(0.5);
  // Taking it is news for everyone, once.
  await sleep(2);
  expect(counts()).toEqual([ada2 + 1, bob2 + 1]);
  expect(ada.state.game.objectives!.taken).toBe(1);
});

it('sends hunters nothing at all while a runner is being set free', async () => {
  await begin(4, { headStart: 0, hunters: 1, rescue: true });
  await sleep(1);
  const [ada, bob, cat, dan] = phones;
  const [place, far] = [offset(CENTER, 100, 0), offset(CENTER, 400, 180)];
  const at = (p: Socket, spot: LatLng) => p.say({ t: 'loc', ...spot, acc: 5 });
  for (const [p, spot] of [[ada, place], [bob, place], [cat, far], [dan, far]] as const) await at(p, spot);
  await bob.say({ t: 'talk', to: 'team', on: true });
  await ada.say({ t: 'catch', tag: bob.state.you.tag });
  await sleep(1);

  // Still one of the runners, so still talking to them.
  await bob.sound(1, 2, 3, 4, 5);
  expect([heard(cat).length, heard(dan).length, heard(ada).length]).toEqual([1, 1, 0]);
  await cat.say({ t: 'talk', to: 'team', on: true });
  await cat.sound(1, 2, 3, 4, 5);
  expect([heard(bob).length, heard(ada).length]).toEqual([1, 0]);

  const got = () => phones.map((p) => p.got.length);
  const before = got();
  for (let s = 0; s < 9; s++) {
    await at(cat, place);
    await sleep(1);
  }
  const more = got().map((n, i) => n - before[i]);
  expect(more[0]).toBe(0);
  expect(bob.state.game.waiting).toMatchObject([{ id: bob.id, held: expect.closeTo(0.8, 1) }]);
  expect(ada.state.game.waiting).toMatchObject([{ id: bob.id, held: 0 }]);
  await at(cat, place);
  await sleep(2);
  const news = (p: Socket) => p.got.findLast((m) => m.t === 'event')?.e;
  expect(news(ada)).toEqual({ kind: 'freed', id: bob.id, by: null });
  expect(news(dan)).toEqual({ kind: 'freed', id: bob.id, by: cat.id });
  expect(bob.state.you.role).toBe('runner');

  await ada.say({ t: 'end' });
  await dan.say({ t: 'replay' });
  expect(replay(dan).freed).toMatchObject([{ id: bob.id, by: ada.id }]);
  const [{ at: from, until }] = replay(dan).freed;
  expect(until - from).toBeGreaterThanOrEqual(10_000);
  expect(from).toBeGreaterThanOrEqual(ada.state.game.startedAt);
});

it('carries on with someone waiting to be set free after the server restarts', async () => {
  await begin(3, { headStart: 0, hunters: 1, rescue: true });
  await sleep(1);
  const [ada, bob, cat] = phones;
  const place = offset(CENTER, 100, 0);
  await bob.say({ t: 'loc', ...place, acc: 5 });
  await ada.say({ t: 'catch', tag: bob.state.you.tag });
  await sleep(12);
  await room.wake();
  for (let s = 0; s < 11; s++) {
    await cat.say({ t: 'loc', ...place, acc: 5 });
    await sleep(1);
  }
  expect(bob.state.you.role).toBe('runner');
});

it('puts what a phone kept without signal into everyone\'s replay, also after the end', async () => {
  await begin(3, { headStart: 0, drops: false });
  await sleep(1);
  const hunter = phones.find((p) => p.state.you.role === 'hunter')!;
  const [bob, cat] = phones.filter((p) => p !== hunter);
  const here = (east: number) => offset(CENTER, east, 90);
  await bob.say({ t: 'loc', ...here(0), acc: 5 });
  await sleep(10);
  const from = Date.now();
  await sleep(30);
  const steps = [0, 1, 2, 3, 4].map((i): [number, number, number] => [from + i * 5000, here(i * 20).lat, here(i * 20).lng]);
  await bob.say({ t: 'trail', steps });
  expect(bob.last('kept')).toEqual({ t: 'kept', until: steps[4][0] });
  // Nobody hears of it while the game is on.
  expect(hunter.count('replay')).toBe(0);
  await phones[0].say({ t: 'end' });
  await sleep(1);
  await hunter.say({ t: 'replay' });
  const route = () => hunter.last('replay')!.replay.tracks[bob.id];
  expect(route().map(([at]) => at)).toEqual([...route().map(([at]) => at)].sort((a, b) => a - b));
  expect(route().filter(([at]) => at >= from).length).toBe(5);

  // Hers come when the game is over, and one of them for the second time.
  await cat.say({ t: 'trail', steps: [...steps, ...steps.slice(4)] });
  expect(hunter.last('route')).toMatchObject({ id: cat.id });
  expect(hunter.last('route')!.track.length).toBe(5);
  await cat.say({ t: 'trail', steps: 'nonsense' } as never);
  expect(hunter.count('route')).toBe(1);
  // The others have the rest already. Whoever asks now gets all of it.
  expect(hunter.count('replay')).toBe(1);
  await hunter.say({ t: 'replay' });
  expect(hunter.last('replay')!.replay.tracks[cat.id]).toEqual(hunter.last('route')!.track);
});

/** As a phone sends it that cannot keep a line open. */
const letter = (p: Socket, more: object = {}) => room.object.letter(p.last('welcome')!.token, more);

it('does what was done without signal once, however often it comes', async () => {
  await begin(3);
  const [, bob, cat] = phones;
  const text = (words: string, n: number) => ({ t: 'text', to: 'team', text: words, n }) as never;
  await bob.say(text('one', 11));
  await bob.say(text('two', 12));
  await sleep(50);
  // The answers never got there, so the phone sends them again by both ways, and something new after them.
  await bob.say(text('one', 11));
  await bob.say(text('two', 12));
  const answer = (await letter(bob, { sent: [text('two', 12), { t: 'text', to: 'team', text: 'three', n: 13, when: Date.now() - 40_000 }] }))!;
  await sleep(1);
  expect(bob.got.filter((m) => m.t === 'got').map((m) => m.n)).toEqual([11, 12, 11, 12]);
  expect(answer.got).toBe(13);
  expect(answer.lines.map((l) => l.text)).toEqual(['one', 'two', 'three']);
  expect(Math.round(answer.lines[2].late! / 1000)).toBe(40);
  const read = cat.got.flatMap((m) => (m.t === 'said' || m.t === 'lines' ? m.lines : [])).map((l) => l.text);
  expect(read).toEqual(['one', 'two', 'three']);

  // It is still known after an update of the server, and told to whoever comes back.
  await room.wake();
  const back = await room.phone({ t: 'resume', token: bob.last('welcome')!.token, since: answer.lines[1].id });
  expect(back.last('welcome')!.got).toBe(13);
  expect(back.last('lines')!.lines.map((l) => l.text)).toEqual(['three']);
  await back.say(text('three', 13));
  expect((await letter(bob))!.lines).toHaveLength(3);
});

it('plays on by letter with somebody whose line will not open', async () => {
  await begin(3, { headStart: 0, patchy: true });
  const [ada, bob] = phones;
  await walk(10);
  await bob.hangUp();
  await sleep(20);
  const spot = offset(CENTER, 120, 90);
  const now = Date.now();
  const steps = Array.from({ length: 4 }, (_, i) => [now - 20_000 + i * 5000, spot.lat, spot.lng]);
  const answer = (await letter(bob, { loc: { ...spot, acc: 5 }, steps, heard: [], sent: [{ t: 'ghost', n: 5 }, { t: 'text', to: 'all', text: 'Hi', n: 6 }] }))!;
  expect(answer).toMatchObject({ got: 6, state: { you: { id: bob.id, armed: 'ghost' }, game: { phase: 'active', settings: { patchy: true } } } });
  expect(answer.kept).toBe(steps.at(-1)![0]);
  // Nobody has let them talk to everyone, and that is said to them alone.
  expect(answer.problems).toHaveLength(1);
  expect(ada.count('error')).toBe(0);
  // They hear about it when the hunter does something, without a line of their own.
  await ada.say({ t: 'catch', tag: answer.state.you.tag! });
  expect((await letter(bob))!.state.you.role).toBe('out');
});

it.each([['the others are there', false], ['nobody else is there either', true]])('counts a catch from before time was up that comes by letter after it, when %s', async (_, alone) => {
  await begin(3, { headStart: 0, patchy: true, duration: 5 });
  const [ada, bob, cat] = phones;
  await walk(250);
  const caughtAt = Date.now();
  const tag = bob.state.you.tag!;
  for (const p of alone ? phones : [ada]) await p.hangUp();
  await sleep((cat.state.game.endsAt - Date.now()) / 1000 + 20);
  // The server can be updated at any time, also just then.
  await room.wake();
  const words = { t: 'catch', tag, n: 1, when: caughtAt } as never;
  const answer = (await letter(ada, { sent: [words] }))!;
  expect(answer).toMatchObject({ got: 1, problems: [], state: { game: { phase: 'active', awaits: [ada.id] } } });
  expect(answer.state.players.find((p) => p.id === bob.id)).toMatchObject({ role: 'out', caughtBy: ada.id });
  await sleep(10);
  expect((await letter(ada, { sent: [words] }))!.state.game).toMatchObject({ phase: 'ended', winner: 'runners' });
  expect((await letter(cat))!.state.players.find((p) => p.id === bob.id)!.caughtBy).toBe(ada.id);
});

it('answers no letter from somebody it does not know, and survives any', async () => {
  await begin(2);
  const [, bob] = phones;
  expect(await room.object.letter('', {})).toBeNull();
  expect(await room.object.letter('made-up', {})).toBeNull();
  for (const odd of [null, 'x', 7, [], { loc: 'x', steps: 'x', sent: 'x', heard: 'x', since: 'x' }, { loc: { lat: 'a' }, steps: [[1], null], sent: [null, 3, { t: 'nope' }, { t: 'text', n: 'x' }, { t: 'text', n: -1 }], heard: [[1, 2, 3]] }]) {
    expect((await letter(bob, odd as object))!.state.you.id).toBe(bob.id);
  }
  // Not a way to say more at once than a phone ever has to.
  const sent = Array.from({ length: 200 }, (_, i) => ({ t: 'text', to: 'all', text: `${i}`, n: i + 1 }));
  expect((await letter(bob, { sent }))!.got).toBeLessThanOrEqual(40);
  // Leaving is an answer in itself.
  expect(await letter(bob, { sent: [{ t: 'leave' }] })).toBeNull();
});

it('tells a phone on a poor line where people are less often, and never leaves it behind', async () => {
  await begin(3, { headStart: 0, runnersTogether: true });
  const [, bob, cat] = phones;
  await walk(5);
  const during = async (p: Socket, seconds: number) => {
    const before = p.count('pos');
    await walk(seconds);
    return p.count('pos') - before;
  };
  const well = await during(cat, 40);
  await cat.say({ t: 'line', weak: true });
  const poorly = await during(cat, 40);
  expect(well).toBeGreaterThan(30);
  expect(poorly).toBeGreaterThanOrEqual(9);
  expect(poorly).toBeLessThanOrEqual(12);
  // Everybody stands still. It still gets where they stopped.
  await sleep(8);
  const at = cat.last('pos')!.live[bob.id];
  expect(distance({ lat: at[0], lng: at[1] }, spots[1])).toBeLessThan(1);
  await cat.say({ t: 'line', weak: false });
  expect(await during(cat, 20)).toBeGreaterThan(15);
});
