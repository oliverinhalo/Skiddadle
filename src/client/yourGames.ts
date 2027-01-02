import { DEFAULTS, type Settings, mergeSettings, objectivesFor, rescueOn, vipOn } from '../shared/settings';
import { store } from './platform';
import { seconds } from './ui/format';

/** Rules that a host put together and gave a name, newest first. They stay on this phone. */
export interface OwnGame {
  name: string;
  settings: Settings;
}
export const MOST_GAMES = 8;
export const GAME_NAME_LENGTH = 30;

const tidy = (name: unknown) => (typeof name === 'string' ? name.trim().slice(0, GAME_NAME_LENGTH).trim() : '');
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What is on the phone may come from an older version, so it goes through the same checks as a change in the lobby. */
export function yourGames(): OwnGame[] {
  const kept = store.get<unknown>('rules', []);
  return (Array.isArray(kept) ? kept : []).flatMap((it: Partial<OwnGame> | null) => {
    const name = tidy(it?.name);
    return name && it?.settings?.duration ? [{ name, settings: mergeSettings(DEFAULTS, { ...it.settings, indoors: false }) }] : [];
  }).slice(0, MOST_GAMES);
}

/** Saving under a name that is there already is a change to that one. False if it has no name, or there is no room. */
export function saveGame(name: string, settings: Settings): boolean {
  const others = yourGames().filter((it) => !same(it.name, tidy(name)));
  return !!tidy(name) && others.length < MOST_GAMES && store.set('rules', [{ name: tidy(name), settings }, ...others]);
}

/** What comes back is where it was. */
export function forgetGame(name: string): () => void {
  const all = yourGames();
  const at = all.findIndex((it) => same(it.name, name));
  store.set('rules', all.filter((_, i) => i !== at));
  return () => {
    const now = yourGames();
    if (at >= 0 && !now.some((it) => same(it.name, name))) store.set('rules', [...now.slice(0, at), all[at], ...now.slice(at)]);
  };
}

/** The one that is being played, until the host changes something about it. */
export const yourGameOf = (s: Settings) => yourGames().find((it) => Object.entries(it.settings).every(([key, value]) => s[key as keyof Settings] === value));

/** What makes it different from other games, in a line. */
export function inShort(s: Settings): string {
  return [
    `Ping every ${seconds(s.pingEvery)}`, s.teams > 0 && `${s.teams} teams`, objectivesFor(s) > 0 && `${objectivesFor(s)} objective${objectivesFor(s) === 1 ? '' : 's'}`,
    s.compassOnly && 'compass only', s.questions && 'questions', rescueOn(s) && 'rescue', vipOn(s) && 'VIP', s.surprises && 'surprises', s.patchy && 'poor signal',
  ].filter(Boolean).join(', ');
}
