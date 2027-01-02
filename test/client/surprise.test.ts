import { expect, it } from 'vitest';
import { surpriseBand, surpriseNews, surpriseRule } from '../../src/client/surprise';
import { DEFAULTS } from '../../src/shared/settings';

it('tells each side what it means for them', () => {
  expect(surpriseNews('lights', 'runner')).toBe('Lights on! Hunters see you live for 20 seconds.');
  expect(surpriseNews('lights', 'hunter')).toBe('Lights on! You see every runner live for 20 seconds.');
  expect(surpriseNews('vanish', 'runner')).toBe('The hunters are off your map for a minute.');
  expect(surpriseNews('vanish', 'out')).toBe('Runners cannot see the hunters for a minute.');
  expect(surpriseBand('vanish', 'runner')).toEqual(['Hunters vanished', 'They are not on your map']);
  expect(surpriseBand('fog', 'hunter')).toEqual(['Fog', 'The next ping finds nobody']);
});

it('promises only what can happen under the other rules', () => {
  expect(surpriseRule(DEFAULTS)).toBe('Surprises. Every few minutes hunters see every runner live for a moment, hunters vanish from the map, a ping finds nobody or everyone gets a power-up.');
  expect(surpriseRule({ ...DEFAULTS, questions: true, huntersLive: false })).toBe('Surprises. Every few minutes a ping finds nobody or everyone gets a power-up.');
});
