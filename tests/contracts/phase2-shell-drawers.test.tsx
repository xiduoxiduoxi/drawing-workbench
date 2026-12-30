import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { Script, type Context } from 'node:vm'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { compile } from 'tailwindcss'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { App } from '@/app/App'
import { bootstrapWorkbench } from '@/app/bootstrap'

declare const jsdom: { window: Window & typeof globalThis; getInternalVMContext(): Context }
const win = jsdom.window
const html = readFileSync('index.html', 'utf8')
const ids = [
  'drawerLib', 'drawerTpl', 'drawerChar', 'drawerCmRec', 'drawerReqHis', 'drawerLog',
  'drawerSet', 'drawerEng', 'drawerCfx', 'drawerMoss', 'drawerRev', 'drawerCc', 'drawerCtx',
]
const byId = (id: string) => document.getElementById(id)!
const card = (id: string) => byId(id).querySelector<HTMLElement>('.drawer-card')!
const close = (id: string) => fireEvent.click(byId(id).querySelector('[data-close]')!)
const key = (key: string, shiftKey = false) => fireEvent.keyDown(document.activeElement!, { key, shiftKey })
const settle = () => new Promise<void>(resolve => win.queueMicrotask(resolve))

function openLightbox(items: { full: string; meta?: object }[] = [{ full: 'about:blank' }]) {
  const gallery: { openLightbox(items: { full: string }[], at: number): void } = Reflect.get(win, 'WB')
  gallery.openLightbox(items, 0)
}

beforeAll(() => {
  document.body.innerHTML = html.split('<body>')[1].split('</body>')[0]
  class Observer { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal('ResizeObserver', Observer)
  Object.assign(win, { ResizeObserver: Observer, structuredClone, fetch: async () => ({ ok: false }) })
  const context = jsdom.getInternalVMContext()
  for (const [, filename] of html.matchAll(/<script src="((?:data|js)\/[^"]+\.js)"/g)) {
    new Script(readFileSync(filename, 'utf8'), { filename }).runInContext(context)
  }
  // The portal uses the Vitest global proxy, the classic handlers use the VM window.
  for (const name of ['__WB_TOPBAR_SYNC__', 'openDrawerByView']) vi.stubGlobal(name, Reflect.get(win, name))
})

afterEach(() => {
  cleanup()
  win.__WB_MODERN__?.dispose()
  byId('lbClose').click()
  win.openDrawerByView('work')
})

afterAll(() => vi.unstubAllGlobals())

it('labels exactly the thirteen original drawers and preserves existing titles and visibility without writes', async () => {
  const writes = vi.spyOn(win.Storage.prototype, 'setItem')
  const bridge = bootstrapWorkbench(win)
  expect(bootstrapWorkbench(win)).toBe(bridge)
  expect(Array.from(document.querySelectorAll('.drawer'), el => el.id)).toEqual(ids)
  for (const id of ids) {
    const drawer = byId(id)
    const title = drawer.querySelector<HTMLElement>('.drawer-head > b')!
    expect(drawer.getAttribute('role')).toBe('dialog')
    expect(drawer.getAttribute('aria-modal')).toBe('true')
    expect(title.id).toBeTruthy()
    expect(drawer.getAttribute('aria-labelledby')).toBe(title.id)
    expect(byId(title.id)).toBe(title)
    expect(card(id).getAttribute('tabindex')).toBe('-1')
  }
  expect(byId('libTitle').closest('.drawer')?.id).toBe('drawerLib')
  expect(byId('ctxViewTitle').closest('.drawer')?.id).toBe('drawerCtx')
  const source = new DOMParser().parseFromString(html, 'text/html')
  for (const id of ['aiAuthRow', 'aiSaRow', 'aiProjectRow', 'aiModelChips', 'engGenesisSec', 'engMeowSec']) {
    expect(source.getElementById(id)?.style.display).toBe('none')
  }
  await settle()
  bridge.flushAll()
  expect(writes).not.toHaveBeenCalled()
})

