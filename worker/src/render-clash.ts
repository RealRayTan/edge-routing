import { EntranceNode } from "./github.js";
import { AiNodeConfig, NodeProfile, UpstreamError } from "./types.js";

function yamlQuote(value: string): string {
  return JSON.stringify(value);
}

function renderAiProxy(ai: AiNodeConfig, useFallback: boolean): string {
  const effectiveDialer =
    useFallback && ai.dialer_proxy === "CF-MEDIA" ? "CF-FALLBACK" : ai.dialer_proxy;
  const dialerLine = effectiveDialer ? `\n    dialer-proxy: ${effectiveDialer}` : "";

  if (ai.type === "ss") {
    const port = ai.port ?? 8443;
    const cipher = ai.cipher ?? "aes-256-gcm";
    return `  - name: ${yamlQuote(ai.name)}
    type: ss
    server: ${ai.server}
    port: ${port}
    cipher: ${cipher}
    password: ${yamlQuote(ai.password)}
    udp: false${dialerLine}
`;
  }

  const port = ai.port ?? 443;
  const flow = ai.flow ?? "xtls-rprx-vision";
  const fp = ai.client_fingerprint ?? "chrome";
  return `  - name: ${yamlQuote(ai.name)}
    type: vless
    server: ${ai.server}
    port: ${port}
    uuid: ${ai.uuid}
    network: tcp
    udp: false
    tls: true
    flow: ${flow}
    servername: ${ai.server_name}
    client-fingerprint: ${fp}${dialerLine}
    reality-opts:
      public-key: ${ai.public_key}
      short-id: ${ai.short_id}
`;
}

/**
 * Render a complete Mihomo / Murge YAML profile matching scripts/generate_local_config.py.
 */
export function renderClashConfig(params: {
  entrances?: EntranceNode[];
  ip?: string;
  port?: number;
  nodeProfile: NodeProfile;
  aiNodes: AiNodeConfig[];
  clashTemplate: string;
}): string {
  const { nodeProfile, aiNodes, clashTemplate } = params;
  const entrances: EntranceNode[] =
    params.entrances && params.entrances.length > 0
      ? params.entrances
      : [{ ip: params.ip ?? "", port: params.port ?? 443, name: "CF-MEDIA" }];
  const useFallback = entrances.length > 1;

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

  const cfProxyYaml = entrances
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

  const aiQuotedNames = aiNodes.map((ai) => yamlQuote(ai.name));
  const aiGroupProxies = [...aiQuotedNames, yamlQuote("日常流媒体"), "DIRECT"];
  const aiGroupLines = aiGroupProxies.map((item) => `      - ${item}`).join("\n");

  const socialGroupProxies = [...aiQuotedNames, yamlQuote("日常流媒体"), "DIRECT"];
  const socialGroupLines = socialGroupProxies.map((item) => `      - ${item}`).join("\n");

  const entranceQuotedNames = entrances.map((entry) => yamlQuote(entry.name));
  const fallbackGroupBlock = useFallback
    ? `  - name: CF-FALLBACK
    type: fallback
    url: https://www.gstatic.com/generate_204
    interval: 300
    lazy: true
    proxies:
${entranceQuotedNames.map((item) => `      - ${item}`).join("\n")}
`
    : "";

  const mediaGroupProxies = useFallback
    ? [yamlQuote("CF-FALLBACK"), ...entranceQuotedNames, "DIRECT"]
    : [entranceQuotedNames[0], "DIRECT"];
  const mediaGroupLines = mediaGroupProxies.map((item) => `      - ${item}`).join("\n");

  const aiProxyYaml = aiNodes.map((ai) => renderAiProxy(ai, useFallback)).join("");

  const proxyEntry = `# Murge / Mihomo / FlClash 统一订阅配置 (由 CF Worker 动态生成)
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
${cfProxyYaml}
${aiProxyYaml}
proxy-groups:
${fallbackGroupBlock}  - name: 日常流媒体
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
${socialGroupLines}
  - name: Twitter/X
    type: select
    proxies:
${socialGroupLines}
`;

  return `${proxyEntry}\n${rulesAndProviders}`;
}
