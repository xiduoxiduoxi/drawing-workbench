import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { requestAI, supportedProfiles, redact } from '../../st-extension/st-workbench-illust/ai.js';
import { importPresets } from '../../st-extension/st-workbench-illust/presets.js';
import { illustrate, composeNegative, parseIllustration } from '../../st-extension/st-workbench-illust/illustration.js';

const api = { name: 'local', kind: 'openai', base: 'https://example.org/', model: 'model', think: { level: 'off' } };
const google = { name: 'google', kind: 'gemini', model: 'gemini-3-flash', base: 'global', think: { level: 'high' } };
const custom = p => ({ aiMode: 'custom', aiPresets: [p], aiPreset: p.name });
const messages = [{ role: 'system', content: 'system' }, { role: 'user', content: 'question' }];
const reply = (data, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(data) });
const success = () => reply({ candidates: [{ content: { parts: [{ thought: true, text: 'draft' }, { text: 'OK' }] } }] });
const call = (p, signal = new AbortController().signal) => requestAI({}, custom(p), messages, 4096, signal);
afterEach(() => vi.unstubAllGlobals());

it('imports all four wb_ai shapes and preserves auth, account, project, model and thinking', () => {
    const account = { ...google, project: 'demo', auth: 'sa', saJson: JSON.stringify({ client_email: 'test@example.org' }) };
    const open = { ...api, key: crypto.randomUUID() };
    for (const data of [{ wb_ai: 1, presets: [open, account], current: 'google' }, [open, account]]) {
        const s = { aiPresets: [] };
        importPresets(s, 'ai', JSON.stringify(data));
        expect(s.aiPresets).toMatchObject([open, account]);
        expect(s.aiPreset).toBe(data.current || open.name);
    }
    for (const data of [{ wb_ai: 1, preset: account }, account]) {
        const s = { aiPresets: [] };
        importPresets(s, 'ai', data);
        expect(s.aiPresets[0]).toMatchObject(account);
        expect(s.aiPreset).toBe('google');
    }
});

it('uses profile service options, structured content and the story/caption contract', async () => {
    const scene = { anchor: '晚霞', excerpt: '一片晚霞', characters: ['A'], ratio: '4:3' };
    const sendRequest = vi.fn().mockResolvedValueOnce({ content: { scenes: [scene, scene] }, reasoning: 'hidden' })
        .mockResolvedValueOnce({ content: { text: 'A young woman.\nNegative prompt: fog, rain' } });
    const ctx = { ConnectionManagerRequestService: { getSupportedProfiles: () => [{ id: 'p' }], sendRequest } };
    const signal = new AbortController().signal;
    const s = { stProfileId: 'p' };
    expect(await illustrate(ctx, s, { mode: 'plan_story', count_min: 1, count_max: 3, text: '一片晚霞' }, signal))
        .toEqual({ scenes: [scene] });
    expect(sendRequest).toHaveBeenCalledWith('p', expect.any(Array), 8192,
        { stream: false, signal, extractData: true, includePreset: false });
    expect(await illustrate(ctx, s, { mode: 'illust_draw', focus: '晚霞' }, signal)).toEqual({
        caption: 'A young woman.', negative: 'fog, rain',
    });
    const prompt = sendRequest.mock.calls[1][1][0].content;
    for (const rule of ['严格 JSON', "viewer's left/right", 'young woman, slender, modest bust', '4～6', 'hair between eyes']) {
        expect(prompt).toContain(rule);
    }
});

const draw = { mode: 'illust_draw', promptMode: 'moss_json', focus: 'Evening train', text: 'The STATION',
    context: '雨天', characters: [{ name: 'Mira', traits: 'blue hair', outfit: 'jacket' }],
    styleHint: 'cel-shaded ink illustration', canvas: { width: 768, height: 1344 } };
