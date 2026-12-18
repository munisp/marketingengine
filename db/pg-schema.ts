import {
  bigint,
  boolean,
  date,
  decimal,
  numeric,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type {
  PaymentMethod,
  PaymentSettlementStatus,
  SettlementStatus,
} from "@contracts/launchpad";
import type {
  AdvertisingPlatform,
  DraftAdPlan,
} from "@contracts/growth-catalog";
import type { DecisionUseCase } from "@contracts/decisions";
import type {
  AdjustmentType,
  AgreementStatus,
  AssessmentState,
  ConversionProvider,
  CustomerClass,
  EnquiryStage,
  EvidenceTier,
  ExperimentConclusion,
  ExperimentStatus,
  RevenueChannel,
} from "@contracts/revenue-assurance";

// PostgreSQL control-plane schema for every application environment.
const tenantId = (column = "workspace_id") =>
  bigint(column, { mode: "number" }).notNull();
const userId = (column = "user_id") =>
  bigint(column, { mode: "number" }).notNull();
const optionalUserId = (column = "user_id") =>
  bigint(column, { mode: "number" });
const money = (column: string) =>
  decimal(column, { precision: 16, scale: 2 }).notNull().default("0");
const id = () =>
  bigint("id", { mode: "number" }).primaryKey().generatedByDefaultAsIdentity();
const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date());

