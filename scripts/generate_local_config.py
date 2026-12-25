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


def _yaml_host(host: str) -> str:
    return json.dumps(host) if ':' in host else host


def _with_mask(addr: str, default_mask: str) -> str:
    trimmed = addr.strip()
    return trimmed if '/' in trimmed else f"{trimmed}{default_mask}"


def render_extra_proxy(node):
    """Render a private extra proxy entry (ss / vless / wireguard / masque) for Mihomo / FlClash."""
    node_type = node.get('type', 'vless')
    node_name = node.get('name', 'GCP-AI')
    dialer = node.get('dialer_proxy')
    dialer_line = f"\n    dialer-proxy: {dialer}" if dialer else ""

    if node_type == 'ss':
        return f"""  - name: {json.dumps(node_name)}
    type: ss
    server: {_yaml_host(node['server'])}
    port: {int(node.get('port', 8443))}
    cipher: {node.get('cipher', 'aes-256-gcm')}
    password: {json.dumps(node['password'])}
    udp: false{dialer_line}
"""

    if node_type == 'wireguard':
        port = int(node.get('port', 51820))
        mtu = int(node.get('mtu', 1280))
        keepalive = int(node.get('persistent_keepalive', 25))
        udp = "true" if node.get('udp', True) else "false"
        remote_dns = "true" if node.get('remote_dns_resolve', True) else "false"
        ip_val = node.get('ip')
        ipv6_val = node.get('ipv6')
        ip_line = f"\n    ip: {ip_val.split('/')[0].strip()}" if ip_val else ""
        ipv6_line = f"\n    ipv6: {json.dumps(_with_mask(ipv6_val, '/128'))}" if ipv6_val else ""
        psk = node.get('preshared_key')
        psk_line = f"\n        pre-shared-key: {json.dumps(psk)}" if psk else ""
        reserved = node.get('reserved')
        reserved_line = (
            f"\n        reserved: [{', '.join(str(int(x)) for x in reserved)}]"
            if isinstance(reserved, list) and reserved
            else ""
        )
        default_allowed = (
            ['0.0.0.0/0', '::/0'] if (ip_val and ipv6_val)
            else (['::/0'] if ipv6_val else ['0.0.0.0/0'])
        )
        raw_allowed = node.get('allowed_ips')
        allowed_list = raw_allowed if isinstance(raw_allowed, list) and raw_allowed else default_allowed
        allowed_str = ", ".join(json.dumps(item) for item in allowed_list)

        awg = node.get('amnezia_wg_option')
        awg_line = ""
        if isinstance(awg, dict):
            # Omit AWG v1.5 `i1` in Mihomo: amneziawg-go sending fake DNS `i1` to WARP UDP 2408 triggers
            # ICMP connection refused / handshake timeout, while standard jc/jmin/jmax junk packets succeed.
            awg_line = (
                f"\n    amnezia-wg-option: {{jc: {int(awg.get('jc', 4))}, "
                f"jmin: {int(awg.get('jmin', 10))}, jmax: {int(awg.get('jmax', 50))}, "
                f"s1: {int(awg.get('s1', 0))}, s2: {int(awg.get('s2', 0))}, "
                f"h1: {int(awg.get('h1', 1))}, h2: {int(awg.get('h2', 2))}, "
                f"h3: {int(awg.get('h3', 3))}, h4: {int(awg.get('h4', 4))}}}"
            )
        dns_list = node.get('dns')
        dns_items = dns_list if isinstance(dns_list, list) and dns_list else ['1.1.1.1', '8.8.8.8']
        dns_str = ", ".join(json.dumps(d) for d in dns_items)

        return f"""  - name: {json.dumps(node_name)}
    type: wireguard
    private-key: {json.dumps(node['private_key'])}{ip_line}{ipv6_line}
    peers:
      - server: {_yaml_host(node['server'])}
        port: {port}
        public-key: {json.dumps(node['public_key'])}{psk_line}{reserved_line}
        allowed-ips: [{allowed_str}]
        persistent-keepalive: {keepalive}{awg_line}
    mtu: {mtu}
    udp: {udp}
    remote-dns-resolve: {remote_dns}
    dns: [{dns_str}]{dialer_line}
"""

    if node_type == 'masque':
        port = int(node.get('port', 443))
        network_line = "\n    network: h2" if node.get('network') == 'h2' else ""
        uri = node.get('uri') or 'https://cloudflareaccess.com'
        sni = node.get('sni') or 'www.temu.com'
        ip_val = _with_mask(node.get('ip') or '172.16.0.2/32', '/32')
        ipv6_val = node.get('ipv6')
        ipv6_line = f"\n    ipv6: {json.dumps(_with_mask(ipv6_val, '/128'))}" if ipv6_val else ""
        cc = node.get('congestion_controller') or 'bbr'
        mtu = int(node.get('mtu', 1280))
        udp = "true" if node.get('udp', True) else "false"
        remote_dns = "true" if node.get('remote_dns_resolve', True) else "false"
        dns_list = node.get('dns')
        dns_items = dns_list if isinstance(dns_list, list) and dns_list else ['1.1.1.1', '8.8.8.8']
        dns_str = ", ".join(json.dumps(d) for d in dns_items)

        return f"""  - name: {json.dumps(node_name)}
    type: masque
    server: {_yaml_host(node['server'])}
    port: {port}{network_line}
    uri: {uri}
    sni: {sni}
    private-key: {json.dumps(node['private_key'])}
    public-key: {json.dumps(node['public_key'])}{ipv6_line}
    ip: {ip_val}
    congestion-controller: {cc}
    ip-stack:
      mode: gvisor
    handshake-timeout: 5
    mtu: {mtu}
    udp: {udp}
    remote-dns-resolve: {remote_dns}
    dns: [{dns_str}]{dialer_line}
"""

    if node_type == 'vless':
        return f"""  - name: {json.dumps(node_name)}
    type: vless
    server: {_yaml_host(node['server'])}
    port: {int(node.get('port', 443))}
    uuid: {node['uuid']}
    network: tcp
    udp: false
    tls: true
    flow: {node.get('flow', 'xtls-rprx-vision')}
    servername: {node['server_name']}
    client-fingerprint: {node.get('client_fingerprint', 'chrome')}{dialer_line}
    reality-opts:
      public-key: {node['public_key']}
      short-id: {node['short_id']}
"""

    raise ValueError(f"Unsupported proxy type: {node_type}")


