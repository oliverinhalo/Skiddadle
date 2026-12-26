import { describe, expect, it, vi } from 'vitest';
import { Holding, controlPips, nearestOf, objectiveVerdict } from '../../src/client/objectives';
import { type Spotted, reach, sightsFrom } from '../../src/client/sights';
import { type LatLng, offset } from '../../src/shared/geo';
import type { Objective, StateMsg } from '../../src/shared/protocol';

vi.hoisted(() => vi.stubGlobal('navigator', { language: 'en-GB' }));
vi.mock('../../src/client/net', () => ({ net: {} }));

const me: LatLng = { lat: 51.5, lng: -0.16 };
const at = (metres: number, way: number) => offset(me, metres, way);
const goal = (id: number, metres: number, way: number, held = 0): Objective => ({ id, held, until: 1e6, ...at(metres, way) });
const seen = (name: string, role: string, metres: number, way: number, live = true) =>
  ({ p: { id: name, name, role }, at: at(metres, way), live, when: 0 }) as unknown as Spotted;
const state = (role: string, more: { game?: object; you?: object; marks?: object } = {}) => ({
  you: { id: 'me', role, outsideSince: null, lead: null, ...more.you },
  players: [{ id: 'Bob', name: 'Bob' }],
  marks: more.marks ?? {},
  game: { drop: null, objectives: null, live: null, waiting: [], ...more.game },
}) as unknown as StateMsg;
const names = (s: StateMsg, people: Spotted[] = []) => sightsFrom(s, people, me, 60_000).map((x) => x.name);

describe('what the compass points at', () => {
  it('for a runner is a hunter who is close, then the next objective, then hunters further off', () => {
    const game = { objectives: { total: 5, taken: 2, open: [goal(4, 300, 10), goal(3, 90, 200)] } };
    expect(names(state('runner', { game }), [seen('Far', 'hunter', 400, 0), seen('Near', 'hunter', 100, 90), seen('Pal', 'runner', 20, 0)]))
      .toEqual(['Near', 'Objective 3', 'Objective 4', 'Far', 'Pal']);
  });

  it('has friends to set free among the objectives, and tells hunters of them last', () => {
    const game = { objectives: { total: 5, taken: 2, open: [goal(4, 300, 10)] }, waiting: [{ id: 'Bob', held: 0, ...at(120, 45) }, { id: 'me', held: 0, ...at(0, 0) }] };
    expect(names(state('runner', { game }), [seen('Near', 'hunter', 100, 90)])).toEqual(['Near', 'Bob', 'Objective 4']);
    expect(names(state('hunter', { game }), [seen('Is', 'runner', 200, 90)])).toEqual(['Is', 'Objective 4', 'Bob']);
  });

  it('for a hunter is someone shown live, before where anyone was at the last ping', () => {
    const list = sightsFrom(state('hunter'), [seen('Was', 'runner', 50, 0, false), seen('Is', 'runner', 200, 90)], me, 60_000);
    expect(list.map((s) => s.name)).toEqual(['Is', 'Was']);
    expect(list[1]).toMatchObject({ old: true, note: '1:00 ago' });
  });

  it('for a hunter with only a compass is the last direction, just as it was given', () => {
    const [lead] = sightsFrom(state('hunter', { you: { lead: { bearing: 245, metres: 350, at: 30_000 } } }), [], me, 60_000);
    expect(lead).toMatchObject({ kind: 'lead', way: 245, metres: 350, old: true, note: '0:30 ago' });
  });

  it('is the way back above all else for anyone outside the zone', () => {
    const c = { c: at(500, 180), r: 300 };
    const s = state('runner', { you: { outsideSince: 1 }, game: { live: { base: { type: 'circle', center: c.c, radius: 300 }, from: c, to: c, start: 0, end: 0, stage: 0, stages: 0 } } });
    const [first] = sightsFrom(s, [seen('Near', 'hunter', 30, 0)], me, 60_000);
    expect(first).toMatchObject({ kind: 'zone' });
    expect(first.way).toBeCloseTo(180, 0);
    expect(first.metres).toBeCloseTo(200, -1);
  });

  it('names whoever made a mark', () => {
    expect(names(state('hunter', { marks: { Bob: { at: 0, until: 9e9, ...at(40, 0) }, me: { at: 0, until: 9e9, ...at(60, 0) } } }))).toEqual(['Bob’s mark', 'Your mark']);
  });

  it('puts things further out the further away they are, and never off the dial', () => {
    const [near, mid, far] = [15, 80, 400].map(reach);
    expect(near).toBeLessThan(mid);
    expect(mid).toBeLessThan(far);
    expect([0, 5000].map(reach)).toEqual([0, 1]);
  });
});

describe('objectives', () => {
  it('fill smoothly between the server’s four updates', () => {
    const h = new Holding();
    expect(h.now({ id: 1, held: 0 }, 0)).toBe(0);
    expect(h.now({ id: 1, held: 0.07 }, 1000)).toBeCloseTo(0.07);
    expect(h.now({ id: 1, held: 0.07 }, 2500)).toBeCloseTo(0.17);
    expect(h.now({ id: 1, held: 0.27 }, 4000)).toBeCloseTo(0.27);
    // Nobody has said that it is finished, so it is not.
    expect(h.now({ id: 1, held: 0.95 }, 14_000)).toBeCloseTo(0.95);
    expect(h.now({ id: 1, held: 0.95 }, 20_000)).toBe(0.99);
  });

  it('stop filling when whoever was there has gone', () => {
    const h = new Holding();
    h.now({ id: 1, held: 0 }, 0);
    h.now({ id: 1, held: 0.27 }, 1000);
    expect(h.now({ id: 1, held: 0.27 }, 60_000)).toBeLessThan(0.6);
    expect(h.now({ id: 1, held: 0.24 }, 61_000)).toBe(0.24);
    expect(h.now({ id: 1, held: 0.24 }, 63_000)).toBe(0.24);
  });

  it('show the ground that counts only once you are close', () => {
    const open = [goal(1, 300, 0), goal(2, 60, 90)];
    expect(nearestOf(open, me).id).toBe(2);
    expect(controlPips(open, me, () => 0).map((p) => p.acc)).toEqual([undefined, 25]);
    expect(open.map((o) => o.id)).toEqual([1, 2]);
  });

  it('say why the game was won', () => {
    const game = { startedAt: 0, endedAt: 600_000 };
    const free = [{ startRole: 'runner' as const, caughtAt: null }];
    const caught = [{ startRole: 'runner' as const, caughtAt: 5 }];
    const some = { total: 5, taken: 3, open: [] };
    expect(objectiveVerdict({ ...game, winner: 'hunters', objectives: some }, free)).toBe('Time ran out with 2 of 5 objectives left');
    expect(objectiveVerdict({ ...game, winner: 'runners', objectives: { ...some, taken: 5 } }, free)).toBe('All 5 objectives taken in 10:00');
    // Everyone was caught, or it was a plain game: the usual words do.
    expect(objectiveVerdict({ ...game, winner: 'hunters', objectives: some }, caught)).toBeNull();
    expect(objectiveVerdict({ ...game, winner: 'runners', objectives: null }, free)).toBeNull();
  });
});
