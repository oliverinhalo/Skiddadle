import { type LatLng, bearing, distance } from '../shared/geo';
import type { PublicPlayer, StateMsg } from '../shared/protocol';
import { circleAt, edgeDistance } from '../shared/zone';
import { clock } from './ui/format';

/** Someone or something the compass can point at. */
export interface Sight {
  id: string;
  kind: 'hunter' | 'runner' | 'waiting' | 'drop' | 'mark' | 'control' | 'zone' | 'lead';
  name: string;
  /** Degrees from north. */
  way: number;
  metres: number;
  /** Where they were, and not where they are. */
  old?: boolean;
  /** One or two words about how much to trust it, or how long it lasts. */
  note?: string;
  number?: number;
}

/** Someone on the map, live or from their last ping. */
export interface Spotted {
  p: PublicPlayer;
  at: LatLng;
  live: boolean;
  when: number;
}

/** Nearer than this, a hunter matters more to a runner than anything else. */
const CLOSE = 150;

/** Everything this player may see and which way it is, with whatever matters most to them first. */
export function sightsFrom({ game, you, players, marks }: StateMsg, seen: Spotted[], me: LatLng, now: number): Sight[] {
  const runner = you.role === 'runner';
  const to = (at: LatLng) => ({ way: bearing(me, at), metres: distance(me, at) });
  const near = (a: Sight, b: Sight) => a.metres - b.metres;
  const people = seen.map((t): Sight & { live: boolean } => ({
    id: t.p.id, kind: t.p.role === 'hunter' ? 'hunter' : 'runner', name: t.p.name, live: t.live,
    ...(t.live ? {} : { old: true, note: `${clock(now - t.when)} ago` }), ...to(t.at),
  })).sort(near);
  const foes = people.filter((s) => (s.kind === 'hunter') === runner);
  const team = people.filter((s) => (s.kind === 'hunter') !== runner);
  const controls = (game.objectives?.open ?? [])
    .map((o): Sight => ({ id: `control-${o.id}`, kind: 'control', name: `Objective ${o.id}`, number: o.id, ...to(o) })).sort(near);
  const stuck = game.waiting.filter((w) => w.id !== you.id)
    .map((w): Sight => ({ id: `waiting-${w.id}`, kind: 'waiting', name: players.find((p) => p.id === w.id)?.name ?? 'Someone', note: 'Caught', ...to(w) })).sort(near);

  const list: Sight[] = [];
  if (you.outsideSince !== null && game.live) {
    list.push({ id: 'zone', kind: 'zone', name: 'Back to the zone', way: to(circleAt(game.live, now).c).way, metres: Math.max(0, -edgeDistance(game.live, me, now)) });
  }
  const { lead } = you;
  if (runner) list.push(...foes.filter((s) => s.metres < CLOSE), ...[...controls, ...stuck].sort(near), ...foes.filter((s) => s.metres >= CLOSE));
  else {
    // Someone shown live is worth more than where somebody was.
    list.push(...foes.filter((s) => s.live));
    if (lead) list.push({ id: 'lead', kind: 'lead', name: 'Nearest runner', old: true, note: `${clock(now - lead.at)} ago`, way: lead.bearing, metres: lead.metres });
    list.push(...foes.filter((s) => !s.live));
  }
  if (game.drop) list.push({ id: 'drop', kind: 'drop', name: 'Supply drop', note: `${clock(game.drop.until - now)} left`, ...to(game.drop) });
  for (const [id, m] of Object.entries(marks)) {
    list.push({ id: `mark-${id}`, kind: 'mark', name: id === you.id ? 'Your mark' : `${players.find((p) => p.id === id)?.name ?? 'A friend'}’s mark`, ...to(m) });
  }
  if (!runner) list.push(...controls, ...stuck);
  return [...list, ...team];
}

/** How far out on the dial something sits, from 0 to 1. Each doubling is the same step, so near things have room. */
export const reach = (metres: number) => Math.max(0, Math.min(1, Math.log(Math.max(metres, 1) / 10) / Math.log(80)));
