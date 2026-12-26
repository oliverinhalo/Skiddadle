import { useEffect } from 'react';
import type { StateMsg } from '../../shared/protocol';
import { liveView, nearest, useMini } from '../live';
import { useMe } from '../location';
import type { MapEngine } from '../map/engine';
import { net } from '../net';
import { clock, useClock } from '../ui/format';
import './mini.css';

/** The app as a small floating window: the map around you, and one strip with what matters most. */
export function Mini({ map, state }: { map: MapEngine; state: StateMsg }) {
  return useMini() ? <Small map={map} state={state} /> : null;
}

function Small({ map: engine, state }: { map: MapEngine; state: StateMsg }) {
  const { map } = engine;
  const { me } = useMe();
  const now = useClock(500);
  const view = liveView(state, me, net.live, now, 0);
  const near = nearest(state, me, net.live);

  useEffect(() => {
    const before = { center: map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
    const { asleep } = engine;
    engine.asleep = false;
    return () => {
      engine.asleep = asleep;
      map.jumpTo(before);
    };
  }, [engine]);

  // You in the middle, and close enough in that whoever is nearest is only just in view.
  const { clientWidth: w, clientHeight: h } = map.getContainer();
  const reach = Math.min(w, h) * 0.4;
  const across = near && me ? Math.log2((78_271.5 * Math.cos((me.lat * Math.PI) / 180) * reach) / Math.max(1, near.metres)) : 15;
  const zoom = Math.floor(Math.min(16.5, Math.max(13.5, across)) * 2) / 2;
  useEffect(() => {
    if (me) map.easeTo({ center: [me.lng, me.lat], zoom, pitch: 0, bearing: 0, duration: 600 });
    else engine.fitZone({ instant: true });
  }, [engine, me?.lat, me?.lng, zoom]);

  const over = state.game.phase === 'ended';
  return (
    <div className={`mini side-${view?.side ?? 'out'} ${view?.urgent ? 'urgent' : ''}`}>
      {view && <b>{clock(view.endsAt - (view.pausedAt || now))}</b>}
      <span>{view?.title ?? (over ? (state.game.winner === 'hunters' ? 'Hunters win' : 'Runners win') : 'Waiting for the next round')}</span>
    </div>
  );
}
