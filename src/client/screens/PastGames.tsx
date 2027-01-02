import { useEffect, useMemo, useRef, useState } from 'react';
import { type LatLng, toXY } from '../../shared/geo';
import { type Zone, zoneCenter } from '../../shared/zone';
import { type PastGame, won } from '../history';
import { WAYS } from '../indoors';
import { type LogLine, fateOf, headline, logLines } from '../log';
import { rivals } from '../rivals';
import { clock, metres, wide } from '../ui/format';
import { Icon } from '../ui/icons';
import { Sheet } from '../ui/kit';
import { zoneWidth } from '../zones';
import './game.css';
import './history.css';

const mine = (g: PastGame) => g.players.find((p) => p.id === g.me)!;
const markOf = (p: PastGame['players'][number]) => (p.startRole === 'out' ? 'referee' : p.startRole);

/** What it was called, or the way it was played in a house. */
const whereOf = (g: PastGame) => (g.practice ? 'practice' : g.play && Object.hasOwn(WAYS, g.play) ? WAYS[g.play].name.toLowerCase() : g.place);

/** Such as "Sat 27 Dec, 14:05". The year only once it is another one. */
export function when(at: number): string {
  const day = new Date(at);
  const year = day.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  return day.toLocaleString(navigator.language, { weekday: year ? undefined : 'short', day: 'numeric', month: 'short', year, hour: 'numeric', minute: '2-digit' });
}

/** Enough to see at a glance. Who you met once is not what people look for. */
const RIVALS = 5;

/** Who you play with most, and who gets whom. */
export function Rivals({ games }: { games: PastGame[] }) {
  const all = useMemo(() => rivals(games), [games]);
  const [more, setMore] = useState(false);
  if (!all.length) return null;
  return (
    <section>
      <table className="rivals">
        <caption className="unseen">Who you play with, and how often you caught each other</caption>
        <thead><tr><th scope="col">Playing with</th><th scope="col">You caught</th><th scope="col">Caught you</th></tr></thead>
        <tbody>
          {(more ? all : all.slice(0, RIVALS)).map((r) => (
            <tr key={r.name}><th scope="row">{r.name}<small>{r.games} game{r.games === 1 ? '' : 's'}</small></th>{[r.yours, r.theirs].map((n, i) => <td key={i} className={n ? undefined : 'none'}>{n}</td>)}</tr>
          ))}
        </tbody>
      </table>
      {!more && all.length > RIVALS && <button type="button" className="button past-more" onClick={() => setMore(true)}>Show all {all.length}</button>}
    </section>
  );
}

