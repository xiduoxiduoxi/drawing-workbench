import { afterEach, expect, it, vi } from 'vitest';
import { exportDraw, importPresets, importContextPresets, normalizeCtx, parseWorkflow } from '../../st-extension/st-workbench-illust/presets.js';
import { buildWorkflow, composePositive } from '../../st-extension/st-workbench-illust/workflow.js';
import { drawAndUpload } from '../../st-extension/st-workbench-illust/comfy.js';

const moss = {
    name: 'MOSS 3.1',
    fixed: { pos: 'sky_style', posPos: 'post', negOn: false, neg: 'clouds' },
    comfy: {
        arch: 'mossSft', sel: 'merge:moss_image_sft_detail', clip: 'clip.sft', clipType: 'moss_image', vae: 'vae.sft',
        sampler: 'euler', scheduler: 'beta', accel: false, krea2: false, directSlg: { layer: 21, start: 10, end: 90 },
        pass2: { enabled: true, steps: 12, cfg: 2, denoise: .4, scale: 2, shift: 3, saveFirst: true },
        loras: [{ name: 'art', w: .2, c: 0 }, { name: 'off', w: 1, off: 1 }, { name: 'hero', w: 1 }], workflow: '',
    },
    params: { steps: 22, cfg: 0 },
};
const roles = { char_lora: { name: 'Hero', w: .8 }, add_loras: [{ name: 'bird', w: .3 }] };
const generic = { name: 'general', comfy: { sel: 'ckpt:base' } };
const sample = (preset, opts = {}) => buildWorkflow(preset, 'Sunrise.', 'rain', opts, 42);
const catalog = () => ({ drawPresets: [], aiPresets: [] });

afterEach(() => vi.unstubAllGlobals());

it.each([{ wb_cfx: 1, preset: moss }, { wb_cfx: 1, presets: [moss] }, [moss], moss].map(data => [data]))(
    'round-trips draw data and names collisions without overwriting', data => {
        const s = catalog();
        importPresets(s, 'draw', JSON.stringify(data));
        expect(JSON.parse(exportDraw(s, false))).toMatchObject({ wb_cfx: 1, preset: moss });
        importPresets(s, 'draw', data);
        expect(s.preset).toBe('MOSS 3.1 (2)');
        s.drawPresets[1].comfy.pass2.steps = 1;
        expect(s.drawPresets[0].comfy.pass2.steps).toBe(12);
        const target = catalog();
        importPresets(target, 'draw', exportDraw(s, true));
        expect(target).toEqual(s);
    });

it('imports single and multiple Workbench contexts without replacing names, entries or flags', () => {
    const s = { ctxPresets: [] };
    const entry = { id: 'a', name: 'weather', role: 'system', enabled: false, triggerMode: 'trigger',
        content: 'mist', triggerWords: 'rain', andTriggerWords: 'night' };
    const raw = { entries: [entry], jailPrompt: 'prefix', jailOn: false, defaultPrompt: 'guide', defaultOn: false,
        mossPrompt: 'layout', dialect: 'moss', mossJson: true };
    const [first] = importContextPresets(s, '\uFEFF' + JSON.stringify({ 夜: raw }));
    expect(first).toEqual({ name: '夜', ...raw });
    expect(s.ctxPreset).toBe('夜');
    expect(normalizeCtx(first)).toEqual(first);
    const added = importContextPresets(s, { 夜: raw, 晨: { entries: [] } });
    expect(added.map(x => x.name)).toEqual(['夜 (2)', '晨']);
    expect(s.ctxPreset).toBe('夜 (2)');
    added[0].entries[0].content = 'changed';
    expect(first.entries[0].content).toBe('mist');
    expect(entry.content).toBe('mist');
});

it('normalizes bare entries, filename fallback, history and all profile containers', () => {
    const s = { ctxPresets: [] };
    const [bare] = importContextPresets(s, { entries: ['warm', { role: 'assistant', content: 'yes' }] }, 'notes.json');
    expect(bare).toMatchObject({ name: 'notes', mossJson: false, defaultOn: true, jailOn: true,
        entries: [{ id: expect.any(String), name: '条目 1', role: 'user', content: 'warm', enabled: true,
            triggerMode: 'always', triggerWords: '', andTriggerWords: '' }, { role: 'assistant', content: 'yes' }] });
    const [history] = importContextPresets(s, { name: 'prior', history: [{ user: 'one', assistant: 'two' }, { user: 'three' }] });
    expect(history.entries.map(e => [e.role, e.content])).toEqual([['user', 'one'], ['assistant', 'two'], ['user', 'three']]);
    const added = importContextPresets(s, { context_presets: { A: { entries: [] } },
        test_context_profiles: { B: { entries: [] } }, context_profiles: { C: { history: [] } }, other: {} });
    expect(added.map(p => p.name)).toEqual(['A', 'B', 'C']);
    expect(importContextPresets(s, [{ role: 'system', content: 'ok' }])[0].entries[0].role).toBe('system');
});

