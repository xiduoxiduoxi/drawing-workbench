/* =========================================================================
   js/comfy.js — ComfyUI 连接诊断、CKPT 体检、工作流注入、出图前体检与生图主流程
   ========================================================================= */
'use strict';

/* ---------------------------------------------------------------- 11. ComfyUI */
/* ckptInfo：{模型文件名: {clip:bool, vae:bool}} —— 「这个 CKPT 里到底有没有 CLIP/VAE」的体检结果，
   只放内存（每次读模型列表重新体检），免得换了文件还留着旧结论。见下方 ckptSplit() */
const comfy = { ok: false, models: [], clips: [], loras: [], samplers: [], scheds: [], ckptInfo: {} };
/* servedBase 只在本轮生效、不写进配置：否则用 8199 打开一次，配置里的地址会被替换成 /comfy，
   下次直接双击 index.html（file://）就变成 file:///comfy 而连不上——看起来像「设置没保存/被改坏」 */
let servedBase = '';
let wbServerOk = false;
let wbComfyProxy = false;
function comfyMode() {
  return cfg.comfy.mode === 'cloud' ? 'cloud' : 'local';
}
function comfyRawUrl() {
  if (comfyMode() === 'cloud') return String(cfg.comfy.cloudBase || cfg.comfy.base || '').trim().replace(/\/+$/, '');
  return String(cfg.comfy.base || cfg.comfy.localBase || servedBase || '').trim().replace(/\/+$/, '');
}
function comfyIsLocal(u) {
  const s = String(u || '').trim().replace(/\/+$/, '');
  return !s || s === DEF.comfy.base || /\/comfy$/i.test(s) || /:8199\b/.test(s)
    || /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):8188$/i.test(s);
}
function comfyIsRemote(u) {
  const s = String(u || '').trim();
  if (!/^https?:\/\//i.test(s)) return false;
  try {
    const h = (new URL(s).hostname || '').toLowerCase();
    if (!h || h === 'localhost' || h === '::1' || h === '0.0.0.0') return false;
    return !/^(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(h);
  } catch (e) { return false; }
}
function comfyB64Url(s) {
  const bytes = new TextEncoder().encode(String(s || ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function comfySrvInit() {
  const raw = store.get('cfg', {});
  const rc = (raw && raw.comfy) || {};
  if (rc.mode === undefined) {
    const b = String(cfg.comfy.base || '').trim();
    if (comfyIsRemote(b)) {
      cfg.comfy.mode = 'cloud';
      cfg.comfy.cloudBase = b;
      cfg.comfy.localBase = DEF.comfy.localBase;
    } else {
      cfg.comfy.mode = 'local';
      cfg.comfy.localBase = b || DEF.comfy.localBase;
      cfg.comfy.cloudBase = String(cfg.comfy.cloudBase || '').trim();
    }
  } else {
    cfg.comfy.mode = cfg.comfy.mode === 'cloud' ? 'cloud' : 'local';
    if (!cfg.comfy.localBase) cfg.comfy.localBase = DEF.comfy.localBase;
    cfg.comfy.base = cfg.comfy.mode === 'cloud'
      ? String(cfg.comfy.cloudBase || '').trim()
      : String(cfg.comfy.localBase || DEF.comfy.localBase).trim();
  }
}
comfySrvInit();
function comfyUrl() {
  const raw = String(cfg.comfy.base || '').trim().replace(/\/+$/, '');
  if (comfyMode() === 'cloud') {
    if (!raw) return '';
    if (wbComfyProxy && comfyIsRemote(raw)) return location.origin + '/comfy_r/' + comfyB64Url(raw);
    return raw;
  }
  if (servedBase && (!raw || comfyIsLocal(raw))) return servedBase;
  if (wbComfyProxy && comfyIsRemote(raw)) return location.origin + '/comfy_r/' + comfyB64Url(raw);
  return raw || servedBase || '';
}
/* 页面由本地服务托管时（http://127.0.0.1:8199/），本机地址走同源 /comfy 反代，
   远端云地址（Colab / 公网隧道）走同源 /comfy_r/<target> 反代（同源免 CORS、自动走系统代理） */
async function adoptServedBase() {
  if (!/^https?:$/.test(location.protocol)) { servedBase = ''; wbServerOk = false; wbComfyProxy = false; return false; }
  try {
    const r = await fetch('/__wb_ping', { cache: 'no-store' });
    if (!r.ok) return false;
    const j = await r.json();
    if (!j || !j.wb) return false;
    wbServerOk = true;
    wbComfyProxy = !!j.comfy_r;
    topbarSync.update({ comfyStartAvailable: !!j.comfy_start });
    servedBase = location.origin + '/comfy';
    const isAuto = comfyMode() === 'local' && comfyIsLocal(cfg.comfy.localBase || cfg.comfy.base);
    if (typeof syncComfySrv === 'function') syncComfySrv();
    else {
      const inp = $('#setComfyBase');
      if (inp && isAuto) inp.value = servedBase;
    }
    return isAuto;
  } catch (e) { return false; }
}
async function comfyFetch(path, opts) {
  return fetch(comfyUrl() + path, Object.assign({}, opts || {}));
}

/* 启动本机不改变当前生图服务或预设。 */
async function onStartComfyClick() {
  const state = topbarSync.getSnapshot();
  if (state.comfyStarting || !state.comfyStartAvailable || state.comfyStatus === 'ok') return;
  topbarSync.update({ comfyStarting: '启动中…' });
  try {
    const r = await fetch('/__wb_comfy_start', {
      method: 'POST', headers: { 'X-WB-Action': 'start-local-comfy' },
      signal: AbortSignal.timeout(100000)
    });
    const result = await r.json();
    if (!r.ok || result.error) throw new Error(result.error || 'HTTP ' + r.status);
    const msg = result.status === 'running' ? 'ComfyUI 已在运行' : 'ComfyUI 已启动';
    if (comfyMode() !== 'local' || comfyUrl() !== servedBase) {
      toast(msg + '，当前连接保持不变', 3200);
      return;
    }
    topbarSync.update({ comfyStarting: '连接中…' });
    const ok = await loadComfyMeta();
    if (comfyMode() !== 'local' || comfyUrl() !== servedBase) return;
    const el = $('#comfyTestMsg');
    el.textContent = comfy.ok ? '已连接' : '未连接';
    el.style.color = comfy.ok ? 'var(--ok)' : 'var(--bad)';
    if (comfyPopOpen()) renderComfyPop(comfy.ok ? 'ok' : 'down');
    if (ok) toast(msg);
    else if (!comfy.ok) toast('本地 ComfyUI 未连接', 4200);
  } catch (e) {
    toast(String(e.message || e), 4800);
  } finally {
    topbarSync.update({ comfyStarting: '' });
  }
}

$('#btnFreeVram').addEventListener('click', async e => {
  if (!comfyUrl()) { openCfx(); $('#setComfyBase').focus(); return; }
  const btn = e.currentTarget;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '提交中…';
  try {
    const r = await comfyFetch('/free', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
      signal: AbortSignal.timeout(15000)
    });
    if (!r.ok) throw new Error((await r.text()) || ('HTTP ' + r.status));
    // /free 只确认收到请求，卸载由 ComfyUI 在当前任务结束后执行。
    btn.textContent = '已提交';
    await sleep(1200);
  } catch (err) {
    toast(err.message || String(err), 4200);
  } finally {
    btn.textContent = label;
    btn.disabled = false;
  }
});
/* ---- 中断：出图途中可以随时掐掉，已出的图全部留着 ---- */
/* 单点说明：
   ① genCtl 记下「当前正在等的那个请求」，点中断就直接 abort，不用干等 12s / 30s 超时；
   ② curPid 记下「已提交给 ComfyUI 的任务号」，中断时顺手把它从队列里删掉，免得白烧显卡；
   ③ genToken 每次开始出图 +1，用来保证 1 秒后的补枪不会误伤用户刚重新发起的任务。 */
let genCtl = null;
let curPid = null;
let genAbort = false;
let genOwner = '';
let genToken = 0;
function abortErr() { const e = new Error('已中断'); e.name = 'UserAbort'; return e; }
function checkAbort() { if (genAbort) throw abortErr(); }
async function comfyFetchTracked(path, opts) {
  const ctl = new AbortController();
  genCtl = ctl;
  try {
    return await fetch(comfyUrl() + path, Object.assign({ signal: ctl.signal }, opts || {}));
  } finally {
    if (genCtl === ctl) genCtl = null;
  }
}
let lastIntr = { t: 0, pid: null };   /* 去重：abortGen 和 catch 往往在同一瞬间各喊一次 */
async function comfyInterrupt(pid) {
  const now = Date.now();
  const key = pid || null;
  if (key === lastIntr.pid && now - lastIntr.t < 1500) return;   /* 同一个任务 1.5s 内只打一次 */
  lastIntr = { t: now, pid: key };
  const token = genToken;
  const post = async (path, body) => {
    try {
      await comfyFetch(path, body === undefined
        ? { method: 'POST' }
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 6000);
    } catch (e) { }
  };
  await post('/interrupt', pid ? { prompt_id: pid } : undefined);  /* 只打断我们这一个；老版本 ComfyUI 不认 prompt_id 会退化成全局中断 */
  if (pid) await post('/queue', { delete: [pid] });                /* 还在排队的话，删掉它 */
  /* 刚提交、ComfyUI 还没开始执行时 /interrupt 抓不到（ComfyUI 自己就是这么设计的），
     1 秒后再补一枪。期间用户要是又点了出图（genToken 变了）就放过。 */
  await sleep(900);
  if (genToken !== token) return;
  await post('/interrupt', pid ? { prompt_id: pid } : undefined);
  if (pid) await post('/queue', { delete: [pid] });
}
function setComfyStatus(text, kind) {
  topbarSync.update({ comfyStatus: kind || 'idle', comfyText: text });
}
async function comfyPing(quiet) {
  try {
    const r = await comfyFetch('/object_info/CheckpointLoaderSimple', {}, 20000);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    comfy.ok = true;
    setComfyStatus('ComfyUI 已连接', 'ok');
    return true;
  } catch (e) {
    comfy.ok = false;
    setComfyStatus('ComfyUI 未连接', 'bad');
    if (!quiet) {
      toast(String((e && e.message) || (e && e.name) || e), 4200);
    }
    return false;
  }
}
/* ---- 连接诊断：区分「服务没起」和「服务在跑但被 CORS 拦」 ---- */
const PROXY_BASE = 'http://127.0.0.1:8199/comfy';
async function comfyDiagnose(base) {
  const b = String(base || comfyUrl()).replace(/\/+$/, '');
  try {
    const r = await fetch(b + '/system_stats', { cache: 'no-store' });
    if (r.ok) return 'ok';
    return 'path';                     // 有 HTTP 响应但不是 /system_stats：地址或前缀不对
  } catch (e) {}
  try {
    await fetch(b + '/system_stats', { mode: 'no-cors', cache: 'no-store' });
    return 'cors';                     // opaque 响应：机器通、浏览器被拦
  } catch (e) { return 'down'; }       // 连 TCP 都没握手：端口没人应答
}
function comfyPopOpen() { return topbarSync.getSnapshot().comfyPopOpen; }
function closeComfyPop() { topbarSync.update({ comfyPopOpen: false }); }
function renderComfyPop(kind) {
  if (!$('#cpAddr') || !$('#cpDiag') || !$('#cpActs') || !$('#cpTip')) return;
  const base = comfyRawUrl();
  $('#cpAddr').textContent = base || '（空）';
  const diag = $('#cpDiag'), acts = $('#cpActs'), tip = $('#cpTip');
  const btn = (act, label, primary) => `<button class="btn mini${primary ? ' go' : ''}" data-act="${act}">${label}</button>`;
  if (kind === 'checking') {
    diag.className = 'cp-diag';
    diag.innerHTML = '<span class="spin"></span> 正在检测…';
    acts.innerHTML = '';
    tip.textContent = '';
    return;
  }
  if (kind === 'ok') {
    diag.className = 'cp-diag ok';
    diag.textContent = '● 已连接，/system_stats 有响应';
    acts.innerHTML = btn('meta', '读取模型列表', true) + btn('retry', '重连') + btn('set', '打开生图配置');
    tip.innerHTML = '底模下拉为空时点「读取模型列表」；服务地址与出图配置见「ComfyUI 生图配置」。';
    return;
  }
  if (kind === 'path') {
    diag.className = 'cp-diag warn';
    diag.innerHTML = '● <b>这个地址有服务，但路径不对</b><br>'
      + '探测 <code>/system_stats</code> 拿到了非 200 的响应。多半是地址少了一段：本地服务要填 '
      + '<code>http://127.0.0.1:8199/comfy</code>，不是裸的 8199。';
    acts.innerHTML = btn('proxy', '改用本地服务 8199', true) + btn('set', '打开生图配置');
    tip.innerHTML = '双击根目录 <code>启动工作台.bat</code> 会自动填好这个地址，通常不用手改。';
    return;
  }
  if (kind === 'cors') {
    const why = location.protocol === 'file:'
      ? '页面是用 file:// 打开的，浏览器一律按跨站处理，所以拿不到数据。'
      : 'ComfyUI 默认只放行 Host 与 Origin 完全一致（含端口）的请求，页面在 ' + location.origin + ' 上，所以被挡。';
    diag.className = 'cp-diag warn';
    diag.innerHTML = '● <b>服务在跑，但浏览器把响应拦了</b><br>这个端口有东西在应答，只是 ComfyUI 没开 CORS 头。' + why;
    acts.innerHTML = btn('proxy', '改用本地服务 8199', true) + btn('retry', '重试直连') + btn('set', '打开生图配置');
    tip.innerHTML = '<b>两条解决方式：</b><br>'
      + '① 双击根目录 <code>启动工作台.bat</code>：由本地服务托管页面并同源转发请求，无需改动 ComfyUI 启动参数。<br>'
      + '② 启动 ComfyUI 时附加参数 <code>--enable-cors-header=*</code> 以开启跨域响应头。';
    return;
  }
  diag.className = 'cp-diag bad';
  diag.innerHTML = '● <b>这个地址没人应答</b><br>端口没开，或者 ComfyUI 还没启动完。';
  acts.innerHTML = btn('retry', '重试', true) + btn('proxy', '试试代理 8199') + btn('set', '打开生图配置');
  tip.innerHTML = '先看 ComfyUI 那个黑窗口最后一行有没有 <code>To see the GUI go to: http://127.0.0.1:8188</code>。'
    + '如果你只起了代理而没起 ComfyUI，8199 也会连不上。';
}
async function openComfyPop() {
  if (!$('#comfyPop')) return;
  topbarSync.update({ comfyPopOpen: true });
  renderComfyPop('checking');
  const kind = await comfyDiagnose();
  renderComfyPop(kind);
  if (kind === 'ok' && !comfy.ok) await comfyPing(true);
  if (kind !== 'ok') { comfy.ok = false; setComfyStatus('ComfyUI 未连接', 'bad'); }
}
function onComfyStatusClick() {
  if (comfyPopOpen()) closeComfyPop(); else openComfyPop();
}
function onCpCloseClick() {
  closeComfyPop();
  $('#comfyStatus')?.focus();
}
async function onComfyAction(act) {
  if (act === 'retry') { await openComfyPop(); return; }
  if (act === 'meta') { closeComfyPop(); const ok = await loadComfyMeta(); toast(ok ? '已读取模型列表' : '读取失败，看「ComfyUI 生图配置」里的提示'); return; }
  if (act === 'set') {
    closeComfyPop();
    if (typeof openCfx === 'function') openCfx();
    else showDrawer('#drawerCfx');
    const row = $('#setComfyBase');
    if (row) setTimeout(() => row.scrollIntoView({ block: 'center' }), 60);
    return;
  }
  if (act === 'proxy') {
    servedBase = ''; cfg.comfy.mode = 'local'; cfg.comfy.localBase = PROXY_BASE; cfg.comfy.base = PROXY_BASE; saveCfg();
    if (typeof syncComfySrv === 'function') syncComfySrv();
    $('#setComfyBase').value = PROXY_BASE;
    renderComfyPop('checking');
    const kind = await comfyDiagnose(PROXY_BASE);
    renderComfyPop(kind);
    if (kind === 'ok') {
      await comfyPing(true);
      const ok = await loadComfyMeta();
      toast(ok ? '已连接代理 (8199)' : '代理可用，但读取模型失败', 3000);
    } else {
      toast('8199 未启动，请先运行「启动工作台.bat」', 4200);
    }
  }
}
document.addEventListener('click', e => {
  if (comfyPopOpen() && !e.target.closest?.('#comfyStatus, #comfyPop')) closeComfyPop();
});

async function objectInfo(node) {
  const r = await comfyFetch('/object_info/' + node, {}, 25000);
  if (!r.ok) throw new Error(node + ' HTTP ' + r.status);
  const d = await r.json();
  return d[node] || null;
}
function familyOf(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('moss_image')) return 'moss';
  if (n.indexOf('anima') >= 0) return 'anima';
  if (n.indexOf('qwen') >= 0) return 'qwen';
  if (n.indexOf('pony') >= 0) return 'pony';
  if (n.indexOf('flux') >= 0) return 'flux';
  if (n.indexOf('sdxl') >= 0) return 'sdxl';
  return 'generic';
}
function pickForFamily(list, family, kind) {
  let best = '', bestScore = -1e9;
  (list || []).forEach(name => {
    const n = String(name).toLowerCase();
    let sc = 0;
    if (family === 'moss') {
      if (kind === 'clip' ? n.includes('qwen3.5_9b') : n.includes('flux2-vae')) sc += 8;
    } else if (family === 'anima') {
      if (kind === 'clip') {
        if (n.indexOf('qwen_3') >= 0 || n.indexOf('06b') >= 0) sc += 8;
        if (n.indexOf('pe_') >= 0) sc -= 8;
        if (n.indexOf('qwen_image_2.1') >= 0) sc -= 4;
        if (n.indexOf('t2i') >= 0) sc += 2;
        if (n.indexOf('base') >= 0) sc += 1;
      } else {
        if (n.indexOf('qwen_image_vae') >= 0) sc += 6;
        if (n.indexOf('2.1_vae') >= 0) sc -= 5;
      }
    } else if (family === 'qwen') {
      if (kind === 'clip') {
        if (n.indexOf('pe_t2i') >= 0) sc += 8;
        if (n.indexOf('2.1') >= 0) sc += 3;
        if (n.indexOf('qwen3vl') >= 0) sc -= 3;
      } else {
        if (n.indexOf('2.1_vae') >= 0) sc += 6;
        if (n.indexOf('qwen_image_vae') >= 0) sc += 1;
      }
    }
    sc -= n.length * 0.01;
    if (sc > bestScore) { bestScore = sc; best = name; }
  });
  return best;
}

/* ---- CKPT 兼容：models/checkpoints 里塞的不一定是完整模型 ----
   Anima 那批（anima_turboV11 / miaomiaoHarem_anima14,16 / miaomiaoRealskin_anima13）
   其实只是纯 DiT 权重：685 个张量，前缀只有 model. 或 net.，既没有文本编码器也没有 VAE。
   用 CheckpointLoaderSimple 加载时它的 CLIP / VAE 两个输出都是 None，出图必报
   「clip input is invalid: None」——这就是「换成红框里那些 CKPT 底模不支持」的根因。
   解法不是禁用它们，而是**按需补挂 CLIPLoader + VAELoader**（模型仍从 CKPT 出，文本编码和
   VAE 用面板里那套），已在本机 miaomiaoHarem_anima14 / anima_turboV11 上实测出图成功。
   判据两级：① 本地服务读 safetensors 文件头（准，只读几 KB）② 服务没起就按模型名（Anima 系一律当纯权重）。 */
function ckptInfo(name) { return (comfy.ckptInfo && comfy.ckptInfo[String(name || '')]) || null; }
function ckptSplit(name) {
  const i = ckptInfo(name);
  if (i) return { clip: i.clip === false, vae: i.vae === false, known: true };
  const anima = familyOf(name) === 'anima';    /* 猜的：Anima 的 ckpt 全是纯权重 */
  return { clip: anima, vae: anima, known: false };
}
async function ckptProbeOne(name) {
  try {
    const r = await fetch(svcBase() + '/__wb_ckptinfo?dir=checkpoints&name=' + encodeURIComponent(name),
      { cache: 'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    if (!j || !j.ok) return null;
    comfy.ckptInfo[name] = { clip: !!j.clip, vae: !!j.vae, keys: +j.keys || 0, prefix: String(j.prefix || '') };
    return comfy.ckptInfo[name];
  } catch (e) { return null; }
}
async function ckptProbe(names) {
  const list = (names || []).filter(n => n && !ckptInfo(n));
  if (!list.length) return;
  await Promise.all(list.map(ckptProbeOne));
}
/* 生图配置「现况」中的底模 + CLIP/VAE 摘要 */
function usageText(m) {
  m = m || selMode();
  if (m.detail) return CFX_MOSS31_LABEL + ' · ' + CFX_MOSS31_BASE + ' + ' + CFX_MOSS31_SFT;
  if (m.mode !== 'ckpt') return `UNET：${m.name} + ${cfg.comfy.clip || '?'} + ${cfg.comfy.vae || '?'}`;
  const sp = ckptSplit(m.name), need = [];
  if (sp.clip) need.push('CLIP ' + (cfg.comfy.clip || '?'));
  if (sp.vae) need.push('VAE ' + (cfg.comfy.vae || '?'));
  return need.length
    ? `CKPT：${m.name}（文件里没自带 CLIP/VAE，改用 ${need.join(' + ')}）`
    : `CKPT：${m.name}（自带 CLIP/VAE）`;
}
/* 选定底模后把 CLIP/VAE 定下来：空的或不在服务端清单里就按模型家族挑一个 */
async function resolveClipVae(name) {
  const [c, v] = await Promise.all([objectInfo('CLIPLoader'), objectInfo('VAELoader')]);
  const clips = ((((c || {}).input || {}).required || {}).clip_name || [])[0] || [];
  const vaes = ((((v || {}).input || {}).required || {}).vae_name || [])[0] || [];
  const types = ((((c || {}).input || {}).required || {}).type || [])[0] || [];
  if (clips.length) comfy.clips = clips;
  const fam = familyOf(name);
  if (cfg.comfy.clip && clips.length && clips.indexOf(cfg.comfy.clip) < 0) {
    const wantSlash = String(cfg.comfy.clip).replace(/\\/g, '/');
    const hit = clips.find(x => String(x).replace(/\\/g, '/') === wantSlash);
    if (hit) cfg.comfy.clip = hit;
  }
  if (!cfg.comfy.clip || clips.indexOf(cfg.comfy.clip) < 0) cfg.comfy.clip = pickForFamily(clips, fam, 'clip') || clips[0] || '';
  if (!cfg.comfy.vae || vaes.indexOf(cfg.comfy.vae) < 0) cfg.comfy.vae = pickForFamily(vaes, fam, 'vae') || vaes[0] || '';
  cfg.comfy.clipType = (types.indexOf(cfg.comfy.clipType) >= 0) ? cfg.comfy.clipType : (types[0] || 'qwen_image');
  renderClipSelects();
  return true;
}
/* 只换了底模下拉时走这条：体检 + 定 CLIP/VAE + 刷新那行现况，不整份重读模型列表 */
async function applyModelSel() {
  const wantSel = cfg.comfy.sel;
  const wantPreset = cfg.cfx && cfg.cfx.current;
  const m = selMode();
  if (m.mode === 'ckpt') await ckptProbe([m.name]);
  if (cfg.comfy.sel !== wantSel || (cfg.cfx && cfg.cfx.current) !== wantPreset) return false;
  const sp = m.mode === 'ckpt' ? ckptSplit(m.name) : { clip: true, vae: true };
  if (sp.clip || sp.vae) {
    try { await resolveClipVae(m.name); } catch (e) { }
  }
  if (cfg.comfy.sel !== wantSel || (cfg.cfx && cfg.cfx.current) !== wantPreset) return false;
  saveCfg();
  try { renderCfxStat(); } catch (e) { }
  return true;
}
function fillSelect(sel, list, cur) {
  if (!sel) return cur;
  sel.innerHTML = (list || []).map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('') || '<option value="">（空）</option>';
  if (cur && list.indexOf(cur) >= 0) sel.value = cur;
  else if (list && list.length) sel.value = list[0];
  return sel.value;
}
function selMode(sel = cfg.comfy.sel) {
  if (sel === CFX_MOSS31_SEL) return { mode: 'unet', name: CFX_MOSS31_BASE, detail: true };
  const s = String(sel || '');
  return { mode: s.slice(0, s.indexOf(':')) || 'ckpt', name: s.slice(s.indexOf(':') + 1) };
}
function modelOptLabel(val) {
  if (val === CFX_MOSS31_SEL) return CFX_MOSS31_LABEL;
  const s = String(val || '');
  if (s.indexOf('unet:') === 0) return 'UNET · ' + s.slice(5);
  if (s.indexOf('ckpt:') === 0) return 'CKPT · ' + s.slice(5);
  return s;
}
/* 组合仅供内置 MOSS 图选择，服务端原始模型清单保持不变。 */
function cfxMossChoices(list) {
  const names = new Set(list.map(o => o.value.replaceAll('\\', '/')));
  if ([CFX_MOSS31_BASE, CFX_MOSS31_SFT].every(n => names.has('unet:' + n.replaceAll('\\', '/')))) {
    list.push({ value: CFX_MOSS31_SEL, label: CFX_MOSS31_LABEL });
  }
  return list;
}
/* 底模下拉同步：左栏 #ckpt 与生图配置 #cfxModel 共用同一份清单与当前值 */
function renderModelSelects() {
  const cur = String(cfg.comfy.sel || '');
  const base = Array.isArray(comfy.models) ? comfy.models.slice() : [];
  if (cfg.comfy.arch === 'mossSft' && !(cfg.comfy.workflow || '').trim()) cfxMossChoices(base);
  let picked = cur;
  if (cur) {
    const exact = base.find(o => o.value === cur);
    const wantSlash = cur.replace(/\\/g, '/');
    const hit = exact || base.find(o => o.value.replace(/\\/g, '/') === wantSlash);
    if (hit) {
      picked = hit.value;
      if (hit.value !== cfg.comfy.sel) cfg.comfy.sel = hit.value;
    } else {
      base.unshift({ value: cur, label: modelOptLabel(cur) });
    }
  }
  const html = base.length
    ? base.map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')
    : '<option value="">（未读取）</option>';
  ['#ckpt', '#cfxModel'].forEach(id => {
    const el = $(id);
    if (!el) return;
    el.innerHTML = html;
    if (picked) el.value = picked;
  });
}
/* CLIP 下拉同步：左栏 #clip 与生图配置 #cfxClip 共用同一份清单与当前值 */
function renderClipSelects() {
  const cur = String(cfg.comfy.clip || '');
  const base = Array.isArray(comfy.clips) ? comfy.clips.slice() : [];
  let picked = cur;
  if (cur) {
    const exact = base.find(n => n === cur);
    const wantSlash = cur.replace(/\\/g, '/');
    const hit = exact || base.find(n => String(n).replace(/\\/g, '/') === wantSlash);
    if (hit) {
      picked = hit;
      if (hit !== cfg.comfy.clip) cfg.comfy.clip = hit;
    } else {
      base.unshift(cur);
    }
  }
  const html = base.length
    ? base.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('')
    : '<option value="">（未读取）</option>';
  ['#clip', '#cfxClip'].forEach(id => {
    const el = $(id);
    if (!el) return;
    el.innerHTML = html;
    if (picked) el.value = picked;
  });
}
async function loadComfyMeta() {
  const ping = await comfyPing(true);
  if (!ping) return false;
  enumCache.clear();
  try {
    const opts = [];   // {value, label}
    // 并行拉取底模 / CKPT / CLIP / 采样器 / LoRA（云端隧道下减少串行往返耗时）
    const safeInfo = node => objectInfo(node).catch(() => null);
    const [u, ck, cl, ks, lo] = await Promise.all([
      safeInfo('UNETLoader'),
      safeInfo('CheckpointLoaderSimple'),
      safeInfo('CLIPLoader'),
      safeInfo('KSampler'),
      safeInfo('LoraLoader')
    ]);
    const unets = ((((u || {}).input || {}).required || {}).unet_name || [])[0] || [];
    unets.forEach(n => opts.push({ value: 'unet:' + n, label: 'UNET · ' + n }));
    const ckpts = ((((ck || {}).input || {}).required || {}).ckpt_name || [])[0] || [];
    ckpts.forEach(n => opts.push({ value: 'ckpt:' + n, label: 'CKPT · ' + n }));
    if (!opts.length) throw new Error('没有任何模型');
    comfy.models = opts;
    comfy.clips = ((((cl || {}).input || {}).required || {}).clip_name || [])[0] || [];

    /* CKPT 里常混着「只有权重」的文件（本机 Anima 那批就是），先体检一遍。
       结果只记内存：换了文件重读一次就自动更新，不会留旧结论。远端云端没有本地文件，跳过。 */
    if (ckpts.length && !comfyIsRemote(comfyRawUrl())) await ckptProbe(ckpts);

    // 默认选：优先精确命中；其次按斜杠归一匹配（Windows \ ↔ Linux /）；最后按 anima/unet/首项回落
    if (cfg.comfy.sel && !opts.some(o => o.value === cfg.comfy.sel)) {
      const wantSlash = String(cfg.comfy.sel).replace(/\\/g, '/');
      const hit = opts.find(o => o.value.replace(/\\/g, '/') === wantSlash);
      if (hit) cfg.comfy.sel = hit.value;
    }
    if (cfg.comfy.sel !== CFX_MOSS31_SEL && (!cfg.comfy.sel || !opts.some(o => o.value === cfg.comfy.sel))) {
      const prefer = (cfg.comfy.arch === 'mossSft' && opts.find(o => /^unet:.*moss_image_sft/i.test(o.value)))
        || opts.find(o => o.value.indexOf('unet:') === 0 && /aesthetic/i.test(o.value) && /anima/i.test(o.value))
        || opts.find(o => o.value.indexOf('unet:') === 0 && /anima/i.test(o.value))
        || opts.find(o => o.value.indexOf('unet:') === 0)
        || opts[0];
      cfg.comfy.sel = prefer.value;
    }
    renderModelSelects();

    /* 挑 CLIP/VAE：UNET 模式一定要；CKPT 模式下只有「文件里没自带」时才要（见 ckptSplit） */
    const m = selMode();
    const sp = m.mode === 'unet' ? { clip: true, vae: true } : ckptSplit(m.name);
    if (sp.clip || sp.vae) await resolveClipVae(m.name);
    else renderClipSelects();
    // 采样器
    const req = ((ks || {}).input || {}).required || {};
    comfy.samplers = (req.sampler_name && req.sampler_name[0]) || [];
    comfy.scheds = (req.scheduler && req.scheduler[0]) || [];
    fillSelect($('#setSampler'), comfy.samplers, cfg.comfy.sampler);
    fillSelect($('#setSched'), comfy.scheds, cfg.comfy.scheduler);
    if (comfy.samplers.length) cfg.comfy.sampler = $('#setSampler').value;
    if (comfy.scheds.length) cfg.comfy.scheduler = $('#setSched').value;
    // LoRA
    const lreq = ((lo || {}).input || {}).required || {};
    comfy.loras = (lreq.lora_name && lreq.lora_name[0]) || [];
    renderLoraPicker();
    if (typeof renderCharLoraPicker === 'function') renderCharLoraPicker();
    if (typeof cmRenderCharLoraPicker === 'function') cmRenderCharLoraPicker();
    // 自动探测只更新内存和下拉框，手选模型时由 onModelPick 等事件保存。
    try { renderCfxStat(); } catch (e) { }
    return true;
  } catch (e) {
    toast(String((e && e.message) || e));
    return false;
  }
}

function currentSize() {
  const { w, h } = cfg.params;
  return { w, h };
}
function defWorkflow(pos, neg, seed, batch, opts, profile = cfg) {
  /* MOSS-SFT 是另一套架构（Flux2 latent + AuraFlow shift + 可选 SLG），不走下面这条 Anima 链 */
  if (profile.comfy.arch === 'mossSft') return cfxMossSftGraph(pos, neg, seed, batch, opts, profile);
  /* batch 由调用方指定：逐张出图时固定 1，别再读全局张数，否则一张任务又出 N 张 */
  const m = selMode(profile.comfy.sel);
  const unet = m.mode === 'unet';
  const wf = {};
  let clipRef = ['4', 1], vaeRef = ['4', 2];
  if (unet) {
    wf['4'] = { class_type: 'UNETLoader', inputs: { unet_name: m.name || '', weight_dtype: 'default' } };
    wf['11'] = { class_type: 'CLIPLoader', inputs: { clip_name: profile.comfy.clip || '', type: profile.comfy.clipType || 'qwen_image' } };
    wf['12'] = { class_type: 'VAELoader', inputs: { vae_name: profile.comfy.vae || '' } };
    clipRef = ['11', 0]; vaeRef = ['12', 0];
  } else {
    wf['4'] = { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: m.name || '' } };
    /* 纯权重的 checkpoint（没有 CLIP/VAE）必须另外挂上这两个，否则 CLIPTextEncode 拿到 None、
       VAEDecode 也没 VAE —— 也就是那句「clip input is invalid: None」。自带 CLIP/VAE 的完整
       checkpoint 走原来的路（用 4 号节点的 1/2 号输出），不多加节点。 */
    const sp = ckptSplit(m.name);
    if (sp.clip) {
      wf['11'] = { class_type: 'CLIPLoader', inputs: { clip_name: profile.comfy.clip || '', type: profile.comfy.clipType || 'qwen_image' } };
      clipRef = ['11', 0];
    }
    if (sp.vae) {
      wf['12'] = { class_type: 'VAELoader', inputs: { vae_name: profile.comfy.vae || '' } };
      vaeRef = ['12', 0];
    }
  }
  const sz = (opts && +opts.w > 0 && +opts.h > 0)
    ? { w: Math.max(1, Math.round(+opts.w)), h: Math.max(1, Math.round(+opts.h)) }
    : currentSize();
  let modelRef = ['4', 0];
  // LoRA 链（off=true 的条目留在栈里但不进图：不加载文件、不计入链，等于「暂时关掉」）
  const cl = (opts && opts.skipCharLora) ? null
    : (opts && opts.charLora !== undefined ? opts.charLora
      : (typeof charLoraActive === 'function' ? charLoraActive() : null));
  const clKey = cl ? String(cl.name).replace(/\\/g, '/').toLowerCase() : '';
  (profile.comfy.loras || []).filter(l => l && l.name && !l.off && (!clKey || String(l.name).replace(/\\/g, '/').toLowerCase() !== clKey)).forEach((l, i) => {
    const id = 'lora' + i;
    /* l.c 可选＝文本编码器强度（WeiLin LoraStack 的 text_encoder_weight）。
       不写就沿用 w，和以前一致；从工作流搬过来的 LoRA 带 c=1，保持原图手感。 */
    const wm = (l.w != null && l.w !== '' && Number.isFinite(+l.w)) ? +l.w : 1;
    const wc = (l.c === 0 || (l.c != null && l.c !== '' && Number.isFinite(+l.c))) ? +l.c : wm;
    wf[id] = { class_type: 'LoraLoader', inputs: {
      lora_name: l.name, strength_model: wm,
      strength_clip: wc,
      model: modelRef, clip: clipRef } };
    modelRef = [id, 0]; clipRef = [id, 1];
  });
  if (cl) {
    wf.charLora = { class_type: 'LoraLoader', inputs: {
      lora_name: cl.name, strength_model: cl.w, strength_clip: cl.w,
      model: modelRef, clip: clipRef } };
    modelRef = ['charLora', 0]; clipRef = ['charLora', 1];
  }
  wf['3'] = { class_type: 'KSampler', inputs: {
    seed: seed, steps: (+profile.params.steps >= 1 ? +profile.params.steps : 28),
    cfg: (profile.params.cfg !== '' && profile.params.cfg != null && Number.isFinite(+profile.params.cfg) && +profile.params.cfg >= 0) ? +profile.params.cfg : 7,
    sampler_name: profile.comfy.sampler || 'euler_ancestral', scheduler: profile.comfy.scheduler || 'normal',
    denoise: 1, model: modelRef, positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } };
  wf['5'] = { class_type: 'EmptyLatentImage', inputs: { width: sz.w, height: sz.h, batch_size: Math.max(1, Math.min(8, +(batch || 1))) } };
  wf['6'] = { class_type: 'CLIPTextEncode', inputs: { text: pos, clip: clipRef } };
  wf['7'] = { class_type: 'CLIPTextEncode', inputs: { text: neg, clip: clipRef } };
  wf['8'] = { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: vaeRef } };
  wf['9'] = { class_type: 'SaveImage', inputs: { filename_prefix: 'wb_v2', images: ['8', 0] } };
  cfxAppendPass2(wf, profile, '3', '9');
  return wf;
}
/* 图里若带「放大链」，那颗 1 步采样器（SeedVR2 用）的 steps/cfg/采样器是算法固定的（1 步 / cfg1 / euler），
   跟面板上的出图参数无关；面板参数灌进去会跑歪（还慢十倍）。判据：顺着 model 线往上找，
   落在 unet_name 带 seedvr 的 UNETLoader 上。内置预设已不含放大段，这条逻辑留给用户自贴的放大图。 */
function cfxIsSeedvrSampler(out, id) {
  let ref = ((out[id] || {}).inputs || {}).model;
  for (let d = 0; d < 6 && Array.isArray(ref); d++) {
    const m = out[ref[0]];
    if (!m) return false;
    const cls = String(m.class_type || '');
    if (/^UNETLoader$/.test(cls)) return /seedvr/i.test(String((m.inputs || {}).unet_name || ''));
    if (/checkpointloader/i.test(cls)) return false;
    ref = (m.inputs || {}).model;
  }
  return false;
}
function cfxIsUpscaleSampler(out, id) {
  if (id === 'p2_sample' && cfxHasPass2(out)) return true;
  const inp = (out[id] || {}).inputs || {};
  /* 两段式精修：denoise < 1 且 latent 来自潜空间放大，或来自「VAEDecode → 像素放大 → VAEEncode」链路 = 第二段重绘，参数由图里写死 */
  const lat = inp.latent_image;
  if (Array.isArray(lat) && +inp.denoise < 1) {
    const src = out[lat[0]];
    const cls = src && String(src.class_type || '');
    if (/^(LatentUpscaleBy|LatentUpscale)$/.test(cls || '')) return true;
    if (/^VAEEncode/i.test(cls || '')) {
      let ref = (src.inputs || {}).pixels, sawScale = false;
      for (let d = 0; d < 8 && Array.isArray(ref); d++) {
        const n = out[ref[0]];
        if (!n) break;
        const c = String(n.class_type || '');
        if (/^(ImageScale|ImageScaleBy|ImageUpscaleWithModel)$/.test(c)) sawScale = true;
        if (/^VAEDecode/i.test(c)) return sawScale;
        const ni = n.inputs || {};
        ref = Array.isArray(ni.image) ? ni.image : (Array.isArray(ni.images) ? ni.images : null);
      }
    }
  }
  return cfxIsSeedvrSampler(out, id);
}
function findTextNode(wf, linkId, depth) {
  if (!linkId || depth > 6) return null;
  const node = wf[linkId[0]];
  if (!node || !node.inputs) return null;
  if (typeof node.inputs.text === 'string') return node;
  const keys = ['clip', 'model', 'positive', 'negative', 'conditioning'];
  for (const k of keys) {
    if (Array.isArray(node.inputs[k])) {
      const r = findTextNode(wf, node.inputs[k], depth + 1);
      if (r) return r;
    }
  }
  return null;
}
/* 内置图写入自定义框后，保留独立的 K2 模型、采样参数与负向置零。 */
function cfxHasK2Stage(wf) {
  return wf.k2_sample?.class_type === 'KSamplerAdvanced' && wf.k2_clip?.inputs?.type === 'krea2';
}
function cfxHasPass2(wf) {
  return wf?.p2_sample?.class_type === 'KSampler' && wf.p2_encode?.class_type === 'VAEEncode'
    && wf.p2_scale?.class_type === 'ImageScaleBy' && wf.p2_decode?.class_type === 'VAEDecode';
}
/* 历史和 PNG 用实际提交的图还原参数，避免任务排队时切换预设串进记录。 */
function cfxSlgFromNode(node) {
  if (node?.class_type !== 'SkipLayerGuidanceDiTSimple') return 0;
  const { single_layers, start_percent, end_percent } = node.inputs || {};
  if (single_layers === '22' && start_percent === 0 && [0.5, 1].includes(end_percent)) return end_percent;
  return cfxSlgValue({ layer: single_layers, start: start_percent * 100, end: end_percent * 100 });
}
function cfxPass2Meta(wf) {
  if (!cfxHasPass2(wf)) {
    const meta = wf?.['9']?._meta?.wbDirectSlg ? { directSlg: cfxSlgFromNode(wf['5']) } : {};
    if (wf?.['1']?._meta?.wbMossDetail) meta.base = CFX_MOSS31_SEL;
    return meta;
  }
  const moss = wf['8']?.class_type === 'EmptyFlux2LatentImage';
  const first = wf[moss ? '9' : '3']?.inputs;
  const model = n => n?._meta?.wbMossDetail ? CFX_MOSS31_SEL
    : n?.inputs?.unet_name ? 'unet:' + n.inputs.unet_name
    : n?.inputs?.ckpt_name ? 'ckpt:' + n.inputs.ckpt_name : '';
  const s = wf.p2_sample.inputs, flags = wf.p2_sample._meta || {}, scale = wf.p2_scale.inputs;
  if (!s || !first || !scale) return {};
  const base = model(wf[moss ? '1' : '4']);
  const p = {
    enabled: true, saveFirst: !!wf.p2_first, sel: model(wf.p2_model) || (flags.followModel === false ? base : ''),
    steps: s.steps, cfg: s.cfg, denoise: s.denoise, seed: flags.followSeed ? '' : s.seed,
    sampler: flags.followSampler ? '' : s.sampler_name, scheduler: flags.followScheduler ? '' : s.scheduler,
    method: scale.upscale_method, scale: scale.scale_by,
    firstShift: wf['2']?.inputs?.shift, firstSlg: cfxSlgFromNode(wf['5']),
    shift: flags.followShift ? '' : (wf.p2_flow || wf['2'])?.inputs?.shift,
    slg: flags.followSlg ? '' : cfxSlgFromNode(wf.p2_flow ? wf.p2_slg : wf['5'])
  };
  return { pass2: cfxPass2Config({ pass2: p }), pass2Moss: moss,
    base, sampler: first.sampler_name, scheduler: first.scheduler };
}
function injectWorkflow(wf, o, profile = cfg) {
  const out = JSON.parse(JSON.stringify(wf));
  let samplerId = null;
  Object.keys(out).forEach(id => {
    const n = out[id];
    if (!n || !/KSampler/i.test(n.class_type || '')) return;
    /* Flux2/MOSS 图里那颗 KSamplerSelect 只是「报个采样器名」的空壳，会被 /KSampler/i 误伤，
       面板参数灌进去等于白改（真正的步数/CFG 在 Flux2Scheduler / CFGGuider 上） */
    if (/KSamplerSelect/i.test(n.class_type || '')) return;
    if (id === 'k2_sample' && cfxHasK2Stage(out)) {
      if (o.seed != null) n.inputs.noise_seed = o.seed;
      const pt = findTextNode(out, n.inputs.positive, 0);
      if (pt) pt.inputs.text = o.pos;
      return;
    }
    if (id === 'p2_sample' && cfxHasPass2(out)) {
      if (n._meta?.followSeed && o.seed != null) n.inputs.seed = o.seed;
      if (n._meta?.followSampler && o.sampler) n.inputs.sampler_name = o.sampler;
      if (n._meta?.followScheduler && o.scheduler) n.inputs.scheduler = o.scheduler;
      return;
    }
    if (cfxIsUpscaleSampler(out, id)) return;   /* 放大段那颗固定参数，别动 */
    samplerId = id;
    const inp = n.inputs || {};
    if (o.seed != null && 'seed' in inp) inp.seed = o.seed;
    if ('steps' in inp) inp.steps = o.steps;
    if ('cfg' in inp) inp.cfg = o.cfg;
    if ('sampler_name' in inp) inp.sampler_name = o.sampler;
    if ('scheduler' in inp) inp.scheduler = o.scheduler;
    if ('denoise' in inp) inp.denoise = 1;
    const pt = findTextNode(out, inp.positive, 0);
    if (pt) pt.inputs.text = o.pos;
    const nt = findTextNode(out, inp.negative, 0);
    if (nt) nt.inputs.text = o.neg;
  });
  /* Flux2 / MOSS 系工作流没有 KSampler，上面那圈一个节点都改不到：
     步数在 Flux2Scheduler（或 BasicScheduler）、CFG 与提示词在 CFGGuider、种子在 RandomNoise。
     尺寸由下面那圈 width/height 处理（EmptyFlux2LatentImage 和 Flux2Scheduler 都带这两个字段）。 */
  cfxInjectFlux2(out, o);
  Object.keys(out).forEach(id => {
    const n = out[id] || {};
    const inp = n.inputs || {};
    if ('width' in inp && 'height' in inp) { inp.width = o.w; inp.height = o.h; if ('batch_size' in inp) inp.batch_size = o.batch; }
    if ('batch_size' in inp && 'width' in inp) inp.batch_size = o.batch;
  });
  cfxSyncModelNode(out, profile);
  cfxInjectCharLora(out, o && o.charLora !== undefined ? o.charLora : undefined);
  return out;
}
/* Flux2/MOSS 参数注入：只碰这四类节点，别的图原样返回。
   KaSamplerSelect 不动——面板采样器下拉是给 KSampler 用的枚举，MOSS 认 euler，别跟着面板漂。 */
function cfxInjectFlux2(out, o) {
  let n = 0;
  Object.keys(out).forEach(id => {
    const node = out[id] || {};
    const inp = node.inputs || {};
    const cls = String(node.class_type || '');
    if (/^(Flux2Scheduler|BasicScheduler)$/.test(cls)) {
      if ('steps' in inp) { inp.steps = o.steps; n++; }
      if ('denoise' in inp) inp.denoise = 1;
    }
    if (/^CFGGuider$/.test(cls)) {
      if ('cfg' in inp) inp.cfg = o.cfg;
      const pt = findTextNode(out, inp.positive, 0);
      if (pt) pt.inputs.text = o.pos;
      const nt = findTextNode(out, inp.negative, 0);
      if (nt) nt.inputs.text = o.neg;
      n++;
    }
    if (/^RandomNoise$/.test(cls) && 'noise_seed' in inp) { inp.noise_seed = o.seed; n++; }
  });
  return n;
}
/* 自定义工作流里的底模：原来 injectWorkflow 一个字都不动 unet_name / ckpt_name，
   于是「换了底模还是出老模型的图」。现在同类型节点跟着下拉框走（占位符 %MODEL_NAME% 也等价），
   类型对不上就不强改——那种情况由生图配置里的「现况」那行点名提示。 */
function cfxSyncModelNode(out, profile = cfg) {
  const ms = selMode(profile.comfy.sel);
  if (!ms.name) return;
  const mergedInputs = new Set();
  for (const n of Object.values(out)) {
    if (n?.class_type !== 'ModelMergeMOSSImage' || !n._meta?.wbMossDetail) continue;
    mergedInputs.add(n.inputs?.model1?.[0]);
    mergedInputs.add(n.inputs?.model2?.[0]);
  }
  Object.keys(out).forEach(id => {
    if (mergedInputs.has(id)) return;
    if ((id === 'k2_model' || id === 'k2_clip') && cfxHasK2Stage(out)) return;
    if (id === 'p2_model' && cfxHasPass2(out)) return;
    const n = out[id] || {};
    const inp = n.inputs || {};
    const cls = String(n.class_type || '');
    if (ms.mode === 'unet' && /^UNETLoader$/.test(cls) && 'unet_name' in inp) inp.unet_name = ms.name;
    if (ms.mode === 'ckpt' && /^CheckpointLoaderSimple$/.test(cls) && 'ckpt_name' in inp) inp.ckpt_name = ms.name;
    if (/^CLIPLoader$/.test(cls) && 'clip_name' in inp && profile.comfy.clip) inp.clip_name = profile.comfy.clip;
  });
  cfxPatchCkptClipVae(out, profile);
}
/* 自定义工作流选的是「只有权重」的 CKPT：图里如果拿 4 号节点的 CLIP/VAE 输出，就补两个加载节点
   并把那几根线改过来。只在真有线指向它时才动手，自带 CLIPLoader 的图一张节点都不多。 */
function cfxPatchCkptClipVae(out, profile = cfg) {
  const ms = selMode(profile.comfy.sel);
  if (ms.mode !== 'ckpt') return 0;
  const sp = ckptSplit(ms.name);
  if (!sp.clip && !sp.vae) return 0;
  let id4 = null;
  Object.keys(out).forEach(id => {
    if (/^CheckpointLoaderSimple$/.test(String((out[id] || {}).class_type || ''))) id4 = id4 || id;
  });
  if (!id4) return 0;
  const isRef = (v, slot) => Array.isArray(v) && String(v[0]) === String(id4) && +v[1] === slot;
  let useClip = false, useVae = false;
  Object.keys(out).forEach(id => {
    const inp = (out[id] || {}).inputs || {};
    Object.keys(inp).forEach(k => { if (isRef(inp[k], 1)) useClip = true; if (isRef(inp[k], 2)) useVae = true; });
  });
  const ids = new Set(Object.keys(out));
  const free = p => { let i = 0, s = p; while (ids.has(s)) { i++; s = p + i; } ids.add(s); return s; };
  const cId = useClip ? free('wbClip') : '', vId = useVae ? free('wbVae') : '';
  if (cId) out[cId] = { class_type: 'CLIPLoader', inputs: { clip_name: profile.comfy.clip || '', type: profile.comfy.clipType || 'qwen_image' } };
  if (vId) out[vId] = { class_type: 'VAELoader', inputs: { vae_name: profile.comfy.vae || '' } };
  Object.keys(out).forEach(id => {
    const inp = (out[id] || {}).inputs || {};
    Object.keys(inp).forEach(k => {
      if (cId && isRef(inp[k], 1)) inp[k] = [cId, 0];
      if (vId && isRef(inp[k], 2)) inp[k] = [vId, 0];
    });
  });
  return (cId ? 1 : 0) + (vId ? 1 : 0);
}
/* 全局角色 LoRA 注入（自定义工作流用）：不跟生图预设走，配置了就对所有预设生效。
   已存在同名 LoRA 节点时只同步权重不重复挂；否则插在非 SeedVR2 采样器/Guider 前（两段精修二段一并接入），
   能唯一回溯到文本编码 clip 时用 LoraLoader 同步作用于 model+clip，否则退回 LoraLoaderModelOnly。 */
function cfxInjectCharLora(out, clOverride) {
  if (!out || typeof out !== 'object') return 0;
  const cl = clOverride !== undefined
    ? clOverride
    : (typeof charLoraActive === 'function' ? charLoraActive() : null);
  if (!cl) return 0;
  const wantKey = String(cl.name).replace(/\\/g, '/').toLowerCase();
  const ids = Object.keys(out);
  let updated = 0;
  ids.forEach(id => {
    const nd = out[id];
    if (!nd || !nd.inputs) return;
    const cls = String(nd.class_type || '');
    if (/^LoraLoader/i.test(cls) && typeof nd.inputs.lora_name === 'string'
        && nd.inputs.lora_name.replace(/\\/g, '/').toLowerCase() === wantKey) {
      nd.inputs.strength_model = cl.w;
      if ('strength_clip' in nd.inputs) nd.inputs.strength_clip = cl.w;
      updated++;
    }
  });
  if (updated) return updated;

  const used = new Set(ids);
  const free = p => { let i = 0, s = p; while (used.has(s)) { i++; s = p + i; } used.add(s); return s; };

  const pickTargets = re => ids.filter(id => {
    if (id === 'k2_sample' && cfxHasK2Stage(out)) return false;
    const nd = out[id];
    if (!nd || !nd.inputs || !Array.isArray(nd.inputs.model)) return false;
    const cls = String(nd.class_type || '');
    if (!re.test(cls) || /KSamplerSelect/i.test(cls) || cfxIsSeedvrSampler(out, id)) return false;
    return true;
  });
  const collectClipUsers = (link, found, seen, depth, wired) => {
    if (!Array.isArray(link) || depth > 8) return;
    const nid = String(link[0]);
    if (seen.has(nid)) return;
    seen.add(nid);
    const nd = out[nid];
    if (!nd || !nd.inputs) return;
    if (Array.isArray(nd.inputs.clip)) {
      if (!wired.has(nid)) found.add(nid);
      return;
    }
    ['positive', 'negative', 'conditioning', 'conditioning_1', 'conditioning_2', 'conditioning_to', 'conditioning_from'].forEach(k => {
      if (Array.isArray(nd.inputs[k])) collectClipUsers(nd.inputs[k], found, seen, depth + 1, wired);
    });
  };
  const reachesAny = (startId, forbidSet) => {
    const vis = new Set(), stk = [String(startId)];
    while (stk.length) {
      const cur = stk.pop();
      if (forbidSet.has(cur)) return true;
      if (vis.has(cur)) continue;
      vis.add(cur);
      const inp = (out[cur] && out[cur].inputs) || {};
      Object.keys(inp).forEach(k => {
        const v = inp[k];
        if (Array.isArray(v) && v.length >= 1) stk.push(String(v[0]));
      });
    }
    return false;
  };
  let targets = pickTargets(/^(?:KSampler|KSamplerAdvanced|SamplerCustom|CFGGuider|BasicGuider|DualCFGGuider)$/i);
  if (!targets.length) targets = pickTargets(/Sampler|Guider/i);
  if (targets.length) {
    const groups = new Map();
    targets.forEach(id => {
      const src = out[id].inputs.model;
      const k = JSON.stringify(src);
      if (!groups.has(k)) groups.set(k, { src, ids: [] });
      groups.get(k).ids.push(id);
    });
    const wiredClip = new Set();
    groups.forEach(({ src, ids: gIds }) => {
      const nid = free('charLora');
      const clipUsers = new Set(), seen = new Set();
      gIds.forEach(tid => {
        const ti = (out[tid] && out[tid].inputs) || {};
        ['positive', 'negative', 'conditioning'].forEach(k => collectClipUsers(ti[k], clipUsers, seen, 0, wiredClip));
      });
      const clipSrcs = new Map();
      clipUsers.forEach(cid => {
        const cs = out[cid].inputs.clip;
        clipSrcs.set(JSON.stringify(cs), cs);
      });
      if (clipSrcs.size === 1 && !reachesAny(src[0], clipUsers)) {
        const clipSrc = clipSrcs.values().next().value;
        out[nid] = { class_type: 'LoraLoader', inputs: {
          model: src, clip: clipSrc, lora_name: cl.name, strength_model: cl.w, strength_clip: cl.w } };
        clipUsers.forEach(cid => {
          out[cid].inputs.clip = [nid, 1];
          wiredClip.add(cid);
        });
      } else {
        out[nid] = { class_type: 'LoraLoaderModelOnly', inputs: { model: src, lora_name: cl.name, strength_model: cl.w } };
      }
      gIds.forEach(tid => { out[tid].inputs.model = [nid, 0]; });
    });
    return groups.size;
  }

  const loaderId = ids.find(id => {
    const nd = out[id] || {}, cls = String(nd.class_type || ''), inp = nd.inputs || {};
    if (/^UNETLoader$/.test(cls)) return !/seedvr/i.test(String(inp.unet_name || ''));
    return /^CheckpointLoaderSimple$/.test(cls);
  });
  if (!loaderId) return 0;
  const nid = free('charLora');
  let rewired = 0;
  ids.forEach(id => {
    const inp = (out[id] || {}).inputs || {};
    Object.keys(inp).forEach(k => {
      const v = inp[k];
      if (Array.isArray(v) && String(v[0]) === String(loaderId) && +v[1] === 0) {
        inp[k] = [nid, 0];
        rewired++;
      }
    });
  });
  if (!rewired) return 0;
  out[nid] = { class_type: 'LoraLoaderModelOnly', inputs: { model: [loaderId, 0], lora_name: cl.name, strength_model: cl.w } };
  return 1;
}
function parseCustomWorkflow(text = cfg.comfy.workflow) {
  const s = (text || '').trim();
  if (!s) return null;
  try {
    const j = JSON.parse(s);
    return (j && j.prompt) ? j.prompt : j;
  } catch (e) { throw new Error('自定义工作流不是合法 JSON'); }
}

/* 只有明确标注 workflowReplay 的导入预设才按原图提交。
   从首采的实际连线读取历史记录所需参数，不修改面板种子、画幅或角色锁。 */
function cfxReplayShot() {
  if (cfg.comfy.arch !== 'workflowReplay' || !cfg.comfy.workflow) return null;
  const wf = parseCustomWorkflow();
  const sampler = Object.values(wf).find(n => n.class_type === 'KSampler')?.inputs;
  const source = ref => wf[ref?.[0]]?.inputs;
  const latent = source(sampler?.latent_image);
  const pos = source(sampler?.positive)?.text, neg = source(sampler?.negative)?.text;
  if (!sampler || typeof pos !== 'string' || typeof neg !== 'string' ||
      !Number.isInteger(latent?.width) || !Number.isInteger(latent?.height)) {
    throw new Error('复刻工作流缺少首采、文本或画幅参数');
  }
  const nodes = Object.values(wf);
  const unets = nodes.filter(n => n.class_type === 'UNETLoader').map(n => n.inputs.unet_name);
  const params = [
    ...unets,
    ...nodes.filter(n => ['KSampler', 'KSamplerAdvanced'].includes(n.class_type)).map(n => {
      const s = n.inputs;
      return `${s.sampler_name} / ${s.scheduler} · ${s.start_at_step ?? 0}–${s.end_at_step ?? s.steps} · CFG ${s.cfg} · seed ${s.seed ?? s.noise_seed}`;
    }),
    ...shotLoras(wf).map(l => `${l.name} ×${l.w}`)
  ].join('\n');
  return { wf, pos, neg, params, base: 'unet:' + unets[0], seed: sampler.seed, w: latent.width, h: latent.height,
    steps: sampler.steps, cfg: sampler.cfg, sampler: sampler.sampler_name, scheduler: sampler.scheduler };
}

let genBusy = false;
function setStage(text, prog) {
  const info = $('#stageInfo');
  const task = genOwner === 'main' && info.querySelector('.stage-task');
  (task || info).textContent = text;
  if (prog != null) $('#progBar').style.width = Math.max(0, Math.min(100, prog)) + '%';
}

/* 总表从点击出图起连续走。分表只在采样节点执行时走，不受步数回报频率和 history 轮询影响。 */
function startStageClock(start) {
  const info = $('#stageInfo');
  info.innerHTML = '<span class="stage-total">总用时 <strong></strong></span><span class="stage-passes"></span> <span class="stage-task"></span>';
  const total = info.querySelector('strong'), passes = info.querySelector('.stage-passes');
  const sums = new Map();
  let active;
  const seconds = ms => (Math.max(0, ms) / 1000).toFixed(1) + 's';
  function refresh() {
    total.textContent = seconds(Date.now() - start);
    if (active) active.el.textContent = active.label + '中 ' + seconds(performance.now() - active.start);
  }
  function add(text) {
    const el = document.createElement('span');
    el.textContent = text;
    passes.append(' ', el);
    return el;
  }
  function end(now) {
    if (!active) return;
    const { el, label, start } = active;
    active = null;
    if (now == null) { el.remove(); return; } // 断线时无法确认采样结束时间
    const ms = now - start;
    el.className = '';
    el.textContent = label + ' ' + seconds(ms);
    sums.set(label, (sums.get(label) || 0) + ms);
    refresh();
  }
  refresh();
  const timer = setInterval(refresh, 200);
  return {
    task: info.querySelector('.stage-task'),
    reset() { active = null; passes.replaceChildren(); },
    begin(label, now) {
      active = { label, start: now, el: add('') };
      active.el.className = 'running';
      refresh();
    },
    end,
    stop(batch) {
      clearInterval(timer);
      end(performance.now());
      refresh();
      if (batch && sums.size) {
        passes.replaceChildren();
        sums.forEach((ms, label) => add(label + '累计 ' + seconds(ms)));
      }
    }
  };
}

function stageAction(node) {
  const cls = node?.class_type || '';
  if (/^(UNETLoader|CheckpointLoader)/i.test(cls)) return '加载模型';
  if (/CLIPLoader/i.test(cls)) return '加载文本编码器';
  if (/TextEncode/i.test(cls)) return '编码提示词';
  if (/LoraLoader/i.test(cls)) return '加载 LoRA';
  if (/^VAELoader/.test(cls)) return '加载 VAE';
  if (/^VAEEncode/.test(cls)) return 'VAE 编码';
  if (/^VAEDecode/.test(cls)) return 'VAE 解码';
  if (/Upscale|ImageScale/.test(cls)) return '调整图像尺寸';
  if (/^Empty.*Latent/.test(cls)) return '初始化潜空间';
  if (/^ModelSampling|^SkipLayerGuidance/.test(cls)) return '配置采样器';
  if (/^SaveImage/.test(cls)) return '保存图片';
  if (/^PreviewImage/.test(cls)) return '生成预览';
  return node?._meta?.title || cls || '执行工作流';
}

/* 每次提交独占一个 client_id。节点事件决定当前动作，步数来自 progress，交付仍以 /history 为准。 */
async function watchSampling(wf, report, clock) {
  const clientId = 'wbv2-' + (crypto.randomUUID?.() || Date.now() + '-' + genToken);
  const samplers = Object.keys(wf).filter(id => {
    const cls = wf[id]?.class_type || '';
    return /sampler/i.test(cls) && !/SamplerSelect/i.test(cls);
  });
  let ws, pid, node, max, pass = 0, label, running = false;
  const early = [], points = [];
  function enter(id, now) {
    if (id !== node) {
      pass = (id === 'p2_sample' || id === 'k2_sample') ? 2 : pass + 1;
      label = samplers.length === 1 ? '采样' : ['一采', '二采'][pass - 1] || '第 ' + pass + ' 段采样';
      node = id;
      points.length = 0;
    }
    if (now != null && !running) {
      running = true;
      clock.begin(label, now);
      report('', 0);
    }
  }
  function leave(now) {
    clock.end(now);
    running = false;
  }
  function receive(type, data, now) {
    if (genAbort || data.prompt_id !== pid) return;
    const id = String(data.node), value = data.value;
    if (type === 'execution_start') return report('准备工作流…', null);
    if (type === 'progress_state') {
      if (running && data.nodes?.[node]?.state === 'finished') leave(now);
      return;
    }
    if (type === 'execution_success' || type === 'execution_error' || type === 'execution_interrupted'
        || (type === 'executing' && data.node == null)) {
      leave(now);
      return report('读取结果…', null);
    }
    if (type === 'executing') {
      if (node !== id) leave(now);
      if (samplers.includes(id)) return enter(id, now);
      return report(stageAction(wf[id] || wf[data.display_node]) + '…', null);
    }
    if (!samplers.includes(id) || !Number.isInteger(value) || !Number.isInteger(data.max)
        || data.max <= 0 || value < 0 || value > data.max) return;
    if (node !== id) {
      leave(now);
      enter(id); // 只收到步数时仍显示进度，不倒推节点的开始时间
    }
    if (max !== data.max) {
      max = data.max;
      points.length = 0;
    }
    if (points.length && value <= points[points.length - 1].value) return;
    // 最近四个步间隔，跳步按实际增量计算。第一条回报之前的加载耗时不参与测速。
    points.push({ value, now });
    if (points.length > 5) points.shift();
    const first = points[0];
    let speed = '';
    if (now > first.now) {
      const rate = 1000 * (value - first.value) / (now - first.now);
      speed = ' · ' + (rate >= 1 ? rate.toFixed(2) + ' 步/秒' : (1 / rate).toFixed(2) + ' 秒/步');
    }
    report(`${running ? '' : label + ' '}${value}/${max} · 剩 ${max - value} 步${speed}`, value / max);
  }
  try {
    // 本机必须同源握手。云端的 /comfy_r/ 是 HTTP 代理，WebSocket 使用原服务地址。
    const base = comfyUrl();
    const url = new URL((base === servedBase || base === PROXY_BASE ? base : comfyRawUrl()) + '/ws', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('clientId', clientId);
    ws = new WebSocket(url);
    ws.onmessage = e => {
      if (typeof e.data !== 'string' || genAbort) return;
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (!msg?.data?.prompt_id || !['execution_start','executing','progress','progress_state',
        'execution_success','execution_error','execution_interrupted'].includes(msg.type)) return;
      const now = performance.now();
      if (pid) receive(msg.type, msg.data, now);
      else if (early.length < 256) early.push([msg.type, msg.data, now]); // /prompt 响应可能晚于节点启动
    };
    await Promise.race([new Promise(resolve => { ws.onopen = ws.onclose = resolve; }), sleep(1200)]);
  } catch { /* 进度通道不可用也能提交和取图 */ }
  return {
    clientId,
    start(id) {
      pid = id;
      report(ws?.readyState === 1 ? '排队中…' : '排队/生成中…', 0);
      for (const args of early) receive(...args);
      early.length = 0;
      if (ws) ws.onclose = () => {
        if (genAbort) return;
        leave();
        report('生成中…', null);
      };
    },
    close() {
      leave(performance.now());
      if (!ws) return;
      ws.onmessage = ws.onclose = null;
      ws.close();
    }
  };
}

/* ---- 占位符：智绘姬/酒馆那套工作流模板里写的是 %vae% %MODEL_NAME% %positive_prompt% 这类变量，
   直接粘进「自定义工作流」会原样发给 ComfyUI，报「Value not in list」（比如 vae_name = "%vae%"）。
   这里把能推出来的都填上，推不出来的留原样并明确点名哪个节点哪个参数。 */
const PH_NUM = new Set(['seed', 'noise_seed', 'steps', 'cfg', 'cfg_scale', 'scale', 'denoise', 'width', 'height',
  'batch', 'batch_size', 'strength', 'weight', 'start_at_step', 'end_at_step', 'guidance',
  'c_quanzhong', 'c_idquanzhong', 'c_xijie', 'c_fenwei', 'inpaint_denoise']);
async function phContext(o, profile = cfg) {
  const m = selMode(profile.comfy.sel);
  let clip = profile.comfy.clip || '', vae = profile.comfy.vae || '';
  const fam = familyOf(m.name);
  if (!vae) {
    const s = await enumSpecOf('VAELoader');
    const list = (s && s.vae_name) || [];
    vae = pickForFamily(list, fam, 'vae') || list[0] || '';
  }
  if (!clip) {
    const s = await enumSpecOf('CLIPLoader');
    const list = (s && s.clip_name) || [];
    clip = pickForFamily(list, fam, 'clip') || list[0] || '';
  }
  return {
    model_name: m.name, unet_name: m.name, ckpt_name: m.name,
    checkpoint: m.name, model: m.name,
    vae, vae_name: vae, clip, clip_name: clip,
    prompt: o.pos, positive: o.pos, positive_prompt: o.pos,
    negative_prompt: o.neg, negative: o.neg,
    seed: o.seed, noise_seed: o.seed, steps: o.steps, cfg: o.cfg, cfg_scale: o.cfg,
    sampler_name: o.sampler, sampler: o.sampler, scheduler: o.scheduler,
    width: o.w, height: o.h, batch: o.batch, batch_size: o.batch, denoise: 1
  };
}
async function applyPlaceholders(wf, o, profile = cfg) {
  const ctx = await phContext(o, profile);
  const left = [];
  Object.keys(wf).forEach(id => {
    const node = wf[id] || {};
    const inp = node.inputs || {};
    Object.keys(inp).forEach(k => {
      const v = inp[k];
      if (typeof v !== 'string' || v.indexOf('%') < 0) return;
      const whole = v.match(/^%([A-Za-z0-9_]+)%$/);
      if (whole) {
        const key = whole[1].toLowerCase();
        const got = ctx[key];
        if (got === undefined || got === null || got === '') {
          left.push({ id, cls: node.class_type, k, ph: whole[1] });
          return;
        }
        inp[k] = PH_NUM.has(key) ? (+got || 0) : String(got);
        return;
      }
      inp[k] = v.replace(/%([A-Za-z0-9_]+)%/g, (m0, n1) => {
        const key = n1.toLowerCase();
        const got = ctx[key];
        if (got === undefined || got === null || got === '') { left.push({ id, cls: node.class_type, k, ph: n1 }); return m0; }
        return String(got);
      });
    });
  });
  return left;
}
function fmtLeftPh(left) {
  return left.slice(0, 5).map(it => `· 节点 ${it.id}（${it.cls}）参数 ${it.k} 还留着占位符 %${it.ph}%`).join('\n');
}

/* ---- 图片自动另存：由本地服务（8199）从 ComfyUI 取图再写到你指定的目录 ----
   浏览器本身给不了绝对路径，所以这一步必须靠本地服务；没开服务就提示一次，不挡出图。 */
function svcBase() {
  if (/^https?:$/.test(location.protocol) && servedBase) return location.origin;
  return 'http://127.0.0.1:8199';
}
async function svcPost(path, body) {
  const r = await fetch(svcBase() + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  });
  const txt = await r.text();
  let j = null;
  try { j = JSON.parse(txt); } catch (e) {}
  if (!j) throw new Error(r.ok ? '本地服务没返回 JSON' : ('HTTP ' + r.status));
  if (!r.ok || j.ok === false) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}
let saveWarned = false;
async function autoSaveImages(urls, baseOverride, saveOpt) {
  const s = cfg.save || {};
  if (!s.on) return [];
  const dir = String(s.dir || '').trim();
  if (!dir) return [];
  const so = (saveOpt && typeof saveOpt === 'object') ? saveOpt : {};
  const files = urls.map((u, idx) => {
    const q = new URLSearchParams(u.split('?')[1] || '');
    const f = { filename: q.get('filename') || '', subfolder: q.get('subfolder') || '', type: q.get('type') || 'output' };
    if (so.saveAs) f.saveAs = urls.length > 1 ? `${so.saveAs}_${idx + 1}` : so.saveAs;
    return f;
  }).filter(f => f.filename);
  if (!files.length) return [];
  try {
    const payload = { dir, sub: !!s.sub, files, base: baseOverride || comfyRawUrl() };
    if (so.subdir) payload.subdir = so.subdir;
    const d = await svcPost('/__wb_save', payload);
    if (d.errors && d.errors.length) toast('有图没存成：' + d.errors[0], 5200);
    saveWarned = false;
    return d.saved || [];
  } catch (e) {
    if (!saveWarned) {
      saveWarned = true;
      toast(String((e && e.message) || e), 6500);
    }
    return [];
  }
}

/* ---- 出图前体检：ComfyUI 的「Value not in list」只会回一个节点号，根本看不出是哪个参数。
   先把工作流里所有「下拉型」参数（模型/VAE/CLIP/LoRA/采样器/调度器/类型…）跟 /object_info 对一遍：
   只是大小写或下划线/空格不同就当场修好，确实不存在就明确报「哪个节点、哪个参数、当前值、可选值」。 */
const enumCache = new Map();       // class_type -> { inputName: [可选项] }
async function enumSpecOf(cls) {
  if (enumCache.has(cls)) return enumCache.get(cls);
  let spec = null;
  try {
    const info = await objectInfo(cls);
    const bag = Object.assign({}, (info && info.input && info.input.required) || {},
      (info && info.input && info.input.optional) || {});
    spec = {};
    Object.keys(bag).forEach(k => {
      const v = bag[k];
      if (!Array.isArray(v)) return;
      if (Array.isArray(v[0])) { spec[k] = v[0]; return; }                       // 新版：[[opt...], {...}]
      if (v[0] === 'COMBO' && Array.isArray(v[1]?.options)) { spec[k] = v[1].options; return; }
      if (v.length && v.every(x => typeof x === 'string')) spec[k] = v;          // 旧版：直接给数组
    });
  } catch (e) { spec = null; }
  enumCache.set(cls, spec);
  return spec;
}
function normName(s) { return String(s).toLowerCase().replace(/[\s_\-.\\/]+/g, ''); }
async function preflightWorkflow(wf) {
  const classes = Object.keys(wf).map(id => wf[id] && wf[id].class_type).filter(Boolean);
  const uniq = classes.filter((c, i) => classes.indexOf(c) === i);
  await Promise.all(uniq.map(c => enumSpecOf(c)));
  const issues = [], fixes = [];
  Object.keys(wf).forEach(id => {
    const node = wf[id];
    if (!node || !node.inputs) return;
    const spec = enumCache.get(node.class_type);
    if (!spec) return;
    Object.keys(node.inputs).forEach(k => {
      const opts = spec[k], val = node.inputs[k];
      if (!opts || typeof val !== 'string') return;        // 连线是数组，跳过
      if (opts.indexOf(val) >= 0) return;
      const cand = opts.filter(o => normName(o) === normName(val))[0];
      if (cand) { node.inputs[k] = cand; fixes.push(`${k}：${val} → ${cand}`); return; }
      issues.push({ id, cls: node.class_type, k, val, opts });
    });
  });
  return { issues, fixes };
}
function fmtIssues(issues) {
  return issues.slice(0, 4).map(it => {
    const show = it.opts.slice(0, 5).join(' / ');
    const more = it.opts.length > 5 ? ` …共 ${it.opts.length} 项` : '';
    return `· 节点 ${it.id}（${it.cls}）参数 ${it.k} = "${it.val}" 在 ComfyUI 里找不到。可选：${show}${more}`;
  }).join('\n');
}
/* 用户点「中断」：先立标记位 + 掐断本地等待，再让 ComfyUI 停手。
   不直接用 AbortController 走正常流程，是因为循环里有 sleep 和多处 await，
   标记位能让它们在任何一处醒过来就退出，且已出的图不会丢。 */
function abortGen() {
  if (!genBusy || genOwner !== 'main' || genAbort) return;
  genAbort = true;
  const btn = $('#btnGenImage');
  if (btn) { btn.className = 'btn danger wide'; btn.disabled = true; btn.innerHTML = '<span class="spin"></span> 中断中…'; }
  setStage('正在中断…', null);
  if (genCtl) { try { genCtl.abort(); } catch (e) { } }
  comfyInterrupt(curPid);
}
// 张数是同一条提示词的重复次数。锁种子只改变本次有效值，保留用户原来的张数。
function genBatchCount() {
  return cfg.seedLock ? 1 : Math.max(1, Math.min(8, parseInt(cfg.params.batch, 10) || 1));
}

async function generateImage(opts) {
  const agent = opts?.agent;
  if (agent && genBusy) throw new Error('workbench_busy');
  if (genBusy) return;
  let replay;
  try { replay = agent?.plan || cfxReplayShot(); } catch (e) { if (agent) throw e; toast(e.message); return; }
  if (agent && replay && !agent.plan) throw new Error('workflow_replay');
  /* queue：[{pos, neg, label}] —— 随机组合出图走这条，一条一组提示词；
     不传就是原来的「右栏最终提示词 × 张数」。两种模式共用后面整套提交/等待/落盘逻辑。 */
  const queue = (!replay && opts && Array.isArray(opts.queue) && opts.queue.length) ? opts.queue : null;
  const pos0 = agent ? agent.positive : replay ? replay.pos : queue ? String(queue[0].pos || '').trim() : composeShot().trim();
  if (!pos0) { toast('提示词是空的：先点「生成提示词」或手动加 tag'); return; }
  const neg0 = agent ? agent.negative : replay ? replay.neg : composeNeg(true);
  /* 出图当时左侧填的「需求」原文和「角色库」锁定词：存进 meta，
     灯箱的「回填需求」靠它把这两块原样搬回去（提示词是合成结果，需求是原料，两码事） */
  const reqNow = agent ? agent.requirement : replay ? '' : String(($('#req') && $('#req').value) || '').trim();
  const lockNow = agent?.plan?.lock ?? (replay ? '' : String(cfg.charLock || '').trim());
  genBusy = true;
  genOwner = 'main';
  genAbort = false;
  curPid = null;
  ++genToken;
  /* 出图期间这颗按钮就是「中断」：不额外加按钮，出图中想停就在同一个位置停 */
  const btn = $('#btnGenImage');
  btn.className = 'btn danger wide';
  btn.disabled = false;
  btn.textContent = '■ 中断';
  /* 张数 = 分开排队 N 个任务（每个 batch=1）。
     这样每张算完就能立刻贴上去，真正做到「一张一张出」；
     如果合并成一个 batch，ComfyUI 要等整批算完才一次性返回，看起来就是「一口全出来」。 */
  const total = (agent || replay) ? 1 : queue ? queue.length : genBatchCount();
  const images = [];
  const sz = replay ? { w: replay.w, h: replay.h } : currentSize();
  const tAll = Date.now();
  let done = 0, at = 0;
  let lastShot = null;          /* 失败时用它记下「最后一张发出去的参数」 */
  clearShots();
  const batchId = shotBatchId;
  const asyncDl = !agent && comfyIsRemote(comfyRawUrl()) && !!(cfg.save && cfg.save.on && String(cfg.save.dir || '').trim());
  let dlPending = 0, wallDone = 0;
  $('#stageMsg').innerHTML = '';
  $('#stagePh').classList.add('hidden');
  let progress;
  const clock = startStageClock(tAll);
  const doneText = () => dlPending ? `出图完成 · ${done} 张（后台下载 ${dlPending} 张…）` : `完成 · ${done} 张`;
  setStage(total > 1 ? `准备 0/${total}…` : '提交任务…', 0);
  try {
    if (!comfy.ok && !(await comfyPing(true))) {
      throw new Error('ComfyUI 未连接。启动时加 --enable-cors-header=*（本机可用 ComfyUI-cors-enabled.bat），再点右上角状态重试');
    }
    if (!agent?.plan && !cfg.comfy.sel) {
      const ok = await loadComfyMeta();
      if (!ok) throw new Error('读不到模型列表');
    }
    /* CKPT 但文件里没自带 CLIP/VAE：出图前先把面板那套定下来（空的话按家族自动挑一个），
       否则 CLIPLoader 会带着空名字提交，报 Value not in list。 */
    const mPre = selMode();
    if (!agent?.plan && mPre.mode === 'ckpt') {
      const spPre = ckptSplit(mPre.name);
      if ((spPre.clip && !cfg.comfy.clip) || (spPre.vae && !cfg.comfy.vae)) await resolveClipVae(mPre.name);
    }
    let ckptRetried = false;      /* 「以为自带 CLIP/VAE，其实没有」只自动重来一次 */
    for (let n = 1; n <= total; n++) {
      if (!queue && n > 1 && cfg.seedLock) break;
      at = n;
      checkAbort();
      /* 随机组合模式下，这一张用自己的提示词；普通模式全用同一串 */
      const q = queue ? queue[n - 1] : null;
      const pos = q ? String(q.pos || '').trim() : pos0;
      const posF = pos;
      const neg = q ? (q.neg || neg0) : neg0;
      const lbl = (q && q.label) ? String(q.label) : '';
      /* 多张时始终把「已出几张」写在前面，用户随时知道进度（不是一闪而过） */
      const pre = total > 1 ? `已出 ${n - 1}/${total} · ` : '';
      const tag = total > 1 ? `第 ${n} 张 ` : '';
      const who = lbl ? lbl + ' · ' : '';
      const span = 100 / total;
      const base = (n - 1) * span;
      const show = (text, fraction) => setStage(pre + tag + who + text, fraction == null ? null : base + span * fraction);
      clock.reset();
      show('提交任务…', 0);
      const seed = replay ? replay.seed : cfg.seedLock ? cfg.seed : Math.floor(Math.random() * 1e15);
      if (!replay) { cfg.seed = seed; refreshSeedUI(); }
      const o = replay || { pos: posF, neg, seed, steps: (+cfg.params.steps >= 1 ? +cfg.params.steps : 28),
        cfg: (cfg.params.cfg !== '' && cfg.params.cfg != null && Number.isFinite(+cfg.params.cfg) && +cfg.params.cfg >= 0) ? +cfg.params.cfg : 7,
        sampler: cfg.comfy.sampler, scheduler: cfg.comfy.scheduler, w: sz.w, h: sz.h, batch: 1 };
      let wf = replay ? replay.wf : parseCustomWorkflow();
      if (!wf) wf = defWorkflow(posF, neg, seed, 1);   // 一张一个任务：batch 固定 1
      else if (!replay) wf = injectWorkflow(wf, o);
      const wfLoras = agent?.plan?.settings.loras ?? shotLoras(wf);   /* 这一张实际加载的 LoRA（含工作流里写死的 / 图内自动补的） */
      lastShot = { n, total, pos: posF, neg, seed, o, sz, wf, lbl, loras: wfLoras };
      if (!agent && cfg.comfy.workflow && n === 1) toast('用自定义工作流出图');

      /* 先填占位符（%vae% / %MODEL_NAME% / %prompt% …），再体检枚举值 */
      const leftPh = replay ? [] : await applyPlaceholders(wf, o);
      if (leftPh.length) {
        throw new Error('工作流里有填不上的占位符（这类 %xxx% 是酒馆/智绘姬模板的变量）：\n' + fmtLeftPh(leftPh)
          + '\n模型 / VAE / CLIP / 提示词 / 步数 / 尺寸这些能自动填的已经填了；剩下这些请手动改成实际值，'
          + '或在「ComfyUI 生图配置」里清空「自定义工作流」改用内置最简图。');
      }
      /* 提交前先把「值不在列表」这类问题在本地拦下来，并给出人话解释 */
      const pf = await preflightWorkflow(wf);
      if (pf.fixes.length) { toast('已自动修正参数写法：' + pf.fixes[0], 3800); }
      if (pf.issues.length) {
        throw new Error('工作流里有参数值 ComfyUI 不认（就是那句 Value not in list）：\n' + fmtIssues(pf.issues)
          + (cfg.comfy.workflow ? '\n用的是自定义工作流，去「ComfyUI 生图配置」改掉那个参数，或清空自定义工作流改用内置的。'
            : '\n点左上「↻ 模型」刷新列表后重新选一次，多半是模型/VAE/CLIP 被移动或改名了。'));
      }

      checkAbort();
      if (agent) agent.settings = agentGraphMeta(wf).settings;
      progress = await watchSampling(wf, show, clock);
      checkAbort();
      const r = await comfyFetchTracked('/prompt', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: wf, client_id: progress.clientId })
      }, 30000);
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.error) {
        /* 报错只留 ComfyUI 原文（2026-11-18 用户要求）：不拼中文前缀、不加「参数 / 值 / 节点」注释、不截断、不列可选项 */
        const lines = [];
        const add = t => {
          const s = String(t === undefined || t === null ? '' : t).trim();
          if (s && !lines.some(x => x === s || x.indexOf(s) >= 0)) lines.push(s);
        };
        add((d.error && (d.error.message || d.error.type)) || ('HTTP ' + r.status));
        if (d.node_errors) {
          const k = Object.keys(d.node_errors)[0];
          const ne = d.node_errors[k] || {};
          const e0 = (ne.errors || [])[0] || {};
          add(e0.message);
          add(e0.details);
        }
        throw new Error(lines.join('\n'));
      }
      const pid = d.prompt_id;
      if (!pid) throw new Error('没拿到任务号');
      curPid = pid;
      checkAbort();      /* 提交成功后才点的中断：任务已在队列里，交给 catch 里的 comfyInterrupt 收尾 */
      const t0 = Date.now();
      progress.start(pid);
      let urls = [];
      const outputStages = [];
      let retryThis = false;       /* 这轮作废，回 for 顶部按「分离加载」重搭一次图 */
      while (true) {
        checkAbort();
        await sleep(1000);
        checkAbort();
        let h;
        try { const hr = await comfyFetchTracked('/history/' + pid, {}); h = await hr.json(); }
        catch (e) {
          if (genAbort) throw abortErr();   /* 中断时这里会 abort 掉请求，别当成网络抖动丢掉 */
          continue;
        }
        checkAbort();
        const job = h && h[pid];
        if (!job) continue;
        if (job.status && job.status.status_str === 'error') {
          const msgs = (job.status.messages || []).filter(m => m[0] === 'execution_error');
          const e0 = msgs.length ? msgs[msgs.length - 1][1] : {};
          /* 报错直出 ComfyUI 原文（2026-11-18 用户要求）：不改写成「显存不够」「模型没 CLIP/VAE」，
             不截首行、不追加节点类型。下面只保留「自动补挂 CLIP/VAE 重跑一次」这个行为。 */
          const m = e0.exception_message || 'ComfyUI 执行报错';
          const noCV = /clip input is invalid|vae input is invalid/i.test(m)
            || /clip(?: input)? is (?:None|invalid)/i.test(m);
          if (noCV) {
            /* 兜底：万一体检没查到（本地服务没起 / 模型名不像 Anima），这一张报错就等于告诉我们
               「这文件里没有 CLIP/VAE」。记下来、改成补挂加载节点，重跑同一张，不打断整批。 */
            const mc = selMode();
            if (!agent?.plan && !ckptRetried && !cfg.comfy.workflow && mc.mode === 'ckpt' && mc.name) {
              ckptRetried = true;
              const cur = Object.assign({ keys: 0, prefix: '' }, ckptInfo(mc.name) || {});
              cur.clip = false; cur.vae = false;
              comfy.ckptInfo[mc.name] = cur;
              await resolveClipVae(mc.name);
              saveCfg();
              retryThis = true;
              toast('这个 CKPT 里没有 CLIP/VAE，已改用分离加载重试（以后会记住）', 4200);
              break;
            }
          }
          throw new Error(m);
        }
        urls = collectImages(job.outputs, wf, !agent, outputStages);
        if (urls.length || (job.status && job.status.completed)) break;
      }
      progress.close();
      progress = null;
      if (retryThis) { n--; continue; }     /* for 末尾的 n++ 会把张号补回来，等于原地重跑 */
      if (!urls.length) throw new Error('等太久没出图，去 ComfyUI 队列看看');
      const took = Date.now() - t0;                 // 从任务被接收算到出图：排队 + 生成
      const passMeta = { sampler: o.sampler, scheduler: o.scheduler, ...cfxPass2Meta(wf) };
      if (outputStages.some(Boolean)) passMeta.outputStages = outputStages;
      if (asyncDl) {
        /* 云端模式：跑图与下图解耦 —— 立即把下一张提交给云端 GPU，当前图在后台单次下载落盘后秒切本地渲染 */
        const dlBase = comfyRawUrl();
        const dlUrls = urls.slice();
        const dlMeta = {
          pos, neg, seed, w: sz.w, h: sz.h, steps: o.steps, cfg: o.cfg,
          loras: wfLoras, base: replay?.base || cfg.comfy.sel,
          ...passMeta, req: reqNow, lock: lockNow, took, label: lbl, remote: true
        };
        const shotIdxs = dlUrls.map((u, k) => appendShot(u, { ...shotStageMeta(dlMeta, k, dlUrls.length), savedPath: '', downloading: true }));
        const dlWf = JSON.stringify(wf, null, 2);
        const dlParams = replay?.params || shotParamsText();
        const dlTitle = `出图${total > 1 ? ` · ${n}/${total}` : ''}${lbl ? ' · ' + lbl : ''} · ${sz.w}×${sz.h}`;
        dlPending++;
        autoSaveImages(dlUrls, dlBase).then(saved => {
          dlUrls.forEach((u, k) => finishShotDownload(batchId, shotIdxs[k], u, saved[k] || ''));
          pushHistory(dlUrls, Object.assign({}, dlMeta, { saved }));
          try {
            logImg({
              title: dlTitle, pos: dlMeta.pos, neg: dlMeta.neg, seed: dlMeta.seed,
              w: dlMeta.w, h: dlMeta.h, steps: dlMeta.steps, cfg: dlMeta.cfg, took: dlMeta.took,
              params: dlParams, wf: dlWf,
              saved: saved.filter(Boolean)[0] || '',
              result: dlUrls.map((u, k) => `${dlBase}${u}` + (saved[k] ? `\n已保存：${saved[k]}` : '')).join('\n')
            });
          } catch (e) { }
        }).finally(() => {
          dlPending = Math.max(0, dlPending - 1);
          if (!genBusy && batchId === shotBatchId && wallDone > 0) {
            clock.task.textContent = doneText();
          }
        });
      } else {
        show('读取图片…', null);
        const saved = await autoSaveImages(urls, undefined, agent?.saveOpt);
        if (agent) urls.forEach((u, k) => images.push({
          url: shotImgUrl(u, saved[k], true), path: saved[k] || null, seed, width: sz.w, height: sz.h,
          prompt_id: pid, elapsed_ms: took
        }));
        /* 一张出完就贴一张，不等后面的 */
        const shotMeta = {
          pos, neg, seed, w: sz.w, h: sz.h, steps: o.steps, cfg: o.cfg,
          loras: wfLoras, base: replay?.base || cfg.comfy.sel,
          ...passMeta, req: reqNow, lock: lockNow, took, label: lbl
        };
        urls.forEach((u, k) => appendShot(u, { ...shotStageMeta(shotMeta, k, urls.length), savedPath: saved[k] || '' }));
        pushHistory(urls, { ...shotMeta, saved });
        /* 记日志：这一张到底发了什么、回来什么 */
        try {
          logImg({
            title: `出图${total > 1 ? ` · ${n}/${total}` : ''}${lbl ? ' · ' + lbl : ''} · ${sz.w}×${sz.h}`,
            pos, neg, seed, w: sz.w, h: sz.h, steps: o.steps, cfg: o.cfg, took,
            params: replay?.params || shotParamsText(),
            wf: JSON.stringify(wf, null, 2),
            saved: saved.filter(Boolean)[0] || '',
            result: urls.map((u, k) => `${comfyRawUrl()}${u}` + (saved[k] ? `\n已保存：${saved[k]}` : '')).join('\n')
          });
        } catch (e) { }
      }
      done += urls.length;
      const lastFig = $('#imgs').lastElementChild;
      if (lastFig && lastFig.scrollIntoView) lastFig.scrollIntoView({ block: 'nearest' });
      if (total > 1) {
        setStage(`已出 ${n}/${total} 张`, Math.round(n / total * 100));
        await sleep(220);   // 让「已出 1/N」和新图稳稳亮一下，再进下一张
      }
    }
    const wall = Date.now() - tAll;
    wallDone = wall;
    setStage(doneText(), 100);
    toast(dlPending
      ? `出图完成 ${done} 张 · ${fmtSec(wall)}（后台下载中…）`
      : `出图完成 ${done} 张 · ${fmtSec(wall)}` + (cfg.save && cfg.save.on ? `，已存到 ${cfg.save.dir}` : ''), 3600);
    if (agent) return images;
  } catch (e) {
    /* 用户点了「中断」：不是错误，不弹红条、不写失败日志，已出的图原样留着 */
    if (genAbort || e.name === 'UserAbort') {
      if (!agent || curPid) comfyInterrupt(curPid);
      if (!done) $('#stagePh').classList.remove('hidden');   /* 一张都没出：把空状态摆回来 */
      setStage(done ? `已中断 · 已出 ${done} 张` : '已中断', done ? Math.round(done / total * 100) : 0);
      $('#stageMsg').innerHTML = `<div class="msg info" style="margin-top:8px">已中断`
        + (total > 1 && at ? `（停在第 ${at}/${total} 张）` : '')
        + `${done ? `，已出的 ${done} 张留在下面` : ''}。ComfyUI 里的任务已经在停（正在跑的那一个会被打断）。</div>`;
      toast(`已中断${done ? `，保留已出的 ${done} 张` : ''}`, 2600);
      if (agent) throw abortErr();
    } else {
      /* 报错直出原文（2026-11-18 用户要求）：不加「出图失败：」「第 N/M 张失败：」前缀，toast 也不截首行 */
      const m = String((e && e.message) || e || '未知错误');
      setStage(done ? `完成 ${done} 张，第 ${at} 张失败` : '失败', done ? Math.round(done / total * 100) : 0);
      const canDrop = !replay && !!cfg.comfy.workflow;
      $('#stageMsg').innerHTML = `<div class="msg err" style="margin-top:8px;white-space:pre-wrap;word-break:break-word;line-height:1.6">${esc(m)}</div>`
        + (canDrop ? `<div class="row" style="margin-top:8px;gap:8px"><button class="btn mini" id="btnDropWf">清空自定义工作流，用内置的重试</button></div>` : '');
      const bd = $('#btnDropWf');
      if (bd) bd.onclick = () => {
        cfg.comfy.workflow = ''; cfxStash(); syncPass2Controls(); saveCfg();
        const ta = $('#setWorkflow'); if (ta) ta.value = '';
        $('#stageMsg').innerHTML = '';
        toast('已改用内置工作流');
        generateImage();
      };
      toast(m, 5000);
      /* 失败也留一条：提示词 + 参数 + 报错 + 当时的工作流，方便回头查是哪一步不对 */
      try {
        const s = lastShot || { pos: pos0, neg: neg0, seed: cfg.seed, o: { steps: cfg.params.steps, cfg: cfg.params.cfg }, sz, wf: null };
        logImg({
          title: `出图失败${s.n ? ` · ${s.n}/${s.total}` : ''}`,
          err: m, pos: s.pos, neg: s.neg, seed: s.seed, w: s.sz.w, h: s.sz.h,
          steps: s.o.steps, cfg: s.o.cfg, took: 0,
          params: replay?.params || shotParamsText(),
          wf: s.wf ? JSON.stringify(s.wf, null, 2) : '（还没走到提交工作流这一步）'
        });
      } catch (e2) { }
      if (agent) throw e;
    }
  } finally {
    progress?.close();
    clock.stop(total > 1);
    genBusy = false;
    genOwner = '';
    genAbort = false;
    curPid = null;
    genCtl = null;
    btn.className = 'btn go wide';
    btn.disabled = false; btn.textContent = '出图';
  }
}
/* 识别保存节点实际连到的解码器。输出顺序、两张图的尺寸和文件编号都可能相同或颠倒。 */
function imageOutputStage(wf, id) {
  const src = wf?.[id]?.inputs?.images?.[0];
  if (src == null) return 0;
  if (cfxHasPass2(wf)) {
    if (src === 'p2_decode') return 2;
    if (src === wf.p2_scale.inputs?.image?.[0]) return 1;
    return 0;
  }
  if (cfxHasK2Stage(wf)) return src === 'k2_decode' ? 2 : 0;
  /* 直出只认空潜空间 → 采样 → 解码 → 保存，不能把未识别的图全当直出。 */
  const decode = wf[src], sampler = wf[decode?.inputs?.samples?.[0]];
  const latent = wf[sampler?.inputs?.latent_image?.[0]];
  if (/^VAEDecode(Tiled)?$/.test(decode?.class_type)
      && /^(KSampler|SamplerCustomAdvanced)$/.test(sampler?.class_type)
      && /^Empty(Flux2)?LatentImage$/.test(latent?.class_type)) return 'direct';
  return 0;
}
function collectImages(outputs, wf, includeFirst = false, stages) {
  const out = [];
  if (stages) stages.length = 0;
  let ids = Object.keys(outputs || {});
  if (cfxHasPass2(wf)) {
    // 业务调用只拿成图。普通出图按一采、二采顺序展示，不依赖服务端返回顺序。
    const final = Object.keys(wf).find(id => wf[id]?.class_type === 'SaveImage' && wf[id].inputs?.images?.[0] === 'p2_decode');
    if (final && !outputs?.[final]?.images?.length) return [];
    ids = ids.filter(id => id !== 'p2_first');
    if (includeFirst && wf.p2_first) ids.unshift('p2_first');
  }
  ids.forEach(nid => {
    ['images', 'gifs'].forEach(k => {
      const arr = (outputs[nid] || {})[k];
      if (!Array.isArray(arr)) return;
      arr.forEach(im => {
        if (!im || !im.filename) return;
        if (stages) stages.push(imageOutputStage(wf, nid));
        out.push('/view?filename=' + encodeURIComponent(im.filename) + '&subfolder=' + encodeURIComponent(im.subfolder || '') + '&type=' + encodeURIComponent(im.type || 'output'));
      });
    });
  });
  return out;
}
function fmtSec(ms) { return ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : Math.round(ms) + 'ms'; }

