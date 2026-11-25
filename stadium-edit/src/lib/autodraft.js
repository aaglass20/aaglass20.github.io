// Auto-draft: transcribe a song with word-level timestamps and turn the flagged words into cues.
// It is a first pass only — speech models miss words under heavy beats, so a person still reviews.

import { loadBuffer } from './engine'
import { uid } from './store'
import { isExplicit, cleanWord } from './words'

let worker
let seq = 0
const pending = new Map()

function getWorker() {
  if (worker) return worker
  worker = new Worker(new URL('./transcribe.worker.js', import.meta.url), { type: 'module' })
  worker.onmessage = ({ data }) => {
    const job = pending.get(data.id)
    if (!job) return
    if (data.type === 'status') job.onStatus?.(data.text)
    else {
      pending.delete(data.id)
      if (data.type === 'done') job.resolve(data.words)
      else job.reject(new Error(data.message))
    }
  }
  worker.onerror = e => {
    for (const job of pending.values()) job.reject(new Error(e.message || 'Speech worker failed to start.'))
    pending.clear()
    worker = null
  }
  return worker
}

// Mono 16 kHz with the lows rolled off, which is what the speech model wants.
async function toSpeechAudio(buffer) {
  const off = new OfflineAudioContext(1, Math.ceil(buffer.duration * 16000), 16000)
  const src = off.createBufferSource()
  src.buffer = buffer
  const hp = off.createBiquadFilter()
  hp.type = 'highpass'
  hp.frequency.value = 150
  src.connect(hp)
  hp.connect(off.destination)
  src.start()
  const out = await off.startRendering()
  return out.getChannelData(0).slice()
}

export async function transcribeSong(songId, model, onStatus) {
  onStatus?.('Reading audio…')
  const audio = await toSpeechAudio(await loadBuffer(songId))
  const id = ++seq
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onStatus })
    getWorker().postMessage({ id, audio, model }, [audio.buffer])
  })
}

// The worker hears every moment in several overlapping passes. Fold those into one
// transcript: flagged words win, then words nearest the middle of their pass; a word is
// dropped when one already kept covers the same moment.
export function foldPasses(raw, settings) {
  const ranked = raw
    .map(w => ({ ...w, hit: isExplicit(w.w, settings) }))
    .sort((a, b) => (b.hit - a.hit) || (a.d - b.d))
  const kept = []
  for (const w of ranked) {
    const mid = (w.s + w.e) / 2
    const clash = kept.some(k => (mid >= k.s && mid <= k.e) || ((k.s + k.e) / 2 >= w.s && (k.s + k.e) / 2 <= w.e))
    if (!clash) kept.push(w)
  }
  return kept.sort((a, b) => a.s - b.s).map(({ s, e, w }) => ({ s, e, w }))
}

// Words -> cues. A word the model stretched over a long gap could really sit at either
// end, so both ends get covered; a miss is worse than an extra half second of censoring.
export function cuesFromWords(words, settings) {
  const cues = []
  const add = (start, end, word) => cues.push({ id: uid(), start: Math.max(0, start - 0.08), end: end + 0.12, word, source: 'auto' })
  for (const w of words) {
    if (!isExplicit(w.w, settings)) continue
    const word = cleanWord(w.w)
    const e = Math.max(w.e, w.s + 0.25)
    if (e - w.s <= 1.5) add(w.s, e, word)
    else { add(w.s, w.s + 0.8, word); add(e - 0.8, e, word) }
  }
  return cues
}

// Keep every cue a person made; replace the previous auto cues with the new ones.
export function mergeDraft(existing, auto) {
  const manual = existing.filter(c => c.source !== 'auto')
  const fresh = []
  for (const a of auto.filter(a => !manual.some(m => a.start < m.end && a.end > m.start)).sort((x, y) => x.start - y.start)) {
    const last = fresh[fresh.length - 1]
    if (last && a.start <= last.end) last.end = Math.max(last.end, a.end)
    else fresh.push(a)
  }
  return [...manual, ...fresh].sort((a, b) => a.start - b.start)
}
