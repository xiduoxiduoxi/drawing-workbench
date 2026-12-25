import { readFileSync } from 'node:fs'
import { Script, type Context } from 'node:vm'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { bootstrapWorkbench } from '@/app/bootstrap'
import { App } from '@/app/App'

declare const jsdom: { window: Window & typeof globalThis; getInternalVMContext(): Context }
const win = jsdom.window
const host = () => document.getElementById('wb-topbar-root')!
const renderBar = () => render(<App topbar={host()} />)
const enter = (button: HTMLElement) => fireEvent.keyDown(button, { key: 'Enter' })
const escape = () => fireEvent.keyDown(document, { key: 'Escape' })

beforeAll(() => {
  const html = readFileSync('index.html', 'utf8')
  document.body.innerHTML = html.split('<body>')[1].split('</body>')[0]
  class Observer { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal('ResizeObserver', Observer)
  Object.assign(win, { ResizeObserver: Observer, structuredClone, fetch: async () => ({ ok: false }) })
  for (const [, file] of html.matchAll(/<script src="((?:data|js)\/[^"]+\.js)"/g)) {
    new Script(readFileSync(file, 'utf8'), { filename: file }).runInContext(jsdom.getInternalVMContext())
  }
  // Vitest may expose a separate global proxy around the underlying jsdom window.
  for (const name of ['__WB_TOPBAR_SYNC__', 'WB_TAGS', 'WB_TEMPLATES', 'WB_CHARACTERS',
    'openDrawerByView', 'toggleTheme', 'onStartComfyClick', 'onComfyStatusClick', 'onCpCloseClick', 'onComfyAction']) {
    vi.stubGlobal(name, Reflect.get(win, name))
  }
  bootstrapWorkbench(win)
})

afterEach(() => {
  cleanup()
  win.openDrawerByView('work')
})

afterAll(() => {
  win.__WB_MODERN__?.dispose()
  vi.unstubAllGlobals()
})

it('mounts three zones and persists only an explicit theme change', () => {
  const writes = vi.spyOn(win.Storage.prototype, 'setItem')
  expect(win.localStorage.length).toBe(0)
  renderBar()
  expect(host().querySelector('.wb-topbar')?.children).toHaveLength(3)
  expect(host().querySelector('#libStat')?.textContent).toContain(win.WB_TAGS!.length + ' 标签')
  expect(writes).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '切换深色/浅色' }))
  expect(writes).toHaveBeenCalledTimes(1)
  expect(JSON.parse(win.localStorage.getItem('wb_cfg')!)).toEqual({ theme: 'dark' })
  expect(document.documentElement.dataset.theme).toBe('dark')
  expect(Reflect.get(win, 'WB').cfg.theme).toBe('dark')
  expect(win.__WB_MODERN__?.cfg.theme).toBe('dark')
  expect(host().querySelector('#btnTheme .lucide-sun')).not.toBeNull()
})

it('switches the real workspaces and opens direct actions once', () => {
  renderBar()
  const open = vi.spyOn(window, 'openDrawerByView')
  for (const view of ['comic', 'work', 'rev', 'cfx']) {
    open.mockClear()
    const button = host().querySelector('[data-view="' + view + '"]')! as HTMLButtonElement
    fireEvent.click(button)
    expect(open).toHaveBeenCalledExactlyOnceWith(view)
    if (view === 'work' || view === 'comic') {
      expect(button.getAttribute('aria-pressed')).toBe('true')
      expect(win.__WB_MODERN__?.ui.mainView).toBe(view)
    } else {
      expect(button.getAttribute('aria-expanded')).toBe('true')
      expect(win.__WB_MODERN__?.ui.activeDrawer).toBe(view)
      escape()
      expect(button.getAttribute('aria-expanded')).toBe('false')
    }
  }
})

it('routes all menu entries and keeps counts live across portal opens', () => {
  renderBar()
  for (const view of ['lib', 'tpl', 'char', 'ctx', 'set', 'eng', 'log']) {
    const material = ['lib', 'tpl', 'char'].includes(view)
    const button = within(host()).getByRole('button', { name: material ? '素材库' : /^配置/ })
    enter(button)
    const menu = screen.getByRole('menu')
    if (material) {
      for (const id of ['tabLibN', 'tabTplN', 'tabCharN']) expect(Number(menu.querySelector('#' + id)?.textContent)).toBeGreaterThan(0)
    }
    if (view === 'log') {
      expect(menu.querySelector('#tabLogN')).toBeNull()
      act(() => win.__WB_TOPBAR_SYNC__!.update({ logCount: 7 }))
      expect(menu.querySelector('#tabLogN')?.textContent).toBe('7')
    }
    fireEvent.click(menu.querySelector('[data-view="' + view + '"]')!)
    expect(win.__WB_MODERN__?.ui.activeDrawer).toBe(view)
    expect(button.dataset.active).toBe('true')
    escape()
    expect(win.__WB_MODERN__?.ui.activeDrawer).toBeNull()
  }
})

it('replays pre-mount status, hides start on connection and retains diagnostic nodes', () => {
  const bridge = win.__WB_TOPBAR_SYNC__!
  bridge.update({ comfyStartAvailable: true, comfyStatus: 'bad' })
  renderBar()
  const start = host().querySelector<HTMLButtonElement>('#btnStartComfy')!
  expect(start.hidden).toBe(false)
  act(() => bridge.update({ comfyStatus: 'ok', comfyText: 'ComfyUI 已连接' }))
  expect(start.hidden).toBe(true)
  expect(host().querySelector('.dot.ok')).not.toBeNull()
  const diag = host().querySelector('#cpDiag')
  fireEvent.click(host().querySelector('#comfyStatus')!)
  expect(host().querySelector('#comfyPop.on')).not.toBeNull()
  expect(host().querySelector('#cpDiag')).toBe(diag)
  fireEvent.click(host().querySelector('#btnCpClose')!)
  expect(host().querySelector('#comfyPop.on')).toBeNull()
  fireEvent.click(host().querySelector('#comfyStatus')!)
  escape()
  expect(bridge.getSnapshot().comfyPopOpen).toBe(false)
})
