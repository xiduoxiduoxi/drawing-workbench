import type { ComfyConfig, GenerationParams, GenerationPreset, WorkbenchConfig } from '../../core/types/config'
import type { StorageKey, WorkbenchStorage } from '../../core/types/storage'
import { cfxSnapFromConfig } from '../../core/presets/codecs'
import { cfxDirectSlg, cfxPass2Config } from '../../core/comfy/workflow'

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export const STORAGE_KEYS = [
  'wb_cfg', 'wb_work', 'wb_reqhis', 'wb_log', 'wb_hist_mode', 'wb_hist_thumb',
  'wb_comic', 'wb_comic_rec', 'wb_migrated',
] as const satisfies readonly StorageKey[]

type Fields = Record<string, unknown>

export interface DrawingPatch extends Fields {
  fixed?: Partial<GenerationPreset['fixed']>
  comfy?: Partial<ComfyConfig>
  params?: Partial<GenerationParams>
}

interface DrawingPreset extends DrawingPatch {
  name: string
}

// Older browsers may have saved only a subset of today's config.
export interface RawConfig extends DrawingPatch {
  theme?: WorkbenchConfig['theme']
  cfx?: Fields & { current?: string; presets?: DrawingPreset[] | null }
  ai?: Partial<WorkbenchConfig['ai']>
  ctx?: Partial<WorkbenchConfig['ctx']>
  charLora?: Partial<WorkbenchConfig['charLora']>
}

type Stored = Omit<WorkbenchStorage, 'wb_cfg'> & { wb_cfg: RawConfig }
type Hydrated = { [K in StorageKey]: Stored[K] | null }

