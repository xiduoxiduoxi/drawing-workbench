/* =========================================================================
   js/gallery.js — 出图区、PNG 参数解析、灯箱预览回填、历史文件浏览与日志
   ========================================================================= */
'use strict';

/* ---------------- 出图区：逐张追加 ---------------- */
/* 这一张实际加载了哪些 LoRA：从最终提交的工作流里抽，所以「自定义工作流里写死的 LoRA」
   和「内置图按面板栈接上去的」都算数；工作流里一个都抽不到（纯文生图那种）才退回面板栈。
   灯箱靠它显示 LoRA ×权重，「回填 LoRA」也靠它把整栈搬回去。 */
function stackLoras(profile = cfg, cl = charLoraActive()) {
  const clKey = cl ? String(cl.name).replace(/\\/g, '/').toLowerCase() : '';
  const arr = (profile.comfy.loras || []).filter(l => l && l.name && !l.off && (!clKey || String(l.name).replace(/\\/g, '/').toLowerCase() !== clKey)).map(l => {
    const o = { name: l.name, w: loraW0(l.w) };
    if (l.c === 0 || l.c) o.c = loraW0(l.c);
    return o;
  });
  if (cl) arr.push({ name: cl.name, w: cl.w });
  return arr;
}
function shotLoras(wf, profile, cl) {
  let got = [];
  try { got = cfxWfLoras(JSON.stringify(wf || {})); } catch (e) { got = []; }
  return got.length ? got : stackLoras(profile, cl);
}
/* shotList 是「本次出图」的图池，灯箱靠它左右翻页；每张自带 meta，用来「回填提示词」 */
let shotList = [];
let shotBatchId = 0;
function syncStagePlaceholder() {
  $('#stagePh').classList.toggle('hidden', !!$('#imgs').childElementCount);
}
/* 生成中和排队卡按执行顺序靠左。新任务接在队尾，新成图放在队列之后。 */
function firstStageResult() {
  return $('#imgs > [data-shot], #imgs > .is-error');
}
function addJobCard(id, shot) {
  const card = document.createElement('figure');
  card.className = 'shot-job is-queued';
  card.dataset.qjob = id;
  card.innerHTML = '<div class="job-head"><strong></strong><button type="button" class="btn mini">取消</button></div>'
    + '<div class="job-summary"><span></span><span></span></div>'
    + '<div class="job-clock"></div><div class="progress"><i></i></div>';
  const summary = card.querySelector('.job-summary');
  summary.firstChild.textContent = [shot.label || shot.preset, shot.w + '×' + shot.h].filter(Boolean).join(' · ');
  summary.lastChild.textContent = 'seed ' + shot.seed;
  summary.title = summary.firstChild.textContent;
  card.querySelector('button').onclick = () => cancelGenJob(id);
  $('#imgs').insertBefore(card, firstStageResult());
  syncStagePlaceholder();
  return card;
}
function showJobError(card, message) {
  card.className = 'shot-job is-error';
  const error = document.createElement('div');
  error.className = 'job-error';
  error.textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'btn mini';
  close.textContent = '关闭';
  close.onclick = () => {
    card.remove();
    syncStagePlaceholder();
    if (!$('#imgs').childElementCount) setStage('还没开始', 0);
  };
  card.replaceChildren(error, close);
  $('#imgs').append(card);
}
function clearShots() {
  shotBatchId++;
  shotList = [];
  $$('#imgs [data-shot], #imgs .is-error').forEach(el => el.remove());
  $('#stageMsg').replaceChildren();
  syncStagePlaceholder();
  if (!$('#imgs .shot-job')) setStage('还没开始', 0);
}
function shotImgUrl(url, savedPath, preferLocal, viewBase) {
  /* 云端出图已自动保存到本机时，直接读本机 /__wb_img（秒开、免走隧道二次下载、切回本地或云端停机后仍可看） */
  const p = String(savedPath || '').trim();
  if (p && (preferLocal || (viewBase == null && comfyIsRemote(comfyRawUrl())))) {
    const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
    if (i > 0) {
      return svcBase() + '/__wb_img?dir=' + encodeURIComponent(p.slice(0, i))
        + '&path=' + encodeURIComponent(p.slice(i + 1));
    }
  }
  return (viewBase ?? comfyUrl()) + url;
}
function shotStageMeta(meta, index, count) {
  const stage = meta?.outputStages?.[index] ?? meta?.sampleStage ?? (meta?.pass2
    ? (meta.pass2.saveFirst && count === 2 && index === 0 ? 1 : 2) : 0);
  return stage ? { ...meta, sampleStage: stage, firstOutput: stage === 1 } : meta;
}
function sampleStageBadge(stage) {
  if (stage === 'direct') return '<span class="sample-stage" data-pass="direct">直出</span>';
  if (stage !== 1 && stage !== 2) return '';
  return `<span class="sample-stage" data-pass="${stage}">${stage === 1 ? '一采' : '二采'}</span>`;
}
function shotSeed(meta) {
  const second = meta?.sampleStage === 2 ? meta.pass2?.seed : null;
  return second != null && second !== '' ? second : meta?.seed;
}
function shotFigure(url, meta, i) {
  const sv = (meta && meta.savedPath) || '';
  const dl = !!(meta && meta.downloading);
  const full = dl ? '' : shotImgUrl(url, sv, meta?.remote, meta?.viewBase);
  const seedTxt = String(shotSeed(meta) ?? '');
  const took = (meta && meta.took) || 0;
  const lbl = (meta && meta.label) || '';      /* 随机组合时写着「角色 × 模板」 */
  const tip = [lbl, dl ? '后台下载中…' : (sv ? '已保存到 ' + sv : ''), took ? '耗时 ' + fmtSec(took) : '', seedTxt ? 'seed ' + seedTxt : '']
    .filter(Boolean).join(' · ');
  const body = dl
    ? `<div class="shot-wait"><span class="spin"></span>下载中…</div>`
    : `<img src="${esc(full)}" alt="结果 ${i + 1}" loading="lazy">`;
  return `<figure data-shot="${i}" title="${esc(tip)}">${body}${sampleStageBadge(meta?.sampleStage)}
      <figcaption>${lbl ? `<span class="lbl" title="${esc(lbl)}">${esc(lbl)}</span>` : ''}<span>#${i + 1}${took ? ' · ' + fmtSec(took) : ''}${dl ? ' · 下载中' : (sv ? ' · 已存' : '')}</span>
      <span class="sd" title="${esc(seedTxt)}">${esc(seedTxt)}</span></figcaption></figure>`;
}
/* 整组插到已有成图之前，共用插入点以保留一采、二采的顺序。 */
function appendShotGroup(urls, metaFor) {
  const before = firstStageResult();
  return urls.map((url, i) => appendShot(url, metaFor(i), before));
}
/* 编号按生成顺序递增，后台下载和对比仍然按这个编号查图。 */
function appendShot(url, meta, before = firstStageResult()) {
  meta = meta || {};
  shotList.push({ full: meta.downloading ? '' : shotImgUrl(url, meta.savedPath, meta.remote, meta.viewBase), meta });
  const i = shotList.length - 1;
  (before || $('#imgs')).insertAdjacentHTML(before ? 'beforebegin' : 'beforeend', shotFigure(url, meta, i));
  if (window.__WB_COMPARE_SYNC__?.compareMode) {
    markCompareFigure(before ? before.previousElementSibling : $('#imgs').lastElementChild, shotList[i].full);
  }
  $('#stagePh').classList.add('hidden');
  syncImgsMax();
  return i;
}
/* 只有清空成图才会重用下标。旧下载仍落盘、入历史，但不得回填重用的下标。 */
function finishShotDownload(batchId, idx, url, savedPath) {
  if (batchId !== shotBatchId) return;
  const item = shotList[idx];
  if (!item) return;
  item.meta.savedPath = savedPath || '';
  delete item.meta.downloading;
  item.full = shotImgUrl(url, item.meta.savedPath, item.meta.remote, item.meta.viewBase);
  const old = $(`#imgs figure[data-shot="${idx}"]`);
  if (old) old.outerHTML = shotFigure(url, item.meta, idx);
  if (window.__WB_COMPARE_SYNC__?.compareMode) renderComparePicks();
}
function renderImages(urls, info) {
  info = info || {};
  clearShots();
  appendShotGroup(urls, i => ({
    pos: ST.override || composeShot(), neg: composeNeg(true),
    seed: cfg.seed, w: currentSize().w, h: currentSize().h,
    steps: +cfg.params.steps, cfg: +cfg.params.cfg, sampler: cfg.comfy.sampler, scheduler: cfg.comfy.scheduler,
    loras: stackLoras(), base: cfg.comfy.sel, preset: info.preset,
    req: String(($('#req') && $('#req').value) || '').trim(), lock: String(cfg.charLock || '').trim(),
    took: info.took || 0, savedPath: (info.saved || [])[i] || ''
  }));
  $('#stageMsg').innerHTML = '';
}

