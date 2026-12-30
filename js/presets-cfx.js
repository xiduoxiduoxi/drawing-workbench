/* =========================================================================
   js/presets-cfx.js — 设置绑定、LoRA 搜索式管理栈与 ComfyUI 多预设及内置工作流图
   ========================================================================= */
'use strict';

/* ---------------------------------------------------------------- 12. 设置绑定 */
function syncSetForm() {
  aiPresetsInit();
  engPresetsInit();
  syncAiFields();
  /* 上下文入口和总开关现在只在上方顶栏 / 上下文配置窗口里，设置页不再重复一份 */
  syncCcForm();
  syncAiSec();
  engSyncUi();
  renderCtxStat();
  $('#setNsfw').checked = !!cfg.nsfw;
  $('#setTheme').value = cfg.theme;
  $('#setSaveOn').checked = !!(cfg.save && cfg.save.on);
  $('#setSaveDir').value = (cfg.save && cfg.save.dir) || '';
  $('#setSaveSub').checked = !!(cfg.save && cfg.save.sub);
  /* 出图那套（固定提示词 / 采样器 / LoRA / 工作流）已搬到「ComfyUI 生图配置」窗口，
     但两边共用同一批输入框，这里一起对齐，省得两个入口看到的值不一样 */
  syncCfxForm();
}
function loraBase(name) {
  /* Windows 上 LoRA 名是 anima\画风用\x.safetensors（反斜杠），只按 / 切会在列表里留下一长串目录 */
  const s = String(name || '');
  return s.split(/[\\/]/).pop() || s;
}
function loraDir(name) {
  const s = String(name || '');
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  return i > 0 ? s.slice(0, i) : '';
}
// 新文件按目录归类。只认这次搬过的旧文件名，避免把 step 训练编号、timestep 等画风误归类。
const ACCEL_DIR = 'moss加速';
const ACCEL_DMD2 = '8-steps-dmd2-lora';
const ACCEL_SFT4 = 'moss_image_sft_4step_v2.0';
const accelLabels = new Map([
  [ACCEL_SFT4, '4 步 · SFT v2.0'],
  ['moss_image_sft_4_steps_lora_v2_600_avg_rank_72_bf16', '4 步 · SFT v2 · R72 BF16'],
  ['moss_sft_4step_chk60000_rank_64_lora_comfyui', '4 步 · SFT · R64 chk60000'],
  ['8step_turbo_lora_base_v1b', '8 步 · Turbo Base v1b'],
  ['moss-image-sft-8steps-dmd_latest', '8 步 · SFT DMD latest'],
  ['lodestones-8-steps-dmd2-lora', '8 步 · DMD2 · lodestones'],
  [ACCEL_DMD2, '8 步 · DMD2 · 8-steps']
]);
// 原文件已归档时按步数兼容。lodestones 与 DMD2 是同一份权重。
const accelFallback = new Map([
  ['lodestones-8-steps-dmd2-lora', ACCEL_DMD2],
  ['moss-image-sft-8steps-dmd_latest', ACCEL_DMD2],
  ['moss_image_sft_4_steps_lora_v2_600_avg_rank_72_bf16', ACCEL_SFT4],
  ['moss_sft_4step_chk60000_rank_64_lora_comfyui', ACCEL_SFT4]
]);
function accelLabel(name) {
  return accelLabels.get(loraBase(name).replace(/\.safetensors$/i, '').toLowerCase());
}
function isAccelLora(name) {
  return String(name).split(/[\\/]/, 1)[0].toLowerCase() === ACCEL_DIR || !!accelLabel(name);
}
function accelPath(name, files = comfy.loras) {
  if (!isAccelLora(name)) return name;
  // 只对工作流和显示副本解析，不迁移 localStorage。云端可能仍使用旧目录和正斜杠。
  const key = name.replace(/\\/g, '/').toLowerCase();
  const base = loraBase(key);
  const fallback = accelFallback.get(base.replace(/\.safetensors$/, ''));
  if (!files.length && comfyMode() === 'local') {
    if (fallback) return ACCEL_DIR + '\\' + fallback + '.safetensors';
    if (/^(moss画风|workflow-54)\//.test(key)) return ACCEL_DIR + '\\' + loraBase(name);
  }
  let matches = files.filter(n => loraBase(n).toLowerCase() === base);
  // 云端或恢复归档后优先用原文件。找不到替代文件时保留原路径，交由体检报缺失。
  if (!matches.length && fallback) {
    matches = files.filter(n => loraBase(n).toLowerCase() === fallback + '.safetensors');
  }
  const exact = matches.find(n => n.replace(/\\/g, '/').toLowerCase() === key);
  if (exact) return exact;
  if (matches.length === 1 && isAccelLora(matches[0])) return matches[0];
  return name;
}
function resolveAccelStackPaths(inputs, files) {
  let rows;
  try { rows = JSON.parse(inputs.lora_str); } catch { return; }
  if (!Array.isArray(rows)) return;
  let changed = false;
  for (const row of rows) {
    for (const key of ['lora', 'name', 'display_name']) {
      const old = row?.[key];
      if (typeof old !== 'string' || !isAccelLora(old)) continue;
      const ext = /\.safetensors$/i.test(old);
      const path = accelPath(ext ? old : old + '.safetensors', files);
      const next = ext ? path : path.replace(/\.safetensors$/i, '');
      if (next !== old) { row[key] = next; changed = true; }
    }
  }
  if (changed) inputs.lora_str = JSON.stringify(rows);
}
function regularLoras() {
  return (cfg.comfy.loras || []).filter(l => !isAccelLora(l.name));
}
/* 权重统一走这里：夹在 [-3,3]、保留两位，避免输入框里出现 0.7000000000000001 */
function loraW0(v) {
  const n = +v;
  if (!isFinite(n)) return 1;
  return Math.round(Math.max(-3, Math.min(3, n)) * 100) / 100;
}
function loraPickW() {
  const el = $('#loraW');
  return loraW0(el ? el.value : 0.7);
}

// 两个分区共用预设原来的有序数组。换型只改对应行，停用状态及独立 CLIP 权重跟随该行。
function renderAccelLoras() {
  const box = $('#accelList'), add = $('#accelAdd');
  if (!box || !add) return;
  const stack = cfg.comfy.loras || [];
  const files = comfy.loras.filter(isAccelLora);
  const used = new Set(stack.filter(l => isAccelLora(l.name)).map(l => accelPath(l.name)));
  const label = n => accelLabel(n) || loraBase(n).replace(/\.safetensors$/i, '');
  files.sort((a, b) => label(a).localeCompare(label(b), 'zh-CN', { numeric: true }));
  function options(current) {
    const choices = current && !files.includes(current) ? [current, ...files] : files;
    return choices.map(n => `<option value="${esc(n)}" title="${esc(n)}"${n === current ? ' selected' : used.has(n) ? ' disabled' : ''}>${esc(label(n))}</option>`).join('');
  }
  add.innerHTML = '<option value="" disabled selected>＋ 添加加速 LoRA</option>' + options('');
  add.disabled = !files.some(n => !used.has(n));
  function weight(key, value) {
    const title = key === 'c' ? '加速 LoRA CLIP 权重' : '加速 LoRA 模型权重';
    return `<span class="wbox" data-weight="${key}">`
      + `<button type="button" data-delta="-0.05" aria-label="${title}减少 0.05">−</button>`
      + `<input type="number" min="-3" max="3" step="0.01" value="${loraW0(value)}" aria-label="${title}">`
      + `<button type="button" data-delta="0.05" aria-label="${title}增加 0.05">＋</button></span>`;
  }
  box.innerHTML = stack.map((l, i) => {
    if (!isAccelLora(l.name)) return '';
    const path = accelPath(l.name);
    return `<div class="lora-row${l.off ? ' off' : ''}" data-accel="${i}">`
      + `<div class="accel-model"><select aria-label="加速 LoRA 型号" title="${esc(path)}">${options(path)}</select>`
      + `<span class="base" title="${esc(path)}">${esc(loraBase(path))}</span></div>`
      + `<select class="accel-order" aria-label="加速 LoRA 加载顺序" title="在全部 LoRA 中的加载顺序">`
      + stack.map((_, j) => `<option value="${j}"${j === i ? ' selected' : ''}>顺序 ${j + 1}</option>`).join('') + '</select>'
      + weight('w', l.w)
      + `<button type="button" class="clip-link" data-act="clip" aria-pressed="${l.c != null}" aria-label="${l.c == null ? '独立设置 CLIP' : 'CLIP 跟随模型'}">CLIP</button>`
      + (l.c == null ? '' : weight('c', l.c))
      + `<span class="ops"><button type="button" data-act="tg" class="${l.off ? '' : 'on'}" aria-label="${l.off ? '启用' : '停用'}加速 LoRA">${l.off ? '○' : '◉'}</button>`
      + `<button type="button" data-act="del" class="del" aria-label="移除加速 LoRA">×</button></span></div>`;
  }).join('');
}
$('#accelAdd').addEventListener('change', e => {
  const name = e.target.value;
  if (!name || !isAccelLora(name)) return;
  const stack = (cfg.comfy.loras ||= []);
  if (stack.some(l => accelPath(l.name) === name)) return;
  stack.push({ name, w: 1 });
  saveCfx();
  renderAccelLoras();
});
$('#accelRefresh').addEventListener('click', () => loadComfyMeta());
function editAccelLora(e) {
  const el = e.target.closest('input, select, button');
  const row = el?.closest('[data-accel]');
  if (!row) return;
  const i = +row.dataset.accel, stack = cfg.comfy.loras, l = stack[i];
  if (!l || !isAccelLora(l.name)) return;
  const key = el.closest('[data-weight]')?.dataset.weight;
  if (el.tagName === 'INPUT') {
    if (e.type === 'click') return;
    if (Number.isFinite(el.valueAsNumber)) { l[key] = loraW0(el.valueAsNumber); saveCfx(); }
    if (e.type === 'change') el.value = l[key];
    return;
  }
  if (el.tagName === 'SELECT') {
    if (e.type !== 'change') return;
    if (el.matches('.accel-order')) {
      stack.splice(+el.value, 0, stack.splice(i, 1)[0]);
    } else {
      if (!isAccelLora(el.value)) return;
      l.name = el.value;
    }
  } else if (key) l[key] = loraW0(+l[key] + +el.dataset.delta);
  else if (el.dataset.act === 'tg') l.off = !l.off;
  else if (el.dataset.act === 'del') stack.splice(i, 1);
  else if (el.dataset.act === 'clip') {
    if (l.c == null) l.c = l.w;
    else delete l.c;
  }
  saveCfx();
  renderAccelLoras();
}
for (const ev of ['input', 'change', 'click']) $('#accelList').addEventListener(ev, editAccelLora);

/* LoRA 栈：一行一个，权重直接在行里改（−/＋ 或直接敲数字），拖动左边序号换顺序。
   老版本是「胶囊墙 + 重新在下拉里找同一个再加一次」才能改权重，等于改一次权重走三步 */
let loraFlashI = -1;      /* 刚加进来那一行，闪一下，14 个 LoRA 里才找得到 */
function renderLoraList() {
  renderAccelLoras();
  const ls = regularLoras();
  const offN = ls.filter(l => l && l.off).length;
  const box = $('#loraList');
  const owner = window.__WB_CFX_SYNC__;
  if (owner) {
    const flash = loraFlashI;
    loraFlashI = -1;
    owner.update(ls, cfg.cfx.current, flash);
  } else if (box) {
    box.innerHTML = ls.length ? ls.map((l, i) => {
      const d = loraDir(l.name);
      return `<div class="lora-row${l.off ? ' off' : ''}${i === loraFlashI ? ' flash' : ''}" data-lora="${i}">`
        + `<span class="idx" draggable="true" title="拖动调整加载顺序（越靠下＝越后叠加）">${i + 1}</span>`
        + `<span class="nm" title="${esc(l.name)}"><span class="base">${esc(loraBase(l.name))}</span>`
        + `${d ? `<span class="dir">${esc(d)}</span>` : ''}</span>`
        + `<span class="wbox"><button data-act="wm" title="−0.05">−</button>`
        + `<input class="w" type="number" step="0.05" min="-3" max="3" value="${loraW0(l.w)}" title="直接改数字，或按 ↑↓ 键 / 点 −＋ 微调">`
        + `<button data-act="wp" title="+0.05">＋</button></span>`
        + `<span class="ops">`
        + `<button data-act="up" title="上移">▲</button>`
        + `<button data-act="down" title="下移">▼</button>`
        + `<button data-act="tg" class="${l.off ? '' : 'on'}" title="${l.off ? '已停用 —— 点一下恢复加载' : '点一下暂时停用（配置保留，不加载）'}">${l.off ? '○' : '◉'}</button>`
        + `<button data-act="del" class="del" title="从栈里删掉">×</button>`
        + `</span></div>`;
    }).join('') : '<span class="empty">栈是空的 —— 上面搜个名字点一下就进来</span>';
  }
  if (!owner && box && loraFlashI >= 0) {
    const r = box.querySelector(`[data-lora="${loraFlashI}"]`);
    if (r && r.scrollIntoView) r.scrollIntoView({ block: 'nearest' });
    loraFlashI = -1;
  }
  const st = $('#loraStat');
  if (st) st.textContent = ls.length ? `${ls.length} 个${offN ? `（${offN} 停用）` : ''}` : '';
}

/* ---- 搜索式添加：一次输入就筛，点候选／回车直接进栈（原来是长下拉里滚+选+再点「加」） ---- */
let loraHot = 0;
/* 归一：空格 / 下划线 / 连字符 / 点 / 目录分隔全抹掉。
   Civitai 下载来的文件名常把下划线换成空格（如 moss画风\chen bin_style_moss_uma_v1.safetensors），
   人记得的是下划线写法，按原样 substring 比就永远搜不出来 —— 所以两边都归一后再比 */
function loraFlat(s) {
  return String(s || '').toLowerCase().replace(/[\s_\-.\u00b7·\\/]+/g, '');
}
function loraCands(q) {
  const all = (comfy.loras || []).filter(n => !isAccelLora(n));
  const s = String(q || '').trim().toLowerCase();
  if (!s) return all.slice(0, 300);
  const ws = s.split(/[\s_\-.\u00b7·\\/]+/).filter(Boolean);
  if (!ws.length) return all.slice(0, 300);
  const flat = ws.join('');
  return all.filter(n => {
    const t = String(n).toLowerCase();
    if (t.indexOf(s) >= 0) return true;                 /* 原样命中（带目录名也算） */
    const f = loraFlat(n);
    if (f.indexOf(flat) >= 0) return true;              /* chen_bin ＝ chen bin ＝ chenbin */
    let i = 0;                                          /* 多段顺序命中：每段都在，顺序不乱 */
    for (const p of ws) {
      const j = f.indexOf(p, i);
      if (j < 0) return false;
      i = j + p.length;
    }
    return true;
  }).slice(0, 300);
}
function renderLoraPicker(open) {
  const pop = $('#loraPop'), inp = $('#loraPick');
  if (!pop || !inp) return;
  const all = comfy.loras || [];
  const list = loraCands(inp.value);
  const have = new Set((cfg.comfy.loras || []).map(l => l && l.name));
  if (!all.length) {
    pop.innerHTML = '<div class="none">还没读到 LoRA 清单 —— 点右边 ↻ 读取</div>';
  } else if (!list.length) {
    pop.innerHTML = '<div class="none">没有匹配的 LoRA —— 下划线 / 空格 / 连字符算同一个，打几个字就够</div>';
  } else {
    if (loraHot >= list.length) loraHot = 0;
    if (loraHot < 0) loraHot = 0;
    pop.innerHTML = list.map((n, i) => {
      const h = have.has(n);
      return `<div class="item${h ? ' have' : ''}${i === loraHot ? ' hot' : ''}" data-pick="${esc(n)}">`
        + `<span class="base">${esc(loraBase(n))}</span><span class="dir">${esc(loraDir(n))}</span>`
        + `${h ? '<span class="tag">已在栈</span>' : ''}</div>`;
    }).join('');
    const hot = pop.querySelector('.item.hot');
    if (hot && hot.scrollIntoView) hot.scrollIntoView({ block: 'nearest' });
  }
  if (open) pop.classList.add('on');
}
function loraAddByName(name, quiet) {
  if (!name) { toast('先点 ↻ 读取 LoRA 清单'); return false; }
  const w = loraPickW();
  cfg.comfy.loras = cfg.comfy.loras || [];
  const resolved = accelPath(name);
  const ex = cfg.comfy.loras.find(l => l && accelPath(l.name) === resolved);
  if (ex) {
    ex.w = w; delete ex.off;
    loraFlashI = regularLoras().indexOf(ex);
    if (!quiet) toast(`已在栈里，权重改成 ${w}：${loraBase(name)}`, 2600);
  } else {
    cfg.comfy.loras.push({ name, w });
    loraFlashI = isAccelLora(name) ? -1 : regularLoras().length - 1;
  }
  saveCfx(); renderLoraList();
  return true;
}

// 原生页面保留原操作。React 接管时撤下整组监听，热卸载后恢复。
const loraListEvents = new Map();
function onLoraList(type, listener) {
  loraListEvents.set(type, listener);
  $('#loraList').addEventListener(type, listener);
}
function wbSetLoraOwner(owner) {
  const box = $('#loraList');
  for (const [type, fn] of loraListEvents) {
    if (owner) box.removeEventListener(type, fn);
    else box.addEventListener(type, fn);
  }
  if (owner) box.replaceChildren();
  window.__WB_CFX_SYNC__ = owner;
  renderLoraList();
}
function wbEditLoras(edit) {
  // 两种前端都编辑普通行。重排只置换普通行的位置，删除也不跨过相邻的加速项。
  const all = cfg.comfy.loras, rows = regularLoras();
  const before = rows.length;
  if (!edit(rows)) return;
  if (rows.length < before) {
    cfg.comfy.loras = all.filter(l => isAccelLora(l.name) || rows.includes(l));
  } else {
    let i = 0;
    all.forEach((l, j) => { if (!isAccelLora(l.name)) all[j] = rows[i++]; });
  }
  saveCfx();
  renderLoraList();
}

/* 点行内按钮：删 / 上下移 / 停用 / 权重 ±0.05 */
onLoraList('click', e => {
  const row = e.target.closest('.lora-row');
  if (!row) return;
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const i = +row.dataset.lora, ls = regularLoras(), it = ls[i];
  if (!it) return;
  const act = btn.dataset.act;
  if (act === 'del') {
    wbEditLoras(rows => rows.splice(i, 1).length);
    toast(`已移除 ${loraBase(it.name)}（现在 ${ls.length - 1} 个）`, 2600);
    return;
  }
  if (act === 'up' || act === 'down') {
    const j = act === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= ls.length) return;
    wbEditLoras(rows => {
      [rows[i], rows[j]] = [rows[j], rows[i]];
      return true;
    });
    return;
  }
  if (act === 'tg') {
    it.off = !it.off;
    saveCfx(); renderLoraList();
    const on = ls.filter(l => l && !l.off).length;
    toast(it.off ? `已停用 ${loraBase(it.name)}（配置留着，生效 ${on}/${ls.length}）`
      : `已启用 ${loraBase(it.name)}（生效 ${on}/${ls.length}）`, 2400);
    return;
  }
  if (act === 'wm' || act === 'wp') {
    it.w = loraW0((+it.w || 0) + (act === 'wp' ? 0.05 : -0.05));
    saveCfx(); renderLoraList();
    return;
  }
});
/* 权重数字直接敲：输入过程中只写 cfg、不重渲染，否则光标会被踢掉 */
onLoraList('input', e => {
  const inp = e.target.closest('input.w');
  if (!inp) return;
  const row = inp.closest('.lora-row');
  const it = regularLoras()[+row.dataset.lora];
  if (!it) return;
  const v = parseFloat(inp.value);
  if (!isFinite(v)) return;
  it.w = loraW0(v);
  saveCfx();
});
onLoraList('change', e => {
  const inp = e.target.closest('input.w');
  if (!inp) return;
  const row = inp.closest('.lora-row');
  const it = regularLoras()[+row.dataset.lora];
  if (!it) return;
  it.w = loraW0(inp.value);
  inp.value = it.w;                     /* 别让 1.3000000000000003 这种留在框里 */
  saveCfx();
});
/* 拖动左边的序号换顺序（↑↓ 按钮是给键盘用户和小屏用的） */
let loraDragI = -1;
onLoraList('dragstart', e => {
  const idx = e.target.closest('.idx');
  if (!idx) { e.preventDefault(); return; }
  const row = idx.closest('.lora-row');
  loraDragI = +row.dataset.lora;
  row.classList.add('drag');
  try { e.dataTransfer.setData('text/plain', String(loraDragI)); e.dataTransfer.effectAllowed = 'move'; } catch (er) { }
});
onLoraList('dragover', e => {
  if (loraDragI < 0) return;
  const row = e.target.closest('.lora-row');
  if (!row) return;
  e.preventDefault();
  $$('#loraList .lora-row').forEach(r => r.classList.toggle('drop', r === row));
});
onLoraList('drop', e => {
  if (loraDragI < 0) return;
  const row = e.target.closest('.lora-row');
  if (!row) return;
  e.preventDefault();
  const to = +row.dataset.lora, ls = regularLoras();
  const from = loraDragI;
  loraDragI = -1;
  if (from === to || !ls[from]) { renderLoraList(); return; }
  wbEditLoras(rows => {
    rows.splice(to, 0, rows.splice(from, 1)[0]);
    return true;
  });
});
onLoraList('dragend', () => {
  loraDragI = -1;
  $$('#loraList .lora-row').forEach(r => r.classList.remove('drop', 'drag'));
});

