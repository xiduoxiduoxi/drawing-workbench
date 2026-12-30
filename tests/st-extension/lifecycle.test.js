import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { activate, disable, clean } from '../../st-extension/st-workbench-illust/index.js';

const ns = 'st_workbench_illust';
const query = s => document.querySelector(s);
const click = label => [...document.querySelectorAll('button')].find(b => b.textContent === label).click();
const tick = async () => { await new Promise(resolve => setTimeout(resolve, 0)); };

async function host({ ready = true, hold = false, holdDraw = false, fail = false, auto = false, settings = {} } = {}) {
    document.body.innerHTML = '<div id="extensions_settings"></div><div id="chat">'
        + '<div class="mes" mesid="0"><div class="extraMesButtons"></div><div class="mes_text"></div></div>'
        + '<div class="mes" mesid="1"><div class="extraMesButtons"></div><div class="mes_text">'
        + '<p>她回到了阔别已久的家乡。</p><p>晚霞照亮了青色的屋顶。</p></div></div></div>';
    const events = new Map();
    const emit = (name, ...args) => events.get(name)?.(...args);
    const msg = { mes: '<think>隐藏</think>她回到了阔别已久的家乡。\n晚霞照亮了青色的屋顶。',
        name: '甲', extra: { other: 1 }, swipe_id: 0, swipe_info: [{ extra: { other: 1 } }, { extra: {} }] };
    const ctx = {
        eventTypes: new Proxy({}, { get: (_, key) => key === 'message_iframe_render_ended' ? undefined : key }),
        eventSource: {
            on: (name, fn) => { events.set(name, fn); if (ready && name === 'APP_READY') fn(); },
            removeListener: (name, fn) => { if (events.get(name) === fn) events.delete(name); },
        },
        chatId: 'chat', characterId: 0, characters: [{ name: '青山' }], groups: [],
        chat: [{ name: '乙', is_user: true, mes: '她叫青鸟' }, msg],
        getRequestHeaders: () => ({ 'X-Host': 'test' }), saveChat: vi.fn(), saveSettingsDebounced: vi.fn(),
        extensionSettings: { [ns]: { auto, stProfileId: 'local', preset: 'sky',
            drawPresets: [{ name: 'sky', comfy: { arch: 'mossSft' } }],
            characters: [{ id: 'a', name: '青鸟', traits: 'blue hair', global: true }], ...settings } },
    };
    vi.stubGlobal('SillyTavern', { getContext: () => ctx });
    const jobs = [], uploads = [], cancels = [];
    const scenes = [...query('[mesid="1"] .mes_text').children].map(p => ({
        anchor: p.textContent, excerpt: p.textContent, characters: ['青鸟'], ratio: '3:4',
    }));
    const ok = value => ({ ok: true, text: async () => JSON.stringify(value) });
    const draws = [];
    const pending = (signal, phase) => new Promise((_, reject) => signal.addEventListener('abort', () => {
        cancels.push(phase);
        reject(signal.reason);
    }, { once: true }));
    ctx.ConnectionManagerRequestService = {
        getSupportedProfiles: () => [{ id: 'local', name: 'Local' }],
        sendRequest: vi.fn(async (id, messages, maxTokens, opts) => {
            const [system, text] = messages.map(m => m.content);
            const plan = system.includes('<floor_text>');
            jobs.push({ mode: plan ? 'plan_story' : 'illust_draw', text, system });
            if (hold) return pending(opts.signal, 'profile');
            return { content: JSON.stringify(plan ? { scenes } : { caption: 'A blue bird.', negative: ['clouds'] }) };
        }),
    };
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
        const body = JSON.parse(opts.body);
        if (url === '/api/sd/comfy/ping') return { ok: true, text: async () => 'OK' };
        if (url === '/api/sd/comfy/models') return ok([{ value: 'a.sft', text: 'UNet: a' }, { value: 'b.sft', text: 'b' }]);
        if (/^\/api\/sd\/comfy\/(samplers|schedulers|vaes)$/.test(url)) return ok(['x']);
        if (url === '/api/images/upload') {
            uploads.push({ ...body, headers: opts.headers });
            return ok({ path: '/user/images/' + uploads.length + '.png' });
        }
        if (url === '/api/sd/comfy/generate') {
            draws.push({ body, wf: JSON.parse(body.prompt).prompt, signal: opts.signal });
            if (holdDraw) return pending(opts.signal, 'generate');
            if (fail) { fail = false; return { ok: false, text: async () => '<error>\n原样' }; }
            return ok({ format: 'png', data: 'dGVzdA==' });
        }
        throw new Error('unexpected request ' + url);
    }));
    activate();
    activate();
    await tick();
    return { emit, msg, ctx, events, jobs, draws, uploads, cancels };
}

afterEach(() => {
    clean();
    vi.useRealTimers();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
});

it('binds settings to a specific card, imports text read-only, and refreshes on group changes', async () => {
    const { ctx, emit } = await host();
    const set = (key, value) => {
        const input = query('[data-st-wbi-field="' + key + '"]');
        input.value = value;
        input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const source = { characterPresets: { 纸鸢: { nameCN: '筝', characterTraits: 'yellow scarf' } } };
    ctx.extensionSettings['st-chatu8'] = source;
    const original = structuredClone(source);
    click('从智绘姬导入');
    click('纸鸢');
    expect(query('[data-st-wbi-field="traits"]').value).toBe('yellow scarf');
    set('traits', 'blue scarf');
    set('countMin', '7');
    document.querySelectorAll('.st-wbi-enable')[1].click();
    expect(ctx.extensionSettings[ns].cardBindings.青山.enabledCharIds).toHaveLength(1);
    expect(ctx.extensionSettings[ns].countMax).toBe(7);
    expect(ctx.saveSettingsDebounced).toHaveBeenCalled();
    expect(source).toEqual(original);
    ctx.groupId = 'team';
    ctx.groups.push({ id: 'team', name: '山海' });
    emit('CHAT_CHANGED');
    expect(query('.st-wbi-roles b').textContent).toContain('山海');
    expect(document.querySelectorAll('.st-wbi-enable')[1].checked).toBe(false);
});

it('preserves the previous image if saving a replacement fails, and restores it on reload', async () => {
    const { ctx, msg, emit } = await host();
    query('.st-wbi-mes-btn').click();
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(3));
    const before = structuredClone(msg.extra);
    ctx.saveChat.mockRejectedValueOnce(new Error('save rejected'));
    click('AI 重写重画');
    await vi.waitFor(() => expect(query('.st-wbi-slot .st-wbi-error')?.textContent).toBe('save rejected'));
    expect(msg.extra).toEqual(before);
    expect(msg.swipe_info[0].extra).toEqual(before);
    disable();
    activate();
    emit('APP_READY');
    await tick();
    expect(query('.st-wbi-image').getAttribute('src')).toBe(location.origin + '/user/images/1.png');
    vi.stubGlobal('confirm', () => true);
    click('清空本楼插图');
    await tick();
    expect(msg.extra).toEqual({ other: 1 });
    expect(msg.swipe_info[0].extra).toEqual({ other: 1 });
    expect(query('.st-wbi-slot')).toBeNull();
});

it('mounts once on APP_READY, restores after edits/swipes, uploads each image and redraws locally', async () => {
    const { emit, ctx, msg, jobs, draws, uploads, events } = await host({ ready: false });
    expect(query('.st-wbi-panel')).toBeNull();
    emit('APP_READY');
    emit('APP_READY');
    await tick();
    emit('USER_MESSAGE_RENDERED', 0);
    emit('CHARACTER_MESSAGE_RENDERED', 1);
    expect(document.querySelectorAll('.st-wbi-mes-btn')).toHaveLength(1);
    expect(document.querySelectorAll('.st-wbi-panel')).toHaveLength(1);
    expect(jobs).toHaveLength(0);
    query('.st-wbi-mes-btn').click();
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(3));
    expect(jobs[0].system).toContain('3～4');
    expect(jobs[0].text).toContain('[乙]: 她叫青鸟');
    expect(jobs[1].text).toContain('<target_passage>\n她回到了阔别已久的家乡。');
    expect(jobs[1].text).toContain('name: 青鸟 | traits: blue hair');
    expect(jobs[2].text).toContain('<target_passage>\n晚霞照亮了青色的屋顶。');
    expect(draws[0].wf[8].inputs).toMatchObject({ width: 896, height: 1152 });
    expect(draws[0].body).toEqual({ url: 'http://127.0.0.1:8188', prompt: JSON.stringify({ prompt: draws[0].wf }) });
    expect(draws[0].wf[6].inputs.text).toBe('A blue bird.');
    expect(draws[0].wf[7].inputs.text).toContain('clouds, worst quality');
    expect(uploads[0]).toMatchObject({ ch_name: '青山', format: 'png', image: 'dGVzdA==', headers: { 'X-Host': 'test' } });
    expect(msg.extra[ns].swipes['0']).toHaveLength(2);
    expect(msg.swipe_info[0].extra[ns]).toEqual(msg.extra[ns]);
    expect(msg.extra.other).toBe(1);
    for (let i = 0; i < 3; i++) emit('MESSAGE_UPDATED', 1);
    expect(document.querySelectorAll('.mes_text p + .st-wbi-slot')).toHaveLength(2);
    query('.st-wbi-image').click();
    expect(query('.st-wbi-lightbox').hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(query('.st-wbi-lightbox').hidden).toBe(true);
    click('换种重画');
    await vi.waitFor(() => expect(uploads).toHaveLength(3));
    expect(jobs).toHaveLength(3);
    expect(draws[2].wf[9].inputs.seed).not.toBe(draws[0].wf[9].inputs.seed);
    const copy = structuredClone(draws[0].wf);
    copy[9].inputs.seed = draws[2].wf[9].inputs.seed;
    expect(draws[2].wf).toEqual(copy);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/sd/comfy/ping',
        ...Array(3).fill(['/api/sd/comfy/generate', '/api/images/upload']).flat()]);
    for (const [, opts] of fetch.mock.calls) {
        expect(opts.method).toBe('POST');
        expect(opts.headers).toMatchObject({ 'X-Host': 'test', 'Content-Type': 'application/json' });
    }
    msg.swipe_id = 1;
    msg.extra = {};
    emit('MESSAGE_SWIPED', 1);
    expect(query('.st-wbi-image')).toBeNull();
    msg.swipe_id = 0;
    msg.extra = structuredClone(msg.swipe_info[0].extra);
    emit('MESSAGE_SWIPED', 1);
    expect(query('.st-wbi-image').getAttribute('src')).toBe(location.origin + '/user/images/3.png');
    click('删除单张');
    await tick();
    expect(msg.extra[ns].swipes['0']).toHaveLength(1);
    disable();
    expect(events.size).toBe(0);
    expect(query('[class*="st-wbi-"]')).toBeNull();
});

it('keeps the original error, finishes later scenes and retries a single slot', async () => {
    const { ctx, emit, jobs } = await host({ fail: true, auto: true });
    emit('CHARACTER_MESSAGE_RENDERED', 1, 'normal');
    emit('CHARACTER_MESSAGE_RENDERED', 1, 'normal');
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(2));
    expect(query('.st-wbi-slot .st-wbi-error').textContent).toBe('<error>\n原样');
    click('重试');
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(3));
    expect(jobs.map(b => b.mode)).toEqual(['plan_story', 'illust_draw', 'illust_draw', 'illust_draw']);
    expect(document.querySelectorAll('.st-wbi-image')).toHaveLength(2);
    expect(query('.st-wbi-slot .st-wbi-error')).toBeNull();
});

