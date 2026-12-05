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
    el.textContent = n
      ? `已锁定 ${n} 个词 · 出图必带`
      : '拼在最前，出图必带，不受 AI 修改';
    el.title = '固定角色词，拼在正向最前且不会被 AI 覆盖';
  }
  const inp = $('#charLock');
  if (inp && inp.value !== (cfg.charLock || '')) inp.value = cfg.charLock || '';
  syncCharTools();
}
$('#charLock').addEventListener('input', e => { cfg.charLock = e.target.value; saveCfg(); renderCharLock(); renderFinal(); });

/* 锁定框可以像「需求」那样拖高；把拖出来的高度记住，下次打开还是这么大。
   （textarea 的 resize 不触发任何事件，只能靠 ResizeObserver 盯高度变化） */
(function lockBoxHeight() {
  const el = $('#charLock');
  if (!el) return;
  const clamp = h => Math.max(70, Math.min(520, Math.round(h)));
  if (cfg.charLockH) el.style.height = clamp(cfg.charLockH) + 'px';
  let t = null, skip = 1;   /* 跳过「初始尺寸」这类程序造成的回调，只记用户拖出来的高度 */
  const onH = () => {
    if (skip > 0) { skip--; return; }
    const h = clamp(el.getBoundingClientRect().height);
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
    skip++;
    el.style.height = '';
    cfg.charLockH = 0; saveCfg();
  });
})();
$('#btnCharClear').addEventListener('click', () => {
  cfg.charLock = ''; $('#charLock').value = ''; saveCfg(); renderCharLock(); renderFinal();
  if ($('#drawerChar').classList.contains('on')) renderCharGrid();
  toast('已清空锁定词');
});
$('#btnCharLib').addEventListener('click', () => {
  renderCharNav(); renderCharGrid(); showDrawer('#drawerChar');
  toast(charMode() === 'lock'
    ? '点角色 = 写进上面的「锁定角色」框（出图必带）；再点一次取消'
    : '当前是「加入正向」模式；要固定角色请切到「加入锁定词」', 4200);
});


/* 随机组合：打开即摇一组；改任何条件都立刻重摇，看到的就是要出的 */
$('#btnRndOpen').addEventListener('click', () => {
  syncRndForm();
  if (RND.list.length) renderRnd(); else rndRoll();
  showDrawer('#drawerRnd');
});
$('#btnRndRoll').addEventListener('click', () => { if (genBusy) { toast('正在出图中，摇出来的新组合下一轮再用'); } rndRoll(); });
$('#rndGender').addEventListener('click', e => {
  const b = e.target.closest('button[data-g]');
  if (!b) return;
  cfg.rnd.gender = b.dataset.g;
  saveCfg(); syncRndForm(); rndRoll();
});
$('#rndN').addEventListener('input', e => {
  cfg.rnd.n = Math.max(1, Math.min(24, Math.round(+e.target.value || 1)));
  saveCfg();
});
$('#rndN').addEventListener('change', () => { syncRndForm(); rndRoll(); });
$('#rndPop').addEventListener('change', e => { cfg.rnd.pop = +e.target.value || 0; saveCfg(); rndRoll(); });
['rndMatch', 'rndSingle', 'rndLook'].forEach(id => {
  $('#' + id).addEventListener('change', e => {
    if (id === 'rndMatch') cfg.rnd.match = e.target.checked;
    if (id === 'rndSingle') cfg.rnd.single = e.target.checked;
    if (id === 'rndLook') cfg.rnd.look = e.target.checked;
    saveCfg(); rndRoll();
  });
});
$('#rndList').addEventListener('click', e => {
  const lk = e.target.closest('[data-rnd-lock]');
  if (lk) { rndLock(+lk.dataset.i, lk.dataset.rndLock); return; }
  const b = e.target.closest('[data-rnd-fill]');
  if (b) rndFill(+b.dataset.rndFill);
});
$('#btnRndLockClear').addEventListener('click', () => {
  let k = 0;
  RND.list.forEach(c => { if (c.lockChar || c.lockTpl) k++; c.lockChar = false; c.lockTpl = false; });
  renderRnd();
  if (k) toast(`已解除 ${k} 行的锁定（当前组合不变）`, 2600);
});

