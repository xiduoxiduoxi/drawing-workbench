/* =========================================================================
   js/drawers.js — 词库 / 模板 / 角色抽屉、抽屉控制与选词操作
   ========================================================================= */
'use strict';

/* ---------------------------------------------------------------- 5. 词库抽屉 */
let libMode = 'add';       // add | addneg
let libKind = 'tags';      // tags＝tags.js（4619 条 ÷ 36 类，喂 search_tags）｜ moss＝mosslib（18024 条 ÷ 7 组 + 3029 角色外观，喂底稿 / search_moss）
let libCat = '';
let libOnlySelected = false;

function scoreTag(t, q) {
  if (!q) return 1;
  const en = t.en, zh = t.zh || '';
  let s = 0;
  if (en === q) s = 200; else if (en.startsWith(q)) s = 120; else if (en.indexOf(q) >= 0) s = 80;
  if (zh) {
    if (zh === q) s = Math.max(s, 190);
    else if (zh.indexOf(q) >= 0) s = Math.max(s, 110);
  }
  if (!s) {
    q.split(/\s+/).filter(Boolean).forEach(p => { if (p.length >= 2 && en.indexOf(p) >= 0) s += 12; });
  }
  return s;
}
function searchTags(q, cat, limit, allowNsfw) {
  const Q = uniqKey(q || '');
  const out = [];
  for (const t of TAGS) {
    if (cat && t.cat !== cat) continue;
    if (!allowNsfw && t.nsfw) continue;
    const s = scoreTag(t, Q);
    if (s > 0) out.push([s, t]);
  }
  out.sort((a, b) => b[0] - a[0] || a[1].en.length - b[1].en.length);
  return out.slice(0, limit || 60).map(x => x[1]);
}
function searchChars(q, limit) {
  const Q = uniqKey(q || '');
  if (!Q) return [];
  return CHARS.filter(c => {
    const hay = (c.name + ' ' + c.tag + ' ' + c.zh + ' ' + c.game).toLowerCase();
    return hay.indexOf(Q) >= 0 || Q.split(/\s+/).some(p => p.length > 1 && hay.indexOf(p) >= 0);
  }).slice(0, limit || 20);
}

function renderLibNav() {
  const nav = $('#libNav');
  if (libKind === 'pos') {
    if (!posLib() || !posLib().g) { nav.innerHTML = '<div class="empty">体位库没加载（data/positions.js）</div>'; return; }
    const rows = [`<button data-cat="" class="${libCat === '' ? 'on' : ''}">全部<span class="n">${posTotal()}</span></button>`];
    posGroupRows().forEach(o => {
      rows.push(`<button data-cat="${o.g}" class="${libCat === o.g ? 'on' : ''}" title="查这一类：${o.n} 条">${o.g}<span class="n">${o.n}</span></button>`);
    });
    nav.innerHTML = rows.join('');
    return;
  }
  if (libKind === 'moss') {
    if (!mossLib() || !mossLib().g) { nav.innerHTML = '<div class="empty">MOSS 词库没加载（data/mosslib.js）</div>'; return; }
    const rows = [`<button data-cat="" class="${libCat === '' ? 'on' : ''}">全部<span class="n">${mossTotal()}</span></button>`];
    mossGroupRows().forEach(o => {
      /* 风格组里是 masterpiece / best quality 这类质量词，MOSS 流派明令禁止，标出来免得误点 */
      const warn = o.g === '风格' ? ' ⚠' : '';
      const tip = o.g === '风格' ? '质量词 / 画师词组：MOSS 流派禁查、禁写，只在这里备查' : `查这一组：${o.n} 条`;
      rows.push(`<button data-cat="${o.g}" class="${libCat === o.g ? 'on' : ''}" title="${tip}">${o.g}${warn}<span class="n">${o.n}</span></button>`);
    });
    nav.innerHTML = rows.join('');
    return;
  }
  const counts = new Map();
  TAGS.forEach(t => counts.set(t.cat, (counts.get(t.cat) || 0) + 1));
  const rows = [`<button data-cat="" class="${libCat === '' ? 'on' : ''}">全部<span class="n">${TAGS.length}</span></button>`];
  CAT_ORDER.forEach(g => {
    const cs = usedCats.filter(c => c.group === g);
    if (!cs.length) return;
    rows.push(`<div style="font-size:10.5px;color:var(--faint);padding:8px 9px 3px">${g}</div>`);
    cs.forEach(c => rows.push(`<button data-cat="${c.id}" class="${libCat === c.id ? 'on' : ''}">${c.icon} ${esc(c.name)}<span class="n">${counts.get(c.id) || 0}</span></button>`));
  });
  nav.innerHTML = rows.join('');
}
function chipHtml(t) {
  const sel = ST.pos.indexOf(t.en) >= 0 || ST.neg.indexOf(t.en) >= 0;
  const zh = t.zh || (t.zhAlt || '');
  return `<button class="t ${t.nsfw ? 'nsfw' : ''} ${sel ? 'on' : ''}" data-tag="${esc(t.en)}" title="${esc(t.en)}${zh ? ' ｜ ' + esc(zh) : ''}">
    <code>${esc(t.en)}</code>${zh ? `<span>${esc(zh)}</span>` : ''}</button>`;
}
/* MOSS 词条的卡片：英文在上（写进 caption 的就是它），中文在下（只帮你认语义）。
   角色组点一下是「加进角色锁定」，其余组点一下是「加进正向」→ 底稿会把它拼进句子。 */
