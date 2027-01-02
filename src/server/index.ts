import { CODE_ALPHABET, CODE_LENGTH, isCode } from '../shared/protocol';
import { pageHeaders } from '../shared/headers';
import { SITE_NAME } from '../shared/vars';
import { adminApi } from './admin';
import { authApi } from './auth';
import { sendWeeklyReport } from './email';
import { type Env, freeHosting } from './env';
import { WAIT, bodyOf, json, tooMany } from './http';
import { paymentsApi, sumupNotify } from './payments';
import { findPlaces } from './places';
import { MAX_LETTER } from './room';
import { currentAccount } from './session';
import { broke, tell } from './tell';

export { AccountStore } from './accounts';
export { GameRoom } from './room';

/** Chat apps need whole addresses, and a game link should say which game it is. */
async function page(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  const file = await env.ASSETS.fetch(request);
  if (!file.headers.get('content-type')?.startsWith('text/html')) return file;
  const res = new Response(file.body, file);
  for (const [name, value] of Object.entries(pageHeaders(url))) res.headers.set(name, value);
  if (request.method !== 'GET') return res;
  const referrer = request.headers.get('referer');
  let source = 'direct';
  if (referrer) {
    try {
      const host = new URL(referrer).hostname.toLowerCase();
      source = host === url.hostname ? 'internal'
        : /google|bing|duckduckgo|yahoo|ecosia/.test(host) ? 'search' : host.slice(0, 100);
    } catch {
      source = 'other';
    }
  }
  const agent = request.headers.get('user-agent') ?? '';
  const device = /bot|crawler|spider/i.test(agent) ? 'bot'
    : /tablet|ipad/i.test(agent) ? 'tablet'
      : /mobile|android|iphone/i.test(agent) ? 'phone' : 'computer';
  const day = new Date().toISOString().slice(0, 10);
  ctx.waitUntil(env.ACCOUNTS.getByName('global').recordAccess(day, source, device));
  const code = url.pathname.slice(1).toUpperCase();
  const title = isCode(code) ? `Join game ${code} on ${SITE_NAME}` : SITE_NAME;
  return new HTMLRewriter()
    .on('meta[property="og:title"]', { element: (e) => void e.setAttribute('content', title) })
    .on('meta[property="og:image"]', { element: (e) => void e.setAttribute('content', `${url.origin}/preview.png`) })
    .transform(res);
}

function newCode(): string {
  let code = '';
  while (code.length < CODE_LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    // Reject the uneven tail so every letter is equally likely.
    if (byte < 256 - (256 % CODE_ALPHABET.length)) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }
  return code;
}

let salt: string | undefined;
/**
 * The same key always gives the same codes, so that asking twice for one game finds the first. Nobody can work out which
 * ones, or they could wait behind the link to an old game for people to come back to it.
 */
