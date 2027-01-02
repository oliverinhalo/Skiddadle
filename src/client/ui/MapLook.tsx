import { useState } from 'react';
import boldDay from '../art/looks/bold-day.webp';
import boldNight from '../art/looks/bold-night.webp';
import detailedDay from '../art/looks/detailed-day.webp';
import detailedNight from '../art/looks/detailed-night.webp';
import simpleDay from '../art/looks/simple-day.webp';
import simpleNight from '../art/looks/simple-night.webp';
import type { Look } from '../map/skin';
import { Icon } from './icons';
import { Fold, Segmented, Toggle } from './kit';
import './mapLook.css';
import { type Choice, setMap, useKeptDark, useMapChoice, useMapSkin } from './theme';

/** The same few streets each time, drawn by the map itself. `node scripts/looks.mjs` draws them again. */
const LOOKS: { look: Look; name: string; about: string; day: string; night: string }[] = [
  { look: 'simple', name: 'Simple', about: 'Quiet streets, so the zone and the players stand out.', day: simpleDay, night: simpleNight },
  { look: 'detailed', name: 'Detailed', about: 'Like the maps on your phone, with stations, shops, cafés, toilets and drinking water.', day: detailedDay, night: detailedNight },
  { look: 'bold', name: 'Bold', about: 'Strong lines and dark edges, for bright sun or tired eyes.', day: boldDay, night: boldNight },
];

/** How the map looks on this phone. Nobody else sees it, and it changes nothing about the game. */
export function MapLook() {
  const [open, setOpen] = useState(false);
  const { look, light, flat, large } = useMapChoice();
  const { theme } = useMapSkin();
  const kept = useKeptDark();
  const now = LOOKS.find((l) => l.look === look)!;
  return (
    <div className="map-look">
      <button type="button" className="menu-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        Map <span className="count">{now.name}</span> <Icon name="chevron" turn={open ? 180 : 0} />
      </button>
      <Fold open={open}><section>
        <div className="looks" role="group" aria-label="Map style">
          {LOOKS.map((l) => (
            <button key={l.look} type="button" aria-pressed={l.look === look} onClick={() => setMap({ look: l.look })}>
              <img src={l[theme]} width="112" height="92" alt="" />
              <span>{l.name}</span>
            </button>
          ))}
        </div>
        <p className="hint">{now.about}</p>
        <div className="row stack">
          <span className="row-label">Map colours{kept && <small>Always dark while you hide</small>}</span>
          <Segmented<Choice> label="Map colours" value={light} onChange={(to) => setMap({ light: to })}
            options={[{ value: 'auto', label: 'Like the app' }, { value: 'day', label: 'Day' }, { value: 'night', label: 'Night' }]} />
        </div>
        <Toggle label="3D buildings" hint="Turn this off to see what is behind them" value={!flat} onChange={(on) => setMap({ flat: !on })} />
        <Toggle label="Larger names" hint="For streets and places" value={large} onChange={(on) => setMap({ large: on })} />
      </section></Fold>
    </div>
  );
}
