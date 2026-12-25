type Flush = () => void

const bindings = new WeakMap<Window, Map<Flush, () => void>>()

export function bindLifecycleFlush(flushAll: Flush, targetWindow: Window = window): () => void {
  const active = bindings.get(targetWindow) ?? new Map<Flush, () => void>()
  const existing = active.get(flushAll)
  if (existing) return existing

  const doc = targetWindow.document
  const hidden = () => {
    if (doc.visibilityState === 'hidden' || doc.hidden) flushAll()
  }
  targetWindow.addEventListener('pagehide', flushAll)
  targetWindow.addEventListener('beforeunload', flushAll)
  doc.addEventListener('visibilitychange', hidden)

  function unsubscribe() {
    if (active.get(flushAll) !== unsubscribe) return
    targetWindow.removeEventListener('pagehide', flushAll)
    targetWindow.removeEventListener('beforeunload', flushAll)
    doc.removeEventListener('visibilitychange', hidden)
    active.delete(flushAll)
  }
  active.set(flushAll, unsubscribe)
  bindings.set(targetWindow, active)
  return unsubscribe
}
