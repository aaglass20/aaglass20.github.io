// Control window. The player tab's sound runs through here on its way to the speakers:
//   tab sound -> short delay -> gate -> speakers
// The gate closes at each cue. Cue times come from the mask saved for the track; the
// track and its position come from the player page. Nothing is recorded or stored — the
// sound only passes through.

const $ = id => document.getElementById(id)
const params = new URLSearchParams(location.search)
const tabId = Number(params.get('tab'))
const streamId = params.get('stream')

const DEFAULTS = { mode: 'mute', offsetMs: 0, padMs: 120, delayMs: 300 }
let settings = { ...DEFAULTS }
let masks = {}        // key -> { title, artist, duration, cues: [{ start, end, word }] }
let track = null      // latest report from the player page
let key = ''          // mask key for the current track
let anchor = null     // { pos, at, paused, rate } — where the track was, and when
let ctx, delay, gate, beep
let scheduled = new Set()
let markDown = null
let imported = []

const norm = s => (s || '').toLowerCase().replace(/\s+/g, ' ').trim()
const keyFor = t => (t.title ? `${norm(t.title)}|${norm(t.artist)}` : '')
const cues = () => masks[key]?.cues || []
const fmt = t => {
  const s = Math.max(0, t)
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`
}

// ---- position ----

// Where the track is right now, counting on from the last report.
function posNow() {
  if (!anchor) return null
  return anchor.paused ? anchor.pos : anchor.pos + ((Date.now() - anchor.at) / 1000) * anchor.rate
}
const lag = () => settings.delayMs / 1000 + settings.offsetMs / 1000
// What is coming out of the speakers right now.
const heardNow = () => (posNow() == null ? null : posNow() - lag())
// The moment (on the audio clock) a track position reaches the gate.
const whenAtGate = p => ctx.currentTime + (p - posNow()) / anchor.rate + lag()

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

// ---- audio ----

async function startAudio() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
  })
  ctx = new AudioContext({ latencyHint: 'interactive' })
  const src = ctx.createMediaStreamSource(stream)
  delay = ctx.createDelay(3)
  delay.delayTime.value = settings.delayMs / 1000
  gate = ctx.createGain()
  src.connect(delay).connect(gate).connect(ctx.destination)

  const osc = ctx.createOscillator()
  osc.frequency.value = 1000
  beep = ctx.createGain()
  beep.gain.value = 0
  osc.connect(beep).connect(ctx.destination)
  osc.start()

  stream.getAudioTracks()[0].addEventListener('ended', () => fail('The player tab was closed or the capture ended. Click the toolbar icon on the player tab to start again.'))
  await ctx.resume().catch(() => {})
  if (ctx.state !== 'running') {
    $('start').hidden = false
    $('start').onclick = async () => { await ctx.resume(); $('start').hidden = true }
  }
}

function resetGate() {
  if (!ctx) return
  scheduled = new Set()
  for (const [param, rest] of [[gate.gain, 1], [beep.gain, 0]]) {
    param.cancelScheduledValues(0)
    param.setValueAtTime(rest, ctx.currentTime)
  }
}

// Cues are put on the audio clock a few seconds ahead, so timing does not depend on
// how often this window gets to run.
function schedule() {
  if (!ctx || !anchor || anchor.paused) return
  const now = ctx.currentTime
  for (const [start, end] of regions()) {
    const id = `${start.toFixed(3)}-${end.toFixed(3)}`
    if (scheduled.has(id)) continue
    const t1 = whenAtGate(end)
    if (t1 <= now) continue
    const t0 = Math.max(now, whenAtGate(start))
    if (t0 > now + 4) break
    scheduled.add(id)
    gate.gain.setValueAtTime(1, t0)
    gate.gain.linearRampToValueAtTime(0, t0 + 0.012)
    gate.gain.setValueAtTime(0, t1)
    gate.gain.linearRampToValueAtTime(1, t1 + 0.015)
    if (settings.mode === 'beep') {
      beep.gain.setValueAtTime(0, t0)
      beep.gain.linearRampToValueAtTime(0.12, t0 + 0.012)
      beep.gain.setValueAtTime(0.12, t1)
      beep.gain.linearRampToValueAtTime(0, t1 + 0.015)
    }
  }
}

function reschedule() { resetGate(); schedule() }

// ---- reports from the player page ----

function onReport(t) {
  const k = keyFor(t)
  const jumped = !anchor || anchor.paused !== t.paused || k !== key || t.pos == null ||
    Math.abs(posNow() - (t.pos + ((Date.now() - t.at) / 1000) * (t.paused ? 0 : t.rate || 1))) > 0.3
  track = t
  anchor = t.pos == null ? null : { pos: t.pos, at: t.at, paused: t.paused, rate: t.rate || 1 }
  if (k !== key) { key = k; renderCues() }
  if (jumped) reschedule()
}

let port = null
function connect() {
  try {
    port = chrome.tabs.connect(tabId, { name: 'stadium-edit' })
  } catch { port = null; return }
  port.onMessage.addListener(onReport)
  port.onDisconnect.addListener(() => { void chrome.runtime.lastError; port = null; track = null; anchor = null; resetGate() })
}
setInterval(() => { if (!port) connect() }, 1000)

// ---- masks ----

const save = () => chrome.storage.local.set({ masks, settings })

function setCues(list) {
  if (!key) return
  masks[key] = {
    title: track?.title || masks[key]?.title || '',
    artist: track?.artist || masks[key]?.artist || '',
    duration: track?.duration ?? masks[key]?.duration ?? null,
    cues: [...list].sort((a, b) => a.start - b.start),
  }
  if (!list.length) delete masks[key]
  save()
  renderCues()
  reschedule()
}

function renderCues() {
  const list = cues()
  $('count').textContent = list.length ? `(${list.length})` : ''
  const ul = $('cues')
  ul.textContent = ''
  if (!list.length) {
    const li = document.createElement('li')
    li.textContent = key ? 'No cues yet for this track.' : 'Play a track in the player tab.'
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
    const nudge = d => setCues(list.map((x, j) => (j === i ? { ...x, start: Math.max(0, x.start + d), end: x.end + d } : x)))
    const grow = d => setCues(list.map((x, j) => (j === i ? { ...x, end: Math.max(x.start + 0.1, x.end + d) } : x)))
    const t = document.createElement('span')
    t.className = 't'
    t.textContent = `${fmt(c.start)} – ${fmt(c.end)}`
    const w = document.createElement('span')
    w.className = 'w'
    w.textContent = c.word || ''
    li.append(
      btn('‹', 'Earlier by 50 ms', () => nudge(-0.05)), t, btn('›', 'Later by 50 ms', () => nudge(0.05)),
      btn('−', 'Shorter by 50 ms', () => grow(-0.05)), btn('+', 'Longer by 50 ms', () => grow(0.05)),
      w, btn('✕', 'Delete cue', () => setCues(list.filter((_, j) => j !== i))),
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
addEventListener('keydown', e => { if (e.code === 'KeyM' && !e.repeat && !/^(INPUT|SELECT)$/.test(e.target.tagName)) beginMark() })
addEventListener('keyup', e => { if (e.code === 'KeyM') endMark() })

// ---- controls ----

for (const b of document.querySelectorAll('[data-shift]')) {
  b.onclick = () => {
    const d = Number(b.dataset.shift)
    setCues(cues().map(c => ({ ...c, start: Math.max(0, c.start + d), end: c.end + d })))
  }
}
$('clear').onclick = () => { if (cues().length && confirm('Remove every cue for this track?')) setCues([]) }

function showSettings() {
  $('mode').value = settings.mode
  $('offset').value = settings.offsetMs
  $('pad').value = settings.padMs
  $('delay').value = settings.delayMs
  $('offsetVal').textContent = `${settings.offsetMs > 0 ? '+' : ''}${settings.offsetMs} ms`
  $('padVal').textContent = `${settings.padMs} ms`
  $('delayVal').textContent = `${settings.delayMs} ms`
}
function change(patch) {
  settings = { ...settings, ...patch }
  if (delay) delay.delayTime.value = settings.delayMs / 1000
  showSettings()
  save()
  reschedule()
}
$('mode').onchange = e => change({ mode: e.target.value })
$('offset').oninput = e => change({ offsetMs: Number(e.target.value) })
$('pad').oninput = e => change({ padMs: Number(e.target.value) })
$('delay').oninput = e => change({ delayMs: Number(e.target.value) })

function note(text) { $('note').textContent = text; $('note').hidden = !text }

$('importBtn').onclick = () => $('importFile').click()
$('importFile').onchange = async e => {
  const file = e.target.files[0]
  e.target.value = ''
  if (!file) return
  try {
    const data = JSON.parse(await file.text())
    imported = (data.maps || []).filter(m => Array.isArray(m.cues) && m.cues.length)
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
  if (!m || !key) return note('Play the track in the player tab first.')
  setCues(m.cues.map(c => ({ start: c.start, end: c.end, word: c.word || '' })))
  note(`Loaded ${m.cues.length} cues. If the streaming version starts at a different point, use Shift all to line them up.`)
}
$('exportBtn').onclick = () => {
  const blob = new Blob([JSON.stringify({ app: 'stadium-edit', kind: 'stream-masks', version: 1, masks: Object.values(masks) }, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = 'stadium-edit-stream-masks.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

// ---- display ----

function fail(text) {
  $('problem').textContent = text
  $('problem').hidden = false
  $('live').textContent = 'Stopped'
  $('live').className = 'pill off'
}

function paint() {
  const live = $('live')
  if ($('problem').hidden) {
    const on = ctx?.state === 'running'
    live.textContent = on ? (port && track ? 'Live' : 'No player') : 'Starting…'
    live.className = on && port && track ? 'pill on' : 'pill'
  }
  if (!track) {
    $('title').textContent = port ? 'Waiting for the player…' : 'Reload the player tab once, then play a track.'
    $('artist').textContent = ''
    $('diag').textContent = ''
    $('muting').hidden = true
    return
  }
  $('title').textContent = track.title || 'Unknown track'
  $('artist').textContent = track.artist || ''
  const heard = heardNow()
  $('clock').textContent = heard == null ? '–:––' : fmt(heard)
  const hit = heard != null && !anchor.paused && regions().some(([a, b]) => heard >= a && heard <= b)
  $('muting').hidden = !hit
  const src = { element: 'player (exact)', clock: 'on-screen clock (rough)', none: 'not found' }[track.source]
  $('diag').textContent = `position from: ${src} · player ${track.elPos == null ? '–' : track.elPos.toFixed(2)} · clock ${track.uiSecs ?? '–'} · ${track.paused ? 'paused' : 'playing'}`
  for (const li of $('cues').children) {
    const c = cues()[li.dataset.i]
    li.classList.toggle('live', !!c && heard != null && heard >= c.start && heard <= c.end)
  }
}

// ---- start ----

;(async () => {
  const stored = await chrome.storage.local.get(['masks', 'settings'])
  masks = stored.masks || {}
  settings = { ...DEFAULTS, ...stored.settings }
  showSettings()
  renderCues()
  if (!tabId || !streamId) return fail('Open this from the toolbar icon while the player tab is in front.')
  try {
    await startAudio()
  } catch {
    return fail('Could not pick up the tab’s sound. Close this window and click the toolbar icon on the player tab again.')
  }
  connect()
  setInterval(schedule, 250)
  setInterval(paint, 100)
})()
