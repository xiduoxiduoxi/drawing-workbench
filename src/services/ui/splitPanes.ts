const layoutKey = 'wb_layout_ui'
type Width = 'leftWidth' | 'rightWidth'
interface Layout {
  leftWidth?: number
  rightWidth?: number
  leftCollapsed: boolean
}

declare global {
  interface Window {
    __WB_SPLIT_PANES__?: { toggleLeftPane(): void }
  }
}

function readLayout(host: Window): Layout {
  try {
    const saved = JSON.parse(host.localStorage.getItem(layoutKey) || '{}')
    return {
      leftWidth: Number.isFinite(saved?.leftWidth) ? saved.leftWidth : undefined,
      rightWidth: Number.isFinite(saved?.rightWidth) ? saved.rightWidth : undefined,
      leftCollapsed: saved?.leftCollapsed === true,
    }
  } catch {
    return { leftCollapsed: false }
  }
}

export function bindSplitPanes(host: Window = window) {
  const doc = host.document
  const main = doc.getElementById('mainWork')
  const row = doc.getElementById('outputRow')
  const left = doc.getElementById('mainSplit')
  const right = doc.getElementById('outputSplit')
  if (!main || !row || !left || !right) return () => {}

  const view = doc.defaultView!
  const controller = new view.AbortController()
  const { signal } = controller
  const layout = readLayout(host)
  const desktop = () => host.innerWidth >= 981
  const save = () => {
    try { host.localStorage.setItem(layoutKey, JSON.stringify(layout)) }
    catch { /* Layout remains usable when browser storage is unavailable. */ }
  }

  // Keep preferred widths separate from viewport clamps. A narrow window must
  // neither discard a larger preference nor enqueue a configuration save.
  const bounds = (key: Width) => {
    const vw = host.innerWidth
    if (key === 'leftWidth') {
      const initial = vw <= 1220 ? Math.min(454, Math.max(414, vw * .38)) : Math.min(628, Math.max(420, vw * .3))
      // Reserve both lower panes and three gutters on a small desktop by default.
      return { min: 340, max: Math.min(760, Math.round(vw * .56)), initial: Math.min(initial, vw - 580 - 30) }
    }
    const width = row.getBoundingClientRect().width || row.clientWidth
    // Match app.css's wide parameter grid until the user chooses another size.
    const initial = vw <= 1220 ? width * .45 : Math.min(774, Math.max(532, width * .53))
    return { min: 320, max: Math.max(320, Math.min(820, Math.round(width - 260))), initial }
  }
  const paint = (key: Width, size = layout[key]) => {
    const isLeft = key === 'leftWidth'
    const bar = isLeft ? left : right
    const { min, max, initial } = bounds(key)
    const width = Math.min(max, Math.max(min, Math.round(size ?? initial)))
    const collapsed = isLeft && layout.leftCollapsed && desktop()
    const container = isLeft ? main : row
    container.style.setProperty(isLeft ? '--wb-left-w' : '--wb-right-w', width + 'px')
    bar.setAttribute('aria-valuemin', String(collapsed ? 0 : min))
    bar.setAttribute('aria-valuemax', String(max))
    bar.setAttribute('aria-valuenow', String(collapsed ? 0 : width))
    return width
  }
  const refresh = () => {
    main.dataset.leftCollapsed = String(desktop() && layout.leftCollapsed)
    paint('leftWidth')
    paint('rightWidth')
  }
  const toggleLeftPane = () => {
    if (!desktop()) return
    layout.leftCollapsed = !layout.leftCollapsed
    if (layout.leftCollapsed && main.querySelector('.left')?.contains(doc.activeElement)) left.focus()
    refresh()
    save()
  }

  function bind(bar: HTMLElement, key: Width) {
    const isLeft = key === 'leftWidth'
    const direction = isLeft ? 1 : -1
    let drag: { id: number; x: number; start: number; width: number } | undefined
    const collapsed = () => isLeft && layout.leftCollapsed

    bar.addEventListener('pointerdown', event => {
      if (event.button !== 0 || drag || !desktop() || collapsed()) return
      const start = paint(key)
      drag = { id: event.pointerId, x: event.clientX, start, width: start }
      bar.classList.add('drag')
      bar.focus({ preventScroll: true })
      try { bar.setPointerCapture?.(event.pointerId) }
      catch { /* The window listeners also handle browsers without capture. */ }
      event.preventDefault()
    }, { signal })
    host.addEventListener('pointermove', event => {
      if (!drag || drag.id !== event.pointerId || !desktop()) return
      drag.width = paint(key, drag.start + direction * (event.clientX - drag.x))
    }, { signal })
    const finish = (event?: PointerEvent) => {
      if (!drag || (event && drag.id !== event.pointerId)) return
      const { start, width, id } = drag
      drag = undefined
      bar.classList.remove('drag')
      if (bar.hasPointerCapture?.(id)) bar.releasePointerCapture(id)
      if (event?.type === 'pointerup' && desktop() && width !== start) {
        layout[key] = width
        save()
      }
      paint(key)
    }
    host.addEventListener('pointerup', finish, { signal })
    host.addEventListener('pointercancel', finish, { signal })
    bar.addEventListener('lostpointercapture', finish, { signal })
    signal.addEventListener('abort', () => finish(), { once: true })

    let restoredByClick = false
    bar.addEventListener('click', event => {
      if (event.detail < 2) restoredByClick = collapsed()
      if (collapsed()) toggleLeftPane()
    }, { signal })
    bar.addEventListener('dblclick', event => {
      if (!desktop()) return
      if (isLeft) {
        if (!restoredByClick || !event.detail) toggleLeftPane()
        restoredByClick = false
      } else {
        delete layout.rightWidth
        paint(key)
        save()
      }
    }, { signal })
    bar.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey
        || !desktop() || drag) return
      if (isLeft && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault()
        if (!event.repeat) toggleLeftPane()
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        if (collapsed()) return
        const step = (event.shiftKey ? 48 : 16) * (event.key === 'ArrowRight' ? 1 : -1)
        layout[key] = paint(key, Number(bar.getAttribute('aria-valuenow')) + direction * step)
      }
    }, { signal })
  }

  bind(left, 'leftWidth')
  bind(right, 'rightWidth')
  left.hidden = right.hidden = false
  refresh()
  const observer = view.ResizeObserver && new view.ResizeObserver(() => {
    if (!right.classList.contains('drag')) paint('rightWidth')
  })
  observer?.observe(row)
  host.addEventListener('resize', refresh, { signal })
  host.__WB_SPLIT_PANES__ = { toggleLeftPane }
  return () => {
    controller.abort()
    observer?.disconnect?.()
    if (host.__WB_SPLIT_PANES__?.toggleLeftPane === toggleLeftPane) delete host.__WB_SPLIT_PANES__
    left.hidden = right.hidden = true
    delete main.dataset.leftCollapsed
    main.style.removeProperty('--wb-left-w')
    row.style.removeProperty('--wb-right-w')
  }
}
