/* =========================================================================
   js/random.js — 随机组合出图与特征筛选
   ========================================================================= */
'use strict';

/* ---------------------------------------------------------------- 13.5 随机组合出图 */
/* 一次排 N 张：每张＝随机角色（按性别）× 随机模板，提示词现场拼好直接排队，
   不经过 AI 选词，也不改右栏已有内容（想手改就点「回填」）。
   角色库按 danbooru 热度排序，所以「前 N 个」＝热门范围，避免抽到一堆没人认识的冷门角色。 */
const C_FEMALE = new Set(['1girl', '2girls', '3girls', 'multiple girls', 'female', 'female focus',
  'woman', 'mature female', 'muscular female', 'dark-skinned female', 'furry female']);
const C_MALE = new Set(['1boy', '2boys', '3boys', 'multiple boys', 'male', 'male focus',
  'mature male', 'muscular male', 'dark-skinned male', 'furry male', 'old man', 'salaryman', 'manly', 'bara']);
const C_MULTI = /^(2girls|3girls|multiple girls|2boys|3boys|multiple boys|threesome|group sex|ffm threesome|mmf threesome)$/i;
const C_COUNT = /^(1girl|1boy|2girls|3girls|2boys|3boys|multiple girls|multiple boys|solo|no humans)$/i;
/* 女性身体词：模板没写人数、但满篇 pussy/breasts 时，配男角就是语义错位（男角身上长胸/穴） */
const C_FBODY = /\b(breasts?|cleavage|nipples?|pussy|vagina|panties|bikini|lingerie|bra|cameltoe|huge ass|large ass|pantyhose|thighhighs)\b/i;
/* 多人模板补人数用：光有 2girls 没写 1boy 的模板（如「双人舔吊2」「双人口交比心」），
   配上含 penis/fellatio 的动作就成了两个女的对空气 —— 下面两组词用来判断「另一性别真的在场」 */
const C_SEX_M = /\b(penis|penises|fellatio|handjob|paizuri|deepthroat|irrumatio|erection|hetero|creampie|cum|ejaculat\w*|semen|nakadashi)\b/i;
const C_SEX_F = /\b(pussy|vagina|vulva|cunnilingus|breasts?|nipples?|cleavage)\b/i;
/* 未成年标记：随机组合不抽这类角色/模板（全库 291 个角色 + 8 段模板带这些词，一律排除） */
const C_MINOR = /\b(loli|lolicon|shota|shotacon|toddler|toddlercon|child|children|kindergarten|elementary school|aged down|underage|onee-shota)\b/i;

const RND = { list: [] };
let cgPools = null;
/* 性别分池：37k 条只分类一次（约 30ms），之后随机抽就是数组下标 */
function charPools() {
  if (cgPools) return cgPools;
  const f = [], m = [];
  CHARS.forEach(c => {
    const tg = c.tg.map(x => String(x).toLowerCase());
    if (tg.some(x => C_MINOR.test(x))) return;      /* 带 loli/shota/child 标记的角色不进随机池 */
    const isF = tg.some(x => C_FEMALE.has(x)), isM = tg.some(x => C_MALE.has(x));
    /* 164 个角色同时带 1girl 和 1boy（如某个版本把两种性别的 tag 混在一起）：只按「先出现的那个性别」
       归一个池。两个池都放，男角身上就会带 breasts/cleavage 这些词 */
    if (isF && isM) {
      (tg.findIndex(x => C_FEMALE.has(x)) < tg.findIndex(x => C_MALE.has(x)) ? f : m).push(c);
      return;
    }
    if (isF) f.push(c);
    if (isM) m.push(c);
  });
  cgPools = { female: f, male: m };
  return cgPools;
}
/* ---- 特征筛选：拿角色 tag 当条件（红发 / 贫乳 / 眼镜…），男女池通用 ----
   tag 统一成「小写 + 下划线转空格」再比；索引只统计当前取样范围内的角色，
   所以补全里出现的一定抽得到。 */
