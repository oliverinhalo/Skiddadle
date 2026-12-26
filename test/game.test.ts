import { beforeEach, describe, expect, it } from 'vitest';
import { Game, type Player, Refused } from '../src/server/game';
import { type LatLng, distance, offset } from '../src/shared/geo';
import { type ClientMsg, type GameEvent, LINES_KEPT, OBJECTIVES_OPEN } from '../src/shared/protocol';
import { DEFAULTS, type Settings, huntersFor, objectivesFor, rescueOn } from '../src/shared/settings';
import { insideBase } from '../src/shared/zone';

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

describe('messages', () => {
  const write = (p: Player, to: 'team' | 'all', text: string) => send(p, { t: 'text', to, text });
  const texts = (p: Player) => game.linesFor(p).map((l) => l.text);
  /** What has just been sent out, by reader. */
  const sent = () => game.post.splice(0).map((q) => [game.player(q.to)!.name, q.line.text]);

  it('reach your own side only, and come back to the writer', () => {
    begin();
    write(bob, 'team', '  behind\n\tthe   shed ');
    expect(sent()).toEqual([['Bob', 'behind the shed'], ['Cat', 'behind the shed']]);
    write(ada, 'team', 'spread out');
    expect(sent()).toEqual([['Ada', 'spread out']]);
    expect(game.linesFor(bob)).toEqual([{ id: 1, from: bob.id, name: 'Bob', to: 'team', text: 'behind the shed', at: now }]);
    expect(JSON.stringify([view(ada), game.linesFor(ada), events(ada)])).not.toContain('shed');
  });

  it('never cross over when somebody changes side, comes back, or plays again', () => {
    begin({ infection: true });
    wait(31);
    write(cat, 'team', 'I am in the oak');
    write(ada, 'team', 'I will watch the gate');
    send(bob, { t: 'caught' });
    expect(bob.role).toBe('hunter');
    // Bob heard about the oak as a runner, and hears hunters from now on, but not what they said before.
    expect(texts(bob)).toEqual(['I am in the oak']);
    write(cat, 'team', 'moving to the pond');
    write(ada, 'team', 'Bob, come here');
    expect(texts(bob)).toEqual(['I am in the oak', 'Bob, come here']);
    expect(texts(cat)).toEqual(['I am in the oak', 'moving to the pond']);

    game = new Game(JSON.parse(JSON.stringify(game.d)));
    [ada, bob, cat] = game.d.players;
    expect(texts(ada)).toEqual(['I will watch the gate', 'Bob, come here']);
    write(ada, 'all', 'last one!');
    send(ada, { t: 'end' });
    send(ada, { t: 'again' });
    [ada, bob, cat] = game.d.players;
    for (const p of [ada, bob, cat, game.join('Dan', undefined, now)]) expect(texts(p)).toEqual(['last one!']);
  });

  it('keep caught players and strangers apart from everyone, and from each other', () => {
    begin();
    wait(31);
    const eve = game.join('Eve', undefined, now);
    const dan = game.join('Dan', undefined, now);
    send(ada, { t: 'catch', tag: bob.tag });
    write(bob, 'team', 'Cat is up the tree');
    write(eve, 'team', 'hello?');
    expect(sent()).toEqual([['Bob', 'Cat is up the tree'], ['Eve', 'hello?'], ['Dan', 'hello?']]);
    expect(texts(dan)).toEqual(['hello?']);
  });

  it('to everyone are for the host and whoever they allow', () => {
    expect(() => write(bob, 'team', 'hi')).toThrow(/once the game starts/);
    expect(() => write(bob, 'all', 'hi')).toThrow(/Ask the host/);
    write(ada, 'all', 'Meet at the gate');
    expect(sent().map(([name]) => name)).toEqual(['Ada', 'Bob', 'Cat']);
    send(ada, { t: 'grant', id: bob.id, ok: true });
    write(bob, 'all', 'On my way');
    expect(texts(cat)).toEqual(['Meet at the gate', 'On my way']);
  });

  it('are kept short, few, and slow enough', () => {
    for (const text of ['', ' \n ', '\u200D', '\u202E', 7, null, { toString: 1 }]) write(ada, 'all', text as string);
    write(ada, 'nobody' as 'all', 'hi');
    expect(texts(ada)).toEqual([]);
    write(ada, 'all', 'x'.repeat(500));
    write(ada, 'all', 'run \u{1F3C3}\u200D\u2640\uFE0F\u202E now');
    expect(texts(ada)).toEqual(['x'.repeat(140), 'run \u{1F3C3}\u200D\u2640\uFE0F now']);
    for (let i = 0; i < 3; i++) write(ada, 'all', `${i}`);
    expect(() => write(ada, 'all', 'too much')).toThrow(/Not so fast/);
    for (let i = 0; i < 200; i++) {
      now += 2000;
      write(ada, 'all', `${i}`);
    }
    expect(texts(ada)).toHaveLength(LINES_KEPT);
    expect(texts(ada).at(-1)).toBe('199');
  });
});

