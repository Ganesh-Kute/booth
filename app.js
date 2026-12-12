import * as core from "./core.js";
import * as store from "./store.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const FAKE = params.has("fake");                 // test mode: a simulated mic, see fakeStream()
const S = {
  ctx: null, out: null, stream: null, track: null, settings: {}, src: null, rec: null, workletReady: false,
  beat: null, beatMono: null, beatInfo: null, latency: null, cap: null, recording: null, busy: false,
  takes: [], playing: [], meter: 0, lastZip: null, wake: null,
  grid: null, gridNote: null, lines: [], mode: "bars",
};
window.__booth = { S, core, store };
$("ver").textContent = core.APP_VERSION;

// ------------------------------------------------------------------ messages
let toastTimer = 0;
function toast(msg, ok = false, ms = ok ? 3500 : 8000) {
  const t = $("toast"); t.textContent = msg; t.className = ok ? "okmsg" : ""; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms);
}
const fail = (e) => { console.error(e); toast(e && e.message ? e.message : String(e)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function line(el, cls, text) { const li = document.createElement("li"); li.className = cls; li.textContent = text; el.append(li); }

// ------------------------------------------------------------------ audio context
function ensureCtx() {
  if (!S.ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error("This browser has no audio support. Use Chrome (Android) or Safari (iPhone).");
    S.ctx = new AC({ latencyHint: "interactive" });
    S.out = S.ctx.createGain(); S.out.connect(S.ctx.destination);
    S.ctx.onstatechange = () => {
      if (S.recording && S.ctx.state !== "running") stopTake("the sound was interrupted (a call, or another app)");
    };
  }
  return S.ctx;
}
const toBuffer = (x, sr) => { const b = S.ctx.createBuffer(1, Math.max(1, x.length), sr); b.copyToChannel(x, 0); return b; };

// ------------------------------------------------------------------ mic
async function micOn(deviceId) {
  const c = ensureCtx(); await c.resume();
  if (!S.workletReady) {
    if (!c.audioWorklet) throw new Error("This browser is too old to record here. Update Chrome or Safari.");
    await c.audioWorklet.addModule("recorder-worklet.js"); S.workletReady = true;
  }
  if (S.recording) throw new Error("Stop recording before changing the mic.");
  if (S.stream) S.stream.getTracks().forEach((t) => t.stop());
  if (FAKE) S.stream = fakeStream();
  else {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("This page can't use the mic here. Open it from its https:// link in Chrome or Safari.");
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, voiceIsolation: false, channelCount: 1 };
    if (deviceId) audio.deviceId = { exact: deviceId };
    try { S.stream = await navigator.mediaDevices.getUserMedia({ audio }); }
    catch (e) {
      if (e.name === "NotAllowedError") throw new Error("The mic was blocked. Allow it for this site in the browser's settings, then try again.");
      if (e.name === "NotFoundError") throw new Error("No mic found. Plug it in and try again.");
      if (e.name === "OverconstrainedError" && deviceId) return micOn(null);
      throw e;
    }
  }
  S.track = S.stream.getAudioTracks()[0];
  S.settings = S.track.getSettings ? S.track.getSettings() : {};
  S.track.onended = () => { if (S.recording) stopTake("the mic was unplugged"); renderMic(); };
  if (S.src) S.src.disconnect();
  S.src = c.createMediaStreamSource(S.stream);
  if (!S.rec) {
    S.rec = new AudioWorkletNode(c, "booth-recorder", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit" });
    const mute = c.createGain(); mute.gain.value = 0; S.rec.connect(mute).connect(c.destination);
    S.rec.port.onmessage = onWorklet;
  }
  S.src.connect(S.rec);
  navigator.storage?.persist?.().catch(() => {});
  await renderMic();
}

async function renderMic() {
  $("mic-ui").hidden = !S.track; $("b-mic").textContent = S.track ? "Restart the mic" : "Turn on the mic";
  const sel = $("mic-select");
  if (navigator.mediaDevices?.enumerateDevices && !FAKE) {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
    const cur = S.settings.deviceId;
    sel.replaceChildren(...devs.map((d, i) => { const o = new Option(d.label || `Mic ${i + 1}`, d.deviceId); o.selected = d.deviceId === cur; return o; }));
  } else sel.replaceChildren(new Option(S.track?.label || "test mic", ""));
  const ul = $("flags"); ul.replaceChildren();
  if (!S.track) return;
  if (S.track.readyState === "ended") line(ul, "bad", "The mic stopped. Tap 'Restart the mic'.");
  line(ul, "dim", `Recording from: ${S.track.label || "unknown mic"}`);
  for (const [k, name] of Object.entries(core.FLAG_NAMES)) {
    const v = S.settings[k];
    if (v === false) line(ul, "ok", `${name}: off`);
    else if (v === true) line(ul, "bad", `${name}: ON. The phone will change your voice. Try another browser.`);
    else if (k !== "voiceIsolation") line(ul, "warn", `${name}: the phone didn't say`);
  }
  if (S.ctx) line(ul, "dim", `${S.ctx.sampleRate} Hz`);
}

// worklet -> capture
function onWorklet(e) {
  const m = e.data;
  if (m.type === "meter") { S.meter = Math.max(S.meter, m.peak); return; }
  const cap = S.cap; if (!cap) return;
  if (m.type === "data") {
    if (cap.startFrame == null) { cap.startFrame = m.frame; cap.gotFirst(); }
    cap.chunks.push({ frame: m.frame, data: m.data });
    if (cap.persistId) {
      cap.pend.push({ frame: m.frame, data: m.data }); cap.pendN += m.data.length;
      if (cap.pendN >= S.ctx.sampleRate) flushPending(cap);
    }
  } else if (m.type === "stopped") cap.stopped();
}
function flushPending(cap) {
  if (!cap.pend.length) return;
  const { audio, startFrame } = core.assemble(cap.pend); cap.pend = []; cap.pendN = 0;
  cap.writes.push(store.putChunk(cap.persistId, cap.seq++, startFrame, audio).catch((err) => {
    cap.saveError = err; if (S.recording && S.cap === cap) stopTake("the phone's storage is full");
  }));
}
function startCapture(persistId) {
  let gotFirst, stopped;
  const first = new Promise((r) => (gotFirst = r)), stop = new Promise((r) => (stopped = r));
  S.cap = { chunks: [], startFrame: null, persistId, pend: [], pendN: 0, seq: 0, writes: [], first, stop, gotFirst, stopped };
  S.rec.port.postMessage("start");
  return S.cap;
}
async function waitFirst(cap) {
  const ok = await Promise.race([cap.first.then(() => true), sleep(2500).then(() => false)]);
  if (!ok) { S.cap = null; S.rec.port.postMessage("stop"); throw new Error("The mic isn't sending any sound. Tap 'Restart the mic'."); }
}
async function stopCapture() {
  const cap = S.cap; if (!cap) return null;
  S.rec.port.postMessage("stop");
  await Promise.race([cap.stop, sleep(1000)]);           // if audio is suspended the worklet can't answer: keep what came
  S.cap = null;
  if (cap.persistId) { flushPending(cap); await Promise.all(cap.writes); }
  return { ...core.assemble(cap.chunks), saveError: cap.saveError };
}

// meter
(function meterLoop() {
  const pk = S.meter; S.meter = 0;
  const pct = pk > 0 ? Math.max(0, Math.min(100, ((core.db(pk) + 60) / 60) * 100)) : 0;
  $("meter-bar").style.width = pct + "%";
  if (pk >= 0.99) { $("meter-bar").parentElement.classList.add("clip"); clearTimeout(meterLoop.t); meterLoop.t = setTimeout(() => $("meter-bar").parentElement.classList.remove("clip"), 1500); }
  requestAnimationFrame(meterLoop);
})();

async function micTest() {
  if (!S.rec) throw new Error("Turn on the mic first.");
  if (S.recording || S.cap) throw new Error("Busy recording.");
  const b = $("b-test"); b.disabled = true; $("test-info").textContent = "Recording 5 seconds… say something.";
  try {
    const cap = startCapture(null); await waitFirst(cap); await sleep(5000);
    const got = await stopCapture(); const lv = core.levelReport(got.audio, S.ctx.sampleRate);
    const v = core.verdicts({ levels: lv, latencyMethod: "calibrated", gapFrames: got.gapFrames, settings: S.settings })[0];
    $("test-info").className = "info " + v[0]; $("test-info").textContent = v[1] + " Playing it back…";
    stopPlayback(); const s = S.ctx.createBufferSource(); s.buffer = toBuffer(got.audio, S.ctx.sampleRate); s.connect(S.out); s.start(); S.playing = [s];
  } finally { b.disabled = false; }
}

// ------------------------------------------------------------------ beat
async function sha256(bytes) {
  if (!crypto?.subtle) return null;
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function mono(buf) {
  const n = buf.length, out = new Float32Array(n), chs = buf.numberOfChannels;
  for (let c = 0; c < chs; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) out[i] += d[i] / chs; }
  return out;
}
async function useBeat(name, bytes, save) {
  const c = ensureCtx();
  let buf;
  try { buf = await c.decodeAudioData(bytes.slice(0)); }
  catch { throw new Error("Can't read that file. Use an mp3, wav or m4a."); }
  if (buf.duration < 2) throw new Error("That file is too short to be a beat.");
  S.beat = buf; S.beatMono = mono(buf);
  S.beatInfo = { name, seconds: +buf.duration.toFixed(3), sha256: await sha256(bytes), sampleRate: buf.sampleRate };
  if (save) await store.kvSet("beat", { name, bytes }).catch(() => toast("Couldn't save the beat on the phone; you'll need to pick it again next time."));
  renderBeat();
  await loadGrid();
}
function renderBeat() {
  const p = $("pos");
  if (!S.beat) { $("beat-info").textContent = ""; p.max = 0; return; }
  $("beat-info").className = "info ok";
  $("beat-info").textContent = `${S.beatInfo.name} · ${core.fmtTime(S.beatInfo.seconds)}`;
  p.max = Math.max(0, S.beat.duration - 1).toFixed(1); renderPos();
}
function renderPos() {
  $("pos-out").textContent = core.fmtTime(+$("pos").value);
  const b = S.grid && core.barAt(S.grid, +$("pos").value);
  $("pos-bar").textContent = b ? `· bar ${b.bar}, beat ${b.beat}` : "";
}

// ------------------------------------------------------------------ bars of the beat (tempo + where bar 1 starts)
const gridKey = () => S.beatInfo && `grid:${S.beatInfo.sha256 || `${S.beatInfo.name}:${S.beatInfo.seconds}`}`;
async function loadGrid() {
  S.grid = null; S.gridNote = null;
  const saved = await store.kvGet(gridKey()).catch(() => null);
  const handSet = saved && (saved.source !== "detected" || saved.moved);   // your own BPM / bar line is never thrown away
  if (saved && saved.bpm && (handSet || saved.v === core.GRID_VERSION)) { S.grid = core.makeGrid(saved); renderGrid(); }
  else await findGrid(null);
}
async function findGrid(bpm) {
  $("grid-ui").hidden = false; $("grid-checks").replaceChildren();
  $("grid-info").className = "info dim"; $("grid-info").textContent = "Finding the bars…";
  await sleep(30);                                                  // let the message show before the work
  const r = core.detectGrid(S.beatMono, S.beat.sampleRate, bpm ? { bpm } : {});
  S.gridNote = r.ok ? null : r.reason;
  if (r.ok) S.grid = r.grid;
  else if (bpm) S.grid = core.makeGrid({ bpm, bar1: S.grid ? S.grid.bar1 : 0, source: "typed", fit: null, driftMs: null });
  else S.grid = null;
  await saveGrid(); renderGrid();
}
async function saveGrid() { if (S.grid) await store.kvSet(gridKey(), S.grid).catch(() => {}); }
async function setBpm(bpm) {
  if (!S.beat) throw new Error("Choose your beat first.");
  if (!(bpm >= 40 && bpm <= 240)) { renderGrid(); throw new Error("BPM has to be between 40 and 240."); }
  await findGrid(bpm);
}
async function moveBarLine(beats) {
  if (!S.grid) throw new Error("Set the BPM first.");
  S.grid = core.shiftBarLine(S.grid, beats); S.grid.moved = (S.grid.moved || 0) + beats;
  await saveGrid(); renderGrid();
}
function renderGrid() {
  $("grid-ui").hidden = !S.beat;
  renderBars(); renderPos(); renderLyricsInfo(); renderPrompter(true);
  if (!S.beat) return;
  const g = S.grid, ul = $("grid-checks"); ul.replaceChildren();
  if (!g) {
    $("grid-info").className = "info warn"; $("grid-info").textContent = `${S.gridNote || "No bars found."} Type the BPM below to set them.`;
    if (document.activeElement !== $("bpm")) $("bpm").value = "";
    return;
  }
  $("grid-info").className = "info";
  $("grid-info").textContent = `${g.bpm.toFixed(2)} BPM · a bar is ${g.barSec.toFixed(2)} s · bar 1 starts at ${core.fmtTime(Math.abs(g.bar1) < 0.05 ? 0 : g.bar1)} · ${core.lastBar(g, S.beat.duration)} bars`;
  const [cls, txt] = core.gridVerdict(g); line(ul, cls, txt);
  if (S.gridNote) line(ul, "warn", S.gridNote);
  if (g.moved) line(ul, "dim", `Bar line moved ${g.moved > 0 ? "+" : ""}${g.moved} beat${Math.abs(g.moved) === 1 ? "" : "s"} by hand.`);
  if (document.activeElement !== $("bpm")) $("bpm").value = g.bpm.toFixed(2);
}
async function hearBars() {
  if (!S.beat || !S.grid) throw new Error("Choose your beat first (and set the BPM if it asks).");
  if (S.recording || S.cap) throw new Error("Busy recording.");
  stopPlayback(); const c = ensureCtx(); await c.resume(); const sr = c.sampleRate, g = S.grid;
  const bar = S.mode === "bars" ? barsSel().from : Math.max(1, core.barAt(g, +$("pos").value).bar);
  const t = core.barStart(g, bar), dur = 2 * g.barSec, t0 = c.currentTime + 0.1;
  const clicks = Array.from({ length: 2 * g.beatsPerBar }, (_, k) => ({ frame: Math.round(k * g.beatSec * sr), accent: k % g.beatsPerBar === 0 }));
  const b = c.createBufferSource(); b.buffer = S.beat; b.connect(S.out);
  if (t >= 0) b.start(t0, t, dur); else b.start(t0 - t, 0, dur + t);
  const k = c.createBufferSource(); k.buffer = toBuffer(core.clickSound(sr, clicks), sr); k.connect(S.out); k.start(t0);
  S.playing = [b, k];
}

// ------------------------------------------------------------------ bar mode: which bars, loop
const barsText = ({ from, count }) => (count === 1 ? `bar ${from}` : `bars ${from}–${from + count - 1}`);
function barsSel() { return { from: Math.max(1, Math.round(+$("bar-from").value || 1)), count: +$("bar-count").value, loop: $("bar-loop").checked }; }
function renderBars() {
  const { from, count } = barsSel(), last = S.grid && S.beat ? core.lastBar(S.grid, S.beat.duration) : null;
  const t = barsText({ from, count }); $("bars-out").textContent = t[0].toUpperCase() + t.slice(1);
  $("bars-prev").disabled = from <= 1 || !!S.recording;
  $("bars-next").disabled = (last != null && from + count > last) || !!S.recording;
}
function stepBars(dir) {
  const { from, count } = barsSel(); $("bar-from").value = Math.max(1, from + dir * count);
  renderBars(); renderPrompter(true); saveUi();
}
function setMode(m) {
  S.mode = m === "free" ? "free" : "bars";
  for (const [id, on] of [["m-bars", S.mode === "bars"], ["m-free", S.mode === "free"]]) { $(id).classList.toggle("on", on); $(id).setAttribute("aria-pressed", String(on)); }
  $("bars-ui").hidden = S.mode !== "bars"; $("free-ui").hidden = S.mode !== "free";
  renderPrompter(true); saveUi();
}
let uiTimer = 0;
function saveUi() { clearTimeout(uiTimer); uiTimer = setTimeout(() => store.kvSet("ui", { mode: S.mode, ...barsSel() }).catch(() => {}), 300); }

// ------------------------------------------------------------------ lyrics
function lyrSettings() { return { firstBar: Math.max(1, Math.round(+$("lyr-first").value || 1)), barsPerLine: +$("lyr-per").value || 1 }; }
function parseLyr() { S.lines = core.parseLyrics($("lyrics").value, lyrSettings()); }
let lyrTimer = 0;
function onLyrics() {
  parseLyr(); renderLyricsInfo(); renderPrompter(true);
  clearTimeout(lyrTimer);
  lyrTimer = setTimeout(() => store.kvSet("lyrics", { text: $("lyrics").value, ...lyrSettings() }).catch(() => toast("Couldn't save the lyrics on the phone.")), 400);
}
function renderLyricsInfo() {
  const el = $("lyr-info"), L = S.lines;
  if (!L.length) { el.className = "info"; el.textContent = ""; return; }
  const a = L[0].bar, z = L[L.length - 1].bar + L[L.length - 1].bars - 1, words = L.filter((l) => l.text).length;
  let msg = `${L.length} line${L.length === 1 ? "" : "s"} (${words} with words) → ${a === z ? `bar ${a}` : `bars ${a}–${z}`}.`, cls = "info ok";
  if (S.grid && S.beat) {
    const last = core.lastBar(S.grid, S.beat.duration), past = L.filter((l) => l.text && l.bar > last).length;
    if (past) { cls = "info warn"; msg += ` ${past} line${past === 1 ? " is" : "s are"} past the end of the beat (the last bar is ${last}).`; }
  }
  el.className = cls; el.textContent = msg;
}

// ------------------------------------------------------------------ the prompter: your line, big, moving with the beat
const LEAD_S = 0.15;                                 // show the next line a little before its bar, so your eyes are there first
function heardPos(R) {                               // where in the beat you are HEARING now (output delay taken off)
  const c = S.ctx, m = R.meta, outLat = c.outputLatency > 0 ? c.outputLatency : (m.latencyMs || 0) / 2000;
  const el = c.currentTime - R.t0 - outLat;
  if (!m.loop) return { t: m.p0 + el, countIn: false, pass: null };
  const lp = m.loop, passS = lp.passFrames / m.sr, i = lp.repeat ? Math.max(0, Math.floor(el / passS)) : 0, pos = el - i * passS;
  return { t: lp.p0 + pos, countIn: pos + LEAD_S < lp.countInFrames / m.sr, early: pos < -0.02, pos, pass: i + 1 };
}
let prKey = "";
function renderPrompter(force = false) {
  const g = S.grid, show = !!(g && S.beat);
  $("prompter").hidden = !show; if (!show) return;
  const R = S.recording;
  const h = R ? heardPos(R) : { t: S.mode === "bars" ? core.barStart(g, barsSel().from) : +$("pos").value, countIn: false, pass: null };
  const now = core.barAt(g, h.t), ahead = core.barAt(g, h.t + LEAD_S), { cur, next } = core.lyricAt(S.lines, ahead.bar);
  let curText = "", curCls = "";
  if (h.early) { curText = ""; curCls = "count"; }                 // before the first click: nothing to count yet
  else if (h.countIn) { curText = String(Math.max(0, Math.floor(h.pos / g.beatSec + 1e-6)) % g.beatsPerBar + 1); curCls = "count"; }   // count from the first click, never "4" first
  else if (cur) { curText = cur.text || "· · ·"; curCls = cur.text ? "" : "rest"; }
  const nextText = next ? next.text : !S.lines.length && !R ? "Add your lyrics in step 4 to see them here." : "";
  const sec = (h.countIn ? next : cur || next)?.section || "";
  const barLabel = `bar ${now.bar}${h.pass ? ` · round ${h.pass}` : ""}`;
  const key = [curText, curCls, nextText, sec, barLabel, R ? now.beat : 0].join("|");
  if (key === prKey && !force) return; prKey = key;
  const set = (id, v, prop = "textContent") => { const e = $(id); if (e[prop] !== v) e[prop] = v; };   // touch only what changed
  set("pr-cur", curText); set("pr-cur", curCls, "className"); set("pr-next", nextText); set("pr-sec", sec); set("pr-bar", barLabel);
  [...$("pr-beats").children].forEach((d, i) => d.classList.toggle("on", !!R && i === now.beat - 1));
}

// ------------------------------------------------------------------ delay check
function estimateLatency() {
  const c = S.ctx, inLat = S.settings.latency || 0;
  return { ms: ((c.outputLatency || 0) + (c.baseLatency || 0) + inLat) * 1000, method: "estimated" };
}
async function calibrate() {
  if (!S.rec) throw new Error("Turn on the mic first (step 1).");
  if (S.recording || S.cap) throw new Error("Busy recording.");
  const b = $("b-cal"); b.disabled = true; $("cal-info").className = "info"; $("cal-info").textContent = "Listening…";
  try {
    const c = S.ctx; await c.resume(); const sr = c.sampleRate, tpl = core.chirp(sr);
    const { signal, clickFrames } = core.clickTrack(sr, tpl);
    const src = c.createBufferSource(); src.buffer = toBuffer(signal, sr); src.connect(S.out);
    const cap = startCapture(null); await waitFirst(cap);
    const t0 = c.currentTime + 0.2; src.start(t0); const F0 = Math.round(t0 * sr);
    await sleep((signal.length / sr) * 1000 + 1000);
    const got = await stopCapture();
    const r = core.measureLatency(got.audio, sr, clickFrames.map((f) => F0 + f - got.startFrame), tpl);
    if (r.ok) {
      S.latency = { ms: +r.latencyMs.toFixed(2), spreadMs: +r.spreadMs.toFixed(2), method: "calibrated", at: Date.now(), mic: S.track?.label || "" };
      await store.kvSet("latency", S.latency).catch(() => {});
    }
    renderCal(r);
    return r;
  } finally { b.disabled = false; }
}
function renderCal(r) {
  const el = $("cal-info");
  if (r && !r.ok) { el.className = "info bad"; el.textContent = r.reason; return; }
  if (!S.latency) { el.className = "info warn"; el.textContent = "Not done yet. Without it, timing is a guess."; return; }
  el.className = "info ok";
  el.textContent = `Delay ${S.latency.ms.toFixed(0)} ms (clicks agreed within ${S.latency.spreadMs.toFixed(1)} ms). Redo it if you change headphones.`;
}

// ------------------------------------------------------------------ recording a take
async function lockTake(id) {
  if (!navigator.locks) return () => {};
  let release; const held = new Promise((r) => (release = r)); let got;
  const acquired = new Promise((r) => (got = r));
  navigator.locks.request(`booth-take-${id}`, () => { got(); return held; });
  await acquired; return release;
}
async function recordTake() {
  if (S.busy || S.recording) return;
  S.busy = true;
  try {
    if (!S.rec) throw new Error("Turn on the mic first (step 1).");
    if (!S.beat) throw new Error("Choose your beat first (step 2).");
    if (S.cap) throw new Error("Busy: wait for the delay check or mic test to finish.");
    const c = S.ctx; await c.resume(); const sr = c.sampleRate;
    const lat = S.latency || estimateLatency(), id = core.newId(), g = S.grid;
    const meta = {
      id, created: Date.now(), done: false, sr, latencyMs: lat.ms, latencyMethod: lat.method, mic: S.track?.label || "",
      settings: Object.fromEntries(Object.keys(core.FLAG_NAMES).map((k) => [k, S.settings[k]])),
      beat: S.beatInfo && { name: S.beatInfo.name, sha256: S.beatInfo.sha256, seconds: S.beatInfo.seconds },
      grid: g ? { bpm: g.bpm, bar1: g.bar1, beatsPerBar: g.beatsPerBar, source: g.source } : null,
    };
    let clicks = null;
    if (S.mode === "bars") {
      if (!g) throw new Error("This beat's bars aren't set (step 2): type its BPM there, or record in Free mode.");
      const { from, count, loop } = barsSel(), last = core.lastBar(g, S.beat.duration);
      if (from > last) throw new Error(`Bar ${from} is past the end of the beat (the last bar is ${last}).`);
      const plan = core.loopPlan(g, { fromBar: from, bars: count, sr }); clicks = plan.clicks; delete plan.clicks;
      Object.assign(meta, { name: $("take-name").value.trim() || barsText({ from, count }), kind: "loop", hidden: true,
        p0: plan.p0, startAt: core.barStart(g, from), loop: { ...plan, repeat: loop } });
    } else {
      const startAt = +$("pos").value, pre = +$("preroll").value;
      Object.assign(meta, { name: $("take-name").value.trim() || `take ${S.takes.filter((t) => !t.hidden).length + 1}`,
        p0: Math.max(0, Math.min(startAt - pre, S.beat.duration - 1)), startAt });
    }
    const release = await lockTake(id);
    stopPlayback();
    const cap = startCapture(id);
    try { await waitFirst(cap); } catch (e) { release(); throw e; }
    const FB = Math.round((c.currentTime + 0.15) * sr), t0 = FB / sr;
    meta.FB = FB; meta.recStartFrame = cap.startFrame;
    await store.putTake(meta);
    const R = { meta, t0, release, sources: [], next: 0, timer: 0 };
    if (meta.loop) {
      R.clickBuf = toBuffer(core.clickSound(sr, clicks), sr);
      schedulePass(R, R.next++);
      if (meta.loop.repeat) schedulePass(R, R.next++);
      R.timer = setInterval(() => loopTick(R), 200);
    } else {
      const src = c.createBufferSource(); src.buffer = S.beat; src.connect(S.out); src.start(t0, meta.p0);
      src.onended = () => { if (S.recording === R) stopTake(null); };
      R.sources.push(src);
    }
    S.recording = R;
    try { S.wake = await navigator.wakeLock?.request("screen"); } catch { S.wake = null; }
    renderRecording();
  } catch (e) { fail(e); } finally { S.busy = false; }
}
// Time round i: the beat from the count-in bar plays at exactly FB + i * passFrames, with the 4 count-in clicks on top.
function schedulePass(R, i) {
  const c = S.ctx, m = R.meta, lp = m.loop, when = (m.FB + i * lp.passFrames) / m.sr;
  const durS = (lp.passFrames + (lp.repeat ? 0 : lp.tailFrames)) / m.sr;
  const b = c.createBufferSource(); b.buffer = S.beat; b.connect(S.out);
  if (lp.p0 >= 0) b.start(when, lp.p0, durS); else if (durS + lp.p0 > 0) b.start(when - lp.p0, 0, durS + lp.p0);   // bar 1: clicks first, then the beat
  const k = c.createBufferSource(); k.buffer = R.clickBuf; k.connect(S.out); k.start(when);
  R.sources.push(b, k);
  if (R.sources.length > 12) R.sources.splice(0, R.sources.length - 12);   // older rounds have finished playing
}
function loopTick(R) {
  if (S.recording !== R) { clearInterval(R.timer); return; }
  const c = S.ctx, m = R.meta, lp = m.loop;
  if (lp.repeat) { while ((m.FB + R.next * lp.passFrames) / m.sr < c.currentTime + lp.passFrames / m.sr + 0.5) schedulePass(R, R.next++); }
  else if (c.currentTime > (m.FB + lp.passFrames + lp.tailFrames) / m.sr + 0.1) stopTake(null);
}
async function stopTake(reason) {
  const R = S.recording; if (!R) return;
  S.recording = null; clearInterval(R.timer); renderRecording();
  for (const src of R.sources) { try { src.onended = null; src.stop(); } catch {} }
  const got = await stopCapture();
  R.release(); S.wake?.release?.().catch(() => {}); S.wake = null;
  if (!got || got.startFrame == null) { await store.deleteTake(R.meta.id); toast("Nothing was recorded."); return; }
  const why = reason || (got.saveError ? "the phone's storage is full" : null);
  if (R.meta.loop) return endLoop(R.meta, got, why);
  finalize(R.meta, got.audio, got.startFrame, got.gapFrames, why);
  await store.putTake(R.meta).catch(fail);
  S.takes = S.takes.filter((t) => t.id !== R.meta.id).concat(R.meta);
  renderTakes();
  const bad = R.meta.verdicts.filter((v) => v[0] === "bad");
  $("rec-info").className = "info " + (bad.length ? "bad" : "ok");
  $("rec-info").textContent = bad.length ? `Saved "${R.meta.name}", but: ${bad.map((v) => v[1]).join(" ")}` : `Saved "${R.meta.name}".`;
}
async function endLoop(meta, got, why) {
  const passes = finalizeLoop(meta, got.audio, got.startFrame, got.gapFrames, why);
  if (!passes.length) {
    await store.deleteTake(meta.id);
    $("rec-info").className = "info warn"; $("rec-info").textContent = "Stopped during the count-in: nothing to keep."; return;
  }
  for (const p of passes) await store.putTake(p).catch(fail);
  await store.putTake(meta).catch(fail);                      // last: until this is saved, a reload splits it again (same ids)
  S.takes = S.takes.filter((t) => t.id !== meta.id && t.src !== meta.id).concat(meta, passes);
  renderTakes();
  const bad = [...new Set(passes.flatMap((p) => p.verdicts.filter((v) => v[0] === "bad").map((v) => v[1])))];
  $("rec-info").className = "info " + (bad.length ? "bad" : "ok");
  $("rec-info").textContent = `Saved ${passes.length} take${passes.length === 1 ? "" : "s"} of ${barsText({ from: meta.loop.fromBar, count: meta.loop.bars })}.` + (bad.length ? ` But: ${bad.join(" ")}` : "");
}
// One loop recording -> one take per time round. They share the recording's saved audio (no copies).
function finalizeLoop(meta, raw, startFrame, gapFrames, reason) {
  const sr = meta.sr, lp = meta.loop, L = Math.round((meta.latencyMs * sr) / 1000), barF = lp.countInFrames / lp.countInBars;
  const parts = core.splitPasses({ captureLength: raw.length, recStartFrame: startFrame, beatStartFrame: meta.FB, latencyFrames: L, sr,
    p0: lp.p0, passFrames: lp.passFrames, tailFrames: lp.tailFrames, minFrames: lp.minFrames });
  const sameBeat = S.beatMono && S.beatInfo?.sha256 === meta.beat?.sha256 && S.beat.sampleRate === sr;
  const passes = parts.map((ps, idx) => {
    const audio = raw.subarray(ps.trim, ps.trim + ps.frames), head = audio.subarray(0, Math.min(audio.length, lp.passFrames));
    const p = {
      id: `${meta.id}-p${ps.i + 1}`, src: meta.id, name: `${meta.name} · ${ps.i + 1}`, created: meta.created + ps.i + 1, done: true, sr,
      p0: lp.p0, startAt: meta.startAt, latencyMs: meta.latencyMs, latencyMethod: meta.latencyMethod, mic: meta.mic,
      settings: meta.settings, beat: meta.beat, grid: meta.grid, trim: ps.trim, frames: ps.frames, beatStart: ps.beatStart,
      levels: core.levelReport(audio, sr),
      bleed: sameBeat && head.length > sr ? core.bleedReport(head, slicePad(S.beatMono, Math.round((ps.beatStart + 0.1) * sr), head.length), sr) : null,
      gapFrames, stopReason: idx === parts.length - 1 ? reason || null : null,
      bars: { from: lp.fromBar, count: lp.bars, countInBars: lp.countInBars, pass: ps.i + 1, complete: ps.complete },
      pass: { complete: ps.complete, gotBars: Math.max(0, (ps.gotFrames - lp.countInFrames) / barF), bars: lp.bars },
    };
    p.verdicts = core.verdicts(p);
    return p;
  });
  const loudest = Math.max(-200, ...passes.map((p) => p.levels.peakDb));      // a round you sat out isn't "is the mic plugged in?"
  if (loudest >= -40) for (const p of passes) p.verdicts = p.verdicts.map((v) => (/^Almost silent/.test(v[1]) ? ["warn", "Nothing rapped in this one."] : v));
  Object.assign(meta, { done: true, passes: passes.length, frames: raw.length, gapFrames, stopReason: reason || null });
  return passes;
}
function slicePad(x, from, n) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) { const j = from + i; if (j >= 0 && j < x.length) out[i] = x[j]; }
  return out;
}
function finalize(meta, raw, startFrame, gapFrames, reason) {
  const sr = meta.sr, L = Math.round((meta.latencyMs * sr) / 1000);
  const { trim, beatStart } = core.beatStartFor({ p0: meta.p0, recStartFrame: startFrame, beatStartFrame: meta.FB, latencyFrames: L, sr });
  const audio = raw.subarray(Math.min(trim, raw.length));
  const levels = core.levelReport(audio, sr);
  let bleed = null;
  if (S.beatMono && S.beatInfo?.sha256 === meta.beat?.sha256 && S.beat.sampleRate === sr && audio.length > sr) {
    bleed = core.bleedReport(audio, slicePad(S.beatMono, Math.round((beatStart + 0.1) * sr), audio.length), sr);
  }
  Object.assign(meta, { done: true, trim, beatStart, frames: audio.length, levels, bleed, gapFrames, stopReason: reason || null });
  meta.verdicts = core.verdicts(meta);
  return meta;
}
function renderRecording() {
  const on = !!S.recording, b = $("b-rec");
  b.classList.toggle("on", on); b.setAttribute("aria-label", on ? "Stop" : "Record");
  for (const id of ["b-cal", "b-test", "b-mic", "pos", "preroll", "beat-file", "mic-select", "pos-back", "pos-fwd", "m-bars", "m-free", "bar-from", "bar-count",
    "bar-loop", "bpm", "bpm-half", "bpm-double", "bar-earlier", "bar-later", "b-hear", "lyrics", "lyr-first", "lyr-per", "take-name"]) $(id).disabled = on;
  renderBars();
  if (on) $("rec-info").textContent = "";
  else renderPrompter(true);
}
// Runs on every screen frame AND every 40 ms: phones in battery saver draw few frames, and the lyrics must not wait for them.
function tick() {
  if (S.recording) {
    const R = S.recording, el = Math.max(0, S.ctx.currentTime - R.t0), h = heardPos(R);
    $("rec-clock").textContent = core.fmtTime(el);
    $("rec-info").className = "info dim";
    $("rec-info").textContent = R.meta.loop ? `${barsText({ from: R.meta.loop.fromBar, count: R.meta.loop.bars })} · time round ${h.pass}` : `Beat at ${core.fmtTime(h.t)}`;
    renderPrompter();
  }
}
(function frame() { tick(); requestAnimationFrame(frame); })();
setInterval(tick, 40);

