import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { type Channel, LINE_LENGTH, type Line, type Role, SAYINGS, type StateMsg } from '../../shared/protocol';
import { useBack } from '../back';
import { notify, play } from '../fx';
import { useMini } from '../live';
import { locator } from '../location';
import { net, useNet } from '../net';
import { LATEST_APK, isIOS, native, store } from '../platform';
import { type Cut, type Talker, type Trouble, radio, useRadio } from '../radio';
import { mySide, sideOf } from '../rescue';
import { useClock } from '../ui/format';
import { Icon } from '../ui/icons';
import { Segmented, Sheet, toast } from '../ui/kit';
import { speak } from '../voice';
import './talk.css';

const SIDES: Record<Role, { who: string; heard: string; tab: string }> = {
  hunter: { who: 'hunters', heard: 'Hunters can hear you', tab: 'Hunters' },
  runner: { who: 'runners', heard: 'Runners can hear you', tab: 'Runners' },
  out: { who: 'watchers', heard: 'Watchers can hear you', tab: 'Watchers' },
};
/** The button for everyone already says who is talking. */
const NOBODY: Talker[] = [];
const NO_SIGNAL = 'No signal. Try again in a moment.';

const nameOf = (state: StateMsg, id: string) => state.players.find((p) => p.id === id)?.name ?? 'Someone';
const playing = ({ game }: StateMsg) => game.phase === 'hiding' || game.phase === 'active';
/** Whether I may talk to everyone. */
export const mayAll = ({ you, game }: StateMsg) => you.host || game.floor.speakers.includes(you.id);

/** Everyone my team button reaches. The server has the last word: see `reaches` there. */
function mates(state: StateMsg) {
  const { you, players } = state;
  const mine = mySide(state);
  const watching = (id: string) => players.find((p) => p.id === id)?.startRole === 'out';
  return players.filter((p) => !p.bot && p.id !== you.id && sideOf(p) === mine && watching(p.id) === watching(you.id));
}

// ---- what has been read ----------------------------------------------------------

type Read = Record<Channel, number> & { code: string };
let read = store.get<Read>('read', { code: '', team: 0, all: 0 });
/** The messages on the screen just now, if any. */
let reading: Channel | null = null;
const readSubs = new Set<() => void>();

function markRead(code: string, to: Channel, id: number) {
  const was = read.code === code ? read : { code, team: 0, all: 0 };
  if (read === was && was[to] >= id) return;
  read = { ...was, [to]: id };
  store.set('read', read);
  readSubs.forEach((fn) => fn());
}

function useUnread({ game, you }: StateMsg): Record<Channel, number> {
  const { lines } = useNet();
  const seen = useSyncExternalStore((fn) => {
    readSubs.add(fn);
    return () => void readSubs.delete(fn);
  }, () => read);
  const count = (to: Channel) => {
    const last = seen.code === game.code ? seen[to] : 0;
    return lines.filter((l) => l.to === to && l.id > last && l.from !== you.id).length;
  };
  return { team: count('team'), all: count('all') };
}

// ---- news --------------------------------------------------------------------------

const CUT: Record<Cut, string> = {
  tapped: 'Keep the button held down while you talk',
  long: 'One go lasts a minute. Press again to carry on.',
  taken: 'You were cut off. Press again to carry on.',
  ready: 'Your microphone is ready. Hold the button to talk.',
};

