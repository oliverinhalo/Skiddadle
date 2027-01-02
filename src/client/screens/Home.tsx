import { type FormEvent, type SyntheticEvent, Suspense, lazy, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CODE_LENGTH, type GameInfo, NAME_LENGTH, cleanCode, isCode } from '../../shared/protocol';
import { ACCOUNT_TITLE, LEGAL_MENU, REPO_URL, SITE_NAME } from '../../shared/vars';
import { type AppUpdate, dismissPermission, updateApp, useAppUpdate } from '../appUpdate';
import { canDraw } from '../map/can';
import { type Mine, lostAnswer, net, useNet } from '../net';
import { capital, dayAndTime } from '../plans';
import { awaited, needsPass, refreshAccount, useAccount } from '../account';
import { APK_URL, Shell, androidAppLink, appLink, iPhoneBrowser, isIOS, mayScan, native, shellCan, store, triedApp } from '../platform';
import { Wordmark } from '../ui/Wordmark';
import { aboutGame } from '../ui/format';
import { Icon } from '../ui/icons';
import { Busy, Colours, IconButton, Loading, Problem, QrCode, Sheet, toast, useWrong } from '../ui/kit';
import { MapLook } from '../ui/MapLook';
import { VERSION, part, rest } from '../update';
import { NoMap } from './NoMap';
import { PastGames } from './Record';
import { Reel, SCENES } from './Reel';
import { Scanner } from './Scan';
import { AccountSheet } from './Account';
import { TellUs } from './TellUs';
import './home.css';

/** Only for whoever runs the site, so nobody else has to load it. */
const Admin = lazy(part(() => import('./Admin')));

/** At a computer, where nobody can play. */
const desk = matchMedia('(min-width: 900px) and (min-height: 700px) and (hover: hover) and (pointer: fine)');
const useDesk = () => useSyncExternalStore((fn) => {
  desk.addEventListener('change', fn);
  return () => desk.removeEventListener('change', fn);
}, () => desk.matches);

