import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  auditLogs,
  campaigns,
  connections,
  crmLeads,
  memberships,
  users,
  workspaceInvitations,
  workspaces,
} from "@db/pg-schema";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import {
  assertUser,
  assertWorkspaceAdmin,
  assertWorkspaceRead,
  assertWorkspaceWrite,
} from "./access";
import { ensureDemoWorkspace, ensureUserWorkspace } from "./seed";
import { getDb, withSystemTransaction, withTenantTransaction } from "./queries/connection";
import { provisionWorkspaceRecord } from "./queries/identity";
import { recordAudit } from "./audit";
import { publicAppUrl, sendInvitationEmail } from "./invitation-mail";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
// Currencies a workspace can report in. New workspaces default to NGN (migration 0030).
export const workspaceCurrencies = ["NGN", "USD", "EUR", "GBP", "GHS", "KES", "ZAR"] as const;

export const workspaceRouter = createRouter({
  bootstrap: publicQuery.query(async ({ ctx }) => {
    const demo = await ensureDemoWorkspace();
    if (!ctx.user)
      return {
        workspaces: [demo],
        activeWorkspaceId: demo.id,
        readOnlyDemo: true,
      };
    const owned = await ensureUserWorkspace(ctx.user);
    return {
      workspaces: [...owned, demo],
      activeWorkspaceId: owned[0]?.id ?? demo.id,
      readOnlyDemo: false,
    };
  }),

  get: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    const access = await assertWorkspaceRead(ctx, input.workspaceId);
    return {
      ...access.workspace,
      role: access.membership?.role ?? "viewer",
      readOnlyDemo: access.readOnlyDemo,
    };
  }),

  create: authedQuery
    .input(
      z.object({
        name: z.string().trim().min(2).max(160),
        brandUrl: z.string().url().max(500).refine((value) => /^https?:\/\//i.test(value), "Brand URL must start with http:// or https://").optional().or(z.literal("")),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const user = assertUser(ctx);
      const suffix = crypto.randomUUID().slice(0, 8);
      const slug = `${input.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 80)}-${suffix}`;
      const workspace = await provisionWorkspaceRecord({
        userId: user.id,
        name: input.name,
        slug,
        brandUrl: input.brandUrl || null,
        monthlySpendCap: "10000",
        isDemo: false,
      });
      if (!workspace)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Workspace provisioning failed",
        });
      return { id: workspace.id };
    }),

  updateSettings: authedQuery
    .input(
      workspaceInput.extend({
        name: z.string().trim().min(2).max(160).optional(),
        brandUrl: z.string().url().max(500).refine((value) => /^https?:\/\//i.test(value), "Brand URL must start with http:// or https://").optional().or(z.literal("")),
        attributionModel: z
          .enum(["last_click", "first_click", "linear"])
          .optional(),
        monthlySpendCap: z.number().nonnegative().max(100_000_000).optional(),
        currency: z.enum(workspaceCurrencies).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      await getDb()
        .update(workspaces)
        .set({
          name: input.name,
          brandUrl: input.brandUrl,
          attributionModel: input.attributionModel,
          monthlySpendCap: input.monthlySpendCap?.toFixed(2),
          currency: input.currency,
        })
        .where(eq(workspaces.id, input.workspaceId));
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "workspace.settings_updated",
        entityType: "workspace",
        entityId: input.workspaceId,
        metadata: { attributionModel: input.attributionModel, currency: input.currency },
      });
      return { ok: true };
    }),

  members: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb()
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        avatar: users.avatar,
        role: memberships.role,
        suspendedAt: memberships.suspendedAt,
        joinedAt: memberships.createdAt,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.workspaceId, input.workspaceId));
  }),

  invite: authedQuery
    .input(
      workspaceInput.extend({
        email: z.string().trim().email().max(320),
        role: z.enum(["admin", "marketer", "analyst", "viewer"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      const email = input.email.toLowerCase();
      const token = randomBytes(32).toString("base64url");
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const expiresAt = new Date(Date.now() + 7 * 86_400_000);
      await getDb()
        .update(workspaceInvitations)
        .set({ cancelledAt: new Date() })
        .where(
          and(
            eq(workspaceInvitations.workspaceId, input.workspaceId),
            eq(workspaceInvitations.email, email),
            isNull(workspaceInvitations.acceptedAt),
            isNull(workspaceInvitations.cancelledAt)
          )
        );
      const [invitation] = await getDb()
        .insert(workspaceInvitations)
        .values({
          workspaceId: input.workspaceId,
          email,
          role: input.role,
          tokenHash,
          invitedBy: ctx.user!.id,
          expiresAt,
        })
        .returning({ id: workspaceInvitations.id });
      const acceptUrl = `${publicAppUrl(ctx.req.url)}/settings?invite=${encodeURIComponent(token)}`;
      const workspace = await getDb().query.workspaces.findFirst({ where: eq(workspaces.id, input.workspaceId) });
      const emailSent = await sendInvitationEmail({
        to: email,
        workspaceName: workspace?.name ?? "a workspace",
        inviterName: ctx.user!.name ?? ctx.user!.email ?? "A colleague",
        role: input.role,
        acceptUrl,
        expiresAt,
      });
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "workspace.invitation_created",
        entityType: "workspace_invitation",
        entityId: invitation.id,
        metadata: { email, role: input.role, emailSent },
      });
      return {
        id: invitation.id,
        token,
        acceptUrl,
        emailSent,
        expiresAt,
        message: emailSent
          ? `Invitation emailed to ${email}. You can also copy the link below and send it yourself.`
          : "Invitation created. Copy the link below and send it to your colleague; email sending is not set up yet.",
      };
    }),

  invitations: authedQuery
    .input(workspaceInput)
    .query(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      return getDb()
        .select({
          id: workspaceInvitations.id,
          email: workspaceInvitations.email,
          role: workspaceInvitations.role,
          expiresAt: workspaceInvitations.expiresAt,
          acceptedAt: workspaceInvitations.acceptedAt,
          cancelledAt: workspaceInvitations.cancelledAt,
          createdAt: workspaceInvitations.createdAt,
        })
        .from(workspaceInvitations)
        .where(eq(workspaceInvitations.workspaceId, input.workspaceId))
        .orderBy(desc(workspaceInvitations.createdAt))
        .limit(100);
    }),

  acceptInvitation: authedQuery
    .input(z.object({ token: z.string().trim().min(32).max(128) }))
    .mutation(async ({ ctx, input }) => {
      if (!ctx.user!.email)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Verify your email address first: open the email Marketing Engine sent when you signed up, click the link, then accept again.",
        });
      const tokenHash = createHash("sha256").update(input.token).digest("hex");
      const result = await withSystemTransaction(null, () =>
        getDb().execute(
          sql`SELECT * FROM accept_workspace_invitation(${tokenHash}, ${ctx.user!.id}, ${ctx.user!.email})`
        )
      );
      const row = result.rows[0] as
        { workspace_id?: number | string; role?: string } | undefined;
      const acceptedWorkspaceId = Number(row?.workspace_id);
      if (
        !Number.isSafeInteger(acceptedWorkspaceId) ||
        acceptedWorkspaceId <= 0 ||
        !row?.role
      )
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Invitation is invalid, expired, cancelled, already accepted, or addressed to another email",
        });
      // The audit row belongs to the workspace, and audit_logs is tenant-isolated (RLS): write it in that
      // workspace's context. In the system context the insert was refused and the request answered 500
      // even though the membership had been saved.
      await withTenantTransaction({ workspaceId: acceptedWorkspaceId, userId: ctx.user!.id }, () =>
        recordAudit({
          workspaceId: acceptedWorkspaceId,
          actorId: ctx.user!.id,
          action: "workspace.invitation_accepted",
          entityType: "membership",
          entityId: ctx.user!.id,
          metadata: { role: row.role },
        })
      );
      return {
        workspaceId: acceptedWorkspaceId,
        role: row.role,
        message: "Invitation accepted. Workspace access is now active.",
      };
    }),

  cancelInvitation: authedQuery
    .input(workspaceInput.extend({ invitationId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      const result = await getDb()
        .update(workspaceInvitations)
        .set({ cancelledAt: new Date() })
        .where(
          and(
            eq(workspaceInvitations.workspaceId, input.workspaceId),
            eq(workspaceInvitations.id, input.invitationId),
            isNull(workspaceInvitations.acceptedAt),
            isNull(workspaceInvitations.cancelledAt)
          )
        );
      if (!result.rowCount)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Pending invitation not found",
        });
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "workspace.invitation_cancelled",
        entityType: "workspace_invitation",
        entityId: input.invitationId,
      });
      return {
        ok: true,
        message: "Invitation cancelled. Its token can no longer be accepted.",
      };
    }),

  setMemberSuspended: authedQuery
    .input(
      workspaceInput.extend({
        memberUserId: z.number().int().positive(),
        suspended: z.boolean(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      if (input.memberUserId === ctx.user!.id)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Use another workspace administrator to change your own access",
        });
      const target = await getDb().query.memberships.findFirst({
        where: and(
          eq(memberships.workspaceId, input.workspaceId),
          eq(memberships.userId, input.memberUserId)
        ),
      });
      if (!target || target.role === "owner")
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "A non-owner workspace membership was not found",
        });
      await getDb()
        .update(memberships)
        .set({
          suspendedAt: input.suspended ? new Date() : null,
          suspendedBy: input.suspended ? ctx.user!.id : null,
        })
        .where(
          and(
            eq(memberships.workspaceId, input.workspaceId),
            eq(memberships.userId, input.memberUserId)
          )
        );
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: input.suspended
          ? "workspace.member_suspended"
          : "workspace.member_restored",
        entityType: "membership",
        entityId: input.memberUserId,
      });
      return {
        ok: true,
        message: input.suspended
          ? "Member access suspended. Existing sessions can no longer enter this workspace."
          : "Member access restored.",
      };
    }),

  removeMember: authedQuery
    .input(workspaceInput.extend({ memberUserId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      if (input.memberUserId === ctx.user!.id)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Use another workspace administrator to remove your own access",
        });
      const target = await getDb().query.memberships.findFirst({
        where: and(
          eq(memberships.workspaceId, input.workspaceId),
          eq(memberships.userId, input.memberUserId)
        ),
      });
      if (!target || target.role === "owner")
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "A non-owner workspace membership was not found",
        });
      await getDb()
        .delete(memberships)
        .where(
          and(
            eq(memberships.workspaceId, input.workspaceId),
            eq(memberships.userId, input.memberUserId)
          )
        );
      await getDb()
        .update(crmLeads)
        .set({ assignedTo: null })
        .where(
          and(
            eq(crmLeads.workspaceId, input.workspaceId),
            eq(crmLeads.assignedTo, input.memberUserId)
          )
        );
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "workspace.member_removed",
        entityType: "membership",
        entityId: input.memberUserId,
      });
      return {
        ok: true,
        message:
          "Membership removed and lead assignments cleared. Historical audit authorship remains intact.",
      };
    }),

  connections: publicQuery
    .input(workspaceInput)
    .query(async ({ ctx, input }) => {
      await assertWorkspaceRead(ctx, input.workspaceId);
      return getDb()
        .select()
        .from(connections)
        .where(eq(connections.workspaceId, input.workspaceId))
        .orderBy(connections.provider);
    }),

  configureConnection: authedQuery
    .input(
      workspaceInput.extend({
        provider: z.string().min(2).max(80),
        accountName: z.string().trim().min(2).max(180),
        externalAccountId: z.string().trim().max(255).optional(),
        access: z.enum(["read", "write"]).default("read"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      if (["csv", "rest"].includes(input.provider)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "CSV and the ingestion API are configured through their dedicated workflows",
        });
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
      const [{ id }] = await getDb()
        .insert(connections)
        .values({
          workspaceId: input.workspaceId,
          provider: input.provider,
          accountName: input.accountName,
          externalAccountId: input.externalAccountId || null,
          access: input.access,
          status: "action_required",
          config: { credentialStatus: "server_environment_required", adapter },
        })
        .returning();
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "connection.registered",
        entityType: "connection",
        entityId: id,
        metadata: {
          provider: input.provider,
          status: "action_required",
          adapter,
        },
      });
      return {
        id,
        status: "action_required",
        message:
          "Account metadata saved. No connection test ran and no external request was made; server credentials and a real provider response are still required.",
      };
    }),

  campaigns: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb()
      .select({ campaign: campaigns, ownerName: users.name })
      .from(campaigns)
      .leftJoin(users, eq(users.id, campaigns.ownerId))
      .where(eq(campaigns.workspaceId, input.workspaceId))
      .orderBy(campaigns.name);
  }),

  createCampaign: authedQuery
    .input(
      workspaceInput.extend({
        name: z.string().trim().min(2).max(220),
        channel: z.enum([
          "meta",
          "google",
          "tiktok",
          "linkedin",
          "email",
          "organic",
        ]),
        ownerId: z.number().int().positive(),
        dailyBudget: z.number().nonnegative().max(10_000_000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const owner = await getDb().query.memberships.findFirst({
        where: and(
          eq(memberships.workspaceId, input.workspaceId),
          eq(memberships.userId, input.ownerId)
        ),
      });
      if (!owner)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "The campaign owner must be a workspace member",
        });
      const [{ id }] = await getDb()
        .insert(campaigns)
        .values({
          workspaceId: input.workspaceId,
          ownerId: input.ownerId,
          name: input.name,
          channel: input.channel,
          dailyBudget: input.dailyBudget.toFixed(2),
          status: "draft",
        })
        .returning();
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "campaign.created",
        entityType: "campaign",
        entityId: id,
      });
      return { id };
    }),

  audit: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb()
      .select({ log: auditLogs, actorName: users.name })
      .from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.actorId))
      .where(eq(auditLogs.workspaceId, input.workspaceId))
      .orderBy(desc(auditLogs.createdAt))
      .limit(50);
  }),
});
