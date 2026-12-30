"""本机 Agent 任务队列。页面持有配置和凭据，服务只保留本次进程内的任务和结果。"""
import json
import os
import re
import secrets
import threading
import time

if __package__:
    from .agent_schema import AI_MODES, MAX_BATCH, PRESET_WRITES, QUERIES, capabilities, validate
else:
    from agent_schema import AI_MODES, MAX_BATCH, PRESET_WRITES, QUERIES, capabilities, validate


PREFIX = '/api/agent/'
PAGE_ROUTES = ('poll', 'report', 'leave')
ST_DEFAULTS = ('http://127.0.0.1:8000', 'http://localhost:8000')


def is_st_origin(origin):
    if origin in ST_DEFAULTS:
        return True
    if not origin or not re.fullmatch(r'http://(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]{1,5}', origin):
        return False
    return (1 <= int(origin.rsplit(':', 1)[1]) <= 65535 and
            any(origin == s.strip() for s in os.getenv('WB_ST_ORIGINS', '').split(',')))


TERMINAL = ('done', 'failed', 'cancelled')
SNAPSHOT = ('caption', 'revision', 'positive', 'negative', 'negative_editable', 'requirement_text', 'temporary')


class AgentQueue:
    def __init__(self):
        self.changed = threading.Condition()
        self.jobs = {}
        self.pages = {}
        self.active = self.owner = None
        self.last_seen = 0

    def finish(self, job, status, error=None):
        job.pop('image', None)
        job.update(status=status, finished_at=time.time())
        if error:
            job['error'] = error
        if job is self.active:
            self.active = self.owner = None
        self.changed.notify_all()

    def expire(self):
        now = time.monotonic()
        self.pages = {k: v for k, v in self.pages.items() if k == self.owner or now - v['seen'] < 35}
        # 已领取的轮次可能已产生费用或已进入 ComfyUI，失联时绝不重新投递。
        if self.active and now - self.last_seen > 120:
            self.pages.pop(self.owner, None)
            self.finish(self.active, 'failed', 'worker_disconnected')
        for job in self.jobs.values():
            if job['status'] == 'queued' and not self.preferred(job):
                self.finish(job, 'failed', self.unavailable(job['mode']))

    def unavailable(self, mode):
        if not self.pages:
            return 'workbench_offline'
        if mode in PRESET_WRITES or not any(v['v2'] for v in self.pages.values()):
            return 'page_update_required'
        return 'ai_not_configured'

    def preferred(self, job='generate'):
        mode = job if isinstance(job, str) else job['mode']
        api = None if isinstance(job, str) else job.get('options', {}).get('ai_preset')

        def supports(page):
            if mode in PRESET_WRITES:
                return page['preset_write']
            if mode not in AI_MODES:
                return True
            if api:
                return api in page['apis']
            return page['reverse'] if mode == 'reverse' else page['ready']

        return max((k for k, v in self.pages.items() if v['v2'] and supports(v)),
                   key=lambda k: self.pages[k]['focus'], default=None)

    def poll(self, worker, data):
        focus = data.get('focus')
        if type(focus) is not int:
            return 400, {'error': 'invalid_focus'}
        apis = data.get('apis', [])
        if not isinstance(apis, list) or not all(isinstance(name, str) for name in apis):
            return 400, {'error': 'invalid_apis'}
        self.pages[worker] = dict(seen=time.monotonic(), focus=focus, ready=data.get('ready') is True, apis=apis,
                                  preset_write=data.get('preset_write') is True,
                                  v2=data.get('version') == 2, reverse=data.get('reverse') is True)
        # 空闲时长轮询，提交任务即可唤醒。领取和改状态在同一把锁内。
        def available():
            if self.active:
                return False
            job = next((j for j in self.jobs.values() if j['status'] == 'queued'), None)
            return job and self.preferred(job) == worker
        self.changed.wait_for(lambda: worker not in self.pages or available(), timeout=12)
        if not available():
            return 200, {}
        job = next(j for j in self.jobs.values() if j['status'] == 'queued')
        self.active, self.owner, self.last_seen = job, worker, time.monotonic()
        job.update(status='prompt' if job['mode'] in AI_MODES else 'caption', round=1, started_at=time.time())
        payload = dict(job)
        job.pop('image', None)
        return 200, payload

    def report(self, worker, data):
        job = self.active
        if not job or self.owner != worker or job['id'] != data.get('id'):
            return 409, {'error': 'job_inactive'}
        self.last_seen = time.monotonic()
        self.pages[worker]['seen'] = self.last_seen
        event = data.get('event')
        cancelling = job['status'] == 'cancelling'
        if event == 'heartbeat':
            if job['status'] == 'image' and data.get('prompt_id'):
                job['prompt_id'] = str(data['prompt_id'])[:128]
            return 200, {'cancel': cancelling}
        committed = event == 'data' and job['mode'] in PRESET_WRITES
        if event == 'cancelled' or (cancelling and not committed and event not in ('result', 'caption')):
            self.finish(job, 'cancelled')
            return 200, {'cancel': True}
        if event == 'failed':
            self.finish(job, 'failed', str(data.get('error') or 'generation_failed'))
        elif event == 'data' and isinstance(data.get('result'), dict) and (
                job['mode'] in (*QUERIES, *PRESET_WRITES, 'preview') or
                (job['mode'] == 'plan_story' and isinstance(data['result'].get('scenes'), list))):
            job['results'].append(data['result'])
            self.finish(job, 'done')
        elif (event in ('image', 'caption') and job['status'] in ('prompt', 'caption')
              and job['mode'] != 'plan_story'
              and (job['mode'] != 'illust_draw' or job['draw'] == (event == 'image'))):
            snapshot = {k: data[k] for k in SNAPSHOT if k in data}
            if event == 'caption':
                job['results'].append(dict(snapshot, images=[]))
                self.finish(job, 'done')
            else:
                job.update(status='image', **snapshot)
        elif event == 'result' and 'positive' in job and data.get('images'):
            snapshot = {k: job.pop(k) for k in SNAPSHOT if k in job}
            job.pop('prompt_id', None)
            job['results'].append(dict(snapshot, images=data['images'], settings=data.get('settings')))
            if cancelling or job['round'] == job['repeat']:
                self.finish(job, 'cancelled' if cancelling else 'done')
            else:
                job.update(status='caption' if job['mode'] == 'draw' else 'prompt', round=job['round'] + 1)
                return 200, {'next': True}
        else:
            return 409, {'error': 'invalid_event'}
        return 200, {}

    def route(self, method, path, data, *, tavern=False):
        self.expire()
        if method == 'POST' and path in PAGE_ROUTES:
            worker = data.get('worker')
            if not isinstance(worker, str) or not 1 <= len(worker) <= 64:
                return 400, {'error': 'invalid_worker'}
            if path == 'leave':
                self.pages.pop(worker, None)
                if worker == self.owner:
                    self.finish(self.active, 'failed', 'worker_disconnected')
                self.changed.notify_all()
                return 200, {}
            return self.poll(worker, data) if path == 'poll' else self.report(worker, data)
        queued = sum(j['status'] == 'queued' for j in self.jobs.values())
        ready = bool(self.preferred())
        if method == 'GET' and path == 'status':
            return 200, dict(version=2, online=bool(self.pages or self.active), ready=ready,
                             caption_ready=bool(self.preferred('read')), reverse_ready=bool(self.preferred('reverse')),
                             busy=bool(self.active), queued=queued, active_id=self.active['id'] if self.active else None)
        if method == 'GET' and path == 'capabilities':
            return 200, capabilities()
        if method == 'GET' and path == 'jobs':
            keys = ('id', 'mode', 'status', 'round', 'repeat', 'created_at', 'started_at', 'finished_at', 'prompt_id')
            return 200, {'jobs': [{k: j[k] for k in keys if k in j} for j in reversed(self.jobs.values())]}
        if method == 'POST' and path in ('jobs', 'batch'):
            batch = path == 'batch'
            items = data.get('jobs') if batch else [data]
            if batch and (set(data) != {'jobs'} or not isinstance(items, list) or not 1 <= len(items) <= MAX_BATCH):
                return 400, {'error': 'invalid_batch'}
            for i, item in enumerate(items):
                try:
                    validate(item)
                except (ValueError, RecursionError) as exc:
                    return 400, dict(error=str(exc), **({'index': i} if batch else {}))
            for item in items:
                if not self.preferred(item):
                    return 503, {'error': self.unavailable(item['mode'])}
            if queued + len(items) > MAX_BATCH:
                return 429, {'error': 'queue_full'}
            completed = [k for k, j in self.jobs.items() if j['status'] in TERMINAL]
            for key in completed[:-32]:
                del self.jobs[key]
            accepted = []
            for item in items:
                key = secrets.token_hex(16)
                job = dict(item, id=key, status='queued', round=0, results=[], created_at=time.time())
                if tavern and item['mode'] == 'draw' and item.get('temporary') and item.get('caption'):
                    job['_background'] = True
                self.jobs[key] = job
                accepted.append(public_job(job))
            self.changed.notify_all()
            return 202, {'jobs': accepted} if batch else accepted[0]
        match = re.fullmatch(r'jobs/([a-f0-9]{32})(/cancel)?', path)
        if match and match[1] in self.jobs:
            job = self.jobs[match[1]]
            if method == 'GET' and not match[2]:
                return 200, public_job(job)
            if method == 'POST' and match[2]:
                if job['status'] == 'queued':
                    self.finish(job, 'cancelled')
                elif job is self.active:
                    job['status'] = 'cancelling'
                return 200, public_job(job)
        return 404, {'error': 'not_found'}


