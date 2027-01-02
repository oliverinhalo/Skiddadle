import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { LINGER_RANGE, NOISES, TRY_EVERY, type Noise, type Pin, type PublicPlayer, type StateMsg, isReferee } from '../../shared/protocol';
import { type LatLng } from '../../shared/geo';
import { PRESETS, RANGES, type Settings, huntersAmong, infectionOn, mayTeam, objectivesFor, rescueOn, vipOn } from '../../shared/settings';
import { SITE_NAME } from '../../shared/vars';
import { ideaOf } from '../../shared/ideas';
import { type Zone, finalRadius, inPlay, lastCircle } from '../../shared/zone';
import { useBack } from '../back';
import { listed } from '../listed';
import { locator, useMe } from '../location';
import type { MapEngine } from '../map/engine';
import { net } from '../net';
import { isIOS, joinLink, native, shareGame, store } from '../platform';
import { endWords, metres, minutes, onFoot, seconds, wide } from '../ui/format';
import { useSettings } from '../ui/held';
import { Icon } from '../ui/icons';
import { amReferee } from '../referee';
import { roughly } from '../roughly';
import { play } from '../fx';
import { dayAndTime, fullDay } from '../plans';
import { SOUNDS_LIKE, noiseOf, sideName } from '../indoors';
import { Colours, Fold, IconButton, QrCode, Segmented, Sheet, Stepper, TallCard, Toggle, arrive, loadQr, toast, useClearance } from '../ui/kit';
import { surpriseRule } from '../surprise';
import { yourGameOf } from '../yourGames';
import { lastGame, offWords, rememberGame, zoneWidth } from '../zones';
import { BackgroundCard, BackgroundLine } from './Background';
import { NameForm } from './Home';
import { PickHost, heirs } from './Host';
import { HouseRules, WriteHouseRules } from './HouseRules';
import { Ideas } from './Ideas';
import { COMPASS_ONLY, Modes, PATCHY, QUESTIONS, VIP, mustReach } from './objectives';
import { DarkLine } from './DarkLine';
import { SaveMap } from './SaveMap';
import { Returned } from './Latecomer';
import { SoundCard } from './Sound';
import { TalkLine } from './Talk';
import { PassSheet } from './PassSheet';
import { PlanButton, PlanLine, usePlan } from './Plan';
import { PickReferee, refereeLine } from './Referee';
import { PickTeam, TeamGroups } from './Teams';
import { SwapStepper, Where, whenSwaps } from './Where';
import { WitnessLine } from './Witness';
import { ZoneEditor } from './ZoneEditor';

const RESCUE = 'Caught runners wait where they are. A friend sets them free by standing next to them for 10 seconds.';
const onceCaught = (s: Settings) => (infectionOn(s) ? 'Caught runners become hunters.' : rescueOn(s) ? RESCUE : 'Caught runners sit out.');
const whoSees = (s: Settings) => {
  if (s.compassOnly || s.questions) return s.huntersLive ? 'Runners see the hunters live.' : 'Runners get pings of the hunters.';
  return s.huntersLive ? 'A ping shows hunters where every runner is. Runners see the hunters live.' : 'A ping shows both sides where the other one is.';
};
const DURATIONS = [5, 10, 15, 20, 30, 45, 60, 75, 90, 120, 150, 180];
const PINGS = [10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 420, 600, 900, 1200, 1800];
export const HEAD_STARTS = [0, 15, 30, 45, 60, 90, 120, 180, 300, 420, 600, 900];
const LINGERS = [0, 1, 2, 3, 5, 7, 10, 15, 20, 30];
const GRACES = [5, 10, 15, 20, 30, 45, 60, 90, 120];
const SIZES = [5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80];
export const upTo = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** How wide the last circle will be: the same sum as the game does, before anything is random. */
const finalWide = (z: Zone, pct: number) => wide(2 * finalRadius(z, pct));
const across = (z: Zone) => wide(zoneWidth(z));

