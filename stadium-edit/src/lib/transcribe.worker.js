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
const STEP = 26  // windows overlap by 4s; each keeps the words in its middle
const EDGE = 2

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
    const count = Math.max(1, Math.ceil((total - (WIN - STEP)) / STEP))
    for (let i = 0; i < count; i++) {
      say(`Listening for lyrics… ${Math.round(100 * i / count)}%`)
      const t0 = i * STEP
      const slice = audio.subarray(Math.floor(t0 * SR), Math.floor(Math.min(total, t0 + WIN) * SR))
      if (slice.length < SR / 2) break
      const res = await asr(slice, { return_timestamps: 'word', chunk_length_s: 30, language: 'en', task: 'transcribe' })
      const from = i === 0 ? 0 : t0 + EDGE
      const to = i === count - 1 ? Infinity : t0 + WIN - EDGE
      for (const c of res.chunks || []) {
        const s = t0 + (c.timestamp?.[0] ?? 0)
        const e = t0 + (c.timestamp?.[1] ?? (c.timestamp?.[0] ?? 0) + 0.4)
        const mid = (s + e) / 2
        const w = (c.text || '').trim()
        if (w && mid >= from && mid < to) words.push({ s, e, w })
      }
    }
    self.postMessage({ id, type: 'done', words })
  } catch (err) {
    self.postMessage({ id, type: 'error', message: err?.message || String(err) })
  }
}
