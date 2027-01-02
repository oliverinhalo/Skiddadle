import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../../src/client/fx', () => ({ play() {} }));
vi.mock('../../src/client/platform', () => ({ SERVER: 'https://skiddadle.example' }));
vi.mock('../../src/shared/vars', () => ({ SITE_NAME: 'Test', ADDRESSES: ['one.example', 'two.example', 'three.example'] }));
const { gameIn } = await import('../../src/client/screens/Scan');

it('finds the game in a code from this website', () => {
  expect(gameIn('https://skiddadle.example/BCDFG')).toBe('BCDFG');
  expect(gameIn('HTTPS://SKIDDADLE.EXAMPLE/BCDFG')).toBe('BCDFG');
});

it.each(['https://elsewhere.example/BCDFG', 'https://skiddadle.example/', 'https://skiddadle.example.evil.test/BCDFG', 'WIFI:S:BCDFG;;', 'BCDFG', 'https://skiddadle.example/menu'])(
  'takes no notice of %s', (text) => expect(gameIn(text)).toBe(null));

afterEach(() => void vi.resetModules());

it('takes a code from any address of the same website, and from no other', async () => {
  vi.doMock('../../src/client/platform', () => ({ SERVER: 'https://three.example' }));
  const { gameIn } = await import('../../src/client/screens/Scan');
  expect(gameIn('https://one.example/BCDFG')).toBe('BCDFG');
  expect(gameIn('https://two.example/BCDFG')).toBe('BCDFG');
  expect(gameIn('https://four.example/BCDFG')).toBe(null);
  expect(gameIn('https://one.example.evil.test/BCDFG')).toBe(null);
});

it('on a site of its own, does not take codes from the others', () =>
  expect(gameIn('https://one.example/BCDFG')).toBe(null));
