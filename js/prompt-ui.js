/* =========================================================================
   js/prompt-ui.js — 提示词拼装与右侧结果区渲染
   ========================================================================= */
'use strict';

/* 正文长度按 MOSS 的 Qwen3.5 词表统计，与接口上报的整轮用量分开。
   同一轮渲染的多处计数合并发到本机。编辑器重画后，旧节点不会收到新结果。 */
const promptTokens = (() => {
  const cache = new Map(), waiting = new Map(), batch = [];
  const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
  let timer = 0, serial = 0;
  async function flush() {
    timer = 0;
    while (batch.length) {
      const texts = [];
      let chars = 0;
      while (batch.length && texts.length < 64 && chars + batch[0].length <= 320000) {
        const s = batch.shift();
        texts.push(s);
        chars += s.length;
      }
      let counts;
      try {
        const r = await fetch('/__wb_prompt_counts', {
          method: 'POST', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8000),
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(texts)
        });
        if (r.ok) counts = await r.json();
      } catch { /* 旧服务或离线时保留估算 */ }
      texts.forEach((s, i) => {
        const n = counts?.[i], exact = Number.isSafeInteger(n) && n >= 0;
        if (exact && s.length <= 64000) {
          if (cache.size >= 64) cache.delete(cache.keys().next().value);
          cache.set(s, n);
        }
        const callbacks = waiting.get(s);
        waiting.delete(s);
        for (const done of callbacks) done(exact ? n : null);
      });
    }
  }
  function count(s, done) {
    if (!s || cache.has(s)) return done(cache.get(s) || 0);
    if (!local || s.length > 320000) return done(null);
    if (!waiting.has(s)) {
      waiting.set(s, []);
      batch.push(s);
      if (!timer) timer = setTimeout(flush, 90);
    }
    waiting.get(s).push(done);
  }
  function estimate(s) {
    const ascii = (s.match(/[\x00-\x7f]/g) || []).length;
    return Math.max(1, Math.round(ascii / 4 + (s.length - ascii) / 1.5));
  }
  function html(s, total = s.length) {
    if (!s) return '0 Token';
    if (total !== s.length) return '约 ' + Math.round(estimate(s) * total / s.length) + ' Token';
    if (cache.has(s)) return cache.get(s) + ' Token';
    const id = 'wbTk' + (++serial);
    count(s, n => {
      if (n == null) return;
      const el = document.getElementById(id);
      if (el) el.textContent = n + ' Token';
    });
    return `<span id="${id}">约 ${estimate(s)} Token</span>`;
  }
  return { count, html };
})();
function promptSizeHtml(text, suffix = '') {
  const s = String(text ?? '');
  return `${s.length} 字${suffix} · ${promptTokens.html(s)}`;
}
function toastCopiedSize(text) {
  toast('已复制');
  $('#toast').insertAdjacentHTML('beforeend', ' ' + promptSizeHtml(text));
}

/* ---------------------------------------------------------------- 3. 提示词拼装 */
/* 画质/年代这类触发词里下划线是语义的一部分，不能按 Anima 惯例转空格 */
const KEEP_UNDERSCORE = /^(?:score_\d+(?:_up)?|year_?\d{4})$/i;
function normTag(s) {
  const t = String(s || '').trim();
  return KEEP_UNDERSCORE.test(t) ? t : t.replace(/_/g, ' ');
}
function splitTags(str) {
  return String(str || '')
    .split(/[,，\n]/).map(s => normTag(s)).filter(Boolean);
}
function uniqKey(t) { return String(t).toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim(); }
function uniqJoin(list) {
  const seen = new Set(), out = [];
  list.forEach(x => {
    const k = uniqKey(x);
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push(String(x).trim());
  });
  return out;
}
/* 固定正面词原样保留下划线（如 @softglow_anime 这类触发词不能按旧 tag 惯例转空格） */
function fixedPosList(fixed = cfg.fixed) {
  return String(fixed?.pos || '')
    .split(/[,，\n]/).map(s => String(s || '').trim()).filter(Boolean);
}
function fixedPosText(fixed = cfg.fixed) {
  const seen = new Set(), out = [];
  fixedPosList(fixed).forEach(x => {
    const k = x.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push(x);
  });
  return out.join(', ');
}
function attachFixedPos(body, fixed = cfg.fixed) {
  const b = String(body || '').trim();
  const fx = fixedPosText(fixed);
  if (!fx) return b;
  if (!b) return pdMoss() ? '' : fx;
  if (fixed.posAt === 'post') return b.endsWith(fx) ? b : `${b}, ${fx}`;
  return b.startsWith(fx) ? b : `${fx}, ${b}`;
}
function stripFixedPos(text) {
  let t = String(text || '').trim();
  const fx = fixedPosText();
  if (!t || !fx) return t;
  if (t.startsWith(fx)) t = t.slice(fx.length).replace(/^\s*[,，]\s*/, '').trim();
  if (t.endsWith(fx)) t = t.slice(0, t.length - fx.length).replace(/\s*[,，]\s*$/, '').trim();
  return t;
}
function charLockList() { return splitTags(cfg.charLock); }
/* MOSS 流派的正文清洗：模型爱套 ``` 代码块 / 加「Prompt:」前缀。
   只剥包装，不动内容——Layout 单行 JSON 也是原样保留。 */
