import { createHash } from "node:crypto";
import { generateObject } from "ai";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  agentRuns,
  storedFiles,
  videoProductionRuns,
  videoProjects,
} from "@db/pg-schema";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import {
  assertWorkspaceAdmin,
  assertWorkspaceRead,
  assertWorkspaceWrite,
} from "./access";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import { kimiGw } from "./ai-provider";
import { listModels } from "./ai-client";
import { publicAiError } from "./ai-errors";
import { storage } from "./lib/storage";
import { ProviderConfigurationError } from "./providers/http";
import {
  downloadGeneratedMedia,
  generateElevenLabsSpeech,
  refreshMediaRun,
  startFalTranscription,
  startKieMediaJob,
  startTesseractMotionEdit,
} from "./providers/media";
import {
  LOCAL_PROVIDER,
  generateLocalImage,
  generateLocalSpeech,
  generatePresenterPhoto,
  localMediaEnabled,
  refreshLocalRun,
  startLocalAvatar,
  startLocalFinalRender,
  takeLocalRenderOutput,
} from "./providers/local-media";
import { mustBeSomeoneElse } from "./lib/super-admin";
import { mediaFailure } from "./creative-router";
import { cleanAiText } from "./lib/clean-ai-text";

/** Storyboards saved before 2026-12-08 carried the AI run's token usage; it is not part of the storyboard. */
function withoutRunMetadata(storyboard: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...storyboard };
  delete rest.usage;
  return rest;
}

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const projectInput = workspaceInput.extend({
  title: z.string().trim().min(3).max(240),
  sourceContent: z.string().trim().min(30).max(100_000),
  aspectRatio: z.enum(["9:16", "16:9", "1:1", "4:5"]).default("9:16"),
});
const finalRenderSpecSchema = z
  .object({
    sceneCoverage: z
      .array(z.number().int().positive())
      .min(2)
      .max(16)
      .refine(
        values => new Set(values).size === values.length,
        "Scene coverage cannot contain duplicates"
      ),
    captions: z.object({
      language: z
        .string()
        .trim()
        .regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/),
      text: z.string().trim().min(2).max(50_000),
      burnedIn: z.literal(true),
    }),
    accessibility: z.object({
      contrastChecked: z.literal(true),
      textReadable: z.literal(true),
      audioDescription: z.string().trim().min(2).max(5000),
    }),
    metadata: z.object({
      durationSeconds: z.number().positive().max(600),
      width: z.number().int().min(128).max(7680),
      height: z.number().int().min(128).max(7680),
      frameRate: z.number().min(1).max(60),
    }),
  })
  .strict();
const finalArtifactSchema = z
  .object({
    bytes: z.number().int().positive(),
    contentType: z.string().regex(/^video\//),
    checksumSha256: z.string().regex(/^[0-9a-f]{64}$/),
    persistedByObjectKey: z.literal(true),
  })
  .passthrough();

const storyboardSchema = z.object({
  hook: z.string(),
  audience: z.string(),
  scenes: z
    .array(
      z.object({
        number: z.number().int().positive(),
        durationSeconds: z.number().positive().max(120),
        visual: z.string(),
        narration: z.string(),
        onScreenText: z.string(),
        assetPrompt: z.string(),
        rightsNote: z.string(),
      })
    )
    .min(2)
    .max(16),
  callToAction: z.string(),
  accessibility: z.object({
    captions: z.string(),
    audioDescription: z.string(),
    contrastAndText: z.string(),
  }),
  evidenceCaveats: z.array(z.string()).max(10),
});

async function findProject(workspaceId: number, projectId: number) {
  const project = await getDb().query.videoProjects.findFirst({
    where: and(
      eq(videoProjects.id, projectId),
      eq(videoProjects.workspaceId, workspaceId)
    ),
  });
  if (!project)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Video project not found in this workspace",
    });
  return project;
}

