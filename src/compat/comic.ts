import { createStore } from 'zustand/vanilla'
import { shallow } from 'zustand/shallow'

interface Progress {
  step: number
  expanded: boolean
  total: number
  compiled: number
  generated: number
  pages: number
  busy: boolean
  compiling: boolean
}

export type ComicSync = ReturnType<typeof bindComic>

declare global {
  interface Window {
    __WB_COMIC_SYNC__?: ComicSync
    cmSyncProgress?(): void
  }
}

export function bindComic(host: Window) {
  const store = createStore<Progress>(() => ({
    step: 1, expanded: false, total: 0, compiled: 0, generated: 0, pages: 0, busy: false, compiling: false,
  }))
  const sync = {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: store.subscribe,
    update(next: Progress) {
      if (!shallow(store.getState(), next)) store.setState(next, true)
    },
    dispose() {
      if (host.__WB_COMIC_SYNC__ === sync) delete host.__WB_COMIC_SYNC__
    },
  }
  host.__WB_COMIC_SYNC__ = sync
  host.cmSyncProgress?.()
  return sync
}
