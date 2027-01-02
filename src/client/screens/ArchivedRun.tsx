import './game.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Replay, StateMsg } from '../../shared/protocol';
import { baseRing, zoneStateAt } from '../../shared/zone';
import { WAYS } from '../indoors';
import { lasted } from '../lasted';
import { headline, logLines } from '../log';
import { chaseAt } from '../moments';
import { MapEngine, type Pip, type Trail } from '../map/engine';
import { useKey } from '../keys';
import { clock } from '../ui/format';
import { IconButton, Sheet } from '../ui/kit';
import { keepNamesApart } from '../ui/labels';
import { useTheme } from '../ui/theme';
import { Bars } from './Lasted';
import { LogList, when } from './PastGames';

const still = matchMedia('(prefers-reduced-motion: reduce)');

interface Props {
  run: { state: StateMsg; replay: Replay };
  onClose: () => void;
}

export default function ArchivedRun(props: Props) {
  return props.run.state.game.settings.indoors ? <Indoors {...props} /> : <Chase {...props} />;
}

/** In a house there was no map to play it back on. */
function Indoors({ run: { state, replay }, onClose }: Props) {
  const { game, players, you } = state;
  const { play } = game.settings;
  const lines = logLines({ ...game, play, log: replay.log ?? [], players, teams: game.teams?.list ?? null });
  return (
    <Sheet title={headline({ ...game, play, players }).replace(/ wins?$/, ' won')} onClose={onClose} className="past-sheet">
      <p className="past-when">{when(game.endedAt)}, {WAYS[play].name.toLowerCase()}, lasted {clock(game.endedAt - game.startedAt)}</p>
      <Bars bars={lasted(state, replay)} play={play} you={you.id} />
      <section>
        <h2>What happened</h2>
        <LogList lines={lines} />
      </section>
      <p className="aside">Players who opted out appear as Anonymous.</p>
    </Sheet>
  );
}

function Chase({ run, onClose }: Props) {
  const { state, replay } = run;
  const { game, players, you } = state;
  const box = useRef<HTMLDivElement>(null);
  const head = useRef(game.startedAt);
  const [map, setMap] = useState<MapEngine | null>(null);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(!still.matches);
  const theme = useTheme();
  const span = Math.max(1000, game.endedAt - game.startedAt);
  const lines = useMemo(() => (replay.log ? logLines({ ...game, log: replay.log, players, teams: game.teams?.list ?? null }) : []), [run]);

  useEffect(() => {
    const engine = new MapEngine(box.current!, theme);
    setMap(engine);
    return () => engine.destroy();
  }, []);

  useEffect(() => {
    map?.setTheme(theme);
  }, [map, theme]);

  useEffect(() => {
    if (!map || !game.zone) return;
    map.setZone(game.zone);
    map.fit(baseRing(game.zone));
    return () => {
      map.setPips([]);
      map.setTrails([]);
    };
  }, [map, game.zone]);

  useEffect(() => {
    if (!map || !game.zone) return;
    const now = game.startedAt + at * span;
    head.current = now;
    map.setZone(game.zone, zoneStateAt(replay.plan!, now), () => head.current);
    const pips: Pip[] = [];
    const trails: Trail[] = [];
    for (const { p, here, side } of chaseAt(game, players, replay, now)) {
      pips.push({ id: p.id, kind: p.id === you.id ? 'me' : side, side, label: p.name, ...here });
      const from = now - Math.max(30_000, span * 0.12);
      const recent = (replay.tracks[p.id] ?? []).filter((step) => step[0] >= from && step[0] <= now)
        .map(([, lat, lng]) => ({ lat, lng }));
      trails.push({ side, kind: 'track', points: recent });
    }
    map.setPips(pips, { glide: false });
    map.setTrails(trails);
  }, [map, at, game, players, replay, span, you.id]);
  useEffect(() => (map ? keepNamesApart(map.map.getContainer()) : undefined), [map, replay]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const dt = now - last;
      if (dt < 40) return;
      last = now;
      setAt((was) => {
        const next = was + dt / 30_000;
        if (next >= 1) setPlaying(false);
        return Math.min(1, next);
      });
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const toggle = () => {
    if (at >= 1) setAt(0);
    setPlaying(!playing);
  };
  useKey(' ', toggle, { inside: true });
  const goTo = (then: number) => {
    box.current!.scrollIntoView({ block: 'nearest' });
    setAt(Math.max(0, then / span - 0.03));
    setPlaying(true);
  };
  return (
    <Sheet title={headline({ ...game, players }).replace(/ wins?$/, ' won')} onClose={onClose} className="past-sheet">
      <p className="past-when">{when(game.endedAt)}, lasted {clock(span)}</p>
      <div ref={box} className="archive-map" role="img" aria-label="Map replay of the saved run" />
      <div className="replay">
        <IconButton icon={playing ? 'pause' : 'play'} label={playing ? 'Pause replay' : 'Play replay'} keyName="Space" onClick={toggle} />
        <div className="scrub">
          <input type="range" min={0} max={1000} value={Math.round(at * 1000)} aria-label="Replay position"
            aria-valuetext={clock(at * span)} onChange={(e) => {
              setPlaying(false);
              setAt(Number(e.target.value) / 1000);
            }} />
        </div>
        <b>{clock(at * span)}</b>
      </div>
      {lines.length > 0 && <section>
        <h2>What happened</h2>
        <LogList lines={lines} onPick={goTo} />
      </section>}
      <p className="aside">Players who opted out appear as Anonymous, and their routes are not included.</p>
    </Sheet>
  );
}
