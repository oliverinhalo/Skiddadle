import { describe, expect, it } from 'vitest';
import { Nearness } from '../src/client/near';

describe('closeness cues', () => {
  const walk = (...metres: number[]) => {
    const n = new Nearness();
    return metres.map((m) => n.step([{ id: 'ada', metres: m }]));
  };

  it('come once for each step nearer, and once when they have gone', () => {
    expect(walk(400, 149, 120, 69, 40, 29, 10, 80, 160, 196)).toEqual([null, 1, null, 2, null, 3, null, null, null, 0]);
  });

  it('do not repeat when the GPS wobbles on the line', () => {
    expect(walk(149, 155, 148, 160, 145)).toEqual([1, null, null, null, null]);
    expect(walk(149, 200, 149)).toEqual([1, 0, 1]);
  });

  it('jump straight to the right one', () => {
    expect(walk(Infinity, 20)).toEqual([null, 3]);
  });

  it('notice a second person while the first is still there', () => {
    const n = new Nearness();
    expect(n.step([{ id: 'ada', metres: 100 }, { id: 'cat', metres: 300 }])).toBe(1);
    expect(n.step([{ id: 'ada', metres: 100 }, { id: 'cat', metres: 140 }])).toBe(1);
    expect(n.step([{ id: 'ada', metres: 400 }, { id: 'cat', metres: 140 }])).toBe(null);
    expect(n.step([{ id: 'ada', metres: 400 }])).toBe(0);
  });
});
