import { useEffect, useRef, useState } from 'react';
import type { Pin, PublicPlayer, StateMsg } from '../../shared/protocol';
import { type LatLng } from '../../shared/geo';
import { PRESETS, RANGES, type Settings, huntersFor, objectivesFor, rescueOn } from '../../shared/settings';
import { type Zone, checkZone, finalRadius, zoneArea, zoneCenter } from '../../shared/zone';
import { useBack } from '../back';
import { locator, useMe } from '../location';
import type { MapEngine } from '../map/engine';
import { net } from '../net';
import { isIOS, joinLink, native, shareGame, store } from '../platform';
import { metres, minutes, seconds } from '../ui/format';
import { useSettings } from '../ui/held';
import { Icon } from '../ui/icons';
import { IconButton, QrCode, Segmented, Sheet, Stepper, Toggle, toast, useClearance } from '../ui/kit';
import { toggleTheme, useTheme } from '../ui/theme';
import { roughly } from './Game';
import { NameForm } from './Home';
import { COMPASS_ONLY, Modes, mustReach } from './objectives';
import { TalkLine } from './Talk';
import { ZoneEditor } from './ZoneEditor';

const RESCUE = 'Caught runners wait where they are. A friend sets them free by standing next to them for 10 seconds.';
const DURATIONS = [5, 10, 15, 20, 30, 45, 60, 75, 90, 120, 150, 180];
const PINGS = [10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 420, 600, 900, 1200, 1800];
const HEAD_STARTS = [0, 15, 30, 45, 60, 90, 120, 180, 300, 420, 600, 900];
const GRACES = [5, 10, 15, 20, 30, 45, 60, 90, 120];
const SIZES = [5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80];
const upTo = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** How wide the last circle will be: the same sum as the game does, before anything is random. */
const finalWide = (z: Zone, pct: number) => metres(2 * finalRadius(z, pct));
const wide = (z: Zone) => metres(z.type === 'circle' ? z.radius * 2 : 2 * Math.sqrt(zoneArea(z) / Math.PI));

/** The last game started from this phone. It never leaves the phone until the host picks it again. */
function lastSetup(): { zone: Zone; settings: Settings } | null {
  const last = store.get<{ zone: Zone; settings: Settings } | null>('setup', null);
  return last && typeof checkZone(last.zone) !== 'string' && last.settings?.duration ? last : null;
}