export function Lobby({ map, state }: { map: MapEngine; state: StateMsg }) {
  const { game, you, players } = state;
  const { gps, me, quiet } = useMe();
  const panel = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const [start, setStart] = useState<LatLng | null>(null);
  const host = players.find((p) => p.id === game.hostId);
  // Looked up again after drawing, where its zone can be renamed or removed.
  const last = useMemo(lastGame, [editing]);
  const plan = usePlan(game);
  /** Days ahead, nobody has to be there yet, or to have anything turned on. */
  const ahead = !!plan && !plan.soon;

  // Open the map somewhere useful before there is a zone or a GPS fix.
  useEffect(() => {
    let live = true;
    if (!game.zone) {
      void roughly().then((at) => {
        if (!live) return;
        const near = locator.get().me ?? at;
        if (near) {
          setStart(near);
          map.goTo(near, 14.5, { instant: true });
        }
        // Practice should be one tap from playing.
        if (game.practice && you.host) {
          net.send({ t: 'zone', zone: { type: 'circle', center: near ?? map.center, radius: 260 } });
        }
      });
    }
    return () => {
      live = false;
    };
  }, []);
  const located = !!me;
  useEffect(() => {
    if (me && !game.zone && !editing) map.goTo(me, 15);
  }, [located]);

  const zoneKey = JSON.stringify(game.zone);
  useEffect(() => {
    if (editing) return;
    map.setZone(game.zone);
    map.setCorners([], () => {});
    map.setTrails([]);
    map.fitZone();
  }, [map, zoneKey, editing]);
  // The last circle, drawn to size, so choosing a final size is something you can see.
  const { shrinks, finalPct } = game.settings;
  useEffect(() => {
    if (editing) return;
    const last = game.zone && shrinks ? lastCircle(game.zone, finalPct) : null;
    map.setGhost(last, last ? endWords(game.zone!, last) : '');
  }, [map, zoneKey, editing, shrinks, finalPct]);
  useEffect(() => () => map.setGhost(null), [map]);
  useEffect(() => {
    map.setPips(me && !game.practice ? [{ id: 'me', kind: 'me', side: 'runner', ...me }] : []);
  }, [map, me, game.practice]);

  if (editing) {
    return (
      <ZoneEditor map={map} zone={game.zone} near={me ?? start} finalPct={shrinks ? finalPct : null} wander={game.settings.wander}
        onCancel={() => setEditing(false)}
        onSave={(zone) => {
          // It would only go out later, and until then there would be no zone to see.
          if (net.get().link !== 'open' || !net.send({ t: 'zone', zone })) {
            toast('No signal. Keep this screen open and try again.', 'warn');
            return;
          }
          setEditing(false);
        }} />
    );
  }

  const referee = amReferee(state);
  const missing = players.filter((p) => p.absent);
  const playing = players.filter((p) => !isReferee(p, game.phase) && !p.absent);
  const waiting = playing.filter((p) => !p.bot && p.gps !== 'ok');
  const stopping = playing.filter((p) => p.stops);
  const empty = playing.filter((p) => p.battery !== null);
  const { teams } = game;
  const hunting = teams && playing.filter((p) => p.team === teams.hunting).length;
  const blocker =
    !game.zone ? 'Finding a place to play.'
      : playing.length < 2 ? `You need at least 2 players${playing.length + missing.length < players.length ? ' besides the referee' : ''}.`
      : teams ? (!hunting ? `Nobody is in ${teams.list[teams.hunting].name}. Pick another team to hunt.`
        : hunting === playing.length ? `Everyone is in ${teams.list[teams.hunting].name}. Someone has to run.` : null)
      : !playing.some((p) => p.pin !== 'runner') ? 'Someone has to hunt.'
      : !playing.some((p) => p.pin !== 'hunter') ? 'Someone has to run.'
      : null;

  return (
    <>
      <WayOut state={state} />
      {you.host && <PassSheet />}
      <LobbyPanel map={map} panel={panel}>
        <LobbyHead state={state} />

        <PlanLine state={state} />
        {!game.practice && !referee && gps !== 'ok' && (!ahead || (you.host && !game.zone)) && (!quiet || gps === 'denied') && <LocationCard gps={gps} />}
        {!referee && !ahead && <BackgroundCard state={state} />}
        {!ahead && <SoundCard state={state} wrong />}
        {you.host && !game.practice && <Where settings={game.settings} />}

        {you.host ? (
          <section className="zone-cards">
            {game.zone && (
              <button type="button" className="zone-card the-zone" onClick={() => setEditing(true)}>
                <Icon name="pin" />
                <span>
                  <b>Zone set, {across(game.zone)} wide</b>
                  <small>{[`${minutes(onFoot(zoneWidth(game.zone)))} to walk across${onFoot(zoneWidth(game.zone)) > game.settings.duration ? ', longer than the game' : ''}`, game.settings.shrinks > 0 && `shrinks to ${finalWide(game.zone, game.settings.finalPct)}${game.zone.end ? ' where you chose' : ''}`, offWords(game.zone)].filter(Boolean).join(', ')}</small>
                </span>
                <Icon name="chevron" turn={-90} />
              </button>
            )}
            {game.zone && !game.practice && <><DarkLine settings={game.settings} zone={game.zone} meetAt={game.meetAt} /><SaveMap map={map} zone={game.zone} /></>}
            {last && !game.zone && !game.practice && (
              <button type="button" className="zone-card" onClick={() => {
                net.send({ t: 'settings', patch: last.settings });
                net.send({ t: 'zone', zone: last.zone });
              }}>
                <Icon name="undo" />
                <span>
                  <b>Same as last time</b>
                  <small>{last.name ?? `${across(last.zone)} wide`}, {minutes(last.settings.duration)}{last.settings.hunters ? `, ${last.settings.hunters} hunter${last.settings.hunters === 1 ? '' : 's'}` : ''}</small>
                </span>
                <Icon name="chevron" turn={-90} />
              </button>
            )}
          </section>
        ) : (
          <>
            {!ahead && <p className="waiting-line">Waiting for {host?.name ?? 'the host'} to start.</p>}
            <HouseRules state={state} />
            <section className="zone-cards">{game.zone && <><DarkLine settings={game.settings} zone={game.zone} meetAt={game.meetAt} /><SaveMap map={map} zone={game.zone} /></>}</section>
          </>
        )}

        <Returned state={state} />
        <Players state={state} />
        <TalkLine state={state} />
        {you.host ? <Rules state={state} pins={playing.map((p) => p.pin)} hunting={hunting} talk={!game.practice} />
          : <RulesSummary s={game.settings} zone={game.zone} referee={refereeLine(state)} hunters={hunting ?? huntersAmong(game.settings, playing.map((p) => p.pin))} />}

        <YourPhone state={state} />

        {/* Days ahead there is no button that starts it, so that nobody does by accident. */}
        {you.host && !(ahead && game.zone) && (
          <footer className="start-bar">
            <p>{!game.zone ? 'First, mark where everyone can play.' : blocker ?? (missing.length ? notHere(missing)
              : !game.practice && waiting.length
              ? waiting.length > 3 ? `${waiting.length} players need to turn on location.`
                : waiting.length > 1 ? `${listed(waiting.map((p, i) => (p.id !== you.id ? p.name : i ? 'you' : 'You')))} need to turn on location.`
                : waiting[0].id === you.id ? 'You need to turn on location.' : `${waiting[0].name} needs to turn on location.`
              : me && !game.practice && !referee && !inPlay(game.zone, me) ? 'You are outside the zone.'
              : stopping.length > 1 ? `${stopping.length} phones have background use turned off.`
              : stopping.length ? `${stopping[0].id === you.id ? 'Your' : `${stopping[0].name}’s`} phone has background use turned off.`
              : empty.length > 1 ? `${empty.length} phones have little battery left.`
              : empty.length ? `${empty[0].id === you.id ? 'Your' : `${empty[0].name}’s`} battery is at ${empty[0].battery}%.`
              : 'Everyone is ready.')}</p>
            <div className="start-ways">
              {game.zone || game.practice ? (
                <button type="button" className="slab go" disabled={!!blocker} onClick={() => {
                  if (!game.practice && game.zone) rememberGame(game.zone, game.settings);
                  net.send({ t: 'start' });
                }}>
                  Start the game
                </button>
              ) : (
                <button type="button" className="slab course" onClick={() => setEditing(true)}>
                  Draw the zone
                </button>
              )}
              {!game.practice && !plan && <PlanButton />}
            </div>
          </footer>
        )}
      </LobbyPanel>
    </>
  );
}