function mossChipHtml(r) {
  const en = normTag(r.en);
  const locked = r.g === '角色'
    ? charLockList().some(t => uniqKey(t) === uniqKey(en))
    : (ST.pos.some(x => uniqKey(x) === uniqKey(en)) || ST.neg.some(x => uniqKey(x) === uniqKey(en)));
  const look = r.g === '角色' ? mossCharLook(r.zh) : '';
  const tip = `${r.g} ｜ ${r.zh}${look ? ' ｜ 外观：' + look : ''}` + (r.g === '角色' ? '（点击＝加入角色锁定）' : '（点击＝加入正向）');
  /* 库里英文存下划线，界面上一律空格：caption 里本来就不许用下划线 tag */
  return `<button class="t ${r.nsfw ? 'nsfw' : ''} ${locked ? 'on' : ''}" data-mtag="${esc(en)}" data-mgroup="${esc(r.g)}" title="${esc(tip)}">
    <code>${esc(en)}</code><span>${esc(r.zh)}</span></button>`;
}
function renderLibGrid() {
  const q = $('#libSearch').value.trim();
  const allow = $('#libNsfw').checked;
  if (libKind === 'pos') { renderPosGrid(q); return; }
  if (libKind === 'moss') { renderMossGrid(q, allow); return; }
  let list;
  if (q) list = searchTags(q, libCat, 400, allow);
  else {
    list = TAGS.filter(t => (!libCat || t.cat === libCat) && (allow || !t.nsfw));
    if (libOnlySelected) list = list.filter(t => ST.pos.indexOf(t.en) >= 0 || ST.neg.indexOf(t.en) >= 0);
    list = list.slice(0, 600);
  }
  if (libOnlySelected) list = list.filter(t => ST.pos.indexOf(t.en) >= 0 || ST.neg.indexOf(t.en) >= 0);
  const cap = q ? 400 : 600;
  const shown = list.slice(0, cap);
  $('#libCount').textContent = `${list.length} 条` + (list.length > cap ? `（显示前 ${cap}）` : '');
  $('#libGrid').innerHTML = shown.length
    ? `<div class="tagcell">${shown.map(chipHtml).join('')}</div>`
    : '<div class="empty">没有匹配的标签</div>';
}
/* 体位卡片：英文在上（模型要写成句子的就是它），中文 + 分类 + 标签在下——
   分类和标签是唯一能说明「这个体位怎么摆」的东西，名字本身往往只是比喻。 */
