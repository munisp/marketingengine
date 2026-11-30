import { TRPCError } from "@trpc/server";
import type { DraftAdPlan } from "@contracts/growth-catalog";
import type { Connection, TenantCredential } from "@db/pg-schema";
import type { TenantSecret } from "../credential-vault";
import {
  providerEnv,
  requestProviderForm,
  requestProviderJson,
} from "./http";

export type ApprovedCreativeSnapshot = {
  id: number;
  ownerId: number;
  reviewedBy: number;
  reviewedAt: string;
  title: string;
  format: "static" | "ugc" | "video" | "email" | "landing_page";
  prompt: string;
  concept: Record<string, unknown> | null;
  storageKey: string | null;
  status: "approved";
  rightsStatus: "cleared";
  source: { contentType: string; sizeBytes: number } | null;
};

export type DeploymentResourceEvidence = {
  chainComplete: boolean;
  countryCode: string;
  pageId?: string;
  targetingApplied?: "country";
  imageHash?: string;
  externalCampaignId?: string;
  campaignResourceName?: string;
  budgetResourceName?: string;
  externalAdSetId?: string;
  externalAdGroupId?: string;
  adGroupResourceName?: string;
  externalCreativeId?: string;
  externalAdId?: string;
  adGroupAdResourceName?: string;
};

export class CreativeDeploymentError extends Error {
  readonly resources: DeploymentResourceEvidence;

  constructor(
    message: string,
    resources: DeploymentResourceEvidence,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "CreativeDeploymentError";
    this.resources = resources;
  }
}

type CreateInput = {
  connection: Connection;
  credential: TenantCredential;
  secret: TenantSecret;
  plan: DraftAdPlan;
  creative: ApprovedCreativeSnapshot;
  countryCode: string;
  pageId?: string;
  imageSourceUrl?: string;
  idempotencyKey: string;
  onExternalCall: () => void;
};

function accessToken(secret: TenantSecret): string {
  if (!secret.accessToken)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "A tenant-owned OAuth access token is required. No provider request was made.",
    });
  return secret.accessToken;
}

function accountId(connection: Connection, prefix: "act_" | "customers/"): string {
  const raw = connection.externalAccountId
    ?.replace(/^act_/, "")
    .replace(/^customers\//, "")
    .replaceAll("-", "") ?? "";
  if (!/^\d{5,20}$/.test(raw))
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `A numeric ${connection.provider} account ID is required. No provider request was made.`,
    });
  return `${prefix}${raw}`;
}

function requiredId(value: unknown, label: string): string {
  if (typeof value !== "string" && typeof value !== "number")
    throw new Error(`${label} was missing from the provider response`);
  const id = String(value);
  if (!/^\d{1,64}$/.test(id))
    throw new Error(`${label} was invalid in the provider response`);
  return id;
}

function googleResource(value: unknown, kind: string): string {
  const resourceId = kind === "adGroupAds" ? "\\d{1,64}~\\d{1,64}" : "\\d{1,64}";
  if (
    typeof value !== "string" ||
    !new RegExp(`^customers/\\d{5,20}/${kind}/${resourceId}$`).test(value)
  )
    throw new Error(`Google returned an invalid ${kind} resource`);
  return value;
}

function publicHttpsUrl(value: unknown): string {
  if (typeof value !== "string")
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A public HTTPS destination is required" });
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    ["localhost", "127.0.0.1", "0.0.0.0", "::1"].includes(url.hostname)
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Advertising deployment requires a public HTTPS destination without embedded credentials. No provider request was made.",
    });
  return url.toString();
}

function copy(value: unknown, label: string, minimum: number, maximum: number): string {
  const result = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (result.length < minimum || result.length > maximum)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `${label} must contain ${minimum}–${maximum} characters for the supported provider contract. No provider request was made.`,
    });
  return result;
}

