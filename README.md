# booth

Record your rap over your own beat on your phone: raw WAV, on time, nothing uploaded.

**Open:** https://ganesh-kute.github.io/booth/ (Chrome on Android, Safari on iPhone). Add it to your home screen and it works like an app, offline too.

## How to use

1. **Mic.** Plug your mic in, tap *Turn on the mic*. The page turns off the phone's noise removal, auto volume and echo cancelling, and shows what the phone actually did. Red means the phone kept changing your voice.
2. **Beat.** Pick your beat file (mp3, wav or m4a). It stays on your phone. The page finds the tempo and where bar 1 starts. Tap *Hear the bars*: the high click should land on the "1" of each bar. If it doesn't, use *-1 beat* / *+1 beat*, or type the BPM (*½×* / *2×* if it found half or double speed).
3. **Delay check.** Put one headphone right on the mic and tap *Start*. Six clicks measure how late your phone and headphones play the beat, so every take lands on time. Redo it when you change headphones.
4. **Lyrics.** Paste your lyrics, one line per bar. `[Hook]` on its own line is a label, not a bar. An empty line is a bar with no words. Say which bar the first line is on (bar 1 starts at 0:00, so 0:30 at 96 BPM is bar 13), and whether each line is 1 or 2 bars.
5. **Record.**
   - **Bars** (default): pick the bars (from bar, 1/2/4/8 bars). You hear 4 clicks, then the beat from that bar, with the words on screen a moment before each bar. With *Loop* on it goes round again until you stop, and every round is saved as its own take. *Next* moves on to the next bars.
   - **Free:** pick where in the beat to start and a lead-in, then rap as long as you like.
6. **Send.** *Download all* or *Share*: one zip with every take as 24-bit WAV, `session.json` (where each take sits in the beat, the tempo and bars) and `lyrics.txt`. Send it by USB, Google Drive or email. Not WhatsApp: it re-compresses audio.

Each take is checked as soon as you stop: too loud (distorted), almost silent, the beat leaking into the mic, phone processing left on, delay check not done, a round cut short. Takes are saved every second while you record, so a crash, a call or a locked screen keeps what was recorded.

**Timing test:** record a take named `clap test` where you clap along with the beat.

## Checking an export on a PC

```
python tools/check_export.py booth-YYYYMMDD-HHMM.zip --beat your-beat.mp3
```

It checks every file against `session.json` and prints the tempo, bars and lyrics. It also reads zips from booth 1.0. If the beat leaked into a take, it reports how far the timing is off. For a `clap test`, it compares your claps to the beat's hits.

## Development

```
npm test                      # core: WAV, ZIP, delay check, take timing, leak and level checks,
                              # tempo and bar detection on 8 kinds of drum beats, lyrics, loop rounds
python test/serve.py 8765     # then open http://localhost:8765/?fake=1&delay=180
```

`?fake=1` replaces the mic with a simulated one: the beat and clicks come back into it after `delay` ms. This lets the whole timing path be tested without a phone. `window.__booth` exposes the test hooks.
