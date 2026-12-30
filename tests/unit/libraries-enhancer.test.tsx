import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { LibraryEnhancer } from '@/features/libraries/LibraryEnhancer'
import { bootPage, disposePage, page } from '../legacyPage'

const el = (selector: string) => document.querySelector<HTMLElement>(selector)!
const grid = () => el('#charGrid')
const tabs = () => document.querySelector('#drawerChar .library-switch')
const settle = () => act(async () => { await Promise.resolve() })
beforeAll(() => {
  bootPage()
  render(<LibraryEnhancer sync={page.__WB_LIBRARIES_SYNC__!} />)
})
afterAll(() => { cleanup(); disposePage() })

it('keeps internal drawers and search focus available without exposing material tabs', async () => {
  const writes = vi.spyOn(page.Storage.prototype, 'setItem')
  fireEvent.click(el('#btnAddPos'))
  await settle()
  expect(el('.drawer.on').id).toBe('drawerLib')
  for (const [view, drawer, search] of [
    ['tpl', 'drawerTpl', 'tplSearch'], ['char', 'drawerChar', 'charSearch'], ['lib', 'drawerLib', 'libSearch'],
  ] as const) {
    page.__WB_LIBRARIES_SYNC__!.open(view)
    await settle()
    expect(document.querySelectorAll('.drawer.on')).toHaveLength(1)
    expect(el('.drawer.on').id).toBe(drawer)
    expect(document.querySelector('.library-switch')).toBeNull()
    expect(document.activeElement?.id).toBe(search)
  }
  expect(writes).not.toHaveBeenCalled()
})

it('continues to lend the local grid to both comic and modal pickers without tabs', async () => {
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
  expect(tabs()).toBeNull()
  await act(async () => openCharPicker(pick, host))
  expect(host.contains(grid())).toBe(true)
  expect(tabs()).toBeNull()
  host.open = false
  fireEvent(host, new Event('close'))
  await settle()
  expect(host.contains(grid())).toBe(false)
  expect(tabs()).toBeNull()
})

it('shows only local characters and filters the seeded groups without writes', async () => {
  const writes = vi.spyOn(page.Storage.prototype, 'setItem')
  page.openDrawerByView('char')
  await settle()
  const count = () => grid().querySelectorAll('[data-char]').length
  expect(count()).toBe(50)
  expect(grid().querySelector('[data-more]')).toBeNull()
  expect(Array.from(document.querySelectorAll<HTMLElement>('#charNav [data-group]'), b => b.dataset.group))
    .toEqual(['', '常用', '原创', '东方Project', '碧蓝航线', '蔚蓝档案', '明日方舟', '原神', '其他热门'])
  fireEvent.click(el('#charNav [data-group="明日方舟"]'))
  expect(count()).toBe(8)
  fireEvent.input(el('#charSearch'), { target: { value: 'texas' } })
  expect(count()).toBe(1)
  expect(grid().textContent).toContain('德克萨斯')
  expect(tabs()).toBeNull()
  expect(writes).not.toHaveBeenCalled()
})
