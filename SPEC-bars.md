# booth 1.1: lyrics on screen + bar mode

## Who uses it, and when
One person rapping alone at home with the phone in front of them and headphones on. The phone could be Android or iPhone, with wired or Bluetooth headphones. The beat is their own file: a YouTube download, a producer's mp3, or a 70–160 BPM beat with or without an intro. The lyrics are their own, in Hinglish or Devanagari, pasted from notes or WhatsApp. They read the screen from an arm's length away while rapping, so they can't scroll or tap.

## What it does
- **Bars of the beat:** booth finds the tempo (BPM) and where bar 1 starts by itself. You can check it by ear ("Hear the bars" plays clicks over the beat, with the first beat of each bar higher), and you can fix it by typing the BPM, using ½× or 2×, or moving the bar line by one beat. The grid is saved separately for each beat file.
- **Lyrics:** one line per bar (or per 2 bars). A line inside `[brackets]` is a label and does not take a bar. An empty line is a bar with no words. You set which bar line 1 is on. While recording, the current line shows big with the next line under it, and it moves to the next line a little before the bar starts.
- **Bar mode:** pick "from bar N, for 1/2/4/8 bars". You hear one bar of the beat with 4 count-in clicks, then the bars. With Loop on, it goes back to the count-in and repeats until you stop. Every time round is saved as its own take, at its exact place in the beat.

## Every way it goes wrong, and what the person sees
| What goes wrong | What they would see if we did nothing (the "wrong but green" case) | What booth does |
|---|---|---|
| Tempo detected at half or double speed (e.g. 70 instead of 140) | Lyrics change every 2 bars, or every half bar; bar mode records the wrong length | Shows the BPM and bar length; "Hear the bars" makes it audible; ½× and 2× buttons |
| Tempo slightly off (96.3 instead of 96) | Fine at the start, then lyrics drift late by the end of the song | Fits the tempo over the WHOLE beat and reports how far the grid is from the drum hits at the start, middle and end; warns if it drifts more than 15 ms |
| Bar line one beat (or half a bar) off | Lyrics flip on beat 2; count-in starts mid-bar | Shows it; "Hear the bars" makes it audible; buttons to move the bar line by one beat |
| Beat with no steady drums, a tempo change, or no beat at all | Grid looks confident and is meaningless | Low fit gives a "not sure" warning in words, and asks you to type the BPM; bar mode still works on the typed grid |
| Wrong grid | Takes would be placed wrong | **Every take still stores its exact time in the beat in seconds.** Bar numbers are only labels: fixing the grid later loses nothing |
| Lyrics: empty, very long lines, Windows line endings, labels, more lines than the beat has bars | Lines silently never show, or show with a stray `\r` | Long lines wrap; `\r` is stripped; the summary says "lines → bars 5–28" and warns "3 lines are past the end of the beat" |
| Bar 1 chosen with a count-in (the count-in falls before the beat starts) | Error, or the beat starts early | Silence plus clicks for the count-in, then the beat on time |
| Bars chosen past the end of the beat | Records silence | Refused, with the last bar named |
| Stop pressed in the middle of a pass | A half pass saved as if complete | Saved if you got past the count-in, marked "Cut short: 1.3 of 2 bars"; dropped if it stopped during the count-in |
| Last word runs past the end of the section | Cut off | Each pass keeps half a bar after the section |
| Crash, closed tab, phone call or locked screen mid-loop | Lost passes, or passes saved twice after recovery | The whole loop is saved every second as one recording; on the next load it's split into passes with fixed ids, so splitting again overwrites instead of duplicating |
| Deleting one pass | Deletes the audio of every pass, or leaves audio nobody can reach taking up storage | Passes share one recording; that recording is removed only when its last pass is deleted |
| Bluetooth delay | Lyrics flip before you hear the bar | The display follows what you HEAR (the phone's output delay, or half of the delay check if the phone doesn't report it) |
| Takes from booth 1.0 already on the phone | Disappear or won't export | Old takes load, play and export unchanged (tested on the 1.0 takes saved in the test browser) |
| A 1.0 zip given to the new checker | Crash | New fields are optional; tested on the 1.0 export |
| Old page cached by the service worker | The new buttons don't appear | Cache name bumped, network first; the footer shows the version (1.1.0) |
| Slow phone | Display jank makes you lose your place | The screen changes only when the line or the beat changes. Audio runs on its own thread, so jank can't drop audio |

## What it costs when it goes wrong
At worst, a take shows the wrong lyrics or the wrong bar number. The audio and its true position in the beat are never affected, so nothing has to be re-recorded because of a grid mistake.

## Real users
Everything stays on the phone: beat, lyrics and takes. Lyrics go out only inside the zip you choose to send (`lyrics.txt` + `session.json`). There's no server, no account and no cost per use. The most likely support question will be "the lyrics come in a beat late", answered with "move the bar line −1 beat" and "Hear the bars".

## Found while testing (added after the first build)

| What went wrong | What the user would have seen | Now |
|---|---|---|
| Part of the song jumps off the grid (an edit, a skipped beat) while the rest fits | "On the drum hits from start to end" and bars that are wrong for half the song | Fit is measured per quarter of the music; one weak quarter gives "Around m:ss-m:ss the drums don't sit on these bars" (test: half-beat jump at 45 s) |
| Words drawn only on screen frames; a phone in battery saver draws ~2 frames a second | Lyrics up to 2 s late, wrong but no error | Prompter also updates every 40 ms: measured 0-54 ms late at 2 frames/s, words still flip ~0.1 s before the bar |
| Count-in showed "4" for a moment before "1" | A wrong count right at the start | Count is taken from the first click; blank before it |
| A grid saved by an older detector | Old wrong bars kept forever | Saved automatic grids carry a version and are found again; a BPM or bar line set by hand is always kept |

## Not covered
- Beats with a tempo change partway through (one grid per beat).
- Time signatures other than 4 beats a bar.
- Real-phone timing of the display. The test browser's mic is simulated.
