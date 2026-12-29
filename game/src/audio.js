// Synthesized sound for Lantern Rink Curling — WebAudio only, no audio files.
// Everything is created lazily on the first user gesture so browsers never
// block us, and every entry point is a no-op while muted or unavailable.

let ctx = null;
let master = null;
let muted = false;
let rumble = null; // { source, gain, filter }
let sweepNode = null;

function ensure() {
  if (ctx) {
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return true;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return false;
  try {
    ctx = new AC();
  } catch {
    return false;
  }
  master = ctx.createGain();
  master.gain.value = muted ? 0 : 0.85;
  master.connect(ctx.destination);
  return true;
}

function noiseBuffer(seconds = 2) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    // Pinkish noise: integrate white noise a little so rumbles feel low.
    const white = Math.random() * 2 - 1;
    last = last * 0.72 + white * 0.28;
    data[i] = last * 2.4;
  }
  return buf;
}

let sharedNoise = null;
function noise() {
  if (!sharedNoise) sharedNoise = noiseBuffer(2.5);
  return sharedNoise;
}

export function unlockAudio() {
  ensure();
}

export function setMuted(value) {
  muted = !!value;
  if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : 0.85, ctx.currentTime, 0.02);
  return muted;
}

export function isMuted() {
  return muted;
}

// A short granite-on-granite clack; strength 0..1 scales volume and pitch.
export function clack(strength = 0.6) {
  if (!ensure() || muted) return;
  const t = ctx.currentTime;
  const s = Math.min(1, Math.max(0.05, strength));
  const src = ctx.createBufferSource();
  src.buffer = noise();
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 1900 + s * 1400;
  bp.Q.value = 7;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.5 * s, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
  src.connect(bp).connect(g).connect(master);
  src.start(t, Math.random() * 1.5);
  src.stop(t + 0.16);
  // A woody body knock underneath the click.
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(320 + s * 160, t);
  osc.frequency.exponentialRampToValueAtTime(140, t + 0.09);
  const og = ctx.createGain();
  og.gain.setValueAtTime(0.22 * s, t);
  og.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
  osc.connect(og).connect(master);
  osc.start(t);
  osc.stop(t + 0.11);
}

// Continuous stone rumble while anything slides; call with speed each frame,
// speed 0 (or stopRumble) fades it out.
export function setRumble(speed) {
  if (!ctx || muted) return;
  if (speed > 12) {
    if (!rumble) {
      const src = ctx.createBufferSource();
      src.buffer = noise();
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 420;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(master);
      src.start();
      rumble = { src, gain, filter };
    }
    const t = ctx.currentTime;
    const level = Math.min(0.16, 0.03 + speed / 2600);
    rumble.gain.gain.setTargetAtTime(level, t, 0.08);
    rumble.filter.frequency.setTargetAtTime(300 + speed * 1.1, t, 0.1);
  } else if (rumble) {
    rumble.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.09);
  }
}

export function stopRumble() {
  setRumble(0);
}

// Broom swish: band-passed noise whose level follows sweeping intensity.
export function setSweep(intensity) {
  if (!ctx || muted) return;
  if (intensity > 0.03) {
    if (!sweepNode) {
      const src = ctx.createBufferSource();
      src.buffer = noise();
      src.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2600;
      bp.Q.value = 0.9;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(bp).connect(gain).connect(master);
      src.start();
      sweepNode = { src, gain, bp };
    }
    const t = ctx.currentTime;
    sweepNode.gain.gain.setTargetAtTime(Math.min(0.11, intensity * 0.11), t, 0.05);
    sweepNode.bp.frequency.setTargetAtTime(2100 + intensity * 1300, t, 0.06);
  } else if (sweepNode) {
    sweepNode.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.06);
  }
}

function tone(freq, at, dur, gainValue, type = 'triangle') {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.value = freq;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(gainValue, at + 0.02);
  g.gain.exponentialRampToValueAtTime(0.001, at + dur);
  osc.connect(g).connect(master);
  osc.start(at);
  osc.stop(at + dur + 0.05);
}

// Small crowd cheer + a warm two-note chime when points are scored.
export function cheer(big = false) {
  if (!ensure() || muted) return;
  const t = ctx.currentTime;
  const src = ctx.createBufferSource();
  src.buffer = noise();
  src.loop = true;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(900, t);
  bp.frequency.linearRampToValueAtTime(1500, t + 0.35);
  bp.Q.value = 0.55;
  const g = ctx.createGain();
  const peak = big ? 0.2 : 0.12;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.22);
  g.gain.exponentialRampToValueAtTime(0.001, t + (big ? 2.2 : 1.3));
  src.connect(bp).connect(g).connect(master);
  src.start(t);
  src.stop(t + 2.4);
  tone(659.25, t + 0.05, 0.5, 0.08);
  tone(987.77, t + 0.22, 0.7, 0.08);
  if (big) tone(1318.5, t + 0.42, 0.9, 0.07);
}

export function uiClick() {
  if (!ensure() || muted) return;
  tone(880, ctx.currentTime, 0.09, 0.05, 'sine');
}

export function releaseWhoosh() {
  if (!ensure() || muted) return;
  const t = ctx.currentTime;
  const src = ctx.createBufferSource();
  src.buffer = noise();
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = 1.4;
  bp.frequency.setValueAtTime(500, t);
  bp.frequency.exponentialRampToValueAtTime(1800, t + 0.28);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.09, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
  src.connect(bp).connect(g).connect(master);
  src.start(t, Math.random());
  src.stop(t + 0.4);
}