/* 搜索框：输入即筛，↑↓ 选题，回车／点击进栈；加完清空输入、列表留着，方便连着加好几个 */
$('#loraPick').addEventListener('input', () => { loraHot = 0; renderLoraPicker(true); });
$('#loraPick').addEventListener('focus', () => { loraHot = 0; renderLoraPicker(true); });
$('#loraPick').addEventListener('keydown', e => {
  const list = loraCands($('#loraPick').value);
  if (e.key === 'ArrowDown') {
    e.preventDefault(); loraHot = Math.min(loraHot + 1, Math.max(0, list.length - 1)); renderLoraPicker(true);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault(); loraHot = Math.max(loraHot - 1, 0); renderLoraPicker(true);
  } else if (e.key === 'Escape') {
    $('#loraPop').classList.remove('on');
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (!list.length) { toast('没有匹配的 LoRA'); return; }
    loraAddByName(list[Math.min(loraHot, list.length - 1)]);
    $('#loraPick').value = ''; loraHot = 0; renderLoraPicker(true);
  }
});
/* 候选点下去别让输入框失焦（否则面板先关、点击落空） */
$('#loraPop').addEventListener('mousedown', e => { if (e.target.closest('[data-pick]')) e.preventDefault(); });
$('#loraPop').addEventListener('click', e => {
  const it = e.target.closest('[data-pick]');
  if (!it) return;
  loraAddByName(it.dataset.pick);
  $('#loraPick').value = ''; loraHot = 0; renderLoraPicker(true);
});
document.addEventListener('mousedown', e => {
  if (e.target.closest('#loraCombo')) return;
  const p = $('#loraPop');
  if (p) p.classList.remove('on');
});
/* 新加 LoRA 用的权重：−/＋ 微调，改完记住，下次打开还是这个数 */
$('#btnLoraAdd').addEventListener('click', () => {
  if (!comfy.loras.length) { toast('先点 ↻ 读取 LoRA 清单'); return; }
  const list = loraCands($('#loraPick').value);
  if (!list.length) { toast('没有匹配的 LoRA'); return; }
  loraAddByName(list[Math.min(loraHot, list.length - 1)]);
  $('#loraPick').value = ''; loraHot = 0; renderLoraPicker(true);
  $('#loraPick').focus();
});
['loraWMinus', 'loraWPlus'].forEach(id => $('#' + id).addEventListener('click', () => {
  const v = loraW0((+$('#loraW').value || 0) + (id === 'loraWPlus' ? 0.05 : -0.05));
  $('#loraW').value = v;
  cfg.comfy.loraW = v;
  saveCfx();
}));
$('#loraW').addEventListener('change', () => {
  const v = loraW0($('#loraW').value);
  $('#loraW').value = v;
  cfg.comfy.loraW = v;
  saveCfx();
});
/* 批量：全部启用 / 全部停用 / 清空（14 个 LoRA 一个个点停用太费手） */
$$('[data-loraall]').forEach(b => b.addEventListener('click', () => {
  const ls = regularLoras();
  if (!ls.length) return;
  const m = b.dataset.loraall;
  if (m === 'clear') {
    if (!confirm(`清空当前预设的 ${ls.length} 个普通 LoRA？`)) return;
    cfg.comfy.loras = cfg.comfy.loras.filter(l => isAccelLora(l.name));
  } else {
    const off = m === 'off';
    ls.forEach(l => { if (!l) return; if (off) l.off = true; else delete l.off; });
  }
  saveCfx(); renderLoraList();
  toast(m === 'clear' ? '普通 LoRA 已清空'
    : (m === 'off' ? `已全部停用（${ls.length} 个，配置都留着）` : `已全部启用（${ls.length} 个）`), 2600);
}));
$('#btnLoraRefresh').addEventListener('click', async () => { await loadComfyMeta(); toast('已刷新 LoRA'); renderLoraPicker(); });

/* ---- 主界面角色 LoRA（全局单选，不跟生图预设走，对所有预设生效） ---- */
function charLoraNorm() {
  if (!cfg.charLora || typeof cfg.charLora !== 'object') cfg.charLora = { name: '', w: 1, off: false };
  cfg.charLora.name = String(cfg.charLora.name || '').trim();
  cfg.charLora.w = loraW0(cfg.charLora.w == null ? 1 : cfg.charLora.w);
  cfg.charLora.off = !!cfg.charLora.off;
  return cfg.charLora;
}
function charLoraActive() {
  const cl = charLoraNorm();
  if (!cl.name || cl.off) return null;
  return { name: cl.name, w: cl.w };
}
let charLoraHot = 0;
let charLoraFiltering = false;
function syncCharLoraInput() {
  const inp = $('#charLoraPick');
  if (!inp) return;
  const cl = charLoraNorm();
  inp.value = cl.name ? loraBase(cl.name) : '';
  inp.title = cl.name || '';
  inp.classList.toggle('set', !!cl.name && !cl.off);
  inp.classList.toggle('off', !!cl.name && !!cl.off);
}
function renderCharLora() {
  const cl = charLoraNorm();
  const inp = $('#charLoraPick');
  if (inp && document.activeElement !== inp) syncCharLoraInput();
  else if (inp) {
    inp.title = cl.name || '';
    inp.classList.toggle('set', !!cl.name && !cl.off);
    inp.classList.toggle('off', !!cl.name && !!cl.off);
  }
  const wEl = $('#charLoraW');
  if (wEl && document.activeElement !== wEl) wEl.value = cl.w;
  const tg = $('#charLoraToggle');
  if (tg) {
    tg.disabled = !cl.name;
    tg.textContent = cl.off ? '○' : '◉';
    tg.classList.toggle('on', !!cl.name && !cl.off);
    tg.title = !cl.name ? '启用 / 停用' : (cl.off ? '已停用（点击启用）' : '已启用（点击停用）');
  }
  const clr = $('#charLoraClear');
  if (clr) clr.disabled = !cl.name;
}
function renderCharLoraPicker(open) {
  const pop = $('#charLoraPop'), inp = $('#charLoraPick');
  if (!pop || !inp) return;
  const all = comfy.loras || [];
  const q = charLoraFiltering ? inp.value : '';
  const list = loraCands(q);
  const cur = charLoraNorm().name;
  if (!all.length) {
    pop.innerHTML = '<div class="none">暂无 LoRA</div>';
  } else if (!list.length) {
    pop.innerHTML = '<div class="none">无匹配项</div>';
  } else {
    if (charLoraHot >= list.length) charLoraHot = 0;
    if (charLoraHot < 0) charLoraHot = 0;
    pop.innerHTML = list.map((n, i) => {
      const h = n === cur;
      const d = loraDir(n);
      return `<div class="item${h ? ' have' : ''}${i === charLoraHot ? ' hot' : ''}" data-pick="${esc(n)}" title="${esc(n)}">`
        + `<span class="base">${esc(loraBase(n))}</span>${d ? `<span class="dir">${esc(d)}</span>` : ''}</div>`;
    }).join('');
    const hot = pop.querySelector('.item.hot');
    if (hot && hot.scrollIntoView) hot.scrollIntoView({ block: 'nearest' });
  }
  if (open) pop.classList.add('on');
}
function setCharLora(name, w) {
  const cl = charLoraNorm();
  cl.name = String(name || '').trim();
  if (w !== undefined) cl.w = loraW0(w);
  cl.off = false;
  saveCfg();
  charLoraFiltering = false;
  syncCharLoraInput();
  renderCharLora();
}
const charLoraPickEl = $('#charLoraPick');
if (charLoraPickEl) {
  charLoraPickEl.addEventListener('focus', () => {
    charLoraFiltering = false;
    charLoraHot = 0;
    if (charLoraPickEl.value) { try { charLoraPickEl.select(); } catch (e) { } }
    renderCharLoraPicker(true);
  });
  charLoraPickEl.addEventListener('input', () => {
    charLoraFiltering = true;
    charLoraHot = 0;
    renderCharLoraPicker(true);
  });
  charLoraPickEl.addEventListener('keydown', e => {
    const q = charLoraFiltering ? charLoraPickEl.value : '';
    const list = loraCands(q);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      charLoraHot = Math.min(charLoraHot + 1, Math.max(0, list.length - 1));
      renderCharLoraPicker(true);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      charLoraHot = Math.max(charLoraHot - 1, 0);
      renderCharLoraPicker(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      charLoraFiltering = false;
      $('#charLoraPop').classList.remove('on');
      syncCharLoraInput();
      charLoraPickEl.blur();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!list.length) return;
      setCharLora(list[Math.min(charLoraHot, list.length - 1)]);
      $('#charLoraPop').classList.remove('on');
      charLoraPickEl.blur();
    }
  });
  charLoraPickEl.addEventListener('blur', () => {
    charLoraFiltering = false;
    const p = $('#charLoraPop');
    if (p) p.classList.remove('on');
    syncCharLoraInput();
  });
}
const charLoraPopEl = $('#charLoraPop');
if (charLoraPopEl) {
  charLoraPopEl.addEventListener('mousedown', e => { if (e.target.closest('[data-pick]')) e.preventDefault(); });
  charLoraPopEl.addEventListener('click', e => {
    const it = e.target.closest('[data-pick]');
    if (!it) return;
    setCharLora(it.dataset.pick);
    charLoraPopEl.classList.remove('on');
    if (charLoraPickEl) charLoraPickEl.blur();
  });
}
document.addEventListener('mousedown', e => {
  if (e.target.closest('#charLoraCombo')) return;
  const p = $('#charLoraPop');
  if (p) p.classList.remove('on');
});
['charLoraWMinus', 'charLoraWPlus'].forEach(id => {
  const b = $('#' + id);
  if (!b) return;
  b.addEventListener('click', () => {
    const cl = charLoraNorm();
    cl.w = loraW0(cl.w + (id === 'charLoraWPlus' ? 0.05 : -0.05));
    if ($('#charLoraW')) $('#charLoraW').value = cl.w;
    saveCfg();
  });
});
const charLoraWEl = $('#charLoraW');
if (charLoraWEl) {
  charLoraWEl.addEventListener('input', () => {
    const v = parseFloat(charLoraWEl.value);
    if (!isFinite(v)) return;
    charLoraNorm().w = loraW0(v);
    saveCfg();
  });
  charLoraWEl.addEventListener('change', () => {
    const cl = charLoraNorm();
    cl.w = loraW0(charLoraWEl.value);
    charLoraWEl.value = cl.w;
    saveCfg();
  });
}
const charLoraTgEl = $('#charLoraToggle');
if (charLoraTgEl) charLoraTgEl.addEventListener('click', () => {
  const cl = charLoraNorm();
  if (!cl.name) return;
  cl.off = !cl.off;
  saveCfg();
  renderCharLora();
});
const charLoraClrEl = $('#charLoraClear');
if (charLoraClrEl) charLoraClrEl.addEventListener('click', () => {
  const cl = charLoraNorm();
  if (!cl.name) return;
  cl.name = '';
  cl.off = false;
  saveCfg();
  syncCharLoraInput();
  renderCharLora();
});

/* ---------------------------------------------------------------- 12. ComfyUI 生图配置（多预设）
   一套「出图配置」＝ 固定提示词 + 采样器 + LoRA 栈 + 工作流 + 步数/CFG。拆成独立窗口（顶栏「ComfyUI 生图配置」），
   可以存多套，一键切。和 AI 接口预设同一个思路：
   cfg.fixed / cfg.comfy / cfg.params 永远是「实时真相」（出图只读它们），预设只是快照——
   切预设＝把快照灌进这三个对象，改字段＝回写当前预设。 */
const CFX_WAI_NAME = 'waiANIMA v10 · 14LoRA';
/* 从「修复_waiANIMA_v10Base10_本机适配版_14LoRA全量.json」提炼：原图 152 个节点里，
   upscale / hiresFix / face detailer / 调色 / LoraManager 随机池 / 调色 subgraph 全部去掉，
   只留工作台内置的那张最简图（UNET + CLIP + VAE → 14×LoraLoader → KSampler → VAEDecode → SaveImage）。
   LoRA 名必须是 ComfyUI 服务器清单里的原样字符串（Windows 反斜杠），否则 Value not in list。 */
const CFX_WAI_LORAS = [
  { name: 'anima\\workflow_waiANIMA\\alf (silver palace).safetensors', w: 0.70 },
  { name: 'anima\\workflow_waiANIMA\\@silver palace_anima_ver20.safetensors', w: 0.60 },
  { name: 'anima\\workflow_waiANIMA\\_kir v1.safetensors', w: 0.70 },
  { name: 'anima\\画风用\\nffastyle_animaV1.4.safetensors', w: 0.38 },
  { name: 'anima\\workflow_waiANIMA\\hrain_style.safetensors', w: 0.65 },
  { name: 'anima\\workflow_waiANIMA\\shion_(mirudakemann) style for Anima.safetensors', w: 0.21 },
  { name: 'anima\\workflow_waiANIMA\\748cmv3_animav1-000060.safetensors', w: 0.34 },
  { name: 'anima\\workflow_waiANIMA\\Ymstyle_animaV1.0.safetensors', w: 0.57 },
  { name: 'anima\\workflow_waiANIMA\\rendering_detailer_base10-000400.safetensors', w: 0.30 },
  { name: 'anima\\画风用\\anima_context_detailer_base10.safetensors', w: 0.50 },
  { name: 'anima\\workflow_waiANIMA\\anima-highres-aesthetic-boost.safetensors', w: 0.60 },
  { name: 'anima\\workflow_waiANIMA\\anima-base-1-masterpiece-v51.safetensors', w: 0.40 },
  { name: 'anima\\workflow_waiANIMA\\lighting_base10-000100.safetensors', w: 0.50 },
  { name: 'anima\\workflow_waiANIMA\\zoda_v3_anima.safetensors', w: 0.50 }
];
/* 老「默认（改动前）」那套的 LoRA 栈：原先埋在自定义工作流的节点 48（WeiLinPromptUIOnlyLoraStack，
   lora_str 里 10 条），2026-11-13 一次性搬进面板的 LoRA 栈，之后改权重/增删都在面板里做。
   权重是当时的值；c=1 对应原图的 text_encoder_weight（文本编码器强度）。名字按 ComfyUI 清单核对过。 */
const CFX_DEF_LORAS = [
  { name: 'anima\\画风用\\bakaE79AAEE882A4.Md2S.safetensors', w: 0.75, c: 1 },
  { name: 'anima\\画风用\\nffastyle_animaV1.4.safetensors', w: 0.60, c: 1 },
  { name: 'anima\\画风用\\sby1_epoch14.safetensors', w: 0.50, c: 1 },
  { name: 'anima\\画风用\\reina1_v1_epoch16.safetensors', w: 0.70, c: 1 },
  { name: 'anima\\画风用\\@animeface2-000010.safetensors', w: 0.72, c: 1 },
  { name: 'anima\\画风用\\p1ct01_v1_epoch20.safetensors', w: 0.30, c: 1 },
  { name: 'anima\\画风用\\wlop-2_v1_epoch15.safetensors', w: 0.30, c: 1 },
  { name: 'anima\\画风用\\gpt-image-2_anima-base1_v1-1.safetensors', w: 0.40, c: 1 },
  { name: 'anima\\画风用\\front_lighting_anima_2.safetensors', w: 0.50, c: 1 },
  { name: 'anima\\画风用\\anima_context_detailer_base10.safetensors', w: 0.30, c: 1 }
];
const CFX_WAI = {
  name: CFX_WAI_NAME,
  fixed: {
    pos: 'masterpiece, best quality, absurdres, newest, very aesthetic, amazing quality, ultra detailed, pale skin, score_7, score_8, score_9',
    neg: 'worst quality, low quality, lowres, score_1, score_2, score_3, blurry, jpeg artifacts, bad anatomy, watermark, artist name, pubic hair, censored, bad hands, extra fingers, blurry eyes',
    posAt: 'pre', negOn: true
  },
  comfy: {
    sel: 'unet:anima_aestheticV11.safetensors',
    clip: 'qwen306BBaseAnima_1.safetensors', clipType: 'stable_diffusion',
    vae: 'qwen_image_vae.safetensors',
    sampler: 'er_sde', scheduler: 'simple',
    workflow: '',
    loras: CFX_WAI_LORAS
  },
  params: { steps: 30, cfg: 4 }
};

/* ---------------------------------------------------------------- 预设②：Anima2.9B Turbo · 基础生图
   来源：`E:\迅雷下载\479195618539580_SeedVR2_00001_.json`（Aaalice 那套 97 节点 / 31 子图 / 4 预设的大图）。
   只留「出图」这条主链，一共 9 个节点（原图 97 个），作者的外壳全砍了——
   侧边栏预设系统、提示词扩写（PromptExpand 走 LLM）、图生图取图、图库选择器（AaaliceImagePicker 会卡住等人点选）、
   WD-Timm 打标、Krea 噪点增强、rgthree 对比器、桌面通知、条件保存、VRAM 清理、多套 LoRA 开关，
   以及 SeedVR2 放大段（FloatConstant/Resize/Rebatch/SeedVR2Preprocess/Conditioning/PostProcessing）。
   留下的链＝底模 12 步 cfg1.5 er_sde → 解码 → 存图，一次大概十几秒。
   底模/CLIP/VAE/采样器/步数/CFG 都跟着面板走（injectWorkflow 只改提示词、尺寸、采样参数）。 */
const CFX_UP_NAME = 'Anima2.9B Turbo · 基础生图';
const CFX_UP_NAME_OLD = 'Anima2.9B Turbo · SeedVR2 1.5x';   /* 旧名，启动时迁移掉 */
const CFX_UP_NEG = 'extra toes, lowres, (bad), text, error, fewer, extra, missing, worst quality, '
  + 'jpeg artifacts, low quality, watermark, unfinished, displeasing, oldest, early, signature, '
  + 'artistic error, username, bad feet, scan, [abstract], english text, shiny hair, overexposed, '
  + 'blown out highlights, washed out, bloom everywhere';
function cfxUpGraph() {
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'silvermoonmixAnima_v23.safetensors', weight_dtype: 'default' } },
    '2': { class_type: 'SkipLayerGuidanceDiTSimple', inputs: {
      model: ['1', 0], double_layers: '', single_layers: '22', start_percent: 0, end_percent: 0.5 } },
    '3': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_06b_base.safetensors', type: 'krea2', device: 'default' } },
    '4': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
    '5': { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['3', 0] } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['3', 0] } },
    '7': { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1536, batch_size: 1 } },
    '8': { class_type: 'KSampler', inputs: {
      seed: 0, steps: 12, cfg: 1.5, sampler_name: 'er_sde', scheduler: 'simple', denoise: 1,
      model: ['2', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0] } },
    '9': { class_type: 'VAEDecodeTiled', inputs: {
      samples: ['8', 0], vae: ['4', 0], tile_size: 512, overlap: 64, temporal_size: 64, temporal_overlap: 8 } },
    '10': { class_type: 'SaveImage', inputs: { filename_prefix: 'wb_anima', images: ['9', 0] } }
  };
}
const CFX_UP = {
  name: CFX_UP_NAME,
  fixed: { pos: '', neg: CFX_UP_NEG, posAt: 'pre', negOn: true },   /* 原工作流正向前缀就是空的，别硬加质量词 */
  comfy: {
    sel: 'unet:silvermoonmixAnima_v23.safetensors',
    clip: 'qwen_3_06b_base.safetensors', clipType: 'krea2',
    vae: 'qwen_image_vae.safetensors',
    sampler: 'er_sde', scheduler: 'simple',
    workflow: JSON.stringify(cfxUpGraph()),
    loras: []
  },
  params: { steps: 12, cfg: 1.5 }
};

