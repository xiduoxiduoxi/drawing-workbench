import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { DrawPresetQuickBar } from '@/features/workbench/DrawPresetQuickBar'
import { MossPromptPanel } from '@/features/workbench/MossPromptPanel'
import { bootPage, disposePage, page } from '../legacyPage'

const el = (id: string) => document.getElementById(id)!
const value = (id: string) => (el(id) as HTMLInputElement).value
const wb = (): {
  ST: { caption: string; override: string }
  cfxApply(name: string): void
  cfxMenuAction(action: string): void
  cfxMovePreset(from: number, to: number): void
  renderCfxPresets(): void
  renderMoss(): void
  composeShot(): string
  flushSave(): void
} => Reflect.get(page, 'WB')
const second = {
  name: 'B', fixed: { pos: '' }, params: { steps: 18, cfg: 1.5 },
  comfy: { sel: 'unet:blue.safetensors', clip: 'encoder', loras: [{ name: 'ink.safetensors', w: 0.5 }] },
}
const doc = {
  summary: { caption: 'River.', meta: ['ink'], canvas: 'single' },
  shot: { camera: 'Wide', composition: 'Centered', action: 'Waiting' },
  items: [
    { label: 'character', caption: 'A traveller.', bbox: [-40, -20, 60, 90] },
    { label: 'object', caption: 'A ferry.' },
    { label: 'text', text: 'EAST', caption: 'A sign.' },
    { label: 'photo_background', caption: 'Clouds.' },
  ],
}
const caption = JSON.stringify(doc, null, 2)
beforeAll(() => {
  page.localStorage.setItem('wb_cfg', JSON.stringify({
    fixed: { pos: '' },
    ctx: { current: 'json', presets: { json: { dialect: 'moss', mossJson: true, entries: [] } } },
    cfx: { current: 'A', presets: [{ name: 'A', fixed: { pos: '' } }, second] },
  }))
  page.localStorage.setItem('wb_work', JSON.stringify({ caption }))
  bootPage()
})
afterEach(() => {
  cleanup()
  wb().flushSave()
  page.openDrawerByView('work')
})
afterAll(disposePage)

function mountPresets() {
  render(<DrawPresetQuickBar sync={page.__WB_WORKBENCH_SYNC__!} />, { container: el('wbDrawPresetHost') })
  return el('cfxPresetQuick') as HTMLSelectElement
}
function mountMoss(text = caption) {
  wb().ST.caption = text
  wb().renderMoss()
  render(<MossPromptPanel sync={page.__WB_WORKBENCH_SYNC__!} />, { container: el('wbMossPromptHost') })
  return within(el('secMoss'))
}

it('mounts, refreshes and opens settings without writes, then flushes pending edits to A before applying B', () => {
  const writes = vi.spyOn(page.Storage.prototype, 'setItem')
  const apply = vi.spyOn(wb(), 'cfxApply')
  const select = mountPresets()
  act(() => wb().renderCfxPresets())
  expect(Array.from(select.options, opt => opt.text)).toEqual(['A', 'B'])
  expect(select.value).toBe('A')
  fireEvent.click(el('btnOpenCfxQuick'))
  expect(el('drawerCfx').classList.contains('on')).toBe(true)
  wb().flushSave()
  expect(writes).not.toHaveBeenCalled()
  expect(apply).not.toHaveBeenCalled()
  fireEvent.input(el('setFixedPos'), { target: { value: 'pending' } })
  fireEvent.change(select, { target: { value: 'B' } })
  expect(apply).toHaveBeenCalledExactlyOnceWith('B')
  expect(select.title).toContain('18 步')
  expect(['cfxPreset', 'steps', 'cfg', 'ckpt', 'clip'].map(value)).toEqual(['B', '18', '1.5', second.comfy.sel, 'encoder'])
  expect(el('loraList').textContent).toContain('ink')
  expect(el('finalBody').textContent).toBe(wb().composeShot())
  wb().flushSave()
  const saved = JSON.parse(page.localStorage.getItem('wb_cfg')!)
  expect(saved.cfx.presets[0].fixed.pos).toBe('pending')
  expect(saved.cfx.presets[1]).toEqual(second)
  expect(saved.cfx.current).toBe('B')
})

