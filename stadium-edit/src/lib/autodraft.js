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

// Words -> cues. The model's word ends are more reliable than its starts, so an
// over-long word is trimmed from the front.
export function cuesFromWords(words, settings) {
  const cues = []
  for (const w of words) {
    if (!isExplicit(w.w, settings)) continue
    let s = w.s, e = Math.max(w.e, w.s + 0.25)
    if (e - s > 1.2) s = e - 0.8
    cues.push({ id: uid(), start: Math.max(0, s - 0.08), end: e + 0.12, word: cleanWord(w.w), source: 'auto' })
  }
  return cues
}

// Keep every cue a person made; replace the previous auto cues with the new ones.
export function mergeDraft(existing, auto) {
  const manual = existing.filter(c => c.source !== 'auto')
  const fresh = auto.filter(a => !manual.some(m => a.start < m.end && a.end > m.start))
  return [...manual, ...fresh].sort((a, b) => a.start - b.start)
}