/* ---------------- 历史文件：从 PNG 里把出图参数读回来 ----------------
   工作台的图都是从 ComfyUI /view 原样落盘的，而 ComfyUI 会把整条 API 工作流
   写进 PNG 的文本块（tEXt「prompt」）—— 所以历史文件其实记得提示词和 LoRA，
   只是浏览器这边一直没去读（旧代码在这里直接把三个回填按钮全禁掉了）。
   现在灯箱打开历史文件时顺手解析这块：提示词 / 参数 / LoRA 都能回填。
   ⚠️「需求」（左侧那框的中文原文）不在 PNG 里，历史图救不回来；
      只有往后新存的图才可能带上（要改保存逻辑，另说）。 */
const pngMetaCache = new Map();          /* 缩略图和灯箱共用一次 PNG 头读取 */
function pngDec(u8, latin) {
  try { return new TextDecoder(latin ? 'latin1' : 'utf-8').decode(u8); } catch (e) { return ''; }
}
/* 只认文本块，不碰 IDAT：ComfyUI 把它们放在 IDAT 前面，拿到 prompt 就可以不读了。
   tEXt 是 key\0正文（ComfyUI 实际塞的是 UTF-8，按规范该是 latin-1，两种都试）；
   iTXt 是 key\0压缩标志\0压缩方式\0语言\0译名\0正文(UTF-8)。zTXt 压缩过，这里不解。 */
function pngTextParse(u8, size) {
  const out = {}, SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (u8.length < 8) return { text: out, done: false };
  for (let i = 0; i < 8; i++) if (u8[i] !== SIG[i]) return { text: out, done: true };
  if (u8.length < 12) return { text: out, done: false };
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let p = 8;
  while (p + 8 <= u8.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]);
    const s = p + 8, e = s + len;
    if (type === 'IDAT' && out.prompt) return { text: out, done: true };
    if (e > u8.length) return { text: out, done: false };     /* 块还没收全，等下一段 */
    if (size && type === 'IHDR' && len === 13) {
      size.w = dv.getUint32(s);
      size.h = dv.getUint32(s + 4);
    }
    if (type === 'tEXt' || type === 'iTXt') {
      const body = u8.subarray(s, e);
      const z = body.indexOf(0);
      if (z > 0) {
        const key = pngDec(body.subarray(0, z), true);
        if (type === 'tEXt') {
          const t = pngDec(body.subarray(z + 1));
          out[key] = t.indexOf('\uFFFD') >= 0 ? pngDec(body.subarray(z + 1), true) : t;
        } else if (!body[z + 1]) {                            /* 未压缩才解 */
          let q = z + 3;
          let q2 = body.indexOf(0, q); q = q2 < 0 ? q : q2 + 1;
          q2 = body.indexOf(0, q); q = q2 < 0 ? q : q2 + 1;
          if (q <= body.length) out[key] = pngDec(body.subarray(q));
        }
      }
    }
    p = e + 4;                                                /* 跳过 CRC */
    if (type === 'IEND') return { text: out, done: true };
  }
  return { text: out, done: false };
}
/* 边下边解：prompt 块在文件头部，通常读完 1~2 个分片就够了，不用把 1.3MB 全拉下来 */
async function readPngText(url, size) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  if (!r.body || !r.body.getReader) {
    return pngTextParse(new Uint8Array(await r.arrayBuffer()), size).text;
  }
  const rd = r.body.getReader();
  let buf = new Uint8Array(0), got = null;
  try {
    for (;;) {
      const st = await rd.read();
      if (st.value && st.value.length) {
        const nb = new Uint8Array(buf.length + st.value.length);
        nb.set(buf, 0); nb.set(st.value, buf.length); buf = nb;
        const res = pngTextParse(buf, size);
        if (res.done) { got = res.text; break; }
        if (buf.length > 6 * 1024 * 1024) { got = res.text; break; }   /* 兜底：别为一张怪图卡住 */
      }
      if (st.done) { got = pngTextParse(buf, size).text; break; }
    }
  } finally { try { rd.cancel(); } catch (e) { } }
  return got || {};
}
/* 把 ComfyUI 的 API 工作流折成灯箱用的 meta（和本次出图那份同形，回填逻辑直接复用）。
   两套架构都认：Anima/普通 KSampler 一套；MOSS/Flux2（CFGGuider + RandomNoise + Flux2Scheduler）一套。 */
function wfMetaOfPrompt(txt, file) {
  let j = null;
  try { j = JSON.parse(String(txt || '')); } catch (e) { return null; }
  const g = (j && j.prompt) ? j.prompt : j;                 /* 也有包一层 {prompt:{…}} 的 */
  if (!g || typeof g !== 'object' || Array.isArray(g) || Array.isArray(g.nodes)) return null;
  const ids = Object.keys(g);
  const node = id => (g[id] && typeof g[id] === 'object' ? g[id] : null);
  const cls = id => String((node(id) || {}).class_type || '');
  const inp = id => (node(id) || {}).inputs || {};
  const byCls = re => ids.filter(id => re.test(cls(id)));
  const isNum = v => typeof v === 'number' && isFinite(v);
  const pick = re => { for (const id of byCls(re)) { const v = inp(id); for (const k of ['text', 'string', 'value']) if (typeof v[k] === 'string' && v[k]) return v[k]; } return ''; };

  const meta = { png: 1 };
  /* ① 普通采样器（Anima / 内置最简图 / 自定义工作流都走这颗） */
  const kid = byCls(/^KSampler$/).filter(id => !cfxIsUpscaleSampler(g, id))[0];
  if (kid) {
    const s = inp(kid);
    if (isNum(s.seed)) meta.seed = s.seed;
    if (isNum(s.steps)) meta.steps = s.steps;
    if (isNum(s.cfg)) meta.cfg = s.cfg;
    if (s.sampler_name) meta.sampler = String(s.sampler_name);
    if (s.scheduler) meta.scheduler = String(s.scheduler);
    const pt = findTextNode(g, s.positive, 0), nt = findTextNode(g, s.negative, 0);
    if (pt) meta.pos = String(pt.inputs.text || '');
    if (nt) meta.neg = String(nt.inputs.text || '');
  }
  /* ② Flux2 / MOSS：参数分在四处，KSampler 那圈一个都读不到 */
  if (!kid || !meta.pos) {
    const gid = byCls(/^CFGGuider$/)[0];
    if (gid) {
      const s = inp(gid);
      if (isNum(s.cfg) && meta.cfg == null) meta.cfg = s.cfg;
      const pt = findTextNode(g, s.positive, 0), nt = findTextNode(g, s.negative, 0);
      if (pt && !meta.pos) meta.pos = String(pt.inputs.text || '');
      if (nt && !meta.neg) meta.neg = String(nt.inputs.text || '');
    }
    if (meta.seed == null) { const nid = byCls(/^RandomNoise$/)[0]; if (nid && isNum(inp(nid).noise_seed)) meta.seed = inp(nid).noise_seed; }
    if (meta.steps == null) { const sid = byCls(/^(Flux2Scheduler|BasicScheduler)$/)[0]; if (sid && isNum(inp(sid).steps)) meta.steps = inp(sid).steps; }
    if (!meta.sampler) { const qid = byCls(/^KSamplerSelect$/)[0]; if (qid && inp(qid).sampler_name) meta.sampler = String(inp(qid).sampler_name); }
  }
  /* ③ 兜底：整张图里再找一个带 text 的节点，免得自定义工作流换了节点名就什么都读不到 */
  if (!meta.pos) meta.pos = pick(/^CLIPTextEncode/);
  /* ④ 尺寸 / 底模 / LoRA */
  const szId = byCls(/^EmptyFlux2LatentImage$/)[0] || byCls(/^EmptyLatentImage$/)[0]
    || ids.find(id => isNum(inp(id).width) && isNum(inp(id).height));
  if (szId) { meta.w = inp(szId).width; meta.h = inp(szId).height; }
  const uid = byCls(/^UNETLoader$/)[0], cid = byCls(/^CheckpointLoaderSimple$/)[0];
  if (uid && inp(uid).unet_name) meta.base = 'unet:' + inp(uid).unet_name;
  else if (cid && inp(cid).ckpt_name) meta.base = 'ckpt:' + inp(cid).ckpt_name;
  meta.loras = cfxWfLoras(JSON.stringify(g));   /* 和出图时同一套抽取：LoraLoader / LoraStack 都认 */
  Object.assign(meta, cfxPass2Meta(g));
  if (file) {
    meta.sampleStage = savedImageStage(g, meta, file);
    meta.firstOutput = meta.sampleStage === 1;
  }
  return meta.pos || meta.loras.length || meta.sampleStage ? meta : null;
}
/* 成对保存的两张 PNG 具有同一份工作流。先对照各自的 SaveImage 前缀；
   另存改名后，只在尺寸能区分两段时回退到实际像素。 */
