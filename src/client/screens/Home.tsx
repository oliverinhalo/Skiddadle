import { type FormEvent, useEffect, useRef, useState } from 'react';
import { CODE_LENGTH, NAME_LENGTH, cleanCode, isCode } from '../../shared/protocol';
import { type AppUpdate, dismissPermission, updateApp, useAppUpdate } from '../appUpdate';
import { net, useNet } from '../net';
import { APK_URL, iPhoneBrowser, isIOS, native, store } from '../platform';
import { Wordmark } from '../ui/Wordmark';
import { Icon } from '../ui/icons';
import { IconButton, Sheet } from '../ui/kit';
import { toggleTheme, useTheme } from '../ui/theme';
import { startChase } from './chase';
import { YourRecord } from './Record';

export function Home() {
  const { code, link, bye } = useNet();
  const theme = useTheme();
  const canvas = useRef<HTMLCanvasElement>(null);
  const update = useAppUpdate();
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const [open, setOpen] = useState<'help' | 'start' | 'join' | 'iphone' | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => startChase(canvas.current!, () => themeRef.current), []);

  const [unfinished, setUnfinished] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    if (!code) void net.unfinished().then((found) => here && setUnfinished(found));
    return () => {
      here = false;
    };
  }, [code]);

  const returning = !!code && link !== 'idle' && !!net.token(code);

  const make = async (name: string, practice: boolean) => {
    setProblem('');
    setBusy(true);
    try {
      await net.create(name, practice);
    } catch (e) {
      setProblem(explain(e));
    }
    setBusy(false);
  };

  return (
    <main className="home">
      <header className="home-head">
        <Wordmark />
        <p className="lede">Hide and seek, all over town.</p>
        <IconButton icon={theme === 'night' ? 'sun' : 'moon'} label={theme === 'night' ? 'Day colours' : 'Night colours'} onClick={toggleTheme} />
      </header>
      <div className="chase-box"><canvas ref={canvas} className="chase" aria-hidden="true" /></div>
      <section className="home-foot">
        {(bye || problem) && <p className="notice" role="alert">{problem || bye}</p>}
        {returning ? (
          <div className="rejoin">
            <p role="status">Getting you back into <b className="code">{code}</b></p>
            <button type="button" className="text-button" onClick={() => net.visit(null)}>Cancel</button>
          </div>
        ) : code ? <JoinForm key={code} code={code} /> : <>
          <YourRecord />
          {update && <UpdateLine update={update} />}
          <div className="slabs">
            {unfinished && (
              <button type="button" className="slab back" onClick={() => net.visit(unfinished)}>
                Back to game {unfinished} <Icon name="arrow" size={22} turn={90} />
              </button>
            )}
            <button type="button" className="slab go" disabled={busy}
              onClick={() => (savedName() ? void make(savedName(), false) : setOpen('start'))}>
              {busy ? 'Making your game' : 'Start a game'} <Icon name="arrow" size={22} turn={90} />
            </button>
            <button type="button" className="slab ink" disabled={busy} onClick={() => setOpen('join')}>
              Join a game <Icon name="arrow" size={22} turn={90} />
            </button>
          </div>
          <nav className="home-links">
            <button type="button" className="text-button" disabled={busy} onClick={() => make(savedName() || 'Player 1', true)}>Play against bots</button>
            <button type="button" className="text-button" onClick={() => setOpen('help')}>How to play</button>
            {iPhoneBrowser && <button type="button" className="text-button" onClick={() => setOpen('iphone')}>iPhone app</button>}
            {APK_URL && <a className="text-button" href={APK_URL}>Android app</a>}
          </nav>
        </>}
      </section>
      {open === 'help' && <Help onClose={() => setOpen(null)} />}
      {open === 'iphone' && (
        <Sheet title="Put it on your iPhone" onClose={() => setOpen(null)}>
          <ol className="steps">
            <li><span><b>Tap Share</b> <Icon name="share" size={20} /> in Safari. If you cannot see it, look under the three dots.</span></li>
            <li><span><b>Choose Add to Home Screen.</b> You may need to scroll down.</span></li>
            <li><span><b>Open Skiddadle from its new icon.</b> It fills the screen, like any other app.</span></li>
          </ol>
          <p className="aside">Keep the screen on during a game. iPhones stop a web page sharing your location when they lock.</p>
        </Sheet>
      )}
      {open === 'join' && <JoinSheet onClose={() => setOpen(null)} />}
      {open === 'start' && (
        <Sheet title="Start a game" onClose={() => setOpen(null)}>
          <NameForm action="Make the game" onDone={(name) => { setOpen(null); void make(name, false); }} />
        </Sheet>
      )}
    </main>
  );
}

