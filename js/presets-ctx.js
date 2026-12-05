/* =========================================================================
   js/presets-ctx.js — 上下文配置面板、预设操作、导入与面板事件
   ========================================================================= */
'use strict';

/* ---------------------------------------------------------------- 11.5 上下文配置面板 */
/* 交互照抄酒馆「智绘姬」的上下文预设：预设下拉 + 条目列表（拖拽/开关/排序/编辑/删除）+ 导入导出 */
let ccEditId = '';     /* 当前展开编辑的条目 id */
let ccQuery = '';      /* 条目搜索 */
let ccDragId = '';     /* 正在拖拽的条目 id */

function openCc() {
  syncCcForm();
  renderCcList();
  renderCtxStat();
  showDrawer('#drawerCc');
}
function syncCcForm() {
  const sel = $('#ccPreset');
  if (!sel) return;
  ctxCurName();
  /* 只列同一流派的预设：Anima 标签页里看不到 MOSS 那几套，反之亦然 */
  const type = ctxCurType();
  const names = ctxNamesOf(type);
  sel.innerHTML = names.length
    ? names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('')
    : '<option value="">（这一类还没有预设）</option>';
  sel.value = cfg.ctx.current;
  $('#ccOn').checked = !!cfg.ctx.on;
  $('#ccHead').checked = !!cfg.ctx.head;
  $('#ccTail').checked = !!cfg.ctx.tail;
  $('#ccUser').checked = !!cfg.ctx.user;
  /* 顶部系统层：流派标签页（语言 2026-11-15 下线；正文发送 2026-11-22 下线，固定整段 JSON） */
  $$('#ccDialect button').forEach(b => b.classList.toggle('on', b.dataset.d === type));
  const note = $('#ccSysNote');
  if (note) note.classList.toggle('hidden', type === 'moss');
}
$('#ccDialect').addEventListener('click', e => {
  const b = e.target.closest('button[data-d]');
  if (!b) return;
  pdSet(b.dataset.d);
});
function ccPreviewText(e) {
  const t = ctxStripComments(e && e.content).replace(/\s+/g, ' ');
  return t || '（空）';
}
function ccRowHtml(e, i, total) {
  const role = CTX_ROLES.indexOf(e.role) >= 0 ? e.role : 'user';
  const hit = !ccQuery || ((e.name || '') + ' ' + (e.content || '')).toLowerCase().indexOf(ccQuery) >= 0;
  const tri = e.triggerMode === 'trigger';
  return `
  <div class="cc-item${e.enabled === false ? ' off' : ''}" data-id="${esc(e.id)}" draggable="true"${hit ? '' : ' style="display:none"'}>
    <span class="cc-grip" title="拖拽排序">⠿</span>
    <span class="cc-role ${role}">${CTX_ROLE_LABEL[role]}</span>
    <div class="cc-main" data-act="edit" title="点击展开编辑">
      <div class="cc-title">${esc(e.name || '（未命名）')}${tri ? ' <span style="color:var(--faint);font-size:10px;font-weight:400">· 关键词触发</span>' : ''}</div>
      <div class="cc-preview">${esc(ccPreviewText(e).slice(0, 120))}</div>
    </div>
    <div class="cc-acts">
      <label class="cc-sw" title="启用 / 禁用"><input type="checkbox" data-act="toggle"${e.enabled === false ? '' : ' checked'}><i></i></label>
      <button class="cc-btn" data-act="up" title="上移"${i === 0 ? ' disabled' : ''}>↑</button>
      <button class="cc-btn" data-act="down" title="下移"${i === total - 1 ? ' disabled' : ''}>↓</button>
      <button class="cc-btn" data-act="edit" title="编辑">✎</button>
      <button class="cc-btn danger" data-act="del" title="删除">🗑</button>
    </div>
  </div>
  ${ccEditId === e.id ? ccEditorHtml(e) : ''}`;
}
function ccEditorHtml(e) {
  const role = CTX_ROLES.indexOf(e.role) >= 0 ? e.role : 'user';
  const tri = e.triggerMode === 'trigger';
  const raw = ctxFillVars(ctxStripComments(e.content)).trim();
  return `
  <div class="cc-editor" data-editor="${esc(e.id)}">
    <div class="grid">
      <div><label>名称</label><input type="text" data-f="name" value="${esc(e.name)}" placeholder="这条叫什么（只给你自己看）"></div>
      <div><label>角色</label>
        <select data-f="role">
          <option value="system"${role === 'system' ? ' selected' : ''}>system · 系统提示词</option>
          <option value="user"${role === 'user' ? ' selected' : ''}>user · 用户消息</option>
          <option value="assistant"${role === 'assistant' ? ' selected' : ''}>assistant · 示例回答</option>
        </select></div>
      <div><label>触发方式</label>
        <select data-f="triggerMode">
          <option value="always"${tri ? '' : ' selected'}>始终发送</option>
          <option value="trigger"${tri ? ' selected' : ''}>命中关键词才发</option>
        </select></div>
    </div>
    <div class="grid" data-trigger-box${tri ? '' : ' style="display:none"'}>
      <div><label>触发词（任一命中，逗号分隔）</label><input type="text" data-f="triggerWords" value="${esc(e.triggerWords || '')}"></div>
      <div><label>备用触发词（任一命中，逗号分隔）</label><input type="text" data-f="andTriggerWords" value="${esc(e.andTriggerWords || '')}" placeholder="与触发词并列，两组里任一命中就发"></div>
    </div>
    <div><label>内容</label><textarea data-f="content" placeholder="这里写的内容会按角色拼进提示词">${esc(e.content || '')}</textarea></div>
    <div class="tip">占位符：{{需求}} {{追问}} {{风格}} {{锁定词}} {{日期}} {{NSFW}}；整行 // 或块注释不发送。assistant 条目会作为独立消息插在用户消息之前。</div>
    <div class="row" style="gap:6px">
      <button class="btn mini" data-act="dup">复制条目</button>
      <span class="sp" style="margin-left:auto"></span>
      <span class="hint" data-f="stat" style="font-size:11px;color:var(--faint)">${raw.length} 字 · 约 ${tkEst(raw)} tokens</span>
      <button class="btn mini" data-act="close">收起</button>
    </div>
  </div>`;
}
/* 两条固定条目（默认提示词 / 库信息）：固定在列表最前，不能拖动 / 删除；
   关掉开关＝这条不发送 */
