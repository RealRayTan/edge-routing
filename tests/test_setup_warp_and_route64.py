import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from scripts.setup_warp_and_route64 import (
    build_awg_obfs_option,
    build_media_nodes_from_warp,
    import_route64_conf,
    parse_wireguard_conf,
)


SAMPLE_ROUTE64_CONF = """[Interface]
PrivateKey = r64PrivateKeyExampleBase64==
Address = 2a11:6c7:f49:e5::2/64

[Peer]
PublicKey = nhdwMiv71/NGSGGUWpWXvNyySZxabaskxAr3JvOi0X8=
AllowedIPs = ::/1, 8000::/1
Endpoint = 84.75.178.7:20229
PersistentKeepalive = 15

ping 2a11:6c7:f49:e5::1
"""

SAMPLE_GHOSTTUNNEL_CONF = """[Interface]
PrivateKey = ghostPrivateKeyBase64==
Address = 2a06:de01:c1:a414::2/64
PostUp = ip -6 route add default dev %i
PostDown = ip -6 route del default dev %i

[Peer]
PublicKey = ghostServerPubKey==
PresharedKey = ghostPskSecret==
AllowedIPs = ::/0
Endpoint = [2001:db8::1]:51820
PersistentKeepalive = 25
"""


class SetupWarpAndRoute64Tests(unittest.TestCase):
    def test_parse_route64_conf_strips_ping_and_sets_default_dns64(self):
        node = parse_wireguard_conf(SAMPLE_ROUTE64_CONF)
        self.assertEqual(node["name"], "ROUTE64-AI")
        self.assertEqual(node["type"], "wireguard")
        self.assertEqual(node["server"], "84.75.178.7")
        self.assertEqual(node["port"], 20229)
        self.assertEqual(node["ipv6"], "2a11:6c7:f49:e5::2/64")
        self.assertNotIn("ip", node)
        self.assertEqual(node["mtu"], 1280)
        self.assertEqual(node["persistent_keepalive"], 15)
        self.assertEqual(node["allowed_ips"], ["::/1", "8000::/1"])
        self.assertEqual(node["dns"], ["2602:fc59:b0:9e::64", "2001:67c:2960::64"])
        self.assertTrue(node["remote_dns_resolve"])

    def test_parse_ghosttunnel_conf_keeps_preshared_key_and_ipv6_endpoint(self):
        node = parse_wireguard_conf(SAMPLE_GHOSTTUNNEL_CONF, name="GHOST-AI")
        self.assertEqual(node["name"], "GHOST-AI")
        self.assertEqual(node["server"], "2001:db8::1")
        self.assertEqual(node["port"], 51820)
        self.assertEqual(node["preshared_key"], "ghostPskSecret==")

    def test_import_route64_preserves_existing_gcp_ai_node_and_upserts(self):
        with TemporaryDirectory() as tmp:
            work = Path(tmp) / ".work"
            work.mkdir()
            (work / "ai-node.json").write_text(
                json.dumps(
                    {
                        "name": "GCP-AI-SS",
                        "type": "ss",
                        "server": "198.51.100.10",
                        "port": 8443,
                        "password": "ss-password",
                        "dialer_proxy": "CF-MEDIA",
                    }
                ),
                encoding="utf-8",
            )
            conf = work / "route64.conf"
            conf.write_text(SAMPLE_ROUTE64_CONF, encoding="utf-8")

            import_route64_conf(conf, work)
            items = json.loads((work / "ai-node.json").read_text(encoding="utf-8"))
            self.assertEqual([i["name"] for i in items], ["ROUTE64-AI", "GCP-AI-SS"])

            # Re-importing updates in place without duplicating
            import_route64_conf(conf, work)
            items_again = json.loads((work / "ai-node.json").read_text(encoding="utf-8"))
            self.assertEqual([i["name"] for i in items_again], ["ROUTE64-AI", "GCP-AI-SS"])

    def test_awg_obfs_deterministic_and_media_nodes_builder(self):
        obfs1 = build_awg_obfs_option("priv-key-a", "162.159.192.1", 2408)
        obfs2 = build_awg_obfs_option("priv-key-a", "162.159.192.1", 2408)
        self.assertEqual(obfs1, obfs2)
        self.assertEqual((obfs1["s1"], obfs1["s2"], obfs1["h1"], obfs1["h4"]), (0, 0, 1, 4))
        self.assertTrue(obfs1["i1"].startswith("<r 2><b 0x"))

        creds = {
            "wireguard": {
                "private_key": "wg-priv==",
                "public_key": "wg-pub==",
                "address_v4": "172.16.0.2",
                "address_v6": "2606:4700:110::2",
            },
            "masque": {
                "private_key": "msq-priv==",
                "public_key": "msq-pub==",
                "address_v4": "172.16.0.2",
                "address_v6": "2606:4700:110::3",
            },
        }
        nodes = build_media_nodes_from_warp(creds)
        self.assertEqual([n["name"] for n in nodes], ["WARP-AWG"])
        self.assertIn("amnezia_wg_option", nodes[0])

        nodes_with_masque = build_media_nodes_from_warp(
            creds,
            h2_endpoint=("162.159.198.88", 443),
            h3_endpoint=("162.159.198.1", 443),
        )
        self.assertEqual([n["name"] for n in nodes_with_masque], ["WARP-AWG", "WARP-MASQUE-H2", "WARP-MASQUE-H3"])
        self.assertEqual(nodes_with_masque[1]["network"], "h2")
        self.assertEqual(nodes_with_masque[2]["network"], "quic")


if __name__ == "__main__":
    unittest.main()
