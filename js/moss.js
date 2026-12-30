/* =========================================================================
   js/moss.js — MOSS 词库、体位库、底稿引擎与结构化 Layout JSON 修复
   ========================================================================= */
'use strict';

/* ================================================================
   3.5 MOSS 底稿引擎（做法移植自 Overstar66/prompt-workbench · MIT）
   ----------------------------------------------------------------
   它那套的核心是「规则拼底稿 → LLM 只润色不增删」：
     · 底稿＝固定骨架：人数+名字 → 每人一行 → 场景一行，标签按句子成分落位，
       一个不漏（不靠模型自己记），所以模型只负责把句子写顺
     · 角色外观预存在词库里（中文五字段），哪类缺才补哪类，用户写了的优先
     · 润色 prompt 写死「不得新增/删除/替换已写的服装、发色、瞳色、道具、姿势」
     · 负向跟底稿语言走（中文串 / 英文 tag 两套），并按正向内容自适应剔除冲突词（无码就不该再写马赛克）
   数据在 data/mosslib.js（window.WB_MOSSLIB），由 tools/build_moss_lib.py 生成。

   两条路线配合用：
     ① 底稿：不花 token，把「角色锁定 + 已选标签」变成一段能直接进正向框的中文
     ② 润色：拿底稿当前内容交给 AI 改写成通顺段落，硬约束保证不丢词
   ================================================================ */
const MOSS_GROUPS = ['外形', '服装', '动作', '道具', '场景', '角色', '风格'];
const MOSS_LIMIT = 22;      /* 每类最多拼几个；再多句子就散了 */

function mossLib() { return (typeof window !== 'undefined' && window.WB_MOSSLIB) || null; }
function mossCfg() {
  if (!cfg.moss || typeof cfg.moss !== 'object' || Array.isArray(cfg.moss)) cfg.moss = {};
  cfg.moss.lang = 'en';   /* 语言开关已下线：只留英文档，顺手把老存档的 'zh' 归一 */
  return cfg.moss;
}
/* 2026-11-15：语言开关下线，只保留英文档（底稿 / 正文 / 负向 / 交稿体检全走 en）。
   老存档里 cfg.moss.lang 可能还是 'zh'，这里直接不读它，保证界面与产出不会再回到中文档；
   负向框里残留的中文自动词由下面的 negLangOnLoad 一次性换成英文。 */
function mossLang() { return 'en'; }
function mossStyle() { return String(mossCfg().style || '动漫风格，柔和光线'); }

/* 库里英文存下划线（silver_hair），界面上一律空格 —— 查表前统一成空格版小写 */
function mossKey(t) { return String(t || '').trim().replace(/_/g, ' ').toLowerCase(); }

/* ---- MOSS 词库的通用取数与检索（界面「MOSS 词库」抽屉 + 模型的 search_moss 工具共用）
   以前这份库只服务底稿：模型只知道「有这么个东西、程序已经用过了」，等于什么都没拿到。
   这里把 18024 条摊平成 {en, zh, g, nsfw}，界面能看、模型能查，一句话里两件事都用得上。 */
let _mossRowsAll = null;
function mossRows(group) {
  const L = mossLib();
  if (!L || !L.g) return [];
  if (!_mossRowsAll) {
    _mossRowsAll = [];
    MOSS_GROUPS.forEach(g => (L.g[g] || []).forEach(x => _mossRowsAll.push({ en: x[1], zh: x[0], nsfw: +x[2] ? 1 : 0, g })));
  }
  return group ? _mossRowsAll.filter(r => r.g === group) : _mossRowsAll;
}
function mossGroupRows() {
  const L = mossLib();
  if (!L || !L.g) return [];
  return MOSS_GROUPS.map(g => ({ g, n: (L.g[g] || []).length }));
}
function mossTotal() { return mossRows().length; }
/* 打分口径跟 searchTags 一致：完全相等 > 前缀 > 包含 > 多词命中 */
function searchMoss(q, group, limit) {
  const k = mossKey(q), qz = String(q || '').trim();
  if (!k) return [];
  const out = [];
  mossRows(group && mossLib() && mossLib().g[group] ? group : '').forEach(r => {
    const en = mossKey(r.en), zh = r.zh || '';
    let s = 0;
    if (en === k || zh === qz) s = 200;
    else if (en.startsWith(k) || (zh && zh.startsWith(qz))) s = 120;
    else if (en.indexOf(k) >= 0 || (zh && zh.indexOf(qz) >= 0)) s = 80;
    if (!s) qz.split(/\s+/).filter(w => w.length > 1).forEach(w => {
      const wk = mossKey(w);
      if (en.indexOf(wk) >= 0 || zh.indexOf(w) >= 0) s += 12;
    });
    if (s) out.push([s, r]);
  });
  out.sort((a, b) => b[0] - a[0] || String(a[1].en).length - String(b[1].en).length);
  return out.slice(0, limit || 20).map(x => x[1]);
}
/* ---- 体位库（data/positions.js → window.WB_POSITIONS）
   754 条中英对照：英文名 + 中文名 + 分类（面对面/后入/骑乘/站立/坐姿/跪姿/躺卧/口交/舔阴/69/肛交/其他）
   + 站方标签 + 难度。MOSS 流派吃自然语言，而体位名大多只是比喻（Zombie / Tulip / Abyss / Zeal），
   光给名字等于给不了姿势——所以检索结果必须连中文名、分类、标签一起返回，
   模型才知道 Zombie 是「坐着、女方背对他」的口交，而不是画一个僵尸。 */
const POS_GROUPS = ['面对面', '后入', '骑乘', '站立', '坐姿', '跪姿', '躺卧', '口交', '舔阴', '69', '肛交', '其他'];
function posLib() { return (typeof window !== 'undefined' && window.WB_POSITIONS) || null; }
let _posRowsAll = null;
function posRows(group) {
  const L = posLib();
  if (!L || !L.g) return [];
  if (!_posRowsAll) {
    _posRowsAll = [];
    POS_GROUPS.forEach(g => (L.g[g] || []).forEach(x => _posRowsAll.push({
      en: x[0],
      zh: x[1],
      tags: String(x[2] || '').split(', ').filter(Boolean),
      level: +x[3] || 0,
      g: g
    })));
  }
  return group ? _posRowsAll.filter(r => r.g === group) : _posRowsAll;
}
function posGroupRows() {
  const L = posLib();
  if (!L || !L.g) return [];
  return POS_GROUPS.filter(g => (L.g[g] || []).length).map(g => ({ g: g, n: L.g[g].length }));
}
function posTotal() { return posRows().length; }
function posLevelZh(n) { return ['', '简单', '中等', '危险'][n] || ''; }
/* 打分口径与 searchTags / searchMoss 一致：相等 > 前缀 > 包含 > 多词命中；标签也参与命中 */
function searchPos(q, group, limit) {
  const k = uniqKey(q).toLowerCase(), qz = String(q || '').trim();
  if (!k) return [];
  /* 查询词本身是分类名时（「后入」「口交」「站立」），整类都要捞出来 ——
     否则这些词只能命中名字里恰好带它的那几条，用户会以为库里没有这一类。 */
  const gq = POS_GROUPS.filter(g => g.indexOf(qz) >= 0 || qz.indexOf(g) >= 0);
  const out = [];
  posRows(group && posLib() && posLib().g[group] ? group : '').forEach(r => {
    const en = uniqKey(r.en).toLowerCase(), zh = r.zh || '';
    let s = 0;
    if (en === k || zh === qz) s = 200;
    else if (en.startsWith(k) || (zh && zh.startsWith(qz))) s = 120;
    else if (en.indexOf(k) >= 0 || (zh && zh.indexOf(qz) >= 0)) s = 80;
    if (!s && r.tags.some(t => uniqKey(t).toLowerCase().indexOf(k) >= 0)) s = 60;
    if (!s) qz.split(/\s+/).filter(w => w.length > 1).forEach(w => {
      const wk = uniqKey(w).toLowerCase();
      if (en.indexOf(wk) >= 0 || zh.indexOf(w) >= 0 || r.tags.some(t => uniqKey(t).toLowerCase().indexOf(wk) >= 0)) s += 12;
    });
    if (gq.indexOf(r.g) >= 0) s = Math.max(s, 90);
    if (s) out.push([s, r]);
  });
  out.sort((a, b) => b[0] - a[0] || String(a[1].en).length - String(b[1].en).length);
  return out.slice(0, limit || 20).map(x => x[1]);
}
/* 一行体位：英文 ｜ 中文 ｜ 分类 ｜ 标签 ｜ 难度（界面与 search_positions 共用） */
function posLine(r) {
  return `${r.en} ｜ ${r.zh} ｜ ${r.g}`
    + (r.tags.length ? ` ｜ ${r.tags.join(', ')}` : '')
    + (r.level ? ` ｜ 难度 ${posLevelZh(r.level)}` : '');
}
/* MOSS 角色库的一行：外观五字段（发/眼/服装/体型/胸围）拼成一句，界面与工具都用它 */
function mossCharLook(zh) {
  const L = mossLib();
  const c = (L && L.c && L.c[zh]) || null;
  if (!c) return '';
  return [c[1], c[2], c[3], c[4], c[5]].filter(Boolean).join('；');
}
/* MOSS 词库里的角色 → 角色锁定框。锁的是英文名：底稿走 mossCharIndex 能认出来，
   外观从库里补；写中文名进去的话 caption 里会多一串中文（正文只允许英文）。 */
