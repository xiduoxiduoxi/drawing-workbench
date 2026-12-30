import { ping, readLists, drawAndUpload } from './comfy.js';
import { redact } from './ai.js';
import { illustrate, composeNegative, resolvePromptMode } from './illustration.js';
import { composePositive, resolveCanvas } from './workflow.js';
import { presetEditor } from './settings.js';
import { normalizeDraw, normalizeAI, normalizeCtx } from './presets.js';
import { extractStoryText, collectFloorContext, stripMarkers, insertMarkers, mountSlots } from './matcher.js';
import { getActiveCharacters, resolveSceneCharacters, importFromChatu8, buildSceneDrawOptions } from './characters.js';

const NS = 'st_workbench_illust';
const context = () => globalThis.SillyTavern.getContext();
const defaults = {
    comfyUrl: 'http://127.0.0.1:8188', preset: '', aiMode: 'st_profile', stProfileId: '', aiPreset: '',
    countMin: 3, countMax: 4, depth: 2, extractTag: 'now_plot', extraHint: '', ratioMode: 'ai',
    promptMode: 'auto', styleHint: 'anime illustration, cel-shaded, crisp linework, atmospheric lighting',
    ctxPresets: [], ctxPreset: '',
    align: 'center', width: '100%', maxHeight: '520px', collapsed: false, insertInText: true, auto: false,
    fabEnabled: true, fabSize: 46, fabOpacity: 0.92, fabPos: null,
    dblClickTrigger: true, footerTrigger: true,
};
const ratios = [['ai', 'AI 推荐'], ['workbench', '预设画幅'], ...['9:16', '3:4', '16:9', '4:3', '1:1'].map(x => [x, x])];
function errorText(error) {
    const presets = context().extensionSettings[NS]?.aiPresets || [];
    return presets.reduce((message, p) => redact(message, p), redact(error));
}
// 动态楼层和角色编辑器共用委托，卸载时一次移除，旧 DOM 不保留可执行事件。
const actions = new WeakMap();

function cardKey(c = context()) {
    return (c.groupId != null ? c.groups?.find(g => g.id == c.groupId)?.name : c.characters?.[c.characterId]?.name)
        || c.name2 || '';
}

function node(tag, cls, text, doc = document) {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
}

function button(text, run, cls = 'st-wbi-action menu_button', doc = document) {
    const el = node('button', cls, text, doc);
    el.type = 'button';
    actions.set(el, run);
    return el;
}

function inViewport(left, top, width, height) {
    const fit = (value, max) => Math.max(0, Math.min(Math.round(value), max - 6));
    return { left: fit(left, window.innerWidth - width), top: fit(top, window.innerHeight - height) };
}

function floatingButton(s, signal, toggle) {
    const fab = node('button', 'st-wbi-fab');
    fab.type = 'button';
    fab.title = '工作台插图';
    fab.setAttribute('aria-label', fab.title);
    fab.setAttribute('aria-haspopup', 'dialog');
    fab.setAttribute('aria-expanded', 'false');
    const dot = node('span', 'st-wbi-fab-dot st-wbi-status');
    const badge = node('span', 'st-wbi-fab-badge');
    fab.append(node('i', 'fa-solid fa-wand-magic-sparkles'), dot, badge);
    document.body.append(fab);
    let drag, moved = false;

    function place(pos) {
        const point = inViewport(pos.left, pos.top, s.fabSize, s.fabSize);
        fab.style.left = point.left + 'px';
        fab.style.top = point.top + 'px';
        return point;
    }

    function sync() {
        fab.hidden = !s.fabEnabled;
        fab.style.width = fab.style.height = s.fabSize + 'px';
        fab.style.fontSize = Math.round(s.fabSize * .41) + 'px';
        fab.style.opacity = String(s.fabOpacity);
        if (s.fabPos) s.fabPos = place(s.fabPos);
        else fab.style.left = fab.style.top = '';
    }

    fab.addEventListener('pointerdown', e => {
        if (drag || e.button !== 0 || e.isPrimary === false) return;
        const { left, top } = fab.getBoundingClientRect();
        moved = false;
        drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left, top };
        fab.setPointerCapture?.(e.pointerId);
    }, { signal });
    function move(e) {
        if (!drag || e.pointerId !== drag.id) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!moved && Math.hypot(dx, dy) <= 5) return;
        moved = true;
        drag.pos = place({ left: drag.left + dx, top: drag.top + dy });
    }
    window.addEventListener('pointermove', move, { signal });
    window.addEventListener('pointerup', e => {
        if (!drag || e.pointerId !== drag.id) return;
        move(e);
        if (moved) {
            s.fabPos = drag.pos;
            context().saveSettingsDebounced();
        }
        drag = null;
        if (e.pointerType === 'touch') {
            if (!moved) toggle();
            moved = false;
        }
    }, { signal });
    // 触屏拖动后浏览器可能不再合成 click。统一在 pointerup 处理轻触，避免随后重复点击。
    fab.addEventListener('touchend', e => e.preventDefault(), { signal, passive: false });
    function cancel() {
        if (drag) { drag = null; moved = false; sync(); }
    }
    fab.addEventListener('lostpointercapture', cancel, { signal });
    window.addEventListener('pointercancel', cancel, { signal });
    window.addEventListener('resize', () => {
        cancel();
        const old = s.fabPos;
        sync();
        if (old && (old.left !== s.fabPos.left || old.top !== s.fabPos.top)) context().saveSettingsDebounced();
    }, { signal });
    fab.addEventListener('click', () => {
        if (!moved) toggle();
        moved = false;
    }, { signal });
    signal.addEventListener('abort', () => { drag = null; fab.remove(); }, { once: true });
    sync();
    return {
        fab, dot, sync,
        progress(f) {
            fab.classList.toggle('is-running', !!f);
            badge.textContent = f ? f.counter || '…' : '';
            fab.title = f ? f.progress : '工作台插图';
        },
    };
}

function trapTab(e) {
    if (e.key !== 'Tab') return;
    const inputs = [...e.currentTarget.querySelectorAll('button,input,textarea,select,summary')]
        .filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
    if (e.target === (e.shiftKey ? inputs[0] : inputs.at(-1))) {
        e.preventDefault();
        (e.shiftKey ? inputs.at(-1) : inputs[0])?.focus();
    }
}

async function copyText(text) {
    if (navigator.clipboard?.writeText) {
        try { await navigator.clipboard.writeText(text); return; }
        catch { /* Some HTTP origins expose the API but deny access. */ }
    }
    const previous = document.activeElement;
    const field = node('textarea');
    field.value = text;
    field.readOnly = true;
    field.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.append(field);
    try {
        field.focus({ preventScroll: true });
        field.select();
        if (!document.execCommand?.('copy')) throw new Error('复制失败');
    } finally {
        field.remove();
        previous?.focus({ preventScroll: true });
    }
}

// Format only the layout. Keep fixed words on either side, and always copy the raw prompt.
function formattedPositive(raw, caption) {
    const layout = caption?.trim().startsWith('{') && raw.includes(caption) ? caption : raw;
    try {
        const doc = JSON.parse(layout);
        if (doc?.summary && Array.isArray(doc.items)) return raw.replace(layout, () => JSON.stringify(doc, null, 2));
    } catch { /* Prose or an older saved caption. */ }
    return '';
}

