import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  auditLogs,
  campaigns,
  connections,
  memberships,
  users,
  workspaces,
} from "@db/pg-schema";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import { assertUser, assertWorkspaceAdmin, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { ensureDemoWorkspace, ensureUserWorkspace } from "./seed";
import { getDb } from "./queries/connection";
import { findUserByEmailRecord, provisionWorkspaceRecord } from "./queries/identity";
import { recordAudit } from "./audit";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });

export const workspaceRouter = createRouter({
  bootstrap: publicQuery.query(async ({ ctx }) => {
    const demo = await ensureDemoWorkspace();
    if (!ctx.user) return { workspaces: [demo], activeWorkspaceId: demo.id, readOnlyDemo: true };
    const owned = await ensureUserWorkspace(ctx.user);
    return { workspaces: [...owned, demo], activeWorkspaceId: owned[0]?.id ?? demo.id, readOnlyDemo: false };
  }),

  get: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    const access = await assertWorkspaceRead(ctx, input.workspaceId);
    return { ...access.workspace, role: access.membership?.role ?? "viewer", readOnlyDemo: access.readOnlyDemo };
  }),

  create: authedQuery.input(z.object({
    name: z.string().trim().min(2).max(160),
    brandUrl: z.string().url().max(500).optional().or(z.literal("")),
  })).mutation(async ({ ctx, input }) => {
    const user = assertUser(ctx);
    const suffix = crypto.randomUUID().slice(0, 8);
    const slug = `${input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80)}-${suffix}`;
    const workspace = await provisionWorkspaceRecord({
      userId: user.id,
      name: input.name,
      slug,
      brandUrl: input.brandUrl || null,
      monthlySpendCap: "10000",
      isDemo: false,
    });
    if (!workspace) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Workspace provisioning failed" });
    return { id: workspace.id };
  }),

  updateSettings: authedQuery.input(workspaceInput.extend({
    name: z.string().trim().min(2).max(160).optional(),
    brandUrl: z.string().url().max(500).optional().or(z.literal("")),
    attributionModel: z.enum(["last_click", "first_click", "linear"]).optional(),
    monthlySpendCap: z.number().nonnegative().max(100_000_000).optional(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    await getDb().update(workspaces).set({
      name: input.name,
      brandUrl: input.brandUrl,
      attributionModel: input.attributionModel,
      monthlySpendCap: input.monthlySpendCap?.toFixed(2),
    }).where(eq(workspaces.id, input.workspaceId));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "workspace.settings_updated", entityType: "workspace", entityId: input.workspaceId, metadata: { attributionModel: input.attributionModel } });
    return { ok: true };
  }),

  members: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb().select({ id: users.id, name: users.name, email: users.email, avatar: users.avatar, role: memberships.role, joinedAt: memberships.createdAt })
      .from(memberships).innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.workspaceId, input.workspaceId));
  }),

  invite: authedQuery.input(workspaceInput.extend({
    email: z.string().email(),
    role: z.enum(["admin", "marketer", "analyst", "viewer"]),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const user = await findUserByEmailRecord(input.email.toLowerCase());
    if (!user) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This person needs to sign in once before they can be added. No invitation email was sent." });
    await getDb().insert(memberships).values({ workspaceId: input.workspaceId, userId: user.id, role: input.role })
      .onConflictDoUpdate({
        target: [memberships.workspaceId, memberships.userId],
        set: { role: input.role },
      });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "workspace.member_upserted", entityType: "membership", entityId: user.id, metadata: { role: input.role } });
    return { ok: true };
  }),

  connections: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb().select().from(connections).where(eq(connections.workspaceId, input.workspaceId)).orderBy(connections.provider);
  }),

  configureConnection: authedQuery.input(workspaceInput.extend({
    provider: z.string().min(2).max(80),
    accountName: z.string().trim().min(2).max(180),
    externalAccountId: z.string().trim().max(255).optional(),
    access: z.enum(["read", "write"]).default("read"),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    if (["csv", "rest"].includes(input.provider)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "CSV and the ingestion API are configured through their dedicated workflows" });
    }
    const adapters: Record<string, string> = {
      meta: "meta_graph",
      google_ads: "google_ads_rest",
      search_console: "search_console_v1",
      apollo: "apollo_business_match",
      resend: "resend_email",
      firecrawl: "firecrawl_scrape",
    };
    const adapter = adapters[input.provider] ?? "external_provider_required";
    const [{ id }] = await getDb().insert(connections).values({
      workspaceId: input.workspaceId,
      provider: input.provider,
      accountName: input.accountName,
      externalAccountId: input.externalAccountId || null,
      access: input.access,
      status: "action_required",
      config: { credentialStatus: "server_environment_required", adapter },
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "connection.registered", entityType: "connection", entityId: id, metadata: { provider: input.provider, status: "action_required", adapter } });
    return { id, status: "action_required", message: "Account metadata saved. No connection test ran and no external request was made; server credentials and a real provider response are still required." };
  }),

  campaigns: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb().select({ campaign: campaigns, ownerName: users.name })
      .from(campaigns).leftJoin(users, eq(users.id, campaigns.ownerId))
      .where(eq(campaigns.workspaceId, input.workspaceId)).orderBy(campaigns.name);
  }),

  createCampaign: authedQuery.input(workspaceInput.extend({
    name: z.string().trim().min(2).max(220),
    channel: z.enum(["meta", "google", "tiktok", "linkedin", "email", "organic"]),
    ownerId: z.number().int().positive(),
    dailyBudget: z.number().nonnegative().max(10_000_000),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const owner = await getDb().query.memberships.findFirst({ where: and(eq(memberships.workspaceId, input.workspaceId), eq(memberships.userId, input.ownerId)) });
    if (!owner) throw new TRPCError({ code: "BAD_REQUEST", message: "The campaign owner must be a workspace member" });
    const [{ id }] = await getDb().insert(campaigns).values({
      workspaceId: input.workspaceId,
      ownerId: input.ownerId,
      name: input.name,
      channel: input.channel,
      dailyBudget: input.dailyBudget.toFixed(2),
      status: "draft",
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "campaign.created", entityType: "campaign", entityId: id });
    return { id };
  }),

  audit: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb().select({ log: auditLogs, actorName: users.name })
      .from(auditLogs).leftJoin(users, eq(users.id, auditLogs.actorId))
      .where(eq(auditLogs.workspaceId, input.workspaceId)).orderBy(desc(auditLogs.createdAt)).limit(50);
  }),
});
