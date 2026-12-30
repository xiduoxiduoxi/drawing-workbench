import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { bindReverse } from '@/compat/reverse'
import { ReversePanel } from '@/features/reverse/ReversePanel'
import { bootPage, disposePage, page } from '../legacyPage'

const fixture = {
  summary: { caption: 'Original.' },
  items: [{ label: 'object', caption: 'Red lantern.' }],
}
const byId = (id: string) => document.getElementById(id)!
const panel = () => within(byId('drawerRev'))
const raw = () => byId('revOut') as HTMLTextAreaElement
const send = () => byId('btnRevSendMain') as HTMLButtonElement
const wb = (): {
  ST: { caption: string; override: string; neg: string[] }
  cfg: { ai: unknown; cfx: unknown; ctx: unknown }
  revOut(): string
  revShowJson(value: unknown): void
  revClear(): void
  revLoadSrc(src: string, name: string): Promise<void>
  revGo(): Promise<boolean | void>
  currentSize(): { w: number; h: number }
  revRewrite(): Promise<void>
  flushSave(): void
} => Reflect.get(page, 'WB')

const api = (key: string) => Reflect.get(page, key)
const request = () => byId('revReq') as HTMLTextAreaElement
const image = { url: 'compressed.jpg', name: 'test', w: 1024, h: 1024 }
let realDraw: () => Promise<void>
const chat = vi.fn()
const draw = vi.fn(() => ({ caption: wb().ST.caption, neg: wb().ST.neg, ...wb().currentSize() }))
const copy = vi.fn()
let sync: ReturnType<typeof bindReverse>
beforeAll(() => {
  page.localStorage.setItem('wb_cfg', JSON.stringify({
    ctx: { current: 'A', presets: { A: { dialect: 'moss', entries: [], mossJson: true } } },
  }))
  bootPage()
  realDraw = api('generateImage')
  Object.assign(page, {
    chatWithTools: chat, generateImage: draw, ccCopyText: copy,
    revDecode: async () => ({ url: 'compressed.jpg', name: 'test', w: 1024, h: 1024 }),
  })
})
beforeEach(() => {
  chat.mockReset()
  draw.mockClear()
  wb().revClear()
  request().value = ''
  Object.assign(page, { revDecode: async () => image })
  page.openDrawerByView('rev')
  sync = bindReverse(page, raw())
  render(<ReversePanel sync={sync} raw={raw()} zoomRoot={byId('revZoomRoot')} />)
})
afterEach(() => {
  cleanup()
  sync.dispose()
  page.openDrawerByView('work')
})
afterAll(disposePage)

it('draws once with the accepted reverse result and never reuses it on failure or interruption', async () => {
  const start = () => fireEvent.click(byId('btnRevGo'))
  const caption = JSON.stringify(fixture)
  const result = { type: 'finish', data: { caption, negative: ['dust'], size: '1280x720' } }
  await act(async () => wb().revLoadSrc('source.png', 'test'))
  chat.mockResolvedValueOnce(result)
  await act(async () => { start() })
  expect(draw).toHaveBeenCalledOnce()
  const shot = draw.mock.results[0].value
  expect(shot.caption).toBe(caption)
  expect(shot.neg).toContain('dust')
  expect(shot).toMatchObject({ w: 1024, h: 1024 })

  chat.mockRejectedValueOnce(new Error('offline'))
  await act(async () => { start() })
  for (const response of [{ type: 'finish', data: { caption: '' } }, { type: 'text', text: 'No description' }]) {
    chat.mockResolvedValueOnce(response)
    await act(async () => { start() })
  }
  chat.mockResolvedValueOnce(result)
  await act(async () => { start(); start() })
  chat.mockResolvedValueOnce(result)
  await act(async () => { start(); wb().revClear() })
  expect(draw).toHaveBeenCalledOnce()
})

