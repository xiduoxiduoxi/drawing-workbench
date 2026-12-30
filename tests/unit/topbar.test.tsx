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
  for (const name of ['__WB_TOPBAR_SYNC__',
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
  expect(Object.keys(win.localStorage)).toEqual(['wb_local_chars'])
  renderBar()
  expect(host().querySelector('.wb-topbar')?.children).toHaveLength(3)
  const stat = host().querySelector('#libStat')!
  expect(stat.textContent).toBe('50 / 100 角色')
  expect(within(host()).queryByText('素材库')).toBeNull()
  expect(host().querySelector('[data-view="lib"], [data-view="tpl"]')).toBeNull()
  expect(within(host()).getByRole('button', { name: '角色库' }).dataset.view).toBe('char')
  act(() => win.__WB_TOPBAR_SYNC__!.update({ charCount: 49 }))
  expect(stat.textContent).toBe('49 / 100 角色')
  act(() => win.__WB_TOPBAR_SYNC__!.update({ charCount: 50 }))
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
  for (const view of ['comic', 'work', 'rev', 'char', 'cfx']) {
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
  for (const view of ['ctx', 'set', 'eng', 'log']) {
    const button = within(host()).getByRole('button', { name: /^配置/ })
    enter(button)
    const menu = screen.getByRole('menu')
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

it('offers only available launchers and locks both during startup', () => {
  const bridge = win.__WB_TOPBAR_SYNC__!
  bridge.update({ comfyStartAvailable: true, comfyCleanStartAvailable: true, comfyStatus: 'bad' })
  renderBar()
  const trigger = within(host()).getByRole('button', { name: '启动 ComfyUI' })
  const start = vi.spyOn(window, 'onStartComfyClick').mockResolvedValue(undefined)
  enter(trigger)
  fireEvent.click(screen.getByRole('menuitem', { name: '纯净启动' }))
  expect(start).toHaveBeenCalledExactlyOnceWith('clean')
  act(() => bridge.update({ comfyStarting: '启动中…' }))
  expect(trigger.hasAttribute('disabled')).toBe(true)
  act(() => bridge.update({ comfyStarting: '', comfyCleanStartAvailable: false }))
  enter(trigger)
  expect(screen.queryByRole('menuitem', { name: '纯净启动' })).toBeNull()
  fireEvent.click(screen.getByRole('menuitem', { name: '省内存启动' }))
  expect(start).toHaveBeenLastCalledWith('memory')
  start.mockRestore()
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
