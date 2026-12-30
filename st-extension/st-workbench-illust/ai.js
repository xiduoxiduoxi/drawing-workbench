const budgets = { off: 0, low: 1024, medium: 8192, high: 24576 };
const tokens = new WeakMap();
const oauth = 'https://oauth2.googleapis.com/token';

// 仅在内存中保留短期令牌。宿主会把底层异常放在 cause 中。
export function redact(error, preset = {}, secrets = []) {
    const cause = error?.cause ?? error;
    let text = String(cause?.message ?? cause?.error?.message ?? cause);
    const values = [preset.key, preset.saJson, ...secrets];
    if (preset.saJson) {
        try {
            const sa = JSON.parse(preset.saJson);
            values.push(JSON.stringify(sa), sa.private_key);
        } catch { /* 非法 JSON 也按整串遮蔽 */ }
    }
    for (const v of values.filter(Boolean).map(String).sort((a, b) => b.length - a.length)) {
        for (const secret of [v, encodeURIComponent(v), JSON.stringify(v).slice(1, -1)]) {
            text = text.replaceAll(secret, '***');
        }
    }
    return text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '***')
        .replace(/\b(Bearer\s+)[^\s"',;]+/gi, '$1***')
        .replace(/([?&](?:key|access_token|assertion)=)[^&\s"']+/gi, '$1***');
}

export function supportedProfiles(ctx) {
    const service = ctx.ConnectionManagerRequestService;
    if (!service?.getSupportedProfiles || !service.sendRequest || ctx.extensionSettings?.disabledExtensions?.includes('connection-manager')) {
        throw new Error('Connection Manager is not available');
    }
    return service.getSupportedProfiles() || [];
}

function contentText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(contentText).join('');
    if (!content) return '';
    return contentText(content.text ?? content.content ?? content.parts ?? JSON.stringify(content));
}

async function post(url, headers, body, signal, form = false) {
    signal.throwIfAborted();
    const response = await fetch(url, {
        method: 'POST', signal, credentials: 'omit', redirect: 'error',
        headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json', ...headers },
        body: form ? body.toString() : JSON.stringify(body),
    });
    const raw = await response.text();
    signal.throwIfAborted();
    let data;
    try { data = JSON.parse(raw); } catch { /* 原样返回纯文本错误 */ }
    if (!response.ok || !data || data.error) {
        const msg = data?.error_description || data?.error?.message || (typeof data?.error === 'string' && data.error);
        throw Object.assign(new Error(msg || raw || response.statusText), { status: response.status });
    }
    return data;
}

function base64url(bytes) {
    return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function gsaToken(source, p, sa, signal, secrets) {
    const cached = tokens.get(source);
    if (cached?.source === p.saJson && cached.until > Date.now()) return cached.token;
    const bytes = new TextEncoder();
    const part = v => base64url(bytes.encode(JSON.stringify(v)));
    const now = Math.floor(Date.now() / 1000);
    const input = part({ alg: 'RS256', typ: 'JWT' }) + '.' + part({
        iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform',
        aud: oauth, iat: now, exp: now + 3600,
    });
    const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----|\s/g, '')), ch => ch.charCodeAt(0));
    const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, bytes.encode(input));
    const assertion = input + '.' + base64url(new Uint8Array(signature));
    secrets.push(assertion);
    const data = await post(oauth, {}, new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion,
    }), signal, true);
    if (!data.access_token) throw new Error('missing_access_token');
    tokens.set(source, { source: p.saJson, token: data.access_token, until: Date.now() + ((+data.expires_in || 3600) - 300) * 1000 });
    return data.access_token;
}

function geminiUrl(p, sa, model) {
    const base = p.base?.trim().replace(/\/+$/, '') || 'global';
    const key = sa ? '' : '?key=' + encodeURIComponent(p.key.trim());
    const suffix = '/models/' + encodeURIComponent(model) + ':generateContent' + key;
    if (!sa && /^(?:https:\/\/)?generativelanguage\.googleapis\.com(?:\/|$)/i.test(base)) {
        return 'https://generativelanguage.googleapis.com/v1beta' + suffix;
    }
    const match = /^(?:https:\/\/)?(?:([\w-]+)-)?aiplatform\.googleapis\.com(?:\/|$)/i.exec(base);
    const loc = match ? match[1] || 'global' : base;
    if (!/^[a-z0-9-]+$/i.test(loc)) throw new Error('invalid_vertex_region');
    const host = 'https://' + (loc === 'global' ? '' : loc + '-') + 'aiplatform.googleapis.com';
    const project = p.project?.trim() || sa?.project_id || sa?.projectId;
    if (sa && !project) throw new Error('missing_project');
    const path = project ? '/projects/' + encodeURIComponent(project) + '/locations/' + loc : '';
    return host + '/v1' + path + '/publishers/google' + suffix;
}

