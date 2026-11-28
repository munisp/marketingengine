import { generateObject } from "ai";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { agentRuns, storedFiles, videoProductionRuns, videoProjects } from "@db/pg-schema";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import { assertWorkspaceAdmin, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import { kimiGw } from "./ai-provider";
import { listModels } from "./ai-client";
import { publicAiError } from "./ai-errors";
import { storage } from "./lib/storage";
import { ProviderConfigurationError } from "./providers/http";
import { downloadGeneratedMedia, generateElevenLabsSpeech, refreshMediaRun, startFalTranscription, startKieMediaJob, startTesseractMotionEdit } from "./providers/media";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const projectInput = workspaceInput.extend({
  title: z.string().trim().min(3).max(240),
  sourceContent: z.string().trim().min(30).max(100_000),
  aspectRatio: z.enum(["9:16", "16:9", "1:1", "4:5"]).default("9:16"),
});
const storyboardSchema = z.object({
  hook: z.string(),
  audience: z.string(),
  scenes: z.array(z.object({
    number: z.number().int().positive(),
    durationSeconds: z.number().positive().max(120),
    visual: z.string(),
    narration: z.string(),
    onScreenText: z.string(),
    assetPrompt: z.string(),
    rightsNote: z.string(),
  })).min(2).max(16),
  callToAction: z.string(),
  accessibility: z.object({ captions: z.string(), audioDescription: z.string(), contrastAndText: z.string() }),
  evidenceCaveats: z.array(z.string()).max(10),
});

async function findProject(workspaceId: number, projectId: number) {
  const project = await getDb().query.videoProjects.findFirst({ where: and(eq(videoProjects.id, projectId), eq(videoProjects.workspaceId, workspaceId)) });
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Video project not found in this workspace" });
  return project;
}

function extensionFor(contentType: string, stage: string) {
  if (contentType.includes("png")) return "png";
  if (contentType.includes("jpeg")) return "jpg";
  if (contentType.includes("webp")) return "webp";
  if (contentType.includes("mpeg")) return "mp3";
  if (contentType.includes("wav")) return "wav";
  if (contentType.includes("webm")) return "webm";
  return stage === "voice" ? "mp3" : stage === "image" ? "png" : "mp4";
}

async function persistMedia(input: { workspaceId: number; userId: number; projectId: number; stage: string; bytes: Uint8Array; contentType: string }) {
  const extension = extensionFor(input.contentType, input.stage);
  const saved = await storage.uploadFile({
    fileContent: input.bytes,
    fileName: `workspaces/${input.workspaceId}/video/${input.projectId}/${input.stage}-${crypto.randomUUID()}.${extension}`,
    contentType: input.contentType,
  });
  await getDb().insert(storedFiles).values({
    workspaceId: input.workspaceId,
    ownerId: input.userId,
    key: saved.key,
    fileName: `${input.stage}-${input.projectId}.${extension}`,
    size: saved.size,
    contentType: saved.contentType,
  });
  return saved;
}

async function ownedSourceUrl(workspaceId: number, key: string) {
  const source = await getDb().query.storedFiles.findFirst({ where: and(eq(storedFiles.workspaceId, workspaceId), eq(storedFiles.key, key)) });
  if (!source) throw new TRPCError({ code: "NOT_FOUND", message: "Source media was not found in this workspace" });
  const signed = await storage.getPresignedUrl({ key: source.key });
  return signed.url;
}

export const videoRouter = createRouter({
  list: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const db = getDb();
    const projects = await db.select().from(videoProjects).where(eq(videoProjects.workspaceId, input.workspaceId)).orderBy(desc(videoProjects.updatedAt));
    const runs = await db.select().from(videoProductionRuns).where(eq(videoProductionRuns.workspaceId, input.workspaceId)).orderBy(desc(videoProductionRuns.createdAt)).limit(250);
    return { projects, runs };
  }),

  create: authedQuery.input(projectInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const [{ id }] = await getDb().insert(videoProjects).values({
      workspaceId: input.workspaceId,
      ownerId: ctx.user.id,
      createdBy: ctx.user.id,
      title: input.title,
      sourceContent: input.sourceContent,
      aspectRatio: input.aspectRatio,
      status: "draft",
      rightsStatus: "unknown",
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "video.project_created", entityType: "video_project", entityId: id });
    return { id };
  }),

  save: authedQuery.input(workspaceInput.extend({
    projectId: z.number().int().positive(),
    title: z.string().trim().min(3).max(240).optional(),
    sourceContent: z.string().trim().min(30).max(100_000).optional(),
    aspectRatio: z.enum(["9:16", "16:9", "1:1", "4:5"]).optional(),
    storyboard: z.record(z.string(), z.unknown()).optional(),
    status: z.enum(["draft", "in_review", "archived"]).optional(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const project = await findProject(input.workspaceId, input.projectId);
    if (input.status === "in_review" && !(input.storyboard ?? project.storyboard)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A storyboard is required before review" });
    await getDb().update(videoProjects).set({
      title: input.title,
      sourceContent: input.sourceContent,
      aspectRatio: input.aspectRatio,
      storyboard: input.storyboard,
      status: input.status,
      reviewedBy: input.status === "draft" ? null : undefined,
      rightsStatus: input.status === "draft" ? "unknown" : undefined,
    }).where(and(eq(videoProjects.id, project.id), eq(videoProjects.workspaceId, input.workspaceId)));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "video.project_saved", entityType: "video_project", entityId: project.id, metadata: { status: input.status } });
    return { ok: true };
  }),

  generateStoryboard: authedQuery.input(workspaceInput.extend({ projectId: z.number().int().positive(), idempotencyKey: z.string().uuid() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const project = await findProject(input.workspaceId, input.projectId);
    const db = getDb();
    const existing = await db.query.agentRuns.findFirst({ where: and(eq(agentRuns.workspaceId, input.workspaceId), eq(agentRuns.idempotencyKey, input.idempotencyKey)) });
    if (existing) return { id: existing.id, status: existing.status, output: existing.output, modelId: existing.modelId, reused: true };
    const [{ id: runId }] = await db.insert(agentRuns).values({
      workspaceId: input.workspaceId,
      createdBy: ctx.user.id,
      kind: "ai_video_storyboard",
      status: "running",
      input: { projectId: project.id, title: project.title, aspectRatio: project.aspectRatio },
      idempotencyKey: input.idempotencyKey,
    }).returning();
    try {
      const { defaultModelId } = await listModels();
      const result = await generateObject({
        model: kimiGw(defaultModelId),
        schema: storyboardSchema,
        system: "You are an evidence-bound short-form video storyboard editor. Convert only the supplied approved source content into an original storyboard. Do not invent customer results, product claims, quotations or rights clearances. Every scene needs a rights note. AI output requires human review and rights clearance before any media provider runs.",
        prompt: JSON.stringify({ title: project.title, aspectRatio: project.aspectRatio, sourceContent: project.sourceContent }),
      });
      const output = { ...result.object, usage: result.usage, source: "user_supplied_source_content" };
      await db.update(videoProjects).set({ storyboard: output, status: "in_review" }).where(eq(videoProjects.id, project.id));
      await db.update(agentRuns).set({ status: "completed", output, modelId: defaultModelId, completedAt: new Date() }).where(eq(agentRuns.id, runId));
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "video.storyboard_generated", entityType: "agent_run", entityId: runId, metadata: { projectId: project.id, modelId: defaultModelId } });
      return { id: runId, status: "completed" as const, output, modelId: defaultModelId, reused: false };
    } catch (error) {
      const publicError = publicAiError(error);
      await db.update(agentRuns).set({ status: "failed", error: publicError.message, completedAt: new Date() }).where(eq(agentRuns.id, runId));
      throw publicError;
    }
  }),

  review: authedQuery.input(workspaceInput.extend({
    projectId: z.number().int().positive(),
    decision: z.enum(["approved", "draft"]),
    rightsStatus: z.enum(["unknown", "cleared", "restricted"]),
  })).mutation(async ({ ctx, input }) => {
    const project = await findProject(input.workspaceId, input.projectId);
    if (input.decision === "draft") {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      await getDb().update(videoProjects).set({ status: "draft", rightsStatus: input.rightsStatus, reviewedBy: null }).where(eq(videoProjects.id, project.id));
    } else {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      if (project.createdBy === ctx.user.id) throw new TRPCError({ code: "FORBIDDEN", message: "A second workspace administrator must review video production" });
      if (!project.storyboard) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A reviewed storyboard is required before production" });
      if (input.rightsStatus !== "cleared") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Source, likeness, voice, music and asset rights must be cleared before production" });
      await getDb().update(videoProjects).set({ status: "approved", rightsStatus: "cleared", reviewedBy: ctx.user.id }).where(eq(videoProjects.id, project.id));
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: `video.project_${input.decision}`, entityType: "video_project", entityId: project.id, metadata: { rightsStatus: input.rightsStatus, secondPersonReview: input.decision === "approved" } });
    return { ok: true, status: input.decision };
  }),

  startRun: authedQuery.input(workspaceInput.extend({
    projectId: z.number().int().positive(),
    stage: z.enum(["image", "avatar", "voice", "transcription", "motion_edit"]),
    prompt: z.string().trim().min(2).max(12_000).optional(),
    sourceStorageKey: z.string().min(1).max(512).optional(),
    idempotencyKey: z.string().uuid(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const project = await findProject(input.workspaceId, input.projectId);
    if (!["approved", "in_production"].includes(project.status) || project.rightsStatus !== "cleared" || !project.reviewedBy) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Independent storyboard approval and rights clearance are required before a billable provider run" });
    }
    if (["transcription", "motion_edit"].includes(input.stage) && !input.sourceStorageKey) throw new TRPCError({ code: "BAD_REQUEST", message: "Select a workspace-owned source asset for this stage" });
    const db = getDb();
    const existing = await db.query.videoProductionRuns.findFirst({ where: and(eq(videoProductionRuns.workspaceId, input.workspaceId), eq(videoProductionRuns.idempotencyKey, input.idempotencyKey)) });
    if (existing) return { run: existing, reused: true };
    const provider = input.stage === "voice" ? "elevenlabs" : input.stage === "transcription" ? "fal" : input.stage === "motion_edit" ? "tesseract" : "kie";
    const runInput = { projectId: project.id, stage: input.stage, prompt: input.prompt, sourceStorageKey: input.sourceStorageKey, aspectRatio: project.aspectRatio };
    const [{ id: runId }] = await db.insert(videoProductionRuns).values({ workspaceId: input.workspaceId, projectId: project.id, requestedBy: ctx.user.id, stage: input.stage, provider, status: "queued", input: runInput, idempotencyKey: input.idempotencyKey }).returning();
    let externalCallMade = false;
    try {
      const sourceUrl = input.sourceStorageKey ? await ownedSourceUrl(input.workspaceId, input.sourceStorageKey) : undefined;
      externalCallMade = true;
      if (input.stage === "voice") {
        const text = input.prompt ?? project.sourceContent.slice(0, 5000);
        const audio = await generateElevenLabsSpeech(text);
        const saved = await persistMedia({ workspaceId: input.workspaceId, userId: ctx.user.id, projectId: project.id, stage: input.stage, bytes: audio.bytes, contentType: audio.contentType });
        await db.update(videoProductionRuns).set({ status: "completed", externalCallMade, storageKey: saved.key, output: { bytes: saved.size, contentType: saved.contentType, persistedByObjectKey: true }, completedAt: new Date() }).where(eq(videoProductionRuns.id, runId));
      } else {
        const submitted = input.stage === "transcription"
          ? await startFalTranscription(sourceUrl!)
          : input.stage === "motion_edit"
            ? await startTesseractMotionEdit(input.prompt ?? "Edit the supplied video according to the approved storyboard", sourceUrl!)
            : await startKieMediaJob(input.stage, input.prompt ?? JSON.stringify(project.storyboard).slice(0, 12_000), sourceUrl);
        await db.update(videoProductionRuns).set({ status: "queued", externalRunId: submitted.externalRunId, externalCallMade, output: { accepted: true, mediaCompleted: false } }).where(eq(videoProductionRuns.id, runId));
      }
      await db.update(videoProjects).set({ status: "in_production" }).where(eq(videoProjects.id, project.id));
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "video.production_started", entityType: "video_production_run", entityId: runId, metadata: { stage: input.stage, provider, externalCallMade } });
      const run = await db.query.videoProductionRuns.findFirst({ where: eq(videoProductionRuns.id, runId) });
      return { run, reused: false };
    } catch (error) {
      if (error instanceof ProviderConfigurationError) externalCallMade = false;
      const status = error instanceof ProviderConfigurationError ? "blocked" : "failed";
      const message = error instanceof Error ? error.message : "Media provider run failed";
      await db.update(videoProductionRuns).set({ status, externalCallMade, error: message, completedAt: new Date() }).where(eq(videoProductionRuns.id, runId));
      const run = await db.query.videoProductionRuns.findFirst({ where: eq(videoProductionRuns.id, runId) });
      return { run, reused: false };
    }
  }),

  refreshRun: authedQuery.input(workspaceInput.extend({ runId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const db = getDb();
    const run = await db.query.videoProductionRuns.findFirst({ where: and(eq(videoProductionRuns.id, input.runId), eq(videoProductionRuns.workspaceId, input.workspaceId)) });
    if (!run) throw new TRPCError({ code: "NOT_FOUND", message: "Media run not found in this workspace" });
    if (!run.externalRunId || !["queued", "running"].includes(run.status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only an accepted queued media job can be refreshed" });
    await findProject(input.workspaceId, run.projectId);
    try {
      const result = await refreshMediaRun({ provider: run.provider, externalRunId: run.externalRunId });
      if (result.status === "pending") {
        await db.update(videoProductionRuns).set({ status: "running", externalCallMade: true, output: { accepted: true, mediaCompleted: false, lastCheckedAt: new Date().toISOString() } }).where(eq(videoProductionRuns.id, run.id));
      } else if (result.status === "failed") {
        await db.update(videoProductionRuns).set({ status: "failed", externalCallMade: true, error: result.message ?? "Provider reported a failed media job", completedAt: new Date() }).where(eq(videoProductionRuns.id, run.id));
      } else if (run.provider === "fal") {
        await db.update(videoProductionRuns).set({ status: "completed", externalCallMade: true, output: { transcription: result.output }, completedAt: new Date() }).where(eq(videoProductionRuns.id, run.id));
      } else {
        if (!result.asset) throw new Error("The provider completed without a retrievable media asset");
        const media = await downloadGeneratedMedia(run.provider, result.asset);
        const saved = await persistMedia({ workspaceId: input.workspaceId, userId: ctx.user.id, projectId: run.projectId, stage: run.stage, bytes: media.bytes, contentType: media.contentType });
        await db.update(videoProductionRuns).set({ status: "completed", externalCallMade: true, storageKey: saved.key, output: { bytes: saved.size, contentType: saved.contentType, persistedByObjectKey: true }, completedAt: new Date() }).where(eq(videoProductionRuns.id, run.id));
      }
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "video.production_refreshed", entityType: "video_production_run", entityId: run.id, metadata: { providerStatus: result.status, externalRunId: run.externalRunId } });
      return db.query.videoProductionRuns.findFirst({ where: eq(videoProductionRuns.id, run.id) });
    } catch (error) {
      const status = error instanceof ProviderConfigurationError ? "blocked" : "failed";
      const message = error instanceof Error ? error.message : "Media status refresh failed";
      await db.update(videoProductionRuns).set({ status, error: message, externalCallMade: !(error instanceof ProviderConfigurationError), completedAt: status === "blocked" ? null : new Date() }).where(eq(videoProductionRuns.id, run.id));
      return db.query.videoProductionRuns.findFirst({ where: eq(videoProductionRuns.id, run.id) });
    }
  }),

  complete: authedQuery.input(workspaceInput.extend({ projectId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const project = await findProject(input.workspaceId, input.projectId);
    const runs = await getDb().select().from(videoProductionRuns).where(and(eq(videoProductionRuns.workspaceId, input.workspaceId), eq(videoProductionRuns.projectId, project.id)));
    if (!project.reviewedBy || project.rightsStatus !== "cleared" || !runs.some((run) => run.status === "completed")) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "At least one real completed production output and cleared independent review are required" });
    if (runs.some((run) => ["queued", "running"].includes(run.status))) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Resolve queued media jobs before completing the project" });
    await getDb().update(videoProjects).set({ status: "completed" }).where(eq(videoProjects.id, project.id));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "video.project_completed", entityType: "video_project", entityId: project.id, metadata: { completedRuns: runs.filter((run) => run.status === "completed").length } });
    return { ok: true };
  }),
});