export function assertSupportedCreativePlan(
  provider: "meta" | "google_ads",
  plan: DraftAdPlan,
  creative: Pick<ApprovedCreativeSnapshot, "format" | "title" | "prompt" | "source">,
): void {
  publicHttpsUrl(plan.destinationUrl);
  if (provider === "meta") {
    if (plan.objective !== "website_visits" || creative.format !== "static")
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "The Meta writer supports only website-traffic plans with an approved static image. Other formats remain local drafts; no provider request was made.",
      });
    if (!creative.source || !["image/jpeg", "image/png", "image/webp"].includes(creative.source.contentType))
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Meta deployment requires a workspace-owned JPEG, PNG, or WebP source file. No provider request was made.",
      });
    copy(creative.title, "Creative title", 2, 100);
    copy(creative.prompt, "Creative text", 10, 2000);
    return;
  }
  if (provider === "google_ads") {
    if (plan.objective === "awareness" || creative.format !== "landing_page")
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "The Google writer supports paused Search text ads from approved landing-page copy. Display, video, and other formats remain local drafts; no provider request was made.",
      });
    const headlines = [creative.title, plan.offer, plan.callToAction].map((value, index) =>
      copy(value, `Search headline ${index + 1}`, 2, 30),
    );
    if (new Set(headlines.map(value => value.toLocaleLowerCase())).size !== 3)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Google responsive Search ads require three distinct headlines. No provider request was made.",
      });
    copy(creative.prompt, "Search description", 10, 90);
    copy(plan.responseCapacity, "Search supporting description", 4, 90);
    return;
  }
  throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Unsupported advertising provider" });
}

