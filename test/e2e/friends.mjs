import assert from 'node:assert/strict';
import { SHOTS, SITE, cardIs, drag, metres, phone } from './kit.mjs';

/** Three phones: draw a zone, join by link and by code, call, tag, give up, replay, go again. */
export default async function friends() {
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
  const box = cat.getByLabel('Game code');
  // An iPhone lays its keyboard over the page, and says so only here.
  const keyboard = (high) => cat.evaluate((high) => {
    Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => innerHeight - high });
    visualViewport.dispatchEvent(new Event('resize'));
  }, high);
  await keyboard(336);
  await cat.waitForFunction(() => document.querySelector('.sheet .slab').getBoundingClientRect().bottom <= innerHeight - 336, null, { timeout: 5000 });
  assert.ok(await cat.evaluate(() => document.querySelector('.cells').getBoundingClientRect().top > 0), 'the code is off the screen');
  await keyboard(0);
  const letters = async () => (await cat.locator('.cells i').allTextContents()).join('');
  await box.pressSequentially('bc');
  await box.evaluate((it) => it.setSelectionRange(0, 0));
  await cat.keyboard.type('d');
  assert.equal(await letters(), 'BCD', 'letters do not go where they show');
  await box.tap({ position: { x: 10, y: 20 } });
  await cat.keyboard.type('fa');
  assert.equal(await letters(), 'BCDFA', 'a tap on the first letter moved the next one');
  await cat.locator('.sheet [role=alert]', { hasText: 'no vowels' }).waitFor();
  await box.fill(code.toLowerCase());
  await cat.getByText(/^Ada’s game/).waitFor();
  // Next on the keyboard.
  await box.press('Enter');
  assert.ok(await cat.getByLabel('Your name').evaluate((it) => it === document.activeElement), 'the keyboard did not go on to the name');
  await cat.getByLabel('Your name').fill('Cat');
  await cat.press('Join', { exact: true });
  await cat.locator('.waiting-line').waitFor();

  const rest = await cardIs(ada, false);
  await drag(ada, 200, 700, 480);
  const up = await cardIs(ada, true);
  assert.ok(up.top < rest.top - 200 && up.scrolled === 0 && Math.abs(up.bar) < 1 && Math.abs(rest.bar) < 1, `the card did not come up: ${JSON.stringify({ rest, up })}`);
  await drag(ada, 200, 650, 350);
  await ada.waitForFunction(() => document.querySelector('.tall').scrollTop > 100);
  // The list glides on for a while after a flick.
  await ada.waitForFunction(() => {
    const card = document.querySelector('.tall');
    window.calm = card.scrollTop === 0 ? (window.calm ?? 0) + 1 : 0;
    card.scrollTo(0, 0);
    return window.calm > 10;
  });
  await drag(ada, 200, 200, 480);
  assert.equal((await cardIs(ada, false)).top, rest.top, 'the card did not go back to where it was');
  await ada.press('Show all of this');
  await cardIs(ada, true);
  await ada.press('Show the map');
  await cardIs(ada, false);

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
  // Hunters know nothing until the ping, then get both runners.
  assert.equal(await ada.locator('.pip-runner, .pip-ping').count(), 0, 'the hunter saw a runner before any ping');
  await bob.press('Messages');
  await bob.press('Hunter near me');
  await cat.getByText('Bob: Hunter near me').waitFor();
  assert.equal(await ada.getByText('Bob: Hunter near me').count(), 0, 'the hunter heard a runner call');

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
  // As on a slow phone: too busy to notice how long it has been until the finger is up again.
  await cat.evaluate(() => void setTimeout(() => {
    const from = performance.now();
    while (performance.now() - from < 900);
  }, 300));
  await cat.waitForTimeout(800);
  await cat.mouse.up();
  await bob.getByRole('button', { name: /^Cat\u2019s mark/ }).waitFor();
  assert.equal(await ada.locator('.pip-mark, .mark-line').count(), 0, 'the hunter saw a runner\u2019s mark');

  // One buzz with a hunter near, two when close, three when right there, and one more to say they are gone.
  await bob.felt('120');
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
  await bob.felt('75,100,75');
  await bob.stand(15, 15);
  await bob.felt('50,60,50,60,90');
  await bob.heard(/^Hunter, (\d+ metres, \w+|right next to you)/);
  assert.equal(await bob.evaluate(() => window.buzzes.filter((b) => b === '75,100,75').length), 1, 'the same warning came twice');
  await bob.screenshot({ path: `${SHOTS}/pocket.png` });
  await bob.stand(5000, 0);
  await bob.felt('13');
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
  await ada.press('Their code');
  for (const digit of tag) await ada.locator('.keypad').getByRole('button', { name: digit, exact: true }).click();
  await bob.getByText(/You are out of this one/).waitFor();

  // Losing the page mid-game puts you straight back in, from the link or from the home page.
  await cat.reload();
  await cat.locator('.side-chip.side-runner').waitFor();
  // Also when the signal is so poor that the first question about it gets lost.
  let asked = 0;
  await cat.route(`**/api/games/${code}`, (route) => (asked++ ? route.continue() : route.abort('connectionreset')));
  await cat.goto(SITE);
  await cat.press(`Back to game ${code}`);
  assert.equal(asked, 2);
  await cat.locator('.side-chip.side-runner').waitFor();
  await cat.press('Caught?');
  await cat.hold(/Or hold/);

  // A cheer for whoever won, and nothing is left of it.
  await ada.locator('.confetti').waitFor();
  for (const p of [ada, bob, cat]) await p.getByRole('heading', { name: 'Hunters win' }).waitFor();
  for (const p of [bob, cat]) assert.equal(await p.locator('.confetti').count(), 0);
  await ada.locator('.confetti').waitFor({ state: 'detached' });
  await bob.getByRole('button', { name: /^First caught, .*Bob/ }).click();
  await bob.waitForTimeout(900);
  await bob.screenshot({ path: `${SHOTS}/moments.png` });
  // Nobody here has an account, and that is the only case in which all of it goes.
  await cat.getByText('With a free account you can watch the replay again').evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await cat.getByText('Everyone’s locations are deleted within 6 hours.').waitFor();
  await cat.waitForTimeout(400);
  await cat.screenshot({ path: `${SHOTS}/keep-outdoors.png` });
  await ada.locator('.pip-hunter b').first().waitFor();
  await ada.press('Share the result');
  // The chase as a video, which plays while it is being made.
  await ada.getByRole('button', { name: /^Ready in \d+ s$/ }).waitFor();
  // A phone that is busy takes longer over it, and so does a busy computer.
  await ada.getByRole('button', { name: /^Ready in [4-8] s$/ }).waitFor({ timeout: 40_000 });
  await ada.screenshot({ path: `${SHOTS}/clip.png` });
  const clip = ada.locator('video.poster');
  await clip.waitFor({ timeout: 40_000 });
  const [width, height, bytes, type] = await clip.evaluate(async (video) => {
    if (!video.videoWidth) await new Promise((done) => video.addEventListener('loadeddata', done, { once: true }));
    const { size, type } = await (await fetch(video.src)).blob();
    return [video.videoWidth, video.videoHeight, size, type];
  });
  assert.deepEqual([width, height], [720, 900]);
  assert.ok(bytes > 50_000 && /^video\//.test(type), `the video is ${bytes} bytes of ${type}`);
  await ada.press('Picture');
  const poster = ada.getByAltText(/^Poster/);
  await poster.waitFor();
  assert.deepEqual(await poster.evaluate((img) => img.decode().then(() => [img.naturalWidth, img.naturalHeight])), [1080, 1350]);
  await ada.screenshot({ path: `${SHOTS}/poster.png` });
  // As tall as Safari on an iPhone leaves it, with its bars showing. The way to send it on is there without looking for it.
  await ada.setViewportSize({ width: 390, height: 664 });
  const send = await ada.locator('.poster-sheet .slab').boundingBox();
  assert.ok(send.y + send.height <= 664, `the button to share it ends at ${send.y + send.height} of 664`);
  await ada.setViewportSize({ width: 390, height: 844 });
  await ada.press('Close');
  await ada.press('Play again');
  await bob.locator('.waiting-line').waitFor();
}