function savedImageStage(wf, meta, file) {
  const outputs = Object.keys(wf).filter(id => wf[id]?.class_type === 'SaveImage');
  if (outputs.length === 1) return imageOutputStage(wf, outputs[0]);
  const matches = outputs.filter(id => {
    const prefix = String(wf[id].inputs?.filename_prefix || '').split(/[\\/]/).pop();
    return prefix && file.name.startsWith(prefix + '_') && /^\d/.test(file.name.slice(prefix.length + 1));
  });
  if (matches.length === 1) return imageOutputStage(wf, matches[0]);
  if (meta.pass2?.saveFirst && meta.w && meta.h && meta.pass2.scale > 1) {
    const w = Math.floor(meta.w / 16) * 16, h = Math.floor(meta.h / 16) * 16;
    const w2 = Math.floor(Math.round(w * meta.pass2.scale) / 16) * 16;
    const h2 = Math.floor(Math.round(h * meta.pass2.scale) / 16) * 16;
    if (w2 !== w || h2 !== h) {
      if (file.w === w && file.h === h) return 1;
      if (file.w === w2 && file.h === h2) return 2;
    }
  }
  return 0;
}
async function histMetaOf(it) {
  const f = it.file || {};
  if (!/\.png$/i.test(String(f.name || ''))) return null;     /* JPG / WEBP 里没有文本块 */
  const file = { name: f.name };
  const t = await readPngText(it.full, file);
  const meta = t?.prompt ? wfMetaOfPrompt(t.prompt, file) : null;
  if (meta && t.wb_cfx_preset) {
    try {
      const preset = JSON.parse(t.wb_cfx_preset);
      if (typeof preset === 'string' && preset.trim()) meta.preset = preset;
    } catch { /* 预设名损坏时仍保留工作流里的其他参数 */ }
  }
  return meta;
}
function cachedHistMeta(it) {
  if (!pngMetaCache.has(it.full)) {
    if (pngMetaCache.size >= 256) pngMetaCache.delete(pngMetaCache.keys().next().value);
    pngMetaCache.set(it.full, histMetaOf(it).catch(() => {
      pngMetaCache.delete(it.full);
      return null;
    }));
  }
  return pngMetaCache.get(it.full);
}
/* 首次打开这张历史文件时读一次；读完就地刷新灯箱（不动图片，只是按钮和 LoRA 行变了） */
function ensureFileMeta(it) {
  if (!it || !it.file || it.meta !== undefined || it.metaLoading) return;
  it.metaLoading = true;
  cachedHistMeta(it).then(m => {
    it.metaLoading = false;
    it.meta = m || null;
    if (lbItems[lbAt] === it && $('#lightbox').classList.contains('on')) showLb();
  });
}

