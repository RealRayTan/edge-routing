import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createExecutionContext,
  env as baseEnv,
  waitOnExecutionContext,
} from "cloudflare:test";
import worker from "../src/index.js";

const TEST_TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";

const SAMPLE_NODE_PROFILE = {
  type: "vless",
  uuid: "11111111-2222-3333-4444-555555555555",
  server_port: 443,
  tls: { enabled: true, server_name: "edge-test.pages.dev" },
  transport: {
    type: "ws",
    path: "/proxyip=1.2.3.4:443",
    headers: { Host: "edge-test.pages.dev" },
  },
};

const SAMPLE_SS_AI = {
  name: "GCP-AI-SS",
  type: "ss",
  server: "198.51.100.10",
  port: 8443,
  cipher: "aes-256-gcm",
  password: "super-secret-ss-password",
  dialer_proxy: "CF-MEDIA",
};

const SAMPLE_VLESS_AI = {
  name: "GCP-AI",
  type: "vless",
  server: "203.0.113.20",
  port: 443,
  uuid: "99999999-8888-7777-6666-555555555555",
  flow: "xtls-rprx-vision",
  server_name: "www.microsoft.com",
  client_fingerprint: "chrome",
  public_key: "test-public-key-xyz",
  short_id: "abcd1234",
  dialer_proxy: "CF-MEDIA",
};

const SAMPLE_CLASH_TEMPLATE = `proxy-groups:
  - name: 日常流媒体
    type: select

rule-providers:
  proxy:
    type: http
    behavior: domain
    url: "https://example.com/proxy.txt"
    path: ./ruleset/proxy.yaml
    interval: 86400

rules:
  - AND,((NETWORK,udp),(DST-PORT,443),(DOMAIN-SUFFIX,googlevideo.com)),REJECT
  - DOMAIN-SUFFIX,gemini.google.com,AI-专线
  - MATCH,日常流媒体
`;

function decodeBase64Utf8(b64: string): string {
  const binary = atob(b64);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function buildTestEnv(overrides: Partial<Env> = {}): Env {
  return {
    ...baseEnv,
    SUB_TOKEN: TEST_TOKEN,
    NODE_PROFILE_JSON: JSON.stringify(SAMPLE_NODE_PROFILE),
    AI_NODES_JSON: JSON.stringify(SAMPLE_SS_AI),
    ...overrides,
  };
}

function mockGitHubFetch(options: {
  ipStatus?: number;
  ipBody?: string;
  clashStatus?: number;
  clashBody?: string;
} = {}): void {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "https://raw.githubusercontent.com/RealRayTan/edge-routing/main/ip.txt") {
      return new Response(options.ipBody ?? "104.24.147.56:443#CF-MEDIA\n", {
        status: options.ipStatus ?? 200,
      });
    }
    if (url === "https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/clash.yaml") {
      return new Response(options.clashBody ?? SAMPLE_CLASH_TEMPLATE, {
        status: options.clashStatus ?? 200,
      });
    }
    throw new Error(`Unexpected upstream URL: ${url}`);
  });
}

