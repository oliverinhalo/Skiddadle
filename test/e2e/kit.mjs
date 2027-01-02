// What every browser game needs: the built site on a server of its own, and phones to play with.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, createServer as createTcp } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { experimental_readRawConfig as readConfig } from 'wrangler';
import { outside } from '../outside.ts';

export const PORT = Number(process.env.PORT ?? 8792);
export const SITE = `http://localhost:${PORT}`;
export const SHOTS = 'test-results';
export const MID = { latitude: 51.5073, longitude: -0.1657 };
export const metres = (east, north) => ({
  latitude: MID.latitude + north / 111_195,
  longitude: MID.longitude + east / (111_195 * Math.cos((MID.latitude * Math.PI) / 180)),
  accuracy: 6,
});

mkdirSync(SHOTS, { recursive: true });
/** The speech model, which only Cloudflare has. This one is told what to hear, and keeps what it was sent. No words, and it fails. */
export const model = { words: null, sent: [] };
const listener = createServer(async (req, res) => {
  model.sent.push(JSON.parse(Buffer.concat(await req.toArray()).toString()));
  res.statusCode = model.words === null ? 500 : 200;
  res.end(JSON.stringify({ text: model.words }));
});
await new Promise((done) => listener.listen(0, '127.0.0.1', done));
/** Email and payments, which only ever get as far as this. */
export const out = await outside();
const scratch = mkdtempSync(join(tmpdir(), 'skiddadle-'));
const { ai, ...config } = readConfig({ config: 'wrangler.jsonc' }).rawConfig;
const vars = { WORDS: `http://127.0.0.1:${listener.address().port}`, FREE_HOSTING: 'true', ADMIN_EMAIL: 'boss@example.com', OUTSIDE: out.url, RESEND_API_KEY: 'test', SUMUP_API_KEY: 'test', SUMUP_MERCHANT_CODE: 'TEST' };
const servers = [];
/** The built site, with a database of its own. */
function serve(port, more = {}) {
  const folder = mkdtempSync(join(scratch, 'site-'));
  writeFileSync(join(folder, 'wrangler.json'), JSON.stringify({
    ...config,
    main: resolve('test/model.ts'),
    assets: { ...config.assets, directory: resolve(config.assets.directory) },
    services: [{ binding: ai.binding, service: config.name, entrypoint: 'Model' }],
    vars: { ...vars, ...more },
  }));
  servers.push(spawn(
    process.execPath,
    ['node_modules/wrangler/bin/wrangler.js', 'dev', '--local', '--config', join(folder, 'wrangler.json'), '--port', String(port), '--inspector-port', '0',
      '--persist-to', folder, '--show-interactive-dev-session=false'],
    { stdio: 'ignore', detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } },
  ));
}
serve(PORT);

/** Waits until a site answers. */
export async function awake(site) {
  for (let i = 0; ; i++) {
    if (await fetch(`${site}/api/where`).then((r) => r.ok, () => false)) return;
    if (i > 150) throw new Error('The server did not start.');
    await new Promise((done) => setTimeout(done, 200));
  }
}

