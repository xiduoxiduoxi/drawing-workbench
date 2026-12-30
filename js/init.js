/* =========================================================================
   js/init.js — 左侧绑定、种子控制、主题、初始化与 window.WB 导出
   ========================================================================= */
'use strict';

/* ---------------------------------------------------------------- 13. 左侧绑定 */
/* 角色锁定词：只影响出图串，不进「纯 AI 串」，也不进复制/导出的 AI 结果 */
function renderCharLock() {
  const n = charLockList().length;
  const el = $('#charLockHint');
  if (el) {
    if (typeof pdMoss === 'function' && pdMoss()) {
      el.textContent = n
        ? `已锁定 ${n} 个角色锚点 · 写词必带`
        : '作为角色锚点传给 AI，写词与重写必带';
      el.title = 'MOSS 模式下作为角色锚点传给 AI（不会直接拼到 JSON 正文前）';
    } else {
      el.textContent = n
        ? `已锁定 ${n} 个词 · 出图必带`
        : '拼在最前，出图必带，不受 AI 修改';
      el.title = '固定角色词，拼在正向最前且不会被 AI 覆盖';
    }
  }
  const inp = $('#charLock');
  if (inp && inp.value !== (cfg.charLock || '')) inp.value = cfg.charLock || '';
}
$('#charLock').addEventListener('input', e => {
  cfg.charLock = e.target.value;
  if (!cfg.charLock.trim() || !activeCharId(cfg.charLock)) clearLockedChar();
  saveCfg(); renderCharLock(); renderFinal();
  if ($('#drawerChar').classList.contains('on')) renderCharGrid();
});

/* 锁定框可以像「需求」那样拖高；把拖出来的高度记住，下次打开还是这么大。
   （textarea 的 resize 不触发任何事件，只能靠 ResizeObserver 盯高度变化） */
(function lockBoxHeight() {
  const el = $('#charLock');
  if (!el) return;
  const clamp = h => Math.max(70, Math.min(520, Math.round(h)));
  if (cfg.charLockH) el.style.height = clamp(cfg.charLockH) + 'px';
  let lastHeight = el.style.height;
  let t = null;
  const onH = () => {
    /* 拖动手柄才会写入内联高度。并排时跟随需求框拉伸、切换窄屏或隐藏工作台都不应覆盖它。 */
    if (el.style.height === lastHeight) return;
    lastHeight = el.style.height;
    if (!lastHeight) return;
    const h = clamp(parseFloat(el.style.height));
    if (!h || Math.abs(h - (cfg.charLockH || 0)) < 2) return;
    cfg.charLockH = h;
    clearTimeout(t);
    t = setTimeout(saveCfg, 400);   // 拖拽过程连续触发，攒一下再写盘
  };
  if (window.ResizeObserver) {
    try { new ResizeObserver(onH).observe(el); } catch (e) { }
  }
  /* 双击框沿恢复默认高度（拖歪了不用手动找） */
  el.addEventListener('dblclick', () => {
    if (!el.style.height) return;
    el.style.height = '';
    cfg.charLockH = 0; saveCfg();
  });
})();
$('#btnCharClear').addEventListener('click', () => {
  clearLockedChar();
  cfg.charLock = ''; $('#charLock').value = ''; saveCfg(); renderCharLock(); renderFinal();
  if ($('#drawerChar').classList.contains('on')) renderCharGrid();
  toast('已清空锁定词');
});
$('#btnCharLib').addEventListener('click', () => openCharPicker(null));