it.each(['disable', 'clean', 'stop', 'swipe', 'chat'])('cancels a pending job on %s', async action => {
    const { msg, emit, ctx, cancels } = await host({ holdDraw: true });
    query('.st-wbi-mes-btn').click();
    const raw = msg.mes;
    msg.swipes = [raw, '另一条'];
    await tick();
    if (action === 'disable') disable();
    if (action === 'clean') clean();
    if (action === 'stop') click('中断');
    if (action === 'swipe') { msg.swipe_id = 1; msg.mes = msg.swipes[1]; emit('MESSAGE_SWIPED', 1); }
    if (action === 'chat') emit('CHAT_CHANGED');
    await tick();
    expect(cancels).toEqual(['generate']);
    expect(ctx.saveChat).toHaveBeenCalledTimes(2);
    expect(msg.mes).toBe(action === 'swipe' ? '另一条' : raw);
    expect(msg.swipes).toEqual([raw, '另一条']);
    expect(msg.extra[ns]).toBeUndefined();
    expect(msg.swipe_info[0].extra[ns]).toBeUndefined();
    expect(query('.st-wbi-slot')).toBeNull();
});

const field = name => query('.st-wbi-modal [data-st-wbi-field="' + name + '"]');
const choose = (selector, label) => [...query(selector).querySelectorAll('button')].find(b => b.textContent === label).click();
const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
function mouse(target, type, x = 20, y = 60) {
    return target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }));
}

it('keeps the drawer minimal, toggles the dialog and syncs both FAB controls with legacy settings', async () => {
    const { ctx } = await host({ settings: { extractTag: '', countMin: 2 } });
    const s = ctx.extensionSettings[ns];
    const fab = query('.st-wbi-fab'), backdrop = query('.st-wbi-modal-backdrop');
    expect(s).toMatchObject({ extractTag: '', countMin: 2, fabEnabled: true, fabSize: 46, fabOpacity: .92,
        fabPos: null, dblClickTrigger: true, footerTrigger: true, auto: false });
    expect(fab.parentElement).toBe(document.body);
    expect(query('.st-wbi-fab-dot.is-online')).toBeTruthy();
    expect(query('.st-wbi-status-text').textContent).toBe('ComfyUI 在线');
    expect(query('#extensions_settings .st-wbi-card')).toBeNull();
    expect(document.querySelectorAll('#extensions_settings input')).toHaveLength(1);
    expect(backdrop.hidden).toBe(true);
    fab.click();
    expect(backdrop.hidden).toBe(false);
    fab.click();
    expect(backdrop.hidden).toBe(true);
    click('打开工作台插图窗口');
    expect(backdrop.hidden).toBe(false);
    query('.st-wbi-modal').click();
    expect(backdrop.hidden).toBe(false);
    backdrop.click();
    expect(backdrop.hidden).toBe(true);
    fab.click();
    escape();
    expect(backdrop.hidden).toBe(true);
    fab.click();
    for (const [key, value] of [['fabSize', 60], ['fabOpacity', .45]]) {
        field(key).value = value;
        field(key).dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(fab.style.width).toBe('60px');
    expect(fab.style.opacity).toBe('0.45');
    field('fabEnabled').click();
    expect(fab.hidden).toBe(true);
    expect(query('.st-wbi-entry input').checked).toBe(false);
    click('×');
    expect(backdrop.hidden).toBe(true);
    query('.st-wbi-entry input').click();
    expect(field('fabEnabled').checked).toBe(true);
    expect(fab.hidden).toBe(false);
});

it('distinguishes clicks from drags, persists a visible position, clamps on resize and resets', async () => {
    const { ctx } = await host();
    const fab = query('.st-wbi-fab'), s = ctx.extensionSettings[ns];
    vi.spyOn(fab, 'getBoundingClientRect').mockReturnValue({ left: 20, top: 60 });
    mouse(fab, 'pointerdown');
    mouse(window, 'pointerup', 23, 64);
    fab.click();
    expect(query('.st-wbi-modal-backdrop').hidden).toBe(false);
    expect(s.fabPos).toBeNull();
    escape();
    mouse(fab, 'pointerdown');
    mouse(window, 'pointermove', 240, 180);
    mouse(window, 'pointerup', 240, 180);
    fab.click();
    expect(query('.st-wbi-modal-backdrop').hidden).toBe(true);
    expect(s.fabPos).toEqual({ left: 240, top: 180 });
    expect(ctx.saveSettingsDebounced).toHaveBeenCalled();
    disable();
    activate();
    await tick();
    const restored = query('.st-wbi-fab');
    expect(restored.style.left).toBe('240px');
    vi.stubGlobal('innerWidth', 200);
    vi.stubGlobal('innerHeight', 160);
    window.dispatchEvent(new Event('resize'));
    expect(ctx.extensionSettings[ns].fabPos).toEqual({ left: 148, top: 108 });
    mouse(restored, 'pointerdown');
    mouse(window, 'pointerup', -80, 999);
    expect(ctx.extensionSettings[ns].fabPos).toEqual({ left: 0, top: 108 });
    choose('.st-wbi-entry', '重置悬浮球位置');
    expect(ctx.extensionSettings[ns].fabPos).toBeNull();
    expect([restored.style.left, restored.style.top]).toEqual(['', '']);
});

it('opens on a touch tap immediately after dragging even if the browser omits the click', async () => {
    const { ctx } = await host();
    const fab = query('.st-wbi-fab');
    const pointer = (type, x) => {
        const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: 60 });
        Object.assign(e, { pointerId: 1, pointerType: 'touch' });
        fab.dispatchEvent(e);
    };
    pointer('pointerdown', 20);
    pointer('pointermove', 130);
    pointer('pointerup', 130);
    expect(ctx.extensionSettings[ns].fabPos.left).toBe(110);
    expect(query('.st-wbi-modal-backdrop').hidden).toBe(true);
    pointer('pointerdown', 130);
    pointer('pointerup', 130);
    expect(fab.dispatchEvent(new Event('touchend', { cancelable: true }))).toBe(false);
    expect(query('.st-wbi-modal-backdrop').hidden).toBe(false);
});

it('keeps the raw connection error in the dialog and restores the three online indicators on refresh', async () => {
    await host();
    fetch.mockResolvedValueOnce({ ok: false, text: async () => 'network <error>\n第二行' });
    query('.st-wbi-fab').click();
    click('刷新连接');
    await tick();
    expect(query('.st-wbi-status-text').textContent).toBe('ComfyUI 离线');
    expect(query('.st-wbi-status.is-online')).toBeNull();
    expect(query('.st-wbi-config .st-wbi-error').textContent).toBe('network <error>\n第二行');
    click('刷新连接');
    await tick();
    expect(document.querySelectorAll('.st-wbi-status.is-online')).toHaveLength(3);
    expect(query('.st-wbi-config .st-wbi-error').textContent).toBe('');
});

it('switches three tabs, displays card bindings, import counts and editable character fields', async () => {
    const { ctx } = await host();
    ctx.extensionSettings['st-chatu8'] = {
        characterPresets: { 纸鸢: { characterTraits: 'red eyes', fullBodySFW: 'yellow scarf' } },
        characterEnablePresets: { sky: { bindCharacterCard: '青山', characters: ['纸鸢'] } },
    };
    query('.st-wbi-fab').click();
    expect([...document.querySelectorAll('.st-wbi-tab')].map(b => b.textContent)).toEqual(['配图设置', '预设与接口', '角色管理']);
    expect(query('.st-wbi-roles').hidden).toBe(true);
    query('.st-wbi-tab:last-child i').click();
    expect(query('.st-wbi-config').hidden).toBe(true);
    expect(query('.st-wbi-roles').hidden).toBe(false);
    click('从智绘姬导入');
    expect(query('.st-wbi-import-summary').textContent).toBe('导入 1 / 更新 0 / 绑定 1 卡');
    expect([...document.querySelectorAll('.st-wbi-enable')].map(el => [el.checked, el.disabled]))
        .toEqual([[true, true], [true, false]]);
    click('纸鸢');
    expect(field('traits').value).toBe('red eyes');
    expect(field('outfit').value).toBe('yellow scarf');
    expect(query('.st-wbi-overrides').open).toBe(false);
    click('配图设置');
    expect(query('.st-wbi-config').hidden).toBe(false);
    expect(query('.st-wbi-roles').hidden).toBe(true);
});

it('finds the latest AI floor, reflects running progress in both places and stops via the bubble', async () => {
    const { ctx, jobs, cancels } = await host({ holdDraw: true });
    ctx.chat.push({ mes: '新的楼层<now_plot>最新正文</now_plot>' }, { is_user: true, mes: '用户' }, { is_system: true });
    const root = query('[mesid="1"]').cloneNode(true);
    root.setAttribute('mesid', 2);
    query('#chat').append(root);
    const fab = query('.st-wbi-fab');
    fab.click();
    click('给最新楼配图');
    expect(query('.st-wbi-modal-backdrop').hidden).toBe(true);
    expect(root.querySelector('.st-wbi-footer').textContent).toContain('正在拆段…');
    await tick();
    expect(jobs[0].text).toContain('<floor_text>\n最新正文\n</floor_text>');
    expect(fab.classList.contains('is-running')).toBe(true);
    expect(query('.st-wbi-fab-badge').textContent).toBe('1/2');
    expect(root.querySelector('.st-wbi-footer').textContent).toContain('正在生成第 1/2 张…');
    mouse(root.querySelector('p'), 'dblclick');
    choose('.st-wbi-bubble', '中断生成');
    await tick();
    expect(cancels).toHaveLength(1);
    expect(fab.classList.contains('is-running')).toBe(false);
    expect(query('.st-wbi-fab-badge').textContent).toBe('');
});

it('opens a clamped bubble only on eligible text and leaves disabled or excluded events untouched', async () => {
    const { ctx } = await host();
    const p = query('.mes_text p');
    p.insertAdjacentHTML('beforeend', '<a><i></i></a><button></button><img><select></select><input><textarea></textarea>'
        + '<video></video><audio></audio><canvas></canvas><svg><path></path></svg><span class="mes_reasoning"></span>'
        + '<details><summary>推理</summary></details><span data-st-chatu8></span><span class="other st-wbi-slot"></span>');
    for (const el of [...p.querySelectorAll('*:not(details)'), query('[mesid="0"] .mes_text'), query('.st-wbi-footer')]) {
        expect(mouse(el, 'dblclick')).toBe(true);
        expect(query('.st-wbi-bubble')).toBeNull();
    }
    ctx.chat[0].is_user = false;
    ctx.chat[0].is_system = true;
    expect(mouse(query('[mesid="0"] .mes_text'), 'dblclick')).toBe(true);
    const selection = window.getSelection();
    selection.selectAllChildren(p);
    expect(mouse(p, 'dblclick', innerWidth, innerHeight)).toBe(false);
    expect(selection.rangeCount).toBe(0);
    const bubble = query('.st-wbi-bubble');
    expect(parseInt(bubble.style.left)).toBeLessThan(innerWidth);
    expect(parseInt(bubble.style.top)).toBeLessThan(innerHeight);
    escape();
    expect(query('.st-wbi-bubble-overlay')).toBeNull();
    mouse(p, 'dblclick');
    query('.st-wbi-bubble-overlay').click();
    expect(query('.st-wbi-bubble')).toBeNull();
    mouse(p, 'dblclick');
    choose('.st-wbi-bubble', '打开设置窗');
    expect(query('.st-wbi-modal-backdrop').hidden).toBe(false);
    expect(query('.st-wbi-bubble')).toBeNull();
    field('dblClickTrigger').click();
    escape();
    selection.selectAllChildren(p);
    expect(mouse(p, 'dblclick')).toBe(true);
    expect(selection.rangeCount).toBe(1);
    selection.removeAllRanges();
    expect(query('.st-wbi-bubble')).toBeNull();
});

