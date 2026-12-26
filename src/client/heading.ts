/** The sums behind the compass, with nothing in them about phones or permission. */

export const turnBetween = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;
export const wrap = (degrees: number) => ((degrees % 360) + 360) % 360;

export interface Reading {
  /** Degrees from north. */
  way: number;
  /** In a hand with its screen to look at, rather than in a pocket or face down. */
  held: boolean;
}

/**
 * Which way someone looking at the screen is facing, from how the phone lies. The angles are the ones
 * browsers give: alpha round, beta tipped up, gamma to the side. `screen` is how far the page has turned.
 *
 * Flat in a hand that is where the top of the screen points, and held up it is where the back of the
 * phone looks. In between the two agree, so together they are good at any tilt.
 */
export function headingOf(alpha: number, beta: number, gamma: number, screen = 0): Reading | null {
  const rad = Math.PI / 180;
  const [sa, ca] = [Math.sin(alpha * rad), Math.cos(alpha * rad)];
  const [sb, cb] = [Math.sin(beta * rad), Math.cos(beta * rad)];
  const [sg, cg] = [Math.sin(gamma * rad), Math.cos(gamma * rad)];
  const [ss, cs] = [Math.sin(screen * rad), Math.cos(screen * rad)];
  // Each edge of the phone as east, north and up. The top of the page is a mix of its right and top edges.
  const right = [ca * cg - sa * sb * sg, sa * cg + ca * sb * sg, -cb * sg];
  const top = [-cb * sa, ca * cb, sb];
  const face = [ca * sg + sa * sb * cg, sa * sg - ca * sb * cg, cb * cg];
  const up = right.map((r, i) => r * ss + top[i] * cs);
  const east = up[0] - face[0];
  const north = up[1] - face[1];
  // Face down, or on its head, there is no saying.
  if (Math.hypot(east, north) < 0.35) return null;
  return { way: wrap(Math.atan2(east, north) / rad), held: face[2] > 0.1 && up[2] > -0.2 };
}

/** Smooth without trailing behind: the further it has turned, the quicker it follows. Still once the phone is. */
export class Steady {
  private way: number | null = null;
  private shown = 0;
  private at = 0;
  private turnedAt = 0;

  /** The new way to show, or null when nothing has changed that anyone would see. */
  step(way: number, now: number): number | null {
    if (this.way === null) {
      this.way = this.shown = wrap(way);
      this.at = this.turnedAt = now;
      return this.shown;
    }
    const off = turnBetween(this.way, way);
    const slow = 350 / (1 + Math.abs(off) / 3);
    this.way = wrap(this.way + off * (1 - Math.exp((this.at - now) / slow)));
    this.at = now;
    // A hand is never quite still, so it takes a real turn to start the dial moving again.
    const change = Math.abs(turnBetween(this.shown, this.way));
    if (change < (now - this.turnedAt > 500 ? 2.5 : 0.5)) return null;
    this.turnedAt = now;
    return (this.shown = this.way);
  }
}

/** Degrees that a phone in a walker's hand swings from one side to the other. */
const SWAY = 10;
/** With no more than that for this long, a turn is over. */
const REST = 1000;

/**
 * Which way to have at the top of the map. A map that swayed with every step would have to be drawn again
 * all the way there. So it waits for a real turn, goes along with it, and rests as soon as that is over.
 */
export class MapTop {
  way: number | null = null;
  private turning = true;
  private from = 0;
  private low = 0;
  private high = 0;
  private since = -Infinity;

  step(way: number, now: number): number {
    if (this.way !== null && !this.turning && Math.abs(turnBetween(this.way, way)) <= SWAY) return this.way;
    this.turning = true;
    const off = turnBetween(this.from, way);
    this.low = Math.min(this.low, off);
    this.high = Math.max(this.high, off);
    if (this.way === null || this.high - this.low > SWAY) {
      this.from = way;
      this.low = this.high = 0;
      this.since = now;
    } else if (now - this.since >= REST) this.turning = false;
    return (this.way = way);
  }
}
