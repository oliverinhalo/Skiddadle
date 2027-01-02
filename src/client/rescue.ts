import { type LatLng, distance } from '../shared/geo';
import { type GameEvent, type PublicPlayer, RESCUE_RANGE, type Role, type StateMsg } from '../shared/protocol';
import type { Pip } from './map/engine';
import { nearestOf, onIt } from './objectives';
import { withMe } from './teams';

/** Near enough to want to see exactly how close is close enough. */
const APPROACH = 80;

/** Who they play for. Someone waiting to be set free is still one of the runners. */
export const sideOf = (p: Pick<PublicPlayer, 'role' | 'waiting'>): Role => (p.waiting ? 'runner' : p.role);
/** Whether I was caught and can still be set free. */
export const amWaiting = ({ you, players }: Pick<StateMsg, 'you' | 'players'>) => players.some((p) => p.id === you.id && p.waiting);
export const mySide = (s: Pick<StateMsg, 'you' | 'players'>): Role => (amWaiting(s) ? 'runner' : s.you.role);

/** For whoever is on the move. Someone who has to stay where they are has no map to see it on. */
const AFOOT = new Set<GameEvent['kind']>(['pinged', 'ghosted', 'zone', 'closing', 'dropped', 'looted', 'surprise', 'fogged', 'exposed', 'marked']);
export const isNews = (e: Pick<GameEvent, 'kind'>, s: Pick<StateMsg, 'you' | 'players'>) => !amWaiting(s) || !AFOOT.has(e.kind);

/** The server's own rule, which forgives a phone that is not sure where it is. */
export const beside = (me: LatLng & { acc: number }, spot: LatLng) => distance(me, spot) <= RESCUE_RANGE + Math.min(15, me.acc / 2);

export interface Friend {
  id: string;
  name: string;
  /** Null until some phone has said where. */
  at: LatLng | null;
  held: number;
}

/** Everyone a free runner can set free, nearest first, and those nobody can find yet at the end. */
export function friendsWaiting(state: Pick<StateMsg, 'game' | 'you' | 'players'>, me: LatLng | null): Friend[] {
  const { game, players } = state;
  const away = (f: Friend) => (f.at ? (me ? distance(me, f.at) : 0) : Infinity);
  return players.filter((p) => p.waiting && withMe(state, p)).map((p): Friend => {
    const w = game.waiting.find((q) => q.id === p.id);
    return { id: p.id, name: p.name, at: w ? { lat: w.lat, lng: w.lng } : null, held: w?.held ?? 0 };
  }).sort((a, b) => (away(a) === away(b) ? 0 : away(a) - away(b)));
}

/** Whether the friend belongs above the objective: whatever I am standing at comes first, and then whatever is nearer. */
export function friendFirst(friend: Friend | undefined, { game }: Pick<StateMsg, 'game'>, me: (LatLng & { acc: number }) | null): boolean {
  if (!friend?.at) return false;
  const goal = me && game.objectives?.open.length ? nearestOf(game.objectives.open, me) : null;
  if (!me || !goal || beside(me, friend.at)) return true;
  return !onIt(me, goal) && distance(me, friend.at) < distance(me, goal);
}

/** Where people wait. For a free runner who is close, also the ground that counts. */
export const waitingPips = ({ game, you, players }: StateMsg, me: LatLng | null, held: (w: { id: string; held: number }) => number): Pip[] =>
  game.waiting.filter((w) => w.id !== you.id).map((w) => ({
    id: `waiting-${w.id}`, kind: 'waiting', side: 'runner', label: players.find((p) => p.id === w.id)?.name ?? 'Someone', note: 'caught',
    held: held(w), acc: you.role === 'runner' && me && distance(me, w) < APPROACH ? RESCUE_RANGE : undefined, lat: w.lat, lng: w.lng,
  }));