const layout = {
    summary: { meta: ['anime illustration'], canvas: 'single', caption: 'A close-up with bokeh.' },
    shot: { camera: 'Eye level.', composition: 'Center.', action: 'Mira reads.' },
    items: [{ label: 'character', caption: 'Mira has blue hair.' },
        { label: 'text', caption: 'A sign.', text: 'OPEN' }, { label: 'photo_background', caption: 'Rain.' }],
};

async function drawRequest(job) {
    const sendRequest = vi.fn(async () => ({ content: { caption: layout, negative: [] } }));
    const ctx = { ConnectionManagerRequestService: { getSupportedProfiles: () => [{ id: 'p' }], sendRequest } };
    const result = await illustrate(ctx, { stProfileId: 'p' }, job, new AbortController().signal);
    const [, turns, maxTokens] = sendRequest.mock.calls[0];
    return { turns, system: turns[0].content, user: turns.at(-1).content, maxTokens, result };
}

it('sends the MOSS layout contract, visible character rules, style and canvas to the writing model', async () => {
    const { system, user, maxTokens, result } = await drawRequest(draw);
    expect(maxTokens).toBe(6144);
    for (const rule of ['"caption":{"summary"', '"canvas":"single"', 'summary.meta', 'summary.caption',
        'shot.camera', 'shot.composition', 'shot.action', '"items"', 'photo_background', '"text"', 'bbox',
        "viewer's left", 'open bare forehead', 'body echo', 'iris color', 'Garment layers', 'cast shadows',
        'two simultaneous hand actions', '4～6', 'no/not/never/without', 'out of frame', '<default_style>']) {
        expect(system).toContain(rule);
    }
    expect(user).toContain('<default_style>\ncel-shaded ink illustration\n</default_style>');
    expect(user).toContain('<target_canvas>\n768 × 1344\n</target_canvas>');
    expect(result).toEqual({ caption: JSON.stringify(layout), negative: [] });
});

it('keeps prose compatible and makes the opening style sentence mandatory even with no hint', async () => {
    const { system, user, maxTokens } = await drawRequest({ ...draw, promptMode: 'prose' });
    expect(maxTokens).toBe(4096);
    for (const phrase of ['画风句', '<default_style>', 'brow position', 'body echo', 'hair between eyes',
        'Garment layers', 'cast shadows', '"caption":"..."']) expect(system).toContain(phrase);
    expect(user).toContain(draw.styleHint);
    const blank = await drawRequest({ mode: 'illust_draw', promptMode: 'prose', styleHint: '  ' });
    expect(blank.system).toContain('画风句');
    expect(blank.user).not.toMatch(/default_style|target_canvas/);
    expect(parseIllustration(draw, '{"caption":"Anime illustration.","negative":["fog"]}'))
        .toEqual({ caption: 'Anime illustration.', negative: ['fog'] });
    expect(parseIllustration(draw, 'Positive prompt: Watercolor.\nNegative prompt: fog, rain'))
        .toEqual({ caption: 'Watercolor.', negative: 'fog, rain' });
});

