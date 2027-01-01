// V3 영상의 소리를 시각표에서 합성한다. 외부 음원이 없어 사용권 문제가 없다.
// 악기와 잔향은 soundtrack-v2.cjs와 같고 편곡만 다르다.
const fs = require('fs');

const SR = 48000;
const TAU = Math.PI * 2;

function build(tl) {
  const N = Math.ceil((tl.duration + 0.5) * SR);
  const L = new Float32Array(N), R = new Float32Array(N);        // music bus
  const fxL = new Float32Array(N), fxR = new Float32Array(N);    // UI / impact bus
  const verbL = new Float32Array(N), verbR = new Float32Array(N); // reverb send
  const duck = new Float32Array(N).fill(1);                      // sidechain gain

  // Fixed tempo: the edit puts every cut on this beat grid (tl.beat seconds per beat).
  const B = tl.beat;
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const add = (bufL, bufR, t, fn, len, gain = 1, pan = 0, send = 0) => {
    const s0 = Math.floor(t * SR), n = Math.floor(len * SR);
    const gl = gain * Math.cos((pan + 1) * Math.PI / 4), gr = gain * Math.sin((pan + 1) * Math.PI / 4);
    for (let i = 0; i < n; i++) {
      const k = s0 + i; if (k < 0 || k >= N) continue;
      const v = fn(i / SR, i);
      bufL[k] += v * gl; bufR[k] += v * gr;
      if (send) { verbL[k] += v * gl * send; verbR[k] += v * gr * send; }
    }
  };
  const lp = (a) => { let y = 0; return (x) => (y += a * (x - y)); };
  const hp = (a) => { let y = 0, px = 0; return (x) => { y = a * (y + x - px); px = x; return y; }; };
  const saw = (ph) => 2 * (ph - Math.floor(ph + 0.5));
  const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);

  // ---------- drums ----------
  const kick = (t, g = 1) => {
    add(L, R, t, (x) => {
      // Pitch sweeps 155 Hz -> 45 Hz; phase is the integral of that sweep.
      const ph = 45 * x + (110 / 28) * (1 - Math.exp(-x * 28));
      return Math.sin(TAU * ph) * Math.exp(-x * 7) + (x < 0.004 ? rnd() * 0.4 * (1 - x / 0.004) : 0);
    }, 0.45, 0.9 * g);
    const s0 = Math.floor(t * SR);
    for (let i = 0; i < 0.3 * SR; i++) {
      const k = s0 + i; if (k >= N) break;
      const x = i / SR;
      duck[k] = Math.min(duck[k], 1 - 0.65 * Math.exp(-x * 12) * (x < 0.005 ? x / 0.005 : 1));
    }
  };
  const clap = (t, g = 1) => {
    const f = hp(0.92), f2 = lp(0.35);
    add(L, R, t, (x) => {
      const burst = x < 0.03 ? (Math.floor(x / 0.009) % 2 === 0 ? 1 : 0.3) : 1;
      return f2(f(rnd())) * Math.exp(-x * 22) * burst;
    }, 0.25, 0.42 * g, 0, 0.35);
  };
  const hat = (t, open = false, g = 1, pan = 0.15) => {
    const f = hp(0.6);
    add(L, R, t, (x) => f(rnd()) * Math.exp(-x * (open ? 14 : 70)), open ? 0.3 : 0.06, (open ? 0.12 : 0.16) * g, pan);
  };

  // ---------- tonal ----------
  const bassNote = (t, m, len) => {
    const f = midi(m), l1 = lp(0.06), l2 = lp(0.06);
    add(L, R, t, (x) => {
      const env = Math.min(1, x / 0.004) * Math.exp(-x * 3.5);
      const v = saw(f * x) * 0.6 + Math.sin(TAU * f * x) * 0.8;
      return l2(l1(v)) * 2.2 * env;
    }, len, 0.34);
  };
  const padChord = (t, notes, len, g = 1, bright = 0.03) => {
    notes.forEach((m, n) => {
      [-0.09, 0.09].forEach((det, j) => {
        const f = midi(m + 12) * Math.pow(2, det / 12), l = lp(bright);
        const pan = j === 0 ? -0.6 : 0.6;
        add(L, R, t, (x) => {
          const env = Math.min(1, x / 0.6) * Math.min(1, (len - x) / 0.5);
          return l(saw(f * x + n * 0.13)) * env;
        }, len, 0.07 * g, pan, 0.5);
      });
    });
  };
  const pluck = (t, m, g = 1, pan = 0, bright = 0.25) => {
    const f = midi(m);
    let y = 0;
    add(L, R, t, (x) => {
      const a = bright * Math.exp(-x * 18) + 0.02;
      y += a * (saw(f * x) + 0.5 * saw(f * 2.005 * x) - y);
      return y * Math.exp(-x * 7);
    }, 0.4, 0.2 * g, pan, 0.25);
  };
  const bell = (t, m, g = 1, pan = 0) => {
    const f = midi(m);
    add(fxL, fxR, t, (x) => (Math.sin(TAU * f * x) + 0.35 * Math.sin(TAU * f * 2.76 * x) * Math.exp(-x * 6)) * Math.exp(-x * 4.5) * Math.min(1, x / 0.002),
      1.2, 0.16 * g, pan, 0.45);
  };

  // ---------- fx ----------
  const whoosh = (t, len = 0.5, g = 1) => {
    let y = 0;
    add(fxL, fxR, t - len * 0.6, (x) => {
      const p = x / len, a = 0.02 + 0.25 * Math.sin(Math.PI * p);
      y += a * (rnd() - y);
      return y * Math.sin(Math.PI * p);
    }, len, 0.35 * g, 0, 0.4);
  };
  const keyTick = (t) => {
    const f = hp(0.3);
    const pitch = 2400 + 450 * (rnd() + 1);
    add(fxL, fxR, t, (x) => (f(rnd()) * 0.6 + Math.sin(TAU * pitch * x) * 0.3) * Math.exp(-x * 320), 0.03, 0.25, rnd() * 0.15);
  };
  const mouseClick = (t) => {
    const f = hp(0.4);
    add(fxL, fxR, t, (x) => (f(rnd()) * 0.7 + Math.sin(TAU * 1500 * x) * 0.5) * Math.exp(-x * 260), 0.04, 0.35);
    add(fxL, fxR, t + 0.07, (x) => f(rnd()) * 0.5 * Math.exp(-x * 400), 0.03, 0.2);
  };

  // ---------- arrangement (v3: a steady train-like pulse; every color change gets its own note) ----------
  const grooveEnd = tl.cuts[5], start = tl.cuts[0];
  const CHORD = [[52, 55, 59, 62, 66], [48, 52, 55, 59, 62], [43, 50, 55, 59, 66], [50, 54, 57, 61, 64]]; // Em9 Cmaj9 G D
  const ROOT = [28, 24, 31, 26];
  const bar = (t) => ((Math.floor((t - 1) / (4 * B)) % 4) + 4) % 4;
  // Opening: the line leaves, runs and lands.
  padChord(0, CHORD[0].slice(0, 4), 1.2, 0.9, 0.02);
  pluck(0.08, 64, 1, -0.5, 0.3);
  whoosh(0.8, 0.8, 0.9);
  for (let i = 0; i < 6; i++) pluck(0.4 + i * 0.1, 64 + [0, 3, 7, 10, 12, 15][i], 0.45, -0.5 + i * 0.2, 0.2);
  padChord(1, CHORD[1].slice(0, 4), 2.2, 1, 0.025);
  for (let t = start; t < grooveEnd - 1e-6; t += B) {
    const n = Math.round((t - start) / B), fill = tl.cuts.some((c) => c - t > 0 && c - t <= B + 1e-6);
    kick(t, 0.5);
    if (n % 2 === 1) clap(t, 0.26);
    for (let s = 0; s < 4; s++) hat(t + (s * B) / 4, s === 2, [0.42, 0.2, 0.3, 0.2][s], s % 2 ? 0.35 : -0.25);
    if (fill) [0.5, 0.75].forEach((f) => clap(t + f * B, 0.16));
    bassNote(t, ROOT[bar(t)] + 12, B * 0.45);
    bassNote(t + B / 2, ROOT[bar(t)] + (n % 4 === 3 ? 19 : 12), B * 0.45);
    const c = CHORD[bar(t)];
    pluck(t + B / 2, c[2 + (n % 3)] + 12, 0.26, n % 2 ? 0.5 : -0.5, 0.1);
  }
  for (let t = start; t < grooveEnd; t += 4 * B) padChord(t, CHORD[bar(t)].slice(0, 4), Math.min(4 * B, grooveEnd - t) + 0.1, 0.62, 0.022);
  tl.cuts.slice(1).forEach((t) => { whoosh(t, 0.4, 0.5); hat(t, true, 0.7, 0); });
  tl.tabs.forEach((t, i) => { pluck(t, [64, 67, 71, 74][i], 1.1, -0.45 + i * 0.3, 0.35); pluck(t, [64, 67, 71, 74][i] + 12, 0.5, 0.45 - i * 0.3, 0.3); });
  tl.layout.forEach((t) => { pluck(t, 76, 0.9, -0.3, 0.3); pluck(t + 0.12, 71, 0.9, 0.3, 0.3); });
  // Close: three short statements, then the name on a held chord.
  tl.nos.forEach((t, i) => { kick(t, 0.5); pluck(t, [64, 67, 71][i], 1.3, (i - 1) * 0.4, 0.35); pluck(t, [64, 67, 71][i] + 12, 0.6, (1 - i) * 0.4, 0.3); });
  [0, 1, 2, 3].forEach((i) => pluck(27 + i * 0.25, [67, 71, 74, 78][i], 0.7, -0.45 + i * 0.3, 0.25));
  padChord(grooveEnd, CHORD[1].slice(0, 4), tl.name - grooveEnd + 0.3, 0.8, 0.022);
  padChord(tl.name, [43, 50, 55, 59, 66], tl.duration - tl.name + 0.4, 1.2, 0.026);
  bassNote(tl.name, 31, tl.duration - tl.name);
  kick(tl.name, 0.6);
  bell(tl.name + 0.02, 83, 1, -0.2); bell(tl.name + 0.27, 90, 0.8, 0.2);
  [0, 1, 2, 3].forEach((i) => pluck(tl.name + 0.5 + i * 0.25, [67, 71, 74, 79][i], 0.55, 0.45 - i * 0.3, 0.2));

  // ---------- UI sound effects ----------
  tl.keys.forEach(keyTick);
  tl.clicks.forEach(mouseClick);
  tl.success.forEach((t) => { whoosh(t + 0.1, 0.5, 0.4); bell(t, 83, 0.9, -0.2); bell(t + 0.1, 90, 0.75, 0.2); });
  tl.failure.forEach((t) => { bell(t, 74, 0.8); bell(t + 0.13, 69, 0.8); });

  // ---------- mix ----------
  // Sidechain the music bus to the kick, keep a quieter bed under the footage so UI ticks read.
  for (let k = 0; k < N; k++) {
    const t = k / SR;
    const bed = t < start ? 3 : t < grooveEnd ? 0.72 : 1.7; // 리듬이 없는 시작과 끝이 묻히지 않게 한다
    L[k] *= duck[k] * bed; R[k] *= duck[k] * bed;
    verbL[k] *= duck[k]; verbR[k] *= duck[k];
  }
  const [rvL, rvR] = reverb(verbL, verbR);
  const outL = new Float32Array(N), outR = new Float32Array(N);
  const fadeStart = tl.duration - 1.2;
  for (let k = 0; k < N; k++) {
    const t = k / SR;
    const fade = t > fadeStart ? Math.max(0, 1 - (t - fadeStart) / 1.2) : 1;
    const fadeIn = Math.min(1, t / 0.05);
    outL[k] = (L[k] + fxL[k] + rvL[k] * 0.3) * fade * fadeIn;
    outR[k] = (R[k] + fxR[k] + rvR[k] * 0.3) * fade * fadeIn;
  }
  // Soft clip; final loudness is set by ffmpeg loudnorm.
  let peak = 0;
  for (let k = 0; k < N; k++) peak = Math.max(peak, Math.abs(outL[k]), Math.abs(outR[k]));
  const pre = 0.9 / (peak || 1) * 1.4;
  for (let k = 0; k < N; k++) { outL[k] = Math.tanh(outL[k] * pre) * 0.89; outR[k] = Math.tanh(outR[k] * pre) * 0.89; }
  return [outL.subarray(0, Math.floor(tl.duration * SR)), outR.subarray(0, Math.floor(tl.duration * SR))];
}

