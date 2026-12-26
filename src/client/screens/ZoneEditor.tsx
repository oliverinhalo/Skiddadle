import { type FormEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LatLng } from '../../shared/geo';
import type { Place } from '../../shared/protocol';
import { type Zone, ZONE_LIMITS, checkZone, finalRadius, zoneArea, zoneCenter } from '../../shared/zone';
import { useBack } from '../back';
import { play } from '../fx';
import { locator, useMe } from '../location';
import type { MapEngine } from '../map/engine';
import { findPlaces } from '../places';
import { metres } from '../ui/format';
import { Icon } from '../ui/icons';
import { IconButton, Segmented, useClearance } from '../ui/kit';

const MIN = Math.log(ZONE_LIMITS.minRadius);
const MAX = Math.log(5000);

/** Tap to place a circle, or tap out the corners of any shape. */
export function ZoneEditor({ map, zone, near, finalPct, onSave, onCancel }: {
  map: MapEngine; zone: Zone | null; near: LatLng | null; finalPct: number | null; onSave: (z: Zone) => void; onCancel: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useBack(onCancel);
  const { me, gps } = useMe();
  const [mode, setMode] = useState<Zone['type']>(zone?.type ?? 'circle');
  const [circle, setCircle] = useState(() =>
    zone?.type === 'circle'
      ? { center: zone.center, radius: zone.radius }
      : {
          center: zone ? zoneCenter(zone) : (near ?? map.center),
          radius: zone ? Math.sqrt(zoneArea(zone) / Math.PI) : 300,
        },
  );
  const [points, setPoints] = useState<LatLng[]>(zone?.type === 'polygon' ? zone.points : []);

  const draft: Zone = mode === 'circle' ? { type: 'circle', ...circle } : { type: 'polygon', points };
  const checked = checkZone(draft);
  const problem = typeof checked === 'string' ? checked : null;

  // Before the first fit, so it has something to fit to.
  useLayoutEffect(() => {
    if (mode === 'circle' || points.length >= 3) map.setZone(draft);
  }, []);
  useClearance(map, panel, 66, () => map.fitZone());
  // The button that opened this has gone, so the keyboard and screen reader start again at the top.
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);

  useEffect(() => {
    const drawn = mode === 'circle' || points.length >= 3;
    map.setZone(drawn ? draft : null);
    map.setGhost(drawn && !problem && finalPct ? { c: zoneCenter(draft), r: finalRadius(draft, finalPct) } : null);
    if (mode === 'circle') {
      map.setCorners([circle.center], (_, center) => setCircle((c) => ({ ...c, center })), 'centre');
    } else {
      map.setCorners(points, (i, p) => setPoints((all) => all.map((q, j) => (j === i ? p : q))));
    }
  }, [map, mode, circle, points, finalPct]);

  useEffect(() => {
    map.onTap = (p) => {
      play('tap');
      if (mode === 'circle') setCircle((c) => ({ ...c, center: p }));
      else setPoints((all) => (all.length < ZONE_LIMITS.maxPoints ? [...all, p] : all));
    };
    return () => {
      map.onTap = null;
    };
  }, [map, mode]);

  // Jump to the player once, if they ask for it before the GPS has settled.
  const [seeking, setSeeking] = useState(false);
  useEffect(() => {
    if (!seeking || !me) return;
    setSeeking(false);
    if (mode === 'circle') setCircle((c) => ({ ...c, center: me }));
    map.goTo(me, 15.5);
  }, [seeking, me]);

  const size = mode === 'circle' ? circle.radius * 2 : 2 * Math.sqrt(zoneArea(draft.type === 'polygon' && points.length < 3 ? { type: 'circle', center: map.center, radius: 0 } : draft) / Math.PI);

  return (
    <>
      <h1 className="unseen" ref={title} tabIndex={-1}>Draw the zone</h1>
      <PlaceSearch map={map} onPick={(p) => {
        // A town is not a zone. Go there, but start from a size people can run around.
        const radius = p.radius && p.radius < 2500 ? Math.max(100, Math.round(p.radius / 25) * 25) : 300;
        if (mode === 'circle') {
          setCircle({ center: { lat: p.lat, lng: p.lng }, radius });
          map.setZone({ type: 'circle', center: p, radius });
          map.fitZone();
        } else map.goTo(p, 15.5);
      }} />
      <div ref={panel} className="panel editor">
        <Segmented label="Zone shape" value={mode} onChange={setMode}
          options={[{ value: 'circle', label: 'Circle' }, { value: 'polygon', label: 'Tap out a shape' }]} />
        <div className="editor-tip">
          <span>{mode === 'circle' ? 'Tap the map to move the circle' : points.length < 3 ? 'Tap the map to add corners' : 'Drag corners to adjust, or tap to add more'}</span>
          {mode === 'circle' ? <b aria-hidden="true">{metres(size)}</b>
            : <output>{points.length < 3 ? `${points.length} of 3 corners` : !problem && `${metres(size)} wide`}</output>}
        </div>
        {mode === 'circle' ? (
            <label className="slider">
              <span className="unseen">Size</span>
              <input type="range" min={0} max={1000} aria-valuetext={`${metres(size)} wide`}
                value={Math.round(((Math.log(circle.radius) - MIN) / (MAX - MIN)) * 1000)}
                onChange={(e) => {
                  const r = Math.exp(MIN + (Number(e.target.value) / 1000) * (MAX - MIN));
                  setCircle((c) => ({ ...c, radius: r < 200 ? Math.round(r / 5) * 5 : Math.round(r / 25) * 25 }));
                }}
                onPointerUp={() => map.fitZone()} onKeyUp={() => map.fitZone()} />
            </label>
          ) : (
            <div className="shape-tools">
              <button type="button" className="button" disabled={!points.length} onClick={() => setPoints(points.slice(0, -1))}><Icon name="undo" /> Undo</button>
              <button type="button" className="button" disabled={!points.length} onClick={() => setPoints([])}><Icon name="trash" /> Clear</button>
            </div>
          )}
        <IconButton icon="target" className="locate" label="Go to my location" onClick={() => {
            setSeeking(true);
            if (gps !== 'ok') void locator.start();
          }} />
        {problem && points.length >= 3 && mode === 'polygon' && <p className="problem" role="alert">{problem}</p>}
        <div className="editor-actions">
          <button type="button" className="button" onClick={onCancel}>Cancel</button>
          <button type="button" className="button primary" disabled={!!problem} onClick={() => typeof checked !== 'string' && onSave(checked)}>Use this zone</button>
        </div>
      </div>
    </>
  );
}