function promptDialog(slot, presets, trigger, close) {
    const { record, scene } = slot;
    const { preset, width, height, char_lora, add_loras } = record.options || {};
    const fixed = presets.find(p => p.name === preset)?.fixed;
    const positive = record.positive ?? composePositive(record.caption ?? '', fixed);
    const negative = record.negative || '';
    const pretty = formattedPositive(positive, record.caption);
    const moss = record.promptMode ? record.promptMode === 'moss_json' : !!pretty;
    const info = [
        preset, width && height && width + ' × ' + height, moss ? 'MOSS 结构化 JSON' : '自然语言',
        ...[char_lora, ...(add_loras || [])].filter(l => l?.name).map(l => 'LoRA ' + l.name + ' × ' + (l.w ?? 1)),
        scene?.anchor,
    ].filter(Boolean);

    const backdrop = node('div', 'st-wbi-prompt-backdrop');
    const modal = node('div', 'st-wbi-prompt-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', '插图提示词');
    const header = node('div', 'st-wbi-header');
    const exit = button('×', close, 'st-wbi-action st-wbi-close');
    exit.setAttribute('aria-label', '关闭插图提示词');
    header.append(node('strong', '', '插图提示词'), exit);
    const meta = node('div', 'st-wbi-prompt-meta');
    meta.append(...info.map(item => node('span', '', item)));
    const body = node('div', 'st-wbi-prompt-body');
    body.append(meta);
    function section(label, text, rows) {
        const heading = node('div', 'st-wbi-row');
        heading.append(node('b', '', label));
        const area = node('textarea', 'text_pole');
        area.readOnly = true;
        area.spellcheck = false;
        area.setAttribute('aria-label', label);
        area.rows = rows;
        area.value = text;
        body.append(heading, area);
        return { heading, area };
    }
    const { heading, area } = section('正向提示词', pretty || positive, 14);
    if (pretty) {
        let formatted = true;
        const toggle = button('单行原样', () => {
            formatted = !formatted;
            area.value = formatted ? pretty : positive;
            area.scrollTop = 0;
            toggle.textContent = formatted ? '单行原样' : '格式化查看';
        });
        heading.append(toggle);
    }
    section('负向提示词', negative, 4);
    const footer = node('div', 'st-wbi-row st-wbi-prompt-actions');
    const status = node('span');
    status.setAttribute('role', 'status');
    let timer;
    const copy = (label, text) => button('复制' + label, async () => {
        try {
            await copyText(text);
            status.textContent = '已复制' + label;
        } catch (e) { status.textContent = errorText(e); }
        if (!status.isConnected) return;
        clearTimeout(timer);
        timer = setTimeout(() => { status.textContent = ''; }, 1800);
    });
    footer.append(copy('正向', positive), copy('负向', negative),
        copy('全部', info.join(' · ') + '\n\nPositive:\n' + positive + '\n\nNegative:\n' + negative), status);
    modal.append(header, body, footer);
    backdrop.append(modal);
    backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });
    backdrop.addEventListener('keydown', trapTab);
    document.body.append(backdrop);
    exit.focus({ preventScroll: true });
    return () => {
        clearTimeout(timer);
        backdrop.remove();
        if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
}