/* 特征筛选：输入补全 + 常用 chip + 全部/任一 */
$('#rndFeatInput').addEventListener('input', () => { featSugAt = 0; renderFeatSug(); });
$('#rndFeatInput').addEventListener('focus', () => renderFeatSug());
$('#rndFeatInput').addEventListener('blur', () => setTimeout(hideFeatSug, 140));
$('#rndFeatInput').addEventListener('keydown', e => {
  const items = $$('#rndFeatSug .fi');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!items.length) return;
    e.preventDefault();
    featSugAt = (featSugAt + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((el, i) => el.classList.toggle('cur', i === featSugAt));
    items[featSugAt].scrollIntoView({ block: 'nearest' });
    return;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    const cur = $('#rndFeatSug .fi.cur') || items[0];
    if (cur) featAdd(cur.dataset.featAdd);
    else if (e.target.value.trim()) featAdd(e.target.value);
    return;
  }
  if (e.key === 'Escape') hideFeatSug();
});
/* mousedown 而不是 click：input 的 blur 会把下拉先收掉，click 就落空了 */
$('#rndFeatSug').addEventListener('mousedown', e => {
  const it = e.target.closest('[data-feat-add]');
  if (!it) return;
  e.preventDefault();
  featAdd(it.dataset.featAdd);
});
$('#rndFeatQuick').addEventListener('click', e => {
  const b = e.target.closest('[data-feat-toggle]');
  if (b) featToggle(b.dataset.featToggle);
});
$('#rndFeatPicked').addEventListener('click', e => {
  const b = e.target.closest('[data-feat-del]');
  if (b) featDel(b.dataset.featDel);
});
$('#rndFeatMode').addEventListener('click', e => {
  const b = e.target.closest('button[data-m]');
  if (!b) return;
  cfg.rnd.featMode = b.dataset.m;
  saveCfg(); renderFeat(); rndRoll();
});
$('#btnRndFeatClear').addEventListener('click', () => {
  if (!featTags().length) return;
  cfg.rnd.feat = [];
  saveCfg(); renderFeat(); rndRoll();
  toast('已清空特征筛选', 2000);
});
$('#btnRndFill').addEventListener('click', () => rndFill(0));
$('#btnRndGo').addEventListener('click', rndGo);

const sizePresetsEl = $('#sizePresets');
if (sizePresetsEl) sizePresetsEl.addEventListener('click', e => {
  const b = e.target.closest('[data-sp]');
  if (!b) return;
  const p = SIZE_PRESETS.find(x => x.key === b.dataset.sp);
  if (p) applySizeRatio(p.rw, p.rh, p.base);
});
[['ratioW', 'rw'], ['ratioH', 'rh'], ['ratioBase', 'rbase']].forEach(([id, key]) => {
  const el = $('#' + id);
  if (!el) return;
  el.addEventListener('input', e => {
    const v = parseFloat(e.target.value);
    if (!isFinite(v) || v <= 0) return;
    cfg.params[key] = v;
    syncSizeUI();
    saveCfg();
  });
  el.addEventListener('change', e => {
    const v = Math.max(1, Math.round(parseFloat(e.target.value) || cfg.params[key] || 1));
    cfg.params[key] = v;
    e.target.value = v;
    syncSizeUI();
    saveCfg();
  });
});
['steps', 'cfg', 'batch'].forEach(k => {
  const sync = e => { cfg.params[k] = +e.target.value; saveCfg(); };
  ['input', 'change'].forEach(ev => $('#' + k).addEventListener(ev, sync));
});
$('#ckpt').addEventListener('change', e => onModelPick(e.target.value));
const clipSel = $('#clip');
if (clipSel) clipSel.addEventListener('change', e => onClipPick(e.target.value));
$('#btnModels').addEventListener('click', async () => {
  toast('读取模型列表…');
  const ok = await loadComfyMeta();
  toast(ok ? '模型已刷新' : '读取失败');
});
/* ---------------- 种子：显示 / 锁定 / 手改 ----------------
   左栏「出图参数」里的 #seed 是唯一入口，中间栏那颗 #btnLockSeed 只是快捷开关，
   两处文案都由 refreshSeedUI() 统一刷新，不会出现一个说锁了一个说没锁。 */
