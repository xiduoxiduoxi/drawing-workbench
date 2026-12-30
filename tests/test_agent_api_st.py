import base64
import http.client
import http.server
import json
import os
import threading
import unittest
from unittest.mock import patch

from tools import agent_api, agent_schema, cors_proxy


class TavernHTTP(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), cors_proxy.H)
        cls.port = cls.server.server_port
        cls.local = f'http://127.0.0.1:{cls.port}'
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def setUp(self):
        self.start_patch = patch.object(agent_api, 'queue', agent_api.AgentQueue())
        self.queue = self.start_patch.start()
        self.addCleanup(self.start_patch.stop)

    def request(self, method, path, origin=None, site=None, data=None, host=None):
        headers = {'Content-Type': 'application/json'}
        if origin:
            headers['Origin'] = origin
        if site:
            headers['Sec-Fetch-Site'] = site
        if host:
            headers['Host'] = host
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=3)
        try:
            url = path if path.startswith('/') else '/api/agent/' + path
            conn.request(method, url, json.dumps(data) if data else None, headers)
            r = conn.getresponse()
            return r.status, r.headers, r.read()
        finally:
            conn.close()

    def test_clients(self):
        for origin, site in zip(agent_api.ST_DEFAULTS, ('same-site', 'cross-site')):
            for method, path, expected in [('GET', 'status', 200), ('GET', 'capabilities', 200),
                                           ('OPTIONS', 'jobs', 204), ('POST', 'jobs', 503),
                                           ('GET', 'jobs', 200), ('POST', 'batch', 400)]:
                with self.subTest(origin=origin, method=method, path=path):
                    code, h, body = self.request(method, path, origin, site, {'mode': 'presets'} if method == 'POST' else None)
                    self.assertEqual(code, expected)
                    self.assertEqual(h.get_all('Access-Control-Allow-Origin'), [origin])
                    self.assertEqual(h['Vary'], 'Origin')
                    if method == 'OPTIONS':
                        self.assertEqual(body, b'')
                        self.assertEqual(h['Access-Control-Allow-Methods'], 'GET, POST, OPTIONS')
                        self.assertEqual(h['Access-Control-Allow-Headers'], 'Content-Type')
                        self.assertEqual(h['Access-Control-Max-Age'], '600')
        self.assertEqual(self.request('GET', 'status')[:1], (200,))
        self.assertEqual(self.request('GET', 'status', self.local, 'same-site')[0], 200)
        self.assertEqual(self.request('GET', 'status', self.local, 'cross-site')[0], 403)
        self.assertEqual(self.request('GET', 'status', agent_api.ST_DEFAULTS[0], host='bad.test')[0], 403)

    def test_worker_is_same_origin_only(self):
        for origin in (*agent_api.ST_DEFAULTS, None, 'https://example.org'):
            for path in agent_api.PAGE_ROUTES:
                for method in ('POST', 'OPTIONS'):
                    code, h, _ = self.request(method, path, origin, data={'worker': 'w'})
                    self.assertEqual(code, 403)
                    self.assertIsNone(h['Access-Control-Allow-Origin'])
        self.assertEqual(self.request('POST', 'leave', self.local, 'same-origin', {'worker': 'w'})[0], 200)

    def test_allowlist(self):
        bad = ['*', 'null', 'http://localhost:0', 'http://localhost:65536', 'https://localhost:8000',
               'http://localhost:8000/', 'http://localhost.evil:8000', 'http://127.0.0.2:8000',
               'http://example.org:8000', 'http://127.0.0.1:8000@evil:8000']
        with patch.dict(os.environ, WB_ST_ORIGINS=', '.join([*bad, 'http://[::1]:8100', 'http://localhost:8001'])):
            for origin in bad:
                for method in ('OPTIONS', 'GET', 'POST'):
                    self.assertEqual(self.request(method, 'status', origin)[0], 403)
            for origin in ('http://[::1]:8100', 'http://localhost:8001'):
                self.assertEqual(self.request('GET', 'status', origin, 'cross-site')[0], 200)
                self.assertEqual(self.request('POST', 'poll', origin)[0], 403)

    @patch.object(cors_proxy, '_opener_for')
    def test_remote_view(self, opener):
        target = 'https://example.org/comfy'
        path = '/comfy_r/' + base64.urlsafe_b64encode(target.encode()).decode().rstrip('=')
        view = path + '/view?filename=x.png'
        response = opener.return_value.open.return_value.__enter__.return_value
        response.status, response.headers = 200, {'Content-Type': 'image/png'}
        response.read.return_value = b'png'
        for origin in agent_api.ST_DEFAULTS:
            code, h, data = self.request('GET', view, origin)
            self.assertEqual((code, data, h['Vary']), (200, b'png', 'Origin'))
            self.assertEqual(h.get_all('Access-Control-Allow-Origin'), [origin])
            self.assertEqual(opener.return_value.open.call_args.args[0].full_url, target + '/view?filename=x.png')
            for method, url in [('POST', view), ('HEAD', view), ('GET', path + '/prompt'),
                                ('GET', path + '/view/../prompt'), ('POST', path + '/prompt')]:
                self.assertEqual(self.request(method, url, origin)[0], 403)
        self.assertEqual(self.request('GET', view, 'https://example.org')[0], 403)
        self.assertEqual(opener.call_count, 2)
        self.assertEqual(self.request('POST', path + '/prompt', self.local)[0], 200)
        self.assertEqual(self.request('GET', '/comfy/view?filename=x.png', agent_api.ST_DEFAULTS[0])[2], b'png')

    def test_jobs(self):
        origin = agent_api.ST_DEFAULTS[1]
        worker = dict(worker='w', version=2, focus=1, ready=True)
        with self.queue.changed, patch.object(self.queue.changed, 'wait_for'):
            self.queue.poll('w', worker)
        for mode, params, events in [
            ('plan_story', {}, [('data', {'result': {'scenes': [{'anchor': 'A'}]}})]),
            ('illust_draw', {'focus': 'B', 'draw': False}, [('caption', {'caption': 'B'})]),
            ('illust_draw', {'focus': 'B'}, [('image', {'positive': 'B', 'caption': 'B'}),
                                             ('result', {'images': [{'url': '/i'}], 'settings': {'seed': 1}})])]:
            code, _, raw = self.request('POST', 'jobs', origin, 'cross-site', dict(mode=mode, text='AB', **params))
            self.assertEqual(code, 202)
            key = json.loads(raw)['id']
            job = json.loads(self.request('POST', 'poll', self.local, data=worker)[2])
            self.assertEqual((job['id'], job['status']), (key, 'prompt'))
            for event, payload in events:
                report = dict(worker='w', id=key, event=event, **payload)
                self.assertEqual(self.request('POST', 'report', self.local, data=report)[0], 200)
            out = json.loads(self.request('GET', 'jobs/' + key, origin)[2])
            self.assertEqual(out['status'], 'done')
            result = out['results'][0]
            if mode == 'plan_story':
                self.assertEqual(result, events[0][1]['result'])
            else:
                self.assertEqual(result['caption'], 'B')
                self.assertEqual(bool(result['images']), job['draw'])
        raw = self.request('POST', 'jobs', origin, data={'mode': 'plan_story', 'text': 'AB'})[2]
        path = 'jobs/' + json.loads(raw)['id'] + '/cancel'
        self.assertEqual(json.loads(self.request('POST', path, origin)[2])['status'], 'cancelled')


