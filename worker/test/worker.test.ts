import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createExecutionContext,
  createScheduledController,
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

const SAMPLE_ROUTE64_WG = {
  name: "ROUTE64-AI",
  type: "wireguard",
  server: "84.75.178.7",
  port: 20229,
  private_key: "route64-secret-private-key-base64==",
  public_key: "nhdwMiv71/NGSGGUWpWXvNyySZxabaskxAr3JvOi0X8=",
  ipv6: "2a11:6c7:f49:e5::2/64",
  mtu: 1280,
  allowed_ips: ["::/1", "8000::/1"],
  persistent_keepalive: 25,
  udp: true,
  remote_dns_resolve: true,
  dns: ["2602:fc59:b0:9e::64", "2001:67c:2960::64"],
};

const SAMPLE_WARP_MEDIA = [
  {
    name: "WARP-AWG",
    type: "wireguard",
    server: "162.159.192.1",
    port: 2408,
    private_key: "warp-awg-secret-private-key-base64==",
    public_key: "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=",
    ip: "172.16.0.2",
    ipv6: "2606:4700:110::2/128",
    mtu: 1280,
    persistent_keepalive: 25,
    udp: true,
    remote_dns_resolve: true,
    dns: ["1.1.1.1", "8.8.8.8"],
    amnezia_wg_option: {
      jc: 5,
      jmin: 20,
      jmax: 60,
      s1: 0,
      s2: 0,
      h1: 1,
      h2: 2,
      h3: 3,
      h4: 4,
      i1: "<r 2><b 0x8180>",
    },
  },
  {
    name: "WARP-MASQUE-H2",
    type: "masque",
    server: "162.159.198.2",
    port: 443,
    network: "h2",
    uri: "https://cloudflareaccess.com",
    sni: "consumer-masque.cloudflareclient.com",
    private_key: "warp-masque-secret-private-key==",
    public_key: "warp-masque-public-key==",
    ip: "172.16.0.2/32",
    mtu: 1280,
    udp: true,
    congestion_controller: "bbr",
    remote_dns_resolve: true,
    dns: ["1.1.1.1", "8.8.8.8"],
  },
  {
    name: "WARP-MASQUE-H3",
    type: "masque",
    server: "162.159.198.1",
    port: 443,
    network: "quic",
    uri: "https://cloudflareaccess.com",
    sni: "consumer-masque.cloudflareclient.com",
    private_key: "warp-masque-secret-private-key==",
    public_key: "warp-masque-public-key==",
    ip: "172.16.0.2/32",
    mtu: 1280,
    udp: true,
    congestion_controller: "bbr",
    remote_dns_resolve: true,
    dns: ["1.1.1.1", "8.8.8.8"],
  },
];