it('keeps one #revOut synchronized with both modes, copy and a send from comic, preserving isolation', () => {
  expect(send().disabled).toBe(true)
  const original = raw()
  const { cfg, ST } = wb()
  const settings = () => JSON.stringify([cfg.ai, cfg.cfx, cfg.ctx])
  const saved = settings()
  Object.assign(ST, { caption: 'Main', override: 'override', neg: ['existing'] })
  act(() => {
    page.openDrawerByView('comic')
    page.openDrawerByView('rev')
    wb().revShowJson(fixture)
  })
  expect(send().disabled).toBe(false)
  fireEvent.change(panel().getByLabelText('summary.caption'), { target: { value: 'Edited.' } })
  const edited = JSON.stringify({ ...fixture, summary: { caption: 'Edited.' } })
  expect(document.querySelectorAll('#revOut')).toHaveLength(1)
  expect(raw()).toBe(original)
  expect(raw().value).toBe(edited)
  expect(wb().revOut()).toBe(edited)
  fireEvent.click(byId('btnRevCopy'))
  expect(copy).toHaveBeenCalledWith(edited, 'JSON 已复制')
  fireEvent.click(panel().getByText('源码'))
  const next = edited.replace('Edited.', 'Final.')
  fireEvent.change(panel().getByLabelText('JSON 源码'), { target: { value: next } })
  expect(raw().value).toBe(next)
  expect(wb().revOut()).toBe(next)
  expect(ST.caption).toBe('Main')
  fireEvent.click(panel().getByText('分块'))
  expect(panel().getByDisplayValue('Final.')).toBeTruthy()
  fireEvent.click(send())
  wb().flushSave()
  expect(ST).toMatchObject({ caption: next, override: '', neg: ['existing'] })
  expect((byId('mossCaption') as HTMLTextAreaElement).value).toBe(next)
  expect(JSON.parse(page.localStorage.getItem('wb_work')!).caption).toBe(next)
  expect(page.__WB_TOPBAR_SYNC__!.getSnapshot()).toMatchObject({ mainView: 'work', activeDrawer: null })
  expect(byId('toast').textContent).toBe('已送入主工作台')
  expect(settings()).toBe(saved)
})

it('uses the edited snapshot for layout and rewrite and retains edits on both versions', async () => {
  chat.mockResolvedValueOnce({ type: 'finish', data: { caption: JSON.stringify(fixture), negative: ['dust'] } })
  await act(async () => {
    await wb().revLoadSrc('source.png', 'test')
    await wb().revGo()
  })
  fireEvent.change(panel().getByLabelText('summary.caption'), { target: { value: 'Layout edit' } })
  const snapshot: () => { cap: string } = Reflect.get(page, 'revCurrentSnap')
  expect(snapshot().cap).toBe(raw().value)
  chat.mockResolvedValueOnce({ type: 'finish', data: { caption: JSON.stringify(fixture) } })
  await act(async () => wb().revRewrite())
  expect(JSON.stringify(chat.mock.calls[1][0])).toContain('Layout edit')
  fireEvent.change(panel().getByLabelText('items[0].caption'), { target: { value: 'Rewritten lantern' } })
  fireEvent.click(byId('btnRevVer'))
  expect(panel().getByDisplayValue('Layout edit')).toBeTruthy()
  fireEvent.click(byId('btnRevVer'))
  expect(panel().getByDisplayValue('Rewritten lantern')).toBeTruthy()
  wb().ST.neg = []
  fireEvent.click(send())
  expect(wb().ST.neg).toContain('dust')
  expect(wb().ST.caption).toContain('Rewritten lantern')
})

it.each([
  { type: 'finish', data: { caption: JSON.stringify(fixture) } },
  { type: 'finish', data: { caption: JSON.stringify(fixture), negative: [] } },
  { type: 'text', text: JSON.stringify(fixture) },
])('starts fresh negatives for a new reference, including after edit and send ($type)', async response => {
  wb().ST.neg = ['eyelashes']
  chat.mockResolvedValueOnce(response)
  await act(async () => {
    await wb().revLoadSrc('source.png', 'test')
    await wb().revGo()
  })
  const current = wb().ST.neg.slice()
  expect(current).toContain('worst quality')
  expect(current).not.toContain('eyelashes')
  fireEvent.change(panel().getByLabelText('summary.caption'), { target: { value: 'Edited again' } })
  wb().ST.neg = ['another scene']
  fireEvent.click(send())
  expect(wb().ST.neg).toEqual(current)
})

