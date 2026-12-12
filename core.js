// booth core: pure functions, no browser APIs. The page and the node tests both import this file.
export const APP_VERSION = "1.1.0";

// ------------------------------------------------------------------ small helpers
export const db = (x) => 20 * Math.log10(x + 1e-12);
export function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
export function safeName(s) {
  const t = String(s || "take").normalize("NFKD").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 40);
  return t || "take";
}
export function fmtTime(s) {
  if (!isFinite(s)) return "–";
  const neg = s < 0; s = Math.abs(s);
  const m = Math.floor(s / 60), r = s - 60 * m;
  return `${neg ? "-" : ""}${m}:${r.toFixed(1).padStart(4, "0")}`;
}

// ------------------------------------------------------------------ CRC32 + ZIP (stored, no compression: WAV barely compresses)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(bytes, prev = 0) {
  let c = ~prev >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

// files: [{name, data: Uint8Array}] -> array of Uint8Array parts (make a Blob from them; nothing is copied twice)
export function zipParts(files, date = new Date()) {
  const enc = new TextEncoder(), parts = [], central = [];
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name), size = f.data.length, crc = crc32(f.data);
    if (offset + 30 + name.length + size > 0xfffffff0) throw new Error("Export is over 4 GB: export fewer takes at a time.");
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, time, true); h.setUint16(12, day, true); h.setUint32(14, crc, true);
    h.setUint32(18, size, true); h.setUint32(22, size, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    parts.push(new Uint8Array(h.buffer), name, f.data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true); c.setUint16(12, time, true); c.setUint16(14, day, true); c.setUint32(16, crc, true);
    c.setUint32(20, size, true); c.setUint32(24, size, true); c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + size;
  }
  const cdSize = central.reduce((a, p) => a + p.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, cdSize, true); e.setUint32(16, offset, true);
  return [...parts, ...central, new Uint8Array(e.buffer)];
}
export function concatBytes(parts) {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ------------------------------------------------------------------ WAV: 24-bit PCM mono
export function encodeWav(x, sr) {
  const n = x.length, dataBytes = 3 * n, pad = dataBytes & 1;               // RIFF chunks must be an even size
  const u = new Uint8Array(44 + dataBytes + pad), v = new DataView(u.buffer);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) u[o + i] = s.charCodeAt(i); };
  str(0, "RIFF"); v.setUint32(4, 36 + dataBytes + pad, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 3, true); v.setUint16(32, 3, true); v.setUint16(34, 24, true);
  str(36, "data"); v.setUint32(40, dataBytes, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    const s = x[i] > 1 ? 1 : x[i] < -1 ? -1 : x[i];
    let q = Math.round(s * 8388607); if (q < 0) q += 0x1000000;
    u[o++] = q & 255; u[o++] = (q >> 8) & 255; u[o++] = (q >> 16) & 255;
  }
  return u;
}
export function parseWav(u) {
  const v = new DataView(u.buffer, u.byteOffset, u.byteLength), tag = (o) => String.fromCharCode(...u.subarray(o, o + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a WAV");
  let o = 12, fmt = null, data = null;
  while (o + 8 <= u.length) {
    const id = tag(o), size = v.getUint32(o + 4, true);
    if (id === "fmt ") fmt = { format: v.getUint16(o + 8, true), channels: v.getUint16(o + 10, true), sampleRate: v.getUint32(o + 12, true), bits: v.getUint16(o + 22, true) };
    if (id === "data") data = { start: o + 8, size };
    o += 8 + size + (size & 1);
  }
  if (!fmt || !data || fmt.bits !== 24 || fmt.channels !== 1) throw new Error("expected 24-bit mono WAV");
  const n = data.size / 3, x = new Float32Array(n);
  for (let i = 0, p = data.start; i < n; i++, p += 3) { let q = u[p] | (u[p + 1] << 8) | (u[p + 2] << 16); if (q & 0x800000) q -= 0x1000000; x[i] = q / 8388607; }
  return { sampleRate: fmt.sampleRate, samples: x };
}

// ------------------------------------------------------------------ FFT, correlation
export function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (2 * Math.PI / len) * (inverse ? 1 : -1), half = len >> 1;
    const wr = new Float64Array(half), wi = new Float64Array(half);
    for (let k = 0; k < half; k++) { wr[k] = Math.cos(ang * k); wi[k] = Math.sin(ang * k); }
    for (let i = 0; i < n; i += len) for (let k = 0; k < half; k++) {
      const a = i + k, b = a + half, tr = re[b] * wr[k] - im[b] * wi[k], ti = re[b] * wi[k] + im[b] * wr[k];
      re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
// corr[l] = sum_k sig[l + k] * tpl[k]  for l = 0 .. sig.length - 1  (tpl found in sig, delayed by l)
export function xcorr(sig, tpl) {
  let n = 1; while (n < sig.length + tpl.length) n <<= 1;
  const ar = new Float64Array(n), ai = new Float64Array(n), br = new Float64Array(n), bi = new Float64Array(n);
  ar.set(sig); br.set(tpl);
  fft(ar, ai); fft(br, bi);
  for (let i = 0; i < n; i++) { const r = ar[i] * br[i] + ai[i] * bi[i], m = ai[i] * br[i] - ar[i] * bi[i]; ar[i] = r; ai[i] = m; }
  fft(ar, ai, true);
  return ar.subarray(0, sig.length);
}
export function decimate(x, f) {
  if (f <= 1) return Float64Array.from(x);
  const n = Math.floor(x.length / f), y = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < f; j++) s += x[i * f + j]; y[i] = s / f; }
  return y;
}

// ------------------------------------------------------------------ delay check (latency calibration)
// A rising sweep: its correlation has one sharp peak, and it survives Bluetooth codecs better than a single click.
export function chirp(sr, durS = 0.03, f0 = 600, f1 = 6000) {
  const n = Math.round(durS * sr), x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr, ph = 2 * Math.PI * (f0 * t + ((f1 - f0) * t * t) / (2 * durS));
    x[i] = Math.sin(ph) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  }
  return x;
}
// clicks 1 s apart and a 0.7 s search window: an answer can never be the NEXT click (unambiguous up to 0.7 s of delay)
export const CAL = { count: 6, spacingS: 1.0, firstS: 0.5, maxLatencyS: 0.7 };
export function clickTrack(sr, tpl, { count, spacingS, firstS } = CAL, amp = 0.5) {
  const n = Math.round((firstS + spacingS * (count - 1) + 0.2) * sr) + tpl.length, x = new Float32Array(n), frames = [];
  for (let k = 0; k < count; k++) {
    const f = Math.round((firstS + k * spacingS) * sr); frames.push(f);
    for (let i = 0; i < tpl.length; i++) x[f + i] += amp * tpl[i];
  }
  return { signal: x, clickFrames: frames };
}
// rec: what the mic recorded; expected: where each click STARTED, as an index into rec (before any delay)
export function measureLatency(rec, sr, expected, tpl, maxLatencyS = CAL.maxLatencyS) {
  const c = xcorr(rec, tpl), lags = [], w = Math.round(maxLatencyS * sr);
  for (const e0 of expected) {
    const a = Math.round(e0), b = Math.min(c.length, a + w);
    if (a < 0 || b - a < 0.05 * sr) continue;
    let best = a, bv = 0;
    for (let i = a; i < b; i++) { const v = Math.abs(c[i]); if (v > bv) { bv = v; best = i; } }
    const win = Array.from(c.subarray(a, b), Math.abs).sort((p, q) => p - q), med = win[win.length >> 1] || 1e-12;
    if (db(bv / med) >= 24) lags.push(best - a);       // noise alone peaks ~16 dB over its median
  }
  const need = Math.ceil(expected.length * 0.6);
  if (lags.length < need) return { ok: false, found: lags.length, of: expected.length, reason: "Couldn't hear the clicks. Hold a headphone right on the mic, turn the volume up, and stay quiet." };
  const sorted = [...lags].sort((p, q) => p - q), med = sorted[sorted.length >> 1];
  const close = lags.filter((l) => Math.abs(l - med) <= 0.003 * sr);
  const spreadMs = ((Math.max(...close) - Math.min(...close)) / sr) * 1000;
  if (close.length < need) return { ok: false, found: close.length, of: expected.length, reason: "The clicks came back at different delays. Keep still and try again." };
  const mean = close.reduce((p, q) => p + q, 0) / close.length;
  return { ok: true, latencyMs: (mean / sr) * 1000, spreadMs, found: close.length, of: expected.length };
}