export function Home() {
  const { code: there, link, bye } = useNet();
  const { account } = useAccount();
  const update = useAppUpdate();
  const [open, setOpen] = useState<'help' | 'start' | 'join' | 'iphone' | 'account' | 'admin' | 'more' | 'tell' | null>(
    () => (new URLSearchParams(location.search).has('payment') || (!account && awaited()?.open) ? 'account' : null),
  );
  const [problem, setProblem] = useState('');
  const [asking, setBusy] = useState(false);
  /** My new game has its code, and I am on my way in. Until then this screen stays, and not the one to join somebody else's. */
  const [mine, setMine] = useState(false);
  const busy = asking || mine;
  const code = busy ? null : there;
  useEffect(() => {
    if (!mine) return;
    if (!there || link === 'idle') return setMine(false);
    // With a poor signal there should be a way out.
    const timer = setTimeout(() => setMine(false), 6000);
    return () => clearTimeout(timer);
  }, [mine, there, link === 'idle']);
  /** Whoever wanted to start a game and first needs an account or a pass. It is made as soon as they have one. */
  const [wanted, setWanted] = useState<string | null>(() => (open === 'account' && awaited()?.hosting && savedName()) || null);
  const atDesk = useDesk();
  /** The card in the middle, which the line under the headline is about. */
  const [scene, setScene] = useState(0);

  useEffect(() => {
    const look = () => void refreshAccount().catch(() => {});
    look();
    // Back from paying in another app, or from another phone. Whoever has no account here has nothing to look for.
    const seen = () => void (document.hidden || !account?.id || look());
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [account?.id]);

  const [{ on: unfinished, planned }, setGames] = useState<{ on: Mine | null; planned: Mine[] }>({ on: null, planned: [] });
  useEffect(() => {
    let here = !code;
    void (async () => {
      // Somebody whose phone closed the page during a game needs the way back in, also if the signal is poor.
      for (let tries = 0; here; tries++) {
        const found = await net.unfinished();
        if (!here) return;
        setGames(found);
        if (found.sure) return;
        await rest(tries);
      }
    })();
    return () => void (here = false);
  }, [code]);

  const returning = !!code && link !== 'idle' && !!net.token(code);

  const make = async (name: string, practice: boolean) => {
    if (busy) return;
    setProblem('');
    setBusy(true);
    try {
      await net.create(name, practice);
      setMine(true);
    } catch (e) {
      if (needsPass(e)) {
        setWanted(name);
        setOpen('account');
      } else setProblem(explain(e));
    }
    setBusy(false);
  };

  // Better now than after they have joined. It takes a moment, which the first picture does not wait for.
  const [blind, setBlind] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setBlind(!canDraw()), 300);
    return () => clearTimeout(id);
  }, []);

  const start = () => (savedName() ? void make(savedName(), false) : setOpen('start'));

  const closeAccount = () => {
    setOpen(null);
    setWanted(null);
  };

  /** Something to sort out first, in a card of its own. */
  const card = blind || !!code;
  const notice = (bye || problem) && (
    <div className="notice"><p role="alert">{problem || bye}</p>
      {bye && !problem && <IconButton icon="close" label="Dismiss" className="small" onClick={() => net.dismissBye()} />}
    </div>
  );

  return (
    <main className="home">
      <header className="home-head">
        <div className="home-name">
          <Wordmark />
          {VERSION && <small><span className="unseen">Version </span><span aria-hidden="true">v</span>{VERSION}</small>}
        </div>
        {!code && <nav className="home-links">
          <IconButton icon="person" label={account ? `Signed in as ${account.name}` : ACCOUNT_TITLE} onClick={() => setOpen('account')} />
          <IconButton icon="more" label="More" onClick={() => setOpen('more')} />
        </nav>}
      </header>
      <Reel busy={busy} onScene={setScene} />
      {card ? (
        <section className="home-card">
          {notice}
          {!code ? <NoMap onIndoors={start} onJoin={() => setOpen('join')} /> : returning ? (
            <div className="rejoin">
              <p role="status"><Busy>Getting you back into</Busy> <b className="code">{code}</b></p>
              <button type="button" className="button" onClick={() => net.visit(null)}>Cancel</button>
            </div>
          ) : <JoinForm key={code} code={code} blind={blind} />}
        </section>
      ) : (
        <section className="home-foot">
          <div className="home-what">
            <p className="headline">Ready or not, here they come.</p>
            <p className="unseen">{SCENES.join(' ')}</p>
            <p key={scene} className="home-scene" aria-hidden="true">{SCENES[scene]}</p>
          </div>
          {notice}
          {update ? <UpdateLine update={update} /> : <LinksLine />}
          {planned.slice(0, 3).map(({ code, at, host }) => (
            <button key={code} type="button" className="planned" onClick={() => net.visit(code)}>
              <Icon name="clock" />
              <span><b>{capital(dayAndTime(at, net.now()))}</b><small>{host && `${host}’s game, `}{code}</small></span>
              <Icon name="chevron" turn={-90} />
            </button>
          ))}
          <div className="home-main">
            {unfinished && <button type="button" className="slab go wide" onClick={() => net.visit(unfinished.code)}>Back to game {unfinished.code}</button>}
            <button type="button" className={`slab ${unfinished ? '' : 'go wide'}`} disabled={busy}
              onClick={start}>
              {busy ? <Busy>Making your game</Busy> : 'Start a game'}
            </button>
            <button type="button" className="slab" disabled={busy} onClick={() => setOpen('join')}>Join a game</button>
            <button type="button" className={`slab ${unfinished ? 'wide' : ''}`} disabled={busy} onClick={() => void make(savedName() || 'Player 1', true)}>Play against bots</button>
          </div>
          <PastGames />
        </section>
      )}
      {atDesk && !native && !code && (
        <aside className="home-phone">
          <QrCode text={location.origin} label={`QR code to open ${SITE_NAME} on your phone`} />
          <p><b>Scan to play</b> It’s a phone game. Point your camera here, then go outside.</p>
        </aside>
      )}
      {open === 'help' && <Help onClose={() => setOpen(null)} />}
      {open === 'more' && <Sheet title="More" onClose={() => setOpen(null)}>
        <button type="button" className="menu-row" onClick={() => setOpen('help')}>How to play <Icon name="chevron" turn={-90} /></button>
        {iPhoneBrowser && <button type="button" className="menu-row" onClick={() => setOpen('iphone')}>iPhone app <Icon name="chevron" turn={-90} /></button>}
        {APK_URL && <>
          <a className="menu-row" href={androidAppLink()}>Open the Android app <Icon name="chevron" turn={-90} /></a>
          <a className="menu-row" href={APK_URL} download>Download the Android app <Icon name="save" /></a>
        </>}
        <button type="button" className="menu-row" onClick={() => setOpen('tell')}>Something wrong? Tell us <Icon name="chevron" turn={-90} /></button>
        {account?.admin && <button type="button" className="menu-row" onClick={() => setOpen('admin')}>Admin panel <Icon name="chevron" turn={-90} /></button>}
        <Colours />
        <MapLook />
        {VERSION && <a className="menu-row" href={`${REPO_URL}/releases`} target="_blank" rel="noopener noreferrer">What’s new <span className="count">v{VERSION}</span></a>}
        {LEGAL_MENU.map(({ href, label }) => (
          <a key={href} className="menu-row" href={href} target="_blank" rel="noopener noreferrer">{label}</a>
        ))}
        <a className="menu-row" href={REPO_URL} target="_blank" rel="noopener noreferrer">Source code on GitHub</a>
      </Sheet>}
      {open === 'iphone' && (
        <Sheet title="Put it on your iPhone" onClose={() => setOpen(null)}>
          <ol className="steps">
            <li><span><b>Tap Share</b> <Icon name="share" size={20} /> in Safari. If you cannot see it, look under the three dots.</span></li>
            <li><span><b>Choose Add to Home Screen.</b> You may need to scroll down.</span></li>
            <li><span><b>Open {SITE_NAME} from its new icon.</b> It fills the screen, like any other app.</span></li>
          </ol>
          <p className="aside">Keep the screen on during a game. iPhones stop a web page sharing your location when they lock.</p>
        </Sheet>
      )}
      {open === 'tell' && <TellUs email={account?.email ?? ''} onClose={() => setOpen(null)} />}
      {open === 'join' && <JoinSheet onClose={() => setOpen(null)} />}
      {open === 'admin' && <Sheet title="Admin panel" onClose={() => setOpen('more')}><Suspense fallback={<Loading label="Loading" />}><Admin /></Suspense></Sheet>}
      {open === 'account' && <AccountSheet hosting={wanted !== null} onClose={closeAccount} onReady={() => {
        const name = wanted;
        closeAccount();
        if (name !== null) void make(name, false);
        else if (savedName()) void make(savedName(), false);
        else setOpen('start');
      }} />}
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
        <Icon name="save" size={22} />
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
      <Icon name="save" size={22} />
    </button>
    {update.step === 'permission' && (
      <Sheet title="Let it update itself" onClose={dismissPermission}>
        <ol className="steps">
          <li><span><b>Switch on Allow from this source</b> on the page that opens next.</span></li>
          <li><span><b>Come back here.</b> The update starts by itself.</span></li>
        </ol>
        <p className="aside">You only do this once.</p>
        <button type="button" className="slab go" onClick={() => updateApp(true)}>Open that page</button>
      </Sheet>
    )}
  </>;
}