/* ---------------------------------------------------------------- 预设③：MOSS-Image · 基础生图
   ⚠️ MOSS 不能照抄 Anima 那套（EmptyLatentImage + KSampler）：它是 Flux2 架构，
   必须走 EmptyFlux2LatentImage → CFGGuider(cfg) → Flux2Scheduler(步数/尺寸) → SamplerCustomAdvanced，
   用普通 KSampler 出来的是一屏彩色抽象色块（2026-11-14 实测两次）。
   参数也不在一处：步数在 Flux2Scheduler、CFG 在 CFGGuider、种子在 RandomNoise、尺寸在 EmptyFlux2LatentImage，
   所以 injectWorkflow 里另开了一条 cfxInjectFlux2 分支专门灌这几个节点。
   底模/编码器来自 HF `Comfy-Org/MOSS-Image`：底模 int8 5.04G + Qwen3.5-9B 编码器 9.08G，VAE 复用 flux2-vae。
   10G 显存必须带 --disable-dynamic-vram 启动，否则两个大件在显存里反复换页、卡 0%。 */
const CFX_MOSS_NAME = 'MOSS-Image · 基础生图';
const CFX_MOSS_NEG = 'extra toes, lowres, (bad), text, error, fewer, extra, missing, worst quality, '
  + 'jpeg artifacts, low quality, watermark, unfinished, displeasing, oldest, early, signature, '
  + 'artistic error, username, bad feet, scan, [abstract], english text';
function cfxMossGraph() {
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'moss_image_base_int8_convrot.safetensors', weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3.5_9b_int8_convrot.safetensors', type: 'moss_image', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: 'flux2-vae.safetensors' } },
    '4': { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['2', 0] } },
    '5': { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['2', 0] } },
    '6': { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive: ['4', 0], negative: ['5', 0], cfg: 1 } },
    '7': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    '8': { class_type: 'Flux2Scheduler', inputs: { steps: 20, width: 1024, height: 1536 } },
    '9': { class_type: 'RandomNoise', inputs: { noise_seed: 0 } },
    '10': { class_type: 'EmptyFlux2LatentImage', inputs: { width: 1024, height: 1536, batch_size: 1 } },
    '11': { class_type: 'SamplerCustomAdvanced', inputs: {
      noise: ['9', 0], guider: ['6', 0], sampler: ['7', 0], sigmas: ['8', 0], latent_image: ['10', 0] } },
    '12': { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['3', 0] } },
    '13': { class_type: 'SaveImage', inputs: { filename_prefix: 'wb_moss', images: ['12', 0] } }
  };
}
const CFX_MOSS = {
  name: CFX_MOSS_NAME,
  fixed: { pos: '', neg: CFX_MOSS_NEG, posAt: 'pre', negOn: true },   /* 作者原图正向就是空的 */
  comfy: {
    sel: 'unet:moss_image_base_int8_convrot.safetensors',
    clip: 'qwen3.5_9b_int8_convrot.safetensors', clipType: 'moss_image',
    vae: 'flux2-vae.safetensors',
    sampler: 'euler', scheduler: 'simple',   /* scheduler 对 MOSS 无意义，填它是为了让摘要那行好看 */
    workflow: JSON.stringify(cfxMossGraph()),
    loras: []
  },
  params: { steps: 20, cfg: 1 }
};

/* ---------------------------------------------------------------- 预设④⑤：MOSS-Image-SFT（加速 / 原速）
   来源：`F:\AI下载\MOSS-Image-SFT 一键加速开关版.json`（B站 @是古手梨花sama 的 26 节点 UI 图）。
   原图靠 PrimitiveBoolean + 3 颗 ComfySwitchNode 联动「模型分支 / 步数 / CFG」，工作台这边不搬那套开关
   （本来就能直接改步数、CFG、LoRA 栈），改成图里按 accel 分支，两条预设各带一套默认参数：
     加速：UNET → ModelSamplingAuraFlow(shift5) → LoRA 链 → KSampler(8, cfg1, euler/sgm_uniform)
     原速：UNET → ModelSamplingAuraFlow(shift5) → SkipLayerGuidanceDiTSimple(22, 前50%) → LoRA 链 → KSampler(50, cfg3)
   ⚠️ LoRA 链完全照面板来（2026-11-15 按用户要求改）：加速档不再自动补 DMD、原速档不再自动摘 DMD/DMD2，
      面板里挂了几支、权重多少，就原样接几支。加速预设自带的那支 DMD 0.7 只是它的初始栈，
      用户删掉就不会再被代码加回来；要 8 步加速就自己在面板里挂 DMD，要 50 步纯净就自己删。
   ⚠️ 三个坑：
   ① MOSS 在这张图里走的是普通 KSampler（不是 Flux2 的 CFGGuider/Flux2Scheduler），
      但**前提是前面挂了 ModelSamplingAuraFlow(shift 5)**；少这一颗就是满屏彩色色块（2026-11-14 复现过）。
   ② LoRA 用 LoraLoader、model 与 clip 同名权重（2026-12-10 按用户要求改回与作者图一致）：
      作者的 Lora Loader (LoraManager) 里 clipStrength 与 strength 同值，clip 输出也接进了
      TextEncodeQwenImageEditPlus；只动 model 会让提示词语义完全不吃 LoRA。
      早先那版只用 LoraLoaderModelOnly（担心 9B qwen 变慢/不稳），与作者图不符，已废。
   ③ 本机放的是 int8 量化版（moss_image_sft_int8_convrot / qwen3.5_9b_int8_convrot），
      作者写的 bf16 文件名在这儿不存在，别照抄。 */
const CFX_MOSS_SFT_DMD = ACCEL_DIR + '\\' + ACCEL_DMD2 + '.safetensors';
const CFX_MOSS_SFT_ACCEL = 'MOSS-SFT · 加速 8步';
const CFX_MOSS_SFT_SLOW = 'MOSS-SFT · 原速 50步';
const CFX_MOSS31_NAME = 'IMG_00031 · 二采 12+12 · SLG 22';
const CFX_MOSS31_SEL = 'merge:moss_image_sft_detail';
const CFX_MOSS31_LABEL = 'MOSS · Base + SFT（SFT-detail）';
const CFX_MOSS31_BASE = 'IMG_00031\\moss_image_base_int8_convrot.safetensors';
const CFX_MOSS31_SFT = 'moss_image_sft_bf16.safetensors';
const CFX_MOSS_SFT_NEG = 'worst quality, bad anatomy, watermark, jpeg artifact, '
  + 'extra toes, extra fingers, low quality, signature';
/* 第七套内置（2026-11-14 晚）：用户那串 <lora:名:权重> 里的 17 支「MOSS Image」画风栈。
   ⚠️ 只收底座是 MOSS Image 的；tekito-midori_v2_epoch40 / 1999v1_step00001500 是 Anima 底座，不进栈。
   名字必须是 ComfyUI 服务端清单里的原样 Windows 反斜杠名（<lora:> 的短名进不了 LoraLoader）。
   第一支是 8 步 DMD2 蒸馏权重，所以这套按加速档跑：8 步 / CFG 1。 */
const CFX_MOSS_STACK_NAME = 'MOSS-SFT · 画风栈 17支';
const CFX_MOSS_STACK_LORAS = [
  { name: CFX_MOSS_SFT_DMD, w: 1.00 },
  { name: 'moss画风\\sby1_v1_step1100.safetensors', w: 0.20 },
  { name: 'moss画风\\ba_style_moss_uma_v1_1000.safetensors', w: 0.40 },
  { name: 'moss画风\\meion_moss_style_heal_lora_rd64_15MP-step_00006000.safetensors', w: 0.20 },
  { name: 'moss画风\\moss_anima_pure_text_slider_rank16.safetensors', w: 1.00 },
  { name: 'moss画风\\moss_context_detaile_tweaker_20261018_rank2.safetensors', w: 0.75 },
  { name: 'moss画风\\kouyafu_moss.safetensors', w: 0.75 },
  { name: 'moss画风\\betanonbeet_Moss_v1_step2600.safetensors', w: 0.20 },
  { name: 'moss画风\\alllisso_moss.safetensors', w: 0.65 },
  { name: 'moss画风\\sky02mossv2.safetensors', w: 0.80 },
  { name: 'moss画风\\dyfstyle_c1-st6000.safetensors', w: 0.25 },
  { name: 'moss画风\\mossNai5E585B6E4B889.Ng66.safetensors', w: 0.25 },
  { name: 'moss画风\\moss_RBEv2.safetensors', w: 1.00 },
  { name: 'moss画风\\Moss-Afterlight-V1.safetensors', w: 1.00 },
  { name: 'moss画风\\nijireol-lora2k-nb22-comfy.safetensors', w: 0.40 },
  { name: 'moss画风\\moss-mixdark_v2_lora_e100.safetensors', w: 0.40 },
  { name: 'moss画风\\sky02mossv1.safetensors', w: 0.80 }
];
/* 图本身按当前配置现搭（底模 / LoRA 栈 / 步数 / CFG / 尺寸全跟着面板走）：
   面板加一个 LoRA 就往链上多接一颗，不用手改 JSON。 */
