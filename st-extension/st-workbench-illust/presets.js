// 只处理预设数据。导入的 comfy.base 不参与连接，目标始终由扩展的 comfyUrl 决定。
export function parseWorkflow(value) {
    if (!value || (typeof value === 'string' && !value.trim())) return null;
    const json = typeof value === 'string' ? JSON.parse(value) : structuredClone(value);
    const graph = json?.prompt?.class_type ? json : json?.prompt ?? json;
    if (!graph || typeof graph !== 'object' || Array.isArray(graph) || Array.isArray(graph.nodes)
        || Array.isArray(graph.links) || !Object.keys(graph).length
        || !Object.values(graph).every(n => n?.class_type && n.inputs && typeof n.inputs === 'object')) {
        throw new Error('invalid_api_workflow');
    }
    return graph;
}

export function normalizeDraw(raw) {
    const p = structuredClone(raw);
    const c = p.comfy || {}, f = p.fixed || {}, q = p.params || {};
    const at = f.posAt ?? f.posPos;
    const moss = c.arch === 'mossSft', slow = c.accel === false;
    const workflow = typeof c.workflow === 'object' && c.workflow ? JSON.stringify(c.workflow) : c.workflow || '';
    return {
        ...p, name: p.name.trim(),
        fixed: { pos: '', neg: '', ...f, posAt: ['post', 'after', 'suffix'].includes(at) ? 'post' : 'pre', negOn: f.negOn !== false },
        comfy: {
            arch: '', sel: '', clip: '', clipType: '', vae: '', sampler: '', scheduler: '', accel: true,
            ...c, workflow, pass2: { ...c.pass2 },
            loras: (c.loras || []).filter(l => l?.name).map(l => ({ ...l, w: weight(l.w) })),
        },
        params: {
            ...q, steps: +q.steps >= 1 ? +q.steps : moss ? (slow ? 50 : 8) : 28,
            cfg: q.cfg != null && q.cfg !== '' && +q.cfg >= 0 ? +q.cfg : moss ? (slow ? 3 : 1) : 7,
        },
    };
}

export function weight(value, fallback = 1) {
    return value != null && value !== '' && Number.isFinite(+value) ? +value : fallback;
}

export function normalizeAI(raw) {
    const p = structuredClone(raw);
    if (p.kind && !['openai', 'gemini'].includes(p.kind)) throw new Error('unsupported_ai_kind');
    const think = typeof p.think === 'string' ? { level: p.think } : p.think;
    return {
        kind: 'openai', base: '', model: '', key: '', project: '', ...p, name: p.name.trim(),
        auth: p.auth === 'sa' ? 'sa' : 'key',
        saJson: typeof p.saJson === 'object' && p.saJson ? JSON.stringify(p.saJson) : p.saJson || '',
        think: { level: 'auto', ...think },
    };
}

const isContext = p => Array.isArray(p?.entries) || Array.isArray(p?.history) || Array.isArray(p?.worldBooks);
const words = value => Array.isArray(value) ? value.join(', ') : String(value ?? '');

export function normalizeCtx(raw) {
    const books = Array.isArray(raw.worldBooks);
    let rows = books ? raw.worldBooks : raw.entries;
    if (!Array.isArray(rows)) {
        const history = Array.isArray(raw.history) ? raw.history : [];
        rows = history.flatMap(turn => ['user', 'assistant']
            .filter(role => turn?.[role]).map(role => ({ role, content: turn[role] })));
    }
    const entries = rows.map((row, i) => {
        const e = row && typeof row === 'object' ? row : { content: row };
        return {
            id: String(e.id ?? 'entry-' + (i + 1)), name: String(e.name || '条目 ' + (i + 1)),
            role: ['system', 'user', 'assistant'].includes(e.role) ? e.role : books ? 'system' : 'user',
            content: String(e.content ?? ''), enabled: e.enabled !== false && e.active !== false,
            triggerMode: e.triggerMode === 'trigger' || (books && e.triggerMode === 'green') ? 'trigger' : 'always',
            triggerWords: words(e.triggerWords ?? e.keywords), andTriggerWords: words(e.andTriggerWords),
        };
    });
    return {
        name: String(raw.name || '').trim() || '导入预设', entries,
        jailPrompt: String(raw.jailPrompt || ''), jailOn: raw.jailOn !== false,
        defaultPrompt: String(raw.defaultPrompt || ''), defaultOn: raw.defaultOn !== false,
        mossPrompt: String(raw.mossPrompt || ''), dialect: raw.mossJson === true ? 'moss' : String(raw.dialect || ''),
        mossJson: raw.mossJson === true,
    };
}

