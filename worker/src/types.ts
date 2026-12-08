export interface NodeProfile {
  type?: string;
  uuid: string;
  server_port?: number;
  tls?: {
    enabled?: boolean;
    server_name?: string;
    insecure?: boolean;
  };
  transport?: {
    type?: string;
    path?: string;
    headers?: {
      Host?: string;
    };
  };
}

export interface SsAiNode {
  name: string;
  type: "ss";
  server: string;
  port?: number;
  cipher?: string;
  password: string;
  dialer_proxy?: string;
}

export interface VlessAiNode {
  name: string;
  type: "vless";
  server: string;
  port?: number;
  uuid: string;
  flow?: string;
  server_name: string;
  client_fingerprint?: string;
  public_key: string;
  short_id: string;
  dialer_proxy?: string;
}

export type AiNodeConfig = SsAiNode | VlessAiNode;

export interface DnsSwitchConfig {
  entry_domain: string;
  zone_id: string;
  record_id: string;
  api_token: string;
}

export interface ParsedSecrets {
  nodeProfile: NodeProfile;
  aiNodes: AiNodeConfig[];
  dnsSwitch?: DnsSwitchConfig;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export class UpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpstreamError";
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireNonEmptyString(
  obj: Record<string, unknown>,
  field: string,
  context: string,
): string {
  const val = obj[field];
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new ConfigError(`${context} missing valid string field: ${field}`);
  }
  return val;
}

function parseAiNodeItem(raw: unknown, index: number): AiNodeConfig {
  if (!isPlainObject(raw)) {
    throw new ConfigError(`AI_NODES_JSON[${index}] must be an object`);
  }
  const nodeType = typeof raw.type === "string" && raw.type.trim() ? raw.type : "vless";
  const name =
    typeof raw.name === "string" && raw.name.trim().length > 0 ? raw.name : "GCP-AI";
  const dialer_proxy =
    typeof raw.dialer_proxy === "string" && raw.dialer_proxy.trim().length > 0
      ? raw.dialer_proxy
      : undefined;
  const port = typeof raw.port === "number" && Number.isFinite(raw.port) ? Math.trunc(raw.port) : undefined;

  if (nodeType === "ss") {
    return {
      name,
      type: "ss",
      server: requireNonEmptyString(raw, "server", `AI_NODES_JSON[${index}]`),
      port: port ?? 8443,
      cipher:
        typeof raw.cipher === "string" && raw.cipher.trim().length > 0
          ? raw.cipher
          : "aes-256-gcm",
      password: requireNonEmptyString(raw, "password", `AI_NODES_JSON[${index}]`),
      dialer_proxy,
    };
  }

  if (nodeType === "vless") {
    return {
      name,
      type: "vless",
      server: requireNonEmptyString(raw, "server", `AI_NODES_JSON[${index}]`),
      port: port ?? 443,
      uuid: requireNonEmptyString(raw, "uuid", `AI_NODES_JSON[${index}]`),
      flow:
        typeof raw.flow === "string" && raw.flow.trim().length > 0
          ? raw.flow
          : "xtls-rprx-vision",
      server_name: requireNonEmptyString(raw, "server_name", `AI_NODES_JSON[${index}]`),
      client_fingerprint:
        typeof raw.client_fingerprint === "string" && raw.client_fingerprint.trim().length > 0
          ? raw.client_fingerprint
          : "chrome",
      public_key: requireNonEmptyString(raw, "public_key", `AI_NODES_JSON[${index}]`),
      short_id: requireNonEmptyString(raw, "short_id", `AI_NODES_JSON[${index}]`),
      dialer_proxy,
    };
  }

  throw new ConfigError(`Unsupported AI proxy type at index ${index}`);
}

function parseDnsSwitchConfig(raw: unknown): DnsSwitchConfig {
  if (!isPlainObject(raw)) {
    throw new ConfigError("DNS_SWITCH_JSON must be a JSON object");
  }
  return {
    entry_domain: requireNonEmptyString(raw, "entry_domain", "DNS_SWITCH_JSON").trim(),
    zone_id: requireNonEmptyString(raw, "zone_id", "DNS_SWITCH_JSON").trim(),
    record_id: requireNonEmptyString(raw, "record_id", "DNS_SWITCH_JSON").trim(),
    api_token: requireNonEmptyString(raw, "api_token", "DNS_SWITCH_JSON").trim(),
  };
}

/**
 * Parse and validate Worker secret JSON payloads without echoing any secret values in errors.
 */
export function parseSecrets(env: {
  NODE_PROFILE_JSON?: string;
  AI_NODES_JSON?: string;
  DNS_SWITCH_JSON?: string;
}): ParsedSecrets {
  if (!env.NODE_PROFILE_JSON || env.NODE_PROFILE_JSON.trim().length === 0) {
    throw new ConfigError("Missing NODE_PROFILE_JSON secret");
  }

  let rawProfile: unknown;
  try {
    rawProfile = JSON.parse(env.NODE_PROFILE_JSON);
  } catch {
    throw new ConfigError("Invalid NODE_PROFILE_JSON format");
  }

  if (!isPlainObject(rawProfile)) {
    throw new ConfigError("NODE_PROFILE_JSON must be a JSON object");
  }
  requireNonEmptyString(rawProfile, "uuid", "NODE_PROFILE_JSON");

  const nodeProfile = rawProfile as unknown as NodeProfile;

  let aiNodes: AiNodeConfig[] = [];
  if (env.AI_NODES_JSON && env.AI_NODES_JSON.trim().length > 0) {
    let rawAi: unknown;
    try {
      rawAi = JSON.parse(env.AI_NODES_JSON);
    } catch {
      throw new ConfigError("Invalid AI_NODES_JSON format");
    }
    const items = Array.isArray(rawAi) ? rawAi : [rawAi];
    aiNodes = items.map((item, idx) => parseAiNodeItem(item, idx));
  }

  let dnsSwitch: DnsSwitchConfig | undefined;
  if (env.DNS_SWITCH_JSON && env.DNS_SWITCH_JSON.trim().length > 0) {
    let rawDns: unknown;
    try {
      rawDns = JSON.parse(env.DNS_SWITCH_JSON);
    } catch {
      throw new ConfigError("Invalid DNS_SWITCH_JSON format");
    }
    dnsSwitch = parseDnsSwitchConfig(rawDns);
  }

  return { nodeProfile, aiNodes, dnsSwitch };
}
