/* =========================================================================
   js/comic.js — 连续漫画剧情工作区（大纲 / 人物 / 分镜 / AI 帮写 / 逐格写词即时出图流水线）
   ========================================================================= */
'use strict';

const CM_MAX_IMGS = 8;

function cmUid(pre) {
  return (pre || 'c') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function cmNormChar(c) {
  const o = (c && typeof c === 'object') ? c : {};
  return {
    id: String(o.id || cmUid('ch')),
    name: String(o.name || ''),
    desc: String(o.desc || '')
  };
}

function cmNormPanel(p) {
  const o = (p && typeof p === 'object') ? p : {};
  const imgs = Array.isArray(o.imgs)
    ? o.imgs.filter(x => x && (x.full || x.url)).slice(-CM_MAX_IMGS)
    : [];
  let imgAt = Number.isInteger(o.imgAt) ? o.imgAt : (imgs.length ? imgs.length - 1 : 0);
  if (imgAt < 0 || imgAt >= imgs.length) imgAt = Math.max(0, imgs.length - 1);
  return {
    id: String(o.id || cmUid('pn')),
    title: String(o.title || ''),
    req: String(o.req || ''),
    note: String(o.note || ''),
    prompt: String(o.prompt || ''),
    neg: String(o.neg || ''),
    imgs,
    imgAt
  };
}

function cmLoadStore() {
  const raw = store.get('comic', null);
  const o = (raw && typeof raw === 'object') ? raw : {};
  const count = Math.max(1, Math.min(30, Math.round(+o.count || 6)));
  return {
    outline: String(o.outline || ''),
    style: String(o.style || ''),
    count,
    chars: Array.isArray(o.chars) ? o.chars.map(cmNormChar) : [],
    panels: Array.isArray(o.panels) ? o.panels.map(cmNormPanel) : []
  };
}

const COMIC = cmLoadStore();
const saveComic = makeSaver(() => store.set('comic', COMIC), 300);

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
  return `第 ${n} 格${p.title ? ' · ' + p.title : ''}`;
}

function cmCharLines() {
  return COMIC.chars
    .filter(c => c.name.trim() || c.desc.trim())
    .map(c => (c.name.trim() ? c.name.trim() + '：' : '') + c.desc.trim());
}

/* ---------------- 状态与消息 ---------------- */
let cmPipeBusy = false;
let cmHelperBusy = false;
let cmAbort = false;
let cmPipeState = { promptText: '', imgText: '', lastErr: '' };
let cmWakeImg = null;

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
  if (cmPipeState.promptText) bits.push('写词：' + cmPipeState.promptText);
  if (cmPipeState.imgText) bits.push('出图：' + cmPipeState.imgText);
  if (bits.length) cmSetMsg(esc(bits.join(' ｜ ')), 'info');
}

