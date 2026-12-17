class RicoPcm16Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    // 64 ms frames (~15 WS packets/sec) — eliminates WebView2 main-thread queue jitter
    // during video playback while keeping ultra-snappy speech turn latency.
    this.chunkSamples = Math.max(640, Math.round(sampleRate * 0.064));
    this.buffer = new Float32Array(this.chunkSamples);
    this.offset = 0;
    // 1st-order ~85 Hz high-pass filter removes fan hum & speaker low-frequency bleed
    const rc = 1 / (2 * Math.PI * 85);
    const dt = 1 / sampleRate;
    this.hpAlpha = rc / (rc + dt);
    this.prevIn = 0;
    this.prevOut = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    const alpha = this.hpAlpha;
    let prevIn = this.prevIn;
    let prevOut = this.prevOut;

    for (let i = 0; i < channel.length; i++) {
      const x = channel[i];
      const y = alpha * (prevOut + x - prevIn);
      prevIn = x;
      prevOut = y;
      this.buffer[this.offset++] = y;
      if (this.offset >= this.chunkSamples) {
        this.flush();
      }
    }

    this.prevIn = prevIn;
    this.prevOut = prevOut;
    return true;
  }

  flush() {
    const src = this.buffer;
    const len = this.offset;
    this.offset = 0;

    let sumSq = 0;
    for (let i = 0; i < len; i += 2) {
      sumSq += src[i] * src[i];
    }
    const rms = Math.sqrt(sumSq / Math.max(1, len / 2));

    const ratio = sampleRate / this.targetRate;
    const outLength = Math.max(1, Math.floor(len / ratio));
    const pcm = new Int16Array(outLength);

    if (Math.abs(ratio - 1) < 0.001) {
      for (let i = 0; i < outLength; i++) {
        const s = Math.max(-1, Math.min(1, src[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
    } else {
      // Linear-interpolation resampling preserves crisp speech consonants ("scroll", "pause")
      const maxIdx = len - 1;
      for (let outIdx = 0; outIdx < outLength; outIdx++) {
        const pos = outIdx * ratio;
        const i0 = Math.min(maxIdx, Math.floor(pos));
        const i1 = Math.min(maxIdx, i0 + 1);
        const frac = pos - i0;
        const sample = src[i0] + (src[i1] - src[i0]) * frac;
        const clamped = Math.max(-1, Math.min(1, sample));
        pcm[outIdx] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      }
    }

    this.port.postMessage({ pcm: pcm.buffer, rms }, [pcm.buffer]);
  }
}

registerProcessor("rico-pcm16-processor", RicoPcm16Processor);
