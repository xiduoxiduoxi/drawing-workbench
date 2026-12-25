import { charBodyTags, splitTags, uniqJoin } from '../catalogs/tags'
import type { Character } from '../catalogs/tags'
import { MOSS_JSON_LABELS, mossJsonOf, mossLayoutParts, mossSyncBboxMeta } from '../moss/json'
import type { MossDocument, MossItem } from '../moss/json'

export const LAYOUT_SHAPES = { rect: '矩形', slant: '斜切', circle: '椭圆', bleed: '出血' }
export const LAYOUT_KINDS = { speech: '对白', quiet: '轻声', shout: '喊叫', thought: '心声', narration: '旁白', sfx: '拟声词', free: '裸字' }
export const LAYOUT_STYLES = { color: '彩色', mono: '黑白网点', line: '线稿' }
// 用可读的英文样式句往返编辑，不向 MOSS 写入额外字段或标签。
export const LAYOUT_LOOKS = {
  text: {
    plain: ['自定义', ''],
    title: ['海报标题', 'Large bold display lettering with a crisp outline and tight tracking.'],
    subtitle: ['电影字幕', 'Centered white subtitles with a thin black outline along the baseline.'],
    speech: ['漫画气泡', 'A white speech balloon with a black ink edge and centered dark lettering.'],
    hand: ['手写便签', 'Slanted handwritten lettering in dark ink on a pale yellow paper note.']
  },
  ui: {
    glass: ['毛玻璃卡片', 'A translucent frosted glass interface card with rounded corners and a fine white rim.'],
    chat: ['聊天消息', 'A teal chat message bubble with rounded corners, left-aligned white type and a short tail.'],
    hud: ['科幻 HUD', 'A floating sci-fi HUD with cyan corner brackets, luminous hairlines and a dark transparent surface.'],
    game: ['游戏对话框', 'A dark navy game dialogue panel with a double gold frame and ivory typography.']
  },
  inset: {
    detail: ['局部特写', 'A picture-in-picture close-up of a detail from the main scene inside a thin white frame.'],
    round: ['圆形放大', 'A circular magnified inset with a white rim showing a detail from the main scene.'],
    cutaway: ['独立小窗', 'A separate picture-in-picture scene with its own viewpoint inside a black rectangular border.']
  }
}

type Box = [number, number, number, number]
interface Size { w: number; h: number }
interface Cast {
  subject: string
  trigger: string
  name: string
  work: string
  features: string[]
}
interface Layer {
  type: string
  raw: MossItem
  box: Box | null
  look?: string
  cast?: Cast
  initial?: { caption?: string; text?: string; box?: number[]; look?: string; cast?: string }
}

export interface SingleLayout {
  doc: MossDocument
  layers: Layer[]
  prefix: string
  suffix: string
  initialSummary?: string
}

interface CastOptions {
  characters?: readonly Character[]
  charFilter?: boolean
  charFill?: 'trig' | 'full'
}

// Editor coordinates use a top-left origin. MOSS uses the canvas center and y first.
export const clamp01 = (n: number, a = 0, b = 1) => Math.max(a, Math.min(b, n))
export function xy([t, l, b, r]: readonly number[], { w, h }: Size): Box {
  return [l / w + .5, t / h + .5, r / w + .5, b / h + .5]
}

export function yx([l, t, r, b]: readonly number[], { w, h }: Size): Box {
  return [(t - .5) * h, (l - .5) * w, (b - .5) * h, (r - .5) * w].map(Math.round) as Box
}

export function pixels(box: readonly number[], { w, h }: Size) {
  return box.map((v, i) => Math.round(v * (i % 2 ? h : w)))
}

const looks: Record<string, Record<string, string[]>> = LAYOUT_LOOKS
const lookOf = (layer: Layer) => looks[layer.type]?.[layer.look ?? '']?.[1] || ''
const castName = (c: Character) => splitTags(c.tr)[0]?.replace(/\s*\([^)]*\)\s*$/, '') || c.en

function layerReader({ characters = [], charFill, charFilter }: CastOptions) {
  const castIndex = new Map<string, Character[]>()
  function findCast(caption: string, summary: string): Cast | undefined {
    if (!caption.includes('.')) return
    if (!castIndex.size) for (const c of characters) {
      const subject = castName(c)
      if (!subject || !c.tr) continue
      const group = castIndex.get(subject) ?? []
      group.push(c)
      castIndex.set(subject, group)
    }
    for (const end of caption.matchAll(/\.(?: |$)/g)) {
      const subject = caption.slice(0, end.index)
      const c = castIndex.get(subject)?.find(c => summary.includes(splitTags(c.tr).join(', ')))
      if (!c) continue
      const parts = splitTags(c.tr)
      const tags = charFilter === false ? c.tg : charBodyTags(c)
      const features = charFill === 'trig' ? [] : uniqJoin(parts.concat(tags)).slice(parts.length)
      return { name: c.name, work: c.cp, subject, trigger: parts.join(', '), features }
    }
  }
  return (item: MossItem, box: Box | null, summary: string): Layer => {
    const layer: Layer = { type: item.label!, raw: item, box }
    if (item.label === 'character') {
      const caption = String(item.caption || '')
      const cast = findCast(caption, summary)
      if (cast) {
        layer.cast = cast
        item.caption = caption.slice(cast.subject.length + 1).trimStart()
      }
    }
    if (item.label !== 'text' && item.label !== 'object') return layer
    if (item.label === 'text') layer.look = 'plain'
    for (const [type, options] of Object.entries(looks)) {
      if ((type === 'text' && item.label !== 'text') || (type === 'inset' && item.label !== 'object')) continue
      for (const [key, [, sentence]] of Object.entries(options)) {
        if (sentence && (item.caption === sentence || item.caption?.startsWith(sentence + ' '))) {
          item.caption = item.caption.slice(sentence.length).trimStart()
          return { ...layer, type, look: key }
        }
      }
    }
    return layer
  }
}

