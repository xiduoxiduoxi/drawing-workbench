import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StorageLike } from '@/adapters/storage/legacyRepository'
import { bootstrapWorkbench, createWorkbenchRuntime } from '@/app/bootstrap'
import { bindLifecycleFlush } from '@/services/lifecycle/flush'

class MemoryStorage implements StorageLike {
  data = new Map<string, string>()
  getItem(key: string) { return this.data.get(key) ?? null }
  setItem = vi.fn((key: string, value: string) => { this.data.set(key, value) })
}

const connection = { mode: 'cloud', base: 'live', cloudBase: 'remote', localBase: 'local' }
const canvas = { w: 800, h: 1200, rw: 2, rh: 3, rbase: 400, batch: 3 }
const config = {
  untouched: { empty: '', ok: false, version: 0 },
  charLora: { name: 'hero', w: 0, off: false },
  comfy: { ...connection, sel: 'unet:a' }, params: { ...canvas, steps: 12, cfg: 1 },
  cfx: { current: 'A', presets: [
    { name: 'A', old: true },
    { name: 'B', params: { steps: 8, cfg: 0, batch: 1, w: 32, h: 32 },
      comfy: { mode: 'local', base: 'stale', sel: 'unet:b', loras: [{ name: 'B', w: 0 }] },
      charLora: { name: 'other' } },
  ] },
  ctx: { current: 'mine', presets: { mine: { entries: [], custom: [1] } } },
}
const bytes = JSON.stringify(config, null, 3) + '\n'

