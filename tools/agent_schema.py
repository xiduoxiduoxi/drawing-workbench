"""本机 Agent 作业白名单，同时供 /capabilities 使用。"""
import base64
import json
import re

AI_MODES = ('generate', 'prompt', 'follow', 'reverse', 'plan_story', 'illust_draw')
QUERIES = ('state', 'presets', 'history', 'requests', 'resources', 'search', 'inspect', 'files', 'comfy')
PRESET_WRITES = ('preset_create', 'preset_rename', 'preset_delete', 'preset_select')
PRESET_OPTIONS = ('preset', 'model', 'clip', 'clip_type', 'vae', 'sampler', 'scheduler',
                  'steps', 'cfg', 'accel', 'loras', 'add_loras', 'fixed_positive')
EDIT = ('caption', 'replace', 'negative', 'if_revision')
MODES = {
    'plan_story': ('text', 'context', 'count_min', 'count_max', 'characters', 'extra_hint', 'options'),
    'illust_draw': ('text', 'focus', 'context', 'characters', 'extra_hint', 'draw', 'temporary', 'options'),
    'generate': ('requirement', 'options', 'temporary', 'if_revision'),
    'prompt': ('requirement', 'options', 'temporary', 'if_revision'),
    'follow': ('requirement', 'options', 'temporary', 'if_revision', 'draw'),
    'reverse': ('image', 'requirement', 'options', 'temporary', 'if_revision', 'draw'),
    'read': (), 'edit': EDIT + ('requirement',),
    'draw': EDIT + ('options', 'temporary'), 'preview': EDIT + ('options', 'temporary'),
    'state': (), 'presets': (), 'inspect': ('image',), 'comfy': (), 'files': ('query', 'limit', 'offset'),
    'preset_create': ('name', 'options'), 'preset_rename': ('renames',),
    'preset_delete': ('name',), 'preset_select': ('name',),
    'resources': ('kind', 'query', 'limit', 'offset'),
    'search': ('kind', 'query', 'limit', 'offset'),
    'history': ('query', 'limit', 'offset'), 'requests': ('query', 'limit', 'offset'),
}
KINDS = {'resources': ('models', 'loras', 'clips', 'vaes', 'samplers', 'schedulers', 'clip_types'),
         'search': ('moss', 'tags', 'characters')}
OPTIONS = {
    'preset': 'name', 'ai_preset': 'name', 'engine_preset': 'name', 'model': 'unet:… / ckpt:…',
    'clip': 'name', 'clip_type': 'name', 'vae': 'name', 'sampler': 'name', 'scheduler': 'name',
    'width': '256..4096 ×16', 'height': '256..4096 ×16', 'steps': '1..150', 'cfg': '0..30',
    'seed': 'integer / random', 'seed_step': 'integer', 'accel': 'bool',
    'char_lora': '{name,w} / null', 'loras': '[{name,w,c?}]', 'add_loras': '[{name,w,c?}]',
    'fixed_positive': 'text', 'negative': 'final text', 'char_lock': 'text',
    'save_as': 'filename stem', 'subdir': 'folder name',
}
MAX_IMAGE = 8 * 1024 * 1024
MAX_BATCH = 16
MAX_SEED = 2**53 - 1


def capabilities():
    return dict(version=2, modes=MODES, options=OPTIONS, kinds=KINDS, max_batch=MAX_BATCH,
                max_repeat=20, max_image_bytes=MAX_IMAGE, repeat_modes=['generate', 'draw'],
                ai_modes=AI_MODES, default_mode='generate', limit=100, preset_options=PRESET_OPTIONS,
                renames='[[old_name, new_name], ...] (1..256, atomic)',
                required={'generate': ['requirement'], 'prompt': ['requirement'], 'follow': ['requirement'],
                          'plan_story': ['text'], 'illust_draw': ['text', 'focus'],
                          **{mode: [MODES[mode][0]] for mode in PRESET_WRITES},
                          'reverse': ['image'], 'inspect': ['image'], 'resources': ['kind'], 'search': ['kind', 'query']})


def check(ok, key):
    if not ok:
        raise ValueError('invalid_' + key)


def string(s, n=512):
    return isinstance(s, str) and 0 < len(s) <= n and s.strip() and '\x00' not in s


def lora(value, key):
    check(isinstance(value, dict) and string(value.get('name')) and
          not set(value) - ({'name', 'w'} if key == 'char_lora' else {'name', 'w', 'c'}), key)
    for weight in ('w', 'c'):
        x = value.get(weight, 1)
        check(type(x) in (int, float) and -3 <= x <= 3, key)
    value.setdefault('w', 1)


