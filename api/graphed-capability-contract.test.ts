import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectorCapabilities } from "@contracts/catalog";
import { findRuntimeTemplate, firstPartyPlugins, PUBLIC_API_VERSION } from "@contracts/runtime-catalog";
import { ga4IncrementalStart, normalizeGa4Row, normalizeShopifyOrder, shopifyNextPage } from "./connectivity-engine";
import { assessTranscript, measureBrandVisibility, sanitizedBusinessValue } from "./intelligence-engine";
import { safeConfiguration } from "./platform-router";
import { validSlackSignature } from "./routes/collaboration";
import { MarketingEngineClient, publicApiVersion } from "../sdk/index.mjs";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("managed connector contracts", () => {
  it("publishes implementation truth rather than catalog-only connector claims", () => {
    expect(connectorCapabilities.filter(item => item.syncImplementation === "managed_incremental").map(item => item.provider)).toEqual(["ga4", "stripe", "shopify", "hubspot"]);
    for (const capability of connectorCapabilities) {
      expect(capability.providerAcceptance).toBe("not_verified_by_this_release");
      if (capability.syncImplementation === "managed_incremental") expect(capability.normalizedEntities.length).toBeGreaterThan(0);
      if (capability.syncImplementation === "not_implemented") expect(capability.normalizedEntities).toEqual([]);
    }
  });

  it("normalizes GA4 rows deterministically and quarantines schema drift or impossible dates", () => {
    const row = {
      dimensionValues: [{ value: "20261130" }, { value: "google / organic" }],
      metricValues: [{ value: "12" }, { value: "9" }, { value: "2.5" }],
    };
    const normalized = normalizeGa4Row("ga4_channel_daily", row);
    expect(normalized?.payload).toEqual({ date: "2026-11-30", sourceMedium: "google / organic", sessions: 12, totalUsers: 9, conversions: 2.5 });
    expect(normalized?.externalId).toBe(normalizeGa4Row("ga4_channel_daily", row)?.externalId);
    expect(normalizeGa4Row("ga4_channel_daily", { ...row, dimensionValues: [{ value: "20260230" }, { value: "google" }] })).toBeNull();
    expect(normalizeGa4Row("ga4_channel_daily", { ...row, metricValues: [{ value: "not-a-number" }, { value: "9" }, { value: "2" }] })).toBeNull();
    expect(normalizeGa4Row("ga4_channel_daily", null)).toBeNull();
  });

  it("overlaps GA4 incremental reads by two days and bounds the initial lookback", () => {
    expect(ga4IncrementalStart({ ga4Through: "2026-11-30" })).toBe("2026-11-28");
    expect(ga4IncrementalStart({}, new Date("2026-12-01T12:00:00Z"))).toBe("2026-11-01");
  });

  it("normalizes Shopify orders and refunds without customer contact details", () => {
    const rows = normalizeShopifyOrder({
      id: 9001,
      created_at: "2026-11-30T10:00:00Z",
      updated_at: "2026-11-30T11:00:00Z",
      currency: "ngn",
      financial_status: "paid",
      total_price: "12500.00",
      customer: { id: 77, email: "private@example.test", phone: "+2348000000000" },
      refunds: [{ id: 3001, created_at: "2026-12-01T09:00:00Z", note: "Returned" }],
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.payload).toMatchObject({ customerId: "77", currency: "NGN", total: "12500.00" });
    expect(rows[1]?.payload).toEqual({ orderId: "9001", currency: "NGN", note: "Returned" });
    expect(JSON.stringify(rows)).not.toContain("private@example.test");
    expect(JSON.stringify(rows)).not.toContain("+2348000000000");
    expect(normalizeShopifyOrder({ id: 1, created_at: "invalid", currency: "NGN" })).toEqual([]);
    expect(normalizeShopifyOrder({ id: 1, created_at: "2026-12-01T00:00:00Z", currency: "INVALID" })).toEqual([]);
  });

  it("accepts only same-shop HTTPS cursor pagination", () => {
    const valid = "https://store.myshopify.com/admin/api/2026-10/orders.json?page_info=cursor-2&limit=250";
    expect(shopifyNextPage(`<${valid}>; rel="next"`, "store.myshopify.com", 200)).toBe(valid);
    expect(shopifyNextPage("", "store.myshopify.com", 200)).toBeNull();
    for (const candidate of [
      "http://store.myshopify.com/admin/api/orders.json?page_info=cursor",
      "https://attacker.example/orders.json?page_info=cursor",
      "https://store.myshopify.com:444/admin/api/orders.json?page_info=cursor",
      "https://store.myshopify.com/admin/api/orders.json?offset=250",
      "not-a-url",
    ]) {
      expect(() => shopifyNextPage(`<${candidate}>; rel="next"`, "store.myshopify.com", 200)).toThrow();
    }
  });
});

describe("intelligence and runtime safety contracts", () => {
  it("passes close transcripts and flags low coverage, short input and length mismatch", () => {
    const script = "Our warehouse shows marketing cost and attributed revenue for every business owner.";
    expect(assessTranscript(script, script).status).toBe("passed");
    const short = assessTranscript(script, "warehouse");
    expect(short.status).toBe("review_required");
    expect(short.flags).toContain("transcript_too_short");
    const mismatch = assessTranscript(script, `${script} ${script} ${script}`);
    expect(mismatch.flags).toContain("transcript_length_mismatch");
    const missing = assessTranscript(script, "Completely different words were spoken throughout this recording today.");
    expect(missing.flags).toContain("script_coverage_below_90_percent");
    expect(missing.method).toContain("not a claim of audiovisual quality");
  });

  it("detects exact brand-domain citations without accepting lookalike hosts", () => {
    const metrics = measureBrandVisibility("Example", "Example is listed at https://example.com/report and https://docs.example.com/setup.", "example.com");
    expect(metrics).toMatchObject({ mentioned: true, ownDomainCited: true, detectedCitationCount: 2 });
    expect(measureBrandVisibility("Example", "See https://example.com.attacker.test/report", "example.com").ownDomainCited).toBe(false);
    expect(measureBrandVisibility("Other", "No matching brand", "example.com")).toMatchObject({ mentioned: false, ownDomainCited: false });
  });

  it("recursively removes personal-contact and credential-shaped values", () => {
    const sanitized = sanitizedBusinessValue({
      organization: { name: "Example", email: "business@example.test" },
      personalEmail: "private@example.test",
      nested: [{ accessToken: "do-not-store", phone: "+2348000000000", value: "kept" }],
      count: 2,
    });
    expect(sanitized).toEqual({ organization: { name: "Example", email: "business@example.test" }, nested: [{ value: "kept" }], count: 2 });
  });

  it("rejects nested credential-shaped runtime configuration and arbitrary templates", () => {
    expect(safeConfiguration.safeParse({ region: "eu", nested: { replicas: 2 } }).success).toBe(true);
    expect(safeConfiguration.safeParse({ nested: { apiKey: "not-allowed" } }).success).toBe(false);
    expect(safeConfiguration.safeParse({ value: "x".repeat(100_001) }).success).toBe(false);
    expect(findRuntimeTemplate("arbitrary-container")).toBeUndefined();
    expect(findRuntimeTemplate("connector-sync")?.policy).toMatchObject({ arbitraryCode: false, automaticRetries: 0, network: "provider_allowlist" });
    expect(findRuntimeTemplate("creative-transcript-qa")?.policy.network).toBe("none");
    expect(firstPartyPlugins.every(plugin => plugin.scopes.every(scope => scope === "analytics:read"))).toBe(true);
  });

  it("verifies Slack HMAC signatures and rejects stale or altered requests", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    const timestamp = String(Math.floor(Date.now() / 1000));
    const body = "team_id=TWORKSPACE&user_id=UUSER&text=performance";
    const signature = `v0=${createHmac("sha256", "signing-secret").update(`v0:${timestamp}:${body}`).digest("hex")}`;
    expect(validSlackSignature(body, timestamp, signature, "signing-secret")).toBe(true);
    expect(validSlackSignature(`${body}x`, timestamp, signature, "signing-secret")).toBe(false);
    expect(validSlackSignature(body, String(Number(timestamp) - 301), signature, "signing-secret")).toBe(false);
    expect(validSlackSignature(body, timestamp, "v0=short", "signing-secret")).toBe(false);
  });
});