describe('talking to everyone', () => {
  it('has to be asked for, and only the host is told who is asking', () => {
    send(bob, { t: 'ask', on: true });
    send(bob, { t: 'ask', on: true });
    expect(events(ada).filter((e) => e.kind === 'asks')).toEqual([{ kind: 'asks', id: bob.id }]);
    expect(kinds(cat)).not.toContain('asks');
    expect(view(ada).game.floor).toEqual({ speakers: [], asking: [bob.id] });
    expect(view(bob).game.floor.asking).toEqual([bob.id]);
    expect(view(cat).game.floor.asking).toEqual([]);

    expect(() => send(bob, { t: 'grant', id: bob.id, ok: true })).toThrow(/Only the host/);
    send(ada, { t: 'grant', id: bob.id, ok: true });
    expect(events(bob)).toContainEqual({ kind: 'floor', ok: true });
    expect(view(cat).game.floor).toEqual({ speakers: [bob.id], asking: [] });
    send(ada, { t: 'grant', id: bob.id, ok: false });
    expect(events(bob).at(-1)).toEqual({ kind: 'floor', ok: false });
    expect(game.barred(bob, 'all')).toMatch(/Ask the host/);
    expect(game.barred(ada, 'all')).toBeNull();
  });

  it('can be turned down or taken back, and does not nag the host', () => {
    for (let i = 0; i < 20; i++) for (const on of [true, false]) send(bob, { t: 'ask', on });
    expect(kinds(ada).filter((k) => k === 'asks')).toHaveLength(1);
    expect(view(ada).game.floor.asking).toEqual([]);
    send(bob, { t: 'ask', on: true });
    send(ada, { t: 'grant', id: bob.id, ok: false });
    expect(events(bob).at(-1)).toEqual({ kind: 'floor', ok: false });
    expect(view(ada).game.floor).toEqual({ speakers: [], asking: [] });
  });

  it('lasts into the next round, moves to a new host, and goes with whoever leaves', () => {
    send(ada, { t: 'grant', id: bob.id, ok: true });
    begin();
    send(ada, { t: 'end' });
    game.setOnline(bob.id, false, now);
    send(ada, { t: 'again' });
    [ada, cat] = game.d.players;
    expect(view(cat).game.floor.speakers).toEqual([]);
    bob = game.comeBack(bob.token, now)!;
    expect(view(cat).game.floor.speakers).toEqual([bob.id]);

    send(cat, { t: 'ask', on: true });
    const dan = game.join('Dan', undefined, now);
    send(dan, { t: 'ask', on: true });
    send(ada, { t: 'leave' });
    expect(view(cat).you.host).toBe(true);
    expect(view(cat).game.floor.asking).toEqual([dan.id]);
    send(cat, { t: 'kick', id: dan.id });
    send(cat, { t: 'kick', id: bob.id });
    expect(game.d.floor).toEqual({ speakers: [], asking: [] });
  });
});

