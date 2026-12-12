/* =========================================================================
   js/comic.js — 剧情连图工作区（两段式导演分镜 + 物理校对编译 MOSS JSON + 边写词边出图流水线）
   ========================================================================= */
'use strict';

const CM_MAX_IMGS = 8;
const CM_MAX_RECS = 5;
const CM_REC_KEY = 'comic_rec';
const CM_SLIDE_WINDOW = 2;

/* ---------------- 男主与互动策略 / 着装档位 ---------------- */

const CM_MALE_RULES = {
  avoid_shadow: {
    label: '策略：按画框所见（推荐）',
    rule: '按当前题材与「画框所见」分流（无男主绝不硬塞，框外绝不提名字，四边严格同侧防 3P）：① 仅含男主的双人画面：只写镜头真正拍到的部位——男主头在画框外时彻底不写 head / face / bangs / hair / shadowed face；拍第一人称 POV 时明确写 first-person POV，男主仅保留入画双手/小臂与边缘腰胯；仅自然拍到肩膀以上时才写 his face hidden in shadow under thick messy dark bangs（不写五官、表情或 His face...）；仅当结合处/口交/乳交/足交在画框内可见时，shot.action 与男主 character 两边同步实写具体接触实体、双手陷肉与腰胯贴合（腰胯在框外的脸/耳畔特写彻底不写下半身实体词）；男主入画边缘（left / right / top / bottom）必须与女主正在被接触的部位完全同侧（口交在脸侧，足交/腿交/结合在脚与下体侧，绝不左右上下错位变 3P）。② 触手/宝箱怪/魔物题材：绝不硬塞男主，近景本体在框外时彻底删掉本体词，只写从画框边缘伸入的光滑无指触手（不写人手/手指/人腿）。③ 单人/百合/纯道具题材：只写真实入画的角色与道具，不凭空添人。'
  },
  pov_only: {
    label: '策略：优先 POV / 越肩',
    rule: '仅含男主题材适用（触手/宝箱怪/单人/百合绝不塞男主；近景触手不写框外本体、不写人手人腿）：含男主时优先第一人称贴近 POV 或越肩俯拍，男主头在画框外彻底不写 head / face / bangs / hair / shadowed face；仅当结合处在画框内可见时，shot.action 与男主 character 同步实写具体接触实体与双手陷肉，入画边缘（left / right / top / bottom）必须与被接触部位完全同侧。'
  },
  shadow_free: {
    label: '策略：实景无脸',
    rule: '仅含男主题材适用（触手/宝箱怪/单人/百合绝不塞男主；近景触手不写框外本体、不写人手人腿）：含男主时按机位实景写——头在画框外彻底不写 head / face / bangs / hair / shadowed face，自然拍到肩膀以上才写 his face hidden in shadow under thick messy dark bangs（绝不写五官）；仅结合处在画框内可见时两边同步实写实体与贴合面，入画边缘（left / right / top / bottom）必须与被接触部位完全同侧。'
  }
};

const CM_WEAR_OPTS = [
  { id: 'outfit', label: '原装' },
  { id: 'partial', label: '半脱/掀衣' },
  { id: 'nude', label: '全裸' },
  { id: 'custom', label: '换装' }
];