function object(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Arrays are values, never maps of numeric patches. Omitted fields survive unchanged.
function merge<T extends Fields>(raw: T, patch: Fields): T {
  const entries = Object.entries(patch).filter(([, value]) => value !== undefined)
  return {
    ...raw,
    ...Object.fromEntries(entries.map(([key, value]) => {
      const old = Object.hasOwn(raw, key) ? raw[key] : undefined
      return [key, object(old) && object(value) ? merge(old, value) : value]
    })),
  }
}

// A later edit committed by the other timer must not be replayed by a slower pending save.
function unmodifiedFields(earlier: Fields, later: Fields): Fields {
  const keep: [string, unknown][] = []
  for (const [key, value] of Object.entries(earlier)) {
    const newer = Object.hasOwn(later, key) ? later[key] : undefined
    if (newer === undefined) keep.push([key, value])
    else if (object(value) && object(newer)) {
      const rest = unmodifiedFields(value, newer)
      if (Object.keys(rest).length) keep.push([key, rest])
    }
  }
  return Object.fromEntries(keep)
}

function snapshotCurrent(live: RawConfig): RawConfig | null {
  const group = live.cfx
  if (!group || !Array.isArray(group.presets)) return null
  const old = group.presets.find(p => p?.name === group.current)
  if (!old) return null
  const comfy = { ...old.comfy, ...live.comfy }
  const switches = ['directSlg', 'pass2'] as const
  if (live.comfy) {
    for (const key of switches) if (!(key in live.comfy)) delete comfy[key]
  }
  const snapshot = cfxSnapFromConfig({
    fixed: { ...old.fixed, ...live.fixed },
    comfy,
    params: { ...old.params, ...live.params },
  })
  const updated = merge<DrawingPreset>(old, { ...snapshot, name: old.name })
  // These optional workflow switches must also be removable.
  for (const key of switches) {
    if (!(key in snapshot.comfy)) delete updated.comfy?.[key]
  }
  if (updated.comfy?.pass2 && !snapshot.comfy.pass2?.clipType) {
    for (const key of ['clipType', 'clip', 'vae'] as const) delete updated.comfy.pass2[key]
  }
  return {
    ...live,
    cfx: { ...group, presets: group.presets.map(p => p === old ? updated : p) },
  }
}

/** Build the complete replacement in memory. Missing preset names never create records. */
export function commitDrawingPresetTransaction(
  rawCfg: RawConfig, nextPresetName: string, pendingPatch: DrawingPatch = {},
): RawConfig | null {
  const live = snapshotCurrent(merge(rawCfg, pendingPatch))
  const next = live?.cfx?.presets?.find(p => p?.name === nextPresetName)
  if (!live || !next) return null
  const f = next.fixed ?? {}, c = next.comfy ?? {}, q = next.params ?? {}
  const fixed: RawConfig['fixed'] = {
    ...live.fixed,
    pos: f.pos ?? live.fixed?.pos,
    neg: f.neg ?? live.fixed?.neg,
    posAt: f.posAt === 'post' ? 'post' : 'pre',
    negOn: f.negOn !== false,
  }
  // Only preset-owned fields cross the boundary. Connection, canvas and character stay live.
  const comfy: Partial<ComfyConfig> = {
    ...live.comfy,
    sel: c.sel || live.comfy?.sel,
    clip: c.clip || '',
    clipType: c.clipType || 'qwen_image',
    vae: c.vae || '',
    sampler: c.sampler || 'euler_ancestral',
    scheduler: c.scheduler || 'normal',
    workflow: c.workflow || '',
    loras: Array.isArray(c.loras) ? c.loras.map(l => ({ ...l })) : [],
    arch: c.arch || '',
    accel: c.accel !== false,
  }
  if (c.directSlg != null) comfy.directSlg = cfxDirectSlg(c)
  else delete comfy.directSlg
  if (c.pass2) comfy.pass2 = cfxPass2Config(c)
  else delete comfy.pass2

  const params = { ...live.params }
  if (q.steps) params.steps = Number(q.steps)
  const scale: unknown = q.cfg
  if (scale != null && scale !== '') params.cfg = Number(scale)
  return { ...live, cfx: { ...live.cfx, current: next.name }, fixed, comfy, params }
}

function debounced<T>(ms: number, save: (value: T) => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: T | undefined
  function cancel() {
    clearTimeout(timer)
    timer = undefined
    pending = undefined
  }
  function flush(): boolean {
    clearTimeout(timer)
    timer = undefined
    if (pending === undefined) return true
    if (!save(pending)) return false // retain for explicit retry
    pending = undefined
    return true
  }
  function schedule(value: T) {
    pending = value
    clearTimeout(timer)
    timer = setTimeout(flush, ms)
  }
  return Object.assign(schedule, { flush, cancel })
}

export function createLegacyRepository(
  storage: StorageLike, onError?: (error: unknown, key: StorageKey) => void,
) {
  function decode(key: StorageKey): unknown {
    const raw = storage.getItem(key)
    return raw === null ? null : JSON.parse(raw)
  }

  function read<K extends StorageKey>(key: K): Stored[K] | null {
    try { return decode(key) as Stored[K] | null }
    catch { return null }
  }

  function hydrate(): Hydrated {
    return Object.fromEntries(STORAGE_KEYS.map(key => [key, read(key)])) as Hydrated
  }

  function persist<K extends StorageKey>(key: K, data: Stored[K]): boolean {
    try {
      storage.setItem(key, JSON.stringify(data))
      return true
    } catch (error) {
      onError?.(error, key)
      return false
    }
  }

  // Re-read immediately before writing so unrelated branches changed since hydration survive.
  function changeCfg(change: (raw: RawConfig) => RawConfig | null): boolean {
    try {
      const raw = decode('wb_cfg')
      if (raw !== null && !object(raw)) return false
      const next = change(raw ?? {})
      return next !== null && persist('wb_cfg', next)
    } catch (error) {
      onError?.(error, 'wb_cfg')
      return false
    }
  }

  // The two timers share wb_cfg. Keep interleaved edits in their original order.
  type Owner = 'cfg' | 'cfx'
  let edits: { owner: Owner; patch: RawConfig }[] = []

  // Resolve pending edits in submission order without ever feeding defaults back into storage.
  function configView(defaults: WorkbenchConfig, raw: RawConfig | null) {
    const live = edits.reduce<RawConfig>((cfg, edit) => merge(cfg, edit.patch), raw ?? {})
    return structuredClone(merge(defaults, live))
  }

  const listeners = new Set<() => void>()
  function onConfigCommit(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  function notifyConfigCommit() {
    for (const listener of listeners) listener()
  }

  function updateCfg(patch: RawConfig) {
    const ok = changeCfg(raw => merge(raw, patch))
    if (ok) {
      for (const edit of edits) edit.patch = unmodifiedFields(edit.patch, patch)
      notifyConfigCommit()
    }
    return ok
  }

  function write<K extends StorageKey>(key: K, value: Stored[K]): boolean {
    return key === 'wb_cfg' ? updateCfg(value as RawConfig) : persist(key, value)
  }

  function configSaver<T extends RawConfig>(owner: Owner, delay: number) {
    const clear = () => { edits = edits.filter(edit => edit.owner !== owner) }
    const timer = debounced<boolean>(delay, () => {
      const ok = changeCfg(raw => {
        const live = edits.reduce((cfg, e) => e.owner === owner ? merge(cfg, e.patch) : cfg, raw)
        // With no saved preset, edit the live controls without creating a preset.
        return owner === 'cfx' ? snapshotCurrent(live) ?? live : live
      })
      if (!ok) return false
      let committed: RawConfig = {}
      for (let i = edits.length - 1; i >= 0; i--) {
        const edit = edits[i]
        if (edit.owner === owner) committed = merge(edit.patch, committed)
        else edit.patch = unmodifiedFields(edit.patch, committed)
      }
      clear()
      notifyConfigCommit()
      return true
    })
    function schedule(patch: T) {
      const last = edits.at(-1)
      if (last?.owner === owner) last.patch = merge(last.patch, patch)
      else edits.push({ owner, patch })
      timer(true)
    }
    return Object.assign(schedule, {
      flush: timer.flush,
      cancel() { timer.cancel(); clear() },
    })
  }

  const saveCfg = configSaver<RawConfig>('cfg', 250)
  const saveCfx = configSaver<DrawingPatch>('cfx', 450)

  function switchDrawingPreset(name: string, patch: DrawingPatch = {}): boolean {
    // Fold both queues into one write. A failed switch must leave pending edits retryable.
    const ok = changeCfg(raw => {
      const live = edits.reduce((cfg, edit) => merge(cfg, edit.patch), raw)
      return commitDrawingPresetTransaction(live, name, patch)
    })
    if (ok) {
      saveCfg.cancel()
      saveCfx.cancel()
      notifyConfigCommit()
    }
    return ok
  }

  return {
    read, hydrate, write, configView, onConfigCommit, updateCfg, switchDrawingPreset, saveCfg, saveCfx,
    saveWork: debounced<Stored['wb_work']>(400, value => persist('wb_work', value)),
    saveComic: debounced<Stored['wb_comic']>(300, value => persist('wb_comic', value)),
    reqHisSave: debounced<Stored['wb_reqhis']>(250, value => persist('wb_reqhis', value)),
    logSave: debounced<Stored['wb_log']>(350, value => persist('wb_log', value)),
  }
}

export type LegacyRepository = ReturnType<typeof createLegacyRepository>
