import { createHash } from "node:crypto";
import { generateText } from "ai";
import { intelligenceObservations } from "@db/pg-schema";
import { createKimiGateway, listModels } from "./ai-client";
import { measureBrandVisibility, sanitizedBusinessValue } from "./intelligence-engine";
import { requestProviderJson } from "./providers/http";
import { requireTenantSecret } from "./providers/tenant";
import { getDb } from "./queries/connection";

export async function executeIntelligenceObservation(input: {
  workspaceId: number;
  automationRunId: number;
  actorId: number | null;
  config: Record<string, unknown>;
}) {
  const kind = input.config.kind;
  const subject = typeof input.config.subject === "string" ? input.config.subject.trim() : "";
  const query = typeof input.config.query === "string" ? input.config.query.trim() : "";
  if (!subject || !query) return { status: "blocked", message: "Scheduled observation requires subject and query", externalCallMade: false };

  if (kind === "ai_visibility") {
    const { defaultModelId } = await listModels();
    const result = await generateText({ model: createKimiGateway()(defaultModelId), prompt: query, maxOutputTokens: 1200, providerOptions: { "kimi-gw": { max_completion_tokens: 1200 } } });
    const metrics = measureBrandVisibility(subject, result.text, typeof input.config.brandDomain === "string" ? input.config.brandDomain : undefined);
    const [observation] = await getDb().insert(intelligenceObservations).values({
      workspaceId: input.workspaceId,
      kind: "ai_visibility",
      subject,
      source: "kimi_scheduled",
      sourceReference: `automation:${input.automationRunId}`,
      observedAt: new Date(),
      query,
      metrics: metrics as unknown as Record<string, unknown>,
      evidence: { responseExcerpt: result.text.slice(0, 20_000), model: defaultModelId, usage: result.usage, scheduled: true, automaticRetries: 0 },
      evidenceHash: createHash("sha256").update(result.text).digest("hex"),
      externalCallMade: true,
      importedBy: input.actorId,
    }).onConflictDoNothing().returning();
    return { status: "completed", observationId: observation?.id ?? null, metrics, externalCallMade: true };
  }

  if (kind === "competitor_ad") {
    const connectionId = typeof input.config.connectionId === "number" ? input.config.connectionId : 0;
    if (!connectionId) return { status: "blocked", message: "A tenant-owned Meta connection is required", externalCallMade: false };
    const { connection, secret } = await requireTenantSecret(input.workspaceId, connectionId);
    if (connection.provider !== "meta" || !secret.accessToken) return { status: "blocked", message: "The scheduled connection is not a Meta credential", externalCallMade: false };
    const version = process.env.META_API_VERSION?.trim() || "v25.0";
    const params = new URLSearchParams({ search_terms: query, ad_reached_countries: "['ALL']", ad_active_status: "ALL", fields: "id,page_name,ad_creative_body,ad_delivery_start_time,ad_snapshot_url,publisher_platforms", limit: "100" });
    const result = await requestProviderJson<{ data?: Array<Record<string, unknown>> }>({ provider: "meta_ad_library", url: `https://graph.facebook.com/${version}/ads_archive?${params}`, headers: { authorization: `Bearer ${secret.accessToken}` }, maxBytes: 5_000_000 });
    let imported = 0;
    for (const ad of (result.data ?? []).slice(0, 100)) {
      if (typeof ad.id !== "string") continue;
      const evidence = sanitizedBusinessValue(ad) as Record<string, unknown>;
      const inserted = await getDb().insert(intelligenceObservations).values({ workspaceId: input.workspaceId, kind: "competitor_ad", subject: typeof ad.page_name === "string" ? ad.page_name.slice(0, 500) : subject, source: "meta_ad_library", sourceReference: ad.id, observedAt: typeof ad.ad_delivery_start_time === "string" && !Number.isNaN(Date.parse(ad.ad_delivery_start_time)) ? new Date(ad.ad_delivery_start_time) : new Date(), query, metrics: { publisherPlatforms: ad.publisher_platforms ?? [] }, evidence, evidenceHash: createHash("sha256").update(JSON.stringify(evidence)).digest("hex"), externalCallMade: true, importedBy: input.actorId }).onConflictDoNothing().returning();
      if (inserted.length) imported += 1;
    }
    return { status: "completed", returned: result.data?.length ?? 0, imported, externalCallMade: true };
  }

  return { status: "blocked", message: "No supported live competitive-SEO observation provider is configured. Import dated provider evidence explicitly; no request was made.", externalCallMade: false };
}
