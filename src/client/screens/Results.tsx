import { useEffect, useMemo, useRef, useState } from 'react';
import { POINTS, type PublicPlayer, type StateMsg } from '../../shared/protocol';
import { rescueOn } from '../../shared/settings';
import { zoneStateAt } from '../../shared/zone';
import { useBack } from '../back';
import type { MapEngine, Pip, Trail } from '../map/engine';
import { type Moment, momentsOf, placeAt, waitingAt } from '../moments';
import { net, useNet } from '../net';
import { objectiveVerdict } from '../objectives';
import { native } from '../platform';
import { useBest } from '../record';
import { clock, metres } from '../ui/format';
import { Icon } from '../ui/icons';
import { IconButton, Sheet, toast, useClearance } from '../ui/kit';
import { placeNames } from '../ui/labels';
import { drawPoster } from './poster';
import { TalkLine } from './Talk';

/** However long the game was, its replay takes about this long. */
const REPLAY_SECONDS = 30;
const still = matchMedia('(prefers-reduced-motion: reduce)');

export function Results({ map, state }: { map: MapEngine; state: StateMsg }) {
  const { game, you, players } = state;
  const { replay } = useNet();
  const panel = useRef<HTMLDivElement>(null);
  // Asked first, because sliding through the replay is easily taken for the gesture that goes back.
  const [leaving, setLeaving] = useState(false);
  useBack(() => setLeaving(true));
  // It plays by itself, unless this phone has been asked to keep still. Then it starts at the finish.
  const [at, setAt] = useState(still.matches ? 1 : 0);
  const [playing, setPlaying] = useState(!still.matches);
  const head = useRef(game.startedAt);
  const span = Math.max(1000, game.endedAt - game.startedAt);
  const infection = game.settings.infection;
  const best = useBest(state, replay);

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
      if (waitingAt(replay.freed, p.id, t)) continue;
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
  useEffect(() => {
    const id = setInterval(() => placeNames(map.map.getContainer(), 'hunter'), 250);
    return () => clearInterval(id);
  }, [map]);

  // The server sends the routes only to people who played.
  const tookPart = players.find((p) => p.id === state.you.id)?.startRole !== 'out';
  const [poster, setPoster] = useState<{ blob: Blob; url: string } | null>(null);
  useEffect(() => () => void (poster && URL.revokeObjectURL(poster.url)), [poster]);
  const makePoster = async () => {
    const blob = replay && (await drawPoster(state, replay).catch(() => null));
    if (blob) setPoster({ blob, url: URL.createObjectURL(blob) });
    else toast('Could not make the picture. Try again.', 'warn');
  };

  const moments = useMemo(() => (replay ? momentsOf(game, players, replay) : []), [replay]);
  /** Plays the run-up to a moment, close enough to see it happen. */
  const watch = (m: Moment) => {
    panel.current?.scrollTo({ top: 0 });
    setAt(Math.max(0, (m.at - game.startedAt) / span - 0.06));
    setPlaying(true);
    if (m.place) map.goTo(m.place, 17);
  };
  const called = (id: string | null) => players.find((p) => p.id === id)?.name ?? 'someone';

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
        : p.caughtAt === null ? (game.winner === 'runners' ? 'Got away' : 'Not caught')
        : p.caughtHow === 'left' ? `Left after ${clock(survived(p))}`
        : p.caughtHow === 'zone' ? `Zone got them at ${clock(survived(p))}`
        : `Caught at ${clock(survived(p))}${by ? ` by ${by}` : ''}`;
    const freed = replay?.freed.filter((f) => f.id === p.id).length ?? 0;
    return (
      <li key={p.id}>
        <i className={`mark ${p.startRole}`} />
        <span className="who">
          <b>{p.name}{p.id === you.id && ' (you)'}</b>
          <small>{fate}{freed > 0 && `, set free ${freed === 1 ? 'once' : `${freed} times`}`}{p.startRole === 'runner' && p.catches ? `, then caught ${p.catches}` : ''}</small>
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
        <p>{objectiveVerdict(game, players) ?? (game.winner === 'hunters' ? `Everyone caught in ${clock(game.endedAt - game.startedAt)}` : `${runners.filter((p) => p.caughtAt === null).length} of ${runners.length} got away`)}</p>
        {best && <p className="best">{best}</p>}
      </header>
      {tookPart ? <>
        <div className="replay">
          <IconButton icon={playing ? 'pause' : 'play'} label={playing ? 'Pause replay' : 'Play replay'} onClick={() => {
            if (at >= 1) setAt(0);
            if (!playing) map.fitZone({ pitch: 30 });
            setPlaying(!playing);
          }} />
          <div className="scrub">
          <span className="ticks" aria-hidden="true">{moments.map((m) => <i key={m.kind} style={{ left: `${((m.at - game.startedAt) / span) * 100}%` }} />)}</span>
          <input type="range" min={0} max={1000} value={Math.round(at * 1000)} aria-label="Replay position"
            aria-valuetext={clock(at * span)} onChange={(e) => { setPlaying(false); setAt(Number(e.target.value) / 1000); }} />
          </div>
          <b aria-hidden="true">{clock(at * span)}</b>
        </div>
        {moments.length > 0 && (
          <div className="moments">
            {moments.map((m) => (
              <button key={m.kind} type="button" onClick={() => watch(m)}>
                <small>{m.kind === 'shave' ? 'Closest shave' : m.kind === 'first' ? 'First caught' : 'Last caught'}, {clock(m.at - game.startedAt)}</small>
                <b>{called(m.runner)}</b>
                <small>{m.kind === 'shave' ? `${metres(m.metres!)} from ${called(m.hunter)}` : m.hunter ? `by ${called(m.hunter)}` : m.zone ? 'by the zone' : 'gave up'}</small>
              </button>
            ))}
          </div>
        )}
        <button type="button" className="button poster-button" disabled={!replay} onClick={makePoster}><Icon name="share" /> Share the result</button>
      </> : <p className="aside latecomer">You joined after this game, so its map stays private. You are in for the next one.</p>}
      <TalkLine state={state} />
      {game.rounds > 1 && !game.practice && (
        <section>
          <h2>After {game.rounds} rounds</h2>
          <ol className="table">
            {[...players].filter((p) => p.online || p.points).sort((a, b) => b.points - a.points).map((p, _, all) => (
              <li key={p.id} className={p.id === you.id ? 'mine' : ''}>
                {/* Level players share a place. */}
                <i>{all.findIndex((q) => q.points === p.points) + 1}</i><b>{p.name}</b><span>{p.points}</span>
              </li>
            ))}
          </ol>
          <p className="aside">{POINTS.away} points for getting away{game.settings.objectives > 0 && ' with every objective taken'}, {POINTS.catch} for each catch{game.settings.objectives > 0 && `, ${POINTS.objective} for each objective`}{rescueOn(game.settings) && `, ${POINTS.rescue} for each friend set free`}.</p>
        </section>
      )}
      <section>
        <h2>Runners</h2>
        <ul className="players scores">{runners.map(row)}</ul>
        <h2>Hunters</h2>
        <ul className="players scores">{hunters.map(row)}</ul>
      </section>
      <p className="hint">Locations from this game are deleted within 6 hours.</p>
      <footer className="start-bar">
        {you.host ? <button type="button" className="slab go" onClick={() => net.send({ t: 'again' })}>Play again</button>
          : <p>Stay here to play again when the host is ready.</p>}
        <button type="button" className="button" onClick={() => net.leave()}>Leave</button>
      </footer>
      {poster && <PosterSheet {...poster} onClose={() => setPoster(null)} />}
      {leaving && (
        <Sheet title="Leave this game?" onClose={() => setLeaving(false)}>
          <p className="aside">You cannot watch it again after you leave.</p>
          <button type="button" className="slab course" onClick={() => net.leave()}>Leave game</button>
        </Sheet>
      )}
    </div>
  );
}

function PosterSheet({ blob, url, onClose }: { blob: Blob; url: string; onClose: () => void }) {
  const file = new File([blob], 'skiddadle.png', { type: 'image/png' });
  const canShare = !!navigator.canShare?.({ files: [file] });
  return (
    <Sheet title="The whole chase" onClose={onClose} className="poster-sheet">
      <img src={url} alt="Poster showing who won and everyone's route" />
      <p className="aside">It shows the shape of the game, with no streets or place names.</p>
      {canShare ? (
        <button type="button" className="slab go" onClick={() => navigator.share({ files: [file] }).catch(() => {})}>Share <Icon name="share" size={22} /></button>
      ) : native ? <p className="aside">Take a screenshot to share it from the app.</p> : (
        <a className="slab go" href={url} download="skiddadle.png">Save the picture <Icon name="arrow" size={22} turn={180} /></a>
      )}
    </Sheet>
  );
}