/* 保留已保存的 SLG 档位 0 / 0.5 / 1。自定义区间按界面百分比存，到节点时转为 0~1。 */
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
/* 未启用的旧预设不补字段。空的模型、采样器、调度器和种子按每张图的一采解析。 */
function cfxPass2Config(c) {
  const p = c.pass2 || {};
  const f = p.otherFirst;
  const num = (k, def, min, max, integer = false) => {
    const v = p[k];
    if (v == null || String(v).trim() === '' || !Number.isFinite(+v)) return def;
    return Math.min(max, Math.max(min, integer ? Math.round(+v) : +v));
  };
  return {
    enabled: p.enabled === true, saveFirst: p.saveFirst === true,
    ...(p.sel && p.clipType ? {
      clipType: String(p.clipType), clip: String(p.clip || ''), vae: String(p.vae || '')
    } : {}),
    ...(f && Number.isFinite(f.steps) && f.steps >= 1 && Number.isFinite(f.cfg) && f.cfg >= 0 ? {
      otherFirst: { sel: String(f.sel || ''), sampler: String(f.sampler || ''), scheduler: String(f.scheduler || ''),
        steps: f.steps, cfg: f.cfg }
    } : {}),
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
  return c.pass2?.enabled === true && c.arch !== 'workflowReplay' && !String(c.workflow || '').trim();
}
/* 当前模式的首段仍由面板直接供工作流使用。切换时只交换首段，旧预设首次切换沿用原值。 */
function cfxSwitchPass2(enabled) {
  const c = cfg.comfy, p = cfxPass2Config(c);
  if (enabled !== p.enabled) {
    const other = p.otherFirst;
    p.otherFirst = { sel: c.sel, sampler: c.sampler, scheduler: c.scheduler,
      steps: +cfg.params.steps, cfg: +cfg.params.cfg };
    if (other) {
      c.sel = other.sel || c.sel;
      c.sampler = other.sampler;
      c.scheduler = other.scheduler;
      cfg.params.steps = other.steps;
      cfg.params.cfg = other.cfg;
    }
  }
  p.enabled = enabled;
  c.pass2 = p;
  syncFirstSampling();
}
function cfxSlgNode(model, value) {
  return { class_type: 'SkipLayerGuidanceDiTSimple', inputs: { model, ...cfxSlgParams(value) } };
}
/* 默认共用文本条件和 VAE。指定二采 CLIP 类型时重新编码，不跨架构带入一采的 LoRA、Shift 和 SLG。 */
function cfxAppendPass2(wf, profile, sampleId, saveId) {
  const c = profile.comfy;
  if (!cfxPass2Active(c)) return;
  const p = cfxPass2Config(c), moss = c.arch === 'mossSft';
  const first = wf[sampleId].inputs, save = wf[saveId].inputs;
  const image = save.images;
  let vae = wf[image[0]].inputs.vae, positive = first.positive, negative = first.negative;
  const add = (id, class_type, inputs) => {
    wf[id] = { class_type, inputs };
    return [id, 0];
  };
  const sel = p.sel || c.sel, other = !!p.sel && sel.replaceAll('\\', '/') !== String(c.sel).replaceAll('\\', '/');
  const shift = p.shift === '' ? p.firstShift : p.shift;
  const slg = p.slg === '' ? p.firstSlg : p.slg;
  let model = first.model;
  const sameSlg = slg === p.firstSlg || JSON.stringify(cfxSlgParams(slg)) === JSON.stringify(cfxSlgParams(p.firstSlg));
  if (p.clipType || other || (moss && (shift !== p.firstShift || !sameSlg))) {
    const m = selMode(sel);
    if (other) {
      if (!m.name || !['unet','ckpt'].includes(m.mode) || (moss && m.mode !== 'unet')) {
        throw new Error('二采底模类型不匹配：' + sel);
      }
      if (moss && m.detail) model = cfxMossDetailModel(wf, 'p2_model');
      else model = m.mode === 'unet'
        ? add('p2_model', 'UNETLoader', { unet_name: m.name, weight_dtype: 'default' })
        : add('p2_model', 'CheckpointLoaderSimple', { ckpt_name: m.name });
    } else model = [moss ? '1' : '4', 0];
    if (moss && !p.clipType) {
      model = add('p2_flow', 'ModelSamplingAuraFlow', { model, shift, sampling: 'flow' });
      if (slg) {
        wf.p2_slg = cfxSlgNode(model, slg);
        model = ['p2_slg', 0];
      }
    }
    if (p.clipType) {
      const clip = add('p2_clip', 'CLIPLoader', { clip_name: p.clip, type: p.clipType, device: 'default' });
      vae = add('p2_vae', 'VAELoader', { vae_name: p.vae });
      positive = add('p2_pos', 'CLIPTextEncode', { clip, text: wf[first.positive[0]].inputs.text });
      negative = add('p2_neg', 'CLIPTextEncode', { clip, text: wf[first.negative[0]].inputs.text });
    } else {
      const chain = [];
      for (let n = wf[first.model[0]]; n?.class_type === 'LoraLoader'; n = wf[n.inputs.model[0]]) {
        chain.push(n.inputs);
      }
      chain.reverse().forEach(({ lora_name, strength_model }, i) => {
        model = add('p2_lora' + i, 'LoraLoaderModelOnly', { model, lora_name, strength_model });
      });
    }
  }
  const pixels = add('p2_scale', 'ImageScaleBy', { image, upscale_method: p.method, scale_by: p.scale });
  const latent_image = add('p2_encode', 'VAEEncode', { pixels, vae });
  const samples = add('p2_sample', 'KSampler', {
    model, latent_image, positive, negative,
    steps: p.steps, cfg: p.cfg, denoise: p.denoise, seed: p.seed === '' ? first.seed : p.seed,
    sampler_name: p.sampler || first.sampler_name, scheduler: p.scheduler || first.scheduler
  });
  wf.p2_sample._meta = { title: '二采', followModel: !p.sel, followSeed: p.seed === '', followSampler: !p.sampler,
    followScheduler: !p.scheduler, followShift: p.shift === '', followSlg: p.slg === '' };
  if (p.saveFirst) add('p2_first', 'SaveImage', { filename_prefix: save.filename_prefix + '_first', images: image });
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
function cfxMossSftGraph(pos, neg, seed, batch, opts, profile = cfg) {
  const accel = profile.comfy.accel !== false;
  const pass = cfxPass2Active(profile.comfy) ? cfxPass2Config(profile.comfy) : null;
  const firstSlg = pass ? pass.firstSlg : cfxDirectSlg(profile.comfy);
  const sz = (opts && +opts.w > 0 && +opts.h > 0)
    ? { w: Math.max(1, Math.round(+opts.w)), h: Math.max(1, Math.round(+opts.h)) }
    : currentSize();
  const m = selMode(profile.comfy.sel);
  if (pass && profile.comfy.sel && m.mode !== 'unet') throw new Error('MOSS 一采底模需要选择 UNET');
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
  /* LoRA 栈＝面板栈，一颗不多一颗不少：不按档位补 DMD、也不按档位摘 DMD（2026-11-15 用户要求）。
     以前那套「加速档没 DMD 就自动补 0.7 / 原速档把 DMD2 摘掉」的设定全部去掉——
     现在面板里写了什么就提交什么，8 步糊不糊、50 步带不带蒸馏权重，都由用户自己在栈里决定。 */
  const cl = (opts && opts.skipCharLora) ? null
    : (opts && opts.charLora !== undefined ? opts.charLora : charLoraActive());
  const clKey = cl ? String(cl.name).replace(/\\/g, '/').toLowerCase() : '';
  const stack = (profile.comfy.loras || []).filter(l => l && l.name && !l.off && (!clKey || String(l.name).replace(/\\/g, '/').toLowerCase() !== clKey)).map(l => {
    const w = (l.w != null && l.w !== '' && Number.isFinite(+l.w)) ? +l.w : 1;
    const c = (l.c === 0 || (l.c != null && l.c !== '' && Number.isFinite(+l.c))) ? +l.c : w;
    return { name: accelPath(l.name), w, c };
  });
  let nid = 20;
  /* clip 也跟着 LoRA 链走：与作者图一致，LoRA 的 clip 权重会作用到提示词编码 */
  let clipRef = ['3', 0];
  stack.forEach(l => {
    const id = 'lora' + (nid++);
    wf[id] = { class_type: 'LoraLoader', inputs: {
      model: modelRef, clip: clipRef, lora_name: l.name, strength_model: l.w, strength_clip: l.c } };
    modelRef = [id, 0];
    clipRef = [id, 1];
  });
  if (cl) {
    wf.charLora = { class_type: 'LoraLoader', inputs: {
      model: modelRef, clip: clipRef, lora_name: cl.name, strength_model: cl.w, strength_clip: cl.w } };
    modelRef = ['charLora', 0];
    clipRef = ['charLora', 1];
  }
  wf['6'] = { class_type: 'CLIPTextEncode', inputs: { text: pos, clip: clipRef } };
  wf['7'] = { class_type: 'CLIPTextEncode', inputs: { text: neg, clip: clipRef } };
  wf['8'] = { class_type: 'EmptyFlux2LatentImage', inputs: {
    width: sz.w, height: sz.h, batch_size: Math.max(1, Math.min(8, +(batch || 1))) } };
  wf['9'] = { class_type: 'KSampler', inputs: {
    seed, steps: (+profile.params.steps >= 1 ? +profile.params.steps : (accel ? 8 : 50)),
    cfg: (profile.params.cfg !== '' && profile.params.cfg != null && Number.isFinite(+profile.params.cfg) && +profile.params.cfg >= 0) ? +profile.params.cfg : (accel ? 1 : 3),
    sampler_name: profile.comfy.sampler || 'euler', scheduler: profile.comfy.scheduler || 'sgm_uniform', denoise: 1,
    model: modelRef, positive: ['6', 0], negative: ['7', 0], latent_image: ['8', 0] } };
  wf['10'] = { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['4', 0] } };
  wf['11'] = { class_type: 'SaveImage', inputs: { filename_prefix: 'wb_moss', images: ['10', 0] } };
  if (!pass && profile.comfy.directSlg != null) wf['9']._meta = { title: '一采', wbDirectSlg: true };
  cfxAppendPass2(wf, profile, '9', '11');
  return wf;
}
function cfxMossSftPreset(name, accel) {
  return {
    name,
    fixed: { pos: '', neg: CFX_MOSS_SFT_NEG, posAt: 'pre', negOn: true },   /* 作者原图正向就是空的 */
    comfy: {
      sel: 'unet:moss_image_sft_int8_convrot.safetensors',
      clip: 'qwen3.5_9b_int8_convrot.safetensors', clipType: 'moss_image',
      vae: 'flux2-vae.safetensors',
      sampler: 'euler', scheduler: 'sgm_uniform',
      workflow: '',                        /* 留空＝走内置的 cfxMossSftGraph，LoRA 栈才接得进去 */
      /* 加速档的初始栈＝一支 DMD（怕新预设开箱即糊）；这只是预设数据，生成时不再自动增删 */
      loras: accel ? [{ name: CFX_MOSS_SFT_DMD, w: 0.7 }] : [],
      arch: 'mossSft', accel
    },
    params: accel ? { steps: 8, cfg: 1 } : { steps: 50, cfg: 3 }
  };
}
/* 画风栈预设：参数完全沿用「加速 8步」，只把 LoRA 栈换成那 17 支（顺序＝用户给的 <lora:> 串） */
function cfxMossStackPreset() {
  const p = cfxMossSftPreset(CFX_MOSS_STACK_NAME, true);
  p.comfy.loras = clone(CFX_MOSS_STACK_LORAS);
  return p;
}

/* 只在「从内置模板新建」中实例化。角色、正向、画幅和一采种子由工作台控制。 */
function cfxMoss31Preset() {
  const p = cfxMossSftPreset(CFX_MOSS31_NAME, true);
  p.params = { steps: 12, cfg: 3.5 };
  p.comfy.sel = CFX_MOSS31_SEL;
  p.comfy.directSlg = 1;
  p.comfy.pass2 = cfxPass2Config({ pass2: {
    enabled: true, saveFirst: true, steps: 12, cfg: 1, denoise: 0.6,
    method: 'lanczos', scale: 1.5, seed: 478064474144695,
    firstShift: 5, firstSlg: 1, slg: '', sampler: 'euler', scheduler: 'sgm_uniform'
  } });
  // 按原图 loras 数组中的 active 和实际顺序取栈，排除三支停用项。
  p.comfy.loras = [
    ['mossNai5E585B6E4B889.Ng66', 0.31],
    ['salt_style_moss_uma_v1', 0.56],
    ['siwooupp_sq_000021', 0.16],
    ['dlss5E4BA8CE6B8B8.nPmf', 0.34],
    ['SKP_mossv2', 0.19],
    ['KOOK-MOSS-SFT-观澜', 0.48],
    ['moss-masterpieces-moss-timestep', 0.75],
    [ACCEL_SFT4, 1],
    ['moss_anima_pure_text_slider_rank16', 0.76],
    ['betanonbeet_Moss_v1_step2600', 0.21],
    ['orangeo_style_moss_step800', 0.38],
    ['sb10', 0.45],
    ['Moss-画风-写真摄影_000003000', 0.46],
    ['Moss-质感-冷白渐透大腿丝袜_000003000', 0.17]
  ].map(([name, w]) => ({ name: (isAccelLora(name) ? ACCEL_DIR : 'moss画风') + '\\' + name + '.safetensors', w }));
  return p;
}
function cfxSnap() {
  return {
    fixed: { pos: cfg.fixed.pos || '', neg: cfg.fixed.neg || '', posAt: cfg.fixed.posAt === 'post' ? 'post' : 'pre', negOn: !!cfg.fixed.negOn },
    comfy: {
      sel: cfg.comfy.sel || '', clip: cfg.comfy.clip || '',
      clipType: cfg.comfy.clipType || '', vae: cfg.comfy.vae || '',
      sampler: cfg.comfy.sampler || '', scheduler: cfg.comfy.scheduler || '',
      workflow: cfg.comfy.workflow || '',
      ...(cfg.comfy.directSlg != null ? { directSlg: cfxDirectSlg(cfg.comfy) } : {}),
      ...(cfg.comfy.pass2 ? { pass2: cfxPass2Config(cfg.comfy) } : {}),
      loras: clone(cfg.comfy.loras || []),
      arch: cfg.comfy.arch || '', accel: cfg.comfy.accel !== false
    },
    params: {
      steps: (+cfg.params.steps >= 1 ? +cfg.params.steps : 28),
      cfg: (cfg.params.cfg !== '' && cfg.params.cfg != null && Number.isFinite(+cfg.params.cfg) && +cfg.params.cfg >= 0) ? +cfg.params.cfg : 7
    }
  };
}
/* 老快照里的「9 节点小图」＝内置最简图的前身（当年还没加 LoRA 链）。它和内置图同构，
   留着反而有害：injectWorkflow 只改提示词/尺寸/采样参数，**不改 unet_name / ckpt_name**——
   于是这份写死的底模会盖掉下拉框，换模型、改 LoRA 栈都不生效。
   ⚠️ 判定必须极保守（2026-11-13 踩过坑）：只认「节点类名全在下方白名单里、且没有任何 LoRA 类节点」的图。
   真·自定义图常带 WeiLinPromptUIOnlyLoraStack / Lora Loader (LoraManager) / Detailer / 调色等节点，
   只要出现白名单外的类名就绝不清。 */
/* 从一张工作流里把 LoRA 抽出来（只认 API 格式），两种写法都吃：
   ① LoraStack 类节点：inputs.lora_str = '[{name,lora,display_name,weight,text_encoder_weight},…]'
   ② 原生 LoraLoader 链：inputs.lora_name + strength_model / strength_clip
   返回 [{name, w, c}]，名字统一补 .safetensors、保留服务端原样的 Windows 反斜杠写法。 */
function cfxWfLoras(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  let g = null;
  try { const j = JSON.parse(t); g = (j && j.prompt) ? j.prompt : j; } catch (e) { return []; }
  if (!g || typeof g !== 'object' || Array.isArray(g) || Array.isArray(g.nodes)) return [];
  const out = [], seen = new Set();
  const push = (raw, w, c) => {
    let n = String(raw || '').trim();
    if (!n) return;
    n = n.replace(/\//g, '\\');
    if (!/\.(safetensors|ckpt|pt)$/i.test(n)) n += '.safetensors';
    if (seen.has(n)) return;
    seen.add(n);
    const wn = (w != null && w !== '' && Number.isFinite(+w)) ? +w : 1;
    const o = { name: n, w: Math.round(wn * 1000) / 1000 };
    if (c === 0 || c) o.c = Math.round((+c) * 1000) / 1000;
    out.push(o);
  };
  Object.keys(g).forEach(id => {
    const nd = g[id];
    if (!nd || typeof nd !== 'object') return;
    const ins = nd.inputs || {};
    /* ① LoraStack 的 lora_str */
    if (typeof ins.lora_str === 'string' && ins.lora_str.trim()) {
      let arr = null;
      try { arr = JSON.parse(ins.lora_str); } catch (e) { arr = null; }
      if (Array.isArray(arr)) arr.forEach(x => {
        if (!x || typeof x !== 'object' || x.hidden === true) return;
        push(x.lora || x.display_name || x.name, x.weight, x.text_encoder_weight);
      });
    }
    /* ② 原生 LoraLoader */
    if (/^LoraLoader/i.test(String(nd.class_type || '')) && typeof ins.lora_name === 'string') {
      push(ins.lora_name, ins.strength_model, ins.strength_clip);
    }
  });
  return out;
}
/* 把 LoRA 并进栈（同名跳过，保留栈里现有的权重） */
function cfxLoraMerge(arr, add) {
  const have = new Set((arr || []).map(l => l && accelPath(l.name)));
  let n = 0;
  (add || []).forEach(l => {
    if (!l || !l.name || have.has(accelPath(l.name))) return;
    arr.push({ ...l }); have.add(accelPath(l.name)); n++;
  });
  return n;
}
/* 把内置 14 个 LoRA 里缺的按原顺序补回原位（误删 / 导入丢条目 / 手滑点掉时用） */
function cfxLoraRepair(p) {
  if (!p || !p.comfy) return 0;
  const cur = Array.isArray(p.comfy.loras) ? p.comfy.loras.slice() : [];
  const have = new Set(cur.map(l => l && l.name));
  let n = 0;
  CFX_WAI_LORAS.forEach((want, i) => {
    if (have.has(want.name)) return;
    cur.splice(Math.min(i, cur.length), 0, { name: want.name, w: want.w });
    have.add(want.name); n++;
  });
  p.comfy.loras = cur;
  return n;
}
/* ------------------------------------------------ 预设初始化（2026-11-15 重写）
   唯一真相 = localStorage（wb_cfg）里用户自己存的 cfg.cfx.presets：界面上看到几套就是几套。
   ⚠️ 旧版在这里塞了一串 seeded / upMig / mossSeed / mossSftSeed / mossStackSeed /
      wfMig / loraFix / loraSeed 的「一次性」播种与迁移。只要配置里缺一个 flag，
      就会把用户删掉的预设重新塞回来、把改过的「默认（改动前）」里的 LoRA 栈 /
      工作流框覆盖成代码里的旧值。全部删掉，一个字节都不写回用户预设。
   代码里那几套内置配置现在只是模板常量：要用的话走 ⚙ →「从内置模板新建」显式导入，
   由用户自己决定要不要、叫什么名、怎么改；绝不自动进 presets。 */
function cfxPresetsInit() {
  if (!Array.isArray(cfg.cfx.presets)) cfg.cfx.presets = [];
  if (!cfg.cfx.presets.length) {
    /* 全新环境 / 被清空到 0 套：只拿当前面板快照建一套，不塞任何内置预设 */
    cfg.cfx.presets = [{ name: '默认', ...cfxSnap() }];
    cfg.cfx.current = cfg.cfx.presets[0].name;
  }
  /* 只校正 current 指针（指向被删掉的预设时回退到第一套），不碰任何预设内容 */
  const names = cfg.cfx.presets.filter(p => p && p.name).map(p => p.name);
  if (!names.includes(cfg.cfx.current)) cfg.cfx.current = names[0] || cfg.cfx.presets[0].name;
}
function cfxList() { cfxPresetsInit(); return cfg.cfx.presets; }
function cfxCur() {
  const l = cfxList();
  return l.find(p => p.name === cfg.cfx.current) || l[0];
}
function cfxBrief(p) {
  const c = (p && p.comfy) || {}, q = (p && p.params) || {};
  if (c.arch === 'workflowReplay' && c.workflow) return '原参数复刻 · ' + cfxWfLoras(c.workflow).length + ' LoRA';
  const model = c.sel === CFX_MOSS31_SEL ? CFX_MOSS31_LABEL : String(c.sel || '未选模型').replace(/^(unet|ckpt):/, '');
  const rows = c.loras || [], accelerators = rows.filter(l => isAccelLora(l?.name));
  const regular = rows.filter(l => !isAccelLora(l?.name));
  const count = (group, label) => {
    const off = group.filter(l => l?.off).length;
    return group.length + ' ' + label + (off ? `（${off} 停用）` : '');
  };
  const groups = [];
  if (regular.length) groups.push(count(regular, accelerators.length ? '普通 LoRA' : 'LoRA'));
  if (accelerators.length) groups.push(count(accelerators, '加速 LoRA'));
  return `${model} · ${c.sampler || '?'}/${c.scheduler || '?'} · ${q.steps || '?'} 步 CFG ${q.cfg != null ? q.cfg : '?'}`
    + ' · ' + (groups.join(' · ') || '无 LoRA')
    + (c.workflow ? ' · 自定义工作流' : c.arch === 'mossSft' ? ' · MOSS-SFT' : ' · 内置最简图')
    + (cfxPass2Active(c) ? ` · 二采 ${c.pass2.steps} 步 CFG ${c.pass2.cfg} · 降噪 ${c.pass2.denoise} · ${c.pass2.scale}×` : '');
}
function cfxStash() {
  const p = cfxCur();
  if (!p) return;
  const s = cfxSnap();
  p.fixed = s.fixed; p.comfy = s.comfy; p.params = s.params;
}
function cfxApply(name, quiet) {
  const p = cfxList().find(x => x.name === name);
  if (!p) return;
  /* 切之前先把「刚改还没到点」的那几点改动存进旧预设，别串到新预设里 */
  try { saveCfx.flush(); } catch (e) { }
  cfg.cfx.current = p.name;
  const f = p.fixed || {}, c = p.comfy || {}, q = p.params || {};
  cfg.fixed.pos = f.pos != null ? f.pos : cfg.fixed.pos;
  cfg.fixed.neg = f.neg != null ? f.neg : cfg.fixed.neg;
  cfg.fixed.posAt = f.posAt === 'post' ? 'post' : 'pre';
  cfg.fixed.negOn = f.negOn !== false;
  /* ComfyUI 地址按当前连接保持，切生图预设时不覆盖（防止在云端切预设时被拉回旧地址） */
  cfg.comfy.sel = c.sel || cfg.comfy.sel;
  cfg.comfy.clip = c.clip || '';
  cfg.comfy.clipType = c.clipType || 'qwen_image';
  cfg.comfy.vae = c.vae || '';
  cfg.comfy.sampler = c.sampler || 'euler_ancestral';
  cfg.comfy.scheduler = c.scheduler || 'normal';
  cfg.comfy.workflow = c.workflow || '';
  cfg.comfy.loras = Array.isArray(c.loras) ? clone(c.loras) : [];
  /* 内置图架构：不跟着预设走的话，从 MOSS 切回 Anima 会继续用 Flux2 latent 那套图 */
  cfg.comfy.arch = c.arch || '';
  cfg.comfy.accel = c.accel !== false;
  if (c.directSlg != null) cfg.comfy.directSlg = cfxDirectSlg(c);
  else delete cfg.comfy.directSlg;
  if (c.pass2) cfg.comfy.pass2 = cfxPass2Config(c);
  else delete cfg.comfy.pass2;
  if (q.steps) cfg.params.steps = +q.steps;
  if (q.cfg != null && q.cfg !== '') cfg.params.cfg = +q.cfg;
  saveCfg();
  syncCfxForm();
  renderFinal();
  if (!quiet) toast(`已切到「${p.name}」：${cfxBrief(p)}`, 3200);
}
function renderCfxPresets() {
  const l = cfxList();
  window.__WB_WORKBENCH_SYNC__?.syncPresets(l);
  const sel = $('#cfxPreset');
  if (sel) {
    sel.innerHTML = l.map(p => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('');
    sel.value = cfg.cfx.current;
  }
  cfxGallery.render(l);
}
/* 侧栏与下拉框共用同一份预设顺序。 */
function cfxMovePreset(from, to) {
  const l = cfxList();
  if (!(from >= 0 && from < l.length) || !(to >= 0 && to < l.length) || from === to) return;
  l.splice(to, 0, l.splice(from, 1)[0]);
  saveCfg();
  renderCfxPresets();
}
function syncSlgControl(key, value) {
  const custom = typeof value === 'object';
  $('[data-pass2="' + key + '"]').value = custom ? 'custom' : value;
  const fields = $('[data-slg="' + key + '"]');
  fields.classList.toggle('hidden', !custom);
  if (custom) fields.querySelectorAll('input').forEach(el => {
    if (document.activeElement !== el) el.value = value[el.dataset.slgKey];
  });
}
function syncPass2Controls() {
  const c = cfg.comfy, moss = c.arch === 'mossSft', on = cfxPass2Active(c);
  const custom = c.arch === 'workflowReplay' || !!String(c.workflow || '').trim();
  $('#pass2On').checked = $('#cfxPass2').checked = on;
  document.body.classList.toggle('pass2-on', on);
  for (const id of ['#pass2Quick', '#cfxPass2Row']) $(id).classList.toggle('hidden', custom);
  for (const id of ['#pass2QuickFields', '#cfxPass2Fields', '#pass2Keep']) $(id).classList.toggle('hidden', !on);
  $('#mossSlgRow').classList.toggle('hidden', !moss || custom);
  $('#pass2FirstShift').classList.toggle('hidden', !on);
  const p = on ? cfxPass2Config(c) : null;
  $('#pass2Shared').classList.toggle('hidden', !on || !!p?.clipType);
  $('#pass2ClipType').classList.toggle('hidden', !p?.sel);
  $('#pass2Encoders').classList.toggle('hidden', !p?.clipType);
  $('#pass2Moss').classList.toggle('hidden', !moss || !!p?.clipType);
  if (moss && !custom) {
    syncSlgControl('firstSlg', on ? p.firstSlg : cfxDirectSlg(c));
    if (on) syncSlgControl('slg', p.slg);
  }
  if (!on) return;
  const choices = {
    sel: moss ? cfxMossChoices(comfy.models.filter(o => o.value.startsWith('unet:'))) : comfy.models,
    sampler: comfy.samplers, scheduler: comfy.scheds,
    clipType: comfy.clipTypes, clip: comfy.clips, vae: comfy.vaes
  };
  $$('[data-pass2]').forEach(el => {
    const k = el.dataset.pass2, val = p[k] ?? '';
    if (k === 'firstSlg' || k === 'slg') return;
    if (choices[k]) {
      const items = choices[k].map(o => typeof o === 'string' ? new Option(o, o) : new Option(o.label, o.value));
      if (val && !items.some(o => o.value === val)) items.unshift(new Option(modelOptLabel(val), val));
      const empty = k === 'clip' || k === 'vae' ? '请选择' : '跟随一采';
      el.replaceChildren(new Option(empty, ''), ...items);
    }
    if (el.type === 'checkbox') el.checked = val;
    else if (el.type !== 'number' || document.activeElement !== el) el.value = val;
  });
}
function renderCfxStat() {
  syncPass2Controls();
  const p = cfxCur();
  // 新建、另存与改名沿用面板里的栈，不经过 cfxApply。
  const owner = window.__WB_CFX_SYNC__;
  if (owner && owner.getSnapshot().preset !== cfg.cfx.current) renderLoraList();
  cfxGallery.summary(p);
  const m = selMode();
  const ms = $('#cfxModelStat');
  if (ms) {
    ms.textContent = !cfg.comfy.sel ? '还没读到模型，点「↻ 读取模型」'
      : usageText(m) + (wfModelTip(m) ? ' · ' + wfModelTip(m) : '');
  }
}
/* 「自定义工作流」里底模节点类型和下拉框对不上时，换底模是不会生效的
   （injectWorkflow 只改同类型节点的名字）。这里点一句，省得又踩这个坑。 */
function wfModelTip(m) {
  const s = String(cfg.comfy.workflow || '').trim();
  if (!s) return '';
  let g = null;
  try { const j = JSON.parse(s); g = (j && j.prompt) ? j.prompt : j; } catch (e) { return ''; }
  if (!g || typeof g !== 'object' || Array.isArray(g) || Array.isArray(g.nodes)) return '';
  const cls = Object.keys(g).map(k => String((g[k] || {}).class_type || ''));
  const hasU = cls.some(c => /^UNETLoader$/.test(c));
  const hasC = cls.some(c => /^CheckpointLoaderSimple$/.test(c));
  if (m.mode === 'unet' && hasC && !hasU) return '⚠️ 当前工作流固定使用 Checkpoint，切换 UNET 无效';
  if (m.mode === 'ckpt' && hasU && !hasC) return '⚠️ 当前工作流固定使用 UNET，切换 Checkpoint 无效';
  return '';
}
function syncComfySrv() {
  const cloud = comfyMode() === 'cloud';
  $('#cfxModeLabel').textContent = cloud ? '云端' : '本地';
  $$('#cfxSrvMode button').forEach(b => b.classList.toggle('on', b.dataset.cmode === (cloud ? 'cloud' : 'local')));
  const inp = $('#setComfyBase');
  if (inp) {
    inp.placeholder = cloud ? 'https://xxxx.trycloudflare.com' : 'http://127.0.0.1:8188';
    inp.value = cloud
      ? String(cfg.comfy.cloudBase || '')
      : ((servedBase && comfyIsLocal(cfg.comfy.localBase || cfg.comfy.base)) ? servedBase : String(cfg.comfy.localBase || cfg.comfy.base || DEF.comfy.localBase));
  }
}
function syncFirstSampling() {
  $('#steps').value = $('#cfxSteps').value = cfg.params.steps;
  $('#cfg').value = $('#cfxCfg').value = cfg.params.cfg;
  fillSelect($('#setSampler'), comfy.samplers.length ? comfy.samplers : [cfg.comfy.sampler], cfg.comfy.sampler);
  fillSelect($('#setSched'), comfy.scheds.length ? comfy.scheds : [cfg.comfy.scheduler], cfg.comfy.scheduler);
  if (typeof renderModelSelects === 'function') renderModelSelects();
}
function syncCfxForm() {
  cfxPresetsInit();
  syncComfySrv();
  $('#setFixedPos').value = cfg.fixed.pos || '';
  $('#setFixedNeg').value = cfg.fixed.neg || '';
  $$('input[name=fxpos]').forEach(r => { r.checked = r.value === cfg.fixed.posAt; });
  $('#setFixedNegOn').checked = !!cfg.fixed.negOn;
  $('#setWorkflow').value = cfg.comfy.workflow || '';
  syncFirstSampling();
  if (typeof renderClipSelects === 'function') renderClipSelects();
  if ($('#loraW')) {
    $('#loraW').value = loraW0(cfg.comfy.loraW === undefined ? 0.7 : cfg.comfy.loraW);
    if ($('#loraPick')) $('#loraPick').value = '';      /* 搜索框不跟预设走，切预设清空 */
  }
  renderLoraList();
  renderLoraPicker();
  renderCfxPresets();
  renderCfxStat();
}
function cfxMenuAction(act) {
  const list = cfxList(), cur = cfxCur();
  const askName = (msg, def) => {
    const v = prompt(msg, def);
    return v == null ? null : String(v).trim();
  };
  if (act === 'new') {
    const v = askName('新预设名称（例：waiANIMA 精简 / SDXL 备用）：', '预设 ' + (list.length + 1));
    if (!v) return;
    try { saveCfx.flush(); } catch (e) { }
    const name = cfxUniqName(v);
    list.push({ name, ...cfxSnap() });          /* 新预设＝从当前这套复制一份，改完就是新的一套 */
    cfxGallery.copy(cur.name, name);
    cfg.cfx.current = name;
    saveCfg(); renderCfxPresets(); renderCfxStat();
    toast(`已新建「${name}」`);
    return;
  }
  if (act === 'dup') {
    const v = askName('另存为：', cur.name + ' 副本');
    if (!v) return;
    try { saveCfx.flush(); } catch (e) { }
    const name = cfxUniqName(v);
    cfxStash();
    list.push({ name, ...clone({ fixed: cur.fixed, comfy: cur.comfy, params: cur.params }) });
    cfxGallery.copy(cur.name, name);
    cfg.cfx.current = name;
    saveCfg(); renderCfxPresets(); renderCfxStat();
    toast(`已另存为「${name}」`);
    return;
  }
  if (act === 'rename') {
    const v = askName('改名为：', cur.name);
    if (!v || v === cur.name) return;
    if (list.some(p => p.name === v)) { toast('已经有同名预设了'); return; }
    try { saveCfx.flush(); } catch (e) { }
    cfxGallery.rename([[cur.name, v]]);
    cur.name = v; cfg.cfx.current = v;
    saveCfg(); renderCfxPresets(); renderCfxStat();
    toast('已改名为「' + v + '」');
    return;
  }
  if (act === 'delete') {
    if (list.length <= 1) { toast('至少留一套预设'); return; }
    if (!confirm(`删除预设「${cur.name}」？`)) return;
    try { saveCfx.cancel(); } catch (e) { }
    const i = list.findIndex(p => p.name === cur.name);
    cfxGallery.forget(cur.name);
    list.splice(i, 1);
    cfxApply(list[Math.max(0, i - 1)].name, true);
    saveCfg(); renderCfxPresets(); renderCfxStat();
    toast(`已删除，当前用「${cfg.cfx.current}」`);
    return;
  }
  if (act === 'harvest') {
    /* 把当前预设工作流里的 LoRA 抽到栈里（导入别人的图后手动补一步） */
    saveCfx.flush(); // 先把刚编辑的面板栈存回当前预设，再据此合并
    const got = cfxWfLoras(cur.comfy && cur.comfy.workflow);
    if (!got.length) {
      toast(cur.comfy && cur.comfy.workflow ? '这张工作流里没找到 LoRA（只认 API 格式的 lora_str / LoraLoader）' : '「' + cur.name + '」的工作流框是空的', 4000);
      return;
    }
    if (!Array.isArray(cur.comfy.loras)) cur.comfy.loras = [];
    const n = cfxLoraMerge(cur.comfy.loras, got);
    if (confirm(`从工作流里抽到 ${got.length} 个 LoRA（新增 ${n} 个）。\n\n抽完要不要清空工作流框？\n· 确定＝清空，改走内置图（LoRA 链由面板接管，推荐）\n· 取消＝保留，工作流里的 LoRA 会和面板里的重复叠加`)) cur.comfy.workflow = '';
    if (cfg.cfx.current === cur.name) {
      cfg.comfy.loras = clone(cur.comfy.loras);
      cfg.comfy.workflow = cur.comfy.workflow || '';
      renderLoraList(); syncCfxForm();
    }
    saveCfg(); renderCfxPresets(); renderCfxStat();
    toast(`已把 ${got.length} 个 LoRA 放进栈（新增 ${n} 个，现在 ${cfg.cfx.current === cur.name ? cfg.comfy.loras.length : cur.comfy.loras.length} 个）${cur.comfy.workflow ? '' : '，工作流框已清空'}`, 4200);
    return;
  }
  if (act === 'fixlora') {
    /* 旧版按名字找「内置那套」——用户删掉/改名后就找不到，而且会把代码里的旧清单盖到别的预设上。
       现在只作用于当前这套，且必须显式确认（补的是 Anima 底座的 14 支，MOSS 预设别用）。 */
    if (!confirm(`给当前预设「${cur.name}」补齐内置 waiANIMA 的 ${CFX_WAI_LORAS.length} 支 LoRA？\n\n`
      + '· 只补缺的，不动已有权重\n· 这是 Anima 底座清单，MOSS 预设不要用\n· 这会改动当前预设，先导出备份更稳')) return;
    saveCfx.flush();
    if (!cur.comfy) cur.comfy = {};                  /* 导入的残破预设也可能没带 comfy */
    if (!Array.isArray(cur.comfy.loras)) cur.comfy.loras = [];
    const n = cfxLoraRepair(cur);
    cfg.comfy.loras = clone(cur.comfy.loras);
    renderLoraList(); saveCfg(); renderCfxPresets(); renderCfxStat();
    toast(n ? `已给「${cur.name}」补回 ${n} 个 LoRA（现在 ${cur.comfy.loras.length} 个）`
      : `「${cur.name}」已经有完整的 ${CFX_WAI_LORAS.length} 个 LoRA`, 3600);
    return;
  }
  if (act === 'tpl') {
    /* 内置配置只做「模板库」，用户显式挑一套复制成新预设；不改动、不覆盖任何现有预设。 */
    const T = [
      { label: CFX_WAI_NAME, make: () => clone(CFX_WAI) },
      { label: CFX_UP_NAME, make: () => clone(CFX_UP) },
      { label: CFX_MOSS_NAME, make: () => clone(CFX_MOSS) },
      { label: CFX_MOSS_SFT_ACCEL, make: () => cfxMossSftPreset(CFX_MOSS_SFT_ACCEL, true) },
      { label: CFX_MOSS_SFT_SLOW, make: () => cfxMossSftPreset(CFX_MOSS_SFT_SLOW, false) },
      { label: CFX_MOSS_STACK_NAME, make: () => cfxMossStackPreset() },
      { label: CFX_MOSS31_NAME, make: cfxMoss31Preset }
    ];
    const v = askName('从内置模板新建一套（只新增，不改动现有预设）：\n\n'
      + T.map((t, i) => `${i + 1}. ${t.label}`).join('\n') + '\n\n输入编号：', '1');
    if (!v) return;
    const t = T[+v - 1];
    if (!t) { toast('没有这个编号'); return; }
    try { saveCfx.flush(); } catch (e) { }        /* 先把当前改动存回旧预设，别串到新预设 */
    const p = t.make();
    p.name = cfxUniqName(p.name);
    list.push(p);
    cfg.cfx.current = p.name;
    cfxApply(p.name, true);                      /* 灌进面板 + 落盘 */
    renderCfxPresets(); renderCfxStat();
    toast(`已从模板新建「${p.name}」`);
    return;
  }
  if (act === 'export' || act === 'exportall') {
    try { saveCfx.cancel(); } catch (e) { }
    cfxStash(); saveCfg();
    const obj = act === 'export'
      ? { wb_cfx: 1, preset: clone(cur) }
      : { wb_cfx: 1, current: cfg.cfx.current, presets: clone(list) };
    for (const p of obj.presets || [obj.preset]) {
      for (const l of p.comfy?.loras || []) l.name = accelPath(l.name);
    }
    const d = new Date(), p2 = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
    ccDownload(obj, act === 'export' ? `生图预设_${cur.name}_${stamp}.json` : `生图预设_全部_${stamp}.json`);
    toast(act === 'export' ? '已导出当前预设' : `已导出 ${list.length} 套预设`);
    return;
  }
  if (act === 'import') { $('#cfxFile').value = ''; $('#cfxFile').click(); }
}
function cfxUniqName(base) {
  const list = cfxList();
  let n = String(base || '预设').trim() || '预设', i = 2;
  while (list.some(p => p.name === n)) n = `${base} ${i++}`;
  return n;
}
function cfxNormPreset(p) {
  const f = p.fixed || {}, c = p.comfy || {}, q = p.params || {};
  return {
    name: String(p.name),
    fixed: {
      pos: String(f.pos == null ? '' : f.pos), neg: String(f.neg == null ? '' : f.neg),
      posAt: f.posAt === 'post' ? 'post' : 'pre', negOn: f.negOn !== false
    },
    comfy: {
      base: String(c.base || ''), sel: String(c.sel || ''), clip: String(c.clip || ''),
      clipType: String(c.clipType || ''), vae: String(c.vae || ''),
      sampler: String(c.sampler || ''), scheduler: String(c.scheduler || ''),
      workflow: String(c.workflow || ''),
      ...(c.directSlg != null ? { directSlg: cfxDirectSlg(c) } : {}),
      ...(c.pass2 ? { pass2: cfxPass2Config(c) } : {}),
      arch: String(c.arch || ''), accel: c.accel !== false,
      loras: Array.isArray(c.loras) ? c.loras.filter(l => l && l.name).map(l => {
        const wn = (l.w != null && l.w !== '' && Number.isFinite(+l.w)) ? +l.w : 1;
        const o = { name: String(l.name), w: wn };
        if (l.c === 0 || l.c) o.c = +l.c;      /* 文本编码器强度，可选，别在导入导出时丢掉 */
        if (l.off) o.off = 1;                  /* 暂时停用状态也要留住 */
        return o;
      }) : []
    },
    params: {
      steps: (+q.steps >= 1 ? +q.steps : 28),
      cfg: (q.cfg != null && q.cfg !== '' && Number.isFinite(+q.cfg) && +q.cfg >= 0) ? +q.cfg : 7
    }
  };
}
function cfxParseImport(data) {
  let arr = [];
  if (Array.isArray(data)) arr = data;
  else if (data && Array.isArray(data.presets)) arr = data.presets;
  else if (data && data.preset) arr = [data.preset];
  else if (data && data.name) arr = [data];
  return arr.filter(p => p && p.name).map(cfxNormPreset);
}
/* 生图配置：封面和星标只属于视图。浏览大图不会应用预设或触发面板的自动保存。 */
const cfxGallery = (() => {
  const root = $('#drawerCfx'), quick = $('#cfxQuick'), viewer = $('#cfxViewer');
  const photo = $('#cfxZoom img'), stage = $('#cfxZoom'), strip = $('#cfxStrip');
  const paths = {
    layers: 'M12 3 2 8l10 5 10-5-10-5ZM2 12l10 5 10-5M2 16l10 5 10-5',
    sidebar: 'M3 4h18v16H3zM10 4v16', flow: 'M3 3h7v7H3zM14 14h7v7h-7zM6 10v5q0 3 3 3h5',
    star: 'm12 2 3.1 6.5 7.1 1-5.1 5 .95 7L12 18.1l-6.2 3.4 1.1-7-5.1-5 7.1-1Z',
    folder: 'M3 5h7l2 3h9v12H3z', picture: 'M3 3h18v18H3zM3 17l5-5 3 3 5-6 5 6M8 7h.3v.3H8z',
    edit: 'm15 5 4 4M4 16 17 3q1-1 2 0l2 2q1 1 0 2L8 20l-5 1z',
    copy: 'M9 9h12v12H9zM15 6V3H3v12h3', more: 'M5 12h.3m6.7 0h.3m6.7 0h.3',
    save: 'M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM7 3v6h8V3M7 21v-8h10v8',
    expand: 'M9 3H3v6M3 3l7 7M15 3h6v6M21 3l-7 7M9 21H3v-6M3 21l7-7M15 21h6v-6M21 21l-7-7',
    plus: 'M5 12h14M12 5v14', minus: 'M5 12h14', check: 'm4 12 5 5L20 6', x: 'M5 5l14 14M19 5 5 19',
    left: 'm15 5-7 7 7 7', right: 'm9 5 7 7-7 7', down: 'm5 9 7 7 7-7'
  };
  const icon = key => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${key === 'more' ? 3.4 : 1.8}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
  $$('[data-cfx-icon]').forEach(el => { el.innerHTML = icon(el.dataset.cfxIcon); });

  const dir = 'assets/cfx-covers/';
  const files = new Map(), prefs = new Map(Object.entries(store.get('cfxView', {}) || {}));
  const save = () => store.set('cfxView', Object.fromEntries(prefs));
  const label = name => name.replace(/^【常用】\s*/, '') || name;
  const favorite = name => prefs.get(name)?.star ?? name.startsWith('【常用】');
  const source = name => prefs.get(name)?.cover ?? label(name);
  const file = name => files.get(source(name));
  const groups = [true, false], folded = new Set();
  let tab = 'cover', lastName, request, viewing, rendered = '', covers = [];
  function rename(pairs) {
    // 先取出所有旧值，支持 Agent 成批改名、互换名字。
    const moves = Array.from(pairs, ([a, b]) => [a, b, { star: favorite(a), cover: source(a) }]);
    for (const [a] of moves) prefs.delete(a);
    for (const [, b, data] of moves) prefs.set(b, data);
    save();
  }
  function copy(a, b) { prefs.set(b, { cover: source(a) }); save(); }
  function forget(name) { if (prefs.delete(name)) save(); }
  function star(name, value) {
    prefs.set(name, { ...prefs.get(name), star: value });
    folded.delete(value);
    save();
  }
  function matchGroup(from, to) {
    const list = cfxList(), a = list[from], b = list[to];
    if (a && b && favorite(a.name) !== favorite(b.name)) star(a.name, favorite(b.name));
  }
  function sidebar(show) {
    $('#cfxSidebarBtn').setAttribute('aria-expanded', String(show));
    root.classList.toggle('cfx-side-open', show);
  }
  function select(name) {
    sidebar(false);
    if (name !== cfg.cfx.current) cfxApply(name, true);
  }
  function page(next) {
    tab = next;
    const available = file(cfg.cfx.current);
    const key = tab === 'cover' && !available ? 'model' : tab;
    const panels = $('#cfxPanels');
    if (panels.dataset.page !== key) panels.scrollTop = 0;
    panels.dataset.page = key;
    for (const b of $$('[data-cfx-tab]')) {
      b.classList.toggle('hidden', b.dataset.cfxTab === 'cover' && !available);
      b.setAttribute('aria-pressed', String(b.dataset.cfxTab === key));
    }
    for (const el of $$('[data-cfx-panel]')) el.classList.toggle('hidden', el.dataset.cfxPanel !== key);
    if (key === 'cover') {
      const img = $('#cfxPosterImg'), src = dir + available + '-768.jpg';
      if (img.getAttribute('src') !== src) img.src = src;
      img.alt = label(cfg.cfx.current);
    }
  }
  function summary(p) {
    if (!p) return;
    const c = p.comfy || {}, q = p.params || {}, n = (c.loras || []).length;
    const match = /^unet:moss_image_(base|heal|sft)_/i.exec(c.sel || '');
    const model = match ? 'MOSS ' + match[1].toUpperCase() : (c.sel || '').replace(/^(unet|ckpt):/, '').replace(/\.safetensors$/i, '');
    $('#cfxStat').textContent = label(p.name);
    $('#cfxStat').title = p.name;
    $('#cfxLoraCount').textContent = n;
    $('#cfxFoot').title = cfxBrief(p);
    $('#cfxFoot').textContent = c.workflow ? cfxBrief(p) :
      [model, q.steps && q.steps + ' 步', q.cfg != null && 'CFG ' + q.cfg, n + ' LoRA',
        cfxPass2Active(c) && '二采 ' + c.pass2.scale + '×'].filter(Boolean).join(' · ');
  }
  function row(p, i) {
    const name = esc(p.name), text = esc(label(p.name)), id = file(p.name), current = p.name === cfg.cfx.current;
    const thumb = id ? `<button class="cfx-thumb" data-inspect="${name}" title="放大查看 · ${text}" aria-label="放大查看 · ${text}"><img src="${dir}${id}-128.jpg" alt="" draggable="false">${icon('expand')}</button>`
      : `<span class="cfx-thumb">${icon('layers')}</span>`;
    return `<div class="cfx-choice${current ? ' selected' : ''}">${thumb}<button class="cfx-pre${current ? ' on' : ''}" draggable="true" data-cfxgo="${name}" data-cfxat="${i}" aria-pressed="${current}" title="${name} · ${esc(cfxBrief(p))}"><span>${text}</span>${current ? icon('check') : ''}</button></div>`;
  }
  function render(list) {
    const current = cfg.cfx.current, changed = lastName !== current;
    lastName = current;
    if (changed) folded.delete(favorite(current));
    const fav = $('#cfxFavorite');
    fav.setAttribute('aria-pressed', String(favorite(current)));
    fav.title = favorite(current) ? '移出常用' : '设为常用';
    $('#cfxCount').textContent = list.length;
    const indices = new Map(list.map((p, i) => [p, i]));
    covers = [];
    const markup = groups.map(group => {
      const items = list.filter(p => favorite(p.name) === group);
      if (!items.length) return '';
      for (const p of items) if (file(p.name)) covers.push(p.name);
      const open = !folded.has(group);
      return `<button class="cfx-group" data-group="${group}" aria-expanded="${open}">${icon(group ? 'star' : 'folder')}${group ? '常用' : '其他预设'}<span>${items.length}</span>${icon(open ? 'down' : 'right')}</button>`
        + (open ? items.map(p => row(p, indices.get(p))).join('') : '');
    }).join('');
    // 同步参数也会刷新预设列表，未改变的缩略图和键盘焦点留在原处。
    if (markup !== rendered) {
      const focused = quick.contains(document.activeElement) ? document.activeElement.dataset : null;
      quick.innerHTML = rendered = markup;
      if (focused) {
        const key = ['cfxgo', 'inspect', 'group'].find(k => focused[k] != null);
        if (key) Array.from(quick.querySelectorAll('button')).find(b => b.dataset[key] === focused[key])?.focus({ preventScroll: true });
      }
    }
    if (changed && root.classList.contains('on')) quick.querySelector('.selected')?.scrollIntoView?.({ block: 'nearest' });
    $('#cfxPosition').textContent = (covers.indexOf(current) + 1) + ' / ' + covers.length;
    $$('[data-cfx-step]').forEach(b => { b.disabled = covers.length < 2; });
    page(tab);
    if (viewer.open && !covers.includes(viewing)) viewer.close();
  }
  function service(show) {
    $('#cfxServiceBtn').setAttribute('aria-expanded', String(show));
    $('#cfxSrv').classList.toggle('hidden', !show);
  }
  function open(target) {
    service(target === 'service');
    sidebar(false);
    $('#cfxMenu').classList.remove('on');
    page(target === 'model' ? 'model' : 'cover');
    quick.querySelector('.selected')?.scrollIntoView?.({ block: 'nearest' });
    if (!request && location.protocol !== 'file:') {
      request = fetch(dir + 'index.json').then(res => res.ok ? res.json() : {}).then(index => {
        for (const [name, id] of Object.entries(index)) {
          if (typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)) files.set(name, id);
        }
        render(cfxList());
      }, () => { request = null; });
    }
  }
  function step(name, by) {
    return covers[(covers.indexOf(name) + by + covers.length) % covers.length] ?? name;
  }
  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const data = b.dataset;
    if (data.cfxTab) { sidebar(false); page(data.cfxTab); }
    else if (data.cfxAction) cfxMenuAction(data.cfxAction);
    else if (data.cfxStep) select(step(cfg.cfx.current, Number(data.cfxStep)));
    else if (data.inspect || b.id === 'cfxPoster') inspect(data.inspect || cfg.cfx.current);
    else if (b.id === 'cfxSidebarBtn') sidebar(!root.classList.contains('cfx-side-open'));
    else if (b.id === 'cfxServiceBtn') service($('#cfxSrv').classList.contains('hidden'));
    else if (b.id === 'cfxFavorite') {
      star(cfg.cfx.current, !favorite(cfg.cfx.current));
      render(cfxList());
      quick.querySelector('.selected')?.scrollIntoView?.({ block: 'nearest' });
    } else if (data.group) {
      const key = data.group === 'true';
      if (folded.has(key)) folded.delete(key); else folded.add(key);
      render(cfxList());
    }
  });

  // 大图单独持有浏览位置。缩放按实际图片边界限制拖动，不把预设编辑表单搬进弹窗。
  let zoom = 1, x = 0, y = 0, drag, moved = false;
  function position() {
    const limit = length => Math.max(0, length * (zoom - 1) / 2);
    const maxX = limit(stage.clientWidth), maxY = limit(stage.clientHeight);
    x = Math.max(-maxX, Math.min(x, maxX));
    y = Math.max(-maxY, Math.min(y, maxY));
    photo.style.transform = `translate(${x}px,${y}px) scale(${zoom})`;
    stage.classList.toggle('zoomed', zoom > 1);
    stage.setAttribute('aria-label', zoom > 1 ? '还原大小' : '放大画面');
    $('[data-zoom="0"]').textContent = Math.round(zoom * 100) + '%';
    $('[data-zoom="-1"]').disabled = zoom <= 1;
    $('[data-zoom="1"]').disabled = zoom >= 3;
  }
  function magnify(value, event) {
    const rect = stage.getBoundingClientRect();
    const cx = event ? event.clientX - rect.left - rect.width / 2 : 0;
    const cy = event ? event.clientY - rect.top - rect.height / 2 : 0;
    const next = Math.max(1, Math.min(3, value));
    x = cx - (cx - x) * next / zoom;
    y = cy - (cy - y) * next / zoom;
    zoom = next;
    position();
  }
  function inspect(name) {
    if (!file(name)) return;
    viewing = name;
    if (!viewer.open) {
      strip.innerHTML = covers.map(n => `<button data-slide="${esc(n)}" title="${esc(n)}"><img src="${dir}${file(n)}-128.jpg" alt="${esc(label(n))}" draggable="false"></button>`).join('');
      viewer.showModal();
      $('#cfxExit').focus({ preventScroll: true });
    }
    $('#cfxViewName').textContent = label(name);
    const use = $('#cfxUse');
    use.disabled = name === cfg.cfx.current;
    use.textContent = use.disabled ? '当前预设' : '选用这套';
    for (const b of strip.children) b.setAttribute('aria-pressed', String(b.dataset.slide === name));
    strip.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    photo.alt = label(name);
    photo.src = dir + file(name) + '.png';
    zoom = 1; x = y = 0; drag = null; moved = false;
    position();
  }
  viewer.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (e.target === viewer || b?.id === 'cfxExit') return viewer.close();
    if (!b) return;
    const data = b.dataset;
    if (data.slide) inspect(data.slide);
    else if (data.viewStep) inspect(step(viewing, Number(data.viewStep)));
    else if (data.zoom) magnify(+data.zoom ? zoom + Number(data.zoom) * .25 : 1);
    else if (b === stage && (!moved || !e.detail)) magnify(zoom > 1 ? 1 : 2, e.detail ? e : null);
    else if (b.id === 'cfxUse') {
      viewer.close();
      select(viewing);
    }
  });
  viewer.addEventListener('close', () => {
    if (viewer.open) return;
    photo.removeAttribute('src');
    strip.replaceChildren();
    drag = null;
  });
  viewer.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Escape') viewer.close();
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') inspect(step(viewing, e.key === 'ArrowLeft' ? -1 : 1));
    else if (['+', '=', '-', '0'].includes(e.key)) magnify(e.key === '0' ? 1 : zoom + (e.key === '-' ? -.25 : .25));
    else return;
    e.preventDefault(); e.stopPropagation();
  });
  stage.addEventListener('wheel', e => {
    e.preventDefault();
    magnify(zoom - Math.sign(e.deltaY) * .125, e);
  }, { passive: false });
  stage.addEventListener('pointerdown', e => {
    moved = false;
    if (zoom <= 1 || e.button !== 0) return;
    drag = { id: e.pointerId, x, y, startX: e.clientX, startY: e.clientY };
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY;
    if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
    x = drag.x + dx; y = drag.y + dy; position();
  });
  stage.addEventListener('lostpointercapture', () => { drag = null; });
  window.addEventListener('resize', () => { if (viewer.open) position(); });
  return { render, summary, open, select, copy, rename, forget, matchGroup };
})();
$('#cfxPreset').addEventListener('change', e => cfxApply(e.target.value));
$('#cfxQuick').addEventListener('click', e => {
  const b = e.target.closest('[data-cfxgo]');
  if (!b) return;
  if (Date.now() - cfxDragEndAt < 350) return;   /* 刚拖完手一松那下可能带出 click，别顺手切过去 */
  cfxGallery.select(b.dataset.cfxgo);
});
/* 拖动预设换位置（和 LoRA 栈同一个手感：拖到谁身上就插到那位）
   顺序＝cfg.cfx.presets 的顺序，下拉框跟着变；当前选中按名字跟，不受影响。 */
