import { type FormEvent, type ReactNode, Suspense, lazy, useEffect, useRef, useState } from 'react';
import { type Board, type BoardRow, COUNTS_FROM, type Replay, type StateMsg } from '../../shared/protocol';
import { ACCOUNT_TITLE, HOST_PASSES, type HostPass, LEGAL_CONSENT_ERROR, LEGAL_LINKS, formatPrice } from '../../shared/vars';
import { type AccountInfo, awaitCode, awaited, follow, mistyped, refreshAccount, request, updateAccount, useAccount } from '../account';
import { useBack } from '../back';
import { net } from '../net';
import { store } from '../platform';
import { part } from '../update';
import { Icon } from '../ui/icons';
import { Busy, Fold, IconButton, Loading, Problem, Segmented, Sheet, Slide, toast } from '../ui/kit';
import './account.css';

interface RunSummary {
  id: string;
  createdAt: number;
  winner: 'hunters' | 'runners' | null;
  place: string;
  players: number;
  score: number;
  won: boolean;
  catches: number;
  distance: number;
}

const loadRun = part(() => import('./ArchivedRun'));
const ArchivedRun = lazy(loadRun);

// Kept for the life of the page so reopening the sheet refreshes quietly instead of flashing empty.
const runCache = new Map<string, RunSummary[]>();
/** By which rounds count, and for whom. */
const boardCache = new Map<string, BoardRow[]>();

