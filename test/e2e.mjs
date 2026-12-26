// Plays whole games in real browsers against the built site. Run `npm run build` first, then `npm run e2e`.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PORT = Number(process.env.PORT ?? 8792);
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
  // The microphone is a stand-in that beeps.
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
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
  // Remembers every buzz, since there is no phone here to feel one.
  await context.addInitScript(() => {
    window.buzzes = [];
    navigator.vibrate = (pattern) => !!window.buzzes.push([pattern].flat().join());
    // And everything said out loud.
    window.said = [];
    speechSynthesis.speak = (line) => void window.said.push(line.text);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => broken.push(`${name}: ${e.message}`));
  pages.push([name, page]);
  return Object.assign(page, {
    stand: (east, north) => context.setGeolocation(metres(east, north)),
    felt: (pattern) => page.waitForFunction((p) => window.buzzes.includes(p), pattern),
    heard: (words) => page.waitForFunction((w) => window.said.some((line) => new RegExp(w).test(line)), words.source, { timeout: 25_000 }),
    forget: () => page.evaluate(() => void (window.buzzes = [])),
    hold: async (name) => {
      await page.getByRole('button', { name }).hover();
      await page.mouse.down();
      await page.waitForTimeout(1200);
      await page.mouse.up();
    },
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
  // Drawing the code to scan takes a download of its own.
  await ada.locator('.big-code').click();
  await ada.locator('.qr path[d^="M"]').waitFor();
  await ada.screenshot({ path: `${SHOTS}/qr.png` });
  await ada.press('Close');

  await ada.press('Draw the zone');
  await ada.getByLabel('Find a place').fill('hyde park');
  await ada.press('Search', { exact: true });
  await ada.getByRole('button', { name: /^Hyde Park/ }).click();
  assert.equal(await ada.evaluate(() => document.activeElement.textContent), 'Search', 'the keyboard lost its place after a search');
  await ada.press('Use this zone');
  await ada.getByText(/^Zone set/).waitFor();

  const bob = await phone('bob', { at: metres(60, 60), colorScheme: 'dark' });
  await bob.goto(`${SITE}/${code}`);
  await bob.getByLabel('Your name').fill('Bob');
  await bob.press('Join game');
  await bob.locator('.waiting-line').waitFor();

  const cat = await phone('cat', { at: metres(-60, 40) });
  await cat.goto(SITE);
  await cat.press('Join a game');
  await cat.getByLabel('Game code').fill(code.toLowerCase());
  await cat.getByLabel('Your name').fill('Cat');
  await cat.press('Join', { exact: true });
  await cat.locator('.waiting-line').waitFor();

  await ada.getByRole('button', { name: /^Ada plays/ }).click();
  await ada.getByRole('button', { name: /^Blitz/ }).click();
  await ada.getByRole('button', { name: /More rules/ }).click();
  // Taps that come faster than any server can answer all count.
  const tapped = (label) => ada.evaluate(async (label) => {
    const button = document.querySelector(`[aria-label="${label}"]`);
    for (let i = 0; i < 3; i++) {
      button.click();
      await null;
    }
    return button.parentElement.querySelector('output').textContent;
  }, label);
  assert.equal(await tapped('More: Game length'), '30 min', 'quick taps were lost');
  assert.equal(await tapped('Less: Game length'), '10 min', 'quick taps were lost');
  for (let i = 0; i < 3; i++) await ada.press('Less: Head start for runners');
  for (let i = 0; i < 3; i++) await ada.press('Less: Ping runners every');
  await ada.getByRole('switch', { name: /Caught runners become hunters/ }).click();
  await ada.press('Start the game');

  await ada.locator('.side-chip.side-hunter').waitFor();
  await bob.locator('.side-chip.side-runner').waitFor();
  await bob.locator('.reveal').waitFor({ state: 'detached' });
  await bob.press('Messages');
  await bob.press('Hunter near me');
  await cat.getByText('Bob: Hunter near me').waitFor();
  assert.equal(await ada.getByText('Bob: Hunter near me').count(), 0, 'the hunter heard a runner call');

  // Hunters know nothing until the ping, then get both runners.
  assert.equal(await ada.locator('.pip-runner, .pip-ping').count(), 0, 'the hunter saw a runner before any ping');
  await ada.locator('.targets li').nth(1).waitFor({ timeout: 30_000 });
  assert.equal(await ada.locator('.pip-runner').count(), 0, 'the hunter saw a runner live');
  await bob.locator('.pip-hunter b').first().waitFor();

  // Bob marks a spot from the menu and Cat by holding the map. Only runners see either.
  await bob.press('Messages');
  await bob.press('Mark a spot');
  await bob.locator('.map').click({ position: { x: 150, y: 420 } });
  await cat.getByRole('button', { name: /^Bob\u2019s mark/ }).waitFor();
  await cat.screenshot({ path: `${SHOTS}/mark.png` });
  await cat.mouse.move(120, 400);
  await cat.mouse.down();
  await cat.waitForTimeout(800);
  await cat.mouse.up();
  await bob.getByRole('button', { name: /^Cat\u2019s mark/ }).waitFor();
  assert.equal(await ada.locator('.pip-mark, .mark-line').count(), 0, 'the hunter saw a runner\u2019s mark');

  // One buzz with a hunter near, two when close, three when right there, and one more to say they are gone.
  await bob.felt('240');
  for (const page of [ada, bob]) {
    assert.deepEqual(await page.evaluate(() => window.said), [], 'a phone spoke before anyone asked it to');
    await page.press('Menu');
    await page.press('Voice off');
    await page.heard(/^Voice on$/);
    await page.press('Close');
  }
  await ada.heard(/^(Bob|Cat), \d+ metres, .*(Bob|Cat), \d+ metres/);
  await bob.press('Pocket screen');
  await bob.locator('.pocket').getByText('Hunter', { exact: false }).last().waitFor();
  await bob.forget();
  await bob.stand(35, 35);
  await bob.felt('150,100,150');
  await bob.stand(15, 15);
  await bob.felt('100,60,100,60,180');
  await bob.heard(/^Hunter, (\d+ metres, \w+|right next to you)/);
  assert.equal(await bob.evaluate(() => window.buzzes.filter((b) => b === '150,100,150').length), 1, 'the same warning came twice');
  await bob.screenshot({ path: `${SHOTS}/pocket.png` });
  await bob.stand(5000, 0);
  await bob.felt('25');
  await bob.locator('.pocket').getByText('Get back in the zone').waitFor();
  await bob.heard(/^Outside the zone. Go \w+/);
  await bob.hold('Hold to open');
  await bob.locator('.pocket').waitFor({ state: 'detached' });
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
  await bob.getByRole('button', { name: /^First caught, .*Bob/ }).click();
  await bob.waitForTimeout(900);
  await bob.screenshot({ path: `${SHOTS}/moments.png` });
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

/** Two phones, two rounds: stop for someone who needs help, keep score, and set up the same game again. */
async function rounds() {
  const ada = await phone('rounds-ada');
  await ada.goto(SITE);
  await ada.press('Start a game');
  await ada.getByLabel('Your name').fill('Ada');
  await ada.press('Make the game');
  await ada.locator('.big-code').waitFor();
  const code = new URL(ada.url()).pathname.slice(1);
  const bob = await phone('rounds-bob', { at: metres(90, 40), colorScheme: 'dark' });
  await bob.goto(`${SITE}/${code}`);
  await bob.getByLabel('Your name').fill('Bob');
  await bob.press('Join game');
  await bob.locator('.waiting-line').waitFor();

  await ada.press('Draw the zone');
  await ada.press('Use this zone');
  await ada.getByText(/^Zone set/).waitFor();
  await ada.getByRole('button', { name: /^Ada plays/ }).click();
  await ada.press('Start the game');
  await ada.locator('.reveal').waitFor();
  await bob.locator('.reveal').waitFor({ state: 'detached' });

  await bob.press('Menu');
  await bob.getByRole('button', { name: 'Hold if you need help' }).hover();
  await bob.mouse.down();
  await bob.getByText('Everyone can see you').waitFor();
  await bob.mouse.up();
  await ada.getByRole('button', { name: /^Bob needs help .* away$/ }).waitFor();
  await ada.locator('.pip-runner.exposed b').waitFor();
  const stopped = await ada.locator('.clock b').textContent();
  await ada.waitForTimeout(2200);
  assert.equal(await ada.locator('.clock b').textContent(), stopped, 'the clock ran during a pause');
  await ada.screenshot({ path: `${SHOTS}/help-host.png` });
  await bob.screenshot({ path: `${SHOTS}/help-runner.png` });
  await bob.press('I am OK now');
  await bob.getByText('Ada will start the clock again', { exact: false }).waitFor();
  await ada.screenshot({ path: `${SHOTS}/paused.png` });
  await ada.press('Carry on');
  await bob.locator('.paused').waitFor({ state: 'detached' });
  await ada.locator('.pip-runner').first().waitFor({ state: 'detached' });

  // A record from an older version, with a part of it broken. It is put in now because a best is told only once.
  const remembered = (free) => bob.evaluate((free) => localStorage.setItem('skiddadle.record', JSON.stringify({ games: 3, far: 'broken', free })), free);
  await remembered(1);
  for (let round = 1; round <= 2; round++) {
    await ada.press('Menu');
    await ada.press('End game');
    await ada.press('End it for everyone');
    await ada.getByRole('heading', { name: 'Runners win' }).waitFor();
    if (round === 2) break;
    await bob.getByText('Your longest time free yet').waitFor();
    assert.equal(await ada.locator('.best').count(), 0, 'a first game was called a best');
    await remembered(3600_000);
    await ada.press('Play again');
    await bob.getByText(/3 points/).waitFor();
    await ada.press('Start the game');
    await ada.locator('.side-chip').waitFor();
    await ada.locator('.reveal').waitFor({ state: 'detached' });
  }
  await bob.getByRole('heading', { name: 'After 2 rounds' }).waitFor();
  assert.deepEqual(await bob.locator('.table li').allTextContents(), ['1Bob6', '2Ada0']);
  await bob.waitForTimeout(600);
  await bob.screenshot({ path: `${SHOTS}/rounds.png` });
  // The second round ran for less time than the best Bob's phone knew of, and the first for more.
  assert.equal(await bob.locator('.best').count(), 0, 'something was called a best that was not');

  // Both rounds count, and seeing the results again does not count one twice.
  await ada.reload();
  await ada.getByRole('heading', { name: 'After 2 rounds' }).waitFor();
  await ada.press('Leave');
  await ada.press('Your record: 2 games');
  assert.deepEqual(await ada.locator('.record div').allTextContents(), ['Games2']);
  await ada.screenshot({ path: `${SHOTS}/record.png` });
  await ada.press('Clear your record');
  await ada.press('Keep it');
  await ada.press('Clear your record');
  await ada.press('Yes, clear it');
  await ada.locator('.record').waitFor({ state: 'detached' });
  assert.equal(await ada.getByRole('button', { name: /^Your record/ }).count(), 0, 'the record was not cleared');
  await ada.press('Start a game');
  await ada.locator('.big-code').waitFor();
  await ada.getByRole('button', { name: /^Same as last time/ }).waitFor();
  await ada.screenshot({ path: `${SHOTS}/last-time.png` });
  await ada.press(/^Same as last time/);
  await ada.getByText(/^Zone set/).waitFor();

  // Its zone is also in the list for drawing one, where it can be given a name that both then use.
  await ada.press('Leave game');
  await ada.locator('.sheet').getByRole('button', { name: 'Leave game' }).click();
  await ada.press('Start a game');
  await ada.locator('.big-code').waitFor();
  await ada.press('Draw the zone');
  await ada.press('Your zones');
  assert.equal(await ada.locator('.your-zones li').count(), 1, 'a zone played three times is listed once');
  await ada.press(/^600 m circle/);
  await ada.locator('.your-zones').waitFor({ state: 'detached' });
  await ada.press('Your zones');
  await ada.press('Rename or remove 600 m circle');
  await ada.getByLabel('Name', { exact: true }).fill('By the lake');
  await ada.screenshot({ path: `${SHOTS}/zone-name.png` });
  await ada.press('Save the name');
  await ada.getByRole('button', { name: /^By the lake 600 m wide, right here/ }).waitFor();
  await ada.screenshot({ path: `${SHOTS}/zones.png` });
  // Back closes the list, and only then the drawing.
  await ada.goBack();
  await ada.locator('.your-zones').waitFor({ state: 'detached' });
  await ada.getByText('Use this zone').waitFor();
  await ada.goBack();
  await ada.getByRole('button', { name: /^Same as last time By the lake, / }).waitFor();
  await ada.press('Draw the zone');
  await ada.locator('.slider input').fill('900');
  await ada.press('Your zones');
  await ada.press(/^By the lake/);
  await ada.press('Use this zone');
  await ada.getByText('Zone set, 600 m wide').waitFor();
}

/** Two phones: a hunter with only a compass to go by, and a runner who has two objectives to reach. */
async function compass() {
  const sensors = ['geolocation', 'accelerometer', 'gyroscope', 'magnetometer'];
  const ada = await phone('compass-ada', { permissions: sensors });
  const bob = await phone('compass-bob', { at: metres(0, 200), colorScheme: 'dark', permissions: sensors });
  // There is no compass here to turn, so say what one would.
  for (const page of [ada, bob]) {
    page.face = (way) => page.evaluate((alpha) => {
      clearInterval(window.turning);
      window.turning = setInterval(() => window.dispatchEvent(
        new DeviceOrientationEvent('deviceorientationabsolute', { alpha, beta: 40, gamma: 0, absolute: true })), 20);
    }, 360 - way);
  }
  // Where the objectives are, as the runner's phone is told.
  let open = [];
  bob.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
    const m = payload !== 'pong' && JSON.parse(payload);
    if (m.t === 'state') open = m.game.objectives?.open ?? [];
  }));

  await ada.goto(SITE);
  await ada.press('Start a game');
  await ada.getByLabel('Your name').fill('Ada');
  await ada.press('Make the game');
  await ada.locator('.big-code').waitFor();
  const code = new URL(ada.url()).pathname.slice(1);
  await bob.goto(`${SITE}/${code}`);
  await bob.getByLabel('Your name').fill('Bob');
  await bob.press('Join game');
  await bob.locator('.waiting-line').waitFor();
  await ada.press('Draw the zone');
  await ada.press('Use this zone');
  await ada.getByText(/^Zone set/).waitFor();
  await ada.getByRole('button', { name: /^Ada plays/ }).click();
  await ada.getByRole('button', { name: /^Blitz/ }).click();
  await ada.press(/^Objectives/);
  for (let i = 0; i < 3; i++) await ada.press('Less: How many objectives');
  await ada.press(/^Compass only/);
  await ada.getByRole('button', { name: /More rules/ }).click();
  for (let i = 0; i < 3; i++) await ada.press('Less: Head start for runners');
  for (let i = 0; i < 3; i++) await ada.press('Less: Ping runners every');
  await bob.getByText('Runners must reach all 2 objectives').waitFor();
  await ada.locator('.modes').scrollIntoViewIfNeeded();
  await ada.screenshot({ path: `${SHOTS}/modes.png` });
  await bob.getByText(/^Compass only\./).waitFor();
  await ada.press('Start the game');
  await bob.locator('.reveal').getByText('Reach all 2 objectives').waitFor();
  await bob.locator('.reveal').waitFor({ state: 'detached' });

  // The hunter gets a direction at the ping, on a compass that comes up by itself, and no spot on the map.
  await ada.face(90);
  await ada.locator('.needle-lead').waitFor({ timeout: 30_000 });
  await ada.locator('.reading').getByText('200 m').waitFor();
  await ada.getByText('You are facing east').waitFor();
  assert.ok(await ada.locator('.talk-row').isVisible(), 'talking has to work with the compass open');
  await ada.locator('.reading').getByText('to your left').waitFor();
  await ada.face(0);
  await ada.locator('.reading').getByText('ahead', { exact: true }).waitFor();
  await ada.locator('.dial.lined').waitFor();
  await ada.waitForTimeout(500);
  await ada.screenshot({ path: `${SHOTS}/compass-only.png` });
  // The smallest phone, with the most buttons there can be: a host with objectives.
  const clear = async (where) => {
    const box = (what) => ada.locator(what).evaluate((e) => e.getBoundingClientRect().toJSON());
    const [tools, score, panel] = [await box('.map-tools'), await box('.score'), await box('.panel')];
    assert.ok(tools.top >= score.bottom && tools.bottom <= panel.top + 1 && tools.left >= 0, `the buttons do not fit on ${where}`);
  };
  await ada.setViewportSize({ width: 320, height: 568 });
  await ada.waitForTimeout(500);
  await clear('the compass');
  const dial = await ada.locator('.dial').boundingBox();
  assert.ok(dial.width > 180, `the dial is only ${dial.width}px wide`);
  await ada.screenshot({ path: `${SHOTS}/compass-320.png` });
  // Back leaves the compass and not the game.
  await ada.goBack();
  await ada.locator('.compass').waitFor({ state: 'detached' });
  await ada.locator('.pip-control b').nth(1).waitFor();
  await ada.waitForTimeout(500);
  await clear('the map');
  await ada.screenshot({ path: `${SHOTS}/map-320.png` });
  await ada.getByText('A new direction is in').waitFor();
  await ada.setViewportSize({ width: 390, height: 844 });
  assert.equal(await ada.locator('.pip-runner, .pip-ping').count(), 0, 'a compass-only hunter was shown a spot');
  assert.equal(await ada.locator('.pip', { hasText: 'talking' }).count(), 0, 'talking gave a runner away');

  // The map turns with the runner, so the way they face stays at the top.
  await bob.press('Follow me');
  await bob.press('Turn the map with me');
  await bob.face(120);
  await bob.waitForFunction(() => Math.abs(parseFloat(document.querySelector('.pip-me.moving')?.style.getPropertyValue('--heading') ?? '99')) < 2);

  for (const left of [1, 0]) {
    const spot = open[0];
    await bob.context().setGeolocation({ latitude: spot.lat, longitude: spot.lng, accuracy: 6 });
    await bob.getByText('Stay here').waitFor();
    if (!left) break;
    await bob.waitForTimeout(6000);
    await bob.screenshot({ path: `${SHOTS}/objective.png` });
    await bob.getByText('You took an objective. 1 to go.').waitFor({ timeout: 25_000 });
    await ada.getByText('The runners took an objective. 1 to go.').waitFor();
    await bob.getByText('1 of 2 taken').waitFor();
  }
  await bob.getByRole('heading', { name: 'Runners win' }).waitFor({ timeout: 30_000 });
  await ada.getByText(/^All 2 objectives taken in \d+:\d\d$/).waitFor();
  await bob.getByText('Got away').waitFor();
  await bob.waitForTimeout(800);
  await bob.screenshot({ path: `${SHOTS}/objectives-won.png` });
}