let cfxDragAt = -1, cfxDragEndAt = 0;
$('#cfxQuick').addEventListener('dragstart', e => {
  const b = e.target.closest('[data-cfxgo]');
  if (!b) { e.preventDefault(); return; }
  cfxDragAt = +b.dataset.cfxat;
  b.classList.add('drag');
  try { e.dataTransfer.setData('text/plain', String(cfxDragAt)); e.dataTransfer.effectAllowed = 'move'; } catch (er) { }
});
$('#cfxQuick').addEventListener('dragover', e => {
  if (cfxDragAt < 0) return;
  e.preventDefault();
  try { e.dataTransfer.dropEffect = 'move'; } catch (er) { }
  const b = e.target.closest('.cfx-choice')?.querySelector('[data-cfxgo]');
  $$('#cfxQuick [data-cfxgo]').forEach(x => x.classList.toggle('drop', !!b && x === b));
});
$('#cfxQuick').addEventListener('drop', e => {
  if (cfxDragAt < 0) return;
  const b = e.target.closest('.cfx-choice')?.querySelector('[data-cfxgo]');
  e.preventDefault();
  /* 落在空白处＝挪到队尾 */
  const to = b ? +b.dataset.cfxat : cfxList().length - 1;
  const from = cfxDragAt;
  cfxDragAt = -1;
  cfxDragEndAt = Date.now();
  if (b) cfxGallery.matchGroup(from, to);
  cfxMovePreset(from, to);
});
$('#cfxQuick').addEventListener('dragend', () => {
  cfxDragAt = -1;
  cfxDragEndAt = Date.now();
  $$('#cfxQuick [data-cfxgo]').forEach(x => x.classList.remove('drop', 'drag'));
});
$('#cfxMenuBtn').addEventListener('click', e => {
  e.stopPropagation();
  $('#cfxMenu').classList.toggle('on');
});
$('#cfxMenu').addEventListener('click', e => {
  const b = e.target.closest('[data-cfx]');
  if (!b) return;
  $('#cfxMenu').classList.remove('on');
  cfxMenuAction(b.dataset.cfx);
});
document.addEventListener('click', e => {
  if (!e.target.closest('#cfxMenuBtn,#cfxMenu')) $('#cfxMenu').classList.remove('on');
});
$('#cfxFile').addEventListener('change', async e => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  try {
    /* ⚠️ 顺序很关键（2026-11-15 用户报障「导入后 LoRA 不对」）：
       这次 change 事件本身会被 #drawerCfx 上的捕获监听排进 saveCfx 的防抖队列，
       而 cfxApply 开头又会 saveCfx.flush()。如果那之前先改过 cfg.cfx.current，
       flush → cfxStash() 就会把「切换前的空面板」写进刚导入的新预设，
       把它的 fixed/comfy/params 全洗成默认值（LoRA 栈清空、架构/底模/步数全丢）。
       所以：① 先 flush，把待存的改动落回**旧**预设；② current 交给 cfxApply 自己切。 */
    try { saveCfx.flush(); } catch (e2) { }
    const list = cfxParseImport(JSON.parse(await f.text()));
    if (!list.length) throw new Error('里面没有可识别的预设');
    const add = cfxList();
    let n = 0;
    list.forEach(p => {
      const ex = add.find(x => x.name === p.name);
      if (ex) { ex.fixed = p.fixed; ex.comfy = p.comfy; ex.params = p.params; }
      else { p.name = cfxUniqName(p.name); add.push(p); }
      n++;
    });
    cfxApply(list[list.length - 1].name);      /* 由 cfxApply 内部切 current，别提前改 */
    renderCfxPresets(); renderCfxStat();
    toast(`已导入 ${n} 套预设`);
  } catch (err) {
    toast(String((err && err.message) || err), 4000);
  }
});
function cfxSaveNow() {
  saveCfx.cancel();
  cfxStash();
  saveCfg();
  saveCfg.flush();
  renderCfxPresets();
  renderCfxStat();
}
/* 底模 / CLIP 变更：左栏（#ckpt / #clip）与生图配置抽屉（#cfxModel / #cfxClip）共用，双向同步并立即写入当前预设 */
async function onModelPick(val) {
  cfg.comfy.sel = val;
  const targetPreset = cfg.cfx && cfg.cfx.current;
  const targetSel = cfg.comfy.sel;
  if (typeof renderModelSelects === 'function') renderModelSelects();
  cfxSaveNow();
  const ok = await applyModelSel();      /* 体检 + 定 CLIP/VAE + 刷新现况 */
  if (ok !== false && (cfg.cfx && cfg.cfx.current) === targetPreset && cfg.comfy.sel === targetSel) {
    if (typeof renderClipSelects === 'function') renderClipSelects();
    cfxSaveNow();
  }
}
function onClipPick(val) {
  cfg.comfy.clip = val;
  if (typeof renderClipSelects === 'function') renderClipSelects();
  cfxSaveNow();
}
/* 步数 / CFG 变更：左栏（#steps / #cfg）与生图配置抽屉（#cfxSteps / #cfxCfg）共用，双向同步并立即写入当前预设与 localStorage */
function onStepsCfgEdit(k, raw, fromId) {
  const s = String(raw == null ? '' : raw).trim();
  if (s === '') return false;
  const n = Number(s);
  if (!Number.isFinite(n)) return false;
  const v = k === 'steps' ? (n >= 1 ? Math.round(n) : NaN) : (n >= 0 ? n : NaN);
  if (!Number.isFinite(v)) return false;
  cfg.params[k] = v;
  const twinId = fromId === k ? (k === 'steps' ? 'cfxSteps' : 'cfxCfg') : k;
  const twin = $('#' + twinId);
  if (twin && document.activeElement !== twin) twin.value = v;
  cfxSaveNow();
  return true;
}
const cfxModelSel = $('#cfxModel');
if (cfxModelSel) cfxModelSel.addEventListener('change', e => onModelPick(e.target.value));
const cfxClipSel = $('#cfxClip');
if (cfxClipSel) cfxClipSel.addEventListener('change', e => onClipPick(e.target.value));
$('#cfxSaveSnap').addEventListener('click', () => {
  cfxSaveNow();
  toast(`已存进「${cfg.cfx.current}」`);
});
/* 窗口里任何改动 → 防抖后回写当前预设 + 落盘（顶层服务地址栏不跟预设走；#cfxModel/#cfxClip/#cfxSteps/#cfxCfg 已立即落盘） */
const saveCfx = makeSaver(() => { cfxStash(); saveCfg(); renderCfxPresets(); renderCfxStat(); }, 450);
['input', 'change'].forEach(ev => $('#drawerCfx').addEventListener(ev, e => {
  if (e.target.closest('.cfx-accel')) return;
  if (window.__WB_CFX_SYNC__ && e.target.closest('#loraList')) return;
  if (e.target && e.target.closest && e.target.closest('#cfxSrv')) return;
  if (e.target && (e.target.id === 'cfxModel' || e.target.id === 'cfxClip' || e.target.id === 'cfxSteps' || e.target.id === 'cfxCfg')) return;
  saveCfx();
}, true));
/* 左栏与窗口内步数 / CFG：统一走 onStepsCfgEdit 双向同步并立即落盘（与 #ckpt / #clip 一致） */
[['steps', 'steps'], ['cfg', 'cfg'], ['cfxSteps', 'steps'], ['cfxCfg', 'cfg']].forEach(([id, k]) => {
  const el = $('#' + id);
  if (!el) return;
  el.addEventListener('input', e => onStepsCfgEdit(k, e.target.value, id));
  const commit = e => {
    onStepsCfgEdit(k, e.target.value, id);
    e.target.value = cfg.params[k];
  };
  el.addEventListener('change', commit);
  el.addEventListener('blur', commit);
});

