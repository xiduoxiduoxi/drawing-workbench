import { normalizeDraw, normalizeAI, importPresets, importContextPresets, exportDraw, parseWorkflow, rebindDraw, uniqueName } from './presets.js';
import { supportedProfiles, requestAI, redact } from './ai.js';
import { CFX_MOSS31_SEL } from './workflow.js';

const pairs = values => values.map(v => [v, v]);

export function presetEditor(s, ctx, pane, signal, ui) {
    const { node, button, field, group, persist, actions, check, renderRoles } = ui;
    const connection = group(pane, 'ComfyUI');
    const draw = group(pane, '生图预设');
    const contexts = group(pane, '写词上下文预设');
    const ai = group(pane, 'AI 接口');
    const row = parent => {
        const el = node('div', 'st-wbi-row st-wbi-wide');
        parent.append(el);
        return el;
    };
    const notice = parent => {
        const el = node('div', 'st-wbi-error');
        el.setAttribute('role', 'alert');
        parent.append(el);
        return el;
    };
    const lists = {};
    for (const key of ['models', 'samplers', 'schedulers', 'vaes']) {
        const list = lists[key] = node('datalist');
        list.id = 'st-wbi-' + key;
        pane.append(list);
    }
    function setLists(data) {
        for (const [key, list] of Object.entries(lists)) {
            const values = data[key] || [];
            const items = key === 'models' ? [CFX_MOSS31_SEL, ...values] : values;
            list.replaceChildren(...items.map(value => new Option('', value)));
        }
    }
    setLists({});
    field(connection, 'ComfyUI 地址', s, 'comfyUrl', 'url', null, () => { setLists({}); void check(false, true); });
    row(connection).append(button('测试连接', () => check(false, true)), button('从 ComfyUI 读取列表', () => check(true, true)));
    const connectionError = notice(connection);
    const candidate = (parent, title, obj, key, list) => {
        const input = field(parent, title, obj, key);
        input.setAttribute('list', lists[list].id);
        return input;
    };

    function exportFile(all) {
        const link = node('a');
        link.href = URL.createObjectURL(new Blob([exportDraw(s, all)], { type: 'application/json' }));
        link.download = all ? 'wb_cfx.json' : s.preset + '.json';
        try { link.click(); } finally { URL.revokeObjectURL(link.href); }
    }

    function jsonFile(label, onRead, onError) {
        const file = node('input', 'st-wbi-input');
        file.type = 'file';
        file.accept = 'application/json,.json';
        file.hidden = true;
        file.setAttribute('aria-label', label);
        actions.set(file, async () => {
            const source = file.files[0];
            file.value = '';
            if (!source) return;
            try {
                const data = await source.text();
                if (!signal.aborted && file.isConnected) onRead(data, source.name);
            } catch (e) {
                if (!signal.aborted && file.isConnected) onError(e);
            }
        });
        return file;
    }

    function manage(parent, kind, render, error) {
        const drawing = kind === 'draw';
        const list = drawing ? s.drawPresets : s.aiPresets;
        const key = drawing ? 'preset' : 'aiPreset';
        const current = list.find(p => p.name === s[key]);
        const title = drawing ? '生图预设' : 'AI 接口预设';
        const refresh = () => {
            persist();
            render();
            if (drawing) renderRoles();
        };
        const select = field(parent, title, s, key, 'select', [['', '选择预设'], ...pairs(list.map(p => p.name))], render);
        select.parentElement.classList.add('st-wbi-wide');
        const tools = row(parent);
        const add = template => {
            const name = prompt('预设名称', uniqueName(list, template ? template.name + ' 副本' : '新预设'))?.trim();
            if (!name) return;
            const p = (drawing ? normalizeDraw : normalizeAI)({ ...template, name: uniqueName(list, name) });
            list.push(p);
            s[key] = p.name;
            refresh();
        };
        const importTitle = drawing ? '导入生图预设' : '导入 AI 接口预设';
        const file = jsonFile(importTitle + ' JSON', data => {
            importPresets(s, kind, data);
            refresh();
        }, e => {
            error.textContent = !drawing && e instanceof SyntaxError ? 'invalid_json' : redact(e);
        });
        tools.append(file, button(importTitle, () => file.click()), button(drawing ? '新建生图预设' : '新建 AI 接口预设', () => add()));
        if (drawing && list.length) tools.append(button('导出全部预设', () => exportFile(true)));
        if (!current) return;
        tools.append(button('复制', () => add(current)), button('重命名', () => {
            const name = prompt('预设名称', current.name)?.trim();
            if (!name || name === current.name) return;
            const next = uniqueName(list, name);
            if (drawing) rebindDraw(s, current.name, next);
            s[key] = current.name = next;
            refresh();
        }), button('删除预设', () => {
            if (!confirm('删除「' + current.name + '」？')) return;
            list.splice(list.indexOf(current), 1);
            if (drawing) rebindDraw(s, current.name, '');
            s[key] = list[0]?.name || '';
            refresh();
        }, 'st-wbi-action st-wbi-delete'));
        if (drawing) tools.append(button('导出预设 JSON', () => exportFile(false)));
        return current;
    }

    function renderDraw() {
        draw.querySelectorAll(':scope > :not(b)').forEach(el => el.remove());
        const error = notice(draw);
        const p = manage(draw, 'draw', renderDraw, error);
        if (!p) return;
        const { comfy: c, fixed: f, params: q } = p;
        field(draw, '架构', c, 'arch', 'select', [['', '通用'], ['mossSft', 'MOSS-SFT']]);
        candidate(draw, '底模', c, 'sel', 'models').placeholder = 'unet:… / ckpt:…';
        field(draw, 'CLIP', c, 'clip');
        field(draw, 'CLIP 类型', c, 'clipType');
        candidate(draw, 'VAE', c, 'vae', 'vaes');
        candidate(draw, '采样器', c, 'sampler', 'samplers');
        candidate(draw, '调度器', c, 'scheduler', 'schedulers');
        field(draw, '步数', q, 'steps', 'number', [1, 150, 1]);
        field(draw, 'CFG', q, 'cfg', 'number', [0, 30, .1]);
        field(draw, '固定正向位置', f, 'posAt', 'select', [['pre', '前置'], ['post', '后置']], () => {
            if ('posPos' in f) f.posPos = f.posAt;
        });
        field(draw, '固定正向词', f, 'pos', 'textarea');
        field(draw, '固定负向词', f, 'neg', 'textarea');
        field(draw, '启用固定负向', f, 'negOn', 'checkbox');
        field(draw, 'MOSS 加速', c, 'accel', 'checkbox');
        const layers = node('div', 'st-wbi-layers st-wbi-wide');
        draw.append(layers);
        function renderLayers() {
            layers.replaceChildren();
            c.loras.forEach((l, i) => {
                const line = node('div', 'st-wbi-layer');
                field(line, 'LoRA ' + (i + 1), l, 'name');
                field(line, '模型权重', l, 'w', 'number', [-10, 10, .05]);
                const clip = field(line, 'CLIP 权重', l, 'c', 'number', [-10, 10, .05]);
                clip.placeholder = '跟随模型';
                field(line, '停用', l, 'off', 'checkbox');
                const remove = button('移除', () => { c.loras.splice(i, 1); renderLayers(); persist(); });
                remove.setAttribute('aria-label', '移除 LoRA ' + (i + 1));
                line.append(remove);
                layers.append(line);
            });
            layers.append(button('添加 LoRA', () => {
                c.loras.push({ name: '', w: 1 });
                renderLayers();
                layers.querySelector('.st-wbi-layer:nth-last-child(2) input').focus();
                persist();
            }));
        }
        renderLayers();
        const pass = c.pass2;
        const toggle = field(draw, '二采', pass, 'enabled', 'checkbox', null, () => {
            if (pass.enabled) krea.checked = c.krea2 = false;
            details.hidden = !pass.enabled;
        });
        const krea = field(draw, 'Krea 2', c, 'krea2', 'checkbox', null, () => {
            if (c.krea2) toggle.checked = pass.enabled = false;
            details.hidden = !pass.enabled;
        });
        const details = node('div', 'st-wbi-pass st-wbi-wide');
        details.hidden = !pass.enabled;
        draw.append(details);
        for (const [key, title, range, def] of [
            ['steps', '二采步数', [1, 150, 1], 30], ['cfg', '二采 CFG', [0, 30, .1], 3],
            ['scale', '放大倍率', [1, 8, .1], 1.5], ['denoise', '重绘幅度', [.01, 1, .01], .6],
        ]) field(details, title, pass, key, 'number', range).placeholder = String(def);
        candidate(details, '二采底模', pass, 'sel', 'models');
        candidate(details, '二采采样器', pass, 'sampler', 'samplers');
        candidate(details, '二采调度器', pass, 'scheduler', 'schedulers');
        field(details, '放大算法', pass, 'method', 'select', pairs(['lanczos', 'bicubic', 'bilinear', 'area', 'nearest-exact']))
            .value = pass.method || 'lanczos';
        const workflow = field(draw, '自定义 API 工作流 JSON', c, 'workflow', 'textarea');
        actions.set(workflow, () => {
            try {
                parseWorkflow(workflow.value);
                c.workflow = workflow.value.trim();
                workflow.removeAttribute('aria-invalid');
                error.textContent = '';
                persist();
            } catch (e) {
                workflow.setAttribute('aria-invalid', 'true');
                error.textContent = redact(e);
            }
        });
    }

    function renderContexts() {
        contexts.querySelectorAll(':scope > :not(b)').forEach(el => el.remove());
        const error = notice(contexts);
        const list = s.ctxPresets;
        const current = list.find(p => p.name === s.ctxPreset);
        field(contexts, '写词上下文预设', s, 'ctxPreset', 'select',
            [['', '不使用'], ...pairs(list.map(p => p.name))], renderContexts).parentElement.classList.add('st-wbi-wide');
        const file = jsonFile('导入工作台上下文预设 JSON', (data, filename) => {
            importContextPresets(s, data, filename);
            persist();
            renderContexts();
        }, e => { error.textContent = e instanceof SyntaxError ? 'invalid_json' : redact(e); });
        const remove = button('删除预设', () => {
            if (!current || !confirm('删除「' + current.name + '」？')) return;
            list.splice(list.indexOf(current), 1);
            s.ctxPreset = '';
            persist();
            renderContexts();
        }, 'st-wbi-action st-wbi-delete');
        remove.disabled = !current;
        row(contexts).append(file, button('导入工作台上下文预设', () => file.click()), remove);
        if (current) contexts.append(node('small', 'st-wbi-wide st-wbi-import-summary', [
            current.entries.length + ' 个条目', current.mossJson && 'MOSS JSON',
            current.jailOn && current.jailPrompt.trim() && '破甲词',
            current.defaultOn && (current.mossPrompt.trim() || current.defaultPrompt.trim()) && '自定义主规则',
        ].filter(Boolean).join(' · ')));
    }

    let test;
    function renderAI() {
        test?.abort();
        ai.querySelectorAll(':scope > :not(b)').forEach(el => el.remove());
        field(ai, 'AI 来源', s, 'aiMode', 'select', [['st_profile', '酒馆连接配置'], ['custom', '独立 AI 接口']], renderAI);
        const error = notice(ai);
        if (s.aiMode === 'st_profile') {
            let profiles = [];
            try { profiles = supportedProfiles(ctx()); }
            catch (e) { error.textContent = redact(e); }
            field(ai, '连接配置', s, 'stProfileId', 'select',
                [['', '选择连接配置'], ...profiles.map(p => [p.id, p.name])]);
            ai.append(button('刷新连接配置', renderAI));
        } else {
            const p = manage(ai, 'ai', renderAI, error);
            if (!p) return;
            field(ai, '协议', p, 'kind', 'select', [['openai', 'OpenAI'], ['gemini', 'Google Gemini']], renderAI);
            field(ai, '模型', p, 'model');
            const google = p.kind === 'gemini';
            field(ai, google ? '区域 / 域名' : '接口地址', p, 'base');
            if (google) {
                field(ai, '项目 ID', p, 'project');
                field(ai, '认证方式', p, 'auth', 'select', [['key', 'API Key'], ['sa', 'Service Account']], renderAI);
            }
            if (google && p.auth === 'sa') {
                const line = row(ai);
                const secret = field(line, '服务账号 JSON', p, 'saJson', 'textarea');
                secret.autocomplete = 'off';
                secret.setAttribute('spellcheck', 'false');
                secret.parentElement.style.flex = '1 1 16rem';
                const file = jsonFile('服务账号 JSON 文件', data => {
                    secret.value = p.saJson = data;
                    error.textContent = '';
                    persist();
                }, e => { error.textContent = redact(e, p); });
                line.append(file, button('读取 JSON 文件', () => file.click()));
            } else {
                field(ai, 'API Key', p, 'key', 'password').autocomplete = 'off';
            }
            field(ai, '思考强度', p.think, 'level', 'select',
                [['auto', '自动'], ['off', '关闭'], ['low', '低'], ['medium', '中'], ['high', '高']]);
        }
        const status = node('span');
        status.setAttribute('role', 'status');
        const run = button('测试 AI 连接', async () => {
            test?.abort();
            test = new AbortController();
            const request = AbortSignal.any([signal, test.signal]);
            status.textContent = error.textContent = '';
            run.disabled = true;
            try {
                await requestAI(ctx(), s, [{ role: 'user', content: 'Reply OK.' }], 256, request);
                if (!request.aborted) status.textContent = '已连接';
            } catch (e) {
                if (!request.aborted) error.textContent = e.message;
            } finally { run.disabled = false; }
        });
        row(ai).append(run, status);
    }

    renderDraw();
    renderContexts();
    renderAI();
    return { setLists, connectionError };
}
