import type { WorkbenchRuntime } from '@/app/bootstrap'
import type { WorkbenchConfig } from '@/core/types/config'

export type View = 'work' | 'comic' | 'rev' | 'lib' | 'tpl' | 'char' | 'cfx' | 'ctx' | 'set' | 'eng' | 'log'

export interface Snapshot {
  mainView: 'work' | 'comic'
  activeDrawer: string | null
  theme: WorkbenchConfig['theme']
  logCount: number
  charCount: number
  comfyStatus: 'idle' | 'ok' | 'bad' | 'wait'
  comfyText: string
  comfyStartAvailable: boolean
  comfyCleanStartAvailable: boolean
  comfyStarting: string
  comfyPopOpen: boolean
}

declare global {
  interface Window {
    __WB_TOPBAR_SYNC__?: {
      getSnapshot(): Readonly<Snapshot>
      subscribe(listener: () => void): () => void
      update(patch: Partial<Snapshot>): void
    }
    openDrawerByView(view: View): void
    toggleTheme(): void
    onComfyStatusClick(): void
    onStartComfyClick(mode?: 'clean' | 'memory'): Promise<void>
    onCpCloseClick(): void
    onComfyAction(action: string): Promise<void>
  }
}

// Mirror classic changes in memory only. Hydrating, opening or closing a view never saves.
export function bindTopbar({ stores }: WorkbenchRuntime, target: Window) {
  const bridge = target.__WB_TOPBAR_SYNC__
  if (!bridge) return () => {}
  const { ui, config } = stores
  const sync = () => {
    const { mainView, activeDrawer, comfyStatus, theme } = bridge.getSnapshot()
    const current = ui.getState()
    if (current.mainView !== mainView || current.activeDrawer !== activeDrawer || current.comfyStatus !== comfyStatus) {
      ui.setState({ mainView, activeDrawer, comfyStatus })
    }
    const { resolved } = config.getState()
    if (resolved.theme !== theme) config.setState({ resolved: { ...resolved, theme } })
  }
  sync()
  return bridge.subscribe(sync)
}
