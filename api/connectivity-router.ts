import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  automationRuns,
  connections,
  connectorDeadLetters,
  notifications,
  oauthGrants,
  scheduledJobs,
  syncRuns,
  tenantCredentials,
} from "@db/pg-schema";
import {
  assertWorkspaceAdmin,
  assertWorkspaceRead,
  assertWorkspaceWrite,
} from "./access";
import { recordAudit } from "./audit";
import {
  executeAutomationRun,
  synchronizeConnection,
} from "./connectivity-engine";
import { sealSecret, sealText } from "./credential-vault";
import { ProviderConfigurationError } from "./providers/http";
import { authedQuery, createRouter, publicQuery } from "./middleware";
import {
  directCredentialProviders,
  oauthAuthorization,
  refreshTenantSecret,
  requireConnection,
  revokeTenantSecret,
  testTenantConnection,
} from "./providers/tenant";
import { getDb } from "./queries/connection";
import { connectorCapabilities } from "@contracts/catalog";
import { normalizePostizBaseUrl, POSTIZ_CLOUD_API_BASE } from "@contracts/postiz";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const connectionInput = workspaceInput.extend({
  connectionId: z.number().int().positive(),
});
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function nextRun(frequency: "hourly" | "daily" | "weekly"): Date {
  return new Date(
    Date.now() +
      (frequency === "hourly"
        ? 3_600_000
        : frequency === "weekly"
          ? 604_800_000
          : 86_400_000)
  );
}

function throwProviderError(error: unknown): never {
  if (error instanceof ProviderConfigurationError)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: error.message,
    });
  throw error;
}

