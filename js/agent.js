/* 正文读写、选词、出图、中断和历史均走工作台当前页面。 */
'use strict';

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
    const temporary = job.temporary || mode === 'preview';
    const report = (event, data) => post('report', { id, event, ...data });
    let writing = null, drawing = null, cancelled = false, override;
    const stop = () => {
      cancelled = true;
      if (writing && writing === aiJob) aiStopNow(mode === 'reverse' ? 'rev' : 'main');
      if (drawing === genToken && genBusy && genOwner === 'main') {
        if (curPid) abortGen();
        else genAbort = true;
      }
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
      if (ST.override && !temporary) throw new Error('manual_prompt_pending');
    }

    async function writePrompt(p) {
      const reverse = mode === 'reverse', follow = mode === 'follow';
      if (follow && !ST.caption?.trim() && pdMoss()) throw new Error('empty_prompt');
      const rv = reverse ? {...cfg.rev} : {};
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
      const before = snapshot().revision;
      const checkRevision = () => {
        if (cancelled) throw abortErr();
        if (before !== snapshot().revision) throw new Error('caption_changed');
      };
      const image = reverse ? await revDecode(job.image, 'Agent') : null;
      checkIdle();
      if (reverse) p.size = o.width ? p.size : sizeSnapRatio(image.w, image.h);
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
        edit({mossCaption: outcome.caption, negText: negTextOf(outcome.neg)});
      }
      return outcome;
    }

    try {
      if ((await report('heartbeat')).cancel) throw abortErr();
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
        if ((await report('image', shot)).cancel) throw abortErr();
        checkIdle();
        const agent = { ...shot, requirement: useAI ? requirement : ST.reqLinked ? req.value.trim() : '',
          plan, saveOpt: {saveAs: o.save_as, subdir: o.subdir} };
        const pending = generateImage({ agent });
        drawing = genToken;
        const images = await pending;
        drawing = null;
        if (!images?.length) throw new Error('no_images');
        if (!(await report('result', { images, settings: agent.settings })).next) break;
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
