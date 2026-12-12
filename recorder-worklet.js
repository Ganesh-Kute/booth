// Runs on the audio thread. Copies the mic exactly as it arrives (no processing) and tags every piece with its
// context frame number, so the page knows to the sample when each piece was heard relative to the beat.
class BoothRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false; this.buf = new Float32Array(4096); this.n = 0; this.start = 0; this.pk = 0; this.blocks = 0;
    this.port.onmessage = (e) => {
      if (e.data === "start") { this.on = true; this.n = 0; }
      else if (e.data === "stop") { this.flush(); this.on = false; this.port.postMessage({ type: "stopped" }); }
    };
  }
  flush() {
    if (this.n) { this.port.postMessage({ type: "data", frame: this.start, data: this.buf.slice(0, this.n) }); this.n = 0; }
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0], len = ch ? ch.length : 128;
    if (ch) for (let i = 0; i < len; i++) { const a = ch[i] < 0 ? -ch[i] : ch[i]; if (a > this.pk) this.pk = a; }
    if (++this.blocks >= 8) { this.port.postMessage({ type: "meter", peak: this.pk }); this.pk = 0; this.blocks = 0; }
    if (this.on) {
      if (this.n + len > this.buf.length) this.flush();
      if (this.n === 0) this.start = currentFrame;
      if (ch) this.buf.set(ch, this.n); else this.buf.fill(0, this.n, this.n + len);   // no input = silence, time keeps going
      this.n += len;
      if (this.n >= this.buf.length) this.flush();
    }
    return true;
  }
}
registerProcessor("booth-recorder", BoothRecorder);