/** Shows and says what people write, and what comes of asking to talk to everyone. On every screen of a game. */
export function TalkNews({ state }: { state: StateMsg }) {
  const { lines } = useNet();
  const { talkers, to } = useRadio();
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const last = useRef(0);
  const unsaid = useRef<string[]>([]);

  useEffect(() => {
    const { you } = state;
    const side = mySide(state);
    for (const l of lines) {
      if (l.id <= last.current) continue;
      last.current = l.id;
      // Anything older was written while this phone was away, and is waiting in the messages.
      if (net.now() - l.at > 10_000) continue;
      const mine = l.from === you.id;
      const text = `${mine ? 'You' : l.name}${l.to === 'all' ? ' to everyone' : ''}: ${l.text}`;
      if (reading !== l.to) toast(text, l.to === 'all' ? 'all' : side === 'out' ? 'plain' : side);
      if (mine) continue;
      play('said');
      notify(text);
      unsaid.current.push(text);
    }
  }, [lines]);
  // Not while someone is talking.
  const air = talkers.length > 0 || !!to;
  useEffect(() => {
    if (!air && unsaid.current.length) speak(unsaid.current.splice(0).slice(-2).join('. '));
  }, [lines, air]);

  useEffect(() => net.onEvent((e, s) => {
    if (e.kind === 'asks') {
      const text = `${nameOf(s, e.id)} wants to talk to everyone`;
      play('said');
      notify(text);
      speak(text);
    } else if (e.kind === 'floor') {
      play(e.ok ? 'back' : 'leave');
      const text = e.ok ? 'You can talk to everyone now' : 'You cannot talk to everyone for now. The host decides.';
      toast(text, 'all');
      speak(text);
    }
  }), []);
  useEffect(() => {
    radio.onCut = (why) => toast(CUT[why]);
    radio.onTrouble = (why) => (why === 'unasked' ? toast('Choose Allow when your phone asks for the microphone', 'warn') : setTrouble(why));
    return () => {
      radio.onCut = radio.onTrouble = () => {};
      radio.stop();
    };
  }, []);
  // Going back gets you off the air before it goes anywhere, even with a finger still on the button.
  useBack(() => radio.stop(), !!to);
  // As a small floating window there is no button to let go of. Others can still be heard.
  const mini = useMini();
  useEffect(() => {
    if (mini) radio.stop();
  }, [mini]);
  return trouble && <TroubleSheet why={trouble} onClose={() => setTrouble(null)} />;
}

const TROUBLE: Record<Exclude<Trouble, 'unasked'>, [title: string, help: string]> = {
  blocked: ['Your microphone is blocked',
    native ? 'Allow the microphone for Skiddadle in your phone settings, then come back.'
      : isIOS ? 'Open Settings, then Apps, Safari, Microphone, and choose Allow. Then reload this page.'
      : 'Tap the icon next to the address bar, allow the microphone, then try again.'],
  missing: ['No microphone found', 'If yours plugs in, check that it is in all the way.'],
  busy: ['Your microphone is busy', 'End any call or recording, then try again.'],
  never: ['No talking in this browser', 'It cannot use the microphone here. Chrome and Safari can.'],
  old: ['Update the app to talk', 'This is an older Skiddadle app, from before it could use the microphone. Get the new one, open it, and you will be back in this game.'],
};

function TroubleSheet({ why, onClose }: { why: Trouble; onClose: () => void }) {
  if (why === 'unasked') return null;
  const [title, help] = TROUBLE[why];
  return (
    <Sheet title={title} onClose={onClose}>
      <p>{help}</p>
      <p className="aside">You can still hear people, and send messages.</p>
      {why === 'blocked' && native && <button type="button" className="slab go" onClick={() => locator.openSettings()}>Open settings</button>}
      {why === 'old' && !isIOS && LATEST_APK && <a className="slab go" href={LATEST_APK} target="_blank" rel="noreferrer">Get the new app</a>}
    </Sheet>
  );
}

// ---- who is talking ------------------------------------------------------------------

const calm = matchMedia('(prefers-reduced-motion: reduce)');

/** How loud someone is, as a row of bars that moves along. Null is me. */
function Meter({ of, bars = 7 }: { of: string | null; bars?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const levels = Array<number>(bars).fill(0);
    const id = setInterval(() => {
      levels.shift();
      levels.push(radio.loudness(of));
      [...ref.current!.children].forEach((bar, i) => ((bar as HTMLElement).style.transform = `scaleY(${0.14 + levels[i] * 0.86})`));
    }, calm.matches ? 400 : 70);
    return () => clearInterval(id);
  }, [of, bars]);
  return <span ref={ref} className="meter" aria-hidden="true">{Array.from({ length: bars }, (_, i) => <i key={i} />)}</span>;
}

/** "Bob is talking", with a meter. Nothing when nobody is. */
function OnAir({ state, talkers }: { state: StateMsg; talkers: Talker[] }) {
  const { asleep, on } = useRadio();
  if (!talkers.length) return null;
  const all = talkers.some((t) => t.to === 'all');
  // Someone talking to everyone goes first, because that may be the other side.
  const [first, ...rest] = [...talkers].sort((a, b) => Number(b.to === 'all') - Number(a.to === 'all')).map((t) => nameOf(state, t.id));
  const who = !rest.length ? first : `${first} and ${rest.length === 1 ? rest[0] : `${rest.length} more`}`;
  // A long name gives way before what it is they are doing.
  return (
    <small className={`on-air ${all ? 'all' : ''}`}>
      <Meter key={talkers[0].id} of={talkers[0].id} />
      {asleep && on ? <span>Tap to hear {who}</span> : <><span>{who}</span> <em>{rest.length ? 'are talking' : all ? 'to everyone' : 'is talking'}</em></>}
    </small>
  );
}

