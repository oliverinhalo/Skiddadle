import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ClientMsg, ServerMsg, StateMsg } from '../src/shared/protocol';
import { HOST_PASSES } from '../src/shared/vars';

/** Plays against the real Worker and Durable Object, in Cloudflare's own runtime. */
const PORT = await new Promise<number>((done) => {
  // Any free one, so that two copies of these tests never play on each other's server.
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as AddressInfo;
    probe.close(() => done(port));
  });
});
const URL = `http://127.0.0.1:${PORT}`;
const state = mkdtempSync(join(tmpdir(), 'skiddadle-'));
let server: ChildProcess;

async function up() {
  mkdirSync('dist', { recursive: true });
  server = spawn(
    process.execPath,
    ['node_modules/wrangler/bin/wrangler.js', 'dev', '--local', '--var', 'FREE_HOSTING:true', '--port', String(PORT), '--inspector-port', '0', '--persist-to', state, '--show-interactive-dev-session=false'],
    { stdio: 'ignore', detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } },
  );
  for (let i = 0; i < 150; i++) {
    if (await fetch(`${URL}/api/where`).then((r) => r.ok, () => false)) return;
    await sleep(200);
  }
  throw new Error('The server did not start.');
}
/** Killed, not asked nicely: this is also the crash test. */
async function down() {
  const gone = new Promise((done) => server.once('exit', done));
  process.kill(-server.pid!, 'SIGKILL');
  await gone;
}
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

