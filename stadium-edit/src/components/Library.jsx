import { useRef, useState } from 'react'
import { MODES, downloadBlob, fmt } from '../lib/engine'
import { STATUS } from '../lib/store'

export function StyleSettings({ settings, setSettings }) {
  return (
    <div className="modes">
      {MODES.map(m => (
        <button key={m.id} className={settings.mode === m.id ? 'mode on' : 'mode'} onClick={() => setSettings({ mode: m.id })}>
          <span className="mode-name">{m.label}</span>
          <span className="mode-desc">{m.desc}</span>
        </button>
      ))}
    </div>
  )
}

export default function Library({ songs, settings, setSettings, jobs, addFiles, removeSong, moveSong, patchSong, onDraft, onEdit, onGameDay }) {
  const fileRef = useRef(null)
  const mapRef = useRef(null)
  const [over, setOver] = useState(false)
  const [note, setNote] = useState('')

  const ready = songs.filter(s => s.status === 'ready').length
  const unchecked = songs.filter(s => s.status === 'unchecked' && !jobs[s.id])

  const exportMaps = () => {
    const maps = songs.map(({ title, fileName, duration, cues, status }) => ({ title, fileName, duration, cues, status }))
    downloadBlob(new Blob([JSON.stringify({ app: 'stadium-edit', version: 1, maps }, null, 2)], { type: 'application/json' }), 'stadium-edit-maps.json')
  }

  const importMaps = async file => {
    try {
      const data = JSON.parse(await file.text())
      let n = 0
      for (const m of data.maps || []) {
        const song = songs.find(s => s.fileName === m.fileName && Math.abs(s.duration - m.duration) < 1)
        if (!song || !Array.isArray(m.cues)) continue
        // Someone else's map still gets a listen before it is trusted.
        patchSong(song.id, { cues: m.cues, status: 'draft' })
        n++
      }
      setNote(n ? `Loaded edit maps for ${n} song${n === 1 ? '' : 's'}. They are marked Draft until you review them.` : 'No songs in this playlist matched that file.')
    } catch {
      setNote('That file is not a Stadium Edit map file.')
    }
  }

  return (
    <div
      className={over ? 'library drop-over' : 'library'}
      onDragOver={e => { e.preventDefault(); setOver(true) }}
      onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); addFiles(e.dataTransfer.files) }}
    >
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Playlist</h2>
            <p className="muted">
              {songs.length === 0 ? 'Add the songs you own. They stay on this computer.' : `${ready} of ${songs.length} ready for game day`}
            </p>
          </div>
          <div className="row">
            {unchecked.length > 1 && (
              <button className="btn" onClick={() => unchecked.forEach(s => onDraft(s.id))}>Auto-draft all</button>
            )}
            <button className="btn btn-primary" onClick={() => fileRef.current.click()}>Add songs</button>
            <input ref={fileRef} type="file" accept="audio/*" multiple hidden onChange={e => { addFiles(e.target.files); e.target.value = '' }} />
          </div>
        </div>

        {songs.length === 0 ? (
          <button className="dropzone" onClick={() => fileRef.current.click()}>
            <strong>Drop audio files here</strong>
            <span>MP3, M4A, WAV, FLAC — or click to browse</span>
          </button>
        ) : (
          <ul className="songs">
            {songs.map((s, i) => {
              const job = jobs[s.id]
              return (
                <li key={s.id} className="song">
                  <div className="song-order">
                    <button className="icon" disabled={i === 0} onClick={() => moveSong(s.id, -1)} aria-label="Move up">▲</button>
                    <button className="icon" disabled={i === songs.length - 1} onClick={() => moveSong(s.id, 1)} aria-label="Move down">▼</button>
                  </div>
                  <div className="song-main">
                    <div className="song-title">{s.title}</div>
                    <div className="song-meta">
                      <span>{fmt(s.duration)}</span>
                      <span>{s.cues.length} cue{s.cues.length === 1 ? '' : 's'}</span>
                      <span className={STATUS[s.status].cls}>{STATUS[s.status].label}</span>
                      {job && <span className={job.error ? 'job job-err' : 'job'}>{job.error || job.text}</span>}
                    </div>
                  </div>
                  <div className="row">
                    <button className="btn" disabled={!!job && !job.error} onClick={() => onDraft(s.id)}>Auto-draft</button>
                    <button className="btn btn-primary" onClick={() => onEdit(s.id)}>Review</button>
                    <button className="icon" onClick={() => { if (confirm(`Remove "${s.title}" from the playlist?`)) removeSong(s.id) }} aria-label="Remove">✕</button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        {songs.length > 0 && (
          <div className="panel-foot">
            <div className="row">
              <button className="btn btn-quiet" onClick={exportMaps}>Export edit maps</button>
              <button className="btn btn-quiet" onClick={() => mapRef.current.click()}>Import edit maps</button>
              <input ref={mapRef} type="file" accept="application/json,.json" hidden onChange={e => { if (e.target.files[0]) importMaps(e.target.files[0]); e.target.value = '' }} />
            </div>
            <button className="btn btn-primary" disabled={!ready} onClick={onGameDay}>Go to Game Day →</button>
          </div>
        )}
        {note && <p className="note">{note}</p>}
      </section>

      <section className="panel">
        <h2>Censor style</h2>
        <p className="muted">How a flagged word sounds. You can change it any time, even mid-song.</p>
        <StyleSettings settings={settings} setSettings={setSettings} />

        <div className="fields">
          <label className="field">
            <span>Words to catch</span>
            <select value={settings.level} onChange={e => setSettings({ level: e.target.value })}>
              <option value="all">School-safe — strong and mild (damn, hell, ass…)</option>
              <option value="strong">Strong language only</option>
            </select>
          </label>
          <label className="field">
            <span>Extra words (comma separated)</span>
            <input value={settings.extraWords} onChange={e => setSettings({ extraWords: e.target.value })} placeholder="e.g. drunk, weed" />
          </label>
          <label className="field">
            <span>Safety margin around each word: {settings.padMs} ms</span>
            <input type="range" min="0" max="250" step="10" value={settings.padMs} onChange={e => setSettings({ padMs: Number(e.target.value) })} />
          </label>
          <label className="field">
            <span>Auto-draft speech model</span>
            <select value={settings.model} onChange={e => setSettings({ model: e.target.value })}>
              <option value="small">Standard — catches more (about 600 MB download, once)</option>
              <option value="base">Quick — misses more (about 200 MB download, once)</option>
            </select>
          </label>
        </div>
      </section>

      <section className="panel how">
        <h2>How it works</h2>
        <ol>
          <li><strong>Add songs</strong> you own as files.</li>
          <li><strong>Auto-draft</strong> listens to each song and marks the words it catches.</li>
          <li><strong>Review</strong> — play it, fix what it missed, then mark the song Ready.</li>
          <li><strong>Game Day</strong> plays only Ready songs, already censored, with a kill-sound button.</li>
        </ol>
      </section>
    </div>
  )
}
