#!/usr/bin/env python3
"""Local helper for registering Cloudflare WARP credentials, probing endpoints, and importing Route64 .conf."""
import argparse
import base64
import datetime
import hashlib
import json
import os
import re
import secrets
import socket
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parents[1]

WG_SERVER_PUBLIC_KEY = "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo="
MASQUE_EDGE_URI = "https://cloudflareaccess.com"
MASQUE_EDGE_SNI = "www.temu.com"
MASQUE_PUBLIC_KEY_FALLBACK = (
    "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEIaU7MToJm9NKp8YfGxR6r+/h4mcG7SxI8tsW8OR1A5tv/zCzVbCRRh2t87/kxnP6lAy0lkr7qYwu+ox+k3dr6w=="
)

REG_ENDPOINTS = [
    ("https://api.cloudflareclient.com/v0a4471", "a-6.35-4471", "WARP for Android"),
    ("https://api.cloudflareclient.com/v0a2158", "a-6.11-2223", "okhttp/3.12.1"),
    ("https://api.cloudflareclient.com/v0a1922", "a-6.10-1922", "okhttp/3.12.1"),
]

AWG_I1_PROFILES = [
    ("www.cloudflare.com", ["104.16.123.96", "104.16.124.96"]),
    ("www.shopify.com", ["23.227.38.65", "23.227.38.74"]),
    ("www.canva.com", ["104.16.102.112", "104.16.103.112"]),
    ("www.paypal.com", ["151.101.1.21", "151.101.65.21"]),
    ("www.digitalocean.com", ["104.16.181.15", "104.16.182.15"]),
    ("about.gitlab.com", ["172.65.251.78"]),
]
AWG_I1_TTL = [60, 120, 300, 600]

DEFAULT_AWG_CANDIDATES = [
    ("162.159.192.1", 2408),
    ("162.159.193.1", 2408),
    ("162.159.195.1", 2408),
    ("188.114.96.1", 2408),
    ("188.114.97.1", 2408),
    ("188.114.98.1", 2408),
    ("188.114.99.1", 2408),
    ("162.159.192.10", 500),
    ("162.159.193.10", 4500),
    ("188.114.97.10", 1701),
]

DEFAULT_MASQUE_H2_CANDIDATES = [
    ("162.159.198.88", 443),
    ("162.159.199.55", 443),
    ("162.159.198.55", 443),
    ("162.159.199.88", 443),
    ("162.159.198.88", 8443),
    ("162.159.199.55", 4443),
]

DEFAULT_MASQUE_H3_CANDIDATES = [
    ("162.159.198.1", 443),
    ("162.159.198.2", 443),
    ("162.159.199.1", 443),
    ("162.159.199.2", 443),
    ("162.159.198.1", 4443),
    ("162.159.199.1", 8443),
]

DEFAULT_DNS64 = ["2602:fc59:b0:9e::64", "2001:67c:2960::64"]


def _write_secret_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(data, handle, indent=2, ensure_ascii=False)
        handle.write("\n")
    os.chmod(path, 0o600)


def _pem_to_b64_der(pem: str) -> str:
    if not pem:
        return ""
    if "-----" not in pem:
        return re.sub(r"\s+", "", pem)
    stripped = re.sub(r"-----[^-]+-----", "", pem)
    return re.sub(r"\s+", "", stripped)


def generate_x25519_keypair() -> Tuple[str, str]:
    """Generate a WireGuard Curve25519 (private_b64, public_b64) pair using openssl."""
    priv_pem = subprocess.check_output(
        ["openssl", "genpkey", "-algorithm", "X25519"],
        stderr=subprocess.DEVNULL,
    )
    priv_der = subprocess.check_output(
        ["openssl", "pkey", "-outform", "DER"],
        input=priv_pem,
        stderr=subprocess.DEVNULL,
    )
    pub_der = subprocess.check_output(
        ["openssl", "pkey", "-pubout", "-outform", "DER"],
        input=priv_pem,
        stderr=subprocess.DEVNULL,
    )
    # RFC 8410 PKCS#8 X25519 DER ends with the 32-byte raw private key; SPKI DER ends with 32-byte raw public key.
    raw_priv = priv_der[-32:]
    raw_pub = pub_der[-32:]
    return base64.b64encode(raw_priv).decode("ascii"), base64.b64encode(raw_pub).decode("ascii")


