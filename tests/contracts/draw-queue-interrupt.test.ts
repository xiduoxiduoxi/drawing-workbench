import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { bootPage, disposePage, page } from '../legacyPage'

type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>
type Row = { pos: string; neg?: string; label?: string }
type Agent = { positive: string; negative: string; background: boolean; settings?: object; plan?: object }
type QueueItem = { id: string; seed: number; status: string; label: string }
type Shot = { full: string; meta: Row & { seed: number; sampleStage?: number; savedPath?: string } }
type WB = {
  cfg: {
    cfx: { current: string }
    params: { steps: number; cfg: number; batch: number; w: number; h: number }
    comfy: { workflow: string; sel: string; loras: { name: string; w: number }[]; arch: string; base: string }
    charLora: { name: string; w: number }; charLock: string; seed: number; seedLock: boolean
    fixed: { negOn: boolean; neg: string }; save: { on: boolean; dir: string; sub?: boolean }
  }
  ST: { override: string; neg: string[] }
  comfy: { ok: boolean }
  generateImage(opts?: { queue?: Row[]; agent?: Agent; reverseRequest?: string }): Promise<{ url: string; seed: number }[] | undefined>
  genQueueState(): { running: QueueItem | null; queued: QueueItem[]; owner: string; busy: boolean }
  abortGen(): void
  abortAllGen(): void
  cancelGenJob(id: string): void
  comfyRunOne(opts: Row): Promise<unknown>
  comfyAbortCurrent(owner: string): void
  defWorkflow(pos: string, neg: string, seed: number, batch: number): Graph
  shotsAsItems(): Shot[]
  lbNow(): Shot
  history: { meta: Row }[]
  logs: { meta: { k: string; v: string }[]; ok: boolean }[]
}

let wb: WB
const el = (sel: string) => document.querySelector<HTMLElement>(sel)!
const click = (sel: string) => el(sel).click()
const all = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel))
const key = (key: string, shiftKey = false) => document.activeElement!.dispatchEvent(
  new page.KeyboardEvent('keydown', { key, ctrlKey: key === 'Enter', shiftKey, bubbles: true, cancelable: true }))
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const state = () => wb.genQueueState()
const json = (data: unknown) => Response.json(data)
const prompts: Graph[] = []
const requests: { url: string; data: Record<string, unknown>; signal?: AbortSignal | null }[] = []
const posts = (path: string) => requests.filter(r => r.url.endsWith(path))
const result = (id: string) => json({ [id]: { outputs: { 11: { images: [{ filename: id + '.png' }] } } } })
let history: (id: string) => Response | Promise<Response>
let save: () => Response | Promise<Response>
let submit: (id: string) => Response | Promise<Response>
let serverQueue: () => Response
let socket: Socket
class Socket {
  readyState = 1
  onmessage?: (event: { data: string }) => void
  onopen?: () => void
  constructor() { socket = this; Promise.resolve().then(() => this.onopen?.()) }
  emit(type: string, data: object) { this.onmessage?.({ data: JSON.stringify({ type, data }) }) }
  close() {}
}

beforeAll(async () => {
  vi.useFakeTimers()
  Object.assign(page, { setTimeout, clearTimeout, setInterval, clearInterval, WebSocket: Socket })
  // jsdom has no image decoder. Retain each captured URL in the stub thumbnail.
  let decoded = ''
  Object.assign(page, { Image: class {
    src = ''
    width = 64
    height = 64
    async decode() { decoded = this.src }
  } })
  Object.assign(page.HTMLCanvasElement.prototype, {
    getContext: () => ({ drawImage() {} }),
    toDataURL: () => 'data:image/jpeg;base64,' + btoa(decoded),
  })
  bootPage()
  wb = Reflect.get(page, 'WB')
  await tick(500) // Let the silent startup probe finish against bootPage's offline stub.
  page.fetch = async (input, init) => {
    const url = String(input)
    const data = JSON.parse(String(init?.body || '{}'))
    requests.push({ url, data, signal: init?.signal })
    if (url.includes('/object_info/')) return json({})
    if (url.endsWith('/prompt')) {
      prompts.push(data.prompt)
      return submit('p' + prompts.length)
    }
    if (url.includes('/history/')) return history(url.split('/').pop()!)
    if (url.endsWith('/__wb_save')) return save()
    if (url.endsWith('/queue') && !init?.method) return serverQueue()
    if (url.endsWith('/interrupt') || url.endsWith('/queue')) return json({})
    throw new Error(url)
  }
})
afterAll(() => { disposePage(); vi.useRealTimers() })

