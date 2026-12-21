import { EntranceNode } from "./github.js";
import { ExtraNodeConfig, NodeProfile } from "./types.js";

function toBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function formatHostForUri(server: string): string {
  return server.includes(":") && !server.startsWith("[") ? `[${server}]` : server;
}

/**
 * Shadowrocket export-style query encoding:
 * preserves literal `/`, `,`, `:` (required by Shadowrocket for base64 keys, comma lists, and URIs)
 * while encoding `+`, `=`, `{`, `}`, `"`, spaces, etc.
 */
function encodeSrValue(value: string): string {
  return encodeURIComponent(value)
    .replace(/%2F/g, "/")
    .replace(/%2C/g, ",")
    .replace(/%3A/g, ":");
}

function stripMask(addr: string): string {
  return addr.split("/")[0].trim();
}

function renderExtraUri(node: ExtraNodeConfig): string {
  const host = formatHostForUri(node.server);

  if (node.type === "ss") {
    const port = node.port ?? 8443;
    const cipher = node.cipher ?? "aes-256-gcm";
    const userInfo = toBase64Utf8(`${cipher}:${node.password}`);
    return `ss://${userInfo}@${host}:${port}#${encodeURIComponent(node.name)}`;
  }

  if (node.type === "wireguard") {
    const port = node.port ?? 51820;
    const mtu = node.mtu ?? 1280;
    const keepalive = node.persistent_keepalive ?? 25;
    const dnsList = node.dns && node.dns.length > 0 ? node.dns : ["1.1.1.1", "8.8.8.8"];
    const query: string[] = [
      `publicKey=${encodeSrValue(node.public_key)}`,
      `privateKey=${encodeSrValue(node.private_key)}`,
    ];
    if (node.preshared_key) {
      query.push(`presharedKey=${encodeSrValue(node.preshared_key)}`);
    }
    const addrParts: string[] = [];
    if (node.ip) addrParts.push(stripMask(node.ip));
    if (node.ipv6) addrParts.push(stripMask(node.ipv6));
    if (addrParts.length > 0) {
      query.push(`ip=${encodeSrValue(addrParts.join(","))}`);
    }
    query.push(`mtu=${mtu}`);
    query.push(`dns=${encodeSrValue(dnsList.join(","))}`);
    query.push(`keepalive=${keepalive}`);
    if (node.udp ?? true) {
      query.push("udp=1");
    }
    if (node.reserved && node.reserved.length > 0) {
      query.push(`reserved=${node.reserved.join(",")}`);
    } else if (node.amnezia_wg_option) {
      query.push("reserved=0,0,0");
    }
    if (node.amnezia_wg_option) {
      const f = node.amnezia_wg_option;
      const obfsObj: Record<string, string> = {
        jc: String(f.jc),
        jmin: String(f.jmin),
        jmax: String(f.jmax),
        s1: String(f.s1),
        s2: String(f.s2),
        h1: String(f.h1),
        h2: String(f.h2),
        h3: String(f.h3),
        h4: String(f.h4),
        ...(f.i1 ? { i1: f.i1 } : {}),
        random_trailers: "false",
        disable_cookies: "false",
      };
      query.push("obfs=amneziawg");
      query.push(`obfsParam=${encodeSrValue(JSON.stringify(obfsObj))}`);
      query.push("flag=CDN");
    }
    return `wg://${host}:${port}?${query.join("&")}#${encodeURIComponent(node.name)}`;
  }

  if (node.type === "masque") {
    const port = node.port ?? 443;
    const ip = stripMask(node.ip ?? "172.16.0.2/32") || "172.16.0.2";
    const mtu = node.mtu ?? 1280;
    const dnsList = node.dns && node.dns.length > 0 ? node.dns : ["1.1.1.1", "8.8.8.8"];
    const cc = node.congestion_controller ?? "bbr";
    const sni = node.sni ?? "consumer-masque.cloudflareclient.com";
    const uri = node.uri ?? "https://cloudflareaccess.com";
    const query: string[] = [
      `publicKey=${encodeSrValue(node.public_key)}`,
      `privateKey=${encodeSrValue(node.private_key)}`,
      `ip=${encodeSrValue(ip)}`,
      `mtu=${mtu}`,
      `dns=${encodeSrValue(dnsList.join(","))}`,
      "udp=1",
      `cc=${encodeSrValue(cc)}`,
      `sni=${encodeSrValue(sni)}`,
      `uri=${encodeSrValue(uri)}`,
    ];
    if (node.network === "h2") {
      query.push("h2=1");
    }
    query.push("flag=CDN");
    return `masque://${host}:${port}?${query.join("&")}#${encodeURIComponent(node.name)}`;
  }

  const port = node.port ?? 443;
  const flow = node.flow ?? "xtls-rprx-vision";
  const fp = node.client_fingerprint ?? "chrome";
  return (
    `vless://${encodeURIComponent(node.uuid)}@${host}:${port}` +
    `?encryption=none&security=reality` +
    `&sni=${encodeURIComponent(node.server_name)}` +
    `&fp=${encodeURIComponent(fp)}` +
    `&pbk=${encodeURIComponent(node.public_key)}` +
    `&sid=${encodeURIComponent(node.short_id)}` +
    `&flow=${encodeURIComponent(flow)}` +
    `&type=tcp#${encodeURIComponent(node.name)}`
  );
}

/**
 * Render a Base64-encoded Shadowrocket node subscription payload.
 */
export function renderShadowrocketSubscription(params: {
  entrances?: EntranceNode[];
  ip?: string;
  port?: number;
  entryDomain?: string;
  nodeProfile: NodeProfile;
  aiNodes: ExtraNodeConfig[];
  mediaNodes?: ExtraNodeConfig[];
  mode: "all" | "cf";
}): string {
  const { nodeProfile, aiNodes, mode } = params;
  const mediaNodes = params.mediaNodes ?? [];
  const entrances: EntranceNode[] =
    params.entrances && params.entrances.length > 0
      ? params.entrances
      : [{ ip: params.ip ?? "", port: params.port ?? 443, name: "CF-MEDIA" }];
  const entryDomain = params.entryDomain?.trim();
  const effectiveEntrances: EntranceNode[] = entryDomain
    ? [{ ip: entryDomain, port: entrances[0].port, name: entrances[0].name }]
    : entrances;

  const host =
    nodeProfile.transport?.headers?.Host ||
    nodeProfile.tls?.server_name ||
    "edgetunnel-trial.pages.dev";
  const wsPath = nodeProfile.transport?.path || "/";
  const sni = nodeProfile.tls?.server_name || host;

  const uris = effectiveEntrances.map((entry) => {
    const cfHost = formatHostForUri(entry.ip);
    return (
      `vless://${encodeURIComponent(nodeProfile.uuid)}@${cfHost}:${entry.port}` +
      `?encryption=none&security=tls` +
      `&sni=${encodeURIComponent(sni)}` +
      `&fp=chrome&type=ws` +
      `&host=${encodeURIComponent(host)}` +
      `&path=${encodeURIComponent(wsPath)}` +
      `#${encodeURIComponent(entry.name)}`
    );
  });

  if (mode === "all") {
    for (const media of mediaNodes) {
      uris.push(renderExtraUri(media));
    }
    for (const ai of aiNodes) {
      uris.push(renderExtraUri(ai));
    }
  }

  return toBase64Utf8(uris.join("\n"));
}
