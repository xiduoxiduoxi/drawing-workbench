import os
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from tools import cors_proxy as proxy


class ComfyStartTests(unittest.TestCase):
    def post(self, action, **headers):
        handler = proxy.H.__new__(proxy.H)
        handler.path = '/__wb_comfy_start'
        handler.server = SimpleNamespace(server_address=('127.0.0.1', 8199))
        handler.headers = {'Host': '127.0.0.1:8199', 'Origin': 'http://127.0.0.1:8199',
                           'X-WB-Action': action, **headers}
        handler._reply = Mock()
        handler.do_POST()
        return handler._reply.call_args.args

    def test_fixed_actions_and_same_origin_only(self):
        with patch.object(proxy, '_start_local_comfy', return_value=({}, 200)) as start:
            for action, clean in [('start-local-comfy', False), ('start-local-comfy-clean', True)]:
                self.assertEqual(self.post(action)[1], 200)
                start.assert_called_once_with(clean=clean)
                start.reset_mock()
                self.assertEqual(self.post(action, Origin='http://localhost:8200')[1], 403)
                self.assertEqual(self.post(action, **{'Content-Length': '1'})[1], 403)
                start.assert_not_called()
            self.assertEqual(self.post('start-local-comfy-other')[1], 403)
            start.assert_not_called()

    @unittest.skipUnless(os.name == 'nt', 'Windows launcher')
    def test_launchers_share_the_process_and_never_fall_back(self):
        with (patch.object(proxy, '_comfy_process', None),
              patch.object(proxy, '_comfy_port_free', return_value=True),
              patch.object(proxy, '_local_comfy_ready', return_value=True),
              patch.object(proxy.os.path, 'isfile', return_value=True) as exists,
              patch.object(proxy.subprocess, 'Popen') as spawn):
            spawn.return_value.poll.return_value = None
            for clean, path in [(True, proxy.COMFY_CLEAN_LAUNCHER), (False, proxy.COMFY_LAUNCHER)]:
                self.assertEqual(proxy._start_local_comfy(clean=clean), ({'status': 'started'}, 200))
                self.assertEqual(spawn.call_args.args[0][-2], os.path.basename(path))
                self.assertEqual(spawn.call_args.kwargs['cwd'], os.path.dirname(path))
                self.assertEqual(proxy._start_local_comfy(clean=not clean), ({'status': 'running'}, 200))
                spawn.assert_called_once()
                spawn.reset_mock()
                proxy._comfy_process = None
            exists.return_value = False
            self.assertEqual(proxy._start_local_comfy(clean=True)[1], 404)
            spawn.assert_not_called()
