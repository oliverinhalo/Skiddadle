import { BOARDS, type StateMsg } from '../shared/protocol';
import { CODE_FOR, mailCode, sendCode, sixDigitCode } from './email';
import type { Env } from './env';
import { tidyName } from './game';
import { WAIT, bodyOf, caller, json, randomHex, sha256, wornOut } from './http';
import { passwordHash, same } from './password';
import { settle } from './payments';
import { SESSION_FOR, accountJson, accountPayload, currentAccount, emailPattern, sessionCookie, sessionToken } from './session';

const ACCOUNT_NAME = 40;
const validPassword = (password: string) => password.length >= 12 && password.length <= 128;

/** Signing up and in, and everything that belongs to one account. */
export async function authApi(request: Request, env: Env, path: string): Promise<Response | null> {
  const accounts = env.ACCOUNTS.getByName('global');
  if (path === '/api/auth/me' && request.method === 'GET') {
    const account = await currentAccount(request, env);
    if (!account) return json(null);
    // Somebody whose signal went while paying, and SumUp never called back. Nearly always there is nothing to look into.
    if (env.SUMUP_API_KEY) {
      for (const payment of await accounts.openPayments(account.id)) await settle(payment, env);
    }
    return json(await accountPayload(account, accounts));
  }
  if (path === '/api/auth/logout' && request.method === 'POST') {
    const token = sessionToken(request);
    if (token) await accounts.revokeSession(await sha256(token));
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store', 'set-cookie': sessionCookie('', 0) } });
  }
  if (path === '/api/auth/start' && request.method === 'POST') {
    const body = await bodyOf(request) as { email?: unknown; password?: unknown; name?: unknown; create?: unknown } | null;
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    const create = body?.create === true;
    const name = tidyName(body?.name, ACCOUNT_NAME);
    if (!emailPattern.test(email) || email.length > 254) return json({ error: 'Enter a valid email address.' }, 400);
    if (!validPassword(password)) return json({ error: 'Use a password between 12 and 128 characters.' }, 400);
    if (create && !name) return json({ error: 'Add your name.' }, 400);
    if (await wornOut(env, create ? `mail:${email}` : `in:${email}:${caller(request.headers.get('cf-connecting-ip') ?? '')}`)) return json({ error: WAIT }, 429);
    let userId: string;
    if (create) {
      if (!env.RESEND_API_KEY) return json({ error: 'Email verification is not configured yet.' }, 503);
      userId = randomHex(16);
      const salt = randomHex(16);
      if (!(await accounts.createAccount(email, name, salt, await passwordHash(password, salt), userId))) {
        return json({ error: 'An account already uses that email. Choose Sign in instead.' }, 409);
      }
    } else {
      const stored = await accounts.loginAccount(email);
      if (!stored || !same(await passwordHash(password, stored.salt), stored.password)) {
        return json({ error: 'Email or password is not correct.' }, 401);
      }
      if (stored.verified === 1) {
        const token = randomHex(32);
        const account = await accounts.createSessionForVerifiedAccount(email, await sha256(token), Date.now() + SESSION_FOR);
        if (!account) return json({ error: 'This account still needs email verification.' }, 403);
        return accountJson(await accountPayload(account, accounts), token);
      }
      if (!env.RESEND_API_KEY) return json({ error: 'Email verification is not configured yet.' }, 503);
      userId = stored.id;
    }
    return mailCode(env, email, (challenge, hash) => accounts.createChallenge(challenge, userId, hash, Date.now() + CODE_FOR));
  }
  if (path === '/api/auth/resend' && request.method === 'POST') {
    const body = await bodyOf(request) as { challenge?: unknown } | null;
    const old = typeof body?.challenge === 'string' ? body.challenge : '';
    const late = json({ error: 'That took too long. Go back and sign in with your email and password.' }, 410);
    if (!/^[a-f0-9]{32}$/.test(old)) return late;
    if (await wornOut(env, `again:${old}`)) return json({ error: WAIT }, 429);
    const code = sixDigitCode();
    const challenge = randomHex(16);
    const email = await accounts.renewChallenge(old, challenge, await sha256(`${challenge}:${code}`), Date.now() + CODE_FOR);
    if (!email) return late;
    return json({ challenge, sent: await sendCode(env, email, code) });
  }
  if (path === '/api/auth/verify' && request.method === 'POST') {
    const body = await bodyOf(request) as { challenge?: unknown; code?: unknown } | null;
    if (typeof body?.challenge !== 'string' || typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) {
      return json({ error: 'Enter the six-digit code from your email.' }, 400);
    }
    const token = randomHex(32);
    const account = await accounts.verifyChallenge(
      body.challenge,
      await sha256(`${body.challenge}:${body.code}`),
      await sha256(token),
      Date.now() + SESSION_FOR,
    );
    if (!account) return json({ error: 'That code has expired or is not correct. Request another one.' }, 401);
    return accountJson(await accountPayload(account, accounts), token);
  }
  if (path === '/api/auth/forgot' && request.method === 'POST') {
    const body = await bodyOf(request) as { email?: unknown } | null;
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!emailPattern.test(email) || email.length > 254) return json({ error: 'Enter a valid email address.' }, 400);
    if (!env.RESEND_API_KEY) return json({ error: 'Password reset emails are not configured yet.' }, 503);
    if (await wornOut(env, `mail:${email}`)) return json({ error: WAIT }, 429);
    const stored = await accounts.loginAccount(email);
    const challenge = randomHex(16);
    if (stored && stored.verified === 1) {
      const code = sixDigitCode();
      await accounts.createChallenge(challenge, stored.id, await sha256(`${challenge}:${code}`), Date.now() + CODE_FOR, 'reset');
      // Do not reveal delivery failures here: the response must remain identical for every email.
      await sendCode(env, email, code, 'reset');
    }
    // The same answer either way, so this cannot be used to check whether an email has an account.
    return json({ challenge, message: 'If an account uses that email, we sent a six-digit reset code. It expires in 10 minutes.' });
  }
  if (path === '/api/auth/reset' && request.method === 'POST') {
    const body = await bodyOf(request) as { challenge?: unknown; code?: unknown; password?: unknown } | null;
    const password = typeof body?.password === 'string' ? body.password : '';
    if (typeof body?.challenge !== 'string' || typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) {
      return json({ error: 'Enter the six-digit code from your email.' }, 400);
    }
    if (!validPassword(password)) return json({ error: 'Use a password between 12 and 128 characters.' }, 400);
    const salt = randomHex(16);
    const account = await accounts.resetPassword(
      body.challenge,
      await sha256(`${body.challenge}:${body.code}`),
      salt,
      await passwordHash(password, salt),
    );
    if (!account) return json({ error: 'That code has expired or is not correct. Request another one.' }, 401);
    const token = randomHex(32);
    await accounts.createSessionForVerifiedAccount(account.email, await sha256(token), Date.now() + SESSION_FOR);
    return accountJson(await accountPayload(account, accounts), token);
  }
  if (path === '/api/account/password' && request.method === 'POST') {
    const account = await currentAccount(request, env);
    if (!account) return json({ error: 'Sign in to change your password.' }, 401);
    const body = await bodyOf(request) as { current?: unknown; password?: unknown } | null;
    const current = typeof body?.current === 'string' ? body.current : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!current) return json({ error: 'Enter your current password.' }, 400);
    if (await wornOut(env, `password:${account.id}`)) return json({ error: WAIT }, 429);
    if (!validPassword(password)) return json({ error: 'Use a password between 12 and 128 characters.' }, 400);
    const stored = await accounts.loginAccount(account.email);
    if (!stored || !same(await passwordHash(current, stored.salt), stored.password)) {
      return json({ error: 'Your current password is not correct.' }, 401);
    }
    const token = sessionToken(request)!;
    const salt = randomHex(16);
    const changed = await accounts.changePassword(
      account.id,
      stored.password,
      salt,
      await passwordHash(password, salt),
      await sha256(token),
    );
    if (!changed) return json({ error: 'Your current password is not correct.' }, 401);
    return json({ ok: true });
  }
  if (path === '/api/account/delete' && request.method === 'POST') {
    const account = await currentAccount(request, env);
    if (!account) return json({ error: 'Sign in to delete your account.' }, 401);
    const body = await bodyOf(request) as { password?: unknown } | null;
    const password = typeof body?.password === 'string' ? body.password : '';
    if (await wornOut(env, `password:${account.id}`)) return json({ error: WAIT }, 429);
    const stored = await accounts.loginAccount(account.email);
    if (!stored || !password || password.length > 128 || !same(await passwordHash(password, stored.salt), stored.password)) {
      return json({ error: 'That password is not correct.' }, 401);
    }
    await accounts.deleteAccount(account.id);
    return new Response(JSON.stringify({ ok: true }), {
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'set-cookie': sessionCookie('', 0) },
    });
  }
  if (path === '/api/account/runs' && request.method === 'GET') {
    const account = await currentAccount(request, env);
    if (!account) return json({ error: 'Sign in to see saved runs.' }, 401);
    const runs = await accounts.listRuns(account.id);
    return json({ runs: runs.map((run) => {
      const state = JSON.parse(run.state) as StateMsg;
      return {
        id: run.id,
        createdAt: run.createdAt,
        winner: state.game.winner,
        place: state.game.zone ? 'Game zone' : 'Unknown place',
        players: state.players.length,
        score: run.score,
        won: !!run.won,
        catches: run.catches,
        distance: run.distance,
      };
    }) });
  }
  const savedRun = path.match(/^\/api\/account\/runs\/([^/]+)$/);
  if (savedRun && (request.method === 'GET' || request.method === 'DELETE')) {
    const account = await currentAccount(request, env);
    if (!account) return json({ error: 'Sign in to see saved runs.' }, 401);
    let id: string;
    try {
      id = decodeURIComponent(savedRun[1]);
    } catch {
      return json({ error: 'Invalid saved run id.' }, 400);
    }
    if (!/^[A-Z]+:\d+$/.test(id)) return json({ error: 'Invalid saved run id.' }, 400);
    if (request.method === 'DELETE') {
      await accounts.deleteRun(id, account.id);
      return json({ ok: true });
    }
    const run = await accounts.getRun(id, account.id);
    if (!run) return json({ error: 'No saved run with that id.' }, 404);
    return json({ state: JSON.parse(run.state), replay: run.replay });
  }
  if (path === '/api/leaderboard' && request.method === 'GET') {
    const asked = new URL(request.url).searchParams.get('of');
    const account = await currentAccount(request, env);
    const which = BOARDS.find((it) => it === asked) ?? 'ever';
    if (which === 'together' && !account) return json({ error: 'Sign in to see the rounds you played together.' }, 401);
    return json({ leaders: await accounts.leaderboard(which, account?.id) });
  }
  return null;
}
