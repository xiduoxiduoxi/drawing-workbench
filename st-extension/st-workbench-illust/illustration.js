import { requestAI } from './ai.js';

export function resolvePromptMode(mode, ctxPreset, preset) {
  if (mode === 'moss_json' || mode === 'prose') return mode;
  return ctxPreset?.mossJson === true || preset?.comfy?.arch === 'mossSft' || preset?.comfy?.clipType === 'moss_image'
    ? 'moss_json' : 'prose';
}

const visualRules = `Write concrete natural English. Preserve supplied names, identity and series tags and literal in-image lettering. Translate other tags into visual prose. Keep each person's traits, outfit and colors tied to that person. Add no unrelated subjects, props, text or story beats.
Only positive visual phrasing. Omit exclusions (no/not/never/without, rather than, instead of, out of frame). Describe visible contours, where they overlap and the actual crop. Omit hidden anatomy, clothes and props. A rear view shows only visible hair, back and silhouette. Avoid quality tags, artist names, weights (x:1.2), BREAK, underscore tags, tag piles and time sequences.
Use viewer's left/right exclusively. Place asymmetric details on the exact viewer's left or viewer's right, never mixing anatomical and screen directions. Use one stable identifier per person. Keep framing, lights, contacts and gaze consistent.
For each visible character:
- Build, skin tone and texture. Default female proportions: young woman, slender, modest bust, refined facial features, unless the story or traits specify otherwise.
- Hair in one or two short sentences: length, texture, color, flow, styling and parting. For an exposed or parted forehead, anchor center-parted or side-parted hair and an open bare forehead in the overview and describe the sweep from the crown to both sides in detail. Even if tagged, omit bangs, curtain bangs, parted bangs, wispy, front hair and hair between eyes in this case. Specify ornaments and asymmetric locks separately. Use blunt bangs or side-swept bangs only for a real fringe.
- One readable emotion matching the intensity of the contact. Show it in four parts: brow position and eyelids, eye shape with iris color, catchlights and one gaze target, mouth shape and lip tension, and a body echo such as a raised shoulder or tightened fingertips. Describe only visible features.
- Garment layers from inner to outer, cuts, fastenings, patterns, sleeve and hem endpoints, folds and tension at contact points. Describe displaced fabric and visible skin precisely. Show how the key light catches hair, skin and each material.
Build depth with near and far layers, surface textures, edge softness, reflections and cast shadows consistent with the key light. Use blur only when appropriate. Keep simple art and quiet backgrounds simple.`;

const mossRules = `MOSS-Image structured prompt writer
Give each detail one full description. Repeat only short identity, crop, silhouette, parting or contact cues needed to bind fields.
1. summary.meta: one to three lowercase medium categories matching the chosen style. summary.canvas: "single". In summary.caption write two or three compact sentences. Start with supplied name and series tags if present. Establish the medium, line weight and edges, shading or brushwork, dominant colors and accents, key light direction, shadow color and contrast. State the setting, subject count and relationship, defining silhouette, primary clothing or visible state, main action and shot span. Anchor visible parted hair and an open bare forehead here and detail the sweep in character.
2. shot holds spatial facts. Leave colors, surfaces and light to the other fields.
- shot.camera: shot size, exact top and bottom crop landmarks, viewpoint, pitch, camera height and distance. For a full figure state margins above and below.
- shot.composition: placement, share of the frame, visual path, depth order, overlaps, open areas and dominant diagonals. Use visible reference edges where meaningful.
- shot.action: each subject's weight and support, torso and shoulder turn, head angle, readable gaze, visible arm and leg paths, bend direction and endpoints. Limit each person to two simultaneous hand actions. Bind props to the holding hand and direction. Specify exact contacts between participants.
3. items in order, preferably six or fewer:
- character: one per distinct person, with all visible details below. Use a short name. For a partial or POV subject describe only the visible fragment.
- object: important props, shape, scale, orientation, material, position and reflections. Track long props from grip to visible tip.
- text: put exact literal lettering in "text" and describe its carrier, placement, line grouping, type, scale, alignment and color in "caption".
- photo_background: one final entry for the visible environment, layered depth and lighting.
4. Omit bbox for ordinary single subjects, diagonal weapons and backgrounds. Only for multiple subjects, precise lettering or separate objects, use integer [y0,x0,y1,x1] visible extents on the target canvas, origin at center, positive down and right, y0 < y1 and x0 < x1. Only with boxes include "bbox_coord_space":"abs_centralized" and "bbox_format":"yxyx" inside caption.`;

