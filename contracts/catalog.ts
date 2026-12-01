export type ConnectorDefinition = {
  provider: string;
  name: string;
  category: "advertising" | "analytics" | "crm" | "commerce" | "warehouse" | "files" | "social";
  description: string;
  implementation: "csv_api" | "credential_adapter";
  entities: string[];
};

export const connectorCatalog: ConnectorDefinition[] = [
  { provider: "csv", name: "CSV / Sheets", category: "files", description: "Validated campaign-performance and revenue import.", implementation: "csv_api", entities: ["spend", "clicks", "conversions", "revenue"] },
  { provider: "rest", name: "Ingestion API", category: "files", description: "Token-authenticated push endpoint for normalized daily metrics.", implementation: "csv_api", entities: ["spend", "clicks", "conversions", "revenue"] },
  { provider: "meta", name: "Meta Ads", category: "advertising", description: "Campaign metrics and approval-gated campaign actions.", implementation: "credential_adapter", entities: ["campaigns", "ad sets", "ads", "insights"] },
  { provider: "google_ads", name: "Google Ads", category: "advertising", description: "Search-term analysis, campaign insights and validate-only mutations.", implementation: "credential_adapter", entities: ["campaigns", "search terms", "keywords", "insights"] },
  { provider: "ga4", name: "Google Analytics 4", category: "analytics", description: "Sessions, landing pages, conversions and source/medium touchpoints.", implementation: "credential_adapter", entities: ["sessions", "events", "conversions", "channels"] },
  { provider: "stripe", name: "Stripe", category: "commerce", description: "Orders, refunds, customers and lifetime revenue.", implementation: "credential_adapter", entities: ["charges", "refunds", "customers", "subscriptions"] },
  { provider: "shopify", name: "Shopify", category: "commerce", description: "Orders and customer revenue joined back to marketing touchpoints.", implementation: "credential_adapter", entities: ["orders", "refunds", "customers", "products"] },
  { provider: "hubspot", name: "HubSpot", category: "crm", description: "Contacts, deals, lifecycle stages and closed-won revenue.", implementation: "credential_adapter", entities: ["contacts", "deals", "companies", "owners"] },
  { provider: "tiktok", name: "TikTok Ads", category: "advertising", description: "Campaign, ad-group and creative reporting.", implementation: "credential_adapter", entities: ["campaigns", "ad groups", "ads", "insights"] },
  { provider: "linkedin", name: "LinkedIn Ads", category: "advertising", description: "B2B campaign and creative performance.", implementation: "credential_adapter", entities: ["campaigns", "creatives", "insights"] },
  { provider: "klaviyo", name: "Klaviyo", category: "crm", description: "Flows, campaigns and attributed ecommerce revenue.", implementation: "credential_adapter", entities: ["campaigns", "flows", "profiles", "metrics"] },
  { provider: "search_console", name: "Search Console", category: "analytics", description: "Queries, pages, impressions, clicks and average position.", implementation: "credential_adapter", entities: ["queries", "pages", "countries", "devices"] },
  { provider: "postgres", name: "PostgreSQL", category: "warehouse", description: "External warehouse registration for controlled schema discovery.", implementation: "credential_adapter", entities: ["tables", "columns", "views"] },
  { provider: "clickhouse", name: "ClickHouse", category: "warehouse", description: "External analytical warehouse for high-volume event data.", implementation: "credential_adapter", entities: ["tables", "columns", "views"] },
  { provider: "postiz", name: "Postiz", category: "social", description: "Discovered social channels, approval-gated scheduled publishing, reconciled publication evidence and provider-labelled engagement observations.", implementation: "credential_adapter", entities: ["channels", "scheduled posts", "publication evidence", "channel analytics", "post analytics"] },
];

export type ConnectorCapability = ConnectorDefinition & {
  syncImplementation: "managed_incremental" | "dedicated_workflow" | "import_only" | "not_implemented";
  normalizedEntities: string[];
  requiredPermission: string;
  providerAcceptance: "not_verified_by_this_release";
};

const managedConnectorEntities: Record<string, string[]> = {
  ga4: ["daily_channel_metrics", "landing_page_metrics"],
  stripe: ["payment_intents", "charges", "balance_transactions"],
  shopify: ["orders", "refunds"],
  hubspot: ["contacts"],
};

