import { useEffect, useMemo, useRef, useState } from 'react'
import Waveform from './Waveform'
import { MODES, audioBufferToWav, computePeaks, downloadBlob, fmtFine, player, usePlayer, usePosition } from '../lib/engine'
import { STATUS, uid } from '../lib/store'
import { cleanWord } from '../lib/words'

const NUDGE = 0.05

export default function Editor({ song, settings, setSettings, patchSong, onDraft, job, onBack }) {
  const p = usePlayer()
  const pos = usePosition(80)
  const [pps, setPps] = useState(80)
  const [sel, setSel] = useState(null)
  const [peaks, setPeaks] = useState(null)
  const [marking, setMarking] = useState(false)
  const markStart = useRef(null)
  const keys = useRef({})
  const opts = useMemo(() => ({ mode: settings.mode, padMs: settings.padMs }), [settings.mode, settings.padMs])
  const duration = p.duration || song.duration
  const busy = !!job && !job.error

  // Load this song into the player; hand the player back when leaving.
  useEffect(() => {
    let dead = false
    player.owner = 'edit'
    player.open(song, opts).then(ok => { if (ok && !dead) setPeaks(computePeaks(player.original)) })
    return () => { dead = true; player.close() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id])

  // Re-render the censored copy shortly after any cue or style change.
  useEffect(() => {
    const t = setTimeout(() => player.update(song.id, song.cues, opts), 100)
    return () => clearTimeout(t)
  }, [song.id, song.cues, opts])

  const setCues = cues => patchSong(song.id, {
    cues: [...cues].sort((a, b) => a.start - b.start),
    status: song.status === 'unchecked' ? 'draft' : song.status,
  })

  const addCue = (start, end, word = '') => {
    const s = Math.max(0, start)
    const cue = { id: uid(), start: s, end: Math.min(duration, Math.max(end, s + 0.05)), word, source: 'manual' }
    setCues([...song.cues, cue])
    setSel(cue.id)
  }

  // Any hand edit makes the cue "manual", so a later auto-draft will not replace it.
  const changeCue = (id, patch) => setCues(song.cues.map(c => {
    if (c.id !== id) return c
    const n = { ...c, ...patch, source: 'manual' }
    n.start = Math.max(0, Math.min(n.start, duration - 0.05))
    n.end = Math.min(duration, Math.max(n.end, n.start + 0.05))
    return n
  }))

  const removeCue = id => setCues(song.cues.filter(c => c.id !== id))

  // Hold-to-mark: press when the word starts, release when it ends. A quick tap works too.
  // The start is pulled back to allow for reaction time.
  const beginMark = () => {
    if (markStart.current != null) return
    markStart.current = player.position()
    setMarking(true)
  }
  const endMark = () => {
    const down = markStart.current
    if (down == null) return
    markStart.current = null
    setMarking(false)
    const start = down - 0.3
    addCue(start, Math.max(player.position() - 0.1, start + 0.45))
  }

  useEffect(() => { keys.current = { beginMark, endMark } })

  useEffect(() => {
    const typing = e => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)
    const down = e => {
      if (typing(e)) return
      if (e.code === 'Space') { e.preventDefault(); player.toggle() }
      else if (e.code === 'ArrowLeft') player.seek(player.position() - 2)
      else if (e.code === 'ArrowRight') player.seek(player.position() + 2)
      else if (e.code === 'KeyM' && !e.repeat) keys.current.beginMark()
    }
    const up = e => { if (e.code === 'KeyM') keys.current.endMark() }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up) }
  }, [])

  const covering = w => {
    // long (stretched) words are censored at their ends, so test near the start instead
    const at = w.e - w.s > 1.5 ? w.s + 0.3 : (w.s + w.e) / 2
    return song.cues.find(c => at >= c.start && at <= c.end)
  }
  const toggleWord = w => {
    const cue = covering(w)
    if (cue) removeCue(cue.id)
    else addCue(w.s - 0.08, w.e + 0.12, cleanWord(w.w))
  }

  const exportWav = () => {
    if (player.censored) downloadBlob(audioBufferToWav(player.censored), `${song.title} (clean).wav`)
  }

  return (
    <div className="editor">
      <div className="editor-head">
        <button className="btn btn-quiet" onClick={onBack}>← Playlist</button>
        <h2 className="editor-title">{song.title}</h2>
        <span className={STATUS[song.status].cls}>{STATUS[song.status].label}</span>
        <div className="spacer" />
        <button className="btn" disabled={busy} onClick={() => onDraft(song.id)}>{song.words ? 'Re-run auto-draft' : 'Auto-draft'}</button>
        <button className="btn" disabled={!p.duration || p.loading} onClick={exportWav}>Export clean WAV</button>
        {song.status === 'ready'
          ? <button className="btn" onClick={() => patchSong(song.id, { status: 'draft' })}>Back to draft</button>
          : <button className="btn btn-ok" onClick={() => patchSong(song.id, { status: 'ready' })}>Mark ready ✓</button>}
      </div>

      {job && <p className={job.error ? 'note note-err' : 'note'}>{job.error ? `Auto-draft failed: ${job.error}` : job.text}</p>}
      {p.error && <p className="note note-err">{p.error}</p>}

      <Waveform
        peaks={peaks} duration={duration} pps={pps} cues={song.cues} sel={sel}
        onSelect={setSel} onSeek={t => player.seek(t)} onCueChange={changeCue}
      />

      <div className="transport">
        <button className="btn btn-primary btn-play" disabled={p.loading} onClick={() => player.toggle()}>
          {p.loading ? 'Loading…' : p.playing ? 'Pause' : 'Play'}
        </button>
        <span className="clock">{fmtFine(pos)} / {fmtFine(duration)}</span>
        <div className="seg" role="group" aria-label="What you hear">
          <button className={p.useCensored ? 'on' : ''} onClick={() => player.setUseCensored(true)}>Censored</button>
          <button className={!p.useCensored ? 'on' : ''} onClick={() => player.setUseCensored(false)}>Original</button>
        </div>
        <button
          className={marking ? 'btn btn-danger marking' : 'btn btn-danger'}
          onPointerDown={beginMark} onPointerUp={endMark} onPointerLeave={endMark}
        >
          {marking ? 'Marking…' : 'Hold to mark (M)'}
        </button>
        <div className="spacer" />
        <label className="inline">
          Style
          <select value={settings.mode} onChange={e => setSettings({ mode: e.target.value })}>
            {MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        <label className="inline">
          Zoom
          <input type="range" min="15" max="400" value={pps} onChange={e => setPps(Number(e.target.value))} />
        </label>
      </div>
      <p className="hint">Space plays and pauses · ← → skip 2 seconds · hold M while the word plays · drag the edges of a red block to fine-tune.</p>

      <div className="editor-cols">
        <section className="panel">
          <h3>Cues ({song.cues.length})</h3>
          {song.cues.length === 0 && <p className="muted">Nothing marked yet. Run Auto-draft, or play the song and hold M on each word.</p>}
          <ul className="cues">
            {song.cues.map(c => (
              <li key={c.id} className={sel === c.id ? 'cue-row on' : 'cue-row'} onClick={() => setSel(c.id)}>
                <button className="icon" title="Hear this cue" onClick={() => player.playRange(c.start - 1.5, c.end + 1)}>▶</button>
                <div className="nudge">
                  <button className="icon" title="Start earlier" onClick={() => changeCue(c.id, { start: c.start - NUDGE })}>‹</button>
                  <span className="mono">{fmtFine(c.start)}</span>
                  <button className="icon" title="Start later" onClick={() => changeCue(c.id, { start: Math.min(c.start + NUDGE, c.end - 0.05) })}>›</button>
                </div>
                <div className="nudge">
                  <button className="icon" title="End earlier" onClick={() => changeCue(c.id, { end: Math.max(c.end - NUDGE, c.start + 0.05) })}>‹</button>
                  <span className="mono">{fmtFine(c.end)}</span>
                  <button className="icon" title="End later" onClick={() => changeCue(c.id, { end: c.end + NUDGE })}>›</button>
                </div>
                <input className="cue-input" value={c.word} placeholder="word" aria-label="Word" onChange={e => changeCue(c.id, { word: e.target.value })} />
                <select value={c.mode || ''} aria-label="Style for this cue" onChange={e => changeCue(c.id, { mode: e.target.value || undefined })}>
                  <option value="">Default style</option>
                  {MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
                {c.source === 'auto' && <span className="chip">auto</span>}
                <button className="icon" title="Delete cue" onClick={e => { e.stopPropagation(); removeCue(c.id) }}>✕</button>
              </li>
            ))}
          </ul>
        </section>

        <section className="panel">
          <h3>What auto-draft heard</h3>
          {!song.words && <p className="muted">Run Auto-draft to get a transcript here. It runs on this computer; the song is not uploaded.</p>}
          {song.words && (
            <>
              <p className="muted">Click a word to jump to it. Double-click to censor or un-censor it.</p>
              <p className="transcript">
                {song.words.map((w, i) => (
                  <span
                    key={i} className={covering(w) ? 'word hit' : 'word'}
                    onClick={() => player.seek(Math.max(0, w.s - 0.5))} onDoubleClick={() => toggleWord(w)}
                  >{w.w} </span>
                ))}
              </p>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
