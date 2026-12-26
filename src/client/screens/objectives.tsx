import { useRef } from 'react';
import { type LatLng, bearing, distance } from '../../shared/geo';
import { OBJECTIVE_HOLD, type Objective, type StateMsg } from '../../shared/protocol';
import type { Me } from '../location';
import { Holding, nearestOf, onIt } from '../objectives';
import { clock, metres } from '../ui/format';
import { Icon } from '../ui/icons';
import './objectives.css';

/** How much of an objective has been done, for whoever may know. */
export function useHeld(now: number): (o: Objective) => number {
  const holding = useRef(new Holding());
  return (o) => holding.current.now(o, now);
}

/** One line under the map: for runners the nearest one to go for, and for hunters which ones to watch. */
export function ObjectiveLine({ state, me, now, up, held, onPick }: {
  state: StateMsg; me: Me | null; now: number; up: number; held: (o: Objective) => number; onPick: (points: LatLng[]) => void;
}) {
  const { you, game } = state;
  const all = game.objectives;
  if (!all || !all.open.length) return null;
  const count = `${all.taken} of ${all.total} taken`;
  if (you.role !== 'runner' || !me) {
    return (
      <button type="button" className="goal-line" onClick={() => onPick(all.open)}>
        <span><b>Objectives</b><small>{count}</small></span>
        <span className="goal-marks" aria-label={`Open: ${all.open.map((o) => o.id).join(', ')}`}>{all.open.map((o) => <i key={o.id} className="goal-mark">{o.id}</i>)}</span>
      </button>
    );
  }
  const next = nearestOf(all.open, me);
  const away = distance(me, next);
  const done = held(next);
  const here = onIt(me, next);
  const soon = next.until - now;
  return (
    <button type="button" className={`goal-line ${here ? 'here' : ''}`} onClick={() => onPick([next])}>
      {done > 0 && <i className="goal-fill" style={{ transform: `scaleX(${done})` }} />}
      <i className="goal-mark">{next.id}</i>
      {here ? <span><b>Stay here</b><small>{Math.max(1, Math.ceil(((1 - done) * OBJECTIVE_HOLD) / 1000))} seconds to go</small></span>
        : <span><b>{done > 0 ? 'Being taken' : 'Nearest objective'}</b><small>{soon < 60_000 ? `Moves in ${clock(soon)}` : count}</small></span>}
      {!here && <em><Icon name="arrow" size={20} turn={bearing(me, next) - up} /> {metres(away)}</em>}
    </button>
  );
}
