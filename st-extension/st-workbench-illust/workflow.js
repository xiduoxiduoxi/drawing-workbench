import { normalizeDraw, parseWorkflow, weight } from './presets.js';

// 与工作台导出的模型标识及节点编号一致。工作流只由调用参数决定。
export const CFX_MOSS31_SEL = 'merge:moss_image_sft_detail';
function selMode(sel = '') {
  if (sel === CFX_MOSS31_SEL) return { mode: 'unet', name: CFX_MOSS31_BASE, detail: true };
  const [, mode, name] = /^(?:(unet|ckpt):)?(.*)$/.exec(sel);
  return { mode: mode || 'ckpt', name };
}

function loraChain(wf, model, clip, layers, start) {
  for (const l of layers) {
    const id = l.primary ? 'charLora' : 'lora' + start++;
    const w = weight(l.w);
    wf[id] = { class_type: 'LoraLoader', inputs: {
      model, clip, lora_name: l.name, strength_model: w, strength_clip: weight(l.c, w) } };
    model = [id, 0];
    clip = [id, 1];
  }
  return { modelRef: model, clipRef: clip };
}
const CFX_MOSS31_BASE = 'IMG_00031\\moss_image_base_int8_convrot.safetensors';
const CFX_MOSS31_SFT = 'moss_image_sft_bf16.safetensors';

function cfxSlgValue(v, fallback) {
  if (['0','0.5','1'].includes(String(v))) return +v;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fallback;
  const clamp = (x, def, lo, hi) => Number.isFinite(+x) ? Math.max(lo, Math.min(hi, +x)) : def;
  const layer = Math.round(clamp(v.layer, 22, 0, 41));
  const start = Math.round(clamp(v.start, 0, 0, 99.9) * 10);
  const end = Math.round(clamp(v.end, 100, 0.1, 100) * 10);
  return { layer, start: start / 10, end: Math.max(start + 1, end) / 10 };
}
function cfxDirectSlg(c) {
  return cfxSlgValue(c.directSlg, c.accel === false ? 0.5 : 0);
}
function cfxSlgParams(v) {
  if (!v) return null;
  const { layer, start, end } = typeof v === 'object' ? v : { layer: 22, start: 0, end: v * 100 };
  return { double_layers: '', single_layers: String(layer), start_percent: start / 100, end_percent: end / 100 };
}
function cfxPass2Config(c) {
  const p = c.pass2 || {};
  const num = (k, def, min, max, integer = false) => {
    const v = p[k];
    if (v == null || String(v).trim() === '' || !Number.isFinite(+v)) return def;
    return Math.min(max, Math.max(min, integer ? Math.round(+v) : +v));
  };
  return {
    // 酒馆代理取首个输出，二采只接最终解码节点。
    sel: String(p.sel || ''), sampler: String(p.sampler || ''), scheduler: String(p.scheduler || ''),
    steps: num('steps', 30, 1, 150, true), cfg: num('cfg', 3, 0, 30),
    seed: num('seed', '', 0, Number.MAX_SAFE_INTEGER, true),
    denoise: num('denoise', 0.6, 0.01, 1), scale: num('scale', 1.5, 1, 8),
    method: ['lanczos','bicubic','bilinear','area','nearest-exact'].includes(p.method) ? p.method : 'lanczos',
    firstShift: num('firstShift', 5, 0.01, 100), shift: num('shift', '', 0.01, 100),
    firstSlg: cfxSlgValue(p.firstSlg, cfxDirectSlg(c)), slg: cfxSlgValue(p.slg, '')
  };
}
function cfxPass2Active(c) {
  return c.pass2?.enabled === true && !c.krea2 && c.arch !== 'workflowReplay' && !String(c.workflow || '').trim();
}

function cfxSlgNode(model, value) {
  return { class_type: 'SkipLayerGuidanceDiTSimple', inputs: { model, ...cfxSlgParams(value) } };
}
/* 复用一采的文本条件和 VAE。同底模、同采样配置直接复用模型输出。
   换底模时只在新模型上挂一次有效的模型权重，CLIP 已在一采链中处理。 */