beforeEach(() => {
  expect(state().busy).toBe(false)
  page.__WB_COMPARE_SYNC__!.close()
  click('#btnClearImgs')
  wb.history.length = wb.logs.length = requests.length = prompts.length = 0
  wb.comfy.ok = true
  Object.assign(wb.cfg.comfy, {
    mode: 'local', base: 'http://localhost:8188', arch: 'mossSft', sel: 'unet:baseA', clip: 'clipA', vae: 'vaeA',
    workflow: '', loras: [], pass2: null, sampler: 'euler', scheduler: 'simple',
  })
  Object.assign(wb.cfg.params, { w: 512, h: 768, steps: 12, cfg: 0, batch: 1 })
  Object.assign(wb.cfg, { charLock: '', charLora: { name: '', w: 1 }, seedLock: false, save: { on: false } })
  Object.assign(wb.cfg.fixed, { negOn: false })
  Object.assign(wb.ST, { override: 'first', neg: ['blur'] })
  history = result
  save = () => json({ saved: ['D:/A/first.png'] })
  submit = prompt_id => json({ prompt_id })
  serverQueue = () => json({})
})

it('enqueues clicks, both AI actions and modified Enter while drawing, never stops on Escape', async () => {
  const original = Reflect.get(page, 'genPrompt')
  const ai = vi.fn(async (follow: boolean) => {
    wb.ST.override = follow ? 'follow' : 'both'
    page.eval('lastPromptOk = true')
  })
  Reflect.set(page, 'genPrompt', ai)
  try {
    expect(el('#btnAbortAll').hidden).toBe(true)
    click('#btnGenImage')
    click('#btnGenImage')
    key('Enter')
    key('Enter', true)
    await tick()
    click('#btnBoth')
    await tick()
    click('[data-request="follow"]')
    click('#btnFollowBoth')
    await tick()
    page.eval('aiBusy = true')
    click('#btnBoth')
    click('#btnFollowBoth')
    page.eval('aiBusy = false')
    expect(ai.mock.calls.flat()).toEqual([false, false, true])
    expect(el('#btnGenImage').textContent).toBe('出图')
    expect(el('#btnGenImage').matches(':enabled.go:not(.danger)')).toBe(true)
    expect(all('.shot-job.is-running')).toHaveLength(1)
    expect(el('#stageInfo').textContent).toContain('排队 5')
    expect(el('#stagePh').classList.contains('hidden')).toBe(true)
    key('Escape')
    await tick()
    expect(posts('/interrupt')).toHaveLength(0)
    expect(prompts).toHaveLength(1)
    expect(el('#btnAbortAll').hidden).toBe(false)
    await tick(6000)
    expect(prompts.map(p => p[6].inputs.text)).toEqual(['first', 'first', 'first', 'both', 'both', 'follow'])
    expect(el('#btnAbortAll').hidden).toBe(true)
  } finally {
    Reflect.set(page, 'genPrompt', original)
    page.eval('aiBusy = lastPromptOk = false')
    click('[data-request="new"]')
  }
})

