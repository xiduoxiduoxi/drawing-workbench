// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  aiAntiNorm, aiFillNorm, aiMixNorm, aiThinkNorm, ccPackPreset, ccParseImport,
  cfxParseImport, cfxSnapFromConfig, genesisNorm, meowNorm,
} from '@/core/presets/codecs'
import { CM_MAX_IMGS, cmNormData, cmSlimData } from '@/core/comic/document'
import {
  LAYOUT_LOOKS, checkSize, compileSingleLayout, markDraft, parseSingleLayout, pixels, xy, yx,
} from '@/core/layout/geometry'

describe('preset codecs', () => {
  it('normalizes all drawing envelopes consistently, preserving off and zero weights', () => {
    const preset = {
      name: 'ink', params: { cfg: 0, steps: '12' },
      fixed: { negOn: false, posAt: 'post' },
      comfy: { loras: [{ name: 'ink', w: '0', c: 0, off: true }, {}, null], directSlg: 0 },
    }
    const second = { name: 'color' }
    const single = cfxParseImport({ wb_cfx: 1, preset })
    expect(single).toEqual(cfxParseImport(preset))
    expect(single[0]).toMatchObject({
      name: 'ink', params: { cfg: 0, steps: 12 }, fixed: preset.fixed,
      comfy: { loras: [{ name: 'ink', w: 0, c: 0, off: 1 }], directSlg: 0 },
    })
    const multi = cfxParseImport([preset, null, {}, second])
    expect(multi).toEqual(cfxParseImport({ presets: [preset, second] }))
    expect(multi.map(p => p.name)).toEqual(['ink', 'color'])
    expect(multi[1].params).toEqual({ steps: 28, cfg: 7 })
  })

  it('snapshots only preset-owned fields and detaches the LoRA stack', () => {
    const comfy = { base: 'old', sel: 'unet:one', loras: [{ name: 'ink', w: 0.4 }] }
    const snap = cfxSnapFromConfig({ fixed: {}, comfy, params: { w: 800, h: 800, steps: 20, cfg: 0 } })
    comfy.loras[0].w = 0
    expect(snap.comfy.loras[0].w).toBe(0.4)
    expect(snap.comfy.base).toBeUndefined()
    expect(snap.params).toEqual({ steps: 20, cfg: 0 })
  })

  it('round-trips enabled flags, context roles, trigger fields and MOSS JSON mode', () => {
    const [entry] = ccParseImport({ context_presets: { custom: {
      mossJson: true, jailOn: false, preface: 'start', mossPrompt: 'rule', libOn: false,
      entries: [{ id: 'e1', role: 'assistant', triggerMode: 'trigger', triggerWords: 'rain',
        andTriggerWords: 'sky', enabled: false, content: 'test' }],
    } } })
    const packed = ccPackPreset(entry.preset)
    expect(packed).toMatchObject({ dialect: 'moss', mossJson: true, jailOn: false, libOn: false })
    expect(ccParseImport(JSON.parse(JSON.stringify({ [entry.name]: packed })))).toEqual([entry])
  })

  it('supports world books, plain entry lists and historical dialogues', () => {
    const [book] = ccParseImport([{ name: 'book', worldBooks: [
      { keywords: ['sky', 'rain'], triggerMode: 'green', active: false },
    ] }], '', () => 'fixed')
    expect(book.preset.entries[0]).toMatchObject({
      role: 'system', id: 'fixed', triggerMode: 'trigger', triggerWords: 'sky, rain', enabled: false,
    })
    expect(ccParseImport(['line'], 'entry.JSON')[0].name).toBe('entry')
    const [history] = ccParseImport({ history: [{ user: 'a', assistant: 'b' }] })
    expect(history.preset.entries.map(x => x.role)).toEqual(['user', 'assistant'])
  })

  it('retains explicit false and zero settings while applying legacy defaults', () => {
    expect(aiAntiNorm({ hint: false })).toEqual({ on: false, repair: true, resume: true, hint: false })
    expect(aiMixNorm({ mode: 'esc' })).toEqual({ mode: 'esc' })
    expect(aiThinkNorm({ level: 'unsupported' })).toEqual({ level: 'auto' })
    expect(aiFillNorm({ sysChars: 0, usrChars: 90000 })).toMatchObject({ sysChars: 0, usrChars: 60000, pos: 'chat' })
    expect(genesisNorm({ partial: false })).toMatchObject({ partial: false, toolChoice: 'named' })
    expect(meowNorm({ veto1: 'custom', force: false })).toMatchObject({ force: false, replay: true, veto1: 'custom' })
  })
})