render_ai_proxy = render_extra_proxy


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

    media_proxy_blocks = []
    media_quoted_names = []
    media_file = work_dir / 'media-nodes.json'
    if media_file.exists():
        raw_media = json.loads(media_file.read_text())
        media_items = raw_media if isinstance(raw_media, list) else [raw_media]
        media_quoted_names = [json.dumps(item.get("name", "WARP")) for item in media_items]
        media_proxy_blocks = [render_extra_proxy(item) for item in media_items]

    ai_proxy_blocks = []
    ai_group_proxies = ['"日常流媒体"', "DIRECT"]
    ai_file = work_dir / 'ai-node.json'
    if ai_file.exists():
        raw_ai = json.loads(ai_file.read_text())
        ai_items = raw_ai if isinstance(raw_ai, list) else [raw_ai]
        for ai in reversed(ai_items):
            ai_group_proxies.insert(0, json.dumps(ai.get("name", "GCP-AI")))
        ai_proxy_blocks = [render_extra_proxy(ai) for ai in ai_items]

    media_proxy_yaml = "".join(media_proxy_blocks)
    ai_proxy_yaml = "".join(ai_proxy_blocks)
    ai_group_lines = "\n".join(f"      - {item}" for item in ai_group_proxies)

    entrance_quoted_names = [json.dumps(entry['name']) for entry in effective_entrances]
    media_group_proxies = media_quoted_names + entrance_quoted_names + ["DIRECT"]
    media_group_lines = "\n".join(f"      - {item}" for item in media_group_proxies)
    extra_fake_ip_line = f"\n    - {json.dumps(entry_domain)}" if entry_domain else ""

    proxy_entry = f"""# FlClash / Mihomo 本地完整独立配置 (已内置当前优选节点，绝不提交至公开仓库)
port: 7890
socks-port: 7891
mixed-port: 7892
allow-lan: false
mode: rule
log-level: info
ipv6: true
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
  ipv6: true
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
{media_proxy_yaml}{ai_proxy_yaml}
proxy-groups:
  - name: 日常流媒体
    type: select
    proxies:
{media_group_lines}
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
    target_desc = "dynamic entry domain" if entry_domain else f"entrance {entrance_label}"
    print(f"Generated {out_file} successfully with {target_desc}")


def generate_tv(interface_name: str = 'wlan0', output_path: Path | None = None):
    """Generate a lean LG webOS TV Mihomo profile (WARP-AWG primary + CF-MEDIA fallback)."""
    ip_file = ROOT / 'ip.txt'
    if not ip_file.exists():
        raise RuntimeError("Missing ip.txt")
    entrances = parse_entrance_ips(ip_file.read_text())
    cf_entry = entrances[0]

    work_dir = ROOT / '.work'
    profile_file = work_dir / 'node-profile.json'
    if not profile_file.exists():
        raise RuntimeError("Missing .work/node-profile.json")
    profile = json.loads(profile_file.read_text())

    tv_template_file = ROOT / 'clients' / 'tv-clash.yaml'
    if not tv_template_file.exists():
        raise RuntimeError("Missing clients/tv-clash.yaml")
    tv_template = tv_template_file.read_text()

    host = (profile.get('transport', {}).get('headers', {}).get('Host') or
            profile.get('tls', {}).get('server_name', 'edgetunnel-trial.pages.dev'))
    ws_path = profile.get('transport', {}).get('path') or '/'
    sni = profile.get('tls', {}).get('server_name') or host
    uuid = profile.get('uuid', '')

    cf_proxy_yaml = f"""  - name: {json.dumps(cf_entry['name'])}
    type: vless
    server: {cf_entry['ip']}
    port: {cf_entry['port']}
    uuid: {uuid}
    network: ws
    tls: true
    udp: false
    servername: {sni}
    client-fingerprint: chrome
    ws-opts:
      path: {json.dumps(ws_path)}
      headers:
        Host: {json.dumps(host)}