/** Android app only: a newer version of the app itself is out. */
function UpdateLine({ update }: { update: AppUpdate }) {
  if (update.step === 'byHand') {
    return (
      <a className="update-line" href={update.url} target="_blank" rel="noreferrer">
        <span><b>Get the new app</b><small>Do this once. After that it updates itself.</small></span>
        <Icon name="arrow" size={22} turn={180} />
      </a>
    );
  }
  if (update.step === 'getting' || update.step === 'installing') {
    return (
      <div className="update-line">
        <span><b>{update.step === 'getting' ? `Getting the update, ${update.percent}%` : 'Installing the update'}</b>
          <small>The app will close. Open it again to play.</small></span>
        <i role="progressbar" aria-label="Update" aria-valuenow={update.step === 'getting' ? update.percent : 100}
          style={{ transform: `scaleX(${update.step === 'getting' ? update.percent / 100 : 1})` }} />
      </div>
    );
  }
  return <>
    <button type="button" className="update-line" onClick={() => updateApp()}>
      <span><b>Update the app</b><small>{update.step === 'ready' && update.quiet ? 'Or leave it, and it updates when you put the app away.' : 'It takes a few seconds.'}</small></span>
      <Icon name="arrow" size={22} turn={180} />
    </button>
    {update.step === 'permission' && (
      <Sheet title="Let it update itself" onClose={dismissPermission}>
        <ol className="steps">
          <li><span><b>Switch on Allow from this source</b> on the page that opens next.</span></li>
          <li><span><b>Come back here.</b> The update starts by itself.</span></li>
        </ol>
        <p className="aside">You only do this once.</p>
        <button type="button" className="slab go" onClick={() => updateApp(true)}>Open that page <Icon name="arrow" size={22} turn={90} /></button>
      </Sheet>
    )}
  </>;
}

const explain = (e: unknown) =>
  e instanceof TypeError ? 'Could not reach the server. Check your signal.' : (e as Error).message;

export function NameForm({ action, onDone }: { action: string; onDone: (name: string) => void }) {
  const [name, setName] = useState(savedName);
  const [problem, setProblem] = useState('');
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      if (!name.trim()) return setProblem('Add your name so people know who you are.');
      store.set('name', name.trim());
      onDone(name.trim());
    }}>
      <NameField value={name} onChange={setName} autoFocus />
      {problem && <p className="problem" role="alert">{problem}</p>}
      <button className="slab go">{action} <Icon name="arrow" size={22} turn={90} /></button>
    </form>
  );
}

function NameField({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <label className="field">
      <span>Your name</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} maxLength={NAME_LENGTH} autoFocus={autoFocus}
        autoComplete="nickname" autoCapitalize="words" enterKeyHint="done" placeholder="What friends call you" />
    </label>
  );
}

const savedName = () => store.get('name', '');