/** Three phones: a runner is caught, and a friend sets them free with the hunter standing right there. */
async function rescue() {
  const ada = await phone('rescue-ada');
  const bob = await phone('rescue-bob', { at: metres(150, 0), colorScheme: 'dark' });
  const cat = await phone('rescue-cat', { at: metres(-250, 0) });
  // Everything the hunter's phone is told, whether or not it shows it.
  const told = [];
  ada.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => typeof payload === 'string' && payload !== 'pong' && told.push(JSON.parse(payload))));

  await ada.goto(SITE);
  await ada.press('Start a game');
  await ada.getByLabel('Your name').fill('Ada');
  await ada.press('Make the game');
  await ada.locator('.big-code').waitFor();
  const code = new URL(ada.url()).pathname.slice(1);
  for (const [page, name] of [[bob, 'Bob'], [cat, 'Cat']]) {
    await page.goto(`${SITE}/${code}`);
    await page.getByLabel('Your name').fill(name);
    await page.press('Join game');
    await page.locator('.waiting-line').waitFor();
  }
  await ada.press('Draw the zone');
  await ada.press('Use this zone');
  await ada.getByText(/^Zone set/).waitFor();
  await ada.getByRole('button', { name: /^Ada plays/ }).click();
  await ada.getByRole('button', { name: /^Blitz/ }).click();
  await ada.getByRole('button', { name: /More rules/ }).click();
  for (let i = 0; i < 3; i++) await ada.press('Less: Head start for runners');
  // It makes no sense where caught runners change sides, so each of the two turns the other off.
  const free = ada.getByRole('button', { name: /^Rescue/ }), join = ada.getByRole('switch', { name: /^Caught runners become hunters/ });
  const both = async () => [await free.getAttribute('aria-pressed') === 'true', await join.isChecked()];
  assert.deepEqual(await both(), [false, true]);
  await free.click();
  assert.deepEqual(await both(), [true, false]);
  await free.click();
  assert.deepEqual(await both(), [false, true]);
  await free.click();
  await join.click();
  assert.deepEqual(await both(), [false, true]);
  await free.click();
  await bob.getByText(/^Caught runners wait where they are/).waitFor();
  await ada.press('Start the game');
  await bob.locator('.reveal').waitFor();
  await bob.locator('.reveal').waitFor({ state: 'detached' });
  await bob.press('Menu');
  await bob.press('Voice off');
  await bob.press('Close');

  const showTag = async () => {
    await bob.press('Caught?');
    return bob.locator('.tag-code').textContent();
  };
  const type = async (tag) => {
    for (const digit of tag) await ada.locator('.keypad').getByRole('button', { name: digit, exact: true }).click();
  };
  await ada.stand(150, 5);
  const tag = await showTag();
  await ada.press('Catch a runner');
  await type(tag);

  // Bob is told to stay put, and nothing about where Cat is.
  await bob.getByRole('heading', { name: 'Stay where you are' }).waitFor();
  await bob.getByText('Nobody is with you yet').waitFor();
  await bob.getByText('1 runner is still free.').waitFor();
  assert.equal(await bob.locator('.pip-runner').count(), 0, 'a caught runner was shown a free one');
  await bob.screenshot({ path: `${SHOTS}/caught.png` });
  await bob.press('Messages');
  await bob.press('Hunter near me');
  await cat.getByText('Bob: Hunter near me').waitFor();
  assert.equal(await ada.getByText('Bob: Hunter near me').count(), 0, 'the hunter heard a caught runner');

  await cat.getByRole('button', { name: /^B Set Bob free/ }).waitFor();
  await cat.locator('.pip-waiting b').waitFor();
  await ada.locator('.pip-waiting b').waitFor();
  await cat.press('Compass');
  await cat.locator('.reading').getByText('Bob').waitFor();
  await cat.press('Back to the map');

  // Cat comes to help. Only the two of them can tell.
  await bob.forget();
  await bob.evaluate(() => void (window.said = []));
  const from = told.length;
  await cat.stand(150, -6);
  await cat.getByText('Stay close').waitFor();
  await bob.locator('.caught-how').getByText(/^\d seconds? to go$/).waitFor();
  await cat.waitForTimeout(3000);
  await cat.screenshot({ path: `${SHOTS}/rescuing.png` });
  await bob.screenshot({ path: `${SHOTS}/being-freed.png` });
  assert.equal(await ada.locator('.pip-waiting').evaluate((e) => Number(e.style.getPropertyValue('--held'))), 0, 'the hunter saw a rescue under way');
  assert.deepEqual(await bob.evaluate(() => window.said), [], 'the phone beside the hunter spoke up');
  assert.equal(await bob.evaluate(() => window.buzzes.filter((b) => b === '60').length), 1, 'one short buzz and no more');

  await bob.getByRole('heading', { name: 'You are free. Go!' }).waitFor();
  await ada.getByText('Bob was set free').waitFor();
  await cat.getByText('You set Bob free').waitFor();
  const during = told.slice(from, told.findIndex((m, i) => i >= from && JSON.stringify(m).includes('"freed"')));
  // Usually there is nothing at all, so make sure that this would have seen it.
  assert.ok(told.slice(0, from).some((m) => m.game?.waiting.length), 'nothing was recorded, so this proves nothing');
  for (const m of during) {
    assert.ok(!JSON.stringify(m).includes('freeing'), 'the hunter was told of a rescue');
    assert.ok((m.game?.waiting ?? []).every((w) => w.held === 0), 'the hunter was told how a rescue was going');
  }

  // A new code, and it does not work for a while.
  const again = await bob.locator('.free-code').textContent();
  assert.match(again, /^\d{4}$/);
  assert.notEqual(again, tag, 'the old code still works');
  await bob.screenshot({ path: `${SHOTS}/freed.png` });
  assert.equal(await bob.locator('.reveal').count(), 0, 'told they are a runner all over again');
  await ada.press('Catch a runner');
  await type(again);
  await ada.locator('.problem').getByText(/^Bob was only just set free\. Wait \d+ seconds?\.$/).waitFor();
  assert.equal(await ada.locator('.toast', { hasText: 'only just set free' }).count(), 0, 'the same problem was told twice');
  await ada.press('Close');
  // The map comes back by itself, because by then the hunters matter more. The code is still there.
  await bob.locator('.free-screen').waitFor({ state: 'detached', timeout: 6000 });
  await bob.locator('.free-band').getByText(again).waitFor();
  await bob.locator('.map-tools').getByRole('button', { name: 'Follow me' }).waitFor();
  await bob.locator('.free-band').waitFor({ state: 'detached', timeout: 25_000 });
  await ada.press('Catch a runner');
  await type(again);
  await bob.getByRole('heading', { name: 'Stay where you are' }).waitFor();
  await ada.press('Menu');
  await ada.press('End game');
  await ada.press('End it for everyone');
  await ada.getByText(/set free once/).waitFor();
  await ada.getByRole('button', { name: /^First caught, .*Bob/ }).waitFor();
  await bob.screenshot({ path: `${SHOTS}/rescue-results.png` });
}