// ------------------------------------------------------------------ timing of a take
// Context frames: the beat started playing at frame beatStartFrame from beat time p0; capture started at recStartFrame;
// latencyFrames = round trip (out to your ears + mic back in). Sample i of the capture holds what you did while hearing
// beat time p0 + (recStartFrame + i - beatStartFrame - latencyFrames) / sr. Trim the part from before the beat was audible.
export function beatStartFor({ p0, recStartFrame, beatStartFrame, latencyFrames, sr }) {
  const trim = Math.max(0, beatStartFrame + latencyFrames - recStartFrame);
  return { trim, beatStart: p0 + (recStartFrame + trim - beatStartFrame - latencyFrames) / sr };
}
// chunks [{frame, data}] -> one continuous array; missing frames become silence so later audio stays on the beat
export function assemble(chunks) {
  if (!chunks.length) return { audio: new Float32Array(0), startFrame: null, gapFrames: 0 };
  const cs = [...chunks].sort((a, b) => a.frame - b.frame), start = cs[0].frame;
  const last = cs[cs.length - 1], total = last.frame + last.data.length - start;
  const audio = new Float32Array(total); let expect = start, gap = 0;
  for (const c of cs) {
    if (c.frame > expect) gap += c.frame - expect;
    audio.set(c.data, c.frame - start); expect = Math.max(expect, c.frame + c.data.length);
  }
  return { audio, startFrame: start, gapFrames: gap };
}