function cfxAppendPass2(wf, profile, sampleId, saveId) {
  const c = profile.comfy;
  if (!cfxPass2Active(c)) return;
  const p = cfxPass2Config(c), moss = c.arch === 'mossSft';
  const first = wf[sampleId].inputs, save = wf[saveId].inputs;
  const image = save.images, vae = wf[image[0]].inputs.vae;
  const add = (id, class_type, inputs) => {
    wf[id] = { class_type, inputs };
    return [id, 0];
  };
  const sel = p.sel || c.sel, other = !!p.sel && sel.replaceAll('\\', '/') !== String(c.sel).replaceAll('\\', '/');
  const shift = p.shift === '' ? p.firstShift : p.shift;
  const slg = p.slg === '' ? p.firstSlg : p.slg;
  let model = first.model;
  const sameSlg = slg === p.firstSlg || JSON.stringify(cfxSlgParams(slg)) === JSON.stringify(cfxSlgParams(p.firstSlg));
  if (other || (moss && (shift !== p.firstShift || !sameSlg))) {
    const m = selMode(sel);
    if (other) {
      if (!m.name || !['unet','ckpt'].includes(m.mode) || (moss && m.mode !== 'unet')) {
        throw new Error('二采底模类型不匹配：' + sel);
      }
      if (moss && m.detail) model = cfxMossDetailModel(wf, 'p2_model');
      else model = m.mode === 'unet'
        ? add('p2_model', 'UNETLoader', { unet_name: m.name, weight_dtype: 'default' })
        : add('p2_model', 'CheckpointLoaderSimple', { ckpt_name: m.name });
    } else model = ['1', 0];
    if (moss) {
      model = add('p2_flow', 'ModelSamplingAuraFlow', { model, shift, sampling: 'flow' });
      if (slg) {
        wf.p2_slg = cfxSlgNode(model, slg);
        model = ['p2_slg', 0];
      }
    }
    const chain = [];
    for (let n = wf[first.model[0]]; n?.class_type === 'LoraLoader'; n = wf[n.inputs.model[0]]) {
      chain.push(n.inputs);
    }
    chain.reverse().forEach(({ lora_name, strength_model }, i) => {
      model = add('p2_lora' + i, 'LoraLoaderModelOnly', { model, lora_name, strength_model });
    });
  }
  const pixels = add('p2_scale', 'ImageScaleBy', { image, upscale_method: p.method, scale_by: p.scale });
  const latent_image = add('p2_encode', 'VAEEncode', { pixels, vae });
  const samples = add('p2_sample', 'KSampler', {
    model, latent_image, positive: first.positive, negative: first.negative,
    steps: p.steps, cfg: p.cfg, denoise: p.denoise, seed: p.seed === '' ? first.seed : p.seed,
    sampler_name: p.sampler || first.sampler_name, scheduler: p.scheduler || first.scheduler
  });
  wf.p2_sample._meta = { title: '二采', followModel: !p.sel, followSeed: p.seed === '', followSampler: !p.sampler,
    followScheduler: !p.scheduler, followShift: p.shift === '', followSlg: p.slg === '' };
  save.images = add('p2_decode', 'VAEDecode', { samples, vae });
}
/* IMG_00031 的 SFT-detail，按 PNG 的 merge_info 中实际生效的 51 组系数。
   原生 ModelMergeMOSSImage 的输入值是 model1（Base）占比。
   model2 用同架构 BF16，避开原生 get_key_patches 读取 INT8 的 weight_scale 失败。 */
