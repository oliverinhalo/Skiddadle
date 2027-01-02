import { SHOTS, SITE, metres, phone } from './kit.mjs';

/** Now and then something happens to everyone at once. Nobody can tell what or when, so this takes the first one as it comes. */
export default async function surprises() {
  const ada = await phone('surprises-ada');
  const bob = await phone('surprises-bob', { at: metres(140, 0) });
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
  await ada.press('Game ideas');
  await ada.getByRole('button', { name: /^Chaos/ }).click();
  await bob.getByText(/^Surprises\. Every few minutes hunters see every runner live for a moment, hunters vanish/).waitFor();
  await ada.getByRole('button', { name: /More rules/ }).click();
  for (let i = 0; i < 6; i++) await ada.press('Less: Head start for runners');
  for (let i = 0; i < 3; i++) await ada.press('Less: Game length');
  await ada.getByText('Every few minutes something happens to everyone').scrollIntoViewIfNeeded();
  await ada.screenshot({ path: `${SHOTS}/surprises-rules.png` });
  await ada.press('Start the game');
  for (const page of [ada, bob]) await page.locator('.reveal').waitFor();
  for (const page of [ada, bob]) await page.locator('.reveal').waitFor({ state: 'detached' });

  // What each side is told, what is at the top of the screen in the meantime, and what the log says afterwards.
  const all = [
    { runner: 'Hunters see you live for 20 seconds.', hunter: 'You see every runner live for 20 seconds.', band: ['Hunters see you live', 'You see every runner live'], log: 'The lights went on' },
    { runner: 'The hunters are off your map for a minute.', hunter: 'Runners cannot see you for a minute.', band: ['They are not on your map', 'Runners cannot see you'], log: 'The hunters vanished' },
    { runner: 'Fog! The next ping finds nobody.', hunter: 'Fog! The next ping finds nobody.', band: ['The next ping finds nobody', 'The next ping finds nobody'], log: 'Fog came up' },
    { runner: 'A gift! Everyone has one more power-up.', hunter: 'A gift! Everyone has one more power-up.', log: 'Everyone got a power-up' },
  ];
  const it = await Promise.any(all.map((one) => bob.getByText(one.runner).first().waitFor({ timeout: 90_000 }).then(() => one)));
  await ada.getByText(it.hunter).first().waitFor();
  if (it.band) {
    await bob.locator('.free-band.surprise', { hasText: it.band[0] }).waitFor();
    await ada.locator('.free-band.surprise', { hasText: it.band[1] }).waitFor();
  }
  if (it === all[0]) await ada.locator('.pip-runner').first().waitFor();
  if (it === all[1]) await bob.locator('.pip-hunter').first().waitFor({ state: 'detached' });
  await bob.screenshot({ path: `${SHOTS}/surprises-runner.png` });
  await ada.screenshot({ path: `${SHOTS}/surprises-hunter.png` });
  await ada.press('Menu');
  await ada.press('End game');
  await ada.press('End it for everyone');
  await ada.press(/^What happened/);
  await ada.getByText(it.log).waitFor();
}
