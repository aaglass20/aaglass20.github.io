// Audio engine: decode a song, build its censored copy from the cue list, and play either one.
// Nothing is detected at play time — the censored buffer is rendered ahead from the edit map,
// so what goes to the PA is exact to the sample.

import { useEffect, useState, useSyncExternalStore } from 'react'
import { getBlob } from './store'

let ctx
export const audioCtx = () => (ctx ??= new (window.AudioContext || window.webkitAudioContext)())

export const MODES = [
  { id: 'mute', label: 'Silence', desc: 'Drops the sound out for the word.' },
  { id: 'beep', label: 'Beep', desc: 'Classic TV bleep over the word.' },
  { id: 'reverse', label: 'Reverse', desc: 'Plays the word backwards — the beat keeps its feel.' },
  { id: 'vocalcut', label: 'Vocal cut', desc: 'Pulls the centre vocal out and leaves the music. Most seamless on stereo tracks.' },
]

// ---- decoding (small cache so the next song is ready before it is needed) ----

const cache = new Map()

export function loadBuffer(id) {
  let p = cache.get(id)
  if (p) cache.delete(id)
  else {
    p = getBlob(id).then(async blob => {
      if (!blob) throw new Error('Audio file is missing from this browser.')
      return audioCtx().decodeAudioData(await blob.arrayBuffer())
    })
    p.catch(() => cache.delete(id))
  }
  cache.set(id, p)
  if (cache.size > 3) cache.delete(cache.keys().next().value)
  return p
}

export const forgetBuffer = id => cache.delete(id)

// ---- rendering ----

// Cues -> padded, sorted, non-overlapping regions in seconds.
export function cueRegions(cues, { mode, padMs }, duration) {
  const pad = (padMs || 0) / 1000
  const list = cues
    .map(c => ({ a: Math.max(0, c.start - pad), b: Math.min(duration, c.end + pad), mode: c.mode || mode }))
    .filter(r => r.b > r.a)
    .sort((x, y) => x.a - y.a)
  const out = []
  for (const r of list) {
    const last = out[out.length - 1]
    if (last && r.a <= last.b) last.b = Math.max(last.b, r.b)
    else out.push(r)
  }
  return out
}

function lowpass(input, sampleRate, freq) {
  // 4-pole low-pass (two Butterworth biquads in a row).
  const w = 2 * Math.PI * freq / sampleRate
  const cos = Math.cos(w), alpha = Math.sin(w) / (2 * Math.SQRT1_2)
  const a0 = 1 + alpha
  const b0 = (1 - cos) / 2 / a0, b1 = (1 - cos) / a0, b2 = b0
  const a1 = -2 * cos / a0, a2 = (1 - alpha) / a0
  let data = input
  for (let pass = 0; pass < 2; pass++) {
    const out = new Float32Array(data.length)
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0
    for (let i = 0; i < data.length; i++) {
      const x = data[i]
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
      x2 = x1; x1 = x; y2 = y1; y1 = y
      out[i] = y
    }
    data = out
  }
  return data
}

export function renderCensored(src, cues, opts) {
  const sr = src.sampleRate, n = src.length, nch = src.numberOfChannels
  const out = new AudioBuffer({ numberOfChannels: nch, length: n, sampleRate: sr })
  const S = [], O = []
  for (let c = 0; c < nch; c++) {
    S[c] = src.getChannelData(c)
    O[c] = out.getChannelData(c)
    O[c].set(S[c])
  }
  const fade = Math.round(sr * 0.012)

  for (const r of cueRegions(cues, opts, src.duration)) {
    // The fades sit outside the padded cue, so the word itself is fully covered.
    const a = Math.max(0, Math.round(r.a * sr) - fade)
    const b = Math.min(n, Math.round(r.b * sr) + fade)
    const len = b - a
    if (len < 8) continue
    const f = Math.min(fade, len >> 2)
    const wet = i => (i < f ? i / f : i >= len - f ? (len - 1 - i) / f : 1)

    if (r.mode === 'reverse') {
      for (let c = 0; c < nch; c++) {
        for (let i = 0; i < len; i++) {
          const w = wet(i)
          O[c][a + i] = S[c][a + i] * (1 - w) + S[c][b - 1 - i] * w
        }
      }
    } else if (r.mode === 'vocalcut') {
      // Keep the bass of the centre channel, and everything that differs between left and
      // right. Lead vocals are almost always dead centre, so they drop out. On a mono track
      // this leaves just the bass thump.
      const warm = Math.min(a, Math.round(sr * 0.05))
      const mid = new Float32Array(len + warm)
      for (let i = 0; i < mid.length; i++) {
        const k = a - warm + i
        mid[i] = nch > 1 ? (S[0][k] + S[1][k]) / 2 : S[0][k]
      }
      const low = lowpass(mid, sr, 150)
      for (let i = 0; i < len; i++) {
        const w = wet(i), k = a + i
        const side = nch > 1 ? (S[0][k] - S[1][k]) / 2 : 0
        const base = low[i + warm]
        for (let c = 0; c < nch; c++) {
          const y = c === 0 ? base + side : c === 1 ? base - side : base
          O[c][k] = S[c][k] * (1 - w) + y * w
        }
      }
    } else {
      const beep = r.mode === 'beep'
      const step = 2 * Math.PI * 1000 / sr
      for (let i = 0; i < len; i++) {
        const w = wet(i)
        const tone = beep ? 0.16 * Math.sin(step * i) * w : 0
        for (let c = 0; c < nch; c++) O[c][a + i] = S[c][a + i] * (1 - w) + tone
      }
    }
  }
  return out
}