/* 看这套参数最终提交给 ComfyUI 的是什么图（纯预览，不提交） */
$('#btnWfView').addEventListener('click', () => {
  let wf, custom = false;
  let size = currentSize();
  try {
    const replay = cfxReplayShot();
    if (replay) size = replay;
    wf = replay ? replay.wf : parseCustomWorkflow();
    custom = !!wf;
    if (!wf) wf = defWorkflow('（正面提示词会填在这里）', '（负面提示词会填在这里）', 0, 1);
    else if (!replay) { cfxSyncModelNode(wf); if (typeof cfxInjectCharLora === 'function') cfxInjectCharLora(wf); }
  } catch (e) { toast(String((e && e.message) || e), 4200); return; }
  const ids = Object.keys(wf);
  const lines = ids.map(id => {
    const n = wf[id] || {};
    const s = n.inputs || {};
    let tip = '';
    if (n.class_type === 'UNETLoader') tip = s.unet_name;
    else if (n.class_type === 'ModelMergeMOSSImage' && n._meta?.wbMossDetail) tip = CFX_MOSS31_LABEL;
    else if (n.class_type === 'CheckpointLoaderSimple') tip = s.ckpt_name;
    else if (n.class_type === 'CLIPLoader') tip = `${s.clip_name}（${s.type}）`;
    else if (n.class_type === 'VAELoader') tip = s.vae_name;
    else if (n.class_type === 'LoraLoader') tip = `${s.lora_name} ×${s.strength_model}`;
    else if (n.class_type === 'LoraLoaderModelOnly') tip = `${s.lora_name} ×${s.strength_model}（仅模型）`;
    else if (n.class_type === 'ModelSamplingAuraFlow') tip = `shift ${s.shift} · ${s.sampling}`;
    else if (n.class_type === 'SkipLayerGuidanceDiTSimple') tip = `single ${s.single_layers} · ${s.start_percent}~${s.end_percent}`;
    else if (n.class_type === 'EmptyFlux2LatentImage') tip = `${s.width}×${s.height}`;
    else if (n.class_type === 'KSampler') tip = `${s.sampler_name}/${s.scheduler} · ${s.steps} 步 · CFG ${s.cfg}` + (id === 'p2_sample' ? ` · 二采降噪 ${s.denoise}` : '');
    else if (n.class_type === 'EmptyLatentImage') tip = `${s.width}×${s.height}`;
    else if (n.class_type === 'CLIPTextEncode') tip = String(s.text || '').slice(0, 46) + (String(s.text || '').length > 46 ? '…' : '');
    else if (n.class_type === 'VAEEncode') tip = id === 'p2_encode' ? '一采放大图 → 二采 latent' : '参考图→初始 latent（图生图）';
    else if (n.class_type === 'ImageScaleBy') tip = `${s.upscale_method} · ${s.scale_by}×`;
    else if (n.class_type === 'ImageScale') tip = `${s.width}×${s.height} · ${s.crop}`;
    else if (n.class_type === 'ImageScaleToTotalPixels') tip = `${s.megapixels}MP`;
    else if (n.class_type === 'MOSSImageControl') tip = `深度控制 ×${s.strength} · ${s.start_percent}~${s.end_percent}`;
    else if (n.class_type === 'AnimaLLLiteApply') tip = `llLite 线稿 ×${s.strength} · 0~${s.end_percent}`;
    else if (n.class_type === 'ModelPatchLoader') tip = s.name;
    else if (n.class_type === 'DepthAnythingV2Preprocessor') tip = s.ckpt_name;
    return `${String(id).padEnd(6)} ${String(n.class_type || '?').padEnd(22)} ${tip}`;
  });
  const body = [
    custom ? '===== 用的是「自定义工作流」框里的 JSON =====' : '===== 用的是内置最简图（框里留空就是它）=====',
    `预设：${cfg.cfx.current} · ${cfxBrief(cfxCur())}`,
    `共 ${ids.length} 个节点 · 尺寸 ${size.w}×${size.h}`,
    '',
    '节点清单：',
    ...lines,
    '',
    '===== 完整 JSON（API 格式）=====',
    JSON.stringify(wf, null, 1)
  ].join('\n');
  openCtxView('本次提交的 ComfyUI 工作流', body, `${ids.length} 节点 · ${custom ? '自定义' : '内置最简图'}`);
});
/* 把内置最简图写进文本框：想手改细节（换 sampler 节点、加 detailer）时从这里起步 */
$('#btnWfFill').addEventListener('click', () => {
  try {
    const wf = defWorkflow('（正面提示词：出图时会被自动替换）', '（负面提示词：出图时会被自动替换）', 0, 1, { skipCharLora: true });
    const s = JSON.stringify(wf, null, 1);
    $('#setWorkflow').value = s;
    cfg.comfy.workflow = s;
    syncPass2Controls();
    saveCfx();
    const m = $('#wfMsg'); if (m) { m.textContent = `已写入 ${Object.keys(wf).length} 个节点（修改 LoRA 后需重新写入）`; m.style.color = 'var(--ok)'; }
    toast('已写入内置最简图');
  } catch (e) { toast(String((e && e.message) || e), 4000); }
});
$('#btnWfClear').addEventListener('click', () => {
  $('#setWorkflow').value = '';
  cfg.comfy.workflow = '';
  syncPass2Controls();
  saveCfx();
  const m = $('#wfMsg'); if (m) { m.textContent = '已清空，回到内置最简图'; m.style.color = 'var(--ok)'; }
});
/* （步数 / CFG 双向同步与即时落盘已统一绑定在上方 onStepsCfgEdit） */

/* 生图配置窗口：只在顶栏「ComfyUI 生图配置」进，设置里不再重复一个跳转按钮 */
function openCfx(target) {
  syncCfxForm();
  showDrawer('#drawerCfx');
  cfxGallery.open(target);
  /* 还没读过 LoRA 清单就顺手拉一次，省得每次先去点 ↻（失败不吵，用户还可以手动点） */
  if (!comfy.loras.length) {
    loadComfyMeta().then(ok => { if (ok) { renderLoraPicker(); renderLoraList(); } });
  }
}
$('#btnModels2').addEventListener('click', async () => {
  toast('读取模型列表…');
  const ok = await loadComfyMeta();
  syncCfxForm();
  toast(ok ? '模型已刷新' : '读取失败：ComfyUI 没连上？看右上角状态');
});

/* 自动保存兜底：设置抽屉里任何输入/勾选/下拉都触发保存，
   以后加新控件不必再逐个接 saveCfg；用捕获阶段是为了连「目标元素自己的 handler 还没跑」也先记一笔，
   真正写入发生在防抖回调里，那时 cfg 已被各 handler 更新，读到的一定是新值 */
['input', 'change'].forEach(ev => $('#drawerSet').addEventListener(ev, () => saveCfg(), true));
/* 关标签页 / 切到别的窗口 / 手机息屏：防抖还没到点就先把 cfg 落盘 */
let wbResetting = false;
function flushSave() { if (wbResetting) return; saveCfx.flush(); saveCfg.flush(); saveWork.flush(); if (typeof logFlush === 'function') logFlush(); }
['pagehide', 'beforeunload'].forEach(ev => window.addEventListener(ev, flushSave));
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });

/* 改地址 / 模型 / Key：写进 cfg.ai（发请求读这里），同时回写当前预设 */
function onAiFieldEdit() {
  aiPresetsInit();
  aiPresetStash();
  saveCfg();
  renderAiPresets();
  syncAiThink();     /* 换模型就换字段（gemini 3+ 用 thinkingLevel、2.5 用 thinkingBudget） */
  syncAiModelWarn(); /* 4 系的区域 / 计费提示跟着模型名走 */
}
$('#setAiBase').addEventListener('input', e => { cfg.ai.base = e.target.value.trim(); onAiFieldEdit(); syncAiSa(); });
$('#setAiModel').addEventListener('input', e => { cfg.ai.model = e.target.value.trim(); onAiFieldEdit(); });
/* 模型速选：点一下等于手打一遍（走同一条写入路径，预设快照 / 脏标记都不会漏） */
const aiModelChips = $('#aiModelChips');
if (aiModelChips) aiModelChips.addEventListener('click', e => {
  const b = e.target.closest('[data-md]');
  if (!b) return;
  cfg.ai.model = String(b.dataset.md || '').trim();
  const inp = $('#setAiModel');
  if (inp) inp.value = cfg.ai.model;
  onAiFieldEdit();
  toast(`模型已切到 ${cfg.ai.model}`, 2200);
});
$('#setAiKey').addEventListener('input', e => { cfg.ai.key = e.target.value.trim(); onAiFieldEdit(); });
/* 拉取模型列表：按当前这套配置（协议 / 地址 / 密钥 / 项目 / 区域）去问接口要清单，
   拉到就地铺成可点的清单；失败把接口原话显示在下面那行，不清空手填的模型名 */
