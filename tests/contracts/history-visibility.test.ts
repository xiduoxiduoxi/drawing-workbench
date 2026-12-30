import { afterAll, expect, it, vi } from 'vitest'
import { bootPage, disposePage, page } from '../legacyPage'

afterAll(disposePage)

it('keeps saved images out of the grid until explicitly shown, including after a delayed scan', async () => {
  page.localStorage.setItem('wb_hist_hidden', 'true')
  bootPage()
  const wb = Reflect.get(page, 'WB')
  const button = document.querySelector<HTMLButtonElement>('#btnHistVisibility')!
  const day = document.querySelector<HTMLSelectElement>('#histDay')!
  const grid = document.querySelector<HTMLElement>('#hist')!
  const observe = vi.fn()
  const days = ['2026-12-25', '2026-12-24'].map(date => ({
    date, count: 1, files: [{ name: date + '.png', thumb: '/thumb/' + date, full: '/' + date, size: 100 }],
  }))
  Object.assign(page, {
    IntersectionObserver: class { observe = observe; disconnect() {} },
    fetch: async (url: string) => url.endsWith('/__wb_files')
      ? Response.json({ ok: true, days }) : new Response(null, { status: 404 }),
  })
  await wb.loadHistDays()
  expect(button.textContent).toBe('显示图片')
  expect(day.options).toHaveLength(2)
  day.selectedIndex = 1
  day.dispatchEvent(new page.Event('change'))
  expect(grid.querySelector('img, figure')).toBeNull()
  expect(observe).not.toHaveBeenCalled()
  grid.click()
  expect(document.querySelector('#lightbox.on')).toBeNull()

  button.click()
  expect(page.localStorage.getItem('wb_hist_hidden')).toBe('false')
  expect(grid.querySelector('img')?.src).toContain('/thumb/2026-12-24')
  expect(observe).toHaveBeenCalledTimes(1)
  document.querySelector<HTMLButtonElement>('#btnHistCompare')!.click()
  grid.querySelector('figure')!.click()
  expect(page.__WB_COMPARE_SYNC__!.picks).toHaveLength(1)
  button.click()
  expect(page.__WB_COMPARE_SYNC__!.picks).toHaveLength(0)
  expect(grid.querySelector('img, figure')).toBeNull()

  button.click()
  const pending = wb.loadHistDays()
  button.click()
  await pending
  expect(grid.querySelector('img, figure')).toBeNull()
  expect(page.localStorage.getItem('wb_hist_hidden')).toBe('true')
})
