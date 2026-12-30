// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  cfxInjectCharLora, cfxIsUpscaleSampler, cfxLoraMerge, cfxMossSftGraph, cfxPass2Active,
  cfxPass2Config, cfxWfLoras, comfyB64Url, comfyIsLocal, comfyIsRemote, defWorkflow,
  loraBase, loraDir, loraFlat, loraW0,
} from '@/core/comfy/workflow'
import { parseAiSize, sizeSnapRatio, sizeToRatio } from '@/core/sizing/ratio'

describe('MOSS-SFT', () => {
  it('links model and CLIP through exactly the enabled stack, then one character', () => {
    const loras = [
      { name: 'first', w: 0.6 }, { name: 'skip', w: 1, off: 1 as const },
      { name: 'folder\\Hero', w: 0.1 }, { name: 'disabled', w: 1, off: true },
      { name: 'second', w: 1.1, c: 0 },
    ]
    const graph = cfxMossSftGraph('sun', 'rain', 15, 10, { w: 800, h: 1280 }, {
      comfy: { loras }, params: { steps: 20, cfg: 0 }, charLora: { name: 'Folder/hero', w: 0.9 },
    })
    expect(graph['2']).toEqual({
      class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 5, sampling: 'flow' },
    })
    const stack = Object.values(graph).filter(n => n.class_type.startsWith('LoraLoader'))
    expect(stack.map(n => n.class_type)).toEqual(['LoraLoader', 'LoraLoader', 'LoraLoader'])
    expect(stack.map(n => n.inputs)).toEqual([
      { lora_name: 'first', strength_model: 0.6, strength_clip: 0.6, model: ['2', 0], clip: ['3', 0] },
      { lora_name: 'second', strength_model: 1.1, strength_clip: 0, model: ['lora20', 0], clip: ['lora20', 1] },
      { lora_name: 'Folder/hero', strength_model: 0.9, strength_clip: 0.9, model: ['lora21', 0], clip: ['lora21', 1] },
    ])
    for (const id of ['6', '7']) {
      expect(graph[id]).toMatchObject({ class_type: 'CLIPTextEncode', inputs: { clip: ['charLora', 1] } })
    }
    expect(graph['8'].inputs).toEqual({ width: 800, height: 1280, batch_size: 8 })
    expect(graph['9'].inputs).toMatchObject({ model: ['charLora', 0], cfg: 0, steps: 20, seed: 15 })
    expect(JSON.stringify(graph).toLowerCase()).not.toContain('dmd')
    expect(loras).toHaveLength(5)
  })

  it('preserves exact per-shot character weights and supports opting out', () => {
    const charLora = { name: 'custom', w: 0.625, c: 0 }
    const graph = cfxMossSftGraph('p', 'n', 1, 1, { charLora })
    expect(graph.charLora.inputs).toMatchObject({ strength_model: 0.625, strength_clip: 0 })
    const skipped = cfxMossSftGraph('p', 'n', 1, 1, { charLora, skipCharLora: true })
    expect(skipped.charLora).toBeUndefined()
    expect(skipped['6'].inputs.clip).toEqual(['3', 0])
  })

  it('keeps explicit DMD on the slow path, and never inserts one for an empty stack', () => {
    const graph = defWorkflow('p', 'n', 1, 1, {}, {
      comfy: { arch: 'mossSft', accel: false, loras: [{ name: 'DMD2', w: 0.8 }] }, params: {},
    })
    expect(graph['5'].class_type).toBe('SkipLayerGuidanceDiTSimple')
    expect(graph.lora20.inputs.lora_name).toBe('DMD2')
    expect(graph['6'].inputs.clip).toEqual(['lora20', 1])
    const empty = cfxMossSftGraph('p', 'n', 1)
    expect(empty['6'].inputs.clip).toEqual(['3', 0])
    expect(empty['9'].inputs.model).toEqual(['2', 0])
    expect(cfxWfLoras(JSON.stringify(empty))).toEqual([])
  })

  it('protects low-denoise latent and decoded-image upscale chains only', () => {
    const wf = {
      sample: { class_type: 'KSampler', inputs: { denoise: 0.6, latent_image: ['up', 0] } },
      up: { class_type: 'LatentUpscaleBy', inputs: {} },
      encode: { class_type: 'VAEEncode', inputs: { pixels: ['scale', 0] } },
      scale: { class_type: 'ImageScaleBy', inputs: { image: ['decode', 0] } },
      decode: { class_type: 'VAEDecode', inputs: {} },
    }
    expect(cfxIsUpscaleSampler(wf, 'sample')).toBe(true)
    wf.sample.inputs.denoise = 1
    expect(cfxIsUpscaleSampler(wf, 'sample')).toBe(false)
    wf.sample.inputs.denoise = 0.5
    wf.sample.inputs.latent_image = ['encode', 0]
    expect(cfxIsUpscaleSampler(wf, 'sample')).toBe(true)
    wf.scale.class_type = 'Unrelated'
    expect(cfxIsUpscaleSampler(wf, 'sample')).toBe(false)
  })

  it('extracts both stack and loader chains, preserving zero weights and first occurrence', () => {
    const prompt = {
      a: { class_type: 'LoraStack', inputs: { lora_str: JSON.stringify([
        { lora: 'dir/a', weight: 0.12345, text_encoder_weight: 0 },
        { display_name: 'b.pt', weight: 0 }, { name: 'hidden', hidden: true },
      ]) } },
      b: { class_type: 'LoraLoader', inputs: { lora_name: 'dir\\a.safetensors', strength_model: 9 } },
      c: { class_type: 'LoraLoader', inputs: { model: ['b', 0], lora_name: 'c', strength_model: 0.7, strength_clip: 1 } },
      d: { class_type: 'LoraLoaderModelOnly', inputs: { model: ['c', 0], lora_name: 'd.ckpt' } },
    }
    const loras = cfxWfLoras(JSON.stringify({ prompt }))
    expect(loras).toEqual([
      { name: 'dir\\a.safetensors', w: 0.123, c: 0 }, { name: 'b.pt', w: 0 },
      { name: 'c.safetensors', w: 0.7, c: 1 }, { name: 'd.ckpt', w: 1 },
    ])
    expect(cfxLoraMerge(loras, [{ name: 'b.pt', w: 2 }, { name: 'new', w: 1 }])).toBe(1)
    expect(cfxWfLoras('{"nodes":[]}')).toEqual([])
  })

  it('injects into an existing workflow once and updates a matching path in place', () => {
    const wf = defWorkflow('p', 'n', 1)
    expect(cfxInjectCharLora(wf, { name: 'A/B', w: 1 })).toBe(1)
    expect(wf['3'].inputs.model).toEqual(['charLora', 0])
    expect(wf['7'].inputs.clip).toEqual(['charLora', 1])
    expect(cfxInjectCharLora(wf, { name: 'a\\b', w: 0.55 })).toBe(1)
    expect(wf.charLora.inputs.strength_clip).toBe(0.55)
    expect(Object.keys(wf).filter(k => k.startsWith('charLora'))).toEqual(['charLora'])
  })

  it('clamps pass settings and disables them for replay and custom workflows', () => {
    const pass2 = { enabled: true, steps: 999, cfg: 0, scale: 0.2, denoise: 0, seed: 0 }
    expect(cfxPass2Config({ pass2 })).toMatchObject({ steps: 150, cfg: 0, scale: 1, denoise: 0.01, seed: 0 })
    expect(cfxPass2Active({ pass2 })).toBe(true)
    const legacy = { pass2, krea2: true }
    expect(cfxPass2Active(legacy)).toBe(true)
    for (const extra of [{ arch: 'workflowReplay' }, { workflow: '{}' }]) {
      expect(cfxPass2Active({ pass2, ...extra })).toBe(false)
    }
  })

  it('uses the normal second sampler with independent encoders for any model family', () => {
    const pass2 = {
      enabled: true, sel: 'unet:alternate', clip: 'second-clip', clipType: 'another_family', vae: 'second-vae',
      saveFirst: true, seed: 0, steps: 11, cfg: 2, denoise: 0.45, scale: 1.25, sampler: 'heun', scheduler: 'beta',
    }
    const comfy = { arch: 'mossSft', sel: 'unet:base', krea2: true, loras: [{ name: 'style', w: 1 }] }
    const direct = defWorkflow('p', 'n', 42, 1, {}, { comfy, params: {} })
    expect(direct['11'].inputs.images).toEqual(['10', 0])
    const wf = defWorkflow('p', 'n', 42, 1, {}, { comfy: { ...comfy, pass2 }, params: {} })
    expect(wf.p2_sample.class_type).toBe('KSampler')
    expect(wf.p2_sample.inputs).toMatchObject({
      model: ['p2_model', 0], latent_image: ['p2_encode', 0], positive: ['p2_pos', 0], negative: ['p2_neg', 0],
      seed: 0, steps: 11, cfg: 2, denoise: 0.45, sampler_name: 'heun', scheduler: 'beta',
    })
    expect(wf.p2_scale.inputs).toMatchObject({ image: ['10', 0], scale_by: 1.25 })
    expect(wf.p2_clip.inputs).toMatchObject({ type: pass2.clipType, clip_name: pass2.clip })
    expect(wf.p2_pos.inputs).toEqual({ clip: ['p2_clip', 0], text: 'p' })
    expect(wf.p2_neg.inputs).toEqual({ clip: ['p2_clip', 0], text: 'n' })
    expect(wf.p2_vae.inputs.vae_name).toBe(pass2.vae)
    expect(wf.p2_encode.inputs.vae).toEqual(['p2_vae', 0])
    expect(wf.p2_decode.inputs.vae).toEqual(['p2_vae', 0])
    expect(wf.p2_first.inputs.images).toEqual(['10', 0])
    expect(wf['11'].inputs.images).toEqual(['p2_decode', 0])
    expect(wf.p2_flow).toBeUndefined()
    expect(wf.p2_lora0).toBeUndefined()
    expect(cfxInjectCharLora(wf, { name: 'hero', w: 1 })).toBe(1)
    expect(wf.p2_sample.inputs.model).toEqual(['p2_model', 0])
    expect(wf.p2_pos.inputs.clip).toEqual(['p2_clip', 0])
  })

  it('handles local addresses, remote URL encoding and mixed path separators', () => {
    expect(comfyIsLocal('http://localhost:8188/')).toBe(true)
    expect(comfyIsRemote('https://192.168.1.3')).toBe(false)
    expect(comfyIsRemote('https://example.com')).toBe(true)
    expect(comfyB64Url('https://example.com/远端')).toBe(Buffer.from('https://example.com/远端').toString('base64url'))
    expect(loraBase('a\\b/c')).toBe('c')
    expect(loraDir('a\\b/c')).toBe('a\\b')
    expect(loraFlat('A_B.c')).toBe('abc')
    expect(loraW0(5)).toBe(3)
  })
})

describe('sizes', () => {
  it('reduces exact dimensions and snaps near-common or unusual ratios', () => {
    expect(sizeToRatio(720, 1280)).toEqual({ rw: 9, rh: 16, rbase: 80, w: 720, h: 1280 })
    expect(sizeToRatio(600, 800)).toMatchObject({ rw: 3, rh: 4, rbase: 200 })
    expect(sizeSnapRatio(768, 1365)).toEqual(sizeToRatio(720, 1280))
    expect(sizeSnapRatio(2100, 1000)).toEqual({ rw: 21, rh: 10, rbase: 64, w: 1344, h: 640 })
  })

  it('rounds suggested dimensions before rejecting out-of-range sizes', () => {
    expect(parseAiSize('size 719 × 1287')).toEqual({ w: 720, h: 1280 })
    expect(parseAiSize('255*4097')).toEqual({ w: 256, h: 4096 })
    expect(parseAiSize('240x512')).toBeNull()
    expect(parseAiSize('512x4112')).toBeNull()
    expect(parseAiSize('square')).toBeNull()
  })
})