function validatedFinalRenderSpec(
  project: { aspectRatio: string; storyboard: unknown },
  value: unknown
) {
  const storyboard = storyboardSchema.safeParse(project.storyboard);
  const specification = finalRenderSpecSchema.safeParse(value);
  if (!storyboard.success || !specification.success) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Final rendering requires a complete storyboard and a valid caption, accessibility, coverage, and metadata specification",
    });
  }
  const requiredScenes = storyboard.data.scenes
    .map(scene => scene.number)
    .sort((a, b) => a - b);
  const coveredScenes = [...specification.data.sceneCoverage].sort(
    (a, b) => a - b
  );
  if (JSON.stringify(requiredScenes) !== JSON.stringify(coveredScenes)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Final render scene coverage must include every approved storyboard scene exactly once",
    });
  }
  const [widthUnits, heightUnits] = project.aspectRatio.split(":").map(Number);
  const expectedRatio = widthUnits / heightUnits;
  const actualRatio =
    specification.data.metadata.width / specification.data.metadata.height;
  if (Math.abs(expectedRatio - actualRatio) > 0.01) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Final render dimensions must match the approved project aspect ratio",
    });
  }
  return { storyboard: storyboard.data, specification: specification.data };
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

async function persistMedia(input: {
  workspaceId: number;
  userId: number;
  projectId: number;
  stage: string;
  bytes: Uint8Array;
  contentType: string;
}) {
  const extension = extensionFor(input.contentType, input.stage);
  const saved = await storage.uploadFile({
    fileContent: input.bytes,
    fileName: `workspaces/${input.workspaceId}/video/${input.projectId}/${input.stage}-${crypto.randomUUID()}.${extension}`,
    contentType: input.contentType,
  });
  await getDb()
    .insert(storedFiles)
    .values({
      workspaceId: input.workspaceId,
      ownerId: input.userId,
      key: saved.key,
      fileName: `${input.stage}-${input.projectId}.${extension}`,
      size: saved.size,
      contentType: saved.contentType,
    });
  return {
    ...saved,
    checksumSha256: createHash("sha256").update(input.bytes).digest("hex"),
  };
}

async function ownedSourceUrl(workspaceId: number, key: string) {
  const source = await getDb().query.storedFiles.findFirst({
    where: and(
      eq(storedFiles.workspaceId, workspaceId),
      eq(storedFiles.key, key)
    ),
  });
  if (!source)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Source media was not found in this workspace",
    });
  const signed = await storage.getPresignedUrl({ key: source.key });
  return signed.url;
}

