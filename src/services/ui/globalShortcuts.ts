import type { createUiStore } from '@/stores/ui'

export function bindGlobalShortcuts(host: Window, ui: ReturnType<typeof createUiStore>) {
  const doc = host.document
  function onKey(event: KeyboardEvent) {
    const { paletteOpen, mainView, activeDrawer } = ui.getState()
    const composing = event.isComposing || event.keyCode === 229
    // Escape must never reach the classic abort handler or a lower Radix layer.
    if (paletteOpen && event.key === 'Escape') {
      event.stopImmediatePropagation()
      if (composing) return
      event.preventDefault()
      ui.setState({ paletteOpen: false })
      return
    }
    if (composing || event.defaultPrevented || event.altKey || !(event.ctrlKey || event.metaKey)) return
    const key = event.key.toLowerCase()
    if (key !== 'enter' && (event.shiftKey || (key !== 'k' && key !== 'b'))) return

    if (key === 'enter' && ['follow', 'swapRequest', 'swapPerson'].some(id => event.target === doc.getElementById(id))) event.stopPropagation()
    if (doc.querySelector('dialog[open]')) return
    if (key === 'k') {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) ui.setState({ paletteOpen: !paletteOpen })
      return
    }
    if (paletteOpen || mainView !== 'work' || activeDrawer || doc.querySelector('.drawer.on, #lightbox.on')
      || host.__WB_COMPARE_SYNC__?.picks.length === 2) return

    const focused = doc.activeElement
    if (key === 'b') {
      if (focused?.closest('input, textarea, [contenteditable]') || host.innerWidth < 981) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) host.__WB_SPLIT_PANES__?.toggleLeftPane()
      return
    }

    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    const editing = doc.querySelector('.request-modes [aria-pressed="true"]:is([data-request="follow"], [data-request="swap"])')
    const id = focused?.closest('#follow, #requestSwap') || (editing && event.shiftKey) ? 'btnFollowBoth'
      : event.shiftKey ? 'btnBoth'
      : focused?.closest('#req, #charLock') ? 'btnGenPrompt' : 'btnGenImage'
    doc.getElementById(id)?.click()
  }
  host.addEventListener('keydown', onKey, true)
  return () => {
    host.removeEventListener('keydown', onKey, true)
    if (ui.getState().paletteOpen) ui.setState({ paletteOpen: false })
  }
}