const sizePresetsEl = $('#sizePresets');
if (sizePresetsEl) sizePresetsEl.addEventListener('click', e => {
  const b = e.target.closest('[data-sp]');
  if (!b) return;
  const p = SIZE_PRESETS.find(x => x.key === b.dataset.sp);
  if (p) applySizeRatio(p.rw, p.rh, p.base);
});
[['ratioW', 'w'], ['ratioH', 'h']].forEach(([id, key]) => {
  const el = $('#' + id);
  if (!el) return;
  const update = () => {
    const v = el.valueAsNumber;
    if (!Number.isSafeInteger(v) || v < 1 || v === cfg.params[key]) return;
    if (key === 'w') applySizeWH(v, cfg.params.h);
    else applySizeWH(cfg.params.w, v);
  };
  el.addEventListener('input', update);
  el.addEventListener('change', update);
  el.addEventListener('blur', () => { el.value = cfg.params[key]; });
});
const batchEl = $('#batch');
if (batchEl) {
  batchEl.addEventListener('input', e => {
    if (cfg.seedLock) { e.target.value = 1; return; }
    const v = parseInt(e.target.value, 10);
    if (!Number.isFinite(v) || v < 1) return;
    cfg.params.batch = Math.min(8, v);
    saveCfg();
  });
  batchEl.addEventListener('change', e => {
    if (cfg.seedLock) { e.target.value = 1; return; }
    const v = Math.max(1, Math.min(8, parseInt(e.target.value, 10) || cfg.params.batch || 1));
    cfg.params.batch = v;
    e.target.value = v;
    saveCfg();
    saveCfg.flush();
  });
}
$('#ckpt').addEventListener('change', e => onModelPick(e.target.value));
const clipSel = $('#clip');
if (clipSel) clipSel.addEventListener('change', e => onClipPick(e.target.value));
$('#btnModels').addEventListener('click', async () => {
  toast('读取模型列表…');
  const ok = await loadComfyMeta();
  toast(ok ? '模型已刷新' : '读取失败');
});
/* ---------------- 种子：显示 / 锁定 / 手改 ---------------- */
function seedRand() { return Math.floor(Math.random() * 1e15); }
function refreshSeedUI() {
  const inp = $('#seed'), lb = $('#btnSeedLock'), hint = $('#seedHint');
  const locked = !!cfg.seedLock;
  if (batchEl) {
    batchEl.disabled = locked;
    if (locked || document.activeElement !== batchEl) batchEl.value = genBatchCount();
  }
  if (inp) {
    /* 正在输入时不要往回写，否则光标会被顶掉 */
    if (document.activeElement !== inp) inp.value = locked || cfg.seed ? String(cfg.seed) : '';
    inp.classList.toggle('locked', locked);
  }
  if (lb) {
    lb.textContent = locked ? '🔒' : '🔓';
    lb.classList.toggle('on', locked);
    lb.title = locked ? '已锁：出图固定用这个种子（点一下解锁）' : '未锁：每次出图随机（点一下锁住当前值）';
  }
  if (hint) hint.textContent = locked ? '已锁定' : '随机';
}
function toggleSeedLock(force) {
  const next = force == null ? !cfg.seedLock : !!force;
  /* 没有种子就现取一颗，否则「锁住」等于锁了个空，下一张照样随机 */
  if (next && !cfg.seed) cfg.seed = seedRand();
  cfg.seedLock = next;
  saveCfg(); refreshSeedUI();
  toast(next ? `已锁定 seed ${cfg.seed}` : '已解锁，每次出图随机', 2200);
}
(function bindSeedUI() {
  const inp = $('#seed');
  if (inp) {
    inp.addEventListener('input', e => {
      const v = String(e.target.value).trim();
      const n = Math.floor(Number(v));
      if (v === '') { cfg.seed = 0; cfg.seedLock = false; }       /* 清空＝回到随机 */
      else if (!Number.isFinite(n) || n < 0) return;              /* 半截输入先放过 */
      else { cfg.seed = n; cfg.seedLock = true; }                 /* 手改数字＝直接锁住 */
      saveCfg(); refreshSeedUI();
    });
    inp.addEventListener('change', () => {
      if (cfg.seedLock && cfg.seed) toast(`已锁 seed ${cfg.seed}，出图固定用它`, 2000);
    });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
  }
  const lb = $('#btnSeedLock');
  if (lb) lb.addEventListener('click', () => toggleSeedLock());
  const dice = $('#btnSeedDice');
  if (dice) dice.addEventListener('click', () => {
    cfg.seed = seedRand();
    cfg.seedLock = true;      /* 抽了新种子还让它随机，等于白抽 */
    saveCfg(); refreshSeedUI();
    toast(`新 seed ${cfg.seed}（已锁定）`, 2200);
  });
})();
$$('.request-modes button').forEach(button => button.addEventListener('click', () => {
  setRequestMode(button.dataset.request);
  if (requestMode === 'follow') $('#follow').focus();
  if (requestMode === 'swap') $('#swapRequest').focus();
}));
/* 角色库借选不改锁定框。手工改动过的人物描述也不随服装选项重填。 */
(() => {
  const input = $('#swapPerson');
  let picked = null;
  function swapTags(c) {
    const tags = $('#requestSwap input[value="replace"]').checked ? c.tg : charBodyTags(c);
    const names = charTrigParts(c);
    return uniqJoin((names.length ? names : [c.en || c.name]).concat(tags));
  }
  function fillPerson() {
    if (picked) input.value = swapTags(picked).join(', ');
  }
  input.addEventListener('input', () => { picked = null; });
  $$('input[name="swapOutfit"]').forEach(el => el.addEventListener('change', fillPerson));
  $('#btnSwapLibrary').addEventListener('click', () => {
    openCharPicker(c => {
      picked = c;
      fillPerson();
      hideDrawers();
      input.focus();
    }, null, swapTags);
    $('#charSearch').focus();
  });
})();
/* 提示词操作只在交稿成功后入队；忙时保留一个主工作台中断键。 */
$('#btnGenPrompt').addEventListener('click', () => {
  if (aiBusy) {
    if (aiOwner === 'main') aiStopNow('main');
    else toast('其他界面正在使用 AI 接口，请等其完成或在对应界面中断');
    return;
  }
  genPrompt(false);
});
$('#btnFollow').addEventListener('click', () => genPrompt(true));
async function promptAndDraw(follow) {
  if (aiBusy)  { toast('正在生成提示词，等这轮跑完再点'); return; }
  await genPrompt(follow);
  if (lastPromptOk) generateImage();
}
$('#btnBoth').addEventListener('click', () => promptAndDraw(false));
$('#btnFollowBoth').addEventListener('click', () => promptAndDraw(true));
$$('#follow, #swapRequest, #swapPerson').forEach(input => input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    if (!e.repeat && !aiBusy) genPrompt(true);
  }
}));
$('#btnGenImage').addEventListener('click', () => generateImage());
$('#btnAbortAll').addEventListener('click', abortAllGen);
/* 未构建的页面没有 globalShortcuts，沿用同一套焦点分流。 */
window.addEventListener('keydown', e => {
  if (window.__WB_MODERN__ || e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.altKey ||
      e.defaultPrevented || e.isComposing || e.keyCode === 229 || mainView !== 'work' ||
      document.querySelector('.drawer.on, #lightbox.on, dialog[open]')) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;
  const focus = document.activeElement;
  const id = focus?.closest('#follow, #requestSwap') || (e.shiftKey && requestMode !== 'new') ? '#btnFollowBoth' : e.shiftKey ? '#btnBoth'
    : focus?.matches('#req, #charLock') ? '#btnGenPrompt' : '#btnGenImage';
  $(id).click();
}, true);
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  if ($('#lightbox').classList.contains('on')) return;
  if (document.querySelector('.drawer.on')) return;
  if (typeof mainView !== 'undefined' && mainView === 'comic') {
    if (typeof cmStopAll === 'function' && (cmPipeBusy || cmImgDraining)) { cmStopAll(); return; }
    if (typeof cmHelperBusy !== 'undefined' && cmHelperBusy && aiOwner === 'comic_helper') { aiStopNow('comic_helper'); return; }
    return;
  }
});