// takes that were cut off by a crash / closed tab / dead battery: keep what was saved
let recoveredNow = 0;
async function recover() {
  const all = await store.listTakes();
  for (const m of all.filter((t) => !t.done)) {
    if (navigator.locks) {
      const free = await navigator.locks.request(`booth-take-${m.id}`, { ifAvailable: true }, (l) => !!l);
      if (!free) continue;                                   // still being recorded in another tab
    }
    const a = core.assemble(await store.takeChunks(m.id));
    if (!a.audio.length || m.FB == null) { await store.deleteTake(m.id); continue; }
    if (m.loop) {
      const passes = finalizeLoop(m, a.audio, a.startFrame, a.gapFrames, "the page closed while recording; kept what was saved");
      if (!passes.length) { await store.deleteTake(m.id); continue; }
      for (const p of passes) await store.putTake(p);
      await store.putTake(m); recoveredNow++; continue;
    }
    finalize(m, a.audio, a.startFrame, a.gapFrames, "the page closed while recording; kept what was saved");
    await store.putTake(m); recoveredNow++;
  }
  return store.listTakes();
}

// ------------------------------------------------------------------ takes list, playback
let audioCache = { key: null, audio: null };
async function takeAudio(t) {
  const key = t.src || t.id;
  if (audioCache.key !== key) audioCache = { key, audio: core.assemble(await store.takeChunks(key)).audio };
  const a = audioCache.audio;
  return a.subarray(Math.min(t.trim, a.length), Math.min(t.trim + t.frames, a.length));
}
function stopPlayback() { for (const s of S.playing) try { s.stop(); } catch {} S.playing = []; }
async function play(t, withBeat) {
  stopPlayback(); const c = ensureCtx(); await c.resume();
  const audio = await takeAudio(t), dur = audio.length / t.sr;
  const s = c.createBufferSource(); s.buffer = toBuffer(audio, t.sr); s.connect(S.out);
  const t0 = c.currentTime + 0.1; s.start(t0); S.playing = [s];
  if (withBeat) {
    if (!S.beat || S.beatInfo?.sha256 !== t.beat?.sha256) throw new Error(`Pick the beat this take was made with (${t.beat?.name || "unknown"}).`);
    const b = c.createBufferSource(); b.buffer = S.beat; b.connect(S.out);
    if (t.beatStart >= 0) b.start(t0, t.beatStart, dur); else b.start(t0 - t.beatStart, 0, dur + t.beatStart);
    S.playing.push(b);
  }
}
function renderTakes() {
  const ol = $("takes"); ol.replaceChildren();
  const takes = [...S.takes].filter((t) => t.done && !t.hidden).sort((a, b) => a.created - b.created);
  $("no-takes").hidden = takes.length > 0;
  for (const t of takes) {
    const li = document.createElement("li");
    const nm = document.createElement("div"); nm.className = "name"; nm.textContent = t.name;
    const meta = document.createElement("div"); meta.className = "meta";
    meta.textContent = `${core.fmtTime(t.frames / t.sr)} long · ${t.bars ? `${barsText(t.bars)}, time round ${t.bars.pass} (count-in at ${core.fmtTime(t.beatStart)})` : `starts at ${core.fmtTime(t.beatStart)} in the beat`} · ${new Date(t.created).toLocaleString()}`;
    const ul = document.createElement("ul"); ul.className = "checks";
    for (const [cls, text] of t.verdicts || []) line(ul, cls, text);
    const row = document.createElement("div"); row.className = "row";
    const btn = (label, fn) => { const b = document.createElement("button"); b.textContent = label; b.onclick = () => fn().catch(fail); row.append(b); };
    btn("▶ with beat", () => play(t, true));
    btn("▶ voice", () => play(t, false));
    btn("■", async () => stopPlayback());
    btn("Rename", async () => { const n = prompt("Name", t.name); if (n && n.trim()) { t.name = n.trim().slice(0, 40); await store.putTake(t); renderTakes(); } });
    btn("Delete", async () => {
      if (!confirm(`Delete "${t.name}"? This can't be undone.`)) return;
      await store.deleteTake(t.id); S.takes = S.takes.filter((x) => x.id !== t.id);
      if (t.src && !S.takes.some((x) => x.src === t.src)) {          // last take of a loop: now its recording can go too
        await store.deleteTake(t.src); S.takes = S.takes.filter((x) => x.id !== t.src);
        if (audioCache.key === t.src) audioCache = { key: null, audio: null };
      }
      renderTakes();
    });
    li.append(nm, meta, ul, row); ol.append(li);
  }
}