it('converts both world book formats and rejects unrelated or mixed imports atomically', () => {
    const s = { ctxPresets: [] };
    const book = { name: 'weather', worldBooks: [{ id: 101, keywords: ['clouds', 'rain'], triggerMode: 'green', content: 'cool' },
        { role: 'assistant', active: false, content: 'echo' }] };
    expect(importContextPresets(s, book)[0].entries).toMatchObject([
        { id: '101', role: 'system', triggerMode: 'trigger', triggerWords: 'clouds, rain', content: 'cool' },
        { role: 'assistant', enabled: false, content: 'echo' },
    ]);
    expect(importContextPresets(s, [book, { name: 'other', worldBooks: [] }]).map(p => p.name)).toEqual(['weather (2)', 'other']);
    const snapshot = structuredClone(s);
    for (const invalid of [{ wb_cfx: 1, preset: moss }, { wb_ai: 1, entries: [] }, { valid: book, invalid: {} }, {}, [moss]]) {
        expect(() => importContextPresets(s, invalid)).toThrow('invalid_presets');
        expect(s).toEqual(snapshot);
    }
});

it('assembles the same fixed prefix or suffix for saved prompts and ComfyUI', () => {
    const caption = '{"summary":{"caption":"Sunrise."},"items":[]}';
    for (const fixed of [undefined, { pos: '' }, { pos: '  light ' }, { pos: 'sky', posPos: 'post' }]) {
        const positive = composePositive(caption, fixed);
        expect(buildWorkflow({ ...moss, fixed }, caption, '', {}, 1)[6].inputs.text).toBe(positive);
        expect(composePositive(positive, fixed)).toBe(positive);
    }
});

it('validates API workflow imports atomically, including prompt envelopes', () => {
    const s = catalog();
    const bad = { name: 'UI', comfy: { workflow: '{"nodes":[],"links":[]}' } };
    expect(() => importPresets(s, 'draw', [moss, bad])).toThrow('invalid_api_workflow');
    expect(s.drawPresets).toEqual([]);
    expect(() => parseWorkflow({ prompt: { nodes: [] } })).toThrow();
    expect(() => importPresets(s, 'draw', { wb_ai: 1, preset: { name: 'AI' } })).toThrow();
    const graph = sample(generic);
    expect(parseWorkflow({ prompt: graph })).toEqual(graph);
});

it('wires MOSS 3.1, SLG, both LoRA channels and pass2 with one final output', () => {
    const wf = sample(moss, { ...roles, width: 768, height: 1344 });
    expect(wf[1].class_type).toBe('ModelMergeMOSSImage');
    expect(wf[1].inputs).toMatchObject({ 'layers.0.': .75, 'layers.41.': .1, model1: ['1_base', 0], model2: ['1_sft', 0] });
    expect(wf[2]).toMatchObject({ class_type: 'ModelSamplingAuraFlow', inputs: { shift: 5 } });
    expect(wf[5]).toMatchObject({ class_type: 'SkipLayerGuidanceDiTSimple',
        inputs: { single_layers: '21', start_percent: .1, end_percent: .9 } });
    expect(wf.lora20.inputs).toMatchObject({ model: ['5', 0], strength_model: .2, strength_clip: 0 });
    expect(wf.lora21.inputs).toMatchObject({ lora_name: 'bird', clip: ['lora20', 1] });
    expect(wf.charLora.inputs).toMatchObject({ model: ['lora21', 0], clip: ['lora21', 1], lora_name: 'Hero', strength_model: .8 });
    expect(wf[6].inputs).toEqual({ text: 'Sunrise., sky_style', clip: ['charLora', 1] });
    expect(wf[8]).toEqual({ class_type: 'EmptyFlux2LatentImage', inputs: { width: 768, height: 1344, batch_size: 1 } });
    expect(wf[9].inputs).toMatchObject({ model: ['charLora', 0], seed: 42, steps: 22, cfg: 0 });
    expect(wf.p2_sample.inputs).toMatchObject({ steps: 12, denoise: .4, cfg: 2, seed: 42, model: ['p2_lora2', 0] });
    expect(wf.p2_scale.inputs.scale_by).toBe(2);
    expect(wf.p2_flow.inputs.shift).toBe(3);
    expect(wf[11].inputs.images).toEqual(['p2_decode', 0]);
    expect(wf.p2_first).toBeUndefined();
    expect(moss.comfy.pass2.saveFirst).toBe(true);
    expect(Object.values(wf).filter(n => n.class_type === 'SaveImage')).toHaveLength(1);
});