/** Newer Androids check with the website before links may open here. That takes a moment after the app is installed. */
const PATIENCE = 10 * 60_000;

/** Android app only: links to a game, and the code to scan, open a browser. One look at the settings, and it is not brought up again. */
function LinksLine() {
  const [shut, setShut] = useState(false);
  useEffect(() => {
    if (!shellCan('links') || store.get('links.asked', false)) return;
    void Shell.links().then(({ open }) => {
      const since = store.get<number | null>('links.shut', null);
      if (open !== (since === null)) store.set('links.shut', open ? null : Date.now());
      setShut(!open && since !== null && Date.now() - since > PATIENCE);
    }).catch(() => {});
  }, []);
  if (!shut) return null;
  return (
    <button type="button" className="update-line" onClick={() => {
      store.set('links.asked', true);
      Shell.allowLinks().then(({ open }) => {
        setShut(false);
        if (open) toast('Links to a game open here now.');
      }, () => toast(`Your phone could not open that. Look for ${SITE_NAME} in its settings, under Open by default.`, 'warn'));
    }}>
      <span><b>Open links to a game here</b><small>They open your browser now. Switch on Open supported links.</small></span>
      <Icon name="chevron" turn={-90} />
    </button>
  );
}

/** In a browser, for whoever scanned a code or tapped a link and has the app. */
function AppLine({ code }: { code: string }) {
  const link = appLink(code);
  if (!link) return null;
  // Android came back here, because there was no app to open.
  if (triedApp) {
    return APK_URL && (
      <a className="update-line" href={APK_URL}>
        <span><b>Get the Android app</b><small>It is not on this phone yet. Or play right here.</small></span>
        <Icon name="save" size={22} />
      </a>
    );
  }
  return (
    <a className="update-line" href={link}>
      <span><b>Open in the app</b><small>{isIOS ? 'If you have it on this iPhone.' : 'If you have it. It keeps going with the screen off.'}</small></span>
      <Icon name="chevron" turn={-90} />
    </a>
  );
}