it('follows drawer creation, renaming, order, deletion, selection, import and agent changes', async () => {
  const select = mountPresets()
  const names = () => Array.from(select.options, option => option.value)
  vi.spyOn(page, 'prompt').mockReturnValueOnce('C').mockReturnValueOnce('D')
  vi.spyOn(page, 'confirm').mockReturnValue(true)
  act(() => wb().cfxMenuAction('new'))
  expect(select.value).toBe('C')
  act(() => wb().cfxMenuAction('rename'))
  expect(select.value).toBe('D')
  act(() => wb().cfxMovePreset(2, 0))
  expect(names()).toEqual(['D', 'A', 'B'])
  act(() => wb().cfxMenuAction('delete'))
  expect(names()).toEqual(['A', 'B'])
  fireEvent.change(el('cfxPreset'), { target: { value: 'B' } })
  expect(select.value).toBe('B')
  const file = { text: async () => JSON.stringify({ ...second, name: 'Imported' }) }
  await act(async () => { fireEvent.change(el('cfxFile'), { target: { files: [file] } }) })
  expect(select.value).toBe('Imported')
  const write = Reflect.get(page, 'agentPresetWrite')
  act(() => { write({ mode: 'preset_rename', renames: [['Imported', 'Agent']] }) })
  expect(names()).toEqual(['A', 'B', 'Agent'])
  expect(select.value).toBe('Agent')
  act(() => { write({ mode: 'preset_select', name: 'B' }) })
  expect(select.value).toBe('B')
  act(() => { write({ mode: 'preset_delete', name: 'Agent' }) })
  expect(names()).toEqual(['A', 'B'])
  expect(select.value).toBe('B')
})

it('edits collapsible cards through the drawer input path, updates the final JSON and saves only on input', () => {
  const writes = vi.spyOn(page.Storage.prototype, 'setItem')
  const panel = mountMoss()
  expect(el('mossView').hidden).toBe(true)
  expect(el('secMoss').querySelectorAll('details.mj-card')).toHaveLength(6)
  fireEvent.click(panel.getByText('源码'))
  expect((panel.getByLabelText('JSON 源码') as HTMLTextAreaElement).value).toBe(caption)
  fireEvent.click(panel.getByText('分块'))
  wb().flushSave()
  expect(writes).not.toHaveBeenCalled()
  wb().ST.override = 'old'
  el('btnRewriteVer').classList.remove('hidden')
  const edit = (path: string, text: string) => fireEvent.change(panel.getByLabelText(path), { target: { value: text } })
  const camera = panel.getByLabelText('shot.camera')
  edit('shot.camera', '')
  expect(panel.getByLabelText('shot.camera')).toBe(camera)
  edit('shot.camera', 'Close-up')
  edit('items[0].bbox', '[-30, ')
  expect(JSON.parse(wb().ST.caption).items[0].bbox).toEqual(doc.items[0].bbox)
  edit('items[0].bbox', '[-30, -20, 50, 80]')
  edit('summary.meta[0]', 'watercolor')
  const next = wb().ST.caption
  expect(next).not.toContain('\n')
  expect(JSON.parse(next)).toMatchObject({
    summary: { meta: ['watercolor'] }, shot: { camera: 'Close-up' }, bbox_format: 'yxyx',
  })
  expect(JSON.parse(next).items[0].bbox).toEqual([-30, -20, 50, 80])
  expect(wb().ST.override).toBe('')
  expect(el('btnRewriteVer').classList.contains('hidden')).toBe(true)
  expect(value('mossCaption')).toBe(next)
  expect(el('mossView').textContent).toBe(next)
  expect(wb().composeShot()).toBe(next)
  expect(el('finalBody').textContent).toBe(next)
  wb().flushSave()
  expect(writes).toHaveBeenCalledExactlyOnceWith('wb_work', expect.any(String))
  expect(JSON.parse(page.localStorage.getItem('wb_work')!).caption).toBe(next)
})

it('copies only the trimmed caption, keeps both raw editors synchronized and handles empty text', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(page.navigator, 'clipboard', { configurable: true, value: { writeText } })
  const panel = mountMoss('')
  const raw = panel.getByLabelText('JSON 源码') as HTMLTextAreaElement
  const copy = el('btnMossCopy')
  fireEvent.click(copy)
  expect(el('toast').textContent).toBe('还没有正文')
  expect(writeText).not.toHaveBeenCalled()
  for (const text of ['{oops', '  The river.  ']) {
    fireEvent.input(el('mossCaption'), { target: { value: text } })
    expect(raw.hidden).toBe(false)
    expect(raw.value).toBe(text)
    expect(panel.queryByText('概述')).toBeNull()
  }
  await act(async () => { fireEvent.click(copy) })
  expect(writeText).toHaveBeenCalledExactlyOnceWith('The river.')
  expect(el('toast').textContent).toContain('10 字')
  expect(el('drawerMoss').classList.contains('on')).toBe(false)
  fireEvent.change(raw, { target: { value: JSON.stringify(doc) } })
  expect(value('mossCaption')).toBe(JSON.stringify(doc))
  fireEvent.click(panel.getByText('分块'))
  expect(panel.getByText('概述')).toBeTruthy()
})
