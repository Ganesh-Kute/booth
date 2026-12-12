// booth 1.1: bars, lyrics and loop recording. Each case is one of the ways it can go wrong in SPEC-bars.md.
import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../core.js";
import { drumBeat, BOOMBAP, TRAP, KICK_ON_ONE } from "./drums.mjs";

const SR = 44100;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);

const CASES = [
  ["boom-bap 96, starts on bar 1", { bpm: 96, seconds: 90, pattern: BOOMBAP }, 0],
  ["boom-bap 84, starts 0.37 s in", { bpm: 84, seconds: 60, pattern: BOOMBAP, first: 0.37 }, 0.37],
  ["trap 140 (16th hats, half-time snare), 0.3 s in", { bpm: 140, seconds: 60, pattern: TRAP, first: 0.3 }, 0.3],
  ["trap 150", { bpm: 150, seconds: 60, pattern: TRAP }, 0],
  ["75, kick only on 1", { bpm: 75, seconds: 60, pattern: KICK_ON_ONE }, 0],
  ["92 with a 2-bar pad intro", { bpm: 92, seconds: 60, pattern: BOOMBAP, introBars: 2 }, 0],
  ["90 starting with a snare pickup", { bpm: 90, seconds: 60, pattern: KICK_ON_ONE, first: 60 / 90, pickup: { before: 1, kind: "s" } }, 60 / 90],
];
for (const [name, opt, bar1] of CASES) {
  test(`bars: ${name} -> right tempo, bar 1 and bar 30`, () => {
    const r = core.detectGrid(drumBeat({ sr: SR, ...opt }), SR);
    assert.ok(r.ok, r.reason);
    const g = r.grid, want = core.makeGrid({ bpm: opt.bpm, bar1 });
    near(g.bpm, opt.bpm, 0.01, "bpm (half or double speed = wrong bar length)");
    near(g.bar1, want.bar1, 0.002, "bar 1 (one beat off = lyrics flip on beat 2)");
    near(core.barStart(g, 30), core.barStart(want, 30), 0.003, "bar 30 (a hair-off tempo drifts here)");
    assert.equal(core.gridVerdict(g)[0], "ok");
  });
}

test("bars: 96.4 BPM is measured as 96.4, not rounded to 96 (bar 40 within 3 ms)", () => {
  const g = core.detectGrid(drumBeat({ sr: SR, bpm: 96.4, seconds: 120, pattern: BOOMBAP }), SR).grid, want = core.makeGrid({ bpm: 96.4, bar1: 0 });
  near(core.barStart(g, 40), core.barStart(want, 40), 0.003, "bar 40");
});

test("bars: silence and a steady tone get no grid instead of a confident wrong one", () => {
  assert.equal(core.detectGrid(new Float32Array(SR * 20), SR).ok, false);
  const tone = Float32Array.from({ length: SR * 20 }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 220 * i) / SR) + 0.01 * Math.sin(i / 999));
  assert.equal(core.detectGrid(tone, SR).ok, false);
});

test("bars: a typed BPM that is slightly wrong is flagged, the right one passes", () => {
  const x = drumBeat({ sr: SR, bpm: 96, seconds: 90, pattern: BOOMBAP });
  const ok = core.detectGrid(x, SR, { bpm: 96 });
  assert.equal(core.gridVerdict(ok.grid)[0], "ok"); near(ok.grid.bar1, 0, 0.002, "bar 1 with typed BPM"); assert.equal(ok.grid.source, "typed");
  for (const bpm of [96.3, 95.5, 100]) {
    const r = core.detectGrid(x, SR, { bpm });
    assert.ok(!r.ok || core.gridVerdict(r.grid)[0] === "warn", `typed ${bpm} passed as fine`);
  }
});

