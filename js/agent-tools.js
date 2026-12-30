/* 查询与单次构图在副本上执行。只有明确的 preset_* 操作可持久化生图预设。 */
'use strict';

function agentPresetInfo(p) {
  const c = p.comfy || {};
  return { name: p.name, model: c.sel, arch: c.arch, custom: !!c.workflow, clip: c.clip,
    clip_type: c.clipType, vae: c.vae, sampler: c.sampler, scheduler: c.scheduler,
    steps: p.params?.steps, cfg: p.params?.cfg, accel: c.accel !== false,
    pass2: cfxPass2Active(c) ? cfxPass2Config(c) : null,
    loras: (c.loras || []).map(({name, w, c, off}) => ({name: accelPath(name), w, c, off})),
    fixed_positive: p.fixed?.pos, fixed_negative: p.fixed?.negOn ? p.fixed.neg : '' };
}

function agentProfile(o) {
  const saved = o.preset && cfg.cfx.presets.find(p => p.name === o.preset);
  if (o.preset && !saved) throw new Error('preset_not_found');
  const p = cfxSnap();
  p.preset = saved?.name ?? cfg.cfx.current ?? '';
  if (saved) {
    p.fixed = { ...p.fixed, ...saved.fixed, negOn: saved.fixed?.negOn !== false };
    p.comfy = { ...clone(saved.comfy || {}), sel: saved.comfy?.sel || p.comfy.sel };
    p.params = { ...p.params, ...saved.params };
  }
  const c = p.comfy;
  if (c.arch === 'workflowReplay' && c.workflow) throw new Error('workflow_replay');
  if (c.workflow && ['loras','add_loras','accel','vae','clip_type'].some(k => k in o)) {
    throw new Error('custom_workflow_override');
  }
  if (!c.workflow && c.arch !== 'mossSft' && 'accel' in o) throw new Error('moss_sft_required');
  if (!c.workflow && c.arch === 'mossSft' && o.model?.startsWith('ckpt:')) throw new Error('unet_required');
  if ((o.save_as || o.subdir) && !(cfg.save?.on && cfg.save.dir?.trim())) throw new Error('save_disabled');
  for (const key of ['sampler','scheduler','clip','vae','accel']) if (key in o) c[key] = o[key];
  c.sel = o.model ?? c.sel;
  c.clipType = o.clip_type ?? c.clipType;
  c.loras = (o.loras ?? c.loras ?? []).concat(o.add_loras || []);
  p.params.steps = o.steps ?? p.params.steps;
  p.params.cfg = o.cfg ?? p.params.cfg;
  p.fixed.pos = o.fixed_positive ?? p.fixed.pos;
  p.charLora = 'char_lora' in o ? o.char_lora : charLoraActive();
  p.lock = o.char_lock ?? cfg.charLock ?? '';
  p.size = o.width ? { w: o.width, h: o.height } : currentSize();
  p.seed = o.seed ?? (cfg.seedLock ? cfg.seed : 'random');
  return p;
}

function agentPresetWrite({ mode, name, renames, options = {} }) {
  // 先保存用户仍在编辑的旧面板，避免切换后防抖回写到另一套。
  saveCfx.flush();
  saveCfg.flush();
  const old = cfg.cfx, list = old.presets;
  const saved = store.get('cfg', null)?.cfx;
  if (saved && JSON.stringify(saved) !== JSON.stringify(old)) throw new Error('preset_changed');
  const names = new Set(list.map(p => p.name));
  if (names.size !== list.length) throw new Error('preset_name_conflict');
  let presets = list, current = old.current, apply = false;
  if (mode === 'preset_rename') {
    const changes = new Map(renames);
    for (const from of changes.keys()) if (!names.has(from)) throw new Error('preset_not_found');
    // 以原始列表同时计算所有新名字，支持互换和链式改名。
    presets = list.map(p => changes.has(p.name) ? { ...p, name: changes.get(p.name) } : p);
    current = changes.get(current) ?? current;
  } else if (mode === 'preset_create') {
    const source = options.preset ? list.find(p => p.name === options.preset) : cfxSnap();
    if (!source) throw new Error('preset_not_found');
    const copy = Object.keys(options).some(k => k !== 'preset') ? agentProfile(options) : source;
    const { fixed, comfy, params } = copy;
    presets = list.concat({ name, ...clone({ fixed, comfy, params }) });
  } else {
    const i = list.findIndex(p => p.name === name);
    if (i < 0) throw new Error('preset_not_found');
    if (mode === 'preset_delete') {
      if (list.length === 1) throw new Error('last_preset');
      presets = list.filter(p => p.name !== name);
      if (current === name) current = presets[Math.max(0, i - 1)].name;
    } else if (mode === 'preset_select') current = name;
    else throw new Error('invalid_mode');
    apply = current !== old.current;
  }
  if (new Set(presets.map(p => p.name)).size !== presets.length) throw new Error('preset_name_conflict');
  const previous = apply ? { fixed: cfg.fixed, comfy: cfg.comfy, params: cfg.params } : {};
  cfg.cfx = { ...old, presets, current };
  try {
    if (apply) {
      Object.assign(cfg, clone(previous));
      cfxApply(current, true);
    }
    saveCfg.cancel();
    if (!store.set('cfg', cfg)) throw new Error('preset_save_failed');
  } catch (e) {
    saveCfg.cancel();
    Object.assign(cfg, previous, { cfx: old });
    if (apply) {
      syncCfxForm();
      $('#steps').value = cfg.params.steps; $('#cfg').value = cfg.params.cfg;
      renderFinal();
    }
    throw e;
  }
  if (mode === 'preset_rename') cfxGallery.rename(renames);
  if (mode === 'preset_delete') cfxGallery.forget(name);
  renderCfxPresets(); renderCfxStat();
  return { current, names: presets.map(p => p.name) };
}