export const notHere = (missing: PublicPlayer[]) =>
  `${missing.length > 1 ? `${missing.length} players are` : `${missing[0].name} is`} not here yet. You can start without them.`;

/** The button at the top, which asks first. */
export function WayOut({ state: { game, you, players } }: { state: StateMsg }) {
  const [leaving, setLeaving] = useState(false);
  const plan = usePlan(game);
  const hands = you.host && players.some((p) => !p.bot && p.id !== you.id);
  useBack(() => setLeaving(true));
  return <>
    <div className="corner">
      <IconButton icon="back" label="Leave game" className="float" onClick={() => setLeaving(true)} />
    </div>
    {leaving && (
      <Sheet title="Leave this game?" onClose={() => setLeaving(false)}>
        {plan && <>
          <p className="aside">It is {dayAndTime(plan.at, plan.now)}. Until then, you can find it on the first screen.</p>
          <button type="button" className="slab go" onClick={() => net.visit(null)}>Close it for now</button>
        </>}
        {(hands || !plan) && <p className="aside">{hands ? `${plan ? 'If you leave for good, someone' : 'Someone'} else will become the host.` : 'You can come back with the same code.'}</p>}
        <button type="button" className={`slab ${plan ? '' : 'danger'}`} onClick={() => net.leave()}>{plan ? 'Leave for good' : 'Leave game'}</button>
      </Sheet>
    )}
  </>;
}