async function codeFrom(key: string, attempt: number, env: Env): Promise<string> {
  salt ??= await env.ACCOUNTS.getByName('global').salt();
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt} ${key} ${attempt}`)));
  const even = [...bytes].filter((byte) => byte < 256 - (256 % CODE_ALPHABET.length));
  return even.slice(0, CODE_LENGTH).map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
}

async function api(request: Request, env: Env, url: URL, path: string, ctx: ExecutionContext): Promise<Response> {
  if (path === '/api/payments/sumup-notify') return sumupNotify(request, env);
  if (path.startsWith('/api/auth/') || path.startsWith('/api/account/') || path.startsWith('/api/admin/')
    || path.startsWith('/api/payments/') || path === '/api/leaderboard') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'Cross-site request refused.' }, 403);
    if (request.method !== 'GET' || path === '/api/payments/status') {
      if (await tooMany(request, path.startsWith('/api/auth/') ? env.LIMITER : env.DOOR, `account:${path}`)) return json({ error: WAIT }, 429);
    }
    const answer = await authApi(request, env, path) ?? await paymentsApi(request, env, path) ?? await adminApi(request, env, path);
    if (answer) return answer;
  }

  // A rough starting view for the map, before anyone is asked for GPS.
  if (path === '/api/where') {
    const lat = Number(request.cf?.latitude);
    const lng = Number(request.cf?.longitude);
    const known = request.cf?.latitude != null && Number.isFinite(lat) && Number.isFinite(lng);
    return json(known ? { lat, lng } : {});
  }

  if ((path === '/api/tell' || path === '/api/broke') && request.method === 'POST') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'Cross-site request refused.' }, 403);
    return path === '/api/tell' ? tell(request, env, ctx) : broke(request, env);
  }

  if (path === '/api/push') return json({ key: (await env.ACCOUNTS.getByName('global').pushKeys()).publicKey });

  if (path === '/api/places') {
    const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
    if (!q) return json({ places: [] });
    if (await tooMany(request, env.LIMITER, 'places')) return json({ error: 'Too many searches. Wait a minute.' }, 429);
    const lat = Number(url.searchParams.get('lat') ?? NaN);
    const lng = Number(url.searchParams.get('lng') ?? NaN);
    const near = Math.abs(lat) <= 85 && Math.abs(lng) <= 180 ? { lat, lng } : null;
    const places = await findPlaces(q, near);
    return places ? json({ places }) : json({ error: 'Search is not working right now.' }, 502);
  }

  if (path === '/api/games' && request.method === 'POST') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'Cross-site request refused.' }, 403);
    if (await tooMany(request, env.LIMITER, 'games')) return json({ error: 'Too many games. Wait a minute.' }, 429);
    const body = await bodyOf(request) as { practice?: unknown; key?: unknown } | null;
    const practice = body?.practice === true;
    // From the phone, and new for every game. Only whoever has it gets the same game again.
    const key = typeof body?.key === 'string' && /^[\w-]{20,64}$/.test(body.key) ? body.key : null;
    const free = practice || freeHosting(env);
    const account = free ? null : await currentAccount(request, env);
    if (!free && !account) {
      return json({ error: 'Sign in to host a game. Creating an account is free.' }, 401);
    }
    const accounts = account && env.ACCOUNTS.getByName('global');
    if (account && accounts && !(await accounts.canHost(account.id, account.email))) {
      return json({ error: 'Buy a single-game or lifetime hosting pass to start a game.' }, 402);
    }
    for (let i = 0; i < 5; i++) {
      const code = key ? await codeFrom(key, i, env) : newCode();
      const hostKey = await env.GAMES.getByName(code).create(code, practice, account?.id ?? null, key);
      if (hostKey) return json({ code, hostKey }, 201);
    }
    return json({ error: 'Could not make a game. Try again.' }, 503);
  }

  const match = path.match(/^\/api\/games\/([A-Z]+)(?:\/(ws|loc|letter|leave|calendar))?$/);
  if (match && isCode(match[1])) {
    const moving = match[2] === 'loc' || match[2] === 'letter';
    if (!moving && (await tooMany(request, env.DOOR, 'door'))) return json({ error: 'Too many tries. Wait a minute.' }, 429);
    if (moving && (await tooMany(request, env.DOOR, 'location'))) return json({ error: 'Too many location updates. Wait a minute.' }, 429);
    const room = env.GAMES.getByName(match[1]);
    if (match[2] === 'ws') {
      if (request.headers.get('upgrade') !== 'websocket') return json({ error: 'Expected a WebSocket.' }, 426);
      const headers = new Headers(request.headers);
      headers.delete('x-skiddadle-account');
      const account = await currentAccount(request, env);
      if (account) headers.set('x-skiddadle-account', account.id);
      return room.fetch(new Request(request, { headers }));
    }
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
    if (match[2] === 'leave' && request.method === 'POST') {
      return (await room.leave(token)) ? json({ ok: true }) : json({ error: 'Unknown player.' }, 401);
    }
    if (match[2] === 'letter' && request.method === 'POST') {
      const answer = await room.letter(token, await bodyOf(request, MAX_LETTER));
      return answer ? json(answer) : json({ error: 'Unknown player.' }, 401);
    }
    if (match[2] === 'loc' && request.method === 'POST') {
      const loc = await bodyOf(request);
      return (await room.locate(token, loc)) ? json({ ok: true }) : json({ error: 'Unknown player.' }, 401);
    }
    if (match[2] === 'calendar' && request.method === 'GET') {
      const file = await room.calendar(url.origin);
      if (!file) return json({ error: 'No planned game with that code.' }, 404);
      return new Response(file, { headers: {
        'content-type': 'text/calendar; charset=utf-8',
        // Shown where the phone knows what to do with it, and only saved elsewhere.
        'content-disposition': `inline; filename="skidaddle-${match[1]}.ics"`,
        'cache-control': 'no-store',
      } });
    }
    if (!match[2] && request.method === 'GET') {
      const info = await room.info();
      return info ? json(info) : json({ error: 'No game with that code.' }, 404);
    }
  }
  return json({ error: 'Not found.' }, 404);
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(sendWeeklyReport(env));
  },
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!path.startsWith('/api/')) return page(request, env, url, ctx);
    try {
      return await api(request, env, url, path, ctx);
    } catch (e) {
      // What went wrong is for the log. Whoever asked gets a plain answer, and the app can say it.
      console.error(request.method, path, e);
      // The code of a game stays out of it.
      const what = `${request.method} ${path.replace(/(\/games\/)[^/]+/, '$1…').slice(0, 100)}\n${String(e).slice(0, 300)}`;
      ctx.waitUntil(env.ACCOUNTS.getByName('global').broke(what, '', 'the server').catch(() => {}));
      return json({ error: 'Something went wrong here. Try again.' }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
