const controls = [
  'button', 'input:not([type="hidden"])', 'select', 'textarea', 'a[href]',
  'summary', '[tabindex]', '[contenteditable="true"]',
].join(',')

function available(element: HTMLElement) {
  if (!element.isConnected || element.matches(':disabled, [aria-disabled="true"], input[type="hidden"]')
    || element.closest('[hidden], .hidden, [inert], [aria-hidden="true"]')) return false

  // Includes display:none on ancestors and collapsed details, without testing box dimensions.
  if (element.checkVisibility) return element.checkVisibility({ visibilityProperty: true })
  const view = element.ownerDocument.defaultView!
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = view.getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
    if (node.matches('details:not([open])') && !node.querySelector(':scope > summary')?.contains(element)) return false
  }
  return true
}

function tabbable(element: HTMLElement) {
  return element.tabIndex >= 0 && available(element)
}

function focusInside(overlay: HTMLElement) {
  const preferred = overlay.querySelectorAll<HTMLElement>(
    '.drawer-tools input:is([type="text"], [type="search"]), #mossCaption, #revReq, #lbClose',
  )
  const destination = Array.from(preferred).find(tabbable)
    ?? overlay.querySelector<HTMLElement>('.drawer-card') ?? overlay
  destination.focus({ preventScroll: true })
}

function cycleTab(event: KeyboardEvent, overlay: HTMLElement) {
  if (event.altKey || event.ctrlKey || event.metaKey) return
  event.preventDefault()
  const items = Array.from(overlay.querySelectorAll<HTMLElement>(controls))
  const index = items.findIndex(item => item === overlay.ownerDocument.activeElement)
  const step = event.shiftKey ? -1 : 1
  let at = index === -1 && event.shiftKey ? 0 : index
  // Test only the next candidates. A populated library can have thousands of buttons.
  for (let i = 0; i < items.length; i++) {
    at = (at + step + items.length) % items.length
    if (tabbable(items[at])) {
      items[at].focus()
      return
    }
  }
  focusInside(overlay)
}

// Native modality makes the classic page inert. Intercept Escape before the
// document handlers can close drawers or abort generation, including in jsdom.
export function bindCompareFocus(dialog: HTMLDialogElement, dismiss: () => void) {
  const doc = dialog.ownerDocument
  const view = doc.defaultView!
  const previous = doc.activeElement
  if (dialog.showModal) dialog.showModal()
  else dialog.open = true
  dialog.querySelector<HTMLElement>('[data-close]')?.focus({ preventScroll: true })
  function onKey(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
      dismiss()
    } else if (event.key === 'Tab') cycleTab(event, dialog)
  }
  view.addEventListener('keydown', onKey, true)
  return () => {
    view.removeEventListener('keydown', onKey, true)
    dialog.close?.()
    const restore = previous instanceof view.HTMLElement && previous.matches(controls)
      && !previous.closest('#lightbox:not(.on)') && available(previous)
      ? previous : doc.querySelector<HTMLElement>('.drawer.on .drawer-card') ?? doc.getElementById('btnHistCompare')
    restore?.focus({ preventScroll: true })
  }
}

// Classic scripts own visibility. Observe the actual nodes, even when the character
// picker temporarily moves under a native dialog in the browser's top layer.
export function bindDrawerFocus(doc: Document) {
  const view = doc.defaultView!
  const drawers = doc.querySelectorAll<HTMLElement>('.drawer')
  const lightbox = doc.getElementById('lightbox')
  let current: HTMLElement | null = null
  let opener: HTMLElement | null = null
  const modal = () => doc.querySelector('dialog[open], .wb-command-palette')

  function topOverlay() {
    if (lightbox?.classList.contains('on')) return lightbox
    // Equally stacked drawers paint in document order.
    const open = doc.querySelectorAll<HTMLElement>('.drawer.on')
    return open[open.length - 1] ?? null
  }

  function remember(element: EventTarget | null) {
    if (!current && element instanceof view.HTMLElement && element !== doc.body
      && !element.closest('.drawer, #lightbox, dialog, [role="menu"]')) {
      opener = element
    }
  }

  function sync() {
    if (modal()) return
    const next = topOverlay()
    const focused = doc.activeElement
    if (next) {
      // A single mutation batch may hide one drawer and open another. Keep
      // the original trigger across the whole chain, including a nested preview.
      remember(focused)
      current = next
      if (!next.contains(focused)) focusInside(next)
    } else if (current || opener) {
      const restore = opener
      current = opener = null
      if (restore && available(restore) && restore.matches(controls)) restore.focus({ preventScroll: true })
    }
  }

  function onFocus(event: FocusEvent) {
    const target = event.target
    if (!(target instanceof view.HTMLElement)) return
    // Classic code can move focus synchronously, before the observer runs.
    if (!current) {
      if (target.closest('.drawer.on, #lightbox.on') && !modal()) {
        remember(event.relatedTarget)
      }
      return
    }
    // Radix restores the trigger on portal unmount, one task after opening.
    if (!target.matches('.wb-topbar [aria-haspopup="menu"]')
      || modal() || current !== topOverlay()) return
    opener ??= target
    focusInside(current)
  }

  function onKey(event: KeyboardEvent) {
    if (event.defaultPrevented || (event.key !== 'Tab' && event.key !== 'Escape')
      || modal()) return
    const overlay = topOverlay()
    if (!overlay) return
    if (event.key === 'Escape') {
      // The legacy handler closes both at once. In a stack, dismiss only the preview.
      if (overlay === lightbox && doc.querySelector('.drawer.on')) {
        event.preventDefault()
        doc.getElementById('lbClose')?.click()
      }
      return
    }
    cycleTab(event, overlay)
  }

  const observer = new view.MutationObserver(sync)
  const watchClass = { attributeFilter: ['class'] }
  for (const drawer of drawers) {
    drawer.setAttribute('role', 'dialog')
    drawer.setAttribute('aria-modal', 'true')
    const title = drawer.querySelector<HTMLElement>('.drawer-head > b')
    if (title) {
      title.id ||= drawer.id + '-title'
      drawer.setAttribute('aria-labelledby', title.id)
    }
    drawer.querySelector<HTMLElement>('.drawer-card')?.setAttribute('tabindex', '-1')
    observer.observe(drawer, watchClass)
  }
  if (lightbox) {
    lightbox.setAttribute('role', 'dialog')
    lightbox.setAttribute('aria-modal', 'true')
    lightbox.setAttribute('aria-labelledby', 'lbImg')
    lightbox.tabIndex = -1
    observer.observe(lightbox, watchClass)
  }
  doc.getElementById('layoutDialog')?.setAttribute('aria-labelledby', 'lyTitle')
  for (const dialog of doc.querySelectorAll('dialog')) observer.observe(dialog, { attributeFilter: ['open'] })
  doc.addEventListener('close', sync, true)
  doc.addEventListener('keydown', onKey, true)
  doc.addEventListener('focusin', onFocus)
  sync()

  return () => {
    observer.disconnect()
    doc.removeEventListener('close', sync, true)
    doc.removeEventListener('keydown', onKey, true)
    doc.removeEventListener('focusin', onFocus)
  }
}