const proseRules = `Write 4–12 connected English sentences. Open with a mandatory 画风句: medium, line weight and edges, shading or brushwork, palette and background treatment. Then establish count and identities, clothing, a single frozen action with exact contacts, expression and gaze, shot span and crop, viewpoint and camera height, spatial layers and light direction. Limit each person to two simultaneous hand actions.`;

function drawMessages(job, chars) {
  const ctx = job.ctxPreset;
  const scene = [job.text, job.focus, job.context, chars].join('\n').toLowerCase();
  const terms = value => String(value || '').toLowerCase().split(/[,，|\n]/).map(t => t.trim()).filter(Boolean);
  const hit = word => scene.includes(word);
  const active = (ctx?.entries || []).filter(e => {
    if (e.enabled === false || !e.content?.trim()) return false;
    if (e.triggerMode !== 'trigger') return true;
    const extra = terms(e.andTriggerWords);
    return terms(e.triggerWords).some(hit) && (!extra.length || extra.some(hit));
  });
  const system = active.filter(e => e.role === 'system').map(e => e.content).join('\n\n');
  const turns = active.filter(e => e.role === 'user' || e.role === 'assistant').map(({ role, content }) => ({ role, content }));
  const moss = job.promptMode === 'moss_json';
  const custom = moss || ctx?.dialect === 'moss'
    ? ctx?.mossPrompt?.trim() || ctx?.defaultPrompt?.trim()
    : ctx?.defaultPrompt?.trim() || ctx?.mossPrompt?.trim();
  const main = ctx?.defaultOn !== false && custom;
  const contract = moss
    ? '{"caption":{"summary":{"meta":["anime illustration"],"canvas":"single","caption":"..."},"shot":{"camera":"...","composition":"...","action":"..."},"items":[{"label":"character","caption":"..."},{"label":"photo_background","caption":"..."}]},"negative":["...","...","...","..."]}'
    : '{"caption":"...","negative":["...","...","...","..."]}';
  const content = [
    ctx?.jailOn !== false && ctx?.jailPrompt?.trim(),
    system && 'User context takes precedence over the following defaults.\n' + system,
    main || [moss ? mossRules : proseRules, visualRules].join('\n\n'),
    '以 <full_floor> 为背景，只画 <target_passage> 的一个瞬间，遵从 <edit_note>。' +
      (job.styleHint?.trim() ? '除非 <edit_note> 或用户上下文另有指定，将 <default_style> 体现于' +
        (moss ? ' summary.meta 和 summary.caption。' : '开篇画风句。') : '') +
      '最终输出约定优先于预设中的交付方式。只输出严格 JSON ' + contract +
      '。caption 用英文，negative 为 4～6 个场景定制的精简英文短语。禁止代码围栏、草稿、工具调用和解释。',
  ].filter(Boolean).join('\n\n');
  return [{ role: 'system', content }, ...turns];
}

function messages(job) {
  const planning = job.mode === 'plan_story';
  const tag = (k, v) => v ? '<' + k + '>\n' + v + '\n</' + k + '>' : '';
  const chars = (job.characters || []).map(c => [
    'name: ' + c.name, c.aliases && 'aliases: ' + c.aliases,
    c.traits && 'traits: ' + c.traits, c.outfit && 'outfit: ' + c.outfit
  ].filter(Boolean).join(' | ')).join('\n');
  const prior = planning ? [{ role: 'system', content:
    '从 <floor_text> 按原文顺序均匀挑选 ' + job.count_min + '～' + job.count_max +
    ' 个最具画面感的不同瞬间。不复述、不续写、不要推演，只输出严格 JSON {"scenes":[{"anchor":"…","excerpt":"…","characters":["…"],"ratio":"3:4"}]}，禁止代码围栏和解释。' +
    '每幕 anchor 逐字抄自该句或段落末尾连续 10～40 字，保留标点，供插图定位。excerpt 只摘录该瞬间的核心原文段落。' +
    'characters 仅列出镜人名，结合 <preceding_context> 消解他/她，优先用 <known_characters> 的准确 name。ratio 仅选 9:16、16:9、1:1、3:4、4:3 之一。'
  }] : drawMessages(job, chars);
  const { width, height } = job.canvas || {};
  const content = [tag('preceding_context', job.context), tag(planning ? 'known_characters' : 'characters', chars),
    tag(planning ? 'floor_text' : 'full_floor', job.text), tag('target_passage', job.focus),
    !planning && tag('default_style', job.styleHint?.trim()),
    !planning && width && height && tag('target_canvas', width + ' × ' + height),
    tag('edit_note', job.extra_hint)].filter(Boolean).join('\n\n');
  return [...prior, { role: 'user', content }];
}