it('lets an explicit empty list clear same-image negatives and keeps each version independent', async () => {
  const caption = JSON.stringify(fixture)
  chat.mockResolvedValueOnce({ type: 'finish', data: { caption, negative: ['dust'] } })
    .mockResolvedValueOnce({ type: 'finish', data: { caption, negative: [] } })
  await act(async () => {
    await wb().revLoadSrc('source.png', 'test')
    await wb().revGo()
    await wb().revRewrite()
  })
  expect(wb().ST.neg).not.toContain('dust')
  fireEvent.click(byId('btnRevVer'))
  expect(wb().ST.neg).toContain('dust')
  fireEvent.click(byId('btnRevVer'))
  expect(wb().ST.neg).not.toContain('dust')
  const { sys, tools } = chat.mock.calls[1][2]
  expect(sys).toContain('MOSS-Image Visual Recaptioner')
  expect(sys).toContain('fine, smooth, close-fitting matte surface')
  expect(sys).toContain('sheerness separately')
  expect(sys).not.toContain('slightly richer finish')
  expect(tools[0].function.parameters.properties.negative.description).toContain('[]')
  const feedback = chat.mock.calls[1][0].at(-1).content[0].text
  expect(feedback).toContain('return the caption unchanged')
  expect(feedback).not.toContain('genuine full rewrite')
})

it('zooms the original independently of replacement and isolates Escape and click dismissal', async () => {
  const picker = vi.spyOn(byId('revFile'), 'click').mockImplementation(() => {})
  await act(async () => wb().revLoadSrc('original.png', 'test'))
  fireEvent.click(byId('revDrop'))
  expect(picker).toHaveBeenCalledOnce()
  const zoom = panel().getByLabelText('放大参考图')
  fireEvent.click(zoom)
  expect(panel().getByAltText('参考图').getAttribute('src')).toBe('original.png')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(panel().queryByLabelText('参考图预览')).toBeNull()
  expect(byId('drawerRev').classList.contains('on')).toBe(true)
  fireEvent.click(zoom)
  fireEvent.click(panel().getByAltText('参考图'))
  expect(panel().queryByLabelText('参考图预览')).toBeNull()
  expect(picker).toHaveBeenCalledOnce()
  fireEvent.click(byId('btnRevClear'))
  expect(panel().queryByLabelText('放大参考图')).toBeNull()
  expect(send().disabled).toBe(true)
})

it('keeps the target for boxes, version changes and send, and honours explicit pixel requests', async () => {
  Object.assign(page, { revDecode: async () => ({ ...image, w: 848, h: 1440 }) })
  const edge = { ...fixture.items[0], bbox: [-680, -400, 680, 400] }
  const caption = { ...fixture, items: [edge] }
  chat.mockResolvedValueOnce({ type: 'finish', data: { caption, size: '720x1280' } })
    .mockResolvedValueOnce({ type: 'text', text: JSON.stringify({ caption, size: '800x1360', negative: ['dust'] }) })
  await act(async () => {
    await wb().revLoadSrc('one', 'test')
    await wb().revGo()
  })
  expect(chat.mock.calls[0][0][0].content[0].text).toContain('Target canvas: 800x1360')
  expect(wb().currentSize()).toMatchObject({ w: 800, h: 1360 })
  expect(JSON.parse(wb().ST.caption).items[0]).toEqual(edge)
  request().value = '画布改成 848×1440'
  await act(async () => wb().revRewrite())
  expect(chat.mock.calls[1][0][0].content).toContain('Target canvas: 848x1440')
  expect(wb().currentSize()).toMatchObject({ w: 848, h: 1440 })
  expect(wb().ST.neg).toContain('dust')
  fireEvent.click(byId('btnRevVer'))
  expect(wb().currentSize()).toMatchObject({ w: 800, h: 1360 })
  fireEvent.click(byId('btnRevVer'))
  act(() => api('applySizeWH')(720, 1280))
  const dialog = byId('layoutDialog') as HTMLDialogElement
  Object.assign(dialog, {
    showModal() { dialog.open = true },
    close() { dialog.open = false },
  })
  fireEvent.click(byId('btnRevLayout'))
  expect(dialog.querySelector<HTMLInputElement>('[data-field="book.w"]')?.value).toBe('848')
  expect(dialog.querySelector<HTMLInputElement>('[data-field="book.h"]')?.value).toBe('1440')
  fireEvent.click(dialog.querySelector('[data-do="close"]')!)
  fireEvent.click(send())
  expect(wb().currentSize()).toMatchObject({ w: 848, h: 1440 })
  expect(api('revTargetSize')(image, '比例 16:9')).toMatchObject({ w: 1280, h: 720 })
})

