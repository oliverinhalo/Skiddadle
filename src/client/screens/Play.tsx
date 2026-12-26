import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type LatLng, bearing, distance } from '../../shared/geo';
import { type Lead, type Ping, type PublicPlayer, type Role, type StateMsg } from '../../shared/protocol';
import { objectivesFor } from '../../shared/settings';
import { circleAt, edgeDistance } from '../../shared/zone';
import { useBack } from '../back';
import { Facing, leadCall, nearCall, outsideCall, pingCall, timeCall } from '../callouts';
import { compass, useCompass } from '../compass';
import { type Sound, buzzOn, canBuzz, notify, play, setBuzz, setSound, soundOn } from '../fx';
import { MapTop } from '../heading';
import { canFloat, floatOn, setFloat, useMini } from '../live';
import { locator, useMe } from '../location';
import type { MapEngine, Pip, Trail } from '../map/engine';
import { Nearness } from '../near';
import { net } from '../net';
import { controlPips } from '../objectives';
import { isIOS, native } from '../platform';
import { friendFirst, friendsWaiting, mySide, sideOf, waitingPips } from '../rescue';
import { clock, metres, useClock } from '../ui/format';
import { Icon } from '../ui/icons';
import { Digits, HoldButton, IconButton, Segmented, Sheet, Toasts, toast, useClearance, useDialog, useProblems, wide } from '../ui/kit';
import { placeNames } from '../ui/labels';
import { statusBarOn, toggleTheme, useTheme } from '../ui/theme';
import { canSpeak, setVoice, speak, voiceOn } from '../voice';
import { Compass, LeadReadout } from './Compass';
import { ObjectiveLine, useHeld } from './objectives';
import { CaughtScreen, FreeScreen, RescueLine, useRescues } from './Rescue';
import { PocketTalk, RadioTools, TalkRow, TalkSheet, mayAll, useTalking } from './Talk';

const PITCH = 30;
/** Metres to a hunter that call for everything the screen has to say so. */
const CLOSE = 60;
/** With less height than this, the map buttons cannot all stand between the scoreboard and the panel at a busy moment. */
const SHORT = 700;
const TOOLS = 5 * (48 + 8);

interface Target {
  p: PublicPlayer;
  at: LatLng;
  live: boolean;
  /** Server time the position was true. */
  when: number;
}

