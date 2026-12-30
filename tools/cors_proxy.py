# 工作台本地服务：静态托管 + ComfyUI 反代（同源，彻底绕开 CORS）
# 用法：python cors_proxy.py [端口] [--open] [上游地址]
#   浏览器打开 http://127.0.0.1:8199/ 即为工作台本体
#   页面里的 /comfy/* 请求由本进程转发到 http://127.0.0.1:8188/*
from collections import OrderedDict
import base64
import email.utils
import http.client
import http.server
import io
import json
import os
import re
import select
import socket
import socketserver
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

if __package__:
    from . import agent_api, codex_local
else:
    import agent_api, codex_local

LOCAL_COMFY = 'http://127.0.0.1:8188'
UP = LOCAL_COMFY
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, 'dist')
DATA = os.path.join(ROOT, 'data')
# 工作区本身可经目录联接打开。只解析项目根，库内路径仍由 _char_path 逐项校验。
CHAR_LIB = os.path.join(os.path.realpath(ROOT), 'user_data', 'char_lib')
LOCAL_CHAR_MAX = 100
CHAR_IMG_MAX = 15 * 1024 * 1024
CHAR_SRC_MAX = 40 * 1024 * 1024
CHAR_ID = re.compile(r'[A-Za-z0-9_-]{1,64}')
CHAR_FILE = re.compile(r'([A-Za-z0-9_-]{1,64})\.(jpg|jpeg|png|webp)')
CHAR_EXTS = ('.png', '.jpg', '.jpeg', '.webp', '.gif')
_char_lock = threading.Lock()
COMFY_LAUNCHER = os.path.join(os.path.dirname(ROOT), 'MOSS内存优化', '启动ComfyUI_省内存.bat')
COMFY_CLEAN_LAUNCHER = os.path.join(ROOT, '启动ComfyUI_纯净.bat')
_launch_lock = threading.Lock()
_tokenizer_lock = threading.Lock()
_prompt_tokenizer = None


def _moss_token_counts(texts):
    """Count just the displayed text, using ComfyUI's Qwen3.5 vocabulary, without loading torch."""
    global _prompt_tokenizer
    with _tokenizer_lock:
        if _prompt_tokenizer is None:
            from tokenizers import Tokenizer, Regex, AddedToken, models, normalizers, pre_tokenizers
            root = os.path.dirname(os.path.dirname(sys.executable))
            folder = os.path.join(root, 'ComfyUI', 'comfy', 'text_encoders', 'qwen35_tokenizer')
            with open(os.path.join(folder, 'tokenizer_config.json'), encoding='utf-8') as f:
                config = json.load(f)
            tok = Tokenizer(models.BPE.from_file(os.path.join(folder, 'vocab.json'),
                                                 os.path.join(folder, 'merges.txt')))
            # Match the Qwen2Tokenizer used by comfy/text_encoders/qwen35.py.
            split = Regex(r"(?i:'s|'t|'re|'ve|'m|'ll|'d)|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+")
            tok.normalizer = normalizers.NFC()
            tok.pre_tokenizer = pre_tokenizers.Sequence([
                pre_tokenizers.Split(split, behavior='isolated'),
                pre_tokenizers.ByteLevel(add_prefix_space=False, use_regex=False)])
            tok.add_tokens([AddedToken(**item) for item in config['added_tokens_decoder'].values()])
            _prompt_tokenizer = tok
    return [len(_prompt_tokenizer.encode(t, add_special_tokens=False).ids) for t in texts]


_comfy_process = None
PREFIX = '/comfy'
COMFY_R = '/comfy_r/'

# 外部接口直通（通用）：/relay/* 把请求转给「X-Relay-Target」头里给的地址，
# 前端把界面里填的接口地址原样贴进来，所以换中转站 / 自建网关都不用改这里。
# 为什么需要它：目标站若校验 Origin 白名单，浏览器从 127.0.0.1:8199 发的请求会被 403
#   （如 casino.soliumbra.com 的 origin_not_allowed，连 localhost 也拒），预检本身也过不去；
#   服务器到服务器不带 Origin，这条才通。上游报错原样交还，不加工。
RELAY = '/relay'
RELAY_UP = 'https://casino.soliumbra.com/api/relay/v1'   # 只在没带 X-Relay-Target 时兜底（老配置）
RELAY_TIMEOUT = None                                     # 不设超时上限，避免长任务执行到一半被中断
# Cloudflare 按 UA 拉黑：Python-urllib/* 一律 Error 1010（实测 Chrome UA / curl UA 都放行）
RELAY_UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
            '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')
# 目标地址不许指回本机/内网，否则任意本机页面都能拿它当内网扫描器
_PRIVATE_HOST = re.compile(r'^(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)')


def relay_target_ok(url):
    try:
        u = urllib.parse.urlsplit(url)
    except Exception:
        return False
    if u.scheme not in ('http', 'https'):
        return False
    h = (u.hostname or '').lower()
    if not h or h in ('localhost', '::1', '0.0.0.0'):
        return False
    return not _PRIVATE_HOST.match(h)

# 本机直连禁用系统代理（避免 HTTP_PROXY 劫持 127.0.0.1:8188）；远端云 ComfyUI 走系统代理
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
_remote_opener = urllib.request.build_opener()


def _is_local_url(url):
    try:
        h = (urllib.parse.urlsplit(url).hostname or '').lower()
    except Exception:
        return True
    return h in ('127.0.0.1', 'localhost', '::1') or h.startswith('127.')


def _opener_for(url):
    return _opener if _is_local_url(url) else _remote_opener


def _decode_comfy_r(raw_path):
    """解码 /comfy_r/<b64url_target>/<rest> → (target_base, rest_path)。"""
    if not raw_path.startswith(COMFY_R):
        return None, None
    tail = raw_path[len(COMFY_R):]
    sep = -1
    for ch in ('/', '?'):
        i = tail.find(ch)
        if i >= 0 and (sep < 0 or i < sep):
            sep = i
    if sep < 0:
        tok, rest = tail, '/'
    else:
        tok, rest = tail[:sep], tail[sep:]
        if rest.startswith('?'):
            rest = '/' + rest
    if not tok:
        return None, None
    try:
        pad = '=' * (-len(tok) % 4)
        target = base64.urlsafe_b64decode((tok + pad).encode('ascii')).decode('utf-8').strip().rstrip('/')
    except Exception:
        return None, None
    if not relay_target_ok(target):
        return None, None
    return target, rest

# 「这个文件里有没有文本编码器/VAE」只看张量名前缀就够了。
# Anima 那批 ckpt 只有 model./net. 开头的 685 个张量 → 两个都 False。
CLIP_PREFIX = ('cond_stage_model.', 'conditioner.', 'text_encoders.', 'text_model.',
               'te.', 'te1.', 'te2.', 'clip_l.', 'clip_g.', 'clip.', 't5xxl.', 'qwen')
VAE_PREFIX = ('first_stage_model.', 'vae.', 'vae_', 'decoder.')


