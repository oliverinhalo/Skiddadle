// Runs on the sound thread, where being late is heard, so it does no more than hand the microphone over in pieces.
class Mic extends AudioWorkletProcessor {
  piece = new Float32Array(1024);
  filled = 0;
  open = true;

  constructor() {
    super();
    this.port.onmessage = () => (this.open = false);
  }

  process([[sound]]) {
    if (sound) {
      for (const sample of sound) {
        this.piece[this.filled++] = sample;
        if (this.filled < this.piece.length) continue;
        this.port.postMessage(this.piece, [this.piece.buffer]);
        this.piece = new Float32Array(1024);
        this.filled = 0;
      }
    }
    return this.open;
  }
}
registerProcessor('mic', Mic);
