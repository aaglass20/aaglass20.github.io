// Stadium Edit — Spotify test page.
// This page becomes a Spotify device ("Stadium Edit"). Spotify plays the music; the page
// knows which track is playing and where it is, and turns its own volume down at each cue.
// It never reads, records or changes the audio itself.

const $ = id => document.getElementById(id)

const REDIRECT = location.origin + location.pathname.replace(/index\.html$/, '')
const SCOPES = 'streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state'
const LS = { client: 'stadium-edit:spotify-client', token: 'stadium-edit:spotify-token', masks: 'stadium-edit:stream-masks', tempos: 'stadium-edit:stream-tempos', settings: 'stadium-edit:stream-settings', songs: 'stadium-edit:stream-songs' }
const DEFAULTS = { mode: 'scratch', offsetMs: 0, padMs: 120, volume: 80, auto: true, soft: true, v: 2 }
const FX = ['backwards', 'bass', 'crackle', 'clap', 'hats', 'kick', 'wash', 'swell', 'drums', 'beep', 'horn', 'scratch'] // styles that play our own sound over the gap
const BEAT = ['clap', 'hats', 'kick', 'drums'] // styles that follow the tapped tempo

const load = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback } catch { return fallback } }
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* private window */ } }

let settings = { ...DEFAULTS, ...load(LS.settings, {}) }
if (settings.v !== 2) settings = { ...settings, mode: DEFAULTS.mode, v: 2 } // silence is no longer the default
let masks = load(LS.masks, {})   // track id -> { id, title, artist, duration, cues: [{ start, end, word }] }
let token = load(LS.token, null) // { access, refresh, exp }
let player = null
let deviceId = null
let track = null                 // { id, title, artist, duration }
let anchor = null                // { pos, at, paused } — where the track was, and when
let gated = false
let markDown = null
let imported = []
let tempos = load(LS.tempos, {}) // track id -> { bpm, beat0 } — tapped in by the user
let taps = []
let songs = load(LS.songs, {})   // track id -> { mode, note } — this song's own style and bass note
const NOTES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']
const FADE = 0.05                // soft edges: seconds to fade into and out of a cut
let lastVol = null
// The style in force: this song's own if it has one, otherwise the default.
const modeNow = () => (track && songs[track.id]?.mode) || settings.mode
const bassHz = n => 55 * 2 ** (((n - 9 + 12) % 12) / 12) // A1 (55 Hz) up to A♭2
let tapTimer = null
let fxCtx = null
let fxNow = null                // the sound playing over the current cue
const tried = new Set()         // tracks already auto-drafted this visit

const cues = () => (track && masks[track.id]?.cues) || []
const fmt = t => {
  const s = Math.max(0, t)
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`
}

function fail(text) {
  $('problem').textContent = text
  $('problem').hidden = !text
}

// ---- sign in (Spotify's PKCE flow; no secret is used or stored) ----

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

async function signIn(clientId) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)))
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  sessionStorage.setItem('stadium-edit:verifier', verifier)
  const q = new URLSearchParams({
    response_type: 'code', client_id: clientId, scope: SCOPES, redirect_uri: REDIRECT,
    code_challenge_method: 'S256', code_challenge: challenge,
  })
  location.assign(`https://accounts.spotify.com/authorize?${q}`)
}

async function tokenRequest(body) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: load(LS.client, ''), ...body }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error_description || data.error || `Spotify said ${res.status}`)
  token = { access: data.access_token, refresh: data.refresh_token || token?.refresh, exp: Date.now() + data.expires_in * 1000 }
  store(LS.token, token)
  return token.access
}

async function accessToken() {
  if (!token) throw new Error('Not signed in.')
  if (Date.now() < token.exp - 60000) return token.access
  return tokenRequest({ grant_type: 'refresh_token', refresh_token: token.refresh })
}