const SAMPLE_DNS_SWITCH = {
  entry_domain: "edge.example.test",
  zone_id: "zone-secret-id-123",
  record_id: "record-secret-id-456",
  api_token: "cf-dns-edit-token-secret-789",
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

    const discordSection = yaml.split("  - name: Discord")[1].split("rule-providers:")[0];
    expect(discordSection.indexOf('"日常流媒体"')).toBeLessThan(
      discordSection.indexOf('"GCP-AI-SS"'),
    );
    expect(yaml).not.toContain("  - name: Twitter/X");
  });

  it("renders flat select group and multi-entrance URIs when ip.txt has multiple entrances", async () => {
    mockGitHubFetch({
      ipBody: [
        "104.17.214.48:443#CF-MEDIA",
        "104.25.183.85:443#CF-FAST",
      ].join("\n"),
    });

    const clashRes = await callWorker(`/${TEST_TOKEN}/clash`);
    expect(clashRes.status).toBe(200);
    const yaml = await clashRes.text();
    expect(yaml).toContain('name: "CF-MEDIA"');
    expect(yaml).toContain('name: "CF-FAST"');
    expect(yaml).toContain("server: 104.17.214.48");
    expect(yaml).toContain("server: 104.25.183.85");
    expect(yaml).toContain("dialer-proxy: CF-MEDIA");
    expect(yaml).not.toContain("CF-FALLBACK");

    const srAllRes = await callWorker(`/${TEST_TOKEN}/shadowrocket`);
    expect(srAllRes.status).toBe(200);
    const decodedAll = decodeBase64Utf8(await srAllRes.text());
    const linesAll = decodedAll.split("\n");
    expect(linesAll).toHaveLength(3);
    expect(linesAll[0]).toContain("@104.17.214.48:443");
    expect(linesAll[0]).toContain("#CF-MEDIA");
    expect(linesAll[1]).toContain("@104.25.183.85:443");
    expect(linesAll[1]).toContain("#CF-FAST");
    expect(linesAll[2]).toContain("#GCP-AI-SS");

    const srCfRes = await callWorker(`/${TEST_TOKEN}/shadowrocket?nodes=cf`);
    expect(srCfRes.status).toBe(200);
    const linesCf = decodeBase64Utf8(await srCfRes.text()).split("\n");
    expect(linesCf).toHaveLength(2);
    expect(linesCf[1]).toContain("#CF-FAST");

    const healthRes = await callWorker(`/${TEST_TOKEN}/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = JSON.parse(await healthRes.text()) as Record<string, unknown>;
    expect(healthJson.ip).toBe("104.17.214.48");
    expect(healthJson.ips).toEqual(["104.17.214.48", "104.25.183.85"]);
    expect(healthJson.entrance_count).toBe(2);
    expect(healthJson.dns_switch_enabled).toBe(false);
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

  it("renders single entry_domain node in clash and shadowrocket when DNS_SWITCH_JSON is configured", async () => {
    mockGitHubFetch({
      ipBody: "104.16.39.201:443#CF-MEDIA\n172.64.154.1:443#CF-FAST\n",
    });
    const envWithDns = {
      DNS_SWITCH_JSON: JSON.stringify(SAMPLE_DNS_SWITCH),
    };

    const clashRes = await callWorker(`/${TEST_TOKEN}/clash`, {}, envWithDns);
    expect(clashRes.status).toBe(200);
    const yaml = await clashRes.text();
    expect(yaml).toContain("server: edge.example.test");
    expect(yaml).not.toContain("104.16.39.201");
    expect(yaml).not.toContain("172.64.154.1");
    expect(yaml).toContain('"edge.example.test"');

    const srRes = await callWorker(`/${TEST_TOKEN}/shadowrocket?nodes=cf`, {}, envWithDns);
    expect(srRes.status).toBe(200);
    const lines = decodeBase64Utf8(await srRes.text()).split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("@edge.example.test:443");
    expect(lines[0]).toContain("#CF-MEDIA");
  });

  it("handles /switch endpoint validation, idempotency, fallback, and health reporting without leaking secrets", async () => {
    const patchBodies: Array<Record<string, unknown>> = [];
    let currentDnsIp = "104.16.39.201";
    let currentTtl = 60;
    let ipBody = "104.16.39.201:443#CF-MEDIA\n172.64.154.1:443#CF-FAST\n";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://raw.githubusercontent.com/RealRayTan/edge-routing/main/ip.txt") {
        return new Response(ipBody, { status: 200 });
      }
      if (url === "https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/clash.yaml") {
        return new Response(SAMPLE_CLASH_TEMPLATE, { status: 200 });
      }
      if (
        url ===
        `https://api.cloudflare.com/client/v4/zones/${SAMPLE_DNS_SWITCH.zone_id}/dns_records/${SAMPLE_DNS_SWITCH.record_id}`
      ) {
        if ((init?.method ?? "GET") === "GET") {
          return Response.json({
            success: true,
            result: { content: currentDnsIp, ttl: currentTtl, proxied: false },
          });
        }
        if (init?.method === "PATCH") {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          patchBodies.push(body);
          currentDnsIp = String(body.content);
          currentTtl = Number(body.ttl);
          return Response.json({
            success: true,
            result: { content: currentDnsIp, ttl: currentTtl, proxied: false },
          });
        }
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const badMode = await callWorker(`/${TEST_TOKEN}/switch?mode=invalid`);
    expect(badMode.status).toBe(400);

    const unconfigured = await callWorker(`/${TEST_TOKEN}/switch?mode=stable`);
    expect(unconfigured.status).toBe(501);

    const envWithDns = { DNS_SWITCH_JSON: JSON.stringify(SAMPLE_DNS_SWITCH) };

    const fastRes = await callWorker(`/${TEST_TOKEN}/switch?mode=fast`, {}, envWithDns);
    expect(fastRes.status).toBe(200);
    const fastText = await fastRes.text();
    const fastJson = JSON.parse(fastText) as Record<string, unknown>;
    expect(fastJson.ok).toBe(true);
    expect(fastJson.effective_mode).toBe("fast");
    expect(fastJson.target_ip).toBe("172.64.154.1");
    expect(fastJson.updated).toBe(true);
    expect(patchBodies).toHaveLength(1);
    expect(patchBodies[0]).toEqual({
      type: "A",
      name: SAMPLE_DNS_SWITCH.entry_domain,
      content: "172.64.154.1",
      ttl: 60,
      proxied: false,
    });
    expect(fastText).not.toContain(SAMPLE_DNS_SWITCH.api_token);
    expect(fastText).not.toContain(SAMPLE_DNS_SWITCH.zone_id);
    expect(fastText).not.toContain(SAMPLE_DNS_SWITCH.entry_domain);

    // Idempotent second call should not send PATCH
    const fastAgain = await callWorker(`/${TEST_TOKEN}/switch?mode=fast`, {}, envWithDns);
    expect(fastAgain.status).toBe(200);
    expect((JSON.parse(await fastAgain.text()) as Record<string, unknown>).updated).toBe(false);
    expect(patchBodies).toHaveLength(1);

    // Health reflects active_mode = fast
    const healthRes = await callWorker(`/${TEST_TOKEN}/health`, {}, envWithDns);
    expect(healthRes.status).toBe(200);
    const healthText = await healthRes.text();
    const healthJson = JSON.parse(healthText) as Record<string, unknown>;
    expect(healthJson.dns_switch_enabled).toBe(true);
    expect(healthJson.active_dns_ip).toBe("172.64.154.1");
    expect(healthJson.active_mode).toBe("fast");
    expect(healthText).not.toContain(SAMPLE_DNS_SWITCH.api_token);
    expect(healthText).not.toContain(SAMPLE_DNS_SWITCH.entry_domain);

    // Single-line ip.txt falls back to stable when fast is requested
    ipBody = "104.16.39.201:443#CF-MEDIA\n";
    const fallbackRes = await callWorker(`/${TEST_TOKEN}/switch?mode=fast`, {}, envWithDns);
    expect(fallbackRes.status).toBe(200);
    const fbJson = JSON.parse(await fallbackRes.text()) as Record<string, unknown>;
    expect(fbJson.effective_mode).toBe("stable");
    expect(fbJson.fell_back_to_stable).toBe(true);
    expect(fbJson.target_ip).toBe("104.16.39.201");
    expect(patchBodies).toHaveLength(2);
  });

  it("executes scheduled cron triggers for fast and stable modes", async () => {
    let currentDnsIp = "104.16.39.201";
    const patchIps: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://raw.githubusercontent.com/RealRayTan/edge-routing/main/ip.txt") {
        return new Response("104.16.39.201:443#CF-MEDIA\n172.64.154.1:443#CF-FAST\n", { status: 200 });
      }
      if (
        url ===
        `https://api.cloudflare.com/client/v4/zones/${SAMPLE_DNS_SWITCH.zone_id}/dns_records/${SAMPLE_DNS_SWITCH.record_id}`
      ) {
        if ((init?.method ?? "GET") === "GET") {
          return Response.json({
            success: true,
            result: { content: currentDnsIp, ttl: 60, proxied: false },
          });
        }
        if (init?.method === "PATCH") {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          currentDnsIp = String(body.content);
          patchIps.push(currentDnsIp);
          return Response.json({
            success: true,
            result: { content: currentDnsIp, ttl: 60, proxied: false },
          });
        }
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const envWithDns = buildTestEnv({ DNS_SWITCH_JSON: JSON.stringify(SAMPLE_DNS_SWITCH) });

    for (const cron of ["0 22 * * *", "30 10 * * MON-FRI", "0 22 * * *", "30 5 * * SAT,SUN"]) {
      const ctx = createExecutionContext();
      const ctrl = createScheduledController({ cron });
      await worker.scheduled(ctrl, envWithDns, ctx);
      await waitOnExecutionContext(ctx);
    }

    expect(patchIps).toEqual([
      "172.64.154.1",
      "104.16.39.201",
      "172.64.154.1",
      "104.16.39.201",
    ]);
  });

  it("renders WARP (AWG + MASQUE H2/H3) media nodes and Route64 WireGuard AI node across Clash, Shadowrocket, and Health", async () => {
    mockGitHubFetch({ ipBody: "104.16.39.201:443#CF-MEDIA\n" });
    const envWithUpgrade = {
      MEDIA_NODES_JSON: JSON.stringify(SAMPLE_WARP_MEDIA),
      AI_NODES_JSON: JSON.stringify([SAMPLE_ROUTE64_WG, SAMPLE_SS_AI]),
    };

    const clashRes = await callWorker(`/${TEST_TOKEN}/clash`, {}, envWithUpgrade);
    expect(clashRes.status).toBe(200);
    const yaml = await clashRes.text();
    expect(yaml).toContain("ipv6: true");
    expect(yaml).toContain('name: "WARP-AWG"');
    expect(yaml).toContain("amnezia-wg-option: {jc: 5, jmin: 20, jmax: 60, s1: 0, s2: 0, h1: 1, h2: 2, h3: 3, h4: 4, i1: \"<r 2><b 0x8180>\"}");
    expect(yaml).toContain('name: "WARP-MASQUE-H2"');
    expect(yaml).toContain("type: masque");
    expect(yaml).toContain("network: h2");
    expect(yaml).toContain('name: "WARP-MASQUE-H3"');
    expect(yaml).toContain('name: "ROUTE64-AI"');
    expect(yaml).toContain('ipv6: "2a11:6c7:f49:e5::2/64"');
    expect(yaml).toContain('dns: ["2602:fc59:b0:9e::64", "2001:67c:2960::64"]');

    const mediaSection = yaml.split("  - name: 日常流媒体")[1].split("  - name: AI-专线")[0];
    expect(mediaSection).toContain('"CF-MEDIA"');
    expect(mediaSection).toContain('"WARP-AWG"');
    expect(mediaSection).toContain('"WARP-MASQUE-H2"');

    const aiSection = yaml.split("  - name: AI-专线")[1].split("  - name: Discord")[0];
    expect(aiSection).toContain('"ROUTE64-AI"');
    expect(aiSection).toContain('"GCP-AI-SS"');
    expect(aiSection).not.toContain('"WARP-AWG"');

    const discordSection = yaml.split("  - name: Discord")[1].split("rule-providers:")[0];
    expect(discordSection).toContain('"WARP-AWG"');
    expect(discordSection).toContain('"ROUTE64-AI"');

    const srRes = await callWorker(`/${TEST_TOKEN}/shadowrocket`, {}, envWithUpgrade);
    expect(srRes.status).toBe(200);
    const srLines = decodeBase64Utf8(await srRes.text()).split("\n");
    expect(srLines).toHaveLength(6);
    expect(srLines[1]).toMatch(/^wg:\/\/162\.159\.192\.1:2408\?.*obfs=amneziawg.*#WARP-AWG$/);
    expect(srLines[2]).toMatch(/^masque:\/\/162\.159\.198\.2:443\?.*h2=1.*flag=CDN#WARP-MASQUE-H2$/);
    expect(srLines[3]).toMatch(/^masque:\/\/162\.159\.198\.1:443\?.*flag=CDN#WARP-MASQUE-H3$/);
    expect(srLines[3]).not.toContain("h2=1");
    expect(srLines[4]).toMatch(/^wg:\/\/84\.75\.178\.7:20229\?.*ip=2a11:6c7:f49:e5::2.*dns=2602:fc59:b0:9e::64,2001:67c:2960::64.*#ROUTE64-AI$/);

    const srCfOnlyRes = await callWorker(`/${TEST_TOKEN}/shadowrocket?nodes=cf`, {}, envWithUpgrade);
    expect(srCfOnlyRes.status).toBe(200);
    const srCfOnlyLines = decodeBase64Utf8(await srCfOnlyRes.text()).split("\n");
    expect(srCfOnlyLines).toHaveLength(4);
    expect(srCfOnlyLines[0]).toContain("#CF-MEDIA");
    expect(srCfOnlyLines[1]).toContain("#WARP-AWG");
    expect(srCfOnlyLines[2]).toContain("#WARP-MASQUE-H2");
    expect(srCfOnlyLines[3]).toContain("#WARP-MASQUE-H3");

    const healthRes = await callWorker(`/${TEST_TOKEN}/health`, {}, envWithUpgrade);
    expect(healthRes.status).toBe(200);
    const healthText = await healthRes.text();
    const healthJson = JSON.parse(healthText) as Record<string, unknown>;
    expect(healthJson.media_node_count).toBe(3);
    expect(healthJson.media_node_names).toEqual(["WARP-AWG", "WARP-MASQUE-H2", "WARP-MASQUE-H3"]);
    expect(healthJson.ai_node_names).toEqual(["ROUTE64-AI", "GCP-AI-SS"]);
    expect(healthText).not.toContain("warp-awg-secret-private-key");
    expect(healthText).not.toContain("warp-masque-secret-private-key");
    expect(healthText).not.toContain("route64-secret-private-key");
  });
});