function posChipHtml(r) {
  const en = normTag(r.en);
  const on = ST.pos.some(x => uniqKey(x) === uniqKey(en)) || ST.neg.some(x => uniqKey(x) === uniqKey(en));
  const sub = [r.zh, r.g].concat(r.tags.slice(0, 3)).join(' · ');
  const tip = `${r.en} ｜ ${r.zh} ｜ ${r.g}`
    + (r.tags.length ? ` ｜ ${r.tags.join(', ')}` : '')
    + (r.level ? ` ｜ 难度 ${posLevelZh(r.level)}` : '')
    + '（点击＝加入正向）';
  return `<button class="t nsfw ${on ? 'on' : ''}" data-ptag="${esc(en)}" title="${esc(tip)}">
    <code>${esc(en)}</code><span>${esc(sub)}</span></button>`;
}
function renderPosGrid(q) {
  let list = q ? searchPos(q, libCat, 400) : posRows(libCat);
  if (libOnlySelected) list = list.filter(r => ST.pos.some(t => uniqKey(t) === uniqKey(r.en)));
  const cap = q ? 400 : 600;
  const shown = list.slice(0, cap);
  $('#libCount').textContent = `${list.length} 条` + (list.length > cap ? `（显示前 ${cap}）` : '');
  $('#libGrid').innerHTML = shown.length
    ? `<div class="tagcell">${shown.map(posChipHtml).join('')}</div>`
    : `<div class="empty">${posLib() ? '没有匹配的体位' : '体位库没加载（data/positions.js 是否引入？）'}</div>`;
}
function renderMossGrid(q, allow) {
  let list = q ? searchMoss(q, libCat, 400) : mossRows(libCat);
  if (!allow) list = list.filter(r => !r.nsfw);
  if (libOnlySelected) list = list.filter(r => {
    const k = uniqKey(r.en);
    return r.g === '角色' ? charLockList().some(t => uniqKey(t) === k) : ST.pos.some(t => uniqKey(t) === k);
  });
  const cap = q ? 400 : 600;
  const shown = list.slice(0, cap);
  $('#libCount').textContent = `${list.length} 条` + (list.length > cap ? `（显示前 ${cap}）` : '');
  $('#libGrid').innerHTML = shown.length
    ? `<div class="tagcell">${shown.map(mossChipHtml).join('')}</div>`
    : `<div class="empty">${mossLib() ? '没有匹配的词条' : 'MOSS 词库没加载（data/mosslib.js 是否引入？）'}</div>`;
}
/* 抽屉头随库切换：标题、说明、搜索框提示都跟着换 */
function syncLibHead() {
  const moss = libKind === 'moss';
  const pos = libKind === 'pos';
  $('#libTitle').textContent = moss ? 'MOSS 词库' : pos ? '体位库' : (libMode === 'addneg' ? '选负面标签' : '选正向标签');
  $('#libMode').textContent = moss
    ? '点词条加进正向 · 点角色加进角色锁定'
    : pos
      ? '点条目加入正向（附带分类信息供 AI 写入画面动作）'
      : (libMode === 'addneg' ? '点击即加入负面' : '点击即加入正向');
  $('#libKindDesc').textContent = moss
    ? (mossLib() ? `${mossTotal()} 条中英对照词条 · ${Object.keys((mossLib().c) || {}).length} 个角色外观` : '未加载')
    : pos
      ? (posLib() ? `${posTotal()} 条体位 · ${posGroupRows().length} 类中英对照` : '未加载')
      : `${TAGS.length} 条中英对照标签`;
  $('#libSearch').placeholder = moss
    ? '搜中文或英文，例如 双马尾 / twintail / 花束 / 巫女服'
    : pos
      ? '搜中文或英文，例如 后入 / 骑乘 / wheelbarrow / zombie'
      : '搜英文或中文，例如 silver hair / 银发 / 奶子';
  $$('#libKind button').forEach(b => b.classList.toggle('on', b.dataset.lk === libKind));
}
function openLib(mode, cat, kind) {
  libMode = mode || 'add';
  libKind = kind || (pdMoss() ? 'moss' : 'tags');
  libCat = cat || '';
  libOnlySelected = false;
  $('#libOnlySel').classList.remove('on');
  $('#libNsfw').checked = !!cfg.nsfw;
  syncLibHead();
  renderLibNav();
  renderLibGrid();
  showDrawer('#drawerLib');
}
$('#libKind').addEventListener('click', e => {
  const b = e.target.closest('button[data-lk]');
  if (!b || b.dataset.lk === libKind) return;
  libKind = b.dataset.lk === 'moss' ? 'moss' : b.dataset.lk === 'pos' ? 'pos' : 'tags';
  libCat = '';
  libOnlySelected = false;
  $('#libOnlySel').classList.remove('on');
  syncLibHead();
  renderLibNav();
  renderLibGrid();
});
$('#libNav').addEventListener('click', e => {
  const b = e.target.closest('button[data-cat]');
  if (!b) return;
  libCat = b.dataset.cat;
  renderLibNav();
  renderLibGrid();
});
$('#libSearch').addEventListener('input', debounce(renderLibGrid, 160));
$('#libNsfw').addEventListener('change', renderLibGrid);
$('#libOnlySel').addEventListener('click', () => {
  libOnlySelected = !libOnlySelected;
  $('#libOnlySel').classList.toggle('on', libOnlySelected);
  renderLibGrid();
});
$('#libGrid').addEventListener('click', e => {
  const pb = e.target.closest('button[data-ptag]');
  if (pb) { addPos(normTag(pb.dataset.ptag)); return; }
  const mb = e.target.closest('button[data-mtag]');
  if (mb) {
    const en = mb.dataset.mtag;
    if (mb.dataset.mgroup === '角色') addMossChar(en);
    else if (libMode === 'addneg') addNeg(normTag(en)); else addPos(en);
    mb.classList.add('on');
    return;
  }
  const b = e.target.closest('button[data-tag]');
  if (!b) return;
  const en = b.dataset.tag;
  if (libMode === 'addneg') addNeg(en); else addPos(en);
  b.classList.add('on');
});