// ------------------------------------------------------------------ export
async function buildZip() {
  const takes = S.takes.filter((t) => t.done && t.frames > 0 && !t.hidden).sort((a, b) => a.created - b.created);
  if (!takes.length) throw new Error("No takes yet.");
  $("export-info").className = "info dim"; $("export-info").textContent = "Packing…";
  const files = [], session = {
    app: "booth", version: core.APP_VERSION, exported: new Date().toISOString(), userAgent: navigator.userAgent,
    beat: S.beatInfo, latency: S.latency,
    grid: S.grid && { bpm: S.grid.bpm, bar1: S.grid.bar1, beatsPerBar: S.grid.beatsPerBar, source: S.grid.source, fit: S.grid.fit, driftMs: S.grid.driftMs, moved: S.grid.moved || 0 },
    lyrics: S.lines.length ? { file: "lyrics.txt", ...lyrSettings(), lines: S.lines } : null,
    takes: [],
  };
  let i = 0;
  for (const t of takes) {
    const audio = await takeAudio(t);
    const file = `takes/${String(++i).padStart(2, "0")}-${core.safeName(t.name)}.wav`;
    files.push({ name: file, data: core.encodeWav(audio, t.sr) });
    session.takes.push({
      file, name: t.name, created: new Date(t.created).toISOString(), sampleRate: t.sr, frames: audio.length,
      beatStart: t.beatStart, startAt: t.startAt, latencyMs: t.latencyMs, latencyMethod: t.latencyMethod, mic: t.mic,
      settings: t.settings, beat: t.beat, levels: t.levels, bleed: t.bleed, gapFrames: t.gapFrames, stopReason: t.stopReason,
      verdicts: t.verdicts, bars: t.bars || null, grid: t.grid || null,
    });
  }
  if (S.lines.length) files.unshift({ name: "lyrics.txt", data: new TextEncoder().encode($("lyrics").value) });
  files.unshift({ name: "session.json", data: new TextEncoder().encode(JSON.stringify(session, null, 2)) });
  const d = new Date(), stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}`;
  const blob = new Blob(core.zipParts(files), { type: "application/zip" });
  S.lastZip = { blob, name: `booth-${stamp}.zip`, takes: takes.length };
  $("export-info").className = "info ok"; $("export-info").textContent = `${S.lastZip.name}: ${takes.length} takes, ${(blob.size / 1e6).toFixed(1)} MB`;
  return S.lastZip;
}
async function download() {
  const z = await buildZip(), a = document.createElement("a");
  a.href = URL.createObjectURL(z.blob); a.download = z.name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function share() {
  const z = S.lastZip && S.lastZip.takes === S.takes.filter((t) => t.done && t.frames > 0 && !t.hidden).length ? S.lastZip : await buildZip();
  const file = new File([z.blob], z.name, { type: "application/zip" });
  if (!navigator.canShare?.({ files: [file] })) throw new Error("Sharing files isn't supported in this browser. Use Download.");
  try { await navigator.share({ files: [file], title: z.name }); }
  catch (e) { if (e.name === "NotAllowedError") throw new Error("Tap Share again (the zip is ready now)."); if (e.name !== "AbortError") throw e; }
}

// ------------------------------------------------------------------ test mode: a simulated mic
// The beat and clicks go into the "mic" after a delay, plus a fake voice, so the whole timing path can be checked.
function fakeStream() {
  const c = S.ctx, dest = c.createMediaStreamDestination();
  const delay = c.createDelay(2); delay.delayTime.value = (+params.get("delay") || 180) / 1000;
  const leak = c.createGain(); leak.gain.value = params.has("leak") ? +params.get("leak") : 1;
  S.out.connect(delay); delay.connect(leak).connect(dest);
  const osc = c.createOscillator(); osc.type = "sawtooth"; osc.frequency.value = 140;
  const voice = c.createGain(); voice.gain.value = 0.02; osc.connect(voice).connect(dest); osc.start();
  window.__booth.fake = { leak, delay, voice };
  return dest.stream;
}
Object.assign(window.__booth, {
  testBeat(seconds = 20, bpm = 96) {
    const sr = ensureCtx().sampleRate, n = Math.round(seconds * sr), x = new Float32Array(n), step = 30 / bpm;
    let s = 7; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let k = 0; k * step < seconds; k++) {
      const i0 = Math.round(k * step * sr);
      for (let i = 0; i < 0.12 * sr && i0 + i < n; i++) {
        const env = Math.exp(-i / (0.03 * sr));
        x[i0 + i] += k % 2 ? 0.25 * r() * env : 0.6 * Math.sin((2 * Math.PI * 55 * i) / sr) * env;
      }
    }
    for (let i = 0; i < n; i++) x[i] += 0.03 * r();
    return x;
  },
  async useTestBeat(seconds = 20, bpm = 96) {
    const x = this.testBeat(seconds, bpm), wav = core.encodeWav(x, S.ctx.sampleRate);
    await useBeat("test beat.wav", wav.buffer.slice(0), false);
    return S.beatInfo;
  },
  recordTake, stopTake, calibrate, buildZip, recover, micOn, setMode, setBpm, moveBarLine, hearBars, heardPos, renderPrompter, takeAudio,
  async upload(base) {
    const z = await buildZip();
    await fetch(`${base}/${z.name}`, { method: "PUT", body: z.blob });
    await fetch(`${base}/beat.wav`, { method: "PUT", body: core.encodeWav(S.beatMono, S.beat.sampleRate) });
    return z.name;
  },
});

// ------------------------------------------------------------------ wiring
$("b-mic").onclick = () => micOn($("mic-select").value || null).catch(fail);
$("mic-select").onchange = () => micOn($("mic-select").value).catch(fail);
$("b-test").onclick = () => micTest().catch(fail);
$("beat-file").onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try { await useBeat(f.name, await f.arrayBuffer(), true); } catch (err) { fail(err); }
  e.target.value = "";
};
$("b-cal").onclick = () => calibrate().catch(fail);
$("pos").oninput = () => { renderPos(); renderPrompter(true); };
$("pos-back").onclick = () => { $("pos").value = Math.max(0, +$("pos").value - 1); renderPos(); renderPrompter(true); };
$("pos-fwd").onclick = () => { $("pos").value = Math.min(+$("pos").max, +$("pos").value + 1); renderPos(); renderPrompter(true); };
$("bpm").onchange = () => setBpm(+$("bpm").value).catch(fail);
$("bpm-half").onclick = () => S.grid && setBpm(+(S.grid.bpm / 2).toFixed(3)).catch(fail);
$("bpm-double").onclick = () => S.grid && setBpm(+(S.grid.bpm * 2).toFixed(3)).catch(fail);
$("bar-earlier").onclick = () => moveBarLine(-1).catch(fail);
$("bar-later").onclick = () => moveBarLine(1).catch(fail);
$("b-hear").onclick = () => hearBars().catch(fail);
$("lyrics").oninput = onLyrics; $("lyr-first").oninput = onLyrics; $("lyr-per").onchange = onLyrics;
$("m-bars").onclick = () => setMode("bars"); $("m-free").onclick = () => setMode("free");
$("bars-prev").onclick = () => stepBars(-1); $("bars-next").onclick = () => stepBars(1);
$("bar-from").oninput = () => { renderBars(); renderPrompter(true); saveUi(); };
$("bar-count").onchange = () => { renderBars(); renderPrompter(true); saveUi(); };
$("bar-loop").onchange = saveUi;
$("b-rec").onclick = () => (S.recording ? stopTake(null) : recordTake()).catch?.(fail);
$("b-zip").onclick = () => download().catch(fail);
$("b-share").onclick = () => share().catch(fail);
document.addEventListener("visibilitychange", () => {
  if (document.hidden && S.recording) stopTake("the screen turned off or you left the page");
});
window.addEventListener("beforeunload", (e) => { if (S.recording) { e.preventDefault(); e.returnValue = ""; } });

(async function boot() {
  try {
    S.latency = (await store.kvGet("latency")) || null;
    const ui = await store.kvGet("ui"), ly = await store.kvGet("lyrics");
    if (ui) { $("bar-from").value = ui.from || 1; $("bar-count").value = String(ui.count || 2); $("bar-loop").checked = ui.loop !== false; }
    if (ly) { $("lyrics").value = ly.text || ""; $("lyr-first").value = ly.firstBar || 1; $("lyr-per").value = String(ly.barsPerLine || 1); }
    parseLyr(); renderLyricsInfo(); setMode(ui?.mode || "bars");
    const saved = await store.kvGet("beat");
    if (saved) await useBeat(saved.name, saved.bytes, false).catch(() => toast("Your saved beat couldn't be loaded. Pick it again."));
    S.takes = await recover();
    renderTakes(); renderCal();
    if (recoveredNow) toast("A take was cut off last time. What was saved is in your takes.", true, 12000);
  } catch (e) { fail(new Error("This browser won't let the page save anything (private mode?). Recording works, but takes are lost if the page closes.")); }
  if ("serviceWorker" in navigator && !FAKE && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
