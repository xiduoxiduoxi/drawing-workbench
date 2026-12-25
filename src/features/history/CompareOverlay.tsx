import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { PointerEvent } from 'react'
import { ArrowLeftRight, ChevronDown, ChevronsLeftRight, Columns2, SplitSquareHorizontal, X } from 'lucide-react'
import type { CompareItem, CompareSync } from '@/compat/compare'
import { computeCompareDiff, stageName, type LoraDiff } from '@/core/history/compareDiff'
import { bindCompareFocus } from '@/services/ui/drawerFocus'
import '@/styles/compare.css'

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
const sides = ['A', 'B']

function LoraChange({ row }: { row: LoraDiff }) {
  const { a, b } = row
  const single = a ?? b!
  return <span className="cmp-value" data-status={row.status}>
    <span title={row.name}>{row.displayName}</span>
    {a && b ? <>
      {a.w !== b.w && <strong>权重变化 {a.w} → {b.w}</strong>}
      {(a.c != null || b.c != null) && (a.c ?? a.w) !== (b.c ?? b.w) &&
        <strong>CLIP {a.c ?? a.w} → {b.c ?? b.w}</strong>}
      {!!a.off !== !!b.off && <strong>{a.off ? '停用 → 启用' : '启用 → 停用'}</strong>}
      {row.status === 'same' && <span>×{a.w}{a.c != null && ' · CLIP ' + a.c}{a.off && ' · 停用'}</span>}
    </> : <strong>仅 {a ? 'A' : 'B'} · ×{single.w}{single.c != null && ' · CLIP ' + single.c}{single.off && ' · 停用'}</strong>}
  </span>
}

type PixelSizes = Record<string, { w: number; h: number }>

// Paired outputs share the input canvas in the workflow. Show the decoded
// second pass at its actual size, keeping the original canvas for backfill.
function displayMeta(item: CompareItem, sizes: PixelSizes) {
  const meta = item.meta
  return meta && stageName(meta.sampleStage) === '二采' && sizes[item.id]
    ? { ...meta, ...sizes[item.id] } : meta
}

function DiffStrip({ picks, sizes }: { picks: readonly CompareItem[]; sizes: PixelSizes }) {
  const [expanded, setExpanded] = useState(true)
  const [onlyChanges, setOnlyChanges] = useState(true)
  const [a, b] = picks
  const { paramDiffs, loraDiffs, promptDiff } = useMemo(
    () => computeCompareDiff(displayMeta(a, sizes), displayMeta(b, sizes)), [a, b, sizes],
  )
  const sameCount = loraDiffs.filter(row => row.status === 'same').length
  const ready = a.meta && b.meta
  return <section className="cmp-strip">
    <div className="cmp-summary">
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <ChevronDown size={15} />参数与 LoRA
      </button>
      <div aria-live="polite">
        {ready ? <>
          <span>{paramDiffs.filter(row => row.changed).length} 项参数变化</span>
          <span>{sameCount} 个 LoRA 相同</span>
          {!promptDiff.same && <strong>提示词不同</strong>}
        </> : picks.map((item, i) => !item.meta && <span key={item.id}>
          {sides[i]} · {item.meta === undefined && item.resolveMeta ? '正在读取 PNG…' : '无出图记录'}
        </span>)}
      </div>
      {expanded && ready && <button type="button" aria-pressed={onlyChanges}
        onClick={() => setOnlyChanges(!onlyChanges)}>{onlyChanges ? '仅看差异' : '全部参数'}</button>}
    </div>
    {expanded && ready && <div className="cmp-diffs">
      <div>{paramDiffs.filter(row => !onlyChanges || row.changed).map(row =>
        <span className="cmp-value" key={row.key} data-status={row.changed ? 'changed' : 'same'}>
          {row.label}
          {row.changed ? <strong><span>{row.a}</span> → <span>{row.b}</span></strong> : <span>{row.a}</span>}
        </span>)}</div>
      <div>{loraDiffs.filter(row => !onlyChanges || row.status !== 'same').map((row, i) =>
        <LoraChange row={row} key={row.name + i} />)}</div>
    </div>}
  </section>
}

