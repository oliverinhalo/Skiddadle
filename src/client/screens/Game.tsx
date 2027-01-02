import './game.css';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { followAlarm } from '../alarm';
import { keepAwake } from '../awake';
import { useLowBattery } from '../battery';
import { type GameEvent, LOW_BATTERY, type Proof, SAYINGS, type StateMsg, wonBy } from '../../shared/protocol';
import { MORE_TIME } from '../../shared/settings';
import { type Zone, inPlay, stepOut, zoneCenter } from '../../shared/zone';
import { offset } from '../../shared/geo';
import { followBackground, useBackground } from '../background';
import { notify, nudge, play } from '../fx';
import { followGame } from '../live';
import { locator, useMe } from '../location';
import { PRIZE, SIDES, headline } from '../log';
import { MapEngine } from '../map/engine';
import { keepMap } from '../map/kept';
import { net, useNet } from '../net';
import { endCall } from '../objectives';
import { dayAndTime } from '../plans';
import { native } from '../platform';
import { amReferee } from '../referee';
import { askedWords, clueWords } from '../questions';
import { amWaiting, isNews, mySide } from '../rescue';
import { standingLine, standings, withMe } from '../teams';
import { clearNews, clearToasts, toast } from '../ui/kit';
import { isDark } from '../sun';
import { darkOutside, keepDark, useTheme } from '../ui/theme';
import { speak } from '../voice';
import { bandFor, followSignal } from '../signal';
import { useMute } from '../sound';
import { surpriseNews } from '../surprise';
import { useClock } from '../ui/format';
import { followWitness } from '../witness';
import { IndoorLobby } from './IndoorLobby';
import { IndoorPlay } from './IndoorPlay';
import { IndoorResults } from './IndoorResults';
import { useKeepGame } from './KeepGame';
import { Lobby } from './Lobby';
import { Mini } from './Mini';
import { usePlan } from './Plan';
import { Play } from './Play';
import { Results } from './Results';
import { TalkNews } from './Talk';