it('handles bare, wrapped and tool layouts identically and rejects non-deliveries in UI and Agent', async () => {
  await act(async () => wb().revLoadSrc('one', 'test'))
  const agent = { image, requirement: 'test', size: image }
  const run = async () => act(async () => { fireEvent.click(byId('btnRevGo')) })
  for (const data of [{ ...fixture, negative: ['dust'] }, { caption: fixture, negative: ['dust'] },
    { caption: JSON.stringify(fixture), negative: ['dust'] }]) {
    expect(JSON.parse(api('mossPickCaption')(JSON.stringify(data)))).toEqual(fixture)
    chat.mockResolvedValueOnce({ type: 'text', text: JSON.stringify(data) })
    await run()
    expect(JSON.parse(wb().ST.caption)).toEqual(fixture)
    expect(wb().ST.neg).toContain('dust')
    chat.mockResolvedValueOnce({ type: 'finish', data })
    await expect(api('revGo')(agent)).resolves.toMatchObject({ caption: JSON.stringify(fixture), neg: expect.arrayContaining(['dust']) })
  }
  for (const caption of ['No description', 'I cannot fulfill this request.', '[object Object]',
    '{broken "caption":"A simple black cat." garbage "caption":"A dull red wall."',
    'Plain prose without the required structure.', '{"summary":{"caption":"Broken', { summary: { caption: 'No description' }, items: fixture.items }]) {
    chat.mockResolvedValue({ type: 'finish', data: { caption } })
    await run()
    await expect(api('revGo')(agent)).rejects.toThrow()
  }
  await act(async () => wb().revRewrite())
  expect(draw).toHaveBeenCalledTimes(3)
  expect(JSON.parse(wb().ST.caption)).toEqual(fixture)
})

it('repairs structural punctuation before backtracking and recovers a truncated caption after analysis', async () => {
  const parse = api('antiParseArgs')
  const caption = JSON.stringify(fixture)
  const args = JSON.stringify({ analysis: 'Verified “quotes” ,} and ,]', caption, negative: ['dust'] })
  expect((await parse({ caption: fixture })).args.caption).toEqual(fixture)
  expect((await parse(args.slice(0, -1))).args).toEqual(JSON.parse(args))
  const result = await parse(args.slice(0, -1) + ',}')
  expect(result.args).toEqual(JSON.parse(args))
  const partial = JSON.stringify({ analysis: 'Checked.', caption }).slice(0, -2)
  expect((await parse(partial)).args).toEqual({ analysis: 'Checked.', caption })
  const incomplete = partial.slice(0, -6)
  expect((await parse(incomplete)).args.caption).toContain('Red lantern')
})

it('accepts a repairable partial shot, reports incompatible boxes and restores missing closing braces', async () => {
  const caption = { ...fixture, shot: { action: 'Still.' }, bbox_format: 'xyxy',
    items: [{ ...fixture.items[0], bbox: [-12, -10, 22, 30] }] }
  chat.mockResolvedValueOnce({ type: 'finish', data: { caption } })
  await act(async () => {
    await wb().revLoadSrc('one', 'test')
    await wb().revGo()
  })
  expect(JSON.parse(wb().ST.caption)).toEqual({ ...fixture, shot: caption.shot })
  expect(byId('revMsg').textContent).toContain('坐标系或格式不匹配')
  chat.mockResolvedValueOnce({ type: 'text', text: JSON.stringify(fixture).slice(0, -1) })
  await act(async () => { await wb().revRewrite() })
  expect(JSON.parse(wb().ST.caption)).toEqual(fixture)
})

