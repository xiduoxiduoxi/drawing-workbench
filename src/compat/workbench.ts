import { createStore } from 'zustand/vanilla'

interface Preset { name: string }

interface ClassicWorkbench {
  ST: { caption: string }
  cfg: { cfx: { current: string } }
  cfxList(): Preset[]
  cfxBrief(preset: Preset): string
  cfxApply(name: string): void
  openCfx(): void
}

export type WorkbenchSync = NonNullable<ReturnType<typeof bindWorkbench>>

declare global {
  interface Window {
    __WB_WORKBENCH_SYNC__?: WorkbenchSync
    wbEditMossCaption(value: string): void
  }
}

export function bindWorkbench(host: Window) {
  const wb: ClassicWorkbench | undefined = Reflect.get(host, 'WB')
  if (typeof wb?.cfxList !== 'function' || typeof host.wbEditMossCaption !== 'function') return

  // Only mirror display values. The classic preset list and save queues stay authoritative.
  const readPresets = (list: Preset[]) => {
    const current = wb.cfg.cfx.current
    const active = list.find(p => p.name === current)
    return { names: list.map(p => p.name), current, brief: active ? wb.cfxBrief(active) : '' }
  }

  const store = createStore(() => ({
    presets: readPresets(wb.cfxList()),
    caption: String(wb.ST.caption || ''),
  }))
  const sync = {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: store.subscribe,
    syncPresets(list: Preset[]) { store.setState({ presets: readPresets(list) }) },
    syncCaption(caption: string) {
      if (store.getState().caption !== caption) store.setState({ caption })
    },
    apply(name: string) {
      if (name !== wb.cfg.cfx.current) wb.cfxApply(name)
    },
    open: () => wb.openCfx(),
    edit: (value: string) => host.wbEditMossCaption(value),
    dispose() {
      if (host.__WB_WORKBENCH_SYNC__ === sync) delete host.__WB_WORKBENCH_SYNC__
    },
  }
  host.__WB_WORKBENCH_SYNC__ = sync
  return sync
}
