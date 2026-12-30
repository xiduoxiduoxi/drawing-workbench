import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { mossCapFix, mossNegMerge, mossSceneNeg } from '@/core/moss/json'
import { bootPage, disposePage, page } from '../legacyPage'

const wb = (): {
  cfg: { charLock: string }
  ST: { pos: string[]; neg: string[]; caption: string }
  localChars: { items: { raw: string }[] }
  charLockText(card: { raw: string }): string
  buildUserText(req: string, follow: string, isFollow: boolean): string
  mossDraft(lang: string): string
  mossNegMerge(neg: string[], caption: string): string[]
  rewritePrompt(): Promise<void>
} => Reflect.get(page, 'WB')

beforeAll(async () => {
  page.localStorage.setItem('wb_cfg', JSON.stringify({
    ctx: { current: 'A', presets: { A: { dialect: 'moss', entries: [], mossJson: true } } },
  }))
  bootPage()
  await vi.waitFor(() => expect(wb().localChars.items.length).toBeGreaterThanOrEqual(5))
})
afterAll(disposePage)
beforeEach(() => {
  wb().cfg.charLock = ''
  wb().ST.pos = []
})

it('keeps hosiery finish independent of opacity and respects specific materials on local edits', () => {
  const system = Reflect.get(page, 'buildSystem')()
  expect(system).toContain('For visible socks, stockings and tights')
  expect(system).toContain('fine, smooth, close-fitting fabric with a matte finish')
  expect(system).toContain('sheerness separately')
  const original = wb().ST.caption
  const caption = JSON.stringify({ items: [
    { label: 'character', caption: 'A ribbed cardigan and opaque charcoal thigh-high socks.' },
  ] })
  try {
    wb().ST.caption = caption
    const edit = wb().buildUserText('', '只改成白色罗纹袜，仍然不透肤', true)
    expect(edit).toContain('只改成白色罗纹袜，仍然不透肤')
    expect(edit).toContain(caption)
    expect(wb().ST.caption).toBe(caption)
  } finally {
    wb().ST.caption = original
  }
})

it('keeps an explicit center part and the selected strands together', () => {
  wb().ST.pos = ['center part', 'hair between eyes', 'wispy bangs']
  const draft = wb().mossDraft('en')
  for (const feature of wb().ST.pos) expect(draft).toContain(feature)
})

it('keeps separate character defaults when a selected trait has no owner', () => {
  wb().cfg.charLock = 'hakurei_reimu, kirisame_marisa'
  const defaults = wb().mossDraft('en').split('\n').filter(line => /^(hakurei reimu|kirisame marisa):/.test(line))
  expect(defaults).toHaveLength(2)
  wb().ST.pos = ['blue eyes', 'white shirt']
  const draft = wb().mossDraft('en')
  for (const line of defaults) expect(draft.split('\n')).toContain(line)
  expect(draft).toContain('Selected details: blue eyes, white shirt')
})

it('keeps the source title and shared traits on every card in the draft, request, context and follow-up', () => {
  const cards = wb().localChars.items.slice(0, 2).map(c => wb().charLockText(c))
  const lock = cards.join('\n')
  wb().cfg.charLock = lock
  wb().ST.pos = ['white shirt']
  const draft = wb().mossDraft('en')
  const request = wb().buildUserText('两人同框', '', false)
  expect(draft).toContain('Selected details: white shirt.')
  for (const text of [draft, request, Reflect.get(page, 'ctxVars')().lock, wb().buildUserText('', '夜景', true)]) {
    expect(text).toContain('Character 1: ' + cards[0] + '\nCharacter 2: ' + cards[1])
    expect(text.match(/\btouhou\b/g)).toHaveLength(2)
    expect(text.match(/\blong hair\b/g)).toHaveLength(2)
  }
})

it('treats each multi-line card as one person and preserves the full selection beyond four cards', () => {
  const cards = wb().localChars.items.slice(0, 5)
  const last = { ...cards[4], id: 'multiline', raw: '霁蓝，短发\nblue eyes' }
  wb().localChars.items.push(last)
  try {
    const selected = [...cards.slice(0, 4), last].map(c => wb().charLockText(c))
    wb().cfg.charLock = selected.join('\n')
    const request = wb().buildUserText('合照', '', false)
    expect(request).toContain('Character 5: ' + last.raw)
    expect(request).not.toContain('Character 6:')
    wb().cfg.charLock = last.raw
    expect(wb().buildUserText('单人', '', false)).not.toContain('Character 2:')
  } finally {
    wb().localChars.items.pop()
  }
})

