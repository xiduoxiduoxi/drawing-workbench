/* 正文读写、选词、出图、中断和历史均走工作台当前页面。 */
'use strict';

// 酒馆旁路只接收单个终稿工具，不拼入当前画布、词库和上轮对话。
function agentIllustrationRequest(job) {
  const planning = job.mode === 'plan_story';
  const name = planning ? 'finish_plan' : 'finish_caption';
  const str = { type: 'string' }, strings = { type: 'array', items: str };
  const object = properties => ({ type: 'object', properties, required: Object.keys(properties) });
  const parameters = planning ? object({ scenes: {
    type: 'array', minItems: job.count_min, maxItems: job.count_max,
    items: object({ anchor: str, excerpt: str, characters: strings,
      ratio: { type: 'string', enum: ['9:16', '16:9', '1:1', '3:4', '4:3'] } })
  } }) : object({ caption: str, negative: { ...strings, minItems: 4, maxItems: 6 } });
  const sys = planning
    ? '从 <floor_text> 按原文顺序均匀挑选 ' + job.count_min + '～' + job.count_max +
      ' 个最具画面感的不同瞬间。不复述、不续写、不要推演，直接调用 finish_plan({scenes})。' +
      '每幕 anchor 逐字抄自该句或段落末尾连续 10～40 字，保留标点，供插图定位。excerpt 只摘录该瞬间的核心原文段落。' +
      'characters 仅列出镜人名，结合 <preceding_context> 消解他/她，优先用 <known_characters> 的准确 name。ratio 选最适合该画面的画幅。'
    : '以 <full_floor> 为背景，只画 <target_passage> 的一个瞬间，遵从 <edit_note>。一轮直接调用 finish_caption({caption, negative})。' +
      'caption 为 4～8 句连贯英文自然语言，写清景别、构图、动作、环境与光色。只用正向视觉表达，禁 no/not/never/without。' +
      "左右一律 viewer's left/right。出框、遮挡不写。禁质量词、画师名、权重 (x:1.2)、BREAK、下划线 tag。自然融入各人身份、可见外观和服装，严禁串人。" +
      '中分/偏分/露额写分缝和裸露额头，禁 bangs/curtain bangs/parted bangs/hair between eyes。' +
      '除非原文或锚点明确幼态或丰满，女性默认修长成熟的年轻女性比例，young woman, slender, modest bust。' +
      'negative 为 4～6 个场景定制的精简英文短词。不要草稿、结构化正文或解释。';
  const tag = (k, v) => v ? '<' + k + '>\n' + v + '\n</' + k + '>' : '';
  const chars = (job.characters || []).map(c => [
    'name: ' + c.name, c.aliases && 'aliases: ' + c.aliases,
    c.traits && 'traits: ' + c.traits, c.outfit && 'outfit: ' + c.outfit
  ].filter(Boolean).join(' | ')).join('\n');
  const content = [tag('preceding_context', job.context), tag(planning ? 'known_characters' : 'characters', chars),
    tag(planning ? 'floor_text' : 'full_floor', job.text), tag('target_passage', job.focus),
    tag('edit_note', job.extra_hint)].filter(Boolean).join('\n\n');
  return chatWithTools([{ role: 'user', content }], job.mode, {
    sys, noCtx: true, noReplay: true, customFinish: true, maxRounds: 2, background: true, finishName: name,
    tools: [{ type: 'function', function: { name, description: sys.split('。')[0], parameters } }]
  });
}