function cleanCaption(s) {
  if (s && typeof s === 'object') return JSON.stringify(s);
  let t = String(s == null ? '' : s).trim();
  t = t.replace(/^```[a-zA-Z]*\s*\n?/, '').replace(/\n?```\s*$/, '').trim();
  t = t.replace(/^(?:positive(?:\s*prompt)?|prompt|caption|正向提示词)\s*[:：]\s*/i, '').trim();
  return t;
}
/* 兼容已有配置的比例与倍率，工作台直接编辑像素。预设高亮只看约分后的宽高比。 */
function syncSizeUI() {
  const rw = Math.max(1, +cfg.params.rw || 9);
  const rh = Math.max(1, +cfg.params.rh || 16);
  const rb = Math.max(1, +cfg.params.rbase || 80);
  const w = Math.max(1, Math.round(rw * rb));
  const h = Math.max(1, Math.round(rh * rb));
  cfg.params.rw = rw; cfg.params.rh = rh; cfg.params.rbase = rb;
  cfg.params.w = w; cfg.params.h = h; cfg.params.size = w + 'x' + h;
  const ew = $('#ratioW'), eh = $('#ratioH');
  if (ew && ew.valueAsNumber !== w) ew.value = w;
  if (eh && eh.valueAsNumber !== h) eh.value = h;
  const g = gcdInt(w, h);
  const ratio = `${w / g}:${h / g}`;
  let matched = false;
  $$('#sizePresets [data-sp]').forEach(b => {
    const active = b.dataset.sp === ratio;
    b.classList.toggle('on', active);
    b.setAttribute('aria-pressed', String(active));
    if (active) matched = true;
  });
  const live = $('#sizeLive');
  if (live) {
    live.hidden = matched;
    live.textContent = matched ? '' : ratio;
  }
}
function applySizeRatio(rw, rh, rbase, save) {
  cfg.params.rw = Math.max(1, +rw || 9);
  cfg.params.rh = Math.max(1, +rh || 16);
  cfg.params.rbase = Math.max(1, +rbase || 80);
  syncSizeUI();
  if (save !== false) saveCfg();
}
function applySizeWH(w, h, save) {
  const r = sizeToRatio(w, h);
  applySizeRatio(r.rw, r.rh, r.rbase, save);
}
function applySizeRatioFromWH(w, h, save) {
  const r = sizeSnapRatio(w, h);
  applySizeRatio(r.rw, r.rh, r.rbase, save);
  return r;
}
/* AI 若给了建议画布，将像素尺寸同步到尺寸栏 */
function applyAiSize(v) {
  const m = String(v || '').match(/(\d{2,5})\s*[x×*]\s*(\d{2,5})/i);
  if (!m) return false;
  const w = Math.round(+m[1] / 16) * 16, h = Math.round(+m[2] / 16) * 16;   /* 16 的倍数，MOSS 的 latent 要求 */
  if (w < 256 || h < 256 || w > 4096 || h > 4096) return false;
  applySizeWH(w, h);
  return true;
}
function composeAI() {
  if (pdMoss()) return mossSendText(ST.caption);
  const head = uniqJoin(ST.pos).join(', ');
  const nl = ST.texts.map(t => (t && t.en) || '').filter(Boolean).join(' ');
  return [head, nl].filter(Boolean).join(', ');
}
function composeShot() {
  if (ST.override) return ST.override;
  /* MOSS 吃整段自然语言（或结构化 JSON）：不插角色锁定 tag，固定正面词原样拼在整段 JSON / 正文外侧 */
  if (pdMoss()) return attachFixedPos(mossSendText(ST.caption));
  const ai = composeAI();
  /* 角色锁定词：和 AI 标签去重后拼在 AI 段最前面（固定词仍在最外层） */
  const lock = uniqJoin(charLockList().filter(t => ST.pos.every(p => uniqKey(p) !== uniqKey(t))));
  const body = [lock.join(', '), ai].filter(Boolean).join(', ');
  return attachFixedPos(body);
}
function negSep() {
  return (pdMoss() && mossLang() !== 'en') ? '，' : ', ';
}
function negTextOf(list) {
  return (list || []).join(negSep());
}
function composeNeg(includeFixed, fixed = cfg.fixed, negatives = ST.neg, separator = negSep()) {
  const fx = (includeFixed !== false && fixed.negOn) ? splitTags(fixed.neg) : [];
  const list = uniqJoin(fx.concat(negatives));
  /* MOSS 中文档的负向是「最差画质，低画质…」，用中文逗号接；英文档和 tag 流都是英文逗号 */
  return list.join(separator);
}

