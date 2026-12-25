import { useSyncExternalStore } from 'react';
import type { Theme } from '../map/style';
import { native, store } from '../platform';

const dark = matchMedia('(prefers-color-scheme: dark)');
let choice = store.get<Theme | null>('theme', null);
const subs = new Set<() => void>();

const current = (): Theme => choice ?? (dark.matches ? 'night' : 'day');

function apply() {
  document.documentElement.dataset.theme = current();
  if (native) {
    void import('@capacitor/status-bar').then(({ StatusBar, Style }) =>
      StatusBar.setStyle({ style: current() === 'night' ? Style.Dark : Style.Light }),
    ).catch(() => {});
  }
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
