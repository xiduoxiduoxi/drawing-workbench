import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { bootPage, disposePage, page } from '../legacyPage'

const current = '【常用】晨光'
const other = '晚霞'
const cfx = {
  current,
  presets: [current, other, '无图'].map((name, index) => ({
    name, fixed: { pos: name }, params: { steps: 10 + index, cfg: 2 }, comfy: { loras: [] },
  })),
}
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!
const click = (selector: string) => get(selector).click()
const view = () => get('#cfxViewer') as HTMLDialogElement
const saved = () => JSON.parse(page.localStorage.getItem('wb_cfg')!).cfx
const wb = () => Reflect.get(page, 'WB')

beforeAll(async () => {
  page.localStorage.setItem('wb_cfg', JSON.stringify({ cfx, fixed: { pos: current } }))
  bootPage()
  const fetch = page.fetch
  page.fetch = (url, init) => String(url) === 'assets/cfx-covers/index.json'
    ? Promise.resolve(new Response(JSON.stringify({ 晨光: '01', 晚霞: '02' })))
    : fetch(url, init)
  // jsdom lacks native modality.
  view().showModal = () => { view().open = true }
  view().close = () => { view().open = false }
  wb().openCfx()
  await vi.waitFor(() => expect(get('#cfxPosterImg').getAttribute('src')).toContain('01-768.jpg'))
})

afterAll(disposePage)

it('keeps the original preset and tab when browsing images and closing with Escape', () => {
  click('[data-cfx-tab="model"]')
  click('[data-inspect="晚霞"]')
  expect(view().open).toBe(true)
  expect(get('#cfxZoom img').getAttribute('src')).toContain('02.png')
  click('[data-view-step="1"]')
  expect(get('#cfxViewName').textContent).toBe('晨光')
  click('[data-zoom="1"]')
  expect(get('[data-zoom="0"]').textContent).toBe('125%')
  view().dispatchEvent(new page.KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true }))
  expect(view().open).toBe(false)
  expect(get('#drawerCfx').classList.contains('on')).toBe(true)
  expect(get('#cfxPanels').dataset.page).toBe('model')
  wb().flushSave()
  expect(saved()).toEqual(cfx)
})

it('stores stars independently, applies only the chosen preset and keeps its cover after renaming', () => {
  click('#cfxFavorite')
  wb().flushSave()
  expect(saved()).toEqual(cfx)
  expect(get('#cfxFavorite').getAttribute('aria-pressed')).toBe('false')
  click('[data-inspect="晚霞"]')
  click('#cfxUse')
  expect(wb().cfg.cfx.current).toBe(other)
  expect((get('#cfxSteps') as HTMLInputElement).value).toBe('11')
  click('[data-cfx-tab="cover"]')
  vi.spyOn(page, 'prompt').mockReturnValueOnce('晚霞改名')
  wb().cfxMenuAction('rename')
  wb().cfxMovePreset(1, 0)
  expect(get('#cfxStat').textContent).toBe('晚霞改名')
  expect(get('#cfxPosterImg').getAttribute('src')).toContain('02-768.jpg')
  click('[data-cfxgo="无图"]')
  expect(get('#cfxPanels').dataset.page).toBe('model')
  expect(get('[data-cfx-tab="cover"]').classList.contains('hidden')).toBe(true)
})
