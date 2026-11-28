import {
  bigint,
  boolean,
  date,
  decimal,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";

const tenantId = (column = "workspaceId") =>
  bigint(column, { mode: "number", unsigned: true }).notNull();
const userId = (column = "userId") =>
  bigint(column, { mode: "number", unsigned: true }).notNull();
const optionalUserId = (column = "userId") =>
  bigint(column, { mode: "number", unsigned: true });
const money = (column: string) => decimal(column, { precision: 16, scale: 2 }).notNull().default("0");

export const users = mysqlTable("users", {
  id: serial("id").primaryKey(),
  unionId: varchar("unionId", { length: 255 }).notNull().unique(),
  name: varchar("name", { length: 255 }),
  email: varchar("email", { length: 320 }),
  avatar: text("avatar"),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull().$onUpdate(() => new Date()),
  lastSignInAt: timestamp("lastSignInAt").defaultNow().notNull(),
});

export const workspaces = mysqlTable("workspaces", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 160 }).notNull(),
  slug: varchar("slug", { length: 170 }).notNull().unique(),
  brandUrl: varchar("brandUrl", { length: 500 }),
  currency: varchar("currency", { length: 3 }).notNull().default("USD"),
  attributionModel: mysqlEnum("attributionModel", ["last_click", "first_click", "linear"])
    .notNull()
    .default("last_click"),
  monthlySpendCap: money("monthlySpendCap"),
  isDemo: boolean("isDemo").notNull().default(false),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull().$onUpdate(() => new Date()),
});

export const memberships = mysqlTable(
  "memberships",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    userId: userId(),
    role: mysqlEnum("role", ["owner", "admin", "marketer", "analyst", "viewer"]).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("membership_workspace_user").on(table.workspaceId, table.userId),
    index("membership_user").on(table.userId),
  ],
);

export const connections = mysqlTable(
  "connections",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    provider: varchar("provider", { length: 80 }).notNull(),
    accountName: varchar("accountName", { length: 180 }).notNull(),
    externalAccountId: varchar("externalAccountId", { length: 255 }),
    status: mysqlEnum("status", ["connected", "action_required", "not_connected", "error"])
      .notNull()
      .default("not_connected"),
    access: mysqlEnum("access", ["read", "write"]).notNull().default("read"),
    lastSyncAt: timestamp("lastSyncAt"),
    config: json("config").$type<Record<string, unknown>>(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [index("connection_workspace").on(table.workspaceId)],
);

export const campaigns = mysqlTable(
  "campaigns",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    connectionId: bigint("connectionId", { mode: "number", unsigned: true }),
    ownerId: optionalUserId("ownerId"),
    externalId: varchar("externalId", { length: 255 }),
    name: varchar("name", { length: 220 }).notNull(),
    channel: mysqlEnum("channel", ["meta", "google", "tiktok", "linkedin", "email", "organic"]).notNull(),
    objective: varchar("objective", { length: 160 }).notNull().default("conversions"),
    status: mysqlEnum("status", ["active", "paused", "draft", "archived"]).notNull().default("draft"),
    dailyBudget: money("dailyBudget"),
    isBrand: boolean("isBrand").notNull().default(false),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull().$onUpdate(() => new Date()),
  },
  (table) => [index("campaign_workspace_owner").on(table.workspaceId, table.ownerId)],
);

export const performanceDaily = mysqlTable(
  "performance_daily",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    campaignId: bigint("campaignId", { mode: "number", unsigned: true }).notNull(),
    ownerId: optionalUserId("ownerId"),
    date: date("date", { mode: "string" }).notNull(),
    spend: money("spend"),
    platformRevenue: money("platformRevenue"),
    impressions: int("impressions").notNull().default(0),
    clicks: int("clicks").notNull().default(0),
    conversions: decimal("conversions", { precision: 12, scale: 2 }).notNull().default("0"),
    source: mysqlEnum("source", ["demo", "csv", "api", "warehouse"]).notNull().default("api"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull().$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("performance_campaign_date_source").on(table.campaignId, table.date, table.source),
    index("performance_workspace_date").on(table.workspaceId, table.date),
    index("performance_workspace_owner").on(table.workspaceId, table.ownerId),
  ],
);

