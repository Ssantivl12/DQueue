import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.build_languages import INSTRUMENTAL, PERFORMANCE, TABLES, build, prepare_tables


class LanguageIndexTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.paths = {name: self.root / name for name in TABLES}
        rows = {
            'language': [[1, 'eng', 'eng', 'en', 'English', 0, 'eng'],
                         [2, 'spa', 'spa', 'es', 'Spanish', 0, 'spa'],
                         [3, 'zxx', 'zxx', None, 'No linguistic content', 0, 'zxx'],
                         [4, 'aaa', 'aaa', None, 'Other', 0, 'aaa']],
            'work_language': [[1, 1, 0, None], [2, 2, 0, None], [3, 1, 0, None],
                              [3, 2, 0, None], [4, 3, 0, None], [5, 4, 0, None]],
            'link_type': [[1, None, 0, PERFORMANCE, 'recording', 'work', 'performance', '', '', '', '', None, 'f', 't', 0, 0],
                          [2, None, 0, '00000000-0000-0000-0000-000000000001', 'recording', 'work', 'other', '', '', '', '', None, 'f', 't', 0, 0]],
            'link_attribute_type': [[1, None, 1, 0, INSTRUMENTAL, 'instrumental', '', None]],
            'link_attribute': [[2, 1, None]],
            'link': [[i, 2 if i == 10 else 1, None, None, None, None, None, None, 0, None, 'f'] for i in range(1, 11)],
            'l_recording_work': [[i, link, rid, wid, 0, None, 0, '', ''] for i, link, rid, wid in [
                (1, 1, 1, 1), (2, 2, 2, 1), (3, 3, 3, 3), (4, 4, 4, 4),
                (5, 5, 5, 1), (6, 6, 5, 2), (7, 7, 6, 5), (8, 8, 7, 99),
                (9, 9, 8, 2), (10, 10, 9, 1)]],
            'isrc': [[i, rid, code, 0, None] for i, rid, code in [
                (1, 1, 'USAAA0000001'), (2, 2, 'USAAA0000002'), (3, 3, 'USAAA0000003'),
                (4, 4, 'USAAA0000004'), (5, 5, 'USAAA0000005'), (6, 6, 'USAAA0000006'),
                (7, 7, 'USAAA0000007'), (8, 8, 'USAAA0000008'), (9, 9, 'USAAA0000009'),
                (10, 1, 'USAAA0000010'), (11, 8, 'USAAA0000010'), (12, 1, 'bad'),
                (13, 1, 'USAAA0000001')]],
        }
        for name, values in rows.items():
            self.paths[name].write_text(''.join('\t'.join('\\N' if v is None else str(v) for v in row) + '\n' for row in values), encoding='utf-8')

    def test_conservative_index_and_binary_contract(self):
        output = self.root / 'result.bin'
        self.assertEqual(build(self.paths, output), 2)
        self.assertEqual(output.read_bytes(), b'USAAA0000001enUSAAA0000008es')

    def test_missing_tables_require_explicit_extraction(self):
        self.paths['isrc'].unlink()
        with self.assertRaises(FileNotFoundError):
            prepare_tables(self.root, self.root, False)
        with patch('scripts.build_languages.verified') as verify, patch('scripts.build_languages.extract') as extract:
            def create(_archive, paths):
                paths['isrc'].write_text('example')
            extract.side_effect = create
            prepare_tables(self.root, self.root, True)
            verify.assert_called_once()
            self.assertEqual(self.paths['isrc'].read_text(), 'example')


if __name__ == '__main__':
    unittest.main()