/** The code, big enough to read across a table, and the ways to send it round. */
export function LobbyHead({ state: { game } }: { state: StateMsg }) {
  const [qr, setQr] = useState(false);
  useEffect(() => void loadQr().catch(() => {}), []);
  if (game.practice) return <header><h1 className="practice-title" ref={arrive} tabIndex={-1}>Practice game</h1></header>;
  return <>
    <header className="lobby-head">
      <h1 className="unseen" ref={arrive} tabIndex={-1}>Game {game.code}</h1>
      <button type="button" className="big-code" aria-label={`${game.code}, show the QR code. Spelled ${[...game.code].join(' ')}.`} onClick={() => setQr(true)}>
        {[...game.code].map((c, i) => <span key={i} style={{ '--i': i } as React.CSSProperties}>{c}</span>)}
        <Icon name="qr" />
      </button>
      <button type="button" className="button" onClick={async () => {
        const how = await shareGame(game.code, game.meetAt > net.now() ? fullDay(game.meetAt) : undefined);
        if (how === 'copied') toast('Link copied. Paste it in your group chat.');
        if (how === 'failed') toast(`Tell everyone the code: ${game.code}`);
      }}><Icon name="share" /> Invite</button>
    </header>
    {qr && (
      <Sheet title="Scan to join" onClose={() => setQr(false)} className="qr-sheet">
        <QrCode text={joinLink(game.code)} />
        <p className="qr-code-text">{game.code}</p>
        <p className="aside">Point any phone camera at this. It opens the app, or the browser on a phone without it.</p>
      </Sheet>
    )}
  </>;
}

/** Everybody hears who it is once each has their own. Picking one plays it. */
function YourNoise({ mine }: { mine: Noise }) {
  const [picked, setPicked] = useState<Noise | null>(null);
  useEffect(() => setPicked(null), [mine]);
  const noise = picked ?? mine;
  useEffect(() => {
    // As it was the last time.
    const kept = store.get<Noise | null>('noise', null);
    if (kept && kept !== mine && NOISES.includes(kept)) net.send({ t: 'noise', noise: kept });
  }, []);
  return (
    <div className="row stack">
      <span className="row-label">Your noise<small>How your phone gives you away. Everyone can see whose is whose.</small></span>
      <div className="presets noises" role="group" aria-label="Your noise">
        {NOISES.map((it) => (
          <button key={it} type="button" aria-pressed={it === noise} onClick={() => {
            play(it);
            if (it === noise) return;
            store.set('noise', it);
            setPicked(it);
            net.send({ t: 'noise', noise: it });
          }}>{SOUNDS_LIKE[it].name}</button>
        ))}
      </div>
    </div>
  );
}

/** Every phone is heard in turn, so that the host finds the one that is turned down. Says whose turn it is. */
function useTrying(): string | null {
  const [whose, setWhose] = useState<string | null>(null);
  useEffect(() => {
    let timers: ReturnType<typeof setTimeout>[] = [];
    const clear = () => timers.forEach(clearTimeout);
    const stop = net.onEvent((e, { you }) => {
      if (e.kind !== 'try') return;
      clear();
      timers = [...e.order, null].map((id, i) => setTimeout(() => {
        setWhose(id);
        const { state } = net.get();
        if (id && id === you.id) play(noiseOf(state?.players.find((p) => p.id === id)));
        if (!id && state?.you.host) toast('Did you hear them all? Turn up any that you did not.');
      }, i * TRY_EVERY));
    });
    return () => {
      stop();
      clear();
    };
  }, []);
  return whose;
}

/** Whoever came late gets to choose too, for as long as they have no side. */
export function SaveToggle({ state: { game, you, players } }: { state: StateMsg }) {
  const { indoors } = game.settings;
  const people = players.filter((p) => !p.bot);
  const late = game.phase !== 'lobby';
  if (game.practice) return null;
  return (
    <Toggle label={indoors ? 'Save this game' : 'Save full replay'} hint={`${late ? '' : `Goes in the accounts of players who keep this on, ${people.filter((p) => p.archiveConsent !== false).length} of ${people.length} here. `}If you turn it off you appear as Anonymous${indoors ? '' : ', without your route'}.`}
      value={people.find((p) => p.id === you.id)?.archiveConsent !== false}
      onChange={(on) => net.send({ t: 'archive', on })} />
  );
}