export function Play({ map, state }: { map: MapEngine; state: StateMsg }) {
  const { game, you, players, pings, marks } = state;
  const { me, gps } = useMe();
  const theme = useTheme();
  const tick = useClock(500);
  // While the game is paused, so is every clock on the screen.
  const { pause } = game;
  const now = pause?.at ?? tick;
  const panel = useRef<HTMLDivElement>(null);
  const hud = useRef<HTMLDivElement>(null);
  /** Off, keeping me in the middle, or also turning the map to face the way I am going. */
  const [follow, setFollow] = useState<false | 'centre' | 'ahead'>(false);
  const [open, setOpen] = useState<'menu' | 'catch' | 'caught' | 'team' | 'all' | null>(null);
  /** What the next tap on the map puts there. */
  const [placing, setPlacing] = useState<'decoy' | 'mark' | null>(null);
  const [pocket, setPocket] = useState(false);
  const [dial, setDial] = useState(false);
  /** Caught, but a friend can still set me free. */
  const waiting = you.role === 'out' && mySide(state) === 'runner';
  const safe = you.safeUntil !== null && you.safeUntil > now;
  const [seenFree, setSeenFree] = useState(false);
  // A pause, or a spot to choose, needs the map for a moment.
  const mapNeeded = !!pause || !!placing;
  const caughtOn = waiting && !mapNeeded;
  const freeOn = safe && !seenFree && !mapNeeded && !pocket;
  const dialOn = dial && !mapNeeded && !pocket && !caughtOn && !freeOn;
  // Never straight out of a running game. Leaving is in the menu.
  useBack(() => setOpen('menu'));
  useBack(() => setDial(false), dialOn);
  useBack(() => setSeenFree(true), freeOn);
  useBack(() => setPlacing(null), !!placing);
  const [walked, setWalked] = useState(false);

  const hiding = game.phase === 'hiding';
  const zone = game.live!;
  const runner = you.role === 'runner';
  const byId = new Map(players.map((p) => [p.id, p]));
  const live = net.live;
  const held = useHeld(now);
  const rescues = useRescues(now);
  const friends = runner ? friendsWaiting(state, me) : [];
  // The floating window moves the map itself, with north at the top.
  const mini = useMini();
  const turning = follow === 'ahead' && !dialOn && !pocket && !mini;
  const { state: sensor } = useCompass(turning);
  const top = useMemo(() => new MapTop(), [turning]);
  /** Which way is up on the screen just now, for every arrow on it. */
  const up = dialOn ? (compass.way ?? me?.heading ?? 0) : map.map.getBearing();
  const talking = useTalking();

  useLayoutEffect(() => {
    map.setZone(game.zone, game.live, pause ? () => pause.at : undefined);
  }, [map, state]);
  /** No room for a column of map buttons, so there are fewer of them, in a row. */
  const [tight, setTight] = useState(false);
  // Messages sit below the scoreboard and the map tools above the panel, however tall those are just now.
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    let tall = 0;
    const measure = () => {
      const top = hud.current?.offsetHeight ?? 0;
      const deck = panel.current?.offsetHeight ?? 0;
      root.setProperty('--hud', `${top}px`);
      root.setProperty('--deck', `${deck}px`);
      // Not innerHeight, which shrinks on an iPhone when the page is zoomed.
      const { clientHeight } = document.documentElement;
      const turned = tall !== clientHeight;
      tall = clientHeight;
      const full = !wide.matches && (tall < SHORT || tall - top - deck < TOOLS);
      // They stay in a row once they are in one, so that nothing moves from under a thumb when an alarm comes and goes.
      setTight((was) => full || (was && !turned));
    };
    const watch = new ResizeObserver(measure);
    watch.observe(hud.current!);
    watch.observe(panel.current!);
    window.addEventListener('resize', measure);
    return () => {
      watch.disconnect();
      window.removeEventListener('resize', measure);
      root.removeProperty('--hud');
      root.removeProperty('--deck');
    };
  }, []);
  useEffect(() => {
    statusBarOn(you.role === 'hunter' ? 'light' : (theme === 'night') === runner ? 'light' : 'dark');
    return () => statusBarOn(null);
  }, [you.role, theme]);
  useClearance(map, panel, 76, () => map.fitZone({ pitch: PITCH }));

  // Everyone this player may see, freshest knowledge first.
  const targets: Target[] = players
    // While I wait to be set free, a hunter may be looking at this phone.
    .filter((p) => p.id !== you.id && ((p.role !== 'out' && !(waiting && p.role === 'runner')) || pause?.help.includes(p.id)))
    .flatMap((p): Target[] => {
      const l = live[p.id];
      if (l) return [{ p, at: { lat: l[0], lng: l[1] }, live: true, when: now }];
      const g = pings[p.id]?.[0];
      return g ? [{ p, at: g, live: false, when: g.at - g.age * 1000 }] : [];
    });
  const away = (at: LatLng) => (me ? distance(me, at) : Infinity);
  const hunters = targets.filter((t) => t.p.role === 'hunter').sort((a, b) => away(a.at) - away(b.at));
  const runners = targets.filter((t) => t.p.role === 'runner').sort((a, b) => away(a.at) - away(b.at));
  const threat = runner && !hiding && !pause && me && hunters[0]?.live ? away(hunters[0].at) : Infinity;

  const team = players.filter((p) => !p.bot && sideOf(p) === you.role && p.id !== you.id).length;
  const canCall = you.role !== 'out' && team > 0 && !pause;
  const mark = (at: LatLng) => {
    if (!net.send({ t: 'mark', at })) return toast('No signal. Try again in a moment.');
    play('back');
    toast(`Your spot is on the ${you.role === 'hunter' ? 'hunters' : 'runners'}’ maps for 3 minutes`);
  };
  /** The newest spot a teammate has pointed out. */
  const [marker, spot] = Object.entries(marks).filter(([id]) => id !== you.id).sort((a, b) => b[1].at - a[1].at)[0] ?? [];

  // ---- map -------------------------------------------------------------------

  useEffect(() => {
    const fade = (at: number) => Math.max(0.35, 1 - (now - at) / (game.settings.pingEvery * 1500));
    // The list below the map says how old each ping is. On the map, only one that missed its turn does.
    const old = (at: number) => now - at > game.settings.pingEvery * 1000 + 5000;
    const pips: Pip[] = [];
    for (const t of targets) {
      const side = t.p.role === 'hunter' ? 'hunter' : 'runner';
      pips.push(
        t.live
          ? { id: t.p.id, kind: side, side, label: t.p.name, note: talking.has(t.p.id) ? 'talking' : undefined, why: pause?.help.includes(t.p.id) ? 'needs help' : t.p.exposed ? 'outside the zone' : undefined, exposed: t.p.exposed || !!pause?.help.includes(t.p.id), acc: live[t.p.id]?.[2], pulse: t.p.role === 'hunter' && threat < CLOSE && away(t.at) < CLOSE ? Math.floor(now / 6000) : 0, ...t.at }
          : { id: t.p.id, kind: 'ping', side, label: t.p.name, note: old(t.when) ? clock(now - t.when) : undefined, fresh: fade(t.when), pulse: t.when, ...t.at },
      );
    }
    if (you.lastPing) {
      pips.push({ id: 'last', kind: 'ping', side: 'runner', label: 'Last ping', note: clock(now - you.lastPing.at), fresh: fade(you.lastPing.at) * 0.8, pulse: you.lastPing.at, lat: you.lastPing.lat, lng: you.lastPing.lng });
    }
    if (game.drop) {
      pips.push({ id: 'drop', kind: 'drop', side: 'runner', label: 'Supply drop', note: clock(game.drop.until - now), pulse: game.drop.at, lat: game.drop.lat, lng: game.drop.lng });
    }
    for (const [id, m] of Object.entries(marks)) {
      const by = id === you.id ? 'Your mark' : `${byId.get(id)?.name}’s mark`;
      pips.push({ id: `mark-${id}`, kind: 'mark', side: you.role === 'hunter' ? 'hunter' : 'runner', label: by, pulse: m.at, lat: m.lat, lng: m.lng });
    }
    if (game.objectives) pips.push(...controlPips(game.objectives.open, me, held));
    pips.push(...waitingPips(state, me, rescues.held));
    if (me) {
      pips.push({ id: 'me', kind: 'me', side: you.role === 'hunter' ? 'hunter' : 'runner', lat: me.lat, lng: me.lng, acc: me.acc, heading: (turning ? top.way : null) ?? me.heading });
    }
    map.setPips(pips);
  }, [map, state, me, now]);
  useEffect(() => {
    if (!pocket) placeNames(map.map.getContainer(), runner ? 'hunter' : 'runner');
  }, [map, state, now, pocket, runner]);

  useEffect(() => {
    map.setTrails(
      Object.entries(pings).map(([id, list]): Trail => ({
        side: byId.get(id)?.role === 'hunter' ? 'hunter' : 'runner', kind: 'pings', points: list as Ping[],
      })),
    );
  }, [map, pings]);

  useEffect(() => {
    if (!follow || !me || mini) return;
    if (follow === 'centre') {
      map.goTo(me);
      return map.letGo;
    }
    // The way the phone points, or the way they walk if it cannot say.
    const turn = () => map.steer(me, top.step(compass.way ?? me.heading ?? map.map.getBearing(), performance.now()));
    turn();
    const stop = compass.onTurn(turn);
    return () => {
      stop();
      map.letGo();
    };
  }, [follow, me?.lat, me?.lng, mini]);
  useEffect(() => {
    map.asleep = (pocket || dialOn || caughtOn || freeOn) && !mini;
  }, [map, pocket, dialOn, caughtOn, freeOn, mini]);
  useEffect(() => () => {
    map.asleep = false;
  }, [map]);
  useEffect(() => {
    if (follow === 'ahead' && (sensor === 'none' || sensor === 'blocked')) toast('No compass here, so the map turns as you walk');
  }, [sensor]);
  useEffect(() => {
    map.onPan = () => setFollow(false);
    return () => {
      map.onPan = null;
    };
  }, [map]);

  useEffect(() => {
    map.onTap = placing
      ? (at) => {
          if (placing === 'mark') mark(at);
          else net.send({ t: 'decoy', at });
          setPlacing(null);
        }
      : game.practice ? (at) => {
          setWalked(true);
          locator.walk(at);
        } : null;
    map.onHold = canCall && !placing ? mark : null;
    return () => {
      map.onTap = map.onHold = null;
    };
  }, [map, placing, game.practice, canCall]);

  // ---- tension ------------------------------------------------------------------

  const danger = threat < CLOSE ? 2 : threat < 150 ? 1 : 0;
  useEffect(() => {
    if (!danger) return;
    // Only a sound at first. The buzzes below say when someone comes nearer.
    const beat = () => play('beat', { quiet: danger === 1 });
    const id = setInterval(beat, danger === 2 ? 950 : 2200);
    return () => clearInterval(id);
  }, [danger]);

  // Only a direction they have just walked in is worth saying "behind you" about.
  const facing = useRef(new Facing());
  const way = useRef<number | null>(null);
  useEffect(() => {
    way.current = facing.current.step(me, tick);
  }, [me, tick]);
  const named = (t: Target) => ({ name: t.p.name, at: t.at });
  /** Says it by the way the phone points if it is in a hand, and by the way they walk if not. */
  const tell = async (say: (facing: number | null) => string | null, urgent = false) => {
    if (voiceOn()) speak(say((pocket ? null : await compass.glance()) ?? way.current), urgent);
  };

  // One buzz when somebody is near, two when they are close, three when they are right here.
  const near = useRef(new Nearness());
  /** Goes up each time, to start the frame round the screen throbbing again. */
  const [cues, setCues] = useState(0);
  const foes = runner ? hunters : you.role === 'hunter' ? runners : [];
  useEffect(() => {
    if (hiding || pause || !me) return;
    const cue = near.current.step(foes.map((t) => ({ id: t.p.id, metres: away(t.at) })));
    if (cue === null || (cue === 0 && !runner)) return;
    setCues((n) => n + 1);
    play((['clear', 'near1', 'near2', 'near3'] as const satisfies Sound[])[cue]);
    void tell((facing) => nearCall(runner ? 'runner' : 'hunter', cue, foes[0] && named(foes[0]), me, facing), true);
    // An iPhone in a pocket will not buzz for an app, but it will for a message.
    if (isIOS && cue) notify(runner ? 'A hunter is close to you' : `You are close to ${foes[0].p.name}`);
  }, [state, me, now]);
  useEffect(() => {
    if (!you.armed) return;
    play('power');
    toast(you.armed === 'ghost' ? 'Ghost ready. The next ping will miss you.' : 'Decoy ready. The next ping will show your decoy.');
  }, [you.armed]);
  // A nudge before the edge, while there is still time to turn round.
  const toEdge = runner && !hiding && !pause && me && zone ? edgeDistance(zone, me, now) : Infinity;
  const [atEdge, setAtEdge] = useState(false);
  useEffect(() => {
    if (atEdge ? toEdge > 45 : toEdge < 25 && toEdge > 0) setAtEdge(!atEdge);
  }, [toEdge]);
  useEffect(() => {
    if (!atEdge) return;
    play('edge');
    speak('Zone edge');
  }, [atEdge]);

  useEffect(() => {
    if (you.role !== 'runner' && open === 'caught') setOpen(null);
    setPlacing(null);
    setPocket(false);
  }, [you.role]);
  useEffect(() => {
    if (!safe) setSeenFree(false);
  }, [safe]);
  // By then the map, and who is on it, is of more use.
  useEffect(() => {
    if (!freeOn) return;
    const id = setTimeout(() => setSeenFree(true), 5000);
    return () => clearTimeout(id);
  }, [freeOn]);

  // Someone needs help: drop everything and show where they are.
  useEffect(() => {
    if (!pause) return;
    setOpen(null);
    setPlacing(null);
    setPocket(false);
  }, [!pause]);
  const inNeed = pause?.help.find((id) => id !== you.id);
  const found = !!inNeed && !!live[inNeed];
  useEffect(() => {
    if (!found) return;
    const [lat, lng] = net.live[inNeed];
    setFollow(false);
    map.goTo({ lat, lng }, 16.5);
  }, [found, inNeed]);

  const covered = dialOn || caughtOn || freeOn;
  const outsideFor = you.outsideSince === null ? 0 : now - you.outsideSince;
  const home = me && you.outsideSince !== null ? circleAt(zone, now).c : null;
  const left = players.filter((p) => p.role === 'runner').length;
  const deadline = hiding ? game.hideUntil : game.endsAt;
  const talk = <TalkRow state={state} onOpen={setOpen} />;
  const show = (points: LatLng[]) => {
    setFollow(false);
    setDial(false);
    if (points.length === 1) map.goTo(points[0], 16.5);
    else map.fit(points, { pitch: PITCH });
  };
  const goalLine = <ObjectiveLine key="goal" state={state} me={me} now={now} up={up} held={held} onPick={show} />;
  const rescueLine = <RescueLine key="friend" friends={friends} me={me} now={now} up={up} safeUntil={you.safeUntil} rescues={rescues} onPick={(f) => show([f.at!])} />;
  const next = zone.stages > 0 && zone.start > now ? Math.min(zone.start, game.nextPing) : game.nextPing;
  const nameOf = (id: string) => byId.get(id)?.name ?? 'Someone';
  const showZone = () => {
    setFollow(false);
    map.fitZone({ pitch: PITCH });
  };
  const keepUp = (how: 'centre' | 'ahead') => {
    setFollow(how);
    if (!me) return;
    if (how === 'ahead') toast('The map turns with you');
    else map.goTo(me, follow ? undefined : 16.5, { bearing: 0 });
  };
  /** One button for all three views: where you are, then turning with you, then the whole zone. */
  const step = !me || follow === 'ahead' ? 'zone' : follow === 'centre' ? 'ahead' : 'centre';
  // Said once, without the numbers beside it that change every second.
  const urgent = pause
    ? pause.help.length ? pause.help.map((id) => (id === you.id ? 'The game has stopped and your friends can see where you are.' : `${nameOf(id)} needs help.`)).join(' ') : 'Paused'
    : you.outsideSince !== null ? (byId.get(you.id)?.exposed ? 'Hunters can see you live until you get back in.' : 'You are outside the zone. Get back in.')
    : gps === 'denied' ? 'Location is blocked' : '';

  // ---- voice -------------------------------------------------------------------

  const lastPing = Math.max(0, ...runners.map((t) => pings[t.p.id]?.[0]?.at ?? 0));
  useEffect(() => {
    if (you.role === 'hunter' && me && !pause && now - lastPing < 15_000) void tell((facing) => pingCall(runners.map(named), me, facing));
  }, [lastPing]);
  const { lead } = you;
  // With no spots on the map, the compass is what a hunter plays by, so bring it up with the first direction.
  const led = useRef(false);
  useEffect(() => {
    if (!lead || pause || now - lead.at > 15_000) return;
    // On the compass the needle swings, and a message would only cover it.
    if (led.current && !dialOn) toast('A new direction is in');
    void tell((facing) => leadCall(lead, facing));
  }, [lead?.at]);
  useEffect(() => {
    if (lead && !led.current) setDial(true);
    led.current ||= !!lead;
  }, [!lead]);
  // Said again every so often until they are back in.
  const lost = you.outsideSince !== null && !pause ? Math.floor(outsideFor / 12_000) : -1;
  useEffect(() => {
    if (lost >= 0 && me && home) void tell((facing) => outsideCall(me, home, facing), lost === 0);
  }, [lost]);
  const clockWas = useRef(0);
  useEffect(() => {
    if (!hiding && !pause) speak(timeCall(clockWas.current, deadline - now));
    clockWas.current = hiding ? 0 : deadline - now;
  }, [now]);

  return (
    <>
      <p className="unseen" role="alert">{urgent}</p>
      <div key={cues} className={`vignette ${you.outsideSince !== null ? 'out' : danger === 2 ? 'near' : ''}`} />
      {dialOn && <Compass state={state} me={me} now={now} seen={targets} />}
      {caughtOn && <CaughtScreen state={state} rescues={rescues} />}
      {freeOn && <FreeScreen until={you.safeUntil!} now={now} tag={game.practice ? null : you.tag} onClose={() => setSeenFree(true)} />}
      <div className="hud" ref={hud}>
        <div className={`score side-${you.role}`}>
          <div className="board">
            <div className={`clock ${deadline - now < 60_000 ? 'soon' : ''} ${deadline - now > 3600_000 ? 'long' : ''} ${pause ? 'held' : ''}`}>
              <b><Digits label={hiding ? 'Head start' : 'Time left'}>{clock(deadline - now)}</Digits></b>
            </div>
            <div className="side">
              <h1 className={`side-chip side-${you.role}`}>{you.role === 'hunter' ? 'Hunter' : runner ? 'Runner' : waiting ? 'Caught' : 'Watching'}</h1>
              <small>{pause ? 'Paused' : hiding ? 'Head start' : `${left} runner${left === 1 ? '' : 's'} left`}</small>
            </div>
            {/* Only whichever comes first. The map shows the zone closing. */}
            <div className={`next ${next - now < 10_000 ? 'soon' : ''}`}>
              <small>{next === game.nextPing ? 'Ping in' : 'Shrinks in'}</small>
              <b><Digits label={next === game.nextPing ? 'Next ping in' : 'The zone shrinks in'}>{clock(next - now)}</Digits></b>
            </div>
            <IconButton icon="menu" label="Menu" onClick={() => setOpen('menu')} />
          </div>
          <i className="bar" style={{ transform: `scaleX(${Math.max(0, Math.min(1, (game.nextPing - now) / (game.settings.pingEvery * 1000)))})` }} />
        </div>
        {you.outsideSince !== null && (
          <div className="alarm">
            {me && home && <Icon name="arrow" size={24} turn={bearing(me, home) - up} />}
            <span>
              <b>Get back in the zone</b>
              {outsideFor < game.settings.grace * 1000
                ? <small>{game.settings.penalty === 'out' ? 'You are caught in' : 'Hunters see you live in'} {clock(game.settings.grace * 1000 - outsideFor)}</small>
                : <small>Hunters can see you live</small>}
            </span>
          </div>
        )}
        {safe && seenFree && <div className="free-band"><span>Nobody can catch you{!game.practice && <small>New tag code {you.tag}</small>}</span><b>{clock(you.safeUntil! - now)}</b></div>}
        {gps !== 'ok' && (you.role !== 'out' || waiting) && !game.practice && (
          <button type="button" className="alarm gps" onClick={() => (gps === 'denied' && native ? locator.openSettings() : locator.start())}>
            <Icon name="target" size={22} />
            <span><b>{gps === 'denied' ? 'Location is blocked' : gps === 'asking' ? 'Finding you' : 'Your location is off'}</b>
              <small>{gps === 'asking' ? 'Step into the open if this takes a while'
                : gps === 'denied' ? (native ? 'Tap to allow it in your phone settings' : 'Allow it in your browser settings')
                : 'Tap to turn it on. The game needs it.'}</small></span>
          </button>
        )}
      </div>

      <div className={`map-tools ${tight ? 'tight' : ''}`}>
        {!covered && tight && <IconButton icon={step === 'zone' ? 'frame' : step === 'ahead' ? 'arrow' : 'target'} className={follow ? 'on' : ''}
          label={step === 'zone' ? 'Show the whole zone' : step === 'ahead' ? 'Turn the map with me' : 'Follow me'}
          onClick={() => (step === 'zone' ? showZone() : keepUp(step))} />}
        {!covered && !tight && <IconButton icon="frame" label="Show the whole zone" onClick={showZone} />}
        {!covered && !tight && <IconButton icon={follow === 'ahead' ? 'arrow' : 'target'} className={follow ? 'on' : ''}
          label={!follow ? 'Follow me' : follow === 'centre' ? 'Turn the map with me' : 'Keep north at the top'}
          onClick={() => keepUp(follow === 'centre' ? 'ahead' : 'centre')} />}
        {(me || you.role !== 'out') && !mapNeeded && !caughtOn && !freeOn && <IconButton icon="compass" className={dialOn ? 'on' : ''} label={dialOn ? 'Back to the map' : 'Compass'} onClick={() => setDial(!dial)} />}
        {/* In a row there is no room for this one. Messages leads there too. */}
        {!tight && !freeOn && !game.practice && mayAll(state) && <IconButton icon="everyone" label="Talk to everyone" onClick={() => setOpen('all')} />}
        {you.role !== 'out' && !pause && !freeOn && <IconButton icon="pocket" label="Pocket screen" onClick={() => setPocket(true)} />}
      </div>

      <div ref={panel} className="panel play">
        {pause ? <>{talk}
          <PausePanel state={state} me={me} bearingOf={map.map.getBearing()} onPick={(at) => { setFollow(false); map.goTo(at, 16.5); }} />
        </> : <>
        {game.practice && !walked && !placing && you.role !== 'out' && <p className="armed">Tap the map to walk there.</p>}
        {!placing && you.role !== 'out' && (game.drop || spot) && <div className="lines">
        {game.drop && (
          <button type="button" className="drop-line" onClick={() => { setFollow(false); setDial(false); map.goTo(game.drop!, 16.5); }}>
            <Icon name="crate" /> <span>Supply drop</span>
            {me && <b><Icon name="arrow" size={18} turn={bearing(me, game.drop) - up} /> {metres(distance(me, game.drop))}</b>}
            <small>{clock(game.drop.until - now)}</small>
          </button>
        )}
        {spot && (
          <button type="button" className={`drop-line mark-line side-${you.role}`} onClick={() => { setFollow(false); setDial(false); map.goTo(spot, 16.5); }}>
            <Icon name="flag" /> <span>{byId.get(marker!)?.name}’s mark</span>
            {me && <b><Icon name="arrow" size={18} turn={bearing(me, spot) - up} /> {metres(distance(me, spot))}</b>}
            <small>{clock(spot.until - now)}</small>
          </button>
        )}
        </div>}
        {!placing && !waiting && !freeOn && (friendFirst(friends[0], state, me) ? [rescueLine, goalLine] : [goalLine, rescueLine])}
        {placing ? (
          <div className="placing">
            <span>{placing === 'mark'
              ? <><b>Tap the map to mark a spot</b><small>Only your team will see it.</small></>
              : <><b>Tap the map to place your decoy</b><small>Hunters will see you there at the next ping.</small></>}</span>
            <button type="button" className="button" onClick={() => setPlacing(null)}>Cancel</button>
          </div>
        ) : runner ? (
          <RunnerPanel state={state} me={me} now={now} nearest={hunters[0] ?? null} bearingOf={up}
            danger={danger} hiding={hiding} talk={talk} onDecoy={() => setPlacing('decoy')} onCaught={() => setOpen('caught')} />
        ) : you.role === 'hunter' ? (
          <HunterPanel state={state} me={me} now={now} targets={runners} hiding={hiding} talk={talk} bearingOf={up}
            onPick={(at) => { setFollow(false); setDial(false); map.goTo(at, 16.5); }} onCatch={() => setOpen('catch')} />
        ) : (
          <p className="watching">{waiting ? <><b>{left} runner{left === 1 ? ' is' : 's are'} still free.</b> If everyone is caught, the hunters win.</>
            : players.find((p) => p.id === you.id)?.startRole === 'out'
            ? 'This game started without you. Ask the host to give you a side and the map comes alive.'
            : 'You are out of this one. Watch the hunt from here.'}</p>
        )}
        {you.role === 'out' && talk}
        </>}
      </div>

      {!pause && deadline - now < 11_500 && <LastSeconds at={deadline} />}
      <RoleReveal role={mySide(state)} startedAt={game.startedAt} now={now} objectives={objectivesFor(game.settings)} />
      {(open === 'team' || open === 'all') && <TalkSheet state={state} start={open} onMark={() => { setOpen(null); setPlacing('mark'); }} onClose={() => setOpen(null)} />}
      {pocket && you.role !== 'out' && (
        <Pocket role={you.role} left={clock(deadline - now)} hiding={hiding} outside={you.outsideSince !== null}
          nearest={foes[0] ?? null} lead={lead} me={me} now={now} onOpen={() => setPocket(false)}><PocketTalk state={state} /></Pocket>
      )}
      {open === 'menu' && <Menu state={state} onClose={() => setOpen(null)} />}
      {open === 'catch' && <CatchSheet state={state} onClose={() => setOpen(null)} />}
      {open === 'caught' && runner && (
        <Sheet title="Been caught?" onClose={() => setOpen(null)} className="tag-sheet">
          <p className="aside">Show this to the hunter who caught you.</p>
          <p className="tag-code">{you.tag}</p>
          <HoldButton className="slab course" onHeld={() => { net.send({ t: 'caught' }); setOpen(null); }}>Or hold to say you are caught</HoldButton>
        </Sheet>
      )}
    </>
  );
}

