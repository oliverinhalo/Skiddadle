import assert from 'node:assert/strict';
import { PORT, SHOTS, SITE, cardIs, metres, out, phone } from './kit.mjs';

const NAMES = 'Oliver Amelia George Isla Noah Ava Arthur Mia Harry Ivy Leo Lily Muhammad Freya Jack Florence Charlie Willow Oscar Rosie Henry Sophia Theo Elsie '
  + 'Archie Evie Freddie Grace Joshua Poppy Alfie Ella Thomas Sienna Jacob Charlotte Isaac Daisy Maximilian-Alexander Evelyn Lucas Phoebe Ethan Alice Edward Harper Finley Matilda';

/** No name lies over another, from the first moment there are players on the map. Most have no room for one, but some do. */
async function namesApart(page) {
  const look = (least) => page.waitForFunction((least) => {
    const names = [...document.querySelectorAll('.pip:not([data-name=none]) > span')].filter((e) => e.offsetWidth).map((e) => ({ name: e.textContent, box: e.getBoundingClientRect() }));
    const meet = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    return document.querySelectorAll('.pip').length > 40 && names.length >= least
      && names.filter((a) => names.some((b) => a !== b && meet(a.box, b.box))).map((a) => a.name);
  }, least).then((heaped) => heaped.jsonValue());
  for (const least of [0, 5]) assert.deepEqual(await look(least), [], 'names lie over each other');
}

/** As many as a game takes: two phones with a screen, and 48 that only walk about. */
export default async function crowd() {
  const ada = await phone('crowd-ada');
  const bob = await phone('crowd-bob', { at: metres(60, 40), colorScheme: 'dark', viewport: { width: 320, height: 568 } });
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
  const others = await Promise.all(NAMES.split(' ').map((name, i) => new Promise((done, no) => {
    const line = new WebSocket(`ws://localhost:${PORT}/api/games/${code}/ws`);
    const say = (m) => line.send(JSON.stringify(m));
    line.onopen = () => say({ t: 'join', name });
    line.onerror = () => no(new Error(`${name} could not join`));
    line.onmessage = ({ data }) => typeof data === 'string' && JSON.parse(data).t === 'state' && done({ say, turn: i * 2.4, far: 30 * Math.sqrt(i + 1) });
  })));
  const walk = () => {
    for (const it of others) {
      it.turn += 0.02;
      const { latitude: lat, longitude: lng } = metres(Math.cos(it.turn) * it.far, Math.sin(it.turn) * it.far);
      it.say({ t: 'loc', lat, lng, acc: 6 });
    }
  };
  await ada.press('Draw the zone');
  await ada.press('Use this zone');

  // The list only begins, so that the rules are not fifty names further down. A few who are not ready are named.
  const names = (page) => page.locator('.players li');
  await ada.getByText('48 players need to turn on location.').waitFor();
  for (const { say } of others.slice(2)) say({ t: 'gps', gps: 'ok' });
  // They all joined at once, so either may have been first.
  await ada.getByText(/^(Oliver and Amelia|Amelia and Oliver) need to turn on location\.$/).waitFor();
  for (const { say } of others) say({ t: 'gps', gps: 'ok' });
  await ada.getByText('Everyone is ready.').waitFor();
  walk();
  for (const page of [ada, bob]) assert.equal(await names(page).count(), 8);
  await ada.screenshot({ path: `${SHOTS}/crowd-lobby.png` });
  await ada.press('Show everyone');
  await cardIs(ada, true);
  assert.equal(await names(ada).count(), 50);
  await ada.press('Show fewer');
  assert.equal(await names(ada).count(), 8);
  const top = await ada.locator('.players-head').evaluate((e) => e.getBoundingClientRect().top);
  assert.ok(top > 0 && top < 844 - 200, `the list closed and left its title at ${top} px`);
  await ada.screenshot({ path: `${SHOTS}/crowd-fewer.png` });

  await ada.press('Start the game');
  const walking = setInterval(walk, 2000);
  for (const page of [ada, bob]) await page.locator('.side-chip').waitFor();
  for (const page of [ada, bob]) await page.locator('.reveal').waitFor({ state: 'detached' });
  await ada.screenshot({ path: `${SHOTS}/crowd-play.png` });
  await ada.press('Menu');
  await ada.press('End game');
  await ada.press('End it for everyone');
  for (const page of [ada, bob]) await page.getByRole('heading', { name: /win$/ }).waitFor();
  await namesApart(ada);
  clearInterval(walking);
  await ada.screenshot({ path: `${SHOTS}/crowd-results.png` });

  // And so does the replay that stays in an account.
  const sheet = ada.locator('.account-sheet');
  await ada.press('Save it');
  await sheet.getByLabel('Your name').fill('Ada');
  await sheet.getByLabel('Email').fill('crowd@example.com');
  await sheet.getByLabel('Password').fill('correct horse battery');
  await sheet.getByRole('checkbox').check();
  await sheet.locator('.slab.go').click();
  await sheet.getByLabel('Email code').waitFor();
  await sheet.getByLabel('Email code').fill(out.code('crowd@example.com'));
  await sheet.getByRole('button', { name: 'Verify and save the game' }).click();
  await ada.getByText('This game is saved in your account.').waitFor();
  await ada.goto(SITE);
  await ada.getByRole('button', { name: /^Signed in as/ }).click();
  await sheet.getByRole('button', { name: /^(Won|Played)/ }).first().click();
  await ada.locator('.archive-map').waitFor();
  await ada.getByRole('heading', { name: 'Runners won' }).waitFor();
  // It plays by itself, and each thing that happened leads back to its moment.
  await namesApart(ada);
  await ada.screenshot({ path: `${SHOTS}/crowd-saved.png` });
  const moment = ada.locator('.log button').last();
  await moment.click();
  await ada.waitForFunction(() => Number(document.querySelector('.replay input').value) > 900);
  assert.ok(await ada.locator('.archive-map').evaluate((e) => e.getBoundingClientRect().top >= 0), 'the map stayed out of sight');
  await ada.screenshot({ path: `${SHOTS}/crowd-moment.png` });
}