def safetensors_info(path):
    """只读 safetensors 文件头（几 KB），返回 {keys, prefix, clip, vae, prefixes}。"""
    with open(path, 'rb') as fp:
        raw = fp.read(8)
        if len(raw) < 8:
            raise ValueError('文件太小，不像 safetensors')
        n = struct.unpack('<Q', raw)[0]
        if n <= 0 or n > 64 * 1024 * 1024:
            raise ValueError('头长度异常：%d（不是 safetensors？）' % n)
        hdr = json.loads(fp.read(n).decode('utf-8', 'replace'))
    keys = [k for k in hdr if k != '__metadata__']
    cnt = {}
    for k in keys:
        p = k.split('.')[0] + '.'
        cnt[p] = cnt.get(p, 0) + 1
    order = sorted(cnt.items(), key=lambda kv: -kv[1])
    low = [k.lower() for k in keys]
    return {
        'keys': len(keys),
        'prefix': order[0][0] if order else '',
        'prefixes': [p for p, _ in order[:6]],
        'clip': any(k.startswith(CLIP_PREFIX) for k in low),
        'vae': any(k.startswith(VAE_PREFIX) for k in low),
    }

MIME = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.md': 'text/plain; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.bmp': 'image/bmp',
}

# 历史文件浏览：只认图片（视频/文本不进图库），缩略图统一转 JPEG 后放内存 LRU 缓存
IMG_EXTS = ('.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp')
DATE_DIR_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
THUMB_CACHE_MAX = 400
_thumb_cache = OrderedDict()
_thumb_lock = threading.Lock()


def make_thumb(path):
    """生成 360px 缩略图；生成不了就返回 None，调用方直接发原图。"""
    try:
        st = os.stat(path)
        key = (path, st.st_mtime_ns, st.st_size)
        with _thumb_lock:
            hit = _thumb_cache.get(key)
            if hit is not None:
                _thumb_cache.move_to_end(key)
                return hit
        from PIL import Image, ImageOps
        with Image.open(path) as im:
            im = ImageOps.exif_transpose(im)
            im = im.convert('RGB')
            im.thumbnail((360, 360), Image.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, 'JPEG', quality=78)
            data = buf.getvalue()
        with _thumb_lock:
            _thumb_cache[key] = data
            _thumb_cache.move_to_end(key)
            while len(_thumb_cache) > THUMB_CACHE_MAX:
                _thumb_cache.popitem(last=False)
        return data
    except Exception:
        return None


def _comfy_port_free():
    # Windows 上连接空端口也可能先超时。仅在首次启动前试绑，轮询时不能与新进程争抢端口。
    with socket.socket() as sock:
        try:
            sock.bind(('127.0.0.1', 8188))
            return True
        except OSError:
            return False


def _local_comfy_ready():
    conn = http.client.HTTPConnection('127.0.0.1', 8188, timeout=1.5)
    try:
        conn.request('GET', '/system_stats')
        response = conn.getresponse()
        if response.status == 200:
            stats = json.loads(response.read(512 * 1024))
            if (isinstance(stats, dict) and isinstance(stats.get('system'), dict)
                    and isinstance(stats.get('devices'), list)):
                return True
    except (OSError, ValueError, http.client.HTTPException):
        pass
    finally:
        conn.close()
    return False


def _start_local_comfy(*, clean=False):
    global _comfy_process
    if os.name != 'nt' or UP != LOCAL_COMFY:
        return {'error': '当前工作台未使用本机 8188 服务'}, 409
    launcher = COMFY_CLEAN_LAUNCHER if clean else COMFY_LAUNCHER
    with _launch_lock:
        proc = _comfy_process
        if proc is not None and proc.poll() is None:
            if _local_comfy_ready():
                return {'status': 'running'}, 200
        else:
            if not _comfy_port_free():
                if _local_comfy_ready():
                    return {'status': 'running'}, 200
                return {'error': '8188 端口已占用，未检测到可用的 ComfyUI'}, 409
            if not os.path.isfile(launcher):
                return {'error': '找不到 ComfyUI 启动器'}, 404
            # 只运行预先指定的 bat，两种启动方式共用进程锁和 8188 端口。
            info = subprocess.STARTUPINFO()
            info.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            info.wShowWindow = 7  # SW_SHOWMINNOACTIVE
            try:
                proc = subprocess.Popen(
                    [os.path.join(os.environ['SystemRoot'], 'System32', 'cmd.exe'),
                     '/d', '/c', os.path.basename(launcher), '<nul'],
                    cwd=os.path.dirname(launcher), startupinfo=info,
                    creationflags=subprocess.CREATE_NEW_CONSOLE)
            except OSError as exc:
                return {'error': str(exc)}, 500
            _comfy_process = proc

    # 后续点击共用启动中的进程，不占用工作台其他请求的线程。
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            return {'error': 'ComfyUI 启动进程已退出（退出码 %s）' % proc.returncode}, 502
        if _local_comfy_ready():
            return {'status': 'started'}, 200
        time.sleep(0.6)
    return {'error': '等待本地 ComfyUI 就绪超时'}, 504


def _char_path(*parts):
    # 文件名由调用者白名单校验。拒绝重定向到库外的链接、目录联接和设备名。
    path = os.path.join(CHAR_LIB, *parts)
    if (os.path.realpath(path) != os.path.abspath(path)
            or (hasattr(os.path, 'isreserved') and os.path.isreserved(path))):
        raise ValueError('invalid character path')
    return path


def _char_write(path, data):
    tmp = path + '.tmp'
    if os.path.lexists(tmp):
        os.unlink(tmp)
    try:
        with open(tmp, 'xb') as f:
            f.write(data)
        os.replace(tmp, path)
    finally:
        if os.path.isfile(tmp):
            os.unlink(tmp)


def _char_library(obj):
    if (not isinstance(obj, dict) or obj.get('v') != 1
            or not isinstance(obj.get('seeded', False), bool)):
        raise ValueError('invalid character library')
    groups, items = obj.get('groups'), obj.get('items')
    if (not isinstance(groups, list) or not all(isinstance(g, str) and g.strip() for g in groups)
            or not isinstance(items, list) or len(items) > LOCAL_CHAR_MAX):
        raise ValueError('invalid groups or items')
    ids = set()
    for c in items:
        if not isinstance(c, dict):
            raise ValueError('invalid character')
        cid, img = c.get('id'), c.get('img', '')
        if (not isinstance(cid, str) or not CHAR_ID.fullmatch(cid) or cid.lower() in ids
                or not isinstance(img, str) or (img and not CHAR_FILE.fullmatch(img.split('?')[0]))
                or c.get('source', 'custom') not in ('preset', 'auto', 'custom')
                or any(not isinstance(c.get(k, ''), str) for k in ('name', 'en', 'cp', 'cpen', 'tr', 'group', 'raw'))
                or not isinstance(c.get('tg', []), list) or not all(isinstance(t, str) for t in c.get('tg', []))):
            raise ValueError('invalid character fields')
        ids.add(cid.lower())
    return {'v': 1, 'seeded': obj.get('seeded', False),
            'groups': list(dict.fromkeys(['原创', *groups])), 'items': items}


