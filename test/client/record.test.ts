import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearTally, countGame, inFull, inShort, readTally } from '../../src/client/record';
import { offset } from '../../src/shared/geo';
import type { PublicPlayer, Replay, StateMsg, Track } from '../../src/shared/protocol';

const saved = vi.hoisted(() => {
  vi.stubGlobal('navigator', { language: 'en-GB' });
  return new Map<string, string>();
});
vi.mock('../../src/client/net', () => ({ net: {} }));
vi.mock('../../src/client/platform', () => ({
  store: {
    get: (key: string, fallback: unknown) => (saved.has(key) ? JSON.parse(saved.get(key)!) : fallback),
    set: (key: string, value: unknown) => void saved.set(key, JSON.stringify(value)),
  },
}));

const MIN = 60_000;
const player = (id: string, startRole: string, more: Partial<PublicPlayer> = {}) =>
  ({ id, name: id, startRole, role: startRole, catches: 0, distance: 0, caughtAt: null, caughtBy: null, caughtHow: null, ...more }) as PublicPlayer;
/** The nth game this phone was in, ten minutes long unless told otherwise. */
const game = (n: number, me: PublicPlayer, more: { game?: object; others?: PublicPlayer[]; long?: number } = {}) => {
  const startedAt = n * 100 * MIN;
  return {
    you: { id: me.id }, players: [me, ...(more.others ?? [])],
    game: { code: 'QKWRZ', phase: 'ended', practice: false, winner: 'runners', startedAt, hideUntil: startedAt, endedAt: startedAt + (more.long ?? 10) * MIN, ...more.game },
  } as unknown as StateMsg;
};
const count = (s: StateMsg, replay: Replay | null = null) => countGame(s, replay);
/** One point every five seconds from the start of the nth game, at these distances from one spot. */
const route = (n: number, ...metres: number[]): Track => metres.map((m, i) => {
  const p = offset({ lat: 51.5, lng: -0.16 }, m, 90);
  return [n * 100 * MIN + i * 5000, p.lat, p.lng];
});
const replay = (tracks: Replay['tracks']) => ({ tracks }) as Replay;

beforeEach(() => saved.clear());

