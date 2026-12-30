import { afterEach, describe, expect, it } from 'vitest';
import { extractStoryText, collectFloorContext, fuzzyMatchAnchor, findDomAnchorTarget,
    findStoryOffset, insertMarkers, stripMarkers, mountSlots } from '../../st-extension/st-workbench-illust/matcher.js';

describe('story extraction', () => {
    it('strips hidden regions before choosing the story, including orphan end tags', () => {
        const raw = '内部推演</think><think>忽略</think><!--说明--><style>p{}</style>'
            + '<thinking>草稿</thinking><script type="text/javascript">unsafe</script><p>正文</p>';
        expect(extractStoryText(raw)).toBe('正文');
        expect(extractStoryText('a<think>unfinished')).toBe('a');
    });
    it('selects all tagged blocks, with a safe fallback', () => {
        const raw = '前言<now_plot> 第一段 </now_plot>注释<now_plot id="b">第二<br>段</now_plot>';
        for (const extractTag of ['now_plot', '<now_plot>']) {
            expect(extractStoryText(raw, { extractTag })).toBe('第一段\n\n第二\n段');
            expect(extractStoryText('<think>1</think>整楼', { extractTag })).toBe('整楼');
        }
        expect(extractStoryText('正文', { extractTag: '.*[' })).toBe('正文');
    });
    it('collects earlier non-system messages in order, clamps depth and length', () => {
        const chat = Array.from({ length: 8 }, (_, i) => ({ name: '甲', mes: 'outside<x>' + i + '</x>', is_system: i === 6 }));
        expect(collectFloorContext(chat, 7, undefined, { extractTag: 'x' })).toBe('[甲]: 4\n\n[甲]: 5');
        expect(collectFloorContext(chat, 7, 0)).toBe('');
        expect(collectFloorContext(chat, 7, 10).match(/\[甲\]/g)).toHaveLength(5);
        expect(collectFloorContext([{ name: '长', mes: 'x'.repeat(50000) }], 1)).toHaveLength(16000);
    });
});

it('never advances past an unknown story boundary while looking for adjacent closing tags', () => {
    const raw = '<div><content><span>月光洒下来。</span></content></div>';
    const scene = { anchor: '月光洒下来。' };
    expect(findStoryOffset(raw, scene, { extractTag: 'now_plot' })).toBe(raw.indexOf('</content>'));
    expect(findStoryOffset('<story>正文</story>', { anchor: '错误' })).toBeNull();
});

it('uses the final line inside a multiline block, ignores hidden nodes and visits the root shadow tree', () => {
    const root = document.createElement('div');
    const shadow = root.attachShadow({ mode: 'open' });
    root.innerHTML = '<p>末句。</p>';
    shadow.innerHTML = '<p aria-hidden="true">末句。</p><style>div{white-space:pre-wrap}</style>'
        + '<textarea>末句。</textarea><div><i style="display:none">末句。</i>开头。\n中间。\n末句。</div>';
    const flow = shadow.querySelector('div');
    expect(findDomAnchorTarget(root, '中间。')).toMatchObject({ node: flow.lastChild, offset: 7 });
    expect(findDomAnchorTarget(root, '末句。')).toEqual({ parent: flow, before: null, doc: document, iframe: null });
});

