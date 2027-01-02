import assert from 'node:assert/strict';
import { SHOTS, SITE, onMap, phone, readable } from './kit.mjs';

/** How the map looks is for each phone to choose, before a game and in the middle of one. */
export default async function looks() {
  const ada = await phone('looks', { colorScheme: 'dark' });
  await readable(ada);
  await ada.goto(SITE);
  await ada.press('More', { exact: true });
  await ada.press(/^Map/);
  await ada.getByText('Quiet streets', { exact: false }).waitFor();
  await ada.press('Detailed');
  await ada.getByText('Like the maps on your phone', { exact: false }).waitFor();
  await ada.screenshot({ path: `${SHOTS}/looks.png` });
  await ada.goBack();

  await ada.press('Play against bots');
  await ada.getByText(/^Zone set/).waitFor();
  const on = () => ada.locator('.maplibregl-map').getAttribute('data-map');
  /** What is in the middle of a map that has finished drawing, from 0 to 255. */
  const light = async (theme) => {
    await ada.waitForFunction((to) => document.querySelector('.maplibregl-map')?.dataset.map === to, theme);
    await ada.waitForFunction(() => performance.now() - window.drawnAt > 1500);
    const [, picture] = await onMap(ada);
    return ada.evaluate(async (src) => {
      const image = Object.assign(new Image(), { src });
      await image.decode();
      const g = Object.assign(document.createElement('canvas'), { width: 40, height: 40 }).getContext('2d');
      g.drawImage(image, 0, 0, 40, 40);
      const all = g.getImageData(0, 0, 40, 40).data.filter((_, i) => i % 4 < 3);
      return all.reduce((sum, one) => sum + one, 0) / all.length;
    }, picture);
  };
  assert.equal(await on(), 'night', 'the map follows the app');
  const dark = await light('night');
  assert.ok(dark < 100, `a night map is dark, and not ${dark}`);

  await ada.press('Start the game');
  await ada.press('Menu');
  const menu = ada.getByRole('dialog');
  await menu.getByRole('button', { name: /^Map/ }).click();
  await menu.getByRole('group', { name: 'Map colours' }).getByRole('button', { name: 'Day' }).click();
  await menu.getByRole('switch', { name: /3D buildings/ }).click();
  await menu.getByRole('switch', { name: /Larger names/ }).click();
  await ada.goBack();
  const bright = await light('day');
  assert.ok(bright > 150, `a day map is light, and not ${bright}`);
  assert.equal(await ada.evaluate(() => document.documentElement.dataset.theme), 'night', 'the app stays dark');
  // Runners are black on a light map, or they could not be seen.
  const disc = () => ada.evaluate(() => {
    const pip = document.createElement('div');
    pip.className = 'pip pip-runner';
    pip.append(document.createElement('b'));
    document.querySelector('.maplibregl-map').append(pip);
    const colours = [pip, ...pip.children].map((e) => getComputedStyle(e).backgroundColor);
    pip.remove();
    return colours.join();
  });
  const byDay = await disc();

  await ada.reload();
  await light('day');
  assert.deepEqual(await ada.evaluate(() => JSON.parse(localStorage.getItem('skiddadle.map'))), { look: 'detailed', light: 'day', flat: true, large: true });
  await ada.press('Menu');
  await menu.getByRole('button', { name: /^Map\s*Detailed/ }).click();
  await menu.getByRole('button', { name: 'Like the app' }).click();
  await ada.goBack();
  await light('night');
  assert.notEqual(await disc(), byDay, 'runners look the same on a dark map as on a light one');
}
