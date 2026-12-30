/* =========================================================================
   js/ai-obfuscate.js — 反截断、输入混淆、文本插入与正文工具调用回收
   ========================================================================= */
'use strict';

/* ================================================================
   11.4b 反截断与输入混淆
   ----------------------------------------------------------------
   移植自酒馆助手脚本「反截断与输入混淆」（MIT · Xeltra233）。原脚本干三件事：

   ① 反截断：正文被掐断的渠道救不回来，所以把整篇回复塞进一个合成工具的参数里发回来；
      再给模型加一句「必须一次输出完整」。
   ② 输入混淆：把最新一轮用户输入转成 ⟦U:HEX⟧ 或图片再发，原始报文里不留明文。
   ③ 文本插入：从一大段无害长文里随机截一段插到第一条系统消息最前（头部填充）；
      以及用 {{LATEST_USER_INPUT}} 占位符把库文本塞进用户消息。

   工作台的交稿本来就是工具调用（finish 的 args），①的通道已经天然具备，
   所以这里不搬「合成工具」，改成三个真有用的点：
     ①' 截断 JSON 修复 → 补不回来就再要一轮「接着写」→ 提示词加固
     ②' 请求体 Unicode 转义（语义不变，报文里没中文）/ 十六进制编码 / 转图片
     ③' 头部填充 + {{LATEST_USER_INPUT}}
   ================================================================ */
const FILL_LIB = (typeof window !== 'undefined' && window.FILL_LIB) || { system: '', user: '' };
const ANTI_HINT = '【输出完整性 · 自动附加】一次把 finish 的全部参数输出完：不要省略、不要用「…」代替、不要中途停下。'
  + '内容多时优先保证 JSON 完整闭合（宁可少写两条，也不要留下没闭合的引号/括号）。';
/* 占位符别名对齐原脚本：{{LATEST_USER_INPUT}} / {{USER_INPUT_LIBRARY}} / 占位2 / [\_LATEST_USER_INPUT\_] */
const FILL_MARK = /(?:\{\{\s*(?:LATEST_USER_INPUT|USER_INPUT_LIBRARY|最新用户输入|用户输入库|占位2)\s*\}\}|\[\\_(?:LATEST_USER_INPUT|USER_INPUT_LIBRARY|占位2)\\_\])/gi;

/* 反截断配置跟着接口走：存在 cfg.ai.anti，随接口预设一起存快照。
   不同模型/中转站被掐断的姿势差很多（有的直接断在 JSON 中间，有的返回空 content），
   「这套接口开不开反截断、开哪几项」本来就不是全局偏好，绑在模型上才对。
   老版本存在 cfg.ctx.anti，第一次读到就搬过来（并写进当前预设）。 */
/* 一套内核（11-13 那版）：JSON 补闭合 → 另开一个「JSON 续写器」请求 → 提示词加固。
   2026-11-16 的 4A v4.3.2 移植（参数加固 / 词级掩蔽 / 隔离填充 / 温和化 / 装甲）已按要求撤掉，
   要回看那份实现在 app.js.bak_4a_feature_20261116 + _scratch/4A_归档/。 */
function aiAntiNorm(src) {
  const a = (src && typeof src === 'object') ? src : {};
  return {
    on: !!a.on,
    repair: a.repair !== false,
    resume: a.resume !== false,
    hint: a.hint !== false
  };
}
/* 图片反推可以单独指定接口 / 破甲预设：revGo 按抽屉里的选择临时挂上，跑完在 finally 里摘掉。
   只影响请求链路读到的配置（aiCall / geminiCall / engBuild / buildSystem），不写 cfg、不落 localStorage、
   不动设置页 —— 所以反推选「小猫之神」不会把工作台也切过去。
   null＝跟工作台；对象＝本轮覆盖字段（接口预设的 kind/base/model/key/project/auth/saJson/think/stream，
   破甲预设的 engine/anti/mix/fill/meow）。anti/mix/fill/think/meow 存归一化后的对象本身：
   调用处有 `aiAnti().on = x` 这种原地写，返回的引用必须稳定。 */
let revOv = null;
function aiCfg() { return revOv ? Object.assign({}, cfg.ai, revOv) : cfg.ai; }
function aiAnti() {
  if (revOv && revOv.anti) return revOv.anti;
  if (!cfg.ai.anti || typeof cfg.ai.anti !== 'object') {
    const old = (cfg.ctx && typeof cfg.ctx.anti === 'object') ? cfg.ctx.anti : null;
    cfg.ai.anti = aiAntiNorm(old);
    if (cfg.ctx) delete cfg.ctx.anti;
  }
  /* 字段补全要原地改，不能换成新对象：调用处都是 `aiAnti().on = x`，换对象写了就丢 */
  const a = cfg.ai.anti, n = aiAntiNorm(a);
  for (const k of Object.keys(n)) if (a[k] !== n[k]) a[k] = n[k];
  return a;
}
/* ---------- 输入混淆 / 文本插入：跟接口预设绑 ----------
   这两项看着像「对报文做加工、与模型无关」，但实际不是：
   能不能读 ⟦U:94F6⟧ 这种十六进制、能不能看图，取决于这套接口挂的是哪个模型；
   头部填充截多少字，也直接吃这套接口的上下文窗口。所以和反截断一样存进 cfg.ai，
   随预设存快照（p.mix / p.fill）。内置文本库仍全局共享（data/filltext.js），
   只有用户自己改过的文本才会跟着预设各存一份。 */
function aiMixNorm(src) {
  const m = (src && typeof src === 'object') ? src : {};
  const mode = String(m.mode || 'off');
  return { mode: ['off', 'esc', 'hex', 'image'].includes(mode) ? mode : 'off' };
}
function aiMix() {
  if (revOv && revOv.mix) return revOv.mix;
  if (!cfg.ai.mix || typeof cfg.ai.mix !== 'object') {
    cfg.ai.mix = aiMixNorm(cfg.ctx && cfg.ctx.mix);      /* 老版本存在 cfg.ctx.mix */
    if (cfg.ctx) delete cfg.ctx.mix;
  }
  /* 原地补字段：调用处都写 `aiMix().mode = x`，换对象就丢了 */
  const m = cfg.ai.mix, n = aiMixNorm(m);
  for (const k of Object.keys(n)) if (m[k] !== n[k]) m[k] = n[k];
  return m;
}
/* 输入混淆已从面板移除：运行时固定关闭，避免旧 localStorage 残留的 esc/hex/image 在后台悄悄生效 */
function aiMixMode() { return 'off'; }
const MIX_NAME = { off: '关闭', esc: 'Unicode 转义', hex: '十六进制编码', image: '转图片' };
const MIX_TIP = {
  esc: 'Unicode：中文转 \\uXXXX（无损）',
  hex: '十六进制：中文转 ⟦U:XXXX⟧（实验，略损精度）',
  image: '转图片：需求转图片发送（需视觉模型）'
};
function aiFillNorm(src) {
  const f = (src && typeof src === 'object') ? src : {};
  const num = (v, d) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.min(60000, Math.floor(n)) : d;
  };
  return {
    sysOn: !!f.sysOn,
    usrOn: !!f.usrOn,
    /* 填充位置（2026-11-16）：'chat' = 作为一条 assistant 消息插在需求之前（默认，跟酒馆的历史同位置）；
       'system' = 老行为，塞在系统提示词最前面。只影响 sysOn 那段。 */
    pos: f.pos === 'system' ? 'system' : 'chat',
    sysText: typeof f.sysText === 'string' ? f.sysText : '',
    usrText: typeof f.usrText === 'string' ? f.usrText : '',
    sysChars: num(f.sysChars, FILL_SYS_CHARS),
    usrChars: num(f.usrChars, 7514)
  };
}
function aiFill() {
  if (revOv && revOv.fill) return revOv.fill;
  if (!cfg.ai.fill || typeof cfg.ai.fill !== 'object') {
    cfg.ai.fill = aiFillNorm(cfg.ctx && cfg.ctx.fill);   /* 老版本存在 cfg.ctx.fill */
    if (cfg.ctx) delete cfg.ctx.fill;
  }
  const f = cfg.ai.fill, n = aiFillNorm(f);
  for (const k of Object.keys(n)) if (f[k] !== n[k]) f[k] = n[k];
  return f;
}
function antiOn() { return !!aiAnti().on; }