const MOSS_NEG_BASE_EN = [
  'worst quality', 'bad anatomy', 'poorly drawn hands', 'extra digits', 'watermark', 'jpeg artifact'
];
/* 触发词命中就把对应负向剔掉；drop 里中英两份都列，按语言各取所需（互不干扰） */
const MOSS_NEG_DROP = [
  { trig: /无码|无修正|uncensored|no mosaic|no censorship/i,
    drop: ['马赛克', '打码', '遮挡', 'mosaic censoring', 'censored', 'bar censor'] },
  { trig: /裸体|裸露|乳头|乳晕|小穴|nude|naked|topless|nsfw/i,
    drop: ['裸体', '裸露', '乳头', 'nude', 'naked', 'topless', 'nsfw'] },
  { trig: /Q版|chibi/i, drop: ['Q版', 'q版', 'chibi'] },
  /* 结构化正文里明确要画字（items 里的 text 项）：「文字 / 标志」这时不能当负向打自己 */
  { trig: /"label"\s*:\s*"text"/i, drop: ['文字', '标志', 'text', 'logo'] },
  /* 显式半身/近景裁剪图不反压 cropped / out of frame */
  { trig: /framed from|close-up|medium shot|upper body|upper chest|waist up|mid-thigh|bust shot|headshot/i,
    drop: ['被裁切', '出框', 'cropped', 'out of frame'] },
  /* 明确写了景深虚化 / bokeh 的图不反压 blurry */
  { trig: /\bbokeh\b|depth of field|softly blurred|blurred background|out of focus|shallow dof/i,
    drop: ['模糊', 'blurry'] },
  /* 正向明确要齐刘海/斜刘海时，避免误留刘海负向 */
  { trig: /\b(?:blunt|side-swept|heavy|thick)\s+bangs\b/i,
    drop: ['bangs', 'blunt bangs', 'wispy bangs', 'side-swept bangs', 'fringe'] }
];

function mossNegMerge(aiNeg, caption) {
  const pos = caption.toLowerCase();
  const drop = new Set();
  MOSS_NEG_DROP.forEach(r => { if (r.trig.test(pos)) r.drop.forEach(w => drop.add(w.toLowerCase())); });
  // 偏分、正中分和真实刘海按整幅图避让，多人中任一人需要就不能全局压掉。
  const protect = words => words.forEach(word => drop.add(word));
  if (/\b(?:side[ -]?part(?:ed|ing)?|off[ -]cent(?:er|re) part(?:ed|ing)?|parted (?:to|on) (?:one|the) side)\b/i.test(pos))
    protect(['side part', 'side parted', 'side parting', 'side-part', 'side-parted', 'side-parting']);
  if (/\b(?:cent(?:er|re)|middle)[ -]?part(?:ed|ing)?\b/i.test(pos))
    protect(['center part', 'center parted', 'center parting', 'center-parted', 'middle part', 'middle parting']);
  if (/\b(?:wispy|curtain|parted|blunt|side-swept|thick|heavy) bangs\b/i.test(pos))
    protect(['bangs', 'fringe', 'covered forehead', 'wispy bangs', 'curtain bangs', 'parted bangs']);
  if (/\b(?:bangs|fringe)\b/i.test(pos)) protect(['bangs', 'fringe']);
  if (/\b(?:hair|strands?|locks?) between (?:the )?eyes\b/i.test(pos)) protect(['hair between eyes']);
  if (/\b(?:eyelashes|lashes|lash line)\b/i.test(pos)) protect(['eyelashes', 'lashes', 'lash line']);
  if (/\b(?:eyelids?|lid lines?)\b/i.test(pos)) protect(['eyelids', 'eyelid lines', 'lid lines']);
  if (/\b(?:closed eyes|eyes (?:are )?(?:closed|shut))\b/i.test(pos)) protect(['closed eyes']);
  if (/\bmotion blur\b/i.test(pos)) protect(['motion blur', 'blurry']);
  const rawAi = Array.isArray(aiNeg) ? aiNeg : (typeof aiNeg === 'string' ? aiNeg.split(/[,，\n]/) : []);
  const aiToks = [];
  rawAi.forEach(item => {
    String(item == null ? '' : item).split(/[,，\n]/).forEach(part => {
      const t = part.replaceAll('_', ' ').trim();
      if (!t || /[\u4e00-\u9fa5]/.test(t)) return;
      aiToks.push(t);
    });
  });
  const merged = aiToks.concat(MOSS_NEG_BASE_EN);
  const out = [], seen = new Set();
  merged.forEach(t => {
    const k = t.toLowerCase();
    const canon = k === 'jpeg artifacts' ? 'jpeg artifact' : k;
    if (!k || seen.has(canon) || drop.has(k) || drop.has(canon)) return;
    seen.add(canon);
    out.push(t);
  });
  return out;
}

