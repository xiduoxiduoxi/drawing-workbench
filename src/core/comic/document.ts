import type { ComicState } from '../types/storage'
import { loraW0 } from '../comfy/workflow'

type Panel = ComicState['panels'][number]
type Shot = Panel['imgs'][number]
type Character = ComicState['chars'][number]
type RatioDefaults = Partial<Pick<ComicState, 'rw' | 'rh' | 'rbase'>>
type IdFactory = (prefix: string) => string

// A caller creating new records can inject its ID source. Repeated reads of the same comic are deterministic.
function documentIds(data: Partial<ComicState>): IdFactory {
  const taken = new Set([data.id])
  for (const rows of [data.chars, data.panels]) {
    if (Array.isArray(rows)) for (const row of rows) if (row?.id) taken.add(String(row.id))
  }
  let next = 0
  return prefix => {
    let id: string
    do { id = prefix + (++next).toString(36) } while (taken.has(id))
    taken.add(id)
    return id
  }
}

export const CM_MAX_IMGS = 8

export const CM_MAX_RECS = 5

export const CM_MALE_RULES = {
  avoid_shadow: {
    label: '策略：按画框所见（推荐）',
    rule: '严格按分镜中实际入画的人物和道具写。只描述裁切范围内可见部分，越肩或第一人称镜头说明入画边缘和朝向，手和持物保持同侧。多人互动时在 shot.action 与对应角色项中保持动作、视线和接触点一致。保留指定角色的面容与神态。'
  },
  pov_only: {
    label: '策略：优先 POV / 越肩',
    rule: '有互动对象时优先采用第一人称或越肩机位，说明视点属于谁，前景只保留实际入画的部分，接触点与入画边缘同侧。分镜明确指定的构图优先。单人镜头不额外添加角色。'
  },
  shadow_free: {
    label: '策略：实景无脸',
    rule: '按分镜机位实写互动。男主面部未入画时省略头部信息，头部自然入画时以发丝和阴影遮住五官。其他角色的表情按分镜保留。镜头只包含指定人物与道具。'
  }
}

export const CM_WEAR_OPTS = [
  { id: 'outfit', label: '原装' },
  { id: 'partial', label: '半脱/掀衣' },
  { id: 'nude', label: '全裸' },
  { id: 'custom', label: '换装' }
]

export function cmNormWear(v: unknown) {
  return CM_WEAR_OPTS.some(x => x.id === v) ? v as Panel["wear"] : 'outfit'
}

export function cmNormChar(c: unknown, uid: IdFactory = documentIds({})): Character {
  const o = (c && typeof c === 'object') ? c as Partial<Character> : {}
  const perm = (o.perm !== undefined && String(o.perm).trim())
    ? String(o.perm)
    : String(o.desc || '')
  return {
    id: String(o.id || uid('ch')),
    name: String(o.name || ''),
    perm,
    outfit: String(o.outfit || ''),
    refImg: String(o.refImg || '')
  }
}

export function cmNormPanel(p: unknown, uid: IdFactory = documentIds({})): Panel {
  const o = (p && typeof p === 'object') ? p as Partial<Panel> : {}
  const imgs = Array.isArray(o.imgs)
    ? o.imgs.filter(x => x && (x.full || x.url || x.savedPath)).slice(-CM_MAX_IMGS)
    : []
  let imgAt = typeof o.imgAt === 'number' && Number.isInteger(o.imgAt) ? o.imgAt : (imgs.length ? imgs.length - 1 : 0)
  if (imgAt < 0 || imgAt >= imgs.length) imgAt = Math.max(0, imgs.length - 1)
  let pose = String(o.pose || '')
  const camera = String(o.camera || '')
  const mood = String(o.mood || '')
  if (!pose && !camera && !mood && o.req) pose = String(o.req || '')
  return {
    id: String(o.id || uid('pn')),
    stage: String(o.stage || ''),
    title: String(o.title || ''),
    wear: cmNormWear(o.wear),
    pose,
    camera,
    mood,
    dialogue: String(o.dialogue || ''),
    planChanged: !!o.planChanged,
    promptChanged: !!o.promptChanged,
    prompt: String(o.prompt || ''),
    neg: String(o.neg || ''),
    fixNote: String(o.fixNote || ''),
    state: String(o.state || ''),
    imgs,
    imgAt
  }
}

