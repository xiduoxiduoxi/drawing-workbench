import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createCompareSync, type CompareItem } from '@/compat/compare'
import type { CompareMeta } from '@/core/history/compareDiff'
import { CompareOverlay } from '@/features/history/CompareOverlay'

afterEach(cleanup)

const a = { id: 'a', full: '/a.png', meta: { seed: 0, steps: 12, sampleStage: 1, loras: [
  { name: 'sky', w: 0.4 }, { name: 'same', w: 1 }, { name: 'left', w: 0.1 },
] } }
const b = { id: 'b', full: '/b.png', meta: { seed: 3, steps: 12, sampleStage: 2, loras: [
  { name: 'sky', w: 0.8 }, { name: 'same', w: 1 }, { name: 'right', w: 0.1 },
] } }

function mount(second: CompareItem = b) {
  const backfill = vi.fn()
  const sync = createCompareSync(backfill)
  sync.pick(a)
  sync.pick(second)
  render(<CompareOverlay sync={sync} />)
  const dialog = screen.getByRole('dialog', { name: '双图对比' })
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  return { sync, dialog, backfill }
}
const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(button(name))

it('switches views, clips both sides and supports captured pointer and bounded keyboard movement', () => {
  const { dialog } = mount()
  expect(button('并排对比').getAttribute('aria-pressed')).toBe('true')
  click('卷帘对比')
  const divider = screen.getByRole('slider', { name: '对比分割位置' })
  const position = () => Number(divider.getAttribute('aria-valuenow'))
  expect(position()).toBe(50)
  fireEvent.keyDown(divider, { key: 'ArrowLeft' })
  expect(position()).toBe(48)
  fireEvent.keyDown(divider, { key: 'ArrowRight', shiftKey: true })
  expect(position()).toBe(58)
  Object.assign(divider, { setPointerCapture: vi.fn() })
  Object.assign(divider.parentElement!, { getBoundingClientRect: () => ({ width: 400, left: 20 }) })
  fireEvent.pointerDown(divider, { pointerId: 6, clientX: 220, button: 0 })
  expect(divider.setPointerCapture).toHaveBeenCalledWith(6)
  fireEvent.pointerMove(divider, { pointerId: 6, clientX: 320 })
  expect(position()).toBe(75)
  expect([...dialog.querySelectorAll('figure')].map(el => el.style.clipPath)).toEqual([
    'inset(0 25% 0 0)', 'inset(0 0 0 75%)',
  ])
  fireEvent.pointerMove(divider, { pointerId: 6, clientX: 500 })
  fireEvent.pointerUp(divider, { pointerId: 6 })
  fireEvent.pointerMove(divider, { pointerId: 6, clientX: 5 })
  expect(position()).toBe(100)
  click('并排对比')
  expect(screen.queryByRole('slider')).toBeNull()
})

it('shares zoom and pan across both frames and resets to fit or native pixels', () => {
  const { dialog } = mount()
  const images = Array.from(dialog.querySelectorAll('img'))
  const viewport = images[0].closest('figure')!.parentElement!
  images.forEach(img => Object.assign(img, { width: 600, height: 500 }))
  fireEvent.wheel(viewport, { deltaY: -1 })
  expect(screen.getByText('110%')).toBeTruthy()
  click('+')
  fireEvent.pointerDown(viewport, { button: 0, pointerId: 2, clientX: 30, clientY: 20 })
  fireEvent.pointerMove(viewport, { pointerId: 2, clientX: 70, clientY: 60 })
  expect(images.map(img => img.style.transform)).toEqual(Array(2).fill('translate(40px,40px) scale(1.35)'))
  click('1:1')
  expect(viewport.dataset.native).toBe('true')
  click('适应')
  expect(viewport.dataset.native).toBe('false')
  expect(images[0].style.transform).toBe('translate(0px,0px) scale(1)')
})