/** For the pocket screen, which has no buttons to put it beside. */
export function PocketTalk({ state }: { state: StateMsg }) {
  const { talkers } = useRadio();
  return <div className="pocket-talk"><OnAir state={state} talkers={talkers} /></div>;
}

export function useTalking(): Set<string> {
  return new Set(useRadio().talkers.map((t) => t.id));
}

// ---- talking ---------------------------------------------------------------------------

/**
 * Held down to talk. Once a finger is on it, only lifting that finger ends it, wherever it has slipped to.
 * A press too short for a hand comes from a screen reader, and a quick tap of a key from someone who may not be able
 * to hold one. Both switch it on, until the next press.
 */
function TalkButton({ to, label, heard, className = '', children }: {
  to: Channel; label: string; heard: string; className?: string; children?: ReactNode;
}) {
  const { to: now, mine, until, tap } = useRadio();
  const on = now === to;
  const [stays, setStays] = useState(false);
  const finger = useRef<number | null>(null);
  const downAt = useRef(0);
  const [blip, key] = [useRef(false), useRef(false)];

  useEffect(() => () => void (radio.get().to === to && radio.stop()), [to]);
  useEffect(() => {
    if (!on) setStays(false);
  }, [on]);
  const toggle = () => {
    if (on) return radio.release();
    setStays(true);
    radio.press(to);
  };
  const lift = (e: React.PointerEvent) => {
    if (finger.current !== e.pointerId) return;
    finger.current = null;
    blip.current = e.timeStamp - downAt.current < 25;
    if (blip.current) radio.stop();
    else radio.release();
  };
  const left = useClock(500);
  const seconds = Math.ceil((until - left) / 1000);
  const idle = label.replace('Hold to talk', 'Talk');
  // Two lines at most. If who to does not fit, the colour of the button still says it.
  const words = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = words.current!;
    const fit = () => {
      delete el.dataset.brief;
      const text = document.createRange();
      text.selectNodeContents(el);
      if (new Set([...text.getClientRects()].map((r) => Math.round(r.top))).size > 2) el.dataset.brief = '';
    };
    const watch = new ResizeObserver(fit);
    watch.observe(el.parentElement!);
    return () => watch.disconnect();
  }, [on, tap, label]);
  return (
    <button type="button" className={`talk hold ${className} ${on ? 'on' : ''} ${on && mine === 'lost' ? 'lost' : ''}`} aria-pressed={on}
      aria-label={on ? heard : tap ? idle : label}
      onPointerDown={(e) => {
        blip.current = false;
        if (e.button || tap || stays || finger.current !== null) return;
        finger.current = e.pointerId;
        downAt.current = e.timeStamp;
        // Not every browser can keep hold of a finger that slides away, so leaving the button is no reason to stop.
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch { /* It had already gone. */ }
        radio.press(to);
      }}
      onPointerUp={lift} onPointerCancel={lift} onLostPointerCapture={lift}
      onKeyDown={(e) => {
        if (e.key !== ' ' && e.key !== 'Enter') return;
        e.preventDefault();
        if (e.repeat || key.current) return;
        if (on) return radio.release();
        key.current = true;
        downAt.current = e.timeStamp;
        radio.press(to);
      }}
      onKeyUp={(e) => {
        if (!key.current) return;
        e.preventDefault();
        key.current = false;
        if (e.timeStamp - downAt.current < 300) setStays(true);
        else radio.release();
      }}
      onBlur={() => {
        if (key.current) radio.release();
        key.current = false;
      }}
      onClick={(e) => {
        if (tap || stays || blip.current || (e.detail === 0 && !key.current)) toggle();
        blip.current = false;
      }}
      onContextMenu={(e) => e.preventDefault()}>
      <i className="talk-mic"><Icon name={to === 'all' ? 'everyone' : 'mic'} /></i>
      <span>
        <b ref={words}>{!on ? <>{!tap && <span className="how">Hold to </span>}talk<span className="to">{label.slice('Hold to talk'.length)}</span></> : mine === 'opening' ? 'Opening the microphone' : mine === 'lost' ? 'No signal. Nobody can hear you.' : heard}</b>
        {on ? mine === 'on' && (
          <small>{seconds <= 10 ? `${Math.max(0, seconds)} seconds left` : stays || tap ? 'Press to stop' : <Meter of={null} bars={24} />}</small>
        ) : children}
      </span>
    </button>
  );
}