export function importContextPresets(settings, value, filename = '') {
    const data = typeof value === 'string' ? JSON.parse(value.replace(/^\uFEFF/, '')) : value;
    if (!data || typeof data !== 'object' || data.wb_cfx || data.wb_ai) throw new Error('invalid_presets');
    const base = filename.replace(/\.json$/i, '');
    let rows;
    if (Array.isArray(data)) {
        // 世界书合集或直接导出的条目数组。
        if (data.length && data.every(isContext)) rows = data.map(p => [p.name || base, p]);
        else if (data.length && data.every(e => typeof e === 'string' || e?.content != null)) rows = [[base, { entries: data }]];
    } else if (isContext(data)) {
        rows = [[data.name || base, data]];
    } else {
        const maps = ['context_presets', 'test_context_profiles', 'context_profiles']
            .map(key => data[key]).filter(p => p && typeof p === 'object');
        rows = (maps.length ? maps : [data]).flatMap(map => Object.entries(map));
    }
    if (!rows?.length || rows.some(([, p]) => !isContext(p))) throw new Error('invalid_presets');
    const list = settings.ctxPresets ??= [];
    const added = [];
    for (const [name, raw] of rows) {
        const p = normalizeCtx({ ...raw, name });
        p.name = uniqueName([...list, ...added], p.name);
        added.push(p);
    }
    list.push(...added);
    settings.ctxPreset = added[0].name;
    return added;
}

export function uniqueName(list, name) {
    let result = name, i = 2;
    while (list.some(p => p.name === result)) result = name + ' (' + i++ + ')';
    return result;
}

// 先验证整份文件，再追加副本。即使第 N 套无效也不会部分覆盖已有设置。
export function importPresets(settings, kind, value) {
    const data = typeof value === 'string' ? JSON.parse(value.replace(/^\uFEFF/, '')) : value;
    const draw = kind === 'draw';
    const list = draw ? settings.drawPresets : settings.aiPresets;
    const rows = Array.isArray(data) ? data : data?.presets ?? [data?.preset ?? data];
    if (!Array.isArray(rows) || !rows.length || (draw ? data?.wb_ai : data?.wb_cfx)) throw new Error('invalid_presets');
    const added = [];
    let current;
    for (const raw of rows) {
        if (!raw?.name?.trim?.() || (draw ? !raw.comfy : !(raw.kind || raw.model || raw.base))) throw new Error('invalid_preset');
        const p = draw ? normalizeDraw(raw) : normalizeAI(raw);
        if (draw) parseWorkflow(p.comfy.workflow);
        p.name = uniqueName([...list, ...added], p.name);
        if (raw.name === data.current) current = p.name;
        added.push(p);
    }
    list.push(...added);
    settings[draw ? 'preset' : 'aiPreset'] = current || added[0].name;
    return added;
}

export function exportDraw(settings, all) {
    const preset = settings.drawPresets.find(p => p.name === settings.preset);
    return JSON.stringify(all ? { wb_cfx: 1, current: settings.preset, presets: settings.drawPresets }
        : { wb_cfx: 1, preset }, null, 2);
}

export function rebindDraw(s, oldName, name) {
    for (const ref of [s, ...s.characters, ...Object.values(s.cardBindings)]) {
        if (ref.preset === oldName) ref.preset = name;
    }
}
