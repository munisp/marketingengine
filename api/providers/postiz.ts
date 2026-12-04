import { TRPCError } from "@trpc/server";
import type { Connection } from "@db/pg-schema";
import { normalizePostizBaseUrl, normalizePostizSettings } from "@contracts/postiz";
import type { TenantSecret } from "../credential-vault";
import { requestProviderJson, requestProviderUpload } from "./http";

export type PostizIntegration = {
  id: string;
  name: string;
  identifier: string;
  profile: string | null;
  disabled: boolean;
  customer: { id: string; name: string } | null;
};

export type PostizSettingsDiscovery = {
  settings: Record<string, unknown>;
  rules: Record<string, unknown>;
  maxLength: number | null;
};

export type PostizMedia = { id: string; path: string };
export type PostizProviderPost = {
  id: string;
  content: string;
  publishDate: string | null;
  releaseURL: string | null;
  state: string;
  error: string | null;
  integrationId: string | null;
};
export type PostizAnalyticsPoint = { date: string; value: number };
export type PostizAnalyticsSeries = {
  label: string;
  aggregation: "sum" | "average" | "latest";
  ratio: boolean;
  notDaily: boolean;
  points: PostizAnalyticsPoint[];
};

type PostizContext = { baseUrl: string; headers: Record<string, string> };

function context(connection: Connection, secret: TenantSecret): PostizContext {
  if (connection.provider !== "postiz") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The selected connection is not a Postiz account" });
  }
  const token = secret.apiKey ?? secret.accessToken;
  if (!token) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The Postiz credential has no API key or OAuth token. No provider request was made." });
  }
  const configured = typeof connection.config?.baseUrl === "string"
    ? connection.config.baseUrl
    : "https://api.postiz.com/public/v1";
  let baseUrl: string;
  try {
    baseUrl = normalizePostizBaseUrl(configured);
  } catch (error) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: error instanceof Error ? error.message : "Invalid Postiz base URL" });
  }
  return { baseUrl, headers: { authorization: token } };
}

function endpoint(baseUrl: string, path: string): string {
  return `${baseUrl}/${path.replace(/^\//, "")}`;
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function text(value: unknown, maximum = 255): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, maximum) : null;
}

export async function listPostizIntegrations(input: {
  connection: Connection;
  secret: TenantSecret;
  onExternalCall?: () => void;
}): Promise<PostizIntegration[]> {
  const { baseUrl, headers } = context(input.connection, input.secret);
  const response = await requestProviderJson<unknown>({
    provider: "postiz",
    url: endpoint(baseUrl, "integrations"),
    headers,
    maxBytes: 2_000_000,
    onExternalCall: input.onExternalCall,
  });
  if (!Array.isArray(response)) throw new TRPCError({ code: "BAD_GATEWAY", message: "Postiz returned an invalid integration list" });
  return response.slice(0, 100).flatMap(item => {
    const record = object(item);
    const id = text(record.id);
    const identifier = text(record.identifier, 80);
    if (!id || !identifier) return [];
    const customer = object(record.customer);
    return [{
      id,
      name: text(record.name, 240) ?? identifier,
      identifier,
      profile: text(record.profile, 240),
      disabled: record.disabled === true,
      customer: text(customer.id) ? { id: text(customer.id)!, name: text(customer.name, 240) ?? "Postiz group" } : null,
    }];
  });
}

export async function readPostizSettings(input: {
  connection: Connection;
  secret: TenantSecret;
  integrationId: string;
  onExternalCall?: () => void;
}): Promise<PostizSettingsDiscovery> {
  const { baseUrl, headers } = context(input.connection, input.secret);
  const response = await requestProviderJson<unknown>({
    provider: "postiz",
    url: endpoint(baseUrl, `integration-settings/${encodeURIComponent(input.integrationId)}`),
    headers,
    maxBytes: 500_000,
    onExternalCall: input.onExternalCall,
  });
  const output = object(object(response).output);
  const rawRules = output.rules;
  const rules = Array.isArray(rawRules)
    ? { items: rawRules, tools: Array.isArray(output.tools) ? output.tools : [] }
    : { ...object(rawRules), tools: Array.isArray(output.tools) ? output.tools : [] };
  const maximum = typeof output.maxLength === "number" && Number.isInteger(output.maxLength) && output.maxLength > 0
    ? Math.min(output.maxLength, 100_000)
    : null;
  return { settings: normalizePostizSettings(object(output.settings)), rules, maxLength: maximum };
}