function cfxMossDetailModel(wf, id) {
  const load = (suffix, name) => {
    const key = id + suffix;
    wf[key] = { class_type: 'UNETLoader', inputs: { unet_name: name, weight_dtype: 'default' } };
    return [key, 0];
  };
  const inputs = {
    model1: load('_base', CFX_MOSS31_BASE), model2: load('_sft', CFX_MOSS31_SFT),
    'video_embedder.': 0.70, 'text_embedder.proj.': 0.70,
    'text_embedder.blocks.0.': 0.76, 'text_embedder.blocks.1.': 0.76,
    'time_embedding.': 0.64, 'shared_block_modulation.': 0.70,
    'final_norm_video.': 0.70, 'final_linear_video.': 0.50, 'video_head_modulation.': 0.70
  };
  let layer = 0;
  for (const [limit, base] of [[8,0.75], [14,0.68], [22,0.50], [30,0.35], [36,0.20], [42,0.10]]) {
    while (layer < limit) inputs['layers.' + layer++ + '.'] = base;
  }
  wf[id] = { class_type: 'ModelMergeMOSSImage', inputs, _meta: { title: 'SFT-detail', wbMossDetail: true } };
  return [id, 0];
}
function cfxMossSftGraph(pos, neg, seed, opts, profile) {
  const pass = cfxPass2Active(profile.comfy) ? cfxPass2Config(profile.comfy) : null;
  const firstSlg = pass ? pass.firstSlg : cfxDirectSlg(profile.comfy);
  const sz = opts;
  const m = selMode(profile.comfy.sel);
  if (profile.comfy.sel && m.mode !== 'unet') throw new Error('MOSS 一采底模需要选择 UNET');
  const wf = {
    '1': { class_type: 'UNETLoader', inputs: {
      unet_name: m.mode === 'unet' ? m.name : 'moss_image_sft_int8_convrot.safetensors', weight_dtype: 'default' } },
    '2': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: pass?.firstShift ?? 5, sampling: 'flow' } },
    '3': { class_type: 'CLIPLoader', inputs: {
      clip_name: profile.comfy.clip || 'qwen3.5_9b_int8_convrot.safetensors',
      type: profile.comfy.clipType || 'moss_image', device: 'default' } },
    '4': { class_type: 'VAELoader', inputs: { vae_name: profile.comfy.vae || 'flux2-vae.safetensors' } }
  };
  if (m.detail) cfxMossDetailModel(wf, '1');
  let modelRef = ['2', 0];
  /* 未设置时维持原速档前 50% 跳过单流层 22、加速档关闭。 */
  if (firstSlg) {
    wf['5'] = cfxSlgNode(modelRef, firstSlg);
    modelRef = ['5', 0];
  }
  const chain = loraChain(wf, modelRef, ['3', 0], opts.layers, 20);
  modelRef = chain.modelRef;
  const clipRef = chain.clipRef;
  wf['6'] = { class_type: 'CLIPTextEncode', inputs: { text: pos, clip: clipRef } };
  wf['7'] = { class_type: 'CLIPTextEncode', inputs: { text: neg, clip: clipRef } };
  wf['8'] = { class_type: 'EmptyFlux2LatentImage', inputs: {
    width: sz.w, height: sz.h, batch_size: 1 } };
  wf['9'] = { class_type: 'KSampler', inputs: {
    seed, steps: profile.params.steps, cfg: profile.params.cfg,
    sampler_name: profile.comfy.sampler || 'euler', scheduler: profile.comfy.scheduler || 'sgm_uniform', denoise: 1,
    model: modelRef, positive: ['6', 0], negative: ['7', 0], latent_image: ['8', 0] } };
  wf['10'] = { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['4', 0] } };
  wf['11'] = { class_type: 'SaveImage', inputs: { filename_prefix: 'st_illust', images: ['10', 0] } };
  if (!pass && profile.comfy.directSlg != null) wf['9']._meta = { title: '一采', wbDirectSlg: true };
  if (profile.comfy.krea2 === true) cfxAppendKrea2(wf, pos, seed);
  else cfxAppendPass2(wf, profile, '9', '11');
  return wf;
}
/* Workflow-54：MOSS 与 Krea 2 的潜空间不同，先解码成像素，再用 Qwen VAE 编码。
   二采单独编码相同正向，负向置零；首采 LoRA 和角色 LoRA 不跨模型。 */
function cfxAppendKrea2(wf, pos, seed) {
  const add = (id, class_type, inputs) => {
    wf[id] = { class_type, inputs };
    return [id, 0];
  };
  const model = add('k2_model', 'UNETLoader', {
    unet_name: 'krea2turbo_INT8_comfyfixed.safetensors', weight_dtype: 'default'
  });
  const standard = 'qwen3vl_4b_int8_convrot.safetensors';
  const clip = add('k2_clip', 'CLIPLoader', {
    clip_name: standard,
    type: 'krea2', device: 'default'
  });
  const vae = add('k2_vae', 'VAELoader', { vae_name: 'qwen_image_vae.safetensors' });
  const encoded = add('k2_encode', 'VAEEncode', { pixels: wf['11'].inputs.images, vae });
  const latent_image = add('k2_up', 'LatentUpscaleBy', {
    samples: encoded, upscale_method: 'bicubic', scale_by: 1.5
  });
  const positive = add('k2_pos', 'CLIPTextEncode', { clip, text: pos });
  const negative = add('k2_neg', 'ConditioningZeroOut', { conditioning: positive });
  const samples = add('k2_sample', 'KSamplerAdvanced', {
    model, positive, negative, latent_image, noise_seed: seed, add_noise: 'enable',
    steps: 8, start_at_step: 2, end_at_step: 8, cfg: 1, sampler_name: 'euler',
    scheduler: 'beta', return_with_leftover_noise: 'disable'
  });
  wf['11'].inputs.images = add('k2_decode', 'VAEDecode', { samples, vae });
}