describe('anchors', () => {
    it('uses exact offsets, normalized punctuation and sentence similarity', () => {
        const text = '风停了。她转过身来，轻轻推开了那扇蓝色的门。';
        expect(fuzzyMatchAnchor(text, '风停了')).toEqual({ start: 0, end: 3, matchedText: '风停了', score: 1 });
        const normalized = fuzzyMatchAnchor(text, '转过身来 轻轻');
        expect(text.slice(normalized.start, normalized.end)).toBe('转过身来，轻轻');
        expect(fuzzyMatchAnchor(text, '轻轻推开了那扇红色的门').score).toBeGreaterThan(.5);
        expect(fuzzyMatchAnchor(text, '一片空白的花园')).toBeNull();
        expect(fuzzyMatchAnchor(text, '轻轻推开了那扇红色的门', .95)).toBeNull();
        expect(fuzzyMatchAnchor(text, '')).toBeNull();
    });
    it('skips reasoning, hidden controls, and existing slots, preserving inline markup', () => {
        const el = document.createElement('div');
        el.innerHTML = '<details>她推开那扇蓝色的门</details><div class="mes_reasoning">她推开那扇蓝色的门</div>'
            + '<div class="st-wbi-slot">她推开那扇蓝色的门</div><button>她推开那扇蓝色的门</button>'
            + '<script>她推开那扇蓝色的门</script><style>她推开那扇蓝色的门</style>'
            + '<p>她推开<b>那扇</b>蓝色的门。</p><p id="next">天光乍现</p>';
        const target = findDomAnchorTarget(el, '她推开那扇蓝色的门');
        expect(target.before.id).toBe('next');
        const slot = document.createElement('div');
        slot.className = 'st-wbi-slot';
        target.parent.insertBefore(slot, target.before);
        expect(findDomAnchorTarget(el, '她推开那扇蓝色的门').before).toBe(slot);
        expect(el.querySelector('b').parentElement.tagName).toBe('P');
    });
    it('anchors at a line break or block and appends unknown anchors at the end', () => {
        const el = document.createElement('div');
        el.innerHTML = '第一行<br>第二行<div>第三行</div><p>第四行</p>';
        expect(findDomAnchorTarget(el, '第一行').before.nodeValue).toBe('第二行');
        expect(findDomAnchorTarget(el, '第三行').before.tagName).toBe('P');
        expect(findDomAnchorTarget(el, '未知')).toEqual({ parent: el, before: null, doc: document, iframe: null });
    });
});

describe('same-origin story frames', () => {
    afterEach(() => document.body.replaceChildren());
    function story(...stories) {
        const el = document.createElement('div');
        el.className = 'mes_text';
        el.innerHTML = '<p></p>' + stories.map(() => '<div class="TH-render"><iframe srcdoc=""></iframe></div>').join('');
        document.body.append(el);
        const frames = [...el.querySelectorAll('iframe')];
        frames.forEach((frame, i) => { frame.contentDocument.body.innerHTML = stories[i]; });
        return { el, frames };
    }

    it('returns the actual document, paragraph and block boundaries in a srcdoc story', () => {
        const { el, frames: [iframe] } = story('<section><p>风吹过<b>蓝色</b>的屋顶。</p><div>她推开门。</div></section>');
        const doc = iframe.contentDocument;
        const parent = doc.querySelector('section');
        expect(findDomAnchorTarget(el, '风吹过蓝色的屋顶。')).toEqual({ parent, before: parent.lastChild, doc, iframe });
        expect(findDomAnchorTarget(el, '她推开门。')).toEqual({ parent, before: null, doc, iframe });
        expect(findDomAnchorTarget(el, '没有对应段落')).toEqual({ parent: el, before: null, doc: document, iframe: null });
    });

    it('selects the highest score across documents and keeps an exact outer match', () => {
        const needle = '晚霞照亮了青色的屋顶。';
        const { el, frames: [first, second] } = story('<p>晚霞照亮了青色的屋顶</p>', '<p>' + needle + '</p>');
        const p = el.querySelector('p');
        p.textContent = '晚霞照亮了红色的屋顶。';
        expect(findDomAnchorTarget(el, needle).iframe).toBe(second);
        second.hidden = true;
        expect(findDomAnchorTarget(el, needle).iframe).toBe(first);
        p.textContent = needle;
        expect(findDomAnchorTarget(el, needle)).toEqual({ parent: el, before: p.nextSibling, doc: document, iframe: null });
    });

    it('ignores hidden and unreadable frames without touching sandbox permissions', () => {
        const { el, frames: [a, b, c, d] } = story(...Array(4).fill('<p>目标正文</p>'));
        a.hidden = true;
        b.style.display = 'none';
        c.setAttribute('sandbox', '');
        Object.defineProperty(c, 'contentDocument', { get() { throw new DOMException('blocked', 'SecurityError'); } });
        Object.defineProperty(d, 'contentDocument', { value: null });
        expect(findDomAnchorTarget(el, '目标正文')).toEqual({ parent: el, before: null, doc: document, iframe: null });
        expect(c.getAttribute('sandbox')).toBe('');
    });
});