/** Capability truth is deliberately separate from the broader integration catalogue. */
export const connectorCapabilities: ConnectorCapability[] = connectorCatalog.map(connector => ({
  ...connector,
  syncImplementation: managedConnectorEntities[connector.provider]
    ? "managed_incremental"
    : connector.provider === "csv" || connector.provider === "rest"
      ? "import_only"
      : connector.provider === "search_console" || connector.provider === "postiz"
        ? "dedicated_workflow"
        : "not_implemented",
  normalizedEntities: managedConnectorEntities[connector.provider] ?? (connector.provider === "postiz"
    ? ["postiz_channels", "social_posts", "postiz_webhook_events", "social_metric_observations"]
    : []),
  requiredPermission: connector.provider === "ga4"
    ? "Google Analytics Data API read access and a numeric GA4 property ID"
    : connector.provider === "shopify"
      ? "read_orders on the exact myshopify.com shop"
      : connector.provider === "stripe"
        ? "Read access to PaymentIntents, Charges and Balance Transactions"
        : connector.provider === "hubspot"
          ? "Read access to CRM contacts"
          : connector.provider === "postiz"
            ? "A tenant-owned Postiz API key or OAuth token; channel availability and write permission are discovered from the provider"
            : "No managed sync permission is claimed for this catalogue entry",
  providerAcceptance: "not_verified_by_this_release",
}));

export type ToolDefinition = {
  provider: string;
  name: string;
  category: "reasoning" | "warehouse" | "advertising" | "creative" | "research" | "enrichment" | "automation";
  description: string;
  availability: "built_in" | "credentials_required";
  writes: boolean;
};

export const toolCatalog: ToolDefinition[] = [
  { provider: "Kimi", name: "kimi.performance_analysis", category: "reasoning", description: "Grounded analysis over warehouse metrics with cited inputs.", availability: "built_in", writes: false },
  { provider: "Kimi", name: "kimi.static_concepts", category: "creative", description: "Five differentiated static-ad concepts from supplied brand evidence.", availability: "built_in", writes: false },
  { provider: "Kimi", name: "kimi.creative_director", category: "creative", description: "Structured creative scoring and revision guidance.", availability: "built_in", writes: false },
  { provider: "Warehouse", name: "warehouse.query", category: "warehouse", description: "Structured, read-only metric queries with tenant scoping.", availability: "built_in", writes: false },
  { provider: "Warehouse", name: "warehouse.explore_schema", category: "warehouse", description: "Discover normalized tables, measures and dimensions.", availability: "built_in", writes: false },
  { provider: "Warehouse", name: "warehouse.publish_query", category: "warehouse", description: "Save and publish a versioned analytical query.", availability: "built_in", writes: true },
  { provider: "CSV", name: "csv.import_metrics", category: "warehouse", description: "Validate and ingest daily performance and revenue.", availability: "built_in", writes: true },
  { provider: "Meta", name: "meta.get_insights", category: "advertising", description: "Read campaign and creative insights.", availability: "credentials_required", writes: false },
  { provider: "Meta", name: "meta.update_budget", category: "advertising", description: "Validate and execute an approved budget change.", availability: "credentials_required", writes: true },
  { provider: "Google Ads", name: "google_ads.search_terms", category: "advertising", description: "Read search-term performance from the warehouse.", availability: "credentials_required", writes: false },
  { provider: "Google Ads", name: "google_ads.mutate", category: "advertising", description: "Validate-only mutations until writes are explicitly enabled.", availability: "credentials_required", writes: true },
  { provider: "Kie", name: "kie.generate_image", category: "creative", description: "Generate static-ad media through a configured provider.", availability: "credentials_required", writes: false },
  { provider: "Kie", name: "kie.generate_avatar", category: "creative", description: "Generate avatar footage through a configured provider.", availability: "credentials_required", writes: false },
  { provider: "ElevenLabs", name: "elevenlabs.text_to_speech", category: "creative", description: "Generate narration from an approved script.", availability: "credentials_required", writes: false },
  { provider: "FAL", name: "fal.transcribe", category: "creative", description: "Word-level transcription for UGC quality control.", availability: "credentials_required", writes: false },
  { provider: "Tesseract", name: "tesseract.motion_edit", category: "creative", description: "Silence removal, speaker tracking and motion edits.", availability: "credentials_required", writes: false },
  { provider: "Apollo", name: "apollo.enrich_people", category: "enrichment", description: "Enrich permitted business-contact records.", availability: "credentials_required", writes: false },
  { provider: "GitLeads", name: "gitleads.enrich", category: "enrichment", description: "Enrich lead records through a configured account.", availability: "credentials_required", writes: false },
  { provider: "Firecrawl", name: "firecrawl.scrape_brand", category: "research", description: "Extract public brand evidence from a confirmed URL.", availability: "credentials_required", writes: false },
  { provider: "Search", name: "search.ad_library", category: "research", description: "Retrieve current ads for a confirmed advertiser page.", availability: "credentials_required", writes: false },
  { provider: "Resend", name: "resend.send_email", category: "automation", description: "Send an approved email through a configured domain.", availability: "credentials_required", writes: true },
  { provider: "Storage", name: "storage.put_asset", category: "creative", description: "Persist creative object keys with ownership metadata.", availability: "built_in", writes: true },
  { provider: "Storage", name: "storage.get_asset", category: "creative", description: "Resolve a short-lived asset URL from an object key.", availability: "built_in", writes: false },
  { provider: "Runtime", name: "runtime.schedule", category: "automation", description: "Schedule internal snapshots, reviews and sync checks.", availability: "built_in", writes: true },
];