function touchTap(p) {
    function touch(type, time, x) {
        const event = new p.ownerDocument.defaultView.Event(type, { bubbles: true, cancelable: true });
        const point = { clientX: x, clientY: 120 };
        Object.defineProperty(event, 'timeStamp', { value: time });
        Object.assign(event, { touches: type === 'touchend' ? [] : [point], changedTouches: [point] });
        return p.dispatchEvent(event);
    }
    return (t, x = 40, scroll = false) => {
        touch('touchstart', t, x);
        if (scroll) touch('touchmove', t + 10, x + 80);
        return touch('touchend', t + 20, x);
    };
}

it('accepts three nearby touches within 350ms, rejecting scrolling, distant and slow taps', async () => {
    await host();
    const tap = touchTap(query('.mes_text p'));
    tap(0); tap(100); tap(200, 40, true);
    expect(query('.st-wbi-bubble')).toBeNull();
    tap(500); tap(600); tap(700, 120);
    expect(query('.st-wbi-bubble')).toBeNull();
    tap(1000); tap(1250); tap(1500);
    expect(query('.st-wbi-bubble')).toBeNull();
    tap(2000); tap(2100, 42);
    expect(tap(2200)).toBe(false);
    choose('.st-wbi-bubble', '取消');
    field('dblClickTrigger').click();
    tap(2300); tap(2400);
    expect(tap(2500)).toBe(true);
    expect(query('.st-wbi-bubble')).toBeNull();
});

it('generates via the bubble, confirms before clearing and keeps the footer last and optional', async () => {
    const { ctx, emit, msg } = await host();
    const text = query('[mesid="1"] .mes_text');
    const menu = () => mouse(text.querySelector('p'), 'dblclick');
    expect(text.lastElementChild.classList.contains('st-wbi-footer')).toBe(true);
    expect(text.lastElementChild.textContent).toBe('✨ 工作台配图');
    field('footerTrigger').click();
    expect(query('.st-wbi-footer')).toBeNull();
    expect(query('.st-wbi-mes-btn')).toBeTruthy();
    field('footerTrigger').click();
    emit('MESSAGE_UPDATED', 1);
    expect(document.querySelectorAll('.st-wbi-footer')).toHaveLength(1);
    menu();
    choose('.st-wbi-bubble', '生成插图');
    expect(query('.st-wbi-bubble')).toBeNull();
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(3));
    expect(text.lastElementChild.textContent).toBe('✨ 重配本楼清空插图');
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    vi.stubGlobal('confirm', confirm);
    menu();
    expect(query('.st-wbi-bubble').textContent).toContain('重新配图');
    choose('.st-wbi-bubble', '清空本楼插图');
    expect(msg.extra[ns].swipes[0]).toHaveLength(2);
    menu();
    choose('.st-wbi-bubble', '清空本楼插图');
    await tick();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(msg.extra[ns]).toBeUndefined();
    expect(query('.st-wbi-image')).toBeNull();
    expect(text.lastElementChild.textContent).toBe('✨ 工作台配图');
});

it('starts from the footer, preserves the raw error and retries just that image', async () => {
    const { ctx, jobs } = await host({ fail: true });
    choose('.st-wbi-footer', '✨ 工作台配图');
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(2));
    expect(query('.st-wbi-footer .st-wbi-error').textContent).toBe('<error>\n原样');
    choose('.st-wbi-footer', '重试');
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(3));
    expect(jobs.map(job => job.mode)).toEqual(['plan_story', 'illust_draw', 'illust_draw', 'illust_draw']);
    expect(query('.st-wbi-footer .st-wbi-error')).toBeNull();
});

it('retries a failed footer clear without generating more images', async () => {
    const { ctx, jobs, msg } = await host();
    vi.stubGlobal('confirm', () => true);
    choose('.st-wbi-footer', '✨ 工作台配图');
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(3));
    ctx.saveChat.mockRejectedValueOnce(new Error('无法保存'));
    choose('.st-wbi-footer', '清空插图');
    await tick();
    expect(query('.st-wbi-footer .st-wbi-error').textContent).toBe('无法保存');
    expect(msg.extra[ns].swipes[0]).toHaveLength(2);
    choose('.st-wbi-footer', '重试');
    await tick();
    expect(msg.extra[ns]).toBeUndefined();
    expect(query('.st-wbi-slot')).toBeNull();
    expect(jobs).toHaveLength(3);
});

it.each([disable, clean])('removes overlays, delegated handlers, timers and active drags on %s', async stop => {
    const { ctx, events, emit } = await host();
    const fab = query('.st-wbi-fab'), p = query('.mes_text p');
    const backdrop = query('.st-wbi-modal-backdrop');
    const clear = vi.spyOn(globalThis, 'clearInterval');
    fab.click();
    click('角色管理');
    expect(backdrop.textContent).not.toContain('查工作台角色库');
    mouse(p, 'dblclick');
    expect(query('.st-wbi-bubble')).toBeTruthy();
    mouse(fab, 'pointerdown');
    stop();
    expect(clear).toHaveBeenCalled();
    expect(events.size).toBe(0);
    expect(query('[class*="st-wbi-"]')).toBeNull();
    mouse(window, 'pointermove', 200, 400);
    mouse(window, 'pointerup', 200, 400);
    window.dispatchEvent(new Event('resize'));
    expect(ctx.saveSettingsDebounced).not.toHaveBeenCalled();
    expect(mouse(p, 'dblclick')).toBe(true);
    expect(escape()).toBe(true);
    fab.click();
    expect(backdrop.hidden).toBe(false);
    emit('CHAT_CHANGED');
    expect(query('[class*="st-wbi-"]')).toBeNull();
});

const story = '<p>她回到了阔别已久的家乡。</p><div>晚霞照亮了青色的屋顶。</div>'
    + '<button>继续</button><a href="#">选项</a><span role="button">选项</span><details><summary>状态</summary></details>';
const frameCSS = 'style[data-st-wbi-style="1"]';
const mesText = () => query('[mesid="1"] .mes_text');
const fakeFrameTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
function storyFrame(content = story) {
    const wrapper = document.createElement('div');
    wrapper.className = 'TH-render';
    const iframe = document.createElement('iframe');
    iframe.id = 'TH-message--1--0';
    iframe.srcdoc = content;
    wrapper.append(iframe);
    mesText().replaceChildren(document.createElement('p'), wrapper);
    // jsdom 创建子文档，但不解析 srcdoc。
    const doc = iframe.contentDocument;
    doc.body.innerHTML = content;
    return { iframe, doc, load: () => iframe.dispatchEvent(new Event('load')) };
}

function savedIllustration(msg) {
    const anchor = '她回到了阔别已久的家乡。';
    msg.extra[ns] = { swipes: { 0: [{ scene: { anchor, excerpt: anchor, characters: [], ratio: '3:4' },
        path: 'user/images/旧图.png', caption: 'A blue bird.', negative: 'clouds' }] } };
}

it.each(['main', 'iframe'])('updates portrait sizing, alignment and folded media immediately in the %s', async surface => {
    const { msg, emit, ctx } = await host({ ready: false });
    savedIllustration(msg);
    const doc = surface === 'main' ? document : storyFrame().doc;
    const style = document.createElement('style');
    const extensionCSS = readFileSync('st-extension/st-workbench-illust/style.css', 'utf8');
    style.textContent = extensionCSS;
    document.body.append(style);
    emit('APP_READY');
    await tick();
    expect(ctx.extensionSettings[ns].maxHeight).toBe('520px');
    expect(field('maxHeight').value).toBe('520px');
    expect([...field('maxHeight').options].map(o => o.value)).toEqual(['420px', '520px', '640px', 'none']);
    if (doc !== document) expect(extensionCSS).toContain(doc.querySelector(frameCSS).textContent.trim());
    const check = (height, width, folded = false) => {
        const figure = doc.querySelector(folded ? 'details.st-wbi-figure' : '.st-wbi-figure-inline');
        const media = figure.querySelector('.st-wbi-media');
        const image = media.querySelector('.st-wbi-image');
        const limited = height !== 'none';
        expect(figure.style.width).toBe(limited && !folded ? 'fit-content' : width);
        expect(figure.style.maxWidth).toBe(limited && !folded ? width : '100%');
        expect(media.style.width).toBe(limited ? 'fit-content' : '100%');
        expect(image.style.width).toBe(limited ? 'auto' : '100%');
        expect(image.style.maxHeight).toBe(height);
        const computed = el => doc.defaultView.getComputedStyle(el);
        expect(computed(media).maxWidth).toBe('100%');
        expect(computed(image).maxWidth).toBe('100%');
        expect(computed(image).height).toBe('auto');
        const margin = ctx.extensionSettings[ns].align === 'left' ? '0px' : 'auto';
        expect(computed(figure).marginLeft).toBe(margin);
        expect(computed(media).marginLeft).toBe(margin);
    };
    check('520px', '100%');
    change(field('width'), '75%');
    for (const value of ['420px', '640px', 'none', '520px']) {
        change(field('maxHeight'), value);
        check(value, '75%');
    }
    change(field('align'), 'left');
    change(field('width'), '50%');
    check('520px', '50%');
    field('collapsed').click();
    check('520px', '50%', true);
    doc.querySelector('details.st-wbi-figure').open = true;
    await tick();
    change(field('maxHeight'), 'none');
    check('none', '50%', true);
    expect(doc.querySelector('details.st-wbi-figure').open).toBe(true);
    expect(ctx.saveChat).not.toHaveBeenCalled();
});