function Game({ state }: { state: StateMsg }) {
  const { link } = useNet();
  const { gps } = useMe();
  const { game, you } = state;
  const { indoors } = game.settings;
  const running = game.phase === 'hiding' || game.phase === 'active';
  const helping = !!game.pause?.help.includes(you.id);
  // Someone set free is seen again at once, so their phone never stops saying where it is.
  const playing = you.role !== 'out' || amWaiting(state);

  useEffect(() => net.onEvent(announce), []);
  useEffect(clearNews, [running, game.phase === 'ended']);
  useEffect(followGame, []);
  useEffect(followWitness, []);
  useEffect(followBackground, []);
  useEffect(followAlarm, []);
  useEffect(followSignal, []);

  // Location: asked for in the lobby, shared only while the game is running. In a house nobody needs it, so it goes off.
  const had = useRef(false);
  useEffect(() => {
    if (game.practice) return;
    if (indoors) {
      had.current = locator.get().gps === 'ok';
      locator.stop();
    } else if (had.current) void locator.start();
    else void locator.resume();
  }, [game.practice, indoors]);
  useEffect(() => {
    if (game.practice || link !== 'open') return;
    const status = gps === 'asking' ? 'none' : gps;
    const mine = state.players.find((p) => p.id === you.id);
    if (mine && mine.gps !== status) net.send({ t: 'gps', gps: status });
  }, [gps, link, game.practice]);
  const battery = useLowBattery();
  useEffect(() => {
    if (game.practice || link !== 'open') return;
    if (state.players.some((p) => p.id === you.id && p.battery !== battery)) net.send({ t: 'battery', low: battery });
  }, [battery, link, game.practice]);
  const stops = !!useBackground().use?.restricted;
  useEffect(() => {
    if (game.practice || link !== 'open' || game.phase !== 'lobby') return;
    if (state.players.some((p) => p.id === you.id && p.stops !== stops)) net.send({ t: 'stops', on: stops });
  }, [stops, link, game.practice, game.phase]);
  const mute = useMute();
  useEffect(() => {
    if (!indoors || link !== 'open' || game.phase !== 'lobby') return;
    if (state.players.some((p) => p.id === you.id && !!p.mute !== mute)) net.send({ t: 'mute', on: mute });
  }, [mute, link, indoors, game.phase]);
  // Once when it gets low or the game starts, while the tip can still help, and once more when there is hardly any left.
  const warned = useRef(Infinity);
  useEffect(() => {
    if (!running || !playing || game.practice) return void (warned.current = Infinity);
    if (battery === null || battery > (warned.current === Infinity ? LOW_BATTERY : LOW_BATTERY / 2) || warned.current <= LOW_BATTERY / 2) return;
    // Not while the screen is telling them who they are.
    const id = setTimeout(() => {
      warned.current = battery;
      toast(`Your battery is at ${battery}%. The pocket screen uses the least.`, 'warn');
    }, 6000);
    return () => clearTimeout(id);
  }, [battery, running, playing]);
  useEffect(() => {
    if (running && game.practice && game.zone && !locator.walking) {
      const mid = zoneCenter(game.zone);
      const spot = offset(mid, 60, Math.random() * 360);
      locator.beginWalk(inPlay(game.zone, spot, 5) ? spot : stepOut(game.zone, mid, 5) ?? mid);
    }
    locator.share(running && (playing || helping) && !indoors);
  }, [running, playing, helping, indoors]);
  // The whole game, and while waiting for it to start. A phone left lying in a lobby may go to sleep after a while.
  const plan = usePlan(game);
  const waiting = game.phase === 'lobby' && !game.practice && (!plan || plan.soon);
  useEffect(() => {
    void keepAwake(running || waiting, running && !game.practice
      ? () => toast(`Your browser lets the screen go to sleep, and then ${!playing ? 'you miss what happens' : indoors ? 'your phone cannot squeak' : 'you are off the map'}. Touch it now and then.`, 'warn') : undefined);
    if (!waiting) return;
    const id = setTimeout(() => void keepAwake(false), 30 * 60_000);
    return () => clearTimeout(id);
  }, [running, waiting, game.practice]);
  // A browser stops sharing location when the phone locks. Say so, or nobody would know why they were caught.
  useEffect(() => {
    if (!running || (native && !indoors) || game.practice || you.role === 'out') return;
    let left = 0;
    const turn = () => {
      if (document.visibilityState === 'hidden') left = Date.now();
      else if (left && Date.now() - left > 15_000) toast(indoors ? 'Your phone cannot squeak while the game is in the background. Keep it open.' : 'Your location was paused while you were away. Keep this page open.', 'warn');
    };
    document.addEventListener('visibilitychange', turn);
    return () => document.removeEventListener('visibilitychange', turn);
  }, [running, game.practice, you.role, indoors]);
  useEffect(() => () => {
    locator.share(false);
    void keepAwake(false);
    clearToasts();
  }, []);

  const { keep, sheet } = useKeepGame(state);
  const side = mySide(state);
  // Before it is painted, or a dark cupboard lights up.
  const dark = indoors && running && side === 'runner';
  useLayoutEffect(() => {
    if (!dark) return;
    keepDark(true);
    return () => keepDark(false);
  }, [dark]);
  return (
    <main className={`game phase-${game.phase} role-${side} ${indoors ? 'indoors' : ''}`}>
      {indoors ? <>
        {running ? <IndoorPlay state={state} /> : game.phase === 'ended' ? <IndoorResults state={state} onKeep={keep} /> : <IndoorLobby state={state} />}
        <Mini state={state} />
      </> : <Outdoors state={state} running={running} onKeep={keep} />}
      {sheet}
      {!game.practice && <TalkNews state={state} />}
      <Band route={running && playing && !game.practice && !indoors && gps === 'ok'} />
    </main>
  );
}