def generate_p256_masque_keypair() -> Tuple[str, str]:
    """Generate a P-256 (sec1_priv_b64, spki_pub_b64) keypair for Cloudflare MASQUE."""
    ec_pem = subprocess.check_output(
        ["openssl", "ecparam", "-name", "prime256v1", "-genkey", "-noout"],
        stderr=subprocess.DEVNULL,
    )
    sec1_der = subprocess.check_output(
        ["openssl", "ec", "-outform", "DER"],
        input=ec_pem,
        stderr=subprocess.DEVNULL,
    )
    spki_der = subprocess.check_output(
        ["openssl", "ec", "-pubout", "-outform", "DER"],
        input=ec_pem,
        stderr=subprocess.DEVNULL,
    )
    return base64.b64encode(sec1_der).decode("ascii"), base64.b64encode(spki_der).decode("ascii")


def build_awg_obfs_option(private_key: str, server: str, port: int) -> Dict[str, Any]:
    """Deterministically derive per-device AmneziaWG obfuscation parameters."""
    seed = hashlib.md5(f"{private_key}|{server}|{port}|awg-obfs".encode("utf-8")).hexdigest()

    def pick(start: int, span: int) -> int:
        return int(seed[start : start + 4], 16) % span

    jc = 4 + pick(0, 3)
    jmin = 10 + pick(4, 41)
    jmax = jmin + 20 + pick(8, 81 - jmin)

    host, ips = AWG_I1_PROFILES[pick(12, len(AWG_I1_PROFILES))]
    ip_octets = [int(x) for x in ips[pick(16, len(ips))].split(".")]
    ttl = AWG_I1_TTL[pick(20, len(AWG_I1_TTL))]

    pkt = bytearray([0x81, 0x80, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00])
    for label in host.split("."):
        encoded = label.encode("ascii")
        pkt.append(len(encoded))
        pkt.extend(encoded)
    pkt.extend([0x00, 0x00, 0x01, 0x00, 0x01])
    pkt.extend([0xC0, 0x0C, 0x00, 0x01, 0x00, 0x01])
    pkt.extend(ttl.to_bytes(4, "big"))
    pkt.extend([0x00, 0x04])
    pkt.extend(ip_octets)

    return {
        "jc": jc,
        "jmin": jmin,
        "jmax": jmax,
        "s1": 0,
        "s2": 0,
        "h1": 1,
        "h2": 2,
        "h3": 3,
        "h4": 4,
        "i1": f"<r 2><b 0x{pkt.hex()}>",
    }


