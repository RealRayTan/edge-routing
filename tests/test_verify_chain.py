import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from scripts.verify_chain import (
    classify_request,
    load_profile,
    make_config,
    parse_trace,
    verify_gemini_egress,
    verify_general_egress,
    verify_node_chain,
)


class VerifyChainTests(unittest.TestCase):
    def test_parse_trace_success(self):
        text = "fl=123f1\nh=speed.cloudflare.com\nip=104.28.167.95\nts=1697280000\ncolo=DFW\nloc=US\n"
        data = parse_trace(text)
        self.assertEqual(data.get('ip'), '104.28.167.95')
        self.assertEqual(data.get('colo'), 'DFW')
        self.assertEqual(data.get('loc'), 'US')

    def test_parse_trace_empty_and_malformed(self):
        self.assertEqual(parse_trace(''), {})
        self.assertEqual(parse_trace('invalid_lines_without_equals'), {})

    def test_make_config_binds_localhost_and_replaces_server(self):
        profile = {
            'type': 'vless',
            'uuid': 'u1',
            'server': '1.1.1.1',
            'server_port': 443,
            'tls': {'enabled': True, 'server_name': 'example.com'},
            'transport': {'type': 'ws', 'path': '/', 'headers': {'Host': 'example.com'}},
        }
        config = make_config(profile, '104.24.147.56', 18080)
        self.assertEqual(config['inbounds'][0]['listen'], '127.0.0.1')
        self.assertEqual(config['inbounds'][0]['listen_port'], 18080)
        self.assertEqual(config['outbounds'][0]['server'], '104.24.147.56')
        self.assertEqual(profile['server'], '1.1.1.1')

    def test_classify_request_handles_status_and_challenge(self):
        self.assertEqual(classify_request(28, 0, 0, 200, None, b''), 'timeout')
        self.assertEqual(classify_request(0, 403, 100, 200, None, b'denied'), 'unexpected_http_status')
        self.assertEqual(
            classify_request(0, 200, 200, 200, None, b'<title>Just a moment...</title>'),
            'challenge_page',
        )
        self.assertIsNone(classify_request(0, 200, 128, 200, b'ok', b'ok' + b'x' * 126))

    def test_load_profile_validates_tls_and_ws(self):
        valid = {
            'type': 'vless',
            'uuid': 'test-uuid',
            'server_port': 443,
            'tls': {'enabled': True, 'server_name': 'example.pages.dev'},
            'transport': {'type': 'ws', 'path': '/', 'headers': {'Host': 'example.pages.dev'}},
        }
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            with patch.dict(os.environ, {}, clear=True):
                with self.assertRaises(RuntimeError):
                    load_profile(work)
                (work / 'node-profile.json').write_text(json.dumps(valid))
                loaded = load_profile(work)
                self.assertEqual(loaded['uuid'], 'test-uuid')
                insecure = {**valid, 'tls': {'enabled': True, 'insecure': True, 'server_name': 'example.pages.dev'}}
                (work / 'node-profile.json').write_text(json.dumps(insecure))
                with self.assertRaises(RuntimeError):
                    load_profile(work)

    def test_verify_general_egress_passed(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            (directory / 'response.bin').write_text('{"ip": "1.2.3.4"}')
            with patch('scripts.verify_chain.proxy_request', return_value={'http_status': 200, 'duration_ms': 50.0, 'failure': None}):
                res = verify_general_egress(1080, directory)
                self.assertEqual(res['status'], 'passed')
                self.assertEqual(res['egress_ip'], '1.2.3.4')

    def test_verify_general_egress_failed(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            with patch('scripts.verify_chain.proxy_request', return_value={'http_status': 500, 'duration_ms': 0, 'failure': 'timeout'}):
                res = verify_general_egress(1080, directory)
                self.assertEqual(res['status'], 'failed')
                self.assertEqual(res['failure'], 'timeout')

    def test_verify_gemini_egress_passed(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            (directory / 'response.bin').write_bytes(b'<!DOCTYPE html><html><body>Gemini Welcome</body></html>')
            with patch('scripts.verify_chain.proxy_request', return_value={'http_status': 200, 'duration_ms': 80.0, 'failure': None}):
                res = verify_gemini_egress(1080, directory)
                self.assertEqual(res['status'], 'passed')
                self.assertEqual(res['reason'], 'accessible')

    def test_verify_gemini_egress_region_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            (directory / 'response.bin').write_bytes(b"Gemini isn't currently supported in your country")
            with patch('scripts.verify_chain.proxy_request', return_value={'http_status': 200, 'duration_ms': 80.0, 'failure': None}):
                res = verify_gemini_egress(1080, directory)
                self.assertEqual(res['status'], 'region_rejected')
                self.assertEqual(res['reason'], 'explicit_region_notice')

    def test_verify_gemini_egress_challenge_blocked(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            (directory / 'response.bin').write_bytes(b'<title>Sorry... Google</title><form action="recaptcha">')
            with patch('scripts.verify_chain.proxy_request', return_value={'http_status': 200, 'duration_ms': 80.0, 'failure': None}):
                res = verify_gemini_egress(1080, directory)
                self.assertEqual(res['status'], 'blocked')
                self.assertEqual(res['reason'], 'bot_or_captcha_challenge')

    def test_verify_gemini_egress_transport_failure(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            with patch('scripts.verify_chain.proxy_request', return_value={'http_status': 0, 'duration_ms': 0, 'failure': 'timeout'}):
                res = verify_gemini_egress(1080, directory)
                self.assertEqual(res['status'], 'failed')
                self.assertEqual(res['reason'], 'timeout')

    def test_verify_node_chain_defaults_to_general_egress_only(self):
        profile = {
            'type': 'vless',
            'uuid': 'test-uuid',
            'server_port': 443,
            'tls': {'enabled': True, 'server_name': 'example.pages.dev'},
            'transport': {'type': 'ws', 'path': '/', 'headers': {'Host': 'example.pages.dev'}},
        }
        proc = MagicMock()
        proc.poll.return_value = None
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            with patch('scripts.verify_chain.subprocess.Popen', return_value=proc), \
                 patch('scripts.verify_chain.socket.create_connection'), \
                 patch('scripts.verify_chain.verify_general_egress', return_value={'status': 'passed', 'egress_ip': '1.2.3.4', 'failure': None}), \
                 patch('scripts.verify_chain.verify_gemini_egress') as gemini_mock:
                report = verify_node_chain('104.24.147.56', profile, Path('/bin/true'), work)
                self.assertTrue(report['chain_healthy'])
                self.assertIsNone(report['gemini_check'])
                gemini_mock.assert_not_called()
                proc.terminate.assert_called_once()

    def test_verify_node_chain_with_check_gemini_requires_both(self):
        profile = {
            'type': 'vless',
            'uuid': 'test-uuid',
            'server_port': 443,
            'tls': {'enabled': True, 'server_name': 'example.pages.dev'},
            'transport': {'type': 'ws', 'path': '/', 'headers': {'Host': 'example.pages.dev'}},
        }
        proc = MagicMock()
        proc.poll.return_value = None
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            with patch('scripts.verify_chain.subprocess.Popen', return_value=proc), \
                 patch('scripts.verify_chain.socket.create_connection'), \
                 patch('scripts.verify_chain.verify_general_egress', return_value={'status': 'passed', 'egress_ip': '1.2.3.4', 'failure': None}), \
                 patch('scripts.verify_chain.verify_gemini_egress', return_value={'status': 'region_rejected', 'reason': 'explicit_region_notice'}):
                report = verify_node_chain('104.24.147.56', profile, Path('/bin/true'), work, check_gemini=True)
                self.assertFalse(report['chain_healthy'])
                self.assertEqual(report['failure'], 'explicit_region_notice')


if __name__ == '__main__':
    unittest.main()