const aiPullBtn = $('#aiModelPull');
if (aiPullBtn) aiPullBtn.addEventListener('click', async () => {
  const st = $('#aiModelPullStat');
  aiPullBtn.disabled = true;
  const label = aiPullBtn.textContent;
  aiPullBtn.textContent = '拉取中…';
  if (st) { st.style.color = 'var(--faint)'; st.textContent = ''; }
  try {
    const list = await aiFetchModelList();
    AIMODEL_CACHE = list;
    const box = $('#aiModelPick');
    if (box) box.hidden = false;
    const fl = $('#aiModelPickFilter');
    if (fl) fl.value = '';
    renderAiModelPick('');
    if (st) { st.style.color = 'var(--faint)'; st.textContent = `共 ${list.length} 个模型`; }
  } catch (err) {
    AIMODEL_CACHE = [];
    const box = $('#aiModelPick');
    if (box) box.hidden = true;
    if (st) { st.style.color = 'var(--bad)'; st.textContent = String((err && err.message) || err); }
  } finally {
    aiPullBtn.disabled = false;
    aiPullBtn.textContent = label;
  }
});
const aiPickList = $('#aiModelPickList');
if (aiPickList) aiPickList.addEventListener('click', e => {
  const b = e.target.closest('[data-mdl]');
  if (!b) return;
  setAiModelValue(b.dataset.mdl);
  renderAiModelPick($('#aiModelPickFilter') ? $('#aiModelPickFilter').value : '');
});
const aiPickFilter = $('#aiModelPickFilter');
if (aiPickFilter) aiPickFilter.addEventListener('input', e => renderAiModelPick(e.target.value));
const aiPickClose = $('#aiModelPickClose');
if (aiPickClose) aiPickClose.addEventListener('click', () => { const box = $('#aiModelPick'); if (box) box.hidden = true; });
const pjEl = $('#setAiProject');
if (pjEl) pjEl.addEventListener('input', e => { cfg.ai.project = e.target.value.trim(); onAiFieldEdit(); syncAiSa(); });
/* 接入方式：只换鉴权与端点，已经填好的 Key / 区域 / 项目都留着，切回来还是原样 */
const authSel = $('#setAiAuth');
if (authSel) authSel.addEventListener('change', e => {
  cfg.ai.auth = e.target.value === 'sa' ? 'sa' : 'key';
  onAiFieldEdit();
  applyAiKindUi();
  syncAiSa();
  const m = $('#aiTestMsg'); if (m) m.textContent = '';
});
/* 服务账号 JSON：私钥里全是换行和空格，一个字都不能 trim；换私钥等于换身份，旧 token 立刻作废 */
const saTa = $('#setAiSaJson');
if (saTa) saTa.addEventListener('input', e => {
  cfg.ai.saJson = e.target.value;
  GSA_TOK = { key: '', token: '', exp: 0 };
  onAiFieldEdit();
  syncAiSa();
});
const saBtn = $('#aiSaFileBtn');
if (saBtn) saBtn.addEventListener('click', () => $('#aiSaFile').click());
const saFile = $('#aiSaFile');
if (saFile) saFile.addEventListener('change', async e => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  try {
    const txt = await f.text();
    cfg.ai.saJson = txt;
    GSA_TOK = { key: '', token: '', exp: 0 };
    onAiFieldEdit();
    syncAiSa();
    const c = geminiSaCreds();
    toast(c ? `已读入 ${f.name}：${c.email}` : `已读入 ${f.name}，但里面没有 client_email / private_key`, 3600);
  } catch (err) { toast(String((err && err.message) || err)); }
  e.target.value = '';               /* 允许重复选同一个文件 */
});
const saClr = $('#setAiSaClear');
if (saClr) saClr.addEventListener('click', () => {
  cfg.ai.saJson = '';
  GSA_TOK = { key: '', token: '', exp: 0 };
  onAiFieldEdit();
  syncAiSa();
  toast('已清掉服务账号 JSON');
});
$('#setAiKind').addEventListener('change', e => {
  // 从已有 Key 接口选订阅时切到独立预设，不覆盖原来的地址和凭证。
  if (e.target.value === 'codex') return aiPresetApply(aiCodexPreset().name);
  if (cfg.ai.kind === 'codex') {
    cfg.ai.model = e.target.value === 'gemini' ? GEMINI_DEFAULT_MODEL : DEF.ai.model;
    cfg.ai.base = e.target.value === 'gemini' ? 'global' : DEF.ai.base;
    $('#setAiModel').value = cfg.ai.model;
    $('#setAiBase').value = cfg.ai.base;
  }
  cfg.ai.kind = e.target.value === 'gemini' ? 'gemini' : 'openai';
  const fixed = aiKindFix(cfg.ai.kind);   /* 换协议就得换地址/模型，不然请求打不到对的门 */
  onAiFieldEdit();
  applyAiKindUi();
  if (fixed) { syncAiFields(); toast(fixed); }
  const m = $('#aiTestMsg'); if (m) m.textContent = '';
});

/* 预设操作：切换 / 新建 / 另存为 / 重命名 / 导入导出 / 删除 —— 设置抽屉和主界面快捷下拉共用一套逻辑。
   四个并排按钮已经收进 ⚙ 下拉（跟上下文 / 出图预设一个手感），横向只占一个齿轮的位置。 */
