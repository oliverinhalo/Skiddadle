import { useState } from 'react';
import { type StateMsg, isReferee } from '../../shared/protocol';
import { PLAYS, RANGES, type Settings, huntersFor, mayTeam, playersNeeded, vipOn } from '../../shared/settings';
import { WAYS } from '../indoors';
import { net } from '../net';
import { minutes, seconds } from '../ui/format';
import { useSettings } from '../ui/held';
import { Icon } from '../ui/icons';
import { Fold, Stepper, Toggle } from '../ui/kit';
import { HEAD_STARTS, LobbyHead, Players, WayOut, YourPhone, notHere, upTo } from './Lobby';
import { PassSheet } from './PassSheet';
import { PlanButton, PlanLine, usePlan } from './Plan';
import { refereeLine } from './Referee';
import { HouseRules, WriteHouseRules } from './HouseRules';
import { Returned } from './Latecomer';
import { SoundCard } from './Sound';
import { TalkLine } from './Talk';
import { SwapStepper, Where, rememberIndoors, whenSwaps } from './Where';
import './indoors.css';

const LENGTHS = [5, 10, 15, 20, 30, 45, 60];
const SQUEAKS = [15, 20, 30, 45, 60, 90, 120, 180, 300];

/** What a power-up does where there is no map. */
const POWERS = 'Hush keeps a phone quiet at the next squeak. Squeak makes every hidden phone go off at once.';
const squeakLine = (s: Settings) => `Phones squeak every ${seconds(s.pingEvery)}`;
const caughtLine = (s: Settings) => (s.play !== 'hide' ? null : s.infection && !s.teams ? 'Caught runners become hunters.' : 'Caught runners sit out.');

/** Before a game in a house. There is nothing to draw and nowhere to look at, so it is one page. */
export function IndoorLobby({ state }: { state: StateMsg }) {
  const { game, you, players } = state;
  const { settings, teams } = game;
  const playing = players.filter((p) => !isReferee(p, game.phase) && !p.absent);
  const hunting = teams && playing.filter((p) => p.team === teams.hunting).length;
  const hunters = hunting ?? huntersFor(settings, playing.length);
  const host = players.find((p) => p.id === game.hostId);
  const plan = usePlan(game);
  const ahead = !!plan && !plan.soon;
  return (
    <>
      <WayOut state={state} />
      {you.host && <PassSheet />}
      <div className="page lobby">
        <div className="leaf">
          <LobbyHead state={state} />
          <PlanLine state={state} />
          {!ahead && <SoundCard state={state} wrong />}
          {you.host ? <Where settings={settings} /> : !ahead && <p className="waiting-line">Waiting for {host?.name ?? 'the host'} to start.</p>}
          {!you.host && <HouseRules state={state} />}
          {you.host ? <Rules state={state} playerCount={playing.length} hunters={hunters} /> : <Summary s={settings} hunters={hunters} referee={refereeLine(state)} />}
          <Returned state={state} />
          <Players state={state} />
          <TalkLine state={state} />
          <YourPhone state={state} />
          {you.host && !ahead && <StartBar state={state} hunting={hunting} />}
        </div>
      </div>
    </>
  );
}

/** The server has the last word. This only says it before anyone presses the button. */
function blockerOf({ game, players }: StateMsg, hunting: number | null): string | null {
  const { settings, teams } = game;
  const here = players.filter((p) => !p.absent);
  const playing = here.filter((p) => !isReferee(p, game.phase));
  const least = playersNeeded(settings);
  if (playing.length < least) return `You need at least ${least} players${playing.length < here.length ? ' besides the referee' : ''}.`;
  if (teams) {
    return !hunting ? `Nobody is in ${teams.list[teams.hunting].name}. Pick another team to hunt.`
      : hunting === playing.length ? `Everyone is in ${teams.list[teams.hunting].name}. Someone has to run.` : null;
  }
  const { play } = settings;
  if (!playing.some((p) => p.pin !== 'runner')) return play === 'tag' ? 'Somebody has to be it.' : play === 'sardines' ? 'Somebody has to look.' : 'Someone has to hunt.';
  if (!playing.some((p) => p.pin !== 'hunter')) return play === 'sardines' ? 'Somebody has to hide.' : 'Someone has to run.';
  return null;
}

function StartBar({ state, hunting }: { state: StateMsg; hunting: number | null }) {
  const { game, you, players } = state;
  const blocker = blockerOf(state, hunting);
  const plan = usePlan(game);
  const missing = players.filter((p) => p.absent);
  const tag = game.settings.play === 'tag';
  const silent = players.filter((p) => !isReferee(p, game.phase) && p.mute);
  const empty = players.filter((p) => !isReferee(p, game.phase) && p.battery !== null);
  return (
    <footer className="start-bar">
      <p>{blocker ?? (missing.length ? notHere(missing)
        : silent.length > 1 ? `Nobody would hear ${silent.length} of the phones. Their sound is off.`
        : silent.length ? `Nobody would hear ${silent[0].id === you.id ? 'your' : `${silent[0].name}’s`} phone. Its sound is off.`
        : empty.length > 1 ? `${empty.length} phones have little battery left.`
        : empty.length ? `${empty[0].id === you.id ? 'Your' : `${empty[0].name}’s`} battery is at ${empty[0].battery}%.`
        : game.houseRules ? (tag ? 'Everyone can read your house rules.' : 'Turn your phones up.')
        : tag ? 'Agree on which rooms are in.' : 'Agree on which rooms are in, and turn your phones up.')}</p>
      <div className="start-ways">
        <button type="button" className="slab go" disabled={!!blocker} onClick={() => {
          rememberIndoors(game.settings);
          net.send({ t: 'start' });
        }}>Start the game</button>
        {!game.practice && !plan && <PlanButton />}
      </div>
    </footer>
  );
}

