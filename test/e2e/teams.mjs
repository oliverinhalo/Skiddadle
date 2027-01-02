import assert from 'node:assert/strict';
import { PORT, SHOTS, SITE, metres, phone } from './kit.mjs';

/** Three teams of one, one and two: who hunts, who sees whom, when a team is gone, the score, and whose turn is next. */
export default async function teams() {
  const ada = await phone('teams-ada');
  const bob = await phone('teams-bob', { at: metres(120, 0) });
  const cat = await phone('teams-cat', { at: metres(-120, 0), colorScheme: 'dark' });
  const dan = await phone('teams-dan', { at: metres(0, 120) });
  await ada.goto(SITE);
  await ada.press('Start a game');
  await ada.getByLabel('Your name').fill('Ada');
  await ada.press('Make the game');
  await ada.locator('.big-code').waitFor();
  const code = new URL(ada.url()).pathname.slice(1);
  for (const [page, name] of [[bob, 'Bob'], [cat, 'Cat'], [dan, 'Dan']]) {
    await page.goto(`${SITE}/${code}`);
    await page.getByLabel('Your name').fill(name);
    await page.press('Join game');
    await page.locator('.waiting-line').waitFor();
  }
  await ada.press('Draw the zone');
  await ada.press('Use this zone');
  await ada.getByText(/^Zone set/).waitFor();

  const team = (page, name) => page.getByRole('group', { name, exact: true });
  await ada.press('Make teams');
  await team(bob, 'Green').getByText('Bob (you)').waitFor();
  await team(bob, 'Blue').getByText('Cat').waitFor();
  await ada.press('More: Teams');
  // Whoever came last to the biggest team moves, and nobody else.
  await team(cat, 'Yellow').getByText('Cat (you)').waitFor();
  await team(cat, 'Green').getByText('Dan').waitFor();
  await cat.getByRole('button', { name: /^Yellow, 1 player/ }).click();
  await cat.getByRole('textbox').fill('Badgers');
  await cat.press('Save', { exact: true });
  await team(ada, 'Badgers').waitFor();
  assert.equal(await bob.getByRole('button', { name: /Change the name/ }).count(), 1, 'someone could name a team they are not in');
  await dan.press('Switch to another team');
  await dan.getByRole('dialog').getByRole('button', { name: /^Badgers/ }).click();
  await team(ada, 'Badgers').getByText('Dan').waitFor();
  await ada.press('Move Dan to another team');
  await ada.getByRole('dialog').getByRole('button', { name: /^Green/ }).click();
  await team(dan, 'Green').getByText('Dan (you)').waitFor();
  await ada.screenshot({ path: `${SHOTS}/teams-lobby.png` });
  await ada.press('Write house rules');
  await ada.getByLabel('Everyone can read this').fill('Stay off the road.');
  await ada.press('Save', { exact: true });
  await bob.getByText('Stay off the road.').waitFor();

  // Ada hands over, and gets it back.
  const pass = async (from, name, to) => {
    await from.press('Change the host');
    await from.getByRole('dialog').getByRole('button', { name, exact: true }).click();
    await to.getByText('You are the host now').waitFor();
    await from.getByRole('button', { name: 'Change the host' }).waitFor({ state: 'detached' });
  };
  await pass(ada, 'Bob', bob);
  assert.equal(await ada.getByRole('button', { name: 'Start the game' }).count(), 0, 'two people can start the game');
  await bob.press('Change the host');
  await bob.waitForTimeout(500);
  await bob.screenshot({ path: `${SHOTS}/change-host.png` });
  await bob.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await pass(bob, 'Ada', ada);

  await ada.getByRole('button', { name: /^Blitz/ }).click();
  await ada.getByRole('button', { name: /^Rescue/ }).click();
  await ada.getByRole('button', { name: /More rules/ }).click();
  assert.equal(await ada.getByText('Caught runners become hunters').count(), 0, 'nobody can hunt their own team');
  for (let i = 0; i < 3; i++) await ada.press('Less: Head start for runners');
  await dan.getByText(/^One team hunts and the others run/).waitFor();
  await ada.press('Start the game');
  await bob.locator('.reveal').getByText(/^You are with Green, up against Blue\./).waitFor();
  await Promise.all([ada, bob, cat, dan].map((p) => p.locator('.reveal').waitFor({ state: 'detached' })));

  await bob.press('Menu');
  await bob.getByRole('dialog').getByText('Stay off the road.').waitFor();
  await bob.waitForTimeout(500);
  await bob.screenshot({ path: `${SHOTS}/house-rules-menu.png` });
  await bob.press('Close');
  // Green has two runners, who see each other. The Badger is on their own.
  await bob.locator('.pip-runner').getByText('Dan').waitFor();
  await dan.locator('.pip-runner').getByText('Bob').waitFor();
  await cat.locator('.pip-hunter b').waitFor();
  assert.equal(await bob.locator('.pip-runner').count(), 1, 'a runner was shown another team');
  await bob.locator('.pip-hunter').first().waitFor({ state: 'attached' });
  const lies = (who) => bob.locator(`.pip-${who}`).first().evaluate((el) => Number(getComputedStyle(el).zIndex) || 0);
  assert.ok(await lies('hunter') > await lies('runner'), 'a hunter can hide behind another runner');
  assert.ok(await lies('me') > await lies('hunter'), 'a hunter can cover your own dot');
  assert.equal(await cat.locator('.pip-runner').count(), 0, 'a runner was shown another team');
  await bob.getByRole('button', { name: 'Hold to talk to your team' }).waitFor();
  await bob.press('Messages');
  await bob.getByRole('button', { name: 'Green', exact: true }).waitFor();
  await bob.screenshot({ path: `${SHOTS}/teams-messages.png` });
  await bob.press('Hunter near me');
  await dan.getByText('Bob: Hunter near me').waitFor();
  assert.equal(await cat.getByText('Bob: Hunter near me').count(), 0, 'another team heard it');

  // Eve comes late, and the host puts them on the side that hunts without leaving the map.
  const eve = await phone('teams-eve', { at: metres(0, 20) });
  await eve.goto(`${SITE}/${code}`);
  await eve.getByText(/^It has just begun|^It began 1 min ago/).waitFor();
  await eve.getByLabel('Your name').fill('Eve');
  await eve.press('Join game');
  await eve.getByText('This game started without you. Ada can give you a side').waitFor();
  await eve.getByText('Stay off the road.').waitFor();
  // The lobby is where the others were asked, and Eve never saw it.
  const saves = eve.getByRole('switch', { name: /^Save full replay/ });
  await saves.click();
  await eve.waitForFunction(() => !document.querySelector('.panel .switch').checked);
  await eve.screenshot({ path: `${SHOTS}/came-late-eve.png` });
  const line = ada.getByRole('group', { name: 'A side for Eve' });
  await line.waitFor();
  assert.equal(await bob.getByText('came late').count(), 0, 'somebody else was asked to give Eve a side');
  await ada.screenshot({ path: `${SHOTS}/came-late.png` });
  await line.getByRole('button', { name: 'Hunter' }).click();
  await eve.locator('.reveal').getByText(/^You are with Blue\./).waitFor();
  assert.equal(await saves.count(), 0, 'somebody with a side was still asked');
  await line.waitFor({ state: 'detached' });
  await ada.locator('.pip-hunter').getByText('Eve').waitFor();
  // Someone who only wants to look is left to that.
  const fay = new WebSocket(`ws://localhost:${PORT}/api/games/${code}/ws`);
  fay.onopen = () => fay.send(JSON.stringify({ t: 'join', name: 'Fay' }));
  await ada.press('Let Fay watch');
  await ada.getByText('Fay came late').waitFor({ state: 'detached' });

  // Eve's battery dies, and they go on with another phone: the same side, without a second Eve on the list.
  await eve.context().close();
  const other = await phone('teams-eve-again', { at: metres(0, 20) });
  await other.goto(`${SITE}/${code}`);
  await other.getByLabel('Your name').fill('Eve');
  await other.press('Join game');
  const returned = ada.getByRole('group', { name: 'Is Eve 2 the same person as Eve?' });
  await returned.waitFor();
  assert.equal(await ada.getByText('Eve 2 came late').count(), 0, 'the host was asked two things at once');
  await ada.screenshot({ path: `${SHOTS}/came-back.png` });
  await returned.getByRole('button', { name: 'Yes' }).click();
  await other.locator('.reveal').getByText(/^You are with Blue\./).waitFor();
  await returned.waitFor({ state: 'detached' });
  await ada.locator('.pip-hunter').getByText('Eve', { exact: true }).waitFor();
  // The host can also change in the middle of it all.
  const hand = async (from, name, to, shot) => {
    await from.press('Menu');
    await from.getByRole('button', { name: /^Players/ }).click();
    await from.locator('.player-row').filter({ hasText: name }).click();
    await from.press('Make host');
    if (shot) { await from.waitForTimeout(400); await from.screenshot({ path: `${SHOTS}/make-host.png` }); }
    await from.press(`Yes, make ${name} host`);
    await to.getByText('You are the host now').waitFor();
    await from.getByRole('button', { name: 'End game' }).waitFor({ state: 'detached' });
    await from.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  };
  await hand(ada, 'Bob', bob, true);
  // And make it longer.
  const left = async () => (await dan.locator('.hud .clock [role=timer]').getAttribute('aria-label')).match(/\d+:\d+/)[0].split(':').reduce((m, s) => m * 60 + Number(s), 0);
  const before = await left();
  await bob.press('Menu');
  await bob.press('Add 5 minutes');
  await bob.waitForTimeout(400);
  await bob.screenshot({ path: `${SHOTS}/longer.png` });
  await bob.press('Yes, 5 more minutes');
  await dan.getByText('Bob added 5 minutes').waitFor();
  await dan.screenshot({ path: `${SHOTS}/longer-told.png` });
  const more = await left() - before;
  assert.ok(more > 280 && more <= 300, `the clock went up by ${more} seconds`);
  await hand(bob, 'Ada', ada);
  // Once the news that somebody joined has gone by, there is only one Eve left.
  await ada.getByText('Eve 2').waitFor({ state: 'detached' });

  const grab = async (page) => {
    await page.press('Caught?');
    const tag = await page.locator('.tag-code').textContent();
    await ada.press('Catch a runner');
    await ada.press('Their code');
    for (const digit of tag) await ada.locator('.keypad').getByRole('button', { name: digit, exact: true }).click();
  };
  // Nobody is left to set Cat free, but Dan can still help Bob.
  await grab(cat);
  await bob.getByText('Badgers: all caught. 1 team left.').waitFor();
  await cat.locator('.side-chip').getByText('Watching').waitFor();
  await grab(bob);
  await bob.getByRole('heading', { name: 'Stay where you are' }).waitFor();
  await dan.getByRole('button', { name: /^Set Bob free/ }).waitFor();
  await grab(dan);

  await cat.getByRole('heading', { name: 'Hunters win' }).waitFor();
  await cat.getByText('In the lead: Blue, with 3 points').waitFor();
  assert.deepEqual(await cat.locator('.team-table li').evaluateAll((all) => all.map((li) => [li.querySelector('b').textContent, li.querySelector('span').textContent])),
    [['Blue', '3'], ['Green', '2'], ['Badgers', '0']]);
  await cat.getByText(/^Next to hunt: Green\./).waitFor();
  await cat.locator('.team-table').scrollIntoViewIfNeeded();
  await cat.screenshot({ path: `${SHOTS}/teams-results.png` });

  await ada.press('Play again');
  await team(bob, 'Green').getByText('Hunts').waitFor();
  await ada.press('Badgers runs. Let them hunt.');
  await team(bob, 'Badgers').getByText('Hunts').waitFor();
  await team(bob, 'Blue').getByText('2 players · 3 points').waitFor();
  await ada.press('Start the game');
  await cat.locator('.side-chip').getByText('Hunter').waitFor();
  await bob.locator('.side-chip').getByText('Runner').waitFor();
}