// Freeverb-style: parallel damped combs into series allpasses, decorrelated per channel.
function reverb(inL, inR) {
  const run = (input, spread) => {
    const out = new Float32Array(input.length);
    const combs = [1557, 1617, 1491, 1422, 1277, 1356, 1188, 1116].map((d) => ({ buf: new Float32Array(Math.round((d + spread) * 48 / 44.1)), i: 0, store: 0 }));
    const aps = [556, 441, 341, 225].map((d) => ({ buf: new Float32Array(Math.round((d + spread) * 48 / 44.1)), i: 0 }));
    const fb = 0.86, damp = 0.3;
    for (let n = 0; n < input.length; n++) {
      const x = input[n] * 0.015;
      let s = 0;
      for (const c of combs) {
        const y = c.buf[c.i];
        c.store = y * (1 - damp) + c.store * damp;
        c.buf[c.i] = x + c.store * fb;
        c.i = (c.i + 1) % c.buf.length;
        s += y;
      }
      for (const a of aps) {
        const b = a.buf[a.i];
        a.buf[a.i] = s + b * 0.5;
        s = b - s;
        a.i = (a.i + 1) % a.buf.length;
      }
      out[n] = s;
    }
    return out;
  };
  return [run(inL, 0), run(inR, 23)];
}

function writeWav(path, chans) {
  const n = chans[0].length, bytes = n * 2 * 2;
  const buf = Buffer.alloc(44 + bytes);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + bytes, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(bytes, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, chans[0][i])) * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, chans[1][i])) * 32767), 46 + i * 4);
  }
  fs.writeFileSync(path, buf);
}

function renderSoundtrack(timeline, out) {
  writeWav(out, build(timeline));
  return out;
}

module.exports = { renderSoundtrack };

if (require.main === module) {
  const [tlPath, out] = process.argv.slice(2);
  renderSoundtrack(JSON.parse(fs.readFileSync(tlPath, 'utf8')), out);
  console.log('wrote', out);
}