it.each(['main', 'iframe'])('shows the %s toolbar prompt in the parent and copies the original ComfyUI strings', async surface => {
    const { msg, ctx, draws, emit } = await host({ ready: false, settings: {
        drawPresets: [{ name: 'sky', comfy: { arch: 'mossSft' }, fixed: { pos: 'ink', neg: 'fog',
            posAt: surface === 'main' ? 'pre' : 'post' } }],
        characters: [{ id: 'a', name: '青鸟', global: true, loraName: 'bird', loraWeight: .7 },
            { id: 'b', name: '飞鱼', global: true, loraName: 'fish', loraWeight: 0 }],
    } });
    savedIllustration(msg);
    const scene = msg.extra[ns].swipes[0][0].scene;
    scene.characters = ['青鸟', '飞鱼'];
    const doc = surface === 'main' ? document : storyFrame().doc;
    const layout = { summary: { caption: 'A train.' }, items: [{ label: 'object', caption: 'Red car.' }] };
    const send = ctx.ConnectionManagerRequestService.sendRequest;
    send.mockResolvedValueOnce({ content: { caption: layout, negative: ['rain'] } });
    emit('APP_READY');
    await tick();
    const action = name => [...doc.querySelectorAll('.st-wbi-toolbar button')].find(b => b.textContent === name);
    action('AI 重写重画').click();
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledOnce());
    const { wf } = draws[0];
    const positive = wf[6].inputs.text, negative = wf[7].inputs.text;
    expect(positive).toBe(surface === 'main' ? 'ink, ' + JSON.stringify(layout) : JSON.stringify(layout) + ', ink');
    expect(negative).toContain('fog, rain, worst quality');
    expect(msg.extra[ns].swipes[0][0]).toMatchObject({ positive, negative, promptMode: 'moss_json' });
    expect(send.mock.calls[0][2]).toBe(6144);
    change(field('promptMode'), 'prose');
    action('换种重画').click();
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(2));
    expect(send).toHaveBeenCalledOnce();
    expect(draws[1].wf[6].inputs.text).toBe(positive);
    expect(msg.extra[ns].swipes[0][0].promptMode).toBe('moss_json');
    ctx.extensionSettings[ns].drawPresets[0].fixed.pos = 'changed later';
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const open = () => action('查看提示词').click();
    open();
    const sel = '.st-wbi-prompt-modal';
    const modal = query(sel);
    expect(modal.matches('[role="dialog"][aria-modal="true"][aria-label="插图提示词"]')).toBe(true);
    expect(modal.parentElement.parentElement).toBe(document.body);
    if (doc !== document) expect(doc.querySelector(sel)).toBeNull();
    for (const label of ['插图提示词', 'sky', '896 × 1152', 'MOSS 结构化 JSON', 'bird × 0.7', 'fish × 0', scene.anchor]) {
        expect(modal.textContent).toContain(label);
    }
    const [pos, neg] = modal.querySelectorAll('textarea');
    expect(pos.readOnly && neg.readOnly).toBe(true);
    expect(neg.value).toBe(negative);
    const pretty = positive.replace(JSON.stringify(layout), JSON.stringify(layout, null, 2));
    expect(pos.value).toBe(pretty);
    const copy = async label => {
        choose(sel, '复制' + label);
        await tick();
        expect(modal.querySelector('[role=status]').textContent).toBe('已复制' + label);
        return writeText.mock.calls.at(-1)[0];
    };
    expect(await copy('正向')).toBe(positive);
    choose(sel, '单行原样');
    expect(pos.value).toBe(positive);
    expect(await copy('正向')).toBe(positive);
    choose(sel, '格式化查看');
    expect(pos.value).toBe(pretty);
    expect(await copy('负向')).toBe(negative);
    const all = await copy('全部');
    expect(all).toContain('sky · 896 × 1152');
    expect(all).toContain('Positive:\n' + positive + '\n\nNegative:\n' + negative);
    doc.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Escape' }));
    expect(query(sel)).toBeNull();
    expect(doc.activeElement).toBe(action('查看提示词'));
    open();
    query('.st-wbi-prompt-backdrop').click();
    expect(query(sel)).toBeNull();
    open();
    choose(sel, '×');
    expect(query(sel)).toBeNull();
    open();
    emit('CHAT_CHANGED');
    expect(query('.st-wbi-prompt-backdrop')).toBeNull();
    open();
    disable();
    expect(query('.st-wbi-prompt-backdrop')).toBeNull();
});

it('recovers old prose prompts and falls back to selected text when clipboard access is denied', async () => {
    const { msg, emit } = await host({ ready: false, settings: {
        drawPresets: [{ name: 'sky', fixed: { pos: 'light', posAt: 'post' } }],
    } });
    savedIllustration(msg);
    msg.extra[ns].swipes[0][0].options = { preset: 'sky' };
    emit('APP_READY');
    await tick();
    click('查看提示词');
    const modal = query('.st-wbi-prompt-modal');
    expect(modal.textContent).toContain('自然语言');
    expect(modal.textContent).not.toMatch(/单行原样|格式化查看/);
    expect(modal.querySelector('textarea').value).toBe('A blue bird., light');
    const copy = vi.fn(() => {
        const el = document.activeElement;
        expect(el.value.slice(el.selectionStart, el.selectionEnd)).toBe('A blue bird., light');
        return true;
    });
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    const saved = document.execCommand;
    document.execCommand = copy;
    try {
        for (const origin of ['denied', 'unavailable']) {
            if (origin === 'unavailable') vi.stubGlobal('navigator', {});
            click('复制正向');
            await tick();
            expect(copy).toHaveBeenCalledWith('copy');
            expect(modal.querySelector('[role=status]').textContent).toBe('已复制正向');
            expect(query('body > textarea')).toBeNull();
        }
        expect(copy).toHaveBeenCalledTimes(2);
    } finally {
        if (saved) document.execCommand = saved;
        else delete document.execCommand;
    }
});

it('restores into an existing srcdoc, resizes on load/toggle, and delegates lightbox, seed and delete', async () => {
    const { msg, emit, jobs, ctx, draws } = await host({ ready: false });
    savedIllustration(msg);
    const { doc, iframe, load } = storyFrame();
    doc.head.innerHTML = '<base href="about:srcdoc">';
    const imageModal = vi.fn();
    doc.addEventListener('click', imageModal);
    const resized = vi.fn();
    iframe.contentWindow.addEventListener('resize', resized);
    emit('APP_READY');
    await tick();
    expect(resized).toHaveBeenCalledOnce();
    load();
    load();
    await tick();
    emit('MESSAGE_UPDATED', 1);
    await tick();
    expect(query('#chat .st-wbi-slot')).toBeNull();
    expect(doc.head.querySelectorAll(frameCSS)).toHaveLength(1);
    expect(doc.querySelectorAll('.st-wbi-slot')).toHaveLength(1);
    const image = doc.querySelector('p + .st-wbi-slot .st-wbi-image');
    expect(image.getAttribute('src')).toBe(location.origin + '/user/images/' + encodeURIComponent('旧图') + '.png');
    expect(image.loading).toBe('eager');
    expect(resized).toHaveBeenCalledOnce();
    resized.mockClear();
    image.dispatchEvent(new iframe.contentWindow.Event('load'));
    expect(resized).toHaveBeenCalledTimes(1);
    image.click();
    expect(query('.st-wbi-lightbox').hidden).toBe(false);
    expect(query('.st-wbi-full').src).toBe(image.src);
    doc.dispatchEvent(new iframe.contentWindow.KeyboardEvent('keydown', { key: 'Escape' }));
    expect(query('.st-wbi-lightbox').hidden).toBe(true);
    const more = doc.querySelector('.st-wbi-more');
    more.click();
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(imageModal).not.toHaveBeenCalled();
    doc.querySelector('p').click();
    expect(imageModal).toHaveBeenCalledOnce();
    expect(doc.querySelector('.st-wbi-figure-inline')).toBeTruthy();
    [...doc.querySelectorAll('.st-wbi-toolbar button')].find(b => b.textContent === '查看提示词').click();
    expect(query('.st-wbi-prompt-modal textarea').value).toBe('A blue bird.');
    escape();
    field('collapsed').click();
    expect(resized).toHaveBeenCalledTimes(2);
    resized.mockClear();
    const details = doc.querySelector('details.st-wbi-figure');
    expect(details.open).toBe(false);
    details.open = true;
    await tick();
    expect(resized).toHaveBeenCalledOnce();
    details.open = false;
    await tick();
    expect(resized).toHaveBeenCalledTimes(2);
    emit('MESSAGE_UPDATED', 1);
    expect(doc.querySelector('.st-wbi-figure').open).toBe(false);
    doc.querySelector('.st-wbi-figure').open = true;
    const action = label => [...doc.querySelectorAll('.st-wbi-action')].find(b => b.textContent === label).click();
    action('换种重画');
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(1));
    expect(jobs).toHaveLength(0);
    expect(draws[0].wf[7].inputs.text).toBe('clouds');
    expect(doc.querySelector('p + .st-wbi-slot img').src).toBe(location.origin + '/user/images/1.png');
    resized.mockClear();
    action('删除单张');
    await tick();
    expect(ctx.saveChat).toHaveBeenCalledTimes(2);
    expect(msg.extra[ns]).toBeUndefined();
    expect(doc.querySelector('.st-wbi-slot')).toBeNull();
    expect(resized).toHaveBeenCalledOnce();
});

it.each(['iframe', '.TH-render'])('preserves a running %s while writing and clearing swipe markers', async mode => {
    const { ctx, msg } = await host();
    const raw = msg.mes;
    msg.swipes = [raw, '保留'];
    const { iframe, doc } = storyFrame();
    const wrapper = iframe.parentElement;
    if (mode === 'iframe') wrapper.removeAttribute('class');
    else wrapper.innerHTML = story;
    const surface = mode === 'iframe' ? doc.body : wrapper;
    const paragraph = surface.querySelector('p');
    ctx.updateMessageBlock = vi.fn();
    ctx.messageFormatting = vi.fn();
    vi.stubGlobal('confirm', () => true);
    await tick();
    query('.st-wbi-mes-btn').click();
    await vi.waitFor(() => expect(surface.querySelectorAll('.st-wbi-image')).toHaveLength(2));
    expect(ids(msg)).toHaveLength(2);
    expect(msg.swipes).toEqual([msg.mes, '保留']);
    expect([...surface.querySelectorAll('.st-wbi-slot')].map(el => el.dataset.stWbiSlot)).toEqual(ids(msg));
    expect(ctx.updateMessageBlock).not.toHaveBeenCalled();
    delete ctx.updateMessageBlock;
    click('清空本楼插图');
    await tick();
    expect(ctx.messageFormatting).not.toHaveBeenCalled();
    expect(msg.mes).toBe(raw);
    expect(msg.swipes).toEqual([raw, '保留']);
    expect(surface.querySelector('.st-wbi-slot')).toBeNull();
    expect(surface.querySelector('p')).toBe(paragraph);
    expect(mesText().contains(wrapper)).toBe(true);
    if (mode === 'iframe') expect(mesText().querySelector('iframe')?.contentDocument).toBe(doc);
});

it('keeps newly drawn images, toolbar and focus when the helper announces an unchanged frame again', async () => {
    const { emit, msg } = await host();
    const { iframe, doc } = storyFrame();
    await tick();
    query('.st-wbi-mes-btn').click();
    await vi.waitFor(() => expect(doc.querySelectorAll('.st-wbi-image')).toHaveLength(2));
    const images = [...doc.querySelectorAll('.st-wbi-image')];
    const more = doc.querySelectorAll('.st-wbi-more')[1];
    more.focus();
    more.click();
    emit('message_iframe_render_ended', iframe.id);
    await tick();
    expect([...doc.querySelectorAll('.st-wbi-slot')].map(el => el.dataset.stWbiSlot)).toEqual(ids(msg));
    expect(images.every(img => img.isConnected)).toBe(true);
    expect(doc.activeElement).toBe(more);
    expect(doc.querySelectorAll('.st-wbi-more')[1].getAttribute('aria-expanded')).toBe('true');
    const end = doc.createElement('p');
    end.textContent = markerFor(ids(msg)[1]);
    doc.body.append(end);
    await tick();
    expect(doc.querySelectorAll('.st-wbi-slot')).toHaveLength(2);
    expect(doc.body.lastElementChild.dataset.stWbiSlot).toBe(ids(msg)[1]);
    expect(doc.body.lastElementChild.hasAttribute('data-st-wbi-marker')).toBe(true);
    expect(images[0].isConnected).toBe(true);
});