/* ---------------------------------------------------------------- 6. 模板抽屉 */
let tplFam = '';
function tplNsfwOk(t) { return cfg.nsfw || !(CAT.get(t.cat) || {}).nsfw; }
function renderTplNav() {
  const rows = [`<button data-fam="" class="${tplFam === '' ? 'on' : ''}">全部<span class="n">${TPLS.length}</span></button>`];
  if (PRESETS.length) {
    rows.push(`<div style="font-size:10.5px;color:var(--faint);padding:8px 9px 3px">风格预设</div>`);
    rows.push(`<button data-fam="__preset" class="${tplFam === '__preset' ? 'on' : ''}">✦ 预设合集<span class="n">${PRESETS.length}</span></button>`);
  }
  const allow = $('#tplNsfw').checked;
  const fams = Array.from(tplFams.entries()).filter(([, v]) => allow || v.some(tplNsfwOk));
  CAT_ORDER.forEach(g => {
    const groupFams = fams.filter(([, v]) => (CAT.get(v[0].cat) || { group: '其他' }).group === g);
    if (!groupFams.length) return;
    rows.push(`<div style="font-size:10.5px;color:var(--faint);padding:8px 9px 3px">${g}</div>`);
    groupFams.forEach(([f, v]) => rows.push(`<button data-fam="${esc(f)}" class="${tplFam === f ? 'on' : ''}">${esc(f)}<span class="n">${v.length}</span></button>`));
  });
  $('#tplNav').innerHTML = rows.join('');
}
function renderTplList() {
  const q = uniqKey($('#tplSearch').value);
  if (tplFam === '__preset') {
    const list = PRESETS.filter(p => !q || uniqKey(p.name + ' ' + p.desc + ' ' + p.tags.map(t => t.en).join(' ')).indexOf(q) >= 0);
    $('#tplCount').textContent = `${list.length} 套`;
    $('#tplList').innerHTML = list.length ? list.slice(0, 60).map((p, i) => `
      <div class="tpl">
        <h4>${esc(p.name)} <span class="n">${esc(p.desc || '')}</span></h4>
        <div class="raw">${esc(p.tags.map(t => t.en).join(', '))}</div>
        <div class="acts">
          <button class="btn mini" data-preset-insert="${i}">插入</button>
          <button class="btn mini" data-preset-replace="${i}">替换正向</button>
        </div>
      </div>`).join('') : '<div class="empty">没有匹配的预设</div>';
    return;
  }
  const allow = $('#tplNsfw').checked;
  let list = TPLS.filter(t => {
    if (!allow && !tplNsfwOk(t)) return false;
    if (tplFam && t.family !== tplFam) return false;
    if (!q) return true;
    return uniqKey(t.family + ' ' + t.name + ' ' + t.tags.join(' ')).indexOf(q) >= 0;
  });
  $('#tplCount').textContent = `${list.length} 段`;
  if (!list.length) { $('#tplList').innerHTML = '<div class="empty">没有匹配的模板</div>'; return; }
  $('#tplList').innerHTML = list.slice(0, 200).map((t, i) => `
    <div class="tpl">
      <h4>${esc(t.family)} · ${esc(t.name)} <span class="n">${t.tags.length} 标签</span></h4>
      <div class="raw">${esc(t.tags.join(', '))}</div>
      <div class="acts">
        <button class="btn mini" data-tpl-insert="${esc(t.id)}">插入</button>
        <button class="btn mini" data-tpl-replace="${esc(t.id)}">替换正向</button>
        <button class="btn mini" data-tpl-raw="${esc(t.id)}">复制原文</button>
      </div>
    </div>`).join('');
}
$('#tplNav').addEventListener('click', e => {
  const b = e.target.closest('button[data-fam]');
  if (!b) return;
  tplFam = b.dataset.fam;
  renderTplNav(); renderTplList();
});
$('#tplSearch').addEventListener('input', debounce(renderTplList, 160));
$('#tplNsfw').addEventListener('change', () => { renderTplNav(); renderTplList(); });
$('#tplList').addEventListener('click', e => {
  const ins = e.target.closest('[data-tpl-insert]'), rep = e.target.closest('[data-tpl-replace]'), raw = e.target.closest('[data-tpl-raw]');
  const pin = e.target.closest('[data-preset-insert]'), prep = e.target.closest('[data-preset-replace]');
  const find = id => TPLS.find(t => t.id === id);
  if (pin) { const p = PRESETS[+pin.dataset.presetInsert]; p.tags.forEach(t => addPos(t.en)); toast(`已插入预设「${p.name}」`); }
  if (prep) { const p = PRESETS[+prep.dataset.presetReplace]; ST.pos = uniqJoin(p.tags.map(t => t.en)); ST.override = ''; renderChips(); renderFinal(); toast('已替换为预设'); }
  if (ins) { const t = find(ins.dataset.tplInsert); t.tags.forEach(addPos); toast(`已插入 ${t.tags.length} 个标签`); }
  if (rep) { const t = find(rep.dataset.tplReplace); ST.pos = uniqJoin(t.tags.slice()); ST.override = ''; renderChips(); renderFinal(); toast('已替换为模板内容'); }
  if (raw) { const t = find(raw.dataset.tplRaw); navigator.clipboard.writeText(t.raw || t.tags.join(', ')).then(() => toast('已复制原文')); }
});