it('stores the reverse request in history, including an empty request, without changing regular jobs', async () => {
  const input = el('#req') as HTMLTextAreaElement
  const original = input.value
  try {
    input.value = 'main request'
    wb.cfg.charLock = 'main lock'
    const jobs = [wb.generateImage({ reverseRequest: 'red boots' }), wb.generateImage({ reverseRequest: '' }), wb.generateImage()]
    await tick(6000)
    await Promise.all(jobs)
    expect(wb.history.map(row => row.meta)).toMatchObject([
      { req: 'main request', lock: 'main lock' }, { req: '', lock: '' }, { req: 'red boots', lock: '' },
    ])
  } finally { input.value = original }
})

it('keeps the queued preset name in the preview, history and PNG metadata after switching presets', async () => {
  const { cfx } = wb.cfg
  const original = cfx.current
  const names = ['暖光 <b>A</b> & B', '冷光']
  try {
    const jobs = names.map(name => {
      cfx.current = name
      return wb.generateImage()
    })
    cfx.current = original
    await tick(2200)
    await Promise.all(jobs)
    for (const [i, name] of names.entries()) {
      expect(posts('/prompt')[i].data.extra_data).toEqual({ extra_pnginfo: { wb_cfx_preset: name } })
      expect(wb.history[1 - i].meta).toMatchObject({ preset: name })
      click('#imgs [data-shot="' + i + '"] img')
      expect(el('#lbInfo .lb-preset').textContent).toBe('预设 ' + name)
      expect(el('#lbInfo .lb-preset').childElementCount).toBe(0)
      expect(el('#lbInfo .lb-model').textContent).toContain('baseA')
      click('#lbClose')
    }
  } finally {
    cfx.current = original
  }
})

it('freezes prompt, negative, model, LoRAs, dimensions, seed, save destination and log metadata per click', async () => {
  const { cfg } = wb
  cfg.params.batch = 2
  cfg.comfy.loras.push({ name: 'style', w: .3 })
  cfg.charLora = { name: 'hero', w: .7 }
  cfg.charLock = 'first, red hair'
  wb.ST.override = 'First (Winter Vale), Winter Vale, red hair'
  cfg.fixed.negOn = true
  cfg.fixed.neg = 'fog'
  cfg.save = { on: true, dir: 'D:/A', sub: true }
  ;(el('#req') as HTMLTextAreaElement).value = 'old request'
  const batch = wb.generateImage()
  const first = state()
  expect(Object.isFrozen(first.queued[0])).toBe(true)
  expect(first.running!.seed).not.toBe(first.queued[0].seed)
  expect((el('#seed') as HTMLInputElement).value).toBe(String(first.queued[0].seed))
  Object.assign(cfg.params, { w: 896, h: 640, steps: 22, cfg: 2, batch: 7 })
  Object.assign(cfg.comfy, { sel: 'unet:baseB', sampler: 'heun', scheduler: 'normal', base: 'http://localhost:8999' })
  cfg.comfy.loras[0].w = .9
  cfg.charLora.name = 'new hero'
  cfg.charLock = 'second, blue hair'
  cfg.fixed.neg = 'new negative'
  cfg.save.dir = 'D:/B'
  cfg.seedLock = true
  cfg.seed = 123
  wb.ST.override = 'Second (Summer Vale), Summer Vale, blue hair'
  ;(el('#req') as HTMLTextAreaElement).value = 'new request'
  const last = wb.generateImage()
  expect(state().queued).toHaveLength(2)
  expect(first.queued).toHaveLength(1)
  await tick(3000)
  await Promise.all([batch, last])
  expect(prompts).toHaveLength(3)
  for (const [i, seed] of [first.running!.seed, first.queued[0].seed].entries()) {
    const p = prompts[i]
    expect(p[6].inputs.text).toBe('First (Winter Vale), Winter Vale, red hair')
    expect(p[7].inputs.text).toBe('fog, blur')
    expect(p[8].inputs).toMatchObject({ width: 512, height: 768, batch_size: 1 })
    expect(p[9].inputs).toMatchObject({ seed, steps: 12, cfg: 0, sampler_name: 'euler', scheduler: 'simple' })
    expect(p[1].inputs.unet_name).toBe('baseA')
    expect(Object.values(p).filter(n => n.class_type === 'LoraLoader').map(n => n.inputs))
      .toMatchObject([{ lora_name: 'style', strength_model: .3 }, { lora_name: 'hero', strength_model: .7 }])
    expect(wb.shotsAsItems()[i].meta).toMatchObject({ req: 'old request', lock: 'first, red hair', seed })
    expect(posts('/__wb_save')[i].data).toMatchObject({ dir: 'D:/A', base: 'http://localhost:8188', sub: true })
  }
  expect(prompts[2][9].inputs).toMatchObject({ seed: 123, steps: 22, cfg: 2, sampler_name: 'heun', scheduler: 'normal' })
  expect(prompts[2][6].inputs.text).toBe('Second (Summer Vale), Summer Vale, blue hair')
  expect(prompts[2][8].inputs).toMatchObject({ width: 896, height: 640 })
  expect(posts('/__wb_save')[2].data.dir).toBe('D:/B')
  expect(wb.logs[2].meta).toContainEqual({ k: '模型', v: 'unet:baseA' })
  expect(wb.history).toHaveLength(3)
  expect(wb.shotsAsItems()[0].full).toContain('localhost:8188/view')
  await tick()
  const { items } = JSON.parse(page.localStorage.getItem('wb_local_chars')!)
  const previous = items.find((c: { tr: string }) => c.tr === 'First (Winter Vale), Winter Vale')
  const next = items.find((c: { tr: string }) => c.tr === 'Second (Summer Vale), Summer Vale')
  expect(previous.useCount).toBe(2)
  expect(atob(previous.img.split(',')[1])).toContain('localhost:8188/view?filename=p2.png')
  expect(atob(next.img.split(',')[1])).toContain('localhost:8999/view?filename=p3.png')
  expect(cfg.seed).toBe(123)
})