/* 风格倾向 */
const STYLES = [
  { k: '', t: '不限' }, { k: 'anime style', t: '动画' }, { k: 'photorealistic', t: '写实' },
  { k: 'illustration', t: '插画' }, { k: 'watercolor', t: '水彩' }, { k: 'film grain', t: '胶片' }
];
function renderStyle() {
  /* 左栏已不显示「风格倾向」（那排按钮被移除），有元素才渲染，别处需要时仍可复用 */
  const el = $('#styleChips');
  if (!el) return;
  el.innerHTML = STYLES.map(s =>
    `<button class="btn mini ${cfg.style === s.k ? 'primary' : ''}" data-style="${esc(s.k)}">${s.t}</button>`).join('');
}
const styleChipsEl = $('#styleChips');
if (styleChipsEl) styleChipsEl.addEventListener('click', e => {
  const b = e.target.closest('[data-style]');
  if (!b) return;
  cfg.style = b.dataset.style; saveCfg(); renderStyle();
});

/* ---------------------------------------------------------------- 14. 主题 */
function applyTheme() {
  const theme = cfg.theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  const select = $('#setTheme');
  if (select) select.value = theme;
  topbarSync.update({ theme });
}
function toggleTheme() {
  cfg.theme = cfg.theme === 'dark' ? 'light' : 'dark';
  applyTheme();
  // Commit only this field, preserving unsaved edits and the user's preset groups.
  const runtime = window.__WB_MODERN__;
  const saved = runtime ? runtime.repo.updateCfg({ theme: cfg.theme })
    : store.set('cfg', { ...store.get('cfg', {}), theme: cfg.theme });
  if (!saved) warnStoreFull();
}

