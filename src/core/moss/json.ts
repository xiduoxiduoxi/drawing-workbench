import { normTag, uniqKey } from '../catalogs/tags'

export interface MossItem {
  [field: string]: unknown
  label?: string
  type?: string
  text?: string
  caption?: string
  bbox?: number[]
}

export interface MossDocument {
  [field: string]: unknown
  summary: { caption?: string;[field: string]: unknown }
  items: MossItem[]
  shot?: Record<string, unknown>
  bbox_coord_space?: string
  bbox_format?: string
}

type JsonResult =
  | { is: false; ok?: undefined; why?: undefined }
  | { is: true; ok: false; why: string }
  | { is: true; ok: true; obj: MossDocument; text: string; shot: boolean; fixed: boolean }

interface NegativeContext {
  caption?: string
  pos?: readonly string[]
  reverse?: boolean
  mossJson?: boolean
  nsfw?: boolean
}

export const MOSS_GROUPS = ['外形', '服装', '动作', '道具', '场景', '角色', '风格']

export const POS_GROUPS = ['面对面', '后入', '骑乘', '站立', '坐姿', '跪姿', '躺卧', '口交', '舔阴', '69', '肛交', '其他']

export const MOSS_JSON_LABELS = ['character', 'object', 'text', 'photo_background']

export const MOSS_NEG_BASE_EN = [
  'worst quality', 'bad anatomy', 'poorly drawn hands', 'extra digits', 'watermark', 'jpeg artifact'
]

export const MOSS_NEG_DROP = [
  {
    trig: /无码|无修正|uncensored|no mosaic|no censorship/i,
    drop: ['马赛克', '打码', '遮挡', 'mosaic censoring', 'censored', 'bar censor']
  },
  {
    trig: /裸体|裸露|乳头|乳晕|小穴|nude|naked|topless|nsfw/i,
    drop: ['裸体', '裸露', '乳头', 'nude', 'naked', 'topless', 'nsfw']
  },
  { trig: /Q版|chibi/i, drop: ['Q版', 'q版', 'chibi'] },
  /* 结构化正文里明确要画字（items 里的 text 项）：「文字 / 标志」这时不能当负向打自己 */
  { trig: /"label"\s*:\s*"text"/i, drop: ['文字', '标志', 'text', 'logo'] },
  /* 显式半身/近景裁剪图不反压 cropped / out of frame */
  {
    trig: /framed from|close-up|medium shot|upper body|upper chest|waist up|mid-thigh|bust shot|headshot/i,
    drop: ['被裁切', '出框', 'cropped', 'out of frame']
  },
  /* 明确写了景深虚化 / bokeh 的图不反压 blurry */
  {
    trig: /\bbokeh\b|depth of field|softly blurred|blurred background|out of focus|shallow dof/i,
    drop: ['模糊', 'blurry']
  },
  /* 正向明确要齐刘海/斜刘海时，避免误留刘海负向 */
  {
    trig: /\b(?:blunt|side-swept|heavy|thick)\s+bangs\b/i,
    drop: ['bangs', 'blunt bangs', 'wispy bangs', 'side-swept bangs', 'fringe']
  }
]

export function cleanCaption(s: unknown) {
  if (s && typeof s === 'object') return JSON.stringify(s)
  let t = String(s == null ? '' : s).trim()
  t = t.replace(/^```[a-zA-Z]*\s*\n?/, '').replace(/\n?```\s*$/, '').trim()
  t = t.replace(/^(?:positive(?:\s*prompt)?|prompt|caption|正向提示词)\s*[:：]\s*/i, '').trim()
  return t
}

function jsonClose(head: string) {
  const stack = []
  let inStr = false, esc = false
  for (let i = 0; i < head.length; i++) {
    const ch = head[i]
    if (inStr) {
      if (esc) { esc = false; continue }
      if (ch === '\\') { esc = true; continue }
      if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') { inStr = true; continue }
    if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']')
    else if (ch === '}' || ch === ']') stack.pop()
  }
  let out = head
  if (inStr) out += '"'
  return out + stack.reverse().join('')
}