it('keeps the selected cards separate in both messages of a linked rewrite', async () => {
  const cards = wb().localChars.items.slice(0, 2).map(c => wb().charLockText(c))
  const caption = JSON.stringify({ summary: { caption: 'Two friends.' }, items: [
    { label: 'character', caption: 'Reimu on the left.' }, { label: 'character', caption: 'Marisa on the right.' },
  ] })
  const chat = vi.fn().mockResolvedValue({ type: 'finish', data: { caption, negative: [] } })
  Object.assign(page, { chatWithTools: chat })
  Object.assign(wb().ST, { caption, reqLinked: true })
  wb().cfg.charLock = cards.join('\n')
  await wb().rewritePrompt()
  const history = chat.mock.calls[0][0]
  for (const message of [history[0], history.at(-1)]) {
    expect(message.content).toContain('Character 1: ' + cards[0] + '\nCharacter 2: ' + cards[1])
  }
})

it('protects visible details from scene negatives across subjects', () => {
  const visible = ['fringe', 'closed eyes', 'eyelashes', 'eyelid lines', 'motion blur', 'blurry']
  const result = wb().mossNegMerge([...visible, 'extra face'],
    'One face has a wispy fringe. The other has closed eyes with eyelid lines and lashes. Motion blur in the street.')
  for (const term of visible) expect(result).not.toContain(term)
  expect(result).toContain('extra face')
})

it('uses the writing rules on main rewrite and respects explicit empty negatives', async () => {
  const caption = JSON.stringify({ summary: { caption: 'A red lantern.' }, items: [{ label: 'object', caption: 'A paper lantern.' }] })
  const chat = vi.fn().mockResolvedValue({ type: 'finish', data: { caption, negative: [] } })
  Object.assign(page, { chatWithTools: chat })
  Object.assign(wb().ST, { caption, neg: ['dust'] })
  await wb().rewritePrompt()
  const [messages, , options] = chat.mock.calls[0]
  expect(options.sys).toContain('slightly richer finish')
  expect(options.sys).toContain('For visible socks, stockings and tights')
  expect(options.sys).not.toContain('Visual Recaptioner')
  expect(messages.at(-1).content).toContain('Refine unspecified areas')
  expect(wb().ST.neg).toContain('worst quality')
  expect(wb().ST.neg).not.toContain('dust')
})

it('keeps browser and TypeScript repairs, scene negatives and automatic terms in sync', () => {
  const actor = { label: 'character', caption: 'A blue iris, bangs, eyelashes and motion blur.' }
  const summary = { caption: 'Three people on a bench.' }
  const items = [{ ...actor, bbox: [-14.8, 0, 3, 17] }, { ...actor, bbox: [-1, null, 8, 18] },
    { label: 'text', caption: 'Faint strokes on a sign.' }]
  for (const extra of [{}, { bbox_format: 'xyxy' }, { bbox_coord_space: 'abs' }]) {
    const cap = { summary, items, ...extra }
    expect(Reflect.get(page, 'mossCapFix')(cap)).toEqual(mossCapFix(cap))
  }
  const positives = JSON.stringify({ summary, items })
  const negatives = ['iris', 'visible eyes', 'gaze', 'open eyes', 'pupils', 'eyes', 'eyelashes', 'fringe',
    'blurry', 'text', 'logo', 'anime', 'JPEG artifacts', 'watermark', 'fused boots']
  expect(Reflect.get(page, 'mossSceneNeg')(negatives, positives)).toEqual(mossSceneNeg(negatives, positives))
  const nsfw = Reflect.get(page, 'WB').cfg.nsfw
  expect(Reflect.get(page, 'mossNegMerge')(negatives, positives, true))
    .toEqual(mossNegMerge(negatives, positives, { reverse: true, nsfw }))
})

it('defines local eye omissions in the character guidance, outside the shared contract', () => {
  const sentence = 'Smooth, unmarked skin extends from the eyebrows to the upper cheeks.'
  for (const rule of ['rulesMossJson', 'rulesMossJsonRev']) expect(Reflect.get(page, rule)()).toContain(sentence)
  const delivery = Reflect.get(page, 'mossJsonDelivery')()
  expect(delivery).not.toContain(sentence)
  expect(delivery).toContain('style-neutral')
  expect(delivery).toContain('global eye negatives')
})
