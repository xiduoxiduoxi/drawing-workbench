import email.utils
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tools import cors_proxy as proxy


class StaticRequest(unittest.TestCase):
    def request(self, path, method='GET', headers=None):
        handler = proxy.H.__new__(proxy.H)
        handler.command = method
        handler.headers = headers or {}
        handler.wfile = io.BytesIO()
        status, response = [], {}
        handler.send_response = status.append
        handler.send_header = response.__setitem__
        handler.end_headers = lambda: None
        handled = handler._static(path)
        self.assertEqual(handled, bool(status))
        return status[0] if handled else None, response, handler.wfile.getvalue()


class CheckoutTests(StaticRequest):
    def test_checkout_files(self):
        root = Path(proxy.ROOT)
        dist = Path(proxy.DIST)
        built = (dist / 'index.html').is_file()
        self.assertEqual(self.request('/')[2], ((dist if built else root) / 'index.html').read_bytes())
        self.assertEqual(self.request('/data/tags.js')[2], (root / 'data/tags.js').read_bytes())
        for name, mime in [('assets/lake-day.png', 'image/png'), ('assets/lake-night.png', 'image/png'),
                           ('assets/ripples.svg', 'image/svg+xml'), ('app.css', 'text/css; charset=utf-8'),
                           ('js/init.js', 'text/javascript; charset=utf-8')]:
            with self.subTest(path=name):
                code, headers, body = self.request('/' + name)
                self.assertEqual((code, headers['Content-Type']), (200, mime))
                expected = dist / name if built and (dist / name).is_file() else root / name
                self.assertEqual(body, expected.read_bytes())


class StaticTests(StaticRequest):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / 'site'
        self.dist = self.root / 'dist'
        self.data = self.root / 'data'
        for name in ('assets', 'js', 'data', 'dist/data', 'dist/assets'):
            (self.root / name).mkdir(parents=True, exist_ok=True)
        for name, body in {
            'index.html': b'legacy', 'dist/index.html': b'modern',
            'dist/assets/main.js': b'module', 'assets/lake-day.png': b'png',
            'app.css': b'style', 'js/init.js': b'classic',
            'data/tags.js': b'live', 'dist/data/tags.js': b'stale',
            'dist/data/missing.js': b'stale', 'data/private.txt': b'private',
            '../outside.js': b'outside',
        }.items():
            (self.root / name).write_bytes(body)
        overrides = patch.multiple(proxy, ROOT=str(self.root), DIST=str(self.dist), DATA=str(self.data))
        overrides.start()
        self.addCleanup(overrides.stop)

    def test_dist_and_live_catalogs(self):
        for path, body in {
            '/': b'modern', '/index.html': b'modern', '/assets/main.js': b'module',
            '/data/tags.js?v=1': b'live', '/assets/lake-day.png': b'png',
            '/app.css': b'style', '/js/init.js': b'classic',
        }.items():
            with self.subTest(path=path):
                code, _, data = self.request(path)
                self.assertEqual((code, data), (200, body))
        (self.data / 'tags.js').write_bytes(b'updated')
        self.assertEqual(self.request('/data/tags.js')[2], b'updated')
        self.assertIsNone(self.request('/data/missing.js')[0])

    def test_unbuilt_fallback(self):
        (self.dist / 'app.css').write_bytes(b'built')
        self.assertEqual(self.request('/app.css')[2], b'built')
        (self.dist / 'index.html').unlink()
        self.assertEqual(self.request('/')[2], b'legacy')
        self.assertEqual(self.request('/app.css')[2], b'style')
        self.assertIsNone(self.request('/assets/main.js')[0])

    def test_cache_and_head(self):
        st = (self.data / 'tags.js').stat()
        etag = '"%x-%x"' % (st.st_mtime_ns, st.st_size)
        modified = email.utils.formatdate(st.st_mtime, usegmt=True)
        code, headers, body = self.request('/data/tags.js', 'HEAD')
        self.assertEqual((code, body), (200, b''))
        self.assertEqual(headers, {
            'Content-Length': str(st.st_size), 'Content-Type': 'text/javascript; charset=utf-8',
            'Cache-Control': 'no-cache', 'ETag': etag, 'Last-Modified': modified,
        })
        self.assertEqual(self.request('/data/tags.js')[1], headers)
        for value in (etag, '*', '"old", W/' + etag):
            code, h, body = self.request('/data/tags.js', headers={'If-None-Match': value})
            self.assertEqual((code, body, h['Content-Length']), (304, b'', '0'))
            self.assertEqual((h['ETag'], h['Last-Modified']), (etag, modified))

    def test_invalid_paths(self):
        for path in ('/../outside.js', '/%2e%2e%2foutside.js', '/..%5coutside.js',
                     '/data/../js/init.js', '/data/%2e%2e%5cjs%5cinit.js',
                     '/data/private.txt', '/data//tags.js', '/data/./tags.js',
                     '/data/tags.js%00', '/C:/outside.js'):
            with self.subTest(path=path):
                self.assertIsNone(self.request(path)[0])

    def test_symlink_outside_data(self):
        try:
            (self.data / 'redirect.js').symlink_to(self.root / 'js/init.js')
        except OSError as exc:
            self.skipTest(str(exc))
        self.assertIsNone(self.request('/data/redirect.js')[0])


if __name__ == '__main__':
    unittest.main()