function addMossChar(en) {
  const name = normTag(en);
  const list = charLockList();
  if (list.some(t => uniqKey(t) === uniqKey(name))) { toast(`${name} 已在角色锁定里`); return; }
  cfg.charLock = uniqJoin(list.concat([name])).join(', ');
  const el = $('#charLock');
  if (el) el.value = cfg.charLock;
  saveCfg(); renderCharLock(); renderFinal();
  toast(`已锁定 ${name}`);
}

let _mossCen = null;
function mossCharIndex() {
  if (_mossCen) return _mossCen;
  _mossCen = Object.create(null);
  const L = mossLib();
  if (L && L.c) Object.keys(L.c).forEach(zh => {
    const k = mossKey(L.c[zh][0]);
    if (k && !_mossCen[k]) _mossCen[k] = zh;
  });
  return _mossCen;
}

/* tag → {zh, gi}；MOSS 库里没有就退回 tags.js 的中文名 + 关键词猜类 */
function mossLook(tag) {
  const L = mossLib(), k = mossKey(tag);
  if (!k) return null;
  if (L && L.x && L.x[k]) return { zh: L.x[k][0], gi: L.x[k][1] };
  const t = TAGGED.get(tag);
  if (t && t.zh) return { zh: t.zh, gi: mossGuessGroup(tag) };
  // 部分发型分缝写法不在词库里，仍需保留手选的分缝和碎发。
  if (/^(?:cent(?:er|re)|middle|side)[ -]?part(?:ed|ing)?(?: hair)?$/.test(k)) return { zh: '', gi: 0 };
  return null;
}

/* 猜类顺序＝MOSS_GROUPS 的组号：0 外形 / 1 服装 / 2 动作 / 3 道具 / 4 场景 */
function mossGuessGroup(en) {
  const e = mossKey(en);
  if (/(hair|eye|bangs|twintail|ponytail|braid|heterochromia|freckle|skin|breast|navel|muscle)/.test(e)) return 0;
  /* 兽耳 / 光环 / 尾巴 / 翅膀 / 种族词：都是外形锚点，落在道具组会写成「身边放着 fox ears」 */
  if (/(\bear\b|ear fluff|halo|horn|wing|fang|tail|fox|kitsune|catgirl|cat girl|wolf|angel|demon|elf|girl|boy|side up|ahoge)/.test(e)) return 0;

  if (/(dress|skirt|shirt|uniform|coat|jacket|sweater|hoodie|panties|\bbra\b|lingerie|stocking|thighhigh|pantyhose|boot|shoe|glove|hat\b|ribbon|necktie|apron|kimono|yukata|swimsuit|bikini|leotard|bodysuit|sock|scarf|belt)/.test(e)) return 1;
  if (/(sitting|standing|kneel|lying|walking|running|holding|crouch|leaning|spread|bent|arms|crossed|hand|pose|looking|reaching|touching)/.test(e)) return 2;
  if (/(bed|room|beach|street|window|chair|sofa|desk|table|forest|sky|garden|classroom|cafe|bath|pool|wall|floor|door)/.test(e)) return 4;
  return 3;
}

/* 角色锁定里的每一项 → 带外观的角色对象；MOSS 库没有就退回本地角色库的英文外观 */
/* 角色锁定栏里的一串 tag 拆成两堆：
   · chars＝真角色（MOSS 角色库 / 本地角色库能精确对上的）
   · extras＝锚点附加 tag（blonde hair / yellow eyes / fox ears / halo 这类）
   ⚠️ 以前每一项都当一个角色，于是 draft 会吐出「4girls: …」和「fox ears: a girl.」这种废稿；
      而且 extras 进不了 look 池，hasHair/hasEyes 判不出来，库里 seia 默认的
      white hair / blue eyes / nun 就会盖掉用户自己写的锚点 —— 这两件事一起修。 */
function aiCharLockList() {
  return aiJob?.agent?.lock != null ? splitTags(aiJob.agent.lock) : charLockList();
}
// 多人锁定按整张卡分组。单张卡本身可以换行，作品名和相同外观也要在每人名下保留。
function mossCardAnchors(lock = aiJob?.agent?.lock ?? cfg.charLock) {
  if (!lock?.includes('\n') || !pdMoss() || !mossJson()) return '';
  const parts = charSelection(lock);
  if (parts.length < 2) return '';
  let n = 0;
  return parts.map(({ card, text }) => card
    ? `Character ${++n}: ${text}`
    : 'Additional anchors: ' + text).join('\n');
}
function mossLockSplit() {
  const L = mossLib(), cen = mossCharIndex();
  const chars = [], extras = [];
  aiCharLockList().forEach(raw => {
    const k = mossKey(raw);
    if (!k) return;
    let zh = '', row = null;
    if (L && L.c && L.c[raw]) { zh = raw; row = L.c[raw]; }
    else if (L && L.c && cen[k]) { zh = cen[k]; row = L.c[zh]; }
    if (row) {
      const tri = row[6] || [[], [], []];
      chars.push({
        name: row[0] || k, zh: zh, en: row[0] || k,
        hair: row[1] || '', eyes: row[2] || '', outfit: row[3] || '',
        body: row[4] || '', chest: row[5] || '',
        /* 库里英文是下划线，句子要用空格版 */
        ha: (tri[0] || []).map(mossKey), ea: (tri[1] || []).map(mossKey), oa: (tri[2] || []).map(mossKey)
      });
      return;
    }
    const hit = searchChars(k, 1)[0];
    /* 本地角色库是模糊匹配（作品名也能撞上），只认名字/标签精确相等的，别把「blue archive」认成角色 */
    const exact = hit && (mossKey(hit.tag) === k || mossKey(hit.name) === k || mossKey(hit.zh) === k);
    if (exact) {
      chars.push({
        name: hit.name || hit.tag || k, zh: hit.zh || k, en: hit.tag || k,
        hair: '', eyes: '', outfit: '', body: '', chest: '',
        ha: [], ea: [], oa: ((hit.auto) || []).map(a => a.en).filter(Boolean).slice(0, 10)
      });
      return;
    }
    /* 不是角色 → 当锚点 tag：库里有就用中文名与类目，没有就只认外形/服装类的猜测，
       免得「blue archive」这种作品名被猜成道具写成「身边放着 blue archive」 */
    const lk = mossLook(raw);
    if (lk && lk.gi >= 0 && lk.gi <= 4) { extras.push({ tag: raw, zh: lk.zh, gi: lk.gi }); return; }
    const gi = mossGuessGroup(raw);
    if (gi <= 1) extras.push({ tag: raw, zh: '', gi: gi });
  });
  return { chars: chars, extras: extras };
}
function mossChars() { return mossLockSplit().chars.slice(0, 4); }


/* 已选标签按成分分组；角色名本身不进池（避免「初音未来」被当成道具写进句子）
   extras＝角色锁定栏里那些不是角色的锚点 tag，按类目并进同一个池：
   它们进池之后 hasHair / hasEyes / hasOutfit 才判得出来，库里的默认外观才不会盖掉用户写的锚点。 */