/* ---------------------------------------------------------------- 15. 初始化 */
/* 从旧版 Prompt Forge（同一个 file:// 域的 localStorage）搬一次配置 */
function migrateLegacy() {
  if (store.get('migrated', 0)) return;
  // 已有现代配置时不覆盖。旧版只搬实际可用的字段，不带入面板的临时默认预设。
  try { if (localStorage.getItem('wb_cfg') !== null) return; } catch (e) { return; }
  const moved = [], ai = {}, comfy = {}, params = {};
  try {
    const old = JSON.parse(localStorage.getItem('pg_ai_cfg_v2') || 'null');
    if (old) {
      if (old.base) ai.base = old.base;
      if (old.model) ai.model = old.model;
      if (old.key) ai.key = old.key;
      if (Object.keys(ai).length) moved.push(ai.key ? 'AI Key' : 'AI');
    }
  } catch (e) {}
  try {
    const cf = JSON.parse(localStorage.getItem('pg_comfy_v1') || 'null');
    if (cf) {
      if (cf.base && /8199/.test(cf.base)) comfy.base = DEF.comfy.base;
      if (cf.sampler) comfy.sampler = cf.sampler;
      if (cf.scheduler) comfy.scheduler = cf.scheduler;
      if (Array.isArray(cf.loras) && cf.loras.length) comfy.loras = cf.loras;
      if (!Array.isArray(cf.unet) && cf.clip) comfy.clip = cf.clip;
      if (cf.steps) params.steps = cf.steps;
      if (cf.cfg != null) params.cfg = cf.cfg;
      if (Object.keys(comfy).length || Object.keys(params).length) moved.push('ComfyUI 参数');
    }
  } catch (e) {}
  if (!moved.length) return;
  Object.assign(cfg.ai, ai);
  Object.assign(cfg.comfy, comfy);
  Object.assign(cfg.params, params);
  if (!store.set('cfg', { ai, comfy, params })) { warnStoreFull(); return; }
  store.set('migrated', 1);
  setTimeout(function () { toast('已从旧版导入：' + moved.join('、'), 3600); }, 600);
}