it.each(['DOMContentLoaded', 'aria-busy', 'message_iframe_render_ended'])(
    'waits for %s and mounts before iframe load or the first retry', async event => {
        const { msg, emit, events } = await host({ ready: false });
        savedIllustration(msg);
        const { doc, iframe } = storyFrame();
        await tick();
        fakeFrameTimers();
        const p = doc.querySelector('p');
        if (event === 'aria-busy') p.setAttribute('aria-busy', 'true');
        else Object.defineProperty(doc, 'readyState', { value: 'loading', writable: true });
        emit('APP_READY');
        await vi.advanceTimersByTimeAsync(0);
        expect(doc.querySelector(frameCSS + ',.st-wbi-slot')).toBeNull();
        expect(mesText().querySelector('.st-wbi-image')).toBeTruthy();
        if (event === 'aria-busy') p.removeAttribute('aria-busy');
        else {
            doc.readyState = 'interactive';
            if (event === 'DOMContentLoaded') doc.dispatchEvent(new iframe.contentWindow.Event(event));
            else {
                emit(event, 'other-TH-message--1--0');
                emit(event, 'TH-message--10--0');
                await vi.advanceTimersByTimeAsync(0);
                expect(doc.querySelector('.st-wbi-slot')).toBeNull();
                emit(event, iframe.id);
            }
        }
        await vi.advanceTimersByTimeAsync(0);
        expect(doc.querySelector('p + .st-wbi-slot img')).toBeTruthy();
        expect(mesText().querySelector('.st-wbi-slot')).toBeNull();
        disable();
        expect(events.has('message_iframe_render_ended')).toBe(false);
    });

it('rebinds DOMContentLoaded when a retry finds a different still-loading srcdoc', async () => {
    const { msg, emit } = await host({ ready: false });
    savedIllustration(msg);
    const { iframe, doc } = storyFrame('');
    const next = document.implementation.createHTMLDocument();
    next.body.innerHTML = story;
    await tick();
    fakeFrameTimers();
    for (const page of [doc, next]) Object.defineProperty(page, 'readyState', { value: 'loading', writable: true });
    emit('APP_READY');
    await vi.advanceTimersByTimeAsync(0);
    Object.defineProperty(iframe, 'contentDocument', { value: next });
    await vi.advanceTimersByTimeAsync(50);
    expect(next.querySelector('.st-wbi-slot')).toBeNull();
    next.readyState = 'interactive';
    doc.dispatchEvent(new Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(0);
    expect(next.querySelector('.st-wbi-slot')).toBeNull();
    next.dispatchEvent(new Event('DOMContentLoaded'));
    await vi.advanceTimersByTimeAsync(0);
    expect(next.querySelector('.st-wbi-image')).toBeTruthy();
    expect(vi.getTimerCount()).toBe(0);
});

it('bounds retries across an empty srcdoc document swap and cancels them on disposal', async () => {
    const { emit } = await host({ ready: false });
    const { iframe, doc } = storyFrame('');
    await tick();
    fakeFrameTimers();
    const read = vi.fn(() => doc);
    Object.defineProperty(iframe, 'contentDocument', { get: read });
    emit('APP_READY');
    await vi.advanceTimersByTimeAsync(0);
    read.mockReturnValue(document.implementation.createHTMLDocument());
    for (const delay of [50, 100, 200, 400, 800, 1200]) {
        read.mockClear();
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(read).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(read).toHaveBeenCalledOnce();
    }
    expect(vi.getTimerCount()).toBe(0);
    storyFrame('');
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    disable();
    expect(vi.getTimerCount()).toBe(0);
});

it('moves a saved slot from the outer fallback to a late frame, then handles replacement and reloading', async () => {
    const { msg, emit, jobs } = await host();
    savedIllustration(msg);
    mesText().innerHTML = '<p></p>';
    emit('CHAT_CHANGED');
    expect(mesText().querySelector('.st-wbi-slot')).toBeTruthy();
    const first = storyFrame('');
    await tick();
    expect(mesText().querySelector('.st-wbi-slot')).toBeTruthy();
    first.doc.body.innerHTML = story;
    first.load();
    await tick();
    expect(mesText().querySelector('.st-wbi-slot')).toBeNull();
    expect(first.doc.querySelector('p + .st-wbi-slot img')).toBeTruthy();
    const next = storyFrame();
    await tick();
    expect(first.doc.querySelector(frameCSS)).toBeNull();
    expect(next.doc.querySelector('p + .st-wbi-slot img')).toBeTruthy();
    next.doc.body.innerHTML = '<div>她回到了阔别已久的家乡。</div>';
    next.load();
    next.load();
    await tick();
    const slot = next.doc.querySelector('div + .st-wbi-slot');
    expect(slot).toBeTruthy();
    await tick();
    expect(next.doc.querySelector('.st-wbi-slot')).toBe(slot);
    expect(next.doc.querySelectorAll(frameCSS)).toHaveLength(1);
    next.iframe.src = 'about:blank';
    const reloaded = next.iframe.contentDocument;
    expect(reloaded).not.toBe(next.doc);
    reloaded.body.innerHTML = story;
    next.load();
    await tick();
    expect(next.doc.querySelector(frameCSS)).toBeNull();
    expect(reloaded.querySelectorAll(frameCSS)).toHaveLength(1);
    expect(reloaded.querySelector('p + .st-wbi-slot img')).toBeTruthy();
    mouse(reloaded.querySelector('p'), 'dblclick');
    expect(query('.st-wbi-bubble').textContent).toContain('重新配图');
    expect(jobs).toEqual([]);
});

it('keeps saved images outside unreadable frames and recovers after a readable load', async () => {
    const { msg, emit } = await host();
    savedIllustration(msg);
    emit('CHAT_CHANGED');
    const { iframe, doc, load } = storyFrame();
    Object.defineProperty(iframe, 'contentDocument', { configurable: true,
        get() { throw new DOMException('blocked', 'SecurityError'); } });
    await tick();
    expect(mesText().querySelector('.st-wbi-image')).toBeTruthy();
    expect(doc.querySelector(frameCSS)).toBeNull();
    delete iframe.contentDocument;
    load();
    await tick();
    expect(doc.querySelector('p + .st-wbi-slot img')).toBeTruthy();
    expect(mesText().querySelector('.st-wbi-image')).toBeNull();
    Object.defineProperty(iframe, 'contentDocument', { configurable: true, value: null });
    load();
    await tick();
    expect(mesText().querySelector('.st-wbi-image')).toBeTruthy();
    expect(doc.querySelector(frameCSS)).toBeNull();
    delete iframe.contentDocument;
});

it('translates iframe gestures, excludes controls and generates both images directly under their paragraphs', async () => {
    const { ctx, jobs } = await host();
    const { iframe, doc } = storyFrame();
    vi.spyOn(iframe, 'getBoundingClientRect').mockReturnValue({ left: 110, top: 130 });
    await tick();
    const p = doc.querySelector('p');
    for (const el of doc.querySelectorAll('button,a,[role="button"],summary')) expect(mouse(el, 'dblclick')).toBe(true);
    expect(query('.st-wbi-bubble')).toBeNull();
    const selection = iframe.contentWindow.getSelection();
    selection.selectAllChildren(p);
    expect(mouse(p, 'dblclick', 17, 23)).toBe(false);
    expect(selection.rangeCount).toBe(0);
    expect(doc.querySelector('.st-wbi-bubble')).toBeNull();
    const bubble = query('.st-wbi-bubble');
    expect([bubble.style.left, bubble.style.top]).toEqual(['135px', '161px']);
    choose('.st-wbi-bubble', '生成插图');
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(3));
    expect(jobs.map(j => j.mode)).toEqual(['plan_story', 'illust_draw', 'illust_draw']);
    expect(doc.querySelector('p + .st-wbi-slot img')).toBeTruthy();
    expect(doc.querySelector('div:not(.st-wbi-slot) + .st-wbi-slot img')).toBeTruthy();
    expect(doc.querySelectorAll('.st-wbi-slot')).toHaveLength(2);
    expect(mesText().querySelector('.st-wbi-slot')).toBeNull();
    expect(mouse(doc.querySelector('.st-wbi-image'), 'dblclick')).toBe(true);
    const tap = touchTap(p);
    tap(1000); tap(1100);
    expect(tap(1200)).toBe(false);
    const mobile = query('.st-wbi-bubble');
    expect([mobile.style.left, mobile.style.top]).toEqual(['158px', '258px']);
    expect(mobile.textContent).toContain('重新配图');
    escape();
    field('dblClickTrigger').click();
    expect(mouse(p, 'dblclick')).toBe(true);
    tap(1600); tap(1700); tap(1800);
    expect(query('.st-wbi-bubble')).toBeNull();
});

it('delegates retry and both AI redraw actions in a story frame without rerunning the plan', async () => {
    const { ctx, jobs } = await host({ fail: true });
    const { doc } = storyFrame();
    await tick();
    query('.st-wbi-mes-btn').click();
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(2));
    expect(doc.querySelector('p + .st-wbi-slot .st-wbi-error').textContent).toBe('<error>\n原样');
    vi.stubGlobal('prompt', () => '换成雨天');
    for (const [i, label] of ['重试', 'AI 重写重画', '改句重画'].entries()) {
        const actions = doc.querySelectorAll('p + .st-wbi-slot .st-wbi-action');
        [...actions].find(el => el.textContent === label).click();
        await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(i + 3));
        expect(jobs.at(-1).text).toContain('<target_passage>\n她回到了阔别已久的家乡。');
        expect(doc.querySelectorAll('.st-wbi-image')).toHaveLength(2);
    }
    expect(jobs.at(-1).text).toContain('<edit_note>\n换成雨天');
    expect(jobs.filter(job => job.mode === 'plan_story')).toHaveLength(1);
});

it('moves pending slots into a replacement mes_text and stops them from the frame menu', async () => {
    const { cancels } = await host({ holdDraw: true });
    query('.st-wbi-mes-btn').click();
    await tick();
    expect(document.querySelectorAll('.st-wbi-slot.is-loading')).toHaveLength(2);
    const text = document.createElement('div');
    text.className = 'mes_text';
    mesText().replaceWith(text);
    const { doc } = storyFrame();
    await tick();
    expect(doc.querySelectorAll('.st-wbi-slot.is-loading')).toHaveLength(2);
    expect(text.querySelector('.st-wbi-footer').textContent).toContain('1/2');
    mouse(doc.querySelector('p'), 'dblclick');
    choose('.st-wbi-bubble', '中断生成');
    await tick();
    expect(cancels).toHaveLength(1);
    expect(doc.querySelector('.st-wbi-slot')).toBeNull();
});

it.each([disable, clean])('removes child styles, slots, listeners and pending observer work on %s', async stop => {
    const { msg, emit } = await host();
    savedIllustration(msg);
    emit('CHAT_CHANGED');
    const { doc, load } = storyFrame();
    await tick();
    expect(doc.querySelector('p + .st-wbi-slot')).toBeTruthy();
    expect(doc.querySelector(frameCSS)).toBeTruthy();
    load();
    stop();
    expect(doc.querySelector('.st-wbi-slot')).toBeNull();
    expect(doc.querySelector(frameCSS)).toBeNull();
    load();
    expect(mouse(doc.querySelector('p'), 'dblclick')).toBe(true);
    const tap = touchTap(doc.querySelector('p'));
    tap(0); tap(100); tap(200);
    await tick();
    expect(query('.st-wbi-bubble')).toBeNull();
    expect(doc.querySelector(frameCSS)).toBeNull();
    const late = storyFrame();
    await tick();
    expect(late.doc.querySelector(frameCSS)).toBeNull();
    expect(query('[class*="st-wbi-"]')).toBeNull();
});