function cmUid(pre) {
  return (pre || 'c') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function cmWearLabel(id) {
  const f = CM_WEAR_OPTS.find(x => x.id === id);
  return f ? f.label : '原装';
}

function cmNormWear(v) {
  return CM_WEAR_OPTS.some(x => x.id === v) ? v : 'outfit';
}

function cmNormChar(c) {
  const o = (c && typeof c === 'object') ? c : {};
  const perm = (o.perm !== undefined && String(o.perm).trim())
    ? String(o.perm)
    : String(o.desc || '');
  return {
    id: String(o.id || cmUid('ch')),
    name: String(o.name || ''),
    perm,
    outfit: String(o.outfit || ''),
    refImg: String(o.refImg || '')
  };
}

function cmNormPanel(p) {
  const o = (p && typeof p === 'object') ? p : {};
  const imgs = Array.isArray(o.imgs)
    ? o.imgs.filter(x => x && (x.full || x.url)).slice(-CM_MAX_IMGS)
    : [];
  let imgAt = Number.isInteger(o.imgAt) ? o.imgAt : (imgs.length ? imgs.length - 1 : 0);
  if (imgAt < 0 || imgAt >= imgs.length) imgAt = Math.max(0, imgs.length - 1);
  let pose = String(o.pose || '');
  const camera = String(o.camera || '');
  const mood = String(o.mood || '');
  if (!pose && !camera && !mood && o.req) pose = String(o.req || '');
  return {
    id: String(o.id || cmUid('pn')),
    stage: String(o.stage || ''),
    title: String(o.title || ''),
    wear: cmNormWear(o.wear),
    pose,
    camera,
    mood,
    prompt: String(o.prompt || ''),
    neg: String(o.neg || ''),
    fixNote: String(o.fixNote || ''),
    state: String(o.state || ''),
    imgs,
    imgAt
  };
}

function cmNormCharLora(raw) {
  const o = (raw && typeof raw === 'object') ? raw : {};
  const wFn = typeof loraW0 === 'function' ? loraW0 : (v => Math.max(-3, Math.min(3, Math.round((+v || 1) * 100) / 100)));
  return {
    name: String(o.name || '').trim(),
    w: wFn(o.w == null ? 1 : o.w),
    off: !!o.off
  };
}

function cmCharLoraNorm() {
  COMIC.charLora = cmNormCharLora(COMIC.charLora);
  return COMIC.charLora;
}

function cmCharLoraActive() {
  const cl = cmCharLoraNorm();
  if (!cl.name || cl.off) return null;
  return { name: cl.name, w: cl.w };
}

function cmNormData(raw) {
  const o = (raw && typeof raw === 'object') ? raw : {};
  const count = Math.max(1, Math.min(999, Math.round(+o.count || 6)));
  const maleRule = CM_MALE_RULES[o.maleRule] ? o.maleRule : 'avoid_shadow';
  const defRw = Math.max(1, +(cfg && cfg.params && cfg.params.rw) || 9);
  const defRh = Math.max(1, +(cfg && cfg.params && cfg.params.rh) || 16);
  const defRb = Math.max(1, +(cfg && cfg.params && cfg.params.rbase) || 80);
  return {
    id: String(o.id || cmUid('pr')),
    name: String(o.name || ''),
    outline: String(o.outline || ''),
    maleRule,
    count,
    rw: Math.max(1, +o.rw || defRw),
    rh: Math.max(1, +o.rh || defRh),
    rbase: Math.max(1, +o.rbase || defRb),
    charLora: cmNormCharLora(o.charLora),
    chars: Array.isArray(o.chars) ? o.chars.map(cmNormChar) : [],
    panels: Array.isArray(o.panels) ? o.panels.map(cmNormPanel) : []
  };
}

function cmLoadStore() {
  return cmNormData(store.get('comic', null));
}

function cmHasContent(data) {
  if (!data || typeof data !== 'object') return false;
  return !!(String(data.name || '').trim()
    || String(data.outline || '').trim()
    || (Array.isArray(data.chars) && data.chars.length)
    || (Array.isArray(data.panels) && data.panels.length));
}

function cmStoryTitle(data) {
  const d = data || COMIC;
  const nm = String(d.name || '').trim();
  if (nm) return nm;
  const ol = String(d.outline || '').trim();
  if (ol) {
    const first = ol.split(/\r?\n/).map(s => s.trim()).find(Boolean) || '';
    const cleaned = first.replace(/^【[^】]{1,24}】\s*/, '').trim() || first;
    if (cleaned) return cleaned.slice(0, 28);
  }
  const cns = (d.chars || []).map(c => String((c && c.name) || '').trim()).filter(Boolean);
  if (cns.length) return cns.join(' · ').slice(0, 28);
  const p0 = (d.panels || []).find(p => p && (p.title || p.stage));
  if (p0) return String(p0.title || p0.stage).trim().slice(0, 28);
  return '未命名连图';
}

function cmSafeFs(s, maxLen) {
  return String(s || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, maxLen || 50)
    .replace(/^[\s.]+|[\s.]+$/g, '');
}

function cmFolderName() {
  return cmSafeFs(COMIC.name.trim() || cmStoryTitle(COMIC), 50) || '剧情连图';
}

function cmPanelFileStem(p, idx) {
  const total = Math.max(1, COMIC.panels.length);
  const pad = total >= 100 ? 3 : 2;
  const i = idx >= 0 ? idx : cmIdxOf(p.id);
  const num = String(Math.max(0, i) + 1).padStart(pad, '0');
  const tag = cmSafeFs((p && (p.title || p.stage)) || '', 30);
  return tag ? `${num}_${tag}` : num;
}

function cmSlimShot(x, panelPrompt) {
  if (!x || typeof x !== 'object') return null;
  const url = String(x.url || '');
  let full = String(x.full || '');
  if (url && full.startsWith('data:') && full.length > 4096) full = '';
  const out = {
    url,
    full,
    savedPath: String(x.savedPath || ''),
    seed: x.seed || 0,
    took: x.took || 0,
    w: x.w || 0,
    h: x.h || 0
  };
  const xp = String(x.pos || '').trim();
  if (xp && xp !== String(panelPrompt || '').trim()) out.pos = xp;
  return out;
}

function cmSlimData(data, dropRefImg, singleImgOnly) {
  const d = data || COMIC;
  return {
    id: String(d.id || cmUid('pr')),
    name: String(d.name || ''),
    outline: String(d.outline || ''),
    maleRule: CM_MALE_RULES[d.maleRule] ? d.maleRule : 'avoid_shadow',
    count: Math.max(1, Math.min(999, Math.round(+d.count || 6))),
    rw: Math.max(1, +d.rw || 9),
    rh: Math.max(1, +d.rh || 16),
    rbase: Math.max(1, +d.rbase || 80),
    charLora: cmNormCharLora(d.charLora),
    chars: (d.chars || []).map(c => ({
      id: c.id,
      name: c.name,
      perm: c.perm,
      outfit: c.outfit,
      refImg: dropRefImg ? '' : String(c.refImg || '')
    })),
    panels: (d.panels || []).map(p => {
      const imgsRaw = Array.isArray(p.imgs) ? p.imgs : [];
      const curIdx = Math.max(0, Math.min(imgsRaw.length - 1, p.imgAt || 0));
      const picked = singleImgOnly
        ? (imgsRaw.length ? [imgsRaw[curIdx]] : [])
        : imgsRaw.slice(-CM_MAX_IMGS);
      const imgs = picked.map(x => cmSlimShot(x, p.prompt)).filter(Boolean);
      const imgAt = singleImgOnly ? 0 : Math.max(0, Math.min(imgs.length - 1, p.imgAt || 0));
      return {
        id: p.id,
        stage: p.stage,
        title: p.title,
        wear: cmNormWear(p.wear),
        pose: p.pose,
        camera: p.camera,
        mood: p.mood,
        prompt: p.prompt,
        neg: p.neg,
        fixNote: p.fixNote,
        state: p.state || '',
        imgs,
        imgAt
      };
    })
  };
}

function cmLoadRecords() {
  const raw = store.get(CM_REC_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(x => x && typeof x === 'object' && x.id && x.data && typeof x.data === 'object')
    .sort((a, b) => (+b.savedAt || 0) - (+a.savedAt || 0))
    .slice(0, CM_MAX_RECS);
}

function cmSaveRecords(list) {
  const trimmed = (Array.isArray(list) ? list : []).slice(0, CM_MAX_RECS);
  if (store.set(CM_REC_KEY, trimmed) !== false) return trimmed;
  const noRef = trimmed.map(rec => Object.assign({}, rec, { data: cmSlimData(rec.data, true, false) }));
  if (store.set(CM_REC_KEY, noRef) !== false) return noRef;
  const lean = trimmed.map(rec => Object.assign({}, rec, { data: cmSlimData(rec.data, true, true) }));
  store.set(CM_REC_KEY, lean);
  return lean;
}

function cmSyncRecord(data) {
  const d = data || COMIC;
  const list = cmLoadRecords();
  if (!cmHasContent(d)) return list;
  if (!d.id) d.id = cmUid('pr');
  const rw = Math.max(1, +d.rw || 9), rh = Math.max(1, +d.rh || 16), rb = Math.max(1, +d.rbase || 80);
  const entry = {
    id: d.id,
    title: cmStoryTitle(d),
    savedAt: Date.now(),
    panelCount: (d.panels || []).length,
    imgCount: (d.panels || []).filter(p => p && Array.isArray(p.imgs) && p.imgs.length > 0).length,
    w: Math.max(1, Math.round(rw * rb)),
    h: Math.max(1, Math.round(rh * rb)),
    data: cmSlimData(d, false, false)
  };
  const next = [entry].concat(list.filter(x => x.id !== entry.id)).slice(0, CM_MAX_RECS);
  return cmSaveRecords(next);
}

function cmSyncRecBtn(recs) {
  const btn = $('#btnCmRecs');
  if (!btn) return;
  const n = Array.isArray(recs) ? recs.length : cmLoadRecords().length;
  btn.textContent = n ? `存档 (${n})` : '存档';
}

function cmFmtRecTime(ts) {
  if (!ts) return '';
  const d = new Date(+ts);
  if (isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function cmRenderRecords() {
  const box = $('#cmRecList');
  const st = $('#cmRecStat');
  const recs = cmLoadRecords();
  cmSyncRecBtn(recs);
  if (st) st.textContent = `${recs.length}/${CM_MAX_RECS} 篇`;
  if (!box) return;
  if (!recs.length) {
    box.innerHTML = '<div class="cm-empty" style="padding:36px 12px">暂无存档记录</div>';
    return;
  }
  box.innerHTML = recs.map(rec => {
    const isCur = rec.id === COMIC.id;
    const meta = [
      cmFmtRecTime(rec.savedAt),
      `${rec.panelCount || 0} 张`,
      `已出 ${rec.imgCount || 0} 图`,
      (rec.w && rec.h) ? `${rec.w}×${rec.h}` : ''
    ].filter(Boolean).join(' · ');
    return `
      <div class="cm-rec-item${isCur ? ' cur' : ''}" data-recid="${esc(rec.id)}">
        <div class="cm-rec-main">
          <div class="cm-rec-title"><span>${esc(rec.title || '未命名连图')}</span>${isCur ? '<span class="cm-rec-tag">当前</span>' : ''}</div>
          <div class="cm-rec-meta">${esc(meta)}</div>
        </div>
        <div class="cm-rec-ops">
          <button class="btn mini primary" data-rec-act="load">一键导回</button>
          <button class="btn mini" data-rec-act="del" title="删除这条存档">×</button>
        </div>
      </div>`;
  }).join('');
}

function cmOpenRecords() {
  if (cmHasContent(COMIC)) cmSyncRecord(COMIC);
  cmRenderRecords();
  showDrawer('#drawerCmRec');
}

function cmAssignComic(nextData) {
  const norm = cmNormData(nextData);
  COMIC.id = norm.id;
  COMIC.name = norm.name;
  COMIC.outline = norm.outline;
  COMIC.maleRule = norm.maleRule;
  COMIC.count = norm.count;
  COMIC.rw = norm.rw;
  COMIC.rh = norm.rh;
  COMIC.rbase = norm.rbase;
  COMIC.charLora = norm.charLora;
  COMIC.chars = norm.chars;
  COMIC.panels = norm.panels;
}

function cmLoadRecord(recId) {
  if (cmPipeBusy || cmHelperBusy || cmImgDraining || aiBusy) { toast('当前有任务正在运行'); return false; }
  if (cmHasContent(COMIC)) cmSyncRecord(COMIC);
  const recs = cmLoadRecords();
  const rec = recs.find(x => x.id === recId);
  if (!rec) return false;
  cmAssignComic(rec.data);
  cmRt.clear();
  cmOpenPrompts.clear();
  cmSetMsg('');
  saveComic();
  saveComic.flush();
  comicOnOpen();
  if (typeof hideDrawers === 'function') hideDrawers();
  toast(`已导回：${rec.title || '未命名连图'}`);
  return true;
}

function cmNewStory() {
  if (cmPipeBusy || cmHelperBusy || cmImgDraining || aiBusy) { toast('当前有任务正在运行'); return false; }
  if (cmHasContent(COMIC)) cmSyncRecord(COMIC);
  cmAssignComic({
    id: cmUid('pr'),
    name: '',
    outline: '',
    maleRule: COMIC.maleRule,
    count: 6,
    rw: COMIC.rw,
    rh: COMIC.rh,
    rbase: COMIC.rbase,
    charLora: { name: '', w: 1, off: false },
    chars: [],
    panels: []
  });
  cmRt.clear();
  cmOpenPrompts.clear();
  cmSetMsg('');
  saveComic();
  saveComic.flush();
  comicOnOpen();
  if (typeof hideDrawers === 'function') hideDrawers();
  return true;
}

function cmDeleteRecord(recId) {
  const next = cmLoadRecords().filter(x => x.id !== recId);
  cmSaveRecords(next);
  cmRenderRecords();
}

function cmCurrentSize() {
  const rw = Math.max(1, +COMIC.rw || 9);
  const rh = Math.max(1, +COMIC.rh || 16);
  const rb = Math.max(1, +COMIC.rbase || 80);
  return {
    rw, rh, rbase: rb,
    w: Math.max(1, Math.round(rw * rb)),
    h: Math.max(1, Math.round(rh * rb))
  };
}

function cmSyncSizeUI() {
  const sz = cmCurrentSize();
  COMIC.rw = sz.rw; COMIC.rh = sz.rh; COMIC.rbase = sz.rbase;
  const ew = $('#cmRatioW'), eh = $('#cmRatioH'), eb = $('#cmRatioBase');
  if (ew && document.activeElement !== ew) ew.value = sz.rw;
  if (eh && document.activeElement !== eh) eh.value = sz.rh;
  if (eb && document.activeElement !== eb) eb.value = sz.rbase;
  const live = $('#cmSizeLive');
  if (live) live.textContent = `${sz.w}×${sz.h}`;
  $$('#cmSizePresets [data-sp]').forEach(b => {
    const p = SIZE_PRESETS.find(x => x.key === b.dataset.sp);
    b.classList.toggle('on', !!(p && p.rw === sz.rw && p.rh === sz.rh && p.base === sz.rbase));
  });
}

function cmApplySizeRatio(rw, rh, rbase, save) {
  COMIC.rw = Math.max(1, +rw || 9);
  COMIC.rh = Math.max(1, +rh || 16);
  COMIC.rbase = Math.max(1, +rbase || 80);
  cmSyncSizeUI();
  if (save !== false) saveComic();
}

const COMIC = cmLoadStore();
const saveComic = makeSaver(() => {
  const slim = cmSlimData(COMIC, false, false);
  if (store.set('comic', slim) === false) {
    const recs = cmLoadRecords().map(r => Object.assign({}, r, { data: cmSlimData(r.data, true, true) }));
    store.set(CM_REC_KEY, recs);
    if (store.set('comic', slim) === false) {
      store.set('comic', cmSlimData(COMIC, true, false));
    }
  }
  const updated = cmSyncRecord(COMIC);
  cmSyncRecBtn(updated);
}, 300);

/* 运行态不落 localStorage：刷新不会残留卡死的「生成中」状态 */
const cmRt = new Map();        /* panelId -> { phase, status, err } */
const cmOpenPrompts = new Set();

function cmRtOf(id) {
  let r = cmRt.get(id);
  if (!r) { r = { phase: '', status: '', err: '' }; cmRt.set(id, r); }
  return r;
}

function cmFind(id) {
  return COMIC.panels.find(p => p.id === id) || null;
}

function cmIdxOf(id) {
  return COMIC.panels.findIndex(p => p.id === id);
}

function cmPanelImg(p) {
  if (!p || !p.imgs || !p.imgs.length) return null;
  const i = Math.max(0, Math.min(p.imgs.length - 1, p.imgAt || 0));
  return p.imgs[i] || null;
}

function cmPanelLabel(p, idx) {
  const n = (idx >= 0 ? idx : cmIdxOf(p.id)) + 1;
  return `第 ${n} 张${p.stage ? ' · ' + p.stage : ''}${p.title ? ' · ' + p.title : ''}`;
}

function cmPanelHasPlan(p) {
  return !!(p && (p.pose.trim() || p.camera.trim() || p.mood.trim()));
}

function cmPanelPlanText(p) {
  if (!p) return '';
  return [
    p.stage ? `阶段：${p.stage.trim()}` : '',
    `着装：${cmWearLabel(p.wear)}`,
    p.pose.trim() ? `体位与互动：${p.pose.trim()}` : '',
    p.camera.trim() ? `机位与构图：${p.camera.trim()}` : '',
    p.mood.trim() ? `情绪与光影：${p.mood.trim()}` : ''
  ].filter(Boolean).join('\n');
}

function cmCharLines(wear) {
  const w = wear ? cmNormWear(wear) : 'all';
  return COMIC.chars
    .filter(c => c.name.trim() || c.perm.trim() || c.outfit.trim())
    .map(c => {
      const nm = c.name.trim() || '未命名角色';
      const perm = c.perm.trim();
      const out = c.outfit.trim();
      if (w === 'nude' || w === 'custom') {
        return `${nm}｜永久外观：${perm || '（未填）'}`;
      }
      if (w === 'partial') {
        return `${nm}｜永久外观：${perm || '（未填）'}${out ? '｜原装参考（半脱仅留仍在穿部位，框外裁鞋靴）：' + out : ''}`;
      }
      return `${nm}｜永久外观：${perm || '（未填）'}${out ? '｜原装部件：' + out : ''}`;
    });
}

/* ---------------- 状态与消息 ---------------- */
let cmPipeBusy = false;
let cmHelperBusy = false;
let cmAbort = false;
let cmPipeState = { promptText: '', imgText: '', lastErr: '' };
let cmWakeImg = null;
let cmPipeImgQueue = null;
let cmImgQueue = [];
let cmImgDraining = false;
let cmRefPickTargetId = '';

function cmSetMsg(html, kind) {
  const el = $('#cmMsg');
  if (!el) return;
  if (!html) { el.className = 'msg info hidden'; el.innerHTML = ''; return; }
  el.className = 'msg ' + (kind || 'info');
  el.innerHTML = html;
}

function cmPaintPipeStatus() {
  if (!cmPipeBusy) return;
  if (cmAbort) {
    cmSetMsg('正在中断…', 'info');
    return;
  }
  const bits = [];
  if (cmPipeState.promptText) bits.push('编译：' + cmPipeState.promptText);
  if (cmPipeState.imgText) bits.push('出图：' + cmPipeState.imgText);
  if (bits.length) cmSetMsg(esc(bits.join(' ｜ ')), 'info');
}

function cmSyncRunBtn() {
  const btn = $('#btnCmRun');
  if (!btn) return;
  if (cmPipeBusy || cmImgDraining) {
    btn.className = 'btn danger cm-run-btn';
    btn.disabled = cmAbort;
    btn.innerHTML = cmAbort ? '<span class="spin"></span> 中断中…' : '■ 中断';
  } else {
    btn.className = 'btn go cm-run-btn';
    btn.disabled = false;
    btn.textContent = '开始生成';
  }
  const bp = $('#btnCmPromptsOnly');
  const bi = $('#btnCmImgsOnly');
  if (bp) bp.disabled = cmPipeBusy || cmHelperBusy;
  if (bi) bi.disabled = cmPipeBusy || cmHelperBusy || cmImgDraining;
}

function cmSyncStat() {
  const total = COMIC.panels.length;
  const hasP = COMIC.panels.filter(p => p.prompt.trim()).length;
  const hasI = COMIC.panels.filter(p => p.imgs.length > 0).length;
  const st = $('#cmStat');
  if (st) st.textContent = total ? `共 ${total} 张 · 已编译 ${hasP} · 已出图 ${hasI}` : '还没有分镜';
  const cn = $('#cmCharN');
  if (cn) cn.textContent = COMIC.chars.length ? `${COMIC.chars.length} 人` : '';
  const rd = $('#btnCmRead');
  if (rd) rd.disabled = hasI === 0;
  const exImg = $('#btnCmExportImgs');
  if (exImg) exImg.disabled = hasI === 0;
  const ex = $('#btnCmExportTxt');
  if (ex) ex.disabled = hasP === 0;
  cmSyncRecBtn();
}

/* ---------------- 渲染：左栏表单与人物 ---------------- */
function cmRenderStyleOpts() {
  const mrSel = $('#cmMaleRule');
  if (mrSel) {
    mrSel.innerHTML = Object.keys(CM_MALE_RULES)
      .map(k => `<option value="${esc(k)}">${esc(CM_MALE_RULES[k].label)}</option>`)
      .join('');
    mrSel.value = COMIC.maleRule || 'avoid_shadow';
  }
}

let cmCharLoraHot = 0;
let cmCharLoraFiltering = false;

function cmSyncCharLoraInput() {
  const inp = $('#cmCharLoraPick');
  if (!inp) return;
  const cl = cmCharLoraNorm();
  inp.value = cl.name ? (typeof loraBase === 'function' ? loraBase(cl.name) : cl.name) : '';
  inp.title = cl.name || '';
  inp.classList.toggle('set', !!cl.name && !cl.off);
  inp.classList.toggle('off', !!cl.name && !!cl.off);
}

function cmRenderCharLora() {
  const cl = cmCharLoraNorm();
  const inp = $('#cmCharLoraPick');
  if (inp && document.activeElement !== inp) cmSyncCharLoraInput();
  else if (inp) {
    inp.title = cl.name || '';
    inp.classList.toggle('set', !!cl.name && !cl.off);
    inp.classList.toggle('off', !!cl.name && !!cl.off);
  }
  const wEl = $('#cmCharLoraW');
  if (wEl && document.activeElement !== wEl) wEl.value = cl.w;
  const tg = $('#cmCharLoraToggle');
  if (tg) {
    tg.disabled = !cl.name;
    tg.textContent = cl.off ? '○' : '◉';
    tg.classList.toggle('on', !!cl.name && !cl.off);
    tg.title = !cl.name ? '启用 / 停用' : (cl.off ? '已停用（点击启用）' : '已启用（点击停用）');
  }
  const clr = $('#cmCharLoraClear');
  if (clr) clr.disabled = !cl.name;
}

function cmRenderCharLoraPicker(open) {
  const pop = $('#cmCharLoraPop'), inp = $('#cmCharLoraPick');
  if (!pop || !inp) return;
  const all = (typeof comfy !== 'undefined' && comfy.loras) ? comfy.loras : [];
  const q = cmCharLoraFiltering ? inp.value : '';
  const list = typeof loraCands === 'function' ? loraCands(q) : all;
  const cur = cmCharLoraNorm().name;
  if (!all.length) {
    pop.innerHTML = '<div class="none">暂无 LoRA</div>';
  } else if (!list.length) {
    pop.innerHTML = '<div class="none">无匹配项</div>';
  } else {
    if (cmCharLoraHot >= list.length) cmCharLoraHot = 0;
    if (cmCharLoraHot < 0) cmCharLoraHot = 0;
    pop.innerHTML = list.map((n, i) => {
      const h = n === cur;
      const d = typeof loraDir === 'function' ? loraDir(n) : '';
      const base = typeof loraBase === 'function' ? loraBase(n) : n;
      return `<div class="item${h ? ' have' : ''}${i === cmCharLoraHot ? ' hot' : ''}" data-pick="${esc(n)}" title="${esc(n)}">`
        + `<span class="base">${esc(base)}</span>${d ? `<span class="dir">${esc(d)}</span>` : ''}</div>`;
    }).join('');
    const hot = pop.querySelector('.item.hot');
    if (hot && hot.scrollIntoView) hot.scrollIntoView({ block: 'nearest' });
  }
  if (open) pop.classList.add('on');
}

function cmSetCharLora(name, w) {
  const cl = cmCharLoraNorm();
  cl.name = String(name || '').trim();
  if (w !== undefined) cl.w = typeof loraW0 === 'function' ? loraW0(w) : (+w || 1);
  cl.off = false;
  saveComic();
  cmCharLoraFiltering = false;
  cmSyncCharLoraInput();
  cmRenderCharLora();
}

function cmSyncLeftForm() {
  cmRenderStyleOpts();
  cmRenderCharLora();
  cmSyncSizeUI();
  const nm = $('#cmName');
  if (nm && document.activeElement !== nm) nm.value = COMIC.name || '';
  const ol = $('#cmOutline');
  if (ol && document.activeElement !== ol) ol.value = COMIC.outline;
  const ct = $('#cmCount');
  if (ct && document.activeElement !== ct) ct.value = COMIC.count;
}

function cmRenderChars() {
  const box = $('#cmChars');
  if (!box) return;
  if (!COMIC.chars.length) {
    box.innerHTML = '<div class="cm-empty">可添加人物、从「角色库」挑选，或传参考图点「AI 锁外观」</div>';
    cmSyncStat();
    return;
  }
  box.innerHTML = COMIC.chars.map(c => `
    <div class="cm-char" data-chid="${esc(c.id)}">
      <div class="cm-char-top">
        <input type="text" data-chf="name" value="${esc(c.name)}" placeholder="角色名（如：女主 / 能代）">
        <button class="btn mini" data-chref="${esc(c.id)}" title="上传角色参考图">${c.refImg ? '换图' : '参考图'}</button>
        <button class="btn mini" data-chdel="${esc(c.id)}" title="删除角色">×</button>
      </div>
      ${c.refImg ? `
      <div class="cm-char-ref">
        <img src="${esc(c.refImg)}" alt="参考图">
        <span class="cm-char-ref-info">已附参考图（锁外观/规划分镜时看图）</span>
        <button class="btn mini" data-chrefdel="${esc(c.id)}" title="移除参考图">移除</button>
      </div>` : ''}
      <div class="cm-char-field">
        <span class="cm-char-lbl">永久外观（trigger + 固有外貌，不含可脱衣物，全套复用）</span>
        <textarea rows="2" data-chf="perm" placeholder="例：noshiro (azur lane), long straight black hair..., Her face, her build and her proportions are exactly hers.">${esc(c.perm)}</textarea>
      </div>
      <div class="cm-char-field">
        <span class="cm-char-lbl">原装 / 部件（原装/半脱复用，全裸自动清空）</span>
        <textarea rows="2" data-chf="outfit" placeholder="标志性原装服饰、配件与鞋靴（英文短语）">${esc(c.outfit)}</textarea>
      </div>
    </div>
  `).join('');
  cmSyncStat();
}

/* ---------------- 渲染：右栏分镜卡片 ---------------- */
function cmBadgeOf(p) {
  const r = cmRtOf(p.id);
  if (r.phase === 'req') return { cls: 'run', card: 'st-prompt', html: '<span class="spin"></span> ' + esc(r.status || '规划中…') };
  if (r.phase === 'prompt') return { cls: 'run', card: 'st-prompt', html: '<span class="spin"></span> ' + esc(r.status || '编译中…') };
  if (r.phase === 'img') return { cls: 'img', card: 'st-img', html: '<span class="spin"></span> ' + esc(r.status || '出图中…') };
  if (r.phase === 'queued') return { cls: 'img', card: 'st-img', html: '排队出图' };
  if (r.err) return { cls: 'err', card: 'st-err', html: '失败' };
  if (p.imgs.length) return { cls: 'done', card: 'st-done', html: '已完成' };
  if (p.prompt.trim()) return { cls: '', card: '', html: '待出图' };
  return { cls: '', card: '', html: '待编译' };
}

function cmShotHtml(p) {
  const r = cmRtOf(p.id);
  const im = cmPanelImg(p);
  let body = '';
  if (r.phase === 'img') {
    body = `<div class="cm-shot-ph"><span class="spin"></span><span>${esc(r.status || '生成中…')}</span></div>`;
  } else if (im) {
    const src = im.full || (im.url ? shotImgUrl(im.url, im.savedPath) : '');
    body = `<img src="${esc(src)}" data-cm-zoom="${esc(p.id)}" alt="${esc(p.title || '分镜图')}">`;
  } else if (r.phase === 'queued') {
    body = '<div class="cm-shot-ph"><span>等待前一张出完…</span></div>';
  } else {
    body = '<div class="cm-shot-ph"><span>尚未出图</span></div>';
  }
  const n = p.imgs.length;
  const nav = n > 1
    ? `<span class="cm-shot-nav"><button data-cm-imgprev="${esc(p.id)}" title="上一版">‹</button><span>${(p.imgAt || 0) + 1}/${n}</span><button data-cm-imgnext="${esc(p.id)}" title="下一版">›</button></span>`
    : '';
  const meta = im
    ? `<span>${im.took ? fmtSec(im.took) : ''}${im.seed ? (im.took ? ' · ' : '') + String(im.seed).slice(-6) : ''}</span>`
    : '<span>—</span>';
  return `<div class="cm-shot-box">${body}</div><div class="cm-shot-foot">${meta}<span class="sp"></span>${nav}</div>`;
}

function cmCardHtml(p, i) {
  const b = cmBadgeOf(p);
  const r = cmRtOf(p.id);
  const busy = !!r.phase;
  const hasP = !!p.prompt.trim();
  const isOpen = cmOpenPrompts.has(p.id);
  const wearOpts = CM_WEAR_OPTS.map(w => `<option value="${esc(w.id)}"${p.wear === w.id ? ' selected' : ''}>${esc(w.label)}</option>`).join('');
  return `
    <article class="cm-card ${b.card}" data-pnid="${esc(p.id)}">
      <div class="cm-card-head">
        <span class="cm-idx">#${i + 1}</span>
        <input type="text" class="cm-stage" data-pnf="stage" value="${esc(p.stage)}" placeholder="阶段">
        <input type="text" class="cm-title" data-pnf="title" value="${esc(p.title)}" placeholder="小标题（选填）">
        <select class="cm-wear" data-pnf="wear" title="着装档位">${wearOpts}</select>
        <span class="cm-badge ${b.cls}" data-cm-badge>${b.html}</span>
        <span class="sp"></span>
        <div class="cm-ops">
          <button class="btn mini" data-cm-act="up" title="上移" ${i === 0 ? 'disabled' : ''}>▲</button>
          <button class="btn mini" data-cm-act="down" title="下移" ${i === COMIC.panels.length - 1 ? 'disabled' : ''}>▼</button>
          <button class="btn mini" data-cm-act="ins" title="在后面插一张">＋</button>
          <button class="btn mini" data-cm-act="del" title="删除">×</button>
        </div>
      </div>
      <div class="cm-card-body">
        <div class="cm-card-edit">
          <div class="cm-f-row">
            <span class="cm-f-lbl">体位与互动</span>
            <textarea data-pnf="pose" rows="2" placeholder="直接定准具体姿势、身体朝向、受力借力与入画范围">${esc(p.pose)}</textarea>
          </div>
          <div class="cm-f-row">
            <span class="cm-f-lbl">机位与构图</span>
            <textarea data-pnf="camera" rows="2" placeholder="视角/景别/满框裁边；双人标明女主头与下体在哪侧、男主从哪条边入画及露到哪（同侧防错边）">${esc(p.camera)}</textarea>
          </div>
          <div class="cm-f-row">
            <span class="cm-f-lbl">情绪与光影</span>
            <textarea data-pnf="mood" rows="2" placeholder="1～2 个视觉看点、表情细节、着衣反差或立体水光">${esc(p.mood)}</textarea>
          </div>
          <div class="cm-card-acts">
            <button class="btn mini" data-cm-act="aireq" ${busy ? 'disabled' : ''}>AI 帮写</button>
            <button class="btn mini" data-cm-act="prompt" ${busy ? 'disabled' : ''}>编译 JSON</button>
            <button class="btn mini" data-cm-act="img" ${busy || !hasP ? 'disabled' : ''}>生图</button>
          </div>
          <div class="cm-fix-note ${p.fixNote ? '' : 'hidden'}" data-cm-fix>${p.fixNote ? '已校对修正：' + esc(p.fixNote) : ''}</div>
          <div class="msg err cm-err ${r.err ? '' : 'hidden'}" data-cm-err>${esc(r.err)}</div>
          <details class="cm-prompt-det" data-cm-det="${esc(p.id)}" ${isOpen ? 'open' : ''}>
            <summary>
              <b>单行 MOSS JSON</b>
              <span data-cm-plen>${hasP ? p.prompt.length + ' 字' : '未编译'}</span>
              <span class="sp"></span>
              <button type="button" class="btn-link" data-cm-act="copy" ${hasP ? '' : 'disabled'}>复制</button>
            </summary>
            <textarea class="cm-prompt" data-pnf="prompt" rows="4" spellcheck="false" placeholder="由物理校对编译器生成（可手改后再点「生图」）">${esc(p.prompt)}</textarea>
          </details>
        </div>
        <div class="cm-shot" data-cm-shot>${cmShotHtml(p)}</div>
      </div>
    </article>`;
}

function cmRenderPanels() {
  const box = $('#cmPanels');
  if (!box) return;
  if (!COMIC.panels.length) {
    box.innerHTML = '<div class="cm-empty" style="padding:48px 16px">还没有分镜：可在左侧写剧情大纲后点「AI 规划分镜」，或点上方「＋ 加一张」手写</div>';
    cmSyncStat();
    return;
  }
  box.innerHTML = COMIC.panels.map((p, i) => cmCardHtml(p, i)).join('');
  cmSyncStat();
}

/* 局部更新单张分镜卡片：绝不打断用户在其它格里的输入焦点 */
function cmPatchCard(id) {
  const p = cmFind(id);
  const el = $(`#cmPanels .cm-card[data-pnid="${id}"]`);
  if (!p || !el) { cmSyncStat(); return; }
  const b = cmBadgeOf(p);
  const r = cmRtOf(id);
  const busy = !!r.phase;
  const hasP = !!p.prompt.trim();

  el.className = 'cm-card' + (b.card ? ' ' + b.card : '');
  const badge = el.querySelector('[data-cm-badge]');
  if (badge) { badge.className = 'cm-badge' + (b.cls ? ' ' + b.cls : ''); badge.innerHTML = b.html; }

  const fixEl = el.querySelector('[data-cm-fix]');
  if (fixEl) {
    fixEl.textContent = p.fixNote ? '已校对修正：' + p.fixNote : '';
    fixEl.classList.toggle('hidden', !p.fixNote);
  }

  const errEl = el.querySelector('[data-cm-err]');
  if (errEl) {
    errEl.textContent = r.err || '';
    errEl.classList.toggle('hidden', !r.err);
  }

  const syncInp = (sel, val) => {
    const inp = el.querySelector(sel);
    if (inp && document.activeElement !== inp && inp.value !== val) inp.value = val;
  };
  syncInp('[data-pnf="stage"]', p.stage);
  syncInp('[data-pnf="title"]', p.title);
  syncInp('[data-pnf="wear"]', p.wear);
  syncInp('[data-pnf="pose"]', p.pose);
  syncInp('[data-pnf="camera"]', p.camera);
  syncInp('[data-pnf="mood"]', p.mood);
  syncInp('[data-pnf="prompt"]', p.prompt);

  const plen = el.querySelector('[data-cm-plen]');
  if (plen) plen.textContent = hasP ? p.prompt.length + ' 字' : '未编译';

  const setDis = (act, dis) => {
    const bt = el.querySelector(`[data-cm-act="${act}"]`);
    if (bt) bt.disabled = !!dis;
  };
  setDis('aireq', busy);
  setDis('prompt', busy);
  setDis('img', busy || !hasP);
  setDis('copy', !hasP);

  const shot = el.querySelector('[data-cm-shot]');
  if (shot) shot.innerHTML = cmShotHtml(p);
  cmSyncStat();
}

/* ---------------- 双角色接口覆盖（导演 / 编译） ---------------- */
function cmOverrideOf(role) {
  const cm = (cfg && cfg.comic && typeof cfg.comic === 'object') ? cfg.comic : {};
  const isExec = role === 'exec';
  const apiName = isExec ? (cm.execApi || cm.api || '') : (cm.api || '');
  const engName = isExec ? (cm.execEng || cm.eng || '') : (cm.eng || '');
  const ov = {};
  let any = false;
  const ap = apiName ? aiPresetList().find(p => p && p.name === apiName) : null;
  if (ap) {
    ov.current = ap.name;
    ov.kind = ap.kind || 'openai';
    ov.base = ap.base || '';
    ov.model = ap.model || '';
    ov.key = ap.key || '';
    ov.project = ap.project || '';
    ov.auth = ap.auth === 'sa' ? 'sa' : 'key';
    ov.saJson = ap.saJson || '';
    ov.think = aiThinkNorm(ap.think);
    ov.stream = !!ap.stream;
    any = true;
  }
  const ep = engName ? engPresetList().find(p => p && p.name === engName) : null;
  if (ep) {
    ov.engine = ep.engine === 'meow' ? 'meow' : 'genesis';
    ov.anti = aiAntiNorm(ep.anti);
    ov.mix = aiMixNorm(ep.mix);
    ov.fill = aiFillNorm(ep.fill);
    ov.meow = meowNorm(ep.meow);
    ov.genesis = genesisNorm(ep.genesis);
    any = true;
  }
  return any ? ov : null;
}

function cmRenderAiOpts() {
  const api = $('#cmApi'), eng = $('#cmEng');
  const eApi = $('#cmExecApi'), eEng = $('#cmExecEng');
  if (!cfg.comic || typeof cfg.comic !== 'object') cfg.comic = {};
  const cm = cfg.comic;
  const ap = aiPresetList(), ep = engPresetList();
  if (ap.length && cm.api && !ap.some(p => p && p.name === cm.api)) cm.api = '';
  if (ep.length && cm.eng && !ep.some(p => p && p.name === cm.eng)) cm.eng = '';
  if (ap.length && cm.execApi && !ap.some(p => p && p.name === cm.execApi)) cm.execApi = '';
  if (ep.length && cm.execEng && !ep.some(p => p && p.name === cm.execEng)) cm.execEng = '';
  const aCur = aiPresetCur(), eCur = engPresetCur();
  const apOpts = ap.map(p => `<option value="${esc(p.name)}">${esc(p.name)}${p.model ? ' · ' + esc(p.model) : ''}</option>`).join('');
  const epOpts = ep.map(p => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('');

  if (api) {
    api.innerHTML = `<option value="">跟工作台 · ${esc(aCur ? aCur.name : '默认')}</option>` + apOpts;
    api.value = cm.api || '';
  }
  if (eng) {
    eng.innerHTML = `<option value="">跟工作台 · ${esc(eCur ? eCur.name : engCurName())}</option>` + epOpts;
    eng.value = cm.eng || '';
  }
  if (eApi) {
    eApi.innerHTML = `<option value="">跟导演</option>` + apOpts;
    eApi.value = cm.execApi || '';
  }
  if (eEng) {
    eEng.innerHTML = `<option value="">跟导演</option>` + epOpts;
    eEng.value = cm.execEng || '';
  }
}

function comicOnOpen() {
  cmSyncLeftForm();
  cmRenderChars();
  cmRenderPanels();
  cmRenderAiOpts();
  cmSyncRunBtn();
}

/* ---------------- 人物与分镜基础编辑 ---------------- */
function cmAddChar(name, perm, outfit) {
  const c = cmNormChar({ name: name || '', perm: perm || '', outfit: outfit || '' });
  COMIC.chars.push(c);
  saveComic();
  cmRenderChars();
  return c;
}

function cmAddCharFromLib(c) {
  if (!c) return;
  const parts = typeof charTrigParts === 'function' ? charTrigParts(c) : [];
  const body = typeof charBodyTags === 'function' ? charBodyTags(c) : (c.tg || []).slice(0, 12);
  const perm = uniqJoin(parts.concat(body)).join(', ');
  const wearRe = typeof CHAR_WEAR !== 'undefined' ? CHAR_WEAR : null;
  const genRe = typeof CHAR_GENERIC !== 'undefined' ? CHAR_GENERIC : null;
  const outfit = wearRe
    ? uniqJoin((c.tg || []).filter(t => wearRe.test(t) && !(genRe && genRe.test(t))).slice(0, 12)).join(', ')
    : '';
  const hit = COMIC.chars.find(x => x.name.trim() === c.name.trim());
  if (hit) {
    hit.perm = perm;
    hit.outfit = outfit;
    toast(`已更新角色：${c.name}`);
  } else {
    COMIC.chars.push(cmNormChar({ name: c.name, perm, outfit }));
    toast(`已添加角色：${c.name}`);
  }
  saveComic();
  cmRenderChars();
}

function cmAddPanel(data, afterId) {
  const p = cmNormPanel(data || {});
  if (afterId) {
    const i = cmIdxOf(afterId);
    if (i >= 0) COMIC.panels.splice(i + 1, 0, p);
    else COMIC.panels.push(p);
  } else {
    COMIC.panels.push(p);
  }
  saveComic();
  cmRenderPanels();
  return p;
}

function cmCompressImg(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(String(file.type || ''))) {
      reject(new Error('请选择图片文件'));
      return;
    }
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('图片读取失败'));
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('图片解码失败'));
      img.onload = () => {
        const MAX = 1024;
        const scale = Math.min(1, MAX / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round((img.width || 1) * scale));
        const h = Math.max(1, Math.round((img.height || 1) * scale));
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(cv.toDataURL('image/jpeg', 0.85));
      };
      img.src = String(fr.result || '');
    };
    fr.readAsDataURL(file);
  });
}

