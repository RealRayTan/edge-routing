import { EntranceNode } from "./github.js";
import { AiNodeConfig, NodeProfile, UpstreamError } from "./types.js";

function yamlQuote(value: string): string {
  return JSON.stringify(value);
}

function renderAiProxy(ai: AiNodeConfig): string {
  const dialerLine = ai.dialer_proxy ? `\n    dialer-proxy: ${ai.dialer_proxy}` : "";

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
  entryDomain?: string;
  nodeProfile: NodeProfile;
  aiNodes: AiNodeConfig[];
  clashTemplate: string;
}): string {
  const { nodeProfile, aiNodes, clashTemplate } = params;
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

  const aiQuotedNames = aiNodes.map((ai) => yamlQuote(ai.name));
  const aiGroupProxies = [...aiQuotedNames, yamlQuote("日常流媒体"), "DIRECT"];
  const aiGroupLines = aiGroupProxies.map((item) => `      - ${item}`).join("\n");

  const discordGroupProxies = [
    yamlQuote("日常流媒体"),
    ...aiGroupProxies.filter((item) => item !== yamlQuote("日常流媒体")),
  ];
  const discordGroupLines = discordGroupProxies.map((item) => `      - ${item}`).join("\n");

  const entranceQuotedNames = effectiveEntrances.map((entry) => yamlQuote(entry.name));
  const mediaGroupProxies = [...entranceQuotedNames, "DIRECT"];
  const mediaGroupLines = mediaGroupProxies.map((item) => `      - ${item}`).join("\n");

  const aiProxyYaml = aiNodes.map((ai) => renderAiProxy(ai)).join("");
  const extraFakeIpLine = entryDomain ? `\n    - ${yamlQuote(entryDomain)}` : "";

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
${aiProxyYaml}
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