class Schema(unittest.TestCase):
    def test_valid(self):
        char = dict(name='Ann', traits='blue', outfit='')
        plan = agent_schema.validate(dict(mode='plan_story', text='A', context='x'*32000,
                                         characters=[dict(char, aliases='An')] * 40, options={'ai_preset': 'x'}))
        self.assertEqual((plan['count_min'], plan['count_max']), (3, 4))
        job = agent_schema.validate(dict(mode='illust_draw', text='A'*64000, focus='B'*8000,
                                        characters=[char] * 16, temporary=False, extra_hint='',
                                        options=dict(width=768, height=1344, char_lora={'name': 'x'}, seed='random',
                                                     save_as='image', subdir='a', engine_preset='e')))
        self.assertTrue(job['temporary'] and job['draw'])

    def test_invalid(self):
        char = {'name': 'x'}
        for mode, extra, count, limit, invalid in [
            ('plan_story', {}, 40, 32000, [dict(options={'preset': 'x'}), dict(count_min=True),
                dict(count_min=0), dict(count_max=11), dict(count_min=5, count_max=4),
                dict(characters=[dict(char, aliases='x'*513)])]),
            ('illust_draw', {'focus': 'f'}, 16, 16000, [dict(draw=1), dict(temporary=0), dict(focus=''),
                dict(focus='x'*8001), dict(options={'width': 777, 'height': 1024}),
                dict(characters=[dict(char, aliases='x')])])]:
            for fields in invalid + [dict(text=' '), dict(text='x'*64001), dict(context='x'*(limit+1)),
                    dict(extra_hint='x'*4001), dict(characters=[char]*(count+1)), dict(characters=[{}]),
                    dict(characters=[dict(char, traits='x'*2001)]), dict(characters=[dict(char, outfit=2)]),
                    dict(characters=[dict(char, photo='a')]), dict(unknown=True), dict(options=None)]:
                with self.subTest(mode=mode, keys=list(fields)), self.assertRaises(ValueError):
                    agent_schema.validate(dict(mode=mode, text='a', **extra) | fields)
