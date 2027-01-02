import assert from 'node:assert/strict';
import { SHOTS, SITE, out, phone } from './kit.mjs';

/** An indoor game that ends up in an account, without whoever did not want to be in it. Also not the next time. */
export default async function saved() {
  const ann = await phone('saved-ann', { permissions: [] });
  const bea = await phone('saved-bea', { permissions: [] });
  const sheet = ann.locator('.account-sheet');
  await ann.goto(SITE);
  await ann.getByRole('button', { name: /^Accounts & scores/ }).click();
  await sheet.getByRole('button', { name: 'Create account' }).first().click();
  await sheet.getByLabel('Your name').fill('Ann');
  await sheet.getByLabel('Email').fill('saved@example.com');
  await sheet.getByLabel('Password').fill('correct horse battery');
  await sheet.getByRole('checkbox').check();
  await sheet.locator('.slab.go').click();
  await sheet.getByLabel('Email code').waitFor();
  await sheet.getByLabel('Email code').fill(out.code('saved@example.com'));
  await sheet.locator('.slab.go').click();
  await ann.getByText('Your free game pass is ready.').first().waitFor();

  await ann.goto(SITE);
  // Their name is known, so they go straight in, and not by way of the form for joining somebody else's game.
  await ann.evaluate(() => {
    window.forms = 0;
    new MutationObserver(() => document.querySelector('.home-join') && window.forms++).observe(document.body, { childList: true, subtree: true });
  });
  await ann.press('Start a game');
  await ann.locator('.big-code').waitFor();
  assert.equal(await ann.evaluate(() => window.forms), 0, 'the host was asked to join their own game');
  const code = new URL(ann.url()).pathname.slice(1);
  await ann.press('Indoors');
  await bea.goto(`${SITE}/${code}`);
  await bea.getByLabel('Your name').fill('Bea');
  await bea.press('Join game');
  const saves = bea.getByRole('switch', { name: /^Save this game/ });
  assert.equal(await saves.isChecked(), true);
  await saves.click();
  await ann.getByText(/who keep this on, 1 of 2 here/).waitFor();
  await ann.getByRole('button', { name: /^Ann plays/ }).click();
  await ann.press('Start the game');
  await bea.locator('.reveal').waitFor();
  for (const page of [ann, bea]) await page.locator('.reveal').waitFor({ state: 'detached' });
  await ann.press('Menu');
  await ann.press('End game');
  await ann.press('End it for everyone');
  await ann.getByRole('heading', { name: 'Runners win' }).waitFor();
  await ann.press('Play again');
  await saves.waitFor();
  assert.equal(await saves.isChecked(), false, 'playing again put them back in');

  // The second round is a run of its own.
  await ann.press('Start the game');
  await bea.locator('.reveal').waitFor();
  for (const page of [ann, bea]) await page.locator('.reveal').waitFor({ state: 'detached' });
  await ann.press('Menu');
  await ann.press('End game');
  await ann.press('End it for everyone');
  await ann.getByRole('heading', { name: 'Runners win' }).waitFor();
  await ann.getByText('Saved in your account.').waitFor();
  assert.equal(await bea.getByText('Keep this game').count(), 0, 'somebody who opted out was asked to save it');
  await ann.press('Play again');

  // Bea wants the third one after all, and the host does not wait for the email to come.
  await saves.click();
  await ann.getByText(/who keep this on, 2 of 2 here/).waitFor();
  await ann.press('Start the game');
  await bea.locator('.reveal').waitFor();
  for (const page of [ann, bea]) await page.locator('.reveal').waitFor({ state: 'detached' });
  await ann.press('Menu');
  await ann.press('End game');
  await ann.press('End it for everyone');
  await bea.getByText('Keep this game').evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await bea.screenshot({ path: `${SHOTS}/keep-offer.png` });
  // This phone remembers an account from some other time, and is signed out by now.
  await bea.evaluate(() => localStorage.setItem('skiddadle.account', JSON.stringify({ name: 'Bea', email: 'late@example.com', lifetime: false, gamePasses: 0 })));
  await bea.reload();
  await bea.press('Save it');
  const late = bea.locator('.account-sheet');
  await late.getByRole('heading', { name: 'Keep this game' }).waitFor();
  await late.getByLabel('Your name').fill('Bea');
  await late.getByLabel('Email').fill('late@example.com');
  await late.getByLabel('Password').fill('correct horse battery');
  await late.getByRole('checkbox').check();
  await bea.screenshot({ path: `${SHOTS}/keep-sheet.png` });
  await late.locator('.slab.go').click();
  await late.getByLabel('Email code').waitFor();
  await ann.press('Play again');
  await saves.waitFor({ state: 'attached' });
  await late.getByLabel('Email code').fill(out.code('late@example.com'));
  await late.getByRole('button', { name: 'Verify and save the game' }).click();
  await bea.getByText('This game is saved in your account.').waitFor();
  await late.waitFor({ state: 'detached' });
  await bea.locator('.waiting-line').waitFor();
  await bea.goto(SITE);
  await bea.getByRole('button', { name: /^Signed in as/ }).click();
  await late.getByRole('button', { name: /^(Won|Played)/ }).first().waitFor();
  assert.equal(await late.getByRole('button', { name: /^(Won|Played)/ }).count(), 1, 'the wrong rounds were saved');

  await ann.goto(SITE);
  // Each list fails once, and comes without another tap.
  for (const list of ['account/runs', 'leaderboard*']) await ann.route(`**/api/${list}`, (route) => route.abort('connectionreset'), { times: 1 });
  await ann.getByRole('button', { name: /^Signed in as/ }).click();
  const runs = sheet.getByRole('button', { name: /^(Won|Played)/ });
  const trying = sheet.getByText('Could not reach the server. Still trying.');
  await trying.waitFor();
  await runs.first().waitFor();
  assert.equal(await trying.count(), 0);
  assert.equal(await runs.count(), 3, 'not every round was saved');
  await runs.nth(1).click();
  const run = ann.locator('.past-sheet');
  await run.getByRole('heading', { name: 'Runners won' }).waitFor();
  await run.getByText(/, hide and seek, lasted 0:\d\d$/).waitFor();
  await run.locator('.lasted').getByText('Anonymous').waitFor();
  assert.equal(await run.getByText('Bea').count(), 0, 'somebody is named who did not want to be');
  assert.equal(await ann.locator('.archive-map').count(), 0);
  await ann.screenshot({ path: `${SHOTS}/saved-run.png` });
  // Both were over in seconds, and nobody gets on the leaderboard by that.
  await run.getByRole('button', { name: 'Close' }).click();
  await sheet.getByRole('button', { name: 'Scores' }).click();
  await trying.waitFor();
  await ann.screenshot({ path: `${SHOTS}/saved-trying.png` });
  await sheet.getByText('Nobody is on it yet. Rounds of 2 minutes or more count').waitFor();
  await sheet.getByRole('button', { name: 'This month' }).click();
  await sheet.getByText('Nobody is on it yet this month.').waitFor();
  await sheet.getByRole('button', { name: 'Together' }).click();
  await sheet.getByText('Play a round with somebody who has an account too').waitFor();
  // What it looks like with people on it, as nobody here has two minutes.
  const names = ['Ben', 'Annabel Featherstonehaugh-Montgomery', 'Ann', 'Theo', 'Priya'];
  await ann.route('**/api/leaderboard?of=ever', (route) => route.fulfill({ json: {
    leaders: names.map((name, i) => ({ place: i === 4 ? 128 : i + 1, name, you: i === 4, games: 12 - i, wins: 9 - i * 2, score: 41 - i * 9, catches: 3, distance: 5000 })),
  } }));
  await sheet.getByRole('button', { name: 'All time' }).click();
  await sheet.getByText('Priya (you)').waitFor();
  await sheet.getByText('1 win in 8 rounds').waitFor();
  await ann.still('.leaders li');
  await ann.screenshot({ path: `${SHOTS}/saved-leaders.png` });
}