// ------------------------------------------------------------------ checks on a take
export function levelReport(x, sr) {
  let pk = 0, clip = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > pk) pk = a; if (a >= 0.99) clip++; }
  const h = Math.max(1, Math.round(0.05 * sr)), fr = [];
  for (let i = 0; i + h <= x.length; i += h) { let s = 0; for (let j = i; j < i + h; j++) s += x[j] * x[j]; fr.push(10 * Math.log10(s / h + 1e-20)); }
  fr.sort((a, b) => a - b);
  const q = (p) => (fr.length ? fr[Math.min(fr.length - 1, Math.floor(p * fr.length))] : -200);
  return { peakDb: db(pk), clipped: clip, loudDb: q(0.9), floorDb: q(0.1), seconds: x.length / sr };
}
// Is the beat in the mic? beatLater = the beat from (take's beat position + preS). Lag preS = exactly where the take
// says the beat is; residualMs = how far off the timing is (only measurable when the beat leaks into the mic).
export function bleedReport(rec, beatLater, sr, preS = 0.1, spanS = 0.4) {
  const f = Math.max(1, Math.round(sr / 8000)), srd = sr / f, r = decimate(rec, f), b = decimate(beatLater, f);
  const m = Math.min(b.length, r.length);
  if (m < srd * 0.5) return null;
  const bb = b.subarray(0, m), c = xcorr(r, bb), maxL = Math.min(c.length - 1, Math.round((preS + spanS) * srd));
  let best = 0, bv = -1;
  for (let l = 0; l <= maxL; l++) { const v = Math.abs(c[l]); if (v > bv) { bv = v; best = l; } }
  let eb = 0, er = 0;
  for (let k = 0; k < m && best + k < r.length; k++) eb += bb[k] * bb[k];
  for (let i = 0; i < r.length; i++) er += r[i] * r[i];
  if (er <= 0 || eb <= 0) return null;
  const g = c[best] / eb;
  return { bleedDb: 10 * Math.log10((g * g * eb) / er), residualMs: (best / srd - preS) * 1000 };
}
// ------------------------------------------------------------------ bars: the beat's tempo and where each bar starts
// Onset strength (how suddenly it gets louder) every hopS seconds, in a low band (kick, bass) and a high band (snare, hats).
export const ONSET_HOP_S = 0.005;
export const GRID_VERSION = 3;                      // bump when detection changes: saved automatic grids get found again
export function onsetBands(x, sr, hopS = ONSET_HOP_S) {
  const hop = Math.max(1, Math.round(hopS * sr)), n = Math.floor(x.length / hop);
  const a1 = 1 - Math.exp((-2 * Math.PI * 150) / sr), a2 = 1 - Math.exp((-2 * Math.PI * 1500) / sr);
  const eL = new Float64Array(n), eH = new Float64Array(n);
  let l1 = 0, l2 = 0, h1 = 0, mL = 0, mH = 0;
  for (let k = 0, i = 0; k < n; k++) {
    let sl = 0, sh = 0;
    for (const end = i + hop; i < end; i++) {
      const v = x[i];
      l1 += a1 * (v - l1); l2 += a1 * (l1 - l2);                // low pass, 2 poles at 150 Hz
      h1 += a2 * (v - h1); const h = v - h1;                      // high pass at 1.5 kHz
      sl += l2 * l2; sh += h * h;
    }
    eL[k] = sl / hop; eH[k] = sh / hop; if (eL[k] > mL) mL = eL[k]; if (eH[k] > mH) mH = eH[k];
  }
  const flux = (e, mx) => {
    const f = new Float64Array(n), floor = mx * 1e-5 + 1e-24; let p1 = Math.log(floor), p2 = p1;
    for (let k = 0; k < n; k++) { const c = Math.log(e[k] + floor); f[k] = Math.max(0, c - p2); p2 = p1; p1 = c; }
    return f;
  };
  const lowRise = new Float64Array(n);                         // plain (not log) rise of low energy: a kick beats a snare
  for (let k = 2; k < n; k++) lowRise[k] = Math.max(0, eL[k] - eL[k - 2]);
  return { low: flux(eL, mL), high: flux(eH, mH), lowRise, fps: sr / hop };
}
const meanOf = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return a.length ? s / a.length : 0; };
const median = (a) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[s.length >> 1] : 0; };
function peakNear(o, c, w) {                       // highest point of o within c +- w, refined between frames
  const a = Math.max(1, Math.round(c - w)), b = Math.min(o.length - 2, Math.round(c + w));
  let best = -1, bv = -1;
  for (let i = a; i <= b; i++) if (o[i] > bv) { bv = o[i]; best = i; }
  if (best < 0) return null;
  const y0 = o[best - 1], y1 = o[best], y2 = o[best + 1], d = y0 - 2 * y1 + y2;
  return { at: best + (d < 0 ? (0.5 * (y0 - y2)) / d : 0), v: bv };
}
// The fastest steady pulse in the high band (hi-hats), in frames, if there is a clear one shorter than maxLag.
function fastPulse(high, fps, maxLag) {
  const m = meanOf(high), z = Float64Array.from(high, (v) => v - m), ac = xcorr(z, z), lo = Math.round(0.06 * fps), hi = Math.floor(maxLag);
  if (hi <= lo + 2 || ac[0] <= 0) return null;
  let mx = 0; for (let L = lo; L <= hi; L++) mx = Math.max(mx, ac[L]);
  if (mx < 0.3 * ac[0]) return null;
  for (let L = lo + 1; L < hi; L++) if (ac[L] >= ac[L - 1] && ac[L] >= ac[L + 1] && ac[L] >= 0.6 * mx) return L;
  return null;
}
export function makeGrid({ bpm, bar1, beatsPerBar = 4, ...rest }) {
  const beatSec = 60 / bpm, barSec = beatSec * beatsPerBar;
  const b = (((bar1 + 0.1 * barSec) % barSec) + barSec) % barSec - 0.1 * barSec;   // bar 1 = the first bar line after -0.1 bar
  return { ...rest, bpm, beatsPerBar, beatSec, barSec, bar1: b };
}
export const barStart = (g, bar) => g.bar1 + (bar - 1) * g.barSec;
export function barAt(g, t) {
  const x = (t - g.bar1) / g.barSec, f = Math.floor(x), within = x - f;
  return { bar: f + 1, beat: Math.floor(within * g.beatsPerBar + 1e-9) + 1, barFrac: within };
}
export const shiftBarLine = (g, beats) => makeGrid({ ...g, bar1: g.bar1 + beats * g.beatSec });
export const lastBar = (g, seconds) => barAt(g, seconds - 1e-6).bar;