export const revenueEvents = mysqlTable(
  "revenue_events",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    campaignId: bigint("campaignId", { mode: "number", unsigned: true }).notNull(),
    ownerId: optionalUserId("ownerId"),
    externalOrderId: varchar("externalOrderId", { length: 255 }).notNull(),
    customerKey: varchar("customerKey", { length: 255 }).notNull(),
    date: date("date", { mode: "string" }).notNull(),
    revenue: money("revenue"),
    ltvRevenue: money("ltvRevenue"),
    isNewCustomer: boolean("isNewCustomer").notNull().default(true),
    attributionModel: mysqlEnum("attributionModel", ["last_click", "first_click", "linear"])
      .notNull()
      .default("last_click"),
    attributionWeight: decimal("attributionWeight", { precision: 7, scale: 4 }).notNull().default("1"),
    source: mysqlEnum("source", ["demo", "csv", "api", "warehouse"]).notNull().default("api"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("revenue_order_campaign_model").on(table.externalOrderId, table.campaignId, table.attributionModel),
    index("revenue_workspace_date").on(table.workspaceId, table.date),
    index("revenue_workspace_owner").on(table.workspaceId, table.ownerId),
  ],
);

export const creatives = mysqlTable(
  "creatives",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    campaignId: bigint("campaignId", { mode: "number", unsigned: true }),
    ownerId: optionalUserId("ownerId"),
    title: varchar("title", { length: 220 }).notNull(),
    format: mysqlEnum("format", ["static", "ugc", "video", "email", "landing_page"]).notNull(),
    status: mysqlEnum("status", ["draft", "in_review", "approved", "published", "archived"])
      .notNull()
      .default("draft"),
    prompt: text("prompt"),
    concept: json("concept").$type<Record<string, unknown>>(),
    storageKey: varchar("storageKey", { length: 512 }),
    rightsStatus: mysqlEnum("rightsStatus", ["unknown", "cleared", "restricted"]).notNull().default("unknown"),
    clarityScore: int("clarityScore"),
    evidenceScore: int("evidenceScore"),
    distinctivenessScore: int("distinctivenessScore"),
    brandScore: int("brandScore"),
    landingMatchScore: int("landingMatchScore"),
    reviewNotes: text("reviewNotes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull().$onUpdate(() => new Date()),
  },
  (table) => [index("creative_workspace_status").on(table.workspaceId, table.status)],
);

export const swipeItems = mysqlTable(
  "swipe_items",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    createdBy: userId("createdBy"),
    title: varchar("title", { length: 220 }).notNull(),
    platform: varchar("platform", { length: 80 }).notNull(),
    sourceUrl: varchar("sourceUrl", { length: 1000 }).notNull(),
    storageKey: varchar("storageKey", { length: 512 }),
    tags: json("tags").$type<string[]>().notNull(),
    notes: text("notes"),
    performanceNote: text("performanceNote"),
    rightsNote: text("rightsNote"),
    isFavorite: boolean("isFavorite").notNull().default(false),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [index("swipe_workspace").on(table.workspaceId)],
);