function seedRand() { return Math.floor(Math.random() * 1e15); }
function refreshSeedUI() {
  const inp = $('#seed'), lb = $('#btnSeedLock'), top = $('#btnLockSeed'), hint = $('#seedHint');
  const locked = !!cfg.seedLock;
  if (inp) {
    /* 正在输入时不要往回写，否则光标会被顶掉 */
    if (document.activeElement !== inp) inp.value = cfg.seed ? String(cfg.seed) : '';
    inp.classList.toggle('locked', locked);
  }
  if (lb) {
    lb.textContent = locked ? '🔒' : '🔓';
    lb.classList.toggle('on', locked);
    lb.title = locked ? '已锁：出图固定用这个种子（点一下解锁）' : '未锁：每次出图随机（点一下锁住当前值）';
  }
  if (hint) hint.textContent = locked ? (cfg.seed ? '已锁定' : '下张锁定') : '随机';
  if (top) top.textContent = locked ? '🔒 已锁' : '🔒 未锁';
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
$('#btnLockSeed').addEventListener('click', () => toggleSeedLock());
$('#btnSyncPrompt').addEventListener('click', () => {
  if (!composeShot()) { toast('还没有提示词'); return; }
  toast('出图会直接用右栏的最终提示词');
});
/* 选词中这颗按钮就是中断键（跟「出图 / ■ 中断」同一套语义）：忙的时候点它＝立刻掐掉这一轮 */
$('#btnGenPrompt').addEventListener('click', () => { if (aiBusy) { aiStopNow(); return; } genPrompt(false); });
$('#btnFollow').addEventListener('click', () => genPrompt(true));
$('#follow').addEventListener('keydown', e => { if (e.key === 'Enter') genPrompt(true); });
/* 出图/中断同一颗按钮：出图中点它就是中断；Esc 也能中断（灯箱、抽屉开着时不抢键） */
$('#btnGenImage').addEventListener('click', () => { if (genBusy) abortGen(); else generateImage(); });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !genBusy) return;
  if ($('#lightbox').classList.contains('on')) return;
  if (document.querySelector('.drawer.on')) return;
  abortGen();
});
/* 选词 + 出图：只认「这一轮真的交稿了」，不再看 ST.pos.length。
   MOSS 流派正文在 ST.caption（ST.pos 会被清成 []），旧判断必然跳过出图；
   Anima 流派里 AI 失败 / 中断 / 重写被打回时 ST.pos 还是旧值，旧判断要么静默不出、要么拿上一轮的词出图。 */