// Tempo + bar lines from the beat audio. Optional bpm = keep that tempo and only find where the beats and bars are.
// Returns a grid plus how well it fits: fit = share of beats with a drum hit on them, driftMs = how far the grid is from
// the hits at the start vs the middle vs the end (a slightly wrong tempo shows up here as a growing number).
export function detectGrid(x, sr, { bpm: fixedBpm = null, minBpm = 70, maxBpm = 160 } = {}) {
  const { low, high, lowRise, fps } = onsetBands(x, sr), n = low.length;
  const mL = meanOf(low), mH = meanOf(high);
  if (n < fps * 4 || mL + mH <= 0) return { ok: false, reason: "The beat is too short or silent to find its bars." };
  const o = new Float64Array(n), oPh = new Float64Array(n);
  for (let k = 1; k < n - 1; k++) {
    const l = (low[k - 1] + 2 * low[k] + low[k + 1]) / (4 * (mL || 1)), h = (high[k - 1] + 2 * high[k] + high[k + 1]) / (4 * (mH || 1));
    o[k] = l + h; oPh[k] = 1.5 * l + h;
  }
  let P;                                               // beat period in frames
  if (fixedBpm) P = (60 * fps) / fixedBpm;
  else {
    const mo = meanOf(o), z = Float64Array.from(o, (v) => v - mo), ac = xcorr(z, z);
    const lo = Math.floor((60 * fps) / maxBpm), hi = Math.ceil((60 * fps) / minBpm);
    const acAt = (L) => { const i = Math.floor(L), f = L - i; return i + 1 < ac.length ? ac[i] * (1 - f) + ac[i + 1] * f : 0; };
    const score = (L) => {
      const bpm = (60 * fps) / L, w = Math.exp(-0.5 * (Math.log2(bpm / 105) / 1.0) ** 2);   // gentle preference for ~105 BPM
      return w * (acAt(L) + acAt(2 * L) + acAt(4 * L));         // a beat, 2 beats and a whole bar all repeat
    };
    let bestL = lo, bv = -Infinity;
    for (let L = lo; L <= hi; L++) { const v = score(L); if (v > bv) { bv = v; bestL = L; } }
    const y0 = score(bestL - 1), y1 = score(bestL), y2 = score(bestL + 1), d = y0 - 2 * y1 + y2;
    P = bestL + (d < 0 ? (0.5 * (y0 - y2)) / d : 0);
    // Half-speed check: more than ~4 hi-hats per beat means we counted 2 beats as one (trap at 70 instead of 140).
    const hp = fastPulse(high, fps, 0.6 * P);
    if (hp && P / hp > 4.5 && (60 * fps) / (P / 2) <= maxBpm) P /= 2;
  }
  // phase: the comb that lands on the most (kick-weighted) hits in the first 40 s
  const span = Math.min(n, Math.round(40 * fps));
  let phi = 0, pv = -1;
  for (let f = 0; f < P; f++) {
    let s = 0;
    for (let t = f; t < span; t += P) { const i = Math.round(t); s += oPh[i] || 0; }
    if (s > pv) { pv = s; phi = f; }
  }
  // Beats sit where the kicks are: if the half-way points carry clearly more kick than the comb's beats, we locked onto the "and"s.
  const kickAt = (off) => { let s = 0; for (let t = phi + off; t < span - 4; t += P) { const p = peakNear(lowRise, t, 3); s += p ? p.v : 0; } return s; };
  if (kickAt(P / 2) > 1.5 * kickAt(0)) phi = (phi + P / 2) % P;
  // Fit a straight grid t = a + k * P to the hits, over a growing stretch (20 s, 40 s, 80 s, all): each fit sharpens the
  // tempo enough to stay on the beat over the next, longer stretch. One stray hit can't drag the grid (no beat-to-beat chaining).
  const top = [...o].sort((p, q) => p - q)[Math.floor(0.98 * n)] || 1e-9, thr = 0.2 * top;
  const isHit = (pk) => { const i = Math.round(pk.at); return pk.v >= thr && Math.max(low[i], high[i], low[i - 1] || 0, high[i - 1] || 0) >= 0.7; };
  let a = phi, use = [], found = [];
  for (const spanS of [20, 40, 80, Infinity]) {
    const end = Math.min(n - 3, spanS * fps), w = 0.1 * P;
    found = [];
    for (let k = Math.ceil((1 - w - a) / P); a + k * P <= end; k++) {        // a real hit = 3 dB louder within 10 ms
      const pk = peakNear(oPh, a + k * P, w);
      if (pk && isHit(pk)) found.push([k, pk.at]);
    }
    if (found.length < 8) return { ok: false, reason: "Couldn't hear a steady beat. Type the BPM if you know it." };
    use = found;
    for (let it = 0; it < 3; it++) {
      if (fixedBpm) a = median(use.map(([k, f]) => f - k * P));
      else {
        let sk = 0, sf = 0, skk = 0, skf = 0; const m = use.length;
        for (const [k, f] of use) { sk += k; sf += f; skk += k * k; skf += k * f; }
        P = (m * skf - sk * sf) / (m * skk - sk * sk); a = (sf - P * sk) / m;
      }
      const res = found.map(([k, f]) => f - (a + k * P)), mad = median(res.map(Math.abs)) || 0.5;
      use = found.filter((_, i) => Math.abs(res[i]) <= Math.max(3 * mad, 0.006 * fps));
    }
    if (end >= n - 3) break;
  }
  const hopS = 1 / fps, res = use.map(([k, f]) => (f - (a + k * P)) * hopS * 1000);
  const third = Math.max(1, Math.floor(use.length / 3));
  const meds = [res.slice(0, third), res.slice(third, 2 * third), res.slice(2 * third)].filter((r) => r.length).map(median);
  const driftMs = Math.max(...meds) - Math.min(...meds);
  // fit = hits on the grid / beats the grid has between the first and last drum hit of the whole beat (a wrong tempo loses hits)
  let h0 = -1, h1 = -1;
  for (let i = 1; i < n; i++) if (o[i] >= thr && Math.max(low[i], high[i]) >= 0.7) { if (h0 < 0) h0 = i; h1 = i; }
  const fit = Math.min(1, use.length / (Math.floor((h1 - h0) / P) + 1));
  // the same, per quarter of the music: a beat that slips off the grid partway shows up as one weak quarter
  const qLen = (h1 - h0) / 4, fitQ = [0, 1, 2, 3].map((q) => {
    const lo = h0 + q * qLen, hi = lo + qLen, got = use.filter(([, f]) => f >= lo - P / 2 && f < hi - P / 2).length;
    return +Math.min(1, got / Math.max(1, qLen / P)).toFixed(3);
  });
  // which beat is "1": the one with the most kick, with a nudge toward where the music starts
  const lowAt = [0, 0, 0, 0], cnt = [0, 0, 0, 0], mod4 = (k) => ((k % 4) + 4) % 4;
  for (const [k, f] of use) { const p = peakNear(lowRise, f, 3); lowAt[mod4(k)] += p ? p.v : 0; cnt[mod4(k)]++; }
  const lowMean = lowAt.map((s, i) => (cnt[i] ? s / cnt[i] : 0)), lmax = Math.max(...lowMean) || 1, mFirst = mod4(Math.round((h0 - a) / P));   // the beat nearest the very first hit of the file
  let m = 0, sv = -1;
  for (let i = 0; i < 4; i++) { const s = lowMean[i] / lmax + (i === mFirst ? 0.35 : 0); if (s > sv) { sv = s; m = i; } }
  const beatSec = P * hopS, bias = 0.001;                // the onset measure peaks ~1 ms after the hit (measured on the test drums)
  return {
    ok: true,
    grid: makeGrid({ bpm: 60 / beatSec, bar1: (a + m * P) * hopS - bias, source: fixedBpm ? "typed" : "detected", v: GRID_VERSION,
      fit: +fit.toFixed(3), fitQ, quarterS: +(qLen * hopS).toFixed(2), musicStartS: +(h0 * hopS).toFixed(2), driftMs: +driftMs.toFixed(1), hits: use.length }),
  };
}
export function gridVerdict(g) {
  if (!g) return ["warn", "No bars yet."];
  if (g.fit != null && g.fit < 0.5) return ["warn", "Not sure about these bars: the beat has few clear drum hits. Tap 'Hear the bars' and fix it, or type the BPM."];
  if (g.driftMs != null && g.driftMs > 15) return ["warn", `The bars drift ${g.driftMs.toFixed(0)} ms from start to end: the BPM may be slightly off. Type it if you know it.`];
  if (g.fitQ && g.fitQ.length === 4) {                 // one stretch of the song off the grid (a skip, an edit, a tempo change)
    const top = Math.max(...g.fitQ), q = g.fitQ.indexOf(Math.min(...g.fitQ));
    if (top > 0 && g.fitQ[q] < 0.4 * top) {
      const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`, a = (g.musicStartS || 0) + q * (g.quarterS || 0);
      return ["warn", `Around ${mmss(a)}–${mmss(a + (g.quarterS || 0))} the drums don't sit on these bars. Tap 'Hear the bars' there before recording that part.`];
    }
  }
  return ["ok", g.driftMs != null ? `On the drum hits from start to end (within ${Math.max(1, Math.round(g.driftMs))} ms).` : "Set by hand."];
}

