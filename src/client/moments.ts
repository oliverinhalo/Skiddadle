import { type LatLng, distance, lerpLatLng } from '../shared/geo';
import type { GameView, PublicPlayer, Replay, Track } from '../shared/protocol';

/** Where someone was at a given time, from the points recorded along their route. */
export function placeAt(track: Track, t: number): LatLng | null {
  if (!track.length || t < track[0][0]) return null;
  let lo = 0, hi = track.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (track[mid][0] <= t) lo = mid;
    else hi = mid - 1;
  }
  const a = track[lo], b = track[lo + 1];
  const from = { lat: a[1], lng: a[2] };
  return b ? lerpLatLng(from, { lat: b[1], lng: b[2] }, (t - a[0]) / (b[0] - a[0])) : from;
}

export interface Moment {
  kind: 'first' | 'shave' | 'last';
  /** Server time. */
  at: number;
  runner: string;
  hunter: string | null;
  /** For a close shave. */
  metres?: number;
  place: LatLng | null;
}

/** They have to have been this far apart first, or everyone's closest call would be the starting line. */
const APART = 60;
/** Nearer than this and it was a close shave. */
const SHAVE = 40;
/** The run-up to being caught is not an escape. */
const RUN_UP = 45_000;

/** The parts of a game worth watching again, in the order they happened. */
export function momentsOf(game: Pick<GameView, 'hideUntil' | 'endedAt'>, players: PublicPlayer[], replay: Replay): Moment[] {
  const { tracks } = replay;
  const runners = players.filter((p) => p.startRole === 'runner');
  const moments: Moment[] = [];

  const caught = runners.filter((p) => p.caughtAt !== null && p.caughtHow !== 'left').sort((a, b) => a.caughtAt! - b.caughtAt!);
  const caughtMoment = (p: PublicPlayer, kind: 'first' | 'last'): Moment => ({
    kind, at: p.caughtAt!, runner: p.id, hunter: p.caughtBy, place: placeAt(tracks[p.id] ?? [], p.caughtAt!),
  });
  if (caught.length) moments.push(caughtMoment(caught[0], 'first'));
  if (caught.length > 1) moments.push(caughtMoment(caught.at(-1)!, 'last'));

  let best: Moment | null = null;
  for (const r of runners) {
    const free = r.caughtAt === null ? game.endedAt : r.caughtAt - RUN_UP;
    for (const h of players) {
      if (h.id === r.id || !tracks[h.id]) continue;
      // A caught runner counts as a hunter from then on.
      const from = Math.max(game.hideUntil, h.startRole === 'hunter' ? 0 : h.startRole === 'runner' && h.role === 'hunter' ? (h.caughtAt ?? Infinity) : Infinity);
      let apart = false;
      for (const [at, lat, lng] of tracks[r.id] ?? []) {
        if (at < from || at > free) continue;
        const them = placeAt(tracks[h.id], at);
        if (!them) continue;
        const metres = distance({ lat, lng }, them);
        if (metres > APART) apart = true;
        else if (apart && metres < Math.min(SHAVE, best?.metres ?? Infinity)) {
          best = { kind: 'shave', at, runner: r.id, hunter: h.id, metres, place: { lat, lng } };
        }
      }
    }
  }
  if (best) moments.push(best);
  return moments.sort((a, b) => a.at - b.at);
}
