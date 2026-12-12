import * as core from "./core.js";
import * as store from "./store.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const FAKE = params.has("fake");                 // test mode: a simulated mic, see fakeStream()
const S = {
  ctx: null, out: null, stream: null, track: null, settings: {}, src: null, rec: null, workletReady: false,
  beat: null, beatMono: null, beatInfo: null, latency: null, cap: null, recording: null, busy: false,
  takes: [], playing: [], meter: 0, lastZip: null, wake: null,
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
}
function renderBeat() {
  const p = $("pos");
  if (!S.beat) { $("beat-info").textContent = ""; p.max = 0; return; }
  $("beat-info").className = "info ok";
  $("beat-info").textContent = `${S.beatInfo.name} · ${core.fmtTime(S.beatInfo.seconds)}`;
  p.max = Math.max(0, S.beat.duration - 1).toFixed(1); renderPos();
}
function renderPos() { $("pos-out").textContent = core.fmtTime(+$("pos").value); }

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
    const startAt = +$("pos").value, pre = +$("preroll").value;
    const p0 = Math.max(0, Math.min(startAt - pre, S.beat.duration - 1));
    const lat = S.latency || estimateLatency();
    const id = core.newId();
    const meta = {
      id, name: $("take-name").value.trim() || `take ${S.takes.length + 1}`, created: Date.now(), done: false, sr, p0, startAt,
      latencyMs: lat.ms, latencyMethod: lat.method, mic: S.track?.label || "",
      settings: Object.fromEntries(Object.keys(core.FLAG_NAMES).map((k) => [k, S.settings[k]])),
      beat: S.beatInfo && { name: S.beatInfo.name, sha256: S.beatInfo.sha256, seconds: S.beatInfo.seconds },
    };
    const release = await lockTake(id);
    stopPlayback();
    const cap = startCapture(id);
    try { await waitFirst(cap); } catch (e) { release(); throw e; }
    const src = c.createBufferSource(); src.buffer = S.beat; src.connect(S.out);
    const t0 = c.currentTime + 0.15; src.start(t0, p0);
    meta.FB = Math.round(t0 * sr); meta.recStartFrame = cap.startFrame;
    await store.putTake(meta);
    src.onended = () => { if (S.recording?.meta.id === id) stopTake(null); };
    S.recording = { meta, src, t0, release };
    try { S.wake = await navigator.wakeLock?.request("screen"); } catch { S.wake = null; }
    renderRecording();
  } catch (e) { fail(e); } finally { S.busy = false; }
}
async function stopTake(reason) {
  const R = S.recording; if (!R) return;
  S.recording = null; renderRecording();
  try { R.src.onended = null; R.src.stop(); } catch {}
  const got = await stopCapture();
  R.release(); S.wake?.release?.().catch(() => {}); S.wake = null;
  if (!got || got.startFrame == null) { await store.deleteTake(R.meta.id); toast("Nothing was recorded."); return; }
  finalize(R.meta, got.audio, got.startFrame, got.gapFrames, reason || (got.saveError ? "the phone's storage is full" : null));
  await store.putTake(R.meta).catch(fail);
  S.takes = S.takes.filter((t) => t.id !== R.meta.id).concat(R.meta);
  renderTakes();
  const bad = R.meta.verdicts.filter((v) => v[0] === "bad");
  $("rec-info").className = "info " + (bad.length ? "bad" : "ok");
  $("rec-info").textContent = bad.length ? `Saved "${R.meta.name}", but: ${bad.map((v) => v[1]).join(" ")}` : `Saved "${R.meta.name}".`;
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
  for (const id of ["b-cal", "b-test", "b-mic", "pos", "preroll", "beat-file", "mic-select"]) $(id).disabled = on;
  if (on) $("rec-info").textContent = "";
}
(function clock() {
  if (S.recording) {
    const R = S.recording, el = Math.max(0, S.ctx.currentTime - R.t0);
    $("rec-clock").textContent = core.fmtTime(el);
    $("rec-info").className = "info dim"; $("rec-info").textContent = `Beat at ${core.fmtTime(R.meta.p0 + el)}`;
  }
  requestAnimationFrame(clock);
})();

