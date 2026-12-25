// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  commitDrawingPresetTransaction, createLegacyRepository, STORAGE_KEYS,
} from '@/adapters/storage/legacyRepository'
import type { RawConfig, StorageLike } from '@/adapters/storage/legacyRepository'
import { cmNormData } from '@/core/comic/document'

class MemoryStorage implements StorageLike {
  data = new Map<string, string>()
  writes: string[] = []
  full = false

  getItem(key: string) { return this.data.get(key) ?? null }
  setItem(key: string, value: string) {
    this.writes.push(key)
    if (this.full) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' })
    this.data.set(key, value)
  }
}

const canvas = { w: 720, h: 1280, rw: 9, rh: 16, rbase: 80, size: '', batch: 4 }
const connection = { mode: 'cloud', localBase: '', cloudBase: 'remote', base: 'live' } as const

function config() {
  return {
    historical: { nested: { blank: '', zero: 0, none: [] } },
    fixed: { pos: 'before', neg: '', negOn: false, posAt: 'pre' },
    params: { ...canvas, steps: 12, cfg: 1, legacy: [] },
    comfy: { ...connection, sel: 'unet:a', loras: [], directSlg: 0, custom: { flag: false } },
    charLora: { name: 'Hero', w: 0, off: false },
    cfx: { current: 'A', extra: '', presets: [
      { name: 'A', archived: 0, comfy: { external: [], loras: [] } },
      { name: 'B', fixed: { pos: '', neg: 'new', posAt: 'post', negOn: false },
        comfy: { mode: 'local', base: 'old', localBase: 'old', cloudBase: '',
          sel: 'unet:b', loras: [{ name: 'B-style', w: 0, c: 0 }] },
        params: { steps: 8, cfg: 0, batch: 1, w: 512, h: 512, rw: 1, rh: 1, rbase: 512, size: '512x512' },
        charLora: { name: 'wrong' } },
    ] },
    ai: { current: 'mine', presets: null, history: [] },
    ctx: { current: 'my context', presets: { 'my context': { entries: [], mossJson: true } } },
  } satisfies RawConfig
}

function setup() {
  const storage = new MemoryStorage()
  const cfg = config()
  const bytes = JSON.stringify({ ...cfg, ai: { ...cfg.ai, presets: [{ name: 'mine', custom: 0 }] } }, null, 3) + '\n'
  storage.data.set('wb_cfg', bytes)
  const failures: string[] = []
  const repo = createLegacyRepository(storage, (_, key) => failures.push(key))
  return { storage, repo, bytes, failures }
}

afterEach(() => { vi.useRealTimers() })