class Phone {
  log: ServerMsg[] = [];
  raw = '';
  heard: number[][] = [];
  token = '';
  id = '';
  closed = false;
  private ws: WebSocket;
  constructor(code: string, hello: ClientMsg) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/games/${code}/ws`);
    this.ws.onopen = () => this.send(hello);
    this.ws.onclose = () => (this.closed = true);
    this.ws.binaryType = 'arraybuffer';
    this.ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return void this.heard.push([...new Uint8Array(e.data)]);
      this.raw += e.data;
      const m = JSON.parse(e.data as string) as ServerMsg;
      this.log.push(m);
      if (m.t === 'welcome') {
        this.id = m.id;
        this.token = m.token;
      }
    };
  }
  hangUp() {
    this.ws.close();
  }
  send(m: ClientMsg) {
    this.ws.send(JSON.stringify(m));
  }
  sound(bytes: number[]) {
    this.ws.send(new Uint8Array(bytes));
  }
  get state() {
    return this.log.findLast((m): m is StateMsg => m.t === 'state');
  }
  async until(test: () => unknown, what: string) {
    for (let i = 0; i < 300; i++) {
      if (test()) return;
      await sleep(50);
    }
    throw new Error(`Timed out waiting for ${what}`);
  }
}

const create = async () => {
  const res = await fetch(`${URL}/api/games`, { method: 'POST', body: '{}' });
  return (await res.json()) as { code: string; hostKey: string };
};

beforeAll(up, 40_000);
afterAll(async () => {
  await down();
  rmSync(state, { recursive: true, force: true });
});

it('keeps account APIs private and requires email delivery before signup', async () => {
  expect(await (await fetch(`${URL}/api/auth/me`)).json()).toBeNull();
  expect((await fetch(`${URL}/api/auth/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'player@example.com', password: 'a secure password', name: 'Player', create: true }),
  })).status).toBe(503);
  expect((await fetch(`${URL}/api/admin/stats`)).status).toBe(403);
  expect((await fetch(`${URL}/api/admin/accounts`)).status).toBe(403);
  expect((await fetch(`${URL}/api/admin/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'player@example.com' }),
  })).status).toBe(403);
  expect((await fetch(`${URL}/api/payments/checkout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pass: 'game' }),
  })).status).toBe(401);
  expect(await (await fetch(`${URL}/api/payments/prices`)).json()).toEqual({ game: HOST_PASSES.game.amount, lifetime: HOST_PASSES.lifetime.amount, hosting: 'free' });
  expect((await fetch(`${URL}/api/payments/status?reference=00000000000000000000000000000000`)).status).toBe(401);
  for (const of of ['', '?of=month', '?of=nonsense']) expect(await (await fetch(`${URL}/api/leaderboard${of}`)).json()).toEqual({ leaders: [] });
  expect((await fetch(`${URL}/api/leaderboard?of=together`)).status).toBe(401);
  expect((await fetch(`${URL}/api/auth/forgot`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.20' },
    body: JSON.stringify({ email: 'player@example.com' }),
  })).status).toBe(503);
  expect((await fetch(`${URL}/api/auth/reset`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.21' },
    body: JSON.stringify({ challenge: 'unknown', code: '123456', password: 'a secure password' }),
  })).status).toBe(401);
  expect((await fetch(`${URL}/api/account/password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.22' },
    body: JSON.stringify({ current: 'a secure password', password: 'another secure password' }),
  })).status).toBe(401);
});

it('keeps the smoke-tested practice game free and publicly joinable', async () => {
  const response = await fetch(`${URL}/api/games`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ practice: true }),
  });
  expect(response.status).toBe(201);
  const { code } = await response.json() as { code: string };
  const page = await fetch(`${URL}/${code}`);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain('id="root"');
});

it('makes one game however often a phone with little signal asks for it', async () => {
  const make = async (key?: string, practice = true) => {
    const res = await fetch(`${URL}/api/games`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ practice, key }) });
    return { status: res.status, ...await res.json() as { code: string; hostKey: string } };
  };
  const key = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const first = await make(key);
  expect(first.status).toBe(201);
  expect(await make(key)).toEqual(first);
  const others = [await make(`${key.slice(1)}0`), await make('short'), await make('short'), await make()];
  expect(new Set([first, ...others].map((it) => it.code)).size).toBe(5);
  expect(others.every((it) => it.status === 201)).toBe(true);
});

it('turns away codes that do not exist', async () => {
  expect((await fetch(`${URL}/api/games/BBBBB`)).status).toBe(404);
  expect((await fetch(`${URL}/api/games/hello`)).status).toBe(404);
  const lost = new Phone('BBBBB', { t: 'join', name: 'Lost' });
  await lost.until(() => lost.closed, 'close');
  expect(lost.log).toContainEqual({ t: 'bye', why: 'gone' });
});

it('plays a game without leaking a runner, and survives a crash', async () => {
  const { code, hostKey } = await create();
  const ada = new Phone(code, { t: 'join', name: 'Ada', hostKey });
  await ada.until(() => ada.state, 'Ada in');
  const bob = new Phone(code, { t: 'join', name: 'Bob' });
  const cat = new Phone(code, { t: 'join', name: 'Cat' });
  await ada.until(() => ada.state!.players.length === 3, 'everyone in');

  bob.send({ t: 'start' });
  await bob.until(() => bob.log.some((m) => m.t === 'error'), 'refusal');

  ada.send({ t: 'zone', zone: { type: 'circle', center: { lat: 51.5, lng: -0.1 }, radius: 500 } });
  ada.send({ t: 'pin', id: ada.id, pin: 'hunter' });
  ada.send({ t: 'settings', patch: { headStart: 0, pingEvery: 10, infection: false } });
  ada.send({ t: 'start' });
  await bob.until(() => bob.state!.game.phase === 'active', 'start');

  ada.send({ t: 'loc', lat: 51.5, lng: -0.1, acc: 5 });
  // So far out that the middle of the next zone, which everybody is told, can never begin with the same digits.
  bob.send({ t: 'loc', lat: 51.50261, lng: -0.10333, acc: 5 });
  // The path the Android app uses with the screen off.
  const loc = (token: string) =>
    fetch(`${URL}/api/games/${code}/loc`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ lat: 51.50333, lng: -0.10444, acc: 5 }),
    });
  expect((await loc('wrong')).status).toBe(401);
  expect((await loc(cat.token)).status).toBe(200);

  await bob.until(() => bob.log.some((m) => (m.t === 'pos' || m.t === 'state') && m.live[ada.id] && m.live[cat.id]), 'live positions');
  expect(ada.raw).not.toMatch(/51\.50261|0\.10333|51\.50333|0\.10444/);
  for (const secret of [bob.token, cat.token, hostKey, bob.state!.you.tag]) expect(ada.raw).not.toContain(`"${secret}"`);

  await ada.until(() => ada.state!.pings[bob.id], 'first ping');
  expect(ada.state!.pings[bob.id][0]).toMatchObject({ lat: 51.50261, lng: -0.10333 });
  expect(ada.state!.live).toEqual({});

  // The path of someone with too little signal for a line.
  const letter = (token: string, body: object | string) => fetch(`${URL}/api/games/${code}/letter`, {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  expect((await letter('wrong', {})).status).toBe(401);
  const post = await letter(cat.token, { loc: { lat: 51.50334, lng: -0.10445, acc: 5 }, sent: [{ t: 'text', to: 'team', text: 'From the woods', n: 7 }] });
  expect(await post.json()).toMatchObject({ got: 7, state: { t: 'state', you: { id: cat.id } }, lines: [{ text: 'From the woods' }], problems: [] });
  await bob.until(() => bob.raw.includes('From the woods'), 'the letter');
  // Anything that is too long or makes no sense is answered as if there was nothing in it.
  for (const odd of ['{', 'x'.repeat(30_000)]) expect(await (await letter(cat.token, odd)).json()).toMatchObject({ got: 7, problems: [] });
  expect(ada.raw).not.toMatch(/51\.50334|From the woods/);

  // The path of someone who left with no signal, once they have some again.
  const leave = (token: string) => fetch(`${URL}/api/games/${code}/leave`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  expect((await leave('wrong')).status).toBe(401);
  expect((await leave(cat.token)).status).toBe(200);
  await cat.until(() => cat.closed, 'close');
  await ada.until(() => ada.state!.players.find((p) => p.id === cat.id)!.role === 'out', 'Cat out');
  expect((await leave(cat.token)).status).toBe(401);

  await down();
  await up();
  const again = new Phone(code, { t: 'resume', token: ada.token });
  await again.until(() => again.state, 'Ada back');
  expect(again.id).toBe(ada.id);
  expect(again.state!.game.phase).toBe('active');
  expect(again.state!.you).toMatchObject({ role: 'hunter', host: true });
  expect(again.state!.players.find((p) => p.id === bob.id)!.online).toBe(false);
  const pings = again.log.filter((m) => m.t === 'event' && m.e.kind === 'pinged').length;
  await again.until(() => again.log.filter((m) => m.t === 'event' && m.e.kind === 'pinged').length > pings, 'the clock to carry on');

  const bob2 = new Phone(code, { t: 'resume', token: bob.token });
  await bob2.until(() => bob2.state?.you.tag, 'Bob back');
  again.send({ t: 'catch', tag: bob2.state!.you.tag });
  await bob2.until(() => bob2.state!.you.role === 'out', 'Bob caught');

  again.send({ t: 'kick', id: cat.id });
  await again.until(() => again.state!.game.phase === 'ended', 'the end');
  expect(again.state!.game.winner).toBe('hunters');
  again.send({ t: 'replay' });
  await again.until(() => again.log.some((m) => m.t === 'replay'), 'replay');
  const replay = again.log.find((m) => m.t === 'replay')!;
  expect(Object.keys(replay.replay.tracks)).toEqual(expect.arrayContaining([ada.id, bob.id, cat.id]));

  // Someone who only found the code gets the result, but nobody's route.
  const stranger = new Phone(code, { t: 'join', name: 'Eve' });
  await stranger.until(() => stranger.state, 'stranger in');
  stranger.send({ t: 'replay' });
  await sleep(500);
  expect(stranger.log.some((m) => m.t === 'replay')).toBe(false);

  // Bob's phone is asleep when the next round is set up, and still gets back in.
  bob2.hangUp();
  await again.until(() => !again.state!.players.find((p) => p.id === bob.id)!.online, 'Bob asleep');
  again.send({ t: 'again' });
  await again.until(() => again.state!.game.phase === 'lobby', 'the lobby');
  expect(again.state!.players.some((p) => p.id === bob.id)).toBe(false);
  const bob3 = new Phone(code, { t: 'resume', token: bob.token });
  await bob3.until(() => bob3.state, 'Bob awake');
  expect(bob3.id).toBe(bob.id);
}, 60_000);

it('carries sound to the right phones, byte for byte', async () => {
  const { code, hostKey } = await create();
  const ada = new Phone(code, { t: 'join', name: 'Ada', hostKey });
  await ada.until(() => ada.state, 'Ada in');
  const [bob, cat] = ['Bob', 'Cat'].map((name) => new Phone(code, { t: 'join', name }));
  await ada.until(() => ada.state!.players.length === 3, 'everyone in');
  ada.send({ t: 'zone', zone: { type: 'circle', center: { lat: 51.5, lng: -0.1 }, radius: 500 } });
  ada.send({ t: 'pin', id: ada.id, pin: 'hunter' });
  ada.send({ t: 'start' });
  await bob.until(() => bob.state?.you.role === 'runner' && bob.state.game.phase !== 'lobby', 'start');

  const frame = (seed: number) => Array.from({ length: 1284 }, (_, i) => (i * seed) % 256);
  bob.send({ t: 'talk', to: 'team', on: true });
  for (let i = 1; i <= 20; i++) bob.sound(frame(i));
  bob.send({ t: 'talk', to: 'team', on: false });
  await cat.until(() => cat.log.some((m) => m.t === 'talk' && !m.on), 'the end of the talk');
  expect(cat.heard).toEqual(Array.from({ length: 20 }, (_, i) => [0, ...frame(i + 1)]));
  ada.send({ t: 'talk', to: 'all', on: true });
  ada.sound(frame(7));
  await bob.until(() => bob.heard.length, 'the host');
  expect(bob.heard).toEqual([[0, ...frame(7)]]);
  expect(ada.heard).toEqual([]);
  expect(ada.log.some((m) => m.t === 'talk')).toBe(false);
});

it('keeps one connection per player, and closes the door on kicked ones', async () => {
  const { code, hostKey } = await create();
  const ada = new Phone(code, { t: 'join', name: 'Ada', hostKey });
  await ada.until(() => ada.state, 'Ada in');
  const bob = new Phone(code, { t: 'join', name: 'Bob' });
  await bob.until(() => bob.state, 'Bob in');
  const twin = new Phone(code, { t: 'resume', token: bob.token });
  await twin.until(() => twin.state, 'second tab');
  await bob.until(() => bob.closed, 'first tab closed');
  expect(bob.log).toContainEqual({ t: 'bye', why: 'replaced' });
  expect(ada.state!.players.find((p) => p.id === bob.id)!.online).toBe(true);

  ada.send({ t: 'kick', id: bob.id });
  await twin.until(() => twin.closed, 'kick');
  expect(twin.log).toContainEqual({ t: 'bye', why: 'kicked' });
  const back = new Phone(code, { t: 'resume', token: bob.token });
  await back.until(() => back.closed, 'refusal');
  await ada.until(() => ada.state!.players.length === 1, 'Bob gone');
});

it.each([
  ['one address', () => '203.0.113.9'],
  ['one home with endless IPv6 addresses', (i: number) => `2001:db8:1:2::${i.toString(16)}`],
])('stops %s from guessing codes for ever', async (_, from) => {
  let tries = 0;
  const guess = () => fetch(`${URL}/api/games/ZZZZZ`, { headers: { 'cf-connecting-ip': from(++tries) } }).then((r) => r.status);
  const answers = new Set<number>();
  // The limit counts whole minutes, so two rounds cover starting at the end of one.
  for (let i = 0; i < 14 && !answers.has(429); i++) for (const s of await Promise.all(Array.from({ length: 50 }, guess))) answers.add(s);
  expect(answers).toContain(429);
  expect(answers).toContain(404);
}, 60_000);