/** Whether voices come out of this phone, in one tap, because that can give away a hiding place. */
function RadioToggle() {
  const { on } = useRadio();
  return (
    <button type="button" className="talk-tool" aria-pressed={on} aria-label={on ? 'Radio on' : 'Radio off'} onClick={() => {
      radio.setOn(!on);
      toast(on ? 'Radio off. You will still see who is talking.' : 'Radio on. Voices come out loud.');
    }}>
      <Icon name={on ? 'radio' : 'radioOff'} /><small>{on ? 'On' : 'Off'}</small>
    </button>
  );
}

const Count = ({ n }: { n: number }) => (n ? <i className="talk-count" aria-hidden="true">{n > 9 ? '9+' : n}</i> : null);

/** The way to your own side, just above the big buttons. */
export function TalkRow({ state, onOpen }: { state: StateMsg; onOpen: (to: Channel) => void }) {
  const { game } = state;
  const role = mySide(state);
  const { talkers } = useRadio();
  const unread = useUnread(state);
  const team = mates(state).length > 0;
  const n = unread.all + (team ? unread.team : 0);
  // What was meant for one side must not go on to the other.
  useEffect(() => () => radio.stop(), [role]);
  if (game.practice) return null;
  const side = SIDES[role];
  const messages = `Messages${n ? `, ${n} new` : ''}`;
  return (
    <>
      <Asks state={state} />
      <div className={`talk-row side-${role}`}>
        {team ? (
          <TalkButton to="team" label={`Hold to talk to ${side.who}`} heard={side.heard}><OnAir state={state} talkers={talkers} /></TalkButton>
        ) : (
          <button type="button" className="talk" aria-label={messages} onClick={() => onOpen('all')}>
            <i className="talk-mic"><Icon name="say" /></i>
            <span><b>Messages</b><OnAir state={state} talkers={talkers} /></span>
            <Count n={n} />
          </button>
        )}
        <RadioToggle />
        {team && (
          <button type="button" className="talk-tool" aria-label={messages} onClick={() => onOpen('team')}>
            <Icon name="say" /><small>Messages</small><Count n={n} />
          </button>
        )}
      </div>
    </>
  );
}

/** Before and after a game there are no sides, so this is one quiet way to everyone. */
export function TalkLine({ state }: { state: StateMsg }) {
  const { game, you, players } = state;
  const { talkers } = useRadio();
  const { lines } = useNet();
  const { all } = useUnread(state);
  const [open, setOpen] = useState(false);
  if (game.practice || !players.some((p) => !p.bot && p.id !== you.id)) return null;
  const last = lines.findLast((l) => l.to === 'all');
  return (
    <div className="talk-line">
      <Asks state={state} />
      <div className="talk-row side-all">
        <button type="button" className="talk" onClick={() => setOpen(true)}>
          <i className="talk-mic"><Icon name="everyone" /></i>
          <span>
            <b>{mayAll(state) ? 'Talk to everyone' : 'Messages'}</b>
            {talkers.length ? <OnAir state={state} talkers={talkers} /> : last && <small className="last-line">{last.from === you.id ? 'You' : last.name}: {last.text}</small>}
          </span>
          <Count n={all} />
        </button>
        <RadioToggle />
      </div>
      {open && <TalkSheet state={state} start="all" onClose={() => setOpen(false)} />}
    </div>
  );
}

/** The host answers without leaving the map. One at a time. */
function Asks({ state }: { state: StateMsg }) {
  const { you, game } = state;
  const [id] = you.host ? game.floor.asking : [];
  if (!id) return null;
  return (
    <div className="asks" role="group" aria-label={`${nameOf(state, id)} wants to talk to everyone`}>
      <p><b>{nameOf(state, id)}</b> wants to talk to everyone</p>
      <button type="button" className="button" onClick={() => net.send({ t: 'grant', id, ok: false })}>No</button>
      <button type="button" className="button yes" onClick={() => net.send({ t: 'grant', id, ok: true })}>Allow</button>
    </div>
  );
}

// ---- messages ----------------------------------------------------------------------------

