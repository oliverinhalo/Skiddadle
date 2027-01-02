import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import type { Replay, StateMsg } from '../src/shared/protocol';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const { AccountStore, COPIED, prepareArchivedRun } = await import('../src/server/accounts');
const { codeAt } = await import('../src/server/totp');

describe('archived replay privacy and size', () => {
  it('anonymizes opted-out players, omits their routes, and compacts stored replay data', () => {
    const anonymousId = 'anon-1';
    const consentedId = 'player-1';
    const state = {
      game: {
        live: { radius: 500 }, drop: { at: 1, until: 2, lat: 51.5, lng: -0.1 },
        objectives: { spots: [{ lat: 51.5, lng: -0.1 }] }, waiting: [anonymousId],
        pause: { by: anonymousId }, claims: [{ id: anonymousId }],
      },
      you: { id: consentedId, lastPing: { lat: 51.5, lng: -0.1 }, lead: { bearing: 90 } },
      players: [
        { id: consentedId, name: 'Player' },
        { id: anonymousId, name: 'Real name' },
      ],
      pings: { [anonymousId]: [{ lat: 1, lng: 2 }] },
      marks: { [anonymousId]: { lat: 1, lng: 2 } },
      live: { [anonymousId]: [1, 2, 3] },
    } as unknown as StateMsg;
    const track = Array.from({ length: 601 }, (_, i) => [i, 51 + i / 100_000, -0.1] as [number, number, number]);
    const replay = {
      tracks: { [consentedId]: track, [anonymousId]: [[1, 51.5, -0.1]] },
      freed: [{ id: anonymousId, by: consentedId, at: 1, until: 2 }],
      late: { [anonymousId]: 1, [consentedId]: 2 },
      plan: {},
    } as unknown as Replay;

    const prepared = prepareArchivedRun(state, replay, new Set([anonymousId]));
    expect(prepared.state.players[1].name).toBe('Anonymous');
    expect(prepared.state.game).toMatchObject({ live: null, drop: null, objectives: null, waiting: [], pause: null, claims: [], houseRules: '' });
    expect(prepared.state.you).toMatchObject({ lastPing: null, lead: null });
    expect(prepared.state.pings).toEqual({});
    expect(prepared.state.marks).toEqual({});
    expect(prepared.state.live).toEqual({});
    expect(prepared.replay.tracks[anonymousId]).toBeUndefined();
    expect(prepared.replay.tracks[consentedId]).toHaveLength(300);
    expect(prepared.replay.tracks[consentedId][0]).toEqual(track[0]);
    expect(prepared.replay.tracks[consentedId].at(-1)).toEqual(track.at(-1));
    expect(prepared.replay.freed).toEqual([]);
    expect(prepared.replay.late).toEqual({ [consentedId]: 2 });
  });
});

function storeFor(adminEmail = 'admin@example.com', adminAccounts?: string, reset?: string, db = new DatabaseSync(':memory:')) {
  let ready: Promise<unknown> = Promise.resolve();
  const ctx = {
    blockConcurrencyWhile: (work: () => Promise<unknown>) => { ready = work(); },
    storage: {
      sql: {
        exec: (query: string, ...values: (string | number)[]) => {
          const statement = db.prepare(query);
          if (/^\s*SELECT/i.test(query) || /^\s*UPDATE[\s\S]*RETURNING/i.test(query)) {
            const rows = statement.all(...values);
            return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator](), rowsWritten: 0 };
          }
          const { changes } = statement.run(...values);
          return { toArray: () => [], rowsWritten: Number(changes) };
        },
      },
      transactionSync: (work: () => void) => work(),
    },
  };
  const store = new AccountStore(ctx as never, { ADMIN_EMAIL: adminEmail, ADMIN_ACCOUNTS: adminAccounts, ADMIN_RESET: reset });
  return { store, ready, db };
}

describe('what people write', () => {
  it('asks for one email a day, and lets go of it after a while', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
    try {
      const day = 24 * 60 * 60_000;
      const { store, ready } = storeFor();
      await ready;
      const texts = () => store.adminStats().told.map((it) => it.text);
      expect(store.tell('one', 'kim@example.com', 'v1')).toEqual({ first: true });
      vi.advanceTimersByTime(day - 1);
      expect(store.tell('two', '', 'v1')).toEqual({ first: false });
      vi.advanceTimersByTime(1);
      expect(store.tell('three', 'kim@example.com', 'v1')).toEqual({ first: true });
      expect(texts()).toEqual(['three', 'two', 'one']);
      expect(store.weeklyReport(0).told).toBe(3);
      // Dealt with by mistake, and back again. Otherwise it goes after a month.
      const [{ id }] = store.adminStats().told;
      store.dealtWith(id, true);
      expect(texts()).toEqual(['two', 'one']);
      vi.advanceTimersByTime(29 * day);
      store.tell('four', '', 'v1');
      store.dealtWith(id, false);
      expect(texts()).toEqual(['four', 'three', 'two', 'one']);
      store.dealtWith(id, true);
      vi.advanceTimersByTime(31 * day);
      store.tell('five', '', 'v1');
      store.dealtWith(id, false);
      expect(texts()).toEqual(['five', 'four', 'two', 'one']);
      vi.advanceTimersByTime(120 * day);
      store.tell('six', '', 'v1');
      expect(texts()).toEqual(['six', 'five', 'four']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes with the account of whoever wrote it, and has an end', async () => {
    const { store, ready } = storeFor();
    await ready;
    store.createAccount('kim@example.com', 'Kim', 'salt', 'hash', 'user-1');
    store.createChallenge('challenge-1', 'user-1', 'good', Date.now() + 60_000);
    await store.verifyChallenge('challenge-1', 'good', 'session', Date.now() + 60_000);
    store.tell('from Kim', 'kim@example.com', 'v1');
    for (let i = 1; i < 1000; i++) store.tell('more', '', 'v1');
    expect(store.tell('too many', '', 'v1')).toBeNull();
    expect(await store.deleteAccount('user-1')).toBe(true);
    expect(store.weeklyReport(0).told).toBe(999);
    expect(store.tell('room again', '', 'v1')).toEqual({ first: false });
  });
});

describe('how long games ran', () => {
  it('is added up by day in UTC, and says so once when the free plan is nearly used up', async () => {
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 2, 23, 0), toFake: ['Date'] });
    try {
      const { store, ready } = storeFor();
      await ready;
      expect(store.adminStats().awake).toEqual({ days: [], free: 101_562 });
      expect([300, 70_000, 700, 300, 40_000].map((seconds) => store.played(seconds))).toEqual([false, false, false, true, false]);
      vi.advanceTimersByTime(60 * 60_000);
      expect(store.played(300)).toBe(false);
      expect(store.adminStats().awake.days).toEqual([{ day: '2027-01-03', seconds: 300 }, { day: '2027-01-02', seconds: 111_300 }]);
      // A month later nobody needs to know.
      vi.advanceTimersByTime(29 * 24 * 60 * 60_000);
      store.played(10);
      expect(store.adminStats().awake.days.map((it) => it.day)).toEqual(['2027-02-01', '2027-01-03']);
    } finally { vi.useRealTimers(); }
  });
});