it('focuses the search, wraps in both directions and skips unavailable controls added while open', async () => {
  bootstrapWorkbench(win)
  const trigger = byId('btnReqHis')
  trigger.focus()
  fireEvent.click(trigger)
  await settle()
  const search = byId('reqHisSearch')
  expect(document.activeElement).toBe(search)
  const extra = document.createElement('div')
  extra.innerHTML = '<button disabled></button><button hidden></button><button tabindex="-1"></button>'
    + '<div style="display:none"><button></button></div><div inert><button></button></div>'
  card('drawerReqHis').append(extra)
  try {
    expect(key('Tab')).toBe(false)
    expect(document.activeElement).toBe(byId('btnReqHisExport'))
    expect(key('Tab', true)).toBe(false)
    expect(document.activeElement).toBe(search)
    const restore = vi.spyOn(trigger, 'focus')
    close('drawerReqHis')
    await settle()
    expect(restore).toHaveBeenCalledWith({ preventScroll: true })
    expect(document.activeElement).toBe(trigger)
    expect(key('Tab')).toBe(true)
  } finally {
    extra.remove()
  }
})

it('returns to the actual topbar menu trigger after settings → engine, including delayed portal focus', async () => {
  bootstrapWorkbench(win)
  const host = byId('wb-topbar-root')
  render(<App topbar={host} />)
  const trigger = within(host).getByRole('button', { name: /^配置/ })
  trigger.focus()
  fireEvent.keyDown(trigger, { key: 'Enter' })
  fireEvent.click(document.querySelector('[role="menu"] [data-view="set"]')!)
  // Radix schedules its trigger focus on unmount.
  await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 0)) })
  expect(document.activeElement).toBe(card('drawerSet'))
  byId('btnOpenEng').focus()
  fireEvent.click(byId('btnOpenEng'))
  await settle()
  expect(document.activeElement).toBe(card('drawerEng'))
  close('drawerEng')
  await settle()
  expect(document.activeElement).toBe(trigger)
})

it('retains the opener through context preview and the return to the configuration drawer', async () => {
  bootstrapWorkbench(win)
  const trigger = byId('btnReqHis')
  trigger.focus()
  win.openDrawerByView('ctx')
  await settle()
  expect(document.activeElement).toBe(byId('ccSearch'))
  byId('ccPreview').focus()
  fireEvent.click(byId('ccPreview'))
  await settle()
  expect(document.activeElement).toBe(card('drawerCtx'))
  close('drawerCtx')
  await settle()
  expect(document.activeElement).toBe(byId('ccSearch'))
  close('drawerCc')
  await settle()
  expect(document.activeElement).toBe(trigger)
})

it('uses the classic primary backdrop mousedown and ignores a selection dragged outside', async () => {
  bootstrapWorkbench(win)
  fireEvent.click(byId('btnReqHis'))
  await settle()
  const drawer = byId('drawerReqHis')
  fireEvent.mouseDown(card(drawer.id), { button: 0 })
  fireEvent.mouseUp(drawer, { button: 0 })
  fireEvent.mouseDown(drawer, { button: 2 })
  expect(drawer.classList.contains('on')).toBe(true)
  expect(fireEvent.mouseDown(drawer, { button: 0 })).toBe(false)
  expect(drawer.classList.contains('on')).toBe(false)
})

it('shows only the models used up to the current output and clears them when paging', () => {
  const full = 'about:blank'
  const base = 'unet:moss\\sft.safetensors'
  const pass2 = { sel: 'unet:heal.safetensors' }
  openLightbox([
    { full, meta: { base, pass2, sampleStage: 1 } },
    { full, meta: { base, pass2, sampleStage: 2 } },
    { full, meta: { base, pass2: { sel: base }, sampleStage: 2 } },
    { full, meta: { base: 'ckpt:art/A&B.safetensors', sampleStage: 'direct' } },
    { full },
  ])
  const model = () => byId('lbInfo').querySelector<HTMLElement>('.lb-model')
  expect(model()?.textContent).toBe('模型 sft')
  expect(model()?.title).toContain('moss\\sft.safetensors')
  byId('lbNext').click()
  expect(model()?.textContent).toBe('模型 sft → heal')
  byId('lbNext').click()
  expect(model()?.textContent).toBe('模型 sft')
  byId('lbNext').click()
  expect(model()?.textContent).toBe('模型 A&B')
  byId('lbNext').click()
  expect(model()).toBeNull()
})

