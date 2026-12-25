import { act } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { readGlobals, type CatalogGlobals, type Tag } from '@/adapters/catalogs/readGlobals'
import type { WorkbenchConfig } from '@/core/types/config'
import type { StorageKey, WorkbenchStorage } from '@/core/types/storage'

describe('classic catalogs', () => {
  it('reads the generated scripts without expanding the dictionaries or requiring local_fill', () => {
    const source: CatalogGlobals = {}
    for (const name of ['tags', 'templates', 'presets', 'characters', 'mosslib', 'positions', 'filltext']) {
      runInNewContext(readFileSync('data/' + name + '.js', 'utf8'), { window: source })
    }
    const catalogs = readGlobals(source)
    for (const list of [catalogs.cats, catalogs.tags, catalogs.templates, catalogs.presets]) {
      expect(list.length).toBeGreaterThan(0)
    }
    expect(catalogs.characters).toBe(source.WB_CHARACTERS)
    expect(catalogs.mosslib?.order.length).toBeGreaterThan(0)
    expect(catalogs.positions?.n).toBeGreaterThan(0)
    expect(catalogs.fill?.system.length).toBeGreaterThan(0)
    expect(catalogs.fill?.user.length).toBeGreaterThan(0)
    expect(catalogs.localFill).toBeUndefined()
    expectTypeOf(catalogs.tags).toEqualTypeOf<readonly Tag[]>()
  })

  it('handles missing, malformed and late globals', () => {
    const empty = readGlobals({})
    const invalid = { WB_TAGS: [null], WB_CATS: {}, WB_CHARACTERS: 'bad', WB_MOSSLIB: {},
      WB_POSITIONS: [], FILL_LIB: { system: 0 }, WB_LOCAL_FILL: false }
    expect(readGlobals(invalid as unknown as CatalogGlobals)).toEqual(empty)
    try {
      vi.stubGlobal('FILL_LIB', { system: 'system', user: 'user' })
      vi.stubGlobal('WB_LOCAL_FILL', 'local')
      expect(readGlobals()).toMatchObject({ fill: { user: 'user' }, localFill: 'local' })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

it('keeps the nine storage keys distinct from unknown config fields', () => {
  expectTypeOf<StorageKey>().toEqualTypeOf<
    'wb_cfg' | 'wb_work' | 'wb_comic' | 'wb_comic_rec' | 'wb_hist_mode' |
    'wb_hist_thumb' | 'wb_reqhis' | 'wb_log' | 'wb_migrated'
  >()
  expectTypeOf<WorkbenchStorage['wb_cfg']>().toEqualTypeOf<WorkbenchConfig>()
  expectTypeOf<WorkbenchConfig['legacy']>().toBeUnknown()
  expectTypeOf<WorkbenchConfig['comfy']['loras'][number]['w']>().toBeNumber()
})

it('mounts the read-only modern entry without rendering controls or writing storage', async () => {
  const root = document.createElement('div')
  root.id = 'wb-react-root'
  document.body.append(root)
  const storage = vi.spyOn(Storage.prototype, 'setItem')
  try {
    await act(async () => {
      await import('@/main')
    })
    expect(window.__WB_MODERN_BOOT__).toEqual({ phase: '1B', ready: true })
    expect(root.childNodes).toHaveLength(0)
    expect(storage).not.toHaveBeenCalled()
  } finally {
    root.remove()
    window.__WB_MODERN__?.dispose()
  }
})