test("bars: bar numbers, moving the bar line, last bar", () => {
  const g = core.makeGrid({ bpm: 96, bar1: -0.015 });
  near(g.barSec, 2.5, 1e-12, "bar length"); near(core.barStart(g, 13), 29.985, 1e-9, "bar 13");
  assert.deepEqual(core.barAt(g, 29.985 + 0.7), { bar: 13, beat: 2, barFrac: core.barAt(g, 29.985 + 0.7).barFrac });
  assert.equal(core.barAt(g, 0).bar, 1);
  const later = core.shiftBarLine(g, 1); near(later.bar1, 0.61, 1e-9, "+1 beat");
  near(core.shiftBarLine(g, -1).bar1, 1.86, 1e-9, "-1 beat wraps into the first bar");
  assert.equal(core.lastBar(g, 138), 56);
  near(core.makeGrid({ bpm: 96, bar1: 2.485 }).bar1, -0.015, 1e-9, "a bar line just before 0 counts as bar 1");
});

test("lyrics: Windows line endings, [labels], empty bars, Devanagari, 2 bars per line", () => {
  const text = "\r\n[Hook]\r\nyo bhonde khajve re\r\n\r\nगाना बना के  \r\n[Verse 1]\r\nline four\r\n\r\n\r\n";
  const l = core.parseLyrics(text, { firstBar: 5 });
  assert.deepEqual(l.map((x) => [x.bar, x.text, x.section]), [[5, "yo bhonde khajve re", "Hook"], [6, "", "Hook"], [7, "गाना बना के", "Hook"], [8, "line four", "Verse 1"]]);
  assert.ok(!l.some((x) => /\r/.test(x.text)), "no stray carriage returns");
  const two = core.parseLyrics("a\nb\nc", { firstBar: 1, barsPerLine: 2 });
  assert.deepEqual(two.map((x) => [x.bar, x.bars]), [[1, 2], [3, 2], [5, 2]]);
  assert.deepEqual(core.parseLyrics("", {}), []);
  assert.deepEqual(core.parseLyrics("a\rb\rc", {}).map((x) => x.text), ["a", "b", "c"], "old Mac line endings (\\r only) are line breaks too");
});

test("lyrics: which line shows for a bar, and what's next", () => {
  const l = core.parseLyrics("one\n\nthree\nfour", { firstBar: 3 });
  assert.deepEqual([core.lyricAt(l, 1).cur, core.lyricAt(l, 1).next.text], [null, "one"]);          // before the lyrics: show what's coming
  assert.deepEqual([core.lyricAt(l, 3).cur.text, core.lyricAt(l, 3).next.text], ["one", "three"]);  // empty bar is skipped as "next"
  assert.deepEqual([core.lyricAt(l, 4).cur.text, core.lyricAt(l, 4).next.text], ["", "three"]);
  assert.deepEqual([core.lyricAt(l, 6).cur.text, core.lyricAt(l, 6).next], ["four", null]);
  assert.deepEqual([core.lyricAt(l, 9).cur, core.lyricAt(l, 9).next], [null, null]);
  const two = core.parseLyrics("a\nb", { firstBar: 1, barsPerLine: 2 });
  assert.equal(core.lyricAt(two, 2).cur.text, "a"); assert.equal(core.lyricAt(two, 3).cur.text, "b");
});

test("bar mode: count-in, pass length, clicks; bar 1 counts in before the beat starts", () => {
  const g = core.makeGrid({ bpm: 96, bar1: -0.015 }), sr = 48000;
  const p = core.loopPlan(g, { fromBar: 13, bars: 2, sr });
  near(p.p0, 27.485, 1e-9, "count-in starts one bar before bar 13");
  assert.equal(p.passFrames, 360000); assert.equal(p.countInFrames, 120000); assert.equal(p.tailFrames, 60000); assert.equal(p.minFrames, 150000);
  assert.deepEqual(p.clicks, [{ frame: 0, accent: true }, { frame: 30000, accent: false }, { frame: 60000, accent: false }, { frame: 90000, accent: false }]);
  near(core.loopPlan(g, { fromBar: 1, bars: 2, sr }).p0, -2.515, 1e-9, "bar 1: count-in is before the beat");
  const c = core.clickSound(sr, p.clicks); assert.ok(c.length > 90000 && Math.max(...c.subarray(0, 2000)) > 0.3);
});

