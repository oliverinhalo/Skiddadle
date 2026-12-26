import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  forgetZone, lastGame, nameFor, notePlace, rememberGame, renameZone, sameZone, savedZones, wayToZone, zoneWidth,
} from '../../src/client/zones';
import { type LatLng, offset } from '../../src/shared/geo';
import { DEFAULTS } from '../../src/shared/settings';
import type { Zone } from '../../src/shared/zone';

const kept = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock('../../src/client/platform', () => ({
  store: {
    get: (key: string, fallback: unknown) => (key in kept ? JSON.parse(kept[key]) : fallback),
    set: (key: string, value: unknown) => void (kept[key] = JSON.stringify(value)),
  },
}));
beforeEach(() => Object.keys(kept).forEach((key) => delete kept[key]));

const park: LatLng = { lat: 51.507, lng: -0.165 };
const circle = (east = 0, radius = 300): Zone => ({ type: 'circle', center: offset(park, east, 90), radius });
/** Four corners round a middle, the last of them pulled out by `more`. */
const shape = (east = 0, reach = 300, more = 0): Zone => ({
  type: 'polygon',
  points: [45, 135, 225, 315].map((way, i) => offset(offset(park, east, 90), reach + (i === 3 ? more : 0), way)),
});
const play = (zone: Zone, minutes = 30) => rememberGame(zone, { ...DEFAULTS, duration: minutes });
const widths = () => savedZones().map((s) => Math.round(zoneWidth(s.zone)));

describe('zones this phone has played', () => {
  it('are kept newest first, and no more than 8 of them', () => {
    expect(savedZones()).toEqual([]);
    for (let i = 1; i <= 10; i++) play(circle(0, i * 100));
    expect(widths()).toEqual([2000, 1800, 1600, 1400, 1200, 1000, 800, 600]);
  });

  it('move up when played again, and are not listed twice', () => {
    play(circle(0));
    play(circle(5000));
    play(circle(0, 310));
    expect(widths()).toEqual([620, 600]);
  });

  it('are the same with nearly the same middle and size, whatever their size', () => {
    expect(sameZone(circle(0), circle(50))).toBe(true);
    expect(sameZone(circle(0), circle(70))).toBe(false);
    expect(sameZone(circle(0), circle(0, 325))).toBe(true);
    expect(sameZone(circle(0), circle(0, 350))).toBe(false);
    expect(sameZone(circle(0, 3000), circle(500, 3000))).toBe(true);
    expect(sameZone(circle(0, 50), circle(20, 50))).toBe(false);
    expect(sameZone(shape(), shape(0, 300, 30))).toBe(true);
    expect(sameZone(shape(), shape(0, 300, 200))).toBe(false);
  });

  it('are not the same when one is a circle and the other a shape, which took work to draw', () => {
    const drawn = shape();
    const round = circle(0, zoneWidth(drawn) / 2);
    expect(sameZone(drawn, round)).toBe(false);
    play(drawn);
    play(round);
    expect(savedZones().map((s) => s.zone.type)).toEqual(['circle', 'polygon']);
  });

  it('start with the last game on phones that played before there was a list', () => {
    kept.setup = JSON.stringify({ zone: circle(), settings: DEFAULTS });
    expect(savedZones()).toEqual([{ zone: circle() }]);
    play(circle(5000));
    expect(savedZones()).toHaveLength(2);
  });

  it('say how far there is to walk', () => {
    expect(wayToZone(circle(), park)).toBe(0);
    expect(wayToZone(circle(), offset(park, 1000, 10))).toBeCloseTo(700, 0);
    expect(wayToZone(shape(), park)).toBe(0);
    // From due north the nearest edge is flat, and lies 300 m / √2 out.
    expect(wayToZone(shape(), offset(park, 1000, 0))).toBeCloseTo(1000 - 300 / Math.SQRT2, 0);
  });
});

describe('names', () => {
  it('come from the place that was searched for, while the zone is still around it', () => {
    const place = { name: 'Hyde Park', ...park, reach: 0 };
    notePlace(place);
    expect(nameFor(circle(100))).toEqual(place);
    expect(nameFor(circle(1000))).toBeNull();
    // One corner of a big park is still that park.
    notePlace({ ...place, reach: 1200 });
    expect(nameFor(circle(1000))?.name).toBe('Hyde Park');
    expect(nameFor(circle(1500))).toBeNull();
    play(circle(100));
    expect(savedZones()[0].name).toBe('Hyde Park');
    // Used up, so that it does not stick to the next one.
    play(circle(100, 150));
    expect(savedZones()[0].name).toBeUndefined();
  });

  it('stay with a zone that is played again, over whatever the search calls it', () => {
    play(circle());
    renameZone(circle(), '  Behind the school ');
    notePlace({ name: 'Hyde Park', ...park, reach: 0 });
    play(circle(10));
    expect(savedZones()).toEqual([{ zone: circle(10), name: 'Behind the school' }]);
    expect(lastGame()).toMatchObject({ name: 'Behind the school', zone: circle(10) });
  });

  it('can be taken off again, and are never too long', () => {
    play(circle());
    expect(renameZone(circle(), 'x'.repeat(90))[0].name).toHaveLength(40);
    expect(renameZone(circle(), '   ')[0].name).toBeUndefined();
  });
});

describe('the last game', () => {
  it('has its zone and rules', () => {
    expect(lastGame()).toBeNull();
    play(circle(), 45);
    play(circle(5000), 20);
    expect(lastGame()).toMatchObject({ zone: circle(5000), settings: { duration: 20 } });
  });

  it('goes when its zone is removed, and stays when another is', () => {
    play(circle());
    play(circle(5000));
    expect(forgetZone(circle())).toEqual([{ zone: circle(5000) }]);
    expect(lastGame()).not.toBeNull();
    expect(forgetZone(circle(5000))).toEqual([]);
    expect(lastGame()).toBeNull();
    expect(savedZones()).toEqual([]);
  });

  it('goes for good on phones that never had a list', () => {
    kept.setup = JSON.stringify({ zone: circle(), settings: DEFAULTS });
    forgetZone(circle());
    expect(savedZones()).toEqual([]);
    expect(lastGame()).toBeNull();
  });
});

describe('broken data', () => {
  it('is left out, and the rest is kept', () => {
    const bad = [
      null, 7, 'zone', [], {}, { zone: null }, { zone: { type: 'circle' } }, { zone: { type: 'circle', center: { lat: 'x', lng: 0 }, radius: 5 } },
      { zone: { type: 'polygon', points: 'abc' } }, { zone: { type: 'polygon', points: [null, null, null] } }, { zone: { type: 'star' } },
    ];
    kept.zones = JSON.stringify([...bad, { zone: circle(), name: 9 }, { zone: shape(), name: ' Den ' }]);
    expect(savedZones()).toEqual([{ zone: circle() }, { zone: shape(), name: 'Den' }]);
    play(circle(9000));
    expect(savedZones()).toHaveLength(3);
  });

  it('never stops the lobby', () => {
    for (const junk of ['null', '3', '"x"', '[]', '{}', '[[[]]]', '{"zone":{},"settings":4}', '{"zone":null,"settings":{"duration":5}}']) {
      kept.zones = kept.setup = kept.place = junk;
      expect(savedZones()).toEqual([]);
      expect(lastGame()).toBeNull();
      expect(nameFor(circle())).toBeNull();
      expect(forgetZone(circle())).toEqual([]);
      play(circle());
      expect(savedZones()).toHaveLength(1);
    }
  });
});