function defWorkflow(pos, neg, seed, opts, profile) {
  if (profile.comfy.arch === 'mossSft') return cfxMossSftGraph(pos, neg, seed, opts, profile);
  const m = selMode(profile.comfy.sel);
  const unet = m.mode === 'unet';
  const wf = {};
  let clip = ['4', 1], vaeRef = ['4', 2];
  if (unet) {
    wf['4'] = { class_type: 'UNETLoader', inputs: { unet_name: m.name || '', weight_dtype: 'default' } };
  } else {
    wf['4'] = { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: m.name || '' } };
  }
  if (unet || profile.comfy.clip) {
    wf['11'] = { class_type: 'CLIPLoader', inputs: { clip_name: profile.comfy.clip || '', type: profile.comfy.clipType || 'qwen_image' } };
    clip = ['11', 0];
  }
  if (unet || profile.comfy.vae) {
    wf['12'] = { class_type: 'VAELoader', inputs: { vae_name: profile.comfy.vae || '' } };
    vaeRef = ['12', 0];
  }
  const sz = opts;
  const { modelRef, clipRef } = loraChain(wf, ['4', 0], clip, opts.layers, 0);
  wf['3'] = { class_type: 'KSampler', inputs: {
    seed: seed, steps: profile.params.steps, cfg: profile.params.cfg,
    sampler_name: profile.comfy.sampler || 'euler_ancestral', scheduler: profile.comfy.scheduler || 'normal',
    denoise: 1, model: modelRef, positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } };
  wf['5'] = { class_type: 'EmptyLatentImage', inputs: { width: sz.w, height: sz.h, batch_size: 1 } };
  wf['6'] = { class_type: 'CLIPTextEncode', inputs: { text: pos, clip: clipRef } };
  wf['7'] = { class_type: 'CLIPTextEncode', inputs: { text: neg, clip: clipRef } };
  wf['8'] = { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: vaeRef } };
  wf['9'] = { class_type: 'SaveImage', inputs: { filename_prefix: 'st_illust', images: ['8', 0] } };
  cfxAppendPass2(wf, profile, '3', '9');
  return wf;
}

function cfxIsSeedvrSampler(out, id) {
  let ref = ((out[id] || {}).inputs || {}).model;
  for (let d = 0; d < 6 && Array.isArray(ref); d++) {
    const m = out[ref[0]];
    if (!m) return false;
    const cls = String(m.class_type || '');
    if (/^UNETLoader$/.test(cls)) return /seedvr/i.test(String((m.inputs || {}).unet_name || ''));
    if (/checkpointloader/i.test(cls)) return false;
    ref = (m.inputs || {}).model;
  }
  return false;
}
function cfxIsUpscaleSampler(out, id) {
  if (id === 'p2_sample' && cfxHasPass2(out)) return true;
  const inp = (out[id] || {}).inputs || {};
  /* 两段式精修：denoise < 1 且 latent 来自潜空间放大，或来自「VAEDecode → 像素放大 → VAEEncode」链路 = 第二段重绘，参数由图里写死 */
  const lat = inp.latent_image;
  if (Array.isArray(lat) && +inp.denoise < 1) {
    const src = out[lat[0]];
    const cls = src && String(src.class_type || '');
    if (/^(LatentUpscaleBy|LatentUpscale)$/.test(cls || '')) return true;
    if (/^VAEEncode/i.test(cls || '')) {
      let ref = (src.inputs || {}).pixels, sawScale = false;
      for (let d = 0; d < 8 && Array.isArray(ref); d++) {
        const n = out[ref[0]];
        if (!n) break;
        const c = String(n.class_type || '');
        if (/^(ImageScale|ImageScaleBy|ImageUpscaleWithModel)$/.test(c)) sawScale = true;
        if (/^VAEDecode/i.test(c)) return sawScale;
        const ni = n.inputs || {};
        ref = Array.isArray(ni.image) ? ni.image : (Array.isArray(ni.images) ? ni.images : null);
      }
    }
  }
  return cfxIsSeedvrSampler(out, id);
}
function findTextNode(wf, linkId, depth) {
  if (!linkId || depth > 6) return null;
  const node = wf[linkId[0]];
  if (!node || !node.inputs) return null;
  if (typeof node.inputs.text === 'string') return node;
  const keys = ['clip', 'model', 'positive', 'negative', 'conditioning'];
  for (const k of keys) {
    if (Array.isArray(node.inputs[k])) {
      const r = findTextNode(wf, node.inputs[k], depth + 1);
      if (r) return r;
    }
  }
  return null;
}
/* 内置图写入自定义框后，保留独立的 K2 模型、采样参数与负向置零。 */
function cfxHasK2Stage(wf) {
  return wf.k2_sample?.class_type === 'KSamplerAdvanced' && wf.k2_clip?.inputs?.type === 'krea2';
}
function cfxHasPass2(wf) {
  return wf?.p2_sample?.class_type === 'KSampler' && wf.p2_encode?.class_type === 'VAEEncode'
    && wf.p2_scale?.class_type === 'ImageScaleBy' && wf.p2_decode?.class_type === 'VAEDecode';
}

