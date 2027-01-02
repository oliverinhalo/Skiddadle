import { type FormEvent, useEffect, useState } from 'react';
import { SITE_NAME, formatPrice } from '../../shared/vars';
import { follow, request } from '../account';
import { minutes } from '../ui/format';
import { Busy, Loading, Problem, toast } from '../ui/kit';
import { Copies } from './Copies';
import { type Deed, Did } from './Did';
import { SecondStep, type Step } from './SecondStep';
import { type Message, Told } from './Told';

interface Stats {
  access: { day: string; source: string; device: string; count: number }[];
  modes: { day: string; mode: string; count: number }[];
  /** How long games ran, by day in UTC, and what the free plan carries in one. */
  awake: { days: { day: string; seconds: number }[]; free: number };
  accounts: number;
  payments: { id: string; email: string; kind: string; amount: number; createdAt: number }[];
  signups: { day: string; count: number }[];
  refused: number;
  told: Message[];
  broke: { what: string; version: string; phone: string; count: number; lastAt: number }[];
  did: Deed[];
}

/** In pence. */
interface Prices {
  game: number;
  lifetime: number;
}

interface AdminAccount {
  name: string;
  email: string;
  lifetime: number;
  gamePasses: number;
  paidGamePasses: number;
}

const accessSource = (source: string) => source === 'internal' ? `Within ${SITE_NAME}`
  : source === 'direct' ? 'Direct or unknown' : source === 'search' ? 'Search engine' : source;
const inPounds = ({ game, lifetime }: Prices) => ({ game: (game / 100).toFixed(2), lifetime: (lifetime / 100).toFixed(2) });
const WEEK = 7 * 24 * 60 * 60_000;
const passes = (n: number, kind: string) => `${n} ${kind} game pass${n === 1 ? '' : 'es'}`;

/** For whoever runs the site, and only after the code from their authenticator app. */
export default function Admin() {
  const [step, setStep] = useState<Step | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => follow(() => request<{ step: Step }>('/api/admin/step'), ({ step }) => setStep(step), setProblem), []);
  if (step === 'open') return <Panel />;
  if (step) return <SecondStep step={step} onOpen={() => setStep('open')} />;
  return problem ? <Problem>{problem}</Problem> : <Loading label="Loading" />;
}

