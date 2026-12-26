import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GameData } from '../src/server/game';
import { type LatLng, offset } from '../src/shared/geo';
import type { Replay } from '../src/shared/protocol';
import type { Settings } from '../src/shared/settings';
import { Room, type Socket } from './room';

const CENTER = { lat: 51.5073, lng: -0.1657 };
let room: Room;
let phones: Socket[];
let spots: LatLng[];

beforeEach(() => void vi.useFakeTimers({ now: 1_700_000_000_000 }));
afterEach(() => void vi.useRealTimers());

/** The first phone hosts and hunts. */
async function begin(players: number, patch: Partial<Settings> = {}) {
  room = await Room.open();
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
  for (const p of phones) await p.say({ t: 'replay' });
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
  expect(phones[0].count('pos')).toBeLessThan(10);
  // Nobody has moved, so there is nothing to say.
  const before = phones[1].count('pos');
  await sleep(30);
  expect(phones[1].count('pos') - before).toBeLessThanOrEqual(1);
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