it('checks each queued positive for covers while submitting and keeping every image unchanged', async () => {
  const lock = 'kirisame marisa, touhou, yellow eyes, blonde hair, long hair, single braid'
  wb.cfg.charLock = lock
  const queue = [
    { pos: 'Kirisame Marisa, Touhou. Golden hair and yellow eyes.', neg: 'fog' },
    { pos: 'A tall woman with long glossy pure white hair and black wings.', neg: lock },
    { pos: '{"summary":{"caption":"kirisame marisa, touhou"},"items":[', neg: 'rain' },
  ]
  wb.cfg.charLock = ''
  const batch = wb.generateImage({ queue })
  wb.cfg.charLock = 'hakurei reimu, touhou'
  wb.ST.override = lock
  await tick(3000)
  await batch
  await tick()
  expect(prompts.map(p => ({ pos: p[6].inputs.text, neg: p[7].inputs.text }))).toEqual(queue)
  expect(wb.shotsAsItems().map(i => i.meta.pos)).toEqual(queue.map(row => row.pos))
  expect(wb.history).toHaveLength(3)
  expect(wb.cfg.charLock).toBe('hakurei reimu, touhou')
  const { items } = JSON.parse(page.localStorage.getItem('wb_local_chars')!)
  const marisa = items.find((c: { name: string }) => c.name === '雾雨魔理沙')
  expect(marisa.useCount).toBe(1)
  expect(atob(marisa.img.split(',')[1])).toContain('view?filename=p1.png')
})

