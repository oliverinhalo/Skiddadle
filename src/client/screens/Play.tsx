import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { type LatLng, bearing, distance } from '../../shared/geo';
import { type ClientMsg, LINGER_RANGE, type Lead, type Ping, type PublicPlayer, type Role, type StateMsg, type You, isReferee } from '../../shared/protocol';
import { MORE_TIME, type Settings, mayBeLonger, objectivesFor, vipOn } from '../../shared/settings';
import { edgeAt, lastCircle, offDistance, wayBack, zoneEdge } from '../../shared/zone';
import { useBack } from '../back';
import { Facing, leadCall, nearCall, outsideCall, pingCall, timeCall } from '../callouts';
import { compass, useCompass } from '../compass';
import { type Sound, buzzOn, canBuzz, notify, play, setBuzz, setSound, soundOn } from '../fx';
import { MapTop } from '../heading';
import { canFloat, floatOn, nextPingOf, setFloat, useMini } from '../live';
import { locator, useMe } from '../location';
import type { MapEngine, Pip, Trail } from '../map/engine';
import { Nearness } from '../near';
import { net, useNet } from '../net';
import { controlPips, nearestOf, onIt } from '../objectives';
import { questionsLeft } from '../questions';
import { isIOS, native } from '../platform';
import { amReferee } from '../referee';
import { friendFirst, friendsWaiting, mySide, sideOf, waitingPips } from '../rescue';
import { liveFirst } from '../sights';
import { act } from '../signal';
import { surpriseBand } from '../surprise';
import { myTeam, withMe } from '../teams';
import { type Way, sideName } from '../indoors';
import { clock, metres, useClock } from '../ui/format';
import { useSettings } from '../ui/held';
import { Icon, type IconName } from '../ui/icons';
import { Colours, Digits, Fold, HoldButton, IconButton, Segmented, Sheet, Toasts, Toggle, arrive, letGo, springy, toast, useClearance, useDialog, wide } from '../ui/kit';
import { placeNames } from '../ui/labels';
import { canSpeak, setVoice, speak, voiceOn } from '../voice';
import { BackgroundLine } from './Background';
import { CatchSheet, ClaimSheets, GrabAlarm } from './Catching';
import { Compass, LeadReadout, NO_PING } from './Compass';
import { heirs } from './Host';
import { HouseRules } from './HouseRules';
import { Latecomer, Returned } from './Latecomer';
import { SaveToggle } from './Lobby';
import { ObjectiveLine, useHeld } from './objectives';
import { QuestionPanel } from './Questions';
import { CaughtScreen, FreeScreen, RescueLine, useRescues } from './Rescue';
import { RefereePanel } from './Referee';
import { useSoundWarning } from './Sound';
import { Asks, PocketTalk, RadioTools, TalkKey, TalkSheet, TalkTools, useTalking } from './Talk';
import './play.css';

