import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { bootPage, disposePage, page } from '../legacyPage'

type Layer = { name: string; w: number; c?: number; off?: boolean }
type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>
const turbo = '8step_turbo_lora_base_v1b.safetensors'
const moved = 'moss加速\\' + turbo
const old = 'moss画风\\' + turbo
const extra = 'moss加速\\new.safetensors'
const style = 'moss画风\\moss-masterpieces-moss-timestep.safetensors'
const layers = [
  { name: style, w: 0.3 }, { name: old, w: 0.8, c: 0 },
  { name: 'ink', w: 0.6 }, { name: extra, w: 1, off: true },
]
const comfy = { arch: 'mossSft', loras: layers }
const other = { name: 'B', comfy: { loras: [{ name: extra, w: 0.4 }] } }
const raw = JSON.stringify({ comfy, cfx: { current: 'A', presets: [{ name: 'A', comfy }, other] } })
let wb: {
  cfg: { comfy: { loras: Layer[] } }
  comfy: { loras: string[] }
  enumCache: Map<string, object>
  cfxApply(name: string, quiet: boolean): void
  loraCands(q: string): string[]
  renderLoraList(): void
  flushSave(): void
  defWorkflow(pos: string, neg: string, seed: number, count: number): Graph
  preflightWorkflow(graph: Graph): Promise<{issues: unknown[]}>
}
const el = (selector: string) => document.querySelector<HTMLInputElement>(selector)!
beforeAll(() => {
  page.localStorage.setItem('wb_cfg', raw)
  bootPage()
  wb = Reflect.get(page, 'WB')
  wb.comfy.loras = [moved, style, extra, 'ink']
  wb.renderLoraList()
})
afterAll(disposePage)

it('splits the picker and rows without migrating paths or changing the load order', () => {
  expect(wb.loraCands('')).toEqual([style, 'ink'])
  expect(el('#accelList select').value).toBe(moved)
  expect(document.querySelectorAll('#accelList .off')).toHaveLength(1)
  expect(document.querySelectorAll('#loraList .lora-row')).toHaveLength(2)
  const wf = wb.defWorkflow('test', '', 1, 1)
  const nodes = Object.values(wf).filter(n => n.class_type === 'LoraLoader')
  expect(nodes.map(n => n.inputs.lora_name)).toEqual([style, moved, 'ink'])
  expect(nodes[1].inputs).toMatchObject({ strength_model: 0.8, strength_clip: 0 })
  wb.flushSave()
  expect(wb.cfg.comfy.loras).toEqual(layers)
  expect(page.localStorage.getItem('wb_cfg')).toBe(raw)
})

it('resolves custom workflow and replay paths against the server catalog in either direction', async () => {
  for (const [from, to] of [[old, moved], [moved, old.replaceAll('\\', '/')]]) {
    wb.enumCache.set('LoraLoader', { lora_name: [to] })
    wb.enumCache.set('LoraLoaderModelOnly', { lora_name: [to] })
    wb.enumCache.set('LoraStack', {})
    const graph = {
      a: { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: from } },
      b: { class_type: 'LoraStack', inputs: { lora_str: JSON.stringify([{ lora: from, weight: 0 }]) } },
    }
    expect((await wb.preflightWorkflow(graph)).issues).toEqual([])
    expect(graph.a.inputs.lora_name).toBe(to)
    expect(JSON.parse(graph.b.inputs.lora_str)).toEqual([{ lora: to, weight: 0 }])
  }
})

it('uses the matching step family for archived accelerators only when the original is absent', async () => {
  const dmd = 'moss加速\\8-steps-dmd2-lora.safetensors'
  const sft = 'moss加速\\moss_image_sft_4step_v2.0.safetensors'
  const archived = [
    ['moss画风\\lodestones-8-steps-dmd2-lora.safetensors', dmd],
    ['moss加速/MOSS-Image-SFT-8steps-DMD_latest.safetensors', dmd],
    ['Workflow-54\\moss_image_sft_4_steps_lora_v2_600_avg_rank_72_bf16.safetensors', sft],
    ['moss画风\\moss_sft_4step_chk60000_rank_64_lora_comfyui.safetensors', sft],
  ]
  for (const [from, to] of archived) {
    const original = 'original/' + from.split(/[\\/]/).pop()
    for (const files of [[moved, dmd, sft], [to, original], [moved]]) {
      wb.enumCache.set('LoraLoader', { lora_name: files })
      const graph = { n: { class_type: 'LoraLoader', inputs: { lora_name: from, strength_model: 0.7, strength_clip: 0 } } }
      const { issues } = await wb.preflightWorkflow(graph)
      expect(issues).toHaveLength(files.includes(to) ? 0 : 1)
      expect(graph.n.inputs).toEqual({
        lora_name: files.includes(original) ? original : files.includes(to) ? to : from,
        strength_model: 0.7, strength_clip: 0,
      })
    }
  }
})

it('keeps ordinary edits, batch actions and accelerator changes isolated by preset', () => {
  el('#loraList [data-act="down"]').click()
  expect(wb.cfg.comfy.loras).toEqual([layers[2], layers[1], layers[0], layers[3]])
  el('#loraList [data-act="wp"]').click()
  expect(wb.cfg.comfy.loras[0].w).toBe(0.65)
  el('[data-loraall="on"]').click()
  el('[data-loraall="off"]').click()
  vi.spyOn(page, 'confirm').mockReturnValue(true)
  el('[data-loraall="clear"]').click()
  expect(wb.cfg.comfy.loras).toEqual([layers[1], layers[3]])
  el('#accelList [data-weight="w"] [data-delta="0.05"]').click()
  wb.cfxApply('B', true)
  expect(wb.cfg.comfy.loras).toEqual(other.comfy.loras)
  wb.cfxApply('A', true)
  expect(wb.cfg.comfy.loras).toEqual([{ ...layers[1], w: 0.85 }, layers[3]])
})