function PlaceSearch({ map, onPick }: { map: MapEngine; onPick: (p: Place) => void }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Place[] | null>(null);
  const [note, setNote] = useState('');
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  const search = async (e: FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    (document.activeElement as HTMLElement | null)?.blur();
    running.current?.abort();
    const mine = (running.current = new AbortController());
    setFound(null);
    setNote('Searching');
    try {
      const places = await findPlaces(query.trim(), map.center, AbortSignal.any([mine.signal, AbortSignal.timeout(12_000)]));
      setFound(places);
      setNote(places.length ? '' : 'Nothing found. Try a nearby street or town.');
    } catch {
      if (!mine.signal.aborted) setNote('Search is not working right now. You can still drag the map.');
    }
  };
  const clear = () => {
    running.current?.abort();
    setFound(null);
    setNote('');
  };
  useBack(clear, !!(note || found?.length));
  return (
    <form className="place-search" role="search" onSubmit={search}>
      <div className="place-field">
        <Icon name="search" size={20} />
        <input type="search" aria-label="Find a place" placeholder="Find a park, street or town" value={query}
          enterKeyHint="search" autoComplete="off" onChange={(e) => { setQuery(e.target.value); clear(); }} />
        {query && <button type="submit">Search</button>}
      </div>
      {(note || found?.length) ? (
        <div className="place-results" role="status">
          {note && <p>{note}</p>}
          {found?.map((p, i) => (
            <button key={i} type="button" onClick={() => { setQuery(p.name); clear(); onPick(p); }}>
              <b>{p.name}</b>{p.where && <small>{p.where}</small>}
            </button>
          ))}
        </div>
      ) : null}
    </form>
  );
}
