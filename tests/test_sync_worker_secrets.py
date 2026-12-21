import io
import json
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import MagicMock

from scripts.sync_worker_secrets import (
    build_secrets_payload,
    load_or_create_token,
    mask_token,
    sync_secrets,
)


class SyncWorkerSecretsTests(unittest.TestCase):
    def _seed_work_dir(self, root: Path, with_ai: bool = True) -> None:
        work = root / ".work"
        work.mkdir(parents=True, exist_ok=True)
        (work / "node-profile.json").write_text(
            json.dumps(
                {
                    "type": "vless",
                    "uuid": "unit-test-uuid-secret-9999",
                    "server_port": 443,
                    "tls": {"enabled": True, "server_name": "test.pages.dev"},
                    "transport": {"type": "ws", "path": "/", "headers": {"Host": "test.pages.dev"}},
                }
            ),
            encoding="utf-8",
        )
        if with_ai:
            (work / "ai-node.json").write_text(
                json.dumps(
                    {
                        "name": "GCP-AI-SS",
                        "type": "ss",
                        "server": "198.51.100.10",
                        "port": 8443,
                        "cipher": "aes-256-gcm",
                        "password": "unit-test-ss-password-8888",
                        "dialer_proxy": "CF-MEDIA",
                    }
                ),
                encoding="utf-8",
            )

    def test_token_generation_reuse_and_rotation(self):
        with TemporaryDirectory() as tmp:
            token_path = Path(tmp) / ".work" / "worker-token.txt"
            t1 = load_or_create_token(token_path)
            self.assertEqual(len(t1), 64)
            t2 = load_or_create_token(token_path)
            self.assertEqual(t1, t2)
            t3 = load_or_create_token(token_path, rotate=True)
            self.assertEqual(len(t3), 64)
            self.assertNotEqual(t1, t3)

    def test_payload_with_and_without_ai_node(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._seed_work_dir(root, with_ai=True)
            payload_with_ai = build_secrets_payload(root)
            self.assertIn("SUB_TOKEN", payload_with_ai)
            self.assertEqual(
                json.loads(payload_with_ai["NODE_PROFILE_JSON"])["uuid"],
                "unit-test-uuid-secret-9999",
            )
            self.assertEqual(
                json.loads(payload_with_ai["AI_NODES_JSON"])["name"],
                "GCP-AI-SS",
            )

            (root / ".work" / "ai-node.json").unlink()
            payload_no_ai = build_secrets_payload(root)
            self.assertEqual(payload_no_ai["AI_NODES_JSON"], "[]")
            self.assertEqual(payload_no_ai["MEDIA_NODES_JSON"], "[]")

    def test_media_nodes_secret_included_and_masked(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._seed_work_dir(root, with_ai=True)
            (root / ".work" / "media-nodes.json").write_text(
                json.dumps([{"name": "WARP-AWG", "type": "wireguard", "private_key": "warp-priv-secret-xyz"}]),
                encoding="utf-8",
            )
            buf = io.StringIO()
            with redirect_stdout(buf):
                payload = sync_secrets(root=root, dry_run=True)
            self.assertIn("MEDIA_NODES_JSON", payload)
            self.assertEqual(json.loads(payload["MEDIA_NODES_JSON"])[0]["name"], "WARP-AWG")
            self.assertNotIn("warp-priv-secret-xyz", buf.getvalue())

    def test_dry_run_masks_all_secrets_in_output(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._seed_work_dir(root, with_ai=True)
            buf = io.StringIO()
            with redirect_stdout(buf):
                payload = sync_secrets(root=root, dry_run=True)

            output = buf.getvalue()
            self.assertIn(mask_token(payload["SUB_TOKEN"]), output)
            self.assertNotIn(payload["SUB_TOKEN"], output)
            self.assertNotIn("unit-test-uuid-secret-9999", output)
            self.assertNotIn("unit-test-ss-password-8888", output)

    def test_real_sync_invokes_wrangler_and_cleans_temp_file(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._seed_work_dir(root, with_ai=True)
            (root / "worker").mkdir()

            captured = {}

            def fake_runner(cmd, cwd=None, check=False):
                captured["cmd"] = cmd
                captured["cwd"] = cwd
                captured["check"] = check
                tmp_file = Path(cmd[-1])
                captured["exists_during_run"] = tmp_file.exists()
                captured["content_during_run"] = json.loads(tmp_file.read_text(encoding="utf-8"))
                return MagicMock(returncode=0)

            buf = io.StringIO()
            with redirect_stdout(buf):
                payload = sync_secrets(root=root, dry_run=False, runner=fake_runner)

            self.assertEqual(captured["cmd"][:3], ["npx", "wrangler", "secret"])
            self.assertEqual(captured["cmd"][3], "bulk")
            self.assertEqual(captured["cwd"], root / "worker")
            self.assertTrue(captured["check"])
            self.assertTrue(captured["exists_during_run"])
            self.assertEqual(captured["content_during_run"], payload)
            self.assertFalse(Path(captured["cmd"][-1]).exists())

    def test_dns_switch_secret_included_when_valid_and_skipped_when_placeholder(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._seed_work_dir(root, with_ai=True)
            dns_file = root / ".work" / "dns-switch.json"
            dns_file.write_text(
                json.dumps(
                    {
                        "entry_domain": "edge.example.test",
                        "zone_id": "zone-secret-111",
                        "record_id": "rec-secret-222",
                        "api_token": "REPLACE_WITH_SCOPED_TOKEN",
                    }
                ),
                encoding="utf-8",
            )
            buf = io.StringIO()
            with redirect_stdout(buf):
                payload_skipped = build_secrets_payload(root)
            self.assertNotIn("DNS_SWITCH_JSON", payload_skipped)
            self.assertIn("Skipped DNS_SWITCH_JSON", buf.getvalue())

            dns_file.write_text(
                json.dumps(
                    {
                        "entry_domain": "edge.example.test",
                        "zone_id": "zone-secret-111",
                        "record_id": "rec-secret-222",
                        "api_token": "cf-dns-token-secret-333",
                    }
                ),
                encoding="utf-8",
            )
            buf2 = io.StringIO()
            with redirect_stdout(buf2):
                payload_ok = sync_secrets(root=root, dry_run=True)
            self.assertIn("DNS_SWITCH_JSON", payload_ok)
            parsed_dns = json.loads(payload_ok["DNS_SWITCH_JSON"])
            self.assertEqual(parsed_dns["entry_domain"], "edge.example.test")
            output = buf2.getvalue()
            self.assertNotIn("edge.example.test", output)
            self.assertNotIn("zone-secret-111", output)
            self.assertNotIn("rec-secret-222", output)
            self.assertNotIn("cf-dns-token-secret-333", output)
