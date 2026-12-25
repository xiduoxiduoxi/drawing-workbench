import type { Lora, SecondPass } from '../types/config'

type Inputs = Record<string, unknown>
export interface WorkflowNode {
  class_type: string
  inputs: Inputs
  _meta?: Record<string, unknown>
}
export type Workflow = Record<string, WorkflowNode>
type Link = [string, number]
type Slg = SecondPass['firstSlg']

export interface WorkflowSettings {
  sel?: string
  clip?: string
  clipType?: string
  vae?: string
  arch?: string
  sampler?: string
  scheduler?: string
  workflow?: string
  accel?: boolean
  krea2?: boolean
  directSlg?: unknown
  pass2?: Record<string, unknown>
  loras?: readonly Lora[]
}

export interface WorkflowProfile {
  comfy: WorkflowSettings
  params: { w?: number; h?: number; steps?: number | string; cfg?: number | string }
  charLora?: Lora | null
}

export interface WorkflowOptions {
  w?: number
  h?: number
  skipCharLora?: boolean
  charLora?: Lora | null
  clips?: readonly string[]
  checkpoint?: { clip: boolean; vae: boolean }
}

function graphSize(opts: WorkflowOptions, profile: WorkflowProfile) {
  const { w, h } = opts
  return w && h && w > 0 && h > 0
    ? { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) }
    : { w: profile.params.w ?? 720, h: profile.params.h ?? 1280 }
}

function activeCharacter(opts: WorkflowOptions, profile: WorkflowProfile) {
  if (opts.skipCharLora) return null
  const cl = opts.charLora === undefined ? profile.charLora : opts.charLora
  if (!cl?.name?.trim() || cl.off) return null
  if (opts.charLora !== undefined) return cl
  return { ...cl, name: cl.name.trim(), w: loraW0(cl.w ?? 1) }
}

function weight(value: unknown, fallback: number) {
  return value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : fallback
}

export const CFX_MOSS31_SEL = 'merge:moss_image_sft_detail'

export const CFX_MOSS31_BASE = 'IMG_00031\\moss_image_base_int8_convrot.safetensors'

export const CFX_MOSS31_SFT = 'moss_image_sft_bf16.safetensors'

function familyOf(name: string) {
  const n = String(name || '').toLowerCase()
  if (n.includes('moss_image')) return 'moss'
  if (n.indexOf('anima') >= 0) return 'anima'
  if (n.indexOf('qwen') >= 0) return 'qwen'
  if (n.indexOf('pony') >= 0) return 'pony'
  if (n.indexOf('flux') >= 0) return 'flux'
  if (n.indexOf('sdxl') >= 0) return 'sdxl'
  return 'generic'
}

function selMode(sel?: string) {
  if (sel === CFX_MOSS31_SEL) return { mode: 'unet', name: CFX_MOSS31_BASE, detail: true }
  const s = String(sel || '')
  return { mode: s.slice(0, s.indexOf(':')) || 'ckpt', name: s.slice(s.indexOf(':') + 1) }
}

export function cfxSlgValue<F extends Slg | ''>(v: unknown, fallback: F): Slg | F {
  if (['0', '0.5', '1'].includes(String(v))) return Number(v) as 0 | 0.5 | 1
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fallback
  const values = v as Inputs
  const clamp = (x: unknown, def: number, lo: number, hi: number) =>
    Number.isFinite(Number(x)) ? Math.max(lo, Math.min(hi, Number(x))) : def
  const layer = Math.round(clamp(values.layer, 22, 0, 41))
  const start = Math.round(clamp(values.start, 0, 0, 99.9) * 10)
  const end = Math.round(clamp(values.end, 100, 0.1, 100) * 10)
  return { layer, start: start / 10, end: Math.max(start + 1, end) / 10 }
}

function cfxSlgParams(v: Slg) {
  if (!v) return null
  const { layer, start, end } = typeof v === 'object' ? v : { layer: 22, start: 0, end: v * 100 }
  return { double_layers: '', single_layers: String(layer), start_percent: start / 100, end_percent: end / 100 }
}

