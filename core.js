// booth core: pure functions, no browser APIs. The page and the node tests both import this file.
export const APP_VERSION = "1.0.1";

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
export const FLAG_NAMES = { noiseSuppression: "Noise removal", autoGainControl: "Auto volume", echoCancellation: "Echo cancel", voiceIsolation: "Voice isolation" };
export function verdicts({ levels, bleed, latencyMethod, gapFrames, stopReason, settings }) {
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
  if (stopReason) v.push(["warn", `Stopped early: ${stopReason}`]);
  return v;
}
