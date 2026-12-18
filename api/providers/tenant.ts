import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  connections,
  tenantCredentials,
  type Connection,
  type TenantCredential,
} from "@db/pg-schema";
import { openSecret, type TenantSecret } from "../credential-vault";
import { getDb } from "../queries/connection";
import { providerEnv, requestProviderForm, requestProviderJson } from "./http";
import { listPostizIntegrations } from "./postiz";
import { stripeApiBase } from "./stripe-endpoint";

export const directCredentialProviders = [
  "stripe",
  "resend",
  "whatsapp",
  "shopify",
  "ga4",
  "hubspot",
  "klaviyo",
  "meta_page",
  "postiz",
] as const;
export const oauthProviders = ["google_ads", "meta"] as const;
export type DirectCredentialProvider =
  (typeof directCredentialProviders)[number];
export type OauthProvider = (typeof oauthProviders)[number];

export async function requireConnection(
  workspaceId: number,
  connectionId: number
): Promise<Connection> {
  const connection = await getDb().query.connections.findFirst({
    where: and(
      eq(connections.workspaceId, workspaceId),
      eq(connections.id, connectionId)
    ),
  });
  if (!connection)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Connection not found in this workspace",
    });
  return connection;
}

export async function requireTenantSecret(
  workspaceId: number,
  connectionId: number
): Promise<{
  connection: Connection;
  credential: TenantCredential;
  secret: TenantSecret;
}> {
  const connection = await requireConnection(workspaceId, connectionId);
  const credential = await getDb().query.tenantCredentials.findFirst({
    where: and(
      eq(tenantCredentials.workspaceId, workspaceId),
      eq(tenantCredentials.connectionId, connectionId)
    ),
  });
  if (!credential || credential.revokedAt)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "This connection has no active tenant-owned credential. Reconnect it before making a provider request.",
    });
  return {
    connection,
    credential,
    secret: openSecret(
      credential.ciphertext,
      workspaceId,
      connectionId,
      credential.keyVersion
    ),
  };
}

function accessToken(secret: TenantSecret): string {
  if (!secret.accessToken)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "The stored credential has no access token. Reconnect the provider; no external request was made.",
    });
  return secret.accessToken;
}

function apiKey(secret: TenantSecret): string {
  if (!secret.apiKey)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "The stored credential has no API key. Reconnect the provider; no external request was made.",
    });
  return secret.apiKey;
}