function cfxSlgNode(model: unknown, value: Slg) {
  return { class_type: 'SkipLayerGuidanceDiTSimple', inputs: { model, ...cfxSlgParams(value) } }
}

export function cfxHasPass2(wf: Workflow) {
  return wf?.p2_sample?.class_type === 'KSampler' && wf.p2_encode?.class_type === 'VAEEncode'
    && wf.p2_scale?.class_type === 'ImageScaleBy' && wf.p2_decode?.class_type === 'VAEDecode'
}

export function cfxHasK2Stage(wf: Workflow) {
  return wf.k2_sample?.class_type === 'KSamplerAdvanced' && wf.k2_clip?.inputs?.type === 'krea2'
}

function cfxIsSeedvrSampler(out: Workflow, id: string) {
  let ref = ((out[id] || {}).inputs || {}).model
  for (let d = 0; d < 6 && Array.isArray(ref); d++) {
    const m = out[ref[0]]
    if (!m) return false
    const cls = String(m.class_type || '')
    if (/^UNETLoader$/.test(cls)) return /seedvr/i.test(String((m.inputs || {}).unet_name || ''))
    if (/checkpointloader/i.test(cls)) return false
    ref = (m.inputs || {}).model
  }
  return false
}

function cfxMossDetailModel(wf: Workflow, id: string) {
  const load = (suffix: string, name: string): Link => {
    const key = id + suffix
    wf[key] = { class_type: 'UNETLoader', inputs: { unet_name: name, weight_dtype: 'default' } }
    return [key, 0]
  }
  const inputs: Inputs = {
    model1: load('_base', CFX_MOSS31_BASE), model2: load('_sft', CFX_MOSS31_SFT),
    'video_embedder.': 0.70, 'text_embedder.proj.': 0.70,
    'text_embedder.blocks.0.': 0.76, 'text_embedder.blocks.1.': 0.76,
    'time_embedding.': 0.64, 'shared_block_modulation.': 0.70,
    'final_norm_video.': 0.70, 'final_linear_video.': 0.50, 'video_head_modulation.': 0.70
  }
  let layer = 0
  for (const [limit, base] of [[8, 0.75], [14, 0.68], [22, 0.50], [30, 0.35], [36, 0.20], [42, 0.10]]) {
    while (layer < limit) inputs['layers.' + layer++ + '.'] = base
  }
  wf[id] = { class_type: 'ModelMergeMOSSImage', inputs, _meta: { title: 'SFT-detail', wbMossDetail: true } }
  return [id, 0]
}

