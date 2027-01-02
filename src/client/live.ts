import { useSyncExternalStore } from 'react';
import { type LatLng, bearing, distance } from '../shared/geo';
import type { GameView, LivePositions, PublicPlayer, StateMsg } from '../shared/protocol';
import { wayBack } from '../shared/zone';
import { outside } from './indoors';
import { locator } from './location';
import { net } from './net';
import { Live, type LiveView, hasLive, isIOS, store } from './platform';
import { questionsLeft } from './questions';
import { amReferee } from './referee';
import { amWaiting } from './rescue';
import { withMe } from './teams';
import { metres } from './ui/format';

/**
 * The game outside the app: what the lock screen, the status bar and the small floating map say. It uses only
 * what this player can already see on their own map.
 */

const COMPASS = ['north', 'north east', 'east', 'south east', 'south', 'south west', 'west', 'north west'];
const compass = (degrees: number) => COMPASS[Math.round((((degrees % 360) + 360) % 360) / 45) % 8];
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Steps big enough that a wobbly GPS does not change the words every second. */
const far = (m: number) => metres(m < 95 ? Math.max(10, Math.round(m / 10) * 10) : m < 975 ? Math.round(m / 50) * 50 : m);
const CLOSE = 60;

export interface Seen {
  p: PublicPlayer;
  at: LatLng;
  live: boolean;
  metres: number;
}

/** The nearest person on the other side whose place this player knows, live or from their last ping. */
export function nearest({ you, players, pings }: StateMsg, me: LatLng | null, live: LivePositions): Seen | null {
  if (!me || you.role === 'out') return null;
  const other = you.role === 'hunter' ? 'runner' : 'hunter';
  let best: Seen | null = null;
  for (const p of players) {
    if (p.role !== other || p.id === you.id) continue;
    const now = live[p.id];
    const at = now ? { lat: now[0], lng: now[1] } : pings[p.id]?.[0];
    if (!at) continue;
    const away = distance(me, at);
    if (!best || away < best.metres) best = { p, at, live: !!now, metres: away };
  }
  return best;
}

/** When the next ping is, or null when the game is over before it. */
export const nextPingOf = ({ nextPing, endsAt }: Pick<GameView, 'nextPing' | 'endsAt'>) => (nextPing < endsAt ? nextPing : null);

/** What to say about a running game, or null when there is none. `now` is server time, and `ahead` is how far it is ahead of this phone. */
export function liveView(s: StateMsg, me: LatLng | null, live: LivePositions, now: number, ahead: number): LiveView | null {
  const { game, you, players } = s;
  const { pause } = game;
  if (game.phase !== 'hiding' && game.phase !== 'active') return null;
  const hiding = game.phase === 'hiding';
  const at = pause?.at ?? now;
  const endsAt = hiding ? game.hideUntil : game.endsAt;
  const nextPing = nextPingOf(game);
  const view: LiveView = {
    side: you.role,
    title: '',
    detail: '',
    clock: hiding ? 'Head start' : endsAt - at < 60_000 ? 'Last minute' : 'Time left',
    startedAt: (hiding ? game.startedAt : game.hideUntil) - ahead,
    endsAt: endsAt - ahead,
    // Phones squeak indoors, and the lock screen calls it a ping.
    pingAt: nextPing && !game.settings.indoors ? nextPing - ahead : 0,
    urgent: false,
    pausedAt: pause ? pause.at - ahead : 0,
  };
  const say = (title: string, detail: string, urgent = false): LiveView => ({ ...view, title, detail, urgent });
  const left = players.filter((p) => p.role === 'runner').length;
  const runners = `${left} runner${left === 1 ? '' : 's'} left`;
  const stuck = you.role === 'runner' ? players.filter((p) => p.waiting && withMe(s, p)) : [];
  const goal = stuck.length ? `${stuck.length > 1 ? `${stuck.length} friends` : stuck[0].name} to set free`
    : game.objectives && `${game.objectives.taken} of ${game.objectives.total} objectives taken`;
  const and = (...facts: (string | null)[]) => facts.filter(Boolean).join('. ');

  const { indoors } = game.settings;
  if (pause) {
    const inNeed = pause.help.find((id) => id !== you.id);
    if (inNeed) return say(`${players.find((p) => p.id === inNeed)?.name ?? 'Someone'} needs help`, indoors ? 'The game has stopped' : 'Open the game to see where they are', true);
    if (pause.help.length) return indoors ? say('You asked for help', 'The game has stopped and everyone knows', true) : say('Everyone can see you', 'The game has stopped and your friends know where you are', true);
    return say('Paused', you.host ? 'The game is waiting for you' : 'Stay where you are');
  }
  const asked = game.claims.find((c) => c.id === you.id && !c.judge);
  if (asked) return say('Were you caught?', `${players.find((p) => p.id === asked.by)?.name ?? 'A hunter'} says so. Open the game to answer`, true);
  if (game.claims.some((c) => c.judge === you.id)) return say('You decide', 'Someone says they were not caught. Open the game', true);
  if (indoors) return say(...outside(s, at));
  if (you.grab) return say('Get away!', `${players.find((p) => p.id === you.grab!.by)?.name ?? 'A hunter'} is right next to you`, true);
  if (you.outsideSince !== null && game.live) {
    const back = me && wayBack(game.live, me, at);
    const go = me && back?.to ? `Go ${compass(bearing(me, back.to))}` : null;
    const seen = players.find((p) => p.id === you.id)?.exposed;
    const orElse = game.settings.penalty === 'out' ? 'or you are caught' : 'or hunters will see you live';
    return say(back?.off ? 'Off limits' : 'Get back in the zone', seen ? and(go, 'Hunters can see you live') : `${go || 'Hurry'}, ${orElse}`, true);
  }
  if (you.lingers) return say('Move on', at < you.lingers.until ? 'If you stay here, hunters will see you live' : 'Hunters can see you live until you do', true);
  if (you.role === 'runner' && game.surprise?.what === 'lights' && at < game.surprise.until) return say('Lights on', 'Hunters can see you live', true);
  // The lock screen is easily read by a hunter, so it does not say how a rescue is going.
  if (amWaiting(s)) return say('Stay where you are', `You are caught. A friend can set you free. ${runners}`);
  if (you.role === 'out') return say(runners, amReferee(s) ? 'You are the referee' : 'You are out of this one. Watch the hunt');
  if (hiding) {
    return you.role === 'hunter'
      ? say('Stay put', 'Runners are getting away')
      : say('Get away and hide', 'Hunters are let go when the clock runs out');
  }

  if (you.safeUntil !== null && you.safeUntil > at) return say('You are free. Go!', 'Nobody can catch you for a few seconds');

  // Hunters who play by compass are told a way to go, and never a spot.
  if (you.lead) return say(`Nearest runner ${metres(you.lead.metres)}`, and(`${capital(compass(you.lead.bearing))} at the last ping`, goal));
  const near = nearest(s, me, live);
  if (near && me) {
    const way = capital(compass(bearing(me, near.at)));
    return say(
      `${you.role === 'runner' ? 'Hunter' : near.p.name} ${far(near.metres)}`,
      and(near.live ? `${way} of you` : `${way} at the last ping`, goal),
      you.role === 'runner' && near.live && near.metres < CLOSE,
    );
  }
  if (you.role === 'hunter') return say(runners, goal ?? (game.asking ? questionsLeft(game.asking) : 'Nobody on the map yet'));
  return say(left === 1 ? 'You are the last runner' : runners, goal ?? 'Stay in the zone until the clock runs out');
}

