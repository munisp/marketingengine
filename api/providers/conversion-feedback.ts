import { TRPCError } from "@trpc/server";
import type { Connection } from "@db/pg-schema";
import type { TenantSecret } from "../credential-vault";
import { providerEnv, requestProviderJson } from "./http";

function token(secret: TenantSecret): string {
  if (!secret.accessToken) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A tenant-owned OAuth access token is required" });
  return secret.accessToken;
}
function googleCustomer(connection: Connection): string {
  const id = connection.externalAccountId?.replace(/^customers\//, "").replaceAll("-", "") ?? "";
  if (!/^\d{5,20}$/.test(id)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A numeric Google Ads customer ID is required" });
  return id;
}

export async function uploadGoogleConversion(input: {
  connection: Connection; secret: TenantSecret; gclid: string; conversionActionId: string;
  eligibleMinor: number; currency: string; orderId: string; occurredAt: Date;
  onExternalCall?: () => void;
}) {
  if (!/^[A-Za-z0-9_-]{8,180}$/.test(input.gclid)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A valid source-preserved Google click ID is required" });
  if (!/^\d+$/.test(input.conversionActionId)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A numeric Google conversion-action ID is required" });
  const values = providerEnv("google_ads", ["GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_API_VERSION"]);
  const customerId = googleCustomer(input.connection);
  const accessToken = token(input.secret);
  input.onExternalCall?.();
  const result = await requestProviderJson<{ results?: Array<{ conversionAction?: string; gclid?: string }>; partialFailureError?: { message?: string } }>({
    provider: "google_ads", method: "POST", url: `https://googleads.googleapis.com/${values.GOOGLE_ADS_API_VERSION}/customers/${customerId}:uploadClickConversions`,
    headers: { authorization: `Bearer ${accessToken}`, "developer-token": values.GOOGLE_ADS_DEVELOPER_TOKEN },
    body: {
      customerId,
      conversions: [{
        gclid: input.gclid,
        conversionAction: `customers/${customerId}/conversionActions/${input.conversionActionId}`,
        conversionDateTime: input.occurredAt.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "+00:00"),
        conversionValue: input.eligibleMinor / 100,
        currencyCode: input.currency,
        orderId: input.orderId,
      }],
      partialFailure: true,
    },
  });
  if (result.partialFailureError) throw new TRPCError({ code: "BAD_GATEWAY", message: `Google reported partial conversion failure: ${result.partialFailureError.message ?? "review provider diagnostics"}` });
  const providerReference = result.results?.[0]?.conversionAction;
  if (!providerReference) throw new TRPCError({ code: "BAD_GATEWAY", message: "Google returned no accepted conversion-action evidence" });
  return { providerReference, evidence: { results: result.results, requestAccepted: true, attributionVerified: false } };
}

export async function sendMetaConversion(input: {
  connection: Connection; secret: TenantSecret; pixelId: string; eventId: string;
  eligibleMinor: number; currency: string; occurredAt: Date; emailHash: string; fbclid?: string;
  onExternalCall?: () => void;
}) {
  if (!/^\d{5,30}$/.test(input.pixelId)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A numeric Meta pixel ID is required" });
  if (!/^[0-9a-f]{64}$/.test(input.emailHash)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A SHA-256 normalized email hash is required; raw contact data is not accepted" });
  const version = process.env.META_API_VERSION?.trim() || "v25.0";
  const eventTime = Math.floor(input.occurredAt.getTime() / 1000);
  const accessToken = token(input.secret);
  input.onExternalCall?.();
  const result = await requestProviderJson<{ events_received?: number; fbtrace_id?: string; messages?: string[] }>({
    provider: "meta", method: "POST", url: `https://graph.facebook.com/${version}/${input.pixelId}/events`,
    headers: { authorization: `Bearer ${accessToken}` },
    body: { data: [{
      event_name: "Purchase", event_time: eventTime, event_id: input.eventId, action_source: "website",
      user_data: { em: [input.emailHash], ...(input.fbclid ? { fbc: [`fb.1.${eventTime}.${input.fbclid}`] } : {}) },
      custom_data: { currency: input.currency, value: input.eligibleMinor / 100 },
    }] },
  });
  if (result.events_received !== 1 || !result.fbtrace_id) throw new TRPCError({ code: "BAD_GATEWAY", message: `Meta did not return one-event acceptance evidence${result.messages?.length ? `: ${result.messages.join("; ")}` : ""}` });
  return { providerReference: result.fbtrace_id, evidence: { eventsReceived: result.events_received, messages: result.messages ?? [], requestAccepted: true, attributionVerified: false } };
}