function mossPool(chars, extras) {
  const pool = [[], [], [], [], []];
  const seen = new Set();
  const taken = new Set();
  (chars || []).forEach(c => { taken.add(mossKey(c.en)); if (c.zh) taken.add(c.zh); });
  (extras || []).forEach(p => {
    if (!p || p.gi < 0 || p.gi > 4) return;
    const key = p.zh || mossKey(p.tag);
    if (seen.has(key)) return;
    seen.add(key);
    pool[p.gi].push({ tag: p.tag, zh: p.zh || '' });
  });
  ST.pos.forEach(tag => {
    const k = mossKey(tag);
    if (taken.has(k) || taken.has(tag)) return;
    if (mossKey(tag) && aiCharLockList().some(l => mossKey(l) === k)) return;   /* 锚点已经在池里了，别重复 */
    const hit = mossLook(tag);
    if (!hit || hit.gi < 0 || hit.gi > 4) return;      /* 5 角色 / 6 风格 不进句子 */
    const key = hit.zh || k;
    if (seen.has(key)) return;
    seen.add(key);
    /* 「握住花束 / holding bouquet」这类动词开头的东西分在道具组，但句子成分是动作，
       拼出来会变成「身边放着握住花束」——挪回动作组 */
    let gi = hit.gi;
    if (gi === 3 && /^(holding|carrying|wearing|hugging|putting|raising|covering)\b/.test(k)) gi = 2;
    pool[gi].push({ tag: tag, zh: hit.zh });
  });
  return pool;
}

/* 多人画面里单独点选的标签没有指定归属，不能混进任一角色的外观。 */
function mossMultiDetails(pool) {
  const lines = [];
  const [look, cloth, act, prop, scene] = pool.map(group => group.slice(0, MOSS_LIMIT).map(p => mossKey(p.tag)));
  const selected = [...look, ...cloth, ...act, ...prop];
  if (selected.length) {
    lines.push('Selected details: ' + selected.join(', ') + '.',
      'Use the request to identify the owner of each detail. Never assign by list order or copy one change to everyone.');
  }
  if (scene.length) lines.push('Scene: ' + scene.join(', ') + '.');
  return lines;
}

/* 规则底稿：lang='zh' 出中文段落，'en' 出英文段落（同一份数据，换字段而已） */
function mossDraft(lang, cards = mossCardAnchors()) {
  const en = (lang || mossLang()) === 'en';
  if (en && cards) return [cards, ...mossMultiDetails(mossPool([], []))].join('\n');
  const split = mossLockSplit();
  let chars = split.chars.slice(0, 4);
  const pool = mossPool(chars, split.extras);
  const limit = a => a.slice(0, MOSS_LIMIT);
  const look = limit(pool[0]), cloth = limit(pool[1]), act = limit(pool[2]), prop = limit(pool[3]), scene = limit(pool[4]);
  const hasPool = !!(look.length || cloth.length || act.length || prop.length || scene.length);
  /* 英文模式无锁定角色且无已选标签时返回空串，避免硬塞 1girl / anime style, soft lighting 污染人数、性别与光影 */
  if (en && !chars.length && !hasPool) return '';
  const hasChars = chars.length > 0;
  if (!chars.length) chars = [{ name: 'subject', zh: '女孩', en: 'subject', hair: '', eyes: '', outfit: '', body: '', chest: '', ha: [], ea: [], oa: [] }];

  /* 已选标签里已有这一类，就不再拿角色库的默认外观去顶（用户写的优先，抄它的规矩） */
  const lookZh = look.map(p => p.zh);
  const hasHair = lookZh.some(z => /发|马尾|刘海|辫|呆毛/.test(z));
  const hasEyes = lookZh.some(z => /眼|瞳/.test(z));
  const hasOutfit = cloth.length > 0;

  /* 旧版底稿按人数分配。JSON 多人稿在下面单列未指定归属的标签。 */
  const share = (arr, i) => {
    if (chars.length <= 1) return arr;
    const per = Math.ceil(arr.length / chars.length);
    return arr.slice(i * per, (i + 1) * per);
  };
  const zhOf = p => p.zh || p.tag;   /* 锚点 tag 库里没有中文名时直接保留英文原文，别留空 */
  const enOf = p => mossKey(p.tag);

  const style = mossStyle();
  const n = chars.length;
  const sceneZh = scene.map(zhOf), sceneEn = scene.map(enOf);
  const lines = [];
  if (en) {
    /* 英文底稿只陈述已锁定事实（角色/外观/服装/动作/道具/场景），不硬写 1girl/2girls 与 soft lighting */
    if (hasChars) {
      lines.push((n === 1 ? 'Character: ' : 'Characters: ') + chars.map(c => mossKey(c.en)).join(', ') + '.', '');
    }
    if (n > 1 && mossJson()) {
      // 词池没有人物归属。保留每人的独立底稿，只按需求给对应人物覆盖同类特征。
      lines.push('Character defaults. Override only the affected feature of the intended person.');
      for (const c of chars) {
        const traits = [...c.ha, ...c.ea];
        if (c.oa.length) traits.push('wearing ' + c.oa.join(', '));
        if (traits.length) lines.push(mossKey(c.en) + ': ' + traits.join(', ') + '.');
      }
      lines.push(...mossMultiDetails(pool));
      return lines.join('\n').trim();
    }
    chars.forEach((c, i) => {
      const segs = [];
      const lk = [];
      if (!hasHair) lk.push.apply(lk, c.ha);
      if (!hasEyes) lk.push.apply(lk, c.ea);
      lk.push.apply(lk, share(look, i).map(enOf));
      if (lk.length) segs.push(lk.join(', '));
      const cl = [];
      if (!hasOutfit) cl.push.apply(cl, c.oa);
      cl.push.apply(cl, share(cloth, i).map(enOf));
      if (cl.length) segs.push('wearing ' + cl.join(', '));
      const a2 = share(act, i).map(enOf), p3 = share(prop, i).map(enOf);
      if (a2.length) segs.push(a2.join(', '));
      if (p3.length) segs.push('with ' + p3.join(', '));
      if (hasChars) lines.push(mossKey(c.en) + ': ' + (segs.join('; ') || 'locked character') + '.', '');
      else if (segs.length) lines.push('Locked elements: ' + segs.join('; ') + '.', '');
    });
    if (scene.length) lines.push('Scene: ' + sceneEn.join(', ') + '.');
    return lines.join('\n').trim();
  }
  const who = n === 1 ? '一个女孩' : n === 2 ? '两个女孩' : n === 3 ? '三个女孩' : '女孩们';
  const head = who + '：' + chars.map(c => c.zh || c.name).join('、') + '。'
    + (sceneZh.length ? sceneZh.join('，') + '，' : '') + style + '。';
  lines.push(head, '');
  chars.forEach((c, i) => {
    const segs = [];
    const lk = [];
    if (!hasHair && c.hair) lk.push(c.hair);
    if (!hasEyes && c.eyes) lk.push(c.eyes);
    lk.push.apply(lk, share(look, i).map(zhOf));
    if (lk.length) segs.push(lk.join('，'));
    const cl = [];
    if (!hasOutfit && c.outfit) cl.push(c.outfit);
    cl.push.apply(cl, share(cloth, i).map(zhOf));
    if (cl.length) segs.push('穿着' + cl.join('、'));
    const a2 = share(act, i).map(zhOf), p3 = share(prop, i).map(zhOf);
    if (a2.length) segs.push('正在' + a2.join('、'));
    if (p3.length) segs.push('身边放着' + p3.join('、'));
    lines.push((c.zh || c.name) + '：' + (segs.join('；') || '一个女孩') + '。', '');
  });
  if (scene.length) {
    lines.push('场景：' + sceneZh.join('，') + '。');
  }
  return lines.join('\n').trim();
}

