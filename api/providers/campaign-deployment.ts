import { TRPCError } from "@trpc/server";
import type { DraftAdPlan } from "@contracts/growth-catalog";
import type { Connection, TenantCredential } from "@db/pg-schema";
import type { TenantSecret } from "../credential-vault";
import { providerEnv, requestProviderJson } from "./http";

function token(secret: TenantSecret): string {
  if (!secret.accessToken) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A tenant-owned OAuth access token is required" });
  return secret.accessToken;
}

function metaObjective(objective: DraftAdPlan["objective"]): string {
  return { enquiries: "OUTCOME_LEADS", website_visits: "OUTCOME_TRAFFIC", sales: "OUTCOME_SALES", awareness: "OUTCOME_AWARENESS" }[objective];
}

function accountId(connection: Connection, prefix: "act_" | "customers/"): string {
  const raw = connection.externalAccountId?.replace(/^act_/, "").replace(/^customers\//, "").replaceAll("-", "") ?? "";
  if (!/^[0-9]{5,20}$/.test(raw)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `A numeric ${connection.provider} account ID is required on the connection` });
  return `${prefix}${raw}`;
}

export async function createPausedCampaign(input: { connection: Connection; credential: TenantCredential; secret: TenantSecret; plan: DraftAdPlan; idempotencyKey: string; onExternalCall?: () => void }) {
  const name = `${input.plan.offer} · ${input.plan.audience}`.slice(0, 220);
  if (input.connection.provider === "meta") {
    const version = process.env.META_API_VERSION?.trim() || "v25.0";
    const metaAccount = accountId(input.connection, "act_");
    const metaHeaders = { authorization: `Bearer ${token(input.secret)}` };
    input.onExternalCall?.();
    const created = await requestProviderJson<{ id?: string }>({ provider: "meta", method: "POST", url: `https://graph.facebook.com/${version}/${metaAccount}/campaigns`, headers: metaHeaders, body: {
      name, objective: metaObjective(input.plan.objective), status: "PAUSED", special_ad_categories: [], daily_budget: input.plan.dailyBudgetMinor,
    } });
    if (!created.id) throw new TRPCError({ code: "BAD_GATEWAY", message: "Meta returned no campaign ID; provider acceptance is not recorded" });
    return { externalCampaignId: created.id, providerRequestId: null, verification: { id: created.id, status: "PAUSED", acceptance: "create_response", liveDeliveryVerified: false } };
  }
  if (input.connection.provider === "google_ads") {
    const values = providerEnv("google_ads", ["GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_API_VERSION"]);
    const customerId = accountId(input.connection, "customers/").split("/")[1]!;
    const headers = { authorization: `Bearer ${token(input.secret)}`, "developer-token": values.GOOGLE_ADS_DEVELOPER_TOKEN };
    input.onExternalCall?.();
    const budget = await requestProviderJson<{ results?: Array<{ resourceName?: string }> }>({ provider: "google_ads", method: "POST", url: `https://googleads.googleapis.com/${values.GOOGLE_ADS_API_VERSION}/customers/${customerId}/campaignBudgets:mutate`, headers, body: {
      operations: [{ create: { name: `${name} budget`.slice(0, 220), amountMicros: input.plan.dailyBudgetMinor * 10_000, deliveryMethod: "STANDARD", explicitlyShared: false } }],
    } });
    const budgetResource = budget.results?.[0]?.resourceName;
    if (!budgetResource) throw new TRPCError({ code: "BAD_GATEWAY", message: "Google returned no campaign budget resource; campaign creation was not attempted" });
    let created: { results?: Array<{ resourceName?: string }> };
    try {
      input.onExternalCall?.();
      created = await requestProviderJson<{ results?: Array<{ resourceName?: string }> }>({ provider: "google_ads", method: "POST", url: `https://googleads.googleapis.com/${values.GOOGLE_ADS_API_VERSION}/customers/${customerId}/campaigns:mutate`, headers, body: {
        operations: [{ create: { name, status: "PAUSED", advertisingChannelType: input.plan.objective === "awareness" ? "DISPLAY" : "SEARCH", campaignBudget: budgetResource, ...(input.plan.objective === "awareness" ? {} : { manualCpc: { enhancedCpcEnabled: false } }), startDate: input.plan.startDate.replaceAll("-", "") } }],
      } });
    } catch (error) {
      throw new Error(`Google campaign creation failed after budget ${budgetResource} was created. Review or remove that budget in Google Ads; campaign acceptance is not recorded. Cause: ${error instanceof Error ? error.message : "unknown provider error"}`);
    }
    const resourceName = created.results?.[0]?.resourceName;
    const externalId = resourceName?.split("/").at(-1);
    if (!resourceName || !externalId) throw new TRPCError({ code: "BAD_GATEWAY", message: "Google returned no campaign resource. The preceding budget may exist and must be reviewed in Google Ads; no campaign acceptance is recorded." });
    return { externalCampaignId: externalId, providerRequestId: null, verification: { resourceName, status: "PAUSED", acceptance: "mutate_response", budgetResource, liveDeliveryVerified: false } };
  }
  throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only Meta and Google Ads campaign writers are implemented" });
}

export async function verifyPausedCampaign(input: { connection: Connection; credential: TenantCredential; secret: TenantSecret; externalCampaignId: string; expectedName?: string }) {
  if (input.connection.provider === "meta") {
    const version = process.env.META_API_VERSION?.trim() || "v25.0";
    const result = await requestProviderJson<{ id?: string; name?: string; status?: string; effective_status?: string }>({ provider: "meta", url: `https://graph.facebook.com/${version}/${encodeURIComponent(input.externalCampaignId)}?fields=id,name,status,effective_status`, headers: { authorization: `Bearer ${token(input.secret)}` } });
    if (result.id !== input.externalCampaignId) throw new TRPCError({ code: "BAD_GATEWAY", message: "Meta verification returned a different campaign identity" });
    return { id: result.id, name: result.name ?? null, configuredStatus: result.status ?? null, effectiveStatus: result.effective_status ?? null, observedAt: new Date().toISOString(), liveDeliveryVerified: false };
  }
  if (input.connection.provider === "google_ads") {
    const values = providerEnv("google_ads", ["GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_API_VERSION"]);
    const customerId = accountId(input.connection, "customers/").split("/")[1]!;
    if (!/^\d+$/.test(input.externalCampaignId)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Google campaign read-back requires a numeric external campaign ID" });
    const result = await requestProviderJson<{ results?: Array<{ campaign?: { id?: string; name?: string; status?: string; resourceName?: string } }> }>({ provider: "google_ads", method: "POST", url: `https://googleads.googleapis.com/${values.GOOGLE_ADS_API_VERSION}/customers/${customerId}/googleAds:search`, headers: { authorization: `Bearer ${token(input.secret)}`, "developer-token": values.GOOGLE_ADS_DEVELOPER_TOKEN }, body: { query: `SELECT campaign.id, campaign.name, campaign.status, campaign.resource_name FROM campaign WHERE campaign.id = ${Number(input.externalCampaignId)}` } });
    const campaign = result.results?.[0]?.campaign;
    if (!campaign || String(campaign.id) !== input.externalCampaignId) throw new TRPCError({ code: "BAD_GATEWAY", message: "Google verification did not return the accepted campaign" });
    return { id: String(campaign.id), resourceName: campaign.resourceName ?? null, name: campaign.name ?? null, configuredStatus: campaign.status ?? null, observedAt: new Date().toISOString(), liveDeliveryVerified: false };
  }
  throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Campaign verification is not implemented for this provider" });
}
