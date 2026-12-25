interface Bilingual {
  en: string
  zh: string
}

export interface Category {
  id: string
  name: string
  icon: string
  group: string
  nsfw: boolean
}

export interface Tag extends Bilingual {
  cat: string
  group: string
  cats?: string[]
  nsfw: 0 | 1
}

export interface Template {
  id: string
  family: string
  name: string
  cat: string
  tags: string[]
  raw: string
  src: string
}

export interface StylePreset {
  name: string
  desc: string
  tags: Bilingual[]
}

interface CatalogMetadata {
  v: number
  src: string
  ts: string
}

export interface CharacterCatalog extends CatalogMetadata {
  total: number
  cp: [zh: string, en: string][]
  tg: string[]
  c: [name: string, copyrightIndex: number, trigger: string, tagIndices: number[], zh?: string][]
}

interface LegacyCharacter {
  name: string
  zh?: string
  game?: string
  gameTag?: string
  tag?: string
  auto?: Bilingual[]
}

interface GroupedCatalog<Row, Index> extends CatalogMetadata {
  order: string[]
  g: Record<string, Row[]>
  x: Record<string, Index>
}

type MossCharacter = [
  name: string, hair: string, eyes: string, outfit: string, body: string, chest: string,
  tags: [string[], string[], string[]],
]

export interface MossCatalog extends GroupedCatalog<
  [zh: string, en: string, nsfw: number], [zh: string, group: number]
> {
  c: Record<string, MossCharacter>
}

export interface PositionCatalog extends GroupedCatalog<
  [en: string, zh: string, tags: string, level: number], [zh: string, group: string]
> {
  n: number
}

export interface CatalogGlobals {
  WB_CATS?: readonly Category[]
  WB_TAGS?: readonly Tag[]
  WB_TEMPLATES?: readonly Template[]
  WB_PRESETS?: readonly StylePreset[]
  WB_CHARACTERS?: CharacterCatalog | readonly LegacyCharacter[]
  WB_MOSSLIB?: MossCatalog
  WB_POSITIONS?: PositionCatalog
  FILL_LIB?: { system: string; user: string }
  WB_LOCAL_FILL?: string
}

declare global {
  interface Window extends CatalogGlobals {}
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function rows<T>(value: readonly T[] | undefined): readonly T[] {
  if (!Array.isArray(value) || value.some(row => !isObject(row))) return []
  return value
}

function characters(value: CatalogGlobals['WB_CHARACTERS']) {
  if (Array.isArray(value)) return rows<LegacyCharacter>(value)
  if (!value || typeof value !== 'object' || !('cp' in value)) return null
  return Array.isArray(value.cp) && Array.isArray(value.tg) && Array.isArray(value.c) ? value : null
}

function grouped(value: unknown) {
  return isObject(value) && Array.isArray(value.order) && isObject(value.g) && isObject(value.x)
}

// Read on demand. Keep the generated dictionaries compressed and owned by the classic scripts.
export function readGlobals(source: CatalogGlobals = typeof window === 'undefined' ? {} : window) {
  const { WB_MOSSLIB: moss, WB_POSITIONS: positions, FILL_LIB: fill } = source
  return {
    cats: rows(source.WB_CATS),
    tags: rows(source.WB_TAGS),
    templates: rows(source.WB_TEMPLATES),
    presets: rows(source.WB_PRESETS),
    characters: characters(source.WB_CHARACTERS),
    mosslib: moss && grouped(moss) && isObject(moss.c) ? moss : null,
    positions: positions && grouped(positions) && typeof positions.n === 'number' ? positions : null,
    fill: typeof fill?.system === 'string' && typeof fill.user === 'string' ? fill : null,
    localFill: typeof source.WB_LOCAL_FILL === 'string' ? source.WB_LOCAL_FILL : undefined,
  }
}