// ------------------------------------------------------------------ lyrics
// One line per bar (or per barsPerLine bars), starting at firstBar. "[Hook]" lines are labels, not bars. Empty line = a bar with no words.
export function parseLyrics(text, { firstBar = 1, barsPerLine = 1 } = {}) {
  const raw = String(text || "").replace(/\r\n?/g, "\n").split("\n").map((s) => s.trim());
  while (raw.length && !raw[raw.length - 1]) raw.pop();
  while (raw.length && !raw[0]) raw.shift();
  const lines = []; let bar = firstBar, section = null;
  for (const t of raw) {
    if (/^\[[^\]]*\]$/.test(t)) { section = t.slice(1, -1).trim() || null; continue; }
    lines.push({ bar, bars: barsPerLine, text: t, section }); bar += barsPerLine;
  }
  return lines;
}
// The line for a bar, and the next line that has words.
export function lyricAt(lines, bar) {
  let i = lines.findIndex((l) => l.bar <= bar && bar < l.bar + l.bars);
  const after = i >= 0 ? i + 1 : lines.findIndex((l) => l.bar > bar);
  let next = null;
  if (after >= 0) for (let j = after; j < lines.length; j++) if (lines[j].text) { next = lines[j]; break; }
  return { cur: i >= 0 ? lines[i] : null, next };
}

