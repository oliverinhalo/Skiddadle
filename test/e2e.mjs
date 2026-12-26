// Plays whole games in real browsers against the built site. Run `npm run build` first, then `npm run e2e`.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PORT = 8792;
const SITE = `http://localhost:${PORT}`;
const SHOTS = 'test-results';
const MID = { latitude: 51.5073, longitude: -0.1657 };
const metres = (east, north) => ({
  latitude: MID.latitude + north / 111_195,
  longitude: MID.longitude + east / (111_195 * Math.cos((MID.latitude * Math.PI) / 180)),
  accuracy: 6,
});

mkdirSync(SHOTS, { recursive: true });
const server = spawn(
  process.execPath,
  ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', String(PORT), '--inspector-port', '0',
    '--persist-to', mkdtempSync(join(tmpdir(), 'skiddadle-')), '--show-interactive-dev-session=false'],
  { stdio: 'ignore', detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } },
);
const proxy = process.env.HTTPS_PROXY && { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' };
const browser = await chromium.launch({
  ...(proxy ? { proxy } : {}),
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
});
const pages = [];
const broken = [];

async function phone(name, { at = metres(0, 0), ...options } = {}) {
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
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => broken.push(`${name}: ${e.message}`));
  pages.push([name, page]);
  return Object.assign(page, {
    stand: (east, north) => context.setGeolocation(metres(east, north)),
    press: (label, options) => page.getByRole('button', { name: label, ...options }).click(),
  });
}

/** Three phones: draw a zone, join by link and by code, call, tag, give up, replay, go again. */
async function friends() {
  const ada = await phone('ada');
  await ada.goto(SITE);
  await ada.press('Start a game');
  await ada.getByLabel('Your name').fill('Ada');
  await ada.press('Make the game');
  await ada.locator('.big-code').waitFor();
  const code = new URL(ada.url()).pathname.slice(1);

  await ada.locator('.zone-card').click();
  await ada.getByLabel('Find a place').fill('hyde park');
  await ada.press('Search', { exact: true });
  await ada.getByRole('button', { name: /^Hyde Park/ }).click();
  await ada.press('Use this zone');
  await ada.getByText(/^Zone set/).waitFor();

  const bob = await phone('bob', { at: metres(60, 60), colorScheme: 'dark' });
  await bob.goto(`${SITE}/${code}`);
  await bob.getByLabel('Your name').fill('Bob');
  await bob.press('Join game');
  await bob.locator('.waiting-line').waitFor();

  const cat = await phone('cat', { at: metres(-60, 40) });
  await cat.goto(SITE);
  await cat.press('Join with a code');
  await cat.getByLabel('Game code').fill(code.toLowerCase());
  await cat.getByLabel('Your name').fill('Cat');
  await cat.press('Join', { exact: true });
  await cat.locator('.waiting-line').waitFor();

  await ada.getByRole('button', { name: /^Ada plays/ }).click();
  await ada.getByRole('button', { name: /^Blitz/ }).click();
  await ada.getByRole('button', { name: /More rules/ }).click();
  for (let i = 0; i < 3; i++) await ada.press('Less: Head start for runners');
  for (let i = 0; i < 3; i++) await ada.press('Less: Ping runners every');
  await ada.getByRole('switch', { name: /Caught runners become hunters/ }).click();
  await ada.press('Start the game');

  await ada.locator('.side-chip.side-hunter').waitFor();
  await bob.locator('.side-chip.side-runner').waitFor();
  await bob.locator('.reveal').waitFor({ state: 'detached' });
  await bob.press('Call to your team');
  await bob.press('Hunter near me');
  await cat.getByText('Bob: Hunter near me').waitFor();
  assert.equal(await ada.getByText('Bob: Hunter near me').count(), 0, 'the hunter heard a runner call');

  // Hunters know nothing until the ping, then get both runners.
  assert.equal(await ada.locator('.pip-runner, .pip-ping').count(), 0, 'the hunter saw a runner before any ping');
  await ada.locator('.targets li').nth(1).waitFor({ timeout: 30_000 });
  assert.equal(await ada.locator('.pip-runner').count(), 0, 'the hunter saw a runner live');
  await bob.locator('.pip-hunter b').first().waitFor();

  await bob.stand(5000, 0);
  await bob.getByText('Get back in the zone').waitFor();
  await bob.stand(60, 60);
  await bob.getByText('Get back in the zone').waitFor({ state: 'detached' });

  await bob.press('Caught?');
  const tag = await bob.locator('.tag-code').textContent();
  await ada.press('Catch a runner');
  for (const digit of tag) await ada.locator('.keypad').getByRole('button', { name: digit, exact: true }).click();
  await bob.getByText(/You are out of this one/).waitFor();

  // Losing the page mid-game puts you straight back in, from the link or from the home page.
  await cat.reload();
  await cat.locator('.side-chip.side-runner').waitFor();
  await cat.goto(SITE);
  await cat.press(`Back to game ${code}`);
  await cat.locator('.side-chip.side-runner').waitFor();
  await cat.press('Caught?');
  await cat.getByRole('button', { name: /Or hold/ }).hover();
  await cat.mouse.down();
  await cat.waitForTimeout(1200);
  await cat.mouse.up();

  for (const p of [ada, bob, cat]) await p.getByRole('heading', { name: 'Hunters win' }).waitFor();
  await ada.locator('.pip-hunter b').first().waitFor();
  await ada.press('Share the result');
  const poster = ada.getByAltText(/^Poster/);
  await poster.waitFor();
  assert.deepEqual(await poster.evaluate((img) => img.decode().then(() => [img.naturalWidth, img.naturalHeight])), [1080, 1350]);
  await ada.screenshot({ path: `${SHOTS}/poster.png` });
  await ada.press('Close');
  await ada.press('Play again');
  await bob.locator('.waiting-line').waitFor();
}