/** Wider as it gets nearer, so closeness can be felt without reading the number. */
const looming = (m: number) => ({ fontStretch: `${Math.round(66 + 44 * Math.max(0, 1 - m / 250))}%` });

function PausePanel({ state, me, bearingOf, onPick }: {
  state: StateMsg; me: LatLng | null; bearingOf: number; onPick: (at: LatLng) => void;
}) {
  const { game, you, players } = state;
  const pause = game.pause!;
  const name = (id: string) => players.find((p) => p.id === id)?.name ?? 'Someone';
  const helping = pause.help.includes(you.id);
  const others = pause.help.filter((id) => id !== you.id);
  return (
    <div className={`paused ${pause.help.length ? 'help' : ''}`}>
      <div className="calling">
        {helping && <p><b>Everyone can see you</b> The game has stopped and your friends know where you are. If someone is hurt, call the emergency services first.</p>}
        {others.map((id) => {
          const l = net.live[id];
          const at = l && { lat: l[0], lng: l[1] };
          return (
            <button key={id} type="button" disabled={!at} onClick={() => at && onPick(at)}>
              <b>{name(id)} needs help</b>
              {at && me ? <span><Icon name="arrow" size={20} turn={bearing(me, at) - bearingOf} /> {metres(distance(me, at))} away</span>
                : <span>{at ? 'They are on the map' : 'Their phone is not sharing where they are'}</span>}
            </button>
          );
        })}
        {!pause.help.length && <p><b>Paused</b> {you.host ? 'The clock, the pings and the zone are all waiting for you.' : `Stay where you are. ${name(game.hostId)} will start the clock again.`}</p>}
      </div>
      {helping && <button type="button" className="button" onClick={() => net.send({ t: 'ok' })}>I am OK now</button>}
      {you.host ? (
        <button type="button" className="slab" onClick={() => net.send({ t: 'carryOn' })}>
          {pause.help.length ? 'All safe, carry on' : 'Carry on'} <Icon name="play" size={22} />
        </button>
      ) : pause.help.length > 0 && <p className="paused-foot">{name(game.hostId)} will start the clock again when everyone is safe.</p>}
    </div>
  );
}

