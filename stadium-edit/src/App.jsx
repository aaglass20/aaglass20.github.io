import { useCallback, useEffect, useRef, useState } from 'react'
import Library from './components/Library'
import Editor from './components/Editor'
import GameDay from './components/GameDay'
import { addSong, deleteSong, listSongs, loadSettings, putSong, saveSettings, uid } from './lib/store'
import { forgetBuffer } from './lib/engine'
import { cuesFromWords, foldPasses, mergeDraft, transcribeSong } from './lib/autodraft'

const isAudio = f => f.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|ogg|flac|aiff?)$/i.test(f.name)

function probeDuration(file) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file)
    const el = new Audio()
    const finish = d => { URL.revokeObjectURL(url); resolve(Number.isFinite(d) ? d : 0) }
    el.onloadedmetadata = () => finish(el.duration)
    el.onerror = () => finish(0)
    el.src = url
  })
}

export default function App() {
  const [songs, setSongs] = useState(null)
  const [settings, setSettingsState] = useState(loadSettings)
  const [tab, setTab] = useState('library')
  const [editId, setEditId] = useState(null)
  const [jobs, setJobs] = useState({})
  const songsRef = useRef([])
  const settingsRef = useRef(settings)
  const chain = useRef(Promise.resolve())

  const commit = useCallback(list => { songsRef.current = list; setSongs(list) }, [])

  useEffect(() => {
    listSongs().then(commit)
    navigator.storage?.persist?.()
  }, [commit])

  const setSettings = useCallback(patch => {
    const next = { ...settingsRef.current, ...patch }
    settingsRef.current = next
    setSettingsState(next)
    saveSettings(next)
  }, [])

  const patchSong = useCallback((id, patch) => {
    const cur = songsRef.current.find(s => s.id === id)
    if (!cur) return
    const next = { ...cur, ...patch }
    commit(songsRef.current.map(s => (s.id === id ? next : s)))
    putSong(next)
  }, [commit])

  const addFiles = useCallback(async files => {
    for (const file of [...files].filter(isAudio)) {
      const order = songsRef.current.reduce((m, s) => Math.max(m, s.order), 0) + 1
      const song = {
        id: uid(),
        title: file.name.replace(/\.[^.]+$/, ''),
        fileName: file.name,
        duration: await probeDuration(file),
        cues: [],
        words: null,
        status: 'unchecked', // unchecked -> draft -> ready
        order,
      }
      await addSong(song, file)
      commit([...songsRef.current, song])
    }
  }, [commit])

  const removeSong = useCallback(id => {
    commit(songsRef.current.filter(s => s.id !== id))
    forgetBuffer(id)
    deleteSong(id)
  }, [commit])

  const moveSong = useCallback((id, dir) => {
    const list = [...songsRef.current]
    const i = list.findIndex(s => s.id === id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= list.length) return
    const a = { ...list[i], order: list[j].order }
    const b = { ...list[j], order: list[i].order }
    list[i] = b
    list[j] = a
    commit(list)
    putSong(a)
    putSong(b)
  }, [commit])

  // Auto-drafts run one at a time; the speech model is heavy.
  const draft = useCallback(id => {
    setJobs(j => ({ ...j, [id]: { text: 'Waiting…' } }))
    chain.current = chain.current.then(async () => {
      try {
        const raw = await transcribeSong(id, settingsRef.current.model, text => setJobs(j => ({ ...j, [id]: { text } })))
        const song = songsRef.current.find(s => s.id === id)
        // Cues come from every pass, not just the folded transcript, so a word that only
        // one pass caught still gets censored.
        if (song) patchSong(id, { words: foldPasses(raw, settingsRef.current), cues: mergeDraft(song.cues, cuesFromWords(raw, settingsRef.current)), status: 'draft' })
        setJobs(j => { const n = { ...j }; delete n[id]; return n })
      } catch (err) {
        setJobs(j => ({ ...j, [id]: { error: err.message || 'Auto-draft failed.' } }))
      }
    })
  }, [patchSong])

  useEffect(() => {
    if (import.meta.env.DEV) window.__stadiumEdit = { addFiles }
  }, [addFiles])

  const editing = tab === 'edit' && songs?.find(s => s.id === editId)
  const go = t => { setTab(t); if (t !== 'edit') setEditId(null) }

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="brand-mark">SE</span>
          <div>
            <div className="brand-name">Stadium Edit</div>
            <div className="brand-tag">Clean warmup music for the PA</div>
          </div>
        </div>
        <nav className="tabs">
          <button className={tab !== 'gameday' ? 'tab on' : 'tab'} onClick={() => go('library')}>Playlist</button>
          <button className={tab === 'gameday' ? 'tab on' : 'tab'} onClick={() => go('gameday')}>Game Day</button>
        </nav>
      </header>

      <main className="main">
        {songs === null ? <p className="muted">Loading…</p> : (
          <>
            {tab === 'library' && (
              <Library
                songs={songs} settings={settings} setSettings={setSettings} jobs={jobs}
                addFiles={addFiles} removeSong={removeSong} moveSong={moveSong} patchSong={patchSong}
                onDraft={draft} onEdit={id => { setEditId(id); setTab('edit') }} onGameDay={() => go('gameday')}
              />
            )}
            {editing && (
              <Editor
                key={editing.id} song={editing} settings={settings} setSettings={setSettings}
                patchSong={patchSong} onDraft={draft} job={jobs[editing.id]} onBack={() => go('library')}
              />
            )}
            <GameDay songs={songs} settings={settings} setSettings={setSettings} active={tab === 'gameday'} onLibrary={() => go('library')} />
          </>
        )}
      </main>
    </div>
  )
}
