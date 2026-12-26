import { useRef } from 'react';
import { bearing, distance } from '../../shared/geo';
import { RESCUE_HOLD, type StateMsg } from '../../shared/protocol';
import type { Me } from '../location';
import { Holding } from '../objectives';
import { type Friend, beside } from '../rescue';
import { clock, metres } from '../ui/format';
import { Icon } from '../ui/icons';
import './rescue.css';

const seconds = (n: number) => `${n} second${n === 1 ? '' : 's'}`;
const toGo = (done: number) => `${seconds(Math.max(1, Math.ceil(((1 - done) * RESCUE_HOLD) / 1000)))} to go`;

/** How far each rescue has got, for whoever may know. */
export function useRescues(now: number) {
  const { current: holding } = useRef(new Holding(RESCUE_HOLD));
  return { held: (w: { id: string; held: number }) => holding.now(w, now), rising: holding.rising };
}
type Rescues = ReturnType<typeof useRescues>;

/** One line under the map, in the place of an objective: the nearest friend to set free. */
export function RescueLine({ friends, me, now, up, safeUntil, rescues, onPick }: {
  friends: Friend[]; me: Me | null; now: number; up: number; safeUntil: number | null; rescues: Rescues; onPick: (friend: Friend) => void;
}) {
  const [friend] = friends;
  if (!friend) return null;
  const { at, name } = friend;
  const mark = <i className="goal-mark friend">{[...name][0]?.toUpperCase()}</i>;
  if (!at) return <div className="goal-line">{mark}<span><b>{name} is caught</b><small>Ask where they are. Their phone has not said.</small></span></div>;
  const done = rescues.held(friend);
  const here = !!me && beside(me, at);
  const wait = safeUntil !== null && safeUntil > now ? Math.ceil((safeUntil - now) / 1000) : 0;
  return (
    <button type="button" className={`goal-line ${here ? 'here' : ''}`} onClick={() => onPick(friend)}>
      {done > 0 && <i className="goal-fill" style={{ transform: `scaleX(${done})` }} />}
      {mark}
      {here ? (wait ? <span><b>Not just yet</b><small>You can set {name} free in {seconds(wait)}</small></span>
        : <span><b>Stay close</b><small>{name} is free in {toGo(done).replace(' to go', '')}</small></span>)
        : <span><b>Set {name} free</b><small>{done > 0 && rescues.rising(friend.id) ? 'Someone is with them' : friends.length > 1 ? `${friends.length} friends are waiting` : 'Go and stand next to them'}</small></span>}
      {!here && me && <em><Icon name="arrow" size={20} turn={bearing(me, at) - up} /> {metres(distance(me, at))}</em>}
    </button>
  );
}

/** Takes the place of the map for someone waiting to be set free. A hunter may be looking, so it says nothing about where anyone is. */
export function CaughtScreen({ state, rescues }: { state: StateMsg; rescues: Rescues }) {
  const { game, you } = state;
  const mine = game.waiting.find((w) => w.id === you.id);
  const done = mine ? rescues.held(mine) : 0;
  const helped = !!mine && done > 0 && rescues.rising(mine.id);
  return (
    <section className="caught-screen" aria-label="You are caught">
      <h2>Stay where you are</h2>
      <p>A friend can set you free. They have to stand next to you for {seconds(RESCUE_HOLD / 1000)}.</p>
      <div className="caught-bar" role="progressbar" aria-label="Being set free" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(done * 100)}>
        <i style={{ transform: `scaleX(${done})` }} />
      </div>
      <p className="caught-how"><b>{helped ? toGo(done) : mine ? 'Nobody is with you yet' : 'Your friends cannot see where you are'}</b>
        {!mine && ' Turn on your location, or send them a message.'}</p>
    </section>
  );
}

/** The first moments after being set free: the new code, and how long nobody can catch you. */
export function FreeScreen({ until, now, tag, onClose }: { until: number; now: number; tag: string | null; onClose: () => void }) {
  return (
    <section className="free-screen" aria-label="You are free">
      <h2>You are free. Go!</h2>
      <p>Nobody can catch you for <b>{clock(until - now)}</b></p>
      {tag && <p>Your new tag code<b className="free-code">{tag}</b></p>}
      <button type="button" className="slab" onClick={onClose}>Show the map <Icon name="arrow" size={22} turn={90} /></button>
    </section>
  );
}
