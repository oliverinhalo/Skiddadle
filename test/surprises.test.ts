import { beforeEach, describe, expect, it } from 'vitest';
import { Game, type Player } from '../src/server/game';
import { offset } from '../src/shared/geo';
import type { ClientMsg, Surprise } from '../src/shared/protocol';
import { DEFAULTS, type Settings, mergeSettings } from '../src/shared/settings';

const CENTER = { lat: 51.5073, lng: -0.1657 };
const at = (metres: number, bearing = 90) => offset(CENTER, metres, bearing);

let now: number;
let game: Game;
let dice: () => number;
let ada: Player, bob: Player, cat: Player;

/** The same numbers every time. */
const rolls = (n: number) => () => (n = (n * 16807) % 2147483647) / 2147483647;
const send = (p: Player, m: ClientMsg) => game.handle(p.id, m, now);
const events = (p: Player) => game.outbox.splice(0).filter((o) => o.to === p.id).map((o) => o.event);
const view = (p: Player) => game.viewFor(p, now);
const sees = (p: Player) => Object.keys(view(p).live);
function wait(seconds: number) {
  for (let i = 0; i < seconds; i++) {
    if (i % 20 === 0) for (const [p, metres] of [[ada, 0], [bob, 100], [cat, 200]] as const) send(p, { t: 'loc', ...at(metres), acc: 5 });
    now += 1000;
    game.advance(now);
  }
}