/* ---------------- 灯箱：预览 / 左右翻页 / 回填 ---------------- */
let lbItems = [], lbAt = 0;
function openLightbox(items, at) {
  if (!items || !items.length) return;
  lbItems = items;
  lbAt = Math.max(0, Math.min(items.length - 1, at || 0));
  $('#lightbox').classList.add('on');
  $('#lightbox').classList.toggle('multi', items.length > 1);
  showLb();
}
function closeLightbox() { $('#lightbox').classList.remove('on'); }
/* 翻看历史文件时高亮对应的缩略图。 */
function markHistCur(gidx) {
  const figs = document.querySelectorAll('#hist figure');
  for (let i = 0; i < figs.length; i++) {
    figs[i].classList.toggle('cur', gidx >= 0 && +figs[i].dataset.gidx === gidx);
  }
}
function shortSel(s) {
  return String(s || '').replace(/^(unet|ckpt):/i, '').replace(/\.safetensors$/i, '') || '-';
}
/* 同一组的一采和二采共用工作流，只有二采成图才显示换模顺序。 */
function lbModelInfo(m, stage) {
  const second = stage === 2 && (m.pass2?.sel || m.secondModel);
  const models = [m.base, second].filter(sel => typeof sel === 'string' && sel.trim());
  if (!models.length) return '';
  if (models.length === 2 && models[0].replaceAll('\\', '/') === models[1].replaceAll('\\', '/')) models.pop();
  const names = models.map(sel => sel === CFX_MOSS31_SEL ? CFX_MOSS31_LABEL : loraBase(shortSel(sel)));
  const title = models.map(modelOptLabel).join(' → ');
  return `<span class="lb-model" title="${esc(title)}">模型 ${esc(names.join(' → '))}</span>`;
}
function loraWtxt(w) {
  const n = +w;
  return (Number.isFinite(n) ? Math.round(n * 100) / 100 : 1).toFixed(2);
}
/* 灯箱底部的 LoRA 行：默认一行（超长省略），点一下展开看全；翻页时保持展开状态 */
let lbLoraOpen = false;
function renderLbLora(m) {
  const box = $('#lbLora'), btn = $('#lbBackfillLora');
  const ls = (m && Array.isArray(m.loras) && m.loras.length) ? m.loras : null;
  if (btn) {
    btn.disabled = !ls;
    btn.title = ls ? `把这张图实际加载的 ${ls.length} 个 LoRA 与权重写回 LoRA 栈（会替换整栈）`
      : '这张图的记录里没有 LoRA（旧版本出的图，或出图时栈是空的）';
  }
  if (!box) return;
  if (!ls) { box.hidden = true; box.innerHTML = ''; box.classList.remove('open'); return; }
  box.hidden = false;
  box.classList.toggle('open', lbLoraOpen);
  box.title = ls.map(l => `${l.name} ×${loraWtxt(l.w)}`).join('\n') + '\n\n点击展开 / 收起';
  const one = l => `<span class="lbn" title="${esc(l.name || '')}">${esc(loraBase(l.name))}</span>`
    + `<span class="lbw"> ×${loraWtxt(l.w)}</span>`
    /* 文本编码器强度跟模型强度不一样时（WeiLin LoraStack 那类）单独标出来，不然回填后会以为丢了 */
    + ((l.c === 0 || l.c) && Math.abs((+l.c) - (l.w == null ? 1 : +l.w)) > 0.001
      ? `<span class="lbw">te ${loraWtxt(l.c)}</span>` : '');
  box.innerHTML = `<span class="lbmore">LoRA ${ls.length} 个</span>`
    + ls.map(l => `<span class="lbsep">·</span>` + one(l)).join('')
    + `<span class="lbsep">·</span><span class="lbmore">${lbLoraOpen ? '收起' : '点击展开'}</span>`;
}
function showLb() {
  const it = lbItems[lbAt];
  if (!it) return;
  const m = it.meta || {};
  const preview = $('#lbImg');
  preview.onerror = preview.onload = null;
  if (it.comicShot) cmLoadPreview(preview, it.comicShot, it);
  else preview.src = it.full;
  const w = m.w || currentSize().w, h = m.h || currentSize().h;
  const stage = m.sampleStage ?? it.file?.sampleStage;
  const presetInfo = typeof m.preset === 'string' && m.preset.trim()
    ? `<span class="lb-preset">预设 ${esc(m.preset)}</span>` : '';
  const generationInfo = [presetInfo, lbModelInfo(m, stage)].filter(Boolean).join(' · ');
  const p = stage === 2 && m.pass2;
  const passInfo = p
    ? '<span id="lbPassSize"></span> · ' + esc(`${p.steps} 步 · CFG ${p.cfg} · 降噪 ${p.denoise} · ${p.scale}×`) : '';
  const source = it.file ? ['历史文件', it.file.date].filter(Boolean).join(' · ')
    : it.gi != null ? `历史 · 第 ${it.gi + 1} 组` : '';
  let details;
  if (it.file) {
    /* 历史文件的出图记录藏在 PNG 里：先按「还没读」显示，读完再补 seed / 尺寸 */
    const f = it.file, fm = it.meta;
    const tail = fm
      ? ((shotSeed(fm) != null ? ` · seed ${esc(String(shotSeed(fm)))}` : '') + (fm.w && fm.h ? ` · ${fm.w}×${fm.h}` : '') + passInfo)
      : (fm === undefined ? ' · <span class="lbmore">正在读 PNG 里的出图记录…</span>'
        : ' · <span class="lbmore">这张图里没有出图记录</span>');
    details = `${esc(f.name)} · ${esc(f.time)} · ${esc(histFmtSize(f.size))}` + tail;
  } else {
    details = (m.label ? `${esc(m.label)} · ` : '')
      + `seed ${esc(String(shotSeed(m) ?? cfg.seed ?? '-'))} · ${w}×${h}` + passInfo
      + (m.took ? ` · 耗时 ${fmtSec(m.took)}` : '')
      + (it.saved ? ` · 已存 ${esc(it.saved)}` : '');
  }
  $('#lbInfo').innerHTML = sampleStageBadge(stage)
    + (source ? `<span class="lb-from">${esc(source)}</span> · ` : '')
    + `<span class="lb-count">${lbAt + 1}/${lbItems.length}</span> · `
    + (generationInfo ? `${generationInfo} <span class="lb-params">${details}</span>` : details);
  if (p && !it.comicShot) {
    const dims = $('#lbPassSize');
    const actualSize = () => {
      if (dims && preview.naturalWidth) dims.textContent = ` → ${preview.naturalWidth}×${preview.naturalHeight}`;
    };
    if (preview.complete) actualSize();
    else preview.onload = actualSize;
  }
  $('#lbPrev').disabled = lbAt <= 0;
  $('#lbNext').disabled = lbAt >= lbItems.length - 1;
  $('#lbBackfill').disabled = !it.meta;
  renderLbCompare();
  renderLbReq(it.meta);
  renderLbLora(it.meta);
  if (it.file) ensureFileMeta(it);      /* 历史文件：PNG 里的出图记录读到就自动补上 */
  markHistCur(it.file ? lbAt : -1);
  $('#lbOpen').onclick = () => window.open(it.full, '_blank');
  $('#lbDownload').onclick = () => {
    const a = document.createElement('a');
    a.href = it.full;
    a.download = it.file ? it.file.name : (it.full.split('filename=')[1] || 'image.png').split('&')[0];
    a.click();
  };
}
function lbGo(d) {
  const n = lbAt + d;
  if (n < 0 || n >= lbItems.length) return;
  lbAt = n; showLb();
}
/* 默认按生成顺序供构图编辑取图，灯箱按网格顺序传入。 */
function shotsAsItems(shots = shotList) {
  return shots.map(s => ({ full: s.full, meta: s.meta, saved: (s.meta && s.meta.savedPath) || '' }));
}
/* 对比只保存原图地址和当时的记录。重排缩略图、翻页或换日期都不依赖旧下标。 */
function markCompareFigure(fig, full) {
  const index = window.__WB_COMPARE_SYNC__?.picks.findIndex(p => p.id === full) ?? -1;
  if (index >= 0) fig.dataset.compare = index === 0 ? 'A' : 'B';
  else if (fig.hasAttribute('data-compare')) delete fig.dataset.compare;
}
function renderLbCompare() {
  const a = window.__WB_COMPARE_SYNC__?.picks[0], current = lbItems[lbAt];
  $('#lbCompare').textContent = a && a.full !== current?.full ? '作为 B 对比' : '选为对比';
  $('#lbCompare').disabled = !current?.full || a?.full === current.full;
}
function renderComparePicks() {
  const sync = window.__WB_COMPARE_SYNC__;
  $('#btnHistCompare').classList.toggle('hidden', !sync);
  $('#lbCompare').classList.toggle('hidden', !sync);
  $('#btnHistCompare').setAttribute('aria-pressed', String(!!sync?.compareMode));
  renderLbCompare();
  const files = histActiveDay()?.files;
  $$('#hist figure, #imgs figure[data-shot]').forEach(fig => {
    const { shot, fidx } = fig.dataset;
    const full = shot != null ? shotList[shot]?.full
      : fidx != null ? files?.[fidx]?.full : fig.querySelector('img')?.getAttribute('src');
    markCompareFigure(fig, full);
  });
}
function pickForCompare(it) {
  if (!it?.full) return;
  window.__WB_COMPARE_SYNC__?.pick({
    id: it.full, full: it.full, thumb: it.thumb, label: it.file?.name || it.meta?.label,
    meta: it.meta, file: it.file, resolveMeta: it.file ? () => cachedHistMeta(it) : undefined
  });
}
function previewOrCompare(items, index) {
  if (window.__WB_COMPARE_SYNC__?.compareMode) pickForCompare(items[index]);
  else openLightbox(items, index);
}
$('#btnHistCompare').addEventListener('click', () => window.__WB_COMPARE_SYNC__?.toggle());
$('#lbCompare').addEventListener('click', () => {
  pickForCompare(lbItems[lbAt]);
  if (window.__WB_COMPARE_SYNC__?.picks.length === 2) closeLightbox();
});
$('#imgs').addEventListener('click', e => {
  const f = e.target.closest('[data-shot]');
  if (!f) return;
  const selected = shotList[f.dataset.shot];
  if (!selected?.full) return;
  const shots = $$('#imgs figure[data-shot]').map(fig => shotList[fig.dataset.shot]).filter(s => s?.full);
  previewOrCompare(shotsAsItems(shots), shots.indexOf(selected));
});
$('#lbPrev').addEventListener('click', e => { e.stopPropagation(); lbGo(-1); });
$('#lbNext').addEventListener('click', e => { e.stopPropagation(); lbGo(1); });
$('#lbClose').addEventListener('click', closeLightbox);
/* 灯箱同样按「按下」判：在遮罩上按下就关，从图片上拖到外面松手不会误关；右上 × 仍走 click */
$('#lightbox').addEventListener('mousedown', e => {
  if (e.button === 0 && e.target.id === 'lightbox') closeLightbox();
});

/* 回填提示词：把这张图的提示词 + 参数搬回左边 / 顶部，改一改再出 */
function backfillMeta(m) {
  if (!m) return false;
  /* 两个流派各存一份：MOSS 的正文就是整段（回填时剥离当前固定正面词避免重复拼接），tag 流才走手改覆盖 */
  ST.caption = pdMoss() ? stripFixedPos(m.pos) : String(m.pos || '');
  ST.override = pdMoss() ? '' : (m.pos || '');
  ST.handEdited = false;
  ST.reqLinked = false;
  if (typeof rewriteResetVer === 'function') rewriteResetVer();
  ST.neg = splitTags(m.neg || '').filter(x => splitTags(cfg.fixed.neg).indexOf(x) < 0);
  if (m.seed != null) cfg.seed = m.seed;
  let cfxChanged = false;
  if (m.steps) {
    cfg.params.steps = m.steps;
    $('#steps').value = m.steps;
    if ($('#cfxSteps')) $('#cfxSteps').value = m.steps;
    cfxChanged = true;
  }
  if (m.cfg != null) {
    cfg.params.cfg = m.cfg;
    $('#cfg').value = m.cfg;
    if ($('#cfxCfg')) $('#cfxCfg').value = m.cfg;
    cfxChanged = true;
  }
  if (m.w && m.h) {
    applySizeWH(m.w, m.h, false);
  }
  if (m.directSlg != null && cfg.comfy.arch === 'mossSft' && !cfxPass2Active(cfg.comfy) && !String(cfg.comfy.workflow || '').trim()) {
    cfg.comfy.directSlg = cfxSlgValue(m.directSlg, 0);
    cfxChanged = true;
  }
  // 只在当前已启用二采时回填兼容的采样参数。保留两段底模（含跟随一采）和直出配置。
  if (m.pass2 && cfxPass2Active(cfg.comfy) && m.pass2Moss === (cfg.comfy.arch === 'mossSft')) {
    const { enabled, sel, otherFirst, clipType, clip, vae } = cfg.comfy.pass2;
    cfg.comfy.pass2 = cfxPass2Config({ pass2: { ...m.pass2, enabled, sel, otherFirst, clipType, clip, vae } });
    if (m.sampler) cfg.comfy.sampler = m.sampler;
    if (m.scheduler) cfg.comfy.scheduler = m.scheduler;
    syncCfxForm();
    cfxChanged = true;
  }
  if (cfxChanged && typeof cfxSaveNow === 'function') cfxSaveNow();
  else saveCfg();
  renderChips(); renderFinal(); refreshSeedUI();
  return true;
}
/* 回填需求：把「需求」原文 + 「角色库」锁定词搬回左侧两块输入框。
   和上面的「回填提示词」分开，是因为它们管的是两件事——
   提示词是当时合成好的成品（再出图会一模一样），需求是原料（可以拿去重新生成、改一改）；
   锁定词则是出图必带的锚点，回填后右栏最终提示词会跟着刷新。 */