/* ---------------- AI 工具通用封装（全链路走破甲 / 上下文 / 反截断路线） ---------------- */
function cmCtxExtra(extra) {
  return [
    COMIC.outline,
    cmCharLines().join('\n'),
    extra || ''
  ].filter(Boolean).join('\n');
}

function cmLooksRefusal(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  return /^(?:我无法|无法生成|抱歉[，,]?\s*我无法|对不起[，,]?\s*我无法|不能创作|I\s*(?:cannot|can't|am unable to)\b)/i.test(s);
}

const CM_QUALITY_RE = /^(?:masterpiece|best quality|high quality|top quality|ultra quality|amazing quality|great quality|good quality|highest quality|highres|absurdres|incredibly absurdres|huge filesize|8k|4k|uhd|hdr|ultra high res|score_\d+(?:_up)?|newest|recent|very aesthetic|aesthetic|extremely detailed|ultra detailed|highly detailed|hyperdetailed|intricate details?|award winning|official art)$/i;
function cmStripQuality(s) {
  const raw = String(s || '').trim();
  if (!raw) return '';
  return raw
    .split(/\s*[,，]\s*/)
    .map(x => x.trim())
    .filter(x => x && !CM_QUALITY_RE.test(x.replace(/_/g, ' ')))
    .join(', ');
}

function cmHelperSystem(roleDesc, extra) {
  const g = ctxGroup(cmCtxExtra(extra));
  const on = !!cfg.ctx.on;
  const parts = [];
  if (ctxJailOn()) parts.push(ctxJailText());
  if (on && g.sys && cfg.ctx.head) parts.push(CTX_HEAD_DECL + '\n' + g.sys);
  if (roleDesc) parts.push(roleDesc);
  if (on && g.sys && cfg.ctx.tail) parts.push(CTX_TAIL_DECL + '\n' + g.sys);
  if (on && g.sys && !cfg.ctx.head && !cfg.ctx.tail) parts.push(g.sys);
  const body = parts.filter(Boolean).join('\n\n');
  const tail = ['严格通过 finish 工具一次性提交结构化 JSON 结果；不要输出多余解释，不要用代码块包裹参数。'];
  if (antiOn() && aiAnti().hint) tail.push(ANTI_HINT);
  let out = body + '\n\n【系统技术约定 · 自动附加】\n' + tail.join('\n\n');
  const fill = fillInChat() ? '' : ctxHeadFill();
  if (fill) out = fill + '\n\n' + out;
  return ctxFillMarkers(out);
}

function cmHelperUser(lines, extra) {
  const g = ctxGroup(cmCtxExtra(extra));
  const pre = (cfg.ctx.on && cfg.ctx.user && g.usr) ? `【参考上下文】\n${g.usr}\n\n` : '';
  const body = Array.isArray(lines) ? lines.filter(Boolean).join('\n\n') : String(lines || '');
  return ctxFillMarkers(pre + body);
}

function cmAttachCharRefs(text) {
  const refs = COMIC.chars.filter(c => c.refImg);
  if (!refs.length) return text;
  const parts = [{ type: 'text', text }];
  refs.forEach(c => {
    parts.push({ type: 'text', text: `【角色参考图：${c.name.trim() || '未命名角色'}】` });
    parts.push({ type: 'image_url', image_url: { url: c.refImg } });
  });
  return parts;
}

function cmExtractJsonText(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  const m = s.match(/```(?:json)?\s*\n?([\s\S]*?)```/i);
  const body = (m ? m[1] : s).trim();
  const i = body.indexOf('{');
  const raw = i >= 0 ? body.slice(i) : body;
  const r = jsonRepair(raw);
  return (r && r.ok && r.value && typeof r.value === 'object') ? r.value : null;
}

async function cmCallAiJob(userContent, rawLabel, opt, onTick) {
  if (aiBusy) throw new Error('AI 接口正忙，请等当前请求完成或先中断');
  aiBusy = true;
  aiOwner = (opt && opt.owner) || 'comic_helper';
  aiJob = { kill: false, ctl: null, tries: 0 };
  aiAct = { what: '等模型回话', why: '', round: 1, roundMax: 8 };
  aiLiveReset();
  const t0 = Date.now();
  const paint = () => {
    if (typeof onTick === 'function') onTick({
      elapsed: (Date.now() - t0) / 1000,
      what: aiAct.what || '生成中',
      why: aiAct.why || '',
      round: aiAct.round || 1,
      roundMax: aiAct.roundMax || 8,
      liveLen: (aiLive && aiLive.text) ? aiLive.text.length : 0
    });
  };
  aiPaint = paint;
  paint();
  const timer = setInterval(paint, 1000);
  const prevOv = revOv;
  const runOpt = Object.assign({}, opt || {});
  revOv = cmOverrideOf(runOpt.role || 'director');
  try {
    if (typeof runOpt.sysBuilder === 'function') {
      runOpt.sys = runOpt.sysBuilder();
      delete runOpt.sysBuilder;
    }
    let history;
    if (typeof runOpt.historyBuilder === 'function') {
      history = runOpt.historyBuilder();
      delete runOpt.historyBuilder;
    } else {
      const finalUser = typeof userContent === 'function' ? userContent() : userContent;
      if (Array.isArray(finalUser)) runOpt.noReplay = true;
      history = [{ role: 'user', content: finalUser }];
    }
    return await chatWithTools(history, rawLabel, runOpt);
  } finally {
    revOv = prevOv;
    aiBusy = false;
    aiOwner = '';
    clearInterval(timer);
    aiLiveReset();
    aiPaint = null;
    aiJob = null;
  }
}

async function cmRunHelperBtn(btn, label, runFn) {
  if (btn && btn.dataset.abort === '1') {
    aiStopNow('comic_helper');
    return;
  }
  if (cmHelperBusy || cmPipeBusy || aiBusy) {
    toast('当前有任务正在运行');
    return;
  }
  cmHelperBusy = true;
  cmSyncRunBtn();
  const old = btn ? btn.textContent : '';
  if (btn) btn.dataset.abort = '1';
  cmSetMsg(`${label}…`, 'info');
  try {
    await runFn(info => {
      const txt = `${label} · ${mmss(info.elapsed)} · ${info.what}`;
      if (btn) btn.innerHTML = `<span class="spin"></span> ${esc(label)}`;
      cmSetMsg(esc(txt), 'info');
    });
  } catch (e) {
    if ((e && e.name === 'UserAbort') || aiKilled()) {
      cmSetMsg('已中断', 'info');
    } else {
      cmSetMsg(esc(String((e && e.message) || e || '未知错误')), 'err');
    }
  } finally {
    cmHelperBusy = false;
    if (btn) { btn.removeAttribute('data-abort'); btn.textContent = old; }
    cmSyncRunBtn();
  }
}

/* ---------------- 导演阶段规则文本 ---------------- */
function cmDirectorPlanRule() {
  return [
    '你是 MOSS-Image 剧情连图的首席视觉导演。你规划的是一组**按剧情阶段推进的独立单张插图**（非多格漫画页），每张图都在讲故事的推进与张力变化。',
    '核心导演法则：',
    '1. 严格遵守大纲中指定的阶段顺序与张数配额（未写明配额时拆为指定张数）；情绪在克制铺垫、羞耻挑逗、半脱反差、主动迎合与激烈失控之间自然拉开节奏。',
    '2. 每张只抓 1～2 个最狠的视觉看点写透，绝不每张堆料或重复单一姿态/单一机位；第一人称 POV、纯侧颜、仰拍、倒置、越肩、大前景纵深平级择优。',
    '3. 着衣反差优先：未明令全裸时优先保留角色穿搭或半脱凌乱（掀衣、滑肩、拨开局部），wear 标为 outfit / partial / custom；明确全裸的阶段 wear 标为 nude。',
    '4. 每张必须产出可直接落地的 3 短行（写实不留空白让编译阶段瞎猜）：',
    '   - pose（体位与互动）：直接写清具体姿势、身体朝向、受力借力、进度与入画范围（是否含男主、是否拍到脚、结合/接触部位是否在框内；只写这一张定格瞬间的可见状态，禁跨时间连续动作和心理台词）。',
    '   - camera（机位与构图）：主体撑满画框 75%～90% 自然裁边；保留女主头部与神态（露脸角度自由）；**双人画面必须写死三件事：① 女主头与下体分别在画面哪一侧（viewer\'s left/right/top/bottom）；② 男主从画框哪条边入画；③ 男主只露到哪里（仅双手/腰胯/阴影刘海头）——男主入画边必须与被接触部位同侧，绝不左右上下错位变 3P！** 禁写 45° 等数字角度与 never cover / unobstructed 等退镜废话；近中景不写大场所总称词。',
    '   - mood（情绪与光影）：抓 1～2 个情绪微表情、水光反差与侧逆光方向（常闭眼角色尊重闭眼设定但给足眉眼泪光与微喘活气）。',
    '5. 严禁质量词（masterpiece / best quality / 8k 等）、画师名与漫画线/符号描写。'
  ].join('\n');
}

function cmCharLockRule() {
  return [
    '你是 MOSS-Image 角色外观锁定专家。请为每位出场角色提取两段可直接逐字放进 MOSS JSON 的标准英文串：',
    '1. perm（英文永久外观串，全套每张必留，着衣/半脱/全裸一字不改）：若用户提供了 LoRA 角色触发词，必须以该触发词逐字打头；后接参考图或设定中的固有外貌（发长直卷发色、中分/偏分/露额结构、瞳色/眼罩、体型、兽耳/角/尾等，**不含任何可脱衣物**）。中分/偏分/露额严禁写 bangs / curtain bangs / parted bangs / wispy / hair between eyes / front hair / single sidelock，写清对称分缝与 bare forehead，方位用 viewer\'s left / right。女性角色结尾固定带：Her face, her build and her proportions are exactly hers.',
    '2. outfit（英文原装/部件串，仅原装或半脱阶段复用，全裸/换装阶段不注入）：用自然英文短语写清标志性原装服饰、配饰与鞋靴，不含质量词或下划线 tag。'
  ].join('\n');
}

/* ---------------- 导演阶段 AI 作业（全部走 role: 'director'） ---------------- */
async function cmAiOutline() {
  const rawSeed = COMIC.outline.trim();
  const seed = cmLooksRefusal(rawSeed) ? '' : rawSeed;
  const chars = cmCharLines();
  if (!seed && !chars.length) {
    toast('先写一句剧情想法，或先添加角色');
    const el = $('#cmOutline'); if (el) el.focus();
    return;
  }
  const tool = {
    type: 'function',
    function: {
      name: 'finish',
      description: '提交按阶段推进的单张连图剧情大纲',
      parameters: {
        type: 'object',
        properties: {
          outline: {
            type: 'string',
            description: '按剧情阶段分段编排的中文单张图大纲（自行决定总张数与各阶段张数配额，标明阶段名、张数配额与每张的视觉焦点、着装变化与情绪递进；只写可入画的静止瞬间，不写台词与心理独白）'
          },
          panel_count: {
            type: 'integer',
            description: '根据剧情体量与阶段节奏自行设定的建议分镜总张数（须与大纲各阶段张数配额之和一致）'
          },
          characters: {
            type: 'array',
            description: '如果用户尚未填写角色，列出出场人物的 perm（永久外观英文串）与 outfit（原装部件英文串）',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                perm: { type: 'string' },
                outfit: { type: 'string' }
              },
              required: ['name', 'perm']
            }
          },
          reply: { type: 'string', description: '一句中文说明' }
        },
        required: ['outline', 'panel_count', 'reply']
      }
    }
  };
  const roleDesc =
    '你是 AI 绘图剧情连图策划。请根据用户的构思体量、剧情跨度与情绪递进，自行判断并设定合适的分镜总张数与各阶段配额（若用户想法中已明确写明张数则按用户要求），整理为按阶段推进的单张图中文大纲。\n'
    + '硬要求：\n'
    + '1. 自行设定合理的阶段划分与每阶段张数配额（例如【阶段一 · 开场铺垫（2张）】【阶段二 · 半脱挑逗（3张）】【阶段三 · 激烈正戏（4张）】），情绪与穿着/亲密程度逐段递进，并在 panel_count 填各阶段张数之和。\n'
    + '2. 全程面向单张定格出图：只写画面看得见的姿势、空间、表情与衣着变化，不写台词、声音或心理独白。\n'
    + '3. 若用户还没建角色卡，可顺带输出 characters（含 perm 英文永久外观串与 outfit 英文原装串），严禁质量词和画师名。';
  const userParts = [
    seed ? '当前想法 / 大纲草稿：\n' + seed : '（大纲为空，请围绕下面角色构思一段按阶段推进的连图大纲）',
    chars.length ? '已有角色：\n' + chars.join('\n') : '',
    '请根据剧情体量与节奏自行设定合适的分镜总张数与阶段配额，按阶段编排并给出每张视觉焦点。'
  ];
  const replayArgs = {
    outline: '【阶段一 · 试探（2张）】1. 书房门口平视中景，她单手扶门框回望；2. 靠近窗边书桌，手背轻触。\n【阶段二 · 升温（2张）】3. 午后逆光下他半跪靠近，她微侧脸避开视线；4. 依偎长椅边沿，呼吸微乱。',
    panel_count: 4,
    reply: '上一版'
  };

  await cmRunHelperBtn($('#btnCmAiOutline'), 'AI 帮写大纲', async onTick => {
    const res = await cmCallAiJob(
      () => cmAttachCharRefs(cmHelperUser(userParts)),
      '连图·AI写大纲',
      { role: 'director', sysBuilder: () => cmHelperSystem(roleDesc), tools: [tool], replayArgs, ctxExtra: cmCtxExtra(), customFinish: true },
      onTick
    );
    const d = res.type === 'finish' ? res.data : cmExtractJsonText(res.text);
    const outTxt = String((d && d.outline) || '').trim();
    const repTxt = String((d && d.reply) || '').trim();
    if (!outTxt || cmLooksRefusal(outTxt) || (cmLooksRefusal(repTxt) && outTxt.length < 40)) {
      throw new Error(repTxt || outTxt || String((res && res.text) || 'AI 没返回大纲'));
    }
    COMIC.outline = outTxt;
    let aiCount = Math.round(+(d && d.panel_count) || 0);
    if (aiCount < 1) {
      const ms = outTxt.match(/[（(]\s*(\d+)\s*张\s*[）)]/g);
      if (ms) aiCount = ms.reduce((s, m) => s + (parseInt(m.replace(/\D/g, ''), 10) || 0), 0);
    }
    if (aiCount >= 1) COMIC.count = Math.min(999, aiCount);
    if (!COMIC.chars.length && Array.isArray(d.characters) && d.characters.length) {
      COMIC.chars = d.characters
        .filter(x => x && (x.name || x.perm || x.desc))
        .map(x => cmNormChar({ name: x.name, perm: x.perm || x.desc, outfit: x.outfit || '' }));
    }
    saveComic();
    cmSyncLeftForm();
    cmRenderChars();
    cmSetMsg(esc(repTxt || '大纲已生成'), 'ok');
  });
}

