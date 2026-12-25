import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { LibraryEnhancer } from '@/features/libraries/LibraryEnhancer'
import { bootPage, disposePage, page } from '../legacyPage'

const el = (selector: string) => document.querySelector<HTMLElement>(selector)!
const grid = () => el('#charGrid')
const more = () => el('#charGrid [data-more="1"]')
const tabs = () => document.querySelector('#drawerChar .library-switch')
const settle = () => act(async () => { await Promise.resolve() })
let intersect: (target: Element, visible?: boolean) => void
const observe = vi.fn()
const disconnect = vi.fn()

beforeAll(() => {
  Object.assign(page, {
    IntersectionObserver: class {
      constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void, options: IntersectionObserverInit) {
        expect(options.root).toBe(grid())
        intersect = (target, isIntersecting = true) => callback([{ target, isIntersecting }])
      }
      observe = observe
      disconnect = disconnect
    },
  })
  vi.stubGlobal('IntersectionObserver', page.IntersectionObserver)
  bootPage()
  expect(typeof intersect).toBe('function')
  render(<LibraryEnhancer sync={page.__WB_LIBRARIES_SYNC__!} />)
})
afterAll(() => { cleanup(); disposePage() })

it('switches directly between all three original drawers and keeps their search focus', async () => {
  const writes = vi.spyOn(page.Storage.prototype, 'setItem')
  page.openDrawerByView('lib')
  for (const [title, drawer, search] of [
    ['模板', 'drawerTpl', 'tplSearch'], ['角色', 'drawerChar', 'charSearch'], ['词库', 'drawerLib', 'libSearch'],
  ]) {
    const group = el('.drawer.on .drawer-head .library-switch')
    fireEvent.click(within(group).getByRole('button', { name: title }))
    await settle()
    expect(document.querySelectorAll('.drawer.on')).toHaveLength(1)
    expect(el('.drawer.on').id).toBe(drawer)
    expect(el('.drawer.on [aria-pressed="true"]').textContent).toBe(title)
    expect(document.activeElement?.id).toBe(search)
  }
  expect(writes).not.toHaveBeenCalled()
})

it('hides the switcher for both comic and modal character picking and restores it afterwards', async () => {
  const { openCharPicker } = Reflect.get(page, 'WB')
  const host = el('#lyCharacters') as HTMLDialogElement
  Object.assign(host, { showModal() { host.open = true } })
  const pick = vi.fn()
  await act(async () => openCharPicker(pick))
  expect(tabs()).toBeNull()
  fireEvent.click(el('#charGrid [data-char="0"]'))
  expect(pick).toHaveBeenCalledOnce()
  fireEvent.click(el('#drawerChar [data-close]'))
  await settle()
  expect(tabs()).toBeTruthy()
  await act(async () => openCharPicker(pick, host))
  expect(host.contains(grid())).toBe(true)
  expect(tabs()).toBeNull()
  host.open = false
  fireEvent(host, new Event('close'))
  await settle()
  expect(host.contains(grid())).toBe(false)
  expect(tabs()).toBeTruthy()
})

it('appends 120 cards, preserves the manual button and ignores stale intersections after refresh or disposal', async () => {
  const writes = vi.spyOn(page.Storage.prototype, 'setItem')
  page.openDrawerByView('char')
  await settle()
  const first = grid().firstElementChild
  const sentinel = more()
  const count = () => grid().querySelectorAll('[data-char]').length
  expect(observe).toHaveBeenCalledWith(sentinel)
  intersect(sentinel, false)
  expect(count()).toBe(120)
  intersect(sentinel)
  expect(count()).toBe(240)
  expect(grid().firstElementChild).toBe(first)
  fireEvent.click(more())
  expect(count()).toBe(360)
  expect(el('#charGrid [data-char="359"]')).toBeTruthy()
  fireEvent.click(el('#charNav [data-game=""]'))
  await settle()
  expect(observe).toHaveBeenLastCalledWith(more())
  intersect(sentinel)
  expect(count()).toBe(120)
  disconnect.mockClear()
  page.__WB_MODERN__!.dispose()
  expect(disconnect).toHaveBeenCalledOnce()
  intersect(more())
  expect(count()).toBe(120)
  expect(writes).not.toHaveBeenCalled()
})
