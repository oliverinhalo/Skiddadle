type Box = [left: number, top: number, right: number, bottom: number];

/** Half a player's disc or square, with its rim. */
const DOT = 17;
/** Where a name can go, best first, as the middle of its box. game.css does the moving. */
const PLACES: Record<string, (w: number, h: number) => [number, number]> = {
  below: (_, h) => [0, 18 + h / 2],
  above: (_, h) => [0, -18 - h / 2],
  right: (w) => [21 + w / 2, 0],
  left: (w) => [-21 - w / 2, 0],
};
const meet = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/**
 * Gives each name on the map a spot where it covers nothing else, and hides those with none.
 * The other side goes first, then drops and marks, then your own.
 */
export function placeNames(map: HTMLElement, foe: 'hunter' | 'runner') {
  const rank = (el: Element) =>
    el.matches('.exposed') ? 0 : el.matches(`.pip-${foe}, .pip-ping.side-${foe}`) ? 1 : el.matches('.pip-drop, .pip-mark') ? 2 : 3;
  // Measure everything, then move everything, so the browser works out the layout only once.
  const pips = [...map.querySelectorAll<HTMLElement>('.pip')].map((el) => {
    const { left: x, top: y } = el.getBoundingClientRect();
    const name = el.lastElementChild as HTMLElement;
    return { el, x, y, w: name.offsetWidth, h: name.offsetHeight, rank: rank(el) };
  });
  const names: Box[] = [];
  const { left, right } = map.getBoundingClientRect();
  // Nor should a name go under the panels and buttons that lie on the map.
  const covers = [...document.querySelectorAll('.hud, .panel, .map-tools')].map((el): Box => {
    const r = el.getBoundingClientRect();
    return [r.left, r.top, r.right, r.bottom];
  });
  for (const p of pips.filter((p) => p.w).sort((a, b) => a.rank - b.rank)) {
    // Stay put if possible, so that names do not hop about.
    const now = p.el.dataset.name ?? '';
    const spot = [now, ...Object.keys(PLACES)].find((place) => {
      if (!PLACES[place]) return false;
      const [dx, dy] = PLACES[place](p.w, p.h);
      const box: Box = [p.x + dx - p.w / 2, p.y + dy - p.h / 2, p.x + dx + p.w / 2, p.y + dy + p.h / 2];
      if (box[0] < left || box[2] > right || [...names, ...covers].some((n) => meet(n, box))) return false;
      if (pips.some((q) => q !== p && meet([q.x - DOT, q.y - DOT, q.x + DOT, q.y + DOT], box))) return false;
      names.push(box);
      return true;
    }) ?? 'none';
    if (spot !== now) p.el.dataset.name = spot;
  }
}

/** For a replay, which has no clock of its own to go by. */
export function keepNamesApart(map: HTMLElement) {
  const tidy = () => placeNames(map, 'hunter');
  tidy();
  const id = setInterval(tidy, 250);
  return () => clearInterval(id);
}
