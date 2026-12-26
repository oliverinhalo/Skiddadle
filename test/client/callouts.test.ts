import { describe, expect, it, vi } from 'vitest';
import { Facing, nearCall, outsideCall, pingCall, timeCall, whereabouts } from '../../src/client/callouts';
import { offset } from '../../src/shared/geo';

vi.hoisted(() => vi.stubGlobal('navigator', { language: 'en-GB' }));
vi.mock('../../src/client/net', () => ({ net: {} }));

const me = { lat: 51.5, lng: -0.16 };
const foe = (name: string, metres: number, bearing: number) => ({ name, at: offset(me, metres, bearing) });

describe('spoken callouts', () => {
  it('give a rounded distance and a compass point', () => {
    expect(whereabouts(me, offset(me, 68, 2), null)).toBe('70 metres, north');
    expect(whereabouts(me, offset(me, 232, 130), null)).toBe('250 metres, south east');
    expect(whereabouts(me, offset(me, 1430, 359), null)).toBe('1.4 kilometres, north');
    expect(whereabouts(me, offset(me, 6, 90), null)).toBe('right next to you');
  });

  it('say left, right, ahead and behind for someone on the move', () => {
    expect(whereabouts(me, offset(me, 70, 0), 0)).toBe('70 metres, ahead');
    expect(whereabouts(me, offset(me, 70, 0), 180)).toBe('70 metres, behind you');
    expect(whereabouts(me, offset(me, 70, 0), 270)).toBe('70 metres, to your right');
    expect(whereabouts(me, offset(me, 70, 350), 80)).toBe('70 metres, to your left');
  });

  it('only trust a direction that has really been walked', () => {
    const f = new Facing();
    expect(f.step(me, 0)).toBeNull();
    expect(f.step(offset(me, 3, 90), 2000)).toBeNull();
    expect(f.step(offset(me, 12, 90), 6000)).toBeCloseTo(90, 0);
    // Standing still for ten seconds: they may have turned round.
    expect(f.step(offset(me, 12, 90), 17_000)).toBeNull();
  });

  it('name a runner to hunters, and only say Hunter to runners', () => {
    expect(nearCall('runner', 2, foe('Ada', 60, 180), me, null)).toBe('Hunter, 60 metres, south');
    expect(nearCall('hunter', 1, foe('Bob', 140, 90), me, null)).toBe('Bob, 150 metres, east');
    expect(nearCall('runner', 0, undefined, me, null)).toBe('All clear');
    expect(nearCall('hunter', 0, undefined, me, null)).toBeNull();
  });

  it('read out the two nearest runners at a ping', () => {
    expect(pingCall([foe('Cat', 300, 0), foe('Bob', 100, 90), foe('Dan', 500, 0)], me, null)).toBe('Bob, 100 metres, east. Cat, 300 metres, north. And 1 more');
    expect(pingCall([], me, null)).toBeNull();
  });

  it('point the way home', () => {
    expect(outsideCall(me, offset(me, 80, 270), null)).toBe('Outside the zone. Go west');
    expect(outsideCall(me, offset(me, 80, 180), 0)).toBe('Outside the zone. Go back');
    expect(outsideCall(me, offset(me, 80, 90), 0)).toBe('Outside the zone. Go right');
  });

  it('call the time once as it passes', () => {
    expect(timeCall(301_000, 300_000)).toBe('5 minutes left');
    expect(timeCall(300_000, 299_000)).toBeNull();
    expect(timeCall(61_000, 59_500)).toBe('1 minute left');
    // After a long gap, only the latest.
    expect(timeCall(700_000, 100_000)).toBe('2 minutes left');
  });
});
