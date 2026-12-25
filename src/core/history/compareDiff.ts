import type { Lora, SecondPass } from '../types/config'

export interface CompareMeta {
  base?: string
  model?: string
  w?: number
  h?: number
  seed?: number | string
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  sampleStage?: string | number
  pass2?: Partial<SecondPass>
  loras?: readonly Lora[]
  pos?: string
  neg?: string
  prompt?: string
  label?: string
}

const labels = {
  model: '底模', size: '尺寸', seed: '种子', steps: '步数', cfg: 'CFG',
  sampler: '采样器', scheduler: '调度器', sampleStage: '采样阶段',
}

export function stageName(stage: CompareMeta['sampleStage']) {
  switch (String(stage)) {
    case '1': case '一采': return '一采'
    case '2': case '二采': return '二采'
    case 'direct': case '直出': return '直出'
    default: return ''
  }
}

function parameters(meta: CompareMeta) {
  const stage = stageName(meta.sampleStage)
  const second = stage === '二采' ? meta.pass2 : undefined
  const text = (v: unknown) => String(v ?? '').trim() || '—'
  return {
    model: text(second?.sel || meta.base || meta.model).replace(/\\/g, '/'),
    size: meta.w && meta.h ? meta.w + ' × ' + meta.h : '—',
    seed: text(second?.seed === '' ? meta.seed : second?.seed ?? meta.seed),
    steps: text(second?.steps ?? meta.steps),
    cfg: text(second?.cfg ?? meta.cfg),
    sampler: text(second?.sampler || meta.sampler),
    scheduler: text(second?.scheduler || meta.scheduler),
    sampleStage: stage || '—',
  }
}

type Weights = Pick<Lora, 'w' | 'c' | 'off'>
export interface LoraDiff {
  name: string
  displayName: string
  a: Weights | null
  b: Weights | null
  status: 'same' | 'changed' | 'onlyA' | 'onlyB'
}

function stack(loras: CompareMeta['loras']) {
  return (loras ?? []).filter(l => l?.name?.trim()).map(l => {
    const name = l.name.trim().replace(/\\/g, '/')
    const displayName = name.split('/').pop()!
    const weights: Weights = { w: Number(l.w ?? 1) }
    if (l.c != null) weights.c = Number(l.c)
    if (l.off) weights.off = true
    return { name, displayName, path: name.toLowerCase(), base: displayName.toLowerCase(), weights }
  })
}

function compareLoras(left: CompareMeta['loras'], right: CompareMeta['loras']) {
  const a = stack(left), b = stack(right)
  const remaining = new Set(b)
  // Match full paths first. Only fall back to a basename when it is unambiguous.
  const pairs = a.map(row => {
    const match = b.find(other => remaining.has(other) && row.path === other.path)
    if (match) remaining.delete(match)
    return { row, match }
  })
  const result: LoraDiff[] = []
  function add(row: ReturnType<typeof stack>[number], a: Weights | null, b: Weights | null) {
    // In the workbench an unset CLIP weight follows the model weight.
    const status = !a ? 'onlyB' : !b ? 'onlyA'
      : a.w !== b.w || (a.c ?? a.w) !== (b.c ?? b.w) || !!a.off !== !!b.off ? 'changed' : 'same'
    result.push({ name: row.name, displayName: row.displayName, a, b, status })
  }
  for (const { row, match } of pairs) {
    let other = match
    if (!other && a.filter(l => l.base === row.base).length === 1) {
      const candidates = b.filter(l => l.base === row.base)
      if (candidates.length === 1 && remaining.delete(candidates[0])) other = candidates[0]
    }
    add(row, row.weights, other?.weights ?? null)
  }
  for (const row of remaining) add(row, null, row.weights)
  const active = (row: LoraDiff) => Number([row.a, row.b].some(l => l && !l.off))
  return result.sort((x, y) => active(y) - active(x))
}

export function computeCompareDiff(metaA?: CompareMeta | null, metaB?: CompareMeta | null) {
  const left = metaA ?? {}, right = metaB ?? {}
  const a = parameters(left), b = parameters(right)
  const posA = left.pos ?? left.prompt ?? '', posB = right.pos ?? right.prompt ?? ''
  const negA = left.neg ?? '', negB = right.neg ?? ''
  return {
    paramDiffs: (Object.keys(labels) as (keyof typeof labels)[]).map(key => ({
      key, label: labels[key], a: a[key], b: b[key], changed: a[key] !== b[key],
    })),
    loraDiffs: compareLoras(left.loras, right.loras),
    promptDiff: {
      same: posA === posB && negA === negB,
      aLen: posA.length + negA.length, bLen: posB.length + negB.length,
    },
  }
}