export async function testTenantConnection(
  workspaceId: number,
  connectionId: number,
  onExternalCall: () => void = () => undefined
) {
  const { connection, secret } = await requireTenantSecret(
    workspaceId,
    connectionId
  );
  const version = process.env.META_API_VERSION?.trim() || "v25.0";
  if (connection.provider === "stripe") {
    const account = await requestProviderJson<{
      id?: string;
      business_profile?: { name?: string };
    }>({
      provider: "stripe",
      onExternalCall,
      url: `${stripeApiBase()}/v1/account`,
      headers: { authorization: `Bearer ${apiKey(secret)}` },
    });
    return {
      provider: connection.provider,
      externalAccountId: account.id ?? null,
      accountName: account.business_profile?.name ?? connection.accountName,
    };
  }
  if (connection.provider === "resend") {
    const result = await requestProviderJson<{
      data?: Array<{ name?: string }>;
    }>({
      provider: "resend",
      onExternalCall,
      url: "https://api.resend.com/domains",
      headers: { authorization: `Bearer ${apiKey(secret)}` },
    });
    return {
      provider: connection.provider,
      externalAccountId: connection.externalAccountId,
      accountName: result.data?.[0]?.name ?? connection.accountName,
    };
  }
  if (connection.provider === "whatsapp") {
    if (!connection.externalAccountId)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message:
          "WhatsApp requires the phone number ID as the external account ID",
      });
    const result = await requestProviderJson<{
      id?: string;
      display_phone_number?: string;
    }>({
      provider: "whatsapp",
      onExternalCall,
      url: `https://graph.facebook.com/${version}/${encodeURIComponent(connection.externalAccountId)}?fields=id,display_phone_number`,
      headers: { authorization: `Bearer ${accessToken(secret)}` },
    });
    return {
      provider: connection.provider,
      externalAccountId: result.id ?? connection.externalAccountId,
      accountName: result.display_phone_number ?? connection.accountName,
    };
  }
  if (connection.provider === "meta_page") {
    const pageId = connection.externalAccountId?.trim() ?? "";
    if (!/^\d{3,30}$/.test(pageId))
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "A numeric Facebook Page ID is required before the connection test. No external request was made.",
      });
    const result = await requestProviderJson<{ id?: string; name?: string }>({
      provider: "meta_page",
      onExternalCall,
      url: `https://graph.facebook.com/${version}/${pageId}?fields=id,name`,
      headers: { authorization: `Bearer ${accessToken(secret)}` },
    });
    if (result.id !== pageId)
      throw new TRPCError({
        code: "BAD_GATEWAY",
        message: "Meta returned a different Page identity; the connection was not marked connected.",
      });
    return {
      provider: connection.provider,
      externalAccountId: result.id,
      accountName: result.name?.trim().slice(0, 180) || connection.accountName,
    };
  }
  if (connection.provider === "postiz") {
    const integrations = await listPostizIntegrations({ connection, secret, onExternalCall });
    return {
      provider: connection.provider,
      externalAccountId: connection.externalAccountId,
      accountName: connection.accountName,
      evidence: { integrationsDiscovered: integrations.length, activeIntegrations: integrations.filter(item => !item.disabled).length },
    };
  }
  if (connection.provider === "meta") {
    const result = await requestProviderJson<{ id?: string; name?: string }>({
      provider: "meta",
      onExternalCall,
      url: `https://graph.facebook.com/${version}/me?fields=id,name`,
      headers: { authorization: `Bearer ${accessToken(secret)}` },
    });
    return {
      provider: connection.provider,
      externalAccountId: result.id ?? null,
      accountName: result.name ?? connection.accountName,
    };
  }
  if (connection.provider === "google_ads") {
    const values = providerEnv("google_ads", [
      "GOOGLE_ADS_DEVELOPER_TOKEN",
      "GOOGLE_ADS_API_VERSION",
    ]);
    const result = await requestProviderJson<{ resourceNames?: string[] }>({
      provider: "google_ads",
      onExternalCall,
      url: `https://googleads.googleapis.com/${values.GOOGLE_ADS_API_VERSION}/customers:listAccessibleCustomers`,
      headers: {
        authorization: `Bearer ${accessToken(secret)}`,
        "developer-token": values.GOOGLE_ADS_DEVELOPER_TOKEN,
      },
    });
    return {
      provider: connection.provider,
      externalAccountId:
        connection.externalAccountId ??
        result.resourceNames?.[0]?.split("/")[1] ??
        null,
      accountName: connection.accountName,
    };
  }
  if (connection.provider === "ga4") {
    const propertyId = connection.externalAccountId?.trim() ?? "";
    if (!/^\d{1,20}$/.test(propertyId))
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "GA4 requires the numeric property ID as the external account ID. No external request was made." });
    const result = await requestProviderJson<{ rowCount?: number }>({
      provider: "ga4",
      onExternalCall,
      url: `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`,
      method: "POST",
      headers: { authorization: `Bearer ${accessToken(secret)}` },
      body: { dateRanges: [{ startDate: "yesterday", endDate: "yesterday" }], metrics: [{ name: "sessions" }], limit: 1 },
      maxBytes: 100_000,
    });
    return { provider: connection.provider, externalAccountId: propertyId, accountName: connection.accountName, evidence: { rowCount: result.rowCount ?? null } };
  }
  if (connection.provider === "shopify") {
    const shop =
      typeof connection.config?.shop === "string" ? connection.config.shop : "";
    if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop))
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message:
          "Shopify requires a validated *.myshopify.com shop domain in the connection configuration",
      });
    const apiVersion = process.env.SHOPIFY_API_VERSION?.trim() || "2026-10";
    const result = await requestProviderJson<{
      shop?: { id?: number; name?: string; myshopify_domain?: string };
    }>({
      provider: "shopify",
      onExternalCall,
      url: `https://${shop}/admin/api/${apiVersion}/shop.json`,
      headers: { "x-shopify-access-token": accessToken(secret) },
    });
    return {
      provider: connection.provider,
      externalAccountId: result.shop?.id
        ? String(result.shop.id)
        : connection.externalAccountId,
      accountName: result.shop?.name ?? connection.accountName,
    };
  }
  if (connection.provider === "hubspot") {
    const result = await requestProviderJson<{
      portalId?: number;
      accountType?: string;
    }>({
      provider: "hubspot",
      onExternalCall,
      url: "https://api.hubapi.com/account-info/v3/details",
      headers: { authorization: `Bearer ${accessToken(secret)}` },
    });
    return {
      provider: connection.provider,
      externalAccountId: result.portalId ? String(result.portalId) : null,
      accountName: connection.accountName,
    };
  }
  if (connection.provider === "klaviyo") {
    await requestProviderJson({
      provider: "klaviyo",
      onExternalCall,
      url: "https://a.klaviyo.com/api/accounts?page[size]=1",
      headers: {
        authorization: `Klaviyo-API-Key ${apiKey(secret)}`,
        revision: process.env.KLAVIYO_API_REVISION?.trim() || "2026-10-15",
      },
    });
    return {
      provider: connection.provider,
      externalAccountId: connection.externalAccountId,
      accountName: connection.accountName,
    };
  }
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message: `${connection.provider} has no tenant-owned connection test in this release. No external request was made.`,
  });
}

