import { type LatLng, distance } from '../shared/geo';
import { type GameView, OBJECTIVE_HOLD, OBJECTIVE_RANGE, type Objective, type PublicPlayer } from '../shared/protocol';
import type { Pip } from './map/engine';
import { clock } from './ui/format';

/** Near enough to want to see exactly how close is close enough. */
const APPROACH = 120;
/** Fills the gaps between the server's updates, so that a ring being held fills smoothly. */
export class Holding {
  private known = new Map<number | string, { held: number; at: number; rising: boolean }>();

  /** `full` is how long it takes, in milliseconds. */
  constructor(private full = OBJECTIVE_HOLD) {}

  /** Whether somebody was there, by the last word on it. */
  rising = (id: number | string) => !!this.known.get(id)?.rising;

  /** How much of it is done at this moment, from 0 to 1. */
  now(o: { id: number | string; held: number }, t: number): number {
    const was = this.known.get(o.id);
    let k = was;
    if (!k || k.held !== o.held) {
      k = { held: o.held, at: t, rising: o.held > (was?.held ?? 0) };
      this.known.set(o.id, k);
    }
    // The server speaks up at each quarter. With no word for longer than one takes, they have probably gone.
    const since = Math.min(t - k.at, this.full / 4 + 500);
    // Only the server can say that it is finished.
    return k.rising ? Math.max(k.held, Math.min(0.99, k.held + since / this.full)) : k.held;
  }
}

/** The server's own rule, which forgives a phone that is not sure where it is. */
export const onIt = (me: LatLng & { acc: number }, o: LatLng) => distance(me, o) <= OBJECTIVE_RANGE + Math.min(15, me.acc / 2);

export const nearestOf = (open: Objective[], me: LatLng) => [...open].sort((a, b) => distance(me, a) - distance(me, b))[0];

/** Their marks on the map, with the ground that counts once you are close. */
export const controlPips = (open: Objective[], me: LatLng | null, held: (o: Objective) => number): Pip[] =>
  open.map((o) => ({
    id: `control-${o.id}`, kind: 'control', side: 'runner', number: o.id, held: held(o), lat: o.lat, lng: o.lng,
    acc: me && distance(me, o) < APPROACH ? OBJECTIVE_RANGE : undefined,
  }));

/** Why this side won, when the objectives decided it. */
export function objectiveVerdict(game: Pick<GameView, 'objectives' | 'winner' | 'startedAt' | 'endedAt'>, players: Pick<PublicPlayer, 'startRole' | 'caughtAt'>[]): string | null {
  const o = game.objectives;
  if (!o?.total) return null;
  const left = o.total - o.taken;
  const took = clock(game.endedAt - game.startedAt);
  if (game.winner === 'runners') return left ? null : o.total === 1 ? `Objective taken in ${took}` : `All ${o.total} objectives taken in ${took}`;
  if (!left || !players.some((p) => p.startRole === 'runner' && p.caughtAt === null)) return null;
  return `Time ran out with ${left} of ${o.total} objective${o.total === 1 ? '' : 's'} left`;
}
