import {
  CFX_MOSS31_SEL, cfxHasPass2, cfxIndependentPass, cfxIsUpscaleSampler,
  cfxPass2Config, cfxSlgValue, cfxWfLoras,
} from '../comfy/workflow'
import type { Workflow, WorkflowNode } from '../comfy/workflow'
import type { Lora, SecondPass } from '../types/config'

interface ImageFile {
  name: string
  w?: number
  h?: number
}

export interface PromptMetadata {
  png: 1
  seed?: number
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  pos?: string
  neg?: string
  w?: number
  h?: number
  base?: string
  loras: Lora[]
  directSlg?: SecondPass['firstSlg']
  pass2?: SecondPass
  pass2Moss?: boolean
  sampleStage?: 0 | 1 | 2 | 'direct'
  firstOutput?: boolean
}

function pngDec(u8: Uint8Array, latin = false) {
  try { return new TextDecoder(latin ? 'latin1' : 'utf-8').decode(u8) } catch { return '' }
}

function findTextNode(wf: Workflow, linkId: unknown, depth: number): WorkflowNode | null {
  if (!Array.isArray(linkId) || depth > 6) return null
  const node = wf[linkId[0]]
  if (!node || !node.inputs) return null
  if (typeof node.inputs.text === 'string') return node
  const keys = ['clip', 'model', 'positive', 'negative', 'conditioning']
  for (const k of keys) {
    if (Array.isArray(node.inputs[k])) {
      const r = findTextNode(wf, node.inputs[k], depth + 1)
      if (r) return r
    }
  }
  return null
}

function cfxSlgFromNode(node?: WorkflowNode) {
  if (node?.class_type !== 'SkipLayerGuidanceDiTSimple') return 0
  const { single_layers, start_percent, end_percent } = node.inputs || {}
  if (single_layers === '22' && start_percent === 0 && (end_percent === 0.5 || end_percent === 1)) return end_percent
  return cfxSlgValue({ layer: single_layers, start: Number(start_percent) * 100, end: Number(end_percent) * 100 }, 0)
}

function cfxPass2Meta(wf: Workflow): Partial<PromptMetadata> {
  if (!cfxHasPass2(wf)) {
    const meta: Partial<PromptMetadata> = wf?.['9']?._meta?.wbDirectSlg ? { directSlg: cfxSlgFromNode(wf['5']) } : {}
    if (wf?.['1']?._meta?.wbMossDetail) meta.base = CFX_MOSS31_SEL
    return meta
  }
  const moss = wf['8']?.class_type === 'EmptyFlux2LatentImage'
  const first = wf[moss ? '9' : '3']?.inputs
  const model = (n?: WorkflowNode) => n?._meta?.wbMossDetail ? CFX_MOSS31_SEL
    : n?.inputs?.unet_name ? 'unet:' + n.inputs.unet_name
      : n?.inputs?.ckpt_name ? 'ckpt:' + n.inputs.ckpt_name : ''
  const s = wf.p2_sample.inputs, flags = wf.p2_sample._meta || {}, scale = wf.p2_scale.inputs
  if (!s || !first || !scale) return {}
  const base = model(wf[moss ? '1' : '4'])
  const p = {
    enabled: true, saveFirst: !!wf.p2_first, sel: model(wf.p2_model) || (flags.followModel === false ? base : ''),
    clipType: wf.p2_clip?.inputs?.type, clip: wf.p2_clip?.inputs?.clip_name, vae: wf.p2_vae?.inputs?.vae_name,
    steps: s.steps, cfg: s.cfg, denoise: s.denoise, seed: flags.followSeed ? '' : s.seed,
    sampler: flags.followSampler ? '' : s.sampler_name, scheduler: flags.followScheduler ? '' : s.scheduler,
    method: scale.upscale_method, scale: scale.scale_by,
    firstShift: wf['2']?.inputs?.shift, firstSlg: cfxSlgFromNode(wf['5']),
    shift: wf.p2_clip || flags.followShift ? '' : (wf.p2_flow || wf['2'])?.inputs?.shift,
    slg: wf.p2_clip || flags.followSlg ? '' : cfxSlgFromNode(wf.p2_flow ? wf.p2_slg : wf['5'])
  }
  return {
    pass2: cfxPass2Config({ pass2: p }), pass2Moss: moss,
    base, sampler: first.sampler_name as string, scheduler: first.scheduler as string
  }
}

