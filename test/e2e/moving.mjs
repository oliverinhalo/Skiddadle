import assert from 'node:assert/strict';
import { SHOTS, SITE, metres, phone } from './kit.mjs';

/** Runners have to keep moving: whoever stays in one place is told to move on, and then the hunters see them live until they do. */
export default async function moving() {
  const ada = await phone('moving-ada');
  const bob = await phone('moving-bob', { at: metres(140, 0) });
  await ada.goto(SITE);
  await ada.press('Start a game');
  await ada.getByLabel('Your name').fill('Ada');
  await ada.press('Make the game');
  await ada.locator('.big-code').waitFor();
  await bob.goto(`${SITE}/${new URL(ada.url()).pathname.slice(1)}`);
  await bob.getByLabel('Your name').fill('Bob');
  await bob.press('Join game');
  await bob.locator('.waiting-line').waitFor();
  await ada.press('Draw the zone');
  await ada.press('Use this zone');
  await ada.getByText(/^Zone set/).waitFor();
  await ada.getByRole('button', { name: /^Ada plays/ }).click();
  await ada.getByRole('button', { name: /More rules/ }).click();
  for (let i = 0; i < 6; i++) await ada.press('Less: Head start for runners');
  await ada.press('More: Runners are seen if they stay put for');
  await ada.getByText('Runners are seen if they stay put for').scrollIntoViewIfNeeded();
  await ada.screenshot({ path: `${SHOTS}/moving-rules.png` });
  await bob.getByText('A runner who stays within 30 m for 1 min is seen live until they move on.').waitFor();
  await ada.press('Start the game');
  for (const page of [ada, bob]) await page.locator('.reveal').waitFor();
  for (const page of [ada, bob]) await page.locator('.reveal').waitFor({ state: 'detached' });

  const band = bob.locator('.alarm.linger');
  await band.getByText('Move on, 30 m').waitFor({ timeout: 50_000 });
  await band.getByText(/^Hunters see you live in 0:\d\d$/).waitFor();
  await bob.screenshot({ path: `${SHOTS}/moving-soon.png` });
  await bob.stand(150, 0);
  await band.getByText('Move on, 20 m').waitFor();
  assert.equal(await ada.locator('.pip-runner').count(), 0);
  // The first ping is two minutes away, so this is not that.
  await ada.getByText('Bob stayed in one place for too long. You can see them live.').waitFor({ timeout: 50_000 });
  await ada.locator('.pip-runner.exposed b').first().waitFor();
  await band.getByText('Hunters can see you live').waitFor();
  await ada.getByText('Live now').waitFor();
  await ada.screenshot({ path: `${SHOTS}/moving-seen.png` });
  await bob.screenshot({ path: `${SHOTS}/moving-late.png` });
  await bob.stand(175, 0);
  await bob.getByText('Hunters no longer see you live').waitFor();
  await band.waitFor({ state: 'detached' });
  await ada.locator('.pip-runner').waitFor({ state: 'detached' });
  await ada.press('Menu');
  await ada.press('End game');
  await ada.press('End it for everyone');
  await ada.press(/^What happened/);
  await ada.getByText('Bob stayed in one place for too long, for hunters to see').waitFor();
}