it('ignores late image loads, cancellation and same-turn replacement during rewrite', async () => {
  let resolve!: (value: typeof image) => void
  const first = new Promise<typeof image>(done => { resolve = done })
  const next = { ...image, name: 'latest' }
  Object.assign(page, { revDecode: (src: string) => src === 'first' ? first : next })
  await act(async () => {
    const pending = wb().revLoadSrc('first', '')
    await wb().revLoadSrc('second', '')
    resolve(image)
    await pending
    wb().revShowJson(fixture)
  })
  expect(byId('revMeta').textContent).toContain('latest')
  const change = { type: 'finish', data: { caption: { ...fixture, summary: { caption: 'Stale.' } } } }
  chat.mockResolvedValue(change)
  await act(async () => {
    const task = wb().revRewrite()
    api('aiStopNow')('revRw')
    await task
  })
  expect(JSON.parse(raw().value)).toEqual(fixture)
  await act(async () => { await Promise.all([wb().revRewrite(), wb().revLoadSrc('third', '')]) })
  expect(raw().value).toBe('')
  expect(wb().ST.caption).not.toContain('Stale.')
})

it('filters the draft against edits and keeps only effective scene negatives', async () => {
  chat.mockResolvedValueOnce({ type: 'finish', data: { caption: fixture, negative: ['dust', 'blurry', 'eyes', 'anime'] } })
    .mockResolvedValueOnce({ type: 'finish', data: { caption: fixture } })
  await act(async () => {
    await wb().revLoadSrc('one', 'test')
    await wb().revGo()
  })
  fireEvent.change(panel().getByLabelText('summary.caption'), { target: { value: 'Visible eyes, bokeh.' } })
  await act(async () => wb().revRewrite())
  const history = chat.mock.calls[1][0]
  expect(history.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user'])
  expect(history[1].content.split('Current negative tags:\n')[1]).toBe('dust')
  expect(history[2].content[1].image_url.url).toBe(image.url)
  expect(wb().ST.neg).toContain('dust')
  expect(wb().ST.neg).not.toContain('blurry')
})

it('isolates reverse rules from writing defaults, always entries and prefaces without editing presets', async () => {
  const ctx = api('WB').cfg.ctx
  const saved = structuredClone(ctx)
  const preset = api('ctxCurPreset')()
  Object.assign(ctx, { on: true, head: true, tail: true, user: true })
  Object.assign(preset, {
    defaultOn: false, mossPrompt: 'WRITING_TEMPLATE', preface: 'WRITING_PREFACE', jailPrompt: 'CUSTOM_ROLE',
    entries: [
      { role: 'system', triggerMode: 'always', content: 'WRITING_ALWAYS' },
      { role: 'assistant', triggerMode: 'always', content: 'WRITING_EXAMPLE' },
      { role: 'system', triggerMode: 'trigger', triggerWords: 'boots', content: 'MATCHED_SYSTEM' },
      { role: 'user', triggerMode: 'trigger', triggerWords: 'boots', content: 'MATCHED_USER' },
      { role: 'system', triggerMode: 'trigger', triggerWords: 'sidebar', content: 'WRITING_SIDEBAR' },
    ],
  })
  const config = JSON.stringify(ctx)
  const mainReq = byId('req') as HTMLTextAreaElement
  const previous = mainReq.value
  mainReq.value = 'sidebar'
  request().value = 'boots'
  const caption = { summary: { caption: 'One reclining figure on a plain white backdrop.' },
    items: [{ label: 'character', caption: 'Two raised black boots. Blue eyes fully visible.' }] }
  let system = '', history = ''
  chat.mockImplementation((messages, _label, opts) => {
    system = opts.sys || api('buildSystem')()
    history = JSON.stringify([...api('ctxAssistantMessages')(), ...messages])
    return { type: 'finish', data: { caption, negative: ['covered eyes', 'anime', 'fused boots'] } }
  })
  try {
    await act(async () => { await wb().revLoadSrc('boots', 'test'); await wb().revGo() })
    expect(system).toContain('CUSTOM_ROLE')
    expect(system.match(/MATCHED_SYSTEM/g)).toHaveLength(1)
    expect(system).toContain('MOSS-Image Visual Recaptioner')
    expect(system).toContain('## Evidence')
    expect(history).toContain('MATCHED_USER')
    expect(history).not.toContain('Describe what covers the face')
    expect(history.split('Target canvas:').at(-1)).not.toContain('facial coverage')
    expect(system + history).not.toMatch(/WRITING_|takes precedence over/)
    for (const phrase of ['character illustration', 'anime illustration', 'viewer\'s left', 'her left sleeve',
      'without ...', 'with no ...', 'Each repetition must add new information', 'confirmed characters',
      'entirely illegible', 'Create no text item', 'obsolete features replaced by the Request']) {
      expect(system).toContain(phrase)
    }
    expect(api('rulesMossJsonRev')()).not.toMatch(/\bboots?\b|dotted shadows/i)
    expect(system).not.toMatch(/remnants of requested edits|Never describe an erect/)
    expect(wb().ST.neg).toContain('fused boots')
    expect(wb().ST.neg).not.toContain('covered eyes')
    expect(wb().ST.neg).not.toContain('anime')
    await act(async () => wb().revRewrite())
    const props = chat.mock.calls[1][2].tools[0].function.parameters.properties
    expect(Object.keys(props).slice(0, 2)).toEqual(['analysis', 'caption'])
    expect(props.analysis.description).toContain('1–2')
    expect(props.negative.description).toContain('style-neutral')
    expect(history).toContain('unverified candidate')
    expect(JSON.stringify(ctx)).toBe(config)
    expect(api('buildSystem')()).toContain('WRITING_ALWAYS')
    expect(api('ctxPrefaceText')()).toBe('WRITING_PREFACE')
  } finally {
    mainReq.value = previous
    api('WB').cfg.ctx = saved
  }
})

it('records the captured reverse request on the actual queue and blocks workflow replay', async () => {
  const cfg = api('WB').cfg
  const original = { ...cfg.comfy }
  const main = byId('req') as HTMLTextAreaElement
  const previous = main.value
  const run = api('runGenJob')
  const job = vi.fn().mockResolvedValue(undefined)
  chat.mockResolvedValue({ type: 'finish', data: { caption: fixture } })
  try {
    main.value = 'sidebar request'
    request().value = 'reverse request'
    Object.assign(page, { runGenJob: job, generateImage: realDraw })
    await act(async () => wb().revLoadSrc('one', 'test'))
    await act(async () => {
      fireEvent.click(byId('btnRevGo'))
      request().value = 'later edit'
    })
    expect(job).toHaveBeenCalled()
    expect(job.mock.calls[0][0].shot).toMatchObject({ req: 'reverse request', lock: '' })
    job.mockClear()
    Object.assign(cfg.comfy, { arch: 'workflowReplay', workflow: '{}' })
    Object.assign(page, { generateImage: draw })
    await act(async () => { fireEvent.click(byId('btnRevGo')) })
    expect(draw).not.toHaveBeenCalled()
    expect(byId('revMsg').textContent).toContain('跳过自动出图')
    expect(main.value).toBe('sidebar request')
  } finally {
    Object.assign(page, { generateImage: draw, runGenJob: run })
    cfg.comfy = original
    main.value = previous
  }
})

it('reports the read-only page revision and only changes the template for new MOSS-SFT presets', async () => {
  const snapshot = () => ({ revision: 'draft-v1' })
  const cfg = api('WB').cfg
  const original = cfg.fixed
  const legacy = { ...original, negOn: true, neg: 'blurry, text, signature' }
  try {
    cfg.fixed = legacy
    expect(await api('agentQuery')({ mode: 'state' }, snapshot)).toMatchObject({
      revision: 'draft-v1', rev_prompt_rev: '2026-12-30-v2', settings: { fixed_negative: legacy.neg },
    })
    const template = api('cfxMossSftPreset')('new', true).fixed.neg.split(', ')
    expect(template).toContain('signature')
    expect(template).not.toContain('blurry')
    expect(template).not.toContain('text')
    expect(cfg.fixed.neg).toBe('blurry, text, signature')
  } finally { cfg.fixed = original }
})
