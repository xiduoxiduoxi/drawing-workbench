import { create } from 'zustand'
import type { WorkbenchConfig } from '@/core/types/config'

type Split = 'midSplit' | 'leftSplit' | 'rightSplit'

interface UiState extends Record<Split, number> {
  mainView: 'work' | 'comic'
  paletteOpen: boolean
  activeDrawer: string | null
  drawerBack: string | null
  comfyStatus: 'idle' | 'ok' | 'bad' | 'wait'
  toast: { msg: string; id: number } | null
  leftMsg: string
  stageMsg: string
  setMainView(view: UiState['mainView']): void
  openDrawer(drawer: string, back?: string | null): void
  closeDrawer(): void
  showToast(msg: string): number
  clearToast(id?: number): void
  setSplit(key: Split, value: number): void
  setComfyStatus(status: UiState['comfyStatus']): void
  setLeftMsg(msg: string): void
  setStageMsg(msg: string): void
}

function ratio(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(0.8, Math.max(0.2, value)) : 0.5
}

export function createUiStore(config?: WorkbenchConfig, saveSplit?: (key: Split, value: number) => void) {
  let toastId = 0
  return create<UiState>((set, get) => ({
    mainView: 'work', paletteOpen: false, activeDrawer: null, drawerBack: null,
    midSplit: ratio(config?.midSplit), leftSplit: ratio(config?.leftSplit), rightSplit: ratio(config?.rightSplit),
    comfyStatus: 'idle', toast: null, leftMsg: '', stageMsg: '',
    setMainView: mainView => set({ mainView, activeDrawer: null, drawerBack: null }),
    openDrawer: (activeDrawer, drawerBack = null) => set({ activeDrawer, drawerBack }),
    closeDrawer: () => set({ activeDrawer: get().drawerBack, drawerBack: null }),
    showToast(msg) {
      const id = ++toastId
      set({ toast: { msg, id } })
      return id
    },
    clearToast(id) {
      if (id === undefined || get().toast?.id === id) set({ toast: null })
    },
    setSplit(key, value) {
      const next = ratio(value)
      set({ [key]: next })
      saveSplit?.(key, next)
    },
    setComfyStatus: comfyStatus => set({ comfyStatus }),
    setLeftMsg: leftMsg => set({ leftMsg }),
    setStageMsg: stageMsg => set({ stageMsg }),
  }))
}