it('shows only differences by default, toggles the strip, swaps and backfills the current sides', () => {
  const { dialog, backfill } = mount()
  expect(dialog.textContent).toContain('权重变化 0.4 → 0.8')
  expect(dialog.textContent).toContain('1 个 LoRA 相同')
  expect(dialog.textContent).toContain('仅 A')
  expect(dialog.textContent).toContain('仅 B')
  expect(dialog.textContent).not.toContain('步数')
  click('仅看差异')
  expect(dialog.textContent).toContain('步数')
  click('全部参数')
  click('参数与 LoRA')
  expect(dialog.textContent).not.toContain('权重变化')
  click('参数与 LoRA')
  click('交换 A/B')
  expect(screen.getByAltText('A').getAttribute('src')).toBe('/b.png')
  expect(dialog.textContent).toContain('权重变化 0.8 → 0.4')
  click('回填 A')
  click('回填 B')
  expect(backfill.mock.calls).toEqual([[b.meta], [a.meta]])
})

it('resolves a pending disk selection on the correct side after a swap', async () => {
  let finish!: (meta: CompareMeta) => void
  const read = vi.fn(() => new Promise<CompareMeta>(resolve => { finish = resolve }))
  const { dialog, backfill } = mount({ id: 'file', full: '/disk.png', resolveMeta: read })
  expect(read).toHaveBeenCalledTimes(1)
  expect(dialog.textContent).toContain('正在读取 PNG')
  expect(button('回填 B').hasAttribute('disabled')).toBe(true)
  click('交换 A/B')
  await act(async () => finish(b.meta))
  expect(dialog.textContent).toContain('权重变化 0.8 → 0.4')
  click('回填 A')
  expect(backfill).toHaveBeenCalledWith(b.meta)
})

it('uses decoded second-pass dimensions for comparison without changing the backfill canvas', () => {
  const second = { ...b, meta: { ...b.meta, w: 512, h: 512 } }
  const { dialog, backfill } = mount(second)
  const image = screen.getByAltText('B')
  Object.defineProperties(image, { naturalWidth: { value: 768 }, naturalHeight: { value: 768 } })
  fireEvent.load(image)
  expect(dialog.textContent).toContain('768 × 768')
  click('交换 A/B')
  expect(dialog.textContent).toContain('768 × 768 →')
  click('回填 A')
  expect(backfill.mock.calls[0][0]).toMatchObject({ w: 512, h: 512 })
})

it('defers both reads until the second selection and retains zero CLIP and disabled differences', async () => {
  const sync = createCompareSync(vi.fn())
  const left = vi.fn(async () => ({ loras: [{ name: 'art', w: 1, c: 0, off: true }] }))
  const right = vi.fn(async () => ({ loras: [{ name: 'art', w: 1 }] }))
  render(<CompareOverlay sync={sync} />)
  act(() => sync.pick({ id: 'a', full: '/a', resolveMeta: left }))
  expect(left).not.toHaveBeenCalled()
  await act(async () => sync.pick({ id: 'b', full: '/b', resolveMeta: right }))
  expect(left).toHaveBeenCalledTimes(1)
  expect(right).toHaveBeenCalledTimes(1)
  expect(screen.getByText('CLIP 0 → 1')).toBeTruthy()
  expect(screen.getByText('停用 → 启用')).toBeTruthy()
})

it('ignores stale reads and shows a concise fallback with unavailable backfill', async () => {
  let finish!: (meta: CompareMeta) => void
  const file = { id: 'file', full: '/disk.png' }
  const { sync } = mount({ ...file, resolveMeta: () => new Promise(resolve => { finish = resolve }) })
  await act(async () => {
    sync.close()
    sync.pick(a)
    sync.pick({ ...file, resolveMeta: async () => null })
    finish(b.meta)
  })
  expect(screen.getByText('B · 无出图记录')).toBeTruthy()
  expect(button('回填 B').hasAttribute('disabled')).toBe(true)
  expect(screen.queryByText(/仅 A/)).toBeNull()
})

it('traps Tab and consumes Escape before the page can handle it, restoring the opener', () => {
  const opener = document.body.appendChild(document.createElement('button'))
  const listener = vi.fn()
  opener.focus()
  const { sync } = mount()
  expect(document.activeElement).toBe(button('关闭'))
  button('仅看差异').focus()
  fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
  expect(document.activeElement).toBe(button('并排对比'))
  document.addEventListener('keydown', listener)
  try {
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(listener).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(sync.picks).toHaveLength(0)
    expect(document.activeElement).toBe(opener)
  } finally {
    document.removeEventListener('keydown', listener)
    opener.remove()
  }
})