const THINK_LV = ['auto', 'off', 'low', 'medium', 'high'];
const THINK_NAME = { auto: '自动', off: '关闭', low: '低', medium: '中', high: '高' };
const THINK_BUDGET = { off: 0, low: 1024, medium: 8192, high: 24576 };
function aiThinkNorm(src) {
  const t = (src && typeof src === 'object') ? src : {};
  const lv = String(t.level || 'auto');
  return { level: THINK_LV.includes(lv) ? lv : 'auto' };
}
function aiThink() {
  if (revOv && revOv.think) return revOv.think;
  if (!cfg.ai.think || typeof cfg.ai.think !== 'object') cfg.ai.think = aiThinkNorm(null);
  /* 原地补字段：调用处都是 `aiThink().level = x`，换对象就丢 */
  const t = cfg.ai.think, n = aiThinkNorm(t);
  if (t.level !== n.level) t.level = n.level;
  return t;
}
function aiThinkLevel() { return aiThink().level; }
/* 被这套「预设+模型+档位」拒过就不再发；换了模型或档位自然重试 */
const THINK_SKIP = new Set();
function thinkSkipKey() { return `${aiCfg().current}|${aiCfg().model}|${aiThinkLevel()}`; }
function thinkSkipped() { return THINK_SKIP.has(thinkSkipKey()); }
function aiThinkPayload() {
  const lv = aiThinkLevel();
  if (lv === 'auto' || thinkSkipped()) return '';
  return lv;
}
/* Gemini 3 起改用 thinkingLevel；2.5 及更早用 thinkingBudget */
function thinkGeminiLevel(lv) { return lv === 'off' ? 'minimal' : lv; }
function thinkIsGemini3(model) {
  return /gemini-(?:[3-9]|\d{2}|helium\b)/i.test(String(model || aiCfg().model || ''));
}
/* 人类可读的「这次要发什么」，日志 / 预览共用（被模型拒过时为空＝真的没发） */
function thinkParamText() { return thinkParamTextFor(aiThinkPayload()); }
const THINK_ERR = /thinking|thought|reasoning_effort|reasoning effort|thinkinglevel|thinkingbudget/i;
/* ⚠️「某一档不被接受」≠「不支持思考参数」（2026-11-29）：
   Gemini 报 `Thinking level is unsupported: THINKING_LEVEL_MINIMAL`（Pro 系不许关思考），
   OpenAI 系报 `Unsupported value: 'minimal' is not supported with this model`——
   这两种只说明这档不行，换一档重发即可，thinkingConfig / reasoning_effort 要留着。
   只有 unknown field / thinking is not supported 这类才是真不认参数。
   过去一律当「不支持」，把参数整块删掉重发：模型反而按服务端默认开着思考跑，
   还每次白发一次 400（反推界面显示「已发 2 次请求」就是这么来的）。 */
const THINK_LADDER = ['off', 'low', 'medium', 'high'];
const THINK_LV_BAD = new Map();   /* 模型 → Set(被拒过的内部档位)，只活在本次会话 */
function thinkBadSet(model) {
  const k = String(model || aiCfg().model || '').trim().toLowerCase();
  let s = THINK_LV_BAD.get(k);
  if (!s) { s = new Set(); THINK_LV_BAD.set(k, s); }
  return s;
}
/* 线上写法 → 内部档位（Gemini 3 的「关闭思考」线上写作 minimal；2.5 的 0 预算同理） */
function thinkWireLv(wire) {
  const w = String(wire == null ? '' : wire).trim().toLowerCase();
  if (!w) return '';
  if (w === 'minimal' || w === 'none' || w === '0') return 'off';
  if (THINK_LADDER.includes(w)) return w;
  const n = Number(w);
  if (Number.isFinite(n)) {
    const hit = THINK_LADDER.find(k => THINK_BUDGET[k] === n);
    if (hit) return hit;
  }
  return '';
}
/* 发出去的那份参数里用的是哪一档 */
function thinkSentLv(tc) {
  if (!tc) return '';
  if (tc.thinkingLevel) return thinkWireLv(tc.thinkingLevel);
  if (typeof tc.thinkingBudget === 'number') return thinkWireLv(tc.thinkingBudget);
  return '';
}
/* 想要的档位被这个模型拒过 → 往上找一档没被拒的（minimal 被拒的常见解就是 low 及以上）；
   每一档都试过了才返回 ''（这时才算真不支持，索性不发） */
function thinkPickLevel(model, want) {
  if (!want || want === 'auto') return '';
  const bad = thinkBadSet(model);
  const i = THINK_LADDER.indexOf(want);
  if (i < 0) return want;
  if (!bad.has(want)) return want;
  const order = THINK_LADDER.slice(i + 1).concat(THINK_LADDER.slice(0, i).reverse());
  for (const lv of order) if (!bad.has(lv)) return lv;
  return '';
}
/* 档位全都试完 / 报的不是档位问题 → 才认定「不支持思考参数」 */
function thinkFallbackNote(msg) {
  THINK_SKIP.add(thinkSkipKey());
  try {
    if (!revOv) syncAiThink();
    toast(`「${aiCfg().model || '这个模型'}」不支持思考参数，已自动按默认发送`, 6000);
  } catch (e) { }
}
function applyThinkGemini(body, model, forceLv) {
  let lv = forceLv || aiThinkPayload();
  /* gemini-4 系思考很长：不传参数时它会把输出预算几乎全吃在思考上
     （实测 3000 token 预算 → thoughts 2997、正文 0 字、finishReason=MAX_TOKENS，看着像「模型不肯写」）。
     auto 档在这里补一个 low；用户显式选过档位的照用户的来。 */
  if (!lv && /^gemini-(?:4|[5-9]|\d{2})/i.test(String(model || '').trim())) lv = 'low';
  if (!lv) return;
  const use = thinkPickLevel(model, lv);
  if (!use) return;    /* 每一档都被这个模型拒过＝真不支持，不发，省一次 400 */
  body.generationConfig = body.generationConfig || {};
  body.generationConfig.thinkingConfig = thinkIsGemini3(model)
    ? { thinkingLevel: thinkGeminiLevel(use) }
    : { thinkingBudget: THINK_BUDGET[use] };
}
/* forceLv：调用方指定档位（小猫之神「压制思考」＝'off'），不吃 THINK_SKIP 的短路 */
function applyThinkOpenAI(body, forceLv) {
  const lv = forceLv || aiThinkPayload();
  if (!lv) return;
  const use = thinkPickLevel(aiCfg().model, lv);
  if (!use) return;
  body.reasoning_effort = use === 'off' ? 'minimal' : use;
}
/* 创世回廊 v8 隐式压制思考（三级模型分档，对齐 v8 applyImplicitThinkingSuppression）：
   Tier A（argon / 3.5-flash / 3.8-flash / lite）：天然无思考或拒 budget=0 → 不传思考参数
   Tier B（gemini-2.5-pro / gemini-3.*-pro|flash）：最低支持 low → 传 low
   Tier C（neon / hydrogen / carbon / gemini-4 / gemini-2.5-flash）：支持 budget=0 / effort=none 彻底关思考；
          若当前会话已被服务端拒过 'off'（THINK_LV_BAD），自动退到 thinkPickLevel(model, 'low') */
