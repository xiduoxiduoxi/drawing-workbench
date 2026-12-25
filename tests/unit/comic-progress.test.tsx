import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ComicProgressStrip } from '@/features/comic/ComicProgressStrip'
import { bootPage, disposePage, page } from '../legacyPage'

const story = JSON.stringify({
  outline: '雨夜', book: { pages: [{}, {}] },
  panels: [
    { pose: '等车', prompt: '{}', imgs: [{ url: 'a.png' }, { url: 'b.png' }] },
    { pose: '上车', prompt: '{}' },
    { pose: '挥手', prompt: '{}', planChanged: true },
  ],
})
const classic = page as typeof page & {
  cmRunHelperBtn(button: null, label: string, run: () => Promise<void>): Promise<void>
  cmRunPipeline(mode: string): Promise<void>
  cmEnqueueImg(id: string): Promise<boolean>
}
const strip = () => document.querySelector('.cm-progress')!.textContent
const bar = () => screen.queryByRole('progressbar')

beforeAll(() => {
  page.localStorage.setItem('wb_comic', story)
  bootPage()
})
afterEach(cleanup)
afterAll(disposePage)

it('reads the live comic, counts versions once, and excludes stale JSON without saving', () => {
  const writes = vi.spyOn(page.Storage.prototype, 'setItem')
  render(<ComicProgressStrip sync={page.__WB_COMIC_SYNC__!} />)
  act(() => page.openDrawerByView('comic'))
  expect(strip()).toContain('扩写 1/1')
  expect(strip()).toContain('分镜 3 格')
  expect(strip()).toContain('JSON 2/3')
  expect(strip()).toContain('出图 1/3')
  expect(strip()).toContain('漫画页 2')
  expect(bar()).toBeNull()
  fireEvent.click(document.querySelector('#cmSteps [data-step="3"]')!)
  expect(document.querySelector('.cm-progress')?.getAttribute('data-step')).toBe('3')
  page.__WB_MODERN__!.flushAll()
  expect(writes).not.toHaveBeenCalled()
  expect(page.localStorage.getItem('wb_comic')).toBe(story)
})

it('tracks the helper, compiler and separate image queue as each starts and stops', async () => {
  const writes = vi.spyOn(page.Storage.prototype, 'setItem')
  render(<ComicProgressStrip sync={page.__WB_COMIC_SYNC__!} />)
  const { COMIC } = Reflect.get(page, 'WB')
  Object.assign(page, {
    cmGenPromptOne: async () => true,
    cmGenImageOne: async () => {
      COMIC.panels[1].imgs.push({ url: 'c.png' })
      page.cmSyncProgress!()
      return true
    },
  })
  let task: Promise<unknown>
  act(() => { task = classic.cmRunHelperBtn(null, '', async () => {}) })
  expect(bar()).toBeTruthy()
  await act(async () => { await task })
  expect(bar()).toBeNull()
  act(() => { task = classic.cmRunPipeline('prompts') })
  expect(bar()?.getAttribute('aria-valuenow')).toBe('2')
  expect(bar()?.getAttribute('aria-valuemax')).toBe('3')
  await act(async () => { await task })
  expect(bar()).toBeNull()
  act(() => { task = classic.cmEnqueueImg(COMIC.panels[1].id) })
  expect(bar()?.getAttribute('aria-valuenow')).toBe('2')
  await act(async () => { await task })
  expect(strip()).toContain('出图 2/3')
  expect(bar()).toBeNull()
  expect(writes).not.toHaveBeenCalled()
})
