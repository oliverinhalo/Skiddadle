import { useEffect, useState } from 'react';
import type { GameView, PublicPlayer, Replay, StateMsg } from '../shared/protocol';
import { momentsOf } from './moments';
import { store } from './platform';
import { clock, metres } from './ui/format';

/** What this phone remembers of the games played on it. It never leaves the phone. */
export interface Tally {
  games: number;
  won: number;
  away: number;
  catches: number;
  /** Metres, in all and in one game. */
  total: number;
  far: number;
  /** The longest anyone here went without being caught as a runner, in milliseconds. */
  free: number;
  /** The nearest a hunter came without catching them, in metres. */
  near: number | null;
  /** The games already counted, newest last. */
  seen: string[];
  last: { id: string; best: Best | null; replayed: boolean } | null;
}

const YET = { far: 'Your furthest yet', free: 'Your longest time free yet', near: 'Your closest shave yet' };
export type Best = keyof typeof YET;

/** Results are gone after a few hours, so nobody comes back to a game older than this many. */
const SEEN = 50;

const amount = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** Takes nothing on trust. What was saved may be from an older version, or damaged. */
export function readTally(): Tally {
  const saved = store.get<unknown>('record', null);
  const old = (typeof saved === 'object' && saved ? saved : {}) as Partial<Record<keyof Tally, unknown>>;
  const last = old.last as Tally['last'] | undefined;
  return {
    games: amount(old.games), won: amount(old.won), away: amount(old.away), catches: amount(old.catches),
    total: amount(old.total), far: amount(old.far), free: amount(old.free),
    near: old.near === 0 ? 0 : amount(old.near) || null,
    seen: Array.isArray(old.seen) ? old.seen.filter((id) => typeof id === 'string') : [],
    last: typeof last?.id === 'string'
      ? { id: last.id, best: last.best && Object.hasOwn(YET, last.best) ? last.best : null, replayed: last.replayed === true }
      : null,
  };
}

/** Which games were counted is kept, or one of them could be counted again. */
export const clearTally = () => store.set('record', { seen: readTally().seen });

/** The game's closest shave may be someone else's. This leaves only the hunters, and so finds your own. */
function closest(me: PublicPlayer, game: GameView, players: PublicPlayer[], replay: Replay): number | null {
  const tracks = { ...replay.tracks };
  const hunters = players.filter((p) => p.id !== me.id && (p.startRole === 'hunter' || (p.startRole === 'runner' && p.role === 'hunter')));
  for (const p of hunters) {
    if (p.startRole === 'runner') tracks[p.id] = (tracks[p.id] ?? []).filter(([at]) => at >= (p.caughtAt ?? Infinity));
  }
  const all = momentsOf(game, [me, ...hunters.map((p) => ({ ...p, startRole: 'hunter' as const }))], { ...replay, tracks });
  return all.find((m) => m.kind === 'shave')?.metres ?? null;
}

/** The longest stretch without being caught. Somebody set free starts again from there. */
function longestFree(me: PublicPlayer, game: GameView, { freed }: Replay): number {
  if (me.startRole !== 'runner') return 0;
  let from = game.startedAt, longest = 0;
  for (const f of (freed ?? []).filter((f) => f.id === me.id).sort((a, b) => a.at - b.at)) {
    longest = Math.max(longest, f.at - from);
    from = Math.max(from, f.until);
  }
  return Math.max(longest, (me.caughtAt ?? game.endedAt) - from);
}

/**
 * Counts a finished game, once, however often its results are shown. Its replay comes a moment later, or not
 * until the next visit, and is looked at once too: only the replay knows who was set free, and how near anyone
 * came. Gives back the best it beat, if any.
 */
export function countGame({ game, you, players }: StateMsg, replay: Replay | null): Best | null {
  const me = players.find((p) => p.id === you.id);
  if (game.phase !== 'ended' || game.practice || !me || me.startRole === 'out' || me.caughtHow === 'left') return null;
  // Rounds share a code, and codes are used again.
  const id = `${game.code} ${game.endedAt}`;
  const t = readTally();
  // Only something to beat can be beaten, so a first game is never a best.
  const beats = (now: number, before: number) => t.games > 1 && before > 0 && now > before;

  if (!t.seen.includes(id)) {
    const ran = me.startRole === 'runner';
    t.seen = [...t.seen, id].slice(-SEEN);
    t.games++;
    t.last = { id, best: beats(me.distance, t.far) ? 'far' : null, replayed: false };
    if (game.winner === (ran ? 'runners' : 'hunters')) t.won++;
    if (ran && me.caughtAt === null && game.winner === 'runners') t.away++;
    t.catches += me.catches;
    t.total += me.distance;
    t.far = Math.max(t.far, me.distance);
    store.set('record', t);
  }
  if (t.last?.id !== id) return null;
  if (replay && !t.last.replayed) {
    const free = longestFree(me, game, replay);
    if (beats(free, t.free)) t.last.best ??= 'free';
    t.free = Math.max(t.free, free);
    const near = closest(me, game, players, replay);
    if (near !== null) {
      if (t.games > 1 && t.near !== null && near < t.near) t.last.best ??= 'near';
      t.near = Math.min(near, t.near ?? Infinity);
    }
    t.last.replayed = true;
    store.set('record', t);
  }
  return t.last.best;
}

/** Counts the game on the results screen, and gives the line to show if it was your best yet. */
export function useBest(state: StateMsg, replay: Replay | null): string | null {
  const [best, setBest] = useState<Best | null>(null);
  useEffect(() => setBest(countGame(state, replay)), [state.game.code, state.game.endedAt, replay]);
  return best && YET[best];
}

/** Such as "7 games, 12 catches, 18 km". */
export function inShort(t: Tally): string {
  const some = (n: number, one: string, more: string) => (n ? `${n} ${n === 1 ? one : more}` : '');
  return [some(t.games, 'game', 'games'), some(t.catches, 'catch', 'catches'), t.total && metres(t.total)].filter(Boolean).join(', ');
}

/** Everything there is to tell so far. */
export function inFull(t: Tally): [what: string, much: string][] {
  const all: [string, string | number | null][] = [
    ['Games', t.games],
    ['Won', t.won],
    ['Got away', t.away],
    ['Catches', t.catches],
    ['Furthest in one game', t.far && metres(t.far)],
    ['Distance in all', t.total && metres(t.total)],
    ['Longest time free', t.free && clock(t.free)],
    ['Closest shave', t.near === null ? null : metres(t.near)],
  ];
  return all.filter(([, much]) => much).map(([what, much]) => [what, String(much)]);
}
