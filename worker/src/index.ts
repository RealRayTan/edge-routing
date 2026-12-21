import { verifyToken } from "./auth.js";
import {
  CRON_MODE_MAP,
  getCurrentDnsRecord,
  resolveTargetEntrance,
  SwitchMode,
  switchDnsRecord,
} from "./dns-switch.js";
import { fetchClashTemplate, fetchIpTxt, parseEntranceIps } from "./github.js";
import { renderClashConfig } from "./render-clash.js";
import { renderShadowrocketSubscription } from "./render-shadowrocket.js";
import { ConfigError, parseSecrets, UpstreamError } from "./types.js";

function logEvent(
  level: "info" | "error",
  payload: Record<string, string | number | boolean>,
): void {
  const line = JSON.stringify(payload);
  if (level === "error") {
    console.error(line);
  } else {
    console.log(line);
  }
}

async function handleClash(
  repo: string,
  branch: string,
  env: Env,
): Promise<Response> {
  const { nodeProfile, aiNodes, mediaNodes, dnsSwitch } = parseSecrets(env);
  const [ipTxt, clashTemplate] = await Promise.all([
    fetchIpTxt(repo, branch),
    fetchClashTemplate(repo, branch),
  ]);
  const entrances = parseEntranceIps(ipTxt);
  const yaml = renderClashConfig({
    entrances,
    entryDomain: dnsSwitch?.entry_domain,
    nodeProfile,
    aiNodes,
    mediaNodes,
    clashTemplate,
  });

  return new Response(yaml, {
    status: 200,
    headers: {
      "Content-Type": "text/yaml; charset=utf-8",
      "Content-Disposition": 'attachment; filename="edge-routing.yaml"',
      "profile-update-interval": "24",
      "Cache-Control": "no-store",
    },
  });
}