function settingsPanel(s, signal, refresh, latest, closeBubble) {
    const panel = node('div', 'st-wbi-panel inline-drawer');
    panel.id = NS;
    panel.innerHTML = `
        <div class="inline-drawer-toggle inline-drawer-header">
            <b><span class="st-wbi-status"></span> 工作台插图</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content"><div class="st-wbi-entry"></div></div>`;
    const entry = panel.querySelector('.st-wbi-entry');
    const backdrop = node('div', 'st-wbi-modal-backdrop');
    backdrop.hidden = true;
    backdrop.innerHTML = `
        <div class="st-wbi-modal" role="dialog" aria-modal="true" aria-label="工作台插图">
            <header class="st-wbi-header">
                <strong>工作台插图</strong>
                <span class="st-wbi-connection" role="status"><span class="st-wbi-status"></span>
                    <span class="st-wbi-status-text">ComfyUI 离线</span></span>
            </header>
            <div class="st-wbi-body">
                <nav class="st-wbi-tabs" role="tablist" aria-label="工作台插图"></nav>
                <section class="st-wbi-config st-wbi-pane" role="tabpanel"></section>
                <section class="st-wbi-presets st-wbi-pane" role="tabpanel" hidden></section>
                <section class="st-wbi-roles st-wbi-pane" role="tabpanel" hidden></section>
            </div>
        </div>`;
    const header = backdrop.querySelector('.st-wbi-header');
    const tabs = backdrop.querySelector('.st-wbi-tabs');
    const config = backdrop.querySelector('.st-wbi-config');
    const roles = backdrop.querySelector('.st-wbi-roles');
    const presetsPane = backdrop.querySelector('.st-wbi-presets');
    const persist = () => context().saveSettingsDebounced();
    let selection, probe, returnFocus;
    const floating = floatingButton(s, signal, () => show(backdrop.hidden));
    const dots = [floating.dot, panel.querySelector('.st-wbi-status'), header.querySelector('.st-wbi-status')];
    const statusText = header.querySelector('.st-wbi-status-text');

    function status(online) {
        statusText.textContent = online ? 'ComfyUI 在线' : 'ComfyUI 离线';
        for (const dot of dots) {
            dot.classList.toggle('is-online', !!online);
            dot.title = statusText.textContent;
        }
    }
    function show(open) {
        if (open === !backdrop.hidden) return;
        closeBubble();
        backdrop.hidden = !open;
        floating.fab.setAttribute('aria-expanded', String(open));
        if (open) {
            returnFocus = document.activeElement;
            tabs.querySelector('[aria-selected="true"]').focus();
        } else {
            returnFocus?.focus({ preventScroll: true });
        }
    }
    const closeButton = button('×', () => show(false), 'st-wbi-action st-wbi-close');
    closeButton.setAttribute('aria-label', '关闭');
    const primary = 'st-wbi-action st-wbi-primary';
    const shortcuts = node('div', 'st-wbi-shortcuts st-wbi-row');
    shortcuts.append(button('刷新连接', () => check(false, true)), button('给最新楼配图', () => {
        if (latest()) show(false);
    }, primary));
    header.append(shortcuts, closeButton);
    entry.append(button('打开工作台插图窗口', () => show(true), primary));
    backdrop.addEventListener('click', e => { if (e.target === backdrop) show(false); }, { signal });
    backdrop.addEventListener('keydown', trapTab, { signal });
    const panes = [config, presetsPane, roles];
    function selectTab(index) {
        panes.forEach((pane, i) => {
            pane.hidden = i !== index;
            const tab = tabs.children[i];
            tab.setAttribute('aria-selected', String(i === index));
            tab.tabIndex = i === index ? 0 : -1;
        });
    }
    ['配图设置', '预设与接口', '角色管理'].forEach((name, i) => {
        const tab = button(name, () => selectTab(i), 'st-wbi-action st-wbi-tab');
        tab.prepend(node('i', 'fa-solid ' + ['fa-sliders', 'fa-plug', 'fa-users'][i]));
        tab.setAttribute('role', 'tab');
        tab.id = NS + '_tab_' + i;
        panes[i].id = NS + '_pane_' + i;
        panes[i].setAttribute('aria-labelledby', tab.id);
        tab.setAttribute('aria-controls', panes[i].id);
        tabs.append(tab);
    });
    tabs.addEventListener('keydown', e => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        const delta = ['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 1;
        const other = (panes.findIndex(p => !p.hidden) + delta + panes.length) % panes.length;
        selectTab(other);
        tabs.children[other].focus();
    }, { signal });
    selectTab(0);

    function group(parent, title) {
        const card = node('div', 'st-wbi-card');
        card.append(node('b', 'st-wbi-heading', title));
        parent.append(card);
        return card;
    }

    function fill(el, pairs, value) {
        el.replaceChildren(...pairs.map(([id, label]) => new Option(label, id)));
        if (value && !pairs.some(([id]) => id === value)) el.add(new Option(value, value));
        el.value = value;
    }

    function field(parent, title, obj, key, type = 'text', options, changed) {
        const label = node('label', 'st-wbi-field');
        const el = node(type === 'select' || type === 'textarea' ? type : 'input', 'st-wbi-input');
        if (el.tagName === 'INPUT') el.type = type;
        el.dataset.stWbiField = key;
        el.setAttribute('aria-label', title);
        const slider = type === 'range';
        if (type === 'checkbox') {
            label.classList.add('st-wbi-check');
            el.checked = !!obj[key];
        }
        else {
            if (!slider) el.classList.add('text_pole');
            if (slider || type === 'number') [el.min, el.max, el.step] = options;
            if (type === 'select') fill(el, options, obj[key] ?? '');
            else el.value = obj[key] ?? '';
            if (typeof options === 'number') el.maxLength = options;
        }
        const output = slider ? node('output', 'st-wbi-value') : null;
        const updateValue = () => {
            output.value = key === 'fabSize' ? el.value + ' px' : Math.round(+el.value * 100) + '%';
        };
        actions.set(el, () => {
            if (type === 'checkbox') obj[key] = el.checked;
            else if (type === 'number' && key === 'c' && el.value === '') delete obj[key];
            else if (type === 'number' || slider) {
                const num = Math.min(+el.max, Math.max(+el.min, Number(el.value)));
                obj[key] = +el.step === 1 ? Math.round(num) : num;
                el.value = obj[key];
                if (slider) updateValue();
            } else obj[key] = el.value.trim();
            changed?.();
            persist();
        });
        label.append(node('span', '', title), el);
        if (slider) {
            label.classList.add('st-wbi-slider');
            label.append(output);
            updateValue();
        }
        if (type === 'textarea' || key === 'comfyUrl' || key === 'extractTag' || key === 'promptMode') label.classList.add('st-wbi-wide');
        parent.append(label);
        return el;
    }

    const presets = () => [['', '跟随上级设置'], ...s.drawPresets.map(p => [p.name, p.name])];
    const trigger = group(config, '触发与拆段');
    const display = group(config, '画面与悬浮球');
    const error = node('div', 'st-wbi-error');
    error.setAttribute('role', 'alert');
    trigger.append(error);
    const editor = presetEditor(s, context, presetsPane, signal, { node, button, field, group, persist, actions, check, renderRoles });
    field(trigger, '双击正文弹出菜单', s, 'dblClickTrigger', 'checkbox', null, closeBubble);
    field(trigger, '楼层底部快捷按钮', s, 'footerTrigger', 'checkbox', null, refresh);
    field(trigger, 'AI 回复完自动配图', s, 'auto', 'checkbox');
    const min = field(trigger, '每楼最少张数', s, 'countMin', 'number', [1, 10, 1], () => {
        if (s.countMax < s.countMin) max.value = s.countMax = s.countMin;
    });
    const max = field(trigger, '每楼最多张数', s, 'countMax', 'number', [1, 10, 1], () => {
        if (s.countMin > s.countMax) min.value = s.countMin = s.countMax;
    });
    field(trigger, '前文楼层数', s, 'depth', 'number', [0, 5, 1]);
    field(trigger, '写入消息正文（同智绘姬定位）', s, 'insertInText', 'checkbox');
    field(trigger, '正文提取标签', s, 'extractTag').placeholder = '例如 now_plot, content（可填多个，留空自动识别）';
    field(trigger, '写词模式', s, 'promptMode', 'select', [
        ['auto', '自动（MOSS 走结构化 JSON）'], ['moss_json', 'MOSS 结构化 JSON'], ['prose', '自然语言散文'],
    ]);
    const style = field(trigger, '默认画风 / 媒介', s, 'styleHint');
    style.placeholder = '例如 anime illustration, cel-shaded（留空则完全交给模型与上下文预设）';
    style.parentElement.classList.add('st-wbi-wide');
    field(trigger, '补充要求', s, 'extraHint', 'textarea', 4000);
    field(display, '画幅模式', s, 'ratioMode', 'select', ratios);
    field(display, '图片对齐', s, 'align', 'select', [['center', '居中'], ['left', '靠左']], refresh);
    field(display, '显示宽度', s, 'width', 'select', ['100%', '75%', '50%'].map(v => [v, v]), refresh);
    field(display, '图片最大高度', s, 'maxHeight', 'select', [
        ['420px', '420 px（紧凑）'], ['520px', '520 px（推荐）'], ['640px', '640 px（较大）'], ['none', '不限高度'],
    ], refresh);
    field(display, '默认折叠', s, 'collapsed', 'checkbox', null, refresh);
    function syncFab() {
        floating.sync();
        for (const input of fabSwitches) input.checked = s.fabEnabled;
    }
    const fabSwitches = [entry, display].map(parent =>
        field(parent, '显示悬浮球', s, 'fabEnabled', 'checkbox', null, syncFab));
    for (const parent of [entry, display]) parent.append(button('重置悬浮球位置', () => {
        s.fabPos = null;
        syncFab();
        persist();
    }));
    const sliders = node('div', 'st-wbi-sliders st-wbi-wide');
    display.append(sliders);
    field(sliders, '悬浮球大小', s, 'fabSize', 'range', [34, 72, 1], syncFab);
    field(sliders, '悬浮球不透明度', s, 'fabOpacity', 'range', [0.3, 1, 0.01], syncFab);

    async function check(lists = false, manual = false) {
        if (!manual && probe) return;
        probe?.abort();
        probe = new AbortController();
        const request = AbortSignal.any([signal, probe.signal]);
        const url = s.comfyUrl;
        let online = false;
        try {
            await ping(context(), url, request);
            request.throwIfAborted();
            online = true;
            status(true);
            error.textContent = '';
            if (manual || editor.connectionError.dataset.ping) {
                editor.connectionError.textContent = '';
                delete editor.connectionError.dataset.ping;
            }
            if (lists) {
                const values = await readLists(context(), url, request);
                request.throwIfAborted();
                editor.setLists(values);
            }
        } catch (e) {
            if (request.aborted) return;
            if (!online) {
                status(false);
                error.textContent = errorText(e);
                editor.connectionError.dataset.ping = '1';
            }
            editor.connectionError.textContent = errorText(e);
        } finally {
            if (!request.aborted) probe = null;
        }
    }

    function renderRoles(summary = '') {
        const card = cardKey();
        const binding = Object.hasOwn(s.cardBindings, card) ? s.cardBindings[card] : {};
        binding.enabledCharIds ??= [];
        const bind = () => { s.cardBindings = { ...s.cardBindings, [card]: binding }; };
        roles.replaceChildren();
        const cardGroup = group(roles, '当前角色卡 · ' + card);
        const tools = node('div', 'st-wbi-row st-wbi-wide');
        tools.append(button('从智绘姬导入', () => {
            const { settingsPatch, importedCount, updatedCount, boundCards } =
                importFromChatu8(context().extensionSettings['st-chatu8'], s);
            Object.assign(s, settingsPatch);
            renderRoles(`导入 ${importedCount} / 更新 ${updatedCount} / 绑定 ${boundCards} 卡`);
            persist();
        }), button('新建角色', () => {
            selection = crypto.randomUUID();
            s.characters.push({ id: selection, name: '', aliases: '', traits: '', outfit: '',
                global: false, preset: '', loraName: '', loraWeight: 1 });
            renderRoles();
            roles.querySelector('[data-st-wbi-field="name"]').focus();
            persist();
        }, primary));
        if (summary) tools.append(node('span', 'st-wbi-import-summary', summary));
        cardGroup.append(tools);
        if (card) {
            field(cardGroup, '本卡生图预设', binding, 'preset', 'select', presets(), bind);
            field(cardGroup, '本卡画幅', binding, 'ratioMode', 'select', [['', '跟随上级设置'], ...ratios], bind);
        }
        if (!s.characters.length) return;
        const list = group(roles, '本卡启用角色');
        const chips = node('div', 'st-wbi-chips st-wbi-wide');
        list.append(chips);
        const c = s.characters.find(c => c.id === selection) || s.characters[0];
        for (const item of s.characters) {
            const chip = node('span', 'st-wbi-chip');
            const check = node('input', 'st-wbi-enable');
            check.type = 'checkbox';
            check.checked = item.global || binding.enabledCharIds.includes(item.id);
            check.disabled = !card || item.global;
            check.setAttribute('aria-label', '本卡启用 ' + item.name);
            actions.set(check, () => {
                binding.enabledCharIds = binding.enabledCharIds.filter(id => id !== item.id);
                if (check.checked) binding.enabledCharIds.push(item.id);
                bind();
                persist();
            });
            const edit = button(item.name || '未命名', () => { selection = item.id; renderRoles(); });
            edit.setAttribute('aria-pressed', String(item === c));
            chip.append(check, edit);
            if (item.global) chip.append(node('small', 'st-wbi-global', '全局'));
            chips.append(chip);
        }
        const editor = group(roles, '角色编辑');
        editor.classList.add('st-wbi-editor');
        field(editor, '角色名', c, 'name', 'text', 128, () => {
            chips.children[s.characters.indexOf(c)].querySelector('button').textContent = c.name || '未命名';
        });
        field(editor, '别名（| 分隔）', c, 'aliases', 'text', 512);
        field(editor, '外观锚点', c, 'traits', 'textarea', 2000);
        field(editor, '常驻服装', c, 'outfit', 'textarea', 1000);
        field(editor, '全局通用', c, 'global', 'checkbox', null, renderRoles);
        const overrides = node('details', 'st-wbi-overrides');
        overrides.append(node('summary', '', '可选覆盖（专属生图预设 / 专属角色 LoRA + 权重）'));
        field(overrides, '专属生图预设', c, 'preset', 'select', presets());
        field(overrides, '角色 LoRA', c, 'loraName', 'text', 512);
        field(overrides, 'LoRA 权重', c, 'loraWeight', 'number', [-3, 3, 0.05]);
        editor.append(overrides, button('删除角色', () => {
            s.characters = s.characters.filter(row => row !== c);
            for (const b of Object.values(s.cardBindings)) b.enabledCharIds = (b.enabledCharIds || []).filter(id => id !== c.id);
            renderRoles();
            persist();
        }, 'st-wbi-action st-wbi-delete'));
    }

    document.querySelector('#extensions_settings').append(panel);
    document.body.append(backdrop);
    renderRoles();
    void check();
    const interval = setInterval(() => { if (!document.hidden) void check(false); }, 20000);
    signal.addEventListener('abort', () => {
        clearInterval(interval);
        panel.remove();
        backdrop.remove();
    }, { once: true });
    return { renderRoles, show, backdrop, progress: floating.progress };
}

