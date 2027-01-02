import { SITE_NAME, formatPrice } from '../shared/vars';
import { COPIED } from './accounts';
import { CODE_FOR, mailCode } from './email';
import type { Env } from './env';
import { WAIT, bodyOf, json, randomHex, sha256, wornOut } from './http';
import { emailPattern, sessionToken } from './session';
import { setupLink } from './totp';

/** An admin's password alone opens nothing. The code from their authenticator app does, and setting that app up takes their mailbox. */
async function secondStep(request: Request, env: Env, path: string, tokenHash: string, admin: { id: string; email: string; step: 'open' | 'code' | 'setup' }): Promise<Response> {
  const accounts = env.ACCOUNTS.getByName('global');
  if (path === '/api/admin/step' && request.method === 'GET') return json({ step: admin.step });
  if (request.method !== 'POST') return json({ error: 'Not found.' }, 404);
  if (await wornOut(env, `${path}:${admin.id}`)) return json({ error: WAIT }, 429);
  const body = await bodyOf(request) as { challenge?: unknown; code?: unknown } | null;
  if (path === '/api/admin/step/email') {
    if (admin.step !== 'setup') return json({ error: 'An authenticator app is set up already.' }, 409);
    return mailCode(env, admin.email, (challenge, hash) => accounts.createChallenge(challenge, admin.id, hash, Date.now() + CODE_FOR, 'second'), 'second');
  }
  if (typeof body?.code !== 'string' || !/^\d{6}$/.test(body.code)) return json({ error: 'Type the six digits.' }, 400);
  if (path === '/api/admin/step/setup') {
    if (typeof body.challenge !== 'string') return json({ error: 'Ask for a new code.' }, 400);
    const secret = await accounts.startSecondFactor(admin.id, body.challenge, await sha256(`${body.challenge}:${body.code}`));
    if (!secret) return json({ error: 'That code has expired or is not correct.' }, 401);
    return json({ secret, link: setupLink(SITE_NAME, admin.email, secret) });
  }
  if (path === '/api/admin/step') {
    if (!(await accounts.passSecondFactor(tokenHash, admin.id, body.code))) return json({ error: 'That code is not correct. Type the one that shows now.' }, 401);
    if (admin.step === 'setup') await accounts.adminDid(admin.email.toLowerCase(), 'Set up an authenticator app');
    return json({ step: 'open' });
  }
  return json({ error: 'Not found.' }, 404);
}