it('removes a waiting row locally, interrupts only the active prompt and immediately advances FIFO', async () => {
  const queue = ['A', 'B', 'C', 'D'].map(label => ({ label, pos: label, neg: label + '-' }))
  const pending = wb.generateImage({ queue })
  queue[3].pos = 'edited'
  await tick()
  const [b, c, d] = state().queued
  click('[data-qjob="' + c.id + '"] button')
  expect(state().queued.map(q => q.id)).toEqual([b.id, d.id])
  expect(el('[data-qjob="' + d.id + '"]').textContent).toContain('第 2 位')
  expect(el('#stageInfo').textContent).toContain('排队 2')
  expect(posts('/interrupt')).toHaveLength(0)
  await tick(1000)
  expect(all('#imgs figure').map(f => f.dataset.qjob)).toEqual([b.id, d.id, undefined])
  const stop = el('.is-running button') as HTMLButtonElement
  expect(stop.textContent).toBe('中断')
  stop.click()
  expect(stop.disabled).toBe(true)
  expect(stop.textContent).toBe('中断中…')
  expect(posts('/prompt')[1].signal?.aborted).toBe(true)
  await tick()
  expect(posts('/interrupt').map(r => r.data)).toEqual([{ prompt_id: 'p2' }])
  expect(posts('/queue').map(r => r.data)).toEqual([{ delete: ['p2'] }])
  expect(state().running!.label).toBe('D')
  expect(el('#imgs > :first-child').dataset.qjob).toBe(d.id)
  await tick(1000)
  await pending
  expect(posts('/interrupt')).toHaveLength(1)
  expect(wb.shotsAsItems().map(s => s.meta.pos)).toEqual(['A', 'D'])
  expect(prompts[2][7].inputs.text).toBe('D-')
  expect(wb.logs).toHaveLength(2)
})

it('keeps finished images on stop-all, and clears only results and errors while jobs run', async () => {
  wb.cfg.params.batch = 4
  const first = wb.generateImage()
  await tick(1000)
  expect(all('[data-shot]')).toHaveLength(1)
  click('#btnAbortAll')
  expect(all('.is-queued')).toHaveLength(0)
  await tick()
  await first
  expect(wb.shotsAsItems()).toHaveLength(1)
  expect(all('.shot-job')).toHaveLength(0)
  expect(el('#stageInfo').textContent).toContain('已中断')
  expect(el('#btnAbortAll').hidden).toBe(true)
  expect(prompts).toHaveLength(2)
  const second = wb.generateImage()
  await tick()
  expect(all('#imgs figure')).toHaveLength(5)
  const active = state()
  expect(all('#imgs figure').map(f => f.dataset.qjob))
    .toEqual([active.running!.id, ...active.queued.map(q => q.id), undefined])
  click('#btnClearImgs')
  expect(state()).toEqual(active)
  expect(wb.shotsAsItems()).toHaveLength(0)
  expect(el('#stageInfo').textContent).toContain('排队 3')
  expect(all('.shot-job')).toHaveLength(4)
  wb.abortAllGen()
  await tick()
  await second
  expect(posts('/queue').map(r => r.data)).toEqual([{ delete: ['p2'] }, { delete: ['p3'] }])
  expect(el('#stagePh').classList.contains('hidden')).toBe(false)
  click('#btnClearImgs')
  expect(el('#stageInfo').textContent).toBe('还没开始')
})

it('shows exact errors as text and continues after each failure, including invalid custom workflows', async () => {
  const raw = '<b>not HTML</b>\n' + 'trace '.repeat(1000) + '\n  end  '
  submit = id => id === 'p1' ? new Response(raw, { status: 400 }) : json({ prompt_id: id })
  history = id => id === 'p2' ? json({ [id]: { status: { status_str: 'error',
    messages: [['execution_error', { exception_message: raw }]] } } }) : result(id)
  wb.cfg.comfy.workflow = '{'
  void wb.generateImage()
  wb.cfg.comfy.workflow = ''
  const batch = wb.generateImage({ queue: [{ pos: 'http' }, { pos: 'history' }, { pos: 'ok' }] })
  await tick(1000)
  expect(all('.job-error')).toHaveLength(3)
  expect(el('#imgs > :first-child').classList.contains('is-running')).toBe(true)
  expect(all('.job-error').slice(1).map(e => e.textContent)).toEqual([raw, raw])
  expect(all('.job-error b')).toHaveLength(0)
  click('.is-error button')
  expect(all('.is-error')).toHaveLength(2)
  click('#btnClearImgs')
  expect(all('.is-error')).toHaveLength(0)
  expect(state().busy).toBe(true)
  await tick(1000)
  await batch
  expect(wb.shotsAsItems()[0].meta.pos).toBe('ok')
  expect(wb.logs.filter(l => !l.ok)).toHaveLength(3)
})

