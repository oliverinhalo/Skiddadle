import { useSyncExternalStore } from 'react';
import { LOOKS, type Look, type Skin, type Theme } from '../map/skin';
import { Shell, native, shellCan, store } from '../platform';

const dark = matchMedia('(prefers-color-scheme: dark)');
let choice = store.get<Theme | null>('theme', null);
/** Whether it is dark where the game is. */
let outside = false;
/** Hiding in a house, where a bright screen in a cupboard gives somebody away at any time of day. */
let hidden = false;
const subs = new Set<() => void>();

const current = (): Theme => hidden ? 'night' : choice ?? (dark.matches || outside ? 'night' : 'day');

/** In the apps: the clock and battery, and what is behind them. */
function paintStatusBar() {
  if (!native) return;
  const night = current() === 'night';
  void import('@capacitor/status-bar').then(({ StatusBar, Style }) =>
    StatusBar.setStyle({ style: night ? Style.Dark : Style.Light }),
  ).catch(() => {});
  if (shellCan('paint')) void Shell.paint({ colour: night ? '#0e0e0e' : '#ffffff' });
}

function apply() {
  const root = document.documentElement;
  if (root.dataset.theme && root.dataset.theme !== current()) {
    // All of it at once. Left to fade at its own pace, each part would show the old colours next to the new ones.
    root.classList.add('recolours');
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('recolours')));
  }
  root.dataset.theme = current();
  paintStatusBar();
  subs.forEach((fn) => fn());
}
dark.addEventListener('change', apply);
apply();

/** A bright screen gives a runner away in the dark. Says whether this changed the colours, which it never does for someone who chose them. */
export function darkOutside(now: boolean): boolean {
  const was = current();
  outside = now;
  if (current() === was) return false;
  apply();
  return true;
}

/** Night colours whatever somebody chose, for as long as they hide. */
export function keepDark(on: boolean) {
  hidden = on;
  apply();
}

export type Choice = Theme | 'auto';
export function setTheme(to: Choice) {
  choice = to === 'auto' ? null : to;
  store.set('theme', choice);
  apply();
}

const follow = (fn: () => void) => {
  subs.add(fn);
  return () => void subs.delete(fn);
};
export const useKeptDark = () => useSyncExternalStore(follow, () => hidden);
export const useThemeChoice = () => useSyncExternalStore(follow, (): Choice => choice ?? 'auto');

/** What somebody chose for the map. Its colours follow the app's unless they are set apart. */
export interface MapChoice {
  look: Look;
  light: Choice;
  flat: boolean;
  large: boolean;
}
const PLAIN: MapChoice = { look: 'simple', light: 'auto', flat: false, large: false };
/** Nothing that was stored by another version can leave somebody without a map. */
function read(): MapChoice {
  const { look, light, flat, large } = { ...PLAIN, ...store.get<Partial<MapChoice> | null>('map', null) };
  return {
    look: LOOKS.includes(look) ? look : PLAIN.look,
    light: light === 'day' || light === 'night' ? light : 'auto',
    flat: flat === true,
    large: large === true,
  };
}
let map = read();

export function setMap(to: Partial<MapChoice>) {
  map = { ...map, ...to };
  store.set('map', map);
  subs.forEach((fn) => fn());
}
export const useMapChoice = () => useSyncExternalStore(follow, () => map);

let skin: Skin | null = null;
/** The map as it is now. Hiding in the dark comes before what anybody chose. */
export function mapSkin(): Skin {
  const { look, light, flat, large } = map;
  const theme = hidden || light === 'auto' ? current() : light;
  // The same one for as long as nothing changes, or the map would be drawn anew each time.
  if (skin?.theme !== theme || skin.look !== look || skin.flat !== flat || skin.large !== large) skin = { theme, look, flat, large };
  return skin;
}
export const useMapSkin = () => useSyncExternalStore(follow, mapSkin);
