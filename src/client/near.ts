/** How far away, in metres, someone is when they count as near, close, and right here. */
const BANDS = [150, 70, 30];
/** They must go this much further before it counts as leaving, so that a wobbly GPS does not repeat a cue. */
const SLACK = 1.3;

/** 1, 2 or 3 as somebody comes nearer, and 0 when the last of them has gone. */
export type Cue = 0 | 1 | 2 | 3;

/** Notices people coming close, once for each step nearer. */
export class Nearness {
  private bands = new Map<string, number>();

  step(people: { id: string; metres: number }[]): Cue | null {
    const before = Math.max(0, ...this.bands.values());
    let cue = 0;
    const next = new Map<string, number>();
    for (const { id, metres } of people) {
      const was = this.bands.get(id) ?? 0;
      const reached = BANDS.filter((b) => metres < b).length;
      const kept = BANDS.filter((b) => metres < b * SLACK).length;
      const band = Math.max(reached, Math.min(was, kept));
      if (band > was) cue = Math.max(cue, band);
      next.set(id, band);
    }
    this.bands = next;
    if (cue) return cue as Cue;
    return before > 0 && Math.max(0, ...next.values()) === 0 ? 0 : null;
  }
}
