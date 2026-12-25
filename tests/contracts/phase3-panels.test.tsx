import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterAll, expect, it, vi } from 'vitest'
import { createCfxSync } from '@/compat/cfx'
import { bindReverse } from '@/compat/reverse'
import { LoraStackPanel } from '@/features/presets/LoraStackPanel'
import { ReversePanel } from '@/features/reverse/ReversePanel'
import { bootPage, disposePage, page } from '../legacyPage'

afterAll(disposePage)

it('mounts both portals with zero writes, saves the old stack once and restores classic ownership', () => {
  const loras = Array.from({ length: 6 }, (_, n) => ({ name: 'A' + n, w: 0.3, c: 0 }))
  const second = { name: 'B', comfy: { loras: [{ name: 'other', w: 1, c: 0.2 }] } }
  const config = {
    comfy: { loras },
    cfx: { current: 'A', presets: [{ name: 'A', comfy: { loras } }, second] },
  }
  const original = JSON.stringify(config, null, 2)
  page.localStorage.setItem('wb_cfg', original)
  const writes = vi.spyOn(page.Storage.prototype, 'setItem')
  bootPage()
  const wb: {
    flushSave(): void
    cfxApply(name: string, quiet: boolean): void
    cfxMenuAction(action: string): void
    loraAddByName(name: string, quiet: boolean): void
  } = Reflect.get(page, 'WB')
  expect(Object.keys(wb)).toHaveLength(417)
  const sync = createCfxSync(page)
  const list = document.getElementById('loraList')!
  const raw = document.querySelector<HTMLTextAreaElement>('#revOut')!
  const reverse = bindReverse(page, raw)
  page.wbSetLoraOwner!(sync)
  try {
    render(<LoraStackPanel sync={sync} />, { container: list })
    render(<ReversePanel sync={reverse} raw={raw} zoomRoot={document.getElementById('revZoomRoot')!} />)
    const filter = within(list).getByRole('searchbox', { hidden: true })
    fireEvent.input(filter, { target: { value: 'A4' } })
    fireEvent.change(filter, { target: { value: 'A5' } })
    wb.flushSave()
    expect(writes).not.toHaveBeenCalled()
    expect(page.localStorage.getItem('wb_cfg')).toBe(original)
    const old = sync.getSnapshot().rows[0]
    fireEvent.click(list.querySelector('[data-lora="5"] [data-act="wp"]')!)
    act(() => wb.cfxApply('B', true))
    expect(list.querySelectorAll('.lora-row')).toHaveLength(1)
    expect(list.textContent).toContain('other')
    sync.weight(old, 'w', -3)
    wb.flushSave()
    const saved = JSON.parse(page.localStorage.getItem('wb_cfg')!)
    expect(saved.cfx.current).toBe('B')
    expect(saved.cfx.presets[0].comfy.loras[5]).toEqual({ name: 'A5', w: 0.35, c: 0 })
    expect(saved.cfx.presets[1]).toEqual(second)
    expect(saved.comfy.loras).toEqual(second.comfy.loras)
    expect(Object.keys(wb)).toHaveLength(417)
    act(() => wb.loraAddByName('new.safetensors', true))
    expect(list.querySelector('.flash')?.textContent).toContain('new.safetensors')
    const workflow = JSON.stringify({
      1: { class_type: 'LoraLoader', inputs: { lora_name: 'from-workflow', strength_model: 1, strength_clip: 0 } },
    })
    fireEvent.input(document.getElementById('setWorkflow')!, { target: { value: workflow } })
    vi.spyOn(page, 'confirm').mockReturnValue(false)
    act(() => wb.cfxMenuAction('harvest'))
    expect(sync.getSnapshot().rows.map(row => row.name)).toEqual(['other', 'new.safetensors', 'from-workflow.safetensors'])
    expect(sync.getSnapshot().rows[2].c).toBe(0)
  } finally {
    cleanup()
    reverse.dispose()
    page.wbSetLoraOwner!(undefined)
  }
  expect(raw.hidden).toBe(false)
  expect(list.querySelectorAll('.lora-row')).toHaveLength(3)
})
