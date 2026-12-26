const divisor = (a: number, b: number): number => (b ? divisor(b, a % b) : a);

/** The Kaiser window's own function, near enough. */
function bessel(x: number): number {
  let sum = 1, term = 1;
  for (let k = 1; k < 25; k++) sum += term *= (x / 2 / k) ** 2;
  return sum;
}
const SHARPNESS = 6;
/** How many samples each side go into one, at the slower of the two rates. */
const REACH = 16;

/** Every talk needs the same ones, and they take a slow phone a moment to work out. */
const known = new Map<string, Float32Array>();
function weigh(up: number, reach: number, cutoff: number) {
  const weights = new Float32Array(up * reach * 2);
  for (let p = 0; p < up; p++) {
    let sum = 0;
    const row = weights.subarray(p * reach * 2, (p + 1) * reach * 2);
    for (let k = 0; k < row.length; k++) {
      const x = k - reach + 1 - p / up;
      const angle = Math.PI * x * cutoff;
      const window = bessel(SHARPNESS * Math.sqrt(Math.max(0, 1 - (x / reach) ** 2)));
      sum += row[k] = (angle ? Math.sin(angle) / angle : 1) * window;
    }
    for (let k = 0; k < row.length; k++) row[k] /= sum;
  }
  return weights;
}

/**
 * Changes the sample rate of a stream that arrives in pieces, with nothing to hear where they join.
 * Anything too high for the slower rate is filtered out first, or it would come back as a whistle.
 */
export class Resampler {
  private readonly up: number;
  private readonly down: number;
  private readonly reach: number;
  /** One set of weights for each place an output can fall between two inputs. */
  private readonly weights: Float32Array;
  private held: Float32Array;
  /** The next output's place in `held`, in steps of 1/up. */
  private at: number;

  constructor(readonly from: number, readonly to: number) {
    const shared = divisor(from, to);
    this.up = to / shared;
    this.down = from / shared;
    this.reach = Math.ceil(REACH * Math.max(1, from / to));
    const { up, reach } = this;
    this.weights = known.get(`${from}:${to}`) ?? weigh(up, reach, 0.92 * Math.min(1, to / from));
    known.set(`${from}:${to}`, this.weights);
    this.held = new Float32Array(reach - 1);
    this.at = (reach - 1) * up;
  }

  push(piece: Float32Array): Float32Array<ArrayBuffer> {
    const { up, down, reach, weights } = this;
    const all = new Float32Array(this.held.length + piece.length);
    all.set(this.held);
    all.set(piece, this.held.length);
    // An output needs `reach` inputs after it, so the last few wait for the next piece.
    const end = (all.length - reach) * up;
    const out = new Float32Array(Math.max(0, Math.ceil((end - this.at) / down)));
    for (let n = 0; n < out.length; n++, this.at += down) {
      const from = Math.floor(this.at / up) - reach + 1;
      const row = (this.at % up) * reach * 2;
      let sum = 0;
      for (let k = 0; k < reach * 2; k++) sum += all[from + k] * weights[row + k];
      out[n] = sum;
    }
    const spent = Math.min(all.length, Math.floor(this.at / up) - reach + 1);
    this.held = all.slice(spent);
    this.at -= spent * up;
    return out;
  }

  /** Whatever is still waiting, at the end of the stream. */
  flush = () => this.push(new Float32Array(this.reach));
}