function cfxInjectCharLora(out, clOverride) {
  if (!out || typeof out !== 'object') return 0;
  const cl = clOverride;
  if (!cl) return 0;
  const wantKey = String(cl.name).replace(/\\/g, '/').toLowerCase();
  const ids = Object.keys(out);
  let updated = 0;
  ids.forEach(id => {
    const nd = out[id];
    if (!nd || !nd.inputs) return;
    const cls = String(nd.class_type || '');
    if (/^LoraLoader/i.test(cls) && typeof nd.inputs.lora_name === 'string'
        && nd.inputs.lora_name.replace(/\\/g, '/').toLowerCase() === wantKey) {
      nd.inputs.strength_model = cl.w;
      if ('strength_clip' in nd.inputs) nd.inputs.strength_clip = cl.w;
      updated++;
    }
  });
  if (updated) return updated;

  const used = new Set(ids);
  const free = p => { let i = 0, s = p; while (used.has(s)) { i++; s = p + i; } used.add(s); return s; };

  const pickTargets = re => ids.filter(id => {
    if (id === 'k2_sample' && cfxHasK2Stage(out)) return false;
    const nd = out[id];
    if (!nd || !nd.inputs || !Array.isArray(nd.inputs.model)) return false;
    const cls = String(nd.class_type || '');
    if (!re.test(cls) || /KSamplerSelect/i.test(cls) || cfxIsSeedvrSampler(out, id)) return false;
    return true;
  });
  const collectClipUsers = (link, found, seen, depth, wired) => {
    if (!Array.isArray(link) || depth > 8) return;
    const nid = String(link[0]);
    if (seen.has(nid)) return;
    seen.add(nid);
    const nd = out[nid];
    if (!nd || !nd.inputs) return;
    if (Array.isArray(nd.inputs.clip)) {
      if (!wired.has(nid)) found.add(nid);
      return;
    }
    ['positive', 'negative', 'conditioning', 'conditioning_1', 'conditioning_2', 'conditioning_to', 'conditioning_from'].forEach(k => {
      if (Array.isArray(nd.inputs[k])) collectClipUsers(nd.inputs[k], found, seen, depth + 1, wired);
    });
  };
  const reachesAny = (startId, forbidSet) => {
    const vis = new Set(), stk = [String(startId)];
    while (stk.length) {
      const cur = stk.pop();
      if (forbidSet.has(cur)) return true;
      if (vis.has(cur)) continue;
      vis.add(cur);
      const inp = (out[cur] && out[cur].inputs) || {};
      Object.keys(inp).forEach(k => {
        const v = inp[k];
        if (Array.isArray(v) && v.length >= 1) stk.push(String(v[0]));
      });
    }
    return false;
  };
  let targets = pickTargets(/^(?:KSampler|KSamplerAdvanced|SamplerCustom|CFGGuider|BasicGuider|DualCFGGuider)$/i);
  if (!targets.length) targets = pickTargets(/Sampler|Guider/i);
  if (targets.length) {
    const groups = new Map();
    targets.forEach(id => {
      const src = out[id].inputs.model;
      const k = JSON.stringify(src);
      if (!groups.has(k)) groups.set(k, { src, ids: [] });
      groups.get(k).ids.push(id);
    });
    const wiredClip = new Set();
    groups.forEach(({ src, ids: gIds }) => {
      const nid = free('charLora');
      const clipUsers = new Set(), seen = new Set();
      gIds.forEach(tid => {
        const ti = (out[tid] && out[tid].inputs) || {};
        ['positive', 'negative', 'conditioning'].forEach(k => collectClipUsers(ti[k], clipUsers, seen, 0, wiredClip));
      });
      const clipSrcs = new Map();
      clipUsers.forEach(cid => {
        const cs = out[cid].inputs.clip;
        clipSrcs.set(JSON.stringify(cs), cs);
      });
      if (clipSrcs.size === 1 && !reachesAny(src[0], clipUsers)) {
        const clipSrc = clipSrcs.values().next().value;
        out[nid] = { class_type: 'LoraLoader', inputs: {
          model: src, clip: clipSrc, lora_name: cl.name, strength_model: cl.w, strength_clip: cl.w } };
        clipUsers.forEach(cid => {
          out[cid].inputs.clip = [nid, 1];
          wiredClip.add(cid);
        });
      } else {
        out[nid] = { class_type: 'LoraLoaderModelOnly', inputs: { model: src, lora_name: cl.name, strength_model: cl.w } };
      }
      gIds.forEach(tid => { out[tid].inputs.model = [nid, 0]; });
    });
    return groups.size;
  }

  const loaderId = ids.find(id => {
    const nd = out[id] || {}, cls = String(nd.class_type || ''), inp = nd.inputs || {};
    if (/^UNETLoader$/.test(cls)) return !/seedvr/i.test(String(inp.unet_name || ''));
    return /^CheckpointLoaderSimple$/.test(cls);
  });
  if (!loaderId) return 0;
  const nid = free('charLora');
  let rewired = 0;
  ids.forEach(id => {
    const inp = (out[id] || {}).inputs || {};
    Object.keys(inp).forEach(k => {
      const v = inp[k];
      if (Array.isArray(v) && String(v[0]) === String(loaderId) && +v[1] === 0) {
        inp[k] = [nid, 0];
        rewired++;
      }
    });
  });
  if (!rewired) return 0;
  out[nid] = { class_type: 'LoraLoaderModelOnly', inputs: { model: [loaderId, 0], lora_name: cl.name, strength_model: cl.w } };
  return 1;
}

