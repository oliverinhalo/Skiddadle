import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LogEntry, PublicPlayer, Replay, StateMsg, Track } from '../../src/shared/protocol';
import { DEFAULTS, mergeSettings } from '../../src/shared/settings';

const { saved, room } = vi.hoisted(() => {
  vi.stubGlobal('navigator', { language: 'en-GB' });
  return { saved: new Map<string, string>(), room: { left: Infinity } };
});
vi.mock('../../src/client/net', () => ({ net: {} }));
vi.mock('../../src/client/platform', () => ({
  store: {
    get: (key: string, fallback: unknown) => (saved.has(key) ? JSON.parse(saved.get(key)!) : fallback),
    set: (key: string, value: unknown) => {
      const text = JSON.stringify(value);
      const others = [...saved].reduce((sum, [k, v]) => (k === key ? sum : sum + v.length), 0);
      if (others + text.length > room.left) return false;
      saved.set(key, text);
      return true;
    },
    drop: (key: string) => void saved.delete(key),
  },
}));
const { forgetGames, keepGame, pastCount, pastGames, won } = await import('../../src/client/history');
const { fateOf, headline, logLines } = await import('../../src/client/log');
const { rivals } = await import('../../src/client/rivals');

const MIN = 60_000;
const player = (id: string, startRole: string, more: Partial<PublicPlayer> = {}) =>
  ({ id, name: id, startRole, role: startRole, catches: 0, distance: 0, caughtAt: null, caughtBy: null, caughtHow: null, caughtProof: null, team: null, ...more }) as PublicPlayer;
/** The nth game: Me ran, Ada hunted. */
const game = (n: number, more: { game?: object; me?: Partial<PublicPlayer>; others?: PublicPlayer[] } = {}) => ({
  you: { id: 'Me' }, players: [player('Me', 'runner', more.me), player('Ada', 'hunter', { catches: 1 }), ...(more.others ?? [])],
  game: {
    code: 'QKWRZ', phase: 'ended', practice: false, winner: 'runners', teams: null, settings: DEFAULTS, startedAt: n * 100 * MIN, endedAt: n * 100 * MIN + 10 * MIN,
    zone: { type: 'circle', center: { lat: 51.5, lng: -0.16 }, radius: 300 }, ...more.game,
  },
}) as unknown as StateMsg;
const track = (points: number): Track => Array.from({ length: points }, (_, i) => [i * 1000, 51.5 + i / 1e6, -0.16]);
const replay = (tracks: Replay['tracks'], log: LogEntry[] = []) => ({ tracks, freed: [], log }) as unknown as Replay;

beforeEach(() => {
  saved.clear();
  room.left = Infinity;
});

