import {
  bigint,
  boolean,
  date,
  decimal,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import type { PaymentMethod, PaymentSettlementStatus, SettlementStatus } from "@contracts/launchpad";
import type { AdvertisingPlatform, DraftAdPlan } from "@contracts/growth-catalog";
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
const tenantId = (column = "workspace_id") => bigint(column, { mode: "number" }).notNull();
const userId = (column = "user_id") => bigint(column, { mode: "number" }).notNull();
const optionalUserId = (column = "user_id") => bigint(column, { mode: "number" });
const money = (column: string) => decimal(column, { precision: 16, scale: 2 }).notNull().default("0");
const id = () => bigint("id", { mode: "number" }).primaryKey().generatedByDefaultAsIdentity();
const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).defaultNow().notNull().$onUpdate(() => new Date());

export const users = pgTable("users", {
  id: id(),
  unionId: varchar("union_id", { length: 255 }).notNull().unique(),
  name: varchar("name", { length: 255 }),
  email: varchar("email", { length: 320 }),
  avatar: text("avatar"),
  role: varchar("role", { length: 20 }).default("user").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true }).defaultNow().notNull(),
});

export const workspaces = pgTable("workspaces", {
  id: id(),
  name: varchar("name", { length: 160 }).notNull(),
  slug: varchar("slug", { length: 170 }).notNull().unique(),
  brandUrl: varchar("brand_url", { length: 500 }),
  currency: varchar("currency", { length: 3 }).notNull().default("USD"),
  attributionModel: varchar("attribution_model", { length: 20 }).$type<"last_click" | "first_click" | "linear">().notNull().default("last_click"),
  monthlySpendCap: money("monthly_spend_cap"),
  isDemo: boolean("is_demo").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const memberships = pgTable("memberships", {
  id: id(),
  workspaceId: tenantId(),
  userId: userId(),
  role: varchar("role", { length: 20 }).notNull(),
  createdAt: createdAt(),
}, (table) => [
  uniqueIndex("membership_workspace_user").on(table.workspaceId, table.userId),
  index("membership_user").on(table.userId),
]);

export const connections = pgTable("connections", {
  id: id(),
  workspaceId: tenantId(),
  provider: varchar("provider", { length: 80 }).notNull(),
  accountName: varchar("account_name", { length: 180 }).notNull(),
  externalAccountId: varchar("external_account_id", { length: 255 }),
  status: varchar("status", { length: 30 }).notNull().default("not_connected"),
  access: varchar("access", { length: 10 }).notNull().default("read"),
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
  config: jsonb("config").$type<Record<string, unknown>>(),
  createdAt: createdAt(),
}, (table) => [index("connection_workspace").on(table.workspaceId)]);

export const campaigns = pgTable("campaigns", {
  id: id(),
  workspaceId: tenantId(),
  connectionId: bigint("connection_id", { mode: "number" }),
  ownerId: optionalUserId("owner_id"),
  externalId: varchar("external_id", { length: 255 }),
  name: varchar("name", { length: 220 }).notNull(),
  channel: varchar("channel", { length: 20 }).notNull(),
  objective: varchar("objective", { length: 160 }).notNull().default("conversions"),
  status: varchar("status", { length: 20 }).notNull().default("draft"),
  dailyBudget: money("daily_budget"),
  isBrand: boolean("is_brand").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [index("campaign_workspace_owner").on(table.workspaceId, table.ownerId)]);

export const performanceDaily = pgTable("performance_daily", {
  id: id(),
  workspaceId: tenantId(),
  campaignId: bigint("campaign_id", { mode: "number" }).notNull(),
  ownerId: optionalUserId("owner_id"),
  date: date("date", { mode: "string" }).notNull(),
  spend: money("spend"),
  platformRevenue: money("platform_revenue"),
  impressions: bigint("impressions", { mode: "number" }).notNull().default(0),
  clicks: bigint("clicks", { mode: "number" }).notNull().default(0),
  conversions: decimal("conversions", { precision: 12, scale: 2 }).notNull().default("0"),
  source: varchar("source", { length: 20 }).notNull().default("api"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  uniqueIndex("performance_campaign_date_source").on(table.workspaceId, table.campaignId, table.date, table.source),
  index("performance_workspace_date").on(table.workspaceId, table.date),
  index("performance_workspace_owner").on(table.workspaceId, table.ownerId),
]);

export const revenueEvents = pgTable("revenue_events", {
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
  attributionModel: varchar("attribution_model", { length: 20 }).$type<"last_click" | "first_click" | "linear">().notNull().default("last_click"),
  attributionWeight: decimal("attribution_weight", { precision: 7, scale: 4 }).notNull().default("1"),
  source: varchar("source", { length: 20 }).notNull().default("api"),
  createdAt: createdAt(),
}, (table) => [
  uniqueIndex("revenue_order_campaign_model").on(table.workspaceId, table.externalOrderId, table.campaignId, table.attributionModel),
  index("revenue_workspace_date").on(table.workspaceId, table.date),
  index("revenue_workspace_owner").on(table.workspaceId, table.ownerId),
]);

export const costEvents = pgTable("cost_events", {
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
}, (table) => [
  uniqueIndex("cost_workspace_event").on(table.workspaceId, table.externalEventId),
  index("cost_workspace_date").on(table.workspaceId, table.date),
]);

export const geoMetrics = pgTable("geo_metrics", {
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
  conversions: decimal("conversions", { precision: 12, scale: 2 }).notNull().default("0"),
  source: varchar("source", { length: 20 }).notNull().default("warehouse"),
}, (table) => [
  uniqueIndex("geo_campaign_date_region_source").on(table.workspaceId, table.campaignId, table.date, table.countryCode, table.regionCode, table.source),
  index("geo_workspace_date").on(table.workspaceId, table.date),
]);

export const creatives = pgTable("creatives", {
  id: id(),
  workspaceId: tenantId(),
  campaignId: bigint("campaign_id", { mode: "number" }),
  ownerId: optionalUserId("owner_id"),
  title: varchar("title", { length: 220 }).notNull(),
  format: varchar("format", { length: 20 }).$type<"static" | "ugc" | "video" | "email" | "landing_page">().notNull(),
  status: varchar("status", { length: 20 }).$type<"draft" | "in_review" | "approved" | "published" | "archived">().notNull().default("draft"),
  prompt: text("prompt"),
  concept: jsonb("concept").$type<Record<string, unknown>>(),
  storageKey: varchar("storage_key", { length: 512 }),
  rightsStatus: varchar("rights_status", { length: 20 }).$type<"unknown" | "cleared" | "restricted">().notNull().default("unknown"),
  clarityScore: integer("clarity_score"),
  evidenceScore: integer("evidence_score"),
  distinctivenessScore: integer("distinctiveness_score"),
  brandScore: integer("brand_score"),
  landingMatchScore: integer("landing_match_score"),
  reviewNotes: text("review_notes"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [index("creative_workspace_status").on(table.workspaceId, table.status)]);

export const swipeItems = pgTable("swipe_items", {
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
}, (table) => [index("swipe_workspace").on(table.workspaceId)]);

export const agentRuns = pgTable("agent_runs", {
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
}, (table) => [
  uniqueIndex("agent_run_idempotency").on(table.workspaceId, table.idempotencyKey),
  index("agent_run_workspace").on(table.workspaceId, table.createdAt),
]);

export const approvals = pgTable("approvals", {
  id: id(),
  workspaceId: tenantId(),
  agentRunId: bigint("agent_run_id", { mode: "number" }),
  campaignId: bigint("campaign_id", { mode: "number" }),
  requestedBy: userId("requested_by"),
  reviewedBy: optionalUserId("reviewed_by"),
  title: varchar("title", { length: 240 }).notNull(),
  actionType: varchar("action_type", { length: 30 }).notNull(),
  rationale: text("rationale").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  riskLevel: varchar("risk_level", { length: 10 }).notNull().default("medium"),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  currentValue: varchar("current_value", { length: 255 }),
  proposedValue: varchar("proposed_value", { length: 255 }),
  spendImpact: money("spend_impact"),
  validateOnly: boolean("validate_only").notNull().default(true),
  executionLog: text("execution_log"),
  createdAt: createdAt(),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  executedAt: timestamp("executed_at", { withTimezone: true }),
}, (table) => [index("approval_workspace_status").on(table.workspaceId, table.status)]);

export const auditLogs = pgTable("audit_logs", {
  id: id(),
  workspaceId: tenantId(),
  actorId: optionalUserId("actor_id"),
  action: varchar("action", { length: 120 }).notNull(),
  entityType: varchar("entity_type", { length: 80 }).notNull(),
  entityId: varchar("entity_id", { length: 80 }).notNull(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>(),
  createdAt: createdAt(),
}, (table) => [index("audit_workspace_created").on(table.workspaceId, table.createdAt)]);

export const toolRuns = pgTable("tool_runs", {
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
  cost: money("cost"),
  createdAt: createdAt(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [index("tool_run_workspace").on(table.workspaceId, table.createdAt)]);

export const dashboards = pgTable("dashboards", {
  id: id(),
  workspaceId: tenantId(),
  ownerId: userId("owner_id"),
  title: varchar("title", { length: 180 }).notNull(),
  description: text("description"),
  config: jsonb("config").$type<Record<string, unknown>>().notNull(),
  visibility: varchar("visibility", { length: 20 }).notNull().default("workspace"),
  publishToken: varchar("publish_token", { length: 80 }).unique(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [index("dashboard_workspace").on(table.workspaceId)]);

export const scheduledJobs = pgTable("scheduled_jobs", {
  id: id(),
  workspaceId: tenantId(),
  createdBy: userId("created_by"),
  name: varchar("name", { length: 180 }).notNull(),
  kind: varchar("kind", { length: 40 }).$type<"performance_snapshot" | "warehouse_sync" | "creative_review" | "seo_audit">().notNull(),
  frequency: varchar("frequency", { length: 20 }).$type<"hourly" | "daily" | "weekly">().notNull(),
  enabled: boolean("enabled").notNull().default(true),
  config: jsonb("config").$type<Record<string, unknown>>(),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
}, (table) => [index("scheduled_job_workspace_due").on(table.workspaceId, table.enabled, table.nextRunAt)]);

export const apiTokens = pgTable("api_tokens", {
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
}, (table) => [index("api_token_workspace").on(table.workspaceId)]);

export const syncRuns = pgTable("sync_runs", {
  id: id(),
  workspaceId: tenantId(),
  connectionId: bigint("connection_id", { mode: "number" }),
  status: varchar("status", { length: 20 }).notNull(),
  rowsRead: integer("rows_read").notNull().default(0),
  rowsWritten: integer("rows_written").notNull().default(0),
  message: text("message"),
  startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [index("sync_run_workspace").on(table.workspaceId, table.startedAt)]);

export const ledgerTransfers = pgTable("ledger_transfers", {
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
}, (table) => [
  uniqueIndex("ledger_workspace_event").on(table.workspaceId, table.externalEventId),
  index("ledger_workspace_created").on(table.workspaceId, table.createdAt),
]);

export const storedFiles = pgTable("stored_files", {
  id: id(),
  workspaceId: tenantId(),
  ownerId: userId("owner_id"),
  creativeId: bigint("creative_id", { mode: "number" }),
  key: varchar("key", { length: 512 }).notNull().unique(),
  fileName: varchar("file_name", { length: 512 }).notNull(),
  size: bigint("size", { mode: "number" }).notNull(),
  contentType: varchar("content_type", { length: 160 }).notNull(),
  createdAt: createdAt(),
}, (table) => [index("stored_file_workspace_owner").on(table.workspaceId, table.ownerId)]);

export const unallocatedCostEvents = pgTable("unallocated_cost_events", {
  externalEventId: varchar("external_event_id", { length: 255 }).primaryKey(),
  allocationKey: text("allocation_key").notNull(),
  date: date("date", { mode: "string" }).notNull(),
  provider: varchar("provider", { length: 120 }).notNull(),
  amount: money("amount"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  resolvedWorkspaceId: bigint("resolved_workspace_id", { mode: "number" }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (table) => [index("unallocated_cost_date").on(table.date)]);

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type Workspace = typeof workspaces.$inferSelect;
export type Membership = typeof memberships.$inferSelect;
export type Campaign = typeof campaigns.$inferSelect;
export type Creative = typeof creatives.$inferSelect;
export type Approval = typeof approvals.$inferSelect;
export type Dashboard = typeof dashboards.$inferSelect;
export type ApiToken = typeof apiTokens.$inferSelect;


export const seoMetricsDaily = pgTable("seo_metrics_daily", {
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
  position: decimal("position", { precision: 9, scale: 3 }).notNull().default("0"),
  conversions: decimal("conversions", { precision: 12, scale: 2 }).notNull().default("0"),
  revenue: money("revenue"),
  source: varchar("source", { length: 30 }).notNull().default("search_console"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  uniqueIndex("seo_metric_tenant_dimensions").on(table.workspaceId, table.date, table.query, table.page, table.country, table.device, table.source),
  index("seo_metric_workspace_date").on(table.workspaceId, table.date),
  index("seo_metric_workspace_page").on(table.workspaceId, table.page),
]);

export const seoProjects = pgTable("seo_projects", {
  id: id(),
  workspaceId: tenantId(),
  ownerId: userId("owner_id"),
  createdBy: userId("created_by"),
  reviewedBy: optionalUserId("reviewed_by"),
  title: varchar("title", { length: 240 }).notNull(),
  targetQuery: varchar("target_query", { length: 1000 }).notNull(),
  targetPage: varchar("target_page", { length: 2000 }).notNull(),
  audience: text("audience").notNull(),
  searchIntent: varchar("search_intent", { length: 30 }).notNull().default("informational"),
  status: varchar("status", { length: 20 }).notNull().default("draft"),
  brief: jsonb("brief").$type<Record<string, unknown>>(),
  draft: text("draft"),
  inspection: jsonb("inspection").$type<Record<string, unknown>>(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  index("seo_project_workspace_status").on(table.workspaceId, table.status),
  index("seo_project_workspace_owner").on(table.workspaceId, table.ownerId),
]);

export const seoCostEvents = pgTable("seo_cost_events", {
  id: id(),
  workspaceId: tenantId(),
  projectId: bigint("project_id", { mode: "number" }).notNull(),
  externalEventId: varchar("external_event_id", { length: 255 }).notNull(),
  date: date("date", { mode: "string" }).notNull(),
  provider: varchar("provider", { length: 120 }).notNull(),
  category: varchar("category", { length: 30 }).notNull().default("content"),
  amount: money("amount"),
  createdAt: createdAt(),
}, (table) => [
  uniqueIndex("seo_cost_workspace_event").on(table.workspaceId, table.externalEventId),
  index("seo_cost_workspace_project_date").on(table.workspaceId, table.projectId, table.date),
]);

export const seoSites = pgTable("seo_sites", {
  id: id(),
  workspaceId: tenantId(),
  name: varchar("name", { length: 180 }).notNull(),
  baseUrl: varchar("base_url", { length: 2000 }).notNull(),
  authorizationConfirmed: boolean("authorization_confirmed").notNull().default(false),
  maxPages: integer("max_pages").notNull().default(20),
  scheduleJobId: bigint("schedule_job_id", { mode: "number" }),
  createdBy: userId("created_by"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  uniqueIndex("seo_site_workspace_url").on(table.workspaceId, table.baseUrl),
  uniqueIndex("seo_site_workspace_id").on(table.workspaceId, table.id),
]);

export const seoCrawlRuns = pgTable("seo_crawl_runs", {
  id: id(),
  workspaceId: tenantId(),
  siteId: bigint("site_id", { mode: "number" }).notNull(),
  triggerType: varchar("trigger_type", { length: 20 }).$type<"manual" | "scheduled" | "deployment">().notNull(),
  status: varchar("status", { length: 20 }).$type<"running" | "completed" | "failed">().notNull().default("running"),
  maxPages: integer("max_pages").notNull(),
  pagesCrawled: integer("pages_crawled").notNull().default(0),
  bytesRead: bigint("bytes_read", { mode: "number" }).notNull().default(0),
  error: text("error").notNull().default(""),
  createdBy: optionalUserId("created_by"),
  startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("seo_crawl_run_workspace_id").on(table.workspaceId, table.id),
  index("seo_crawl_run_site_started").on(table.workspaceId, table.siteId, table.startedAt),
]);

export const seoCrawlPages = pgTable("seo_crawl_pages", {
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
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
}, (table) => [
  uniqueIndex("seo_crawl_page_run_url").on(table.runId, table.url),
  uniqueIndex("seo_crawl_page_workspace_id").on(table.workspaceId, table.id),
  index("seo_crawl_page_site_url").on(table.workspaceId, table.siteId, table.url),
]);

export const seoIssues = pgTable("seo_issues", {
  id: id(),
  workspaceId: tenantId(),
  siteId: bigint("site_id", { mode: "number" }).notNull(),
  runId: bigint("run_id", { mode: "number" }),
  url: varchar("url", { length: 2000 }).notNull(),
  code: varchar("code", { length: 80 }).notNull(),
  severity: varchar("severity", { length: 10 }).$type<"critical" | "warning" | "info">().notNull(),
  message: text("message").notNull(),
  evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
  status: varchar("status", { length: 20 }).$type<"open" | "resolved" | "dismissed">().notNull().default("open"),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex("seo_issue_site_url_code").on(table.workspaceId, table.siteId, table.url, table.code),
  uniqueIndex("seo_issue_workspace_id").on(table.workspaceId, table.id),
  index("seo_issue_site_severity").on(table.workspaceId, table.siteId, table.status, table.severity),
]);

export const seoEvidence = pgTable("seo_evidence", {
  id: id(),
  workspaceId: tenantId(),
  siteId: bigint("site_id", { mode: "number" }).notNull(),
  kind: varchar("kind", { length: 40 }).$type<import("@contracts/advanced-seo").SeoEvidenceKind>().notNull(),
  source: varchar("source", { length: 40 }).$type<import("@contracts/advanced-seo").SeoEvidenceSource>().notNull(),
  sourceReference: varchar("source_reference", { length: 255 }).notNull(),
  observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
  externalCallMade: boolean("external_call_made").notNull().default(false),
  payload: jsonb("payload").$type<Record<string, unknown> | unknown[]>().notNull(),
  importedBy: optionalUserId("imported_by"),
  createdAt: createdAt(),
}, (table) => [
  uniqueIndex("seo_evidence_idempotency").on(table.workspaceId, table.siteId, table.kind, table.source, table.sourceReference),
  uniqueIndex("seo_evidence_workspace_id").on(table.workspaceId, table.id),
  index("seo_evidence_site_kind_observed").on(table.workspaceId, table.siteId, table.kind, table.observedAt),
]);

export const seoDeployments = pgTable("seo_deployments", {
  id: id(),
  workspaceId: tenantId(),
  siteId: bigint("site_id", { mode: "number" }).notNull(),
  projectId: bigint("project_id", { mode: "number" }).notNull(),
  provider: varchar("provider", { length: 20 }).$type<"wordpress">().notNull(),
  status: varchar("status", { length: 20 }).$type<"draft" | "submitted" | "published" | "verified" | "failed">().notNull().default("draft"),
  idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
  requestedBy: userId("requested_by"),
  reviewedBy: optionalUserId("reviewed_by"),
  externalId: varchar("external_id", { length: 255 }),
  targetUrl: varchar("target_url", { length: 2000 }),
  requestPayload: jsonb("request_payload").$type<Record<string, unknown>>().notNull().default({}),
  providerResponse: jsonb("provider_response").$type<Record<string, unknown>>(),
  verification: jsonb("verification").$type<Record<string, unknown>>(),
  error: text("error").notNull().default(""),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  uniqueIndex("seo_deployment_workspace_idempotency").on(table.workspaceId, table.idempotencyKey),
  uniqueIndex("seo_deployment_workspace_id").on(table.workspaceId, table.id),
  index("seo_deployment_site_created").on(table.workspaceId, table.siteId, table.createdAt),
]);

export const seoRecommendations = pgTable("seo_recommendations", {
  id: id(),
  workspaceId: tenantId(),
  siteId: bigint("site_id", { mode: "number" }).notNull(),
  url: varchar("url", { length: 2000 }).notNull().default(""),
  kind: varchar("kind", { length: 40 }).$type<"content_decay" | "technical_refresh" | "digital_pr" | "review_response" | "structured_data">().notNull(),
  status: varchar("status", { length: 30 }).$type<import("@contracts/advanced-seo").SeoRecommendationStatus>().notNull().default("open"),
  priority: varchar("priority", { length: 10 }).$type<"low" | "medium" | "high">().notNull().default("medium"),
  title: varchar("title", { length: 240 }).notNull(),
  rationale: text("rationale").notNull(),
  evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
  dueDate: date("due_date", { mode: "string" }),
  createdBy: optionalUserId("created_by"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  uniqueIndex("seo_recommendation_dedup").on(table.workspaceId, table.siteId, table.kind, table.url, table.title),
  uniqueIndex("seo_recommendation_workspace_id").on(table.workspaceId, table.id),
  index("seo_recommendation_site_status").on(table.workspaceId, table.siteId, table.status, table.dueDate),
]);

export const videoProjects = pgTable("video_projects", {
  id: id(),
  workspaceId: tenantId(),
  ownerId: userId("owner_id"),
  createdBy: userId("created_by"),
  reviewedBy: optionalUserId("reviewed_by"),
  title: varchar("title", { length: 240 }).notNull(),
  sourceContent: text("source_content").notNull(),
  aspectRatio: varchar("aspect_ratio", { length: 10 }).notNull().default("9:16"),
  status: varchar("status", { length: 20 }).notNull().default("draft"),
  rightsStatus: varchar("rights_status", { length: 20 }).notNull().default("unknown"),
  storyboard: jsonb("storyboard").$type<Record<string, unknown>>(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [index("video_project_workspace").on(table.workspaceId, table.updatedAt)]);

export const videoProductionRuns = pgTable("video_production_runs", {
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
}, (table) => [
  uniqueIndex("video_run_idempotency").on(table.workspaceId, table.idempotencyKey),
  index("video_run_workspace_project").on(table.workspaceId, table.projectId, table.createdAt),
]);

export const prospects = pgTable("prospects", {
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
}, (table) => [
  uniqueIndex("prospect_workspace_profile").on(table.workspaceId, table.profileUrl),
  index("prospect_workspace_owner").on(table.workspaceId, table.ownerId, table.status),
]);

export const outboundMessages = pgTable("outbound_messages", {
  id: id(),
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
}, (table) => [index("outbound_workspace_status").on(table.workspaceId, table.status)]);

export const decisionPolicies = pgTable("decision_policies", {
  id: id(),
  workspaceId: tenantId(),
  useCase: varchar("use_case", { length: 40 }).notNull(),
  mode: varchar("mode", { length: 20 }).notNull().default("shadow"),
  model: varchar("model", { length: 160 }).notNull().default("jev-latest"),
  minConfidence: decimal("min_confidence", { precision: 5, scale: 4 }).notNull().default("0.7000"),
  questionSetVersion: integer("question_set_version").notNull().default(1),
  enabled: boolean("enabled").notNull().default(true),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  uniqueIndex("decision_policy_workspace_use_case").on(table.workspaceId, table.useCase),
  index("decision_policy_workspace_enabled").on(table.workspaceId, table.enabled),
]);

export const decisionRuns = pgTable("decision_runs", {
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
  minConfidence: decimal("min_confidence", { precision: 5, scale: 4 }).notNull(),
  answers: jsonb("answers").$type<Record<string, unknown>>(),
  recommendedRoute: varchar("recommended_route", { length: 80 }),
  confidence: decimal("confidence", { precision: 5, scale: 4 }),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  latencyMs: integer("latency_ms"),
  costUsd: decimal("cost_usd", { precision: 18, scale: 8 }).notNull().default("0"),
  externalCallMade: boolean("external_call_made").notNull().default(false),
  deterministicResult: jsonb("deterministic_result").$type<Record<string, unknown>>(),
  error: text("error"),
  reviewDisposition: varchar("review_disposition", { length: 20 }).notNull().default("pending"),
  finalRoute: varchar("final_route", { length: 80 }),
  reviewNotes: text("review_notes"),
  reviewedBy: optionalUserId("reviewed_by"),
  createdAt: createdAt(),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("decision_run_workspace_idempotency").on(table.workspaceId, table.idempotencyKey),
  index("decision_run_workspace_created").on(table.workspaceId, table.createdAt),
  index("decision_run_workspace_policy").on(table.workspaceId, table.policyId),
  index("decision_run_workspace_review").on(table.workspaceId, table.reviewDisposition),
]);

export const serviceRequests = pgTable("service_requests", {
  id: id(),
  workspaceId: tenantId(),
  decisionRunId: bigint("decision_run_id", { mode: "number" }),
  requestedBy: userId("requested_by"),
  requestText: text("request_text").notNull(),
  zone: varchar("zone", { length: 30 }).notNull(),
  requestedHours: decimal("requested_hours", { precision: 5, scale: 2 }).notNull(),
  urgent: boolean("urgent").notNull().default(false),
  serviceType: varchar("service_type", { length: 40 }),
  status: varchar("status", { length: 20 }).notNull(),
  quote: jsonb("quote").$type<Record<string, unknown>>(),
  idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
  createdAt: createdAt(),
}, (table) => [
  uniqueIndex("service_request_workspace_idempotency").on(table.workspaceId, table.idempotencyKey),
  index("service_request_workspace_created").on(table.workspaceId, table.createdAt),
]);

export const marketProfiles = pgTable("market_profiles", {
  id: id(),
  workspaceId: tenantId(),
  countryCode: varchar("country_code", { length: 2 }).notNull(),
  domainId: varchar("domain_id", { length: 64 }).notNull(),
  currency: varchar("currency", { length: 3 }).notNull(),
  businessName: varchar("business_name", { length: 160 }).notNull(),
  location: varchar("location", { length: 160 }).notNull(),
  checklist: jsonb("checklist").$type<Record<string, boolean>>().notNull().default({}),
  growthPlans: jsonb("growth_plans").$type<Partial<Record<AdvertisingPlatform, DraftAdPlan>>>().notNull().default({}),
  liteMode: boolean("lite_mode").notNull().default(false),
  status: varchar("status", { length: 20 }).$type<"active" | "paused">().notNull().default("active"),
  activatedAt: timestamp("activated_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: updatedAt(),
}, (table) => [
  uniqueIndex("market_profile_workspace_country_domain").on(table.workspaceId, table.countryCode, table.domainId),
  index("market_profile_workspace_country").on(table.workspaceId, table.countryCode),
]);

export const offlineSales = pgTable("offline_sales", {
  id: id(),
  workspaceId: tenantId(),
  marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
  campaignId: bigint("campaign_id", { mode: "number" }),
  saleReference: varchar("sale_reference", { length: 120 }).notNull(),
  saleDate: date("sale_date", { mode: "string" }).notNull(),
  amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
  currency: varchar("currency", { length: 3 }).notNull(),
  paymentMethod: varchar("payment_method", { length: 20 }).$type<PaymentMethod>().notNull(),
  paymentReference: varchar("payment_reference", { length: 160 }),
  customerReference: varchar("customer_reference", { length: 120 }).notNull().default("not_recorded"),
  description: text("description").notNull().default(""),
  source: varchar("source", { length: 10 }).$type<"manual" | "csv" | "seed">().notNull().default("manual"),
  settlementStatus: varchar("settlement_status", { length: 20 }).$type<SettlementStatus>().notNull().default("pending"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  uniqueIndex("offline_sale_profile_reference").on(table.workspaceId, table.marketProfileId, table.saleReference),
  uniqueIndex("offline_sale_profile_payment").on(table.workspaceId, table.marketProfileId, table.paymentReference),
  index("offline_sale_profile_date").on(table.workspaceId, table.marketProfileId, table.saleDate),
  index("offline_sale_payment_lookup").on(table.workspaceId, table.marketProfileId, table.paymentReference),
]);

export const paymentSettlements = pgTable("payment_settlements", {
  id: id(),
  workspaceId: tenantId(),
  marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
  saleId: bigint("sale_id", { mode: "number" }),
  settlementReference: varchar("settlement_reference", { length: 120 }).notNull(),
  settlementDate: date("settlement_date", { mode: "string" }).notNull(),
  amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
  feeMinor: bigint("fee_minor", { mode: "number" }).notNull().default(0),
  currency: varchar("currency", { length: 3 }).notNull(),
  provider: varchar("provider", { length: 100 }).notNull(),
  paymentReference: varchar("payment_reference", { length: 160 }).notNull(),
  status: varchar("status", { length: 20 }).$type<PaymentSettlementStatus>().notNull().default("unmatched"),
  matchReason: text("match_reason"),
  source: varchar("source", { length: 10 }).$type<"csv" | "seed">().notNull().default("csv"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  uniqueIndex("payment_settlement_profile_reference").on(table.workspaceId, table.marketProfileId, table.settlementReference),
  uniqueIndex("payment_settlement_profile_payment").on(table.workspaceId, table.marketProfileId, table.paymentReference),
  uniqueIndex("payment_settlement_profile_sale").on(table.workspaceId, table.marketProfileId, table.saleId),
  index("payment_settlement_profile_date").on(table.workspaceId, table.marketProfileId, table.settlementDate),
  index("payment_settlement_profile_status").on(table.workspaceId, table.marketProfileId, table.status),
]);

export const customerHandoffs = pgTable("customer_handoffs", {
  id: id(),
  workspaceId: tenantId(),
  marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
  createdBy: userId("created_by"),
  channel: varchar("channel", { length: 20 }).notNull().default("whatsapp"),
  customerName: varchar("customer_name", { length: 120 }).notNull(),
  phoneE164: varchar("phone_e164", { length: 16 }).notNull(),
  enquiryContext: text("enquiry_context").notNull(),
  message: text("message").notNull(),
  status: varchar("status", { length: 20 }).$type<"prepared" | "link_clicked">().notNull().default("prepared"),
  externalCallMade: boolean("external_call_made").notNull().default(false),
  idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
  linkClickedAt: timestamp("link_clicked_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (table) => [
  uniqueIndex("customer_handoff_workspace_idempotency").on(table.workspaceId, table.idempotencyKey),
  index("customer_handoff_profile_created").on(table.workspaceId, table.marketProfileId, table.createdAt),
]);

export const commercialAgreements = pgTable("commercial_agreements", {
  id: id(),
  workspaceId: tenantId(),
  marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
  version: integer("version").notNull(),
  status: varchar("status", { length: 20 }).$type<AgreementStatus>().notNull().default("draft"),
  feeBasisPoints: integer("fee_basis_points").notNull(),
  attributionWindowDays: integer("attribution_window_days").notNull(),
  eligibleChannels: jsonb("eligible_channels").$type<RevenueChannel[]>().notNull(),
  repeatPurchasesEligible: boolean("repeat_purchases_eligible").notNull().default(false),
  processingFeesReduceBase: boolean("processing_fees_reduce_base").notNull().default(false),
  refundWindowDays: integer("refund_window_days").notNull().default(0),
  partialPaymentRule: varchar("partial_payment_rule", { length: 30 }).$type<"full_collection_only">().notNull().default("full_collection_only"),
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
}, (table) => [
  uniqueIndex("commercial_agreement_workspace_profile_version").on(table.workspaceId, table.marketProfileId, table.version),
  index("commercial_agreement_profile_status").on(table.workspaceId, table.marketProfileId, table.status),
]);

export const revenueReadiness = pgTable("revenue_readiness", {
  id: id(),
  workspaceId: tenantId(),
  marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
  contributionPerSaleMinor: bigint("contribution_per_sale_minor", { mode: "number" }).notNull(),
  monthlyCapacitySales: integer("monthly_capacity_sales").notNull(),
  responseOwner: varchar("response_owner", { length: 160 }).notNull(),
  responseHours: varchar("response_hours", { length: 240 }).notNull(),
  expectedMonthlyEligibleRevenueMinor: bigint("expected_monthly_eligible_revenue_minor", { mode: "number" }).notNull(),
  monthlyOperatingCostMinor: bigint("monthly_operating_cost_minor", { mode: "number" }).notNull(),
  lawfulFulfilmentConfirmed: boolean("lawful_fulfilment_confirmed").notNull().default(false),
  accurateRecordsConfirmed: boolean("accurate_records_confirmed").notNull().default(false),
  mediaSpendSeparateConfirmed: boolean("media_spend_separate_confirmed").notNull().default(false),
  currency: varchar("currency", { length: 3 }).notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [uniqueIndex("revenue_readiness_workspace_profile").on(table.workspaceId, table.marketProfileId)]);

export const revenueEnquiries = pgTable("revenue_enquiries", {
  id: id(),
  workspaceId: tenantId(),
  marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
  agreementId: bigint("agreement_id", { mode: "number" }).notNull(),
  campaignId: bigint("campaign_id", { mode: "number" }),
  enquiryReference: varchar("enquiry_reference", { length: 120 }).notNull(),
  customerReference: varchar("customer_reference", { length: 120 }).notNull(),
  sourceChannel: varchar("source_channel", { length: 20 }).$type<RevenueChannel>().notNull(),
  enquiryDate: date("enquiry_date", { mode: "string" }).notNull(),
  customerClass: varchar("customer_class", { length: 20 }).$type<CustomerClass>().notNull().default("unknown"),
  permissionBasis: varchar("permission_basis", { length: 40 }).notNull(),
  responseOwner: varchar("response_owner", { length: 160 }).notNull(),
  stage: varchar("stage", { length: 20 }).$type<EnquiryStage>().notNull().default("new"),
  qualificationNote: text("qualification_note").notNull().default(""),
  lostReason: text("lost_reason").notNull().default(""),
  respondedAt: timestamp("responded_at", { withTimezone: true }),
  createdBy: userId("created_by"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  uniqueIndex("revenue_enquiry_profile_reference").on(table.workspaceId, table.marketProfileId, table.enquiryReference),
  index("revenue_enquiry_profile_date").on(table.workspaceId, table.marketProfileId, table.enquiryDate),
  index("revenue_enquiry_customer").on(table.workspaceId, table.marketProfileId, table.customerReference, table.enquiryDate),
]);

export const revenueAssessments = pgTable("revenue_assessments", {
  id: id(),
  workspaceId: tenantId(),
  marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
  agreementId: bigint("agreement_id", { mode: "number" }).notNull(),
  enquiryId: bigint("enquiry_id", { mode: "number" }),
  saleId: bigint("sale_id", { mode: "number" }).notNull(),
  settlementId: bigint("settlement_id", { mode: "number" }),
  cashCollectionConfirmed: boolean("cash_collection_confirmed").notNull().default(false),
  state: varchar("state", { length: 30 }).$type<AssessmentState>().notNull(),
  evidenceTier: varchar("evidence_tier", { length: 30 }).$type<EvidenceTier>().notNull(),
  customerClass: varchar("customer_class", { length: 20 }).$type<CustomerClass>().notNull(),
  grossMinor: bigint("gross_minor", { mode: "number" }).notNull(),
  processingFeeMinor: bigint("processing_fee_minor", { mode: "number" }).notNull().default(0),
  adjustmentMinor: bigint("adjustment_minor", { mode: "number" }).notNull().default(0),
  eligibleMinor: bigint("eligible_minor", { mode: "number" }).notNull().default(0),
  feeMinor: bigint("fee_minor", { mode: "number" }).notNull().default(0),
  currency: varchar("currency", { length: 3 }).notNull(),
  reasonCodes: jsonb("reason_codes").$type<string[]>().notNull().default([]),
  explanation: text("explanation").notNull(),
  disputeReason: text("dispute_reason").notNull().default(""),
  disputedBy: optionalUserId("disputed_by"),
  disputedAt: timestamp("disputed_at", { withTimezone: true }),
  assessedBy: userId("assessed_by"),
  assessedAt: timestamp("assessed_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  uniqueIndex("revenue_assessment_workspace_sale").on(table.workspaceId, table.saleId),
  index("revenue_assessment_profile_state").on(table.workspaceId, table.marketProfileId, table.state),
  index("revenue_assessment_enquiry").on(table.workspaceId, table.enquiryId),
]);

export const revenueAdjustments = pgTable("revenue_adjustments", {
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
}, (table) => [
  uniqueIndex("revenue_adjustment_external_reference").on(table.workspaceId, table.assessmentId, table.type, table.externalReference),
  index("revenue_adjustment_profile_date").on(table.workspaceId, table.marketProfileId, table.occurredDate),
]);

export const revenueStatements = pgTable("revenue_statements", {
  id: id(),
  workspaceId: tenantId(),
  marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
  statementReference: varchar("statement_reference", { length: 120 }).notNull(),
  periodStart: date("period_start", { mode: "string" }).notNull(),
  periodEnd: date("period_end", { mode: "string" }).notNull(),
  currency: varchar("currency", { length: 3 }).notNull(),
  status: varchar("status", { length: 20 }).$type<"issued" | "disputed" | "paid" | "void">().notNull().default("issued"),
  eligibleMinor: bigint("eligible_minor", { mode: "number" }).notNull(),
  feeMinor: bigint("fee_minor", { mode: "number" }).notNull(),
  notes: text("notes").notNull().default(""),
  createdBy: userId("created_by"),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
}, (table) => [
  uniqueIndex("revenue_statement_workspace_reference").on(table.workspaceId, table.statementReference),
  index("revenue_statement_profile_period").on(table.workspaceId, table.marketProfileId, table.periodStart, table.periodEnd),
]);

export const revenueStatementLines = pgTable("revenue_statement_lines", {
  id: id(),
  workspaceId: tenantId(),
  statementId: bigint("statement_id", { mode: "number" }).notNull(),
  assessmentId: bigint("assessment_id", { mode: "number" }).notNull(),
  agreementVersion: integer("agreement_version").notNull(),
  saleReference: varchar("sale_reference", { length: 120 }).notNull(),
  direction: varchar("direction", { length: 10 }).$type<"charge" | "credit">().notNull(),
  grossMinor: bigint("gross_minor", { mode: "number" }).notNull(),
  adjustmentMinor: bigint("adjustment_minor", { mode: "number" }).notNull(),
  eligibleMinor: bigint("eligible_minor", { mode: "number" }).notNull(),
  feeMinor: bigint("fee_minor", { mode: "number" }).notNull(),
  explanation: text("explanation").notNull(),
  createdAt: createdAt(),
}, (table) => [
  uniqueIndex("revenue_statement_line_statement_assessment").on(table.workspaceId, table.statementId, table.assessmentId),
  index("revenue_statement_line_assessment").on(table.workspaceId, table.assessmentId),
]);

export const conversionFeedback = pgTable("conversion_feedback", {
  id: id(),
  workspaceId: tenantId(),
  marketProfileId: bigint("market_profile_id", { mode: "number" }).notNull(),
  assessmentId: bigint("assessment_id", { mode: "number" }).notNull(),
  provider: varchar("provider", { length: 20 }).$type<ConversionProvider>().notNull(),
  conversionName: varchar("conversion_name", { length: 120 }).notNull(),
  idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
  payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
  status: varchar("status", { length: 20 }).$type<"prepared" | "blocked">().notNull(),
  externalCallMade: boolean("external_call_made").notNull().default(false),
  providerAccepted: boolean("provider_accepted").notNull().default(false),
  blockedReason: text("blocked_reason").notNull().default(""),
  createdBy: userId("created_by"),
  createdAt: createdAt(),
}, (table) => [
  uniqueIndex("conversion_feedback_provider_assessment_name").on(table.workspaceId, table.provider, table.assessmentId, table.conversionName),
  uniqueIndex("conversion_feedback_workspace_idempotency").on(table.workspaceId, table.idempotencyKey),
  index("conversion_feedback_profile").on(table.workspaceId, table.marketProfileId, table.createdAt),
]);

export const revenueExperiments = pgTable("revenue_experiments", {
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
  baselineEnquiries: integer("baseline_enquiries").notNull().default(0),
  comparisonEnquiries: integer("comparison_enquiries").notNull().default(0),
  baselineSales: integer("baseline_sales").notNull().default(0),
  comparisonSales: integer("comparison_sales").notNull().default(0),
  controlledDesignConfirmed: boolean("controlled_design_confirmed").notNull().default(false),
  status: varchar("status", { length: 30 }).$type<ExperimentStatus>().notNull().default("draft"),
  conclusion: varchar("conclusion", { length: 40 }).$type<ExperimentConclusion>().notNull().default("not_evaluated"),
  resultNote: text("result_note").notNull().default(""),
  createdBy: userId("created_by"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [index("revenue_experiment_profile").on(table.workspaceId, table.marketProfileId, table.startDate)]);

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
