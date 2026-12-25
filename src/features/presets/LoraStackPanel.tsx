import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronsLeftRight, Link2, Unlink2 } from 'lucide-react'
import type { CfxSync, StackRow } from '@/compat/cfx'
import { cn } from '@/lib/cn'

interface WeightProps {
  value: number
  label: string
  onChange(value: number): void
}

function Weight({ value, label, onChange }: WeightProps) {
  const drag = useRef<{ id: number; x: number; initial: number } | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  function nudge(delta: number) {
    setDraft(null)
    onChange(value + delta)
  }
  return <span className="wbox">
    <span className="lora-scrub" aria-hidden="true"
      onPointerDown={e => {
        if (e.button !== 0 || drag.current) return
        e.currentTarget.setPointerCapture?.(e.pointerId)
        drag.current = { id: e.pointerId, x: e.clientX, initial: value }
        setDraft(null)
      }}
      onPointerMove={e => {
        const start = drag.current
        if (!start || start.id !== e.pointerId) return
        onChange(start.initial + Math.trunc((e.clientX - start.x) / 4) / 100)
      }}
      onLostPointerCapture={() => { drag.current = null }}
      onPointerCancel={() => { drag.current = null }}
      onPointerUp={e => {
        if (drag.current?.id !== e.pointerId) return
        drag.current = null
        e.currentTarget.releasePointerCapture?.(e.pointerId)
      }}>
      <ChevronsLeftRight size={15} />
    </span>
    <button type="button" data-act="wm" aria-label={label + '减少 0.05'} onClick={() => nudge(-0.05)}>−</button>
    <input className="w" type="number" min={-3} max={3} step={0.01} aria-label={label}
      value={draft ?? value} onChange={e => {
        setDraft(e.target.value)
        if (Number.isFinite(e.target.valueAsNumber)) onChange(e.target.valueAsNumber)
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
        e.preventDefault()
        nudge(e.key === 'ArrowUp' ? 0.05 : -0.05)
      }} />
    <button type="button" data-act="wp" aria-label={label + '增加 0.05'} onClick={() => nudge(0.05)}>+</button>
  </span>
}

function Stack({ sync, snapshot }: { sync: CfxSync; snapshot: ReturnType<CfxSync['getSnapshot']> }) {
  const { rows, flash, sequence } = snapshot
  const [filter, setFilter] = useState({ text: '', sequence })
  const [drag, setDrag] = useState<StackRow | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const highlighted = useRef<HTMLDivElement>(null)
  const searchable = rows.length >= 6
  const text = searchable && filter.sequence === sequence ? filter.text : ''
  const query = text.trim().toLowerCase().replaceAll('\\', '/')

  useLayoutEffect(() => {
    const row = highlighted.current
    if (row && flash >= 0) {
      row.scrollIntoView?.({ block: 'nearest' })
      row.getAnimations?.().forEach(animation => { animation.currentTime = 0 })
    }
  }, [flash, sequence])

  function resetDrag() {
    setDrag(null)
    setOver(null)
  }

  return <>
    {searchable && <input className="lora-filter" type="search" aria-label="筛选 LoRA 栈"
      placeholder="筛选名称或目录" value={text} onChange={e => setFilter({ text: e.target.value, sequence })} />}
    {rows.map(row => {
      const { id, name, index, w, c, off } = row
      const isNew = index === flash
      if (!name.toLowerCase().replaceAll('\\', '/').includes(query)) return null
      const split = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'))
      return <div key={id} data-lora={index}
        className={cn('lora-row', !!off && 'off', isNew && 'flash', drag?.id === id && 'drag', over === id && 'drop')}
        ref={isNew ? highlighted : null}
        onDragOver={e => {
          if (!drag) return
          e.preventDefault()
          setOver(id)
        }}
        onDrop={e => {
          if (!drag) return
          e.preventDefault()
          sync.move(drag, index)
          resetDrag()
        }}>
        <span className="idx" draggable onDragStart={e => {
          e.dataTransfer.setData('text/plain', String(index))
          e.dataTransfer.effectAllowed = 'move'
          setDrag(row)
        }} onDragEnd={resetDrag}>{index + 1}</span>
        <span className="nm" title={name}>
          <span className="base">{name.slice(split + 1)}</span>
          {split > 0 && <span className="dir">{name.slice(0, split)}</span>}
        </span>
        <div className="lora-weights">
          <Weight label="模型权重" value={w} onChange={v => sync.weight(row, 'w', v)} />
          <span className="lora-clip">
            <button type="button" aria-pressed={c != null} aria-label={c == null ? '独立设置 CLIP' : 'CLIP 跟随模型'}
              onClick={() => sync.toggleClip(row)}>{c == null ? <Link2 size={13} /> : <Unlink2 size={13} />}CLIP</button>
            {c != null && <Weight label="CLIP 权重" value={c} onChange={v => sync.weight(row, 'c', v)} />}
          </span>
        </div>
        <span className="ops">
          <button type="button" data-act="up" aria-label="上移" disabled={!index} onClick={() => sync.move(row, index - 1)}>▲</button>
          <button type="button" data-act="down" aria-label="下移" disabled={index === rows.length - 1} onClick={() => sync.move(row, index + 1)}>▼</button>
          <button type="button" data-act="tg" aria-label={off ? '启用' : '停用'} className={off ? '' : 'on'}
            onClick={() => sync.toggle(row)}>{off ? '○' : '◉'}</button>
          <button type="button" data-act="del" aria-label="删除" className="del" onClick={() => sync.remove(row)}>×</button>
        </span>
      </div>
    })}
  </>
}

export function LoraStackPanel({ sync }: { sync: CfxSync }) {
  const snapshot = useSyncExternalStore(sync.subscribe, sync.getSnapshot)
  return <Stack key={snapshot.preset} sync={sync} snapshot={snapshot} />
}