function agentGraphMeta(wf) {
  const m = wfMetaOfPrompt(JSON.stringify(wf)) || {};
  const inputs = cls => Object.values(wf).find(n => n?.class_type === cls)?.inputs || {};
  const clip = inputs('CLIPLoader');
  const role = wf.charLora?.inputs;
  return { positive: m.pos, negative: m.neg, settings: {
    seed: m.seed, width: m.w, height: m.h, steps: m.steps, cfg: m.cfg, model: m.base,
    sampler: m.sampler, scheduler: m.scheduler, clip: clip.clip_name, clip_type: clip.type,
    vae: inputs('VAELoader').vae_name, loras: m.loras || [],
    char_lora: role?.lora_name ? {name: role.lora_name, w: role.strength_model} : null,
    pass2: m.pass2 || null
  }};
}

async function agentPlan(p, shot, options, index) {
  if (!comfy.ok && !await comfyPing(true)) throw new Error('comfy_offline');
  const seed = p.seed === 'random' ? Math.floor(Math.random() * 1e15) : p.seed + index * (options.seed_step || 0);
  const o = { ...p.size, pos: shot.positive, neg: shot.negative, batch: 1, seed, steps: +p.params.steps,
    cfg: +p.params.cfg, sampler: p.comfy.sampler, scheduler: p.comfy.scheduler, charLora: p.charLora };
  const custom = parseCustomWorkflow(p.comfy.workflow || '');
  if (!custom && !p.comfy.sel && p.comfy.arch !== 'mossSft') throw new Error('model_required');
  const wf = custom ? injectWorkflow(custom, o, p) : defWorkflow(o.pos, o.neg, seed, 1, o, p);
  const left = await applyPlaceholders(wf, o, p);
  if (left.length) throw new Error(fmtLeftPh(left));
  const { fixes, issues } = await preflightWorkflow(wf);
  if (issues.length) throw new Error(fmtIssues(issues));
  const unchecked = [...new Set(Object.values(wf).map(node => node.class_type).filter(cls => !enumCache.get(cls)))];
  const { settings } = agentGraphMeta(wf);
  if (custom) {
    for (const key of ['model','sampler','scheduler','steps','cfg','width','height','seed','clip']) {
      if (!(key in options)) continue;
      const value = key === 'seed' ? seed : options[key];
      const matched = typeof value === 'string' ? normName(settings[key]) === normName(value) : settings[key] === value;
      if (!matched) throw new Error('workflow_ignored_' + key);
    }
  }
  return { ...o, wf, preset: p.preset, lock: p.lock, base: settings.model || p.comfy.sel, settings, fixes, unchecked,
    params: JSON.stringify(settings, null, 2) };
}