/** The panel for whoever runs the site. */
export async function adminApi(request: Request, env: Env, path: string): Promise<Response | null> {
  const accounts = env.ACCOUNTS.getByName('global');
  if (!path.startsWith('/api/admin/')) return null;
  // One door for all of it, so that nothing under this address can be left open by mistake.
  const token = sessionToken(request);
  const admin = token ? await accounts.adminSession(await sha256(token)) : null;
  if (!token || !admin) return json({ error: 'Not allowed.' }, 403);
  if (path.startsWith('/api/admin/step')) return secondStep(request, env, path, await sha256(token), admin);
  if (admin.step !== 'open') return json({ error: 'Type the code from your authenticator app first.', step: admin.step }, 403);

  /** Every change goes in the log, and so does taking a copy with everybody's address in it. */
  const did = (what: string, about?: string, inPieces?: boolean) => accounts.adminDid(admin.email.toLowerCase(), what, about, inPieces);

  if (path === '/api/admin/weekly-report' && request.method === 'GET') {
    return json(await accounts.weeklyReport(Date.now() - 7 * 24 * 60 * 60_000));
  }
  if (path === '/api/admin/prices' && request.method === 'GET') {
    return json(await accounts.getPrices());
  }
  if (path === '/api/admin/prices' && request.method === 'POST') {
    const body = await bodyOf(request) as { game?: unknown; lifetime?: unknown } | null;
    const prices = { game: Number(body?.game), lifetime: Number(body?.lifetime) };
    if (![prices.game, prices.lifetime].every((amount) => Number.isSafeInteger(amount) && amount >= 0 && amount <= 100000)) {
      return json({ error: 'Prices must be whole pence from £0 to £1,000.' }, 400);
    }
    const was = await accounts.getPrices();
    await accounts.setPrice('game', prices.game);
    await accounts.setPrice('lifetime', prices.lifetime);
    if (was.game !== prices.game) await did(`Changed the price of a game from ${formatPrice(was.game)} to ${formatPrice(prices.game)}`);
    if (was.lifetime !== prices.lifetime) await did(`Changed the price of a lifetime pass from ${formatPrice(was.lifetime)} to ${formatPrice(prices.lifetime)}`);
    return json(prices);
  }
  if (path === '/api/admin/stats' && request.method === 'GET') {
    return json(await accounts.adminStats());
  }
  if (path === '/api/admin/told' && request.method === 'POST') {
    const body = await bodyOf(request) as { id?: unknown; done?: unknown } | null;
    if (!Number.isSafeInteger(body?.id) || typeof body?.done !== 'boolean') return json({ error: 'Not found.' }, 404);
    await accounts.dealtWith(body.id as number, body.done);
    return json({ ok: true });
  }
  if (path === '/api/admin/accounts' && request.method === 'GET') {
    const params = new URL(request.url).searchParams;
    const query = (params.get('q') ?? '').trim();
    const rawOffset = params.get('offset') ?? '0';
    const offset = Number(rawOffset);
    if (query.length > 100 || !/^\d+$/.test(rawOffset) || !Number.isSafeInteger(offset)) {
      return json({ error: 'Use a search of up to 100 characters and a valid result offset.' }, 400);
    }
    const results = await accounts.searchAccounts(query, offset);
    const hasMore = results.length > 50;
    return json({ accounts: results.slice(0, 50), nextOffset: hasMore ? offset + 50 : null });
  }
  if (path === '/api/admin/revoke' && request.method === 'POST') {
    const body = await bodyOf(request) as { email?: unknown } | null;
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!emailPattern.test(email) || email.length > 254) {
      return json({ error: 'Enter a valid email address.' }, 400);
    }
    if (!(await accounts.revokeHostingAccess(email))) return json({ error: 'Verified account not found.' }, 404);
    await did('Took away every unused pass', email);
    return json({ ok: true });
  }
  if (path === '/api/admin/game-passes' && request.method === 'POST') {
    const body = await bodyOf(request) as { email?: unknown; change?: unknown } | null;
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const change = Number(body?.change);
    if (!emailPattern.test(email) || email.length > 254 || !Number.isInteger(change) || ![-1, 1].includes(change)) {
      return json({ error: 'Choose a valid account and add or remove one pass.' }, 400);
    }
    if (!(await accounts.adjustFreePasses(email, change))) return json({ error: 'Verified account not found.' }, 404);
    await did(change > 0 ? 'Gave a game pass' : 'Took away a game pass', email);
    return json({ ok: true });
  }
  if (path === '/api/admin/grant' && request.method === 'POST') {
    const body = await bodyOf(request) as { email?: unknown } | null;
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!emailPattern.test(email) || email.length > 254) return json({ error: 'Enter a valid email address.' }, 400);
    await accounts.grantLifetime(email, randomHex(16));
    await did('Gave a lifetime pass', email);
    return json({ ok: true }, 201);
  }
  // A copy of everything to keep somewhere else, and putting back what is missing. In pieces, as it can be a lot.
  if (path === '/api/admin/copy' && request.method === 'GET') {
    const params = new URL(request.url).searchParams;
    const table = params.get('table') ?? '';
    const after = params.get('after') ?? '0';
    if (!Object.hasOwn(COPIED, table) || !/^\d{1,15}$/.test(after)) return json({ error: 'Not found.' }, 404);
    await did('Downloaded a copy of everything', undefined, true);
    return json(await accounts.copyOut(table as keyof typeof COPIED, Number(after)));
  }
  if (path === '/api/admin/copy' && request.method === 'POST') {
    const body = await bodyOf(request, 24_000_000) as { table?: unknown; rows?: unknown } | null;
    if (typeof body?.table !== 'string' || !Object.hasOwn(COPIED, body.table) || !Array.isArray(body.rows)) return json({ error: 'That is not a copy from here.' }, 400);
    const added = await accounts.copyIn(body.table as keyof typeof COPIED, body.rows);
    if (added === null) return json({ error: 'That is not a copy from here.' }, 400);
    await did('Put a copy back', undefined, true);
    return json({ added });
  }
  return null;
}
