import { readFileSync } from 'node:fs'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { afterAll, expect, it, vi } from 'vitest'
import { bootPage, disposePage, page } from '../legacyPage'
import type { CompareMeta } from '@/core/history/compareDiff'

afterAll(disposePage)

const el = (selector: string) => document.querySelector<HTMLElement>(selector)!
const click = (selector: string) => fireEvent.click(el(selector))
const studio = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="双图对比"]')

// Split a real PNG tEXt prompt chunk across reads. IDAT only needs a header:
// the classic parser cancels the stream there, before reading image pixels.
function diskPng() {
  const prompt = JSON.stringify({
    1: { class_type: 'CLIPTextEncode', inputs: { text: 'from disk' } },
    2: { class_type: 'KSampler', inputs: { positive: ['1', 0], seed: 72, steps: 17, cfg: 2 } },
    3: { class_type: 'LoraLoader', inputs: { lora_name: 'disk', strength_model: 0.75 } },
  })
  const body = Buffer.from('prompt\0' + prompt)
  const header = Buffer.from('89504e470d0a1a0a0000000074455874', 'hex')
  header.writeUInt32BE(body.length, 8)
  const bytes = Buffer.concat([header, body, Buffer.alloc(8), Buffer.from('IDAT')])
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 23))
      controller.enqueue(bytes.subarray(23))
      controller.close()
    },
  }))
}