export function oauthAuthorization(
  provider: OauthProvider,
  input: { state: string; redirectUri: string; codeChallenge?: string }
): string {
  if (provider === "google_ads") {
    const values = providerEnv("google_ads", ["GOOGLE_OAUTH_CLIENT_ID"]);
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", values.GOOGLE_OAUTH_CLIENT_ID);
    url.searchParams.set("redirect_uri", input.redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "https://www.googleapis.com/auth/adwords");
    url.searchParams.set("state", input.state);
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("include_granted_scopes", "true");
    url.searchParams.set("prompt", "consent");
    if (input.codeChallenge) {
      url.searchParams.set("code_challenge", input.codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
    }
    return url.toString();
  }
  const values = providerEnv("meta", ["META_CLIENT_ID"]);
  const url = new URL("https://www.facebook.com/dialog/oauth");
  url.searchParams.set("client_id", values.META_CLIENT_ID);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "ads_read,ads_management,business_management");
  url.searchParams.set("state", input.state);
  return url.toString();
}

export type OauthToken = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
};

export async function exchangeOauthCode(
  provider: OauthProvider,
  input: { code: string; redirectUri: string; codeVerifier?: string },
  onExternalCall: () => void = () => undefined
): Promise<OauthToken> {
  if (provider === "google_ads") {
    const values = providerEnv("google_ads", [
      "GOOGLE_OAUTH_CLIENT_ID",
      "GOOGLE_OAUTH_CLIENT_SECRET",
    ]);
    return requestProviderForm<{
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    }>({
      provider: "google_ads",
      onExternalCall,
      url: "https://oauth2.googleapis.com/token",
      form: {
        code: input.code,
        client_id: values.GOOGLE_OAUTH_CLIENT_ID,
        client_secret: values.GOOGLE_OAUTH_CLIENT_SECRET,
        redirect_uri: input.redirectUri,
        grant_type: "authorization_code",
        ...(input.codeVerifier ? { code_verifier: input.codeVerifier } : {}),
      },
    });
  }
  const values = providerEnv("meta", [
    "META_CLIENT_ID",
    "META_CLIENT_SECRET",
    "META_API_VERSION",
  ]);
  return requestProviderForm<{ access_token?: string; expires_in?: number }>({
    provider: "meta",
    onExternalCall,
    url: `https://graph.facebook.com/${values.META_API_VERSION}/oauth/access_token`,
    form: {
      code: input.code,
      client_id: values.META_CLIENT_ID,
      client_secret: values.META_CLIENT_SECRET,
      redirect_uri: input.redirectUri,
    },
  });
}

export async function refreshTenantSecret(
  workspaceId: number,
  connectionId: number,
  onExternalCall: () => void = () => undefined
) {
  const { connection, secret } = await requireTenantSecret(
    workspaceId,
    connectionId
  );
  if (connection.provider === "google_ads") {
    if (!secret.refreshToken)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message:
          "No refresh token is stored. Start a new Google authorization with offline access.",
      });
    const values = providerEnv("google_ads", [
      "GOOGLE_OAUTH_CLIENT_ID",
      "GOOGLE_OAUTH_CLIENT_SECRET",
    ]);
    const refreshed = await requestProviderForm<{
      access_token?: string;
      expires_in?: number;
      scope?: string;
    }>({
      provider: "google_ads",
      onExternalCall,
      url: "https://oauth2.googleapis.com/token",
      form: {
        client_id: values.GOOGLE_OAUTH_CLIENT_ID,
        client_secret: values.GOOGLE_OAUTH_CLIENT_SECRET,
        refresh_token: secret.refreshToken,
        grant_type: "refresh_token",
      },
    });
    if (!refreshed.access_token)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Google returned no access token",
      });
    return {
      secret: { ...secret, accessToken: refreshed.access_token },
      expiresAt: refreshed.expires_in
        ? new Date(Date.now() + refreshed.expires_in * 1000)
        : null,
      scopes: refreshed.scope?.split(" "),
    };
  }
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message: `${connection.provider} does not support refresh through this adapter. Reconnect deliberately; no external request was made.`,
  });
}

export async function revokeTenantSecret(
  workspaceId: number,
  connectionId: number,
  onExternalCall: () => void = () => undefined
) {
  const { connection, secret } = await requireTenantSecret(
    workspaceId,
    connectionId
  );
  if (connection.provider === "google_ads") {
    const token = secret.refreshToken ?? secret.accessToken;
    if (!token)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "No token is available for revocation",
      });
    await requestProviderForm({
      provider: "google_ads",
      onExternalCall,
      url: "https://oauth2.googleapis.com/revoke",
      form: { token },
    });
    return { providerRevoked: true };
  }
  return { providerRevoked: false };
}
