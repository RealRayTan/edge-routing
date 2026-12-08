#!/usr/bin/env python3
"""Generate a complete, self-contained local Clash profile for FlClash / Mihomo."""
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def parse_entrance_ips(ip_txt: str):
    """Parse all active entrance IPs, ports, and labels from ip.txt."""
    lines = [
        line.strip()
        for line in ip_txt.splitlines()
        if line.strip() and not line.strip().startswith('#')
    ]
    if not lines:
        raise RuntimeError("ip.txt contains no active entrance line")

    used_names = set()
    entrances = []
    for index, raw_line in enumerate(lines):
        if '#' in raw_line:
            without_label, raw_label = raw_line.split('#', 1)
            without_label = without_label.strip()
            raw_label = raw_label.strip()
        else:
            without_label = raw_line
            raw_label = ""

        if not without_label:
            raise RuntimeError("ip.txt entrance line is empty")

        port = 443
        if without_label.startswith('['):
            close_idx = without_label.find(']')
            if close_idx == -1:
                raise RuntimeError("ip.txt contains malformed IPv6 bracket")
            ip = without_label[1:close_idx].strip()
            rest = without_label[close_idx + 1:].strip()
            if rest.startswith(':'):
                port = int(rest[1:])
        elif without_label.count(':') == 1:
            ip, port_str = without_label.split(':', 1)
            ip = ip.strip()
            port = int(port_str.strip())
        else:
            ip = without_label

        if not ip or not (1 <= port <= 65535):
            raise RuntimeError(f"ip.txt contains invalid entrance: {raw_line}")

        base_name = raw_label or ('CF-MEDIA' if index == 0 else f'CF-MEDIA-BK{index}')
        name = base_name
        suffix = 2
        while name in used_names:
            name = f'{base_name}-{suffix}'
            suffix += 1
        used_names.add(name)
        entrances.append({'ip': ip, 'port': port, 'name': name})

    return entrances


def render_ai_proxy(ai):
    """Render an optional private AI-专线 proxy entry for Mihomo / FlClash."""
    ai_type = ai.get('type', 'vless')
    ai_name = ai.get('name', 'GCP-AI')
    dialer = ai.get('dialer_proxy')
    dialer_line = f"\n    dialer-proxy: {dialer}" if dialer else ""

    if ai_type == 'ss':
        return f"""  - name: "{ai_name}"
    type: ss
    server: {ai['server']}
    port: {int(ai.get('port', 8443))}
    cipher: {ai.get('cipher', 'aes-256-gcm')}
    password: "{ai['password']}"
    udp: false{dialer_line}
"""

    if ai_type == 'vless':
        return f"""  - name: "{ai_name}"
    type: vless
    server: {ai['server']}
    port: {int(ai.get('port', 443))}
    uuid: {ai['uuid']}
    network: tcp
    udp: false
    tls: true
    flow: {ai.get('flow', 'xtls-rprx-vision')}
    servername: {ai['server_name']}
    client-fingerprint: {ai.get('client_fingerprint', 'chrome')}{dialer_line}
    reality-opts:
      public-key: {ai['public_key']}
      short-id: {ai['short_id']}
"""

    raise ValueError(f"Unsupported AI proxy type: {ai_type}")


def load_entry_domain(work_dir: Path) -> str:
    """Load optional dynamic entry_domain from .work/dns-switch.json if configured."""
    dns_file = work_dir / 'dns-switch.json'
    if not dns_file.exists():
        return ''
    data = json.loads(dns_file.read_text())
    if not isinstance(data, dict):
        return ''
    domain = data.get('entry_domain', '')
    return domain.strip() if isinstance(domain, str) else ''


