import { create } from 'zustand'
import {
  createLegacyRepository, type DrawingPatch, type LegacyRepository, type RawConfig, type StorageLike,
} from '@/adapters/storage/legacyRepository'
import type { CharacterLora, WorkbenchConfig } from '@/core/types/config'

// Match classic DEF. Presets belong to the user and stay absent until explicitly created.
const defaults: WorkbenchConfig = {
  ai: {
    kind: 'openai', base: 'https://api.deepseek.com', model: 'deepseek-chat', key: '', vision: '',
    project: '', auth: 'key', saJson: '', presets: null, current: '', stream: false,
    anti: { on: false, repair: true, resume: true, hint: true }, mix: { mode: 'off' },
    fill: { sysOn: false, usrOn: false, sysText: '', usrText: '', sysChars: 24000, usrChars: 7514 },
    think: { level: 'auto' }, meow: null, genesis: null,
  },
  eng: { presets: null, current: '' },
  ctx: { text: '', head: false, tail: true, user: true, replace: false, on: true, presets: null, current: '' },
  comfy: {
    mode: 'local', localBase: 'http://127.0.0.1:8188', cloudBase: '', base: 'http://127.0.0.1:8188',
    sel: '', clip: '', clipType: 'qwen_image', vae: '', sampler: 'euler_ancestral', scheduler: 'normal',
    workflow: '', loras: [], arch: '', accel: true,
  },
  cfx: { presets: null, current: '' },
  params: { size: '720x1280', w: 720, h: 1280, rw: 9, rh: 16, rbase: 80, steps: 28, cfg: 7, batch: 1 },
  fixed: {
    pos: '', posAt: 'pre', negOn: true,
    neg: 'lowres, worst quality, low quality, bad anatomy, bad hands, extra digits, watermark, signature, jpeg artifacts',
  },
  save: { on: true, dir: '~/Pictures/AI绘图', sub: true },
  charLock: '', charLockH: 0, charLora: { name: '', w: 1, off: false },
  charMode: 'lock', charFill: 'full', charFilter: true, midSplit: 0.5,
  moss: { lang: 'zh', style: '动漫风格，柔和光线', neg: '' },
  nsfw: true, theme: 'light', style: '', seedLock: false, seed: 0,
}

interface SaveOptions { immediate?: boolean }

interface ConfigState {
  rawCfg: RawConfig | null
  resolved: WorkbenchConfig
  hydrate(): void
  updateConfig(patch: RawConfig, opts?: SaveOptions): boolean
  updateDrawing(patch: DrawingPatch, opts?: SaveOptions): boolean
  switchDrawingPreset(name: string, pendingPatch?: DrawingPatch): boolean
  setCharLora(lora: CharacterLora): void
  setTheme(theme: WorkbenchConfig['theme']): void
  flush(): boolean
  cancel(): void
}

export function createConfigStore(source: StorageLike | LegacyRepository = window.localStorage) {
  const repo = 'saveCfg' in source ? source : createLegacyRepository(source)
  const store = create<ConfigState>((set, get) => {
    function hydrate() {
      const rawCfg = repo.read('wb_cfg')
      set({ rawCfg, resolved: repo.configView(defaults, rawCfg) })
    }

    function preview() {
      set({ resolved: repo.configView(defaults, get().rawCfg) })
    }

    return {
      rawCfg: null,
      resolved: structuredClone(defaults),
      hydrate,
      updateConfig(patch, opts) {
        repo.saveCfg(structuredClone(patch))
        preview()
        return !opts?.immediate || repo.saveCfg.flush()
      },
      updateDrawing(patch, opts) {
        repo.saveCfx(structuredClone(patch))
        preview()
        return !opts?.immediate || repo.saveCfx.flush()
      },
      switchDrawingPreset: repo.switchDrawingPreset,
      setCharLora: charLora => { get().updateConfig({ charLora }) },
      setTheme: theme => { get().updateConfig({ theme }) },
      flush() {
        const cfg = repo.saveCfg.flush()
        const drawing = repo.saveCfx.flush()
        return cfg && drawing
      },
      cancel() {
        repo.saveCfg.cancel()
        repo.saveCfx.cancel()
        hydrate()
      },
    }
  })
  // A timer may commit only one of two queues. Keep rawCfg exact and the other edits visible.
  const unsubscribe = repo.onConfigCommit(store.getState().hydrate)
  return Object.assign(store, { unsubscribe })
}