export async function createApprovedCreativeDeployment(input: CreateInput) {
  const provider = input.connection.provider;
  if (provider !== "meta" && provider !== "google_ads")
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only Meta and Google Ads writers are implemented" });
  assertSupportedCreativePlan(provider, input.plan, input.creative);
  if (!/^[A-Z]{2}$/.test(input.countryCode))
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A two-letter market country code is required" });
  const resources: DeploymentResourceEvidence = {
    chainComplete: false,
    countryCode: input.countryCode,
    ...(input.pageId ? { pageId: input.pageId } : {}),
  };
  const destinationUrl = publicHttpsUrl(input.plan.destinationUrl);
  const name = copy(
    `${input.plan.offer} · ${input.plan.audience}`,
    "Campaign name",
    3,
    220,
  );

  if (input.connection.provider === "meta") {
    if (!input.pageId || !/^\d{3,30}$/.test(input.pageId))
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Meta creative deployment requires the numeric Facebook Page ID used by the ad identity. No provider request was made.",
      });
    if (!input.imageSourceUrl)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "A temporary server-side object URL is required for the approved image. No provider request was made.",
      });
    resources.pageId = input.pageId;
    const version = process.env.META_API_VERSION?.trim() || "v25.0";
    const metaAccount = accountId(input.connection, "act_");
    const headers = { authorization: `Bearer ${accessToken(input.secret)}` };
    const execute = async <T>(step: string, work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (error) {
        throw new CreativeDeploymentError(
          `Meta ${step} failed. Created resources, if any, are retained as partial evidence; no write was retried. ${error instanceof Error ? error.message : "Unknown provider error"}`,
          { ...resources },
          { cause: error },
        );
      }
    };

    const image = await execute("image upload", () =>
      requestProviderForm<{ images?: Record<string, { hash?: unknown }> }>({
        provider: "meta",
        url: `https://graph.facebook.com/${version}/${metaAccount}/adimages`,
        headers,
        form: { url: input.imageSourceUrl! },
        maxBytes: 2_000_000,
        onExternalCall: input.onExternalCall,
      }),
    );
    const imageHash = Object.values(image.images ?? {})[0]?.hash;
    if (typeof imageHash !== "string" || !/^[0-9a-f]{20,128}$/i.test(imageHash))
      throw new CreativeDeploymentError("Meta returned no valid image hash; campaign creation was not attempted", { ...resources });
    resources.imageHash = imageHash;

    const campaign = await execute("campaign creation", () =>
      requestProviderJson<{ id?: unknown }>({
        provider: "meta",
        method: "POST",
        url: `https://graph.facebook.com/${version}/${metaAccount}/campaigns`,
        headers,
        body: {
          name,
          objective: "OUTCOME_TRAFFIC",
          status: "PAUSED",
          special_ad_categories: [],
          daily_budget: input.plan.dailyBudgetMinor,
        },
        maxBytes: 2_000_000,
        onExternalCall: input.onExternalCall,
      }),
    );
    resources.externalCampaignId = requiredId(campaign.id, "Meta campaign ID");

    const adSet = await execute("ad set creation", () =>
      requestProviderJson<{ id?: unknown }>({
        provider: "meta",
        method: "POST",
        url: `https://graph.facebook.com/${version}/${metaAccount}/adsets`,
        headers,
        body: {
          name: `${name} · country`.slice(0, 220),
          campaign_id: resources.externalCampaignId,
          status: "PAUSED",
          billing_event: "IMPRESSIONS",
          optimization_goal: "LINK_CLICKS",
          destination_type: "WEBSITE",
          targeting: { geo_locations: { countries: [input.countryCode] } },
        },
        maxBytes: 2_000_000,
        onExternalCall: input.onExternalCall,
      }),
    );
    resources.externalAdSetId = requiredId(adSet.id, "Meta ad set ID");
    resources.targetingApplied = "country";

    const creative = await execute("creative creation", () =>
      requestProviderJson<{ id?: unknown }>({
        provider: "meta",
        method: "POST",
        url: `https://graph.facebook.com/${version}/${metaAccount}/adcreatives`,
        headers,
        body: {
          name: `${input.creative.title} · approved`.slice(0, 220),
          object_story_spec: {
            page_id: input.pageId,
            link_data: {
              link: destinationUrl,
              message: input.creative.prompt.trim(),
              name: input.creative.title.trim(),
              description: input.plan.offer.trim(),
              image_hash: resources.imageHash,
              call_to_action: { type: "LEARN_MORE", value: { link: destinationUrl } },
            },
          },
        },
        maxBytes: 2_000_000,
        onExternalCall: input.onExternalCall,
      }),
    );
    resources.externalCreativeId = requiredId(creative.id, "Meta creative ID");

    const ad = await execute("ad creation", () =>
      requestProviderJson<{ id?: unknown }>({
        provider: "meta",
        method: "POST",
        url: `https://graph.facebook.com/${version}/${metaAccount}/ads`,
        headers,
        body: {
          name: `${name} · paused ad`.slice(0, 220),
          adset_id: resources.externalAdSetId,
          creative: { creative_id: resources.externalCreativeId },
          status: "PAUSED",
        },
        maxBytes: 2_000_000,
        onExternalCall: input.onExternalCall,
      }),
    );
    resources.externalAdId = requiredId(ad.id, "Meta ad ID");
    resources.chainComplete = true;
    return {
      externalCampaignId: resources.externalCampaignId,
      providerRequestId: null,
      providerResources: resources,
      verification: {
        acceptance: "create_responses",
        chain: "image_campaign_adset_creative_ad",
        configuredStatus: "PAUSED",
        liveDeliveryVerified: false,
      },
    };
  }

  if (input.connection.provider === "google_ads") {
    const values = providerEnv("google_ads", ["GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_API_VERSION"]);
    const customerId = accountId(input.connection, "customers/").split("/")[1]!;
    const headers = {
      authorization: `Bearer ${accessToken(input.secret)}`,
      "developer-token": values.GOOGLE_ADS_DEVELOPER_TOKEN,
    };
    const execute = async <T>(step: string, work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (error) {
        throw new CreativeDeploymentError(
          `Google ${step} failed. Created resources, if any, are retained as partial evidence; no write was retried. ${error instanceof Error ? error.message : "Unknown provider error"}`,
          { ...resources },
          { cause: error },
        );
      }
    };
    const mutate = <T>(kind: string, create: Record<string, unknown>) =>
      requestProviderJson<T>({
        provider: "google_ads",
        method: "POST",
        url: `https://googleads.googleapis.com/${values.GOOGLE_ADS_API_VERSION}/customers/${customerId}/${kind}:mutate`,
        headers,
        body: { operations: [{ create }] },
        maxBytes: 2_000_000,
        onExternalCall: input.onExternalCall,
      });

    const budget = await execute("budget creation", () =>
      mutate<{ results?: Array<{ resourceName?: unknown }> }>("campaignBudgets", {
        name: `${name} budget`.slice(0, 220),
        amountMicros: input.plan.dailyBudgetMinor * 10_000,
        deliveryMethod: "STANDARD",
        explicitlyShared: false,
      }),
    );
    resources.budgetResourceName = googleResource(budget.results?.[0]?.resourceName, "campaignBudgets");

    const campaign = await execute("campaign creation", () =>
      mutate<{ results?: Array<{ resourceName?: unknown }> }>("campaigns", {
        name,
        status: "PAUSED",
        advertisingChannelType: "SEARCH",
        campaignBudget: resources.budgetResourceName,
        manualCpc: { enhancedCpcEnabled: false },
        networkSettings: {
          targetGoogleSearch: true,
          targetSearchNetwork: false,
          targetContentNetwork: false,
        },
      }),
    );
    resources.campaignResourceName = googleResource(campaign.results?.[0]?.resourceName, "campaigns");
    resources.externalCampaignId = resources.campaignResourceName.split("/").at(-1);

    const adGroup = await execute("ad group creation", () =>
      mutate<{ results?: Array<{ resourceName?: unknown }> }>("adGroups", {
        name: `${name} · approved copy`.slice(0, 220),
        campaign: resources.campaignResourceName,
        status: "PAUSED",
        type: "SEARCH_STANDARD",
      }),
    );
    resources.adGroupResourceName = googleResource(adGroup.results?.[0]?.resourceName, "adGroups");
    resources.externalAdGroupId = resources.adGroupResourceName.split("/").at(-1);

    const headlines = [input.creative.title, input.plan.offer, input.plan.callToAction].map(value =>
      copy(value, "Search headline", 2, 30),
    );
    const ad = await execute("responsive Search ad creation", () =>
      mutate<{ results?: Array<{ resourceName?: unknown }> }>("adGroupAds", {
        adGroup: resources.adGroupResourceName,
        status: "PAUSED",
        ad: {
          finalUrls: [destinationUrl],
          responsiveSearchAd: {
            headlines: headlines.map(text => ({ text })),
            descriptions: [
              { text: copy(input.creative.prompt, "Search description", 10, 90) },
              { text: copy(input.plan.responseCapacity, "Search supporting description", 4, 90) },
            ],
          },
        },
      }),
    );
    resources.adGroupAdResourceName = googleResource(ad.results?.[0]?.resourceName, "adGroupAds");
    resources.externalAdId = resources.adGroupAdResourceName.split("~").at(-1);
    resources.chainComplete = true;
    return {
      externalCampaignId: resources.externalCampaignId,
      providerRequestId: null,
      providerResources: resources,
      verification: {
        acceptance: "mutate_responses",
        chain: "budget_campaign_adgroup_responsive_search_ad",
        configuredStatus: "PAUSED",
        liveDeliveryVerified: false,
        keywordsCreated: false,
        bidsCreated: false,
      },
    };
  }
  throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only Meta and Google Ads writers are implemented" });
}

