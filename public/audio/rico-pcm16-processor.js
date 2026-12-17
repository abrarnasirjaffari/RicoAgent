class RicoPcm16Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.chunkSamples = Math.max(320, Math.round(sampleRate * 0.028));
    this.buffer = new Float32Array(this.chunkSamples);
    this.offset = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    let i = 0;
    while (i < channel.length) {
      const copyLen = Math.min(channel.length - i, this.chunkSamples - this.offset);
      this.buffer.set(channel.subarray(i, i + copyLen), this.offset);
      this.offset += copyLen;
      i += copyLen;

      if (this.offset >= this.chunkSamples) {
        this.flush();
      }
    }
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
    const outLength = Math.max(1, Math.round(len / ratio));
    const pcm = new Int16Array(outLength);

    if (Math.abs(ratio - 1) < 0.001) {
      for (let i = 0; i < len; i++) {
        const s = Math.max(-1, Math.min(1, src[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
    } else {
      let outIdx = 0;
      let inIdx = 0;
      while (outIdx < outLength) {
        const nextIdx = Math.min(len, Math.round((outIdx + 1) * ratio));
        let acc = 0;
        let count = 0;
        for (let k = inIdx; k < nextIdx; k++) {
          acc += src[k];
          count++;
        }
        const s = count > 0 ? Math.max(-1, Math.min(1, acc / count)) : 0;
        pcm[outIdx] = s < 0 ? s * 0x8000 : s * 0x7fff;
        outIdx++;
        inIdx = nextIdx;
      }
    }

    this.port.postMessage({ pcm: pcm.buffer, rms }, [pcm.buffer]);
  }
}

registerProcessor("rico-pcm16-processor", RicoPcm16Processor);