function JoinForm({ code }: { code: string }) {
  const { link } = useNet();
  const [name, setName] = useState(savedName);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    net.exists(code).then(
      (ok) => !ok && setProblem(`There is no game with the code ${code}. Check it with the host.`),
      () => {},
    );
  }, [code]);
  const join = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setProblem('Add your name so people know who you are.');
    store.set('name', name.trim());
    setProblem('');
    net.join(name);
  };
  return (
    <form onSubmit={join}>
      <div className="home-join">
        <p className="joining">You are joining <b className="code">{code}</b></p>
        <NameField value={name} onChange={setName} autoFocus={!name} />
        {problem && <p className="problem" role="alert">{problem}</p>}
      </div>
      <button className="slab go" disabled={link !== 'idle'}>{link === 'idle' ? 'Join game' : 'Joining'} <Icon name="arrow" size={22} turn={90} /></button>
      <nav className="home-links">
        <button type="button" className="text-button" onClick={() => net.visit(null)}>Use a different code</button>
      </nav>
    </form>
  );
}

function JoinSheet({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState(savedName);
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const join = async (e: FormEvent) => {
    e.preventDefault();
    if (!isCode(code)) return setProblem(`Codes have ${CODE_LENGTH} letters and no vowels.`);
    if (!name.trim()) return setProblem('Add your name so people know who you are.');
    store.set('name', name.trim());
    setProblem('');
    setBusy(true);
    try {
      if (!(await net.exists(code))) throw new Error(`There is no game with the code ${code}.`);
      net.visit(code);
      if (!net.token(code)) net.join(name);
    } catch (err) {
      setProblem(explain(err));
    }
    setBusy(false);
  };

  return (
    <Sheet title="What is the code?" onClose={onClose}>
      <form onSubmit={join}>
        <label className="cells">
          <input value={code} onChange={(e) => { setCode(cleanCode(e.target.value)); setProblem(''); }}
            aria-label="Game code" autoFocus autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false}
            inputMode="text" enterKeyHint="next"
            // Room for a whole pasted link; cleanCode finds the code in it.
            maxLength={200} />
          {Array.from({ length: CODE_LENGTH }, (_, i) => (
            <i key={i} className={i === Math.min(code.length, CODE_LENGTH - 1) ? 'next' : code[i] ? 'full' : ''}>{code[i]}</i>
          ))}
        </label>
        <NameField value={name} onChange={setName} />
        {problem && <p className="problem" role="alert">{problem}</p>}
        <button className="slab go" disabled={busy}>Join <Icon name="arrow" size={22} turn={90} /></button>
      </form>
    </Sheet>
  );
}

function Help({ onClose }: { onClose: () => void }) {
  return (
    <Sheet title="How to play" onClose={onClose}>
      <ol className="steps">
        <li><span><b>Gather.</b> One person starts a game and shares the code. Everyone else joins on their phone.</span></li>
        <li><span><b>Draw the zone.</b> The host marks where you can play: a circle, or any shape they tap out.</span></li>
        <li><span><b>Scatter.</b> Runners get a head start. Hunters wait.</span></li>
        <li><span><b>Hunt.</b> Every few minutes a ping shows hunters where each runner is at that moment. Runners see the hunters live.</span></li>
        <li><span><b>Close in.</b> The zone keeps shrinking. Stay outside too long and hunters see you live.</span></li>
        <li><span><b>Grab supply drops.</b> They land in the zone, and the first player there gets a power-up.</span></li>
        <li><span><b>Stick together.</b> Hold the button to talk to your side, or write if you need to keep quiet. The other side gets none of it.</span></li>
        <li><span><b>Follow the compass.</b> It points to the nearest player or objective, and turns with your phone.</span></li>
        <li><span><b>Catch.</b> Touch a runner, then type the 4 digits on their screen. If anyone is still free when time is up, the runners win.</span></li>
        <li><span><b>Mix it up.</b> The host can add objectives for the runners to reach in time, give the hunters only a compass to go by, or let runners set caught friends free.</span></li>
      </ol>
      {!native && (
        <p className="aside">
          {isIOS
            ? 'Keep the screen on during a game. iPhones stop a web page sharing your location when they lock.'
            : 'Keep this page open with the screen on during a game. Browsers stop sharing your location when the phone locks. The Android app keeps going in your pocket.'}
        </p>
      )}
      <p className="aside">Look up when you cross roads, and stay off private land.</p>
    </Sheet>
  );
}
