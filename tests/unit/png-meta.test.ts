// @vitest-environment node
import { crc32, deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { pngTextParse, wfMetaOfPrompt } from '@/core/history/pngMeta'
import { cfxMossSftGraph } from '@/core/comfy/workflow'

function uint32(n: number) {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(n)
  return bytes
}

function chunk(type: string, data: Buffer) {
  const content = Buffer.concat([Buffer.from(type), data])
  return Buffer.concat([uint32(data.length), content, uint32(crc32(content))])
}

function png(prompt: object, w = 32, h = 48) {
  const ihdr = Buffer.concat([uint32(w), uint32(h), Buffer.from([8, 0, 0, 0, 0])])
  const head = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('tEXt', Buffer.from('prompt\0' + JSON.stringify(prompt))),
    chunk('iTXt', Buffer.from('note\0\0\0zh\0说明\0测试图片')),
  ])
  const bytes = Buffer.concat([
    head,
    chunk('IDAT', deflateSync(Buffer.alloc(h * (1 + w)))),
    chunk('tEXt', Buffer.from('after\0unread')),
    chunk('IEND', Buffer.alloc(0)),
  ])
  return { bytes, idat: head.length }
}

const ks = {
  ckpt: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'base.ckpt' } },
  lora: { class_type: 'LoraLoader', inputs: { lora_name: 'style', strength_model: 0.6, strength_clip: 0 } },
  pos: { class_type: 'CLIPTextEncode', inputs: { text: 'morning' } },
  neg: { class_type: 'CLIPTextEncode', inputs: { text: 'fog' } },
  latent: { class_type: 'EmptyLatentImage', inputs: { width: 32, height: 48 } },
  sample: { class_type: 'KSampler', inputs: {
    seed: 0, cfg: 0, steps: 22, sampler_name: 'euler', scheduler: 'normal',
    positive: ['pos', 0], negative: ['neg', 0], latent_image: ['latent', 0],
  } },
  decode: { class_type: 'VAEDecode', inputs: { samples: ['sample', 0] } },
  save: { class_type: 'SaveImage', inputs: { images: ['decode', 0] } },
}

describe('PNG workflow metadata', () => {
  it('needs only the IDAT header after prompt, even at a nonzero buffer offset', () => {
    const { bytes, idat } = png(ks)
    const size = {}
    const data = Buffer.concat([Buffer.alloc(13), bytes]).subarray(13)
    expect(pngTextParse(data.subarray(0, idat + 7)).done).toBe(false)
    const parsed = pngTextParse(data.subarray(0, idat + 8), size)
    expect(size).toEqual({ w: 32, h: 48 })
    expect(parsed).toEqual({ done: true, text: { prompt: JSON.stringify(ks), note: '测试图片' } })
    expect(pngTextParse(data)).toEqual(parsed)
    expect(wfMetaOfPrompt(parsed.text.prompt, { name: 'direct.png' })).toEqual({
      png: 1, seed: 0, cfg: 0, steps: 22, sampler: 'euler', scheduler: 'normal',
      pos: 'morning', neg: 'fog', w: 32, h: 48, base: 'ckpt:base.ckpt',
      loras: [{ name: 'style.safetensors', w: 0.6, c: 0 }], sampleStage: 'direct', firstOutput: false,
    })
  })

  it('reads wrapped Flux2 graphs and skips a low-denoise upscale sampler', () => {
    const prompt = {
      up: { class_type: 'LatentUpscale', inputs: {} },
      second: { class_type: 'KSampler', inputs: { seed: 999, denoise: 0.5, latent_image: ['up', 0] } },
      model: { class_type: 'UNETLoader', inputs: { unet_name: 'moss.safetensors' } },
      guide: { class_type: 'CFGGuider', inputs: { cfg: 2.5, positive: ['p', 0], negative: ['n', 0] } },
      p: { class_type: 'CLIPTextEncode', inputs: { text: 'sun' } },
      n: { class_type: 'CLIPTextEncode', inputs: { text: 'rain' } },
      seed: { class_type: 'RandomNoise', inputs: { noise_seed: 13579 } },
      scheduler: { class_type: 'Flux2Scheduler', inputs: { steps: 18 } },
      sampler: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'heun' } },
      latent: { class_type: 'EmptyFlux2LatentImage', inputs: { width: 64, height: 80 } },
      stack: { class_type: 'LoraStack', inputs: { lora_str: '[{"lora":"ink","weight":0.4}]' } },
    }
    const size = {}
    const parsed = pngTextParse(png({ prompt }, 64, 80).bytes, size)
    expect(size).toEqual({ w: 64, h: 80 })
    expect(wfMetaOfPrompt(parsed.text.prompt)).toEqual({
      png: 1, seed: 13579, cfg: 2.5, steps: 18, sampler: 'heun', pos: 'sun', neg: 'rain',
      w: 64, h: 80, base: 'unet:moss.safetensors', loras: [{ name: 'ink.safetensors', w: 0.4 }],
    })
  })

  it('distinguishes saved stages and keeps first-pass values and inheritance flags', () => {
    const graph = cfxMossSftGraph('lake', 'fog', 123, 1, {}, {
      comfy: { arch: 'mossSft', sel: 'unet:main', pass2: {
        enabled: true, saveFirst: true, scale: 1.5, steps: 12, cfg: 1.5, denoise: 0.6,
      } },
      params: { steps: 30, cfg: 3, w: 640, h: 960 },
    })
    const txt = JSON.stringify(graph)
    expect(wfMetaOfPrompt(txt, { name: 'wb_moss_first_00001.png' })).toMatchObject({
      sampleStage: 1, firstOutput: true, steps: 30, cfg: 3, seed: 123, pass2Moss: true,
      pass2: { enabled: true, saveFirst: true, steps: 12, cfg: 1.5, denoise: 0.6, seed: '', shift: '', slg: '' },
    })
    expect(wfMetaOfPrompt(txt, { name: 'renamed.png', w: 960, h: 1440 })?.sampleStage).toBe(2)
  })

  it('reads a different second-pass model and encoders from the submitted workflow', () => {
    const pass2 = { enabled: true, sel: 'unet:second', clip: 'second-clip', clipType: 'other', vae: 'second-vae' }
    const graph = cfxMossSftGraph('lake', 'fog', 123, 1, {}, {
      comfy: { arch: 'mossSft', sel: 'unet:first', pass2 }, params: {},
    })
    expect(wfMetaOfPrompt(JSON.stringify(graph), { name: 'wb_moss_00001.png' })).toMatchObject({
      base: 'unet:first', sampleStage: 2, pass2, pos: 'lake', neg: 'fog',
    })
  })

  it('distinguishes incomplete chunks, invalid signatures and unsupported workflows', () => {
    const { bytes, idat } = png(ks)
    expect(pngTextParse(bytes.subarray(0, 7)).done).toBe(false)
    expect(pngTextParse(bytes.subarray(0, idat - 6)).done).toBe(false)
    expect(pngTextParse(new Uint8Array(8))).toEqual({ done: true, text: {} })
    expect(wfMetaOfPrompt('{')).toBeNull()
    expect(wfMetaOfPrompt('{"nodes":[]}')).toBeNull()
  })
})