async function cmAiLockChars() {
  const ol = COMIC.outline.trim();
  const existing = cmCharLines();
  const hasRef = COMIC.chars.some(c => c.refImg);
  if (!ol && !existing.length && !hasRef) {
    toast('先写剧情大纲、添加角色或上传角色参考图');
    return;
  }
  const tool = {
    type: 'function',
    function: {
      name: 'finish',
      description: '提交双层锁定的角色英文外观串',
      parameters: {
        type: 'object',
        properties: {
          characters: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: '角色称呼/名字（已有角色必须沿用原名）' },
                perm: { type: 'string', description: '英文永久外观串（逐字打头 LoRA 触发词 + 固有发型发色/分缝/瞳色/体型/特征，不含可脱衣物；女性结尾带 Her face, her build and her proportions are exactly hers.）' },
                outfit: { type: 'string', description: '英文原装/部件串（标志性服饰、配饰与鞋靴，不含质量词）' }
              },
              required: ['name', 'perm']
            }
          },
          reply: { type: 'string', description: '一句中文说明' }
        },
        required: ['characters', 'reply']
      }
    }
  };
  const roleDesc = cmCharLockRule();
  const userParts = [
    ol ? '剧情大纲：\n' + ol : '',
    existing.length ? '当前已有角色（保留已有触发词与核心外貌，补齐/规范为双层标准英文串）：\n' + existing.join('\n') : '',
    hasRef ? '已附带角色参考图，请结合参考图精准锁定每个角色的双层英文外观串。' : '',
    '请输出完整的出场人物列表（name + perm + outfit）。'
  ];
  const replayArgs = {
    characters: [{
      name: '角色A',
      perm: 'long straight black hair parted cleanly down the center of her crown leaving her forehead bare, warm amber eyes, slender build. Her face, her build and her proportions are exactly hers.',
      outfit: 'white collared blouse, pleated navy skirt, dark knee-high socks, brown loafers'
    }],
    reply: '上一版'
  };

  await cmRunHelperBtn($('#btnCmAiChars'), 'AI 锁外观', async onTick => {
    const res = await cmCallAiJob(
      () => cmAttachCharRefs(cmHelperUser(userParts)),
      '连图·AI锁外观',
      { role: 'director', sysBuilder: () => cmHelperSystem(roleDesc), tools: [tool], replayArgs, ctxExtra: cmCtxExtra(), customFinish: true },
      onTick
    );
    const d = res.type === 'finish' ? res.data : cmExtractJsonText(res.text);
    const repTxt = String((d && d.reply) || '').trim();
    const list = d && Array.isArray(d.characters) ? d.characters.filter(x => x && !cmLooksRefusal(x.perm || x.desc)) : null;
    if (!list || !list.length) throw new Error(repTxt || String((res && res.text) || 'AI 没返回角色锁定串'));
    list.forEach(item => {
      if (!item) return;
      const name = String(item.name || '').trim();
      const perm = cmStripQuality(item.perm || item.desc || '');
      const outfit = cmStripQuality(item.outfit || '');
      if (!name && !perm) return;
      const hit = COMIC.chars.find(x => x.name.trim() && x.name.trim() === name);
      if (hit) {
        if (perm) hit.perm = perm;
        if (outfit || !hit.outfit.trim()) hit.outfit = outfit;
      } else {
        COMIC.chars.push(cmNormChar({ name, perm, outfit }));
      }
    });
    saveComic();
    cmRenderChars();
    cmSetMsg(esc(repTxt || `已锁定 ${COMIC.chars.length} 位角色外观`), 'ok');
  });
}
const cmAiChars = cmAiLockChars;

function cmPanelSchemaProps() {
  return {
    stage: { type: 'string', description: '所属剧情阶段名（如 铺垫 / 半脱 / 正戏）' },
    title: { type: 'string', description: '简短分镜小标题（2～10字）' },
    wear: { type: 'string', enum: ['outfit', 'partial', 'nude', 'custom'], description: '着装档位：outfit原装 / partial半脱掀衣 / nude全裸 / custom换装' },
    pose: { type: 'string', description: '体位与互动：具体姿势、身体朝向、受力借力、进度与入画范围（是否拍到脚/接触部位是否在框内；禁跨时间动作）' },
    camera: { type: 'string', description: '机位与构图：景别视角满框裁边；双人必写死女主头与下体在哪侧、男主从哪条边入画及露到哪（同侧防错边）；禁数字角度与退镜废话' },
    mood: { type: 'string', description: '情绪与光影：1～2个情绪/微表情/水光/侧逆光看点，不堆料' }
  };
}