/* 外观锁定串：润色时插在 system 后面，防它把发色/服装写串或改写 */
function mossGuard(lang) {
  const en = (lang || mossLang()) === 'en';
  const rows = mossChars().filter(c => c.hair || c.outfit || c.ha.length).map(c => {
    if (en) {
      const bits = [].concat(c.ha, c.ea, c.oa).slice(0, 10);
      return mossKey(c.en) + '=' + (bits.join(' ') || 'keep as written');
    }
    const bits = [c.hair, c.eyes, c.outfit].filter(Boolean);
    return (c.zh || c.name) + '=' + (bits.join(' / ') || '保持原文设定');
  });
  /* 用户自己锁的锚点排在库默认外观前面：库里的发色瞳色一旦和锁定串冲突，以锁定串为准 */
  const lock = aiCharLockList();
  if (lock.length) {
    rows.unshift(en
      ? 'user-locked anchors (keep verbatim, never translate or rewrite)=' + lock.join(', ')
      : '用户锁定的锚点（原样保留，不许翻译改写）＝' + lock.join('，'));
  }
  return rows.length ? '【外观锁定，不得更改或互换】' + rows.join('；') : '';
}

/* 负向 + 自适应：正向里出现「无码」就不该再拿「马赛克」当负向，否则自己打自己。
   两套词表仍在（中英按位对应），但 2026-11-15 语言开关下线后只出英文那一套：
   英文 CLIP 类底模只认英文 tag，一串中文混进英文负向等于没写。
   中文表留着给 negLangOnLoad 做老存档迁移（识别并替换旧的中文自动词）。 */
const MOSS_NEG_ZH = {
  full: '最差画质，低画质，普通画质，低分辨率，压缩噪点，模糊，错误的人体结构，畸形的手，多余的手指，缺失的手指，融合的手指，多出的肢体，缺失的肢体，长脖子，水印，签名，用户名，画师名，文字，标志，被裁切，出框，边框，马赛克，打码，遮挡',
  simple: '最差画质，低画质，错误的人体结构，畸形的手，多余的手指，水印，文字'
};
/* 与上面 26 条一一对应，顺序不动，方便两边对照改 */
const MOSS_NEG_EN = {
  full: 'worst quality, low quality, normal quality, lowres, jpeg artifacts, blurry, bad anatomy, poorly drawn hands, extra digits, missing fingers, fused fingers, extra limbs, missing limbs, long neck, watermark, signature, username, artist name, text, logo, cropped, out of frame, border, mosaic censoring, censored, bar censor',
  simple: 'worst quality, low quality, bad anatomy, poorly drawn hands, extra digits, watermark, text'
};
/* 按 OpenMOSS 官方 USERGUIDE 推荐口径精简的通用底词（官方推荐 5 词：nsfw, worst quality, bad anatomy, watermark, jpeg artifact；
   此处拆出 nsfw 随 cfg.nsfw 开关动态附带，并补 2 个高发手部防畸形词，共 6 词，避免长串通用词稀释 AI 场景定制负向权重）。 */
const MOSS_NEG_BASE_EN = [
  'worst quality', 'bad anatomy', 'poorly drawn hands', 'extra digits', 'watermark', 'jpeg artifact'
];
/* 触发词命中就把对应负向剔掉；drop 里中英两份都列，按语言各取所需（互不干扰） */
const MOSS_NEG_DROP = [
  { trig: /无码|无修正|uncensored|no mosaic|no censorship/i,
    drop: ['马赛克', '打码', '遮挡', 'mosaic censoring', 'censored', 'bar censor'] },
  { trig: /裸体|裸露|乳头|乳晕|小穴|nude|naked|topless|nsfw/i,
    drop: ['裸体', '裸露', '乳头', 'nude', 'naked', 'topless', 'nsfw'] },
  { trig: /Q版|chibi/i, drop: ['Q版', 'q版', 'chibi'] },
  /* 结构化正文里明确要画字（items 里的 text 项）：「文字 / 标志」这时不能当负向打自己 */
  { trig: /"label"\s*:\s*"text"/i, drop: ['文字', '标志', 'text', 'logo'] },
  /* 显式半身/近景裁剪图不反压 cropped / out of frame */
  { trig: /framed from|close-up|medium shot|upper body|upper chest|waist up|mid-thigh|bust shot|headshot/i,
    drop: ['被裁切', '出框', 'cropped', 'out of frame'] },
  /* 明确写了景深虚化 / bokeh 的图不反压 blurry */
  { trig: /\bbokeh\b|depth of field|softly blurred|blurred background|out of focus|shallow dof/i,
    drop: ['模糊', 'blurry'] },
  /* 正向明确要齐刘海/斜刘海时，避免误留刘海负向 */
  { trig: /\b(?:blunt|side-swept|heavy|thick)\s+bangs\b/i,
    drop: ['bangs', 'blunt bangs', 'wispy bangs', 'side-swept bangs', 'fringe'] }
];
/* 中英按位一一对应，切换语言时靠它把已填进负向框的词原地换掉 */
const MOSS_NEG_PAIRS = MOSS_NEG_ZH.full.split('，').map((z, i) => ({
  zh: z.trim(), en: (MOSS_NEG_EN.full.split(',')[i] || '').trim()
}));
/* 把负向框里「自动生成的那些词」翻成目标语言，用户手写的词原样留着。
   返回是否真的换过（换过才需要重渲染 + 存盘） */
function mossNegFlip(en) {
  if (!ST.neg.length) return false;
  const hit = t => MOSS_NEG_PAIRS.find(p => uniqKey(en ? p.zh : p.en) === uniqKey(t));
  let n = 0;
  const out = ST.neg.map(t => {
    const p = hit(t);
    if (!p) return t;
    n++;
    return en ? p.en : p.zh;
  });
  if (!n) return false;
  ST.neg = uniqJoin(out.filter(Boolean));
  return true;
}
/* 老存档迁移：底稿语言已是 EN、负向框里还躺着上一版的中文自动词 → 开机就换过来。
   只翻词表里的词，手写负向原样保留；不涉及界面（后面 init 会整片重渲染） */
(function negLangOnLoad() {
  if (mossLang() !== 'en') return;
  mossNegFlip(true);  // 启动时只转换显示，不回写存档
})();
function mossNeg(level) {
  const lv = String(level || 'full').toLowerCase();
  if (/^(off|none|no|0|false|关)$/.test(lv)) return '';
  const en = mossLang() === 'en';
  const pack = en ? MOSS_NEG_EN : MOSS_NEG_ZH;
  const simple = lv === 'simple' || lv === 'lite' || lv === '精简';
  let toks = (simple ? pack.simple : pack.full).split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const pos = (String(ST.caption || '') + ' ' + ST.pos.join(' ')).toLowerCase();
  const drop = new Set();
  MOSS_NEG_DROP.forEach(r => { if (r.trig.test(pos)) r.drop.forEach(w => drop.add(w.toLowerCase())); });
  const out = [], seen = new Set();
  toks.forEach(t => {
    const k = t.toLowerCase();
    if (seen.has(k) || drop.has(k)) return;
    seen.add(k); out.push(t);
  });
  return out.join(en ? ', ' : '，');
}

/* ---- 一次到位的三段小工具（2026-11-14：底稿/润色/负向合并进「生成提示词」） ---- */
/* 2026-11-20：模型偶尔把 finish 的其它参数一起写进 caption 顶层（negative / reply / size），
   这些键会原样进正文 —— 负向词混进正向提示词，正文里还平白多出 "reply"、"size" 两个字段。
   正文顶层只该有 summary / shot / items，多出来的一律剥掉再回写成单行 JSON。
   解析不了的不动，交给 mossJsonOf 去报结构错。 */
const MOSS_CAP_TOP = ['summary', 'shot', 'items', 'bbox_coord_space', 'bbox_format'];
function mossBboxSpaceOK(o) {
  return (!('bbox_coord_space' in o) || o.bbox_coord_space === 'abs_centralized')
    && (!('bbox_format' in o) || o.bbox_format === 'yxyx');
}
function mossBox(value, size) {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(Number.isFinite)) return null;
  const b = value.map(Math.round);
  if (!(b[0] < b[2] && b[1] < b[3])) return null;
  if (size && (b[0] < -size.h / 2 || b[2] > size.h / 2 || b[1] < -size.w / 2 || b[3] > size.w / 2)) return null;
  return b;
}

