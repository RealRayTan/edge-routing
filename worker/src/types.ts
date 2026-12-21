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

export interface AmneziaWgOption {
  jc: number;
  jmin: number;
  jmax: number;
  s1: number;
  s2: number;
  h1: number;
  h2: number;
  h3: number;
  h4: number;
  i1?: string;
}

export interface WireGuardNode {
  name: string;
  type: "wireguard";
  server: string;
  port?: number;
  private_key: string;
  public_key: string;
  preshared_key?: string;
  ip?: string;
  ipv6?: string;
  mtu?: number;
  reserved?: number[];
  allowed_ips?: string[];
  persistent_keepalive?: number;
  udp?: boolean;
  remote_dns_resolve?: boolean;
  dns?: string[];
  amnezia_wg_option?: AmneziaWgOption;
  dialer_proxy?: string;
}

export interface MasqueNode {
  name: string;
  type: "masque";
  server: string;
  port?: number;
  network?: "h2" | "quic";
  uri?: string;
  sni?: string;
  private_key: string;
  public_key: string;
  ip?: string;
  ipv6?: string;
  mtu?: number;
  udp?: boolean;
  congestion_controller?: string;
  remote_dns_resolve?: boolean;
  dns?: string[];
  dialer_proxy?: string;
}

export type ExtraNodeConfig = SsAiNode | VlessAiNode | WireGuardNode | MasqueNode;
export type AiNodeConfig = ExtraNodeConfig;

export interface DnsSwitchConfig {
  entry_domain: string;
  zone_id: string;
  record_id: string;
  api_token: string;
}

export interface ParsedSecrets {
  nodeProfile: NodeProfile;
  aiNodes: ExtraNodeConfig[];
  mediaNodes: ExtraNodeConfig[];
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

function parseOptionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const val = obj[field];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

function parseOptionalStringList(obj: Record<string, unknown>, field: string): string[] | undefined {
  const val = obj[field];
  if (!Array.isArray(val)) return undefined;
  const cleaned = val
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim());
  return cleaned.length > 0 ? cleaned : undefined;
}

function parseOptionalIntList(obj: Record<string, unknown>, field: string): number[] | undefined {
  const val = obj[field];
  if (!Array.isArray(val)) return undefined;
  const nums = val
    .filter((item): item is number => typeof item === "number" && Number.isFinite(item))
    .map((item) => Math.trunc(item));
  return nums.length > 0 ? nums : undefined;
}

function parseAmneziaWgOption(raw: unknown, context: string): AmneziaWgOption | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) {
    throw new ConfigError(`${context} amnezia_wg_option must be an object`);
  }
  const numField = (field: string, fallback: number): number => {
    const val = raw[field];
    if (typeof val === "number" && Number.isFinite(val)) return Math.trunc(val);
    return fallback;
  };
  const i1 = parseOptionalString(raw, "i1");
  return {
    jc: numField("jc", 4),
    jmin: numField("jmin", 10),
    jmax: numField("jmax", 50),
    s1: numField("s1", 0),
    s2: numField("s2", 0),
    h1: numField("h1", 1),
    h2: numField("h2", 2),
    h3: numField("h3", 3),
    h4: numField("h4", 4),
    ...(i1 ? { i1 } : {}),
  };
}

