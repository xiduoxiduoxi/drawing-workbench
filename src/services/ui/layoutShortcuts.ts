type Nudge = (dx: number, dy: number) => void

declare global {
  interface Window {
    __WB_LAYOUT_SHORTCUTS__?: (event: KeyboardEvent, nudge: Nudge) => void
  }
}

const arrows: Record<string, [number, number]> = {
  ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
}

// The classic dialog delegates here after checking its modal, drag and job state.
// Keep keyboard actions on the same history and zoom paths as the toolbar.
export function bindLayoutShortcuts(host: Window) {
  const doc = host.document
  function handle(event: KeyboardEvent, nudge: Nudge) {
    const editable = 'input, textarea, select, [contenteditable]'
    if (event.isComposing || event.keyCode === 229 || event.altKey || doc.activeElement?.closest(editable)
      || (event.target as Element).closest(editable)) return
    const key = event.key.toLowerCase()
    let action: string
    if (event.ctrlKey || event.metaKey) {
      if (key === 'z') action = event.shiftKey ? 'redo' : 'undo'
      else if (key === 'y') action = 'redo'
      else if (key === '+' || key === '=') action = 'plus'
      else if (key === '-') action = 'minus'
      else if (key === '0') action = 'zoom'
      else return
    } else if (key === 'delete' || key === 'backspace') {
      if (event.repeat) return
      action = 'remove'
    } else {
      const direction = arrows[event.key]
      if (!direction) return
      event.preventDefault()
      const pixels = event.shiftKey ? 10 : 1
      nudge(direction[0] * pixels, direction[1] * pixels)
      return
    }
    event.preventDefault()
    doc.querySelector<HTMLButtonElement>(`#layoutDialog [data-do="${action}"]`)?.click()
  }
  host.__WB_LAYOUT_SHORTCUTS__ = handle
  return () => {
    if (host.__WB_LAYOUT_SHORTCUTS__ === handle) delete host.__WB_LAYOUT_SHORTCUTS__
  }
}
