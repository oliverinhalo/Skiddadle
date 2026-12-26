import { expect, it } from 'vitest';
import { Stillness } from '../../src/client/still';
import { type LatLng, distance, offset } from '../../src/shared/geo';

const HOME: LatLng = { lat: 51.5, lng: -0.12 };
/** Feeds in one fix a second and returns the ones that got through, with when they did. */
const walk = (path: (second: number) => LatLng, seconds: number, acc = 6) => {
  const me = new Stillness();
  const through: { s: number; at: LatLng }[] = [];
  for (let s = 0; s < seconds; s++) if (!me.still(path(s), acc, s * 1000)) through.push({ s, at: path(s) });
  return through;
};
/** The same every run: a metre or so each way. */
const wander = (s: number) => offset(HOME, 1.4, s * 137);

it('goes quiet when standing still', () => {
  expect(walk(wander, 120).length).toBeLessThan(8);
});

it('lets every step of a walk through', () => {
  for (const speed of [1, 1.4, 3, 6]) {
    expect(walk((s) => offset(HOME, s * speed, 60), 60)).toHaveLength(60);
  }
  // Worse GPS allows for more wandering, but a normal walk still gets through.
  expect(walk((s) => offset(HOME, s * 1.4, 60), 60, 25)).toHaveLength(60);
});

it('is never far behind someone creeping along', () => {
  const path = (s: number) => offset(HOME, s * 0.3, 60);
  const heard = walk(path, 300);
  for (let s = 0; s < 300; s++) {
    const last = heard.findLast((h) => h.s <= s)!;
    expect(distance(last.at, path(s))).toBeLessThan(4.5);
  }
});

it('notices within two fixes when they set off again', () => {
  const heard = walk((s) => (s < 60 ? wander(s) : offset(HOME, (s - 59) * 3, 90)), 70);
  expect(heard.find((h) => h.s >= 60)!.s).toBeLessThanOrEqual(61);
});

it('takes a much better fix even when still', () => {
  const me = new Stillness();
  for (let s = 0; s < 20; s++) me.still(HOME, 40, s * 1000);
  expect(me.still(HOME, 35, 20_000)).toBe(true);
  expect(me.still(HOME, 8, 21_000)).toBe(false);
  expect(me.still(HOME, 8, 22_000)).toBe(true);
});