export const agentRuns = mysqlTable(
  "agent_runs",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    createdBy: userId("createdBy"),
    kind: varchar("kind", { length: 80 }).notNull(),
    status: mysqlEnum("status", ["queued", "running", "waiting_review", "completed", "failed", "blocked"])
      .notNull()
      .default("queued"),
    input: json("input").$type<Record<string, unknown>>().notNull(),
    output: json("output").$type<Record<string, unknown>>(),
    modelId: varchar("modelId", { length: 255 }),
    error: text("error"),
    idempotencyKey: varchar("idempotencyKey", { length: 255 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    completedAt: timestamp("completedAt"),
  },
  (table) => [
    uniqueIndex("agent_run_idempotency").on(table.idempotencyKey),
    index("agent_run_workspace").on(table.workspaceId, table.createdAt),
  ],
);

export const approvals = mysqlTable(
  "approvals",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    agentRunId: bigint("agentRunId", { mode: "number", unsigned: true }),
    campaignId: bigint("campaignId", { mode: "number", unsigned: true }),
    requestedBy: userId("requestedBy"),
    reviewedBy: optionalUserId("reviewedBy"),
    title: varchar("title", { length: 240 }).notNull(),
    actionType: mysqlEnum("actionType", ["budget_change", "campaign_pause", "campaign_resume", "keyword_add", "negative_keyword", "publish_creative"]).notNull(),
    rationale: text("rationale").notNull(),
    payload: json("payload").$type<Record<string, unknown>>().notNull(),
    riskLevel: mysqlEnum("riskLevel", ["low", "medium", "high"]).notNull().default("medium"),
    status: mysqlEnum("status", ["pending", "approved", "rejected", "executed", "failed", "blocked", "rolled_back"])
      .notNull()
      .default("pending"),
    currentValue: varchar("currentValue", { length: 255 }),
    proposedValue: varchar("proposedValue", { length: 255 }),
    spendImpact: money("spendImpact"),
    validateOnly: boolean("validateOnly").notNull().default(true),
    executionLog: text("executionLog"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    reviewedAt: timestamp("reviewedAt"),
    executedAt: timestamp("executedAt"),
  },
  (table) => [index("approval_workspace_status").on(table.workspaceId, table.status)],
);

export const auditLogs = mysqlTable(
  "audit_logs",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    actorId: optionalUserId("actorId"),
    action: varchar("action", { length: 120 }).notNull(),
    entityType: varchar("entityType", { length: 80 }).notNull(),
    entityId: varchar("entityId", { length: 80 }).notNull(),
    metadata: json("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [index("audit_workspace_created").on(table.workspaceId, table.createdAt)],
);

export const toolRuns = mysqlTable(
  "tool_runs",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    userId: userId(),
    provider: varchar("provider", { length: 100 }).notNull(),
    toolName: varchar("toolName", { length: 140 }).notNull(),
    status: mysqlEnum("status", ["queued", "running", "completed", "failed", "blocked"]).notNull(),
    input: json("input").$type<Record<string, unknown>>().notNull(),
    output: json("output").$type<Record<string, unknown>>(),
    externalRunId: varchar("externalRunId", { length: 255 }),
    cost: money("cost"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    completedAt: timestamp("completedAt"),
  },
  (table) => [index("tool_run_workspace").on(table.workspaceId, table.createdAt)],
);

export const dashboards = mysqlTable(
  "dashboards",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    ownerId: userId("ownerId"),
    title: varchar("title", { length: 180 }).notNull(),
    description: text("description"),
    config: json("config").$type<Record<string, unknown>>().notNull(),
    visibility: mysqlEnum("visibility", ["private", "workspace", "published"]).notNull().default("workspace"),
    publishToken: varchar("publishToken", { length: 80 }).unique(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull().$onUpdate(() => new Date()),
  },
  (table) => [index("dashboard_workspace").on(table.workspaceId)],
);

export const scheduledJobs = mysqlTable("scheduled_jobs", {
  id: serial("id").primaryKey(),
  workspaceId: tenantId(),
  createdBy: userId("createdBy"),
  name: varchar("name", { length: 180 }).notNull(),
  kind: mysqlEnum("kind", ["performance_snapshot", "warehouse_sync", "creative_review"]).notNull(),
  frequency: mysqlEnum("frequency", ["hourly", "daily", "weekly"]).notNull(),
  enabled: boolean("enabled").notNull().default(true),
  config: json("config").$type<Record<string, unknown>>(),
  lastRunAt: timestamp("lastRunAt"),
  nextRunAt: timestamp("nextRunAt").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export const apiTokens = mysqlTable(
  "api_tokens",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    userId: userId(),
    name: varchar("name", { length: 120 }).notNull(),
    prefix: varchar("prefix", { length: 20 }).notNull(),
    tokenHash: varchar("tokenHash", { length: 64 }).notNull().unique(),
    scopes: json("scopes").$type<string[]>().notNull(),
    lastUsedAt: timestamp("lastUsedAt"),
    expiresAt: timestamp("expiresAt"),
    revokedAt: timestamp("revokedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [index("api_token_workspace").on(table.workspaceId)],
);

export const syncRuns = mysqlTable("sync_runs", {
  id: serial("id").primaryKey(),
  workspaceId: tenantId(),
  connectionId: bigint("connectionId", { mode: "number", unsigned: true }),
  status: mysqlEnum("status", ["running", "completed", "failed", "blocked"]).notNull(),
  rowsRead: int("rowsRead").notNull().default(0),
  rowsWritten: int("rowsWritten").notNull().default(0),
  message: text("message"),
  startedAt: timestamp("startedAt").defaultNow().notNull(),
  completedAt: timestamp("completedAt"),
});

export const costEvents = mysqlTable(
  "cost_events",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    campaignId: bigint("campaignId", { mode: "number", unsigned: true }),
    ownerId: optionalUserId("ownerId"),
    externalEventId: varchar("externalEventId", { length: 255 }).notNull().unique(),
    date: date("date", { mode: "string" }).notNull(),
    category: mysqlEnum("category", ["ai_tool", "media", "infrastructure", "payment", "creator"]).notNull(),
    provider: varchar("provider", { length: 120 }).notNull(),
    amount: money("amount"),
    source: mysqlEnum("source", ["demo", "csv", "api", "warehouse", "kubecost"]).notNull().default("api"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [index("cost_workspace_date").on(table.workspaceId, table.date)],
);

export const geoMetrics = mysqlTable(
  "geo_metrics",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    campaignId: bigint("campaignId", { mode: "number", unsigned: true }).notNull(),
    ownerId: optionalUserId("ownerId"),
    date: date("date", { mode: "string" }).notNull(),
    countryCode: varchar("countryCode", { length: 2 }).notNull(),
    regionCode: varchar("regionCode", { length: 20 }).notNull(),
    h3Index: varchar("h3Index", { length: 20 }),
    spend: money("spend"),
    revenue: money("revenue"),
    clicks: int("clicks").notNull().default(0),
    conversions: decimal("conversions", { precision: 12, scale: 2 }).notNull().default("0"),
    source: mysqlEnum("source", ["demo", "api", "warehouse", "sedona"]).notNull().default("warehouse"),
  },
  (table) => [
    uniqueIndex("geo_campaign_date_region_source").on(table.campaignId, table.date, table.countryCode, table.regionCode, table.source),
    index("geo_workspace_date").on(table.workspaceId, table.date),
  ],
);

export const ledgerTransfers = mysqlTable(
  "ledger_transfers",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    campaignId: bigint("campaignId", { mode: "number", unsigned: true }),
    externalEventId: varchar("externalEventId", { length: 255 }).notNull().unique(),
    tigerbeetleTransferId: varchar("tigerbeetleTransferId", { length: 80 }),
    debitAccount: varchar("debitAccount", { length: 80 }).notNull(),
    creditAccount: varchar("creditAccount", { length: 80 }).notNull(),
    amountMinor: bigint("amountMinor", { mode: "number", unsigned: true }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    status: mysqlEnum("status", ["pending", "posted", "rejected", "voided"]).notNull(),
    rail: mysqlEnum("rail", ["internal", "mojaloop", "stripe", "manual"]).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [index("ledger_workspace_created").on(table.workspaceId, table.createdAt)],
);

export const storedFiles = mysqlTable(
  "stored_files",
  {
    id: serial("id").primaryKey(),
    workspaceId: tenantId(),
    ownerId: userId("ownerId"),
    creativeId: bigint("creativeId", { mode: "number", unsigned: true }),
    key: varchar("key", { length: 512 }).notNull().unique(),
    fileName: varchar("fileName", { length: 512 }).notNull(),
    size: bigint("size", { mode: "number", unsigned: true }).notNull(),
    contentType: varchar("contentType", { length: 160 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [index("stored_file_workspace_owner").on(table.workspaceId, table.ownerId)],
);

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type Workspace = typeof workspaces.$inferSelect;
export type Membership = typeof memberships.$inferSelect;
export type Campaign = typeof campaigns.$inferSelect;
export type Creative = typeof creatives.$inferSelect;
export type Approval = typeof approvals.$inferSelect;
