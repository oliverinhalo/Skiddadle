import assert from 'node:assert/strict';
import { SHOTS, SITE, metres, phone } from './kit.mjs';

/** Two hunters who see no spots, and ask about two runners: one to the north of them, one to the south east. */
export default async function questions() {
  const ada = await phone('questions-ada');
  const bob = await phone('questions-bob', { at: metres(40, 200), colorScheme: 'dark' });
  const cat = await phone('questions-cat', { at: metres(200, -120) });
  const dan = await phone('questions-dan', { at: metres(-60, 0), colorScheme: 'dark' });

  // How light the map is counts here, and after dark the game would turn it dark by itself.
  await ada.addInitScript(() => localStorage.setItem('skiddadle.theme', '"day"'));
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
  for (const name of ['Ada', 'Dan']) await ada.getByRole('button', { name: new RegExp(`^${name} plays`) }).click();
  await ada.getByRole('button', { name: /^Blitz/ }).click();
  await ada.press(/^Compass only/);
  await ada.press(/^Questions/);
  assert.equal(await ada.getByRole('button', { name: /^Compass only/ }).getAttribute('aria-pressed'), 'false', 'a game has either a compass or questions');
  await bob.getByText(/^Questions\. A ping shows hunters nothing\./).waitFor();
  await ada.getByRole('button', { name: /More rules/ }).click();
  await ada.getByText('1 min', { exact: true }).first().waitFor();
  for (let i = 0; i < 3; i++) await ada.press('Less: Head start for runners');
  await ada.press('Less: Ping runners every');
  // Both of those who were picked, though a game of four starts with one.
  await ada.getByText(/^2 hunters, ping every 45 sec/).waitFor();
  await ada.locator('.modes').scrollIntoViewIfNeeded();
  await ada.screenshot({ path: `${SHOTS}/questions-modes.png` });
  await ada.press('Start the game');
  await ada.stand(0, -40);
  for (const page of [ada, bob, cat, dan]) await page.locator('.reveal').waitFor({ state: 'detached' });
  await ada.getByText('Nothing to ask about yet.').waitFor();
  await ada.press('Show the whole zone');

  /** How light the map is to the north and the south of this player, from 0 to 255. */
  const light = async (page) => {
    // The map makes room when the card grows, so look again where they are.
    const [me] = await page.still('.pip-me');
    const shots = [];
    for (const y of [-60, 50]) shots.push((await page.screenshot({ clip: { x: me.x + 60, y: me.y + y, width: 40, height: 30 } })).toString('base64'));
    return page.evaluate((pictures) => Promise.all(pictures.map(async (data) => {
      const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const g = Object.assign(document.createElement('canvas'), { width: picture.width, height: picture.height }).getContext('2d');
      g.drawImage(picture, 0, 0);
      const { data: dots } = g.getImageData(0, 0, picture.width, picture.height);
      return dots.reduce((sum, v, i) => (i % 4 === 3 ? sum : sum + v), 0) / (dots.length * 0.75);
    })), shots);
  };

  // A ping gives the hunters nothing but something to ask about.
  await ada.getByText('New ping. Ask two things about it.').waitFor({ timeout: 60_000 });
  await bob.getByText('Pinged! Hunters can ask about where you are now.').waitFor();
  await ada.getByText('2 questions left').waitFor();
  assert.equal(await ada.locator('.pip-runner, .pip-ping').count(), 0, 'a hunter was shown a spot');
  const before = await light(ada);

  await ada.press('Were they north or south of here?');
  await ada.getByText('North of you: Bob. South: Cat.').waitFor();
  await dan.getByText('North of Ada: Bob. South: Cat.').waitFor();
  await bob.getByText('Ada knows you were north of them').waitFor();
  await cat.getByText('Ada knows you were south of them').waitFor();
  await ada.getByText('1 question left').waitFor();
  assert.ok(await ada.getByRole('button', { name: 'Were they north or south of here?' }).isDisabled(), 'the same thing can be asked twice');
  await ada.getByRole('button', { name: /^Bob \d\d% of the zone$/ }).waitFor();
  await ada.screenshot({ path: `${SHOTS}/questions-one.png` });

  // With one name picked, the map is about that runner, and dark where they cannot be.
  await ada.getByRole('button', { name: /^Bob/ }).click();
  await ada.locator('.targets [aria-pressed="true"]', { hasText: 'Bob' }).waitFor();
  await ada.locator('.toast').first().waitFor({ state: 'detached' });
  const after = await light(ada);
  assert.ok(Math.abs(after[0] - before[0]) < 12, `the north went from ${before[0]} to ${after[0]}`);
  assert.ok(after[1] < before[1] - 50, `the south only went from ${before[1]} to ${after[1]}`);
  await ada.screenshot({ path: `${SHOTS}/questions-bob.png` });

  // Dan has two questions of their own, and everybody shares the answers.
  await dan.press(/^Were they within/);
  await dan.press('Were they nearer the middle of the zone than you are now?');
  await dan.getByText('No questions until the next ping').waitFor();
  assert.equal(await dan.locator('.ask-ways').count(), 0);
  await ada.press('Were they east or west of here?');
  await dan.getByText('East of Ada: Bob and Cat.').waitFor();
  await dan.waitForTimeout(600);
  await dan.screenshot({ path: `${SHOTS}/questions-dan.png` });
  await ada.getByRole('button', { name: /^Bob/ }).click();
  await ada.waitForTimeout(600);
  await ada.screenshot({ path: `${SHOTS}/questions-all.png` });

  // A scan is a ping as well, and every ping is a new start.
  await ada.getByRole('button', { name: /^Scan/ }).click();
  for (const page of [ada, dan]) await page.getByText('2 questions left').waitFor();
  assert.equal(await ada.locator('.targets').count(), 0, 'old answers stay on after a new ping');
}