/* ---------------------------------------------------------------- 7. 角色抽屉 */
/* 数据来源：animadex.net 全站（36,488 个角色 / 6,285 个 tag / 3,708 个作品），
   由 tools/build_chars.py 生成，中文名见 tools/zh_dict.json。

   ⚠ 历史 bug：点角色只调 addPos() 塞进 ST.pos，而「生成提示词」会用 AI 返回结果
   整体覆盖 ST.pos（genPrompt 里 ST.pos = uniqJoin(d.positive)），所以点进角色库的 tag
   生成一次就消失，出图里也未必有 → 用户感受就是「选了没用」。
   现在默认写进 cfg.charLock（出图必带、AI 重写不到它），想临时加正向可切「加入正向」。

   填入内容两档（2026-11-08 用户要求）：
     trig = 仅 trigger —— 只填 LoRA 激活串，如 "hu tao (genshin impact), genshin impact"
     full = trigger + tag —— 再带上该角色的外观 tag（默认还会滤掉服装/道具） */
let charGame = '';        // 当前作品（版权）过滤
let charLimit = 120;      // 网格一次渲染多少张
let charNavAll = false;   // 左侧作品导航是否展开全部

/* 只填「长在身上的特征」：发型/瞳色/耳/角/尾/体型/疤。
   服装、配饰、武器道具默认不跟——否则换个场景会突然举着法杖长枪，很出戏。
   用 \b 词边界，避免 ring 误伤 ringlets、bow 误伤 eyebrow 这类 */
const CHAR_WEAR = new RegExp('\\b(' + [
  /* 上下装 */
  'shirts?', 'blouses?', 't-?shirts?', 'tank tops?', 'crop tops?', 'camisoles?', 'sweaters?', 'hoodies?',
  'cardigans?', 'vests?', 'jackets?', 'coats?', 'suits?', 'blazer', 'tailcoat', 'robes?', 'tunic', 'cloaks?', 'capes?',
  'dress(es)?', 'skirts?', 'shorts', 'pants', 'jeans', 'leggings?', 'overalls?', 'apron', 'kimono', 'yukata', 'hanfu',
  'uniform', 'serafuku', 'outfits?', 'armor', 'armour', 'pauldrons?', 'gauntlets?', 'bracers?', 'breastplate',
  /* 内衣 / 泳装 */
  'bra', 'panties', 'underwear', 'lingerie', 'leotard', 'bodysuit', 'bikini', 'swimsuit', 'garter belt', 'suspenders?',
  /* 手脚 / 腿 */
  'sleeves?', 'gloves?', 'elbow gloves', 'boots?', 'shoes?', 'heels?', 'sandals?', 'sneakers?', 'loafers?', 'geta', 'clogs',
  'pantyhose', 'thigh ?highs?', 'kneehighs', 'stockings?', 'socks?', 'tabi',
  /* 头部 / 配饰 */
  'glasses', 'goggles', 'hats?', 'caps?', 'beret', 'hoods?', 'headwear', 'helmets?', 'masks?', 'tiara', 'crown',
  'scarfs?', 'scarves', 'ascot', 'cravat', 'neck ?ties?', 'collar', 'ribbons?', 'bows?', 'longbow',
  'belts?', 'straps?', 'necklaces?', 'earrings?', 'bracelets?', 'rings?', 'watches', 'earmuffs',
  'hair ?bands?', 'hairpins?', 'hair ?clips?', 'hair ?flowers?', 'ornaments?',
  /* 道具 / 武器 */
  'wings?', 'weapons?', 'swords?', 'katana', 'staffs?', 'staves', 'spears?', 'polearms?', 'lances?', 'halberds?',
  'axes?', 'daggers?', 'guns?', 'shields?', 'wands?', 'books?', 'umbrellas?', 'bags?', 'backpacks?',
  'eyepatch', 'bandages?', 'headphones', 'choker', 'veil', 'cigarette'
].join('|') + ')\\b', 'i');
/* 人数/身份这类通用词，锁角色时没有区分意义 */
const CHAR_GENERIC = /^(?:1girl|1boy|2girls|multiple girls|multiple boys|solo|chibi|virtual youtuber|original)$/i;

function charFill() { return cfg.charFill === 'trig' ? 'trig' : 'full'; }
function charTrigParts(c) { return splitTags(c.tr); }
/* 外观 tag（去服装道具、去通用词），最多 12 个 */
/* 只留外观（滤掉服装/道具/武器）。must＝当前筛选命中的 tag，强制排在最前、
   不被 12 个的额度挤掉；keepAll＝连服装一起带（「只取外观」关掉时用）。 */
