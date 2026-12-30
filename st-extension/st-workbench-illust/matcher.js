const marker = /\[wbi-img:([a-zA-Z0-9]{8})\]/g;
const markerGroup = /((?:\r\n?|\n){0,2})(\[wbi-img:[a-zA-Z0-9]{8}\](?:(?:\r\n?|\n){1,2}\[wbi-img:[a-zA-Z0-9]{8}\])*)((?:\r\n?|\n){0,2})/g;

// 同一落点共享两侧换行。句中两边各补一行，段尾的原有换行保留在右侧。
export function stripMarkers(raw, ids) {
    const text = String(raw ?? '');
    if (!text.includes('[wbi-img:')) return text;
    return text.replace(markerGroup, (all, left, group, right, index) => {
        if (ids) {
            const matches = [...group.matchAll(marker)];
            const keep = matches.filter(m => !ids.has(m[1]));
            if (keep.length === matches.length) return all;
            if (keep.length) return left + keep.map(m => m[0]).join(group.match(/[\r\n]+/)[0]) + right;
        }
        if (!left || !right) return '';
        if (left === right && /^(?:\r\n?|\n)$/.test(left)) return '';
        // 旧版在整楼末尾也补了两个 LF，新版末尾不补。
        if (left === '\n\n' && right === '\n\n' && index + all.length === text.length) return '';
        return right;
    });
}

const excluded = new Set(['think', 'thinking', 'thought', 'script', 'style', 'updatevariable',
    'variables', 'status', 'status_block', 'summary', 'memory', 'details',
    'draft', 'scene_time', 'action', 'update', 'update_analysis', 'json_patch', 'match3', 'pic', 'image',
    'loot', 'dicecheck', 'dicecombat', 'initiative', 'enemyoverview', 'summonoverview', 'experiencelog',
    'lootlog', 'questcontract', 'merchantstore', 'combatsnapshot', 'battlemap', 'bbs_start', 'bbs_end',
    'bbs_items', 'bbs_vars', 'statusplaceholderimpl']);