it('selects context using both trigger groups across the scene, then preserves role order and the contract', async () => {
    const trigger = { role: 'system', triggerMode: 'trigger' };
    const ctxPreset = { jailPrompt: 'FIRST', defaultPrompt: 'other dialect', mossPrompt: 'custom rules', entries: [
        { role: 'system', content: 'Always apply.' },
        { ...trigger, triggerWords: 'roof, station', andTriggerWords: 'empty，TRAIN', content: 'Train station.' },
        { ...trigger, triggerWords: 'snow|雨天', andTriggerWords: 'red\nBLUE', content: 'Rain and blue.' },
        { ...trigger, triggerWords: 'station', andTriggerWords: 'daytime', content: 'wrong second group' },
        { ...trigger, triggerWords: 'bus', andTriggerWords: 'train', content: 'wrong first group' },
        { ...trigger, triggerWords: '', content: 'empty trigger' },
        { role: 'assistant', enabled: false, content: 'disabled' },
        { role: 'user', content: 'reference' },
        { ...trigger, role: 'assistant', triggerWords: 'mira', content: 'example' },
    ] };
    const { turns, system, user } = await drawRequest({ ...draw, ctxPreset, extra_hint: 'Turn left' });
    expect(system.startsWith('FIRST\n\nUser context takes precedence')).toBe(true);
    expect(system).toContain('Always apply.\n\nTrain station.\n\nRain and blue.\n\ncustom rules');
    expect(system).toContain('"caption":{"summary"');
    expect(system).toContain('"negative"');
    expect(system).not.toMatch(/wrong|empty trigger|other dialect/);
    expect(turns.slice(1)).toEqual([{ role: 'user', content: 'reference' }, { role: 'assistant', content: 'example' },
        { role: 'user', content: user }]);
    expect(user).toContain('<edit_note>\nTurn left');
    const prose = await drawRequest({ ...draw, promptMode: 'prose', ctxPreset: { ...ctxPreset, jailOn: false } });
    expect(prose.system).toContain('other dialect');
    expect(prose.system).not.toMatch(/FIRST|custom rules/);
    const off = await drawRequest({ ...draw, ctxPreset: { ...ctxPreset, defaultOn: false } });
    expect(off.system).not.toMatch(/other dialect|custom rules/);
    expect(off.system).toContain('"negative"');
});

it.each(['object', 'string', 'bare'])('normalizes %s layout responses into one compact positive and separate negative', kind => {
    const negative = ['text', 'logo', 'cropped', 'blurry', 'fog'];
    const doc = { ...layout, reply: 'discard', width: 640, bbox_format: 'xyxy', items: [
        { type: 'CHARACTER', caption: 'Mira has blue hair.', bbox: [-12, -8, 4, 0] },
        { label: 'prop', caption: 'A clock.', bbox: [0, 0, 1, -1] },
        { text: 'OPEN', caption: 'A sign.', bbox: [0, 1, 'bad', 4] },
        { label: 'background', caption: 'Rain.', bbox: [1, 2, 3, 4] }, null,
    ] };
    const response = kind === 'bare' ? { ...doc, negative }
        : { caption: kind === 'string' ? JSON.stringify(doc, null, 2) : doc, negative };
    const parsed = parseIllustration(draw, JSON.stringify(response));
    expect(parsed.caption).not.toContain('\n');
    expect(JSON.parse(parsed.caption)).toEqual({ ...layout,
        items: [{ ...layout.items[0], bbox: [-12, -8, 4, 0] }, { label: 'object', caption: 'A clock.' }, ...layout.items.slice(1)],
        bbox_format: 'yxyx', bbox_coord_space: 'abs_centralized' });
    expect(parsed.negative).toEqual(negative);
    expect(composeNegative({}, parsed.negative, parsed.caption))
        .toBe('fog, worst quality, bad anatomy, poorly drawn hands, extra digits, watermark, jpeg artifact');
});

it('accepts decoded envelopes and keeps negative phrases from an inner layout outside the caption', () => {
    expect(parseIllustration(draw, { caption: layout, negative: 'fog' }))
        .toEqual({ caption: JSON.stringify(layout), negative: 'fog' });
    expect(parseIllustration(draw, { caption: JSON.stringify({ ...layout, negative: ['rain'] }) }))
        .toEqual({ caption: JSON.stringify(layout), negative: ['rain'] });
    expect(parseIllustration(draw, layout)).toEqual({ caption: JSON.stringify(layout), negative: [] });
});