describe('your record', () => {
  it('adds up games as a runner and as a hunter', () => {
    count(game(1, player('me', 'runner', { distance: 1200 })));
    count(game(2, player('me', 'runner', { distance: 3400, caughtAt: 204 * MIN, caughtHow: 'tag', role: 'hunter', catches: 1 })));
    count(game(3, player('me', 'hunter', { distance: 800, catches: 2 }), { game: { winner: 'hunters' } }));
    expect(readTally()).toMatchObject({ games: 3, won: 3, away: 1, catches: 3, total: 5400, far: 3400, free: 10 * MIN });
  });

  it('counts nobody as away when the hunters won, even if they were never caught', () => {
    count(game(1, player('me', 'runner'), { game: { winner: 'hunters' } }));
    expect(readTally()).toMatchObject({ games: 1, won: 0, away: 0 });
  });

  it('counts a game once, however often its results come, and every round with the same code', () => {
    const one = game(1, player('me', 'hunter', { catches: 2 }));
    for (let i = 0; i < 3; i++) count(one);
    count(game(2, player('me', 'hunter', { catches: 1 })));
    count(one);
    expect(readTally()).toMatchObject({ games: 2, catches: 3 });
  });

  it('leaves out practice, games still on, and games watched or left', () => {
    count(game(1, player('me', 'runner'), { game: { practice: true } }));
    count(game(2, player('me', 'runner'), { game: { phase: 'active' } }));
    count(game(3, player('me', 'out')));
    count(game(4, player('me', 'runner', { role: 'out', caughtAt: 401 * MIN, caughtHow: 'left' })));
    count({ ...game(5, player('me', 'runner')), players: [] });
    expect(readTally().games).toBe(0);
    expect(saved.size).toBe(0);
  });

  it('says one best at most, never for a first game, and the same one after a reload', () => {
    const ran = (n: number, distance: number, long: number) => game(n, player('me', 'runner', { distance }), { long });
    expect(count(ran(1, 1000, 10))).toBeNull();
    expect(count(ran(2, 900, 8))).toBeNull();
    expect(count(ran(3, 2000, 20))).toBe('far');
    expect(count(ran(3, 2000, 20))).toBe('far');
    expect(count(ran(4, 100, 30))).toBe('free');
    // An older game has had its say.
    expect(count(ran(3, 2000, 20))).toBeNull();
  });

  it('does not call a first time as a runner a best', () => {
    count(game(1, player('me', 'hunter')));
    expect(count(game(2, player('me', 'runner', { distance: 500 })))).toBeNull();
  });

  it('finds your own closest shave, not the one of the game, once the replay is here', () => {
    // Someone else had a closer one, and one friend came closer still but was only caught later.
    const others = (n: number) => [player('h', 'hunter'), player('r', 'runner'), player('c', 'runner', { role: 'hunter', caughtAt: (n * 100 + 5) * MIN })];
    const tracks = (n: number, mine: number) => replay({
      h: route(n, 0, 0, 0, 0, 0), r: route(n, 100, 100, 3, 100, 100), c: route(n, 100, 100, mine, 100, 100), me: route(n, 100, 100, mine, 100, 100),
    });
    const one = game(1, player('me', 'runner'), { others: others(1) });
    count(one);
    expect(readTally().near).toBeNull();
    expect(count(one, tracks(1, 30))).toBeNull();
    expect(readTally().near).toBeCloseTo(30, 0);
    const two = game(2, player('me', 'runner'), { others: others(2) });
    expect(count(two)).toBeNull();
    expect(count(two, tracks(2, 12))).toBe('near');
    expect(count(two, tracks(2, 12))).toBe('near');
    expect(readTally()).toMatchObject({ games: 2, near: expect.closeTo(12, 0) });
  });

  it('counts a caught runner coming close only once they were a hunter', () => {
    const c = player('c', 'runner', { role: 'hunter', caughtAt: 100 * MIN + 14_000 });
    const near = (mine: number[]) => {
      saved.clear();
      count(game(1, player('me', 'runner'), { others: [c] }), replay({ c: route(1, 0, 0, 0, 0, 0, 0, 0, 0), me: route(1, ...mine) }));
      return readTally().near;
    };
    expect(near([100, 5, 100, 100, 100, 100, 100, 100])).toBeNull();
    expect(near([100, 5, 100, 100, 100, 25, 100, 100])).toBeCloseTo(25, 0);
  });

  it('starts again when cleared, without counting an old game twice', () => {
    const one = game(1, player('me', 'runner', { distance: 500 }));
    count(one);
    clearTally();
    expect(readTally().games).toBe(0);
    expect(count(one, replay({}))).toBeNull();
    expect(readTally()).toMatchObject({ games: 0, total: 0 });
    expect(count(game(2, player('me', 'runner', { distance: 900 })))).toBeNull();
    expect(readTally()).toMatchObject({ games: 1, total: 900 });
  });

  it('survives broken or older saved data, and goes on counting', () => {
    for (const bad of [null, 7, 'x', [], {}, { games: 'many', far: null, near: -4, seen: 'QKWRZ', last: 3 },
      { games: -1, total: 1e999, seen: [1, null], last: { id: 4, best: 'toString' } }]) {
      saved.set('record', JSON.stringify(bad));
      expect(inFull(readTally())).toEqual([]);
      count(game(1, player('me', 'hunter', { catches: 1 })), replay({}));
      expect(readTally()).toMatchObject({ games: 1, catches: 1 });
    }
    saved.set('record', JSON.stringify({ games: 4, far: 'broken', catches: 2 }));
    expect(inFull(readTally())).toEqual([['Games', '4'], ['Catches', '2']]);
    const last = { id: 'QKWRZ 1', best: 'toString', replayed: 1 };
    saved.set('record', JSON.stringify({ games: 4, last }));
    expect(readTally().last).toEqual({ id: 'QKWRZ 1', best: null, replayed: false });
  });

  it('puts it in a few words, and leaves out what is still nothing', () => {
    const tally = (more: object) => ({ ...readTally(), ...more });
    expect(inShort(tally({ games: 7, catches: 12, total: 18_200 }))).toBe('7 games, 12 catches, 18 km');
    expect(inShort(tally({ games: 1, catches: 1 }))).toBe('1 game, 1 catch');
    expect(inFull(tally({ games: 7, won: 4, away: 3, catches: 12, far: 3400, total: 18_200, free: 1_450_000, near: 6 }))).toEqual([
      ['Games', '7'], ['Won', '4'], ['Got away', '3'], ['Catches', '12'],
      ['Furthest in one game', '3.4 km'], ['Distance in all', '18 km'], ['Longest time free', '24:10'], ['Closest shave', '6 m'],
    ]);
    expect(inFull(tally({ games: 1 }))).toEqual([['Games', '1']]);
  });
});