"""

    media_proxy_blocks = []
    media_quoted_names = []
    media_file = work_dir / 'media-nodes.json'
    if media_file.exists():
        raw_media = json.loads(media_file.read_text())
        media_items = raw_media if isinstance(raw_media, list) else [raw_media]
        media_quoted_names = [json.dumps(item.get("name", "WARP-AWG")) for item in media_items]
        media_proxy_blocks = [render_extra_proxy(item) for item in media_items]

    media_proxy_yaml = "".join(media_proxy_blocks)
    tv_group_proxies = media_quoted_names + [json.dumps(cf_entry['name']), "DIRECT"]
    tv_group_lines = "\n".join(f"      - {item}" for item in tv_group_proxies)

    idx = tv_template.find('rule-providers:')
    if idx == -1:
        raise RuntimeError("Could not find rule-providers in tv-clash.yaml")
    rules_and_providers = tv_template[idx:]

    tv_header = f"""# LG webOS TV Mihomo 本地精简配置 (由笔记本生成并推送，绝不提交至公开仓库)
mixed-port: 0
socks-port: 10801
allow-lan: false
mode: rule
log-level: warning
ipv6: true
unified-delay: true
tcp-concurrent: true
find-process-mode: off
geodata-mode: false
interface-name: {interface_name}
external-controller-unix: /tmp/tv-vpn/ctrl.sock

profile:
  store-selected: true
  store-fake-ip: false

tun:
  enable: true
  device: tvvpn0
  stack: system
  auto-route: false
  auto-detect-interface: false
  mtu: 1280
  file-descriptor: 3
  inet6-address: []
  dns-hijack:
    - any:53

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
  skip-domain:
    - "Mijia Cloud"
    - "+.push.apple.com"

dns:
  enable: true
  ipv6: false
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  fake-ip-filter:
    - "*.lan"
    - "*.local"
    - "*.arpa"
    - "time.*.com"
    - "time.*.gov"
    - "time.*.edu.cn"
    - "time.*.apple.com"
    - "ntp.*.com"
    - "*.ntp.org.cn"
    - "+.pool.ntp.org"
    - "+.lge.com"
    - "+.lgtvsdp.com"
    - "+.lgsmartad.com"
    - "+.lgtvcommon.com"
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
    - 223.5.5.5
    - 119.29.29.29

proxies:
{media_proxy_yaml}{cf_proxy_yaml}
proxy-groups:
  - name: "TV-PROXY"
    type: select
    proxies:
{tv_group_lines}
"""

    full_config = tv_header + "\n" + rules_and_providers
    out_file = Path(output_path) if output_path else (ROOT / 'clients' / 'tv.local.yaml')
    out_file.write_text(full_config)
    os.chmod(out_file, 0o600)
    print(f"Generated TV profile {out_file} successfully (CF-MEDIA IP: {cf_entry['ip']})")
    return out_file


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='Generate local Mihomo/FlClash/TV profiles.')
    parser.add_argument('--tv', action='store_true', help='Generate lean LG webOS TV Mihomo profile (clients/tv.local.yaml)')
    parser.add_argument('--interface', default='wlan0', help='Physical interface name for TV profile (default: wlan0)')
    parser.add_argument('--out', default='', help='Optional custom output path for --tv')
    args = parser.parse_args()
    if args.tv:
        generate_tv(interface_name=args.interface, output_path=Path(args.out) if args.out else None)
    else:
        generate()