def _warp_api_request(
    suffix: str,
    method: str,
    body: Dict[str, Any],
    token: Optional[str] = None,
    timeout: int = 12,
) -> Dict[str, Any]:
    last_error = "unknown"
    payload = json.dumps(body).encode("utf-8")
    for base_url, cf_ver, ua in REG_ENDPOINTS:
        url = f"{base_url}{suffix}"
        headers = {
            "Content-Type": "application/json; charset=UTF-8",
            "CF-Client-Version": cf_ver,
            "User-Agent": ua,
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"
        req = urllib.request.Request(url, data=payload, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            last_error = f"HTTP {exc.code}"
            if exc.code in (429, 403):
                continue
        except Exception as exc:
            last_error = str(exc)
    raise RuntimeError(f"Cloudflare WARP API {method} {suffix} failed: {last_error}")


def _reg_step1_body(wg_pub: str) -> Dict[str, Any]:
    tos = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    return {
        "key": wg_pub,
        "install_id": "",
        "fcm_token": "",
        "tos": tos,
        "model": "PC",
        "serial_number": secrets.token_hex(8),
        "key_type": "curve25519",
        "tunnel_type": "wireguard",
        "locale": "en_US",
        "warp_enabled": True,
    }


def register_warp_credentials(work_dir: Path) -> Dict[str, Any]:
    """Register fresh free Cloudflare WARP WireGuard + MASQUE device credentials."""
    wg_priv, wg_pub = generate_x25519_keypair()
    wg_resp = _warp_api_request("/reg", "POST", _reg_step1_body(wg_pub))
    wg_cfg = wg_resp.get("config", {})
    wg_iface = wg_cfg.get("interface", {}).get("addresses", {})
    wg_peers = wg_cfg.get("peers") or [{}]
    wg_server_pub = wg_peers[0].get("public_key") or WG_SERVER_PUBLIC_KEY

    # Register separate device and upgrade it to MASQUE secp256r1
    _, throwaway_pub = generate_x25519_keypair()
    m1 = _warp_api_request("/reg", "POST", _reg_step1_body(throwaway_pub))
    m_priv_sec1, m_pub_spki = generate_p256_masque_keypair()
    m2 = _warp_api_request(
        f"/reg/{m1['id']}",
        "PATCH",
        {
            "key": m_pub_spki,
            "key_type": "secp256r1",
            "tunnel_type": "masque",
        },
        token=m1["token"],
    )
    m_cfg = m2.get("config", {})
    m_iface = m_cfg.get("interface", {}).get("addresses", {})
    m_peers = m_cfg.get("peers") or [{}]
    m_peer_pub = _pem_to_b64_der(m_peers[0].get("public_key", "")) or MASQUE_PUBLIC_KEY_FALLBACK

    creds = {
        "registered_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "wireguard": {
            "device_id": wg_resp.get("id", ""),
            "private_key": wg_priv,
            "public_key": wg_server_pub,
            "address_v4": wg_iface.get("v4", "172.16.0.2"),
            "address_v6": wg_iface.get("v6", ""),
        },
        "masque": {
            "device_id": m2.get("id", ""),
            "private_key": m_priv_sec1,
            "public_key": m_peer_pub,
            "address_v4": m_iface.get("v4", "172.16.0.2"),
            "address_v6": m_iface.get("v6", ""),
        },
    }
    _write_secret_json(work_dir / "warp-credentials.json", creds)
    return creds


def build_media_nodes_from_warp(
    creds: Dict[str, Any],
    awg_endpoint: Tuple[str, int] = ("162.159.192.1", 2408),
    h2_endpoint: Optional[Tuple[str, int]] = None,
    h3_endpoint: Optional[Tuple[str, int]] = None,
) -> List[Dict[str, Any]]:
    """Build curated WARP-AWG (plus optional MASQUE H2/H3) node configs."""
    wg = creds["wireguard"]
    msq = creds.get("masque") or {}

    awg_ip, awg_port = awg_endpoint

    awg_node: Dict[str, Any] = {
        "name": "WARP-AWG",
        "type": "wireguard",
        "server": awg_ip,
        "port": awg_port,
        "private_key": wg["private_key"],
        "public_key": wg.get("public_key") or WG_SERVER_PUBLIC_KEY,
        "ip": wg.get("address_v4") or "172.16.0.2",
        "mtu": 1280,
        "persistent_keepalive": 25,
        "udp": True,
        "remote_dns_resolve": True,
        "dns": ["1.1.1.1", "8.8.8.8"],
        "amnezia_wg_option": build_awg_obfs_option(wg["private_key"], awg_ip, awg_port),
    }
    if wg.get("address_v6"):
        awg_node["ipv6"] = wg["address_v6"]

    nodes = [awg_node]

    if h2_endpoint is not None and msq.get("private_key"):
        h2_ip, h2_port = h2_endpoint
        h2_node: Dict[str, Any] = {
            "name": "WARP-MASQUE-H2",
            "type": "masque",
            "server": h2_ip,
            "port": h2_port,
            "network": "h2",
            "uri": MASQUE_EDGE_URI,
            "sni": MASQUE_EDGE_SNI,
            "private_key": msq["private_key"],
            "public_key": msq.get("public_key") or MASQUE_PUBLIC_KEY_FALLBACK,
            "ip": msq.get("address_v4") or "172.16.0.2",
            "mtu": 1280,
            "udp": True,
            "congestion_controller": "bbr",
            "remote_dns_resolve": True,
            "dns": ["1.1.1.1", "8.8.8.8"],
        }
        if msq.get("address_v6"):
            h2_node["ipv6"] = msq["address_v6"]
        nodes.append(h2_node)

    if h3_endpoint is not None and msq.get("private_key"):
        h3_ip, h3_port = h3_endpoint
        h3_node: Dict[str, Any] = {
            "name": "WARP-MASQUE-H3",
            "type": "masque",
            "server": h3_ip,
            "port": h3_port,
            "network": "quic",
            "uri": MASQUE_EDGE_URI,
            "sni": MASQUE_EDGE_SNI,
            "private_key": msq["private_key"],
            "public_key": msq.get("public_key") or MASQUE_PUBLIC_KEY_FALLBACK,
            "ip": msq.get("address_v4") or "172.16.0.2",
            "mtu": 1280,
            "udp": True,
            "congestion_controller": "bbr",
            "remote_dns_resolve": True,
            "dns": ["1.1.1.1", "8.8.8.8"],
        }
        if msq.get("address_v6"):
            h3_node["ipv6"] = msq["address_v6"]
        nodes.append(h3_node)

    return nodes


def _get_interface_ipv4(interface: str) -> Optional[str]:
    try:
        out = subprocess.check_output(["ipconfig", "getifaddr", interface], text=True, stderr=subprocess.DEVNULL).strip()
        return out or None
    except Exception:
        return None


def _ping_candidate(ip: str, interface: Optional[str], count: int = 8) -> Tuple[float, float]:
    """Return (loss_pct, avg_ms) via physical interface ping; 100.0 / 9999.0 on failure."""
    cmd = ["ping", "-c", str(count), "-i", "0.2", "-W", "1500"]
    if interface:
        cmd.extend(["-b", interface])
    cmd.append(ip)
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
    text = res.stdout + "\n" + res.stderr
    loss_match = re.search(r"([0-9]+(?:\.[0-9]+)?)%\s+packet loss", text)
    rtt_match = re.search(r"min/avg/max/[^=]+=\s*[0-9.]+/([0-9.]+)/", text)
    loss = float(loss_match.group(1)) if loss_match else 100.0
    avg = float(rtt_match.group(1)) if rtt_match else 9999.0
    return loss, avg


def _tcp_connect_ms(ip: str, port: int, bind_ip: Optional[str], timeout: float = 2.5) -> Optional[float]:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    try:
        if bind_ip:
            sock.bind((bind_ip, 0))
        t0 = time.monotonic()
        sock.connect((ip, port))
        return round((time.monotonic() - t0) * 1000.0, 1)
    except OSError:
        return None
    finally:
        sock.close()


def probe_best_warp_endpoints(interface: Optional[str] = "en0") -> Dict[str, Tuple[str, int]]:
    """Probe WARP candidate endpoints over the physical network interface."""
    bind_ip = _get_interface_ipv4(interface) if interface else None

    awg_results = []
    for ip, port in DEFAULT_AWG_CANDIDATES:
        loss, avg = _ping_candidate(ip, interface=interface, count=8)
        awg_results.append((loss, avg, ip, port))
    awg_results.sort()
    best_awg = (awg_results[0][2], awg_results[0][3])

    h2_results = []
    for ip, port in DEFAULT_MASQUE_H2_CANDIDATES:
        tcp_ms = _tcp_connect_ms(ip, port, bind_ip=bind_ip)
        loss, avg = _ping_candidate(ip, interface=interface, count=6)
        score_ms = tcp_ms if tcp_ms is not None else 9999.0
        h2_results.append((0 if tcp_ms is not None else 1, loss, score_ms, avg, ip, port))
    h2_results.sort()
    best_h2 = (h2_results[0][4], h2_results[0][5])

    print(
        f"Probe summary (iface={interface or 'default'}): "
        f"AWG={best_awg[0]}:{best_awg[1]} (loss={awg_results[0][0]}%, rtt={awg_results[0][1]:.1f}ms), "
        f"MASQUE-H2={best_h2[0]}:{best_h2[1]} (loss={h2_results[0][1]}%, tcp={h2_results[0][2]}ms)"
    )
    return {"awg": best_awg, "h2": best_h2}


def _split_endpoint(endpoint: str) -> Tuple[str, int]:
    ep = endpoint.strip()
    if ep.startswith("["):
        close = ep.find("]")
        if close == -1:
            raise ValueError(f"Malformed IPv6 Endpoint: {endpoint}")
        host = ep[1:close].strip()
        rest = ep[close + 1 :].strip()
        port = int(rest[1:]) if rest.startswith(":") else 51820
        return host, port
    if ep.count(":") == 1:
        host, port_s = ep.split(":", 1)
        return host.strip(), int(port_s.strip())
    return ep, 51820


def parse_wireguard_conf(
    conf_text: str,
    name: str = "ROUTE64-AI",
    dns_override: Optional[List[str]] = None,
    mtu: int = 1280,
) -> Dict[str, Any]:
    """Parse a WireGuard .conf file (including Route64 trailing ping lines) into an edge-routing node dict."""
    kv: Dict[str, str] = {}
    for raw_line in conf_text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or line.startswith("["):
            continue
        if "=" not in line:
            # Skip stray helper commands like Route64's `ping 2a11:...`
            continue
        key, value = line.split("=", 1)
        k = key.strip().lower()
        v = value.strip()
        if k in ("postup", "postdown", "preup", "predown"):
            continue
        kv[k] = v

    for required in ("privatekey", "publickey", "endpoint", "address"):
        if not kv.get(required):
            raise ValueError(f"WireGuard .conf missing required field: {required}")

    server, port = _split_endpoint(kv["endpoint"])
    ip_v4: Optional[str] = None
    ip_v6: Optional[str] = None
    for part in kv["address"].split(","):
        addr = part.strip()
        if not addr:
            continue
        if ":" in addr:
            ip_v6 = addr
        else:
            ip_v4 = addr

    if not ip_v4 and not ip_v6:
        raise ValueError("WireGuard .conf Address contains neither IPv4 nor IPv6")

    raw_allowed = [a.strip() for a in kv.get("allowedips", "").split(",") if a.strip()]
    if not raw_allowed:
        raw_allowed = ["0.0.0.0/0", "::/0"] if (ip_v4 and ip_v6) else (["::/0"] if ip_v6 else ["0.0.0.0/0"])

    if dns_override:
        dns_list = dns_override
    elif kv.get("dns"):
        dns_list = [d.strip() for d in kv["dns"].split(",") if d.strip()]
    elif ip_v6 and not ip_v4:
        dns_list = list(DEFAULT_DNS64)
    else:
        dns_list = ["1.1.1.1", "8.8.8.8"]

    keepalive_raw = kv.get("persistentkeepalive", "25")
    try:
        keepalive = int(keepalive_raw)
    except ValueError:
        keepalive = 25

    node: Dict[str, Any] = {
        "name": name,
        "type": "wireguard",
        "server": server,
        "port": port,
        "private_key": kv["privatekey"],
        "public_key": kv["publickey"],
        "mtu": mtu,
        "allowed_ips": raw_allowed,
        "persistent_keepalive": keepalive,
        "udp": True,
        "remote_dns_resolve": True,
        "dns": dns_list,
    }
    if ip_v4:
        node["ip"] = ip_v4
    if ip_v6:
        node["ipv6"] = ip_v6
    if kv.get("presharedkey"):
        node["preshared_key"] = kv["presharedkey"]
    return node


def import_route64_conf(
    conf_path: Path,
    work_dir: Path,
    name: str = "ROUTE64-AI",
    dns_override: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Import a WireGuard .conf file and upsert it into .work/ai-node.json without deleting existing nodes."""
    if not conf_path.exists():
        raise FileNotFoundError(f"Missing WireGuard conf file: {conf_path}")
    node = parse_wireguard_conf(conf_path.read_text(encoding="utf-8"), name=name, dns_override=dns_override)

    ai_file = work_dir / "ai-node.json"
    existing: List[Dict[str, Any]] = []
    if ai_file.exists():
        raw = json.loads(ai_file.read_text(encoding="utf-8"))
        existing = raw if isinstance(raw, list) else [raw]

    updated = [item for item in existing if item.get("name") != name]
    updated.insert(0, node)
    _write_secret_json(ai_file, updated)
    return node


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Register free WARP credentials, probe local endpoints, and import Route64 WireGuard .conf."
    )
    parser.add_argument("--register-warp", action="store_true", help="Register new WARP WG + MASQUE credentials into .work/")
    parser.add_argument("--probe-warp", action="store_true", help="Probe local physical interface for best WARP endpoints")
    parser.add_argument("--interface", default="en0", help="Physical network interface for probing (default: en0)")
    parser.add_argument("--import-route64", type=Path, help="Path to downloaded Route64 .conf to upsert into .work/ai-node.json")
    parser.add_argument("--route64-name", default="ROUTE64-AI", help="Node name for imported WireGuard node")
    parser.add_argument("--dns64", help="Comma-separated DNS64 override for imported WireGuard node")
    parser.add_argument("--workdir", type=Path, default=ROOT / ".work", help="Private work directory (default: .work)")
    args = parser.parse_args(argv)

    work_dir = args.workdir.resolve()
    work_dir.mkdir(parents=True, exist_ok=True)

    if args.register_warp:
        creds = register_warp_credentials(work_dir)
        endpoints = probe_best_warp_endpoints(args.interface) if args.probe_warp else {
            "awg": ("162.159.195.1", 2408),
        }
        nodes = build_media_nodes_from_warp(
            creds,
            awg_endpoint=endpoints["awg"],
        )
        _write_secret_json(work_dir / "media-nodes.json", nodes)
        print(f"Registered WARP credentials and wrote {len(nodes)} media node(s) to {work_dir / 'media-nodes.json'} (secrets redacted).")
    elif args.probe_warp:
        creds_file = work_dir / "warp-credentials.json"
        endpoints = probe_best_warp_endpoints(args.interface)
        if creds_file.exists():
            creds = json.loads(creds_file.read_text(encoding="utf-8"))
            nodes = build_media_nodes_from_warp(
                creds,
                awg_endpoint=endpoints["awg"],
            )
            _write_secret_json(work_dir / "media-nodes.json", nodes)
            print(f"Updated {work_dir / 'media-nodes.json'} with best probed endpoints.")

    if args.import_route64:
        dns_list = [d.strip() for d in args.dns64.split(",") if d.strip()] if args.dns64 else None
        node = import_route64_conf(args.import_route64, work_dir, name=args.route64_name, dns_override=dns_list)
        print(f"Imported WireGuard node '{node['name']}' (port {node['port']}, mtu {node['mtu']}) into {work_dir / 'ai-node.json'} (secrets redacted).")

    if not (args.register_warp or args.probe_warp or args.import_route64):
        parser.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
