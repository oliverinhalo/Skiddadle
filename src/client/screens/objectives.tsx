import { useRef } from 'react';
import { type LatLng, bearing, distance } from '../../shared/geo';
import { OBJECTIVE_HOLD, type Objective, type StateMsg } from '../../shared/protocol';
import { DEFAULTS, RANGES, type Settings, objectivesFor, rescueOn } from '../../shared/settings';
import type { Me } from '../location';
import { Holding, nearestOf, onIt } from '../objectives';
import { clock, metres } from '../ui/format';
import { Icon } from '../ui/icons';
import { Stepper } from '../ui/kit';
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

export const mustReach = (n: number) =>
  `Runners must reach ${n === 1 ? 'the objective' : `all ${n} objectives`} before time is up, or the hunters win.`;
export const COMPASS_ONLY = 'Hunters get a direction and a distance at each ping, not a spot on the map.';

/** In the lobby: the three ways to make it a different game, in sight of anyone setting one up. */
export function Modes({ s, set }: { s: Settings; set: (patch: Partial<Settings>) => void }) {
  const goals = objectivesFor(s);
  const most = Math.min(RANGES.objectives[1], s.duration);
  const rescue = rescueOn(s);
  // Nobody can be set free where caught runners change sides, so one turns the other off, and back on after.
  const joined = useRef(DEFAULTS.infection);
  return <>
    <div className="modes">
      <button type="button" aria-pressed={goals > 0} onClick={() => set({ objectives: goals ? 0 : Math.min(5, most) })}>
        <b>Objectives</b><small>Places runners must reach</small>
      </button>
      <button type="button" aria-pressed={s.compassOnly} onClick={() => set({ compassOnly: !s.compassOnly })}>
        <b>Compass only</b><small>Hunters only get directions</small>
      </button>
      <button type="button" aria-pressed={rescue} onClick={() => {
        if (rescue) return set({ rescue: false, infection: joined.current });
        joined.current = s.infection;
        set({ rescue: true, infection: false });
      }}>
        <b>Rescue</b><small>Friends can free caught runners</small>
      </button>
    </div>
    {goals > 0 && (
      <Stepper label="How many objectives" value={goals} shown={String(goals)} steps={Array.from({ length: most }, (_, i) => i + 1)} onChange={(objectives) => set({ objectives })} />
    )}
  </>;
}
