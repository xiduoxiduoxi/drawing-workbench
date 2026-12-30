import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tools import cors_proxy as proxy


class CharacterLibraryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve() / 'char_lib'
        self.enterContext(patch.object(proxy, 'CHAR_LIB', str(self.root)))

    def test_manifest_round_trip_and_empty_seeded_library(self):
        raw = '红蔷薇，暗红长卷发，琥珀瞳\nblack_coat,  black_coat'
        items = [{'id': src, 'source': src, 'raw': raw, 'tg': ['black coat']}
                 for src in ('preset', 'auto', 'custom')]
        manifest = {'v': 1, 'seeded': True, 'groups': ['原创', '其他热门'], 'items': items}
        for count in (3, 0):
            manifest['items'] = items[:count]
            self.assertEqual(proxy._char_save(manifest), {'ok': True, 'count': count})
            saved = json.loads((self.root / 'chars.json').read_text(encoding='utf8'))
            self.assertEqual(proxy._char_library(saved), manifest)

    def test_old_manifest_and_invalid_fields(self):
        old = {'v': 1, 'groups': ['原创'], 'items': [{'id': 'old'}]}
        self.assertEqual(proxy._char_library(old), dict(old, seeded=False))
        invalid_manifests = [
            dict(old, seeded=1), dict(old, seeded='true'),
            dict(old, items=[{'id': str(i)} for i in range(101)]),
        ]
        for key, value in [('raw', []), ('raw', None), ('source', 'unknown'),
                           ('source', 1), ('img', '../bad.jpg')]:
            invalid_manifests.append(dict(old, items=[{'id': 'old', key: value}]))
        for invalid in invalid_manifests:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                proxy._char_save(invalid)
        self.assertFalse(self.root.exists())