let wbHydrating = true;
function init() {
  migrateLegacy();
  $('#drawerChar').inert = true;
  charReady = loadLocalChars().finally(() => { $('#drawerChar').inert = false; });
  applyTheme();
  if (ST.req !== undefined) $('#req').value = ST.req;
  else fillReqTpl();
  // 参数回填
  syncSizeUI();
  $('#steps').value = cfg.params.steps; $('#cfg').value = cfg.params.cfg; $('#batch').value = cfg.params.batch;
  refreshSeedUI();
  renderStyle();
  renderChips();
  renderFinal();
  renderLoraList();
  renderCharLora();
  renderTplNav();
  renderCharLock();
  if (typeof comicOnOpen === 'function') comicOnOpen();
  applyHistThumb();
  renderLogN();    // 顶栏「日志」上的条数
  renderReqHisN(); // 「需求 · 历史」上的条数
  applyMidSplit(cfg.midSplit);   // 出图 / 历史文件 的上下占比
  syncSetForm();   // 设置表单开局就与 cfg 对齐（以前要等点开设置才回填）
  // 自动探测 ComfyUI（静默）
  setTimeout(async () => {
    await adoptServedBase();
    if (wbServerOk) agentStart();
    loadHistDays();   // 同源地址确定后再扫保存目录
    if (await comfyPing(true)) loadComfyMeta();
  }, 400);
}
init();
savedPresetView = presetView();
wbHydrating = false;
// The raw Python page has no module loader. Deferred Vite entry runs before this event.
document.addEventListener('DOMContentLoaded', () => {
  const host = $('#wb-topbar-root');
  if (!host || window.__WB_MODERN__ || host.childElementCount) return;
  const labels = { work: '工作台', comic: '剧情连图', rev: '图片反推',
    char: '角色库', cfx: '生图配置', ctx: '上下文配置', set: 'AI 与设置', eng: '破甲 / 防截断', log: '日志' };
  host.innerHTML = '<div class="topbar"><div class="brand"><span class="logo"></span><div><b>绘图工作台</b><small id="libStat"></small></div></div>'
    + '<nav class="tabs">' + Object.entries(labels).map(([v, label]) =>
      '<button data-view="' + v + '">' + label + '</button>').join('') + '</nav>'
    + '<div class="wrap-comfy"><button class="status" id="comfyStatus"><span class="dot"></span><span></span></button>'
    + '<button id="btnStartComfyClean" hidden>纯净启动</button>'
    + '<button id="btnStartComfy" hidden>省内存启动</button><div class="comfy-pop" id="comfyPop">'
    + '<div class="cp-head">ComfyUI 连接<button id="btnCpClose" aria-label="关闭">×</button></div>'
    + '<div class="cp-body"><code id="cpAddr"></code><div id="cpDiag"></div><div id="cpActs"></div>'
    + '<div class="cp-tip" id="cpTip"></div></div></div></div>'
    + '<button id="btnTheme" class="icon-btn" aria-label="切换深色/浅色"></button></div>';
  const sync = () => {
    const s = topbarSync.getSnapshot();
    $('#libStat').textContent = s.charCount + ' / ' + LOCAL_CHAR_MAX + ' 角色';
    host.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === (s.activeDrawer || s.mainView)));
    $('#btnTheme').textContent = s.theme === 'dark' ? '☀' : '☾';
    $('#comfyStatus .dot').className = 'dot ' + s.comfyStatus;
    $('#comfyStatus span:last-child').textContent = s.comfyText;
    $('#comfyPop').classList.toggle('on', s.comfyPopOpen);
    const start = $('#btnStartComfy'), clean = $('#btnStartComfyClean');
    clean.hidden = !s.comfyCleanStartAvailable || s.comfyStatus === 'ok' || !!s.comfyStarting;
    start.hidden = (!s.comfyStartAvailable && !s.comfyStarting) || s.comfyStatus === 'ok';
    start.disabled = !!s.comfyStarting;
    start.textContent = s.comfyStarting || '省内存启动';
  };
  sync();
  topbarSync.subscribe(sync);
  host.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.view) openDrawerByView(b.dataset.view);
    else if (b.dataset.act) onComfyAction(b.dataset.act);
    else if (b.id === 'btnTheme') toggleTheme();
    else if (b.id === 'comfyStatus') onComfyStatusClick();
    else if (b.id === 'btnCpClose') onCpCloseClick();
    else if (b.id === 'btnStartComfy') onStartComfyClick();
    else if (b.id === 'btnStartComfyClean') onStartComfyClick('clean');
  });
}, { once: true });