function charBodyTags(c, must, cap, keepAll) {
  const pool = keepAll ? c.tg : c.tg.filter(t => !CHAR_WEAR.test(t) && !CHAR_GENERIC.test(t));
  const n = cap || 12;
  if (!must || !must.length) return pool.slice(0, n);
  const hit = [], rest = [];
  pool.forEach(t => (must.indexOf(uniqKey(t)) >= 0 ? hit : rest).push(t));
  return hit.concat(rest).slice(0, Math.max(n, hit.length));
}
/* 点一次卡片到底要填什么 */
function charInsertList(c) {
  const parts = charTrigParts(c);
  if (charFill() === 'trig') return parts;
  const extra = cfg.charFilter === false ? c.tg : charBodyTags(c);
  return uniqJoin(parts.concat(extra));
}
function charLockHas(tag) { return charLockList().some(t => uniqKey(t) === uniqKey(tag)); }
function charLocked(c) {
  const p = charTrigParts(c);
  return p.length > 0 && p.every(t => charLockHas(t));
}
function charPicked(c) {
  const p = charTrigParts(c);
  return p.length > 0 && p.every(t => ST.pos.some(x => uniqKey(x) === uniqKey(t)));
}
function charMode() { return cfg.charMode === 'pos' ? 'pos' : 'lock'; }

function renderCharNav() {
  const m = new Map();
  CHARS.forEach(c => m.set(c.cp, (m.get(c.cp) || 0) + 1));
  const all = Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
  const show = charNavAll ? all : all.slice(0, 100);
  const rows = [`<button data-game="" class="${charGame === '' ? 'on' : ''}">全部作品<span class="n">${CHARS.length}</span></button>`];
  show.forEach(([g, n]) =>
    rows.push(`<button data-game="${esc(g)}" class="${charGame === g ? 'on' : ''}">${esc(g)}<span class="n">${n}</span></button>`));
  if (!charNavAll && all.length > show.length) {
    rows.push(`<button data-game-more="1" style="color:var(--accent)">展开全部 ${all.length} 个作品…</button>`);
  }
  $('#charNav').innerHTML = rows.join('');
}

function syncCharTools() {
  const m = charMode();
  $$('#charMode button').forEach(b => b.classList.toggle('on', b.dataset.cm === m));
  $$('#charFill button').forEach(b => b.classList.toggle('on', b.dataset.cf === charFill()));
  const cb = $('#charFilter');
  if (cb) { cb.checked = cfg.charFilter !== false; cb.disabled = charFill() !== 'full'; }
  const hint = $('#charHint');
  if (hint) {
    hint.textContent = m === 'lock'
      ? (typeof pdMoss === 'function' && pdMoss()
        ? '锁定：点击写入「锁定角色」（写词作为角色锚点必带）'
        : '锁定：点击写入「锁定角色」（出图必带）')
      : '加入：点击加入正向（重生成会被覆盖）';
  }
  const src = $('#charSrc');
  if (src) src.textContent = `animadex.net · ${CHARS.length.toLocaleString()} 角色`;
}

function charMatches() {
  const q = uniqKey($('#charSearch').value).split(' ').filter(Boolean);
  if (!charGame && !q.length) return CHARS;
  return CHARS.filter(c => {
    if (charGame && c.cp !== charGame) return false;
    if (!q.length) return true;
    const h = charHay(c);
    return q.every(t => h.indexOf(t) >= 0);
  });
}

// 翻页沿用当前筛选结果，保留已有节点、滚动位置和卡片下标。
let charResults = [];
function renderCharGrid(append = false) {
  const grid = $('#charGrid');
  const more = append && grid.querySelector('[data-more="1"]');
  if (!more) charResults = charMatches();
  const list = charResults;
  const start = more ? window.__charList.length : 0;
  const m = charMode();
  const slice = list.slice(0, charLimit);
  const nt = c => charTrigParts(c).length;

  $('#charCount').textContent = list.length > slice.length
    ? `${list.length} 个（显示 ${slice.length}）` : `${list.length} 个`;

  const cards = slice.slice(start).map((c, offset) => {
    const i = start + offset;
    const on = m === 'lock' ? charLocked(c) : charPicked(c);
    const cls = on ? (m === 'lock' ? 'locked' : 'picked') : '';
    const n = charFill() === 'trig' ? nt(c) : charInsertList(c).length;
    const extra = charFill() === 'trig' ? 'trigger' : `${n} 个 tag`;
    const tip = `${on ? '再点一次取消' : '点击填入'}：${c.tr}${charFill() === 'trig' ? '' : ` + ${n - nt(c)} 个 tag`}`;
    return `
    <div class="card ${cls}" data-char="${i}" title="${esc(tip)}">
      <b>${esc(c.name)}</b><small>${esc(c.cp)} · ${extra}</small>
      <div class="mono" style="font-size:10.5px;color:var(--faint);margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.tr)}</div>
    </div>`;
  }).join('');

  if (more) more.insertAdjacentHTML('beforebegin', cards);
  else grid.innerHTML = cards;
  if (list.length > slice.length) {
    const button = more || document.createElement('button');
    button.className = 'btn mini';
    button.dataset.more = '1';
    button.style.cssText = 'grid-column:1/-1;width:100%;margin:4px 0';
    button.textContent = `加载更多（还剩 ${list.length - slice.length}）`;
    if (!more) grid.append(button);
  } else if (more) more.remove();
  window.__charList = slice;
  syncCharTools();
}