function imageOutputStage(wf: Workflow, id: string) {
  const source = (link: unknown) => Array.isArray(link) ? link[0] as string : ''
  const src = source(wf?.[id]?.inputs?.images)
  if (!src) return 0
  if (cfxHasPass2(wf)) {
    if (src === 'p2_decode') return 2
    if (src === source(wf.p2_scale.inputs?.image)) return 1
    return 0
  }
  /* 直出只认空潜空间 → 采样 → 解码 → 保存，不能把未识别的图全当直出。 */
  const decode = wf[src], sampler = wf[source(decode?.inputs?.samples)]
  if (cfxIndependentPass(wf, sampler)) return 2
  const latent = wf[source(sampler?.inputs?.latent_image)]
  if (/^VAEDecode(Tiled)?$/.test(decode?.class_type)
    && /^(KSampler|SamplerCustomAdvanced)$/.test(sampler?.class_type)
    && /^Empty(Flux2)?LatentImage$/.test(latent?.class_type)) return 'direct'
  return 0
}

function savedImageStage(wf: Workflow, meta: PromptMetadata, file: ImageFile) {
  const outputs = Object.keys(wf).filter(id => wf[id]?.class_type === 'SaveImage')
  if (outputs.length === 1) return imageOutputStage(wf, outputs[0])
  const matches = outputs.filter(id => {
    const prefix = String(wf[id].inputs?.filename_prefix || '').split(/[\\/]/).pop()
    return prefix && file.name.startsWith(prefix + '_') && /^\d/.test(file.name.slice(prefix.length + 1))
  })
  if (matches.length === 1) return imageOutputStage(wf, matches[0])
  if (meta.pass2?.saveFirst && meta.w && meta.h && meta.pass2.scale > 1) {
    const w = Math.floor(meta.w / 16) * 16, h = Math.floor(meta.h / 16) * 16
    const w2 = Math.floor(Math.round(w * meta.pass2.scale) / 16) * 16
    const h2 = Math.floor(Math.round(h * meta.pass2.scale) / 16) * 16
    if (w2 !== w || h2 !== h) {
      if (file.w === w && file.h === h) return 1
      if (file.w === w2 && file.h === h2) return 2
    }
  }
  return 0
}

export function pngTextParse(u8: Uint8Array, size?: { w?: number; h?: number }) {
  const out: Record<string, string> = {}, SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (u8.length < 8) return { text: out, done: false }
  for (let i = 0; i < 8; i++) if (u8[i] !== SIG[i]) return { text: out, done: true }
  if (u8.length < 12) return { text: out, done: false }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  let p = 8
  while (p + 8 <= u8.length) {
    const len = dv.getUint32(p)
    const type = String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7])
    const s = p + 8, e = s + len
    if (type === 'IDAT' && out.prompt) return { text: out, done: true }
    if (e > u8.length) return { text: out, done: false }     /* 块还没收全，等下一段 */
    if (size && type === 'IHDR' && len === 13) {
      size.w = dv.getUint32(s)
      size.h = dv.getUint32(s + 4)
    }
    if (type === 'tEXt' || type === 'iTXt') {
      const body = u8.subarray(s, e)
      const z = body.indexOf(0)
      if (z > 0) {
        const key = pngDec(body.subarray(0, z), true)
        if (type === 'tEXt') {
          const t = pngDec(body.subarray(z + 1))
          out[key] = t.indexOf('\uFFFD') >= 0 ? pngDec(body.subarray(z + 1), true) : t
        } else if (!body[z + 1]) {                            /* 未压缩才解 */
          let q = z + 3
          let q2 = body.indexOf(0, q); q = q2 < 0 ? q : q2 + 1
          q2 = body.indexOf(0, q); q = q2 < 0 ? q : q2 + 1
          if (q <= body.length) out[key] = pngDec(body.subarray(q))
        }
      }
    }
    p = e + 4                                                /* 跳过 CRC */
    if (type === 'IEND') return { text: out, done: true }
  }
  return { text: out, done: false }
}