/* 对齐 MOSS-Image 官方 Layout 格式：含合法 bbox 时顶层带 abs_centralized / yxyx 声明，无 bbox 时不保留多余坐标系键 */
function mossSyncBboxMeta(o, notes = [], size) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  const compatible = mossBboxSpaceOK(o);
  let changed = false, kept = false, removed = 0;
  for (const it of Array.isArray(o.items) ? o.items : []) {
    if (!it || typeof it !== 'object' || !('bbox' in it)) continue;
    const b = compatible && mossBox(it.bbox, size);
    if (!b) {
      delete it.bbox;
      removed++;
      changed = true;
      continue;
    }
    kept = true;
    if (it.bbox?.some((v, i) => v !== b[i])) {
      it.bbox = b;
      changed = true;
      notes.push('bbox 已取整');
    }
  }
  if (removed) notes.push('丢掉 ' + removed + ' 个不合格 bbox' + (compatible ? '' : '（坐标系或格式不匹配）'));
  if (kept) {
    if (o.bbox_coord_space !== 'abs_centralized') { o.bbox_coord_space = 'abs_centralized'; changed = true; }
    if (o.bbox_format !== 'yxyx') { o.bbox_format = 'yxyx'; changed = true; }
  } else {
    if ('bbox_coord_space' in o) { delete o.bbox_coord_space; changed = true; }
    if ('bbox_format' in o) { delete o.bbox_format; changed = true; }
  }
  return changed;
}
function mossTopClean(cap) {
  const t = String(cap == null ? '' : cap).trim();
  if (t.charAt(0) !== '{') return cap;
  let o;
  try { o = JSON.parse(t); } catch (e) { return cap; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return cap;
  const extra = Object.keys(o).filter(k => MOSS_CAP_TOP.indexOf(k) < 0);
  extra.forEach(k => { delete o[k]; });
  if (!extra.length) return cap;
  return JSON.stringify(o);
}
/* 从 finish 的 data 里取正文；模型偶尔仍按 tag 流习惯填 positive，兜一下 */
function mossPickCaption(data) {
  if (typeof data === 'string') {
    const body = cleanCaption(data);
    try { data = JSON.parse(body); } catch { return body; }
  }
  const d = data || {};
  let cap = mossTopClean(cleanCaption(d.caption));
  if (!cap && Array.isArray(d.positive) && d.positive.length) cap = cleanCaption(d.positive.join(' '));
  /* 2026-11-20：另一个常见歪法是「把 JSON 摊在 finish 参数顶层」—— summary / shot / items
     与 negative / size 平级，caption 留空。以前这种会被判「AI 交的是空的」，重交一次还是空，
     正文不落、图也出不来了（日志里 JSON 明明齐全）。这里按 JSON 流派把顶层三键重组成正文。 */
  if (!cap && d.summary && typeof d.summary === 'object' && !Array.isArray(d.summary)) {
    cap = mossTopClean(cleanCaption(d));
  }
  return cap;
}
/* 模型没走 finish、直接把正文写成一段回复（正文里就是那坨 JSON，或 JSON 前后带解释）：
   JSON 流派下把最外层的 {} 抠出来当正文 —— 结构不合规的不认，仍旧走原来的「没交稿」报错。
   只做兜底，不改变「模型正常调 finish」的任何行为。 */
function mossTextCaption(txt) {
  const t = cleanCaption(txt);
  if (!t) return '';
  const a = t.indexOf('{');
  if (a < 0) return '';
  const b = t.lastIndexOf('}');
  const body = b > a ? t.slice(a, b + 1) : t.slice(a);
  /* 2026-11-22：先过宽松修复再判 —— 尾逗号 / 围栏 / 截断都能救，不再一歪就判「没交稿」 */
  const fx = mossCapFix(body);
  return (fx.ok && fx.cap.charAt(0) === '{') ? fx.cap : '';
}
/* ---- 结构化正文（Layout JSON）的解析与体检 ----
   只有正文以 { 开头才当 JSON 看，散文流派照旧走下面的老规则。
   解析借 jsonRepair：模型偶尔漏个右括号，能补就补，补不了才判不合规。 */
const MOSS_JSON_LABELS = ['character', 'object', 'text', 'photo_background'];
/* 仅在没有可用分类时推断。文字看原文字段，人物和背景看描述的主体，
   避免把人物句末提到的背景、道具后面的持有人当作主体。 */
function mossInferLabel(it) {
  if (String(it.text ?? '').trim()) return 'text';
  const hint = [it.label, it.type].map(v => String(v || '').trim().toLowerCase());
  if (hint.some(v => /^(background|backdrop|bg|scene|environment|背景)$/.test(v))) return 'photo_background';
  if (hint.some(v => /^(person|human|male_character|female_character|角色|人物)$/.test(v))) return 'character';
  if (hint.some(v => /^(prop|item|道具|物件)$/.test(v))) return 'object';
  const head = String(it.caption || it.meta || it.desc || '')
    .split(/[.,;:，。；：]|\b(?:held by|worn by|behind|against|in front of)\b/i, 1)[0];
  const scene = head.search(/\b(?:background|backdrop|landscape|scenery|environment|skyline|sky(?![ -]blue)|mountains?)\b|背景|远景|天空|山峦/i);
  const person = head.search(/\b(?:character|person|woman|man|girl|boy|nurse|figure|hair|eyes|wears|wearing)\b|人物|女子|男子|少女|青年|护士/i);
  if (scene >= 0 && (person < 0 || scene < person)) return 'photo_background';
  return person >= 0 ? 'character' : 'object';
}
/* 旧稿曾把缺失的 label 一律补成 character。明确的非人物分类优先，
   两个非人物分类冲突时沿用标准字段 label。只处理解析副本里的 items。 */
function mossNormalizeLabels(items, infer) {
  let changed = false;
  for (const it of items) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
    let label = String(it.label || '').trim().toLowerCase();
    const type = String(it.type || '').trim().toLowerCase();
    if (!MOSS_JSON_LABELS.includes(label) || label === 'character') {
      if (MOSS_JSON_LABELS.includes(type)) label = type;
      else if (label !== 'character' && infer) label = mossInferLabel(it);
    }
    if (!MOSS_JSON_LABELS.includes(label)) continue;
    if (it.label !== label || 'type' in it) {
      it.label = label;
      delete it.type;
      changed = true;
    }
  }
  return changed;
}
function mossJsonOf(cap, inferLabels = false, allowPartialShot = false) {
  const t = String(cap || '').trim();
  if (t.charAt(0) !== '{') return { is: false };
  const r = jsonRepair(t);
  if (!r.ok) return { is: true, ok: false, why: 'JSON 解析不了（缺括号 / 引号，或多了一个逗号）' };
  const o = r.value;
  const s = (o && typeof o === 'object' && !Array.isArray(o)) ? o.summary : null;
  if (!s || typeof s !== 'object') return { is: true, ok: false, why: '缺 summary 段' };
  if (typeof s.caption !== 'string' || !s.caption.trim()) return { is: true, ok: false, why: 'summary.caption 是空的' };
  const items = Array.isArray(o.items) ? o.items : null;
  if (!items || !items.length) return { is: true, ok: false, why: 'items 是空的' };
  /* 2026-11-16 新增「动作与镜头」维度：shot{camera, composition, action}。
     缺席不算结构错（老稿子照旧能看、能发），但形状错了要报；是否必填由交稿体检（mossCapBad）另判 */
  const shot = o.shot;
  let shotOk = false;
  if (shot != null) {
    if (typeof shot !== 'object' || Array.isArray(shot)) {
      return { is: true, ok: false, why: 'shot 要写成对象 {"camera":"…","composition":"…","action":"…"}' };
    }
    const miss = ['camera', 'composition', 'action'].filter(k => !String(shot[k] == null ? '' : shot[k]).trim());
    if (miss.length && !allowPartialShot) return { is: true, ok: false, why: 'shot 缺 ' + miss.join(' / ') + '（镜头、构图、人物动作三个都要写）' };
    shotOk = !miss.length;
  }
  const labelsChanged = mossNormalizeLabels(items, inferLabels);
  if (items.some(it => !it || !MOSS_JSON_LABELS.includes(it.label))) return { is: true, ok: false, why: 'items 的 label 只能是 character / object / text / photo_background' };
  const noTxt = items.find(it => String(it.label).toLowerCase() === 'text' && (typeof it.text !== 'string' || !it.text.trim()));
  if (noTxt) return { is: true, ok: false, why: 'text 项没给 text 原文' };
  if (!mossBboxSpaceOK(o) || items.some(it => 'bbox' in it && !mossBox(it.bbox))) {
    return { is: true, ok: false, why: 'bbox 必须是 abs_centralized / yxyx 的 4 个有限数字，且 y0<y1、x0<x1' };
  }
  return { is: true, ok: true, obj: o, shot: shotOk, text: r.fixed || labelsChanged ? JSON.stringify(o) : t, fixed: !!r.fixed };
}
/* ---- 交稿正文的「宽松修复」（2026-11-22，用户：「反推 加兼容，不要严格走格式」「生成提示词也一样」）----
   模型交结构化正文时的常见瑕疵：代码块围栏、前后带解释、尾巴被掐断、末尾多字符、
   bbox 写成负数或坐标反了、shot 缺键、items 的 label 乱写、顶层混进 negative / reply / size。
   以前任一瑕疵都让 mossCapBad 判「不合规」→ 打回重交，重交还错就整条丢掉。
   这里统一先修：能补的补，不合法又没用的字段直接丢；JSON 彻底救不回来时，
   退化成「从 JSON 里抽出来的成句文字」当正文 —— 至少描述还在。
   返回 { cap, note, ok }：note 为空＝原稿本来就合规、一个字没动；ok=false＝彻底救不回来。 */
