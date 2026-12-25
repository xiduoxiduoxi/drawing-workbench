export interface Character {
  name: string
  en: string
  cp: string
  cpen: string
  tr: string
  tg: string[]
}

interface LegacyCharacter {
  name: string
  zh?: string
  game?: string
  gameTag?: string
  tag?: string
  auto?: readonly { en: string }[]
}

interface PackedCharacters {
  cp?: readonly (readonly [string, string])[]
  tg?: readonly string[]
  c?: readonly (readonly [string, number, string, readonly number[], string?])[]
}

interface SearchTag {
  en: string
  zh?: string
  cat?: string
  nsfw?: number | boolean
}

export const KEEP_UNDERSCORE = /^(?:score_\d+(?:_up)?|year_?\d{4})$/i

export function normTag(s: unknown) {
  const t = String(s || '').trim()
  return KEEP_UNDERSCORE.test(t) ? t : t.replace(/_/g, ' ')
}

export function splitTags(str: unknown) {
  return String(str || '')
    .split(/[,，\n]/).map(s => normTag(s)).filter(Boolean)
}

export function uniqKey(t: unknown) { return String(t).toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim() }

export function uniqJoin(list: readonly string[]) {
  const seen = new Set<string>(), out: string[] = []
  list.forEach(x => {
    const k = uniqKey(x)
    if (!k || seen.has(k)) return
    seen.add(k)
    out.push(String(x).trim())
  })
  return out
}

function isLegacy(raw: PackedCharacters | readonly LegacyCharacter[]): raw is readonly LegacyCharacter[] {
  return Array.isArray(raw)
}

export function inflateChars(raw: PackedCharacters | readonly LegacyCharacter[] | null): Character[] {
  if (!raw) return []
  if (isLegacy(raw)) {                 /* 兼容旧版对象数组（507 角色那套） */
    return raw.map(c => ({
      name: c.zh || c.name, en: c.name, cp: c.game || '', cpen: c.gameTag || '',
      tr: c.tag || '', tg: (c.auto || []).map(a => (a && a.en) || '').filter(Boolean),
    }))
  }
  const cp = raw.cp || [], tg = raw.tg || []
  return (raw.c || []).map(r => {
    const cz = cp[r[1]] || ['', '']
    return {
      name: r[4] || r[0],
      en: r[0],
      cp: cz[0] || cz[1] || '',
      cpen: cz[1] || '',
      tr: r[2] || r[0],
      tg: (r[3] || []).map(i => tg[i]).filter(Boolean),
    }
  })
}

export const CHAR_WEAR = new RegExp('\\b(' + [
  /* 上下装 */
  'shirts?', 'blouses?', 't-?shirts?', 'tank tops?', 'crop tops?', 'camisoles?', 'sweaters?', 'hoodies?',
  'cardigans?', 'vests?', 'jackets?', 'coats?', 'suits?', 'blazer', 'tailcoat', 'robes?', 'tunic', 'cloaks?', 'capes?',
  'dress(es)?', 'skirts?', 'shorts', 'pants', 'jeans', 'leggings?', 'overalls?', 'apron', 'kimono', 'yukata', 'hanfu',
  'uniform', 'serafuku', 'outfits?', 'armor', 'armour', 'pauldrons?', 'gauntlets?', 'bracers?', 'breastplate',
  /* 内衣 / 泳装 */
  'bra', 'panties', 'underwear', 'lingerie', 'leotard', 'bodysuit', 'bikini', 'swimsuit', 'garter belt', 'suspenders?',
  /* 手脚 / 腿 */
  'sleeves?', 'gloves?', 'elbow gloves', 'boots?', 'shoes?', 'heels?', 'sandals?', 'sneakers?', 'loafers?', 'geta', 'clogs',
  'pantyhose', 'thigh ?highs?', 'kneehighs', 'stockings?', 'socks?', 'tabi',
  /* 头部 / 配饰 */
  'glasses', 'goggles', 'hats?', 'caps?', 'beret', 'hoods?', 'headwear', 'helmets?', 'masks?', 'tiara', 'crown',
  'scarfs?', 'scarves', 'ascot', 'cravat', 'neck ?ties?', 'collar', 'ribbons?', 'bows?', 'longbow',
  'belts?', 'straps?', 'necklaces?', 'earrings?', 'bracelets?', 'rings?', 'watches', 'earmuffs',
  'hair ?bands?', 'hairpins?', 'hair ?clips?', 'hair ?flowers?', 'ornaments?',
  /* 道具 / 武器 */
  'wings?', 'weapons?', 'swords?', 'katana', 'staffs?', 'staves', 'spears?', 'polearms?', 'lances?', 'halberds?',
  'axes?', 'daggers?', 'guns?', 'shields?', 'wands?', 'books?', 'umbrellas?', 'bags?', 'backpacks?',
  'eyepatch', 'bandages?', 'headphones', 'choker', 'veil', 'cigarette'
].join('|') + ')\\b', 'i')

export const CHAR_GENERIC = /^(?:1girl|1boy|2girls|multiple girls|multiple boys|solo|chibi|virtual youtuber|original)$/i

export function charBodyTags(c: Pick<Character, 'tg'>, must?: readonly string[], cap?: number, keepAll = false) {
  const pool = keepAll ? c.tg : c.tg.filter(t => !CHAR_WEAR.test(t) && !CHAR_GENERIC.test(t))
  const n = cap || 12
  if (!must || !must.length) return pool.slice(0, n)
  const hit: string[] = [], rest: string[] = []
  pool.forEach(t => (must.indexOf(uniqKey(t)) >= 0 ? hit : rest).push(t))
  return hit.concat(rest).slice(0, Math.max(n, hit.length))
}

function scoreTag(t: SearchTag, q: string) {
  if (!q) return 1
  const en = t.en, zh = t.zh || ''
  let s = 0
  if (en === q) s = 200; else if (en.startsWith(q)) s = 120; else if (en.indexOf(q) >= 0) s = 80
  if (zh) {
    if (zh === q) s = Math.max(s, 190)
    else if (zh.indexOf(q) >= 0) s = Math.max(s, 110)
  }
  if (!s) {
    q.split(/\s+/).filter(Boolean).forEach(p => { if (p.length >= 2 && en.indexOf(p) >= 0) s += 12 })
  }
  return s
}

export function searchTags<T extends SearchTag>(tags: readonly T[], q: string, cat?: string, limit?: number, allowNsfw = false) {
  const Q = uniqKey(q || '')
  const out: [number, T][] = []
  for (const t of tags) {
    if (cat && t.cat !== cat) continue
    if (!allowNsfw && t.nsfw) continue
    const s = scoreTag(t, Q)
    if (s > 0) out.push([s, t])
  }
  out.sort((a, b) => b[0] - a[0] || a[1].en.length - b[1].en.length)
  return out.slice(0, limit || 60).map(x => x[1])
}

export function searchChars<T extends LegacyCharacter>(chars: readonly T[], q: string, limit?: number) {
  const Q = uniqKey(q || '')
  if (!Q) return []
  return chars.filter(c => {
    const hay = (c.name + ' ' + c.tag + ' ' + c.zh + ' ' + c.game).toLowerCase()
    return hay.indexOf(Q) >= 0 || Q.split(/\s+/).some(p => p.length > 1 && hay.indexOf(p) >= 0)
  }).slice(0, limit || 20)
}