/** Lifts the sheet clear of the keyboard on iPhones, which lay it over the page. */
function useKeyboardRoom() {
  useLayoutEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const root = document.documentElement.style;
    // Zooming in on the page makes the view smaller too, and is not a keyboard.
    const fit = () => root.setProperty('--keys', `${Math.max(0, Math.round(document.documentElement.clientHeight - view.height * view.scale - (view.scale > 1.01 ? 0 : view.offsetTop)))}px`);
    for (const type of ['resize', 'scroll']) view.addEventListener(type, fit);
    fit();
    return () => {
      for (const type of ['resize', 'scroll']) view.removeEventListener(type, fit);
      root.removeProperty('--keys');
    };
  }, []);
}

/** Everything people write, and the button for talking to everyone, which must never be mistaken for the team's. */
export function TalkSheet({ state, start, onMark, onClose }: {
  state: StateMsg; start: Channel; onMark?: () => void; onClose: () => void;
}) {
  const { you, game, marks } = state;
  const { lines } = useNet();
  const { talkers } = useRadio();
  const unread = useUnread(state);
  const [to, setTo] = useState<Channel>(start);
  const sides = playing(state) && (to === 'team' || mates(state).length > 0);
  const shown = lines.filter((l) => l.to === to);
  useKeyboardRoom();

  // Whatever was being typed was meant for the old side.
  const role = mySide(state);
  const was = useRef(role);
  useEffect(() => {
    if (was.current !== role) onClose();
  }, [role]);
  const latest = shown.at(-1)?.id ?? 0;
  useEffect(() => markRead(game.code, to, latest), [to, latest]);
  useEffect(() => {
    reading = to;
    return () => void (reading = null);
  }, [to]);

  const call = (text: string) => {
    if (!net.send({ t: 'text', to: 'team', text })) toast(NO_SIGNAL);
    onClose();
  };
  const side = SIDES[role];
  const tab = (name: string, n: number) => (n ? `${name}, ${n} new` : name);
  return (
    <Sheet title="Messages" onClose={onClose} className={`talk-sheet ${to === 'all' ? 'to-all' : `side-${role}`}`}>
      {sides && (
        <Segmented label="Who to" value={to} onChange={setTo}
          options={[{ value: 'team', label: tab(side.tab, to === 'team' ? 0 : unread.team) }, { value: 'all', label: tab('Everyone', to === 'all' ? 0 : unread.all) }]} />
      )}
      {to === 'all' ? <Floor state={state} /> : role !== 'out' && !game.pause && (
        <div className="quick">
          <button type="button" onClick={onMark}><Icon name="flag" size={20} /> Mark a spot</button>
          {marks[you.id] && <button type="button" onClick={() => { net.send({ t: 'mark', at: null }); onClose(); }}><Icon name="close" size={20} /> Take my mark away</button>}
          {Object.values(SAYINGS[role]).map((text) => <button key={text} type="button" onClick={() => call(text)}>{text}</button>)}
        </div>
      )}
      {/* Keyed so that nothing on one side of the tabs is ever left behind on the other. */}
      <Lines key={`lines-${to}`} state={state} lines={shown} talkers={to === 'all' && mayAll(state) ? NOBODY : talkers}
        empty={to === 'all' ? 'Nothing written to everyone yet.' : `Only ${side.who} can read what you write here.`} />
      {(to === 'team' || mayAll(state)) && <Writer key={`writer-${to}`} to={to} label={to === 'all' ? 'Write to everyone' : `Write to ${side.who}`} />}
    </Sheet>
  );
}