function Divider({ split, setSplit }: { split: number; setSplit: (value: number) => void }) {
  const drag = useRef<number | null>(null)
  function move(e: PointerEvent<HTMLDivElement>) {
    if (drag.current !== e.pointerId) return
    const { left, width } = e.currentTarget.parentElement!.getBoundingClientRect()
    if (width) setSplit(clamp(Math.round((e.clientX - left) / width * 100), 0, 100))
  }
  return <div className="cmp-divider" role="slider" tabIndex={0} aria-label="对比分割位置"
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={split} style={{ left: split + '%' }}
    onKeyDown={e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      e.stopPropagation()
      const step = (e.shiftKey ? 10 : 2) * (e.key === 'ArrowLeft' ? -1 : 1)
      setSplit(clamp(split + step, 0, 100))
    }}
    onPointerDown={e => {
      if (e.button !== 0) return
      e.stopPropagation()
      e.currentTarget.focus()
      e.currentTarget.setPointerCapture?.(e.pointerId)
      drag.current = e.pointerId
      move(e)
    }}
    onPointerMove={move} onPointerUp={() => { drag.current = null }}
    onPointerCancel={() => { drag.current = null }} onLostPointerCapture={() => { drag.current = null }}>
    <ChevronsLeftRight size={20} />
  </div>
}

function Caption({ item, index }: { item: CompareItem; index: number }) {
  const stage = stageName(item.meta?.sampleStage ?? item.file?.sampleStage)
  const seed = stage === '二采' ? item.meta?.pass2?.seed : undefined
  const value = seed === '' ? item.meta?.seed : seed ?? item.meta?.seed
  const label = item.label || item.file?.name || item.meta?.label
  return <div className="cmp-caption" data-side={sides[index]}>
    <b>{sides[index]}</b>
    {stage && <span>{stage}</span>}
    {label && <span title={label}>{label}</span>}
    {value != null && <span>种子 {value}</span>}
  </div>
}

const origin = { x: 0, y: 0 }

// The element fills the frame in fit mode, but object-fit can leave large
// gutters. Limit dragging to the scaled image, not the surrounding gutters.
function panLimits(stage: HTMLElement, zoom: number, native: boolean) {
  const { clientWidth: width, clientHeight: height } = stage.querySelector('figure')!
  let maxX = 0, maxY = 0
  for (const image of stage.querySelectorAll('img')) {
    const w = image.naturalWidth || image.width, h = image.naturalHeight || image.height
    const fit = native || !image.naturalWidth ? 1 : Math.min(width / w, height / h)
    maxX = Math.max(maxX, (w * fit * zoom / 100 - width) / 2)
    maxY = Math.max(maxY, (h * fit * zoom / 100 - height) / 2)
  }
  return { maxX, maxY }
}

