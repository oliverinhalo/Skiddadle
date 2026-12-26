import { useEffect, useState } from 'react';
import { type Settings, mergeSettings } from '../../shared/settings';
import { net } from '../net';

/** Longer than a poor signal usually takes to answer. */
const HOLD = 3000;

/**
 * The game's settings, with this phone's own changes in them at once. Buttons that step up and down go on from
 * what they show, so without this a second quick tap would start again from the old number.
 */
export function useSettings(said: Settings): [Settings, (patch: Partial<Settings>) => void] {
  const [held, setHeld] = useState<Partial<Settings> | null>(null);
  useEffect(() => {
    if (!held) return;
    // After this, whatever the server says is right.
    const timer = setTimeout(() => setHeld(null), HOLD);
    return () => clearTimeout(timer);
  }, [held]);
  return [held ? mergeSettings(said, held) : said, (patch) => {
    setHeld((was) => ({ ...was, ...patch }));
    net.send({ t: 'settings', patch });
  }];
}