function cfxAppendPass2(wf: Workflow, profile: WorkflowProfile, sampleId: string, saveId: string) {
  const c = profile.comfy
  if (!cfxPass2Active(c)) return
  const p = cfxPass2Config(c), moss = c.arch === 'mossSft'
  const first = wf[sampleId].inputs, save = wf[saveId].inputs
  const image = save.images as Link, vae = wf[image[0]].inputs.vae
  const add = (id: string, class_type: string, inputs: Inputs): Link => {
    wf[id] = { class_type, inputs }
    return [id, 0]
  }
  const sel = p.sel || c.sel || '', other = !!p.sel && sel.replaceAll('\\', '/') !== String(c.sel).replaceAll('\\', '/')
  const shift = p.shift === '' ? p.firstShift : p.shift
  const slg = p.slg === '' ? p.firstSlg : p.slg
  let model = first.model
  const sameSlg = slg === p.firstSlg || JSON.stringify(cfxSlgParams(slg)) === JSON.stringify(cfxSlgParams(p.firstSlg))
  if (other || (moss && (shift !== p.firstShift || !sameSlg))) {
    const m = selMode(sel)
    if (other) {
      if (!m.name || !['unet', 'ckpt'].includes(m.mode) || (moss && m.mode !== 'unet')) {
        throw new Error('二采底模类型不匹配：' + sel)
      }
      if (moss && m.detail) model = cfxMossDetailModel(wf, 'p2_model')
      else model = m.mode === 'unet'
        ? add('p2_model', 'UNETLoader', { unet_name: m.name, weight_dtype: 'default' })
        : add('p2_model', 'CheckpointLoaderSimple', { ckpt_name: m.name })
    } else model = ['1', 0]
    if (moss) {
      model = add('p2_flow', 'ModelSamplingAuraFlow', { model, shift, sampling: 'flow' })
      if (slg) {
        wf.p2_slg = cfxSlgNode(model, slg)
        model = ['p2_slg', 0]
      }
    }
    const chain = []
    for (let n = wf[(first.model as Link)[0]]; n?.class_type === 'LoraLoader'; n = wf[(n.inputs.model as Link)[0]]) {
      chain.push(n.inputs)
    }
    chain.reverse().forEach(({ lora_name, strength_model }, i) => {
      model = add('p2_lora' + i, 'LoraLoaderModelOnly', { model, lora_name, strength_model })
    })
  }
  const pixels = add('p2_scale', 'ImageScaleBy', { image, upscale_method: p.method, scale_by: p.scale })
  const latent_image = add('p2_encode', 'VAEEncode', { pixels, vae })
  const samples = add('p2_sample', 'KSampler', {
    model, latent_image, positive: first.positive, negative: first.negative,
    steps: p.steps, cfg: p.cfg, denoise: p.denoise, seed: p.seed === '' ? first.seed : p.seed,
    sampler_name: p.sampler || first.sampler_name, scheduler: p.scheduler || first.scheduler
  })
  wf.p2_sample._meta = {
    title: '二采', followModel: !p.sel, followSeed: p.seed === '', followSampler: !p.sampler,
    followScheduler: !p.scheduler, followShift: p.shift === '', followSlg: p.slg === ''
  }
  if (p.saveFirst) add('p2_first', 'SaveImage', { filename_prefix: save.filename_prefix + '_first', images: image })
  save.images = add('p2_decode', 'VAEDecode', { samples, vae })
}

function cfxAppendKrea2(wf: Workflow, pos: string, seed: number, clips: readonly string[] = []) {
  const add = (id: string, class_type: string, inputs: Inputs): Link => {
    wf[id] = { class_type, inputs }
    return [id, 0]
  }
  const model = add('k2_model', 'UNETLoader', {
    unet_name: 'krea2turbo_INT8_comfyfixed.safetensors', weight_dtype: 'default'
  })
  const standard = 'qwen3vl_4b_int8_convrot.safetensors'
  const heretic = 'qwen3vl_4b_heretic_int8_convrot.safetensors'
  const clip = add('k2_clip', 'CLIPLoader', {
    clip_name: clips.includes(heretic) && !clips.includes(standard) ? heretic : standard,
    type: 'krea2', device: 'default'
  })
  const vae = add('k2_vae', 'VAELoader', { vae_name: 'qwen_image_vae.safetensors' })
  const encoded = add('k2_encode', 'VAEEncode', { pixels: wf['11'].inputs.images, vae })
  const latent_image = add('k2_up', 'LatentUpscaleBy', {
    samples: encoded, upscale_method: 'bicubic', scale_by: 1.5
  })
  const positive = add('k2_pos', 'CLIPTextEncode', { clip, text: pos })
  const negative = add('k2_neg', 'ConditioningZeroOut', { conditioning: positive })
  const samples = add('k2_sample', 'KSamplerAdvanced', {
    model, positive, negative, latent_image, noise_seed: seed, add_noise: 'enable',
    steps: 8, start_at_step: 2, end_at_step: 8, cfg: 1, sampler_name: 'euler',
    scheduler: 'beta', return_with_leftover_noise: 'disable'
  })
  wf['11'].inputs.images = add('k2_decode', 'VAEDecode', { samples, vae })
}

export function comfyIsLocal(u: string) {
  const s = String(u || '').trim().replace(/\/+$/, '')
  return !s || s === 'http://127.0.0.1:8188' || /\/comfy$/i.test(s) || /:8199\b/.test(s)
    || /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):8188$/i.test(s)
}

