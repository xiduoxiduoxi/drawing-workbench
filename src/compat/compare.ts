import type { CompareMeta } from '@/core/history/compareDiff'

export interface CompareItem {
  id: string
  full: string
  thumb?: string
  label?: string
  meta?: CompareMeta | null
  file?: { name: string; sampleStage?: CompareMeta['sampleStage'] }
  resolveMeta?: () => Promise<CompareMeta | null>
}

interface Snapshot {
  compareMode: boolean
  picks: readonly CompareItem[]
}

export type CompareSync = ReturnType<typeof createCompareSync>

declare global {
  interface Window {
    __WB_COMPARE_SYNC__?: CompareSync
    renderComparePicks?(): void
    backfillMeta(meta: CompareMeta): boolean
  }
}

export function createCompareSync(backfill: (meta: CompareMeta) => void) {
  let state: Snapshot = { compareMode: false, picks: [] }
  const listeners = new Set<() => void>()
  function publish(compareMode: boolean, picks: readonly CompareItem[]) {
    state = { compareMode, picks }
    listeners.forEach(listener => listener())
  }

  async function resolve(item: CompareItem) {
    if (item.meta !== undefined || !item.resolveMeta) return
    let meta: CompareMeta | null
    try { meta = await item.resolveMeta() } catch { meta = null }
    // Picks may have swapped, closed or reopened with the same URL during the read.
    if (state.picks.includes(item)) {
      publish(true, state.picks.map(pick => pick === item ? { ...item, meta } : pick))
    }
  }

  return {
    get compareMode() { return state.compareMode },
    get picks() { return state.picks },
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    toggle() { publish(!state.compareMode, []) },
    close() { publish(false, []) },
    pick(item: CompareItem) {
      if (!item.full) return
      const remaining = state.picks.filter(p => p.id !== item.id)
      if (remaining.length !== state.picks.length) return publish(true, remaining)
      if (remaining.length === 2) return
      const picks = [...remaining, { ...item }]
      publish(true, picks)
      if (picks.length === 2) picks.forEach(resolve)
    },
    swap() {
      if (state.picks.length === 2) publish(true, [state.picks[1], state.picks[0]])
    },
    backfillItem(item: CompareItem) {
      if (item.meta) backfill(item.meta)
    },
  }
}

export function bindCompare(host: Window) {
  const sync = createCompareSync(meta => host.backfillMeta(meta))
  host.__WB_COMPARE_SYNC__ = sync
  const unsubscribe = sync.subscribe(() => host.renderComparePicks?.())
  host.renderComparePicks?.()
  return () => {
    unsubscribe()
    delete host.__WB_COMPARE_SYNC__
    sync.close()
    host.renderComparePicks?.()
  }
}
