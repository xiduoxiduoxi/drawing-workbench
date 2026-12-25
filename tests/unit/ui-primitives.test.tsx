import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cn } from '@/lib/cn'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/DropdownMenu'
import { Switch } from '@/components/ui/Switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('merges Tailwind conflicts and preserves native disabled semantics', () => {
  expect(cn('p-1', false, { 'p-3': true })).toBe('p-3')
  const click = vi.fn()
  render(<Button disabled variant="danger" onClick={click}>清空</Button>)
  const button = screen.getByRole('button')
  expect(button.getAttribute('type')).toBe('button')
  fireEvent.click(button)
  expect(click).not.toHaveBeenCalled()
})

it('opens a keyboard menu and selects exactly once', () => {
  const select = vi.fn()
  render(<DropdownMenu>
    <DropdownMenuTrigger asChild><Button>素材库</Button></DropdownMenuTrigger>
    <DropdownMenuContent><DropdownMenuItem trailing={9} onSelect={select}>词库</DropdownMenuItem></DropdownMenuContent>
  </DropdownMenu>)
  fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter' })
  const item = screen.getByRole('menuitem')
  expect(item.textContent).toBe('词库9')
  fireEvent.keyDown(item, { key: 'Enter' })
  expect(select).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('menu')).toBeNull()
})

it.each(['modal', 'sheet'] as const)('protects selection and restores focus in a %s', async variant => {
  render(<Dialog variant={variant} title="设置" trigger={<Button>打开</Button>}><p>拖选内容</p></Dialog>)
  const trigger = screen.getByText('打开')
  fireEvent.click(trigger)
  const overlay = document.querySelector('.wb-overlay')!
  fireEvent.mouseDown(screen.getByText('拖选内容'))
  fireEvent.mouseUp(overlay)
  fireEvent.click(overlay)
  fireEvent.mouseDown(overlay, { button: 2 })
  expect(screen.getByRole('dialog').dataset.variant).toBe(variant)
  fireEvent.mouseDown(overlay, { button: 0 })
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(() => expect(document.activeElement).toBe(trigger))
  fireEvent.click(trigger)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('navigates tabs and toggles a labelled switch', async () => {
  render(<Tabs variant="underline" defaultValue="a">
    <TabsList aria-label="库"><TabsTrigger value="a">词库</TabsTrigger><TabsTrigger value="b">模板</TabsTrigger></TabsList>
    <TabsContent value="b"><Switch aria-label="启用" /></TabsContent>
  </Tabs>)
  const [first, second] = screen.getAllByRole('tab')
  first.focus()
  fireEvent.keyDown(first, { key: 'ArrowRight' })
  await waitFor(() => expect(second.getAttribute('aria-selected')).toBe('true'))
  const toggle = screen.getByRole('switch')
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-checked')).toBe('true')
})