function featKey(s) {
  return String(s == null ? '' : s).trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
}
function featTags() { return (cfg.rnd.feat || []).map(featKey).filter(Boolean); }
function featMode() { return cfg.rnd.featMode === 'any' ? 'any' : 'all'; }
function featSet(c) {
  if (!c._fk) {
    const s = new Set();
    (c.tg || []).forEach(t => { const k = featKey(t); if (k) s.add(k); });
    c._fk = s;
  }
  return c._fk;
}
/* 特征项分两类：
   普通（红发 / flat chest）＝角色自带的 tag；
   series:<作品英文名>＝作品出处。tag 里没有作品名，得靠角色数据的 cp/cpen 字段
   （「fate」这类本来就不是 tag，只能走这条）。 */
const FEAT_SERIES = 'series:';
function featKind(f) {
  const s = String(f == null ? '' : f);
  return s.slice(0, FEAT_SERIES.length) === FEAT_SERIES
    ? { kind: 'series', k: s.slice(FEAT_SERIES.length) } : { kind: 'tag', k: s };
}
function charSeriesKeys(c) {
  if (!c._ck) c._ck = [featKey(c.cpen), featKey(c.cp)].filter(Boolean);
  return c._ck;
}
function featHit(c, f) {
  const d = featKind(f);
  if (d.kind === 'series') {
    /* 作品走「包含」：输入 fate 就覆盖 fate (series) / fate/grand order / fate/zero …；
       想只留一个系列就把全名打出来（fate/zero） */
    return charSeriesKeys(c).some(k => k.indexOf(d.k) >= 0);
  }
  return featSet(c).has(d.k);
}
function featMatch(c, feats, mode) {
  if (!feats.length) return true;
  return mode === 'any' ? feats.some(f => featHit(c, f)) : feats.every(f => featHit(c, f));
}
let featIdx = null, featIdxCap = null, featSIdx = null, featSZh = null;
/* 当前取样范围内的 tag / 作品 → 角色数（补全 + 计数都用它）；featSZh＝作品英文名→中文名 */
function featIndex() {
  const cap = Math.max(0, +cfg.rnd.pop || 0);
  if (featIdx && featIdxCap === cap) return featIdx;
  const idx = new Map(), sidx = new Map(), szh = new Map(), p = charPools();
  [p.female, p.male].forEach(arr => {
    (cap ? arr.slice(0, cap) : arr).forEach(c => {
      featSet(c).forEach(t => idx.set(t, (idx.get(t) || 0) + 1));
      const ck = charSeriesKeys(c);
      if (ck.length) {
        sidx.set(ck[0], (sidx.get(ck[0]) || 0) + 1);        /* cpen 当主键，中文名只用来显示 */
        if (!szh.has(ck[0]) && c.cp) szh.set(ck[0], c.cp);
      }
    });
  });
  featIdx = idx; featSIdx = sidx; featSZh = szh; featIdxCap = cap;
  return idx;
}
let featZhCache = null;
function featZhMap() {
  if (!featZhCache) featZhCache = new Map(TAGS.map(t => [featKey(t.en), t.zh || '']));
  return featZhCache;
}
function featZh(tag) { return featZhMap().get(featKey(tag)) || ''; }

function charPoolOf(gender) {
  const p = charPools()[gender === 'male' ? 'male' : 'female'];
  const cap = Math.max(0, +cfg.rnd.pop || 0);
  const base = cap ? p.slice(0, cap) : p;
  const feats = featTags();
  if (!feats.length) return base;          /* 没筛特征就照旧，别多跑一遍过滤 */
  const mode = featMode();
  return base.filter(c => featMatch(c, feats, mode));
}
/* 模板 tag 清理：源数据里有「1girl.1boy」这种拿点号连起来的写法，模板层去重不掉，
   展开成两个 tag 才能参与人数判断与后续去重 */
