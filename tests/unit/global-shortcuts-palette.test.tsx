import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { App } from '@/app/App'
import { bootstrapWorkbench } from '@/app/bootstrap'

const el = (id: string) => document.getElementById(id)!
const key = (key: string, options: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement!, { key, ...options })
const ctrl = { ctrlKey: true }
const palette = () => screen.getByPlaceholderText('搜索预设、工具或操作…')
const actions = vi.fn()
const wb = {
  cfg: { cfx: { current: '白昼 Moss' }, ai: { current: 'A' } },
  cfxList: vi.fn(() => [{ name: '白昼 Moss' }, { name: '深夜 MOSS' }]),
  aiPresetList: vi.fn(() => [{ name: 'A' }, { name: 'B' }]),
  cfxApply: vi.fn(), aiPresetApply: vi.fn(),
}

beforeEach(() => {
  document.body.innerHTML = `<main id="mainWork"><section class="left">
    <textarea id="req"></textarea><textarea id="charLock"></textarea><input id="follow">
    <textarea id="negText"></textarea><div contenteditable="true"><span id="edit" tabindex="0"></span></div>
    </section><div id="mainSplit" tabindex="0"></div><div id="outputRow"><div id="outputSplit"></div></div>
    <button id="btnGenPrompt"></button><button id="btnBoth"></button>
    <button id="btnFollowBoth"></button><button id="btnGenImage"></button></main>
    <div class="drawer" id="drawer"><div class="drawer-card"><button id="inner"></button></div></div>
    <div id="lightbox"><button id="lbClose"></button></div>
    <dialog id="layoutDialog"></dialog><dialog id="lyCharacters"></dialog>`
  for (const button of document.querySelectorAll('button')) {
    button.addEventListener('click', () => actions(button.id))
  }
  vi.stubGlobal('WB', wb)
  vi.stubGlobal('openDrawerByView', vi.fn(() => el('drawer').classList.add('on')))
  vi.stubGlobal('innerWidth', 1440)
  bootstrapWorkbench()
  render(<App topbar={null} />)
})

afterEach(() => {
  cleanup()
  window.__WB_MODERN__?.dispose()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  document.body.innerHTML = ''
})

it('routes modified Enter once by focus and leaves the original plain follow Enter alone', () => {
  const follow = vi.fn()
  el('follow').addEventListener('keydown', follow)
  key('Enter', ctrl)
  for (const id of ['req', 'charLock', 'follow', 'negText']) {
    el(id).focus()
    expect(key('Enter', ctrl)).toBe(false)
    key('Enter', { metaKey: true, shiftKey: true })
    key('Enter', { ...ctrl, repeat: true })
  }
  expect(actions.mock.calls.flat()).toEqual([
    'btnGenImage', 'btnGenPrompt', 'btnBoth', 'btnGenPrompt', 'btnBoth',
    'btnFollowBoth', 'btnFollowBoth', 'btnGenImage', 'btnBoth',
  ])
  expect(follow).not.toHaveBeenCalled()
  el('follow').focus()
  expect(key('Enter')).toBe(true)
  expect(follow).toHaveBeenCalledOnce()
})

it('ignores IME events, overlays, native modals and comic view without consuming browser shortcuts', () => {
  for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const name of ['k', 'b', 'Enter']) expect(key(name, { ...ctrl, ...ime })).toBe(true)
  }
  for (const id of ['drawer', 'lightbox', 'layoutDialog', 'lyCharacters']) {
    const attr = el(id).matches('dialog') ? 'open' : 'class'
    const before = el(id).className
    el(id).setAttribute(attr, before + ' on')
    expect(key('Enter', ctrl)).toBe(true)
    expect(key('b', ctrl)).toBe(true)
    if (attr === 'open') {
      expect(key('k', ctrl)).toBe(true)
      el(id).removeAttribute(attr)
    } else el(id).className = before
  }
  window.__WB_MODERN__!.ui.setMainView('comic')
  key('Enter', ctrl)
  key('b', ctrl)
  expect(actions).not.toHaveBeenCalled()
  expect(localStorage.length).toBe(0)
  expect(wb.aiPresetList).not.toHaveBeenCalled()
})