async function agentResources(kind) {
  const list = async (cls, key, prefix = '') => {
    const info = await objectInfo(cls);
    const spec = info?.input?.required?.[key] || info?.input?.optional?.[key];
    const values = Array.isArray(spec?.[0]) ? spec[0] : spec?.[1]?.options || spec || [];
    return values.filter(v => typeof v === 'string').map(v => prefix + v);
  };
  if (kind === 'models') {
    const a = await list('UNETLoader', 'unet_name', 'unet:');
    return a.concat(await list('CheckpointLoaderSimple', 'ckpt_name', 'ckpt:'));
  }
  const fields = { loras: ['LoraLoader','lora_name'], clips: ['CLIPLoader','clip_name'],
    clip_types: ['CLIPLoader','type'], vaes: ['VAELoader','vae_name'],
    samplers: ['KSampler','sampler_name'], schedulers: ['KSampler','scheduler'] };
  return list(...fields[kind]);
}

async function agentQuery({ mode, kind, image, query = '', offset = 0, limit = 20 }, snapshot) {
  if (mode === 'state') {
    const { w, h } = currentSize();
    return { ...snapshot(), rev_prompt_rev: '2026-12-30-v2', requirement: $('#req').value, linked: !!ST.reqLinked, manual: !!ST.override,
      moss: pdMoss(), context: cfg.ctx.current, ai_preset: cfg.ai.current, ai_model: cfg.ai.model,
      engine_preset: cfg.eng.current, save: !!(cfg.save?.on && cfg.save.dir?.trim()),
      settings: { ...agentPresetInfo(cfxSnap()), preset: cfg.cfx.current, width: w, height: h,
        seed: cfg.seedLock ? cfg.seed : 'random', char_lock: cfg.charLock, char_lora: charLoraActive() } };
  }
  if (mode === 'presets') return {
    current: cfg.cfx.current, drawing: cfg.cfx.presets.map(agentPresetInfo), contexts: Object.keys(cfg.ctx.presets || {}),
    ai: (cfg.ai.presets || []).map(({name, model, kind}) => ({name, model, kind})),
    engines: (cfg.eng.presets || []).map(({name, engine}) => ({name, engine}))
  };
  if (mode === 'comfy') {
    const r = await comfyFetch('/queue');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const q = await r.json();
    const ids = rows => (rows || []).map(row => row[1]).filter(id => typeof id === 'string');
    return { running: ids(q.queue_running), pending: ids(q.queue_pending) };
  }
  if (mode === 'inspect') {
    const t = await readPngText(image);
    if (!t.prompt) throw new Error('png_prompt_missing');
    const j = JSON.parse(t.prompt);
    const meta = agentGraphMeta(j.prompt || j);
    if (!meta.positive && !meta.settings.loras.length) throw new Error('png_prompt_missing');
    return meta;
  }
  let rows;
  if (mode === 'resources') rows = await agentResources(kind);
  else if (mode === 'search') {
    if (!query.trim()) throw new Error('empty_query');
    if (kind === 'moss') rows = searchMoss(query, '', 100000).filter(r => r.g !== '风格' && (cfg.nsfw || !r.nsfw));
    if (kind === 'tags') rows = searchTags(query, '', 100000, cfg.nsfw);
    if (kind === 'characters') rows = searchChars(query, 100000);
  } else if (mode === 'requests') {
    rows = REQ_HIS.map(({t, req, follow, res, lock}) => ({t, requirement: req, follow, excerpt: res, char_lock: lock}));
  } else if (mode === 'history') {
    rows = wbHistory.map(({t, urls, meta: m}) => ({
      t, requirement: m.req, char_lock: m.lock, positive: m.pos, negative: m.neg, seed: m.seed,
      width: m.w, height: m.h, steps: m.steps, cfg: m.cfg, model: m.base, loras: m.loras,
      images: urls.map((u, i) => ({url: shotImgUrl(u, m.saved?.[i], true, m.viewBase), path: m.saved?.[i] || null}))
    }));
  } else if (mode === 'files') {
    const dir = cfg.save?.dir?.trim();
    if (!dir) throw new Error('save_disabled');
    const d = await svcPost('/__wb_files', {dir, limit: 2000});
    if (!d.ok) throw new Error(d.error);
    rows = d.days.flatMap(day => day.files.map(f => ({name: f.name, rel: f.rel, size: f.size,
      date: day.date, url: svcBase() + f.full, thumb: svcBase() + f.thumb})));
  } else return null;
  if (mode !== 'search' && query) {
    const q = query.toLowerCase();
    rows = rows.filter(it => JSON.stringify(it).toLowerCase().includes(q));
  }
  return { total: rows.length, offset, items: rows.slice(offset, offset + limit) };
}