function tplTagsOf(t) {
  if (t._tg) return t._tg;
  const out = [];
  (t.tags || []).forEach(x => {
    const s = String(x).trim();
    const m = s.match(/^(\d\s*(?:girl|boy))\s*[.．/、]\s*(\d\s*(?:girl|boy))$/i);
    if (m) out.push(m[1].replace(/\s+/g, ' '), m[2].replace(/\s+/g, ' '));
    else out.push(s);
  });
  t._tg = uniqJoin(out.filter(Boolean));
  return t._tg;
}
/* 模板的性别画像：boy/girl 决定能配什么角色，multi 判断是否多人，count 判断要不要补人数 tag */
function tplProfile(t) {
  if (t._p) return t._p;
  const tg = tplTagsOf(t).map(x => x.toLowerCase());
  t._p = {
    boy: tg.some(x => C_MALE.has(x)),
    girl: tg.some(x => C_FEMALE.has(x)),
    multi: tg.some(x => C_MULTI.test(x)),
    count: tg.some(x => C_COUNT.test(x)),
    fbody: tg.some(x => C_FBODY.test(x)),
    /* 两性各自的人数 tag 有没有写（`2girls` 算女生数、`multiple boys` 算男生数）；
       yuri/yaoi 用来避免给百合补 1boy、给耽美补 1girl */
    boyN: tg.some(x => /^(1boy|[2-9]boys|multiple boys)$/.test(x)),
    girlN: tg.some(x => /^(1girl|[2-9]girls|multiple girls)$/.test(x)),
    yuri: tg.some(x => /^(yuri|lesbian|tribadism)$/.test(x)),
    yaoi: tg.some(x => /^(yaoi|bara)$/.test(x)),
    needsBoy: C_SEX_M.test(tg.join(' ')),
    needsGirl: C_SEX_F.test(tg.join(' ')),
    none: tg.some(x => x === 'no humans' || x === 'no human')
  };
  return t._p;
}
function rndTplPool(gender) {
  return TPLS.filter(t => {
    if (!t.tags || !t.tags.length) return false;
    if (!cfg.nsfw && !tplNsfwOk(t)) return false;
    if (C_MINOR.test(t.tags.join(' '))) return false;   /* 未成年相关模板不进随机池 */
    const p = tplProfile(t);
    if (p.none) return false;                      /* 「no humans」是纯景物，配上角色就自相矛盾 */
    if (cfg.rnd.match !== false) {
      if (gender === 'female' && p.boy && !p.girl) return false;  /* 全男模板配女角 */
      /* 男角：全女模板，或「没写人数但整段在讲女性身体」的模板，都会让男角长错器官 */
      if (gender === 'male' && !p.boy && (p.girl || p.fbody)) return false;
    }
    if (cfg.rnd.single && p.multi) return false;
    return true;
  });
}
/* 模板偏好什么性别：全女模板 → female，全男 → male，中性（男女都提到，或都没提）→ null */
function tplFit(t) {
  const p = tplProfile(t);
  if (p.girl && !p.boy) return 'female';
  if (p.boy && !p.girl) return 'male';
  return null;
}
/* 每格性别：锁定的角色/模板说了算（锁定就是不许动），其余按模式补；混搭时补到一半一半，
   并且只打乱这些「没锁」的空位，锁定的行不会被挪走 */
function rndGenders(mode, n, prev) {
  const gs = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const p = prev[i];
    if (!p) continue;
    if (p.lockChar && p.char) gs[i] = p.gender === 'male' ? 'male' : 'female';
    else if (p.lockTpl && p.tpl) gs[i] = tplFit(p.tpl);   /* 锁了姿势就按姿势挑角色性别，免得男角配上全女模板 */
  }
  if (mode === 'mix') {
    const free = [];
    for (let i = 0; i < n; i++) if (!gs[i]) free.push(i);
    const nf = Math.ceil(n / 2);
    const haveF = gs.filter(g => g === 'female').length;
    const fillF = Math.max(0, Math.min(free.length, nf - haveF));
    const plan = free.map((_, k) => (k < fillF ? 'female' : 'male'));
    for (let i = plan.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = plan[i]; plan[i] = plan[j]; plan[j] = tmp;
    }
    free.forEach((idx, k) => { gs[idx] = plan[k]; });
  } else {
    for (let i = 0; i < n; i++) if (!gs[i]) gs[i] = mode;
  }
  return gs;
}
/* 拼一条：固定正面词 + 角色 trigger/外观 + 模板 tags（全程去重）。
   fixed = { char, tpl }：锁定的角色/模板直接沿用，只重摇没锁的那一半 */
