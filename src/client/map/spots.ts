import type { Theme } from './skin';

/**
 * Places on the detailed map. Orange squares are hunters, magenta is the zone, yellow is a supply drop and red is for help,
 * so none of these looks anything like those.
 */
const INKS = {
  food: { day: '#9a6433', night: '#d9a877' },
  shop: { day: '#566b88', night: '#a9bcd6' },
  travel: { day: '#2a69c9', night: '#8ab8ff' },
  green: { day: '#35823d', night: '#8fd69a' },
  sight: { day: '#7553b8', night: '#c3aaf5' },
  help: { day: '#0c7c80', night: '#74d3d6' },
  town: { day: '#6d675c', night: '#c2bcb0' },
};
type Ink = keyof typeof INKS;
export const spotInk = (ink: Ink, theme: Theme) => INKS[ink][theme];

export interface Spot {
  name: string;
  /** What the map's own data calls them. */
  kinds: string[];
  ink: Ink;
  /** Drawn with lines on a field of 24 by 24, like the icons everywhere else. */
  path: string;
  /** Somebody may need one in the middle of a game, so it gets room before anything else. */
  useful?: boolean;
  /** Has no name worth reading. */
  plain?: boolean;
}

export const SPOTS: Spot[] = [
  { name: 'toilets', kinds: ['toilets'], ink: 'help', useful: true, plain: true, path: 'M3.5 7l2 10 2.5-7.5L10.5 17l2-10M20.5 9a3.2 3.2 0 00-5.7 2v2a3.2 3.2 0 005.7 2' },
  { name: 'water', kinds: ['drinking_water'], ink: 'help', useful: true, plain: true, path: 'M12 4s5.5 6 5.5 10a5.5 5.5 0 01-11 0C6.5 10 12 4 12 4z' },
  { name: 'health', kinds: ['hospital', 'pharmacy'], ink: 'help', useful: true, path: 'M12 5v14M5 12h14' },
  { name: 'station', kinds: ['station', 'subway', 'bus_station'], ink: 'travel', useful: true, path: 'M8 4.5h8A1.5 1.5 0 0117.5 6v8.5A1.5 1.5 0 0116 16H8a1.5 1.5 0 01-1.5-1.5V6A1.5 1.5 0 018 4.5zM6.5 10.5h11M9 16l-2 4M15 16l2 4' },
  { name: 'tram', kinds: ['tram_stop', 'ferry_terminal'], ink: 'travel', path: 'M8 7.5h8A1.5 1.5 0 0117.5 9v6a1.5 1.5 0 01-1.5 1.5H8A1.5 1.5 0 016.5 15V9A1.5 1.5 0 018 7.5zM9 4h6M12 4v3.5M9 20l1-3.5M15 20l-1-3.5' },
  { name: 'park', kinds: ['park', 'nature_reserve', 'common'], ink: 'green', path: 'M12 20v-6M12 4a5 5 0 014.5 7A3.5 3.5 0 0115 17H9a3.5 3.5 0 01-1.5-6A5 5 0 0112 4z' },
  { name: 'play', kinds: ['playground', 'zoo', 'theme_park', 'water_park'], ink: 'green', path: 'M4.5 19L9 5h6l4.5 14M12 5v8.5M9.5 14h5' },
  { name: 'museum', kinds: ['museum', 'gallery', 'arts_centre', 'library', 'townhall', 'castle'], ink: 'sight', path: 'M4.5 9.5L12 5l7.5 4.5zM7 10v7M12 10v7M17 10v7M4.5 19h15' },
  { name: 'show', kinds: ['theatre', 'cinema', 'music_venue'], ink: 'sight', path: 'M5 8h14v2.5a1.5 1.5 0 000 3V16H5v-2.5a1.5 1.5 0 000-3z' },
  { name: 'sight', kinds: ['attraction', 'viewpoint', 'monument', 'stadium'], ink: 'sight', path: 'M12 4.5l2.3 4.8 5.2.7-3.8 3.6.9 5.2L12 16.3l-4.6 2.5.9-5.2L4.5 10l5.2-.7z' },
  { name: 'cafe', kinds: ['cafe', 'bakery', 'ice_cream'], ink: 'food', path: 'M5 9h11v4.5a4.5 4.5 0 01-4.5 4.5h-2A4.5 4.5 0 015 13.5zM16 10h1.5a2.2 2.2 0 010 4.5H16M8.5 5.5v.5M12.5 5.5v.5' },
  { name: 'food', kinds: ['restaurant', 'fast_food', 'food_court'], ink: 'food', path: 'M8 4v16M5 4v4a3 3 0 006 0V4M16.5 20V4c-2 1-3 3.5-3 7h3' },
  { name: 'pub', kinds: ['pub', 'bar'], ink: 'food', path: 'M6.5 6.5h8.5V19H6.5zM15 9.5h1.5A1.5 1.5 0 0118 11v3a1.5 1.5 0 01-1.5 1.5H15M10.7 10v5.5' },
  { name: 'shop', kinds: ['supermarket', 'convenience', 'department_store', 'marketplace', 'mall'], ink: 'shop', path: 'M5.5 9h13l-1 10.5h-11zM9 11.5V7.5a3 3 0 016 0v4' },
  { name: 'school', kinds: ['school', 'college', 'university'], ink: 'town', path: 'M12 5.5L3.5 10l8.5 4.5 8.5-4.5zM7 12.5V17c3 2 7 2 10 0v-4.5' },
];

const SIZE = 19;
/** Sharp on every phone there is. */
const DOTS = 3;

/** The pictures themselves, drawn here so that there is nothing to fetch where there is no signal. */
export function spotImages(theme: Theme): [id: string, picture: ImageData, dots: number][] {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE * DOTS;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  const line = theme === 'day' ? '#ffffff' : '#17191c';
  return SPOTS.map(({ name, ink, path }) => {
    g.setTransform(DOTS, 0, 0, DOTS, 0, 0);
    g.clearRect(0, 0, SIZE, SIZE);
    const round = (r: number, colour: string) => {
      g.beginPath();
      g.arc(SIZE / 2, SIZE / 2, r, 0, 2 * Math.PI);
      g.fillStyle = colour;
      g.fill();
    };
    round(SIZE / 2, line);
    round(SIZE / 2 - 1.2, spotInk(ink, theme));
    const k = 12 / 24;
    g.translate((SIZE - 24 * k) / 2, (SIZE - 24 * k) / 2);
    g.scale(k, k);
    g.lineWidth = 2.7;
    g.lineCap = g.lineJoin = 'round';
    g.strokeStyle = line;
    g.stroke(new Path2D(path));
    return [`spot-${name}`, g.getImageData(0, 0, canvas.width, canvas.height), DOTS];
  });
}
