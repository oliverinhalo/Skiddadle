import { beforeEach, expect, it } from 'vitest';
import { Game, type Player } from '../src/server/game';
import { type LatLng, offset } from '../src/shared/geo';
import type { ClientMsg } from '../src/shared/protocol';
import { DEFAULTS, type Settings, mergeSettings } from '../src/shared/settings';

const CENTER = { lat: 51.5073, lng: -0.1657 };
const at = (metres: number, bearing = 90) => offset(CENTER, metres, bearing);

let now: number;
let game: Game;
let ada: Player, bob: Player, cat: Player;

const send = (p: Player, m: ClientMsg) => game.handle(p.id, m, now);
const events = (p: Player) => game.outbox.splice(0).filter((o) => o.to === p.id).map((o) => o.event);
const view = (p: Player) => game.viewFor(p, now);
const sees = (p: Player) => Object.keys(view(p).live);
/** Phones that stand still say so every 20 seconds. */
function wait(seconds: number, where: [Player, LatLng][] = []) {
  for (let i = 0; i < seconds; i++) {
    if (i % 20 === 0) for (const [p, spot] of where) send(p, { t: 'loc', ...spot, acc: 5 });
    now += 1000;
    game.advance(now);
  }
}

/** Ada hunts from the end of the head start, which is now. Bob and Cat run. */
function begin(patch: Partial<Settings> = {}) {
  send(ada, { t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
  send(ada, { t: 'settings', patch: { duration: 30, pingEvery: 1800, headStart: 30, shrinks: 0, infection: false, drops: false, linger: 3, ...patch } });
  send(ada, { t: 'pin', id: ada.id, pin: 'hunter' });
  send(ada, { t: 'start' });
  wait(30, [[ada, at(0)], [bob, at(100)], [cat, at(200)]]);
  game.outbox = [];
}

beforeEach(() => {
  now = 1_700_000_000_000;
  game = new Game(Game.create('BCDFG', 'key', false, now));
  ada = game.join('Ada', 'key', now);
  bob = game.join('Bob', undefined, now);
  cat = game.join('Cat', undefined, now);
});

it('warns a runner who stays in one place, then shows them live until they move on', () => {
  begin();
  const walk = (i: number): [Player, LatLng] => [cat, at(200 + i * 20)];
  for (let i = 0; i < 6; i++) wait(20, [[bob, at(100)], walk(i)]);
  expect(view(bob).you.lingers).toEqual({ lat: bob.stay!.lat, lng: bob.stay!.lng, until: game.d.hideUntil + 180_000 });
  expect(events(bob)).toEqual([{ kind: 'lingering' }]);
  expect(view(cat).you.lingers).toBeNull();
  // Only Bob knows, until it is too late.
  expect(sees(ada)).toEqual([]);
  // Pacing up and down is staying there.
  for (let i = 6; i < 9; i++) wait(20, [[bob, at(100 + (i % 2) * 25)], walk(i)]);
  expect(sees(ada)).toEqual([bob.id]);
  expect(view(ada).players.find((p) => p.id === bob.id)).toMatchObject({ exposed: true, lingers: true });
  expect(view(ada).players.find((p) => p.id === cat.id)).toMatchObject({ exposed: false });
  expect(events(ada)).toEqual([{ kind: 'exposed', id: bob.id, lingers: true }]);
  expect(game.d.log.map(({ kind }) => kind)).toContain('exposed');
  wait(1, [[bob, at(135)]]);
  expect(events(bob)).toEqual([{ kind: 'movedOn' }]);
  expect(sees(ada)).toEqual([]);
  expect(view(bob).you.lingers).toBeNull();
  // And it starts again from there.
  wait(100, [[bob, at(135)]]);
  expect(view(bob).you.lingers).toBeNull();
  wait(85, [[bob, at(135)]]);
  expect(sees(ada)).toEqual([bob.id]);
});

it('does nothing of the kind unless the host turns it on', () => {
  begin({ linger: 0 });
  wait(900, [[bob, at(100)]]);
  expect(sees(ada)).toEqual([]);
  expect(bob.stay).toBeNull();
});

it('does not count the head start, a pause, or time without signal', () => {
  begin({ linger: 2, headStart: 300 });
  expect(bob.stay).toBeNull();
  wait(270, [[bob, at(100)]]);
  expect(view(bob).you.lingers).toBeNull();
  wait(100, [[bob, at(100)]]);
  const left = () => view(bob).you.lingers!.until - now;
  const before = left();
  send(ada, { t: 'pause' });
  wait(200);
  send(ada, { t: 'carryOn' });
  expect(left()).toBe(before);
  // No word from here on. Half a minute is nothing unusual, so that counts.
  wait(200);
  expect(sees(ada)).toEqual([]);
  expect(bob.lingers).toBe(false);
  game.fresh.clear();
  wait(1, [[bob, at(100)]]);
  // Their phone has been counting, so it hears how much is left.
  expect(game.fresh.has(bob.id)).toBe(true);
  wait(25, [[bob, at(100)]]);
  expect(sees(ada)).toEqual([bob.id]);
});

it('ends with the time, a catch and the round', () => {
  begin({ linger: 2, duration: 5, rescue: true });
  wait(125, [[bob, at(100)], [cat, at(200)]]);
  expect(sees(ada).sort()).toEqual([bob.id, cat.id].sort());
  send(ada, { t: 'catch', tag: bob.tag });
  expect(bob.lingers).toBe(false);
  expect(bob.stay).toBeNull();
  expect(view(ada).players.find((p) => p.id === bob.id)).not.toHaveProperty('lingers');
  wait(180, [[cat, at(200)]]);
  expect(game.d.phase).toBe('ended');
  expect(cat.lingers).toBe(false);
  expect(view(cat).you.lingers).toBeNull();
});

it('is not for a house, where no phone has a place', () => {
  expect(mergeSettings({ ...DEFAULTS, linger: 5 }, { indoors: true }).linger).toBe(0);
  expect(mergeSettings({ ...DEFAULTS, indoors: true }, { linger: 5 }).linger).toBe(0);
  expect(mergeSettings(DEFAULTS, { linger: 99 }).linger).toBe(30);
});

it('goes on with a game that began before there was such a thing', () => {
  begin();
  const old = structuredClone(game.d) as unknown as { settings: Partial<Settings>; players: Partial<Player>[] };
  delete old.settings.linger;
  for (const p of old.players) {
    delete p.stay;
    delete p.lingers;
  }
  game = new Game(old as never);
  wait(600, [[game.d.players[1], at(100)]]);
  expect(game.d.settings.linger).toBe(0);
  expect(game.d.players[1]).toMatchObject({ stay: null, lingers: false });
});
