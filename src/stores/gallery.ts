import { create } from 'zustand'
import type { LegacyRepository } from '@/adapters/storage/legacyRepository'
import type { LogItem, WorkbenchStorage } from '@/core/types/storage'

interface Shot { full: string; meta: Record<string, unknown> }
interface SessionEntry { urls: string[]; meta: Shot['meta']; t: number }
type HistoryMode = WorkbenchStorage['wb_hist_mode']
type CompareIds = [string, string] | null

interface GalleryState {
  shots: Shot[]
  sessionHistory: SessionEntry[]
  histMode: HistoryMode
  histThumb: number
  lightbox: { open: boolean; index: number }
  compareIds: CompareIds
  logs: LogItem[]
  hydrate(): void
  setShots(shots: Shot[]): void
  addHistory(entry: SessionEntry): void
  clearHistory(): void
  setHistMode(mode: HistoryMode): void
  setHistThumb(size: number): void
  openLightbox(index: number): void
  closeLightbox(): void
  setCompareIds(ids: CompareIds): void
  addLog(item: LogItem): void
  clearLogs(): void
}

const maxLogs = 80
function thumb(size: number | null) {
  return size !== null && Number.isFinite(size) ? Math.max(80, Math.min(400, size)) : 160
}

export function createGalleryStore(repo: LegacyRepository) {
  return create<GalleryState>((set, get) => {
    function saveLogs(logs: LogItem[]) {
      set({ logs })
      repo.logSave(logs)
    }
    return {
      shots: [], sessionHistory: [], histMode: 'session', histThumb: 160,
      lightbox: { open: false, index: 0 }, compareIds: null, logs: [],
      hydrate() {
        const logs = repo.read('wb_log')
        set({
          histMode: repo.read('wb_hist_mode') === 'files' ? 'files' : 'session',
          histThumb: thumb(repo.read('wb_hist_thumb')),
          logs: Array.isArray(logs) ? logs.slice(0, maxLogs) : [],
        })
      },
      setShots: shots => set({ shots }),
      addHistory: entry => set({ sessionHistory: [entry, ...get().sessionHistory].slice(0, 30) }),
      clearHistory: () => set({ sessionHistory: [] }),
      setHistMode(histMode) {
        set({ histMode })
        repo.write('wb_hist_mode', histMode)
      },
      setHistThumb(size) {
        const histThumb = thumb(size)
        set({ histThumb })
        repo.write('wb_hist_thumb', histThumb)
      },
      openLightbox: index => set({ lightbox: { open: true, index } }),
      closeLightbox: () => set({ lightbox: { open: false, index: 0 } }),
      setCompareIds: compareIds => set({ compareIds }),
      addLog: item => saveLogs([item, ...get().logs].slice(0, maxLogs)),
      clearLogs: () => saveLogs([]),
    }
  })
}