const PITCH = 30;
/** Metres to a hunter that call for everything the screen has to say so. */
const CLOSE = 60;
/** With less height than this, the map buttons cannot all stand between the scoreboard and the panel at a busy moment. */
const SHORT = 700;
const TOOLS = 4 * 48 + 24;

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
  useSoundWarning(state);
  const tick = useClock(500);
  // While the game is paused, so is every clock on the screen.
  const { pause } = game;
  const now = pause?.at ?? tick;
  const panel = useRef<HTMLDivElement>(null);
  const hud = useRef<HTMLDivElement>(null);
  /** Off, keeping me in the middle, or also turning the map to face the way I am going. */
  const [follow, setFollow] = useState<false | 'centre' | 'ahead'>(false);
  /** What `follow` was when somebody needed help. Nothing once the map has been moved by hand. */
  const before = useRef<typeof follow | null>(null);
  const [open, setOpen] = useState<'menu' | 'catch' | 'caught' | 'team' | 'all' | null>(null);
  /** What the next tap on the map puts there. */
  const [placing, setPlacing] = useState<'decoy' | 'mark' | null>(null);
  const [pocket, setPocket] = useState(false);
  const [dial, setDial] = useState(false);
  /** Caught, but a friend can still set me free. */
  const waiting = you.role === 'out' && mySide(state) === 'runner';
  const referee = amReferee(state);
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
  /** When everyone was last seen, if that is not now. */
  const seenAt = net.staleSince;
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
  // Where it ends, if the host chose that. By the last stage the dashed ring is there already.
  const { finalPct } = game.settings;
  const goal = game.zone?.end && game.live && game.live.stage < game.live.stages ? JSON.stringify(game.zone) : null;
  useEffect(() => {
    map.setGhost(goal ? lastCircle(JSON.parse(goal), finalPct) : null, 'Ends here');
    return () => map.setGhost(null);
  }, [map, goal, finalPct]);
  // Which parts of the zone nobody can have been in, or one runner if a hunter picked their name.
  const [about, setAbout] = useState<string | null>(null);
  const only = players.some((p) => p.id === about && p.role === 'runner') ? about : null;
  const { asking } = game;
  useEffect(() => {
    map.setClues(asking?.clues ?? [], players.filter((p) => p.role === 'runner' && (!only || p.id === only)).map((p) => p.id));
  }, [map, state, only]);
  useEffect(() => () => map.setClues([], []), [map]);
  useEffect(() => setAbout(null), [asking?.at]);
  /** No room for a column of map buttons, so there are fewer of them, in a row. */
  const [tight, setTight] = useState(false);
  // Messages sit below the scoreboard and the map tools above the panel, however tall those are just now.
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    let tall = 0;
    const measure = () => {
      const top = hud.current?.offsetHeight ?? 0;
      // From the bottom of the screen up, because the card floats a little above it.
      const deck = panel.current ? document.documentElement.clientHeight - panel.current.offsetTop : 0;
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
  useClearance(map, panel, 84, () => map.fitZone({ pitch: PITCH }));
  // It closes in with the zone, and makes way for the panel. Not while somebody is about to tap a spot on it.
  useEffect(() => {
    if (!placing && !mini) map.keepZone();
  }, [map, tick, !placing, mini]);

  // Everyone this player may see, freshest knowledge first.
  const targets: Target[] = players
    // While I wait to be set free, a hunter may be looking at this phone.
    .filter((p) => p.id !== you.id && ((p.role !== 'out' && !(waiting && p.role === 'runner')) || pause?.help.includes(p.id)))
    .flatMap((p): Target[] => {
      const l = live[p.id];
      const g = pings[p.id]?.[0];
      // With no signal, this is where they were when there was some, unless they were pinged after that.
      if (l && !(g && seenAt && g.at > seenAt)) return [{ p, at: { lat: l[0], lng: l[1] }, live: !seenAt, when: seenAt ?? now }];
      return g ? [{ p, at: g, live: false, when: g.at - g.age * 1000 }] : [];
    });
  const away = (at: LatLng) => (me ? distance(me, at) : Infinity);
  const hunters = targets.filter((t) => t.p.role === 'hunter').sort((a, b) => away(a.at) - away(b.at));
  const runners = targets.filter((t) => t.p.role === 'runner').sort((a, b) => away(a.at) - away(b.at));
  const threat = runner && !hiding && !pause && me && hunters[0]?.live ? away(hunters[0].at) : Infinity;

  const team = players.filter((p) => !p.bot && sideOf(p) === you.role && p.id !== you.id && withMe(state, p)).length;
  const canCall = you.role !== 'out' && team > 0 && !pause;
  /** My call for help, if it has not got through, and the one I have been told that about. */
  const calling = useNet().unsent.find(({ m }) => m.t === 'pause' && m.help);
  const [heardOut, setHeardOut] = useState(0);
  const mark = (at: LatLng) => {
    if (!act({ t: 'mark', at }, 'No signal. Your spot goes out as soon as there is some.') || net.get().link !== 'open') return;
    play('back');
    toast(`Your spot is on ${game.teams ? 'your team’s' : you.role === 'hunter' ? 'the hunters’' : 'the runners’'} maps for 3 minutes`);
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
          ? { id: t.p.id, kind: side, side, label: t.p.name, note: talking.has(t.p.id) ? 'talking' : t.p.id === game.vip ? 'VIP' : undefined, why: pause?.help.includes(t.p.id) ? 'needs help' : t.p.lingers ? 'in one place for too long' : t.p.exposed ? (edgeAt(zone, t.at, now).off ? 'off limits' : 'outside the zone') : undefined, exposed: t.p.exposed || !!pause?.help.includes(t.p.id), acc: live[t.p.id]?.[2], pulse: t.p.role === 'hunter' && threat < CLOSE && away(t.at) < CLOSE ? Math.floor(now / 6000) : 0, ...t.at }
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
    map.onPan = () => {
      setFollow(false);
      before.current = null;
    };
    return () => {
      map.onPan = null;
    };
  }, [map]);

  useEffect(() => {
    map.onTap = placing
      ? (at) => {
          if (placing === 'mark') mark(at);
          else act({ t: 'decoy', at });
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
    // Only a sound. The buzzes below say when someone comes nearer.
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
    if (isIOS && cue) notify(runner ? 'A hunter is close to you' : `You are close to ${foes[0].p.name}`, { ring: true });
  }, [state, me, now]);
  useEffect(() => {
    if (!you.armed) return;
    play('power');
    toast(you.armed === 'ghost' ? 'Ghost ready. The next ping will miss you.' : 'Decoy ready. The next ping will show your decoy.');
  }, [you.armed]);
  // A nudge before the edge, while there is still time to turn round.
  const warn = runner && !hiding && !pause && me;
  useNudge(warn ? zoneEdge(zone, me, now) : Infinity, 25, 'Zone edge');
  // People hide right beside these, so only when they are very near.
  useNudge(warn ? offDistance(zone.base, me) : Infinity, 12, 'Off limits close by');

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

  // Someone needs help: drop everything and show where they are. Afterwards the map goes back to how it was.
  useEffect(() => {
    if (!pause) {
      if (before.current === null) return;
      // Not before the panel is small again, or the zone would be fitted above it as it was.
      const id = setTimeout(() => {
        if (before.current) setFollow(before.current);
        else if (!follow) showZone();
        before.current = null;
      }, 100);
      return () => clearTimeout(id);
    }
    setOpen(null);
    setPlacing(null);
    setPocket(false);
  }, [!pause]);
  const inNeed = pause?.help.find((id) => id !== you.id);
  const found = !!inNeed && !!live[inNeed];
  useEffect(() => {
    if (!found) return;
    const [lat, lng] = net.live[inNeed];
    before.current ??= follow;
    setFollow(false);
    map.goTo({ lat, lng }, 16.5);
  }, [found, inNeed]);

  const covered = dialOn || caughtOn || freeOn;
  const outsideFor = you.outsideSince === null ? 0 : now - you.outsideSince;
  const back = me && you.outsideSince !== null ? wayBack(zone, me, now) : null;
  const home = back?.to;
  const left = players.filter((p) => p.role === 'runner').length;
  const friendsFree = players.filter((p) => p.role === 'runner' && withMe(state, p)).length;
  const deadline = hiding ? game.hideUntil : game.endsAt;
  // The server ends the game on the second, unless somebody still has to answer for a catch.
  const settling = !hiding && now - deadline > 2500 && net.get().link === 'open';
  const show = (points: LatLng[]) => {
    setFollow(false);
    setDial(false);
    if (points.length === 1) map.goTo(points[0], 16.5);
    else map.fit(points, { pitch: PITCH });
  };
  // What there is to go for, with whatever cannot wait first: that one always shows. The rest is a pull away.
  const goals = game.objectives?.open ?? [];
  const onGoal = runner && !!me && goals.length > 0 && onIt(me, nearestOf(goals, me));
  const goalLine = goals.length > 0 && !waiting && !freeOn && <ObjectiveLine key="goal" state={state} me={me} now={now} up={up} held={held} onPick={show} />;
  const rescueLine = friends.length > 0 && !waiting && !freeOn && <RescueLine key="friend" friends={friends} me={me} now={now} up={up} safeUntil={you.safeUntil} rescues={rescues} onPick={(f) => show([f.at!])} />;
  const dropLine = game.drop && you.role !== 'out' && (
    <SpotLine key="drop" icon="crate" kind="drop" name="Supply drop" about={`${clock(game.drop.until - now)} left`} at={game.drop} me={me} up={up} onPick={() => show([game.drop!])} />
  );
  const markLine = spot && you.role !== 'out' && (
    <SpotLine key="mark" icon="flag" kind="mark" name={`${byId.get(marker!)?.name}’s mark`} about={`${clock(spot.until - now)} left`} at={spot} me={me} up={up} onPick={() => show([spot])} />
  );
  const friend = friendFirst(friends[0], state, me);
  const lines = [friend && rescueLine, onGoal && goalLine, dropLine, markLine, goalLine, rescueLine].filter((it, i, all) => it && all.indexOf(it) === i) as ReactNode[];
  const nextPing = nextPingOf(game);
  const next = Math.min(zone.stages > 0 && zone.start > now ? zone.start : Infinity, nextPing ?? Infinity, game.swapAt || Infinity);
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
    : you.outsideSince !== null ? (byId.get(you.id)?.exposed ? `Hunters can see you live until you get ${back?.off ? 'out' : 'back in'}.` : back?.off ? 'This spot is off limits. Get out of the hatched area.' : 'You are outside the zone. Get back in.')
    : you.lingers ? (now < you.lingers.until ? 'Move on, or hunters will see you live.' : 'Hunters can see you live until you move on.')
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
  // Said again every so often until they are back in, in between the sirens. See alarm.ts.
  const lost = you.outsideSince !== null && !pause ? Math.floor((outsideFor - 1500) / 12_000) : -1;
  useEffect(() => {
    if (lost >= 0 && me && home) void tell((facing) => outsideCall(me, home, facing, back.off), lost === 0);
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
              <h1 className={`side-chip side-${you.role}`} ref={arrive} tabIndex={-1}>{you.role === 'hunter' ? 'Hunter' : runner ? (game.vip === you.id ? 'VIP' : 'Runner') : waiting ? 'Caught' : referee ? 'Referee' : 'Watching'}</h1>
              <small>{pause ? 'Paused' : hiding ? 'Head start' : settling ? (game.awaits?.length ? 'Waiting for signal' : 'Settling a catch') : `${left} runner${left === 1 ? '' : 's'} left`}</small>
            </div>
            {/* Only whichever comes first. The map shows the zone closing. */}
            {next < Infinity && <div className={`next ${next - now < 10_000 ? 'soon' : ''}`}>
              {nextPing && <i className="closing" style={{ '--left': Math.max(0, Math.min(1, (nextPing - now) / (game.settings.pingEvery * 1000))) } as React.CSSProperties} />}
              <small>{next === nextPing ? 'Ping in' : next === game.swapAt ? 'Swap in' : 'Shrinks in'}</small>
              <b><Digits label={next === nextPing ? 'Next ping in' : next === game.swapAt ? 'Sides change in' : 'The zone shrinks in'}>{clock(next - now)}</Digits></b>
            </div>}
            <IconButton icon="menu" label="Menu" onClick={() => setOpen('menu')} />
          </div>
        </div>
        {you.grab ? <GrabAlarm state={state} now={now} /> : you.outsideSince !== null && (
          <div className="alarm">
            {me && home && <Icon name="arrow" size={24} turn={bearing(me, home) - up} />}
            <span>
              <b>{back?.off ? 'Off limits' : 'Get back in the zone'}</b>
              {outsideFor < game.settings.grace * 1000
                ? <small>{game.settings.penalty === 'out' ? 'You are caught in' : 'Hunters see you live in'} {clock(game.settings.grace * 1000 - outsideFor)}</small>
                : <small>Hunters can see you live</small>}
            </span>
          </div>
        )}
        {you.lingers && !you.grab && you.outsideSince === null && <MoveOn from={you.lingers} me={me} now={now} />}
        {game.surprise && now < game.surprise.until && !you.lingers && !you.grab && you.outsideSince === null && !(safe && seenFree) && (
          <div className="free-band surprise"><span>{surpriseBand(game.surprise.what, amReferee(state) ? 'out' : you.role).map((it, i) => (i ? <small key={it}>{it}</small> : it))}</span><b>{clock(game.surprise.until - now)}</b></div>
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

      <TalkTools state={state} onOpen={setOpen} />
      <div className={`map-tools float ${tight ? 'tight' : ''}`}>
        {!covered && tight && <IconButton icon={step === 'zone' ? 'frame' : step === 'ahead' ? 'arrow' : 'target'} className={follow ? 'on' : ''}
          label={step === 'zone' ? 'Show the whole zone' : step === 'ahead' ? 'Turn the map with me' : 'Follow me'}
          onClick={() => (step === 'zone' ? showZone() : keepUp(step))} />}
        {!covered && !tight && <IconButton icon="frame" label="Show the whole zone" onClick={showZone} />}
        {!covered && !tight && (me || !referee) && <IconButton icon={follow === 'ahead' ? 'arrow' : 'target'} className={follow ? 'on' : ''}
          label={!follow ? 'Follow me' : follow === 'centre' ? 'Turn the map with me' : 'Keep north at the top'}
          onClick={() => keepUp(follow === 'centre' ? 'ahead' : 'centre')} />}
        {(me || you.role !== 'out') && !mapNeeded && !caughtOn && !freeOn && <IconButton icon="compass" className={dialOn ? 'on' : ''} label={dialOn ? 'Back to the map' : 'Compass'} onClick={() => setDial(!dial)} />}
        {you.role !== 'out' && !pause && !freeOn && <IconButton icon="pocket" label="Pocket screen" onClick={() => setPocket(true)} />}
      </div>

      <div ref={panel} className="panel play">
        <Asks state={state} />
        <Returned state={state} />
        <Latecomer state={state} />
        {pause ? <>
          <TalkKey state={state} />
          <PausePanel state={state} me={me} bearingOf={map.map.getBearing()} onPick={(at) => { setFollow(false); map.goTo(at, 16.5); }} />
        </> : <>
        {!placing && <Lines panel={panel} lines={lines} />}
        {game.practice && !walked && !placing && !covered && you.role !== 'out' && <p className="armed">Tap the map to walk there.</p>}
        {placing ? (
          <div className="placing">
            <span>{placing === 'mark'
              ? <><b>Tap the map to mark a spot</b><small>Only your team will see it.</small></>
              : <><b>Tap the map to place your decoy</b><small>Hunters will see you there at the next ping.</small></>}</span>
            <button type="button" className="button" onClick={() => setPlacing(null)}>Cancel</button>
          </div>
        ) : runner ? (
          <RunnerPanel state={state} me={me} now={now} nearest={hunters[0] ?? null} bearingOf={up}
            danger={danger} hiding={hiding} onDecoy={() => setPlacing('decoy')} onCaught={() => setOpen('caught')} />
        ) : you.role === 'hunter' ? (
          <HunterPanel state={state} me={me} now={now} targets={runners} hiding={hiding} bearingOf={up}
            onPick={(at) => { setFollow(false); setDial(false); map.goTo(at, 16.5); }} onCatch={() => setOpen('catch')} only={only} onOnly={setAbout} />
        ) : referee ? (
          <RefereePanel state={state} me={me} now={now} bearingOf={up} onPick={(at) => { setFollow(false); setDial(false); map.goTo(at, 16.5); }} />
        ) : (
          <p className="watching">{waiting && game.teams ? <><b>{friendsFree} of your team {friendsFree === 1 ? 'is' : 'are'} still free.</b> <span>If everyone is caught, your team is out.</span></> : waiting ? <><b>{left} runner{left === 1 ? ' is' : 's are'} still free.</b> <span>If everyone is caught, the hunters win.</span></>
            : players.find((p) => p.id === you.id)?.startRole === 'out'
            ? `This game started without you. ${you.host ? 'Give yourself a side in the menu' : `${byId.get(game.hostId)?.name ?? 'The host'} can give you a side`}, and the map comes alive.`
            : 'You are out of this one. Watch the hunt from here.'}</p>
        )}
        {you.role === 'out' && !referee && players.find((p) => p.id === you.id)?.startRole === 'out' && <><HouseRules state={state} /><SaveToggle state={state} /></>}
        {you.role === 'out' && !referee && <TalkKey state={state} />}
        </>}
      </div>

      {!pause && deadline - now < 11_500 && <LastSeconds at={deadline} ground={map.ground} />}
      {!pause && game.swapAt > 0 && game.swapAt - now < 11_500 && <LastSeconds at={game.swapAt} ground={map.ground} />}
      <RoleReveal role={mySide(state)} referee={referee} startedAt={game.startedAt} waits={game.hideUntil > now} now={now} objectives={objectivesFor(game.settings)}
        vip={vipOn(game.settings) ? (game.vip === you.id ? 'you' : byId.get(game.vip!)?.name ?? 'someone') : undefined}
        team={myTeam(state)?.name} against={game.teams?.list[game.teams.hunting].name} />
      {(open === 'team' || open === 'all') && <TalkSheet state={state} start={open} onMark={() => { setOpen(null); setPlacing('mark'); }} onClose={() => setOpen(null)} />}
      {pocket && you.role !== 'out' && (
        <Pocket role={you.role} left={clock(deadline - now)} hiding={hiding} outside={you.grab ? 'Get away' : you.outsideSince === null ? (you.lingers ? 'Move on' : null) : back?.off ? 'Off limits' : 'Get back in the zone'}
          note={asking ? questionsLeft(asking) : undefined} nearest={foes[0] ?? null} lead={lead} me={me} now={now} onOpen={() => setPocket(false)}><PocketTalk state={state} /></Pocket>
      )}
      {open === 'menu' && <Menu state={state} onClose={() => setOpen(null)} />}
      {calling && calling.n !== heardOut && !open && <NoHelp me={me} onClose={() => setHeardOut(calling.n)} />}
      {open === 'catch' && <CatchSheet state={state} now={now} onClose={() => setOpen(null)} />}
      {open === 'caught' && runner && (
        <Sheet title="Been caught?" onClose={() => setOpen(null)} className="tag-sheet">
          <p className="aside">Show this to the hunter who caught you.</p>
          <p className="tag-code">{you.tag}</p>
          <HoldButton className="slab" onHeld={() => { act({ t: 'caught' }); setOpen(null); }}>Or hold to say you are caught</HoldButton>
        </Sheet>
      )}
      {!pause && <ClaimSheets state={state} now={now} />}
    </>
  );
}

/** Somewhere to go: what is there, for how long, and how far away it is. */
function SpotLine({ icon, kind, name, about, at, me, up, onPick }: {
  icon: IconName; kind: 'drop' | 'mark'; name: string; about: string; at: LatLng; me: LatLng | null; up: number; onPick: () => void;
}) {
  return (
    <button type="button" className={`line ${kind}-line`} onClick={onPick}>
      <i className="line-mark"><Icon name={icon} size={20} /></i>
      <span><b>{name}</b><small>{about}</small></span>
      {me && <em><Icon name="arrow" size={18} turn={bearing(me, at) - up} /> {metres(distance(me, at))}</em>}
    </button>
  );
}

const calm = matchMedia('(prefers-reduced-motion: reduce)');

/**
 * The card has two heights, and only a finger changes which. The most pressing line always shows, and the rest come out
 * above it, so nothing further down moves from under a thumb.
 */
function Lines({ panel, lines }: { panel: RefObject<HTMLDivElement | null>; lines: ReactNode[] }) {
  const [big, setBig] = useState(false);
  const extra = useRef<HTMLDivElement>(null);
  const pull = useRef<{ y: number; from: number; low: number; high: number; moved: boolean; was: number; at: number; speed: number } | null>(null);
  const more = lines.length - 1;
  useEffect(() => {
    if (more > 0) return;
    setBig(false);
    panel.current?.style.removeProperty('height');
  }, [more < 1]);
  /** All of it is there while it moves, so that it can be measured and seen. */
  const measure = () => {
    const card = panel.current!;
    const from = card.offsetHeight;
    flushSync(() => setBig(true));
    card.style.height = '';
    const high = card.offsetHeight;
    return { from, high, low: high - extra.current!.offsetHeight };
  };
  const settle = (to: boolean, { from, low, high, speed }: { from: number; low: number; high: number; speed?: number }) => {
    const card = panel.current!;
    const end = to ? high : low;
    card.style.height = `${end}px`;
    const done = () => {
      if (pull.current) return;
      card.style.height = '';
      setBig(to);
    };
    if (calm.matches || from === end) return done();
    const slide = speed ? card.animate(...letGo(from - end, speed, (y) => ({ height: `${end + y}px` })))
      : card.animate([{ height: `${from}px` }, { height: `${end}px` }], springy());
    slide.finished.then(done, () => {});
  };
  return <>
    {more > 0 && (
      <button type="button" className="grabber" aria-expanded={big} aria-label={big ? 'Show less' : `Show ${more} more`}
        onPointerDown={(e) => {
          if (e.button) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          panel.current!.getAnimations().forEach((it) => it.cancel());
          const size = measure();
          panel.current!.style.height = `${size.from}px`;
          pull.current = { ...size, y: e.clientY, moved: false, was: e.clientY, at: e.timeStamp, speed: 0 };
        }}
        onPointerMove={(e) => {
          const p = pull.current;
          if (!p) return;
          const up = p.y - e.clientY;
          if (Math.abs(up) > 5) p.moved = true;
          if (e.timeStamp > p.at) p.speed = (p.was - e.clientY) / (e.timeStamp - p.at);
          [p.was, p.at] = [e.clientY, e.timeStamp];
          panel.current!.style.height = `${Math.max(p.low, Math.min(p.high, p.from + up))}px`;
        }}
        onLostPointerCapture={(e) => {
          const p = pull.current;
          pull.current = null;
          if (!p) return;
          const from = panel.current!.offsetHeight;
          if (e.timeStamp - p.at > 90) p.speed = 0;
          // A tap turns it over. Pulled, it goes where the finger was taking it.
          settle(p.moved ? from + p.speed * 160 > (p.low + p.high) / 2 : p.from < p.high - 1, { ...p, from });
        }}
        onClick={(e) => e.detail === 0 && settle(!big, measure())} />
    )}
    {big && more > 0 && <div ref={extra} className="lines extra">{lines.slice(1).reverse()}</div>}
    {lines.length > 0 && <div className="lines">{lines[0]}</div>}
  </>;
}

/** Wider as it gets nearer, so closeness can be felt without reading the number. */
const looming = (m: number) => ({ fontStretch: `${Math.round(66 + 44 * Math.max(0, 1 - m / 250))}%` });

export function PausePanel({ state, me, bearingOf, onPick }: {
  state: StateMsg; me: LatLng | null; bearingOf: number; onPick: (at: LatLng) => void;
}) {
  const { game, you, players } = state;
  const pause = game.pause!;
  const { indoors } = game.settings;
  const name = (id: string) => players.find((p) => p.id === id)?.name ?? 'Someone';
  const helping = pause.help.includes(you.id);
  const referee = amReferee(state);
  const keeper = name(players.find((p) => p.id === pause.by && isReferee(p, game.phase))?.id ?? game.hostId);
  const others = pause.help.filter((id) => id !== you.id);
  return (
    <div className={`paused ${pause.help.length ? 'help' : ''}`}>
      <div className="calling">
        {helping && <p><b>{indoors ? 'Everyone knows' : 'Everyone can see you'}</b> The game has stopped{indoors ? '. Shout, so that they can find you.' : ' and your friends know where you are.'} If someone is hurt, call the emergency services first.</p>}
        {others.map((id) => {
          const l = net.live[id];
          const at = l && { lat: l[0], lng: l[1] };
          return (
            <button key={id} type="button" disabled={!at} onClick={() => at && onPick(at)}>
              <b>{name(id)} needs help</b>
              {at && me ? <span><Icon name="arrow" size={20} turn={bearing(me, at) - bearingOf} /> {metres(distance(me, at))} away</span>
                : <span>{at ? 'They are on the map' : indoors ? 'Go and look for them' : 'Their phone is not sharing where they are'}</span>}
            </button>
          );
        })}
        {!pause.help.length && <p><b>Paused</b> {you.host || referee ? `The clock${indoors ? ' and the squeaks are both' : ', the pings and the zone are all'} waiting for you.` : `Stay where you are. ${keeper} will start the clock again.`}</p>}
      </div>
      {helping && <button type="button" className="button" onClick={() => act({ t: 'ok' })}>I am OK now</button>}
      {you.host || referee ? (
        <button type="button" className="slab" onClick={() => act({ t: 'carryOn' })}>
          {pause.help.length ? 'All safe, carry on' : 'Carry on'} <Icon name="play" size={22} />
        </button>
      ) : pause.help.length > 0 && <p className="paused-foot">{name(game.hostId)} will start the clock again when everyone is safe.</p>}
    </div>
  );
}

function RunnerPanel({ state, me, now, nearest, danger, hiding, bearingOf, onDecoy, onCaught }: {
  state: StateMsg; me: LatLng | null; now: number; nearest: Target | null; danger: number; hiding: boolean;
  bearingOf: number; onDecoy: () => void; onCaught: () => void;
}) {
  const { you, game } = state;
  const waits = useWaits();
  const edge = me && game.live ? edgeAt(game.live, me, now) : null;
  return (
    <>
      <div className={`readout danger-${danger}`}>
        <div>
          <small>{nearest && !nearest.live ? `Hunter, ${clock(now - nearest.when)} ago` : 'Nearest hunter'}</small>
          <b className={me && nearest ? '' : 'unknown'} style={me && nearest ? looming(distance(me, nearest.at)) : undefined}>{me && nearest ? <><Icon name="arrow" size={22} turn={bearing(me, nearest.at) - bearingOf} /> {metres(distance(me, nearest.at))}</> : 'Unknown'}</b>
        </div>
        <div>
          <small>{edge?.off ? (edge.metres < 0 ? 'Way out' : 'Off limits') : edge && edge.metres < 0 ? 'Outside zone by' : 'Zone edge'}</small>
          <b className={edge ? '' : 'unknown'}>{edge ? metres(Math.abs(edge.metres)) : 'Unknown'}</b>
        </div>
      </div>
      <div className="actions">
        <TalkKey state={state} small />
        {(game.settings.powerups > 0 || you.powerups.ghost + you.powerups.decoy > 0) && <>
          <Power icon="ghost" name="Ghost" left={you.powerups.ghost} ready={you.armed === 'ghost'} waits={waits('ghost')} disabled={!!you.armed} onClick={() => act({ t: 'ghost' })} />
          <Power icon="decoy" name="Decoy" left={you.powerups.decoy} ready={you.armed === 'decoy'} waits={waits('decoy')} disabled={!!you.armed} onClick={onDecoy} />
        </>}
        <button type="button" className="button primary" disabled={hiding} onClick={onCaught}><Icon name="hand" /> Caught?</button>
      </div>
    </>
  );
}

/** Runners who have to keep moving have been here for long enough. Any way is good, so it says how far and not where to. */
function MoveOn({ from, me, now }: { from: NonNullable<You['lingers']>; me: LatLng | null; now: number }) {
  const left = from.until - now;
  const go = me && Math.max(1, Math.ceil(LINGER_RANGE - distance(from, me)));
  return (
    <div className={`alarm linger ${left > 0 ? 'soon' : ''}`}>
      <Icon name="walk" size={24} />
      <span>
        <b>{go ? `Move on, ${metres(go)}` : 'Move on'}</b>
        <small>{left > 0 ? `Hunters see you live in ${clock(left)}` : 'Hunters can see you live'}</small>
      </span>
    </div>
  );
}

function HunterPanel({ state, me, now, targets, hiding, bearingOf, onPick, onCatch, only, onOnly }: {
  state: StateMsg; me: LatLng | null; now: number; targets: Target[]; hiding: boolean; bearingOf: number;
  onPick: (at: LatLng) => void; onCatch: () => void; only: string | null; onOnly: (id: string | null) => void;
}) {
  const { you, game } = state;
  const waits = useWaits();
  // Most were seen by the same ping, so its age is said once, and again only beside anyone it missed.
  const last = Math.max(0, ...targets.filter((t) => !t.live).map((t) => t.when));
  return (
    <>
      {hiding ? <p className="empty"><b>Stay put.</b> The runners are getting away. You can go when the clock reaches zero.</p>
        : game.settings.compassOnly ? <LeadReadout lead={you.lead} me={me} now={now} up={bearingOf} nextPing={nextPingOf(game)} />
        : game.settings.questions ? <QuestionPanel state={state} me={me} now={now} up={bearingOf} seen={targets} only={only} onOnly={onOnly} onPick={onPick} />
        : !targets.length ? <p className="empty"><b>{game.waiting.length ? 'No free runner' : 'Nobody'} on the map yet.</b> {nextPingOf(game) ? 'Head for the middle and wait for the first ping.' : NO_PING}</p>
        : <>
          {last > 0 && <p className="caption">Last ping, {clock(now - last)} ago</p>}
          <ul className="targets">
            {liveFirst(targets).map((t) => (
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
      <div className="actions">
        <TalkKey state={state} small />
        {you.powerups.scan > 0 && (
          <Power icon="scan" name="Scan" left={you.powerups.scan} waits={waits('scan')} disabled={hiding} onClick={() => act({ t: 'scan' })} />
        )}
        <button type="button" className="button primary" disabled={hiding}
          onClick={() => (game.practice ? net.send({ t: 'catch' }) : onCatch())}>
          <Icon name="hand" /> {game.practice ? 'Catch the nearest runner' : 'Catch a runner'}
        </button>
      </div>
    </>
  );
}

/** Whether something was tapped that still has to get through. */
export function useWaits() {
  const { unsent } = useNet();
  return (t: ClientMsg['t']) => unsent.some((u) => u.m.t === t);
}

export function Power({ icon, name, left, ready, waits, disabled, onClick }: {
  icon: 'ghost' | 'decoy' | 'scan'; name: string; left: number; ready?: boolean; waits: boolean; disabled: boolean; onClick: () => void;
}) {
  return (
    <button type="button" className={`power ${ready ? 'ready' : ''}`} disabled={disabled || waits || left < 1} onClick={onClick}
      aria-label={ready ? `${name} ready` : waits ? `${name}, waiting for signal` : `${name}, ${left} left`}>
      <Icon name={icon} /><span>{ready ? 'Ready' : waits ? 'Waiting' : name}</span>{!ready && !waits && <i>{left}</i>}
    </button>
  );
}

/** A sound and a few words on coming this near to an edge from the right side, and not again until well away from it. */
function useNudge(metres: number, near: number, words: string) {
  const [there, setThere] = useState(false);
  useEffect(() => {
    if (there ? metres > near + 20 : metres < near && metres > 0) setThere(!there);
  }, [metres]);
  useEffect(() => {
    if (!there) return;
    play('edge');
    speak(words);
  }, [there]);
}

/**
 * For running with the phone in a hand or a pocket: nothing on it can be pressed by accident,
 * and a mostly black screen saves battery while keeping a web page awake.
 */
export function Pocket({ role, called, left, note, hiding, outside, nearest, lead, me, now, onOpen, children }: {
  role: 'hunter' | 'runner'; called?: string; left: string; note?: string; hiding: boolean; outside: string | null; nearest: Target | null;
  lead: Lead | null; me: LatLng | null; now: number; onOpen: () => void; children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useDialog(ref);
  // Easily done by accident in a pocket, so it does nothing.
  useBack(() => {});
  return (
    // Going back by accident must not open it, but a browser may insist.
    <dialog ref={ref} className={`pocket side-${role} ${outside ? 'out' : ''}`} aria-label="Pocket screen" onCancel={(e) => e.preventDefault()} onClose={onOpen}>
      <p>{called ?? (role === 'hunter' ? 'Hunter' : 'Runner')}</p>
      <b className="pocket-clock">{left}</b>
      {outside ? <p className="pocket-out">{outside}</p>
        : me && nearest && !hiding ? (
          <p className="pocket-near">
            {role === 'runner' ? 'Nearest hunter' : nearest.p.name}{!nearest.live && `, ${clock(now - nearest.when)} ago`}
            <b>{metres(distance(me, nearest.at))}</b>
          </p>
        ) : lead ? <p className="pocket-near">Nearest runner, {clock(now - lead.at)} ago<b>{metres(lead.metres)}</b></p>
        : <p>{hiding ? 'Head start' : note ?? 'Nobody on the map yet'}</p>}
      {children}
      <HoldButton onHeld={onOpen}>Hold to open</HoldButton>
      <Toasts />
    </dialog>
  );
}

/** The last ten seconds of the head start, and of the game, fill the map. They lie on it, so that nobody is hidden by them. Without a map they come where this stands. */
export function LastSeconds({ at, ground }: { at: number; ground?: HTMLElement }) {
  const now = useClock(100); // So that the beeps are even.
  const n = Math.ceil((at - now) / 1000);
  const on = n > 0 && n <= 10;
  useEffect(() => {
    if (on) play('tick');
  }, [n, on]);
  const big = on && <div className="last-seconds" aria-hidden="true"><b key={n}>{n}</b></div>;
  return big && ground ? createPortal(big, ground) : big || null;
}

const REVEAL = 4200;

export function RoleReveal({ role, referee, startedAt, waits, now, objectives, vip, team, against, way }: {
  role: Role; referee: boolean; startedAt: number; waits: boolean; now: number; objectives: number; vip?: string; team?: string; against?: string; way?: Way;
}) {
  const [shown, setShown] = useState<{ role: Role; turned: boolean } | null>(null);
  const last = useRef<Role | null>(null);
  useEffect(() => {
    const before = last.current;
    const first = before === null;
    const changed = last.current !== role;
    last.current = role;
    if ((role === 'out' && !referee) || !changed || (first && now - startedAt > REVEAL)) return;
    setShown({ role, turned: !first && before !== 'out' });
    const id = setTimeout(() => setShown(null), REVEAL);
    return () => clearTimeout(id);
  }, [role]);
  const hunter = shown?.role === 'hunter';
  const precious = vip === 'you' && !hunter;
  const judge = shown?.role === 'out';
  const side = way && shown && !judge && !precious ? way[hunter ? 'hunter' : 'runner'] : null;
  const what = judge ? 'Referee' : side ?? (hunter ? 'Hunter' : precious ? 'VIP' : 'Runner');
  // Nobody is "a hiding".
  const lead = `${shown?.turned ? 'Now you are' : 'You are'}${precious || judge ? ' the' : side && side !== 'Hunter' && side !== 'Runner' ? '' : ' a'}`;
  const sides = team && (hunter ? `You are with ${team}. ` : `You are with ${team}, up against ${against}. `);
  const how = judge ? `${way ? 'You see who is on which side.' : 'You see everyone, and nobody sees you.'} Talk to them all, and stop the game if you have to.` : (sides ?? '') + (way ? way[hunter ? 'hunt' : 'run'] : objectives
    ? hunter ? `Catch them all, or keep them from their ${objectives === 1 ? 'objective' : `${objectives} objectives`} until time is up.`
      : `Reach ${objectives === 1 ? 'the objective' : `all ${objectives} objectives`} before time is up, and do not get caught.`
    : !hunter ? 'Get away, stay in the zone, outlast the clock.' : shown?.turned ? 'Go and get the rest of them.' : waits ? 'Wait for the signal, then catch them all.' : 'Catch them all before time is up.')
    + (!vip ? '' : hunter ? ' One of them is the VIP. Catch that one and you win at once.'
      : precious ? ' If they catch you the hunters win, but they do not know it is you.' : ` ${vip} is the VIP. If they are caught, the hunters win.`);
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

/** Nobody knows how poor the signal is until they are out there, so this can be changed at any time. */
function Poor({ settings }: { settings: Settings }) {
  const [s, set] = useSettings(settings);
  return <Toggle label="Poor signal" hint="More time to answer, and nobody is caught out by a dead spot" value={s.patchy} onChange={(patchy) => set({ patchy })} />;
}

/** Somebody has asked for help, and nobody knows yet. */
export function NoHelp({ me, onClose }: { me: LatLng | null; onClose: () => void }) {
  const at = me && `${me.lat.toFixed(5)},${me.lng.toFixed(5)}`;
  return (
    <Sheet title="Nobody knows yet" onClose={onClose} className="no-help">
      <p>There is no signal here. Your call for help goes out as soon as there is some. If someone is hurt, call the emergency services now.</p>
      {at && <>
        <p className="aside">A text message often gets through when nothing else does. This one says where you are.</p>
        {/* Both kinds of phone understand it written like this. */}
        <a className="slab danger" href={`sms:?&body=${encodeURIComponent(`I need help. I am here: https://maps.google.com/?q=${at}`)}`}><Icon name="say" /> Text where you are</a>
        <p className="spot">{at.replace(',', ', ')}</p>
      </>}
    </Sheet>
  );
}

export function Menu({ state, onClose }: { state: StateMsg; onClose: () => void }) {
  const { you, players, game } = state;
  const { indoors } = game.settings;
  const [sound, setSoundState] = useState(soundOn);
  const [buzz, setBuzzState] = useState(buzzOn);
  const [voice, setVoiceState] = useState(voiceOn);
  const [float, setFloatState] = useState(floatOn);
  /** What was asked for and needs a second tap: to end it, to leave, or to remove the player with this id. */
  const [sure, setSure] = useState<string | null>(null);
  const next = heirs(state);
  const [picked, setPicked] = useState<string | null>(null);
  const [listed, setListed] = useState(false);
  const order = (p: PublicPlayer) => (isReferee(p, game.phase) ? 3 : { runner: 0, hunter: 1, out: 2 }[p.role]);
  return (
    <Sheet title="Menu" onClose={onClose}>
      {/* First, because nobody should have to look for it. */}
      {!game.practice && (players.find((p) => p.id === you.id)?.startRole !== 'out' || amReferee(state)) && !game.pause?.help.includes(you.id) && <>
        <HoldButton className="slab danger help-button" onHeld={() => {
          onClose();
          // If it does not get through, NoHelp comes up by itself.
          if (!net.send({ t: 'pause', help: true })) toast('No signal, so nobody was told. Call someone.', 'warn');
        }}>Hold if you need help</HoldButton>
        <p className="aside">{indoors ? 'This stops the game and tells everyone.' : 'This stops the game and shows everyone playing where you are.'}</p>
      </>}
      <HouseRules state={state} />
      <div className="menu-tools">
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
            if (!voice) toast(indoors ? 'It reads out the news while you hunt. It keeps quiet while you hide.' : 'It calls out who is near and which way. Use earphones if you are hiding.');
          }}>
            <Icon name="say" /> {voice ? 'Voice on' : 'Voice off'}
          </button>
        )}
        {canFloat && (
          <button type="button" className="button" onClick={() => {
            setFloat(!float);
            setFloatState(!float);
            if (!float) toast(`Leave the app during a game, and a small ${indoors ? 'clock' : 'map'} stays on your screen.`);
          }}>
            <Icon name="float" /> {float ? 'Float on' : 'Float off'}
          </button>
        )}
      </div>
      {!game.practice && <RadioTools />}
      {you.host && !game.practice && <Poor settings={game.settings} />}
      <Colours />
      {!indoors && <BackgroundLine state={state} />}
      {/* Up to 50 people, so they wait until someone wants them. */}
      <button type="button" className="menu-row" aria-expanded={listed} onClick={() => setListed(!listed)}>
        Players <span className="count">{players.length}</span> <Icon name="chevron" turn={listed ? 180 : 0} />
      </button>
      <Fold open={listed}><section>
        {!game.practice && <p className="aside">To join, use the code <b className="code">{game.code}</b></p>}
        {you.host && <p className="hint">Tap a player to change their side or remove them.</p>}
        <ul className="players in-game">
          {[...players].sort((a, b) => order(a) - order(b) || (a.team ?? 0) - (b.team ?? 0)).map((p) => {
            const about = [game.teams?.list[p.team!]?.name, p.bot ? 'Bot' : !p.online ? 'Offline' : p.lost ? 'Signal lost' : p.catches ? `${p.catches} caught` : '', p.battery !== null && `Battery ${p.battery}%`].filter(Boolean).join(', ');
            const row = <>
              <i className={`mark ${isReferee(p, game.phase) ? 'referee' : p.role}`} />
              <span className="who"><b>{p.name}{p.id === you.id && ' (you)'}</b>{about && <small>{about}</small>}</span>
              <span className={`pin side-${p.role}`}>{p.waiting ? (indoors ? 'Frozen' : 'Caught') : isReferee(p, game.phase) ? 'Referee' : p.role === 'out' ? 'Out' : p.role === 'runner' && p.id === game.vip ? 'VIP' : sideName(game.settings, p.role)}</span>
            </>;
            return (
              <li key={p.id}>
                {you.host ? <button type="button" className="player-row" aria-expanded={picked === p.id} onClick={() => { setPicked(picked === p.id ? null : p.id); setSure(null); }}>{row}</button> : row}
                <Fold open={you.host && picked === p.id}>
                  <div className="host-tools">
                    <Segmented label={`Side for ${p.name}`} value={p.role} onChange={(role) => act({ t: 'role', id: p.id, role })}
                      options={[{ value: 'runner', label: sideName(game.settings, 'runner') }, { value: 'hunter', label: sideName(game.settings, 'hunter') }, { value: 'out', label: 'Out' }]} />
                    {next.includes(p) && (
                      <button type="button" className={`button ${sure === `host ${p.id}` ? 'danger' : ''}`} onClick={() => (sure === `host ${p.id}` ? act({ t: 'host', id: p.id }) : setSure(`host ${p.id}`))}>
                        {sure === `host ${p.id}` ? `Yes, make ${p.name} host` : 'Make host'}
                      </button>
                    )}
                    {p.id !== you.id && !p.bot && (
                      <button type="button" className={`button ${sure === p.id ? 'danger' : ''}`} onClick={() => (sure === p.id ? act({ t: 'kick', id: p.id }) : setSure(p.id))}>
                        {sure === p.id ? `Yes, remove ${p.name}` : 'Remove'}
                      </button>
                    )}
                  </div>
                </Fold>
              </li>
            );
          })}
        </ul>
      </section></Fold>
      <div className="menu-end">
        {you.host && !game.pause && (
          <button type="button" className="button" onClick={() => { act({ t: 'pause' }); onClose(); }}>Pause</button>
        )}
        {you.host && mayBeLonger(game) && (
          <button type="button" className="button" onClick={() => {
            if (sure !== 'longer') return setSure('longer');
            act({ t: 'longer' });
            onClose();
          }}>{sure === 'longer' ? `Yes, ${MORE_TIME} more minutes` : `Add ${MORE_TIME} minutes`}</button>
        )}
        {you.host && (
          <button type="button" className={`button ${sure === 'end' ? 'danger' : ''}`} onClick={() => (sure === 'end' ? act({ t: 'end' }) : setSure('end'))}>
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