function ccFixedRowHtml(id) {
  const m = ctxFixedMeta(id);
  if (!m) return '';
  const txt = m.text();
  const hit = !ccQuery || (m.name + ' ' + txt).toLowerCase().indexOf(ccQuery) >= 0;
  const tagTxt = m.tpl
    ? (m.edited() ? '已改写' : '自动生成')
    : m.auto
      ? (m.edited() ? '已手写' : (String(txt).trim() ? '自动接上一格' : '空 · 不发送'))
      : (m.edited() ? '已改写' : '内置默认');
  const roleCls = m.role === 'assistant' ? 'assistant' : (m.role === 'user' ? 'user' : 'system');
  const roleTxt = roleCls === 'assistant' ? 'AST' : (roleCls === 'user' ? 'USR' : 'SYS');
  return `
  <div class="cc-item cc-def${m.on ? '' : ' off'}" data-id="${id}"${hit ? '' : ' style="display:none"'}>
    <span class="cc-grip" title="${esc(m.name)}固定在最前">${m.grip}</span>
    <span class="cc-role ${roleCls}">${roleTxt}</span>
    <div class="cc-main" data-act="edit" title="点击展开查看 / 编辑">
      <div class="cc-title">${esc(m.name)}<span class="cc-tag">${tagTxt}</span></div>
      <div class="cc-preview">${esc(String(txt).replace(/\s+/g, ' ').slice(0, 140))}</div>
    </div>
    <div class="cc-acts">
      <label class="cc-sw" title="启用 / 关闭这条"><input type="checkbox" data-act="toggle"${m.on ? ' checked' : ''}><i></i></label>
      <button class="cc-btn" data-act="edit" title="查看 / 编辑">✎</button>
    </div>
  </div>
  ${ccEditId === id ? (m.tpl ? ccLibEditorHtml(m) : ccDefEditorHtml(m)) : ''}`;
}
function ccDefEditorHtml(m) {
  const txt = m.text();
  const over = m.edited();
  const isPre = m.role === 'assistant';
  const label = isPre ? '内容（固定 assistant 角色，作为一条「已经发生过」的消息插在需求之前）' : '内容（固定 system 角色，放在系统提示词最前）';
  const ph = isPre ? '留空 = MOSS 流派自动接上一次正文；建议贴几千字叙事原文' : '留空 = 回到内置默认规则';
  return `
  <div class="cc-editor cc-defed" data-editor="${m.id}">
    <div><label>${label}</label>
      <textarea data-f="content" data-pre="${isPre ? 1 : 0}" rows="${isPre ? 10 : 6}" placeholder="${ph}">${esc(txt)}</textarea></div>
    <div class="tip">${esc(m.tip || '「库信息 + 交稿格式」由程序自动拼在它后面，库信息在列表第二行可以单独改。清空内容再收起＝回到内置默认规则；关掉上面那个开关＝完全不用默认提示词，只发你自己加的条目。')}</div>
    <div class="row" style="gap:6px">
      ${over ? '<button class="btn mini" data-act="reset">恢复默认</button>' : ''}
      ${m.append ? '<button class="btn mini" data-act="append" title="把右侧当前的正文追加到这个编辑框末尾，下次发送就带上">＋ 追加当前正文</button>' : ''}
      <button class="btn mini" data-act="dup">复制成普通条目</button>
      <span class="sp" style="margin-left:auto"></span>
      <span class="hint" data-f="stat" style="font-size:11px;color:var(--faint)">${txt.length} 字 · 约 ${tkEst(txt)} tokens${isPre && txt.length && txt.length < 10000 ? ' · 不足 1 万字，建议关掉这条（它加密度，不是稀释）' : ''}</span>
      <button class="btn mini" data-act="close">收起</button>
    </div>
  </div>`;
}
/* 库信息：编辑的是「模板」，占位符每次发送前才替换成真实数字/清单
   —— 词库增删、固定词、NSFW 开关变化时不用回来改 */