function agentIllustrationResult(job, response) {
  const raw = String(response.text || '');
  const text = raw.replace(/<(think(?:ing)?|draft)\b[^>]*>[\s\S]*?<\/\1>/gi, '').trim()
    .replace(/^\x60{3}(?:json|text|plaintext|english)?\s*|\s*\x60{3}$/gi, '').trim();
  let data = response.data;
  if (!data) {
    const block = text.match(/\{[\s\S]*\}/)?.[0];
    const parsed = jsonRepair(text.startsWith('[') ? text : block || '{}');
    if (parsed.ok) data = parsed.value?.args ?? parsed.value;
  }
  if (job.mode === 'plan_story') {
    const rows = Array.isArray(data) ? data : data?.scenes;
    const scenes = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (typeof row?.anchor !== 'string' || typeof row.excerpt !== 'string') continue;
      const anchor = row.anchor.trim(), excerpt = row.excerpt.trim();
      if (!anchor || !excerpt || scenes.some(x => x.anchor === anchor)) continue;
      const characters = Array.isArray(row.characters) ? row.characters.filter(x => typeof x === 'string') : [];
      scenes.push({ anchor, excerpt, characters, ratio: row.ratio });
      if (scenes.length === job.count_max) break;
    }
    if (!scenes.length) throw new Error(raw || 'invalid_scenes');
    return { scenes };
  }
  const [prose, neg] = text.split(/(?:^|\n)\s*(?:negative(?: prompt)?|负向词?)\s*[:：]\s*/i);
  const caption = data?.caption ?? (response.data || text.startsWith('{') ? '' : prose.replace(/^(?:caption|positive(?: prompt)?)\s*[:：]\s*/i, ''));
  if (typeof caption !== 'string' || !caption.trim() || caption.includes('{')) throw new Error(raw || 'invalid_caption');
  return { caption: caption.trim(), negative: data?.negative ?? neg ?? [] };
}