export const workflowCatalog = [
  { slug: "analytics-dashboard", name: "Analytics dashboard", stage: "Measure", description: "Schema discovery, inclusive UTC periods, previous-period comparisons and multi-chart boards." },
  { slug: "performance-analyst", name: "Warehouse performance analyst", stage: "Measure", description: "Warehouse-first analysis tied to spend, revenue, conversions, customer value and owners." },
  { slug: "google-ads-guardrails", name: "Google Ads guardrails", stage: "Act", description: "Search-term review, read-only brand campaigns, validate-only writes and spend caps." },
  { slug: "static-ads", name: "Five static-ad concepts", stage: "Create", description: "Brand evidence, current ads, pain angles, five concepts, cropping and human review." },
  { slug: "creative-director", name: "Creative director", stage: "Review", description: "Clarity, evidence, distinctiveness, brand fit, rights and landing-page match scoring." },
  { slug: "swipe-warehouse", name: "Swipe warehouse", stage: "Research", description: "Searchable creative references with rights, tags, performance notes and team sharing." },
  { slug: "ugc-video", name: "UGC video pipeline", stage: "Create", description: "Script, voice, avatar, transcription verification, captions and motion-graphics stages." },
  { slug: "human-creators", name: "Human creator coordination", stage: "Create", description: "Keep creator briefing, delivery, rights and review in the same run ledger." },
  { slug: "post-to-video", name: "Post to video", stage: "Create", description: "Turn approved written content into a storyboard and video-production run." },
  { slug: "ai-video-editor", name: "AI video editor", stage: "Create", description: "Provider-bound editing with explicit inputs, run status and source assets." },
  { slug: "tesseract-motion", name: "Motion editing", stage: "Create", description: "Podcast cleanup, silence removal, retake cuts and active-speaker tracking." },
  { slug: "seo", name: "SEO research", stage: "Grow", description: "Query and page analysis grounded in Search Console and warehouse data." },
  { slug: "ai-seo-tool", name: "AI SEO workflow", stage: "Grow", description: "Research, brief, draft and human-review stages for search content." },
  { slug: "ad-spy", name: "Ad research", stage: "Research", description: "Current-ad and competitor-reference research with source and rights metadata." },
  { slug: "enrichment-tables", name: "Enrichment tables", stage: "Grow", description: "Provider-routed, permissioned lead-enrichment runs with visible costs." },
  { slug: "linkedin-engagers", name: "LinkedIn engager research", stage: "Grow", description: "Collect and enrich permitted engager records through configured providers." },
];

export const warehouseSchema = [
  { table: "campaigns", description: "Tenant-scoped campaign registry and ownership", columns: ["id", "workspaceId", "ownerId", "name", "channel", "status", "dailyBudget", "isBrand"] },
  { table: "performance_daily", description: "Normalized daily delivery and spend facts", columns: ["date", "campaignId", "ownerId", "spend", "platformRevenue", "impressions", "clicks", "conversions", "source"] },
  { table: "revenue_events", description: "Warehouse-attributed order and customer-value facts", columns: ["date", "externalOrderId", "customerKey", "campaignId", "ownerId", "revenue", "ltvRevenue", "isNewCustomer", "attributionModel", "attributionWeight"] },
  { table: "cost_events", description: "AI, media, creator, payment and allocated infrastructure costs", columns: ["date", "externalEventId", "campaignId", "ownerId", "category", "provider", "amount", "source"] },
  { table: "geo_metrics", description: "Coarse campaign and revenue geography; no precise individual location", columns: ["date", "campaignId", "ownerId", "countryCode", "regionCode", "h3Index", "spend", "revenue", "clicks", "conversions", "source"] },
  { table: "ledger_transfers", description: "TigerBeetle transfer references and payment-rail reconciliation", columns: ["externalEventId", "tigerbeetleTransferId", "campaignId", "debitAccount", "creditAccount", "amountMinor", "currency", "status", "rail"] },
  { table: "creatives", description: "Creative metadata, prompts, rights and review scores", columns: ["id", "campaignId", "ownerId", "format", "status", "prompt", "concept", "storageKey", "rightsStatus"] },
  { table: "approvals", description: "Proposed, reviewed and executed platform actions", columns: ["id", "campaignId", "actionType", "status", "payload", "validateOnly", "executionLog"] },
];