function ccLibEditorHtml(m) {
  const tpl = ctxLibTpl();
  const real = ctxLibText();
  return `
  <div class="cc-editor cc-libed" data-editor="${m.id}">
    <div><label>模板（占位符会实时替换；固定是 system 角色，排在默认提示词后面）</label>
      <textarea data-f="content" placeholder="留空 = 回到程序默认模板">${esc(tpl)}</textarea></div>
    <div class="tip">可用占位符：{{标签总数}} {{分类列表}} {{角色总数}} {{模板套数}} {{模板族数}} {{模板样例}} {{内容限制}} {{已固定正向词}} {{已固定负面词}}${pdMoss() ? ' {{MOSS词库条数}} {{MOSS角色数}} {{MOSS分组}} {{MOSS风格条数}} {{体位条数}} {{体位类数}} {{体位分类}} {{体位样例}}' : ''}；也认 {{需求}} 这类通用占位符。整行 // 注释不发送。</div>
    <div><label>真实发送内容（只读，随上面的模板实时重算）</label>
      <pre class="cc-libprev" data-f="prev">${esc(real)}</pre></div>
    <div class="tip">关掉上面那个开关＝不告诉模型库里有啥（它只能凭猜选词，分类 id 可能对不上）；「交稿」那段固定不改，否则模型可能不调 finish。</div>
    <div class="row" style="gap:6px">
      ${m.edited() ? '<button class="btn mini" data-act="reset">恢复默认模板</button>' : ''}
      <button class="btn mini" data-act="dup">复制成普通条目</button>
      <span class="sp" style="margin-left:auto"></span>
      <span class="hint" data-f="stat" style="font-size:11px;color:var(--faint)">渲染后 ${real.length} 字 · 约 ${tkEst(real)} tokens</span>
      <button class="btn mini" data-act="close">收起</button>
    </div>
  </div>`;
}
function renderCcList() {
  const box = $('#ccList');
  if (!box) return;
  const list = ctxEntries();
  const fixedHtml = CTX_FIXED_IDS.map(ccFixedRowHtml).join('');
  const fixedHit = CTX_FIXED_IDS.some(id => {
    const m = ctxFixedMeta(id);
    return !ccQuery || (m.name + ' ' + m.text()).toLowerCase().indexOf(ccQuery) >= 0;
  });
  const hitRows = ccQuery
    ? list.filter(e => ((e.name || '') + ' ' + (e.content || '')).toLowerCase().indexOf(ccQuery) >= 0)
    : list;
  if (ccQuery && !fixedHit && !hitRows.length) {
    box.innerHTML = `<div class="cc-empty"><div>没有匹配「${esc(ccQuery)}」的条目</div>
      <button class="btn mini" data-act="clearq" style="margin-top:10px">清空搜索</button></div>`;
    return;
  }
  const tail = list.length
    ? list.map((e, i) => ccRowHtml(e, i, list.length)).join('')
    : `<div class="cc-empty">
        <div>还没有自己加的条目</div>
        <button class="btn mini" data-act="add" style="margin:10px 0 8px">＋ 添加第一个条目</button>
        <div style="font-size:11px">或者点上面 ⚙ →「导入预设」，直接吃一个酒馆智绘姬导出的 JSON</div>
      </div>`;
  box.innerHTML = fixedHtml + tail;
  renderCtxStat();
}
/* MOSS 的「语言 / 正文发送」不在列表里了（2026-11-15 挪到抽屉顶部的系统层，
   和流派标签页同一行）。这里只留 commit 逻辑，界面状态由 syncCcForm() 刷。 */
/* 一键全开 / 全关
   作用范围 = 当前可见条目：搜索框里有关键词时只影响匹配项，否则整份预设。
   固定两条（默认提示词 / 库信息）也算在内 —— 它们同样是「条目」，
   只关普通条目会让人以为按钮坏了。全关前确认一次，因为各条原来的开关状态不会单独记忆。 */