export function composeNegative(fixed, negative, caption) {
  const prefix = fixed?.negOn === false ? [] : String(fixed?.neg || '').split(/[,，\n]/);
  const seen = new Set();
  return [...prefix, ...mossNegMerge(negative, caption)].map(t => t.trim()).filter(t => {
    const key = t.toLowerCase().replaceAll('_', ' ').replace(/\s+/g, ' ').replace(/^jpeg artifacts$/, 'jpeg artifact');
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).join(', ');
}

// 忽略解释文字和字符串里的括号。修复常见的代码围栏、尾逗号、裸键和断行。
function readJSON(text) {
  const start = text.search(/[\[{]/);
  if (start < 0) return null;
  let quote = false, escape = false, raw = '';
  const stack = [];
  for (const ch of text.slice(start)) {
    if (escape) escape = false;
    else if (quote && ch === '\\') escape = true;
    else if (ch === '"') quote = !quote;
    else if (!quote) {
      if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
      if (ch === '}' || ch === ']') stack.pop();
    }
    raw += quote && /[\r\n\t]/.test(ch) ? ' ' : ch;
    if (!stack.length) break;
  }
  if (!quote) raw += stack.reverse().join('');
  try { return JSON.parse(raw); } catch {
    const repaired = raw.replace(/([,{]\s*)(\w+)\s*:/g, '$1"$2":')
      .replace(/,\s*([}\]])/g, '$1').replace(/[“”]/g, '"')
      .replace(/'((?:\\.|[^'\\])*)'(?=\s*[:,}\]])/g, (_, v) => JSON.stringify(v.replaceAll("\\'", "'")));
    try { return JSON.parse(repaired); } catch { return null; }
  }
}

const labels = ['character', 'object', 'text', 'photo_background'];
const clean = value => typeof value === 'string' ? value.trim() : '';

function itemLabel(item, caption) {
  const label = clean(item.label).toLowerCase(), type = clean(item.type).toLowerCase();
  if (labels.includes(label) && label !== 'character') return label;
  if (labels.includes(type)) return type;
  if (label === 'character') return label;
  if (clean(item.text)) return 'text';
  const hints = [label, type];
  if (hints.some(x => /^(background|backdrop|bg|scene|environment|背景)$/.test(x))) return 'photo_background';
  if (hints.some(x => /^(person|human|male_character|female_character|角色|人物)$/.test(x))) return 'character';
  if (hints.some(x => /^(prop|item|道具|物件)$/.test(x))) return 'object';
  const head = caption.split(/[.,;:，。；：]|\b(?:held by|worn by|behind|against|in front of)\b/i, 1)[0];
  const scene = head.search(/\b(?:background|backdrop|landscape|scenery|environment|skyline|sky(?![ -]blue)|mountains?)\b|背景|远景|天空|山峦/i);
  const person = head.search(/\b(?:character|person|woman|man|girl|boy|nurse|figure|hair|eyes|wears|wearing)\b|人物|女子|男子|少女|青年|护士/i);
  if (scene >= 0 && (person < 0 || scene < person)) return 'photo_background';
  return person >= 0 ? 'character' : 'object';
}