it('uses one selection across saved files, newest-first stage and lightbox with the real modern entry', async () => {
  const saved = { wb_hist_mode: '"session"', wb_cfg: '{ "save": { "dir": "test" } }', wb_work: '{ "caption": "original" }' }
  for (const [key, value] of Object.entries(saved)) page.localStorage.setItem(key, value)
  const writes = vi.spyOn(page.Storage.prototype, 'setItem')
  bootPage()
  // Classic script globals belong to the VM window, not Vitest's global proxy.
  vi.stubGlobal('window', page)
  await act(async () => { await import('@/main') })
  const wb: {
    history: { urls: string[]; meta: CompareMeta }[]
    cfg: { seed: number }
    renderHistory(): void
    allHistItems(): { full: string }[]
    appendShot(url: string, meta: CompareMeta): void
    flushSave(): void
    lbNow(): { full: string; meta?: CompareMeta }
  } = Reflect.get(page, 'WB')
  const sync = page.__WB_COMPARE_SYNC__!
  expect(Object.keys(wb)).toHaveLength(417)
  expect(document.querySelector('#wb-topbar-root .wb-topbar')).toBeTruthy()
  expect(el('#histBox .hist-head #btnHistCompare').textContent).toBe('对比')
  expect(el('#lightbox .bar #lbCompare').textContent).toBe('选为对比')
  wb.flushSave()
  expect(writes.mock.calls.map(([key]) => key)).toEqual(['wb_local_chars'])
  writes.mockClear()
  const css = readFileSync('app.css', 'utf8').replace(/\s+/g, '')
  expect(css).toContain('grid-template-columns:repeat(auto-fill,var(--hist-thumb,160px))')
  expect(css).toContain('grid-auto-rows:max-content')
  expect(css).toMatch(/\.histimg\{[^}]*aspect-ratio:3\/4/)
  const meta = { seed: 8, steps: 12, pos: 'session' }
  wb.history.push({ urls: ['/a.png', '/b.png'], meta })
  wb.renderHistory()
  expect(wb.allHistItems()).toHaveLength(2)
  expect(el('#histTitle').textContent).toBe('历史文件')
  expect(document.querySelector('#histSwitch, #btnClearHist, [data-hist], [data-hmode]')).toBeNull()
  expect(el('#histFileBar').classList.contains('hidden')).toBe(false)
  wb.appendShot('/b.png', { seed: 9, pos: 'stage' })
  wb.appendShot('/a.png', meta)
  const first = '#imgs [data-shot="1"]'
  const second = '#imgs [data-shot="0"]'
  click('#btnHistCompare')
  click(first + ' img')
  expect(el('#imgs figure').dataset.compare).toBe('A')
  click(first)
  expect(sync.picks).toHaveLength(0)
  click(second)
  click('#btnHistCompare')
  expect(sync.compareMode).toBe(false)
  expect(document.querySelector('[data-compare]')).toBeNull()
  click('#btnHistCompare')
  click(second)
  click(first)
  expect(studio()).toBeTruthy()
  expect(el(first).dataset.compare).toBe('B')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(studio()).toBeNull()
  expect(writes).not.toHaveBeenCalled()

  const disk = 'http://127.0.0.1:8199/disk.png'
  const read = vi.fn(diskPng)
  Object.assign(page, {
    TextDecoder,
    IntersectionObserver: class { observe() {} disconnect() {} },
    fetch: async (url: string) => {
      if (url === disk) return read()
      if (url.endsWith('/__wb_files')) return Response.json({
        ok: true, days: [{ date: '2026-12-25', count: 1, files: [
          { name: 'disk.png', full: disk, thumb: '/thumb', size: 200, time: '10:00' },
        ] }],
      })
      return new Response(null, { status: 404 })
    },
  })
  click('#btnHistCompare')
  click(first)
  click('#btnHistRefresh')
  await waitFor(() => expect(el('#hist [data-fidx]')).toBeTruthy())
  expect(read).not.toHaveBeenCalled()
  await act(async () => { click('#hist [data-fidx] img') })
  expect(sync.picks[1].meta).toMatchObject({ pos: 'from disk', seed: 72 })
  wb.renderHistory()
  expect(el('#hist [data-fidx]').dataset.compare).toBe('B')
  expect(el(first).dataset.compare).toBe('A')
  expect(studio()?.textContent).toContain('8 → 72')
  expect(studio()?.textContent).toContain('仅 B')
  expect(el('#lightbox').classList.contains('on')).toBe(false)
  click('.cmp-studio [data-close]')
  click('#hist [data-fidx]')
  await waitFor(() => expect(wb.lbNow().meta?.seed).toBe(72))
  expect(read).toHaveBeenCalledTimes(1)
  click('#lbClose')
  await waitFor(() => expect(document.activeElement).toBe(el('#btnHistCompare')))
  expect(el('#hist [data-fidx]')).toBeTruthy()
  el('#btnReqHis').focus()
  click('#btnReqHis')
  await waitFor(() => expect(document.activeElement).toBe(el('#reqHisSearch')))
  click(first)
  expect(el('#lightbox').classList.contains('on')).toBe(true)
  click('#lbCompare')
  expect(sync.picks).toHaveLength(1)
  fireEvent.keyDown(document, { key: 'ArrowRight' })
  expect(wb.lbNow().full).toContain('/b.png')
  expect(el('#lbCompare').textContent).toBe('作为 B 对比')
  click('#lbPrev')
  expect(wb.lbNow().full).toContain('/a.png')
  click('#lbNext')
  click('#lbCompare')
  expect(el('#lightbox').classList.contains('on')).toBe(false)
  expect(studio()).toBeTruthy()
  expect(Object.keys(wb)).toHaveLength(417)
  wb.flushSave()
  for (const [key, value] of Object.entries(saved)) expect(page.localStorage.getItem(key)).toBe(value)
  fireEvent.click(within(studio()!).getByRole('button', { name: '回填 A' }))
  expect(wb.cfg.seed).toBe(8)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(studio()).toBeNull()
  expect(el('#drawerReqHis').classList.contains('on')).toBe(true)
  await waitFor(() => expect(el('#drawerReqHis').contains(document.activeElement)).toBe(true))
  fireEvent.keyDown(document, { key: 'Escape' })
  await waitFor(() => expect(document.activeElement).toBe(el('#btnReqHis')))
})