it('wraps within the lightbox and restores focus after classic close', async () => {
  bootstrapWorkbench(win)
  const trigger = byId('btnReqHis')
  trigger.focus()
  openLightbox()
  await settle()
  expect(byId('lightbox').getAttribute('role')).toBe('dialog')
  expect(byId('lightbox').getAttribute('aria-modal')).toBe('true')
  expect(document.activeElement).toBe(byId('lbClose'))
  key('Tab')
  expect(document.activeElement).toBe(byId('lbLayout'))
  key('Tab', true)
  expect(document.activeElement).toBe(byId('lbClose'))
  fireEvent.click(byId('lbClose'))
  await settle()
  expect(document.activeElement).toBe(trigger)
})

it('dismisses the lightbox before the drawer and leaves the next Escape to the active view', async () => {
  bootstrapWorkbench(win)
  const trigger = byId('btnReqHis')
  trigger.focus()
  fireEvent.click(trigger)
  await settle()
  openLightbox()
  await settle()
  expect(key('Escape')).toBe(false)
  await settle()
  expect(byId('lightbox').classList.contains('on')).toBe(false)
  expect(document.activeElement).toBe(byId('reqHisSearch'))
  expect(key('Escape')).toBe(false)
  await settle()
  expect(document.activeElement).toBe(trigger)
  expect(key('Escape')).toBe(true)
})

it('defers Tab and restoration to the native layout and character dialogs', async () => {
  bootstrapWorkbench(win)
  const trigger = byId('btnReqHis')
  trigger.focus()
  fireEvent.click(trigger)
  await settle()
  const layout = byId('layoutDialog')
  const picker = byId('lyCharacters')
  const borrowed = byId('drawerChar')
  const marker = document.createComment('picker')
  borrowed.before(marker)
  try {
    layout.setAttribute('open', '')
    picker.setAttribute('open', '')
    picker.append(borrowed)
    borrowed.classList.add('on')
    byId('charSearch').focus()
    await settle()
    expect(key('Tab')).toBe(true)
    expect(document.activeElement).toBe(byId('charSearch'))
    picker.removeAttribute('open')
    borrowed.classList.remove('on')
    marker.replaceWith(borrowed)
    byId('lyApply').focus()
    byId('drawerReqHis').classList.remove('on')
    await settle()
    expect(key('Tab', true)).toBe(true)
    expect(document.activeElement).toBe(byId('lyApply'))
    layout.removeAttribute('open')
    await settle()
    expect(document.activeElement).toBe(trigger)
  } finally {
    borrowed.classList.remove('on')
    marker.replaceWith(borrowed)
    picker.removeAttribute('open')
    layout.removeAttribute('open')
  }
})

it('keeps existing focus, skips a removed opener and unbinds observers and keys on disposal', async () => {
  const bridge = bootstrapWorkbench(win)
  const trigger = document.createElement('button')
  document.body.append(trigger)
  trigger.focus()
  win.openDrawerByView('set')
  byId('btnExport').focus()
  await settle()
  expect(document.activeElement).toBe(byId('btnExport'))
  close('drawerSet')
  await settle()
  expect(document.activeElement).toBe(trigger)
  win.openDrawerByView('set')
  await settle()
  trigger.remove()
  const focus = vi.spyOn(trigger, 'focus')
  close('drawerSet')
  await settle()
  expect(focus).not.toHaveBeenCalled()
  byId('btnReqHis').focus()
  fireEvent.click(byId('btnReqHis'))
  bridge.dispose()
  await settle()
  expect(document.activeElement).toBe(byId('btnReqHis'))
  expect(key('Tab')).toBe(true)
})

it('compiles both shell styles via Tailwind v4 without position utilities colliding or Preflight resets', async () => {
  const entry = path.resolve('src/styles/tailwind.css')
  const resolve = createRequire(import.meta.url).resolve
  const compiler = await compile(readFileSync(entry, 'utf8'), {
    base: path.dirname(entry),
    async loadStylesheet(id, base) {
      const file = id.startsWith('.') ? path.resolve(base, id) : resolve(id)
      return { path: file, base: path.dirname(file), content: readFileSync(file, 'utf8') }
    },
  })
  const css = compiler.build(['flex', 'fixed', 'text-muted'])
  expect(css).toContain('.flex {')
  for (const selector of ['.drawer-card', '#layoutDialog', '#lightbox', '.request-panel', '.cm-paper']) {
    expect(css).toContain(selector)
  }
  expect(css).not.toMatch(/\.fixed\s*\{|box-sizing:\s*border-box/)
})