/** The site as it is where hosting takes a pass, and its address. */
export async function shop() {
  const gate = createTcp();
  await new Promise((done) => gate.listen(0, '127.0.0.1', done));
  const { port } = gate.address();
  await new Promise((done) => gate.close(done));
  serve(port, { FREE_HOSTING: 'false' });
  await awake(`http://localhost:${port}`);
  return `http://localhost:${port}`;
}
const proxy = process.env.HTTPS_PROXY && { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' };
/**
 * What the microphone hears: something like syllables, five a second and each at its own height. The browser's own stand-in
 * beeps once a second, so how much of it was sent before a button was let go came down to luck.
 */
function babble() {
  const [rate, seconds] = [16_000, 10];
  const file = Buffer.alloc(44 + rate * seconds * 2);
  file.write('RIFF', 0);
  file.writeUInt32LE(file.length - 8, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36);
  file.writeUInt32LE(file.length - 44, 40);
  for (let i = 0; i < rate * seconds; i++) {
    const [t, syllable] = [i / rate, Math.floor((i / rate) * 5)];
    const loud = Math.sin(Math.PI * ((t * 5) % 1)) ** 2;
    file.writeInt16LE(Math.round(12_000 * loud * Math.sin(2 * Math.PI * (180 + ((syllable * 67) % 400)) * t)), 44 + i * 2);
  }
  const path = join(scratch, 'babble.wav');
  writeFileSync(path, file);
  return path;
}
export const browser = await chromium.launch({
  ...(proxy ? { proxy } : {}),
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${babble()}`],
});
export const pages = [];
export const broken = [];

export async function phone(name, { at = metres(0, 0), ...options } = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en-GB',
    geolocation: at, permissions: ['geolocation'],
    // Map tiles come from outside, and some networks re-sign traffic.
    ignoreHTTPSErrors: true,
    ...options,
  });
  // The search service is someone else's, so tests use a canned answer.
  await context.route('**/api/places?**', (route) => route.fulfill({
    json: { places: [{ name: 'Hyde Park', where: 'London', lat: 51.507, lng: -0.165, radius: 500 }] },
  }));
  // Remembers every buzz, since there is no phone here to feel one.
  await context.addInitScript(() => {
    // Tests run as a visitor who has already answered the cookie banner.
    try { localStorage.setItem('skiddadle.cookie-consent', 'reject'); } catch {}
    window.buzzes = [];
    navigator.vibrate = (pattern) => !!window.buzzes.push([pattern].flat().join());
    // And everything said out loud.
    window.said = [];
    speechSynthesis.speak = (line) => void window.said.push(line.text);
    // And whether the screen is being held on.
    window.awake = 0;
    if (navigator.wakeLock) navigator.wakeLock.request = async () => {
      window.awake++;
      return Object.assign(new EventTarget(), { released: false, release: async () => void window.awake-- });
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => broken.push(`${name}: ${e.message}`));
  // Something the page needs and the policy does not allow.
  page.on('console', (it) => { if (/content security policy/i.test(it.text())) broken.push(`${name}: ${it.text()}`); });
  pages.push([name, page]);
  return Object.assign(page, {
    stand: (east, north) => context.setGeolocation(metres(east, north)),
    felt: (pattern) => page.waitForFunction((p) => window.buzzes.includes(p), pattern),
    heard: (words) => page.waitForFunction((w) => window.said.some((line) => new RegExp(w).test(line)), words.source, { timeout: 25_000 }),
    forget: () => page.evaluate(() => void (window.buzzes = [])),
    // Until it has worked, which takes away the button. A busy computer may see a press of a fixed time as a shorter one.
    hold: async (name) => {
      const button = page.getByRole('button', { name });
      await button.hover();
      await page.mouse.down();
      await button.waitFor({ state: 'detached' });
      await page.mouse.up();
    },
    // Where these are once the map has stopped gliding. A busy computer draws few frames, so this counts frames and not time.
    still: (...what) => page.evaluate((selectors) => new Promise((done) => {
      let [last, same] = ['', 0];
      const look = () => {
        const boxes = selectors.map((one) => document.querySelector(one)?.getBoundingClientRect().toJSON());
        const here = JSON.stringify(boxes);
        same = here === last && boxes.every(Boolean) ? same + 1 : 0;
        last = here;
        if (same < 10) requestAnimationFrame(look);
        else done(boxes);
      };
      look();
    }), what),
    press: (label, { trial, ...options } = {}) => page.getByRole('button', { name: label, ...options }).click({ trial }),
  });
}

/**
 * The map keeps its picture, so that it can be read, and says when it was drawn. A screenshot will not do:
 * on some computers the map is missing from it.
 */
export const readable = (page) => page.addInitScript(() => {
  const open = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, how) {
    return open.call(this, kind, /webgl/.test(kind) ? { ...how, preserveDrawingBuffer: true } : how);
  };
  const draw = WebGL2RenderingContext.prototype.drawElements;
  WebGL2RenderingContext.prototype.drawElements = function (...how) {
    window.drawnAt = performance.now();
    return draw.apply(this, how);
  };
});
/** A blank map with a zone on it has up to 750 colours, one with streets over 2,900. */
export const STREETS = 2000;
/** How many colours there are on the map, and its picture. */
export const onMap = (page) => page.evaluate(() => {
  const map = document.querySelector('.maplibregl-canvas');
  const copy = Object.assign(document.createElement('canvas'), { width: map.width, height: map.height });
  const pen = copy.getContext('2d');
  pen.drawImage(map, 0, 0);
  return [new Set(new Uint32Array(pen.getImageData(0, 0, map.width, map.height).data.buffer)).size, copy.toDataURL()];
});

/** Moves a finger up or down the screen, as the browser itself would get it. */
export async function drag(page, x, from, to) {
  const finger = await page.context().newCDPSession(page);
  const touch = (type, y) => finger.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await touch('touchStart', from);
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', from + ((to - from) * i) / 10);
    await page.waitForTimeout(16);
  }
  await touch('touchEnd');
  await finger.detach();
}

/** Waits until the tall card is up or down and still, and says how far it is scrolled. */
export async function cardIs(page, up) {
  await page.waitForFunction((up) => {
    const card = document.querySelector('.tall');
    return card.hasAttribute('data-up') === up && !card.hasAttribute('data-moves');
  }, up);
  return page.evaluate(async () => {
    const card = document.querySelector('.tall');
    // The list in it glides to where it goes, and may not have begun to.
    for (let [last, same] = [-1, 0]; same < 10; await new Promise(requestAnimationFrame)) {
      same = card.scrollTop === last ? same + 1 : 0;
      last = card.scrollTop;
    }
    // An iPhone does not scroll anything that lets touches through.
    if (getComputedStyle(card).pointerEvents === 'none') throw new Error('an iPhone could not scroll the card');
    return { top: card.getBoundingClientRect().top, scrolled: card.scrollTop, bar: innerHeight - (document.querySelector('.start-bar')?.getBoundingClientRect().bottom ?? innerHeight) };
  });
}

/** Makes a phone believe that this is the Android app, with a stand-in for Bluetooth. `radio.be` is what it was last told to do. */
export const inTheApp = (page, can, use = { allowed: true, restricted: false }, set = { level: 0.8, open: true }) => page.context().addInitScript(({ can, use, set }) => {
  window.set = set;
  const listeners = {};
  const radio = (window.radio = {
    can,
    turn: (change) => listeners.state(Object.assign(radio.can, change)),
    hear: (heard) => listeners.heard({ heard }),
  });
  const does = {
    Witness: {
      state: () => ({ ...radio.can }),
      allow: () => Object.assign(radio.can, { allowed: 'yes' }),
      be: (duty) => void (radio.be = duty),
    },
    Shell: {
      background: () => ({ ...use }),
      allowBackground: () => Object.assign(use, { allowed: true, restricted: false }),
      buzz: () => {},
      volume: () => ({ level: set.level }),
      turnUp: () => ({ level: (set.level = 0.7) }),
      about: () => ({ version: 1e9, shell: '', allowed: false, quiet: false, back: true }),
      links: () => ({ open: set.open }),
      allowLinks: () => ({ open: (set.open = true) }),
    },
    BackgroundGeolocation: { removeWatcher: () => {}, openSettings: () => {} },
    App: {
      toggleBackButtonHandler: ({ enabled }) => void (window.back.button = enabled),
      toggleEdgeGestureHandler: ({ enabled }) => void (window.back.finger = enabled),
      minimizeApp: () => void window.back.left++,
    },
  };
  window.back = { button: true, finger: false, left: 0, go: (phase, progress) => listeners.edgeGesture({ phase, progress, swipeEdge: 'left' }) };
  const headers = Object.entries(does).map(([name, methods]) => ({
    name,
    methods: [...Object.keys(methods).map((m) => ({ name: m, rtype: 'promise' })), { name: 'addListener' }, { name: 'removeListener' }, { name: 'addWatcher' }],
  }));
  window.CapacitorCustomPlatform = { name: 'android' };
  window.Capacitor = {
    PluginHeaders: headers,
    nativePromise: async (plugin, method, options) => does[plugin][method](options),
    nativeCallback: async (plugin, method, options, fn) => {
      if (method === 'addListener') listeners[options.eventName] = fn;
      if (method === 'addWatcher') {
        navigator.geolocation.watchPosition(({ coords: c }) => fn({ latitude: c.latitude, longitude: c.longitude, accuracy: c.accuracy, bearing: c.heading }));
      }
      return 'id';
    },
  };
}, { can, use, set });

/** Three phones in the lobby of a game in a house, where nobody lets a page know where they are. `places` stays empty, because nobody is asked. */
export async function house(name) {
  const ada = await phone(`${name}-ada`, { permissions: [] });
  const bob = await phone(`${name}-bob`, { permissions: [], viewport: { width: 320, height: 568 } });
  const cat = await phone(`${name}-cat`, { permissions: [], viewport: { width: 844, height: 390 }, colorScheme: 'dark' });
  const places = [];
  for (const page of [ada, bob, cat]) {
    page.on('websocket', (ws) => ws.on('framesent', ({ payload }) => typeof payload === 'string' && /"t":"(loc|trail)"/.test(payload) && places.push(payload)));
  }
  const gather = async () => {
    await ada.goto(SITE);
    await ada.press('Start a game');
    await ada.getByLabel('Your name').fill('Ada');
    await ada.press('Make the game');
    await ada.locator('.big-code').waitFor();
    const code = new URL(ada.url()).pathname.slice(1);
    await ada.locator('.map canvas').waitFor();
    await ada.press('Indoors');
    await ada.getByText('Ways to play').waitFor();
    assert.equal(await ada.locator('.map').count(), 0, 'there is a map in a house');
    await ada.getByText('You need at least 2 players.').waitFor();
    for (const [page, name] of [[bob, 'Bob'], [cat, 'Cat']]) {
      await page.goto(`${SITE}/${code}`);
      await page.getByLabel('Your name').fill(name);
      await page.press('Join game');
      await page.locator('.waiting-line').waitFor();
      assert.equal(await page.getByText('Turn on your location').count(), 0, 'asked for a location that nobody needs');
    }
  };
  const end = async () => {
    await ada.press('Menu');
    await ada.press('End game');
    await ada.press('End it for everyone');
  };
  return { ada, bob, cat, all: [ada, bob, cat], places, gather, end };
}

/**
 * Tells the replay of this phone's next game differently, so that everyone's place is known. The zone halves at 40%.
 * The third player goes outside it for a while, and is right beside the second one from 95%.
 */
export async function retell(page) {
  let game;
  await page.routeWebSocket(/\/api\//, (ws) => {
    ws.connectToServer().onMessage((message) => {
      const m = typeof message === 'string' && message.startsWith('{') ? JSON.parse(message) : null;
      if (m?.t === 'state') game = m.game;
      if (m?.t !== 'replay') return ws.send(message);
      const { plan, tracks } = m.replay;
      const { c, r } = plan.circles[0];
      const when = (part) => game.startedAt + (game.endedAt - game.startedAt) * part;
      const spot = (part, east) => [when(part), c.lat, c.lng + (r * east) / (111_320 * Math.cos((c.lat * Math.PI) / 180))];
      plan.circles = [{ c, r }, { c, r: r / 2 }];
      plan.windows = [{ reveal: when(0), start: when(0.2), end: when(0.4) }];
      const [first, second, third, ...rest] = Object.keys(tracks);
      tracks[first] = [spot(0, -0.2), spot(1, -0.2)];
      tracks[second] = [spot(0, 0.2), spot(1, 0.2)];
      tracks[third] = [spot(0, 0), spot(0.75, 0), spot(0.751, 0.9), spot(0.85, 0.9), spot(0.851, 0), spot(0.95, 0), spot(0.951, 0.2), spot(1, 0.2)];
      for (const id of rest) tracks[id] = [];
      ws.send(JSON.stringify(m));
    });
  });
}

/** Remembers what a phone does with sound: which frames reach it, how loud it plays them, and whether its microphone is on. */
export async function ears(page) {
  const got = [];
  page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => void got.push(payload)));
  await page.addInitScript(() => {
    window.tracks = [];
    const media = navigator.mediaDevices;
    const open = media.getUserMedia.bind(media);
    media.getUserMedia = async (wanted) => {
      const stream = await open(wanted);
      window.tracks.push(...stream.getTracks());
      return stream;
    };
    window.loudest = window.heard = 0;
    const { start } = AudioBufferSourceNode.prototype;
    AudioBufferSourceNode.prototype.start = function (...when) {
      // Frames of speech, and not the clicks around them.
      if (this.context.state === 'running' && this.buffer.duration > 0.15) {
        const samples = this.buffer.getChannelData(0);
        const loud = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
        window.loudest = Math.max(window.loudest, loud);
        if (loud > 0.01) window.heard++;
      }
      return start.apply(this, when);
    };
  });
  return Object.assign(page, {
    /** Frames of somebody's voice since the last time this was asked. */
    voices: () => got.splice(0).filter((m) => typeof m !== 'string').length,
    /** Not just that a voice came, but that it was played, and was more than silence. Long enough for a word. */
    hears: async () => {
      await page.evaluate(() => void (window.heard = 0));
      await page.waitForFunction(() => window.heard >= 3);
    },
    quiet: () => page.waitForFunction(() => !document.querySelector('.on-air')),
    micOn: () => page.evaluate(() => window.tracks.some((t) => t.readyState === 'live')),
    /** Puts a finger on a talk button and leaves it there. */
    talk: async (label, heard) => {
      await page.getByRole('button', { name: label }).hover();
      await page.mouse.down();
      await page.getByRole('button', { name: heard, pressed: true }).waitFor();
    },
  });
}

/** A line as poor as in the woods, between one phone and the server. What is under way when it dies gets there once it is back. */
export async function poorLine() {
  const line = { url: '', delay: 0, dead: false, onlyLetters: false };
  const gate = createTcp((phone) => {
    const site = connect({ port: PORT, host: 'localhost' });
    let open = false;
    const pass = (from, to) => {
      let last = Promise.resolve();
      const after = (then) => {
        const at = Date.now() + line.delay;
        last = last.then(async () => {
          while (line.dead || (open && line.onlyLetters) || Date.now() < at) await new Promise((done) => setTimeout(done, 20));
          if (!to.destroyed) then();
        });
      };
      from.on('data', (part) => {
        // A line that stays open, and no request with one answer.
        if (from === phone && /^upgrade: websocket/im.test(part.toString('latin1'))) open = true;
        after(() => to.write(part));
      });
      from.on('end', () => after(() => to.end()));
      from.on('error', () => to.destroy());
    };
    pass(phone, site);
    pass(site, phone);
  });
  await new Promise((done) => gate.listen(0, 'localhost', done));
  gate.unref();
  line.url = `http://localhost:${gate.address().port}`;
  return line;
}

/** Everything that was started here. */
export async function close() {
  await browser.close();
  out.close();
  for (const { pid } of servers) process.kill(-pid, 'SIGKILL');
}