function ccBulkMatch(e) {
  return !ccQuery || ((e.name || '') + ' ' + (e.content || '')).toLowerCase().indexOf(ccQuery) >= 0;
}
function ccBulkSet(on) {
  const q = ccQuery;
  const list = ctxEntries();
  let n = 0, changed = 0;
  list.forEach(e => {
    if (!ccBulkMatch(e)) return;
    n++;
    if ((e.enabled !== false) !== on) changed++;
    e.enabled = on;
  });
  const fixed = [];
  CTX_FIXED_IDS.forEach(id => {
    const m = ctxFixedMeta(id);
    if (!m) return;
    if (q && (m.name + ' ' + m.text()).toLowerCase().indexOf(q) < 0) return;
    fixed.push(m);
  });
  const fxChanged = fixed.filter(m => m.on !== on);
  const scope = q ? `匹配「${q}」的 ${n + fixed.length} 条` : `全部 ${n + fixed.length} 条`;
  const touched = changed + fxChanged.length;
  if (!on && touched) {
    const fxNames = fxChanged.map(m => `「${m.name}」`).join('');
    if (!confirm(`关闭${scope}？`
      + (fxNames ? `\n\n其中${fxNames}也会一起关掉。` : '')
      + `\n关掉以后，各条原来的开关状态不会单独记着，想还原只能再点「全部开启」。`)) return;
  }
  fixed.forEach(m => m.set(on));
  saveCfg();
  renderCcList();
  toast(touched
    ? `${scope}已${on ? '全部开启' : '全部关闭'}`
    : `${scope}本来就是${on ? '开启' : '关闭'}状态`, 2400);
}
function ccPatchRow(entry) {
  const box = $('#ccList');
  if (!box || !entry) return;
  const item = box.querySelector(`.cc-item[data-id="${entry.id}"]`);
  if (item) {
    const t = item.querySelector('.cc-title');
    if (t) t.textContent = entry.name || '（未命名）';
    const p = item.querySelector('.cc-preview');
    if (p) p.textContent = ccPreviewText(entry).slice(0, 120);
  }
  const stat = box.querySelector(`.cc-editor[data-editor="${entry.id}"] [data-f="stat"]`);
  if (stat) {
    const raw = ctxFillVars(ctxStripComments(entry.content)).trim();
    stat.textContent = `${raw.length} 字 · 约 ${tkEst(raw)} tokens`;
  }
}
/* ---------- 预设操作 ---------- */
function ccAsk(msg, def) {
  const v = prompt(msg, def == null ? '' : def);
  return v == null ? null : String(v).trim();
}
/* 导出用的预设打包：默认提示词也一起带走，换台机器导入后设置不丢 */
function ccPackPreset(name) {
  const pr = (ctxPresets()[name] || {});
  const out = { entries: Array.isArray(pr.entries) ? pr.entries : [] };
  if (String(pr.jailPrompt || '').trim()) out.jailPrompt = pr.jailPrompt;
  if (pr.jailOn === false) out.jailOn = false;
  if (String(pr.defaultPrompt || '').trim()) out.defaultPrompt = pr.defaultPrompt;
  if (pr.defaultOn === false) out.defaultOn = false;
  if (String(pr.libPrompt || '').trim()) out.libPrompt = pr.libPrompt;
  if (pr.libOn === false) out.libOn = false;
  if (String(pr.preface || '').trim()) out.preface = pr.preface;
  if (pr.prefaceOn === false) out.prefaceOn = false;
  if (pr.dialect === 'moss') out.dialect = 'moss';
  if (String(pr.mossPrompt || '').trim()) out.mossPrompt = pr.mossPrompt;
  if (String(pr.mossLibPrompt || '').trim()) out.mossLibPrompt = pr.mossLibPrompt;
  /* 结构化布局预设：mossJson 一定要带走（否则到了另一台机器就退回散文格式） */
  if (pr.mossJson) { out.mossJson = true; out.dialect = 'moss'; }
  return out;
}
function ccDownload(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = String(filename).replace(/[\\/:*?"<>|]/g, '_');
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}
function ccMenuAction(act) {
  const p = ctxPresets();
  const cur = ctxCurName();
  /* 结构化布局预设：从内置模板新建一套（不动现有预设，重复点会得到「… (2)」） */
  if (act === 'mossjson') { ctxMossJsonCreate(); return; }
  if (act === 'new') {
    const name = ccAsk('新预设名称：', (ctxCurType() === 'moss' ? 'MOSS 预设 ' : '预设 ') + (ctxNames().length + 1));
    if (!name) return;
    const n = ccUniqueName(name);
    /* 新预设继承当前流派，才会落在当前这个列表里（否则建完就「消失」了） */
    p[n] = { entries: [], dialect: ctxCurType(), defaultOn: true, libOn: true };
    cfg.ctx.current = n; ccEditId = ''; saveCfg(); syncCcForm(); renderCcList();
    toast(`已新建预设「${n}」（${ctxCurType() === 'moss' ? 'MOSS 自然语言' : 'Anima 标签流'}）`);
  } else if (act === 'save') {
    saveCfg.flush(); markSaved();
    toast('已保存');
  } else if (act === 'saveas') {
    const name = ccAsk('另存为：', cur + ' 副本');
    if (!name) return;
    const n = ccUniqueName(name);
    p[n] = JSON.parse(JSON.stringify(ccPackPreset(cur)));
    cfg.ctx.current = n; ccEditId = ''; saveCfg(); syncCcForm(); renderCcList();
    toast(`已另存为「${n}」`);
  } else if (act === 'rename') {
    const name = ccAsk('重命名预设：', cur);
    if (!name || name === cur) return;
    if (p[name] && !confirm(`「${name}」已存在，覆盖它？`)) return;
    p[name] = p[cur]; delete p[cur];
    cfg.ctx.current = name; saveCfg(); syncCcForm(); renderCtxStat();
    toast(`已重命名为「${name}」`);
  } else if (act === 'delete') {
    if (ctxNames().length <= 1) { toast('至少保留一个预设'); return; }
    if (!confirm(`删除预设「${cur}」？里面的条目会一起删掉。`)) return;
    const sameType = ctxNamesOf(ctxCurType()).filter(n => n !== cur);
    delete p[cur];
    /* 优先留在同一流派里，别删一套 MOSS 就跳到 Anima 去 */
    cfg.ctx.current = sameType[0] || Object.keys(p)[0];
    ccEditId = ''; saveCfg(); syncCcForm(); renderCcList();
    toast('已删除');
  } else if (act === 'import') {
    $('#ccFile').click();
  } else if (act === 'export') {
    if (!ctxEntries().length && !confirm('这个预设只有默认提示词，仍要导出？')) return;
    ccDownload({ [cur]: ccPackPreset(cur) }, `上下文预设_${cur}.json`);
    toast('已导出（酒馆智绘姬可直接导入这个文件）');
  } else if (act === 'exportall') {
    const all = {};
    ctxNames().forEach(n => { all[n] = ccPackPreset(n); });
    ccDownload(all, '上下文预设_全部.json');
    toast(`已导出 ${Object.keys(all).length} 个预设`);
  }
}
/* ---------- 导入：兼容智绘姬 / 世界书 / 旧版 history 几种形态 ---------- */
function ccFromWorldBooks(list) {
  return (list || []).map((b, i) => ({
    id: String((b && b.id) || ctxUid()),
    name: String((b && b.name) || `条目 ${i + 1}`),
    role: CTX_ROLES.indexOf(b && b.role) >= 0 ? b.role : 'system',
    content: String((b && b.content) || ''),
    enabled: !(b && (b.enabled === false || b.active === false)),
    triggerMode: (b && (b.triggerMode === 'trigger' || b.triggerMode === 'green')) ? 'trigger' : 'always',
    triggerWords: Array.isArray(b && b.keywords) ? b.keywords.join(', ') : String((b && b.keywords) || ''),
    andTriggerWords: ''
  }));
}
function ccNormalizePreset(pr) {
  if (!pr || typeof pr !== 'object') return { entries: [] };
  let src = Array.isArray(pr.entries) ? pr.entries : null;
  if (!src && Array.isArray(pr.history)) {
    src = [];
    pr.history.forEach(h => {
      if (!h || typeof h !== 'object') return;
      if (h.user) src.push({ role: 'user', content: String(h.user) });
      if (h.assistant) src.push({ role: 'assistant', content: String(h.assistant) });
    });
  }
  if (!src) return { entries: [] };
  const out = {
    entries: src.map((e, i) => {
      const o = (e && typeof e === 'object') ? e : { content: String(e == null ? '' : e) };
      return {
        id: o.id ? String(o.id) : ctxUid(),
        name: String(o.name || `条目 ${i + 1}`),
        role: CTX_ROLES.indexOf(o.role) >= 0 ? o.role : 'user',
        content: String(o.content == null ? '' : o.content),
        enabled: o.enabled !== false,
        triggerMode: o.triggerMode === 'trigger' ? 'trigger' : 'always',
        triggerWords: String(o.triggerWords || ''),
        andTriggerWords: String(o.andTriggerWords || '')
      };
    })
  };
  /* 自家导出的文件会带上默认提示词 / 破甲词；插件/世界书导出的没有，就按内置默认走 */
  if (typeof pr.jailPrompt === 'string' && pr.jailPrompt.trim()) out.jailPrompt = pr.jailPrompt;
  if (pr.jailOn === false) out.jailOn = false;
  if (typeof pr.defaultPrompt === 'string' && pr.defaultPrompt.trim()) out.defaultPrompt = pr.defaultPrompt;
  if (pr.defaultOn === false) out.defaultOn = false;
  if (typeof pr.libPrompt === 'string' && pr.libPrompt.trim()) out.libPrompt = pr.libPrompt;
  if (pr.libOn === false) out.libOn = false;
  if (typeof pr.preface === 'string' && pr.preface.trim()) out.preface = pr.preface;
  if (pr.prefaceOn === false) out.prefaceOn = false;
  if (pr.dialect === 'moss') out.dialect = 'moss';
  if (typeof pr.mossPrompt === 'string' && pr.mossPrompt.trim()) out.mossPrompt = pr.mossPrompt;
  if (typeof pr.mossLibPrompt === 'string' && pr.mossLibPrompt.trim()) out.mossLibPrompt = pr.mossLibPrompt;
  if (pr.mossJson === true) { out.mossJson = true; out.dialect = 'moss'; }
  return out;
}
function ccParseImport(data, filename) {
  const out = [];
  const base = String(filename || '导入预设').replace(/\.json$/i, '');
  const add = (name, preset) => out.push({ name: String(name || base || '导入预设').trim(), preset: ccNormalizePreset(preset) });
  if (Array.isArray(data)) {
    if (data.length && data[0] && Array.isArray(data[0].worldBooks)) {
      data.forEach(it => add((it && it.name) || base, { entries: ccFromWorldBooks(it && it.worldBooks) }));
    } else {
      add(base, { entries: data });
    }
    return out;
  }
  if (!data || typeof data !== 'object') return out;
  /* 档案聚合导出里带的上下文预设 */
  ['context_presets', 'test_context_profiles', 'context_profiles'].forEach(k => {
    if (data[k] && typeof data[k] === 'object') {
      Object.entries(data[k]).forEach(([n, pr]) => add(n, pr));
    }
  });
  if (out.length) return out;
  if (Array.isArray(data.worldBooks)) { add(data.name || base, { entries: ccFromWorldBooks(data.worldBooks) }); return out; }
  if (Array.isArray(data.entries) || Array.isArray(data.history)) { add(data.name || base, data); return out; }
  /* 标准形态：{ "预设名": { entries: [...] } } */
  Object.entries(data).forEach(([n, v]) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) add(n, v);
  });
  return out;
}