const blocks = new Set(['p', 'div', 'li', 'blockquote', 'pre', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const inlineEnd = /^(?:span|em|strong|q|font|b|i|u|s|a|small|mark|del|ins|sub|sup|ruby|rt|code|label)$/;
// 属性值可含 > 或正文片段。只消费完整标签，永远不从属性中取锚点。
const tokens = /<!--[\s\S]*?(?:-->|$)|\x60{3}[\s\S]*?(?:\x60{3}|$)|<(\/?)([\p{L}_][\p{L}\p{N}_.:-]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>|\r\n?|\n/gu;

function storyLines(text, { extractTag = '' } = {}) {
    const tags = String(extractTag).toLowerCase().split(/[,，|\s]+/).map(t => t.replace(/^<|>$/g, ''));
    const scopes = new Map(tags.filter(Boolean).map(name => [name, { depth: 0, ranges: [] }]));
    const parts = [];
    let at = 0, hidden, depth = 0;
    function visible(end) {
        if (!hidden && end > at) parts.push({ at, value: text.slice(at, end) });
    }
    for (const m of text.matchAll(tokens)) {
        visible(m.index);
        at = m.index + m[0].length;
        const name = m[2]?.toLowerCase(), close = !!m[1], self = m[0].endsWith('/>');
        if (hidden) {
            if (name === hidden && !self) {
                depth += close ? -1 : 1;
                if (!depth) hidden = null;
            }
            continue;
        }
        if (excluded.has(name)) {
            if (!close && !self) { hidden = name; depth = 1; }
            else if (close && /^(think|thinking|thought)$/.test(name)) {
                parts.length = 0; // 部分推理模型省略开标签
                for (const s of scopes.values()) s.ranges.length = 0;
            }
            continue;
        }
        const scope = scopes.get(name);
        if (scope && !self) {
            if (!close && scope.depth++ === 0) scope.start = at;
            if (close && scope.depth && --scope.depth === 0) scope.ranges.push([scope.start, m.index]);
        }
        const block = blocks.has(name);
        const newline = name === 'br' || /^[\r\n]/.test(m[0]);
        if (newline || block || (close && inlineEnd.test(name))) {
            parts.push({ at: m.index, end: at, newline, block, close });
        }
    }
    visible(text.length);
    const ranges = [...scopes.values()].find(s => s.ranges.length)?.ranges ?? [[0, text.length]];
    const lines = [];
    let index = 0;
    for (const [start, end] of ranges) {
        let line = { text: '', offsets: [] };
        const flush = () => {
            lines.push(line);
            line = { text: '', offsets: [] };
        };
        while (index < parts.length && parts[index].at < end) {
            const p = parts[index++];
            if (p.at < start) continue;
            if (p.value) {
                line.text += p.value;
                for (let j = 1; j <= p.value.length; j++) line.offsets.push(p.at + j);
            } else {
                if (p.close && line.text.length) {
                    const last = line.text.trimEnd().length - 1;
                    // 无指定标签时也不能跳过 </content> 等未知的外层闭合标签。
                    if (last >= 0 && !text.slice(line.offsets[last], p.at).trim()) line.offsets[last] = p.end;
                }
                if (p.newline || (p.block && line.text)) flush();
            }
        }
        if (line.text) flush();
        lines.push({ text: '', offsets: [] });
    }
    return lines;
}

export function extractStoryText(rawMes, options = {}) {
    return storyLines(stripMarkers(rawMes), options).map(l => l.text).join('\n')
        .replace(/[ \t]*\n{2,}[ \t]*/g, '\n\n').trim();
}

export function collectFloorContext(chat, mesId, depth = 2, options = {}) {
    const lines = [];
    const n = Math.min(5, Math.max(0, Math.trunc(depth)));
    for (let i = Math.min(mesId, chat.length) - 1; i >= 0 && lines.length < n; i--) {
        const msg = chat[i];
        if (!msg || msg.is_system) continue;
        const text = extractStoryText(msg.mes, options);
        if (text) lines.unshift('[' + (msg.name || '') + ']: ' + text);
    }
    return lines.join('\n\n').slice(-16000);
}

// 归一化只用于比较，返回的偏移始终指向输入的 UTF-16 字符串。
function normalize(text, offsets) {
    let value = '';
    for (const m of text.matchAll(/[\p{L}\p{N}]/gu)) {
        const letter = m[0].toLowerCase();
        value += letter;
        if (offsets) for (let i = 0; i < letter.length; i++) offsets.push(m.index + Math.min(i, m[0].length - 1));
    }
    return value;
}

function overlap(a, b, n) {
    const counts = new Map();
    for (let i = n; i <= a.length; i++) {
        const key = a.slice(i - n, i);
        counts.set(key, (counts.get(key) || 0) + 1);
    }
    let hits = 0;
    for (let i = n; i <= b.length; i++) {
        const key = b.slice(i - n, i);
        if (counts.get(key)) {
            hits++;
            counts.set(key, counts.get(key) - 1);
        }
    }
    return 2 * hits / (a.length + b.length - 2 * (n - 1));
}

function similarity(a, b) {
    if (Math.min(a.length, b.length) < 5) return 0;
    const triples = overlap(a, b, 3);
    return triples < .2 ? 0 : .45 * overlap(a, b, 1) + .55 * triples;
}

const sentences = /[^\n。！？!?.；;…]+[。！？!?.；;…]*[”’」』）》】"']*/g;
export function fuzzyMatchAnchor(text, anchor, minScore = .56) {
    const needle = String(anchor ?? '').trim();
    if (!text || !needle) return null;
    const hit = (start, end, score) => ({ start, end, matchedText: text.slice(start, end), score });
    const exact = text.indexOf(needle);
    if (exact >= 0) return hit(exact, exact + needle.length, 1);
    const key = normalize(needle);
    if (!key) return null;
    const offsets = [];
    const index = normalize(text, offsets).indexOf(key);
    if (index >= 0) return hit(offsets[index], offsets[index + key.length - 1] + 1, .98);
    let best = null;
    for (const m of text.matchAll(sentences)) {
        const line = m[0].trim();
        const candidate = normalize(line);
        const score = Math.min(.97, Math.max(similarity(key, candidate), similarity(key, candidate.slice(-key.length))));
        if (score < minScore || score <= (best?.score ?? 0)) continue;
        const start = m.index + m[0].indexOf(line);
        best = hit(start, start + line.length, score);
    }
    return best;
}

function sentenceEnd(text, end) {
    const stop = /[。！？!?.；;…]+[”’」』）》】"']*/g;
    for (const m of text.matchAll(stop)) {
        const pos = m.index + m[0].length;
        if (pos >= end) return pos;
    }
    return text.trimEnd().length;
}

function locate(lines, { anchor, excerpt }) {
    const last = String(excerpt ?? '').trim().match(sentences)?.at(-1);
    for (const needle of [anchor, last]) {
        if (!needle?.trim()) continue;
        let best;
        for (const line of lines) {
            const match = fuzzyMatchAnchor(line.text, needle);
            if (!match || match.score <= (best?.score ?? 0)) continue;
            best = { line, end: sentenceEnd(line.text, match.end), score: match.score };
            if (match.score === 1) break;
        }
        if (best) return best;
    }
    return null;
}

export function findStoryOffset(raw, scene, options = {}) {
    const found = locate(storyLines(raw, options), scene);
    return found ? found.line.offsets[found.end - 1] : null;
}

export function insertMarkers(raw, slots, options = {}) {
    let text = stripMarkers(raw);
    if (options.insertInText === false) return text;
    const lines = storyLines(text, options);
    const groups = new Map();
    for (const { slotId, scene } of slots) {
        if (!/^[a-zA-Z0-9]{8}$/.test(slotId)) continue;
        const found = locate(lines, scene);
        if (!found) continue;
        const pos = found.line.offsets[found.end - 1];
        if (!groups.has(pos)) groups.set(pos, []);
        groups.get(pos).push('[wbi-img:' + slotId + ']');
    }
    const eol = text.match(/\r\n?|\n/)?.[0] ?? '\n';
    for (const [pos, group] of [...groups].sort(([a], [b]) => b - a)) {
        const rest = text.slice(pos);
        const newline = rest.match(/^(?:\r\n?|\n)/)?.[0];
        const paragraph = (newline || eol).repeat(2);
        const marks = group.join(paragraph);
        if (rest === '\n\n') text += paragraph + marks; // 避开旧版楼末标记的格式
        else text = text.slice(0, pos) + (newline || !rest ? paragraph + marks : eol + marks + eol) + rest;
    }
    return text;
}

export function frameDocument(iframe, visit) {
    let doc = null;
    try { doc = iframe.contentDocument; } catch { /* 跨域或沙箱 */ }
    if (doc?.body && doc.readyState !== 'loading' && !doc.querySelector('[aria-busy="true"]')) return doc;
    visit?.({ root: null, doc, iframe });
    return null;
}

const ignored = '.mes_reasoning,pre,code,.TH-collapse-code-block-button,script,style,textarea,input,button,select,template,noscript,summary,'
    + 'details:not([open]),[hidden],[aria-hidden="true"],[class^="st-wbi-"],[class*=" st-wbi-"]';

// 每个可访问的树根单独扫描，Range 永远不会跨文档。parts 保存可见片段在文本节点内的起点。
function scanStory(root, visit, lines = [], iframe = null, needText = true) {
    const doc = root.ownerDocument;
    const source = { root, doc, iframe };
    visit?.(source);
    const parents = new WeakMap([[root, root]]);
    const nested = root.shadowRoot ? [[root.shadowRoot, iframe]] : [];
    let line;
    // 没有插图的楼层只发现 iframe 和 ShadowRoot，流式输出时不逐字建表或强制布局。
    const walker = doc.createTreeWalker(root, needText ? 5 : 1, { // SHOW_ELEMENT | SHOW_TEXT
        acceptNode(el) {
            // 有 Shadow DOM 时，未投影到 slot 的 light DOM 不是可见正文。
            if (el.parentNode.shadowRoot && !el.assignedSlot) return 2;
            if (el.nodeType === 3) return 1;
            if (el.matches(ignored)) return 2;
            if (!needText && !el.shadowRoot && el.localName !== 'iframe') return 3;
            const style = doc.defaultView?.getComputedStyle(el);
            if (style?.display === 'none' || style?.visibility === 'hidden' || style?.contentVisibility === 'hidden') return 2;
            if (el.localName === 'iframe') {
                const body = frameDocument(el, visit)?.body;
                if (body) nested.push([body, el]);
                return 2;
            }
            if (el.shadowRoot) nested.push([el.shadowRoot, iframe]);
            const block = blocks.has(el.localName) || /^(block|flex|grid|list-item|table-cell)$/.test(style?.display);
            parents.set(el, block ? el : parents.get(el.parentNode));
            return 1;
        },
    });
    for (let el = walker.nextNode(); el; el = walker.nextNode()) {
        if (el.nodeType === 1) {
            if (el.localName === 'br' && line) line.br = el;
            if (el.localName === 'br' || parents.get(el) === el) line = null;
            continue;
        }
        const block = parents.get(el.parentNode);
        for (const m of el.data.matchAll(/[^\r\n]+|\r\n?|\n/g)) {
            if (/^[\r\n]/.test(m[0])) { line = null; continue; }
            if (!line || line.block !== block) {
                line = { ...source, block, parts: [], text: '', order: lines.length,
                    multi: lines.at(-1)?.block === block };
                lines.push(line);
            }
            line.parts.push({ node: el, start: line.text.length, offset: m.index });
            line.text += m[0];
        }
    }
    for (const [child, frame] of nested) scanStory(child, visit, lines, frame, needText);
    return lines;
}

function point(line, index, end = false) {
    const part = line.parts.findLast(p => p.start <= (end ? index - 1 : index));
    return { node: part.node, offset: part.offset + index - part.start };
}

function domTarget({ line, end }) {
    const { root, block, doc, iframe, br } = line;
    const location = point(line, end, true);
    const offset = location.offset;
    let node = location.node;
    if (!line.text.slice(end).trim()) {
        if (br) return { parent: br.parentNode, before: br.nextSibling, doc, iframe };
        // 只有整块正文确实读完才在块外插图；中间的换行即使在同一 Text 内也要切开。
        let tail = node;
        while (tail !== block && !tail.nextSibling) tail = tail.parentNode;
        if (!line.multi && block !== root && tail === block && !node.data.slice(offset).trim()) {
            return { parent: block.parentNode, before: block.nextSibling, doc, iframe };
        }
    }
    if (offset === node.length) {
        while (node.parentNode !== block && !node.nextSibling && inlineEnd.test(node.parentElement?.localName)) {
            node = node.parentNode;
        }
        // 已切过的文本直接复用边界，反复在 length 处 splitText 会堆积空节点。
        return { parent: node.parentNode, before: node.nextSibling, doc, iframe };
    }
    return { node, offset, doc, iframe };
}

const tailTarget = root => ({ parent: root, before: null, doc: root.ownerDocument, iframe: null });
export function findDomAnchorTarget(root, anchor, excerpt) {
    const found = locate(scanStory(root), { anchor, excerpt });
    return found ? domTarget(found) : tailTarget(root);
}

function replaceMarker(line, match, el) {
    const first = point(line, match.index);
    const last = point(line, match.index + match[0].length, true);
    let shell = first.node.parentElement, empty;
    while (shell && shell !== line.root && !shell.contains(last.node)) shell = shell.parentElement;
    while (shell && shell !== line.root && shell.matches('p,div,span,b,i,q,em,strong,font')
        && shell.textContent.trim() === match[0] && !shell.querySelector('img,iframe,svg,button,input,video,audio,canvas,.st-wbi-slot')) {
        empty = shell;
        shell = shell.parentElement;
    }
    if (empty) {
        empty.replaceWith(el);
        return;
    }
    const range = line.doc.createRange();
    range.setStart(first.node, first.offset);
    range.setEnd(last.node, last.offset);
    range.deleteContents();
    range.insertNode(el);
}

// 标记挂载点随正文存在，重画只更新其内容。无标记旧图要允许后加载的 iframe 接管。
export function mountSlots(root, slots, draw, visit) {
    const ids = new Set(slots.map(slot => slot.slotId));
    const mounted = new Map();
    const lines = scanStory(root, source => {
        visit?.(source);
        for (const el of source.root?.querySelectorAll('.st-wbi-slot') ?? []) {
            const id = el.dataset.stWbiSlot;
            if (!ids.has(id) || mounted.has(id)) el.remove();
            else mounted.set(id, el);
        }
    }, [], null, slots.length > 0);
    const markers = [];
    for (const line of lines) {
        for (const match of line.text.matchAll(marker)) {
            if (ids.has(match[1])) markers.push({ line, match });
        }
    }
    for (const { line, match } of markers.reverse()) {
        const id = match[1];
        const el = line.doc.createElement('div');
        el.className = 'st-wbi-slot';
        el.dataset.stWbiMarker = '';
        mounted.get(id)?.remove();
        replaceMarker(line, match, el);
        mounted.set(id, el);
    }
    let fallback;
    const tasks = [];
    slots.forEach((slot, i) => {
        const el = mounted.get(slot.slotId);
        if (el?.hasAttribute('data-st-wbi-marker')) {
            draw(slot, i, el.ownerDocument, el);
            return;
        }
        fallback ??= markers.length ? scanStory(root) : lines;
        const found = locate(fallback, slot.scene);
        const target = found ? domTarget(found) : tailTarget(root);
        // 跳过上次按原文定位的插图，以真正的正文节点为边界。重算位置时不要先拆掉工具栏。
        while (target.before?.matches?.('.st-wbi-slot:not([data-st-wbi-marker])')) {
            target.before = target.before.nextSibling;
        }
        tasks.push({ target, i, el, order: found?.line.order ?? Infinity, end: found?.end ?? 0 });
    });
    tasks.sort((a, b) => b.order - a.order || b.end - a.end || b.i - a.i);
    let next;
    for (const { target, i, el: old, order, end } of tasks) {
        const reuse = old?.ownerDocument === target.doc ? old : undefined;
        if (!reuse) old?.remove();
        const el = draw(slots[i], i, target.doc, reuse);
        if (target.node) {
            const range = target.doc.createRange();
            range.setStart(target.node, target.offset);
            range.collapse(true);
            range.insertNode(el);
        } else {
            // 同一落点从后往前放。位置未变时保留焦点、已展开的操作条和已加载的图片。
            const before = next?.order === order && next.end === end ? next.el : target.before;
            if (el.parentNode !== target.parent || el.nextSibling !== before) target.parent.insertBefore(el, before);
        }
        next = { order, end, el };
    }
}