function change(el, value) {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
}

async function importJSON(label, payload) {
    const file = query('input[type=file][aria-label="' + label + '"]');
    Object.defineProperty(file, 'files', { value: [{ text: async () => JSON.stringify(payload) }] });
    file.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();
}

it('imports, disables and deletes a writing context, applies it to drawing only, and uses the preset canvas', async () => {
    const { ctx, msg, jobs, draws } = await host({ settings: {
        ratioMode: 'workbench', drawPresets: [{ name: 'sky', comfy: { sel: 'ckpt:base' }, params: { w: 704, h: 1216 } }],
    } });
    const s = ctx.extensionSettings[ns];
    expect(s).toMatchObject({ promptMode: 'auto', ctxPreset: '', ctxPresets: [],
        styleHint: 'anime illustration, cel-shaded, crisp linework, atmospheric lighting' });
    expect(field('styleHint').value).toBe(s.styleHint);
    expect([...field('promptMode').options].map(o => o.value)).toEqual(['auto', 'moss_json', 'prose']);
    expect(field('ctxPreset').selectedOptions[0].textContent).toBe('不使用');
    change(field('styleHint'), 'ink wash');
    await importJSON('导入工作台上下文预设 JSON', { 夜色: { mossJson: true, jailPrompt: 'intro', mossPrompt: 'local rules',
        entries: [{ role: 'system', content: 'blue light', triggerMode: 'trigger', triggerWords: '青鸟' }] } });
    const card = () => field('ctxPreset').closest('.st-wbi-card');
    expect(field('ctxPreset').value).toBe('夜色');
    expect(card().textContent).toContain('1 个条目 · MOSS JSON · 破甲词 · 自定义主规则');
    expect(ctx.saveSettingsDebounced).toHaveBeenCalled();
    query('.st-wbi-mes-btn').click();
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(3));
    expect(jobs[0].system).not.toMatch(/intro|blue light|local rules/);
    expect(jobs[0].text).not.toContain('ink wash');
    expect(jobs[1].system).toMatch(/^intro[\s\S]*blue light[\s\S]*local rules/);
    expect(jobs[1].text).toContain('<default_style>\nink wash');
    expect(jobs[1].text).toContain('<target_canvas>\n704 × 1216');
    expect(draws[0].wf[5].inputs).toMatchObject({ width: 704, height: 1216 });
    const record = msg.extra[ns].swipes[0][0];
    expect(record).toMatchObject({ promptMode: 'moss_json', options: { width: 704, height: 1216 } });
    expect(JSON.stringify(record)).not.toMatch(/blue light|local rules|intro/);
    change(field('ctxPreset'), '');
    expect(s.ctxPresets).toHaveLength(1);
    expect(card().textContent).not.toContain('破甲词');
    click('AI 重写重画');
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(4));
    expect(jobs.at(-1).system).toContain('画风句');
    expect(msg.extra[ns].swipes[0][0].promptMode).toBe('prose');
    change(field('ctxPreset'), '夜色');
    vi.stubGlobal('confirm', () => true);
    [...card().querySelectorAll('button')].find(b => b.textContent === '删除预设').click();
    expect(s.ctxPresets).toEqual([]);
    expect(s.ctxPreset).toBe('');
    expect(s.drawPresets).toHaveLength(1);
});

it('resolves auto from each character preset and honors an explicit writing mode across redraws', async () => {
    const { ctx, msg, emit } = await host({ ready: false, settings: {
        ctxPreset: 'prior', ctxPresets: [{ name: 'prior', history: [{ user: 'Example question', assistant: 'Example answer' }] }],
        drawPresets: [{ name: 'sky', comfy: { arch: 'mossSft' } },
            { name: 'clip', comfy: { clipType: 'moss_image', sel: 'ckpt:clip' } },
            { name: 'plain', comfy: { sel: 'ckpt:plain' } }],
        characters: [{ id: 'a', name: '青鸟', global: true, preset: 'clip' },
            { id: 'b', name: '飞鱼', global: true, preset: 'plain' }],
    } });
    const send = ctx.ConnectionManagerRequestService.sendRequest;
    const scenes = [...mesText().children].map((p, i) => ({ anchor: p.textContent, excerpt: p.textContent,
        characters: [i ? '飞鱼' : '青鸟'], ratio: '3:4' }));
    send.mockResolvedValueOnce({ content: { scenes } });
    emit('APP_READY');
    await tick();
    expect(field('ctxPreset').value).toBe('prior');
    query('.st-wbi-mes-btn').click();
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(3));
    const records = () => msg.extra[ns].swipes[0];
    expect(records().map(r => [r.options.preset, r.promptMode])).toEqual([['clip', 'moss_json'], ['plain', 'prose']]);
    expect(send.mock.calls.map(call => call[2])).toEqual([8192, 6144, 4096]);
    expect(send.mock.calls[1][1].slice(1, 3)).toEqual([{ role: 'user', content: 'Example question' },
        { role: 'assistant', content: 'Example answer' }]);
    for (const [index, mode] of ['prose', 'moss_json'].entries()) {
        change(field('promptMode'), mode);
        const tools = document.querySelectorAll('.st-wbi-toolbar')[index];
        [...tools.querySelectorAll('button')].find(b => b.textContent === 'AI 重写重画').click();
        await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(4 + index));
        expect(records()[index].promptMode).toBe(mode);
    }
});

it('imports and edits local presets, refreshes only proxy lists and follows renames in bindings', async () => {
    const { ctx } = await host({ settings: { url: 'http://127.0.0.1:8199', cardBindings: { 青山: { enabledCharIds: ['a'] } } } });
    const s = ctx.extensionSettings[ns];
    query('.st-wbi-fab').click();
    query('.st-wbi-tab').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(query('.st-wbi-presets').hidden).toBe(false);
    click('从 ComfyUI 读取列表');
    await tick();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['ping', 'ping', 'models', 'samplers', 'schedulers', 'vaes']
        .map(x => '/api/sd/comfy/' + x));
    for (const [, opts] of fetch.mock.calls) expect(JSON.parse(opts.body)).toEqual({ url: 'http://127.0.0.1:8188' });
    expect([...field('sel').list.options].map(o => o.value)).toEqual(['merge:moss_image_sft_detail', 'unet:a.sft', 'ckpt:b.sft']);
    await importJSON('导入生图预设 JSON', { wb_cfx: 1, preset: { name: 'sky', comfy: { sel: 'ckpt:base' } } });
    expect(s.preset).toBe('sky (2)');
    change(field('sel'), 'ckpt:other');
    change(field('steps'), '12');
    field('enabled').click();
    change(field('denoise'), '.4');
    click('添加 LoRA');
    change(query('.st-wbi-layer [data-st-wbi-field="name"]'), 'blue');
    query('.st-wbi-layer [type=checkbox]').click();
    expect(s.drawPresets[1]).toMatchObject({ params: { steps: 12 }, comfy: {
        sel: 'ckpt:other', pass2: { enabled: true, denoise: .4 }, loras: [{ name: 'blue', off: true }],
    } });
    click('移除');
    expect(s.drawPresets[1].comfy.loras).toEqual([]);
    change(field('workflow'), '{"nodes":[],"links":[]}');
    expect(field('workflow').getAttribute('aria-invalid')).toBe('true');
    expect(s.drawPresets[1].comfy.workflow).toBe('');
    change(field('workflow'), '');
    const [binding, character] = document.querySelectorAll('.st-wbi-roles select[data-st-wbi-field="preset"]');
    change(binding, s.preset);
    change(character, s.preset);
    vi.stubGlobal('prompt', vi.fn().mockReturnValueOnce('spring').mockReturnValueOnce('summer'));
    click('重命名');
    expect(s.cardBindings.青山.preset).toBe('spring');
    expect(s.characters[0].preset).toBe('spring');
    click('复制');
    expect(s.preset).toBe('summer');
    vi.stubGlobal('confirm', () => true);
    click('删除预设');
    expect(s.drawPresets.map(p => p.name)).toEqual(['sky', 'spring']);
});

it('expands second-pass settings and keeps the two sampling modes mutually exclusive', async () => {
    const { ctx } = await host();
    const { comfy } = ctx.extensionSettings[ns].drawPresets[0];
    const pass = field('enabled'), krea = field('krea2'), details = query('.st-wbi-pass');
    expect(details.hidden).toBe(true);
    krea.click();
    expect(krea.checked).toBe(true);
    pass.click();
    expect(details.hidden).toBe(false);
    expect(krea.checked).toBe(false);
    expect(comfy).toMatchObject({ pass2: { enabled: true }, krea2: false });
    krea.click();
    expect(pass.checked).toBe(false);
    expect(details.hidden).toBe(true);
    expect(comfy).toMatchObject({ pass2: { enabled: false }, krea2: true });
});

it('saves multiline Gemini service account JSON from the textarea and file picker', async () => {
    const { ctx } = await host({ settings: { aiMode: 'custom', aiPresets: [{ name: 'test', kind: 'gemini' }] } });
    const preset = ctx.extensionSettings[ns].aiPresets[0];
    expect(field('key').type).toBe('password');
    change(field('auth'), 'sa');
    const area = field('saJson');
    expect(area.tagName).toBe('TEXTAREA');
    expect(area.autocomplete).toBe('off');
    expect(area.getAttribute('spellcheck')).toBe('false');
    const pasted = JSON.stringify({ project_id: 'pasted' }, null, 2);
    ctx.saveSettingsDebounced.mockClear();
    change(area, pasted);
    expect(preset.saJson).toBe(pasted);
    expect(ctx.saveSettingsDebounced).toHaveBeenCalledTimes(1);

    const file = query('input[type=file][aria-label="服务账号 JSON 文件"]');
    expect(file.accept).toContain('.json');
    const open = vi.spyOn(file, 'click');
    click('读取 JSON 文件');
    expect(open).toHaveBeenCalledOnce();
    const imported = JSON.stringify({ project_id: 'imported' }, null, 2);
    const text = vi.fn().mockResolvedValueOnce(imported).mockRejectedValueOnce(new Error(imported));
    Object.defineProperty(file, 'files', { value: [{ text }] });
    change(file, '');
    await tick();
    expect(area.value).toBe(imported);
    expect(preset.saJson).toBe(imported);
    expect(ctx.saveSettingsDebounced).toHaveBeenCalledTimes(2);

    change(file, '');
    await tick();
    expect(area.closest('.st-wbi-card').querySelector('[role=alert]').textContent).toBe('***');
    expect(preset.saJson).toBe(imported);
    expect(ctx.saveSettingsDebounced).toHaveBeenCalledTimes(2);
    change(field('auth'), 'key');
    expect(field('key').type).toBe('password');
    expect(file.isConnected).toBe(false);
    change(field('auth'), 'sa');
    expect(field('saJson').value).toBe(imported);
});