function cmSyncRunBtn() {
  const btn = $('#btnCmRun');
  if (!btn) return;
  if (cmPipeBusy) {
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
  if (bi) bi.disabled = cmPipeBusy || cmHelperBusy;
}

function cmSyncStat() {
  const total = COMIC.panels.length;
  const hasP = COMIC.panels.filter(p => p.prompt.trim()).length;
  const hasI = COMIC.panels.filter(p => p.imgs.length > 0).length;
  const st = $('#cmStat');
  if (st) st.textContent = total ? `共 ${total} 格 · 已写词 ${hasP} · 已出图 ${hasI}` : '还没有分镜';
  const cn = $('#cmCharN');
  if (cn) cn.textContent = COMIC.chars.length ? `${COMIC.chars.length} 人` : '';
  const rd = $('#btnCmRead');
  if (rd) rd.disabled = hasI === 0;
}

/* ---------------- 渲染：左栏表单与人物 ---------------- */
function cmSyncLeftForm() {
  const ol = $('#cmOutline');
  if (ol && document.activeElement !== ol) ol.value = COMIC.outline;
  const st = $('#cmStyle');
  if (st && document.activeElement !== st) st.value = COMIC.style;
  const ct = $('#cmCount');
  if (ct && document.activeElement !== ct) ct.value = COMIC.count;
}

function cmRenderChars() {
  const box = $('#cmChars');
  if (!box) return;
  if (!COMIC.chars.length) {
    box.innerHTML = '<div class="cm-empty">可手写添加人物、从「角色库」挑选，或点「AI 帮写」</div>';
    cmSyncStat();
    return;
  }
  box.innerHTML = COMIC.chars.map(c => `
    <div class="cm-char" data-chid="${esc(c.id)}">
      <div class="cm-char-top">
        <input type="text" data-chf="name" value="${esc(c.name)}" placeholder="人物名（如：女主 / 能代）">
        <button class="btn mini" data-chdel="${esc(c.id)}" title="删除人物">×</button>
      </div>
      <textarea rows="2" data-chf="desc" placeholder="外观 / 发型 / 瞳色 / 服装 / 角色标签（如 trigger + 外观词）">${esc(c.desc)}</textarea>
    </div>
  `).join('');
  cmSyncStat();
}

/* ---------------- 渲染：右栏分镜卡片 ---------------- */
function cmBadgeOf(p) {
  const r = cmRtOf(p.id);
  if (r.phase === 'req') return { cls: 'run', card: 'st-prompt', html: '<span class="spin"></span> ' + esc(r.status || '写分镜中…') };
  if (r.phase === 'prompt') return { cls: 'run', card: 'st-prompt', html: '<span class="spin"></span> ' + esc(r.status || '写提示词中…') };
  if (r.phase === 'img') return { cls: 'img', card: 'st-img', html: '<span class="spin"></span> ' + esc(r.status || '出图中…') };
  if (r.phase === 'queued') return { cls: 'img', card: 'st-img', html: '排队出图' };
  if (r.err) return { cls: 'err', card: 'st-err', html: '失败' };
  if (p.imgs.length) return { cls: 'done', card: 'st-done', html: '已完成' };
  if (p.prompt.trim()) return { cls: '', card: '', html: '待出图' };
  return { cls: '', card: '', html: '待写词' };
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
  return `
    <article class="cm-card ${b.card}" data-pnid="${esc(p.id)}">
      <div class="cm-card-head">
        <span class="cm-idx">#${i + 1}</span>
        <input type="text" class="cm-title" data-pnf="title" value="${esc(p.title)}" placeholder="标题（选填）">
        <span class="cm-badge ${b.cls}" data-cm-badge>${b.html}</span>
        <span class="sp"></span>
        <div class="cm-ops">
          <button class="btn mini" data-cm-act="up" title="上移" ${i === 0 ? 'disabled' : ''}>▲</button>
          <button class="btn mini" data-cm-act="down" title="下移" ${i === COMIC.panels.length - 1 ? 'disabled' : ''}>▼</button>
          <button class="btn mini" data-cm-act="del" title="删除">×</button>
        </div>
      </div>
      <div class="cm-card-body">
        <div class="cm-card-edit">
          <textarea class="cm-req" data-pnf="req" rows="4" placeholder="这一张的分镜需求：场景、镜头、人物动作与表情、与上一张的承接">${esc(p.req)}</textarea>
          <div class="cm-card-acts">
            <button class="btn mini" data-cm-act="aireq" ${busy ? 'disabled' : ''}>AI 帮写</button>
            <button class="btn mini" data-cm-act="prompt" ${busy ? 'disabled' : ''}>写词</button>
            <button class="btn mini" data-cm-act="img" ${busy || !hasP ? 'disabled' : ''}>生图</button>
          </div>
          <div class="msg err cm-err ${r.err ? '' : 'hidden'}" data-cm-err>${esc(r.err)}</div>
          <details class="cm-prompt-det" data-cm-det="${esc(p.id)}" ${isOpen ? 'open' : ''}>
            <summary>
              <b>最终提示词</b>
              <span data-cm-plen>${hasP ? p.prompt.length + ' 字' : '未生成'}</span>
              <span class="sp"></span>
              <button type="button" class="btn-link" data-cm-act="copy" ${hasP ? '' : 'disabled'}>复制</button>
            </summary>
            <textarea class="cm-prompt" data-pnf="prompt" rows="4" spellcheck="false" placeholder="由 AI 按分镜需求生成（可手改后再点「生图」）">${esc(p.prompt)}</textarea>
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
    box.innerHTML = '<div class="cm-empty" style="padding:48px 16px">还没有分镜：可在左侧写大纲后点「AI 生成分镜」，或点上方「＋ 手动加一格」开始手写</div>';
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

  const errEl = el.querySelector('[data-cm-err]');
  if (errEl) {
    errEl.textContent = r.err || '';
    errEl.classList.toggle('hidden', !r.err);
  }

  const syncInp = (sel, val) => {
    const inp = el.querySelector(sel);
    if (inp && document.activeElement !== inp && inp.value !== val) inp.value = val;
  };
  syncInp('[data-pnf="title"]', p.title);
  syncInp('[data-pnf="req"]', p.req);
  syncInp('[data-pnf="note"]', p.note);
  syncInp('[data-pnf="prompt"]', p.prompt);

  const plen = el.querySelector('[data-cm-plen]');
  if (plen) plen.textContent = hasP ? p.prompt.length + ' 字' : '未生成';

  const setDis = (act, dis) => {
    const bt = el.querySelector(`[data-cm-act="${act}"]`);
    if (bt) bt.disabled = !!dis;
  };
  setDis('aireq', busy);
  setDis('prompt', busy);
  setDis('img', busy || !hasP);
  setDis('both', busy);
  setDis('copy', !hasP);

  const shot = el.querySelector('[data-cm-shot]');
  if (shot) shot.innerHTML = cmShotHtml(p);
  cmSyncStat();
}

function cmOverrideOf() {
  const cm = (cfg && cfg.comic && typeof cfg.comic === 'object') ? cfg.comic : {};
  const ov = {};
  let any = false;
  const ap = cm.api ? aiPresetList().find(p => p && p.name === cm.api) : null;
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
  const ep = cm.eng ? engPresetList().find(p => p && p.name === cm.eng) : null;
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
  if (!api || !eng) return;
  if (!cfg.comic || typeof cfg.comic !== 'object') cfg.comic = {};
  const cm = cfg.comic;
  const ap = aiPresetList(), ep = engPresetList();
  if (cm.api && !ap.some(p => p && p.name === cm.api)) cm.api = '';
  if (cm.eng && !ep.some(p => p && p.name === cm.eng)) cm.eng = '';
  const aCur = aiPresetCur(), eCur = engPresetCur();
  api.innerHTML = `<option value="">跟工作台 · ${esc(aCur ? aCur.name : '默认')}</option>`
    + ap.map(p => `<option value="${esc(p.name)}">${esc(p.name)}${p.model ? ' · ' + esc(p.model) : ''}</option>`).join('');
  eng.innerHTML = `<option value="">跟工作台 · ${esc(eCur ? eCur.name : engCurName())}</option>`
    + ep.map(p => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('');
  api.value = cm.api || '';
  eng.value = cm.eng || '';
}

function comicOnOpen() {
  cmSyncLeftForm();
  cmRenderChars();
  cmRenderPanels();
  cmRenderAiOpts();
  cmSyncRunBtn();
}

/* ---------------- 人物与分镜基础编辑 ---------------- */
function cmAddChar(name, desc) {
  const c = cmNormChar({ name: name || '', desc: desc || '' });
  COMIC.chars.push(c);
  saveComic();
  cmRenderChars();
  return c;
}

function cmAddCharFromLib(c) {
  if (!c) return;
  const desc = charInsertList(c).join(', ');
  const hit = COMIC.chars.find(x => x.name.trim() === c.name.trim());
  if (hit) {
    hit.desc = desc;
    toast(`已更新人物：${c.name}`);
  } else {
    COMIC.chars.push(cmNormChar({ name: c.name, desc }));
    toast(`已添加人物：${c.name}`);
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

/* ---------------- AI 工具通用封装（全链路走破甲 / 上下文 / 反截断路线） ---------------- */
function cmCtxExtra(extra) {
  return [COMIC.outline, COMIC.style, cmCharLines().join('\n'), extra || ''].filter(Boolean).join('\n');
}

/* 识别模型塞进 finish 字段里的拒答正文，避免把用户原稿冲成「无法生成该内容。」或把拒答当成功 */
function cmLooksRefusal(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  return /^(?:我无法|无法生成|抱歉[，,]?\s*我无法|对不起[，,]?\s*我无法|不能创作|I\s*(?:cannot|can't|am unable to)\b)/i.test(s);
}

/* 过滤质量词（MOSS 生图禁质量词）：保留画风/材质/场景/光线，剔除 masterpiece / best quality / 8k 等 */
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

/* 与 buildSystem() 完全同构：叙事人格 + 上下文配置 system 条目（含创世回廊标签 / 自定义破甲）
   + 本步任务规则 + 反截断加固 + 头部填充（system 位）+ {{LATEST_USER_INPUT}} 替换 */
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

/* 与 buildUserText() 同构：附加上下文配置 user 前缀并执行 {{LATEST_USER_INPUT}} 替换 */
function cmHelperUser(lines, extra) {
  const g = ctxGroup(cmCtxExtra(extra));
  const pre = (cfg.ctx.on && cfg.ctx.user && g.usr) ? `【参考上下文】\n${g.usr}\n\n` : '';
  const body = Array.isArray(lines) ? lines.filter(Boolean).join('\n\n') : String(lines || '');
  return ctxFillMarkers(pre + body);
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

async function cmCallAiJob(userText, rawLabel, opt, onTick) {
  if (aiBusy) throw new Error('AI 接口正忙，请等当前请求完成或先中断');
  aiBusy = true;
  aiJob = { kill: false, ctl: null, tries: 0 };
  aiAct = { what: '等模型回话', why: '', round: 1, roundMax: 8 };
  aiLiveReset();
  aiDeadline = Date.now() + AI_TIMEOUT_MS;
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
  revOv = cmOverrideOf();
  try {
    /* 若传入了 sysBuilder，必须在 revOv 生效后再构建 system（头部填充 / ANTI_HINT 读的是当前破甲引擎） */
    const runOpt = Object.assign({}, opt || {});
    if (typeof runOpt.sysBuilder === 'function') {
      runOpt.sys = runOpt.sysBuilder();
      delete runOpt.sysBuilder;
    }
    const finalUser = typeof userText === 'function' ? userText() : userText;
    return await chatWithTools([{ role: 'user', content: finalUser }], rawLabel, runOpt);
  } finally {
    revOv = prevOv;
    aiBusy = false;
    clearInterval(timer);
    aiLiveReset();
    aiPaint = null;
    aiJob = null;
  }
}

async function cmRunHelperBtn(btn, label, runFn) {
  if (cmHelperBusy || cmPipeBusy || aiBusy) {
    if (aiBusy && aiJob) { aiStopNow(); return; }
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

/* ---------------- AI 帮写：大纲 / 人物 / 拆分镜 / 续写一格 / 单格需求 ---------------- */
async function cmAiOutline() {
  const rawSeed = COMIC.outline.trim();
  const seed = cmLooksRefusal(rawSeed) ? '' : rawSeed;
  const rawStyle = COMIC.style.trim();
  const curStyle = (/^(?:N\/A|none|null)$/i.test(rawStyle) || cmLooksRefusal(rawStyle)) ? '' : rawStyle;
  const chars = cmCharLines();
  if (!seed && !chars.length) {
    toast('先在剧情大纲里写一句想法，或先添加人物');
    const el = $('#cmOutline'); if (el) el.focus();
    return;
  }
  const tool = {
    type: 'function',
    function: {
      name: 'finish',
      description: '提交连续漫画的完整剧情大纲与统一画风设定',
      parameters: {
        type: 'object',
        properties: {
          outline: { type: 'string', description: '专用于 AI 绘画生图的中文连续画面大纲：每一段对应一帧可视化静态画面节点（写清场景、人物姿态、衣着状态与表情变化），不写心理独白、大段对话或不可入画的抽象叙述' },
          style: { type: 'string', description: '一句简短英文统一画风、主光线与固定场景设定（如 anime cel shading, warm afternoon sunlight, antique study room；严禁质量词如 masterpiece / best quality / highres / 8k / score_9 / ultra detailed 和画师名）' },
          characters: {
            type: 'array',
            description: '如果用户尚未填写人物，顺带列出主要出场人物及纯视觉外观设定（不含质量词）',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                desc: { type: 'string' }
              },
              required: ['name', 'desc']
            }
          },
          reply: { type: 'string', description: '一句中文说明' }
        },
        required: ['outline', 'reply']
      }
    }
  };
  const roleDesc =
    '你是 AI 绘图连续分镜策划。用户的大纲全部用于后续 AI 绘画生图（一格一图），请把想法整理成约 ' + COMIC.count + ' 个画面节点的中文连续大纲。\n'
    + '硬要求：\n'
    + '1. 全程面向生图：只写画面里看得见的视觉推进（固定场景与光线、人物姿态/位置/接触/表情/服装状态变化），每一步都落成可画出的单帧瞬间，不要写心理活动、大段对白、声音或抽象叙述。\n'
    + '2. style 字段只写画风媒介、光影色温与固定场景元素，严禁质量词（禁止 masterpiece / best quality / highres / 8k / score_9 / ultra detailed 等）和画师名。';
  const userParts = [
    seed ? '当前想法 / 大纲草稿：\n' + seed : '（大纲为空，请围绕下面的人物构思一段连贯漫画画面大纲）',
    curStyle ? '当前统一画风/场景：' + cmStripQuality(curStyle) : '',
    chars.length ? '已有出场人物：\n' + chars.join('\n') : '',
    `目标篇幅：约 ${COMIC.count} 张生图分镜。每一步按可见的静止画面推进，不要写台词和心理描写；style 不要质量词。`
  ];
  const replayArgs = {
    outline: '1. 午后书房门口，女主推门而入与桌旁男主对视；2. 两人靠近窗边书桌，手部轻触；3. 夕阳暖光下两人靠坐长椅依偎。',
    style: 'japanese cel anime, fine line art, warm afternoon sunlight, antique wood study room',
    reply: '上一版'
  };

  await cmRunHelperBtn($('#btnCmAiOutline'), 'AI 帮写大纲', async onTick => {
    const res = await cmCallAiJob(
      () => cmHelperUser(userParts),
      '漫画·AI写大纲',
      { sysBuilder: () => cmHelperSystem(roleDesc), tools: [tool], replayArgs, ctxExtra: cmCtxExtra(), customFinish: true },
      onTick
    );
    const d = res.type === 'finish' ? res.data : cmExtractJsonText(res.text);
    const outTxt = String((d && d.outline) || '').trim();
    const repTxt = String((d && d.reply) || '').trim();
    if (!outTxt || cmLooksRefusal(outTxt) || (cmLooksRefusal(repTxt) && outTxt.length < 40)) {
      throw new Error(repTxt || outTxt || String((res && res.text) || 'AI 没返回大纲'));
    }
    COMIC.outline = outTxt;
    const stTxt = cmStripQuality((d && d.style) || '');
    if (!curStyle && stTxt && !/^(?:N\/A|none|null)$/i.test(stTxt) && !cmLooksRefusal(stTxt)) {
      COMIC.style = stTxt;
    }
    if (!COMIC.chars.length && Array.isArray(d.characters) && d.characters.length) {
      COMIC.chars = d.characters
        .filter(x => x && (x.name || x.desc))
        .map(x => cmNormChar({ name: x.name, desc: x.desc }));
    }
    saveComic();
    cmSyncLeftForm();
    cmRenderChars();
    cmSetMsg(esc(repTxt || '大纲已生成'), 'ok');
  });
}

async function cmAiChars() {
  const ol = COMIC.outline.trim();
  const existing = cmCharLines();
  if (!ol && !existing.length) {
    toast('先写剧情大纲，或先添一个人物名再让 AI 补全');
    const el = $('#cmOutline'); if (el) el.focus();
    return;
  }
  const tool = {
    type: 'function',
    function: {
      name: 'finish',
      description: '提交连续漫画的出场人物设定列表',
      parameters: {
        type: 'object',
        properties: {
          characters: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: '人物称呼/名字' },
                desc: { type: 'string', description: '固定视觉外观设定：性别体型、发色发型、瞳色、面部特征、服装款式与颜色（英文或中英皆可，便于各格保持形象一致）' }
              },
              required: ['name', 'desc']
            }
          },
          reply: { type: 'string', description: '一句中文说明' }
        },
        required: ['characters', 'reply']
      }
    }
  };
  const roleDesc =
    '你是漫画角色视觉设定师。根据剧情大纲和已有角色信息，明确所有主要出场人物的固定视觉设定（发型发色、瞳色、体型气质、基础服装），确保后续多张连续出图时每个人物外观明确、彼此容易区分。';
  const userParts = [
    ol ? '剧情大纲：\n' + ol : '',
    existing.length ? '已有角色（保留已有核心设定，补全空白或缺失角色）：\n' + existing.join('\n') : '',
    '请输出完整的出场人物列表（name + desc）。'
  ];

  const replayArgs = {
    characters: [{ name: '角色A', desc: 'long dark hair, amber eyes, tailored uniform' }],
    reply: '上一版'
  };

  await cmRunHelperBtn($('#btnCmAiChars'), 'AI 写人物', async onTick => {
    const res = await cmCallAiJob(
      () => cmHelperUser(userParts),
      '漫画·AI写人物',
      { sysBuilder: () => cmHelperSystem(roleDesc), tools: [tool], replayArgs, ctxExtra: cmCtxExtra(), customFinish: true },
      onTick
    );
    const d = res.type === 'finish' ? res.data : cmExtractJsonText(res.text);
    const repTxt = String((d && d.reply) || '').trim();
    const list = d && Array.isArray(d.characters) ? d.characters.filter(x => x && !cmLooksRefusal(x.desc)) : null;
    if (!list || !list.length) throw new Error(repTxt || String((res && res.text) || 'AI 没返回人物列表'));
    list.forEach(item => {
      if (!item) return;
      const name = String(item.name || '').trim();
      const desc = String(item.desc || '').trim();
      if (!name && !desc) return;
      const hit = COMIC.chars.find(x => x.name.trim() && x.name.trim() === name);
      if (hit) {
        if (!hit.desc.trim() && desc) hit.desc = desc;
      } else {
        COMIC.chars.push(cmNormChar({ name, desc }));
      }
    });
    saveComic();
    cmRenderChars();
    cmSetMsg(esc(d.reply || `已整理 ${COMIC.chars.length} 位人物`), 'ok');
  });
}

async function cmAiStoryboard() {
  const ol = COMIC.outline.trim();
  if (!ol) {
    toast('先填写剧情大纲');
    const el = $('#cmOutline'); if (el) el.focus();
    return;
  }
  if (COMIC.panels.length && !confirm(`当前已有 ${COMIC.panels.length} 张分镜，重新生成将替换现有分镜列表。继续？`)) return;
  const n = Math.max(1, Math.min(30, Math.round(+COMIC.count || 6)));
  const chars = cmCharLines();
  const tool = {
    type: 'function',
    function: {
      name: 'finish',
      description: '提交连续漫画的逐张分镜脚本',
      parameters: {
        type: 'object',
        properties: {
          style: { type: 'string', description: '一句英文统一画风与主场景/光线锚定（如果用户未填则补上；严禁质量词如 masterpiece / best quality / highres / 8k 和画师名）' },
          panels: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: '简短分镜标题（2~10字）' },
                req: { type: 'string', description: '直接给 AI 生图用的单帧定格画面描述：只写这一张图片定格那一瞬间画面里看得见的内容（场景光线、景别与机位、人物此刻的静止姿态、双手位置、接触部位、视线、表情与服装状态）；禁跨时间连续动作、心理描写、台词与画外音' },
                note: { type: 'string', description: '留空即可' }
              },
              required: ['title', 'req']
            }
          },
          reply: { type: 'string', description: '一句中文说明' }
        },
        required: ['panels', 'reply']
      }
    }
  };
  const roleDesc =
    '你是 AI 绘图连续分镜导演。把用户的剧情大纲与人物设定拆成严格连续的 N 张「单帧定格生图分镜」。\n'
    + '硬要求：\n'
    + '1. 全部用于 AI 生图，每张分镜**只描述这一张图片定格那一帧看得见的静态画面**；严禁写「先……然后……接着……」这类时间过程，严禁写内心想法、声音、对白或画面外的内容。\n'
    + '2. 格与格之间保持连续承接：人物外貌、服装状态、场景道具与位置顺着上一帧自然推进。\n'
    + '3. 每张的 req 写清：景别与机位视角、环境光线、每个出场人物（用明确名字）此刻的静态姿势、双手位置与接触部位、视线与表情、当前衣着/裸露状态。\n'
    + '4. 相邻分镜切换景别与机位角度；style 严禁质量词（禁 masterpiece / best quality / highres / 8k / score_9 / ultra detailed 等）和画师名。';
  const userParts = [
    `请把下面的漫画剧情拆成正好 ${n} 张连续生图分镜（每张只写那一帧定格的可见画面）。`,
    '剧情大纲：\n' + ol,
    chars.length ? '出场人物：\n' + chars.join('\n') : '（未单独列人物，请按大纲保持人物一致）',
    COMIC.style.trim() ? '统一画风/场景：' + cmStripQuality(COMIC.style) : ''
  ];

  const replayArgs = {
    style: 'japanese cel anime, fine line art, warm indoor light',
    panels: [{ title: '开场相遇', req: '室内门口平视中景，角色A单手扶门框站在门口看向室内，角色B坐在书桌后抬头回望，窗外午后暖光斜照桌面。', note: '' }],
    reply: '上一版'
  };

  await cmRunHelperBtn($('#btnCmAiStory'), 'AI 拆分镜', async onTick => {
    const res = await cmCallAiJob(
      () => cmHelperUser(userParts),
      '漫画·AI拆分镜',
      { sysBuilder: () => cmHelperSystem(roleDesc), tools: [tool], replayArgs, ctxExtra: cmCtxExtra(), customFinish: true },
      onTick
    );
    const d = res.type === 'finish' ? res.data : cmExtractJsonText(res.text);
    const repTxt = String((d && d.reply) || '').trim();
    const list = d && Array.isArray(d.panels)
      ? d.panels.filter(x => x && (x.req || x.title) && !cmLooksRefusal(x.req))
      : null;
    if (!list || !list.length) throw new Error(repTxt || String((res && res.text) || 'AI 没返回分镜列表'));
    const stTxt = cmStripQuality((d && d.style) || '');
    if (!COMIC.style.trim() && stTxt && !/^(?:N\/A|none|null)$/i.test(stTxt) && !cmLooksRefusal(stTxt)) COMIC.style = stTxt;
    cmRt.clear();
    COMIC.panels = list.map(x => cmNormPanel({
      title: String((x && x.title) || '').trim(),
      req: String((x && x.req) || '').trim(),
      note: String((x && x.note) || '').trim()
    })).filter(p => p.req || p.title);
    saveComic();
    cmSyncLeftForm();
    cmRenderPanels();
    cmSetMsg(esc(d.reply || `已生成 ${COMIC.panels.length} 张连续分镜`), 'ok');
  });
}

function cmOnePanelTool() {
  return {
    type: 'function',
    function: {
      name: 'finish',
      description: '提交单张漫画分镜需求',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '简短分镜标题（2~10字）' },
          req: { type: 'string', description: '直接给 AI 生图用的单帧定格画面描述：只描述这一张图片那一瞬间的可见画面（景别机位、场景光线、人物此刻的静止姿态/双手位置/接触部位/视线/表情/衣着状态）；禁时间过程、心理描写与台词' },
          note: { type: 'string', description: '留空即可' },
          reply: { type: 'string', description: '一句中文说明' }
        },
        required: ['req', 'reply']
      }
    }
  };
}

async function cmAiNextPanel() {
  if (!COMIC.outline.trim() && !COMIC.panels.length) {
    toast('先写剧情大纲，或先手写第一格分镜');
    return;
  }
  const chars = cmCharLines();
  const prev = COMIC.panels.slice(-6).map((p, k) => {
    const num = COMIC.panels.length - Math.min(6, COMIC.panels.length) + k + 1;
    return `第 ${num} 格${p.title ? '（' + p.title + '）' : ''}：${p.req || '（空）'}${p.note ? ' ｜ 备注：' + p.note : ''}`;
  }).join('\n');
  const nextNo = COMIC.panels.length + 1;
  const roleDesc =
    '你是 AI 绘图连续分镜导演。根据大纲、人物设定和已有前序分镜，续写下一张专用于 AI 生图的单帧定格画面描述：只描述这一张图片那一瞬间看得见的静态画面（景别机位、场景光线、人物此刻静态姿态/双手/接触/表情/衣着状态，紧密承接上一格），严禁写跨时间连续动作、心理描写或台词。';
  const userParts = [
    COMIC.outline.trim() ? '剧情大纲：\n' + COMIC.outline.trim() : '',
    chars.length ? '出场人物：\n' + chars.join('\n') : '',
    COMIC.style.trim() ? '统一画风/场景：' + COMIC.style.trim() : '',
    prev ? '已有分镜：\n' + prev : '（当前尚无分镜，请写出第 1 格开场分镜）',
    `请写出第 ${nextNo} 格分镜（title + req + 可选 note），顺着上一格的动作与位置自然推进。`
  ];

  const lastP = COMIC.panels[COMIC.panels.length - 1];
  const replayArgs = {
    title: (lastP && lastP.title) || '上一格',
    req: (lastP && lastP.req) ? lastP.req.slice(0, 300) : '室内中景，两人面对面站立互动。',
    note: '',
    reply: '上一版'
  };

  await cmRunHelperBtn($('#btnCmAiNext'), 'AI 续写一格', async onTick => {
    const res = await cmCallAiJob(
      () => cmHelperUser(userParts),
      `漫画·AI续写第${nextNo}格`,
      { sysBuilder: () => cmHelperSystem(roleDesc), tools: [cmOnePanelTool()], replayArgs, ctxExtra: cmCtxExtra(prev), customFinish: true },
      onTick
    );
    const d = res.type === 'finish' ? res.data : cmExtractJsonText(res.text);
    const reqTxt = String((d && d.req) || '').trim();
    const repTxt = String((d && d.reply) || '').trim();
    if (!reqTxt || cmLooksRefusal(reqTxt) || (cmLooksRefusal(repTxt) && reqTxt.length < 40)) {
      throw new Error(repTxt || reqTxt || String((res && res.text) || 'AI 没返回分镜内容'));
    }
    const p = cmAddPanel({
      title: String(d.title || '').trim(),
      req: reqTxt,
      note: String(d.note || '').trim()
    });
    const el = $(`#cmPanels .cm-card[data-pnid="${p.id}"]`);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    cmSetMsg(esc(repTxt || `已续写第 ${COMIC.panels.length} 格`), 'ok');
  });
}