describe('past games', () => {
  it('keeps the result at once, and what happened when it comes, as one game', () => {
    keepGame(game(1), null);
    expect(pastGames()).toMatchObject([{ id: 'QKWRZ 6600000', me: 'Me', winner: 'runners', log: [], route: [] }]);
    const log: LogEntry[] = [{ kind: 'released', at: 101 * MIN }];
    keepGame(game(1), replay({ Me: track(3) }, log));
    // Seen again without its replay, nothing is lost.
    keepGame(game(1), null);
    expect(pastGames()).toMatchObject([{ log, route: [[51.5, -0.16], [51.5, -0.16], [51.5, -0.16]] }]);
    keepGame(game(2), null);
    expect(pastGames().map((g) => g.endedAt)).toEqual([210 * MIN, 110 * MIN]);
  });

  it('keeps what a referee saw as no win and no loss, and nothing for whoever came late', () => {
    keepGame(game(1, { me: { startRole: 'out', pin: 'referee' } }), null);
    const [past] = pastGames();
    expect(won(past)).toBeNull();
    expect(fateOf(past.players.find((p) => p.id === 'Me')!, past)).toBe('Referee');
    expect(rivals([past])).toEqual([]);
    keepGame(game(2, { me: { startRole: 'out', pin: 'auto' } }), null);
    expect(pastCount()).toBe(1);
  });

  it('never keeps where anybody else was', () => {
    keepGame(game(1), replay({ Me: track(3), Ada: [[0, 48.8584, 2.2945]] }));
    expect([...saved.values()].join()).not.toContain('48.85');
  });

  it('leaves out games still on, and games only watched', () => {
    keepGame(game(1, { game: { phase: 'active' } }), null);
    keepGame(game(1, { me: { startRole: 'out' } }), null);
    expect(pastCount()).toBe(0);
  });

  it('keeps a long route short, from its first point to its last', () => {
    keepGame(game(1), replay({ Me: track(9000) }));
    const [{ route }] = pastGames();
    expect(route.length).toBe(400);
    expect([route[0], route.at(-1)]).toEqual([[51.5, -0.16], [51.509, -0.16]]);
  });

  it('keeps the last hundred, and drops the oldest when the phone is full', () => {
    for (let n = 1; n <= 103; n++) keepGame(game(n), null);
    expect(pastCount()).toBe(100);
    expect(saved.size).toBe(101);
    expect(pastGames().at(-1)!.startedAt).toBe(400 * MIN);

    room.left = [...saved.values()].reduce((sum, v) => sum + v.length, 0);
    keepGame(game(104), replay({ Me: track(300) }));
    expect(pastGames()[0].startedAt).toBe(104 * 100 * MIN);
    expect(pastCount()).toBeLessThan(100);
    expect(saved.size).toBe(pastCount() + 1);
    // No room at all is no reason to list a game that is not there.
    forgetGames();
    room.left = 50;
    keepGame(game(105), null);
    expect([pastCount(), pastGames()]).toEqual([0, []]);
  });

  it('forgets one, or all', () => {
    for (const n of [1, 2, 3]) keepGame(game(n), null);
    forgetGames(['QKWRZ 12600000']);
    expect(pastGames().map((g) => g.startedAt / MIN)).toEqual([300, 100]);
    forgetGames();
    expect([...saved]).toEqual([['history', '[]']]);
  });

  it('puts them back where they were, also after another one was played', () => {
    for (const n of [1, 2, 3]) keepGame(game(n), null);
    const before = pastGames();
    const undo = forgetGames(['QKWRZ 12600000']);
    expect(pastCount()).toBe(2);
    undo();
    expect(pastGames()).toEqual(before);
    const undoAll = forgetGames();
    keepGame(game(4), null);
    undoAll();
    expect(pastGames().map((g) => g.startedAt / MIN)).toEqual([400, 300, 200, 100]);
  });

  it('passes over whatever is damaged', () => {
    for (const n of [1, 2, 3]) keepGame(game(n), null);
    saved.set('history.QKWRZ 12600000', '{"id":"QKWRZ 12600000"}');
    saved.set('history.QKWRZ 18600000', 'null');
    expect(pastGames()).toHaveLength(1);
    saved.set('history', '"oops"');
    expect(pastGames()).toEqual([]);
  });

  it('knows whether you won, from the side you began on', () => {
    keepGame(game(1, { me: { startRole: 'runner', role: 'hunter' }, game: { winner: 'hunters' } }), null);
    keepGame(game(2, { me: { startRole: 'hunter' }, game: { winner: 'hunters' } }), null);
    expect(pastGames().map(won)).toEqual([true, false]);
  });
});