it('switches to independent AI when profiles are unavailable and keeps credentials out of image records', async () => {
    const resumed = await host({ ready: false });
    delete resumed.ctx.ConnectionManagerRequestService;
    resumed.emit('APP_READY');
    await tick();
    click('刷新连接配置');
    expect(query('.st-wbi-presets').textContent).toContain('Connection Manager is not available');
    change(field('aiMode'), 'custom');
    const key = crypto.randomUUID();
    await importJSON('导入 AI 接口预设 JSON', { wb_ai: 1, preset: {
        name: 'independent', kind: 'openai', model: 'm', base: 'https://example.org', key,
    } });
    expect(field('key').type).toBe('password');
    const proxy = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, opts) => {
        if (url !== 'https://example.org/v1/chat/completions') return proxy(url, opts);
        const parsed = JSON.parse(opts.body);
        const content = parsed.messages.length === 1 ? 'OK' : JSON.stringify(parsed.messages[0].content.includes('<floor_text>')
            ? { scenes: [{ anchor: '屋顶。', excerpt: '晚霞。' }] } : { caption: 'A distant roof.', negative: ['snow'] });
        return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) };
    });
    click('测试 AI 连接');
    await tick();
    expect(query('.st-wbi-presets').textContent).toContain('已连接');
    query('.st-wbi-mes-btn').click();
    await vi.waitFor(() => expect(resumed.ctx.saveChat).toHaveBeenCalledTimes(2));
    expect(resumed.draws[0].wf[6].inputs.text).toBe('A distant roof.');
    expect(JSON.stringify(resumed.msg.extra)).not.toContain(key);
    expect(fetch.mock.calls.some(([url]) => /8199|\/api\/agent\//.test(url))).toBe(false);
});

it('restores old record options and redraws with no profile or AI request', async () => {
    const { ctx, msg, emit, draws } = await host({ ready: false, settings: {
        drawPresets: [{ name: 'sky', comfy: { arch: 'mossSft' } }, { name: 'saved', comfy: { sel: 'ckpt:saved' } }],
    } });
    savedIllustration(msg);
    const options = { preset: 'saved', width: 512, height: 640, char_lora: { name: 'old', w: 0 }, ai_preset: 'previous' };
    msg.extra[ns].swipes[0][0].options = options;
    delete ctx.ConnectionManagerRequestService;
    emit('APP_READY');
    await tick();
    click('换种重画');
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledOnce());
    expect(draws[0].wf[5].inputs).toMatchObject({ width: 512, height: 640 });
    expect(draws[0].wf[4].inputs.ckpt_name).toBe('saved');
    expect(draws[0].wf.charLora.inputs.strength_model).toBe(0);
    expect(msg.extra[ns].swipes[0][0].options).toEqual(options);
});

it('cancels planning and never starts a draw after an aborted AI request', async () => {
    const { ctx, draws, cancels } = await host({ hold: true });
    query('.st-wbi-mes-btn').click();
    click('中断');
    await tick();
    expect(cancels).toEqual(['profile']);
    expect(draws).toEqual([]);
    expect(ctx.saveChat).not.toHaveBeenCalled();
});

const ids = msg => [...msg.mes.matchAll(/\[wbi-img:([0-9a-zA-Z]{8})\]/g)].map(m => m[1]);
const markerFor = id => '[wbi-img:' + id + ']';

function holdNthDraw(n) {
    const generate = fetch.getMockImplementation();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    fetch.mockImplementation(async (url, opts) => {
        if (url === '/api/sd/comfy/generate' && --n === 0) {
            await Promise.race([gate, new Promise((_, reject) => opts.signal.addEventListener('abort',
                () => reject(opts.signal.reason), { once: true }))]);
        }
        return generate(url, opts);
    });
    return release;
}

it('registers the manifest interceptor before APP_READY and cleans only marked outgoing copies', async () => {
    const { msg, ctx } = await host({ ready: false });
    const { default: manifest } = await import('../../st-extension/st-workbench-illust/manifest.json');
    const intercept = globalThis[manifest.generate_interceptor];
    expect(manifest.generate_interceptor).toBe('stWorkbenchIllustInterceptor');
    msg.mes = '她回头。\n\n[wbi-img:Az23D567]\n他微笑。\n\n[wbi-img:12345678]\n\n';
    const before = structuredClone(ctx.chat);
    const outgoing = structuredClone(ctx.chat);
    Object.freeze(outgoing[0]);
    outgoing.push(null, { mes: 3 }, Object.freeze({ mes: 'a\n\n\n[wbi-img:short]' }));
    await intercept(outgoing, 8192, vi.fn(), 'normal');
    expect(outgoing[1].mes).toBe('她回头。\n他微笑。');
    const shallow = [...ctx.chat];
    intercept(shallow);
    expect(shallow[1].mes).toBe(outgoing[1].mes);
    expect(shallow[0]).toBe(ctx.chat[0]);
    intercept(ctx.chat);
    expect(ctx.chat).toEqual(before);
    disable();
    expect(globalThis.stWorkbenchIllustInterceptor).toBeUndefined();
    activate();
    expect(globalThis.stWorkbenchIllustInterceptor).toBeTypeOf('function');
    clean();
    expect(globalThis.stWorkbenchIllustInterceptor).toBeUndefined();
});

it('persists before formatting, stays at split markers while loading, redrawing and changing display', async () => {
    const { ctx, msg, jobs, emit } = await host();
    expect(field('insertInText').checked).toBe(true);
    expect(field('extractTag').placeholder).toBe('例如 now_plot, content（可填多个，留空自动识别）');
    const raw = msg.mes = '<content><p>她回到了<em>阔别已久</em>的家乡。</p><p>晚霞照亮了青色的屋顶。</p></content>';
    change(field('extractTag'), 'now_plot, content');
    msg.swipes = [raw, '保留'];
    emit('MESSAGE_UPDATED', 1);
    const saved = [];
    ctx.saveChat.mockImplementation(() => saved.push(msg.mes));
    ctx.updateMessageBlock = vi.fn((id, m) => {
        const [a, b] = ids(m);
        mesText().innerHTML = '<p>美化后的段落甲</p><p><span>[wbi-</span><span>img:' + a + ']</span></p>'
            + '<p>段落乙</p><div>前<span>' + markerFor(b) + '</span>后</div><p>选项</p>';
        emit('MESSAGE_UPDATED', id);
    });
    const release = holdNthDraw(1);
    query('.st-wbi-mes-btn').click();
    await tick();
    const [a, b] = ids(msg);
    expect(ids(msg)).toHaveLength(2);
    expect(msg.swipes).toEqual([msg.mes, '保留']);
    expect(msg.mes).toContain('</p>\n' + markerFor(a) + '\n<p>');
    expect(msg.mes).toContain('</p>\n' + markerFor(b) + '\n</content>');
    expect(saved[0]).toBe(msg.mes);
    expect(ctx.saveChat.mock.invocationCallOrder[0]).toBeLessThan(ctx.updateMessageBlock.mock.invocationCallOrder[0]);
    expect(ctx.updateMessageBlock).toHaveBeenCalledWith(1, msg, { rerenderMessage: true });
    const first = query('[data-st-wbi-slot="' + a + '"]');
    const second = query('[data-st-wbi-slot="' + b + '"]');
    expect(first.classList.contains('is-loading')).toBe(true);
    const stable = () => {
        expect(first.isConnected && second.isConnected).toBe(true);
        expect(first.previousElementSibling.textContent).toBe('美化后的段落甲');
        expect(first.nextElementSibling.textContent).toBe('段落乙');
        expect(second.previousSibling.textContent).toBe('前');
        expect(second.nextSibling.textContent).toBe('后');
        expect(mesText().textContent).not.toContain('[wbi-');
        expect(mesText().querySelectorAll('.st-wbi-slot')).toHaveLength(2);
    };
    stable();
    release();
    await vi.waitFor(() => expect(second.querySelector('img')).toBeTruthy());
    stable();
    expect(first.querySelector('details')).toBeNull();
    const media = first.querySelector('.st-wbi-figure-inline .st-wbi-media');
    expect(media.querySelectorAll('.st-wbi-toolbar button')).toHaveLength(5);
    const toggle = media.querySelector('.st-wbi-more');
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    for (const key of ['Enter', ' ']) {
        media.querySelector('img').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        expect(query('.st-wbi-lightbox').hidden).toBe(false);
        escape();
        expect(query('.st-wbi-lightbox').hidden).toBe(true);
    }
    click('换种重画');
    expect(first.classList.contains('is-loading')).toBe(true);
    await vi.waitFor(() => expect(first.querySelector('img')?.src).toContain('/3.png'));
    change(field('width'), '50%');
    change(field('align'), 'left');
    expect(first.querySelector('.st-wbi-figure-inline.is-left').style.maxWidth).toBe('50%');
    field('collapsed').click();
    expect(first.querySelector('details.st-wbi-figure summary').textContent).toBe('插图 1');
    expect(first.querySelector('details').open).toBe(false);
    stable();
    expect(msg.extra[ns].swipes[0].map(r => r.slotId)).toEqual([a, b]);
    expect(ctx.updateMessageBlock).toHaveBeenCalledTimes(1);
    const copy = structuredClone(ctx.chat);
    globalThis.stWorkbenchIllustInterceptor(copy);
    expect(copy[1].mes).toBe(raw);
    expect(ids(msg)).toEqual([a, b]);
    expect(jobs.every(job => !job.text.includes('[wbi-img:'))).toBe(true);
});

it('rolls back marker writes and single removal failures, replaces the full plan, and restores swipes verbatim', async () => {
    const { ctx, msg, jobs, draws, emit } = await host();
    vi.stubGlobal('confirm', () => true);
    const raw = msg.mes = '<now_plot>她回到了阔别已久的家乡。\r\n晚霞照亮了青色的屋顶。</now_plot>';
    msg.swipes = ['分支一', raw];
    msg.swipe_id = 1;
    emit('MESSAGE_SWIPED', 1);
    ctx.messageFormatting = vi.fn(text => '<div>' + text + '</div>');
    ctx.saveChat.mockRejectedValueOnce(new Error('保存拒绝'));
    query('.st-wbi-mes-btn').click();
    await tick();
    expect(draws).toHaveLength(0);
    expect(msg.mes).toBe(raw);
    expect(msg.extra).toEqual({ other: 1 });
    expect(msg.swipes).toEqual(['分支一', raw]);
    expect(ctx.messageFormatting).not.toHaveBeenCalled();
    click('重试');
    await vi.waitFor(() => expect(draws).toHaveLength(2));
    expect(ctx.messageFormatting).toHaveBeenCalledWith(msg.mes, msg.name, msg.is_system, msg.is_user, 1);
    const old = ids(msg);
    expect(old).toHaveLength(2);
    click('整楼重配');
    await vi.waitFor(() => expect(draws).toHaveLength(4));
    const fresh = ids(msg);
    expect(fresh).toHaveLength(2);
    expect(fresh.some(id => old.includes(id))).toBe(false);
    expect(jobs.every(job => !job.text.includes('wbi-img'))).toBe(true);
    const marked = msg.mes;
    ctx.saveChat.mockRejectedValueOnce(new Error('未删除'));
    click('删除单张');
    await tick();
    expect(msg.mes).toBe(marked);
    expect(msg.swipes[1]).toBe(marked);
    expect(msg.extra[ns].swipes[1]).toHaveLength(2);
    choose('.st-wbi-bar', '重试');
    await tick();
    expect(ids(msg)).toEqual([fresh[1]]);
    expect(msg.swipes).toEqual(['分支一', msg.mes]);
    msg.swipe_id = 0;
    msg.mes = msg.swipes[0];
    msg.extra = msg.swipe_info[0].extra;
    emit('MESSAGE_SWIPED', 1);
    expect(query('.st-wbi-slot')).toBeNull();
    msg.swipe_id = 1;
    msg.mes = msg.swipes[1];
    msg.extra = structuredClone(msg.swipe_info[1].extra);
    emit('MESSAGE_SWIPED', 1);
    expect(query('.st-wbi-slot').dataset.stWbiSlot).toBe(fresh[1]);
    click('清空本楼插图');
    await tick();
    expect(msg.mes).toBe(raw);
    expect(msg.swipes).toEqual(['分支一', raw]);
    expect(msg.swipe_info[1].extra[ns]).toBeUndefined();
    expect(query('.st-wbi-slot')).toBeNull();
});

