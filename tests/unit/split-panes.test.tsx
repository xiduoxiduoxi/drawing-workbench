import { fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindSplitPanes } from '@/services/ui/splitPanes'

let dispose: () => void
let main: HTMLElement, row: HTMLElement, left: HTMLElement, right: HTMLElement
let rowWidth: number
const widths = () => [main.style.getPropertyValue('--wb-left-w'), row.style.getPropertyValue('--wb-right-w')]
const saved = () => JSON.parse(localStorage.getItem('wb_layout_ui')!)
const start = (bar: HTMLElement) => fireEvent.pointerDown(bar, { button: 0, pointerId: 3, clientX: 500 })
const move = (clientX: number) => fireEvent.pointerMove(window, { pointerId: 3, clientX })
const up = () => fireEvent.pointerUp(window, { pointerId: 3 })
const resize = (width: number) => {
  vi.stubGlobal('innerWidth', width)
  fireEvent(window, new Event('resize'))
}

beforeEach(() => {
  document.body.innerHTML = `<main id="mainWork"><section class="left"></section>
    <div id="mainSplit" tabindex="0" hidden></div><section class="mid">
      <div id="outputRow"><div id="histBox"></div><div id="outputSplit" tabindex="0" hidden></div>
      <section class="right"></section></div></section></main>`
  main = document.getElementById('mainWork')!
  row = document.getElementById('outputRow')!
  left = document.getElementById('mainSplit')!
  right = document.getElementById('outputSplit')!
  rowWidth = 900
  vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, rowWidth, 400))
  for (const bar of [left, right]) {
    Object.assign(bar, { setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn() })
  }
  vi.stubGlobal('innerWidth', 1200)
  localStorage.setItem('wb_cfg', '{ "midSplit": 0.4 }')
})

afterEach(() => {
  dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  document.body.innerHTML = ''
})

it('captures each pointer, clamps in both directions and commits only on matching pointerup', () => {
  const writes = vi.spyOn(Storage.prototype, 'setItem')
  dispose = bindSplitPanes()
  start(left)
  expect(left.setPointerCapture).toHaveBeenCalledWith(3)
  move(-500)
  expect(widths()[0]).toBe('340px')
  move(2500)
  expect(widths()[0]).toBe('672px')
  fireEvent.pointerUp(window, { pointerId: 5 })
  expect(writes).not.toHaveBeenCalled()
  up()
  expect(left.releasePointerCapture).toHaveBeenCalledWith(3)
  expect(saved().leftWidth).toBe(672)
  start(right)
  expect(right.setPointerCapture).toHaveBeenCalledWith(3)
  move(2500)
  expect(widths()[1]).toBe('320px')
  move(-500)
  expect(widths()[1]).toBe('640px')
  expect(writes).toHaveBeenCalledTimes(1)
  up()
  expect(saved()).toEqual({ leftWidth: 672, rightWidth: 640, leftCollapsed: false })
  rowWidth = 1500
  resize(2200)
  start(left)
  move(2500)
  up()
  start(right)
  move(-500)
  up()
  expect(widths()).toEqual(['760px', '820px'])
  expect(writes.mock.calls.map(([key]) => key)).toEqual(Array(4).fill('wb_layout_ui'))
  expect(localStorage.getItem('wb_cfg')).toBe('{ "midSplit": 0.4 }')
})

it('hydrates without writes, ignores extra properties and restores preferences after stacking or clamping', () => {
  localStorage.setItem('wb_layout_ui', '{"leftWidth":600,"rightWidth":555,"leftCollapsed":true,"other":1}')
  const writes = vi.spyOn(Storage.prototype, 'setItem')
  dispose = bindSplitPanes()
  expect(widths()).toEqual(['600px', '555px'])
  expect(main.dataset.leftCollapsed).toBe('true')
  rowWidth = 540
  resize(980)
  expect(main.dataset.leftCollapsed).toBe('false')
  window.__WB_SPLIT_PANES__!.toggleLeftPane()
  resize(981)
  expect(widths()).toEqual(['549px', '320px'])
  rowWidth = 900
  resize(1200)
  expect(widths()).toEqual(['600px', '555px'])
  expect(main.dataset.leftCollapsed).toBe('true')
  expect(writes).not.toHaveBeenCalled()
  fireEvent.click(left)
  expect(saved()).toEqual({ leftWidth: 600, rightWidth: 555, leftCollapsed: false })
  expect(writes).toHaveBeenCalledTimes(1)
})

it('keeps clicks, cancellation, keyboard sizing and boot read-only, and resets to the responsive balance', () => {
  localStorage.setItem('wb_layout_ui', '{broken')
  const writes = vi.spyOn(Storage.prototype, 'setItem')
  dispose = bindSplitPanes()
  const initial = widths().map(value => parseInt(value))
  start(left)
  up()
  start(right)
  move(650)
  fireEvent.pointerCancel(window, { pointerId: 3 })
  expect(widths()).toEqual(initial.map(width => width + 'px'))
  for (const bar of [left, right]) {
    bar.focus()
    fireEvent.keyDown(bar, { key: 'ArrowRight' })
    fireEvent.keyDown(bar, { key: 'ArrowLeft', shiftKey: true })
    fireEvent.keyDown(bar, { key: 'ArrowRight', isComposing: true })
  }
  expect(widths()).toEqual([initial[0] - 32 + 'px', initial[1] + 32 + 'px'])
  expect(writes).not.toHaveBeenCalled()
  fireEvent.doubleClick(right)
  expect(widths()[1]).toBe(initial[1] + 'px')
  expect(saved().rightWidth).toBeUndefined()
  fireEvent.doubleClick(left)
  expect(main.dataset.leftCollapsed).toBe('true')
  fireEvent.doubleClick(left)
  expect(main.dataset.leftCollapsed).toBe('false')
  fireEvent.keyDown(left, { key: 'Enter' })
  expect(saved().leftCollapsed).toBe(true)
  fireEvent.keyDown(left, { key: ' ' })
  expect(saved().leftCollapsed).toBe(false)
  expect(writes.mock.calls.map(([key]) => key)).toEqual(Array(5).fill('wb_layout_ui'))
  dispose()
  expect(window.__WB_SPLIT_PANES__).toBeUndefined()
  fireEvent.doubleClick(left)
  expect(writes).toHaveBeenCalledTimes(5)
})