describe('objectives', () => {
  const open = () => game.d.objectives!.open;
  /** Bob stands on one, saying where he is as a phone does. */
  const stand = (p: Player, to: LatLng, seconds: number, acc?: number) => {
    for (let i = 0; i < seconds; i++) {
      go(p, to, acc);
      wait(1);
    }
  };

  it('shows a few at once, far apart, to runners first', () => {
    begin({ objectives: 5 });
    expect(open()).toHaveLength(OBJECTIVES_OPEN);
    for (const a of open()) for (const b of open()) if (a !== b) expect(distance(a, b)).toBeGreaterThan(150);
    expect(view(bob).game.objectives).toMatchObject({ total: 5, taken: 0 });
    expect(view(ada).game.objectives).toBeNull();
    stand(bob, open()[0], 20);
    expect(open()[0].held).toBe(0);
    wait(11);
    expect(view(ada).game.objectives!.open).toHaveLength(3);
  });

  it('are taken by standing there, and the hunters are not told who or how far along', () => {
    begin({ objectives: 5 });
    wait(31);
    const [spot] = open();
    game.fresh.clear();
    stand(bob, offset(spot, 30, 0), 8, 20);
    expect([...game.fresh].sort()).toEqual([bob.id, cat.id].sort());
    expect(view(cat).game.objectives!.open[0].held).toBeCloseTo(8 / 15, 1);
    expect(view(ada).game.objectives!.open.map((o) => o.held)).toEqual([0, 0, 0]);
    // It slips back slowly while nobody is there.
    go(bob, offset(spot, 200, 0));
    wait(6);
    expect(view(cat).game.objectives!.open[0].held).toBeCloseTo(6 / 15, 1);
    stand(bob, spot, 10);
    expect(view(ada).game.objectives).toMatchObject({ total: 5, taken: 1 });
    expect(open()).toHaveLength(3);
    expect(open().some((o) => o.id === spot.id)).toBe(false);
    expect(events(cat)).toContainEqual({ kind: 'taken', id: bob.id, left: 4 });
    expect(events(ada)).toContainEqual({ kind: 'taken', id: null, left: 4 });
    expect(events(ada).filter((e) => e.kind === 'taken')).toHaveLength(1);
  });

  it('does not count someone who only walked by and went quiet, or a hunter', () => {
    begin({ objectives: 3 });
    wait(31);
    go(ada, open()[0]);
    wait(16);
    expect(open()[0].held).toBe(0);
    now -= 28_000;
    go(bob, open()[0]);
    now += 28_000;
    bob.fix!.at = now - 28_000;
    wait(20);
    expect(game.d.objectives!.taken).toBe(0);
  });

  it('wins at once when all are taken, with a point for each runner who was there', () => {
    begin({ objectives: 2 });
    wait(31);
    const [one, two] = open();
    for (let i = 0; i < 15; i++) {
      go(bob, one);
      go(cat, one);
      wait(1);
    }
    expect(open()).toEqual([two]);
    stand(cat, two, 15);
    expect(game.d).toMatchObject({ phase: 'ended', winner: 'runners' });
    expect(Object.fromEntries(view(ada).players.map((p) => [p.name, p.points]))).toEqual({ Ada: 0, Bob: 4, Cat: 5 });
  });

  it('is lost when time runs out, but not when the hunters give up', () => {
    begin({ objectives: 1 });
    wait(630);
    expect(game.d).toMatchObject({ phase: 'ended', winner: 'hunters' });
    // Nobody caught them, but nobody got away with it either.
    expect(view(ada).players.map((p) => p.points)).toEqual([0, 0, 0]);
    send(ada, { t: 'again' });
    [ada, bob, cat] = game.d.players;
    begin({ objectives: 1 });
    wait(31);
    send(ada, { t: 'leave' });
    expect(game.d.winner).toBe('runners');
  });

  it('moves one that nobody can reach, though never from under anyone, and waits through a pause', () => {
    begin({ objectives: 3 });
    const first = open().map((o) => o.id);
    wait(30 + 149);
    send(ada, { t: 'pause' });
    wait(500);
    send(ada, { t: 'carryOn' });
    expect(open().map((o) => o.id)).toEqual(first);
    const [spot] = open();
    stand(bob, spot, 2);
    expect(open()[0].id).toBe(spot.id);
    expect(open().slice(1).every((o) => !first.includes(o.id))).toBe(true);
    stand(bob, spot, 13);
    expect(game.d.objectives!.taken).toBe(1);
  });

  it('stays where the zone will be, in any shape', () => {
    for (const seed of [1, 2, 3, 4]) {
      game = new Game(Game.create('BCDFG', 'key', false, now), seeded(seed * 1e9));
      [ada, bob, cat] = ['Ada', 'Bob', 'Cat'].map((name, i) => game.join(name, i ? undefined : 'key', now));
      begin({ shrinks: 4, objectives: 9, grace: 120 });
      // An L, so that much of the circle around it is out of bounds.
      send(ada, { t: 'end' });
      send(ada, { t: 'again' });
      [ada, bob, cat] = game.d.players;
      const corner = (x: number, y: number) => offset(offset(CENTER, x, 90), y, 0);
      send(ada, { t: 'zone', zone: { type: 'polygon', points: [corner(0, 0), corner(500, 0), corner(500, 120), corner(120, 120), corner(120, 500), corner(0, 500)] } });
      send(ada, { t: 'start' });
      for (let s = 0; s < 620 && game.running; s++) {
        wait(1);
        if (!game.running) break;
        const z = view(bob).game.live!;
        for (const o of open()) {
          expect(distance(o, z.to.c)).toBeLessThanOrEqual(z.to.r);
          expect(insideBase(z.base, o)).toBe(true);
        }
      }
    }
  });

  it('asks for no more than a short game has time for, and bots can do it', () => {
    expect(objectivesFor({ ...DEFAULTS, duration: 5, objectives: 12 })).toBe(5);
    expect(objectivesFor({ ...DEFAULTS, duration: 30, objectives: 12 })).toBe(12);
    let won = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      game = new Game(Game.create('BCDFG', 'key', true, now), seeded(seed * 7e8));
      ada = game.join('Ada', 'key', now);
      send(ada, { t: 'zone', zone: { type: 'circle', center: CENTER, radius: 200 } });
      send(ada, { t: 'settings', patch: { objectives: 12, duration: 5 } });
      send(ada, { t: 'pin', id: ada.id, pin: 'hunter' });
      send(ada, { t: 'start' });
      wait(330);
      expect(game.d.phase).toBe('ended');
      if (game.d.winner === 'runners') won++;
    }
    expect(won).toBeGreaterThanOrEqual(4);
  });
});