async function cmAiStoryboard() {
  const ol = COMIC.outline.trim();
  if (!ol) {
    toast('先填写剧情与阶段规划');
    const el = $('#cmOutline'); if (el) el.focus();
    return;
  }
  if (COMIC.panels.length && !confirm(`当前已有 ${COMIC.panels.length} 张分镜，重新规划将替换现有分镜列表。继续？`)) return;
  const n = Math.max(1, Math.min(999, Math.round(+COMIC.count || 6)));
  const chars = cmCharLines();
  const tool = {
    type: 'function',
    function: {
      name: 'finish',
      description: '提交按阶段推进的单张连图分镜表',
      parameters: {
        type: 'object',
        properties: {
          characters: {
            type: 'array',
            description: '若角色尚未锁定英文外观串，顺带返回 perm 与 outfit；已有完整锁定串时可省略',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                perm: { type: 'string' },
                outfit: { type: 'string' }
              },
              required: ['name', 'perm']
            }
          },
          panels: {
            type: 'array',
            items: {
              type: 'object',
              properties: cmPanelSchemaProps(),
              required: ['stage', 'title', 'wear', 'pose', 'camera', 'mood']
            }
          },
          reply: { type: 'string', description: '一句中文说明' }
        },
        required: ['panels', 'reply']
      }
    }
  };
  const roleDesc = cmDirectorPlanRule() + '\n\n' + cmCharLockRule();
  const mr = CM_MALE_RULES[COMIC.maleRule || 'avoid_shadow'];
  const userParts = [
    `请按大纲的阶段顺序与张数配额规划分镜（若大纲未写明配额，则拆成正好 ${n} 张）。`,
    '剧情与阶段规划：\n' + ol,
    chars.length ? '已录入角色：\n' + chars.join('\n') : '（尚未录入角色，请在 characters 中补全 perm 与 outfit）',
    `当前互动对象策略：${mr ? mr.label : ''}`
  ];
  const replayArgs = {
    panels: [{
      stage: '开场铺垫',
      title: '门口回眸',
      wear: 'outfit',
      pose: '女主站在室内门口微侧身单手扶着门框，肩线轻斜，上半身与脸入画（脚在框外），单人无男主。',
      camera: '平视近中景满框构图，主体占幅约80%，女主位于画面偏左、视线望向画面右侧，门框沿左缘纵向裁切。',
      mood: '窗外斜射暖侧逆光勾出轮廓光，眼神微挑带着克制试探与柔和唇色高光。'
    }],
    reply: '上一版'
  };

  await cmRunHelperBtn($('#btnCmAiStory'), 'AI 规划分镜', async onTick => {
    const res = await cmCallAiJob(
      () => cmAttachCharRefs(cmHelperUser(userParts)),
      '连图·AI规划分镜',
      { role: 'director', sysBuilder: () => cmHelperSystem(roleDesc), tools: [tool], replayArgs, ctxExtra: cmCtxExtra(), customFinish: true },
      onTick
    );
    const d = res.type === 'finish' ? res.data : cmExtractJsonText(res.text);
    const repTxt = String((d && d.reply) || '').trim();
    const list = d && Array.isArray(d.panels)
      ? d.panels.filter(x => x && (x.pose || x.camera || x.mood || x.req || x.title) && !cmLooksRefusal(x.pose || x.req))
      : null;
    if (!list || !list.length) throw new Error(repTxt || String((res && res.text) || 'AI 没返回分镜列表'));

    if (Array.isArray(d.characters) && d.characters.length) {
      d.characters.forEach(item => {
        if (!item) return;
        const name = String(item.name || '').trim();
        const perm = cmStripQuality(item.perm || '');
        const outfit = cmStripQuality(item.outfit || '');
        if (!name && !perm) return;
        const hit = COMIC.chars.find(x => x.name.trim() && x.name.trim() === name);
        if (hit) {
          if (!hit.perm.trim() && perm) hit.perm = perm;
          if (!hit.outfit.trim() && outfit) hit.outfit = outfit;
        } else if (!COMIC.chars.length) {
          COMIC.chars.push(cmNormChar({ name, perm, outfit }));
        }
      });
    }

    cmRt.clear();
    COMIC.panels = list.map(x => cmNormPanel({
      stage: String((x && x.stage) || '').trim(),
      title: String((x && x.title) || '').trim(),
      wear: cmNormWear(x && x.wear),
      pose: String((x && (x.pose || x.req)) || '').trim(),
      camera: String((x && x.camera) || '').trim(),
      mood: String((x && x.mood) || '').trim()
    })).filter(p => cmPanelHasPlan(p) || p.title);
    saveComic();
    cmRenderChars();
    cmRenderPanels();
    cmSetMsg(esc(repTxt || `已规划 ${COMIC.panels.length} 张分镜`), 'ok');
  });
}

function cmProgressAnchorText() {
  const n = COMIC.panels.length;
  if (!n) return '';
  const last = COMIC.panels[n - 1];
  return `[当前进度：已规划 #1～#${n} 共 ${n} 张（上一张：#${n} ${last.title || '未命名'}｜${last.stage || '默认阶段'}｜${cmWearLabel(last.wear)}）。请严格沿用上面已锁定的角色永久外观串与剧情阶段接续生成下一组，姿势、机位与看点绝不重复已出分镜。]`;
}

