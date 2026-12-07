#!/usr/bin/env python3
"""Generate a complete, self-contained local Clash profile for FlClash / Mihomo."""
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def render_ai_proxy(ai):
    """Render an optional private AI-专线 proxy entry for Mihomo / FlClash."""
    ai_type = ai.get('type', 'vless')
    ai_name = ai.get('name', 'GCP-AI')
    dialer_line = f"\n    dialer-proxy: {ai['dialer_proxy']}" if ai.get('dialer_proxy') else ""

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
    ws_path = profile.get('transport', {}).get('path') or '/'
    sni = profile.get('tls', {}).get('server_name') or host
    uuid = profile.get('uuid', '')

    ai_proxy_blocks = []
    ai_group_proxies = ['"日常流媒体"', "DIRECT"]
    ai_file = ROOT / '.work' / 'ai-node.json'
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
    - "dot.pub"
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
      path: {ws_path}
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
    print(f"Generated {out_file} successfully with entrance {ip}")


if __name__ == '__main__':
    generate()
