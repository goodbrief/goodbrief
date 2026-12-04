import base64
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from server import parser_input_bucket, validate_source, InputError, run, child_limits, inspect, process, PARSER_COMMANDS
from managed_probe import fixture, main as prove_managed_engine

VALID = "https://storage.googleapis.com/goodbrief-parser-inputs/parser-inputs/00000000-0000-0000-0000-000000000000.pdf?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Signature=test"


class ParserTests(unittest.TestCase):
    def test_only_google_engine_is_callable(self):
        self.assertEqual(os.getuid(), 65532)
        self.assertEqual(os.getgid(), 65532)
        self.assertEqual(PARSER_COMMANDS, {'gs'})
        self.assertEqual(shutil.which('gs'), '/usr/bin/gs')
        with tempfile.TemporaryDirectory() as name:
            for command in ('sh', 'python', 'sqlite3', 'tiffcrop', 'pdfinfo', 'opj_compress', 'apt', 'apt-get', 'dpkg'):
                with self.assertRaises(InputError): run(command, [], Path(name))

    def test_only_exact_private_input_capabilities(self):
        self.assertEqual(validate_source(VALID), VALID)
        for bad in ["http://169.254.169.254/", VALID.replace("storage.googleapis.com", "storage.googleapis.com.attacker.test"),
                    VALID.replace("parser-inputs/", "other/"), VALID.replace("https:", "http:"), VALID.split("?")[0]]:
            with self.assertRaises(InputError): validate_source(bad)

    def test_parser_input_bucket_binding(self):
        for settings, expected in [
            ({}, "goodbrief-parser-inputs"),
            ({"STORAGE_BUCKET_PARSER_INPUTS": "", "INPUT_BUCKET": ""}, "goodbrief-parser-inputs"),
            ({"STORAGE_BUCKET_PARSER_INPUTS": "", "INPUT_BUCKET": "example-existing"}, "example-existing"),
            ({"STORAGE_BUCKET_PARSER_INPUTS": "example.input_1", "INPUT_BUCKET": "example-existing"}, "example.input_1"),
        ]:
            with self.subTest(settings=settings), patch.dict(os.environ, settings, clear=True):
                self.assertEqual(parser_input_bucket(), expected)
                with patch("server.INPUT_BUCKET", parser_input_bucket()):
                    source = VALID.replace("goodbrief-parser-inputs", expected)
                    self.assertEqual(validate_source(source), source)
                    for other in {"example-other", expected + "-other", expected.replace(".", "x")} - {expected}:
                        with self.assertRaises(InputError):
                            validate_source(VALID.replace("goodbrief-parser-inputs", other))

    def test_parser_rejects_invalid_bucket_before_accepting_inputs(self):
        for name in ["STORAGE_BUCKET_PARSER_INPUTS", "INPUT_BUCKET"]:
            for value in ["ab", "a" * 64, "-abc", "abc.", "Mixed", "a/b", "abc\n",
                          "goog-name", "a-google-name", "a-g00gle-name", "999.2.3.4"]:
                with patch.dict(os.environ, {name: value}, clear=True):
                    with self.assertRaisesRegex(ValueError, name + ": expected a 3-63 character bucket name"):
                        parser_input_bucket()

    def test_actual_google_engine_and_existing_sandbox(self):
        prove_managed_engine()

    def process_fixture(self, **args):
        with patch('server.download', side_effect=lambda url,path: path.write_bytes(fixture())):
            return process({'source':VALID, **args})

    def test_same_inspect_text_render_slice_contract(self):
        data=self.process_fixture(operation='inspect')
        self.assertEqual(data['pageCount'], 2)
        self.assertIn('GoodBrief first page',data['text'])
        self.assertIn('GoodBrief second page',data['text'])
        self.assertEqual(len(data['text'].split('\f')),3)
        self.assertIn('GoodBrief second page',data['text'].split('\f')[1])
        self.assertEqual(self.process_fixture(operation='text')['text'],data['text'])
        image=base64.b64decode(self.process_fixture(operation='render',first=1,last=1)['dataBase64'])
        self.assertTrue(image.startswith(b'\xff\xd8'))
        sliced=base64.b64decode(self.process_fixture(operation='slice',first=2,last=2)['dataBase64'])
        self.assertTrue(sliced.startswith(b'%PDF-'))
        with tempfile.TemporaryDirectory() as name:
            directory=Path(name); pdf=directory/'slice.pdf';pdf.write_bytes(sliced)
            self.assertEqual(inspect(pdf,directory),1)

    def test_blank_cover_keeps_physical_page_number_for_search_and_ocr(self):
        with patch('server.download',side_effect=lambda url,path:path.write_bytes(fixture(('', 'GoodBrief second page')))):
            data=process({'source':VALID,'operation':'text'})
        pages=data['text'].split('\f')
        self.assertEqual(len(pages),3)
        self.assertEqual(pages[0].strip(),'')
        self.assertIn('GoodBrief second page',pages[1])
        self.assertEqual(pages[2],'')

    def test_untrusted_page_selection_never_becomes_code(self):
        for first,last in [(True,1),(1,True),(0,1),(-1,1),(1,301),(2,1),('1',1),('1 -dNOSAFER',1)]:
            with self.assertRaises(InputError): self.process_fixture(operation='slice',first=first,last=last)
        with self.assertRaises(InputError): self.process_fixture(operation='render',first=1,last=2)
        with self.assertRaises(InputError): self.process_fixture(operation='slice',first=1,last=15)
        with self.assertRaises(InputError): self.process_fixture(operation='slice',first=1,last=3)
        with self.assertRaises(InputError): self.process_fixture(operation='shell')

    def test_limits_are_enforced_in_real_child(self):
        result=subprocess.run([sys.executable,'-c','import socket; socket.socket()'],
            capture_output=True,preexec_fn=child_limits,env={'PATH':'/usr/bin:/bin'},timeout=5)
        self.assertNotEqual(result.returncode,0)
        self.assertIn(b'Operation not permitted',result.stderr)


if __name__ == '__main__': unittest.main()