function cmNormCharLora(raw: unknown) {
  const o = (raw && typeof raw === 'object') ? raw as Record<string, unknown> : {}
  return {
    name: String(o.name || '').trim(),
    w: loraW0(o.w == null ? 1 : o.w),
    off: !!o.off
  }
}

export function cmNormData(raw: unknown, defaults: RatioDefaults = {}, idFactory?: IdFactory): ComicState {
  const o = (raw && typeof raw === 'object') ? raw as Partial<ComicState> : {}
  const uid = idFactory ?? documentIds(o)
  const count = Math.max(1, Math.min(999, Math.round(Number(o.count) || 6)))
  const maleRule = o.maleRule && Object.hasOwn(CM_MALE_RULES, o.maleRule) ? o.maleRule : 'avoid_shadow'
  const defRw = Math.max(1, Number(defaults.rw) || 9)
  const defRh = Math.max(1, Number(defaults.rh) || 16)
  const defRb = Math.max(1, Number(defaults.rbase) || 80)
  return {
    id: String(o.id || uid('pr')),
    name: String(o.name || ''),
    brief: String(o.brief || ''),
    outline: String(o.outline || ''),
    maleRule,
    count,
    rw: Math.max(1, Number(o.rw) || defRw),
    rh: Math.max(1, Number(o.rh) || defRh),
    rbase: Math.max(1, Number(o.rbase) || defRb),
    charLora: cmNormCharLora(o.charLora),
    book: o.book?.pages?.length ? JSON.parse(JSON.stringify(o.book)) as ComicState["book"] : null,
    chars: Array.isArray(o.chars) ? o.chars.map(c => cmNormChar(c, uid)) : [],
    panels: Array.isArray(o.panels) ? o.panels.map(p => cmNormPanel(p, uid)) : []
  }
}

function cmSlimShot(x: Shot, panelPrompt: string) {
  if (!x || typeof x !== 'object') return null
  const url = String(x.url || '')
  let full = String(x.full || '')
  if (url && full.startsWith('data:') && full.length > 4096) full = ''
  const out: Shot = {
    url,
    full,
    savedPath: String(x.savedPath || ''),
    seed: x.seed || 0,
    took: x.took || 0,
    w: x.w || 0,
    h: x.h || 0
  }
  const xp = String(x.pos || '').trim()
  if (xp && xp !== String(panelPrompt || '').trim()) out.pos = xp
  return out
}

export function cmSlimData(d: ComicState, dropRefImg = false, singleImgOnly = false): ComicState {
  const uid = documentIds(d)
  return {
    id: String(d.id || uid('pr')),
    name: String(d.name || ''),
    brief: String(d.brief || ''),
    outline: String(d.outline || ''),
    maleRule: CM_MALE_RULES[d.maleRule] ? d.maleRule : 'avoid_shadow',
    count: Math.max(1, Math.min(999, Math.round(+d.count || 6))),
    rw: Math.max(1, +d.rw || 9),
    rh: Math.max(1, +d.rh || 16),
    rbase: Math.max(1, +d.rbase || 80),
    charLora: cmNormCharLora(d.charLora),
    book: d.book || null,
    chars: (d.chars || []).map(c => ({
      id: c.id,
      name: c.name,
      perm: c.perm,
      outfit: c.outfit,
      refImg: dropRefImg ? '' : String(c.refImg || '')
    })),
    panels: (d.panels || []).map(p => {
      const imgsRaw = Array.isArray(p.imgs) ? p.imgs : []
      const curIdx = Math.max(0, Math.min(imgsRaw.length - 1, p.imgAt || 0))
      const picked = singleImgOnly
        ? (imgsRaw.length ? [imgsRaw[curIdx]] : [])
        : imgsRaw.slice(-CM_MAX_IMGS)
      const imgs = picked.map(x => cmSlimShot(x, p.prompt)).filter(x => x !== null)
      const imgAt = singleImgOnly ? 0 : Math.max(0, Math.min(imgs.length - 1, p.imgAt || 0))
      return {
        id: p.id,
        stage: p.stage,
        title: p.title,
        wear: cmNormWear(p.wear),
        pose: p.pose,
        camera: p.camera,
        mood: p.mood,
        dialogue: p.dialogue,
        planChanged: !!p.planChanged,
        promptChanged: !!p.promptChanged,
        prompt: p.prompt,
        neg: p.neg,
        fixNote: p.fixNote,
        state: p.state || '',
        imgs,
        imgAt
      }
    })
  }
}