def public_job(job):
    return {k: v for k, v in job.items() if k not in ('image', '_background')}


queue = AgentQueue()


def handle(handler):
    path = handler.path[len(PREFIX):]
    headers = handler.headers
    host = headers.get('Host')
    port = handler.server.server_address[1]
    origin = headers.get('Origin')
    page = path in PAGE_ROUTES
    same = origin == f'http://{host}'
    tavern = not page and is_st_origin(origin)
    site = headers.get('Sec-Fetch-Site')
    cors = {}

    def reply(code, payload):
        handler._send(code, 'application/json; charset=utf-8', payload, cors=cors, cache='no-store')

    # 浏览器 worker 必须同源，命令行客户端仍可无 Origin 调用普通路由。
    if (host not in (f'127.0.0.1:{port}', f'localhost:{port}')
            or (page and not same)
            or (origin is not None and not (same or tavern))
            or (site not in (None, 'same-origin', 'none')
                and not (not page and (same or tavern) and site == 'same-site')
                and not (tavern and site == 'cross-site'))
            or (handler.command == 'OPTIONS' and (page or not (same or tavern)))):
        handler.close_connection = True
        return reply(403, b'{"error":"origin_blocked"}')
    if tavern or handler.command == 'OPTIONS':
        cors.update({'Access-Control-Allow-Origin': origin, 'Vary': 'Origin'})
    if handler.command == 'OPTIONS':
        cors.update({'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                     'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600'})
        return reply(204, b'')
    data = {}
    if handler.command == 'POST':
        try:
            length = int(headers.get('Content-Length', 0))
            limit = 12 * 1024 * 1024 if path in ('jobs', 'batch') else 4 * 1024 * 1024
            if (headers.get_content_type() != 'application/json' or not 0 <= length <= limit
                    or headers.get('Transfer-Encoding')):
                raise ValueError()
            if length:
                data = json.loads(handler.rfile.read(length).decode('utf-8-sig'))
                json.dumps(data, ensure_ascii=False, allow_nan=False).encode('utf-8')
            if not isinstance(data, dict):
                raise ValueError()
        except (ValueError, RecursionError):
            handler.close_connection = True
            return reply(400, b'{"error":"invalid_json"}')
    with queue.changed:
        code, result = queue.route(handler.command, path, data, tavern=tavern)
        payload = json.dumps(result).encode()
    reply(code, payload)