export async function uploadPostizMedia(input: {
  connection: Connection;
  secret: TenantSecret;
  bytes: Uint8Array;
  fileName: string;
  contentType: string;
  onExternalCall?: () => void;
}): Promise<PostizMedia> {
  const { baseUrl, headers } = context(input.connection, input.secret);
  const response = await requestProviderUpload<unknown>({
    provider: "postiz",
    url: endpoint(baseUrl, "upload"),
    headers,
    bytes: input.bytes,
    fileName: input.fileName,
    contentType: input.contentType,
    onExternalCall: input.onExternalCall,
  });
  const record = object(response);
  const id = text(record.id);
  const path = text(record.path, 2048);
  if (!id || !path) throw new TRPCError({ code: "BAD_GATEWAY", message: "Postiz upload did not return a usable media identity" });
  return { id, path };
}

export async function schedulePostizPost(input: {
  connection: Connection;
  secret: TenantSecret;
  integrationId: string;
  identifier: string;
  body: string;
  scheduledFor: Date;
  settings: Record<string, unknown>;
  media: PostizMedia[];
  onExternalCall?: () => void;
}): Promise<{ externalPostId: string; responseState: string | null; evidence: Record<string, unknown> }> {
  const { baseUrl, headers } = context(input.connection, input.secret);
  const response = await requestProviderJson<unknown>({
    provider: "postiz",
    url: endpoint(baseUrl, "posts"),
    method: "POST",
    headers,
    body: {
      type: "schedule",
      date: input.scheduledFor.toISOString(),
      shortLink: false,
      tags: [],
      posts: [{
        integration: { id: input.integrationId },
        value: [{ content: input.body, image: input.media }],
        settings: { ...normalizePostizSettings(input.settings), __type: input.identifier },
      }],
    },
    maxBytes: 500_000,
    onExternalCall: input.onExternalCall,
  });
  const candidates = Array.isArray(response) ? response : [response];
  const records = candidates.map(object);
  const selected = records.find(record => {
    const integration = typeof record.integration === "string" ? record.integration : text(object(record.integration).id);
    return (text(record.postId) ?? text(record.id)) && (!integration || integration === input.integrationId);
  });
  const externalPostId = text(selected?.postId) ?? text(selected?.id);
  const responseState = text(selected?.state, 80);
  if (!externalPostId) throw new TRPCError({ code: "BAD_GATEWAY", message: "Postiz accepted the request but returned no post ID; reconciliation is required before any new submission" });
  return {
    externalPostId,
    responseState,
    evidence: {
      provider: "postiz",
      operation: "schedule",
      integrationId: input.integrationId,
      identifier: input.identifier,
      scheduledFor: input.scheduledFor.toISOString(),
      shortLink: false,
      mediaCount: input.media.length,
      responseState,
      externalCallMade: true,
      automaticRetry: false,
    },
  };
}

export async function listPostizPosts(input: {
  connection: Connection;
  secret: TenantSecret;
  startDate: string;
  endDate: string;
  onExternalCall?: () => void;
}): Promise<PostizProviderPost[]> {
  const { baseUrl, headers } = context(input.connection, input.secret);
  const url = new URL(endpoint(baseUrl, "posts"));
  url.searchParams.set("startDate", input.startDate);
  url.searchParams.set("endDate", input.endDate);
  const response = await requestProviderJson<unknown>({
    provider: "postiz",
    url: url.toString(),
    headers,
    maxBytes: 5_000_000,
    onExternalCall: input.onExternalCall,
  });
  const root = object(response);
  const records = Array.isArray(response) ? response : Array.isArray(root.posts) ? root.posts : [];
  return records.slice(0, 1000).flatMap(item => {
    const record = object(item);
    const id = text(record.id);
    if (!id) return [];
    const integration = typeof record.integration === "string"
      ? record.integration
      : text(object(record.integration).id);
    return [{
      id,
      content: typeof record.content === "string" ? record.content.slice(0, 100_000) : "",
      publishDate: text(record.publishDate, 80),
      releaseURL: text(record.releaseURL, 2048),
      state: text(record.state, 80) ?? "UNKNOWN",
      error: text(record.error, 1000),
      integrationId: integration,
    }];
  });
}

