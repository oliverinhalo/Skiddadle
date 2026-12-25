import { useEffect, useMemo, useRef, useState } from 'react';
import { type LatLng, lerpLatLng } from '../../shared/geo';
import type { PublicPlayer, StateMsg, Track } from '../../shared/protocol';
import { zoneStateAt } from '../../shared/zone';
import type { MapEngine, Pip, Trail } from '../map/engine';
import { net, useNet } from '../net';
import { clock, metres } from '../ui/format';
import { IconButton, useClearance } from '../ui/kit';

/** However long the game was, its replay takes about this long. */
const REPLAY_SECONDS = 30;

function placeAt(track: Track, t: number): LatLng | null {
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

export function Results({ map, state }: { map: MapEngine; state: StateMsg }) {
  const { game, you, players } = state;
  const { replay } = useNet();
  const panel = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(true);
  const head = useRef(game.startedAt);
  const span = Math.max(1000, game.endedAt - game.startedAt);
  const infection = game.settings.infection;

  useClearance(map, panel, 16, () => map.fitZone({ pitch: 30 }));
  useEffect(() => void net.send({ t: 'replay' }), []);

  useEffect(() => {
    if (!replay) return;
    map.setZone(game.zone, zoneStateAt(replay.plan, game.startedAt), () => head.current);
    map.fitZone({ pitch: 30 });
    return () => {
      map.setPips([]);
      map.setTrails([]);
    };
  }, [map, replay]);

  useEffect(() => {
    if (!replay || !playing) return;
    let frame = 0, last = performance.now();
    const loop = (t: number) => {
      frame = requestAnimationFrame(loop);
      const dt = t - last;
      if (dt < 40) return;
      last = t;
      setAt((v) => {
        const next = v + dt / 1000 / REPLAY_SECONDS;
        if (next >= 1) setPlaying(false);
        return Math.min(1, next);
      });
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [replay, playing]);

  useEffect(() => {
    if (!replay) return;
    const t = game.startedAt + at * span;
    head.current = t;
    map.setZone(game.zone, zoneStateAt(replay.plan, t), () => head.current);
    const pips: Pip[] = [];
    const trails: Trail[] = [];
    for (const p of players) {
      const track = replay.tracks[p.id];
      if (!track || p.startRole === 'out') continue;
      const caught = p.caughtAt !== null && t >= p.caughtAt;
      if (caught && (!infection || p.caughtHow === 'left')) continue;
      const side = p.startRole === 'hunter' || caught ? 'hunter' : 'runner';
      const here = placeAt(track, t);
      if (!here) continue;
      pips.push({ id: p.id, kind: side, side, label: p.name, ...here });
      const from = t - Math.max(30_000, span * 0.12);
      const recent = track.filter((k) => k[0] >= from && k[0] <= t).map((k) => ({ lat: k[1], lng: k[2] }));
      trails.push({ side, kind: 'track', points: [...recent, here] });
    }
    map.setPips(pips);
    map.setTrails(trails);
  }, [map, replay, at]);

  const survived = (p: PublicPlayer) => (p.caughtAt ?? game.endedAt) - game.startedAt;
  const { runners, hunters, badges } = useMemo(() => {
    const played = players.filter((p) => p.startRole !== 'out');
    const top = (list: PublicPlayer[], score: (p: PublicPlayer) => number) => {
      const best = [...list].sort((a, b) => score(b) - score(a))[0];
      return best && score(best) > 0 ? best.id : null;
    };
    const badges: Record<string, string[]> = {};
    const give = (id: string | null, badge: string) => id && (badges[id] ??= []).push(badge);
    give(top(played, (p) => p.catches), 'Most catches');
    give(top(played, (p) => p.distance), 'Furthest run');
    const caught = played.filter((p) => p.startRole === 'runner' && p.caughtAt);
    if (game.winner === 'hunters' && caught.length > 1) give(top(caught, survived), 'Last one standing');
    return {
      runners: played.filter((p) => p.startRole === 'runner').sort((a, b) => survived(b) - survived(a)),
      hunters: played.filter((p) => p.startRole === 'hunter').sort((a, b) => b.catches - a.catches),
      badges,
    };
  }, [players]);

  const row = (p: PublicPlayer) => {
    const by = players.find((q) => q.id === p.caughtBy)?.name;
    const fate =
      p.startRole === 'hunter' ? `${p.catches} caught`
        : p.caughtAt === null ? 'Got away'
        : p.caughtHow === 'left' ? `Left after ${clock(survived(p))}`
        : p.caughtHow === 'zone' ? `Zone got them at ${clock(survived(p))}`
        : `Caught at ${clock(survived(p))}${by ? ` by ${by}` : ''}`;
    return (
      <li key={p.id}>
        <span className={`avatar side-${p.startRole}`}>{[...p.name][0].toUpperCase()}</span>
        <span className="who">
          <b>{p.name}{p.id === you.id && ' (you)'}</b>
          <small>{fate}{p.startRole === 'runner' && p.catches ? `, then caught ${p.catches}` : ''}</small>
          {badges[p.id] && <span className="badges">{badges[p.id].map((b) => <i key={b}>{b}</i>)}</span>}
        </span>
        <span className="far">{metres(p.distance)}</span>
      </li>
    );
  };

  return (
    <div ref={panel} className="panel results">
      <header className={`verdict side-${game.winner === 'hunters' ? 'hunter' : 'runner'}`}>
        <h1>{game.winner === 'hunters' ? 'Hunters win' : 'Runners win'}</h1>
        <p>{game.winner === 'hunters' ? `Everyone caught in ${clock(game.endedAt - game.startedAt)}` : `${runners.filter((p) => p.caughtAt === null).length} of ${runners.length} got away`}</p>
      </header>
      <div className="replay">
        <IconButton icon={playing ? 'pause' : 'play'} label={playing ? 'Pause replay' : 'Play replay'} onClick={() => {
          if (at >= 1) setAt(0);
          setPlaying(!playing);
        }} />
        <input type="range" min={0} max={1000} value={Math.round(at * 1000)} aria-label="Replay position"
          aria-valuetext={clock(at * span)} onChange={(e) => { setPlaying(false); setAt(Number(e.target.value) / 1000); }} />
        <output>{clock(at * span)}</output>
      </div>
      <section>
        <h2>Runners</h2>
        <ul className="players scores">{runners.map(row)}</ul>
        <h2>Hunters</h2>
        <ul className="players scores">{hunters.map(row)}</ul>
      </section>
      <p className="hint">Locations from this game are deleted within 6 hours.</p>
      <footer className="start-bar">
        {you.host ? <button type="button" className="button primary" onClick={() => net.send({ t: 'again' })}>Play again</button>
          : <p>Stay here to play again when the host is ready.</p>}
        <button type="button" className="button" onClick={() => net.leave()}>Leave</button>
      </footer>
    </div>
  );
}