function Lines({ state, lines, talkers, empty }: { state: StateMsg; lines: Line[]; talkers: Talker[]; empty: string }) {
  const { you, players } = state;
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = box.current!;
    const end = () => (list.scrollTop = list.scrollHeight);
    end();
    // The newest stays in view when the keyboard comes up, too.
    const room = new ResizeObserver(end);
    room.observe(list);
    return () => room.disconnect();
  }, [lines.length, talkers.length]);
  const caughtAt = players.find((p) => p.id === you.id)?.caughtAt ?? 0;
  const turned = you.role === 'hunter' ? caughtAt : 0;
  return (
    <div ref={box} className="line-box" role="log" aria-label="Messages" tabIndex={0}>
      {!lines.length && <p className="aside">{empty}</p>}
      <ol>
        {lines.map((l, i) => {
          const from = players.find((p) => p.id === l.from);
          const role = from ? sideOf(from) : 'out';
          // What the runners wrote stays with whoever they wrote it to, even once they hunt.
          const before = l.to === 'team' && l.at < turned;
          return (
            <li key={l.id} className={l.from === you.id ? 'mine' : ''}>
              {l.to === 'team' && !before && i > 0 && lines[i - 1].at < turned && <p className="turned">You are a hunter now</p>}
              <i className={`mark ${before ? 'runner' : role}`} />
              <b>{l.from === you.id ? 'You' : l.name}</b>
              <time dateTime={new Date(l.at).toISOString()}>{new Date(l.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
              <p>{l.text}</p>
            </li>
          );
        })}
      </ol>
      <OnAir state={state} talkers={talkers} />
    </div>
  );
}

function Writer({ to, label }: { to: Channel; label: string }) {
  const [text, setText] = useState('');
  const sent = useRef({ words: '', at: 0 });
  // The server turns it down if it comes too soon after the last. Give the words back.
  useEffect(() => net.onError(() => {
    const { words, at } = sent.current;
    if (Date.now() - at < 3000) setText((now) => now || words);
    sent.current.at = 0;
  }), []);
  const send = () => {
    const words = text.trim();
    if (!words) return;
    if (!net.send({ t: 'text', to, text: words })) return toast(NO_SIGNAL);
    sent.current = { words, at: Date.now() };
    setText('');
  };
  return (
    <form className="writer" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <textarea rows={1} value={text} maxLength={LINE_LENGTH} aria-label={label} placeholder={label} enterKeyHint="send" autoComplete="off"
        onChange={(e) => setText(e.target.value.replace(/\n/g, ' '))}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          send();
        }} />
      <button type="submit" className="button" disabled={!text.trim()}>Send</button>
    </form>
  );
}

/** Talking to everyone: the button for those who may, and a way to ask for the rest. */
function Floor({ state }: { state: StateMsg }) {
  const { you, game } = state;
  const { talkers } = useRadio();
  const { speakers, asking } = game.floor;
  const host = nameOf(state, game.hostId);
  const ask = (on: boolean) => net.send({ t: 'ask', on }) || toast(NO_SIGNAL);
  return (
    <div className="floor">
      {mayAll(state) ? (
        <TalkButton to="all" className="all" label="Hold to talk to everyone" heard="Everyone can hear you"><OnAir state={state} talkers={talkers} /></TalkButton>
      ) : asking.includes(you.id) ? (
        <div className="floor-row">
          <p><b>Asked.</b> {host} can let you talk to everyone.</p>
          <button type="button" className="button" onClick={() => ask(false)}>Never mind</button>
        </div>
      ) : (
        <button type="button" className="button ask" onClick={() => ask(true)}><Icon name="everyone" /> Ask to talk to everyone</button>
      )}
      {playing(state) && <p className="aside">Both sides hear and read this.</p>}
      {you.host && asking.map((id) => (
        <div key={id} className="floor-row">
          <p><b>{nameOf(state, id)}</b> wants to talk to everyone</p>
          <button type="button" className="button" onClick={() => net.send({ t: 'grant', id, ok: false })}>No</button>
          <button type="button" className="button yes" onClick={() => net.send({ t: 'grant', id, ok: true })}>Allow</button>
        </div>
      ))}
      {you.host && speakers.filter((id) => id !== you.id).map((id) => (
        <div key={id} className="floor-row">
          <p><b>{nameOf(state, id)}</b> can talk to everyone</p>
          <button type="button" className="button" onClick={() => net.send({ t: 'grant', id, ok: false })}>Take it back</button>
        </div>
      ))}
    </div>
  );
}

// ---- in the menu ---------------------------------------------------------------------------

/** Beside the other sound switches. */
export function RadioTools() {
  const { on, tap } = useRadio();
  return (
    <div className="menu-tools stacked radio-tools">
      <button type="button" className="button" onClick={() => {
        radio.setOn(!on);
        if (!on) toast('Voices come out loud. Use earphones if you are hiding.');
      }}>
        <Icon name={on ? 'radio' : 'radioOff'} /> {on ? 'Radio on' : 'Radio off'}
      </button>
      <button type="button" className="button" onClick={() => {
        radio.setTap(!tap);
        toast(tap ? 'Hold the button down while you talk' : 'Tap once to talk, and again to stop');
      }}>
        <Icon name="mic" /> {tap ? 'Talk by tapping' : 'Talk by holding'}
      </button>
    </div>
  );
}