// ------------------------------------------------------------------ bar mode: count-in + bars, looped
export function loopPlan(g, { fromBar, bars, countInBars = 1, sr, tailBars = 0.5 }) {
  const beatF = g.beatSec * sr, clicks = [];
  for (let c = 0; c < countInBars * g.beatsPerBar; c++) clicks.push({ frame: Math.round(c * beatF), accent: c % g.beatsPerBar === 0 });
  const countInFrames = Math.round(countInBars * g.barSec * sr);
  return {
    fromBar, bars, countInBars, p0: barStart(g, fromBar - countInBars),
    passFrames: Math.round((bars + countInBars) * g.barSec * sr), countInFrames,
    tailFrames: Math.round(tailBars * g.barSec * sr), minFrames: countInFrames + Math.round(beatF), clicks,
  };
}
// One continuous recording of a loop -> one slice per time round. Pass i's beat started at beatStartFrame + i * passFrames,
// always from beat time p0, so sample j of every pass is beat time p0 + j / sr (exactly the take model above, per pass).
export function splitPasses({ captureLength, recStartFrame, beatStartFrame, latencyFrames, sr, p0, passFrames, tailFrames, minFrames }) {
  const out = [];
  for (let i = 0; ; i++) {
    const Fi = beatStartFrame + i * passFrames, ideal = Fi + latencyFrames - recStartFrame;
    const avail = captureLength - ideal;                 // frames of this pass (from its count-in) that were recorded
    if (avail < minFrames) break;
    const { trim, beatStart } = beatStartFor({ p0, recStartFrame, beatStartFrame: Fi, latencyFrames, sr });
    const frames = Math.min(captureLength - trim, passFrames + tailFrames - (trim - ideal));
    out.push({ i, trim, frames, beatStart, complete: avail >= passFrames, gotFrames: Math.min(avail, passFrames) });
  }
  return out;
}
// Count-in clicks: short beeps, the first of each bar higher.
export function clickSound(sr, clicks) {
  const n = (clicks.length ? clicks[clicks.length - 1].frame : 0) + Math.round(0.06 * sr), x = new Float32Array(n);
  for (const { frame, accent } of clicks) {
    const f = accent ? 1760 : 1320, amp = accent ? 0.45 : 0.3;
    for (let i = 0; i < 0.05 * sr && frame + i < n; i++) x[frame + i] += amp * Math.sin((2 * Math.PI * f * i) / sr) * Math.exp(-i / (0.012 * sr));
  }
  return x;
}