function listenForMenu(s, signal, open, root, iframe = null, floorRoot = null) {
    const excluded = 'img,button,select,input,textarea,a,video,audio,canvas,svg,.mes_reasoning,summary,'
        + '[data-st-chatu8],[contenteditable="true"],[role="button"],[class^="st-wbi-"],[class*=" st-wbi-"]';
    function message(target) {
        if (!s.dblClickTrigger || target.nodeType !== 1 || target.closest(excluded) || iframe?.closest(excluded)) return null;
        return floorRoot || target.closest('.mes_text')?.closest('.mes[mesid]');
    }
    function trigger(e, el, point) {
        let x = point.clientX, y = point.clientY;
        for (let frame = iframe; frame; frame = frame.ownerDocument.defaultView?.frameElement) {
            const rect = frame.getBoundingClientRect();
            x += rect.left;
            y += rect.top;
        }
        if (!open(Number(el.getAttribute('mesid')), x, y)) return;
        e.target.ownerDocument.defaultView?.getSelection?.()?.removeAllRanges();
        e.preventDefault();
    }
    let touch, taps, lastTouch = -Infinity;
    root.addEventListener('dblclick', e => {
        const el = message(e.composedPath()[0]);
        if (el && !e.sourceCapabilities?.firesTouchEvents && e.timeStamp - lastTouch > 350) trigger(e, el, e);
    }, { signal });
    const distance = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const reset = () => { taps = touch = null; };
    root.addEventListener('touchstart', e => {
        touch = e.touches.length === 1 && message(e.composedPath()[0]) ? e.touches[0] : null;
        if (!touch) reset();
    }, { signal, passive: true });
    root.addEventListener('touchmove', e => {
        if (touch && (e.touches.length !== 1 || distance(touch, e.touches[0]) > 10)) reset();
    }, { signal, passive: true });
    root.addEventListener('touchcancel', reset, { signal });
    root.addEventListener('touchend', e => {
        const el = message(e.composedPath()[0]);
        const point = e.changedTouches?.[0];
        if (!el || !touch || !point || distance(touch, point) > 10) return reset();
        touch = null;
        lastTouch = e.timeStamp;
        if (!taps || taps.el !== el || lastTouch - taps.start > 350 || distance(taps.point, point) > 20) {
            taps = { el, start: lastTouch, point, count: 0 };
        }
        if (++taps.count === 3) {
            reset();
            trigger(e, el, point);
        }
    }, { signal, passive: false });
    return reset;
}

const frameStyle = `
.st-wbi-slot {
    display: block; box-sizing: border-box; min-width: 0; max-width: 100%; margin-block: .85em; white-space: normal; color: inherit;
    text-indent: 0; font-style: normal; letter-spacing: normal;
}
.st-wbi-slot.is-loading { padding: 1em; text-align: center; border: 1px dashed #8888; border-radius: .7em; background: #8881; }
.st-wbi-slot :is(.st-wbi-figure, .st-wbi-figure-inline) { display: block; max-width: 100%; margin: 0 auto; color: inherit; }
.st-wbi-slot :is(.st-wbi-figure, .st-wbi-figure-inline).is-left { margin-left: 0; }
.st-wbi-figure summary { cursor: pointer; }
.st-wbi-figure[open] summary { margin-bottom: .5em; }
.st-wbi-media { position: relative; isolation: isolate; max-width: 100%; margin: 0 auto; }
.st-wbi-slot .is-left .st-wbi-media { margin-left: 0; }
.st-wbi-slot .st-wbi-image {
    display: block; max-width: 100%; height: auto; margin: 0; border-radius: .65em; cursor: zoom-in;
    border: 0; padding: 0; box-shadow: none;
}
.st-wbi-slot .st-wbi-action { width: auto; margin: 0; color: inherit; font: inherit; font-size: .9em; background: #8881; border: 1px solid #8886; padding: .38em .6em; border-radius: .5em; cursor: pointer; }
.st-wbi-slot .st-wbi-action:disabled { opacity: .55; cursor: default; }
.st-wbi-slot .st-wbi-error { white-space: pre-wrap; overflow-wrap: anywhere; }
.st-wbi-media .st-wbi-more, .st-wbi-toolbar {
    position: absolute; z-index: 1; right: .45rem; color: white; background: rgb(20 22 27 / 82%);
    box-shadow: 0 2px 8px #0003; backdrop-filter: blur(8px); transition: opacity .16s ease;
}
.st-wbi-media .st-wbi-more { top: .45rem; width: 2.15rem; height: 2.15rem; padding: 0; border-radius: 50%; font: 600 1.3rem/1 system-ui; }
.st-wbi-toolbar {
    bottom: .45rem; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .15rem;
    max-width: calc(100% - .9rem); max-height: calc(100% - 3.3rem); overflow: auto;
    box-sizing: border-box; padding: .2rem; border-radius: .65rem; opacity: 0; pointer-events: none;
}
.st-wbi-toolbar .st-wbi-action { flex: auto; min-height: 2rem; font: 500 .8rem/1.3 system-ui; background: transparent; border: none; }
.st-wbi-media .st-wbi-action:hover:not(:disabled) { background: #30343b; }
.st-wbi-media :focus-visible { outline: 2px solid #69d6c6; outline-offset: -2px; }
.st-wbi-media.is-expanded .st-wbi-toolbar, .st-wbi-toolbar:focus-within,
.st-wbi-media:has(:focus-visible) .st-wbi-toolbar { opacity: 1; pointer-events: auto; }
@media (hover: hover) and (pointer: fine) {
    .st-wbi-media:not(:hover, :focus-within, .is-expanded) .st-wbi-more { opacity: .28; }
    .st-wbi-media:hover .st-wbi-toolbar { opacity: 1; pointer-events: auto; }
}
@media (prefers-reduced-motion: reduce) {
    .st-wbi-media .st-wbi-more, .st-wbi-toolbar { transition: none; }
}`;

function resizeFrame(win) {
    if (win) win.dispatchEvent(new win.Event('resize'));
}