function rndCombo(gender, pool, fixed) {
  fixed = fixed || {};
  const ch = pool.chars, tp = pool.tpls;
  const c = fixed.char || ch[Math.floor(Math.random() * ch.length)];
  const t = fixed.tpl || tp[Math.floor(Math.random() * tp.length)];
  const p = tplProfile(t);
  /* 筛选命中的 tag 必须留在提示词里 —— charBodyTags 只取前 12 个外观词，
     不然会出现「筛了红发，出图却是黑发」这种白筛 */
  const must = (cfg.rnd.feat || []).map(featKind)
    .filter(d => d.kind === 'tag' && featSet(c).has(d.k)).map(d => featKey(d.k));
  const look = cfg.rnd.look === false
    ? charBodyTags(c, must, 14, true)
    : charBodyTags(c, must);
  const head = charTrigParts(c);
  if (!p.count) {
    head.push(gender === 'male' ? '1boy' : '1girl');   /* 模板没说人数就补一个，否则容易画错性别 */
  } else if (p.multi) {
    /* 多人模板：把在场两边的构成补齐。不少模板只写了 2girls 就没了（双人舔吊2 / 双人口交比心 /
       双人协作手交），配上含 penis、fellatio 的动作会变成两个女的对空气；百合/耽美则不该补异性 */
    if (!p.boyN && !p.yuri && p.needsBoy) head.push('1boy');
    if (!p.girlN && !p.yaoi && p.needsGirl) head.push('1girl');
  }
  /* 男角身份已经确定，模板里的「无脸男」会把他的脸抹掉 —— 去掉 */
  const tplTags = gender === 'male'
    ? tplTagsOf(t).filter(x => !/^faceless male$/i.test(String(x)))
    : tplTagsOf(t);
  const tags = uniqJoin(head.concat(look, tplTags));
  const fx = uniqJoin(fixedPosList());
  const pos = cfg.fixed.posAt === 'post'
    ? uniqJoin(tags.concat(fx)).join(', ')
    : uniqJoin(fx.concat(tags)).join(', ');
  return {
    gender, char: c, tpl: t, tags, pos, neg: composeNeg(true), label: `${c.name} × ${t.name}`,
    lockChar: !!fixed.char, lockTpl: !!fixed.tpl
  };
}
function rndRoll() {
  const n = Math.max(1, Math.min(24, Math.round(+cfg.rnd.n || 1)));
  cfg.rnd.n = n;
  const mode = ['male', 'female', 'mix'].indexOf(cfg.rnd.gender) >= 0 ? cfg.rnd.gender : 'mix';
  const prev = RND.list;                       /* 上一轮的锁定状态按「第几行」带过来 */
  const gs = rndGenders(mode, n, prev);
  try {
    const pools = {};
    gs.forEach(g => {
      if (pools[g]) return;
      pools[g] = { chars: charPoolOf(g), tpls: rndTplPool(g) };
    });
    /* 特征把某一性别筛空时（如混搭 + 只选 `1girl`），把没锁角色的行挪到还有人的那边，
       而不是直接报错 —— 性别本来就可以当成一个 tag 条件来看 */
    const alive = ['female', 'male'].filter(g => pools[g] && pools[g].chars.length);
    if (!alive.length) {
      throw new Error(featTags().length
        ? `按当前条件没有匹配的角色（${featTags().map(t => featKind(t).kind === 'series' ? '作品 ' + featKind(t).k : t).join(' + ')}）：放宽取样范围，或去掉几个条件`
        : `取样范围「前 ${cfg.rnd.pop || '全部'}」里没有可用角色，把范围调大试试`);
    }
    for (let i = 0; i < n; i++) {
      const p = prev[i] || {};
      if (p.lockChar) continue;                       /* 锁定的角色不动，哪怕不符合当前特征 */
      if (!pools[gs[i]] || !pools[gs[i]].chars.length) {
        const alt = alive.find(g => g !== gs[i]);
        if (alt) gs[i] = alt;
      }
    }
    const used = new Set(), list = [];
    gs.forEach((g, i) => {
      const p = prev[i] || {};
      const fixed = { char: p.lockChar ? p.char : null, tpl: p.lockTpl ? p.tpl : null };
      if (!fixed.char && !pools[g].chars.length) {
        throw new Error(featTags().length
          ? `按当前条件没有匹配的${g === 'male' ? '男' : '女'}角：去掉几个条件或放宽范围`
          : `取样范围「前 ${cfg.rnd.pop || '全部'}」里没有${g === 'male' ? '男' : '女'}角，把范围调大试试`);
      }
      if (!fixed.tpl && !pools[g].tpls.length) {
        throw new Error('按当前条件没有可用模板：试试关掉「仅单人模板」或放宽「模板匹配性别」');
      }
      let combo = null, key = '';
      for (let k = 0; k < 12; k++) {
        combo = rndCombo(g, pools[g], fixed);
        key = combo.char.en + '|' + combo.tpl.id;
        if (!used.has(key)) break;
      }
      used.add(key);
      list.push(combo);
    });
    RND.list = list;
    renderRnd();
  } catch (e) {
    RND.list = [];
    renderRnd();
    toast(e.message || String(e), 4600);
  }
}
function renderRnd() {
  const list = RND.list;
  const box = $('#rndList');
  renderFeat();                                /* 特征栏的命中数跟着取样范围一起变 */
  const nf = list.filter(c => c.gender === 'female').length;
  const nlc = list.filter(c => c.lockChar).length;
  const nlt = list.filter(c => c.lockTpl).length;
  const stat = $('#rndStat');
  if (stat) stat.textContent = list.length
    ? `共 ${list.length} 张 · 女 ${nf} / 男 ${list.length - nf}`
      + (nlc || nlt ? ` · 锁定 角色 ${nlc} / 姿势 ${nlt}` : '')
      + ` · 角色取样 ${(+cfg.rnd.pop || 0) ? '热门前 ' + cfg.rnd.pop : '全部 36k'}`
    : '随机角色 × 随机模板';
  const btnClear = $('#btnRndLockClear');
  if (btnClear) {
    btnClear.disabled = !(nlc || nlt);
    btnClear.textContent = (nlc || nlt) ? `解除锁定 ${nlc + nlt}` : '解除锁定';
  }
  if (!list.length) {
    box.innerHTML = '<div class="empty2">点右上「🎲 摇一组」，随机抽角色和模板<br><span style="font-size:11.5px">出图不改右栏；想手改就点某一行的「回填」</span></div>';
    $('#btnRndFill').disabled = true;
    $('#btnRndGo').disabled = true;
    $('#rndFoot').textContent = '';
    return;
  }
  $('#btnRndFill').disabled = false;
  $('#btnRndGo').disabled = false;
  const lockBtn = (c, i, kind) => {
    const on = kind === 'char' ? c.lockChar : c.lockTpl;
    const what = kind === 'char' ? `角色「${esc(c.char.name)}」` : `姿势「${esc(c.tpl.name)}」`;
    const tip = on
      ? `已锁定${what}：再摇只换${kind === 'char' ? '姿势' : '角色'}，点一下解锁`
      : `锁定${what}：重摇时这一半不变，只换${kind === 'char' ? '姿势' : '角色'}`;
    return `<button class="lk${on ? ' on' : ''}" data-rnd-lock="${kind}" data-i="${i}" title="${tip}">${on ? '🔒' : '🔓'}</button>`;
  };
  box.innerHTML = list.map((c, i) => `<div class="rnd-row${(c.lockChar || c.lockTpl) ? ' locked' : ''}">
      <div class="no">${i + 1}</div>
      <div class="rmain">
        <div class="t1"><b>${esc(c.char.name)}</b><i class="g ${c.gender}">${c.gender === 'male' ? '男' : '女'}</i>${lockBtn(c, i, 'char')}
          ${c.lockChar ? `<button class="lk all" data-rnd-lock="all" data-i="${i}" title="把这个角色套到所有行：每行换不同姿势">全</button>` : ''}
          <span class="op">×</span><b>${esc(c.tpl.name)}</b><span class="fam">${esc(c.tpl.family)}</span>${lockBtn(c, i, 'tpl')}</div>
        <div class="t2">${esc(c.pos)}</div>
      </div>
      <button class="btn mini" data-rnd-fill="${i}" title="把这组的标签写进右栏（正向标签）">回填</button>
    </div>`).join('');
  $('#rndFoot').textContent = `${list.length} 组已就绪 · 点名字后的小锁可锁定角色/姿势，再摇时锁住的那一半不变`
    + ` · 每张单独排队，算完一张贴一张，中途可「■ 中断」`;
}
/* 点小锁：只改标记，不动当前这一行；下次摇号才生效 */
function rndLock(i, kind) {
  const c = RND.list[i];
  if (!c) return;
  if (kind === 'all') {
    if (!c.lockChar) return;
    RND.list.forEach(x => { x.lockChar = true; x.char = c.char; x.gender = c.gender; });
    rndRoll();
    toast(`全部 ${RND.list.length} 行都用「${c.char.name}」，每行换姿势`, 3200);
    return;
  }
  if (kind === 'char') c.lockChar = !c.lockChar;
  else c.lockTpl = !c.lockTpl;
  renderRnd();
  const on = kind === 'char' ? c.lockChar : c.lockTpl;
  const what = kind === 'char' ? c.char.name : c.tpl.name;
  toast(on ? `已锁定「${what}」：再摇一组只换${kind === 'char' ? '姿势' : '角色'}` : `已解锁「${what}」`, 2600);
}
/* ---------------- 特征筛选（红发 / 贫乳 / 眼镜…，男女池通用） ----------------
   常用特征直接点，想找别的就打字（中英都认），补全里的 tag 一定能在当前范围内抽到。 */
