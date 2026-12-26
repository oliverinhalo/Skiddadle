import { describe, expect, it, vi } from 'vitest';
import { Holding } from '../../src/client/objectives';
import { amWaiting, beside, friendFirst, friendsWaiting, mySide, sideOf, waitingPips } from '../../src/client/rescue';
import { offset } from '../../src/shared/geo';
import { RESCUE_HOLD, type StateMsg } from '../../src/shared/protocol';

vi.hoisted(() => vi.stubGlobal('navigator', { language: 'en-GB' }));
vi.mock('../../src/client/net', () => ({ net: {} }));

const here = { lat: 51.5, lng: -0.16 };
const me = { ...here, acc: 6 };
const at = (metres: number, way = 0) => offset(here, metres, way);
const person = (id: string, role = 'runner', waiting = false) => ({ id, name: id, role, waiting });
const state = (role: string, players: object[], game: object = {}) =>
  ({ you: { id: 'me', role }, players: [person('me', role), ...players], game: { waiting: [], objectives: null, ...game } }) as unknown as StateMsg;
const bob = person('Bob', 'out', true);
const cat = person('Cat', 'out', true);
const wait = (id: string, metres: number, held = 0) => ({ id, held, ...at(metres) });
const goals = (...metres: number[]) => ({ objectives: { total: 5, taken: 0, open: metres.map((m, i) => ({ id: i + 1, held: 0, until: 9e9, ...at(m, 180) })) } });

describe('being caught, but not for good', () => {
  it('leaves them on the runners\u2019 side', () => {
    expect(sideOf(bob as never)).toBe('runner');
    expect(sideOf(person('Dan', 'out') as never)).toBe('out');
    const mine = state('out', []);
    expect([amWaiting(mine), mySide(mine)]).toEqual([false, 'out']);
    mine.players[0].waiting = true;
    expect([amWaiting(mine), mySide(mine)]).toEqual([true, 'runner']);
    expect(mySide(state('hunter', [bob]))).toBe('hunter');
  });
});

describe('friends to set free', () => {
  it('come nearest first, and those nobody can find at the end', () => {
    const list = friendsWaiting(state('runner', [bob, cat, person('Eve', 'out', true), person('Dan', 'out')], { waiting: [wait('Bob', 200), wait('Cat', 90, 0.5)] }), me);
    expect(list.map((f) => [f.name, !!f.at, f.held])).toEqual([['Cat', true, 0.5], ['Bob', true, 0], ['Eve', false, 0]]);
  });

  it('go above an objective when they are nearer, unless I am standing at it', () => {
    const first = (friend: number | null, ...objectives: number[]) => {
      const s = state('runner', [bob], { waiting: friend === null ? [] : [wait('Bob', friend)], ...goals(...objectives) });
      return friendFirst(friendsWaiting(s, me)[0], s, me);
    };
    expect(first(100, 200)).toBe(true);
    expect(first(300, 200)).toBe(false);
    // On the objective already, with a friend close by but not close enough.
    expect(first(30, 5)).toBe(false);
    // At both at once, the friend wins.
    expect(first(10, 5)).toBe(true);
    // Nobody knows where they are, so the objective is of more use.
    expect(first(null, 200)).toBe(false);
    expect(first(500)).toBe(true);
    expect(friendFirst(undefined, state('runner', []), me)).toBe(false);
  });

  it('are as close as the server says, even for a phone that is not sure', () => {
    expect(beside(me, at(17))).toBe(true);
    expect(beside(me, at(19))).toBe(false);
    expect(beside({ ...here, acc: 100 }, at(29))).toBe(true);
    expect(beside({ ...here, acc: 100 }, at(31))).toBe(false);
  });

  it('are on the map with their name, and never the one who is waiting', () => {
    const waiting = [wait('Bob', 40, 0.25), wait('me', 0)];
    const pips = (role: string, from = me) => waitingPips(state(role, [bob], { waiting }), from, (w) => w.held);
    expect(pips('runner')).toMatchObject([{ kind: 'waiting', label: 'Bob', note: 'caught', held: 0.25, acc: 15 }]);
    expect(pips('runner', { ...at(500, 180), acc: 6 })[0].acc).toBeUndefined();
    // How close counts is only of use to someone who can help.
    expect(pips('hunter')[0].acc).toBeUndefined();
  });

  it('fill as fast as a rescue does, and stop when the server goes quiet', () => {
    const holding = new Holding(RESCUE_HOLD);
    expect(holding.now({ id: 'Bob', held: 0 }, 0)).toBe(0);
    expect(holding.rising('Bob')).toBe(false);
    expect(holding.now({ id: 'Bob', held: 0.01 }, 1000)).toBeCloseTo(0.01);
    expect(holding.now({ id: 'Bob', held: 0.01 }, 3000)).toBeCloseTo(0.21);
    expect(holding.rising('Bob')).toBe(true);
    expect(holding.now({ id: 'Bob', held: 0.01 }, 60_000)).toBeCloseTo(0.31);
    holding.now({ id: 'Bob', held: 0 }, 61_000);
    expect(holding.rising('Bob')).toBe(false);
  });
});
