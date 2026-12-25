"""本机工作台 Agent 命令行，标准输出始终是 JSON。"""
import argparse
import base64
import json
from pathlib import Path
import sys
import time
import urllib.error
import urllib.request

if __package__:
    from .agent_schema import KINDS, MAX_IMAGE
else:
    from agent_schema import KINDS, MAX_IMAGE


def read_text(file):
    if file == '-':
        return sys.stdin.buffer.read().decode('utf-8-sig')
    return Path(file).read_text(encoding='utf-8-sig')


def build_job(a, parser):
    job = {}
    if a.repeat is not None:
        job['repeat'] = a.repeat
    if a.temporary:
        job['temporary'] = True
    for key in ('if_revision', 'query', 'limit', 'offset', 'replace'):
        value = getattr(a, key)
        if value is not None:
            job[key] = value
    if a.caption_file is not None:
        job['caption'] = read_text(a.caption_file)
    elif a.set_caption is not None:
        job['caption'] = a.set_caption
    if a.set_negative is not None:
        job['negative'] = a.set_negative
    opts = {}
    if a.options:
        opts = json.loads(a.options if a.options.lstrip().startswith('{') else read_text(a.options))
        if not isinstance(opts, dict):
            parser.error('--options 需要 JSON 对象')
    for key in ('seed', 'seed_step', 'steps', 'cfg', 'sampler', 'scheduler', 'preset', 'ai_preset',
                'engine_preset', 'model', 'negative', 'fixed_positive', 'char_lock', 'save_as', 'subdir'):
        value = getattr(a, key)
        if value is not None:
            opts[key] = int(value) if key == 'seed' and value != 'random' else value
    if a.size:
        opts['width'], opts['height'] = map(int, a.size.lower().replace('×', 'x').split('x'))
    if a.lora:
        opts['add_loras'] = [dict(name=name, w=float(w)) for name, w in a.lora]
    if a.char_lora:
        opts['char_lora'] = dict(name=a.char_lora[0], w=float(a.char_lora[1]))
    if a.no_char_lora:
        opts['char_lora'] = None
    if opts:
        job['options'] = opts
    if a.requirement is not None:
        job['requirement'] = a.requirement
    if a.action:
        job['mode'] = a.action
    if a.rename_preset:
        job.update(mode='preset_rename', renames=a.rename_preset)
    for verb in ('create', 'delete', 'select'):
        name = getattr(a, verb + '_preset')
        if name is not None:
            job.update(mode='preset_' + verb, name=name)
    if a.resources or a.search:
        job.update(mode='resources' if a.resources else 'search', kind=a.resources or a.search)
    if a.follow is not None or a.set_requirement is not None:
        if a.requirement is not None:
            parser.error('请只传一种需求')
        job.update(mode='follow' if a.follow is not None else 'edit',
                   requirement=a.follow if a.follow is not None else a.set_requirement)
    if a.inspect or a.reverse:
        f = Path(a.inspect or a.reverse)
        mime = {'.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp'}.get(f.suffix.lower())
        if not mime or f.stat().st_size > MAX_IMAGE:
            parser.error('图片需要 PNG/JPEG/WebP 格式且不超过 8 MiB')
        image = 'data:image/' + mime + ';base64,' + base64.b64encode(f.read_bytes()).decode('ascii')
        job.update(mode='inspect' if a.inspect else 'reverse', image=image)
    if a.draw:
        if job.get('mode') in ('follow', 'reverse'):
            job['draw'] = True
        elif 'mode' in job:
            parser.error('--draw 仅用于直接出图、追问或反推')
        else:
            job['mode'] = 'draw'
    if 'mode' not in job and {'caption', 'negative', 'replace'} & job.keys():
        job['mode'] = 'edit'
    if a.job or a.batch:
        if job:
            parser.error('单任务或批量文件中已包含完整参数，请勿混用绘图选项')
        data = json.loads(read_text(a.job or a.batch))
        if a.batch and isinstance(data, list):
            data = {'jobs': data}
        if not isinstance(data, dict):
            parser.error('需要 JSON 对象或任务数组')
        return data
    return job


