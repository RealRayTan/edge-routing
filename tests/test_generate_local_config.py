import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from scripts.generate_local_config import generate, generate_tv


class GenerateLocalConfigTests(unittest.TestCase):
    def test_generates_valid_flclash_config(self):
        with TemporaryDirectory() as temp_dir:
            temp_path = Path(temp_dir)
            (temp_path / 'ip.txt').write_text('104.16.39.201:443#CF-MEDIA\n')
            work_dir = temp_path / '.work'
            work_dir.mkdir()
            (work_dir / 'node-profile.json').write_text(json.dumps({
                'type': 'vless',
                'uuid': 'test-uuid-1234',
                'server_port': 443,
                'tls': {'enabled': True, 'server_name': 'test.pages.dev'},
                'transport': {'type': 'ws', 'path': '/', 'headers': {'Host': 'test.pages.dev'}}
            }))
            clients_dir = temp_path / 'clients'
            clients_dir.mkdir()
            (clients_dir / 'clash.yaml').write_text('rule-providers:\n  dummy: test\nrules:\n  - DIRECT\n')

            with patch('scripts.generate_local_config.ROOT', temp_path):
                generate()

            out_file = clients_dir / 'flclash.local.yaml'
            self.assertTrue(out_file.exists())
            content = out_file.read_text()
            self.assertIn('104.16.39.201', content)
            self.assertIn('test-uuid-1234', content)
            self.assertIn('test.pages.dev', content)
            self.assertIn('sniffer:', content)
            self.assertIn('dns:', content)
            self.assertIn('enhanced-mode: fake-ip', content)
            self.assertIn('https://223.5.5.5/dns-query', content)
            self.assertIn('rule-providers:', content)
            self.assertIn('rules:', content)

    def test_generates_flclash_config_with_optional_ai_node(self):
        with TemporaryDirectory() as temp_dir:
            temp_path = Path(temp_dir)
            (temp_path / 'ip.txt').write_text('104.16.39.201:443#CF-MEDIA\n')
            work_dir = temp_path / '.work'
            work_dir.mkdir()
            (work_dir / 'node-profile.json').write_text(json.dumps({
                'type': 'vless',
                'uuid': 'test-uuid-1234',
                'server_port': 443,
                'tls': {'enabled': True, 'server_name': 'test.pages.dev'},
                'transport': {'type': 'ws', 'path': '/', 'headers': {'Host': 'test.pages.dev'}}
            }))
            (work_dir / 'ai-node.json').write_text(json.dumps({
                'name': 'GCP-AI',
                'type': 'vless',
                'server': '198.51.100.10',
                'port': 443,
                'uuid': 'ai-uuid-5678',
                'flow': 'xtls-rprx-vision',
                'server_name': 'www.microsoft.com',
                'client_fingerprint': 'chrome',
                'public_key': 'test-pub-key',
                'short_id': 'abcd1234',
                'dialer_proxy': 'CF-MEDIA'
            }))
            clients_dir = temp_path / 'clients'
            clients_dir.mkdir()
            (clients_dir / 'clash.yaml').write_text('rule-providers:\n  dummy: test\nrules:\n  - DIRECT\n')

            with patch('scripts.generate_local_config.ROOT', temp_path):
                generate()

            content = (clients_dir / 'flclash.local.yaml').read_text()
            self.assertIn('name: "GCP-AI"', content)
            self.assertIn('198.51.100.10', content)
            self.assertIn('ai-uuid-5678', content)
            self.assertIn('public-key: test-pub-key', content)
            self.assertIn('short-id: abcd1234', content)
            self.assertIn('dialer-proxy: CF-MEDIA', content)
            self.assertIn('      - "GCP-AI"', content)

    def test_generates_flclash_config_with_shadowsocks_ai_node(self):
        with TemporaryDirectory() as temp_dir:
            temp_path = Path(temp_dir)
            (temp_path / 'ip.txt').write_text('104.25.240.67:443#CF-MEDIA\n')
            work_dir = temp_path / '.work'
            work_dir.mkdir()
            (work_dir / 'node-profile.json').write_text(json.dumps({
                'type': 'vless',
                'uuid': 'test-uuid-1234',
                'server_port': 443,
                'tls': {'enabled': True, 'server_name': 'test.pages.dev'},
                'transport': {'type': 'ws', 'path': '/', 'headers': {'Host': 'test.pages.dev'}}
            }))
            (work_dir / 'ai-node.json').write_text(json.dumps({
                'name': 'GCP-AI-SS',
                'type': 'ss',
                'server': '198.51.100.10',
                'port': 8443,
                'cipher': 'aes-256-gcm',
                'password': 'secret-ss-password',
                'dialer_proxy': 'CF-MEDIA'
            }))
            clients_dir = temp_path / 'clients'
            clients_dir.mkdir()
            (clients_dir / 'clash.yaml').write_text('rule-providers:\n  dummy: test\nrules:\n  - DIRECT\n')

            with patch('scripts.generate_local_config.ROOT', temp_path):
                generate()

            content = (clients_dir / 'flclash.local.yaml').read_text()
            self.assertIn('name: "GCP-AI-SS"', content)
            self.assertIn('type: ss', content)
            self.assertIn('port: 8443', content)
            self.assertIn('cipher: aes-256-gcm', content)
            self.assertIn('password: "secret-ss-password"', content)
            self.assertIn('dialer-proxy: CF-MEDIA', content)
            self.assertIn('      - "GCP-AI-SS"', content)
            self.assertNotIn('  - name: Discord', content)
            self.assertNotIn('  - name: Twitter/X', content)

    def test_generates_flat_select_group_for_multi_line_ip_txt(self):
        with TemporaryDirectory() as temp_dir:
            temp_path = Path(temp_dir)
            (temp_path / 'ip.txt').write_text(
                '104.17.214.48:443#CF-MEDIA\n'
                '104.25.183.85:443#CF-FAST\n'
            )
            work_dir = temp_path / '.work'
            work_dir.mkdir()
            (work_dir / 'node-profile.json').write_text(json.dumps({
                'type': 'vless',
                'uuid': 'test-uuid-1234',
                'server_port': 443,
                'tls': {'enabled': True, 'server_name': 'test.pages.dev'},
                'transport': {'type': 'ws', 'path': '/proxyip=1.2.3.4:443', 'headers': {'Host': 'test.pages.dev'}}
            }))
            (work_dir / 'ai-node.json').write_text(json.dumps({
                'name': 'GCP-AI-SS',
                'type': 'ss',
                'server': '198.51.100.10',
                'port': 8443,
                'cipher': 'aes-256-gcm',
                'password': 'secret-ss-password',
                'dialer_proxy': 'CF-MEDIA'
            }))
            clients_dir = temp_path / 'clients'
            clients_dir.mkdir()
            (clients_dir / 'clash.yaml').write_text('rule-providers:\n  dummy: test\nrules:\n  - DIRECT\n')

            with patch('scripts.generate_local_config.ROOT', temp_path):
                generate()

            content = (clients_dir / 'flclash.local.yaml').read_text()
            self.assertIn('name: "CF-MEDIA"', content)
            self.assertIn('name: "CF-FAST"', content)
            self.assertIn('server: 104.17.214.48', content)
            self.assertIn('server: 104.25.183.85', content)
            self.assertIn('dialer-proxy: CF-MEDIA', content)
            self.assertNotIn('CF-FALLBACK', content)
            media_section = content.split('  - name: 日常流媒体', 1)[1].split('  - name: AI-专线', 1)[0]
            self.assertLess(
                media_section.index('"CF-MEDIA"'),
                media_section.index('"CF-FAST"'),
            )

    def test_uses_entry_domain_when_dns_switch_configured(self):
        with TemporaryDirectory() as temp_dir:
            temp_path = Path(temp_dir)
            (temp_path / 'ip.txt').write_text(
                '104.16.39.201:443#CF-MEDIA\n'
                '172.64.154.1:443#CF-FAST\n'
            )
            work_dir = temp_path / '.work'
            work_dir.mkdir()
            (work_dir / 'node-profile.json').write_text(json.dumps({
                'type': 'vless',
                'uuid': 'test-uuid-1234',
                'server_port': 443,
                'tls': {'enabled': True, 'server_name': 'test.pages.dev'},
                'transport': {'type': 'ws', 'path': '/', 'headers': {'Host': 'test.pages.dev'}}
            }))
            (work_dir / 'dns-switch.json').write_text(json.dumps({
                'entry_domain': 'edge.example.test',
                'zone_id': 'zone-123',
                'record_id': 'rec-456',
                'api_token': 'tok-789',
            }))
            clients_dir = temp_path / 'clients'
            clients_dir.mkdir()
            (clients_dir / 'clash.yaml').write_text('rule-providers:\n  dummy: test\nrules:\n  - DIRECT\n')

            with patch('scripts.generate_local_config.ROOT', temp_path):
                generate()

            content = (clients_dir / 'flclash.local.yaml').read_text()
            self.assertIn('name: "CF-MEDIA"', content)
            self.assertIn('server: edge.example.test', content)
            self.assertNotIn('name: "CF-FAST"', content)
            self.assertNotIn('104.16.39.201', content)
            self.assertNotIn('172.64.154.1', content)
            fake_ip_section = content.split('fake-ip-filter:', 1)[1].split('default-nameserver:', 1)[0]
            self.assertIn('"edge.example.test"', fake_ip_section)

    def test_generates_warp_media_and_route64_wireguard_nodes(self):
        with TemporaryDirectory() as temp_dir:
            temp_path = Path(temp_dir)
            (temp_path / 'ip.txt').write_text('104.16.39.201:443#CF-MEDIA\n')
            work_dir = temp_path / '.work'
            work_dir.mkdir()
            (work_dir / 'node-profile.json').write_text(json.dumps({
                'type': 'vless',
                'uuid': 'test-uuid-1234',
                'server_port': 443,
                'tls': {'enabled': True, 'server_name': 'test.pages.dev'},
                'transport': {'type': 'ws', 'path': '/proxyip=1.2.3.4:443', 'headers': {'Host': 'test.pages.dev'}}
            }))
            (work_dir / 'media-nodes.json').write_text(json.dumps([
                {
                    'name': 'WARP-AWG',
                    'type': 'wireguard',
                    'server': '162.159.192.1',
                    'port': 2408,
                    'private_key': 'wg-priv-key==',
                    'public_key': 'wg-pub-key==',
                    'ip': '172.16.0.2',
                    'ipv6': '2606:4700:110::2/128',
                    'mtu': 1280,
                    'dns': ['1.1.1.1', '8.8.8.8'],
                    'amnezia_wg_option': {
                        'jc': 5, 'jmin': 20, 'jmax': 60,
                        's1': 0, 's2': 0, 'h1': 1, 'h2': 2, 'h3': 3, 'h4': 4,
                        'i1': '<r 2><b 0x8180>',
                    },
                },
                {
                    'name': 'WARP-MASQUE-H2',
                    'type': 'masque',
                    'server': '162.159.198.2',
                    'port': 443,
                    'network': 'h2',
                    'private_key': 'msq-priv-key==',
                    'public_key': 'msq-pub-key==',
                    'ip': '172.16.0.2/32',
                    'mtu': 1280,
                },
            ]))
            (work_dir / 'ai-node.json').write_text(json.dumps([
                {
                    'name': 'ROUTE64-AI',
                    'type': 'wireguard',
                    'server': '84.75.178.7',
                    'port': 20229,
                    'private_key': 'r64-priv==',
                    'public_key': 'r64-pub==',
                    'ipv6': '2a11:6c7:f49:e5::2/64',
                    'mtu': 1280,
                    'allowed_ips': ['::/1', '8000::/1'],
                    'dns': ['2602:fc59:b0:9e::64', '2001:67c:2960::64'],
                },
                {
                    'name': 'GCP-AI-SS',
                    'type': 'ss',
                    'server': '198.51.100.10',
                    'port': 8443,
                    'cipher': 'aes-256-gcm',
                    'password': 'secret-ss-password',
                    'dialer_proxy': 'CF-MEDIA',
                },
            ]))
            clients_dir = temp_path / 'clients'
            clients_dir.mkdir()
            (clients_dir / 'clash.yaml').write_text('rule-providers:\n  dummy: test\nrules:\n  - DIRECT\n')

            with patch('scripts.generate_local_config.ROOT', temp_path):
                generate()

            content = (clients_dir / 'flclash.local.yaml').read_text()
            self.assertIn('ipv6: true', content)
            self.assertIn('name: "WARP-AWG"', content)
            self.assertIn('amnezia-wg-option: {jc: 5, jmin: 20, jmax: 60, s1: 0, s2: 0, h1: 1, h2: 2, h3: 3, h4: 4}', content)
            self.assertNotIn('i1:', content)
            self.assertIn('name: "WARP-MASQUE-H2"', content)
            self.assertIn('type: masque', content)
            self.assertIn('network: h2', content)
            self.assertIn('name: "ROUTE64-AI"', content)
            self.assertIn('dns: ["2602:fc59:b0:9e::64", "2001:67c:2960::64"]', content)
            media_section = content.split('  - name: 日常流媒体', 1)[1].split('  - name: AI-专线', 1)[0]
            self.assertIn('"WARP-AWG"', media_section)
            self.assertIn('"WARP-MASQUE-H2"', media_section)
            self.assertLess(media_section.index('"WARP-AWG"'), media_section.index('"CF-MEDIA"'))
            ai_section = content.split('  - name: AI-专线', 1)[1].split('rule-providers:', 1)[0]
            self.assertIn('"ROUTE64-AI"', ai_section)
            self.assertNotIn('"WARP-AWG"', ai_section)
            self.assertNotIn('  - name: Discord', content)

    def test_generates_lean_tv_profile_for_webos_mihomo(self):
        with TemporaryDirectory() as temp_dir:
            temp_path = Path(temp_dir)
            (temp_path / 'ip.txt').write_text('104.16.39.201:443#CF-MEDIA\n')
            work_dir = temp_path / '.work'
            work_dir.mkdir()
            (work_dir / 'node-profile.json').write_text(json.dumps({
                'type': 'vless',
                'uuid': 'test-uuid-1234',
                'server_port': 443,
                'tls': {'enabled': True, 'server_name': 'test.pages.dev'},
                'transport': {'type': 'ws', 'path': '/proxyip=1.2.3.4:443', 'headers': {'Host': 'test.pages.dev'}}
            }))
            (work_dir / 'media-nodes.json').write_text(json.dumps([
                {
                    'name': 'WARP-AWG',
                    'type': 'wireguard',
                    'server': '162.159.195.1',
                    'port': 2408,
                    'private_key': 'wg-priv-key==',
                    'public_key': 'wg-pub-key==',
                    'ip': '172.16.0.2',
                    'ipv6': '2606:4700:110::2/128',
                    'mtu': 1280,
                    'dns': ['1.1.1.1', '8.8.8.8'],
                    'amnezia_wg_option': {
                        'jc': 4, 'jmin': 10, 'jmax': 50,
                        's1': 0, 's2': 0, 'h1': 1, 'h2': 2, 'h3': 3, 'h4': 4,
                        'i1': '<r 2><b 0x8180>',
                    },
                },
            ]))
            (work_dir / 'ai-node.json').write_text(json.dumps([
                {
                    'name': 'GCP-AI-SS',
                    'type': 'ss',
                    'server': '198.51.100.10',
                    'port': 8443,
                    'cipher': 'aes-256-gcm',
                    'password': 'secret-ss-password',
                },
            ]))
            clients_dir = temp_path / 'clients'
            clients_dir.mkdir()
            (clients_dir / 'tv-clash.yaml').write_text(
                'rule-providers:\n  cncidr:\n    type: http\nrules:\n  - RULE-SET,cncidr,DIRECT,no-resolve\n  - MATCH,TV-PROXY\n'
            )

            with patch('scripts.generate_local_config.ROOT', temp_path):
                out_file = generate_tv(interface_name='wlan0')

            self.assertEqual(out_file, clients_dir / 'tv.local.yaml')
            content = out_file.read_text()
            self.assertIn('socks-port: 10801', content)
            self.assertIn('find-process-mode: off', content)
            self.assertIn('file-descriptor: 3', content)
            self.assertIn('mtu: 1280', content)
            self.assertIn('inet6-address: []', content)
            self.assertIn('auto-route: false', content)
            self.assertIn('external-controller-unix: /tmp/tv-vpn/ctrl.sock', content)
            self.assertIn('name: "WARP-AWG"', content)
            self.assertIn('name: "CF-MEDIA"', content)
            self.assertIn('path: "/proxyip=1.2.3.4:443"', content)
            self.assertNotIn('i1:', content)
            self.assertNotIn('GCP-AI-SS', content)
            self.assertNotIn('AI-专线', content)
            self.assertNotIn('NETFLIX', content)
            tv_group = content.split('  - name: "TV-PROXY"', 1)[1].split('rule-providers:', 1)[0]
            self.assertLess(tv_group.index('"WARP-AWG"'), tv_group.index('"CF-MEDIA"'))
            self.assertIn('RULE-SET,cncidr,DIRECT,no-resolve', content)