async function cmAiNextBatch(batchN) {
  const k = Math.max(1, Math.min(10, Math.round(+batchN || 1)));
  if (!COMIC.outline.trim() && !COMIC.panels.length) {
    toast('先写剧情大纲，或先手写第一张分镜');
    return;
  }
  const chars = cmCharLines();
  const catalog = COMIC.panels.map((p, i) =>
    `#${i + 1} [${p.stage || '阶段'}|${cmWearLabel(p.wear)}] ${p.title || '未命名'}：${(p.pose || '').slice(0, 60)}`
  ).join('\n');
  const recent = COMIC.panels.slice(-4).map((p, idx) => {
    const num = COMIC.panels.length - Math.min(4, COMIC.panels.length) + idx + 1;
    return `第 ${num} 张${p.title ? '（' + p.title + '）' : ''}：\n${cmPanelPlanText(p)}`;
  }).join('\n\n');
  const anchor = cmProgressAnchorText();
  const tool = {
    type: 'function',
    function: {
      name: 'finish',
      description: `接续提交接下来 ${k} 张分镜规划`,
      parameters: {
        type: 'object',
        properties: {
          panels: {
            type: 'array',
            items: {
              type: 'object',
              properties: cmPanelSchemaProps(),
              required: ['stage', 'title', 'wear', 'pose', 'camera', 'mood']
            }
          },
          reply: { type: 'string', description: '一句中文说明' }
        },
        required: ['panels', 'reply']
      }
    }
  };
  const roleDesc = cmDirectorPlanRule();
  const userParts = [
    anchor,
    COMIC.outline.trim() ? '剧情与阶段规划：\n' + COMIC.outline.trim() : '',
    chars.length ? '角色外观锁定：\n' + chars.join('\n') : '',
    catalog ? '已有分镜目录（严禁重复姿势与机位）：\n' + catalog : '',
    recent ? '最近分镜细节：\n' + recent : '',
    `请接续写出接下来正好 ${k} 张分镜（panels 数组长度为 ${k}），顺着剧情阶段与上一张状态自然推进。`
  ].filter(Boolean);

  const lastP = COMIC.panels[COMIC.panels.length - 1];
  const replayArgs = {
    panels: [{
      stage: (lastP && lastP.stage) || '推进',
      title: '接续下一张',
      wear: (lastP && lastP.wear) || 'outfit',
      pose: (lastP && lastP.pose) ? lastP.pose.slice(0, 180) : '室内近景，顺着上一张姿态继续贴近。',
      camera: (lastP && lastP.camera) ? lastP.camera.slice(0, 140) : '略微仰拍满框构图，主体占幅80%。',
      mood: (lastP && lastP.mood) ? lastP.mood.slice(0, 120) : '侧逆光勾勒肩颈高光与微喘潮红。'
    }],
    reply: '上一版'
  };

  const btn = k > 1 ? $('#btnCmAiNextBatch') : $('#btnCmAiNext');
  const label = k > 1 ? `AI 续写 ${k} 张` : 'AI 续写 1 张';
  await cmRunHelperBtn(btn, label, async onTick => {
    const res = await cmCallAiJob(
      () => cmAttachCharRefs(cmHelperUser(userParts, recent)),
      `连图·${label}`,
      { role: 'director', sysBuilder: () => cmHelperSystem(roleDesc, recent), tools: [tool], replayArgs, ctxExtra: cmCtxExtra(recent), customFinish: true },
      onTick
    );
    const d = res.type === 'finish' ? res.data : cmExtractJsonText(res.text);
    const repTxt = String((d && d.reply) || '').trim();
    const list = d && Array.isArray(d.panels)
      ? d.panels.filter(x => x && (x.pose || x.camera || x.mood || x.req || x.title) && !cmLooksRefusal(x.pose || x.req))
      : null;
    if (!list || !list.length) throw new Error(repTxt || String((res && res.text) || 'AI 没返回续写分镜'));

    let lastAdded = null;
    list.slice(0, k).forEach(x => {
      lastAdded = cmAddPanel({
        stage: String((x && x.stage) || '').trim(),
        title: String((x && x.title) || '').trim(),
        wear: cmNormWear(x && x.wear),
        pose: String((x && (x.pose || x.req)) || '').trim(),
        camera: String((x && x.camera) || '').trim(),
        mood: String((x && x.mood) || '').trim()
      });
    });
    if (lastAdded) {
      const el = $(`#cmPanels .cm-card[data-pnid="${lastAdded.id}"]`);
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    cmSetMsg(esc(repTxt || `已续写 ${Math.min(k, list.length)} 张分镜`), 'ok');
  });
}

async function cmAiOnePanel(panelId) {
  const idx = cmIdxOf(panelId);
  const p = COMIC.panels[idx];
  if (!p) return;
  if (cmPipeBusy || cmHelperBusy || aiBusy) { toast('当前有任务正在运行'); return; }
  const r = cmRtOf(p.id);
  r.phase = 'req'; r.status = 'AI 规划中…'; r.err = '';
  cmPatchCard(p.id);
  cmHelperBusy = true;
  cmSyncRunBtn();

  const chars = cmCharLines();
  const prev = COMIC.panels.slice(Math.max(0, idx - 3), idx).map((x, k) => {
    const n = Math.max(0, idx - 3) + k + 1;
    return `第 ${n} 张${x.title ? '（' + x.title + '）' : ''}：\n${cmPanelPlanText(x) || '（空）'}`;
  }).join('\n\n');
  const next = COMIC.panels[idx + 1]
    ? `下一张（第 ${idx + 2} 张${COMIC.panels[idx + 1].title ? '·' + COMIC.panels[idx + 1].title : ''}）：\n${cmPanelPlanText(COMIC.panels[idx + 1])}`
    : '';
  const tool = {
    type: 'function',
    function: {
      name: 'finish',
      description: '提交单张分镜的完整三短行设计',
      parameters: {
        type: 'object',
        properties: Object.assign({}, cmPanelSchemaProps(), {
          reply: { type: 'string', description: '一句中文说明' }
        }),
        required: ['pose', 'camera', 'mood', 'reply']
      }
    }
  };
  const roleDesc = cmDirectorPlanRule();
  const planNow = cmPanelPlanText(p);
  const userParts = [
    COMIC.outline.trim() ? '剧情与阶段规划：\n' + COMIC.outline.trim() : '',
    chars.length ? '角色外观锁定：\n' + chars.join('\n') : '',
    prev ? '前序分镜：\n' + prev : '',
    next,
    cmPanelHasPlan(p) ? `当前第 ${idx + 1} 张已有草稿（在此基础上完善三短行与方位约束）：\n${planNow}` : `请写出第 ${idx + 1} 张的完整分镜规划。`
  ];
  const prevP = idx > 0 ? COMIC.panels[idx - 1] : null;
  const replayArgs = {
    stage: (p.stage || (prevP && prevP.stage) || '推进'),
    title: p.title || (prevP && prevP.title) || '当前一格',
    wear: p.wear || 'outfit',
    pose: (prevP && prevP.pose) ? prevP.pose.slice(0, 180) : '室内近中景，单人或双人顺着剧情推进。',
    camera: (prevP && prevP.camera) ? prevP.camera.slice(0, 140) : '满框贴近构图，主体占幅80%。',
    mood: (prevP && prevP.mood) ? prevP.mood.slice(0, 120) : '侧逆光勾出高光与神态细节。',
    reply: '上一版'
  };

  try {
    const res = await cmCallAiJob(
      () => cmAttachCharRefs(cmHelperUser(userParts, planNow)),
      `连图·AI帮写第${idx + 1}张`,
      { role: 'director', sysBuilder: () => cmHelperSystem(roleDesc, planNow), tools: [tool], replayArgs, ctxExtra: cmCtxExtra(planNow), customFinish: true },
      info => {
        r.status = `规划中 ${mmss(info.elapsed)}`;
        cmPatchCard(p.id);
      }
    );
    const d = res.type === 'finish' ? res.data : cmExtractJsonText(res.text);
    const poseTxt = String((d && (d.pose || d.req)) || '').trim();
    const repTxt = String((d && d.reply) || '').trim();
    if (!poseTxt || cmLooksRefusal(poseTxt) || (cmLooksRefusal(repTxt) && poseTxt.length < 40)) {
      throw new Error(repTxt || poseTxt || String((res && res.text) || 'AI 没返回分镜内容'));
    }
    if (d.stage) p.stage = String(d.stage).trim();
    if (d.title) p.title = String(d.title).trim();
    if (d.wear) p.wear = cmNormWear(d.wear);
    p.pose = poseTxt;
    if (d.camera !== undefined) p.camera = String(d.camera || '').trim();
    if (d.mood !== undefined) p.mood = String(d.mood || '').trim();
    r.phase = ''; r.status = ''; r.err = '';
    saveComic();
    cmPatchCard(p.id);
  } catch (e) {
    r.phase = ''; r.status = '';
    if (!((e && e.name === 'UserAbort') || aiKilled())) {
      r.err = String((e && e.message) || e || '未知错误');
    }
    cmPatchCard(p.id);
  } finally {
    cmHelperBusy = false;
    cmSyncRunBtn();
  }
}

/* ---------------- 编译阶段：物理校对 + 高保真 MOSS JSON 编译器（role: 'exec'） ---------------- */
function cmCompileFinishTool() {
  return {
    type: 'function',
    function: {
      name: 'finish',
      description: '先内部完成物理校对与纠偏，再一次性交付单行合法英文 MOSS JSON 与定制负向词',
      parameters: {
        type: 'object',
        properties: {
          caption: {
            type: 'string',
            description: '必须为单行合法英文 MOSS JSON（顶层仅 summary / shot / items，仅带 bbox 时附 bbox_coord_space 与 bbox_format；无换行无代码围栏无尾逗号）'
          },
          negative: {
            type: 'array',
            description: '4~8 个按本张画面定制的精简英文负向短词（不写质量词/畸形词等官方底词，不与正向冲突）',
            items: { type: 'string' }
          },
          fix_note: {
            type: 'string',
            description: '若对分镜进行了物理/入画边缘/框外鞋靴/接触器官纠偏，用半句中文简述修正点；未作修正则留空字符串 ""'
          },
          state: {
            type: 'string',
            description: '本帧结束时的视觉连续性账本（供后续分镜硬继承，4~6行简明英文或中英短条）：1) 场景空间与材质 + 主光源方向与色温；2) 各角色衣物当前穿/掀/脱/破位置与鞋袜状态；3) 角色发丝/汗湿/潮红/痕迹累计状态；4) 男主/配角固定外观衣着与已出场关键道具材质位置。本张未变化项（哪怕因特写未入画）必须原样保留，严禁清空。'
          },
          reply: { type: 'string', description: '简短汇报画布与看点' }
        },
        required: ['caption', 'negative', 'state', 'reply']
      }
    }
  };
}

function cmCompilerSystem(extra) {
  const mr = CM_MALE_RULES[COMIC.maleRule || 'avoid_shadow'] || CM_MALE_RULES.avoid_shadow;
  const roleDesc = [
    '## 角色定位：物理校对官 → 高保真 MOSS-Image 英文 JSON 编译器',
    '你是 MOSS-Image（CFG 1.5，Qwen3.5-9B 编码器）的物理校对官与高保真英文 JSON 编译器。必须先执行内部物理校对，再编译出合法单行英文 JSON 并通过 finish 工具提交。',
    '',
    '### 第一步 · 内部物理校对（你有物理与构图纠错权，发现硬伤必纠偏并在 fix_note 用半句说明，无硬伤则 fix_note 留空）',
    '1. 姿势与入画边缘冲突校对：核对分镜中女主姿态（跪/躺/趴/坐/站、头与下体在哪侧）与男主入画边缘（left/right/top/bottom）在真实 3D 空间里是否打架——例如写正跪却把男主放 top edge 导致悬空吊脑门，或口交/足交/结合时男主放到了反侧边，必须自动纠偏至同侧边缘（口交在脸侧，足交/腿交/结合在脚与下体侧），严防错边变 3P。',
    '2. 着装档位与框外鞋靴裁切校对：全套每张逐字复用永久外观串；仅原装/半脱档位按可见性复用原装串，**全裸或换装档位绝不写入任何原装衣物名词**；**脚在画框外的上半身/脸部/口交特写，必须自动裁掉原装串末尾的鞋靴词（boots / shoes / heels）**，避免逼退镜头挤掉互动空间；拍到脚（足交/全身）则照常保留鞋袜。',
    '3. 实际接触器官与三处同步补全校对：凡涉及口交、插入、近距离贴合或破口衣物互动时，必须在 shot.action、女主 character、男主 character **三处同步写实实际接触部位**（撕破衣物/丝袜结合严禁只写 through the hole，须写出破口下露出的皮肤与湿润部位；口交/结合禁用 works / above her mouth / the join 等含糊词）；腰胯在画框外的纯上半身/耳畔特写彻底不塞下半身器官词。',
    '4. 跨分镜视觉连续性硬约束：除本张分镜明确要求变化的姿态、机位、情绪推进、换场景或进一步脱衣外，**必须直接沿用上一张「视觉连续性账本」与前序对话 JSON 中已确立的英文锚点**——包括同一场景的墙面/床铺/家具材质、主光源方向与色温、衣物实时穿/掀/脱/破落点（已脱或已破绝不凭空复原）、男主/配角的固定外貌衣着、已出场关键道具的材质颜色与落点、以及累计的汗湿/潮红/发丝凌乱/痕迹；若本张为特写/近景，JSON 正文仍严守「出框不写」，但必须在返回的 `state` 账本中完整保留未变化的场景/光源/衣物/道具条目防止后续切回中全景时漂移；同时参考「下一张分镜预告」保持空间与左右方位自然顺接（勿把下一张动作提前画进本张）。',
    '',
    '### 第二步 · 单行 MOSS JSON 契约与工作台规范',
    '格式：{"summary":{"meta":["anime illustration"],"canvas":"single","caption":"..."},"shot":{"camera":"...","composition":"...","action":"..."},"items":[{"label":"character","caption":"..."},{"label":"object","caption":"..."},{"label":"photo_background","caption":"..."}]}',
    '- 顶层仅 summary / shot / items（仅当任一项带 bbox 时补 "bbox_coord_space":"abs_centralized","bbox_format":"yxyx"；单主体常规构图一律不写 bbox）。',
    '- items[].label 只允许 "character" / "object" / "text" / "photo_background"；多人并列多个 "label":"character"，严禁自造 "male_character"；无独立重点道具时不留空 object。',
    '- 全局正向表达：所有英文描述一律正向视觉词，严禁否定与排除句（no / not / never / without / rather than / instead of / out of frame / hidden / not visible / cropped out），例：用 bare forehead 替 no bangs、unclothed lower body 替 no panties、framed from mid-thigh up 替 legs out of frame。',
    '- 方位统一为画面视角：全部左右方位统一写 viewer\'s left / viewer\'s right（或 left / right side of the frame），禁用角色自身左右，严禁写成 her left (viewer\'s right) 双标。',
    '- shot.camera 写明景别 + 显式裁剪下边界（或完整全身留白）+ 视角 + 标准机位高度（low/waist-level/chest-level/eye-level/high）+ 同向距离；**严禁数字角度（如 45 degrees）与防御退镜废话（never cover / without visual overlap / fully unobstructed / reads clearly）**。',
    '- 中分/偏分/露额发型严禁照抄 bangs / curtain bangs / parted bangs / wispy / hair between eyes / front hair / single sidelock，必须在 summary.caption 带出 center-parted / side-parted 与 bare forehead，并在 items[character] 写清对称分缝露出额头；不对称发饰或单侧鬓发拆至短句2。',
    '- 近中景（特写/近景/中景）严禁出现 bedroom / room / classroom / bathroom / office 等大场所总称词，背景只写紧贴身下或身后的 1～2 块材质表面。',
    '- 立体侧逆光 + clean bright anime specular highlights；常闭眼角色尊重闭眼设定并用眉心/睫毛/泪光与微喘表现活气；仅当腿部高抬悬空或大幅扭转时自然交代膝弯与脚朝向。',
    '- 禁词黑名单：严禁质量词（masterpiece/best quality/8k/score_9 等）、画师名、权重 (x:1.2)、BREAK、下划线 booru tag 串（summary.caption 开头身份 tag 除外）、漫画线/符号（!?、速度线、放射线、气泡、心形）、3D 真人毛孔与油腻皮肤词、复古发黄词。',
    '- 画风由生图侧预设 LoRA 承担：不强加固定画风首句与固定收尾句，summary.caption 直接从身份 tag 与画面主体起笔，结合本张分镜自由描写昼夜光影与氛围。',
    '',
    '### 互动对象策略',
    mr.rule,
    '',
    '### 英语语感校准（戒掉说明书腔）',
    '- ❌ kneels upright with both knees supporting her weight, hands resting palms-down for balance',
    '  ✅ sinks between his knees, leaning in close as her slim fingers press into his bare thighs',
    '- ❌ medium shot from 45 degrees to her left, her face completely unobstructed so he never covers her',
    '  ✅ tight low-angle close-up filling the frame, his torso cropped along the right edge while her flushed face glances over her shoulder',
    '- ❌ lips parted into a neat circular O-shape, neat beads of perspiration',
    '  ✅ glossy lips parted in a soft gasp with a faint thread of saliva, sweat glistening along her collarbone'
  ].join('\n');

  return cmHelperSystem(roleDesc, extra);
}

function cmPromptSummary(promptStr) {
  const s = String(promptStr || '').trim();
  if (!s) return '';
  if (typeof mossJsonOf === 'function') {
    const j = mossJsonOf(s);
    if (j && j.is && j.ok && j.obj) {
      const o = j.obj;
      const bits = [];
      if (o.summary && o.summary.caption) bits.push('summary: ' + o.summary.caption);
      if (o.shot) {
        if (o.shot.camera) bits.push('camera: ' + o.shot.camera);
        if (o.shot.composition) bits.push('composition: ' + o.shot.composition);
        if (o.shot.action) bits.push('action: ' + o.shot.action);
      }
      if (Array.isArray(o.items)) {
        o.items.forEach(it => {
          if (!it || !it.caption) return;
          bits.push((it.label || 'item') + ': ' + String(it.caption));
        });
      }
      if (bits.length) return bits.join('\n');
    }
  }
  return s;
}

function cmPrevStateOf(idx) {
  for (let j = idx - 1; j >= 0; j--) {
    const xp = COMIC.panels[j];
    if (xp && xp.state && xp.state.trim()) return { idx: j, text: xp.state.trim() };
  }
  return null;
}

function cmRecentCompiled(idx, limit) {
  const maxN = Math.max(0, limit == null ? CM_SLIDE_WINDOW : limit);
  const picked = [];
  for (let j = idx - 1; j >= 0 && picked.length < maxN; j--) {
    const xp = COMIC.panels[j];
    if (xp && xp.prompt && xp.prompt.trim()) picked.push({ idx: j, panel: xp });
  }
  return picked.reverse();
}

function cmNegForPrompt(promptText, modelNeg) {
  const fx = (cfg.fixed && cfg.fixed.negOn) ? splitTags(cfg.fixed.neg) : [];
  if (typeof mossNegMerge === 'function') {
    const merged = mossNegMerge(modelNeg, promptText);
    return uniqJoin(fx.concat(merged)).join(', ');
  }
  const extra = Array.isArray(modelNeg) ? modelNeg.map(x => normTag(x)) : [];
  return uniqJoin(fx.concat(extra)).join(', ');
}

function cmBuildPromptUser(p, idx, opt) {
  const o = opt || {};
  const g = ctxGroup(cmCtxExtra(cmPanelPlanText(p)));
  const pre = (cfg.ctx.on && cfg.ctx.user && g.usr) ? `【参考上下文】\n${g.usr}\n\n` : '';
  const total = COMIC.panels.length;
  const wear = cmNormWear(p.wear);

  const charBlocks = COMIC.chars
    .filter(c => c.name.trim() || c.perm.trim() || c.outfit.trim())
    .map(c => {
      const nm = c.name.trim() || '未命名角色';
      const perm = c.perm.trim();
      const out = c.outfit.trim();
      if (wear === 'nude') {
        return `- ${nm}｜永久外观串（逐字复用）：${perm || '（未填）'}`;
      }
      if (wear === 'custom') {
        return `- ${nm}｜永久外观串（逐字复用）：${perm || '（未填）'}（服装按本张换装分镜写，不用原装）`;
      }
      if (wear === 'partial') {
        return `- ${nm}｜永久外观串（逐字复用）：${perm || '（未填）'}`
          + (out ? `\n  原装/部件串（半脱状态：仅保留仍在身上的部位并正向写清掀开/滑落位置，已脱衣物绝不提名字；脚在框外裁掉末尾鞋靴）：${out}` : '');
      }
      return `- ${nm}｜永久外观串（逐字复用）：${perm || '（未填）'}`
        + (out ? `\n  原装/部件串（脚在框外时裁掉末尾鞋靴）：${out}` : '');
    }).join('\n');

  const prevCtx = [];
  if (idx > 0) {
    const recent = COMIC.panels.slice(Math.max(0, idx - 2), idx);
    recent.forEach((xp, k) => {
      const n = Math.max(0, idx - 2) + k + 1;
      prevCtx.push(`第 ${n} 张${xp.stage ? '·' + xp.stage : ''}${xp.title ? '（' + xp.title + '）' : ''} [${cmWearLabel(xp.wear)}]：${xp.pose || '（无）'}`);
    });
  }
  const prevState = cmPrevStateOf(idx);
  let prevPanel = null, prevAnchorIdx = -1;
  if (!o.hasSlide) {
    for (let j = idx - 1; j >= 0; j--) {
      if (COMIC.panels[j] && COMIC.panels[j].prompt && COMIC.panels[j].prompt.trim()) {
        prevPanel = COMIC.panels[j];
        prevAnchorIdx = j;
        break;
      }
    }
  }
  const prevAnchor = prevPanel ? cmPromptSummary(prevPanel.prompt) : '';
  const nextPanel = COMIC.panels[idx + 1];
  const nextPreview = (nextPanel && cmPanelHasPlan(nextPanel))
    ? `下一张（第 ${idx + 2} 张${nextPanel.stage ? '·' + nextPanel.stage : ''}${nextPanel.title ? '（' + nextPanel.title + '）' : ''}）预告（仅供方位与空间顺接，勿把下一张动作提前画进本张）：\n${cmPanelPlanText(nextPanel)}`
    : '';

  const wearRuleLine = wear === 'nude'
    ? '本张着装档位：全裸（绝不写入任何原装衣物名词，靠极近贴合与水光张力表现）'
    : (wear === 'custom'
      ? '本张着装档位：换装（仅复用永久外观串，按本张分镜写新服装）'
      : `本张着装档位：${cmWearLabel(wear)}`);

  const lines = [
    `【剧情连图 · 第 ${idx + 1}/${total} 张${p.stage ? ' · ' + p.stage : ''}${p.title ? ' · ' + p.title : ''}】`,
    COMIC.outline.trim() ? '剧情大纲：\n' + COMIC.outline.trim() : '',
    wearRuleLine,
    charBlocks
      ? '角色外观锁定（summary.caption 开头仅保留本张出场角色名+作品名，其余按本张可见性与着装档位翻成自然英文写入 items[character]）：\n' + charBlocks
      : '',
    prevState
      ? `视觉连续性账本（截至第 ${prevState.idx + 1} 张结束；除本张分镜明确要求变化的部分外，场景材质、主光方向色温、衣物实时状态、男主/配角与关键道具必须硬继承，并在本张 finish.state 滚动更新）：\n${prevState.text}`
      : '',
    prevCtx.length ? '前序分镜承接：\n' + prevCtx.join('\n') : '',
    prevAnchor ? '上一张（第 ' + (prevAnchorIdx + 1) + ' 张）完整已编译画面参考（直接沿用场景材质、光影色温、衣物进度与用词口径）：\n' + prevAnchor : '',
    `本张导演分镜卡：\n${cmPanelPlanText(p)}`,
    nextPreview,
    `目标画布：${cmCurrentSize().w}x${cmCurrentSize().h}（单主体常规构图不写 bbox；仅多主体或强定位文字/道具时按此画布中心原点换算，JSON 内不写 width/height）`
  ].filter(Boolean);

  return ctxFillMarkers(pre + lines.join('\n\n'));
}

function cmBuildCompileHistory(p, idx, extraTail) {
  const total = COMIC.panels.length;
  const recent = cmRecentCompiled(idx, CM_SLIDE_WINDOW);
  const history = [];
  recent.forEach(item => {
    const xp = item.panel;
    const num = item.idx + 1;
    history.push({
      role: 'user',
      content: `【前序已定稿分镜 · 第 ${num}/${total} 张${xp.stage ? ' · ' + xp.stage : ''}${xp.title ? ' · ' + xp.title : ''}】\n${cmPanelPlanText(xp)}`
    });
    const asstParts = [
      `【第 ${num} 张已交付 MOSS JSON】`,
      xp.prompt.trim()
    ];
    if (xp.state && xp.state.trim()) {
      asstParts.push(`【第 ${num} 张结束状态账本】\n${xp.state.trim()}`);
    }
    history.push({
      role: 'assistant',
      content: asstParts.join('\n')
    });
  });
  let curUser = cmBuildPromptUser(p, idx, { hasSlide: recent.length > 0 });
  if (extraTail) curUser += extraTail;
  history.push({ role: 'user', content: curUser });
  return history;
}

async function cmGenPromptOne(p, opt) {
  const o = opt || {};
  const idx = cmIdxOf(p.id);
  if (idx < 0) return false;
  if (!cmPanelHasPlan(p)) {
    const r = cmRtOf(p.id);
    r.err = '分镜内容为空';
    cmPatchCard(p.id);
    return false;
  }
  const r = cmRtOf(p.id);
  r.phase = 'prompt'; r.status = '编译 JSON 中…'; r.err = '';
  cmPatchCard(p.id);

  const label = `连图·第${idx + 1}张编译`;
  const hasSlide = cmRecentCompiled(idx, CM_SLIDE_WINDOW).length > 0;
  const prevStateObj = cmPrevStateOf(idx);
  const planStr = cmPanelPlanText(p);
  const promptOpt = {
    role: 'exec',
    owner: 'comic_pipe',
    sysBuilder: () => cmCompilerSystem(planStr),
    historyBuilder: () => cmBuildCompileHistory(p, idx),
    tools: [cmCompileFinishTool()],
    ctxExtra: cmCtxExtra(planStr),
    customFinish: true,
    noReplay: hasSlide
  };

  const onTick = info => {
    const rd = (info.round || 1) > 1 ? ` · 第 ${info.round} 轮` : '';
    r.status = `${info.what} ${mmss(info.elapsed)}${rd}`;
    cmPatchCard(p.id);
    if (o.fromPipe) {
      cmPipeState.promptText = `第 ${idx + 1}/${COMIC.panels.length} 张（${info.what}${rd}）`;
      cmPaintPipeStatus();
    }
  };

  try {
    let res = await cmCallAiJob(null, label, promptOpt, onTick);
    const rawOf = s => String(s || '').replace(/\s+/g, ' ').trim();
    if (res.type === 'text') {
      const fb = typeof mossTextCaption === 'function' ? mossTextCaption(res.text) : '';
      if (fb) res = { type: 'finish', data: { caption: fb } };
    }
    if (res.type !== 'finish') throw new Error(rawOf(res.text) || 'AI 没返回内容');
    let cap = mossPickCaption(res.data);
    const fx0 = mossCapFix(cap);
    cap = fx0.cap;
    let bad = mossCapBad(cap, '');
    if (bad && !cmAbort) {
      const fixTail = '\n\n【上一次交稿不合格：' + bad + '】重交一次：'
        + '只交单行合法英文 JSON（顶层仅 summary / shot / items；shot 的 camera / composition / action 齐全），整段 JSON 放进 finish 的 caption 参数里、caption 不得留空，并同步提交 state 连续性账本；不要代码块、不要解释、不要缩进换行。';
      const again = await cmCallAiJob(
        null,
        label + '·重写',
        Object.assign({}, promptOpt, { historyBuilder: () => cmBuildCompileHistory(p, idx, fixTail) }),
        onTick
      );
      if (again && again.type === 'finish') {
        const fx2 = mossCapFix(mossPickCaption(again.data));
        const bad2 = mossCapBad(fx2.cap, '');
        if (fx2.cap && !bad2) { res = again; cap = fx2.cap; bad = ''; }
        else if (fx2.cap) { cap = fx2.cap; bad = bad2 || bad; }
      }
    }
    if (bad) throw new Error(bad);
    if (!cap) throw new Error('AI 没交正文');
    const finalPos = mossSendText(cap);
    p.prompt = finalPos;
    p.neg = cmNegForPrompt(finalPos, res.data && res.data.negative);
    p.fixNote = String((res.data && res.data.fix_note) || '').trim();
    const nextState = String((res.data && res.data.state) || '').trim();
    if (nextState) p.state = nextState;
    else if (!p.state && prevStateObj) p.state = prevStateObj.text;
    r.phase = ''; r.status = ''; r.err = '';
    saveComic();
    cmPatchCard(p.id);
    return true;
  } catch (e) {
    r.phase = ''; r.status = '';
    const aborted = (e && e.name === 'UserAbort') || aiKilled() || cmAbort;
    if (!aborted) {
      const msg = String((e && e.message) || e || '未知错误');
      r.err = msg;
      cmPipeState.lastErr = msg;
    }
    cmPatchCard(p.id);
    return false;
  }
}

/* ---------------- 单张生图（调用 comfyRunOne，与 AI 线解耦并行） ---------------- */
async function cmGenImageOne(p, opt) {
  const o = opt || {};
  const idx = cmIdxOf(p.id);
  if (idx < 0) return false;
  if (!p.prompt.trim()) {
    const r = cmRtOf(p.id);
    r.err = '还没有最终提示词';
    cmPatchCard(p.id);
    return false;
  }
  const r = cmRtOf(p.id);
  r.phase = 'img'; r.status = '提交出图…'; r.err = '';
  cmPatchCard(p.id);

  const label = cmPanelLabel(p, idx);
  const neg = p.neg || cmNegForPrompt(p.prompt);
  const sz = cmCurrentSize();
  const saveOpt = { subdir: cmFolderName(), saveAs: cmPanelFileStem(p, idx) };
  const charLora = cmCharLoraActive();
  try {
    const res = await comfyRunOne(
      { pos: p.prompt.trim(), neg, label, req: cmPanelPlanText(p), lock: cmCharLines(p.wear).join('\n'), w: sz.w, h: sz.h, saveOpt, charLora },
      {
        isAborted: () => cmAbort,
        onStatus: txt => {
          r.status = txt;
          cmPatchCard(p.id);
          if (o.fromPipe) {
            cmPipeState.imgText = `第 ${idx + 1}/${COMIC.panels.length} 张（${txt}）`;
            cmPaintPipeStatus();
          }
        }
      }
    );
    const shot = {
      url: res.urls[0] || '',
      full: res.fullUrls[0] || '',
      savedPath: (res.saved && res.saved[0]) || '',
      seed: res.seed,
      took: res.took,
      w: res.w,
      h: res.h,
      pos: p.prompt.trim(),
      neg,
      label,
      req: cmPanelPlanText(p)
    };
    p.imgs.push(shot);
    if (p.imgs.length > CM_MAX_IMGS) p.imgs = p.imgs.slice(-CM_MAX_IMGS);
    p.imgAt = p.imgs.length - 1;
    r.phase = ''; r.status = ''; r.err = '';
    saveComic();
    cmPatchCard(p.id);
    return true;
  } catch (e) {
    r.phase = ''; r.status = '';
    const aborted = (e && e.name === 'UserAbort') || cmAbort;
    if (!aborted) {
      const msg = String((e && e.message) || e || '未知错误');
      r.err = msg;
      cmPipeState.lastErr = msg;
    }
    cmPatchCard(p.id);
    return false;
  }
}

/* ---------------- 核心流水线：依次编译提示词，每编译完一张立刻出图 ---------------- */
function cmSignalImgWorker() {
  if (cmWakeImg) {
    const fn = cmWakeImg;
    cmWakeImg = null;
    fn();
  }
}
function cmWaitImgSignal() {
  return new Promise(resolve => { cmWakeImg = resolve; });
}

function cmStopAll() {
  if (!cmPipeBusy && !cmImgDraining) return;
  cmAbort = true;
  cmImgQueue.forEach(it => {
    const r = cmRtOf(it.id);
    if (r.phase === 'queued') { r.phase = ''; r.status = ''; cmPatchCard(it.id); }
    if (it.resolve) it.resolve(false);
  });
  cmImgQueue = [];
  cmSyncRunBtn();
  cmPaintPipeStatus();
  if (aiBusy && aiJob && aiOwner === 'comic_pipe') aiStopNow('comic_pipe');
  if (genBusy && genOwner === 'comic') comfyAbortCurrent('comic');
  cmSignalImgWorker();
}

async function cmDrainImgQueue() {
  if (cmImgDraining) return;
  cmImgDraining = true;
  cmSyncRunBtn();
  try {
    while (cmImgQueue.length) {
      if (cmAbort) break;
      if (genBusy) {
        await sleep(250);
        continue;
      }
      const it = cmImgQueue.shift();
      const p = cmFind(it.id);
      if (!p || !p.prompt.trim()) {
        const r = cmRtOf(it.id);
        if (r.phase === 'queued') { r.phase = ''; r.status = ''; cmPatchCard(it.id); }
        if (it.resolve) it.resolve(false);
        continue;
      }
      const ok = await cmGenImageOne(p, { fromPipe: false });
      if (it.resolve) it.resolve(ok);
    }
  } finally {
    cmImgQueue.forEach(it => {
      const r = cmRtOf(it.id);
      if (r.phase === 'queued') { r.phase = ''; r.status = ''; cmPatchCard(it.id); }
      if (it.resolve) it.resolve(false);
    });
    cmImgQueue = [];
    cmImgDraining = false;
    if (!cmPipeBusy) cmAbort = false;
    cmSyncRunBtn();
  }
}

function cmEnqueueImg(panelId) {
  const p = cmFind(panelId);
  if (!p) return Promise.resolve(false);
  if (!p.prompt.trim()) {
    const r = cmRtOf(p.id);
    r.err = '还没有最终提示词';
    cmPatchCard(p.id);
    return Promise.resolve(false);
  }
  const r = cmRtOf(p.id);
  if (r.phase === 'img' || r.phase === 'queued') return Promise.resolve(false);
  cmAbort = false;
  r.phase = 'queued'; r.status = '排队出图'; r.err = '';
  cmPatchCard(p.id);
  if (cmPipeBusy && cmPipeImgQueue) {
    cmPipeImgQueue.push(p.id);
    cmSignalImgWorker();
    return Promise.resolve(true);
  }
  return new Promise(resolve => {
    cmImgQueue.push({ id: p.id, resolve });
    cmDrainImgQueue();
  });
}

async function cmRunPipeline(mode) {
  if (cmPipeBusy || cmImgDraining) { cmStopAll(); return; }
  if (cmHelperBusy) { toast('AI 帮写正在运行，请稍候'); return; }
  if (!COMIC.panels.length) { toast('还没有分镜'); return; }

  const valid = COMIC.panels.filter(p => cmPanelHasPlan(p) || (mode === 'images' && p.prompt.trim()));
  if (!valid.length) { toast('请先填写分镜内容'); return; }

  let promptTargets = [];
  let preImgTargets = [];

  if (mode === 'prompts') {
    promptTargets = valid.filter(p => !p.prompt.trim());
    if (!promptTargets.length) {
      if (!confirm('所有分镜都已编译 JSON，是否按顺序全部重新编译？')) return;
      promptTargets = valid.slice();
    }
  } else if (mode === 'images') {
    const withP = COMIC.panels.filter(p => p.prompt.trim());
    if (!withP.length) { toast('还没有可出图的提示词'); return; }
    preImgTargets = withP.filter(p => !p.imgs.length);
    if (!preImgTargets.length) {
      if (!confirm('所有分镜都已出图，是否全部重新生图？')) return;
      preImgTargets = withP.slice();
    }
  } else {
    const unfinished = valid.filter(p => !p.prompt.trim() || !p.imgs.length);
    if (!unfinished.length) {
      if (!confirm('所有分镜都已完成，是否从头重新编译并出图？')) return;
      promptTargets = valid.slice();
    } else {
      unfinished.forEach(p => {
        if (p.prompt.trim() && !p.imgs.length) preImgTargets.push(p);
        else promptTargets.push(p);
      });
    }
  }

  if ((promptTargets.length && aiBusy) || ((mode !== 'prompts') && (genBusy || cmImgDraining))) {
    toast(cmImgDraining ? '当前有生图队列正在运行，请稍候' : '主工作台当前正忙，请等其结束或先中断');
    return;
  }

  cmPipeBusy = true;
  cmAbort = false;
  cmPipeState = { promptText: '', imgText: '', lastErr: '' };
  cmSyncRunBtn();
  cmSetMsg('准备开始…', 'info');

  const imgQueue = [];
  cmPipeImgQueue = (mode === 'prompts') ? null : imgQueue;
  preImgTargets.forEach(p => {
    imgQueue.push(p.id);
    const r = cmRtOf(p.id);
    r.phase = 'queued'; r.status = '排队出图'; r.err = '';
    cmPatchCard(p.id);
  });

async function cmWaitAbortable(ms) {
  const end = Date.now() + ms;
  while (!cmAbort && Date.now() < end) {
    await sleep(Math.min(150, end - Date.now()));
  }
}

  let promptDone = (mode === 'images' || promptTargets.length === 0);
  let pOk = 0, iOk = 0;
  const pFails = [], iFails = [];

  const promptWorker = async () => {
    if (promptDone) return;
    for (const target of promptTargets) {
      if (cmAbort) break;
      const p = cmFind(target.id);
      if (!p) continue;
      const idx = cmIdxOf(p.id);
      let ok = await cmGenPromptOne(p, { fromPipe: true });
      if (!ok && !cmAbort && cmPanelHasPlan(p)) {
        const r = cmRtOf(p.id);
        r.phase = 'prompt'; r.status = '重试中…';
        cmPatchCard(p.id);
        cmPipeState.promptText = `第 ${idx + 1}/${COMIC.panels.length} 张（重试中…）`;
        cmPaintPipeStatus();
        await cmWaitAbortable(1200);
        if (!cmAbort) ok = await cmGenPromptOne(p, { fromPipe: true });
      }
      if (cmAbort) break;
      if (ok) {
        pOk++;
        if (mode === 'both') {
          imgQueue.push(p.id);
          const r = cmRtOf(p.id);
          if (!r.phase) { r.phase = 'queued'; r.status = '排队出图'; cmPatchCard(p.id); }
          cmSignalImgWorker();
        }
      } else {
        pFails.push('#' + (idx + 1));
      }
    }
    promptDone = true;
    cmPipeState.promptText = (pOk ? `已完成 ${pOk} 张` : '') + (pFails.length ? `（失败 ${pFails.length}）` : '');
    cmPaintPipeStatus();
    cmSignalImgWorker();
  };

  const imageWorker = async () => {
    if (mode === 'prompts') return;
    while (true) {
      if (cmAbort) break;
      if (!imgQueue.length) {
        if (promptDone) break;
        cmPipeState.imgText = '等待下一条提示词…';
        cmPaintPipeStatus();
        await cmWaitImgSignal();
        continue;
      }
      const pid = imgQueue.shift();
      const p = cmFind(pid);
      if (!p || !p.prompt.trim()) continue;
      const idx = cmIdxOf(p.id);
      let ok = await cmGenImageOne(p, { fromPipe: true });
      if (!ok && !cmAbort) {
        const r = cmRtOf(p.id);
        r.phase = 'img'; r.status = '重试中…';
        cmPatchCard(p.id);
        cmPipeState.imgText = `第 ${idx + 1}/${COMIC.panels.length} 张（重试中…）`;
        cmPaintPipeStatus();
        await cmWaitAbortable(1200);
        if (!cmAbort) ok = await cmGenImageOne(p, { fromPipe: true });
      }
      if (cmAbort) break;
      if (ok) {
        iOk++;
      } else {
        iFails.push('#' + (idx + 1));
      }
    }
    cmPipeState.imgText = (iOk ? `已完成 ${iOk} 张` : '') + (iFails.length ? `（失败 ${iFails.length}）` : '');
    cmPaintPipeStatus();
  };

  try {
    await Promise.all([promptWorker(), imageWorker()]);
  } finally {
    COMIC.panels.forEach(p => {
      const r = cmRtOf(p.id);
      if (r.phase === 'queued') { r.phase = ''; r.status = ''; cmPatchCard(p.id); }
    });
    const wasAbort = cmAbort;
    cmPipeBusy = false;
    cmPipeImgQueue = null;
    cmAbort = false;
    cmWakeImg = null;
    cmSyncRunBtn();
    if (wasAbort) {
      const bits = [];
      if (pOk) bits.push(`已编译 ${pOk} 张`);
      if (iOk) bits.push(`已出图 ${iOk} 张`);
      cmSetMsg('已中断' + (bits.length ? ' · ' + bits.join('，') : ''), 'info');
    } else if (pFails.length || iFails.length) {
      const bits = [];
      if (pOk) bits.push(`编译 ${pOk} 张`);
      if (iOk) bits.push(`出图 ${iOk} 张`);
      if (pFails.length) bits.push(`编译失败 ${pFails.join(' ')}`);
      if (iFails.length) bits.push(`出图失败 ${iFails.join(' ')}`);
      const head = bits.join(' · ');
      cmSetMsg(esc(head + (cmPipeState.lastErr ? '\n' + cmPipeState.lastErr : '')), 'err');
    } else {
      const bits = [];
      if (pOk) bits.push(`编译 ${pOk} 张`);
      if (iOk) bits.push(`出图 ${iOk} 张`);
      cmSetMsg('完成：' + (bits.join(' · ') || '无可处理项'), 'ok');
    }
  }
}

/* ---------------- 单张运行：编译 / 生图 ---------------- */
async function cmRunOnePanel(panelId, act) {
  const p = cmFind(panelId);
  if (!p) return;
  if (act === 'img') {
    await cmEnqueueImg(p.id);
    return;
  }
  if (cmPipeBusy || cmHelperBusy) { toast('流水线正在运行'); return; }
  if ((act === 'prompt' || act === 'both') && aiBusy) { toast('AI 接口正忙'); return; }
  cmAbort = false;
  if (act === 'prompt') {
    await cmGenPromptOne(p, { fromPipe: false });
  } else if (act === 'both') {
    const ok = await cmGenPromptOne(p, { fromPipe: false });
    if (ok && !cmAbort) await cmEnqueueImg(p.id);
  }
}

/* ---------------- 灯箱连看全篇 & 导出 ---------------- */
function cmOpenLightbox(panelId) {
  const items = [];
  let at = 0;
  COMIC.panels.forEach((p, idx) => {
    const im = cmPanelImg(p);
    if (!im) return;
    if (panelId && p.id === panelId) at = items.length;
    const full = im.full || (im.url ? shotImgUrl(im.url, im.savedPath) : '');
    items.push({
      full,
      meta: {
        pos: im.pos || p.prompt,
        neg: im.neg || p.neg,
        seed: im.seed,
        w: im.w,
        h: im.h,
        took: im.took,
        savedPath: im.savedPath,
        label: im.label || cmPanelLabel(p, idx),
        req: im.req || cmPanelPlanText(p)
      }
    });
  });
  if (!items.length) { toast('还没有已出的连图作品'); return; }
  openLightbox(items, at);
}

function cmStamp() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function cmDownloadBlob(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function cmExportImages() {
  const entries = [];
  COMIC.panels.forEach((p, idx) => {
    const im = cmPanelImg(p);
    if (!im) return;
    const stem = cmPanelFileStem(p, idx);
    const q = new URLSearchParams(String(im.url || '').split('?')[1] || '');
    entries.push({
      savedPath: String(im.savedPath || ''),
      filename: q.get('filename') || '',
      subfolder: q.get('subfolder') || '',
      type: q.get('type') || 'output',
      saveAs: stem,
      full: im.full || (im.url ? shotImgUrl(im.url, im.savedPath) : '')
    });
  });
  if (!entries.length) {
    toast('还没有已出的连图作品');
    return;
  }
  const s = cfg.save || {};
  const dir = String(s.dir || '').trim() || '~/Pictures/AI绘图';
  const subdir = cmFolderName();
  try {
    const d = await svcPost('/__wb_pack_comic', {
      dir,
      sub: !!s.sub,
      subdir,
      base: comfyRawUrl(),
      items: entries.map(({ savedPath, filename, subfolder, type, saveAs }) => ({ savedPath, filename, subfolder, type, saveAs }))
    });
    const msg = `已按序保存 ${d.count || (d.saved && d.saved.length) || 0} 张成片到 ${d.dir}`;
    cmSetMsg(esc(msg + (d.errors && d.errors.length ? '\n' + d.errors.join('\n') : '')), d.errors && d.errors.length ? 'err' : 'ok');
    toast(msg, 4200);
    return d;
  } catch (e) {
    /* 本地服务未启动时退化为浏览器逐张按序下载 */
    let dl = 0;
    for (const it of entries) {
      if (!it.full) continue;
      const a = document.createElement('a');
      a.href = it.full;
      a.download = it.saveAs + '.png';
      document.body.appendChild(a); a.click(); a.remove();
      dl++;
      await sleep(120);
    }
    if (dl) toast(`已触发按序下载 ${dl} 张成片`);
    else toast(String((e && e.message) || e || '保存失败'));
    return null;
  }
}

function cmExportTxt() {
  const lines = COMIC.panels.map(p => p.prompt.replace(/\s*\n+\s*/g, ' ').trim()).filter(Boolean);
  if (!lines.length) {
    toast('还没有已编译的单行 JSON 提示词');
    return;
  }
  cmDownloadBlob(`剧情连图-${cmStamp()}.txt`, lines.join('\n'), 'text/plain;charset=utf-8');
}

function cmExportMd() {
  if (!COMIC.outline.trim() && !COMIC.chars.length && !COMIC.panels.length) {
    toast('当前没有可导出的内容');
    return;
  }
  const out = ['# 剧情连图分镜', ''];
  if (COMIC.outline.trim()) out.push('## 剧情与阶段规划', '', COMIC.outline.trim(), '');
  if (COMIC.chars.length) {
    out.push('## 角色外观锁定', '');
    COMIC.chars.forEach(c => {
      out.push(`### ${c.name.trim() || '未命名角色'}`, '');
      if (c.perm.trim()) out.push('- **永久外观**：`' + c.perm.trim() + '`');
      if (c.outfit.trim()) out.push('- **原装部件**：`' + c.outfit.trim() + '`');
      out.push('');
    });
  }
  if (COMIC.panels.length) {
    out.push('## 分镜列表', '');
    COMIC.panels.forEach((p, i) => {
      out.push(`### #${i + 1}${p.stage ? ' [' + p.stage + ']' : ''}${p.title ? ' ' + p.title : ''}（${cmWearLabel(p.wear)}）`, '');
      if (p.pose.trim()) out.push('- **体位与互动**：' + p.pose.trim());
      if (p.camera.trim()) out.push('- **机位与构图**：' + p.camera.trim());
      if (p.mood.trim()) out.push('- **情绪与光影**：' + p.mood.trim());
      if (p.fixNote.trim()) out.push('- **物理校对修正**：' + p.fixNote.trim());
      out.push('');
      if (p.prompt.trim()) out.push('```json', p.prompt.trim(), '```', '');
    });
  }
  cmDownloadBlob(`剧情连图-${cmStamp()}.md`, out.join('\n'), 'text/markdown;charset=utf-8');
}

/* ---------------- 事件绑定 ---------------- */
(function bindComicUI() {
  const nm = $('#cmName');
  if (nm) nm.addEventListener('input', e => { COMIC.name = e.target.value; saveComic(); });
  const ol = $('#cmOutline');
  if (ol) ol.addEventListener('input', e => { COMIC.outline = e.target.value; saveComic(); });
  const ct = $('#cmCount');
  if (ct) ct.addEventListener('change', e => {
    COMIC.count = Math.max(1, Math.min(999, Math.round(+e.target.value || 6)));
    e.target.value = COMIC.count;
    saveComic();
  });

  const cmSizePresEl = $('#cmSizePresets');
  if (cmSizePresEl) cmSizePresEl.addEventListener('click', e => {
    const b = e.target.closest('[data-sp]');
    if (!b) return;
    const p = SIZE_PRESETS.find(x => x.key === b.dataset.sp);
    if (p) cmApplySizeRatio(p.rw, p.rh, p.base);
  });

  const cmLoraPickEl = $('#cmCharLoraPick');
  if (cmLoraPickEl) {
    cmLoraPickEl.addEventListener('focus', () => {
      cmCharLoraFiltering = false;
      cmCharLoraHot = 0;
      if (cmLoraPickEl.value) { try { cmLoraPickEl.select(); } catch (e) { } }
      cmRenderCharLoraPicker(true);
    });
    cmLoraPickEl.addEventListener('input', () => {
      cmCharLoraFiltering = true;
      cmCharLoraHot = 0;
      cmRenderCharLoraPicker(true);
    });
    cmLoraPickEl.addEventListener('keydown', e => {
      const q = cmCharLoraFiltering ? cmLoraPickEl.value : '';
      const list = typeof loraCands === 'function' ? loraCands(q) : [];
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        cmCharLoraHot = Math.min(cmCharLoraHot + 1, Math.max(0, list.length - 1));
        cmRenderCharLoraPicker(true);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        cmCharLoraHot = Math.max(cmCharLoraHot - 1, 0);
        cmRenderCharLoraPicker(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cmCharLoraFiltering = false;
        const p = $('#cmCharLoraPop'); if (p) p.classList.remove('on');
        cmSyncCharLoraInput();
        cmLoraPickEl.blur();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (!list.length) return;
        cmSetCharLora(list[Math.min(cmCharLoraHot, list.length - 1)]);
        const p = $('#cmCharLoraPop'); if (p) p.classList.remove('on');
        cmLoraPickEl.blur();
      }
    });
    cmLoraPickEl.addEventListener('blur', () => {
      cmCharLoraFiltering = false;
      const p = $('#cmCharLoraPop');
      if (p) p.classList.remove('on');
      cmSyncCharLoraInput();
    });
  }
  const cmLoraPopEl = $('#cmCharLoraPop');
  if (cmLoraPopEl) {
    cmLoraPopEl.addEventListener('mousedown', e => { if (e.target.closest('[data-pick]')) e.preventDefault(); });
    cmLoraPopEl.addEventListener('click', e => {
      const it = e.target.closest('[data-pick]');
      if (!it) return;
      cmSetCharLora(it.dataset.pick);
      cmLoraPopEl.classList.remove('on');
      if (cmLoraPickEl) cmLoraPickEl.blur();
    });
  }
  document.addEventListener('mousedown', e => {
    if (e.target.closest('#cmCharLoraCombo')) return;
    const p = $('#cmCharLoraPop');
    if (p) p.classList.remove('on');
  });
  ['cmCharLoraWMinus', 'cmCharLoraWPlus'].forEach(id => {
    const b = $('#' + id);
    if (!b) return;
    b.addEventListener('click', () => {
      const cl = cmCharLoraNorm();
      cl.w = loraW0(cl.w + (id === 'cmCharLoraWPlus' ? 0.05 : -0.05));
      if ($('#cmCharLoraW')) $('#cmCharLoraW').value = cl.w;
      saveComic();
    });
  });
  const cmLoraWEl = $('#cmCharLoraW');
  if (cmLoraWEl) {
    cmLoraWEl.addEventListener('input', () => {
      const v = parseFloat(cmLoraWEl.value);
      if (!isFinite(v)) return;
      cmCharLoraNorm().w = loraW0(v);
      saveComic();
    });
    cmLoraWEl.addEventListener('change', () => {
      const cl = cmCharLoraNorm();
      cl.w = loraW0(cmLoraWEl.value);
      cmLoraWEl.value = cl.w;
      saveComic();
    });
  }
  const cmLoraTgEl = $('#cmCharLoraToggle');
  if (cmLoraTgEl) cmLoraTgEl.addEventListener('click', () => {
    const cl = cmCharLoraNorm();
    if (!cl.name) return;
    cl.off = !cl.off;
    saveComic();
    cmRenderCharLora();
  });
  const cmLoraClrEl = $('#cmCharLoraClear');
  if (cmLoraClrEl) cmLoraClrEl.addEventListener('click', () => {
    const cl = cmCharLoraNorm();
    if (!cl.name) return;
    cl.name = '';
    cl.off = false;
    saveComic();
    cmSyncCharLoraInput();
    cmRenderCharLora();
  });
  [['cmRatioW', 'rw'], ['cmRatioH', 'rh'], ['cmRatioBase', 'rbase']].forEach(([id, key]) => {
    const el = $('#' + id);
    if (!el) return;
    el.addEventListener('input', e => {
      const v = parseFloat(e.target.value);
      if (!isFinite(v) || v <= 0) return;
      COMIC[key] = v;
      cmSyncSizeUI();
      saveComic();
    });
    el.addEventListener('change', e => {
      const v = Math.max(1, Math.round(parseFloat(e.target.value) || COMIC[key] || 1));
      COMIC[key] = v;
      e.target.value = v;
      cmSyncSizeUI();
      saveComic();
    });
  });

  const mrSel = $('#cmMaleRule');
  if (mrSel) mrSel.addEventListener('change', e => {
    COMIC.maleRule = CM_MALE_RULES[e.target.value] ? e.target.value : 'avoid_shadow';
    saveComic();
  });

  const bind = (sel, fn) => { const el = $(sel); if (el) el.addEventListener('click', fn); };
  const bindRoute = (sel, key) => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener('change', e => {
      if (!cfg.comic || typeof cfg.comic !== 'object') cfg.comic = {};
      cfg.comic[key] = e.target.value;
      saveCfg();
    });
  };
  bindRoute('#cmApi', 'api');
  bindRoute('#cmEng', 'eng');
  bindRoute('#cmExecApi', 'execApi');
  bindRoute('#cmExecEng', 'execEng');

  const moreBtn = $('#btnCmMore'), moreMenu = $('#cmMenu');
  if (moreBtn && moreMenu) {
    moreBtn.addEventListener('click', e => {
      e.stopPropagation();
      moreMenu.classList.toggle('on');
    });
    moreMenu.addEventListener('click', () => moreMenu.classList.remove('on'));
    document.addEventListener('click', () => moreMenu.classList.remove('on'));
  }

  bind('#btnCmAiOutline', cmAiOutline);
  bind('#btnCmAiChars', cmAiLockChars);
  bind('#btnCmAiStory', cmAiStoryboard);
  bind('#btnCmCharAdd', () => {
    const c = cmAddChar('', '', '');
    const inp = $(`#cmChars .cm-char[data-chid="${c.id}"] input[data-chf="name"]`);
    if (inp) inp.focus();
  });
  bind('#btnCmCharLib', () => openCharPicker(cmAddCharFromLib));
  bind('#btnCmRun', () => cmRunPipeline('both'));
  bind('#btnCmPromptsOnly', () => cmRunPipeline('prompts'));
  bind('#btnCmImgsOnly', () => cmRunPipeline('images'));
  bind('#btnCmAddPanel', () => {
    const p = cmAddPanel();
    const ta = $(`#cmPanels .cm-card[data-pnid="${p.id}"] textarea[data-pnf="pose"]`);
    if (ta) { ta.scrollIntoView({ block: 'nearest' }); ta.focus(); }
  });
  bind('#btnCmAiNext', () => cmAiNextBatch(1));
  bind('#btnCmAiNextBatch', () => cmAiNextBatch(3));
  bind('#btnCmRecs', cmOpenRecords);
  bind('#btnCmNewStory', cmNewStory);
  bind('#btnCmExportImgs', cmExportImages);
  bind('#btnCmRead', () => cmOpenLightbox(''));
  const recList = $('#cmRecList');
  if (recList) {
    recList.addEventListener('click', e => {
      const btn = e.target.closest('[data-rec-act]');
      if (!btn) return;
      const row = btn.closest('[data-recid]');
      if (!row) return;
      const id = row.dataset.recid;
      if (btn.dataset.recAct === 'load') cmLoadRecord(id);
      else if (btn.dataset.recAct === 'del') cmDeleteRecord(id);
    });
  }
  bind('#btnCmExportTxt', cmExportTxt);
  bind('#btnCmExport', cmExportMd);
  bind('#btnCmClearPanels', () => {
    if (!COMIC.panels.length) return;
    if (cmPipeBusy || cmImgDraining) { toast('正在生成中，请先中断'); return; }
    if (!confirm(`清空全部 ${COMIC.panels.length} 张分镜？（剧情大纲与角色锁定会保留）`)) return;
    COMIC.panels = [];
    cmRt.clear();
    saveComic();
    cmRenderPanels();
  });

  const fileInp = $('#cmCharImgFile');
  if (fileInp) {
    fileInp.addEventListener('change', async e => {
      const file = e.target.files && e.target.files[0];
      fileInp.value = '';
      const id = cmRefPickTargetId;
      cmRefPickTargetId = '';
      if (!file || !id) return;
      const c = COMIC.chars.find(x => x.id === id);
      if (!c) return;
      try {
        c.refImg = await cmCompressImg(file);
        saveComic();
        cmRenderChars();
      } catch (err) {
        toast((err && err.message) || '读取图片失败');
      }
    });
  }

  /* 人物列表事件委托 */
  const chBox = $('#cmChars');
  if (chBox) {
    chBox.addEventListener('input', e => {
      const f = e.target.dataset.chf;
      if (!f) return;
      const row = e.target.closest('[data-chid]');
      if (!row) return;
      const c = COMIC.chars.find(x => x.id === row.dataset.chid);
      if (!c) return;
      c[f] = e.target.value;
      saveComic();
    });
    chBox.addEventListener('click', e => {
      const refBtn = e.target.closest('[data-chref]');
      if (refBtn) {
        cmRefPickTargetId = refBtn.dataset.chref;
        if (fileInp) fileInp.click();
        return;
      }
      const refDel = e.target.closest('[data-chrefdel]');
      if (refDel) {
        const c = COMIC.chars.find(x => x.id === refDel.dataset.chrefdel);
        if (c) { c.refImg = ''; saveComic(); cmRenderChars(); }
        return;
      }
      const del = e.target.closest('[data-chdel]');
      if (!del) return;
      COMIC.chars = COMIC.chars.filter(x => x.id !== del.dataset.chdel);
      saveComic();
      cmRenderChars();
    });
  }

  /* 分镜列表事件委托 */
  const pnBox = $('#cmPanels');
  if (pnBox) {
    const onPanelEdit = e => {
      const f = e.target.dataset.pnf;
      if (!f) return;
      const card = e.target.closest('[data-pnid]');
      if (!card) return;
      const p = cmFind(card.dataset.pnid);
      if (!p) return;
      p[f] = f === 'wear' ? cmNormWear(e.target.value) : e.target.value;
      saveComic();
      if (f === 'prompt') {
        const plen = card.querySelector('[data-cm-plen]');
        if (plen) plen.textContent = p.prompt.trim() ? p.prompt.length + ' 字' : '未编译';
        const hasP = !!p.prompt.trim();
        const bi = card.querySelector('[data-cm-act="img"]');
        if (bi && !cmRtOf(p.id).phase) bi.disabled = !hasP;
        const bc = card.querySelector('[data-cm-act="copy"]');
        if (bc) bc.disabled = !hasP;
        cmSyncStat();
      }
    };
    pnBox.addEventListener('input', onPanelEdit);
    pnBox.addEventListener('change', onPanelEdit);
    pnBox.addEventListener('toggle', e => {
      const det = e.target.closest('[data-cm-det]');
      if (!det) return;
      const id = det.dataset.cmDet;
      if (det.open) cmOpenPrompts.add(id); else cmOpenPrompts.delete(id);
    }, true);
    pnBox.addEventListener('click', e => {
      const zoom = e.target.closest('[data-cm-zoom]');
      if (zoom) { cmOpenLightbox(zoom.dataset.cmZoom); return; }
      const prev = e.target.closest('[data-cm-imgprev]');
      if (prev) {
        const p = cmFind(prev.dataset.cmImgprev);
        if (p && p.imgs.length > 1) {
          p.imgAt = (p.imgAt - 1 + p.imgs.length) % p.imgs.length;
          saveComic(); cmPatchCard(p.id);
        }
        return;
      }
      const next = e.target.closest('[data-cm-imgnext]');
      if (next) {
        const p = cmFind(next.dataset.cmImgnext);
        if (p && p.imgs.length > 1) {
          p.imgAt = (p.imgAt + 1) % p.imgs.length;
          saveComic(); cmPatchCard(p.id);
        }
        return;
      }
      const actBtn = e.target.closest('[data-cm-act]');
      if (!actBtn) return;
      const card = actBtn.closest('[data-pnid]');
      if (!card) return;
      const id = card.dataset.pnid;
      const act = actBtn.dataset.cmAct;
      const idx = cmIdxOf(id);
      const p = COMIC.panels[idx];
      if (!p) return;

      if (act === 'up' && idx > 0) {
        const [item] = COMIC.panels.splice(idx, 1);
        COMIC.panels.splice(idx - 1, 0, item);
        saveComic(); cmRenderPanels(); return;
      }
      if (act === 'down' && idx < COMIC.panels.length - 1) {
        const [item] = COMIC.panels.splice(idx, 1);
        COMIC.panels.splice(idx + 1, 0, item);
        saveComic(); cmRenderPanels(); return;
      }
      if (act === 'ins') {
        const np = cmAddPanel({ stage: p.stage, wear: p.wear }, id);
        const ta = $(`#cmPanels .cm-card[data-pnid="${np.id}"] textarea[data-pnf="pose"]`);
        if (ta) ta.focus();
        return;
      }
      if (act === 'del') {
        if (cmPipeBusy || cmImgDraining) { toast('正在生成中，请先中断'); return; }
        COMIC.panels.splice(idx, 1);
        cmRt.delete(id);
        saveComic(); cmRenderPanels(); return;
      }
      if (act === 'copy') {
        e.preventDefault(); e.stopPropagation();
        if (p.prompt.trim()) copyText(p.prompt.trim());
        return;
      }
      if (act === 'aireq') { cmAiOnePanel(id); return; }
      if (act === 'prompt' || act === 'img' || act === 'both') { cmRunOnePanel(id, act); return; }
    });
  }

  window.addEventListener('beforeunload', () => saveComic.flush());
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveComic.flush(); });
})();
