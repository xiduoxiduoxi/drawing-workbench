import { splitTags, uniqJoin, uniqKey } from '../catalogs/tags'
import { mossSendText } from '../moss/json'
import type { WorkbenchConfig } from '../types/config'
import type { WorkState } from '../types/storage'

type Fixed = Partial<WorkbenchConfig['fixed']>
interface PromptState extends Pick<WorkState, 'pos' | 'texts' | 'caption'> {
  override?: string
}
interface ShotOptions {
  moss?: boolean
  fixed?: Fixed
  charLock?: string
}

export const REQ_TPL = [
  '场景：雨后水榭，远山隐入薄雾',
  '镜头：平视半身，前景白梅虚化',
  '角色：蓝发金瞳的年轻女子',
  '服饰：月牙银簪，霜白广袖罗裙',
  '动作：倚栏回眸，向镜头浅笑',
  '光影：夕阳勾亮发梢，湖面碎金',
  '画风：日系水彩插画，青蓝暖金'
].join('\n')

export const REQ_FIX = '【修改】'

export const REQ_FIX_MAX = 8

export function fixedPosList(fixed: Fixed = {}) {
  return String(fixed?.pos || '')
    .split(/[,，\n]/).map(s => String(s || '').trim()).filter(Boolean)
}

export function fixedPosText(fixed: Fixed = {}) {
  const seen = new Set<string>(), out: string[] = []
  fixedPosList(fixed).forEach(x => {
    const k = x.toLowerCase().replace(/\s+/g, ' ').trim()
    if (!k || seen.has(k)) return
    seen.add(k)
    out.push(x)
  })
  return out.join(', ')
}

export function attachFixedPos(body: string, fixed: Fixed = {}, moss = false) {
  const b = String(body || '').trim()
  const fx = fixedPosText(fixed)
  if (!fx) return b
  if (!b) return moss ? '' : fx
  if (fixed.posAt === 'post') return b.endsWith(fx) ? b : `${b}, ${fx}`
  return b.startsWith(fx) ? b : `${fx}, ${b}`
}

export function stripFixedPos(text: string, fixed: Fixed = {}) {
  let t = String(text || '').trim()
  const fx = fixedPosText(fixed)
  if (!t || !fx) return t
  if (t.startsWith(fx)) t = t.slice(fx.length).replace(/^\s*[,，]\s*/, '').trim()
  if (t.endsWith(fx)) t = t.slice(0, t.length - fx.length).replace(/\s*[,，]\s*$/, '').trim()
  return t
}

export function composeAI(state: PromptState, moss = false) {
  if (moss) return mossSendText(state.caption)
  const head = uniqJoin(state.pos).join(', ')
  const nl = state.texts.map(t => (t && t.en) || '').filter(Boolean).join(' ')
  return [head, nl].filter(Boolean).join(', ')
}

export function composeShot(state: PromptState, { moss = false, fixed, charLock }: ShotOptions = {}) {
  if (state.override) return state.override
  /* MOSS 吃整段自然语言（或结构化 JSON）：不插角色锁定 tag，固定正面词原样拼在整段 JSON / 正文外侧 */
  if (moss) return attachFixedPos(mossSendText(state.caption), fixed, true)
  const ai = composeAI(state)
  /* 角色锁定词：和 AI 标签去重后拼在 AI 段最前面（固定词仍在最外层） */
  const lock = uniqJoin(splitTags(charLock).filter(t => state.pos.every(p => uniqKey(p) !== uniqKey(t))))
  const body = [lock.join(', '), ai].filter(Boolean).join(', ')
  return attachFixedPos(body, fixed)
}

export function composeNeg(includeFixed = true, fixed: Fixed = {}, negatives: string[] = []) {
  const fx = (includeFixed !== false && fixed.negOn) ? splitTags(fixed.neg) : []
  const list = uniqJoin(fx.concat(negatives))
  return list.join(', ')
}

function reqFixSplit(s: unknown) {
  return String(s == null ? '' : s).split(/\s*[\/／;；]\s*/).map(x => x.trim()).filter(Boolean)
}

export function mergeFollowIntoReq(req: string, follow: string) {
  const base = String(req == null ? '' : req).trim()
  const add = String(follow == null ? '' : follow).replace(/[\r\n]+/g, ' ').trim()
  if (!add) return base
  if (!base) return add                       /* 需求本来就是空的：追问就是新需求 */
  const lines = base.split(/\r?\n/)
  let at = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim().indexOf(REQ_FIX) === 0) { at = i; break }
  }
  const items = at < 0 ? [] : reqFixSplit(lines[at].trim().slice(REQ_FIX.length))
  reqFixSplit(add).forEach(x => { if (items.indexOf(x) < 0) items.push(x) })   /* 同一句不重复记 */
  const line = REQ_FIX + items.slice(-REQ_FIX_MAX).join(' / ')
  if (at < 0) return base + '\n' + line
  lines[at] = line
  return lines.join('\n').trim()
}
