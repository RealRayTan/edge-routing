import { EntranceNode, FetchLike } from "./github.js";
import { DnsSwitchConfig, UpstreamError } from "./types.js";

export type SwitchMode = "fast" | "stable";

export const CRON_MODE_MAP: Record<string, SwitchMode> = {
  "0 22 * * *": "fast",
  "30 10 * * MON-FRI": "stable",
  "30 5 * * SAT,SUN": "stable",
};

const CF_API_TIMEOUT_MS = 8000;
const TARGET_TTL = 60;

interface CloudflareDnsEnvelope {
  success?: boolean;
  result?: {
    content?: string;
    ttl?: number;
    proxied?: boolean;
  };
}

export function resolveTargetEntrance(
  entrances: EntranceNode[],
  mode: SwitchMode,
): { entrance: EntranceNode; effectiveMode: SwitchMode; fellBackToStable: boolean } {
  if (entrances.length === 0) {
    throw new UpstreamError("No active entrance nodes available");
  }

  if (mode === "stable") {
    return {
      entrance: entrances[0],
      effectiveMode: "stable",
      fellBackToStable: false,
    };
  }

  const fastEntrance =
    entrances.find((entry) => entry.name.toUpperCase() === "CF-FAST") ?? entrances[1];

  if (!fastEntrance) {
    return {
      entrance: entrances[0],
      effectiveMode: "stable",
      fellBackToStable: true,
    };
  }

  return {
    entrance: fastEntrance,
    effectiveMode: "fast",
    fellBackToStable: false,
  };
}

function buildDnsRecordUrl(config: DnsSwitchConfig): string {
  return `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(config.zone_id)}/dns_records/${encodeURIComponent(config.record_id)}`;
}

async function callDnsApi(
  url: string,
  init: RequestInit,
  fetcher: FetchLike,
  operation: string,
): Promise<CloudflareDnsEnvelope> {
  let response: Response;
  try {
    response = await fetcher(url, {
      ...init,
      signal: AbortSignal.timeout(CF_API_TIMEOUT_MS),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.name : "NetworkError";
    throw new UpstreamError(`Cloudflare DNS API ${operation} failed: ${detail}`);
  }

  if (!response.ok) {
    throw new UpstreamError(
      `Cloudflare DNS API ${operation} returned HTTP ${response.status}`,
    );
  }

  let body: CloudflareDnsEnvelope;
  try {
    body = (await response.json()) as CloudflareDnsEnvelope;
  } catch {
    throw new UpstreamError(`Cloudflare DNS API ${operation} returned invalid JSON`);
  }

  if (!body.success || !body.result) {
    throw new UpstreamError(`Cloudflare DNS API ${operation} reported failure`);
  }

  return body;
}

export async function getCurrentDnsRecord(
  config: DnsSwitchConfig,
  fetcher: FetchLike = fetch,
): Promise<{ ip: string; ttl: number; proxied: boolean }> {
  const url = buildDnsRecordUrl(config);
  const body = await callDnsApi(
    url,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${config.api_token}`,
      },
    },
    fetcher,
    "read",
  );

  const ip = typeof body.result?.content === "string" ? body.result.content.trim() : "";
  const ttl = typeof body.result?.ttl === "number" ? body.result.ttl : 0;
  const proxied = Boolean(body.result?.proxied);

  if (!ip) {
    throw new UpstreamError("Cloudflare DNS API read returned empty IP");
  }

  return { ip, ttl, proxied };
}

export async function switchDnsRecord(
  config: DnsSwitchConfig,
  targetIp: string,
  fetcher: FetchLike = fetch,
): Promise<{ updated: boolean; previousIp: string; targetIp: string }> {
  const current = await getCurrentDnsRecord(config, fetcher);
  if (
    current.ip === targetIp &&
    current.ttl === TARGET_TTL &&
    current.proxied === false
  ) {
    return {
      updated: false,
      previousIp: current.ip,
      targetIp,
    };
  }

  const url = buildDnsRecordUrl(config);
  await callDnsApi(
    url,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${config.api_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        type: "A",
        name: config.entry_domain,
        content: targetIp,
        ttl: TARGET_TTL,
        proxied: false,
      }),
    },
    fetcher,
    "update",
  );

  return {
    updated: true,
    previousIp: current.ip,
    targetIp,
  };
}