async function callWorker(
  path: string,
  init: RequestInit = {},
  envOverrides: Partial<Env> = {},
): Promise<Response> {
  const ctx = createExecutionContext();
  const request = new Request(`https://edge-routing-sub.example.workers.dev${path}`, init);
  const response = await worker.fetch(request, buildTestEnv(envOverrides), ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

describe("edge-routing subscription worker", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects missing, wrong, and different-length tokens with 404", async () => {
    for (const path of [
      "/",
      "/clash",
      "/short/clash",
      `/${"0".repeat(TEST_TOKEN.length)}/clash`,
      `/${TEST_TOKEN}/clash/extra`,
    ]) {
      const res = await callWorker(path);
      expect(res.status).toBe(404);
    }
  });

  it("rejects non-GET/HEAD methods with 405", async () => {
    const res = await callWorker(`/${TEST_TOKEN}/clash`, { method: "POST" });
    expect(res.status).toBe(405);
  });

  it("renders complete Clash/Murge YAML with sniffer, fake-ip DNS, SS AI node, and rules", async () => {
    mockGitHubFetch();

    const res = await callWorker(`/${TEST_TOKEN}/clash`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/yaml");
    expect(res.headers.get("Content-Disposition")).toContain("edge-routing.yaml");
    expect(res.headers.get("profile-update-interval")).toBe("24");
    expect(res.headers.get("Cache-Control")).toBe("no-store");

    const yaml = await res.text();
    expect(yaml).toContain("sniffer:");
    expect(yaml).toContain("enhanced-mode: fake-ip");
    expect(yaml).toContain("https://223.5.5.5/dns-query");
    expect(yaml).toContain("server: 104.24.147.56");
    expect(yaml).toContain(`uuid: ${SAMPLE_NODE_PROFILE.uuid}`);
    expect(yaml).toContain('path: "/proxyip=1.2.3.4:443"');
    expect(yaml).toContain('name: "GCP-AI-SS"');
    expect(yaml).toContain('password: "super-secret-ss-password"');
    expect(yaml).toContain("dialer-proxy: CF-MEDIA");
    expect(yaml).toContain("rule-providers:");
    expect(yaml).toContain("rules:");

    const discordSection = yaml.split("  - name: Discord")[1].split("  - name: Twitter/X")[0];
    expect(discordSection.indexOf('"GCP-AI-SS"')).toBeLessThan(
      discordSection.indexOf('"日常流媒体"'),
    );
    const twitterSection = yaml.split("  - name: Twitter/X")[1].split("rule-providers:")[0];
    expect(twitterSection.indexOf('"GCP-AI-SS"')).toBeLessThan(
      twitterSection.indexOf('"日常流媒体"'),
    );
  });

  it("renders CF-FALLBACK and multi-entrance URIs when ip.txt has multiple entrances", async () => {
    mockGitHubFetch({
      ipBody: [
        "104.17.214.48:443#CF-MEDIA",
        "104.25.183.85:443#CF-MEDIA-BK1",
        "108.162.192.177:443#CF-MEDIA-BK2",
      ].join("\n"),
    });

    const clashRes = await callWorker(`/${TEST_TOKEN}/clash`);
    expect(clashRes.status).toBe(200);
    const yaml = await clashRes.text();
    expect(yaml).toContain('name: "CF-MEDIA"');
    expect(yaml).toContain('name: "CF-MEDIA-BK1"');
    expect(yaml).toContain('name: "CF-MEDIA-BK2"');
    expect(yaml).toContain("server: 104.17.214.48");
    expect(yaml).toContain("server: 104.25.183.85");
    expect(yaml).toContain("server: 108.162.192.177");
    expect(yaml).toContain("dialer-proxy: CF-FALLBACK");
    expect(yaml).toContain("  - name: CF-FALLBACK\n    type: fallback");

    const srAllRes = await callWorker(`/${TEST_TOKEN}/shadowrocket`);
    expect(srAllRes.status).toBe(200);
    const decodedAll = decodeBase64Utf8(await srAllRes.text());
    const linesAll = decodedAll.split("\n");
    expect(linesAll).toHaveLength(4);
    expect(linesAll[0]).toContain("@104.17.214.48:443");
    expect(linesAll[0]).toContain("#CF-MEDIA");
    expect(linesAll[1]).toContain("@104.25.183.85:443");
    expect(linesAll[1]).toContain("#CF-MEDIA-BK1");
    expect(linesAll[2]).toContain("@108.162.192.177:443");
    expect(linesAll[2]).toContain("#CF-MEDIA-BK2");
    expect(linesAll[3]).toContain("#GCP-AI-SS");

    const srCfRes = await callWorker(`/${TEST_TOKEN}/shadowrocket?nodes=cf`);
    expect(srCfRes.status).toBe(200);
    const linesCf = decodeBase64Utf8(await srCfRes.text()).split("\n");
    expect(linesCf).toHaveLength(3);
    expect(linesCf[2]).toContain("#CF-MEDIA-BK2");

    const healthRes = await callWorker(`/${TEST_TOKEN}/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = JSON.parse(await healthRes.text()) as Record<string, unknown>;
    expect(healthJson.ip).toBe("104.17.214.48");
    expect(healthJson.ips).toEqual([
      "104.17.214.48",
      "104.25.183.85",
      "108.162.192.177",
    ]);
    expect(healthJson.entrance_count).toBe(3);
  });

  it("renders VLESS Reality and multi-AI node arrays in Clash YAML", async () => {
    mockGitHubFetch({
      ipBody: "104.16.39.201:443#CF-MEDIA\n",
    });

    const res = await callWorker(`/${TEST_TOKEN}/clash`, {}, {
      AI_NODES_JSON: JSON.stringify([SAMPLE_SS_AI, SAMPLE_VLESS_AI]),
    });
    expect(res.status).toBe(200);
    const yaml = await res.text();
    expect(yaml).toContain("server: 104.16.39.201");
    expect(yaml).toContain('name: "GCP-AI-SS"');
    expect(yaml).toContain('name: "GCP-AI"');
    expect(yaml).toContain("public-key: test-public-key-xyz");
    expect(yaml).toContain("short-id: abcd1234");
    expect(yaml).toContain("flow: xtls-rprx-vision");
  });

  it("renders Shadowrocket Base64 subscription for all nodes by default and supports ?nodes=cf", async () => {
    mockGitHubFetch();
    const allRes = await callWorker(`/${TEST_TOKEN}/shadowrocket`);
    expect(allRes.status).toBe(200);
    expect(allRes.headers.get("Content-Type")).toContain("text/plain");
    expect(allRes.headers.get("Cache-Control")).toBe("no-store");

    const decodedAll = decodeBase64Utf8(await allRes.text());
    const allLines = decodedAll.split("\n");
    expect(allLines).toHaveLength(2);
    expect(allLines[0]).toContain(`vless://${SAMPLE_NODE_PROFILE.uuid}@104.24.147.56:443`);
    expect(allLines[0]).toContain("#CF-MEDIA");
    expect(allLines[1]).toMatch(/^ss:\/\/.+@198\.51\.100\.10:8443#GCP-AI-SS$/);

    const cfRes = await callWorker(`/${TEST_TOKEN}/shadowrocket?nodes=cf`);
    expect(cfRes.status).toBe(200);
    const decodedCf = decodeBase64Utf8(await cfRes.text());
    expect(decodedCf.split("\n")).toHaveLength(1);
    expect(decodedCf).toContain("#CF-MEDIA");
    expect(decodedCf).not.toContain("GCP-AI-SS");
  });

  it("auto-routes /sub by User-Agent", async () => {
    mockGitHubFetch();
    const srRes = await callWorker(`/${TEST_TOKEN}/sub`, {
      headers: { "User-Agent": "Shadowrocket/2311 CFNetwork/1498 Darwin/23.6.0" },
    });
    expect(srRes.status).toBe(200);
    expect(srRes.headers.get("Content-Type")).toContain("text/plain");
    const decoded = decodeBase64Utf8(await srRes.text());
    expect(decoded).toContain("#CF-MEDIA");

    const murgeRes = await callWorker(`/${TEST_TOKEN}/sub`, {
      headers: { "User-Agent": "Murge/1.2.2" },
    });
    expect(murgeRes.status).toBe(200);
    expect(murgeRes.headers.get("Content-Type")).toContain("text/yaml");
    expect(await murgeRes.text()).toContain("proxy-groups:");
  });

  it("returns sanitized health JSON without leaking secrets", async () => {
    mockGitHubFetch();

    const res = await callWorker(`/${TEST_TOKEN}/health`);
    expect(res.status).toBe(200);
    const bodyText = await res.text();
    const json = JSON.parse(bodyText) as Record<string, unknown>;

    expect(json.ok).toBe(true);
    expect(json.ip).toBe("104.24.147.56");
    expect(json.ai_node_count).toBe(1);
    expect(json.ai_node_names).toEqual(["GCP-AI-SS"]);
    expect(json.clash_rule_lines).toBe(3);

    expect(bodyText).not.toContain(TEST_TOKEN);
    expect(bodyText).not.toContain(SAMPLE_NODE_PROFILE.uuid);
    expect(bodyText).not.toContain(SAMPLE_SS_AI.password);
  });

  it("returns 501 for reserved /singbox endpoint", async () => {
    const res = await callWorker(`/${TEST_TOKEN}/singbox`);
    expect(res.status).toBe(501);
  });

  it("returns 502 when upstream GitHub returns 500 or malformed clash.yaml", async () => {
    mockGitHubFetch({ clashStatus: 500, clashBody: "boom" });
    const errRes = await callWorker(`/${TEST_TOKEN}/clash`);
    expect(errRes.status).toBe(502);

    vi.restoreAllMocks();
    mockGitHubFetch({ clashBody: "rules:\n  - MATCH,DIRECT\n" });
    const invalidRes = await callWorker(`/${TEST_TOKEN}/clash`);
    expect(invalidRes.status).toBe(502);
  });
});
