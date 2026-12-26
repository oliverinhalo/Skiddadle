import { describe, expect, it } from 'vitest';
import { momentsOf, waitingAt } from '../src/client/moments';
import { offset } from '../src/shared/geo';
import type { PublicPlayer, Replay, Track } from '../src/shared/protocol';

const MID = { lat: 51.5073, lng: -0.1657 };
/** One point every five seconds, at these distances east of the middle. */
const line = (...metres: number[]): Track => metres.map((m, i) => {
  const p = offset(MID, m, 90);
  return [i * 5000, p.lat, p.lng];
});
const player = (id: string, startRole: 'hunter' | 'runner', more: Partial<PublicPlayer> = {}) =>
  ({ id, startRole, role: startRole, caughtAt: null, caughtBy: null, caughtHow: null, ...more }) as PublicPlayer;
const replay = (tracks: Replay['tracks'], freed: Replay['freed'] = []) => ({ tracks, freed }) as Replay;
const game = { hideUntil: 0, endedAt: 200_000 };

describe('moments', () => {
  it('finds a close shave, but not one from before they ever parted', () => {
    const players = [player('h', 'hunter'), player('r', 'runner')];
    const still = Array.from({ length: 8 }, () => 0);
    expect(momentsOf(game, players, replay({ h: line(...still), r: line(5, 10, 30, 80, 90, 20, 60, 100) }))).toMatchObject([
      { kind: 'shave', at: 25_000, runner: 'r', hunter: 'h', metres: expect.closeTo(20, 0) },
    ]);
    expect(momentsOf(game, players, replay({ h: line(...still), r: line(5, 10, 30, 80, 90, 95, 60, 100) }))).toEqual([]);
  });

  it('does not count the chase that ended in a catch', () => {
    const players = [player('h', 'hunter'), player('r', 'runner', { caughtAt: 40_000, caughtBy: 'h', caughtHow: 'tag' })];
    expect(momentsOf(game, players, replay({ h: line(0, 0, 0, 0, 0, 0, 0, 0, 0), r: line(200, 150, 100, 80, 70, 30, 20, 10, 2) }))).toMatchObject([
      { kind: 'first', at: 40_000, runner: 'r', hunter: 'h' },
    ]);
  });

  it('counts a caught runner as a hunter only from when they changed sides', () => {
    const cat = player('c', 'runner', { role: 'hunter', caughtAt: 20_000, caughtBy: 'h', caughtHow: 'tag' });
    const players = [player('h', 'hunter'), cat, player('r', 'runner')];
    const far = line(900, 900, 900, 900, 900, 900, 900, 900, 900);
    const found = momentsOf(game, players, replay({ h: far, c: line(0, 0, 0, 0, 0, 0, 0, 0, 0), r: line(100, 10, 100, 100, 100, 100, 25, 100, 100) }));
    expect(found.map((m) => [m.kind, m.at])).toEqual([['first', 20_000], ['shave', 30_000]]);
  });

  describe('when somebody was set free', () => {
    const freed = [{ id: 'r', by: 'h', at: 60_000, until: 90_000 }];
    const guard = line(...Array.from({ length: 41 }, () => 0));

    it('does not call the catch a close shave, nor starting out beside the hunter', () => {
      const players = [player('h', 'hunter'), player('r', 'runner')];
      // Chased and caught at 60 seconds, set free at 90 with the hunter 10 metres away, and gone for good.
      const chase = [200, 180, 160, 140, 120, 100, 80, 70, 65, 35, 20, 10, 2, 2, 2, 2, 2, 2, 2, 10, 30, 70, 120, 200];
      expect(momentsOf(game, players, replay({ h: guard, r: line(...chase) }, freed))).toMatchObject([{ kind: 'first', at: 60_000, runner: 'r', hunter: 'h' }]);
      // Without the rescue the same steps are an escape, so it is the rescue that makes the difference.
      expect(momentsOf(game, players, replay({ h: guard, r: line(...chase) })).map((m) => m.kind)).toEqual(['shave']);
      // Coming back for another look is one again.
      expect(momentsOf(game, players, replay({ h: guard, r: line(...chase, 200, 15, 200) }, freed)).map((m) => [m.kind, m.at])).toEqual([['first', 60_000], ['shave', 125_000]]);
    });

    it('still counts them as the first to be caught, and never as the last', () => {
      const undone = player('r', 'runner');
      const lost = player('a', 'runner', { caughtAt: 50_000, caughtHow: 'zone' });
      expect(momentsOf(game, [player('h', 'hunter'), undone, lost], replay({}, freed)).map((m) => [m.kind, m.runner, !!m.zone])).toEqual([['first', 'a', true]]);
      const later = { ...lost, caughtAt: 120_000 };
      expect(momentsOf(game, [player('h', 'hunter'), undone, later], replay({}, freed)).map((m) => [m.kind, m.runner, m.hunter])).toEqual([['first', 'r', 'h'], ['last', 'a', null]]);
      // The same runner, caught twice.
      expect(momentsOf(game, [player('h', 'hunter'), { ...undone, caughtAt: 150_000, caughtBy: 'h', caughtHow: 'tag' }], replay({}, freed)).map((m) => [m.kind, m.at])).toEqual([['first', 60_000], ['last', 150_000]]);
    });

    it('knows when they were out of the chase', () => {
      expect([59_999, 60_000, 89_999, 90_000].map((t) => waitingAt(freed, 'r', t))).toEqual([false, true, true, false]);
      expect(waitingAt(freed, 'h', 70_000)).toBe(false);
    });
  });

  it('names the first and last to be caught, and copes with missing routes', () => {
    const players = [
      player('h', 'hunter'),
      player('a', 'runner', { caughtAt: 90_000, caughtHow: 'zone' }),
      player('b', 'runner', { caughtAt: 60_000, caughtBy: 'h', caughtHow: 'tag' }),
      player('c', 'runner', { caughtAt: 30_000, caughtHow: 'left' }),
    ];
    expect(momentsOf(game, players, replay({}))).toMatchObject([
      { kind: 'first', runner: 'b', place: null }, { kind: 'last', runner: 'a', hunter: null },
    ]);
  });
});
