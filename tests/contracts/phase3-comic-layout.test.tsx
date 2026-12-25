import { act, fireEvent } from '@testing-library/react'
import { afterAll, expect, it, vi } from 'vitest'
import { bootPage, disposePage, page } from '../legacyPage'

afterAll(disposePage)

it('mounts the real controls without writes and publishes only saved comic pages', async () => {
  const writes = vi.spyOn(page.Storage.prototype, 'setItem')
  bootPage()
  vi.stubGlobal('window', page)
  await act(async () => { await import('@/main') })
  const el = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const click = (selector: string) => fireEvent.click(el(selector))
  const strip = () => el('#mainComic .cm-bar .cm-progress').textContent
  expect(Object.keys(Reflect.get(page, 'WB'))).toHaveLength(417)
  expect(document.querySelectorAll('.drawer-head .library-switch')).toHaveLength(3)
  await act(async () => page.openDrawerByView('char'))
  click('#charGrid [data-more="1"]')
  expect(document.querySelectorAll('#charGrid [data-char]')).toHaveLength(240)
  await act(async () => page.openDrawerByView('comic'))
  expect(strip()).toContain('扩写 0/1')
  const dialog = el('#layoutDialog') as HTMLDialogElement
  Object.assign(dialog, {
    showModal() { dialog.open = true },
    close() { dialog.open = false },
  })
  const noop = () => {}
  Object.assign(el('#lyCanvas'), { getContext: () => ({
    scale: noop, fillRect: noop, save: noop, beginPath: noop, rect: noop,
    clip: noop, fillText: noop, restore: noop, stroke: noop,
  }) })
  click('#cmSteps [data-step="5"]')
  click('#lyLayers [data-do="new"]')
  expect(strip()).toContain('漫画页 0')
  click('#layoutDialog [data-do="close"]')
  expect(strip()).toContain('漫画页 0')
  page.__WB_MODERN__!.flushAll()
  expect(writes).not.toHaveBeenCalled()
  click('#cmSteps [data-step="5"]')
  click('#lyLayers [data-do="new"]')
  click('#lyApply')
  expect(strip()).toContain('漫画页 2')
  expect(JSON.parse(page.localStorage.getItem('wb_comic')!).book.pages).toHaveLength(2)
  fireEvent.input(el('#cmOutline'), { target: { value: '雨夜' } })
  expect(strip()).toContain('扩写 1/1')
})