/* ---------------------------------------------------------------- 4. 右侧渲染 */
function tagInfo(en) {
  const t = TAGGED.get(en);
  return t || { en: en, zh: '', cat: '' };
}
function renderChips() {
  const pc = $('#posChips'), nt = $('#negText');
  pc.innerHTML = ST.pos.length ? ST.pos.map((en, i) => {
    const t = tagInfo(en);
    return `<span class="chip" data-del-pos="${i}" title="${esc(t.zh || '')} ${esc(en)}">${esc(en)}${t.zh ? `<span class="zh">${esc(t.zh)}</span>` : ''}<span class="x">×</span></span>`;
  }).join('') : '<span class="empty">还没有正向标签</span>';
  if (nt) {
    const v = negTextOf(ST.neg);
    if (nt.value !== v) nt.value = v;
  }
  $('#posN').textContent = ST.pos.length;
  $('#negN').textContent = ST.neg.length;

  const tl = $('#textList');
  tl.innerHTML = ST.texts.length ? ST.texts.map((t, i) =>
    `<span class="chip" style="font-family:inherit;white-space:normal;line-height:1.5;align-items:flex-start" data-del-text="${i}" title="点击删除">
       <span>${esc(t.en)}</span>${t.zh ? `<span class="zh">${esc(t.zh)}</span>` : ''}<span class="x">×</span></span>`).join('')
    : '<span class="empty">没有自然语言补充（可选）</span>';

  $('#aiNote').textContent = ST.reply || 'AI 的说明会显示在这里';
  renderMoss();
  if (!wbHydrating) saveWork();
}
/* MOSS 流派下右栏换版式：三栏 tag 收起来，换成一个「正文」块。
   两套内容各自留着，切流派不会把另一边的东西删掉。 */
/* AI 说明、重写条与流式实时正文跟着「正文」走：MOSS 下留在 #secMoss 里，
   tag 流派下 #secMoss 整体收起来，就挪到出图串那块下面 */
