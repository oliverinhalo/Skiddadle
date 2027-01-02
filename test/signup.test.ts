import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { codeAt } from '../src/server/totp';
import { HOST_PASSES, formatPrice } from '../src/shared/vars';
import { outside } from './outside';

/** Accounts and payments on the real Worker, with stand-ins for the services that send email and take money. */
const PORT = await new Promise<number>((done) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as AddressInfo;
    probe.close(() => done(port));
  });
});
const SITE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'correct horse battery';
const folder = mkdtempSync(join(tmpdir(), 'skiddadle-'));
const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, ''));
let server: ChildProcess;
let out: Awaited<ReturnType<typeof outside>>;

beforeAll(async () => {
  out = await outside();
  mkdirSync('dist', { recursive: true });
  const { ai: _, ...rest } = config;
  writeFileSync(join(folder, 'wrangler.json'), JSON.stringify({
    ...rest, main: resolve('test/model.ts'), assets: { ...config.assets, directory: resolve('dist') },
    // All of these tests come from one address. How often one account or mailbox may be tried is left as it is.
    ratelimits: config.ratelimits.map((it: { name: string }) => ({ ...it, simple: { limit: it.name === 'AUTH' ? 5 : 10_000, period: 60 } })),
    // None of this site's own settings, which are different ones wherever somebody runs a copy.
    vars: { OUTSIDE: out.url, EMAIL_FROM: 'Test <test@example.com>', RESEND_API_KEY: 'test', SUMUP_API_KEY: 'test', SUMUP_MERCHANT_CODE: 'TEST', ADMIN_EMAIL: 'boss@example.com' },
  }));
  server = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--local', '--config', join(folder, 'wrangler.json'), '--port', String(PORT),
    '--inspector-port', '0', '--persist-to', folder, '--show-interactive-dev-session=false'],
  { stdio: 'ignore', detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  for (let i = 0; i < 150; i++) {
    if (await fetch(`${SITE}/api/where`).then((r) => r.ok, () => false)) return;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error('The server did not start.');
}, 40_000);
afterAll(async () => {
  const gone = new Promise((done) => server.once('exit', done));
  process.kill(-server.pid!, 'SIGKILL');
  await gone;
  out.close();
  rmSync(folder, { recursive: true, force: true });
});

async function api(path: string, body?: unknown, cookie = '') {
  const r = await fetch(SITE + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() as Record<string, any> | null, cookie: r.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const start = (email: string, name = 'Ann', password = PASSWORD) => api('/api/auth/start', { email, password, name, create: true });
async function signUp(email: string, name = 'Ann') {
  const { body } = await start(email, name);
  const made = await api('/api/auth/verify', { challenge: body!.challenge, code: out.code(email.toLowerCase()) });
  expect(made.status).toBe(200);
  return { cookie: made.cookie, me: made.body!, buy: (pass: 'game' | 'lifetime') => api('/api/payments/checkout', { pass }, made.cookie) };
}

describe('signing up', () => {
  it('knows an address however it is typed', async () => {
    const { me } = await signUp('Ann.Smith@Example.com');
    expect(await api('/api/auth/start', { email: ' ANN.SMITH@EXAMPLE.COM ', password: PASSWORD })).toMatchObject({ status: 200, body: { id: me.id } });
  });

  it.each([["Siobhán O'Brien", "Siobhán O'Brien"], ['D’Arcy', 'D’Arcy'], ['<script>alert(1)</script>', '<script>alert(1)</script>'], ["Robert'); DROP TABLE accounts;--", "Robert'); DROP TABLE accounts;--"]])(
    'keeps the name %s as it is', async (name, kept) => {
      const { me } = await signUp(`n${Math.random()}@example.com`, name);
      expect(me.name).toBe(kept);
    });

  it('takes no name that nobody can see, and never cuts one in the middle of a character', async () => {
    expect(await start('blank@example.com', '\u200b\u3164 ')).toMatchObject({ status: 400, body: { error: 'Add your name.' } });
    const { me } = await signUp('long@example.com', `a${'😀'.repeat(60)}`);
    expect(me.name).toBe(`a${'😀'.repeat(39)}`);
  });

  it('works with a hidden address, such as the ones Apple makes', async () => {
    expect((await signUp('x7k2p9@privaterelay.appleid.com')).me.gamePasses).toBe(1);
  });

  it('can be done again after the email did not go out', async () => {
    out.is.emailDown = true;
    expect(await start('late@example.com')).toMatchObject({ status: 502, body: { error: 'The email did not go out. Try again in a few minutes.' } });
    out.is.emailDown = false;
    await signUp('late@example.com');
  });

  it('can be done again with another password by whoever never typed the code', async () => {
    const first = await start('lost@example.com');
    const old = out.code('lost@example.com');
    expect((await start('lost@example.com', 'Ann', 'another long password')).status).toBe(200);
    expect((await api('/api/auth/verify', { challenge: first.body!.challenge, code: old })).status).toBe(401);
  });

  it('sends the code again, without asking for the password', async () => {
    const first = await start('again@example.com');
    const next = await api('/api/auth/resend', { challenge: first.body!.challenge });
    expect(next).toMatchObject({ status: 200, body: { sent: true } });
    expect(await api('/api/auth/verify', { challenge: next.body!.challenge, code: out.code('again@example.com') })).toMatchObject({ status: 200 });
    expect((await api('/api/auth/resend', { challenge: next.body!.challenge })).status).toBe(410);
  });

  it('lets a whole class on one wifi in at once, and still stops somebody guessing one password', async () => {
    const limit = (name: string) => config.ratelimits.find((it: { name: string }) => it.name === name).simple.limit;
    expect(limit('LIMITER')).toBeGreaterThanOrEqual(35);
    const all = await Promise.all(Array.from({ length: 30 }, (_, i) => start(`kid${i}@example.com`, `Kid ${i}`)));
    expect(all.map((it) => it.status)).toEqual(Array(30).fill(200));
    await signUp('target@example.com');
    const guesses = [];
    for (let i = 0; i < 7; i++) guesses.push((await api('/api/auth/start', { email: 'target@example.com', password: `wrong password ${i}` })).status);
    expect(guesses.at(0)).toBe(401);
    expect(guesses.at(-1)).toBe(429);
  });

  it('sets a new password, and the old one is no good any more', async () => {
    await signUp('reset@example.com');
    const asked = await api('/api/auth/forgot', { email: 'Reset@Example.com' });
    const set = await api('/api/auth/reset', { challenge: asked.body!.challenge, code: out.code('reset@example.com'), password: 'brand new password' });
    expect(set.status).toBe(200);
    expect((await api('/api/auth/start', { email: 'reset@example.com', password: PASSWORD })).status).toBe(401);
  });
});

describe('paying', () => {
  it('opens one page when Pay is tapped twice, and sells one pass', async () => {
    const { buy, cookie } = await signUp('twice@example.com');
    const before = out.checkouts.length;
    const both = await Promise.all([buy('lifetime'), buy('lifetime')]);
    expect(out.checkouts.length - before).toBe(1);
    const { url } = both.find((it) => it.status === 200)!.body!;
    // Back from the payment page, and once more.
    expect(await buy('lifetime')).toMatchObject({ status: 200, body: { url } });
    out.checkouts.at(-1)!.status = 'PAID';
    expect(await buy('lifetime')).toMatchObject({ status: 200, body: { paid: true } });
    expect(await buy('lifetime')).toMatchObject({ status: 409, body: { error: 'You already have a lifetime pass.' } });
    expect(out.checkouts.length - before).toBe(1);
    expect((await api('/api/auth/me', undefined, cookie)).body).toMatchObject({ lifetime: true });
  });

  it('hands over the pass to somebody whose signal went after paying, even if nobody calls back', async () => {
    const { buy, cookie } = await signUp('signal@example.com');
    await buy('game');
    out.checkouts.at(-1)!.status = 'PAID';
    expect((await api('/api/auth/me', undefined, cookie)).body).toMatchObject({ gamePasses: 2 });
    expect(out.mails.filter((it) => it.to === 'boss@example.com' && it.text.includes('signal@example.com'))).toHaveLength(1);
  });

  it('can be tried again straight away after the payment page did not open', async () => {
    const { buy } = await signUp('down@example.com');
    out.is.paymentsDown = true;
    expect((await api('/api/payments/prices')).body).toMatchObject({ hosting: 'sold' });
    expect(await buy('game')).toMatchObject({ status: 502, body: { error: expect.stringContaining('nothing was paid') } });
    out.is.paymentsDown = false;
    expect((await buy('game')).status).toBe(200);
  });
});

it('deletes an account for whoever knows its password, and signs them out', async () => {
  const { cookie } = await signUp('gone@example.com');
  expect((await api('/api/account/delete', { password: 'not the password' }, cookie)).status).toBe(401);
  expect((await api('/api/account/delete', { password: PASSWORD })).status).toBe(401);
  expect((await api('/api/account/delete', { password: PASSWORD }, cookie)).status).toBe(200);
  expect((await api('/api/auth/me', undefined, cookie)).body).toBeNull();
  expect((await api('/api/auth/start', { email: 'gone@example.com', password: PASSWORD })).status).toBe(401);
  await signUp('gone@example.com');
});

it('takes what people write, without an account, and tells whoever runs the site once a day', async () => {
  const write = (body: object, headers: Record<string, string> = {}) => fetch(`${SITE}/api/tell`, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', ...headers },
  }).then((r) => r.status);
  const told = () => out.mails.filter((it) => /^Somebody wrote/.test(it.subject));
  expect(await write({ text: '   ' })).toBe(400);
  expect(await write({ text: 'x'.repeat(1001) })).toBe(400);
  expect(await write({ text: 'Hello', reply: 'nobody' })).toBe(400);
  expect(await write({ text: 'Hello' }, { origin: 'https://elsewhere.example' })).toBe(403);
  expect(told()).toEqual([]);
  expect(await write({ text: 'The map was <b>black</b>.\nTwice.', reply: 'Kim@example.com', version: '1.0.99', app: true })).toBe(201);
  await expect.poll(() => told().length).toBe(1);
  expect(told()[0]).toMatchObject({ to: 'boss@example.com', text: expect.stringContaining('v1.0.99, Android 16, Chrome 143, the app\nAnswer to: kim@example.com') });
  expect(told()[0].html).toContain('The map was &#60;b&#62;black');
  // The fifth in a minute from one place, counting the ones that made no sense. The next has to wait.
  expect(await write({ text: 'And again', version: '<script>' })).toBe(201);
  expect(await write({ text: 'And again' })).toBe(429);
  expect(told()).toHaveLength(1);
});

it('hears from a phone that something broke', async () => {
  const say = (body: object) => fetch(`${SITE}/api/broke`, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.status);
  expect(await say({})).toBe(404);
  expect(await say({ what: 'x'.repeat(801) })).toBe(404);
  expect(await say({ what: 'TypeError: x is undefined\nindex-abc.js:1:2', version: '1.0.99' })).toBe(201);
  expect(await say({ what: 'TypeError: x is undefined\nindex-abc.js:1:2', version: '1.0.99' })).toBe(201);
});

describe('the admin panel', () => {
  const ROUTES: [string, unknown?][] = [
    ['stats'], ['prices'], ['prices', { game: 100, lifetime: 1000 }], ['accounts?q='], ['weekly-report'], ['grant', { email: 'x@example.com' }],
    ['revoke', { email: 'x@example.com' }], ['game-passes', { email: 'x@example.com', change: 1 }], ['copy?table=accounts'], ['copy', { table: 'accounts', rows: [] }], ['told', { id: 1, done: true }], ['anything-new'],
  ];
  it('stays shut for everybody else, and for the right password without the second step', async () => {
    // Nothing that the server answers to is left off the list.
    const known = new Set([...readFileSync('src/server/admin.ts', 'utf8').matchAll(/path === '\/api\/admin\/([a-z-]+)'/g)].map((it) => it[1]));
    known.delete('step');
    for (const [route] of ROUTES) known.delete(route.split('?')[0]);
    expect([...known]).toEqual([]);

    const ann = await signUp('nosy@example.com');
    const boss = await signUp('boss@example.com');
    expect(boss.me).toMatchObject({ admin: true });
    for (const cookie of ['', ann.cookie, `skiddadle_session=${'0'.repeat(64)}`]) {
      for (const [route, body] of [...ROUTES, ['step'], ['step', { code: '000000' }], ['step/email', {}]] as typeof ROUTES) {
        expect([route, (await api(`/api/admin/${route}`, body, cookie)).status]).toEqual([route, 403]);
      }
    }
    for (const [route, body] of ROUTES) expect(await api(`/api/admin/${route}`, body, boss.cookie)).toMatchObject({ status: 403, body: { step: 'setup' } });

    const { body } = await api('/api/admin/step/email', {}, boss.cookie);
    const { body: made } = await api('/api/admin/step/setup', { challenge: body!.challenge, code: out.code('boss@example.com') }, boss.cookie);
    expect(made!.link).toContain(made!.secret);
    const code = await codeAt(made!.secret, Math.floor(Date.now() / 30_000));
    expect((await api('/api/admin/step', { code }, boss.cookie)).status).toBe(200);
    expect((await api('/api/admin/stats', undefined, boss.cookie)).body!.broke).toMatchObject([{ what: 'TypeError: x is undefined\nindex-abc.js:1:2', version: 'v1.0.99', count: 2 }]);
    const read = async () => (await api('/api/admin/stats', undefined, boss.cookie)).body!.told as { id: number; text: string; reply: string; about: string }[];
    const [second, first] = await read();
    expect(first).toMatchObject({ text: 'The map was <b>black</b>.\nTwice.', reply: 'kim@example.com', about: 'v1.0.99, Android 16, Chrome 143, the app' });
    expect(second).toMatchObject({ text: 'And again', reply: '', about: 'Android 16, Chrome 143' });
    expect((await api('/api/admin/told', { id: second.id, done: true }, boss.cookie)).status).toBe(200);
    expect((await read()).map((it) => it.id)).toEqual([first.id]);
    expect((await api('/api/admin/told', { id: second.id, done: false }, boss.cookie)).status).toBe(200);
    expect(await read()).toHaveLength(2);
    expect((await api('/api/admin/told', { id: 'all', done: true }, boss.cookie)).status).toBe(404);
    expect((await api('/api/admin/anything-new', undefined, boss.cookie)).status).toBe(404);

    // Whatever an admin changes is in the log for the other admins. Ticking off a message is the one thing that is not worth a line.
    const did = async () => ((await api('/api/admin/stats', undefined, boss.cookie)).body!.did as { who: string; what: string; about: string }[])
      .map(({ who, what, about }) => `${who}: ${what}${about && `, ${about}`}`);
    expect(await did()).toEqual(['boss@example.com: Set up an authenticator app']);
    const was = { game: HOST_PASSES.game.amount, lifetime: HOST_PASSES.lifetime.amount };
    expect((await api('/api/payments/prices')).body).toMatchObject(was);
    const now = { game: was.game + 50, lifetime: was.lifetime + 500 };
    for (const [route, body, line] of [
      ['prices', { ...was, game: now.game }, `Changed the price of a game from ${formatPrice(was.game)} to ${formatPrice(now.game)}`],
      ['prices', now, `Changed the price of a lifetime pass from ${formatPrice(was.lifetime)} to ${formatPrice(now.lifetime)}`],
      ['grant', { email: 'Nosy@example.com' }, 'Gave a lifetime pass, nosy@example.com'],
      ['game-passes', { email: 'nosy@example.com', change: 1 }, 'Gave a game pass, nosy@example.com'],
      ['game-passes', { email: 'nosy@example.com', change: -1 }, 'Took away a game pass, nosy@example.com'],
      ['revoke', { email: 'nosy@example.com' }, 'Took away every unused pass, nosy@example.com'],
      ['copy', { table: 'accounts', rows: [] }, 'Put a copy back'],
      ['copy?table=accounts', undefined, 'Downloaded a copy of everything'],
    ] as [string, unknown, string][]) {
      const before = await did();
      expect((await api(`/api/admin/${route}`, body, boss.cookie)).status, route).toBeLessThan(300);
      expect(await did()).toEqual([`boss@example.com: ${line}`, ...before]);
    }
    const all = await did();
    for (const [route, body] of [['prices', now], ['revoke', { email: 'nobody@example.com' }], ['prices', { game: -1 }], ['copy?table=runs']] as typeof ROUTES) {
      await api(`/api/admin/${route}`, body, boss.cookie);
    }
    expect(await did(), 'something that changed nothing, or the next piece of a copy, got a line').toEqual(all);
    const routes = readFileSync('src/server/admin.ts', 'utf8').split("if (path === '/api/admin/").slice(1).filter((it) => it.includes("request.method === 'POST'"));
    expect(routes.filter((it) => !it.includes('await did(')).map((it) => it.split("'")[0]), 'an admin can change something and nobody sees who').toEqual(['told']);

    // Whoever gets hold of the password later stands before the same door, and cannot set up an app of their own.
    const thief = await api('/api/auth/start', { email: 'boss@example.com', password: PASSWORD });
    for (const [route, body] of ROUTES) expect(await api(`/api/admin/${route}`, body, thief.cookie)).toMatchObject({ status: 403, body: { step: 'code' } });
    expect((await api('/api/admin/step/email', {}, thief.cookie)).status).toBe(409);
    expect((await api('/api/admin/step', { code }, thief.cookie)).status).toBe(401);
    const guesses = [];
    for (let i = 0; i < 5; i++) guesses.push((await api('/api/admin/step', { code: `00000${i}` }, thief.cookie)).status);
    expect(guesses.at(-1)).toBe(429);

    // A copy there and back, on the real database.
    const copy = await api('/api/admin/copy?table=accounts', undefined, boss.cookie);
    expect(copy.body!.rows.map((it: { email: string }) => it.email)).toEqual(expect.arrayContaining(['nosy@example.com', 'boss@example.com']));
    expect(JSON.stringify(copy.body)).not.toMatch(/password|salt/);
    expect((await api('/api/admin/copy', { table: 'accounts', rows: copy.body!.rows }, boss.cookie)).body).toEqual({ added: 0 });
    const lost = { id: 'f'.repeat(32), email: 'missing@example.com', name: 'Missing', verified: 1, created_at: 1 };
    expect((await api('/api/admin/copy', { table: 'accounts', rows: [lost] }, boss.cookie)).body).toEqual({ added: 1 });
    expect((await api('/api/admin/copy', { table: 'sessions', rows: [] }, boss.cookie)).status).toBe(400);
    expect((await api('/api/admin/copy?table=sessions', undefined, boss.cookie)).status).toBe(404);
    // Who is back in the list has no password yet, and gets one by email.
    for (const password of ['', PASSWORD]) expect((await api('/api/auth/start', { email: lost.email, password })).status).not.toBe(200);
    const asked = await api('/api/auth/forgot', { email: lost.email });
    expect((await api('/api/auth/reset', { challenge: asked.body!.challenge, code: out.code(lost.email), password: PASSWORD })).status).toBe(200);
  }, 30_000);
});

it('takes no more than it needs, and never says what went wrong inside', async () => {
  const send = (path: string, body: BodyInit, headers = {}) => fetch(SITE + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
  const big = JSON.stringify({ email: 'big@example.com', password: PASSWORD, name: 'x'.repeat(2_000_000), create: true });
  for (const body of [big, '{', 'null', '[]', '""', '\0']) {
    const answers = await Promise.all(['/api/auth/start', '/api/auth/verify', '/api/auth/forgot', '/api/auth/reset', '/api/auth/resend', '/api/payments/sumup-notify'].map((path) => send(path, body)));
    for (const r of answers) {
      expect([400, 410]).toContain(r.status);
      expect(Object.keys(await r.json() as object)).toEqual(['error']);
    }
  }
  expect((await send('/api/auth/start', '{}', { origin: 'https://evil.example' })).status).toBe(403);
});

it('tells browsers what a page may load, and nobody else may show it or read from it', async () => {
  for (const path of ['/', '/BCDFG', '/privacy']) {
    const { headers } = await fetch(SITE + path, { headers: { origin: 'https://evil.example' } });
    const policy = headers.get('content-security-policy')!;
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy.match(/script-src [^;]*/)![0]).not.toMatch(/unsafe|\*|data:/);
    // The word that lets a script in is a new one for every page, and no page gives it away.
    const again = await fetch(SITE + path);
    const word = (it: string) => it.match(/'nonce-([\w-]{36})'/)![1];
    expect(word(again.headers.get('content-security-policy')!)).not.toBe(word(policy));
    expect(await again.text()).not.toContain('nonce');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('access-control-allow-origin')).toBeNull();
  }
});