$('#charNav').addEventListener('click', e => {
  if (e.target.closest('[data-game-more]')) { charNavAll = true; renderCharNav(); return; }
  const b = e.target.closest('button[data-game]');
  if (!b) return;
  charGame = b.dataset.game;
  charLimit = 120;
  renderCharNav(); renderCharGrid();
});
$('#charSearch').addEventListener('input', debounce(() => { charLimit = 120; renderCharGrid(); }, 160));
$('#charMode').addEventListener('click', e => {
  const b = e.target.closest('button[data-cm]');
  if (!b) return;
  cfg.charMode = b.dataset.cm === 'pos' ? 'pos' : 'lock';
  saveCfg(); renderCharGrid();
});
$('#charFill').addEventListener('click', e => {
  const b = e.target.closest('button[data-cf]');
  if (!b) return;
  cfg.charFill = b.dataset.cf === 'trig' ? 'trig' : 'full';
  saveCfg(); renderCharGrid();
});
$('#charFilter').addEventListener('change', e => {
  cfg.charFilter = e.target.checked;
  saveCfg(); renderCharGrid();
});

/* 锁定 / 取消锁定：trigger（+ tag）一起进出锁定框 */
function toggleCharLock(c) {
  const parts = charTrigParts(c);
  const feats = charFill() === 'trig' ? [] : (cfg.charFilter === false ? c.tg : charBodyTags(c));
  /* 取消时把「这个角色带来的东西」全清掉：trigger 各段 + 它自己的 tag */
  const drop = new Set(uniqJoin(parts.concat(c.tg)).map(uniqKey));
  let list = charLockList();
  let msg;
  if (charLocked(c)) {
    list = list.filter(t => !drop.has(uniqKey(t)));
    msg = `已取消锁定 ${c.name}`;
  } else {
    list = uniqJoin(list.concat(parts, feats));
    msg = `已锁定 ${c.name} + ${feats.length} 个 tag`;
  }
  cfg.charLock = list.join(', ');
  $('#charLock').value = cfg.charLock;
  saveCfg(); renderCharLock(); renderFinal(); renderCharGrid();
  toast(msg + (list.length ? '' : ' · 锁定框已空'));
  return cfg.charLock;
}
/* 外部模块（如连续漫画）借用角色库抽屉时挂一个回调；抽屉关闭时自动清掉 */
let charPickCb = null;
function charPickerActive() { return !!charPickCb; }
function openCharPicker(cb, host) {
  charPickCb = typeof cb === 'function' ? cb : null;
  renderCharNav(); renderCharGrid();
  if (!host) return showDrawer('#drawerChar');
  // 构图编辑器是模态窗口。借用同一个角色库，保留编辑器下方已打开的抽屉。
  const drawer = $('#drawerChar'), marker = document.createComment('drawerChar');
  drawer.before(marker);
  host.append(drawer);
  drawer.classList.add('on');
  host.addEventListener('close', () => {
    drawer.classList.remove('on');
    marker.replaceWith(drawer);
    charPickCb = null;
  }, {once:true});
  host.showModal();
  $('#charSearch').focus();
}
$('#charGrid').addEventListener('click', e => {
  if (e.target.closest('[data-more]')) { charLimit += 120; renderCharGrid(true); return; }
  const d = e.target.closest('[data-char]');
  if (!d) return;
  const c = (window.__charList || [])[+d.dataset.char];
  if (!c) return;
  if (charPickCb) { charPickCb(c); return; }
  if (charMode() === 'pos') {
    const list = charInsertList(c);
    let added = 0;
    list.forEach(t => {
      const en = normTag(t);
      if (en && !ST.pos.some(x => uniqKey(x) === uniqKey(en))) { ST.pos.push(en); added++; }
    });
    ST.override = '';
    renderChips(); renderFinal(); renderCharGrid();
    toast(added
      ? `已加入 ${c.name}（仅当前有效，重生成会覆盖）`
      : `${c.name} 已在正向标签里`, 4200);
    return;
  }
  toggleCharLock(c);
});

