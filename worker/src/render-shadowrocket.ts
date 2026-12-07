import { AiNodeConfig, NodeProfile } from "./types.js";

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

function renderAiUri(ai: AiNodeConfig): string {
  const host = formatHostForUri(ai.server);

  if (ai.type === "ss") {
    const port = ai.port ?? 8443;
    const cipher = ai.cipher ?? "aes-256-gcm";
    const userInfo = toBase64Utf8(`${cipher}:${ai.password}`);
    return `ss://${userInfo}@${host}:${port}#${encodeURIComponent(ai.name)}`;
  }

  const port = ai.port ?? 443;
  const flow = ai.flow ?? "xtls-rprx-vision";
  const fp = ai.client_fingerprint ?? "chrome";
  return (
    `vless://${encodeURIComponent(ai.uuid)}@${host}:${port}` +
    `?encryption=none&security=reality` +
    `&sni=${encodeURIComponent(ai.server_name)}` +
    `&fp=${encodeURIComponent(fp)}` +
    `&pbk=${encodeURIComponent(ai.public_key)}` +
    `&sid=${encodeURIComponent(ai.short_id)}` +
    `&flow=${encodeURIComponent(flow)}` +
    `&type=tcp#${encodeURIComponent(ai.name)}`
  );
}

/**
 * Render a Base64-encoded Shadowrocket node subscription payload.
 */
export function renderShadowrocketSubscription(params: {
  ip: string;
  port?: number;
  nodeProfile: NodeProfile;
  aiNodes: AiNodeConfig[];
  mode: "all" | "cf";
}): string {
  const { ip, port = 443, nodeProfile, aiNodes, mode } = params;

  const host =
    nodeProfile.transport?.headers?.Host ||
    nodeProfile.tls?.server_name ||
    "edgetunnel-trial.pages.dev";
  const wsPath = nodeProfile.transport?.path || "/";
  const sni = nodeProfile.tls?.server_name || host;
  const cfHost = formatHostForUri(ip);

  const cfUri =
    `vless://${encodeURIComponent(nodeProfile.uuid)}@${cfHost}:${port}` +
    `?encryption=none&security=tls` +
    `&sni=${encodeURIComponent(sni)}` +
    `&fp=chrome&type=ws` +
    `&host=${encodeURIComponent(host)}` +
    `&path=${encodeURIComponent(wsPath)}` +
    `#${encodeURIComponent("CF-MEDIA")}`;

  const uris = [cfUri];
  if (mode === "all") {
    for (const ai of aiNodes) {
      uris.push(renderAiUri(ai));
    }
  }

  return toBase64Utf8(uris.join("\n"));
}