def generate():
    ip_file = ROOT / 'ip.txt'
    if not ip_file.exists():
        raise RuntimeError("Missing ip.txt")
    entrances = parse_entrance_ips(ip_file.read_text())

    work_dir = ROOT / '.work'
    profile_file = work_dir / 'node-profile.json'
    if not profile_file.exists():
        raise RuntimeError("Missing .work/node-profile.json")
    profile = json.loads(profile_file.read_text())

    entry_domain = load_entry_domain(work_dir)
    effective_entrances = (
        [{'ip': entry_domain, 'port': entrances[0]['port'], 'name': entrances[0]['name']}]
        if entry_domain
        else entrances
    )
    entrance_label = entry_domain or entrances[0]['ip']

    clash_template = (ROOT / 'clients' / 'clash.yaml').read_text()

    host = (profile.get('transport', {}).get('headers', {}).get('Host') or
            profile.get('tls', {}).get('server_name', 'edgetunnel-trial.pages.dev'))
    ws_path = profile.get('transport', {}).get('path') or '/'
    sni = profile.get('tls', {}).get('server_name') or host
    uuid = profile.get('uuid', '')

    cf_proxy_yaml = "\n".join(
        f"""  - name: {json.dumps(entry['name'])}
    type: vless
    server: {entry['ip']}
    port: {entry['port']}
    uuid: {uuid}
    network: ws
    tls: true
    udp: false
    servername: {sni}
    client-fingerprint: chrome
    ws-opts:
      path: {json.dumps(ws_path)}
      headers:
        Host: {json.dumps(host)}"""
        for entry in effective_entrances
    )

    ai_proxy_blocks = []
    ai_group_proxies = ['"日常流媒体"', "DIRECT"]
    ai_file = work_dir / 'ai-node.json'
    if ai_file.exists():
        raw_ai = json.loads(ai_file.read_text())
        ai_items = raw_ai if isinstance(raw_ai, list) else [raw_ai]
        for ai in reversed(ai_items):
            ai_group_proxies.insert(0, f'"{ai.get("name", "GCP-AI")}"')
        ai_proxy_blocks = [render_ai_proxy(ai) for ai in ai_items]

    ai_proxy_yaml = "".join(ai_proxy_blocks)
    ai_group_lines = "\n".join(f"      - {item}" for item in ai_group_proxies)
    discord_group_proxies = ['"日常流媒体"'] + [
        item for item in ai_group_proxies if item != '"日常流媒体"'
    ]
    discord_group_lines = "\n".join(f"      - {item}" for item in discord_group_proxies)

    entrance_quoted_names = [json.dumps(entry['name']) for entry in effective_entrances]
    media_group_proxies = entrance_quoted_names + ["DIRECT"]
    media_group_lines = "\n".join(f"      - {item}" for item in media_group_proxies)
    extra_fake_ip_line = f"\n    - {json.dumps(entry_domain)}" if entry_domain else ""

    proxy_entry = f"""# FlClash / Mihomo 本地完整独立配置 (已内置当前优选节点，绝不提交至公开仓库)
port: 7890
socks-port: 7891
mixed-port: 7892
allow-lan: false
mode: rule
log-level: info
ipv6: false
unified-delay: true
tcp-concurrent: true
find-process-mode: strict

sniffer:
  enable: true
  force-dns-mapping: true
  parse-pure-ip: true
  sniff:
    HTTP:
      ports: [80, 8080-8880]
      override-destination: true
    TLS:
      ports: [443, 8443]
      override-destination: true
    QUIC:
      ports: [443, 8443]
  skip-domain:
    - "Mijia Cloud"
    - "+.push.apple.com"

dns:
  enable: true
  listen: 127.0.0.1:1053
  ipv6: false
  respect-rules: false
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  fake-ip-filter:
    - "*.lan"
    - "*.local"
    - "*.arpa"
    - "+.msftconnecttest.com"
    - "+.msftncsi.com"
    - "time.*.com"
    - "time.*.gov"
    - "time.*.edu.cn"
    - "time.*.apple.com"
    - "ntp.*.com"
    - "*.ntp.org.cn"
    - "+.pool.ntp.org"
    - "localhost.ptlogin2.qq.com"
    - "localhost.sec.qq.com"
    - "+.steamcontent.com"
    - "+.steamserver.net"
    - "+.cm.steampowered.com"
    - "dl.steam.clngaa.com"
    - "dl.steam.ksyna.com"
    - "st.dl.bscstorage.net"
    - "st.dl.eccdnx.com"
    - "st.dl.pinyuncloud.com"
    - "steampipe.steamcontent.tnkjmec.com"
    - "dns.alidns.com"
    - "doh.pub"
    - "dot.pub"{extra_fake_ip_line}
  default-nameserver:
    - 223.5.5.5
    - 119.29.29.29
  proxy-server-nameserver:
    - 223.5.5.5
    - 119.29.29.29
  direct-nameserver:
    - 223.5.5.5
    - 119.29.29.29
  nameserver:
    - https://223.5.5.5/dns-query
    - 223.5.5.5
    - 119.29.29.29

proxies:
{cf_proxy_yaml}
{ai_proxy_yaml}
proxy-groups:
  - name: 日常流媒体
    type: select
    proxies:
{media_group_lines}
  - name: AI-专线
    type: select
    proxies:
{ai_group_lines}
  - name: Discord
    type: select
    proxies:
{discord_group_lines}
"""

    idx = clash_template.find('rule-providers:')
    if idx == -1:
        raise RuntimeError("Could not find rule-providers in clash.yaml")
    rules_and_providers = clash_template[idx:]

    full_config = proxy_entry + "\n" + rules_and_providers

    out_file = ROOT / 'clients' / 'flclash.local.yaml'
    out_file.write_text(full_config)
    target_desc = "dynamic entry domain" if entry_domain else f"entrance {entrance_label}"
    print(f"Generated {out_file} successfully with {target_desc}")


if __name__ == '__main__':
    generate()
