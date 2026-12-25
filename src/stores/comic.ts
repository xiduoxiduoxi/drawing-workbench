import { create } from 'zustand'
import type { LegacyRepository } from '@/adapters/storage/legacyRepository'
import { CM_MAX_RECS, cmNormData, cmSlimData } from '@/core/comic/document'
import type { ComicRecord, ComicState } from '@/core/types/storage'

type Step = 1 | 2 | 3 | 4 | 5 | 6

interface ComicStore {
  doc: ComicState
  records: ComicRecord[]
  step: Step
  pipeBusy: boolean
  helperBusy: boolean
  imgDraining: boolean
  hydrate(): void
  setStep(step: Step): void
  setDoc(doc: ComicState): void
  save(): void
}

function resumeStep({ panels }: ComicState): Step {
  if (!panels.length) return 1
  if (panels.some(p => p.imgs.length)) return 4
  return panels.some(p => p.prompt.trim()) ? 3 : 2
}

function storyTitle(doc: ComicState) {
  if (doc.name.trim()) return doc.name.trim()
  const first = (doc.outline.trim() || doc.brief.trim()).split(/\r?\n/)[0]
  const panel = doc.panels.find(p => p.title || p.stage)
  return (first.replace(/^【[^】]{1,24}】\s*/, '') || first ||
    doc.chars.map(c => c.name.trim()).filter(Boolean).join(' · ') ||
    panel?.title || panel?.stage || '未命名连图').slice(0, 28)
}

export function createComicStore(repo: LegacyRepository, defaults?: Partial<Pick<ComicState, 'rw' | 'rh' | 'rbase'>>) {
  function readRecords() {
    const rows = repo.read('wb_comic_rec')
    return Array.isArray(rows) ? rows
      .filter(r => r?.id && r.data && typeof r.data === 'object')
      .sort((a, b) => b.savedAt - a.savedAt)
      .slice(0, CM_MAX_RECS) : []
  }

  return create<ComicStore>((set, get) => ({
    doc: cmNormData(null, defaults), records: [], step: 1,
    pipeBusy: false, helperBusy: false, imgDraining: false,
    hydrate() {
      const doc = cmNormData(repo.read('wb_comic'), defaults)
      const records = readRecords().map(r => ({ ...r, data: cmNormData(r.data, defaults) }))
      set({ doc, records, step: resumeStep(doc) })
    },
    setStep: step => set({ step }),
    setDoc: doc => set({ doc, step: resumeStep(doc) }),
    save() {
      const data = cmSlimData(get().doc)
      repo.saveComic(data)
      if (!(data.name.trim() || data.brief.trim() || data.outline.trim() ||
          data.chars.length || data.panels.length || data.book?.pages.length)) return
      const entry: ComicRecord = {
        id: data.id, title: storyTitle(data), savedAt: Date.now(), data,
        panelCount: data.panels.length, imgCount: data.panels.filter(p => p.imgs.length).length,
        w: Math.round(data.rw * data.rbase), h: Math.round(data.rh * data.rbase),
      }
      // Do not re-encode unrelated archived stories from their normalized display copies.
      const rows = [entry, ...readRecords().filter(r => r.id !== data.id)].slice(0, CM_MAX_RECS)
      if (repo.write('wb_comic_rec', rows)) {
        set({ records: rows.map(r => ({ ...r, data: cmNormData(r.data, defaults) })) })
      }
    },
  }))
}