it('keeps anchors stable when the preceding scene failed and the footer is mounted', () => {
    const text = document.createElement('div');
    text.innerHTML = '<div class="st-wbi-slot"><div class="st-wbi-error">风暴结束。</div></div>'
        + '<p>风暴结束。</p><p>天晴。</p><div class="st-wbi-footer">风暴结束。</div>';
    expect(findDomAnchorTarget(text, '风暴结束。').before.textContent).toBe('天晴。');
    expect(findDomAnchorTarget(text, '天晴。').before).toBe(text.lastChild);
});

describe('原文范围和插图落点', () => {
    const slot = (anchor, slotId = 'a1B2c3D4', excerpt = '') => ({ slotId, scene: { anchor, excerpt } });
    const mark = '[wbi-img:a1B2c3D4]';
    it('retains sibling images in order at a shared anchor and relocates them when the story moves', () => {
        const root = document.createElement('div');
        root.innerHTML = '<p>微风吹过。</p><p>灯亮了。</p>';
        const slots = [slot('微风'), slot('吹过', '00000002')];
        const render = () => mountSlots(root, slots, (item, i, doc, el = doc.createElement('div')) => {
            el.className = 'st-wbi-slot';
            el.dataset.stWbiSlot = item.slotId;
            return el;
        });
        render();
        const [a, b] = root.querySelectorAll('.st-wbi-slot');
        expect([a.dataset.stWbiSlot, b.dataset.stWbiSlot]).toEqual(slots.map(s => s.slotId));
        const observer = new MutationObserver(() => {});
        observer.observe(root, { childList: true });
        render();
        expect(observer.takeRecords()).toHaveLength(0);
        observer.disconnect();
        root.append(root.firstElementChild);
        render();
        expect(root.lastElementChild).toBe(b);
        expect(b.previousElementSibling).toBe(a);
        expect(a.previousElementSibling.textContent).toBe('微风吹过。');
    });
    it('leaves Tavern Helper source code untouched and mounts only against visible story text', () => {
        const root = document.createElement('div');
        root.innerHTML = '<pre><code>&lt;!DOCTYPE html&gt;\n&lt;p&gt;源码段落&lt;/p&gt;\n' + mark + '</code></pre>'
            + '<span class="TH-collapse-code-block-button">正文</span><p>正文</p><p>尾声</p>';
        const code = root.querySelector('code');
        const source = code.textContent;
        const image = document.createElement('div');
        image.className = 'st-wbi-slot';
        expect(findDomAnchorTarget(root, '源码段落')).toMatchObject({ parent: root, before: null });
        mountSlots(root, [slot('正文')], () => image);
        expect(code.textContent).toBe(source);
        expect(root.querySelector('pre code')).toBe(code);
        expect(root.querySelector('p + .st-wbi-slot')).toBe(image);
    });
    it('preserves paragraph breaks when stripping both current and legacy markers', () => {
        const raw = 'A\n\nB';
        const marked = insertMarkers(raw, [slot('A')]);
        expect(marked).toBe('A\n\n' + mark + '\n\nB');
        expect(stripMarkers(marked)).toBe(raw);
        expect(stripMarkers('A\n' + mark + '\n\nB')).toBe(raw);
    });
    it.each(['draft', 'scene_time', 'DiceCheck', 'pic', 'action', 'update'])(
        'excludes 创世回廊6.2 <%s> metadata from extraction and anchor matching', tag => {
            const raw = '<' + tag + '>隐藏线索</' + tag + '><p>风停了。</p>';
            expect(extractStoryText(raw)).toBe('风停了。');
            expect(findStoryOffset(raw, { anchor: '隐藏线索' })).toBeNull();
            expect(insertMarkers(raw, [slot('隐藏线索')])).toBe(raw);
        });
    it('chooses the first available tag in configuration order and excludes nested metadata', () => {
        const raw = '<think><now_plot>草稿</now_plot></think><content>正文</content><story>另一段</story>';
        for (const extractTag of ['now_plot, content', 'now_plot|CONTENT story', '<now_plot>，<content>']) {
            expect(extractStoryText(raw, { extractTag })).toBe('正文');
            expect(insertMarkers(raw, [slot('正文')], { extractTag })).toContain('正文\n' + mark + '\n</content>');
        }
        expect(extractStoryText(raw, { extractTag: 'story content' })).toBe('另一段');
    });
    it('excludes all non-story regions from both extraction and raw insertion on a different card', () => {
        const tags = ['think', 'thinking', 'thought', 'script', 'style', 'UpdateVariable',
            'variables', 'status', 'status_block', 'summary', 'memory', 'details'];
        const raw = tags.map(tag => '<' + tag + ' title=">">不可见</' + tag + '>').join('')
            + '<!--不可见--><details><details>不可见</details>不可见</details>'
            + '\x60\x60\x60html\n不可见\n\x60\x60\x60\n正文' + mark;
        const options = { extractTag: 'now_plot, content' };
        expect(extractStoryText(raw, options)).toBe('正文');
        expect(findStoryOffset(raw, slot('不可见').scene, options)).toBeNull();
        expect(collectFloorContext([{ mes: raw }], 1, 1, options)).toBe('[]: 正文');
    });
    it.each(['', '\n', '\n\n', '\n\n\n', '\r\n', '\r\n\r\n', '  \n', '<br/>', '</p><p>'])(
        'round-trips original boundaries %j including two slots at the same position', separator => {
            const raw = '鸟儿飞过。' + separator + '她抬起头。';
            const slots = [slot('她抬起头', '00000002'), slot('鸟儿'), slot('飞过', '00000003')];
            const text = insertMarkers(raw, slots);
            expect(text.match(/wbi-img:/g)).toHaveLength(3);
            expect(text.indexOf(mark)).toBeLessThan(text.indexOf('00000003'));
            expect(text.indexOf('00000003')).toBeLessThan(text.indexOf('她抬起头'));
            expect(stripMarkers(text)).toBe(raw);
            const partial = stripMarkers(text, new Set(['a1B2c3D4']));
            expect(partial).not.toContain(mark);
            expect(stripMarkers(partial)).toBe(raw);
            expect(insertMarkers(text, slots)).toBe(text);
        });
    it('preserves inline tags, quoted attributes, emoji and the enclosing story wrapper', () => {
        const html = '<now_plot data-t="她推开了门。"><p>🌸她<span title="a > b">推<em>开</em></span>了<q>门。</q></p>';
        const raw = '她推开了门。' + html + '</now_plot><status>门。</status>';
        const options = { extractTag: 'now_plot' };
        const { scene } = slot('她推开了');
        expect(findStoryOffset(raw, scene, options)).toBe(('她推开了门。' + html).length);
        expect(insertMarkers(raw, [slot(scene.anchor)], options)).toBe(raw.replace('</now_plot>', '\n' + mark + '\n</now_plot>'));
        expect(findStoryOffset(raw, slot('a > b').scene, options)).toBeNull();
        expect(insertMarkers('<content><em>她抬头。</em></content>', [slot('她抬头')]))
            .toBe('<content><em>她抬头。</em>\n' + mark + '\n</content>');
    });
    it('prefers exact, then normalized, then fuzzy, then the last excerpt sentence and skips weak guesses', () => {
        const raw = '她轻轻推开了那扇红色的木门。\n她轻轻推开了，那扇蓝色的木门。\n她轻轻推开了那扇蓝色的木门。风停了。';
        const marked = anchor => insertMarkers(raw, [slot(anchor)]);
        expect(marked('她轻轻推开了那扇蓝色的木门')).toContain('木门。\n' + mark + '\n风停了。');
        expect(marked('她 轻轻推开了 那扇蓝色的木门')).toContain(mark + '\n她轻轻推开了那扇蓝色');
        expect(marked('她轻轻推开了那扇红色的大门。')).toContain(mark + '\n她轻轻推开了，');
        expect(insertMarkers(raw, [slot('不存在', 'a1B2c3D4', '无关文字。风停了。')])).toContain('风停了。\n\n' + mark);
        expect(marked('大雨倾盆而下。')).toBe(raw);
        expect(insertMarkers(raw, [slot('风停了')], { insertInText: false })).toBe(raw);
        expect(stripMarkers('内容 [wbi-img:not_an_id]')).toBe('内容 [wbi-img:not_an_id]');
    });
});