describe('what broke', () => {
  it('is counted, and over after a month without it', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
    try {
      const day = 24 * 60 * 60_000;
      const { store, ready } = storeFor();
      await ready;
      store.broke('x is undefined', 'v1.0.99', 'iPhone 18');
      vi.advanceTimersByTime(20 * day);
      store.broke('x is undefined', 'v1.0.99', 'Android 16');
      store.broke('x is undefined', 'v1.0.100', 'Android 16');
      expect(store.adminStats().broke.map(({ version, phone, count }) => [version, phone, count]).sort()).toEqual([['v1.0.100', 'Android 16', 1], ['v1.0.99', 'Android 16', 2]]);
      vi.advanceTimersByTime(20 * day);
      store.broke('something else', 'v1.0.100', 'iPhone 18');
      expect(store.adminStats().broke).toHaveLength(3);
      expect(store.weeklyReport(Date.now() - 7 * day)).toMatchObject({ broke: 1 });
      vi.advanceTimersByTime(11 * day);
      store.weeklyReport(0);
      expect(store.adminStats().broke.map((it) => it.what)).toEqual(['something else']);
      for (let i = 0; i < 300; i++) store.broke(`nonsense ${i}`, '', '');
      expect(store.weeklyReport(0).broke).toBe(200);
      // What is known already still counts.
      store.broke('something else', 'v1.0.100', 'iPhone 19');
      expect(store.adminStats().broke.find((it) => it.what === 'something else')).toMatchObject({ count: 2, phone: 'iPhone 19' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('what admins did', () => {
  it('is written down once for each thing, and a copy in many pieces is one', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
    try {
      const { store, ready } = storeFor();
      await ready;
      const list = () => store.adminStats().did.map(({ who, what, about }) => [who, what, about].join(' '));
      for (let i = 0; i < 2; i++) store.adminDid('a@example.com', 'Gave a pass', 'kim@example.com');
      for (let i = 0; i < 5; i++) store.adminDid('a@example.com', 'Copied', '', true);
      store.adminDid('b@example.com', 'Copied', '', true);
      expect(list()).toEqual(['b@example.com Copied ', 'a@example.com Copied ', ...Array(2).fill('a@example.com Gave a pass kim@example.com')]);
      vi.advanceTimersByTime(11 * 60_000);
      store.adminDid('a@example.com', 'Copied', '', true);
      expect(list()).toHaveLength(5);
      // Half a year later it is gone, and there is an end to how much is kept.
      vi.advanceTimersByTime(181 * 24 * 60 * 60_000);
      store.adminDid('a@example.com', 'Something new');
      expect(list()).toEqual(['a@example.com Something new ']);
      for (let i = 0; i < 1100; i++) store.adminDid('a@example.com', `${i}`);
      expect(list()).toHaveLength(100);
      expect(list()[0]).toBe('a@example.com 1099 ');
    } finally {
      vi.useRealTimers();
    }
  });

  it('forgets who it was about or who did it, and not that it was done, when that account is deleted', async () => {
    const { store, ready } = storeFor();
    await ready;
    store.createAccount('kim@example.com', 'Kim', 'salt', 'hash', 'user-1');
    store.createChallenge('challenge-1', 'user-1', 'good', Date.now() + 60_000);
    await store.verifyChallenge('challenge-1', 'good', 'session', Date.now() + 60_000);
    store.adminDid('a@example.com', 'Gave a pass', 'kim@example.com');
    store.adminDid('kim@example.com', 'Gave a pass', 'b@example.com');
    expect(await store.deleteAccount('user-1')).toBe(true);
    expect(store.adminStats().did).toMatchObject([
      { who: 'a deleted account', what: 'Gave a pass', about: 'b@example.com' }, { who: 'a@example.com', what: 'Gave a pass', about: 'a deleted account' },
    ]);
  });
});

describe('account storage', () => {
  it('authorizes only addresses in the configured admin secrets', async () => {
    const { store, ready } = storeFor('', 'admin@example.com, second@example.com');
    await ready;
    expect(store.isAdmin('SECOND@example.com')).toBe(true);
    expect(store.isAdmin('attacker@example.com')).toBe(false);
  });

  it('verifies a short-lived code, issues a session, and scopes admin to the configured email', async () => {
    const { store, ready } = storeFor();
    await ready;
    // Whoever never got the code can sign up again. The address is only taken once somebody has shown that it is theirs.
    expect(store.createAccount('admin@example.com', 'First try', 'salt', 'hash', 'user-0')).toBe(true);
    expect(store.createAccount('admin@example.com', 'Admin', 'salt', 'hash', 'user-1')).toBe(true);
    expect(store.accountByEmail('admin@example.com')).toMatchObject({ id: 'user-1', name: 'Admin' });
    expect(() => store.createAccount('other@example.com', 'Other', 'salt', 'hash', 'user-1'))
      .toThrow(/UNIQUE constraint failed: accounts\.id/);
    expect(store.createSessionForVerifiedAccount('admin@example.com', 'early-session', Date.now() + 60_000)).toBeNull();
    store.createChallenge('challenge-1', 'user-1', 'good-hash', Date.now() + 60_000);
    expect(await store.verifyChallenge('challenge-1', 'wrong-hash', 'bad-session', Date.now() + 60_000)).toBeNull();
    const account = await store.verifyChallenge('challenge-1', 'good-hash', 'session-hash', Date.now() + 60_000);
    expect(account).toMatchObject({ id: 'user-1', email: 'admin@example.com', name: 'Admin' });
    expect(store.createAccount('admin@example.com', 'Duplicate', 'salt', 'hash', 'user-2')).toBe(false);
    expect(await store.accountForSession('session-hash')).toMatchObject({ id: 'user-1' });
    expect(store.createSessionForVerifiedAccount('admin@example.com', 'password-session', Date.now() + 60_000))
      .toMatchObject({ id: 'user-1', email: 'admin@example.com' });
    expect(await store.accountForSession('password-session')).toMatchObject({ id: 'user-1' });
    // The password alone is not enough to open the panel.
    expect(await store.adminSession('session-hash')).toEqual({ id: 'user-1', email: 'admin@example.com', step: 'setup' });
    expect(await store.adminSession('bad-session')).toBeNull();
    expect(store.availableHostPasses('user-1')).toBe(1);
    expect(store.claimHostPass('user-1', 'GAME1')).toBe(true);
    expect(store.availableHostPasses('user-1')).toBe(0);
    store.createChallenge('challenge-2', 'user-1', 'next-hash', Date.now() + 60_000);
    await store.verifyChallenge('challenge-2', 'next-hash', 'session-2', Date.now() + 60_000);
    expect(store.availableHostPasses('user-1')).toBe(0);
  });

  it('compresses consented replay data and lets the owner delete their own leaderboard entry', async () => {
    const { store, ready } = storeFor();
    await ready;
    store.createAccount('player@example.com', 'Runner', 'salt', 'hash', 'user-2');
    const state = {
      you: { id: 'player-1' },
      game: { winner: 'hunters' },
      players: [{ id: 'player-1', startRole: 'hunter', points: 7, catches: 2, distance: 125 }],
    } as unknown as StateMsg;
    const replay = {
      tracks: { 'player-1': [[1, 51.5, -0.1]] },
      freed: [],
      plan: { circles: [], windows: [] },
    } as unknown as Replay;
    await store.recordRun('BCDFG:123', 'user-2', state, replay);
    expect((await store.getRun('BCDFG:123', 'user-2'))?.replay).toEqual(replay);
    expect(store.leaderboard()).toMatchObject([{ name: 'Runner', games: 1, wins: 1, score: 7, catches: 2, distance: 125 }]);
    store.deleteRun('BCDFG:123', 'another-user');
    expect(store.leaderboard()).toHaveLength(1);
    store.deleteRun('BCDFG:123', 'user-2');
    expect(store.leaderboard()).toHaveLength(0);
  });

  it('attaches a lifetime grant to an account created later', async () => {
    const { store, ready } = storeFor();
    await ready;
    store.grantLifetime('future@example.com', 'grant-1');
    expect(store.createAccount('future@example.com', 'Future', 'salt', 'hash', 'user-3')).toBe(true);
    expect(store.hasLifetimePass('user-3', 'future@example.com')).toBe(true);
  });

  it('searches verified accounts by partial name or email and reports lifetime access', async () => {
    const { store, ready } = storeFor();
    await ready;
    store.createAccount('ada@example.com', 'Ada Lovelace', 'salt', 'hash', 'user-4');
    store.createAccount('grace@example.com', 'Grace Hopper', 'salt', 'hash', 'user-5');
    store.createChallenge('ada-challenge', 'user-4', 'ada-code', Date.now() + 60_000);
    store.createChallenge('grace-challenge', 'user-5', 'grace-code', Date.now() + 60_000);
    await store.verifyChallenge('ada-challenge', 'ada-code', 'ada-session', Date.now() + 60_000);
    await store.verifyChallenge('grace-challenge', 'grace-code', 'grace-session', Date.now() + 60_000);
    store.grantLifetime('ada@example.com', 'grant-2');

    expect(store.searchAccounts('lovelace')).toEqual([{
      name: 'Ada Lovelace', email: 'ada@example.com', lifetime: 1, gamePasses: 1, paidGamePasses: 0,
    }]);
    expect(store.searchAccounts('GRACE@')).toEqual([{
      name: 'Grace Hopper', email: 'grace@example.com', lifetime: 0, gamePasses: 1, paidGamePasses: 0,
    }]);
    expect(store.searchAccounts('')).toHaveLength(2);
    expect(store.searchAccounts('', 1)).toHaveLength(1);
  });

  it('counts available purchased passes and revokes all unused hosting access', async () => {
    const { store, ready } = storeFor();
    await ready;
    store.createAccount('player@example.com', 'Player', 'salt', 'hash', 'player');
    store.createChallenge('player-challenge', 'player', 'player-code', Date.now() + 60_000);
    await store.verifyChallenge('player-challenge', 'player-code', 'player-session', Date.now() + 60_000);
    for (const [id, reference] of [['game-1', 'sumup-1'], ['game-2', 'sumup-2']]) {
      store.createPayment(id, 'player', 'player@example.com', 'game', 50);
      store.setPaymentReference(id, reference);
      expect(store.completePayment(reference, 50, 'GBP')).toBe(true);
    }
    store.grantLifetime('player@example.com', 'lifetime-1');

    expect(store.searchAccounts('player')).toEqual([{
      name: 'Player', email: 'player@example.com', lifetime: 1, gamePasses: 3, paidGamePasses: 2,
    }]);
    expect(store.claimHostPass('player', 'GAME1')).toBe(true);
    expect(store.revokeHostingAccess('player@example.com')).toBe(true);
    expect(store.hasLifetimePass('player', 'player@example.com')).toBe(false);
    expect(store.availableHostPasses('player')).toBe(0);
    expect(store.canHost('player', 'player@example.com')).toBe(false);
    expect(store.revokeHostingAccess('missing@example.com')).toBe(false);
  });

  it('resets a password with a short-lived code, revoking every session', async () => {
    const { store, ready } = storeFor();
    await ready;
    store.createAccount('reset@example.com', 'Reset', 'old-salt', 'old-hash', 'user-reset');
    store.createChallenge('signup-verify', 'user-reset', 'signup-hash', Date.now() + 60_000);
    await store.verifyChallenge('signup-verify', 'signup-hash', 'session-0', Date.now() + 60_000);
    store.createChallenge('verify-challenge', 'user-reset', 'verify-hash', Date.now() + 60_000);
    store.createChallenge('reset-challenge', 'user-reset', 'good-hash', Date.now() + 60_000, 'reset');
    store.createSessionForVerifiedAccount('reset@example.com', 'session-1', Date.now() + 60_000);
    store.createSessionForVerifiedAccount('reset@example.com', 'session-2', Date.now() + 60_000);

    expect(await store.verifyChallenge('reset-challenge', 'good-hash', 'session-3', Date.now() + 60_000)).toBeNull();
    expect(await store.resetPassword('reset-challenge', 'wrong-hash', 'new-salt', 'new-hash')).toBeNull();
    expect(await store.accountForSession('session-1')).toMatchObject({ id: 'user-reset' });
    expect(await store.verifyChallenge('verify-challenge', 'verify-hash', 'session-3', Date.now() + 60_000))
      .toMatchObject({ id: 'user-reset' });
    expect(await store.resetPassword('reset-challenge', 'good-hash', 'new-salt', 'new-hash'))
      .toMatchObject({ id: 'user-reset', email: 'reset@example.com' });
    expect(await store.resetPassword('reset-challenge', 'good-hash', 'again-salt', 'again-hash')).toBeNull();
    expect(await store.accountForSession('session-0')).toBeNull();
    expect(await store.accountForSession('session-1')).toBeNull();
    expect(await store.accountForSession('session-2')).toBeNull();
    expect(await store.accountForSession('session-3')).toBeNull();

    // A used or expired reset code cannot be spent again, and too many wrong tries lock it out.
    store.createChallenge('expired', 'user-reset', 'expired-hash', Date.now() - 1000, 'reset');
    expect(await store.resetPassword('expired', 'expired-hash', 'salt', 'hash')).toBeNull();
    store.createChallenge('guessed', 'user-reset', 'right-hash', Date.now() + 60_000, 'reset');
    for (let i = 0; i < 5; i++) expect(await store.resetPassword('guessed', 'wrong-hash', 'salt', 'hash')).toBeNull();
    expect(await store.resetPassword('guessed', 'right-hash', 'salt', 'hash')).toBeNull();
  });

  it('changes a password only with the current one, keeping the current session', async () => {
    const { store, ready } = storeFor();
    await ready;
    store.createAccount('change@example.com', 'Change', 'old-salt', 'old-hash', 'user-change');
    store.createChallenge('change-verify', 'user-change', 'verify-hash', Date.now() + 60_000);
    await store.verifyChallenge('change-verify', 'verify-hash', 'initial-session', Date.now() + 60_000);
    store.createSessionForVerifiedAccount('change@example.com', 'session-1', Date.now() + 60_000);
    store.createSessionForVerifiedAccount('change@example.com', 'session-2', Date.now() + 60_000);

    expect(await store.changePassword('user-change', 'wrong-hash', 'new-salt', 'new-hash', 'session-1')).toBe(false);
    expect(await store.accountForSession('session-2')).toMatchObject({ id: 'user-change' });
    expect(await store.changePassword('user-change', 'old-hash', 'new-salt', 'new-hash', 'session-1')).toBe(true);
    expect(await store.accountForSession('session-1')).toMatchObject({ id: 'user-change' });
    expect(await store.accountForSession('session-2')).toBeNull();
    expect(await store.changePassword('user-change', 'old-hash', 'another-salt', 'another-hash', 'session-1')).toBe(false);
  });

  it('grants a paid game pass once, consumes it once, and makes a lifetime pass unlimited', async () => {
    const { store, ready } = storeFor();
    await ready;
    store.createAccount('player@example.com', 'Player', 'salt', 'hash', 'player');
    store.createChallenge('player-challenge', 'player', 'player-code', Date.now() + 60_000);
    await store.verifyChallenge('player-challenge', 'player-code', 'player-session', Date.now() + 60_000);
    store.createPayment('payment-game', 'player', 'player@example.com', 'game', 50);
    store.setPaymentReference('payment-game', 'sumup-game');

    expect(store.completePayment('sumup-game', 50, 'GBP')).toBe(true);
    expect(store.completePayment('sumup-game', 50, 'GBP')).toBe(true);
    expect(store.availableHostPasses('player')).toBe(2);
    expect(store.claimHostPass('player', 'GAME2:1')).toBe(true);
    expect(store.claimHostPass('player', 'GAME2:1')).toBe(true);
    // Whoever is the host in a later round does not pay for the same game again.
    expect(store.claimHostPass('somebody-else', 'GAME2:1')).toBe(true);
    expect(store.claimHostPass('somebody-else', 'GAME9:1')).toBe(false);
    expect(store.availableHostPasses('player')).toBe(1);
    expect(store.completePayment('sumup-game', 500, 'GBP')).toBe(false);

    store.createPayment('payment-life', 'player', 'player@example.com', 'lifetime', 500);
    store.setPaymentReference('payment-life', 'sumup-life');
    expect(store.completePayment('sumup-life', 500, 'GBP')).toBe(true);
    expect(store.canHost('player', 'player@example.com')).toBe(true);
    expect(store.claimHostPass('player', 'GAME3:1')).toBe(true);
    expect(store.hasLifetimePass('player', 'player@example.com')).toBe(true);
  });
});

const verified = async (store: InstanceType<typeof AccountStore>, id: string, email = `${id}@example.com`) => {
  store.createAccount(email, id, 'salt', 'hash', id);
  store.createChallenge(`${id}-challenge`, id, 'code', Date.now() + 60_000);
  await store.verifyChallenge(`${id}-challenge`, 'code', `${id}-session`, Date.now() + 60_000);
};

describe('what people do without meaning any harm', () => {
  it('sends a new code in place of an old one, until the address is confirmed', async () => {
    const { store, ready } = storeFor();
    await ready;
    store.createAccount('ann@example.com', 'Ann', 'salt', 'hash', 'ann');
    store.createChallenge('one', 'ann', 'code-1', Date.now() - 1);
    expect(await store.verifyChallenge('one', 'code-1', 's', Date.now() + 60_000)).toBeNull();
    expect(store.renewChallenge('one', 'two', 'code-2', Date.now() + 60_000)).toBe('ann@example.com');
    expect(store.renewChallenge('one', 'three', 'code-3', Date.now() + 60_000)).toBeNull();
    // The signal went just as the answer came, so the phone sends the same code again.
    expect(await store.verifyChallenge('two', 'code-2', 's1', Date.now() + 60_000)).toMatchObject({ id: 'ann' });
    expect(await store.verifyChallenge('two', 'code-2', 's2', Date.now() + 60_000)).toMatchObject({ id: 'ann' });
    expect(store.availableHostPasses('ann')).toBe(1);
    expect(store.renewChallenge('two', 'four', 'code-4', Date.now() + 60_000)).toBeNull();
  });

  it('opens one payment page however often Pay is tapped, and a new one once that is over', async () => {
    const { store, ready } = storeFor();
    await ready;
    await verified(store, 'pat');
    expect(store.beginPayment('p1', 'pat', 'pat@example.com', 'game', 100).fresh).toBe(true);
    expect(store.beginPayment('p2', 'pat', 'pat@example.com', 'game', 100)).toMatchObject({ fresh: false, payment: { id: 'p1', url: null } });
    store.setPaymentReference('p1', 'sumup-1', 'https://checkout.sumup.com/1');
    expect(store.beginPayment('p3', 'pat', 'pat@example.com', 'game', 100)).toMatchObject({ fresh: false, payment: { id: 'p1', url: 'https://checkout.sumup.com/1' } });
    // Something else to buy, or another price, is another payment.
    expect(store.beginPayment('p4', 'pat', 'pat@example.com', 'lifetime', 1000).fresh).toBe(true);
    expect(store.beginPayment('p5', 'pat', 'pat@example.com', 'game', 200).fresh).toBe(true);
    store.closePayment('p1');
    expect(store.beginPayment('p6', 'pat', 'pat@example.com', 'game', 100).fresh).toBe(true);
    // The first card was refused and the second one was not.
    expect(store.completePayment('sumup-1', 100, 'GBP')).toBe(true);
    expect(store.availableHostPasses('pat')).toBe(2);
  });

  it('tells the admin when the payment page does not open, until it does again', async () => {
    const { store, ready } = storeFor();
    await ready;
    await verified(store, 'pat');
    const buy = (id: string, opens: boolean) => {
      vi.setSystemTime(Date.now() + 60_000);
      store.beginPayment(id, 'pat', 'pat@example.com', 'game', 100);
      if (opens) store.setPaymentReference(id, `sumup-${id}`, `https://checkout.sumup.com/${id}`);
      store.closePayment(id);
      return store.adminStats().refused;
    };
    vi.useFakeTimers();
    try {
      // Somebody who changes their mind on the page is no trouble.
      expect(buy('p1', true)).toBe(0);
      expect(buy('p2', false)).toBe(1);
      expect(buy('p3', false)).toBe(2);
      expect(buy('p4', true)).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks about a payment it never heard the end of, though not at every look', async () => {
    const { store, ready } = storeFor();
    await ready;
    await verified(store, 'sig');
    store.createPayment('p1', 'sig', 'sig@example.com', 'game', 100);
    expect(store.openPayments('sig')).toEqual([]);
    store.setPaymentReference('p1', 'sumup-1');
    expect(store.openPayments('sig')).toMatchObject([{ id: 'p1', providerRef: 'sumup-1' }]);
    expect(store.openPayments('sig')).toEqual([]);
  });

  it('leaves rounds off the leaderboard that were over in no time, and keeps them as runs', async () => {
    const { store, ready } = storeFor();
    await ready;
    await verified(store, 'ann');
    const game = (seconds: number) => ({
      you: { id: 'a' }, game: { winner: 'hunters', startedAt: 1_000_000, endedAt: 1_000_000 + seconds * 1000 },
      players: [{ id: 'a', name: 'Ann', startRole: 'hunter', points: 9, catches: 1, distance: 10 }],
    }) as unknown as StateMsg;
    const replay = { tracks: {}, freed: [], plan: { circles: [], windows: [] } } as unknown as Replay;
    for (let i = 0; i < 5; i++) await store.recordRun(`BCDFG:${i}`, 'ann', game(6), replay, 2);
    await store.recordRun('BCDFG:5', 'ann', game(120), replay, 2);
    expect(store.leaderboard()).toMatchObject([{ name: 'ann', games: 1, wins: 1, score: 2 }]);
    expect(store.listRuns('ann')).toHaveLength(6);
  });
  it('has a leaderboard of this month, and one of the rounds that somebody was in too', async () => {
    const { store, ready } = storeFor();
    await ready;
    const replay = { tracks: {}, freed: [], plan: { circles: [], windows: [] } } as unknown as Replay;
    const play = async (round: number, points: Record<string, number>) => {
      for (const [id, score] of Object.entries(points)) {
        await store.recordRun(`BCDFG:${round}`, id, {
          you: { id }, game: { winner: 'hunters', startedAt: 0, endedAt: 600_000 },
          players: [{ id, name: id, startRole: score > 1 ? 'hunter' : 'runner', points: score, catches: 0, distance: 0 }],
        } as unknown as StateMsg, replay, score);
      }
    };
    const board = (...of: Parameters<typeof store.leaderboard>) => store.leaderboard(...of).map((row) => `${row.place} ${row.name} ${row.wins}/${row.games} ${row.score}${row.you ? ' you' : ''}`);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.UTC(2027, 0, 31, 23, 59));
      for (const id of ['ann', 'bob', 'cat']) await verified(store, id);
      await play(1, { ann: 5, bob: 1 });
      await play(2, { cat: 9 });
      expect(board('month', 'bob')).toEqual(['1 cat 1/1 9', '2 ann 1/1 5', '3 bob 0/1 1 you']);
      vi.setSystemTime(Date.UTC(2027, 1, 1, 0, 1));
      expect(board('month')).toEqual([]);
      await play(3, { bob: 4, cat: 1 });
      vi.setSystemTime(Date.UTC(2027, 1, 1, 0, 3));
      expect(board('month')).toEqual(['1 bob 1/1 4', '2 cat 0/1 1']);
      expect(board('ever')).toEqual(['1 cat 1/2 10', '2 ann 1/1 5', '3 bob 1/2 5']);
      // Cat was not there when Ann played, and Bob's round with Cat is none of Ann's.
      expect(board('together', 'ann')).toEqual(['1 ann 1/1 5 you', '2 bob 0/1 1']);
      expect(board('together', 'bob')).toEqual(['1 ann 1/1 5', '2 bob 1/2 5 you', '3 cat 0/1 1']);
      expect(board('together')).toEqual([]);
      // Nobody gets to know the ids of others.
      expect(Object.keys(store.leaderboard()[0]).sort()).toEqual(['catches', 'distance', 'games', 'name', 'place', 'score', 'wins', 'you']);
    } finally {
      vi.useRealTimers();
    }
  });
  it('shows the first hundred, and whoever asks wherever they are', async () => {
    const { store, ready } = storeFor();
    await ready;
    const replay = { tracks: {}, freed: [], plan: { circles: [], windows: [] } } as unknown as Replay;
    for (let i = 1; i <= 130; i++) {
      await verified(store, `p${i}`);
      await store.recordRun('BCDFG:1', `p${i}`, { you: { id: 'a' }, game: { winner: 'hunters' }, players: [{ id: 'a', startRole: 'runner', catches: 0, distance: 0 }] } as unknown as StateMsg, replay, 1000 - i);
    }
    expect(store.leaderboard()).toHaveLength(100);
    expect(store.leaderboard('ever', 'p7')).toHaveLength(100);
    expect(store.leaderboard('ever', 'p120').slice(99)).toMatchObject([{ place: 100, name: 'p100', you: false }, { place: 120, name: 'p120', you: true }]);
  });

  it('adds what came in after the end, but nobody who has left for good, and no run that was removed', async () => {
    const { store, ready } = storeFor();
    await ready;
    await verified(store, 'ann');
    await verified(store, 'bob');
    const game = (me: string, distance: number) => ({
      you: { id: me }, game: { winner: 'hunters' },
      players: [{ id: 'a', name: 'Ann', startRole: 'hunter', points: 7, catches: 2, distance }, { id: 'b', name: 'Bob', startRole: 'runner', points: 1, catches: 0, distance: 90 }],
    }) as unknown as StateMsg;
    const replay = (steps: number) => ({ tracks: { a: Array.from({ length: steps }, (_, i) => [i, 51.5, -0.1]), b: [[1, 51.6, -0.2]] }, freed: [], plan: { circles: [], windows: [] } }) as unknown as Replay;
    await store.recordRun('BCDFG:1', 'ann', game('a', 100), replay(1), 3);
    await store.recordRun('BCDFG:1', 'bob', game('b', 100), replay(1));
    expect(store.listRuns('ann')).toMatchObject([{ score: 3, distance: 100 }]);
    await store.deleteAccount('bob');
    await store.completeRun('BCDFG:1', 'ann', game('a', 250), replay(5));
    expect(store.listRuns('ann')).toMatchObject([{ score: 3, distance: 250 }]);
    const run = (await store.getRun('BCDFG:1', 'ann'))!;
    expect((JSON.parse(run.state) as StateMsg).players.map((p) => p.name)).toEqual(['Ann', 'Anonymous']);
    expect(Object.entries(run.replay.tracks).map(([id, track]) => [id, track.length])).toEqual([['a', 5]]);
    store.deleteRun('BCDFG:1', 'ann');
    await store.completeRun('BCDFG:1', 'ann', game('a', 250), replay(5));
    expect(store.listRuns('ann')).toEqual([]);
  });

  it('deletes an account with everything in it, also from the games that others saved', async () => {
    const { store, ready } = storeFor();
    await ready;
    await verified(store, 'ann');
    await verified(store, 'bob');
    const game = (me: string) => ({
      you: { id: me }, game: { winner: 'hunters' },
      players: [{ id: 'a', name: 'Ann', startRole: 'hunter', points: 7, catches: 2, distance: 125 }, { id: 'b', name: 'Bob', startRole: 'runner', points: 1, catches: 0, distance: 90 }],
    }) as unknown as StateMsg;
    const replay = { tracks: { a: [[1, 51.5, -0.1]], b: [[1, 51.6, -0.2]] }, freed: [], plan: { circles: [], windows: [] } } as unknown as Replay;
    await store.recordRun('BCDFG:1', 'ann', game('a'), replay);
    await store.recordRun('BCDFG:1', 'bob', game('b'), replay);
    store.grantLifetime('ann@example.com', 'gift');
    store.createPayment('p1', 'ann', 'ann@example.com', 'game', 100);
    store.setPaymentReference('p1', 'sumup-1');
    expect(store.completePayment('sumup-1', 100, 'GBP')).toBe(true);
    expect(store.leaderboard()).toHaveLength(2);

    expect(await store.deleteAccount('ann')).toBe(true);
    expect(await store.deleteAccount('ann')).toBe(false);
    expect(store.accountByEmail('ann@example.com')).toBeNull();
    expect(await store.accountForSession('ann-session')).toBeNull();
    expect(store.hasLifetimePass('ann', 'ann@example.com')).toBe(false);
    expect(store.leaderboard()).toMatchObject([{ name: 'bob' }]);
    expect(store.listRuns('ann')).toEqual([]);
    const kept = await store.getRun('BCDFG:1', 'bob');
    expect(JSON.parse(kept!.state).players.map((p: { name: string }) => p.name)).toEqual(['Anonymous', 'Bob']);
    expect(Object.keys(kept!.replay.tracks)).toEqual(['b']);
    // The books still add up, and say nothing about who it was.
    expect(store.adminStats().payments).toMatchObject([{ id: 'p1', amount: 100, email: '' }]);
    // A game that was still going on does not bring any of it back.
    await store.recordRun('BCDFG:2', 'ann', game('a'), replay);
    expect(store.listRuns('ann')).toEqual([]);
  });

  it('gives the free game once to each address, unless it was never used', async () => {
    const { store, ready } = storeFor();
    await ready;
    await verified(store, 'one', 'same@example.com');
    await store.deleteAccount('one');
    await verified(store, 'two', 'same@example.com');
    expect(store.availableHostPasses('two')).toBe(1);
    expect(store.claimHostPass('two', 'GAME:1')).toBe(true);
    await store.deleteAccount('two');
    await verified(store, 'three', 'same@example.com');
    expect(store.availableHostPasses('three')).toBe(0);
  });

  it('counts every visit when thousands come at once', async () => {
    const { store, ready } = storeFor();
    await ready;
    for (let i = 0; i < 10_000; i++) store.recordAccess('2027-01-01', i % 2 ? 'direct' : 'search', 'phone');
    expect(store.adminStats().access).toEqual(expect.arrayContaining([
      { day: '2027-01-01', source: 'direct', device: 'phone', count: 5000 }, { day: '2027-01-01', source: 'search', device: 'phone', count: 5000 },
    ]));
    store.recordAccess('2027-01-01', 'direct', 'phone');
    expect(store.adminStats().access.find((it) => it.source === 'direct')?.count).toBe(5001);
  });
});

describe('the admin\'s second step', () => {
  it('opens the panel for one sign-in at a time, with each code once', async () => {
    const { store, ready, db } = storeFor('boss@example.com');
    await ready;
    await verified(store, 'boss');
    await verified(store, 'ann');
    expect(await store.adminSession('ann-session')).toBeNull();
    store.createSessionForVerifiedAccount('boss@example.com', 'other', Date.now() + 60_000);

    store.createChallenge('c1', 'boss', 'right', Date.now() + 60_000, 'second');
    expect(store.startSecondFactor('boss', 'c1', 'wrong')).toBeNull();
    expect(store.startSecondFactor('ann', 'c1', 'right')).toBeNull();
    const secret = store.startSecondFactor('boss', 'c1', 'right')!;
    expect(store.startSecondFactor('boss', 'c1', 'right')).toBeNull();
    expect((await store.adminSession('boss-session'))!.step).toBe('setup');

    const step = Math.floor(Date.now() / 30_000);
    const code = await codeAt(secret, step);
    expect(await store.passSecondFactor('boss-session', 'boss', code)).toBe(true);
    expect((await store.adminSession('boss-session'))!.step).toBe('open');
    expect((await store.adminSession('other'))!.step).toBe('code');
    // Seen over a shoulder, it is no good any more. Nor does the mailbox alone get anybody a new app.
    expect(await store.passSecondFactor('other', 'boss', code)).toBe(false);
    store.createChallenge('c2', 'boss', 'right', Date.now() + 60_000, 'second');
    expect(store.startSecondFactor('boss', 'c2', 'right')).toBeNull();
    expect(await store.passSecondFactor('other', 'boss', await codeAt(secret, step + 1))).toBe(true);
    db.exec("UPDATE sessions SET second_until = 1 WHERE token_hash = 'boss-session'");
    expect((await store.adminSession('boss-session'))!.step).toBe('code');
  });

  it('forgets a lost phone once for each new word in Cloudflare', async () => {
    const { store, ready, db } = storeFor('boss@example.com');
    await ready;
    await verified(store, 'boss');
    const setUp = async (on: typeof store) => {
      on.createChallenge('c', 'boss', 'right', Date.now() + 60_000, 'second');
      const secret = on.startSecondFactor('boss', 'c', 'right')!;
      expect(await on.passSecondFactor('boss-session', 'boss', await codeAt(secret, Math.floor(Date.now() / 30_000)))).toBe(true);
    };
    const stepWith = async (word?: string) => {
      const again = storeFor('boss@example.com', undefined, word, db);
      await again.ready;
      return { store: again.store, step: (await again.store.adminSession('boss-session'))!.step };
    };
    await setUp(store);
    expect((await stepWith()).step).toBe('open');
    const lost = await stepWith('apple');
    expect(lost.step).toBe('setup');
    await setUp(lost.store);
    expect((await stepWith('apple')).step).toBe('open');
    expect((await stepWith('pear')).step).toBe('setup');
  });
});

describe('a copy of everything', () => {
  type Store = ReturnType<typeof storeFor>['store'];
  const tables = Object.keys(COPIED) as (keyof typeof COPIED)[];
  const take = (store: Store) => tables.map((table) => {
    const rows = [];
    for (let after: number | null = 0; after !== null;) {
      const piece = store.copyOut(table, after);
      rows.push(...piece.rows);
      after = piece.next;
    }
    return [table, rows] as const;
  });
  // By way of a file, as in the admin panel.
  const putBack = (store: Store, copy: ReturnType<typeof take>) =>
    (JSON.parse(JSON.stringify(copy)) as typeof copy).reduce((sum, [table, rows]) => sum + store.copyIn(table, [...rows])!, 0);

  async function full() {
    const made = storeFor();
    await made.ready;
    for (const id of ['ann', 'bob', 'cat']) await verified(made.store, id);
    made.store.createAccount('never@example.com', 'Never', 'salt', 'hash', 'never');
    const state = (me: string) => ({ you: { id: me }, game: { winner: 'hunters' }, players: [{ id: me, name: me, startRole: 'hunter', points: 7, catches: 2, distance: 125 }] }) as unknown as StateMsg;
    const replay = { tracks: { a: [[1, 51.5, -0.1]] }, freed: [], plan: { circles: [], windows: [] } } as unknown as Replay;
    for (const id of ['ann', 'bob']) for (let i = 0; i < 3; i++) await made.store.recordRun(`BCDFG:${i}`, id, state(id), replay);
    made.store.grantLifetime('bob@example.com', 'gift');
    made.store.createPayment('p1', 'ann', 'ann@example.com', 'game', 100);
    made.store.setPaymentReference('p1', 'sumup-1');
    made.store.completePayment('sumup-1', 100, 'GBP');
    made.store.claimHostPass('ann', 'GAME:1');
    made.store.recordModes('BCDFG:1', '2027-01-01', ['all games', 'teams']);
    made.store.recordAccess('2027-01-01', 'direct', 'phone');
    return made;
  }

  it('brings everything back on an empty site, and nobody can sign in with what is in it', async () => {
    const { store } = await full();
    const copy = take(store);
    expect(JSON.stringify(copy)).not.toMatch(/salt|password|hash"|ann-session/);
    const fresh = storeFor();
    await fresh.ready;
    expect(putBack(fresh.store, copy)).toBeGreaterThan(10);
    // The one who never typed the code from the email is not a person to bring back.
    expect(fresh.store.accountByEmail('never@example.com')).toBeNull();
    expect(take(fresh.store)).toEqual(copy.map(([table, rows]) => [table, table === 'accounts' ? rows.filter((it) => it.verified === 1) : rows]));
    expect(fresh.store.leaderboard()).toEqual(store.leaderboard());
    expect(fresh.store.hasLifetimePass('bob', 'bob@example.com')).toBe(true);
    expect(fresh.store.availableHostPasses('ann')).toBe(store.availableHostPasses('ann'));
    expect((await fresh.store.getRun('BCDFG:1', 'ann'))!.replay.tracks.a).toHaveLength(1);
    expect(fresh.store.accountByEmail('ann@example.com')).toMatchObject({ password: '', verified: 1 });
    // A second time there is nothing left to do.
    expect(putBack(fresh.store, copy)).toBe(0);
  });

  it('changes nothing that is there, finds people who signed up again, and leaves out who asked to be deleted', async () => {
    const { store } = await full();
    const copy = take(store);
    await store.deleteAccount('cat');
    store.deleteRun('BCDFG:2', 'ann');
    store.setPrice('game', 250);
    expect(putBack(store, copy)).toBe(1);
    expect(store.listRuns('ann')).toHaveLength(3);
    expect(store.accountByEmail('cat@example.com')).toBeNull();

    const fresh = storeFor();
    await fresh.ready;
    await verified(fresh.store, 'new-ann', 'ann@example.com');
    putBack(fresh.store, copy);
    expect(fresh.store.accountByEmail('ann@example.com')).toMatchObject({ id: 'new-ann' });
    expect(fresh.store.listRuns('new-ann')).toHaveLength(3);
    // The one that came with the new account. The old one and the one she bought are not both given again.
    expect(fresh.store.availableHostPasses('new-ann')).toBe(1 + take(store).find(([table]) => table === 'host_passes')![1].filter((it) => it.account_id === 'ann' && it.source === 'sumup' && !it.used_game_id).length);
  });

  it('comes in pieces when it is a lot, and refuses what is not a copy', async () => {
    const { store, ready } = storeFor();
    await ready;
    for (let i = 0; i < 2500; i++) store.recordModes(`RUN:${i}`, '2027-01-01', ['all games']);
    expect(store.copyOut('mode_events', 0).rows).toHaveLength(1000);
    expect(new Set(take(store).find(([table]) => table === 'mode_events')![1].map((it) => it.run_id)).size).toBe(2500);
    for (const rows of [[null], ['x'], [{}], [{ run_id: {}, day: 'x', mode: 'y' }]]) expect(store.copyIn('mode_events', rows)).toBeNull();
  });
});
