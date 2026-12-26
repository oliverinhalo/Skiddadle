import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LatLng } from '../../shared/geo';
import { distance } from '../../shared/geo';
import type { Lead, StateMsg } from '../../shared/protocol';
import { wayWords } from '../callouts';
import { compass, useCompass } from '../compass';
import { turnBetween } from '../heading';
import type { Me } from '../location';
import { type Seen, type Sight, reach, sightsFrom } from '../sights';
import { clock, metres } from '../ui/format';
import { Icon } from '../ui/icons';
import './compass.css';

/** The scale: rings at these distances, in metres. */
const RINGS = [50, 200];
/** How far from the middle things sit, on a dial 100 across from the middle to the rim. */
const [INNER, OUTER] = [50, 77];
const out = (m: number) => INNER + (OUTER - INNER) * reach(m);

const reduced = matchMedia('(prefers-reduced-motion: reduce)');

/** Turns the dial by hand, frame by frame and only while it is turning, because React has no need to know. */
function useSpin(dial: RefObject<HTMLElement | null>, walking: number | null) {
  const aim = useRef<(way: number) => void>(() => {});
  useLayoutEffect(() => {
    let shown: number | null = null;
    let to = 0;
    let frame = 0;
    let last = 0;
    const draw = (t: number) => {
      const off = turnBetween(shown!, to);
      // The compass has been smoothed already. A direction of walking comes in jumps.
      const k = reduced.matches || Math.abs(off) < 0.2 ? 1 : 1 - Math.exp((last - t) / (compass.way === null ? 180 : 45));
      last = t;
      shown = shown! + off * k;
      dial.current?.style.setProperty('--way', `${shown.toFixed(2)}deg`);
      frame = k === 1 ? 0 : requestAnimationFrame(draw);
    };
    aim.current = (way) => {
      to = way;
      if (shown === null) shown = way;
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(draw);
    };
    const stop = compass.onTurn(aim.current);
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, []);
  useEffect(() => {
    if (compass.way === null) aim.current(walking ?? 0);
  }, [walking, compass.way === null]);
}

/** The same angle, written so that a needle goes the short way round to it. */
function useShortWay(way: number) {
  const was = useRef(way);
  const next = was.current + turnBetween(was.current, way);
  useEffect(() => {
    was.current = next;
  });
  return next;
}

export function Compass({ state, me, now, seen, panel }: {
  state: StateMsg; me: Me | null; now: number; seen: Seen[]; panel: RefObject<HTMLElement | null>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const dial = useRef<HTMLDivElement>(null);
  const { state: sensor, poor } = useCompass(true);
  const [pick, setPick] = useState<string | null>(null);
  useSpin(dial, me?.heading ?? null);
  // It fills whatever the panel leaves free.
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const watch = new ResizeObserver(() => box.current?.style.setProperty('--below', `${el.offsetHeight}px`));
    watch.observe(el);
    return () => watch.disconnect();
  }, [panel]);

  const facing = compass.way ?? me?.heading ?? null;
  const sights = me ? sightsFrom(state, seen, me, now) : [];
  const main = sights.find((s) => s.id === pick) ?? sights[0];
  const lined = !!main && facing !== null && Math.abs(turnBetween(facing, main.way)) < 12;

  return (
    <section ref={box} className={`compass side-${state.you.role}`} aria-label="Compass">
      <div ref={dial} className={`dial ${lined ? 'lined' : ''}`}>
        <div className="rose">
          <Rose />
          {main && <Needle sight={main} />}
          {/* Drawn from the least important up, so that what matters most is on top. */}
          {[...sights].reverse().filter((s) => s.kind !== 'zone').map((s) => (
            <button key={s.id} type="button" className={`sight sight-${s.kind} ${s.old ? 'old' : ''} ${s === main ? 'main' : ''}`}
              style={{ '--to': `${s.way}deg`, '--out': out(s.metres) } as React.CSSProperties}
              aria-label={`${s.name}, ${metres(s.metres)}, ${wayWords(s.way, facing)}`} aria-pressed={s === main}
              onClick={() => setPick(s.id === pick ? null : s.id)}>
              <b>{s.kind === 'control' ? s.number : s.kind === 'hunter' || s.kind === 'runner' ? [...s.name][0]?.toUpperCase() : ''}</b>
            </button>
          ))}
        </div>
        {RINGS.map((m) => <small key={m} className="scale" style={{ '--out': out(m) } as React.CSSProperties} aria-hidden="true">{metres(m)}</small>)}
        <i className="ahead" />
        <div className="reading">
          {main ? <>
            <span>{main.name}</span>
            <b>{main.metres < 12 && !main.old ? 'Here' : metres(main.metres)}</b>
            <small>{main.metres < 12 && !main.old ? 'Look around' : wayWords(main.way, facing)}</small>
            {main.note && <small>{main.note}</small>}
          </> : <>
            <span>{me ? 'Nobody in sight' : 'Finding you'}</span>
            <b>{clock(state.game.nextPing - now)}</b>
            <small>to the next ping</small>
          </>}
        </div>
      </div>
      <p className="bearings">
        {sensor === 'ask' ? <button type="button" className="button primary" onClick={() => compass.allow()}>Turn on the compass</button>
          : sensor === 'on' ? (poor
            ? <b>Unsure of north. Swing your phone in a figure of eight.</b>
            : facing !== null && <>You are facing {wayWords(facing, null)}</>)
          : sensor === 'none' ? (facing === null
            ? <b>No compass here. Walk a few steps to turn the dial.</b>
            : <>No compass here, so the dial turns as you walk</>)
          : null}
      </p>
    </section>
  );
}