const FEAT_QUICK = [
  ['red hair', '红发'], ['blonde hair', '金发'], ['black hair', '黑发'], ['white hair', '白发'],
  ['blue hair', '蓝发'], ['pink hair', '粉发'], ['long hair', '长发'], ['short hair', '短发'],
  ['flat chest', '平胸'], ['small breasts', '小胸'], ['large breasts', '大胸'], ['huge breasts', '巨胸'],
  ['glasses', '眼镜'], ['freckles', '雀斑'], ['animal ears', '兽耳'], ['horns', '角'],
  ['abs', '腹肌'], ['elf', '精灵']
];
let featSugAt = 0;
function featSuggest(q) {
  const k = featKey(q);
  if (!k) return [];
  const idx = featIndex(), zh = featZhMap(), out = [];
  for (const [tag, n] of idx) {
    const z = zh.get(tag) || '';
    if (tag.includes(k) || (z && z.includes(k))) out.push([tag, n, z, 'tag']);
  }
  /* 作品：英文名和中文名都参与匹配，所以打「fate」「命运」都能出来 */
  const sList = [];
  for (const [sk, n] of featSIdx) {
    const label = featSZh.get(sk) || '';
    const lk = featKey(label);
    if (sk.includes(k) || (lk && lk.includes(k))) sList.push([FEAT_SERIES + sk, n, label, 'series']);
  }
  const pack = sList.length > 1 && !sList.some(x => featKind(x[0]).k === k)
    ? [FEAT_SERIES + k, sList.length + ' 系列', '', 'seriesall'] : null;
  out.push(...sList);
  const head = it => {
    const d = featKind(it[0]);
    const key = d.kind === 'series' ? d.k : it[0];
    const lab = featKey(it[2] || '');
    return key.startsWith(k) || (lab && lab.startsWith(k)) ? 1 : 0;
  };
  out.sort((a, b) => head(b) - head(a) || b[1] - a[1]);
  const top = out.slice(0, pack ? 11 : 12);
  if (pack) top.unshift(pack);
  return top;
}
function renderFeatSug() {
  const inp = $('#rndFeatInput'), box = $('#rndFeatSug');
  if (!inp || !box) return;
  const list = featSuggest(inp.value);
  if (!list.length) { hideFeatSug(); return; }
  featSugAt = Math.min(featSugAt, list.length - 1);
  box.innerHTML = list.map(([key, n, z, kind], i) => {
    const isS = kind === 'series' || kind === 'seriesall';
    const name = kind === 'seriesall' ? `所有含「${featKind(key).k}」的作品`
      : kind === 'series' ? (z || featKind(key).k) : key;
    return `<div class="fi${i === featSugAt ? ' cur' : ''}" data-feat-add="${esc(key)}">`
      + (isS ? `<span class="k">作品</span>` : '')
      + `<b>${esc(name)}</b>`
      + (z && kind === 'tag' ? `<span class="z">${esc(z)}</span>` : '')
      + (kind === 'series' ? `<span class="z">${esc(featKind(key).k)}</span>` : '')
      + `<span class="n">${esc(String(n))}</span></div>`;
  }).join('');
  box.classList.add('on');
}
function hideFeatSug() {
  const box = $('#rndFeatSug');
  if (box) { box.classList.remove('on'); box.innerHTML = ''; }
  featSugAt = 0;
}
function featAdd(raw) {
  const arr = cfg.rnd.feat || (cfg.rnd.feat = []);
  const push = (key, note) => {
    if (arr.some(x => featKey(x) === featKey(key))) { toast('这个条件已经在筛了', 1600); return; }
    arr.push(key);
    const inp = $('#rndFeatInput');
    if (inp) inp.value = '';
    hideFeatSug();
    saveCfg(); renderFeat(); rndRoll();
    if (note) toast(note, 2800);
  };
  /* 从下拉里点进来的条目本身就带 series: 前缀，直接用，别再当词去猜 */
  const pre = featKind(raw);
  if (pre.kind === 'series') { const kk = featKey(pre.k); if (kk) return push(FEAT_SERIES + kk); }
  const k = featKey(raw);
  if (!k) return;
  /* 1) 先当角色 tag 找（红发 / flat chest / 眼镜…） */
  if (featIndex().has(k)) return push(k);
  /* 2) 再当作品名找。完全同名的系列优先，否则按包含收一窝：
       打 fate 就把 fate (series) / fate/grand order / fate/zero 一起带上 */
  let exact = null, fuzzy = 0;
  for (const sk of featSIdx.keys()) {
    const lk = featKey(featSZh.get(sk) || '');
    if (sk === k || lk === k) { exact = sk; break; }
    if (k.length >= 2 && (sk.indexOf(k) >= 0 || (lk && lk.indexOf(k) >= 0))) fuzzy++;
  }
  if (exact) return push(FEAT_SERIES + exact);
  if (fuzzy) {
    return push(FEAT_SERIES + k,
      `「${String(raw).trim()}」按作品名匹配到 ${fuzzy} 个系列（想只留一个就输入全名，如 fate/zero）`);
  }
  /* 3) 都不是：说清楚是 tag 和作品名都没对上，而不是含糊地说「没有」 */
  toast(`未识别「${String(raw).trim()}」：仅支持角色外观 tag（如红发）或作品名（如原神）`, 4200);
}
function featToggle(tag) {
  const k = featKey(tag), arr = cfg.rnd.feat || (cfg.rnd.feat = []);
  const at = arr.findIndex(x => featKey(x) === k);
  if (at >= 0) arr.splice(at, 1); else arr.push(k);
  saveCfg(); renderFeat(); rndRoll();
}
function featDel(tag) {
  const k = featKey(tag), arr = cfg.rnd.feat || (cfg.rnd.feat = []);
  const at = arr.findIndex(x => featKey(x) === k);
  if (at < 0) return;
  arr.splice(at, 1);
  saveCfg(); renderFeat(); rndRoll();
}
function renderFeat() {
  const feats = featTags(), mode = featMode();
  $$('#rndFeatMode button').forEach(b => b.classList.toggle('on', b.dataset.m === mode));
  const q = $('#rndFeatQuick');
  if (q) {
    q.innerHTML = FEAT_QUICK.map(([t, zh]) => {
      const on = feats.includes(featKey(t));
      return `<button class="fq${on ? ' on' : ''}" data-feat-toggle="${esc(t)}" title="${esc(t)}`
        + `${on ? '（点一下取消）' : '：加进筛选'}">${esc(zh)}</button>`;
    }).join('');
  }
  /* 手输的、不在常用里的，单独列一行带 × */
  featIndex();
  const extra = feats.filter(t => !FEAT_QUICK.some(([tag]) => featKey(tag) === t));
  const p = $('#rndFeatPicked');
  if (p) {
    p.innerHTML = extra.map(t => {
      const d = featKind(t);
      if (d.kind === 'series') {
        const label = featSZh.get(d.k) || '';
        return `<span class="fp fp-s" title="作品：${esc(label ? d.k : '作品名含「' + d.k + '」的角色')}"><span class="kk">作品</span>`
          + `<b>${esc(label || d.k)}</b>${label ? `<i>${esc(d.k)}</i>` : ''}`
          + `<u data-feat-del="${esc(t)}" title="从筛选里去掉">×</u></span>`;
      }
      const z = featZh(t);
      return `<span class="fp"><b>${esc(z || t)}</b>${z ? `<i>${esc(t)}</i>` : ''}`
        + `<u data-feat-del="${esc(t)}" title="从筛选里去掉">×</u></span>`;
    }).join('');
  }
  const btn = $('#btnRndFeatClear');
  if (btn) btn.disabled = !feats.length;
  const c = $('#rndFeatCount');
  if (!c) return;
  if (!feats.length) { c.textContent = ''; c.style.color = ''; c.title = ''; return; }
  const nf = charPoolOf('female').length, nm = charPoolOf('male').length;
  const few = nf + nm < (+cfg.rnd.n || 1);
  c.textContent = `命中 女 ${nf} / 男 ${nm}` + (few && nf + nm ? '（候选偏少，会重复）' : '');
  c.style.color = nf + nm ? (few ? 'var(--warn)' : '') : 'var(--bad)';
  c.title = '按当前条件（角色 tag + 作品）+ 当前取样范围筛出来的角色数';
}