/** One phone against bots, until the first supply drop has landed. */
async function practice() {
  const solo = await phone('solo', { colorScheme: 'dark' });
  await solo.goto(SITE);
  await solo.press('Play against bots');
  await solo.getByText(/^Zone set/).waitFor();
  await solo.getByRole('button', { name: /plays as Random/ }).first().click();
  await solo.press('Start the game');
  await solo.locator('.side-chip.side-hunter').waitFor();
  await solo.locator('.targets li').first().waitFor({ timeout: 50_000 });
  await solo.press('Menu');
  await solo.press('End game');
  await solo.press('End it for everyone');
  await solo.getByRole('heading', { name: 'Runners win' }).waitFor();
}

/** The smallest phone we support, and a laptop: nothing may spill sideways. */
async function layouts() {
  for (const viewport of [{ width: 320, height: 568 }, { width: 1280, height: 800 }]) {
    const page = await phone(`layout-${viewport.width}`, { viewport, isMobile: false });
    const fits = async (where) => {
      const spill = await page.evaluate(() => {
        const wide = [...document.querySelectorAll('button, input, h1, h2, p, output')].filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width && !e.closest('.targets, .map, .wordmark') && (r.left < -1 || r.right > innerWidth + 1);
        });
        return wide.map((e) => e.className || e.textContent);
      });
      assert.deepEqual(spill, [], `${where} spills at ${viewport.width}px`);
    };
    await page.goto(SITE);
    await fits('home');
    await page.screenshot({ path: `${SHOTS}/home-${viewport.width}.png` });
    await page.press('Play against bots');
    await page.getByText(/^Zone set/).waitFor();
    await page.getByRole('button', { name: /More rules/ }).click();
    await fits('lobby');
    await page.locator('.zone-card').click();
    await page.getByText('Use this zone').waitFor();
    await fits('zone editor');
    await page.screenshot({ path: `${SHOTS}/editor-${viewport.width}.png` });
    await page.press('Cancel');
    await page.press('Start the game');
    await page.locator('.side-chip').waitFor();
    await page.locator('.reveal').waitFor({ state: 'detached' });
    await fits('game');
    await page.screenshot({ path: `${SHOTS}/game-${viewport.width}.png` });
  }
}

/** An open page moves to a new version by itself, but never in the middle of a game. */
async function updates() {
  const page = await phone('updates');
  await page.clock.install();
  let loads = 0;
  page.on('load', () => loads++);
  await page.goto(SITE);
  await page.route('**/version.json', (route) => route.fulfill({ json: { build: 'newer' } }));

  await page.press('Play against bots');
  await page.getByText(/^Zone set/).waitFor();
  await page.press('Start the game');
  await page.locator('.side-chip').waitFor();
  await page.clock.fastForward('06:00');
  await page.waitForTimeout(1500);
  assert.equal(loads, 1, 'the page reloaded during a game');

  await page.press('Menu');
  await page.press('Leave game');
  await page.press('Yes, leave');
  await page.getByRole('button', { name: 'Start a game' }).waitFor();
  await page.clock.fastForward('00:30');
  await page.waitForTimeout(1500);
  assert.equal(loads, 2, 'the page did not move to the new version');
}

let failed = false;
try {
  for (let i = 0; ; i++) {
    if (await fetch(`${SITE}/api/where`).then((r) => r.ok, () => false)) break;
    if (i > 150) throw new Error('The server did not start.');
    await new Promise((done) => setTimeout(done, 200));
  }
  // The app trusts join links only if this file is served as it is.
  const links = await (await fetch(`${SITE}/.well-known/assetlinks.json`)).json();
  assert.equal(links[0].target.package_name, 'app.skiddadle');
  const page = await fetch(`${SITE}/BCDFG`);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  // Chat apps show these beside a shared link.
  const html = await page.text();
  assert.match(html, /og:title" content="Join game BCDFG on Skiddadle"/);
  assert.ok(html.includes(`${SITE}/preview.png`), 'the preview picture needs a whole address');
  assert.equal((await fetch(`${SITE}/preview.png`)).headers.get('content-type'), 'image/png');
  const runs = { friends, practice, layouts, updates };
  const only = process.argv[2];
  await Promise.all(Object.entries(runs).filter(([name]) => !only || name === only).map(async ([name, run]) => {
    const from = Date.now();
    try {
      await run();
      console.log(`ok   ${name} (${Math.round((Date.now() - from) / 1000)} s)`);
    } catch (e) {
      failed = true;
      console.error(`FAIL ${name}\n${e.stack}`);
    }
  }));
  if (broken.length) {
    failed = true;
    console.error(`Errors on the page:\n${broken.join('\n')}`);
  }
  if (failed) for (const [name, page] of pages) await page.screenshot({ path: `${SHOTS}/${name}.png` }).catch(() => {});
} finally {
  await browser.close();
  process.kill(-server.pid, 'SIGKILL');
}
process.exit(failed ? 1 : 0);
