// Word list + matching. "strong" is always censored; "mild" only at the school-safe level.

const STRONG = [
  'fuck', 'fuckin', 'fucking', 'fucked', 'fucker', 'fuckers', 'fucks',
  'motherfuck', 'motherfucker', 'motherfucking', 'motherfuckers', 'mfer',
  'shit', 'shitting', 'shits', 'shitty', 'bullshit',
  'bitch', 'bitches', 'bitching', 'bitchin',
  'asshole', 'assholes', 'dumbass', 'jackass',
  'dick', 'dicks', 'cock', 'cocks', 'pussy', 'pussies',
  'nigga', 'niggas', 'nigger', 'niggers',
  'faggot', 'faggots', 'fag',
  'cunt', 'cunts', 'whore', 'whores', 'hoe', 'hoes', 'slut', 'sluts',
  'goddamn', 'goddammit', 'goddamned', 'wtf',
]

const MILD = [
  'ass', 'asses', 'badass', 'damn', 'dammit', 'damned',
  'bastard', 'bastards', 'piss', 'pissed', 'hell', 'crap',
]

// Any word containing one of these is a hit, whatever the ending.
const STEMS = ['fuck', 'motherf', 'shit', 'bitch', 'nigg', 'faggot']

const strongSet = new Set(STRONG)
const mildSet = new Set(MILD)

export function cleanWord(raw) {
  return raw.toLowerCase().replace(/[^a-z*]/g, '')
}

export function parseExtra(text) {
  return new Set((text || '').split(/[\s,]+/).map(cleanWord).filter(Boolean))
}

export function isExplicit(raw, { level = 'all', extraWords = '' } = {}) {
  const w = cleanWord(raw)
  if (!w) return false
  // Speech models sometimes write a swear as f*** — treat any starred word as a hit.
  if (w.includes('*')) return /[a-z]/.test(w)
  if (strongSet.has(w)) return true
  if (STEMS.some(s => w.includes(s))) return true
  if (level === 'all' && mildSet.has(w)) return true
  return parseExtra(extraWords).has(w)
}