/** Everything that goes with the map. In a house there is none, and it is made anew when the host goes back outside. */
function Outdoors({ state, running, onKeep }: { state: StateMsg; running: boolean; onKeep: () => void }) {
  const { game } = state;
  const { link } = useNet();
  const theme = useTheme();
  const box = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MapEngine | null>(null);
  useEffect(() => {
    const engine = new MapEngine(box.current!, theme);
    setMap(engine);
    // End-to-end tests read the camera through this.
    if (import.meta.env.DEV) (window as unknown as { __map: MapEngine }).__map = engine;
    return () => engine.destroy();
  }, []);
  useEffect(() => map?.setTheme(theme), [map, theme]);
  useEffect(() => {
    if (!running || game.practice) return;
    const look = () => {
      const zone = net.get().state?.game.zone;
      const dark = !!zone && isDark(net.now(), zoneCenter(zone));
      if (darkOutside(dark) && dark) toast('It is dark outside, so night colours are on.');
    };
    // Not while the screen is telling them who they are.
    const first = setTimeout(look, 6000), every = setInterval(look, 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [running, game.practice]);
  // The map of the zone, for places with no signal. Practice is played from one spot.
  const toKeep = game.zone && game.phase !== 'ended' && !game.practice && link === 'open' ? JSON.stringify(game.zone) : '';
  useEffect(() => (map && toKeep ? keepMap(JSON.parse(toKeep) as Zone) : undefined), [map, toKeep]);
  useEffect(() => (link === 'open' ? map?.mend() : undefined), [map, link]);
  return <>
    <div ref={box} className="map" />
    {map && (
      running ? <Play map={map} state={state} />
        : game.phase === 'ended' ? <Results map={map} state={state} onKeep={onKeep} />
        : <Lobby map={map} state={state} />
    )}
    {map && <Mini map={map} state={state} />}
  </>;
}

/** What is going on with the signal, for as long as something is. */
function Band({ route }: { route: boolean }) {
  const { link, unsent, state } = useNet();
  return link === 'lost' || unsent.length > 0 || state?.game.awaits?.length ? <Signal route={route} /> : null;
}
function Signal({ route }: { route: boolean }) {
  const snap = useNet();
  const now = useClock(1000);
  // It counts, and nobody wants to have that read out every second.
  const words = bandFor(snap, Date.now(), now, route);
  return words && <div className="offline" role="alert" aria-atomic="true" aria-live="polite">{words}</div>;
}
export default Game;

const CALLS: Record<string, string> = { ...SAYINGS.runner, ...SAYINGS.hunter };

/** The hunter has the sheet open that says the same. */
const catching = () => !!document.querySelector('.tag-sheet[open]');

/** To the runner, when it was not their own word that did it. */
const WHY: Record<Proof, string> = {
  code: '', yes: '', judge: '', phones: '. Your phones were side by side.', near: '. They were right next to you.',
};

function announce(e: GameEvent, s: StateMsg) {
  const mine = (id: string | null) => id === s.you.id;
  const name = (id: string | null) => s.players.find((p) => p.id === id)?.name ?? 'Someone';
  // The result says it all, and the last thing to happen would only cover it.
  const show = (text: string, tone?: Parameters<typeof toast>[1], still = false) => (still || s.game.phase !== 'ended') && toast(text, tone);
  const say = (text: string, tone?: Parameters<typeof toast>[1], still?: boolean) => {
    show(text, tone, still);
    notify(text);
    // Pings and the zone edge have better words of their own. See the callouts in Play.
    if (e.kind !== 'pinged' || s.you.role === 'runner') speak(text);
  };
  if (!isNews(e, s)) return;
  const { indoors, play: kind } = s.game.settings;
  switch (e.kind) {
    case 'joined':
      if (s.game.phase !== 'lobby') return;
      play('join');
      return toast(`${name(e.id)} joined`);
    case 'left':
      play('leave');
      return toast(`${e.name} left`);
    case 'late':
      return toast(`${name(e.id)} joined late`);
    case 'saved':
      return toast('This game is saved in your account.');
    case 'houseRules':
      return toast(`${name(s.game.hostId)} wrote down the house rules`);
    case 'meet':
      return toast(e.at ? `${name(s.game.hostId)} planned the game for ${dayAndTime(e.at, net.now())}` : `${name(s.game.hostId)} can start at any time now`);
    case 'host':
      return toast(mine(e.id) ? 'You are the host now' : `${name(e.id)} is the host now`);
    case 'started':
      return play('go');
    case 'released':
      play('go');
      return say(s.you.role === 'hunter' ? (kind === 'tag' ? 'Go! Tag somebody.' : 'Go! The hunt is on.')
        : kind === 'tag' ? 'Run! They are coming.' : kind === 'sardines' ? 'They are looking now.' : 'The hunters are loose!', 'hunter');
    case 'paused':
      play('alert');
      // The panel says the same to anyone looking at the screen.
      return mine(e.id) ? undefined : notify(e.help ? `${name(e.id)} needs help. The game has stopped.` : `${name(e.id)} paused the game`);
    case 'resumed':
      play('go');
      return say('The game is back on');
    case 'longer':
      play('go');
      return say(`${mine(e.id) ? 'You' : name(e.id)} added ${MORE_TIME} minutes`);
    case 'ok':
      play('back');
      return say(mine(e.id) ? 'Glad you are OK' : `${name(e.id)} is OK`);
    case 'pinged':
      // Nothing new to a referee, who sees everyone all the time.
      if (amReferee(s)) return;
      play('ping');
      // With only a compass to go by, the needle is the news.
      if (s.you.role === 'hunter' && s.game.settings.compassOnly) return;
      if (s.game.settings.questions) return say(e.decoy ? 'Pinged! Your decoy answers for you.' : s.you.role === 'runner' ? 'Pinged! Hunters can ask about where you are now.' : s.you.role === 'hunter' ? 'New ping. Ask two things about it.' : 'New ping');
      return say(e.decoy ? 'Pinged! Hunters see you at your decoy.' : s.you.role === 'runner' ? 'Pinged! Hunters just got your position.' : 'New positions are in');
    case 'found':
      if (amReferee(s)) return;
      play('ping');
      return say(mine(e.id) ? 'Pinged! You had no signal the last time, so it was now.' : `${name(e.id)} has signal again, so here is their ping`);
    case 'ghosted':
      play('slip');
      if (indoors) return show(mine(e.id) ? 'Your phone kept quiet' : 'One phone kept quiet', 'runner');
      return say(mine(e.id) ? 'You slipped that ping' : `${name(e.id)} slipped that ping`, 'runner');
    case 'scan':
      play('scan');
      return show(indoors ? `${mine(e.id) ? 'You' : name(e.id)} made the phones squeak` : mine(e.id) ? 'Scan sent' : `${name(e.id)} used a scan`, 'hunter');
    case 'clue':
      if (amReferee(s)) return;
      play('said');
      return say(clueWords(e.clue, mine(e.clue.by) ? 'you' : name(e.clue.by), name), 'hunter');
    case 'asked':
      play('said');
      return say(askedWords(e, name(e.id)), e.decoy ? 'runner' : 'hunter');
    case 'dropped':
      play('drop');
      return say('A supply drop has landed. First one there gets it.', 'warn');
    case 'surprise': {
      // Whoever hides has their phone show it, and nobody needs to hear more of it than of a ping.
      play(e.what === 'lights' ? 'ping' : e.what === 'gift' ? 'power' : 'slip');
      return say(surpriseNews(e.what, amReferee(s) ? 'out' : s.you.role), 'warn');
    }
    case 'fogged':
      play('slip');
      return say('The fog has cleared. That ping found nobody.');
    case 'looted':
      if (e.id && e.what) {
        play(mine(e.id) ? 'back' : 'tap');
        return show(`${mine(e.id) ? 'You' : name(e.id)} picked up ${PRIZE[e.what]}`, mine(e.id) ? 'warn' : 'plain');
      }
      return say(e.side === 'runners' ? 'A runner took the supply drop' : 'A hunter took the supply drop', e.side === 'runners' ? 'runner' : 'hunter');
    case 'taken': {
      const go = e.left ? `${e.left} to go.` : 'That was the last one.';
      if (s.you.role === 'runner') {
        play('power');
        return say(`${mine(e.id) ? 'You' : e.id ? name(e.id) : s.game.teams ? 'Another team' : 'Your side'} took an objective. ${go}`, 'runner');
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
      return e.stage > 1 ? show('The next zone is on the map') : undefined;
    case 'closing':
      play('back');
      return say('The zone is closing', 'warn');
    case 'outside':
      // See alarm.ts.
      return;
    case 'back':
      play('back');
      return show('Back in play');
    case 'lingering':
      // They may be hiding with a hunter close by, so nothing is said out loud.
      play('back');
      return notify('Move on. If you stay here, hunters will see you live.');
    case 'movedOn':
      play('back');
      return show('Hunters no longer see you live', 'runner');
    case 'exposed':
      if (mine(e.id)) {
        const text = `Hunters can see you live until you ${e.lingers ? 'move on' : e.off ? 'get out' : 'get back in'}`;
        if (e.lingers) play('alert');
        // The alarm at the top says the same, unless there is something open on top of it.
        if (document.querySelector('dialog[open]')) return say(text, 'warn');
        notify(text);
        return speak(text);
      }
      play('alert');
      return say(`${name(e.id)} ${e.lingers ? 'stayed in one place for too long' : e.off ? 'went somewhere off limits' : 'is outside the zone'}. You can see them live.`, 'warn');
    case 'freeing':
      // A hunter may be standing right beside them, so nothing is said out loud on their phone.
      if (mine(e.id)) return nudge();
      return mine(e.by) ? undefined : show(`${name(e.by)} is setting ${name(e.id)} free`, 'runner');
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
    case 'claimed': {
      play('alert');
      // The question comes up by itself. This is for a phone in a pocket.
      const text = `${name(e.by)} says they ${kind === 'tag' ? 'tagged' : kind === 'sardines' ? 'found' : 'caught'} you`;
      notify(`${text}. Open the game to answer.`);
      return speak(text);
    }
    case 'unsure':
      if (mine(e.judge)) {
        play('alert');
        notify(`Was ${name(e.id)} caught? You decide.`);
        return speak(`Was ${name(e.id)} caught? You decide.`);
      }
      play('said');
      if (mine(e.by) && catching()) return;
      return say(mine(e.id) ? `${name(e.judge)} decides if you were caught` : `${name(e.id)} does not agree. ${name(e.judge)} decides.`, 'warn');
    case 'cleared':
      play('back');
      if (mine(e.by) && catching()) return;
      return say(mine(e.id) ? 'That catch does not count. You are still in.' : `That one does not count. ${name(e.id)} is still in.`, 'plain');
    case 'grabbed': {
      play('alert');
      const text = `${name(e.by)} is right next to you. Get away!`;
      notify(text);
      return speak(text);
    }
    case 'caught': {
      play(mine(e.by) ? 'gotcha' : 'caught');
      const who = mine(e.id) ? 'You were' : `${name(e.id)}${e.vip ? ', the VIP,' : ''} was`;
      const caught = s.players.find((p) => p.id === e.id);
      if (e.how === 'left') return;
      if (e.how === 'zone') return say(`${who} knocked out by the zone`, 'hunter');
      // Nobody was caught, so without this nobody would know why it is over.
      if (e.how === 'host') return say(`${who} ${SIDES[caught?.role ?? 'out']}`, undefined, true);
      return say(`${who} ${kind === 'freeze' ? 'frozen' : 'caught'}${e.by ? ` by ${mine(e.by) ? 'you' : name(e.by)}` : ''}${e.waiting && s.you.role === 'runner' && caught && withMe(s, caught) ? '. You can set them free.' : ''}${mine(e.id) && e.proof ? WHY[e.proof] : ''}${e.vip === false && s.you.role === 'hunter' ? '. Not the VIP.' : ''}`, 'hunter');
    }
    // See IndoorPlay. This is for a phone that somebody looks at and does not hear.
    case 'squeak':
    // The list of players shows whose turn it is.
    case 'try':
      return;
    case 'it':
      play(mine(e.by) ? 'gotcha' : mine(e.id) ? 'caught' : 'said');
      if (!e.by) return say(mine(e.id) ? 'You are it now' : `${name(e.id)} is it now`, 'hunter');
      return say(mine(e.id) ? `${name(e.by)} tagged you. You are it!` : `${mine(e.by) ? 'You' : name(e.by)} tagged ${name(e.id)}${mine(e.by) ? '. Get away!' : ''}`, mine(e.by) ? 'runner' : 'hunter');
    case 'spotted': {
      play(mine(e.id) ? 'gotcha' : 'said');
      if (mine(e.id)) return say('You found them. Squeeze in and keep quiet!', 'runner');
      const text = `${name(e.id)} found ${s.you.role === 'runner' ? 'you' : 'them'}. ${e.left === 1 && s.you.role === 'hunter' ? 'You are the last one looking!' : `${e.left} still looking.`}`;
      // Somebody who is still looking may be at the door.
      return s.you.role === 'runner' ? show(text, 'runner') : say(text, 'warn');
    }
    case 'swapped': {
      play(mine(e.hunter) || mine(e.runner) ? 'alert' : 'said');
      const why = `Nobody was ${kind === 'tag' ? 'tagged' : 'caught'}`;
      // Your new side also comes up across the screen.
      if (mine(e.hunter) || mine(e.runner)) {
        const text = `${why}, so you changed places with ${name(mine(e.hunter) ? e.runner : e.hunter)}`;
        notify(text);
        return speak(text);
      }
      return say(`${why}, so ${name(e.hunter)} and ${name(e.runner)} changed places`, 'warn');
    }
    case 'sides': {
      const team = s.game.teams?.list[e.team];
      play('alert');
      return team && say(`Nobody was caught. ${team.name} hunts now.`, 'warn');
    }
    case 'vip': {
      // Not out loud, where a hunter could hear it.
      play('alert');
      const text = mine(e.id) ? 'You are the VIP now. Do not get caught.' : `${name(e.id)} is the VIP now`;
      notify(text);
      return show(text, 'warn');
    }
    case 'wiped': {
      const team = s.game.teams?.list[e.team];
      const left = new Set(s.players.filter((p) => p.role === 'runner' && p.team !== e.team).map((p) => p.team)).size;
      if (!team) return;
      return say(`${team.name}: all caught. ${left} team${left === 1 ? '' : 's'} left.`, 'warn');
    }
    case 'ended': {
      const me = s.players.find((p) => p.id === s.you.id);
      play((me && wonBy(s.game, me)) || amReferee(s) ? 'win' : 'lose');
      const line = s.game.teams ? ` ${standingLine(standings(s))}.` : '';
      const text = s.game.winners ? `${kind === 'tag' && s.game.endedAt >= s.game.endsAt ? 'Time is up. ' : ''}${headline({ ...s.game, play: kind, players: s.players })}.`
        : line.length > 2 ? `${e.winner === 'runners' ? 'Runners win!' : 'Hunters win!'}${line}` : endCall(s.game, s.players);
      notify(text);
      return speak(text, true);
    }
  }
}