const many = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : what.endsWith('ch') || what.endsWith('s') ? 'es' : 's'}`;

// ---- coming back from the payment page ----------------------------------------

type Payment = 'checking' | 'confirmed' | 'failed' | 'late' | 'cancelled' | 'elsewhere';
/** What the payment page sent back in the address. Kept here, so that the address can be cleaned and the sheet closed. */
let returned = (() => {
  const params = new URLSearchParams(location.search);
  const how = params.get('payment');
  if (how !== 'complete' && how !== 'cancelled') return null;
  const reference = params.get('reference') ?? '';
  return { cancelled: how === 'cancelled', reference: /^[a-f0-9]{32}$/.test(reference) ? reference : null };
})();
/** The game that waits for this pass, if it was bought from there. The way to the payment page leads out of it. */
let waiting = returned && store.get<string | null>('paying', null);
const cleanAddress = () => {
  if (new URLSearchParams(location.search).has('payment')) history.replaceState(history.state, '', location.pathname);
};

/** Seconds between asking. The server takes 5 of these a minute and turns down the rest. After the last, whoever is waiting can ask again. */
const WAITS = [3, 7, 15, 30, 20];

function usePayment(): [Payment | null, () => void] {
  const [payment, setPayment] = useState<Payment | null>(() => (!returned ? null : returned.cancelled ? 'cancelled' : 'checking'));
  const [round, setRound] = useState(0);
  useEffect(() => {
    cleanAddress();
    if (!returned || returned.cancelled) {
      returned = null;
      return;
    }
    const { reference } = returned;
    let here = true;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const settle = (to: Payment) => {
      if (to !== 'late' && to !== 'elsewhere') returned = null;
      setPayment(to);
    };
    const check = async () => {
      tries++;
      try {
        if (!reference) throw new Error('nothing to ask about');
        const { status } = await request<{ status: 'paid' | 'pending' | 'failed' }>(`/api/payments/status?reference=${encodeURIComponent(reference)}`);
        if (!here) return;
        if (status === 'failed') return settle('failed');
        if (status === 'paid') {
          await refreshAccount(true);
          return here && settle('confirmed');
        }
      } catch (e) {
        // Nobody is signed in. They went to pay from the app, and ended up in the browser of their phone.
        if (here && mistyped(e)) return settle('elsewhere');
        // No signal. The next try may do better.
      }
      if (!here) return;
      if (tries > WAITS.length || !reference) {
        void refreshAccount(true).catch(() => {});
        return settle('late');
      }
      timer = setTimeout(check, WAITS[tries - 1] * 1000);
    };
    void check();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [round]);
  return [payment, () => {
    setPayment('checking');
    setRound((n) => n + 1);
  }];
}

// ---- the sheet ----------------------------------------------------------------

type Tab = 'passes' | 'runs' | 'scores' | 'you';
const TABS: { value: Tab; label: string }[] = [{ value: 'runs', label: 'Runs' }, { value: 'scores', label: 'Scores' }, { value: 'passes', label: 'Passes' }, { value: 'you', label: 'You' }];

/**
 * `hosting` is for whoever wanted to start a game, and cannot without an account or a pass. `onReady` starts it, and
 * `ready` is what the button for that says.
 * `keeping` is for a guest who wants to save the game they have just played, and then `onReady` does that.
 */
export function AccountSheet({ onClose, onReady, hosting = false, keeping = false, ready = 'Start a game' }: {
  onClose: () => void; onReady: () => void; hosting?: boolean; keeping?: boolean; ready?: string;
}) {
  const { account, checked } = useAccount();
  const [checking, setChecking] = useState(!checked);
  const [payment, checkAgain] = usePayment();
  const [tab, setTab] = useState<Tab>(hosting || payment ? 'passes' : 'runs');
  const [listed, setListed] = useState(false);

  useEffect(() => {
    let here = true;
    // If this fails, so will whatever they try next, and that says so.
    void refreshAccount()
      .catch(() => {})
      .finally(() => here && setChecking(false));
    return () => void (here = false);
  }, []);

  /** Straight on to the game they wanted. Only from here, because an account this phone remembers may be signed out. */
  const signedIn = (next: AccountInfo) => {
    updateAccount(next);
    if (keeping) return onReady();
    if (payment === 'elsewhere') return checkAgain();
    if (!hosting) return;
    if (next.lifetime || next.gamePasses > 0) onReady();
    else setTab('passes');
  };

  return (
    <Sheet title={keeping ? 'Keep this game' : !hosting ? ACCOUNT_TITLE : account ? 'Get a hosting pass' : 'First, an account'} onClose={onClose} className="account-sheet">
      {payment && <div className={`payment ${payment}`}>
        {payment === 'confirmed' && <i className="done"><Icon name="check" /></i>}
        <p role="status">{payment === 'confirmed' ? <><b>Your pass is ready</b> The payment is confirmed.</>
          : payment === 'failed' ? <><b>The payment did not go through</b> You did not get a pass. You can try again below.</>
          : payment === 'cancelled' ? <><b>Payment cancelled</b> You have not been charged.</>
          : payment === 'elsewhere' ? <><b>Nearly there</b> If you came from the app, go back to it. Otherwise sign in here. Your pass shows up as soon as the payment is confirmed.</>
          : payment === 'late' ? <><b>Still waiting for the payment</b> This can take a few minutes. If you paid, your pass shows up here by itself.</>
          : <><b><Busy>Checking your payment</Busy></b> This takes a few seconds.</>}</p>
        {payment === 'late' && <button type="button" className="button" onClick={checkAgain}>Check again</button>}
        {payment === 'confirmed' && account && (waiting && net.token(waiting)
          ? <button type="button" className="button yes" onClick={() => { onClose(); net.visit(waiting); }}>Back to your game</button>
          : <button type="button" className="button yes" onClick={onReady}>{ready}</button>)}
      </div>}
      {!checked && checking ? <Loading label="Checking your account" /> : !account ? <>
        <SignIn hosting={hosting} keeping={keeping} onDone={signedIn} />
        {!hosting && !keeping && <section>
          <button type="button" className="menu-row" aria-expanded={listed} onClick={() => setListed(!listed)}>Leaderboard <Icon name="chevron" turn={listed ? 180 : 0} /></button>
          <Fold open={listed}><Leaders account={null} /></Fold>
        </section>}
      </> : <>
        <Segmented<Tab> label="What to show" value={tab} onChange={setTab} options={TABS} />
        <Slide at={TABS.findIndex((it) => it.value === tab)}>
          {tab === 'passes' ? <Passes account={account} hosting={hosting} paid={payment === 'confirmed'} go={hosting && payment !== 'confirmed' && <button type="button" className="slab go" onClick={onReady}>{ready}</button>} />
            : tab === 'runs' ? <Runs account={account} />
            : tab === 'scores' ? <Leaders account={account} />
            : <You account={account} />}
        </Slide>
      </>}
    </Sheet>
  );
}

function ConsentField({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  // In a tab of its own, so that nothing filled in is lost.
  const to = { target: '_blank', rel: 'noopener noreferrer' };
  return (
    <label className="consent-field">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} required />
      <span>
        I agree to the <a href={LEGAL_LINKS.terms.href} {...to}>{LEGAL_LINKS.terms.consentLabel}</a>,{' '}
        <a href={LEGAL_LINKS.privacy.href} {...to}>{LEGAL_LINKS.privacy.consentLabel}</a>, and the{' '}
        <a href={LEGAL_LINKS.refunds.href} {...to}>{LEGAL_LINKS.refunds.consentLabel}</a>
      </span>
    </label>
  );
}

const PasswordField = ({ label, value, onChange, fresh }: { label: string; value: string; onChange: (to: string) => void; fresh: boolean }) => (
  <label className="field"><span>{label}</span>
    <input value={value} onChange={(e) => onChange(e.target.value)} type="password"
      autoComplete={fresh ? 'new-password' : 'current-password'} minLength={12} maxLength={128} required />
    {fresh && <small>At least 12 characters</small>}
  </label>
);

const CodeField = ({ label, value, onChange }: { label: string; value: string; onChange: (to: string) => void }) => (
  <label className="field code-field"><span>{label}</span>
    <input value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
      inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} />
  </label>
);

/** So that closing the sheet by accident does not mean typing it again. */
let lastEmail = '';

function SignIn({ hosting, keeping, onDone }: { hosting: boolean; keeping: boolean; onDone: (account: AccountInfo) => void }) {
  const [before] = useState(awaited);
  const [creating, setCreating] = useState(hosting || keeping);
  const [step, setStep] = useState<'form' | 'verify' | 'forgot' | 'reset'>(before?.step ?? 'form');
  const [name, setName] = useState(() => store.get('name', ''));
  const [email, setEmail] = useState(before?.email ?? lastEmail);
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState(before?.challenge ?? '');
  const [agree, setAgree] = useState(false);
  const [problem, setProblem] = useState('');
  /** It was the password or the code, and not the signal or the server. */
  const [typo, setTypo] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  lastEmail = email;

  const waiting = step === 'verify' || step === 'reset';
  useEffect(() => {
    if (!waiting) return;
    awaitCode({ step, challenge, email, at: Date.now(), open: true, hosting });
    return () => {
      const now = awaited();
      if (now) awaitCode({ ...now, open: false });
    };
  }, [waiting, step, challenge, email, hosting]);

  /** One at a time, however often the button is pressed. */
  const run = async (what: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setProblem('');
    try {
      await what();
    } catch (error) {
      setProblem((error as Error).message);
      setTypo(mistyped(error));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const go = (to: typeof step) => {
    setStep(to);
    setCode('');
    setNewPassword('');
    setProblem('');
  };
  const toForm = () => {
    awaitCode(null);
    setChallenge('');
    go('form');
  };
  // One step back, with everything that was typed still there, and not out of the whole sheet.
  useBack(toForm, step !== 'form');
  const done = (account: AccountInfo) => {
    awaitCode(null);
    lastEmail = '';
    onDone(account);
  };
  const post = <T,>(path: string, body: unknown) => request<T>(path, { method: 'POST', body: JSON.stringify(body) });

  const begin = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const result = await post<{ challenge: string; message: string } | AccountInfo>('/api/auth/start', { email, password, name, create: creating });
      if ('challenge' in result) {
        setChallenge(result.challenge);
        go('verify');
      } else {
        toast(`Welcome back, ${result.name}.`);
        done(result);
      }
    });
  };
  const again = () => run(async () => {
    const next = await post<{ challenge: string; sent: boolean }>('/api/auth/resend', { challenge });
    setChallenge(next.challenge);
    setCode('');
    if (!next.sent) throw new Error('The email did not go out. Try again in a few minutes.');
    toast('A new code is on its way.');
  });
  const verify = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const next = await post<AccountInfo>('/api/auth/verify', { challenge, code });
      toast(next.gamePasses && !hosting ? `Welcome, ${next.name}. Your free game pass is ready.` : `Welcome, ${next.name}.`);
      done(next);
    });
  };
  const sendReset = () => run(async () => {
    const result = await post<{ challenge: string }>('/api/auth/forgot', { email });
    setChallenge(result.challenge);
    go('reset');
  });
  const reset = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const next = await post<AccountInfo>('/api/auth/reset', { challenge, code, password: newPassword });
      toast(`Password updated. Welcome back, ${next.name}.`);
      done(next);
    });
  };

  const wrong = problem && <Problem of={typo && (waiting ? '.code-field input' : 'input[type="password"]')}>{problem}</Problem>;
  const back = <button type="button" className="text-button" onClick={toForm}>Back to sign in</button>;

  if (step === 'verify') {
    return (
      <Slide at={1}><form onSubmit={verify}>
        <p className="aside">We sent a code with six digits to <b>{email}</b>. You only do this once.</p>
        <CodeField label="Email code" value={code} onChange={setCode} />
        {wrong}
        <button className="slab go" disabled={code.length !== 6 || busy}>{busy ? <Busy>Checking</Busy> : hosting ? 'Verify and go on' : keeping ? 'Verify and save the game' : 'Verify email'}</button>
        <div className="account-links">{back}
          <button type="button" className="text-button" disabled={busy} onClick={() => void again()}>Send another code</button>
        </div>
      </form></Slide>
    );
  }
  if (step === 'forgot') {
    return (
      <Slide at={2}><form onSubmit={(e) => { e.preventDefault(); void sendReset(); }}>
        <p className="aside">We will send you a code with six digits, so you can choose a new password.</p>
        <label className="field"><span>Email</span>
          <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoComplete="email" autoFocus required />
        </label>
        {wrong}
        <button className="slab go" disabled={busy}>{busy ? <Busy>Sending</Busy> : 'Send the code'}</button>
        <div className="account-links">{back}</div>
      </form></Slide>
    );
  }
  if (step === 'reset') {
    return (
      <Slide at={3}><form onSubmit={reset}>
        <p className="aside">If <b>{email}</b> has an account, a code with six digits is on its way there. It works for 10 minutes.</p>
        <CodeField label="Reset code" value={code} onChange={setCode} />
        <PasswordField label="New password" value={newPassword} onChange={setNewPassword} fresh />
        {wrong}
        <button className="slab go" disabled={code.length !== 6 || newPassword.length < 12 || busy}>{busy ? <Busy>Saving</Busy> : 'Set new password'}</button>
        <div className="account-links">{back}
          <button type="button" className="text-button" disabled={busy} onClick={() => void sendReset()}>Send another code</button>
        </div>
      </form></Slide>
    );
  }
  return (
    <Slide at={0}><form onSubmit={begin}>
      <p className="aside">{keeping ? 'It is free, and it also saves every game you play from now on.' : hosting ? 'It is free, and so is your first game. Your friends can join without one.' : 'An account is free, and comes with one free game to host. Joining games never needs one.'}</p>
      <Segmented label="Sign in or create an account" value={creating ? 'create' : 'in'} onChange={(to) => { setCreating(to === 'create'); setProblem(''); }}
        options={[{ value: 'create', label: 'Create account' }, { value: 'in', label: 'Sign in' }]} />
      {creating && <label className="field"><span>Your name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={40} required />
        <small>The leaderboard shows it</small>
      </label>}
      <label className="field"><span>Email</span>
        <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoComplete="email" required />
      </label>
      <PasswordField label="Password" value={password} onChange={setPassword} fresh={creating} />
      {creating && <ConsentField checked={agree} onChange={setAgree} />}
      {wrong}
      <button className="slab go" disabled={busy}>
        {busy ? <Busy>{creating ? 'Creating account' : 'Signing in'}</Busy> : creating ? 'Create account' : 'Sign in'}
      </button>
      {!creating && <div className="account-links"><button type="button" className="text-button" onClick={() => go('forgot')}>Forgot password?</button></div>}
    </form></Slide>
  );
}

const WHAT: Record<HostPass, [string, string]> = {
  game: ['One game', 'Used when that game starts'],
  lifetime: ['Lifetime', 'Host as many games as you like'],
};

/** Anyone may host where it is free, and where payments are not set up there is nothing to buy yet. */
type Prices = Record<HostPass, number> & { hosting: 'sold' | 'free' | 'closed' };

/** `go` leads on to the game they wanted, for when they may host after all. Whoever has just `paid` is not asked to buy another. */
function Passes({ account, hosting, paid, go }: { account: AccountInfo; hosting: boolean; paid: boolean; go: ReactNode }) {
  const [pass, setPass] = useState<HostPass>('game');
  const [agree, setAgree] = useState(false);
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState('');
  /** In pence, as whoever runs the site last set them. Until they are here, the usual ones. */
  const [prices, setPrices] = useState<Prices>({ game: HOST_PASSES.game.amount, lifetime: HOST_PASSES.lifetime.amount, hosting: 'sold' });
  useEffect(() => follow(() => request<Prices>('/api/payments/prices'), setPrices), []);
  // Back from the payment page. In the apps that is another app, and in some browsers this page never went away.
  useEffect(() => {
    const back = () => void (document.hidden || setOpening(false));
    addEventListener('pageshow', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      removeEventListener('pageshow', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, []);
  if (prices.hosting === 'free') return <><p className="pass-now"><b>Hosting is free here</b> Host as many games as you like.</p>{go}</>;
  if (account.lifetime) return <><p className="pass-now"><b>Lifetime pass</b> Host as many games as you like.</p>{go}</>;
  const buy = async (e: FormEvent) => {
    e.preventDefault();
    if (opening) return;
    if (!agree) return setProblem(LEGAL_CONSENT_ERROR);
    setProblem('');
    setOpening(true);
    try {
      const found = await request<{ url: string } | { paid: true }>('/api/payments/checkout', { method: 'POST', body: JSON.stringify({ pass }) });
      if ('url' in found) {
        waiting = net.get().code ?? waiting;
        store.set('paying', waiting);
        return location.assign(found.url);
      }
      await refreshAccount(true);
      toast('That payment had gone through already. Your pass is ready.');
      setOpening(false);
    } catch (error) {
      setProblem((error as Error).message);
      setOpening(false);
    }
  };
  const left = <p className="pass-now"><b>{account.gamePasses ? `${many(account.gamePasses, 'game')} to host` : hosting ? 'Your free game is used' : 'No games left to host'}</b> Joining games is always free.</p>;
  if (paid || (account.gamePasses && go)) return <>{left}{go}</>;
  if (prices.hosting === 'closed') return <>{left}<p className="aside">Passes are not on sale here yet.</p></>;
  return (
    <form onSubmit={buy}>
      {left}
      <div className="pass-options" role="group" aria-label="Which pass">
        {(['game', 'lifetime'] as const).map((it) => (
          <button key={it} type="button" aria-pressed={pass === it} onClick={() => setPass(it)}>
            <b>{WHAT[it][0]}</b><em>{formatPrice(prices[it])}</em><small>{WHAT[it][1]}</small>
          </button>
        ))}
      </div>
      <ConsentField checked={agree} onChange={setAgree} />
      {problem && <Problem>{problem}</Problem>}
      <button className="slab go" disabled={opening}>{opening ? <Busy>Opening the payment page</Busy> : `Buy for ${formatPrice(prices[pass])}`}</button>
      <p className="aside">SumUp handles the payment. Your pass is here as soon as they confirm it.</p>
    </form>
  );
}

/** As it is: the server knows a run by its game and the time, like ABCDE:1766, and does not take the colon as %3A. */
const runPath = (id: string) => `/api/account/runs/${id}`;

function Runs({ account }: { account: AccountInfo }) {
  const [runs, setRuns] = useState<RunSummary[] | null>(() => runCache.get(account.id) ?? null);
  const [picked, setPicked] = useState<{ state: StateMsg; replay: Replay } | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  const keep = (next: RunSummary[]) => {
    runCache.set(account.id, next);
    setRuns(next);
  };
  useEffect(() => {
    setRuns(runCache.get(account.id) ?? null);
    return follow(() => request<{ runs: RunSummary[] }>('/api/account/runs'), ({ runs }) => {
      keep(runs);
      // So that it is there by the time they have picked one.
      if (runs.length) void loadRun();
    }, setProblem);
  }, [account.id]);
  const open = async (id: string) => {
    setProblem('');
    setOpening(id);
    try {
      // The row says that it opens until there is everything to show.
      const [run] = await Promise.all([request<{ state: StateMsg; replay: Replay }>(runPath(id)), loadRun()]);
      setPicked(run);
    } catch (error) {
      setProblem((error as Error).message);
    }
    setOpening(null);
  };
  const remove = async (id: string) => {
    setProblem('');
    try {
      await request(runPath(id), { method: 'DELETE' });
      keep((runs ?? []).filter((it) => it.id !== id));
      setRemoving(null);
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  return <>
    {problem && <Problem>{problem}</Problem>}
    {runs === null ? !problem && <Loading label="Loading your runs" /> : runs.length ? <ul className="account-list">
      {runs.map((run) => (
        <li key={run.id}>
          <button type="button" className="who" disabled={!!opening} onClick={() => void open(run.id)}>
            <b>{run.won ? 'Won' : 'Played'}{run.place && `, ${run.place}`}</b>
            <small>{opening === run.id ? <Busy>Opening</Busy> : [new Date(run.createdAt).toLocaleDateString(), many(run.players, 'player'), many(run.score, 'point'), many(run.catches, 'catch')].join(', ')}</small>
          </button>
          {removing !== run.id && <IconButton icon="trash" label="Remove saved replay" className="small" onClick={() => setRemoving(run.id)} />}
          {removing === run.id && <div className="account-sure">
            <p>Remove this replay for good?</p>
            <button type="button" className="button" onClick={() => setRemoving(null)}>Keep</button>
            <button type="button" className="button danger" onClick={() => void remove(run.id)}>Yes, remove</button>
          </div>}
        </li>
      ))}
    </ul> : <p className="aside">Nothing here yet. Play a game with Save full replay on, and you can watch the whole chase again.</p>}
    {picked && <Suspense fallback={null}>
      <ArchivedRun run={picked} onClose={() => setPicked(null)} />
    </Suspense>}
  </>;
}

const BOARD_TABS: { value: Board; label: string; nobody: string; note: string }[] = [
  { value: 'ever', label: 'All time', nobody: 'Nobody is on it yet.', note: '' },
  { value: 'month', label: 'This month', nobody: 'Nobody is on it yet this month.', note: 'It starts again every month. ' },
  { value: 'together', label: 'Together', nobody: 'Play a round with somebody who has an account too, and you see here who is ahead.', note: 'Only rounds that you were in too. ' },
];

function Leaders({ account }: { account: AccountInfo | null }) {
  const [which, setWhich] = useState<Board>('ever');
  const tabs = BOARD_TABS.filter((it) => account || it.value !== 'together');
  return <div className="leaders">
    <Segmented<Board> label="Which rounds count" value={which} onChange={setWhich} options={tabs} />
    <Slide at={tabs.findIndex((it) => it.value === which)}><Leaderboard key={which} which={which} account={account} /></Slide>
  </div>;
}

function Leaderboard({ which, account }: { which: Board; account: AccountInfo | null }) {
  const key = `${which} ${account?.id ?? ''}`;
  const [rows, setRows] = useState(() => boardCache.get(key));
  const [problem, setProblem] = useState('');
  useEffect(() => follow(() => request<{ leaders: BoardRow[] }>(`/api/leaderboard?of=${which}`), ({ leaders }) => {
    boardCache.set(key, leaders);
    setRows(leaders);
  }, setProblem), [key]);
  const { nobody, note } = BOARD_TABS.find((it) => it.value === which)!;
  if (!rows) return problem ? <Problem>{problem}</Problem> : <Loading label="Loading the leaderboard" />;
  // Alone is not together.
  if (rows.length < (which === 'together' ? 2 : 1)) {
    return <p className="aside">{nobody} Rounds of {COUNTS_FROM} minutes or more count, for players who are signed in and keep Save full replay on.</p>;
  }
  return <>
    <ol className="account-list">
      {rows.map((row) => (
        <li key={row.place}><i>{row.place}</i><span className="who"><b>{row.name}{row.you && ' (you)'}</b><small>{many(row.wins, 'win')} in {many(row.games, 'round')}</small></span><b aria-label={many(row.score, 'point')}>{row.score}</b></li>
      ))}
    </ol>
    <p className="aside">{note}Rounds under {COUNTS_FROM} minutes do not count.</p>
  </>;
}

function You({ account }: { account: AccountInfo }) {
  const [changing, setChanging] = useState(false);
  const [current, setCurrent] = useState('');
  const [fresh, setFresh] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [typo, setTypo] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const remove = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setProblem('');
    try {
      await request('/api/account/delete', { method: 'POST', body: JSON.stringify({ password: current }) });
      runCache.clear();
      boardCache.clear();
      updateAccount(null);
      toast('Your account is deleted.');
    } catch (error) {
      setProblem((error as Error).message);
      setTypo(mistyped(error));
      setSaving(false);
    }
  };
  /** One of the two open at a time, as both ask for the password. */
  const show = (what: 'change' | 'delete' | null) => {
    setChanging(what === 'change');
    setDeleting(what === 'delete');
    setCurrent('');
    setProblem('');
  };
  const change = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setProblem('');
    try {
      await request('/api/account/password', { method: 'POST', body: JSON.stringify({ current, password: fresh }) });
      setCurrent('');
      setFresh('');
      setChanging(false);
      toast('Password changed.');
    } catch (error) {
      setProblem((error as Error).message);
      setTypo(mistyped(error));
    } finally {
      setSaving(false);
    }
  };
  const leave = async () => {
    setProblem('');
    try {
      await request('/api/auth/logout', { method: 'POST' });
      runCache.clear();
      updateAccount(null);
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  const wrong = problem && <Problem of={typo && 'input[type="password"]'}>{problem}</Problem>;
  return <>
    <p className="account-hello"><b>{account.name}</b><small>{account.email}</small></p>
    <section>
      <button type="button" className="menu-row" aria-expanded={changing} onClick={() => show(changing ? null : 'change')}>Change password <Icon name="chevron" turn={changing ? 180 : 0} /></button>
      <Fold open={changing}><form onSubmit={change}>
        <PasswordField label="Current password" value={current} onChange={setCurrent} fresh={false} />
        <PasswordField label="New password" value={fresh} onChange={setFresh} fresh />
        <p className="aside">Your other devices are signed out.</p>
        {wrong}
        <button className="slab ink" disabled={saving}>{saving ? <Busy>Changing</Busy> : 'Change password'}</button>
      </form></Fold>
      <button type="button" className="menu-row" aria-expanded={deleting} onClick={() => show(deleting ? null : 'delete')}>Delete account <Icon name="chevron" turn={deleting ? 180 : 0} /></button>
      <Fold open={deleting}><form onSubmit={remove}>
        <p className="aside">This deletes your account, saved runs and scores for good{account.lifetime ? ', and your lifetime pass with them'
          : account.gamePasses ? `, and the ${many(account.gamePasses, 'game')} you have left to host` : ''}. Past games kept on this phone stay.</p>
        <PasswordField label="Your password" value={current} onChange={setCurrent} fresh={false} />
        {wrong}
        <button className="slab danger" disabled={saving}>{saving ? <Busy>Deleting</Busy> : 'Delete my account'}</button>
      </form></Fold>
    </section>
    {!changing && !deleting && wrong}
    <button type="button" className="button" onClick={() => void leave()}>Sign out</button>
  </>;
}