test("bar mode: one loop recording splits into passes that each start exactly at the count-in", () => {
  const sr = 48000, P = 360000, tail = 60000, minFrames = 150000, p0 = 27.485;
  const recStartFrame = 1000, beatStartFrame = 8200, L = 9600, trim0 = beatStartFrame + L - recStartFrame;
  for (const [extra, want] of [[108000, 3], [216000, 4], [0, 3]]) {
    const captureLength = trim0 + 3 * P + extra;
    const ps = core.splitPasses({ captureLength, recStartFrame, beatStartFrame, latencyFrames: L, sr, p0, passFrames: P, tailFrames: tail, minFrames });
    assert.equal(ps.length, want, `${extra} frames into the next pass`);
    ps.forEach((s, i) => {
      assert.equal(s.trim, beatStartFrame + i * P + L - recStartFrame, "sample 0 of the pass = what was heard at its count-in");
      assert.equal(s.beatStart, p0, "every pass starts at the same beat time");
      assert.ok(s.trim + s.frames <= captureLength, "never reads past the recording");
    });
    assert.deepEqual(ps.slice(0, 2).map((s) => [s.complete, s.frames]), [[true, P + tail], [true, P + tail]], "half a bar kept after the section");
    if (want === 4) assert.deepEqual([ps[3].complete, ps[3].gotFrames], [false, 216000]);
    if (extra === 0) { assert.equal(ps[2].frames, P, "last pass: tail cut where the recording ended"); assert.equal(ps[2].complete, true, "...and still complete: the tail is extra"); }
  }
});

test("bar mode: a pass cut short says so", () => {
  const v = core.verdicts({ levels: core.levelReport(Float32Array.from({ length: SR }, (_, i) => 0.2 * Math.sin(i / 9)), SR), latencyMethod: "calibrated", gapFrames: 0, pass: { complete: false, gotBars: 1.3, bars: 2 } });
  assert.ok(v.some(([k, t]) => k === "warn" && t === "Cut short: got 1.3 of 2 bars"));
});

test("bars: kick on every beat + loud noise bursts on the off-beats (the page's own test beat) -> beats on the kicks", () => {
  // same generator as __booth.testBeat(): kick (55 Hz) on each beat, noise burst on each "and", noise floor
  const sr = 48000, bpm = 96, seconds = 40, n = seconds * sr, x = new Float32Array(n), step = 30 / bpm;
  let s = 7; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let k = 0; k * step < seconds; k++) {
    const i0 = Math.round(k * step * sr);
    for (let i = 0; i < 0.12 * sr && i0 + i < n; i++) { const env = Math.exp(-i / (0.03 * sr)); x[i0 + i] += k % 2 ? 0.25 * r() * env : 0.6 * Math.sin((2 * Math.PI * 55 * i) / sr) * env; }
  }
  for (let i = 0; i < n; i++) x[i] += 0.03 * r();
  const g = core.detectGrid(x, sr).grid;
  near(g.bpm, 96, 0.01, "bpm"); near(g.bar1, 0, 0.003, "bar 1 on the first kick, not the first noise burst");
});

test("bars: a beat that jumps half a beat off the grid halfway through is flagged, not passed as fine", () => {
  // kick/snare only (no 8th hats to hide the jump): first 45 s on the grid, then everything half a beat late
  const pat = [[0, "k"], [1, "s"], [2, "k"], [3, "s"]], a = drumBeat({ sr: SR, bpm: 96, seconds: 45, pattern: pat });
  const b = drumBeat({ sr: SR, bpm: 96, seconds: 45, pattern: pat, first: 0.3125 }), x = new Float32Array(a.length + b.length);
  x.set(a); x.set(b, a.length);
  const r = core.detectGrid(x, SR);
  assert.ok(!r.ok || core.gridVerdict(r.grid)[0] === "warn", `second half off the grid but verdict ok (fit ${r.grid && r.grid.fit}, drift ${r.grid && r.grid.driftMs})`);
});