def _char_save(obj):
    data = _char_library(obj)
    keep = {c.get('img', '').split('?')[0].lower() for c in data['items']}
    with _char_lock:
        folder = _char_path('imgs')
        os.makedirs(folder, exist_ok=True)
        _char_write(_char_path('chars.json'), json.dumps(data, ensure_ascii=False, allow_nan=False).encode())
        for f in os.scandir(folder):
            if CHAR_FILE.fullmatch(f.name) and f.name.lower() not in keep and f.is_file(follow_symlinks=False):
                try:
                    os.remove(f.path)
                except OSError:
                    pass  # 正被读取的旧图留到下次保存再清理
    return {'ok': True, 'count': len(data['items'])}


def _char_thumbnail(data):
    if not data or len(data) > CHAR_SRC_MAX:
        raise ValueError('invalid image size')
    try:
        from PIL import Image, ImageOps
    except ImportError:
        if len(data) > CHAR_IMG_MAX:
            raise ValueError('invalid image size')
        if data.startswith(b'\x89PNG\r\n\x1a\n'):
            return data, '.png'
        if data.startswith(b'RIFF') and data[8:12] == b'WEBP':
            return data, '.webp'
        if data.startswith((b'\xff\xd8\xff', b'GIF87a', b'GIF89a')):
            return data, '.jpg'
        raise ValueError('invalid image')
    with Image.open(io.BytesIO(data), formats=('PNG', 'JPEG', 'WEBP', 'GIF')) as im:
        im = ImageOps.exif_transpose(im)
    if im.mode in ('LA', 'P') or 'transparency' in im.info:
        im = im.convert('RGBA')
    im.thumbnail((640, 640), Image.LANCZOS)
    if im.mode == 'RGBA':
        background = Image.new('RGB', im.size, '#ffffff')
        background.paste(im, mask=im.getchannel('A'))
        im = background
    elif im.mode != 'RGB':
        im = im.convert('RGB')
    buf = io.BytesIO()
    im.save(buf, 'JPEG', quality=88)
    return buf.getvalue(), '.jpg'


def _static_file(base, rel):
    """Resolve junctions and symlinks before checking both directory boundaries."""
    try:
        root = os.path.realpath(ROOT)
        directory = os.path.realpath(base)
        target = os.path.realpath(os.path.join(directory, rel))
        if (os.path.commonpath([root, directory]) == root
                and os.path.commonpath([directory, target]) == directory
                and os.path.isfile(target)):
            return target
    except (OSError, ValueError):
        pass
    return None