$('#setAiPreset').addEventListener('change', e => aiPresetApply(e.target.value));
$('#aiPresetQuick').addEventListener('change', e => aiPresetApply(e.target.value));
function aiPresetNew() {
  const raw = prompt('新预设名称（例：OpenAI / 硅基流动 / DeepSeek 备用）：', '预设 ' + (aiPresetList().length + 1));
  if (raw == null || !String(raw).trim()) return;
  aiPresetStash();
  const name = aiPresetUniq(raw);
  /* 新预设继承当前接口类型：在 Gemini 下点新增，就是再建一套 Gemini */
  const kind = aiProtocol(cfg.ai.kind);
  const defBase = kind === 'codex' ? '' : kind === 'gemini' ? 'global' : DEF.ai.base;
  const defModel = kind === 'codex' ? '' : kind === 'gemini' ? GEMINI_DEFAULT_MODEL : DEF.ai.model;
  aiPresetList().push({
    name, kind, base: defBase, model: defModel, key: '', project: '',
    auth: kind === 'gemini' && aiAuth() === 'sa' ? 'sa' : 'key', saJson: '',
    anti: aiAntiNorm(null), mix: aiMixNorm(null), fill: aiFillNorm(null), think: aiThinkNorm(null),
    stream: false
  });
  cfg.ai.current = name; cfg.ai.kind = kind;
  cfg.ai.base = defBase; cfg.ai.model = defModel; cfg.ai.key = '';
  cfg.ai.project = '';
  cfg.ai.auth = kind === 'gemini' && aiAuth() === 'sa' ? 'sa' : 'key';
  cfg.ai.saJson = '';      /* 服务账号 JSON 不继承：私钥是按项目发的，别拿 A 项目的去填 B 项目 */
  /* anti / mix / fill 已解绑归「破甲 / 防截断」引擎预设管，新建接口预设不动它们 */
  cfg.ai.think = aiThinkNorm(null);    /* 思考强度也一样，先留默认由服务端决定 */
  cfg.ai.stream = false;               /* 流式默认关：新接口认不认 stream / alt=sse 得试过才知道 */
  saveCfg(); syncAiFields();
  const m = $('#aiTestMsg'); if (m) m.textContent = '';
  setTimeout(() => $(kind === 'codex' ? '#setAiModel' : '#setAiBase').focus(), 60);
  toast(`已新建「${name}」` + (kind === 'codex' ? '' : '，填好地址 / 模型 / Key 后点测试连接'));
}
function aiPresetDup() {
  const cur = aiPresetCur();
  if (!cur) return;
  const raw = prompt('复制成新预设，起个名字：', cur.name + ' 副本');
  if (raw == null || !String(raw).trim()) return;
  aiPresetStash();
  const name = aiPresetUniq(raw);
  aiPresetList().push({
    name, kind: aiProtocol(cfg.ai.kind), base: cfg.ai.base, model: cfg.ai.model, key: cfg.ai.key,
    project: cfg.ai.project || '',
    auth: cfg.ai.auth === 'sa' ? 'sa' : 'key', saJson: cfg.ai.saJson || '',
    anti: aiAntiNorm(cfg.ai.anti), mix: aiMixNorm(cfg.ai.mix), fill: aiFillNorm(cfg.ai.fill), think: aiThinkNorm(cfg.ai.think),
    stream: !!cfg.ai.stream
  });
  cfg.ai.current = name;
  saveCfg(); syncAiFields();
  toast(`已复制为「${name}」` + (cfg.ai.kind === 'codex' ? '' : '，可以直接改 Key'));
}
function aiPresetRename() {
  const cur = aiPresetCur();
  if (!cur) return;
  const v = String(prompt('改名为：', cur.name) || '').trim();
  if (!v || v === cur.name) return;
  if (aiPresetList().some(p => p.name === v)) { toast('已经有同名预设了'); return; }
  const oldName = cur.name;
  cur.name = v;
  cfg.ai.current = v;
  if (cfg.rev && cfg.rev.api === oldName) cfg.rev.api = v;
  if (cfg.comic && cfg.comic.api === oldName) cfg.comic.api = v;
  if (cfg.comic && cfg.comic.execApi === oldName) cfg.comic.execApi = v;
  saveCfg(); syncAiFields();
  toast('已改名为「' + v + '」');
}
function aiPresetDel() {
  const list = aiPresetList();
  const cur = aiPresetCur();
  if (!cur) return;
  if (list.length <= 1) { toast('至少留一套预设'); return; }
  if (!confirm(`删除预设「${cur.name}」？里面的地址和 Key 会一起没。`)) return;
  const i = list.findIndex(p => p.name === cur.name);
  list.splice(i, 1);
  aiPresetApply(list[Math.max(0, i - 1)].name, true);
  toast(`已删除「${cur.name}」，当前用「${cfg.ai.current}」`);
}
/* 导入导出只带接口这一套（名字 / 协议 / 地址 / 模型 / Key / 项目 / 接入方式 / 反截断），不碰上下文和出图配置 */
function aiPresetPack(p) {
  if (p.kind === 'codex') return { name: p.name, kind: 'codex', model: p.model || '',
    think: aiThinkNorm(p.think), stream: false, fill: aiFillNorm(null) };
  return {
    name: p.name, kind: p.kind === 'gemini' ? 'gemini' : 'openai',
    base: p.base || '', model: p.model || '', key: p.key || '',
    project: p.project || '', auth: p.auth === 'sa' ? 'sa' : 'key', saJson: p.saJson || '',
    anti: aiAntiNorm(p.anti), mix: aiMixNorm(p.mix), fill: aiFillNorm(p.fill), think: aiThinkNorm(p.think),
    stream: !!p.stream
  };
}
function aiSaveJson(name, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function aiPresetExport() {
  const cur = aiPresetCur();
  if (!cur) return;
  const one = aiPresetPack(cur);
  const txtLen = (one.fill.sysText || '').length + (one.fill.usrText || '').length;
  const msgs = [];
  if (one.key) msgs.push(`带「${one.name}」的 API Key 明文`);
  if (one.saJson) msgs.push('带服务账号私钥明文（能直接拿去调你的 GCP 项目）');
  if (txtLen) msgs.push(`带 ${txtLen} 字自定义填充文本（内置库不带，导入后仍取内置）`);
  if (msgs.length && !confirm(`导出文件会${msgs.join('，还会')}，只在自己设备间搬。继续？`)) return;
  aiSaveJson('ai-preset-' + String(one.name).replace(/[\\/:*?"<>|\s]/g, '_') + '.json',
    { app: 'workbench-v2', type: 'ai-preset', version: 1, preset: one });
  toast('已导出「' + one.name + '」');
}
function aiPresetExportAll() {
  const list = aiPresetList().map(aiPresetPack);
  const txtLen = list.reduce((n, p) => n + (p.fill.sysText || '').length + (p.fill.usrText || '').length, 0);
  const msgs = [];
  if (list.some(p => p.key)) msgs.push('所有 API Key 明文');
  if (list.some(p => p.saJson)) msgs.push('服务账号私钥明文');
  if (txtLen) msgs.push(`${txtLen} 字自定义填充文本`);
  if (msgs.length && !confirm(`导出文件会带${msgs.join(' + ')}，只在自己设备间搬。继续？`)) return;
  aiSaveJson('ai-presets.json', { app: 'workbench-v2', type: 'ai-presets', version: 1, presets: list });
  toast(`已导出 ${list.length} 套预设`);
}
async function aiPresetImportFile(file) {
  try {
    const d = JSON.parse(await file.text());
    let arr = [];
    if (Array.isArray(d)) arr = d;
    else if (Array.isArray(d.presets)) arr = d.presets;
    else if (d.preset && typeof d.preset === 'object') arr = [d.preset];
    else if (d.base || d.model || d.key) arr = [d];       /* 单个裸 preset，没有包装层 */
    arr = arr.filter(p => p && typeof p === 'object' && (p.name || p.base || p.model));
    if (!arr.length) { toast('这个文件里没有能认的接口预设'); return; }
    arr.forEach(p => {
      /* 重名自动加 (2)，别让导入把现有那套顶掉 */
      if (p.kind === 'codex') p = aiPresetPack(p);
      aiPresetList().push({
        name: aiPresetUniq(p.name || p.model || '导入的预设'),
        kind: aiProtocol(p.kind),
        base: p.base || '', model: p.model || '', key: p.key || '',
        project: p.project || '', auth: p.auth === 'sa' ? 'sa' : 'key', saJson: p.saJson || '',
        anti: aiAntiNorm(p.anti), mix: aiMixNorm(p.mix), fill: aiFillNorm(p.fill), think: aiThinkNorm(p.think),
        stream: !!p.stream
      });
    });
    saveCfg(); syncAiFields();
    toast(`已导入 ${arr.length} 套接口预设`);
  } catch (e) {
    toast(String((e && e.message) || e));
  }
}
function aiMenuAction(act) {
  if (act === 'new') aiPresetNew();
  else if (act === 'dup') aiPresetDup();
  else if (act === 'rename') aiPresetRename();
  else if (act === 'import') $('#aiFile').click();
  else if (act === 'export') aiPresetExport();
  else if (act === 'exportall') aiPresetExportAll();
  else if (act === 'delete') aiPresetDel();
}
$('#aiMenuBtn').addEventListener('click', e => {
  e.stopPropagation();
  $('#aiMenu').classList.toggle('on');
});
document.addEventListener('click', e => {
  if (!e.target.closest('.cc-menuwrap')) $('#aiMenu').classList.remove('on');
});
$('#aiMenu').addEventListener('click', e => {
  const b = e.target.closest('[data-ai]');
  if (!b) return;
  $('#aiMenu').classList.remove('on');
  aiMenuAction(b.dataset.ai);
});
$('#aiFile').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';                 /* 清掉 value，同一个文件能再导入一次 */
  if (f) await aiPresetImportFile(f);
});

/* 反截断：开关跟着当前接口预设走 —— 改一下顺手回写预设，切到别的服务商再切回来还是这套设置 */
[['setAiAntiOn', 'on'], ['setAiAntiRepair', 'repair'], ['setAiAntiResume', 'resume'], ['setAiAntiHint', 'hint']].forEach(([id, key]) => {
  const el = $('#' + id);
  if (!el) return;
  el.addEventListener('change', e => {
    aiAnti()[key] = e.target.checked;
    engStash();
    saveCfg();
    syncAiAnti();
    if (key === 'on' && e.target.checked) {
      toast(`反截断已对「${engCurName()}」开启：交稿 JSON 断了会自动补，补不回来就再要一轮「接着写」`, 4200);
    }
    if (key === 'on' && !e.target.checked) toast(`反截断已对「${engCurName()}」关闭`);
  });
});

/* 预览实际发送：先列本次注入了哪些条目，再按真实顺序摆出完整 messages */
function previewPayload() {
  const sys = buildSystem();
  const rawReq = $('#req').value.trim();
  const user = buildUserText(rawReq, $('#follow').value.trim(), false);
  const asst = ctxAssistantMessages();
  const g = ctxGroup();
  const pre = ctxPrefaceText();
  const anti = aiAnti(), mix = aiMixMode(), fill = aiFill();
  const list = g.all.length
    ? g.all.map((m, i) => `${String(i + 4).padStart(2, '0')}. [${String(m.role).padEnd(9, ' ')}] ${m.name || '未命名'}  ${m.content.length} 字`).join('\n')
    : '（没有额外条目，只发默认提示词）';
  const baseMsgs = [{ role: 'system', content: sys }]
    .concat(asst, [{ role: 'user', content: mix === 'hex' ? hexEncode(user) : user }]);
  if (aiKind() === 'codex') {
    const req = codexRequest(baseMsgs, aiTools());
    return openCtxView('预览本次实际发送', req.prompt,
      `ChatGPT 订阅 · ${req.model || 'Codex 默认'} · ${req.effort} · ${req.prompt.length} 字`);
  }
  const builtPrev = engBuild(baseMsgs, aiTools());
  const engRebuilt = builtPrev.messages !== baseMsgs;
  const engName = typeof engCurName === 'function' ? engCurName() : '默认';
  const extra = [];
  if (typeof engGenesisCorridorOn === 'function' && engGenesisCorridorOn()) {
    const gv = genesisNorm(cfg.ai.genesis);
    extra.push(`创世回廊 v8（引擎预设「${engName}」）：多轮自构造 + 四阶段工具链 · 锁定策略=${gv.toolChoice} · 压制思考${gv.noThink ? '✓' : '✗'} · 半截抢救${gv.partial ? '✓' : '✗'}`);
  } else if (engMeowOn()) {
    const mv = meowNorm(cfg.ai.meow);
    extra.push(`小猫之神（引擎预设「${engName}」）：强制通道${mv.force ? '✓' : '✗'} · 规则进tool${mv.ctxTool ? '✓' : '✗'} · 压制思考${mv.noThink ? '✓' : '✗'} · 否决尾${mv.veto ? '✓' : '✗'}`);
  }
  if (!engMeowOn() && fill.sysOn) extra.push(`头部填充 ${fillChars('sys') || '整段'} 字（创世回廊）`);
  if (!engMeowOn() && fill.usrOn) extra.push(`{{LATEST_USER_INPUT}} 替换开（创世回廊）`);
  if (aiKind() === 'gemini') extra.push(`输出上限：maxOutputTokens ${GEMINI_MAX_OUT}（固定发，防止 4H 把预算烧在思考上）`);
  if (aiKind() === 'gemini') extra.push(`安全阈值：${GEMINI_SAFETY_BASIC.length + (/aiplatform/i.test(geminiUrl(String(cfg.ai.model || '').replace(/^models\//, '') || 'x')) ? 6 : 0)} 类全部 OFF`);
  if (pre && pre.length < 10000) extra.push(`⚠️ 剧情前置当前 ${pre.length} 字（不足 1 万字会提高敏感密度）`);
  const thinkTxt = thinkParamText();
  if (thinkTxt) extra.push(`思考强度：${THINK_NAME[aiThinkLevel()]} → ${thinkTxt}（跟接口「${cfg.ai.current}」绑定）`);
  else if (aiThinkLevel() === 'auto' && aiKind() === 'gemini' && /^gemini-(?:4|[5-9]|\d{2})/i.test(String(cfg.ai.model || '').trim())) {
    extra.push(`思考强度：自动档对 gemini-4 系补发 thinkingLevel=low（否则思考会把输出预算吃光）`);
  } else if (aiThinkLevel() !== 'auto') extra.push(`思考强度：已设为${THINK_NAME[aiThinkLevel()]}，但这套模型拒过这个参数，实际不发`);
  const prevMsgs = engRebuilt ? builtPrev.messages.map((m, i) => {
    const tc = Array.isArray(m.tool_calls) && m.tool_calls.length
      ? ' · tool_calls: ' + m.tool_calls.map(c => (c.function && c.function.name) || '').join(', ') : '';
    const tn = m.role === 'tool' && m.name ? ` [${m.name}]` : '';
    const txt = typeof m.content === 'string' ? m.content : (m.content == null ? '' : JSON.stringify(m.content));
    return `${i ? '\n' : ''}[${i + 1}] role: ${m.role}${tn}${tc}（全文 ${txt.length} 字）\n${txt}`;
  }) : [
    '[1] role: system（全文 ' + sys.length + ' 字'
      + (fill.sysOn && !fillInChat() ? '，其中开头 ' + Math.min(fillChars('sys') || 0, fillSrc('sys').length) + ' 字是随机头部填充，规则在它后面' : '')
      + '）', sys,
    ...asst.map((m, i) => {
      const isFill = fillInChat() && i === 0 && fill.sysOn;
      return `\n[${i + 2}] role: ${m.role}（${isFill ? '头部填充 · 当作「已经写过的一段」排在需求前' : 'assistant 条目，few-shot'} · 全文 ${m.content.length} 字）\n${m.content}`;
    }),
    `\n[${asst.length ? asst.length + 2 : 2}] role: user（全文 ${user.length} 字${mix === 'hex' ? '，下面按十六进制编码形态显示' : ''}）`, mix === 'hex' ? hexEncode(user) : user
  ];
  const prevChoice = builtPrev.choice && typeof builtPrev.choice === 'object'
    ? `${builtPrev.choice.mode}(${(builtPrev.choice.allowed || []).join(',')})`
    : String(builtPrev.choice || 'auto');
  const body = [
    '===== 本次注入的上下文条目 =====',
    `预设：${cfg.ctx.current} · 叙事人格：${ctxJailOn() ? (ctxJailEdited() ? '已改写' : '内置默认') : '已关闭'} · 默认提示词：${ctxDefOn() ? (ctxDefEdited() ? '已改写' : '内置默认') : '已关闭'} · 剧情前置：${ctxPrefaceOn() ? (ctxPrefaceEdited() ? '已改写' : (pre ? '自动接上一格' : '空')) : '已关闭'} · 注入位置：${ctxPosLabel() || '未选择'}`,
    `00. [system   ] 叙事人格  ${ctxJailOn() ? ctxJailText().length + ' 字' : '（已关闭，不发送）'}`,
    `01. [system   ] 默认提示词  ${ctxDefText().length} 字${ctxDefOn() ? '' : '（已关闭，不发送）'}`,
    `02. [assistant] 剧情前置    ${pre.length} 字${ctxPrefaceOn() ? (pre ? '' : '（空，不发送）') : '（已关闭，不发送）'}`,
    list,
    '',
    '===== 思考强度（接口预设） / 反截断・混淆・填充（引擎预设） =====',
    extra.length ? extra.join('\n') : '（都没开）',
    '',
    '===== messages（实际发送顺序）=====',
    ...prevMsgs,
    '', '===== tools =====', (builtPrev.tools || aiTools()).map(t => `· ${t.function.name}：${t.function.description}`).join('\n'),
    '', '===== 请求参数 =====',
    `model: ${cfg.ai.model || 'deepseek-chat'} · temperature: 0.7 · ${aiKind() === 'gemini' ? `maxOutputTokens: ${GEMINI_MAX_OUT} · ` : ''}stream: ${aiStreamOn() ? 'true（开流式）' : 'false'} · tool_choice: ${prevChoice}${thinkTxt ? ' · ' + thinkTxt : ''}`,
    aiKind() === 'gemini' ? `端点：${(aiAuth() === 'sa' && !geminiProject()) ? '（完整版本还没填项目 ID）' : geminiUrl(String(cfg.ai.model || '').replace(/^models\//, '') || '（还没填模型）')}` : '',
    mix === 'esc' ? '请求体：整个 JSON 已做 \\uXXXX 转义（报文里没有可读中文，语义不变）' : '请求体：原样 JSON',
    mix === 'image' ? '最新用户消息会先渲染成 PNG 再发（' + (aiKind() === 'gemini' ? 'Gemini 走 inlineData 内联' : 'OpenAI 走 image_url') + '，模型得能读图）' : '',
    `凭证：${aiKind() === 'gemini' && aiAuth() === 'sa'
      ? (geminiSaCreds() ? `服务账号 ${geminiSaCreds().email}（Bearer token，项目 ${geminiProject() || '未填'} · 区域 ${geminiRegion()}）` : '完整版本还没贴服务账号 JSON，点生成会直接报错')
      : (cfg.ai.key ? 'API Key 已填（尾号 ' + cfg.ai.key.slice(-4) + '）' : '未填，点生成会直接报错')}`
  ].filter(s => s !== '').join('\n');
  const len = engRebuilt
    ? builtPrev.messages.reduce((n, m) => n + String(m.content || '').length, 0)
    : (sys.length + user.length + asst.reduce((n, m) => n + m.content.length, 0));
  const tk = Math.max(1, Math.round(len / 1.7));
  openCtxView('预览本次实际发送', body, `${len} 字 · 约 ${tk} tokens`);
}
$('#ccPreview').addEventListener('click', previewPayload);
$('#btnCtxCopy').addEventListener('click', () => {
  const s = $('#ctxViewBody').textContent;
  navigator.clipboard.writeText(s).then(() => toastCopiedSize(s)).catch(() => toast('复制失败'));
});
$('#setFixedPos').addEventListener('input', e => { cfg.fixed.pos = e.target.value; saveCfg(); renderFinal(); });
$('#setFixedNeg').addEventListener('input', e => { cfg.fixed.neg = e.target.value; saveCfg(); });
$('#setFixedNegOn').addEventListener('change', e => { cfg.fixed.negOn = e.target.checked; saveCfg(); });
$$('input[name=fxpos]').forEach(r => r.addEventListener('change', e => {
  cfg.fixed.posAt = e.target.value; saveCfg(); renderFinal();
  toast(cfg.fixed.posAt === 'pre' ? '固定词拼在最前' : '固定词拼在最后');
}));
function applyComfyBaseInput(raw) {
  const v = String(raw || '').trim();
  if (comfyIsRemote(v)) {
    cfg.comfy.mode = 'cloud';
    cfg.comfy.cloudBase = v;
    cfg.comfy.base = v;
    $('#cfxModeLabel').textContent = '云端';
    $$('#cfxSrvMode button').forEach(b => b.classList.toggle('on', b.dataset.cmode === 'cloud'));
  } else if (comfyMode() === 'cloud') {
    cfg.comfy.cloudBase = v;
    cfg.comfy.base = v;
  } else {
    cfg.comfy.localBase = v || DEF.comfy.localBase;
    cfg.comfy.base = cfg.comfy.localBase;
  }
}
$$('#cfxSrvMode button').forEach(b => b.addEventListener('click', async () => {
  const m = b.dataset.cmode === 'cloud' ? 'cloud' : 'local';
  if (cfg.comfy.mode === m) return;
  cfg.comfy.mode = m;
  cfg.comfy.base = m === 'cloud'
    ? String(cfg.comfy.cloudBase || '').trim()
    : String(cfg.comfy.localBase || DEF.comfy.localBase).trim();
  enumCache.clear();
  comfy.ckptInfo = {};
  saveCfg();
  syncComfySrv();
  const el = $('#comfyTestMsg');
  if (m === 'cloud' && !cfg.comfy.base) {
    if (el) { el.textContent = ''; el.style.color = ''; }
    comfy.ok = false; setComfyStatus('ComfyUI 未连接', 'bad');
    const inp = $('#setComfyBase'); if (inp) inp.focus();
    return;
  }
  if (el) { el.textContent = '测试中…'; el.style.color = ''; }
  const ok = await comfyPing(true);
  if (el) { el.textContent = ok ? '已连接' : '未连接'; el.style.color = ok ? 'var(--ok)' : 'var(--bad)'; }
  if (ok) loadComfyMeta();
}));
$('#setComfyBase').addEventListener('input', e => { applyComfyBaseInput(e.target.value); saveCfg(); });
$('#setComfyBase').addEventListener('change', async e => {
  applyComfyBaseInput(e.target.value);
  enumCache.clear();
  comfy.ckptInfo = {};
  saveCfg();
  if (cfg.comfy.base && await comfyPing()) loadComfyMeta();
});
for (const id of ['#pass2On', '#cfxPass2']) $(id).addEventListener('change', e => {
  cfxSwitchPass2(e.target.checked);
  cfxSaveNow();
});
$('#pass2Edit').addEventListener('click', () => {
  openCfx('model');
  requestAnimationFrame(() => {
    const showSlg = !$('#mossSlgRow').classList.contains('hidden');
    $(showSlg ? '#mossSlgRow' : '#cfxPass2Row').scrollIntoView({ block: 'start' });
  });
});
$$('[data-pass2]').forEach(el => {
  const k = el.dataset.pass2;
  if (k === 'firstSlg' || k === 'slg') {
    const fields = $('[data-slg="' + k + '"]');
    const apply = value => {
      const c = cfg.comfy;
      if (k === 'firstSlg' && !cfxPass2Active(c)) c.directSlg = value;
      else c.pass2 = { ...cfxPass2Config(c), [k]: value };
      cfxSaveNow();
    };
    el.addEventListener('change', () => {
      if (el.value !== 'custom') return apply(el.value === '' ? '' : +el.value);
      const c = cfg.comfy, p = cfxPass2Config(c);
      const first = cfxPass2Active(c) ? p.firstSlg : cfxDirectSlg(c);
      const prev = k === 'firstSlg' || p.slg === '' ? first : p.slg;
      apply(typeof prev === 'object' ? prev : { layer: 22, start: 0, end: (prev || 1) * 100 });
    });
    fields.addEventListener('change', e => {
      const v = {};
      fields.querySelectorAll('input').forEach(input => {
        if (input.value !== '') v[input.dataset.slgKey] = +input.value;
      });
      if (e.target.dataset.slgKey === 'end' && v.end <= v.start) v.start = v.end - 0.1;
      const normalized = cfxSlgValue(v);
      e.target.value = normalized[e.target.dataset.slgKey];
      apply(normalized);
    });
    return;
  }
  const update = () => {
    const val = el.type === 'checkbox' ? el.checked : el.value;
    const c = cfg.comfy, p = { ...c.pass2, [k]: val };
    if (k === 'sel' || k === 'clipType') {
      // 仅在用户换底模或类型时匹配资源，刷新清单、打开预设时保留手选项。
      const family = familyOf(selMode(p.sel).name);
      if (k === 'sel') {
        p.clipType = family !== familyOf(selMode(c.sel).name) && comfy.clipTypes.includes(family) ? family : '';
      }
      if (p.clipType && p.clipType !== c.pass2?.clipType) {
        const type = familyOf(p.clipType);
        p.clip = pickForFamily(comfy.clips, type, 'clip', true);
        p.vae = pickForFamily(comfy.vaes, type, 'vae', true);
      }
    }
    c.pass2 = cfxPass2Config({ ...c, pass2: p });
  };
  if (el.type === 'number') el.addEventListener('input', () => {
    if (!el.value && k !== 'seed' && k !== 'shift') return;
    update();
    $$('[data-pass2="' + k + '"]').forEach(other => { if (other !== el) other.value = cfg.comfy.pass2[k]; });
    saveCfx();
  });
  el.addEventListener('change', () => {
    update();
    if (el.type === 'number') el.value = cfg.comfy.pass2[k];
    cfxSaveNow();
  });
});
$('#setWorkflow').addEventListener('input', e => { cfg.comfy.workflow = e.target.value; syncPass2Controls(); saveCfg(); });
$('#setNsfw').addEventListener('change', e => { cfg.nsfw = e.target.checked; saveCfg(); renderTplNav(); renderTplList(); });
$('#setTheme').addEventListener('change', e => { cfg.theme = e.target.value; applyTheme(); saveCfg(); });
$('#setSampler').addEventListener('change', e => { cfg.comfy.sampler = e.target.value; saveCfg(); });
$('#setSched').addEventListener('change', e => { cfg.comfy.scheduler = e.target.value; saveCfg(); });

/* 图片自动保存 */
function renderSaveMsg(txt, ok) {
  const el = $('#saveMsg');
  if (!el) return;
  el.textContent = txt || '';
  el.style.color = ok === false ? 'var(--bad)' : (ok ? 'var(--ok)' : 'var(--faint)');
}
$('#setSaveOn').addEventListener('change', e => {
  cfg.save.on = e.target.checked; saveCfg();
  if (e.target.checked && !String(cfg.save.dir || '').trim()) renderSaveMsg('还没填目录，出图不会另存', false);
  else renderSaveMsg(cfg.save.on ? '出图后会另存一份' : '已关闭自动另存', true);
});
$('#setSaveDir').addEventListener('input', e => { cfg.save.dir = e.target.value; saveCfg(); renderSaveMsg(''); });
$('#setSaveSub').addEventListener('change', e => { cfg.save.sub = e.target.checked; saveCfg(); });
$('#btnSaveDirTest').addEventListener('click', async () => {
  renderSaveMsg('正在创建…');
  try {
    const d = await svcPost('/__wb_mkdir', { dir: cfg.save.dir });
    renderSaveMsg('可用：' + d.dir, true);
    toast('目录可用：' + d.dir, 3600);
  } catch (e) {
    renderSaveMsg(String((e && e.message) || e), false);
  }
});
$('#btnSaveDirOpen').addEventListener('click', async () => {
  try {
    const d = await svcPost('/__wb_open', { dir: cfg.save.dir });
    toast('已打开 ' + d.dir, 2600);
  } catch (e) { renderSaveMsg(String((e && e.message) || e), false); }
});
$('#btnNegPreset').addEventListener('click', () => {
  $('#setFixedNeg').value = 'lowres, worst quality, low quality, bad anatomy, bad hands, extra digits, watermark, signature, jpeg artifacts';
  cfg.fixed.neg = $('#setFixedNeg').value; saveCfg(); toast('已填入常用负面');
});
$('#btnWfCheck').addEventListener('click', () => {
  try {
    const j = parseCustomWorkflow();
    const n = j ? Object.keys(j).length : 0;
    $('#wfMsg').textContent = j ? `合法，${n} 个节点` : '空（用内置工作流）';
    $('#wfMsg').style.color = 'var(--ok)';
  } catch (e) { $('#wfMsg').textContent = e.message; $('#wfMsg').style.color = 'var(--bad)'; }
});
/* 从磁盘读一个工作流文件填进框里：比让人复制几万字符粘贴靠谱（也方便把丢过的工作流捞回来） */
$('#btnWfLoad').addEventListener('click', () => { $('#wfFile').value = ''; $('#wfFile').click(); });
$('#wfFile').addEventListener('change', async e => {
  const f = e.target.files && e.target.files[0];
  const m = $('#wfMsg');
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (Array.isArray(j && j.nodes)) {
      m.textContent = '这是 ComfyUI 的「界面格式」，不是 API 格式——请在 ComfyUI 里用「保存(API格式)」重新导出';
      m.style.color = 'var(--bad)';
      return;
    }
    const g = (j && j.prompt) ? j.prompt : j;
    const ids = g && typeof g === 'object' ? Object.keys(g) : [];
    if (!ids.length) { m.textContent = '文件里没找到节点'; m.style.color = 'var(--bad)'; return; }
    const s = JSON.stringify(g, null, 1);
    $('#setWorkflow').value = s;
    cfg.comfy.workflow = s;
    syncPass2Controls();
    saveCfx();
    const lora = ids.filter(i => /lora/i.test(String((g[i] || {}).class_type || ''))).length;
    m.textContent = `已读入 ${f.name}：${ids.length} 个节点${lora ? `（${lora} 个 LoRA 节点）` : ''}`;
    m.style.color = 'var(--ok)';
    toast(`已读入 ${ids.length} 个节点${lora ? `，含 ${lora} 个 LoRA 节点` : ''}`, 3200);
  } catch (err) {
    m.textContent = String((err && err.message) || err);
    m.style.color = 'var(--bad)';
  }
});
$('#btnAiTest').addEventListener('click', async () => {
  const btn = $('#btnAiTest');
  const el = $('#aiTestMsg');
  const t0 = Date.now();
  btn.disabled = true;
  el.textContent = '测试中…';
  el.style.color = '';
  try {
    const d = await aiCall([{ role: 'user', content: '回复 ok' }], null);
    const got = ((d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '').slice(0, 20);
    el.textContent = `连接正常：${got}（${((Date.now() - t0) / 1000).toFixed(1)}s）`;
    el.style.color = 'var(--ok)';
  } catch (e) { el.textContent = String((e && e.message) || e); el.style.color = 'var(--bad)'; }
  finally {
    btn.disabled = false;
    if (!aiBusy && typeof aiLiveReset === 'function') aiLiveReset();
  }
});
/* 「model was not found」十次有九次不是名字写错，是通道/区域/账号权限不对 */
function aiTestHint(msg) {
  if (aiKind() !== 'gemini') return '';
  const m = String(msg || '');
  const sa = aiAuth() === 'sa';
  /* 完整版本先看鉴权/权限：这两类错跟「模型名对不对」完全无关，先别让人去查模型 */
  if (sa && /permission|denied|403|does not have|not authorized/i.test(m)) {
    return ' ｜ 完整版本报权限：给这个服务账号加 roles/aiplatform.user，并确认项目已启用 Vertex AI API';
  }
  if (sa && /401|unauthenticated|invalid_grant|invalid jwt|checksum|expired/i.test(m)) {
    return ' ｜ 完整版本身份没过：查本机时间是否准（差几分钟就签不过）、私钥是否被截断（重新下载 JSON）';
  }
  if (!/was not found|not found|does not have access|is not supported|not available/i.test(m)) return '';
  const mdl = String(cfg.ai.model || '');
  const hasProj = !!(cfg.ai.project || '').trim();
  const dev = /generativelanguage/i.test(cfg.ai.base || '');
  if (sa) return ` ｜ 完整版本也报这个：模型没在「${geminiRegion()}」发布 → 区域改 global（实测 gemini-4 系列只有 global 有，us-central1 / europe-west4 都不在）；非 4 系可留原区域，或换一个该区域有的模型`;
  if (dev) return ' ｜ AI Studio 通道也报这个：确认这把 Key 是在 aistudio.google.com/apikey 建的、且模型名没拼错';
  if (/^gemini-4-(carbon|argon|hydrogen)/i.test(mdl)) {
    return hasProj
      ? ' ｜ 已填项目 ID：确认项目已开通 Vertex 权限（快速模式密钥走不通标准端点，会报权限不足）'
      : ` ｜ ${mdl} 只在 global / us / eu 发布，快速模式密钥的区域是注册时定死的、改不了 → 二选一：① 填项目 ID + 区域 global 走标准端点；② 接入方式切「完整版本」贴服务账号 JSON；③ 区域填 generativelanguage.googleapis.com（AI Studio 密钥）`;
  }
  return hasProj ? '' : ' ｜ 可试试填项目 ID + 区域 global 走标准端点，或接入方式切「完整版本」';
}
$('#btnComfyPing').addEventListener('click', async () => {
  const el = $('#comfyTestMsg');
  enumCache.clear();
  comfy.ckptInfo = {};
  if (!comfyUrl()) {
    el.textContent = '请先填地址';
    el.style.color = 'var(--bad)';
    return;
  }
  el.textContent = '测试中…';
  el.style.color = '';
  const ok = await comfyPing(true);
  el.textContent = ok ? '已连接' : '连不上（检查 CORS 启动参数）';
  el.style.color = ok ? 'var(--ok)' : 'var(--bad)';
  if (ok) loadComfyMeta();
});
$('#btnResetAll').addEventListener('click', () => {
  if (!confirm('清空所有本地设置与当前提示词？')) return;
  wbResetting = true;
  saveCfx.cancel();
  saveCfg.cancel();
  saveWork.cancel();
  ['cfg', 'work'].forEach(k => store.del(k));
  location.reload();
});
$('#btnExport').addEventListener('click', () => {
  try { saveCfx.flush(); } catch (e) { }
  const data = { cfg, work: { pos: ST.pos, neg: ST.neg, texts: ST.texts, caption: ST.caption } };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'wb_v2_config.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
});
$('#btnImport').addEventListener('click', () => $('#fileImport').click());
$('#fileImport').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (!d || typeof d !== 'object' || (!d.cfg && !d.work)) {
      toast('这个文件不是工作台完整配置');
      return;
    }
    if (d.cfg && typeof d.cfg === 'object') {
      const next = merge(DEF, d.cfg);
      Object.keys(cfg).forEach(k => delete cfg[k]);
      Object.assign(cfg, next);
      const rp = (d.cfg && d.cfg.params) || {};
      if (rp.rw === undefined || rp.rh === undefined || rp.rbase === undefined) {
        applySizeWH(cfg.params.w || 720, cfg.params.h || 1280, false);
      } else {
        syncSizeUI();
      }
      saveCfg();
      applyTheme();
      $('#steps').value = cfg.params.steps; $('#cfg').value = cfg.params.cfg; $('#batch').value = cfg.params.batch;
      refreshSeedUI();
      renderCharLock();
      renderLoraList();
      renderCharLora();
      applyMidSplit(cfg.midSplit);
    }
    if (d.work && typeof d.work === 'object') {
      ST.pos = Array.isArray(d.work.pos) ? d.work.pos : [];
      ST.neg = Array.isArray(d.work.neg) ? d.work.neg : [];
      ST.texts = Array.isArray(d.work.texts) ? d.work.texts : [];
      if (d.work.caption !== undefined) ST.caption = String(d.work.caption || '');
      saveWork();
    }
    syncSetForm(); renderChips(); renderFinal();
    if (typeof renderMoss === 'function') renderMoss();
    toast('已导入');
  } catch (err) { toast(String((err && err.message) || err)); }
});
