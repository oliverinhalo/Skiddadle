import type { GameView, StateMsg } from '../shared/protocol';
import { amReferee } from './referee';

/**
 * A phone with no signal still knows the time, and most of what the server does by the clock can be worked out from that.
 * The next word from the server settles it. The same state again if nothing has changed.
 */
export function carryOn(state: StateMsg, now: number): StateMsg {
  const { game } = state;
  if (game.pause || (game.phase !== 'hiding' && game.phase !== 'active')) return state;
  const next: Partial<GameView> = {};
  if (game.phase === 'hiding' && now >= game.hideUntil) next.phase = 'active';
  if (now >= game.nextPing) {
    const every = game.settings.pingEvery * 1000;
    next.nextPing = game.nextPing + Math.ceil((now - game.nextPing + 1) / every) * every;
  }
  if (game.ahead && game.live && now >= game.live.end) {
    next.live = game.ahead;
    next.ahead = null;
  }
  if (game.drop && now >= game.drop.until) next.drop = null;
  if (game.surprise && now >= game.surprise.until) next.surprise = null;
  // Nobody here knows whether sides changed then, or whether somebody was caught before that.
  if (game.swapAt && now >= game.swapAt) next.swapAt = 0;
  // Once time is up nobody has to get back in the zone any more, or anywhere else.
  const up = now >= game.endsAt;
  if (up && game.drop) next.drop = null;
  // Nor does the time run that they can stay in one place, because the server hears nothing of it.
  const you = (up && state.you.outsideSince) || state.you.lingers ? { ...state.you, lingers: null, ...(up && { outsideSince: null }) } : state.you;
  return you !== state.you || Object.keys(next).length ? { ...state, you, game: { ...game, ...next } } : state;
}

export const list = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/** What happened while this phone could not hear of it, in one sentence. Empty if there is nothing to tell. */
export function missed(was: StateMsg, is: StateMsg): string {
  const on = ({ game }: StateMsg) => game.phase === 'hiding' || game.phase === 'active';
  // Anything else has a screen of its own that says it.
  if (!on(was) || !on(is) || was.game.code !== is.game.code || was.game.rounds !== is.game.rounds) return '';
  const before = new Map(was.players.map((p) => [p.id, p]));
  const names = (fits: (old: StateMsg['players'][number], p: StateMsg['players'][number]) => boolean) =>
    is.players.filter((p) => p.id !== is.you.id && before.has(p.id) && fits(before.get(p.id)!, p)).map((p) => p.name);
  const caught = names((old, p) => old.role === 'runner' && p.role !== 'runner' && p.caughtAt !== null);
  const freed = names((old, p) => old.role !== 'runner' && old.waiting && p.role === 'runner');
  const taken = (is.game.objectives?.taken ?? 0) - (was.game.objectives?.taken ?? 0);
  const pinged = is.you.role === 'runner' ? is.you.lastPing && is.you.lastPing.at !== was.you.lastPing?.at
    : !amReferee(is) && Object.entries(is.pings).some(([id, [p]]) => p && p.at !== was.pings[id]?.[0]?.at);
  const parts = [
    caught.length && `${list(caught)} ${caught.length > 1 ? 'were' : 'was'} caught`,
    freed.length && `${list(freed)} ${freed.length > 1 ? 'were' : 'was'} set free`,
    taken > 0 && `${taken} objective${taken > 1 ? 's were' : ' was'} taken`,
    pinged && (is.you.role === 'runner' ? 'you were pinged' : 'there was a ping'),
  ].filter((s): s is string => !!s);
  return parts.length ? `While you had no signal, ${list(parts)}.` : '';
}
