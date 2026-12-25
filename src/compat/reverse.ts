export interface ReverseSnapshot {
  value: string
  image: string
}

declare global {
  interface Window {
    __WB_REVERSE_SYNC__?: { update(value: string, image: string): void }
    revSyncOutput(): void
    revEditOutput(value: string): void
  }
}

// Keep the original textarea (including references held by classic scripts)
// connected in both modes. Only the visible editor is React-controlled.
export function bindReverse(host: Window, raw: HTMLTextAreaElement) {
  let state: ReverseSnapshot = { value: raw.value, image: '' }
  const listeners = new Set<() => void>()
  const bridge = {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    update(value: string, image: string) {
      if (state.value === value && state.image === image) return
      state = { value, image }
      listeners.forEach(listener => listener())
    },
    edit: (value: string) => host.revEditOutput(value),
    dispose() {
      if (host.__WB_REVERSE_SYNC__ !== bridge) return
      delete host.__WB_REVERSE_SYNC__
      raw.hidden = false
    },
  }
  host.__WB_REVERSE_SYNC__ = bridge
  host.revSyncOutput()
  raw.hidden = true
  return bridge
}

export type ReverseSync = ReturnType<typeof bindReverse>