export const users = pgTable("users", {
  id: id(),
  unionId: varchar("union_id", { length: 255 }).notNull().unique(),
  name: varchar("name", { length: 255 }),
  email: varchar("email", { length: 320 }),
  avatar: text("avatar"),
  role: varchar("role", { length: 20 }).default("user").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const workspaces = pgTable("workspaces", {
  id: id(),
  name: varchar("name", { length: 160 }).notNull(),
  slug: varchar("slug", { length: 170 }).notNull().unique(),
  brandUrl: varchar("brand_url", { length: 500 }),
  currency: varchar("currency", { length: 3 }).notNull().default("NGN"),
  attributionModel: varchar("attribution_model", { length: 20 })
    .$type<"last_click" | "first_click" | "linear">()
    .notNull()
    .default("last_click"),
  monthlySpendCap: money("monthly_spend_cap"),
  isDemo: boolean("is_demo").notNull().default(false),
  lifecycleStatus: varchar("lifecycle_status", { length: 30 })
    .$type<"active" | "closure_pending" | "offboarded" | "retention_hold" | "purged">()
    .notNull().default("active"),
  retentionDays: integer("retention_days").notNull().default(365),
  legalHold: boolean("legal_hold").notNull().default(false),
  offboardedAt: timestamp("offboarded_at", { withTimezone: true }),
  purgeAfter: timestamp("purge_after", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const memberships = pgTable(
  "memberships",
  {
    id: id(),
    workspaceId: tenantId(),
    userId: userId(),
    role: varchar("role", { length: 20 }).notNull(),
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    suspendedBy: optionalUserId("suspended_by"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("membership_workspace_user").on(
      table.workspaceId,
      table.userId
    ),
    index("membership_user").on(table.userId),
  ]
);

export const connections = pgTable(
  "connections",
  {
    id: id(),
    workspaceId: tenantId(),
    provider: varchar("provider", { length: 80 }).notNull(),
    accountName: varchar("account_name", { length: 180 }).notNull(),
    externalAccountId: varchar("external_account_id", { length: 255 }),
    status: varchar("status", { length: 30 })
      .notNull()
      .default("not_connected"),
    access: varchar("access", { length: 10 }).notNull().default("read"),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    config: jsonb("config").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  table => [index("connection_workspace").on(table.workspaceId)]
);

export const campaigns = pgTable(
  "campaigns",
  {
    id: id(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }),
    ownerId: optionalUserId("owner_id"),
    externalId: varchar("external_id", { length: 255 }),
    name: varchar("name", { length: 220 }).notNull(),
    channel: varchar("channel", { length: 20 }).notNull(),
    objective: varchar("objective", { length: 160 })
      .notNull()
      .default("conversions"),
    status: varchar("status", { length: 20 }).notNull().default("draft"),
    dailyBudget: money("daily_budget"),
    isBrand: boolean("is_brand").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    index("campaign_workspace_owner").on(table.workspaceId, table.ownerId),
  ]
);

export const performanceDaily = pgTable(
  "performance_daily",
  {
    id: id(),
    workspaceId: tenantId(),
    campaignId: bigint("campaign_id", { mode: "number" }).notNull(),
    ownerId: optionalUserId("owner_id"),
    date: date("date", { mode: "string" }).notNull(),
    spend: money("spend"),
    platformRevenue: money("platform_revenue"),
    impressions: bigint("impressions", { mode: "number" }).notNull().default(0),
    clicks: bigint("clicks", { mode: "number" }).notNull().default(0),
    conversions: decimal("conversions", { precision: 12, scale: 2 })
      .notNull()
      .default("0"),
    source: varchar("source", { length: 20 }).notNull().default("api"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("performance_campaign_date_source").on(
      table.workspaceId,
      table.campaignId,
      table.date,
      table.source
    ),
    index("performance_workspace_date").on(table.workspaceId, table.date),
    index("performance_workspace_owner").on(table.workspaceId, table.ownerId),
  ]
);

export const revenueEvents = pgTable(
  "revenue_events",
  {
    id: id(),
    workspaceId: tenantId(),
    campaignId: bigint("campaign_id", { mode: "number" }).notNull(),
    ownerId: optionalUserId("owner_id"),
    externalOrderId: varchar("external_order_id", { length: 255 }).notNull(),
    customerKey: varchar("customer_key", { length: 255 }).notNull(),
    date: date("date", { mode: "string" }).notNull(),
    revenue: money("revenue"),
    ltvRevenue: money("ltv_revenue"),
    isNewCustomer: boolean("is_new_customer").notNull().default(true),
    attributionModel: varchar("attribution_model", { length: 20 })
      .$type<"last_click" | "first_click" | "linear">()
      .notNull()
      .default("last_click"),
    attributionWeight: decimal("attribution_weight", { precision: 7, scale: 4 })
      .notNull()
      .default("1"),
    source: varchar("source", { length: 20 }).notNull().default("api"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("revenue_order_campaign_model").on(
      table.workspaceId,
      table.externalOrderId,
      table.campaignId,
      table.attributionModel
    ),
    index("revenue_workspace_date").on(table.workspaceId, table.date),
    index("revenue_workspace_owner").on(table.workspaceId, table.ownerId),
  ]
);

export const costEvents = pgTable(
  "cost_events",
  {
    id: id(),
    workspaceId: tenantId(),
    campaignId: bigint("campaign_id", { mode: "number" }),
    ownerId: optionalUserId("owner_id"),
    externalEventId: varchar("external_event_id", { length: 255 }).notNull(),
    date: date("date", { mode: "string" }).notNull(),
    category: varchar("category", { length: 20 }).notNull(),
    provider: varchar("provider", { length: 120 }).notNull(),
    amount: money("amount"),
    source: varchar("source", { length: 20 }).notNull().default("api"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("cost_workspace_event").on(
      table.workspaceId,
      table.externalEventId
    ),
    index("cost_workspace_date").on(table.workspaceId, table.date),
  ]
);

export const geoMetrics = pgTable(
  "geo_metrics",
  {
    id: id(),
    workspaceId: tenantId(),
    campaignId: bigint("campaign_id", { mode: "number" }).notNull(),
    ownerId: optionalUserId("owner_id"),
    date: date("date", { mode: "string" }).notNull(),
    countryCode: varchar("country_code", { length: 2 }).notNull(),
    regionCode: varchar("region_code", { length: 20 }).notNull(),
    h3Index: varchar("h3_index", { length: 20 }),
    spend: money("spend"),
    revenue: money("revenue"),
    clicks: bigint("clicks", { mode: "number" }).notNull().default(0),
    conversions: decimal("conversions", { precision: 12, scale: 2 })
      .notNull()
      .default("0"),
    source: varchar("source", { length: 20 }).notNull().default("warehouse"),
  },
  table => [
    uniqueIndex("geo_campaign_date_region_source").on(
      table.workspaceId,
      table.campaignId,
      table.date,
      table.countryCode,
      table.regionCode,
      table.source
    ),
    index("geo_workspace_date").on(table.workspaceId, table.date),
  ]
);

export const creatives = pgTable(
  "creatives",
  {
    id: id(),
    selfApproved: boolean("self_approved").default(false).notNull(),
    workspaceId: tenantId(),
    campaignId: bigint("campaign_id", { mode: "number" }),
    ownerId: optionalUserId("owner_id"),
    title: varchar("title", { length: 220 }).notNull(),
    format: varchar("format", { length: 20 })
      .$type<"static" | "ugc" | "video" | "email" | "landing_page">()
      .notNull(),
    status: varchar("status", { length: 20 })
      .$type<"draft" | "in_review" | "approved" | "published" | "archived">()
      .notNull()
      .default("draft"),
    prompt: text("prompt"),
    concept: jsonb("concept").$type<Record<string, unknown>>(),
    storageKey: varchar("storage_key", { length: 512 }),
    rightsStatus: varchar("rights_status", { length: 20 })
      .$type<"unknown" | "cleared" | "restricted">()
      .notNull()
      .default("unknown"),
    clarityScore: integer("clarity_score"),
    evidenceScore: integer("evidence_score"),
    distinctivenessScore: integer("distinctiveness_score"),
    brandScore: integer("brand_score"),
    landingMatchScore: integer("landing_match_score"),
    reviewNotes: text("review_notes"),
    reviewedBy: optionalUserId("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    index("creative_workspace_status").on(table.workspaceId, table.status),
  ]
);

export const swipeItems = pgTable(
  "swipe_items",
  {
    id: id(),
    workspaceId: tenantId(),
    createdBy: userId("created_by"),
    title: varchar("title", { length: 220 }).notNull(),
    platform: varchar("platform", { length: 80 }).notNull(),
    sourceUrl: varchar("source_url", { length: 1000 }).notNull(),
    storageKey: varchar("storage_key", { length: 512 }),
    tags: jsonb("tags").$type<string[]>().notNull(),
    notes: text("notes"),
    performanceNote: text("performance_note"),
    rightsNote: text("rights_note"),
    isFavorite: boolean("is_favorite").notNull().default(false),
    createdAt: createdAt(),
  },
  table => [index("swipe_workspace").on(table.workspaceId)]
);

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: id(),
    workspaceId: tenantId(),
    createdBy: userId("created_by"),
    kind: varchar("kind", { length: 80 }).notNull(),
    status: varchar("status", { length: 20 }).notNull().default("queued"),
    input: jsonb("input").$type<Record<string, unknown>>().notNull(),
    output: jsonb("output").$type<Record<string, unknown>>(),
    modelId: varchar("model_id", { length: 255 }),
    error: text("error"),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    usage: jsonb("usage").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("agent_run_idempotency").on(
      table.workspaceId,
      table.idempotencyKey
    ),
    index("agent_run_workspace").on(table.workspaceId, table.createdAt),
  ]
);

export const approvals = pgTable(
  "approvals",
  {
    id: id(),
    selfApproved: boolean("self_approved").default(false).notNull(),
    workspaceId: tenantId(),
    agentRunId: bigint("agent_run_id", { mode: "number" }),
    campaignId: bigint("campaign_id", { mode: "number" }),
    requestedBy: userId("requested_by"),
    reviewedBy: optionalUserId("reviewed_by"),
    title: varchar("title", { length: 240 }).notNull(),
    actionType: varchar("action_type", { length: 30 }).notNull(),
    rationale: text("rationale").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    riskLevel: varchar("risk_level", { length: 10 })
      .notNull()
      .default("medium"),
    status: varchar("status", { length: 20 }).notNull().default("pending"),
    currentValue: varchar("current_value", { length: 255 }),
    proposedValue: varchar("proposed_value", { length: 255 }),
    spendImpact: money("spend_impact"),
    validateOnly: boolean("validate_only").notNull().default(true),
    executionLog: text("execution_log"),
    createdAt: createdAt(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    executedAt: timestamp("executed_at", { withTimezone: true }),
  },
  table => [
    index("approval_workspace_status").on(table.workspaceId, table.status),
  ]
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: id(),
    workspaceId: tenantId(),
    actorId: optionalUserId("actor_id"),
    action: varchar("action", { length: 120 }).notNull(),
    entityType: varchar("entity_type", { length: 80 }).notNull(),
    entityId: varchar("entity_id", { length: 80 }).notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  table => [
    index("audit_workspace_created").on(table.workspaceId, table.createdAt),
  ]
);

export const toolRuns = pgTable(
  "tool_runs",
  {
    id: id(),
    workspaceId: tenantId(),
    userId: userId(),
    provider: varchar("provider", { length: 100 }).notNull(),
    toolName: varchar("tool_name", { length: 140 }).notNull(),
    status: varchar("status", { length: 20 }).notNull(),
    input: jsonb("input").$type<Record<string, unknown>>().notNull(),
    output: jsonb("output").$type<Record<string, unknown>>(),
    externalRunId: varchar("external_run_id", { length: 255 }),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    cost: decimal("cost", { precision: 16, scale: 2 }),
    costSemantics: varchar("cost_semantics", { length: 30 }).$type<"unpriced" | "estimated" | "provider_reported" | "platform_charge" | "mixed">().notNull().default("unpriced"),
    estimatedCost: decimal("estimated_cost", { precision: 20, scale: 8 }),
    providerReportedCost: decimal("provider_reported_cost", { precision: 20, scale: 8 }),
    platformCharge: decimal("platform_charge", { precision: 20, scale: 8 }),
    costCurrency: varchar("cost_currency", { length: 3 }),
    pricingEvidence: jsonb("pricing_evidence").$type<Record<string, unknown>>().notNull().default({}),
    evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
    requestHash: varchar("request_hash", { length: 64 }),
    idempotencyKey: varchar("idempotency_key", { length: 255 }),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  table => [index("tool_run_workspace").on(table.workspaceId, table.createdAt)]
);

export const dashboards = pgTable(
  "dashboards",
  {
    id: id(),
    workspaceId: tenantId(),
    ownerId: userId("owner_id"),
    title: varchar("title", { length: 180 }).notNull(),
    description: text("description"),
    config: jsonb("config").$type<Record<string, unknown>>().notNull(),
    visibility: varchar("visibility", { length: 20 })
      .notNull()
      .default("workspace"),
    publishToken: varchar("publish_token", { length: 80 }).unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [index("dashboard_workspace").on(table.workspaceId)]
);

export const scheduledJobs = pgTable(
  "scheduled_jobs",
  {
    id: id(),
    workspaceId: tenantId(),
    createdBy: userId("created_by"),
    name: varchar("name", { length: 180 }).notNull(),
    kind: varchar("kind", { length: 40 })
      .$type<
        | "performance_snapshot"
        | "warehouse_sync"
        | "creative_review"
        | "seo_audit"
        | "performance_report"
        | "intelligence_observation"
      >()
      .notNull(),
    frequency: varchar("frequency", { length: 20 })
      .$type<"hourly" | "daily" | "weekly">()
      .notNull(),
    enabled: boolean("enabled").notNull().default(true),
    config: jsonb("config").$type<Record<string, unknown>>(),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  table => [
    index("scheduled_job_workspace_due").on(
      table.workspaceId,
      table.enabled,
      table.nextRunAt
    ),
  ]
);

export type ScheduledJob = typeof scheduledJobs.$inferSelect;

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: id(),
    workspaceId: tenantId(),
    userId: userId(),
    name: varchar("name", { length: 120 }).notNull(),
    prefix: varchar("prefix", { length: 20 }).notNull(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    scopes: jsonb("scopes").$type<string[]>().notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  table => [index("api_token_workspace").on(table.workspaceId)]
);

export const syncRuns = pgTable(
  "sync_runs",
  {
    id: id(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }),
    status: varchar("status", { length: 20 }).notNull(),
    rowsRead: integer("rows_read").notNull().default(0),
    rowsWritten: integer("rows_written").notNull().default(0),
    message: text("message"),
    idempotencyKey: varchar("idempotency_key", { length: 255 }),
    mode: varchar("mode", { length: 20 })
      .$type<"incremental" | "backfill" | "manual">()
      .notNull()
      .default("incremental"),
    cursor: jsonb("cursor").$type<Record<string, unknown>>(),
    pagesRead: integer("pages_read").notNull().default(0),
    sourceRows: integer("source_rows"),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    errorCode: varchar("error_code", { length: 80 }),
    startedAt: timestamp("started_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  table => [
    index("sync_run_workspace").on(table.workspaceId, table.startedAt),
    uniqueIndex("sync_run_workspace_idempotency").on(
      table.workspaceId,
      table.idempotencyKey
    ),
    uniqueIndex("sync_run_workspace_id").on(table.workspaceId, table.id),
  ]
);

export const ledgerTransfers = pgTable(
  "ledger_transfers",
  {
    id: id(),
    workspaceId: tenantId(),
    campaignId: bigint("campaign_id", { mode: "number" }),
    externalEventId: varchar("external_event_id", { length: 255 }).notNull(),
    tigerbeetleTransferId: varchar("tigerbeetle_transfer_id", { length: 80 }),
    debitAccount: varchar("debit_account", { length: 80 }).notNull(),
    creditAccount: varchar("credit_account", { length: 80 }).notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    status: varchar("status", { length: 20 }).notNull(),
    rail: varchar("rail", { length: 20 }).notNull(),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("ledger_workspace_event").on(
      table.workspaceId,
      table.externalEventId
    ),
    index("ledger_workspace_created").on(table.workspaceId, table.createdAt),
  ]
);

export const storedFiles = pgTable(
  "stored_files",
  {
    id: id(),
    workspaceId: tenantId(),
    ownerId: userId("owner_id"),
    creativeId: bigint("creative_id", { mode: "number" }),
    key: varchar("key", { length: 512 }).notNull().unique(),
    fileName: varchar("file_name", { length: 512 }).notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    contentType: varchar("content_type", { length: 160 }).notNull(),
    createdAt: createdAt(),
  },
  table => [
    index("stored_file_workspace_owner").on(table.workspaceId, table.ownerId),
  ]
);

export const unallocatedCostEvents = pgTable(
  "unallocated_cost_events",
  {
    externalEventId: varchar("external_event_id", { length: 255 }).primaryKey(),
    allocationKey: text("allocation_key").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    provider: varchar("provider", { length: 120 }).notNull(),
    amount: money("amount"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    resolvedWorkspaceId: bigint("resolved_workspace_id", { mode: "number" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  table => [index("unallocated_cost_date").on(table.date)]
);

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type Workspace = typeof workspaces.$inferSelect;
export type Membership = typeof memberships.$inferSelect;
export type Connection = typeof connections.$inferSelect;
export type Campaign = typeof campaigns.$inferSelect;
export type Creative = typeof creatives.$inferSelect;
export type Approval = typeof approvals.$inferSelect;
export type Dashboard = typeof dashboards.$inferSelect;
export type ApiToken = typeof apiTokens.$inferSelect;

export const seoMetricsDaily = pgTable(
  "seo_metrics_daily",
  {
    id: id(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }),
    date: date("date", { mode: "string" }).notNull(),
    query: varchar("query", { length: 1000 }).notNull().default(""),
    page: varchar("page", { length: 2000 }).notNull(),
    country: varchar("country", { length: 20 }).notNull().default("ALL"),
    device: varchar("device", { length: 20 }).notNull().default("ALL"),
    impressions: bigint("impressions", { mode: "number" }).notNull().default(0),
    clicks: bigint("clicks", { mode: "number" }).notNull().default(0),
    position: decimal("position", { precision: 9, scale: 3 })
      .notNull()
      .default("0"),
    conversions: decimal("conversions", { precision: 12, scale: 2 })
      .notNull()
      .default("0"),
    revenue: money("revenue"),
    source: varchar("source", { length: 30 })
      .notNull()
      .default("search_console"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("seo_metric_tenant_dimensions").on(
      table.workspaceId,
      table.date,
      table.query,
      table.page,
      table.country,
      table.device,
      table.source
    ),
    index("seo_metric_workspace_date").on(table.workspaceId, table.date),
    index("seo_metric_workspace_page").on(table.workspaceId, table.page),
  ]
);

export const seoProjects = pgTable(
  "seo_projects",
  {
    id: id(),
    selfApproved: boolean("self_approved").default(false).notNull(),
    workspaceId: tenantId(),
    ownerId: userId("owner_id"),
    createdBy: userId("created_by"),
    reviewedBy: optionalUserId("reviewed_by"),
    title: varchar("title", { length: 240 }).notNull(),
    targetQuery: varchar("target_query", { length: 1000 }).notNull(),
    targetPage: varchar("target_page", { length: 2000 }).notNull(),
    audience: text("audience").notNull(),
    searchIntent: varchar("search_intent", { length: 30 })
      .notNull()
      .default("informational"),
    status: varchar("status", { length: 20 }).notNull().default("draft"),
    brief: jsonb("brief").$type<Record<string, unknown>>(),
    draft: text("draft"),
    inspection: jsonb("inspection").$type<Record<string, unknown>>(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    index("seo_project_workspace_status").on(table.workspaceId, table.status),
    index("seo_project_workspace_owner").on(table.workspaceId, table.ownerId),
  ]
);

export const seoCostEvents = pgTable(
  "seo_cost_events",
  {
    id: id(),
    workspaceId: tenantId(),
    projectId: bigint("project_id", { mode: "number" }).notNull(),
    externalEventId: varchar("external_event_id", { length: 255 }).notNull(),
    date: date("date", { mode: "string" }).notNull(),
    provider: varchar("provider", { length: 120 }).notNull(),
    category: varchar("category", { length: 30 }).notNull().default("content"),
    amount: money("amount"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("seo_cost_workspace_event").on(
      table.workspaceId,
      table.externalEventId
    ),
    index("seo_cost_workspace_project_date").on(
      table.workspaceId,
      table.projectId,
      table.date
    ),
  ]
);

export const seoSites = pgTable(
  "seo_sites",
  {
    id: id(),
    workspaceId: tenantId(),
    name: varchar("name", { length: 180 }).notNull(),
    baseUrl: varchar("base_url", { length: 2000 }).notNull(),
    authorizationConfirmed: boolean("authorization_confirmed")
      .notNull()
      .default(false),
    maxPages: integer("max_pages").notNull().default(20),
    scheduleJobId: bigint("schedule_job_id", { mode: "number" }),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("seo_site_workspace_url").on(table.workspaceId, table.baseUrl),
    uniqueIndex("seo_site_workspace_id").on(table.workspaceId, table.id),
  ]
);

export const seoCrawlRuns = pgTable(
  "seo_crawl_runs",
  {
    id: id(),
    workspaceId: tenantId(),
    siteId: bigint("site_id", { mode: "number" }).notNull(),
    triggerType: varchar("trigger_type", { length: 20 })
      .$type<"manual" | "scheduled" | "deployment">()
      .notNull(),
    status: varchar("status", { length: 20 })
      .$type<"running" | "completed" | "failed">()
      .notNull()
      .default("running"),
    maxPages: integer("max_pages").notNull(),
    pagesCrawled: integer("pages_crawled").notNull().default(0),
    bytesRead: bigint("bytes_read", { mode: "number" }).notNull().default(0),
    error: text("error").notNull().default(""),
    createdBy: optionalUserId("created_by"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("seo_crawl_run_workspace_id").on(table.workspaceId, table.id),
    index("seo_crawl_run_site_started").on(
      table.workspaceId,
      table.siteId,
      table.startedAt
    ),
  ]
);

export const seoCrawlPages = pgTable(
  "seo_crawl_pages",
  {
    id: id(),
    workspaceId: tenantId(),
    siteId: bigint("site_id", { mode: "number" }).notNull(),
    runId: bigint("run_id", { mode: "number" }).notNull(),
    url: varchar("url", { length: 2000 }).notNull(),
    finalUrl: varchar("final_url", { length: 2000 }).notNull(),
    depth: integer("depth").notNull(),
    httpStatus: integer("http_status"),
    responseMs: integer("response_ms"),
    bytesRead: integer("bytes_read").notNull().default(0),
    title: text("title").notNull().default(""),
    metaDescription: text("meta_description").notNull().default(""),
    canonical: varchar("canonical", { length: 2000 }),
    robots: text("robots").notNull().default(""),
    language: varchar("language", { length: 80 }),
    rawSha256: varchar("raw_sha256", { length: 64 }),
    renderedSha256: varchar("rendered_sha256", { length: 64 }),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
  },
  table => [
    uniqueIndex("seo_crawl_page_run_url").on(table.runId, table.url),
    uniqueIndex("seo_crawl_page_workspace_id").on(table.workspaceId, table.id),
    index("seo_crawl_page_site_url").on(
      table.workspaceId,
      table.siteId,
      table.url
    ),
  ]
);

export const seoIssues = pgTable(
  "seo_issues",
  {
    id: id(),
    workspaceId: tenantId(),
    siteId: bigint("site_id", { mode: "number" }).notNull(),
    runId: bigint("run_id", { mode: "number" }),
    url: varchar("url", { length: 2000 }).notNull(),
    code: varchar("code", { length: 80 }).notNull(),
    severity: varchar("severity", { length: 10 })
      .$type<"critical" | "warning" | "info">()
      .notNull(),
    message: text("message").notNull(),
    evidence: jsonb("evidence")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: varchar("status", { length: 20 })
      .$type<"open" | "resolved" | "dismissed">()
      .notNull()
      .default("open"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  table => [
    uniqueIndex("seo_issue_site_url_code").on(
      table.workspaceId,
      table.siteId,
      table.url,
      table.code
    ),
    uniqueIndex("seo_issue_workspace_id").on(table.workspaceId, table.id),
    index("seo_issue_site_severity").on(
      table.workspaceId,
      table.siteId,
      table.status,
      table.severity
    ),
  ]
);

export const seoEvidence = pgTable(
  "seo_evidence",
  {
    id: id(),
    workspaceId: tenantId(),
    siteId: bigint("site_id", { mode: "number" }).notNull(),
    kind: varchar("kind", { length: 40 })
      .$type<import("@contracts/advanced-seo").SeoEvidenceKind>()
      .notNull(),
    source: varchar("source", { length: 40 })
      .$type<import("@contracts/advanced-seo").SeoEvidenceSource>()
      .notNull(),
    sourceReference: varchar("source_reference", { length: 255 }).notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    payload: jsonb("payload")
      .$type<Record<string, unknown> | unknown[]>()
      .notNull(),
    importedBy: optionalUserId("imported_by"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("seo_evidence_idempotency").on(
      table.workspaceId,
      table.siteId,
      table.kind,
      table.source,
      table.sourceReference
    ),
    uniqueIndex("seo_evidence_workspace_id").on(table.workspaceId, table.id),
    index("seo_evidence_site_kind_observed").on(
      table.workspaceId,
      table.siteId,
      table.kind,
      table.observedAt
    ),
  ]
);

export const seoDeployments = pgTable(
  "seo_deployments",
  {
    id: id(),
    selfApproved: boolean("self_approved").default(false).notNull(),
    workspaceId: tenantId(),
    siteId: bigint("site_id", { mode: "number" }).notNull(),
    projectId: bigint("project_id", { mode: "number" }).notNull(),
    provider: varchar("provider", { length: 20 })
      .$type<"wordpress">()
      .notNull(),
    status: varchar("status", { length: 20 })
      .$type<"draft" | "submitted" | "published" | "verified" | "failed">()
      .notNull()
      .default("draft"),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    requestedBy: userId("requested_by"),
    reviewedBy: optionalUserId("reviewed_by"),
    externalId: varchar("external_id", { length: 255 }),
    targetUrl: varchar("target_url", { length: 2000 }),
    requestPayload: jsonb("request_payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    providerResponse:
      jsonb("provider_response").$type<Record<string, unknown>>(),
    verification: jsonb("verification").$type<Record<string, unknown>>(),
    error: text("error").notNull().default(""),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("seo_deployment_workspace_idempotency").on(
      table.workspaceId,
      table.idempotencyKey
    ),
    uniqueIndex("seo_deployment_workspace_id").on(table.workspaceId, table.id),
    index("seo_deployment_site_created").on(
      table.workspaceId,
      table.siteId,
      table.createdAt
    ),
  ]
);

export const seoRecommendations = pgTable(
  "seo_recommendations",
  {
    id: id(),
    workspaceId: tenantId(),
    siteId: bigint("site_id", { mode: "number" }).notNull(),
    url: varchar("url", { length: 2000 }).notNull().default(""),
    kind: varchar("kind", { length: 40 })
      .$type<
        | "content_decay"
        | "technical_refresh"
        | "digital_pr"
        | "review_response"
        | "structured_data"
      >()
      .notNull(),
    status: varchar("status", { length: 30 })
      .$type<import("@contracts/advanced-seo").SeoRecommendationStatus>()
      .notNull()
      .default("open"),
    priority: varchar("priority", { length: 10 })
      .$type<"low" | "medium" | "high">()
      .notNull()
      .default("medium"),
    title: varchar("title", { length: 240 }).notNull(),
    rationale: text("rationale").notNull(),
    evidence: jsonb("evidence")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    dueDate: date("due_date", { mode: "string" }),
    createdBy: optionalUserId("created_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("seo_recommendation_dedup").on(
      table.workspaceId,
      table.siteId,
      table.kind,
      table.url,
      table.title
    ),
    uniqueIndex("seo_recommendation_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    index("seo_recommendation_site_status").on(
      table.workspaceId,
      table.siteId,
      table.status,
      table.dueDate
    ),
  ]
);

export const videoProjects = pgTable(
  "video_projects",
  {
    id: id(),
    selfApproved: boolean("self_approved").default(false).notNull(),
    workspaceId: tenantId(),
    ownerId: userId("owner_id"),
    createdBy: userId("created_by"),
    reviewedBy: optionalUserId("reviewed_by"),
    title: varchar("title", { length: 240 }).notNull(),
    sourceContent: text("source_content").notNull(),
    aspectRatio: varchar("aspect_ratio", { length: 10 })
      .notNull()
      .default("9:16"),
    status: varchar("status", { length: 20 }).notNull().default("draft"),
    rightsStatus: varchar("rights_status", { length: 20 })
      .notNull()
      .default("unknown"),
    storyboard: jsonb("storyboard").$type<Record<string, unknown>>(),
    finalStorageKey: varchar("final_storage_key", { length: 512 }),
    finalChecksumSha256: varchar("final_checksum_sha256", { length: 64 }),
    finalContentType: varchar("final_content_type", { length: 120 }),
    finalSizeBytes: bigint("final_size_bytes", { mode: "number" }),
    finalDurationSeconds: numeric("final_duration_seconds", {
      precision: 10,
      scale: 3,
    }),
    finalRenderSpec:
      jsonb("final_render_spec").$type<Record<string, unknown>>(),
    finalCompletedBy: optionalUserId("final_completed_by"),
    finalCompletedAt: timestamp("final_completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    index("video_project_workspace").on(table.workspaceId, table.updatedAt),
  ]
);

export const videoProductionRuns = pgTable(
  "video_production_runs",
  {
    id: id(),
    workspaceId: tenantId(),
    projectId: bigint("project_id", { mode: "number" }).notNull(),
    requestedBy: userId("requested_by"),
    stage: varchar("stage", { length: 30 }).notNull(),
    provider: varchar("provider", { length: 80 }).notNull(),
    status: varchar("status", { length: 20 }).notNull(),
    input: jsonb("input").$type<Record<string, unknown>>().notNull(),
    output: jsonb("output").$type<Record<string, unknown>>(),
    externalRunId: varchar("external_run_id", { length: 255 }),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    storageKey: varchar("storage_key", { length: 512 }),
    error: text("error"),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("video_run_idempotency").on(
      table.workspaceId,
      table.idempotencyKey
    ),
    index("video_run_workspace_project").on(
      table.workspaceId,
      table.projectId,
      table.createdAt
    ),
  ]
);

export const prospects = pgTable(
  "prospects",
  {
    id: id(),
    workspaceId: tenantId(),
    ownerId: userId("owner_id"),
    fullName: varchar("full_name", { length: 240 }).notNull(),
    headline: text("headline"),
    profileUrl: varchar("profile_url", { length: 1000 }).notNull(),
    company: varchar("company", { length: 240 }),
    businessEmail: varchar("business_email", { length: 320 }),
    engagementType: varchar("engagement_type", { length: 30 }).notNull(),
    sourceUrl: varchar("source_url", { length: 1000 }).notNull(),
    permissionBasis: varchar("permission_basis", { length: 40 }).notNull(),
    status: varchar("status", { length: 20 }).notNull().default("researched"),
    provider: varchar("provider", { length: 80 }),
    enrichment: jsonb("enrichment").$type<Record<string, unknown>>(),
    enrichedAt: timestamp("enriched_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("prospect_workspace_profile").on(
      table.workspaceId,
      table.profileUrl
    ),
    index("prospect_workspace_owner").on(
      table.workspaceId,
      table.ownerId,
      table.status
    ),
  ]
);

export const outboundMessages = pgTable(
  "outbound_messages",
  {
    id: id(),
    selfApproved: boolean("self_approved").default(false).notNull(),
    workspaceId: tenantId(),
    prospectId: bigint("prospect_id", { mode: "number" }).notNull(),
    requestedBy: userId("requested_by"),
    reviewedBy: optionalUserId("reviewed_by"),
    subject: varchar("subject", { length: 300 }).notNull(),
    body: text("body").notNull(),
    status: varchar("status", { length: 20 }).notNull().default("draft"),
    provider: varchar("provider", { length: 80 }).notNull().default("resend"),
    externalMessageId: varchar("external_message_id", { length: 255 }),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    error: text("error"),
    createdAt: createdAt(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  table => [
    index("outbound_workspace_status").on(table.workspaceId, table.status),
  ]
);

export const decisionPolicies = pgTable(
  "decision_policies",
  {
    id: id(),
    workspaceId: tenantId(),
    useCase: varchar("use_case", { length: 40 }).notNull(),
    mode: varchar("mode", { length: 20 }).notNull().default("shadow"),
    model: varchar("model", { length: 160 }).notNull().default("jev-latest"),
    minConfidence: decimal("min_confidence", { precision: 5, scale: 4 })
      .notNull()
      .default("0.7000"),
    questionSetVersion: integer("question_set_version").notNull().default(1),
    enabled: boolean("enabled").notNull().default(true),
    config: jsonb("config")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("decision_policy_workspace_use_case").on(
      table.workspaceId,
      table.useCase
    ),
    index("decision_policy_workspace_enabled").on(
      table.workspaceId,
      table.enabled
    ),
  ]
);

export const decisionRuns = pgTable(
  "decision_runs",
  {
    id: id(),
    workspaceId: tenantId(),
    policyId: bigint("policy_id", { mode: "number" }).notNull(),
    requestedBy: userId("requested_by"),
    useCase: varchar("use_case", { length: 40 }).notNull(),
    subjectType: varchar("subject_type", { length: 40 }).notNull(),
    subjectId: varchar("subject_id", { length: 160 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    stateHash: varchar("state_hash", { length: 64 }).notNull(),
    status: varchar("status", { length: 20 }).notNull(),
    mode: varchar("mode", { length: 20 }).notNull(),
    requestedModel: varchar("requested_model", { length: 160 }).notNull(),
    resolvedModel: varchar("resolved_model", { length: 160 }),
    questionSetVersion: integer("question_set_version").notNull(),
    questionOrder: jsonb("question_order").$type<Record<string, string[]>>(),
    questionOrderHash: varchar("question_order_hash", { length: 64 }),
    minConfidence: decimal("min_confidence", {
      precision: 5,
      scale: 4,
    }).notNull(),
    answers: jsonb("answers").$type<Record<string, unknown>>(),
    recommendedRoute: varchar("recommended_route", { length: 80 }),
    confidence: decimal("confidence", { precision: 5, scale: 4 }),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    latencyMs: integer("latency_ms"),
    costUsd: decimal("cost_usd", { precision: 18, scale: 8 })
      .notNull()
      .default("0"),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    deterministicResult: jsonb("deterministic_result").$type<
      Record<string, unknown>
    >(),
    error: text("error"),
    reviewDisposition: varchar("review_disposition", { length: 20 })
      .notNull()
      .default("pending"),
    finalRoute: varchar("final_route", { length: 80 }),
    reviewNotes: text("review_notes"),
    reviewedBy: optionalUserId("reviewed_by"),
    createdAt: createdAt(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("decision_run_workspace_idempotency").on(
      table.workspaceId,
      table.idempotencyKey
    ),
    index("decision_run_workspace_created").on(
      table.workspaceId,
      table.createdAt
    ),
    index("decision_run_workspace_policy").on(
      table.workspaceId,
      table.policyId
    ),
    index("decision_run_workspace_review").on(
      table.workspaceId,
      table.reviewDisposition
    ),
  ]
);

export const serviceRequests = pgTable(
  "service_requests",
  {
    id: id(),
    workspaceId: tenantId(),
    decisionRunId: bigint("decision_run_id", { mode: "number" }),
    requestedBy: userId("requested_by"),
    requestText: text("request_text").notNull(),
    zone: varchar("zone", { length: 30 }).notNull(),
    requestedHours: decimal("requested_hours", {
      precision: 5,
      scale: 2,
    }).notNull(),
    urgent: boolean("urgent").notNull().default(false),
    serviceType: varchar("service_type", { length: 40 }),
    status: varchar("status", { length: 20 }).notNull(),
    quote: jsonb("quote").$type<Record<string, unknown>>(),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("service_request_workspace_idempotency").on(
      table.workspaceId,
      table.idempotencyKey
    ),
    index("service_request_workspace_created").on(
      table.workspaceId,
      table.createdAt
    ),
  ]
);

export const marketProfiles = pgTable(
  "market_profiles",
  {
    id: id(),
    workspaceId: tenantId(),
    countryCode: varchar("country_code", { length: 2 }).notNull(),
    domainId: varchar("domain_id", { length: 64 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    businessName: varchar("business_name", { length: 160 }).notNull(),
    location: varchar("location", { length: 160 }).notNull(),
    checklist: jsonb("checklist")
      .$type<Record<string, boolean>>()
      .notNull()
      .default({}),
    growthPlans: jsonb("growth_plans")
      .$type<Partial<Record<AdvertisingPlatform, DraftAdPlan>>>()
      .notNull()
      .default({}),
    liteMode: boolean("lite_mode").notNull().default(false),
    handoffTemplate: text("handoff_template"),
    status: varchar("status", { length: 20 })
      .$type<"active" | "paused">()
      .notNull()
      .default("active"),
    activatedAt: timestamp("activated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("market_profile_workspace_country_domain").on(
      table.workspaceId,
      table.countryCode,
      table.domainId
    ),
    index("market_profile_workspace_country").on(
      table.workspaceId,
      table.countryCode
    ),
  ]
);

export const offlineSales = pgTable(
  "offline_sales",
  {
    id: id(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
    campaignId: bigint("campaign_id", { mode: "number" }),
    saleReference: varchar("sale_reference", { length: 120 }).notNull(),
    saleDate: date("sale_date", { mode: "string" }).notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    paymentMethod: varchar("payment_method", { length: 20 })
      .$type<PaymentMethod>()
      .notNull(),
    paymentReference: varchar("payment_reference", { length: 160 }),
    customerReference: varchar("customer_reference", { length: 120 })
      .notNull()
      .default("not_recorded"),
    description: text("description").notNull().default(""),
    source: varchar("source", { length: 10 })
      .$type<"manual" | "csv" | "seed" | "stripe">()
      .notNull()
      .default("manual"),
    settlementStatus: varchar("settlement_status", { length: 20 })
      .$type<SettlementStatus>()
      .notNull()
      .default("pending"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("offline_sale_profile_reference").on(
      table.workspaceId,
      table.marketProfileId,
      table.saleReference
    ),
    uniqueIndex("offline_sale_profile_payment").on(
      table.workspaceId,
      table.marketProfileId,
      table.paymentReference
    ),
    index("offline_sale_profile_date").on(
      table.workspaceId,
      table.marketProfileId,
      table.saleDate
    ),
    index("offline_sale_payment_lookup").on(
      table.workspaceId,
      table.marketProfileId,
      table.paymentReference
    ),
  ]
);

export const paymentSettlements = pgTable(
  "payment_settlements",
  {
    id: id(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
    saleId: bigint("sale_id", { mode: "number" }),
    settlementReference: varchar("settlement_reference", {
      length: 120,
    }).notNull(),
    settlementDate: date("settlement_date", { mode: "string" }).notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    feeMinor: bigint("fee_minor", { mode: "number" }).notNull().default(0),
    currency: varchar("currency", { length: 3 }).notNull(),
    provider: varchar("provider", { length: 100 }).notNull(),
    paymentReference: varchar("payment_reference", { length: 160 }).notNull(),
    status: varchar("status", { length: 20 })
      .$type<PaymentSettlementStatus>()
      .notNull()
      .default("unmatched"),
    matchReason: text("match_reason"),
    source: varchar("source", { length: 10 })
      .$type<"csv" | "seed" | "stripe">()
      .notNull()
      .default("csv"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("payment_settlement_profile_reference").on(
      table.workspaceId,
      table.marketProfileId,
      table.settlementReference
    ),
    uniqueIndex("payment_settlement_profile_payment").on(
      table.workspaceId,
      table.marketProfileId,
      table.paymentReference
    ),
    uniqueIndex("payment_settlement_profile_sale").on(
      table.workspaceId,
      table.marketProfileId,
      table.saleId
    ),
    index("payment_settlement_profile_date").on(
      table.workspaceId,
      table.marketProfileId,
      table.settlementDate
    ),
    index("payment_settlement_profile_status").on(
      table.workspaceId,
      table.marketProfileId,
      table.status
    ),
  ]
);

export const customerHandoffs = pgTable(
  "customer_handoffs",
  {
    id: id(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
    createdBy: userId("created_by"),
    channel: varchar("channel", { length: 20 }).notNull().default("whatsapp"),
    customerName: varchar("customer_name", { length: 120 }).notNull(),
    phoneE164: varchar("phone_e164", { length: 16 }).notNull(),
    enquiryContext: text("enquiry_context").notNull(),
    message: text("message").notNull(),
    status: varchar("status", { length: 20 })
      .$type<"prepared" | "link_clicked">()
      .notNull()
      .default("prepared"),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    linkClickedAt: timestamp("link_clicked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("customer_handoff_workspace_idempotency").on(
      table.workspaceId,
      table.idempotencyKey
    ),
    index("customer_handoff_profile_created").on(
      table.workspaceId,
      table.marketProfileId,
      table.createdAt
    ),
  ]
);

export const commercialAgreements = pgTable(
  "commercial_agreements",
  {
    id: id(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
    version: integer("version").notNull(),
    status: varchar("status", { length: 20 })
      .$type<AgreementStatus>()
      .notNull()
      .default("draft"),
    feeBasisPoints: integer("fee_basis_points").notNull(),
    attributionWindowDays: integer("attribution_window_days").notNull(),
    eligibleChannels: jsonb("eligible_channels")
      .$type<RevenueChannel[]>()
      .notNull(),
    repeatPurchasesEligible: boolean("repeat_purchases_eligible")
      .notNull()
      .default(false),
    processingFeesReduceBase: boolean("processing_fees_reduce_base")
      .notNull()
      .default(false),
    refundWindowDays: integer("refund_window_days").notNull().default(0),
    partialPaymentRule: varchar("partial_payment_rule", { length: 30 })
      .$type<"full_collection_only">()
      .notNull()
      .default("full_collection_only"),
    currency: varchar("currency", { length: 3 }).notNull(),
    effectiveDate: date("effective_date", { mode: "string" }).notNull(),
    newCustomerDefinition: text("new_customer_definition").notNull(),
    eligibleRevenueDefinition: text("eligible_revenue_definition").notNull(),
    exclusions: text("exclusions").notNull(),
    invoiceTerms: text("invoice_terms").notNull(),
    disputeProcedure: text("dispute_procedure").notNull(),
    createdBy: userId("created_by"),
    acceptedBy: optionalUserId("accepted_by"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("commercial_agreement_workspace_profile_version").on(
      table.workspaceId,
      table.marketProfileId,
      table.version
    ),
    index("commercial_agreement_profile_status").on(
      table.workspaceId,
      table.marketProfileId,
      table.status
    ),
  ]
);

export const revenueReadiness = pgTable(
  "revenue_readiness",
  {
    id: id(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
    contributionPerSaleMinor: bigint("contribution_per_sale_minor", {
      mode: "number",
    }).notNull(),
    monthlyCapacitySales: integer("monthly_capacity_sales").notNull(),
    responseOwner: varchar("response_owner", { length: 160 }).notNull(),
    responseHours: varchar("response_hours", { length: 240 }).notNull(),
    expectedMonthlyEligibleRevenueMinor: bigint(
      "expected_monthly_eligible_revenue_minor",
      { mode: "number" }
    ).notNull(),
    monthlyOperatingCostMinor: bigint("monthly_operating_cost_minor", {
      mode: "number",
    }).notNull(),
    lawfulFulfilmentConfirmed: boolean("lawful_fulfilment_confirmed")
      .notNull()
      .default(false),
    accurateRecordsConfirmed: boolean("accurate_records_confirmed")
      .notNull()
      .default(false),
    mediaSpendSeparateConfirmed: boolean("media_spend_separate_confirmed")
      .notNull()
      .default(false),
    currency: varchar("currency", { length: 3 }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("revenue_readiness_workspace_profile").on(
      table.workspaceId,
      table.marketProfileId
    ),
  ]
);

export const revenueEnquiries = pgTable(
  "revenue_enquiries",
  {
    id: id(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
    agreementId: bigint("agreement_id", { mode: "number" }).notNull(),
    campaignId: bigint("campaign_id", { mode: "number" }),
    enquiryReference: varchar("enquiry_reference", { length: 120 }).notNull(),
    customerReference: varchar("customer_reference", { length: 120 }).notNull(),
    sourceChannel: varchar("source_channel", { length: 20 })
      .$type<RevenueChannel>()
      .notNull(),
    enquiryDate: date("enquiry_date", { mode: "string" }).notNull(),
    customerClass: varchar("customer_class", { length: 20 })
      .$type<CustomerClass>()
      .notNull()
      .default("unknown"),
    permissionBasis: varchar("permission_basis", { length: 40 }).notNull(),
    responseOwner: varchar("response_owner", { length: 160 }).notNull(),
    stage: varchar("stage", { length: 20 })
      .$type<EnquiryStage>()
      .notNull()
      .default("new"),
    qualificationNote: text("qualification_note").notNull().default(""),
    lostReason: text("lost_reason").notNull().default(""),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("revenue_enquiry_profile_reference").on(
      table.workspaceId,
      table.marketProfileId,
      table.enquiryReference
    ),
    index("revenue_enquiry_profile_date").on(
      table.workspaceId,
      table.marketProfileId,
      table.enquiryDate
    ),
    index("revenue_enquiry_customer").on(
      table.workspaceId,
      table.marketProfileId,
      table.customerReference,
      table.enquiryDate
    ),
  ]
);

export const revenueAssessments = pgTable(
  "revenue_assessments",
  {
    id: id(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
    agreementId: bigint("agreement_id", { mode: "number" }).notNull(),
    enquiryId: bigint("enquiry_id", { mode: "number" }),
    saleId: bigint("sale_id", { mode: "number" }).notNull(),
    settlementId: bigint("settlement_id", { mode: "number" }),
    cashCollectionConfirmed: boolean("cash_collection_confirmed")
      .notNull()
      .default(false),
    state: varchar("state", { length: 30 }).$type<AssessmentState>().notNull(),
    evidenceTier: varchar("evidence_tier", { length: 30 })
      .$type<EvidenceTier>()
      .notNull(),
    customerClass: varchar("customer_class", { length: 20 })
      .$type<CustomerClass>()
      .notNull(),
    grossMinor: bigint("gross_minor", { mode: "number" }).notNull(),
    processingFeeMinor: bigint("processing_fee_minor", { mode: "number" })
      .notNull()
      .default(0),
    adjustmentMinor: bigint("adjustment_minor", { mode: "number" })
      .notNull()
      .default(0),
    eligibleMinor: bigint("eligible_minor", { mode: "number" })
      .notNull()
      .default(0),
    feeMinor: bigint("fee_minor", { mode: "number" }).notNull().default(0),
    currency: varchar("currency", { length: 3 }).notNull(),
    reasonCodes: jsonb("reason_codes").$type<string[]>().notNull().default([]),
    explanation: text("explanation").notNull(),
    disputeReason: text("dispute_reason").notNull().default(""),
    disputedBy: optionalUserId("disputed_by"),
    disputedAt: timestamp("disputed_at", { withTimezone: true }),
    assessedBy: userId("assessed_by"),
    assessedAt: timestamp("assessed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("revenue_assessment_workspace_sale").on(
      table.workspaceId,
      table.saleId
    ),
    index("revenue_assessment_profile_state").on(
      table.workspaceId,
      table.marketProfileId,
      table.state
    ),
    index("revenue_assessment_enquiry").on(table.workspaceId, table.enquiryId),
  ]
);

export const revenueAdjustments = pgTable(
  "revenue_adjustments",
  {
    id: id(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
    assessmentId: bigint("assessment_id", { mode: "number" }).notNull(),
    type: varchar("type", { length: 20 }).$type<AdjustmentType>().notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    externalReference: varchar("external_reference", { length: 160 }).notNull(),
    occurredDate: date("occurred_date", { mode: "string" }).notNull(),
    note: text("note").notNull().default(""),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("revenue_adjustment_external_reference").on(
      table.workspaceId,
      table.assessmentId,
      table.type,
      table.externalReference
    ),
    index("revenue_adjustment_profile_date").on(
      table.workspaceId,
      table.marketProfileId,
      table.occurredDate
    ),
  ]
);

export const revenueStatements = pgTable(
  "revenue_statements",
  {
    id: id(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
    statementReference: varchar("statement_reference", {
      length: 120,
    }).notNull(),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    status: varchar("status", { length: 20 })
      .$type<"issued" | "partially_paid" | "disputed" | "paid" | "void">()
      .notNull()
      .default("issued"),
    eligibleMinor: bigint("eligible_minor", { mode: "number" }).notNull(),
    feeMinor: bigint("fee_minor", { mode: "number" }).notNull(),
    notes: text("notes").notNull().default(""),
    createdBy: userId("created_by"),
    issuedAt: timestamp("issued_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    dueAt: timestamp("due_at", { withTimezone: true }),
    collectionUpdatedAt: timestamp("collection_updated_at", {
      withTimezone: true,
    }),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("revenue_statement_workspace_reference").on(
      table.workspaceId,
      table.statementReference
    ),
    index("revenue_statement_profile_period").on(
      table.workspaceId,
      table.marketProfileId,
      table.periodStart,
      table.periodEnd
    ),
  ]
);

export const revenueStatementLines = pgTable(
  "revenue_statement_lines",
  {
    id: id(),
    workspaceId: tenantId(),
    statementId: bigint("statement_id", { mode: "number" }).notNull(),
    assessmentId: bigint("assessment_id", { mode: "number" }).notNull(),
    agreementVersion: integer("agreement_version").notNull(),
    saleReference: varchar("sale_reference", { length: 120 }).notNull(),
    direction: varchar("direction", { length: 10 })
      .$type<"charge" | "credit">()
      .notNull(),
    grossMinor: bigint("gross_minor", { mode: "number" }).notNull(),
    adjustmentMinor: bigint("adjustment_minor", { mode: "number" }).notNull(),
    eligibleMinor: bigint("eligible_minor", { mode: "number" }).notNull(),
    feeMinor: bigint("fee_minor", { mode: "number" }).notNull(),
    explanation: text("explanation").notNull(),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("revenue_statement_line_statement_assessment").on(
      table.workspaceId,
      table.statementId,
      table.assessmentId
    ),
    index("revenue_statement_line_assessment").on(
      table.workspaceId,
      table.assessmentId
    ),
  ]
);

export const conversionFeedback = pgTable(
  "conversion_feedback",
  {
    id: id(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
    assessmentId: bigint("assessment_id", { mode: "number" }).notNull(),
    provider: varchar("provider", { length: 20 })
      .$type<ConversionProvider>()
      .notNull(),
    conversionName: varchar("conversion_name", { length: 120 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    status: varchar("status", { length: 20 })
      .$type<"prepared" | "blocked" | "sending" | "accepted" | "failed">()
      .notNull(),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    providerAccepted: boolean("provider_accepted").notNull().default(false),
    blockedReason: text("blocked_reason").notNull().default(""),
    providerReference: varchar("provider_reference", { length: 255 }),
    responseEvidence:
      jsonb("response_evidence").$type<Record<string, unknown>>(),
    attemptedAt: timestamp("attempted_at", { withTimezone: true }),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
    reconciliationNote: text("reconciliation_note").notNull().default(""),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("conversion_feedback_provider_assessment_name").on(
      table.workspaceId,
      table.provider,
      table.assessmentId,
      table.conversionName
    ),
    uniqueIndex("conversion_feedback_workspace_idempotency").on(
      table.workspaceId,
      table.idempotencyKey
    ),
    index("conversion_feedback_profile").on(
      table.workspaceId,
      table.marketProfileId,
      table.createdAt
    ),
  ]
);

export const revenueExperiments = pgTable(
  "revenue_experiments",
  {
    id: id(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    hypothesis: text("hypothesis").notNull(),
    baselineDescription: text("baseline_description").notNull(),
    comparisonDescription: text("comparison_description").notNull(),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }).notNull(),
    stoppingRule: text("stopping_rule").notNull(),
    minimumEnquiriesPerGroup: integer("minimum_enquiries_per_group").notNull(),
    comparisonBasisPoints: integer("comparison_basis_points").notNull().default(5000),
    baselineEnquiries: integer("baseline_enquiries").notNull().default(0),
    comparisonEnquiries: integer("comparison_enquiries").notNull().default(0),
    baselineSales: integer("baseline_sales").notNull().default(0),
    comparisonSales: integer("comparison_sales").notNull().default(0),
    controlledDesignConfirmed: boolean("controlled_design_confirmed")
      .notNull()
      .default(false),
    status: varchar("status", { length: 30 })
      .$type<ExperimentStatus>()
      .notNull()
      .default("draft"),
    conclusion: varchar("conclusion", { length: 40 })
      .$type<ExperimentConclusion>()
      .notNull()
      .default("not_evaluated"),
    resultNote: text("result_note").notNull().default(""),
    diagnostics: jsonb("diagnostics").$type<Record<string, unknown>>(),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    index("revenue_experiment_profile").on(
      table.workspaceId,
      table.marketProfileId,
      table.startDate
    ),
  ]
);

export const revenueExperimentAssignments = pgTable(
  "revenue_experiment_assignments",
  {
    id: id(),
    workspaceId: tenantId(),
    experimentId: bigint("experiment_id", { mode: "number" }).notNull(),
    subjectHash: varchar("subject_hash", { length: 64 }).notNull(),
    variant: varchar("variant", { length: 20 }).$type<"baseline" | "comparison">().notNull(),
    allocationHash: varchar("allocation_hash", { length: 64 }).notNull(),
    comparisonBasisPoints: integer("comparison_basis_points").notNull(),
    assignedBy: userId("assigned_by"),
    firstExposedAt: timestamp("first_exposed_at", { withTimezone: true }),
    lastExposedAt: timestamp("last_exposed_at", { withTimezone: true }),
    exposureCount: integer("exposure_count").notNull().default(0),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("revenue_experiment_assignment_subject").on(table.workspaceId, table.experimentId, table.subjectHash),
    uniqueIndex("revenue_experiment_assignment_experiment_id").on(table.workspaceId, table.experimentId, table.id),
    index("revenue_experiment_assignment_variant").on(table.workspaceId, table.experimentId, table.variant),
  ],
);

export const revenueExperimentExposures = pgTable(
  "revenue_experiment_exposures",
  {
    id: id(),
    workspaceId: tenantId(),
    experimentId: bigint("experiment_id", { mode: "number" }).notNull(),
    assignmentId: bigint("assignment_id", { mode: "number" }).notNull(),
    eventKeyHash: varchar("event_key_hash", { length: 64 }).notNull(),
    evidenceHash: varchar("evidence_hash", { length: 64 }).notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    recordedBy: userId("recorded_by"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("revenue_experiment_exposure_event").on(table.workspaceId, table.experimentId, table.eventKeyHash),
    uniqueIndex("revenue_experiment_exposure_workspace_id").on(table.workspaceId, table.id),
    index("revenue_experiment_exposure_time").on(table.workspaceId, table.experimentId, table.occurredAt),
  ],
);

export type SeoMetricDaily = typeof seoMetricsDaily.$inferSelect;
export type SeoProject = typeof seoProjects.$inferSelect;
export type VideoProject = typeof videoProjects.$inferSelect;
export type Prospect = typeof prospects.$inferSelect;
export type OutboundMessage = typeof outboundMessages.$inferSelect;
export type DecisionPolicy = typeof decisionPolicies.$inferSelect;
export type DecisionRun = typeof decisionRuns.$inferSelect;
export type ServiceRequest = typeof serviceRequests.$inferSelect;
export type MarketProfile = typeof marketProfiles.$inferSelect;
export type OfflineSale = typeof offlineSales.$inferSelect;
export type PaymentSettlement = typeof paymentSettlements.$inferSelect;
export type CustomerHandoff = typeof customerHandoffs.$inferSelect;
export type CommercialAgreement = typeof commercialAgreements.$inferSelect;
export type RevenueReadiness = typeof revenueReadiness.$inferSelect;
export type RevenueEnquiry = typeof revenueEnquiries.$inferSelect;
export type RevenueAssessment = typeof revenueAssessments.$inferSelect;
export type RevenueAdjustment = typeof revenueAdjustments.$inferSelect;
export type RevenueStatement = typeof revenueStatements.$inferSelect;
export type RevenueStatementLine = typeof revenueStatementLines.$inferSelect;
export type ConversionFeedback = typeof conversionFeedback.$inferSelect;
export type RevenueExperiment = typeof revenueExperiments.$inferSelect;

// Tenant-owned connectivity and durable automation. Credential plaintext never crosses this boundary.
export const tenantCredentials = pgTable(
  "tenant_credentials",
  {
    id: id(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    ciphertext: text("ciphertext").notNull(),
    keyVersion: integer("key_version").notNull(),
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("tenant_credential_workspace_connection").on(
      table.workspaceId,
      table.connectionId
    ),
    uniqueIndex("tenant_credential_workspace_id").on(
      table.workspaceId,
      table.id
    ),
  ]
);

export const oauthGrants = pgTable(
  "oauth_grants",
  {
    id: id(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    stateHash: varchar("state_hash", { length: 64 }).notNull().unique(),
    codeVerifierCiphertext: text("code_verifier_ciphertext"),
    returnPath: varchar("return_path", { length: 160 })
      .notNull()
      .default("/operations"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("oauth_grant_workspace_id").on(table.workspaceId, table.id),
    index("oauth_grant_workspace_expiry").on(
      table.workspaceId,
      table.expiresAt
    ),
  ]
);

export const connectorDeadLetters = pgTable(
  "connector_dead_letters",
  {
    id: id(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    syncRunId: bigint("sync_run_id", { mode: "number" }),
    externalReference: varchar("external_reference", { length: 255 }),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    reason: text("reason").notNull(),
    status: varchar("status", { length: 20 })
      .$type<"open" | "resolved" | "replayed">()
      .notNull()
      .default("open"),
    createdAt: createdAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("connector_dead_letter_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    index("connector_dead_letter_workspace_status").on(
      table.workspaceId,
      table.status,
      table.createdAt
    ),
  ]
);

export const automationRuns = pgTable(
  "automation_runs",
  {
    id: id(),
    workspaceId: tenantId(),
    jobId: bigint("job_id", { mode: "number" }).notNull(),
    kind: varchar("kind", { length: 40 })
      .$type<
        | "performance_snapshot"
        | "warehouse_sync"
        | "creative_review"
        | "seo_audit"
        | "performance_report"
        | "intelligence_observation"
      >()
      .notNull(),
    status: varchar("status", { length: 20 })
      .$type<"running" | "completed" | "failed" | "blocked">()
      .notNull()
      .default("running"),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    attempt: integer("attempt").notNull().default(1),
    output: jsonb("output").$type<Record<string, unknown>>(),
    errorCode: varchar("error_code", { length: 80 }),
    message: text("message"),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("automation_run_workspace_idempotency").on(
      table.workspaceId,
      table.idempotencyKey
    ),
    uniqueIndex("automation_run_workspace_id").on(table.workspaceId, table.id),
    index("automation_run_workspace_started").on(
      table.workspaceId,
      table.startedAt
    ),
    index("automation_run_job_started").on(
      table.workspaceId,
      table.jobId,
      table.startedAt
    ),
  ]
);

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    workspaceId: tenantId(),
    recipientUserId: optionalUserId("recipient_user_id"),
    severity: varchar("severity", { length: 20 })
      .$type<"info" | "warning" | "error">()
      .notNull(),
    category: varchar("category", { length: 40 }).notNull(),
    title: varchar("title", { length: 180 }).notNull(),
    body: text("body").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("notification_workspace_id").on(table.workspaceId, table.id),
    index("notification_workspace_unread").on(
      table.workspaceId,
      table.readAt,
      table.createdAt
    ),
  ]
);

export const reportRuns = pgTable(
  "report_runs",
  {
    id: id(),
    workspaceId: tenantId(),
    jobId: bigint("job_id", { mode: "number" }).notNull(),
    automationRunId: bigint("automation_run_id", { mode: "number" }),
    reportType: varchar("report_type", { length: 40 }).$type<"performance_revenue">().notNull().default("performance_revenue"),
    status: varchar("status", { length: 20 }).$type<"generating" | "ready" | "failed">().notNull().default("generating"),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    freshnessStatus: varchar("freshness_status", { length: 30 }).$type<"no_source_data" | "current" | "stale">().notNull().default("no_source_data"),
    freshnessCutoffAt: timestamp("freshness_cutoff_at", { withTimezone: true }).notNull(),
    sourceSummary: jsonb("source_summary").$type<Record<string, unknown>>().notNull().default({}),
    objectKey: varchar("object_key", { length: 512 }),
    fileName: varchar("file_name", { length: 240 }),
    sha256: varchar("sha256", { length: 64 }),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    contentType: varchar("content_type", { length: 80 }),
    storageCallMade: boolean("storage_call_made").notNull().default(false),
    storageVerified: boolean("storage_verified").notNull().default(false),
    generatedBy: optionalUserId("generated_by"),
    errorCode: varchar("error_code", { length: 80 }),
    errorMessage: text("error_message"),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("report_run_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("report_run_workspace_job_id").on(table.workspaceId, table.jobId, table.id),
    uniqueIndex("report_run_workspace_automation").on(table.workspaceId, table.automationRunId),
    index("report_run_workspace_created").on(table.workspaceId, table.createdAt),
    index("report_run_workspace_freshness").on(table.workspaceId, table.freshnessStatus, table.createdAt),
  ],
);

export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    id: id(),
    workspaceId: tenantId(),
    userId: userId(),
    reportReadyInApp: boolean("report_ready_in_app").notNull().default(true),
    reportReadyEmail: boolean("report_ready_email").notNull().default(false),
    freshnessInApp: boolean("freshness_in_app").notNull().default(true),
    deliveryFailureInApp: boolean("delivery_failure_in_app").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("notification_preference_workspace_user").on(table.workspaceId, table.userId),
    uniqueIndex("notification_preference_workspace_id").on(table.workspaceId, table.id),
  ],
);

export const reportDeliveries = pgTable(
  "report_deliveries",
  {
    id: id(),
    workspaceId: tenantId(),
    reportRunId: bigint("report_run_id", { mode: "number" }).notNull(),
    recipientUserId: bigint("recipient_user_id", { mode: "number" }).notNull(),
    channel: varchar("channel", { length: 20 }).$type<"in_app" | "email">().notNull(),
    provider: varchar("provider", { length: 20 }).$type<"local" | "resend">().notNull(),
    status: varchar("status", { length: 20 }).$type<"pending" | "recorded" | "blocked" | "accepted" | "failed">().notNull().default("pending"),
    notificationId: bigint("notification_id", { mode: "number" }),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    externalId: varchar("external_id", { length: 255 }),
    detail: text("detail").notNull(),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("report_delivery_once").on(table.workspaceId, table.reportRunId, table.recipientUserId, table.channel),
    uniqueIndex("report_delivery_workspace_id").on(table.workspaceId, table.id),
    index("report_delivery_workspace_created").on(table.workspaceId, table.createdAt),
  ],
);

export type TenantCredential = typeof tenantCredentials.$inferSelect;
export type OauthGrant = typeof oauthGrants.$inferSelect;
export type ConnectorDeadLetter = typeof connectorDeadLetters.$inferSelect;
export type AutomationRun = typeof automationRuns.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type ReportRuns = typeof reportRuns.$inferSelect;
export type NotificationPreferences = typeof notificationPreferences.$inferSelect;
export type ReportDeliveries = typeof reportDeliveries.$inferSelect;

export const connectorRecords = pgTable(
  "connector_records",
  {
    id: id(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    syncRunId: bigint("sync_run_id", { mode: "number" }),
    recordKind: varchar("record_kind", { length: 80 }).notNull(),
    externalId: varchar("external_id", { length: 255 }).notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    sourceCreatedAt: timestamp("source_created_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("connector_record_workspace_connection_kind_external").on(
      table.workspaceId,
      table.connectionId,
      table.recordKind,
      table.externalId
    ),
    uniqueIndex("connector_record_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    index("connector_record_workspace_kind").on(
      table.workspaceId,
      table.recordKind,
      table.sourceCreatedAt
    ),
  ]
);
export type ConnectorRecord = typeof connectorRecords.$inferSelect;

// Acquisition-to-enquiry evidence and response operations.
export const campaignDeployments = pgTable(
  "campaign_deployments",
  {
    id: id(),
    selfApproved: boolean("self_approved").default(false).notNull(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    creativeId: bigint("creative_id", { mode: "number" }),
    requestedBy: userId("requested_by"),
    approvedBy: optionalUserId("approved_by"),
    provider: varchar("provider", { length: 20 })
      .$type<"meta" | "google_ads">()
      .notNull(),
    planHash: varchar("plan_hash", { length: 64 }).notNull(),
    plan: jsonb("plan").$type<Record<string, unknown>>().notNull(),
    creativeHash: varchar("creative_hash", { length: 64 }),
    creativeSnapshot: jsonb("creative_snapshot").$type<Record<string, unknown>>(),
    providerResources: jsonb("provider_resources").$type<Record<string, unknown>>(),
    attemptCount: integer("attempt_count").notNull().default(0),
    status: varchar("status", { length: 30 })
      .$type<
        | "waiting_review"
        | "executing"
        | "accepted"
        | "failed"
        | "blocked"
        | "verified"
        | "cancelled"
      >()
      .notNull()
      .default("waiting_review"),
    externalCampaignId: varchar("external_campaign_id", { length: 255 }),
    providerRequestId: varchar("provider_request_id", { length: 255 }),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    verificationEvidence: jsonb("verification_evidence").$type<
      Record<string, unknown>
    >(),
    failureReason: text("failure_reason"),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    createdAt: createdAt(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("campaign_deployment_workspace_idempotency").on(
      table.workspaceId,
      table.idempotencyKey
    ),
    uniqueIndex("campaign_deployment_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    index("campaign_deployment_workspace_status").on(
      table.workspaceId,
      table.status,
      table.createdAt
    ),
    index("campaign_deployment_workspace_creative").on(
      table.workspaceId,
      table.creativeId
    ),
  ]
);

export const leadForms = pgTable(
  "lead_forms",
  {
    id: id(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }),
    name: varchar("name", { length: 180 }).notNull(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    allowedOrigins: jsonb("allowed_origins").$type<string[]>().notNull(),
    active: boolean("active").notNull().default(true),
    responseSlaMinutes: integer("response_sla_minutes").notNull().default(60),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("lead_form_workspace_name").on(table.workspaceId, table.name),
    uniqueIndex("lead_form_workspace_id").on(table.workspaceId, table.id),
  ]
);

export const touchpoints = pgTable(
  "touchpoints",
  {
    id: id(),
    workspaceId: tenantId(),
    leadFormId: bigint("lead_form_id", { mode: "number" }).notNull(),
    campaignId: bigint("campaign_id", { mode: "number" }),
    anonymousKey: varchar("anonymous_key", { length: 80 }).notNull(),
    sessionKey: varchar("session_key", { length: 80 }).notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    landingPath: varchar("landing_path", { length: 1000 }).notNull(),
    referrerHost: varchar("referrer_host", { length: 255 }),
    utmSource: varchar("utm_source", { length: 120 }),
    utmMedium: varchar("utm_medium", { length: 120 }),
    utmCampaign: varchar("utm_campaign", { length: 180 }),
    utmContent: varchar("utm_content", { length: 180 }),
    utmTerm: varchar("utm_term", { length: 180 }),
    clickIds: jsonb("click_ids")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    consentBasis: varchar("consent_basis", { length: 20 }).notNull(),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("touchpoint_workspace_form_identity_time").on(
      table.workspaceId,
      table.leadFormId,
      table.anonymousKey,
      table.sessionKey,
      table.occurredAt
    ),
    uniqueIndex("touchpoint_workspace_id").on(table.workspaceId, table.id),
    index("touchpoint_workspace_occurred").on(
      table.workspaceId,
      table.occurredAt
    ),
  ]
);

export const crmLeads = pgTable(
  "crm_leads",
  {
    id: id(),
    workspaceId: tenantId(),
    leadFormId: bigint("lead_form_id", { mode: "number" }),
    marketProfileId: bigint("market_profile_id", { mode: "number" }),
    campaignId: bigint("campaign_id", { mode: "number" }),
    touchpointId: bigint("touchpoint_id", { mode: "number" }),
    revenueEnquiryId: bigint("revenue_enquiry_id", { mode: "number" }),
    leadReference: varchar("lead_reference", { length: 120 }).notNull(),
    customerName: varchar("customer_name", { length: 160 }).notNull(),
    email: varchar("email", { length: 320 }),
    phoneE164: varchar("phone_e164", { length: 16 }),
    contactHash: varchar("contact_hash", { length: 64 }).notNull(),
    message: text("message").notNull().default(""),
    sourceChannel: varchar("source_channel", { length: 20 })
      .$type<
        | "meta"
        | "google"
        | "tiktok"
        | "linkedin"
        | "email"
        | "organic"
        | "offline"
        | "other"
      >()
      .notNull(),
    consentBasis: varchar("consent_basis", { length: 40 })
      .$type<"explicit_consent" | "existing_customer" | "legitimate_interest">()
      .notNull(),
    consentNote: text("consent_note").notNull(),
    stage: varchar("stage", { length: 20 })
      .$type<
        "new" | "contacted" | "qualified" | "appointment" | "won" | "lost"
      >()
      .notNull()
      .default("new"),
    assignedTo: optionalUserId("assigned_to"),
    responseSlaDueAt: timestamp("response_sla_due_at", {
      withTimezone: true,
    }).notNull(),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    nextFollowUpAt: timestamp("next_follow_up_at", { withTimezone: true }),
    lostReason: text("lost_reason").notNull().default(""),
    submissionHash: varchar("submission_hash", { length: 64 }).notNull(),
    // Concierge Engine hand-off (migration 0033).
    conciergeStatus: varchar("concierge_status", { length: 12 })
      .$type<"not_sent" | "sent" | "failed">()
      .notNull()
      .default("not_sent"),
    conciergeLeadId: varchar("concierge_lead_id", { length: 80 }),
    conciergeError: varchar("concierge_error", { length: 300 }),
    conciergeAttempts: integer("concierge_attempts").notNull().default(0),
    conciergeSentAt: timestamp("concierge_sent_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("crm_lead_workspace_reference").on(
      table.workspaceId,
      table.leadReference
    ),
    uniqueIndex("crm_lead_workspace_submission").on(
      table.workspaceId,
      table.submissionHash
    ),
    uniqueIndex("crm_lead_workspace_id").on(table.workspaceId, table.id),
    index("crm_lead_workspace_pipeline").on(
      table.workspaceId,
      table.stage,
      table.createdAt
    ),
  ]
);

/** One Concierge Engine API key per workspace, sealed (migration 0033). */
export const conciergeLinks = pgTable("concierge_links", {
  id: id(),
  workspaceId: tenantId(),
  apiKeyCiphertext: text("api_key_ciphertext").notNull(),
  keyVersion: integer("key_version").notNull(),
  keyHint: varchar("key_hint", { length: 16 }).notNull(),
  active: boolean("active").notNull().default(true),
  createdBy: bigint("created_by", { mode: "number" }).notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, table => [uniqueIndex("concierge_links_workspace_id_key").on(table.workspaceId)]);

export const crmActivities = pgTable(
  "crm_activities",
  {
    id: id(),
    workspaceId: tenantId(),
    leadId: bigint("lead_id", { mode: "number" }).notNull(),
    actorId: optionalUserId("actor_id"),
    kind: varchar("kind", { length: 20 })
      .$type<"note" | "call" | "email" | "task" | "appointment" | "status">()
      .notNull(),
    body: text("body").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("crm_activity_workspace_id").on(table.workspaceId, table.id),
    index("crm_activity_lead_created").on(
      table.workspaceId,
      table.leadId,
      table.createdAt
    ),
  ]
);

export const publicFormRequests = pgTable(
  "public_form_requests",
  {
    id: id(),
    workspaceId: tenantId(),
    leadFormId: bigint("lead_form_id", { mode: "number" }).notNull(),
    ipHash: varchar("ip_hash", { length: 64 }).notNull(),
    submissionHash: varchar("submission_hash", { length: 64 }).notNull(),
    requestKind: varchar("request_kind", { length: 20 })
      .$type<"lead" | "touchpoint">()
      .notNull()
      .default("lead"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("public_form_request_workspace_form_submission").on(
      table.workspaceId,
      table.leadFormId,
      table.requestKind,
      table.submissionHash
    ),
    uniqueIndex("public_form_request_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    index("public_form_request_rate").on(
      table.leadFormId,
      table.ipHash,
      table.createdAt
    ),
  ]
);

export type CampaignDeployment = typeof campaignDeployments.$inferSelect;
export type LeadForm = typeof leadForms.$inferSelect;
export type Touchpoint = typeof touchpoints.$inferSelect;
export type CrmLead = typeof crmLeads.$inferSelect;
export type CrmActivity = typeof crmActivities.$inferSelect;

// Revenue closure: provider request evidence is distinct from verified collection.
export const statementPaymentLinks = pgTable(
  "statement_payment_links",
  {
    id: id(),
    workspaceId: tenantId(),
    statementId: bigint("statement_id", { mode: "number" }).notNull(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    externalSessionId: varchar("external_session_id", { length: 255 }),
    paymentUrl: text("payment_url"),
    status: varchar("status", { length: 20 })
      .$type<"accepted" | "completed" | "failed">()
      .notNull(),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    failureReason: text("failure_reason").notNull().default(""),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("statement_payment_link_workspace_idempotency").on(
      table.workspaceId,
      table.idempotencyKey
    ),
    uniqueIndex("statement_payment_link_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    index("statement_payment_link_statement").on(
      table.workspaceId,
      table.statementId,
      table.createdAt
    ),
  ]
);

export const statementDeliveries = pgTable(
  "statement_deliveries",
  {
    id: id(),
    workspaceId: tenantId(),
    statementId: bigint("statement_id", { mode: "number" }).notNull(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    kind: varchar("kind", { length: 20 })
      .$type<"invoice" | "dunning" | "receipt">()
      .notNull(),
    recipient: varchar("recipient", { length: 320 }).notNull(),
    providerMessageId: varchar("provider_message_id", { length: 255 }),
    status: varchar("status", { length: 20 })
      .$type<"accepted" | "failed">()
      .notNull(),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    failureReason: text("failure_reason").notNull().default(""),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("statement_delivery_workspace_idempotency").on(
      table.workspaceId,
      table.idempotencyKey
    ),
    uniqueIndex("statement_delivery_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    index("statement_delivery_statement").on(
      table.workspaceId,
      table.statementId,
      table.createdAt
    ),
  ]
);

export const statementCollections = pgTable(
  "statement_collections",
  {
    id: id(),
    workspaceId: tenantId(),
    statementId: bigint("statement_id", { mode: "number" }).notNull(),
    connectorRecordId: bigint("connector_record_id", {
      mode: "number",
    }).notNull(),
    externalPaymentId: varchar("external_payment_id", {
      length: 255,
    }).notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    collectedAt: timestamp("collected_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("statement_collection_workspace_record").on(
      table.workspaceId,
      table.connectorRecordId
    ),
    uniqueIndex("statement_collection_workspace_statement_payment").on(
      table.workspaceId,
      table.statementId,
      table.externalPaymentId
    ),
    uniqueIndex("statement_collection_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    index("statement_collection_statement").on(
      table.workspaceId,
      table.statementId,
      table.collectedAt
    ),
  ]
);

export type StatementPaymentLink = typeof statementPaymentLinks.$inferSelect;
export type StatementDelivery = typeof statementDeliveries.$inferSelect;
export type StatementCollection = typeof statementCollections.$inferSelect;

// Workspace access lifecycle and explicitly mapped two-way CRM evidence.
export const workspaceInvitations = pgTable(
  "workspace_invitations",
  {
    id: id(),
    workspaceId: tenantId(),
    email: varchar("email", { length: 320 }).notNull(),
    role: varchar("role", { length: 20 })
      .$type<"admin" | "marketer" | "analyst" | "viewer">()
      .notNull(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    invitedBy: userId("invited_by"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedBy: optionalUserId("accepted_by"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("workspace_invitation_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    index("workspace_invitation_pending").on(
      table.workspaceId,
      table.email,
      table.expiresAt
    ),
  ]
);

export const crmProviderLinks = pgTable(
  "crm_provider_links",
  {
    id: id(),
    workspaceId: tenantId(),
    leadId: bigint("lead_id", { mode: "number" }).notNull(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    provider: varchar("provider", { length: 20 })
      .$type<"hubspot">()
      .notNull()
      .default("hubspot"),
    externalId: varchar("external_id", { length: 255 }).notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    externalUpdatedAt: timestamp("external_updated_at", { withTimezone: true }),
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),
    lastOutboundAt: timestamp("last_outbound_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("crm_provider_link_connection_external").on(
      table.workspaceId,
      table.connectionId,
      table.externalId
    ),
    uniqueIndex("crm_provider_link_lead_connection").on(
      table.workspaceId,
      table.leadId,
      table.connectionId
    ),
    uniqueIndex("crm_provider_link_workspace_id").on(
      table.workspaceId,
      table.id
    ),
  ]
);

export const crmSyncOperations = pgTable(
  "crm_sync_operations",
  {
    id: id(),
    workspaceId: tenantId(),
    leadId: bigint("lead_id", { mode: "number" }).notNull(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    direction: varchar("direction", { length: 20 })
      .$type<"outbound">()
      .notNull(),
    status: varchar("status", { length: 20 })
      .$type<"running" | "accepted" | "failed" | "blocked">()
      .notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    providerAccepted: boolean("provider_accepted").notNull().default(false),
    externalId: varchar("external_id", { length: 255 }),
    failureReason: text("failure_reason").notNull().default(""),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("crm_sync_operation_workspace_idempotency").on(
      table.workspaceId,
      table.connectionId,
      table.idempotencyKey
    ),
    uniqueIndex("crm_sync_operation_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    index("crm_sync_operation_workspace_lead").on(
      table.workspaceId,
      table.leadId,
      table.createdAt
    ),
  ]
);

export type WorkspaceInvitation = typeof workspaceInvitations.$inferSelect;
export type CrmProviderLink = typeof crmProviderLinks.$inferSelect;
export type CrmSyncOperation = typeof crmSyncOperations.$inferSelect;

// Permissioned messaging, throttled execution, and signed delivery evidence.
export const messagingContacts = pgTable(
  "messaging_contacts",
  {
    id: id(),
    workspaceId: tenantId(),
    fullName: varchar("full_name", { length: 240 }).notNull(),
    email: varchar("email", { length: 320 }),
    phoneE164: varchar("phone_e164", { length: 20 }),
    emailConsentAt: timestamp("email_consent_at", { withTimezone: true }),
    emailConsentSource: text("email_consent_source").notNull().default(""),
    whatsappOptInAt: timestamp("whatsapp_opt_in_at", { withTimezone: true }),
    whatsappOptInSource: text("whatsapp_opt_in_source").notNull().default(""),
    status: varchar("status", { length: 20 }).notNull().default("active"),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("messaging_contact_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    uniqueIndex("messaging_contacts_workspace_id_email_key").on(
      table.workspaceId,
      table.email
    ),
    uniqueIndex("messaging_contacts_workspace_id_phone_e164_key").on(
      table.workspaceId,
      table.phoneE164
    ),
    index("messaging_contact_workspace_status").on(
      table.workspaceId,
      table.status,
      table.updatedAt
    ),
  ]
);

export const messagingLists = pgTable(
  "messaging_lists",
  {
    id: id(),
    workspaceId: tenantId(),
    name: varchar("name", { length: 180 }).notNull(),
    description: text("description").notNull().default(""),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("messaging_list_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("messaging_lists_workspace_id_name_key").on(
      table.workspaceId,
      table.name
    ),
  ]
);

export const messagingListMembers = pgTable(
  "messaging_list_members",
  {
    id: id(),
    workspaceId: tenantId(),
    listId: bigint("list_id", { mode: "number" }).notNull(),
    contactId: bigint("contact_id", { mode: "number" }).notNull(),
    addedBy: userId("added_by"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("messaging_list_member_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    uniqueIndex(
      "messaging_list_members_workspace_id_list_id_contact_id_key"
    ).on(table.workspaceId, table.listId, table.contactId),
    index("messaging_list_member_contact").on(
      table.workspaceId,
      table.contactId
    ),
  ]
);

export const messagingSegments = pgTable(
  "messaging_segments",
  {
    id: id(),
    workspaceId: tenantId(),
    name: varchar("name", { length: 180 }).notNull(),
    channel: varchar("channel", { length: 20 })
      .$type<"email" | "whatsapp">()
      .notNull(),
    definition: jsonb("definition")
      .$type<{ listIds?: number[] }>()
      .notNull()
      .default({}),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("messaging_segment_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    uniqueIndex("messaging_segments_workspace_id_name_key").on(
      table.workspaceId,
      table.name
    ),
  ]
);

export const messagingTemplates = pgTable(
  "messaging_templates",
  {
    id: id(),
    workspaceId: tenantId(),
    channel: varchar("channel", { length: 20 })
      .$type<"email" | "whatsapp">()
      .notNull(),
    name: varchar("name", { length: 180 }).notNull(),
    subject: varchar("subject", { length: 300 }).notNull().default(""),
    body: text("body").notNull(),
    providerTemplateName: varchar("provider_template_name", { length: 255 })
      .notNull()
      .default(""),
    languageCode: varchar("language_code", { length: 20 })
      .notNull()
      .default("en_US"),
    providerCategory: varchar("provider_category", { length: 20 })
      .notNull()
      .default("marketing"),
    providerStatus: varchar("provider_status", { length: 20 })
      .notNull()
      .default("not_applicable"),
    providerStatusEvidence: text("provider_status_evidence")
      .notNull()
      .default(""),
    providerConfig: jsonb("provider_config")
      .$type<{ bodyParameters?: string[] }>()
      .notNull()
      .default({}),
    status: varchar("status", { length: 20 }).notNull().default("draft"),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("messaging_template_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    uniqueIndex("messaging_templates_workspace_id_channel_name_key").on(
      table.workspaceId,
      table.channel,
      table.name
    ),
  ]
);

export const messagingCampaigns = pgTable(
  "messaging_campaigns",
  {
    id: id(),
    selfApproved: boolean("self_approved").default(false).notNull(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    templateId: bigint("template_id", { mode: "number" }).notNull(),
    segmentId: bigint("segment_id", { mode: "number" }).notNull(),
    name: varchar("name", { length: 180 }).notNull(),
    channel: varchar("channel", { length: 20 })
      .$type<"email" | "whatsapp">()
      .notNull(),
    status: varchar("status", { length: 20 }).notNull().default("draft"),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    throttlePerMinute: integer("throttle_per_minute").notNull().default(20),
    createdBy: userId("created_by"),
    approvedBy: optionalUserId("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    preparedAt: timestamp("prepared_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    failureReason: text("failure_reason").notNull().default(""),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("messaging_campaign_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    uniqueIndex("messaging_campaigns_workspace_id_name_key").on(
      table.workspaceId,
      table.name
    ),
    index("messaging_campaign_workspace_status").on(
      table.workspaceId,
      table.status,
      table.scheduledFor
    ),
  ]
);

export const messagingSequences = pgTable(
  "messaging_sequences",
  {
    id: id(),
    selfApproved: boolean("self_approved").default(false).notNull(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    name: varchar("name", { length: 180 }).notNull(),
    channel: varchar("channel", { length: 20 })
      .$type<"email" | "whatsapp">()
      .notNull(),
    status: varchar("status", { length: 20 }).notNull().default("draft"),
    throttlePerMinute: integer("throttle_per_minute").notNull().default(10),
    createdBy: userId("created_by"),
    approvedBy: optionalUserId("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("messaging_sequence_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    uniqueIndex("messaging_sequences_workspace_id_name_key").on(
      table.workspaceId,
      table.name
    ),
  ]
);

export const messagingSequenceSteps = pgTable(
  "messaging_sequence_steps",
  {
    id: id(),
    workspaceId: tenantId(),
    sequenceId: bigint("sequence_id", { mode: "number" }).notNull(),
    templateId: bigint("template_id", { mode: "number" }).notNull(),
    position: integer("position").notNull(),
    delayMinutes: integer("delay_minutes").notNull().default(0),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("messaging_sequence_step_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    uniqueIndex(
      "messaging_sequence_steps_workspace_id_sequence_id_position_key"
    ).on(table.workspaceId, table.sequenceId, table.position),
  ]
);

export const messagingDeliveries = pgTable(
  "messaging_deliveries",
  {
    id: id(),
    workspaceId: tenantId(),
    campaignId: bigint("campaign_id", { mode: "number" }),
    sequenceStepId: bigint("sequence_step_id", { mode: "number" }),
    contactId: bigint("contact_id", { mode: "number" }).notNull(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    templateId: bigint("template_id", { mode: "number" }).notNull(),
    requestedBy: userId("requested_by"),
    provider: varchar("provider", { length: 20 })
      .$type<"resend" | "whatsapp">()
      .notNull(),
    status: varchar("status", { length: 20 }).notNull().default("queued"),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    externalMessageId: varchar("external_message_id", { length: 255 }),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    providerAccepted: boolean("provider_accepted").notNull().default(false),
    attemptCount: integer("attempt_count").notNull().default(0),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    lastEventAt: timestamp("last_event_at", { withTimezone: true }),
    error: text("error").notNull().default(""),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("messaging_delivery_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    uniqueIndex("messaging_deliveries_workspace_id_idempotency_key_key").on(
      table.workspaceId,
      table.idempotencyKey
    ),
    index("messaging_delivery_workspace_due").on(
      table.workspaceId,
      table.status,
      table.scheduledFor
    ),
    index("messaging_delivery_workspace_campaign").on(
      table.workspaceId,
      table.campaignId,
      table.status
    ),
    index("messaging_delivery_provider_external").on(
      table.provider,
      table.externalMessageId
    ),
    uniqueIndex("messaging_delivery_external_unique")
      .on(table.provider, table.externalMessageId)
      .where(sql`${table.externalMessageId} IS NOT NULL`),
  ]
);

export const messagingEvents = pgTable(
  "messaging_events",
  {
    id: id(),
    workspaceId: tenantId(),
    deliveryId: bigint("delivery_id", { mode: "number" }),
    contactId: bigint("contact_id", { mode: "number" }),
    provider: varchar("provider", { length: 20 })
      .$type<"resend" | "whatsapp">()
      .notNull(),
    externalEventId: varchar("external_event_id", { length: 320 }).notNull(),
    externalMessageId: varchar("external_message_id", {
      length: 255,
    }).notNull(),
    eventType: varchar("event_type", { length: 40 }).notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    details: jsonb("details")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    signatureVerified: boolean("signature_verified").notNull().default(true),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  table => [
    uniqueIndex("messaging_event_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("messaging_events_provider_external_event_id_key").on(
      table.provider,
      table.externalEventId
    ),
    index("messaging_event_workspace_delivery").on(
      table.workspaceId,
      table.deliveryId,
      table.occurredAt
    ),
    index("messaging_event_workspace_contact").on(
      table.workspaceId,
      table.contactId,
      table.occurredAt
    ),
  ]
);

export const messagingSuppressions = pgTable(
  "messaging_suppressions",
  {
    id: id(),
    workspaceId: tenantId(),
    contactId: bigint("contact_id", { mode: "number" }),
    channel: varchar("channel", { length: 20 })
      .$type<"email" | "whatsapp">()
      .notNull(),
    address: varchar("address", { length: 320 }).notNull(),
    addressHash: varchar("address_hash", { length: 64 }).notNull(),
    reason: varchar("reason", { length: 40 }).notNull(),
    sourceEventId: varchar("source_event_id", { length: 320 }),
    active: boolean("active").notNull().default(true),
    createdBy: optionalUserId("created_by"),
    createdAt: createdAt(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("messaging_suppression_workspace_id").on(
      table.workspaceId,
      table.id
    ),
    uniqueIndex(
      "messaging_suppressions_workspace_id_channel_address_hash_key"
    ).on(table.workspaceId, table.channel, table.addressHash),
    index("messaging_suppression_workspace_active").on(
      table.workspaceId,
      table.channel,
      table.active
    ),
  ]
);

export type MessagingContact = typeof messagingContacts.$inferSelect;
export type MessagingList = typeof messagingLists.$inferSelect;
export type MessagingSegment = typeof messagingSegments.$inferSelect;
export type MessagingTemplate = typeof messagingTemplates.$inferSelect;
export type MessagingCampaign = typeof messagingCampaigns.$inferSelect;
export type MessagingSequence = typeof messagingSequences.$inferSelect;
export type MessagingDelivery = typeof messagingDeliveries.$inferSelect;
export type MessagingEvent = typeof messagingEvents.$inferSelect;
export type MessagingSuppression = typeof messagingSuppressions.$inferSelect;


export const socialPosts = pgTable(
  "social_posts",
  {
    id: id(),
    selfApproved: boolean("self_approved").default(false).notNull(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    creativeId: bigint("creative_id", { mode: "number" }),
    postizChannelId: bigint("postiz_channel_id", { mode: "number" }),
    createdBy: userId("created_by"),
    approvedBy: optionalUserId("approved_by"),
    body: text("body").notNull(),
    linkUrl: varchar("link_url", { length: 2048 }),
    contentHash: varchar("content_hash", { length: 64 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    status: varchar("status", { length: 20 })
      .$type<"waiting_review" | "approved" | "publishing" | "accepted" | "verified" | "scheduled" | "published" | "blocked" | "failed" | "cancelled">()
      .notNull()
      .default("waiting_review"),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    externalPostId: varchar("external_post_id", { length: 255 }),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    attemptCount: integer("attempt_count").notNull().default(0),
    providerEvidence: jsonb("provider_evidence").$type<Record<string, unknown>>(),
    providerSettings: jsonb("provider_settings").$type<Record<string, unknown>>(),
    publicationUrl: varchar("publication_url", { length: 2048 }),
    lastReconciledAt: timestamp("last_reconciled_at", { withTimezone: true }),
    error: text("error"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    lastInboxSyncAt: timestamp("last_inbox_sync_at", { withTimezone: true }),
    inboxSyncEvidence: jsonb("inbox_sync_evidence").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("social_post_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("social_posts_workspace_id_idempotency_key_key").on(table.workspaceId, table.idempotencyKey),
    uniqueIndex("social_post_external_unique")
      .on(table.workspaceId, table.connectionId, table.externalPostId)
      .where(sql`${table.externalPostId} IS NOT NULL`),
    index("social_post_workspace_calendar").on(table.workspaceId, table.scheduledFor, table.createdAt),
    index("social_post_due").on(table.scheduledFor, table.id).where(sql`${table.status} = 'approved'`),
    index("social_post_postiz_channel").on(table.workspaceId, table.postizChannelId, table.createdAt),
  ]
);

export const socialInboxItems = pgTable(
  "social_inbox_items",
  {
    id: id(),
    workspaceId: tenantId(),
    socialPostId: bigint("social_post_id", { mode: "number" }).notNull(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    externalCommentId: varchar("external_comment_id", { length: 255 }).notNull(),
    authorName: varchar("author_name", { length: 240 }),
    message: text("message").notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    providerCreatedAt: timestamp("provider_created_at", { withTimezone: true }),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => [
    uniqueIndex("social_inbox_item_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("social_inbox_items_workspace_id_connection_id_external_comment_id_key").on(
      table.workspaceId,
      table.connectionId,
      table.externalCommentId
    ),
    index("social_inbox_workspace_seen").on(table.workspaceId, table.providerCreatedAt, table.id),
    index("social_inbox_workspace_post").on(table.workspaceId, table.socialPostId, table.providerCreatedAt),
  ]
);

export const postizChannels = pgTable(
  "postiz_channels",
  {
    id: id(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    externalIntegrationId: varchar("external_integration_id", { length: 255 }).notNull(),
    identifier: varchar("identifier", { length: 80 }).notNull(),
    displayName: varchar("display_name", { length: 240 }).notNull(),
    profile: varchar("profile", { length: 240 }),
    disabled: boolean("disabled").notNull().default(false),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    rules: jsonb("rules").$type<Record<string, unknown>>().notNull().default({}),
    maxLength: integer("max_length"),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("postiz_channel_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("postiz_channels_workspace_id_connection_id_external_integration_id_key").on(
      table.workspaceId,
      table.connectionId,
      table.externalIntegrationId,
    ),
    index("postiz_channel_workspace_active").on(table.workspaceId, table.connectionId, table.disabled, table.identifier),
  ],
);

export const postizWebhookTokens = pgTable(
  "postiz_webhook_tokens",
  {
    id: id(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    tokenPrefix: varchar("token_prefix", { length: 16 }).notNull(),
    createdBy: userId("created_by"),
    lastReceivedAt: timestamp("last_received_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("postiz_webhook_token_workspace_id").on(table.workspaceId, table.id),
    index("postiz_webhook_token_workspace").on(table.workspaceId, table.connectionId, table.revokedAt, table.createdAt),
  ],
);

export const postizWebhookEvents = pgTable(
  "postiz_webhook_events",
  {
    id: id(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    tokenId: bigint("token_id", { mode: "number" }).notNull(),
    externalPostId: varchar("external_post_id", { length: 255 }),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    status: varchar("status", { length: 20 }).$type<"received" | "reconciled" | "ignored" | "failed">().notNull().default("received"),
    error: varchar("error", { length: 1000 }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("postiz_webhook_event_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("postiz_webhook_events_workspace_id_connection_id_payload_hash_key").on(table.workspaceId, table.connectionId, table.payloadHash),
    index("postiz_webhook_event_workspace_status").on(table.workspaceId, table.status, table.receivedAt, table.id),
    index("postiz_webhook_event_external_post").on(table.workspaceId, table.connectionId, table.externalPostId),
  ],
);

export const socialMetricObservations = pgTable(
  "social_metric_observations",
  {
    id: id(),
    workspaceId: tenantId(),
    connectionId: bigint("connection_id", { mode: "number" }).notNull(),
    channelId: bigint("channel_id", { mode: "number" }),
    socialPostId: bigint("social_post_id", { mode: "number" }),
    scopeType: varchar("scope_type", { length: 20 }).$type<"channel" | "post">().notNull(),
    scopeId: varchar("scope_id", { length: 255 }).notNull(),
    metricDate: date("metric_date", { mode: "string" }).notNull(),
    metricKey: varchar("metric_key", { length: 240 }).notNull(),
    metricValue: numeric("metric_value", { precision: 30, scale: 8 }).notNull(),
    aggregation: varchar("aggregation", { length: 20 }).$type<"sum" | "average" | "latest">().notNull().default("sum"),
    ratio: boolean("ratio").notNull().default(false),
    notDaily: boolean("not_daily").notNull().default(false),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("social_metric_observation_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("social_metric_observations_workspace_id_connection_id_scope_type_scope_id_metric_date_metric_key_key").on(
      table.workspaceId,
      table.connectionId,
      table.scopeType,
      table.scopeId,
      table.metricDate,
      table.metricKey,
    ),
    index("social_metric_workspace_date").on(table.workspaceId, table.metricDate, table.scopeType, table.scopeId),
    index("social_metric_workspace_post").on(table.workspaceId, table.socialPostId, table.metricDate),
  ],
);

export type SocialPost = typeof socialPosts.$inferSelect;
export type SocialInboxItem = typeof socialInboxItems.$inferSelect;
export type PostizChannel = typeof postizChannels.$inferSelect;
export type PostizWebhookToken = typeof postizWebhookTokens.$inferSelect;
export type PostizWebhookEvent = typeof postizWebhookEvents.$inferSelect;
export type SocialMetricObservation = typeof socialMetricObservations.$inferSelect;


export const evaluationDatasets = pgTable(
  "evaluation_datasets",
  {
    id: id(),
    workspaceId: tenantId(),
    name: varchar("name", { length: 160 }).notNull(),
    useCase: varchar("use_case", { length: 40 }).$type<DecisionUseCase>().notNull(),
    description: text("description").notNull().default(""),
    version: integer("version").notNull().default(1),
    status: varchar("status", { length: 20 }).$type<"active" | "archived">().notNull().default("active"),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("evaluation_dataset_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("evaluation_dataset_workspace_name").on(table.workspaceId, table.name),
    index("evaluation_dataset_workspace_use_case").on(table.workspaceId, table.useCase, table.status),
  ]
);

export const evaluationCases = pgTable(
  "evaluation_cases",
  {
    id: id(),
    workspaceId: tenantId(),
    datasetId: bigint("dataset_id", { mode: "number" }).notNull(),
    caseKey: varchar("case_key", { length: 120 }).notNull(),
    decisionRunId: bigint("decision_run_id", { mode: "number" }).notNull(),
    comparisonDecisionRunId: bigint("comparison_decision_run_id", { mode: "number" }),
    comparisonType: varchar("comparison_type", { length: 30 }).$type<"model" | "option_order">(),
    expectedRoute: varchar("expected_route", { length: 80 }).notNull(),
    reviewDisposition: varchar("review_disposition", { length: 20 }).$type<"accepted" | "overridden">().notNull(),
    labeledBy: optionalUserId("labeled_by"),
    labeledAt: timestamp("labeled_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("evaluation_case_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("evaluation_case_dataset_key").on(table.workspaceId, table.datasetId, table.caseKey),
    uniqueIndex("evaluation_case_dataset_decision").on(table.workspaceId, table.datasetId, table.decisionRunId),
    index("evaluation_case_workspace_dataset").on(table.workspaceId, table.datasetId, table.id),
  ]
);

export const evaluationRuns = pgTable(
  "evaluation_runs",
  {
    id: id(),
    workspaceId: tenantId(),
    datasetId: bigint("dataset_id", { mode: "number" }).notNull(),
    datasetVersion: integer("dataset_version").notNull(),
    datasetFingerprint: varchar("dataset_fingerprint", { length: 64 }).notNull(),
    caseCount: integer("case_count").notNull(),
    correctCount: integer("correct_count").notNull(),
    accuracy: decimal("accuracy", { precision: 8, scale: 7 }).notNull(),
    brierScore: decimal("brier_score", { precision: 10, scale: 9 }).notNull(),
    expectedCalibrationError: decimal("expected_calibration_error", { precision: 10, scale: 9 }).notNull(),
    logLoss: decimal("log_loss", { precision: 20, scale: 12 }).notNull(),
    reviewedCount: integer("reviewed_count").notNull(),
    overrideCount: integer("override_count").notNull(),
    overrideRate: decimal("override_rate", { precision: 8, scale: 7 }).notNull(),
    comparisonCaseCount: integer("comparison_case_count").notNull().default(0),
    comparisonCorrectCount: integer("comparison_correct_count"),
    comparisonAccuracy: decimal("comparison_accuracy", { precision: 8, scale: 7 }),
    accuracyDelta: decimal("accuracy_delta", { precision: 9, scale: 7 }),
    routeFlipCount: integer("route_flip_count").notNull().default(0),
    routeFlipRate: decimal("route_flip_rate", { precision: 8, scale: 7 }),
    meanConfidenceDrift: decimal("mean_confidence_drift", { precision: 10, scale: 9 }),
    modelChangedCount: integer("model_changed_count").notNull().default(0),
    optionOrderChangedCount: integer("option_order_changed_count").notNull().default(0),
    createdBy: userId("created_by"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("evaluation_run_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("evaluation_run_dataset_version").on(table.workspaceId, table.datasetId, table.datasetVersion),
    index("evaluation_run_workspace_created").on(table.workspaceId, table.createdAt),
  ]
);

export const evaluationResults = pgTable(
  "evaluation_results",
  {
    id: id(),
    workspaceId: tenantId(),
    evaluationRunId: bigint("evaluation_run_id", { mode: "number" }).notNull(),
    caseId: bigint("case_id", { mode: "number" }).notNull(),
    decisionRunId: bigint("decision_run_id", { mode: "number" }).notNull(),
    expectedRoute: varchar("expected_route", { length: 80 }).notNull(),
    observedRoute: varchar("observed_route", { length: 80 }).notNull(),
    confidence: decimal("confidence", { precision: 5, scale: 4 }).notNull(),
    correct: boolean("correct").notNull(),
    brierScore: decimal("brier_score", { precision: 10, scale: 9 }).notNull(),
    logLoss: decimal("log_loss", { precision: 20, scale: 12 }).notNull(),
    calibrationBin: integer("calibration_bin").notNull(),
    reviewDisposition: varchar("review_disposition", { length: 20 }).$type<"accepted" | "overridden">().notNull(),
    comparisonDecisionRunId: bigint("comparison_decision_run_id", { mode: "number" }),
    comparisonRoute: varchar("comparison_route", { length: 80 }),
    comparisonConfidence: decimal("comparison_confidence", { precision: 5, scale: 4 }),
    comparisonCorrect: boolean("comparison_correct"),
    routeFlipped: boolean("route_flipped"),
    modelChanged: boolean("model_changed"),
    optionOrderChanged: boolean("option_order_changed"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("evaluation_result_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("evaluation_result_run_case").on(table.workspaceId, table.evaluationRunId, table.caseId),
    index("evaluation_result_workspace_run").on(table.workspaceId, table.evaluationRunId, table.calibrationBin, table.id),
  ]
);

export const evaluationOutcomes = pgTable(
  "evaluation_outcomes",
  {
    id: id(),
    workspaceId: tenantId(),
    evaluationResultId: bigint("evaluation_result_id", { mode: "number" }).notNull(),
    enquiryId: bigint("enquiry_id", { mode: "number" }),
    revenueAssessmentId: bigint("revenue_assessment_id", { mode: "number" }),
    enquiryStage: varchar("enquiry_stage", { length: 20 }),
    assessmentState: varchar("assessment_state", { length: 30 }),
    evidenceTier: varchar("evidence_tier", { length: 30 }),
    eligibleMinor: bigint("eligible_minor", { mode: "number" }),
    currency: varchar("currency", { length: 3 }),
    linkageNote: text("linkage_note").notNull(),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }).notNull(),
    linkedBy: userId("linked_by"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("evaluation_outcome_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("evaluation_outcome_result").on(table.workspaceId, table.evaluationResultId),
    index("evaluation_outcome_workspace_result").on(table.workspaceId, table.evaluationResultId),
  ]
);

export type EvaluationDataset = typeof evaluationDatasets.$inferSelect;
export type EvaluationCase = typeof evaluationCases.$inferSelect;
export type EvaluationRun = typeof evaluationRuns.$inferSelect;
export type EvaluationResult = typeof evaluationResults.$inferSelect;
export type EvaluationOutcome = typeof evaluationOutcomes.$inferSelect;


export const offlineSyncReceipts = pgTable(
  "offline_sync_receipts",
  {
    id: id(),
    workspaceId: tenantId(),
    marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
    clientDraftId: varchar("client_draft_id", { length: 36 }).notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    saleId: bigint("sale_id", { mode: "number" }),
    outcome: varchar("outcome", { length: 20 }).$type<"synced" | "reused" | "conflict">().notNull(),
    detail: text("detail").notNull(),
    createdBy: optionalUserId("created_by"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("offline_sync_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("offline_sync_workspace_client_draft").on(table.workspaceId, table.clientDraftId),
    index("offline_sync_workspace_profile_created").on(table.workspaceId, table.marketProfileId, table.createdAt, table.id),
  ]
);

export type OfflineSyncReceipt = typeof offlineSyncReceipts.$inferSelect;

export const workspaceLifecycleRequests = pgTable(
  "workspace_lifecycle_requests",
  {
    id: id(),
    workspaceId: tenantId(),
    action: varchar("action", { length: 20 }).$type<"export" | "offboard" | "purge">().notNull(),
    status: varchar("status", { length: 20 }).$type<"pending" | "completed" | "blocked" | "failed" | "cancelled">().notNull().default("pending"),
    reason: text("reason").notNull(),
    retentionDays: integer("retention_days"),
    objectKey: varchar("object_key", { length: 512 }),
    sha256: varchar("sha256", { length: 64 }),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    result: jsonb("result").$type<Record<string, unknown>>().notNull().default({}),
    requestedBy: optionalUserId("requested_by"),
    approvedBy: optionalUserId("approved_by"),
    createdAt: createdAt(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("workspace_lifecycle_workspace_id").on(table.workspaceId, table.id),
    index("workspace_lifecycle_workspace_created").on(table.workspaceId, table.createdAt, table.id),
  ]
);

export type WorkspaceLifecycleRequest = typeof workspaceLifecycleRequests.$inferSelect;

// Governed interoperability, dated intelligence, collaboration and runtime control planes.
export const intelligenceObservations = pgTable(
  "intelligence_observations",
  {
    id: id(),
    workspaceId: tenantId(),
    kind: varchar("kind", { length: 30 }).$type<"competitor_ad" | "ai_visibility" | "competitive_seo">().notNull(),
    subject: varchar("subject", { length: 500 }).notNull(),
    source: varchar("source", { length: 80 }).notNull(),
    sourceReference: varchar("source_reference", { length: 500 }).notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    query: text("query"),
    metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull().default({}),
    evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
    evidenceHash: varchar("evidence_hash", { length: 64 }).notNull(),
    externalCallMade: boolean("external_call_made").notNull().default(false),
    importedBy: optionalUserId("imported_by"),
    createdAt: createdAt(),
  },
  table => [
    uniqueIndex("intelligence_observation_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("intelligence_observation_dedup").on(table.workspaceId, table.kind, table.source, table.sourceReference),
    index("intelligence_observation_workspace_kind_observed").on(table.workspaceId, table.kind, table.observedAt, table.id),
    index("intelligence_observation_workspace_subject").on(table.workspaceId, table.subject, table.observedAt),
  ]
);

export const enrichmentGrids = pgTable(
  "enrichment_grids",
  {
    id: id(), workspaceId: tenantId(), name: varchar("name", { length: 180 }).notNull(),
    columns: jsonb("columns").$type<Array<{ key: string; label: string; source: "manual" | "apollo"; prompt?: string }>>().notNull(),
    status: varchar("status", { length: 20 }).$type<"active" | "archived">().notNull().default("active"),
    createdBy: userId("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
  },
  table => [uniqueIndex("enrichment_grid_workspace_id").on(table.workspaceId, table.id), uniqueIndex("enrichment_grid_workspace_name").on(table.workspaceId, table.name)]
);

export const enrichmentValues = pgTable(
  "enrichment_values",
  {
    id: id(), workspaceId: tenantId(), gridId: bigint("grid_id", { mode: "number" }).notNull(),
    prospectId: bigint("prospect_id", { mode: "number" }).notNull(), columnKey: varchar("column_key", { length: 80 }).notNull(),
    value: jsonb("value").$type<unknown>(), status: varchar("status", { length: 20 }).$type<"empty" | "queued" | "completed" | "blocked" | "failed" | "suppressed">().notNull().default("empty"),
    evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}), updatedBy: optionalUserId("updated_by"), updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("enrichment_value_workspace_id").on(table.workspaceId, table.id),
    uniqueIndex("enrichment_value_coordinate").on(table.workspaceId, table.gridId, table.prospectId, table.columnKey),
    index("enrichment_value_workspace_grid").on(table.workspaceId, table.gridId, table.prospectId, table.columnKey),
  ]
);

export const workspaceMemories = pgTable(
  "workspace_memories",
  {
    id: id(), workspaceId: tenantId(), memoryKey: varchar("memory_key", { length: 120 }).notNull(),
    content: text("content").notNull(), source: varchar("source", { length: 40 }).$type<"manual" | "slack" | "mcp" | "observation" | "workflow">().notNull(),
    sourceReference: varchar("source_reference", { length: 500 }), visibility: varchar("visibility", { length: 20 }).$type<"workspace" | "private">().notNull().default("workspace"),
    createdBy: optionalUserId("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
  },
  table => [uniqueIndex("workspace_memory_workspace_id").on(table.workspaceId, table.id), uniqueIndex("workspace_memory_workspace_key").on(table.workspaceId, table.memoryKey), index("workspace_memory_workspace_updated").on(table.workspaceId, table.updatedAt, table.id)]
);

export const creativeBatches = pgTable(
  "creative_batches",
  {
    id: id(), workspaceId: tenantId(), name: varchar("name", { length: 180 }).notNull(),
    sourceAssetKeys: jsonb("source_asset_keys").$type<string[]>().notNull(), variations: integer("variations").notNull(),
    status: varchar("status", { length: 20 }).$type<"draft" | "ready" | "blocked" | "completed">().notNull().default("draft"),
    transcript: text("transcript"), qaResult: jsonb("qa_result").$type<Record<string, unknown>>().notNull().default({}),
    externalCallMade: boolean("external_call_made").notNull().default(false), createdBy: userId("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
  },
  table => [uniqueIndex("creative_batch_workspace_id").on(table.workspaceId, table.id), index("creative_batch_workspace_created").on(table.workspaceId, table.createdAt, table.id)]
);

export const pluginInstallations = pgTable(
  "plugin_installations",
  {
    id: id(), workspaceId: tenantId(), pluginKey: varchar("plugin_key", { length: 80 }).notNull(), version: varchar("version", { length: 30 }).notNull(),
    manifestHash: varchar("manifest_hash", { length: 64 }).notNull(), scopes: jsonb("scopes").$type<string[]>().notNull(),
    status: varchar("status", { length: 20 }).$type<"enabled" | "disabled">().notNull().default("enabled"), installedBy: userId("installed_by"),
    installedAt: timestamp("installed_at", { withTimezone: true }).notNull().defaultNow(), updatedAt: updatedAt(), externalAccountId: varchar("external_account_id", { length: 255 }),
  },
  table => [uniqueIndex("plugin_installation_workspace_id").on(table.workspaceId, table.id), uniqueIndex("plugin_installation_workspace_key").on(table.workspaceId, table.pluginKey)]
);

export const runtimeDeployments = pgTable(
  "runtime_deployments",
  {
    id: id(), workspaceId: tenantId(), templateKey: varchar("template_key", { length: 80 }).notNull(), version: varchar("version", { length: 30 }).notNull(),
    manifestHash: varchar("manifest_hash", { length: 64 }).notNull(), configuration: jsonb("configuration").$type<Record<string, unknown>>().notNull().default({}),
    status: varchar("status", { length: 30 }).$type<"planned" | "blocked" | "ready" | "failed" | "stopped">().notNull().default("planned"),
    sandboxPolicy: jsonb("sandbox_policy").$type<Record<string, unknown>>().notNull(), externalCallMade: boolean("external_call_made").notNull().default(false),
    requestedBy: userId("requested_by"), createdAt: createdAt(), updatedAt: updatedAt(),
  },
  table => [uniqueIndex("runtime_deployment_workspace_id").on(table.workspaceId, table.id), index("runtime_deployment_workspace_created").on(table.workspaceId, table.createdAt, table.id)]
);

export const managedResources = pgTable(
  "managed_resources",
  {
    id: id(), workspaceId: tenantId(), kind: varchar("kind", { length: 30 }).$type<"postgres" | "object_storage" | "runtime" | "warehouse">().notNull(),
    name: varchar("name", { length: 120 }).notNull(), desiredState: jsonb("desired_state").$type<Record<string, unknown>>().notNull(),
    observedState: jsonb("observed_state").$type<Record<string, unknown>>().notNull().default({}),
    status: varchar("status", { length: 30 }).$type<"requested" | "provisioning" | "ready" | "action_required" | "failed" | "decommissioned">().notNull().default("requested"),
    externalReference: varchar("external_reference", { length: 255 }), createdBy: userId("created_by"), createdAt: createdAt(), updatedAt: updatedAt(),
  },
  table => [uniqueIndex("managed_resource_workspace_id").on(table.workspaceId, table.id), uniqueIndex("managed_resource_workspace_kind_name").on(table.workspaceId, table.kind, table.name)]
);

export const collaborationQueries = pgTable(
  "collaboration_queries",
  {
    id: id(), workspaceId: tenantId(), channel: varchar("channel", { length: 20 }).$type<"slack" | "mcp" | "cli">().notNull(),
    externalActorHash: varchar("external_actor_hash", { length: 64 }).notNull(), query: text("query").notNull(), response: text("response").notNull(),
    evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}), createdAt: createdAt(),
  },
  table => [uniqueIndex("collaboration_query_workspace_id").on(table.workspaceId, table.id), index("collaboration_query_workspace_created").on(table.workspaceId, table.createdAt, table.id)]
);

export type IntelligenceObservation = typeof intelligenceObservations.$inferSelect;
export type EnrichmentGrid = typeof enrichmentGrids.$inferSelect;
export type WorkspaceMemory = typeof workspaceMemories.$inferSelect;
export type CreativeBatch = typeof creativeBatches.$inferSelect;
export type PluginInstallation = typeof pluginInstallations.$inferSelect;
export type RuntimeDeployment = typeof runtimeDeployments.$inferSelect;
export type ManagedResource = typeof managedResources.$inferSelect;

/** Cloned voices and real people's faces, with the consent record (migration 0032). */
export const likenesses = pgTable(
  "likenesses",
  {
    id: id(),
    workspaceId: tenantId(),
    kind: varchar("kind", { length: 10 }).$type<"voice" | "face">().notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    personName: varchar("person_name", { length: 160 }).notNull(),
    relationship: varchar("relationship", { length: 20 }).$type<"self" | "permission">().notNull(),
    consentNote: text("consent_note").notNull(),
    storageKey: varchar("storage_key", { length: 512 }),
    contentType: varchar("content_type", { length: 160 }),
    status: varchar("status", { length: 20 }).$type<"pending" | "approved" | "withdrawn">().notNull().default("pending"),
    createdBy: userId("created_by"),
    approvedBy: optionalUserId("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    withdrawnBy: optionalUserId("withdrawn_by"),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [
    uniqueIndex("likenesses_workspace_id_id_key").on(table.workspaceId, table.id),
    index("likeness_workspace").on(table.workspaceId, table.kind, table.status, table.createdAt),
  ],
);
