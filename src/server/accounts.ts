import { DurableObject } from 'cloudflare:workers';
import { type Board, type BoardRow, COUNTS_FROM, type Replay, type StateMsg, wonBy } from '../shared/protocol';
import { HOST_PASSES, type HostPass } from '../shared/vars';
import { FREE_AWAKE, NEARLY } from './allowance';
import { same } from './password';
import { type PushKeys, newPushKeys } from './push';
import { newSecret, stepOf } from './totp';

export interface Account extends Record<string, string | number> {
  id: string;
  email: string;
  name: string;
}

const ARCHIVE_TRACK_LIMIT = 300;
/** A payment page that is still open is used again, and SumUp closes it after half an hour. */
const REUSE_FOR = 25 * 60_000;
/** Longer than it takes SumUp to answer. After that, whoever asked for the page is not going to get it. */
const OPENING_FOR = 20_000;
/** How long to go on asking about a payment that SumUp never called back about. */
const CHASE_FOR = 2 * 60 * 60_000;
/** Somebody whose signal went just as the code was right can send it once more. */
const SPENT_FOR = 2 * 60_000;
const DAY = 24 * 60 * 60_000;
/** What people write is deleted after half a year, or a month after it was dealt with. More than this many at once is somebody being a nuisance. */
const TOLD_FOR = 180 * DAY;
const DEALT_FOR = 30 * DAY;
const TOLD_MOST = 1000;
/** An error that nobody has run into for a month is over. */
const BROKE_FOR = 30 * DAY;
const BROKE_MOST = 200;
/** What each admin did is kept for half a year, and never more than this many. */
const DID_FOR = 180 * DAY;
const DID_MOST = 1000;
/** A copy goes in many pieces, and is one thing to have done. */
const DID_ONCE = 10 * 60_000;
/** How long the admin panel stays open after a code from the authenticator app. */
const OPEN_FOR = 12 * 60 * 60_000;

/**
 * What a copy of everything holds. No passwords, sessions or codes: nobody who finds the file may get in with it. After
 * a restore people choose a new password by email.
 */
export const COPIED = {
  accounts: ['id', 'email', 'name', 'verified', 'created_at'],
  payments: ['id', 'account_id', 'email', 'kind', 'status', 'amount', 'currency', 'provider', 'provider_ref', 'notification_sent', 'created_at'],
  entitlements: ['id', 'account_id', 'email', 'kind', 'source', 'payment_id', 'created_at'],
  host_passes: ['id', 'account_id', 'payment_id', 'source', 'used_game_id', 'created_at'],
  runs: ['id', 'account_id', 'state', 'replay', 'score', 'won', 'catches', 'distance', 'created_at'],
  mode_events: ['run_id', 'day', 'mode'],
  access_daily: ['day', 'source', 'device', 'count'],
  welcomed: ['email_hash'],
} as const;
type Cell = string | number | null;
/** What somebody's rounds come to. */
type Scored = Omit<BoardRow, 'place' | 'you'> & { id: string };
/** When the month began, in the same time zone for everyone. */
const monthOf = (now: number) => Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth());
/** In UTC, which is when Cloudflare starts a new day. */
const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);
const AWAKE_FOR = 30 * DAY;
/** A piece of a copy is about this many letters. */
const PIECE = 4_000_000;

export function prepareArchivedRun(state: StateMsg, replay: Replay, anonymousIds: Set<string>) {
  const tracks = Object.fromEntries(Object.entries(replay.tracks)
    .filter(([id]) => !anonymousIds.has(id))
    .map(([id, track]) => {
      if (track.length <= ARCHIVE_TRACK_LIMIT) return [id, track];
      const compact = Array.from({ length: ARCHIVE_TRACK_LIMIT }, (_, i) =>
        track[Math.round(i * (track.length - 1) / (ARCHIVE_TRACK_LIMIT - 1))]);
      return [id, compact];
    }));
  const late = replay.late && Object.fromEntries(Object.entries(replay.late).filter(([id]) => !anonymousIds.has(id)));
  const archivedState: StateMsg = {
    ...state,
    game: { ...state.game, live: null, drop: null, surprise: null, objectives: null, asking: null, waiting: [], pause: null, claims: [], houseRules: '', savedBy: 0 },
    you: {
      ...state.you,
      tag: '',
      powerups: { ghost: 0, decoy: 0, scan: 0 },
      armed: null,
      lastPing: null,
      outsideSince: null,
      lingers: null,
      lead: null,
      safeUntil: null,
      grab: null,
      beacon: null,
      listen: [],
      warmth: null,
      thaw: null,
    },
    players: state.players.map((player) => anonymousIds.has(player.id)
      ? { ...player, name: 'Anonymous' }
      : player),
    pings: {},
    marks: {},
    live: {},
  };
  return {
    state: archivedState,
    replay: {
      ...replay,
      tracks,
      freed: replay.freed.filter(({ id }) => !anonymousIds.has(id)),
      ...(late && { late }),
    },
  };
}

interface StoredAccount extends Account, Record<string, string | number> {
  salt: string;
  password: string;
  verified: number;
}

interface Challenge extends Record<string, string | number> {
  id: string;
  userId: string;
  codeHash: string;
  expiresAt: number;
  attempts: number;
  kind: string;
}

export type ChallengeKind = 'verify' | 'reset' | 'second';