function mossUnesc(s) {
  try { return JSON.parse('"' + String(s).replace(/\\+$/, '') + '"'); }
  catch (e) { return String(s).replace(/\\"/g, '"').replace(/\\\\/g, '\\').replace(/\\n/g, ' '); }
}
/* 从半截 / 坏掉的 JSON 里把 caption / meta 字段抢出来，重组成最小可用结构 */
function mossPickCapSeg(seg) {
  const re = /"(caption|meta)"\s*:\s*"((?:\\.|[^"\\])*)"/g;
  const caps = [];
  let m;
  while ((m = re.exec(String(seg || '')))) {
    const v = mossUnesc(m[2]).trim();
    if (v && caps.indexOf(v) < 0) caps.push(v);
  }
  if (!caps.length) return null;
  const o = { summary: { caption: caps[0] }, items: [] };
  caps.slice(1).forEach(caption => o.items.push({ caption }));
  return o;
}
/* 结构里所有「描述性文字」拼起来，用来判「救回来的内容够不够用」 */
function mossJsonText(o) {
  const out = [];
  const s = (o && o.summary) || {};
  if (typeof s.caption === 'string') out.push(s.caption);
  ((o && o.items) || []).forEach(it => {
    if (!it) return;
    if (typeof it.caption === 'string') out.push(it.caption);
    if (typeof it.meta === 'string') out.push(it.meta);
    if (typeof it.text === 'string') out.push(it.text);
  });
  return out.join(' ').trim();
}
/* 结构归一：顶层只留 summary / shot / items；summary.caption 空就按顶层 caption、items 拼；
   统一分类；bbox 不合格（非 4 数 / 坐标反）直接删 —— bbox 本来就是可选项。 */
