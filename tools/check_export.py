"""Check a booth export on the PC: every file opens and matches session.json, and the timing is right.

    python tools/check_export.py booth-YYYYMMDD-HHMM.zip [--beat BEAT_FILE]

With --beat (the same beat file you picked on the phone):
  * if the beat leaked into the mic, says how many ms the take's timing is off (0 = perfect)
  * for takes with "clap" in the name, compares your claps to the beat's hits (clap along to the beat to test timing)
"""
import argparse, hashlib, io, json, sys, zipfile
import numpy as np, soundfile as sf
from scipy.signal import fftconvolve, resample_poly, stft, find_peaks, medfilt

sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def db(x): return 20 * np.log10(x + 1e-12)


def dec(x, sr):
    f = max(1, round(sr / 8000)); n = len(x) // f
    return x[:n * f].reshape(n, f).mean(1), sr / f


def lag_search(rec, ref, srd, max_s=0.3):
    """how much later the ref shows up in rec, searched over +-max_s; and how loud it is relative to rec"""
    m = min(len(rec), len(ref)); r, b = rec[:m], ref[:m]
    c = fftconvolve(r, b[::-1], mode="full"); mid = m - 1; L = int(max_s * srd)
    seg = c[mid - L: mid + L + 1]; k = int(np.argmax(np.abs(seg))); lag = k - L
    bb = b[max(0, -lag): m - max(0, lag)]; g = seg[k] / max(np.sum(bb ** 2), 1e-20)
    return lag / srd * 1000, 10 * np.log10(g * g * np.sum(bb ** 2) / max(np.sum(r ** 2), 1e-20))


def onsets(x, sr):
    hop = int(sr * 0.005); _, t, Z = stft(x, sr, nperseg=1024, noverlap=1024 - hop)
    M = np.log1p(100 * np.abs(Z)); fl = np.maximum(0, np.diff(M, axis=1)).sum(0); fl = np.maximum(0, fl - medfilt(fl, 41))
    pk, _ = find_peaks(fl, height=np.percentile(fl, 90) * 0.5, distance=int(0.1 / 0.005)); return t[1:][pk]


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("zip"); ap.add_argument("--beat"); a = ap.parse_args()
    z = zipfile.ZipFile(a.zip); bad = z.testzip()
    if bad: sys.exit(f"FAIL: {bad} is damaged inside the zip")
    S = json.loads(z.read("session.json")); problems = 0
    print(f"booth {S['version']}, exported {S['exported']}, {len(S['takes'])} takes")
    print(f"  phone: {S.get('userAgent', '?')}")
    lat = S.get("latency") or {}
    print(f"  delay check: {lat.get('ms', '–')} ms ({lat.get('method', 'not done')}, clicks within {lat.get('spreadMs', '–')} ms)")
    g = S.get("grid")
    if g:
        print(f"  bars: {g['bpm']:.2f} BPM, bar 1 at {g['bar1']:.3f} s ({g.get('source')}, fit {g.get('fit')}, drift {g.get('driftMs')} ms"
              f"{', bar line moved by hand %+d beat(s)' % g['moved'] if g.get('moved') else ''})")
    ly = S.get("lyrics")
    if ly:
        names = z.namelist()
        if ly.get("file") not in names:
            print(f"  lyrics: session.json lists {ly.get('file')} but it is NOT in the zip"); problems += 1
        else:
            lines = ly.get("lines") or []
            print(f"  lyrics: {ly['file']}, {len(lines)} lines from bar {ly.get('firstBar')} ({ly.get('barsPerLine')} bar(s) per line)")
    beat = None
    if a.beat:
        raw = open(a.beat, "rb").read()
        same = hashlib.sha256(raw).hexdigest() == (S.get("beat") or {}).get("sha256")
        print(f"  beat: {a.beat} -> {'SAME file the phone used' if same else 'NOT the file the phone used (timing checks may be off)'}")
        beat, bsr = sf.read(io.BytesIO(raw), always_2d=True); beat = beat.mean(1)
    for t in S["takes"]:
        x, sr = sf.read(io.BytesIO(z.read(t["file"]))); info = sf.info(io.BytesIO(z.read(t["file"])))
        ok = sr == t["sampleRate"] and len(x) == t["frames"] and info.subtype == "PCM_24" and info.channels == 1
        problems += not ok
        clip = int(np.sum(np.abs(x) >= 0.99))
        print(f"\n[{t['name']}] {t['file']}: {len(x) / sr:.2f} s, {sr} Hz, {info.subtype}, {'matches session.json' if ok else 'DOES NOT MATCH session.json'}")
        b = t.get("bars")
        if b:
            span = f"bar {b['from']}" if b["count"] == 1 else f"bars {b['from']}-{b['from'] + b['count'] - 1}"
            print(f"  bar mode: {span}, time round {b['pass']}, {'complete' if b['complete'] else 'CUT SHORT'} (1 count-in bar first)")
        print(f"  starts at {t['beatStart']:.3f} s in the beat | loudest {db(np.abs(x).max()):.1f} dB | clipped samples {clip}")
        flags = {k: v for k, v in (t.get("settings") or {}).items() if v is not None}
        print(f"  phone processing: {flags or 'not reported'} | mic: {t.get('mic') or '?'}")
        for lvl, txt in t.get("verdicts") or []: print(f"  {lvl:4s} {txt}")
        if beat is not None:
            b = resample_poly(beat, sr, bsr) if bsr != sr else beat
            i0 = int(round(t["beatStart"] * sr)); seg = np.zeros(len(x)); src = b[max(0, i0): i0 + len(x)]
            seg[max(0, -i0): max(0, -i0) + len(src)] = src
            own = len(x)
            if t.get("bars") and t.get("grid"):          # after its bars a loop round hears the NEXT round's count-in, not the beat going on
                own = min(own, round((t["bars"]["count"] + t["bars"].get("countInBars", 1)) * 240 / t["grid"]["bpm"] * sr))
            r8, srd = dec(x[:own], sr); b8, _ = dec(seg[:own], sr)
            off, lvl = lag_search(r8, b8, srd)
            if lvl > -20: print(f"  beat found in the mic at {lvl:.0f} dB: the take's timing is off by {off:+.1f} ms")
            else: print(f"  no beat in the mic ({lvl:.0f} dB), so timing can't be read from the take itself")
            if "clap" in t["name"].lower():
                oc, ob = onsets(x, sr), onsets(seg, sr)
                d = [c - ob[np.argmin(np.abs(ob - c))] for c in oc if len(ob) and np.min(np.abs(ob - c)) < 0.15]
                if len(d) >= 4: print(f"  claps vs beat hits: median {np.median(d) * 1000:+.0f} ms, middle half within {np.subtract(*np.percentile(d, [75, 25])) * 1000:.0f} ms ({len(d)} claps)")
                else: print(f"  claps: only {len(d)} matched a beat hit; clap louder, on the kick and snare")
    print(f"\n{'OK' if not problems else f'{problems} PROBLEM(S)'}: {len(S['takes'])} takes checked")
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