export function Lobby({ map, state }: { map: MapEngine; state: StateMsg }) {
  const { game, you, players } = state;
  const { gps, me } = useMe();
  const theme = useTheme();
  const panel = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const [qr, setQr] = useState(false);
  const [leaving, setLeaving] = useState(false);
  useBack(() => setLeaving(true));
  const [start, setStart] = useState<LatLng | null>(null);
  const host = players.find((p) => p.id === game.hostId);
  const [last] = useState(lastSetup);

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
    if (!editing) map.setGhost(game.zone && shrinks ? { c: zoneCenter(game.zone), r: finalRadius(game.zone, finalPct) } : null);
  }, [map, zoneKey, editing, shrinks, finalPct]);
  useEffect(() => () => map.setGhost(null), [map]);
  useEffect(() => {
    map.setPips(me && !game.practice ? [{ id: 'me', kind: 'me', side: 'runner', ...me }] : []);
  }, [map, me, game.practice]);

  if (editing) {
    return (
      <ZoneEditor map={map} zone={game.zone} near={me ?? start} finalPct={shrinks ? finalPct : null}
        onCancel={() => setEditing(false)}
        onSave={(zone) => {
          net.send({ t: 'zone', zone });
          setEditing(false);
        }} />
    );
  }

  const waiting = players.filter((p) => !p.bot && p.gps !== 'ok');
  const blocker =
    !game.zone ? 'Finding a place to play.'
      : players.length < 2 ? 'You need at least 2 players.'
      : !players.some((p) => p.pin !== 'runner') ? 'Someone has to hunt.'
      : !players.some((p) => p.pin !== 'hunter') ? 'Someone has to run.'
      : null;

  return (
    <>
      <div className="corner">
        <IconButton icon="back" label="Leave game" onClick={() => setLeaving(true)} />
        <IconButton icon={theme === 'night' ? 'sun' : 'moon'} label={theme === 'night' ? 'Day colours' : 'Night colours'} onClick={toggleTheme} />
      </div>
      <LobbyPanel map={map} panel={panel}>
        <header className={game.practice ? '' : 'lobby-head'}>
          {game.practice ? <h1 className="practice-title">Practice game</h1> : <>
            <h1 className="unseen">Game {game.code}</h1>
            <button type="button" className="big-code" aria-label={`Game code ${[...game.code].join(' ')}. Show the QR code.`} onClick={() => setQr(true)}>
              {[...game.code].map((c, i) => <span key={i} style={{ '--i': i } as React.CSSProperties}>{c}</span>)}
              <Icon name="qr" />
            </button>
            <button type="button" className="button" onClick={async () => {
              const how = await shareGame(game.code);
              if (how === 'copied') toast('Link copied. Paste it in your group chat.');
              if (how === 'failed') toast(`Tell everyone the code: ${game.code}`);
            }}><Icon name="share" /> Invite</button>
          </>}
        </header>

        {!game.practice && gps !== 'ok' && <LocationCard gps={gps} />}

        {you.host ? (
          <section className="zone-cards">
            {game.zone && (
              <button type="button" className="zone-card" onClick={() => setEditing(true)}>
                <Icon name="pin" />
                <span>
                  <b>Zone set, {wide(game.zone)} wide</b>
                  <small>{game.settings.shrinks ? `Shrinks to ${finalWide(game.zone, game.settings.finalPct)}` : 'Tap to change it'}</small>
                </span>
                <Icon name="chevron" turn={-90} />
              </button>
            )}
            {last && !game.zone && !game.practice && (
              <button type="button" className="zone-card" onClick={() => {
                net.send({ t: 'settings', patch: last.settings });
                net.send({ t: 'zone', zone: last.zone });
              }}>
                <Icon name="undo" />
                <span>
                  <b>Same as last time</b>
                  <small>{wide(last.zone)} wide, {minutes(last.settings.duration)}{last.settings.hunters ? `, ${last.settings.hunters} hunter${last.settings.hunters === 1 ? '' : 's'}` : ''}</small>
                </span>
                <Icon name="chevron" turn={-90} />
              </button>
            )}
          </section>
        ) : (
          <p className="waiting-line">
            Waiting for {host?.name ?? 'the host'} to start.
          </p>
        )}

        <TalkLine state={state} />
        <Players state={state} />
        {you.host ? <Rules settings={game.settings} zone={game.zone} playerCount={players.length} /> : <RulesSummary s={game.settings} zone={game.zone} playerCount={players.length} />}

        {you.host && (
          <footer className="start-bar">
            <p>{!game.zone ? 'First, mark where everyone can play.' : blocker ?? (!game.practice && waiting.length
              ? waiting.length > 1 ? `${waiting.length} players need to turn on location.`
                : waiting[0].id === you.id ? 'You need to turn on location.' : `${waiting[0].name} needs to turn on location.`
              : 'Everyone is ready.')}</p>
            {game.zone || game.practice ? (
              <button type="button" className="slab go" disabled={!!blocker} onClick={() => {
                if (!game.practice) store.set('setup', { zone: game.zone, settings: game.settings });
                net.send({ t: 'start' });
              }}>
                Start the game <Icon name="arrow" size={22} turn={90} />
              </button>
            ) : (
              <button type="button" className="slab course" onClick={() => setEditing(true)}>
                Draw the zone <Icon name="arrow" size={22} turn={90} />
              </button>
            )}
          </footer>
        )}
      </LobbyPanel>

      {qr && (
        <Sheet title="Scan to join" onClose={() => setQr(false)} className="qr-sheet">
          <QrCode text={joinLink(game.code)} />
          <p className="qr-code-text">{game.code}</p>
          <p className="aside">Point any phone camera at this. It opens in the browser, so nobody has to install anything.</p>
        </Sheet>
      )}
      {leaving && (
        <Sheet title="Leave this game?" onClose={() => setLeaving(false)}>
          <p className="aside">{you.host && players.some((p) => !p.bot && p.id !== you.id) ? 'Someone else will become the host.' : 'You can come back with the same code.'}</p>
          <button type="button" className="slab course" onClick={() => net.leave()}>Leave game</button>
        </Sheet>
      )}
    </>
  );
}