/* ---------------------------------------------------------------- 8. 抽屉控制 */
/* 「查看 / 预览」是全屏第二层：记住从哪个面板进来的，关掉后回到原面板 */
let ctxViewBack = '';
let mainView = 'work';     /* 当前主视图：work（工作台）| comic（连续漫画） */
function syncMainTabs() {
  const id = $('.drawer.on')?.id;
  const activeDrawer = id === 'drawerCc' ? 'ctx' : id ? id.slice(6).toLowerCase() : null;
  topbarSync.update({ mainView, activeDrawer });
}
function setMainView(v) {
  mainView = v === 'comic' ? 'comic' : 'work';
  const w = $('#mainWork'), cm = $('#mainComic');
  if (w) w.classList.toggle('hidden', mainView !== 'work');
  if (cm) cm.classList.toggle('hidden', mainView !== 'comic');
  // 共用同一套出图控件和事件，作品自己的角色 LoRA、画幅留在原位。
  const params = $(mainView === 'comic' ? '#cmParams' : '#workParams');
  if (params && $('#paramTitle').parentElement !== params) {
    params.prepend($('#paramTitle'), $('#paramModels'));
    params.append($('#paramSampling'), $('#paramSeed'));
  }
  syncMainTabs();
  if (mainView === 'comic' && typeof comicOnOpen === 'function') comicOnOpen();
}
function showDrawer(sel) {
  $$('.drawer').forEach(d => d.classList.remove('on'));
  $(sel).classList.add('on');
  syncMainTabs();
}
function hideDrawers() {
  $$('.drawer').forEach(d => d.classList.remove('on'));
  charPickCb = null;
  syncMainTabs();
  if (mainView === 'comic' && typeof cmRenderAiOpts === 'function') cmRenderAiOpts();
}
/* 遮罩「按下」和「关闭」按钮两条路共用的关闭动作 */
function closeDrawer(d) {
  if (d.parentElement instanceof HTMLDialogElement) return d.parentElement.close();
  hideDrawers();
  /* 正文编辑器关掉时补一次同步：右栏预览 / 字数跟 caption 对齐后再离开 */
  if (d.id === 'drawerMoss') renderMoss();
  if ((d.id === 'drawerCtx' || d.id === 'drawerMoss') && ctxViewBack && $(ctxViewBack)) {
    const back = ctxViewBack; ctxViewBack = '';
    showDrawer(back);
  }
}
/* 空白处按下即关（不等松手）：在卡片里拖选文字、鼠标移到卡片外才松开也不会误关。
   [data-close] 按钮在卡片内，保持常规 click 语义（按下后拖开还能反悔）。 */
$$('.drawer').forEach(d => {
  d.addEventListener('mousedown', e => {
    if (e.button !== 0 || e.target !== d) return;   /* 只认遮罩本身，卡片内按下不关 */
    e.preventDefault();                              /* 别让按下后拖动去选中底层文字 */
    closeDrawer(d);
  });
  d.addEventListener('click', e => {
    if (!e.target.closest('[data-close]')) return;
    closeDrawer(d);
  });
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !e.defaultPrevented) {
    if (topbarSync.getSnapshot().comfyPopOpen) {
      e.preventDefault();
      onCpCloseClick();
      return;
    }
    if ($('.drawer.on, #lightbox.on')) e.preventDefault();
    const mossOpen = $('#drawerMoss') && $('#drawerMoss').classList.contains('on');
    hideDrawers(); closeLightbox();
    if (mossOpen) renderMoss();
  }
});

function openDrawerByView(v) {
  if (comfyPopOpen()) closeComfyPop();
  if (v === 'work' || v === 'comic') { hideDrawers(); setMainView(v); return; }
  if (v === 'rev') { revOpen(); return; }
  if (v === 'lib') openLib('add');
  if (v === 'tpl') { $('#tplNsfw').checked = !!cfg.nsfw; renderTplNav(); renderTplList(); showDrawer('#drawerTpl'); }
  if (v === 'char') { charPickCb = null; renderCharNav(); renderCharGrid(); showDrawer('#drawerChar'); }
  if (v === 'log') { renderLog(); showDrawer('#drawerLog'); }
  if (v === 'set') { syncSetForm(); showDrawer('#drawerSet'); }
  if (v === 'ctx') { openCc(); }
  if (v === 'cfx') { openCfx(); }
  if (v === 'eng') { engPresetsInit(); engSyncUi(); showDrawer('#drawerEng'); }
}

/* ---------------------------------------------------------------- 9. 选词操作 */
function addPos(en) {
  en = normTag(String(en || '').trim());
  if (!en) return;
  if (ST.pos.some(x => uniqKey(x) === uniqKey(en))) return;
  ST.pos.push(en);
  ST.override = '';
  renderChips(); renderFinal();
}
function addNeg(en) {
  en = String(en || '').trim();
  if (!en) return;
  if (ST.neg.some(x => uniqKey(x) === uniqKey(en))) return;
  ST.neg.push(en);
  renderChips(); renderFinal();
}
$('#posChips').addEventListener('click', e => {
  const c = e.target.closest('[data-del-pos]');
  if (!c) return;
  ST.pos.splice(+c.dataset.delPos, 1);
  ST.override = '';
  renderChips(); renderFinal();
});
$('#textList').addEventListener('click', e => {
  const c = e.target.closest('[data-del-text]');
  if (!c) return;
  ST.texts.splice(+c.dataset.delText, 1);
  renderChips(); renderFinal();
});
$('#btnAddPos').addEventListener('click', () => openLib('add'));
$('#btnAddNeg').addEventListener('click', () => openLib('addneg'));
$('#btnAddText').addEventListener('click', () => {
  const v = prompt('补一句自然英文描述（例：The girl stands by the window, facing the camera.）');
  if (v && v.trim()) { ST.texts.push({ en: v.trim(), zh: '' }); renderChips(); renderFinal(); }
});