it('keeps Krea on a separate VAE and model and supports both generic loaders', () => {
    const k = sample({ ...moss, comfy: { ...moss.comfy, krea2: true } }, roles);
    expect(k.k2_sample.inputs).toMatchObject({ model: ['k2_model', 0], noise_seed: 42, steps: 8 });
    expect(k.k2_encode.inputs.vae).toEqual(['k2_vae', 0]);
    expect(k[11].inputs.images).toEqual(['k2_decode', 0]);
    expect(k.p2_sample).toBeUndefined();
    const ck = sample(generic, roles);
    expect(ck[4].inputs.ckpt_name).toBe('base');
    expect(ck.charLora.inputs.clip).toEqual(['lora0', 1]);
    expect(ck[8].inputs.vae).toEqual(['4', 2]);
    const unet = sample({ name: 'u', comfy: { sel: 'unet:a', clip: 'c', vae: 'v', pass2: { enabled: true, sel: 'ckpt:b', saveFirst: true } } });
    expect(unet[4].inputs.unet_name).toBe('a');
    expect(unet[11].inputs.clip_name).toBe('c');
    expect(unet.p2_model.inputs.ckpt_name).toBe('b');
    expect(unet.p2_first).toBeUndefined();
});

it('injects API graph inputs, numeric placeholders, model, CLIP, roles and final-only output through the proxy', async () => {
    const graph = sample({ name: 'old', comfy: { sel: 'unet:old' } });
    graph[6].inputs.text = 'art %prompt%';
    graph[7].inputs.text = '%negative_prompt%';
    graph.p2_first = graph[9];
    graph.extra = { class_type: 'Example', inputs: { model: '%MODEL_NAME%', clip: '%clip%', vae: '%vae%',
        x: '%width%', y: '%height%', s: '%steps%', cfg: '%cfg%', seed: '%seed%', label: '%sampler% / %scheduler%' } };
    const preset = { name: 'api', comfy: { sel: 'unet:new', clip: 'c', clipType: 'flux', vae: 'v',
        sampler: 'euler', scheduler: 'beta', workflow: JSON.stringify({ prompt: graph }) }, params: { steps: 9, cfg: 2 } };
    const signal = new AbortController().signal;
    const ctx = { getRequestHeaders: () => ({ 'x-csrf-token': 'test' }) };
    const url = 'http://127.0.0.1:8188';
    const send = vi.fn(async path => ({ ok: true, text: async () => JSON.stringify(path.endsWith('/upload')
        ? { path: '/image.webp' } : { format: 'webp', data: 'YWJj' }) }));
    vi.stubGlobal('fetch', send);
    expect(await drawAndUpload(ctx, url, preset, { caption: 'sky', negative: 'rain', options: roles }, 'card', signal)).toBe('/image.webp');
    const [[route, first], [upload, second]] = send.mock.calls;
    expect([route, upload]).toEqual(['/api/sd/comfy/generate', '/api/images/upload']);
    expect(first.signal).toBe(signal);
    expect(second.signal).toBe(signal);
    const body = JSON.parse(first.body);
    const wf = JSON.parse(body.prompt).prompt;
    expect(body).toEqual({ url, prompt: JSON.stringify({ prompt: wf }) });
    expect(wf.extra.inputs).toEqual({ model: 'new', clip: 'c', vae: 'v', x: 1024, y: 1024,
        s: 9, cfg: 2, seed: wf[3].inputs.seed, label: 'euler / beta' });
    expect(wf[3].inputs).toMatchObject({ steps: 9, cfg: 2, sampler_name: 'euler', scheduler: 'beta', model: ['charLora1', 0] });
    expect(wf[6].inputs).toMatchObject({ clip: ['charLora1', 1], text: 'art sky' });
    expect(wf[7].inputs.text).toBe('rain');
    expect(wf.charLora1.inputs.model).toEqual(['charLora', 0]);
    expect(wf[4].inputs.unet_name).toBe('new');
    expect(wf[11].inputs).toMatchObject({ clip_name: 'c', type: 'flux' });
    expect(wf.p2_first).toBeUndefined();
    expect(JSON.parse(second.body)).toMatchObject({ image: 'YWJj', format: 'webp', ch_name: 'card' });
});