/* ---------- 面板事件 ---------- */
$('#ccPreset').addEventListener('change', e => {
  cfg.ctx.current = e.target.value; ccEditId = ''; saveCfg(); syncCcForm(); renderCcList(); renderCtxStat();
  renderMoss(); renderFinal();      /* 每个预设各自记着流派，切过去右栏要跟着换版式 */
});
$('#ccMenuBtn').addEventListener('click', e => {
  e.stopPropagation();
  $('#ccMenu').classList.toggle('on');
});
document.addEventListener('click', e => {
  if (!e.target.closest('.cc-menuwrap')) $('#ccMenu').classList.remove('on');
});
$('#ccMenu').addEventListener('click', e => {
  const b = e.target.closest('[data-cc]');
  if (!b) return;
  $('#ccMenu').classList.remove('on');
  ccMenuAction(b.dataset.cc);
});
$('#ccAdd').addEventListener('click', () => {
  const e = ctxBlankEntry();
  ctxEntries().push(e);
  ccEditId = e.id; saveCfg(); renderCcList();
  const inp = $('#ccList').querySelector(`.cc-editor[data-editor="${e.id}"] input[data-f="name"]`);
  if (inp) { inp.focus(); inp.select(); }
});
/* 一键全开 / 全关（顶部工具栏） */
[['ccAllOn', true], ['ccAllOff', false]].forEach(([id, on]) => {
  const el = $('#' + id);
  if (el) el.addEventListener('click', () => ccBulkSet(on));
});
$('#ccSearch').addEventListener('input', debounce(() => {
  ccQuery = String($('#ccSearch').value || '').trim().toLowerCase();
  renderCcList();
}, 140));
$('#ccFile').addEventListener('change', async e => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let data;
  try { data = JSON.parse(await f.text()); } catch (err) { toast(String((err && err.message) || err), 3600); return; }
  const parsed = ccParseImport(data, f.name).filter(x => x.preset.entries.length);
  if (!parsed.length) { toast('没读到条目：这个 JSON 里没有上下文预设', 4000); return; }
  const p = ctxPresets();
  let added = 0, total = 0;
  parsed.forEach(x => {
    let n = x.name || '导入预设';
    if (p[n] && !confirm(`已存在同名预设「${n}」。\n点「确定」覆盖，点「取消」另存一份。`)) n = ccUniqueName(n);
    p[n] = x.preset;
    cfg.ctx.current = n; added++; total += x.preset.entries.length;
  });
  ccEditId = ''; saveCfg(); syncCcForm(); renderCcList(); renderCtxStat();
  toast(`已导入 ${added} 个预设，共 ${total} 个条目`, 4000);
});
function ccEditorAction(id, act) {
  const m = ctxFixedMeta(id);
  if (m) {
    if (act === 'close') { ccEditId = ''; renderCcList(); return; }
    if (act === 'reset') {
      if (m.tpl) delete ctxCurPreset()[pdfLib()];
      else if (id === CTX_JAIL_ID) delete ctxCurPreset().jailPrompt;
      else if (id === CTX_PREFACE_ID) delete ctxCurPreset().preface;
      else delete ctxCurPreset()[pdfDef()];
      saveCfg(); ccEditId = id; renderCcList();
      toast(m.tpl ? '已恢复默认库信息模板'
        : id === CTX_JAIL_ID ? '已恢复内置叙事人格'
          : id === CTX_PREFACE_ID ? '已清空手写前情（回到自动接上一格）'
            : '已恢复内置默认规则');
      return;
    }
    if (act === 'append') {
      /* 把右侧当前正文接到前置末尾：连着追加几次前置会自然累积成「多轮历史」，
         越往后越像酒馆那种几十轮的真实会话（实测 1.5 万字连续叙事就能出 4000+ 字） */
      const body = String(ST.caption || '').trim() || String(composeShot() || '').trim();
      if (!body) { toast('右边还没有正文可追加（先交一稿，或手写一段）'); return; }
      const cur = String(ctxCurPreset().preface || '').trim();
      ctxCurPreset().preface = (cur ? cur + '\n\n---\n\n' : '') + body;
      saveCfg(); ccEditId = id; renderCcList();
      toast('已追加（前置现在 ' + ctxCurPreset().preface.length + ' 字）', 3000);
      return;
    }
    if (act === 'dup') {
      const n = ctxBlankEntry(m.name + '副本');
      n.role = m.role || 'system';
      n.content = m.text();
      ctxEntries().push(n);
      ccEditId = n.id; saveCfg(); renderCcList();
      toast('已复制成普通条目（原来那条还在）');
      return;
    }
    return;
  }
  const list = ctxEntries();
  const i = list.findIndex(x => x.id === id);
  if (i < 0) return;
  if (act === 'close') { ccEditId = ''; renderCcList(); return; }
  if (act === 'dup') {
    const c = JSON.parse(JSON.stringify(list[i]));
    c.id = ctxUid(); c.name = (c.name || '条目') + ' 副本';
    list.splice(i + 1, 0, c);
    saveCfg(); renderCcList();
  }
}
$('#ccList').addEventListener('click', e => {
  if (e.target.closest('[data-act="add"]')) { $('#ccAdd').click(); return; }
  if (e.target.closest('[data-act="clearq"]')) {
    ccQuery = ''; $('#ccSearch').value = ''; renderCcList(); return;
  }
  const ed = e.target.closest('.cc-editor');
  if (ed) {
    const b = e.target.closest('[data-act]');
    if (b) ccEditorAction(ed.dataset.editor, b.dataset.act);
    return;
  }
  const item = e.target.closest('.cc-item');
  if (!item) return;
  const id = item.dataset.id;
  if (ctxFixedMeta(id)) {
    /* 固定条目只有开关和编辑，没有排序 / 删除 */
    if (e.target.closest('[data-act="toggle"]')) return;
    ccEditId = ccEditId === id ? '' : id;
    renderCcList();
    return;
  }
  const list = ctxEntries();
  const i = list.findIndex(x => x.id === id);
  if (i < 0) return;
  const btn = e.target.closest('[data-act]');
  const act = btn ? btn.dataset.act : '';
  if (act === 'toggle') return;                 /* 开关走 change */
  if (act === 'up' && i > 0) {
    const [x] = list.splice(i, 1); list.splice(i - 1, 0, x); saveCfg(); renderCcList(); return;
  }
  if (act === 'down' && i < list.length - 1) {
    const [x] = list.splice(i, 1); list.splice(i + 1, 0, x); saveCfg(); renderCcList(); return;
  }
  if (act === 'del') {
    if (!confirm(`删除条目「${list[i].name || '未命名'}」？`)) return;
    list.splice(i, 1);
    if (ccEditId === id) ccEditId = '';
    saveCfg(); renderCcList(); return;
  }
  /* 编辑按钮、点标题/预览、点空白都算展开/收起 */
  ccEditId = ccEditId === id ? '' : id;
  renderCcList();
});
$('#ccList').addEventListener('input', e => {
  if (e.target.tagName === 'SELECT') return;
  const f = e.target.closest('[data-f]');
  const ed = e.target.closest('.cc-editor');
  if (!f || !ed) return;
  const fx = ctxFixedMeta(ed.dataset.editor);
  if (fx) {
    const v = e.target.value;
    /* 模板 / 规则都存改写版；清空＝删除改写，回到程序默认 */
    if (fx.tpl) {
      if (v.trim()) ctxCurPreset()[pdfLib()] = v;
      else delete ctxCurPreset()[pdfLib()];
    } else if (ed.dataset.editor === CTX_JAIL_ID) {
      if (v.trim()) ctxCurPreset().jailPrompt = v;
      else delete ctxCurPreset().jailPrompt;
    } else if (ed.dataset.editor === CTX_PREFACE_ID) {
      if (v.trim()) ctxCurPreset().preface = v;
      else delete ctxCurPreset().preface;
    } else {
      if (v.trim()) ctxCurPreset()[pdfDef()] = v;
      else delete ctxCurPreset()[pdfDef()];
    }
    const fallbackTag = fx.tpl ? '自动生成' : '内置默认';
    const stat = ed.querySelector('[data-f="stat"]');
    const prev = ed.querySelector('[data-f="prev"]');
    if (fx.tpl) {
      const real = ctxLibText();
      if (prev) prev.textContent = real;
      if (stat) stat.textContent = `渲染后 ${real.length} 字 · 约 ${tkEst(real)} tokens`;
    } else if (stat) {
      stat.textContent = v.trim() ? `${v.length} 字 · 约 ${tkEst(v)} tokens` : `空 · 收起后回到${fallbackTag}`;
    }
    const tag = ed.previousElementSibling && ed.previousElementSibling.querySelector('.cc-tag');
    if (tag) tag.textContent = v.trim() ? '已改写' : fallbackTag;
    saveCfg(); renderCtxStat();
    return;
  }
  const entry = ctxEntries().find(x => x.id === ed.dataset.editor);
  if (!entry) return;
  entry[f.dataset.f] = e.target.value;
  saveCfg(); ccPatchRow(entry); renderCtxStat();
});
$('#ccList').addEventListener('change', e => {
  /* 条目行的启用开关 */
  const tog = e.target.closest('[data-act="toggle"]');
  if (tog) {
    const item = tog.closest('.cc-item');
    const fx = ctxFixedMeta(item.dataset.id);
    if (fx) {
      fx.set(tog.checked);
      item.classList.toggle('off', !tog.checked);
      saveCfg(); renderCtxStat();
      toast(tog.checked
        ? `${fx.name}已启用`
        : `${fx.name}已关闭${fx.tpl ? '：不再告诉模型库里有什么' : '：只发你自己添加的条目'}`, 3400);
      return;
    }
    const entry = ctxEntries().find(x => x.id === item.dataset.id);
    if (entry) {
      entry.enabled = tog.checked;
      item.classList.toggle('off', !entry.enabled);
      saveCfg(); renderCtxStat();
    }
    return;
  }
  const f = e.target.closest('[data-f]');
  const ed = e.target.closest('.cc-editor');
  if (!f || !ed || e.target.tagName !== 'SELECT') return;
  const entry = ctxEntries().find(x => x.id === ed.dataset.editor);
  if (!entry) return;
  entry[f.dataset.f] = e.target.value;
  if (f.dataset.f === 'triggerMode') {
    const tb = ed.querySelector('[data-trigger-box]');
    if (tb) tb.style.display = e.target.value === 'trigger' ? '' : 'none';
  }
  if (f.dataset.f === 'role') {
    const item = ed.previousElementSibling;
    const badge = item && item.querySelector('.cc-role');
    if (badge) {
      badge.className = 'cc-role ' + e.target.value;
      badge.textContent = CTX_ROLE_LABEL[e.target.value] || 'USR';
    }
  }
  saveCfg(); ccPatchRow(entry); renderCtxStat();
});
/* 拖拽排序 */
$('#ccList').addEventListener('dragstart', e => {
  const it = e.target.closest('.cc-item');
  if (!it || ctxFixedMeta(it.dataset.id)) return;
  ccDragId = it.dataset.id;
  it.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  try { e.dataTransfer.setData('text/plain', ccDragId); } catch (err) { }
});
$('#ccList').addEventListener('dragend', () => {
  ccDragId = '';
  $$('#ccList .cc-item').forEach(x => x.classList.remove('dragging', 'drop-t', 'drop-b'));
});
$('#ccList').addEventListener('dragover', e => {
  const it = e.target.closest('.cc-item');
  if (!it || !ccDragId || it.dataset.id === ccDragId || ctxFixedMeta(it.dataset.id)) return;
  e.preventDefault();
  const r = it.getBoundingClientRect();
  const after = (e.clientY - r.top) > r.height / 2;
  $$('#ccList .cc-item').forEach(x => x.classList.remove('drop-t', 'drop-b'));
  it.classList.add(after ? 'drop-b' : 'drop-t');
});
$('#ccList').addEventListener('drop', e => {
  const it = e.target.closest('.cc-item');
  if (!it || !ccDragId || ctxFixedMeta(it.dataset.id)) return;
  e.preventDefault();
  const after = it.classList.contains('drop-b');
  const list = ctxEntries();
  const from = list.findIndex(x => x.id === ccDragId);
  let to = list.findIndex(x => x.id === it.dataset.id);
  if (from < 0 || to < 0 || from === to) return;
  const [x] = list.splice(from, 1);
  if (from < to) to--;
  list.splice(after ? to + 1 : to, 0, x);
  ccDragId = '';
  saveCfg(); renderCcList();
});
/* 注入位置 / 总开关（总开关只在上下文配置窗口里，设置页那行已经撤掉） */
[['ccOn', 'on'], ['ccHead', 'head'], ['ccTail', 'tail'], ['ccUser', 'user']].forEach(([id, key]) => {
  const el = $('#' + id);
  if (!el) return;
  el.addEventListener('change', e => {
    cfg.ctx[key] = e.target.checked;
    saveCfg(); renderCtxStat();
  });
});