async function agentStart() {
  if (!['127.0.0.1', 'localhost'].includes(location.hostname) || window.top !== window) return;
  const worker = crypto.randomUUID();
  let focus = document.hasFocus() ? Date.now() : 0;
  window.addEventListener('focus', () => { focus = Date.now(); });
  window.addEventListener('pagehide', () => {
    const body = new Blob([JSON.stringify({ worker })], { type: 'application/json' });
    navigator.sendBeacon('/api/agent/leave', body);
  });
  const post = async (path, data) => {
    const r = await fetch('/api/agent/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ worker, ...data }), signal: AbortSignal.timeout(25000)
    });
    const out = await r.json();
    if (!r.ok) throw new Error(out.error);
    return out;
  };
  const configured = (a = cfg.ai) => a.kind === 'codex' || !!String(a.kind === 'gemini' && a.auth === 'sa'
    ? a.saJson || '' : a.key || '').trim();
  const busy = () => aiBusy || genBusy || cmPipeBusy || cmHelperBusy || cmImgDraining;
  const req = $('#req');
  let lastInput = REQ_TPL, lastBody, revision;
  function snapshot() {
    const caption = pdMoss() ? String(ST.caption || '') : null;
    const body = JSON.stringify([caption, ST.neg, ST.override]);
    if (body !== lastBody) {
      lastBody = body;
      revision = crypto.randomUUID();
    }
    return { caption, revision, positive: composeShot().trim(), negative: composeNeg(true),
      negative_editable: negTextOf(ST.neg) };
  }

  function validateCaption(text) {
    if (!text.trim() || text.length > 64000) throw new Error('invalid_caption');
    if (text.includes('{')) {
      const { doc } = mossLayoutParts(text);
      const parsed = mossJsonOf(JSON.stringify(doc), true);
      if (!parsed.ok) throw new Error(parsed.why || 'invalid_caption');
    }
  }

  function edit(values) {
    for (const [id, value] of Object.entries(values)) {
      if (value === undefined) continue;
      const editor = $('#' + id);
      editor.value = value;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    }
    saveWork.flush();
  }

  async function run(job) {
    const { id, mode, requirement, options: o = {} } = job;
    const illustration = mode === 'plan_story' || mode === 'illust_draw';
    const temporary = illustration || job.temporary || mode === 'preview';
    const redraw = mode === 'draw' && temporary && typeof job.caption === 'string' && job.caption.trim()
      && !job.caption.includes('{') && (job._background || !pdMoss());
    const background = illustration || redraw;
    const report = (event, data) => post('report', { id, event, ...data });
    let writing = null, drawing = null, cancelled = false, override;
    const stop = () => {
      cancelled = true;
      if (writing && writing === aiJob) aiStopNow(illustration ? 'illust' : mode === 'reverse' ? 'rev' : 'main');
      if (drawing === genToken && genOwner === 'main') abortGen();
    };
    const heartbeat = setInterval(async () => {
      try {
        if ((await report('heartbeat', { prompt_id: drawing === genToken ? curPid : undefined })).cancel) stop();
      } catch (e) {
        if (e.message === 'job_inactive') stop();
      }
    }, 2000);
    function checkIdle() {
      if (cancelled) throw abortErr();
      if (busy()) throw new Error('workbench_busy');
      if (!temporary && ST.override) throw new Error('manual_prompt_pending');
    }

    function selectAI() {
      const rv = mode === 'reverse' ? {...cfg.rev} : {};
      if (o.ai_preset) {
        if (!aiPresetList().some(a => a.name === o.ai_preset)) throw new Error('ai_preset_not_found');
        rv.api = o.ai_preset;
      }
      if (o.engine_preset) {
        if (!engPresetList().some(e => e.name === o.engine_preset)) throw new Error('engine_preset_not_found');
        rv.eng = o.engine_preset;
      }
      override = revOverrideOf(rv);
      if (!configured(override?.kind ? override : cfg.ai)) throw new Error('ai_not_configured');
    }

    async function illustrate() {
      const previous = aiAct;
      try {
        selectAI();
        revOv = { think: aiThinkNorm(cfg.ai.think), anti: aiAntiNorm(cfg.ai.anti),
          fill: aiFillNorm(cfg.ai.fill), mix: aiMixNorm(cfg.ai.mix), ...override };
        aiBusy = true;
        aiOwner = 'illust';
        aiAct = {};
        aiJob = writing = { background: true, kill: false, ctl: null, tries: 0 };
        const res = await agentIllustrationRequest(job);
        if (cancelled || writing.kill) throw abortErr();
        return agentIllustrationResult(job, res);
      } finally {
        aiJob = writing = revOv = null;
        aiBusy = false;
        aiOwner = '';
        aiAct = previous;
      }
    }

    async function writePrompt(p) {
      const reverse = mode === 'reverse', follow = mode === 'follow';
      if (follow && !ST.caption?.trim() && pdMoss()) throw new Error('empty_prompt');
      selectAI();
      const before = snapshot().revision;
      const checkRevision = () => {
        if (cancelled) throw abortErr();
        if (before !== snapshot().revision) throw new Error('caption_changed');
      };
      const image = reverse ? await revDecode(job.image, 'Agent') : null;
      checkIdle();
      if (reverse && !o.width) p.size = revTargetSize(image, requirement);
      const previous = req.value;
      if (!follow && !reverse) req.value = requirement;
      const input = req.value;
      let outcome;
      try {
        revOv = override;
        const pending = reverse ? revGo({image, requirement, override, size: p.size})
          : genPrompt(follow, { requirement, temporary, checkRevision, lock: p.lock,
            size: o.width || temporary ? p.size : null });
        writing = aiJob;
        outcome = await pending;
      } finally {
        revOv = null;
        writing = null;
        if (!follow && !reverse) {
          if (req.value === input && (outcome !== true || (previous && previous !== lastInput))) {
            req.value = previous;
          } else if (req.value === input) lastInput = input;
          if (outcome === true && req.value !== input) ST.reqLinked = false;
        }
      }
      if (cancelled || outcome?.cancelled) throw abortErr();
      if (outcome === true) {
        if (!o.width) p.size = currentSize();
        return null;
      }
      if (!outcome?.caption) throw new Error(outcome?.error || 'prompt_failed');
      if (reverse && !temporary) {
        checkRevision();
        ST.reqLinked = false;
        applySizeWH(p.size.w, p.size.h);
        edit({mossCaption: outcome.caption, negText: negTextOf(outcome.neg)});
      }
      return outcome;
    }

    async function drawShot(shot, plan, request) {
      if ((await report('image', shot)).cancel) throw abortErr();
      checkIdle();
      const agent = { ...shot, requirement: request, background, plan,
        saveOpt: {saveAs: o.save_as, subdir: o.subdir, background} };
      const pending = generateImage({ agent });
      drawing = genToken;
      const images = await pending;
      drawing = null;
      if (!images?.length) throw new Error('no_images');
      return report('result', { images, settings: agent.settings });
    }

    try {
      if ((await report('heartbeat')).cancel) throw abortErr();
      if (background) {
        checkIdle();
        if (mode === 'plan_story') return await report('data', {result: await illustrate()});
        if (job.if_revision !== undefined && snapshot().revision !== job.if_revision) throw new Error('caption_changed');
        const p = agentProfile(o);
        const {caption, negative} = redraw ? job : await illustrate();
        validateCaption(caption);
        const negatives = redraw ? uniqJoin(splitTags(negative || '')) : mossNegMerge(negative, caption, true);
        const shot = { caption, temporary: true, positive: attachFixedPos(caption, p.fixed),
          negative: o.negative ?? composeNeg(true, p.fixed, negatives, ', '), negative_editable: negatives.join(', ') };
        if (job.draw === false) return await report('caption', shot);
        for (let i = 0; ; i++) {
          checkIdle();
          const plan = await agentPlan(p, shot, o, i);
          if (!(await drawShot(shot, plan, '')).next) return;
        }
      }
      if (mode.startsWith('preset_')) {
        if (busy()) throw new Error('workbench_busy');
        return await report('data', { result: agentPresetWrite(job) });
      }
      const query = await agentQuery(job, snapshot);
      if (query) return await report('data', { result: query });
      const useAI = ['generate','prompt','follow','reverse'].includes(mode);
      if (!pdMoss() && (!useAI || temporary || mode === 'reverse' || Object.keys(o).length)) throw new Error('moss_required');
      if (mode === 'read') return await report('caption', snapshot());
      checkIdle();
      let baseline = snapshot();
      if (job.if_revision !== undefined && job.if_revision !== baseline.revision) throw new Error('caption_changed');
      let caption = job.caption;
      if (job.replace) {
        const [from, to] = job.replace;
        const parts = baseline.caption.split(from);
        if (parts.length !== 2) throw new Error(parts.length === 1 ? 'text_not_found' : 'text_not_unique');
        caption = parts.join(to);
      }
      if (caption !== undefined) validateCaption(caption);
      const p = mode === 'edit' ? null : agentProfile(o);
      if (!useAI && !temporary && (caption !== undefined || job.negative !== undefined || mode === 'edit')) {
        edit({ mossCaption: caption, negText: job.negative, req: mode === 'edit' ? requirement : undefined });
        baseline = snapshot();
      }
      if (mode === 'edit') return await report('caption', { ...baseline, requirement_text: req.value });
      const draw = ['generate','draw','preview'].includes(mode) || job.draw;
      for (let index = 0; ; index++) {
        checkIdle();
        if (!temporary && baseline.revision !== snapshot().revision) throw new Error('caption_changed');
        const draft = useAI ? await writePrompt(p) : null;
        if (!temporary) baseline = snapshot();
        const body = draft?.caption ?? caption ?? baseline.caption;
        const negatives = draft?.neg ?? (job.negative !== undefined ? uniqJoin(splitTags(job.negative))
          : baseline.negative_editable.split(negSep()).filter(Boolean));
        const shot = { ...baseline, caption: body, negative_editable: negTextOf(negatives) };
        if (pdMoss()) {
          shot.positive = attachFixedPos(mossSendText(body), p.fixed);
          shot.negative = o.negative ?? composeNeg(true, p.fixed, negatives);
        }
        if (temporary) shot.temporary = true;
        if (!shot.positive) throw new Error('empty_prompt');
        if (!draw) return await report('caption', shot);
        const plan = temporary || Object.keys(o).length || mode === 'reverse' ? await agentPlan(p, shot, o, index) : null;
        if (mode === 'preview') return await report('data', {
          result: { ...shot, settings: plan.settings, fixes: plan.fixes, unchecked: plan.unchecked, images: [] }
        });
        if (!(await drawShot(shot, plan, useAI ? requirement : ST.reqLinked ? req.value.trim() : '')).next) break;
      }
    } catch (e) {
      if (cancelled || e.name === 'UserAbort') await report('cancelled');
      else {
        let error = String(e.message || e);
        for (const secret of [override?.key, override?.saJson, cfg.ai.key, cfg.ai.saJson, GSA_CACHE.cred?.pem, GSA_TOK.token]) {
          if (secret) error = error.replaceAll(secret, '***').replaceAll(encodeURIComponent(secret), '***');
        }
        await report('failed', { error });
      }
    } finally {
      clearInterval(heartbeat);
    }
  }

  for (;;) {
    try {
      const rev = cfg.rev?.api && cfg.ai.presets?.find(a => a.name === cfg.rev.api);
      const apis = (cfg.ai.presets || []).filter(a => a?.name && configured(a)).map(a => a.name);
      const job = await post('poll', { focus, ready: configured(), reverse: configured(rev || cfg.ai), version: 2, apis,
        preset_write: typeof agentPresetWrite === 'function' });
      if (job.id) await run(job);
    } catch (e) {
      // 服务重启后重新登记页面，绝不在浏览器自行重跑任务。
      await sleep(3000);
    }
  }
}