/** What each person settles for themselves before a game. */
export function YourPhone({ state }: { state: StateMsg }) {
  const { game, you, players } = state;
  const { indoors } = game.settings;
  return (
    <section>
      <h2>Your phone</h2>
      <SoundCard state={state} />
      <WitnessLine state={state} />
      {indoors && !amReferee(state) && <YourNoise mine={players.find((p) => p.id === you.id)?.noise ?? NOISES[0]} />}
      {!indoors && <BackgroundLine state={state} />}
      <SaveToggle state={state} />
      <Colours />
    </section>
  );
}

function LobbyPanel({ map, panel, children }: {
  map: MapEngine; panel: React.RefObject<HTMLDivElement | null>; children: React.ReactNode;
}) {
  useClearance(map, panel, 12, () => map.fitZone({ instant: true }));
  return <TallCard className="lobby" leaf={panel}>{children}</TallCard>;
}

function LocationCard({ gps }: { gps: string }) {
  if (gps === 'denied') {
    return (
      <div className="location-card denied" role="alert">
        <b>Location is blocked</b>
        <p>
          {native ? `Allow location for ${SITE_NAME} in your phone settings, then come back.`
            : isIOS ? 'Open Settings, then Apps, Safari, Location, and choose Allow. Then reload this page.'
            : 'Tap the icon next to the address bar, allow location, then reload this page.'}
        </p>
        {native && <button type="button" className="button" onClick={() => locator.openSettings()}>Open settings</button>}
      </div>
    );
  }
  return (
    <div className="location-card">
      <b>Turn on your location</b>
      <p>It is shared only while the game is running.{native ? '' : ' Keep this page open with the screen on.'}</p>
      <button type="button" className="button primary" disabled={gps === 'asking'} onClick={() => locator.start()}>
        {gps === 'asking' ? 'Finding you' : 'Turn on location'}
      </button>
    </div>
  );
}

/** With more players than this, the list only begins. The rules are under it, and would be a long way down. */
const MANY = 12;

const pinName = (s: Settings, pin: Pin) => (pin === 'auto' ? 'Random' : pin === 'referee' ? 'Referee' : sideName(s, pin));
const NEXT_PIN: Record<Pin, Pin> = { auto: 'hunter', hunter: 'runner', runner: 'auto', referee: 'auto' };