/** Who may host, and how much the site is used. */
function Panel() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [prices, setPrices] = useState<Prices | null>(null);
  const [typed, setTyped] = useState({ game: '', lifetime: '' });
  const [saving, setSaving] = useState(false);
  const [grant, setGrant] = useState('');
  const [granting, setGranting] = useState(false);
  const [search, setSearch] = useState('');
  const [asked, setAsked] = useState('');
  const [found, setFound] = useState<AdminAccount[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [searching, setSearching] = useState(false);
  const [sure, setSure] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  const failed = (error: unknown) => setProblem((error as Error).message);

  useEffect(() => follow(() => Promise.all([request<Stats>('/api/admin/stats'), request<Prices>('/api/admin/prices')]), ([stats, prices]) => {
    setStats(stats);
    setPrices(prices);
    setTyped(inPounds(prices));
  }, setProblem), []);

  const savePrices = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setProblem('');
    setSaving(true);
    try {
      const now = await request<Prices>('/api/admin/prices', {
        method: 'POST', body: JSON.stringify({ game: Math.round(Number(typed.game) * 100), lifetime: Math.round(Number(typed.lifetime) * 100) }),
      });
      setPrices(now);
      setTyped(inPounds(now));
      toast('Prices saved.');
    } catch (error) {
      failed(error);
    } finally {
      setSaving(false);
    }
  };

  const give = async (to: string, name?: string) => {
    if (granting) return;
    setProblem('');
    setGranting(true);
    const email = to.trim().toLowerCase();
    try {
      await request('/api/admin/grant', { method: 'POST', body: JSON.stringify({ email }) });
      if (!name) setGrant('');
      setFound((all) => all?.map((it) => (it.email === email ? { ...it, lifetime: 1 } : it)) ?? null);
      toast(name ? `${name} has lifetime access.` : 'Lifetime access granted.');
    } catch (error) {
      failed(error);
    } finally {
      setGranting(false);
    }
  };

  /** The first page of a new search, or the next page of the last one. */
  const look = async (query: string, offset?: number) => {
    setProblem('');
    setSearching(true);
    try {
      const page = await request<{ accounts: AdminAccount[]; nextOffset: number | null }>(
        `/api/admin/accounts?q=${encodeURIComponent(query)}${offset === undefined ? '' : `&offset=${offset}`}`,
      );
      setFound((all) => (offset === undefined ? page.accounts : [...(all ?? []), ...page.accounts]));
      setNext(page.nextOffset);
      setAsked(query);
    } catch (error) {
      failed(error);
    } finally {
      setSearching(false);
    }
  };

  const revoke = async (email: string) => {
    setProblem('');
    setSure(null);
    setRevoking(email);
    try {
      await request('/api/admin/revoke', { method: 'POST', body: JSON.stringify({ email }) });
      toast('Unused hosting access revoked.');
      setFound((all) => all?.map((it) => (it.email === email ? { ...it, lifetime: 0, gamePasses: 0, paidGamePasses: 0 } : it)) ?? null);
    } catch (error) {
      failed(error);
    } finally {
      setRevoking(null);
    }
  };

  const bought = stats?.payments.filter((it) => it.kind === 'lifetime') ?? [];
  const since = new Date(Date.now() - WEEK).toISOString().slice(0, 10);
  const price = (kind: keyof Prices, label: string) => (
    <label className="field"><span>{label}</span>
      <input type="number" inputMode="decimal" min={0} max={1000} step={0.01} required value={typed[kind]} onChange={(e) => setTyped({ ...typed, [kind]: e.target.value })} />
    </label>
  );

  return (
    <div className="admin">
      {problem && <Problem>{problem}</Problem>}
      {!stats ? !problem && <Loading label="Loading" /> : <>
        <p className="aside">{stats.accounts} verified account{stats.accounts === 1 ? '' : 's'}. Making an account and joining games are free.</p>
        {stats.refused > 0 && <Problem>{`SumUp did not open the payment page the last ${stats.refused > 1 ? `${stats.refused} times` : 'time'} somebody wanted to buy a pass. Check there that your identity is verified and online payments are on.`}</Problem>}
        {stats.told.length > 0 && <Told messages={stats.told} />}
        {prices && <form onSubmit={savePrices}>
          <div className="price-fields">{price('game', 'One game, in £')}{price('lifetime', 'Lifetime, in £')}</div>
          <p className="aside">These prices are shown before checkout and are the amounts sent to SumUp.</p>
          <button className="button" disabled={saving}>{saving ? <Busy>Saving</Busy> : 'Save prices'}</button>
        </form>}
        <form onSubmit={(e) => { e.preventDefault(); void give(grant); }}>
          <label className="field"><span>Give lifetime access by email</span>
            <input value={grant} onChange={(e) => setGrant(e.target.value)} type="email" autoComplete="off" required />
          </label>
          <button className="button" disabled={granting}>Give a free pass</button>
        </form>
        <form role="search" onSubmit={(e) => { e.preventDefault(); void look(search.trim()); }}>
          <label className="field"><span>Find verified accounts by name or email</span>
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} maxLength={100} placeholder="Leave empty to see everyone" />
          </label>
          <button className="button" disabled={searching}>{searching ? <Busy>Searching</Busy> : search.trim() ? 'Search accounts' : 'View all accounts'}</button>
        </form>
        {found && <ul className="account-list" aria-live="polite">
          {found.map((it) => (
            <li key={it.email}>
              <span className="who"><b>{it.name}</b><small>{it.email}</small>
                <small>{[it.lifetime > 0 && 'Lifetime pass', it.paidGamePasses > 0 && passes(it.paidGamePasses, 'bought'),
                  it.gamePasses - it.paidGamePasses > 0 && passes(it.gamePasses - it.paidGamePasses, 'free')].filter(Boolean).join(', ') || 'Cannot host'}</small></span>
              <span className="admin-pass-controls" aria-label={`Single-game passes for ${it.name}`}>
                <button type="button" className="text-button" disabled={granting || it.gamePasses - it.paidGamePasses <= 0}
                  onClick={async () => {
                    if (granting || it.gamePasses - it.paidGamePasses <= 0) return;
                    setGranting(true);
                    try {
                      await request('/api/admin/game-passes', { method: 'POST', body: JSON.stringify({ email: it.email, change: -1 }) });
                      setFound((all) => all?.map((item) => item.email === it.email ? { ...item, gamePasses: item.gamePasses - 1 } : item) ?? null);
                    } catch (error) { failed(error); } finally { setGranting(false); }
                  }}>−</button>
                <b>{it.gamePasses}</b>
                <button type="button" className="text-button" disabled={granting}
                  onClick={async () => {
                    if (granting) return;
                    setGranting(true);
                    try {
                      await request('/api/admin/game-passes', { method: 'POST', body: JSON.stringify({ email: it.email, change: 1 }) });
                      setFound((all) => all?.map((item) => item.email === it.email ? { ...item, gamePasses: item.gamePasses + 1 } : item) ?? null);
                    } catch (error) { failed(error); } finally { setGranting(false); }
                  }}>+</button>
              </span>
              {!it.lifetime && sure !== it.email && (
                <button type="button" className="text-button" aria-label={`Give ${it.name} a lifetime pass`} disabled={granting} onClick={() => void give(it.email, it.name)}>Give lifetime</button>
              )}
              {(it.lifetime > 0 || it.gamePasses > 0) && sure !== it.email && (
                <button type="button" className="text-button" disabled={revoking === it.email} onClick={() => setSure(it.email)}>{revoking === it.email ? 'Revoking' : 'Revoke'}</button>
              )}
              {sure === it.email && <div className="account-sure">
                <p>Take away every pass they have not used?</p>
                <button type="button" className="button" onClick={() => setSure(null)}>Keep</button>
                <button type="button" className="button danger" onClick={() => void revoke(it.email)}>Yes, revoke</button>
              </div>}
            </li>
          ))}
          {!found.length && <li className="aside">No verified accounts found.</li>}
        </ul>}
        {next !== null && <button type="button" className="button" disabled={searching} onClick={() => void look(asked, next)}>{searching ? <Busy>Loading</Busy> : 'Load more accounts'}</button>}
        <section>
          <h3>Sign-ups and sales</h3>
          <p className="aside">The last seven days are emailed to the admin every Monday.</p>
          <ol className="account-list">
            <li><span className="who"><b>New accounts</b><small>Last 7 days</small></span><b>{stats.signups.reduce((sum, it) => sum + (it.day > since ? it.count : 0), 0)}</b></li>
            <li><span className="who"><b>Paid for hosting</b><small>All time</small></span><b>{formatPrice(stats.payments.reduce((sum, it) => sum + it.amount, 0))}</b></li>
          </ol>
        </section>
        <section>
          <h3>Lifetime passes bought</h3>
          <ol className="account-list">{bought.map((it) => (
            <li key={it.id}><span className="who"><b>{it.email}</b><small>{new Date(it.createdAt).toLocaleDateString()}</small></span><b>{formatPrice(it.amount)}</b></li>
          ))}
          {!bought.length && <li className="aside">Nobody has bought one yet.</li>}</ol>
        </section>
        <section>
          <h3>Where visits come from</h3>
          <p className="aside">Each count is a page load. Within {SITE_NAME} means a link from another page here. Direct or unknown means the browser did not say. Devices are a guess from the browser.</p>
          <ol className="account-list">{stats.access.slice(0, 20).map((row, i) => (
            <li key={i}><span className="who"><b>{accessSource(row.source)}</b><small>{row.day}, {row.device}</small></span><b>{row.count}</b></li>
          ))}</ol>
        </section>
        <section>
          <h3>Game modes</h3>
          <p className="aside">Finished games, counted once for each mode, by day.</p>
          <ol className="account-list">{stats.modes.slice(0, 20).map((row, i) => (
            <li key={i}><span className="who"><b>{row.mode}</b><small>{row.day}</small></span><b>{row.count}</b></li>
          ))}
          {!stats.modes.length && <li className="aside">No finished games yet.</li>}</ol>
        </section>
        <Room {...stats.awake} />
        {stats.broke.length > 0 && <section>
          <h3>What broke</h3>
          <p className="aside">Errors on people’s phones and on the server in the last month. They do not say who it was.</p>
          <ol className="account-list">{stats.broke.map((it) => (
            <li key={it.what + it.version}><span className="who"><span className="wrote">{it.what.split('\n')[0]}</span>
              <small>{it.what.split('\n').slice(1).join(', ')}</small>
              <small>{[it.version, it.phone, new Date(it.lastAt).toLocaleDateString()].filter(Boolean).join(', ')}</small></span><b>{it.count}</b></li>
          ))}</ol>
        </section>}
        {stats.did.length > 0 && <Did log={stats.did} />}
        <Copies />
      </>}
    </div>
  );
}

/** How much of a day on Cloudflare's free plan the games take. */
function Room({ days, free }: Stats['awake']) {
  const today = days.find((it) => it.day === new Date().toISOString().slice(0, 10))?.seconds ?? 0;
  const most = days.reduce<Stats['awake']['days'][number] | null>((a, b) => (a && a.seconds >= b.seconds ? a : b), null);
  const row = (what: string, when: string, seconds: number) => (
    <li><span className="who"><b>{what}</b><small>{when}</small></span><b>{minutes(Math.round(seconds / 60))}, {Math.round(seconds / free * 100)}%</b></li>
  );
  return (
    <section>
      <h3>Room on the free plan</h3>
      <p className="aside">Cloudflare’s free plan carries about {Math.round(free / 3600)} hours of games a day, all of them together. After that they stop until midnight UTC, and the admin gets an email well before. With the paid plan they go on.</p>
      <ol className="account-list">
        {row('Games today', 'Since midnight UTC', today)}
        {most && row('Busiest day', `${most.day}, of the last 30`, most.seconds)}
      </ol>
    </section>
  );
}
