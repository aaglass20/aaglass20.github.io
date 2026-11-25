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

## Backlog

- [ ] Real stem separation (Demucs) for a cleaner vocal cut and better auto-draft accuracy —
      likely a local helper or a desktop build
- [ ] Desktop build (Electron, like `/screencap`) with a fixed output device for the PA
- [ ] Shared edit-map library (maps are timestamps only, no audio) — export/import JSON exists today
- [ ] Spotify as a second player (mute / skip / overlay only; check current developer terms first)
- [ ] Crossfade between songs; drag to reorder; playback speed in the editor
- [ ] More styles: air horn / crowd sound over the word, repeat the previous beat
