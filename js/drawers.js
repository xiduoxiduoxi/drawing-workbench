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
function searchChars(q, limit = 20) {
  const key = uniqKey(q || '');
  if (!key || limit <= 0) return [];
  const words = key.split(' ').filter(p => p.length > 1);
  const found = [], seen = new Set();
  for (const source of [localChars.items, CHARS]) {
    const hits = [], partial = [];
    for (const c of source) {
      const hay = source === CHARS ? charHay(c) : localCharHay(c);
      if (hay.includes(key)) hits.push(c);
      else if (words.some(w => hay.includes(w))) partial.push(c);
    }
    for (const c of hits.concat(partial)) {
      const id = charKey(c.tr || c.tag) || c.id;
      if (seen.has(id)) continue;
      seen.add(id);
      found.push(c);
      if (found.length >= limit) return found;
    }
  }
  return found;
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
/* 抽屉始终只读本地条目。完整目录仅供触发词解析及兼容检索使用。 */
const LOCAL_CHAR_MAX = 100;
const localChars = { v: 1, seeded: false, groups: ['原创'], items: [] };
let charTab = '', lockedCharId = '', charDisk = false;
let charReady, charWrites = Promise.resolve();

function charKey(text) {
  return uniqKey(String(text || '').replace(/\n/g, ',')).replace(/\\([()])/g, '$1').replace(/\s*[,，]\s*/g, ',');
}
function localCharHay(c) {
  return uniqKey([c.name, c.en, c.cp, c.cpen, c.group, c.tr, ...c.tg, c.raw].join(' '));
}
function parseCharLock(lock) {
  const raw = String(lock || '');
  const parts = splitTags(raw);
  const start = parts.findIndex(t => !CHAR_GENERIC.test(t));
  const first = parts[start] || '';
  if (first) {
    for (let n = Math.min(2, parts.length - start); n > 0; n--) {
      const key = charKey(parts.slice(start, start + n).join(','));
      const hit = CHARS.find(c => charKey(c.tr) === key);
      if (!hit) continue;
      const { name, en, cp, cpen, tr } = hit;
      return { name, en, cp, cpen, tr, raw, tg: parts.slice(0, start).concat(parts.slice(start + n)) };
    }
    const pair = first.replace(/\\([()])/g, '$1').match(/^(.+?)\s*\(([^()]+)\)$/);
    const cp = parts[start + 1];
    if (pair && charKey(pair[2]) === charKey(cp)) {
      const name = pair[1].trim();
      return { name, en: name, cp, cpen: cp, tr: first + ', ' + cp, raw,
        tg: parts.slice(0, start).concat(parts.slice(start + 2)) };
    }
  }
  const name = first || (parts.length ? '未命名角色' : '');
  return { name, en: name, cp: '', cpen: '', tr: '', raw, tg: parts };
}
function localCharacter(c) {
  const tr = String(c.tr || '').trim();
  const name = String(c.name || tr || '').trim();
  const group = c.group === '常用' ? (c.source === 'auto' ? '自动缓存' : '原创') : c.group;
  return {
    id: c.id || crypto.randomUUID(), name, en: c.en || splitTags(tr)[0] || name,
    cp: c.cp || '', cpen: c.cpen || '', tr, tg: splitTags(Array.isArray(c.tg) ? c.tg.join(',') : c.tg),
    group: group || '原创', favorite: c.favorite === true, img: c.img || '',
    raw: typeof c.raw === 'string' ? c.raw : '',
    source: ['auto', 'preset'].includes(c.source) ? c.source : 'custom', usedAt: +c.usedAt || 0, useCount: +c.useCount || 0
  };
}
function charImgUrl(img) {
  if (!img || /^data:image\//.test(img)) return img || '';
  const [file, stamp] = img.split('?t=');
  return '/__wb_char_img?file=' + encodeURIComponent(file) + (stamp ? '&t=' + encodeURIComponent(stamp) : '');
}
async function charRequest(path, body) {
  const res = await fetch(path, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  } : { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const result = await res.json();
  if (!result.ok) throw new Error(result.error);
  return result;
}
function seedLocalChars() {
  const { items, groups } = localChars;
  const triggers = new Set(items.map(c => charKey(c.tr)));
  const names = new Set(items.map(c => charKey(c.name)));
  localChars.groups = [...new Set(['原创', ...DEFAULT_CHAR_PRESETS.map(c => c.group), ...groups])];
  for (const preset of DEFAULT_CHAR_PRESETS) {
    if (items.length >= LOCAL_CHAR_MAX) break;
    if (triggers.has(charKey(preset.tr)) || names.has(charKey(preset.name))) continue;
    items.push(localCharacter({ ...preset, source: 'preset', favorite: false }));
  }
  localChars.seeded = true;
}
async function loadLocalChars() {
  await charWrites;
  const cached = store.get('local_chars', null);
  let data = cached;
  charDisk = false;
  if (location.protocol !== 'file:') {
    try {
      const disk = (await charRequest('/__wb_chars')).data;
      // A newly available, empty proxy must not replace a browser-only library.
      if (disk.seeded || disk.items.length || !cached) data = disk;
      charDisk = true;
    } catch { /* 无本地代理时只使用浏览器缓存 */ }
  }
  const valid = data?.v === 1 && Array.isArray(data.items) && Array.isArray(data.groups);
  localChars.items = valid ? data.items.slice(0, LOCAL_CHAR_MAX).map(localCharacter) : [];
  const presets = new Map(DEFAULT_CHAR_PRESETS.map(p => [charKey(p.tr), p]));
  let tagsChanged = false;
  for (const c of localChars.items) {
    if (c.source !== 'preset' || c.raw) continue;
    const preset = presets.get(charKey(c.tr));
    if (!preset) continue;
    if (c.tg.length === preset.tg.length && c.tg.every((tag, i) => tag === preset.tg[i])) continue;
    c.tg = [...preset.tg];
    tagsChanged = true;
  }
  const groups = valid ? data.groups.filter(g => g && g !== '常用') : [];
  localChars.groups = [...new Set(['原创', ...groups, ...localChars.items.map(c => c.group)])];
  const legacyGroup = valid && (data.groups.includes('常用') || data.items.some(c => c.group === '常用'));
  localChars.seeded = valid && data.seeded === true;
  const firstLoad = !localChars.seeded;
  if (firstLoad) seedLocalChars();
  charTab = defaultCharTab();
  if (firstLoad || tagsChanged || legacyGroup || (charDisk && data === cached)) await saveLocalChars();
  else {
    if (charDisk) store.set('local_chars', localChars);
    refreshLocalChars();
  }
  return localChars;
}
async function charCanvasImage(src) {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.src = src;
  await image.decode();
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 320 / Math.max(image.width, image.height));
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.76);
}
async function saveCharImage(c, image) {
  if (charDisk) return (await charRequest('/__wb_char_img', { id: c.id, ...image })).img;
  return charCanvasImage(image.dataUrl || (image.viewBase || comfyUrl()) + image.viewUrl);
}
/* 一张图和引用它的清单串行提交，避免快速连点或连图时被上一份清单当作孤图清掉。 */
function saveLocalChars(c, image) {
  refreshLocalChars();
  charWrites = charWrites.then(async () => {
    if (image && localChars.items.includes(c)) {
      try { c.img = await saveCharImage(c, image); }
      catch (err) { console.error(err); }
      refreshLocalChars();
    }
    if (charDisk) {
      // Browser thumbnails are data URLs. The disk manifest accepts filenames only.
      for (const item of localChars.items) {
        if (item.img?.startsWith('data:image/')) item.img = await saveCharImage(item, { dataUrl: item.img });
      }
    }
    store.set('local_chars', localChars);
    if (charDisk) await charRequest('/__wb_chars', localChars);
  }).catch(err => console.error(err));
  return charWrites;
}

/* 原文用于预览和锁定。解析出的触发词和标签只供识别、检索及借选使用。 */
function charLockText(c) {
  if (c.raw?.trim()) return c.raw;
  // 仅填写名称的自建卡也要占一行，空行会破坏多选的卡片边界。
  return [c.tr, ...c.tg].filter(Boolean).join(', ') || c.name;
}
// 多选追加的是整张卡，角色描述本身也可以换行。先匹配完整原文，再从末尾取出追加的卡。
function charSelection(lock, preferredId = lockedCharId) {
  if (!lock?.trim()) return [];
  const cards = localChars.items.map(card => ({ card, text: charLockText(card) }))
    .filter(p => p.text.trim()).sort((a, b) => b.text.length - a.text.length);
  const parts = [];
  let text = lock;
  while (text.includes('\n') && !cards.some(p => p.text === text)) {
    const tail = cards.find(p => text.endsWith('\n' + p.text));
    if (!tail) break;
    parts.unshift(tail);
    text = text.slice(0, -tail.text.length - 1);
  }
  const key = charKey(text);
  const preferred = cards.find(p => p.card.id === preferredId);
  const exact = cards.find(p => p.text === text) || cards.find(p => charKey(p.text) === key);
  const tags = new Set(splitTags(text).map(charKey));
  function hasTrigger({ card }) {
    const triggers = charTrigParts(card).filter(t => !CHAR_GENERIC.test(t));
    return triggers.length && triggers.every(t => tags.has(charKey(t)));
  }
  // 同一触发词可以有不同版本。临时加词时优先认已选卡，不能仅凭共用的外观词认人。
  const selected = preferred && (key.startsWith(charKey(preferred.text) + ',') || hasTrigger(preferred));
  const hit = exact || (selected && preferred) || cards.filter(hasTrigger)
    .sort((a, b) => b.card.tr.length - a.card.tr.length)[0];
  parts.unshift({ card: hit?.card, text });
  return parts;
}
function activeCharId(lock) {
  return lockedCharId && charSelection(lock).some(p => p.card?.id === lockedCharId) ? lockedCharId : '';
}
// 出图排队时只保存卡片 ID，不能把仍在编辑的卡片对象一起冻结。
function charOutputIds(lock) {
  const parts = charSelection(lock);
  return parts.every(p => p.card) ? parts.map(p => p.card.id) : [];
}
function clearLockedChar() { lockedCharId = ''; }
function touchChar(c) {
  c.usedAt = Date.now();
  c.useCount = (c.useCount || 0) + 1;
}
function makeCharRoom(parts) {
  const items = localChars.items;
  if (items.length < LOCAL_CHAR_MAX) return true;
  const candidates = items.filter(c => !parts.some(p => p.card === c));
  const oldest = list => list.sort((a, b) => a.usedAt - b.usedAt)[0];
  const victim = oldest(candidates.filter(c => c.source === 'preset' && !c.favorite))
    || oldest(candidates.filter(c => c.source === 'auto'));
  if (!victim) return false;
  items.splice(items.indexOf(victim), 1);
  return true;
}
/* 自动记图只读本次任务的正向正文。Layout 两侧的固定词、背景、道具和画中文字不参与。 */
function charCoverText(value) {
  return charKey(String(value || '').normalize('NFKC').replace(/\s+/g, ' '))
    .replace(/\s*\(\s*/g, '(').replace(/\s*\)/g, ')');
}
function charCoverCaptions(pos) {
  let layout;
  try { layout = mossLayoutParts(pos); }
  catch { return []; }
  const { doc, text } = layout;
  if (!doc) return text ? [text] : [];
  const people = Array.isArray(doc.items) ? doc.items.filter(it => it?.label === 'character') : [];
  return [doc.summary?.caption, ...people.map(it => it.caption)].filter(s => typeof s === 'string' && s.trim());
}

// 全量目录只索引作品名。每次仅查正文中出现的作品，用户可编辑的本地卡则随用随读。
let charCoverWorks;
function charCoverCatalog() {
  if (!charCoverWorks) {
    const groups = new Map();
    for (const c of CHARS) {
      if (!groups.has(c.cpen)) groups.set(c.cpen, { works: [c.cpen, c.cp].map(charCoverText), cards: [] });
      groups.get(c.cpen).cards.push(c);
    }
    charCoverWorks = Array.from(groups.values());
  }
  return charCoverWorks;
}

function charCoverIndex(text, phrase, start = 0) {
  if (!phrase) return -1;
  for (let at = text.indexOf(phrase, start); at >= 0; at = text.indexOf(phrase, at + 1)) {
    if (/[a-z0-9]/.test(text.charAt(at - 1)) && /^[a-z0-9]/.test(phrase)) continue;
    if (/[a-z0-9]$/.test(phrase) && /[a-z0-9]/.test(text.charAt(at + phrase.length))) continue;
    return at;
  }
  return -1;
}

// 目录外的新作只接受明确的身份标记。未加括号的两个词还须由人物段开头确认姓名。
function charCoverNewNames(captions, fields, match) {
  const pair = /(?:^|[,;；。\n]|\.\s+)\s*([^,()。;；\n]{1,64}?)\s*\(([^,()。;；\n]{1,64})\)\s*,\s*\2(?=$|[\s,.。;；])/giu;
  const proper = /^(?:[\p{Lu}\p{Script=Han}][\p{L}\d'’·-]*)(?: (?:of |the |and )?[\p{Lu}\d][\p{L}\d'’·-]*){0,5}$/u;
  function add(name, cp, phrase) {
    if (!name || !cp || CHAR_GENERIC.test(name) || /^(?:a|an|the)\s/i.test(name)) return;
    const tr = name + ' (' + cp + '), ' + cp;
    match(charCoverText(phrase || tr), { name, en: name, cp, cpen: cp, tr }, 0);
  }
  for (const caption of captions) {
    const clean = caption.normalize('NFKC').replace(/\\([()])/g, '$1').replace(/_/g, ' ').trim()
      .replace(/^(?:(?:a|an|the) )?(?:portrait|illustration|painting|photo|close[- ]up) of /i, '');
    for (const [, name, work] of clean.matchAll(pair)) add(name.trim(), work.trim());
    const title = clean.match(/^《([^《》\n]{1,40})》([\p{Script=Han}·]{2,12})(?=$|[\s,。.;；])/u);
    if (title) add(title[2], title[1], title[0]);
    const tag = clean.match(/^([^,().。\n]{1,48}?)\s*(?:\(([^()]{1,48})\)|,\s*([^,().。\n]{1,48}))(?=$|[,.。;；])/u);
    if (!tag) continue;
    const name = tag[1].trim(), work = (tag[2] || tag[3]).trim();
    if (!proper.test(name) || !proper.test(work)) continue;
    if (tag[2] || (caption === captions[0] && fields.slice(1).some(s => s.split(/[,.。:：]/, 1)[0] === charCoverText(name)))) {
      add(name, work, tag[0]);
    }
  }
}

function charCoverCards(pos, preferredIds = []) {
  const captions = charCoverCaptions(pos);
  if (!captions.length) return [];
  const fields = captions.map(charCoverText);
  const text = fields.join('\n');
  const groups = charCoverCatalog().filter(g => g.works.some(w => w && charCoverIndex(text, w) >= 0));
  const candidates = localChars.items.concat(groups.flatMap(g => g.cards));
  // 每段单独找成对的名字，不能把甲的名字与乙的作品拼在一起。
  const hits = [], headings = [];
  function match(phrase, card, priority) {
    for (let at = charCoverIndex(text, phrase); at >= 0; at = charCoverIndex(text, phrase, at + 1)) {
      hits.push({ at, end: at + phrase.length, card, priority });
    }
  }
  for (const card of candidates) {
    const [first, series] = charCoverText(card.tr).split(',');
    const works = new Set([series, charCoverText(card.cpen), charCoverText(card.cp)].filter(w => w && charCoverIndex(text, w) >= 0));
    if (!works.size) continue;
    const short = first.replace(/\([^()]+\)$/, '');
    const names = new Set([first, short, charCoverText(card.en), charCoverText(card.name)]);
    for (const name of names) {
      if (!name || CHAR_GENERIC.test(name)) continue;
      const at = charCoverIndex(text, name);
      if (at < 0) continue;
      const end = at + name.length;
      const priority = name === first ? 2 : 1;
      for (const work of works) {
        for (const phrase of [name + ',' + work, name + '(' + work + ')', name + ' from ' + work,
          name + '《' + work + '》', '《' + work + '》' + name, name + '来自《' + work + '》', name + '来自' + work]) {
          match(phrase, card, priority);
        }
        // 同一作品可以只写一次，如 “Kirisame Marisa and Hakurei Reimu from Touhou”。
        if (groups.length !== 1 || !groups[0].works.includes(work)) continue;
        const tail = text.slice(end).split(/[.;。\n]/, 1)[0];
        if (/^(?: and | & |,|、|和|与)/.test(tail) && charCoverIndex(tail, ' from ' + work) >= 0) {
          hits.push({ at, end, card, priority });
        }
        // 摘要只写作品，人物段以角色名起头。正文已有完整身份对时不作跨段推断。
        if (charCoverIndex(fields[0], work) >= 0 && fields.slice(1).some(s =>
          charCoverIndex(s, name) === 0 && /^(?:$|[,.。:： ]+|，)/.test(s.slice(name.length)))) {
          headings.push({ at, end, card, priority });
        }
      }
    }
  }
  charCoverNewNames(captions, fields, match);
  if (!hits.length) hits.push(...headings);
  // 完整触发词优先于短名，同一身份只记一次。锁定 ID 仅用于区分同名同作品的自建版本。
  const result = new Map();
  const occupied = [];
  hits.sort((a, b) => b.priority - a.priority || (b.end - b.at) - (a.end - a.at));
  for (const h of hits) {
    if (occupied.some(r => r.at < h.end && h.at < r.end)) continue;
    occupied.push(h);
  }
  for (const h of occupied.sort((a, b) => a.at - b.at)) {
    const key = charCoverText(h.card.tr);
    const local = localChars.items.filter(c => c === h.card || (key && charCoverText(c.tr) === key));
    const choices = local.length > 1 ? local.filter(c => preferredIds.includes(c.id)) : local;
    if (local.length && choices.length !== 1) continue;
    const c = choices[0] || h.card;
    if (result.has(c.id || key)) continue;
    result.set(c.id || key, c.id ? c : { name: c.name, en: c.en, cp: c.cp, cpen: c.cpen, tr: c.tr, tg: [] });
  }
  return [...result.values()];
}

async function recordGeneratedCharacter({ lock, charId, charIds, pos, savedPath, viewUrl, comfyBase, viewBase }) {
  const image = savedPath || viewUrl ? { savedPath, viewUrl, comfyBase, viewBase } : null;
  await charReady;
  // 无图片、无正文的显式登记保留锁定框原文。自动记图必须从正文提取身份。
  const manual = !image && pos == null;
  const candidates = manual
    ? charSelection(lock, charId || '').map(p => p.card || parseCharLock(p.text))
    : charCoverCards(pos, charIds || [charId]);
  const parts = candidates.map(card => ({ card }));
  const used = new Set();
  for (const part of parts) {
    let c = part.card;
    if (!c.name || used.has(c)) continue;
    if (!c.id) {
      if (!makeCharRoom(parts)) continue;
      const group = localChars.groups.includes(c.cp) ? c.cp : '自动缓存';
      if (!localChars.groups.includes(group)) localChars.groups.push(group);
      c = part.card = localCharacter({ ...c, source: 'auto', group });
      localChars.items.push(c);
      if (manual && cfg.charLock === lock) lockedCharId = c.id;
    }
    used.add(c);
    c.favorite = true;
    touchChar(c);
    await saveLocalChars(c, image);
  }
  return used.values().next().value;
}

/* 换人、漫画和构图借选时区分外观与衣着道具。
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
  'weapons?', 'swords?', 'katana', 'staffs?', 'staves', 'spears?', 'polearms?', 'lances?', 'halberds?',
  'axes?', 'daggers?', 'guns?', 'shields?', 'wands?', 'books?', 'umbrellas?', 'bags?', 'backpacks?',
  'eyepatch', 'bandages?', 'headphones', 'choker', 'veil', 'cigarette'
].join('|') + ')\\b', 'i');
/* 人数/身份这类通用词，锁角色时没有区分意义 */
const CHAR_GENERIC = /^(?:\d+\+?\s*(?:girls?|boys?|others?)|multiple (?:girls|boys|others)|solo(?: focus)?|chibi|virtual youtuber|original)$/i;

function charTrigParts(c) { return splitTags(c.tr); }
/* 默认取前 12 个外观词，must 中的词优先保留。 */
function charBodyTags(c, must, cap, keepAll) {
  const pool = keepAll ? c.tg : c.tg.filter(t => !CHAR_WEAR.test(t) && !CHAR_GENERIC.test(t));
  const n = cap || 12;
  if (!must || !must.length) return pool.slice(0, n);
  const hit = [], rest = [];
  pool.forEach(t => (must.indexOf(uniqKey(t)) >= 0 ? hit : rest).push(t));
  return hit.concat(rest).slice(0, Math.max(n, hit.length));
}
function charInsertList(c) {
  const list = uniqJoin(charTrigParts(c).concat(charBodyTags(c)));
  return list.length ? list : c.tg.length ? c.tg : [c.name];
}
function charLockHas(tag) { return charLockList().some(t => uniqKey(t) === uniqKey(tag)); }
function defaultCharTab() { return localChars.items.some(c => c.favorite) ? '常用' : ''; }
function refreshLocalChars() {
  topbarSync.update({ charCount: localChars.items.length });
  if (!$('#drawerChar').classList.contains('on')) return;
  renderCharNav();
  renderCharGrid();
}
function renderCharNav() {
  const { groups, items } = localChars;
  const count = items.length + ' / ' + LOCAL_CHAR_MAX;
  $('#charTotal').textContent = count;
  const row = (key, text, n) => `<button data-group="${esc(key)}" class="${charTab === key ? 'on' : ''}">
    <span>${esc(text)}</span><span class="n">${n}</span></button>`;
  $('#charNav').innerHTML = row('', '全部', count)
    + row('常用', '★ 常用', items.filter(c => c.favorite).length)
    + groups.map(g => {
      const button = row(g, g, items.filter(c => c.group === g).length);
      return g === '原创' ? button : `<div class="char-group">${button}
        <button data-rename="${esc(g)}" aria-label="重命名分组">✎</button>
        <button data-remove="${esc(g)}" aria-label="删除分组">×</button></div>`;
    }).join('') + '<button id="charAddGroup">＋ 分组</button>';
}
function charMatches(group = charTab, query = $('#charSearch').value) {
  if (query.trim()) {
    const words = uniqKey(query).split(' ');
    return localChars.items.filter(c => {
      const hay = localCharHay(c);
      return words.every(t => hay.includes(t));
    });
  }
  if (group === '常用') return localChars.items.filter(c => c.favorite === true).sort((a, b) => b.usedAt - a.usedAt);
  return localChars.items.filter(c => !group || c.group === group);
}
function charPortrait(name, img) {
  const initial = esc(Array.from(name.trim())[0] || '');
  return `<span aria-hidden="true">${initial}</span>`
    + (img ? `<img alt="" src="${esc(charImgUrl(img))}">` : '');
}
function renderCharGrid() {
  const grid = $('#charGrid'), list = charMatches();
  window.__charList = list;
  const count = $('#charCount');
  count.hidden = !$('#charSearch').value.trim();
  count.textContent = count.hidden ? '' : '命中 ' + list.length + ' 个';
  const selected = new Set(charPicker ? [] : charSelection(cfg.charLock).map(p => p.card));
  grid.innerHTML = list.map((c, i) => {
    const cls = selected.has(c) ? 'locked' : '';
    return `<div class="card ${cls}" data-char="${i}">
      <button class="char-body"${charPicker ? '' : ` aria-pressed="${selected.has(c)}"`}>
        <span class="char-portrait">${charPortrait(c.name, c.img)}</span>
        <span class="char-meta"><b>${esc(c.name)}</b><small>${esc(c.group)}</small></span>
        <span class="mono">${esc(charLockText(c))}</span>
      </button>
      <button class="char-star" aria-label="常用" aria-pressed="${c.favorite}">${c.favorite ? '★' : '☆'}</button>
      <button class="char-edit" aria-label="编辑角色">✎</button>
    </div>`;
  }).join('') || (localChars.items.length
    ? '<div class="char-empty">暂无角色</div>'
    : '<div class="char-empty"><button class="btn" data-create>＋ 新建角色</button></div>');
}
$('#charNav').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  const { group, rename, remove } = b.dataset;
  if (group != null) {
    charTab = group;
    $('#charGrid').scrollTop = 0;
    return refreshLocalChars();
  }
  const groups = localChars.groups;
  const old = rename || remove;
  if (old && (old === '原创' || !groups.includes(old))) return;
  if (remove && !confirm('删除分组「' + remove + '」？')) return;
  const name = remove ? '原创' : prompt(rename ? '重命名分组' : '新建分组', rename || '')?.trim();
  if (!name || (!remove && (groups.includes(name) || ['全部', '常用'].includes(name)))) return;
  if (old) {
    groups.splice(groups.indexOf(old), 1, ...(remove ? [] : [name]));
    localChars.items.forEach(c => { if (c.group === old) c.group = name; });
  } else groups.push(name);
  if (!old || charTab === old) charTab = name;
  saveLocalChars();
});
$('#charSearch').addEventListener('input', () => { $('#charGrid').scrollTop = 0; renderCharGrid(); });

