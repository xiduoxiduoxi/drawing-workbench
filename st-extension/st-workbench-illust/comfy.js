import { buildWorkflow } from './workflow.js';

async function post(ctx, path, body, signal) {
    signal.throwIfAborted();
    const response = await fetch(path, {
        method: 'POST', signal, body: JSON.stringify(body),
        headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
    });
    const raw = await response.text();
    signal.throwIfAborted();
    if (path.endsWith('/ping') && response.ok) return true; // sendStatus(200) 返回 OK。
    let result;
    try { result = JSON.parse(raw); } catch { throw new Error(raw || response.statusText); }
    if (!response.ok || result?.error) throw new Error(result?.error?.message || (typeof result?.error === 'string' && result.error) || raw);
    return result;
}

export function ping(ctx, url, signal) {
    return post(ctx, '/api/sd/comfy/ping', { url }, signal);
}

export async function readLists(ctx, url, signal) {
    const fields = ['models', 'samplers', 'schedulers', 'vaes'];
    const results = await Promise.all(fields.map(field => post(ctx, '/api/sd/comfy/' + field, { url }, signal)));
    const lists = Object.fromEntries(fields.map((key, i) => [key, results[i]]));
    lists.models = lists.models.map(({ value, text }) =>
        /^(unet|ckpt):/.test(value) ? value : (/^(?:UNet|GGUF):/i.test(text) ? 'unet:' : 'ckpt:') + value);
    return lists;
}

export async function drawAndUpload(ctx, url, preset, shot, name, signal) {
    const wf = buildWorkflow(preset, shot.caption, shot.negative, shot.options);
    const { format, data } = await post(ctx, '/api/sd/comfy/generate', {
        url, prompt: JSON.stringify({ prompt: wf }),
    }, signal);
    if (!format || !data) throw new Error('no_images');
    const result = await post(ctx, '/api/images/upload', {
        image: data, format, ch_name: name, filename: 'st-wbi-' + crypto.randomUUID() + '.' + format,
    }, signal);
    if (!result.path) throw new Error('missing_image_path');
    return result.path;
}
