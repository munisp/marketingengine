import { ProviderConfigurationError, ProviderRequestError, providerEnv, requestProviderJson } from "./http";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function dateRange(start: string, end: string) {
  if (!DATE.test(start) || !DATE.test(end) || start > end) {
    throw new ProviderConfigurationError("Ads provider", ["a chronological YYYY-MM-DD date range"]);
  }
  return { start, end };
}

function numericId(value: string, label: string): string {
  const normalized = value.replace(/^act_/, "").replaceAll("-", "");
  if (!/^\d+$/.test(normalized)) throw new ProviderConfigurationError("Ads provider", [`a numeric ${label}`]);
  return normalized;
}

function metaConfig() {
  const env = providerEnv("Meta Ads", ["META_ACCESS_TOKEN", "META_API_VERSION"]);
  if (!/^v\d+\.\d+$/.test(env.META_API_VERSION)) {
    throw new ProviderConfigurationError("Meta Ads", ["META_API_VERSION in the form v23.0"]);
  }
  return env;
}

function googleConfig() {
  const env = providerEnv("Google Ads", ["GOOGLE_ADS_ACCESS_TOKEN", "GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_API_VERSION"]);
  if (!/^v\d+$/.test(env.GOOGLE_ADS_API_VERSION)) {
    throw new ProviderConfigurationError("Google Ads", ["GOOGLE_ADS_API_VERSION in the form v20"]);
  }
  return env;
}

export type MetaInsightsResult = {
  data?: Array<Record<string, unknown>>;
  paging?: Record<string, unknown>;
};

export async function fetchMetaInsights(input: {
  accountId: string;
  campaignId?: string;
  start: string;
  end: string;
}): Promise<MetaInsightsResult> {
  const env = metaConfig();
  const range = dateRange(input.start, input.end);
  const objectId = input.campaignId
    ? numericId(input.campaignId, "Meta campaign ID")
    : numericId(input.accountId, "Meta ad-account ID");
  const query = new URLSearchParams({
    fields: "account_id,campaign_id,campaign_name,date_start,date_stop,impressions,clicks,spend,actions,action_values",
    level: "campaign",
    time_range: JSON.stringify({ since: range.start, until: range.end }),
    time_increment: "1",
    limit: "500",
  });
  return requestProviderJson<MetaInsightsResult>({
    provider: "Meta Ads",
    url: `https://graph.facebook.com/${env.META_API_VERSION}/${objectId}/insights?${query}`,
    headers: { authorization: `Bearer ${env.META_ACCESS_TOKEN}` },
    maxBytes: 10_000_000,
  });
}

export type GoogleSearchTermsResult = {
  results?: Array<Record<string, unknown>>;
  fieldMask?: string;
  requestId?: string;
};

async function googleSearch<T>(customerId: string, query: string): Promise<T> {
  const env = googleConfig();
  const customer = numericId(customerId, "Google Ads customer ID");
  const headers: Record<string, string> = {
    authorization: `Bearer ${env.GOOGLE_ADS_ACCESS_TOKEN}`,
    "developer-token": env.GOOGLE_ADS_DEVELOPER_TOKEN,
  };
  if (process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID?.trim()) {
    headers["login-customer-id"] = numericId(process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID, "Google Ads login customer ID");
  }
  return requestProviderJson<T>({
    provider: "Google Ads",
    url: `https://googleads.googleapis.com/${env.GOOGLE_ADS_API_VERSION}/customers/${customer}/googleAds:search`,
    method: "POST",
    headers,
    body: { query, pageSize: 1000 },
    maxBytes: 10_000_000,
  });
}

export async function fetchGoogleSearchTerms(input: {
  customerId: string;
  campaignId?: string;
  start: string;
  end: string;
}): Promise<GoogleSearchTermsResult> {
  const range = dateRange(input.start, input.end);
  const campaignFilter = input.campaignId
    ? ` AND campaign.id = ${numericId(input.campaignId, "Google Ads campaign ID")}`
    : "";
  const query = `SELECT search_term_view.resource_name, search_term_view.search_term, campaign.id, campaign.name, segments.date, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions FROM search_term_view WHERE segments.date BETWEEN '${range.start}' AND '${range.end}'${campaignFilter} ORDER BY segments.date DESC LIMIT 1000`;
  return googleSearch<GoogleSearchTermsResult>(input.customerId, query);
}

