import { type FormEvent, useEffect, useRef, useState } from 'react';
import { toXY } from '../../shared/geo';
import type { Zone } from '../../shared/zone';
import { useMe } from '../location';
import { metres, wide } from '../ui/format';
import { Icon } from '../ui/icons';
import { IconButton, Sheet } from '../ui/kit';
import { type SavedZone, ZONE_NAME_LENGTH, forgetZone, renameZone, wayToZone, zoneWidth } from '../zones';
import './zones.css';

const across = (z: Zone) => wide(zoneWidth(z));
const plainName = (z: Zone) => `${across(z)} ${z.type === 'circle' ? 'circle' : 'shape'}`;
const titleOf = (s: SavedZone) => s.name ?? plainName(s.zone);

/** The zones this phone has played before, to put on the map, rename or remove. */
export function YourZones({ zones, onChange, onPick }: {
  zones: SavedZone[]; onChange: (zones: SavedZone[]) => void; onPick: (picked: SavedZone, title: string) => void;
}) {
  const { me } = useMe();
  const [changing, setChanging] = useState<SavedZone | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const away = (z: Zone) => {
    const way = me && wayToZone(z, me);
    return way === null ? '' : way ? `${metres(way)} away` : 'right here';
  };
  // Its button went with it, so the keyboard and screen reader carry on from the top of what is left.
  const count = useRef(zones.length);
  useEffect(() => {
    if (zones.length < count.current) list.current?.querySelector('button')?.focus();
    count.current = zones.length;
  }, [zones]);
  return (
    <>
      <div className="place-results your-zones" id="your-zones">
        <p>Played before, kept only on this phone.</p>
        <ul ref={list} aria-label="Your zones">
          {zones.map((s, i) => (
            <li key={i}>
              <button type="button" onClick={() => onPick(s, titleOf(s))}>
                <Outline zone={s.zone} />
                <span>
                  <b>{titleOf(s)}</b>
                  <small>{[s.name && `${across(s.zone)} wide`, away(s.zone)].filter(Boolean).join(', ')}</small>
                </span>
              </button>
              <IconButton icon="edit" label={`Rename or remove ${titleOf(s)}`} onClick={() => setChanging(s)} />
            </li>
          ))}
        </ul>
      </div>
      {changing && (
        <ChangeZone saved={changing} onClose={() => setChanging(null)} onDone={(left) => {
          setChanging(null);
          onChange(left);
        }} />
      )}
    </>
  );
}

function ChangeZone({ saved, onClose, onDone }: { saved: SavedZone; onClose: () => void; onDone: (left: SavedZone[]) => void }) {
  const [name, setName] = useState(saved.name ?? '');
  const rename = (e: FormEvent) => {
    e.preventDefault();
    onDone(renameZone(saved.zone, name));
  };
  return (
    <Sheet title={titleOf(saved)} onClose={onClose}>
      <form onSubmit={rename}>
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={ZONE_NAME_LENGTH}
            autoComplete="off" autoCapitalize="sentences" enterKeyHint="done" placeholder={plainName(saved.zone)} />
        </label>
        <button type="button" className="text-button" onClick={() => onDone(forgetZone(saved.zone))}><Icon name="trash" /> Remove this zone</button>
        <button className="slab go">Save the name</button>
      </form>
    </Sheet>
  );
}

/** The zone as it was drawn, which says more about a shape than its size does. */
function Outline({ zone }: { zone: Zone }) {
  if (zone.type === 'circle') return <svg className="icon" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5" /></svg>;
  const ring = zone.points.map((p) => toXY(p, zone.points[0]));
  const [xs, ys] = [ring.map((p) => p.x), ring.map((p) => p.y)];
  const [left, right, low, high] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const scale = 20 / Math.max(right - left, high - low);
  const at = ring.map((p) => `${12 + (p.x - (left + right) / 2) * scale},${12 - (p.y - (low + high) / 2) * scale}`);
  return <svg className="icon" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><polygon points={at.join(' ')} /></svg>;
}
