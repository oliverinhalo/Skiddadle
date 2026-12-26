import { beforeEach, describe, expect, it } from 'vitest';
import { Game, type Player, Refused } from '../src/server/game';
import { type LatLng, distance, offset } from '../src/shared/geo';
import type { ClientMsg, GameEvent } from '../src/shared/protocol';
import { DEFAULTS, type Settings, huntersFor } from '../src/shared/settings';

const CENTER = { lat: 51.5073, lng: -0.1657 };
const at = (metres: number, bearing = 90) => offset(CENTER, metres, bearing);

/** Small deterministic generator, so role picks and circles repeat. */
function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

let now: number;
let game: Game;
let ada: Player, bob: Player, cat: Player;

const send = (p: Player, m: ClientMsg) => game.handle(p.id, m, now);
const go = (p: Player, to: LatLng, acc = 5) => send(p, { t: 'loc', ...to, acc });
const events = (p: Player) => game.outbox.filter((o) => o.to === p.id).map((o) => o.event);
const kinds = (p: Player) => events(p).map((e: GameEvent) => e.kind);
const view = (p: Player) => game.viewFor(p, now);
function wait(seconds: number) {
  for (let i = 0; i < seconds; i++) {
    now += 1000;
    game.advance(now);
  }
}

/** Ada hosts and hunts; Bob and Cat run. */
function begin(patch: Partial<Settings> = {}) {
  send(ada, { t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
  send(ada, {
    t: 'settings',
    patch: { duration: 10, pingEvery: 60, headStart: 30, shrinks: 0, infection: false, ...patch },
  });
  send(ada, { t: 'pin', id: ada.id, pin: 'hunter' });
  send(ada, { t: 'start' });
  go(ada, at(0));
  go(bob, at(100));
  go(cat, at(200));
}

beforeEach(() => {
  now = 1_700_000_000_000;
  game = new Game(Game.create('BCDFG', 'key', false, now), seeded(7));
  ada = game.join('Ada', 'key', now);
  bob = game.join('Bob', undefined, now);
  cat = game.join('Cat', undefined, now);
});

describe('lobby', () => {
  it('makes the first player host and keeps names unique', () => {
    expect(view(ada).you.host).toBe(true);
    expect(game.join(' bob ', undefined, now).name).toBe('bob 2');
    expect(game.join('\u0000  ', undefined, now).name).toBe('Player');
  });

  it('lets only the host change things', () => {
    expect(() => send(bob, { t: 'start' })).toThrow(Refused);
    expect(() => send(bob, { t: 'settings', patch: { duration: 5 } })).toThrow(Refused);
    expect(() => send(bob, { t: 'kick', id: cat.id })).toThrow(Refused);
  });

  it('will not start without a zone, or with one side empty', () => {
    expect(() => send(ada, { t: 'start' })).toThrow(/zone/);
    send(ada, { t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
    for (const p of [ada, bob, cat]) send(ada, { t: 'pin', id: p.id, pin: 'runner' });
    expect(() => send(ada, { t: 'start' })).toThrow(/hunter/);
    for (const p of [ada, bob, cat]) send(ada, { t: 'pin', id: p.id, pin: 'hunter' });
    expect(() => send(ada, { t: 'start' })).toThrow(/runner/);
  });

  it('picks the asked-for number of hunters but always leaves a runner', () => {
    send(ada, { t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
    send(ada, { t: 'settings', patch: { hunters: 20 } });
    send(ada, { t: 'start' });
    expect(game.d.players.filter((p) => p.role === 'hunter')).toHaveLength(2);
  });

  it('hands over when the host goes quiet', () => {
    game.setOnline(ada.id, false, now);
    now += 89_000;
    game.advance(now);
    expect(game.d.hostId).toBe(ada.id);
    now += 2000;
    game.advance(now);
    expect(game.d.hostId).toBe(bob.id);
  });

  it('is never left without a host', () => {
    for (const p of [bob, cat]) game.setOnline(p.id, false, now);
    send(ada, { t: 'leave' });
    game.setOnline(cat.id, true, now);
    expect(view(cat).you.host).toBe(true);
    expect(kinds(cat)).toContain('host');

    send(cat, { t: 'leave' });
    send(bob, { t: 'leave' });
    expect(view(game.join('Dan', undefined, now)).you.host).toBe(true);
  });

  it('gives the game back to whoever made it, if their first try at joining was cut off', () => {
    const again = game.join('Ada', 'key', now);
    expect(view(again).you.host).toBe(true);
    expect(view(ada).you.host).toBe(false);
  });

  it('keeps the same host when everybody drops out and comes back, in whatever order', () => {
    for (const p of [ada, bob, cat]) game.setOnline(p.id, false, now);
    for (const p of [cat, ada, bob]) game.setOnline(p.id, true, now + 2000);
    expect(view(ada).you.host).toBe(true);
    game.setOnline(ada.id, false, now);
    game.setOnline(bob.id, false, now);
    game.setOnline(bob.id, true, now + 2000);
    expect(view(ada).you.host).toBe(true);
  });

  it('picks a hunter who is there', () => {
    for (let i = 0; i < 20; i++) {
      game = new Game(Game.create('BCDFG', 'key', false, now), seeded(i * 214_748_365));
      ada = game.join('Ada', 'key', now);
      // Joined in one browser, then opened the link in another.
      for (const name of ['Bob', 'Cat', 'Dan']) game.setOnline(game.join(name, undefined, now).id, false, now);
      send(ada, { t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
      send(ada, { t: 'start' });
      expect(ada.role).toBe('hunter');
    }
  });

  it('copes with odd names', () => {
    const smile = '\u{1F600}'.repeat(16);
    expect(game.join(smile, undefined, now).name).toBe(smile);
    const second = game.join(smile, undefined, now).name;
    expect(second).toMatch(/ 2$/);
    expect(second).not.toMatch(/\p{Cs}/u);
    // Letters that draw nothing, sold online as invisible names.
    expect(game.join('\u3164\u2800\uFFA0', undefined, now).name).toBe('Player');
  });
});

describe('who can see whom', () => {
  it('never gives hunters a live runner position', () => {
    begin();
    wait(30);
    const seen = view(ada);
    expect(seen.live).toEqual({});
    expect(seen.pings).toEqual({});
    // Nothing in the whole message gives a runner away.
    expect(JSON.stringify(seen)).not.toContain(String(at(100).lng).slice(0, 9));
    expect(JSON.stringify(seen)).not.toContain(bob.token);
    expect(JSON.stringify(seen)).not.toContain(`"${bob.tag}"`);
  });

  it('shows runners the hunters live, during the head start too', () => {
    begin();
    expect(view(bob).live[ada.id]).toBeDefined();
    go(ada, at(5));
    now += 1000;
    go(ada, at(50));
    expect(view(bob).live[ada.id][1]).toBeCloseTo(at(50).lng, 5);
  });

  it('gives hunters a frozen position at each ping', () => {
    begin();
    wait(89);
    expect(view(ada).pings).toEqual({});
    wait(1);
    expect(kinds(ada)).toContain('pinged');
    const first = view(ada).pings[bob.id][0];
    expect(first.lng).toBeCloseTo(at(100).lng, 6);

    go(bob, at(300));
    wait(30);
    expect(view(ada).pings[bob.id][0]).toEqual(first);
    wait(30);
    expect(view(ada).pings[bob.id][0].lng).toBeCloseTo(at(300).lng, 6);
    expect(view(ada).pings[bob.id]).toHaveLength(2);
    expect(view(bob).you.lastPing?.lng).toBeCloseTo(at(300).lng, 6);
    expect(view(bob).pings).toEqual({});
  });

  it('honours the hunters-live and runners-together switches', () => {
    begin({ huntersLive: false, runnersTogether: false });
    expect(view(bob).live).toEqual({});
    wait(90);
    expect(view(bob).live).toEqual({});
    expect(Object.keys(view(bob).pings)).toEqual([ada.id]);
  });

  it('puts late arrivals on the sidelines until the host places them', () => {
    begin();
    wait(31);
    const dan = game.join('Dan', undefined, now);
    expect(view(dan).you.role).toBe('out');
    wait(60);
    expect(view(cat).live[ada.id]).toBeDefined();
    expect(view(ada).pings[bob.id]).toBeDefined();
    // Having the code is not enough to find anyone.
    expect(view(dan).live).toEqual({});
    expect(view(dan).pings).toEqual({});
    send(ada, { t: 'role', id: dan.id, role: 'runner' });
    expect(view(dan).live[ada.id]).toBeDefined();
    expect(view(dan).you.tag).toMatch(/^\d{4}$/);
  });

  it('says when a signal goes and when it is back', () => {
    begin();
    wait(31);
    game.dirty = false;
    const lost = () => view(ada).players.find((p) => p.id === bob.id)!.lost;
    wait(20);
    for (const p of [ada, cat]) go(p, at(0));
    expect(lost()).toBe(false);
    expect(game.dirty).toBe(false);
    wait(20);
    expect(lost()).toBe(true);
    expect(game.dirty).toBe(true);
    game.dirty = false;
    go(bob, at(100));
    wait(1);
    expect(lost()).toBe(false);
    expect(game.dirty).toBe(true);
  });
});

describe('the zone', () => {
  it('warns, then exposes a runner who stays outside, and forgives them on return', () => {
    begin({ grace: 20 });
    wait(31);
    go(bob, at(600));
    wait(1);
    expect(kinds(bob)).toContain('outside');
    expect(kinds(cat)).not.toContain('outside');
    expect(view(ada).live).toEqual({});
    wait(20);
    expect(view(ada).live[bob.id]).toBeDefined();
    go(bob, at(400));
    wait(1);
    expect(kinds(bob)).toContain('back');
    expect(view(ada).live).toEqual({});
  });

  it('can knock runners out instead', () => {
    begin({ grace: 5, penalty: 'out' });
    wait(31);
    go(bob, at(600));
    wait(7);
    expect(view(bob).you.role).toBe('out');
    expect(game.player(bob.id)?.caughtHow).toBe('zone');
  });

  it('allows for poor GPS near the edge', () => {
    begin();
    wait(31);
    go(bob, at(512), 40);
    wait(1);
    expect(bob.outsideSince).toBeNull();
  });

  it('catches a runner who stands still while the edge passes them', () => {
    begin({ shrinks: 1, finalPct: 10, wander: false });
    now += 1000;
    go(bob, at(0));
    go(cat, at(450));
    wait(30 + 300);
    expect(kinds(cat)).toEqual(expect.arrayContaining(['zone', 'closing', 'outside', 'exposed']));
    expect(kinds(bob)).not.toContain('outside');
  });
});

describe('catching', () => {
  it('needs the right tag, and locks out guessing', () => {
    begin();
    wait(31);
    const wrong = ['0000', '0001', '0002', '0003', '0004', '0005', '0006'].filter(
      (t) => t !== bob.tag && t !== cat.tag,
    );
    for (let i = 0; i < 5; i++) expect(() => send(ada, { t: 'catch', tag: wrong[i] })).toThrow(/No runner/);
    expect(() => send(ada, { t: 'catch', tag: bob.tag })).toThrow(/Too many/);
    now += 30_000;
    send(ada, { t: 'catch', tag: bob.tag });
    expect(view(ada).you.role).toBe('hunter');
    expect(view(bob).you.role).toBe('out');
    expect(ada.catches).toBe(1);
  });

  it('will not let hunters catch during the head start, or runners catch at all', () => {
    begin();
    send(ada, { t: 'catch', tag: bob.tag });
    expect(bob.role).toBe('runner');
    wait(31);
    send(cat, { t: 'catch', tag: bob.tag });
    expect(bob.role).toBe('runner');
  });

  it('turns caught runners into hunters when infection is on', () => {
    begin({ infection: true });
    wait(31);
    go(ada, at(90));
    send(bob, { t: 'caught' });
    expect(bob.role).toBe('hunter');
    expect(bob.caughtBy).toBe(ada.id);
    expect(view(ada).live[bob.id]).toBeDefined();
    send(bob, { t: 'catch', tag: cat.tag });
    expect(game.d.winner).toBe('hunters');
  });

  it('lets the host undo a mistake', () => {
    begin();
    wait(31);
    send(ada, { t: 'catch', tag: bob.tag });
    send(ada, { t: 'role', id: bob.id, role: 'runner' });
    expect(bob.role).toBe('runner');
    expect(bob.caughtAt).toBeNull();
    expect(ada.catches).toBe(0);
  });

  it('puts a runner on the side the host picked, whatever happens to caught ones', () => {
    begin({ infection: false });
    wait(31);
    send(ada, { t: 'role', id: bob.id, role: 'hunter' });
    expect(bob.role).toBe('hunter');
    send(ada, { t: 'end' });
    send(ada, { t: 'again' });
    [ada, bob, cat] = game.d.players;
    begin({ infection: true });
    send(ada, { t: 'role', id: bob.id, role: 'out' });
    expect(bob.role).toBe('out');
  });

  it('makes each run of wrong tags cost more than the last', () => {
    begin();
    wait(31);
    let tries = 0;
    for (let s = 0; s < 550; s++) {
      for (let i = 0; i < 5; i++) {
        try {
          send(ada, { t: 'catch', tag: 'nope' });
        } catch (e) {
          if (/No runner/.test((e as Error).message)) tries++;
        }
      }
      wait(1);
    }
    expect(tries).toBeLessThanOrEqual(25);
  });
});

describe('power-ups', () => {
  it('ghost skips one ping', () => {
    begin();
    send(bob, { t: 'ghost' });
    expect(() => send(bob, { t: 'ghost' })).toThrow(Refused);
    wait(90);
    expect(Object.keys(view(ada).pings)).toEqual([cat.id]);
    wait(60);
    expect(Object.keys(view(ada).pings)).toContain(bob.id);
  });

  it('decoy sends a false position that looks like any other', () => {
    begin();
    expect(() => send(bob, { t: 'decoy', at: at(900) })).toThrow(/inside/);
    send(bob, { t: 'decoy', at: at(400, 270) });
    wait(90);
    const { pings } = view(ada);
    expect(pings[bob.id][0].lng).toBeCloseTo(at(400, 270).lng, 6);
    expect(Object.keys(pings[bob.id][0]).sort()).toEqual(Object.keys(pings[cat.id][0]).sort());
  });

  it('decoy is as old and as exact as the real position would have been', () => {
    begin();
    send(bob, { t: 'decoy', at: { lat: 51.507312345678, lng: -0.165712345678 } });
    wait(80);
    go(cat, { lat: 51.507398765432, lng: -0.165798765432 });
    go(bob, at(100));
    wait(10);
    const { pings } = view(ada);
    expect(pings[bob.id][0]).toMatchObject({ lat: 51.507312, lng: -0.165712, age: 10 });
    expect(pings[cat.id][0]).toMatchObject({ lat: 51.507399, lng: -0.165799, age: 10 });
  });

  it('scan pings everyone at once without moving the timer', () => {
    begin();
    wait(31);
    const next = game.d.nextPing;
    send(ada, { t: 'scan' });
    expect(Object.keys(view(ada).pings)).toHaveLength(2);
    expect(game.d.nextPing).toBe(next);
    expect(() => send(ada, { t: 'scan' })).toThrow(/No scans/);
  });
});

describe('ending', () => {
  it('does not hand the game to a latecomer while a player is there', () => {
    begin();
    wait(1);
    const dan = game.join('Dan', undefined, now);
    // As if Dan had come before the others in the list.
    game.d.players.unshift(...game.d.players.splice(game.d.players.indexOf(dan), 1));
    game.setOnline(ada.id, false, now);
    now += 91_000;
    game.advance(now);
    expect(game.d.hostId).toBe(bob.id);
  });

  it('never hands a game in play to somebody who only has the code', () => {
    begin();
    wait(1);
    const eve = game.join('Eve', undefined, now);
    for (const p of [ada, bob, cat]) game.setOnline(p.id, false, now);
    now += 91_000;
    game.advance(now);
    expect(view(eve).you.host).toBe(false);
    game.setOnline(cat.id, true, now);
    game.advance(now);
    expect(view(cat).you.host).toBe(true);
  });

  it('does not let someone who was removed back in with their old key, or onto a side', () => {
    begin();
    wait(1);
    const key = bob.token;
    send(ada, { t: 'kick', id: bob.id });
    expect(game.d.players.some((p) => p.token === key)).toBe(false);
    expect(() => send(ada, { t: 'role', id: bob.id, role: 'runner' })).toThrow(/left/);
    game.outbox = [];
    send(ada, { t: 'kick', id: bob.id });
    expect(kinds(cat)).toEqual([]);
  });

  it('does not count someone who joins afterwards, until the next game', () => {
    begin();
    wait(31);
    send(ada, { t: 'end' });
    const dan = game.join('Dan', undefined, now);
    expect(dan.startRole).toBe('out');
    expect(game.tookPart(dan)).toBe(false);
    expect(game.tookPart(bob)).toBe(true);
    send(ada, { t: 'again' });
    expect(view(dan).players.find((p) => p.id === dan.id)!.role).toBe('runner');
  });

  it('goes to the runners when time is up', () => {
    begin();
    wait(30 + 600);
    expect(game.d.phase).toBe('ended');
    expect(game.d.winner).toBe('runners');
  });

  it('ends when the last hunter or runner leaves', () => {
    begin();
    wait(31);
    send(ada, { t: 'leave' });
    expect(game.d.winner).toBe('runners');
    expect(game.d.hostId).toBe(bob.id);
  });

  it('catches up after a long sleep with a single ping', () => {
    begin();
    now += 30_000 + 200_000;
    game.advance(now);
    game.advance(now);
    expect(kinds(ada).filter((k) => k === 'pinged')).toHaveLength(1);
    expect(game.d.nextPing).toBeGreaterThan(now);
  });

  it('can be played again with the same people and rules', () => {
    begin();
    wait(31);
    send(ada, { t: 'end' });
    send(ada, { t: 'again' });
    expect(game.d.phase).toBe('lobby');
    expect(game.d.players.map((p) => p.id)).toEqual([ada.id, bob.id, cat.id]);
    expect(game.d.players[0].token).toBe(ada.token);
    expect(game.d.settings.duration).toBe(10);
    send(ada, { t: 'start' });
    expect(game.d.phase).toBe('hiding');
  });
});

describe('practice', () => {
  it('plays itself to an end with bots', () => {
    game = new Game(Game.create('BCDFG', 'key', true, now), seeded(3));
    ada = game.join('Ada', 'key', now);
    expect(game.d.players.filter((p) => p.bot)).toHaveLength(4);
    send(ada, { t: 'zone', zone: { type: 'circle', center: CENTER, radius: 200 } });
    send(ada, { t: 'pin', id: ada.id, pin: 'hunter' });
    send(ada, { t: 'start' });
    wait(16);
    expect(Object.keys(view(ada).live)).toEqual([]);
    const bot = game.d.players.find((p) => p.bot && p.role === 'runner')!;
    go(ada, bot.fix!);
    send(ada, { t: 'catch' });
    expect(ada.catches).toBe(1);
    wait(400);
    expect(game.d.phase).toBe('ended');
  });
});

describe('supply drops', () => {
  /** With a 10 minute game, the first lands 100 seconds after the hunters are released. */
  const land = () => {
    wait(130);
    return game.d.drop!;
  };

  it('lands inside the zone and goes to the first player there', () => {
    begin();
    const drop = land();
    expect(distance(drop, CENTER)).toBeLessThan(500);
    expect(view(ada).game.drop).toEqual(drop);
    expect(kinds(cat)).toContain('dropped');

    const had = bob.powerups.ghost + bob.powerups.decoy;
    go(bob, offset(drop, 60, 0));
    expect(game.d.drop).not.toBeNull();
    now += 1000;
    go(bob, offset(drop, 10, 0));
    expect(game.d.drop).toBeNull();
    expect(bob.powerups.ghost + bob.powerups.decoy).toBe(had + 1);
    now += 1000;
    go(ada, drop);
    expect(ada.powerups.scan).toBe(1);
  });

  it('tells the other side it has gone, but not who has it', () => {
    begin();
    const drop = land();
    go(bob, drop);
    expect(events(cat).at(-1)).toMatchObject({ kind: 'looted', id: bob.id });
    expect(events(ada).at(-1)).toEqual({ kind: 'looted', side: 'runners', id: null, what: null });
  });

  it('gives hunters a scan, expires, and can be switched off', () => {
    begin();
    go(ada, land());
    expect(ada.powerups.scan).toBe(2);
    wait(100);
    const second = game.d.drop!;
    expect(second).not.toBeNull();
    wait(100);
    expect(game.d.drop).not.toBe(second);

    send(ada, { t: 'end' });
    send(ada, { t: 'again' });
    begin({ drops: false });
    wait(300);
    expect(game.d.drop).toBeNull();
  });
});

describe('team calls', () => {
  it('reach only the same side, only with that side\'s words, and not too often', () => {
    begin();
    game.outbox = [];
    send(bob, { t: 'say', what: 'near' });
    send(bob, { t: 'say', what: 'clear' });
    now += 2000;
    send(bob, { t: 'say', what: 'seen' });
    send(bob, { t: 'say', what: 'toString' as never });
    send(bob, { t: 'say', what: { toString: 1 } as never });
    expect(events(cat)).toEqual([{ kind: 'said', id: bob.id, what: 'near' }]);
    expect(events(ada)).toEqual([]);
    expect(events(bob)).toEqual([]);
  });
});

it('carries on a game saved before the last update', () => {
  begin();
  const old = structuredClone(game.d) as unknown as Record<string, unknown>;
  delete old.drop;
  delete old.nextDrop;
  delete (old.settings as Record<string, unknown>).drops;
  game = new Game(old as never, seeded(7));
  wait(300);
  expect(game.d.phase).toBe('active');
  expect(game.d.drop).toBeNull();
  expect(game.d.settings).toMatchObject({ drops: false, duration: 10 });
});

describe('marking a spot', () => {
  beforeEach(() => begin());

  it('shows it to the same side only, with news of it', () => {
    game.outbox = [];
    send(bob, { t: 'mark', at: at(120) });
    expect(view(cat).marks[bob.id]).toMatchObject({ lat: expect.closeTo(at(120).lat, 5) });
    expect(view(bob).marks[bob.id]).toBeTruthy();
    expect(view(ada).marks).toEqual({});
    expect(kinds(cat)).toEqual(['marked']);
    expect(kinds(ada)).toEqual([]);
    expect(kinds(bob)).toEqual([]);
  });

  it('goes after a while, when taken back, and when its owner is caught', () => {
    send(bob, { t: 'mark', at: at(120) });
    wait(179);
    expect(view(cat).marks[bob.id]).toBeTruthy();
    wait(1);
    expect(view(cat).marks).toEqual({});
    send(bob, { t: 'mark', at: at(120) });
    send(bob, { t: 'mark', at: null });
    expect(view(cat).marks).toEqual({});
    wait(2);
    send(bob, { t: 'mark', at: at(120) });
    send(bob, { t: 'caught' });
    expect(view(cat).marks).toEqual({});
  });

  it('keeps its time through a pause, and refuses nonsense and floods', () => {
    send(bob, { t: 'mark', at: at(120) });
    send(bob, { t: 'mark', at: at(10) });
    expect(distance(view(cat).marks[bob.id], at(120))).toBeLessThan(1);
    wait(5);
    send(bob, { t: 'mark', at: { lat: NaN, lng: 0 } });
    send(bob, { t: 'mark', at: { lat: 'x', lng: 0 } as unknown as LatLng });
    send(ada, { t: 'pause' });
    expect(() => send(bob, { t: 'mark', at: at(1) })).toThrow(/paused/);
    const left = view(cat).marks[bob.id].until - now;
    wait(100);
    send(ada, { t: 'carryOn' });
    expect(view(cat).marks[bob.id].until - now).toBe(left);
  });
});

describe('number of hunters', () => {
  it('suits the size of the group unless the host picks a number', () => {
    expect([2, 3, 5, 7, 8, 12, 13, 50].map((n) => huntersFor(DEFAULTS, n))).toEqual([1, 1, 1, 1, 2, 2, 3, 10]);
    expect(huntersFor({ ...DEFAULTS, hunters: 4 }, 10)).toBe(4);
    expect(huntersFor({ ...DEFAULTS, hunters: 4 }, 3)).toBe(2);
    for (let i = 0; i < 9; i++) game.join(`P${i}`, undefined, now);
    send(ada, { t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
    send(ada, { t: 'start' });
    expect(game.d.players.filter((p) => p.role === 'hunter')).toHaveLength(2);
  });
});

describe('pausing', () => {
  const pause = () => send(ada, { t: 'pause' });
  const carryOn = () => send(ada, { t: 'carryOn' });

  it('stops the clock, the pings and the zone, then carries on where it was', () => {
    begin({ shrinks: 2 });
    wait(40);
    const left = game.d.endsAt - now;
    const ping = game.d.nextPing - now;
    const closes = view(bob).game.live!.start - now;
    pause();
    wait(300);
    expect(game.d.phase).toBe('active');
    expect(view(ada).pings[bob.id]).toBeUndefined();
    carryOn();
    expect(game.d.endsAt - now).toBe(left);
    expect(game.d.nextPing - now).toBe(ping);
    expect(view(bob).game.live!.start - now).toBe(closes);
    expect(kinds(bob)).toEqual(expect.arrayContaining(['paused', 'resumed']));
  });

  it('leaves no gap in the routes', () => {
    begin();
    wait(40);
    game.tracks = [];
    go(bob, at(100));
    pause();
    wait(300);
    go(bob, at(110));
    carryOn();
    wait(5);
    go(bob, at(120));
    expect(game.tracks.map(([id, when]) => [id, when])).toEqual([[bob.id, 40_000], [bob.id, 45_000]]);
  });

  it('allows no catches or power-ups, and does not count time outside', () => {
    begin();
    wait(31);
    go(bob, at(900));
    wait(5);
    pause();
    wait(60);
    expect(bob.exposed).toBe(false);
    expect(() => send(ada, { t: 'catch', tag: bob.tag })).toThrow(/paused/);
    expect(() => send(bob, { t: 'ghost' })).toThrow(/paused/);
    carryOn();
    wait(10);
    expect(bob.exposed).toBe(false);
    wait(10);
    expect(bob.exposed).toBe(true);
  });

  it('lets anyone playing ask for help, and shows everyone where they are', () => {
    begin();
    wait(31);
    expect(view(ada).live[bob.id]).toBeUndefined();
    expect(() => send(bob, { t: 'pause' })).toThrow(Refused);
    send(bob, { t: 'pause', help: true });
    expect(view(ada).live[bob.id]).toBeDefined();
    expect(view(ada).live[cat.id]).toBeUndefined();
    expect(() => send(bob, { t: 'carryOn' })).toThrow(Refused);
    send(bob, { t: 'ok' });
    expect(view(ada).live[bob.id]).toBeUndefined();
    expect(game.d.pause).not.toBeNull();
    carryOn();
    expect(game.d.pause).toBeNull();
  });

  it('finds someone who was already out, but gives strangers no such button', () => {
    begin();
    wait(31);
    send(ada, { t: 'catch', tag: bob.tag });
    expect(bob.role).toBe('out');
    const dan = game.join('Dan', undefined, now);
    send(dan, { t: 'pause', help: true });
    expect(game.d.pause).toBeNull();
    send(bob, { t: 'pause', help: true });
    now += 1000;
    go(bob, at(150));
    expect(view(cat).live[bob.id]).toEqual([expect.closeTo(at(150).lat, 5), expect.closeTo(at(150).lng, 5), 5]);
    expect(view(dan).live).toEqual({});
  });

  it('keeps the times of catches right when the game ends during a pause', () => {
    begin();
    wait(40);
    send(ada, { t: 'catch', tag: bob.tag });
    const lasted = bob.caughtAt! - game.d.startedAt;
    wait(20);
    pause();
    wait(100);
    game.leave(cat.id, now);
    expect(game.d.phase).toBe('ended');
    expect(bob.caughtAt! - game.d.startedAt).toBe(lasted);
    expect(game.d.endedAt - game.d.startedAt).toBe(60_000);
    expect(cat.caughtAt! - game.d.startedAt).toBe(60_000);
  });

  it('gives up after an hour', () => {
    begin();
    wait(31);
    pause();
    now += 3600_000;
    game.advance(now);
    expect(game.d.phase).toBe('ended');
  });
});

describe('playing several rounds', () => {
  const auto = () => {
    send(ada, { t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
    for (const p of game.d.players) send(ada, { t: 'pin', id: p.id, pin: 'auto' });
    send(ada, { t: 'settings', patch: { headStart: 0, infection: false } });
  };

  it('gives everyone a turn as hunter before anyone hunts twice', () => {
    auto();
    const hunted: string[] = [];
    for (let i = 0; i < 6; i++) {
      send(ada, { t: 'start' });
      hunted.push(game.d.players.find((p) => p.role === 'hunter')!.name);
      send(ada, { t: 'end' });
      send(ada, { t: 'again' });
    }
    expect(new Set(hunted.slice(0, 3)).size).toBe(3);
    expect(new Set(hunted.slice(3)).size).toBe(3);
  });

  it('adds up points: three for getting away, one for each catch', () => {
    begin();
    wait(31);
    send(ada, { t: 'catch', tag: bob.tag });
    send(ada, { t: 'end' });
    const points = () => Object.fromEntries(view(ada).players.map((p) => [p.name, p.points]));
    expect(points()).toEqual({ Ada: 1, Bob: 0, Cat: 3 });
    send(ada, { t: 'again' });
    expect(points()).toEqual({ Ada: 1, Bob: 0, Cat: 3 });
    expect(view(ada).game.rounds).toBe(1);
  });

  it('lets a phone that was asleep back in with its name and points, but not someone who left', () => {
    begin();
    wait(31);
    send(ada, { t: 'end' });
    game.setOnline(cat.id, false, now);
    game.leave(bob.id, now);
    send(ada, { t: 'again' });
    expect(game.d.players.map((p) => p.name)).toEqual(['Ada']);
    const back = game.comeBack(cat.token, now)!;
    expect(back).toMatchObject({ id: cat.id, name: 'Cat', points: 3, role: 'runner' });
    expect(game.comeBack(cat.token, now)).toBeNull();
    expect(game.comeBack(bob.token, now)).toBeNull();
  });

  it('carries on a game saved before any of this existed', () => {
    begin();
    const old = JSON.parse(JSON.stringify(game.d));
    for (const key of ['pause', 'rounds', 'away']) delete old[key];
    for (const p of old.players) for (const key of ['points', 'hunts']) delete p[key];
    const again = new Game(old, seeded(1));
    now += 31_000;
    again.advance(now);
    again.handle(ada.id, { t: 'end' }, now);
    expect(again.d.rounds).toBe(1);
    expect(again.player(bob.id)!.points).toBe(3);
  });
});