function applyPlaceholders(inputs, values) {
  for (const [key, value] of Object.entries(inputs)) {
    if (typeof value !== 'string' || !value.includes('%')) continue;
    const whole = /^%(\w+)%$/.exec(value)?.[1].toLowerCase();
    inputs[key] = whole && Object.hasOwn(values, whole) ? values[whole]
      : value.replace(/%(\w+)%/g, (raw, name) => Object.hasOwn(values, name.toLowerCase()) ? values[name.toLowerCase()] : raw);
  }
}

function injectWorkflow(wf, o, c, roles) {
  const m = selMode(c.sel);
  const values = {
    model_name: m.name, unet_name: m.name, ckpt_name: m.name, checkpoint: m.name, model: m.name,
    vae: c.vae, vae_name: c.vae, clip: c.clip, clip_name: c.clip,
    prompt: o.pos, positive: o.pos, positive_prompt: o.pos, negative_prompt: o.neg, negative: o.neg,
    seed: o.seed, noise_seed: o.seed, steps: o.steps, cfg: o.cfg, cfg_scale: o.cfg,
    sampler_name: o.sampler, sampler: o.sampler, scheduler: o.scheduler,
    width: o.w, height: o.h, batch: 1, batch_size: 1, denoise: 1,
  };
  const protectedIds = new Set();
  for (const n of Object.values(wf)) {
    if (n.class_type === 'ModelMergeMOSSImage') {
      protectedIds.add(n.inputs.model1?.[0]);
      protectedIds.add(n.inputs.model2?.[0]);
    }
  }
  const text = (link, value) => {
    const node = findTextNode(wf, link, 0);
    if (node && !/%(?:prompt|positive|positive_prompt|negative|negative_prompt)%/i.test(node.inputs.text)) {
      node.inputs.text = value;
    }
  };
  delete wf.p2_first;
  for (const [id, { class_type: type, inputs, _meta }] of Object.entries(wf)) {
    if (id.startsWith('k2_') && cfxHasK2Stage(wf)) {
      if (id === 'k2_sample') {
        inputs.noise_seed = o.seed;
        text(inputs.positive, o.pos);
      }
      continue;
    }
    if (id.startsWith('p2_') && cfxHasPass2(wf)) {
      if (id === 'p2_sample') {
        if (_meta?.followSeed) inputs.seed = o.seed;
        if (_meta?.followSampler && c.sampler) inputs.sampler_name = c.sampler;
        if (_meta?.followScheduler && c.scheduler) inputs.scheduler = c.scheduler;
      }
      continue;
    }
    if (/^(?:KSampler(?!Select)|SamplerCustom|CFGGuider|BasicGuider|DualCFGGuider|RandomNoise|Flux2Scheduler|BasicScheduler|KSamplerSelect)/i.test(type)) {
      if (cfxIsUpscaleSampler(wf, id)) continue;
      for (const key of ['seed', 'noise_seed', 'steps', 'cfg', 'denoise']) {
        if (key in inputs && !Array.isArray(inputs[key])) inputs[key] = values[key];
      }
      if ('sampler_name' in inputs && c.sampler) inputs.sampler_name = c.sampler;
      if ('scheduler' in inputs && c.scheduler) inputs.scheduler = c.scheduler;
      text(inputs.positive || inputs.conditioning, o.pos);
      text(inputs.negative, o.neg);
    }
    if ('width' in inputs && 'height' in inputs) {
      inputs.width = o.w;
      inputs.height = o.h;
      if ('batch_size' in inputs) inputs.batch_size = 1;
    }
    if (protectedIds.has(id)) continue;
    if (type === 'UNETLoader' && m.mode === 'unet' && m.name && !/seedvr/i.test(inputs.unet_name)) {
      if (m.detail) cfxMossDetailModel(wf, id);
      else inputs.unet_name = m.name;
    }
    if (type === 'CheckpointLoaderSimple' && m.mode === 'ckpt' && m.name) inputs.ckpt_name = m.name;
    if (type === 'CLIPLoader') {
      if (c.clip) inputs.clip_name = c.clip;
      if (c.clipType) inputs.type = c.clipType;
    }
    if (type === 'VAELoader' && c.vae) inputs.vae_name = c.vae;
  }
  for (const n of Object.values(wf)) applyPlaceholders(n.inputs, values);
  for (const role of roles) cfxInjectCharLora(wf, role);
  return wf;
}