/* 回填：把这组写进右栏正向标签，走普通「出图」流程，方便手改 */
function rndFill(i) {
  const c = RND.list[i || 0];
  if (!c) return;
  ST.pos = c.tags.slice();
  ST.texts = [];
  ST.override = '';
  renderChips(); renderFinal();
  toast(`已填「${c.label}」：${c.tags.length} 个 tag（可改完再点「出图」）`, 3400);
}
function rndGo() {
  if (genBusy) { toast('正在出图中：先等这一轮跑完，或点「■ 中断」'); return; }
  /* 随机组合拼出来的是 tag 串，MOSS 吃自然语言——直接出图会得到一堆逗号词，
     先说明白，别让人以为是模型不行 */
  if (pdMoss() && !confirm('当前是 MOSS 自然语言流派，随机组合拼的是 tag 串，写词模型吃这套、出图模型不太吃。\n仍要出图？（建议先切回 Anima 标签流，或用需求生成后再切 MOSS 改稿）')) return;
  if (!RND.list.length) rndRoll();
  if (!RND.list.length) return;
  const queue = RND.list.map(c => ({ pos: c.pos, neg: c.neg, label: c.label }));
  hideDrawers();
  generateImage({ queue });
}
function syncRndForm() {
  $('#rndN').value = cfg.rnd.n;
  $('#rndPop').value = String(cfg.rnd.pop || 0);
  $$('#rndGender button').forEach(b => b.classList.toggle('on', b.dataset.g === (cfg.rnd.gender || 'mix')));
  $('#rndMatch').checked = cfg.rnd.match !== false;
  $('#rndSingle').checked = !!cfg.rnd.single;
  $('#rndLook').checked = cfg.rnd.look !== false;
  renderFeat();
}
