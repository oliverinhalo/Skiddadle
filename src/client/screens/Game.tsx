import { useEffect, useRef, useState } from 'react';
import { type GameEvent, type PowerUp, SAYINGS, type StateMsg } from '../../shared/protocol';
import { insideBase, zoneCenter } from '../../shared/zone';
import { offset } from '../../shared/geo';
import { notify, nudge, play } from '../fx';
import { followGame } from '../live';
import { locator, useMe } from '../location';
import { MapEngine } from '../map/engine';
import { net, useNet } from '../net';
import { SERVER, keepAwake, native } from '../platform';
import { amWaiting, mySide } from '../rescue';
import { toast } from '../ui/kit';
import { useTheme } from '../ui/theme';
import { speak } from '../voice';
import { Lobby } from './Lobby';
import { Mini } from './Mini';
import { Play } from './Play';
import { Results } from './Results';
import { TalkNews } from './Talk';

export function Game({ state }: { state: StateMsg }) {
  const { link } = useNet();
  const { gps } = useMe();
  const theme = useTheme();
  const box = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MapEngine | null>(null);
  const { game, you } = state;
  const running = game.phase === 'hiding' || game.phase === 'active';
  const helping = !!game.pause?.help.includes(you.id);
  // Someone set free is seen again at once, so their phone never stops saying where it is.
  const playing = you.role !== 'out' || amWaiting(state);

  useEffect(() => {
    const engine = new MapEngine(box.current!, theme);
    setMap(engine);
    // End-to-end tests read the camera through this.
    if (import.meta.env.DEV) (window as unknown as { __map: MapEngine }).__map = engine;
    return () => engine.destroy();
  }, []);
  useEffect(() => map?.setTheme(theme), [map, theme]);
  useEffect(() => net.onEvent(announce), []);
  useEffect(followGame, []);

  // Location: asked for in the lobby, shared only while the game is running.
  useEffect(() => {
    if (!game.practice) void locator.resume();
  }, [game.practice]);
  useEffect(() => {
    if (game.practice || link !== 'open') return;
    const status = gps === 'asking' ? 'none' : gps;
    const mine = state.players.find((p) => p.id === you.id);
    if (mine && mine.gps !== status) net.send({ t: 'gps', gps: status });
  }, [gps, link, game.practice]);
  useEffect(() => {
    if (running && game.practice && game.zone && !locator.walking) {
      const mid = zoneCenter(game.zone);
      const spot = offset(mid, 60, Math.random() * 360);
      locator.beginWalk(insideBase(game.zone, spot) ? spot : mid);
    }
    locator.share(running && (playing || helping));
    void keepAwake(running);
  }, [running, playing, helping]);
  // A browser stops sharing location when the phone locks. Say so, or nobody would know why they were caught.
  useEffect(() => {
    if (!running || native || game.practice || you.role === 'out') return;
    let left = 0;
    const turn = () => {
      if (document.visibilityState === 'hidden') left = Date.now();
      else if (left && Date.now() - left > 15_000) toast('Your location was paused while you were away. Keep this page open.', 'warn');
    };
    document.addEventListener('visibilitychange', turn);
    return () => document.removeEventListener('visibilitychange', turn);
  }, [running, game.practice, you.role]);
  useEffect(() => () => {
    locator.share(false);
    void keepAwake(false);
  }, []);

  return (
    <main className={`game phase-${game.phase} role-${mySide(state)}`}>
      <div ref={box} className="map" />
      {map && (
        running ? <Play map={map} state={state} />
          : game.phase === 'ended' ? <Results map={map} state={state} />
          : <Lobby map={map} state={state} />
      )}
      {map && <Mini map={map} state={state} />}
      {!game.practice && <TalkNews state={state} />}
      {link === 'lost' && <div className="offline" role="alert">Reconnecting</div>}
    </main>
  );
}
export default Game;

/** Where to point the map before anyone has shared a location. */
export async function roughly(): Promise<{ lat: number; lng: number } | null> {
  try {
    const at = (await (await fetch(`${SERVER}/api/where`)).json()) as { lat?: number; lng?: number };
    return at.lat !== undefined && at.lng !== undefined ? { lat: at.lat, lng: at.lng } : null;
  } catch {
    return null;
  }
}

const PRIZE: Record<PowerUp, string> = { ghost: 'a ghost', decoy: 'a decoy', scan: 'a scan' };
const CALLS: Record<string, string> = { ...SAYINGS.runner, ...SAYINGS.hunter };