describe('compass only', () => {
  it('gives hunters a rough direction at each ping, and never a spot', () => {
    begin({ compassOnly: true });
    expect(view(ada).you.lead).toBeNull();
    wait(80);
    go(ada, at(0));
    wait(10);
    expect(view(ada).pings).toEqual({});
    expect(view(ada).live).toEqual({});
    expect(view(ada).you.lead).toEqual({ bearing: 90, metres: 100, at: now });
    expect(JSON.stringify(view(ada))).not.toContain(String(at(100).lng).slice(0, 9));
    expect(view(bob).you.lead).toBeNull();
    expect(view(bob).you.lastPing).not.toBeNull();
    // Someone who is out could tell the hunters, so they get no spots either.
    send(ada, { t: 'role', id: cat.id, role: 'out' });
    wait(60);
    expect(view(cat).pings).toEqual({});
  });

  it('is too rough to be a spot', () => {
    begin({ compassOnly: true });
    wait(31);
    const seen = new Set<string>();
    ada.powerups.scan = 99;
    for (let i = 0; i < 40; i++) {
      now += 1000;
      go(ada, at(0));
      go(bob, at(140 + (i % 8), 41 + (i % 4)));
      go(cat, at(450, 200));
      send(ada, { t: 'scan' });
      const { bearing, metres } = view(ada).you.lead!;
      seen.add(`${bearing} ${metres}`);
    }
    expect([...seen]).toHaveLength(2);
    for (const [away, says] of [[4, 25], [440, 450], [1234, 1200]]) {
      now += 1000;
      go(bob, at(away, 0));
      go(cat, at(4000));
      send(ada, { t: 'scan' });
      expect(view(ada).you.lead).toMatchObject({ metres: says });
    }
  });

  it('counts ghosts and decoys, and needs to know where the hunter is', () => {
    begin({ compassOnly: true });
    send(bob, { t: 'decoy', at: at(300, 270) });
    wait(29);
    go(ada, at(0));
    go(cat, at(400, 0));
    wait(31);
    go(ada, at(0));
    wait(30);
    expect(view(ada).you.lead).toMatchObject({ bearing: 270, metres: 300 });
    for (const p of [bob, cat]) {
      p.powerups.ghost = 1;
      send(p, { t: 'ghost' });
    }
    go(ada, at(0));
    wait(60);
    expect(view(ada).you.lead).toBeNull();
    // Nothing heard of Ada for over a minute, so no direction would be true.
    wait(60);
    expect(view(ada).you.lead).toBeNull();
    expect(kinds(ada).filter((k) => k === 'pinged')).toHaveLength(3);
  });

  it('still shows a runner who stays outside, and leaves runners\u2019 own pings of hunters alone', () => {
    begin({ compassOnly: true, huntersLive: false, grace: 5 });
    wait(31);
    go(bob, at(700));
    wait(7);
    expect(Object.keys(view(ada).live)).toEqual([bob.id]);
    wait(60);
    expect(Object.keys(view(cat).pings)).toEqual([ada.id]);
  });

  it('is enough for a bot to hunt by', () => {
    game = new Game(Game.create('BCDFG', 'key', true, now), seeded(3));
    ada = game.join('Ada', 'key', now);
    send(ada, { t: 'zone', zone: { type: 'circle', center: CENTER, radius: 200 } });
    send(ada, { t: 'settings', patch: { compassOnly: true, duration: 20 } });
    send(ada, { t: 'pin', id: ada.id, pin: 'runner' });
    send(ada, { t: 'start' });
    wait(1300);
    expect(game.d.phase).toBe('ended');
    expect(game.d.players.some((p) => p.bot && p.catches)).toBe(true);
  });
});

it('carries on a game saved before talk, objectives and compasses', () => {
  begin();
  wait(31);
  const old = JSON.parse(JSON.stringify(game.d));
  for (const key of ['objectives', 'floor', 'lines', 'lineId']) delete old[key];
  for (const key of ['objectives', 'compassOnly']) delete old.settings[key];
  for (const p of old.players) for (const key of ['lead', 'took', 'wroteAt', 'askedAt']) delete p[key];
  game = new Game(old, seeded(1));
  [ada, bob, cat] = game.d.players;
  wait(60);
  expect(view(ada).pings[bob.id]).toBeDefined();
  expect(view(ada).game).toMatchObject({ objectives: null, floor: { speakers: [], asking: [] } });
  send(bob, { t: 'text', to: 'team', text: 'still here' });
  expect(game.linesFor(cat)).toHaveLength(1);
  wait(600);
  expect(game.d.winner).toBe('runners');
  expect(game.player(bob.id)!.points).toBe(3);
});

