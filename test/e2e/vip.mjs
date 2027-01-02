import assert from 'node:assert/strict';
import { SHOTS, SITE, metres, phone } from './kit.mjs';

/** Three phones: one runner is the VIP, and the hunters are not told who. */
export default async function vip() {
  const ada = await phone('vip-ada');
  const bob = await phone('vip-bob', { at: metres(150, 0) });
  const cat = await phone('vip-cat', { at: metres(-150, 0), colorScheme: 'dark' });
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
  // Like Rescue, it needs caught runners to stay out of the hunt. The two can be on together, and the last one off puts that back.
  const mode = (name) => ada.getByRole('button', { name }), join = ada.getByRole('switch', { name: /^Caught runners become hunters/ });
  const on = async () => [await mode(/^VIP/).getAttribute('aria-pressed') === 'true', await mode(/^Rescue/).getAttribute('aria-pressed') === 'true', await join.isChecked()];
  assert.deepEqual(await on(), [false, false, true]);
  await mode(/^VIP/).click();
  assert.deepEqual(await on(), [true, false, false]);
  await mode(/^Rescue/).click();
  assert.deepEqual(await on(), [true, true, false]);
  await mode(/^VIP/).click();
  assert.deepEqual(await on(), [false, true, false]);
  await mode(/^Rescue/).click();
  assert.deepEqual(await on(), [false, false, true]);
  // Or all the rules at once, from the list. What was there before is one tap away.
  await ada.press('Game ideas');
  await ada.still('.ideas');
  await ada.screenshot({ path: `${SHOTS}/ideas.png` });
  await ada.getByRole('button', { name: /^Bodyguard/ }).click();
  await bob.getByRole('heading', { name: 'Rules Bodyguard' }).waitFor();
  assert.deepEqual(await on(), [true, false, false]);
  await ada.getByRole('heading', { name: 'Rules Bodyguard' }).evaluate((h) => h.scrollIntoView({ block: 'center' }));
  await ada.screenshot({ path: `${SHOTS}/ideas-on.png` });
  await ada.press('Undo');
  await bob.getByRole('heading', { name: 'Rules', exact: true }).waitFor();
  assert.deepEqual(await on(), [false, false, true]);
  // What they put together themselves is there the next time, under a name of their own.
  await ada.press('Game ideas');
  await ada.press('Save the rules you have now');
  await ada.getByRole('textbox', { name: 'Name' }).fill('Scout night');
  await ada.still('.sheet input');
  await ada.screenshot({ path: `${SHOTS}/ideas-save.png` });
  await ada.press('Save', { exact: true });
  await ada.locator('.ideas li [aria-pressed="true"]', { hasText: 'Scout night' }).waitFor();
  assert.equal(await ada.getByRole('button', { name: 'Save the rules you have now' }).count(), 0, 'the same rules can be saved twice');
  await ada.still('.ideas li');
  await ada.screenshot({ path: `${SHOTS}/ideas-yours.png` });
  await ada.getByRole('button', { name: /^Bodyguard/ }).click();
  await bob.getByRole('heading', { name: 'Rules Bodyguard' }).waitFor();
  await ada.press('Game ideas');
  await ada.press('Remove Scout night');
  await ada.getByRole('heading', { name: 'Yours' }).waitFor({ state: 'detached' });
  await ada.press('Undo');
  await ada.getByRole('button', { name: /^Scout night/ }).click();
  await ada.getByRole('heading', { name: 'Rules Scout night' }).waitFor();
  await bob.getByRole('heading', { name: 'Rules', exact: true }).waitFor();
  assert.deepEqual(await on(), [false, false, true]);
  // The host reads what comes of being caught where the guests do, and not only under More rules.
  await ada.locator('.now').getByText('Caught runners become hunters.').waitFor();
  await mode(/^VIP/).click();
  await bob.getByText(/^One runner is the VIP/).waitFor();
  await ada.locator('.now').getByText(/If the hunters catch that one, they win\. Caught runners sit out\.$/).waitFor();
  // Teams have no VIP. The button stays where it was and says so, and it is back when the teams are gone.
  await ada.press('Make teams');
  await bob.getByText(/^One runner is the VIP/).waitFor({ state: 'detached' });
  assert.ok(await ada.getByRole('button', { name: 'VIP Not with teams', pressed: false }).isDisabled());
  await ada.press('No teams');
  await ada.getByRole('button', { name: 'VIP One runner to protect', pressed: true }).waitFor();
  await bob.getByText(/^One runner is the VIP/).waitFor();
  await mode(/^VIP/).scrollIntoViewIfNeeded();
  await ada.screenshot({ path: `${SHOTS}/vip-lobby.png` });
  await ada.press('Start the game');
  // From now on, because it goes again after a few seconds, and the pictures take a while on a busy computer.
  const hunt = ada.getByText('The hunt is on').first().waitFor({ timeout: 60_000 });
  hunt.catch(() => {});

  // All at once, because it is only there for a few seconds.
  const [[, adaTold], [bobIs, bobTold], [, catTold]] = await Promise.all([ada, bob, cat].map((page) =>
    page.locator('.reveal').evaluate((it) => [it.querySelector('b').textContent, it.textContent])));
  const isBob = bobIs === 'VIP';
  const [star, friend, name, other] = isBob ? [bob, cat, 'Bob', 'Cat'] : [cat, bob, 'Cat', 'Bob'];
  const [starTold, friendTold] = isBob ? [bobTold, catTold] : [catTold, bobTold];
  assert.ok(starTold.includes('If they catch you the hunters win'), starTold);
  assert.ok(friendTold.includes(`${name} is the VIP. If they are caught, the hunters win.`), friendTold);
  assert.ok(adaTold.includes('One of them is the VIP. Catch that one and you win at once.'), adaTold);
  await star.waitForTimeout(500);
  await Promise.all([[ada, 'hunter'], [star, 'star'], [friend, 'friend']].map(([page, who]) => page.screenshot({ path: `${SHOTS}/vip-reveal-${who}.png` })));
  await Promise.all([ada, bob, cat].map((page) => page.locator('.reveal').waitFor({ state: 'detached' })));
  await hunt;
  assert.equal(await star.locator('.side-chip').textContent(), 'VIP');
  assert.equal(await friend.locator('.side-chip').textContent(), 'Runner');
  await friend.locator('.pip-runner', { hasText: 'VIP' }).locator('b').first().waitFor();
  await friend.screenshot({ path: `${SHOTS}/vip-friend.png` });

  const caught = async (page, east) => {
    await ada.stand(east, 5);
    await page.press('Caught?');
    const tag = await page.locator('.tag-code').textContent();
    await ada.press('Catch a runner');
    await ada.press('Their code');
    for (const digit of tag) await ada.locator('.keypad').getByRole('button', { name: digit, exact: true }).click();
  };
  await caught(friend, isBob ? -150 : 150);
  await ada.getByText(`${other} was caught by you. Not the VIP.`).first().waitFor();
  await ada.screenshot({ path: `${SHOTS}/vip-not.png` });
  const before = told.length;
  assert.ok(told.every((m) => !m.game?.vip && m.e?.kind !== 'vip'), 'the hunter was told who the VIP is');
  assert.ok(before > 5);
  await caught(star, isBob ? 150 : -150);
  await Promise.all([ada, bob, cat].map((page) => page.getByText(new RegExp(`^${name}, the VIP, was caught in `)).first().waitFor()));
  await ada.getByRole('heading', { name: 'Hunters win' }).waitFor();
  for (const page of [ada, bob, cat]) assert.deepEqual(await page.locator('.toast').allTextContents(), [], 'the last news of the game is on top of the result');
  await ada.getByText('VIP. Caught at').waitFor();
  await star.press('Leave');
  await star.getByRole('button', { name: 'Start a game' }).waitFor();
  assert.deepEqual(await star.locator('.toast').allTextContents(), [], 'news of the game followed somebody out of it');
  await ada.waitForTimeout(600);
  await ada.screenshot({ path: `${SHOTS}/vip-results.png` });
}