function jsonPunctuation(raw: string) {
  let out = '', quote = ''
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (quote) {
      if (c === '\\' && i + 1 < raw.length) { out += c + raw[++i]; continue; }
      if (c === quote && (quote === '"' || /^\s*(?:[:,}\]]|$)/.test(raw.slice(i + 1)))) {
        quote = ''
        out += '"'
      } else out += c
    } else if (c === '"' || c === '“') {
      quote = c === '"' ? '"' : '”'
      out += '"'
    } else if (c !== ',' || !/^\s*[}\]]/.test(raw.slice(i + 1))) out += c
  }
  return out
}
function jsonRepair(raw: string) {
  let src = String(raw || '')
  const parse = (t: string): unknown => { try { return JSON.parse(t) } catch { return undefined } }
  const v = parse(src)
  if (v !== undefined) return { ok: true, value: v, text: src, fixed: false }
  const clean = jsonPunctuation(src)
  if (clean !== src) {
    src = clean
    const repaired = parse(src)
    if (repaired !== undefined) return { ok: true, value: repaired, text: src, fixed: true }
  }
  const cuts = []
  {
    let inStr = false, esc = false, depth = 0
    for (let i = 0; i < src.length; i++) {
      const ch = src[i]
      if (inStr) {
        if (esc) { esc = false; continue }
        if (ch === '\\') { esc = true; continue }
        if (ch === '"') inStr = false
        continue
      }
      if (ch === '"') { inStr = true; continue }
      if (ch === '{' || ch === '[') depth++
      else if (ch === '}' || ch === ']') depth--
      else if (ch === ',' && depth > 0) cuts.push(i)
    }
    if (!inStr && depth > 0) {
      const closed = jsonClose(src)
      const complete = parse(closed)
      if (complete !== undefined) return { ok: true, value: complete, text: closed, fixed: true }
    }
  }
  for (const cut of cuts.slice(-40).reverse()) {
    const t = jsonClose(src.slice(0, cut))
    const parsed = parse(t)
    if (parsed !== undefined) return { ok: true, value: parsed, text: t, fixed: true }
  }
  return { ok: false, value: undefined, text: src, fixed: false }
}

const MOSS_CAP_TOP = ['summary', 'shot', 'items', 'bbox_coord_space', 'bbox_format']

type CanvasSize = { w: number; h: number }

function mossBboxSpaceOK(o: Partial<MossDocument>) {
  return (!('bbox_coord_space' in o) || o.bbox_coord_space === 'abs_centralized')
    && (!('bbox_format' in o) || o.bbox_format === 'yxyx')
}
function mossBox(value: unknown, size?: CanvasSize) {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(Number.isFinite)) return null
  const b = value.map(Math.round)
  if (!(b[0] < b[2] && b[1] < b[3])) return null
  if (size && (b[0] < -size.h / 2 || b[2] > size.h / 2 || b[1] < -size.w / 2 || b[3] > size.w / 2)) return null
  return b
}

function mossInferLabel(it: MossItem) {
  if (String(it.text ?? '').trim()) return 'text'
  const hint = [it.label, it.type].map(v => String(v || '').trim().toLowerCase())
  if (hint.some(v => /^(background|backdrop|bg|scene|environment|背景)$/.test(v))) return 'photo_background'
  if (hint.some(v => /^(person|human|male_character|female_character|角色|人物)$/.test(v))) return 'character'
  if (hint.some(v => /^(prop|item|道具|物件)$/.test(v))) return 'object'
  const head = String(it.caption || it.meta || it.desc || '')
    .split(/[.,;:，。；：]|\b(?:held by|worn by|behind|against|in front of)\b/i, 1)[0]
  const scene = head.search(/\b(?:background|backdrop|landscape|scenery|environment|skyline|sky(?![ -]blue)|mountains?)\b|背景|远景|天空|山峦/i)
  const person = head.search(/\b(?:character|person|woman|man|girl|boy|nurse|figure|hair|eyes|wears|wearing)\b|人物|女子|男子|少女|青年|护士/i)
  if (scene >= 0 && (person < 0 || scene < person)) return 'photo_background'
  return person >= 0 ? 'character' : 'object'
}

function mossNormalizeLabels(items: MossItem[], infer: boolean) {
  let changed = false
  for (const it of items) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) continue
    let label = String(it.label || '').trim().toLowerCase()
    const type = String(it.type || '').trim().toLowerCase()
    if (!MOSS_JSON_LABELS.includes(label) || label === 'character') {
      if (MOSS_JSON_LABELS.includes(type)) label = type
      else if (label !== 'character' && infer) label = mossInferLabel(it)
    }
    if (!MOSS_JSON_LABELS.includes(label)) continue
    if (it.label !== label || 'type' in it) {
      it.label = label
      delete it.type
      changed = true
    }
  }
  return changed
}

