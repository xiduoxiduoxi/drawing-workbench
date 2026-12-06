/* =========================================================================
   js/ai-flow.js — 主选词流程、追问改写与需求历史、图片反推
   ========================================================================= */
'use strict';

/* ---------------------------------------------------------------- 10.4 追问改写需求 + 需求历史 */
/* 追问是一句「相对当前结果的增量」，而「需求」是下一轮的起点：追问成功后需求如果原地不动，
   下一次生成就会把刚改的东西丢掉（甚至和当前结果打架）。所以这里做两件事：
     ① 追问成功 → 把那句话并进需求，需求始终＝当前结果对应的描述；
     ② 每次生成 / 追问都留一条历史 → 能看当时写了什么、追问了什么、结果是什么，并能一键载回。 */

/* 「需求」默认骨架：刷新后预填这一份，省得每次从头打字（不持久化，改完刷新就回到骨架，
   要留着就存进「需求历史」；整段选中最方便按「情景 / 镜头 / 角色 / 动作」改字） */
const REQ_TPL = [
  '场景：办公室中',
  '镜头：男性第一视角',
  '角色1：男性，裸体',
  '角色1动作：坐在椅子上',
  '角色2：fleurdeIys',
  '角色2动作：跪在角色1的胯下，给角色1XX'
].join('\n');
/* 只在需求为空时预填：不覆盖任何已有内容（历史载回、追问改写、灯箱回填都不受影响） */
function fillReqTpl() {
  const el = $('#req');
  if (el && !el.value.trim()) el.value = REQ_TPL;
}

/* 追加块标记：第一次追问写在需求末尾，之后都并进这一行——反复追问不会堆成十几行 */
const REQ_FIX = '【修改】';
const REQ_FIX_MAX = 8;        /* 这一行最多记几条，再多的取最近的（完整轨迹在历史里） */
function reqFixSplit(s) {
  return String(s == null ? '' : s).split(/\s*[\/／;；]\s*/).map(x => x.trim()).filter(Boolean);
}
function mergeFollowIntoReq(req, follow) {
  const base = String(req == null ? '' : req).trim();
  const add = String(follow == null ? '' : follow).replace(/[\r\n]+/g, ' ').trim();
  if (!add) return base;
  if (!base) return add;                       /* 需求本来就是空的：追问就是新需求 */
  const lines = base.split(/\r?\n/);
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim().indexOf(REQ_FIX) === 0) { at = i; break; }
  }
  const items = at < 0 ? [] : reqFixSplit(lines[at].trim().slice(REQ_FIX.length));
  reqFixSplit(add).forEach(x => { if (items.indexOf(x) < 0) items.push(x); });   /* 同一句不重复记 */
  const line = REQ_FIX + items.slice(-REQ_FIX_MAX).join(' / ');
  if (at < 0) return base + '\n' + line;
  lines[at] = line;
  return lines.join('\n').trim();
}
/* 追问成功后把新需求写回左栏。用户在这轮生成期间又手改过需求 → 以他改的为准，不覆盖 */
let reqUndo = null;      /* {prev}：给「撤销」留上一版 */
function applyReqFollow(reqBefore, reqNext, follow) {
  if (!follow || String(reqNext) === String(reqBefore)) return false;
  const el = $('#req');
  if (!el) return false;
  if (el.value.trim() !== String(reqBefore || '').trim()) return false;
  el.value = reqNext;
  reqUndo = { prev: reqBefore, cur: reqNext, why: '按追问改写' };
  return true;
}
function reqNoteHtml() {
  if (!reqUndo) return '';
  const why = String(reqUndo.why || '按追问改写');
  return ' <span data-reqnote="1">· 需求已' + esc(why)
    + ' <button class="btn-link" data-requndo="1" style="font-size:11.5px;padding:0 2px">撤销</button></span>';
}
$('#leftMsg').addEventListener('click', e => {
  const b = e.target.closest('[data-requndo]');
  if (!b || !reqUndo) return;
  /* 改写之后你又手改过需求：这时「撤销」会把你写的东西一起抹掉，宁可失效 */
  if ($('#req').value.trim() !== String(reqUndo.cur || '').trim()) {
    reqUndo = null;
    const n = b.closest('[data-reqnote]');
    if (n) n.remove();
    toast('需求已被手动改过，撤销失效（上一版在「需求历史」里）', 3200);
    return;
  }
  $('#req').value = reqUndo.prev;
  reqUndo = null;
  const n = b.closest('[data-reqnote]');
  if (n) n.remove();
  toast('已撤销，需求回到改写之前');
});