export function Players({ state }: { state: StateMsg }) {
  const { game, you, players } = state;
  const bots = players.filter((p) => p.bot).length;
  const [removing, setRemoving] = useState<PublicPlayer | null>(null);
  const [handing, setHanding] = useState(false);
  const [naming, setNaming] = useState(false);
  const [tidying, setTidying] = useState(false);
  const [moving, setMoving] = useState<PublicPlayer | null>(null);
  const [picking, setPicking] = useState(false);
  const [all, setAll] = useState(false);
  const head = useRef<HTMLDivElement>(null);
  const long = players.length > MANY;
  const referees = players.filter((p) => p.pin === 'referee');
  const plan = usePlan(game);
  const ahead = !!plan && !plan.soon;
  const [s, set] = useSettings(game.settings);
  const { teams } = game;
  const { indoors } = s;
  const trying = useTrying();
  const called = (pin: Pin) => pinName(s, pin);
  const move = (p: PublicPlayer) => (teams?.list.length === 2 ? net.send({ t: 'team', id: p.id, team: 1 - p.team! }) : setMoving(p));
  /** Nobody changes places in it, so that a tap never lands on somebody else. */
  const shown = (list: PublicPlayer[]) => (!long || all ? list : list.filter((p, i) => i < (teams ? 3 : 8) || p.id === you.id));
  const row = (p: PublicPlayer) => {
          // Only what is out of the ordinary, so that a problem stands out.
          const notes = [
            p.id === game.hostId && !game.practice && 'Host',
            p.bot ? 'Bot' : ahead ? null : p.absent ? 'Not here yet' : !p.online ? 'Offline' : !game.practice && !indoors && p.pin !== 'referee' && p.gps !== 'ok' && (p.gps === 'denied' ? 'Location blocked' : 'Location off'),
            !indoors && p.stops && p.pin !== 'referee' && 'Background use off',
            indoors && p.mute && p.pin !== 'referee' && 'Sound off',
            p.battery !== null && `Battery ${p.battery}%`,
            game.rounds > 0 && !game.practice && (p.points > 0 || p.pin !== 'referee') && `${p.points} point${p.points === 1 ? '' : 's'}`,
          ].filter(Boolean);
          const about = trying === p.id ? <small className="loud">{SOUNDS_LIKE[noiseOf(p)].loud}</small> : notes.length > 0 && <small>{notes.join(', ')}</small>;
          return (
          <li key={p.id} className={`${p.online || ahead ? '' : 'away'} ${trying === p.id ? 'trying' : ''}`}>
            <i className={`mark ${!teams || p.pin === 'referee' ? p.pin : p.team === teams.hunting ? 'hunter' : 'runner'}`} />
            <span className="who">
              {p.id === you.id
                ? <button type="button" className="edit" aria-label={`${p.name}, you. Change your name.`} onClick={() => setNaming(true)}><b>{p.name} (you)</b>{about}</button>
                : <><b>{p.name}</b>{about}</>}
            </span>
            {tidying && !p.bot && p.id !== you.id ? (
              <IconButton icon="close" label={`Remove ${p.name}`} className="small" onClick={() => setRemoving(p)} />
            ) : teams && p.pin !== 'referee' ? (you.host || p.id === you.id) && (
              <button type="button" className="pin" aria-label={p.id === you.id ? 'Switch to another team' : `Move ${p.name} to another team`} onClick={() => move(p)}>
                {p.id === you.id ? 'Switch' : 'Move'}
              </button>
            ) : you.host ? (
              <button type="button" className={`pin pin-${p.pin}`} aria-label={`${p.name} plays as ${called(p.pin)}. Change.`}
                onClick={() => net.send({ t: 'pin', id: p.id, pin: NEXT_PIN[p.pin] })}>
                {called(p.pin)}
              </button>
            ) : p.pin !== 'auto' && <span className={`pin pin-${p.pin}`}>{called(p.pin)}</span>}
          </li>
          );
  };
  return (
    <section>
      <div ref={head} className="players-head">
        <h2>Players <span className="count">{players.length - referees.length}</span></h2>
        {you.host && mayTeam(s) && <button type="button" className="text-button" onClick={() => set({ teams: s.teams ? 0 : 2 })}>{s.teams ? 'No teams' : 'Make teams'}</button>}
      </div>
      {you.host && game.rounds > 0 && !teams && <p className="hint">Random picks whoever has hunted least.</p>}
      {teams ? <>
        {you.host && <Stepper label="Teams" value={s.teams} shown={String(s.teams)} steps={upTo(2, RANGES.teams[1])} onChange={(teams) => set({ teams })} />}
        <TeamGroups state={state} row={row} shown={shown} />
        {referees.length > 0 && <ul className="players">{referees.map(row)}</ul>}
      </> : <ul className="players">{shown(players).map(row)}</ul>}
      <div className="player-tools">
        {long && (
          <button type="button" className="text-button more" aria-expanded={all} onClick={() => {
            flushSync(() => setAll(!all));
            // This button has just gone up with the end of the list.
            if (all) head.current!.scrollIntoView({ block: 'nearest' });
          }}>{all ? 'Show fewer' : 'Show everyone'} <Icon name="chevron" size={18} turn={all ? 180 : 0} /></button>
        )}
        {you.host && teams && players.length - referees.length > 2 && <button type="button" className="text-button more" onClick={() => net.send({ t: 'shuffle' })}>Shuffle the teams</button>}
        {you.host && indoors && players.length > 1 && <button type="button" className="text-button more" disabled={!!trying} onClick={() => { setAll(true); net.send({ t: 'try' }); }}>Try every phone</button>}
        {you.host && !game.practice && <button type="button" className="text-button more" onClick={() => setPicking(true)}>{referees.length ? 'Change the referee' : 'Add a referee'}</button>}
        {you.host && heirs(state).length > 0 && <button type="button" className="text-button more" onClick={() => setHanding(true)}>Change the host</button>}
        {you.host && players.some((p) => !p.bot && p.id !== you.id) && (
          <button type="button" className="text-button more" aria-pressed={tidying} onClick={() => { setAll(true); setTidying(!tidying); }}>{tidying ? 'Done' : 'Remove someone'}</button>
        )}
      </div>
      {picking && <PickReferee state={state} onClose={() => setPicking(false)} />}
      {handing && you.host && <PickHost state={state} onClose={() => setHanding(false)} />}
      {moving && <PickTeam state={state} player={moving} onClose={() => setMoving(null)} />}
      {you.host && game.practice && (
        <Stepper label="Bots" value={bots} shown={String(bots)} steps={upTo(1, 8)} onChange={(n) => net.send({ t: 'bots', n })} />
      )}
      {naming && (
        <Sheet title="Change your name" onClose={() => setNaming(false)}>
          <NameForm action="Save" onDone={(name) => { net.send({ t: 'name', name }); setNaming(false); }} />
        </Sheet>
      )}
      {removing && (
        <Sheet title={`Remove ${removing.name}?`} onClose={() => setRemoving(null)}>
          <button type="button" className="slab danger" onClick={() => {
            net.send({ t: 'kick', id: removing.id });
            setRemoving(null);
          }}>Remove from game</button>
        </Sheet>
      )}
    </section>
  );
}