function LobbyPanel({ map, panel, children }: {
  map: MapEngine; panel: React.RefObject<HTMLDivElement | null>; children: React.ReactNode;
}) {
  useClearance(map, panel, 12, () => map.fitZone({ instant: true }));
  return <div ref={panel} className="panel lobby">{children}</div>;
}

function LocationCard({ gps }: { gps: string }) {
  if (gps === 'denied') {
    return (
      <div className="location-card denied" role="alert">
        <b>Location is blocked</b>
        <p>
          {native ? 'Allow location for Skiddadle in your phone settings, then come back.'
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

const PIN_NAMES: Record<Pin, string> = { auto: 'Random', hunter: 'Hunter', runner: 'Runner' };
const NEXT_PIN: Record<Pin, Pin> = { auto: 'hunter', hunter: 'runner', runner: 'auto' };

function Players({ state }: { state: StateMsg }) {
  const { game, you, players } = state;
  const bots = players.filter((p) => p.bot).length;
  const [removing, setRemoving] = useState<PublicPlayer | null>(null);
  const [naming, setNaming] = useState(false);
  const [tidying, setTidying] = useState(false);
  return (
    <section>
      <h2>Players <span className="count">{players.length}</span></h2>
      {you.host && game.rounds > 0 && <p className="hint">Random picks whoever has hunted least.</p>}
      <ul className="players">
        {players.map((p) => {
          // Only what is out of the ordinary, so that a problem stands out.
          const notes = [
            p.id === game.hostId && !game.practice && 'Host',
            p.bot ? 'Bot' : !p.online ? 'Offline' : !game.practice && p.gps !== 'ok' && (p.gps === 'denied' ? 'Location blocked' : 'Location off'),
            game.rounds > 0 && !game.practice && `${p.points} point${p.points === 1 ? '' : 's'}`,
          ].filter(Boolean);
          const about = notes.length > 0 && <small>{notes.join(' · ')}</small>;
          return (
          <li key={p.id} className={p.online ? '' : 'away'}>
            <i className={`mark ${p.pin}`} />
            <span className="who">
              {p.id === you.id
                ? <button type="button" className="edit" aria-label={`${p.name}, you. Change your name.`} onClick={() => setNaming(true)}><b>{p.name} (you)</b>{about}</button>
                : <><b>{p.name}</b>{about}</>}
            </span>
            {tidying && !p.bot && p.id !== you.id ? (
              <IconButton icon="close" label={`Remove ${p.name}`} className="small" onClick={() => setRemoving(p)} />
            ) : you.host ? (
              <button type="button" className={`pin pin-${p.pin}`} aria-label={`${p.name} plays as ${PIN_NAMES[p.pin]}. Change.`}
                onClick={() => net.send({ t: 'pin', id: p.id, pin: NEXT_PIN[p.pin] })}>
                {PIN_NAMES[p.pin]}
              </button>
            ) : p.pin !== 'auto' && <span className={`pin pin-${p.pin}`}>{PIN_NAMES[p.pin]}</span>}
          </li>
          );
        })}
      </ul>
      {you.host && players.some((p) => !p.bot && p.id !== you.id) && (
        <button type="button" className="text-button more" aria-pressed={tidying} onClick={() => setTidying(!tidying)}>{tidying ? 'Done' : 'Remove someone'}</button>
      )}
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
          <button type="button" className="slab course" onClick={() => {
            net.send({ t: 'kick', id: removing.id });
            setRemoving(null);
          }}>Remove from game</button>
        </Sheet>
      )}
    </section>
  );
}

function Rules({ settings, zone, playerCount }: { settings: Settings; zone: Zone | null; playerCount: number }) {
  const [s, set] = useSettings(settings);
  const [more, setMore] = useState(false);
  const goals = objectivesFor(s);
  const hunt = huntersFor(s, playerCount);
  const hunters = `${hunt} hunter${hunt === 1 ? '' : 's'}`;
  const active = PRESETS.find((p) => Object.entries(p.settings).every(([k, v]) => s[k as keyof Settings] === v));
  return (
    <section>
      <h2>Rules</h2>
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
        {goals > 0 && ` ${mustReach(goals)}`}{s.compassOnly && ` ${COMPASS_ONLY}`}{rescueOn(s) && ` ${RESCUE}`}
      </p>
      <button type="button" className="text-button more" aria-expanded={more} onClick={() => setMore(!more)}>
        {more ? 'Fewer rules' : 'More rules'} <Icon name="chevron" size={18} turn={more ? 180 : 0} />
      </button>
      {more && (
        <div className="rows">
          <Stepper label="Game length" value={s.duration} shown={minutes(s.duration)} steps={DURATIONS} onChange={(duration) => set({ duration })} />
          <Stepper label="Hunters" value={s.hunters} shown={s.hunters ? String(s.hunters) : `Auto, ${huntersFor(s, playerCount)}`} steps={upTo(0, Math.max(1, Math.min(RANGES.hunters[1], playerCount - 1), s.hunters))} onChange={(hunters) => set({ hunters })} />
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
          <Toggle label="Runners see each other" value={s.runnersTogether} onChange={(runnersTogether) => set({ runnersTogether })} />
          <h3>Twists</h3>
          <Toggle label="Caught runners become hunters" hint="When off, they sit out, or wait to be set free" value={s.infection} onChange={(infection) => set({ infection })} />
          {!s.infection && <Toggle label="Rescue" hint="Caught runners wait there, and a friend can set them free" value={s.rescue} onChange={(rescue) => set({ rescue })} />}
          <Stepper label="Power-ups each" value={s.powerups} shown={s.powerups ? String(s.powerups) : 'Off'} steps={upTo(0, 5)} onChange={(powerups) => set({ powerups })} />
          <Toggle label="Supply drops" hint="Power-ups land in the zone. First one there gets it" value={s.drops} onChange={(drops) => set({ drops })} />
          <p className="hint">Runners get a ghost, which skips a ping, and a decoy, which fakes one. Hunters get a scan, which pings everyone at once.</p>
        </div>
      )}
    </section>
  );
}

function RulesSummary({ s, zone, playerCount }: { s: Settings; zone: Zone | null; playerCount: number }) {
  return (
    <section>
      <h2>Rules</h2>
      <dl className="summary">
        <div><dt>Length</dt><dd>{minutes(s.duration)}</dd></div>
        <div><dt>Hunters</dt><dd>{huntersFor(s, playerCount)}</dd></div>
        <div><dt>Ping every</dt><dd>{seconds(s.pingEvery)}</dd></div>
        <div><dt>Head start</dt><dd>{s.headStart ? seconds(s.headStart) : 'None'}</dd></div>
      </dl>
      <ul className="facts">
        <li>{zone && `The zone is ${wide(zone)} wide. `}{s.shrinks ? `It shrinks ${s.shrinks === 1 ? 'once' : `${s.shrinks} times`}, down to ${zone ? `about ${finalWide(zone, s.finalPct)} wide` : `${s.finalPct}% of its size`}.` : 'It stays the same size.'}</li>
        <li>{s.penalty === 'out' ? `Stay outside for ${seconds(s.grace)} and you are caught.` : `Stay outside for ${seconds(s.grace)} and hunters see you live.`}</li>
        <li>{s.huntersLive ? 'Runners see the hunters live.' : 'Runners get pings of the hunters.'}</li>
        {s.objectives > 0 && <li>{mustReach(objectivesFor(s))}</li>}
        {s.compassOnly && <li>Compass only. {COMPASS_ONLY}</li>}
        <li>{s.infection ? 'Caught runners become hunters.' : rescueOn(s) ? RESCUE : 'Caught runners sit out.'}</li>
        {s.drops && <li>Supply drops land in the zone. The first player there gets a power-up.</li>}
      </ul>
    </section>
  );
}