it('toggles the left pane outside editing controls and releases shortcuts on dispose', () => {
  expect(key('b', ctrl)).toBe(false)
  expect(el('mainWork').dataset.leftCollapsed).toBe('true')
  key('B', { metaKey: true })
  expect(el('mainWork').dataset.leftCollapsed).toBe('false')
  for (const id of ['req', 'edit', 'follow']) {
    el(id).focus()
    expect(key('b', ctrl)).toBe(true)
    expect(el('mainWork').dataset.leftCollapsed).toBe('false')
  }
  window.__WB_MODERN__!.dispose()
  expect(key('k', ctrl)).toBe(true)
  key('Enter', ctrl)
  expect(actions).not.toHaveBeenCalled()
})

it('leaves the native comparison dialog in charge of keyboard input', () => {
  const compare = window.__WB_COMPARE_SYNC__!
  act(() => {
    compare.pick({ id: 'a', full: 'a.png' })
    compare.pick({ id: 'b', full: 'b.png' })
  })
  expect(document.querySelector('dialog.cmp-studio[open]')).toBeTruthy()
  for (const name of ['k', 'b', 'Enter']) expect(key(name, ctrl)).toBe(true)
  expect(actions).not.toHaveBeenCalled()
  expect(localStorage.length).toBe(0)
  key('Escape')
  expect(compare.picks).toHaveLength(0)
})

it('reads live presets only on open, filters, wraps and applies a single highlighted preset', async () => {
  const writes = vi.spyOn(Storage.prototype, 'setItem')
  expect(wb.cfxList).not.toHaveBeenCalled()
  expect(key('k', ctrl)).toBe(false)
  expect(document.activeElement).toBe(palette())
  expect(document.querySelectorAll('[role="option"][aria-current="true"]')).toHaveLength(2)
  expect(screen.getByRole('option', { name: '角色库' })).toBeTruthy()
  expect(screen.queryByRole('option', { name: /^(词库|模板)$/ })).toBeNull()
  fireEvent.change(palette(), { target: { value: 'mOs' } })
  expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([
    '白昼 Moss', '深夜 MOSS', '复制 MOSS 正文',
  ])
  key('ArrowUp')
  expect(screen.getByRole('option', { selected: true }).textContent).toBe('复制 MOSS 正文')
  key('ArrowDown')
  expect(screen.getByRole('option', { selected: true }).textContent).toBe('白昼 Moss')
  key('ArrowDown')
  key('Enter', { isComposing: true })
  key('Enter', { keyCode: 229 })
  key('Enter', ctrl)
  expect(wb.cfxApply).not.toHaveBeenCalled()
  expect(actions).not.toHaveBeenCalled()
  key('Enter')
  expect(wb.cfxApply).toHaveBeenCalledExactlyOnceWith('深夜 MOSS')
  expect(screen.queryByRole('dialog', { name: '快捷命令' })).toBeNull()
  wb.aiPresetList.mockReturnValueOnce([{ name: '新接口' }])
  key('k', { metaKey: true })
  fireEvent.click(screen.getByText('新接口'))
  expect(wb.aiPresetApply).toHaveBeenCalledExactlyOnceWith('新接口')
  expect(wb.cfxList).toHaveBeenCalledTimes(2)
  expect(writes).not.toHaveBeenCalled()
})

it('isolates Escape and lightbox arrows, restores focus and passes new drawer focus to drawerFocus', async () => {
  el('req').focus()
  key('k', ctrl)
  key('k', ctrl)
  await waitFor(() => expect(document.activeElement).toBe(el('req')))
  const bubble = vi.fn()
  document.addEventListener('keydown', bubble)
  try {
    key('k', ctrl)
    key('Escape', { keyCode: 229 })
    expect(document.activeElement).toBe(palette())
    key('Escape')
    expect(bubble).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement).toBe(el('req')))
    key('k', ctrl)
    fireEvent.change(palette(), { target: { value: '图推' } })
    key('Enter')
    expect(window.openDrawerByView).toHaveBeenCalledExactlyOnceWith('rev')
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('.drawer-card')))
    el('inner').focus()
    el('lightbox').classList.add('on')
    await waitFor(() => expect(document.activeElement).toBe(el('lbClose')))
    key('k', ctrl)
    key('ArrowLeft')
    key('Escape')
    await waitFor(() => expect(document.activeElement).toBe(el('lbClose')))
    expect(bubble).not.toHaveBeenCalled()
    expect(actions).not.toHaveBeenCalled()
  } finally {
    document.removeEventListener('keydown', bubble)
  }
})