function Rules({ state, playerCount, hunters }: { state: StateMsg; playerCount: number; hunters: number }) {
  const [s, set] = useSettings(state.game.settings);
  const [more, setMore] = useState(false);
  const way = WAYS[s.play];
  const many = s.play === 'sardines' ? 'One hides and everyone else looks' : s.play === 'tag' ? `${hunters === 1 ? 'One is' : `${hunters} are`} it` : `${hunters} hunter${hunters === 1 ? '' : 's'}`;
  const lines = [`${minutes(s.duration)}.`, `${many}.`, `${squeakLine(s)}.`, s.swap > 0 && whenSwaps(s), caughtLine(s), vipOn(s) && 'The hunters win if they catch the VIP.'];
  return (
    <section>
      <h2>Ways to play</h2>
      <div className="modes ways">
        {PLAYS.map((play) => (
          <button key={play} type="button" aria-pressed={s.play === play} onClick={() => s.play !== play && set({ play })}>
            <b>{WAYS[play].name}</b><small>{WAYS[play].short}</small>
          </button>
        ))}
      </div>
      <p className="aside now">{lines.filter(Boolean).join(' ')}</p>
      <div className="rule-tools">
        <button type="button" className="text-button more" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? 'Fewer rules' : 'More rules'} <Icon name="chevron" size={18} turn={more ? 180 : 0} />
        </button>
        <WriteHouseRules state={state} />
      </div>
      <HouseRules state={state} />
      <Fold open={more}>
        <div className="rows">
          <Stepper label="Game length" value={s.duration} shown={minutes(s.duration)} steps={LENGTHS} onChange={(duration) => set({ duration })} />
          {!s.teams && s.play !== 'sardines' && <Stepper label={s.play === 'tag' ? 'How many are it' : 'Hunters'} value={s.hunters} shown={s.hunters ? String(s.hunters) : `Auto, ${huntersFor(s, playerCount)}`}
            steps={upTo(0, Math.max(1, Math.min(RANGES.hunters[1], playerCount - 1), s.hunters))} onChange={(hunters) => set({ hunters })} />}
          <Stepper label="Phones squeak every" value={s.pingEvery} shown={seconds(s.pingEvery)} steps={SQUEAKS} onChange={(pingEvery) => set({ pingEvery })} />
          <Stepper label={s.play === 'tag' ? 'Head start' : 'Time to hide'} value={s.headStart} shown={s.headStart ? seconds(s.headStart) : 'None'} steps={HEAD_STARTS} onChange={(headStart) => set({ headStart })} />
          {s.play !== 'sardines' && <SwapStepper s={s} set={set} />}
          <h3>Twists</h3>
          {s.play === 'hide' && !s.teams && <Toggle label="Caught runners become hunters" hint={vipOn(s) ? 'Turns VIP off' : 'When off, they sit out'} value={s.infection} onChange={(infection) => set(infection ? { infection, vip: false } : { infection })} />}
          {mayTeam(s) && !s.teams && <Toggle label="VIP" hint="Only the runners know who it is. If that one is caught, the hunters win" value={vipOn(s)} onChange={(vip) => set(vip ? { vip, infection: false } : { vip })} />}
          <Stepper label="Power-ups each" value={s.powerups} shown={s.powerups ? String(s.powerups) : 'Off'} steps={upTo(0, 5)} onChange={(powerups) => set({ powerups })} />
          <p className="hint">{POWERS}</p>
          <Toggle label="Poor signal" hint="Longer to answer a catch. For thick walls and cellars" value={s.patchy} onChange={(patchy) => set({ patchy })} />
          <h3>Talking</h3>
          <Toggle label="Write down what people say" hint="For whoever has the sound off. It goes through a speech model at Cloudflare" value={s.captions} onChange={(captions) => set({ captions })} />
        </div>
      </Fold>
      <p className="unseen" role="status">{way.name}</p>
    </section>
  );
}

function Summary({ s, hunters, referee }: { s: Settings; hunters: number; referee: string | null }) {
  const way = WAYS[s.play];
  return (
    <section>
      <h2>{way.name}</h2>
      <dl className="summary">
        <div><dt>Length</dt><dd>{minutes(s.duration)}</dd></div>
        {s.play !== 'sardines' && <div><dt>{s.play === 'tag' ? 'It' : 'Hunters'}</dt><dd>{hunters}</dd></div>}
        <div><dt>Squeak every</dt><dd>{seconds(s.pingEvery)}</dd></div>
        <div><dt>{s.play === 'tag' ? 'Head start' : 'Time to hide'}</dt><dd>{s.headStart ? seconds(s.headStart) : 'None'}</dd></div>
      </dl>
      <ul className="facts">
        <li><b>{way.runner}.</b> {way.run}</li>
        <li><b>{way.hunter}.</b> {way.hunt}</li>
        {s.teams > 0 && <li>One team hunts and the others run. Points count for the whole team.</li>}
        {referee && <li>{referee}</li>}
        {caughtLine(s) && <li>{caughtLine(s)}</li>}
        {vipOn(s) && <li>One runner is the VIP, and only the runners know who. If the hunters catch that one, they win.</li>}
        {s.swap > 0 && <li>{whenSwaps(s)}</li>}
        {s.powerups > 0 && <li>{POWERS}</li>}
        {s.captions && <li>What you say out loud is also written down, for whoever has the sound off.</li>}
      </ul>
    </section>
  );
}