async function api(method, path, body) {
  const res = await fetch(`https://api.spotify.com/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok && res.status !== 204) throw new Error(`Spotify said ${res.status}`)
  return res.status === 204 ? null : res.json().catch(() => null)
}

function signOut() {
  token = null
  localStorage.removeItem(LS.token)
  player?.disconnect()
  location.assign(REDIRECT)
}

// ---- the Spotify player ----

function startPlayer() {
  $('setup').hidden = true
  $('player').hidden = false
  window.onSpotifyWebPlaybackSDKReady = () => {
    player = new Spotify.Player({
      name: 'Stadium Edit',
      getOAuthToken: cb => accessToken().then(cb).catch(() => fail('Spotify sign-in expired. Disconnect and connect again.')),
      volume: settings.volume / 100,
    })
    player.addListener('ready', ({ device_id }) => { deviceId = device_id; paint() })
    player.addListener('not_ready', () => { deviceId = null; paint() })
    player.addListener('player_state_changed', onState)
    player.addListener('initialization_error', ({ message }) => fail(`This browser cannot play Spotify here: ${message}`))
    player.addListener('authentication_error', ({ message }) => fail(`Spotify sign-in failed: ${message}. Disconnect and connect again.`))
    player.addListener('account_error', () => fail('Spotify only allows Premium accounts to play through a web page.'))
    player.addListener('playback_error', ({ message }) => fail(`Playback problem: ${message}`))
    player.connect()
  }
  const s = document.createElement('script')
  s.src = 'https://sdk.scdn.co/spotify-player.js'
  s.onerror = () => fail('Could not load Spotify’s player. Check the internet connection.')
  document.head.append(s)
}

function onState(s) {
  if (!s || !s.track_window?.current_track) {
    track = null
    anchor = null
    renderCues()
    return
  }
  const t = s.track_window.current_track
  const id = t.linked_from?.id || t.id || t.uri
  if (!track || track.id !== id) {
    track = { id, title: t.name, artist: (t.artists || []).map(a => a.name).join(', '), duration: s.duration / 1000 }
    renderCues()
    showTempo()
    note('')
    const now = track
    if (/^[0-9A-Za-z]{22}$/.test(id)) api('GET', `/tracks/${id}`).then(d => { if (d) now.explicit = !!d.explicit }).catch(() => {})
    lyrics = null
    renderLyrics()
    openLyrics(now, false)
  }
  anchor = { pos: s.position / 1000, at: Date.now(), paused: s.paused }
}

// Ask the player where it is once a second, so the estimate never drifts far.
setInterval(() => { player?.getCurrentState().then(s => { if (s) onState(s) }).catch(() => {}) }, 1000)

// ---- position and the gate ----

function posNow() {
  if (!anchor) return null
  return anchor.paused ? anchor.pos : anchor.pos + (Date.now() - anchor.at) / 1000
}
// What is coming out of the speakers right now, after the timing adjustment.
const heardNow = () => (posNow() == null ? null : posNow() - settings.offsetMs / 1000)

// Cues widened by the padding, with overlaps joined.
function regions() {
  const pad = settings.padMs / 1000
  const out = []
  for (const c of [...cues()].sort((a, b) => a.start - b.start)) {
    const r = [Math.max(0, c.start - pad), c.end + pad]
    const prev = out[out.length - 1]
    if (prev && r[0] <= prev[1] + 0.03) prev[1] = Math.max(prev[1], r[1])
    else out.push(r)
  }
  return out
}

// ---- sounds over the gap (made here, so Spotify's audio is never touched) ----

function fxStop() {
  if (!fxNow) return
  const { out, sources } = fxNow
  fxNow = null
  const t = fxCtx.currentTime
  out.gain.cancelScheduledValues(t)
  out.gain.setTargetAtTime(0, t, 0.012)
  for (const n of sources) n.stop(t + 0.12)
}

function fxStart(mode, dur, heard) {
  fxStop()
  if (!fxCtx || !FX.includes(mode)) return
  // The in-time styles need the song's tempo; without it, fall back to the soft wash.
  const tempo = heard == null ? { bpm: 100, beat0: 0 } : tempos[track?.id]
  if (BEAT.includes(mode) && !tempo) mode = 'wash'
  let rise = 0.006 // how fast our sound comes in
  const t = fxCtx.currentTime
  const level = settings.volume / 100
  const out = fxCtx.createGain()
  out.gain.value = 0
  out.connect(fxCtx.destination)
  const sources = []
  let peak = 0.15

  if (mode === 'beep') {
    const osc = fxCtx.createOscillator()
    osc.frequency.value = 1000
    osc.connect(out)
    sources.push(osc)
  } else if (mode === 'horn') {
    // Two bright tones a third apart, with a quick rise in pitch — a stadium air horn.
    peak = 0.2
    const lp = fxCtx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 2600
    lp.connect(out)
    for (const [f, cents] of [[415, -7], [415, 6], [523, -5], [523, 8], [830, 0]]) {
      const osc = fxCtx.createOscillator()
      osc.type = 'sawtooth'
      osc.detune.value = cents
      osc.frequency.setValueAtTime(f * 0.94, t)
      osc.frequency.exponentialRampToValueAtTime(f, t + 0.07)
      osc.connect(lp)
      sources.push(osc)
    }
  } else if (mode === 'backwards') {
    // An imitation of a voice played backwards. We cannot reach the real vocal, so this is a
    // made-up voice: a buzzy tone and some breath pushed through vowel-shaped filters. What
    // makes it read as "reversed" is the shape of each syllable — it swells up and stops dead.
    peak = 1
    const env = fxCtx.createGain()
    env.connect(out)
    const mix = fxCtx.createGain()
    const voice = fxCtx.createOscillator()
    voice.type = 'sawtooth'
    voice.connect(mix)
    const breath = fxCtx.createBufferSource()
    breath.buffer = noiseBuffer()
    breath.loop = true
    const breathGain = fxCtx.createGain()
    breathGain.gain.value = 0.3
    breath.connect(breathGain).connect(mix)
    const VOWELS = [[730, 1090, 2440], [530, 1840, 2480], [270, 2290, 3010], [570, 840, 2410], [300, 870, 2240]]
    const pick = () => VOWELS[Math.floor(Math.random() * VOWELS.length)]
    const first = pick()
    const bands = [1, 0.6, 0.3].map((gain, i) => {
      const bp = fxCtx.createBiquadFilter()
      bp.type = 'bandpass'
      bp.Q.value = 7
      bp.frequency.setValueAtTime(first[i], t)
      const g = fxCtx.createGain()
      g.gain.value = gain
      mix.connect(bp).connect(g).connect(env)
      return bp
    })
    voice.frequency.setValueAtTime(130, t)
    env.gain.setValueAtTime(0.03, t)
    for (let at = 0; at < dur + 0.3; ) {
      const syl = 0.15 + Math.random() * 0.12
      const end = t + at + syl
      const vowel = pick()
      bands.forEach((bp, i) => bp.frequency.exponentialRampToValueAtTime(vowel[i], end))
      voice.frequency.exponentialRampToValueAtTime(105 + Math.random() * 70, end)
      env.gain.exponentialRampToValueAtTime(1, end - 0.015)
      env.gain.linearRampToValueAtTime(0.03, end)
      at += syl
    }
    sources.push(voice, breath)
  } else if (mode === 'bass') {
    // A low note in the song's key, held under the gap. The note is picked by ear per song.
    peak = 0.5
    rise = 0.03
    const f = bassHz(songs[track?.id]?.note ?? 9)
    for (const [mult, type, gain] of [[1, 'sine', 1], [2, 'triangle', 0.25]]) {
      const osc = fxCtx.createOscillator()
      osc.type = type
      osc.frequency.value = f * mult
      const g = fxCtx.createGain()
      g.gain.value = gain
      osc.connect(g).connect(out)
      sources.push(osc)
    }
  } else if (mode === 'crackle') {
    // Vinyl crackle: scattered clicks over a faint hiss.
    peak = 0.9
    rise = 0.02
    const clicks = fxCtx.createBufferSource()
    clicks.buffer = crackleBuffer()
    clicks.loop = true
    const hp = fxCtx.createBiquadFilter()
    hp.type = 'highpass'
    hp.frequency.value = 800
    clicks.connect(hp).connect(out)
    const hiss = fxCtx.createBufferSource()
    hiss.buffer = noiseBuffer()
    hiss.loop = true
    const bp = fxCtx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.frequency.value = 5000
    const hg = fxCtx.createGain()
    hg.gain.value = 0.05
    hiss.connect(bp).connect(hg).connect(out)
    sources.push(clicks, hiss)
  } else if (mode === 'clap') {
    // One clap per backbeat (2 and 4) inside the cue. If no backbeat falls in it, any beat.
    peak = 0.8
    const beat = 60 / tempo.bpm
    const from = heard ?? 0
    const beats = []
    for (let n = Math.ceil((from - tempo.beat0) / beat - 0.1); tempo.beat0 + n * beat <= from + dur + 0.05; n++) beats.push(n)
    const back = beats.filter(n => ((n % 2) + 2) % 2 === 1)
    for (const n of back.length ? back : beats) sources.push(...clap(t + Math.max(0, tempo.beat0 + n * beat - from), out))
  } else if (mode === 'wash') {
    // Soft wash: low, muffled noise, as if the song went behind a wall for a moment.
    peak = 0.9
    rise = 0.025
    const lp = fxCtx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 700
    const src = fxCtx.createBufferSource()
    src.buffer = noiseBuffer()
    src.loop = true
    src.connect(lp).connect(out)
    sources.push(src)
  } else if (mode === 'swell') {
    // Reverse swell: a breath of noise that grows and brightens, peaking as the song returns.
    peak = 0.45
    const bp = fxCtx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.Q.value = 0.9
    bp.frequency.setValueAtTime(500, t)
    bp.frequency.exponentialRampToValueAtTime(6000, t + dur)
    const g = fxCtx.createGain()
    g.gain.setValueAtTime(0.06, t)
    g.gain.exponentialRampToValueAtTime(1, t + dur)
    const src = fxCtx.createBufferSource()
    src.buffer = noiseBuffer()
    src.loop = true
    src.connect(bp).connect(g).connect(out)
    sources.push(src)
  } else if (mode === 'hats' || mode === 'kick') {
    // Just enough to keep the pulse going: hi-hat ticks on every half beat, or a soft kick
    // on every beat, placed on the song's own beat grid.
    peak = mode === 'hats' ? 0.6 : 0.7
    const half = 60 / tempo.bpm / 2
    const from = heard ?? 0
    for (let n = Math.ceil((from - tempo.beat0) / half - 0.15); ; n++) {
      const at = tempo.beat0 + n * half
      if (at > from + dur + 0.05) break
      const when = t + Math.max(0, at - from)
      const onBeat = n % 2 === 0
      if (mode === 'hats') sources.push(...hat(when, out, onBeat ? 0.4 : 0.25))
      else if (onBeat) sources.push(...kick(when, out))
    }
  } else if (mode === 'drums') {
    // A plain drum pattern laid on the song's own beat grid: kick on 1 and 3, snare on
    // 2 and 4, hi-hat on every half beat. Hits are placed where the song's beats fall.
    peak = 0.9
    const beat = 60 / tempo.bpm
    const from = heard ?? 0
    const half = beat / 2
    for (let n = Math.ceil((from - tempo.beat0) / half - 0.15); ; n++) {
      const at = tempo.beat0 + n * half
      if (at > from + dur + 0.05) break
      const when = t + Math.max(0, at - from)
      const step = ((n % 8) + 8) % 8 // half-beats within a bar of four
      if (step === 0 || step === 4) sources.push(...kick(when, out))
      if (step === 2 || step === 6) sources.push(...snare(when, out))
      sources.push(...hat(when, out, step % 2 ? 0.25 : 0.4))
    }
  } else if (mode === 'scratch') {
    // Record scratch: noise and a buzzy tone pushed up and down through a filter.
    peak = 0.55
    const len = fxCtx.sampleRate
    const buf = fxCtx.createBuffer(1, len, len)
    const data = buf.getChannelData(0)
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1
    const noise = fxCtx.createBufferSource()
    noise.buffer = buf
    noise.loop = true
    const tone = fxCtx.createOscillator()
    tone.type = 'sawtooth'
    const toneGain = fxCtx.createGain()
    toneGain.gain.value = 0.35
    const bp = fxCtx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.Q.value = 2.5
    noise.connect(bp)
    tone.connect(toneGain).connect(bp)
    bp.connect(out)
    const stroke = 0.11
    bp.frequency.setValueAtTime(500, t)
    tone.frequency.setValueAtTime(110, t)
    for (let i = 0; i * stroke < dur + 0.3; i++) {
      const up = i % 2 === 0
      bp.frequency.exponentialRampToValueAtTime(up ? 3600 : 500, t + (i + 1) * stroke)
      tone.frequency.exponentialRampToValueAtTime(up ? 900 : 110, t + (i + 1) * stroke)
    }
    sources.push(noise, tone)
  }

  if (!BEAT.includes(mode)) for (const n of sources) n.start(t)
  out.gain.setTargetAtTime(peak * level, t, rise)
  fxNow = { out, sources }
}

let noiseBuf = null
function noiseBuffer() {
  if (!noiseBuf) {
    noiseBuf = fxCtx.createBuffer(1, fxCtx.sampleRate, fxCtx.sampleRate)
    const d = noiseBuf.getChannelData(0)
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
  }
  return noiseBuf
}
let crackleBuf = null
function crackleBuffer() {
  if (!crackleBuf) {
    const sr = fxCtx.sampleRate
    crackleBuf = fxCtx.createBuffer(1, sr * 3, sr)
    const d = crackleBuf.getChannelData(0)
    for (let i = 0; i < d.length - 3; i++) {
      if (Math.random() < 22 / sr) {
        const a = (Math.random() < 0.5 ? -1 : 1) * (0.25 + 0.75 * Math.random() ** 2)
        d[i] = a; d[i + 1] = -a * 0.6; d[i + 2] = a * 0.2
      }
    }
  }
  return crackleBuf
}
function clap(when, dest) {
  const bp = fxCtx.createBiquadFilter()
  bp.type = 'bandpass'
  bp.frequency.value = 1300
  bp.Q.value = 1.2
  bp.connect(dest)
  // three quick bursts, like several hands, then a short tail
  return [[0, 0.012], [0.011, 0.012], [0.022, 0.14]].map(([d, len]) => {
    const n = noise(when + d, len + 0.02)
    n.connect(shaped(when + d, 0.9, len, bp))
    return n
  })
}
function noise(when, len) {
  const src = fxCtx.createBufferSource()
  src.buffer = noiseBuffer()
  src.start(when, Math.random() * 0.5, len)
  return src
}
function shaped(when, level, decay, dest) {
  const g = fxCtx.createGain()
  g.gain.setValueAtTime(level, when)
  g.gain.exponentialRampToValueAtTime(0.001, when + decay)
  g.connect(dest)
  return g
}
function kick(when, dest) {
  const osc = fxCtx.createOscillator()
  osc.frequency.setValueAtTime(150, when)
  osc.frequency.exponentialRampToValueAtTime(45, when + 0.12)
  osc.connect(shaped(when, 1, 0.22, dest))
  osc.start(when)
  osc.stop(when + 0.25)
  return [osc]
}
function snare(when, dest) {
  const hp = fxCtx.createBiquadFilter()
  hp.type = 'highpass'
  hp.frequency.value = 1500
  const n = noise(when, 0.2)
  n.connect(hp).connect(shaped(when, 0.6, 0.15, dest))
  const body = fxCtx.createOscillator()
  body.type = 'triangle'
  body.frequency.value = 185
  body.connect(shaped(when, 0.4, 0.08, dest))
  body.start(when)
  body.stop(when + 0.1)
  return [n, body]
}
function hat(when, dest, level) {
  const hp = fxCtx.createBiquadFilter()
  hp.type = 'highpass'
  hp.frequency.value = 7000
  const n = noise(when, 0.06)
  n.connect(hp).connect(shaped(when, level, 0.045, dest))
  return [n]
}

// ---- tap the beat ----
// Tap along for a few beats, starting on "one". The tempo is rounded to a whole number
// (almost all produced music is), and tapping again later in the song refines it so the
// grid does not drift.
function tap() {
  const at = heardNow()
  if (at == null || !track || anchor.paused) return note('Play the track, then tap along with the beat.')
  taps.push(at - 0.03)
  clearTimeout(tapTimer)
  tapTimer = setTimeout(finishTaps, 1500)
  $('tempo').textContent = `${taps.length} tap${taps.length === 1 ? '' : 's'}…`
}
function finishTaps() {
  const list = taps
  taps = []
  if (list.length < 4) { showTempo(); return note('Tap at least four beats in a row.') }
  const gaps = list.slice(1).map((x, i) => x - list[i]).sort((a, b) => a - b)
  let beat = gaps[Math.floor(gaps.length / 2)]
  // where the grid sits, averaged over every tap
  const phase = list.reduce((sum, x, i) => sum + (x - i * beat), 0) / list.length
  const old = tempos[track.id]
  const far = old && Math.round((phase - old.beat0) / (60 / old.bpm))
  if (old && Math.abs(60 / beat - old.bpm) < old.bpm * 0.04 && Math.abs(far) > 16) {
    tempos[track.id] = { bpm: 60 / ((phase - old.beat0) / far), beat0: old.beat0 }
  } else {
    tempos[track.id] = { bpm: Math.round(60 / beat), beat0: phase }
  }
  store(LS.tempos, tempos)
  showTempo()
  note('Tempo saved. Tapping again later in the song makes it more exact.')
}
function showTempo() {
  const t = track && tempos[track.id]
  $('tempo').textContent = t ? `${t.bpm.toFixed(1).replace(/\.0$/, '')} beats a minute` : 'not set'
  showSong()
}

// ---- this song's own style and bass note ----
function showSong() {
  const info = (track && songs[track.id]) || {}
  $('songMode').value = info.mode || ''
  $('noteSel').value = info.note ?? ''
  $('songMode').disabled = $('noteSel').disabled = !track
  $('hear').hidden = !FX.includes(modeNow())
}
function changeSong(patch) {
  if (!track) return
  const info = { ...songs[track.id], ...patch }
  for (const k of Object.keys(info)) if (info[k] === '' || info[k] == null) delete info[k]
  if (Object.keys(info).length) songs[track.id] = info
  else delete songs[track.id]
  store(LS.songs, songs)
  showSong()
}

// Runs many times a second: is a cue passing right now? Close or open the volume to match.
function gate() {
  if (!player) return
  const heard = heardNow()
  const region = heard != null && !anchor.paused ? regions().find(([a, b]) => heard >= a && heard <= b) : null
  const hit = !!region
  const mode = modeNow()
  // How open the volume is: 0 inside a cue, 1 away from one, and with soft edges a short
  // fade on the way in (finished before the cue starts) and on the way out.
  let open = hit ? 0 : 1
  if (!hit && settings.soft && heard != null && !anchor.paused) {
    for (const [a, b] of regions()) {
      if (heard < a && heard > a - FADE) open = Math.min(open, (a - heard) / FADE)
      if (heard > b && heard < b + FADE) open = Math.min(open, (heard - b) / FADE)
    }
  }
  const floor = mode === 'duck' ? 0.12 : 0
  const vol = (settings.volume / 100) * (floor + (1 - floor) * open)
  if (lastVol == null || Math.abs(vol - lastVol) > 0.004) {
    lastVol = vol
    player.setVolume(vol).catch(() => {})
  }
  if (hit === gated) return
  gated = hit
  if (hit) fxStart(mode, region[1] - heard, heard)
  else fxStop()
}
setInterval(gate, 10)

// Browsers only allow sound after a click, so our sounds are set up on the first one.
function wake() {
  player?.activateElement?.()
  fxCtx ??= new AudioContext()
  if (fxCtx.state === 'suspended') fxCtx.resume()
}
addEventListener('pointerdown', wake)
addEventListener('keydown', wake)

// ---- timed lyrics: auto-draft and the troubleshooting view ----
// Lyrics come from lrclib.net when a track starts. They are used to find and time the
// flagged words and are shown on the page for checking; they are never saved. Masks keep
// only times and the flagged word.
//
// Two kinds of timing come back:
//   per word — each word has its own time. Cues are tight.
//   per line — only the line has a time. Each word gets an earliest and a latest
//              plausible time (fast singing vs slow), and the cue covers both, so it
//              is wide but should not start late.

const lyricsCache = new Map() // track id -> promise of { lines, exact, flagged, off } or null
let lyrics = null             // for the track that is playing
let curLine = -1

const flaggedWord = w => window.SE_WORDS.isExplicit(w)

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script')
    el.src = src
    el.onload = resolve
    el.onerror = () => reject(new Error('could not load a helper script'))
    document.head.append(el)
  })
}
async function yaml() {
  if (!window.jsyaml) await loadScript('https://cdn.jsdelivr.net/npm/js-yaml@4.1.0/dist/js-yaml.min.js')
  return window.jsyaml
}

// Place the words of a line when only the line's start is known.
function spread(text, t, gap) {
  const parts = text.split(/\s+/).filter(Boolean)
  if (!parts.length) return []
  const total = parts.reduce((n, w) => n + w.length + 1, 0)
  const fast = Math.min(gap * 0.92, total / 16) // about 16 letters a second
  const slow = Math.min(gap * 0.95, Math.max(total / 7, fast))
  const mid = (fast + slow) / 2
  let before = 0
  return parts.map(w => {
    const from = before / total
    const to = (before + w.length + 1) / total
    before += w.length + 1
    return { w, s: t + mid * from, e: t + mid * to, lo: t + fast * from, hi: t + slow * to }
  })
}

function fromLrc(text) {
  const raw = []
  for (const row of (text || '').split('\n')) {
    const m = /^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/.exec(row.trim())
    if (m) raw.push({ t: Number(m[1]) * 60 + Number(m[2]), text: m[3] })
  }
  raw.sort((x, y) => x.t - y.t)
  return raw
    .map((l, i) => ({ t: l.t, words: spread(l.text, l.t, Math.min((raw[i + 1]?.t ?? l.t + 5) - l.t, 8)) }))
    .filter(l => l.words.length)
}

function fromWordSync(doc) {
  return (doc?.lines || []).map(l => {
    const t = l.start_ms / 1000
    const end = (l.end_ms ?? l.start_ms + 4000) / 1000
    const list = (l.words || []).filter(w => String(w.text ?? '').trim() && Number.isFinite(w.start_ms))
    if (!list.length) return { t, words: spread(String(l.text || ''), t, Math.min(end - t, 8)) }
    const words = list.map((w, i) => {
      const s = w.start_ms / 1000
      const next = i + 1 < list.length ? list[i + 1].start_ms / 1000 : end
      const e = Math.min(Math.max(next, s + 0.12), s + 1.5)
      return { w: String(w.text).trim(), s, e, lo: s, hi: e }
    })
    return { t, words }
  }).filter(l => l.words.length)
}

async function fetchLyrics(t) {
  // "Song - Remastered 2011" and "Song (feat. X)" are listed under the plain title.
  const title = t.title.replace(/\s+(-\s|\(|\[).*$/, '').trim() || t.title
  const q = new URLSearchParams({ track_name: title, artist_name: t.artist.split(',')[0].trim() })
  const res = await fetch(`https://lrclib.net/api/search?${q}`)
  if (!res.ok) throw new Error(`the lyrics site said ${res.status}`)
  const found = (await res.json()).filter(r => r.syncedLyrics || r.hasWordSync)
  if (!found.length) return null
  found.sort((x, y) => Math.abs(x.duration - t.duration) - Math.abs(y.duration - t.duration))
  const near = found.filter(r => Math.abs(r.duration - t.duration) <= 2)
  // Several versions are usually listed. Prefer one that has the flagged words in it
  // (not a cleaned-up copy), then one with per-word timing.
  let best = null
  for (const r of near.length ? near : [found[0]]) {
    let lines = null
    let exact = false
    if (r.hasWordSync && r.lyricsfile) {
      try { lines = fromWordSync((await yaml()).load(r.lyricsfile)); exact = lines.length > 0 } catch { lines = null }
    }
    if (!lines?.length) { lines = fromLrc(r.syncedLyrics); exact = false }
    if (!lines.length) continue
    const flagged = lines.reduce((n, l) => n + l.words.filter(w => flaggedWord(w.w)).length, 0)
    const score = (flagged ? 10000 : 0) + (exact ? 1000 : 0) + flagged
    if (!best || score > best.score) best = { lines, exact, flagged, score, off: Math.abs(r.duration - t.duration) }
  }
  return best
}

function getLyrics(t) {
  if (!lyricsCache.has(t.id)) {
    lyricsCache.set(t.id, fetchLyrics(t).catch(e => { lyricsCache.delete(t.id); throw e }))
  }
  return lyricsCache.get(t.id)
}

function cueFor(w, exact) {
  const start = Math.max(0, w.lo - (exact ? 0.12 : 0.3))
  return { start, end: Math.min(w.hi + (exact ? 0.1 : 0.35), start + 3), word: window.SE_WORDS.cleanWord(w.w) }
}

function draftFrom(t, found) {
  tried.add(t.id)
  const say = text => { if (track?.id === t.id) note(text) }
  if (!found) return say('No timed lyrics found for this track. Mark it by ear with M.')
  const drafted = found.lines.flatMap(l => l.words.filter(w => flaggedWord(w.w)).map(w => ({ ...cueFor(w, found.exact), src: 'lyrics', rough: !found.exact })))
  const kept = (masks[t.id]?.cues || []).filter(c => c.src !== 'lyrics')
  const fresh = drafted.filter(d => !kept.some(k => d.start < k.end && d.end > k.start))
  saveMask(t, [...kept, ...fresh])
  const n = `${drafted.length} word${drafted.length === 1 ? '' : 's'}`
  say(
    (!drafted.length ? 'The lyrics have no flagged words, so nothing was marked.'
      : found.exact ? `Auto-draft marked ${n} using per-word timing.`
      : `Auto-draft marked ${n}. Only line timing exists for this song, so cues are wide — tighten them by ear.`) +
    (found.off > 3 ? ` The lyrics are for a version ${Math.round(found.off)} seconds different in length, so they may be out of step.` : ''),
  )
}

async function openLyrics(t, forceDraft) {
  if (!window.SE_WORDS) return note('The word list has not loaded yet. Try again in a moment.')
  if (forceDraft) note('Looking up timed lyrics…')
  try {
    const found = await getLyrics(t)
    if (track?.id !== t.id) return
    lyrics = found
    renderLyrics()
    if (forceDraft || (settings.auto && !masks[t.id] && !tried.has(t.id))) draftFrom(t, found)
  } catch (e) {
    if (track?.id === t.id) note(`Could not get lyrics: ${e.message}`)
  }
}

// A lyric word counts as censored when a cue covers its middle.
function covering(w) {
  const mid = (w.s + w.e) / 2
  return cues().find(c => mid >= c.start && mid <= c.end)
}

function renderLyrics() {
  const box = $('lyrics')
  box.textContent = ''
  curLine = -1
  $('lyricsInfo').textContent = !track ? '' : !lyrics ? '— none found' : `— ${lyrics.exact ? 'timed per word' : 'timed per line (word positions are estimates)'}, ${lyrics.flagged} flagged`
  if (!lyrics) return
  for (const line of lyrics.lines) {
    const row = document.createElement('div')
    row.className = 'line'
    const time = document.createElement('span')
    time.className = 'lt'
    time.textContent = fmt(line.t)
    time.onclick = () => player?.seek(Math.max(0, line.t - 1) * 1000)
    row.append(time)
    for (const w of line.words) {
      const el = document.createElement('span')
      el.className = flaggedWord(w.w) ? 'lw flag' : 'lw'
      el.textContent = w.w + ' '
      el.word = w
      el.title = `${fmt(w.lo)}${lyrics.exact ? '' : ' to ' + fmt(w.hi)}`
      el.onclick = () => player?.seek(Math.max(0, w.lo - 1.5) * 1000)
      el.ondblclick = () => {
        const cue = covering(w)
        setCues(cue ? cues().filter(c => c !== cue) : [...cues(), cueFor(w, lyrics.exact)])
      }
      row.append(el)
    }
    box.append(row)
  }
  paintLyricHits()
}

function paintLyricHits() {
  for (const el of $('lyrics').querySelectorAll('.lw')) el.classList.toggle('hit', !!covering(el.word))
}

// Keep the line being sung highlighted and in view.
function paintLyricLine(heard) {
  if (!lyrics || heard == null) return
  let i = -1
  while (i + 1 < lyrics.lines.length && lyrics.lines[i + 1].t <= heard) i++
  if (i === curLine) return
  const box = $('lyrics')
  box.children[curLine]?.classList.remove('cur')
  curLine = i
  const row = box.children[i]
  if (!row) return
  row.classList.add('cur')
  box.scrollTop = row.offsetTop - box.clientHeight / 2
}

// ---- masks ----

function saveMask(t, list) {
  const { id, title, artist, duration } = t
  if (list.length) masks[id] = { id, title, artist, duration, cues: [...list].sort((a, b) => a.start - b.start) }
  else delete masks[id]
  store(LS.masks, masks)
  if (track?.id === id) renderCues()
}
const setCues = list => { if (track) saveMask(track, list) }

function renderCues() {
  const list = cues()
  paintLyricHits()
  $('count').textContent = list.length ? `(${list.length})` : ''
  const ul = $('cues')
  ul.textContent = ''
  if (!list.length) {
    const li = document.createElement('li')
    li.textContent = track ? 'No cues yet for this track.' : 'Nothing is playing on this page yet.'
    li.style.color = 'var(--dim)'
    ul.append(li)
    return
  }
  list.forEach((c, i) => {
    const li = document.createElement('li')
    li.dataset.i = i
    const btn = (label, title, fn) => {
      const b = document.createElement('button')
      b.className = 'icon'
      b.textContent = label
      b.title = title
      b.onclick = fn
      return b
    }
    // Any hand edit drops the "rough" tag, so a later auto-draft leaves the cue alone.
    const edit = fn => setCues(list.map((x, j) => (j === i ? { ...fn(x), src: undefined, rough: undefined } : x)))
    const t = document.createElement('span')
    t.className = 't'
    t.textContent = `${fmt(c.start)} – ${fmt(c.end)}`
    const w = document.createElement('span')
    w.className = 'w'
    w.textContent = (c.word || '') + (c.src !== 'lyrics' ? '' : c.rough === false ? '  · auto' : '  · rough')
    li.append(
      btn('▶', 'Play from just before this cue', () => player?.seek(Math.max(0, c.start - 2) * 1000).then(() => player.resume())),
      btn('‹', 'Earlier by 50 ms', () => edit(x => ({ ...x, start: Math.max(0, x.start - 0.05), end: x.end - 0.05 }))),
      t,
      btn('›', 'Later by 50 ms', () => edit(x => ({ ...x, start: x.start + 0.05, end: x.end + 0.05 }))),
      btn('−', 'Shorter by 50 ms', () => edit(x => ({ ...x, end: Math.max(x.start + 0.1, x.end - 0.05) }))),
      btn('+', 'Longer by 50 ms', () => edit(x => ({ ...x, end: x.end + 0.05 }))),
      w,
      btn('✕', 'Delete cue', () => setCues(list.filter((_, j) => j !== i))),
    )
    ul.append(li)
  })
}

// ---- hold to mark ----

function beginMark() {
  if (markDown != null || heardNow() == null) return
  markDown = heardNow()
  $('mark').classList.add('down')
  $('mark').textContent = 'Marking…'
}
function endMark() {
  if (markDown == null) return
  const down = markDown
  markDown = null
  $('mark').classList.remove('down')
  $('mark').textContent = 'Hold to mark a word (M)'
  // Pull the start back to allow for reaction time.
  const start = Math.max(0, down - 0.3)
  setCues([...cues(), { start, end: Math.max(heardNow() - 0.1, start + 0.45), word: '' }])
}
$('mark').addEventListener('pointerdown', beginMark)
$('mark').addEventListener('pointerup', endMark)
$('mark').addEventListener('pointerleave', endMark)
const typing = e => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'range'
addEventListener('keydown', e => {
  if (typing(e) || $('player').hidden) return
  if (e.code === 'KeyM' && !e.repeat) beginMark()
  else if (e.code === 'KeyT' && !e.repeat) tap()
  else if (e.code === 'Space') { e.preventDefault(); player?.togglePlay() }
})
addEventListener('keyup', e => { if (e.code === 'KeyM') endMark() })

// ---- controls ----

$('toggle').onclick = () => player?.togglePlay()
$('prev').onclick = () => player?.previousTrack()
$('next').onclick = () => player?.nextTrack()
$('back').onclick = () => { if (posNow() != null) player?.seek(Math.max(0, posNow() - 5) * 1000) }
$('here').onclick = () => {
  if (!deviceId) return
  api('PUT', '/me/player', { device_ids: [deviceId], play: true }).catch(e => fail(`Could not move playback here: ${e.message}`))
}

for (const b of document.querySelectorAll('[data-shift]')) {
  b.onclick = () => {
    const d = Number(b.dataset.shift)
    setCues(cues().map(c => ({ ...c, start: Math.max(0, c.start + d), end: c.end + d })))
  }
}
$('clear').onclick = () => { if (cues().length && confirm('Remove every cue for this track?')) setCues([]) }

function showSettings() {
  $('mode').value = settings.mode
  $('auto').checked = settings.auto
  $('soft').checked = settings.soft
  $('offset').value = settings.offsetMs
  $('pad').value = settings.padMs
  $('volume').value = settings.volume
  $('offsetVal').textContent = `${settings.offsetMs > 0 ? '+' : ''}${settings.offsetMs} ms`
  $('padVal').textContent = `${settings.padMs} ms`
}
function change(patch) {
  settings = { ...settings, ...patch }
  store(LS.settings, settings)
  showSettings()
}
$('mode').onchange = e => { change({ mode: e.target.value }); showSong() }
$('auto').onchange = e => change({ auto: e.target.checked })
function preview(mode) {
  wake()
  if (!FX.includes(mode)) return
  const long = BEAT.includes(mode) ? 2.4 : ['swell', 'backwards', 'bass', 'crackle'].includes(mode) ? 1 : 0.6
  fxStart(mode, long)
  setTimeout(() => { if (!gated) fxStop() }, long * 1000)
}
$('hear').onclick = () => preview(modeNow())
$('soft').onchange = e => change({ soft: e.target.checked })
{
  const pick = $('songMode')
  pick.append(new Option('Same as the default', ''))
  for (const o of $('mode').querySelectorAll('option')) pick.append(new Option(o.textContent, o.value))
  pick.onchange = () => changeSong({ mode: pick.value })
  const notes = $('noteSel')
  notes.append(new Option('Not set (uses A)', ''))
  NOTES.forEach((n, i) => notes.append(new Option(n, i)))
  notes.onchange = () => { changeSong({ note: notes.value === '' ? null : Number(notes.value) }); preview('bass') }
  $('hearNote').onclick = () => preview('bass')
}
$('tap').onclick = tap
$('draft').onclick = () => { if (track) openLyrics(track, true); else note('Play a track on this page first.') }
$('offset').oninput = e => change({ offsetMs: Number(e.target.value) })
$('pad').oninput = e => change({ padMs: Number(e.target.value) })
$('volume').oninput = e => {
  change({ volume: Number(e.target.value) })
  lastVol = null // the gate applies it on its next pass
}

function note(text) { $('note').textContent = text; $('note').hidden = !text }

$('importBtn').onclick = () => $('importFile').click()
$('importFile').onchange = async e => {
  const file = e.target.files[0]
  e.target.value = ''
  if (!file) return
  try {
    const data = JSON.parse(await file.text())
    imported = (data.maps || data.masks || []).filter(m => Array.isArray(m.cues) && m.cues.length)
    if (!imported.length) return note('That file has no songs with cues in it.')
    $('importSel').textContent = ''
    imported.forEach((m, i) => $('importSel').add(new Option(`${m.title} (${m.cues.length} cues)`, i)))
    $('importPick').hidden = false
    note('')
  } catch {
    note('That is not a Stadium Edit map file.')
  }
}
$('importUse').onclick = () => {
  const m = imported[Number($('importSel').value)]
  if (!m || !track) return note('Play the track on this page first.')
  setCues(m.cues.map(c => ({ start: c.start, end: c.end, word: c.word || '' })))
  note(`Loaded ${m.cues.length} cues. If Spotify’s version starts at a different point, use Shift all to line them up.`)
}
$('exportBtn').onclick = () => {
  const blob = new Blob([JSON.stringify({ app: 'stadium-edit', kind: 'stream-masks', version: 1, masks: Object.values(masks).map(m => ({ ...m, ...(songs[m.id]?.mode ? { style: songs[m.id].mode } : {}) })) }, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = 'stadium-edit-stream-masks.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
$('disconnect').onclick = signOut

// ---- display ----

function paint() {
  const live = $('live')
  if (!token) { live.textContent = 'Not connected'; live.className = 'pill'; return }
  live.textContent = track ? 'Live' : deviceId ? 'Ready' : 'Connecting…'
  live.className = track ? 'pill on' : 'pill'
  $('here').hidden = !deviceId || !!track
  if (!track) {
    $('title').textContent = deviceId ? 'Pick “Stadium Edit” as the device in Spotify, or press Play on this page' : 'Connecting to Spotify…'
    $('artist').textContent = ''
    $('clock').textContent = '0:00.0'
    $('muting').hidden = true
    return
  }
  $('title').textContent = track.title
  $('artist').textContent = track.artist + (track.explicit ? ' · Spotify marks this explicit' : track.explicit === false ? ' · not marked explicit' : '')
  $('toggle').textContent = anchor?.paused ? 'Play' : 'Pause'
  const heard = heardNow()
  $('clock').textContent = heard == null ? '0:00.0' : fmt(heard)
  $('muting').hidden = !gated
  paintLyricLine(heard)
  for (const li of $('cues').children) {
    const c = cues()[li.dataset.i]
    li.classList.toggle('live', !!c && heard != null && heard >= c.start && heard <= c.end)
  }
}
setInterval(paint, 100)

// ---- start ----

$('redirect').textContent = REDIRECT
$('copyRedirect').onclick = () => navigator.clipboard?.writeText(REDIRECT).then(() => { $('copyRedirect').textContent = 'Copied' })
$('clientId').value = load(LS.client, '')
if (location.hostname === 'localhost') {
  $('hostWarn').textContent = 'Spotify does not accept “localhost”. Open this page at 127.0.0.1 instead (same port).'
  $('hostWarn').hidden = false
} else if (location.protocol !== 'https:' && location.hostname !== '127.0.0.1') {
  $('hostWarn').textContent = 'Spotify sign-in only works on https or on 127.0.0.1.'
  $('hostWarn').hidden = false
}
$('connect').onclick = () => {
  const id = $('clientId').value.trim()
  if (!/^[0-9a-f]{32}$/i.test(id)) return fail('That does not look like a Client ID. It is 32 letters and numbers.')
  fail('')
  store(LS.client, id)
  signIn(id).catch(e => fail(`Could not start sign-in: ${e.message}`))
}

showSettings()
renderCues()
;(async () => {
  const q = new URLSearchParams(location.search)
  if (q.get('error')) fail(`Spotify sign-in was cancelled or refused (${q.get('error')}).`)
  if (q.get('code')) {
    const verifier = sessionStorage.getItem('stadium-edit:verifier')
    history.replaceState(null, '', REDIRECT)
    try {
      await tokenRequest({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: REDIRECT, code_verifier: verifier || '' })
    } catch (e) {
      fail(`Spotify sign-in failed: ${e.message}`)
    }
  }
  if (token) startPlayer()
  paint()
})()