afterEach(() => {
  window.__WB_MODERN__?.dispose()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('read-only runtime', () => {
  it.each([false, true])('does not seed or normalize storage on load, flush or dispose (populated=%s)', populated => {
    vi.useFakeTimers()
    const storage = new MemoryStorage()
    if (populated) {
      storage.data.set('wb_cfg', bytes)
      storage.data.set('wb_work', '{ "caption": "restored", "req": "user draft" }')
      storage.data.set('wb_hist_mode', '"files"')
      storage.data.set('wb_hist_thumb', '999')
      storage.data.set('wb_log', JSON.stringify(Array.from({ length: 82 }, (_, id) => ({ id, secs: [] }))))
      storage.data.set('wb_comic', '{"name":"issue","panels":[{"req":"pose"}]}')
      storage.data.set('wb_comic_rec', JSON.stringify(Array.from({ length: 7 }, (_, i) =>
        ({ id: String(i), savedAt: i, data: { name: String(i) } }))))
    }
    const before = new Map(storage.data)
    const { stores, flushAll, dispose } = createWorkbenchRuntime(storage)
    const { rawCfg, resolved } = stores.config.getState()
    expect(rawCfg).toEqual(populated ? config : null)
    expect(resolved.theme).toBe('light')
    expect(resolved.cfx.presets).not.toBe(rawCfg?.cfx?.presets)
    expect(stores.work.getState().caption).toBe(populated ? 'restored' : '')
    expect(stores.jobs.getState().isAnyBusy()).toBe(false)
    expect(stores.ui.getState().mainView).toBe('work')
    expect(stores.gallery.getState().logs).toHaveLength(populated ? 80 : 0)
    expect(stores.gallery.getState().histThumb).toBe(populated ? 400 : 160)
    expect(stores.comic.getState().records).toHaveLength(populated ? 5 : 0)
    if (populated) {
      expect(stores.comic.getState().doc.panels[0].pose).toBe('pose')
      expect(stores.comic.getState().records[0].id).toBe('6')
    }
    vi.runAllTimers()
    expect(flushAll()).toBe(true)
    dispose()
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(storage.data).toEqual(before)
  })

  it('keeps the classic object intact and exposes live snapshots from a single detachable bridge', () => {
    const classic = Object.freeze({ cfg: { untouched: true } })
    vi.stubGlobal('WB', classic)
    const storage = vi.spyOn(Storage.prototype, 'setItem')
    const bridge = bootstrapWorkbench()
    expect(bootstrapWorkbench()).toBe(bridge)
    expect(window.__WB_MODERN_BOOT__).toEqual({ phase: '1B', ready: true })
    expect(Reflect.get(window, 'WB')).toBe(classic)
    bridge.stores.ui.getState().openDrawer('ctx')
    expect(window.__WB_MODERN__?.ui.activeDrawer).toBe('ctx')
    bridge.dispose()
    expect(window.__WB_MODERN__).toBeUndefined()
    expect(window.__WB_MODERN_BOOT__).toBeUndefined()
    expect(storage).not.toHaveBeenCalled()
  })
})

describe('explicit edits', () => {
  it('folds both pending queues into one switch and preserves all live-only fields', () => {
    vi.useFakeTimers()
    const storage = new MemoryStorage()
    storage.data.set('wb_cfg', bytes)
    const { stores, repo, dispose } = createWorkbenchRuntime(storage)
    const actions = stores.config.getState()
    actions.updateConfig({ theme: 'dark' })
    actions.updateDrawing({ params: { steps: 29 }, comfy: { loras: [{ name: 'style', w: 0.6 }] } })
    expect(stores.config.getState().rawCfg).toEqual(config)
    expect(stores.config.getState().resolved.params.steps).toBe(29)
    expect(actions.switchDrawingPreset('missing')).toBe(false)
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(actions.switchDrawingPreset('B', { fixed: { pos: 'last edit' } })).toBe(true)
    vi.runAllTimers()
    expect(storage.setItem).toHaveBeenCalledTimes(1)
    const saved = repo.read('wb_cfg')!
    expect(saved.cfx?.presets?.[0]).toMatchObject({
      name: 'A', old: true, fixed: { pos: 'last edit' }, params: { steps: 29 },
      comfy: { loras: [{ name: 'style', w: 0.6 }] },
    })
    expect(saved).toMatchObject({
      theme: 'dark', cfx: { current: 'B' }, charLora: config.charLora, untouched: config.untouched,
      comfy: { ...connection, sel: 'unet:b' }, params: { ...canvas, steps: 8, cfg: 0 },
    })
    expect(stores.config.getState().rawCfg).toEqual(saved)
    expect(stores.config.getState().resolved.cfx.current).toBe('B')
    dispose()
  })

  it('keeps pending previews separate from successful commits, supports cancel and never saves defaults', () => {
    vi.useFakeTimers()
    const { stores, repo, dispose } = createWorkbenchRuntime(new MemoryStorage())
    const cfg = stores.config.getState()
    cfg.setTheme('dark')
    cfg.updateDrawing({ params: { steps: 17 } })
    vi.advanceTimersByTime(250)
    expect(stores.config.getState().rawCfg).toEqual({ theme: 'dark' })
    expect(stores.config.getState().resolved.params.steps).toBe(17)
    cfg.cancel()
    vi.runAllTimers()
    expect(stores.config.getState().resolved.params.steps).toBe(28)
    expect(cfg.updateDrawing({ params: { cfg: 0 } }, { immediate: true })).toBe(true)
    expect(repo.read('wb_cfg')).toEqual({ theme: 'dark', params: { cfg: 0 } })
    dispose()
  })

  it('saves only edited drafts, clamps gallery history and stores slim comic data', () => {
    vi.useFakeTimers()
    const storage = new MemoryStorage()
    const { stores, core, repo, flushAll, dispose } = createWorkbenchRuntime(storage)
    const work = stores.work.getState()
    work.setReq('scene')
    work.setFollow('dawn')
    expect(work.applyFollowMerge('dawn', 'stale')).toBe(false)
    expect(work.applyFollowMerge()).toBe(true)
    work.setCaption('caption')
    expect(storage.setItem).not.toHaveBeenCalled()
    const gallery = stores.gallery.getState()
    for (let t = 0; t < 32; t++) gallery.addHistory({ t, urls: [], meta: {} })
    expect(stores.gallery.getState().sessionHistory).toHaveLength(30)
    gallery.setHistThumb(10)
    gallery.setHistMode('files')
    const comic = stores.comic.getState()
    comic.setDoc(core.comic.cmNormData({ id: 'one', name: 'issue',
      panels: [{ imgs: [{ url: 'thumb', full: 'data:' + 'a'.repeat(5000) }] }] }))
    expect(repo.read('wb_comic')).toBeNull()
    comic.save()
    flushAll()
    expect(repo.read('wb_work')).toMatchObject({ req: 'scene\n【修改】dawn', follow: '', caption: 'caption' })
    expect(repo.read('wb_hist_thumb')).toBe(80)
    expect(repo.read('wb_hist_mode')).toBe('files')
    expect(repo.read('wb_comic')?.panels[0].imgs[0].full).toBe('')
    expect(repo.read('wb_comic_rec')?.[0].id).toBe('one')
    dispose()
  })
})

it('isolates workers by owner, job type and generation, even when an old finally runs late', () => {
  const { stores, dispose } = createWorkbenchRuntime(new MemoryStorage())
  const jobs = stores.jobs.getState()
  const ai = jobs.startAiJob('main')!
  const gen = jobs.startGenJob('comic')!
  expect(jobs.isAnyBusy()).toBe(true)
  expect(jobs.startAiJob('rev')).toBeNull()
  expect(jobs.startGenJob('main')).toBeNull()
  jobs.setCurPid('pid')
  expect(jobs.nextShotBatch()).toBe(1)
  expect(jobs.stopAiJob('rev')).toBe(false)
  expect(jobs.stopGenJob('main')).toBe(false)
  expect(ai.signal.aborted).toBe(false)
  expect(jobs.stopAiJob('main')).toBe(true)
  expect(ai.signal.aborted).toBe(true)
  expect(gen.signal.aborted).toBe(false)
  expect(jobs.finishAiJob(ai.jobId)).toBe(true)
  expect(jobs.isAnyBusy()).toBe(true)
  const next = jobs.startAiJob('layout')!
  expect(jobs.finishAiJob(ai.jobId)).toBe(false)
  jobs.stopGenJob('comic')
  expect(gen.signal.aborted).toBe(true)
  expect(next.signal.aborted).toBe(false)
  jobs.finishGenJob(gen.token)
  const other = jobs.startGenJob('main')!
  expect(jobs.finishGenJob(gen.token)).toBe(false)
  expect(stores.jobs.getState()).toMatchObject({ aiOwner: 'layout', genOwner: 'main', curPid: null })
  jobs.finishGenJob(other.token)
  jobs.finishAiJob(next.jobId)
  expect(jobs.isAnyBusy()).toBe(false)
  dispose()
})

it('flushes only pending work on pagehide, hidden and beforeunload with idempotent cleanup', () => {
  vi.useFakeTimers()
  const storage = new MemoryStorage()
  const runtime = createWorkbenchRuntime(storage)
  const flush = vi.fn(runtime.flushAll)
  const off = bindLifecycleFlush(flush)
  const again = bindLifecycleFlush(flush, window)
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  try {
    runtime.stores.config.getState().setTheme('dark')
    runtime.stores.work.getState().setCaption('edit')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(storage.setItem).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('pagehide'))
    expect(flush).toHaveBeenCalledTimes(1)
    expect(storage.setItem).toHaveBeenCalledTimes(2)
    runtime.stores.work.getState().setReq('new')
    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(runtime.repo.read('wb_work')?.req).toBe('new')
    runtime.repo.logSave([])
    runtime.repo.reqHisSave([])
    window.dispatchEvent(new Event('beforeunload'))
    expect(runtime.repo.read('wb_log')).toEqual([])
    expect(runtime.repo.read('wb_reqhis')).toEqual([])
    off()
    again()
    window.dispatchEvent(new Event('pagehide'))
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('beforeunload'))
    expect(flush).toHaveBeenCalledTimes(3)
    vi.runAllTimers()
    expect(storage.setItem).toHaveBeenCalledTimes(5)
  } finally {
    off()
    runtime.dispose()
  }
})