export type AdMutation = {
  actionType: "budget_change" | "campaign_pause" | "campaign_resume";
  externalCampaignId: string;
  dailyBudget?: number;
};

export async function mutateMetaCampaign(input: AdMutation): Promise<Record<string, unknown>> {
  const env = metaConfig();
  if (process.env.META_WRITE_ENABLED !== "true") {
    throw new ProviderConfigurationError("Meta Ads", ["META_WRITE_ENABLED=true after review"]);
  }
  const campaignId = numericId(input.externalCampaignId, "Meta campaign ID");
  const body: Record<string, unknown> = input.actionType === "budget_change"
    ? { daily_budget: Math.round(Number(input.dailyBudget) * 100) }
    : { status: input.actionType === "campaign_pause" ? "PAUSED" : "ACTIVE" };
  if (input.actionType === "budget_change" && (!Number.isFinite(input.dailyBudget) || Number(input.dailyBudget) <= 0)) {
    throw new ProviderConfigurationError("Meta Ads", ["a positive daily budget"]);
  }
  return requestProviderJson<Record<string, unknown>>({
    provider: "Meta Ads",
    url: `https://graph.facebook.com/${env.META_API_VERSION}/${campaignId}`,
    method: "POST",
    headers: { authorization: `Bearer ${env.META_ACCESS_TOKEN}` },
    body,
  });
}

type GoogleCampaignLookup = {
  results?: Array<{ campaign?: { resourceName?: string; campaignBudget?: string } }>;
};

export async function mutateGoogleCampaign(input: AdMutation & { customerId: string }): Promise<Record<string, unknown>> {
  const env = googleConfig();
  if (process.env.GOOGLE_ADS_WRITE_ENABLED !== "true") {
    throw new ProviderConfigurationError("Google Ads", ["GOOGLE_ADS_WRITE_ENABLED=true after review"]);
  }
  const customer = numericId(input.customerId, "Google Ads customer ID");
  const campaign = numericId(input.externalCampaignId, "Google Ads campaign ID");
  const headers: Record<string, string> = {
    authorization: `Bearer ${env.GOOGLE_ADS_ACCESS_TOKEN}`,
    "developer-token": env.GOOGLE_ADS_DEVELOPER_TOKEN,
  };
  if (process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID?.trim()) {
    headers["login-customer-id"] = numericId(process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID, "Google Ads login customer ID");
  }

  if (input.actionType === "budget_change") {
    if (!Number.isFinite(input.dailyBudget) || Number(input.dailyBudget) <= 0) {
      throw new ProviderConfigurationError("Google Ads", ["a positive daily budget"]);
    }
    const lookup = await googleSearch<GoogleCampaignLookup>(input.customerId, `SELECT campaign.id, campaign.campaign_budget FROM campaign WHERE campaign.id = ${campaign} LIMIT 1`);
    const budgetResource = lookup.results?.[0]?.campaign?.campaignBudget;
    if (!budgetResource) {
      throw new ProviderRequestError(
        "Google Ads",
        200,
        "Google Ads completed the campaign lookup but returned no accessible campaign budget resource. The budget mutation was not sent; the lookup was an external call.",
      );
    }
    return requestProviderJson<Record<string, unknown>>({
      provider: "Google Ads",
      url: `https://googleads.googleapis.com/${env.GOOGLE_ADS_API_VERSION}/customers/${customer}/campaignBudgets:mutate`,
      method: "POST",
      headers,
      body: {
        partialFailure: false,
        validateOnly: false,
        operations: [{ update: { resourceName: budgetResource, amountMicros: String(Math.round(Number(input.dailyBudget) * 1_000_000)) }, updateMask: "amount_micros" }],
      },
    });
  }

  return requestProviderJson<Record<string, unknown>>({
    provider: "Google Ads",
    url: `https://googleads.googleapis.com/${env.GOOGLE_ADS_API_VERSION}/customers/${customer}/campaigns:mutate`,
    method: "POST",
    headers,
    body: {
      partialFailure: false,
      validateOnly: false,
      operations: [{ update: { resourceName: `customers/${customer}/campaigns/${campaign}`, status: input.actionType === "campaign_pause" ? "PAUSED" : "ENABLED" }, updateMask: "status" }],
    },
  });
}
