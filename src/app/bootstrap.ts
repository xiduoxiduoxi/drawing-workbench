import { bindTopbar } from '@/compat/topbar'
import { bindCompare } from '@/compat/compare'
import { bindComic } from '@/compat/comic'
import { bindLibraries } from '@/compat/libraries'
import { bindWorkbench } from '@/compat/workbench'
import { readGlobals } from '@/adapters/catalogs/readGlobals'
import { createLegacyRepository, type StorageLike } from '@/adapters/storage/legacyRepository'
import { exposeWorkbench, type WorkbenchBridge } from '@/compat/window-wb'
import * as tags from '@/core/catalogs/tags'
import * as comfy from '@/core/comfy/workflow'
import * as comic from '@/core/comic/document'
import * as history from '@/core/history/pngMeta'
import * as layout from '@/core/layout/geometry'
import * as moss from '@/core/moss/json'
import * as presets from '@/core/presets/codecs'
import * as prompts from '@/core/prompts/compose'
import * as sizing from '@/core/sizing/ratio'
import { bindLifecycleFlush } from '@/services/lifecycle/flush'
import { bindDrawerFocus } from '@/services/ui/drawerFocus'
import { bindGlobalShortcuts } from '@/services/ui/globalShortcuts'
import { bindLayoutShortcuts } from '@/services/ui/layoutShortcuts'
import { bindSplitPanes } from '@/services/ui/splitPanes'
import { createComicStore } from '@/stores/comic'
import { createConfigStore } from '@/stores/config'
import { createGalleryStore } from '@/stores/gallery'
import { createJobsStore } from '@/stores/jobs'
import { createUiStore } from '@/stores/ui'
import { createWorkStore } from '@/stores/work'

const core = { readGlobals, tags, comfy, comic, history, layout, moss, presets, prompts, sizing }

export function createWorkbenchRuntime(storage: StorageLike = window.localStorage) {
  const repo = createLegacyRepository(storage)
  const config = createConfigStore(repo)
  config.getState().hydrate()
  const { resolved, updateConfig } = config.getState()
  const stores = {
    config,
    work: createWorkStore(repo),
    jobs: createJobsStore(),
    ui: createUiStore(resolved, (key, value) => updateConfig({ [key]: value })),
    gallery: createGalleryStore(repo),
    comic: createComicStore(repo, resolved.params),
  }
  stores.work.getState().hydrate()
  stores.gallery.getState().hydrate()
  stores.comic.getState().hydrate()

  function flushAll() {
    // Try every queue, even if a preceding write hit the storage quota.
    return [
      config.getState().flush(), repo.saveWork.flush(), repo.saveComic.flush(),
      repo.reqHisSave.flush(), repo.logSave.flush(),
    ].every(Boolean)
  }

  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    const jobs = stores.jobs.getState()
    jobs.stopAiJob()
    jobs.stopGenJob()
    flushAll()
    config.unsubscribe()
  }

  return { repo, stores, core, flushAll, dispose }
}

export type WorkbenchRuntime = ReturnType<typeof createWorkbenchRuntime>

// Constructing an isolated runtime never binds global events. Only the window singleton owns them.
export function bootstrapWorkbench(target: Window = window): WorkbenchBridge {
  if (target.__WB_MODERN__) return target.__WB_MODERN__
  const runtime = createWorkbenchRuntime(target.localStorage)
  const unbindTopbar = bindTopbar(runtime, target)
  const unbindCompare = bindCompare(target)
  const comic = bindComic(target)
  const libraries = bindLibraries(target)
  const workbench = bindWorkbench(target)
  const unbindPanes = bindSplitPanes(target)
  const unbindGlobal = bindGlobalShortcuts(target, runtime.stores.ui)
  const unbindShortcuts = bindLayoutShortcuts(target)
  const unbindDrawerFocus = bindDrawerFocus(target.document)
  const unbind = bindLifecycleFlush(runtime.flushAll, target)
  const bridge = exposeWorkbench({
    ...runtime,
    dispose() {
      unbindGlobal()
      unbindPanes()
      unbindShortcuts()
      workbench?.dispose()
      libraries.dispose()
      comic.dispose()
      unbindDrawerFocus()
      unbindCompare()
      unbindTopbar()
      unbind()
      runtime.dispose()
      if (target.__WB_MODERN__ === bridge) {
        delete target.__WB_MODERN__
        delete target.__WB_MODERN_BOOT__
      }
    },
  }, target)
  return bridge
}