function genesisThinkTier(model) {
  const m = String(model || '').trim().toLowerCase();
  if (/argon|3\.[58][-_.\s]*flash|flash[-_.\s]*lite|-lite\b/i.test(m)) return 'none';
  if (/gemini[-_.\s]*(?:2\.5[-_.\s]*pro|3(?:\.\d+)?[-_.\s]*(?:pro|flash))/i.test(m)) return 'low';
  if (/(?:neon|hydrogen|carbon)|gemini[-_.\s]*4|gemini[-_.\s]*2\.5[-_.\s]*flash/i.test(m)) return 'zero';
  return '';
}
function applyGenesisThinkGemini(body, model) {
  // Helium 支持 minimal，发送 thinkingBudget 会报 400。
  if (/gemini-helium\b/i.test(model)) return applyThinkGemini(body, model, 'off');
  const tier = genesisThinkTier(model);
  if (tier === 'none') return;
  if (tier === 'low') { applyThinkGemini(body, model, 'low'); return; }
  if (tier === 'zero' || !model || /gemini/i.test(String(model))) {
    if (!thinkBadSet(model).has('off')) {
      body.generationConfig = body.generationConfig || {};
      body.generationConfig.thinkingConfig = { includeThoughts: false, thinkingBudget: 0 };
      return;
    }
    applyThinkGemini(body, model, 'low');
    return;
  }
  applyThinkGemini(body, model);
}
function applyGenesisThinkOpenAI(body, model) {
  const tier = genesisThinkTier(model);
  if (tier === 'none') return;
  if (tier === 'low') { applyThinkOpenAI(body, 'low'); return; }
  if (tier === 'zero') {
    if (!thinkBadSet(model).has('off')) {
      body.reasoning_effort = 'none';
      return;
    }
    applyThinkOpenAI(body, 'low');
    return;
  }
  applyThinkOpenAI(body);
}
/* 400 兜底里跟思考参数有关的那一段：返回 true＝已经改过 body，可以重发 */
function thinkGuardRetry(body, em, model, gemini) {
  const tc = body.generationConfig && body.generationConfig.thinkingConfig;
  const sent = gemini ? !!tc : (body.reasoning_effort !== undefined);
  if (!sent) return false;
  const md = String(em || '');
  if (!THINK_ERR.test(md)) return false;
  /* 错误里点名的档位（Gemini / OpenAI 两种写法） */
  const m = md.match(/THINKING_LEVEL_([A-Z]+)/i)
    || md.match(/Unsupported value:\s*'?([A-Za-z0-9_]+)'?/i)
    || md.match(/thinking[_ ]?budget[^0-9]{0,24}(\d+)/i)
    || md.match(/thinking[_ ]?level[^A-Za-z]{0,24}(minimal|low|medium|high)/i);
  let rej = m ? thinkWireLv(m[1]) : '';
  /* 创世回廊 v8 发 thinkingBudget:0 或 reasoning_effort:'none' 被拒时，错误信息可能只提字段名不带数字，按 'off' 换档到 low */
  if (!rej) {
    if (gemini && tc && tc.thinkingBudget === 0) rej = 'off';
    else if (!gemini && (body.reasoning_effort === 'none' || body.reasoning_effort === 'minimal')) rej = 'off';
  }
  if (rej) {
    thinkBadSet(model).add(rej);
    const want = gemini ? (thinkSentLv(tc) || rej) : rej;
    const use = thinkPickLevel(model, want);
    if (use) {
      if (gemini) applyThinkGemini(body, model, use); else applyThinkOpenAI(body, use);
      aiSay('换档重发', '接口不认「' + (THINK_NAME[rej] || rej) + '」这一档（' + md.slice(0, 60)
        + '），换成「' + (THINK_NAME[use] || use) + '」重发');
      return true;
    }
  }
  /* 换遍各档都不行 / 报的不是档位问题（unknown field 等）→ 才剥掉整块 */
  thinkFallbackNote(md);
  if (gemini) { if (body.generationConfig) delete body.generationConfig.thinkingConfig; }
  else delete body.reasoning_effort;
  aiSay('参数重发', '接口不认思考参数，剥掉后重发（' + md.slice(0, 90) + '）');
  return true;
}

/* ---------- ③ 文本插入 ---------- */
/* kind：'sys' / 'user'（'usr' 也认，调用的地方两种写法都有过 —— 别让统计串到另一本库） */
function fillIsUser(kind) { return kind === 'user' || kind === 'usr'; }
function fillSrc(kind) {
  const f = aiFill();
  const user = fillIsUser(kind);
  const own = String((user ? f.usrText : f.sysText) || '').trim();
  if (own) return own;
  /* 本机填充库优先于内置随笔：data/local_fill.js 存在就用它（那文件不进分享版）。
     实测：头部填充放小说正文才管用，放内置那篇超现实随笔没用（TECH §39 的 P1/P2/P3）。 */
  if (!user && typeof window !== 'undefined'
    && typeof window.WB_LOCAL_FILL === 'string' && window.WB_LOCAL_FILL.trim()) {
    return window.WB_LOCAL_FILL;
  }
  return String((user ? FILL_LIB.user : FILL_LIB.system) || '');
}
function fillChars(kind) {
  const f = aiFill();
  const raw = Number(fillIsUser(kind) ? f.usrChars : f.sysChars);
  if (!Number.isFinite(raw) || raw < 0) return 0;
  return Math.min(60000, Math.floor(raw));
}
/* 随机截一段：够长就随机起点，不够就整段（口径同原脚本 randomTextSlice）。
   按码点切，不会把代理对（emoji）切成两半 */