function RunnerPanel({ state, me, now, nearest, danger, hiding, talk, bearingOf, onDecoy, onCaught }: {
  state: StateMsg; me: LatLng | null; now: number; nearest: Target | null; danger: number; hiding: boolean; talk: React.ReactNode;
  bearingOf: number; onDecoy: () => void; onCaught: () => void;
}) {
  const { you, game } = state;
  const edge = me && game.live ? edgeDistance(game.live, me, now) : null;
  return (
    <>
      <div className={`readout danger-${danger}`}>
        <div>
          <small>{nearest && !nearest.live ? `Hunter, ${clock(now - nearest.when)} ago` : 'Nearest hunter'}</small>
          <b className={me && nearest ? '' : 'unknown'} style={me && nearest ? looming(distance(me, nearest.at)) : undefined}>{me && nearest ? <><Icon name="arrow" size={22} turn={bearing(me, nearest.at) - bearingOf} /> {metres(distance(me, nearest.at))}</> : 'Unknown'}</b>
        </div>
        <div>
          <small>{edge !== null && edge < 0 ? 'Outside zone by' : 'Zone edge'}</small>
          <b className={edge === null ? 'unknown' : ''}>{edge === null ? 'Unknown' : metres(Math.abs(edge))}</b>
        </div>
      </div>
      {talk}
      <div className="actions">
        {(game.settings.powerups > 0 || you.powerups.ghost + you.powerups.decoy > 0) && <>
          <Power icon="ghost" name="Ghost" left={you.powerups.ghost} ready={you.armed === 'ghost'} disabled={!!you.armed} onClick={() => net.send({ t: 'ghost' })} />
          <Power icon="decoy" name="Decoy" left={you.powerups.decoy} ready={you.armed === 'decoy'} disabled={!!you.armed} onClick={onDecoy} />
        </>}
        <button type="button" className="button primary" disabled={hiding} onClick={onCaught}><Icon name="hand" /> Caught?</button>
      </div>
    </>
  );
}