describe('comic documents', () => {
  it('normalizes old fields, caps counts, keeps newest images and clamps selection', () => {
    const raw = {
      count: 2000, maleRule: 'old', charLora: { name: ' A ', w: 9 },
      chars: [{ id: 'legacy', desc: 'red hair' }, { name: 'other' }],
      panels: [{ req: 'standing', wear: 'old', imgAt: 99,
        imgs: [{}, ...Array.from({ length: 10 }, (_, i) => ({ url: String(i) }))] }],
    }
    const comic = cmNormData(raw, { rw: 3, rh: 4, rbase: 256 })
    expect(comic).toMatchObject({ count: 999, maleRule: 'avoid_shadow', rw: 3, rh: 4, rbase: 256,
      charLora: { name: 'A', w: 3, off: false } })
    expect(comic.chars[0]).toMatchObject({ id: 'legacy', perm: 'red hair' })
    expect(comic.panels[0]).toMatchObject({ pose: 'standing', wear: 'outfit', imgAt: 7 })
    expect(comic.panels[0].imgs).toHaveLength(CM_MAX_IMGS)
    expect(comic.panels[0].imgs[0].url).toBe('2')
    expect(cmNormData(comic)).toEqual(comic)
  })

  it('slims references and duplicate image prompts only in the output', () => {
    const full = 'data:' + 'a'.repeat(4100)
    const comic = cmNormData({ chars: [{ refImg: 'reference' }],
      panels: [{ prompt: 'frame', imgAt: 1, imgs: [
        { url: 'first', pos: 'different' }, { url: 'second', full, pos: 'frame', savedPath: 'frame.png' },
      ] }] })
    const slim = cmSlimData(comic, true, true)
    expect(slim.chars[0].refImg).toBe('')
    expect(slim.panels[0].imgAt).toBe(0)
    expect(slim.panels[0].imgs).toEqual([
      { url: 'second', full: '', seed: 0, w: 0, h: 0, took: 0, savedPath: 'frame.png' },
    ])
    expect(cmSlimData(comic).panels[0].imgs[0].pos).toBe('different')
    expect(comic.panels[0].imgs[1].full).toBe(full)
    expect(comic.chars[0].refImg).toBe('reference')
  })
})

describe('single-image layout', () => {
  const size = { w: 800, h: 1280 }
  const box = [-320, -300, 320, 300]

  it('round-trips centered yxyx and converts relative editor coordinates to pixels', () => {
    checkSize(size)
    expect(xy(box, size)).toEqual([0.125, 0.25, 0.875, 0.75])
    expect(yx(xy(box, size), size)).toEqual(box)
    expect(pixels(xy(box, size), size)).toEqual([100, 320, 700, 960])
    expect(() => checkSize({ w: 799, h: 1280 })).toThrow('16')
  })

  it('preserves style, document extensions and raw text while excluding editor-only state', () => {
    const original = {
      summary: { caption: 'A poster.' }, extra: 42,
      items: [{ label: 'text', text: 'Lake', bbox: box, caption: LAYOUT_LOOKS.text.title[1] + ' Gold.' }],
    }
    const page = parseSingleLayout('prefix ' + JSON.stringify(original) + ' suffix', size)
    expect(page.layers[0].look).toBe('title')
    expect(page.layers[0].raw.caption).toBe('Gold.')
    markDraft(page)
    expect(JSON.parse(compileSingleLayout(page, size))).toEqual({
      ...original, bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx',
    })
    page.layers[0].box![0] = -0.1
    expect(page.layers[0].initial?.box?.[0]).toBe(0.125)
    expect(() => compileSingleLayout(page, size)).toThrow('超出画布')
    page.layers[0].box = null
    expect(compileSingleLayout(page, size)).not.toContain('bbox')
  })
})
