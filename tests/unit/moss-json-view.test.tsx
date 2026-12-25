import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MossJsonView } from '@/components/shared/MossJsonView'

const doc = {
  summary: { meta: ['illustration', 'ink'], canvas: 'single', caption: 'A plaza.' },
  shot: { camera: 'Wide', composition: 'Centered', action: 'Walking' },
  items: [
    { label: 'character', bbox: [-50, -10, 80, 20], caption: 'A woman.' },
    { label: 'object', caption: 'A clock.' },
    { label: 'text', text: 'NORTH', caption: 'A sign.' },
    { label: 'photo_background', caption: 'Stone walls.' },
  ],
  extra: { untouched: true },
}
const initial = '  ink, ' + JSON.stringify(doc, null, 2) + ' ,grain '
const edit = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })

afterEach(cleanup)

it('preserves wrappers, field order and unknown fields and syncs bbox metadata on edits only', () => {
  const changed = vi.fn()
  function Controlled() {
    const [value, setValue] = useState(initial)
    return <MossJsonView editable value={value} rawId="raw" onChange={next => {
      setValue(next)
      changed(next)
    }} />
  }
  const { container } = render(<Controlled />)
  expect(changed).not.toHaveBeenCalled()
  expect(screen.getByText('illustration')).toBeTruthy()
  expect(screen.getByText('[-50, -10, 80, 20]')).toBeTruthy()
  expect(Array.from(container.querySelectorAll('details'), el => el.dataset.label)).toEqual(doc.items.map(i => i.label))
  const expected = { ...structuredClone(doc), bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx' }
  const caption = screen.getByLabelText('summary.caption')
  edit('summary.caption', '')
  expect(screen.getByLabelText('summary.caption')).toBe(caption)
  edit('summary.caption', expected.summary.caption = 'Moonlight.')
  edit('summary.canvas', expected.summary.canvas = 'split')
  edit('shot.camera', expected.shot.camera = 'Side view')
  edit('shot.composition', expected.shot.composition = 'Asymmetrical')
  edit('shot.action', expected.shot.action = 'Reading')
  edit('items[0].caption', expected.items[0].caption = 'A painter.')
  edit('items[2].text', expected.items[2].text = 'SOUTH')
  const result = '  ink, ' + JSON.stringify(expected) + ' ,grain '
  expect(changed).toHaveBeenLastCalledWith(result)
  const raw = container.querySelector<HTMLTextAreaElement>('#raw')!
  expect(raw.hidden).toBe(true)
  fireEvent.click(screen.getByText('源码'))
  expect(raw.hidden).toBe(false)
  expect(raw.value).toBe(result)
  edit('JSON 源码', JSON.stringify(doc))
  fireEvent.click(screen.getByText('分块'))
  expect(screen.getByDisplayValue('NORTH')).toBeTruthy()
})

it('shows a read-only document without shot and removes stale bbox metadata on edit', () => {
  const simple = { summary: doc.summary, items: doc.items.slice(1) }
  const value = JSON.stringify({ ...simple, bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx' })
  const onChange = vi.fn()
  const { rerender } = render(<MossJsonView value={value} readOnly onChange={onChange} />)
  expect(screen.getByText('Stone walls.')).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
  rerender(<MossJsonView value={value} onChange={onChange} />)
  edit('items[0].caption', 'New')
  expect(onChange).toHaveBeenCalledOnce()
  expect(JSON.parse(onChange.mock.calls[0][0])).toEqual({
    ...simple, items: [{ label: 'object', caption: 'New' }, ...simple.items.slice(1)],
  })
})

it.each(['', ' prose\n ', '{oops', JSON.stringify(doc).slice(0, -1), '{"summary":{},"items":[null]}'])(
  'leaves invalid or unstructured text intact (%#)', value => {
    const onChange = vi.fn()
    render(<MossJsonView value={value} rawPlaceholder="原文" rawRows={7} onChange={onChange} />)
    const raw = screen.getByPlaceholderText('原文') as HTMLTextAreaElement
    expect(raw.hidden).toBe(false)
    expect(raw.rows).toBe(7)
    expect(raw.value).toBe(value)
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(raw, { target: { value: value + '!' } })
    expect(onChange).toHaveBeenCalledWith(value + '!')
  },
)
