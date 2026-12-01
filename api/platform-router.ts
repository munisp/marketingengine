import { createHash } from "node:crypto";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  collaborationQueries,
  creativeBatches,
  managedResources,
  pluginInstallations,
  runtimeDeployments,
  storedFiles,
  workspaceMemories,
} from "@db/pg-schema";
import { firstPartyPlugins, findFirstPartyPlugin, findRuntimeTemplate, runtimeTemplates } from "@contracts/runtime-catalog";
import { assertWorkspaceAdmin, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { recordAudit } from "./audit";
import { assessTranscript } from "./intelligence-engine";
import { authedQuery, createRouter, publicQuery } from "./middleware";
import { getDb } from "./queries/connection";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
export const safeConfiguration = z.record(z.string(), z.unknown()).refine(value => {
  const serialized = JSON.stringify(value);
  return serialized.length <= 100_000 && !/"(?:[^"]*(?:password|secret|token|credential|api.?key)[^"]*)"\s*:/i.test(serialized);
}, "Configuration must be under 100 KB and cannot contain credential-shaped fields");

export const platformRouter = createRouter({
  overview: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const db = getDb();
    const [memories, batches, installations, deployments, resources, queries] = await Promise.all([
      db.select().from(workspaceMemories).where(and(
        eq(workspaceMemories.workspaceId, input.workspaceId),
        ctx.user
          ? or(eq(workspaceMemories.visibility, "workspace"), and(eq(workspaceMemories.visibility, "private"), eq(workspaceMemories.createdBy, ctx.user.id)))
          : eq(workspaceMemories.visibility, "workspace"),
      )).orderBy(desc(workspaceMemories.updatedAt)).limit(100),
      db.select().from(creativeBatches).where(eq(creativeBatches.workspaceId, input.workspaceId)).orderBy(desc(creativeBatches.createdAt)).limit(100),
      db.select().from(pluginInstallations).where(eq(pluginInstallations.workspaceId, input.workspaceId)).orderBy(pluginInstallations.pluginKey),
      db.select().from(runtimeDeployments).where(eq(runtimeDeployments.workspaceId, input.workspaceId)).orderBy(desc(runtimeDeployments.createdAt)).limit(100),
      db.select().from(managedResources).where(eq(managedResources.workspaceId, input.workspaceId)).orderBy(desc(managedResources.createdAt)).limit(100),
      db.select().from(collaborationQueries).where(eq(collaborationQueries.workspaceId, input.workspaceId)).orderBy(desc(collaborationQueries.createdAt)).limit(50),
    ]);
    return { memories, batches, installations, deployments, resources, collaborationQueries: queries, pluginCatalog: firstPartyPlugins, runtimeCatalog: runtimeTemplates };
  }),

  saveMemory: authedQuery.input(workspaceInput.extend({
    key: z.string().trim().regex(/^[a-z0-9][a-z0-9_.:-]{0,119}$/),
    content: z.string().trim().min(1).max(20_000),
    visibility: z.enum(["workspace", "private"]).default("workspace"),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const [memory] = await getDb().insert(workspaceMemories).values({ workspaceId: input.workspaceId, memoryKey: input.key, content: input.content, source: "manual", sourceReference: "product-ui", visibility: input.visibility, createdBy: ctx.user.id }).onConflictDoUpdate({ target: [workspaceMemories.workspaceId, workspaceMemories.memoryKey], set: { content: input.content, visibility: input.visibility, updatedAt: new Date() } }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "workspace_memory.saved", entityType: "workspace_memory", entityId: memory.id, metadata: { key: input.key, visibility: input.visibility } });
    return memory;
  }),

  deleteMemory: authedQuery.input(workspaceInput.extend({ memoryId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const result = await getDb().delete(workspaceMemories).where(and(eq(workspaceMemories.workspaceId, input.workspaceId), eq(workspaceMemories.id, input.memoryId)));
    if (!result.rowCount) throw new TRPCError({ code: "NOT_FOUND", message: "Memory not found" });
    return { ok: true };
  }),

  createBatch: authedQuery.input(workspaceInput.extend({
    name: z.string().trim().min(2).max(180), sourceAssetKeys: z.array(z.string().trim().min(3).max(512)).min(1).max(25), variations: z.number().int().min(1).max(20),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    if (new Set(input.sourceAssetKeys).size !== input.sourceAssetKeys.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Source asset keys must be unique" });
    const assets = await getDb().select({ key: storedFiles.key }).from(storedFiles).where(and(eq(storedFiles.workspaceId, input.workspaceId), inArray(storedFiles.key, input.sourceAssetKeys)));
    if (assets.length !== input.sourceAssetKeys.length) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Every source asset must be an existing object-storage key owned by this workspace" });
    const [batch] = await getDb().insert(creativeBatches).values({ workspaceId: input.workspaceId, name: input.name, sourceAssetKeys: input.sourceAssetKeys, variations: input.variations, status: "ready", createdBy: ctx.user.id, qaResult: { mediaGenerated: false, nextStep: "Add expected-script transcript QA before using the existing reviewed production workflow." } }).returning();
    return batch;
  }),

  transcriptQa: authedQuery.input(workspaceInput.extend({
    batchId: z.number().int().positive(), expectedScript: z.string().trim().min(20).max(100_000), transcript: z.string().trim().min(1).max(200_000),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const batch = await getDb().query.creativeBatches.findFirst({ where: and(eq(creativeBatches.workspaceId, input.workspaceId), eq(creativeBatches.id, input.batchId)) });
    if (!batch) throw new TRPCError({ code: "NOT_FOUND", message: "Creative batch not found" });
    const qaResult = assessTranscript(input.expectedScript, input.transcript);
    const [updated] = await getDb().update(creativeBatches).set({ transcript: input.transcript, qaResult, status: qaResult.status === "passed" ? "completed" : "blocked", externalCallMade: false, updatedAt: new Date() }).where(eq(creativeBatches.id, batch.id)).returning();
    return updated;
  }),

  installPlugin: authedQuery.input(workspaceInput.extend({ pluginKey: z.string().max(80), externalAccountId: z.string().trim().max(255).optional() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const plugin = findFirstPartyPlugin(input.pluginKey);
    if (!plugin) throw new TRPCError({ code: "NOT_FOUND", message: "Only signed-in-code first-party plugin manifests can be installed" });
    if (plugin.key === "slack-readonly" && (!input.externalAccountId || !/^T[A-Z0-9]{2,100}$/.test(input.externalAccountId))) throw new TRPCError({ code: "BAD_REQUEST", message: "Slack Read Only requires the Slack team ID (beginning with T)" });
    const manifest = { key: plugin.key, version: plugin.version, scopes: plugin.scopes, tools: plugin.tools };
    const [installation] = await getDb().insert(pluginInstallations).values({ workspaceId: input.workspaceId, pluginKey: plugin.key, version: plugin.version, manifestHash: createHash("sha256").update(JSON.stringify(manifest)).digest("hex"), scopes: [...plugin.scopes], externalAccountId: plugin.key === "slack-readonly" ? input.externalAccountId : null, installedBy: ctx.user.id }).onConflictDoUpdate({ target: [pluginInstallations.workspaceId, pluginInstallations.pluginKey], set: { status: "enabled", version: plugin.version, manifestHash: createHash("sha256").update(JSON.stringify(manifest)).digest("hex"), externalAccountId: plugin.key === "slack-readonly" ? input.externalAccountId : null, updatedAt: new Date() } }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "plugin.enabled", entityType: "plugin_installation", entityId: installation.id, metadata: { pluginKey: plugin.key, version: plugin.version, scopes: plugin.scopes } });
    return installation;
  }),

  togglePlugin: authedQuery.input(workspaceInput.extend({ pluginId: z.number().int().positive(), enabled: z.boolean() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const [installation] = await getDb().update(pluginInstallations).set({ status: input.enabled ? "enabled" : "disabled", updatedAt: new Date() }).where(and(eq(pluginInstallations.workspaceId, input.workspaceId), eq(pluginInstallations.id, input.pluginId))).returning();
    if (!installation) throw new TRPCError({ code: "NOT_FOUND", message: "Plugin installation not found" });
    return installation;
  }),

  planRuntime: authedQuery.input(workspaceInput.extend({ templateKey: z.string().max(80), configuration: safeConfiguration.default({}) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const template = findRuntimeTemplate(input.templateKey);
    if (!template) throw new TRPCError({ code: "NOT_FOUND", message: "Only reviewed built-in runtime templates are accepted; arbitrary images, code and commands are not executable" });
    const manifest = { key: template.key, version: template.version, allowedActions: template.allowedActions, policy: template.policy };
    const [deployment] = await getDb().insert(runtimeDeployments).values({ workspaceId: input.workspaceId, templateKey: template.key, version: template.version, manifestHash: createHash("sha256").update(JSON.stringify(manifest)).digest("hex"), configuration: input.configuration, status: "planned", sandboxPolicy: template.policy, externalCallMade: false, requestedBy: ctx.user.id }).returning();
    return { deployment, externalCallMade: false, note: "Reviewed execution plan persisted. No runtime host was contacted and no deployment or code execution is claimed." };
  }),

  stopRuntime: authedQuery.input(workspaceInput.extend({ deploymentId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const [deployment] = await getDb().update(runtimeDeployments).set({ status: "stopped", updatedAt: new Date() }).where(and(eq(runtimeDeployments.workspaceId, input.workspaceId), eq(runtimeDeployments.id, input.deploymentId))).returning();
    if (!deployment) throw new TRPCError({ code: "NOT_FOUND", message: "Runtime plan not found" });
    return deployment;
  }),

  requestResource: authedQuery.input(workspaceInput.extend({
    kind: z.enum(["postgres", "object_storage", "runtime", "warehouse"]), name: z.string().trim().min(2).max(120), desiredState: safeConfiguration.default({}),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const [resource] = await getDb().insert(managedResources).values({ workspaceId: input.workspaceId, kind: input.kind, name: input.name, desiredState: input.desiredState, status: "requested", observedState: { provisionerContacted: false }, createdBy: ctx.user.id }).onConflictDoUpdate({ target: [managedResources.workspaceId, managedResources.kind, managedResources.name], set: { desiredState: input.desiredState, status: "requested", observedState: { provisionerContacted: false }, updatedAt: new Date() } }).returning();
    return { resource, note: "Desired state saved. No managed infrastructure was provisioned; readiness requires a separately verified provisioner." };
  }),
});