// Match Workbench's tolerant layout reader. Rebuild the root so delivery fields
// (negative, reply, size, etc.) can never become part of the positive prompt.
function normalizeMoss(source) {
  const items = [];
  for (const item of Array.isArray(source?.items) ? source.items : [source?.items]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const caption = clean(item.caption) || clean(item.meta) || clean(item.desc) || clean(item.text);
    if (!caption) continue;
    const label = itemLabel(item, caption);
    const result = { label, caption };
    if (label === 'text') {
      if (!clean(item.text)) continue;
      result.text = item.text;
    }
    const b = item.bbox;
    if (label !== 'photo_background' && Array.isArray(b) && b.length === 4 &&
        b.every(v => (typeof v === 'number' || clean(v)) && Number.isFinite(+v)) &&
        +b[0] < +b[2] && +b[1] < +b[3]) result.bbox = b.map(Number);
    items.push(result);
  }
  if (!items.length) return '';
  const summary = source.summary && typeof source.summary === 'object' && !Array.isArray(source.summary)
    ? { ...source.summary } : {};
  summary.caption = clean(summary.caption) || clean(summary.text) || clean(summary.desc) ||
    clean(summary.description) || clean(source.caption) || items.map(it => it.caption).join(' ');
  const doc = { summary };
  const shot = source.shot;
  if (['camera', 'composition', 'action'].some(k => clean(shot?.[k]))) doc.shot = shot;
  doc.items = items;
  if (items.some(it => it.bbox)) {
    doc.bbox_coord_space = 'abs_centralized';
    doc.bbox_format = 'yxyx';
  }
  return JSON.stringify(doc);
}

export function parseIllustration(job, raw) {
  if (typeof raw !== 'string') raw = JSON.stringify(raw ?? '');
  const text = raw.replace(/<(think(?:ing)?|draft)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '')
    .replace(/^[\s\S]*?<\/(?:think(?:ing)?|draft)>/i, '').trim()
    .replace(/^\x60{3}(?:json|text|plaintext|english)?\s*|\s*\x60{3}$/gi, '').trim();
  const parsed = readJSON(text);
  const data = parsed?.args ?? parsed;
  if (job.mode === 'plan_story') {
    const rows = Array.isArray(data) ? data : data?.scenes;
    const scenes = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (typeof row?.anchor !== 'string' || typeof row.excerpt !== 'string') continue;
      const anchor = row.anchor.trim(), excerpt = row.excerpt.trim();
      if (!anchor || !excerpt || scenes.some(x => x.anchor === anchor)) continue;
      const characters = Array.isArray(row.characters) ? row.characters.filter(x => typeof x === 'string') : [];
      scenes.push({ anchor, excerpt, characters, ratio: row.ratio });
      if (scenes.length === job.count_max) break;
    }
    if (!scenes.length) throw new Error(raw || 'invalid_scenes');
    return { scenes };
  }
  const [prose, neg] = text.split(/(?:^|\n)\s*(?:negative(?: prompt)?|负向词?)\s*[:：]\s*/i);
  let value = data?.items ? data : data?.caption;
  if (data === null) value = prose.replace(/^(?:caption|positive(?: prompt)?)\s*[:：]\s*/i, '');
  if (typeof value === 'string' && value.includes('{')) value = readJSON(value);
  const caption = typeof value === 'string' ? value.trim() : normalizeMoss(value);
  if (!caption || /^\[|^(?:null|undefined|true|false)$/i.test(caption) || !/\p{L}/u.test(caption)) {
    throw new Error(raw || 'invalid_caption');
  }
  return { caption, negative: data?.negative ?? value?.negative ?? neg ?? [] };
}

export async function illustrate(ctx, settings, job, signal) {
  const maxTokens = job.mode === 'plan_story' ? 8192 : job.promptMode === 'moss_json' ? 6144 : 4096;
  return requestAI(ctx, settings, messages(job), maxTokens, signal, raw => parseIllustration(job, raw));
}
