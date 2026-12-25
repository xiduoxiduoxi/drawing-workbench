import { create } from 'zustand'

export type AiOwner = 'main' | 'rev' | 'comic_helper' | 'comic_pipe' | 'layout'
export type GenOwner = 'main' | 'comic'

interface JobsState {
  aiBusy: boolean
  aiOwner: AiOwner | null
  aiJobId: number
  genBusy: boolean
  genOwner: GenOwner | null
  genToken: number
  curPid: string | null
  shotBatchId: number
  startAiJob(owner: AiOwner): { jobId: number; signal: AbortSignal } | null
  stopAiJob(owner?: AiOwner): boolean
  finishAiJob(jobId: number): boolean
  startGenJob(owner: GenOwner): { token: number; signal: AbortSignal } | null
  setCurPid(pid: string | null, token?: number): void
  nextShotBatch(): number
  stopGenJob(owner?: GenOwner): boolean
  finishGenJob(token: number): boolean
  isAnyBusy(): boolean
}

export function createJobsStore() {
  // Abort requests cancellation. Only the matching finally block releases its slot.
  const controllers = new Map<'ai' | 'gen', AbortController>()
  return create<JobsState>((set, get) => ({
    aiBusy: false, aiOwner: null, aiJobId: 0,
    genBusy: false, genOwner: null, genToken: 0, curPid: null, shotBatchId: 0,
    startAiJob(owner) {
      if (get().aiBusy) return null
      const jobId = get().aiJobId + 1
      const controller = new AbortController()
      controllers.set('ai', controller)
      set({ aiBusy: true, aiOwner: owner, aiJobId: jobId })
      return { jobId, signal: controller.signal }
    },
    stopAiJob(owner) {
      const { aiBusy, aiOwner } = get()
      if (!aiBusy || (owner !== undefined && aiOwner !== owner)) return false
      controllers.get('ai')?.abort()
      return true
    },
    finishAiJob(jobId) {
      if (!get().aiBusy || get().aiJobId !== jobId) return false
      controllers.delete('ai')
      set({ aiBusy: false, aiOwner: null })
      return true
    },
    startGenJob(owner) {
      if (get().genBusy) return null
      const token = get().genToken + 1
      const controller = new AbortController()
      controllers.set('gen', controller)
      set({ genBusy: true, genOwner: owner, genToken: token, curPid: null })
      return { token, signal: controller.signal }
    },
    setCurPid(pid, token = get().genToken) {
      if (get().genBusy && token === get().genToken) set({ curPid: pid })
    },
    nextShotBatch() {
      const shotBatchId = get().shotBatchId + 1
      set({ shotBatchId })
      return shotBatchId
    },
    stopGenJob(owner) {
      const { genBusy, genOwner } = get()
      if (!genBusy || (owner !== undefined && genOwner !== owner)) return false
      controllers.get('gen')?.abort()
      return true
    },
    finishGenJob(token) {
      if (!get().genBusy || get().genToken !== token) return false
      controllers.delete('gen')
      set({ genBusy: false, genOwner: null, curPid: null })
      return true
    },
    isAnyBusy: () => get().aiBusy || get().genBusy,
  }))
}
