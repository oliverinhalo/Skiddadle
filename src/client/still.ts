import { type LatLng, distance } from '../shared/geo';

/** Longer than anyone out for a walk takes to leave the circle below. */
const SETTLE = 5000;

/**
 * GPS wanders by a few metres while you stand still. Drawing and sending each of those would cost
 * battery all game and tell nobody anything, so this says when a new fix is only that.
 */
export class Stillness {
  private spot: LatLng | null = null;
  private since = 0;
  private acc = Infinity;

  /** Takes every fix as it comes. True if we are standing where we already said we were. */
  still(at: LatLng, acc: number, now: number): boolean {
    const wander = Math.max(4, Math.min(6, acc / 2));
    if (!this.spot || distance(this.spot, at) > wander) {
      this.spot = at;
      this.since = now;
    }
    // The first fixes indoors can be poor, so a much better one is always worth having.
    const better = acc < this.acc * 0.7;
    if (now - this.since > SETTLE && !better) return true;
    this.acc = acc;
    return false;
  }
}
