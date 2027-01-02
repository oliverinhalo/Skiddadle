import { expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({ dark: false, stored: null as string | null, map: null as unknown, on: { theme: '' } }));
vi.hoisted(() => {
  vi.stubGlobal('matchMedia', () => ({ get matches() { return phone.dark; }, addEventListener: () => {} }));
  vi.stubGlobal('document', { documentElement: { dataset: phone.on, classList: { add: () => {}, remove: () => {} } } });
  vi.stubGlobal('requestAnimationFrame', () => 0);
});
vi.mock('../../src/client/platform', () => ({
  native: false,
  store: {
    get: (key: string) => (key === 'map' ? phone.map : phone.stored),
    set: (key: string, to: string) => void Object.assign(phone, { [key === 'map' ? 'map' : 'stored']: to }),
  },
}));

const open = (how: { dark?: boolean; stored?: string; map?: unknown }) => {
  Object.assign(phone, { dark: false, stored: null, map: null }, how);
  vi.resetModules();
  return import('../../src/client/ui/theme');
};

it('turns to night colours in the dark, and back when it is light', async () => {
  const { darkOutside } = await open({});
  expect(phone.on.theme).toBe('day');
  expect(darkOutside(true)).toBe(true);
  expect(phone.on.theme).toBe('night');
  expect(darkOutside(true), 'once is enough').toBe(false);
  expect(darkOutside(false)).toBe(true);
  expect(phone.on.theme).toBe('day');
  expect(phone.stored, 'nobody chose anything').toBe(null);
});

it('leaves it alone for someone who chose, before or in the dark', async () => {
  const before = await open({ stored: 'day' });
  expect(before.darkOutside(true)).toBe(false);
  expect(phone.on.theme).toBe('day');

  const after = await open({});
  after.darkOutside(true);
  after.setTheme('day');
  expect([phone.on.theme, phone.stored]).toEqual(['day', 'day']);
  expect(after.darkOutside(true)).toBe(false);
  expect(phone.on.theme).toBe('day');
});

it('goes back to choosing by itself', async () => {
  const { darkOutside, setTheme } = await open({ stored: 'day' });
  darkOutside(true);
  setTheme('auto');
  expect([phone.on.theme, phone.stored]).toEqual(['night', null]);
  expect(darkOutside(false)).toBe(true);
  expect(phone.on.theme).toBe('day');
});

it('changes nothing on a phone that is dark already', async () => {
  const { darkOutside } = await open({ dark: true });
  expect(phone.on.theme).toBe('night');
  expect(darkOutside(true)).toBe(false);
  expect(darkOutside(false)).toBe(false);
  expect(phone.on.theme).toBe('night');
});

it('leaves the map as it was until somebody chooses', async () => {
  const { darkOutside, mapSkin } = await open({});
  expect(mapSkin()).toEqual({ theme: 'day', look: 'simple', flat: false, large: false });
  darkOutside(true);
  expect(mapSkin().theme, 'like the app').toBe('night');
  expect(mapSkin(), 'or the map is drawn anew each time').toBe(mapSkin());
});

it('gives the map its own colours, except while somebody hides in the dark', async () => {
  const { keepDark, mapSkin, setMap } = await open({ stored: 'night' });
  setMap({ light: 'day', look: 'bold', large: true });
  expect(mapSkin()).toEqual({ theme: 'day', look: 'bold', flat: false, large: true });
  expect(phone.on.theme, 'the app stays as it is').toBe('night');
  expect(phone.map).toEqual({ look: 'bold', light: 'day', flat: false, large: true });
  keepDark(true);
  expect(mapSkin().theme).toBe('night');
  keepDark(false);
  expect(mapSkin().theme).toBe('day');
});

it('has a map whatever was stored', async () => {
  const plain = { theme: 'day', look: 'simple', flat: false, large: false };
  for (const map of ['bold', 7, [], {}, { look: 'satellite', light: 'dusk', flat: 'yes', large: 1 }]) {
    expect((await open({ map })).mapSkin(), JSON.stringify(map)).toEqual(plain);
  }
  expect((await open({ map: { look: 'detailed', flat: true } })).mapSkin()).toEqual({ ...plain, look: 'detailed', flat: true });
});
