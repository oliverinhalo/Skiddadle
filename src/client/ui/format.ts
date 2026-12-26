import { useEffect, useState } from 'react';
import { net } from '../net';

export function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

const imperial = /-(US|LR|MM)$/i.test(navigator.language);

export function metres(m: number): string {
  if (imperial) {
    const ft = m * 3.28084;
    return ft < 1000 ? `${Math.round(ft / 5) * 5} ft` : `${(m / 1609.34).toFixed(m < 16_093 ? 1 : 0)} mi`;
  }
  return m < 995 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 9950 ? 1 : 0)} km`;
}

/** How wide a zone is. Nobody paces out a park to the metre. */
export function wide(m: number): string {
  const step = m < 100 ? 5 : 10;
  return metres(Math.round(m / step) * step);
}

export function seconds(s: number): string {
  if (s < 60) return `${s} sec`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m}:${String(s % 60).padStart(2, '0')} min` : `${m} min`;
}

export const minutes = (m: number) =>
  m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;

/** Server time, refreshed on an interval. */
export function useClock(every = 500): number {
  const [now, set] = useState(net.now);
  useEffect(() => {
    const id = setInterval(() => set(net.now()), every);
    return () => clearInterval(id);
  }, [every]);
  return now;
}
