import { TRPCError } from "@trpc/server";
import type { Connection } from "@db/pg-schema";
import type { TenantSecret } from "../credential-vault";
import { requestProviderForm, requestProviderJson } from "./http";

function pageCredential(connection: Connection, secret: TenantSecret) {
  if (connection.provider !== "meta_page" || connection.status !== "connected" || connection.access !== "write") {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Choose a tested Facebook Page connection with approval-gated write access. No social provider request was made.",
    });
  }
  const pageId = connection.externalAccountId?.trim() ?? "";
  if (!/^\d{3,30}$/.test(pageId)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "A numeric Facebook Page ID is required. No external request was made.",
    });
  }
  if (!secret.accessToken) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "An encrypted Page access token is required. No external request was made.",
    });
  }
  return { pageId, accessToken: secret.accessToken };
}

function version() {
  return process.env.META_API_VERSION?.trim() || "v25.0";
}

function publicLink(value: string | null | undefined) {
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Social links must be public HTTPS URLs without embedded credentials.",
    });
  }
  return url.toString();
}

export async function publishMetaPagePost(input: {
  connection: Connection;
  secret: TenantSecret;
  body: string;
  linkUrl?: string | null;
  onExternalCall: () => void;
}) {
  const { pageId, accessToken } = pageCredential(input.connection, input.secret);
  const message = input.body.trim();
  if (message.length < 2 || message.length > 10_000) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Page post text must contain 2–10,000 characters." });
  }
  const link = publicLink(input.linkUrl);
  const created = await requestProviderForm<{ id?: string }>({
    provider: "meta_page",
    method: "POST",
    url: `https://graph.facebook.com/${version()}/${pageId}/feed`,
    headers: { authorization: `Bearer ${accessToken}` },
    form: { message, ...(link ? { link } : {}) },
    onExternalCall: input.onExternalCall,
  });
  if (typeof created?.id !== "string" || !/^[\w:.-]{3,255}$/.test(created.id)) {
    throw new TRPCError({
      code: "BAD_GATEWAY",
      message: "Meta returned no valid Page post ID; provider acceptance was not recorded.",
    });
  }
  return {
    externalPostId: created.id,
    acceptance: {
      provider: "meta_page",
      id: created.id,
      acceptedAt: new Date().toISOString(),
      responseType: "create_response",
      liveAudienceOutcomeVerified: false,
    },
  };
}

export async function verifyMetaPagePost(input: {
  connection: Connection;
  secret: TenantSecret;
  externalPostId: string;
  expectedBody: string;
  onExternalCall?: () => void;
}) {
  const { accessToken } = pageCredential(input.connection, input.secret);
  if (!/^[\w:.-]{3,255}$/.test(input.externalPostId)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "The external Page post ID is invalid." });
  }
  const fields = "id,message,created_time,permalink_url";
  const result = await requestProviderJson<{
    id?: string;
    message?: string;
    created_time?: string;
    permalink_url?: string;
  }>({
    provider: "meta_page",
    url: `https://graph.facebook.com/${version()}/${encodeURIComponent(input.externalPostId)}?fields=${encodeURIComponent(fields)}`,
    headers: { authorization: `Bearer ${accessToken}` },
    onExternalCall: input.onExternalCall,
  });
  if (result?.id !== input.externalPostId) {
    throw new TRPCError({ code: "BAD_GATEWAY", message: "Meta read-back returned a different post identity." });
  }
  if (result.message !== undefined && typeof result.message !== "string") {
    throw new TRPCError({ code: "BAD_GATEWAY", message: "Meta read-back returned malformed post text." });
  }
  if (result.created_time !== undefined) providerTimestamp(result.created_time);
  if (result.permalink_url !== undefined && (typeof result.permalink_url !== "string" || result.permalink_url.length > 2048)) {
    throw new TRPCError({ code: "BAD_GATEWAY", message: "Meta read-back returned a malformed permalink." });
  }
  return {
    provider: "meta_page",
    id: result.id,
    observedAt: new Date().toISOString(),
    textMatches: result.message === input.expectedBody,
    createdTime: result.created_time ?? null,
    permalinkUrl: result.permalink_url ?? null,
    engagementOrRevenueVerified: false,
  };
}

type MetaComment = {
  id?: unknown;
  message?: unknown;
  created_time?: unknown;
  from?: { id?: unknown; name?: unknown };
};

function providerTimestamp(value: unknown): string {
  if (typeof value !== "string" || value.length > 80 || !/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    throw new TRPCError({ code: "BAD_GATEWAY", message: "Meta returned an invalid provider timestamp; no comment rows were persisted." });
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new TRPCError({ code: "BAD_GATEWAY", message: "Meta returned an invalid provider timestamp; no comment rows were persisted." });
  }
  return parsed.toISOString();
}

function normalizedComments(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new TRPCError({ code: "BAD_GATEWAY", message: "Meta returned a malformed comment collection; no comment rows were persisted." });
  }
  return value.slice(0, 100).flatMap(raw => {
    if (!raw || typeof raw !== "object") return [];
    const comment = raw as MetaComment;
    if (comment.id === undefined && comment.message === undefined) return [];
    if (typeof comment.id !== "string" || !/^[\w:.-]{3,255}$/.test(comment.id) || typeof comment.message !== "string") {
      throw new TRPCError({ code: "BAD_GATEWAY", message: "Meta returned a malformed comment identity or body; no comment rows were persisted." });
    }
    const message = comment.message.trim();
    if (!message || message.length > 20_000) {
      throw new TRPCError({ code: "BAD_GATEWAY", message: "Meta returned an empty or oversized comment; no comment rows were persisted." });
    }
    if (comment.from !== undefined && (!comment.from || typeof comment.from !== "object" || (comment.from.name !== undefined && typeof comment.from.name !== "string"))) {
      throw new TRPCError({ code: "BAD_GATEWAY", message: "Meta returned malformed comment author metadata; no comment rows were persisted." });
    }
    return [{
      id: comment.id,
      message,
      created_time: comment.created_time === undefined ? undefined : providerTimestamp(comment.created_time),
      from: { name: typeof comment.from?.name === "string" ? comment.from.name.trim().slice(0, 240) : undefined },
    }];
  });
}

export async function readMetaPageComments(input: {
  connection: Connection;
  secret: TenantSecret;
  externalPostId: string;
  onExternalCall?: () => void;
}) {
  const { accessToken } = pageCredential(input.connection, input.secret);
  if (!/^[\w:.-]{3,255}$/.test(input.externalPostId)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "The external Page post ID is invalid." });
  }
  const query = new URLSearchParams({
    fields: "id,from{id,name},message,created_time",
    filter: "stream",
    order: "reverse_chronological",
    limit: "100",
  });
  const result = await requestProviderJson<{ data?: MetaComment[]; paging?: { next?: string } }>({
    provider: "meta_page",
    url: `https://graph.facebook.com/${version()}/${encodeURIComponent(input.externalPostId)}/comments?${query}`,
    headers: { authorization: `Bearer ${accessToken}` },
    maxBytes: 2_000_000,
    onExternalCall: input.onExternalCall,
  });
  return {
    comments: normalizedComments(result?.data),
    truncated: typeof result?.paging?.next === "string" && result.paging.next.length > 0,
  };
}