/** A screen that breaks mid-game brings itself back once, then stops and offers a way in. */
async function recovery() {
  const page = await phone('recovery');
  await page.goto(SITE);
  await page.press('Play against bots');
  await page.getByText(/^Zone set/).waitFor();
  await page.press('Start the game');
  await page.locator('.side-chip').waitFor();
  // Every screen formats its clocks with this, so breaking it breaks the screen.
  const sabotage = () => page.evaluate(() => {
    String.prototype.padStart = () => { throw new Error('sabotage'); };
  });
  let loads = 0;
  page.on('load', () => loads++);
  await sabotage();
  await page.waitForEvent('load');
  await page.locator('.side-chip').waitFor();
  assert.equal(loads, 1);
  await sabotage();
  await page.getByRole('heading', { name: 'Something went wrong' }).waitFor();
  await page.screenshot({ path: `${SHOTS}/recovery.png` });
  await page.press('Get back in');
  await page.locator('.side-chip').waitFor();
}

/** One phone against bots, until the first supply drop has landed. */
async function practice() {
  const solo = await phone('solo', { colorScheme: 'dark' });
  await solo.goto(SITE);
  await solo.press('Play against bots');
  await solo.getByText(/^Zone set/).waitFor();
  // Going back closes whatever is on top, then goes up a page. It never drops anyone out by surprise.
  const sheet = (name) => solo.getByRole('heading', { name, exact: true });
  await solo.goBack();
  await sheet('Leave this game?').waitFor();
  await solo.goBack();
  await sheet('Leave this game?').waitFor({ state: 'detached' });
  await solo.locator('.zone-card').click();
  await solo.getByText('Use this zone').waitFor();
  await solo.goBack();
  await solo.getByText(/^Zone set/).waitFor();
  // The last circle is drawn to size, and grows with the rule.
  const wide = async () => Number((await solo.locator('.ghost-tag').textContent()).match(/\d+/)[0]);
  const before = await wide();
  await solo.getByRole('button', { name: /More rules/ }).click();
  await solo.press('More: Final size');
  await solo.waitForFunction((was) => Number(document.querySelector('.ghost-tag')?.textContent.match(/\d+/)[0]) > was, before);
  await solo.getByRole('button', { name: /plays as Random/ }).first().click();
  await solo.press('Start the game');
  await solo.locator('.side-chip.side-hunter').waitFor();
  assert.equal(await solo.locator('.ghost-tag').count(), 0, 'the preview stays out of the game');
  await solo.goBack();
  await sheet('Menu').waitFor();
  await solo.goBack();
  await sheet('Menu').waitFor({ state: 'detached' });
  await solo.locator('.targets li').first().waitFor({ timeout: 50_000 });
  await solo.press('Menu');
  await solo.press('End game');
  await solo.press('End it for everyone');
  await solo.getByRole('heading', { name: 'Runners win' }).waitFor();
  await solo.goBack();
  await sheet('Leave this game?').waitFor();
  await solo.press('Leave game');
  await solo.getByRole('button', { name: 'Play against bots' }).waitFor();
}