/* ---- 单张出图原语（连续漫画流水线复用）：独立跑完一张，不清空主工作台出图区，
   照常复用连接检查、模型/CLIP/VAE 体检、内置/自定义工作流、自动保存、本次历史与日志 ---- */
function comfyAbortCurrent(owner) {
  if (!genBusy) return;
  if (owner && genOwner !== owner) return;
  genAbort = true;
  if (genCtl) { try { genCtl.abort(); } catch (e) { } }
  comfyInterrupt(curPid);
}
async function comfyRunOne(item, hooks) {
  if (genBusy) throw new Error('ComfyUI 正在出图，请等待当前任务完成或先中断');
  const h = hooks || {};
  const isAborted = () => genAbort || (typeof h.isAborted === 'function' && h.isAborted());
  const say = (text, prog) => { if (typeof h.onStatus === 'function') h.onStatus(text, prog); };
  const pos = String((item && item.pos) || '').trim();
  if (!pos) throw new Error('提示词为空');
  const neg = String((item && item.neg != null) ? item.neg : composeNeg(true));
  const lbl = String((item && item.label) || '');
  const reqNow = String((item && item.req) || '');
  const lockNow = String((item && item.lock) || '');
  const sz = (item && +item.w > 0 && +item.h > 0)
    ? { w: Math.max(1, Math.round(+item.w)), h: Math.max(1, Math.round(+item.h)) }
    : currentSize();
  genBusy = true;
  genOwner = 'comic';
  genAbort = false;
  curPid = null;
  ++genToken;
  let lastShot = null;
  try {
    if (isAborted()) throw abortErr();
    if (!comfy.ok && !(await comfyPing(true))) {
      throw new Error('ComfyUI 未连接。启动时加 --enable-cors-header=*（本机可用 ComfyUI-cors-enabled.bat），再点右上角状态重试');
    }
    if (!cfg.comfy.sel) {
      const ok = await loadComfyMeta();
      if (!ok) throw new Error('读不到模型列表');
    }
    const mPre = selMode();
    if (mPre.mode === 'ckpt') {
      const spPre = ckptSplit(mPre.name);
      if ((spPre.clip && !cfg.comfy.clip) || (spPre.vae && !cfg.comfy.vae)) await resolveClipVae(mPre.name);
    }
    let ckptRetried = false;
    for (;;) {
      if (isAborted()) throw abortErr();
      say('提交任务…', 8);
      const seed = (item && item.seed != null) ? item.seed
        : (cfg.seedLock ? cfg.seed : Math.floor(Math.random() * 1e15));
      cfg.seed = seed;
      refreshSeedUI();
      const clOpt = (item && item.charLora !== undefined) ? item.charLora : undefined;
      const o = {
        pos, neg, seed,
        steps: (+cfg.params.steps >= 1 ? +cfg.params.steps : 28),
        cfg: (cfg.params.cfg !== '' && cfg.params.cfg != null && Number.isFinite(+cfg.params.cfg) && +cfg.params.cfg >= 0) ? +cfg.params.cfg : 7,
        sampler: cfg.comfy.sampler,
        scheduler: cfg.comfy.scheduler,
        w: sz.w, h: sz.h, batch: 1,
        ...(clOpt !== undefined ? { charLora: clOpt } : {})
      };
      let wf = parseCustomWorkflow();
      if (!wf) wf = defWorkflow(pos, neg, seed, 1, { w: sz.w, h: sz.h, ...(clOpt !== undefined ? { charLora: clOpt } : {}) });
      else wf = injectWorkflow(wf, o);
      const wfLoras = shotLoras(wf);
      lastShot = { pos, neg, seed, o, sz, wf, lbl, loras: wfLoras };

      const leftPh = await applyPlaceholders(wf, o);
      if (leftPh.length) throw new Error(fmtLeftPh(leftPh));
      const pf = await preflightWorkflow(wf);
      if (pf.issues.length) throw new Error(fmtIssues(pf.issues));

      const r = await comfyFetchTracked('/prompt', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: wf, client_id: 'wbv2-cm-' + Date.now() })
      }, 30000);
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.error) {
        const lines = [];
        const add = t => {
          const s = String(t === undefined || t === null ? '' : t).trim();
          if (s && !lines.some(x => x === s || x.indexOf(s) >= 0)) lines.push(s);
        };
        add((d.error && (d.error.message || d.error.type)) || ('HTTP ' + r.status));
        if (d.node_errors) {
          const k = Object.keys(d.node_errors)[0];
          const ne = d.node_errors[k] || {};
          const e0 = (ne.errors || [])[0] || {};
          add(e0.message); add(e0.details);
        }
        throw new Error(lines.join('\n'));
      }
      const pid = d.prompt_id;
      if (!pid) throw new Error('没拿到任务号');
      curPid = pid;
      if (isAborted()) throw abortErr();
      const t0 = Date.now();
      say('排队/生成中…', 15);
      let urls = [];
      const outputStages = [];
      let retryThis = false;
      while (true) {
        if (isAborted()) throw abortErr();
        await sleep(1000);
        if (isAborted()) throw abortErr();
        const secs = Math.round((Date.now() - t0) / 1000);
        say(`生成中 ${secs}s`, Math.min(92, 18 + secs * 4));
        let hist;
        try { const hr = await comfyFetchTracked('/history/' + pid, {}); hist = await hr.json(); }
        catch (e) { if (isAborted()) throw abortErr(); continue; }
        if (isAborted()) throw abortErr();
        const job = hist && hist[pid];
        if (!job) continue;
        if (job.status && job.status.status_str === 'error') {
          const msgs = (job.status.messages || []).filter(m => m[0] === 'execution_error');
          const e0 = msgs.length ? msgs[msgs.length - 1][1] : {};
          const m = e0.exception_message || 'ComfyUI 执行报错';
          const noCV = /clip input is invalid|vae input is invalid/i.test(m)
            || /clip(?: input)? is (?:None|invalid)/i.test(m);
          if (noCV) {
            const mc = selMode();
            if (!ckptRetried && !cfg.comfy.workflow && mc.mode === 'ckpt' && mc.name) {
              ckptRetried = true;
              const cur = Object.assign({ keys: 0, prefix: '' }, ckptInfo(mc.name) || {});
              cur.clip = false; cur.vae = false;
              comfy.ckptInfo[mc.name] = cur;
              await resolveClipVae(mc.name);
              saveCfg();
              retryThis = true;
              break;
            }
          }
          throw new Error(m);
        }
        urls = collectImages(job.outputs, wf, false, outputStages);
        if (urls.length || (job.status && job.status.completed)) break;
      }
      if (retryThis) continue;
      if (!urls.length) throw new Error('等太久没出图，去 ComfyUI 队列看看');
      const took = Date.now() - t0;
      const saved = await autoSaveImages(urls, undefined, item && item.saveOpt);
      const isRemote = comfyIsRemote(comfyRawUrl());
      const fullUrls = urls.map((u, k) => shotImgUrl(u, saved[k] || '', isRemote));
      const meta = {
        pos, neg, seed, w: sz.w, h: sz.h, steps: o.steps, cfg: o.cfg,
        loras: wfLoras, base: cfg.comfy.sel, sampler: o.sampler, scheduler: o.scheduler,
        ...cfxPass2Meta(wf), outputStages,
        req: reqNow, lock: lockNow, took, saved, label: lbl
      };
      pushHistory(urls, meta);
      try {
        logImg({
          title: `连图出图${lbl ? ' · ' + lbl : ''} · ${sz.w}×${sz.h}`,
          pos, neg, seed, w: sz.w, h: sz.h, steps: o.steps, cfg: o.cfg, took,
          params: shotParamsText(clOpt),
          wf: JSON.stringify(wf, null, 2),
          saved: saved.filter(Boolean)[0] || '',
          result: urls.map((u, k) => `${comfyRawUrl()}${u}` + (saved[k] ? `\n已保存：${saved[k]}` : '')).join('\n')
        });
      } catch (e) { }
      say(`完成 · ${fmtSec(took)}`, 100);
      return { urls, saved, fullUrls, seed, took, w: sz.w, h: sz.h, meta };
    }
  } catch (e) {
    if (isAborted() || (e && e.name === 'UserAbort')) {
      comfyInterrupt(curPid);
      throw abortErr();
    }
    try {
      const s = lastShot || { pos, neg, seed: cfg.seed, o: { steps: cfg.params.steps, cfg: cfg.params.cfg }, sz, wf: null };
      logImg({
        title: `连图出图失败${lbl ? ' · ' + lbl : ''}`,
        err: String((e && e.message) || e || '未知错误'),
        pos: s.pos, neg: s.neg, seed: s.seed, w: s.sz.w, h: s.sz.h,
        steps: s.o.steps, cfg: s.o.cfg, took: 0,
        params: shotParamsText(),
        wf: s.wf ? JSON.stringify(s.wf, null, 2) : '（还没走到提交工作流这一步）'
      });
    } catch (e2) { }
    throw e;
  } finally {
    genBusy = false;
    genOwner = '';
    genAbort = false;
    curPid = null;
    genCtl = null;
  }
}