export async function readPostizAnalytics(input: {
  connection: Connection;
  secret: TenantSecret;
  scope: "channel" | "post";
  externalId: string;
  days: 7 | 30 | 90;
  onExternalCall?: () => void;
}): Promise<PostizAnalyticsSeries[]> {
  const { baseUrl, headers } = context(input.connection, input.secret);
  const path = input.scope === "channel"
    ? `analytics/${encodeURIComponent(input.externalId)}`
    : `analytics/post/${encodeURIComponent(input.externalId)}`;
  const url = new URL(endpoint(baseUrl, path));
  url.searchParams.set("date", String(input.days));
  const response = await requestProviderJson<unknown>({
    provider: "postiz",
    url: url.toString(),
    headers,
    maxBytes: 2_000_000,
    onExternalCall: input.onExternalCall,
  });
  if (!Array.isArray(response)) throw new TRPCError({ code: "BAD_GATEWAY", message: "Postiz returned an invalid analytics response" });
  return response.slice(0, 100).flatMap(item => {
    const record = object(item);
    const label = text(record.label, 240);
    if (!label || !Array.isArray(record.data)) return [];
    const aggregation = record.aggregation === "average" || record.aggregation === "latest" ? record.aggregation : "sum";
    const points = record.data.slice(0, 1000).flatMap(point => {
      const row = object(point);
      const date = text(row.date, 10);
      const value = typeof row.total === "number" ? row.total : Number(row.total);
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(value)) return [];
      return [{ date, value }];
    });
    return [{ label, aggregation, ratio: record.ratio === true, notDaily: record.notDaily === true, points }];
  });
}

// Platforms a client can connect from Marketing Engine with a normal sign-in page. Postiz hands back the
// platform's own authorize URL for the workspace's Postiz organization; the platform returns the client to
// Postiz's public /integrations/social/<id> page, which finishes the connection without a Postiz login.
// Telegram (bot code) and Bluesky/other app-password channels need Postiz's signed-in screens, so they are
// not offered here.
export const POSTIZ_CONNECT_CATALOGUE = [
  { id: "linkedin", label: "LinkedIn profile" },
  { id: "linkedin-page", label: "LinkedIn company page" },
  { id: "facebook", label: "Facebook Page" },
  { id: "instagram", label: "Instagram (via Facebook)" },
  { id: "instagram-standalone", label: "Instagram" },
  { id: "threads", label: "Threads" },
  { id: "youtube", label: "YouTube" },
  { id: "tiktok", label: "TikTok" },
  { id: "pinterest", label: "Pinterest" },
  { id: "reddit", label: "Reddit" },
  { id: "discord", label: "Discord" },
  { id: "mastodon", label: "Mastodon" },
  { id: "x", label: "X (Twitter)" },
] as const;

export type PostizConnectProvider = (typeof POSTIZ_CONNECT_CATALOGUE)[number]["id"];
export const postizConnectIds = POSTIZ_CONNECT_CATALOGUE.map(item => item.id) as [PostizConnectProvider, ...PostizConnectProvider[]];

// Only platforms whose app keys are configured on the Postiz instance work, so the deployment lists them in
// POSTIZ_CONNECT_PROVIDERS (comma-separated ids). Unset means none are offered.
export function enabledPostizConnectProviders(raw = process.env.POSTIZ_CONNECT_PROVIDERS ?? "") {
  const wanted = new Set(raw.split(",").map(item => item.trim()).filter(Boolean));
  return POSTIZ_CONNECT_CATALOGUE.filter(item => wanted.has(item.id));
}

export async function createPostizConnectLink(input: {
  connection: Connection;
  secret: TenantSecret;
  provider: PostizConnectProvider;
  onExternalCall?: () => void;
}): Promise<string> {
  const { baseUrl, headers } = context(input.connection, input.secret);
  const response = await requestProviderJson<unknown>({
    provider: "postiz",
    url: endpoint(baseUrl, `social/${encodeURIComponent(input.provider)}`),
    headers,
    maxBytes: 100_000,
    onExternalCall: input.onExternalCall,
  });
  const raw = text(object(response).url, 4096);
  let url: URL | null = null;
  try { url = raw ? new URL(raw) : null; } catch { url = null; }
  if (!url || url.protocol !== "https:" || url.username || url.password) {
    throw new TRPCError({ code: "BAD_GATEWAY", message: "Postiz did not return a usable sign-in link for this platform. Check that its app keys are configured on the Postiz server." });
  }
  return url.toString();
}