function HunterPanel({ state, me, now, targets, hiding, talk, bearingOf, onPick, onCatch }: {
  state: StateMsg; me: LatLng | null; now: number; targets: Target[]; hiding: boolean; talk: React.ReactNode; bearingOf: number;
  onPick: (at: LatLng) => void; onCatch: () => void;
}) {
  const { you, game } = state;
  // Most were seen by the same ping, so its age is said once, and again only beside anyone it missed.
  const last = Math.max(0, ...targets.filter((t) => !t.live).map((t) => t.when));
  return (
    <>
      {hiding ? <p className="empty"><b>Stay put.</b> The runners are getting away. You can go when the clock reaches zero.</p>
        : game.settings.compassOnly ? <LeadReadout lead={you.lead} me={me} now={now} up={bearingOf} nextPing={game.nextPing} />
        : !targets.length ? <p className="empty"><b>{game.waiting.length ? 'No free runner' : 'Nobody'} on the map yet.</b> Head for the middle and wait for the first ping.</p>
        : <>
          {last > 0 && <p className="caption">Last ping, {clock(now - last)} ago</p>}
          <ul className="targets">
            {targets.map((t) => (
              <li key={t.p.id}>
                <button type="button" className={t.live ? 'exposed' : ''} onClick={() => onPick(t.at)}>
                  <b>{t.p.name}</b>
                  <span style={me ? looming(distance(me, t.at)) : undefined}>{me && <Icon name="arrow" size={18} turn={bearing(me, t.at) - bearingOf} />}{me ? metres(distance(me, t.at)) : 'On map'}</span>
                  {(t.live || t.p.lost || t.when < last - 5000) && <small>{t.live ? 'Live now' : t.p.lost ? 'Signal lost' : `${clock(now - t.when)} ago`}</small>}
                </button>
              </li>
            ))}
          </ul>
        </>}
      {talk}
      <div className="actions">
        {you.powerups.scan > 0 && (
          <Power icon="scan" name="Scan" left={you.powerups.scan} disabled={hiding} onClick={() => net.send({ t: 'scan' })} />
        )}
        <button type="button" className="button primary" disabled={hiding}
          onClick={() => (game.practice ? net.send({ t: 'catch' }) : onCatch())}>
          <Icon name="hand" /> {game.practice ? 'Catch the nearest runner' : 'Catch a runner'}
        </button>
      </div>
    </>
  );
}