describe('the log in words', () => {
  const people = [player('Ada', 'hunter', { catches: 2 }), player('Bob', 'runner'), player('Cat', 'runner')];
  const lines = (log: object[], more: object = {}) =>
    logLines({ log: log.map((e, i) => ({ at: 1000 * (i + 1), ...e })) as LogEntry[], players: people, teams: [{ name: 'Blue' }, { name: 'The Badgers' }], startedAt: 0, endedAt: 90_000, winner: 'hunters', practice: false, ...more });
  const texts = (log: object[], more?: object) => lines(log, more).slice(1, -1).map((l) => l.text);

  it('starts with the start and ends with who won', () => {
    expect(lines([])).toEqual([{ at: 0, text: 'The game began' }, { at: 90_000, text: 'The hunters won', side: 'hunter', big: true }]);
    expect(lines([], { winner: 'runners' }).at(-1)).toMatchObject({ text: 'The runners won', side: 'runner' });
  });

  it('has words for everything that can happen', () => {
    expect(texts([
      { kind: 'released' }, { kind: 'closing' },
      { kind: 'caught', id: 'Bob', by: 'Ada', how: 'tag', proof: 'phones' }, { kind: 'caught', id: 'Bob', by: 'Ada', how: 'tag', proof: 'yes' },
      { kind: 'caught', id: 'Cat', by: null, how: 'zone', proof: null }, { kind: 'freed', id: 'Bob', by: 'Cat' },
      { kind: 'taken', id: 'Bob', left: 2 }, { kind: 'taken', id: 'Cat', left: 0 },
      { kind: 'side', id: 'Cat', role: 'hunter' }, { kind: 'side', id: 'Cat', role: 'out' }, { kind: 'left', id: 'Zed' },
      { kind: 'scan', id: 'Ada' }, { kind: 'ghost', id: 'Bob' }, { kind: 'decoy', id: 'Bob' },
      { kind: 'exposed', id: 'Bob' }, { kind: 'exposed', id: 'Bob', off: true }, { kind: 'exposed', id: 'Bob', lingers: true }, { kind: 'looted', id: 'Bob', what: 'ghost' },
      { kind: 'paused', id: 'Ada', help: false }, { kind: 'paused', id: 'Bob', help: true }, { kind: 'resumed' }, { kind: 'wiped', team: 1 },
      { kind: 'quiet', id: 'Bob' }, { kind: 'heard', id: 'Bob' }, { kind: 'surprise', what: 'fog' },
    ])).toEqual([
      'The hunters set off', 'The zone began to close',
      'Ada caught Bob, phones side by side', 'Ada caught Bob',
      'The zone got Cat', 'Cat set Bob free',
      'Bob took an objective, 2 to go', 'Cat took an objective, the last one',
      'Cat was made a hunter by the host', 'Cat was taken out by the host', 'Someone left',
      'Ada used a scan', 'Bob slipped a ping', 'Bob sent the hunters to a decoy',
      'Bob was outside the zone, for hunters to see', 'Bob was somewhere off limits, for hunters to see', 'Bob stayed in one place for too long, for hunters to see', 'Bob took the supply drop: a ghost',
      'Ada paused the game', 'Bob asked for help', 'The game went on', 'Everyone in The Badgers was caught',
      'Bob lost signal', 'Bob had signal again', 'Fog came up',
    ]);
    // In practice every catch is settled the same way.
    expect(texts([{ kind: 'caught', id: 'Bob', by: 'Ada', how: 'tag', proof: 'near' }], { practice: true })).toEqual(['Ada caught Bob']);
    // Phones keep games from when there were more ways to settle one.
    expect(texts([{ kind: 'caught', id: 'Bob', by: 'Ada', how: 'tag', proof: 'touch' }])).toEqual(['Ada caught Bob']);
  });

  it('says who the VIP was, and which catch was the one that counted', () => {
    const catches = (id: string, more: object = {}) => ({ kind: 'caught', id, by: 'Ada', how: 'tag', proof: 'near', ...more });
    expect(texts([{ kind: 'vip', id: 'Bob' }, catches('Cat'), catches('Bob')])).toEqual(['The VIP was Bob', 'Ada caught Cat by staying close', 'Ada caught Bob, the VIP']);
    // Cat was caught and set free before it was their turn.
    expect(texts([{ kind: 'vip', id: 'Bob' }, catches('Cat'), { kind: 'left', id: 'Bob' }, { kind: 'vip', id: 'Cat' }, catches('Cat', { how: 'zone', by: null })]))
      .toEqual(['The VIP was Bob', 'Ada caught Cat by staying close', 'Bob left', 'The VIP was Cat', 'The zone got Cat, the VIP']);
  });

  it('says how it went for each player', () => {
    const round = { players: people, startedAt: 0, winner: 'runners', practice: false };
    const caught = (more: Partial<PublicPlayer>) => fateOf(player('Bob', 'runner', { caughtAt: 200_000, caughtHow: 'tag', caughtBy: 'Ada', ...more }), round);
    expect(fateOf(people[0], round)).toBe('2 caught');
    expect(fateOf(people[1], round)).toBe('Got away');
    expect(fateOf(people[1], { ...round, winner: 'hunters' })).toBe('Not caught');
    expect(caught({})).toBe('Caught at 3:20 by Ada');
    expect(caught({ caughtProof: 'near' })).toBe('Caught at 3:20 by Ada, who stayed close');
    expect(caught({ caughtHow: 'zone', caughtBy: null })).toBe('Zone got them at 3:20');
    expect(caught({ caughtHow: 'left', caughtBy: null })).toBe('Left after 3:20');
  });
});

describe('past games played indoors', () => {
  const inside = (play: string) => mergeSettings(DEFAULTS, { indoors: true, play });

  it('keeps how it was played, and who won where no side does', () => {
    keepGame(game(1, { game: { settings: inside('tag'), zone: null, winners: ['Me'] }, me: { it: { time: 20_000, since: null } } }), null);
    const [past] = pastGames();
    expect(past).toMatchObject({ play: 'tag', winners: ['Me'], zone: null, place: null, route: [] });
    expect(won(past)).toBe(true);
    expect(fateOf(past.players[0], past)).toBe('It for 0:20');
    expect(headline(past)).toBe('Me wins');
  });

  it('knows who lost, whatever side they ended on', () => {
    keepGame(game(1, { game: { settings: inside('tag'), winners: ['Ada'] } }), null);
    expect(won(pastGames()[0])).toBe(false);
  });

  it('says nothing of any of it for a game outside', () => {
    keepGame(game(1, { game: { winners: null } }), null);
    expect(Object.keys(pastGames()[0])).not.toEqual(expect.arrayContaining(['play']));
    expect(headline(pastGames()[0])).toBe('Runners win');
  });
});