it('repairs fenced layouts, infers subjects and removes bbox metadata when no valid box remains', () => {
    const raw = '<draft>skip</draft>\x60\x60\x60json\n{summary:{desc:"A station."},shot:{},' +
        'items:[{caption:"A woman against the sky.",bbox:[3,2,1,4]},{caption:"Sky.",bbox:[1,2]}],' +
        'bbox_format:"xyxy",bbox_coord_space:"wrong",}\n\x60\x60\x60';
    const result = parseIllustration(draw, raw);
    expect(JSON.parse(result.caption)).toEqual({ summary: { desc: 'A station.', caption: 'A station.' },
        items: [{ label: 'character', caption: 'A woman against the sky.' }, { label: 'photo_background', caption: 'Sky.' }] });
    expect(result.negative).toEqual([]);
});

it.each(['', '{bad', '{"caption":"{bad"}', '{"caption":{}}', '{"summary":{},"items":[]}', '[]', '...', '123', 'null'])(
    'rejects unusable caption %j', raw => expect(() => parseIllustration(draw, raw)).toThrow());

it('handles missing or disabled connection manager and exposes upstream causes', async () => {
    expect(() => supportedProfiles({})).toThrow('Connection Manager is not available');
    const service = { getSupportedProfiles: () => [{ id: 'p' }], sendRequest: vi.fn(async () => {
        throw new Error('API request failed', { cause: new Error('upstream\nsecond') });
    }) };
    const ctx = { ConnectionManagerRequestService: service, extensionSettings: { disabledExtensions: ['connection-manager'] } };
    const run = () => requestAI(ctx, { stProfileId: 'p' }, messages, 123, new AbortController().signal);
    await expect(run()).rejects.toThrow('Connection Manager is not available');
    expect(service.sendRequest).not.toHaveBeenCalled();
    ctx.extensionSettings.disabledExtensions = [];
    await expect(run()).rejects.toThrow('upstream\nsecond');
});

it.each(['', 'v1/', 'v1/chat/completions'])('normalizes OpenAI URL %s and retries unsupported reasoning only', async path => {
    const key = crypto.randomUUID();
    const send = vi.fn().mockResolvedValueOnce(reply({ error: { message: 'unsupported reasoning_effort' } }, 400))
        .mockResolvedValueOnce(reply({ choices: [{ message: { content: 'OK' } }] }));
    vi.stubGlobal('fetch', send);
    const signal = new AbortController().signal;
    expect(await call({ ...api, base: api.base + path, key }, signal)).toBe('OK');
    const [[url, first], [, second]] = send.mock.calls;
    expect(url).toBe('https://example.org/v1/chat/completions');
    expect(first.signal).toBe(signal);
    expect(first.headers.Authorization).toBe('Bearer ' + key);
    expect(JSON.parse(first.body)).toMatchObject({ model: 'model', messages, reasoning_effort: 'minimal', stream: false });
    expect(JSON.parse(second.body)).not.toHaveProperty('reasoning_effort');
});

it.each([
    ['https://generativelanguage.googleapis.com', '', 'generativelanguage.googleapis.com/v1beta'],
    ['us-central1', 'project', 'us-central1-aiplatform.googleapis.com/v1/projects/project/locations/us-central1/publishers/google'],
    ['global', '', 'aiplatform.googleapis.com/v1/publishers/google'],
])('routes Gemini via %s and %s', async (base, project, prefix) => {
    const key = 'AQ.' + crypto.randomUUID();
    vi.stubGlobal('fetch', vi.fn(success));
    const signal = new AbortController().signal;
    expect(await call({ ...google, key, base, project }, signal)).toBe('OK');
    const [[url, opts]] = fetch.mock.calls;
    expect(url).toBe('https://' + prefix + '/models/gemini-3-flash:generateContent?key=' + key);
    expect(opts.signal).toBe(signal);
    const body = JSON.parse(opts.body);
    expect(body.systemInstruction.parts[0].text).toBe('system');
    expect(body.contents[0].parts[0].text).toBe('question');
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'high' });
    expect(body.safetySettings.map(x => x.threshold)).toEqual(Array(4).fill('BLOCK_NONE'));
});

