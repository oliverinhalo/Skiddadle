import type { LatLng } from '../shared/geo';
import { type LivePositions, type PublicPlayer, type StateMsg, isReferee } from '../shared/protocol';
import { edgeAt } from '../shared/zone';

/** Whether I look after this game instead of playing it. */
export const amReferee = ({ game, you, players }: Pick<StateMsg, 'game' | 'you' | 'players'>) =>
  players.some((p) => p.id === you.id && isReferee(p, game.phase));

export interface Watched {
  p: PublicPlayer;
  /** Where they are, once their phone has said so. */
  at: LatLng | null;
  /** Why somebody may want to look after them, in a word or two. */
  trouble: string | null;
}

/** Everyone who plays, and whoever may need somebody first. Otherwise they stay in one order, so that they can be found again. */
export function watchOver({ game, players }: Pick<StateMsg, 'game' | 'players'>, live: LivePositions, now: number): Watched[] {
  const all = players.filter((p) => p.role !== 'out' || p.waiting).map((p): Watched => {
    const l = live[p.id];
    const at = l ? { lat: l[0], lng: l[1] } : game.waiting.find((w) => w.id === p.id) ?? null;
    // As forgiving with a phone that is not sure where it is as the server.
    const edge = l && game.live ? edgeAt(game.live, { lat: l[0], lng: l[1] }, now) : null;
    const trouble = p.lost ? 'Signal lost'
      : !p.bot && p.gps !== 'ok' ? 'Location off'
      : edge && edge.metres < -Math.min(20, l[2] / 2) ? (edge.off ? 'Off limits' : 'Outside the zone')
      : p.lingers ? 'Not moving'
      : p.battery !== null ? `Battery ${p.battery}%`
      : null;
    return { p, at, trouble };
  });
  const rank = ({ p, trouble }: Watched) => (trouble ? 0 : p.role === 'hunter' ? 2 : 1);
  return all.sort((a, b) => rank(a) - rank(b));
}