def options(o, mode, repeat, draw):
    check(isinstance(o, dict) and not set(o) - OPTIONS.keys(), 'options')
    if mode == 'plan_story':
        check(set(o).issubset(('ai_preset', 'engine_preset')), 'options')
    if mode == 'preset_create':
        check(set(o).issubset(PRESET_OPTIONS), 'preset_options')
    check(('width' in o) == ('height' in o), 'size')
    for k, v in o.items():
        if k in ('width', 'height'):
            check(type(v) is int and 256 <= v <= 4096 and v % 16 == 0, k)
        elif k in ('seed', 'seed_step'):
            if k == 'seed' and v == 'random':
                continue
            check(type(v) is int and (-MAX_SEED if k == 'seed_step' else 0) <= v <= MAX_SEED, k)
        elif k == 'steps':
            check(type(v) is int and 1 <= v <= 150, k)
        elif k == 'cfg':
            check(type(v) in (int, float) and 0 <= v <= 30, k)
        elif k == 'accel':
            check(type(v) is bool, k)
        elif k == 'char_lora':
            if v is not None:
                lora(v, k)
        elif k in ('loras', 'add_loras'):
            check(isinstance(v, list) and len(v) <= 64, k)
            for item in v:
                lora(item, k)
        elif k in ('fixed_positive', 'negative', 'char_lock'):
            check(isinstance(v, str) and len(v) <= 16000, k)
        elif k in ('save_as', 'subdir'):
            check(draw and string(v, 100) and v.strip(' .') == v and not re.search(r'[<>:"/\\|?*\x00-\x1f]', v), k)
        else:
            check(string(v), k)
            if k == 'model':
                check(re.fullmatch(r'(unet|ckpt):.+', v), k)
            if k in ('ai_preset', 'engine_preset'):
                check(mode in AI_MODES, k)
    if 'seed_step' in o:
        check(type(o.get('seed')) is int and 0 <= o['seed'] + o['seed_step'] * (repeat - 1) <= MAX_SEED, 'seed_step')


def illustration(data, planning):
    def optional(obj, key, limit):
        value = obj.get(key, '')
        check(isinstance(value, str) and len(value) <= limit and '\x00' not in value, key)

    check(string(data.get('text'), 64000), 'text')
    optional(data, 'context', 32000 if planning else 16000)
    optional(data, 'extra_hint', 4000)
    limits = {'traits': 2000, 'outfit': 1000}
    if planning:
        limits['aliases'] = 512
        lo, hi = data.setdefault('count_min', 3), data.setdefault('count_max', 4)
        check(type(lo) is int and 1 <= lo <= 10, 'count_min')
        check(type(hi) is int and lo <= hi <= 10, 'count_max')
    else:
        check(string(data.get('focus'), 8000), 'focus')
        data.setdefault('draw', True)
        data['temporary'] = True
    characters = data.get('characters', [])
    check(isinstance(characters, list) and len(characters) <= (40 if planning else 16), 'characters')
    for item in characters:
        check(isinstance(item, dict) and string(item.get('name'), 128)
              and not set(item) - {'name'} - limits.keys(), 'characters')
        for key, limit in limits.items():
            optional(item, key, limit)


def validate(data):
    check(isinstance(data, dict), 'job')
    mode = data.setdefault('mode', 'generate')
    check(isinstance(mode, str) and mode in MODES, 'mode')
    if set(data) - set(MODES[mode]) - {'mode', 'repeat'}:
        raise ValueError('unknown_field')
    repeat = data.setdefault('repeat', 1)
    check(type(repeat) is int and 1 <= repeat <= (20 if mode in ('generate', 'draw') else 1), 'repeat')
    for k in ('temporary', 'draw'):
        check(type(data.get(k, False)) is bool, k)
    if mode in ('plan_story', 'illust_draw'):
        illustration(data, mode == 'plan_story')
        options(data.get('options', {}), mode, repeat, data.get('draw'))
        return data
    if mode in AI_MODES and mode != 'reverse':
        check(string(data.get('requirement'), 32000), 'requirement')
    for k in ('requirement', 'negative', 'query'):
        v = data.get(k, '')
        check(isinstance(v, str) and len(v) <= (512 if k == 'query' else 32000), k)
    if mode == 'edit':
        check(set(data) & {'caption', 'replace', 'negative', 'requirement'}, 'caption')
    if mode in PRESET_WRITES:
        def valid_name(v):
            return string(v) and v == v.strip() and not re.search(r'[\x00-\x1f]', v)
        if mode == 'preset_rename':
            pairs = data.get('renames')
            check(isinstance(pairs, list) and 1 <= len(pairs) <= 256 and
                  all(isinstance(p, list) and len(p) == 2 and all(map(valid_name, p)) for p in pairs), 'renames')
            check(len({p[0] for p in pairs}) == len(pairs), 'renames')
        else:
            check(valid_name(data.get('name')), 'preset_name')
    if 'if_revision' in data:
        check(string(data['if_revision'], 128), 'revision')
    if 'caption' in data:
        cap = data['caption']
        if isinstance(cap, dict):
            cap = json.dumps(cap, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
        check(string(cap, 64000), 'caption')
        data['caption'] = cap.strip()
    if 'replace' in data:
        pair = data['replace']
        check('caption' not in data and isinstance(pair, list) and len(pair) == 2 and string(pair[0], 64000)
              and isinstance(pair[1], str) and len(pair[1]) <= 64000, 'replace')
    if mode in KINDS:
        check(data.get('kind') in KINDS[mode], 'kind')
    if mode == 'search':
        check(string(data.get('query')), 'query')
    for k, lo, hi in [('limit', 1, 100), ('offset', 0, 50000)]:
        check(type(data.get(k, lo)) is int and lo <= data.get(k, lo) <= hi, k)
    if mode in ('inspect', 'reverse'):
        prefix, _, content = str(data.get('image', '')).partition(',')
        formats = ('png',) if mode == 'inspect' else ('png', 'jpeg', 'webp')
        check(prefix in ['data:image/' + f + ';base64' for f in formats] and content, 'image')
        try:
            check(len(base64.b64decode(content, validate=True)) <= MAX_IMAGE, 'image')
        except ValueError:
            raise ValueError('invalid_image') from None
    options(data.get('options', {}), mode, repeat, mode in ('preview', 'draw', 'generate') or data.get('draw'))
    if mode != 'edit' or 'requirement' in data:
        data['requirement'] = data.get('requirement', '').strip()
    return data
