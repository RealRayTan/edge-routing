#!/usr/bin/env python3
"""Generate a complete, self-contained local Clash profile for FlClash / Mihomo."""
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def generate():
    ip_file = ROOT / 'ip.txt'
    if not ip_file.exists():
        raise RuntimeError("Missing ip.txt")
    ip_line = ip_file.read_text().strip().splitlines()[0]
    ip = ip_line.split(':')[0]

    profile_file = ROOT / '.work' / 'node-profile.json'
    if not profile_file.exists():
        raise RuntimeError("Missing .work/node-profile.json")
    profile = json.loads(profile_file.read_text())

    clash_template = (ROOT / 'clients' / 'clash.yaml').read_text()

    host = (profile.get('transport', {}).get('headers', {}).get('Host') or
            profile.get('tls', {}).get('server_name', 'edgetunnel-trial.pages.dev'))
    sni = profile.get('tls', {}).get('server_name') or host
    uuid = profile.get('uuid', '')

    ai_proxy_yaml = ""
    ai_group_proxies = ['"日常流媒体"', "DIRECT"]
    ai_file = ROOT / '.work' / 'ai-node.json'
    if ai_file.exists():
        ai = json.loads(ai_file.read_text())
        ai_name = ai.get('name', 'GCP-AI')
        dialer_line = f"\n    dialer-proxy: {ai['dialer_proxy']}" if ai.get('dialer_proxy') else ""
        ai_proxy_yaml = f"""  - name: "{ai_name}"
    type: {ai.get('type', 'vless')}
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
        ai_group_proxies.insert(0, f'"{ai_name}"')

    ai_group_lines = "\n".join(f"      - {item}" for item in ai_group_proxies)

    proxy_entry = f"""# FlClash / Mihomo 本地完整独立配置 (已内置当前优选节点，绝不提交至公开仓库)
port: 7890
socks-port: 7891
mixed-port: 7892
allow-lan: false
mode: rule
log-level: info
ipv6: false

proxies:
  - name: "CF-MEDIA"
    type: vless
    server: {ip}
    port: 443
    uuid: {uuid}
    network: ws
    tls: true
    udp: false
    servername: {sni}
    client-fingerprint: chrome
    ws-opts:
      path: /
      headers:
        Host: {host}
{ai_proxy_yaml}
proxy-groups:
  - name: 日常流媒体
    type: select
    proxies:
      - "CF-MEDIA"
      - DIRECT
  - name: AI-专线
    type: select
    proxies:
{ai_group_lines}
"""

    idx = clash_template.find('rule-providers:')
    if idx == -1:
        raise RuntimeError("Could not find rule-providers in clash.yaml")
    rules_and_providers = clash_template[idx:]

    full_config = proxy_entry + "\n" + rules_and_providers

    out_file = ROOT / 'clients' / 'flclash.local.yaml'
    out_file.write_text(full_config)
    print(f"Generated {out_file} successfully with entrance {ip}")


if __name__ == '__main__':
    generate()
