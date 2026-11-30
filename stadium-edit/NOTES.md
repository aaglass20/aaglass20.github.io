# Stadium Edit — Notes

Clean warmup music for a gym or field PA. The user loads songs they own, each song gets an
**edit map** (a list of timestamped cues), and Game Day plays the songs already censored.

The first version (live listening with the Web Speech API and a 10-second delay) was dropped:
detection on music was too unreliable. Nothing is detected at play time any more.

## How it works

1. **Playlist** — audio files are stored in the browser (IndexedDB), with a small record per song.
2. **Auto-draft** — Whisper runs in the browser (transformers.js in a web worker, WebGPU when
   available) and returns word-level timestamps. Flagged words become cues. The audio is not uploaded.
   The song is heard in 30 s passes that start every 10 s, so each moment is heard three times;
   cues are the union of every pass, and the transcript is the passes folded together (`foldPasses`).
3. **Review** — waveform editor: drag cue edges, nudge by 50 ms, hold M to mark by ear, double-click
   a transcript word to censor it. The user marks the song **Ready**.
4. **Game Day** — plays only Ready songs, auto-advances, has Fade out and a Kill Sound button.

## Data model

Song record (`songs` store): `{ id, title, fileName, duration, cues, words, status, order }`

- `status`: `unchecked` → `draft` (has cues or was auto-drafted) → `ready` (a person signed off)
- `cues`: `{ id, start, end, word, source: 'auto' | 'manual', mode? }` — times in seconds;
  `mode` overrides the default censor style for that one cue
- `words`: the transcript, `{ s, e, w }` per word, or `null` before auto-draft

Any hand edit turns a cue `manual`. Re-running auto-draft replaces `auto` cues and keeps `manual` ones.

Settings (localStorage `stadium-edit:settings`): `mode`, `padMs`, `level`, `extraWords`, `readyOnly`, `model`.

## Censor styles (`renderCensored` in `src/lib/engine.js`)

The censored copy of a song is rendered into its own buffer from the cue list, so playback is
exact. Each cue is widened by `padMs` and gets 12 ms fades outside that.

| Style | What it does |
|---|---|
| `mute` | Silence |
| `beep` | Silence plus a 1 kHz tone |
| `reverse` | Plays the region backwards |
| `vocalcut` | Keeps centre-channel bass (< 150 Hz) and everything that differs left/right; centred vocals drop out. On a mono track this is just the bass. |

To add a style: add it to `MODES` and add a branch in `renderCensored`.

## File map

- `src/lib/engine.js` — decode cache, `renderCensored`, waveform peaks, WAV export, the `player` singleton
- `src/lib/store.js` — IndexedDB songs/blobs, settings, status labels
- `src/lib/words.js` — word lists (strong / mild), stems, matching
- `src/lib/autodraft.js` + `transcribe.worker.js` — speech-to-text and words → cues
- `src/components/` — `Library`, `Editor` (+ `Waveform`), `GameDay`

`player.owner` (`'edit'` or `'game'`) says which screen loaded the current song; Game Day stays
mounted while other tabs are open so music keeps playing.

## Known limits

- Auto-draft has been tested on one real rock sample (a repeated shouted chant) and on clear speech.
  Expect misses on fast rap and dense mixes — review is required, which is why Game Day defaults
  to Ready songs only.
- Whisper failure modes seen on music, and what handles them:
  - A pass that opens on an instrumental returns "(upbeat music)" and nothing else → overlapping passes.
  - Repeated lines send it into a loop with many words on one timestamp → those words are dropped
    (3+ words sharing a start time), and `max_new_tokens` caps the loop.
  - The first word of a pass, or a word before a gap, gets stretched → trimmed to its end, or
    both ends are censored when it is longer than 1.5 s.
- Models: `small` is the default (about 600 MB, once); `base` (about 200 MB) heard the same
  intro as "sounds of a dog" and missed 8 of 18 words. `large-v3-turbo` was tried and rejected:
  1.3 GB, and it summarises a repeated chant as a single line.
- The speech library and model load from jsDelivr and Hugging Face on first use, then come from
  the browser cache. Playback itself needs no network.
- `vocalcut` is a centre-cancel, not real stem separation; reverb tails and wide backing vocals stay.
- Files that carry DRM (old iTunes purchases, anything from a streaming app) will not decode.

## Direction: streaming (decided Nov 2026)

The goal is now: a kid plays music from a streaming app, and Stadium Edit applies the edit
as it plays. The own-files app above stays as it is — it is the mask-making tool and something
for personal audio. It may be retired later; do not build new product features on it.