it('shows live two-pass progress and prepends the next result without mixing comparison indices', async () => {
  Object.assign(wb.cfg.comfy, { pass2: { enabled: true, saveFirst: true, seed: 77 } })
  const batch = wb.generateImage()
  Object.assign(wb.cfg.comfy, { pass2: null })
  const later = wb.generateImage()
  history = id => id === 'p1' ? json({ p1: { outputs: {
    11: { images: [{ filename: 'final.png' }] }, p2_first: { images: [{ filename: 'early.png' }] },
  } } }) : result(id)
  await tick()
  const emit = (type: string, node: string, value?: number) => socket.emit(type, { prompt_id: 'p1', node, value, max: 12 })
  emit('executing', '1')
  expect(el('.is-running').textContent).toContain('加载模型')
  emit('executing', '9')
  emit('progress', '9', 3)
  await tick(250)
  emit('progress', '9', 6)
  expect(el('.is-running').textContent).toMatch(/一采.*6\/12.*(步\/秒|秒\/步)/)
  expect(el('.is-running .progress i').style.width).toBe('50%')
  emit('executing', 'p2_sample')
  emit('progress', 'p2_sample', 1)
  expect(el('.is-running').textContent).toContain('二采')
  click('.is-queued')
  expect(el('#lightbox').classList.contains('on')).toBe(false)
  await tick(750)
  await batch
  expect(all('#imgs figure').map(f => f.dataset.shot)).toEqual([undefined, '0', '1'])
  expect(wb.shotsAsItems().map(s => s.meta.sampleStage)).toEqual([1, 2])
  click('[data-shot="1"] img')
  expect(wb.lbNow().full).toContain('final.png')
  key('Escape')
  expect(el('#lightbox').classList.contains('on')).toBe(false)
  const compare = page.__WB_COMPARE_SYNC__!
  compare.toggle()
  click('.is-running')
  expect(compare.picks).toHaveLength(0)
  click('[data-shot="0"]')
  expect(el('[data-shot="0"]').dataset.compare).toBe('A')
  await tick(1000)
  await later
  expect(all('#imgs figure').map(f => f.dataset.shot)).toEqual(['2', '0', '1'])
  expect(el('[data-shot="0"]').dataset.compare).toBe('A')
  click('[data-shot="2"]')
  expect(el('[data-shot="2"]').dataset.compare).toBe('B')
  expect(compare.picks.map(p => p.full)).toEqual([wb.shotsAsItems()[0].full, wb.shotsAsItems()[2].full])
})

it('prepends a new pair in pass order and pages through the grid in both directions', async () => {
  const old = wb.generateImage()
  Object.assign(wb.cfg.comfy, { pass2: { enabled: true, saveFirst: true, seed: 77 } })
  const pair = wb.generateImage()
  history = id => id === 'p2' ? json({ p2: { outputs: {
    11: { images: [{ filename: 'final.png' }] }, p2_first: { images: [{ filename: 'early.png' }] },
  } } }) : result(id)
  await tick(2000)
  await Promise.all([old, pair])
  expect(all('#imgs figure').map(f => f.dataset.shot)).toEqual(['1', '2', '0'])
  click('#imgs figure img')
  expect(wb.lbNow().full).toContain('early.png')
  expect(el('#lbPrev').hasAttribute('disabled')).toBe(true)
  click('#lbNext')
  expect(wb.lbNow().full).toContain('final.png')
  click('#lbNext')
  expect(wb.lbNow().full).toContain('p1.png')
  expect(el('#lbNext').hasAttribute('disabled')).toBe(true)
  click('#lbPrev')
  expect(wb.lbNow().full).toContain('final.png')
  click('#lbClose')
  click('#btnClearImgs')
  expect(wb.history).toHaveLength(2)
  expect(all('#hist [data-hist]')).toHaveLength(0)
})