function Needle({ sight }: { sight: Sight }) {
  const way = useShortWay(sight.way);
  return (
    <svg className={`needle needle-${sight.kind}`} viewBox="-100 -100 200 200" aria-hidden="true" style={{ transform: `rotate(${way}deg)` }}>
      <path d="M-13 -36L0 -86L13 -36z" />
    </svg>
  );
}

const TICKS = Array.from({ length: 72 }, (_, i) => i * 5);

/** The part that is the same for everyone: a ring of ink, the points, and the north lines of an orienteering compass. */
function Rose() {
  return (
    <svg className="card" viewBox="-100 -100 200 200" aria-hidden="true">
      <circle r="92" className="bezel" />
      {TICKS.filter((d) => d % 90).map((d) => <path key={d} className={d % 30 ? '' : 'long'} transform={`rotate(${d})`} d={d % 30 ? 'M0 -86V-90' : 'M0 -86V-96'} />)}
      <g className="lines">
        {[-54, -36, -18, 18, 36, 54].map((x) => <path key={x} d={`M${x} ${Math.sqrt(84 ** 2 - x ** 2)}V${-Math.sqrt(84 ** 2 - x ** 2)}`} />)}
        {RINGS.map((m) => <circle key={m} r={out(m)} />)}
      </g>
      {['N', 'E', 'S', 'W'].map((l, i) => (
        <g key={l} transform={`rotate(${i * 90}) translate(0 -92)`}><text className={l === 'N' ? 'north' : ''} style={{ '--at': `${i * 90}deg` } as React.CSSProperties}>{l}</text></g>
      ))}
    </svg>
  );
}

/** Under the map of a compass-only game, where there would otherwise be runners to choose from. */
export function LeadReadout({ lead, me, now, up, nextPing, started }: {
  lead: Lead | null; me: LatLng | null; now: number; up: number; nextPing: number; started: boolean;
}) {
  // Only the phone knows where it stood when the direction came in.
  const stood = useRef<{ at: number; me: LatLng } | null>(null);
  useEffect(() => {
    stood.current = lead && me && now - lead.at < 10_000 ? { at: lead.at, me } : null;
  }, [lead?.at]);
  if (!lead) {
    return <p className="empty"><b>{started ? 'Nobody to point at.' : 'No direction yet.'}</b> {started ? 'The next ping' : 'Head for the middle. The first ping'} lands in {clock(nextPing - now)}.</p>;
  }
  const from = stood.current?.at === lead.at ? stood.current.me : null;
  return (
    <div className="readout">
      <div>
        <small>Nearest runner, {clock(now - lead.at)} ago</small>
        <b><Icon name="arrow" size={20} turn={lead.bearing - up} /> {metres(lead.metres)}</b>
      </div>
      <div>
        <small>{from ? 'You have moved' : 'Next ping'}</small>
        <b>{from && me ? metres(distance(from, me)) : clock(nextPing - now)}</b>
      </div>
    </div>
  );
}