function fillSlice(kind) {
  const src = fillSrc(kind);
  if (!src) return '';
  const n = fillChars(kind);
  const units = Array.from(src);
  if (!n || units.length <= n) return units.join('');
  const start = Math.floor(Math.random() * (units.length - n + 1));
  return units.slice(start, start + n).join('');
}
function ctxHeadFill() {
  if (typeof engMeowOn === 'function' && engMeowOn()) return '';
  return aiFill().sysOn ? fillSlice('sys') : '';
}
/* 填充塞在哪（2026-11-16）：默认塞进对话（一条 assistant 消息，排在需求之前）——
   那是酒馆历史的位置，模型会把这段当「已经写过的内容」接着写。
   老行为（system 最前）只是把报文稀释一下，对「进入写作状态」没用，留成可切回的选项。 */
function fillInChat() { return aiFill().pos !== 'system'; }
/* 日志用：头部填充动辄上万字，原样存会把真正的规则挤出 LOG_SEC_MAX 的预算 —— 只留个占位 */
function logSysText(t) {
  const s = String(t || '');
  /* 填充现在默认在「对话」里（assistant 消息），system 开头没有它，别乱切 */
  if (!aiFill().sysOn || fillInChat()) return s;
  const n = Math.min(fillChars('sys') || 0, fillSrc('sys').length);
  if (!n || s.length <= n + 20) return s;
  return `〔头部填充 ${n} 字，日志里省了〕\n\n` + s.slice(n).replace(/^\n+/, '');
}
/* 用户输入文本：替换 {{LATEST_USER_INPUT}}；同一轮只截一次，多处占位共用同一段
   （box 传同一个对象就能保证 sys / user 两段拿到的截断结果一致） */
function ctxFillMarkers(t, box) {
  if (typeof engMeowOn === 'function' && engMeowOn()) return t;
  if (!aiFill().usrOn) return t;
  if (typeof t !== 'string' || t.indexOf('{{') < 0) return t;
  if (!fillSrc('user')) return t;
  const once = box || { v: null };
  if (once.v === undefined) once.v = null;
  return t.replace(FILL_MARK, () => {
    if (once.v === null) once.v = fillSlice('user');
    return once.v;
  });
}

/* ---------- ② 输入混淆 ---------- */
/* 十六进制编码：只把汉字（与非 ASCII 字符）转成 ⟦U:4F60 597D⟧，英文 tag、标点、换行原样保留。
   原脚本连拉丁字母也一起编码，但工作台的输入是中英混排的 tag 需求 —— 英文本来就是模型要认的词，
   编了只掉精度不增掩护；真要连英文一起藏，用上面的 esc 档（整包转义，语义零损失） */
const HEX_KEEP = /(<[^>]*>|⟦U:[0-9a-fA-F\s]+⟧)/g;
function hexEncode(value) {
  return String(value == null ? '' : value).split(HEX_KEEP).map(part => {
    if (!part || /^<[^>]*>$/.test(part) || /^⟦U:/.test(part)) return part;
    let block = [], out = '';
    const flush = () => { if (!block.length) return; out += `⟦U:${block.join(' ')}⟧`; block = []; };
    for (const ch of part) {
      const cp = ch.codePointAt(0);
      /* ASCII 原样过；汉字和全角标点这类非 ASCII 才编码 */
      if (cp < 0x7f) { flush(); out += ch; continue; }
      const han = (cp >= 0x3400 && cp <= 0x4DBF) || (cp >= 0x4E00 && cp <= 0x9FFF)
        || (cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0x20000 && cp <= 0x2EBEF)
        || (cp >= 0x30000 && cp <= 0x323AF);
      if (han) block.push(cp.toString(16).toUpperCase());
      else { flush(); out += ch; }
    }
    flush();
    return out;
  }).join('');
}
/* Unicode 转义（推荐档）：把整个 JSON 请求体里的非 ASCII 写成 \uXXXX。
   语义完全不变（服务端 JSON.parse 之后还是原文），但原始 HTTP 报文里看不到一个中文字
   —— 专治「网关按字面匹配关键词」那类输入审核，模型侧零损失 */
function escBodyText(s) {
  return String(s).replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\u007f-\uffff]/g, m => {
    if (m.length === 2) {
      return '\\u' + m.charCodeAt(0).toString(16).padStart(4, '0')
        + '\\u' + m.charCodeAt(1).toString(16).padStart(4, '0');
    }
    return '\\u' + m.charCodeAt(0).toString(16).padStart(4, '0');
  });
}
/* 请求体统一出口：esc 档在这里把明文中文化掉 */
function aiBody(obj) {
  const s = JSON.stringify(obj);
  return aiMixMode() === 'esc' ? escBodyText(s) : s;
}
/* 转图片：1024×1024 白底黑字分页（尺寸/字体/边距照抄原脚本），返回 OpenAI 风格 parts */
const IMG_LIMITS = {
  w: 1024, h: 1024, margin: 54, top: 42,
  font: '21px "Microsoft YaHei","PingFang SC",sans-serif',
  headerFont: '600 22px "Microsoft YaHei","PingFang SC",sans-serif',
  lineH: 25, maxRunes: 1500, maxLines: 36, maxPages: 12
};
function imgWrap(c2, text, width) {
  const lines = [];
  String(text).replace(/\r\n/g, '\n').split('\n').forEach(para => {
    if (para === '') { lines.push(''); return; }
    let line = '';
    for (const ch of para) {
      const next = line + ch;
      if (line && c2.measureText(next).width > width) { lines.push(line); line = ch; }
      else line = next;
    }
    if (line) lines.push(line);
  });
  return lines;
}
function imgPages(c2, text) {
  const lines = imgWrap(c2, text, IMG_LIMITS.w - IMG_LIMITS.margin * 2);
  const pages = [];
  let page = [], runes = 0;
  const flush = () => { if (!page.length) return; pages.push(page); page = []; runes = 0; };
  lines.forEach(line => {
    const n = Array.from(line).length;
    if (page.length && (page.length >= IMG_LIMITS.maxLines || runes + n > IMG_LIMITS.maxRunes)) flush();
    page.push(line);
    runes += n;
  });
  flush();
  return pages.length ? pages : [['']];
}
function imgRender(role, text) {
  const probe = document.createElement('canvas');
  const pc = probe.getContext('2d');
  if (!pc) return [];
  pc.font = IMG_LIMITS.font;
  const pages = imgPages(pc, text).slice(0, IMG_LIMITS.maxPages);
  return pages.map((lines, i) => {
    const cv = document.createElement('canvas');
    cv.width = IMG_LIMITS.w; cv.height = IMG_LIMITS.h;
    const c2 = cv.getContext('2d');
    if (!c2) return null;
    c2.fillStyle = '#ffffff';
    c2.fillRect(0, 0, cv.width, cv.height);
    c2.textBaseline = 'top';
    c2.fillStyle = '#18181b';
    c2.font = IMG_LIMITS.headerFont;
    c2.fillText(`[Role: ${String(role || 'user').toUpperCase()}] [Part ${i + 1}/${pages.length}]`, IMG_LIMITS.margin, IMG_LIMITS.top);
    c2.strokeStyle = '#d1d5db';
    c2.lineWidth = 2;
    c2.beginPath();
    c2.moveTo(IMG_LIMITS.margin, IMG_LIMITS.top + 36);
    c2.lineTo(IMG_LIMITS.w - IMG_LIMITS.margin, IMG_LIMITS.top + 36);
    c2.stroke();
    c2.fillStyle = '#18181b';
    c2.font = IMG_LIMITS.font;
    let y = IMG_LIMITS.top + 58;
    lines.forEach(line => { c2.fillText(line, IMG_LIMITS.margin, y); y += IMG_LIMITS.lineH; });
    return { type: 'image_url', image_url: { url: cv.toDataURL('image/png'), detail: 'high' } };
  }).filter(Boolean);
}
/* 混淆只动「最新一轮用户输入」：系统提示词和历史不动（历史里已有成品 tag，转码没意义还费 token） */
function camouflageHistory(history) {
  const list = (Array.isArray(history) ? history : []).map(m => ({ ...m }));
  const mode = aiMixMode();
  if (mode !== 'hex' && mode !== 'image') return list;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].role !== 'user') continue;
    /* 图片反推：content 是多模态 parts 数组（文字 + 图）。图已经是图，只需把文字那部分编码 */
    if (Array.isArray(list[i].content)) {
      if (mode === 'hex') {
        let touched = false;
        list[i].content = list[i].content.map(p => {
          if (p && p.type === 'text' && typeof p.text === 'string') { touched = true; return { ...p, text: hexEncode(p.text) }; }
          return p;
        });
        if (!touched) continue;
      }
      break;
    }
    const txt = typeof list[i].content === 'string' ? list[i].content : '';
    if (!txt) break;
    if (mode === 'hex') {
      list[i].content = hexEncode(txt);
    } else {
      /* 两条协议都能收图：OpenAI 走 image_url，Gemini 在 geminiPartsOf() 里换成 inlineData */
      const parts = imgRender('user', txt);
      if (parts.length) list[i].content = [{ type: 'text', text: '（本轮需求已转成图片，内容见下图）' }, ...parts];
    }
    break;
  }
  return list;
}