function renderLbReq(m) {
  const btn = $('#lbBackfillReq');
  if (!btn) return;
  const has = !!(m && (m.req || m.lock));
  btn.disabled = !has;
  btn.title = has
    ? '把这张图出图时填的「需求」和「角色库锁定词」原样填回左侧'
    : '这张图的记录里没有需求原文（旧版本出的图，或出图时需求 / 锁定词都是空的）';
}
function backfillReqMeta(m) {
  if (!m) return 0;
  setRequestMode('new');
  let n = 0;
  const reqEl = $('#req');
  if (reqEl && typeof m.req === 'string' && m.req) { reqEl.value = m.req; saveReqDraft(); n++; }
  const lockEl = $('#charLock');
  if (lockEl && typeof m.lock === 'string') {
    cfg.charLock = m.lock;
    lockEl.value = m.lock;
    renderCharLock();      /* 「已锁定 N 个 tag」跟着变 */
    renderFinal();         /* 锁定词参与出图串，右栏最终提示词要重算 */
    saveCfg();
    if (m.lock) n++;
  }
  return n;
}
$('#lbBackfillReq').addEventListener('click', () => {
  const it = lbItems[lbAt];
  if (!it || !it.meta) { toast('这张图没有记录需求（旧历史）'); return; }
  const m = it.meta;
  if (!m.req && !m.lock) {
    toast(it.file
      ? '该图片未写入需求信息，仅可回填提示词与 LoRA'
      : '这张图的记录里没有需求原文（旧版本出的图，或出图时需求 / 锁定词都是空的）', 3600);
    return;
  }
  backfillReqMeta(m);
  closeLightbox();
  const bits = [];
  if (m.req) bits.push('需求');
  if (m.lock) bits.push(`角色库 ${charLockList().length} 个 tag`);
  toast('已回填' + (bits.length ? '：' + bits.join(' + ') : '') + '，可以直接改需求再生成', 3600);
});

$('#lbBackfill').addEventListener('click', () => {
  const it = lbItems[lbAt];
  if (!it || !it.meta) { toast('这张图没有记录提示词（旧历史）'); return; }
  backfillMeta(it.meta);
  closeLightbox();
  toast(it.file ? '已从 PNG 里回填提示词与参数，可以直接改一改再出图' : '已回填提示词与参数，可以直接改一改再出图');
});
/* 回填 LoRA：把这张图实际加载的整栈（名字 / 权重 / 文本编码器强度）搬回面板并写进当前生图预设 */
function backfillLoraStack(m) {
  if (!m || !Array.isArray(m.loras)) return -1;
  const seen = new Set(), arr = [];
  m.loras.forEach(l => {
    const n = String((l && l.name) || '').trim();
    if (!n || seen.has(n)) return;
    seen.add(n);
    const o = { name: n, w: loraW0(l.w == null ? 1 : l.w) };
    if (l.c === 0 || l.c) o.c = loraW0(l.c);
    arr.push(o);
  });
  cfg.comfy.loras = arr;
  saveCfx();                 /* 写回当前生图预设（和面板里手动加 LoRA 同一条路） */
  renderLoraList();
  return arr.length;
}
$('#lbBackfillLora').addEventListener('click', () => {
  const it = lbItems[lbAt];
  if (!it || !it.meta || !Array.isArray(it.meta.loras) || !it.meta.loras.length) {
    toast('这张图的记录里没有 LoRA（旧版本出的图，或出图时栈是空的）', 3200);
    return;
  }
  const n = backfillLoraStack(it.meta);
  const b0 = it.meta.base, b1 = cfg.comfy.sel;
  const diff = b0 && b1 && b0 !== b1;
  closeLightbox();
  toast(`已把 ${n} 个 LoRA 与权重写回栈`
    + (diff ? `；注意底模不同：这张是 ${shortSel(b0)}，当前是 ${shortSel(b1)}` : '')
    + (cfg.comfy.workflow ? '；当前用的是自定义工作流，面板 LoRA 栈不一定接得进去' : ''), 5200);
});
$('#lbLora').addEventListener('click', () => {
  lbLoraOpen = !lbLoraOpen;
  $('#lbLora').classList.toggle('open', lbLoraOpen);
  const it = lbItems[lbAt];
  if (it) renderLbLora(it.meta);
});

/* 键盘：← → 翻页，Esc 关闭（灯箱打开时才拦） */
document.addEventListener('keydown', e => {
  if (!$('#lightbox').classList.contains('on')) return;
  if (e.key === 'ArrowLeft') { lbGo(-1); e.preventDefault(); }
  if (e.key === 'ArrowRight') { lbGo(1); e.preventDefault(); }
});

/* ---------------- 预览分隔条：出图 / 历史与参数 的上下占比 ---------------- */
/* r = 上面「出图」占的份额（0.2~0.8），用 flex 比例分配高度，两边都能滚动 */
function applyMidSplit(r) {
  r = Math.max(0.2, Math.min(0.8, +r || 0.5));
  const st = $('#stageBox'), hb = $('#outputRow');
  if (!st || !hb) return r;
  st.style.flex = `${r} 1 0`;
  hb.style.flex = `${1 - r} 1 0`;
  syncImgsMax();
  return r;
}
/* 让一张图能整张塞进「出图」面板，不用上下滚动去看半张 */
function syncImgsMax() {
  const body = document.querySelector('.stage-body');
  if (!body) return;
  const h = Math.max(150, body.clientHeight - 34);
  $('#imgs').style.setProperty('--imgs-max', h + 'px');
}
window.addEventListener('resize', debounce(syncImgsMax, 120));

(function midSplitDrag() {
  const bar = $('#midSplit');
  if (!bar) return;
  let dragging = false, startY = 0, startH = 0, totalH = 0;
  const hOf = el => el.getBoundingClientRect().height;
  bar.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    dragging = true;
    bar.classList.add('drag');
    startY = e.clientY;
    startH = hOf($('#stageBox'));
    totalH = startH + hOf($('#histBox'));
    if (bar.setPointerCapture) { try { bar.setPointerCapture(e.pointerId); } catch (err) {} }
    e.preventDefault();
  });
  window.addEventListener('pointermove', e => {
    if (!dragging) return;
    const h = Math.max(80, Math.min(totalH - 80, startH + (e.clientY - startY)));
    applyMidSplit(h / totalH);
  });
  window.addEventListener('pointerup', () => {
    if (!dragging) return;
    dragging = false;
    bar.classList.remove('drag');
    const st = hOf($('#stageBox')), hb = hOf($('#histBox'));
    if (st + hb > 0) { cfg.midSplit = +(st / (st + hb)).toFixed(3); saveCfg(); }
  });
  bar.addEventListener('dblclick', () => { applyMidSplit(0.5); cfg.midSplit = 0.5; saveCfg(); toast('已恢复各占一半'); });
})();

/* 历史 */
/* 最近 30 组仅供构图编辑和 Agent 查询，独立于磁盘文件列表。 */
let wbHistory = [];

/* ---- 历史文件：按「天」浏览自动保存目录里的全部图片 ----------------------
   本地服务通过 /__wb_files 扫描保存目录，
   有日期子目录就按目录名分组，没开「按日期分子目录」就按文件修改时间分组。
   图片本体走同源 /__wb_img，缩略图 360px，网格只加载视口内的（loading=lazy）。 */