it('pins custom injection and replay graphs while waiting and runs one locked row', async () => {
  const graph = wb.defWorkflow('original', 'neg', 81, 1)
  graph.marker = { class_type: 'Note', inputs: { value: '%positive_prompt%' } }
  void wb.generateImage()
  wb.cfg.comfy.workflow = JSON.stringify(graph)
  wb.cfg.seedLock = true
  wb.cfg.seed = 5
  void wb.generateImage({ queue: [{ pos: 'custom' }, { pos: 'ignored' }] })
  wb.cfg.comfy.arch = 'workflowReplay'
  const pending = wb.generateImage()
  wb.cfg.comfy.workflow = ''
  wb.cfg.comfy.sel = 'unet:changed'
  wb.cfg.params.w = 1024
  await tick(3000)
  await pending
  expect(prompts).toHaveLength(3)
  expect(prompts[1].marker.inputs.value).toBe('custom')
  expect(prompts[1][9].inputs.seed).toBe(5)
  expect(prompts[2]).toEqual(graph)
  expect(wb.shotsAsItems()[2].meta).toMatchObject({ pos: 'original', seed: 81, w: 512 })
})

it('matches out-of-order remote saves to the right figures, even across clear and index reuse', async () => {
  Object.assign(wb.cfg.comfy, { base: 'https://cloud.example', cloudBase: 'https://cloud.example', mode: 'cloud' })
  wb.cfg.save = { on: true, dir: 'D:/A' }
  const downloads: ((r: Response) => void)[] = []
  save = () => new Promise(resolve => downloads.push(resolve))
  const finish = (i: number) => downloads[i](json({ saved: ['D:/A/' + i + '.png'] }))
  void wb.generateImage({ queue: ['a', 'b', 'c', 'd'].map(pos => ({ pos })) })
  await tick(2000)
  expect(downloads).toHaveLength(2)
  finish(1)
  await tick()
  expect(el('[data-shot="1"] img').getAttribute('src')).toContain('path=1.png')
  click('#imgs figure img')
  expect(wb.lbNow().meta.pos).toBe('b')
  expect(el('#lbNext').hasAttribute('disabled')).toBe(true)
  click('#lbClose')
  click('#btnClearImgs')
  await tick(1000)
  finish(0)
  await tick()
  expect(el('[data-shot="0"] .shot-wait')).toBeTruthy()
  await tick(1000)
  finish(3)
  finish(2)
  await tick()
  expect(wb.shotsAsItems().map(s => s.meta.savedPath)).toEqual(['D:/A/2.png', 'D:/A/3.png'])
  expect(all('#imgs figure').map(f => f.dataset.shot)).toEqual(['1', '0'])
  click('#imgs figure img')
  expect(wb.lbNow().meta.pos).toBe('d')
  click('#lbNext')
  expect(wb.lbNow().meta.pos).toBe('c')
  click('#lbClose')
  expect(wb.history).toHaveLength(4)
  expect(wb.logs).toHaveLength(4)
})

