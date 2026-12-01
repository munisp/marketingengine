const SECTIONS = new Set(["capabilities", "connections", "syncs", "observations", "memory", "analytics"]);

/** Typed, read-only client for the stable Marketing Engine v1 API. */
export class MarketingEngineClient {
  #baseUrl;
  #token;
  #fetch;

  constructor({ baseUrl, token, fetch: fetchImplementation = globalThis.fetch }) {
    if (!baseUrl || !token || typeof fetchImplementation !== "function") throw new TypeError("baseUrl, token and fetch are required");
    this.#baseUrl = baseUrl.replace(/\/+$/, "");
    this.#token = token;
    this.#fetch = fetchImplementation;
  }

  async read(workspaceId, section, options = {}) {
    if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) throw new TypeError("workspaceId must be a positive integer");
    if (!SECTIONS.has(section)) throw new TypeError(`Unsupported v1 section: ${section}`);
    const query = new URLSearchParams();
    for (const key of ["kind", "start", "end"]) if (options[key]) query.set(key, options[key]);
    if (options.limit !== undefined) query.set("limit", String(options.limit));
    const response = await this.#fetch(`${this.#baseUrl}/api/v1/workspaces/${workspaceId}/${section}?${query}`, {
      headers: { authorization: `Bearer ${this.#token}`, accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
      redirect: "error",
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? `Marketing Engine returned HTTP ${response.status}`);
    return body;
  }

  capabilities(workspaceId, options) { return this.read(workspaceId, "capabilities", options); }
  connections(workspaceId, options) { return this.read(workspaceId, "connections", options); }
  syncs(workspaceId, options) { return this.read(workspaceId, "syncs", options); }
  observations(workspaceId, options) { return this.read(workspaceId, "observations", options); }
  memory(workspaceId, options) { return this.read(workspaceId, "memory", options); }
  analytics(workspaceId, options) { return this.read(workspaceId, "analytics", options); }
}

export const publicApiVersion = "2026-12-01";
