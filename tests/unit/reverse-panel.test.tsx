import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { bindReverse } from '@/compat/reverse'
import { ReversePanel } from '@/features/reverse/ReversePanel'
import { bootPage, disposePage, page } from '../legacyPage'

const fixture = {
  summary: { caption: 'Original.' },
  items: [{ label: 'object', caption: 'Red lantern.' }],
}
const byId = (id: string) => document.getElementById(id)!
const raw = () => byId('revOut') as HTMLTextAreaElement
const send = () => byId('btnRevSendMain') as HTMLButtonElement
const wb = (): {
  ST: { caption: string; override: string; neg: string[] }
  cfg: { ai: unknown; cfx: unknown; ctx: unknown }
  revOut(): string
  revShowJson(value: unknown): void
  revClear(): void
  revLoadSrc(src: string, name: string): Promise<void>
  revGo(): Promise<void>
  revRewrite(): Promise<void>
  flushSave(): void
} => Reflect.get(page, 'WB')

const chat = vi.fn()
const copy = vi.fn()
let sync: ReturnType<typeof bindReverse>
beforeAll(() => {
  page.localStorage.setItem('wb_cfg', JSON.stringify({
    ctx: { current: 'A', presets: { A: { dialect: 'moss', entries: [], mossJson: true } } },
  }))
  bootPage()
  Object.assign(page, {
    chatWithTools: chat, ccCopyText: copy,
    revDecode: async () => ({ url: 'compressed.jpg', name: 'test', w: 1024, h: 1024 }),
  })
})
beforeEach(() => {
  chat.mockReset()
  wb().revClear()
  page.openDrawerByView('rev')
  sync = bindReverse(page, raw())
  render(<ReversePanel sync={sync} raw={raw()} zoomRoot={byId('revZoomRoot')} />)
})
afterEach(() => {
  cleanup()
  sync.dispose()
  page.openDrawerByView('work')
})
afterAll(disposePage)

it('keeps one #revOut synchronized with both modes, copy and a send from comic, preserving isolation', () => {
  expect(send().disabled).toBe(true)
  const original = raw()
  const { cfg, ST } = wb()
  const settings = () => JSON.stringify([cfg.ai, cfg.cfx, cfg.ctx])
  const saved = settings()
  Object.assign(ST, { caption: 'Main', override: 'override', neg: ['existing'] })
  act(() => {
    page.openDrawerByView('comic')
    page.openDrawerByView('rev')
    wb().revShowJson(fixture)
  })
  expect(send().disabled).toBe(false)
  fireEvent.change(screen.getByLabelText('summary.caption'), { target: { value: 'Edited.' } })
  const edited = JSON.stringify({ ...fixture, summary: { caption: 'Edited.' } })
  expect(document.querySelectorAll('#revOut')).toHaveLength(1)
  expect(raw()).toBe(original)
  expect(raw().value).toBe(edited)
  expect(wb().revOut()).toBe(edited)
  fireEvent.click(byId('btnRevCopy'))
  expect(copy).toHaveBeenCalledWith(edited, 'JSON 已复制')
  fireEvent.click(screen.getByText('源码'))
  const next = edited.replace('Edited.', 'Final.')
  fireEvent.change(screen.getByLabelText('JSON 源码'), { target: { value: next } })
  expect(raw().value).toBe(next)
  expect(wb().revOut()).toBe(next)
  expect(ST.caption).toBe('Main')
  fireEvent.click(screen.getByText('分块'))
  expect(screen.getByDisplayValue('Final.')).toBeTruthy()
  fireEvent.click(send())
  wb().flushSave()
  expect(ST).toMatchObject({ caption: next, override: '', neg: ['existing'] })
  expect((byId('mossCaption') as HTMLTextAreaElement).value).toBe(next)
  expect(JSON.parse(page.localStorage.getItem('wb_work')!).caption).toBe(next)
  expect(page.__WB_TOPBAR_SYNC__!.getSnapshot()).toMatchObject({ mainView: 'work', activeDrawer: null })
  expect(byId('toast').textContent).toBe('已送入主工作台')
  expect(settings()).toBe(saved)
})

it('uses the edited snapshot for layout and rewrite and retains edits on both versions', async () => {
  chat.mockResolvedValueOnce({ type: 'finish', data: { caption: JSON.stringify(fixture), negative: ['dust'] } })
  await act(async () => {
    await wb().revLoadSrc('source.png', 'test')
    await wb().revGo()
  })
  fireEvent.change(screen.getByLabelText('summary.caption'), { target: { value: 'Layout edit' } })
  const snapshot: () => { cap: string } = Reflect.get(page, 'revCurrentSnap')
  expect(snapshot().cap).toBe(raw().value)
  chat.mockResolvedValueOnce({ type: 'finish', data: { caption: JSON.stringify(fixture) } })
  await act(async () => wb().revRewrite())
  expect(JSON.stringify(chat.mock.calls[1][0])).toContain('Layout edit')
  fireEvent.change(screen.getByLabelText('items[0].caption'), { target: { value: 'Rewritten lantern' } })
  fireEvent.click(byId('btnRevVer'))
  expect(screen.getByDisplayValue('Layout edit')).toBeTruthy()
  fireEvent.click(byId('btnRevVer'))
  expect(screen.getByDisplayValue('Rewritten lantern')).toBeTruthy()
  wb().ST.neg = []
  fireEvent.click(send())
  expect(wb().ST.neg).toContain('dust')
  expect(wb().ST.caption).toContain('Rewritten lantern')
})

it('preserves existing negatives when the generated result supplies none, even after editing', async () => {
  wb().ST.neg = ['existing']
  chat.mockResolvedValueOnce({ type: 'finish', data: { caption: JSON.stringify(fixture) } })
  await act(async () => {
    await wb().revLoadSrc('source.png', 'test')
    await wb().revGo()
  })
  expect(wb().ST.neg).toEqual(['existing'])
  fireEvent.change(screen.getByLabelText('summary.caption'), { target: { value: 'Edited again' } })
  fireEvent.click(send())
  expect(wb().ST.neg).toEqual(['existing'])
})

it('zooms the original independently of replacement and isolates Escape and click dismissal', async () => {
  const picker = vi.spyOn(byId('revFile'), 'click').mockImplementation(() => {})
  await act(async () => wb().revLoadSrc('original.png', 'test'))
  fireEvent.click(byId('revDrop'))
  expect(picker).toHaveBeenCalledOnce()
  const zoom = screen.getByLabelText('放大参考图')
  fireEvent.click(zoom)
  expect(screen.getByAltText('参考图').getAttribute('src')).toBe('original.png')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByLabelText('参考图预览')).toBeNull()
  expect(byId('drawerRev').classList.contains('on')).toBe(true)
  fireEvent.click(zoom)
  fireEvent.click(screen.getByAltText('参考图'))
  expect(screen.queryByLabelText('参考图预览')).toBeNull()
  expect(picker).toHaveBeenCalledOnce()
  fireEvent.click(byId('btnRevClear'))
  expect(screen.queryByLabelText('放大参考图')).toBeNull()
  expect(send().disabled).toBe(true)
})