export const FLAG_NAMES = { noiseSuppression: "Noise removal", autoGainControl: "Auto volume", echoCancellation: "Echo cancel", voiceIsolation: "Voice isolation" };
export function verdicts({ levels, bleed, latencyMethod, gapFrames, stopReason, settings, pass }) {
  const v = [];
  if (!levels || levels.seconds < 0.2) v.push(["bad", "Almost nothing was recorded."]);
  else if (levels.clipped > 0) v.push(["bad", `Too loud: it distorted (${levels.clipped} samples hit the top). Move the mic back a little.`]);
  else if (levels.peakDb > -1) v.push(["warn", "Right at the edge of too loud."]);
  else if (levels.peakDb < -40) v.push(["bad", "Almost silent. Is the mic plugged in and switched on?"]);
  else v.push(["ok", `Level good (loudest ${levels.peakDb.toFixed(0)} dB)`]);
  if (bleed && bleed.bleedDb > -20) v.push(["bad", `The mic hears the beat (${bleed.bleedDb.toFixed(0)} dB). Use headphones, or turn them down.`]);
  else if (bleed) v.push(["ok", "No beat leaking into the mic"]);
  if (latencyMethod !== "calibrated") v.push(["warn", "Delay check not done: timing is a guess."]);
  if (gapFrames > 0) v.push(["bad", `${gapFrames} samples went missing while recording (filled with silence).`]);
  for (const [k, name] of Object.entries(FLAG_NAMES)) if (settings && settings[k] === true) v.push(["bad", `${name} was ON: the phone changed your voice.`]);
  if (pass && !pass.complete) v.push(["warn", `Cut short: got ${pass.gotBars.toFixed(1)} of ${pass.bars} bars`]);
  if (stopReason) v.push(["warn", `Stopped early: ${stopReason}`]);
  return v;
}
