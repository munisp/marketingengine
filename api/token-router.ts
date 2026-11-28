import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { apiTokens } from "@db/schema";
import { createRouter, authedQuery } from "./middleware";
import { assertWorkspaceAdmin } from "./access";
import { getDb } from "./queries/connection";
import { mintToken } from "./token-auth";
import { recordAudit } from "./audit";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });

export const tokenRouter = createRouter({
  list: authedQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    return getDb().select({
      id: apiTokens.id,
      name: apiTokens.name,
      prefix: apiTokens.prefix,
      scopes: apiTokens.scopes,
      lastUsedAt: apiTokens.lastUsedAt,
      expiresAt: apiTokens.expiresAt,
      revokedAt: apiTokens.revokedAt,
      createdAt: apiTokens.createdAt,
    }).from(apiTokens)
      .where(eq(apiTokens.workspaceId, input.workspaceId))
      .orderBy(desc(apiTokens.createdAt));
  }),

  create: authedQuery.input(workspaceInput.extend({
    name: z.string().trim().min(2).max(120),
    scopes: z.array(z.enum(["metrics:write", "costs:write", "analytics:read"])).min(1).max(3),
    expiresInDays: z.number().int().min(1).max(365).optional(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const minted = mintToken();
    const expiresAt = input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null;
    const [{ id }] = await getDb().insert(apiTokens).values({
      workspaceId: input.workspaceId,
      userId: ctx.user.id,
      name: input.name,
      prefix: minted.prefix,
      tokenHash: minted.tokenHash,
      scopes: input.scopes,
      expiresAt,
    }).$returningId();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "api_token.created", entityType: "api_token", entityId: id, metadata: { scopes: input.scopes } });
    return { id, token: minted.token, prefix: minted.prefix, notice: "Copy this token now. Only its SHA-256 hash is stored; it cannot be shown again." };
  }),

  revoke: authedQuery.input(workspaceInput.extend({ tokenId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const result = await getDb().update(apiTokens).set({ revokedAt: new Date() })
      .where(and(eq(apiTokens.id, input.tokenId), eq(apiTokens.workspaceId, input.workspaceId)));
    if (result[0].affectedRows === 0) throw new TRPCError({ code: "NOT_FOUND", message: "Token not found" });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "api_token.revoked", entityType: "api_token", entityId: input.tokenId });
    return { ok: true };
  }),
});
