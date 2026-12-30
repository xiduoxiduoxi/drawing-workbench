// @vitest-environment node
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script, type Context } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { bootstrapWorkbench } from '@/app/bootstrap'

// jsdom is installed without @types/jsdom. Only use its window and the public VM context.
type Browser = Window & typeof globalThis
const { JSDOM }: {
  JSDOM: new (html: string, options: { url: string; runScripts: 'outside-only'; pretendToBeVisual: boolean }) =>
    { window: Browser; getInternalVMContext(): Context }
} = createRequire(import.meta.url)('jsdom')

const html = readFileSync('index.html', 'utf8')
const scripts = Array.from(html.matchAll(/<script src="((?:data|js)\/[^"]+\.js)"/g), ([, filename]) =>
  new Script(readFileSync(filename, 'utf8'), { filename }))

const models: Record<string, Record<string, string[][]>> = {
  UNETLoader: { unet_name: [['unit.safetensors']] },
  CheckpointLoaderSimple: { ckpt_name: [[]] },
  CLIPLoader: { clip_name: [['encoder']], type: [['qwen_image']] },
  VAELoader: { vae_name: [['decoder']] },
  KSampler: { sampler_name: [['euler']], scheduler: [['normal']] },
  LoraLoader: { lora_name: [['style.safetensors']] },
}

const config = {
  theme: 'dark', charLockH: 11, extra: { empty: '', flag: false, unknown: [0] },
  ai: { current: 'one', presets: [{ name: 'one', custom: 0 }, { name: 'two', model: 'second' }] },
  cfx: { current: 'A', presets: [{ name: 'A', custom: 7 }, { name: 'B', params: { steps: 11, cfg: 2 } }] },
  ctx: { current: 'mine', presets: { mine: { entries: [], dialect: 'moss', extra: true } } },
  moss: { lang: 'en' },
}

const custom = {
  wb_cfg: JSON.stringify(config, null, 3) + '\n',
  wb_work: '{ "req": "saved", "caption": "previous", "neg": ["最差画质"], "extension": 1 }\n',
}

let page: Browser | undefined
afterEach(() => {
  page?.__WB_MODERN__?.dispose()
  page?.close()
  page = undefined
  vi.useRealTimers()
})

async function boot(seed: Record<string, string> = {}, expectedWrites: string[] = []) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const dom = new JSDOM(html, {
    url: 'http://127.0.0.1:8199/', runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const win = dom.window
  page = win
  const { document, localStorage } = win
  const errors: unknown[] = []
  win.addEventListener('error', e => errors.push(e.error))
  Object.assign(win, {
    setTimeout, clearTimeout,
    ResizeObserver: class {
      constructor(private notify: () => void) {}
      observe() { setTimeout(() => this.notify(), 0) }
    },
    async fetch(url: string) {
      // A direct ComfyUI connection, with no agent service or real network access.
      if (url === '/__wb_ping') return { ok: false }
      const node = url.split('/').pop()!
      return { ok: node in models, json: async () => ({ [node]: { input: { required: models[node] } } }) }
    },
  })
  for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value)
  const writes = vi.spyOn(win.Storage.prototype, 'setItem')
  const context = dom.getInternalVMContext()
  for (const script of scripts) script.runInContext(context)
  expect(scripts).toHaveLength(29)
  expect(document.querySelector('#wb-topbar-root')?.childElementCount).toBe(0)
  expect(win.__WB_TOPBAR_SYNC__?.getSnapshot().theme).toBe(document.documentElement.dataset.theme)
  for (const id of ['mainWork', 'mainComic', 'drawerRev', 'drawerLib', 'drawerTpl', 'drawerChar',
    'drawerLog', 'drawerCfx', 'drawerSet', 'drawerCc', 'drawerEng', 'drawerCtx', 'drawerMoss',
    'drawerCmRec', 'drawerReqHis']) {
    expect(document.getElementById(id)).not.toBeNull()
  }
  // Exercise the unbuilt page too. The TSX test mounts React before the fallback.
  await new Promise<void>(resolve => document.addEventListener('DOMContentLoaded', () => resolve(), { once: true }))
  expect(document.querySelectorAll('#btnTheme')).toHaveLength(1)
  const classic = Reflect.get(win, 'WB')
  expect(Object.keys(classic)).toHaveLength(417)
  bootstrapWorkbench(win)
  expect(Reflect.get(win, 'WB')).toBe(classic)
  const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click()
  function edit(id: string, value: string, type = 'input') {
    const el = document.getElementById(id) as HTMLInputElement
    el.value = value
    el.dispatchEvent(new win.Event(type, { bubbles: true }))
  }
  async function settle() {
    await vi.runAllTimersAsync()
    expect(errors).toEqual([])
  }
  async function browseAndLeave() {
    expect(document.querySelector('[data-view="lib"], [data-view="tpl"]')).toBeNull()
    expect(document.querySelector('[data-view="char"]')?.textContent).toBe('角色库')
    expect(document.querySelector('#libStat')?.textContent).toBe('50 / 100 角色')
    for (const view of ['set', 'ctx', 'eng', 'cfx', 'rev', 'char', 'log', 'comic', 'work']) {
      click('[data-view="' + view + '"]')
    }
    await settle()
    Object.defineProperty(document, 'hidden', { value: true })
    document.dispatchEvent(new win.Event('visibilitychange'))
    win.dispatchEvent(new win.Event('pagehide'))
    win.dispatchEvent(new win.Event('beforeunload'))
    await settle()
  }
  await settle()
  expect(Object.keys(classic)).toHaveLength(417)
  expect(document.querySelector<HTMLSelectElement>('#ckpt')?.value).toBe('unet:unit.safetensors')
  expect(document.querySelector<HTMLSelectElement>('#clip')?.value).toBe('encoder')
  expect(document.querySelector('#loraPop [data-pick="style.safetensors"]')).not.toBeNull()
  expect(writes.mock.calls.map(([key]) => key)).toEqual([...expectedWrites, 'wb_local_chars'])
  expect(JSON.parse(localStorage.getItem('wb_local_chars')!).seeded).toBe(true)
  writes.mockClear()
  return { win, document, localStorage, writes, browseAndLeave, settle, edit, click }
}