// ---- waveform peaks for the editor ----

export const PEAKS_PER_SEC = 100

export function computePeaks(buffer) {
  const step = buffer.sampleRate / PEAKS_PER_SEC
  const count = Math.ceil(buffer.length / step)
  const peaks = new Float32Array(count)
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c)
    for (let p = 0; p < count; p++) {
      const end = Math.min(d.length, Math.floor((p + 1) * step))
      let max = peaks[p]
      for (let i = Math.floor(p * step); i < end; i++) {
        const v = d[i] < 0 ? -d[i] : d[i]
        if (v > max) max = v
      }
      peaks[p] = max
    }
  }
  return peaks
}

// ---- WAV export ----

export function audioBufferToWav(buffer) {
  const nch = buffer.numberOfChannels, n = buffer.length
  const bytes = n * nch * 2
  const view = new DataView(new ArrayBuffer(44 + bytes))
  const text = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)) }
  text(0, 'RIFF'); view.setUint32(4, 36 + bytes, true); text(8, 'WAVE'); text(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, nch, true)
  view.setUint32(24, buffer.sampleRate, true); view.setUint32(28, buffer.sampleRate * nch * 2, true)
  view.setUint16(32, nch * 2, true); view.setUint16(34, 16, true)
  text(36, 'data'); view.setUint32(40, bytes, true)
  const ch = []
  for (let c = 0; c < nch; c++) ch.push(buffer.getChannelData(c))
  let o = 44
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nch; c++) {
      const s = Math.max(-1, Math.min(1, ch[c][i]))
      view.setInt16(o, s * 0x7fff, true)
      o += 2
    }
  }
  return new Blob([view.buffer], { type: 'audio/wav' })
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// ---- player ----

class Player {
  s = { songId: null, title: '', duration: 0, playing: false, loading: false, killed: false, fading: false, useCensored: true, error: '' }
  listeners = new Set()
  original = null
  censored = null
  src = null
  offset = 0
  startAt = 0
  token = 0
  onEnded = null
  owner = null   // which screen loaded the current song: 'edit' or 'game'
  rendered = null