/* 锁定框与选择器共用同一套卡片。借选只回传角色，不改锁定状态。 */
function setCharLock(text, id) {
  lockedCharId = id || '';
  cfg.charLock = text;
  $('#charLock').value = text;
  saveCfg(); renderCharLock(); renderFinal();
}
function syncCharSelection(parts) {
  setCharLock(parts.map(p => p.text).join('\n'), parts[0]?.card?.id);
}
const charMulti = $('#charMulti');
function syncCharMulti() {
  $('#drawerChar [data-close]').textContent = charMulti.checked ? '完成' : '关闭';
}
charMulti.addEventListener('change', syncCharMulti);
function toggleCharLock(c, shift = false) {
  const multi = charMulti.checked || shift;
  const parts = charSelection(cfg.charLock);
  if (parts.some(p => p.card === c)) {
    if (!shift) {
      syncCharSelection(parts.filter(p => p.card !== c));
      renderCharGrid();
    }
    return cfg.charLock;
  }
  const text = charLockText(c);
  if (multi && parts.length) setCharLock(cfg.charLock + '\n' + text, lockedCharId);
  else setCharLock(text, c.id);
  if (localChars.items.includes(c)) { touchChar(c); saveLocalChars(); }
  if (!multi) hideDrawers();
  return cfg.charLock;
}
let charPicker = null;
function charPickerActive() { return !!charPicker; }
function openCharPicker(cb, host, listFor) {
  charPicker = typeof cb === 'function' ? { cb, listFor } : null;
  charMulti.closest('label').classList.toggle('hidden', !!charPicker);
  charMulti.checked = false;
  syncCharMulti();
  $('#drawerChar').classList.toggle('custom-pick', !!charPicker?.listFor);
  charTab = defaultCharTab();
  if (!charPicker && charTab && charSelection(cfg.charLock).some(p => p.card && !p.card.favorite)) charTab = '';
  $('#charSearch').value = '';
  $('#charGrid').scrollTop = 0;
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
    charPicker = null;
  }, {once:true});
  host.showModal();
  $('#charSearch').focus();
}
$('#charGrid').addEventListener('click', e => {
  if (e.target.closest('[data-create]')) return openCharEditor();
  const d = e.target.closest('[data-char]');
  if (!d) return;
  const c = window.__charList[+d.dataset.char];
  if (e.target.closest('.char-star')) {
    e.stopPropagation();
    c.favorite = !c.favorite;
    return saveLocalChars();
  }
  if (e.target.closest('.char-edit')) {
    e.stopPropagation();
    return openCharEditor(c);
  }
  if (charPicker) return charPicker.cb({ ...c, tg: [...c.tg] });
  toggleCharLock(c, e.shiftKey);
});

