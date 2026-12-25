import { fireEvent } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { bootPage, disposePage, page } from '../legacyPage'

const el = (selector: string) => document.querySelector<HTMLElement>(selector)!
const click = (action: string) => fireEvent.click(el(`#layoutDialog [data-do="${action}"]`))
const box = () => Array.from(document.querySelectorAll<HTMLInputElement>('[data-field^="box."]'), input => +input.value)
const key = (key: string, modifiers: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement!, { key, ...modifiers })
const ctrl = { ctrlKey: true }

beforeAll(() => {
  bootPage()
  const dialog = el('#layoutDialog') as HTMLDialogElement
  Object.assign(dialog, {
    showModal() { dialog.open = true },
    close() { dialog.open = false },
  })
  Object.assign(el('#lyCanvas'), { getContext: () => ({ scale() {}, fillRect() {} }) })
})
afterAll(disposePage)
beforeEach(() => {
  fireEvent.click(el('#btnLayout'))
  click('object')
})
afterEach(() => click('close'))

it('moves by canvas pixels independent of zoom and records each move once', () => {
  const writes = vi.spyOn(page.Storage.prototype, 'setItem')
  const [x, y, r, b] = box()
  expect(box()).toHaveLength(4)
  const layer = el('[data-layer="0"]')
  layer.focus()
  fireEvent.click(layer)
  expect(document.activeElement).toBe(el('#lyStage'))
  key('+', ctrl)
  expect(el('#lyZoom').textContent).toBe('125%')
  key('ArrowRight')
  expect(box()).toEqual([x + 1, y, r + 1, b])
  key('ArrowUp', { shiftKey: true })
  expect(box()).toEqual([x + 1, y - 10, r + 1, b - 10])
  key('z', ctrl)
  expect(box()).toEqual([x + 1, y, r + 1, b])
  key('Z', { ...ctrl, shiftKey: true })
  expect(box()[1]).toBe(y - 10)
  key('z', { metaKey: true })
  key('y', ctrl)
  expect(box()[1]).toBe(y - 10)
  key('ArrowLeft')
  key('ArrowDown', { shiftKey: true })
  expect(box()).toEqual([x, y, r, b])
  key('-', { metaKey: true })
  expect(el('#lyZoom').textContent).toBe('适应')
  key('=', ctrl)
  key('0', ctrl)
  expect(el('#lyZoom').textContent).toBe('适应')
  expect(writes).not.toHaveBeenCalled()
})

it('clamps at the edge without shrinking the layer or adding an empty undo', () => {
  fireEvent.change(el('[data-field="box.0"]'), { target: { value: '3' } })
  const right = box()[2]
  key('ArrowLeft', { shiftKey: true })
  key('ArrowLeft')
  expect(box()[0]).toBe(0)
  expect(box()[2]).toBe(right - 3)
  key('z', ctrl)
  expect(box()[0]).toBe(3)
})

it('removes the full selection in one operation and supports Backspace', () => {
  click('character')
  fireEvent.click(el('[data-layer="0"]'), ctrl)
  key('Delete')
  expect(document.querySelectorAll('#lyBoxes .ly-box')).toHaveLength(0)
  key('z', ctrl)
  expect(document.querySelectorAll('#lyBoxes .ly-box')).toHaveLength(2)
  key('Backspace')
  expect(document.querySelectorAll('#lyBoxes .ly-box')).toHaveLength(1)
})

it('leaves typing, range controls, picker, code view and closed dialog alone', () => {
  const initial = box()
  function ignored() {
    expect(key('z', ctrl)).toBe(true)
    expect(key('y', ctrl)).toBe(true)
    expect(key('Delete')).toBe(true)
    expect(key('ArrowRight')).toBe(true)
    expect(key('+', ctrl)).toBe(true)
    expect(box()).toEqual(initial)
  }
  const editable = document.createElement('div')
  editable.tabIndex = 0
  editable.setAttribute('contenteditable', 'true')
  const select = document.createElement('select')
  el('#layoutDialog').append(editable, select)
  for (const field of [el('#lyNote'), el('[data-field="box.0"]'), el('#lyAlpha'), select, editable]) {
    field.focus()
    expect(document.activeElement).toBe(field)
    ignored()
    field.blur()
  }
  select.remove()
  editable.remove()
  el('#lyStage').focus()
  el('#lyCharacters').setAttribute('open', '')
  ignored()
  el('#lyCharacters').removeAttribute('open')
  el('#lyCode').hidden = false
  ignored()
  el('#lyCode').hidden = true
  el('#layoutDialog').removeAttribute('open')
  ignored()
})
