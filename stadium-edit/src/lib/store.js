// Songs live in IndexedDB so the playlist and its edit maps survive a reload.
// "songs" holds the small records (title, cues, status); "blobs" holds the audio files.

let dbPromise

function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const r = indexedDB.open('stadium-edit', 1)
    r.onupgradeneeded = () => {
      r.result.createObjectStore('songs', { keyPath: 'id' })
      r.result.createObjectStore('blobs')
    }
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
  return dbPromise
}

const req = r => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result)
  r.onerror = () => reject(r.error)
})

const done = t => new Promise((resolve, reject) => {
  t.oncomplete = () => resolve()
  t.onerror = () => reject(t.error)
  t.onabort = () => reject(t.error)
})

export const uid = () => crypto.randomUUID()

export async function listSongs() {
  const d = await db()
  const all = await req(d.transaction('songs').objectStore('songs').getAll())
  return all.sort((a, b) => a.order - b.order)
}

export async function addSong(song, blob) {
  const d = await db()
  const t = d.transaction(['songs', 'blobs'], 'readwrite')
  t.objectStore('songs').put(song)
  t.objectStore('blobs').put(blob, song.id)
  await done(t)
}

export async function putSong(song) {
  const d = await db()
  const t = d.transaction('songs', 'readwrite')
  t.objectStore('songs').put(song)
  await done(t)
}

export async function getBlob(id) {
  const d = await db()
  return req(d.transaction('blobs').objectStore('blobs').get(id))
}

export async function deleteSong(id) {
  const d = await db()
  const t = d.transaction(['songs', 'blobs'], 'readwrite')
  t.objectStore('songs').delete(id)
  t.objectStore('blobs').delete(id)
  await done(t)
}

export const STATUS = {
  unchecked: { label: 'Not checked', cls: 'chip' },
  draft: { label: 'Draft — review', cls: 'chip chip-warn' },
  ready: { label: 'Ready', cls: 'chip chip-ok' },
}

// ---- settings (localStorage) ----

export const DEFAULT_SETTINGS = {
  mode: 'mute',      // default censor style
  padMs: 60,         // extra cover on each side of every cue
  level: 'all',      // 'all' = strong + mild words, 'strong' = strong only
  extraWords: '',
  readyOnly: true,   // game day only plays songs marked Ready
  model: 'small',    // speech model for auto-draft: 'small' (standard) or 'base' (quick)
  v: 2,
}

export function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem('stadium-edit:settings') || '{}')
    // v2 made the larger speech model the default; don't carry the old default forward.
    if (saved.v !== 2) delete saved.model
    return { ...DEFAULT_SETTINGS, ...saved, v: 2 }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export function saveSettings(s) {
  try { localStorage.setItem('stadium-edit:settings', JSON.stringify(s)) } catch { /* private mode */ }
}