class H(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def handle_one_request(self):
        # 浏览器提前断开（刷新/关页/图片取消）是常态，不该刷一屏 traceback
        try:
            super().handle_one_request()
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError, TimeoutError):
            self.close_connection = True

    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')

    def _send(self, code, ctype, data, cors=True, cache=None):
        self.send_response(code)
        if isinstance(cors, dict):
            for key, value in cors.items():
                self.send_header(key, value)
        elif cors:
            self._cors()
        # 缓存头单独算：跨域头不再和缓存头互斥。给了 cache 就按 cache 来（图片要能被浏览器缓存），
        # 没给就沿用接口的老规矩 no-store
        cc = cache or ('no-store' if cors else None)
        if cc:
            self.send_header('Cache-Control', cc)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        if self.command != 'HEAD':
            try:
                self.wfile.write(data)
            except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                self.close_connection = True

    # ---------------------------------------------------------------- 静态
    def _static(self, path):
        rel = urllib.parse.unquote(path.partition('?')[0].partition('#')[0]).lstrip('/') or 'index.html'
        parts = rel.split('/')
        if ('\\' in rel or ':' in rel or '\0' in rel
                or any(not part or part.endswith(('.', ' ')) for part in parts)):
            return False

        if parts[0].casefold() == 'user_data':
            return False
        if parts[0].casefold() == 'data':
            # Generated catalogs are live even when a stale copy exists in dist.
            match = re.fullmatch(r'data/([A-Za-z0-9_-]+\.js)', rel)
            target = _static_file(DATA, match[1]) if match else None
        else:
            target = None
            if os.path.isfile(os.path.join(DIST, 'index.html')):
                target = _static_file(DIST, rel)
            if not target:
                target = _static_file(ROOT, rel)
        if not target:
            return False
        ext = os.path.splitext(target)[1].lower()
        try:
            st = os.stat(target)
        except OSError:
            return False
        etag = '"%x-%x"' % (st.st_mtime_ns, st.st_size)
        lastmod = email.utils.formatdate(st.st_mtime, usegmt=True)
        inm = (self.headers.get('If-None-Match') or '').strip()
        if inm and (inm == '*' or etag in [x.strip().removeprefix('W/') for x in inm.split(',')]):
            self.send_response(304)
            self.send_header('ETag', etag)
            self.send_header('Last-Modified', lastmod)
            self.send_header('Cache-Control', 'no-cache')
            self.send_header('Content-Length', '0')
            self.end_headers()
            return True
        if self.command == 'HEAD':
            self.send_response(200)
            self.send_header('ETag', etag)
            self.send_header('Last-Modified', lastmod)
            self.send_header('Cache-Control', 'no-cache')
            self.send_header('Content-Type', MIME.get(ext, 'application/octet-stream'))
            self.send_header('Content-Length', str(st.st_size))
            self.end_headers()
            return True
        try:
            with open(target, 'rb') as f:
                data = f.read()
        except OSError:
            return False
        self.send_response(200)
        self.send_header('ETag', etag)
        self.send_header('Last-Modified', lastmod)
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Content-Type', MIME.get(ext, 'application/octet-stream'))
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        try:
            self.wfile.write(data)
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
            self.close_connection = True
        return True

    # ---------------------------------------------------------------- 反代
    def _comfy_ws(self):
        """只为本机工作台转发 ComfyUI 的进度连接，握手和帧仍由浏览器与 ComfyUI 处理。"""
        self.close_connection = True
        port = self.server.server_address[1]
        host = self.headers.get('Host', '').lower()
        if (host not in (f'127.0.0.1:{port}', f'localhost:{port}')
                or self.headers.get('Origin') != 'http://' + host):
            return self._send(403, 'text/plain', b'', cors=False)
        key = self.headers.get('Sec-WebSocket-Key', '')
        if (not re.fullmatch(r'/comfy/ws\?clientId=wbv2-[a-zA-Z0-9-]{1,64}', self.path)
                or not re.fullmatch(r'[A-Za-z0-9+/]{22}==', key)
                or self.headers.get('Sec-WebSocket-Version') != '13'):
            return self._send(400, 'text/plain', b'', cors=False)

        target = urllib.parse.urlsplit(UP)
        connection = http.client.HTTPSConnection if target.scheme == 'https' else http.client.HTTPConnection
        upstream = connection(target.hostname, target.port, timeout=10)
        try:
            upstream.request('GET', target.path.rstrip('/') + self.path[len(PREFIX):], headers={
                'Upgrade': 'websocket', 'Connection': 'Upgrade',
                'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key,
            })
            # 原样转发 101 和后续数据，不能走普通反代的 read()（它会等到响应结束）。
            peer, client = upstream.sock, self.connection
            while True:
                ready, _, _ = select.select([peer, client], [], [], 1800)
                if not ready:
                    return
                for src in ready:
                    data = src.recv(65536)
                    if not data:
                        return
                    (client if src is peer else peer).sendall(data)
        except (OSError, http.client.HTTPException):
            return  # 浏览器断开或上游不可用，出图仍按 /history 收尾
        finally:
            upstream.close()

    def _proxy_to(self, method, target_base, path, cors=True):
        if not path.startswith('/'):
            path = '/' + path
        length = int(self.headers.get('Content-Length') or 0)
        body = self.rfile.read(length) if length else None
        req = urllib.request.Request(target_base + path, data=body, method=method)
        for h in ('Content-Type', 'Accept'):
            v = self.headers.get(h)
            if v:
                req.add_header(h, v)
        remote = not _is_local_url(target_base)
        if remote:
            req.add_header('User-Agent', RELAY_UA)
            req.add_header('ngrok-skip-browser-warning', '1')
        # 远端隧道偶发 WinError 10054 / 连接重置：幂等 GET/HEAD 自动重试一次，POST 不重发以免重复排队
        attempts = 2 if (remote and method in ('GET', 'HEAD')) else 1
        last_err = None
        for i in range(attempts):
            try:
                with _opener_for(target_base).open(req, timeout=None) as r:
                    data = r.read()
                    self._send(r.status, r.headers.get('Content-Type', 'application/octet-stream'), data, cors=cors)
                return
            except urllib.error.HTTPError as e:
                try:
                    data = e.read()
                except Exception:
                    data = b''
                self._send(e.code, e.headers.get('Content-Type') or 'application/json', data, cors=cors)
                return
            except Exception as e:
                last_err = e
                if i + 1 < attempts:
                    time.sleep(0.4)
                    continue
        msg = ('%s: %s' % (target_base, last_err)).encode('utf-8')
        self._send(502, 'text/plain; charset=utf-8', msg, cors=cors)

    def _proxy(self, method):
        raw = self.path
        path = raw[len(PREFIX):] if raw.startswith(PREFIX) else raw
        self._proxy_to(method, UP, path)

    def _proxy_remote(self, method):
        target, rest = _decode_comfy_r(self.path)
        if not self._relay_origin_ok():
            origin = self.headers.get('Origin')
            # 仅允许 ComfyUI 原生取图端点，拒绝路径穿越及在基址中藏查询串。
            if (method == 'GET' and agent_api.is_st_origin(origin) and target
                    and rest.partition('?')[0] == '/view' and '?' not in target and '#' not in target):
                return self._proxy_to(method, target, rest, cors={
                    'Access-Control-Allow-Origin': origin, 'Vary': 'Origin'})
            self._send(403, 'application/json',
                       json.dumps({'error': 'comfy_remote_origin_blocked'}).encode('utf-8'), cors=False)
            return
        if not target:
            self._send(400, 'application/json',
                       json.dumps({'error': 'comfy_remote_target_invalid'}).encode('utf-8'))
            return
        self._proxy_to(method, target, rest)

    def do_OPTIONS(self):
        if self.path.startswith(agent_api.PREFIX):
            return agent_api.handle(self)
        if self.path.startswith(COMFY_R) and not self._relay_origin_ok():
            return self._proxy_remote('OPTIONS')
        self._send(204, 'text/plain', b'')

    # ---------------------------------------------------------------- 外部接口直通（/relay）
    def _relay_origin_ok(self):
        # 只让本机同源页面用这条通道，否则任何网页都能把它当开放代理使
        o = self.headers.get('Origin')
        if not o:
            return True                                   # 服务器间 / curl：没有来源，放行
        try:
            u = urllib.parse.urlsplit(o)
        except Exception:
            return False
        if (u.hostname or '').lower() not in ('127.0.0.1', 'localhost', '::1'):
            return False
        try:
            port = u.port or (443 if u.scheme == 'https' else 80)
            return port == self.server.server_address[1]
        except ValueError:
            return False

    def _relay(self, method):
        if not self._relay_origin_ok():
            self._send(403, 'application/json',
                       json.dumps({'error': 'relay_origin_blocked',
                                   'message': '/relay 只转发本机页面发起的请求'}).encode('utf-8'))
            return
        # 目标地址随请求走（前端把界面上填的接口地址贴到这个头里），没带就用兜底值
        target = (self.headers.get('X-Relay-Target') or '').strip().rstrip('/')
        if target and not relay_target_ok(target):
            self._send(400, 'application/json',
                       json.dumps({'error': 'relay_target_blocked',
                                   'message': 'X-Relay-Target 只能是外部的 http(s) 地址'}).encode('utf-8'))
            return
        try:
            up = target or RELAY_UP
            raw = self.path
            rest = raw[len(RELAY):]
            if not rest.startswith('/'):
                rest = '/' + rest
            length = int(self.headers.get('Content-Length') or 0)
            body = self.rfile.read(length) if length else None
            req = urllib.request.Request(up + rest, data=body, method=method)
            # 只转必要头：鉴权、类型、可接受类型。Origin / Referer 一律不带（带上就 403）
            for h in ('Authorization', 'Content-Type', 'Accept'):
                v = self.headers.get(h)
                if v:
                    req.add_header(h, v)
            if not self.headers.get('Accept'):
                req.add_header('Accept', 'application/json')
            req.add_header('User-Agent', RELAY_UA)
            with _opener.open(req, timeout=RELAY_TIMEOUT) as r:
                ctype = r.headers.get('Content-Type') or 'application/json'
                if 'text/event-stream' in ctype.lower() and self.command != 'HEAD':
                    self._relay_stream(r, ctype)
                else:
                    data = r.read()
                    self._send(r.status, ctype, data)
        except urllib.error.HTTPError as e:
            try:
                data = e.read()
            except Exception:
                data = b''
            # 上游的报错原文照搬（工作台口径：外部报错只留原文）
            self._send(e.code, e.headers.get('Content-Type') or 'application/json', data)
        except Exception as e:
            self._send(502, 'text/plain; charset=utf-8',
                       ('/relay 转发失败（%s）：%s' % (target or RELAY_UP, e)).encode('utf-8'))

    def _relay_stream(self, r, ctype):
        self.send_response(r.status)
        self._cors()
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Accel-Buffering', 'no')
        self.send_header('Content-Type', ctype)
        self.send_header('Transfer-Encoding', 'chunked')
        self.end_headers()
        try:
            read_fn = getattr(r, 'read1', None) or r.read
            while True:
                chunk = read_fn(4096)
                if not chunk:
                    break
                self.wfile.write(('%x\r\n' % len(chunk)).encode('ascii'))
                self.wfile.write(chunk)
                self.wfile.write(b'\r\n')
                self.wfile.flush()
            self.wfile.write(b'0\r\n\r\n')
            self.wfile.flush()
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
            self.close_connection = True

    # ---------------------------------------------------------------- 图片另存
    # 浏览器给不了绝对路径，所以由本服务代劳：先从 ComfyUI 的 /view 拿图，再写到用户指定目录
    def _json_body(self):
        n = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(n) if n else b'{}'
        try:
            return json.loads(raw.decode('utf-8') or '{}')
        except Exception:
            return {}

    def _reply(self, obj, code=200):
        self._send(code, 'application/json; charset=utf-8',
                   json.dumps(obj, ensure_ascii=False).encode('utf-8'))

    def _dir_of(self, d):
        d = str(d or '').strip().strip('"').strip("'")
        if not d:
            raise ValueError('保存目录是空的')
        d = os.path.expandvars(os.path.expanduser(d))
        if not os.path.isabs(d):
            raise ValueError('要填绝对路径，或用 ~ 开头（如 ~/Pictures/AI绘图）')
        return os.path.normpath(d)

    def _safe_fs_name(self, s, max_len=60):
        t = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', '_', str(s or '').strip())
        t = re.sub(r'\s+', ' ', t).strip(' .')
        if not t or t in ('.', '..'):
            return ''
        return t[:max_len].strip(' .')

    def _resolve_comfy_base(self, raw_base):
        src_up = UP
        raw_base = str(raw_base or '').strip().rstrip('/')
        if raw_base:
            try:
                bu = urllib.parse.urlsplit(raw_base)
                my_port = self.server.server_address[1]
                b_port = bu.port or (443 if bu.scheme == 'https' else 80)
                is_self_proxy = (_is_local_url(raw_base) and b_port == my_port
                                 and (bu.path.rstrip('/') == PREFIX or bu.path.startswith(COMFY_R)))
                if not is_self_proxy and (_is_local_url(raw_base) or relay_target_ok(raw_base)):
                    if bu.scheme in ('http', 'https') and bu.hostname:
                        src_up = raw_base
            except Exception:
                pass
        return src_up

    def _fetch_comfy_view(self, src_up, fn, subfolder='', ftype='output', max_bytes=None):
        q = urllib.parse.urlencode({'filename': fn, 'subfolder': str(subfolder or ''), 'type': str(ftype or 'output')})
        req = urllib.request.Request(src_up + '/view?' + q)
        remote_src = not _is_local_url(src_up)
        if remote_src:
            req.add_header('User-Agent', RELAY_UA)
            req.add_header('ngrok-skip-browser-warning', '1')
        for attempt in range(2 if remote_src else 1):
            try:
                with _opener_for(src_up).open(req, timeout=30 if max_bytes else None) as r:
                    return r.read(max_bytes + 1) if max_bytes else r.read()
            except Exception:
                if attempt == 0 and remote_src:
                    time.sleep(0.4)
                    continue
                raise

    def _char_image_source(self, obj):
        url, path = obj.get('dataUrl'), obj.get('savedPath')
        if url:
            header, _, encoded = url.partition(',')
            if not re.fullmatch(r'data:image/(png|jpeg|jpg|webp|gif);base64', header, re.I):
                raise ValueError('invalid image data URL')
            if len(encoded) > CHAR_IMG_MAX * 4 // 3:
                raise ValueError('invalid image size')
            return base64.b64decode(encoded, validate=True)
        if path:
            if (not os.path.isabs(path) or path.startswith(('//', '\\\\'))
                    or '..' in re.split(r'[/\\]', path) or ':' in os.path.splitdrive(path)[1]
                    or os.path.splitext(path)[1].lower() not in CHAR_EXTS):
                raise ValueError('invalid image path')
            if os.path.isfile(path):
                with open(path, 'rb') as f:
                    return f.read(CHAR_SRC_MAX + 1)
        view = obj.get('viewUrl', '')
        if not view.startswith('/view?'):
            raise ValueError('invalid view URL')
        query = urllib.parse.parse_qs(view[6:], keep_blank_values=True, strict_parsing=True)
        if set(query) - {'filename', 'subfolder', 'type'} or any(len(v) != 1 for v in query.values()):
            raise ValueError('invalid view parameters')
        fn = query.get('filename', [''])[0]
        sub = query.get('subfolder', [''])[0].replace('\\', '/')
        kind = query.get('type', ['output'])[0]
        if (os.path.splitext(fn)[1].lower() not in CHAR_EXTS or re.search(r'[/\\:\x00]', fn)
                or sub.startswith('/') or ':' in sub or '\0' in sub or '..' in sub.split('/')
                or kind not in ('input', 'output', 'temp')):
            raise ValueError('invalid view path')
        base = (obj.get('comfyBase') or '').strip().rstrip('/')
        if base:
            u = urllib.parse.urlsplit(base)
            if (u.scheme not in ('http', 'https') or not u.hostname or u.username is not None
                    or u.query or u.fragment or not (_is_local_url(base) or relay_target_ok(base))):
                raise ValueError('invalid ComfyUI base')
        return self._fetch_comfy_view(self._resolve_comfy_base(base), fn, sub, kind, max_bytes=CHAR_SRC_MAX)

    def _char_request(self, image):
        def reply(value, code=200):
            self._send(code, 'application/json; charset=utf-8', json.dumps(value).encode(),
                       cors=False, cache='no-store')

        port = self.server.server_address[1]
        host = self.headers.get('Host', '').lower()
        origin = self.headers.get('Origin')
        post = self.command == 'POST'
        if (host not in (f'127.0.0.1:{port}', f'localhost:{port}')
                or ((post or origin is not None) and origin != 'http://' + host)
                or self.headers.get('Sec-Fetch-Site') in ('cross-site', 'same-site')):
            self.close_connection = True
            return reply({'ok': False}, 403)
        try:
            if not post:
                if image:
                    query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
                    files = query.get('file', [])
                    if len(files) != 1 or not CHAR_FILE.fullmatch(files[0]):
                        raise ValueError('invalid image filename')
                    with open(_char_path('imgs', files[0]), 'rb') as f:
                        data = f.read()
                    mime = 'image/gif' if data.startswith(b'GIF') else MIME[os.path.splitext(files[0])[1]]
                    return self._send(200, mime, data, cors=False, cache='no-store')
                try:
                    with open(_char_path('chars.json'), encoding='utf-8') as f:
                        data = _char_library(json.load(f))
                except FileNotFoundError:
                    data = {'v': 1, 'seeded': False, 'groups': ['原创'], 'items': []}
                return reply({'ok': True, 'data': data})

            cap = CHAR_IMG_MAX * 4 // 3 + 1024 if image else 4 * 1024 * 1024
            if (self.headers.get_content_type() != 'application/json' or self.headers.get('Transfer-Encoding')
                    or not 0 < int(self.headers.get('Content-Length', 0)) <= cap):
                raise ValueError('invalid request body')
            obj = self._json_body()
            if not image:
                return reply(_char_save(obj))
            if (not isinstance(obj, dict) or not isinstance(obj.get('id'), str)
                    or not CHAR_ID.fullmatch(obj['id'])
                    or not all(isinstance(obj.get(k, ''), str) for k in ('dataUrl', 'viewUrl', 'savedPath', 'comfyBase'))):
                raise ValueError('invalid character image')
            data, ext = _char_thumbnail(self._char_image_source(obj))
            filename = obj['id'] + ext
            with _char_lock:
                os.makedirs(_char_path('imgs'), exist_ok=True)
                _char_write(_char_path('imgs', filename), data)
            return reply({'ok': True, 'img': filename + '?t=' + str(time.time_ns() // 1000000)})
        except FileNotFoundError:
            return reply({'ok': False}, 404)
        except (ValueError, TypeError, OSError, RecursionError, OverflowError) as e:
            self.close_connection = True
            return reply({'ok': False, 'error': str(e)}, 400)

    def _save_images(self):
        j = self._json_body()
        try:
            d = self._dir_of(j.get('dir'))
        except ValueError as e:
            self._reply({'ok': False, 'error': str(e)}, 400)
            return
        if j.get('sub'):
            d = os.path.join(d, time.strftime('%Y-%m-%d'))
        subdir = self._safe_fs_name(j.get('subdir'))
        if subdir:
            d = os.path.join(d, subdir)
        try:
            os.makedirs(d, exist_ok=True)
        except OSError as e:
            self._reply({'ok': False, 'error': '建目录失败：%s' % e}, 200)
            return
        src_up = self._resolve_comfy_base(j.get('base'))
        saved, errs = [], []
        for f in (j.get('files') or [])[:16]:
            fn = os.path.basename(str(f.get('filename') or ''))
            ext = os.path.splitext(fn)[1].lower()
            if not fn or ext not in ('.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4'):
                continue
            try:
                data = self._fetch_comfy_view(src_up, fn, f.get('subfolder') or '', f.get('type') or 'output')
                save_as = self._safe_fs_name(f.get('saveAs'), 80)
                out_fn = (save_as + ext) if save_as else fn
                dst = os.path.join(d, out_fn)
                base, e2 = os.path.splitext(out_fn)
                i = 1
                while os.path.exists(dst):
                    dst = os.path.join(d, '%s_%d%s' % (base, i, e2))
                    i += 1
                with open(dst, 'wb') as fp:
                    fp.write(data)
                saved.append(dst)
            except Exception as e:
                errs.append('%s：%s' % (fn, e))
        self._reply({'ok': bool(saved), 'dir': d, 'saved': saved, 'errors': errs})

    def _pack_comic_images(self):
        if not self._relay_origin_ok():
            self._reply({'ok': False, 'error': 'origin_blocked'}, 403)
            return
        j = self._json_body()
        try:
            d = self._dir_of(j.get('dir'))
        except ValueError as e:
            self._reply({'ok': False, 'error': str(e)}, 400)
            return
        if j.get('sub'):
            d = os.path.join(d, time.strftime('%Y-%m-%d'))
        subdir = self._safe_fs_name(j.get('subdir')) or ('剧情连图_' + time.strftime('%H%M%S'))
        d = os.path.join(d, subdir, '成片')
        try:
            os.makedirs(d, exist_ok=True)
        except OSError as e:
            self._reply({'ok': False, 'error': '建目录失败：%s' % e}, 200)
            return
        src_up = self._resolve_comfy_base(j.get('base'))
        allowed_ext = ('.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4')
        saved, errs = [], []
        for idx, it in enumerate((j.get('items') or [])[:999]):
            if not isinstance(it, dict):
                continue
            sp = str(it.get('savedPath') or '').strip()
            fn = os.path.basename(str(it.get('filename') or ''))
            ext = os.path.splitext(sp or fn)[1].lower()
            if ext not in allowed_ext:
                ext = '.png'
            save_as = self._safe_fs_name(it.get('saveAs'), 80) or ('%02d' % (idx + 1))
            dst = os.path.join(d, save_as + ext)
            try:
                data = None
                if sp and os.path.isfile(sp) and os.path.splitext(sp)[1].lower() in allowed_ext:
                    with open(sp, 'rb') as fp:
                        data = fp.read()
                elif fn and os.path.splitext(fn)[1].lower() in allowed_ext:
                    data = self._fetch_comfy_view(src_up, fn, it.get('subfolder') or '', it.get('type') or 'output')
                else:
                    errs.append('%s：缺少图片源' % save_as)
                    continue
                with open(dst, 'wb') as fp:
                    fp.write(data)
                saved.append(dst)
            except Exception as e:
                errs.append('%s：%s' % (save_as, e))
        self._reply({'ok': bool(saved), 'dir': d, 'count': len(saved), 'saved': saved, 'errors': errs})

    def _mkdir(self):
        j = self._json_body()
        try:
            d = self._dir_of(j.get('dir'))
        except ValueError as e:
            self._reply({'ok': False, 'error': str(e)}, 400)
            return
        try:
            os.makedirs(d, exist_ok=True)
            probe = os.path.join(d, '.wb_write_test')
            with open(probe, 'wb') as fp:
                fp.write(b'1')
            os.remove(probe)
        except OSError as e:
            self._reply({'ok': False, 'error': str(e), 'dir': d}, 200)
            return
        self._reply({'ok': True, 'dir': d})

    def _open_dir(self):
        j = self._json_body()
        try:
            d = self._dir_of(j.get('dir'))
        except ValueError as e:
            self._reply({'ok': False, 'error': str(e)}, 400)
            return
        if not os.path.isdir(d):
            self._reply({'ok': False, 'error': '目录还不存在，先点「测试并创建」', 'dir': d}, 200)
            return
        try:
            if os.name == 'nt':
                os.startfile(d)                       # noqa: 仅 Windows
            else:
                subprocess.Popen(['xdg-open', d])
        except Exception as e:
            self._reply({'ok': False, 'error': str(e), 'dir': d}, 200)
            return
        self._reply({'ok': True, 'dir': d})

    # ---------------------------------------------------------------- 历史文件浏览
    # 扫描自动保存目录：开了「按日期分子目录」就用目录名分组，没开就按文件修改时间分组；
    # 两种混着放也能读。图片本体走 /__wb_img（同源静态），浏览器不必知道绝对路径。
    def _list_images(self):
        j = self._json_body()
        try:
            root = os.path.abspath(self._dir_of(j.get('dir')))
        except ValueError as e:
            self._reply({'ok': False, 'error': str(e)}, 400)
            return
        if not os.path.isdir(root):
            self._reply({'ok': False, 'error': '目录不存在：%s' % root}, 200)
            return
        try:
            per_day = max(20, min(int(j.get('limit') or 600), 2000))
        except (TypeError, ValueError):
            per_day = 600
        days = {}
        try:
            for dirpath, dirnames, filenames in os.walk(root):
                rel_dir = os.path.relpath(dirpath, root)
                parts = [] if rel_dir == '.' else rel_dir.split(os.sep)
                if len(parts) >= 3:
                    dirnames[:] = []
                dirnames[:] = [d for d in dirnames if not d.startswith('.')]
                date = next((p for p in parts if DATE_DIR_RE.match(p)), '')
                day_dir = os.path.join(root, *parts[:parts.index(date) + 1]) if date else root
                for fn in filenames:
                    if os.path.splitext(fn)[1].lower() not in IMG_EXTS:
                        continue
                    p = os.path.join(dirpath, fn)
                    try:
                        st = os.stat(p)
                    except OSError:
                        continue
                    d = date or time.strftime('%Y-%m-%d', time.localtime(st.st_mtime))
                    rel = os.path.relpath(p, root).replace(os.sep, '/')
                    base = {'dir': root, 'path': rel}
                    days.setdefault(d, {'dir': day_dir, 'files': []})['files'].append({
                        'name': fn, 'rel': rel, 'size': st.st_size, 'mtime': int(st.st_mtime),
                        'time': time.strftime('%H:%M:%S', time.localtime(st.st_mtime)),
                        'thumb': '/__wb_img?' + urllib.parse.urlencode(dict(base, thumb='1')),
                        'full': '/__wb_img?' + urllib.parse.urlencode(base),
                    })
        except OSError as e:
            self._reply({'ok': False, 'error': '扫描失败：%s' % e}, 200)
            return
        out = []
        for d in sorted(days, reverse=True):
            fs = sorted(days[d]['files'], key=lambda x: -x['mtime'])
            out.append({'date': d, 'dir': days[d]['dir'], 'count': len(fs), 'files': fs[:per_day]})
        self._reply({'ok': True, 'dir': root, 'days': out,
                     'total': sum(x['count'] for x in out)})

    def _wb_img(self):
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        try:
            root = os.path.abspath(self._dir_of((q.get('dir') or [''])[0]))
        except ValueError as e:
            self._send(400, 'text/plain; charset=utf-8', str(e).encode('utf-8'))
            return
        rel = (q.get('path') or [''])[0].replace('\\', '/')
        parts = [p for p in rel.split('/') if p not in ('', '.')]
        target = os.path.abspath(os.path.join(root, *parts))
        try:
            inside = os.path.commonpath([root, target]) == root
        except ValueError:
            inside = False
        ext = os.path.splitext(target)[1].lower()
        if not inside or ext not in IMG_EXTS:
            self._send(403, 'text/plain; charset=utf-8', b'forbidden', cors=False)
            return
        if not os.path.isfile(target):
            self._send(404, 'text/plain; charset=utf-8', b'not found', cors=False)
            return
        data = None
        if (q.get('thumb') or [''])[0] == '1':
            data = make_thumb(target)
        ctype = 'image/jpeg'
        if data is None:
            try:
                with open(target, 'rb') as fp:
                    data = fp.read()
                ctype = MIME.get(ext, 'application/octet-stream')
            except OSError as e:
                self._send(500, 'text/plain; charset=utf-8', str(e).encode('utf-8'), cors=False)
                return
        # cors=True：灯箱要从这张图上读 PNG 文本块（fetch 拿字节），页面用 file:// 打开时也需要跨域头
        self._send(200, ctype, data, cors=True, cache='public, max-age=3600')

    # ---------------------------------------------------------------- 酒馆配置
    # 工作台没有 OAuth，只能吃 Vertex 的「快速模式」API 密钥；密钥存在酒馆的 secrets.json 里。
    # 让用户手抄不现实，这里代读一次（只读，不改任何东西）。
    def _st_vertex(self):
        base = os.environ.get('WB_ST_DIR') or r'G:\jiuguan\SillyTavern\data\default-user'
        sec_p = os.path.join(base, 'secrets.json')
        set_p = os.path.join(base, 'settings.json')
        if not os.path.isfile(sec_p):
            self._reply({'ok': False, 'error': '找不到酒馆的 secrets.json：%s（可用环境变量 WB_ST_DIR 指到 user 目录）' % base}, 200)
            return
        try:
            with open(sec_p, 'r', encoding='utf-8') as f:
                sec = json.load(f)
        except Exception as e:
            self._reply({'ok': False, 'error': '读 secrets.json 失败：%s' % e}, 200)
            return
        raw = sec.get('api_key_vertexai')
        keys = []
        if isinstance(raw, str):
            keys = [raw]
        elif isinstance(raw, list):
            act = [x.get('value') for x in raw if isinstance(x, dict) and x.get('active') and x.get('value')]
            keys = act or [x.get('value') for x in raw if isinstance(x, dict) and x.get('value')]
        key = str(keys[-1]).strip() if keys else ''
        if not key:
            self._reply({'ok': False, 'error': '酒馆里没存 Vertex 密钥（secrets.json → api_key_vertexai 为空）'}, 200)
            return
        proj = region = model = mode = ''
        try:
            with open(set_p, 'r', encoding='utf-8') as f:
                oai = (json.load(f).get('oai_settings') or {})
            proj = oai.get('vertexai_express_project_id') or ''
            region = oai.get('vertexai_region') or ''
            model = oai.get('vertexai_model') or ''
            mode = oai.get('vertexai_auth_mode') or ''
        except Exception:
            pass
        self._reply({'ok': True, 'key': key, 'project': proj, 'region': region or 'global',
                     'model': model or 'gemini-4-argon', 'auth': mode or 'express', 'dir': base})

    # ---------------------------------------------------------------- CKPT 体检
    # 工作台左侧「底模」下拉里的 CKPT 项，有些其实只是纯 DiT 权重（ComfyUI 里
    # CheckpointLoaderSimple 能加载，但 CLIP/VAE 两个输出是 None，出图报
    # "clip input is invalid: None"）。这里只读文件头给个结论，浏览器那边据此决定
    # 要不要补挂 CLIPLoader + VAELoader。
    _folders = None

    def _model_folders(self, folder):
        if H._folders is None:
            with _opener.open(UP + '/experiment/models', timeout=None) as r:
                H._folders = {it.get('name'): (it.get('folders') or []) for it in json.load(r)}
        return H._folders.get(folder) or []

    def _ckptinfo(self):
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        folder = (q.get('dir') or ['checkpoints'])[0] or 'checkpoints'
        name = (q.get('name') or [''])[0]
        if not name:
            self._reply({'ok': False, 'error': '缺 name 参数'}, 400)
            return
        try:
            folders = [str(f).strip() for f in self._model_folders(folder)]
            with _opener.open(UP + '/experiment/models/' + urllib.parse.quote(folder), timeout=None) as r:
                items = json.load(r)
            it = None
            for x in items if isinstance(items, list) else []:
                if x.get('name') == name:
                    it = x
                    break
            if it is None:
                self._reply({'ok': False, 'error': 'ComfyUI 里没有这个文件：%s/%s' % (folder, name)}, 200)
                return
            idx = int(it.get('pathIndex') or 0)
            base = folders[idx] if idx < len(folders) else (folders[0] if folders else '')
            path = os.path.join(base, name.replace('/', os.sep))
            if not os.path.isfile(path):
                self._reply({'ok': False, 'error': '文件不在磁盘上：%s' % path}, 200)
                return
            info = safetensors_info(path)
            info.update({'ok': True, 'path': path, 'size': it.get('size') or os.path.getsize(path)})
            self._reply(info)
        except Exception as e:
            self._reply({'ok': False, 'error': '%s: %s' % (type(e).__name__, e)}, 200)

    def do_GET(self):
        route = self.path.partition('?')[0]
        if route in ('/__wb_chars', '/__wb_char_img'):
            return self._char_request(route == '/__wb_char_img')
        if self.path.startswith(PREFIX + '/ws?') and self.headers.get('Upgrade', '').lower() == 'websocket':
            return self._comfy_ws()
        if self.path.startswith(agent_api.PREFIX):
            return agent_api.handle(self)
        if self.path == '/__wb_ping':
            local = os.name == 'nt' and UP == LOCAL_COMFY
            self._reply({'wb': 1, 'up': UP, 'comfy_r': 1,
                         'comfy_start': local and os.path.isfile(COMFY_LAUNCHER),
                         'comfy_clean_start': local and os.path.isfile(COMFY_CLEAN_LAUNCHER)})
            return
        if self.path.startswith('/__wb_ckptinfo'):
            self._ckptinfo()
            return
        if self.path.startswith('/__wb_img'):
            self._wb_img()
            return
        if self.path.startswith(COMFY_R):
            self._proxy_remote('GET')
            return
        if self.path.startswith(PREFIX):
            self._proxy('GET')
            return
        if self.path.startswith(RELAY):
            self._relay('GET')
            return
        if not self._static(self.path):
            self._send(404, 'text/plain; charset=utf-8', b'not found')

    def do_HEAD(self):
        if self.path.startswith(COMFY_R):
            self._proxy_remote('HEAD')
        elif self.path.startswith(PREFIX):
            self._proxy('HEAD')
        elif self.path.startswith(RELAY):
            self._relay('HEAD')
        elif not self._static(self.path):
            self._send(404, 'text/plain; charset=utf-8', b'not found')

    def _prompt_counts(self):
        def reply(code, value):
            self._send(code, 'application/json', json.dumps(value).encode(), cors=False, cache='no-store')

        port = self.server.server_address[1]
        host = self.headers.get('Host')
        if (host not in (f'127.0.0.1:{port}', f'localhost:{port}')
                or self.headers.get('Origin') != 'http://' + host):
            self.close_connection = True
            return reply(403, [])
        try:
            if (self.headers.get_content_type() != 'application/json' or self.headers.get('Transfer-Encoding')
                    or not 0 < int(self.headers.get('Content-Length', 0)) <= 2 * 1024 * 1024):
                raise ValueError()
            texts = self._json_body()
            if not isinstance(texts, list) or len(texts) > 64 or not all(isinstance(t, str) for t in texts):
                raise ValueError()
        except (ValueError, RecursionError):
            self.close_connection = True
            return reply(400, [])
        try:
            return reply(200, _moss_token_counts(texts))
        except (ImportError, OSError, ValueError, KeyError, TypeError):
            return reply(503, [])

    def do_POST(self):
        if self.path in ('/__wb_chars', '/__wb_char_img'):
            return self._char_request(self.path == '/__wb_char_img')
        if self.path == '/__wb_prompt_counts':
            return self._prompt_counts()
        if self.path in ('/__wb_codex/models', '/__wb_codex/chat'):
            return codex_local.handle(self)
        if self.path.startswith(agent_api.PREFIX):
            return agent_api.handle(self)
        if self.path == '/__wb_comfy_start':
            port = self.server.server_address[1]
            host = self.headers.get('Host', '').lower()
            action = self.headers.get('X-WB-Action')
            if (host not in ('127.0.0.1:%d' % port, 'localhost:%d' % port)
                    or self.headers.get('Origin') != 'http://' + host
                    or action not in ('start-local-comfy', 'start-local-comfy-clean')
                    or self.headers.get('Transfer-Encoding')
                    or self.headers.get('Content-Length', '0') != '0'):
                self.close_connection = True
                self._reply({'error': '仅支持本机工作台发起启动请求'}, 403)
                return
            self._reply(*_start_local_comfy(clean=action == 'start-local-comfy-clean'))
            return
        if self.path == '/__wb_save':
            self._save_images()
            return
        if self.path == '/__wb_pack_comic':
            self._pack_comic_images()
            return
        if self.path == '/__wb_files':
            self._list_images()
            return
        if self.path == '/__wb_mkdir':
            self._mkdir()
            return
        if self.path == '/__wb_open':
            self._open_dir()
            return
        if self.path == '/__wb_st_vertex':
            self._st_vertex()
            return
        if self.path.startswith(COMFY_R):
            self._proxy_remote('POST')
            return
        if self.path.startswith(RELAY):
            self._relay('POST')
            return
        self._proxy('POST')

    def log_message(self, *a):
        pass


class Server(socketserver.ThreadingTCPServer):
    # Windows 上 SO_REUSEADDR 允许「抢绑」已在监听的端口，会出现多个进程同时收请求
    # （有的还是旧代码），表现为时好时坏。这里禁掉，端口被占就直接报错。
    allow_reuse_address = (os.name != 'nt')
    daemon_threads = True


if __name__ == '__main__':
    args = [a for a in sys.argv[1:]]
    open_browser = '--open' in args
    args = [a for a in args if a != '--open']
    port = 8199
    if args and args[0].isdigit():
        port = int(args[0])
        args = args[1:]
    if args:
        UP = args[0].rstrip('/')
    try:
        srv = Server(('127.0.0.1', port), H)
    except OSError as e:
        print('端口 %d 起不来：%s' % (port, e), flush=True)
        try:
            with _opener.open('http://127.0.0.1:%d/__wb_ping' % port, timeout=2) as r:
                if r.status == 200:
                    print('  · 已经有一份工作台在跑（可能是旧版本，没有新功能）。')
                    print('  · 先关掉那个黑窗口再启动；或直接用它。也可以换端口：python tools\\cors_proxy.py 8200', flush=True)
        except Exception:
            print('  · 端口被别的软件占用了，换个端口：python tools\\cors_proxy.py 8200', flush=True)
        sys.exit(1)
    url = 'http://127.0.0.1:%d/' % port
    print('工作台已就绪：%s' % url, flush=True)
    print('  · 页面与接口同源，不经过浏览器跨域检查')
    print('  · /comfy/*  ->  %s/*' % UP)
    print('  · /relay/*  ->  X-Relay-Target 指定的地址（默认 %s）' % RELAY_UP)
    print('  · 关掉这个窗口即停止服务')
    if open_browser:
        threading.Timer(0.9, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
