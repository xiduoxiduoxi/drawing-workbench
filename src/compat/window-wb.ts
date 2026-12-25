import type { WorkbenchRuntime } from '@/app/bootstrap'

// Each access reads the latest Zustand snapshot. The classic window.WB remains its own object.
export function exposeWorkbench(runtime: WorkbenchRuntime, target: Window) {
  const { stores } = runtime
  const bridge = {
    ...runtime,
    get rawCfg() { return stores.config.getState().rawCfg },
    get cfg() { return stores.config.getState().resolved },
    get ST() { return stores.work.getState() },
    get jobs() { return stores.jobs.getState() },
    get ui() { return stores.ui.getState() },
    get gallery() { return stores.gallery.getState() },
    get comic() { return stores.comic.getState() },
    get history() { return stores.gallery.getState().sessionHistory },
    get logs() { return stores.gallery.getState().logs },
  }
  target.__WB_MODERN__ = bridge
  target.__WB_MODERN_BOOT__ = { phase: '1B', ready: true }
  return bridge
}

export type WorkbenchBridge = ReturnType<typeof exposeWorkbench>

declare global {
  interface Window {
    __WB_MODERN__?: WorkbenchBridge
    __WB_MODERN_BOOT__?: { phase: '1B'; ready: true }
  }
}