/** With the name of the game, if it is one of the ideas or one that this phone saved. */
function RulesTitle({ s }: { s: Settings }) {
  const name = (yourGameOf(s) ?? ideaOf(s))?.name;
  return <h2>Rules{name && <> <span className="count">{name}</span></>}</h2>;
}

function Rules({ state, pins, hunting, talk }: { state: StateMsg; pins: string[]; hunting: number | null; talk: boolean }) {
  const { settings, zone } = state.game;
  const [s, set] = useSettings(settings);
  const [more, setMore] = useState(false);
  const goals = objectivesFor(s);
  const hunt = hunting ?? huntersAmong(s, pins);
  const hunters = `${hunt} hunter${hunt === 1 ? '' : 's'}`;
  const active = PRESETS.find((p) => Object.entries(p.settings).every(([k, v]) => s[k as keyof Settings] === v));
  return (
    <section>
      <div className="rules-head">
        <RulesTitle s={s} />
        <Ideas s={s} set={set} />
      </div>
      <div className="presets">
        {PRESETS.map((p) => (
          <button key={p.id} type="button" aria-pressed={p === active} onClick={() => set(p.settings)}>
            <b>{p.name}</b><em>{p.settings.duration}</em><small>minutes</small>
          </button>
        ))}
      </div>
      <Modes s={s} set={set} />
      <p className="aside now">
        {hunters}, ping every {seconds(s.pingEvery)}{active ? '' : `, ${minutes(s.duration)}`}.
        {goals > 0 && ` ${mustReach(goals)}`}{s.compassOnly && ` ${COMPASS_ONLY}`}{s.questions && ` ${QUESTIONS}`}{vipOn(s) && ` ${VIP}`} {onceCaught(s)}{s.patchy && ` ${PATCHY}`}
      </p>
      <div className="rule-tools">
        <button type="button" className="text-button more" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? 'Fewer rules' : 'More rules'} <Icon name="chevron" size={18} turn={more ? 180 : 0} />
        </button>
        <WriteHouseRules state={state} />
      </div>
      <HouseRules state={state} />
      <Fold open={more}>
        <div className="rows">
          <Stepper label="Game length" value={s.duration} shown={minutes(s.duration)} steps={DURATIONS} onChange={(duration) => set({ duration })} />
          {!s.teams && <Stepper label="Hunters" value={s.hunters} shown={s.hunters ? String(s.hunters) : `Auto, ${hunt}`} steps={upTo(0, Math.max(1, Math.min(RANGES.hunters[1], pins.length - 1), s.hunters))} onChange={(hunters) => set({ hunters })} />}
          <Stepper label="Ping runners every" value={s.pingEvery} shown={seconds(s.pingEvery)} steps={PINGS} onChange={(pingEvery) => set({ pingEvery })} />
          <Stepper label="Head start for runners" value={s.headStart} shown={s.headStart ? seconds(s.headStart) : 'None'} steps={HEAD_STARTS} onChange={(headStart) => set({ headStart })} />
          <h3>Zone</h3>
          <Stepper label="Times it shrinks" value={s.shrinks} shown={s.shrinks ? String(s.shrinks) : 'Never'} steps={upTo(0, 8)} onChange={(shrinks) => set({ shrinks })} />
          {s.shrinks > 0 && <>
            <Stepper label="Final size" value={s.finalPct} shown={zone ? finalWide(zone, s.finalPct) : `${s.finalPct}%`} steps={SIZES} onChange={(finalPct) => set({ finalPct })} />
            <Toggle label="Zone wanders" hint="Each new circle can drift, so the middle is not always safe" value={s.wander} onChange={(wander) => set({ wander })} />
          </>}
          <Stepper label="Time allowed outside" value={s.grace} shown={seconds(s.grace)} steps={GRACES} onChange={(grace) => set({ grace })} />
          <div className="row stack">
            <span className="row-label">After that, the runner is</span>
            <Segmented label="Penalty for staying outside" value={s.penalty} options={[{ value: 'reveal', label: 'Shown live' }, { value: 'out', label: 'Caught' }]} onChange={(penalty) => set({ penalty })} />
          </div>
          <h3>Who sees what</h3>
          <Toggle label="Runners see hunters live" hint="When off, they get pings of the hunters instead" value={s.huntersLive} onChange={(huntersLive) => set({ huntersLive })} />
          <Toggle label={s.teams ? 'Runners see their own team' : 'Runners see each other'} value={s.runnersTogether} onChange={(runnersTogether) => set({ runnersTogether })} />
          <h3>Twists</h3>
          {!s.teams && <Toggle label="Caught runners become hunters" hint={rescueOn(s) || vipOn(s) ? `Turns ${[rescueOn(s) && 'Rescue', vipOn(s) && 'VIP'].filter(Boolean).join(' and ')} off` : 'When off, they sit out'} value={s.infection} onChange={(infection) => set(infection ? { infection, rescue: false, vip: false } : { infection })} />}
          <Toggle label="Catch by staying close" hint="Right next to a runner for 5 seconds catches them. For open places, where GPS is good" value={s.autoCatch} onChange={(autoCatch) => set({ autoCatch })} />
          <Stepper label="Runners are seen if they stay put for" value={s.linger} shown={s.linger ? minutes(s.linger) : 'Off'} steps={LINGERS} onChange={(linger) => set({ linger })} />
          <SwapStepper s={s} set={set} />
          <Toggle label="Surprises" hint="Every few minutes something happens to everyone" value={s.surprises} onChange={(surprises) => set({ surprises })} />
          <Stepper label="Power-ups each" value={s.powerups} shown={s.powerups ? String(s.powerups) : 'Off'} steps={upTo(0, 5)} onChange={(powerups) => set({ powerups })} />
          <Toggle label="Supply drops" hint="Power-ups land in the zone. First one there gets it" value={s.drops} onChange={(drops) => set({ drops })} />
          <p className="hint">Runners get a ghost, which skips a ping, and a decoy, which fakes one. Hunters get a scan, which pings everyone at once.</p>
          {talk && <>
            <h3>Talking</h3>
            <Toggle label="Write down what people say" hint="For whoever has the sound off. It goes through a speech model at Cloudflare" value={s.captions} onChange={(captions) => set({ captions })} />
          </>}
        </div>
      </Fold>
    </section>
  );
}

