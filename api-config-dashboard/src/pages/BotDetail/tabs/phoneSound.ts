/** How a voice sounds to a caller: phone networks carry 8 kHz G.711 mu-law audio, roughly 300 to 3,400 Hz. */
const RATE = 8000;
const MU = 255;

function muLaw(sample: number) {
  const x = Math.max(-1, Math.min(1, sample));
  const compressed = Math.sign(x) * Math.log1p(MU * Math.abs(x)) / Math.log1p(MU);
  const quantized = Math.round(compressed * 127) / 127;  // the 8 bits a phone line keeps
  return Math.sign(quantized) * ((1 + MU) ** Math.abs(quantized) - 1) / MU;
}

function wav(samples: Float32Array) {
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (offset: number, value: string) => [...value].forEach((c, i) => data.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF"); data.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE"); text(12, "fmt ");
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true); data.setUint32(24, RATE, true);
  data.setUint32(28, RATE * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
  text(36, "data"); data.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => data.setInt16(44 + i * 2, Math.round(muLaw(sample) * 32767), true));
  return new Blob([data.buffer], { type: "audio/wav" });
}

/** The sample as it would reach a caller on a phone line. */
export async function phoneSound(audio: Blob): Promise<Blob> {
  const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await audio.arrayBuffer());
  const line = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * RATE)), RATE);
  const source = line.createBufferSource();
  source.buffer = decoded;
  const low = line.createBiquadFilter();
  low.type = "highpass";
  low.frequency.value = 300;
  const high = line.createBiquadFilter();
  high.type = "lowpass";
  high.frequency.value = 3400;
  source.connect(low).connect(high).connect(line.destination);
  source.start();
  return wav((await line.startRendering()).getChannelData(0));
}