export function checkSize({ w, h }: Size) {
  if (![w, h].every(n => Number.isInteger(n) && n >= 16 && n <= 8192 && n % 16 === 0))
    throw Error(`画幅 ${w}×${h} 必须为 16 至 8192 的 16 倍数`)
}

function checked(layer: Layer, size: Size, i: number) {
  const box = layer.box
  if (!box || box.length !== 4 || !box.every(Number.isFinite) || box.some(n => n < -1e-7 || n > 1 + 1e-7))
    throw Error(`第 ${i + 1} 个框超出画布`)
  const b = yx(box, size)
  if (b[0] >= b[2] || b[1] >= b[3]) throw Error(`第 ${i + 1} 个框尺寸无效`)
  return b
}

export function parseSingleLayout(raw: string, size: Size, options: CastOptions = {}): SingleLayout {
  const readLayer = layerReader(options)
  const { doc: parsed, prefix, suffix, text } = mossLayoutParts(raw)
  const doc: MossDocument = parsed || { summary: { meta: ['anime illustration'], canvas: 'single', caption: text }, items: [] }
  if (!doc?.summary || typeof doc.summary !== 'object' || !Array.isArray(doc.items)) throw Error('缺少 summary 或 items')
  if ((doc.bbox_format && doc.bbox_format !== 'yxyx') || (doc.bbox_coord_space && doc.bbox_coord_space !== 'abs_centralized'))
    throw Error('仅支持 abs_centralized / yxyx')
  const layers = doc.items.map(item => {
    if (!item || !MOSS_JSON_LABELS.includes(item.label ?? '')) throw Error(`label 无效：${item?.label}`)
    const b = item.bbox
    if (b != null && !(Array.isArray(b) && b.length === 4 && b.every(Number.isFinite))) throw Error('bbox 必须是 4 个数字')
    return readLayer(item, b ? xy(b, size) : null, String(doc.summary.caption || ''))
  })
  for (const l of layers) {
    if (!l.cast) continue
    const tag = l.cast.trigger + '. '
    if (doc.summary.caption?.startsWith(tag)) doc.summary.caption = doc.summary.caption.slice(tag.length)
  }
  doc.items = [] // 保持 JSON 字段顺序，避免重新应用后同一提示词无法匹配成图。
  return { doc, layers, prefix, suffix }
}

export function compileSingleLayout(page: SingleLayout, size: Size) {
  const doc = { ...page.doc, summary: { ...page.doc.summary } }
  const identities = [...new Set(page.layers.map(l => l.cast?.trigger).filter(t => t && !doc.summary.caption?.includes(t)))]
  if (identities.length) doc.summary.caption = identities.map(t => t + '. ').join('') + (doc.summary.caption || '')
  doc.items = page.layers.map((layer, i) => {
    const item = { ...layer.raw }
    if (layer.type === 'inset' || layer.type === 'ui') {
      item.label = layer.type === 'ui' && item.text?.trim() ? 'text' : 'object'
      if (item.label === 'object') delete item.text
    }
    const prefix = layer.cast ? layer.cast.subject + '.' : lookOf(layer)
    if (prefix && !item.caption?.startsWith(prefix)) item.caption = [prefix, item.caption].filter(Boolean).join(' ')
    if (!String(item.caption || '').trim()) throw Error(`第 ${i + 1} 项缺少描述`)
    if (layer.box) item.bbox = checked(layer, size, i)
    else delete item.bbox
    return item
  })
  mossSyncBboxMeta(doc)
  const text = JSON.stringify(doc), result = mossJsonOf(text)
  if (!result.ok) throw Error(result.why)
  return text
}

// 快照随编辑副本一起撤销，编译时只取 doc 和 raw，不把编辑标记传给生图工作流。
export function markDraft(page: SingleLayout) {
  page.initialSummary = page.doc.summary.caption
  for (const layer of page.layers) {
    layer.initial = {
      caption: layer.raw.caption, text: layer.raw.text, box: layer.box?.slice(),
      look: layer.look, cast: layer.cast?.trigger,
    }
  }
}