// takes that were cut off by a crash / closed tab / dead battery: keep what was saved
async function recover() {
  const all = await store.listTakes();
  for (const m of all.filter((t) => !t.done)) {
    if (navigator.locks) {
      const free = await navigator.locks.request(`booth-take-${m.id}`, { ifAvailable: true }, (l) => !!l);
      if (!free) continue;                                   // still being recorded in another tab
    }
    const a = core.assemble(await store.takeChunks(m.id));
    if (!a.audio.length || m.FB == null) { await store.deleteTake(m.id); continue; }
    finalize(m, a.audio, a.startFrame, a.gapFrames, "the page closed while recording; kept what was saved");
    await store.putTake(m);
  }
  return store.listTakes();
}

// ------------------------------------------------------------------ takes list, playback
async function takeAudio(t) {
  const a = core.assemble(await store.takeChunks(t.id));
  return a.audio.subarray(Math.min(t.trim, a.audio.length), Math.min(t.trim + t.frames, a.audio.length));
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
  const takes = [...S.takes].filter((t) => t.done).sort((a, b) => a.created - b.created);
  $("no-takes").hidden = takes.length > 0;
  for (const t of takes) {
    const li = document.createElement("li");
    const nm = document.createElement("div"); nm.className = "name"; nm.textContent = t.name;
    const meta = document.createElement("div"); meta.className = "meta";
    meta.textContent = `${core.fmtTime(t.frames / t.sr)} long · starts at ${core.fmtTime(t.beatStart)} in the beat · ${new Date(t.created).toLocaleString()}`;
    const ul = document.createElement("ul"); ul.className = "checks";
    for (const [cls, text] of t.verdicts || []) line(ul, cls, text);
    const row = document.createElement("div"); row.className = "row";
    const btn = (label, fn) => { const b = document.createElement("button"); b.textContent = label; b.onclick = () => fn().catch(fail); row.append(b); };
    btn("▶ with beat", () => play(t, true));
    btn("▶ voice", () => play(t, false));
    btn("■", async () => stopPlayback());
    btn("Rename", async () => { const n = prompt("Name", t.name); if (n && n.trim()) { t.name = n.trim().slice(0, 40); await store.putTake(t); renderTakes(); } });
    btn("Delete", async () => { if (confirm(`Delete "${t.name}"? This can't be undone.`)) { await store.deleteTake(t.id); S.takes = S.takes.filter((x) => x.id !== t.id); renderTakes(); } });
    li.append(nm, meta, ul, row); ol.append(li);
  }
}

// ------------------------------------------------------------------ export
async function buildZip() {
  const takes = S.takes.filter((t) => t.done && t.frames > 0).sort((a, b) => a.created - b.created);
  if (!takes.length) throw new Error("No takes yet.");
  $("export-info").className = "info dim"; $("export-info").textContent = "Packing…";
  const files = [], session = {
    app: "booth", version: core.APP_VERSION, exported: new Date().toISOString(), userAgent: navigator.userAgent,
    beat: S.beatInfo, latency: S.latency, takes: [],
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
      verdicts: t.verdicts,
    });
  }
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
  const z = S.lastZip && S.lastZip.takes === S.takes.filter((t) => t.done && t.frames > 0).length ? S.lastZip : await buildZip();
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
  async useTestBeat() {
    const x = this.testBeat(), wav = core.encodeWav(x, S.ctx.sampleRate);
    await useBeat("test beat.wav", wav.buffer.slice(0), false);
    return S.beatInfo;
  },
  recordTake, stopTake, calibrate, buildZip, recover, micOn,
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
$("pos").oninput = renderPos;
$("pos-back").onclick = () => { $("pos").value = Math.max(0, +$("pos").value - 1); renderPos(); };
$("pos-fwd").onclick = () => { $("pos").value = Math.min(+$("pos").max, +$("pos").value + 1); renderPos(); };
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
    const saved = await store.kvGet("beat");
    if (saved) await useBeat(saved.name, saved.bytes, false).catch(() => toast("Your saved beat couldn't be loaded. Pick it again."));
    S.takes = await recover();
    renderTakes(); renderCal();
    if (S.takes.some((t) => /page closed/.test(t.stopReason || "") && Date.now() - t.created < 864e5)) toast("A take was cut off last time. What was saved is in your takes.", true, 12000);
  } catch (e) { fail(new Error("This browser won't let the page save anything (private mode?). Recording works, but takes are lost if the page closes.")); }
  if ("serviceWorker" in navigator && !FAKE && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
