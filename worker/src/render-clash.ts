import { EntranceNode } from "./github.js";
import { ExtraNodeConfig, NodeProfile, UpstreamError } from "./types.js";

function yamlQuote(value: string): string {
  return JSON.stringify(value);
}

function yamlHost(host: string): string {
  return host.includes(":") ? yamlQuote(host) : host;
}

function withMask(addr: string, defaultMask: string): string {
  const trimmed = addr.trim();
  return trimmed.includes("/") ? trimmed : `${trimmed}${defaultMask}`;
}

function renderExtraProxy(node: ExtraNodeConfig): string {
  const dialerLine = node.dialer_proxy ? `\n    dialer-proxy: ${node.dialer_proxy}` : "";

  if (node.type === "ss") {
    const port = node.port ?? 8443;
    const cipher = node.cipher ?? "aes-256-gcm";
    return `  - name: ${yamlQuote(node.name)}
    type: ss
    server: ${yamlHost(node.server)}
    port: ${port}
    cipher: ${cipher}
    password: ${yamlQuote(node.password)}
    udp: false${dialerLine}
`;
  }

  if (node.type === "wireguard") {
    const port = node.port ?? 51820;
    const mtu = node.mtu ?? 1280;
    const keepalive = node.persistent_keepalive ?? 25;
    const udp = node.udp ?? true;
    const remoteDns = node.remote_dns_resolve ?? true;
    const ipLine = node.ip ? `\n    ip: ${node.ip.split("/")[0].trim()}` : "";
    const ipv6Line = node.ipv6 ? `\n    ipv6: ${yamlQuote(withMask(node.ipv6, "/128"))}` : "";
    const pskLine = node.preshared_key
      ? `\n        pre-shared-key: ${yamlQuote(node.preshared_key)}`
      : "";
    const reservedLine =
      node.reserved && node.reserved.length > 0
        ? `\n        reserved: [${node.reserved.join(", ")}]`
        : "";
    const defaultAllowed =
      node.ip && node.ipv6
        ? ["0.0.0.0/0", "::/0"]
        : node.ipv6
          ? ["::/0"]
          : ["0.0.0.0/0"];
    const allowedIps = (node.allowed_ips && node.allowed_ips.length > 0 ? node.allowed_ips : defaultAllowed)
      .map((item) => yamlQuote(item))
      .join(", ");
    const awg = node.amnezia_wg_option;
    const awgLine = awg
      ? `\n    amnezia-wg-option: {jc: ${awg.jc}, jmin: ${awg.jmin}, jmax: ${awg.jmax}, s1: ${awg.s1}, s2: ${awg.s2}, h1: ${awg.h1}, h2: ${awg.h2}, h3: ${awg.h3}, h4: ${awg.h4}${awg.i1 ? `, i1: ${yamlQuote(awg.i1)}` : ""}}`
      : "";
    const dnsList = node.dns && node.dns.length > 0 ? node.dns : ["1.1.1.1", "8.8.8.8"];
    const dnsLine = `\n    dns: [${dnsList.map((d) => yamlQuote(d)).join(", ")}]`;

    return `  - name: ${yamlQuote(node.name)}
    type: wireguard
    private-key: ${yamlQuote(node.private_key)}${ipLine}${ipv6Line}
    peers:
      - server: ${yamlHost(node.server)}
        port: ${port}
        public-key: ${yamlQuote(node.public_key)}${pskLine}${reservedLine}
        allowed-ips: [${allowedIps}]
        persistent-keepalive: ${keepalive}${awgLine}
    mtu: ${mtu}
    udp: ${udp}
    remote-dns-resolve: ${remoteDns}${dnsLine}${dialerLine}
`;
  }

  if (node.type === "masque") {
    const port = node.port ?? 443;
    const networkLine = node.network === "h2" ? "\n    network: h2" : "";
    const uri = node.uri ?? "https://cloudflareaccess.com";
    const sni = node.sni ?? "consumer-masque.cloudflareclient.com";
    const ip = withMask(node.ip ?? "172.16.0.2/32", "/32");
    const ipv6Line = node.ipv6 ? `\n    ipv6: ${yamlQuote(withMask(node.ipv6, "/128"))}` : "";
    const cc = node.congestion_controller ?? "bbr";
    const mtu = node.mtu ?? 1280;
    const udp = node.udp ?? true;
    const remoteDns = node.remote_dns_resolve ?? true;
    const dnsList = node.dns && node.dns.length > 0 ? node.dns : ["1.1.1.1", "8.8.8.8"];
    const dnsLine = `\n    dns: [${dnsList.map((d) => yamlQuote(d)).join(", ")}]`;

    return `  - name: ${yamlQuote(node.name)}
    type: masque
    server: ${yamlHost(node.server)}
    port: ${port}${networkLine}
    uri: ${uri}
    sni: ${sni}
    private-key: ${yamlQuote(node.private_key)}
    public-key: ${yamlQuote(node.public_key)}${ipv6Line}
    ip: ${ip}
    congestion-controller: ${cc}
    ip-stack:
      mode: gvisor
    handshake-timeout: 5
    mtu: ${mtu}
    udp: ${udp}
    remote-dns-resolve: ${remoteDns}${dnsLine}${dialerLine}
`;
  }

  const port = node.port ?? 443;
  const flow = node.flow ?? "xtls-rprx-vision";
  const fp = node.client_fingerprint ?? "chrome";
  return `  - name: ${yamlQuote(node.name)}
    type: vless
    server: ${yamlHost(node.server)}
    port: ${port}
    uuid: ${node.uuid}
    network: tcp
    udp: false
    tls: true
    flow: ${flow}
    servername: ${node.server_name}
    client-fingerprint: ${fp}${dialerLine}
    reality-opts:
      public-key: ${node.public_key}
      short-id: ${node.short_id}
`;
}