it('seeds only the character library through boot, a successful probe, drawers and unload', async () => {
  const { localStorage, writes, browseAndLeave, click, settle } = await boot()
  await browseAndLeave()
  expect(writes).not.toHaveBeenCalled()
  expect(Object.keys(localStorage)).toEqual(['wb_local_chars'])
  click('#btnTheme')
  await settle()
  const saved = JSON.parse(localStorage.getItem('wb_cfg')!)
  expect(saved.theme).toBe('dark')
  expect(writes).toHaveBeenCalledTimes(1)
  for (const group of ['ai', 'eng', 'ctx', 'cfx']) expect(saved[group]).toBeUndefined()
  expect(localStorage.getItem('wb_work')).toBeNull()
  expect(localStorage.getItem('wb_migrated')).toBeNull()
})

it('preserves exact user bytes and never offers unsolicited Codex or MOSS JSON presets', async () => {
  const { localStorage, writes, browseAndLeave, document } = await boot(custom)
  await browseAndLeave()
  expect(writes).not.toHaveBeenCalled()
  expect(localStorage.length).toBe(3)
  expect(localStorage.getItem('wb_cfg')).toBe(custom.wb_cfg)
  expect(localStorage.getItem('wb_work')).toBe(custom.wb_work)
  expect(document.querySelector<HTMLTextAreaElement>('#req')?.value).toBe('saved')
  expect(document.querySelectorAll('#setAiPreset option')).toHaveLength(2)
  expect(document.querySelectorAll('#ccPreset option')).toHaveLength(1)
})

it('keeps direct edits and snapshots the old LoRA stack before switching presets', async () => {
  const { win, localStorage, writes, edit, click, settle } = await boot(custom)
  const cfg = () => JSON.parse(localStorage.getItem('wb_cfg')!)
  const work = () => JSON.parse(localStorage.getItem('wb_work')!)
  expect(writes).not.toHaveBeenCalled()
  edit('req', 'draft')
  win.dispatchEvent(new win.Event('pagehide'))
  expect(work().req).toBe('draft')
  edit('charLock', 'hero')
  edit('mossCaption', 'new caption')
  await settle()
  expect(cfg().charLock).toBe('hero')
  expect(cfg().ctx).toEqual(config.ctx)
  expect(cfg().cfx).toEqual(config.cfx)
  expect(cfg().ai).toEqual(config.ai)
  expect(work().caption).toBe('new caption')
  edit('negText', 'blur, fog')
  await settle()
  expect(work()).toMatchObject({ req: 'draft', neg: ['blur', 'fog'], extension: 1 })
  edit('steps', '18')
  edit('cfg', '0')
  expect(cfg().params).toMatchObject({ steps: 18, cfg: 0 })
  edit('loraPick', 'style')
  click('#btnLoraAdd')
  edit('cfxPreset', 'B', 'change')
  await settle()
  expect(cfg().cfx.current).toBe('B')
  expect(cfg().cfx.presets[0]).toMatchObject({
    name: 'A', custom: 7, params: { steps: 18, cfg: 0 }, comfy: { loras: [{ name: 'style.safetensors' }] },
  })
  expect(cfg().params).toMatchObject({ steps: 11, cfg: 2 })
  edit('aiPresetQuick', 'two', 'change')
  edit('engPreset', '小猫之神', 'change')
  click('[data-cc="mossjson"]')
  click('#btnTheme')
  await settle()
  expect(cfg()).toMatchObject({
    theme: 'light', extra: config.extra, ai: { current: 'two', model: 'second' },
    eng: { current: '小猫之神' }, ctx: { current: 'MOSS · 布局JSON' },
  })
  expect(cfg().ctx.presets['MOSS · 布局JSON'].mossJson).toBe(true)
})

it('ignores unrecognized Prompt Forge data without leaving a migration marker', async () => {
  const { writes } = await boot({ pg_ai_cfg_v2: '{}', pg_comfy_v1: '{"unknown":1}' })
  expect(writes).not.toHaveBeenCalled()
})

it('does not replace an existing modern config when stale Prompt Forge data remains', async () => {
  const { writes, localStorage } = await boot({ ...custom, pg_comfy_v1: '{"steps":23}' })
  expect(writes).not.toHaveBeenCalled()
  expect(localStorage.getItem('wb_cfg')).toBe(custom.wb_cfg)
})

it('marks migration only when a recognized Prompt Forge value was imported', async () => {
  const { localStorage } = await boot({ pg_ai_cfg_v2: '{}', pg_comfy_v1: '{"steps":23}' }, ['wb_cfg', 'wb_migrated'])
  expect(localStorage.getItem('wb_migrated')).toBe('1')
  expect(JSON.parse(localStorage.getItem('wb_cfg')!).params.steps).toBe(23)
})
