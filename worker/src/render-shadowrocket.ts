import { EntranceNode } from "./github.js";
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
  entrances?: EntranceNode[];
  ip?: string;
  port?: number;
  entryDomain?: string;
  nodeProfile: NodeProfile;
  aiNodes: AiNodeConfig[];
  mode: "all" | "cf";
}): string {
  const { nodeProfile, aiNodes, mode } = params;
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
    for (const ai of aiNodes) {
      uris.push(renderAiUri(ai));
    }
  }

  return toBase64Utf8(uris.join("\n"));
}