async function compressReplay(replay: Replay): Promise<string> {
  const compressed = new Uint8Array(await new Response(
    new Blob([JSON.stringify(replay)]).stream().pipeThrough(new CompressionStream('gzip')),
  ).arrayBuffer());
  let binary = '';
  for (let i = 0; i < compressed.length; i += 0x8000) {
    binary += String.fromCharCode(...compressed.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function expandReplay(compressed: string): Promise<Replay> {
  const binary = atob(compressed);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text()) as Replay;
}

const sha256 = async (value: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), (b) => b.toString(16).padStart(2, '0')).join('');

export interface OpenPayment extends Record<string, string | number | null> {
  id: string;
  accountId: string;
  email: string;
  kind: string;
  amount: number;
  currency: string;
  status: string;
  providerRef: string | null;
  url: string | null;
}
const OPEN_PAYMENT = `id, account_id AS accountId, email, kind, amount, currency, status, provider_ref AS providerRef, checkout_url AS url`;

interface Env {
  ADMIN_EMAIL?: string;
  /** Comma-separated addresses allowed to use the admin panel. */
  ADMIN_ACCOUNTS?: string;
  /** Any new word in here forgets the admins' authenticator apps, for whoever lost their phone. */
  ADMIN_RESET?: string;
}

/** Persistent account, replay, payment and aggregate-stat storage. */
export class AccountStore extends DurableObject<Env> {
  /** Visits since the last write. Thousands can come at once, and a write for each is more than one place can do. */
  private visits = new Map<string, number>();
  /** Adding up everybody's games is a lot of reading, and a minute old is new enough. */
  /** By the time from which their rounds count. */
  private boards = new Map<number, { at: number; rows: Scored[] }>();
  /** When each open payment was last looked into. */
  private chased = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const { sql } = ctx.storage;
      sql.exec(`CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        salt TEXT NOT NULL, password TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0
      )`);
      try {
        sql.exec('ALTER TABLE accounts ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0');
      } catch (error) {
        if (!(error instanceof Error) || !/duplicate column name/i.test(error.message)) throw error;
      }
      sql.exec(`CREATE TABLE IF NOT EXISTS challenges (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, code_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL DEFAULT 'verify'
      )`);
      // Accounts made before password resets existed have a challenges table without `kind`.
      try {
        sql.exec("ALTER TABLE challenges ADD COLUMN kind TEXT NOT NULL DEFAULT 'verify'");
      } catch (error) {
        if (!(error instanceof Error) || !/duplicate column name/i.test(error.message)) throw error;
      }
      sql.exec(`CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS runs (
        id TEXT NOT NULL, account_id TEXT NOT NULL, state TEXT NOT NULL, replay TEXT NOT NULL,
        score INTEGER NOT NULL, won INTEGER NOT NULL, catches INTEGER NOT NULL, distance INTEGER NOT NULL,
        created_at INTEGER NOT NULL, PRIMARY KEY (id, account_id)
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY, account_id TEXT, email TEXT NOT NULL, kind TEXT NOT NULL,
        status TEXT NOT NULL, amount INTEGER, currency TEXT, provider TEXT, provider_ref TEXT,
        notification_sent INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
      )`);
      try {
        sql.exec('ALTER TABLE payments ADD COLUMN notification_sent INTEGER NOT NULL DEFAULT 0');
      } catch (error) {
        if (!(error instanceof Error) || !/duplicate column name/i.test(error.message)) throw error;
      }
      try {
        sql.exec('ALTER TABLE payments ADD COLUMN checkout_url TEXT');
      } catch (error) {
        if (!(error instanceof Error) || !/duplicate column name/i.test(error.message)) throw error;
      }
      sql.exec(`CREATE TABLE IF NOT EXISTS entitlements (
        id TEXT PRIMARY KEY, account_id TEXT, email TEXT NOT NULL, kind TEXT NOT NULL,
        source TEXT NOT NULL, payment_id TEXT, created_at INTEGER NOT NULL
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS host_passes (
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL, payment_id TEXT,
        source TEXT NOT NULL, used_game_id TEXT, created_at INTEGER NOT NULL
      )`);
      sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS host_pass_payment ON host_passes (payment_id) WHERE payment_id IS NOT NULL');
      sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS entitlement_payment ON entitlements (payment_id) WHERE payment_id IS NOT NULL');
      // Without these, each of these questions reads the whole table.
      sql.exec('CREATE INDEX IF NOT EXISTS runs_by_account ON runs (account_id, created_at)');
      sql.exec('CREATE INDEX IF NOT EXISTS passes_by_account ON host_passes (account_id)');
      sql.exec('CREATE INDEX IF NOT EXISTS passes_by_game ON host_passes (used_game_id)');
      sql.exec('CREATE INDEX IF NOT EXISTS entitlements_by_account ON entitlements (account_id)');
      sql.exec('CREATE INDEX IF NOT EXISTS entitlements_by_email ON entitlements (email)');
      sql.exec('CREATE INDEX IF NOT EXISTS payments_by_account ON payments (account_id, created_at)');
      sql.exec('CREATE INDEX IF NOT EXISTS sessions_by_account ON sessions (user_id)');
      sql.exec('CREATE INDEX IF NOT EXISTS challenges_by_account ON challenges (user_id)');
      // Whoever used their free game, deleted the account and came back. Only a fingerprint of the address is kept.
      sql.exec('CREATE TABLE IF NOT EXISTS welcomed (email_hash TEXT PRIMARY KEY)');
      sql.exec('UPDATE accounts SET created_at = ? WHERE created_at = 0', Date.now());
      // A signup that was never verified must not reserve an email forever.
      const stale = Date.now() - DAY;
      sql.exec('DELETE FROM challenges WHERE user_id IN (SELECT id FROM accounts WHERE verified = 0 AND created_at < ?)', stale);
      sql.exec('DELETE FROM accounts WHERE verified = 0 AND created_at < ?', stale);
      sql.exec('DELETE FROM challenges WHERE expires_at < ?', stale);
      sql.exec('DELETE FROM sessions WHERE expires_at < ?', Date.now());
      sql.exec(`CREATE TABLE IF NOT EXISTS access_daily (
        day TEXT NOT NULL, source TEXT NOT NULL, device TEXT NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY (day, source, device)
      )`);
      sql.exec('CREATE TABLE IF NOT EXISTS awake_daily (day TEXT PRIMARY KEY, seconds INTEGER NOT NULL)');
      sql.exec(`CREATE TABLE IF NOT EXISTS mode_events (
        run_id TEXT NOT NULL, day TEXT NOT NULL, mode TEXT NOT NULL, PRIMARY KEY (run_id, mode)
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS told (
        id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, reply TEXT NOT NULL, about TEXT NOT NULL,
        created_at INTEGER NOT NULL, done_at INTEGER
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS broke (
        what TEXT NOT NULL, version TEXT NOT NULL, phone TEXT NOT NULL, count INTEGER NOT NULL, last_at INTEGER NOT NULL,
        PRIMARY KEY (what, version)
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS admin_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT, who TEXT NOT NULL, what TEXT NOT NULL, about TEXT NOT NULL, created_at INTEGER NOT NULL
      )`);
      this.forgetTold();
      sql.exec(`CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY, value TEXT NOT NULL
      )`);
      try {
        sql.exec('ALTER TABLE sessions ADD COLUMN second_until INTEGER NOT NULL DEFAULT 0');
      } catch (error) {
        if (!(error instanceof Error) || !/duplicate column name/i.test(error.message)) throw error;
      }
      sql.exec(`CREATE TABLE IF NOT EXISTS second_factor (
        account_id TEXT PRIMARY KEY, secret TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0, last_step INTEGER NOT NULL DEFAULT 0
      )`);
      const forget = env.ADMIN_RESET?.trim();
      if (forget && sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = 'admin.reset'").toArray()[0]?.value !== forget) {
        sql.exec('DELETE FROM second_factor');
        sql.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('admin.reset', ?)", forget);
      }
      // A copy put back must not bring back somebody who asked to be deleted, and it may find people under a new number.
      sql.exec('CREATE TABLE IF NOT EXISTS gone (id TEXT PRIMARY KEY)');
      sql.exec('CREATE TABLE IF NOT EXISTS moved (old_id TEXT PRIMARY KEY, id TEXT NOT NULL)');
      // Accounts from before there were passes got a free one, once. Doing it at every start gave it back to whoever had it taken away.
      if (!sql.exec("SELECT value FROM settings WHERE key = 'welcomed'").toArray().length) {
        sql.exec(
          `INSERT OR IGNORE INTO host_passes (id, account_id, source, created_at)
           SELECT 'welcome:' || id, id, 'signup', ? FROM accounts WHERE verified = 1`,
          Date.now(),
        );
        sql.exec("INSERT INTO settings (key, value) VALUES ('welcomed', '1')");
      }
    });
  }

  accountByEmail(email: string): StoredAccount | null {
    return this.ctx.storage.sql.exec<StoredAccount>(
      'SELECT id, email, name, salt, password, verified FROM accounts WHERE email = ?',
      email,
    ).toArray()[0] ?? null;
  }

  loginAccount(email: string): StoredAccount | null {
    return this.accountByEmail(email);
  }

  accountById(id: string): Account | null {
    const row = this.ctx.storage.sql.exec<Account>(
      'SELECT id, email, name FROM accounts WHERE id = ? AND verified = 1',
      id,
    ).toArray()[0];
    return row ?? null;
  }

  /** False if somebody has an account with that address. One that never got its code makes way, or a lost email would block the address. */
  createAccount(email: string, name: string, salt: string, password: string, userId: string): boolean {
    const before = this.accountByEmail(email);
    if (before && before.verified !== 1) {
      this.ctx.storage.sql.exec('DELETE FROM challenges WHERE user_id = ?', before.id);
      this.ctx.storage.sql.exec('UPDATE entitlements SET account_id = NULL WHERE account_id = ?', before.id);
      this.ctx.storage.sql.exec('DELETE FROM accounts WHERE id = ?', before.id);
    }
    try {
      this.ctx.storage.sql.exec(
        'INSERT INTO accounts (id, email, name, salt, password, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        userId, email, name, salt, password, Date.now(),
      );
      this.ctx.storage.sql.exec(
        'UPDATE entitlements SET account_id = ? WHERE email = ? AND account_id IS NULL',
        userId, email,
      );
      return true;
    } catch (error) {
      if (error instanceof Error && /UNIQUE constraint failed/.test(error.message) && this.accountByEmail(email)) return false;
      throw error;
    }
  }

  createChallenge(id: string, userId: string, codeHash: string, expiresAt: number, kind: ChallengeKind = 'verify') {
    const sql = this.ctx.storage.sql;
    sql.exec('DELETE FROM challenges WHERE user_id = ? AND kind = ?', userId, kind);
    sql.exec(
      'INSERT INTO challenges (id, user_id, code_hash, expires_at, kind) VALUES (?, ?, ?, ?, ?)',
      id, userId, codeHash, expiresAt, kind,
    );
  }

  /** A new code in place of an old one, for whoever still waits for it. Gives the address to send it to. */
  renewChallenge(oldId: string, id: string, codeHash: string, expiresAt: number): string | null {
    const account = this.ctx.storage.sql.exec<{ id: string; email: string }>(
      `SELECT a.id, a.email FROM challenges c JOIN accounts a ON a.id = c.user_id
       WHERE c.id = ? AND c.kind = 'verify' AND a.verified = 0`,
      oldId,
    ).toArray()[0];
    if (!account) return null;
    this.createChallenge(id, account.id, codeHash, expiresAt);
    return account.email;
  }

  async verifyChallenge(id: string, codeHash: string, tokenHash: string, sessionExpires: number): Promise<Account | null> {
    const sql = this.ctx.storage.sql;
    const challenge = sql.exec<Challenge>(
      `SELECT id, user_id AS userId, code_hash AS codeHash, expires_at AS expiresAt, attempts
       FROM challenges WHERE id = ? AND kind = 'verify'`,
      id,
    ).toArray()[0];
    // It stays, so that a new code can be asked for in its place.
    if (!challenge || challenge.expiresAt < Date.now() || challenge.attempts >= 5) return null;
    if (!same(challenge.codeHash, codeHash)) {
      sql.exec("UPDATE challenges SET attempts = attempts + 1 WHERE id = ? AND kind = 'verify'", id);
      return null;
    }
    const wasVerified = sql.exec<{ verified: number }>(
      'SELECT verified FROM accounts WHERE id = ?',
      challenge.userId,
    ).toArray()[0]?.verified === 1;
    sql.exec('UPDATE accounts SET verified = 1 WHERE id = ?', challenge.userId);
    const account = this.accountById(challenge.userId);
    if (!account) return null;
    // Before anything is awaited, so that the same code twice at once cannot do any of this twice.
    sql.exec("UPDATE challenges SET expires_at = MIN(expires_at, ?) WHERE id = ? AND kind = 'verify'", Date.now() + SPENT_FOR, id);
    const before = !wasVerified && sql.exec('SELECT email_hash FROM welcomed WHERE email_hash = ?', await sha256(account.email)).toArray().length;
    if (!wasVerified && !before) {
      sql.exec(
        `INSERT OR IGNORE INTO host_passes (id, account_id, source, created_at)
         VALUES (?, ?, 'signup', ?)`,
        `welcome:${account.id}`, account.id, Date.now(),
      );
    }
    sql.exec('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', tokenHash, account.id, sessionExpires);
    return account;
  }

  /** Spends a reset code, updates the password, and signs out every existing session. */
  async resetPassword(id: string, codeHash: string, salt: string, password: string): Promise<Account | null> {
    const sql = this.ctx.storage.sql;
    const challenge = sql.exec<Challenge>(
      `SELECT id, user_id AS userId, code_hash AS codeHash, expires_at AS expiresAt, attempts
       FROM challenges WHERE id = ? AND kind = 'reset'`,
      id,
    ).toArray()[0];
    if (!challenge || challenge.expiresAt < Date.now() || challenge.attempts >= 5) {
      if (challenge) sql.exec("DELETE FROM challenges WHERE id = ? AND kind = 'reset'", id);
      return null;
    }
    if (!same(challenge.codeHash, codeHash)) {
      sql.exec("UPDATE challenges SET attempts = attempts + 1 WHERE id = ? AND kind = 'reset'", id);
      return null;
    }
    const account = sql.exec<{ id: string }>(
      'SELECT id FROM accounts WHERE id = ? AND verified = 1',
      challenge.userId,
    ).toArray()[0];
    if (!account) {
      sql.exec("DELETE FROM challenges WHERE id = ? AND kind = 'reset'", id);
      return null;
    }
    sql.exec('UPDATE accounts SET salt = ?, password = ? WHERE id = ?', salt, password, account.id);
    sql.exec('DELETE FROM challenges WHERE user_id = ?', account.id);
    sql.exec('DELETE FROM sessions WHERE user_id = ?', account.id);
    return this.accountById(account.id);
  }

  /** Checks the old password again before saving the new one, keeping only the current session. */
  async changePassword(accountId: string, currentHash: string, salt: string, password: string, keepSessionHash: string): Promise<boolean> {
    const sql = this.ctx.storage.sql;
    const stored = sql.exec<{ password: string }>(
      'SELECT password FROM accounts WHERE id = ? AND verified = 1',
      accountId,
    ).toArray()[0];
    if (!stored || !same(stored.password, currentHash)) return false;
    sql.exec('UPDATE accounts SET salt = ?, password = ? WHERE id = ?', salt, password, accountId);
    sql.exec('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', accountId, keepSessionHash);
    return true;
  }

  async accountForSession(tokenHash: string): Promise<Account | null> {
    const sql = this.ctx.storage.sql;
    const row = sql.exec<{ userId: string; expiresAt: number }>(
      'SELECT user_id AS userId, expires_at AS expiresAt FROM sessions WHERE token_hash = ?',
      tokenHash,
    ).toArray()[0];
    if (!row) return null;
    if (row.expiresAt < Date.now()) {
      sql.exec('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
      return null;
    }
    return this.accountById(row.userId);
  }

  revokeSession(tokenHash: string) {
    this.ctx.storage.sql.exec('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
  }

  createSessionForVerifiedAccount(email: string, tokenHash: string, expiresAt: number): Account | null {
    const account = this.ctx.storage.sql.exec<{ id: string }>(
      'SELECT id FROM accounts WHERE email = ? AND verified = 1',
      email,
    ).toArray()[0];
    if (!account) return null;
    this.ctx.storage.sql.exec(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      tokenHash, account.id, expiresAt,
    );
    return this.accountById(account.id);
  }

  async recordRun(id: string, accountId: string, state: StateMsg, replay: Replay, score?: number): Promise<boolean> {
    const mine = state.players.find((p) => p.id === state.you.id);
    if (!mine) return false;
    // Somebody may delete their account during a game.
    if (!this.ctx.storage.sql.exec('SELECT id FROM accounts WHERE id = ?', accountId).toArray().length) return false;
    const won = wonBy(state.game, mine);
    const storedReplay = await compressReplay(replay);
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO runs (id, account_id, state, replay, score, won, catches, distance, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, accountId, JSON.stringify(state), storedReplay, score ?? mine.points, Number(won), mine.catches, mine.distance, Date.now(),
    );
    return true;
  }

  /** Made up once, and the same ever after. */
  async salt(): Promise<string> {
    const made = await this.ctx.storage.get<string>('salt');
    if (made) return made;
    const fresh = crypto.randomUUID();
    await this.ctx.storage.put('salt', fresh);
    return fresh;
  }

  /** What the browsers' push services know this website by. Made once too, as every address they give out goes with it. */
  async pushKeys(): Promise<PushKeys> {
    const made = await this.ctx.storage.get<PushKeys>('pushKeys');
    if (made) return made;
    const fresh = await newPushKeys();
    // Somebody else may have asked in the meantime.
    const first = await this.ctx.storage.get<PushKeys>('pushKeys');
    if (first) return first;
    await this.ctx.storage.put('pushKeys', fresh);
    return fresh;
  }

  /** Which of these accounts are there no more. */
  gone(ids: string[]): string[] {
    return ids.filter((id) => !this.ctx.storage.sql.exec('SELECT id FROM accounts WHERE id = ?', id).toArray().length);
  }

  /** Somebody had no signal at the end, and their steps came later. Only for who still has the run. */
  async completeRun(id: string, accountId: string, state: StateMsg, replay: Replay) {
    const saved = () => this.ctx.storage.sql.exec<{ state: string }>('SELECT state FROM runs WHERE id = ? AND account_id = ?', id, accountId).toArray()[0]?.state;
    for (let was = saved(); was; was = saved()) {
      // Somebody may have deleted their account since, and they stay out of it. Also if they do that just now.
      const gone = (JSON.parse(was) as StateMsg).players.filter((p) => p.name === 'Anonymous').map((p) => p.id);
      const whole = prepareArchivedRun(state, replay, new Set(gone));
      const storedReplay = await compressReplay(whole.replay);
      if (saved() !== was) continue;
      this.ctx.storage.sql.exec('UPDATE runs SET state = ?, replay = ?, distance = ? WHERE id = ? AND account_id = ?',
        JSON.stringify(whole.state), storedReplay, state.players.find((p) => p.id === state.you.id)?.distance ?? 0, id, accountId);
      this.boards.clear();
      return;
    }
  }

  listRuns(accountId: string) {
    return this.ctx.storage.sql.exec<{ id: string; state: string; createdAt: number; score: number; won: number; catches: number; distance: number }>(
      'SELECT id, state, created_at AS createdAt, score, won, catches, distance FROM runs WHERE account_id = ? ORDER BY created_at DESC LIMIT 100',
      accountId,
    ).toArray();
  }

  async getRun(id: string, accountId: string) {
    const row = this.ctx.storage.sql.exec<{ state: string; replay: string }>(
      'SELECT state, replay FROM runs WHERE id = ? AND account_id = ?',
      id, accountId,
    ).toArray()[0] ?? null;
    return row ? { state: row.state, replay: await expandReplay(row.replay) } : null;
  }

  deleteRun(id: string, accountId: string) {
    this.ctx.storage.sql.exec('DELETE FROM runs WHERE id = ? AND account_id = ?', id, accountId);
    this.boards.clear();
  }

  /**
   * Everything about somebody, for good. In the games that others saved they become Anonymous, and their route goes.
   * Payments stay in the books, with nothing in them that says whose they were.
   */
  async deleteAccount(accountId: string): Promise<boolean> {
    const sql = this.ctx.storage.sql;
    const account = this.accountById(accountId);
    if (!account) return false;
    for (const { id } of sql.exec<{ id: string }>('SELECT id FROM runs WHERE account_id = ?', accountId).toArray()) {
      const own = sql.exec<{ state: string }>('SELECT state FROM runs WHERE id = ? AND account_id = ?', id, accountId).toArray()[0];
      if (!own) continue;
      const them = new Set([(JSON.parse(own.state) as StateMsg).you.id]);
      const others = sql.exec<{ owner: string; state: string; replay: string }>(
        'SELECT account_id AS owner, state, replay FROM runs WHERE id = ? AND account_id != ?', id, accountId,
      ).toArray();
      for (const run of others) {
        const without = prepareArchivedRun(JSON.parse(run.state) as StateMsg, await expandReplay(run.replay), them);
        sql.exec('UPDATE runs SET state = ?, replay = ? WHERE id = ? AND account_id = ?',
          JSON.stringify(without.state), await compressReplay(without.replay), id, run.owner);
      }
    }
    const fingerprint = await sha256(account.email);
    const unused = sql.exec('SELECT id FROM host_passes WHERE id = ? AND used_game_id IS NULL', `welcome:${accountId}`).toArray().length;
    if (!unused) sql.exec('INSERT OR IGNORE INTO welcomed (email_hash) VALUES (?)', fingerprint);
    sql.exec('DELETE FROM sessions WHERE user_id = ?', accountId);
    sql.exec('DELETE FROM challenges WHERE user_id = ?', accountId);
    sql.exec('DELETE FROM runs WHERE account_id = ?', accountId);
    sql.exec('DELETE FROM host_passes WHERE account_id = ?', accountId);
    sql.exec('DELETE FROM entitlements WHERE account_id = ? OR email = ?', accountId, account.email);
    sql.exec("UPDATE payments SET account_id = NULL, email = '' WHERE account_id = ?", accountId);
    sql.exec('DELETE FROM second_factor WHERE account_id = ?', accountId);
    sql.exec('DELETE FROM told WHERE reply = ?', account.email.toLowerCase());
    // That it was done stays, and to whom or by whom does not.
    sql.exec("UPDATE admin_log SET who = 'a deleted account' WHERE who = ?", account.email.toLowerCase());
    sql.exec("UPDATE admin_log SET about = 'a deleted account' WHERE about = ?", account.email.toLowerCase());
    sql.exec('INSERT OR IGNORE INTO gone (id) VALUES (?)', accountId);
    sql.exec('DELETE FROM accounts WHERE id = ?', accountId);
    this.boards.clear();
    return true;
  }

  hasLifetimePass(accountId: string, email: string) {
    return this.ctx.storage.sql.exec<{ id: string }>(
      'SELECT id FROM entitlements WHERE kind = ? AND (account_id = ? OR email = ?) LIMIT 1',
      'lifetime', accountId, email,
    ).toArray().length > 0;
  }

  availableHostPasses(accountId: string) {
    return this.ctx.storage.sql.exec<{ total: number }>(
      'SELECT COUNT(*) AS total FROM host_passes WHERE account_id = ? AND used_game_id IS NULL',
      accountId,
    ).toArray()[0]?.total ?? 0;
  }

  canHost(accountId: string, email: string) {
    return this.hasLifetimePass(accountId, email) || this.availableHostPasses(accountId) > 0;
  }

  /** Claims one unused pass when a hosted game starts, without charging the same game twice. */
  claimHostPass(accountId: string, gameId: string): boolean {
    const sql = this.ctx.storage.sql;
    const email = sql.exec<{ email: string }>('SELECT email FROM accounts WHERE id = ?', accountId).toArray()[0]?.email ?? '';
    if (this.hasLifetimePass(accountId, email)) return true;
    // Whoever paid for it. The host may be somebody else by now.
    const alreadyClaimed = sql.exec<{ id: string }>('SELECT id FROM host_passes WHERE used_game_id = ? LIMIT 1', gameId).toArray().length > 0;
    if (alreadyClaimed) return true;
    return sql.exec<{ id: string }>(
      `UPDATE host_passes SET used_game_id = ?
       WHERE id = (
         SELECT id FROM host_passes
         WHERE account_id = ? AND used_game_id IS NULL ORDER BY created_at, id LIMIT 1
       ) AND used_game_id IS NULL
       RETURNING id`,
      gameId, accountId,
    ).toArray().length > 0;
  }

  /** What `vars.ts` says, until somebody changes it in the admin panel. */
  getPrices() {
    const rows = this.ctx.storage.sql.exec<{ key: string; value: string }>(
      "SELECT key, value FROM settings WHERE key IN ('price.game', 'price.lifetime')",
    ).toArray();
    return { game: HOST_PASSES.game.amount, lifetime: HOST_PASSES.lifetime.amount, ...Object.fromEntries(rows.map((row) => [row.key.slice(6), Number(row.value)])) } as Record<HostPass, number>;
  }

  setPrice(kind: HostPass, amount: number) {
    this.ctx.storage.sql.exec('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', `price.${kind}`, String(amount));
  }

  /** Starts a payment, or gives the one that is open already: asking twice must never end in paying twice. */
  beginPayment(id: string, accountId: string, email: string, kind: 'lifetime' | 'game', amount: number): { fresh: boolean; payment: OpenPayment } {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    const open = sql.exec<OpenPayment>(
      `SELECT ${OPEN_PAYMENT} FROM payments
       WHERE account_id = ? AND kind = ? AND amount = ? AND status = 'pending' AND created_at > ? AND (checkout_url IS NOT NULL OR created_at > ?)
       ORDER BY created_at DESC LIMIT 1`,
      accountId, kind, amount, now - REUSE_FOR, now - OPENING_FOR,
    ).toArray()[0];
    if (open) return { fresh: false, payment: open };
    this.createPayment(id, accountId, email, kind, amount);
    return { fresh: true, payment: { id, accountId, email, kind, amount, currency: 'GBP', status: 'pending', providerRef: null, url: null } };
  }

  createPayment(id: string, accountId: string, email: string, kind: 'lifetime' | 'game', amount: number) {
    this.ctx.storage.sql.exec(
      `INSERT INTO payments (id, account_id, email, kind, status, amount, currency, provider, created_at)
       VALUES (?, ?, ?, ?, 'pending', ?, 'GBP', 'sumup', ?)`,
      id, accountId, email, kind, amount, Date.now(),
    );
  }

  setPaymentReference(id: string, providerReference: string, url: string | null = null) {
    this.ctx.storage.sql.exec(
      'UPDATE payments SET provider_ref = ?, checkout_url = ? WHERE id = ? AND status = ?',
      providerReference, url, id, 'pending',
    );
  }

  /** It came to nothing, as far as anyone can tell. SumUp may still say otherwise later, and then it counts. */
  closePayment(id: string) {
    this.ctx.storage.sql.exec("UPDATE payments SET status = 'failed' WHERE id = ? AND status = 'pending'", id);
  }

  /** Payments nobody has heard the end of, each at most every 15 seconds. */
  openPayments(accountId: string): OpenPayment[] {
    const now = Date.now();
    for (const [id, at] of this.chased) if (at < now - CHASE_FOR) this.chased.delete(id);
    const due = this.ctx.storage.sql.exec<OpenPayment>(
      `SELECT ${OPEN_PAYMENT} FROM payments
       WHERE account_id = ? AND status = 'pending' AND provider_ref IS NOT NULL AND created_at > ? ORDER BY created_at DESC LIMIT 3`,
      accountId, now - CHASE_FOR,
    ).toArray().filter(({ id }) => (this.chased.get(id) ?? 0) < now - 15_000);
    for (const { id } of due) this.chased.set(id, now);
    return due;
  }

  paymentForReference(providerReference: string) {
    return this.ctx.storage.sql.exec<{
      id: string; accountId: string; email: string; kind: string; amount: number; currency: string; status: string;
    }>(
      `SELECT id, account_id AS accountId, email, kind, amount, currency, status
       FROM payments WHERE provider = 'sumup' AND provider_ref = ?`,
      providerReference,
    ).toArray()[0] ?? null;
  }

  paymentById(id: string, accountId: string) {
    return this.ctx.storage.sql.exec<{
      id: string; accountId: string; email: string; kind: string; amount: number; currency: string; status: string; providerRef: string | null;
    }>(
      `SELECT id, account_id AS accountId, email, kind, amount, currency, status, provider_ref AS providerRef
       FROM payments WHERE id = ? AND account_id = ? AND provider = 'sumup'`,
      id, accountId,
    ).toArray()[0] ?? null;
  }

  completePayment(providerReference: string, amount: number, currency: string) {
    const payment = this.paymentForReference(providerReference);
    // One that failed can still be paid: SumUp's page lets people try another card.
    if (!payment || !['pending', 'failed', 'paid'].includes(payment.status)
      || payment.amount !== amount || payment.currency !== currency || currency !== 'GBP') return false;

    if (payment.kind === 'lifetime') {
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO entitlements (id, account_id, email, kind, source, payment_id, created_at)
         VALUES (?, ?, ?, 'lifetime', 'sumup', ?, ?)`,
        payment.id, payment.accountId, payment.email, payment.id, Date.now(),
      );
    } else if (payment.kind === 'game') {
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO host_passes (id, account_id, payment_id, source, created_at)
         VALUES (?, ?, ?, 'sumup', ?)`,
        payment.id, payment.accountId, payment.id, Date.now(),
      );
    } else return false;

    this.ctx.storage.sql.exec('UPDATE payments SET status = ? WHERE id = ?', 'paid', payment.id);
    return true;
  }

  claimPaymentNotification(paymentId: string): {
    email: string; kind: string; amount: number; createdAt: number;
  } | null {
    const sql = this.ctx.storage.sql;
    const row = sql.exec<{ email: string; kind: string; amount: number; createdAt: number }>(
      `UPDATE payments SET notification_sent = 1
       WHERE id = ? AND status = 'paid' AND notification_sent = 0
       RETURNING email, kind, amount, created_at AS createdAt`, paymentId,
    ).toArray()[0];
    return row ?? null;
  }

  private forgetTold() {
    this.ctx.storage.sql.exec('DELETE FROM told WHERE created_at < ? OR done_at < ?', Date.now() - TOLD_FOR, Date.now() - DEALT_FOR);
    this.ctx.storage.sql.exec('DELETE FROM broke WHERE last_at < ?', Date.now() - BROKE_FOR);
    this.ctx.storage.sql.exec('DELETE FROM admin_log WHERE created_at < ?', Date.now() - DID_FOR);
  }

  /** Writes down what an admin did, and to whose account, for the other admins to see. */
  adminDid(who: string, what: string, about = '', inPieces = false) {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    if (inPieces && sql.exec('SELECT id FROM admin_log WHERE who = ? AND what = ? AND created_at > ?', who, what, now - DID_ONCE).toArray().length) return;
    sql.exec('INSERT INTO admin_log (who, what, about, created_at) VALUES (?, ?, ?, ?)', who, what, about, now);
    sql.exec('DELETE FROM admin_log WHERE id <= (SELECT MAX(id) FROM admin_log) - ?', DID_MOST);
    this.forgetTold();
  }

  /** Counts an error, with the phone that had it last. */
  broke(what: string, version: string, phone: string) {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    if (sql.exec('UPDATE broke SET count = count + 1, phone = ?, last_at = ? WHERE what = ? AND version = ?', phone, now, what, version).rowsWritten) return;
    this.forgetTold();
    if (sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM broke').toArray()[0].count >= BROKE_MOST) return;
    sql.exec('INSERT INTO broke (what, version, phone, count, last_at) VALUES (?, ?, ?, 1, ?)', what, version, phone, now);
  }

  /** Something a player wrote. Says whether it is the first in a day, or null if there is no room. */
  tell(text: string, reply: string, about: string): { first: boolean } | null {
    const sql = this.ctx.storage.sql;
    this.forgetTold();
    if (sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM told').toArray()[0].count >= TOLD_MOST) return null;
    const mailed = Number(sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = 'told.mailed'").toArray()[0]?.value ?? 0);
    const now = Date.now(), first = now - mailed >= DAY;
    sql.exec('INSERT INTO told (text, reply, about, created_at) VALUES (?, ?, ?, ?)', text, reply, about, now);
    if (first) sql.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('told.mailed', ?)", String(now));
    return { first };
  }

  dealtWith(id: number, done: boolean) {
    this.ctx.storage.sql.exec('UPDATE told SET done_at = ? WHERE id = ?', done ? Date.now() : null, id);
  }

  weeklyReport(since: number) {
    const sql = this.ctx.storage.sql;
    this.forgetTold();
    return {
      told: sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM told WHERE done_at IS NULL').toArray()[0]?.count ?? 0,
      broke: sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM broke WHERE last_at >= ?', since).toArray()[0]?.count ?? 0,
      signups: sql.exec<{ count: number }>(
        'SELECT COUNT(*) AS count FROM accounts WHERE verified = 1 AND created_at >= ?', since,
      ).toArray()[0]?.count ?? 0,
      games: sql.exec<{ count: number }>(
        'SELECT COUNT(DISTINCT run_id) AS count FROM mode_events WHERE mode = \'all games\' AND day >= ?',
        new Date(since).toISOString().slice(0, 10),
      ).toArray()[0]?.count ?? 0,
      earned: sql.exec<{ total: number }>(
        `SELECT COALESCE(SUM(amount), 0) AS total FROM payments
         WHERE status = 'paid' AND created_at >= ?`, since,
      ).toArray()[0]?.total ?? 0,
      lifetime: sql.exec<{ email: string; amount: number; createdAt: number }>(
        `SELECT email, amount, created_at AS createdAt FROM payments
         WHERE status = 'paid' AND kind = 'lifetime' ORDER BY created_at DESC LIMIT 1000`,
      ).toArray(),
    };
  }

  releasePaymentNotification(paymentId: string) {
    this.ctx.storage.sql.exec(
      'UPDATE payments SET notification_sent = 0 WHERE id = ? AND status = \'paid\'', paymentId,
    );
  }

  recordAccess(day: string, source: string, device: string) {
    const key = JSON.stringify([day, source, device]);
    if (!this.visits.size) setTimeout(() => this.writeVisits(), 5000);
    this.visits.set(key, (this.visits.get(key) ?? 0) + 1);
  }

  private writeVisits() {
    for (const [key, count] of this.visits) {
      const [day, source, device] = JSON.parse(key) as string[];
      this.ctx.storage.sql.exec(
        `INSERT INTO access_daily (day, source, device, count) VALUES (?, ?, ?, ?)
         ON CONFLICT(day, source, device) DO UPDATE SET count = count + excluded.count`,
        day, source, device, count,
      );
    }
    this.visits.clear();
  }

  recordModes(runId: string, day: string, modes: string[]) {
    for (const mode of modes) this.ctx.storage.sql.exec(
      'INSERT OR IGNORE INTO mode_events (run_id, day, mode) VALUES (?, ?, ?)',
      runId, day, mode,
    );
  }

  /** Adds to how long games ran today. Says so once, when that comes near what the free plan carries in a day. */
  played(seconds: number): boolean {
    const sql = this.ctx.storage.sql;
    const now = Date.now(), today = dayOf(now);
    sql.exec('INSERT INTO awake_daily (day, seconds) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET seconds = seconds + excluded.seconds', today, seconds);
    sql.exec('DELETE FROM awake_daily WHERE day <= ?', dayOf(now - AWAKE_FOR));
    const total = sql.exec<{ seconds: number }>('SELECT seconds FROM awake_daily WHERE day = ?', today).toArray()[0].seconds;
    const near = FREE_AWAKE * NEARLY;
    return total >= near && total - seconds < near;
  }

  grantLifetime(email: string, id: string) {
    this.ctx.storage.sql.exec(
      'INSERT INTO entitlements (id, account_id, email, kind, source, created_at) VALUES (?, (SELECT id FROM accounts WHERE email = ?), ?, ?, ?, ?)',
      id, email, email, 'lifetime', 'admin-free', Date.now(),
    );
  }

  adjustFreePasses(email: string, change: number): boolean {
    const sql = this.ctx.storage.sql;
    const account = sql.exec<{ id: string }>(
      'SELECT id FROM accounts WHERE lower(email) = lower(?) AND verified = 1', email,
    ).toArray()[0];
    if (!account) return false;
    if (change > 0) {
      for (let i = 0; i < change; i++) {
        sql.exec(
          'INSERT INTO host_passes (id, account_id, source, created_at) VALUES (?, ?, \'admin-free\', ?)',
          `admin:${account.id}:${crypto.randomUUID()}`, account.id, Date.now(),
        );
      }
    } else if (change < 0) {
      for (let i = 0; i < -change; i++) {
        sql.exec(
          `DELETE FROM host_passes WHERE id = (
             SELECT id FROM host_passes WHERE account_id = ? AND source = 'admin-free' AND used_game_id IS NULL
             ORDER BY created_at DESC, id DESC LIMIT 1
           )`, account.id,
        );
      }
    }
    return true;
  }

  adminStats() {
    this.writeVisits();
    const sql = this.ctx.storage.sql;
    return {
      access: this.ctx.storage.sql.exec<{ day: string; source: string; device: string; count: number }>(
        'SELECT day, source, device, count FROM access_daily ORDER BY day DESC LIMIT 500',
      ).toArray(),
      modes: sql.exec<{ day: string; mode: string; count: number }>(
        'SELECT day, mode, COUNT(*) AS count FROM mode_events GROUP BY day, mode ORDER BY day DESC LIMIT 500',
      ).toArray(),
      awake: {
        days: sql.exec<{ day: string; seconds: number }>('SELECT day, seconds FROM awake_daily ORDER BY day DESC').toArray(),
        free: FREE_AWAKE,
      },
      accounts: sql.exec<{ total: number }>(
        'SELECT COUNT(*) AS total FROM accounts WHERE verified = 1',
      ).toArray()[0]?.total ?? 0,
      payments: sql.exec<{ id: string; email: string; kind: string; amount: number; createdAt: number; paidAt: number | null }>(
        `SELECT p.id, p.email, p.kind, p.amount, p.created_at AS createdAt,
          CASE WHEN p.status = 'paid' THEN p.created_at ELSE NULL END AS paidAt
         FROM payments p WHERE p.status = 'paid' ORDER BY p.created_at DESC LIMIT 1000`,
      ).toArray(),
      signups: sql.exec<{ day: string; count: number }>(
        `SELECT substr(datetime(created_at / 1000, 'unixepoch'), 1, 10) AS day, COUNT(*) AS count
         FROM accounts WHERE verified = 1 GROUP BY day ORDER BY day DESC LIMIT 500`,
      ).toArray(),
      told: sql.exec<{ id: number; text: string; reply: string; about: string; createdAt: number }>(
        'SELECT id, text, reply, about, created_at AS createdAt FROM told WHERE done_at IS NULL ORDER BY id DESC LIMIT 200',
      ).toArray(),
      broke: sql.exec<{ what: string; version: string; phone: string; count: number; lastAt: number }>(
        'SELECT what, version, phone, count, last_at AS lastAt FROM broke ORDER BY last_at DESC LIMIT 20',
      ).toArray(),
      did: sql.exec<{ id: number; who: string; what: string; about: string; createdAt: number }>(
        'SELECT id, who, what, about, created_at AS createdAt FROM admin_log ORDER BY id DESC LIMIT 100',
      ).toArray(),
      // Payment pages that SumUp would not open, since the last one that it did.
      refused: sql.exec<{ total: number }>(
        `SELECT COUNT(*) AS total FROM payments WHERE status = 'failed' AND provider_ref IS NULL
         AND created_at > (SELECT COALESCE(MAX(created_at), 0) FROM payments WHERE provider_ref IS NOT NULL)`,
      ).toArray()[0]?.total ?? 0,
    };
  }

  searchAccounts(query: string, offset = 0) {
    return this.ctx.storage.sql.exec<{
      name: string; email: string; lifetime: number; gamePasses: number; paidGamePasses: number;
    }>(
      `SELECT a.name, a.email,
       EXISTS(SELECT 1 FROM entitlements e WHERE e.kind = 'lifetime'
         AND (e.account_id = a.id OR lower(e.email) = lower(a.email))) AS lifetime,
       (SELECT COUNT(*) FROM host_passes h WHERE h.account_id = a.id AND h.used_game_id IS NULL) AS gamePasses,
       (SELECT COUNT(*) FROM host_passes h WHERE h.account_id = a.id
         AND h.source = 'sumup' AND h.used_game_id IS NULL) AS paidGamePasses
       FROM accounts a
       WHERE a.verified = 1 AND (? = '' OR instr(lower(a.name), lower(?)) > 0 OR instr(lower(a.email), lower(?)) > 0)
       ORDER BY a.name COLLATE NOCASE, a.email COLLATE NOCASE LIMIT 51 OFFSET ?`,
      query, query, query, offset,
    ).toArray();
  }

  revokeHostingAccess(email: string) {
    const sql = this.ctx.storage.sql;
    const accountId = sql.exec<{ id: string }>(
      'SELECT id FROM accounts WHERE lower(email) = lower(?) AND verified = 1',
      email,
    ).toArray()[0]?.id;
    if (!accountId) return false;
    sql.exec(
      `DELETE FROM entitlements WHERE kind = 'lifetime'
       AND (account_id = ? OR lower(email) = lower(?))`,
      accountId, email,
    );
    sql.exec('DELETE FROM host_passes WHERE account_id = ? AND used_game_id IS NULL', accountId);
    return true;
  }

  /** Who it is, if they look after the site, and what is left to do before the panel opens. */
  async adminSession(tokenHash: string): Promise<{ id: string; email: string; step: 'open' | 'code' | 'setup' } | null> {
    const account = await this.accountForSession(tokenHash);
    if (!account || !this.isAdmin(account.email)) return null;
    const { sql } = this.ctx.storage;
    const app = sql.exec<{ confirmed: number }>('SELECT confirmed FROM second_factor WHERE account_id = ?', account.id).toArray()[0];
    const until = sql.exec<{ until: number }>('SELECT second_until AS until FROM sessions WHERE token_hash = ?', tokenHash).toArray()[0]?.until ?? 0;
    return { id: account.id, email: account.email, step: !app?.confirmed ? 'setup' : until > Date.now() ? 'open' : 'code' };
  }

  /** The secret for a new authenticator app, for whoever can read the admin's email. It counts once it has given a right code. */
  startSecondFactor(accountId: string, challengeId: string, codeHash: string): string | null {
    const { sql } = this.ctx.storage;
    const challenge = sql.exec<Challenge>(
      `SELECT id, user_id AS userId, code_hash AS codeHash, expires_at AS expiresAt, attempts FROM challenges
       WHERE id = ? AND user_id = ? AND kind = 'second'`, challengeId, accountId,
    ).toArray()[0];
    if (!challenge || challenge.expiresAt < Date.now() || challenge.attempts >= 5) return null;
    if (!same(challenge.codeHash, codeHash)) {
      sql.exec('UPDATE challenges SET attempts = attempts + 1 WHERE id = ?', challengeId);
      return null;
    }
    sql.exec('DELETE FROM challenges WHERE id = ?', challengeId);
    if (sql.exec('SELECT 1 FROM second_factor WHERE account_id = ? AND confirmed = 1', accountId).toArray().length) return null;
    const secret = newSecret();
    sql.exec('INSERT OR REPLACE INTO second_factor (account_id, secret) VALUES (?, ?)', accountId, secret);
    return secret;
  }

  async passSecondFactor(tokenHash: string, accountId: string, code: string): Promise<boolean> {
    const { sql } = this.ctx.storage;
    const app = sql.exec<{ secret: string }>('SELECT secret FROM second_factor WHERE account_id = ?', accountId).toArray()[0];
    const step = app && await stepOf(app.secret, code, Date.now());
    if (!step) return false;
    // Each code works once, so one that somebody saw over a shoulder is worth nothing. And the secret may be a new one by now.
    const used = sql.exec('UPDATE second_factor SET last_step = ?, confirmed = 1 WHERE account_id = ? AND secret = ? AND last_step < ?', step, accountId, app.secret, step);
    if (!used.rowsWritten) return false;
    sql.exec('UPDATE sessions SET second_until = ? WHERE token_hash = ? AND user_id = ?', Date.now() + OPEN_FOR, tokenHash, accountId);
    return true;
  }

  /** The next piece of a table, and where the one after it starts. */
  copyOut(table: keyof typeof COPIED, after: number): { rows: Record<string, Cell>[]; next: number | null } {
    this.writeVisits();
    const rows: Record<string, Cell>[] = [];
    let size = 0;
    // The names come from the list above and never from whoever asks.
    for (const { rowid, ...row } of this.ctx.storage.sql.exec<Record<string, Cell>>(
      `SELECT rowid, ${COPIED[table].join(', ')} FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 1000`, after,
    )) {
      rows.push(row);
      for (const cell of Object.values(row)) size += typeof cell === 'string' ? cell.length : 8;
      if (size > PIECE || rows.length === 1000) return { rows, next: rowid as number };
    }
    return { rows, next: null };
  }

  /** Puts back what is missing, and changes nothing that is there. Gives how many rows that were, or null if it makes no sense. */
  copyIn(table: keyof typeof COPIED, rows: unknown[]): number | null {
    const { sql } = this.ctx.storage;
    const names = COPIED[table];
    const sound = (row: unknown): row is Record<string, Cell> => !!row && typeof row === 'object'
      && names.every((name) => ['string', 'number'].includes(typeof (row as Record<string, unknown>)[name]) || (row as Record<string, unknown>)[name] === null);
    if (!rows.every(sound)) return null;
    const has = (query: string, value: Cell) => sql.exec(query, value).toArray().length > 0;
    let added = 0;
    this.ctx.storage.transactionSync(() => {
      for (const row of rows as Record<string, Cell>[]) {
        const values = { ...row };
        if (table === 'accounts') {
          if (row.verified !== 1 || has('SELECT 1 FROM gone WHERE id = ?', row.id)) continue;
          const now = this.accountByEmail(String(row.email));
          if (now && now.id !== row.id) sql.exec('INSERT OR REPLACE INTO moved (old_id, id) VALUES (?, ?)', row.id, now.id);
          if (now) continue;
        } else if ('account_id' in row && row.account_id !== null) {
          const moved = sql.exec<{ id: string }>('SELECT id FROM moved WHERE old_id = ?', row.account_id).toArray()[0];
          // Whoever has signed up again has had the free game that comes with it.
          if (moved && row.source === 'signup') continue;
          if (moved) values.account_id = moved.id;
          if (!has('SELECT 1 FROM accounts WHERE id = ?', values.account_id)) continue;
        }
        const extra = table === 'accounts' ? ['salt', 'password'] : [];
        const all = [...names, ...extra];
        added += sql.exec(
          `INSERT OR IGNORE INTO ${table} (${all.join(', ')}) VALUES (${all.map(() => '?').join(', ')})`,
          // No password fits an empty one.
          ...names.map((name) => values[name]), ...extra.map(() => ''),
        ).rowsWritten ? 1 : 0;
      }
    });
    this.boards.clear();
    return added;
  }

  /** The first hundred, and whoever asks if they come after those. Without an account there is nobody to have played together with. */
  leaderboard(which: Board = 'ever', accountId = ''): BoardRow[] {
    const rows = which === 'together' ? this.addUp('r.id IN (SELECT id FROM runs WHERE account_id = ?)', accountId) : this.boardFrom(which === 'month' ? monthOf(Date.now()) : 0);
    return rows.flatMap(({ id, ...row }, i) => (i < 100 || id === accountId ? [{ place: i + 1, you: id === accountId, ...row }] : []));
  }

  private boardFrom(from: number) {
    const kept = this.boards.get(from);
    if (kept && kept.at >= Date.now() - 60_000) return kept.rows;
    // Last month's is of no use any more.
    for (const other of this.boards.keys()) if (other && other !== from) this.boards.delete(other);
    const rows = this.addUp('r.created_at >= ?', from);
    this.boards.set(from, { at: Date.now(), rows });
    return rows;
  }

  private addUp(only: string, value: Cell) {
    return this.ctx.storage.sql.exec<Scored>(
      `SELECT a.id, a.name, COUNT(r.id) AS games, SUM(r.won) AS wins, SUM(r.score) AS score,
       SUM(r.catches) AS catches, SUM(r.distance) AS distance FROM accounts a
       JOIN runs r ON r.account_id = a.id
       WHERE ${only} AND COALESCE(json_extract(r.state, '$.game.endedAt') - json_extract(r.state, '$.game.startedAt'), ?) >= ?
       GROUP BY a.id ORDER BY wins DESC, score DESC, a.name`,
      value, COUNTS_FROM * 60_000, COUNTS_FROM * 60_000,
    ).toArray();
  }

  isAdmin(email: string) {
    const allowed = [this.env.ADMIN_EMAIL ?? '', ...(this.env.ADMIN_ACCOUNTS ?? '').split(',')]
      .map((value) => value.trim().toLowerCase()).filter(Boolean);
    return allowed.includes(email.trim().toLowerCase());
  }
}
