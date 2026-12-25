// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  cleanCaption, mossCapBad, mossCapFix, mossCharLookFromCatalog, mossJsonOf, mossLayoutParts,
  mossNegMerge, mossSendText, mossSyncBboxMeta, posLine, searchMossInCatalog, searchPosInCatalog,
} from '@/core/moss/json'
import {
  attachFixedPos, composeNeg, composeShot, mergeFollowIntoReq, stripFixedPos,
} from '@/core/prompts/compose'
import { charBodyTags, inflateChars, searchChars, searchTags, splitTags } from '@/core/catalogs/tags'

const summary = { caption: 'A bright courtyard seen from the open window.' }
const actor = { label: 'character', caption: 'A singer holding a red flower.' }
const doc = { summary, items: [actor] }
const text = JSON.stringify(doc)
const bbox = [-120, -50, 180, 90]
const meta = { bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx' }

describe('MOSS captions', () => {
  it('strips wrappers and repairs a trailing comma without dropping the last item', () => {
    const fence = '\x60\x60\x60'
    expect(cleanCaption(fence + 'json\nCaption: rain\n' + fence)).toBe('rain')
    const result = mossCapFix(fence + 'json\nLayout: ' + text.slice(0, -1) + ',}\n' + fence)
    expect(result.ok).toBe(true)
    expect(result.note).toContain('围栏')
    expect(JSON.parse(result.cap)).toEqual(doc)
    expect(mossCapFix('   plain text   ')).toEqual({ cap: 'plain text', ok: true, note: '' })
  })

  it('salvages complete fields before unescaped quotes and truncated tails', () => {
    const broken = mossCapFix(text.replace('singer', '"singer"'))
    expect(broken.ok).toBe(true)
    expect(JSON.parse(broken.cap)).toEqual({ summary, items: [{ label: 'character' }] })
    const truncated = mossCapFix(text.slice(0, -1) + ', "shot": {"camera":"cro')
    expect(truncated.note).toContain('截断')
    expect(JSON.parse(truncated.cap)).toEqual(doc)
    expect(mossCapFix('{"x":').ok).toBe(false)
  })

  it('infers roles, discards reversed boxes, strips extra keys and keeps valid negative coordinates', () => {
    const result = mossCapFix(JSON.stringify({
      summary, stray: 1, items: [
        { type: 'person', caption: actor.caption, bbox: [0, 3, 10, 2] },
        { label: 'prop', caption: 'A table.', bbox },
        { text: 'Cafe', caption: 'A sign.' },
        { label: 'bg', caption: 'Hills.' },
      ],
    }))
    expect(result.note).toContain('不合格 bbox')
    expect(JSON.parse(result.cap)).toEqual({
      summary, ...meta, items: [
        actor, { label: 'object', caption: 'A table.', bbox },
        { label: 'text', text: 'Cafe', caption: 'A sign.' },
        { label: 'photo_background', caption: 'Hills.' },
      ],
    })
  })

  it('distinguishes malformed JSON, missing shot, wrong shot and draft reuse', () => {
    expect(mossJsonOf('caption')).toEqual({ is: false })
    expect(mossJsonOf('{')).toMatchObject({ is: true, ok: false })
    expect(mossJsonOf(text)).toMatchObject({ is: true, ok: true, shot: false, fixed: false })
    const partial = JSON.stringify({ ...doc, shot: { action: 'Standing' } })
    expect(mossJsonOf(partial)).toMatchObject({ ok: false })
    expect(mossCapBad(partial)).toBe('')
    expect(mossCapBad('same draft!', 'same draft!')).toContain('底稿')
    expect(mossJsonOf(JSON.stringify({ summary, items: [{ label: 'text', caption: 'Sign' }] }))).toMatchObject({ ok: false })
  })

  it('adds bbox metadata once and removes both keys once the final box is gone', () => {
    const data = { ...doc, items: [{ ...actor, bbox }], bbox_format: 'xyxy' }
    expect(mossSyncBboxMeta(data)).toBe(true)
    expect(data).toMatchObject(meta)
    expect(mossSyncBboxMeta(data)).toBe(false)
    data.items = []
    expect(mossSyncBboxMeta(data)).toBe(true)
    expect(data).toEqual({ summary, items: [] })
  })

  it('retains outer trigger text and compacts only the JSON body', () => {
    const inner = { summary, items: [{ type: 'character', caption: actor.caption, bbox }] }
    const raw = 'trigger, ' + JSON.stringify(inner, null, 2) + ', finish'
    expect(mossLayoutParts(raw)).toMatchObject({ prefix: 'trigger, ', suffix: ', finish' })
    expect(mossSendText(raw)).toBe('trigger, ' + JSON.stringify({
      summary, items: [{ caption: actor.caption, bbox, label: 'character' }], ...meta,
    }) + ', finish')
    expect(mossSendText(JSON.stringify({ ...doc, ...meta }))).toBe(text)
  })

  it('protects side parts, center parts and bangs across multiple subjects', () => {
    const neg = ['side_part, side-parted', 'middle parting', 'center parted', 'bangs', 'fringe',
      'covered forehead', 'curtain bangs', 'blunt bangs', 'blurred hands']
    const positive = 'Off-centre parted hair, center-parted hair, blunt bangs'
    expect(mossNegMerge(neg, positive)).toEqual([
      'blurred hands', 'worst quality', 'bad anatomy', 'poorly drawn hands',
      'extra digits', 'watermark', 'jpeg artifact',
    ])
    expect(mossNegMerge('side part', '', { pos: ['side parted'] })).not.toContain('side part')
    expect(mossNegMerge('side part', '', { reverse: true, pos: ['side parted'] })).toContain('side part')
    expect(mossNegMerge('middle part', 'middle-parting', { mossJson: false })).toContain('middle part')
  })

  it('respects nsfw=false, text, framing, bokeh and JPEG deduplication', () => {
    const neg = mossNegMerge('text, logo，cropped, blurry, 中文, JPEG artifacts, bad_anatomy',
      'close-up, bokeh, "label": "text"', { nsfw: false })
    expect(neg).toEqual(['JPEG artifacts', 'bad anatomy', 'nsfw', 'worst quality',
      'poorly drawn hands', 'extra digits', 'watermark'])
    expect(mossNegMerge('', 'plain')).not.toContain('nsfw')
    expect(mossNegMerge('nsfw', 'nude', { nsfw: false })).not.toContain('nsfw')
  })
})

describe('prompt and catalog helpers', () => {
  it('folds unique follow-ups into the last modification line and keeps eight', () => {
    const req = 'scene\n【修改】a / b / c / d / e / f / g / h\nend'
    expect(mergeFollowIntoReq(req, 'h；i／i; j\nk')).toBe('scene\n【修改】c / d / e / f / g / h / i / j k\nend')
    expect(mergeFollowIntoReq('', 'new')).toBe('new')
    expect(mergeFollowIntoReq('base', 'a / a')).toBe('base\n【修改】a')
  })

  it('preserves fixed triggers, suppresses duplicate locks and keeps MOSS JSON intact', () => {
    const fixed = { pos: 'Style_A，style_a, ink', neg: 'bad_hands', negOn: true }
    const state = { pos: ['sky'], texts: [{ en: 'Blue.', zh: '' }], caption: text }
    expect(composeShot(state, { fixed, charLock: 'lock, sky' })).toBe('Style_A, ink, lock, sky, Blue.')
    expect(composeShot(state, { fixed, moss: true, charLock: 'lock' })).toBe('Style_A, ink, ' + text)
    expect(attachFixedPos('', fixed, true)).toBe('')
    expect(stripFixedPos('summer，Style_A, ink', fixed)).toBe('summer')
    expect(composeNeg(true, fixed, ['bad hands', 'blur'])).toBe('bad hands, blur')
  })

  it('inflates packed characters, filters wear, and scores tags without touching the catalog', () => {
    expect(splitTags('score_9_up, year_2026，blue_eyes')).toEqual(['score_9_up', 'year_2026', 'blue eyes'])
    const chars = inflateChars({ cp: [['作品', 'series']], tg: ['solo', 'blue eyes', 'shirt'],
      c: [['Lina', 0, 'lina', [0, 1, 2], '莉娜']] })
    expect(charBodyTags(chars[0])).toEqual(['blue eyes'])
    expect(searchChars(chars, '莉娜')).toEqual(chars)
    expect(searchTags([{ en: 'blue hair' }, { en: 'blue', nsfw: 1 }, { en: 'blue eyes' }], 'blue', '', 1))
      .toEqual([{ en: 'blue hair' }])
  })

  it('scores bilingual terms, category names and position tags', () => {
    const moss = { g: { 外形: [['蓝眼', 'blue eyes', 0], ['蓝', 'blue', 0]] } } as const
    expect(searchMossInCatalog(moss, 'blue', 'missing', 1)[0].zh).toBe('蓝')
    expect(mossCharLookFromCatalog({ c: { 莉娜: ['Lina', 'red', 'green', '', '', ''] } }, '莉娜')).toBe('red；green')
    const positions = { g: { 站立: [['pose', '姿态', 'balance, tall', 1]] } } as const
    const row = searchPosInCatalog(positions, '站立')[0]
    expect(searchPosInCatalog(positions, 'balance')).toEqual([row])
    expect(posLine(row)).toBe('pose ｜ 姿态 ｜ 站立 ｜ balance, tall ｜ 难度 简单')
  })
})