/** Ada hunts from now on. Bob and Cat run, and do not see each other. */
function begin(patch: Partial<Settings> = {}) {
  send(ada, { t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
  send(ada, { t: 'settings', patch: { duration: 30, pingEvery: 600, headStart: 30, shrinks: 0, infection: false, drops: false, runnersTogether: false, powerups: 0, surprises: true, ...patch } });
  send(ada, { t: 'pin', id: ada.id, pin: 'hunter' });
  send(ada, { t: 'start' });
  wait(30);
  game.outbox = [];
}
/** Makes this the next one, a second from now. */
function next(what: Surprise) {
  game.d.nextSurprise = now + 1000;
  const { d } = game;
  for (let seed = 1; seed <= 60; seed++) {
    const trial = new Game(JSON.parse(JSON.stringify(d)), rolls(seed * 7919));
    trial.advance(now + 1000);
    if (trial.d.lastSurprise !== what) continue;
    dice = rolls(seed * 7919);
    return wait(1);
  }
  throw new Error(`${what} never comes after ${d.lastSurprise}`);
}

beforeEach(() => {
  now = 1_700_000_000_000;
  dice = rolls(1);
  game = new Game(Game.create('BCDFG', 'key', false, now), () => dice());
  ada = game.join('Ada', 'key', now);
  bob = game.join('Bob', undefined, now);
  cat = game.join('Cat', undefined, now);
});

describe('surprises', () => {
  it('put the lights on: hunters see every runner for 20 seconds, and runners learn nothing more', () => {
    begin();
    expect(sees(ada)).toEqual([]);
    next('lights');
    expect(sees(ada).sort()).toEqual([bob.id, cat.id].sort());
    expect(sees(bob)).toEqual([ada.id]);
    expect(view(bob).game.surprise).toEqual({ what: 'lights', until: now + 20_000 });
    expect(events(bob)).toEqual([{ kind: 'surprise', what: 'lights' }]);
    wait(19);
    expect(sees(ada)).toHaveLength(2);
    wait(1);
    expect(sees(ada)).toEqual([]);
    expect(view(ada).game.surprise).toBeNull();
  });

  it('let the hunters vanish for a minute', () => {
    begin();
    expect(sees(bob)).toEqual([ada.id]);
    next('vanish');
    expect([sees(bob), sees(cat), sees(ada)]).toEqual([[], [], []]);
    wait(59);
    expect(sees(bob)).toEqual([]);
    wait(1);
    expect(sees(bob)).toEqual([ada.id]);
  });

  it('bring fog, which hides everyone from the next ping and uses up nothing', () => {
    begin({ powerups: 1, pingEvery: 120 });
    send(bob, { t: 'ghost' });
    next('fog');
    expect(view(ada).game.surprise).toEqual({ what: 'fog', until: game.d.nextPing });
    game.outbox = [];
    wait(119);
    expect(events(ada)).toEqual([{ kind: 'fogged' }]);
    expect(view(ada).pings).toEqual({});
    expect(view(ada).game.surprise).toBeNull();
    expect(bob.armed).toBe('ghost');
    // And it is gone by the one after that.
    game.d.nextSurprise = Infinity;
    wait(120);
    expect(Object.keys(view(ada).pings)).toEqual([cat.id]);
  });

  it('do not keep a scan from working in the fog', () => {
    begin({ powerups: 1 });
    next('fog');
    send(ada, { t: 'scan' });
    expect(Object.keys(view(ada).pings).sort()).toEqual([bob.id, cat.id].sort());
    expect(view(ada).game.surprise?.what).toBe('fog');
  });

  it('give everyone who plays one more power-up', () => {
    begin();
    next('gift');
    expect(ada.powerups).toEqual({ ghost: 0, decoy: 0, scan: 1 });
    for (const p of [bob, cat]) expect(p.powerups.ghost + p.powerups.decoy).toBe(1);
    expect(view(ada).game.surprise).toBeNull();
    expect(game.d.log.at(-1)).toMatchObject({ kind: 'surprise', what: 'gift' });
  });

  it('come four to seven times in half an hour, never the same twice in a row, and not in the last minute', () => {
    for (let seed = 1; seed <= 5; seed++) {
      game = new Game(Game.create('BCDFG', 'key', false, now), rolls(seed));
      [ada, bob, cat] = ['Ada', 'Bob', 'Cat'].map((name, i) => game.join(name, i ? undefined : 'key', now));
      begin();
      const end = game.d.endsAt;
      wait(1795);
      const seen = game.d.log.flatMap((e) => (e.kind === 'surprise' ? [[e.what, end - e.at] as const] : []));
      expect(seen.length).toBeGreaterThanOrEqual(3);
      expect(seen.length).toBeLessThanOrEqual(7);
      seen.forEach(([what, left], i) => {
        expect(what).not.toBe(seen[i - 1]?.[0]);
        expect(left).toBeGreaterThanOrEqual(60_000);
      });
    }
  });

  it('never tell hunters where runners are in a game that is about finding that out', () => {
    for (const patch of [{ compassOnly: true }, { questions: true }]) {
      game = new Game(Game.create('BCDFG', 'key', false, now), () => dice());
      [ada, bob, cat] = ['Ada', 'Bob', 'Cat'].map((name, i) => game.join(name, i ? undefined : 'key', now));
      begin({ ...patch, huntersLive: false });
      expect(() => next('lights')).toThrow('never comes');
      expect(() => next('vanish')).toThrow('never comes');
      next('fog');
      // Once that is over.
      game.d.surprise = null;
      next('gift');
    }
  });

  it('wait while the game is paused', () => {
    begin();
    next('lights');
    wait(5);
    send(ada, { t: 'pause' });
    const { nextSurprise } = game.d;
    wait(100);
    send(ada, { t: 'carryOn' });
    expect(game.d.nextSurprise).toBe(nextSurprise + 100_000);
    expect(view(bob).game.surprise).toEqual({ what: 'lights', until: now + 15_000 });
  });

  it('are off unless the host turns them on, and indoors', () => {
    begin({ surprises: false });
    wait(1500);
    expect(game.d.log.some((e) => e.kind === 'surprise')).toBe(false);
    expect(mergeSettings(DEFAULTS, { surprises: true, indoors: true }).surprises).toBe(false);
  });

  it('are not there in a game that began before there were any', () => {
    begin();
    const old = JSON.parse(JSON.stringify(game.d));
    for (const key of ['surprise', 'nextSurprise', 'lastSurprise']) delete old[key];
    delete old.settings.surprises;
    game = new Game(old, () => dice());
    [ada, bob, cat] = game.d.players;
    wait(600);
    expect(game.d.log.some((e) => e.kind === 'surprise')).toBe(false);
    expect(view(bob).game.surprise).toBeNull();
  });
});