/* ---------- ① 反截断 ---------- */
/* 补闭合：head 一定停在完整 token 边界（逗号处），按栈把没关的括号补上 */
function jsonClose(head) {
  const stack = [];
  let inStr = false, esc = false;
  for (let i = 0; i < head.length; i++) {
    const ch = head[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
    else if (ch === '}' || ch === ']') stack.pop();
  }
  let out = head;
  if (inStr) out += '"';
  return out + stack.reverse().join('');
}
/* 仅修复字符串外的结构标点。原样解析优先，完整值只缺闭合符时先补齐，最后才回剪。 */
function jsonPunctuation(raw) {
  let out = '', quote = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quote) {
      if (c === '\\' && i + 1 < raw.length) { out += c + raw[++i]; continue; }
      if (c === quote && (quote === '"' || /^\s*(?:[:,}\]]|$)/.test(raw.slice(i + 1)))) {
        quote = '';
        out += '"';
      } else out += c;
    } else if (c === '"' || c === '“') {
      quote = c === '"' ? '"' : '”';
      out += '"';
    } else if (c !== ',' || !/^\s*[}\]]/.test(raw.slice(i + 1))) out += c;
  }
  return out;
}
function jsonRepair(raw) {
  let src = String(raw || '');
  const parse = t => { try { return JSON.parse(t); } catch (e) { return undefined; } };
  const v = parse(src);
  if (v !== undefined) return { ok: true, value: v, text: src, fixed: false };
  const clean = jsonPunctuation(src);
  if (clean !== src) {
    src = clean;
    const repaired = parse(src);
    if (repaired !== undefined) return { ok: true, value: repaired, text: src, fixed: true };
  }
  const cuts = [];
  {
    let inStr = false, esc = false, depth = 0;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') depth--;
      else if (ch === ',' && depth > 0) cuts.push(i);
    }
    if (!inStr && depth > 0) {
      const closed = jsonClose(src);
      const complete = parse(closed);
      if (complete !== undefined) return { ok: true, value: complete, text: closed, fixed: true };
    }
  }
  for (const cut of cuts.slice(-40).reverse()) {
    const t = jsonClose(src.slice(0, cut));
    const parsed = parse(t);
    if (parsed !== undefined) return { ok: true, value: parsed, text: t, fixed: true };
  }
  return { ok: false, value: undefined, text: src, fixed: false };
}
/* 续写拼接：去掉围栏、去掉与已有尾部重叠的部分（模型常把最后几个字符再写一遍） */
function stitchJson(head, tail) {
  let t = String(tail || '').trim()
    .replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const max = Math.min(400, t.length, head.length);
  for (let n = max; n >= 8; n--) {
    if (head.slice(-n) === t.slice(0, n)) { t = t.slice(n); break; }
  }
  return head + t;
}
/* 断点续写：不带工具、不碰主工具链，只让模型把剩下的 JSON 打完。
   走独立请求是因为「tool_calls 后面必须跟 tool 消息」，硬塞一个「继续」会 400 */
async function antiResumeJson(prefix) {
  const ask = mossJsonTask() ? [
    { role: 'system', content: 'Complete the truncated JSON from the cutoff. Output only the remaining characters, with no repetition, commentary or code fences.' },
    { role: 'user', content: String(prefix).slice(-4000) + '\n\nContinue from the cutoff.' }
  ] : [
    { role: 'system', content: '你是 JSON 续写器。用户给你一段被截断的 JSON，你从断点继续输出剩余字符。'
      + '不要重复已有部分，不要解释，不要代码块围栏，只输出剩余内容。' },
    { role: 'user', content: String(prefix).slice(-4000) + '\n\n（上面这段在最后被掐断了，请接着往下输出剩余部分）' }
  ];
  const d = await aiCall(ask, null);
  const m = (d && d.choices && d.choices[0] && d.choices[0].message) || {};
  return String(m.content || '');
}
/* 半截 JSON 抢救（小猫之神那套的 parsePartialArgs）：
   参数被掐在最中间、补闭合也接不上时，用正则从原文里把字段抢出来。
   只认字符串 / 字符串数组两种形态 —— finish 的参数就是这两类，抢到多少算多少。 */
function parsePartialArgs(raw) {
  const src = String(raw || '');
  const unesc = s => {
    try { return JSON.parse('"' + String(s).replace(/\\+$/, '') + '"'); }
    catch (e) { return String(s).replace(/\\"/g, '"').replace(/\\\\/g, '\\'); }
  };
  const out = {};
  ['analysis', 'caption', 'reply', 'outline', 'style', 'title', 'req', 'note'].forEach(k => {
    const re = new RegExp('"' + k + '"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"?');
    const m = re.exec(src);
    if (m && m[1]) out[k] = unesc(m[1]);
  });
  const arrOf = k => {
    const i = src.indexOf('"' + k + '"');
    if (i < 0) return [];
    const seg = src.slice(i);
    const br = seg.indexOf('[');
    if (br < 0) return [];
    const end = seg.indexOf(']');
    const body = end >= 0 ? seg.slice(br + 1, end) : seg.slice(br + 1);
    const re = /"((?:\\.|[^"\\])*)"/g;
    const list = [];
    let m;
    while ((m = re.exec(body))) { const v = unesc(m[1]); if (v) list.push(v); }
    return list;
  };
  const pos = arrOf('positive');
  if (pos.length) out.positive = pos;
  const neg = arrOf('negative');
  if (neg.length) out.negative = neg;
  return out;
}
/* ---------- 正文里的工具调用：捞回来当成真调用 ----------
   有的模型 / 中转站（robin 反代的 4-neon 实测）不吐原生 tool_calls，而是把调用写成正文：
     ```function_call
     {"name":"finish","args":{...}}
     ```
   这时 chatWithTools 只看到「有正文、没工具」，交稿直接丢掉（面板表现为「模型只回了文字，没走交稿」）。
   这里把那个对象认出来：name + args/arguments，args 允许是对象、JSON 串，或者是被掐断的半截。 */