/* 编辑器位于抽屉内部，构图对话框借用抽屉时一起移动。 */
const charEditor = $('#charEditor');
let charDraft;
function charFull() {
  if (localChars.items.length < LOCAL_CHAR_MAX) return false;
  toast('本地角色库已达 100 上限，请先删除不常用的角色');
  return true;
}
function fillCharDraft(c) {
  $('#charName').value = c?.name || '';
  $('#charContent').value = c ? charLockText(c) : '';
}
function previewCharImage(img) {
  charDraft.img = img;
  $('#charPreview').innerHTML = charPortrait($('#charName').value, img);
}
function openCharEditor(c) {
  if (!c && charFull()) return;
  charDraft = { original: c };
  $('#charEditorTitle').textContent = c ? '编辑角色' : '新建角色';
  $('#charFromLock').hidden = !!c || !String(cfg.charLock || '').trim();
  $('#charDelete').hidden = !c;
  $('#charGroup').innerHTML = localChars.groups.map(g => `<option>${esc(g)}</option>`).join('');
  $('#charGroup').value = c?.group || (localChars.groups.includes(charTab) ? charTab : '原创');
  $('#charFavorite').checked = c ? c.favorite : charTab === '常用';
  $('#charFile').value = '';
  $('#charSave').disabled = false;
  fillCharDraft(c);
  previewCharImage(c?.img || '');
  charEditor.showModal();
}
function readCharFile(file) {
  if (!file?.type.startsWith('image/')) return;
  const draft = charDraft, reader = new FileReader();
  draft.reader = reader;
  $('#charSave').disabled = true;
  reader.onloadend = () => {
    if (draft !== charDraft || draft.reader !== reader) return;
    if (reader.result) previewCharImage(reader.result);
    $('#charSave').disabled = false;
  };
  reader.readAsDataURL(file);
}
$('#btnCharNew').onclick = () => openCharEditor();
$('#charFromLock').onclick = () => fillCharDraft(parseCharLock(cfg.charLock));
$('#charChoose').onclick = () => $('#charFile').click();
$('#charFile').onchange = e => readCharFile(e.target.files[0]);
$('#charClearImg').onclick = () => {
  charDraft.reader?.abort();
  $('#charFile').value = '';
  previewCharImage('');
};
document.addEventListener('paste', e => {
  if (!charEditor.open) return;
  const file = Array.from(e.clipboardData?.items || []).find(it => it.type.startsWith('image/'))?.getAsFile();
  if (file) { e.preventDefault(); readCharFile(file); }
});
charEditor.addEventListener('keydown', e => { if (e.key === 'Escape') e.stopPropagation(); });
charEditor.onclose = () => { charDraft = null; $('#charPreview').replaceChildren(); };
$('#charCancel').onclick = () => charEditor.close();
$('#charDelete').onclick = () => {
  const c = charDraft.original;
  if (!c || !confirm('删除角色「' + c.name + '」？')) return;
  if (lockedCharId === c.id) clearLockedChar();
  localChars.items = localChars.items.filter(item => item !== c);
  charEditor.close();
  saveLocalChars();
};
$('#charForm').onsubmit = e => {
  e.preventDefault();
  const { original, img } = charDraft;
  const name = $('#charName').value.trim(), content = $('#charContent').value;
  if (!name || (!original && charFull())) return;
  const group = $('#charGroup').value, favorite = $('#charFavorite').checked;
  const parts = original && charSelection(cfg.charLock);
  const c = localCharacter({ ...original, ...parseCharLock(content), name, group, favorite,
    img: img && original?.img, source: 'custom', raw: content });
  const upload = img && img !== original?.img ? { dataUrl: img } : null;
  if (original) {
    Object.assign(original, c);
    const selected = parts.find(p => p.card === original);
    if (selected) {
      selected.text = charLockText(original);
      syncCharSelection(parts);
    }
  } else localChars.items.push(c);
  if (charTab && !(charTab === '常用' && favorite)) charTab = group;
  $('#charSearch').value = '';
  charEditor.close();
  saveLocalChars(original || c, upload);
};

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
  charPicker = null;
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
  if (v === 'char') { openCharPicker(null); }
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
