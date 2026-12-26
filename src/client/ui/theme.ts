import { useSyncExternalStore } from 'react';
import type { Theme } from '../map/style';
import { native, store } from '../platform';

const dark = matchMedia('(prefers-color-scheme: dark)');
let choice = store.get<Theme | null>('theme', null);
const subs = new Set<() => void>();

const current = (): Theme => choice ?? (dark.matches ? 'night' : 'day');

/** What the clock and battery sit on in the apps, when it is not the plain background. */
let under: 'light' | 'dark' | null = null;
export function statusBarOn(shade: typeof under) {
  under = shade;
  paintStatusBar();
}
function paintStatusBar() {
  if (!native) return;
  const dark = under ? under === 'dark' : current() === 'night';
  void import('@capacitor/status-bar').then(({ StatusBar, Style }) =>
    StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }),
  ).catch(() => {});
}

function apply() {
  document.documentElement.dataset.theme = current();
  paintStatusBar();
  subs.forEach((fn) => fn());
}
dark.addEventListener('change', apply);
apply();

export function toggleTheme() {
  choice = current() === 'night' ? 'day' : 'night';
  store.set('theme', choice);
  apply();
}

export const useTheme = () =>
  useSyncExternalStore((fn) => {
    subs.add(fn);
    return () => void subs.delete(fn);
  }, current);