  subscribe = fn => { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  getState = () => this.s

  set(patch) {
    this.s = { ...this.s, ...patch }
    this.listeners.forEach(fn => fn())
  }

  out() {
    const c = audioCtx()
    if (!this.gain) {
      this.gain = c.createGain()
      this.gain.connect(c.destination)
    }
    return this.gain
  }

  async open(song, opts) {
    const token = ++this.token
    this.stopNode()
    this.clearTimers()
    this.offset = 0
    this.original = this.censored = null
    this.set({ songId: song.id, title: song.title, duration: song.duration, playing: false, loading: true, error: '' })
    try {
      const buf = await loadBuffer(song.id)
      if (token !== this.token) return false
      this.original = buf
      this.render(song.cues, opts)
      this.set({ loading: false, duration: buf.duration })
      return true
    } catch (err) {
      if (token === this.token) this.set({ loading: false, error: err.message || 'Could not read this audio file.' })
      return false
    }
  }

  close() {
    this.token++
    this.stopNode()
    this.clearTimers()
    this.original = this.censored = null
    this.offset = 0
    this.set({ songId: null, title: '', duration: 0, playing: false, loading: false, error: '' })
  }

  // Re-render after the cues or the censor style changed; swaps in mid-song if playing.
  update(songId, cues, opts) {
    if (songId !== this.s.songId || !this.original) return
    const r = this.rendered
    if (r && r.cues === cues && r.mode === opts.mode && r.padMs === opts.padMs) return
    this.render(cues, opts)
    if (this.s.playing && this.s.useCensored) this.startNode(this.position())
  }

  render(cues, opts) {
    this.censored = renderCensored(this.original, cues, opts)
    this.rendered = { cues, mode: opts.mode, padMs: opts.padMs }
  }

  position() {
    if (!this.s.playing) return this.offset
    return Math.min(this.s.duration, this.offset + audioCtx().currentTime - this.startAt)
  }

  startNode(at) {
    this.stopNode()
    const c = audioCtx()
    const node = c.createBufferSource()
    node.buffer = this.s.useCensored ? this.censored : this.original
    node.connect(this.out())
    node.onended = () => {
      if (this.src !== node) return
      this.src = null
      this.offset = 0
      this.set({ playing: false })
      this.onEnded?.()
    }
    this.offset = at
    this.startAt = c.currentTime
    node.start(0, at)
    this.src = node
  }

  stopNode() {
    if (!this.src) return
    const node = this.src
    this.src = null
    try { node.stop() } catch { /* never started */ }
    node.disconnect()
  }

  clearTimers() {
    clearTimeout(this.rangeTimer)
    if (this.fadeTimer) {
      clearTimeout(this.fadeTimer)
      this.fadeTimer = null
      this.resetGain()
      if (this.s.fading) this.set({ fading: false })
    }
  }

  resetGain() {
    const g = this.out().gain, now = audioCtx().currentTime
    g.cancelScheduledValues(now)
    g.setValueAtTime(this.s.killed ? 0 : 1, now)
  }

  play(at) {
    if (!this.original) return
    audioCtx().resume()
    this.clearTimers()
    let t = at ?? this.offset
    if (t >= this.s.duration - 0.05) t = 0
    this.startNode(Math.max(0, t))
    this.set({ playing: true })
  }

  pause() {
    this.clearTimers()
    if (!this.s.playing) return
    const pos = this.position()
    this.stopNode()
    this.offset = pos
    this.set({ playing: false })
  }

  toggle() { this.s.playing ? this.pause() : this.play() }

  seek(t) {
    const to = Math.max(0, Math.min(this.s.duration, t))
    if (this.s.playing) {
      clearTimeout(this.rangeTimer)
      this.startNode(to)
    } else this.offset = to
  }

  // Audition a short stretch (used by the editor's cue preview).
  playRange(a, b) {
    if (!this.original) return
    this.play(Math.max(0, a))
    this.rangeTimer = setTimeout(() => this.pause(), Math.max(0.1, b - a) * 1000)
  }

  setUseCensored(v) {
    const pos = this.position()
    this.set({ useCensored: v })
    if (this.s.playing) this.startNode(pos)
  }

  // Panic button: cuts the output almost instantly without stopping the song.
  setKilled(v) {
    this.set({ killed: v })
    const g = this.out().gain, now = audioCtx().currentTime
    g.cancelScheduledValues(now)
    g.setTargetAtTime(v ? 0 : 1, now, 0.008)
  }

  fadeOut(seconds = 3) {
    if (!this.s.playing || this.s.fading) return
    const g = this.out().gain, now = audioCtx().currentTime
    g.cancelScheduledValues(now)
    g.setValueAtTime(g.value, now)
    g.linearRampToValueAtTime(0, now + seconds)
    this.set({ fading: true })
    this.fadeTimer = setTimeout(() => this.pause(), seconds * 1000 + 60)
  }
}

export const player = new Player()

export function usePlayer() {
  return useSyncExternalStore(player.subscribe, player.getState)
}

export function usePosition(ms = 100) {
  const [t, setT] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setT(player.position()), ms)
    return () => clearInterval(timer)
  }, [ms])
  return t
}

export function fmt(t) {
  const s = Math.max(0, Math.floor(t || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function fmtFine(t) {
  const v = Math.max(0, t || 0)
  const m = Math.floor(v / 60)
  return `${m}:${(v - m * 60).toFixed(2).padStart(5, '0')}`
}