export function comfyIsRemote(u: string) {
  const s = String(u || '').trim()
  if (!/^https?:\/\//i.test(s)) return false
  try {
    const h = (new URL(s).hostname || '').toLowerCase()
    if (!h || h === 'localhost' || h === '::1' || h === '0.0.0.0') return false
    return !/^(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(h)
  } catch { return false }
}

export function comfyB64Url(s: string) {
  const bytes = new TextEncoder().encode(String(s || ''))
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function loraBase(name: string) {
  /* Windows 上 LoRA 名是 anima\画风用\x.safetensors（反斜杠），只按 / 切会在列表里留下一长串目录 */
  const s = String(name || '')
  return s.split(/[\\/]/).pop() || s
}

export function loraDir(name: string) {
  const s = String(name || '')
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'))
  return i > 0 ? s.slice(0, i) : ''
}

export function loraW0(v: unknown) {
  const n = Number(v)
  if (!isFinite(n)) return 1
  return Math.round(Math.max(-3, Math.min(3, n)) * 100) / 100
}

export function loraFlat(s: string) {
  return String(s || '').toLowerCase().replace(/[\s_\-.\u00b7·\\/]+/g, '')
}

export function cfxWfLoras(text: string) {
  const t = String(text || '').trim()
  if (!t) return []
  let g: Workflow | null = null
  try { const j = JSON.parse(t); g = (j && j.prompt) ? j.prompt : j } catch { return [] }
  if (!g || typeof g !== 'object' || Array.isArray(g) || Array.isArray(g.nodes)) return []
  const out: Lora[] = [], seen = new Set<string>()
  const push = (raw: unknown, w: unknown, c: unknown) => {
    let n = String(raw || '').trim()
    if (!n) return
    n = n.replace(/\//g, '\\')
    if (!/\.(safetensors|ckpt|pt)$/i.test(n)) n += '.safetensors'
    if (seen.has(n)) return
    seen.add(n)
    const wn = weight(w, 1)
    const o: Lora = { name: n, w: Math.round(wn * 1000) / 1000 }
    if (c === 0 || c) o.c = Math.round(Number(c) * 1000) / 1000
    out.push(o)
  }
  Object.keys(g).forEach(id => {
    const nd = g[id]
    if (!nd || typeof nd !== 'object') return
    const ins = nd.inputs || {}
    /* ① LoraStack 的 lora_str */
    if (typeof ins.lora_str === 'string' && ins.lora_str.trim()) {
      let arr = null
      try { arr = JSON.parse(ins.lora_str) } catch { arr = null }
      if (Array.isArray(arr)) arr.forEach(x => {
        if (!x || typeof x !== 'object' || x.hidden === true) return
        push(x.lora || x.display_name || x.name, x.weight, x.text_encoder_weight)
      })
    }
    /* ② 原生 LoraLoader */
    if (/^LoraLoader/i.test(String(nd.class_type || '')) && typeof ins.lora_name === 'string') {
      push(ins.lora_name, ins.strength_model, ins.strength_clip)
    }
  })
  return out
}

export function cfxLoraMerge(arr: Lora[], add: readonly Lora[]) {
  const have = new Set((arr || []).map(l => l && l.name))
  let n = 0;
  (add || []).forEach(l => {
    if (!l || !l.name || have.has(l.name)) return
    arr.push({ ...l }); have.add(l.name); n++
  })
  return n
}

export function cfxDirectSlg(c: WorkflowSettings) {
  return cfxSlgValue(c.directSlg, c.accel === false ? 0.5 : 0)
}

export function cfxPass2Config(c: WorkflowSettings): SecondPass {
  const p = c.pass2 || {}
  const f = p.otherFirst as SecondPass['otherFirst']
  const num = <D extends number | ''>(k: string, def: D, min: number, max: number, integer = false): number | D => {
    const v = p[k]
    if (v == null || String(v).trim() === '' || !Number.isFinite(Number(v))) return def
    return Math.min(max, Math.max(min, integer ? Math.round(Number(v)) : Number(v)))
  }
  return {
    enabled: p.enabled === true, saveFirst: p.saveFirst === true,
    ...(f && Number.isFinite(f.steps) && f.steps >= 1 && Number.isFinite(f.cfg) && f.cfg >= 0 ? {
      otherFirst: {
        sel: String(f.sel || ''), sampler: String(f.sampler || ''), scheduler: String(f.scheduler || ''),
        steps: f.steps, cfg: f.cfg
      }
    } : {}),
    sel: String(p.sel || ''), sampler: String(p.sampler || ''), scheduler: String(p.scheduler || ''),
    steps: num('steps', 30, 1, 150, true), cfg: num('cfg', 3, 0, 30),
    seed: num('seed', '', 0, Number.MAX_SAFE_INTEGER, true),
    denoise: num('denoise', 0.6, 0.01, 1), scale: num('scale', 1.5, 1, 8),
    method: p.method === 'bicubic' || p.method === 'bilinear' || p.method === 'area' || p.method === 'nearest-exact'
      ? p.method : 'lanczos',
    firstShift: num('firstShift', 5, 0.01, 100), shift: num('shift', '', 0.01, 100),
    firstSlg: cfxSlgValue(p.firstSlg, cfxDirectSlg(c)), slg: cfxSlgValue(p.slg, '')
  }
}

export function cfxPass2Active(c: WorkflowSettings) {
  return c.pass2?.enabled === true && !c.krea2 && c.arch !== 'workflowReplay' && !String(c.workflow || '').trim()
}

export function cfxIsUpscaleSampler(out: Workflow, id: string) {
  if (id === 'p2_sample' && cfxHasPass2(out)) return true
  const inp = (out[id] || {}).inputs || {}
  /* 两段式精修：denoise < 1 且 latent 来自潜空间放大，或来自「VAEDecode → 像素放大 → VAEEncode」链路 = 第二段重绘，参数由图里写死 */
  const lat = inp.latent_image
  if (Array.isArray(lat) && Number(inp.denoise) < 1) {
    const src = out[lat[0]]
    const cls = src && String(src.class_type || '')
    if (/^(LatentUpscaleBy|LatentUpscale)$/.test(cls || '')) return true
    if (/^VAEEncode/i.test(cls || '')) {
      let ref = (src.inputs || {}).pixels, sawScale = false
      for (let d = 0; d < 8 && Array.isArray(ref); d++) {
        const n = out[ref[0]]
        if (!n) break
        const c = String(n.class_type || '')
        if (/^(ImageScale|ImageScaleBy|ImageUpscaleWithModel)$/.test(c)) sawScale = true
        if (/^VAEDecode/i.test(c)) return sawScale
        const ni = n.inputs || {}
        ref = Array.isArray(ni.image) ? ni.image : (Array.isArray(ni.images) ? ni.images : null)
      }
    }
  }
  return cfxIsSeedvrSampler(out, id)
}

// The first pass follows the panel order exactly. The character, if active, owns the last slot.
function appendLoras(
  wf: Workflow, profile: WorkflowProfile, opts: WorkflowOptions,
  model: Link, clip: Link, firstId: number,
) {
  const character = activeCharacter(opts, profile)
  const key = (name: string) => String(name).replace(/\\/g, '/').toLowerCase()
  const characterKey = character && key(character.name)
  function append(id: string, lora: Lora) {
    const w = weight(lora.w, 1)
    wf[id] = {
      class_type: 'LoraLoader',
      inputs: {
        model, clip, lora_name: lora.name, strength_model: w, strength_clip: weight(lora.c, w),
      },
    }
    model = [id, 0]
    clip = [id, 1]
  }

  let index = firstId
  for (const lora of profile.comfy.loras ?? []) {
    if (!lora?.name || lora.off || key(lora.name) === characterKey) continue
    append('lora' + index++, lora)
  }
  if (character) append('charLora', character)
  return { modelRef: model, clipRef: clip }
}

function firstSampling({ steps, cfg }: WorkflowProfile['params'], defaultSteps: number, defaultCfg: number) {
  const scale = weight(cfg, defaultCfg)
  return {
    steps: Number(steps) >= 1 ? Number(steps) : defaultSteps,
    cfg: scale >= 0 ? scale : defaultCfg,
  }
}

export function cfxMossSftGraph(pos: string, neg: string, seed: number, batch = 1,
  opts: WorkflowOptions | null = {}, profile: WorkflowProfile = { comfy: {}, params: {} }): Workflow {
  opts ??= {}
  const accel = profile.comfy.accel !== false
  const pass = cfxPass2Active(profile.comfy) ? cfxPass2Config(profile.comfy) : null
  const firstSlg = pass ? pass.firstSlg : cfxDirectSlg(profile.comfy)
  const sz = graphSize(opts, profile)
  const m = selMode(profile.comfy.sel)
  if (pass && profile.comfy.sel && m.mode !== 'unet') throw new Error('MOSS 一采底模需要选择 UNET')
  const wf: Workflow = {
    '1': {
      class_type: 'UNETLoader', inputs: {
        unet_name: m.mode === 'unet' ? m.name : 'moss_image_sft_int8_convrot.safetensors', weight_dtype: 'default'
      }
    },
    '2': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: pass?.firstShift ?? 5, sampling: 'flow' } },
    '3': {
      class_type: 'CLIPLoader', inputs: {
        clip_name: profile.comfy.clip || 'qwen3.5_9b_int8_convrot.safetensors',
        type: profile.comfy.clipType || 'moss_image', device: 'default'
      }
    },
    '4': { class_type: 'VAELoader', inputs: { vae_name: profile.comfy.vae || 'flux2-vae.safetensors' } }
  }
  if (m.detail) cfxMossDetailModel(wf, '1')
  let initialModel: Link = ['2', 0]
  /* 未设置时维持原速档前 50% 跳过单流层 22、加速档关闭。 */
  if (firstSlg) {
    wf['5'] = cfxSlgNode(initialModel, firstSlg)
    initialModel = ['5', 0]
  }
  const { modelRef, clipRef } = appendLoras(wf, profile, opts, initialModel, ['3', 0], 20)
  wf['6'] = { class_type: 'CLIPTextEncode', inputs: { text: pos, clip: clipRef } }
  wf['7'] = { class_type: 'CLIPTextEncode', inputs: { text: neg, clip: clipRef } }
  wf['8'] = {
    class_type: 'EmptyFlux2LatentImage', inputs: {
      width: sz.w, height: sz.h, batch_size: Math.max(1, Math.min(8, +(batch || 1)))
    }
  }
  wf['9'] = {
    class_type: 'KSampler', inputs: {
      seed, ...firstSampling(profile.params, accel ? 8 : 50, accel ? 1 : 3),
      sampler_name: profile.comfy.sampler || 'euler', scheduler: profile.comfy.scheduler || 'sgm_uniform', denoise: 1,
      model: modelRef, positive: ['6', 0], negative: ['7', 0], latent_image: ['8', 0]
    }
  }
  wf['10'] = { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['4', 0] } }
  wf['11'] = { class_type: 'SaveImage', inputs: { filename_prefix: 'wb_moss', images: ['10', 0] } }
  if (!pass && profile.comfy.directSlg != null) wf['9']._meta = { title: '一采', wbDirectSlg: true }
  if (profile.comfy.krea2 === true) cfxAppendKrea2(wf, pos, seed, opts.clips)
  else cfxAppendPass2(wf, profile, '9', '11')
  return wf
}

export function cfxInjectCharLora(out: Workflow, cl?: Lora | null) {
  if (!out || typeof out !== 'object') return 0
  if (!cl?.name || cl.off) return 0
  const wantKey = String(cl.name).replace(/\\/g, '/').toLowerCase()
  const ids = Object.keys(out)
  let updated = 0
  ids.forEach(id => {
    const nd = out[id]
    if (!nd || !nd.inputs) return
    const cls = String(nd.class_type || '')
    if (/^LoraLoader/i.test(cls) && typeof nd.inputs.lora_name === 'string'
      && nd.inputs.lora_name.replace(/\\/g, '/').toLowerCase() === wantKey) {
      nd.inputs.strength_model = cl.w
      if ('strength_clip' in nd.inputs) nd.inputs.strength_clip = cl.c ?? cl.w
      updated++
    }
  })
  if (updated) return updated

  const used = new Set(ids)
  const free = (p: string) => { let i = 0, s = p; while (used.has(s)) { i++; s = p + i } used.add(s); return s }

  const pickTargets = (re: RegExp) => ids.filter(id => {
    if (id === 'k2_sample' && cfxHasK2Stage(out)) return false
    const nd = out[id]
    if (!nd || !nd.inputs || !Array.isArray(nd.inputs.model)) return false
    const cls = String(nd.class_type || '')
    if (!re.test(cls) || /KSamplerSelect/i.test(cls) || cfxIsSeedvrSampler(out, id)) return false
    return true
  })
  const collectClipUsers = (link: unknown, found: Set<string>, seen: Set<string>, depth: number, wired: Set<string>) => {
    if (!Array.isArray(link) || depth > 8) return
    const nid = String(link[0])
    if (seen.has(nid)) return
    seen.add(nid)
    const nd = out[nid]
    if (!nd || !nd.inputs) return
    if (Array.isArray(nd.inputs.clip)) {
      if (!wired.has(nid)) found.add(nid)
      return
    }
    ['positive', 'negative', 'conditioning', 'conditioning_1', 'conditioning_2', 'conditioning_to', 'conditioning_from'].forEach(k => {
      if (Array.isArray(nd.inputs[k])) collectClipUsers(nd.inputs[k], found, seen, depth + 1, wired)
    })
  }
  const reachesAny = (startId: string, forbidSet: Set<string>) => {
    const vis = new Set(), stk = [String(startId)]
    while (stk.length) {
      const cur = stk.pop()!
      if (forbidSet.has(cur)) return true
      if (vis.has(cur)) continue
      vis.add(cur)
      const inp = (out[cur] && out[cur].inputs) || {}
      Object.keys(inp).forEach(k => {
        const v = inp[k]
        if (Array.isArray(v) && v.length >= 1) stk.push(String(v[0]))
      })
    }
    return false
  }
  let targets = pickTargets(/^(?:KSampler|KSamplerAdvanced|SamplerCustom|CFGGuider|BasicGuider|DualCFGGuider)$/i)
  if (!targets.length) targets = pickTargets(/Sampler|Guider/i)
  if (targets.length) {
    const groups = new Map<string, { src: Link; ids: string[] }>()
    targets.forEach(id => {
      const src = out[id].inputs.model as Link
      const k = JSON.stringify(src)
      if (!groups.has(k)) groups.set(k, { src, ids: [] })
      groups.get(k)!.ids.push(id)
    })
    const wiredClip = new Set<string>()
    groups.forEach(({ src, ids: gIds }) => {
      const nid = free('charLora')
      const clipUsers = new Set<string>(), seen = new Set<string>()
      gIds.forEach(tid => {
        const ti = (out[tid] && out[tid].inputs) || {};
        ['positive', 'negative', 'conditioning'].forEach(k => collectClipUsers(ti[k], clipUsers, seen, 0, wiredClip))
      })
      const clipSrcs = new Map<string, unknown>()
      clipUsers.forEach(cid => {
        const cs = out[cid].inputs.clip
        clipSrcs.set(JSON.stringify(cs), cs)
      })
      if (clipSrcs.size === 1 && !reachesAny(src[0], clipUsers)) {
        const clipSrc = clipSrcs.values().next().value
        out[nid] = {
          class_type: 'LoraLoader', inputs: {
            model: src, clip: clipSrc, lora_name: cl.name, strength_model: cl.w, strength_clip: cl.c ?? cl.w
          }
        }
        clipUsers.forEach(cid => {
          out[cid].inputs.clip = [nid, 1]
          wiredClip.add(cid)
        })
      } else {
        out[nid] = { class_type: 'LoraLoaderModelOnly', inputs: { model: src, lora_name: cl.name, strength_model: cl.w } }
      }
      gIds.forEach(tid => { out[tid].inputs.model = [nid, 0] })
    })
    return groups.size
  }

  const loaderId = ids.find(id => {
    const nd = out[id] || {}, cls = String(nd.class_type || ''), inp = nd.inputs || {}
    if (/^UNETLoader$/.test(cls)) return !/seedvr/i.test(String(inp.unet_name || ''))
    return /^CheckpointLoaderSimple$/.test(cls)
  })
  if (!loaderId) return 0
  const nid = free('charLora')
  let rewired = 0
  ids.forEach(id => {
    const inp = (out[id] || {}).inputs || {}
    Object.keys(inp).forEach(k => {
      const v = inp[k]
      if (Array.isArray(v) && String(v[0]) === String(loaderId) && +v[1] === 0) {
        inp[k] = [nid, 0]
        rewired++
      }
    })
  })
  if (!rewired) return 0
  out[nid] = { class_type: 'LoraLoaderModelOnly', inputs: { model: [loaderId, 0], lora_name: cl.name, strength_model: cl.w } }
  return 1
}

export function defWorkflow(pos: string, neg: string, seed: number, batch = 1,
  opts: WorkflowOptions | null = {}, profile: WorkflowProfile = { comfy: {}, params: {} }): Workflow {
  opts ??= {}
  /* MOSS-SFT 是另一套架构（Flux2 latent + AuraFlow shift + 可选 SLG），不走下面这条 Anima 链 */
  if (profile.comfy.arch === 'mossSft') return cfxMossSftGraph(pos, neg, seed, batch, opts, profile)
  /* batch 由调用方指定：逐张出图时固定 1，别再读全局张数，否则一张任务又出 N 张 */
  const m = selMode(profile.comfy.sel)
  const unet = m.mode === 'unet'
  const wf: Workflow = {}
  let initialClip: Link = ['4', 1], vaeRef: Link = ['4', 2]
  if (unet) {
    wf['4'] = { class_type: 'UNETLoader', inputs: { unet_name: m.name || '', weight_dtype: 'default' } }
    wf['11'] = { class_type: 'CLIPLoader', inputs: { clip_name: profile.comfy.clip || '', type: profile.comfy.clipType || 'qwen_image' } }
    wf['12'] = { class_type: 'VAELoader', inputs: { vae_name: profile.comfy.vae || '' } }
    initialClip = ['11', 0]; vaeRef = ['12', 0]
  } else {
    wf['4'] = { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: m.name || '' } }
    /* 纯权重的 checkpoint（没有 CLIP/VAE）必须另外挂上这两个，否则 CLIPTextEncode 拿到 None、
       VAEDecode 也没 VAE —— 也就是那句「clip input is invalid: None」。自带 CLIP/VAE 的完整
       checkpoint 走原来的路（用 4 号节点的 1/2 号输出），不多加节点。 */
    const anima = familyOf(m.name) === 'anima'
    const sp = opts.checkpoint
      ? { clip: opts.checkpoint.clip === false, vae: opts.checkpoint.vae === false }
      : { clip: anima, vae: anima }
    if (sp.clip) {
      wf['11'] = { class_type: 'CLIPLoader', inputs: { clip_name: profile.comfy.clip || '', type: profile.comfy.clipType || 'qwen_image' } }
      initialClip = ['11', 0]
    }
    if (sp.vae) {
      wf['12'] = { class_type: 'VAELoader', inputs: { vae_name: profile.comfy.vae || '' } }
      vaeRef = ['12', 0]
    }
  }
  const sz = graphSize(opts, profile)
  const { modelRef, clipRef } = appendLoras(wf, profile, opts, ['4', 0], initialClip, 0)
  wf['3'] = {
    class_type: 'KSampler', inputs: {
      seed, ...firstSampling(profile.params, 28, 7),
      sampler_name: profile.comfy.sampler || 'euler_ancestral', scheduler: profile.comfy.scheduler || 'normal',
      denoise: 1, model: modelRef, positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0]
    }
  }
  wf['5'] = { class_type: 'EmptyLatentImage', inputs: { width: sz.w, height: sz.h, batch_size: Math.max(1, Math.min(8, +(batch || 1))) } }
  wf['6'] = { class_type: 'CLIPTextEncode', inputs: { text: pos, clip: clipRef } }
  wf['7'] = { class_type: 'CLIPTextEncode', inputs: { text: neg, clip: clipRef } }
  wf['8'] = { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: vaeRef } }
  wf['9'] = { class_type: 'SaveImage', inputs: { filename_prefix: 'wb_v2', images: ['8', 0] } }
  cfxAppendPass2(wf, profile, '3', '9')
  return wf
}