function parseNodeItem(raw: unknown, index: number, label: string): ExtraNodeConfig {
  const context = `${label}[${index}]`;
  if (!isPlainObject(raw)) {
    throw new ConfigError(`${context} must be an object`);
  }
  const nodeType = typeof raw.type === "string" && raw.type.trim() ? raw.type.trim() : "vless";
  const name =
    typeof raw.name === "string" && raw.name.trim().length > 0 ? raw.name : "GCP-AI";
  const dialer_proxy = parseOptionalString(raw, "dialer_proxy");
  const port = typeof raw.port === "number" && Number.isFinite(raw.port) ? Math.trunc(raw.port) : undefined;

  if (nodeType === "ss") {
    return {
      name,
      type: "ss",
      server: requireNonEmptyString(raw, "server", context),
      port: port ?? 8443,
      cipher: parseOptionalString(raw, "cipher") ?? "aes-256-gcm",
      password: requireNonEmptyString(raw, "password", context),
      dialer_proxy,
    };
  }

  if (nodeType === "vless") {
    return {
      name,
      type: "vless",
      server: requireNonEmptyString(raw, "server", context),
      port: port ?? 443,
      uuid: requireNonEmptyString(raw, "uuid", context),
      flow: parseOptionalString(raw, "flow") ?? "xtls-rprx-vision",
      server_name: requireNonEmptyString(raw, "server_name", context),
      client_fingerprint: parseOptionalString(raw, "client_fingerprint") ?? "chrome",
      public_key: requireNonEmptyString(raw, "public_key", context),
      short_id: requireNonEmptyString(raw, "short_id", context),
      dialer_proxy,
    };
  }

  if (nodeType === "wireguard") {
    const mtu =
      typeof raw.mtu === "number" && Number.isFinite(raw.mtu) ? Math.trunc(raw.mtu) : 1280;
    const persistent_keepalive =
      typeof raw.persistent_keepalive === "number" && Number.isFinite(raw.persistent_keepalive)
        ? Math.trunc(raw.persistent_keepalive)
        : 25;
    const ip = parseOptionalString(raw, "ip");
    const ipv6 = parseOptionalString(raw, "ipv6");
    if (!ip && !ipv6) {
      throw new ConfigError(`${context} wireguard node requires ip or ipv6`);
    }
    return {
      name,
      type: "wireguard",
      server: requireNonEmptyString(raw, "server", context).trim(),
      port: port ?? 51820,
      private_key: requireNonEmptyString(raw, "private_key", context).trim(),
      public_key: requireNonEmptyString(raw, "public_key", context).trim(),
      preshared_key: parseOptionalString(raw, "preshared_key"),
      ip,
      ipv6,
      mtu,
      reserved: parseOptionalIntList(raw, "reserved"),
      allowed_ips: parseOptionalStringList(raw, "allowed_ips"),
      persistent_keepalive,
      udp: typeof raw.udp === "boolean" ? raw.udp : true,
      remote_dns_resolve: typeof raw.remote_dns_resolve === "boolean" ? raw.remote_dns_resolve : true,
      dns: parseOptionalStringList(raw, "dns"),
      amnezia_wg_option: parseAmneziaWgOption(raw.amnezia_wg_option, context),
      dialer_proxy,
    };
  }

  if (nodeType === "masque") {
    const rawNetwork = parseOptionalString(raw, "network");
    if (rawNetwork && rawNetwork !== "h2" && rawNetwork !== "quic") {
      throw new ConfigError(`${context} masque network must be 'h2' or 'quic'`);
    }
    const mtu =
      typeof raw.mtu === "number" && Number.isFinite(raw.mtu) ? Math.trunc(raw.mtu) : 1280;
    return {
      name,
      type: "masque",
      server: requireNonEmptyString(raw, "server", context).trim(),
      port: port ?? 443,
      network: (rawNetwork as "h2" | "quic" | undefined) ?? "quic",
      uri: parseOptionalString(raw, "uri") ?? "https://cloudflareaccess.com",
      sni: parseOptionalString(raw, "sni") ?? "consumer-masque.cloudflareclient.com",
      private_key: requireNonEmptyString(raw, "private_key", context).trim(),
      public_key: requireNonEmptyString(raw, "public_key", context).trim(),
      ip: parseOptionalString(raw, "ip") ?? "172.16.0.2/32",
      ipv6: parseOptionalString(raw, "ipv6"),
      mtu,
      udp: typeof raw.udp === "boolean" ? raw.udp : true,
      congestion_controller: parseOptionalString(raw, "congestion_controller") ?? "bbr",
      remote_dns_resolve: typeof raw.remote_dns_resolve === "boolean" ? raw.remote_dns_resolve : true,
      dns: parseOptionalStringList(raw, "dns"),
      dialer_proxy,
    };
  }

  throw new ConfigError(`Unsupported proxy type at ${context}`);
}

function parseNodeListSecret(rawText: string | undefined, label: string): ExtraNodeConfig[] {
  if (!rawText || rawText.trim().length === 0) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ConfigError(`Invalid ${label} format`);
  }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  return items.map((item, idx) => parseNodeItem(item, idx, label));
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
  MEDIA_NODES_JSON?: string;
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
  const aiNodes = parseNodeListSecret(env.AI_NODES_JSON, "AI_NODES_JSON");
  const mediaNodes = parseNodeListSecret(env.MEDIA_NODES_JSON, "MEDIA_NODES_JSON");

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

  return { nodeProfile, aiNodes, mediaNodes, dnsSwitch };
}
