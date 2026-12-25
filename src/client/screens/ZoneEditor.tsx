import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LatLng } from '../../shared/geo';
import { type Zone, ZONE_LIMITS, checkZone, zoneArea, zoneCenter } from '../../shared/zone';
import { play } from '../fx';
import { locator, useMe } from '../location';
import type { MapEngine } from '../map/engine';
import { metres } from '../ui/format';
import { Icon } from '../ui/icons';
import { IconButton, Segmented, useClearance } from '../ui/kit';

const MIN = Math.log(ZONE_LIMITS.minRadius);
const MAX = Math.log(5000);

/** Tap to place a circle, or tap out the corners of any shape. */
export function ZoneEditor({ map, zone, near, onSave, onCancel }: {
  map: MapEngine; zone: Zone | null; near: LatLng | null; onSave: (z: Zone) => void; onCancel: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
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
  useClearance(map, panel, 70, () => map.fitZone());

  useEffect(() => {
    map.setZone(mode === 'polygon' && points.length < 3 ? null : draft);
    if (mode === 'circle') {
      map.setCorners([circle.center], (_, center) => setCircle((c) => ({ ...c, center })), 'centre');
    } else {
      map.setCorners(points, (i, p) => setPoints((all) => all.map((q, j) => (j === i ? p : q))));
    }
  }, [map, mode, circle, points]);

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
      <div className="editor-tip">
        {mode === 'circle' ? 'Tap the map to move the circle' : points.length < 3 ? 'Tap the map to add corners' : 'Drag corners to adjust, or tap to add more'}
      </div>
      <div ref={panel} className="panel editor">
        <Segmented label="Zone shape" value={mode} onChange={setMode}
          options={[{ value: 'circle', label: 'Circle' }, { value: 'polygon', label: 'Tap out a shape' }]} />
        <div className="editor-tools">
          {mode === 'circle' ? (
            <label className="slider">
              <span>Size</span>
              <input type="range" min={0} max={1000} aria-valuetext={`${metres(size)} across`}
                value={Math.round(((Math.log(circle.radius) - MIN) / (MAX - MIN)) * 1000)}
                onChange={(e) => {
                  const r = Math.exp(MIN + (Number(e.target.value) / 1000) * (MAX - MIN));
                  setCircle((c) => ({ ...c, radius: r < 200 ? Math.round(r / 5) * 5 : Math.round(r / 25) * 25 }));
                }}
                onPointerUp={() => map.fitZone()} onKeyUp={() => map.fitZone()} />
              <output>{metres(size)} across</output>
            </label>
          ) : (
            <div className="shape-tools">
              <button type="button" className="button quiet" disabled={!points.length} onClick={() => setPoints(points.slice(0, -1))}><Icon name="undo" /> Undo</button>
              <button type="button" className="button quiet" disabled={!points.length} onClick={() => setPoints([])}><Icon name="trash" /> Clear</button>
              <output>{points.length < 3 ? `${points.length} of 3 corners` : `About ${metres(size)} across`}</output>
            </div>
          )}
          <IconButton icon="target" label="Go to my location" onClick={() => {
            setSeeking(true);
            if (gps !== 'ok') void locator.start();
          }} />
        </div>
        {problem && points.length >= 3 && mode === 'polygon' && <p className="problem" role="alert">{problem}</p>}
        <div className="editor-actions">
          <button type="button" className="button" onClick={onCancel}>Cancel</button>
          <button type="button" className="button primary" disabled={!!problem} onClick={() => typeof checked !== 'string' && onSave(checked)}>Use this zone</button>
        </div>
      </div>
    </>
  );
}