export async function verifyApprovedCreativeDeployment(input: {
  connection: Connection;
  credential: TenantCredential;
  secret: TenantSecret;
  resources: DeploymentResourceEvidence;
}) {
  const resources = input.resources;
  if (
    !resources.chainComplete ||
    !resources.externalCampaignId ||
    !resources.externalAdId ||
    (input.connection.provider === "meta" && (!resources.externalAdSetId || !resources.externalCreativeId)) ||
    (input.connection.provider === "google_ads" && (!resources.externalAdGroupId || !resources.campaignResourceName))
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Complete provider acceptance evidence is required before creative-chain read-back. No provider request was made.",
    });

  if (input.connection.provider === "meta") {
    const version = process.env.META_API_VERSION?.trim() || "v25.0";
    for (const [label, id] of [
      ["campaign", resources.externalCampaignId],
      ["ad set", resources.externalAdSetId],
      ["creative", resources.externalCreativeId],
      ["ad", resources.externalAdId],
    ] as const) {
      if (!/^\d{1,64}$/.test(id ?? ""))
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Meta ${label} identity is invalid` });
    }
    const result = await requestProviderJson<{
      id?: unknown;
      status?: unknown;
      effective_status?: unknown;
      campaign?: { id?: unknown; name?: unknown; status?: unknown; effective_status?: unknown };
      adset?: { id?: unknown; name?: unknown; status?: unknown; targeting?: { geo_locations?: { countries?: unknown } } };
      creative?: { id?: unknown; image_hash?: unknown };
    }>({
      provider: "meta",
      url: `https://graph.facebook.com/${version}/${resources.externalAdId}?fields=id,status,effective_status,campaign{id,name,status,effective_status},adset{id,name,status,targeting},creative{id,image_hash}`,
      headers: { authorization: `Bearer ${accessToken(input.secret)}` },
      maxBytes: 2_000_000,
    });
    const identitiesMatch =
      String(result.id ?? "") === resources.externalAdId &&
      String(result.campaign?.id ?? "") === resources.externalCampaignId &&
      String(result.adset?.id ?? "") === resources.externalAdSetId &&
      String(result.creative?.id ?? "") === resources.externalCreativeId &&
      (!resources.imageHash || result.creative?.image_hash === resources.imageHash) &&
      JSON.stringify(result.adset?.targeting?.geo_locations?.countries ?? null) === JSON.stringify([resources.countryCode]);
    const paused =
      result.status === "PAUSED" &&
      result.campaign?.status === "PAUSED" &&
      result.adset?.status === "PAUSED";
    if (!identitiesMatch || !paused)
      throw new TRPCError({
        code: "BAD_GATEWAY",
        message: "Meta read-back did not match every accepted identity and paused state; acceptance remains unchanged.",
      });
    return {
      provider: "meta",
      externalAdId: resources.externalAdId,
      externalCampaignId: resources.externalCampaignId,
      externalAdSetId: resources.externalAdSetId,
      externalCreativeId: resources.externalCreativeId,
      imageHashMatches: !resources.imageHash || result.creative?.image_hash === resources.imageHash,
      configuredStatuses: { campaign: "PAUSED", adSet: "PAUSED", ad: "PAUSED" },
      effectiveStatus: result.effective_status ?? null,
      campaignEffectiveStatus: result.campaign?.effective_status ?? null,
      observedAt: new Date().toISOString(),
      liveDeliveryVerified: false,
    };
  }

  if (input.connection.provider === "google_ads") {
    const values = providerEnv("google_ads", ["GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_API_VERSION"]);
    const customerId = accountId(input.connection, "customers/").split("/")[1]!;
    const ids = [resources.externalCampaignId, resources.externalAdGroupId, resources.externalAdId];
    if (ids.some(id => !/^\d{1,64}$/.test(id ?? "")))
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Google read-back identities must be numeric" });
    const result = await requestProviderJson<{
      results?: Array<{
        campaign?: { id?: unknown; name?: unknown; status?: unknown; resourceName?: unknown };
        adGroup?: { id?: unknown; name?: unknown; status?: unknown; resourceName?: unknown };
        adGroupAd?: { status?: unknown; resourceName?: unknown; ad?: { id?: unknown; finalUrls?: unknown } };
      }>;
    }>({
      provider: "google_ads",
      method: "POST",
      url: `https://googleads.googleapis.com/${values.GOOGLE_ADS_API_VERSION}/customers/${customerId}/googleAds:search`,
      headers: {
        authorization: `Bearer ${accessToken(input.secret)}`,
        "developer-token": values.GOOGLE_ADS_DEVELOPER_TOKEN,
      },
      body: {
        query: `SELECT campaign.id, campaign.name, campaign.status, campaign.resource_name, ad_group.id, ad_group.name, ad_group.status, ad_group.resource_name, ad_group_ad.status, ad_group_ad.resource_name, ad_group_ad.ad.id, ad_group_ad.ad.final_urls FROM ad_group_ad WHERE campaign.id = ${resources.externalCampaignId} AND ad_group.id = ${resources.externalAdGroupId} AND ad_group_ad.ad.id = ${resources.externalAdId} LIMIT 1`,
      },
      maxBytes: 2_000_000,
    });
    const row = result.results?.[0];
    const identitiesMatch =
      String(row?.campaign?.id ?? "") === resources.externalCampaignId &&
      String(row?.adGroup?.id ?? "") === resources.externalAdGroupId &&
      String(row?.adGroupAd?.ad?.id ?? "") === resources.externalAdId &&
      row?.campaign?.resourceName === resources.campaignResourceName &&
      row?.adGroup?.resourceName === resources.adGroupResourceName &&
      row?.adGroupAd?.resourceName === resources.adGroupAdResourceName;
    const paused =
      row?.campaign?.status === "PAUSED" &&
      row?.adGroup?.status === "PAUSED" &&
      row?.adGroupAd?.status === "PAUSED";
    if (!identitiesMatch || !paused)
      throw new TRPCError({
        code: "BAD_GATEWAY",
        message: "Google read-back did not match the accepted campaign, ad group, ad, and paused states; acceptance remains unchanged.",
      });
    return {
      provider: "google_ads",
      externalCampaignId: resources.externalCampaignId,
      externalAdGroupId: resources.externalAdGroupId,
      externalAdId: resources.externalAdId,
      configuredStatuses: { campaign: "PAUSED", adGroup: "PAUSED", ad: "PAUSED" },
      finalUrls: row.adGroupAd?.ad?.finalUrls ?? [],
      observedAt: new Date().toISOString(),
      liveDeliveryVerified: false,
    };
  }
  throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Creative-chain verification is not implemented for this provider" });
}