function announce(e: GameEvent, s: StateMsg) {
  const mine = (id: string | null) => id === s.you.id;
  const name = (id: string | null) => s.players.find((p) => p.id === id)?.name ?? 'Someone';
  const say = (text: string, tone?: Parameters<typeof toast>[1]) => {
    toast(text, tone);
    notify(text);
    // Pings and the zone edge have better words of their own. See the callouts in Play.
    if (e.kind !== 'pinged' || s.you.role === 'runner') speak(text);
  };
  switch (e.kind) {
    case 'joined':
      if (s.game.phase !== 'lobby') return;
      play('join');
      return toast(`${name(e.id)} joined`);
    case 'left':
      play('leave');
      return toast(`${name(e.id)} left`);
    case 'late':
      return toast(`${name(e.id)} joined late. Give them a side in the menu.`);
    case 'host':
      return toast(mine(e.id) ? 'You are the host now' : `${name(e.id)} is the host now`);
    case 'started':
      return play('go');
    case 'released':
      play('go');
      return say(s.you.role === 'hunter' ? 'Go! The hunt is on.' : 'The hunters are loose!', 'hunter');
    case 'paused':
      play('alert');
      // The panel says the same to anyone looking at the screen.
      return mine(e.id) ? undefined : notify(e.help ? `${name(e.id)} needs help. The game has stopped.` : 'The host paused the game');
    case 'resumed':
      play('go');
      return say('The game is back on');
    case 'ok':
      play('back');
      return say(mine(e.id) ? 'Glad you are OK' : `${name(e.id)} is OK`);
    case 'pinged':
      play('ping');
      // With only a compass to go by, the needle is the news.
      if (s.you.role === 'hunter' && s.game.settings.compassOnly) return;
      return say(s.you.role === 'runner' ? 'Pinged! Hunters just got your position.' : 'New positions are in');
    case 'ghosted':
      play('slip');
      return say(mine(e.id) ? 'You slipped that ping' : `${name(e.id)} slipped that ping`, 'runner');
    case 'scan':
      play('scan');
      return toast(mine(e.id) ? 'Scan sent' : `${name(e.id)} used a scan`, 'hunter');
    case 'dropped':
      play('drop');
      return say('A supply drop has landed. First one there gets it.', 'warn');
    case 'looted':
      if (e.id && e.what) {
        play(mine(e.id) ? 'back' : 'tap');
        return toast(`${mine(e.id) ? 'You' : name(e.id)} picked up ${PRIZE[e.what]}`, mine(e.id) ? 'warn' : 'plain');
      }
      return say(e.side === 'runners' ? 'A runner took the supply drop' : 'A hunter took the supply drop', e.side === 'runners' ? 'runner' : 'hunter');
    case 'taken': {
      const go = e.left ? `${e.left} to go.` : 'That was the last one.';
      if (s.you.role === 'runner') {
        play('power');
        return say(`${mine(e.id) ? 'You' : e.id ? name(e.id) : 'Your side'} took an objective. ${go}`, 'runner');
      }
      play('drop');
      return say(`The runners took an objective. ${go}`, 'warn');
    }
    case 'said':
      play('said');
      return say(`${name(e.id)}: ${CALLS[e.what]}`, s.you.role === 'hunter' ? 'hunter' : 'runner');
    case 'marked':
      play('said');
      return say(`${name(e.id)} marked a spot`, s.you.role === 'hunter' ? 'hunter' : 'runner');
    case 'zone':
      return e.stage > 1 ? toast('The next zone is on the map') : undefined;
    case 'closing':
      play('back');
      return say('The zone is closing', 'warn');
    case 'outside':
      play('alert');
      return notify('You are outside the zone. Get back in!');
    case 'back':
      play('back');
      return toast('Back in the zone');
    case 'exposed':
      play('alert');
      if (mine(e.id)) {
        const text = 'Hunters can see you live until you get back in';
        // The alarm at the top says the same, unless there is something open on top of it.
        if (document.querySelector('dialog[open]')) return say(text, 'warn');
        notify(text);
        return speak(text);
      }
      return say(`${name(e.id)} is outside the zone. You can see them live.`, 'warn');
    case 'freeing':
      // A hunter may be standing right beside them, so nothing is said out loud on their phone.
      if (mine(e.id)) return nudge();
      return mine(e.by) ? undefined : toast(`${name(e.by)} is setting ${name(e.id)} free`, 'runner');
    case 'freed':
      if (mine(e.id)) {
        const text = `${name(e.by)} set you free. Nobody can catch you for 20 seconds.`;
        play('go');
        // The screen says it too, unless there is something open on top of it.
        if (document.querySelector('dialog[open]')) return say(text, 'runner');
        notify(text);
        return speak(text);
      }
      play(s.you.role === 'runner' ? 'power' : 'drop');
      return say(e.by ? `${mine(e.by) ? 'You' : name(e.by)} set ${name(e.id)} free` : `${name(e.id)} was set free`, s.you.role === 'hunter' ? 'warn' : 'runner');
    case 'caught': {
      play(mine(e.by) ? 'gotcha' : 'caught');
      const who = mine(e.id) ? 'You were' : `${name(e.id)} was`;
      if (e.how === 'left') return;
      if (e.how === 'zone') return say(`${who} knocked out by the zone`, 'hunter');
      return say(`${who} caught${e.by ? ` by ${mine(e.by) ? 'you' : name(e.by)}` : ''}${e.waiting && s.you.role === 'runner' ? '. You can set them free.' : ''}`, 'hunter');
    }
    case 'ended': {
      const me = s.players.find((p) => p.id === s.you.id);
      const side = me?.startRole === 'hunter' ? 'hunters' : 'runners';
      play(side === e.winner ? 'win' : 'lose');
      if (s.game.settings.objectives) return notify(e.winner === 'runners' ? 'Runners win!' : 'Hunters win!');
      return notify(e.winner === 'runners' ? 'Time is up. Runners win!' : 'Everyone is caught. Hunters win!');
    }
  }
}
