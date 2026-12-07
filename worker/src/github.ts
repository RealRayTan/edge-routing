import { UpstreamError } from "./types.js";

export type FetchLike = typeof fetch;

const UPSTREAM_TIMEOUT_MS = 8000;

export interface EntranceNode {
  ip: string;
  port: number;
  name: string;
}

function parseSingleEntranceLine(
  rawLine: string,
  index: number,
  usedNames: Set<string>,
): EntranceNode {
  const hashIdx = rawLine.indexOf("#");
  const withoutLabel = (hashIdx === -1 ? rawLine : rawLine.slice(0, hashIdx)).trim();
  const rawLabel = hashIdx === -1 ? "" : rawLine.slice(hashIdx + 1).trim();

  if (!withoutLabel) {
    throw new UpstreamError("ip.txt entrance line is empty");
  }

  let ip = "";
  let port = 443;

  if (withoutLabel.startsWith("[")) {
    const closeIdx = withoutLabel.indexOf("]");
    if (closeIdx === -1) {
      throw new UpstreamError("ip.txt contains malformed IPv6 bracket");
    }
    ip = withoutLabel.slice(1, closeIdx).trim();
    const rest = withoutLabel.slice(closeIdx + 1).trim();
    if (rest.startsWith(":")) {
      const parsedPort = Number.parseInt(rest.slice(1), 10);
      if (!Number.isFinite(parsedPort) || parsedPort <= 0 || parsedPort > 65535) {
        throw new UpstreamError("ip.txt contains invalid port");
      }
      port = parsedPort;
    } else if (rest.length > 0) {
      throw new UpstreamError("ip.txt contains unexpected trailing characters");
    }
  } else {
    const colonIdx = withoutLabel.indexOf(":");
    if (colonIdx !== -1 && withoutLabel.indexOf(":", colonIdx + 1) === -1) {
      ip = withoutLabel.slice(0, colonIdx).trim();
      const portStr = withoutLabel.slice(colonIdx + 1).trim();
      const parsedPort = Number.parseInt(portStr, 10);
      if (!Number.isFinite(parsedPort) || parsedPort <= 0 || parsedPort > 65535) {
        throw new UpstreamError("ip.txt contains invalid port");
      }
      port = parsedPort;
    } else {
      ip = withoutLabel;
    }
  }

  if (!ip) {
    throw new UpstreamError("ip.txt entrance IP is empty");
  }

  const baseName = rawLabel || (index === 0 ? "CF-MEDIA" : `CF-MEDIA-BK${index}`);
  let name = baseName;
  let suffix = 2;
  while (usedNames.has(name)) {
    name = `${baseName}-${suffix}`;
    suffix += 1;
  }
  usedNames.add(name);

  return { ip, port, name };
}

/**
 * Parse all active entrance IPs, ports, and labels from ip.txt.
 * Supports `104.17.214.48:443#CF-MEDIA`, `104.17.214.48`, and `[2606:4700::1]:443#label`.
 */
export function parseEntranceIps(ipTxt: string): EntranceNode[] {
  const lines = ipTxt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  if (lines.length === 0) {
    throw new UpstreamError("ip.txt contains no active entrance line");
  }

  const usedNames = new Set<string>();
  return lines.map((line, index) => parseSingleEntranceLine(line, index, usedNames));
}

/**
 * Parse the first active entrance IP and port from ip.txt.
 * Supports `104.24.147.56:443#CF-MEDIA`, `104.24.147.56`, and `[2606:4700::1]:443#label`.
 */
export function parseEntranceIp(ipTxt: string): { ip: string; port: number } {
  const first = parseEntranceIps(ipTxt)[0];
  return { ip: first.ip, port: first.port };
}

async function fetchRawFile(
  repo: string,
  branch: string,
  filePath: string,
  fetcher: FetchLike = fetch,
): Promise<string> {
  const url = `https://raw.githubusercontent.com/${repo}/${branch}/${filePath}`;
  let response: Response;
  try {
    response = await fetcher(url, {
      headers: {
        "User-Agent": "edge-routing-sub-worker",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new UpstreamError(`Failed to fetch ${filePath} from GitHub: ${detail}`);
  }

  if (!response.ok) {
    throw new UpstreamError(
      `GitHub returned HTTP ${response.status} for ${filePath}`,
    );
  }

  return await response.text();
}

export async function fetchIpTxt(
  repo: string,
  branch: string,
  fetcher: FetchLike = fetch,
): Promise<string> {
  return fetchRawFile(repo, branch, "ip.txt", fetcher);
}

export async function fetchClashTemplate(
  repo: string,
  branch: string,
  fetcher: FetchLike = fetch,
): Promise<string> {
  const content = await fetchRawFile(repo, branch, "clients/clash.yaml", fetcher);
  if (!content.includes("rule-providers:")) {
    throw new UpstreamError("Upstream clients/clash.yaml is missing rule-providers");
  }
  return content;
}
