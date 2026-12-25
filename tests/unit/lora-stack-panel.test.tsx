import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createCfxSync } from '@/compat/cfx'
import type { Lora } from '@/core/types/config'
import { LoraStackPanel } from '@/features/presets/LoraStackPanel'

afterEach(cleanup)

function mount(count = 2) {
  const stack: Lora[] = Array.from({ length: count }, (_, i) =>
    ({ name: `dir${i}\\style${i}.safetensors`, w: 0.7 }))
  stack[0].c = 0
  const saveCfx = vi.fn()
  const sync = createCfxSync({
    loraW0: v => Math.round(Math.max(-3, Math.min(3, v)) * 100) / 100,
    wbEditLoras(edit) {
      if (!edit(stack)) return
      saveCfx()
      sync.update(stack, 'A', -1)
    },
  })
  sync.update(stack, 'A', -1)
  const { container } = render(<LoraStackPanel sync={sync} />)
  const row = (index: number) => container.querySelector<HTMLElement>(`[data-lora="${index}"]`)!
  const click = (index: number, name: string) => fireEvent.click(within(row(index)).getByRole('button', { name }))
  expect(saveCfx).not.toHaveBeenCalled()
  return { container, stack, saveCfx, sync, row, click }
}

it('commits model and CLIP weights independently, retaining zero, with no mount or blur save', () => {
  const { stack, click, row, saveCfx } = mount()
  expect(screen.queryByRole('searchbox')).toBeNull()
  const input = within(row(0)).getByLabelText('模型权重')
  expect((screen.getByLabelText('CLIP 权重') as HTMLInputElement).value).toBe('0')
  click(0, '模型权重增加 0.05')
  expect(stack[0]).toMatchObject({ w: 0.75, c: 0 })
  click(0, '模型权重减少 0.05')
  expect(stack[0].w).toBe(0.7)
  fireEvent.change(input, { target: { value: '-1.126' } })
  fireEvent.blur(input)
  expect(stack[0].w).toBe(-1.13)
  fireEvent.keyDown(input, { key: 'ArrowUp' })
  expect(stack[0].w).toBe(-1.08)
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(stack[0].w).toBe(-1.13)
  click(0, '停用')
  expect(stack[0]).toMatchObject({ off: true, c: 0, w: -1.13 })
  expect(row(0).classList.contains('off')).toBe(true)
  click(0, '启用')
  fireEvent.change(screen.getByLabelText('CLIP 权重'), { target: { value: '0.25' } })
  expect(stack[0]).toMatchObject({ off: false, c: 0.25, w: -1.13 })
  click(1, '独立设置 CLIP')
  click(1, 'CLIP 权重减少 0.05')
  expect(stack[1]).toMatchObject({ w: 0.7, c: 0.65 })
  click(1, 'CLIP 跟随模型')
  expect(stack[1]).not.toHaveProperty('c')
  expect(saveCfx).toHaveBeenCalledTimes(11)
})

it('captures one pointer, scrubs by distance and clamps without redundant saves', () => {
  const { stack, row, saveCfx } = mount()
  const handle = row(0).querySelector<HTMLElement>('.lora-scrub')!
  Object.assign(handle, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
  fireEvent.pointerDown(handle, { pointerId: 3, button: 0, clientX: 100 })
  expect(handle.setPointerCapture).toHaveBeenCalledWith(3)
  fireEvent.pointerMove(handle, { pointerId: 4, clientX: 120 })
  fireEvent.pointerMove(handle, { pointerId: 3, clientX: 102 })
  expect(saveCfx).not.toHaveBeenCalled()
  fireEvent.pointerMove(handle, { pointerId: 3, clientX: 124 })
  expect(stack[0].w).toBe(0.76)
  fireEvent.pointerMove(handle, { pointerId: 3, clientX: 80 })
  expect(stack[0].w).toBe(0.65)
  fireEvent.pointerMove(handle, { pointerId: 3, clientX: 1600 })
  fireEvent.pointerUp(handle, { pointerId: 3 })
  fireEvent.pointerMove(handle, { pointerId: 3, clientX: 12 })
  expect(stack[0]).toMatchObject({ w: 3, c: 0 })
  expect(saveCfx).toHaveBeenCalledTimes(3)
})

it('keeps real indices under filtering, reorders by buttons and drag, deletes and reveals additions', () => {
  const { stack, container, sync, saveCfx, row, click } = mount(6)
  const original = stack.slice()
  const filter = screen.getByRole('searchbox')
  fireEvent.change(filter, { target: { value: 'DIR4/' } })
  expect(container.querySelectorAll('.lora-row')).toHaveLength(1)
  expect(row(4).textContent).toContain('style4')
  expect(stack).toEqual(original)
  expect(saveCfx).not.toHaveBeenCalled()
  click(4, '上移')
  expect(stack[3]).toBe(original[4])
  click(3, '下移')
  expect(stack).toEqual(original)
  const scrollIntoView = vi.fn()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
  try {
    stack.push({ name: 'added', w: 1 })
    act(() => sync.update(stack, 'A', 6))
    expect(row(6).classList.contains('flash')).toBe(true)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  }
  fireEvent.dragStart(row(0).querySelector('.idx')!, { dataTransfer: { setData: vi.fn() } })
  fireEvent.dragOver(row(3))
  fireEvent.drop(row(3))
  expect(stack[3]).toBe(original[0])
  click(3, '删除')
  expect(stack).not.toContain(original[0])
  expect(saveCfx).toHaveBeenCalledTimes(4)
})
