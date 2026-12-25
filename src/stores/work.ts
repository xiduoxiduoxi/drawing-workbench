import { create } from 'zustand'
import type { LegacyRepository } from '@/adapters/storage/legacyRepository'
import { mergeFollowIntoReq } from '@/core/prompts/compose'
import type { WorkState } from '@/core/types/storage'

type Draft = Required<Pick<WorkState,
  'pos' | 'neg' | 'texts' | 'caption' | 'reply' | 'req' | 'follow' | 'override' | 'handEdited' | 'mode'
>>

interface WorkStore extends Draft {
  prevShot: string
  reqLinked: boolean
  lastPromptOk: boolean
  hydrate(): void
  setCaption(caption: string): void
  setNeg(neg: string[]): void
  setPos(pos: string[]): void
  setTexts(texts: Draft['texts']): void
  setOverride(override: string): void
  setMode(mode: Draft['mode']): void
  setReq(req: string): void
  setFollow(follow: string): void
  applyFollowMerge(follow?: string, expectedReq?: string): boolean
}

function readDraft(raw: WorkState | null): Draft {
  const text = (v: unknown) => typeof v === 'string' ? v : ''
  return {
    pos: Array.isArray(raw?.pos) ? raw.pos : [],
    neg: Array.isArray(raw?.neg) ? raw.neg : [],
    texts: Array.isArray(raw?.texts) ? raw.texts : [],
    caption: text(raw?.caption), reply: text(raw?.reply), override: text(raw?.override),
    handEdited: raw?.handEdited === true, mode: raw?.mode === 'ai' ? 'ai' : 'shot',
    req: text(raw?.req), follow: text(raw?.follow),
  }
}

export function createWorkStore(repo: LegacyRepository) {
  return create<WorkStore>((set, get) => {
    const session = { prevShot: '', reqLinked: false, lastPromptOk: false }
    let raw: WorkState | null = null
    function edit(patch: Partial<Draft>) {
      set(patch)
      const { pos, neg, texts, caption, reply, req, follow, override, handEdited, mode } = get()
      repo.saveWork({ ...raw, pos, neg, texts, caption, reply, req, follow, override, handEdited, mode })
    }

    return {
      ...readDraft(null), ...session,
      hydrate() {
        raw = repo.read('wb_work')
        set({ ...readDraft(raw), ...session })
      },
      setCaption: caption => edit({ caption, override: '', handEdited: false }),
      setNeg: neg => edit({ neg }),
      setPos: pos => edit({ pos, override: '', handEdited: false }),
      setTexts: texts => edit({ texts, override: '', handEdited: false }),
      setOverride: override => edit({ override, handEdited: !!override }),
      setMode: mode => edit({ mode }),
      setReq: req => edit({ req }),
      setFollow: follow => edit({ follow }),
      applyFollowMerge(follow = get().follow, expectedReq = get().req) {
        const { req } = get()
        if (!follow.trim() || req.trim() !== expectedReq.trim()) return false
        const next = mergeFollowIntoReq(req, follow)
        if (next === req) return false
        edit({ req: next, follow: get().follow === follow ? '' : get().follow })
        return true
      },
    }
  })
}
