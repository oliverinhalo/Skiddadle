import { describe, expect, it } from 'vitest';
import { Steady, headingOf, turnBetween } from '../../src/client/heading';

const near = (got: number | undefined, want: number) => expect(Math.abs(turnBetween(got ?? NaN, want))).toBeLessThan(0.01);

describe('the way you are facing', () => {
  it('is where the top of a flat phone points', () => {
    near(headingOf(0, 0, 0)?.way, 0);
    // Alpha counts the other way round from a compass.
    near(headingOf(270, 0, 0)?.way, 90);
    near(headingOf(90, 0, 0)?.way, 270);
  });

  it('does not change as the phone is tipped up to look at', () => {
    for (const beta of [-20, 0, 30, 60, 89, 100]) near(headingOf(300, beta, 0)?.way, 60);
  });

  it('follows the page when it turns to landscape', () => {
    // On its left side, flat: the top of the page is now the right edge of the phone.
    near(headingOf(0, 0, 0, 90)?.way, 90);
    near(headingOf(0, 0, 0, 270)?.way, 270);
    // The same, tipped up to look at: the right edge is the high one.
    near(headingOf(0, 0, -50, 90)?.way, 90);
  });

  it('knows a phone in a hand from one in a pocket', () => {
    expect(headingOf(10, 40, 5)?.held).toBe(true);
    expect(headingOf(10, -80, 0)?.held).toBeFalsy();
    expect(headingOf(10, 180, 0)?.held).toBeFalsy();
  });
});

describe('a steady hand', () => {
  const run = (path: (ms: number) => number, ms: number) => {
    const s = new Steady();
    const shown: { ms: number; way: number }[] = [];
    for (let t = 0; t <= ms; t += 16) {
      const way = s.step(path(t), t);
      if (way !== null) shown.push({ ms: t, way });
    }
    return shown;
  };

  it('says nothing while the phone only trembles', () => {
    const shown = run((t) => 80 + 1.5 * Math.sin(t / 37) + Math.sin(t / 211), 20_000);
    expect(shown.filter((s) => s.ms > 1000)).toEqual([]);
  });

  it('keeps up with someone turning round', () => {
    // Half a turn in a second.
    const shown = run((t) => Math.min(180, (t * 180) / 1000), 1600);
    const behind = shown.filter((s) => s.ms > 200 && s.ms < 1000).map((s) => (s.ms * 180) / 1000 - s.way);
    expect(Math.max(...behind)).toBeLessThan(15);
    expect(shown.at(-1)!.way).toBeGreaterThan(178);
  });

  it('goes the short way past north', () => {
    const shown = run((t) => (t < 100 ? 350 : 10), 1500);
    expect(shown.every((s) => s.way > 349 || s.way < 11)).toBe(true);
    expect(Math.abs(turnBetween(shown.at(-1)!.way, 10))).toBeLessThan(1);
  });
});
