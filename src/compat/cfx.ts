import type { Lora } from '@/core/types/config'

export type StackRow = Readonly<Pick<Lora, 'name' | 'w' | 'c' | 'off'> & { id: number; index: number }>
interface StackSnapshot {
  preset: string
  rows: readonly StackRow[]
  flash: number
  sequence: number
}

export interface CfxSync {
  getSnapshot(): StackSnapshot
  subscribe(listener: () => void): () => void
  update(stack: Lora[], preset: string, flash: number): void
  weight(row: StackRow, key: 'w' | 'c', value: number): void
  toggleClip(row: StackRow): void
  toggle(row: StackRow): void
  remove(row: StackRow): void
  move(row: StackRow, to: number): void
}

declare global {
  interface Window {
    __WB_CFX_SYNC__?: CfxSync
    wbSetLoraOwner?(owner?: CfxSync): void
    wbEditLoras(edit: (stack: Lora[]) => boolean): void
    loraW0(value: number): number
  }
}

export function createCfxSync(host: Pick<Window, 'wbEditLoras' | 'loraW0'>): CfxSync {
  const listeners = new Set<() => void>()
  const ids = new WeakMap<Lora, number>()
  let nextId = 0
  let state: StackSnapshot = { preset: '', rows: [], flash: -1, sequence: 0 }

  // The live stack belongs to the classic preset. A stale gesture must never
  // edit a different entry at the same index after an import or preset switch.
  function edit(row: StackRow, apply: (entry: Lora, stack: Lora[]) => boolean) {
    host.wbEditLoras(stack => {
      const entry = stack?.[row.index]
      return !!entry && ids.get(entry) === row.id && apply(entry, stack)
    })
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    update(stack, preset, flash) {
      const rows = stack.map((entry, index) => {
        const id = ids.get(entry) ?? ++nextId
        ids.set(entry, id)
        const { name, w, c, off } = entry
        return { id, index, name, w: host.loraW0(w), c: c == null ? undefined : host.loraW0(c), off }
      })
      state = { rows, preset, flash, sequence: state.sequence + Number(flash >= 0) }
      listeners.forEach(listener => listener())
    },
    weight(row, key, value) {
      if (!Number.isFinite(value)) return
      edit(row, entry => {
        const next = host.loraW0(value)
        if (entry[key] === next) return false
        entry[key] = next
        return true
      })
    },
    toggleClip(row) {
      edit(row, entry => {
        if (entry.c == null) entry.c = host.loraW0(entry.w)
        else delete entry.c
        return true
      })
    },
    toggle(row) {
      edit(row, entry => {
        entry.off = !entry.off
        return true
      })
    },
    remove(row) {
      edit(row, (_, stack) => {
        stack.splice(row.index, 1)
        return true
      })
    },
    move(row, to) {
      edit(row, (_, stack) => {
        if (to < 0 || to >= stack.length || row.index === to) return false
        stack.splice(to, 0, stack.splice(row.index, 1)[0])
        return true
      })
    },
  }
}
