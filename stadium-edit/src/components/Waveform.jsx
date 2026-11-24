import { useCallback, useEffect, useRef, useState } from 'react'
import { PEAKS_PER_SEC, player } from '../lib/engine'

// Scrolling waveform. The canvas stays pinned to the viewport and redraws the visible
// slice; cues and the playhead are plain elements inside a full-width track, so they
// scroll natively and can be dragged.
export default function Waveform({ peaks, duration, pps, cues, sel, onSelect, onSeek, onCueChange }) {
  const wrap = useRef(null)
  const canvas = useRef(null)
  const track = useRef(null)
  const head = useRef(null)
  const [drag, setDrag] = useState(null)

  const draw = useCallback(() => {
    const el = wrap.current, cv = canvas.current
    if (!el || !cv) return
    const w = el.clientWidth, h = el.clientHeight
    const dpr = window.devicePixelRatio || 1
    if (cv.width !== w * dpr || cv.height !== h * dpr) {
      cv.width = w * dpr
      cv.height = h * dpr
      cv.style.width = `${w}px`
    }
    const g = cv.getContext('2d')
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, w, h)
    const left = el.scrollLeft
    const css = getComputedStyle(el)

    // time ruler
    const every = pps >= 120 ? 1 : pps >= 40 ? 5 : 15
    g.fillStyle = css.getPropertyValue('--muted')
    g.font = '11px system-ui, sans-serif'
    for (let t = Math.floor(left / pps / every) * every; t * pps < left + w; t += every) {
      const x = t * pps - left
      g.globalAlpha = 0.35
      g.fillRect(x, 0, 1, h)
      g.globalAlpha = 1
      g.fillText(`${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`, x + 4, 12)
    }

    if (!peaks) return
    g.fillStyle = css.getPropertyValue('--wave')
    const mid = h / 2 + 6, amp = h / 2 - 14
    for (let x = 0; x < w; x++) {
      const i0 = Math.floor((left + x) / pps * PEAKS_PER_SEC)
      const i1 = Math.max(i0 + 1, Math.floor((left + x + 1) / pps * PEAKS_PER_SEC))
      if (i0 >= peaks.length) break
      let max = 0
      for (let i = i0; i < i1 && i < peaks.length; i++) if (peaks[i] > max) max = peaks[i]
      const y = Math.max(1, max * amp)
      g.fillRect(x, mid - y, 1, y * 2)
    }
  }, [peaks, pps])

  useEffect(() => {
    draw()
    const el = wrap.current
    el.addEventListener('scroll', draw, { passive: true })
    const ro = new ResizeObserver(draw)
    ro.observe(el)
    return () => { el.removeEventListener('scroll', draw); ro.disconnect() }
  }, [draw])

  // playhead + follow
  useEffect(() => {
    let raf
    const tick = () => {
      const el = wrap.current
      if (el && head.current) {
        const x = player.position() * pps
        head.current.style.transform = `translateX(${x}px)`
        if (player.getState().playing && (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 30)) {
          el.scrollLeft = x - el.clientWidth * 0.15
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [pps])

  const timeAt = e => (e.clientX - track.current.getBoundingClientRect().left) / pps

  const startDrag = (e, cue, edge) => {
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    onSelect(cue.id)
    setDrag({ id: cue.id, edge, start: cue.start, end: cue.end })
  }
  const moveDrag = e => {
    if (!drag) return
    const t = Math.max(0, Math.min(duration, timeAt(e)))
    setDrag(d => (d.edge === 'start' ? { ...d, start: Math.min(t, d.end - 0.05) } : { ...d, end: Math.max(t, d.start + 0.05) }))
  }
  const endDrag = () => {
    if (!drag) return
    onCueChange(drag.id, { start: drag.start, end: drag.end })
    setDrag(null)
  }

  return (
    <div className="wave" ref={wrap}>
      <canvas ref={canvas} className="wave-canvas" />
      <div
        ref={track} className="wave-track" style={{ width: Math.max(1, duration * pps) }}
        onPointerDown={e => { onSelect(null); onSeek(timeAt(e)) }}
      >
        {cues.map(c => {
          const v = drag?.id === c.id ? drag : c
          return (
            <div
              key={c.id} className={sel === c.id ? 'cue on' : 'cue'}
              style={{ left: v.start * pps, width: Math.max(3, (v.end - v.start) * pps) }}
              onPointerDown={e => { e.stopPropagation(); onSelect(c.id) }}
            >
              <span className="cue-edge cue-edge-l" onPointerDown={e => startDrag(e, c, 'start')} onPointerMove={moveDrag} onPointerUp={endDrag} />
              <span className="cue-edge cue-edge-r" onPointerDown={e => startDrag(e, c, 'end')} onPointerMove={moveDrag} onPointerUp={endDrag} />
              {c.word && <span className="cue-word">{c.word}</span>}
            </div>
          )
        })}
        <div ref={head} className="playhead" />
      </div>
    </div>
  )
}