function placeLive() {
  const host = pdMoss() ? $('#secMoss') : $('#finalBox');
  if (!host) return;
  ['#aiNote', '#rwBar', '#rwMsg', '#secLive'].forEach(sel => {
    const el = $(sel);
    if (el && el.parentElement !== host) host.appendChild(el);
  });
}
let requestMode = 'new';
function syncRequestActions() {
  const running = $('#btnGenPrompt').hasAttribute('data-abort');
  const editing = requestMode !== 'new';
  $('#btnGenPrompt').hidden = !running && editing;
  $('#btnBoth').hidden = running || editing;
  $('#btnFollow').hidden = $('#btnFollowBoth').hidden = running || !editing;
  if (!running && editing) {
    $('#btnFollow').textContent = requestMode === 'swap' ? '替换人物' : '应用修改';
    $('#btnFollowBoth').textContent = requestMode === 'swap' ? '换人并出图' : '修改并出图';
  }
}
function setRequestMode(mode) {
  requestMode = mode;
  $$('.request-modes button').forEach(button => {
    const active = button.dataset.request === mode;
    button.setAttribute('aria-pressed', String(active));
    document.getElementById(button.getAttribute('aria-controls')).hidden = !active;
  });
  syncRequestActions();
}
function renderMoss() {
  const on = pdMoss();
  $('.request-modes [data-request="swap"]').hidden = !on;
  if (!on && requestMode === 'swap') setRequestMode('follow');
  placeLive();
  /* 顶部「出图串 / 纯 AI 串」在 MOSS 下跟正文是同一段，两处显示等于白占一行，收起来 */
  [['#finalBox', on], ['#secPos', on], ['#secText', on], ['#secMoss', !on]].forEach(([sel, hide]) => {
    const el = $(sel);
    if (el) el.classList.toggle('hidden', hide);
  });
  const cap = String(ST.caption || '');
  const ta = $('#mossCaption');
  if (ta && ta.value !== cap) ta.value = cap;
  window.__WB_WORKBENCH_SYNC__?.syncCaption(cap);
  const view = $('#mossView');
  if (view) {
    /* 打字时每敲一下都会重渲预览，保留滚动位置，否则长正文看着看着就跳回顶 */
    const keep = view.scrollTop;
    view.textContent = cap || '还没有正文。写一句需求点「生成提示词」：会自动拼底稿、写好正文、配好负向；也可以点「编辑」手写。';
    view.classList.toggle('empty', !cap);
    if (keep) view.scrollTop = keep;
  }
  const st = $('#mossStat');
  if (st) {
    const t = cap;
    const j = mossJsonOf(t);
    const lines = t ? (t.match(/[。！？]|[.!?](?:\s|$)/g) || []).length : 0;
    const desc = j.ok ? `结构化 ${j.obj.items.length} 项（character ${(j.obj.items || []).filter(i => String(i && i.label).toLowerCase() === 'character').length}）${j.shot ? '' : ' · 缺 shot（动作与镜头）'}`
      : j.is ? `JSON 待修：${j.why}` : `约 ${lines} 句`;
    st.innerHTML = t ? promptSizeHtml(t) + ' · ' + esc(desc) : '还没有正文';
  }
  /* 手写框的提示语跟着格式走：结构化预设下不能还教人「首句画风 + 4~12 句」 */
  if (ta && ta.dataset.fmt !== (on ? (mossJson() ? 'json' : 'prose') : 'off')) {
    ta.dataset.fmt = on ? (mossJson() ? 'json' : 'prose') : 'off';
    ta.placeholder = !on ? ''
      : mossJson()
        ? '单行结构化 JSON：{"summary":{"meta":["插画"],"canvas":"single","caption":"..."},"shot":{"camera":"…","composition":"…","action":"…"},"items":[{"label":"character","caption":"...","bbox":[-416,-320,608,384]}]}'
        : '输入英文自然语言描述（画风、人物、动作、环境、光线）';
  }
  const hint = $('#mossHint');
  if (hint) {
    /* 正文原样进正向框（JSON 会压成单行），中英文都照发。这里只报来源与发送形态，不对正文语言下判断。
       2026-11-22：发送形态固定整段 JSON，「只发正文」已下线。 */
    hint.textContent = (mossJson() ? '压缩为单行 JSON' : '原样发送')
      + ' · 负向自动填入下方'
      + (cfg.comfy.arch === 'mossSft' ? '' : ' · 当前预设非 MOSS');
    hint.style.color = 'var(--faint)';
  }
  if (typeof renderCharLock === 'function') renderCharLock();
  renderMossEditStat();
}
function finalReplayText() {
  if (cfg.comfy.arch !== 'workflowReplay') return null;
  try { return cfxReplayShot()?.pos ?? null; } catch (e) { return null; }
}
function renderFinal() {
  const replay = finalReplayText();
  const shot = replay ?? composeShot();
  const ai = composeAI();
  const isShot = ST.mode === 'shot';
  const body = $('#finalBody');
  const text = isShot ? shot : ai;
  $('#btnEditFinal').disabled = replay !== null;
  if (isShot && replay !== null) {
    body.classList.remove('edit');
    body.removeAttribute('contenteditable');
    body.textContent = replay;
    $('#finalStat').innerHTML = promptSizeHtml(replay);
    $('#finalFlag').textContent = '';
    return;
  }

  if (!text) {
    body.innerHTML = '<span class="empty">还没有内容</span>';
    $('#finalStat').innerHTML = promptSizeHtml('');
    $('#finalFlag').innerHTML = '';
    return;
  }
  /* MOSS 正文是一段散文/JSON，不做固定词高亮（那是 tag 串才有的切分） */
  if (pdMoss()) {
    body.textContent = text;
    $('#finalStat').innerHTML = promptSizeHtml(text);
    $('#finalFlag').innerHTML = ST.override ? '<span class="tag-flag hand">已手改</span>' : '<span class="tag-flag">自然语言</span>';
    if (ST.mode === 'shot') st_lastShot = text;
    return;
  }
  if (isShot && !ST.override && fixedPosList().length) {
    // 标出固定词与 NL 句，方便看清来源
    const fx = fixedPosText();
    let html = esc(text);
    if (cfg.fixed.posAt === 'pre' && fx && text.indexOf(fx) === 0) {
      html = `<span class="fx">${esc(fx)}</span>` + esc(text.slice(fx.length));
    } else if (cfg.fixed.posAt === 'post' && fx && text.endsWith(fx)) {
      html = esc(text.slice(0, text.length - fx.length)) + `<span class="fx">${esc(fx)}</span>`;
    }
    const nl = ST.texts.map(t => t.en).filter(Boolean);
    nl.forEach(s => { html = html.replace(esc(s), `<span class="nl">${esc(s)}</span>`); });
    body.innerHTML = html;
  } else {
    body.textContent = text;
  }
  const pos = (text.match(/[^\s,]+/g) || []).length;
  $('#finalStat').innerHTML = promptSizeHtml(text) + ` / ${pos} 项`;
  $('#finalFlag').innerHTML = (isShot && ST.override ? '<span class="tag-flag hand">已手改</span>' : '')
    + (isShot && cfg.fixed.posAt === 'pre' && fixedPosList().length ? '<span class="tag-flag">含固定词</span>' : '');
  if (ST.mode === 'shot') st_lastShot = text;
}
let st_lastShot = '';

