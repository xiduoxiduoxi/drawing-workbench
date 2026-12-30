// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  cleanCaption, mossCapBad, mossCapFix, mossCharLookFromCatalog, mossJsonOf, mossLayoutParts,
  mossNegMerge, mossSceneNeg, mossSendText, mossSyncBboxMeta, posLine, searchMossInCatalog, searchPosInCatalog,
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
    const data = { ...doc, items: [{ ...actor, bbox }] }
    expect(mossSyncBboxMeta(data)).toBe(true)
    expect(data).toMatchObject(meta)
    expect(mossSyncBboxMeta(data)).toBe(false)
    data.items = []
    expect(mossSyncBboxMeta(data)).toBe(true)
    expect(data).toEqual({ summary, items: [] })
  })

  it('rejects incompatible coordinate declarations without relabelling the numbers', () => {
    for (const wrong of [{ bbox_format: 'xyxy' }, { bbox_coord_space: 'abs' }, { bbox_format: null }]) {
      const data = { ...doc, ...wrong, items: [{ ...actor, bbox }] }
      expect(mossJsonOf(JSON.stringify(data))).toMatchObject({ ok: false })
      const result = mossCapFix(data)
      expect(result.note).toContain('坐标系或格式不匹配')
      expect(JSON.parse(result.cap)).toEqual(doc)
      expect(mossSendText(JSON.stringify(data))).toBe(text)
    }
  })

  it('checks finite numeric bounds and rejects boxes collapsing on rounding', () => {
    for (const invalid of [null, '4', true, 'x', {}, Infinity, NaN]) {
      const data = { ...doc, ...meta, items: [{ ...actor, bbox: [-10, invalid, 10, 9] }] }
      expect(mossJsonOf(JSON.stringify(data))).toMatchObject({ ok: false })
      expect(JSON.parse(mossCapFix(data).cap)).toEqual(doc)
    }
    const result = mossCapFix({ summary, ...meta, items: [
      { ...actor, bbox: [0.2, 3.1, 0.4, 9] }, { ...actor, bbox: [-51, -9, 12, 16] },
      { ...actor, bbox: [-50, -10.7, 5.4, 20] }, { ...actor, bbox: [0, 2, 4] },
    ] }, { w: 40, h: 100 })
    expect(JSON.parse(result.cap)).toEqual({ summary, ...meta, items: [
      actor, actor, { ...actor, bbox: [-50, -11, 5, 20] }, actor,
    ] })
    expect(result.note).toContain('3 个不合格 bbox')
  })

  it('keeps literal punctuation within strings when repairing and downgrades empty lettering', () => {
    const words = 'A “sign” with ,} and ,] marks.'
    const broken = cleanCaption({ summary, items: [{ label: 'text', caption: words, text: '  ' }] })
      .replace('"summary"', '“summary”').replace(']}', ',],}')
    const result = mossCapFix(broken)
    expect(result.note).toContain('改为 object')
    expect(mossJsonOf(result.cap)).toMatchObject({ ok: true })
    expect(JSON.parse(result.cap).items).toEqual([{ label: 'object', caption: words }])
    expect(mossNegMerge(['text'], result.cap)).toContain('text')
  })

  it('keeps scene negatives independent of base, style and multi-person conflicts', () => {
    const ai = ['visible eyes', 'eyes', 'open eyes', 'iris', 'pupils', 'gaze', 'covered eyes',
      'lash line', 'eyelids', 'closed eyes', 'motion blur', 'blurry', 'hair between eyes', 'bangs',
      '3d', 'photorealistic', 'anime', 'illustration', 'worst quality', 'JPEG artifacts', 'dust']
    const cap = 'One person has closed eyes and drawn eyelids. A second has bangs, hair between eyes, a lash line, green irises and motion blur.'
    expect(mossSceneNeg(ai, cap)).toEqual(['dust'])
    expect(mossSceneNeg(['anime', 'dust'], cap, '排除动漫画风')).toEqual(['anime', 'dust'])
    expect(mossSceneNeg(['open eyes'], 'Eye-level shot of a blank mask.')).toEqual(['open eyes'])
    for (const cue of ['Pupils', 'left iris', 'gaze', 'one blue eye']) {
      expect(mossSceneNeg(ai.slice(0, 6), cue)).toEqual([])
    }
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