export const videoRouter = createRouter({
  list: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const db = getDb();
    const projects = await db
      .select()
      .from(videoProjects)
      .where(eq(videoProjects.workspaceId, input.workspaceId))
      .orderBy(desc(videoProjects.updatedAt));
    const runs = await db
      .select()
      .from(videoProductionRuns)
      .where(eq(videoProductionRuns.workspaceId, input.workspaceId))
      .orderBy(desc(videoProductionRuns.createdAt))
      .limit(250);
    return { projects, runs };
  }),

  create: authedQuery.input(projectInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const [{ id }] = await getDb()
      .insert(videoProjects)
      .values({
        workspaceId: input.workspaceId,
        ownerId: ctx.user.id,
        createdBy: ctx.user.id,
        title: input.title,
        sourceContent: input.sourceContent,
        aspectRatio: input.aspectRatio,
        status: "draft",
        rightsStatus: "unknown",
      })
      .returning();
    await recordAudit({
      workspaceId: input.workspaceId,
      actorId: ctx.user.id,
      action: "video.project_created",
      entityType: "video_project",
      entityId: id,
    });
    return { id };
  }),

  save: authedQuery
    .input(
      workspaceInput.extend({
        projectId: z.number().int().positive(),
        title: z.string().trim().min(3).max(240).optional(),
        sourceContent: z.string().trim().min(30).max(100_000).optional(),
        aspectRatio: z.enum(["9:16", "16:9", "1:1", "4:5"]).optional(),
        storyboard: z.record(z.string(), z.unknown()).optional(),
        status: z.enum(["draft", "in_review", "archived"]).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const project = await findProject(input.workspaceId, input.projectId);
      if (
        input.status === "in_review" &&
        !(input.storyboard ?? project.storyboard)
      )
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "A storyboard is required before review",
        });
      await getDb()
        .update(videoProjects)
        .set({
          title: input.title,
          sourceContent: input.sourceContent,
          aspectRatio: input.aspectRatio,
          storyboard: input.storyboard ? withoutRunMetadata(input.storyboard) : undefined,
          status: input.status,
          reviewedBy: input.status === "draft" ? null : undefined,
          rightsStatus: input.status === "draft" ? "unknown" : undefined,
        })
        .where(
          and(
            eq(videoProjects.id, project.id),
            eq(videoProjects.workspaceId, input.workspaceId)
          )
        );
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user.id,
        action: "video.project_saved",
        entityType: "video_project",
        entityId: project.id,
        metadata: { status: input.status },
      });
      return { ok: true };
    }),

  generateStoryboard: authedQuery
    .input(
      workspaceInput.extend({
        projectId: z.number().int().positive(),
        idempotencyKey: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const project = await findProject(input.workspaceId, input.projectId);
      const db = getDb();
      const existing = await db.query.agentRuns.findFirst({
        where: and(
          eq(agentRuns.workspaceId, input.workspaceId),
          eq(agentRuns.idempotencyKey, input.idempotencyKey)
        ),
      });
      if (existing)
        return {
          id: existing.id,
          status: existing.status,
          output: existing.output,
          modelId: existing.modelId,
          reused: true,
        };
      const [{ id: runId }] = await db
        .insert(agentRuns)
        .values({
          workspaceId: input.workspaceId,
          createdBy: ctx.user.id,
          kind: "ai_video_storyboard",
          status: "running",
          input: {
            projectId: project.id,
            title: project.title,
            aspectRatio: project.aspectRatio,
          },
          idempotencyKey: input.idempotencyKey,
        })
        .returning();
      try {
        const { defaultModelId } = await listModels();
        const result = await generateObject({
          model: kimiGw(defaultModelId),
          schema: storyboardSchema,
          system:
            "You are an evidence-bound short-form video storyboard editor. Convert only the supplied approved source content into an original storyboard. Do not invent customer results, product claims, quotations or rights clearances. Every scene needs a rights note. AI output requires human review and rights clearance before any media provider runs.",
          prompt: JSON.stringify({
            title: project.title,
            aspectRatio: project.aspectRatio,
            sourceContent: project.sourceContent,
          }),
        });
        // The storyboard people edit holds only the storyboard; the AI usage figures stay on the run record.
        const storyboard = {
          ...cleanAiText(result.object),
          source: "user_supplied_source_content",
        };
        const output = { ...storyboard, usage: result.usage };
        await db
          .update(videoProjects)
          .set({ storyboard, status: "in_review" })
          .where(eq(videoProjects.id, project.id));
        await db
          .update(agentRuns)
          .set({
            status: "completed",
            output,
            modelId: defaultModelId,
            completedAt: new Date(),
          })
          .where(eq(agentRuns.id, runId));
        await recordAudit({
          workspaceId: input.workspaceId,
          actorId: ctx.user.id,
          action: "video.storyboard_generated",
          entityType: "agent_run",
          entityId: runId,
          metadata: { projectId: project.id, modelId: defaultModelId },
        });
        return {
          id: runId,
          status: "completed" as const,
          output: storyboard,
          modelId: defaultModelId,
          reused: false,
        };
      } catch (error) {
        const publicError = publicAiError(error);
        await db
          .update(agentRuns)
          .set({
            status: "failed",
            error: publicError.message,
            completedAt: new Date(),
          })
          .where(eq(agentRuns.id, runId));
        throw publicError;
      }
    }),

  review: authedQuery
    .input(
      workspaceInput.extend({
        projectId: z.number().int().positive(),
        decision: z.enum(["approved", "draft"]),
        rightsStatus: z.enum(["unknown", "cleared", "restricted"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const project = await findProject(input.workspaceId, input.projectId);
      if (input.decision === "draft") {
        await assertWorkspaceWrite(ctx, input.workspaceId);
        await getDb()
          .update(videoProjects)
          .set({
            status: "draft",
            rightsStatus: input.rightsStatus,
            reviewedBy: null,
          })
          .where(eq(videoProjects.id, project.id));
      } else {
        await assertWorkspaceAdmin(ctx, input.workspaceId);
        if (mustBeSomeoneElse(project.createdBy, ctx.user))
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "A second workspace administrator must review video production",
          });
        if (!project.storyboard)
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "A reviewed storyboard is required before production",
          });
        if (input.rightsStatus !== "cleared")
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Source, likeness, voice, music and asset rights must be cleared before production",
          });
        await getDb()
          .update(videoProjects)
          .set({
            status: "approved",
            rightsStatus: "cleared",
            reviewedBy: ctx.user.id,
          })
          .where(eq(videoProjects.id, project.id));
      }
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user.id,
        action: `video.project_${input.decision}`,
        entityType: "video_project",
        entityId: project.id,
        metadata: {
          rightsStatus: input.rightsStatus,
          secondPersonReview: input.decision === "approved",
        },
      });
      return { ok: true, status: input.decision };
    }),

  makePresenter: authedQuery
    .input(
      workspaceInput.extend({
        projectId: z.number().int().positive(),
        description: z.string().trim().min(5).max(500),
        seed: z.number().int().min(0).max(2_147_483_647).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const project = await findProject(input.workspaceId, input.projectId);
      if (!localMediaEnabled())
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Presenter photos are made on our own servers; this site uses external media providers." });
      let photo: { bytes: Uint8Array; contentType: string };
      try {
        photo = await generatePresenterPhoto(input.description, input.seed ?? 0);
      } catch (error) {
        mediaFailure(error);
      }
      const saved = await persistMedia({
        workspaceId: input.workspaceId,
        userId: ctx.user.id,
        projectId: project.id,
        stage: "presenter",
        bytes: photo.bytes,
        contentType: photo.contentType,
      });
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user.id,
        action: "video.presenter_made",
        entityType: "video_project",
        entityId: project.id,
        metadata: { synthetic: true, description: input.description },
      });
      return { key: saved.key, size: saved.size };
    }),

  startRun: authedQuery
    .input(
      workspaceInput.extend({
        projectId: z.number().int().positive(),
        stage: z.enum([
          "image",
          "avatar",
          "voice",
          "transcription",
          "motion_edit",
          "final_render",
        ]),
        prompt: z.string().trim().min(2).max(12_000).optional(),
        renderSpec: z.record(z.string(), z.unknown()).optional(),
        sourceStorageKey: z.string().min(1).max(512).optional(),
        idempotencyKey: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const project = await findProject(input.workspaceId, input.projectId);
      if (
        !["approved", "in_production"].includes(project.status) ||
        project.rightsStatus !== "cleared" ||
        !project.reviewedBy
      ) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Independent storyboard approval and rights clearance are required before a billable provider run",
        });
      }
      const final =
        input.stage === "final_render"
          ? validatedFinalRenderSpec(project, input.renderSpec)
          : null;
      const local =
        localMediaEnabled() &&
        ["voice", "image", "avatar", "final_render"].includes(input.stage);
      // Local final renders are built from the storyboard itself, so no source asset is needed.
      const needsSource = local
        ? ["avatar"]
        : ["transcription", "motion_edit", "final_render"];
      if (needsSource.includes(input.stage) && !input.sourceStorageKey)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Select a workspace-owned source asset for this stage",
        });
      const db = getDb();
      const existing = await db.query.videoProductionRuns.findFirst({
        where: and(
          eq(videoProductionRuns.workspaceId, input.workspaceId),
          eq(videoProductionRuns.idempotencyKey, input.idempotencyKey)
        ),
      });
      if (existing) return { run: existing, reused: true };
      const provider = local
        ? LOCAL_PROVIDER
        : input.stage === "voice"
          ? "elevenlabs"
          : input.stage === "transcription"
            ? "fal"
            : ["motion_edit", "final_render"].includes(input.stage)
              ? "tesseract"
              : "kie";
      const runInput = {
        projectId: project.id,
        stage: input.stage,
        prompt: input.prompt,
        sourceStorageKey: input.sourceStorageKey,
        aspectRatio: project.aspectRatio,
        ...(final ? { renderSpec: final.specification } : {}),
      };
      const [{ id: runId }] = await db
        .insert(videoProductionRuns)
        .values({
          workspaceId: input.workspaceId,
          projectId: project.id,
          requestedBy: ctx.user.id,
          stage: input.stage,
          provider,
          status: "queued",
          input: runInput,
          idempotencyKey: input.idempotencyKey,
        })
        .returning();
      let externalCallMade = false;
      try {
        const sourceUrl = input.sourceStorageKey
          ? await ownedSourceUrl(input.workspaceId, input.sourceStorageKey)
          : undefined;
        externalCallMade = true;
        if (
          input.stage === "voice" ||
          (local && input.stage === "image")
        ) {
          const text = input.prompt ?? project.sourceContent.slice(0, 5000);
          const audio =
            input.stage === "image"
              ? await generateLocalImage(
                  input.prompt ??
                    storyboardSchema.safeParse(project.storyboard).data?.hook ??
                    project.title,
                  project.aspectRatio,
                  project.title
                )
              : local
                ? await generateLocalSpeech(text)
                : await generateElevenLabsSpeech(text);
          const saved = await persistMedia({
            workspaceId: input.workspaceId,
            userId: ctx.user.id,
            projectId: project.id,
            stage: input.stage,
            bytes: audio.bytes,
            contentType: audio.contentType,
          });
          await db
            .update(videoProductionRuns)
            .set({
              status: "completed",
              externalCallMade,
              storageKey: saved.key,
              output: {
                bytes: saved.size,
                contentType: saved.contentType,
                checksumSha256: saved.checksumSha256,
                persistedByObjectKey: true,
              },
              completedAt: new Date(),
            })
            .where(eq(videoProductionRuns.id, runId));
        } else {
          const narration =
            storyboardSchema
              .safeParse(project.storyboard)
              .data?.scenes.map(scene => scene.narration.trim())
              .filter(Boolean)
              .join(" ") || project.sourceContent.slice(0, 2000);
          const submitted =
            local && input.stage === "final_render"
              ? await startLocalFinalRender(final!.storyboard, final!.specification)
              : local && input.stage === "avatar"
                ? await startLocalAvatar({
                    text: input.prompt ?? narration,
                    image: await storage.readFile({ fileKey: input.sourceStorageKey! }),
                    aspectRatio: project.aspectRatio,
                  })
              : input.stage === "transcription"
              ? await startFalTranscription(sourceUrl!)
              : input.stage === "final_render"
                ? await startTesseractMotionEdit(
                    JSON.stringify({
                      kind: "final_composition",
                      storyboard: final!.storyboard,
                      renderSpec: final!.specification,
                    }),
                    sourceUrl!
                  )
                : input.stage === "motion_edit"
                  ? await startTesseractMotionEdit(
                      input.prompt ??
                        "Edit the supplied video according to the approved storyboard",
                      sourceUrl!
                    )
                  : await startKieMediaJob(
                      input.stage,
                      input.prompt ??
                        JSON.stringify(project.storyboard).slice(0, 12_000),
                      sourceUrl
                    );
          await db
            .update(videoProductionRuns)
            .set({
              status: "queued",
              externalRunId: submitted.externalRunId,
              externalCallMade,
              output: { accepted: true, mediaCompleted: false },
            })
            .where(eq(videoProductionRuns.id, runId));
        }
        await db
          .update(videoProjects)
          .set({ status: "in_production" })
          .where(eq(videoProjects.id, project.id));
        await recordAudit({
          workspaceId: input.workspaceId,
          actorId: ctx.user.id,
          action: "video.production_started",
          entityType: "video_production_run",
          entityId: runId,
          metadata: { stage: input.stage, provider, externalCallMade },
        });
        const run = await db.query.videoProductionRuns.findFirst({
          where: eq(videoProductionRuns.id, runId),
        });
        return { run, reused: false };
      } catch (error) {
        if (error instanceof ProviderConfigurationError)
          externalCallMade = false;
        const status =
          error instanceof ProviderConfigurationError ? "blocked" : "failed";
        const message =
          error instanceof Error ? error.message : "Media provider run failed";
        await db
          .update(videoProductionRuns)
          .set({
            status,
            externalCallMade,
            error: message,
            completedAt: new Date(),
          })
          .where(eq(videoProductionRuns.id, runId));
        const run = await db.query.videoProductionRuns.findFirst({
          where: eq(videoProductionRuns.id, runId),
        });
        return { run, reused: false };
      }
    }),

  refreshRun: authedQuery
    .input(workspaceInput.extend({ runId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const db = getDb();
      const run = await db.query.videoProductionRuns.findFirst({
        where: and(
          eq(videoProductionRuns.id, input.runId),
          eq(videoProductionRuns.workspaceId, input.workspaceId)
        ),
      });
      if (!run)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Media run not found in this workspace",
        });
      if (!run.externalRunId || !["queued", "running"].includes(run.status))
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Only an accepted queued media job can be refreshed",
        });
      await findProject(input.workspaceId, run.projectId);
      try {
        const result =
          run.provider === LOCAL_PROVIDER
            ? await refreshLocalRun(run.externalRunId)
            : await refreshMediaRun({
                provider: run.provider,
                externalRunId: run.externalRunId,
              });
        if (result.status === "pending") {
          await db
            .update(videoProductionRuns)
            .set({
              status: "running",
              externalCallMade: true,
              output: {
                accepted: true,
                mediaCompleted: false,
                lastCheckedAt: new Date().toISOString(),
                ...(result.message ? { progress: result.message } : {}),
              },
            })
            .where(eq(videoProductionRuns.id, run.id));
        } else if (result.status === "failed") {
          await db
            .update(videoProductionRuns)
            .set({
              status: "failed",
              externalCallMade: true,
              error: result.message ?? "Provider reported a failed media job",
              completedAt: new Date(),
            })
            .where(eq(videoProductionRuns.id, run.id));
        } else if (run.provider === "fal") {
          await db
            .update(videoProductionRuns)
            .set({
              status: "completed",
              externalCallMade: true,
              output: { transcription: result.output },
              completedAt: new Date(),
            })
            .where(eq(videoProductionRuns.id, run.id));
        } else {
          if (!result.asset)
            throw new Error(
              "The provider completed without a retrievable media asset"
            );
          const localOutput =
            run.provider === LOCAL_PROVIDER
              ? await takeLocalRenderOutput(result.asset)
              : null;
          const media =
            localOutput ??
            (await downloadGeneratedMedia(run.provider, result.asset));
          const saved = await persistMedia({
            workspaceId: input.workspaceId,
            userId: ctx.user.id,
            projectId: run.projectId,
            stage: run.stage,
            bytes: media.bytes,
            contentType: media.contentType,
          });
          await db
            .update(videoProductionRuns)
            .set({
              status: "completed",
              externalCallMade: true,
              storageKey: saved.key,
              output: {
                bytes: saved.size,
                contentType: saved.contentType,
                checksumSha256: saved.checksumSha256,
                persistedByObjectKey: true,
              },
              completedAt: new Date(),
            })
            .where(eq(videoProductionRuns.id, run.id));
          await localOutput?.cleanup();
        }
        await recordAudit({
          workspaceId: input.workspaceId,
          actorId: ctx.user.id,
          action: "video.production_refreshed",
          entityType: "video_production_run",
          entityId: run.id,
          metadata: {
            providerStatus: result.status,
            externalRunId: run.externalRunId,
          },
        });
        return db.query.videoProductionRuns.findFirst({
          where: eq(videoProductionRuns.id, run.id),
        });
      } catch (error) {
        const status =
          error instanceof ProviderConfigurationError ? "blocked" : "failed";
        const message =
          error instanceof Error
            ? error.message
            : "Media status refresh failed";
        await db
          .update(videoProductionRuns)
          .set({
            status,
            error: message,
            externalCallMade: !(error instanceof ProviderConfigurationError),
            completedAt: status === "blocked" ? null : new Date(),
          })
          .where(eq(videoProductionRuns.id, run.id));
        return db.query.videoProductionRuns.findFirst({
          where: eq(videoProductionRuns.id, run.id),
        });
      }
    }),

  complete: authedQuery
    .input(
      workspaceInput.extend({
        projectId: z.number().int().positive(),
        finalRunId: z.number().int().positive(),
        captionsConfirmed: z
          .boolean()
          .refine(value => value, "Confirm final captions"),
        accessibilityConfirmed: z
          .boolean()
          .refine(value => value, "Confirm final accessibility review"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      const project = await findProject(input.workspaceId, input.projectId);
      const runs = await getDb()
        .select()
        .from(videoProductionRuns)
        .where(
          and(
            eq(videoProductionRuns.workspaceId, input.workspaceId),
            eq(videoProductionRuns.projectId, project.id)
          )
        );
      const finalRun = runs.find(run => run.id === input.finalRunId);
      const finalFile = finalRun?.storageKey
        ? await getDb().query.storedFiles.findFirst({
            where: and(
              eq(storedFiles.workspaceId, input.workspaceId),
              eq(storedFiles.key, finalRun.storageKey)
            ),
          })
        : null;
      const artifact = finalArtifactSchema.safeParse(finalRun?.output);
      const final = validatedFinalRenderSpec(
        project,
        finalRun?.input.renderSpec
      );
      if (
        !project.reviewedBy ||
        project.rightsStatus !== "cleared" ||
        !finalRun ||
        finalRun.stage !== "final_render" ||
        finalRun.status !== "completed" ||
        !finalRun.externalCallMade ||
        !finalRun.externalRunId ||
        !finalRun.storageKey ||
        !artifact.success ||
        !finalFile ||
        finalFile.size !== artifact.data.bytes ||
        finalFile.contentType !== artifact.data.contentType
      ) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Select a completed provider-backed final render with an object key, video content type, byte size, and SHA-256 checksum. An unrelated completed stage is insufficient.",
        });
      }
      if (runs.some(run => ["queued", "running"].includes(run.status))) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Resolve queued media jobs before completing the project",
        });
      }
      await getDb()
        .update(videoProjects)
        .set({
          status: "completed",
          finalStorageKey: finalRun.storageKey,
          finalChecksumSha256: artifact.data.checksumSha256,
          finalContentType: artifact.data.contentType,
          finalSizeBytes: artifact.data.bytes,
          finalDurationSeconds: String(
            final.specification.metadata.durationSeconds
          ),
          finalRenderSpec: final.specification,
          finalCompletedBy: ctx.user.id,
          finalCompletedAt: new Date(),
        })
        .where(
          and(
            eq(videoProjects.id, project.id),
            eq(videoProjects.workspaceId, input.workspaceId)
          )
        );
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user.id,
        action: "video.project_completed",
        entityType: "video_project",
        entityId: project.id,
        metadata: {
          finalRunId: finalRun.id,
          storageKey: finalRun.storageKey,
          checksumSha256: artifact.data.checksumSha256,
          captionsConfirmed: input.captionsConfirmed,
          accessibilityConfirmed: input.accessibilityConfirmed,
          completedRuns: runs.filter(run => run.status === "completed").length,
        },
      });
      return { ok: true };
    }),
});