function RulesSummary({ s, zone, hunters, referee }: { s: Settings; zone: Zone | null; hunters: number; referee: string | null }) {
  return (
    <section>
      <RulesTitle s={s} />
      <dl className="summary">
        <div><dt>Length</dt><dd>{minutes(s.duration)}</dd></div>
        <div><dt>Hunters</dt><dd>{hunters}</dd></div>
        <div><dt>Ping every</dt><dd>{seconds(s.pingEvery)}</dd></div>
        <div><dt>Head start</dt><dd>{s.headStart ? seconds(s.headStart) : 'None'}</dd></div>
      </dl>
      <ul className="facts">
        {s.teams > 0 && <li>One team hunts and the others run. The next round is another team’s turn, and points count for the whole team.</li>}
        <li>{zone ? `The zone is ${across(zone)} wide, ${minutes(onFoot(zoneWidth(zone)))} on foot. It ` : 'The zone '}{s.shrinks ? `shrinks ${s.shrinks === 1 ? 'once' : `${s.shrinks} times`}, down to ${zone ? `about ${finalWide(zone, s.finalPct)} wide` : `${s.finalPct}% of its size`}.${zone?.end ? ' It ends at the spot on the map.' : ''}` : 'stays the same size.'}</li>
        {zone?.off && <li>{zone.off.length === 1 ? 'One area is off limits, hatched on the map. Being in it' : `${zone.off.length} areas are off limits, hatched on the map. Being in one`} counts as being outside.</li>}
        <li>{s.penalty === 'out' ? `Stay outside for ${seconds(s.grace)} and you are caught.` : `Stay outside for ${seconds(s.grace)} and hunters see you live.`}</li>
        {s.linger > 0 && <li>Keep moving. A runner who stays within {metres(LINGER_RANGE)} for {minutes(s.linger)} is seen live until they move on.</li>}
        <li>{whoSees(s)}</li>
        {referee && <li>{referee}</li>}
        {s.objectives > 0 && <li>{mustReach(objectivesFor(s))}</li>}
        {s.compassOnly && <li>Compass only. {COMPASS_ONLY}</li>}
        {s.questions && <li>Questions. {QUESTIONS}</li>}
        {vipOn(s) && <li>{VIP}</li>}
        <li>{onceCaught(s)}</li>
        {s.autoCatch && <li>A hunter who stays right next to a runner for 5 seconds catches them.</li>}
        {s.swap > 0 && <li>{whenSwaps(s)}</li>}
        {s.drops && <li>Supply drops land in the zone. The first player there gets a power-up.</li>}
        {s.surprises && <li>{surpriseRule(s)}</li>}
        {s.patchy && <li>Made for poor signal. {PATCHY}</li>}
        {s.captions && <li>What you say out loud is also written down, for whoever has the sound off.</li>}
      </ul>
    </section>
  );
}
