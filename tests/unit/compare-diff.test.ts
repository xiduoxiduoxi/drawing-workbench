// @vitest-environment node
import { expect, it } from 'vitest'
import { computeCompareDiff } from '@/core/history/compareDiff'

const base = {
  base: 'unet:one', w: 832, h: 1216, seed: 0, steps: 20, cfg: 1.5,
  sampler: 'euler', scheduler: 'normal', sampleStage: 'direct', pos: 'abc', neg: 'd',
}

it('compares normalized values without hiding zero or changing the originals', () => {
  const diff = computeCompareDiff(Object.freeze(base), { ...base, seed: '0', sampleStage: '直出' })
  expect(diff.paramDiffs).toHaveLength(8)
  expect(diff.paramDiffs.every(row => !row.changed)).toBe(true)
  expect(diff.paramDiffs.find(row => row.key === 'seed')?.a).toBe('0')
  expect(diff.promptDiff).toEqual({ same: true, aLen: 4, bLen: 4 })
  expect(computeCompareDiff(null, undefined).loraDiffs).toEqual([])
})

it('highlights model, dimensions, sampling parameters and positive or negative prompt changes', () => {
  const diff = computeCompareDiff(base, {
    ...base, base: 'ckpt:two', h: 1024, seed: 10, steps: 12, cfg: 0,
    sampler: 'heun', scheduler: 'simple', sampleStage: 1, neg: 'e',
  })
  expect(diff.paramDiffs.filter(row => row.changed).map(row => [row.key, row.b])).toEqual([
    ['model', 'ckpt:two'], ['size', '832 × 1024'], ['seed', '10'], ['steps', '12'],
    ['cfg', '0'], ['sampler', 'heun'], ['scheduler', 'simple'], ['sampleStage', '一采'],
  ])
  expect(diff.promptDiff.same).toBe(false)
  expect(computeCompareDiff({ pos: 'abc' }, { pos: 'z' }).promptDiff).toEqual({ same: false, aLen: 3, bLen: 1 })
})

it('compares the selected output stage and honors inherited second-pass values', () => {
  const meta = { ...base, pass2: { steps: 11, seed: 0, sampler: '', cfg: 2 } }
  const { paramDiffs } = computeCompareDiff({ ...meta, sampleStage: 1, seed: 42 }, { ...meta, sampleStage: 2 })
  expect(paramDiffs.filter(row => row.changed).map(row => row.b)).toEqual(['0', '11', '2', '二采'])
})

it('aligns reordered Windows and POSIX paths and distinguishes CLIP, weight, disabled and one-sided entries', () => {
  const { loraDiffs } = computeCompareDiff({ loras: [
    { name: 'disabled', w: 1, off: true }, { name: 'Art\\Sky.safetensors', w: 0.5 },
    { name: 'onlyA', w: 0 }, { name: 'dir\\model', w: 1 },
    { name: 'clip', w: 0.8, c: 0 }, { name: 'toggle', w: 1, off: 1 },
  ] }, { loras: [
    { name: 'onlyB', w: 1 }, { name: 'model', w: 0.2 }, { name: 'toggle', w: 1 },
    { name: 'art/sky.SAFETENSORS', w: 0.5, c: 0.5 }, { name: 'clip', w: 0.8, c: 0.4 },
  ] })
  expect(loraDiffs.map(row => [row.displayName, row.status])).toEqual([
    ['Sky.safetensors', 'same'], ['onlyA', 'onlyA'], ['model', 'changed'],
    ['clip', 'changed'], ['toggle', 'changed'], ['onlyB', 'onlyB'], ['disabled', 'onlyA'],
  ])
  expect(loraDiffs[1]).toMatchObject({ a: { w: 0 }, b: null })
  expect(loraDiffs[3].a?.c).toBe(0)
  expect(loraDiffs[5].a).toBeNull()
})

it('keeps same-named files from separate directories and repeated stack entries distinct', () => {
  const loras = [{ name: 'a/x', w: 1 }, { name: 'b/x', w: 2 }, { name: 'a/x', w: 3 }]
  const { loraDiffs } = computeCompareDiff({ loras }, { loras: [loras[1], loras[0]] })
  expect(loraDiffs.map(row => row.status)).toEqual(['same', 'same', 'onlyA'])
})