function delegate(doc, signal) {
    doc.addEventListener('keydown', e => {
        if (!e.target.matches?.('.st-wbi-image') || !['Enter', ' '].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        actions.get(e.target)?.();
    }, { signal });
    const selectors = { click: '.st-wbi-action,.st-wbi-mes-btn,.st-wbi-image', toggle: '.st-wbi-figure' };
    if (doc === document) {
        selectors.change = '.st-wbi-input,.st-wbi-enable';
        selectors.input = '.st-wbi-input[type="range"]';
    } else selectors.load = '.st-wbi-image';
    for (const [type, selector] of Object.entries(selectors)) {
        const resize = doc !== document && (type === 'toggle' || type === 'load');
        doc.addEventListener(type, e => {
            const target = type === 'click' ? e.target.closest?.(selector) : e.target;
            if (!target?.matches?.(selector)) return;
            if (type === 'click') {
                if (doc !== document) {
                    e.preventDefault();
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                } else if (target.matches('.st-wbi-slot .st-wbi-image,.st-wbi-slot .st-wbi-action')) {
                    e.stopPropagation();
                }
            }
            if (type !== 'load') actions.get(target)?.();
            if (resize) resizeFrame(doc.defaultView || doc.ownerDocument?.defaultView);
        }, { signal, capture: type === 'toggle' || type === 'load' || (type === 'click' && doc !== document) });
    }
}

function mount(signal, on) {
    const c = context();
    const s = c.extensionSettings[NS] = { ...defaults, characters: [], cardBindings: {}, ...c.extensionSettings[NS] };
    const normalize = (rows, fn) => (Array.isArray(rows) ? rows : []).map(fn);
    s.drawPresets = normalize(s.drawPresets, normalizeDraw);
    s.aiPresets = normalize(s.aiPresets, normalizeAI);
    s.ctxPresets = normalize(s.ctxPresets, normalizeCtx);
    if (!s.ctxPresets.some(p => p.name === s.ctxPreset)) s.ctxPreset = '';
    if (!s.preset) s.preset = s.drawPresets[0]?.name || '';
    if (!s.aiPreset) s.aiPreset = s.aiPresets[0]?.name || '';
    const floors = new Map();
    const frames = new Map();
    const chat = document.querySelector('#chat');
    delegate(document, signal);
    let menu;
    const resetTaps = listenForMenu(s, signal, openBubble, chat);
    const panel = settingsPanel(s, signal, restore, latest, closeBubble);
    const lightbox = node('div', 'st-wbi-lightbox');
    lightbox.hidden = true;
    lightbox.tabIndex = -1;
    lightbox.setAttribute('role', 'dialog');
    lightbox.setAttribute('aria-label', '插图预览');
    document.body.append(lightbox);
    function close() { lightbox.hidden = true; lightbox.replaceChildren(); }
    lightbox.addEventListener('click', e => { if (e.target === lightbox) close(); }, { signal });
    let dismissPrompt;
    function closePrompt() {
        dismissPrompt?.();
        dismissPrompt = null;
    }
    function escape(e) {
        if (e.key !== 'Escape') return;
        if (dismissPrompt) closePrompt();
        else if (!lightbox.hidden) close();
        else if (menu) closeBubble();
        else if (!panel.backdrop.hidden) panel.show(false);
        else return;
        e.preventDefault();
        e.stopPropagation();
    }
    document.addEventListener('keydown', escape, { signal, capture: true });

    function latest() {
        const id = context().chat.findLastIndex(m => m && !m.is_user && !m.is_system);
        const f = floor(id);
        if (!f) return false;
        document.querySelector('#chat .mes[mesid="' + id + '"]')?.scrollIntoView?.({ block: 'nearest' });
        return !!f.controller || start(f);
    }

    const hasImages = f => f.slots.some(slot => slot.record || slot.error != null);
    function closeBubble() {
        resetTaps();
        for (const state of frames.values()) state.resetTaps?.();
        menu?.overlay.remove();
        menu = null;
    }
    function openBubble(id, x, y) {
        const f = floor(id);
        if (!f) return false;
        closeBubble();
        const overlay = node('div', 'st-wbi-bubble-overlay');
        const bubble = node('div', 'st-wbi-bubble');
        menu = { f, overlay, bubble, x, y };
        overlay.append(bubble);
        document.body.append(overlay);
        updateBubble();
        return true;
    }
    function updateBubble() {
        const { f, bubble, x, y } = menu;
        bubble.replaceChildren();
        const item = (label, fn) => bubble.append(button(label, () => {
            closeBubble();
            if (current(f)) fn();
        }, 'st-wbi-action'));
        if (f.controller) item('中断生成', () => f.controller?.abort());
        else item(hasImages(f) ? '重新配图' : '生成插图', () => start(f));
        if (hasImages(f)) item('清空本楼插图', () => remove(f));
        item('打开设置窗', () => panel.show(true));
        item('取消', closeBubble);
        const rect = bubble.getBoundingClientRect();
        const pos = inViewport(x + 8, y + 8, rect.width, rect.height);
        bubble.style.left = pos.left + 'px';
        bubble.style.top = pos.top + 'px';
    }
    document.addEventListener('click', e => { if (e.target === menu?.overlay) closeBubble(); }, { signal });
    window.addEventListener('resize', closeBubble, { signal });

    function updateProgress() {
        for (const f of floors.values()) if (f.controller) return panel.progress(f);
        panel.progress(null);
    }

    function discard(id) {
        const f = floors.get(id);
        floors.delete(id);
        if (f && menu?.f === f) closeBubble();
        if (f?.controller) {
            f.controller.abort();
            void finishBatch(f);
            updateProgress();
        }
    }

    function current(f) {
        if (signal.aborted || floors.get(f.id) !== f) return false;
        const ctx = context();
        return ctx.chatId === f.chatId && ctx.chat[f.id] === f.msg
            && String(f.msg.swipe_id ?? 0) === f.swipe && stripMarkers(f.msg.mes) === stripMarkers(f.raw);
    }

    function guard(f) {
        if (!current(f) || f.controller?.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    }

    const newId = () => crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, '0');

    function floor(id) {
        const ctx = context(), msg = ctx.chat[id];
        const prior = floors.get(id);
        if (prior && current(prior)) return prior;
        discard(id);
        if (!msg || msg.is_user || msg.is_system) return null;
        const swipe = String(msg.swipe_id ?? 0);
        const saved = msg.extra?.[NS]?.swipes?.[swipe] ?? msg.swipe_info?.[swipe]?.extra?.[NS]?.swipes?.[swipe];
        const slots = Array.isArray(saved) ? saved.map(record => ({
            slotId: record.slotId || newId(), scene: record.scene, record,
        })) : [];
        const pending = msg.extra?.[NS]?.pending?.[swipe] ?? msg.swipe_info?.[swipe]?.extra?.[NS]?.pending?.[swipe];
        for (const { index, slotId, scene } of pending ?? []) {
            slots.splice(index, 0, { slotId, scene, error: '' });
        }
        const f = { id, msg, swipe, slots, raw: msg.mes, chatId: ctx.chatId };
        floors.set(id, f);
        return f;
    }

    async function redraw(f) {
        const ctx = context(), m = f.msg;
        const messageText = () => chat.querySelector('.mes[mesid="' + f.id + '"] .mes_text');
        const beautifier = 'iframe, .TH-render';
        // 重绘失败不回滚已持久化的消息，仍可按当前 DOM 定位。
        try {
            // 宿主重绘会把运行中的前端还原成源码。只在现有文档挂图，不触发消息更新脚本。
            if (messageText()?.querySelector(beautifier)) return;
            if (ctx.updateMessageBlock) {
                try {
                    await ctx.updateMessageBlock(f.id, m, { rerenderMessage: true });
                    return;
                } catch { /* 旧版宿主或美化钩子失败，继续用原生格式化 */ }
            }
            const text = messageText();
            if (current(f) && text && !text.querySelector(beautifier) && ctx.messageFormatting) {
                text.innerHTML = ctx.messageFormatting(m.mes, m.name, m.is_system, m.is_user, f.id);
            }
        } catch { /* 保留当前 DOM */ }
        finally { if (current(f)) render(f.id); }
    }

    function writeText(f, text) {
        const { msg, swipe } = f;
        if (String(msg.swipe_id ?? 0) === swipe) f.raw = msg.mes = text;
        if (Array.isArray(msg.swipes) && /^\d+$/.test(swipe) && Number(swipe) < msg.swipes.length) {
            msg.swipes[swipe] = text;
        }
    }

    function assign(target, value) {
        if (value) target[NS] = value;
        else delete target[NS];
    }

    function slotData(f, old, text) {
        const { swipe } = f;
        const data = { ...old, swipes: { ...old?.swipes }, pending: { ...old?.pending } };
        const records = f.slots.map(slot => slot.record).filter(Boolean);
        if (records.length) data.swipes[swipe] = records;
        else delete data.swipes[swipe];
        // 标记会先于出图落盘。只保存重试所需的场景，绝不持久化接口报错。
        const pending = f.slots.flatMap(({ record, slotId, scene }, index) =>
            !record && text.includes('[wbi-img:' + slotId + ']') ? [{ index, slotId, scene }] : []);
        if (pending.length) data.pending[swipe] = pending;
        else delete data.pending[swipe];
        if (!Object.keys(data.pending).length) delete data.pending;
        return data.pending || Object.keys(data.swipes).length ? data : null;
    }

    async function save(f, text = f.msg.mes, cleanup = false) {
        if (!cleanup) guard(f);
        const { msg, swipe } = f;
        const active = String(msg.swipe_id ?? 0) === swipe;
        const before = msg.mes, previousSwipe = msg.swipes?.[swipe];
        const extra = msg.extra ??= {}, info = msg.swipe_info?.[swipe];
        const old = extra[NS], backup = info?.extra?.[NS];
        // 切换 swipe 时酒馆可能已用另一份 extra 替换当前消息。只改原分支的数据。
        if (active || old?.pending?.[swipe]) assign(extra, slotData(f, old, text));
        if (info) assign(info.extra ??= {}, structuredClone(slotData(f, backup, text)));
        if (!active || text !== before) writeText(f, text);
        const ctx = context();
        if (ctx.chatId !== f.chatId || ctx.chat[f.id] !== msg) return;
        try {
            await ctx.saveChat();
        } catch (e) {
            if (!cleanup && current(f) && msg.mes === text) {
                assign(extra, old);
                if (info) assign(info.extra, backup);
                if (text !== before) {
                    writeText(f, before);
                    if (Array.isArray(msg.swipes) && Object.hasOwn(msg.swipes, swipe)) msg.swipes[swipe] = previousSwipe;
                }
            }
            throw e;
        } finally {
            if (text !== before && current(f) && msg.mes === text) await redraw(f);
        }
    }

    // 中断只撤走未完成的场景。切卡后不能用新会话的 saveChat 保存旧消息。
    async function finishBatch(f) {
        const batch = f.batch;
        if (!batch) return;
        f.batch = null;
        const unfinished = new Set(f.slots.filter(x => !x.record && x.error == null).map(x => x.slotId));
        if (!unfinished.size) return;
        f.slots = f.slots.filter(x => !unfinished.has(x.slotId));
        const { msg, swipe } = f;
        const active = String(msg.swipe_id ?? 0) === swipe;
        const raw = active ? msg.mes : msg.swipes?.[swipe];
        if (typeof raw !== 'string') return;
        const restore = !f.slots.length && stripMarkers(batch.raw) === stripMarkers(raw);
        const text = restore ? batch.raw : stripMarkers(raw, unfinished);
        if (restore) f.slots = batch.slots;
        try { await save(f, text, true); }
        catch (e) {
            if (!current(f)) return;
            f.error = errorText(e);
            f.retry = () => retryCleanup(f);
        }
    }

    async function retryCleanup(f) {
        if (f.controller || f.saving || !current(f)) return;
        f.saving = true;
        try {
            await save(f);
            f.error = f.retry = null;
        } catch (e) { f.error = errorText(e); }
        finally { f.saving = false; }
        if (current(f)) render(f.id);
    }

    const views = new WeakMap();
    function drawSlot(f, slot, i, doc, el = node('div', 'st-wbi-slot', null, doc)) {
        // 宿主收到 resize 后可能再次改变 frame 高度。相同视图保留图片、焦点和已展开的操作条。
        const view = [slot, i, slot.loading, slot.record, slot.error, !!f.controller, s.width, s.maxHeight, s.align, s.collapsed];
        const prior = views.get(el);
        if (prior && el.firstChild && view.every((v, j) => v === prior[j])) return el;
        views.set(el, view);
        el.replaceChildren();
        el.dataset.stWbiSlot = slot.slotId;
        el.classList.toggle('is-loading', !!slot.loading);
        const record = slot.record;
        if (slot.loading) {
            el.append(node('span', '', '第 ' + (i + 1) + ' 张…', doc));
            return el;
        }
        const action = (label, fn) => {
            const b = button(label, fn, undefined, doc);
            b.disabled = !!f.controller;
            return b;
        };
        if (record) {
            const img = node('img', 'st-wbi-image', null, doc);
            img.loading = doc === document ? 'lazy' : 'eager';
            img.src = new URL(record.path, window.location.origin).href;
            img.alt = slot.scene.anchor;
            img.tabIndex = 0;
            img.setAttribute('role', 'button');
            actions.set(img, () => {
                const full = node('img', 'st-wbi-full');
                full.src = img.src;
                full.alt = img.alt;
                lightbox.replaceChildren(full);
                lightbox.hidden = false;
                lightbox.focus({ preventScroll: true });
            });
            const tools = node('div', 'st-wbi-toolbar', null, doc);
            tools.setAttribute('role', 'group');
            tools.setAttribute('aria-label', '插图操作');
            const inspect = action('查看提示词', () => {
                closePrompt();
                dismissPrompt = promptDialog(slot, s.drawPresets, inspect, closePrompt);
            });
            tools.append(action('换种重画', () => run(f, slot, 'seed')),
                action('AI 重写重画', () => run(f, slot)),
                action('改句重画', () => {
                    const note = prompt('补充修改意见');
                    if (note?.trim()) void run(f, slot, 'rewrite', note.trim());
                }), inspect, action('删除单张', () => remove(f, slot)));
            const foldable = s.collapsed || slot.open === false;
            const figure = foldable ? node('details', 'st-wbi-figure', null, doc)
                : node('div', 'st-wbi-figure-inline', null, doc);
            if (foldable) {
                figure.open = slot.open ?? false;
                actions.set(figure, () => { slot.open = figure.open; });
                figure.append(node('summary', '', '插图 ' + (i + 1), doc));
            }
            // Fixed pixels avoid a resize loop in auto-height story frames.
            const limited = s.maxHeight !== 'none';
            const shrink = limited && !foldable;
            figure.style.width = shrink ? 'fit-content' : s.width;
            figure.style.maxWidth = shrink ? s.width : '100%';
            img.style.width = limited ? 'auto' : '100%';
            img.style.maxHeight = s.maxHeight;
            figure.classList.toggle('is-left', s.align === 'left');
            const media = node('div', 'st-wbi-media', null, doc);
            media.style.width = limited ? 'fit-content' : '100%';
            const more = button('⋯', () => {
                const expanded = media.classList.toggle('is-expanded');
                more.setAttribute('aria-expanded', String(expanded));
            }, 'st-wbi-action st-wbi-more', doc);
            more.setAttribute('aria-label', '插图操作');
            more.setAttribute('aria-expanded', 'false');
            media.append(img, more, tools);
            figure.append(media);
            el.append(figure);
        }
        if (slot.error != null) {
            el.append(node('div', 'st-wbi-error', slot.error, doc),
                action('重试', () => run(f, slot, slot.retry?.kind, slot.retry?.note)));
            if (!record) el.append(action('删除单张', () => remove(f, slot)));
        }
        return el;
    }

    const pending = new Set();
    function schedule(id) {
        if (signal.aborted || pending.has(id)) return;
        pending.add(id);
        queueMicrotask(() => {
            if (pending.delete(id) && !signal.aborted) render(id);
        });
    }

    // 同源 frame 的文档可能重载，ShadowRoot 则与宿主元素同寿命。按树根单独管理资源。
    function detachFrame(key) {
        const state = frames.get(key);
        clearTimeout(state.timer);
        state.controller?.abort();
        state.observer?.disconnect();
        state.style?.remove();
        state.root?.querySelectorAll('.st-wbi-slot').forEach(el => el.remove());
        key.removeEventListener('load', state.load);
        frames.delete(key);
    }
    const watch = { childList: true, subtree: true, characterData: true, attributes: true, attributeOldValue: true,
        attributeFilter: ['hidden', 'aria-hidden', 'aria-busy', 'open', 'style', 'class'] };
    const retryDelays = [50, 100, 200, 400, 800, 1200];
    function attachFrame(key, { root, doc, iframe }, message, id) {
        const old = frames.get(key);
        const same = old && old.root === root && old.doc === doc && old.message === message;
        if (old && !same) detachFrame(key);
        const state = same ? old : { id, message, root, doc, load: () => schedule(id),
            retry: old?.message === message ? old.retry : 0 };
        // about:blank 换成 srcdoc 时旧文档收不到新文档的 DOMContentLoaded，load 又可能在等字体。
        if (key === iframe && (!root || doc?.readyState === 'loading'
            || (iframe.hasAttribute('srcdoc') && !root.childNodes.length))) {
            if (state.timer == null && state.retry < retryDelays.length) {
                state.timer = setTimeout(() => {
                    state.timer = null;
                    schedule(id);
                }, retryDelays[state.retry++]);
            }
        } else if (state.retry) {
            clearTimeout(state.timer);
            state.timer = null;
            state.retry = 0;
        }
        if (same) {
            if (root && !state.style.isConnected) state.container.append(state.style);
            return;
        }
        frames.set(key, state);
        if (key === iframe) key.addEventListener('load', state.load);
        if (!doc) return;
        const controller = state.controller = new (doc.defaultView || window).AbortController();
        const active = controller.signal;
        if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', state.load, { once: true, signal: active });
        state.observer = new MutationObserver(records => {
            if (records.some(external)) schedule(id);
        });
        state.observer.observe(root || doc.body || doc, watch);
        if (!root) return;
        const target = root.host ? root : doc;
        state.style = node('style', '', frameStyle, doc);
        state.style.dataset.stWbiStyle = '1';
        state.container = root.host ? root : doc.head || root;
        state.container.append(state.style);
        delegate(target, active);
        target.addEventListener('keydown', escape, { signal: active, capture: true });
        state.resetTaps = listenForMenu(s, active, openBubble, target, iframe, message);
    }

    const controls = '.st-wbi-mes-btn,.st-wbi-bar,.st-wbi-footer';
    const floorNodes = controls + ',.st-wbi-slot';
    function external(record) {
        const target = record.target.nodeType === 3 ? record.target.parentElement : record.target;
        if (target?.closest?.(floorNodes)) return false;
        if (record.attributeName === 'style' && !/display|visibility/i.test(
            (record.oldValue ?? '') + (target.getAttribute('style') ?? ''))) return false;
        return record.type !== 'childList' || [...record.addedNodes, ...record.removedNodes]
            .some(el => !el.matches?.(floorNodes));
    }
    function changed(records) {
        for (const record of records) {
            if (!external(record)) continue;
            const target = record.target.nodeType === 3 ? record.target.parentElement : record.target;
            const text = target?.closest?.('.mes_text');
            if (text) {
                const message = text.closest('.mes[mesid]');
                if (message && chat.contains(message)) schedule(Number(message.getAttribute('mesid')));
            }
            for (const el of record.addedNodes) {
                if (el.nodeType !== 1 || text) continue;
                for (const item of el.matches('.mes_text') ? [el] : el.querySelectorAll('.mes_text')) {
                    const message = item.closest('.mes[mesid]');
                    if (message) schedule(Number(message.getAttribute('mesid')));
                }
            }
        }
        for (const [key, state] of frames) {
            if (!chat.contains(state.message)) detachFrame(key);
        }
    }
    const observer = new MutationObserver(changed);
    observer.observe(chat, watch);

    // 锚点回退会重建等价节点，按内容比较以免 resize 触发反复重排。
    const slotSnapshot = root => Array.from(root.querySelectorAll('.st-wbi-slot'), el => el.outerHTML).join('');
    function render(id) {
        const root = document.querySelector('#chat .mes[mesid="' + id + '"]');
        const text = root?.querySelector('.mes_text');
        const f = floor(id);
        if (f && menu?.f === f) updateBubble();
        if (!text || !f) {
            root?.querySelectorAll(floorNodes).forEach(el => el.remove());
            for (const [key, state] of frames) if (state.id === id) detachFrame(key);
            return;
        }
        changed(observer.takeRecords());
        root.querySelectorAll(controls).forEach(el => el.remove());
        const wand = button('', () => start(f), 'st-wbi-mes-btn mes_button fa-solid fa-wand-magic-sparkles');
        wand.title = '工作台配图';
        wand.setAttribute('aria-label', wand.title);
        wand.disabled = !!f.controller;
        root.querySelector('.extraMesButtons')?.append(wand);
        const busy = row => row.append(node('span', '', f.progress), button('中断', () => f.controller?.abort()));
        const illustrated = hasImages(f);
        const retryFloor = f.retry || (() => start(f));
        if (f.controller || f.error != null || illustrated) {
            const bar = node('div', 'st-wbi-bar st-wbi-row');
            if (f.controller) {
                busy(bar);
            } else {
                if (f.error != null) bar.append(node('span', 'st-wbi-error', f.error));
                if (illustrated) bar.append(button('整楼重配', () => start(f)), button('清空本楼插图', () => remove(f)));
                if (f.error != null) bar.append(button('重试', retryFloor));
            }
            text.prepend(bar);
        }
        const seen = new Map();
        mountSlots(text, f.slots, (slot, i, doc, el) => drawSlot(f, slot, i, doc, el), source => {
            if (source.root === text) return;
            const key = source.root?.host ? source.root : source.iframe;
            attachFrame(key, source, root, id);
            seen.set(key, source.iframe && source.root ? slotSnapshot(source.root) : null);
        });
        // Range 分割文本本身也产生 mutation，不要把自己的修改再次当成外部重排。
        observer.takeRecords();
        for (const [key, state] of frames) {
            if (state.id !== id) continue;
            if (!seen.has(key)) {
                detachFrame(key);
                continue;
            }
            state.observer?.takeRecords();
            const before = seen.get(key);
            if (before != null && before !== slotSnapshot(state.root)) resizeFrame(state.doc?.defaultView);
        }
        if (!s.footerTrigger) return;
        const footer = node('div', 'st-wbi-footer st-wbi-row');
        if (f.controller) busy(footer);
        else {
            footer.append(button(illustrated ? '✨ 重配本楼' : '✨ 工作台配图', () => start(f)));
            if (illustrated) footer.append(button('清空插图', () => remove(f)));
            const failed = f.slots.find(slot => slot.error != null);
            const error = f.error ?? failed?.error;
            if (error != null) footer.append(node('span', 'st-wbi-error', error), button('重试',
                f.error != null ? retryFloor : () => run(f, failed, failed.retry?.kind, failed.retry?.note)));
        }
        text.append(footer);
    }

    function start(f) {
        if (hasImages(f) && !confirm('重新为本楼配图？')) return false;
        void run(f);
        return true;
    }

    async function remove(f, slot, confirmed = false) {
        if (!current(f) || f.saving || (!slot && !confirmed && !confirm('清空本楼插图？'))) return;
        if (f.controller) {
            f.clearAfterStop = true;
            f.controller.abort();
            return;
        }
        f.saving = true;
        const before = f.slots;
        f.slots = slot ? before.filter(it => it !== slot) : [];
        f.error = null;
        f.retry = null;
        try { await save(f, stripMarkers(f.msg.mes, slot ? new Set([slot.slotId]) : undefined)); }
        catch (e) {
            f.slots = before;
            f.error = errorText(e);
            f.retry = () => remove(f, slot, true);
        }
        finally { f.saving = false; }
        if (current(f)) render(f.id);
    }

    function progress(f, slot) {
        f.counter = slot ? (f.slots.indexOf(slot) + 1) + '/' + f.slots.length : '';
        f.progress = slot ? '正在生成第 ' + f.counter + ' 张…' : '正在拆段…';
        updateProgress();
        render(f.id);
    }

    async function run(f, single, kind = 'rewrite', note = '') {
        if (f.controller || f.saving || !current(f)) return;
        const controller = f.controller = new AbortController();
        const abort = controller.signal;
        f.error = null;
        f.retry = null;
        const original = f.slots;
        try {
            if (!s.drawPresets.length) throw new Error('missing_draw_preset');
            const key = cardKey(), binding = s.cardBindings[key];
            const active = getActiveCharacters(s, key);
            const text = extractStoryText(f.raw, s);
            const previous = collectFloorContext(context().chat, f.id, s.depth, s);
            if (!single) {
                progress(f);
                const plan = await illustrate(context(), s, {
                    mode: 'plan_story', text, context: previous, count_min: s.countMin, count_max: s.countMax,
                    characters: active.slice(0, 40).map(({ name, aliases }) => ({ name, aliases: aliases?.slice(0, 512) })),
                    extra_hint: s.extraHint,
                }, abort);
                guard(f);
                const raw = f.msg.mes;
                f.slots = plan.scenes.map(scene => ({ slotId: newId(), scene, loading: true }));
                const marked = insertMarkers(raw, f.slots, s);
                if (marked !== raw) {
                    f.batch = { raw, slots: original };
                    try { await save(f, marked); }
                    catch (e) {
                        f.batch = null;
                        f.slots = original;
                        throw e;
                    }
                }
            }
            for (const slot of single ? [single] : f.slots) {
                guard(f);
                const previousError = slot.error;
                slot.loading = true;
                slot.error = null;
                progress(f, slot);
                const { scene, record } = slot;
                try {
                    const matched = resolveSceneCharacters(scene, active).slice(0, 16);
                    const fallback = buildSceneDrawOptions(s, binding, matched, scene.ratio);
                    const selected = kind === 'seed' && record.options ? record.options : fallback;
                    const preset = structuredClone(s.drawPresets.find(p => p.name === selected.preset)
                        || s.drawPresets.find(p => p.name === fallback.preset) || s.drawPresets[0]);
                    const canvas = resolveCanvas(selected, preset.params);
                    const options = { ...selected, preset: preset.name, ...canvas };
                    const ctxPreset = s.ctxPresets.find(p => p.name === s.ctxPreset);
                    const promptMode = kind === 'seed' ? record.promptMode || (record.caption?.startsWith('{') ? 'moss_json' : 'prose')
                        : resolvePromptMode(s.promptMode, ctxPreset, preset);
                    const url = s.comfyUrl;
                    let caption, negative;
                    if (kind === 'seed') {
                        ({ caption, negative } = record);
                    } else {
                        const result = await illustrate(context(), s, {
                            promptMode, styleHint: s.styleHint, ctxPreset, canvas,
                            mode: 'illust_draw', text, focus: stripMarkers(scene.excerpt || scene.anchor).slice(0, 8000), context: previous,
                            characters: matched.map(({ name, traits, outfit }) => ({
                                name, traits: traits?.slice(0, 2000), outfit: outfit?.slice(0, 1000),
                            })),
                            extra_hint: [s.extraHint, note].filter(Boolean).join('\n').slice(-4000),
                        }, abort);
                        guard(f);
                        caption = result.caption;
                        negative = composeNegative(preset.fixed, result.negative, caption);
                    }
                    const shot = { caption, negative, options };
                    const path = await drawAndUpload(context(), url, preset, shot, key, abort);
                    guard(f);
                    slot.record = { slotId: slot.slotId, scene, path, ...shot, promptMode,
                        positive: composePositive(caption, preset.fixed) };
                    await save(f);
                } catch (e) {
                    slot.record = record;
                    // 中断一次重试时，原来的失败槽位仍可再次重试。
                    slot.error = previousError;
                    guard(f);
                    slot.error = errorText(e);
                    slot.retry = { kind, note };
                } finally {
                    slot.loading = false;
                }
            }
        } catch (e) {
            if (!abort.aborted) f.error = errorText(e);
        } finally {
            if (f.batch) await finishBatch(f);
            if (current(f)) {
                f.controller = null;
                updateProgress();
                if (original !== f.slots && !hasImages(f)) f.slots = original;
                f.slots = f.slots.filter(slot => slot.record || slot.error != null);
                if (f.clearAfterStop) {
                    f.clearAfterStop = false;
                    await remove(f, null, true);
                } else render(f.id);
            }
        }
    }

    function restore() {
        document.querySelectorAll('#chat .mes[mesid]').forEach(el => render(Number(el.getAttribute('mesid'))));
    }
    function reset() {
        closePrompt();
        closeBubble();
        for (const id of floors.keys()) discard(id);
        close();
    }
    on(c.eventTypes.CHAT_CHANGED, () => { reset(); panel.renderRoles(); restore(); });
    on(c.eventTypes.MORE_MESSAGES_LOADED, restore);
    on('message_iframe_render_ended', iframeId => {
        const match = /^TH-message--(\d+)--/.exec(iframeId);
        if (match) schedule(Number(match[1]));
    });
    for (const event of ['CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'MESSAGE_SWIPED', 'MESSAGE_UPDATED']) {
        on(c.eventTypes[event], (mesId, type) => {
            const id = Number(mesId);
            render(id);
            const f = floors.get(id);
            if (event === 'CHARACTER_MESSAGE_RENDERED' && type !== 'first_message' && s.auto && f
                && !f.slots.length && !f.controller && !f.autoStarted) {
                f.autoStarted = true;
                void run(f);
            }
        });
    }
    signal.addEventListener('abort', () => {
        observer.disconnect();
        pending.clear();
        for (const iframe of frames.keys()) detachFrame(iframe);
        reset();
        lightbox.remove();
        document.querySelector('#chat')?.querySelectorAll(floorNodes).forEach(el => el.remove());
    }, { once: true });
    restore();
}

function stripOutgoing(chat) {
    if (!Array.isArray(chat)) return;
    const original = context().chat;
    if (chat === original) return;
    for (const [i, msg] of chat.entries()) {
        if (typeof msg?.mes !== 'string' || !msg.mes.includes('[wbi-img:')) continue;
        const clean = stripMarkers(msg.mes);
        if (clean === msg.mes) continue;
        if (original.includes(msg)) chat[i] = { ...msg, mes: clean };
        else msg.mes = clean;
    }
}

let dispose;
export function activate() {
    if (dispose) return;
    const { eventSource, eventTypes } = context();
    globalThis.stWorkbenchIllustInterceptor = stripOutgoing;
    const controller = new AbortController();
    const listeners = [];
    const on = (event, fn) => {
        if (!event) return;
        listeners.push([event, fn]);
        eventSource.on(event, fn);
    };
    dispose = () => {
        if (globalThis.stWorkbenchIllustInterceptor === stripOutgoing) delete globalThis.stWorkbenchIllustInterceptor;
        controller.abort();
        for (const [event, fn] of listeners) eventSource.removeListener(event, fn);
        dispose = null;
    };
    // 1.19.1 的 APP_READY 会自动回放给晚注册的监听器。
    let mounted = false;
    on(eventTypes.APP_READY, () => {
        if (mounted || controller.signal.aborted) return;
        mounted = true;
        queueMicrotask(() => { if (!controller.signal.aborted) mount(controller.signal, on); });
    });
}

export function disable() { dispose?.(); }
export function clean() { disable(); }