def main():
    parser = argparse.ArgumentParser(description='通过已打开的工作台查询、写词、改正文或生图')
    parser.add_argument('requirement', nargs='?', help='绘图需求或反推补充说明')
    parser.add_argument('--port', type=int, default=8199)
    mode = parser.add_mutually_exclusive_group()
    for flag in ('status', 'jobs', 'capabilities'):
        mode.add_argument('--' + flag, dest='view', action='store_const', const=flag)
    for flag in ('get', 'wait', 'cancel'):
        mode.add_argument('--' + flag, metavar='ID')
    mode.add_argument('--submit', action='store_true', help='只提交，不等待')
    action = parser.add_mutually_exclusive_group()
    for flag in ('read-caption', 'prompt-only', 'preview', 'state', 'presets', 'history', 'requests', 'files', 'comfy'):
        action.add_argument('--' + flag, dest='action', action='store_const', const=flag.split('-')[0])
    for name, choices in KINDS.items():
        action.add_argument('--' + name, choices=choices)
    for flag in ('job', 'batch', 'inspect', 'reverse'):
        action.add_argument('--' + flag, metavar='FILE')
    action.add_argument('--follow', metavar='TEXT', help='基于当前正文追问改稿')
    action.add_argument('--set-requirement', metavar='TEXT', help='只编辑需求框')
    action.add_argument('--rename-preset', nargs=2, action='append', metavar=('OLD', 'NEW'),
                        help='改名生图预设。可重复，全部校验通过才保存')
    action.add_argument('--create-preset', metavar='NAME', help='从当前或 --preset 指定的生图预设新建')
    action.add_argument('--delete-preset', metavar='NAME', help='删除指定生图预设')
    action.add_argument('--select-preset', metavar='NAME', help='切换当前生图预设')
    source = parser.add_mutually_exclusive_group()
    source.add_argument('--set-caption', metavar='TEXT')
    source.add_argument('--caption-file', metavar='FILE', help='UTF-8 正文，- 表示标准输入')
    source.add_argument('--replace', nargs=2, metavar=('OLD', 'NEW'), help='仅替换唯一匹配')
    parser.add_argument('--draw', action='store_true', help='用正文出图，或在追问、反推之后出图')
    parser.add_argument('--temporary', action='store_true', help='本次使用，不写回正文')
    parser.add_argument('--options', help='临时参数，JSON 对象或文件名')
    parser.add_argument('--set-negative', help='写入可编辑负向词')
    parser.add_argument('--negative', help='仅本次覆盖最终负向词')
    parser.add_argument('--size', help='宽x高，例如 720x1280')
    parser.add_argument('--seed', help='整数或 random')
    for flag in ('if-revision', 'preset', 'ai-preset', 'engine-preset', 'model', 'sampler', 'scheduler',
                 'fixed-positive', 'char-lock', 'save-as', 'subdir', 'query'):
        parser.add_argument('--' + flag)
    for flag in ('limit', 'offset', 'repeat', 'seed-step', 'steps'):
        parser.add_argument('--' + flag, type=int)
    parser.add_argument('--cfg', type=float)
    parser.add_argument('--lora', nargs=2, action='append', metavar=('NAME', 'WEIGHT'), help='追加，可重复')
    role = parser.add_mutually_exclusive_group()
    role.add_argument('--char-lora', nargs=2, metavar=('NAME', 'WEIGHT'))
    role.add_argument('--no-char-lora', action='store_true')
    a = parser.parse_args()
    try:
        job = build_job(a, parser)
    except (ValueError, OSError) as e:
        parser.error(str(e))
    if (a.view or a.get or a.wait or a.cancel) and job:
        parser.error('查询或取消不能同时提交绘图操作')
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def call(path, data=None):
        req = urllib.request.Request(f'http://127.0.0.1:{a.port}/api/agent/' + path,
                                     data=None if data is None else json.dumps(data, ensure_ascii=False).encode(),
                                     headers={'Content-Type': 'application/json'})
        try:
            with opener.open(req, timeout=20) as response:
                return json.load(response)
        except urllib.error.HTTPError as e:
            raise SystemExit(e.read().decode('utf-8', 'replace')) from None
        except OSError as e:
            raise SystemExit(str(e)) from None

    failed = False
    if a.view:
        result = call(a.view)
    elif a.get:
        result = call('jobs/' + a.get)
    elif a.cancel:
        result = call('jobs/' + a.cancel + '/cancel', {})
    else:
        if not (job or a.wait):
            parser.error('缺少绘图需求或操作')
        result = call('jobs/' + a.wait) if a.wait else call('batch' if a.batch else 'jobs', job)
        if not a.submit:
            jobs = result['jobs'] if a.batch else [result]
            print(' '.join(item['id'] for item in jobs), file=sys.stderr, flush=True)
            try:
                for i, item in enumerate(jobs):
                    while item['status'] in ('queued', 'prompt', 'caption', 'image', 'cancelling'):
                        time.sleep(0.15 if item['status'] in ('queued', 'caption') else 1)
                        item = jobs[i] = call('jobs/' + item['id'])
            except KeyboardInterrupt:
                jobs = [call('jobs/' + item['id'] + '/cancel', {}) for item in jobs]
            failed = any(item['status'] != 'done' for item in jobs)
            result = {'jobs': jobs} if a.batch else jobs[0]
    print(json.dumps(result, ensure_ascii=False))
    return int(failed)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    sys.exit(main())