**The idea — masks.** A mask is a track name plus a list of cue times. No audio, no lyrics.
The player knows which track is playing and where it is, and acts at each cue. A shared mask
library is the long-term asset; the edit maps this app already makes are most of a mask.

**Rules we set for ourselves**

- Never record, save or upload a user's audio. Sound may pass through in memory only.
- Masks hold times only — not the transcript (lyrics are someone's copyright).
- Prefer turning the volume down over altering a stream. ClearPlay (timestamp filters applied
  at playback) survived in court; CleanFlicks (edited copies) did not. That law covers movies
  at home, so it is an analogy, not cover. Not legal advice — get a lawyer before launch.
- Spotify's developer terms restrict altering/overlapping their audio and commercial use.
  Not re-checked since this was written; check before shipping anything on Spotify.

**What works where** (from platform docs — none of it is proven yet)

| Where the music plays | Streaming + mask | Styles |
|---|---|---|
| Android phone, any music app | Yes — companion app reads now-playing + position, mutes media volume | mute, skip, beep over the gap |
| Laptop / Chromebook, web player | Yes — Chrome extension (`extension/`) | all, in principle |
| iPhone + Apple Music | Yes, if our app is the player (MusicKit) | mute, skip, beep over the gap |
| iPhone + Spotify | No — iOS seals apps off from each other | — |
| Own files, any device | Yes — this app | all |

Chrome on iPhone has no extensions; a Safari extension cannot reach the Spotify app.

**Plan**

1. Laptop extension first, because it can be tested today: does position sync land tightly
   enough to catch one word?
2. If yes, the Android companion app is the product (matches "music on the kid's phone", and
   only touches volume). Needs an Android phone to test real audio delay.
3. iPhone + Apple Music is a separate app later. iPhone + Spotify users get a
   "swap to the clean version" playlist helper instead.

### `extension/` — streaming test (Chrome, laptop)

Unpacked extension, no build step. Load it at `chrome://extensions` → Developer mode →
Load unpacked → `stadium-edit/extension`. Reload the Spotify tab once, play a track, click the
toolbar icon.

- `background.js` — icon click captures the tab's sound and opens the control window
- `page-hook.js` — runs in the player page; reports track + position (media element first,
  on-screen clock as fallback) — never touches audio
- `content.js` — relays those reports to the control window while it is open
- `panel.*` — the control window: tab sound → delay → gate → speakers; cues are scheduled on
  the audio clock; hold-to-mark, nudge, timing slider, import cues from this app's
  "Export edit maps" file, export masks

Masks are stored in `chrome.storage.local`, keyed by `title|artist`. Closing the control
window ends the capture and the tab plays normally again.

**Status: written but never run.** Chrome was not connected when it was built, so Spotify's
page was not inspected. The `data-testid` selectors and the idea that the media element's
`currentTime` is the track position are assumptions — the control window's small grey line
shows which position source is in use, which is the first thing to look at.

Questions the first test should answer: which position source works; how far the mute lands
from the word and whether that is constant; whether a mask made from a file lines up with the
streamed version (use Shift all).

### `stream/` — Spotify test page (web, no install)

Plain HTML/JS, no build step: `stream/index.html`, `app.js`, `style.css`. The page signs in
to Spotify (PKCE, no secret) and becomes a Spotify device called "Stadium Edit" (Spotify's
Web Playback SDK). It reads track + position from the player and sets its own volume to 0 at
each cue — it never touches the audio. Closest stand-in for the Android companion, which
works the same way (position + volume).

- Needs Spotify Premium and a Spotify developer app; the Client ID is typed into the page and
  kept in that browser's localStorage, not in the repo.
- Redirect URIs to register: `http://127.0.0.1:8765/stadium-edit/stream/` (local; Spotify
  rejects `localhost`) and `https://aaglass20.github.io/stadium-edit/stream/` (once pushed).
- Masks: localStorage `stadium-edit:stream-masks`, keyed by Spotify track ID.
- For personal testing only: a new developer app works only for allow-listed accounts, and
  Spotify approves public apps only for established businesses.

**Status (25 Nov 2026):** Aaron connected with Premium, marked a word and reported the mute
landed and sounded clean. So position + volume works — the mechanism the Android app would use.
Not yet measured: whether timing holds over a whole song, or over Bluetooth.

**Styles on this route.** The page cannot reach Spotify's audio (protected), so no reverse and
no vocal cut — only volume, plus sounds the page makes itself (`fxStart` in `app.js`):
`scratch` (default), `horn`, `beep`, `duck` (volume to 12%), `mute`. Aaron's call: plain
silence is bad, so the default is a sound over the gap. All sounds are synthesized, no files.

**Drum fill (`drums`) + tap tempo.** Aaron wants the censor to blend, and asked about
replaying a lyric-free beat from the song. Not possible here (no audio access); sampling the
song is only possible where audio passes through us (extension, own files), and a sample
could never go in a shared mask. Instead: the user taps the beat (T, four or more taps) and the
page plays a synthesized kick/snare/hat pattern on that beat grid during the cue. Tempo is
stored per track in localStorage `stadium-edit:stream-tempos` as `{ bpm, beat0 }`; the first
tap session rounds to a whole bpm, a later session far along the song refines it so the grid
does not drift. Spotify's tempo endpoint is closed to new apps, hence tapping. Logic checked
with simulated taps; how it sounds against real songs is unknown.

**Subtle styles (25 Nov 2026).** Aaron: the sounds so far are too obvious; he wants something
that blends, and wants to keep trying ideas. Added, all synthesized: `hats` (hi-hat ticks on
the tapped half-beats), `kick` (soft kick on each beat), `wash` (low-passed noise, slow fade
in), `swell` (noise that grows and brightens until the song returns). The in-time ones fall
back to `wash` when no tempo is tapped. The menu is grouped Subtle / Obvious. Run in the page
without errors; nobody has heard them against a song yet.

`backwards` (25 Nov): Aaron wants it to sound like the words are reversed. The real vocal
cannot be reversed on this route, so this is an imitation: a sawtooth plus breath noise through
three moving vowel filters, each syllable swelling up and cutting off (the shape reversed
sound has). Pitch is not matched to the song. Unheard so far.

Built the same day, at Aaron's request ("build the ones you are thinking about"):

- **Soft edges** (`settings.soft`, on by default): the gate fades Spotify's volume over 50 ms
  (`FADE`) — the fade down finishes before the cue starts, the fade up starts after it ends.
  Checked with a fake player (five steps each way). How quickly Spotify's `setVolume` really
  follows is unmeasured; if words leak at the start, this is the first thing to switch off.
- `bass` — a low sine (plus a quiet octave) on a note picked by ear per song ("Bass note for
  this song"); A if not set.
- `crackle` — vinyl clicks over faint hiss.
- `clap` — a clap on each backbeat inside the cue (any beat if no backbeat falls in it); needs
  tap tempo.
- **Style per song** — "Style for this song only" overrides the default. Stored with the bass
  note in localStorage `stadium-edit:stream-songs` (`{ mode, note }` by track ID), separate
  from masks so it survives clearing cues; exported as `style` on each mask.

Ideas not built yet:
- Where audio passes through us (extension, own files): replay the previous beat, vocal cut.
- Match the backwards voice to the beat and to a pitch; tape-stop; a short echo of our own sound.

**Auto-draft from lyrics** (`openLyrics` → `draftFrom`). Looks the track up on LRCLIB (free,
public, CORS open, no key) when it starts. Two kinds of timing come back:

- **Per word** (`hasWordSync`, a YAML `lyricsfile`, parsed with js-yaml from jsDelivr): tight
  cues, −0.12 s / +0.1 s, tagged "auto". 3 of 6 popular explicit songs checked had it — the
  newer hip-hop ones.
- **Per line** (LRC): each word gets an earliest and a latest plausible time (about 16 letters
  a second vs 7) and the cue covers both, capped at 3 s, tagged "rough". The first version
  guessed a single position and often started late — Aaron's report on 25 Nov.

When several versions are listed, the one whose length matches (±2 s) and that contains flagged
words wins, then per-word timing. Cues carry `src: 'lyrics'`; a hand edit drops the tag and
re-running replaces only tagged cues. Word list comes from `../src/lib/words.js`.

**Lyrics view.** The fetched lyrics are shown under the cue list for troubleshooting: red block
= covered by a cue, red text = flagged but not covered, click to hear, double-click to censor
or un-censor. Lyrics live in memory only and are never stored in a mask. Showing lyrics is
fine for Aaron's own testing; a public product would need a licensed lyrics source.

Still unknown: how well either kind of timing lands by ear, and how much of a real warmup
playlist has per-word timing.

## Backlog

- [ ] Real stem separation (Demucs) for a cleaner vocal cut and better auto-draft accuracy —
      likely a local helper or a desktop build
- [ ] Desktop build (Electron, like `/screencap`) with a fixed output device for the PA
- [ ] Shared edit-map library (maps are timestamps only, no audio) — export/import JSON exists today
- [ ] Spotify as a second player (mute / skip / overlay only; check current developer terms first)
- [ ] Crossfade between songs; drag to reorder; playback speed in the editor
- [ ] More styles: air horn / crowd sound over the word, repeat the previous beat