export const connectivityRouter = createRouter({
  overview: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const db = getDb();
    const [
      connectionRows,
      credentialRows,
      runs,
      deadLetters,
      jobs,
      automation,
      notices,
    ] = await Promise.all([
      db
        .select()
        .from(connections)
        .where(eq(connections.workspaceId, input.workspaceId))
        .orderBy(connections.provider, connections.accountName),
      db
        .select({
          connectionId: tenantCredentials.connectionId,
          keyVersion: tenantCredentials.keyVersion,
          scopes: tenantCredentials.scopes,
          expiresAt: tenantCredentials.expiresAt,
          lastTestedAt: tenantCredentials.lastTestedAt,
          revokedAt: tenantCredentials.revokedAt,
          updatedAt: tenantCredentials.updatedAt,
        })
        .from(tenantCredentials)
        .where(eq(tenantCredentials.workspaceId, input.workspaceId)),
      db
        .select()
        .from(syncRuns)
        .where(eq(syncRuns.workspaceId, input.workspaceId))
        .orderBy(desc(syncRuns.startedAt))
        .limit(50),
      db
        .select()
        .from(connectorDeadLetters)
        .where(eq(connectorDeadLetters.workspaceId, input.workspaceId))
        .orderBy(desc(connectorDeadLetters.createdAt))
        .limit(50),
      db
        .select()
        .from(scheduledJobs)
        .where(eq(scheduledJobs.workspaceId, input.workspaceId))
        .orderBy(desc(scheduledJobs.createdAt)),
      db
        .select()
        .from(automationRuns)
        .where(eq(automationRuns.workspaceId, input.workspaceId))
        .orderBy(desc(automationRuns.startedAt))
        .limit(80),
      db
        .select()
        .from(notifications)
        .where(eq(notifications.workspaceId, input.workspaceId))
        .orderBy(desc(notifications.createdAt))
        .limit(50),
    ]);
    const credentials = new Map(
      credentialRows.map(row => [row.connectionId, row])
    );
    return {
      connections: connectionRows.map(connection => ({
        id: connection.id,
        provider: connection.provider,
        accountName: connection.accountName,
        externalAccountId: connection.externalAccountId,
        status: connection.status,
        access: connection.access,
        lastSyncAt: connection.lastSyncAt,
        createdAt: connection.createdAt,
        shop:
          typeof connection.config?.shop === "string"
            ? connection.config.shop
            : null,
        postizBaseUrl: connection.provider === "postiz" && typeof connection.config?.baseUrl === "string"
          ? connection.config.baseUrl
          : null,
        credential: credentials.get(connection.id) ?? null,
        oauthSupported: (["google_ads", "meta"] as string[]).includes(
          connection.provider
        ),
        directCredentialSupported: (
          directCredentialProviders as readonly string[]
        ).includes(connection.provider),
      })),
      connectorCapabilities,
      syncRuns: runs,
      deadLetters: deadLetters.map(row => ({ ...row, payload: undefined })),
      jobs,
      automationRuns: automation,
      notifications: notices,
      limits: {
        maxSyncPagesPerResource: 5,
        pageSize: 100,
        oauthStateMinutes: 10,
        automaticProviderRetries: 0,
      },
    };
  }),

  saveDirectCredential: authedQuery
    .input(
      workspaceInput.extend({
        provider: z.enum(directCredentialProviders),
        accountName: z.string().trim().min(2).max(180),
        externalAccountId: z.string().trim().max(255).optional(),
        credential: z.string().trim().min(8).max(16_384),
        credentialKind: z.enum(["api_key", "access_token"]),
        shop: z.string().trim().max(255).optional(),
        postizBaseUrl: z.string().trim().max(500).optional(),
        fromEmail: z.string().trim().email().max(320).optional(),
        inboundEmail: z.string().trim().email().max(320).optional(),
        webhookSecret: z.string().trim().min(8).max(4096).optional(),
        appSecret: z.string().trim().min(8).max(4096).optional(),
        verifyToken: z.string().trim().min(16).max(512).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      if (input.provider === "whatsapp" && !input.externalAccountId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "WhatsApp requires a phone number ID",
        });
      if (input.provider === "meta_page") {
        if (!input.externalAccountId || !/^\d{3,30}$/.test(input.externalAccountId))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Facebook Page publishing requires the numeric Page ID",
          });
        if (input.credentialKind !== "access_token")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Facebook Page publishing requires a Page access token",
          });
      }
      let postizBaseUrl: string | null = null;
      if (input.provider === "postiz") {
        try {
          postizBaseUrl = normalizePostizBaseUrl(input.postizBaseUrl ?? POSTIZ_CLOUD_API_BASE);
        } catch (error) {
          throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "Invalid Postiz API base URL" });
        }
      }
      if (input.provider === "ga4") {
        if (!input.externalAccountId || !/^\d{1,20}$/.test(input.externalAccountId))
          throw new TRPCError({ code: "BAD_REQUEST", message: "GA4 requires the numeric property ID" });
        if (input.credentialKind !== "access_token")
          throw new TRPCError({ code: "BAD_REQUEST", message: "GA4 synchronization requires an OAuth access token with Analytics Data API read access" });
      }
      if (input.provider === "resend" && !input.fromEmail)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Resend requires the verified sender address used for campaigns",
        });
      if (
        input.provider === "shopify" &&
        (!input.shop ||
          !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(input.shop))
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Enter the exact *.myshopify.com domain",
        });
      const db = getDb();
      const [connection] = await db
        .insert(connections)
        .values({
          workspaceId: input.workspaceId,
          provider: input.provider,
          accountName: input.accountName,
          externalAccountId: input.externalAccountId || null,
          status: "action_required",
          access: input.provider === "meta_page" || input.provider === "postiz" ? "write" : "read",
          config: {
            credentialStatus: "tenant_owned_encrypted",
            ...(input.shop ? { shop: input.shop } : {}),
            ...(postizBaseUrl ? { baseUrl: postizBaseUrl, postizCredentialKind: input.credentialKind } : {}),
            ...(input.fromEmail ? { fromEmail: input.fromEmail.toLowerCase() } : {}),
            ...(input.inboundEmail ? { inboundEmail: input.inboundEmail.toLowerCase() } : {}),
            webhookSigningConfigured: Boolean(input.webhookSecret || input.appSecret),
            webhookVerificationConfigured: Boolean(input.verifyToken),
          },
        })
        .returning();
      const sealed = sealSecret(
        {
          ...(input.credentialKind === "api_key"
            ? { apiKey: input.credential }
            : { accessToken: input.credential }),
          ...(input.webhookSecret ? { webhookSecret: input.webhookSecret } : {}),
          ...(input.appSecret ? { appSecret: input.appSecret } : {}),
          ...(input.verifyToken ? { verifyToken: input.verifyToken } : {}),
        },
        input.workspaceId,
        connection.id
      );
      await db
        .insert(tenantCredentials)
        .values({
          workspaceId: input.workspaceId,
          connectionId: connection.id,
          ciphertext: sealed.ciphertext,
          keyVersion: sealed.keyVersion,
          scopes: [],
        });
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "connection.credential_saved",
        entityType: "connection",
        entityId: connection.id,
        metadata: {
          provider: input.provider,
          storage: "aes_256_gcm",
          plaintextReturned: false,
        },
      });
      return {
        id: connection.id,
        status: "action_required",
        message:
          "Credential encrypted and saved. Run a connection test before treating it as connected.",
      };
    }),

  startOAuth: authedQuery
    .input(connectionInput)
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      const connection = await requireConnection(
        input.workspaceId,
        input.connectionId
      );
      if (!(["google_ads", "meta"] as string[]).includes(connection.provider))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This provider does not use the OAuth adapter",
        });
      const provider = connection.provider as "google_ads" | "meta";
      const state = randomBytes(32).toString("base64url");
      const verifier =
        provider === "google_ads"
          ? randomBytes(48).toString("base64url")
          : null;
      const stateHash = sha256(state);
      const sealedVerifier = verifier
        ? sealText(verifier, `oauth-verifier:${stateHash}`)
        : null;
      const redirectUri = `${new URL(ctx.req.url).origin}/api/connections/oauth/callback`;
      let url: string;
      try {
        url = oauthAuthorization(provider, {
          state,
          redirectUri,
          codeChallenge: verifier
            ? createHash("sha256").update(verifier).digest("base64url")
            : undefined,
        });
      } catch (error) {
        throwProviderError(error);
      }
      await getDb()
        .insert(oauthGrants)
        .values({
          workspaceId: input.workspaceId,
          connectionId: input.connectionId,
          stateHash,
          codeVerifierCiphertext: sealedVerifier?.ciphertext ?? null,
          expiresAt: new Date(Date.now() + 600_000),
        });
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "connection.oauth_started",
        entityType: "connection",
        entityId: input.connectionId,
        metadata: {
          provider,
          pkce: Boolean(verifier),
          statePersistedAs: "sha256",
        },
      });
      return { url, expiresInSeconds: 600 };
    }),

  testConnection: authedQuery
    .input(connectionInput)
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      let externalCallMade = false;
      try {
        const result = await testTenantConnection(
          input.workspaceId,
          input.connectionId,
          () => {
            externalCallMade = true;
          }
        );
        await getDb()
          .update(connections)
          .set({
            status: "connected",
            externalAccountId: result.externalAccountId ?? undefined,
            accountName: result.accountName,
          })
          .where(
            and(
              eq(connections.workspaceId, input.workspaceId),
              eq(connections.id, input.connectionId)
            )
          );
        await getDb()
          .update(tenantCredentials)
          .set({ lastTestedAt: new Date(), revokedAt: null })
          .where(
            and(
              eq(tenantCredentials.workspaceId, input.workspaceId),
              eq(tenantCredentials.connectionId, input.connectionId)
            )
          );
        await recordAudit({
          workspaceId: input.workspaceId,
          actorId: ctx.user!.id,
          action: "connection.test_succeeded",
          entityType: "connection",
          entityId: input.connectionId,
          metadata: { provider: result.provider, externalCallMade },
        });
        return {
          status: "connected" as const,
          externalCallMade,
          externalAccountId: result.externalAccountId,
          accountName: result.accountName,
        };
      } catch (error) {
        await getDb()
          .update(connections)
          .set({ status: externalCallMade ? "error" : "action_required" })
          .where(
            and(
              eq(connections.workspaceId, input.workspaceId),
              eq(connections.id, input.connectionId)
            )
          );
        await recordAudit({
          workspaceId: input.workspaceId,
          actorId: ctx.user!.id,
          action: "connection.test_failed",
          entityType: "connection",
          entityId: input.connectionId,
          metadata: { externalCallMade },
        });
        throwProviderError(error);
      }
    }),

  refresh: authedQuery
    .input(connectionInput)
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      let externalCallMade = false;
      try {
        const refreshed = await refreshTenantSecret(
          input.workspaceId,
          input.connectionId,
          () => {
            externalCallMade = true;
          }
        );
        const sealed = sealSecret(
          refreshed.secret,
          input.workspaceId,
          input.connectionId
        );
        await getDb()
          .update(tenantCredentials)
          .set({
            ciphertext: sealed.ciphertext,
            keyVersion: sealed.keyVersion,
            expiresAt: refreshed.expiresAt,
            scopes: refreshed.scopes,
            revokedAt: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(tenantCredentials.workspaceId, input.workspaceId),
              eq(tenantCredentials.connectionId, input.connectionId)
            )
          );
        await getDb()
          .update(connections)
          .set({ status: "connected" })
          .where(
            and(
              eq(connections.workspaceId, input.workspaceId),
              eq(connections.id, input.connectionId)
            )
          );
        await recordAudit({
          workspaceId: input.workspaceId,
          actorId: ctx.user!.id,
          action: "connection.token_refreshed",
          entityType: "connection",
          entityId: input.connectionId,
          metadata: { externalCallMade },
        });
        return { status: "connected" as const, expiresAt: refreshed.expiresAt };
      } catch (error) {
        await recordAudit({
          workspaceId: input.workspaceId,
          actorId: ctx.user!.id,
          action: "connection.token_refresh_failed",
          entityType: "connection",
          entityId: input.connectionId,
          metadata: { externalCallMade },
        });
        throwProviderError(error);
      }
    }),

  revoke: authedQuery
    .input(connectionInput)
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      let externalCallMade = false;
      try {
        const revoked = await revokeTenantSecret(
          input.workspaceId,
          input.connectionId,
          () => {
            externalCallMade = true;
          }
        );
        await getDb()
          .update(tenantCredentials)
          .set({ revokedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(tenantCredentials.workspaceId, input.workspaceId),
              eq(tenantCredentials.connectionId, input.connectionId)
            )
          );
        await getDb()
          .update(connections)
          .set({ status: "not_connected" })
          .where(
            and(
              eq(connections.workspaceId, input.workspaceId),
              eq(connections.id, input.connectionId)
            )
          );
        await recordAudit({
          workspaceId: input.workspaceId,
          actorId: ctx.user!.id,
          action: "connection.credential_revoked",
          entityType: "connection",
          entityId: input.connectionId,
          metadata: {
            providerRevoked: revoked.providerRevoked,
            externalCallMade,
          },
        });
        return {
          status: "not_connected" as const,
          providerRevoked: revoked.providerRevoked,
          externalCallMade,
          message: revoked.providerRevoked
            ? "The provider accepted the revocation request and local use is disabled."
            : "Local use is disabled. This adapter does not claim remote provider revocation.",
        };
      } catch (error) {
        await recordAudit({
          workspaceId: input.workspaceId,
          actorId: ctx.user!.id,
          action: "connection.credential_revoke_failed",
          entityType: "connection",
          entityId: input.connectionId,
          metadata: { externalCallMade },
        });
        throwProviderError(error);
      }
    }),

  syncNow: authedQuery
    .input(
      connectionInput.extend({
        mode: z
          .enum(["incremental", "backfill", "manual"])
          .default("incremental"),
        idempotencyKey: z.string().trim().min(12).max(255),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const result = await synchronizeConnection(input);
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "connection.sync_requested",
        entityType: "sync_run",
        entityId: result.runId,
        metadata: {
          status: result.status,
          rowsRead: result.rowsRead,
          rowsWritten: result.rowsWritten,
          externalCallMade: result.externalCallMade,
          idempotent: result.idempotent,
        },
      });
      return result;
    }),

  resolveDeadLetter: authedQuery
    .input(workspaceInput.extend({ deadLetterId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      const result = await getDb()
        .update(connectorDeadLetters)
        .set({ status: "resolved", resolvedAt: new Date() })
        .where(
          and(
            eq(connectorDeadLetters.workspaceId, input.workspaceId),
            eq(connectorDeadLetters.id, input.deadLetterId),
            eq(connectorDeadLetters.status, "open")
          )
        );
      if (!result.rowCount)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Open dead-letter item not found",
        });
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "connection.dead_letter_resolved",
        entityType: "connector_dead_letter",
        entityId: input.deadLetterId,
      });
      return {
        ok: true,
        message:
          "The quarantine item was closed. No source row was replayed automatically.",
      };
    }),

  createJob: authedQuery
    .input(
      workspaceInput.extend({
        name: z.string().trim().min(2).max(180),
        kind: z.enum([
          "performance_snapshot",
          "warehouse_sync",
          "creative_review",
          "performance_report",
        ]),
        frequency: z.enum(["hourly", "daily", "weekly"]),
        connectionId: z.number().int().positive().optional(),
        lookbackDays: z.number().int().min(1).max(90).optional(),
        freshnessHours: z.number().int().min(1).max(720).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      if (input.kind === "warehouse_sync") {
        if (!input.connectionId)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Warehouse synchronization requires a connection",
          });
        await requireConnection(input.workspaceId, input.connectionId);
      }
      const [job] = await getDb()
        .insert(scheduledJobs)
        .values({
          workspaceId: input.workspaceId,
          createdBy: ctx.user!.id,
          name: input.name,
          kind: input.kind,
          frequency: input.frequency,
          nextRunAt: nextRun(input.frequency),
          config: {
            ...(input.connectionId ? { connectionId: input.connectionId } : {}),
            ...(input.kind === "performance_report" ? {
              lookbackDays: input.lookbackDays ?? 30,
              freshnessHours: input.freshnessHours ?? 48,
            } : {}),
          },
        })
        .returning();
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "automation.executable_job_created",
        entityType: "scheduled_job",
        entityId: job.id,
        metadata: { kind: input.kind },
      });
      return { id: job.id };
    }),

  runJob: authedQuery
    .input(
      workspaceInput.extend({
        jobId: z.number().int().positive(),
        idempotencyKey: z.string().trim().min(12).max(255),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const job = await getDb().query.scheduledJobs.findFirst({
        where: and(
          eq(scheduledJobs.workspaceId, input.workspaceId),
          eq(scheduledJobs.id, input.jobId)
        ),
      });
      if (!job)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Scheduled job not found",
        });
      const existing = await getDb().query.automationRuns.findFirst({
        where: and(
          eq(automationRuns.workspaceId, input.workspaceId),
          eq(automationRuns.idempotencyKey, input.idempotencyKey)
        ),
      });
      if (existing) return existing;
      const [run] = await getDb()
        .insert(automationRuns)
        .values({
          workspaceId: input.workspaceId,
          jobId: job.id,
          kind: job.kind,
          idempotencyKey: input.idempotencyKey,
        })
        .returning();
      await executeAutomationRun(run.id, input.workspaceId, ctx.user!.id);
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "automation.run_completed",
        entityType: "automation_run",
        entityId: run.id,
        metadata: { kind: job.kind },
      });
      return getDb().query.automationRuns.findFirst({
        where: eq(automationRuns.id, run.id),
      });
    }),

  readNotification: authedQuery
    .input(
      workspaceInput.extend({ notificationId: z.number().int().positive() })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      await getDb()
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.workspaceId, input.workspaceId),
            eq(notifications.id, input.notificationId)
          )
        );
      return { ok: true };
    }),
});