const TIMES = ['startedAt', 'endsAt', 'pingAt', 'pausedAt'] as const;
const WORDS = ['side', 'title', 'detail', 'clock', 'urgent'] as const;
/** Two phones' clocks never agree to the millisecond, so times have to move by a second to count. */
export const sameView = (a: LiveView, b: LiveView) =>
  WORDS.every((k) => a[k] === b[k]) && TIMES.every((k) => Math.abs(a[k] - b[k]) < 1000);

// ---- the floating map -----------------------------------------------------------------

/** iPhones only let videos float. */
export const canFloat = hasLive && !isIOS;
let floats = store.get('float', true);
export const floatOn = () => floats;
export function setFloat(next: boolean) {
  floats = next;
  store.set('float', next);
  tell();
}

let mini = false;
const subs = new Set<() => void>();
function setMini(on: boolean) {
  if (mini === on) return;
  mini = on;
  // The rest of the screen hides itself while this is set. See mini.css.
  document.documentElement.toggleAttribute('data-mini', on);
  subs.forEach((fn) => fn());
}
/** Whether the app is a small floating window just now. Nothing in it can be touched. */
export const useMini = () =>
  useSyncExternalStore((fn) => {
    subs.add(fn);
    return () => void subs.delete(fn);
  }, () => mini);
if (canFloat) void Live.addListener('mini', ({ on }) => setMini(on)).catch(() => {});

// ---- telling the phone -----------------------------------------------------------------

/** News can wait this long, so that somebody running does not change the words every second. */
const GAP = 3000;
let told: LiveView | null = null;
let toldAt = 0;
let floating = false;
let following = false;

function tell() {
  const { state } = net.get();
  const now = net.now();
  const view = following && state ? liveView(state, locator.get().me, net.staleSince ? {} : net.live, now, now - Date.now()) : null;
  const float = canFloat && floats && !!view;
  if (float !== floating) {
    floating = float;
    void Live.floating({ on: float }).catch(() => {});
  }
  if (!view) {
    if (told) void Live.end().catch(() => {});
    told = null;
    return;
  }
  if (told && sameView(told, view)) return;
  const pressing = !told || told.urgent !== view.urgent || told.clock !== view.clock || told.side !== view.side || !told.pausedAt !== !view.pausedAt;
  if (!pressing && Date.now() - toldAt < GAP) return;
  told = view;
  toldAt = Date.now();
  void Live.show(view).catch(() => {});
}

/** Keeps the lock screen up to date from now on, and tidies up when it is stopped. */
export function followGame(): (() => void) | undefined {
  if (!hasLive) return;
  following = true;
  const stop = [net.subscribe(tell), locator.subscribe(tell)];
  // Live positions, and the clock itself, move without saying so.
  const timer = setInterval(tell, 1000);
  tell();
  return () => {
    following = false;
    stop.forEach((fn) => fn());
    clearInterval(timer);
    tell();
    // Sent back to the start while floating: there is no game left to look at.
    if (mini) void import('@capacitor/app').then(({ App }) => App.minimizeApp()).catch(() => {});
  };
}