/**
 * Render a complete Mihomo / Murge YAML profile matching scripts/generate_local_config.py.
 */
export function renderClashConfig(params: {
  entrances?: EntranceNode[];
  ip?: string;
  port?: number;
  entryDomain?: string;
  nodeProfile: NodeProfile;
  aiNodes: ExtraNodeConfig[];
  mediaNodes?: ExtraNodeConfig[];
  clashTemplate: string;
}): string {
  const { nodeProfile, aiNodes, clashTemplate } = params;
  const mediaNodes = params.mediaNodes ?? [];
  const entrances: EntranceNode[] =
    params.entrances && params.entrances.length > 0
      ? params.entrances
      : [{ ip: params.ip ?? "", port: params.port ?? 443, name: "CF-MEDIA" }];
  const entryDomain = params.entryDomain?.trim();
  const effectiveEntrances: EntranceNode[] = entryDomain
    ? [{ ip: entryDomain, port: entrances[0].port, name: entrances[0].name }]
    : entrances;

  const idx = clashTemplate.indexOf("rule-providers:");
  if (idx === -1) {
    throw new UpstreamError("Could not find rule-providers in clash.yaml");
  }
  const rulesAndProviders = clashTemplate.slice(idx);

  const host =
    nodeProfile.transport?.headers?.Host ||
    nodeProfile.tls?.server_name ||
    "edgetunnel-trial.pages.dev";
  const wsPath = nodeProfile.transport?.path || "/";
  const sni = nodeProfile.tls?.server_name || host;
  const uuid = nodeProfile.uuid;

  const cfProxyYaml = effectiveEntrances
    .map(
      (entry) => `  - name: ${yamlQuote(entry.name)}
    type: vless
    server: ${entry.ip}
    port: ${entry.port}
    uuid: ${uuid}
    network: ws
    tls: true
    udp: false
    servername: ${sni}
    client-fingerprint: chrome
    ws-opts:
      path: ${yamlQuote(wsPath)}
      headers:
        Host: ${yamlQuote(host)}`,
    )
    .join("\n");

  const mediaQuotedNames = mediaNodes.map((node) => yamlQuote(node.name));
  const aiQuotedNames = aiNodes.map((ai) => yamlQuote(ai.name));
  const aiGroupProxies = [...aiQuotedNames, yamlQuote("日常流媒体"), "DIRECT"];
  const aiGroupLines = aiGroupProxies.map((item) => `      - ${item}`).join("\n");

  const discordGroupProxies = [
    yamlQuote("日常流媒体"),
    ...mediaQuotedNames,
    ...aiGroupProxies.filter(
      (item) => item !== yamlQuote("日常流媒体") && !mediaQuotedNames.includes(item),
    ),
  ];
  const discordGroupLines = discordGroupProxies.map((item) => `      - ${item}`).join("\n");

  const entranceQuotedNames = effectiveEntrances.map((entry) => yamlQuote(entry.name));
  const mediaGroupProxies = [...entranceQuotedNames, ...mediaQuotedNames, "DIRECT"];
  const mediaGroupLines = mediaGroupProxies.map((item) => `      - ${item}`).join("\n");

  const mediaProxyYaml = mediaNodes.map((node) => renderExtraProxy(node)).join("");
  const aiProxyYaml = aiNodes.map((ai) => renderExtraProxy(ai)).join("");
  const extraFakeIpLine = entryDomain ? `\n    - ${yamlQuote(entryDomain)}` : "";

  const proxyEntry = `# Murge / Mihomo / FlClash 统一订阅配置 (由 CF Worker 动态生成)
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
    - "dot.pub"${extraFakeIpLine}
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
${cfProxyYaml}
${mediaProxyYaml}${aiProxyYaml}
proxy-groups:
  - name: 日常流媒体
    type: select
    proxies:
${mediaGroupLines}
  - name: AI-专线
    type: select
    proxies:
${aiGroupLines}
  - name: Discord
    type: select
    proxies:
${discordGroupLines}
`;

  return `${proxyEntry}\n${rulesAndProviders}`;
}