function mossUnesc(s: string): string {
  try { return JSON.parse('"' + String(s).replace(/\\+$/, '') + '"') }
  catch { return String(s).replace(/\\"/g, '"').replace(/\\\\/g, '\\').replace(/\\n/g, ' ') }
}

function mossPickCapSeg(seg: string) {
  const re = /"(caption|meta)"\s*:\s*"((?:\\.|[^"\\])*)"/g
  const caps: string[] = []
  let m
  while ((m = re.exec(String(seg || '')))) {
    const v = mossUnesc(m[2]).trim()
    if (v && caps.indexOf(v) < 0) caps.push(v)
  }
  if (!caps.length) return null
  const o: MossDocument = { summary: { caption: caps[0] }, items: [] }
  caps.slice(1).forEach(caption => o.items.push({ caption }))
  return o
}

function mossJsonText(o: MossDocument) {
  const out: string[] = []
  const s = o.summary
  if (typeof s.caption === 'string') out.push(s.caption);
  ((o && o.items) || []).forEach(it => {
    if (!it) return
    if (typeof it.caption === 'string') out.push(it.caption)
    if (typeof it.meta === 'string') out.push(it.meta)
    if (typeof it.text === 'string') out.push(it.text)
  })
  return out.join(' ').trim()
}

function mossCapNorm(o: MossDocument, size?: CanvasSize) {
  const fix: string[] = []
  const topCap = typeof o.caption === 'string' ? o.caption.trim() : ''
  const extra = Object.keys(o).filter(k => MOSS_CAP_TOP.indexOf(k) < 0)
  if (extra.length) { extra.forEach(k => { delete o[k] }); fix.push('剥掉顶层 ' + extra.join('/')) }
  let s = o.summary
  if (!s || typeof s !== 'object' || Array.isArray(s)) {
    s = {}
    if (topCap) { s.caption = topCap; fix.push('summary 按顶层 caption 补上') }
    o.summary = s
  }
  if (!String(s.caption == null ? '' : s.caption).trim()) {
    const alt = ['text', 'desc', 'description'].map(k => String(s[k] == null ? '' : s[k]).trim()).find(Boolean)
    if (alt) { s.caption = alt; fix.push('summary.caption 改取同义字段') }
  }
  if (!Array.isArray(o.items)) {
    if (o.items) { o.items = [o.items]; fix.push('items 包成数组') }
    else o.items = []
  }
  const items = o.items.filter(it => it && typeof it === 'object' && !Array.isArray(it))
  if (items.length !== o.items.length) fix.push('丢掉 ' + (o.items.length - items.length) + ' 个非对象 item')
  o.items = items
  mossNormalizeLabels(items, true)
  let em = 0
  items.forEach(it => {
    if (it.label === 'text' && (typeof it.text !== 'string' || !it.text.trim())) {
      it.label = 'object'
      delete it.text
      fix.push('无可读原文的 text 项改为 object')
    }
    if (!String(it.caption == null ? '' : it.caption).trim() && !String(it.meta == null ? '' : it.meta).trim()) {
      const t = ['text', 'desc'].map(x => String(it[x] == null ? '' : it[x]).trim()).find(Boolean)
      if (t) it.caption = t; else em++
    }
  })
  if (em) fix.push(em + ' 个 item 没写 caption')
  if (!String(s.caption == null ? '' : s.caption).trim() && items.length) {
    const j = items.map(it => String(it.caption || it.meta || '').trim()).filter(Boolean).join(' ')
    if (j) { s.caption = j; fix.push('summary.caption 用 items 描述拼上') }
  }
  if (o.shot != null) {
    if (typeof o.shot !== 'object' || Array.isArray(o.shot)) { delete o.shot; fix.push('shot 不是对象，已丢掉') }
    else {
      const miss = ['camera', 'composition', 'action'].filter(k => !String(o.shot?.[k] == null ? '' : o.shot?.[k]).trim())
      if (miss.length === 3) { delete o.shot; fix.push('shot 是空的，已丢掉') }
      else if (miss.length) fix.push('shot 缺 ' + miss.join('/') + '，其余留着')
    }
  }
  mossSyncBboxMeta(o, fix, size)
  return fix
}

