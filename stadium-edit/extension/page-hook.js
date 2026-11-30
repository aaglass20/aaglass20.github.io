// Runs inside the player page. Reports which track is playing and where it is, several
// times a second. It reads the position two ways so the control window can show which
// one is working:
//   1. the page's own media element (precise)
//   2. the clock the player draws on screen (whole seconds; timed from the moment it ticks)
// It never touches the audio.

(() => {
  if (window.__stadiumEditHook) return
  window.__stadiumEditHook = true

  const media = new Set()
  let last = null

  // The player may create its media element without adding it to the page, so catch it
  // when it is made or first played.
  const create = Document.prototype.createElement
  Document.prototype.createElement = function (name, ...rest) {
    const el = create.call(this, name, ...rest)
    if (typeof name === 'string' && /^(audio|video)$/i.test(name)) media.add(el)
    return el
  }
  const play = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function (...args) {
    media.add(this)
    return play.apply(this, args)
  }

  function activeElement() {
    for (const el of document.querySelectorAll('audio,video')) media.add(el)
    let best = null
    for (const el of media) {
      if (!el.paused && el.readyState > 1 && (!best || el.currentTime > 0)) best = el
    }
    if (best) last = best
    return best || last
  }

  const clock = text => {
    const parts = (text || '').trim().split(':').map(Number)
    return parts.length < 2 || parts.some(Number.isNaN) ? null : parts.reduce((a, b) => a * 60 + b, 0)
  }
  const text = sel => document.querySelector(sel)?.textContent

  // On-screen clock: remember the moment it last changed, and count on from there.
  let tick = null // { secs, at }
  function readClock() {
    const secs = clock(text('[data-testid="playback-position"]'))
    if (secs == null) { tick = null; return null }
    const now = performance.now()
    if (!tick || tick.secs !== secs) tick = { secs, at: now, fresh: !!tick }
    return secs
  }
  setInterval(readClock, 40)

  function state() {
    const el = activeElement()
    const uiSecs = readClock()
    const uiPlaying = document.querySelector('[data-testid="control-button-playpause"]')?.getAttribute('aria-label')
    const meta = navigator.mediaSession?.metadata
    const elPos = el && Number.isFinite(el.currentTime) ? el.currentTime : null

    let pos = null, source = 'none', paused = true
    // Trust the media element unless it disagrees with what the player shows.
    const elOk = elPos != null && (uiSecs == null || (elPos >= uiSecs - 1.5 && elPos <= uiSecs + 2.5))
    if (elOk) {
      pos = elPos
      source = 'element'
      paused = el.paused
    } else if (uiSecs != null) {
      const stale = performance.now() - tick.at
      paused = uiPlaying ? !/pause/i.test(uiPlaying) : stale > 1600
      pos = paused || !tick.fresh ? uiSecs : uiSecs + Math.min(stale, 1000) / 1000
      source = 'clock'
    }

    return {
      title: meta?.title || text('[data-testid="context-item-info-title"]') || '',
      artist: meta?.artist || text('[data-testid="context-item-info-subtitles"]') || '',
      duration: clock(text('[data-testid="playback-duration"]')) ?? (el && Number.isFinite(el.duration) ? el.duration : null),
      pos, paused, source,
      rate: el && source === 'element' ? el.playbackRate : 1,
      elPos, uiSecs,
      elements: media.size,
      at: Date.now(),
    }
  }

  const send = () => window.postMessage({ __stadiumEdit: state() }, location.origin)
  setInterval(send, 200)
  for (const type of ['play', 'pause', 'seeked', 'ratechange']) {
    document.addEventListener(type, send, true)
  }
})()
