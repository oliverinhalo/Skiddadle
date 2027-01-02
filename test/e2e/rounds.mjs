import assert from 'node:assert/strict';
import { SHOTS, SITE, cardIs, metres, phone } from './kit.mjs';

/** Two phones, two rounds: stop for someone who needs help, keep score, and set up the same game again. */
export default async function rounds() {
  const ada = await phone('rounds-ada');
  // Ada's phone can be told that the zone has shrunk to this much of what it is.
  let shrunk = 1;
  await ada.routeWebSocket(/\/api\//, (ws) => {
    ws.connectToServer().onMessage((message) => {
      if (shrunk === 1 || typeof message !== 'string' || !message.startsWith('{"t":"state"')) return ws.send(message);
      const m = JSON.parse(message);
      const { c, r } = m.game.live.from;
      m.game.live.from = m.game.live.to = { c, r: r * shrunk };
      ws.send(JSON.stringify(m));
    });
  });
  await ada.goto(SITE);
  await ada.press('Start a game');
  await ada.getByLabel('Your name').fill('Ada');
  await ada.press('Make the game');
  await ada.locator('.big-code').waitFor();
  const code = new URL(ada.url()).pathname.slice(1);
  const bob = await phone('rounds-bob', { at: metres(50, 20), colorScheme: 'dark' });
  await bob.addInitScript(() => {
    navigator.getBattery = async () => Object.assign(new EventTarget(), { level: 0.14, charging: false });
  });
  await bob.goto(`${SITE}/${code}`);
  await bob.getByLabel('Your name').fill('Bob');
  await bob.press('Join game');
  await bob.locator('.waiting-line').waitFor();
  const [hers, his] = await Promise.all([ada, bob].map((page) => page.locator('.players-head').evaluate((e) => e.offsetHeight)));
  assert.equal(his, hers, 'a guest’s list of players sits right under its title');
  // Enough for a guest who has never played, also before there is a zone.
  await bob.getByText('The zone shrinks 4 times, down to 15% of its size.').waitFor();
  await bob.getByText('A ping shows hunters where every runner is. Runners see the hunters live.').waitFor();

  await ada.press('Draw the zone');
  await ada.locator('.ghost-tag').waitFor();
  // Where a spot is on the screen, going by the middle of the zone and the foot of the last circle.
  const [middle, foot] = await ada.still('.handle-centre', '.ghost-tag');
  const [x, y] = [middle.x + middle.width / 2, middle.y + middle.height / 2];
  const scale = (foot.y - y) / (Number((await ada.locator('.ghost-tag').textContent()).match(/\d+/)[0]) / 2);
  const tap = (east, north) => ada.touchscreen.tap(x + east * scale, y - north * scale);
  await ada.press('Off limits');
  await tap(80, 100);
  await ada.getByText('1 of 3 corners').waitFor();
  assert.ok(await ada.getByRole('button', { name: 'Use this zone' }).isDisabled(), 'an area with one corner was let through');
  for (const [east, north] of [[180, 100], [180, 180], [80, 180]]) await tap(east, north);
  assert.equal(await ada.getByRole('img', { name: /^Corner \d of the area$/ }).count(), 4);
  await ada.screenshot({ path: `${SHOTS}/off-limits.png` });
  await ada.press('Remove');
  await ada.getByText('0 of 5').waitFor();
  await ada.press('Undo');
  await ada.press('Done');
  await ada.getByText('1 of 5').waitFor();
  // Back goes up to the zone, and the area stays.
  await ada.goBack();
  await ada.getByRole('slider', { name: 'Size' }).waitFor();

  // Where it ends is a secret until the host picks a spot, and then everybody sees it.
  await ada.press('End', { exact: true });
  await ada.getByText('A secret', { exact: true }).waitFor();
  await tap(-120, -60);
  await ada.getByText('Everyone will see this spot').waitFor();
  const [ends] = await ada.still('.handle-end');
  assert.ok(Math.hypot(ends.x + ends.width / 2 - (x - 120 * scale), ends.y + ends.height / 2 - (y + 60 * scale)) < 3, 'it does not end where the host tapped');
  await ada.locator('.ghost-tag').getByText(/^Ends here/).waitFor();
  await ada.screenshot({ path: `${SHOTS}/zone-end.png` });
  await ada.press('Keep it a secret');
  await ada.getByText('A secret', { exact: true }).waitFor();
  // Somewhere else, because twice in the same place is a double tap to the map if it is quick.
  await tap(-120, 60);
  await ada.getByText('Everyone will see this spot').waitFor();
  await ada.press('Use this zone');
  await ada.getByText(/^Zone set/).waitFor();
  await ada.getByText('1 area off limits', { exact: false }).waitFor();
  await bob.getByText(/^One area is off limits, hatched on the map/).waitFor();
  await ada.getByText('where you chose', { exact: false }).waitFor();
  await bob.getByText(/It ends at the spot on the map/).waitFor();
  await bob.locator('.ghost-tag').getByText(/^Ends here/).waitFor();
  await ada.getByRole('button', { name: /^Ada plays/ }).click();
  // A zone drawn before the phone knew where it was can be far away.
  await ada.stand(0, 900);
  await ada.getByText('You are outside the zone.').waitFor();
  await ada.stand(0, 0);
  // Ada can still tell him to charge it.
  await ada.getByText('Bob’s battery is at 14%.').waitFor();
  await ada.locator('.players').getByText('Battery 14%').waitFor();
  // Nobody is told off during a head start, so there is none.
  await ada.getByRole('button', { name: /More rules/ }).click();
  const less = ada.getByRole('button', { name: 'Less: Head start for runners' });
  for (let i = 0; i < 12 && await less.isEnabled(); i++) await less.click();
  await ada.press('Start the game');
  // There is no head start to wait for.
  await ada.locator('.reveal').getByText('Catch them all before time is up.').waitFor();
  await bob.locator('.reveal').waitFor({ state: 'detached' });
  await bob.getByText('Your battery is at 14%.', { exact: false }).waitFor();

  await bob.locator('.ghost-tag').getByText('Ends here', { exact: true }).waitFor();
  // The words are under whoever stands there. Null while he is beside them.
  const onTop = () => bob.evaluate(() => {
    const [me, words] = ['.pip-me b', '.ghost-tag span'].map((it) => document.querySelector(it));
    const { x, y, width, height } = me.getBoundingClientRect(), { left, right, top, bottom } = words.getBoundingClientRect();
    const [east, south] = [x + width / 2, y + height / 2];
    if (east < left || east > right || south < top || south > bottom) return null;
    for (const it of [me, words]) it.style.pointerEvents = 'auto';
    return document.elementFromPoint(east, south) === me;
  });
  let above = null;
  for (let north = 10; north > -50 && above === null; north -= 8) {
    await bob.stand(-120, north);
    await bob.waitForTimeout(600);
    above = await onTop();
  }
  await bob.screenshot({ path: `${SHOTS}/ends-here.png` });
  assert.equal(above, true, 'the words where it ends cover a player');

  // Being in it is the same as being outside, and the way out is the short one.
  await bob.press('Menu');
  await bob.press('Voice off');
  await bob.press('Close');
  await bob.stand(130, 115);
  await bob.locator('.alarm').getByText('Off limits').waitFor();
  // As hard as it gets, and again until he is out.
  await bob.felt('400,100,400,100,700');
  await bob.forget();
  await bob.heard(/^Off limits. Go south$/);
  await bob.felt('400,100,400,100,700');
  await bob.getByText('Way out').waitFor();
  await bob.screenshot({ path: `${SHOTS}/off-limits-alarm.png` });
  await bob.stand(50, 20);
  await bob.locator('.alarm').waitFor({ state: 'detached' });

  // How far apart these two are on Ada's map says how close it is.
  const close = async () => {
    const [me, end] = await ada.still('.pip-me', '.ghost-tag');
    return Math.hypot(end.x - me.x, end.y - me.y);
  };
  const usual = await close();
  // Pressed while the menu is still sliding up, as somebody in a hurry does. It is stopped on its way for as long as that takes.
  const halfway = await bob.addStyleTag({ content: '.sheet[open] { animation-play-state: paused; animation-delay: -0.12s; }' });
  await bob.press('Menu');
  await bob.getByRole('button', { name: 'Hold if you need help' }).hover();
  await bob.mouse.down();
  await halfway.evaluate((style) => style.remove());
  await bob.getByText('Everyone can see you').waitFor();
  await bob.mouse.up();
  await ada.getByRole('button', { name: /^Bob needs help .* away$/ }).waitFor();
  await ada.locator('.pip-runner.exposed b').waitFor();
  assert.ok(await close() > usual * 1.5, 'the map did not go to whoever needs help');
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
  await bob.getByText('The game is back on').first().waitFor();
  await ada.locator('.pip-runner').first().waitFor({ state: 'detached' });
  await ada.waitForTimeout(1300);
  assert.ok(Math.abs(await close() - usual) < 3, `the map stayed where the help was: ${await close()} and not ${usual}`);

  // It closes in with the zone, and is left alone once it has been moved by hand.
  const ask = async () => {
    await bob.press('Messages');
    await bob.press('Ask to talk to everyone');
    await bob.press('Close');
    await ada.press('No', { exact: true });
  };
  shrunk = 0.5;
  await ask();
  await ada.waitForTimeout(6000);
  const halved = await close();
  // Not quite twice as far apart, because the words stay the same size.
  assert.ok(halved > usual * 1.4, `the map did not close in with the zone: ${halved} after ${usual}`);
  await ada.mouse.move(60, 300);
  await ada.mouse.down();
  await ada.mouse.move(90, 330, { steps: 5 });
  await ada.mouse.up();
  shrunk = 1;
  await ask();
  await ada.waitForTimeout(2500);
  assert.ok(Math.abs(await close() - halved) < 3, `the map did not stay where it was put: ${await close()} after ${halved}`);

  // A record from an older version, with a part of it broken. It is put in now because a best is told only once.
  const remembered = (free) => bob.evaluate((free) => localStorage.setItem('skiddadle.record', JSON.stringify({ games: 3, far: 'broken', free })), free);
  await remembered(1);
  for (let round = 1; round <= 2; round++) {
    await ada.press('Menu');
    await ada.press('End game');
    await ada.press('End it for everyone');
    await ada.getByRole('heading', { name: 'Runners win' }).waitFor();
    for (const page of [ada, bob]) assert.deepEqual(await page.locator('.toast').allTextContents(), [], 'news of the game is on top of the result');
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
  await cardIs(bob, false);
  await bob.press(/^What happened/);
  // It opens where it can be read, and anything picked from it shows on the map.
  assert.ok((await cardIs(bob, true)).scrolled > 0, 'the log opened out of sight');
  const [above, below] = await bob.locator('.log').evaluate((log) => [log.getBoundingClientRect().top, innerHeight - log.getBoundingClientRect().bottom]);
  assert.ok(above > 0 && below > 0, `the log is ${above} px from the top and ${below} px from the bottom`);
  assert.deepEqual(await bob.locator('.log li').allTextContents().then((all) => all.map((t) => t.replace(/^[\d:]+/, ''))),
    ['The game began', 'The hunters set off', 'The runners won'], 'the log of the second round is not its own');
  // The line down the page goes through the marks, and what opens the list is as wide as the list.
  const [row, list, off] = await bob.evaluate(() => {
    const [li, mark] = ['.log li', '.log li i'].map((it) => document.querySelector(it));
    const { left, width } = mark.getBoundingClientRect();
    const line = getComputedStyle(li, '::before');
    return [...['.results .menu-row', '.log'].map((it) => document.querySelector(it).getBoundingClientRect().toJSON()), li.getBoundingClientRect().left + parseFloat(line.left) + parseFloat(line.width) / 2 - left - width / 2];
  });
  assert.ok(Math.abs(off) < 1, `the marks are ${off} px beside their line`);
  assert.deepEqual([row.left, row.right], [list.left, list.right]);
  // The second round ran for less time than the best Bob's phone knew of, and the first for more.
  assert.equal(await bob.locator('.best').count(), 0, 'something was called a best that was not');

  // Somebody who comes now gets no replay, but the map does show where they will play.
  const late = await phone('late', { at: metres(0, 100) });
  let answer;
  await late.route('**/api/games/*', (route) => void (answer = () => route.continue()));
  await late.goto(`${SITE}/${code}`);
  const top = async () => (await late.locator('.joining').boundingBox()).y;
  await late.getByText('You are joining').waitFor();
  while (!answer) await late.waitForTimeout(50);
  const before = await top();
  answer();
  await late.getByText('It is over. Join for the next one.').waitFor();
  assert.equal(await top(), before, 'the code jumped when the answer came');
  await late.getByLabel('Your name').fill('Late');
  await late.press('Join game');
  await late.locator('.latecomer').waitFor();
  await late.waitForTimeout(1500);
  // Only the map. The button for messages is magenta too.
  const seen = await late.screenshot({ path: `${SHOTS}/latecomer.png`, clip: { x: 0, y: 0, width: 390, height: await late.locator('.verdict').evaluate((e) => e.getBoundingClientRect().top) } });
  const magenta = await late.evaluate(async (png) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const pen = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d');
    pen.drawImage(image, 0, 0);
    const { data } = pen.getImageData(0, 0, image.width, image.height);
    return data.filter((red, i) => i % 4 === 0 && red === 0xc4 && data[i + 1] === 0 && data[i + 2] === 0x7a).length;
  }, seen.toString('base64'));
  assert.ok(magenta > 500, `a latecomer was shown a map without the zone: ${magenta}`);
  await late.press('Leave');

  // They set off together, so whoever is far from there is shown the way back, until they have been.
  assert.equal(await ada.locator('.way-back').count(), 0, 'somebody who never left was shown the way back');
  await bob.stand(330, 10);
  await bob.press(/^Back to the start, 3\d\d m, west$/);
  await bob.locator('.pip-start b').waitFor();
  assert.equal(await bob.locator('.pip-hunter').count(), 0, 'the replay was still on the map');
  await bob.waitForTimeout(1200);
  await bob.screenshot({ path: `${SHOTS}/way-back.png` });
  await bob.stand(20, 10);
  await bob.getByText('You are back at the start').waitFor();
  await bob.locator('.way-back').waitFor({ state: 'detached' });
  await bob.locator('.pip-start').waitFor({ state: 'detached' });

  // Both rounds count, and seeing the results again does not count one twice.
  await ada.reload();
  await ada.getByRole('heading', { name: 'After 2 rounds' }).waitFor();
  await ada.press('Leave');
  await ada.press('Past games 2 played');
  assert.deepEqual(await ada.locator('.record div').allTextContents(), ['Games2']);
  assert.equal(await ada.locator('.past-list li').count(), 2);
  await ada.screenshot({ path: `${SHOTS}/past-games.png` });
  // The first round is the second in the list. It has what happened to both of them, but only her own route.
  await ada.locator('.past-list button').nth(1).click();
  await ada.getByRole('heading', { name: 'Runners won' }).waitFor();
  await ada.getByRole('button', { name: 'Play route' }).click();
  await ada.waitForFunction(() => Number(document.querySelector('.past-playback input')?.value) > 0);
  await ada.getByRole('button', { name: 'Pause route' }).click();
  const happened = await ada.locator('.log li').allTextContents();
  for (const [what, times] of [['Bob asked for help', 1], ['The game went on', 1], ['The runners won', 1]]) {
    assert.equal(happened.filter((t) => t.endsWith(what)).length, times, `${what}: ${happened.join('; ')}`);
  }
  const kept = await ada.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('skiddadle.history.')).map(([, v]) => Object.keys(JSON.parse(v)).join()));
  assert.equal(kept.length, 2);
  assert.ok(kept.every((k) => k === 'id,practice,startedAt,endedAt,winner,me,zone,place,players,teams,log,route'), `more was kept than it should be: ${kept[0]}`);
  await ada.screenshot({ path: `${SHOTS}/past-game.png` });
  // One tap, and a slip of the thumb can be taken back.
  const games = ada.locator('.past-list li');
  const listed = (n) => ada.waitForFunction((n) => document.querySelectorAll('.past-list li').length === n, n);
  await ada.press('Remove this game');
  await games.first().waitFor();
  await listed(1);
  await ada.getByRole('button', { name: 'Undo: The game is removed' }).waitFor();
  await ada.waitForTimeout(500);
  await ada.screenshot({ path: `${SHOTS}/undo.png` });
  await ada.press('Undo: The game is removed');
  await listed(2);
  await games.nth(1).getByRole('button').click();
  await ada.getByRole('heading', { name: 'Runners won' }).waitFor();
  await ada.press('Remove this game');
  await listed(1);
  await ada.press('Clear past games');
  await ada.locator('.record').waitFor({ state: 'detached' });
  await ada.getByRole('button', { name: /^Past games/ }).waitFor({ state: 'detached' });
  await ada.press('Undo: Your past games are cleared');
  await ada.press('Past games 2 played');
  await listed(1);
  await ada.press('Clear past games');
  await ada.getByRole('button', { name: /^Past games/ }).waitFor({ state: 'detached' });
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
  await ada.getByRole('button', { name: /^By the lake 600 m wide, 1 area off limits, right here/ }).waitFor();
  await ada.screenshot({ path: `${SHOTS}/zones.png` });
  // Removing it takes one tap, and so does having it back, name and all.
  await ada.press('Rename or remove By the lake');
  await ada.press('Remove this zone');
  await ada.getByRole('button', { name: 'Undo: By the lake is removed' }).waitFor();
  await ada.locator('.your-zones').waitFor({ state: 'detached' });
  await ada.press('Undo: By the lake is removed');
  await ada.press('Your zones');
  await ada.getByRole('button', { name: /^By the lake 600 m wide, 1 area off limits, right here/ }).waitFor();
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
  await ada.getByText('1 area off limits', { exact: false }).waitFor();
}