export function composePositive(caption = '', fixed) {
  const phrase = fixed?.pos?.trim();
  if (!phrase) return caption;
  if (['post', 'after', 'suffix'].includes(fixed.posAt ?? fixed.posPos)) return caption.endsWith(phrase) ? caption : caption + ', ' + phrase;
  return caption.startsWith(phrase) ? caption : phrase + ', ' + caption;
}

export function resolveCanvas(options, params) {
  return {
    width: +options.width || +params.w || +params.width || 1024,
    height: +options.height || +params.h || +params.height || 1024,
  };
}

// 传入的 negative 是最终负向词。换种重画不得再拼一次固定词或调用 AI。
export function buildWorkflow(preset, caption, negative, options = {}, seed = crypto.getRandomValues(new Uint32Array(1))[0]) {
  const profile = normalizeDraw(preset);
  const { comfy: c, params: q } = profile;
  const pos = composePositive(caption, profile.fixed);
  const neg = Array.isArray(negative) ? negative.join(', ') : negative || '';
  const { width, height } = resolveCanvas(options, q);
  const o = {
    pos, neg, seed, steps: q.steps, cfg: q.cfg, w: width, h: height,
    sampler: c.sampler || (c.arch === 'mossSft' ? 'euler' : 'euler_ancestral'),
    scheduler: c.scheduler || (c.arch === 'mossSft' ? 'sgm_uniform' : 'normal'),
  };
  const key = l => l.name.replaceAll('\\', '/').toLowerCase();
  const roles = new Map();
  for (const l of [options.char_lora, ...(options.add_loras || [])]) {
    if (l?.name && !roles.has(key(l))) roles.set(key(l), { name: l.name, w: weight(l.w) });
  }
  const custom = parseWorkflow(c.workflow);
  if (custom) return injectWorkflow(custom, o, c, roles.values());
  if (!c.sel && c.arch !== 'mossSft') throw new Error('missing_model');
  // 预设栈 → 其余角色 → 主角色。主角色与预设同名时只保留角色权重。
  const [first, ...others] = roles.values();
  o.layers = c.loras.filter(l => !l.off && !roles.has(key(l))).concat(others);
  if (first) o.layers.push({ ...first, primary: true });
  return defWorkflow(pos, neg, seed, o, profile);
}