let histDays = [];
let histDaySel = '';
let histLoading = false, histReloadPending = false;
let histHidden = store.get('hist_hidden', false) === true;
function syncHistVisibility() {
  const btn = $('#btnHistVisibility');
  btn.textContent = histHidden ? '显示图片' : '隐藏图片';
  btn.setAttribute('aria-expanded', String(!histHidden));
  $('#histSize').disabled = histHidden;
}
/* 缩略图宽度：固定 px，图再多也不自动缩小；4 档可选，记在 localStorage */
let histThumb = Math.max(80, Math.min(400, +store.get('hist_thumb', 160) || 160));
function applyHistThumb() {
  const h = $('#hist'), s = $('#histSize');
  if (h) h.style.setProperty('--hist-thumb', histThumb + 'px');
  if (s) s.value = String(histThumb);
}
function histFmtSize(n) {
  n = +n || 0;
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
}
function histActiveDay() { return histDays.find(d => d.date === histDaySel) || null; }
async function loadHistDays() {
  // 连续出图时，扫描期间又有图片落盘，结束后再合并刷新一次。
  if (histLoading) { histReloadPending = true; return; }
  stopStageReads();
  const dir = String((cfg.save && cfg.save.dir) || '').trim();
  if (!dir) {
    $('#hist').innerHTML = '<div class="empty2">还没填保存目录：请在「设置 → 图片保存 → 保存目录」中填写</div>';
    return;
  }
  histLoading = true;
  $('#hist').innerHTML = '<div class="empty2">正在扫描保存目录…</div>';
  try {
    const d = await svcPost('/__wb_files', { dir, limit: 2000 });
    if (!d.ok) throw new Error(d.error || '读取失败');
    /* file:// 打开时相对 URL 会解析到 file:///__wb_img，必须补成本地服务的绝对地址 */
    const base = svcBase();
    const abs = u => /^https?:/.test(u || '') ? u : base + u;
    histDays = (d.days || []).map(day => Object.assign({}, day, {
      files: (day.files || []).map(f => Object.assign({}, f, {
        thumb: abs(f.thumb), full: abs(f.full)
      }))
    }));
    if (!histDays.some(x => x.date === histDaySel)) histDaySel = histDays.length ? histDays[0].date : '';
    renderHistDaySel();
    renderHistFiles();
  } catch (e) {
    histDays = [];
    $('#histDay').innerHTML = '<option value="">（读取失败）</option>';
    $('#histDayN').textContent = '';
    $('#histN').textContent = '';
    $('#hist').innerHTML = '<div class="empty2">' + esc(String((e && e.message) || e)) + '</div>';
  } finally {
    histLoading = false;
    if (histReloadPending) { histReloadPending = false; loadHistDays(); }
  }
}
function renderHistDaySel() {
  $('#histDay').innerHTML = histDays.length
    ? histDays.map(d => `<option value="${esc(d.date)}">${esc(d.date)} · ${d.count} 张</option>`).join('')
    : '<option value="">（没有图片）</option>';
  $('#histDay').value = histDaySel;
}
/* 一天可能有上千个文件，只查可见的 PNG。滚出视口的未读项撤出队列。 */
let stageObserver, stageReads = 0;
const visibleStageFiles = new Map();
function stopStageReads() {
  stageObserver?.disconnect();
  visibleStageFiles.clear();
}
function readVisibleStages() {
  while (stageReads < 2 && visibleStageFiles.size) {
    const [fig, f] = visibleStageFiles.entries().next().value;
    visibleStageFiles.delete(fig);
    if (!fig.isConnected) continue;
    stageObserver.unobserve(fig);
    stageReads++;
    cachedHistMeta({ full: f.full, file: f }).then(m => {
      f.sampleStage = m?.sampleStage || 0;
      if (fig.isConnected && f.sampleStage) fig.insertAdjacentHTML('beforeend', sampleStageBadge(f.sampleStage));
    }).finally(() => {
      stageReads--;
      readVisibleStages();
    });
  }
}
function renderHistFiles() {
  stopStageReads();
  const day = histActiveDay();
  $('#histN').textContent = day ? `${day.count} 张` : '';
  if (!day || !day.files || !day.files.length) {
    $('#hist').innerHTML = '<div class="empty2">' + (histDays.length ? '这一天还没有图片' : '保存目录里还没有图片') + '</div>';
    $('#histDayN').textContent = '';
    return;
  }
  const shown = day.files.length, total = day.count;
  $('#histDayN').textContent = shown < total ? `显示最新 ${shown} / ${total} 张` : `${total} 张`;
  // 换日期、重新扫描和自动保存都经过这里。隐藏时不创建缩略图和可点击的预览入口。
  if (histHidden) {
    $('#hist').innerHTML = `<div class="empty2 hist-concealed" aria-hidden="true">
      <svg class="ico" viewBox="0 0 24 24"><path d="M3 3l18 18M9.5 5.3A10 10 0 0 1 12 5c6 0 10 7 10 7a19 19 0 0 1-2.5 3.4M6 6.5A19 19 0 0 0 2 12s4 7 10 7a10 10 0 0 0 5.5-1.7M10 10a3 3 0 0 0 4 4"/></svg>
    </div>`;
    return;
  }
  $('#hist').innerHTML = day.files.map((f, i) => {
    const tip = [f.name, f.time, histFmtSize(f.size), f.rel, '点击预览（可左右翻页）'].join(' · ');
    return `<figure data-fidx="${i}" data-gidx="${i}" title="${esc(tip)}">
      <img src="${esc(f.thumb)}" alt="${esc(f.name)}" loading="lazy">
      ${sampleStageBadge(f.sampleStage)}
      <figcaption><span>${esc(String(f.time || '').slice(0, 5))}</span><span>${esc(histFmtSize(f.size))}</span></figcaption>
    </figure>`;
  }).join('');
  stageObserver = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!target.isConnected) continue;
      if (isIntersecting) visibleStageFiles.set(target, day.files[target.dataset.fidx]);
      else visibleStageFiles.delete(target);
    }
    readVisibleStages();
  }, { root: $('#hist') });
  if (window.__WB_COMPARE_SYNC__?.compareMode) renderComparePicks();
  $$('#hist [data-fidx]').forEach(fig => {
    const f = day.files[fig.dataset.fidx];
    if (f.sampleStage == null && /\.png$/i.test(f.name)) stageObserver.observe(fig);
  });
}
function histFileItems() {
  const day = histActiveDay();
  if (!day) return [];
  /* meta 留成 undefined：表示「还没读」，灯箱打开时按需从 PNG 里解出来（null ＝ 读过了但没有） */
  return (day.files || []).map(f => ({
    full: f.full, thumb: f.thumb, meta: undefined, saved: f.rel,
    file: { name: f.name, rel: f.rel, size: f.size, time: f.time, date: day.date, sampleStage: f.sampleStage }
  }));
}

function pushHistory(urls, meta) {
  wbHistory.unshift({ urls, meta, t: Date.now() });
  wbHistory = wbHistory.slice(0, 30);
  if (cfg.save?.on && cfg.save.dir) loadHistDays();
}
/* 全部历史展平成一条图带：点任意一张，左右箭头能一直翻到别的轮次去 */
function allHistItems() {
  const items = [];
  wbHistory.forEach((h, gi) => {
    (h.urls || []).forEach((u, ii) => {
      const sv = (h.meta && h.meta.saved && h.meta.saved[ii]) || '';
      items.push({
        full: shotImgUrl(u, sv, h.meta?.remote, h.meta?.viewBase),
        meta: shotStageMeta(h.meta, ii, h.urls.length),
        saved: sv,
        gi, ii
      });
    });
  });
  return items;
}
/* 单组（保留给需要只看这一轮的场景） */
function histItems(h) {
  return (h.urls || []).map((u, i) => {
    const sv = (h.meta && h.meta.saved && h.meta.saved[i]) || '';
    return {
      full: shotImgUrl(u, sv, h.meta?.remote, h.meta?.viewBase),
      meta: shotStageMeta(h.meta, i, h.urls.length),
      saved: sv
    };
  });
}
$('#hist').addEventListener('click', e => {
  const f = e.target.closest('[data-fidx]');
  if (!f) return;
  previewOrCompare(histFileItems(), +f.dataset.fidx);
});
$('#histDay').addEventListener('change', e => { histDaySel = e.target.value; renderHistFiles(); });
syncHistVisibility();
$('#btnHistVisibility').addEventListener('click', () => {
  histHidden = !histHidden;
  store.set('hist_hidden', histHidden);
  syncHistVisibility();
  if (histHidden) {
    if (lbItems[lbAt]?.file) closeLightbox();
    const compare = window.__WB_COMPARE_SYNC__;
    if (compare?.picks.some(item => item.file)) compare.close();
  }
  // 扫描中或读取失败时保留原有状态，扫描完成后会按最新开关渲染。
  if ($('#hist figure, #hist .hist-concealed')) renderHistFiles();
});
$('#histSize').addEventListener('change', e => {
  histThumb = Math.max(80, Math.min(400, +e.target.value || 160));
  store.set('hist_thumb', histThumb);
  applyHistThumb();
});
$('#btnHistRefresh').addEventListener('click', () => { histDays = []; histDaySel = ''; loadHistDays(); });
$('#btnHistOpenDay').addEventListener('click', async () => {
  const day = histActiveDay();
  if (!day) return;
  try {
    const d = await svcPost('/__wb_open', { dir: day.dir || (cfg.save && cfg.save.dir) });
    toast('已打开 ' + d.dir, 2600);
  } catch (e) { toast(String((e && e.message) || e), 3600); }
});
$('#btnClearImgs').addEventListener('click', clearShots);