export function wfMetaOfPrompt(txt: string, file?: ImageFile) {
  let j = null
  try { j = JSON.parse(String(txt || '')) } catch { return null }
  const g: Workflow = (j && j.prompt) ? j.prompt : j                 /* 也有包一层 {prompt:{…}} 的 */
  if (!g || typeof g !== 'object' || Array.isArray(g) || Array.isArray(g.nodes)) return null
  const ids = Object.keys(g)
  const node = (id: string) => (g[id] && typeof g[id] === 'object' ? g[id] : null)
  const cls = (id: string) => String(node(id)?.class_type || '')
  const inp = (id: string) => node(id)?.inputs || {}
  const byCls = (re: RegExp) => ids.filter(id => re.test(cls(id)))
  const isNum = (v: unknown): v is number => typeof v === 'number' && isFinite(v)
  const pick = (re: RegExp) => {
    for (const id of byCls(re)) {
      const values = inp(id)
      for (const key of ['text', 'string', 'value']) {
        const value = values[key]
        if (typeof value === 'string' && value) return value
      }
    }
    return ''
  }

  const meta: PromptMetadata = { png: 1, loras: [] }
  /* ① 普通采样器（Anima / 内置最简图 / 自定义工作流都走这颗） */
  const kid = byCls(/^KSampler$/).filter(id => !cfxIsUpscaleSampler(g, id))[0]
  if (kid) {
    const s = inp(kid)
    if (isNum(s.seed)) meta.seed = s.seed
    if (isNum(s.steps)) meta.steps = s.steps
    if (isNum(s.cfg)) meta.cfg = s.cfg
    if (s.sampler_name) meta.sampler = String(s.sampler_name)
    if (s.scheduler) meta.scheduler = String(s.scheduler)
    const pt = findTextNode(g, s.positive, 0), nt = findTextNode(g, s.negative, 0)
    if (pt) meta.pos = String(pt.inputs.text || '')
    if (nt) meta.neg = String(nt.inputs.text || '')
  }
  /* ② Flux2 / MOSS：参数分在四处，KSampler 那圈一个都读不到 */
  if (!kid || !meta.pos) {
    const gid = byCls(/^CFGGuider$/)[0]
    if (gid) {
      const s = inp(gid)
      if (isNum(s.cfg) && meta.cfg == null) meta.cfg = s.cfg
      const pt = findTextNode(g, s.positive, 0), nt = findTextNode(g, s.negative, 0)
      if (pt && !meta.pos) meta.pos = String(pt.inputs.text || '')
      if (nt && !meta.neg) meta.neg = String(nt.inputs.text || '')
    }
    if (meta.seed == null) {
      const id = byCls(/^RandomNoise$/)[0]
      const seed = id && inp(id).noise_seed
      if (isNum(seed)) meta.seed = seed
    }
    if (meta.steps == null) {
      const id = byCls(/^(Flux2Scheduler|BasicScheduler)$/)[0]
      const steps = id && inp(id).steps
      if (isNum(steps)) meta.steps = steps
    }
    if (!meta.sampler) {
      const id = byCls(/^KSamplerSelect$/)[0]
      if (id && inp(id).sampler_name) meta.sampler = String(inp(id).sampler_name)
    }
  }
  /* ③ 兜底：整张图里再找一个带 text 的节点，免得自定义工作流换了节点名就什么都读不到 */
  if (!meta.pos) meta.pos = pick(/^CLIPTextEncode/)
  /* ④ 尺寸 / 底模 / LoRA */
  const szId = byCls(/^EmptyFlux2LatentImage$/)[0] || byCls(/^EmptyLatentImage$/)[0]
    || ids.find(id => isNum(inp(id).width) && isNum(inp(id).height))
  if (szId) { meta.w = inp(szId).width as number; meta.h = inp(szId).height as number }
  const uid = byCls(/^UNETLoader$/)[0], cid = byCls(/^CheckpointLoaderSimple$/)[0]
  if (uid && inp(uid).unet_name) meta.base = 'unet:' + inp(uid).unet_name
  else if (cid && inp(cid).ckpt_name) meta.base = 'ckpt:' + inp(cid).ckpt_name
  meta.loras = cfxWfLoras(JSON.stringify(g))   /* 和出图时同一套抽取：LoraLoader / LoraStack 都认 */
  Object.assign(meta, cfxPass2Meta(g))
  if (file) {
    meta.sampleStage = savedImageStage(g, meta, file)
    meta.firstOutput = meta.sampleStage === 1
  }
  return meta.pos || meta.loras.length || meta.sampleStage ? meta : null
}
