import { describe, expect, it } from 'vitest';
import { distance, offset } from '../src/shared/geo';
import { DEFAULTS, mergeSettings } from '../src/shared/settings';
import {
  type Zone,
  checkZone,
  circleAt,
  edgeDistance,
  insideBase,
  insideZone,
  planZone,
  zoneArea,
  zoneCenter,
  zoneRing,
  zoneStateAt,
} from '../src/shared/zone';

const O = { lat: 40.7812, lng: -73.9665 };
const corner = (e: number, n: number) => offset(offset(O, e, 90), n, 0);
const circle: Zone = { type: 'circle', center: O, radius: 400 };
/** An L, so its centroid-ish middle is easy to get wrong. */
const ell: Zone = {
  type: 'polygon',
  points: [corner(0, 0), corner(600, 0), corner(600, 150), corner(150, 150), corner(150, 600), corner(0, 600)],
};
const opts = { stages: 4, finalPct: 15, wander: true };

describe('checkZone', () => {
  it('accepts good zones and clamps circles', () => {
    expect(checkZone(circle)).toEqual(circle);
    expect(checkZone(ell)).toEqual(ell);
    expect(checkZone({ ...circle, radius: 1 })).toMatchObject({ radius: 30 });
  });
  it('explains bad ones', () => {
    expect(checkZone({ type: 'polygon', points: [O, O] })).toMatch(/3 corners/);
    expect(
      checkZone({ type: 'polygon', points: [corner(0, 0), corner(200, 200), corner(200, 0), corner(0, 200)] }),
    ).toMatch(/cross/);
    expect(checkZone({ type: 'circle', center: { lat: NaN, lng: 0 }, radius: 50 })).toMatch(/not valid/);
    expect(checkZone(null)).toMatch(/not valid/);
  });
});

describe('geometry', () => {
  it('measures area and finds a centre inside a concave zone', () => {
    expect(zoneArea(ell)).toBeCloseTo(600 * 150 + 150 * 450, -3);
    expect(insideBase(ell, zoneCenter(ell))).toBe(true);
  });
  it('signs the distance to the edge', () => {
    const z = zoneStateAt(planZone(ell, 0, 1000, { ...opts, stages: 0 }, Math.random), 0);
    expect(edgeDistance(z, corner(75, 300), 0)).toBeCloseTo(75, 0);
    expect(edgeDistance(z, corner(300, 300), 0)).toBeCloseTo(-150, 0);
  });
});

describe.each([['circle', circle], ['concave polygon', ell]] as const)('shrinking a %s', (_, base) => {
  it('nests every circle in the last and never leaves the drawn zone', () => {
    for (let run = 0; run < 30; run++) {
      const plan = planZone(base, 0, 600_000, opts, Math.random);
      expect(plan.circles).toHaveLength(5);
      for (let i = 1; i < plan.circles.length; i++) {
        const [a, b] = [plan.circles[i - 1], plan.circles[i]];
        expect(distance(a.c, b.c) + b.r).toBeLessThanOrEqual(a.r + 0.5);
        expect(insideBase(base, b.c)).toBe(true);
      }
      const end = zoneStateAt(plan, 600_000);
      expect(circleAt(end, 600_000).r).toBeCloseTo(plan.circles[4].r);
      expect(zoneRing(base, circleAt(end, 600_000)).length).toBeGreaterThan(3);
    }
  });
  it('moves without jumping between stages', () => {
    const plan = planZone(base, 0, 600_000, opts, Math.random);
    let last = circleAt(zoneStateAt(plan, 0), 0);
    for (let t = 1000; t <= 600_000; t += 1000) {
      const k = circleAt(zoneStateAt(plan, t), t);
      expect(k.r).toBeLessThanOrEqual(last.r + 1e-6);
      expect(last.r - k.r).toBeLessThan(12);
      last = k;
    }
  });
});

it('plays the whole zone when shrinking is off', () => {
  const z = zoneStateAt(planZone(ell, 0, 1000, { ...opts, stages: 0 }, Math.random), 500);
  for (const p of [corner(5, 595), corner(595, 5), corner(5, 5)]) expect(insideZone(z, p, 500)).toBe(true);
});

it('clamps settings and ignores junk', () => {
  const s = mergeSettings(DEFAULTS, {
    duration: 9999, hunters: -3, pingEvery: 'x', penalty: 'explode', infection: 1, __proto__: { a: 1 }, extra: 1,
  });
  expect(s).toEqual({ ...DEFAULTS, duration: 180, hunters: 0 });
  expect(mergeSettings(DEFAULTS, { penalty: 'out', infection: false })).toMatchObject({ penalty: 'out', infection: false });
});