/* ---------------------------------------------------------------- 11.6 日志 */
/* 记两件事：① 选词时实际发给 LLM 的 system/user（含上下文）、工具往返、模型返回的原文；
              ② 出图时实际发给 ComfyUI 的正负提示词、采样参数、工作流、结果或报错。
   只存本机 localStorage（wb_log），不进导出的配置，也不含 API Key。 */
const LOG_KEY = 'wb_log';
const LOG_MAX = 80;            /* 最多留多少条 */
const LOG_SEC_MAX = 14000;     /* 单段最多存多少字，防止 localStorage 撑爆 */
let LOGS = [];
let logSel = '';
let logFilterKind = 'all';
let logQuery = '';
(function logLoad() {
  try {
    const raw = localStorage.getItem(LOG_KEY);
    if (!raw) return;
    const a = JSON.parse(raw);
    if (Array.isArray(a)) LOGS = a.filter(x => x && x.id && Array.isArray(x.secs));
  } catch (e) { LOGS = []; }
})();
let logSaveT = null;
function logFlush(force = false) {
  if (!force && logSaveT === null) return;
  clearTimeout(logSaveT);
  logSaveT = null;
  try { localStorage.setItem(LOG_KEY, JSON.stringify(LOGS)); }
  catch (e) {   /* 超配额：砍一半再试一次，还不行就放弃这次落盘（不打断用户操作） */
    LOGS = LOGS.slice(0, Math.max(10, Math.floor(LOGS.length / 2)));
    try { localStorage.setItem(LOG_KEY, JSON.stringify(LOGS)); } catch (e2) { }
  }
}
function logSave() { clearTimeout(logSaveT); logSaveT = setTimeout(logFlush, 350); }
function logClip(s, unclipped) {
  s = String(s == null ? '' : s);
  /* 「模型完整原文」那一节按用户要求不限长度（2026-11-20）：完整原文才有对照价值，
     截到 14000 字反而看不出后面写了什么。其余各节仍按 LOG_SEC_MAX 截，防止整库撑爆。 */
  if (unclipped) return s;
  return s.length > LOG_SEC_MAX ? s.slice(0, LOG_SEC_MAX) + `\n…（原 ${s.length} 字，只留前 ${LOG_SEC_MAX} 字）` : s;
}
function hhmmss(t) {
  const d = new Date(t), p = n => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function logAdd(o) {
  const item = {
    id: 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    t: Date.now(),
    kind: o.kind === 'img' ? 'img' : 'ai',
    ok: o.ok !== false,
    title: String(o.title || ''),
    sub: String(o.sub || ''),
    dur: o.dur || 0,
    meta: Array.isArray(o.meta) ? o.meta.slice(0, 8).map(x => ({ k: String(x.k), v: String(x.v) })) : [],
    secs: (o.secs || []).filter(s => s && s.text != null)
      .map(s => ({ name: String(s.name || ''), text: logClip(s.text, s.noClip), open: !!s.open }))
  };
  LOGS.unshift(item);
  if (LOGS.length > LOG_MAX) LOGS.length = LOG_MAX;
  logSave();
  renderLogN();
  if ($('#drawerLog').classList.contains('on')) {
    if (logHit(item)) logSel = item.id;   /* 新记录直接在列表里选中（要先重建列表，不能只改高亮） */
    renderLog();
  }
  return item;
}
function logHit(it) {
  if (logFilterKind === 'bad') { if (it.ok) return false; }
  else if (logFilterKind !== 'all' && it.kind !== logFilterKind) return false;
  if (!logQuery) return true;
  const hay = (it.title + ' ' + it.sub + ' ' + it.meta.map(m => m.k + ' ' + m.v).join(' ')
    + ' ' + it.secs.map(s => s.name + ' ' + s.text).join(' ')).toLowerCase();
  return hay.indexOf(logQuery) >= 0;
}
function renderLogN() {
  topbarSync.update({ logCount: LOGS.length });
  const st = $('#logStat');
  if (st) st.textContent = LOGS.length ? `最近 ${LOGS.length} 条 · 仅保存于本机` : '还没有记录';
}
function renderLog() {
  renderLogN();
  const list = LOGS.filter(logHit);
  const cnt = $('#logCount');
  if (cnt) cnt.textContent = list.length === LOGS.length ? `${LOGS.length} 条` : `${list.length} / ${LOGS.length} 条`;
  const box = $('#logList');
  if (!box) return;
  if (!list.length) {
    box.innerHTML = `<div class="log-empty">${LOGS.length
      ? '没有符合条件的记录'
      : '暂无日志'}</div>`;
  } else {
    box.innerHTML = list.map(it => `
      <div class="log-item ${it.ok ? '' : 'bad'} ${it.id === logSel ? 'on' : ''}" data-log="${it.id}">
        <div class="li-top">
          <span class="li-kind ${it.kind === 'img' ? 'img' : ''}">${it.kind === 'img' ? '出图' : 'AI'}</span>
          <span>${hhmmss(it.t)}</span>
          <span class="li-dur">${it.dur ? fmtSec(it.dur) : ''}</span>
        </div>
        <div class="li-title">${esc(it.title || '（无标题）')}</div>
        ${it.sub ? `<div class="li-sub">${esc(it.sub)}</div>` : ''}
      </div>`).join('');
  }
  if (!list.some(it => it.id === logSel)) logSel = list.length ? list[0].id : '';
  renderLogDetail();
}
function renderLogDetail() {
  const box = $('#logDetail');
  if (!box) return;
  const it = LOGS.find(x => x.id === logSel);
  if (!it) {
    box.innerHTML = '<div class="log-empty">左边点一条记录<br>能看到发出去的完整提示词、模型返回的原文、<br>以及出图时真正交给 ComfyUI 的参数</div>';
    return;
  }
  box.innerHTML = `
    <div class="ld-head">
      <b>${esc(it.title || '（无标题）')}</b>
      <span class="li-kind ${it.kind === 'img' ? 'img' : ''}">${it.kind === 'img' ? '出图' : 'AI 选词'}</span>
      ${it.ok ? '<span class="ld-ok">成功</span>' : '<span class="ld-bad">失败</span>'}
      <span class="ld-time">${new Date(it.t).toLocaleString('zh-CN')}</span>
    </div>
    ${it.meta.length ? `<div class="ld-meta">${it.meta.map(m => `<span>${esc(m.k)}：<b>${esc(m.v)}</b></span>`).join('')}</div>` : ''}
    ${it.secs.map((s, i) => `
      <details class="ld-sec" ${s.open ? 'open' : ''}>
        <summary>
          <span class="ld-name">${esc(s.name)}</span>
          <span class="ld-len">${promptSizeHtml(s.text)}</span>
          <button class="btn mini ld-copy" data-copy="${i}">复制</button>
        </summary>
        <pre class="ld-pre">${esc(s.text)}</pre>
      </details>`).join('')}`;
}
function setLogSel(id) {
  logSel = id;
  const box = $('#logList');
  if (box) {
    $$('#logList .log-item').forEach(el => el.classList.toggle('on', el.dataset.log === id));
    const cur = box.querySelector('.log-item.on');
    if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
  }
  renderLogDetail();
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); toastCopiedSize(t); }
  catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      toastCopiedSize(t);
    } catch (e2) { toast('复制失败，请手动选中'); }
  }
}
function logExport() {
  if (!LOGS.length) { toast('还没有日志'); return; }
  const pad = n => String(n).padStart(2, '0');
  const d = new Date();
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  const out = [`提示词日志 · 导出于 ${d.toLocaleString('zh-CN')} · 共 ${LOGS.length} 条`, ''];
  LOGS.slice().reverse().forEach((it, i) => {
    out.push('='.repeat(72));
    out.push(`#${i + 1}  ${new Date(it.t).toLocaleString('zh-CN')}  ${it.kind === 'img' ? '出图' : 'AI 选词'}  ${it.ok ? '成功' : '失败'}`);
    if (it.title) out.push(`标题：${it.title}`);
    if (it.dur) out.push(`耗时：${fmtSec(it.dur)}`);
    if (it.meta.length) out.push('参数：' + it.meta.map(m => `${m.k}=${m.v}`).join(' · '));
    it.secs.forEach(s => { out.push(''); out.push(`【${s.name}】`); out.push(s.text); });
    out.push('');
  });
  const blob = new Blob([out.join('\n')], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `提示词日志-${stamp}.txt`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`已导出 ${LOGS.length} 条日志`);
}
/* ---- 选词：一条日志装下「发了什么 / 回了什么」 ---- */
function logAiRun(o) {
  const ok = !o.errMsg;
  const d = o.finalData || {};
  const pos = (d.positive || []).map(x => normTag(x)).filter(Boolean);
  const neg = (d.negative || []).map(x => normTag(x)).filter(Boolean);
  const nl = (d.text_prompts || []).map(x => x.en).filter(Boolean);
  const secs = [];
  /* 交稿前那段 <draft> 画面规划单：模型在调 finish 那一轮一起写出来的正文。
     放最前面、默认展开——它是「为什么这么写」的唯一凭据，比最终 JSON 更值得先看。 */
  if (o.plan && String(o.plan).trim()) {
    secs.push({ name: 'AI 规划（交稿前写的 <draft>）', text: String(o.plan).trim(), open: true });
  }
  if (d.analysis && String(d.analysis).trim()) {
    secs.push({ name: 'AI 重写分析（analysis）', text: String(d.analysis).trim(), open: true });
  }
  if (!ok) {
    secs.push({ name: '错误', text: o.errMsg, open: true });
  } else if (o.finalData) {
    secs.push({ name: '正向提示词（模型返回）', text: pos.join(', ') || '（空）', open: true });
    secs.push({ name: '负面提示词（模型返回）', text: neg.join(', ') || '（空）' });
    if (nl.length) secs.push({ name: '自然语言补充（模型返回）', text: nl.join(' ') });
    if (d.reply) secs.push({ name: 'AI 的说明文字', text: d.reply });
    secs.push({ name: '原始返回 JSON', text: JSON.stringify(d, null, 2) });
  } else {
    secs.push({ name: '模型回复（没有交稿）', text: o.text || '（空）', open: true });
  }
  secs.push({ name: 'system 系统提示词（实际发送）', text: o.sysText });
  secs.push({ name: 'user 用户消息（实际发送）', text: o.userText });
  /* 需求原文单列一节：上面那条是**发送版**（还拼了锚点/底稿/画布），
     跟输入框里的原文不是一回事。回填需求走的是原文，这里也把原文留一份，方便对照。 */
  if (o.rawReq && String(o.rawReq).trim() && String(o.rawReq).trim() !== String(o.userText || '').trim()) {
    secs.push({ name: '需求（原文 · 输入框里那句）', text: String(o.rawReq).trim() });
  }
  if (o.tools && o.tools.length) secs.push({ name: `工具往返（${o.tools.length} 次）`, text: o.tools.join('\n\n') });
  /* 最下面一节：模型这一次的完整原文（每轮正文 + 每个工具的原始参数，未解析）。
     上面各节都是拆开的字段，对不上号时以这里为准。 */
  if (o.raw && String(o.raw).trim()) secs.push({ name: '模型完整原文（按轮次，未经解析）', text: String(o.raw), open: true, noClip: true });
  const line = String(o.userText || '').split('\n').find(l => /^需求：/.test(l)) || '';
  const rawTitle = String(o.rawReq || '').trim();
  const title = /^(?:重写优化|看图重写|图片反推|追问)/.test(rawTitle)
    ? rawTitle
    : (line.replace(/^需求：/, '') || rawTitle || '选词');
  logAdd({
    kind: 'ai', ok,
    title: title.slice(0, 60),
    sub: ok
      ? `${pos.length} 正 / ${neg.length} 负${(o.tools || []).length ? ' · 工具 ' + o.tools.length + ' 次' : ''}`
      : String(o.errMsg).slice(0, 70),
    dur: o.took,
    meta: [
      { k: '模型', v: (typeof aiCfg === 'function' ? aiCfg().model : cfg.ai.model) || '-' },
      { k: '破甲', v: (typeof engMeowOn === 'function' && engMeowOn()) ? '小猫之神' : ((typeof engGenesisCorridorOn === 'function' && engGenesisCorridorOn()) ? '创世回廊' : '常规') },
      { k: '轮数', v: String(o.rounds || 1) },
      { k: 'token', v: ST.usage || '-' },
      { k: '上下文', v: ctxActive() ? `${ctxDefOn() ? ctxPosLabel() : '无默认提示词'} / ${ctxText().length} 字` : '关' }
    ],
    secs
  });
}
/* ---- 出图：正向 / 负面 / 参数 / 工作流 / 结果 ---- */
function shotParamsText(clOverride) {
  const p = cfxPass2Active(cfg.comfy) && cfxPass2Config(cfg.comfy);
  const loras = (cfg.comfy.loras || []).filter(l => l && l.name);
  const cl = clOverride !== undefined
    ? (clOverride && clOverride.name ? clOverride : null)
    : (cfg.charLora && cfg.charLora.name ? cfg.charLora : null);
  return [
    '模型：' + (cfg.comfy.sel || cfg.comfy.unet || cfg.comfy.ckpt || '-'),
    '采样器：' + (cfg.comfy.sampler || '-') + ' / 调度器：' + (cfg.comfy.scheduler || '-'),
    '步数：' + (+cfg.params.steps || '-') + ' · CFG：' + (cfg.params.cfg ?? '-') + ' · 张数：' + genBatchCount(),
    ...(p ? [`二采 ${p.sel || '跟随一采'} · ${p.sampler || cfg.comfy.sampler}/${p.scheduler || cfg.comfy.scheduler} · ${p.steps} 步 · CFG ${p.cfg} · 降噪 ${p.denoise} · ${p.method} ${p.scale}× · seed ${p.seed === '' ? '跟随一采' : p.seed}`] : []),
    'LoRA：' + (loras.length ? loras.map(l => `${l.name} ×${l.w}${l.off ? '（停用）' : ''}`).join(', ') : '无'),
    ...(cl ? [`角色 LoRA：${cl.name} ×${loraW0(cl.w == null ? 1 : cl.w)}${cl.off ? '（停用）' : ''}`] : []),
    '工作流：' + (cfg.comfy.workflow ? '自定义（已做占位符替换 + 枚举校正）' : '内置最简')
  ].join('\n');
}
function logImg(o) {
  const secs = [
    { name: '正向提示词（发给 ComfyUI）', text: o.pos || '（空）', open: true },
    { name: '负面提示词（发给 ComfyUI）', text: o.neg || '（空）' },
    { name: '采样与模型', text: o.params || '' }
  ];
  if (o.err) secs.unshift({ name: '错误', text: o.err, open: true, noClip: true });
  if (o.wf) secs.push({ name: '实际提交的工作流 JSON', text: o.wf });
  if (!o.err) secs.push({ name: '结果', text: o.result || '' });
  logAdd({
    kind: 'img', ok: !o.err,
    title: o.title || '出图',
    sub: o.err ? String(o.err)
      : `seed ${o.seed} · ${o.w}×${o.h} · ${o.saved ? '已存' : '未存'}`,
    dur: o.took || 0,
    meta: [
      { k: 'seed', v: String(o.seed ?? '-') },
      { k: '尺寸', v: `${o.w || '?'}×${o.h || '?'}` },
      { k: '步数', v: String(o.steps || '-') },
      { k: 'CFG', v: String(o.cfg ?? '-') },
      { k: '模型', v: o.model ?? (cfg.comfy.sel || cfg.comfy.unet || cfg.comfy.ckpt || '-') },
      { k: '工作流', v: (o.custom ?? cfg.comfy.workflow) ? '自定义' : '内置' }
    ],
    secs
  });
}
$('#logFilter').addEventListener('click', e => {
  const b = e.target.closest('button[data-lf]');
  if (!b) return;
  logFilterKind = b.dataset.lf;
  $$('#logFilter button').forEach(x => x.classList.toggle('on', x === b));
  renderLog();
});
$('#logSearch').addEventListener('input', debounce(() => {
  logQuery = String($('#logSearch').value || '').trim().toLowerCase();
  renderLog();
}, 140));
$('#logList').addEventListener('click', e => {
  const it = e.target.closest('[data-log]');
  if (!it) return;
  setLogSel(it.dataset.log);
});
$('#logDetail').addEventListener('click', e => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  e.preventDefault(); e.stopPropagation();   /* 别把 details 一起折叠了 */
  const it = LOGS.find(x => x.id === logSel);
  const s = it && it.secs[+b.dataset.copy];
  if (s) copyText(s.text);
});
$('#btnLogExport').addEventListener('click', logExport);
$('#btnLogClear').addEventListener('click', () => {
  if (!LOGS.length) { toast('日志是空的'); return; }
  if (!confirm(`清空 ${LOGS.length} 条日志？清掉就找不回来了（可以先导出）。`)) return;
  LOGS = []; logSel = ''; logFlush(true); renderLog(); toast('日志已清空');
});
