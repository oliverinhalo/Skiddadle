import { type FormEvent, useEffect, useRef, useState } from 'react';
import { CODE_LENGTH, NAME_LENGTH, cleanCode, isCode } from '../../shared/protocol';
import { net, useNet } from '../net';
import { APK_URL, isIOS, native, store } from '../platform';
import { IconButton, Sheet } from '../ui/kit';
import { toggleTheme, useTheme } from '../ui/theme';
import { startChase } from './chase';

export function Home() {
  const { code, link, bye } = useNet();
  const theme = useTheme();
  const canvas = useRef<HTMLCanvasElement>(null);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const [help, setHelp] = useState(false);

  useEffect(() => startChase(canvas.current!, () => themeRef.current), []);

  const returning = !!code && link !== 'idle' && !!net.token(code);

  return (
    <main className="home">
      <canvas ref={canvas} className="chase" aria-hidden="true" />
      <div className="home-top">
        <IconButton icon={theme === 'night' ? 'sun' : 'moon'} label={theme === 'night' ? 'Day colours' : 'Night colours'} onClick={toggleTheme} />
      </div>
      <section className="home-panel">
        <h1 className="wordmark">Skiddadle</h1>
        <p className="lede">Hide and seek across the whole neighbourhood, on a live map.</p>
        {bye && <p className="notice" role="alert">{bye}</p>}
        {returning ? (
          <div className="rejoin">
            <p>Getting you back into <b className="code">{code}</b></p>
            <button type="button" className="button quiet" onClick={() => net.visit(null)}>Cancel</button>
          </div>
        ) : code ? <JoinForm key={code} code={code} /> : <StartForm />}
        <div className="home-links">
          <button type="button" className="text-button" onClick={() => setHelp(true)}>How to play</button>
          {APK_URL && <a className="text-button" href={APK_URL}>Get the Android app</a>}
        </div>
      </section>
      {help && <Help onClose={() => setHelp(false)} />}
    </main>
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
      <p className="joining">Joining <b className="code">{code}</b></p>
      <NameField value={name} onChange={setName} autoFocus={!name} />
      {problem && <p className="problem" role="alert">{problem}</p>}
      <button className="button primary" disabled={link !== 'idle'}>{link === 'idle' ? 'Join game' : 'Joining'}</button>
      <button type="button" className="button quiet" onClick={() => net.visit(null)}>Use a different code</button>
    </form>
  );
}

function StartForm() {
  const [name, setName] = useState(savedName);
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState<'' | 'join' | 'host' | 'practice'>('');

  const attempt = async (what: 'join' | 'host' | 'practice', run: () => Promise<void>) => {
    if (!name.trim() && what !== 'practice') return setProblem('Add your name first.');
    if (name.trim()) store.set('name', name.trim());
    setProblem('');
    setBusy(what);
    try {
      await run();
    } catch (e) {
      setProblem(e instanceof TypeError ? 'Could not reach the server. Check your signal.' : (e as Error).message);
    }
    setBusy('');
  };

  const join = (value: string) =>
    attempt('join', async () => {
      if (!(await net.exists(value))) throw new Error(`There is no game with the code ${value}.`);
      net.visit(value);
      if (!net.token(value)) net.join(name);
    });

  return (
    <>
      <NameField value={name} onChange={setName} />
      <form className="join" onSubmit={(e) => {
        e.preventDefault();
        if (isCode(code)) void join(code);
        else setProblem(`Codes have ${CODE_LENGTH} letters and no vowels.`);
      }}>
        <label className="field code-field">
          <span>Game code</span>
          <span className="cells">
            <input value={code} onChange={(e) => { setCode(cleanCode(e.target.value)); setProblem(''); }}
              autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false} inputMode="text" enterKeyHint="go"
              // Room for a whole pasted link; cleanCode finds the code in it.
              maxLength={200} />
            {Array.from({ length: CODE_LENGTH }, (_, i) => (
              <i key={i} className={i === code.length ? 'next' : code[i] ? 'full' : ''}>{code[i]}</i>
            ))}
          </span>
        </label>
        <button className="button join-go" disabled={!!busy}>Join</button>
      </form>
      {problem && <p className="problem" role="alert">{problem}</p>}
      <button type="button" className="button primary" disabled={!!busy}
        onClick={() => attempt('host', () => net.create(name, false))}>
        {busy === 'host' ? 'Making your game' : 'Start a new game'}
      </button>
      <button type="button" className="button quiet" disabled={!!busy}
        onClick={() => attempt('practice', () => net.create(name.trim() || 'Player 1', true))}>
        Play against bots
      </button>
    </>
  );
}

function Help({ onClose }: { onClose: () => void }) {
  return (
    <Sheet title="How to play" onClose={onClose}>
      <ol className="steps">
        <li><b>Gather.</b> One person starts a game and shares the code. Everyone else joins on any phone.</li>
        <li><b>Draw the zone.</b> The host marks where you can play: a circle, or any shape they tap out.</li>
        <li><b>Scatter.</b> Runners get a head start. Hunters wait.</li>
        <li><b>Hunt.</b> Every few minutes hunters are sent a snapshot of where each runner is. Runners watch the hunters live.</li>
        <li><b>Close in.</b> The zone keeps shrinking. Stay outside too long and hunters see you live.</li>
        <li><b>Grab the drops.</b> Supply drops land in the zone. The first player there gets a power-up, but the other side is told it has gone.</li>
        <li><b>Catch.</b> Tag a runner, then type the code on their screen. Last until time is up and the runners win.</li>
      </ol>
      {!native && (
        <p className="aside">
          {isIOS
            ? 'On iPhone, tap Share, then Add to Home Screen, to play full screen. Keep the screen on during a game: Safari stops sharing your location when it locks.'
            : 'Keep Skiddadle open with the screen on during a game. Browsers stop sharing your location when the phone locks. The Android app keeps going in your pocket.'}
        </p>
      )}
      <p className="aside">Look up when you cross roads, and stay off private land.</p>
    </Sheet>
  );
}