async function gemini(source, p, messages, maxTokens, signal, secrets, level) {
    const sa = p.auth === 'sa';
    let account;
    if (sa) {
        try { account = JSON.parse(p.saJson); } catch { throw new Error('invalid_service_account'); }
        if (!account?.client_email || !account.private_key) throw new Error('invalid_service_account');
    } else if (!p.key?.trim()) throw new Error('missing_api_key');
    const model = p.model.trim().replace(/^models\//, '');
    const url = geminiUrl(p, account, model);
    const generationConfig = { temperature: 0.7, maxOutputTokens: maxTokens };
    if (level) {
        generationConfig.thinkingConfig = /gemini-(?:[3-9]|\d{2}|helium\b)/i.test(model)
            ? { thinkingLevel: level === 'off' ? 'minimal' : level } : { thinkingBudget: budgets[level] };
    }
    const body = {
        generationConfig,
        contents: messages.filter(m => m.role !== 'system').map(m => ({
            role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }],
        })),
        safetySettings: ['HARASSMENT', 'HATE_SPEECH', 'SEXUALLY_EXPLICIT', 'DANGEROUS_CONTENT'].map(category =>
            ({ category: 'HARM_CATEGORY_' + category, threshold: 'BLOCK_NONE' })),
    };
    const system = messages.filter(m => m.role === 'system').map(m => ({ text: m.content }));
    if (system.length) body.systemInstruction = { parts: system };
    const headers = {};
    for (let attempt = 0; ; attempt++) {
        if (sa) {
            const token = await gsaToken(source, p, account, signal, secrets);
            secrets.push(token);
            headers.Authorization = 'Bearer ' + token;
        }
        try {
            const data = await post(url, headers, body, signal);
            const row = data.candidates?.[0];
            const text = row?.content?.parts?.filter(x => !x.thought).map(x => x.text).join('');
            if (!text) throw new Error(data.promptFeedback?.blockReason || row?.finishReason || 'empty_response');
            return text;
        } catch (error) {
            if (!sa || attempt || error.status !== 401) throw error;
            tokens.delete(source);
        }
    }
}

async function openAI(p, messages, maxTokens, signal, level) {
    const url = new URL(p.base.trim());
    if (!['https:', 'http:'].includes(url.protocol)) throw new Error('invalid_api_url');
    let path = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
    if (!/\/v\d+$/i.test(path)) path += '/v1';
    url.pathname = path + '/chat/completions';
    const body = { model: p.model, messages, stream: false, max_tokens: maxTokens };
    if (level) body.reasoning_effort = level === 'off' ? 'minimal' : level;
    const headers = p.key ? { Authorization: 'Bearer ' + p.key.trim() } : {};
    const data = await post(url.href, headers, body, signal);
    return contentText(data.choices?.[0]?.message?.content);
}

async function custom(source, p, messages, maxTokens, signal, secrets) {
    if (!p.model?.trim()) throw new Error('missing_model');
    const google = p.kind === 'gemini';
    const send = level => google ? gemini(source, p, messages, maxTokens, signal, secrets, level)
        : openAI(p, messages, maxTokens, signal, level);
    let level = p.think?.level ?? p.think;
    if (!Object.hasOwn(budgets, level)) level = google && /^gemini-(?:[4-9]|\d{2})/i.test(p.model) ? 'low' : '';
    try { return await send(level); }
    catch (error) {
        if (!level || ![400, 422].includes(error.status) || !/reasoning[_ ]effort|thinking|minimal/i.test(error.message)) throw error;
        return send('');
    }
}

export async function requestAI(ctx, settings, messages, maxTokens, signal, parse = text => text) {
    const secrets = [];
    const source = settings.aiMode === 'custom' && settings.aiPresets?.find(x => x.name === settings.aiPreset);
    // 令牌缓存按预设对象隔离。签名、重试和脱敏使用调用时的凭据。
    const p = source && structuredClone(source);
    try {
        signal.throwIfAborted();
        let content;
        if (settings.aiMode === 'custom') {
            if (!p) throw new Error('missing_ai_preset');
            content = await custom(source, p, messages, maxTokens, signal, secrets);
        } else {
            const profiles = supportedProfiles(ctx);
            const id = settings.stProfileId;
            if (!id || !profiles.some(x => x.id === id)) throw new Error('missing_connection_profile');
            const result = await ctx.ConnectionManagerRequestService.sendRequest(id, messages, maxTokens, {
                stream: false, signal, extractData: true, includePreset: false,
            });
            content = contentText(result?.content ?? (typeof result === 'string' ? result : ''));
        }
        signal.throwIfAborted();
        if (!content?.trim()) throw new Error('empty_response');
        return parse(content);
    } catch (error) {
        signal.throwIfAborted();
        throw new Error(redact(error, p || {}, secrets));
    }
}
