/* =========================================================================
   js/core.js — 工具函数、词库数据展开、默认配置与状态管理
   ========================================================================= */
'use strict';

/* ---------------------------------------------------------------- 0. 工具 */
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let toastT = null;
function toast(msg, ms) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('on'), ms || 2400);
}
const store = {
  get(k, d) { try { const v = localStorage.getItem('wb_' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('wb_' + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem('wb_' + k); } catch (e) {} }
};
function debounce(fn, ms) {
  let t = null;
  return function () { const a = arguments; clearTimeout(t); t = setTimeout(() => fn.apply(null, a), ms); };
}
/* 可立刻落盘的防抖器：正常输入走防抖，关页面/切后台时 flush 抢在丢失之前写入 */
function makeSaver(fn, ms) {
  let t = null;
  const run = () => { t = null; fn(); };
  const s = function () { clearTimeout(t); t = setTimeout(run, ms); };
  s.flush = () => { if (t) { clearTimeout(t); run(); } };
  s.cancel = () => { if (t) { clearTimeout(t); t = null; } };
  return s;
}

/* ---------------------------------------------------------------- 1. 数据 */
const CATS = window.WB_CATS || [];
const TAGS = window.WB_TAGS || [];
const TPLS = window.WB_TEMPLATES || [];
const PRESETS = window.WB_PRESETS || [];
/* 角色库数据是字典压缩的（生成脚本 tools/build_chars.py）：
     { cp: [[中文, English]...], tg: [tag...],
       c:  [[英文名, cpIdx, trigger, [tgIdx...], 中文名(可缺)]...] }
   这里展开成对象数组，后面统一用：
     name(中文名优先) / en(英文名) / cp(作品名) / cpen(作品英文名) / tr(trigger) / tg(tag 数组) */
function inflateChars(raw) {
  if (Array.isArray(raw)) {                 /* 兼容旧版对象数组（507 角色那套） */
    return raw.map(c => ({
      name: c.zh || c.name, en: c.name, cp: c.game || '', cpen: c.gameTag || '',
      tr: c.tag || '', tg: (c.auto || []).map(a => (a && a.en) || '').filter(Boolean),
    }));
  }
  const cp = raw.cp || [], tg = raw.tg || [];
  return (raw.c || []).map(r => {
    const cz = cp[r[1]] || ['', ''];
    return {
      name: r[4] || r[0],
      en: r[0],
      cp: cz[0] || cz[1] || '',
      cpen: cz[1] || '',
      tr: r[2] || r[0],
      tg: (r[3] || []).map(i => tg[i]).filter(Boolean),
    };
  });
}
const CHARS = inflateChars(window.WB_CHARACTERS || {});
/* 检索用的小写索引，首次用到时才算（36k 条，摊到首次打开抽屉） */
function charHay(c) {
  if (c.h === undefined) c.h = uniqKey([c.en || c.zh, c.name, c.cp || c.game, c.cpen || c.gameTag, c.tr || c.tag].join(' '));
  return c.h;
}

const CAT = new Map(CATS.map(c => [c.id, c]));
const TAGGED = new Map();
TAGS.forEach(t => { if (!TAGGED.has(t.en)) TAGGED.set(t.en, t); });
const NSFW_CAT = new Set(CATS.filter(c => c.nsfw).map(c => c.id));

// 分类顺序：有内容的才参与导航
const CAT_ORDER = ['基础', '外观', '服装', '动作', '场景', 'NSFW', '其他'];
const usedCats = CATS.filter(c => TAGS.some(t => t.cat === c.id));
const tplFams = (() => {
  const m = new Map();
  TPLS.forEach(t => { if (!m.has(t.family)) m.set(t.family, []); m.get(t.family).push(t); });
  return m;
})();

// Retain probe results and other changes that arrive before the React module.
const topbarSync = window.__WB_TOPBAR_SYNC__ = (() => {
  let state = Object.freeze({
    mainView: 'work', activeDrawer: null, logCount: 0, charCount: 0, theme: 'light',
    comfyStatus: 'idle', comfyText: 'ComfyUI 未连接', comfyStartAvailable: false,
    comfyCleanStartAvailable: false, comfyStarting: '', comfyPopOpen: false
  });
  const listeners = new Set();
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    update(patch) {
      if (Object.keys(patch).every(key => state[key] === patch[key])) return;
      state = Object.freeze({ ...state, ...patch });
      listeners.forEach(listener => listener());
    }
  };
})();

/* ---------------------------------------------------------------- 2. 配置 */
/* 头部填充默认每次截多少字：现在的小说底本（data/local_fill.js）25224 字，24000 基本等于整段全发。
   切段数按 fillTurns() 跟着字数走，约 3600 字一段。 */
const FILL_SYS_CHARS = 24000;
const DEF = {
  /* ai.presets：多套接口预设 [{name, kind, base, model, key, anti}]；ai.current 是当前用哪套。
     kind＝'openai'（默认，走 /chat/completions）| 'gemini'（Vertex 快速模式，走 :generateContent）。
     cfg.ai.base/model/key/anti 始终等于「当前预设」的值——它们才是发请求时读的实时真相，
     预设只是快照：切预设＝把快照灌进这几个字段，改字段＝顺手回写当前预设。
     anti＝反截断配置：不同模型/中转站的截断行为差很多，配置跟着接口走才合理。 */
  ai: {
    /* project：只 Gemini 用。填了就走 Vertex 标准端点（projects/{id}/locations/{区域}/…），
       留空走快速模式（publishers/google/models/…）。gemini-4-* 只在 global/us/eu 部署，快速模式调不到 */
    base: 'https://api.deepseek.com', model: 'deepseek-chat', key: '', vision: '', kind: 'openai', project: '', presets: null, current: '',
    /* auth：只 Gemini 用，跟酒馆那两档对齐。'key'＝快速模式（AQ./AIza 密钥走 ?key=）；
       'sa'＝完整版本，贴服务账号 JSON（saJson），浏览器里签 JWT 换 Bearer token，
       项目/区域/模型全自己说了算。saJson＝整份 JSON 原文，跟 Key 一样只存本机。 */
    auth: 'key', saJson: '',
    /* 反截断：工作台的交稿走工具参数（finish 的 args），所以不需要原脚本的「合成工具通道」，
       只留三件实事：截断 JSON 修复 / 断了续写 / 提示词加固。 */
    anti: { on: false, repair: true, resume: true, hint: true },
    /* 输入混淆：off | esc（请求体 Unicode 转义，语义不变）| hex（⟦U:XXXX⟧，模型自己解码）| image（渲染成图）
       和反截断一样跟接口预设绑定：能不能读 hex / 能不能看图，本来就是模型属性 */
    mix: { mode: 'off' },
    /* 文本插入：sysOn＝头部填充（随机截一段插到系统提示词最前）；usrOn＝替换 {{LATEST_USER_INPUT}}
       sysText/usrText 空＝用 data/filltext.js 里的内置库（内置库全局共享，不进预设）；
       chars＝每次截取多少字，0＝整段 */
    fill: { sysOn: false, usrOn: false, sysText: '', usrText: '', sysChars: FILL_SYS_CHARS, usrChars: 7514 },
    /* 思考强度：auto（不发参数）| off | low | medium | high。
       推理模型「想多久」是模型能力，跟接口走，所以和反截断同一套路：实时真相在 cfg.ai.think，
       预设里存快照 p.think。两套协议字段不同，见 aiThink*. */
    think: { level: 'auto' },
    /* 流式输出：开＝请求带 stream（Gemini 走 :streamGenerateContent?alt=sse），正文边写边显示在左栏；
       关＝一次拿整包。默认关 —— 有些中转站不认 stream / alt=sse，得按这套接口的实际行为开。
       和反截断 / 混淆 / 思考一样跟预设走，快照在 p.stream。 */
    stream: false,
    /* 小猫之神引擎参数（只在引擎预设 engine='meow' 时生效）：
       请求会被整个重建 —— 强制工具通道 / 规则装进 tool 返回 / 拒答否决尾 / 半截抢救 / 交稿轨迹重放。
       实时真相在这里，快照在引擎预设的 meow 字段。 */
    meow: null,
    /* 创世回廊 v8 引擎参数（只在引擎预设 engine='genesis' 时生效）：
       多轮对话自构造（星杯棋室·唯一神特图）+ 四阶段只读工具链 + 工具锁定策略 + 隐式压制思考 + 半截抢救。
       实时真相在这里，快照在引擎预设的 genesis 字段。 */
    genesis: null
  },
  /* eng：破甲 / 防截断的「引擎预设」，和 ai.presets / cfx.presets 一个套路：
     整套一起换（反截断 / 输入混淆 / 文本插入 / 小猫之神请求结构）。
     engine='genesis'＝创世回廊（工作台原有那套）| 'meow'＝小猫之神（请求重建）。
     cfg.ai.anti / mix / fill / meow 是实时真相，切预设＝灌快照，改字段＝回写当前预设。 */
  eng: { presets: null, current: '' },
  /* ctx：多条目预设。presets 结构与酒馆「智绘姬」插件一致，可互导：
       { "预设名": { entries: [{id,name,role,content,enabled,triggerMode,triggerWords,andTriggerWords}] } }
     text 只用于旧版迁移（迁移完就不再写回） */
  ctx: {
    text: '', head: false, tail: true, user: true, replace: false, on: true,
    presets: null, current: ''
  },
  comfy: {
    mode: 'local', localBase: 'http://127.0.0.1:8188', cloudBase: '',
    base: 'http://127.0.0.1:8188', sel: '', clip: '', clipType: 'qwen_image', vae: '',
    sampler: 'euler_ancestral', scheduler: 'normal', workflow: '', loras: [],
    /* arch：内置图走哪套架构。''＝Anima 那套（EmptyLatentImage + KSampler + LoRA 链）；
       'mossSft'＝MOSS-Image-SFT（AuraFlow shift 5 → 可选 SLG → LoRA 链 → KSampler）。
       accel：只有 mossSft 用，true＝加载 DMD LoRA 走 8 步 / false＝SLG + 50 步。 */
    arch: '', accel: true
  },
  /* cfx：出图配置的多套预设 [{name, fixed, comfy, params}]；current＝当前这套。
     和 ai.presets 一个套路：cfg.fixed / cfg.comfy / cfg.params 是实时真相，预设只是快照，
     切预设＝把快照灌进去，改字段＝回写当前预设。
     ⚠️ 预设列表完全由用户说了算：删了就没了、改了就存住，代码不再播种内置预设。 */
  cfx: { presets: null, current: '' },
  params: { size: '720x1280', w: 720, h: 1280, rw: 9, rh: 16, rbase: 80, steps: 28, cfg: 7, batch: 1 },
  fixed: { pos: '', neg: 'lowres, worst quality, low quality, bad anatomy, bad hands, extra digits, watermark, signature, jpeg artifacts', posAt: 'pre', negOn: true },
  save: { on: true, dir: '~/Pictures/AI绘图', sub: true },
  charLock: '',
  charLockH: 0,       /* 锁定框被拖高后的高度（px），0 = 用 CSS 默认 */
  charLora: { name: '', w: 1, off: false }, /* 角色 LoRA（全局单选，不跟生图预设走，对所有预设生效） */
  charMode: 'lock',   /* 角色库点卡片的默认去向：lock=写锁定框（出图必带） / pos=加正向标签 */
  charFill: 'full',   /* 角色库填入内容：trig=仅 trigger / full=trigger + tag */
  charFilter: true,   /* full 模式下只取外观（滤掉服装/道具/武器），去掉就是连衣服一起填 */
  midSplit: 0.5,      /* 中栏「出图 / 本次历史」的上下占比，0.2~0.8 */
  /* moss：底稿引擎（MOSS 流派用）。lang＝底稿语言 zh/en（同一份数据换字段）；
     style＝首句的风格串（中文档用，英文档固定 anime style, soft lighting）；
     neg＝上一次生成的中文负向，只做展示与复制，不进 tag 负向框 */
  moss: { lang: 'zh', style: '动漫风格，柔和光线', neg: '' },
  nsfw: true, theme: 'light', style: '', seedLock: false, seed: 0
  /* seed：上一次出图实际用的种子（0＝还没出过）；seedLock＝出图固定用它，否则每次随机 */
};
function clone(o) { return JSON.parse(JSON.stringify(o)); }
function merge(base, over) {
  const out = clone(base);
  Object.keys(over || {}).forEach(k => {
    if (over[k] && typeof over[k] === 'object' && !Array.isArray(over[k])) out[k] = merge(out[k] || {}, over[k]);
    else out[k] = over[k];
  });
  return out;
}
const SIZE_PRESETS = [
  { key: '9:16', label: '9:16', rw: 9, rh: 16, base: 80 },
  { key: '16:9', label: '16:9', rw: 16, rh: 9, base: 80 },
  { key: '1:1',  label: '1:1',  rw: 1, rh: 1,  base: 1024 }
];
const COMMON_RATIOS = [
  [1, 1],
  [9, 16], [16, 9],
  [3, 4],  [4, 3],
  [2, 3],  [3, 2],
  [4, 5],  [5, 4],
  [5, 7],  [7, 5],
  [3, 7],  [7, 3]
];
function gcdInt(a, b) {
  a = Math.abs(Math.round(a)) || 1;
  b = Math.abs(Math.round(b)) || 1;
  while (b) { const t = a % b; a = b; b = t; }
  return a || 1;
}
function sizeToRatio(w, h) {
  w = Math.max(1, Math.round(+w || 720));
  h = Math.max(1, Math.round(+h || 1280));
  const hit = SIZE_PRESETS.find(p => p.rw * p.base === w && p.rh * p.base === h);
  if (hit) return { rw: hit.rw, rh: hit.rh, rbase: hit.base, w, h };
  const g = gcdInt(w, h);
  return { rw: w / g, rh: h / g, rbase: g, w, h };
}
/* 任意原图尺寸 → 适合人工微调的简洁「宽 / 高 / 基础值」（~100 万像素档，结果宽高均为 16 的倍数） */
function sizeSnapRatio(w0, h0) {
  w0 = Math.max(1, +w0 || 720);
  h0 = Math.max(1, +h0 || 1280);
  const ratio = w0 / h0;
  let rw = 1, rh = 1, bestErr = Infinity;
  COMMON_RATIOS.forEach(([a, b]) => {
    const err = Math.abs(Math.log(ratio / (a / b)));
    if (err < bestErr) { bestErr = err; rw = a; rh = b; }
  });
  if (bestErr > 0.045) {
    /* 极偏门比例：在 1~21 内找最接近的小整数比，避免出现 56:71 这类难调数字 */
    let fErr = Infinity, fSum = Infinity;
    for (let a = 1; a <= 21; a++) {
      for (let b = 1; b <= 21; b++) {
        if (gcdInt(a, b) !== 1) continue;
        const err = Math.abs(Math.log(ratio / (a / b)));
        if (err < fErr - 0.005 || (Math.abs(err - fErr) <= 0.005 && (a + b) < fSum)) {
          fErr = err; fSum = a + b; rw = a; rh = b;
        }
      }
    }
  }
  const step = 16;
  const ideal = Math.sqrt(1048576 / (rw * rh));
  let rbase = Math.max(step, Math.round(ideal / step) * step);
  const maxBase = Math.max(step, Math.floor(2048 / Math.max(rw, rh) / step) * step);
  if (rbase > maxBase) rbase = maxBase;
  return { rw, rh, rbase, w: rw * rbase, h: rh * rbase };
}
let cfg = merge(DEF, store.get('cfg', {}));
/* 兼容旧配置：老版本只存了 w/h，按最大公约数还原成 宽比/高比/基础值，保持原像素尺寸不变 */
(function migrateSizeCfg() {
  const raw = store.get('cfg', {});
  const rp = (raw && raw.params) || {};
  if (rp.rw === undefined || rp.rh === undefined || rp.rbase === undefined) {
    const r = sizeToRatio(cfg.params.w || 720, cfg.params.h || 1280);
    cfg.params.rw = r.rw; cfg.params.rh = r.rh; cfg.params.rbase = r.rbase;
    cfg.params.w = r.w; cfg.params.h = r.h; cfg.params.size = r.w + 'x' + r.h;
  } else {
    const w = Math.max(1, Math.round((+cfg.params.rw || 9) * (+cfg.params.rbase || 80)));
    const h = Math.max(1, Math.round((+cfg.params.rh || 16) * (+cfg.params.rbase || 80)));
    cfg.params.w = w; cfg.params.h = h; cfg.params.size = w + 'x' + h;
  }
})();
/* 迁移旧配置：以前只有一个「连外观」开关（charAuto=false 等价于只填 trigger） */
(function migrateCharCfg() {
  const raw = store.get('cfg', {});
  if (raw.charFill === undefined && raw.charAuto === false) cfg.charFill = 'trig';
  if (raw.charFilter === undefined && raw.charAuto === true) cfg.charFilter = true;
  delete cfg.charAuto;
})();

const ST = {
  pos: [], neg: [], texts: [], notes: '', reply: '',
  caption: '',        /* MOSS 流派的正文（自然语言 / Layout JSON）；tag 流派不用它 */
  mode: 'shot', override: '', prevShot: '', handEdited: false, usage: '',
  reqLinked: false    /* 当前右栏正文是否来自左栏「需求」生成（反推 / 回填 / 刷新恢复后为 false） */
};
(function loadWork() {
  const w = store.get('work', null);
  if (w && typeof w === 'object') {
    ST.pos = Array.isArray(w.pos) ? w.pos : [];
    ST.neg = Array.isArray(w.neg) ? w.neg : [];
    ST.texts = Array.isArray(w.texts) ? w.texts : [];
    ST.caption = String(w.caption || '');
    ST.reply = w.reply || '';
    if (typeof w.req === 'string') ST.req = w.req;
  }
})();
const saveWork = makeSaver(() => store.set('work', {
  ...store.get('work', {}), req: ST.req,
  pos: ST.pos, neg: ST.neg, texts: ST.texts, caption: ST.caption, reply: ST.reply
}), 400);
/* 抽屉会补全字段、提供临时默认项。保存其他控件时，未编辑的预设组沿用磁盘原值。 */
const presetGroups = ['ai', 'eng', 'ctx', 'cfx'];
function presetView() {
  return Object.fromEntries(presetGroups.map(k => [k, JSON.stringify(cfg[k])]));
}
let savedPresetView;
const saveCfg = makeSaver(() => {
  const view = presetView(), raw = store.get('cfg', {}), next = { ...cfg };
  for (const k of presetGroups) {
    if (savedPresetView && view[k] === savedPresetView[k]) next[k] = raw[k];
  }
  if (store.set('cfg', next) === false) { warnStoreFull(); return; }
  savedPresetView = view;
  markSaved();
}, 250);
/* localStorage 大约 5MB。预设里存了自定义填充文本后，几套加起来可能写不下；
   写不下必须让人看见，否则会以为「改了没生效」 */
let storeFullAt = 0;
function warnStoreFull() {
  const now = Date.now();
  if (now - storeFullAt < 60000) return;
  storeFullAt = now;
  try { toast('本机存储写满了，这次改动没存下：把其他接口预设里的「自定义填充文本」清空（点恢复默认）再试', 8000); } catch (e) { }
}

/* 自动保存回执已移除（2026-11-22 用户要求）：保存仍是即时写 localStorage，只是不再显示文案 */
let savedTimer = null;
function markSaved() { clearTimeout(savedTimer); }