function Power({ icon, name, left, ready, disabled, onClick }: {
  icon: 'ghost' | 'decoy' | 'scan'; name: string; left: number; ready?: boolean; disabled: boolean; onClick: () => void;
}) {
  return (
    <button type="button" className={`power ${ready ? 'ready' : ''}`} disabled={disabled || left < 1} onClick={onClick}
      aria-label={ready ? `${name} ready` : `${name}, ${left} left`}>
      <Icon name={icon} /><span>{ready ? 'Ready' : name}</span>{!ready && <i>{left}</i>}
    </button>
  );
}

function CatchSheet({ state, onClose }: { state: StateMsg; onClose: () => void }) {
  const [tag, setTag] = useState('');
  const [problem, setProblem] = useState('');
  const mine = state.players.find((p) => p.id === state.you.id)!.catches;
  const before = useRef(mine);
  // The server is the judge: close when the catch counts, clear when it does not.
  useEffect(() => {
    if (mine > before.current) onClose();
  }, [mine]);
  useProblems((msg) => {
    setTag('');
    setProblem(msg);
    play('back');
  });
  const press = (d: string) => {
    if (tag.length >= 4) return;
    const next = tag + d;
    setProblem('');
    setTag(next);
    if (next.length === 4 && !net.send({ t: 'catch', tag: next })) {
      setTag('');
      setProblem('No signal. Try again in a moment.');
    }
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') setTag((t) => t.slice(0, -1));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  return (
    <Sheet title="Caught someone?" onClose={onClose} className="tag-sheet">
      <p className="aside">Type the 4 digits on their screen. They tap “Caught?” to show them.</p>
      <output className="tag-entry" aria-label="Digits so far">
        {[0, 1, 2, 3].map((i) => <i key={i} className={i === tag.length ? 'next' : ''}>{tag[i]}</i>)}
      </output>
      {problem && <p className="problem" role="alert">{problem}</p>}
      <div className="keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0'].map((d) =>
          d ? <button key={d} type="button" onClick={() => press(d)}>{d}</button> : <span key="gap" />)}
        <button type="button" aria-label="Delete" onClick={() => setTag(tag.slice(0, -1))}><Icon name="back" /></button>
      </div>
    </Sheet>
  );
}