describe("stable SDK and CLI contracts", () => {
  it("constructs bounded read-only SDK requests without placing tokens in URLs", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ apiVersion: PUBLIC_API_VERSION, data: [] }), { status: 200, headers: { "content-type": "application/json" } }));
    const client = new MarketingEngineClient({ baseUrl: "https://engine.example/", token: "sdk-secret", fetch: fetchMock });
    await client.observations(7, { kind: "ai_visibility", start: "2026-11-01", end: "2026-11-30", limit: 2, timeoutMs: 1000 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://engine.example/api/v1/workspaces/7/observations?kind=ai_visibility&start=2026-11-01&end=2026-11-30&limit=2");
    expect(url).not.toContain("sdk-secret");
    expect(init.headers).toEqual({ authorization: "Bearer sdk-secret", accept: "application/json" });
    expect(init.redirect).toBe("error");
    expect(publicApiVersion).toBe(PUBLIC_API_VERSION);
    await expect(client.read(0, "memory")).rejects.toThrow("positive integer");
    await expect(client.read(7, "arbitrary_sql" as never)).rejects.toThrow("Unsupported v1 section");
  });

  it("executes the CLI against a real local HTTP boundary without printing its token", async () => {
    const requests: Array<{ url: string; authorization?: string }> = [];
    const server = createServer((request, response) => {
      requests.push({ url: request.url ?? "", authorization: request.headers.authorization });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ apiVersion: PUBLIC_API_VERSION, data: [{ id: 1 }] }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("CLI test server did not bind a port");
    const token = "cli-integration-secret";
    try {
      const child = spawn(process.execPath, ["bin/marketing-engine.mjs", "observations", "--workspace", "7", "--kind", "ai_visibility", "--limit", "2"], {
        cwd: process.cwd(),
        env: { ...process.env, MARKETING_ENGINE_URL: `http://127.0.0.1:${address.port}`, MARKETING_ENGINE_TOKEN: token },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
      child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
      const [code] = await once(child, "close") as [number];
      expect(code, stderr).toBe(0);
      expect(JSON.parse(stdout)).toEqual({ apiVersion: PUBLIC_API_VERSION, data: [{ id: 1 }] });
      expect(stdout).not.toContain(token);
      expect(stderr).not.toContain(token);
      expect(requests).toEqual([{ url: "/api/v1/workspaces/7/observations?kind=ai_visibility&limit=2", authorization: `Bearer ${token}` }]);
    } finally {
      server.close();
      await once(server, "close");
    }
  });
});
