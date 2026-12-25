"""Local-only workbench adapter for the signed-in Codex CLI."""
import base64
import functools
import json
import os
from pathlib import Path
import re
import select
import shutil
import subprocess
import tempfile
import threading
import urllib.request


_SLOTS = threading.BoundedSemaphore(3)
_HIDDEN = getattr(subprocess, 'CREATE_NO_WINDOW', 0)


@functools.lru_cache(maxsize=1)
def executable():
    # An Explorer-launched .bat may not inherit the Codex desktop app's PATH.
    exe = shutil.which('codex.exe' if os.name == 'nt' else 'codex')
    if exe and not Path(exe).resolve().is_relative_to(Path(__file__).resolve().parents[1]):
        return exe
    if os.name == 'nt':
        ps = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
        cmd = '(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation'
        r = subprocess.run([str(ps), '-NoProfile', '-NonInteractive', '-Command', cmd],
                           capture_output=True, timeout=12, creationflags=_HIDDEN)
        root = Path(os.fsdecode(r.stdout).strip())
        exe = root / 'app/resources/codex.exe'
        if root.is_absolute() and exe.is_file():
            return str(exe)
    raise RuntimeError('未找到本机 Codex CLI')


def _environment():
    # Do not inherit a parent chat, API credentials or a custom OpenAI endpoint.
    env = {k: v for k, v in os.environ.items()
           if k == 'CODEX_HOME' or not k.startswith(('OPENAI_', 'CODEX_'))}
    proxy = urllib.request.getproxies().get('https')
    if proxy:
        env['HTTPS_PROXY'] = proxy
    return env


def _invoke(args, cwd, env, timeout=15):
    return subprocess.run([executable(), *args], cwd=cwd, env=env, capture_output=True,
                          stdin=subprocess.DEVNULL, timeout=timeout, creationflags=_HIDDEN)


def _chat(data, folder, env, conn):
    prompt, images = data.get('prompt'), data.get('images', [])
    model, effort = data.get('model', ''), data.get('effort', 'auto')
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 1000000:
        raise ValueError('invalid_prompt')
    if not isinstance(images, list) or len(images) > 16:
        raise ValueError('invalid_images')
    if not isinstance(model, str) or (model and not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}', model)):
        raise ValueError('invalid_model')
    if effort not in ('auto', 'low', 'medium', 'high'):
        raise ValueError('invalid_effort')
    argv = [executable(), 'exec', '--ignore-user-config', '--ephemeral', '--no-subagents',
            '--skip-git-repo-check', '--sandbox', 'read-only', '--json',
            '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0',
            '-c', 'approval_policy="never"', '-c', 'forced_login_method="chatgpt"']
    for feature in ('apps', 'plugins', 'shell_tool', 'unified_exec', 'image_generation', 'view_image'):
        argv.extend(['--disable', feature])
    if model:
        argv.extend(['--model', model])
    if effort != 'auto':
        argv.extend(['-c', f'model_reasoning_effort="{effort}"'])
    for i, url in enumerate(images):
        if not isinstance(url, str):
            raise ValueError('invalid_image')
        header, _, payload = url.partition(',')
        if header not in ('data:image/jpeg;base64', 'data:image/png;base64', 'data:image/webp;base64'):
            raise ValueError('invalid_image_type')
        path = Path(folder) / (str(i) + '.' + header[11:-7])
        path.write_bytes(base64.b64decode(payload, validate=True))
        argv.extend(['--image', str(path)])
    # Prompts travel via stdin, never through a shell or the process command line.
    with subprocess.Popen(argv + ['-'], cwd=folder, env=env, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=_HIDDEN) as proc:
        try:
            payload = prompt.encode('utf-8')
            while True:
                try:
                    out, err = proc.communicate(payload, timeout=0.5)
                    break
                except subprocess.TimeoutExpired:
                    payload = None
                    if select.select([conn], [], [], 0)[0]:
                        raise ConnectionAbortedError()
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.communicate()
    answer, problem, usage = '', '', None
    for line in out.splitlines():
        event = json.loads(line)
        item = event.get('item', {})
        if event['type'] == 'item.completed' and item.get('type') == 'agent_message':
            if item.get('phase') in (None, 'final_answer'):
                answer = item.get('text', '')
        elif event['type'] == 'turn.completed':
            usage = event.get('usage') or {}
        elif event['type'] in ('error', 'turn.failed'):
            problem = (event.get('error') or event).get('message', '')
    if proc.returncode or usage is None or not answer:
        # Do not forward the CLI transcript, paths, or process environment.
        errors = [s[6:].strip() for s in err.decode('utf-8', 'replace').splitlines() if s.startswith('ERROR:')]
        raise RuntimeError(problem or '\n'.join(errors) or f'Codex 未返回结果 (exit {proc.returncode})')
    return {'text': answer, 'usage': {'prompt_tokens': usage.get('input_tokens', 0),
                                     'completion_tokens': usage.get('output_tokens', 0)}}


def handle(h):
    def reply(status, obj):
        h._send(status, 'application/json; charset=utf-8', json.dumps(obj).encode(),
                cors=False, cache='no-store')

    host, port = h.headers.get('Host'), h.server.server_address[1]
    if (host not in (f'127.0.0.1:{port}', f'localhost:{port}')
            or h.headers.get('Origin') != 'http://' + host
            or h.headers.get('X-WB-Action') != 'codex'
            or h.headers.get('Sec-Fetch-Site') not in (None, 'same-origin')):
        h.close_connection = True
        return reply(403, {'error': 'origin_blocked'})
    try:
        size = int(h.headers.get('Content-Length', 0))
        if (not 0 < size <= 24 * 1024 * 1024 or h.headers.get('Transfer-Encoding')
                or h.headers.get_content_type() != 'application/json'):
            raise ValueError()
        data = json.loads(h.rfile.read(size))
        if not isinstance(data, dict):
            raise ValueError()
    except (ValueError, RecursionError):
        h.close_connection = True
        return reply(400, {'error': 'invalid_request'})
    if not _SLOTS.acquire(blocking=False):
        return reply(429, {'error': 'Codex 本机请求已满'})
    try:
        with tempfile.TemporaryDirectory(prefix='wb-codex-') as folder:
            env = _environment()
            status = _invoke(['login', 'status'], folder, env)
            if status.returncode or b'logged in using chatgpt' not in (status.stdout + status.stderr).lower():
                return reply(401, {'error': '本机 Codex 未通过 ChatGPT 登录'})
            if h.path.endswith('/models'):
                catalog = _invoke(['debug', 'models'], folder, env, 40)
                if catalog.returncode:
                    raise RuntimeError('Codex 模型列表读取失败')
                rows = json.loads(catalog.stdout)['models']
                return reply(200, {'models': [m['slug'] for m in rows if m.get('visibility') == 'list']})
            result = _chat(data, folder, env, h.connection)
        return reply(200, result)
    except ConnectionAbortedError:
        h.close_connection = True
    except ValueError as e:
        return reply(400, {'error': str(e)})
    except (OSError, RuntimeError, subprocess.SubprocessError, KeyError) as e:
        return reply(502, {'error': str(e)})
    finally:
        _SLOTS.release()