/**
 * For running with the phone in a hand or a pocket: nothing on it can be pressed by accident,
 * and a mostly black screen saves battery while keeping a web page awake.
 */
function Pocket({ role, left, hiding, outside, nearest, lead, me, now, onOpen, children }: {
  role: 'hunter' | 'runner'; left: string; hiding: boolean; outside: boolean; nearest: Target | null;
  lead: Lead | null; me: LatLng | null; now: number; onOpen: () => void; children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useDialog(ref);
  // Easily done by accident in a pocket, so it does nothing.
  useBack(() => {});
  return (
    // Going back by accident must not open it, but a browser may insist.
    <dialog ref={ref} className={`pocket side-${role}`} aria-label="Pocket screen" onCancel={(e) => e.preventDefault()} onClose={onOpen}>
      <p>{role === 'hunter' ? 'Hunter' : 'Runner'}</p>
      <b className="pocket-clock">{left}</b>
      {outside ? <p className="pocket-out">Get back in the zone</p>
        : me && nearest && !hiding ? (
          <p className="pocket-near">
            {role === 'runner' ? 'Nearest hunter' : nearest.p.name}{!nearest.live && `, ${clock(now - nearest.when)} ago`}
            <b>{metres(distance(me, nearest.at))}</b>
          </p>
        ) : lead ? <p className="pocket-near">Nearest runner, {clock(now - lead.at)} ago<b>{metres(lead.metres)}</b></p>
        : <p>{hiding ? 'Head start' : 'Nobody on the map yet'}</p>}
      {children}
      <HoldButton onHeld={onOpen}>Hold to open</HoldButton>
      <Toasts />
    </dialog>
  );
}

/** The last ten seconds of the head start, and of the game, fill the map. */
function LastSeconds({ at }: { at: number }) {
  const now = useClock(100); // So that the beeps are even.
  const n = Math.ceil((at - now) / 1000);
  const on = n > 0 && n <= 10;
  useEffect(() => {
    if (on) play('tick');
  }, [n, on]);
  return on ? <div className="last-seconds" aria-hidden="true"><b key={n}>{n}</b></div> : null;
}

const REVEAL = 4200;

function RoleReveal({ role, startedAt, now, objectives }: { role: Role; startedAt: number; now: number; objectives: number }) {
  const [shown, setShown] = useState<{ role: Role; turned: boolean } | null>(null);
  const last = useRef<Role | null>(null);
  useEffect(() => {
    const first = last.current === null;
    const changed = last.current !== role;
    last.current = role;
    if (role === 'out' || !changed || (first && now - startedAt > REVEAL)) return;
    setShown({ role, turned: !first });
    const id = setTimeout(() => setShown(null), REVEAL);
    return () => clearTimeout(id);
  }, [role]);
  const hunter = shown?.role === 'hunter';
  const lead = shown?.turned ? 'Now you are a' : 'You are a';
  const what = hunter ? 'Hunter' : 'Runner';
  const how = objectives
    ? hunter ? `Catch them all, or keep them from their ${objectives === 1 ? 'objective' : `${objectives} objectives`} until time is up.`
      : `Reach ${objectives === 1 ? 'the objective' : `all ${objectives} objectives`} before time is up, and do not get caught.`
    : !hunter ? 'Get away, stay in the zone, outlast the clock.' : shown?.turned ? 'Go and get the rest of them.' : 'Wait for the signal, then catch them all.';
  return <>
    <p className="unseen" role="status">{shown && `${lead} ${what}. ${how}`}</p>
    {shown && (
      <button type="button" className={`reveal side-${shown.role}`} onClick={() => setShown(null)}>
        {/* Only the inside wipes on and off. Chrome sends taps on a moving clip-path straight through to the map. */}
        <span className="wipe">
          <small>{lead}</small>
          <b>{what}</b>
          <span>{how}</span>
        </span>
      </button>
    )}
  </>;
}

function Menu({ state, onClose }: { state: StateMsg; onClose: () => void }) {
  const { you, players, game } = state;
  const theme = useTheme();
  const [sound, setSoundState] = useState(soundOn);
  const [buzz, setBuzzState] = useState(buzzOn);
  const [voice, setVoiceState] = useState(voiceOn);
  const [float, setFloatState] = useState(floatOn);
  const [sure, setSure] = useState<'end' | 'leave' | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [listed, setListed] = useState(false);
  const order: Record<Role, number> = { runner: 0, hunter: 1, out: 2 };
  return (
    <Sheet title="Menu" onClose={onClose}>
      {/* First, because nobody should have to look for it. */}
      {!game.practice && players.find((p) => p.id === you.id)?.startRole !== 'out' && !game.pause?.help.includes(you.id) && <>
        <HoldButton className="help-button danger" onHeld={() => {
          onClose();
          if (!net.send({ t: 'pause', help: true })) toast('No signal, so nobody was told. Call someone.', 'warn');
        }}>Hold if you need help</HoldButton>
        <p className="aside">This stops the game and shows everyone playing where you are.</p>
      </>}
      <div className="menu-tools stacked">
        <button type="button" className="button" onClick={() => { setSound(!sound); setSoundState(!sound); }}>
          <Icon name={sound ? 'sound' : 'mute'} /> {sound ? 'Sound on' : 'Sound off'}
        </button>
        {canBuzz && (
          <button type="button" className="button" onClick={() => { setBuzz(!buzz); setBuzzState(!buzz); }}>
            <Icon name={buzz ? 'buzz' : 'phone'} /> {buzz ? 'Buzz on' : 'Buzz off'}
          </button>
        )}
        {canSpeak && (
          <button type="button" className="button" onClick={() => {
            setVoice(!voice);
            setVoiceState(!voice);
            if (!voice) toast('It calls out who is near and which way. Use earphones if you are hiding.');
          }}>
            <Icon name="say" /> {voice ? 'Voice on' : 'Voice off'}
          </button>
        )}
        {canFloat && (
          <button type="button" className="button" onClick={() => {
            setFloat(!float);
            setFloatState(!float);
            if (!float) toast('Leave the app during a game, and a small map stays on your screen.');
          }}>
            <Icon name="float" /> {float ? 'Float on' : 'Float off'}
          </button>
        )}
        <button type="button" className="button" onClick={toggleTheme}>
          <Icon name={theme === 'night' ? 'moon' : 'sun'} /> {theme === 'night' ? 'Night' : 'Day'}
        </button>
      </div>
      {!game.practice && <RadioTools />}
      {/* Up to 50 people, so they wait until someone wants them. */}
      <button type="button" className="menu-row" aria-expanded={listed} onClick={() => setListed(!listed)}>
        Players <span className="count">{players.length}</span> <Icon name="chevron" turn={listed ? 180 : 0} />
      </button>
      {listed && <section>
        {!game.practice && <p className="aside">To join, use the code <b className="code">{game.code}</b></p>}
        {you.host && <p className="hint">Tap a player to change their side or remove them.</p>}
        <ul className="players in-game">
          {[...players].sort((a, b) => order[a.role] - order[b.role]).map((p) => {
            const about = p.bot ? 'Bot' : !p.online ? 'Offline' : p.lost ? 'Signal lost' : p.catches ? `${p.catches} caught` : '';
            const row = <>
              <i className={`mark ${p.role}`} />
              <span className="who"><b>{p.name}{p.id === you.id && ' (you)'}</b>{about && <small>{about}</small>}</span>
              <span className={`pin side-${p.role}`}>{p.waiting ? 'Caught' : p.role === 'out' ? 'Out' : p.role === 'hunter' ? 'Hunter' : 'Runner'}</span>
            </>;
            return (
              <li key={p.id}>
                {you.host ? <button type="button" className="player-row" aria-expanded={picked === p.id} onClick={() => setPicked(picked === p.id ? null : p.id)}>{row}</button> : row}
                {picked === p.id && (
                  <div className="host-tools">
                    <Segmented label={`Side for ${p.name}`} value={p.role} onChange={(role) => net.send({ t: 'role', id: p.id, role })}
                      options={[{ value: 'runner', label: 'Runner' }, { value: 'hunter', label: 'Hunter' }, { value: 'out', label: 'Out' }]} />
                    {p.id !== you.id && !p.bot && <button type="button" className="button" onClick={() => net.send({ t: 'kick', id: p.id })}>Remove</button>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>}
      <div className="menu-tools">
        {you.host && !game.pause && (
          <button type="button" className="button" onClick={() => { net.send({ t: 'pause' }); onClose(); }}>Pause</button>
        )}
        {you.host && (
          <button type="button" className={`button ${sure === 'end' ? 'danger' : ''}`} onClick={() => (sure === 'end' ? net.send({ t: 'end' }) : setSure('end'))}>
            {sure === 'end' ? 'End it for everyone' : 'End game'}
          </button>
        )}
        <button type="button" className={`button ${sure === 'leave' ? 'danger' : ''}`} onClick={() => (sure === 'leave' ? net.leave() : setSure('leave'))}>
          {sure === 'leave' ? 'Yes, leave' : 'Leave game'}
        </button>
      </div>
    </Sheet>
  );
}
