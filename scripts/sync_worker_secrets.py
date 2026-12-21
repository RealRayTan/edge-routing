#!/usr/bin/env python3
"""Sync private .work/ node secrets and subscription token to Cloudflare Worker."""
import argparse
import json
import os
import secrets
import subprocess
import tempfile
from pathlib import Path
from typing import Dict, Optional

ROOT = Path(__file__).resolve().parents[1]


def mask_token(token: str) -> str:
    """Return a masked representation of a secret token safe for terminal logs."""
    if len(token) <= 10:
        return "***"
    return f"{token[:6]}...{token[-4:]}"


def load_or_create_token(token_file: Path, rotate: bool = False) -> str:
    """Load the persisted subscription token or generate a new 32-byte hex token."""
    if not rotate and token_file.exists():
        existing = token_file.read_text(encoding="utf-8").strip()
        if existing:
            return existing

    token_file.parent.mkdir(parents=True, exist_ok=True)
    token = secrets.token_hex(32)
    fd = os.open(token_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(token + "\n")
    except Exception:
        raise
    os.chmod(token_file, 0o600)
    return token


def build_secrets_payload(root: Path, rotate_token: bool = False) -> Dict[str, str]:
    """Assemble the Wrangler secret bulk payload from .work/ files."""
    work_dir = root / ".work"
    profile_file = work_dir / "node-profile.json"
    if not profile_file.exists():
        raise RuntimeError(f"Missing required profile file: {profile_file}")

    profile_obj = json.loads(profile_file.read_text(encoding="utf-8"))
    if not isinstance(profile_obj, dict) or not profile_obj.get("uuid"):
        raise RuntimeError("Invalid .work/node-profile.json: missing uuid")

    ai_file = work_dir / "ai-node.json"
    if ai_file.exists():
        ai_obj = json.loads(ai_file.read_text(encoding="utf-8"))
        ai_json = json.dumps(ai_obj, ensure_ascii=False, separators=(",", ":"))
    else:
        ai_json = "[]"

    media_file = work_dir / "media-nodes.json"
    if media_file.exists():
        media_obj = json.loads(media_file.read_text(encoding="utf-8"))
        media_json = json.dumps(media_obj, ensure_ascii=False, separators=(",", ":"))
    else:
        media_json = "[]"

    token = load_or_create_token(work_dir / "worker-token.txt", rotate=rotate_token)

    payload: Dict[str, str] = {
        "SUB_TOKEN": token,
        "NODE_PROFILE_JSON": json.dumps(profile_obj, ensure_ascii=False, separators=(",", ":")),
        "AI_NODES_JSON": ai_json,
        "MEDIA_NODES_JSON": media_json,
    }

    dns_file = work_dir / "dns-switch.json"
    if dns_file.exists():
        dns_obj = json.loads(dns_file.read_text(encoding="utf-8"))
        if not isinstance(dns_obj, dict):
            raise RuntimeError("Invalid .work/dns-switch.json: expected JSON object")
        required_fields = ("entry_domain", "zone_id", "record_id", "api_token")
        cleaned = {}
        for field in required_fields:
            val = dns_obj.get(field)
            if not isinstance(val, str) or not val.strip():
                raise RuntimeError(f"Invalid .work/dns-switch.json: missing {field}")
            cleaned[field] = val.strip()

        if cleaned["api_token"].startswith("REPLACE_"):
            print("Skipped DNS_SWITCH_JSON: .work/dns-switch.json still has placeholder api_token.")
        else:
            payload["DNS_SWITCH_JSON"] = json.dumps(
                cleaned, ensure_ascii=False, separators=(",", ":")
            )

    return payload


def sync_secrets(
    root: Path = ROOT,
    dry_run: bool = False,
    rotate_token: bool = False,
    worker_url_host: str = "<worker>.workers.dev",
    runner=subprocess.run,
) -> Dict[str, str]:
    """Sync secrets to Cloudflare Worker via `npx wrangler secret bulk`."""
    payload = build_secrets_payload(root=root, rotate_token=rotate_token)
    masked = mask_token(payload["SUB_TOKEN"])
    keys_summary = ", ".join(sorted(payload.keys()))

    print(f"Prepared Worker secrets: {keys_summary}")
    print(f"Subscription URLs (token masked as {masked}):")
    print(f"  - Murge / Clash : https://{worker_url_host}/{masked}/clash")
    print(f"  - Shadowrocket  : https://{worker_url_host}/{masked}/shadowrocket")
    print(f"  - Health Check  : https://{worker_url_host}/{masked}/health")
    print(f"  - Switch Stable : https://{worker_url_host}/{masked}/switch?mode=stable")
    print(f"  - Switch Fast   : https://{worker_url_host}/{masked}/switch?mode=fast")
    print("Full token is stored locally in .work/worker-token.txt (never committed).")

    if dry_run:
        print("[dry-run] Skipped uploading secrets to Cloudflare.")
        return payload

    worker_dir = root / "worker"
    if not worker_dir.exists():
        raise RuntimeError(f"Missing worker directory: {worker_dir}")

    fd, tmp_path_str = tempfile.mkstemp(prefix="wrangler-secrets-", suffix=".json")
    tmp_path = Path(tmp_path_str)
    try:
        os.chmod(tmp_path, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
        runner(
            ["npx", "wrangler", "secret", "bulk", str(tmp_path)],
            cwd=worker_dir,
            check=True,
        )
    finally:
        if tmp_path.exists():
            tmp_path.unlink()

    print("Successfully synced Worker secrets via Wrangler.")
    return payload


def main(argv: Optional[list] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Sync .work/ node credentials to Cloudflare Worker Secrets."
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate files and print masked subscription URLs without uploading.",
    )
    parser.add_argument(
        "--rotate-token",
        action="store_true",
        help="Generate a new random SUB_TOKEN and overwrite .work/worker-token.txt.",
    )
    args = parser.parse_args(argv)
    sync_secrets(dry_run=args.dry_run, rotate_token=args.rotate_token)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
