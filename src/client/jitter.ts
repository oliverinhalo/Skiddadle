/** All in seconds. */
const LEAD = { least: 0.2, most: 0.6 };
/** Less than this in hand is too late to join on without a click. */
const MARGIN = 0.02;
/** Further behind than this, pauses are cut short to catch up. */
const LATE = 0.1;
/** Further behind than this, words are lost too. Better than an answer that comes too late to use. */
const FAR = 0.5;

export interface Slot {
  /** When to play it. */
  at: number;
  /** It does not carry straight on from the sound before it. */
  fresh: boolean;
}

/**
 * Decides when to play each frame of one person's voice. Frames come in clumps on a phone network, so it starts a
 * little behind and keeps some in hand. A bad signal makes it keep more, but it never falls further and further behind.
 */
export class Jitter {
  /** When the sound we have runs out. */
  end = 0;
  lead = LEAD.least;
  private first = true;
  private dry = false;
  private skipped = false;

  /** Someone starts to talk again. If their last go played without a gap, less in hand will do. */
  begin() {
    if (!this.dry) this.lead = Math.max(LEAD.least, this.lead - 0.05);
    this.dry = false;
    this.first = true;
  }

  /** Null for a frame that is best left out. */
  next(now: number, length: number, quiet: boolean): Slot | null {
    const hand = this.end - now;
    if (this.first || hand < MARGIN) {
      if (!this.first) {
        this.dry = true;
        this.lead = Math.min(LEAD.most, this.lead + Math.min(0.15, 0.05 - Math.min(0, hand)));
      }
      this.first = this.skipped = false;
      // Never on top of what they said a moment ago.
      const at = Math.max(now + this.lead, this.end);
      this.end = at + length;
      return { at, fresh: true };
    }
    const behind = hand - this.lead;
    if (behind > FAR || (behind > LATE && quiet)) {
      this.skipped = true;
      return null;
    }
    const slot = { at: this.end, fresh: this.skipped };
    this.end += length;
    this.skipped = false;
    return slot;
  }
}