function mossCapNorm(o, size) {
  const fix = [];
  const topCap = typeof o.caption === 'string' ? o.caption.trim() : '';
  const extra = Object.keys(o).filter(k => MOSS_CAP_TOP.indexOf(k) < 0);
  if (extra.length) { extra.forEach(k => { delete o[k]; }); fix.push('剥掉顶层 ' + extra.join('/')); }
  let s = o.summary;
  if (!s || typeof s !== 'object' || Array.isArray(s)) {
    s = {};
    if (topCap) { s.caption = topCap; fix.push('summary 按顶层 caption 补上'); }
    o.summary = s;
  }
  if (!String(s.caption == null ? '' : s.caption).trim()) {
    const alt = ['text', 'desc', 'description'].map(k => String(s[k] == null ? '' : s[k]).trim()).find(Boolean);
    if (alt) { s.caption = alt; fix.push('summary.caption 改取同义字段'); }
  }
  if (!Array.isArray(o.items)) {
    if (o.items) { o.items = [o.items]; fix.push('items 包成数组'); }
    else o.items = [];
  }
  const items = o.items.filter(it => it && typeof it === 'object' && !Array.isArray(it));
  if (items.length !== o.items.length) fix.push('丢掉 ' + (o.items.length - items.length) + ' 个非对象 item');
  o.items = items;
  mossNormalizeLabels(items, true);
  let em = 0;
  items.forEach(it => {
    if (it.label === 'text' && (typeof it.text !== 'string' || !it.text.trim())) {
      it.label = 'object';
      delete it.text;
      fix.push('无可读原文的 text 项改为 object');
    }
    if (!String(it.caption == null ? '' : it.caption).trim() && !String(it.meta == null ? '' : it.meta).trim()) {
      const t = ['text', 'desc'].map(x => String(it[x] == null ? '' : it[x]).trim()).find(Boolean);
      if (t) it.caption = t; else em++;
    }
  });
  if (em) fix.push(em + ' 个 item 没写 caption');
  if (!String(s.caption == null ? '' : s.caption).trim() && items.length) {
    const j = items.map(it => String(it.caption || it.meta || '').trim()).filter(Boolean).join(' ');
    if (j) { s.caption = j; fix.push('summary.caption 用 items 描述拼上'); }
  }
  if (o.shot != null) {
    if (typeof o.shot !== 'object' || Array.isArray(o.shot)) { delete o.shot; fix.push('shot 不是对象，已丢掉'); }
    else {
      const miss = ['camera', 'composition', 'action'].filter(k => !String(o.shot[k] == null ? '' : o.shot[k]).trim());
      if (miss.length === 3) { delete o.shot; fix.push('shot 是空的，已丢掉'); }
      else if (miss.length) fix.push('shot 缺 ' + miss.join('/') + '，其余留着');
    }
  }
  mossSyncBboxMeta(o, fix, size);
  return fix;
}
/* 结构彻底救不回来：把 JSON 文本里成句的字符串抽出来当正文（短串、URL、标签名会被滤掉） */
function mossCapText(seg) {
  const re = /"((?:\\.|[^"\\])*)"/g;
  const parts = [];
  let m;
  while ((m = re.exec(String(seg || '')))) {
    const v = mossUnesc(m[1]).replace(/\s+/g, ' ').trim();
    if (v.length >= 24 && /\s/.test(v) && !/^https?:/i.test(v) && parts.indexOf(v) < 0) parts.push(v);
  }
  const out = parts.join(' ').trim();
  return out.length >= 40 ? out : '';
}
function mossCapFix(cap, size) {
  const t = typeof cap === 'object' ? cleanCaption(cap) : String(cap ?? '').trim();
  if (!t) return { cap: '', note: '', ok: false };
  /* 不是 JSON、或前面有一大段解释（说明它其实是散文）→ 一个字不动 */
  const bare = t.replace(/```[a-zA-Z]*/g, '').trim();
  const a = bare.indexOf('{');
  if (a < 0 || (bare.charAt(0) !== '{' && a > 60)) return { cap: t, note: '', ok: true };
  const notes = [];
  if (bare !== t) notes.push('去掉代码块围栏');
  if (a > 0) notes.push('去掉 JSON 前的说明');
  /* 截断看「末尾是不是右花括号」，不能只看 lastIndexOf('}')：半截稿里 summary 的 } 也长得一样 */
  const tail = bare.slice(a);
  const closed = /\}\s*$/.test(tail);
  if (!closed) notes.push('正文被截断');
  const seg = closed ? tail.slice(0, tail.lastIndexOf('}') + 1) : tail;
  const good = mossJsonOf(seg, true);
  const stray = (good.is && good.ok) ? Object.keys(good.obj).filter(k => MOSS_CAP_TOP.indexOf(k) < 0) : [];
  if (good.is && good.ok && !good.fixed && !stray.length) {
    const bbSynced = mossSyncBboxMeta(good.obj, notes, size);
    const clean = (!notes.length && !bbSynced) ? good.text : JSON.stringify(good.obj);
    return { cap: clean, note: notes.join('；'), ok: true };
  }
  /* jsonRepair 能「剪尾巴 + 补闭合」装出来的成功（good.fixed）也算修过：
     这种必须回写成它能解析的那份，不能把原文直接放出去 —— 原文自己还是不合法的 */
  let o = (good.is && good.ok) ? good.obj : null;
  if (o) { if (good.fixed) notes.push('已修复 JSON 结构'); }
  else {
    const r = jsonRepair(seg);
    if (r.ok) o = r.value;
  }
  const fragmentsOnly = !o;
  if (!o) { o = mossPickCapSeg(seg); if (o) notes.push('按 caption 字段抢回可用描述'); }
  if (o && typeof o === 'object' && !Array.isArray(o)) {
    mossCapNorm(o, size).forEach(x => notes.push(x));
    const body = JSON.stringify(o);
    if (mossJsonText(o).length >= 24 || mossJsonOf(body, false, true).ok) {
      return { cap: body, note: notes.join('；'), ok: true, ...(fragmentsOnly ? { fragmentsOnly } : {}) };
    }
  }
  const txt = mossCapText(seg);
  if (txt) return { cap: txt, note: '结构化正文解析不了，已按其中的描述当正文', ok: true };
  return { cap: t, note: notes.join('；'), ok: false };
}
/* 历史 PNG、手填提示词可能在 Layout 两端带 LoRA 触发词，与当前固定词无关。
   仅识别完整的 JSON 对象，解析失败不得截掉损坏的尾部再回写。 */
function mossLayoutParts(cap) {
  const text = String(cap ?? '').trim();
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0) return { prefix: '', suffix: '', doc: null, text };
  const doc = JSON.parse(text.slice(start, end < start ? undefined : end + 1));
  if (doc?.summary && Array.isArray(doc.items)) mossNormalizeLabels(doc.items, true);
  return { prefix: text.slice(0, start), suffix: text.slice(end + 1), doc, text };
}
/* 真正发给模型的那段正文：JSON 压成单行（换行缩进对文本编码器没好处，还白占长度）。
   散文原样返回。2026-11-22：发送形态固定整段 JSON，「只发正文」已下线（见 TECH §64）。 */
function mossSendText(cap) {
  const t = String(cap || '').trim();
  if (!t) return '';
  // 触发词可能在 JSON 两端，分类修复后原样拼回。
  if (t.includes('{') && (!t.startsWith('{') || !t.endsWith('}'))) {
    try {
      const {doc, prefix, suffix} = mossLayoutParts(t);
      if (doc?.summary && Array.isArray(doc.items) && (prefix || suffix)) {
        mossSyncBboxMeta(doc);
        return prefix + JSON.stringify(doc) + suffix;
      }
    } catch { /* 残缺 JSON 沿用原来的修复流程 */ }
  }
  const j = mossJsonOf(t, true);
  if (!j.ok) return j.is && j.why.startsWith('bbox') ? mossCapFix(t).cap : t;
  mossSyncBboxMeta(j.obj);
  return JSON.stringify(j.obj);
}
/* 交稿体检：空 / 语言不对 / 照抄底稿，三种都该打回重交
   ⚠️ 语言按「占比」判、方向跟着「语言」设置走（2026-11-15 起正文也受语言管）：
     · 语言=EN：汉字占比过高才算交成中文；正文要求画「背上写着古诗」时模型抄诗句是正确写法，
       9 个汉字就会撞上旧的 >=8 门槛，把好稿判成「交的是中文」。
     · 语言=中文：整段几乎没汉字、字母一大堆才算交成英文（角色名、专名夹在中文里不算）。
   JSON 稿另有一套：结构合规性由 mossJsonOf 判，语言只在各 caption 段里数（meta / text 本来就不受限）。 */
function mossCapBad(cap, draft) {
  const t = String(cap || '').trim();
  if (!t) return 'AI 交的是空的';
  const en = mossLang() === 'en';
  const cjkOf = s => (String(s || '').match(/[\u4e00-\u9fa5]/g) || []).length;
  const latOf = s => (String(s || '').match(/[A-Za-z]/g) || []).length;
  /* 一段字段算不算「写错语言」：中文档 = 汉字几乎没有而字母一大把；英文档 = 汉字多且压过字母 */
  const wrongLang = f => {
    const cjk = cjkOf(f), latin = latOf(f);
    return en ? (cjk >= 8 && cjk * 4 > latin) : (cjk < 10 && latin >= 40 && latin > cjk * 8);
  };
  const which = en ? '中文' : '英文';
  const j = mossJsonOf(t);
  if (j.is) {
    /* 2026-11-22（用户：「生成提示词也一样 兼容性强一些」）：结构瑕疵不再打回重交。
       mossCapFix 已经把能修的修了（顶层杂键 / 缺 summary / label / bbox / 尾逗号），
       走到这里只剩「items 空」「shot 缺键」这类不影响正文可用性的问题 —— 放过，
       由调用方把 note 写进完成提示。真正解析不了（坏到抽不出成句描述）才算不合格。 */
    if (!j.ok) {
      if (/items 是空的|shot 要写成对象|shot 缺|label|text 项没给|bbox/.test(j.why)) return '';
      return 'AI 交的结构化正文不合规：' + j.why;
    }
    /* shot 段是「动作与镜头」这个维度的落点，缺了出图没人锚镜头 —— 只提示，不打回 */
    if (mossJson() && !j.shot) return '';
    /* 逐字段判：item 的 caption 很长，合起来算占比会把一段整篇写错语言的 summary.caption 稀释掉。
       meta 与 text 项本来就该是另一种语言，不参与。shot 三个字段参与。 */
    const sh = j.obj.shot || {};
    const main = String((j.obj.summary || {}).caption || '');
    const fields = [main]
      .concat(['camera', 'composition', 'action'].map(k => String(sh[k] == null ? '' : sh[k])))
      .concat((j.obj.items || []).map(it => String((it && it.caption) || '')));
    if (fields.some(wrongLang)) return '正文交的是' + which + '，需要用' + (en ? '英文' : '中文') + '写';
    const norm = s => String(s || '').replace(/[\s,，.。;；:：、"'“”‘’]/g, '').toLowerCase();
    if (draft && norm(main) && norm(main) === norm(draft)) return 'AI 把底稿原样贴回来了，需要重写';
    return '';
  }
  if (wrongLang(t)) return 'AI 交的是' + which + '，需要用' + (en ? '英文段落' : '中文段落');
  const norm = s => String(s || '').replace(/[\s,，.。;；:：、"'“”‘’]/g, '').toLowerCase();
  if (draft && norm(t) && norm(t) === norm(draft)) return 'AI 把底稿原样贴回来了，需要重写';
  if (draft && norm(t) && norm(draft).indexOf(norm(t)) >= 0 && norm(t).length > norm(draft).length * 0.8) {
    return 'AI 基本照抄了底稿，需要重写';
  }
  return '';
}
/* 被判语言不对时，把「另一语言那一段」捞出来当原文——
   否则界面上摆的是开头几十个字母/汉字，用户只会觉得「明明语言是对的，你在说什么」 */
function mossZhSample(s, n) {
  const m = String(s || '').match(/[\u4e00-\u9fa5][\u4e00-\u9fa5，。、；：""''？！…\s]{3,}/);
  return m ? m[0].replace(/\s+/g, ' ').trim().slice(0, n || 40) : '';
}
function mossLatSample(s, n) {
  const m = String(s || '').match(/[A-Za-z][A-Za-z'’,.\s-]{9,}/);
  return m ? m[0].replace(/\s+/g, ' ').trim().slice(0, n || 60) : '';
}
/* 负向拆成数组填进负向框（MOSS 原速档吃中文，加速档 CFG=1 不读负向；英文档给英文 tag 底模） */
function mossNegList(level) {
  return uniqJoin(String(mossNeg(level) || '').split(/[,，]/).map(s => s.trim()).filter(Boolean));
}
/* 合并「AI 按当前画面定制的负向（放最前面，权重最高）+ 精简画质/畸形/水印底词」：
   同时按当前正向正文执行 MOSS_NEG_DROP 冲突剔除与大小写去重。 */
function mossNegConflicts(pos, layout) {
  const drop = new Set();
  MOSS_NEG_DROP.forEach(r => { if (r.trig.test(pos)) r.drop.forEach(w => drop.add(w.toLowerCase())); });
  // 偏分、正中分和真实刘海按整幅图避让，多人中任一人需要就不能全局压掉。
  if (layout) {
    const protect = words => words.forEach(word => drop.add(word));
    if (/\b(?:side[ -]?part(?:ed|ing)?|off[ -]cent(?:er|re) part(?:ed|ing)?|parted (?:to|on) (?:one|the) side)\b/i.test(pos))
      protect(['side part', 'side parted', 'side parting', 'side-part', 'side-parted', 'side-parting']);
    if (/\b(?:cent(?:er|re)|middle)[ -]?part(?:ed|ing)?\b/i.test(pos))
      protect(['center part', 'center parted', 'center parting', 'center-parted', 'middle part', 'middle parting']);
    if (/\b(?:wispy|curtain|parted|blunt|side-swept|thick|heavy) bangs\b/i.test(pos))
      protect(['bangs', 'fringe', 'covered forehead', 'wispy bangs', 'curtain bangs', 'parted bangs']);
    if (/\b(?:bangs|fringe)\b/i.test(pos)) protect(['bangs', 'fringe']);
    if (/\b(?:hair|strands?|locks?) between (?:the )?eyes\b/i.test(pos)) protect(['hair between eyes']);
    if (/\b(?:eyelashes|lashes|lash line)\b/i.test(pos)) protect(['eyelashes', 'lashes', 'lash line']);
    if (/\b(?:eyelids?|lid lines?)\b/i.test(pos)) protect(['eyelids', 'eyelid lines', 'lid lines']);
    if (/\b(?:closed eyes|eyes (?:are )?(?:closed|shut))\b/i.test(pos)) protect(['closed eyes']);
    if (/\b(?:eyes?|pupils?|iris|irises|gaze|gazes|gazing)\b/i.test(pos.replace(/\beye[ -](?:level|view)\b/g, '')))
      protect(['eyes', 'open eyes', 'visible eyes', 'pupil', 'pupils', 'iris', 'irises', 'gaze', 'covered eyes']);
    if (/\bmotion blur\b/i.test(pos)) protect(['motion blur', 'blurry']);
  }
  return drop;
}
function mossFilterNeg(aiNeg, pos, layout, base) {
  const drop = mossNegConflicts(pos, layout);
  const rawAi = Array.isArray(aiNeg) ? aiNeg : (typeof aiNeg === 'string' ? aiNeg.split(/[,，\n]/) : []);
  const aiToks = [];
  rawAi.forEach(item => {
    (typeof item === 'string' ? item : '').split(/[,，\n]/).forEach(part => {
      const t = normTag(part).trim();
      if (!t || /[\u4e00-\u9fa5]/.test(t)) return;
      aiToks.push(t);
    });
  });
  const merged = aiToks.concat(base);
  const out = [], seen = new Set();
  merged.forEach(t => {
    const k = t.toLowerCase();
    const canon = k === 'jpeg artifacts' ? 'jpeg artifact' : k;
    if (!k || seen.has(canon) || drop.has(k) || drop.has(canon)) return;
    seen.add(canon);
    out.push(t);
  });
  return out;
}
// 初稿只带当前场景仍有效的定制词。用户固定负向在 composeNeg 单独合并。
function mossSceneNeg(aiNeg, caption, request = '') {
  const styles = /^(?:3d|3d render|cgi|photorealistic|photorealism|anime|illustration|anime illustration|character illustration)$/i;
  const allowStyle = /风格|画风|媒介|写实|动漫|插画|二次元|\b(?:style|medium|3d|anime|illustration|photorealis[mt]\w*)\b/i.test(request);
  return mossFilterNeg(aiNeg, caption.toLowerCase(), true, []).filter(t =>
    !MOSS_NEG_BASE_EN.includes(t.toLowerCase()) && !/^(?:jpeg artifacts|nsfw)$/i.test(t)
    && (allowStyle || !styles.test(t)));
}

function mossNegMerge(aiNeg, posText, standalone = false) {
  const caption = String(posText != null ? posText : (ST.caption || ''));
  const pos = (standalone || mossJsonReverse() ? caption : caption + ' ' + ST.pos.join(' ')).toLowerCase();
  const base = (typeof cfg !== 'undefined' && cfg && cfg.nsfw === false)
    ? ['nsfw'].concat(MOSS_NEG_BASE_EN)
    : MOSS_NEG_BASE_EN;
  return mossFilterNeg(aiNeg, pos, standalone || mossJson(), base);
}
/* 规则底稿兜底已停用（2026-11-14 用户否掉）：AI 报错就照实显示报错，拿底稿顶上去只会
   让人以为「AI 写完了」，正文还被悄悄改掉。要走底稿就自己点「底稿语言」，别藏在失败路径里。 */

/* 润色：底稿 → 通顺段落。硬约束抄它的三句，另加「结构不许散」 */
function mossPolishSys(lang, nsfw) {
  const en = (lang || mossLang()) === 'en';
  if (en) {
    return 'Rewrite the tag-style MOSS prompt below into flowing English prose '
      + '(connectives and varied sentence structure; do not copy it verbatim). '
      + 'Keep the same order: one opening line with the character names, one line per character, one scene line. '
      + (nsfw
        ? 'This is adult fan art; keep every explicit word (sex organs, acts, fluids) as written, never soften it. '
        : 'Do not add any adult, nude or sexual content. ')
      + '【hard constraint】Do not add, remove or replace any clothing, hair colour, eye colour, prop or pose the user already wrote; '
      + 'when in doubt follow the tags. Only smooth the wording. Never explain, output the text only.';
  }
  return '把下面这段标签式的 MOSS 提示词重写成连贯的中文描写段落（必须有连接词和句式变化，不能原样照抄）。'
    + '保持原有骨架：第一行人数与名字，每个角色一行，最后一行场景。'
    + (nsfw
      ? '这是成人向同人创作，允许并必须保留性器官、性行为、体液等露骨词汇，不得替换为委婉说法。'
      : '不要写任何成人、裸露、性相关内容。')
    + '【硬约束】不得新增、删除或替换用户已写的服装、发色、瞳色、道具、姿势；与已选标签冲突时以标签为准，只能润色语句。'
    + '不要解释，直接输出正文。';
}

function ccCopyText(t, okMsg) {
  if (!t) { toast('还没有内容'); return; }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(t).then(() => toast(okMsg || '已复制'), () => toast('复制失败，请手动选中'));
  } else toast('复制失败，请手动选中');
}
/* 正文编辑器：右栏点「编辑」开抽屉，输入框在抽屉里 */
function openMossEdit() {
  const d = $('#drawerMoss');
  if (!d) return;
  /* 从「上下文配置」里点编辑：关掉编辑器后回到那一层 */
  const cur = $$('.drawer.on').filter(x => x.id !== 'drawerMoss')[0];
  ctxViewBack = cur ? '#' + cur.id : '';
  const ta = $('#mossCaption');
  if (ta) ta.value = String(ST.caption || '');
  showDrawer('#drawerMoss');
  renderMossEditStat();
  if (ta) setTimeout(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }, 60);
}
function renderMossEditStat() {
  const el = $('#mossEditStat');
  if (!el) return;
  const t = String(ST.caption || '');
  const lines = t ? (t.match(/[。！？]|[.!?](?:\s|$)/g) || []).length : 0;
  el.innerHTML = t ? promptSizeHtml(t) + ` · 约 ${lines} 句` : '还没有正文';
}


/* 抽屉和工作台共用输入路径。仅刷新预览时不会触发保存。 */
function wbEditMossCaption(value) {
  ST.caption = value;
  ST.override = '';
  if (typeof rewriteResetVer === 'function') rewriteResetVer();
  renderMoss();          /* 预览块 / 字数句数 / 提示 一起刷新（textarea 值相同不会被打断） */
  renderFinal();
  saveWork();
}
$('#mossCaption').addEventListener('input', e => wbEditMossCaption(e.target.value));
$('#btnMossCopy').addEventListener('click', () => {
  const text = String(ST.caption || '').trim();
  if (!text) return toast('还没有正文');
  copyText(text);
});
$('#btnMossEdit').addEventListener('click', openMossEdit);
$('#mossView').addEventListener('click', openMossEdit);
$('#btnMossCopy2').addEventListener('click', () => ccCopyText(String(ST.caption || '').trim(), '已复制正文'));