function mossCapText(seg: string) {
  const re = /"((?:\\.|[^"\\])*)"/g
  const parts: string[] = []
  let m
  while ((m = re.exec(String(seg || '')))) {
    const v = mossUnesc(m[1]).replace(/\s+/g, ' ').trim()
    if (v.length >= 24 && /\s/.test(v) && !/^https?:/i.test(v) && parts.indexOf(v) < 0) parts.push(v)
  }
  const out = parts.join(' ').trim()
  return out.length >= 40 ? out : ''
}

function mossKey(t: string) { return String(t || '').trim().replace(/_/g, ' ').toLowerCase() }

function posLevelZh(n: number) { return ['', '简单', '中等', '危险'][n] || '' }

export function mossLayoutParts(cap: unknown) {
  const text = String(cap ?? '').trim()
  const start = text.indexOf('{'), end = text.lastIndexOf('}')
  if (start < 0) return { prefix: '', suffix: '', doc: null, text }
  const doc = JSON.parse(text.slice(start, end < start ? undefined : end + 1)) as MossDocument | null
  if (doc?.summary && Array.isArray(doc.items)) mossNormalizeLabels(doc.items, true)
  return { prefix: text.slice(0, start), suffix: text.slice(end + 1), doc, text }
}

export function mossCapFix(cap: unknown, size?: CanvasSize) {
  const t = typeof cap === 'object' ? cleanCaption(cap) : String(cap ?? '').trim()
  if (!t) return { cap: '', note: '', ok: false }
  /* 不是 JSON、或前面有一大段解释（说明它其实是散文）→ 一个字不动 */
  const bare = t.replace(/```[a-zA-Z]*/g, '').trim()
  const a = bare.indexOf('{')
  if (a < 0 || (bare.charAt(0) !== '{' && a > 60)) return { cap: t, note: '', ok: true }
  const notes: string[] = []
  if (bare !== t) notes.push('去掉代码块围栏')
  if (a > 0) notes.push('去掉 JSON 前的说明')
  /* 截断看「末尾是不是右花括号」，不能只看 lastIndexOf('}')：半截稿里 summary 的 } 也长得一样 */
  const tail = bare.slice(a)
  const closed = /\}\s*$/.test(tail)
  if (!closed) notes.push('正文被截断')
  const seg = closed ? tail.slice(0, tail.lastIndexOf('}') + 1) : tail
  const good = mossJsonOf(seg, true)
  const stray = (good.is && good.ok) ? Object.keys(good.obj).filter(k => MOSS_CAP_TOP.indexOf(k) < 0) : []
  if (good.is && good.ok && !good.fixed && !stray.length) {
    const bbSynced = mossSyncBboxMeta(good.obj, notes, size)
    const clean = (!notes.length && !bbSynced) ? good.text : JSON.stringify(good.obj)
    return { cap: clean, note: notes.join('；'), ok: true }
  }
  /* jsonRepair 能「剪尾巴 + 补闭合」装出来的成功（good.fixed）也算修过：
     这种必须回写成它能解析的那份，不能把原文直接放出去 —— 原文自己还是不合法的 */
  let o = (good.is && good.ok) ? good.obj : null
  if (o) { if (good.ok && good.fixed) notes.push('已修复 JSON 结构') }
  else {
    const r = jsonRepair(seg)
    if (r.ok) o = r.value as MossDocument
  }
  const fragmentsOnly = !o
  if (!o) { o = mossPickCapSeg(seg); if (o) notes.push('按 caption 字段抢回可用描述') }
  if (o && typeof o === 'object' && !Array.isArray(o)) {
    mossCapNorm(o, size).forEach(x => notes.push(x))
    const body = JSON.stringify(o)
    if (mossJsonText(o).length >= 24 || mossJsonOf(body, false, true).ok) {
      return { cap: body, note: notes.join('；'), ok: true, ...(fragmentsOnly ? { fragmentsOnly } : {}) }
    }
  }
  const txt = mossCapText(seg)
  if (txt) return { cap: txt, note: '结构化正文解析不了，已按其中的描述当正文', ok: true }
  return { cap: t, note: notes.join('；'), ok: false }
}

export function mossJsonOf(cap: unknown, inferLabels = false, allowPartialShot = false): JsonResult {
  const t = String(cap || '').trim()
  if (t.charAt(0) !== '{') return { is: false }
  const r = jsonRepair(t)
  if (!r.ok) return { is: true, ok: false, why: 'JSON 解析不了（缺括号 / 引号，或多了一个逗号）' }
  const o = r.value as MossDocument
  const s = (o && typeof o === 'object' && !Array.isArray(o)) ? o.summary : null
  if (!s || typeof s !== 'object') return { is: true, ok: false, why: '缺 summary 段' }
  if (typeof s.caption !== 'string' || !s.caption.trim()) return { is: true, ok: false, why: 'summary.caption 是空的' }
  const items = Array.isArray(o.items) ? o.items : null
  if (!items || !items.length) return { is: true, ok: false, why: 'items 是空的' }
  /* 2026-11-16 新增「动作与镜头」维度：shot{camera, composition, action}。
     缺席不算结构错（老稿子照旧能看、能发），但形状错了要报；是否必填由交稿体检（mossCapBad）另判 */
  const shot = o.shot
  let shotOk = false
  if (shot != null) {
    if (typeof shot !== 'object' || Array.isArray(shot)) {
      return { is: true, ok: false, why: 'shot 要写成对象 {"camera":"…","composition":"…","action":"…"}' }
    }
    const miss = ['camera', 'composition', 'action'].filter(k => !String(shot[k] == null ? '' : shot[k]).trim())
    if (miss.length && !allowPartialShot) return { is: true, ok: false, why: 'shot 缺 ' + miss.join(' / ') + '（镜头、构图、人物动作三个都要写）' }
    shotOk = !miss.length
  }
  const labelsChanged = mossNormalizeLabels(items, inferLabels)
  if (items.some(it => !it || !MOSS_JSON_LABELS.includes(it.label ?? ''))) return { is: true, ok: false, why: 'items 的 label 只能是 character / object / text / photo_background' }
  const noTxt = items.find(it => String(it.label).toLowerCase() === 'text' && (typeof it.text !== 'string' || !it.text.trim()))
  if (noTxt) return { is: true, ok: false, why: 'text 项没给 text 原文' }
  if (!mossBboxSpaceOK(o) || items.some(it => 'bbox' in it && !mossBox(it.bbox))) {
    return { is: true, ok: false, why: 'bbox 必须是 abs_centralized / yxyx 的 4 个有限数字，且 y0<y1、x0<x1' }
  }
  return { is: true, ok: true, obj: o, shot: shotOk, text: r.fixed || labelsChanged ? JSON.stringify(o) : t, fixed: !!r.fixed }
}

export function mossCapBad(cap: unknown, draft?: string, jsonMode = true, language: 'en' | 'zh' = 'en') {
  const t = String(cap || '').trim()
  if (!t) return 'AI 交的是空的'
  const en = language === 'en'
  const cjkOf = (s: unknown) => (String(s || '').match(/[\u4e00-\u9fa5]/g) || []).length
  const latOf = (s: unknown) => (String(s || '').match(/[A-Za-z]/g) || []).length
  /* 一段字段算不算「写错语言」：中文档 = 汉字几乎没有而字母一大把；英文档 = 汉字多且压过字母 */
  const wrongLang = (f: string) => {
    const cjk = cjkOf(f), latin = latOf(f)
    return en ? (cjk >= 8 && cjk * 4 > latin) : (cjk < 10 && latin >= 40 && latin > cjk * 8)
  }
  const which = en ? '中文' : '英文'
  const j = mossJsonOf(t)
  if (j.is) {
    /* 2026-11-22（用户：「生成提示词也一样 兼容性强一些」）：结构瑕疵不再打回重交。
       mossCapFix 已经把能修的修了（顶层杂键 / 缺 summary / label / bbox / 尾逗号），
       走到这里只剩「items 空」「shot 缺键」这类不影响正文可用性的问题 —— 放过，
       由调用方把 note 写进完成提示。真正解析不了（坏到抽不出成句描述）才算不合格。 */
    if (!j.ok) {
      if (/items 是空的|shot 要写成对象|shot 缺|label|text 项没给|bbox/.test(j.why)) return ''
      return 'AI 交的结构化正文不合规：' + j.why
    }
    /* shot 段是「动作与镜头」这个维度的落点，缺了出图没人锚镜头 —— 只提示，不打回 */
    if (jsonMode && !j.shot) return ''
    /* 逐字段判：item 的 caption 很长，合起来算占比会把一段整篇写错语言的 summary.caption 稀释掉。
       meta 与 text 项本来就该是另一种语言，不参与。shot 三个字段参与。 */
    const sh = j.obj.shot || {}
    const main = String((j.obj.summary || {}).caption || '')
    const fields = [main]
      .concat(['camera', 'composition', 'action'].map(k => String(sh[k] == null ? '' : sh[k])))
      .concat((j.obj.items || []).map(it => String((it && it.caption) || '')))
    if (fields.some(wrongLang)) return '正文交的是' + which + '，需要用' + (en ? '英文' : '中文') + '写'
    const norm = (s: unknown) => String(s || '').replace(/[\s,，.。;；:：、"'“”‘’]/g, '').toLowerCase()
    if (draft && norm(main) && norm(main) === norm(draft)) return 'AI 把底稿原样贴回来了，需要重写'
    return ''
  }
  if (wrongLang(t)) return 'AI 交的是' + which + '，需要用' + (en ? '英文段落' : '中文段落')
  const norm = (s: unknown) => String(s || '').replace(/[\s,，.。;；:：、"'“”‘’]/g, '').toLowerCase()
  if (draft && norm(t) && norm(t) === norm(draft)) return 'AI 把底稿原样贴回来了，需要重写'
  if (draft && norm(t) && norm(draft).indexOf(norm(t)) >= 0 && norm(t).length > norm(draft).length * 0.8) {
    return 'AI 基本照抄了底稿，需要重写'
  }
  return ''
}

export function mossSendText(cap: unknown) {
  const t = String(cap || '').trim()
  if (!t) return ''
  // 触发词可能在 JSON 两端，分类修复后原样拼回。
  if (t.includes('{') && (!t.startsWith('{') || !t.endsWith('}'))) {
    try {
      const { doc, prefix, suffix } = mossLayoutParts(t)
      if (doc?.summary && Array.isArray(doc.items) && (prefix || suffix)) {
        mossSyncBboxMeta(doc)
        return prefix + JSON.stringify(doc) + suffix
      }
    } catch { /* 残缺 JSON 沿用原来的修复流程 */ }
  }
  const j = mossJsonOf(t, true)
  if (!j.ok) return j.is && j.why.startsWith('bbox') ? mossCapFix(t).cap : t
  mossSyncBboxMeta(j.obj)
  return JSON.stringify(j.obj)
}

export function mossSyncBboxMeta(o: Partial<MossDocument>, notes: string[] = [], size?: CanvasSize) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false
  const compatible = mossBboxSpaceOK(o)
  let changed = false, kept = false, removed = 0
  for (const it of Array.isArray(o.items) ? o.items : []) {
    if (!it || typeof it !== 'object' || !('bbox' in it)) continue
    const b = compatible && mossBox(it.bbox, size)
    if (!b) {
      delete it.bbox
      removed++
      changed = true
      continue
    }
    kept = true
    if (it.bbox?.some((v, i) => v !== b[i])) {
      it.bbox = b
      changed = true
      notes.push('bbox 已取整')
    }
  }
  if (removed) notes.push('丢掉 ' + removed + ' 个不合格 bbox' + (compatible ? '' : '（坐标系或格式不匹配）'))
  if (kept) {
    if (o.bbox_coord_space !== 'abs_centralized') { o.bbox_coord_space = 'abs_centralized'; changed = true }
    if (o.bbox_format !== 'yxyx') { o.bbox_format = 'yxyx'; changed = true }
  } else {
    if ('bbox_coord_space' in o) { delete o.bbox_coord_space; changed = true }
    if ('bbox_format' in o) { delete o.bbox_format; changed = true }
  }
  return changed
}

function mossNegConflicts(pos: string, layout: boolean) {
  const drop = new Set<string>()
  MOSS_NEG_DROP.forEach(r => { if (r.trig.test(pos)) r.drop.forEach(w => drop.add(w.toLowerCase())); })
  // 偏分、正中分和真实刘海按整幅图避让，多人中任一人需要就不能全局压掉。
  if (layout) {
    const protect = (words: string[]) => words.forEach(word => drop.add(word))
    if (/\b(?:side[ -]?part(?:ed|ing)?|off[ -]cent(?:er|re) part(?:ed|ing)?|parted (?:to|on) (?:one|the) side)\b/i.test(pos))
      protect(['side part', 'side parted', 'side parting', 'side-part', 'side-parted', 'side-parting'])
    if (/\b(?:cent(?:er|re)|middle)[ -]?part(?:ed|ing)?\b/i.test(pos))
      protect(['center part', 'center parted', 'center parting', 'center-parted', 'middle part', 'middle parting'])
    if (/\b(?:wispy|curtain|parted|blunt|side-swept|thick|heavy) bangs\b/i.test(pos))
      protect(['bangs', 'fringe', 'covered forehead', 'wispy bangs', 'curtain bangs', 'parted bangs'])
    if (/\b(?:bangs|fringe)\b/i.test(pos)) protect(['bangs', 'fringe'])
    if (/\b(?:hair|strands?|locks?) between (?:the )?eyes\b/i.test(pos)) protect(['hair between eyes'])
    if (/\b(?:eyelashes|lashes|lash line)\b/i.test(pos)) protect(['eyelashes', 'lashes', 'lash line'])
    if (/\b(?:eyelids?|lid lines?)\b/i.test(pos)) protect(['eyelids', 'eyelid lines', 'lid lines'])
    if (/\b(?:closed eyes|eyes (?:are )?(?:closed|shut))\b/i.test(pos)) protect(['closed eyes'])
    if (/\b(?:eyes?|pupils?|iris|irises|gaze|gazes|gazing)\b/i.test(pos.replace(/\beye[ -](?:level|view)\b/g, '')))
      protect(['eyes', 'open eyes', 'visible eyes', 'pupil', 'pupils', 'iris', 'irises', 'gaze', 'covered eyes'])
    if (/\bmotion blur\b/i.test(pos)) protect(['motion blur', 'blurry'])
  }
  return drop
}
function mossFilterNeg(aiNeg: unknown, pos: string, layout: boolean, base: string[]) {
  const drop = mossNegConflicts(pos, layout)
  const rawAi = Array.isArray(aiNeg) ? aiNeg : (typeof aiNeg === 'string' ? aiNeg.split(/[,，\n]/) : [])
  const aiToks: string[] = []
  rawAi.forEach(item => {
    (typeof item === 'string' ? item : '').split(/[,，\n]/).forEach(part => {
      const t = normTag(part).trim()
      if (!t || /[\u4e00-\u9fa5]/.test(t)) return
      aiToks.push(t)
    })
  })
  const merged = aiToks.concat(base)
  const out: string[] = [], seen = new Set<string>()
  merged.forEach(t => {
    const k = t.toLowerCase()
    const canon = k === 'jpeg artifacts' ? 'jpeg artifact' : k
    if (!k || seen.has(canon) || drop.has(k) || drop.has(canon)) return
    seen.add(canon)
    out.push(t)
  })
  return out
}
// 初稿只带当前场景仍有效的定制词。用户固定负向在 composeNeg 单独合并。
export function mossSceneNeg(aiNeg: unknown, caption: string, request = '') {
  const styles = /^(?:3d|3d render|cgi|photorealistic|photorealism|anime|illustration|anime illustration|character illustration)$/i
  const allowStyle = /风格|画风|媒介|写实|动漫|插画|二次元|\b(?:style|medium|3d|anime|illustration|photorealis[mt]\w*)\b/i.test(request)
  return mossFilterNeg(aiNeg, caption.toLowerCase(), true, []).filter(t =>
    !MOSS_NEG_BASE_EN.includes(t.toLowerCase()) && !/^(?:jpeg artifacts|nsfw)$/i.test(t)
    && (allowStyle || !styles.test(t)))
}

export function mossNegMerge(aiNeg: unknown, posText?: string, context: NegativeContext = {}) {
  const caption = String(posText != null ? posText : (context.caption || ''))
  const pos = (context.reverse && context.mossJson !== false ? caption : caption + ' ' + (context.pos ?? []).join(' ')).toLowerCase()
  const base = context.nsfw === false
    ? ['nsfw'].concat(MOSS_NEG_BASE_EN)
    : MOSS_NEG_BASE_EN
  return mossFilterNeg(aiNeg, pos, context.mossJson !== false, base)
}

interface MossCatalog {
  g: Record<string, readonly (readonly [string, string, number])[]>
  c?: Record<string, readonly unknown[]>
}

interface PositionCatalog {
  g: Record<string, readonly (readonly [string, string, string, number])[]>
}

export function mossRowsFromCatalog(catalog: MossCatalog | null, group?: string) {
  if (!catalog?.g) return []
  return MOSS_GROUPS.filter(g => !group || group === g).flatMap(g =>
    (catalog.g[g] || []).map(([zh, en, nsfw]) => ({ en, zh, nsfw: +nsfw ? 1 : 0, g })))
}

export function posRowsFromCatalog(catalog: PositionCatalog | null, group?: string) {
  if (!catalog?.g) return []
  return POS_GROUPS.filter(g => !group || group === g).flatMap(g =>
    (catalog.g[g] || []).map(([en, zh, tags, level]) => ({
      en, zh, tags: String(tags || '').split(', ').filter(Boolean), level: +level || 0, g,
    })))
}

type MossRow = ReturnType<typeof mossRowsFromCatalog>[number]
type PositionRow = ReturnType<typeof posRowsFromCatalog>[number]

export function searchMossInCatalog(catalog: MossCatalog | null, q: string, group?: string, limit?: number) {
  const k = mossKey(q), qz = String(q || '').trim()
  if (!k) return []
  const out: [number, MossRow][] = []
  mossRowsFromCatalog(catalog, group && catalog?.g[group] ? group : '').forEach(r => {
    const en = mossKey(r.en), zh = r.zh || ''
    let s = 0
    if (en === k || zh === qz) s = 200
    else if (en.startsWith(k) || (zh && zh.startsWith(qz))) s = 120
    else if (en.indexOf(k) >= 0 || (zh && zh.indexOf(qz) >= 0)) s = 80
    if (!s) qz.split(/\s+/).filter(w => w.length > 1).forEach(w => {
      const wk = mossKey(w)
      if (en.indexOf(wk) >= 0 || zh.indexOf(w) >= 0) s += 12
    })
    if (s) out.push([s, r])
  })
  out.sort((a, b) => b[0] - a[0] || String(a[1].en).length - String(b[1].en).length)
  return out.slice(0, limit || 20).map(x => x[1])
}

export function searchPosInCatalog(catalog: PositionCatalog | null, q: string, group?: string, limit?: number) {
  const k = uniqKey(q).toLowerCase(), qz = String(q || '').trim()
  if (!k) return []
  /* 查询词本身是分类名时（「后入」「口交」「站立」），整类都要捞出来 ——
     否则这些词只能命中名字里恰好带它的那几条，用户会以为库里没有这一类。 */
  const gq = POS_GROUPS.filter(g => g.indexOf(qz) >= 0 || qz.indexOf(g) >= 0)
  const out: [number, PositionRow][] = []
  posRowsFromCatalog(catalog, group && catalog?.g[group] ? group : '').forEach(r => {
    const en = uniqKey(r.en).toLowerCase(), zh = r.zh || ''
    let s = 0
    if (en === k || zh === qz) s = 200
    else if (en.startsWith(k) || (zh && zh.startsWith(qz))) s = 120
    else if (en.indexOf(k) >= 0 || (zh && zh.indexOf(qz) >= 0)) s = 80
    if (!s && r.tags.some(t => uniqKey(t).toLowerCase().indexOf(k) >= 0)) s = 60
    if (!s) qz.split(/\s+/).filter(w => w.length > 1).forEach(w => {
      const wk = uniqKey(w).toLowerCase()
      if (en.indexOf(wk) >= 0 || zh.indexOf(w) >= 0 || r.tags.some(t => uniqKey(t).toLowerCase().indexOf(wk) >= 0)) s += 12
    })
    if (gq.indexOf(r.g) >= 0) s = Math.max(s, 90)
    if (s) out.push([s, r])
  })
  out.sort((a, b) => b[0] - a[0] || String(a[1].en).length - String(b[1].en).length)
  return out.slice(0, limit || 20).map(x => x[1])
}

export function posLine(r: PositionRow) {
  return `${r.en} ｜ ${r.zh} ｜ ${r.g}`
    + (r.tags.length ? ` ｜ ${r.tags.join(', ')}` : '')
    + (r.level ? ` ｜ 难度 ${posLevelZh(r.level)}` : '')
}

export function mossCharLookFromCatalog(catalog: Pick<MossCatalog, 'c'> | null, zh: string) {
  const L = catalog
  const c = (L && L.c && L.c[zh]) || null
  if (!c) return ''
  return [c[1], c[2], c[3], c[4], c[5]].filter(Boolean).join('；')
}
