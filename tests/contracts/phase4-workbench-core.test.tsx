import { act, fireEvent } from '@testing-library/react'
import { afterAll, expect, it, vi } from 'vitest'
import { bootPage, disposePage, page } from '../legacyPage'

afterAll(disposePage)

it('boots the real entry without writing config or work and keeps both workbench portals across view and dialect changes', async () => {
  const cfg = JSON.stringify({
    cfx: { current: 'B', presets: [{ name: 'A' }, { name: 'B' }] },
    ctx: { current: 'tags', presets: {
      tags: { dialect: 'anima', entries: [] }, json: { dialect: 'moss', mossJson: true, entries: [] },
    } },
  }, null, 2)
  const work = '{ "caption": "A saved draft.", "extra": 0 }\n'
  page.localStorage.setItem('wb_cfg', cfg)
  page.localStorage.setItem('wb_work', work)
  const writes = vi.spyOn(page.Storage.prototype, 'setItem')
  bootPage()
  const wb: { flushSave(): void; pdSet(mode: string, quiet: boolean): void } = Reflect.get(page, 'WB')
  const keys = Object.keys(wb)
  expect(keys).toHaveLength(417)
  const el = (id: string) => document.getElementById(id)!
  const ids = ['aiNote', 'rwBar', 'rwMsg', 'secLive']
  const moving = ids.map(el)
  vi.stubGlobal('window', page)
  await act(async () => { await import('@/main') })
  const host = el('wbDrawPresetHost')
  const quick = el('cfxPresetQuick') as HTMLSelectElement
  expect(quick.value).toBe('B')
  expect(el('mossView').hidden).toBe(true)
  expect(el('secMoss').querySelector<HTMLTextAreaElement>('.mj-raw')?.value).toBe('A saved draft.')
  for (const view of ['comic', 'work'] as const) {
    await act(async () => page.openDrawerByView(view))
    expect(document.querySelector('.col.right > :first-child')).toBe(host)
    expect(host.nextElementSibling).toBe(el('workParams'))
    expect(host.querySelector('#cfxPresetQuick')).toBe(quick)
    for (const id of ['paramTitle', 'paramModels', 'paramSampling', 'paramSeed']) {
      expect(el(id).parentElement).toBe(el(view === 'comic' ? 'cmParams' : 'workParams'))
    }
  }
  wb.flushSave()
  page.__WB_MODERN__!.flushAll()
  expect(writes.mock.calls.map(([key]) => key)).toEqual(['wb_local_chars'])
  expect(page.localStorage.getItem('wb_cfg')).toBe(cfg)
  expect(page.localStorage.getItem('wb_work')).toBe(work)

  for (const mode of ['anima', 'moss', 'anima', 'moss']) {
    act(() => wb.pdSet(mode, true))
    const moss = mode === 'moss'
    expect(el('secMoss').classList.contains('hidden')).toBe(!moss)
    expect(el('finalBox').classList.contains('hidden')).toBe(moss)
    const parent = el(moss ? 'secMoss' : 'finalBox')
    ids.forEach((id, i) => {
      expect(document.querySelectorAll('#' + id)).toHaveLength(1)
      expect(parent.children[parent.children.length - ids.length + i]).toBe(moving[i])
    })
  }
  expect(document.querySelectorAll('#secMoss .mj-modes')).toHaveLength(1)
  expect(document.querySelectorAll('#secMoss .moss-json')).toHaveLength(1)
  expect(Reflect.get(page, 'WB')).toBe(wb)
  expect(Object.keys(wb)).toEqual(keys)
  fireEvent.click(el('btnMossEdit'))
  expect(el('drawerMoss').classList.contains('on')).toBe(true)
})
