import { VOICE } from '../shared/protocol';

/** IMA ADPCM: each sample is a guess from the one before, and 4 bits that say how far off the guess was. */
const STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
  130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060,
  1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132,
  7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
/** Big misses make the next step bigger, small ones make it smaller. */
const MOVES = [-1, -1, -1, -1, 2, 4, 6, 8];
const HEAD = 4;

const within = (v: number, min: number, max: number) => (v < min ? min : v > max ? max : v);
const whole = (sample: number) => Math.round(within(sample || 0, -1, 1) * 32767);

/** Where both ends have got to. They stay in step because both work it out from the codes alone. */
class Guess {
  constructor(public value: number, public index: number) {}

  take(code: number) {
    const step = STEPS[this.index];
    let by = step >> 3;
    if (code & 4) by += step;
    if (code & 2) by += step >> 1;
    if (code & 1) by += step >> 2;
    this.value = within(this.value + (code & 8 ? -by : by), -32768, 32767);
    this.index = within(this.index + MOVES[code & 7], 0, 88);
  }

  /** The code that lands nearest to `sample`. */
  codeFor(sample: number): number {
    let step = STEPS[this.index];
    let off = sample - this.value;
    let code = 0;
    if (off < 0) {
      code = 8;
      off = -off;
    }
    for (const bit of [4, 2, 1]) {
      if (off >= step) {
        code |= bit;
        off -= step;
      }
      step >>= 1;
    }
    return code;
  }
}

/** Packs one person's voice, frame after frame. The step size carries over, so that no frame starts out rough. */
export class Packer {
  private index = 0;

  /** Samples from -1 to 1, up to `VOICE.frame` of them. */
  pack(samples: Float32Array): Uint8Array<ArrayBuffer> {
    const first = whole(samples[0]);
    const guess = new Guess(first, this.index);
    const out = new Uint8Array(HEAD + Math.ceil((samples.length - 1) / 2));
    new DataView(out.buffer).setInt16(0, first, true);
    out[2] = this.index;
    for (let i = 1; i < samples.length; i++) {
      const code = guess.codeFor(whole(samples[i]));
      guess.take(code);
      out[HEAD + ((i - 1) >> 1)] |= i % 2 ? code : code << 4;
    }
    this.index = guess.index;
    return out;
  }
}

/** Every frame says where it starts, so one that goes missing spoils nothing after it. */
export function unpack(frame: Uint8Array): Float32Array<ArrayBuffer> {
  if (frame.length < HEAD) return new Float32Array(0);
  const guess = new Guess(new DataView(frame.buffer, frame.byteOffset).getInt16(0, true), within(frame[2], 0, 88));
  // The last half byte of a full frame is only there to fill it up.
  const out = new Float32Array(Math.min(VOICE.frame, 1 + (frame.length - HEAD) * 2));
  out[0] = guess.value / 32768;
  for (let i = 1; i < out.length; i++) {
    const both = frame[HEAD + ((i - 1) >> 1)];
    guess.take(i % 2 ? both & 15 : both >> 4);
    out[i] = guess.value / 32768;
  }
  return out;
}