describe('legacy storage contract', () => {
  it('hydrates all nine absent keys as null without scheduling writes', () => {
    vi.useFakeTimers()
    const storage = new MemoryStorage()
    const repo = createLegacyRepository(storage)
    expect(repo.hydrate()).toEqual({
      wb_cfg: null, wb_work: null, wb_reqhis: null, wb_log: null, wb_hist_mode: null,
      wb_hist_thumb: null, wb_comic: null, wb_comic_rec: null, wb_migrated: null,
    })
    for (const key of STORAGE_KEYS) expect(repo.read(key)).toBeNull()
    expect(repo.switchDrawingPreset('missing')).toBe(false)
    vi.runAllTimers()
    expect(storage.writes).toEqual([])
  })

  it('preserves every byte of custom presets and never aliases subsequent reads', () => {
    const { storage, repo, bytes } = setup()
    const hydrated = repo.hydrate()
    expect(hydrated.wb_cfg).toEqual(JSON.parse(bytes))
    hydrated.wb_cfg!.cfx!.presets!.pop()
    expect(repo.read('wb_cfg')).toEqual(JSON.parse(bytes))
    expect(storage.getItem('wb_cfg')).toBe(bytes)
    expect(storage.writes).toEqual([])
  })

  it('patches the latest raw branch, retaining unknown fields and falsy values', () => {
    const { storage, repo, bytes } = setup()
    repo.hydrate()
    const latest = JSON.parse(bytes)
    latest.comfy.late = { zero: 0, blank: '', empty: [] }
    storage.data.set('wb_cfg', JSON.stringify(latest))
    expect(repo.updateCfg({ comfy: { sel: '', loras: [] }, params: { cfg: 0 } })).toBe(true)
    expect(repo.read('wb_cfg')).toEqual({
      ...latest, comfy: { ...latest.comfy, sel: '' }, params: { ...latest.params, cfg: 0 },
    })
    expect(repo.write('wb_hist_mode', 'files')).toBe(true)
    expect(repo.write('wb_hist_thumb', 0)).toBe(true)
    expect(repo.write('wb_migrated', 0)).toBe(true)
    expect(repo.write('wb_comic_rec', [])).toBe(true)
    expect(repo.hydrate()).toMatchObject({ wb_hist_mode: 'files', wb_hist_thumb: 0, wb_migrated: 0, wb_comic_rec: [] })
  })

  it('refuses to overwrite unreadable configuration', () => {
    const { storage, repo } = setup()
    storage.data.set('wb_cfg', '{')
    expect(repo.hydrate().wb_cfg).toBeNull()
    expect(repo.updateCfg({ fixed: { pos: 'edit' } })).toBe(false)
    expect(storage.writes).toEqual([])
  })

  it('snapshots pending changes into A before applying B, preserving live-only fields', () => {
    const raw = config()
    const next = commitDrawingPresetTransaction(raw, 'B', {
      fixed: { pos: 'last edit' }, params: { steps: 21, cfg: 0 },
      comfy: { loras: [{ name: 'A-style', w: 0.7 }] },
    })!
    expect(raw).toEqual(config())
    expect(next.cfx?.current).toBe('B')
    expect(next.cfx?.presets?.[0]).toMatchObject({
      name: 'A', archived: 0, fixed: { pos: 'last edit', neg: '', negOn: false },
      params: { steps: 21, cfg: 0 },
      comfy: { external: [], directSlg: 0, loras: [{ name: 'A-style', w: 0.7 }] },
    })
    expect(next.cfx?.presets?.[1]).toEqual(raw.cfx.presets[1])
    expect(next.params).toEqual({ ...canvas, legacy: [], steps: 8, cfg: 0 })
    expect(next.charLora).toEqual(raw.charLora)
    expect(next.comfy).toMatchObject({ ...connection, sel: 'unet:b', loras: [{ name: 'B-style', w: 0, c: 0 }] })
    expect(next.comfy?.directSlg).toBeUndefined()
    expect(next.fixed).toEqual(raw.cfx.presets[1].fixed)
    expect(commitDrawingPresetTransaction(raw, 'absent')).toBeNull()
  })

  it('drains both config timers in one write without a stale second snapshot', () => {
    vi.useFakeTimers()
    const { storage, repo } = setup()
    repo.saveCfg({ theme: 'dark' })
    repo.saveCfx({ fixed: { pos: 'first' } })
    repo.saveCfx({ params: { steps: 24 } })
    expect(repo.switchDrawingPreset('B', { fixed: { pos: 'last' } })).toBe(true)
    vi.runAllTimers()
    const saved = repo.read('wb_cfg')!
    expect(storage.writes).toEqual(['wb_cfg'])
    expect(saved.theme).toBe('dark')
    expect(saved.cfx?.presets?.[0]).toMatchObject({ fixed: { pos: 'last' }, params: { steps: 24 } })
    expect(saved.comfy?.loras).toEqual([{ name: 'B-style', w: 0, c: 0 }])
  })

  it('applies interleaved edits in order and retains fields absent from the live copy', () => {
    vi.useFakeTimers()
    const { repo, storage } = setup()
    storage.data.set('wb_cfg', JSON.stringify({ cfx: { current: 'A', presets: [
      { name: 'A', fixed: { pos: 'start', neg: 'preserve' }, params: { cfg: 0, steps: 20 } },
      { name: 'B' },
    ] } }))
    repo.saveCfx({ fixed: { pos: 'older' } })
    repo.saveCfg({ fixed: { pos: 'latest' } })
    repo.saveCfx({ params: { steps: 14 } })
    expect(repo.switchDrawingPreset('B')).toBe(true)
    expect(repo.read('wb_cfg')?.cfx?.presets?.[0]).toMatchObject({
      fixed: { pos: 'latest', neg: 'preserve' }, params: { steps: 14, cfg: 0 },
    })
    expect(storage.writes).toEqual(['wb_cfg'])
  })

  it('does not replay superseded fields when the slower saver fires later', () => {
    vi.useFakeTimers()
    const { repo } = setup()
    repo.saveCfx({ fixed: { pos: 'older', neg: 'retain' } })
    repo.saveCfg({ fixed: { pos: 'latest' } })
    vi.advanceTimersByTime(250)
    expect(repo.read('wb_cfg')?.fixed).toMatchObject({ pos: 'latest', neg: '' })
    vi.advanceTimersByTime(200)
    const stored = repo.read('wb_cfg')
    expect(stored?.fixed).toMatchObject({ pos: 'latest', neg: 'retain' })
    expect(stored?.cfx?.presets?.[0].fixed).toMatchObject({ pos: 'latest', neg: 'retain' })
  })

  it('honors all debounce delays, coalescing, flush and cancellation', () => {
    vi.useFakeTimers()
    const { storage, repo } = setup()
    repo.saveWork({ pos: [], neg: [], texts: [], caption: 'draft', reply: '' })
    repo.saveComic(cmNormData({ id: 'issue' }))
    repo.saveCfg({ theme: 'light' })
    repo.saveCfg({ theme: 'dark' })
    repo.saveCfx({ fixed: { pos: 'edit' } })
    repo.reqHisSave([])
    repo.logSave([])
    vi.advanceTimersByTime(249)
    expect(storage.writes).toEqual([])
    for (const [index, key] of ['wb_cfg', 'wb_reqhis', 'wb_comic', 'wb_log', 'wb_work', 'wb_cfg'].entries()) {
      if (index === 0) vi.advanceTimersByTime(1)
      if (index >= 2) {
        vi.advanceTimersByTime(49)
        expect(storage.writes).toHaveLength(index)
        vi.advanceTimersByTime(1)
      }
      expect(storage.writes[index]).toBe(key)
    }
    expect(repo.read('wb_cfg')?.theme).toBe('dark')
    expect(repo.read('wb_cfg')?.cfx?.presets?.[0].fixed?.pos).toBe('edit')
    repo.logSave([])
    repo.logSave.cancel()
    repo.reqHisSave([])
    expect(repo.reqHisSave.flush()).toBe(true)
    vi.runAllTimers()
    expect(storage.writes).toHaveLength(7)
    expect(storage.writes[6]).toBe('wb_reqhis')
  })

  it('returns false on quota failure, leaves data intact and allows retry', () => {
    vi.useFakeTimers()
    const { storage, repo, bytes, failures } = setup()
    const input = { fixed: { pos: 'pending' } }
    repo.saveCfx(input)
    storage.full = true
    expect(repo.switchDrawingPreset('B')).toBe(false)
    expect(repo.saveCfx.flush()).toBe(false)
    expect(repo.write('wb_log', [])).toBe(false)
    expect(failures).toEqual(['wb_cfg', 'wb_cfg', 'wb_log'])
    expect(input).toEqual({ fixed: { pos: 'pending' } })
    expect(storage.getItem('wb_cfg')).toBe(bytes)
    storage.full = false
    expect(repo.switchDrawingPreset('B')).toBe(true)
    expect(repo.read('wb_cfg')?.cfx?.presets?.[0].fixed?.pos).toBe('pending')
  })
})