/** The smallest phone we support, and a laptop: nothing may spill sideways. */
/** Remembers what a phone does with sound: which frames reach it, how loud it plays them, and whether its microphone is on. */
async function ears(page) {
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
    window.loudest = 0;
    const { start } = AudioBufferSourceNode.prototype;
    AudioBufferSourceNode.prototype.start = function (...when) {
      // Frames of speech, and not the clicks around them.
      if (this.context.state === 'running' && this.buffer.duration > 0.15) {
        const samples = this.buffer.getChannelData(0);
        window.loudest = Math.max(window.loudest, Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length));
      }
      return start.apply(this, when);
    };
  });
  return Object.assign(page, {
    /** Frames of somebody's voice since the last time this was asked. */
    voices: () => got.splice(0).filter((m) => typeof m !== 'string').length,
    /** Not just that a voice came, but that it was played, and was more than silence. */
    hears: async () => {
      await page.evaluate(() => void (window.loudest = 0));
      await page.waitForFunction(() => window.loudest > 0.01);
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

/** A hunter who is the host, two runners, and someone who only has the code: who hears, who reads, and who may talk to everyone. */
async function talk() {
  const ada = await ears(await phone('talk-ada'));
  await ada.goto(SITE);
  await ada.press('Start a game');
  await ada.getByLabel('Your name').fill('Ada');
  await ada.press('Make the game');
  await ada.locator('.big-code').waitFor();
  const code = new URL(ada.url()).pathname.slice(1);
  await ada.press('Draw the zone');
  await ada.press('Use this zone');
  await ada.getByText(/^Zone set/).waitFor();
  const [bob, cat] = await Promise.all([['Bob', metres(60, 60)], ['Cat', metres(-60, 40)]].map(async ([name, at]) => {
    const page = await ears(await phone(`talk-${name.toLowerCase()}`, { at }));
    // From the first screen, so that there is somewhere to go back to.
    await page.goto(SITE);
    await page.press('Join a game');
    await page.getByLabel('Game code').fill(code);
    await page.getByLabel('Your name').fill(name);
    await page.press('Join', { exact: true });
    await page.locator('.waiting-line').waitFor();
    return page;
  }));
  // They try to join in without joining.
  const overheard = [];
  const stranger = new WebSocket(`ws://localhost:${PORT}/api/games/${code}/ws`);
  stranger.binaryType = 'arraybuffer';
  stranger.onmessage = ({ data }) => void overheard.push(data);
  await new Promise((done, fail) => Object.assign(stranger, { onopen: done, onerror: fail }));
  for (const to of ['team', 'all']) stranger.send(JSON.stringify({ t: 'talk', to, on: true }));
  stranger.send(new Uint8Array(1284));
  stranger.send(JSON.stringify({ t: 'text', to: 'all', text: 'Let me in' }));

  // Before a game there are no sides, so there is only everyone.
  await ada.press('Talk to everyone');
  await ada.getByLabel('Write to everyone').fill('Meet at the bandstand after');
  await ada.press('Send');
  await ada.press('Close');
  for (const page of [bob, cat]) await page.getByText('Ada to everyone: Meet at the bandstand after').first().waitFor();

  await ada.getByRole('button', { name: /^Ada plays/ }).click();
  await ada.press('Start the game');
  await ada.locator('.side-chip.side-hunter').waitFor();
  for (const page of [bob, cat]) {
    await page.locator('.side-chip.side-runner').waitFor();
    await page.locator('.reveal').waitFor({ state: 'detached' });
  }

  // Bob talks to Cat. Not one frame of it goes to the hunter.
  assert.deepEqual(await bob.evaluate(() => window.tracks), [], 'the microphone was opened before anyone pressed to talk');
  for (const page of [ada, bob, cat]) page.voices();
  await bob.talk('Hold to talk to runners', 'Runners can hear you');
  await cat.hears();
  await cat.locator('.on-air').getByText('Bob').waitFor();
  await cat.screenshot({ path: `${SHOTS}/hearing.png` });
  await bob.screenshot({ path: `${SHOTS}/talking.png` });
  // His finger slips off the button, and he is still talking.
  await bob.mouse.move(200, 300);
  await cat.hears();
  await bob.mouse.up();
  await cat.quiet();
  assert.ok(cat.voices() > 5, 'most of what Bob said did not get to Cat');
  assert.equal(ada.voices(), 0, 'the hunter was sent a runner\u2019s voice');
  assert.equal(bob.voices(), 0, 'Bob was sent his own voice');
  assert.equal(await ada.getByRole('button', { name: /^Hold to talk/ }).count(), 0, 'a hunter with no other hunters has a button to talk to them');
  await bob.waitForFunction(() => window.tracks.every((t) => t.readyState === 'ended'), null, { timeout: 6000 });

  // Going back, with a finger still on the button, ends the talk and nothing else.
  await bob.talk('Hold to talk to runners', 'Runners can hear you');
  await cat.hears();
  await bob.evaluate(() => history.back());
  await bob.getByRole('button', { name: 'Hold to talk to runners', pressed: false }).waitFor();
  assert.equal(await bob.micOn(), false, 'going back left the microphone on');
  assert.equal(await bob.getByRole('dialog').count(), 0, 'going back opened the menu as well');
  await cat.quiet();
  await bob.mouse.up();

  // A message each way.
  await bob.press(/^Messages/);
  await bob.getByLabel('Write to runners').fill('Behind the boat house');
  await bob.press('Send');
  await cat.getByText('Bob: Behind the boat house').first().waitFor();
  await cat.press(/^Messages/);
  await cat.getByLabel('Write to runners').fill('On my way');
  await cat.press('Send');
  await bob.getByRole('log').getByText('On my way').waitFor();
  await bob.screenshot({ path: `${SHOTS}/messages.png` });
  // What the runners wrote never shows under everyone.
  await cat.press(/^Everyone/);
  await cat.getByRole('log').getByText('Meet at the bandstand after').waitFor();
  assert.equal(await cat.getByRole('log').count(), 1, 'messages were left behind from the other tab');
  assert.equal(await cat.getByText('Behind the boat house').count() - await cat.locator('.toast').getByText('Behind the boat house').count(), 0, 'a team message shows under everyone');
  assert.equal(await cat.getByLabel(/^Write to/).count(), 0, 'Cat can write to everyone without asking');
  await cat.press('Close');
  await ada.press(/^Messages/);
  await ada.getByRole('log').getByText('Meet at the bandstand after').waitFor();
  assert.equal(await ada.getByText(/boat house|On my way/).count(), 0, 'the hunter can read what the runners wrote');
  await ada.press('Close');

  // Bob asks for everyone. Ada lets him, and both sides hear him, until she takes it back in the middle of a word.
  await bob.press(/^Everyone/);
  await bob.press('Ask to talk to everyone');
  await bob.getByText('Asked.').waitFor();
  await ada.getByRole('group', { name: 'Bob wants to talk to everyone' }).waitFor();
  await ada.screenshot({ path: `${SHOTS}/asked.png` });
  await ada.press('Allow', { exact: true });
  for (const page of [ada, bob, cat]) page.voices();
  await bob.talk('Hold to talk to everyone', 'Everyone can hear you');
  await Promise.all([ada.hears(), cat.hears()]);
  await ada.locator('.on-air.all').getByText('to everyone').waitFor();
  await ada.press('Talk to everyone');
  await ada.press('Take it back');
  await bob.press('Ask to talk to everyone', { trial: true });
  assert.equal(await bob.micOn(), false, 'the microphone stayed on after the host took it back');
  await bob.mouse.up();
  await Promise.all([ada, cat].map((page) => page.quiet()));
  await ada.press('Close');

  // With the radio off nothing comes out loud, and Cat can still see who is talking.
  await cat.press('Radio on');
  await bob.press('Close');
  await cat.evaluate(() => void (window.loudest = 0));
  await bob.talk('Hold to talk to runners', 'Runners can hear you');
  await cat.locator('.on-air').getByText('Bob').waitFor();
  await cat.waitForTimeout(700);
  assert.equal(await cat.evaluate(() => window.loudest), 0, 'a voice came out with the radio off');
  await bob.mouse.up();

  assert.equal(overheard.filter((m) => typeof m !== 'string').length, 0, 'someone who only has the code was sent a voice');
  assert.doesNotMatch(overheard.join('\n'), /bandstand|boat house|On my way|"t":"(talk|lines)"/, 'someone who only has the code was sent messages');
  assert.equal(await ada.getByText('Let me in').count(), 0, 'someone who has not joined wrote to everyone');
  stranger.close();
}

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
    assert.equal(await page.getByRole('button', { name: /^Your record/ }).count(), 0, 'someone new was shown a record');
    await page.evaluate(() => localStorage.setItem('skiddadle.record', JSON.stringify({ games: 104, catches: 212, total: 418_000 })));
    await page.reload();
    await page.getByRole('button', { name: 'Your record: 104 games, 212 catches, 418 km' }).waitFor();
    await fits('home');
    assert.ok(await page.evaluate(() => document.querySelector('.home').scrollHeight <= innerHeight), `home has to scroll at ${viewport.width}px`);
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
    await page.press('Menu');
    await fits('menu');
    await page.press('Close');
    await page.screenshot({ path: `${SHOTS}/game-${viewport.width}.png` });
  }
}

/** An open page moves to a new version by itself, but never in the middle of a game. */
async function updates() {
  const page = await phone('updates');
  await page.clock.install();
  let opened = 0;
  page.on('request', (r) => r.isNavigationRequest() && opened++);
  await page.goto(SITE);
  await page.route('**/version.json', (route) => route.fulfill({ json: { build: 'newer' } }));

  await page.press('Play against bots');
  await page.getByText(/^Zone set/).waitFor();
  await page.press('Start the game');
  await page.locator('.side-chip').waitFor();
  const asked = page.waitForResponse('**/version.json');
  await page.clock.fastForward('06:00');
  await asked;
  await page.clock.fastForward('00:30');
  await page.waitForTimeout(1500);
  assert.equal(opened, 1, 'the page reloaded during a game');

  await page.press('Menu');
  await page.press('Leave game');
  await page.press('Yes, leave');
  await page.getByRole('button', { name: 'Start a game' }).waitFor();
  // Our service worker gives a busy server 3 seconds before it shows the page it kept.
  const moved = page.waitForEvent('load', { timeout: 10_000 });
  await page.clock.fastForward('00:30');
  await moved.catch(() => assert.fail('the page did not move to the new version'));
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
  const runs = { friends, rounds, compass, rescue, recovery, practice, talk, layouts, updates };
  const only = process.argv.slice(2);
  for (const name of only.filter((n) => !runs[n])) {
    failed = true;
    console.error(`FAIL ${name}: there is no such game. There are ${Object.keys(runs).join(', ')}.`);
  }
  await Promise.all(Object.entries(runs).filter(([name]) => !only.length || only.includes(name)).map(async ([name, run]) => {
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
