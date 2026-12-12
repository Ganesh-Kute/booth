// A tiny drum machine for tests: known tempo, known bar lines.
export function drumBeat({ bpm, seconds, sr = 44100, first = 0, pattern, introBars = 0, seed = 99, noiseAmp = 0.01, pickup = null }) {
  let s = seed; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const n = Math.round(seconds * sr), x = new Float32Array(n), beat = 60 / bpm, bar = 4 * beat;
  const hit = (t, kind) => {
    const i0 = Math.round(t * sr); if (i0 < 0 || i0 >= n) return;
    if (kind === "k") for (let i = 0; i < 0.18 * sr && i0 + i < n; i++) { const tt = i / sr; x[i0 + i] += 0.8 * Math.sin(2 * Math.PI * (45 * tt + 30 * (1 - Math.exp(-tt / 0.03)) * 0.03)) * Math.exp(-tt / 0.06); }
    if (kind === "s") for (let i = 0; i < 0.15 * sr && i0 + i < n; i++) { const tt = i / sr; x[i0 + i] += (0.4 * r() + 0.25 * Math.sin(2 * Math.PI * 190 * tt)) * Math.exp(-tt / 0.035); }
    if (kind === "h") { let p = 0; for (let i = 0; i < 0.04 * sr && i0 + i < n; i++) { const v = r(); x[i0 + i] += 0.12 * (v - p) * Math.exp(-i / (0.008 * sr)); p = v; } }
    if (kind === "pad") for (let i = 0; i < bar * sr * 0.95 && i0 + i < n; i++) { const tt = i / sr; x[i0 + i] += 0.15 * Math.sin(2 * Math.PI * 220 * tt) * Math.min(1, tt / 0.005) * Math.exp(-tt / 1.5); }
  };
  if (pickup) hit(first - pickup.before * beat, pickup.kind);
  for (let b = 0; first + b * bar < seconds; b++) {
    const t0 = first + b * bar;
    if (b < introBars) { hit(t0, "pad"); continue; }
    for (const [pos, kind] of pattern) hit(t0 + pos * beat, kind);
  }
  for (let i = 0; i < n; i++) x[i] += noiseAmp * r();
  return x;
}
export const BOOMBAP = [[0, "k"], [2.5, "k"], [1, "s"], [3, "s"], ...[0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((p) => [p, "h"])];
export const TRAP = [[0, "k"], [1.75, "k"], [2.5, "k"], [2, "s"], ...Array.from({ length: 16 }, (_, i) => [i / 4, "h"])];
export const KICK_ON_ONE = [[0, "k"], [1, "s"], [3, "s"], ...[0, 1, 2, 3].map((p) => [p + 0.5, "h"])];