it('signs an ephemeral service account JWT, refreshes on 401 and reuses only a valid token', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const pair = await webcrypto.subtle.generateKey({
        name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256',
    }, true, ['sign', 'verify']);
    const der = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
    const sa = { project_id: 'project', client_email: 'local@example.org',
        private_key: '-----BEGIN PRIVATE KEY-----\n' + der + '\n-----END PRIVATE KEY-----' };
    const p = { ...google, model: 'gemini-2.5-pro', auth: 'sa', saJson: JSON.stringify(sa) };
    const token = crypto.randomUUID();
    const send = vi.fn().mockResolvedValueOnce(reply({ access_token: 'expired' })).mockResolvedValueOnce(reply({ error: 'expired' }, 401))
        .mockResolvedValueOnce(reply({ access_token: token })).mockResolvedValueOnce(success()).mockResolvedValueOnce(success());
    vi.stubGlobal('fetch', send);
    const signal = new AbortController().signal;
    expect(await call(p, signal)).toBe('OK');
    expect(await call(p, signal)).toBe('OK');
    expect(send).toHaveBeenCalledTimes(5);
    const [url, first] = send.mock.calls[0];
    expect(url).toBe('https://oauth2.googleapis.com/token');
    expect(first.signal).toBe(signal);
    const [header, payload, signature] = new URLSearchParams(first.body).get('assertion').split('.');
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toMatchObject({ iss: sa.client_email, aud: url });
    expect(await webcrypto.subtle.verify('RSASSA-PKCS1-v1_5', pair.publicKey, Buffer.from(signature, 'base64url'),
        Buffer.from(header + '.' + payload))).toBe(true);
    const [endpoint, opts] = send.mock.calls[3];
    expect(endpoint).toBe('https://aiplatform.googleapis.com/v1/projects/project/locations/global/publishers/google/models/gemini-2.5-pro:generateContent');
    expect(opts.headers.Authorization).toBe('Bearer ' + token);
    expect(JSON.parse(opts.body).generationConfig.thinkingConfig).toEqual({ thinkingBudget: 24576 });
    expect(JSON.stringify(send.mock.calls)).not.toContain(der);
});

it('keeps upstream errors intact except for credentials and never retries a denied request', async () => {
    const key = crypto.randomUUID() + '+';
    const pem = '-----BEGIN PRIVATE KEY-----\n' + crypto.randomUUID() + '\n-----END PRIVATE KEY-----';
    const saJson = JSON.stringify({ private_key: pem });
    const msg = '<denied>\n' + [key, encodeURIComponent(key), pem, saJson, 'Bearer ' + crypto.randomUUID()].join(' | ');
    const expected = '<denied>\n*** | *** | *** | *** | Bearer ***';
    vi.stubGlobal('fetch', vi.fn(async () => reply({ error: { message: msg } }, 403)));
    await expect(call({ ...api, key, saJson })).rejects.toMatchObject({ message: expected });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(redact('line 1\n' + pem + ' line 2')).toBe('line 1\n*** line 2');
});

it('repairs wrapped output, drops contradictory negatives, adds the official base once and preserves fixed negatives', () => {
    const job = { mode: 'illust_draw' };
    const answer = '<think>bad {}</think><draft>draft</draft>\x60\x60\x60json\n{caption:"A close-up with bokeh.",negative:["blurry","cropped","rain","watermark",],}\n\x60\x60\x60';
    const { caption, negative } = parseIllustration(job, answer);
    expect(composeNegative({ neg: 'fixed, rain' }, negative, caption))
        .toBe('fixed, rain, watermark, worst quality, bad anatomy, poorly drawn hands, extra digits, jpeg artifact');
    expect(composeNegative({ neg: 'fixed', negOn: false }, [], caption)).not.toContain('fixed');
    expect(parseIllustration(job, 'A bird in flight.').caption).toBe('A bird in flight.');
    expect(() => parseIllustration({ mode: 'plan_story' }, 'reply\nbad')).toThrow('reply\nbad');
});