it.each(['iframe', 'nested iframe', 'shadow', 'shadow in iframe'])(
    'replaces split markers in %s before any matching outer anchor, supports retry and cleans up', async mode => {
        const { ctx, msg, emit } = await host({ fail: true });
        const roots = [];
        ctx.updateMessageBlock = vi.fn(() => {
            let root = mesText();
            if (mode.includes('iframe')) {
                const { doc } = storyFrame('');
                roots.push(doc);
                root = doc.body;
                if (mode.startsWith('nested')) {
                    const frame = doc.createElement('iframe');
                    root.append(frame);
                    roots.push(frame.contentDocument);
                    root = frame.contentDocument.body;
                }
            }
            if (mode.includes('shadow')) {
                const hostEl = root.ownerDocument.createElement('div');
                root.append(hostEl);
                root = hostEl.attachShadow({ mode: 'open' });
                roots.push(root);
            }
            mesText().prepend(Object.assign(document.createElement('p'), { textContent: '她回到了阔别已久的家乡。' }));
            const [a, b] = ids(msg);
            root.innerHTML = '<p>不同的显示文本</p><div> <span>[wbi-img:</span><em>' + a + ']</em> </div>'
                + '<div id="flow">开头<span>[wbi-</span><span>img:' + b + ']</span>末尾</div><p>尾声</p>';
        });
        query('.st-wbi-mes-btn').click();
        await vi.waitFor(() => expect(roots.at(-1)?.querySelector('.st-wbi-slot .st-wbi-error')?.textContent).toBe('<error>\n原样'));
        const surface = roots.at(-1);
        const first = surface.querySelector('p + .st-wbi-slot');
        const second = surface.querySelector('#flow .st-wbi-slot');
        expect(first.dataset.stWbiSlot).toBe(ids(msg)[0]);
        expect(second.dataset.stWbiSlot).toBe(ids(msg)[1]);
        expect(mesText().querySelector('.st-wbi-slot')).toBeNull();
        expect(surface.querySelector('#flow').textContent).toMatch(/^开头.*末尾$/);
        expect(surface.textContent ?? surface.body.textContent).not.toContain('[wbi-');
        first.querySelector('button').click();
        await vi.waitFor(() => expect(first.querySelector('img')).toBeTruthy());
        emit('MESSAGE_UPDATED', 1);
        change(field('width'), '75%');
        expect(first.querySelector('.st-wbi-figure-inline').style.maxWidth).toBe('75%');
        expect(second.querySelector('.st-wbi-image')).toBeTruthy();
        expect(surface.querySelectorAll('.st-wbi-slot')).toHaveLength(2);
        for (const tree of roots) expect(tree.querySelectorAll(frameCSS)).toHaveLength(1);
        const img = first.querySelector('img');
        const win = img.ownerDocument.defaultView;
        const resize = vi.fn();
        win.addEventListener('resize', resize);
        img.dispatchEvent(new win.Event('load'));
        expect(resize).toHaveBeenCalledOnce();
        img.click();
        expect(query('.st-wbi-lightbox').hidden).toBe(false);
        escape();
        (mode.startsWith('shadow') ? clean : disable)();
        expect(globalThis.stWorkbenchIllustInterceptor).toBeUndefined();
        for (const tree of roots) expect(tree.querySelector(frameCSS + ',.st-wbi-slot')).toBeNull();
        surface.querySelector('p').append(img);
        img.dispatchEvent(new win.Event('load'));
        expect(resize).toHaveBeenCalledOnce();
        win.removeEventListener('resize', resize);
        await tick();
        expect(surface.querySelector(frameCSS)).toBeNull();
    });

it.each(['legacy', 'opt-out'])('splits a single pre-wrap text node at both sentence ends, %s', async mode => {
    const { msg, ctx, emit } = await host({ ready: false });
    const a = '她回到了阔别已久的家乡。', b = '晚霞照亮了青色的屋顶。';
    const raw = msg.mes = a + '她停下来。\n' + b + '\n还有最后一段。';
    mesText().innerHTML = '<div style="white-space:pre-wrap"></div>';
    const flow = mesText().firstChild;
    flow.textContent = raw;
    if (mode === 'legacy') {
        savedIllustration(msg);
        const records = msg.extra[ns].swipes[0];
        records.push({ ...records[0], scene: { anchor: '未命中', excerpt: '前句。' + b } });
    }
    emit('APP_READY');
    await tick();
    if (mode === 'opt-out') {
        field('insertInText').click();
        query('.st-wbi-mes-btn').click();
        await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(2));
    }
    for (let i = 0; i < 3; i++) emit('MESSAGE_UPDATED', 1);
    const slots = flow.querySelectorAll('.st-wbi-slot');
    expect(slots).toHaveLength(2);
    expect(slots[0].previousSibling.data).toBe(a);
    expect(slots[0].nextSibling.data).toBe('她停下来。\n' + b);
    expect(slots[1].nextSibling.data).toBe('\n还有最后一段。');
    expect(msg.mes).toBe(raw);
    expect(mesText().querySelectorAll('.st-wbi-image')).toHaveLength(2);
});

it('removes only unfinished markers when stopped after one upload, including the saved swipe', async () => {
    const { msg, ctx } = await host();
    const raw = msg.mes;
    msg.swipes = [raw];
    holdNthDraw(2);
    query('.st-wbi-mes-btn').click();
    await vi.waitFor(() => expect(query('.st-wbi-fab-badge').textContent).toBe('2/2'));
    const before = ids(msg);
    expect(before).toHaveLength(2);
    click('中断');
    await tick();
    expect(ids(msg)).toEqual([before[0]]);
    expect(msg.swipes[0]).toBe(msg.mes);
    expect(msg.extra[ns].swipes[0]).toHaveLength(1);
    expect(msg.extra[ns].pending).toBeUndefined();
    expect(ctx.saveChat).toHaveBeenCalledTimes(3);
    click('删除单张');
    await tick();
    expect(msg.mes).toBe(raw);
    expect(msg.swipes).toEqual([raw]);
});

it('keeps real edits, aborts the pending job and only removes its temporary markers', async () => {
    const { msg, emit, cancels } = await host({ holdDraw: true });
    const raw = msg.mes;
    msg.swipes = [raw];
    query('.st-wbi-mes-btn').click();
    await tick();
    expect(ids(msg)).toHaveLength(2);
    msg.mes = '新增文字\n' + msg.mes;
    emit('MESSAGE_UPDATED', 1);
    await tick();
    expect(cancels).toEqual(['generate']);
    expect(msg.mes).toBe('新增文字\n' + raw);
    expect(msg.swipes).toEqual([msg.mes]);
    expect(query('.st-wbi-slot')).toBeNull();
});

it('restores pending retry slots in order and keeps the failed marker after interrupting a retry', async () => {
    const { msg, ctx } = await host({ fail: true });
    const raw = msg.mes;
    msg.swipes = [raw];
    query('.st-wbi-mes-btn').click();
    await vi.waitFor(() => expect(query('.st-wbi-image')).toBeTruthy());
    const [a, b] = ids(msg);
    expect(msg.extra[ns].pending[0][0].slotId).toBe(a);
    expect(JSON.stringify(msg.extra)).not.toContain('<error>');
    disable();
    activate();
    await tick();
    const mounted = () => [...mesText().querySelectorAll('.st-wbi-slot')].map(el => el.dataset.stWbiSlot);
    expect(mounted()).toEqual([a, b]);
    holdNthDraw(1);
    choose('.st-wbi-slot', '重试');
    await tick();
    click('中断');
    await tick();
    expect(mounted()).toEqual([a, b]);
    expect(ids(msg)).toEqual([a, b]);
    choose('.st-wbi-slot', '重试');
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(3));
    expect(msg.extra[ns].pending).toBeUndefined();
    expect(msg.extra[ns].swipes[0].map(record => record.slotId)).toEqual([a, b]);
});

it('restores the previous marked batch when replanning is interrupted on another swipe', async () => {
    const { ctx, msg, emit } = await host();
    vi.stubGlobal('confirm', () => true);
    msg.swipes = [msg.mes, '别的正文'];
    query('.st-wbi-mes-btn').click();
    await vi.waitFor(() => expect(ctx.saveChat).toHaveBeenCalledTimes(3));
    const raw = msg.mes, records = structuredClone(msg.extra[ns]);
    holdNthDraw(1);
    click('整楼重配');
    await tick();
    expect(msg.mes).not.toBe(raw);
    msg.swipe_id = 1;
    msg.mes = msg.swipes[1];
    msg.extra = { untouched: 1 };
    emit('MESSAGE_SWIPED', 1);
    await tick();
    expect(msg.mes).toBe('别的正文');
    expect(msg.extra).toEqual({ untouched: 1 });
    expect(msg.swipes).toEqual([raw, '别的正文']);
    expect(msg.swipe_info[0].extra[ns]).toEqual(records);
    expect(ctx.saveChat).toHaveBeenCalledTimes(5);
});

it('falls back to formatting after a host redraw error and retries a failed cleanup save without drawing', async () => {
    const { ctx, msg, jobs } = await host({ holdDraw: true });
    const raw = msg.mes;
    msg.swipes = [raw];
    ctx.updateMessageBlock = vi.fn().mockRejectedValue(new Error('render'));
    ctx.messageFormatting = vi.fn(mes => '<p>' + mes + '</p>');
    query('.st-wbi-mes-btn').click();
    await tick();
    expect(ctx.messageFormatting).toHaveBeenCalledTimes(1);
    expect(mesText().querySelectorAll('[data-st-wbi-marker]')).toHaveLength(2);
    ctx.saveChat.mockRejectedValueOnce(new Error('cleanup failed'));
    click('中断');
    await tick();
    expect(msg.mes).toBe(raw);
    expect(msg.swipes).toEqual([raw]);
    expect(query('.st-wbi-slot')).toBeNull();
    expect(query('.st-wbi-bar .st-wbi-error').textContent).toBe('cleanup failed');
    choose('.st-wbi-bar', '重试');
    await tick();
    expect(jobs).toHaveLength(2);
    expect(ctx.saveChat).toHaveBeenCalledTimes(3);
    expect(query('.st-wbi-bar')).toBeNull();
});

it('keeps a successful first scene when switching away mid-batch and does not touch the new chat', async () => {
    const { ctx, msg, emit } = await host();
    msg.swipes = [msg.mes];
    holdNthDraw(2);
    query('.st-wbi-mes-btn').click();
    await vi.waitFor(() => expect(query('.st-wbi-fab-badge').textContent).toBe('2/2'));
    const other = { mes: '新会话', extra: {} };
    ctx.chatId = 'other';
    ctx.chat = [ctx.chat[0], other];
    emit('CHAT_CHANGED');
    await tick();
    expect(ctx.saveChat).toHaveBeenCalledTimes(2);
    expect(other).toEqual({ mes: '新会话', extra: {} });
    expect(ids(msg)).toEqual([msg.extra[ns].swipes[0][0].slotId]);
    expect(msg.extra[ns].pending).toBeUndefined();
    expect(msg.swipes[0]).toBe(msg.mes);
});