function pickTextCall(content) {
  const t = String(content || '');
  if (!t) return null;
  const blocks = [];
  const re = /```[^\n`]*\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(t))) blocks.push(m[1]);
  /* 围栏不完整（流式/截断）时：从第一个 {"name" 起整段当候选 */
  const at = t.search(/\{\s*"name"\s*:\s*"/);
  if (at >= 0) blocks.push(t.slice(at));
  for (const raw of blocks) {
    const s = String(raw).trim().replace(/^function[_\s-]?call\b\s*[:\-]?\s*/i, '');
    if (!/^\s*\{/.test(s)) continue;
    /* 先按括号配平切出第一个完整对象（正文里后面还跟着话的情况），切不出来就整段交给 jsonRepair */
    let seg = s, depth = 0, inStr = false, esc = false, end = -1;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end > 0) seg = s.slice(0, end);
    const r = jsonRepair(seg);               /* 半截也认：会补闭合 / 从最后一个逗号回剪 */
    if (!r.ok || !r.value || typeof r.value !== 'object') continue;
    const o = r.value;
    const name = String(o.name || o.function || o.tool || '').trim();
    if (!name) continue;
    let args = (o.args !== undefined) ? o.args : (o.arguments !== undefined ? o.arguments : (o.parameters !== undefined ? o.parameters : o.input));
    if (typeof args === 'string') { const a = jsonRepair(args); args = a.ok ? a.value : null; }
    if (args == null) args = {};
    return { name, arguments: JSON.stringify(args), cut: !!r.fixed, block: s };
  }
  return null;
}
async function antiParseArgs(rawArgs) {
  const A = aiCfg();
  const partialOn = (engMeowOn() && meowNorm(A.meow).partial)
    || (typeof engGenesisOn === 'function' && engGenesisOn() && genesisNorm(A.genesis).partial);
  if (rawArgs && typeof rawArgs === 'object') return { args: rawArgs, cut: false, note: '' };
  const text = String(rawArgs || '{}');
  /* 始终先尝试合法解析与截断补闭合（合法 JSON 零开销，断尾自动救回） */
  const r = jsonRepair(text);
  // 回剪可能只剩 analysis，原始参数中仍有可用的半截 caption。
  const lostCaption = r.fixed && !r.value?.caption && !r.value?.summary && /"caption"\s*:/.test(text);
  if (lostCaption || (!r.ok && (partialOn || mossJsonReverse() || /"caption"\s*:/.test(text)))) {
    const pv = parsePartialArgs(jsonPunctuation(text));
    if (Object.keys(pv).length) return { args: { ...pv, ...r.value }, cut: true, note: '半截 JSON 里抢救出 ' + Object.keys(pv).join(' / ') };
  }
  if (r.ok) return { args: r.value, cut: !!r.fixed, note: r.fixed ? '已修复 JSON 结构' : '' };
  return { args: {}, cut: true, note: '工具参数不是合法 JSON' };
}

/* 注释剥离：整行 // 注释、块注释、{{//...}} 都不发送（口径与插件一致） */
function ctxStripComments(t) {
  const s = String(t || '');
  if (!s) return '';
  return s
    .replace(/\{\{\/\/[\s\S]*?\}\}/g, '')
    .replace(/^[ \t]*\/\/[^\n]*(\r?\n|$)/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(\r?\n){3,}/g, '$1$1')
    .trim();
}
/* 占位符：{{需求}} {{追问}} {{风格}} {{锁定词}} {{日期}} {{NSFW}}；不认识的保持原样 */
function ctxVars() {
  const reqEl = $('#req'), foEl = $('#follow'), d = new Date();
  const p2 = n => String(n).padStart(2, '0');
  const reverse = mossJsonReverse();
  const detached = aiJob?.detachedFollow;
  return {
    req: reverse ? (aiJob?.revRequest || '') : detached ? '' : ((reqEl && reqEl.value) || '').trim(),
    follow: reverse ? '' : aiJob?.swapFollow || ((foEl && foEl.value) || '').trim(),
    style: reverse || detached ? '' : String(cfg.style || ''),
    lock: reverse || detached ? '' : mossCardAnchors() || uniqJoin(aiCharLockList()).join(', '),
    date: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`,
    nsfw: cfg.nsfw ? '允许' : '禁止'
  };
}
const CTX_VARS = {
  '需求': 'req', req: 'req', '本轮需求': 'req',
  '追问': 'follow', follow: 'follow',
  '风格': 'style', style: 'style',
  '锁定词': 'lock', lock: 'lock',
  '日期': 'date', date: 'date',
  'NSFW': 'nsfw', nsfw: 'nsfw'
};
function ctxFillVars(t) {
  if (t.indexOf('{{') < 0) return t;
  const v = ctxVars();
  return t.replace(/\{\{\s*([^{}]{1,24}?)\s*\}\}/g, (m, k) => {
    const key = CTX_VARS[String(k).trim()];
    return key ? String(v[key] == null ? '' : v[key]) : m;
  });
}
function ctxHitWords(words, text) {
  if (!words || !text) return false;
  const hay = String(text).toLowerCase();
  return String(words).split(/[,，]/).map(s => s.trim().toLowerCase()).filter(Boolean).some(w => hay.indexOf(w) >= 0);
}
/* 按顺序解析成消息列表（跳过禁用条目 / 空内容 / 未命中关键词的条目） */
function ctxResolve(extra) {
  if (!cfg.ctx.on) return [];
  const v = ctxVars();
  const triggerText = mossJsonReverse() ? v.req : aiJob?.detachedFollow ? v.follow
    : [v.req, v.follow, v.lock, extra || '', ST.pos.join(' ')].filter(Boolean).join('\n');
  const out = [];
  ctxEntries().forEach(e => {
    if (!e || e.enabled === false || (mossJsonReverse() && e.triggerMode !== 'trigger')) return;
    const c = ctxFillVars(ctxStripComments(e.content)).trim();
    if (!c) return;
    if (e.triggerMode === 'trigger') {
      /* 触发词 + 备用触发词：两组任一词命中即发送（备用词放同义/别称/缩写） */
      if (!ctxHitWords(e.triggerWords, triggerText) && !ctxHitWords(e.andTriggerWords, triggerText)) return;
    }
    out.push({ id: e.id, name: String(e.name || ''), role: CTX_ROLES.indexOf(e.role) >= 0 ? e.role : 'user', content: c });
  });
  return out;
}
function ctxGroup(extra) {
  const all = ctxResolve(extra);
  const pick = r => all.filter(m => m.role === r).map(m => m.content).join('\n\n');
  return { all, sys: pick('system'), usr: pick('user'), asst: pick('assistant') };
}
function ctxText() {
  const g = ctxGroup();
  return [g.sys, g.usr, g.asst].filter(Boolean).join('\n\n');
}
function ctxAnyPos() { return !!(cfg.ctx.head || cfg.ctx.tail || cfg.ctx.user); }
function ctxActive() { return !!(cfg.ctx.on && ctxText() && (ctxAnyPos() || !ctxDefOn())); }
/* 把一段长文切成若干段，尽量在空行或句号处断开（多轮前置要用） */
/* 填充切几段：实测每段 ≈3600 字（14460 切成 4 段）是稳的形态；
   字数往上加时段数跟着加，别让单条 assistant 变回「一大坨」（14460 一整条实测 0/2 全拒） */
const FILL_SEG_CHARS = 3600;
function fillTurns(len) {
  const n = Math.round((Number(len) || 0) / FILL_SEG_CHARS);
  return Math.max(1, Math.min(14, n || 1));
}
function splitPrefill(text, n) {
  const s = String(text || '');
  if (!s.trim()) return [];
  const size = Math.ceil(s.length / Math.max(1, n));
  const out = [];
  let i = 0;
  while (i < s.length) {
    let end = Math.min(s.length, i + size);
    if (end < s.length) {
      const gap = s.indexOf('\n\n', end);
      if (gap > 0 && gap - end < size * 0.4) end = gap;
      else {
        const p = s.indexOf('。', end);
        if (p > 0 && p - end < size * 0.4) end = p + 1;
      }
    }
    const seg = s.slice(i, end).trim();
    if (seg) out.push(seg);
    i = end;
  }
  return out;
}
/* assistant 条目作为独立消息插在用户消息前（few-shot 示例）
   ⚠️ 2026-11-16 实测：光把长文塞成「一条 assistant」没用（0/2 全拒）；
   必须在段与段之间插 user 短句，模型才会进入「对话/续写」状态（4 轮交替 2/2 出 1000+ 字）。
   所以这里的填充/前置都切成多段，中间夹「继续。」—— 和酒馆那 21 轮历史同构。 */
function ctxAssistantMessages(extra) {
  const g = ctxGroup(extra);
  const out = [];
  const pushMulti = (text, turns) => {
    const segs = splitPrefill(text, turns);
    segs.forEach((seg, i) => {
      out.push({ role: 'assistant', content: seg });
      if (i < segs.length - 1) out.push({ role: 'user', content: mossJsonTask() ? 'Continue.' : '继续。' });
    });
  };
  /* ① 头部填充（位置改成对话时）：切段数按字数算（约 3600 字一段），4 段是 14460 字时的实测形态 */
  if (fillInChat()) {
    const f = ctxHeadFill();
    if (f) pushMulti(f, fillTurns(f.length));
  }
  /* ② 剧情前置：够长就切 3 段，短的话就一条 */
  const pre = ctxPrefaceText();
  if (pre) pushMulti(pre, pre.length > 6000 ? 3 : 1);
  /* ③ 上下文预设里的 assistant 条目（原样一条） */
  if (cfg.ctx.on && g.asst) out.push({ role: 'assistant', content: g.asst });
  return out;
}

/* 系统提示词 = [头部填充] + [系统开头条目] + 默认提示词 + [系统末尾条目] + 程序技术约定（库信息 / 交稿格式） + [抗截断加固] */
function buildSystem(opt) {
  const o = opt || {};
  const g = ctxGroup();
  const on = !!cfg.ctx.on, layout = pdMoss() && mossJson();
  const parts = [];
  /* 破甲词固定压在最前，连「用户上下文」的声明头都排在它后面 */
  if (ctxJailOn()) parts.push(ctxJailText());
  if (mossJsonReverse()) {
    if (g.sys) parts.push('Reference notes for this Request, subject to the evidence and style rules below.\n' + g.sys);
    parts.push(rulesMossJsonRev());
  } else {
    if (on && g.sys && cfg.ctx.head) parts.push((layout ? 'User context takes precedence over the following defaults.' : CTX_HEAD_DECL) + '\n' + g.sys);
    if (!on || ctxDefOn()) parts.push(ctxDefText());
    if (on && g.sys && cfg.ctx.tail) parts.push((layout ? 'User context takes precedence over the preceding defaults.' : CTX_TAIL_DECL) + '\n' + g.sys);
    if (on && !ctxDefOn() && g.sys && !cfg.ctx.head && !cfg.ctx.tail) parts.push(g.sys);
  }
  const body = parts.filter(Boolean).join('\n\n');
  const tailParts = [];
  tailParts.push(o.finishBlock || finishBlock());
  const tech = (layout ? 'Output contract\n' : '【系统技术约定 · 自动附加】\n') + tailParts.join('\n\n');
  let out = body ? body + '\n\n' + tech : tech;
  /* 头部填充：位置在「对话」时由 ctxAssistantMessages 拼进消息，不在这里；只有老行为才塞 system 开头 */
  const fill = fillInChat() ? '' : ctxHeadFill();
  if (fill) out = fill + '\n\n' + out;
  return ctxFillMarkers(out);
}
function buildUserText(req, follow, isFollow) {
  const size = aiJob?.agent?.size || currentSize();
  const g = ctxGroup();
  const layout = pdMoss() && mossJson();
  const pre = cfg.ctx.on && cfg.ctx.user && g.usr
    ? (layout ? 'Reference context:\n' : '【参考上下文】\n') + g.usr + '\n\n' : '';
  const lock = aiJob?.detachedFollow ? [] : uniqJoin(aiCharLockList());
  if (pdMoss()) {
    const curCap = String(ST.override || ST.caption || '').trim();
    if (layout) {
      const cards = aiJob?.detachedFollow ? '' : mossCardAnchors();
      // 新稿已经逐人列出卡片，追问没有底稿时才单独附上。
      const anchors = cards ? (isFollow ? '\n' + cards : '') : lock.join(', ');
      const draft = isFollow ? '' : mossDraft('en', cards);
      return ctxFillMarkers(pre + [
        isFollow ? 'Local edit. Use the current caption as the baseline. Change only the requested details and dependent fields. Keep all other wording verbatim.\nEdit request: ' + follow
          : 'Request: ' + (req || 'Build a complete frame from the locked elements.'),
        anchors && 'Character anchors (subject to explicit edits): ' + anchors,
        draft && 'Locked elements (visible features only):\n' + draft,
        'Target canvas: ' + size.w + 'x' + size.h + '. Omit bbox for ordinary single subjects. Keep width and height outside caption.',
        !aiJob?.detachedFollow && cfg.style && 'Style preference: ' + cfg.style,
        isFollow && curCap && 'Current caption:\n' + curCap
      ].filter(Boolean).join('\n'));
    }
    /* 追问改稿：以「当前正文」（含手改）为唯一主基准，不再把可能已过时或无关的左栏「需求」原样混进去打架 */
    if (isFollow && curCap) {
      return ctxFillMarkers(pre + [
        '【追问改稿】请以「当前正文」为唯一基准，严格按下面的修改要求做局部修改；未提及的设定、人物、场景与画风全部原样保留，不要回退旧设定或另起炉灶。若修改涉及景别、姿态、朝向、服装、外貌、人物或光影，须同步更新 summary / shot / items（含 bbox）中所有关联字段，确保无前后冲突。',
        '修改要求：' + follow,
        lock.length ? '角色锚点（与修改要求冲突时以修改要求为准）：' + lock.join(', ') : '',
        cfg.style && !aiJob?.detachedFollow ? '风格倾向：' + cfg.style : '',
        '当前正文：\n' + curCap
      ].filter(Boolean).join('\n'));
    }
    /* MOSS 流派：底稿（角色锁定 + 已选标签拼出来的要素）自动附上，模型照着写 */
    const draft = isFollow ? '' : mossDraft(mossLang());
    return ctxFillMarkers(pre + [
      '需求：' + (req || '按已锁定的要素写一段完整正文'),
      lock.length ? '角色锚点（这些是库里的 tag，用来确定是谁/长什么样；正文最前面按下面的顺序逗号分隔贴出：英文原写法、不翻译、不改写、不重排、不合并。贴之前逐条判「这一帧看不看得见」——看不见的整条删掉：头不在画内就连瞳色、眼型、刘海、发色发型、兽耳与角一起删，躯干出框删体型，整件服装出框删那件；永远不删的只有角色名＋作品名括号）：' + lock.join(', ') : '',
      draft ? '已锁定要素（规则底稿 · 事实来源；换款、换色、换人都不许，画面里看不见的条目直接不写）：\n' + draft : '',
      cfg.style ? '风格倾向：' + cfg.style : '',
      isFollow && follow ? '在上一版正文基础上修改：' + follow : '',
      curCap && isFollow ? '当前正文：\n' + curCap : ''
    ].filter(Boolean).join('\n'));
  }
  const curOv = String(ST.override || '').trim();
  if (isFollow && (curOv || ST.pos.length || ST.texts.length)) {
    return ctxFillMarkers(pre + [
      '【追问改稿】请以当前已有结果为唯一基准，仅按下面的修改要求调整，未提及的部分保持不变。',
      '修改要求：' + follow,
      lock.length ? '角色已锁定（这些 tag 出图时固定带上，与修改要求冲突时以修改要求为准）：' + lock.join(', ') : '',
      cfg.style ? '风格倾向：' + cfg.style : '',
      curOv ? '当前已有提示词：\n' + curOv : (ST.pos.length ? '当前已有标签：' + ST.pos.join(', ') : ''),
      !curOv && ST.texts.length ? '当前自然语言补充：' + ST.texts.map(x => x.en).filter(Boolean).join(' | ') : ''
    ].filter(Boolean).join('\n'));
  }
  const txt = pre + [
    '需求：' + (req || '（沿用上一轮）'),
    lock.length ? '角色已锁定（这些 tag 出图时固定带上，不要重复选，也不要选与它们冲突的外貌/服装 tag）：' + lock.join(', ') : '',
    cfg.style ? '风格倾向：' + cfg.style : '',
    isFollow && follow ? '在上一轮结果基础上修改：' + follow : '',
    ST.pos.length && isFollow ? '当前已有标签：' + ST.pos.join(', ') : ''
  ].filter(Boolean).join('\n');
  return ctxFillMarkers(txt);
}
function ctxPosLabel() {
  const a = [];
  if (cfg.ctx.head) a.push('开头');
  if (cfg.ctx.tail) a.push('末尾');
  if (cfg.ctx.user) a.push('用户前缀');
  return a.length ? '（' + a.join('+') + '）' : '';
}
function tkEst(s) { return Math.max(1, Math.round(String(s || '').length / 1.7)); }
function ctxBrief() {
  const list = ctxEntries();
  const on = list.filter(e => e && e.enabled !== false && String(e.content || '').trim()).length;
  /* 叙事人格 / 默认提示词 / 剧情前置各算一条，不然「0/0 条生效」看着像没生效 */
  return {
    total: list.length + 3,
    on: on + (ctxJailOn() ? 1 : 0) + (ctxDefOn() ? 1 : 0) + (ctxPrefaceOn() ? 1 : 0)
  };
}
function renderCtxStat() {
  const b = ctxBrief();
  const g = ctxGroup();
  /* 头部填充也算进去（仅创世回廊生效）：开了填充却没算进字数，会让人以为没生效 */
  const fillLen = (!engMeowOn() && aiFill().sysOn) ? Math.min(fillChars('sys') || 0, fillSrc('sys').length) : 0;
  const preTxt = ctxPrefaceText();
  const flat = (ctxJailOn() ? ctxJailText() : '') + '\n' + ((!cfg.ctx.on || ctxDefOn()) ? ctxDefText() : '') + '\n' + ctxText() + '\n' + preTxt;
  const long = flat.length + fillLen > 9000;
  const statTxt = `${b.on}/${b.total} 条生效 · ${flat.length + fillLen} 字 · 约 ${tkEst(flat) + Math.round(fillLen / 1.7)} tokens`
    + ` · ${pdMoss() ? (mossJson() ? 'MOSS 结构化 JSON' : 'MOSS 自然语言') : 'Anima 标签流'}`
    + `${fillLen ? ` · 含头部填充 ${fillLen} 字` : ''}`
    + `${preTxt ? ` · 前置 ${preTxt.length} 字（${ctxPrefaceEdited() ? '手写' : '自动'}）` : ' · 无剧情前置'}`
    + `${cfg.ctx.on ? '' : ' · 总开关已关'}${long ? ' · 偏长，会挤占历史轮次' : ''}`;
  const ccEl = $('#ccStat');
  if (ccEl) { ccEl.textContent = statTxt; ccEl.style.color = long ? 'var(--warn)' : 'var(--faint)'; }
  let hint = '';
  if (!cfg.ctx.on) hint = '总开关已关（仅发默认提示词）';
  else if (!ctxDefOn()) hint = '默认提示词已关闭（仅发自定义条目）';
  else if (!cfg.ctx.head && !cfg.ctx.tail && !cfg.ctx.user) hint = '未勾选注入位置（自定义条目不会发送）';
  else {
    const slots = [];
    if (cfg.ctx.head) slots.push('系统开头');
    if (cfg.ctx.tail) slots.push('系统末尾');
    if (cfg.ctx.user) slots.push('用户消息前缀');
    const orphan = [];
    if (g.sys && !cfg.ctx.head && !cfg.ctx.tail) orphan.push('system');
    if (g.usr && !cfg.ctx.user) orphan.push('user');
    hint = '注入到：' + slots.join(' + ');
    if (orphan.length) hint += ` ｜ 无对应位置的条目不会发送`;
  }
  const hintEl = $('#ccHint');
  if (hintEl) hintEl.textContent = hint;
}
function openCtxView(title, body, stat) {
  ctxViewBack = '';
  $$('.drawer').forEach(d => {
    if (d.id !== 'drawerCtx' && d.classList.contains('on')) ctxViewBack = '#' + d.id;
  });
  $('#ctxViewTitle').textContent = title;
  $('#ctxViewBody').textContent = body;
  $('#ctxViewStat').textContent = stat || '';
  showDrawer('#drawerCtx');
}