$('#finalTabs').addEventListener('click', e => {
  const b = e.target.closest('button[data-final]');
  if (!b) return;
  ST.mode = b.dataset.final;
  $$('#finalTabs button').forEach(x => x.classList.toggle('on', x === b));
  renderFinal();
});

/* 手改最终串 */
$('#btnEditFinal').addEventListener('click', () => {
  const body = $('#finalBody');
  if (ST.mode !== 'shot') { toast('请先切回「出图串」'); return; }
  if (body.classList.contains('edit')) {
    const v = body.innerText.trim();
    ST.override = v && v !== (body.dataset.base || '') ? v : '';
    ST.handEdited = !!ST.override;
    if (ST.override && typeof rewriteResetVer === 'function') rewriteResetVer();
    body.classList.remove('edit');
    body.removeAttribute('contenteditable');
    renderFinal();
    toast(ST.override ? '已保存修改' : '未修改');
    return;
  }
  body.classList.add('edit');
  body.setAttribute('contenteditable', 'true');
  body.dataset.base = composeShot();
  body.textContent = composeShot();
  body.focus();
  toast('改完再点一次「手改」保存', 3200);
});

$('#btnCopyFinal').addEventListener('click', async () => {
  const t = ST.mode === 'shot' ? (finalReplayText() ?? composeShot()) : composeAI();
  if (!t) { toast('还没有内容'); return; }
  try { await navigator.clipboard.writeText(t); toast('已复制'); }
  catch (e) { toast('复制失败，请手动选中'); }
});

$('#btnDiffFinal').addEventListener('click', () => {
  const body = $('#finalBody');
  if (body.dataset.diff === '1') { body.dataset.diff = ''; renderFinal(); return; }
  if (!ST.prevShot) { toast('还没有上一版可以对照'); return; }
  const cur = finalReplayText() ?? composeShot();
  body.dataset.diff = '1';
  body.innerHTML = `<div style="color:var(--faint);margin-bottom:6px">上一版</div><div style="opacity:.65">${esc(ST.prevShot)}</div>
    <div style="color:var(--faint);margin:8px 0 6px">当前</div><div>${esc(cur)}</div>`;
});

/* 负面标签纯文本编辑与复制 */
const negTextEl = $('#negText');
if (negTextEl) {
  negTextEl.addEventListener('input', () => {
    ST.neg = uniqJoin(splitTags(negTextEl.value));
    $('#negN').textContent = ST.neg.length;
    saveWork();
  });
  negTextEl.addEventListener('blur', () => {
    const v = negTextOf(ST.neg);
    if (negTextEl.value !== v) negTextEl.value = v;
  });
}
const btnCopyNeg = $('#btnCopyNeg');
if (btnCopyNeg) {
  btnCopyNeg.addEventListener('click', async () => {
    const t = negTextEl ? (negTextEl.value.trim() || negTextOf(ST.neg)) : negTextOf(ST.neg);
    if (!t) { toast('还没有负面标签'); return; }
    try { await navigator.clipboard.writeText(t); toast('已复制负面标签'); }
    catch (e) { toast('复制失败，请手动选中'); }
  });
}