describe('rescue', () => {
  let dan: Player;
  /** Somewhere far from everyone, so that only the people a test moves matter. */
  const far = at(400, 180);
  const spot = at(100);
  /** Ada catches Bob at `spot`. Cat and Dan are still free, and far away. */
  function catchBob(patch: Partial<Settings> = {}) {
    dan = game.join('Dan', undefined, now);
    begin({ rescue: true, ...patch });
    wait(31);
    go(cat, far);
    go(dan, far);
    go(bob, spot);
    send(ada, { t: 'catch', tag: bob.tag });
    // Phones say where they are at most twice a second.
    wait(1);
  }
  function stand(p: Player, to: LatLng, seconds: number, acc?: number) {
    for (let i = 0; i < seconds; i++) {
      go(p, to, acc);
      wait(1);
    }
  }
  const held = (p: Player) => view(p).game.waiting.map((w) => w.held);
  const about = (p: Player) => view(ada).players.find((q) => q.id === p.id)!;

  it('is off unless asked for, and means nothing when caught runners change sides', () => {
    expect(rescueOn(DEFAULTS)).toBe(false);
    expect(rescueOn({ ...DEFAULTS, rescue: true })).toBe(false);
    expect(rescueOn({ ...DEFAULTS, rescue: true, infection: false })).toBe(true);
    catchBob({ rescue: false });
    expect(bob.wait).toBeNull();
    stand(cat, spot, 15);
    expect(bob.role).toBe('out');
    expect(view(cat).game.waiting).toEqual([]);
  });

  it('turns caught runners into hunters as ever if that is on too', () => {
    catchBob({ infection: true });
    expect(bob).toMatchObject({ role: 'hunter', wait: null });
    expect(events(cat)).toContainEqual({ kind: 'caught', id: bob.id, by: ada.id, how: 'tag', waiting: false });
  });

  it('leaves a caught runner waiting, and a free one can set them free', () => {
    const old = (catchBob(), events(bob), bob.tag);
    expect(old).toBe('');
    expect(events(cat)).toContainEqual({ kind: 'caught', id: bob.id, by: ada.id, how: 'tag', waiting: true });
    expect(about(bob)).toMatchObject({ role: 'out', waiting: true, caughtBy: ada.id, catches: 0 });
    for (const p of [ada, bob, cat, dan]) expect(view(p).game.waiting).toMatchObject([{ id: bob.id, held: 0 }]);
    expect(distance(view(cat).game.waiting[0], spot)).toBeLessThan(1);

    stand(cat, at(110), 9);
    expect(held(cat)).toEqual([0.9]);
    expect(bob.role).toBe('out');
    stand(cat, at(110), 1);
    expect(about(bob)).toMatchObject({ role: 'runner', waiting: false, caughtAt: null, caughtBy: null, caughtHow: null });
    expect(view(cat).game.waiting).toEqual([]);
    expect(bob.tag).toMatch(/^\d{4}$/);
    expect(view(bob).you).toMatchObject({ role: 'runner', tag: bob.tag, safeUntil: now + 20_000 });
    expect(about(ada).catches).toBe(1);
  });

  it('never lets a hunter tell that anyone has come to help', () => {
    /** Everything the hunters, and people who are out for good, are told each second while Cat is in one place or another. */
    const told = (where: LatLng) => {
      now = 1_700_000_000_000;
      game = new Game(Game.create('BCDFG', 'key', false, now), seeded(7));
      ada = game.join('Ada', 'key', now);
      bob = game.join('Bob', undefined, now);
      cat = game.join('Cat', undefined, now);
      const names = new Map<string, string>();
      const eve = game.join('Eve', undefined, now);
      const fay = game.join('Fay', undefined, now);
      send(ada, { t: 'pin', id: eve.id, pin: 'hunter' });
      catchBob({ hunters: 2, objectives: 3 });
      send(ada, { t: 'role', id: fay.id, role: 'out' });
      const late = game.join('Late', undefined, now);
      for (const p of game.d.players) names.set(p.id, p.name);
      game.outbox = [];
      const all: string[] = [];
      for (let i = 0; i < 9; i++) {
        game.fresh.clear();
        game.dirty = false;
        stand(cat, where, 1);
        all.push(JSON.stringify([game.dirty, ...[ada, eve, fay, late].map((p) => [view(p), events(p), game.fresh.has(p.id)])]));
      }
      const cats = [held(cat), kinds(cat)];
      return { cats, all: all.map((t) => [...names].reduce((u, [id, name]) => u.replaceAll(id, name), t)) };
    };
    const there = told(spot);
    const away = told(far);
    expect(there.cats).toEqual([[0.9], ['freeing']]);
    expect(away.cats).toEqual([[0], []]);
    expect(there.all).toEqual(away.all);
    expect(there.all.join()).not.toContain('freeing');
  });

  it('tells hunters that it happened, but not who did it', () => {
    catchBob();
    stand(cat, spot, 10);
    expect(events(cat).slice(-2)).toEqual([{ kind: 'freeing', id: bob.id, by: cat.id }, { kind: 'freed', id: bob.id, by: cat.id }]);
    // Someone may be looking over Bob's shoulder while he waits.
    expect(events(bob).slice(-2)).toEqual([{ kind: 'freeing', id: bob.id, by: null }, { kind: 'freed', id: bob.id, by: cat.id }]);
    expect(events(ada).at(-1)).toEqual({ kind: 'freed', id: bob.id, by: null });
    expect(kinds(ada)).not.toContain('freeing');
    expect(about(cat).points).toBe(0);
  });

  it('gives a caught runner no more than their own side may know, and not where the free ones are', () => {
    catchBob({ huntersLive: false });
    send(ada, { t: 'role', id: dan.id, role: 'out' });
    stand(cat, spot, 5);
    expect(view(bob).live).toEqual({});
    expect(Object.keys(view(cat).live)).toEqual([]);
    expect(held(bob)).toEqual([0.5]);
    expect(held(dan)).toEqual([0]);
    go(cat, far);
    wait(55);
    // Pings of hunters, like any runner here, and none of Cat. Dan is out for good, and sees what hunters see.
    expect(Object.keys(view(bob).pings)).toEqual([ada.id]);
    expect(Object.keys(view(dan).pings)).toEqual([cat.id]);
    expect(view(bob).you.lastPing).toBeNull();
    expect(view(ada).pings[bob.id]).toBeUndefined();

    // Two people waiting are told about themselves only.
    send(ada, { t: 'role', id: dan.id, role: 'runner' });
    go(dan, at(300));
    send(ada, { t: 'catch', tag: dan.tag });
    stand(cat, spot, 4);
    expect(held(cat)).toEqual([0.4, 0]);
    expect(held(dan)).toEqual([0, 0]);
  });

  it('does not show a caught runner where a free one is, even one the hunters can see', () => {
    catchBob({ grace: 5, penalty: 'reveal' });
    for (let i = 0; i < 12; i++) {
      go(cat, at(5000));
      wait(1);
    }
    expect(Object.keys(view(ada).live)).toContain(cat.id);
    expect(Object.keys(view(bob).live)).toEqual([ada.id]);
    // Somebody who needs help is for everyone to see.
    send(cat, { t: 'pause', help: true });
    expect(Object.keys(view(bob).live)).toContain(cat.id);
  });

  it('allows for poor GPS, drains slowly, and ignores hunters and phones that went quiet', () => {
    catchBob();
    stand(cat, at(125), 5);
    expect(held(cat)).toEqual([0]);
    stand(cat, at(125), 6, 24);
    expect(held(cat)).toEqual([0.6]);
    go(cat, far);
    wait(6);
    expect(held(cat)).toEqual([0.4]);
    wait(20);
    expect(held(cat)).toEqual([0]);
    stand(ada, spot, 15);
    expect(held(cat)).toEqual([0]);
    go(cat, spot);
    cat.fix!.at = now - 29_000;
    wait(8);
    expect(bob.role).toBe('out');
    expect(held(cat)[0]).toBeLessThan(0.1);
  });

  it('says how it is going four times, and that it has begun only now and then', () => {
    catchBob();
    let updates = 0;
    for (let i = 0; i < 9; i++) {
      game.fresh.clear();
      stand(dan, spot, 1);
      if (!game.fresh.size) continue;
      updates++;
      expect([...game.fresh].sort()).toEqual([bob.id, cat.id, dan.id].sort());
    }
    expect(updates).toBe(4);
    game.outbox = [];
    // In and out of range, over and over.
    for (let i = 0; i < 15; i++) {
      stand(dan, far, i ? 3 : 30);
      stand(dan, spot, 1);
    }
    expect(kinds(dan).filter((k) => k === 'freeing').length).toBeLessThanOrEqual(3);
  });

  it('stands still through a pause', () => {
    catchBob();
    stand(cat, spot, 5);
    send(ada, { t: 'pause' });
    stand(cat, spot, 100);
    expect(held(cat)).toEqual([0.5]);
    send(ada, { t: 'carryOn' });
    stand(cat, spot, 5);
    expect(bob.role).toBe('runner');
    send(ada, { t: 'pause' });
    wait(60);
    expect(view(bob).you.safeUntil).not.toBeNull();
    send(ada, { t: 'carryOn' });
    expect(() => send(ada, { t: 'catch', tag: bob.tag })).toThrow(/Wait 20 seconds/);
  });

  it('keeps them safe for twenty seconds, and tells the hunter so', () => {
    catchBob();
    stand(cat, spot, 10);
    const { misses } = ada;
    expect(() => send(ada, { t: 'catch', tag: bob.tag })).toThrow('Bob was only just set free. Wait 20 seconds.');
    expect(() => send(bob, { t: 'caught' })).toThrow('You cannot be caught for another 20 seconds.');
    wait(19);
    expect(() => send(ada, { t: 'catch', tag: bob.tag })).toThrow('Wait 1 second.');
    expect(ada.misses).toBe(misses);
    expect(bob.role).toBe('runner');
    // Cat did the work, and is as easy to catch as ever.
    send(ada, { t: 'catch', tag: cat.tag });
    expect(cat.wait).not.toBeNull();
    wait(1);
    expect(view(bob).you.safeUntil).toBeNull();
    send(ada, { t: 'catch', tag: bob.tag });
    expect(about(ada).catches).toBe(3);
  });

  it('is won by the hunters only when everyone is caught at once', () => {
    catchBob();
    send(ada, { t: 'catch', tag: cat.tag });
    go(dan, spot);
    stand(dan, spot, 10);
    expect(bob.role).toBe('runner');
    send(ada, { t: 'catch', tag: dan.tag });
    expect(game.running).toBe(true);
    go(bob, at(200, 0));
    wait(20);
    send(ada, { t: 'catch', tag: bob.tag });
    expect(game.d).toMatchObject({ phase: 'ended', winner: 'hunters' });
    expect(view(ada).game.waiting).toEqual([]);
    expect(Object.fromEntries(view(ada).players.map((p) => [p.name, p.points]))).toEqual({ Ada: 4, Bob: 0, Cat: 0, Dan: 1 });
  });

  it('does not let two friends set each other free for ever', () => {
    catchBob();
    stand(cat, spot, 10);
    // Nobody can catch Bob now, so nor can he undo the next catch from right beside the hunter.
    send(ada, { t: 'catch', tag: cat.tag });
    stand(bob, spot, 19);
    expect(held(dan)).toEqual([0]);
    expect(cat.role).toBe('out');
    // After that he is a runner like any other.
    stand(bob, spot, 10);
    expect(cat.role).toBe('runner');
  });

  it('gives points for getting away to those who are free at the end', () => {
    catchBob();
    // Both were there, so both helped.
    for (let i = 0; i < 10; i++) {
      go(cat, spot);
      go(dan, spot);
      wait(1);
    }
    for (const p of [bob, cat]) go(p, far);
    send(ada, { t: 'catch', tag: dan.tag });
    wait(620);
    expect(game.d).toMatchObject({ phase: 'ended', winner: 'runners' });
    expect(Object.fromEntries(view(ada).players.map((p) => [p.name, p.points]))).toEqual({ Ada: 2, Bob: 3, Cat: 4, Dan: 1 });
  });

  it('leaves the objectives to decide when there are any', () => {
    catchBob({ objectives: 3 });
    stand(cat, spot, 10);
    expect(bob.role).toBe('runner');
    wait(620);
    expect(game.d.winner).toBe('hunters');
  });

  it('is only for people who were caught: leaving, the host and the zone are for good', () => {
    catchBob({ penalty: 'out', grace: 5 });
    go(cat, at(700));
    wait(7);
    expect(cat).toMatchObject({ role: 'out', caughtHow: 'zone', wait: null });
    expect(events(ada)).toContainEqual({ kind: 'caught', id: cat.id, by: null, how: 'zone', waiting: false });
    // The host can also call it a day for someone who is waiting.
    send(ada, { t: 'role', id: bob.id, role: 'out' });
    expect(bob).toMatchObject({ role: 'out', caughtHow: 'host', wait: null });
    expect(about(ada).catches).toBe(1);
    stand(dan, spot, 15);
    expect(bob.role).toBe('out');
    expect(game.running).toBe(true);
  });

  it('forgets someone who leaves while they wait, or whom the host puts elsewhere', () => {
    catchBob();
    send(ada, { t: 'catch', tag: cat.tag });
    send(bob, { t: 'leave' });
    expect(view(dan).game.waiting.map((w) => w.id)).toEqual([cat.id]);
    stand(dan, spot, 15);
    expect(bob.role).toBe('out');
    // A mistake put right is not a rescue, and not a catch either.
    send(ada, { t: 'role', id: cat.id, role: 'runner' });
    expect(cat).toMatchObject({ role: 'runner', caughtAt: null, wait: null });
    expect(about(ada).catches).toBe(1);
    expect(game.d.freed).toEqual([]);
    send(ada, { t: 'catch', tag: cat.tag });
    send(ada, { t: 'role', id: cat.id, role: 'hunter' });
    expect(cat).toMatchObject({ role: 'hunter', wait: null });
    expect(view(dan).game.waiting).toEqual([]);
  });

  it('gives compass-only hunters no spot, only the names', () => {
    catchBob({ compassOnly: true });
    expect(view(ada).game.waiting).toEqual([]);
    expect(about(bob).waiting).toBe(true);
    expect(view(cat).game.waiting).toHaveLength(1);
    expect(view(bob).game.waiting).toHaveLength(1);
    send(ada, { t: 'role', id: dan.id, role: 'out' });
    expect(view(dan).game.waiting).toEqual([]);
    // The direction is to somebody they can still catch.
    go(cat, at(400));
    go(ada, at(0));
    wait(58);
    expect(view(ada).you.lead).toMatchObject({ bearing: 90, metres: 400 });
    expect(view(game.join('Eve', undefined, now)).game.waiting).toEqual([]);
  });

  it('tells someone who only has the code nothing about where people wait', () => {
    catchBob();
    expect(view(game.join('Eve', undefined, now)).game.waiting).toEqual([]);
  });

  it('keeps caught runners on their own side for messages, calls and marks', () => {
    catchBob();
    game.outbox = [];
    send(bob, { t: 'text', to: 'team', text: 'no hunters near me' });
    send(cat, { t: 'text', to: 'team', text: 'coming' });
    send(ada, { t: 'text', to: 'team', text: 'watch Bob' });
    expect(game.linesFor(bob).map((l) => l.text)).toEqual(['no hunters near me', 'coming']);
    expect(game.linesFor(ada).map((l) => l.text)).toEqual(['watch Bob']);
    send(bob, { t: 'say', what: 'clear' });
    expect(events(cat)).toEqual([{ kind: 'said', id: bob.id, what: 'clear' }]);
    expect(events(ada)).toEqual([]);
    now += 2000;
    send(cat, { t: 'mark', at: at(150) });
    expect(Object.keys(view(bob).marks)).toEqual([cat.id]);
    expect(view(ada).marks).toEqual({});
    // Someone who is out for good is on neither side.
    send(ada, { t: 'role', id: dan.id, role: 'out' });
    expect(game.reaches(cat, 'team', dan)).toBe(false);
    expect(game.reaches(bob, 'team', cat)).toBe(true);
    expect(game.reaches(bob, 'team', ada)).toBe(false);
  });

  it('gives power-ups back unspent, and lets nobody use them or loot while they wait', () => {
    dan = game.join('Dan', undefined, now);
    begin({ rescue: true, powerups: 2, drops: true });
    wait(31);
    go(cat, spot);
    go(dan, far);
    go(bob, spot);
    send(bob, { t: 'ghost' });
    send(ada, { t: 'catch', tag: bob.tag });
    expect(() => send(bob, { t: 'decoy', at: at(50) })).toThrow(/Only runners/);
    game.d.drop = { ...spot, at: now, until: now + 500_000 };
    now += 1000;
    go(bob, spot);
    expect(game.d.drop).not.toBeNull();
    game.d.drop = null;
    stand(cat, spot, 10);
    // The one that was ready to go is gone.
    expect(view(bob).you).toMatchObject({ powerups: { ghost: 1, decoy: 2, scan: 0 }, armed: null });
  });

  it('waits where they were caught, wherever they go, and copes with phones that were quiet', () => {
    catchBob();
    now += 1000;
    go(bob, far);
    expect(distance(view(cat).game.waiting[0], spot)).toBeLessThan(1);
    // Nothing from Cat for a while, so it goes by the hunter who caught them.
    wait(31);
    go(ada, at(250));
    send(ada, { t: 'catch', tag: cat.tag });
    expect(distance(view(dan).game.waiting[1], at(250))).toBeLessThan(1);
    // Nobody knows where Dan's phone is, until it says.
    send(ada, { t: 'role', id: bob.id, role: 'runner' });
    dan.fix = ada.fix = null;
    send(ada, { t: 'catch', tag: dan.tag });
    expect(about(dan).waiting).toBe(true);
    expect(view(bob).game.waiting.map((w) => w.id)).toEqual([cat.id]);
    go(dan, at(300));
    expect(distance(view(bob).game.waiting[1], at(300))).toBeLessThan(1);
  });

  it('keeps every catch for the replay, through a pause', () => {
    catchBob();
    const caught = now - 1000;
    stand(cat, spot, 5);
    send(ada, { t: 'pause' });
    wait(100);
    send(ada, { t: 'carryOn' });
    stand(cat, spot, 5);
    expect(game.freed()).toEqual([{ id: bob.id, by: ada.id, at: caught + 100_000, until: now }]);
    send(ada, { t: 'end' });
    send(ada, { t: 'again' });
    send(ada, { t: 'start' });
    expect(game.freed()).toEqual([]);
  });

  it('works in practice, with bots that help each other and hunters who move on', () => {
    let freed = 0;
    for (const seed of [1, 2, 3, 4]) {
      game = new Game(Game.create('BCDFG', 'key', true, now), seeded(seed * 5e8));
      ada = game.join('Ada', 'key', now);
      send(ada, { t: 'zone', zone: { type: 'circle', center: CENTER, radius: 200 } });
      send(ada, { t: 'settings', patch: { rescue: true, infection: false, duration: 10 } });
      send(ada, { t: 'pin', id: ada.id, pin: 'runner' });
      send(ada, { t: 'start' });
      go(ada, at(0));
      wait(16);
      send(ada, { t: 'caught' });
      wait(620);
      expect(game.d.phase).toBe('ended');
      freed += game.d.freed.length;
      const { catches } = game.d.players.find((p) => p.startRole === 'hunter')!;
      expect(game.d.freed.filter((f) => f.by).length).toBeLessThanOrEqual(catches);
    }
    expect(freed).toBeGreaterThanOrEqual(4);
  });

  it('tells you when the bot you reach was only just set free', () => {
    game = new Game(Game.create('BCDFG', 'key', true, now), seeded(3));
    ada = game.join('Ada', 'key', now);
    send(ada, { t: 'zone', zone: { type: 'circle', center: CENTER, radius: 200 } });
    send(ada, { t: 'settings', patch: { rescue: true, infection: false } });
    send(ada, { t: 'pin', id: ada.id, pin: 'hunter' });
    send(ada, { t: 'start' });
    wait(16);
    const [one, two] = game.d.players.filter((p) => p.role === 'runner');
    for (const p of game.d.players) if (p.bot) p.fix = { ...far, acc: 5, at: now };
    one.fix = { ...spot, acc: 5, at: now };
    one.safeUntil = now + 5000;
    go(ada, spot);
    expect(() => send(ada, { t: 'catch' })).toThrow(`${one.name} was only just set free. Wait 5 seconds.`);
    two.fix = { ...spot, acc: 5, at: now };
    send(ada, { t: 'catch' });
    expect([one.role, two.role]).toEqual(['runner', 'out']);
  });
});

it('carries on a game saved before rescues', () => {
  begin();
  wait(31);
  send(ada, { t: 'catch', tag: bob.tag });
  const old = JSON.parse(JSON.stringify(game.d));
  delete old.freed;
  delete old.settings.rescue;
  for (const p of old.players) for (const key of ['wait', 'safeUntil', 'rescues']) delete p[key];
  game = new Game(old, seeded(1));
  [ada, bob, cat] = game.d.players;
  for (let i = 0; i < 15; i++) {
    go(cat, at(100));
    wait(1);
  }
  expect(bob.role).toBe('out');
  expect(view(cat).game.waiting).toEqual([]);
  expect(view(bob).you.safeUntil).toBeNull();
  wait(600);
  expect(Object.fromEntries(view(ada).players.map((p) => [p.name, p.points]))).toEqual({ Ada: 1, Bob: 0, Cat: 3 });
});
