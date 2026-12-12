// Tests for the parts of booth that can be wrong while the page still looks fine ("wrong but green").
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as core from "../core.js";

const SR = 48000;
let seed = 12345;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
const noise = (n, a) => Float32Array.from({ length: n }, () => a * rnd());
const tmp = mkdtempSync(join(tmpdir(), "booth-test-"));
const py = (code, ...args) => execFileSync("python", ["-c", code, ...args], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" } }).trim();

test("crc32 matches the standard check value", () => {
  assert.equal(core.crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("WAV: odd sample count is padded, sizes are right, and an independent reader gets the same audio", () => {
  const x = Float32Array.from({ length: 1001 }, (_, i) => Math.sin(i / 7) * 0.8);
  x[3] = 1.7; x[4] = -2;                                              // out of range must clamp, not wrap
  const u = core.encodeWav(x, SR);
  assert.equal(u.length % 2, 0, "file length must be even");
  const v = new DataView(u.buffer);
  assert.equal(v.getUint32(4, true), u.length - 8, "RIFF size");
  assert.equal(v.getUint32(40, true), 3 * 1001, "data size");
  const back = core.parseWav(u).samples;
  assert.equal(back.length, 1001);
  assert.ok(Math.abs(back[3] - 1) < 1e-6 && Math.abs(back[4] + 1) < 1e-6, "clamped to full scale");
  for (let i = 10; i < 1001; i++) assert.ok(Math.abs(back[i] - x[i]) < 2 / 8388607);
  const f = join(tmp, "t.wav"); writeFileSync(f, u);
  const out = py("import soundfile as sf,sys; x,sr=sf.read(sys.argv[1]); print(sr, len(x), sf.info(sys.argv[1]).subtype, round(x[100],6))", f);
  assert.equal(out, `48000 1001 PCM_24 ${(Math.round(x[100] * 8388607) / 8388607).toFixed(6).replace(/0+$/, "")}`);
});

test("ZIP: Python's zipfile opens it, CRCs check, names and bytes are exact", () => {
  const a = Uint8Array.from({ length: 12345 }, (_, i) => (i * 31) & 255);
  const b = new TextEncoder().encode('{"x": "हुक"}');
  const zip = core.concatBytes(core.zipParts([{ name: "session.json", data: b }, { name: "takes/01-hook.wav", data: a }]));
  const f = join(tmp, "t.zip"); writeFileSync(f, zip);
  const out = py("import zipfile,sys,zlib; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(z.namelist(), len(z.read('takes/01-hook.wav')), zlib.crc32(z.read('takes/01-hook.wav')), z.read('session.json').decode())", f);
  assert.equal(out, `['session.json', 'takes/01-hook.wav'] 12345 ${core.crc32(a)} {"x": "हुक"}`);
});

test("xcorr equals the direct sum", () => {
  const s = noise(300, 1), t = noise(40, 1), c = core.xcorr(s, t);
  for (const l of [0, 1, 17, 200, 259, 280]) {
    let d = 0; for (let k = 0; k < t.length && l + k < s.length; k++) d += s[l + k] * t[k];
    assert.ok(Math.abs(c[l] - d) < 1e-6, `lag ${l}`);
  }
});

// simulate the phone: the click track comes back into the mic late, quieter, filtered, with noise and a voice
function roundTrip({ delayMs, jitterMs = 0, gain = 0.05, lowpass = 1, noiseAmp = 0.0005, voice = 0, perClickDelayMs = null }) {
  const tpl = core.chirp(SR), { signal, clickFrames } = core.clickTrack(SR, tpl);
  const recStart = 1234;                                       // capture began 1234 frames before the click track
  const rec = noise(signal.length + recStart + SR, noiseAmp);
  clickFrames.forEach((f, k) => {
    const d = perClickDelayMs ? perClickDelayMs[k] : delayMs + (k % 2 ? jitterMs : -jitterMs);
    const at = recStart + f + Math.round((d / 1000) * SR);
    for (let i = 0; i < tpl.length; i++) {
      let s = 0; for (let j = 0; j < lowpass; j++) s += tpl[i - j] || 0;
      if (at + i < rec.length) rec[at + i] += (gain * 0.5 * s) / lowpass;
    }
  });
  if (voice) for (let i = 0; i < rec.length; i++) rec[i] += voice * Math.sin((2 * Math.PI * 140 * i) / SR) * (Math.sin((2 * Math.PI * 3 * i) / SR) > 0 ? 1 : 0);
  return core.measureLatency(rec, SR, clickFrames.map((f) => recStart + f), tpl);
}

test("delay check: wired headphones (12.3 ms)", () => {
  const r = roundTrip({ delayMs: 12.3 });
  assert.ok(r.ok, r.reason); assert.ok(Math.abs(r.latencyMs - 12.3) < 0.1, `${r.latencyMs}`);
});
test("delay check: Bluetooth (231 ms, codec-like filtering, jitter, someone talking)", () => {
  const r = roundTrip({ delayMs: 231, jitterMs: 0.4, lowpass: 4, voice: 0.01 });
  assert.ok(r.ok, r.reason); assert.ok(Math.abs(r.latencyMs - 231) < 1, `${r.latencyMs}`);
});
test("delay check: nothing heard is a failure, not a number", () => {
  const r = roundTrip({ delayMs: 50, gain: 0 });
  assert.equal(r.ok, false); assert.match(r.reason, /Couldn't hear/);
});
test("delay check: a delay past the search window is refused, never mistaken for the next click", () => {
  const r = roundTrip({ delayMs: 750 });
  assert.equal(r.ok, false);
});
test("delay check: clicks back at different delays is refused", () => {
  const r = roundTrip({ delayMs: 0, perClickDelayMs: [40, 80, 120, 160, 200, 240] });
  assert.equal(r.ok, false);
});

test("take timing: the trimmed take lines up sample-for-sample with the beat it was heard against", () => {
  const beat = noise(10 * SR, 0.5);
  for (const latencyFrames of [0, 600, 11088]) {                     // none, 12.5 ms wired, 231 ms Bluetooth
    const p0 = 2.5, beatStartFrame = 900000, recStartFrame = beatStartFrame - 7000;
    // the mic signal at context frame f is the beat sample the singer heard: p0*SR + (f - beatStartFrame - latency)
    const rec = new Float32Array(4 * SR);
    for (let i = 0; i < rec.length; i++) { const pos = Math.round(p0 * SR) + (recStartFrame + i - beatStartFrame - latencyFrames); rec[i] = pos >= Math.round(p0 * SR) ? beat[pos] : 0; }
    const { trim, beatStart } = core.beatStartFor({ p0, recStartFrame, beatStartFrame, latencyFrames, sr: SR });
    const b0 = Math.round(beatStart * SR);
    for (const j of [0, 1, 777, 100000]) assert.equal(rec[trim + j], beat[b0 + j], `latency ${latencyFrames}, sample ${j}`);
    assert.ok(Math.abs(beatStart - p0) < 1e-9, "trimmed take starts exactly where the beat started");
  }
});

test("assemble: missing frames become silence so the rest stays on time", () => {
  const a = { frame: 1000, data: Float32Array.from({ length: 100 }, () => 1) }, b = { frame: 1150, data: Float32Array.from({ length: 50 }, () => 2) };
  const r = core.assemble([b, a]);
  assert.equal(r.startFrame, 1000); assert.equal(r.audio.length, 200); assert.equal(r.gapFrames, 50);
  assert.equal(r.audio[99], 1); assert.equal(r.audio[120], 0); assert.equal(r.audio[150], 2);
  assert.deepEqual(core.assemble([]).audio.length, 0);
});

test("levels: distortion and silence are caught", () => {
  const loud = noise(SR, 0.5); loud[100] = 1; loud[200] = -1;
  assert.equal(core.levelReport(loud, SR).clipped, 2);
  const v = core.verdicts({ levels: core.levelReport(loud, SR), latencyMethod: "calibrated", gapFrames: 0 });
  assert.equal(v[0][0], "bad");
  const quiet = core.verdicts({ levels: core.levelReport(noise(SR, 0.001), SR), latencyMethod: "calibrated", gapFrames: 0 });
  assert.match(quiet[0][1], /Almost silent/);
});

test("beat leaking into the mic is caught, and its timing error is measured", () => {
  const beat = noise(12 * SR, 0.3), voice = noise(8 * SR, 0.3), pre = 0.1, bs = 2.0;
  const later = beat.subarray(Math.round((bs + pre) * SR));
  for (const errMs of [0, 7]) {
    const rec = Float32Array.from(voice, (v, i) => v + 0.3 * beat[Math.round(bs * SR) + i - Math.round((errMs / 1000) * SR)]);
    const r = core.bleedReport(rec, later, SR, pre);
    assert.ok(r.bleedDb > -20, `bleed ${r.bleedDb}`);
    assert.ok(Math.abs(r.residualMs - errMs) <= 0.2, `residual ${r.residualMs} vs ${errMs}`);
  }
  const clean = core.bleedReport(voice, later, SR, pre);
  assert.ok(clean.bleedDb < -25, `no beat should read as none: ${clean.bleedDb}`);
});

test("verdicts: phone processing left ON is flagged, missing delay check is a warning", () => {
  const v = core.verdicts({ levels: core.levelReport(noise(SR, 0.2), SR), latencyMethod: "estimated", gapFrames: 0, settings: { noiseSuppression: true, autoGainControl: false } });
  assert.ok(v.some(([k, t]) => k === "bad" && /Noise removal was ON/.test(t)));
  assert.ok(!v.some(([, t]) => /Auto volume/.test(t)));
  assert.ok(v.some(([k, t]) => k === "warn" && /Delay check not done/.test(t)));
});
