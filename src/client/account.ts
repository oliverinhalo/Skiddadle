import { useSyncExternalStore } from 'react';
import { SERVER, store } from './platform';
import { rest } from './update';

export interface AccountInfo {
  id: string;
  email: string;
  name: string;
  admin: boolean;
  lifetime: boolean;
  gamePasses: number;
}

export interface AccountSnapshot {
  account: AccountInfo | null;
  /** Whether the account is known well enough to show either the account or sign-in form without waiting. */
  checked: boolean;
}

const isAccount = (value: Partial<AccountInfo> | null): value is AccountInfo =>
  !!value
  && typeof value.id === 'string'
  && typeof value.name === 'string'
  && typeof value.email === 'string'
  && typeof value.gamePasses === 'number';

const cached = store.get<Partial<AccountInfo> | null>('account', null);
const initial = isAccount(cached) ? cached : null;

let snapshot: AccountSnapshot = { account: initial, checked: !!initial };
let inFlight: Promise<AccountInfo | null> | null = null;
let generation = 0;
const subscribers = new Set<() => void>();

function publish(next: AccountSnapshot) {
  snapshot = next;
  subscribers.forEach((fn) => fn());
}

const subscribe = (fn: () => void) => {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
};

const getSnapshot = () => snapshot;

export function useAccount(): AccountSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Updates the account everywhere at once, without a loading flash. */
export function updateAccount(account: AccountInfo | null) {
  if (account) {
    store.set('account', account);
    store.set('name', account.name);
  } else {
    store.drop('account');
  }
  publish({ account, checked: true });
}

/** Longer than the server waits for the services behind it. A phone with one bar would otherwise wait for ever. */
const PATIENCE = 25_000;

async function ask(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; body: unknown }> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), PATIENCE);
  try {
    const response = await fetch(`${SERVER}${path}`, { ...init, credentials: 'same-origin', signal: stop.signal });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Not from our server, or cut short. Without words of its own it gets the usual ones.
    }
    return { ok: response.ok, status: response.status, body };
  } catch {
    throw new Error(stop.signal.aborted ? 'No answer. Check your signal and try again.' : 'Could not reach the server. Check your signal and try again.');
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAccount(): Promise<AccountInfo | null> {
  const { ok, body } = await ask('/api/auth/me', { cache: 'no-store' });
  if (!ok) throw new Error('Could not check your account. Try again.');
  return body as AccountInfo | null;
}

/** Checks the session with the server, sharing one request between everything that asks at once. */
export function refreshAccount(force = false): Promise<AccountInfo | null> {
  if (inFlight && !force) return inFlight;
  const run = ++generation;
  const request = fetchAccount().then((account) => {
    if (run === generation) updateAccount(account);
    return account;
  }).finally(() => {
    if (inFlight === request) inFlight = null;
  });
  inFlight = request;
  return request;
}

/** What the server says went wrong, and whether it was a password or a code that was not right. */
export class Refused extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}
export const mistyped = (error: unknown) => error instanceof Refused && error.status === 401;
/** Hosting takes an account here, or a pass. */
export const needsPass = (error: unknown) => error instanceof Refused && (error.status === 401 || error.status === 402);

/** Asks the server for something, and puts what it says went wrong into an error. */
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const { ok, status, body } = await ask(path, { ...init, headers: { 'content-type': 'application/json', ...init?.headers } });
  if (!ok) throw new Refused((body as { error?: string } | null)?.error || 'That did not work. Try again.', status);
  return body as T;
}

/**
 * Reads what a page is there to show. Nobody asked for it with a button that they could press again, so it goes on asking
 * until it is here or the page is closed, which is what calling the answer does.
 */
export function follow<T>(get: () => Promise<T>, got: (it: T) => void, wrong: (words: string) => void = () => {}): () => void {
  let here = true;
  void (async () => {
    for (let tries = 0; here; tries++) {
      const [it, error] = await get().then((it) => [it, null] as const, (error: unknown) => [null, error] as const);
      if (!here) return;
      if (it !== null) {
        wrong('');
        return got(it);
      }
      // An answer, and the next one would be the same.
      if (error instanceof Refused && error.status < 500) return wrong(error.message);
      wrong('Could not reach the server. Still trying.');
      await rest(tries);
    }
  })();
  return () => void (here = false);
}

/** A code from an email that somebody still has to type in. */
export interface Awaited {
  step: 'verify' | 'reset';
  challenge: string;
  email: string;
  at: number;
  /** Whether it was on the screen when this page went away. */
  open: boolean;
  /** They wanted to start a game, and need the account for that. */
  hosting: boolean;
}
const KEPT_FOR = 30 * 60_000;

/** Kept on the phone, because while somebody reads the email the phone may throw this page away. */
export const awaited = (): Awaited | null => {
  const it = store.get<Awaited | null>('code', null);
  return it && Date.now() - it.at < KEPT_FOR ? it : null;
};
export const awaitCode = (it: Awaited | null) => (it ? store.set('code', it) : store.drop('code'));