function Studio({ sync, picks }: { sync: CompareSync; picks: readonly CompareItem[] }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const [splitMode, setSplitMode] = useState(false)
  const [split, setSplit] = useState(50)
  const [native, setNative] = useState(false)
  const [zoom, setZoom] = useState(100)
  const [pan, setPan] = useState(origin)
  const [sizes, setSizes] = useState<PixelSizes>({})
  const drag = useRef<{ id: number; x: number; y: number; maxX: number; maxY: number } | null>(null)

  function reset(actual: boolean) {
    setNative(actual)
    setZoom(100)
    setPan(origin)
  }
  function adjust(delta: number) {
    setZoom(value => clamp(value + delta, 10, 1600))
  }
  useLayoutEffect(() => bindCompareFocus(dialog.current!, sync.close), [sync])
  useLayoutEffect(() => {
    const viewport = stage.current!
    function wheel(e: WheelEvent) {
      e.preventDefault()
      adjust(-Math.sign(e.deltaY) * 10)
    }
    viewport.addEventListener('wheel', wheel, { passive: false })
    return () => viewport.removeEventListener('wheel', wheel)
  }, [])
  useLayoutEffect(() => {
    const viewport = stage.current!
    function constrain() {
      drag.current = null
      const { maxX, maxY } = panLimits(viewport, zoom, native)
      setPan(prev => Math.abs(prev.x) <= maxX && Math.abs(prev.y) <= maxY ? prev
        : { x: clamp(prev.x, -maxX, maxX), y: clamp(prev.y, -maxY, maxY) })
    }
    constrain()
    if (typeof ResizeObserver === 'undefined') return
    const resize = new ResizeObserver(constrain)
    resize.observe(viewport)
    return () => resize.disconnect()
  }, [zoom, native, splitMode])

  const canPan = native || zoom > 100
  function startPan(e: PointerEvent<HTMLDivElement>) {
    if (!canPan || e.button !== 0) return
    const viewport = e.currentTarget
    drag.current = { id: e.pointerId, x: e.clientX - pan.x, y: e.clientY - pan.y, ...panLimits(viewport, zoom, native) }
    viewport.setPointerCapture?.(e.pointerId)
  }
  function movePan(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    setPan({ x: clamp(e.clientX - d.x, -d.maxX, d.maxX), y: clamp(e.clientY - d.y, -d.maxY, d.maxY) })
  }
  return <dialog ref={dialog} className="cmp-studio" role="dialog" aria-modal="true" aria-label="双图对比"
    onCancel={e => { e.preventDefault(); sync.close() }}>
    <header className="cmp-bar">
      <b>双图对比</b>
      <div className="cmp-segment">
        <button aria-pressed={!splitMode} onClick={() => setSplitMode(false)}><Columns2 size={15} />并排对比</button>
        <button aria-pressed={splitMode} onClick={() => setSplitMode(true)}><SplitSquareHorizontal size={15} />卷帘对比</button>
      </div>
      <div className="cmp-zoom">
        <button aria-pressed={!native && zoom === 100} onClick={() => reset(false)}>适应</button>
        <button aria-pressed={native && zoom === 100} onClick={() => reset(true)}>1:1</button>
        <button onClick={() => adjust(-25)} disabled={zoom <= 10}>−</button>
        <output>{zoom}%</output>
        <button onClick={() => adjust(25)} disabled={zoom >= 1600}>+</button>
      </div>
      <div className="cmp-actions">
        <button onClick={sync.swap}><ArrowLeftRight size={15} />交换 A/B</button>
        {picks.map((item, i) => <button key={sides[i]} disabled={!item.meta}
          onClick={() => sync.backfillItem(item)}>回填 {sides[i]}</button>)}
        <button data-close onClick={sync.close}><X size={16} />关闭</button>
      </div>
    </header>
    <div ref={stage} className="cmp-stage" data-split={splitMode} data-native={native} data-pan={canPan}
      onPointerDown={startPan} onPointerMove={movePan} onPointerUp={() => { drag.current = null }}
      onPointerCancel={() => { drag.current = null }} onLostPointerCapture={() => { drag.current = null }}>
      {picks.map((item, i) => <figure key={item.id} style={{ clipPath: !splitMode ? undefined
        : i === 0 ? 'inset(0 ' + (100 - split) + '% 0 0)' : 'inset(0 0 0 ' + split + '%)' }}>
        <img alt={sides[i]} draggable={false} src={item.full} onLoad={event => {
          const { naturalWidth: w, naturalHeight: h } = event.currentTarget
          if (w && h) setSizes(prev => ({ ...prev, [item.id]: { w, h } }))
        }}
          style={{ transform: 'translate(' + pan.x + 'px,' + pan.y + 'px) scale(' + zoom / 100 + ')' }} />
      </figure>)}
      {picks.map((item, i) => <Caption key={sides[i]} item={item} index={i} />)}
      {splitMode && <Divider split={split} setSplit={setSplit} />}
    </div>
    <DiffStrip picks={picks} sizes={sizes} />
  </dialog>
}

export function CompareOverlay({ sync }: { sync: CompareSync }) {
  const { picks } = useSyncExternalStore(sync.subscribe, sync.getSnapshot)
  return picks.length === 2 ? <Studio sync={sync} picks={picks} /> : null
}