/** One row for each game. */
export function PastList({ games, onPick }: { games: PastGame[]; onPick: (game: PastGame) => void }) {
  return (
    <ul className="past-list">
      {games.map((g) => (
        <li key={g.id}>
          <button type="button" onClick={() => onPick(g)}>
            <i className={`mark ${markOf(mine(g))}`} />
            <span>
              <b>{fateOf(mine(g), g)}</b>
              <small>{[when(g.endedAt), whereOf(g)].filter(Boolean).join(', ')}</small>
            </span>
            <span className="count">{won(g) === null ? '' : won(g) ? 'Won' : 'Lost'}</span>
            <Icon name="chevron" size={20} turn={-90} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Everything this phone kept of one game. */
export function PastSheet({ game, onClose, onForget }: { game: PastGame; onClose: () => void; onForget: () => void }) {
  const me = mine(game);
  const lines = useMemo(() => logLines(game), [game]);
  const facts = [
    ['Played', clock(game.endedAt - game.startedAt)],
    me.startRole !== 'out' && !game.play && ['You went', metres(me.distance)],
    game.zone && ['Zone', `${wide(zoneWidth(game.zone))} wide`],
    ['Players', String(game.players.filter((p) => p.startRole !== 'out').length)],
  ].filter((f): f is string[] => !!f);
  const order = [...game.players].sort((a, b) =>
    Number(a.startRole === 'out') - Number(b.startRole === 'out') || Number(a.startRole === 'hunter') - Number(b.startRole === 'hunter') || (b.caughtAt ?? Infinity) - (a.caughtAt ?? Infinity) || b.catches - a.catches);
  return (
    <Sheet title={headline(game).replace(/ wins?$/, ' won')} onClose={onClose} className="past-sheet">
      <p className="past-when">{[when(game.endedAt), whereOf(game)].filter(Boolean).join(', ')}</p>
      {game.zone && <Way zone={game.zone} route={game.route} />}
      <dl className="record">{facts.map(([what, much]) => <div key={what}><dt>{what}</dt><dd>{much}</dd></div>)}</dl>
      <section>
        <h3>What happened</h3>
        <LogList lines={lines} />
      </section>
      <section>
        <h3>Players</h3>
        <ul className="players">
          {order.map((p) => (
            <li key={p.id}>
              <i className={`mark ${markOf(p)}`} />
              <span className="who"><b>{p.name}{p.id === game.me && ' (you)'}</b><small>{[game.teams?.[p.team!]?.name, fateOf(p, game)].filter(Boolean).join(', ')}</small></span>
              {p.startRole !== 'out' && !game.play && <span className="far">{metres(p.distance)}</span>}
            </li>
          ))}
        </ul>
      </section>
      <p className="aside">{game.play ? 'Kept only on this phone.' : 'Kept only on this phone, with your route and nobody else\'s.'}</p>
      <div className="record-end"><button type="button" className="button" onClick={onForget}>Remove this game</button></div>
    </Sheet>
  );
}

/** What happened, one line under the other. With `onPick`, each takes you to that moment. */
export function LogList({ lines, onPick }: { lines: LogLine[]; onPick?: (at: number) => void }) {
  return (
    // As wide as the longest time needs, and no wider.
    <ol className="log" style={{ '--time': lines.at(-1)!.at >= 3600_000 ? '3.7rem' : '2.6rem' } as React.CSSProperties}>
      {lines.map((l, i) => {
        const inside = <>
          <time>{clock(l.at)}</time>
          <i className={l.side ? `mark ${l.side}` : 'dot'} />
          {l.big ? <b>{l.text}</b> : <span>{l.text}</span>}
        </>;
        return <li key={i}>{onPick ? <button type="button" onClick={() => onPick(l.at)}>{inside}</button> : inside}</li>;
      })}
    </ol>
  );
}

const [WIDE, HIGH, EDGE] = [320, 200, 14];

/** The zone and the way this phone went, drawn as on an orienteering map: a triangle at the start, two rings at the finish. */
function Way({ zone, route }: { zone: Zone; route: PastGame['route'] }) {
  const [progress, setProgress] = useState(0);
  const [playing, setPlaying] = useState(false);
  const position = useRef(0);
  const setPosition = (next: number) => {
    position.current = next;
    setProgress(next);
  };
  useEffect(() => {
    if (!playing) return;
    const duration = 8000;
    const started = performance.now() - position.current * duration;
    let frame = 0;
    const tick = (now: number) => {
      const next = Math.min(1, (now - started) / duration);
      setPosition(next);
      if (next === 1) setPlaying(false);
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const { outline, off, way, ends, points } = useMemo(() => {
    const mid = zoneCenter(zone);
    const points = route.map(([lat, lng]) => ({ lat, lng }));
    const ring = zone.type === 'polygon' ? zone.points.map((p) => toXY(p, mid))
      : Array.from({ length: 72 }, (_, i) => ({ x: Math.cos((i * Math.PI) / 36) * zone.radius, y: Math.sin((i * Math.PI) / 36) * zone.radius }));
    const all = [...ring, ...points.map((p) => toXY(p, mid))];
    const [xs, ys] = [all.map((p) => p.x), all.map((p) => p.y)];
    const [left, right, low, high] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const scale = Math.min((WIDE - EDGE * 2) / (right - left), (HIGH - EDGE * 2) / (high - low));
    const put = ({ x, y }: { x: number; y: number }) => [WIDE / 2 + (x - (left + right) / 2) * scale, HIGH / 2 - (y - (low + high) / 2) * scale];
    const line = (list: number[][]) => list.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ');
    const drawn = points.map((p: LatLng) => put(toXY(p, mid)));
    return {
      outline: line(ring.map(put)),
      off: (zone.off ?? []).map((area) => line(area.map((p) => put(toXY(p, mid))))),
      way: line(drawn),
      points: drawn as [number, number][],
      ends: drawn.length > 1 ? [drawn[0], drawn.at(-1)!] : null,
    };
  }, [zone, route]);
  const marker = points.length > 1 ? pointAt(points, progress) : null;
  return (
    <>
      <svg className="past-way" viewBox={`0 0 ${WIDE} ${HIGH}`} role="img" aria-label={ends ? 'The zone, and your route through it' : 'The zone'}>
        <polygon className="ring" points={outline} />
        {off.map((shape, i) => <polygon key={i} className="off" points={shape} />)}
        <polyline className="way" points={way} pathLength="1" style={{ strokeDasharray: 1, strokeDashoffset: 1 - progress }} />
        {ends && <>
          <path className="end" d={`M${ends[0][0]} ${ends[0][1] - 7}l6.5 11.2h-13z`} />
          <circle className="end" cx={ends[1][0]} cy={ends[1][1]} r="6.5" /><circle className="end" cx={ends[1][0]} cy={ends[1][1]} r="3.2" />
        </>}
        {marker && <circle className="past-marker" cx={marker[0]} cy={marker[1]} r="5" />}
      </svg>
      {marker && <div className="past-playback">
        <button type="button" className="button" onClick={() => {
          if (position.current >= 1) {
            setPosition(0);
            setPlaying(true);
          } else setPlaying((was) => !was);
        }}>{playing ? 'Pause route' : position.current >= 1 ? 'Play again' : 'Play route'}</button>
        <input type="range" min="0" max="1000" value={Math.round(progress * 1000)}
          aria-label="Route position" onChange={(e) => {
            setPlaying(false);
            setPosition(Number(e.target.value) / 1000);
          }} />
      </div>}
    </>
  );
}

function pointAt(points: [number, number][], fraction: number): [number, number] {
  const lengths = points.slice(1).map((point, i) => Math.hypot(point[0] - points[i][0], point[1] - points[i][1]));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (!total) return points[0];
  let distance = fraction * total;
  for (let i = 0; i < lengths.length; i++) {
    if (!lengths[i]) continue;
    if (distance <= lengths[i]) {
      const part = distance / lengths[i];
      return [points[i][0] + (points[i + 1][0] - points[i][0]) * part, points[i][1] + (points[i + 1][1] - points[i][1]) * part];
    }
    distance -= lengths[i];
  }
  return points.at(-1)!;
}
