import { useCallback, useEffect, useMemo, useRef } from 'react'
import { StyleSettings } from './Library'
import { fmt, loadBuffer, player, usePlayer, usePosition } from '../lib/engine'

// Stays mounted while other tabs are open so the music keeps playing and auto-advances.
export default function GameDay({ songs, settings, setSettings, active, onLibrary }) {
  const p = usePlayer()
  const pos = usePosition(200)
  const queue = useMemo(() => songs.filter(s => !settings.readyOnly || s.status === 'ready'), [songs, settings.readyOnly])
  const opts = useMemo(() => ({ mode: settings.mode, padMs: settings.padMs }), [settings.mode, settings.padMs])
  const mine = player.owner === 'game'
  const idx = mine ? queue.findIndex(s => s.id === p.songId) : -1
  const current = idx >= 0 ? queue[idx] : null
  const latest = useRef({ queue, opts })

  useEffect(() => { latest.current = { queue, opts } })

  const start = useCallback(async song => {
    player.owner = 'game'
    const ok = await player.open(song, latest.current.opts)
    if (!ok) return
    player.play()
    const q = latest.current.queue
    const next = q[q.findIndex(s => s.id === song.id) + 1]
    if (next) loadBuffer(next.id).catch(() => {})
  }, [])

  const step = useCallback(dir => {
    const q = latest.current.queue
    const i = q.findIndex(s => s.id === player.getState().songId)
    if (dir < 0 && player.position() > 3) return player.seek(0)
    const next = q[i + dir]
    if (next) start(next)
  }, [start])

  useEffect(() => {
    player.onEnded = () => { if (player.owner === 'game') step(1) }
    return () => { player.onEnded = null }
  }, [step])

  // Style changed, or the current song's map was edited: swap the censored copy in.
  const cues = current?.cues
  useEffect(() => {
    if (player.owner === 'game' && cues) player.update(player.getState().songId, cues, opts)
  }, [cues, opts])

  const playPause = useCallback(() => {
    if (player.owner === 'game' && player.getState().songId) player.toggle()
    else if (latest.current.queue[0]) start(latest.current.queue[0])
  }, [start])

  useEffect(() => {
    if (!active) return
    const down = e => {
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return
      if (e.code === 'Space') { e.preventDefault(); playPause() }
      else if (e.code === 'KeyM') player.setKilled(!player.getState().killed)
      else if (e.code === 'KeyN') step(1)
    }
    window.addEventListener('keydown', down)
    return () => window.removeEventListener('keydown', down)
  }, [active, playPause, step])

  // Keep the laptop awake while music is playing.
  useEffect(() => {
    if (!p.playing || !navigator.wakeLock) return
    let lock
    navigator.wakeLock.request('screen').then(l => { lock = l }).catch(() => {})
    return () => { lock?.release().catch(() => {}) }
  }, [p.playing])

  if (!active) return null

  const skipped = songs.length - queue.length
  const duration = mine ? p.duration : 0
  const shown = mine ? pos : 0

  return (
    <div className="gameday">
      <section className={p.killed ? 'deck killed' : 'deck'}>
        <div className="deck-label">{current ? (p.loading ? 'Loading' : p.playing ? 'Now playing' : 'Paused') : 'Ready'}</div>
        <div className="deck-title">{current ? current.title : queue.length ? 'Press play to start the warmup' : 'No songs are ready yet'}</div>

        <div
          className="bar"
          onPointerDown={e => {
            if (!duration) return
            const r = e.currentTarget.getBoundingClientRect()
            player.seek((e.clientX - r.left) / r.width * duration)
          }}
        >
          <div className="bar-fill" style={{ width: duration ? `${Math.min(100, shown / duration * 100)}%` : 0 }} />
          {current && duration > 0 && current.cues.map(c => (
            <span key={c.id} className="bar-cue" style={{ left: `${c.start / duration * 100}%` }} />
          ))}
        </div>
        <div className="bar-times">
          <span>{fmt(shown)}</span>
          <span>{current ? `${current.cues.length} censored spot${current.cues.length === 1 ? '' : 's'}` : ''}</span>
          <span>{fmt(duration)}</span>
        </div>

        <div className="deck-controls">
          <button className="btn btn-big" disabled={!current} onClick={() => step(-1)}>⏮ Back</button>
          <button className="btn btn-primary btn-big btn-wide" disabled={!queue.length || p.loading} onClick={playPause}>
            {mine && p.playing ? 'Pause' : 'Play'}
          </button>
          <button className="btn btn-big" disabled={idx < 0 || idx >= queue.length - 1} onClick={() => step(1)}>Next ⏭</button>
          <button className="btn btn-big" disabled={!mine || !p.playing || p.fading} onClick={() => player.fadeOut(3)}>
            {p.fading ? 'Fading…' : 'Fade out'}
          </button>
        </div>

        <button className={p.killed ? 'kill on' : 'kill'} onClick={() => player.setKilled(!p.killed)}>
          {p.killed ? 'SOUND IS OFF — tap to bring it back' : 'KILL SOUND'}
          <span>M key</span>
        </button>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Up next</h2>
          <label className="check">
            <input type="checkbox" checked={settings.readyOnly} onChange={e => setSettings({ readyOnly: e.target.checked })} />
            Only play songs marked Ready
          </label>
        </div>
        {!settings.readyOnly && <p className="note note-err">Songs that have not been reviewed may play uncensored.</p>}
        {queue.length === 0 ? (
          <p className="muted">Review a song and mark it Ready, and it will show up here. <button className="link" onClick={onLibrary}>Open the playlist</button></p>
        ) : (
          <ol className="queue">
            {queue.map((s, i) => (
              <li key={s.id} className={i === idx ? 'queue-item on' : 'queue-item'} onClick={() => start(s)}>
                <span className="queue-n">{i + 1}</span>
                <span className="queue-title">{s.title}</span>
                {s.status !== 'ready' && <span className="chip chip-warn">not reviewed</span>}
                <span className="muted">{fmt(s.duration)}</span>
              </li>
            ))}
          </ol>
        )}
        {settings.readyOnly && skipped > 0 && <p className="muted">{skipped} song{skipped === 1 ? ' is' : 's are'} left out until reviewed.</p>}
      </section>

      <section className="panel">
        <h2>Censor style</h2>
        <StyleSettings settings={settings} setSettings={setSettings} />
      </section>
    </div>
  )
}