window.WB = { cfg, ST, TAGS, TPLS, CHARS, searchTags, addPos, addNeg, renderChips, renderFinal,
  TOOLS, runTool, TPL_FAMILIES,
  splitTags, normTag, buildSystem, coreSystem, buildUserText, renderCtxStat, ctxActive,
  openCc, ctxEntries, ctxPresets, ctxGroup, ccParseImport, ccNormalizePreset, ccPackPreset, previewPayload,
  ctxDefText, ctxDefOn, ctxDefEntry, ctxDefSet, ctxDefEdited, renderCcList,
  ctxLibText, ctxLibTpl, ctxLibOn, ctxLibSet, ctxLibEdited, ctxFixedMeta, ccBulkSet,
  /* MOSS 词库：抽屉分页（openLib）与检索（searchMoss / mossRows / mossStat），回归脚本按它验 */
  openLib, renderLibGrid, searchMoss, mossRows, mossStat, tplSampleText, libRender,
  searchPos, posRows, posStat, posLine, POS_GROUPS, posTotal, posGroupRows,
  get libKind() { return libKind; },
  ctxPrefaceText, ctxPrefaceOn, ctxPrefaceSet, ctxPrefaceEdited, ctxAssistantMessages,
  escMixWords, GEMINI_SAFETY_BASIC, GEMINI_SAFETY_VERTEX, GEMINI_MAX_OUT,
  fillSrc, fillSlice, fillChars, aiFill,
  comfyDiagnose, comfyPing, loadComfyMeta, adoptServedBase, comfyUrl, comfyRawUrl, comfyMode, comfyIsRemote, comfyIsLocal, syncComfySrv, enumCache, saveCfg, flushSave,
  preflightWorkflow, applyPlaceholders, enumSpecOf, fmtIssues,
  charLockList, autoSaveImages, svcPost, renderImages, renderCharLock, generateImage, composeShot, composeNeg,
  toggleCharLock, charInsertList, charBodyTags, charLockText, charLockHas,
  renderCharGrid, renderCharNav, clearLockedChar,
  applyMidSplit, backfillMeta, openLightbox, closeLightbox, appendShot, clearShots,
  shotsAsItems, histItems, allHistItems, loadHistDays, renderHistFiles, histFileItems,
  // 保留旧脚本的入口，历史面板现在只显示磁盘文件。
  renderHistory: renderHistFiles, setHistMode: loadHistDays,
  shotLoras, stackLoras, backfillLoraStack, renderLbLora,
  renderLbReq, backfillReqMeta,
  /* 灯箱当前那张（回归脚本要验「历史文件从 PNG 读出的 meta」） */
  lbNow: () => lbItems[lbAt], lbItemAt: i => lbItems[i],
  logAdd, renderLog, renderLogN, setLogSel, logFilter: k => { logFilterKind = k; renderLog(); },
  /* 日志记录本身（回归脚本要验「交稿前的 <draft> 规划有没有进日志」） */
  logAiRun,
  /* 追问改写需求 + 需求历史 */
  mergeFollowIntoReq, applyReqFollow, reqHisAdd, renderReqHis, reqHisLoad, reqHisClear, reqHisSel: id => { reqHisSel = id; renderReqHis(); },
  /* 「需求」默认骨架（刷新预填，回归脚本要验） */
  REQ_TPL, fillReqTpl,
  /* 模型列表拉取（回归脚本按这几条验：清单 / 点选写入 / 清空） */
  aiFetchModelList, setAiModelValue, aiModelNameOf,
  get aiModelCache() { return AIMODEL_CACHE; },
  get reqHis() { return REQ_HIS; },
  get servedBase() { return servedBase; },
  get comfy() { return comfy; },
  get history() { return wbHistory; },
  get logs() { return LOGS; },
  cfxList, cfxCur, cfxApply, cfxStash, cfxBrief, cfxPresetsInit, cfxParseImport, cfxMenuAction, cfxMovePreset,
  cfxLoraRepair, cfxWfLoras, cfxLoraMerge, CFX_DEF_LORAS, defWorkflow, renderLoraList,
  renderLoraPicker, loraAddByName, loraCands, loraW0, loraDir, loraBase,
  charLoraActive, setCharLora, renderCharLora, renderCharLoraPicker, cfxInjectCharLora,
  syncCfxForm, renderCfxPresets, renderCfxStat, openCfx, CFX_WAI_NAME,
  CFX_UP, CFX_UP_NAME, cfxUpGraph, cfxIsUpscaleSampler,
  CFX_MOSS, CFX_MOSS_NAME, cfxMossGraph, cfxInjectFlux2,
  CFX_MOSS_SFT_ACCEL, CFX_MOSS_SFT_SLOW, CFX_MOSS_SFT_DMD, cfxMossSftGraph, cfxMossSftPreset,
  CFX_MOSS_STACK_NAME, CFX_MOSS_STACK_LORAS, cfxMossStackPreset,
  /* 写词流派（anima tag 流 / moss 自然语言流 / moss 结构化布局流） */
  pdMoss, pdSet, rulesMoss, rulesAnima, aiTools, cleanCaption, applyAiSize, renderMoss,
  ctxCurType, ctxNamesOf, ctxPresetType, syncCcForm,
  rulesMossJson, rulesMossJsonRev, finishToolRewrite, finishBlockRewrite, rewriteFeedbackText, mossJson, mossJsonOf, mossSendText, mossPickCaption, mossTextCaption, ctxMossJsonBuild, ctxMossJsonCreate,
  MOSS_JSON_LABELS,
  /* 交稿正文的宽松修复（回归脚本按它验：围栏 / 尾逗号 / bbox / label / 截断） */
  mossCapFix,
  /* MOSS 底稿引擎（规则拼底稿 + 受限润色 + 负向双语自适应） */
  mossLib, mossDraft, mossGuard, mossNeg, mossNegFlip, mossChars, mossPool, mossLook,
  mossLang, mossPolishSys, mossCharIndex, mossCfg,
  /* 一次到位那条链（生成时自动跑）：取正文 / 体检 / 负向数组 */
  mossCapBad, mossNegList, mossNegMerge,
  /* CKPT 兼容（Anima 那批 ckpt 其实只是纯 DiT 权重，要补挂 CLIP/VAE） */
  selMode, ckptSplit, ckptInfo, ckptProbe, resolveClipVae, usageText, applyModelSel,
  renderModelSelects, renderClipSelects, onModelPick, onClipPick, onStepsCfgEdit,
  SIZE_PRESETS, sizeToRatio, sizeSnapRatio, syncSizeUI, applySizeRatio, applySizeWH, applySizeRatioFromWH, currentSize,
  injectWorkflow, cfxSyncModelNode, cfxPatchCkptClipVae, wfModelTip,
  /* 反截断与输入混淆 */
  aiAnti, syncAiAnti, aiPresetStash, aiPresetApply, aiPresetList, aiPresetsInit, aiPresetCur,
  /* 破甲 / 防截断：引擎预设（创世回廊 v8 / 小猫之神） */
  engPresetsInit, engPresetList, engPresetCur, engApply, engStash, engBuild, engBuildGenesis, engCurName, engMeowOn,
  engGenesisOn, engGenesisCorridorOn, engSyncUi, engSyncMeow, engSyncGenesis, parsePartialArgs,
  ENG_KIND_NAME, MEOW_DEF, GENESIS_DEF, genesisNorm, CORRIDOR_READ_TOOLS,
  genesisThinkTier, applyGenesisThinkGemini, applyGenesisThinkOpenAI,
  aiMix, aiMixMode, antiOn, ctxHeadFill, ctxFillMarkers,
  hexEncode, escBodyText, aiBody, jsonRepair, jsonClose, stitchJson, antiParseArgs, camouflageHistory,
  aiAntiNorm, aiFillNorm, logSysText, ctxCurPreset,
  syncAiSec, FILL_LIB, chatWithTools, aiCall, aiRelayHit, aiIsLocalBase,
  /* 思考强度：跟接口预设绑，两套协议字段不同（reasoning_effort / thinkingBudget / thinkingLevel） */
  aiThink, aiThinkLevel, aiThinkNorm, thinkParamText, thinkParamTextFor, syncAiThink, applyThinkGemini, applyThinkOpenAI,
  THINK_SKIP, thinkGuardRetry, thinkBadSet, thinkPickLevel, thinkWireLv, THINK_LV_BAD,
  /* Gemini 三条通道（express / 标准 Vertex / AI Studio）的端点拼装，回归脚本按它验 */
  geminiUrl, geminiHost, geminiContents, geminiPartsOf, aiKind,
  /* Gemini 接入方式（快速模式 / 完整版本）：回归脚本要拿这几个验端点与凭据解析 */
  aiAuth, aiKindFix, geminiSaUrl, geminiSaCreds, geminiProject, geminiRegion, gsaToken, syncAiSa,
  /* 图片反推与深度重写（回归脚本要验：读图 / 多轮对话内重写 / 原稿切换） */
  revOpen, revGo, revLoadSrc, revLoadFile, revUserText, revJsonOf, revShowJson, revClear, revApplySize,
  rewriteBuildHistory, rewritePrompt, rewriteToggleVer, rewriteResetVer, revRewrite, revRewriteToggleVer, revRewriteResetVer,
  rwVer: () => rwVer, revRwVer: () => revRwVer,
  revImg: () => revImg, revOut: () => revOutJson,
  /* 正文里的工具调用回收（robin 反代那种「把 finish 写进正文」的返回） */
  pickTextCall,
  /* 4C：模型速选的通道体检（Carbon 无免费档 / 赠金不覆盖 AI Studio / 4 系只在 global·us·eu） */
  syncAiModelWarn, applyAiKindUi,
  syncAiFields, aiPresetPack, aiTestHint,
  /* 剧情连图 */
  COMIC, CM_MALE_RULES, CM_WEAR_OPTS, CM_MAX_RECS,
  setMainView, comicOnOpen, openCharPicker,
  cmCurrentSize, cmSyncSizeUI, cmApplySizeRatio,
  cmCharLoraActive, cmSetCharLora, cmRenderCharLora, cmRenderCharLoraPicker,
  cmLoadRecords, cmSyncRecord, cmOpenRecords, cmLoadRecord, cmNewStory, cmDeleteRecord,
  cmFolderName, cmPanelFileStem, cmExportImages,
  cmAddChar, cmAddCharFromLib, cmAddPanel, cmRunPipeline, cmStopAll, cmEnqueueImg, cmRunOnePanel,
  cmGenPromptOne, cmGenImageOne, cmBuildPromptUser, cmBuildCompileHistory, cmPromptSummary, cmHelperSystem, cmHelperUser,
  cmCompilerSystem, cmAiOutline, cmAiLockChars, cmAiStoryboard, cmAiNextBatch,
  cmOverrideOf, cmRenderAiOpts, cmNegForPrompt, cmOpenLightbox, cmExportTxt, cmExportMd, saveComic,
  comfyRunOne, comfyAbortCurrent };
/* 保持旧版 WB 的枚举契约，队列操作通过属性直接调用。 */
Object.defineProperties(window.WB, {
  LOCAL_CHAR_MAX: { value: LOCAL_CHAR_MAX }, localChars: { value: localChars },
  loadLocalChars: { value: loadLocalChars }, saveLocalChars: { value: saveLocalChars },
  activeCharId: { value: activeCharId }, parseCharLock: { value: parseCharLock },
  recordGeneratedCharacter: { value: recordGeneratedCharacter }, searchChars: { value: searchChars },
  charMatches: { value: charMatches }, openCharEditor: { value: openCharEditor },
  abortGen: { value: abortGen }, abortAllGen: { value: abortAllGen },
  cancelGenJob: { value: cancelGenJob }, genQueueState: { value: genQueueState }
});
