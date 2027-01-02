import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { expect, it } from 'vitest';
import { LOOKS, type Skin, type Theme } from '../../src/client/map/skin';
import { SPOTS, spotInk } from '../../src/client/map/spots';
import { INK, mapStyle } from '../../src/client/map/style';

const THEMES: Theme[] = ['day', 'night'];
const every: Skin[] = LOOKS.flatMap((look) => THEMES.flatMap((theme) => [false, true].flatMap((flat) => [false, true].map((large) => ({ look, theme, flat, large })))));

const light = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [low, high] = [light(a), light(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
};

it('draws every kind of map there is to choose', () => {
  for (const skin of every) {
    const style = mapStyle(skin);
    expect(validateStyleMin(style).map((e) => e.message), JSON.stringify(skin)).toEqual([]);
    // The zone is drawn below the names, and saving the map goes by where it comes from.
    expect(style.layers.map((l) => l.id)).toEqual(expect.arrayContaining(['street-name', 'water-name', 'buildings']));
    expect(Object.keys(style.sources)).toEqual(['osm']);
  }
});

it('has names that can be read', () => {
  for (const look of LOOKS) for (const theme of THEMES) {
    const c = INK[look][theme];
    for (const [name, on] of [['label', 'halo'], ['place', 'halo'], ['parkLabel', 'halo'], ['waterLabel', 'water']] as const) {
      expect(contrast(c[name], c[on]), `${name}, ${look} by ${theme}`).toBeGreaterThanOrEqual(look === 'bold' ? 5.5 : 4.5);
    }
  }
  for (const { name, ink } of SPOTS) for (const theme of THEMES) {
    expect(contrast(spotInk(ink, theme), INK.detailed[theme].halo), `${name} by ${theme}`).toBeGreaterThanOrEqual(4.5);
  }
});

it('leaves the zone in sight on all of them', () => {
  // As in tokens.css.
  const zone = { day: '#c4007a', night: '#ff5cbc' };
  for (const look of LOOKS) for (const theme of THEMES) {
    const c = INK[look][theme];
    for (const under of ['ground', 'built', 'green', 'park', 'wood', 'pitch', 'water', 'building', 'buildingTop'] as const) {
      expect(contrast(zone[theme], c[under]), `${under}, ${look} by ${theme}`).toBeGreaterThanOrEqual(3);
    }
    // It only crosses these, with land on both sides.
    for (const under of ['road', 'roadMain'] as const) {
      expect(contrast(zone[theme], c[under]), `${under}, ${look} by ${theme}`).toBeGreaterThanOrEqual(1.8);
    }
  }
});

it('has one picture for each kind of place', () => {
  const kinds = SPOTS.flatMap((s) => s.kinds);
  expect(new Set(kinds).size).toBe(kinds.length);
});