async function handleShadowrocket(
  url: URL,
  repo: string,
  branch: string,
  env: Env,
): Promise<Response> {
  const { nodeProfile, aiNodes, mediaNodes, dnsSwitch } = parseSecrets(env);
  const mode = url.searchParams.get("nodes") === "cf" ? "cf" : "all";
  const ipTxt = await fetchIpTxt(repo, branch);
  const entrances = parseEntranceIps(ipTxt);
  const body = renderShadowrocketSubscription({
    entrances,
    entryDomain: dnsSwitch?.entry_domain,
    nodeProfile,
    aiNodes,
    mediaNodes,
    mode,
  });

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function executeSwitch(
  requestedMode: SwitchMode,
  repo: string,
  branch: string,
  env: Env,
): Promise<{
  requested_mode: SwitchMode;
  effective_mode: SwitchMode;
  fell_back_to_stable: boolean;
  target_ip: string;
  previous_ip: string;
  updated: boolean;
} | null> {
  const { dnsSwitch } = parseSecrets(env);
  if (!dnsSwitch) {
    return null;
  }

  const ipTxt = await fetchIpTxt(repo, branch);
  const entrances = parseEntranceIps(ipTxt);
  const resolved = resolveTargetEntrance(entrances, requestedMode);
  const result = await switchDnsRecord(dnsSwitch, resolved.entrance.ip);

  return {
    requested_mode: requestedMode,
    effective_mode: resolved.effectiveMode,
    fell_back_to_stable: resolved.fellBackToStable,
    target_ip: result.targetIp,
    previous_ip: result.previousIp,
    updated: result.updated,
  };
}

async function handleSwitch(
  url: URL,
  repo: string,
  branch: string,
  env: Env,
): Promise<Response> {
  const rawMode = url.searchParams.get("mode");
  if (rawMode !== "fast" && rawMode !== "stable") {
    return Response.json(
      { error: "Invalid mode; expected 'fast' or 'stable'" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const outcome = await executeSwitch(rawMode, repo, branch, env);
  if (!outcome) {
    return Response.json(
      { error: "DNS switching is not configured" },
      { status: 501, headers: { "Cache-Control": "no-store" } },
    );
  }

  return Response.json(
    {
      ok: true,
      ...outcome,
    },
    {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    },
  );
}

async function handleHealth(
  repo: string,
  branch: string,
  env: Env,
): Promise<Response> {
  const { aiNodes, mediaNodes, dnsSwitch } = parseSecrets(env);
  const upstreamStart = Date.now();
  const [ipTxt, clashTemplate] = await Promise.all([
    fetchIpTxt(repo, branch),
    fetchClashTemplate(repo, branch),
  ]);
  const upstreamMs = Date.now() - upstreamStart;
  const entrances = parseEntranceIps(ipTxt);
  const primary = entrances[0];

  const rulesIdx = clashTemplate.indexOf("rules:");
  const clashRuleLines =
    rulesIdx === -1
      ? 0
      : clashTemplate
          .slice(rulesIdx)
          .split(/\r?\n/)
          .filter((line) => line.trim().startsWith("- ")).length;

  let activeDnsIp: string | undefined;
  let activeMode: "stable" | "fast" | "custom" | undefined;
  let dnsStatus: "ok" | "error" | undefined;

  if (dnsSwitch) {
    try {
      const record = await getCurrentDnsRecord(dnsSwitch);
      activeDnsIp = record.ip;
      dnsStatus = "ok";
      const fastCandidate =
        entrances.find((entry) => entry.name.toUpperCase() === "CF-FAST") ?? entrances[1];
      if (record.ip === primary.ip) {
        activeMode = "stable";
      } else if (fastCandidate && record.ip === fastCandidate.ip) {
        activeMode = "fast";
      } else {
        activeMode = "custom";
      }
    } catch {
      dnsStatus = "error";
    }
  }

  return Response.json(
    {
      ok: true,
      repo,
      branch,
      ip: primary.ip,
      port: primary.port,
      ips: entrances.map((entry) => entry.ip),
      entrance_count: entrances.length,
      media_node_count: mediaNodes.length,
      media_node_names: mediaNodes.map((node) => node.name),
      ai_node_count: aiNodes.length,
      ai_node_names: aiNodes.map((ai) => ai.name),
      clash_rule_lines: clashRuleLines,
      dns_switch_enabled: Boolean(dnsSwitch),
      ...(dnsStatus ? { dns_status: dnsStatus } : {}),
      ...(activeDnsIp ? { active_dns_ip: activeDnsIp } : {}),
      ...(activeMode ? { active_mode: activeMode } : {}),
      upstream_ms: upstreamMs,
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const startMs = Date.now();
    let action = "unknown";
    try {
      const url = new URL(request.url);
      const segments = url.pathname.split("/").filter((seg) => seg.length > 0);

      if (segments.length !== 2) {
        logEvent("info", {
          event: "unauthorized",
          endpoint: "invalid_path",
          status: 404,
          duration_ms: Date.now() - startMs,
        });
        return new Response("Not Found", { status: 404 });
      }

      const [providedToken, rawAction] = segments;
      const expectedToken = env.SUB_TOKEN ?? "";
      if (!expectedToken || !(await verifyToken(providedToken, expectedToken))) {
        logEvent("info", {
          event: "unauthorized",
          endpoint: "auth_failed",
          status: 404,
          duration_ms: Date.now() - startMs,
        });
        return new Response("Not Found", { status: 404 });
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        logEvent("info", {
          event: "method_not_allowed",
          endpoint: "method_rejected",
          status: 405,
          duration_ms: Date.now() - startMs,
        });
        return new Response("Method Not Allowed", {
          status: 405,
          headers: { Allow: "GET, HEAD" },
        });
      }

      const repo = env.GITHUB_REPO || "RealRayTan/edge-routing";
      const branch = env.GITHUB_BRANCH || "main";
      action = rawAction;
      if (action === "sub") {
        const ua = request.headers.get("User-Agent") ?? "";
        action = /shadowrocket/i.test(ua) ? "shadowrocket" : "clash";
      }

      let response: Response;
      switch (action) {
        case "clash":
          response = await handleClash(repo, branch, env);
          break;
        case "shadowrocket":
          response = await handleShadowrocket(url, repo, branch, env);
          break;
        case "health":
          response = await handleHealth(repo, branch, env);
          break;
        case "switch":
          response = await handleSwitch(url, repo, branch, env);
          break;
        case "singbox":
          response = Response.json(
            { error: "sing-box endpoint reserved for future use" },
            { status: 501, headers: { "Cache-Control": "no-store" } },
          );
          break;
        default:
          logEvent("info", {
            event: "not_found",
            endpoint: "unknown_action",
            status: 404,
            duration_ms: Date.now() - startMs,
          });
          return new Response("Not Found", { status: 404 });
      }

      logEvent("info", {
        event: "request_ok",
        endpoint: action,
        status: response.status,
        duration_ms: Date.now() - startMs,
      });
      if (request.method === "HEAD") {
        return new Response(null, { status: response.status, headers: response.headers });
      }
      return response;
    } catch (error) {
      if (error instanceof UpstreamError) {
        logEvent("error", {
          event: "upstream_error",
          endpoint: action,
          status: 502,
          error: error.message,
          duration_ms: Date.now() - startMs,
        });
        return Response.json(
          { error: error.message },
          { status: 502, headers: { "Cache-Control": "no-store" } },
        );
      }

      if (error instanceof ConfigError) {
        logEvent("error", {
          event: "config_error",
          endpoint: action,
          status: 500,
          error: error.message,
          duration_ms: Date.now() - startMs,
        });
        return Response.json(
          { error: error.message },
          { status: 500, headers: { "Cache-Control": "no-store" } },
        );
      }

      const message = error instanceof Error ? error.message : "Unknown error";
      logEvent("error", {
        event: "internal_error",
        endpoint: action,
        status: 500,
        error: message,
        duration_ms: Date.now() - startMs,
      });
      return Response.json(
        { error: "Internal server error" },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      );
    }
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    const startMs = Date.now();
    const targetMode = CRON_MODE_MAP[controller.cron];
    if (!targetMode) {
      logEvent("info", {
        event: "cron_skipped",
        reason: "unknown_cron",
        cron: controller.cron,
        duration_ms: Date.now() - startMs,
      });
      return;
    }

    try {
      const repo = env.GITHUB_REPO || "RealRayTan/edge-routing";
      const branch = env.GITHUB_BRANCH || "main";
      const outcome = await executeSwitch(targetMode, repo, branch, env);
      if (!outcome) {
        logEvent("info", {
          event: "cron_skipped",
          reason: "dns_switch_not_configured",
          cron: controller.cron,
          duration_ms: Date.now() - startMs,
        });
        return;
      }

      logEvent("info", {
        event: "cron_switch_ok",
        cron: controller.cron,
        requested_mode: outcome.requested_mode,
        effective_mode: outcome.effective_mode,
        fell_back_to_stable: outcome.fell_back_to_stable,
        target_ip: outcome.target_ip,
        updated: outcome.updated,
        duration_ms: Date.now() - startMs,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      logEvent("error", {
        event: "cron_switch_error",
        cron: controller.cron,
        error: message,
        duration_ms: Date.now() - startMs,
      });
    }
  },
} satisfies ExportedHandler<Env>;