/* ---- 需求历史（localStorage，只存本机，最多 REQ_HIS_MAX 条） ---- */
const REQ_HIS_KEY = 'wb_reqhis';
const REQ_HIS_MAX = 120;
let REQ_HIS = [];
let reqHisSel = '';
let reqHisQuery = '';
(function reqHisLoadStore() {
  try {
    const a = JSON.parse(localStorage.getItem(REQ_HIS_KEY) || '[]');
    if (Array.isArray(a)) REQ_HIS = a.filter(x => x && x.id && typeof x.req === 'string');
  } catch (e) { REQ_HIS = []; }
})();
let reqHisSaveT = null;
function reqHisSave() {
  clearTimeout(reqHisSaveT);
  reqHisSaveT = setTimeout(() => {
    try { localStorage.setItem(REQ_HIS_KEY, JSON.stringify(REQ_HIS)); }
    catch (e) {    /* 配额满：砍一半再试一次，还不行就放弃这次落盘（不打断用户） */
      REQ_HIS = REQ_HIS.slice(0, Math.max(20, Math.floor(REQ_HIS.length / 2)));
      try { localStorage.setItem(REQ_HIS_KEY, JSON.stringify(REQ_HIS)); } catch (e2) { }
    }
  }, 250);
}
function reqHisStamp(t) {
  const d = new Date(t), p = n => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function reqHisAdd(o) {
  const opt = o || {};
  const req = String(opt.req == null ? '' : opt.req).trim();
  const follow = String(opt.follow || '').trim();
  if (!req && !follow) return null;       /* 纯底稿拼出来的一轮：既没需求也没追问，不留 */
  const kind = opt.kind === 'follow' ? 'follow' : 'new';
  const last = REQ_HIS[0];
  /* 同样的需求连点两次生成：只留一条，别把列表刷屏（逐次详情看「日志」） */
  if (last && last.kind === kind && last.req === req && last.follow === follow) return last;
  const it = {
    id: 'R' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    t: Date.now(), kind, req, follow,
    prev: String(opt.prev || '').trim(),
    out: String(opt.out || '').trim(),
    res: String(opt.res || '').slice(0, 600),
    lock: String(opt.lock || '').trim(),
    dialect: opt.dialect === 'moss' ? 'moss' : 'anima'
  };
  REQ_HIS.unshift(it);
  if (REQ_HIS.length > REQ_HIS_MAX) REQ_HIS.length = REQ_HIS_MAX;
  reqHisSave();
  renderReqHisN();
  if ($('#drawerReqHis').classList.contains('on')) { reqHisSel = it.id; renderReqHis(); }
  return it;
}
function reqHisHit(it) {
  if (!reqHisQuery) return true;
  return (it.req + ' ' + it.follow + ' ' + it.out + ' ' + it.res + ' ' + it.lock).toLowerCase().indexOf(reqHisQuery) >= 0;
}
function renderReqHisN() {
  const el = $('#reqHisN');
  if (el) el.textContent = REQ_HIS.length ? ' ' + REQ_HIS.length : '';
  const st = $('#reqHisStat');
  if (st) st.textContent = REQ_HIS.length
    ? `最近 ${REQ_HIS.length} 条 · 仅保存于本地`
    : '仅保存于本地';
}
/* 需求里的【修改】行单独上色：一眼看出哪几句是追问加进来的 */
function reqHisFixHtml(s) {
  return String(s == null ? '' : s).split(/\r?\n/)
    .map(l => l.trim().indexOf(REQ_FIX) === 0 ? `<span class="rt-fix">${esc(l)}</span>` : esc(l))
    .join('\n');
}
function reqHisCur() {
  for (let i = 0; i < REQ_HIS.length; i++) if (REQ_HIS[i].id === reqHisSel) return REQ_HIS[i];
  return null;
}
function renderReqHis() {
  renderReqHisN();
  const list = REQ_HIS.filter(reqHisHit);
  const cnt = $('#reqHisCount');
  if (cnt) cnt.textContent = list.length === REQ_HIS.length ? `${REQ_HIS.length} 条` : `${list.length} / ${REQ_HIS.length} 条`;
  const box = $('#reqHisList');
  if (!box) return;
  if (!list.length) {
    box.innerHTML = `<div class="log-empty">${REQ_HIS.length
      ? '没有符合条件的记录'
      : '暂无需求记录'}</div>`;
  } else {
    box.innerHTML = list.map(it => `
      <div class="log-item ${it.kind === 'follow' ? 'is-fx' : ''} ${it.id === reqHisSel ? 'on' : ''}" data-rh="${it.id}">
        <div class="li-top">
          <span class="li-kind">${it.kind === 'follow' ? '追问' : '需求'}</span>
          <span>${reqHisStamp(it.t)}</span>
          <span class="li-dur">${it.dialect === 'moss' ? 'MOSS' : 'Anima'}</span>
        </div>
        <div class="li-title">${esc(it.req || '（空需求）')}</div>
        <div class="li-sub">${it.follow ? '追问：' + esc(it.follow) : esc(it.out)}</div>
      </div>`).join('');
  }
  if (!list.some(it => it.id === reqHisSel)) reqHisSel = list.length ? list[0].id : '';
  renderReqHisDetail();
}
function renderReqHisDetail() {
  const box = $('#reqHisDetail');
  if (!box) return;
  const it = reqHisCur();
  if (!it) { box.innerHTML = '<div class="log-empty">左边选一条看详情</div>'; return; }
  const sec = (fld, name, text, open) => (!text ? '' : `
    <details class="ld-sec"${open ? ' open' : ''}>
      <summary><span class="ld-name">${esc(name)}</span><span class="ld-len">${String(text).length} 字</span>
        <button class="btn mini ld-copy" data-rhcopy="${fld}">复制</button></summary>
      <pre class="ld-pre">${reqHisFixHtml(text)}</pre>
    </details>`);
  box.innerHTML = `
    <div class="ld-head">
      <b>${it.kind === 'follow' ? '追问这一轮' : '一次生成'}</b>
      <span class="ld-ok">${it.kind === 'follow' ? '追问' : '需求'}</span>
      <span class="ld-time">${new Date(it.t).toLocaleString('zh-CN')}</span>
    </div>
    <div class="reqhis-act">
      <button class="btn mini primary" data-rhload="req">载入需求</button>
      <button class="btn mini" data-rhload="both"${it.follow ? '' : ' disabled title="这条没有追问原文"'}>载入需求 + 追问</button>
      <button class="btn mini" data-rhdel="1">删除这条</button>
    </div>
    <div class="reqhis-kv">
      <span>类型 <b>${it.kind === 'follow' ? '追问增量' : '普通生成'}</b></span>
      <span>流派 <b>${it.dialect === 'moss' ? 'MOSS 自然语言' : 'Anima 标签'}</b></span>
      ${it.out ? `<span>结果 <b>${esc(it.out)}</b></span>` : ''}
      ${it.lock ? `<span>锁定词 <b>${esc(it.lock)}</b></span>` : ''}
    </div>
    ${sec('req', '需求（这一轮用的原文）', it.req, true)}
    ${sec('follow', '追问原文', it.follow, true)}
    ${sec('prev', '改之前的需求', it.kind === 'follow' ? it.prev : '', false)}
    ${sec('res', '这一轮的结果', it.res, false)}`;
}
/* 载入：需求 / 需求和追问一起，搬回左栏（和灯箱「回填需求」一个语义，不叠加旧内容） */
function reqHisLoad(mode) {
  const it = reqHisCur();
  if (!it) return;
  $('#req').value = it.req || '';
  $('#follow').value = (mode === 'both' && it.follow) ? it.follow : '';
  if (it.lock) {
    cfg.charLock = it.lock;
    $('#charLock').value = it.lock;
    renderCharLock();
    renderFinal();
    saveCfg();
  }
  hideDrawers();
  const bits = ['需求'];
  if (mode === 'both' && it.follow) bits.push('追问');
  if (it.lock) bits.push('锁定词');
  toast('已载入' + bits.join(' + ') + '，可以直接改或再生成', 3200);
}
function reqHisExport(one) {
  const list = one ? [reqHisCur()].filter(Boolean) : REQ_HIS.slice().reverse();
  if (!list.length) { toast('还没有需求记录'); return; }
  const pad = n => String(n).padStart(2, '0');
  const d = new Date();
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  const out = [`需求历史 · 导出于 ${d.toLocaleString('zh-CN')} · 共 ${list.length} 条`, ''];
  list.forEach((it, i) => {
    out.push('='.repeat(72));
    out.push(`#${i + 1}  ${new Date(it.t).toLocaleString('zh-CN')}  ${it.kind === 'follow' ? '追问' : '生成'}  ${it.dialect === 'moss' ? 'MOSS' : 'Anima'}`);
    if (it.out) out.push(`结果：${it.out}`);
    if (it.lock) out.push(`锁定词：${it.lock}`);
    out.push('');
    out.push('【需求】');
    out.push(it.req || '（空）');
    if (it.follow) { out.push(''); out.push('【追问】'); out.push(it.follow); }
    if (it.kind === 'follow' && it.prev) { out.push(''); out.push('【改之前的需求】'); out.push(it.prev); }
    if (it.res) { out.push(''); out.push('【这一轮的结果】'); out.push(it.res); }
    out.push('');
  });
  const blob = new Blob([out.join('\n')], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (one ? '需求一条-' : '需求历史-') + stamp + '.txt';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(one ? '已导出这条' : `已导出 ${list.length} 条需求`);
}
function reqHisClear(quiet) {
  if (!REQ_HIS.length) return;
  if (!quiet && !confirm(`清空 ${REQ_HIS.length} 条本地历史？`)) return;
  REQ_HIS = []; reqHisSel = ''; reqHisSave(); renderReqHis();
}
$('#btnReqHis').addEventListener('click', () => { renderReqHis(); showDrawer('#drawerReqHis'); });
$('#reqHisList').addEventListener('click', e => {
  const it = e.target.closest('[data-rh]');
  if (!it) return;
  reqHisSel = it.dataset.rh;
  renderReqHis();
});
$('#reqHisSearch').addEventListener('input', debounce(() => {
  const el = $('#reqHisSearch');
  reqHisQuery = (el ? el.value : '').trim().toLowerCase();
  renderReqHis();
}, 150));
$('#btnReqHisClear').addEventListener('click', () => reqHisClear(false));
$('#btnReqHisExport').addEventListener('click', () => reqHisExport(false));
$('#reqHisDetail').addEventListener('click', e => {
  const it = reqHisCur();
  if (!it) return;
  const load = e.target.closest('[data-rhload]');
  if (load) { reqHisLoad(load.dataset.rhload); return; }
  const cp = e.target.closest('[data-rhcopy]');
  if (cp) {
    const f = cp.dataset.rhcopy;
    const txt = f === 'req' ? it.req : f === 'follow' ? it.follow : f === 'prev' ? it.prev : it.res;
    if (txt) copyText(txt); else toast('这一段是空的');
    return;
  }
  if (e.target.closest('[data-rhdel]')) {
    if (!confirm('删掉这条需求记录？')) return;
    REQ_HIS = REQ_HIS.filter(x => x.id !== it.id);
    reqHisSel = ''; reqHisSave(); renderReqHis();
    toast('已删除');
  }
});

let aiBusy = false;
/* 「选词 + 出图」靠它判定这一轮是否真的交了稿：只看 ST.pos 会在 MOSS 流派误判，
   只看「函数跑完了没」又会把失败 / 中断 / 取消当成成功，拿上一轮的旧词去出图。 */
let lastPromptOk = false;
async function genPrompt(isFollow) {
  lastPromptOk = false;
  if (aiBusy) {
    toast('提示词正在生成中，先等这轮跑完或点「中断」');
    return;
  }
  const req = $('#req').value.trim();
  const follow = $('#follow').value.trim();
  if (isFollow) {
    if (!follow) {
      toast('先输入要修改的内容');
      $('#follow').focus(); return;
    }
    const hasCur = pdMoss()
      ? !!String(ST.override || ST.caption || '').trim()
      : !!(String(ST.override || '').trim() || ST.pos.length || ST.texts.length);
    if (!hasCur) {
      toast('还没有当前提示词，先点「生成提示词」');
      return;
    }
  } else {
    /* MOSS 流派只要有角色锁定或已选标签，底稿就能自己拼，需求可以留空 */
    const canDraft = pdMoss() && !!(charLockList().length || ST.pos.length);
    if (!req && !canDraft) {
      toast('先写需求，或锁定角色 / 选几个标签，让底稿有东西可拼');
      $('#req').focus(); return;
    }
    if (ST.override) {
      ST.prevShot = composeShot();
      if (!confirm('右边有手改过的提示词，重新生成会覆盖它。继续？')) return;
    }
  }
  /* 这一轮的「需求」原样记下来：追问成功后若当前正文与左栏需求关联，则按它算出新需求（合并【修改】），
     失败 / 中断则一个字都不动 —— 只有真的交了稿才算数 */
  const reqBefore = req;
  const reqNext = (isFollow && follow && ST.reqLinked) ? mergeFollowIntoReq(req, follow) : req;
  reqUndo = null;
  aiBusy = true;
  /* 这一轮选词的工牌：中断、自动重试、过程显示都挂在它上面（定义见 AI_TIMEOUT_MS 下面那段） */
  aiJob = { kill: false, ctl: null, tries: 0 };
  aiAct = { what: '等模型回话', why: '', round: 1, roundMax: 8 };
  aiLiveReset();          /* 上一轮的流式残留不能带进这一轮 */
  const tStart = Date.now();
  const btn = $('#btnGenPrompt');
  const btnF = $('#btnFollow'), btnFB = $('#btnFollowBoth');
  const old = btn.textContent;
  const oldTitle = btn.title;
  const oldF = btnF ? btnF.textContent : '';
  if (btnF) { btnF.disabled = true; if (isFollow) btnF.textContent = '追问中…'; }
  if (btnFB) btnFB.disabled = true;
  /* 忙的时候这颗按钮不置灰：它就是「中断」键（出图那颗也这么处理）。
     两行字：上一行「在干什么 · 第几轮」，下一行「这一口还剩多久 · ✕ 中断」；
     左栏 #leftMsg 记明细——已等多久、发了几口、自动重试几次、为什么卡着。 */
  btn.dataset.abort = '1';
  const paintWait = () => {
    if (aiKilled()) { btn.innerHTML = '■ 中断中…'; return; }
    const left = Math.max(0, Math.ceil(((aiDeadline || (Date.now() + AI_TIMEOUT_MS)) - Date.now()) / 1000));
    const nm = aiAct.roundMax > 1 ? ' · ' + (aiAct.round || 1) + '/' + aiAct.roundMax : '';
    btn.innerHTML = '<span class="spin"></span> ' + esc(aiAct.what || '提示词生成中') + nm
      + '<br><span class="ai-wait">剩 ' + mmss(left) + '</span> · ✕ 中断';
    btn.title = '点一下＝立刻中断这一轮生成';
    const tries = aiJob ? aiJob.tries : 0;
    const re = Math.max(0, tries - 1);
    setLeftMsg('提示词生成中 · 已等 ' + mmss((Date.now() - tStart) / 1000)
      + ' · 第 ' + (aiAct.round || 1) + '/' + (aiAct.roundMax || 8) + ' 轮'
      + ' · 已发 ' + Math.max(tries, 1) + ' 次请求' + (re ? '（自动重试 ' + re + ' 次）' : '')
      + (aiAct.why ? '<br>' + esc(aiAct.why) : '')
      + (aiLive.text ? '<br><span class="ai-live">流式中 · 已收 ' + aiLive.text.length + ' 字</span>' : ''), 'info');
  };
  aiPaint = paintWait;
  aiDeadline = Date.now() + AI_TIMEOUT_MS;
  paintWait();
  const waitTick = setInterval(paintWait, 1000);
  ST.prevShot = composeShot() || ST.prevShot;
  /* MOSS 一次到位：底稿在 buildUserText 里自动附上 → 模型写 caption → 自动配负向（跟底稿语言）。
     先算好底稿留着，交稿体检查「是不是把底稿原样贴回来了」要用它比对 */
  const draftIn = (pdMoss() && !isFollow) ? mossDraft(mossLang()) : '';
  const tag = ctxActive()
    ? ` · 上下文 ${ctxText().length} 字${ctxDefOn() ? ctxPosLabel() : '（无默认提示词）'}`
    : '';
  try {
    const userText = buildUserText(req, follow, isFollow);
    const runLabel = isFollow ? ('追问：' + follow) : req;
    const chatOpt = isFollow ? { noReplay: true } : undefined;
    let res = await chatWithTools([{ role: 'user', content: userText }], runLabel, chatOpt);

    if (pdMoss()) {
      const rawOf = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      /* 模型没调 finish、正文里给的就是那坨 Layout JSON：只认能过结构体检的，当交稿接住。
         以前这种一律按「没交稿」报错，日志里 JSON 齐全、正文却是空的（2026-11-20） */
      if (res.type === 'text' && mossJson()) {
        const fb = mossTextCaption(res.text);
        if (fb) res = { type: 'finish', data: { caption: fb } };
      }
      /* 没走交稿：AI 回什么就显示什么（拒答、接口把报错当正文回都算），不加前缀、不加后缀 */
      if (res.type !== 'finish') {
        setLeftMsg(esc(rawOf(res.text) || 'AI 没返回内容'), 'err');
        return;
      }
      let cap = mossPickCaption(res.data);
      /* 宽松修复：格式歪了先修（围栏 / 尾逗号 / bbox / label / 缺 summary），
         不因为一个字符把整条稿子作废（2026-11-22 用户要求） */
      const fx0 = mossCapFix(cap);
      cap = fx0.cap;
      let capNote = fx0.note;
      let bad = mossCapBad(cap, draftIn);
      /* 原因后跟一小段原文：判语言时捞「写错的那一段」，别把开头的正确语言摆出来 */
      const tail = (b, c) => {
        const s = /交的是中文/.test(b) ? (mossZhSample(c, 60) || rawOf(c))
          : /交的是英文/.test(b) ? (mossLatSample(c, 60) || rawOf(c))
            : rawOf(c);
        return s ? '：' + esc(s) : '';
      };
      /* 空稿 / 语言不对 / 结构缺件 / 照抄底稿 → 重写一次（追问时 draftIn 为空，不会误判照抄底稿） */
      if (bad) {
        const L = mossLang() === 'en' ? '英文' : '中文';
        aiSay('重写一遍', esc(bad));
        let again = null, againErr = '';
        try {
          again = await chatWithTools([{ role: 'user', content: userText
            + '\n\n【上一次交稿不合格：' + bad + '】重交一次：'
            + (mossJson()
              ? '只交单行合法 JSON（summary.caption 与各 item 的 caption 用' + L + '句子，items 照规矩写；shot 的 camera / composition / action 三个键必须齐全），整段 JSON 放进 finish 的 caption 参数里、caption 不得留空；不要代码块、不要解释、不要缩进换行。'
              : '只交完整的' + L + '连贯段落，不得把底稿原样贴回，不得写成清单。') }], runLabel, chatOpt);
        } catch (err) {
          if ((err && err.name === 'UserAbort') || aiKilled()) { setLeftMsg('已中断 · 已等 ' + mmss((Date.now() - tStart) / 1000), 'info'); return; }
          againErr = String((err && err.message) || err || '未知错误');
        }
        if (againErr) { setLeftMsg(esc(againErr), 'err'); return; }
        const fx2 = (again && again.type === 'finish') ? mossCapFix(mossPickCaption(again.data)) : null;
        const cap2 = fx2 ? fx2.cap : '';
        const bad2 = (again && again.type === 'finish') ? mossCapBad(cap2, draftIn) : '';
        if (cap2 && !bad2) { res = again; cap = cap2; bad = ''; capNote = fx2.note; }
        else if (cap2) { cap = cap2; bad = bad2 || bad; capNote = fx2.note; }
      }
      if (bad) { setLeftMsg(esc(bad) + tail(bad, cap), 'err'); return; }
      if (!cap) { setLeftMsg('AI 没交正文', 'err'); return; }
      const dm = res.data || {};
      ST.caption = cap;
      ST.pos = []; ST.texts = [];
      ST.reply = String(dm.reply || '');
      ST.override = ''; ST.handEdited = false;
      /* 负向自动算：跟底稿语言走（原速档读负向；加速档 CFG=1 不读） */
      ST.neg = mossNegList('full');
      if (!ST.neg.length) ST.neg = uniqJoin((dm.negative || []).map(x => normTag(x)));
      const sized = applyAiSize(dm.size) ? ` · 画布 ${currentSize().w}×${currentSize().h}` : '';
      const cutM = dm.__cut ? ` · 反截断：${dm.__cut}` : '';
      /* 追问成功且当前正文与左栏需求关联：把这句话并进「需求」，再留一条历史 */
      if (isFollow) {
        if (ST.reqLinked) applyReqFollow(reqBefore, reqNext, follow);
      } else {
        ST.reqLinked = true;
      }
      reqHisAdd({
        kind: isFollow ? 'follow' : 'new',
        req: (!isFollow || ST.reqLinked) ? $('#req').value.trim() : '',
        prev: (isFollow && ST.reqLinked) ? reqBefore : '',
        follow: isFollow ? follow : '', out: `已写 ${cap.length} 字正文`, res: cap,
        lock: cfg.charLock, dialect: 'moss'
      });
      setLeftMsg(`完成：${cap.length} 字正文 · ${ST.neg.length} 负向${sized}${cutM}${capNote ? ' · ' + esc(capNote) : ''}${reqNoteHtml()}`, 'ok');
      if (isFollow) $('#follow').value = '';
      renderMoss(); renderChips(); renderFinal(); saveWork();
      lastPromptOk = true;
      toast('写词完成');
      return;
    }

    if (res.type !== 'finish') {
      setLeftMsg(esc(res.text || '模型只回了文字，没交稿'), 'err');
      return;
    }
    const d = res.data;
    const cut = d.__cut ? ` · 反截断：${d.__cut}` : '';
    ST.pos = uniqJoin((d.positive || []).map(x => normTag(x)));
    ST.neg = uniqJoin((d.negative || []).map(x => normTag(x)));
    ST.texts = (d.text_prompts || []).map(x => ({ en: String(x.en || '').replace(/[,，]/g, ' ').trim(), zh: String(x.zh || '') })).filter(x => x.en);
    ST.reply = String(d.reply || '');
    ST.override = ''; ST.handEdited = false; ST.reqLinked = false;
    /* 追问成功且当前正文与左栏需求关联：把这句话并进「需求」，再留一条历史 */
    if (isFollow) {
      if (ST.reqLinked) applyReqFollow(reqBefore, reqNext, follow);
    } else {
      ST.reqLinked = true;
    }
    reqHisAdd({
      kind: isFollow ? 'follow' : 'new',
      req: (!isFollow || ST.reqLinked) ? $('#req').value.trim() : '',
      prev: (isFollow && ST.reqLinked) ? reqBefore : '',
      follow: isFollow ? follow : '',
      out: `已选 ${ST.pos.length} 个正向 · ${ST.neg.length} 个负面`,
      res: ST.pos.join(', '), lock: cfg.charLock, dialect: 'anima'
    });
    setLeftMsg(`完成：${ST.pos.length} 正向 · ${ST.neg.length} 负面 · ${ST.texts.length} 补充${cut}${reqNoteHtml()}`, 'ok');
    if (isFollow) $('#follow').value = '';
    renderChips(); renderFinal();
    lastPromptOk = true;
    toast('选词完成');
  } catch (e) {
    const msg = String((e && e.message) || '未知错误');
    /* 用户按了中断：不覆盖正文。abort 落在读响应体那一步时拿到的是原生 AbortError，
       所以除了 UserAbort 还要看 aiKilled() */
    if ((e && e.name === 'UserAbort') || aiKilled()) {
      setLeftMsg('已中断 · 已等 ' + mmss((Date.now() - tStart) / 1000), 'info');
      return;
    }
    /* 没 Key / 网络断 / 接口报错：原样显示错误，不兜底、不碰正文、不加前缀（2026-11-18） */
    setLeftMsg(esc(msg), 'err');
  } finally {
    aiBusy = false;
    clearInterval(waitTick);
    aiLiveReset();
    aiPaint = null; aiJob = null;
    /* 必须删属性而不是置空串：data-abort="" 照样命中 CSS 的 [data-abort]，字会一直小一号 */
    btn.removeAttribute('data-abort');
    btn.disabled = false; btn.textContent = old; btn.title = oldTitle;
    if (btnF) { btnF.disabled = false; btnF.textContent = oldF; }
    if (btnFB) btnFB.disabled = false;
  }
}

/* ---------------------------------------------------------------- 10.5 图片反推
   这不是一条新链路：图片作为一条多模态 user 消息，照样进 chatWithTools ——
     buildSystem()（破甲词 / 上下文预设 / 默认提示词 / 库信息 / 交稿格式 / 引擎预设）
     → ctxAssistantMessages()（上下文预设里的 assistant 示例）
     → engBuild()（创世回廊 / 小猫之神）
     → aiCall()（接口预设 / 思考强度 / 输入混淆 / 流式 / 反截断 / 重试）
     → finish 交稿 → 同样的落库与出图流程
   与「生成提示词」只差两点：① user 消息里多一张图；② 不塞 mossDraft 底稿
   （底稿是按需求写的，看图反推时它只会盖掉画面里真实的东西）。 */
const REV_MAX = 1280;              /* 长边上限：再大对反推没有增益，只烧 token */
const REV_Q = 0.9;
let revImg = { url: '', name: '', w: 0, h: 0 };
let revOutJson = '';
let revRunning = false;

function revMsg(html, kind) {
  const el = $('#revMsg');
  if (!el) return;
  if (!html) { el.className = 'msg info hidden'; el.innerHTML = ''; return; }
  el.className = 'msg ' + (kind || 'info');
  el.innerHTML = html;
}
function revPaintImg() {
  const im = $('#revThumb'), ph = $('#revEmpty'), meta = $('#revMeta');
  const has = !!revImg.url;
  if (im) { im.classList.toggle('hidden', !has); if (has) im.src = revImg.url; else im.removeAttribute('src'); }
  if (ph) ph.classList.toggle('hidden', has);
  if (meta) {
    meta.textContent = has
      ? `${revImg.name || '图片'} · 原图 ${revImg.w}×${revImg.h}${Math.max(revImg.w, revImg.h) > REV_MAX ? ` · 已缩到长边 ${REV_MAX}` : ''}`
      : '还没有图片';
  }
  const btn = $('#btnRevClear');
  if (btn) btn.disabled = !has && !$('#revOut').value;
}
/* 读进来先落到 canvas：统一转 JPEG（PNG 透明底垫白），长边压到 REV_MAX。
   原图直接发也行，但手机照片动辄 4000px，token 与上传时间都不值当。 */
function revLoadSrc(src, name) {
  const im = new Image();
  im.onload = () => {
    const w0 = im.naturalWidth || im.width, h0 = im.naturalHeight || im.height;
    if (!w0 || !h0) { revMsg('这张图读不出尺寸', 'err'); return; }
    const k = Math.min(1, REV_MAX / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const c2 = cv.getContext('2d');
    if (!c2) { revMsg('浏览器不支持 canvas，换一张普通的 JPG/PNG 试试', 'err'); return; }
    c2.fillStyle = '#ffffff';
    c2.fillRect(0, 0, w, h);
    c2.drawImage(im, 0, 0, w, h);
    revImg = { url: cv.toDataURL('image/jpeg', REV_Q), name: String(name || '粘贴的图片'), w: w0, h: h0 };
    revPaintImg();
    revMsg('');
  };
  im.onerror = () => revMsg('这张图解不开（格式不支持或文件损坏）', 'err');
  im.src = src;
}
function revLoadFile(file) {
  if (!file) return;
  if (!/^image\//.test(String(file.type || ''))) { revMsg('这不是图片文件', 'err'); return; }
  const fr = new FileReader();
  fr.onload = () => revLoadSrc(String(fr.result || ''), file.name || '');
  fr.onerror = () => revMsg('图片读取失败', 'err');
  fr.readAsDataURL(file);
}
/* 反推的 user 文本（2026-12-03 用户：「尽量用英文原文提示词，结构也需要相似」）：
   骨架照官方 USERGUIDE → Image Captioning → Caption Prompt 的英文原文 —— 角色句、
   先 schema 后 Rules 的顺序、caption 的三条（只写可见信息 / 可见文字原样 / 排版七项）、
   「水印不进正文」全部保留；官方的 watermark / borders 两栏工作台没有对应字段，
   合并成一句「不算画面内容」。输出容器仍换成本地 finish（三流派各交各的字段）。 */
/* 目标生图画布：提前用 sizeSnapRatio 折算，让多主体反推时的 bbox 坐标系与实际生图画布 1:1 对齐 */
function revTargetSize() {
  if (!(revImg.w > 0 && revImg.h > 0)) return { w: 0, h: 0 };
  const r = sizeSnapRatio(revImg.w, revImg.h);
  return { w: r.w, h: r.h };
}
function revUserText(q) {
  const ask = String(q || '').trim();
  const o = [];
  o.push('You are an image recaptioner. The attached image is the frame to register.');
  if (ask) {
    o.push('HIGHEST PRIORITY — Follow the user Request below strictly: apply any requested edits, substitutions, removals, character names, style changes, focus/scope limits, or detail/length preferences, overriding default rules where they conflict. Keep everything NOT modified or excluded by the Request faithful to the attached image.');
    o.push('Request: ' + ask);
  } else {
    o.push('Return the prompt that faithfully reproduces this frame as it is.');
  }
  if (pdMoss()) {
    if (mossJson()) {
      const ts = revTargetSize();
      const targetDim = (ts.w && ts.h) ? (ts.w + 'x' + ts.h) : (revImg.w + 'x' + revImg.h);
      o.push('');
      o.push('Return exactly one finish tool call. Its caption field is a concise single-line JSON object (no field duplication, ~160-260 words total unless the Request specifies otherwise):');
      o.push('{"summary":{"meta":["anime illustration"],"canvas":"single","caption":"1-2 sentences: style, palette/shadow hue, key light, core subjects/state, explicit bottom crop, setting"},'
        + '"shot":{"camera":"1 short phrase: shot size, explicit bottom crop, angle/pitch, height, distance","composition":"1 short sentence: scale, placement, layering, negative space",'
        + '"action":"1 concise clause per person (; separated): frame side, pose/support, facing, visible hands, exact contact, gaze"},'
        + '"items":[{"label":"character","caption":"main subject 2-4 concise sentences (build/skin, 1-sentence hair, visible expression, visible clothing/exposed anatomy/fabric landing); partially visible character 1 concise sentence"},{"label":"photo_background","caption":"1-2 concise sentences: setting depth, DOF/bokeh, ambient light/shadows"}]}');
      o.push('label is one of character / object / text / photo_background. Every visible person gets a character item (unless excluded by the Request) using the same identifier as shot.action;'
        + ' use a text item only for words that are part of the picture.');
      o.push('Omit bbox for single-subject or standard compositions. Include bbox ([y0,x0,y1,x1] with canvas center as origin, computed on the target '
        + targetDim + ' canvas matching the attached ' + revImg.w + 'x' + revImg.h
        + ' aspect ratio) only for multi-subject layouts or strongly positioned text/objects; when any bbox is written, also include top-level "bbox_coord_space":"abs_centralized","bbox_format":"yxyx" and put "'
        + targetDim + '" in finish\'s size field.');
    } else {
      o.push('');
      o.push('Return exactly one finish tool call. Its caption field is the positive prompt:'
        + ' one continuous paragraph of concise English prose that opens with the artistic style.');
    }
    o.push('');
    o.push('Rules:');
    o.push('- Keep it concise and non-redundant: state each visual fact once in its owning field; never repeat lighting, shadows, skin sheen, poses, or crop boundaries across fields (unless the Request asks for extra detail).');
    o.push('- Use positive visual wording only (avoid no, not, never, without, rather than, instead of; never write "out of frame", "hidden", "not visible", or "cropped out").'
      + ' Check which body landmark touches the exact bottom edge before naming the shot size.');
    o.push('- Use viewer\'s left / viewer\'s right for all left/right placements, accessories, asymmetry, poses, and gaze.');
    o.push('- Keep hair to 1 short sentence; for a bare forehead or parted hair without bangs write "center-parted with a bare forehead" or "side-parted with a bare forehead" and omit "bangs", "front hair", and "wispy".');
    o.push('- For lifted/partially removed clothing or nudity, state visible anatomy and exact fabric resting position directly in positive terms.');
    o.push('- Preserve visible in-image text verbatim (no translating or normalizing) and note its layout concisely; exclude watermarks, signatures, borders, and screenshot UI from every field.');
    o.push('- Unless overridden by the Request, include only directly visible facts and do not invent names, brands, ages, or places. Do not output a <draft> block, do not call local search tools, and do not wrap in a code block.');
    if (ask) {
      o.push('');
      o.push('Reminder — strictly fulfill this User Request with highest priority: ' + ask);
    }
    return o.join('\n');
  }
  o.push('');
  o.push('Return exactly one finish tool call:');
  o.push('- positive: English tags, ordered by importance, only what the frame shows.');
  o.push('- negative: the usual exclusions.');
  o.push('- text_prompts: [{en, zh}] for what tags cannot carry — camera, composition, lighting, palette, material,'
    + ' style, subject scale. When the picture contains words, quote them exactly in en and describe the layout there.');
  o.push('');
  o.push('Rules:');
  o.push('- Unless overridden by the Request, anything hidden, covered, cropped out, or outside the frame is not written and not filled in.');
  o.push('- Preserve visible text exactly. Do not translate, paraphrase, romanize, or normalize image text.');
  o.push('- Watermarks, signatures, borders, and screenshot UI are not image content: keep them out of every field'
    + ' and do not turn them into tags.');
  o.push('- Do not explain, do not comment on this task, and do not wrap the result in a code block.');
  if (ask) {
    o.push('');
    o.push('Reminder — strictly fulfill this User Request with highest priority: ' + ask);
  }
  return o.join('\n');
}
/* 交稿数据 → 面板里那段 JSON（两种流派各按自己的交稿结构出） */
function revJsonOf(d) {
  const o = (d && typeof d === 'object') ? d : {};
  if (pdMoss()) {
    const cap = String(o.caption || '').trim();
    const j = cap ? mossJsonOf(cap) : { is: false };
    if (j.is && j.ok) return j.obj;                 /* 结构化正文本身就是 JSON，原样给最干净 */
    const out = { caption: cap };
    /* 负向给最终会进左栏的那一组：MOSS 是「按正向自适应」算出来的，不是模型顺手写的 */
    if (ST.neg && ST.neg.length) out.negative = ST.neg.slice();
    else if (Array.isArray(o.negative) && o.negative.length) out.negative = o.negative;
    if (o.size) out.size = o.size;
    return out;
  }
  return {
    positive: Array.isArray(o.positive) ? o.positive : [],
    negative: Array.isArray(o.negative) ? o.negative : [],
    text_prompts: Array.isArray(o.text_prompts) ? o.text_prompts : []
  };
}
function revShowJson(raw) {
  let t = '';
  if (raw && typeof raw === 'object') { try { t = JSON.stringify(raw, null, 2); } catch (e) { t = String(raw); } }
  else {
    t = String(raw == null ? '' : raw).trim();
    if (t) { try { t = JSON.stringify(JSON.parse(t), null, 2); } catch (e) { } }
  }
  const ta = $('#revOut');
  if (ta) ta.value = t;
  revOutJson = t;
  revPaintImg();
  return t;
}
/* 抽屉里单独选的接口 / 破甲：拼成这一轮的覆盖字段。没选、或选中的预设已被删 → null（跟工作台）。
   anti/mix/fill/think/meow 存归一化后的对象本身 —— aiAnti() 那一层直接返回这个引用，调用处有原地写。 */
function revOverrideOf() {
  const rv = cfg.rev || {};
  const ov = {};
  let any = false;
  const ap = rv.api ? aiPresetList().find(p => p && p.name === rv.api) : null;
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
  const ep = rv.eng ? engPresetList().find(p => p && p.name === rv.eng) : null;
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
/* 下拉每次打开抽屉时重刷：预设可能在设置里增删过，选中的那套没了就退回「跟工作台」 */
function revRenderOpts() {
  const api = $('#revApi'), eng = $('#revEng');
  if (!api || !eng) return;
  if (!cfg.rev || typeof cfg.rev !== 'object') cfg.rev = {};
  const rv = cfg.rev;
  const ap = aiPresetList(), ep = engPresetList();
  if (rv.api && !ap.some(p => p && p.name === rv.api)) rv.api = '';
  if (rv.eng && !ep.some(p => p && p.name === rv.eng)) rv.eng = '';
  const aCur = aiPresetCur(), eCur = engPresetCur();
  api.innerHTML = `<option value="">跟工作台 · ${esc(aCur ? aCur.name : '默认')}</option>`
    + ap.map(p => `<option value="${esc(p.name)}">${esc(p.name)}${p.model ? ' · ' + esc(p.model) : ''}</option>`).join('');
  eng.innerHTML = `<option value="">跟工作台 · ${esc(eCur ? eCur.name : engCurName())}</option>`
    + ep.map(p => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('');
  api.value = rv.api || '';
  eng.value = rv.eng || '';
}
function revSyncStat() {
  const el = $('#revStat');
  if (!el) return;
  const rv = cfg.rev || {};
  el.textContent = '接口：' + (rv.api || '跟工作台') + ' · 破甲：' + (rv.eng || '跟工作台')
    + ' · 上下文预设跟工作台';
}
/* 反推完成后自动同步左下角比例尺寸：优先取模型回填的 size，没填则取原图尺寸，折算成简洁 宽/高/基础值 */
function revApplySize(aiSize) {
  let w = 0, h = 0;
  const m = String(aiSize || '').match(/(\d{2,5})\s*[x×*]\s*(\d{2,5})/i);
  if (m) { w = +m[1]; h = +m[2]; }
  else if (revImg.w > 0 && revImg.h > 0) { w = revImg.w; h = revImg.h; }
  if (!w || !h) return false;
  applySizeRatioFromWH(w, h);
  return true;
}
async function revGo() {
  if (aiBusy) { revMsg('AI 接口正忙：等这一轮结束，或先点按钮中断', 'err'); return; }
  if (!revImg.url) { revMsg('先放一张图片：拖进来 / 点一下选文件 / Ctrl+V 粘贴', 'err'); return; }
  const q = $('#revReq').value.trim();
  const btn = $('#btnRevGo');
  const old = btn.textContent;
  const t0 = Date.now();
  aiBusy = true;
  revRunning = true;
  aiJob = { kill: false, ctl: null, tries: 0 };
  aiAct = { what: '等模型读图', why: '', round: 1, roundMax: 8 };
  aiLiveReset();
  btn.dataset.abort = '1';
  const paint = () => {
    if (aiKilled()) { btn.innerHTML = '■ 中断中…'; return; }
    const left = Math.max(0, Math.ceil(((aiDeadline || (Date.now() + AI_TIMEOUT_MS)) - Date.now()) / 1000));
    const nm = aiAct.roundMax > 1 ? ' · ' + (aiAct.round || 1) + '/' + aiAct.roundMax : '';
    btn.innerHTML = '<span class="spin"></span> ' + esc(aiAct.what || '反推中') + nm
      + '<br><span class="ai-wait">剩 ' + mmss(left) + '</span> · ✕ 中断';
    revMsg('反推中 · 已等 ' + mmss((Date.now() - t0) / 1000)
      + ' · 第 ' + (aiAct.round || 1) + '/' + (aiAct.roundMax || 8) + ' 轮'
      + ' · 已发 ' + Math.max(aiJob ? aiJob.tries : 0, 1) + ' 次请求'
      + (aiAct.why ? '<br>' + esc(aiAct.why) : '')
      + (aiLive.text ? '<br>流式中 · 已收 ' + aiLive.text.length + ' 字' : ''), 'info');
  };
  aiPaint = paint;
  aiDeadline = Date.now() + AI_TIMEOUT_MS;
  paint();
  const tick = setInterval(paint, 1000);
  /* 本轮用哪套接口 / 破甲：只挂在这一段请求上，finally 里摘掉，不碰 cfg */
  revOv = revOverrideOf();
  try {
    const content = [
      { type: 'text', text: revUserText(q) },
      { type: 'image_url', image_url: { url: revImg.url, detail: 'high' } }
    ];
    /* MOSS 反推只挂 finish 工具，避免把 4 个检索工具与 96 族模板清单塞进请求和「禁调检索工具」打架 */
    const revTools = pdMoss() ? [finishToolMoss()] : undefined;
    const res = await chatWithTools([{ role: 'user', content }], q || '图片反推', { noReplay: true, tools: revTools });
    if (res.type !== 'finish') {
      /* 没走交稿：正文原样给你看（可能就是一坨 JSON），不加前缀、不改写。
         2026-11-22：这坨 JSON 歪了也先修一遍再摆出来，能看懂就别让人自己拆 */
      const t = String(res.text || '').trim();
      if (!t) { revMsg('AI 没返回内容', 'err'); return; }
      const fx = mossCapFix(t);
      revShowJson(fx.cap);
      revMsg('模型只回了文字，没走交稿' + (fx.note ? ` · ${esc(fx.note)}` : ''), 'info');
      return;
    }
    const d = res.data || {};
    if (pdMoss()) {
      /* 反推不做严格体检（2026-11-22 用户：「反推 加兼容，不要严格走格式」）：
         格式歪了先修，不因为 JSON 缺个括号 / 多个逗号把整张图的描述整条丢掉 */
      const fx = mossCapFix(mossPickCaption(d));
      if (!fx.cap) { revMsg('AI 交的是空的', 'err'); return; }
      if (!fx.ok) { revMsg('AI 交的结构化正文不合规：JSON 解析不了（缺括号 / 引号，或多了一个逗号）', 'err'); return; }
      const cap = fx.cap;
      if (cap !== d.caption) d.caption = cap;   /* revJsonOf 读同一份：面板里看到的是修好的结构 */
      ST.caption = cap; ST.pos = []; ST.texts = [];
      ST.reply = String(d.reply || '');
      ST.override = ''; ST.handEdited = false; ST.reqLinked = false;
      ST.neg = mossNegList('full');
      if (!ST.neg.length) ST.neg = uniqJoin((d.negative || []).map(x => normTag(x)));
      const sized = revApplySize(d.size) ? ` · 画布 ${currentSize().w}×${currentSize().h}` : '';
      renderMoss(); renderChips(); renderFinal(); saveWork();
      revShowJson(revJsonOf(d));
      revMsg(`已反推 ${cap.length} 字正文 · ${ST.neg.length} 个负向${sized}`
        + (fx.note ? ` · ${esc(fx.note)}` : '')
        + (d.__cut ? ` · 反截断：${esc(d.__cut)}` : ''), 'ok');
      lastPromptOk = true;
      return;
    }
    ST.pos = uniqJoin((d.positive || []).map(x => normTag(x)));
    ST.neg = uniqJoin((d.negative || []).map(x => normTag(x)));
    ST.texts = (d.text_prompts || []).map(x => ({
      en: String(x.en || '').replace(/[,，]/g, ' ').trim(), zh: String(x.zh || '')
    })).filter(x => x.en);
    ST.reply = String(d.reply || '');
    ST.override = ''; ST.handEdited = false; ST.reqLinked = false;
    const sized = revApplySize(d.size) ? ` · 画布 ${currentSize().w}×${currentSize().h}` : '';
    renderChips(); renderFinal(); saveWork();
    revShowJson(revJsonOf(d));
    revMsg(`已反推 ${ST.pos.length} 个正向 · ${ST.neg.length} 个负面 · ${ST.texts.length} 句补充${sized}`
      + (d.__cut ? ` · 反截断：${esc(d.__cut)}` : ''), 'ok');
    lastPromptOk = true;
  } catch (e) {
    if ((e && e.name === 'UserAbort') || aiKilled()) {
      revMsg('已中断 · 已等 ' + mmss((Date.now() - t0) / 1000), 'info');
      return;
    }
    revMsg(esc(String((e && e.message) || '未知错误')), 'err');
  } finally {
    revOv = null;
    aiBusy = false;
    revRunning = false;
    clearInterval(tick);
    aiLiveReset();
    aiPaint = null; aiJob = null;
    btn.removeAttribute('data-abort');
    btn.disabled = false; btn.textContent = old;
  }
}
function revClear() {
  revImg = { url: '', name: '', w: 0, h: 0 };
  revShowJson('');
  revMsg('');
  revPaintImg();
}
function revOpen() {
  showDrawer('#drawerRev');
  revRenderOpts();
  revSyncStat();
  revPaintImg();
}
$('#revApi').addEventListener('change', e => {
  (cfg.rev = cfg.rev || {}).api = e.target.value;
  saveCfg();
  revSyncStat();
});
$('#revEng').addEventListener('change', e => {
  (cfg.rev = cfg.rev || {}).eng = e.target.value;
  saveCfg();
  revSyncStat();
});
$('#revDrop').addEventListener('click', () => $('#revFile').click());
$('#revFile').addEventListener('change', e => {
  const f = e.target.files && e.target.files[0];
  revLoadFile(f);
  e.target.value = '';        /* 同一张图再选一次也要触发 change */
});
['dragenter', 'dragover'].forEach(ev => {
  $('#revDrop').addEventListener(ev, e => {
    e.preventDefault();
    $('#revDrop').classList.add('over');
  });
});
['dragleave', 'dragend'].forEach(ev => {
  $('#revDrop').addEventListener(ev, () => $('#revDrop').classList.remove('over'));
});
$('#revDrop').addEventListener('drop', e => {
  e.preventDefault();
  $('#revDrop').classList.remove('over');
  const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  revLoadFile(f);
});
/* 粘贴：只有反推抽屉开着时才接管，且只认剪贴板里的图片（粘文字照旧进输入框） */
document.addEventListener('paste', e => {
  const d = $('#drawerRev');
  if (!d || !d.classList.contains('on')) return;
  const items = (e.clipboardData && e.clipboardData.items) || [];
  for (const it of items) {
    if (!it || it.kind !== 'file' || !/^image\//.test(it.type || '')) continue;
    const f = it.getAsFile();
    if (f) { e.preventDefault(); revLoadFile(f); return; }
  }
});
/* 忙时这颗按钮只掐「自己发起的那一轮」：别的流程在跑时点它只提示忙，不去动人家的请求 */
$('#btnRevGo').addEventListener('click', () => { if (revRunning) { aiStopNow(); return; } revGo(); });
$('#btnRevClear').addEventListener('click', () => revClear());
$('#btnRevCopy').addEventListener('click', () => {
  const t = String($('#revOut').value || '').trim();
  if (!t) { toast('还没有反推结果'); return; }
  ccCopyText(t, 'JSON 已复制');
});