$('#btnBoth').addEventListener('click', async () => {
  if (genBusy) { toast('正在出图中：先等这轮跑完，或点「■ 中断」'); return; }
  if (aiBusy)  { toast('正在生成提示词，等这轮跑完再点'); return; }
  await genPrompt(false);
  if (!lastPromptOk) { toast('选词没成功交稿，这轮没出图（看左栏提示）', 3600); return; }
  if (genBusy) { toast('出图已在跑，这轮不重复提交'); return; }
  if (!composeShot().trim()) { toast('提示词是空的，这轮没出图'); return; }
  generateImage();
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
  document.documentElement.setAttribute('data-theme', cfg.theme === 'dark' ? 'dark' : 'light');
}
$('#btnTheme').addEventListener('click', () => {
  cfg.theme = cfg.theme === 'dark' ? 'light' : 'dark';
  applyTheme(); saveCfg();
});

/* ---------------------------------------------------------------- 15. 初始化 */
/* 从旧版 Prompt Forge（同一个 file:// 域的 localStorage）搬一次配置 */
function migrateLegacy() {
  if (store.get('migrated', 0)) return;
  let moved = [];
  try {
    const ai = JSON.parse(localStorage.getItem('pg_ai_cfg_v2') || 'null');
    if (ai) {
      if (ai.base && !cfg.ai.base) cfg.ai.base = ai.base;
      if (ai.model && (!cfg.ai.model || cfg.ai.model === DEF.ai.model)) cfg.ai.model = ai.model;
      if (ai.key && !cfg.ai.key) { cfg.ai.key = ai.key; moved.push('AI Key'); }
    }
  } catch (e) {}
  try {
    const cf = JSON.parse(localStorage.getItem('pg_comfy_v1') || 'null');
    if (cf) {
      if (cf.base && /8199/.test(cf.base)) cfg.comfy.base = 'http://127.0.0.1:8188';
      if (cf.sampler) cfg.comfy.sampler = cf.sampler;
      if (cf.scheduler) cfg.comfy.scheduler = cf.scheduler;
      if (Array.isArray(cf.loras) && cf.loras.length) cfg.comfy.loras = cf.loras;
      if (Array.isArray(cf.unet) === false && cf.clip) cfg.comfy.clip = cf.clip;
      if (cf.steps) cfg.params.steps = cf.steps;
      if (cf.cfg) cfg.params.cfg = cf.cfg;
      moved.push('ComfyUI 参数');
    }
  } catch (e) {}
  store.set('migrated', 1);
  if (moved.length) { saveCfg(); setTimeout(function () { toast('已从旧版导入：' + moved.join('、'), 3600); }, 600); }
}

function init() {
  migrateLegacy();
  applyTheme();
  fillReqTpl();    // 需求框预填默认骨架（空的时候才填）
  // 参数回填
  syncSizeUI();
  $('#steps').value = cfg.params.steps; $('#cfg').value = cfg.params.cfg; $('#batch').value = cfg.params.batch;
  refreshSeedUI();
  renderStyle();
  renderChips();
  renderFinal();
  renderLoraList();
  renderTplNav();
  renderCharLock();
  setHistMode(histMode, true);   // 记住上次的历史视图；磁盘扫描等本地服务地址确定后再做
  renderLogN();    // 顶栏「日志」上的条数
  renderReqHisN(); // 「需求 · 历史」上的条数
  applyMidSplit(cfg.midSplit);   // 出图 / 本次历史 的上下占比
  syncSetForm();   // 设置表单开局就与 cfg 对齐（以前要等点开设置才回填）
  saveCfg();       // 首次运行也落一份，避免「本地没有配置」的空白状态
  // 自动探测 ComfyUI（静默）
  setTimeout(async () => {
    await adoptServedBase();
    if (histMode === 'files') loadHistDays();   // 同源地址确定后再扫保存目录
    if (await comfyPing(true)) loadComfyMeta();
  }, 400);
}
init();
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
  toggleCharLock, charInsertList, charBodyTags, charFill, charLockHas,
  renderCharGrid, renderCharNav, charMode,
  applyMidSplit, backfillMeta, openLightbox, closeLightbox, appendShot, clearShots,
  shotsAsItems, histItems, allHistItems, renderHistory,
  setHistMode, loadHistDays, renderHistFiles, histFileItems,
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
  RND, rndRoll, rndLock, charPoolOf, featTags, featAdd, featToggle, renderFeat,
  cfxList, cfxCur, cfxApply, cfxStash, cfxBrief, cfxPresetsInit, cfxParseImport, cfxMenuAction, cfxMovePreset,
  cfxLoraRepair, cfxWfLoras, cfxLoraMerge, CFX_DEF_LORAS, defWorkflow, renderLoraList,
  renderLoraPicker, loraAddByName, loraCands, loraW0, loraDir, loraBase,
  syncCfxForm, renderCfxPresets, renderCfxStat, openCfx, CFX_WAI_NAME,
  CFX_UP, CFX_UP_NAME, cfxUpGraph, cfxIsUpscaleSampler,
  CFX_MOSS, CFX_MOSS_NAME, cfxMossGraph, cfxInjectFlux2,
  CFX_MOSS_SFT_ACCEL, CFX_MOSS_SFT_SLOW, CFX_MOSS_SFT_DMD, cfxMossSftGraph, cfxMossSftPreset,
  CFX_MOSS_STACK_NAME, CFX_MOSS_STACK_LORAS, cfxMossStackPreset,
  /* 写词流派（anima tag 流 / moss 自然语言流 / moss 结构化布局流） */
  pdMoss, pdSet, rulesMoss, rulesAnima, aiTools, cleanCaption, applyAiSize, renderMoss,
  ctxCurType, ctxNamesOf, ctxPresetType, syncCcForm,
  rulesMossJson, mossJson, mossJsonOf, mossSendText, mossPickCaption, mossTextCaption, ctxMossJsonBuild, ctxMossJsonCreate,
  MOSS_JSON_LABELS,
  /* 交稿正文的宽松修复（回归脚本按它验：围栏 / 尾逗号 / bbox / label / 截断） */
  mossCapFix,
  /* MOSS 底稿引擎（规则拼底稿 + 受限润色 + 负向双语自适应） */
  mossLib, mossDraft, mossGuard, mossNeg, mossNegFlip, mossChars, mossPool, mossLook,
  mossLang, mossPolishSys, mossCharIndex, mossCfg,
  /* 一次到位那条链（生成时自动跑）：取正文 / 体检 / 负向数组 */
  mossCapBad, mossNegList,
  /* CKPT 兼容（Anima 那批 ckpt 其实只是纯 DiT 权重，要补挂 CLIP/VAE） */
  selMode, ckptSplit, ckptInfo, ckptProbe, resolveClipVae, usageText, applyModelSel,
  renderModelSelects, renderClipSelects, onModelPick, onClipPick,
  SIZE_PRESETS, sizeToRatio, sizeSnapRatio, syncSizeUI, applySizeRatio, applySizeWH, applySizeRatioFromWH, currentSize,
  injectWorkflow, cfxSyncModelNode, cfxPatchCkptClipVae, wfModelTip,
  /* 反截断与输入混淆 */
  aiAnti, syncAiAnti, aiPresetStash, aiPresetApply, aiPresetList, aiPresetsInit, aiPresetCur,
  /* 破甲 / 防截断：引擎预设（创世回廊 / 小猫之神） */
  engPresetsInit, engPresetList, engPresetCur, engApply, engStash, engBuild, engCurName, engMeowOn,
  engSyncUi, engSyncMeow, parsePartialArgs, ENG_KIND_NAME, MEOW_DEF,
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
  /* 图片反推（回归脚本要验：读图 → 多模态 user 消息 → 同一套 chatWithTools） */
  revOpen, revGo, revLoadSrc, revLoadFile, revUserText, revJsonOf, revShowJson, revClear, revApplySize,
  revImg: () => revImg, revOut: () => revOutJson,
  /* 正文里的工具调用回收（robin 反代那种「把 finish 写进正文」的返回） */
  pickTextCall,
  /* 4C：模型速选的通道体检（Carbon 无免费档 / 赠金不覆盖 AI Studio / 4 系只在 global·us·eu） */
  syncAiModelWarn, applyAiKindUi,
  syncAiFields, aiPresetPack, aiTestHint };
