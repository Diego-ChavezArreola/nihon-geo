import { MPEGDecoder } from 'mpg123-decoder';

// Short names have very different amounts of silence. Measure 20 ms frames of
// active speech, excluding frames more than 30 dB below the strongest one.
export function measure(samples, rate) {
  if (!rate || samples.length < rate * 0.2) throw new Error('missing or truncated audio');
  const frame = Math.round(rate / 50);
  const power = [];
  let peak = 0;
  for (let i = 0; i < samples.length; i += frame) {
    let sum = 0;
    for (let j = i; j < Math.min(i + frame, samples.length); j++) {
      const x = samples[j];
      peak = Math.max(peak, Math.abs(x));
      sum += x * x;
    }
    power.push(sum / frame);
  }
  if (!Number.isFinite(peak) || peak >= 0.98) throw new Error('clipping or invalid samples');
  const loudest = Math.max(...power);
  const active = power.filter(x => x > loudest / 1000);
  if (active.length < 5 || peak < 0.02) throw new Error('silent or too short');
  const rms = Math.sqrt(active.reduce((sum, x) => sum + x, 0) / active.length);
  if (Math.max(...power.slice(-5)) > 4 * Math.max(...power.slice(0, -5))) {
    throw new Error('loud burst in final 100 ms');
  }
  if (rms < 0.012 || rms > 0.16 || peak > 0.8) throw new Error('abnormal speech level');
  // Never amplify quiet clips. Use a second limit to leave headroom for peaks.
  const gain = Math.floor(10000 * Math.min(1, 0.045 / rms, 0.45 / peak)) / 10000;
  return { rms, peak, gain };
}

export async function decodeClip(bytes) {
  const decoder = new MPEGDecoder();
  await decoder.ready;
  try {
    const { channelData, sampleRate, errors } = decoder.decode(bytes);
    if (errors.length || !channelData[0]?.length) throw new Error('MP3 decode failed');
    // The decoder duplicates mono to both channels. Reject unexpected stereo content.
    if (channelData[1]?.some((x, i) => x !== channelData[0][i])) throw new Error('expected mono speech');
    return measure(channelData[0], sampleRate);
  } finally {
    decoder.free();
  }
}