it('returns agent images, keeps background work invisible and cancels it by prompt id', async () => {
  const agent: Agent = { positive: 'agent', negative: 'neg', background: true }
  const wf = wb.defWorkflow('agent', 'neg', 77, 1)
  agent.plan = { wf, preset: 'agent preset', w: 512, h: 768, seed: 77, lock: 'agent lock', settings: { loras: [] } }
  const job = wb.generateImage({ agent })
  wf[6].inputs.text = 'changed after submission'
  await tick()
  expect(prompts[0][6].inputs.text).toBe('agent')
  expect(posts('/prompt')[0].data.extra_data).toEqual({ extra_pnginfo: { wb_cfx_preset: 'agent preset' } })
  expect(all('#imgs figure')).toHaveLength(0)
  expect(el('#btnAbortAll').hidden).toBe(true)
  await tick(1000)
  expect(await job).toMatchObject([{ prompt_id: 'p1', seed: 77, width: 512, height: 768 }])
  delete agent.plan
  expect(agent.settings).toBeDefined()
  expect(wb.history).toHaveLength(0)
  const cancelled = expect(wb.generateImage({ agent })).rejects.toMatchObject({ name: 'UserAbort' })
  await tick()
  wb.abortGen()
  await tick()
  await cancelled
  expect(posts('/interrupt')[0].data).toEqual({ prompt_id: 'p2' })
  agent.background = false
  const visible = wb.generateImage({ agent })
  await tick(1000)
  expect((await visible)?.[0].url).toBe(wb.shotsAsItems()[0].full)
})

it('protects comic ownership in both directions, including main work waiting for comic release', async () => {
  const main = wb.generateImage()
  await expect(wb.comfyRunOne({ pos: 'comic' })).rejects.toThrow('ComfyUI 正在出图')
  wb.comfyAbortCurrent('comic')
  await tick(1000)
  await main
  const comic = wb.comfyRunOne({ pos: 'comic' })
  const next = wb.generateImage()
  expect(state().owner).toBe('comic')
  expect(state().queued).toHaveLength(1)
  wb.abortGen()
  await tick(1000)
  await comic
  expect(state().owner).toBe('main')
  await tick(1000)
  await next
  expect(state().busy).toBe(false)
  expect(posts('/interrupt')).toHaveLength(0)
  expect(wb.shotsAsItems()).toHaveLength(2)
})

it('recovers only its own prompt when interrupted before the submit response, then targets the next server', async () => {
  submit = id => {
    if (id !== 'p1') return json({ prompt_id: id })
    return new Promise((_, reject) => posts('/prompt')[0].signal!.addEventListener('abort', () => reject(new Error('abort'))))
  }
  serverQueue = () => json({
    queue_running: [[0, 'other', {}, { client_id: 'different' }]],
    queue_pending: [[1, 'ours', {}, { client_id: posts('/prompt')[0].data.client_id }]],
  })
  const first = wb.generateImage()
  await tick()
  wb.cfg.comfy.base = 'http://localhost:8999'
  const second = wb.generateImage()
  wb.cancelGenJob(state().running!.id)
  await tick()
  await first
  expect(posts('/interrupt')[0]).toMatchObject({ url: 'http://localhost:8188/interrupt', data: { prompt_id: 'ours' } })
  expect(posts('/queue').at(-1)?.data).toEqual({ delete: ['ours'] })
  expect(posts('/prompt')[1].url).toBe('http://localhost:8999/prompt')
  await tick(1000)
  await second
  expect(posts('/interrupt')).toHaveLength(1)
  expect(wb.shotsAsItems()).toHaveLength(1)
})

it('cancels before submission without a global interrupt and restores the empty stage after closing an error', async () => {
  const cancelled = wb.generateImage()
  wb.abortAllGen()
  await tick()
  await cancelled
  expect(prompts).toHaveLength(0)
  expect(posts('/interrupt')).toHaveLength(0)
  expect(el('#stagePh').classList.contains('hidden')).toBe(false)
  submit = () => { throw new Error('connection refused\nraw') }
  await wb.generateImage()
  expect(el('.job-error').textContent).toBe('connection refused\nraw')
  click('.is-error button')
  expect(el('#stagePh').classList.contains('hidden')).toBe(false)
  expect(state()).toMatchObject({ running: null, queued: [], busy: false })
})