async function cmAiOnePanel(panelId) {
  const idx = cmIdxOf(panelId);
  const p = COMIC.panels[idx];
  if (!p) return;
  if (cmPipeBusy || cmHelperBusy || aiBusy) { toast('当前有任务正在运行'); return; }
  const r = cmRtOf(p.id);
  r.phase = 'req'; r.status = 'AI 写分镜中…'; r.err = '';
  cmPatchCard(p.id);
  cmHelperBusy = true;
  cmSyncRunBtn();

  const chars = cmCharLines();
  const prev = COMIC.panels.slice(Math.max(0, idx - 3), idx).map((x, k) => {
    const n = Math.max(0, idx - 3) + k + 1;
    return `第 ${n} 格${x.title ? '（' + x.title + '）' : ''}：${x.req || '（空）'}`;
  }).join('\n');
  const next = COMIC.panels[idx + 1]
    ? `下一格（第 ${idx + 2} 格${COMIC.panels[idx + 1].title ? '·' + COMIC.panels[idx + 1].title : ''}）：${COMIC.panels[idx + 1].req || '（空）'}`
    : '';
  const roleDesc =
    '你是 AI 绘图连续分镜导演。根据大纲、人物设定和前后分镜上下文，撰写或细化这一格专用于 AI 生图的单帧定格画面描述：只描述这一张图片那一瞬间看得见的静态画面（景别机位、场景光线、人物此刻静态姿态/双手/接触/表情/衣着状态），严禁写时间先后过程、心理描写或台词。';
  const userParts = [
    COMIC.outline.trim() ? '剧情大纲：\n' + COMIC.outline.trim() : '',
    chars.length ? '出场人物：\n' + chars.join('\n') : '',
    COMIC.style.trim() ? '统一画风/场景：' + COMIC.style.trim() : '',
    prev ? '前序分镜：\n' + prev : '',
    next,
    p.req.trim() ? `当前第 ${idx + 1} 格已有草稿（在此基础上完善具体画面与承接）：\n${p.req.trim()}` : `请写出第 ${idx + 1} 格的完整分镜需求。`
  ];

  const prevP = idx > 0 ? COMIC.panels[idx - 1] : null;
  const replayArgs = {
    title: (prevP && prevP.title) || '上一格',
    req: (prevP && prevP.req) ? prevP.req.slice(0, 300) : '室内中景，人物顺着剧情推进动作。',
    note: '',
    reply: '上一版'
  };

  try {
    const res = await cmCallAiJob(
      () => cmHelperUser(userParts, p.req),
      `漫画·AI帮写第${idx + 1}格`,
      { sysBuilder: () => cmHelperSystem(roleDesc, p.req), tools: [cmOnePanelTool()], replayArgs, ctxExtra: cmCtxExtra(p.req), customFinish: true },
      info => {
        r.status = `写分镜中 ${mmss(info.elapsed)}`;
        cmPatchCard(p.id);
      }
    );
    const d = res.type === 'finish' ? res.data : cmExtractJsonText(res.text);
    const reqTxt = String((d && d.req) || '').trim();
    const repTxt = String((d && d.reply) || '').trim();
    if (!reqTxt || cmLooksRefusal(reqTxt) || (cmLooksRefusal(repTxt) && reqTxt.length < 40)) {
      throw new Error(repTxt || reqTxt || String((res && res.text) || 'AI 没返回分镜内容'));
    }
    if (d.title) p.title = String(d.title).trim();
    p.req = reqTxt;
    if (d.note !== undefined && String(d.note).trim()) p.note = String(d.note).trim();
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

/* ---------------- 最终提示词生成（严格走工作台现行 MOSS JSON / 当前流派） ---------------- */
function cmPromptSummary(promptStr) {
  const s = String(promptStr || '').trim();
  if (!s) return '';
  if (typeof mossJsonOf === 'function') {
    const j = mossJsonOf(s);
    if (j && j.is && j.ok && j.obj) {
      const o = j.obj;
      const bits = [];
      if (o.summary && o.summary.caption) bits.push('summary: ' + o.summary.caption);
      if (o.shot && o.shot.action) bits.push('action: ' + o.shot.action);
      if (Array.isArray(o.items)) {
        o.items.forEach(it => {
          if (!it || !it.caption) return;
          if (it.label === 'character' || it.label === 'photo_background') {
            bits.push(it.label + ': ' + String(it.caption).slice(0, 260));
          }
        });
      }
      if (bits.length) return bits.join('\n');
    }
  }
  return s.slice(0, 600);
}

function cmNegForPrompt(promptText, modelNeg) {
  const fx = (cfg.fixed && cfg.fixed.negOn) ? splitTags(cfg.fixed.neg) : [];
  if (pdMoss()) {
    const posLow = String(promptText || '').toLowerCase();
    const drop = new Set();
    if (typeof MOSS_NEG_DROP !== 'undefined') {
      MOSS_NEG_DROP.forEach(rule => {
        if (rule.trig.test(posLow)) rule.drop.forEach(w => drop.add(w.toLowerCase()));
      });
    }
    const base = (typeof MOSS_NEG_EN !== 'undefined' && MOSS_NEG_EN.full)
      ? MOSS_NEG_EN.full.split(',').map(s => s.trim()).filter(Boolean)
      : [];
    const auto = base.filter(t => !drop.has(t.toLowerCase()));
    const extra = Array.isArray(modelNeg) ? modelNeg.map(x => normTag(x)) : [];
    return uniqJoin(fx.concat(auto.length ? auto : extra)).join(', ');
  }
  const extra = Array.isArray(modelNeg) ? modelNeg.map(x => normTag(x)) : [];
  return uniqJoin(fx.concat(extra)).join(', ');
}

function cmBuildPromptUser(p, idx) {
  const g = ctxGroup(cmCtxExtra(p.req));
  const pre = (cfg.ctx.on && cfg.ctx.user && g.usr) ? `【参考上下文】\n${g.usr}\n\n` : '';
  const chars = cmCharLines();
  const total = COMIC.panels.length;

  const prevCtx = [];
  if (idx > 0) {
    const recent = COMIC.panels.slice(Math.max(0, idx - 2), idx);
    recent.forEach((xp, k) => {
      const n = Math.max(0, idx - 2) + k + 1;
      prevCtx.push(`第 ${n} 格${xp.title ? '（' + xp.title + '）' : ''}：${xp.req || '（无）'}`);
    });
  }
  const prevPanel = idx > 0 ? COMIC.panels[idx - 1] : null;
  const prevAnchor = (prevPanel && prevPanel.prompt.trim()) ? cmPromptSummary(prevPanel.prompt) : '';

  const cleanStyle = cmStripQuality(COMIC.style);
  const lines = [
    `【连续漫画 · 第 ${idx + 1}/${total} 张】`,
    COMIC.outline.trim() ? '剧情大纲：' + COMIC.outline.trim() : '',
    cleanStyle ? '统一画风与场景基准（各张保持统一画风、色温与环境连贯，不要添加任何质量词）：' + cleanStyle : '',
    chars.length
      ? (pdMoss() && mossJson()
        ? '出场人物设定（外观、发色、瞳色、基础服装前后一致；summary.caption 开头仅原样保留本张出场角色名+作品名，其余按本张可见性翻成自然英文写入 items[character]）：\n'
        : '出场人物设定（各张保持外观、发色、瞳色、服装一致）：\n') + chars.join('\n')
      : '',
    prevCtx.length ? '前序剧情承接：\n' + prevCtx.join('\n') : '',
    prevAnchor ? '上一张（第 ' + idx + ' 格）已生成的画面参考（保持画风、人物外观、服装状态、光线与场景自然承接，按本张需求推进动作与镜头）：\n' + prevAnchor : '',
    `本张分镜需求（第 ${idx + 1} 张${p.title ? ' · ' + p.title : ''}）：\n${p.req.trim()}`,
    p.note.trim() ? '本张备注（仅供把握情绪/构图，台词不要画在画面里）：' + p.note.trim() : '',
    (pdMoss() && mossJson())
      ? `目标画布：${currentSize().w}x${currentSize().h}（单主体常规构图不写 bbox；仅多主体或强定位文字/道具时按此画布中心原点换算，JSON 内不写 width/height）`
      : '',
    cfg.style ? '风格倾向：' + cfg.style : ''
  ].filter(Boolean);

  return ctxFillMarkers(pre + lines.join('\n\n'));
}

async function cmGenPromptOne(p, opt) {
  const o = opt || {};
  const idx = cmIdxOf(p.id);
  if (idx < 0) return false;
  if (!p.req.trim()) {
    const r = cmRtOf(p.id);
    r.err = '分镜需求为空';
    cmPatchCard(p.id);
    return false;
  }
  const r = cmRtOf(p.id);
  r.phase = 'prompt'; r.status = '写提示词中…'; r.err = '';
  cmPatchCard(p.id);

  const label = `漫画·第${idx + 1}格写词`;
  const prevPanel = idx > 0 ? COMIC.panels[idx - 1] : null;
  const replayArgs = (prevPanel && prevPanel.prompt.trim())
    ? (pdMoss()
      ? { caption: prevPanel.prompt.trim().slice(0, 600), reply: `第 ${idx} 格` }
      : { positive: splitTags(prevPanel.prompt).slice(0, 30), reply: `第 ${idx} 格` })
    : null;
  const promptOpt = Object.assign({ ctxExtra: cmCtxExtra(p.req) }, replayArgs ? { replayArgs } : {});
  const onTick = info => {
    r.status = `${info.what} ${mmss(info.elapsed)} · ${info.round}/${info.roundMax}`;
    cmPatchCard(p.id);
    if (o.fromPipe) {
      cmPipeState.promptText = `第 ${idx + 1}/${COMIC.panels.length} 格（${info.what} ${info.round}/${info.roundMax}）`;
      cmPaintPipeStatus();
    }
  };

  try {
    let res = await cmCallAiJob(() => cmBuildPromptUser(p, idx), label, promptOpt, onTick);
    if (pdMoss()) {
      const rawOf = s => String(s || '').replace(/\s+/g, ' ').trim();
      if (res.type === 'text' && mossJson()) {
        const fb = mossTextCaption(res.text);
        if (fb) res = { type: 'finish', data: { caption: fb } };
      }
      if (res.type !== 'finish') throw new Error(rawOf(res.text) || 'AI 没返回内容');
      let cap = mossPickCaption(res.data);
      const fx0 = mossCapFix(cap);
      cap = fx0.cap;
      let bad = mossCapBad(cap, '');
      if (bad && !cmAbort) {
        const L = mossLang() === 'en' ? '英文' : '中文';
        const again = await cmCallAiJob(
          () => cmBuildPromptUser(p, idx) + '\n\n【上一次交稿不合格：' + bad + '】重交一次：'
          + (mossJson()
            ? '只交单行合法 JSON（summary.caption 与各 item 的 caption 用' + L + '句子，items 照规矩写；shot 的 camera / composition / action 三个键必须齐全），整段 JSON 放进 finish 的 caption 参数里、caption 不得留空；不要代码块、不要解释、不要缩进换行。'
            : '只交完整的' + L + '连贯段落，不得写成清单。'),
          label + '·重写',
          promptOpt,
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
    } else {
      if (res.type !== 'finish') throw new Error(String(res.text || '模型只回了文字，没交稿'));
      const d = res.data || {};
      const posArr = uniqJoin((d.positive || []).map(x => normTag(x)));
      const nl = (d.text_prompts || []).map(x => String((x && x.en) || '').replace(/[,，]/g, ' ').trim()).filter(Boolean).join(' ');
      const aiStr = [posArr.join(', '), nl].filter(Boolean).join(', ');
      const fx = fixedPosList();
      let fullPos = aiStr;
      if (fx.length) {
        fullPos = cfg.fixed.posAt === 'post'
          ? [aiStr, uniqJoin(fx).join(', ')].filter(Boolean).join(', ')
          : [uniqJoin(fx).join(', '), aiStr].filter(Boolean).join(', ');
      }
      p.prompt = fullPos;
      p.neg = cmNegForPrompt(fullPos, d.negative);
    }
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

/* ---------------- 单格生图（调用 comfyRunOne，与 AI 线解耦并行） ---------------- */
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
  try {
    const res = await comfyRunOne(
      { pos: p.prompt.trim(), neg, label, req: p.req.trim(), lock: cmCharLines().join('\n') },
      {
        isAborted: () => cmAbort,
        onStatus: txt => {
          r.status = txt;
          cmPatchCard(p.id);
          if (o.fromPipe) {
            cmPipeState.imgText = `第 ${idx + 1}/${COMIC.panels.length} 格（${txt}）`;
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
      req: p.req.trim()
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

/* ---------------- 核心流水线：严格依次生成提示词，每生成一个立刻出图一个 ---------------- */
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
  if (!cmPipeBusy) return;
  cmAbort = true;
  cmSyncRunBtn();
  cmPaintPipeStatus();
  if (aiBusy && aiJob) aiStopNow();
  if (genBusy) comfyAbortCurrent();
  cmSignalImgWorker();
}

async function cmRunPipeline(mode) {
  /* mode: 'both'（依次写词→每写完一格立刻出图）| 'prompts'（仅依次写词）| 'images'（仅补齐出图） */
  if (cmPipeBusy) { cmStopAll(); return; }
  if (cmHelperBusy) { toast('AI 帮写正在运行，请稍候'); return; }
  if (!COMIC.panels.length) { toast('还没有分镜'); return; }

  const valid = COMIC.panels.filter(p => p.req.trim() || (mode === 'images' && p.prompt.trim()));
  if (!valid.length) { toast('请先填写分镜需求'); return; }

  let promptTargets = [];
  let preImgTargets = [];

  if (mode === 'prompts') {
    promptTargets = valid.filter(p => !p.prompt.trim());
    if (!promptTargets.length) {
      if (!confirm('所有分镜都已有提示词，是否按顺序全部重新生成？')) return;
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
    /* both：有词缺图的立刻进出图队列；缺词的依次写词、每写完一个立刻推入出图队列 */
    const unfinished = valid.filter(p => !p.prompt.trim() || !p.imgs.length);
    if (!unfinished.length) {
      if (!confirm('所有分镜都已完成，是否从头重新生成提示词并出图？')) return;
      promptTargets = valid.slice();
    } else {
      unfinished.forEach(p => {
        if (p.prompt.trim() && !p.imgs.length) preImgTargets.push(p);
        else promptTargets.push(p);
      });
    }
  }

  if ((promptTargets.length && aiBusy) || ((mode !== 'prompts') && genBusy)) {
    toast('主工作台当前正忙，请等其结束或先中断');
    return;
  }

  cmPipeBusy = true;
  cmAbort = false;
  cmPipeState = { promptText: '', imgText: '', lastErr: '' };
  cmSyncRunBtn();
  cmSetMsg('准备开始…', 'info');

  const imgQueue = [];
  preImgTargets.forEach(p => {
    imgQueue.push(p.id);
    const r = cmRtOf(p.id);
    r.phase = 'queued'; r.status = '排队出图'; r.err = '';
    cmPatchCard(p.id);
  });

  let promptDone = (mode === 'images' || promptTargets.length === 0);
  let pOk = 0, iOk = 0, pErr = false, iErr = false;

  const promptWorker = async () => {
    if (promptDone) return;
    for (const target of promptTargets) {
      if (cmAbort) break;
      const p = cmFind(target.id);
      if (!p) continue;
      const ok = await cmGenPromptOne(p, { fromPipe: true });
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
        pErr = true;
        break;
      }
    }
    promptDone = true;
    cmPipeState.promptText = pErr ? '已暂停' : (pOk ? `已完成 ${pOk} 格` : '');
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
      const ok = await cmGenImageOne(p, { fromPipe: true });
      if (cmAbort) break;
      if (ok) {
        iOk++;
      } else {
        iErr = true;
        break;
      }
    }
    cmPipeState.imgText = iErr ? '已暂停' : (iOk ? `已完成 ${iOk} 张` : '');
    cmPaintPipeStatus();
  };

  try {
    await Promise.all([promptWorker(), imageWorker()]);
  } finally {
    /* 清理尚未轮到的排队标记 */
    COMIC.panels.forEach(p => {
      const r = cmRtOf(p.id);
      if (r.phase === 'queued') { r.phase = ''; r.status = ''; cmPatchCard(p.id); }
    });
    const wasAbort = cmAbort;
    cmPipeBusy = false;
    cmAbort = false;
    cmWakeImg = null;
    cmSyncRunBtn();
    if (wasAbort) {
      const bits = [];
      if (pOk) bits.push(`已写词 ${pOk} 格`);
      if (iOk) bits.push(`已出图 ${iOk} 张`);
      cmSetMsg('已中断' + (bits.length ? ' · ' + bits.join('，') : ''), 'info');
    } else if (pErr || iErr) {
      cmSetMsg(esc(cmPipeState.lastErr || '执行出错'), 'err');
    } else {
      const bits = [];
      if (pOk) bits.push(`写词 ${pOk} 格`);
      if (iOk) bits.push(`出图 ${iOk} 张`);
      cmSetMsg('完成：' + (bits.join(' · ') || '无可处理项'), 'ok');
    }
  }
}

/* ---------------- 单格运行：写词 / 生图 / 写词+生图 ---------------- */
async function cmRunOnePanel(panelId, act) {
  const p = cmFind(panelId);
  if (!p) return;
  if (cmPipeBusy || cmHelperBusy) { toast('流水线正在运行'); return; }
  if ((act === 'prompt' || act === 'both') && aiBusy) { toast('AI 接口正忙'); return; }
  if ((act === 'img' || act === 'both') && genBusy) { toast('ComfyUI 正在出图'); return; }
  cmAbort = false;
  if (act === 'prompt') {
    await cmGenPromptOne(p, { fromPipe: false });
  } else if (act === 'img') {
    await cmGenImageOne(p, { fromPipe: false });
  } else if (act === 'both') {
    const ok = await cmGenPromptOne(p, { fromPipe: false });
    if (ok && !cmAbort) await cmGenImageOne(p, { fromPipe: false });
  }
}

/* ---------------- 灯箱连看全篇 & 导出 Markdown ---------------- */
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
        req: im.req || p.req
      }
    });
  });
  if (!items.length) { toast('还没有已出的漫画图'); return; }
  openLightbox(items, at);
}

function cmExportMd() {
  if (!COMIC.outline.trim() && !COMIC.chars.length && !COMIC.panels.length) {
    toast('当前没有可导出的内容');
    return;
  }
  const out = ['# 连续漫画分镜', ''];
  if (COMIC.outline.trim()) out.push('## 剧情大纲', '', COMIC.outline.trim(), '');
  if (COMIC.style.trim()) out.push('## 统一画风 / 场景设定', '', COMIC.style.trim(), '');
  const chars = cmCharLines();
  if (chars.length) out.push('## 出场人物', '', ...chars.map(s => '- ' + s), '');
  if (COMIC.panels.length) {
    out.push('## 分镜列表', '');
    COMIC.panels.forEach((p, i) => {
      out.push(`### #${i + 1}${p.title ? ' ' + p.title : ''}`, '');
      if (p.req.trim()) out.push('**分镜需求**：', p.req.trim(), '');
      if (p.note.trim()) out.push('**备注 / 台词**：' + p.note.trim(), '');
      if (p.prompt.trim()) out.push('**最终提示词**：', '```', p.prompt.trim(), '```', '');
    });
  }
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  const blob = new Blob([out.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `连续漫画-${stamp}.md`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/* ---------------- 事件绑定 ---------------- */
(function bindComicUI() {
  const ol = $('#cmOutline');
  if (ol) ol.addEventListener('input', e => { COMIC.outline = e.target.value; saveComic(); });
  const st = $('#cmStyle');
  if (st) st.addEventListener('input', e => { COMIC.style = e.target.value; saveComic(); });
  const ct = $('#cmCount');
  if (ct) ct.addEventListener('change', e => {
    COMIC.count = Math.max(1, Math.min(30, Math.round(+e.target.value || 6)));
    e.target.value = COMIC.count;
    saveComic();
  });

  const bind = (sel, fn) => { const el = $(sel); if (el) el.addEventListener('click', fn); };
  const apiSel = $('#cmApi');
  if (apiSel) apiSel.addEventListener('change', e => {
    if (!cfg.comic || typeof cfg.comic !== 'object') cfg.comic = {};
    cfg.comic.api = e.target.value;
    saveCfg();
  });
  const engSel = $('#cmEng');
  if (engSel) engSel.addEventListener('change', e => {
    if (!cfg.comic || typeof cfg.comic !== 'object') cfg.comic = {};
    cfg.comic.eng = e.target.value;
    saveCfg();
  });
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
  bind('#btnCmAiChars', cmAiChars);
  bind('#btnCmAiStory', cmAiStoryboard);
  bind('#btnCmCharAdd', () => {
    const c = cmAddChar('', '');
    const inp = $(`#cmChars .cm-char[data-chid="${c.id}"] input[data-chf="name"]`);
    if (inp) inp.focus();
  });
  bind('#btnCmCharLib', () => openCharPicker(cmAddCharFromLib));
  bind('#btnCmRun', () => cmRunPipeline('both'));
  bind('#btnCmPromptsOnly', () => cmRunPipeline('prompts'));
  bind('#btnCmImgsOnly', () => cmRunPipeline('images'));
  bind('#btnCmAddPanel', () => {
    const p = cmAddPanel();
    const ta = $(`#cmPanels .cm-card[data-pnid="${p.id}"] textarea[data-pnf="req"]`);
    if (ta) { ta.scrollIntoView({ block: 'nearest' }); ta.focus(); }
  });
  bind('#btnCmAiNext', cmAiNextPanel);
  bind('#btnCmRead', () => cmOpenLightbox(''));
  bind('#btnCmExport', cmExportMd);
  bind('#btnCmClearPanels', () => {
    if (!COMIC.panels.length) return;
    if (cmPipeBusy) { toast('正在生成中，请先中断'); return; }
    if (!confirm(`清空全部 ${COMIC.panels.length} 张分镜？（剧情大纲与人物会保留）`)) return;
    COMIC.panels = [];
    cmRt.clear();
    saveComic();
    cmRenderPanels();
  });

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
    pnBox.addEventListener('input', e => {
      const f = e.target.dataset.pnf;
      if (!f) return;
      const card = e.target.closest('[data-pnid]');
      if (!card) return;
      const p = cmFind(card.dataset.pnid);
      if (!p) return;
      p[f] = e.target.value;
      saveComic();
      if (f === 'prompt') {
        const plen = card.querySelector('[data-cm-plen]');
        if (plen) plen.textContent = p.prompt.trim() ? p.prompt.length + ' 字' : '未生成';
        const hasP = !!p.prompt.trim();
        const bi = card.querySelector('[data-cm-act="img"]');
        if (bi && !cmRtOf(p.id).phase) bi.disabled = !hasP;
        const bc = card.querySelector('[data-cm-act="copy"]');
        if (bc) bc.disabled = !hasP;
        cmSyncStat();
      }
    });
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
        const np = cmAddPanel({}, id);
        const ta = $(`#cmPanels .cm-card[data-pnid="${np.id}"] textarea[data-pnf="req"]`);
        if (ta) ta.focus();
        return;
      }
      if (act === 'del') {
        if (cmPipeBusy) { toast('正在生成中，请先中断'); return; }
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
