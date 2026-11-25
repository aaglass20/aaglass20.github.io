// Speech-to-text worker for auto-draft. Runs Whisper in the browser (transformers.js),
// so the audio never leaves the machine. The library and the model are fetched on first use
// and cached by the browser after that.

const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1'
const MODELS = {
  base: 'onnx-community/whisper-base_timestamped',
  small: 'onnx-community/whisper-small_timestamped',
}

const SR = 16000
const WIN = 30   // seconds per pass (Whisper's window)
const STEP = 10  // each pass starts 10s later, so every moment is heard three times

let pipe = null
let pipeKey = ''

async function getPipe(model, say) {
  if (pipe && pipeKey === model) return pipe
  say('Loading speech model…')
  const { pipeline } = await import(/* @vite-ignore */ LIB)
  const files = new Map()
  const progress_callback = p => {
    if (p.status !== 'progress' || !p.total) return
    files.set(p.file, [p.loaded, p.total])
    let loaded = 0, total = 0
    for (const [l, t] of files.values()) { loaded += l; total += t }
    say(`Downloading speech model… ${Math.round(100 * loaded / total)}%`)
  }
  let gpu = false
  try { gpu = !!(self.navigator.gpu && await self.navigator.gpu.requestAdapter()) } catch { gpu = false }
  const id = MODELS[model] || MODELS.base
  if (gpu) {
    try {
      pipe = await pipeline('automatic-speech-recognition', id, {
        device: 'webgpu',
        dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
        progress_callback,
      })
    } catch {
      pipe = null
    }
  }
  pipe ??= await pipeline('automatic-speech-recognition', id, { device: 'wasm', dtype: 'q8', progress_callback })
  pipeKey = model
  return pipe
}

self.onmessage = async ({ data }) => {
  const { id, audio, model } = data
  const say = text => self.postMessage({ id, type: 'status', text })
  try {
    const asr = await getPipe(model, say)
    const total = audio.length / SR
    const words = []
    const count = Math.max(1, Math.ceil((total - 5) / STEP))
    for (let i = 0; i < count; i++) {
      say(`Listening for lyrics… ${Math.round(100 * i / count)}%`)
      const t0 = i * STEP
      const slice = audio.subarray(Math.floor(t0 * SR), Math.floor(Math.min(total, t0 + WIN) * SR))
      const len = slice.length / SR
      if (len < 1) break
      const res = await asr(slice, { return_timestamps: 'word', chunk_length_s: 30, language: 'en', task: 'transcribe', max_new_tokens: 220 })
      const chunks = (res.chunks || []).filter(c => c.timestamp && c.timestamp[0] != null)
      // When the model loses its place (music intros, repeated lines) it piles many words
      // onto one timestamp. Those timings are useless, so drop them; another pass that
      // starts somewhere else usually places the same words properly.
      const starts = new Map()
      for (const c of chunks) {
        const k = Math.round(c.timestamp[0] * 20)
        starts.set(k, (starts.get(k) || 0) + 1)
      }
      for (const c of chunks) {
        let s = c.timestamp[0]
        const e = c.timestamp[1] ?? s + 0.4
        // The first word of a pass is often stretched back to the very start; trust its end.
        if (s < 0.05 && e - s > 0.8) s = e - 0.8
        const w = (c.text || '').trim()
        if (!w || /^[([*]|[)\]*]$/.test(w)) continue          // (music), [applause], *sounds*
        if (s >= len - 0.05 || e <= s || starts.get(Math.round(s * 20)) >= 3) continue
        // d = how far the word sits from the middle of its pass; nearer is more trustworthy
        words.push({ s: t0 + s, e: t0 + e, w, d: Math.abs((s + e) / 2 - len / 2) })
      }
    }
    self.postMessage({ id, type: 'done', words })
  } catch (err) {
    self.postMessage({ id, type: 'error', message: err?.message || String(err) })
  }
}