const explain = (e: unknown) =>
  lostAnswer(e) ? 'Could not reach the server. Check your signal.' : (e as Error).message;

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
      {problem && <Problem of=".field input">{problem}</Problem>}
      <button className="slab go">{action}</button>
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

function JoinForm({ code, blind }: { code: string; blind: boolean }) {
  const { link } = useNet();
  const [name, setName] = useState(savedName);
  const [problem, setProblem] = useState('');
  const [game, setGame] = useState<GameInfo | null>(null);
  useEffect(() => {
    net.find(code).then(
      (found) => {
        setGame(found);
        if (!found) setProblem(`There is no game with the code ${code}. Check it with the host.`);
      },
      (error) => setProblem(explain(error)),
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
    <form className="home-join" onSubmit={join}>
      <AppLine code={code} />
      <div className="joining">
        <p>{game?.host ? `${game.host}’s game` : 'You are joining'}</p>
        <b className="code">{code}</b>
        {/* It has its place before the answer comes, so that the code and the map do not jump. */}
        <small>{game ? aboutGame(game) : '\u00A0'}</small>
      </div>
      {blind && game && !game.indoors && <p className="aside">This {native ? 'app' : 'browser'} has no map, so you can only join once the host picks Indoors.</p>}
      <NameField value={name} onChange={setName} autoFocus={!name} />
      {problem && <Problem of={!name.trim() && '.field input'}>{problem}</Problem>}
      <button className="slab go" disabled={link !== 'idle'}>{link === 'idle' ? 'Join game' : <Busy>Joining</Busy>}</button>
      <button type="button" className="text-button other-code" onClick={() => net.visit(null)}>Use a different code</button>
    </form>
  );
}

const canPaste = !!navigator.clipboard?.readText;

function JoinSheet({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState(savedName);
  /** As the keyboard has it. Some build up a word before they hand it over, and lose their place if it is changed meanwhile. */
  const [typed, setTyped] = useState('');
  const code = cleanCode(typed);
  const [problem, setProblem] = useState('');
  const { link } = useNet();
  const [asking, setBusy] = useState(false);
  const busy = asking || link === 'connecting';
  const form = useRef<HTMLFormElement>(null);
  const [scanning, setScanning] = useState(false);
  const [game, setGame] = useState<GameInfo | null>(null);
  const nobody = `There is no game with the code ${code}. Check it with the host.`;

  // Better to hear that a code is wrong now than after a name as well. Without signal it waits until they join.
  useEffect(() => {
    setGame(null);
    if (!isCode(code)) return;
    let here = true;
    net.find(code).then((found) => {
      if (!here) return;
      setGame(found);
      if (!found) setProblem(nobody);
    }, () => {});
    return () => void (here = false);
  }, [code]);
  const wrong = `Codes have ${CODE_LENGTH} letters and no vowels.`;
  const said = useWrong<HTMLParagraphElement>(problem, (problem === wrong || problem === nobody) && '.cells');
  const take = (text: string, building = false) => {
    const next = cleanCode(text);
    setTyped(building ? text : next);
    // Said again by whoever finds it out, if it still holds.
    if (next !== code) setProblem(next.length === CODE_LENGTH && !isCode(next) ? wrong : '');
  };
  /** Its own cursor cannot be seen, so it is always where the next letter shows. */
  const toEnd = ({ currentTarget: it }: SyntheticEvent<HTMLInputElement>) => {
    const end = it.value.length;
    if (it.selectionStart !== end) it.setSelectionRange(end, end);
  };
  const toName = () => form.current!.querySelector<HTMLInputElement>('.field input')!.focus();

  const join = async (e: FormEvent) => {
    e.preventDefault();
    if (!isCode(code)) return setProblem(wrong);
    if (!name.trim()) {
      toName();
      return setProblem('Add your name so people know who you are.');
    }
    store.set('name', name.trim());
    setProblem('');
    setBusy(true);
    try {
      if (!(await net.find(code))) throw new Error(nobody);
      net.visit(code);
      if (!net.token(code)) net.join(name);
    } catch (err) {
      setProblem(explain(err));
    }
    setBusy(false);
  };

  if (scanning) {
    return (
      <Sheet title="Scan the code" onClose={onClose}>
        <Scanner onCode={(code) => { onClose(); net.visit(code); }} />
        <button type="button" className="button" onClick={() => setScanning(false)}>Type it instead</button>
      </Sheet>
    );
  }
  return (
    <Sheet title="What is the code?" onClose={onClose}>
      <form ref={form} onSubmit={join}>
        <label className="cells">
          <input value={typed} onChange={(e) => take(e.target.value, (e.nativeEvent as InputEvent).isComposing)}
            onCompositionEnd={(e) => take(e.currentTarget.value)}
            onSelect={toEnd} onKeyDown={(e) => {
              toEnd(e);
              if (e.key !== 'Enter' || !isCode(code) || name.trim()) return;
              e.preventDefault();
              toName();
            }}
            aria-label="Game code" autoFocus autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false}
            inputMode="text" enterKeyHint="next"
            // Room for a whole pasted link; cleanCode finds the code in it.
            maxLength={200} />
          {Array.from({ length: CODE_LENGTH }, (_, i) => (
            <i key={i} className={i === Math.min(code.length, CODE_LENGTH - 1) ? 'here' : code[i] ? 'full' : ''}>{code[i]}</i>
          ))}
        </label>
        {/* Always there, so that nothing jumps when the answer comes. */}
        <p ref={said} className={problem ? 'problem' : 'aside'} role={problem ? 'alert' : 'status'}>
          {problem || (game ? [game.host && `${game.host}’s game`, aboutGame(game)].filter(Boolean).join(', ') : `The host sees it at the top of their screen.`)}
        </p>
        <div className="code-ways">
          {canPaste && <button type="button" className="button" onClick={() => navigator.clipboard.readText().then((text) => {
            if (cleanCode(text)) take(text);
            else setProblem('There is no code to paste. Copy the link you were sent first.');
          }, () => {})}><Icon name="copy" /> Paste</button>}
          {mayScan && <button type="button" className="button" onClick={() => setScanning(true)}><Icon name="qr" /> Scan it instead</button>}
        </div>
        <NameField value={name} onChange={setName} />
        <button className="slab go" disabled={busy}>{busy ? <Busy>Joining</Busy> : 'Join'}</button>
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
        <li><span><b>Catch.</b> Touch a runner, then tap their name and your phones settle it, or type the 4 digits on their screen. If anyone is still free when time is up, the runners win.</span></li>
        <li><span><b>Mix it up.</b> The host can add objectives for the runners to reach in time, give the hunters only a compass to go by or have them ask questions, let runners set caught friends free, or make one runner the VIP that the rest protect.</span></li>
        <li><span><b>Play indoors.</b> Pick <b>Indoors</b> in the lobby for a house with no map: hide and seek, tag, freeze tag or sardines. Hidden phones squeak now and then, so you find each other by ear.</span></li>
        <li><span><b>No signal? Play on.</b> What you do goes out as soon as there is some. For woods and hills, the host can pick <b>Poor signal</b>.</span></li>
        <li><span><b>Look after them.</b> Somebody who does not want to run can be the referee. They see everyone live, can talk to all and pause the game, and settle a catch in doubt.</span></li>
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
