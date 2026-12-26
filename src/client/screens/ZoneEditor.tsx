import { type FormEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LatLng } from '../../shared/geo';
import type { Place } from '../../shared/protocol';
import { type Zone, ZONE_LIMITS, checkZone, finalRadius, zoneCenter } from '../../shared/zone';
import { useBack } from '../back';
import { play } from '../fx';
import { locator, useMe } from '../location';
import type { MapEngine } from '../map/engine';
import { findPlaces } from '../places';
import { wide } from '../ui/format';
import { Icon } from '../ui/icons';
import { IconButton, Segmented, useClearance } from '../ui/kit';
import { type Named, type SavedZone, nameFor, notePlace, savedZones, zoneWidth } from '../zones';
import { YourZones } from './YourZones';

const MIN = Math.log(ZONE_LIMITS.minRadius);
const MAX = Math.log(5000);

/** A circle in the same place and of the same size. */
const roundOff = (z: Zone) => (z.type === 'circle' ? { center: z.center, radius: z.radius } : { center: zoneCenter(z), radius: zoneWidth(z) / 2 });

/** Tap to place a circle, or tap out the corners of any shape. */
export function ZoneEditor({ map, zone, near, finalPct, onSave, onCancel }: {
  map: MapEngine; zone: Zone | null; near: LatLng | null; finalPct: number | null; onSave: (z: Zone) => void; onCancel: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useBack(onCancel);
  const { me, gps } = useMe();
  const [mode, setMode] = useState<Zone['type']>(zone?.type ?? 'circle');
  const [circle, setCircle] = useState(() => (zone ? roundOff(zone) : { center: near ?? map.center, radius: 300 }));
  const [points, setPoints] = useState<LatLng[]>(zone?.type === 'polygon' ? zone.points : []);
  // What the place is called, for when this zone is offered again.
  const [place, setPlace] = useState<Named | null>(() => zone && nameFor(zone));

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

  const size = mode === 'polygon' && points.length < 3 ? 0 : zoneWidth(draft);

  return (
    <>
      <h1 className="unseen" ref={title} tabIndex={-1}>Draw the zone</h1>
      <PlaceSearch map={map} title={title} onPick={(p) => {
        // A town is not a zone. Go there, but start from a size people can run around.
        const reach = p.radius && p.radius < 2500 ? p.radius : 0;
        const radius = reach ? Math.max(100, Math.round(reach / 25) * 25) : 300;
        setPlace({ name: p.name, lat: p.lat, lng: p.lng, reach });
        if (mode === 'circle') {
          setCircle({ center: { lat: p.lat, lng: p.lng }, radius });
          map.setZone({ type: 'circle', center: p, radius });
          map.fitZone();
        } else map.goTo(p, 15.5);
      }} onReuse={({ zone: again, name }) => {
        setPlace(name ? { name, ...zoneCenter(again), reach: 0 } : null);
        setMode(again.type);
        setCircle(roundOff(again));
        setPoints(again.type === 'polygon' ? again.points : []);
        map.setZone(again);
        map.fitZone();
      }} />
      <div ref={panel} className="panel editor">
        <Segmented label="Zone shape" value={mode} onChange={setMode}
          options={[{ value: 'circle', label: 'Circle' }, { value: 'polygon', label: 'Tap out a shape' }]} />
        <div className="editor-tip">
          <span>{mode === 'circle' ? 'Tap the map to move the circle' : points.length < 3 ? 'Tap the map to add corners' : 'Drag corners to adjust, or tap to add more'}</span>
          {mode === 'circle' ? <b aria-hidden="true">{wide(size)}</b>
            : <output>{points.length < 3 ? `${points.length} of 3 corners` : !problem && `${wide(size)} wide`}</output>}
        </div>
        {mode === 'circle' ? (
            <label className="slider">
              <span className="unseen">Size</span>
              <input type="range" min={0} max={1000} aria-valuetext={`${wide(size)} wide`}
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
          <button type="button" className="button primary" disabled={!!problem} onClick={() => {
            if (typeof checked === 'string') return;
            notePlace(place);
            onSave(checked);
          }}>Use this zone</button>
        </div>
      </div>
    </>
  );
}

function PlaceSearch({ map, title, onPick, onReuse }: {
  map: MapEngine; title: RefObject<HTMLElement | null>; onPick: (p: Place) => void; onReuse: (s: SavedZone) => void;
}) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Place[] | null>(null);
  const [note, setNote] = useState('');
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  const [zones, setZones] = useState(savedZones);
  const [listed, setListed] = useState(false);
  const [placed, setPlaced] = useState('');
  const toggle = useRef<HTMLButtonElement>(null);
  const again = useRef<HTMLButtonElement>(null);
  // Removing the last one takes the list and its button away, so start again at the top.
  const had = useRef(zones.length);
  useEffect(() => {
    if (had.current && !zones.length) title.current?.focus();
    had.current = zones.length;
  }, [zones]);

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
    setListed(false);
  };
  const close = () => {
    setListed(false);
    toggle.current?.focus();
  };
  useBack(clear, !!(note || found?.length));
  useBack(close, listed);
  return (
    <div className="place-search" onKeyDown={(e) => listed && e.key === 'Escape' && !(e.target as Element).closest('dialog') && close()}>
      <form role="search" onSubmit={search}>
        <div className="place-field">
          <Icon name="search" size={20} />
          <input type="search" aria-label="Find a place" placeholder={zones.length ? 'Find a place' : 'Find a park, street or town'} value={query}
            enterKeyHint="search" autoComplete="off" onChange={(e) => { setQuery(e.target.value); clear(); }} />
          {query ? <button ref={again} type="submit">Search</button> : zones.length > 0 && (
            <button ref={toggle} type="button" className="zones-button" aria-expanded={listed} aria-controls="your-zones" onClick={() => setListed(!listed)}>Your zones</button>
          )}
        </div>
      </form>
      {(note || found?.length) ? (
        <div className="place-results" role="status">
          {note && <p>{note}</p>}
          {found?.map((p, i) => (
            <button key={i} type="button" onClick={() => {
              setQuery(p.name);
              clear();
              // The list goes away with the button that was pressed. Not the search box, which would bring up the keyboard.
              again.current?.focus();
              setPlaced(`${p.name} is on the map.`);
              onPick(p);
            }}>
              <b>{p.name}</b>{p.where && <small>{p.where}</small>}
            </button>
          ))}
        </div>
      ) : null}
      {listed && (
        <YourZones zones={zones} onPick={(s, title) => {
          setPlaced(`${title} is on the map.`);
          close();
          onReuse(s);
        }} onChange={(left) => {
          setZones(left);
          if (!left.length) setListed(false);
        }} />
      )}
      <p className="unseen" role="status">{placed}</p>
    </div>
  );
}
