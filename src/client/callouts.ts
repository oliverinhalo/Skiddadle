import { type LatLng, bearing, distance } from '../shared/geo';
import type { Lead } from '../shared/protocol';
import type { Cue } from './near';
import { metres } from './ui/format';

/** What the voice says: short, most useful word first, and only what this player could see on the map. */

const COMPASS = ['north', 'north east', 'east', 'south east', 'south', 'south west', 'west', 'north west'];
const AROUND = ['ahead', 'ahead, to the right', 'to your right', 'behind you, to the right', 'behind you', 'behind you, to the left', 'to your left', 'ahead, to the left'];
const eighth = (degrees: number) => Math.round((((degrees % 360) + 360) % 360) / 45) % 8;

/** Which way someone is really going. Standing still they may turn round, so then nobody knows. */
export class Facing {
  private been: (LatLng & { t: number })[] = [];

  step(me: LatLng | null, now: number): number | null {
    if (!me) return null;
    this.been = [...this.been.filter((p) => now - p.t < 10_000), { lat: me.lat, lng: me.lng, t: now }];
    const from = this.been[0];
    return distance(from, me) > 8 ? bearing(from, me) : null;
  }
}

function far(m: number): string {
  const round = m < 100 ? Math.max(10, Math.round(m / 10) * 10) : m < 975 ? Math.round(m / 50) * 50 : m;
  return metres(round).replace(/ m$/, ' metres').replace(/ km$/, ' kilometres').replace(/ ft$/, ' feet').replace(/ mi$/, ' miles');
}

/** "behind you", or a compass point when it is not clear which way they face. */
export const wayWords = (to: number, facing: number | null) => (facing === null ? COMPASS[eighth(to)] : AROUND[eighth(to - facing)]);

/** "70 metres, behind you". */
export function whereabouts(me: LatLng, at: LatLng, facing: number | null): string {
  const m = distance(me, at);
  return m < 12 ? 'right next to you' : `${far(m)}, ${wayWords(bearing(me, at), facing)}`;
}

export interface Foe {
  name: string;
  at: LatLng;
}

export function nearCall(role: 'hunter' | 'runner', cue: Cue, nearest: Foe | undefined, me: LatLng, facing: number | null): string | null {
  if (cue === 0) return role === 'runner' ? 'All clear' : null;
  if (!nearest) return null;
  return `${role === 'runner' ? 'Hunter' : nearest.name}, ${whereabouts(me, nearest.at, facing)}`;
}

/** For hunters, as each ping lands: the two nearest, and how many more there are. */
export function pingCall(runners: Foe[], me: LatLng, facing: number | null): string | null {
  if (!runners.length) return null;
  const near = [...runners].sort((a, b) => distance(me, a.at) - distance(me, b.at)).slice(0, 2);
  const more = runners.length - near.length;
  return `${near.map((r) => `${r.name}, ${whereabouts(me, r.at, facing)}`).join('. ')}${more ? `. And ${more} more` : ''}`;
}

/** The same for a compass-only game, where all a hunter gets is a way to go. */
export const leadCall = (lead: Lead, facing: number | null) => `Nearest runner, ${far(lead.metres)}, ${wayWords(lead.bearing, facing)}`;

export const outsideCall = (me: LatLng, home: LatLng, facing: number | null) =>
  `Outside the zone. Go ${wayWords(bearing(me, home), facing).replace('to your ', '').replace('behind you', 'back')}`;

const TIMES = [30, 10, 5, 2, 1];
/** As the clock passes each of these, and not when it starts below one. */
export function timeCall(before: number, left: number): string | null {
  const passed = TIMES.findLast((m) => before > m * 60_000 && left <= m * 60_000);
  return passed ? `${passed} minute${passed === 1 ? '' : 's'} left` : null;
}
