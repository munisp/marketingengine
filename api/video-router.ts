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
  generateLooks,
  localMediaEnabled,
  refreshLocalRun,
  startLocalAvatar,
  startLocalFinalRender,
  takeLocalRenderOutput,
} from "./providers/local-media";
import { mustBeSomeoneElse } from "./lib/super-admin";
import { approvedLikeness, likenessPrefix } from "./likeness-router";
import type { CloneVoice } from "./providers/local-media";
import { mediaFailure } from "./creative-router";
import { cleanAiText } from "./lib/clean-ai-text";
import { findVoice, narrationLanguageNames, voiceChoices, voiceSampleText, type NarrationLanguage } from "@contracts/voices";

/**
 * "New looks" jobs: in this process only (one web replica), because a batch takes longer than Cloudflare's 100 s.
 * A restart loses running jobs; the page then says so and the person starts again.
 */
type LookJob = { workspaceId: number; status: "running" | "completed" | "failed"; keys: string[]; error?: string; startedAt: number };
const lookJobs = new Map<string, LookJob>();
function pruneLookJobs() {
  for (const [id, job] of lookJobs) if (Date.now() - job.startedAt > 6 * 3600_000) lookJobs.delete(id);
}

const voiceIds = new Set(voiceChoices.map(voice => voice.id));
/** A catalogue voice id, or "clone:<likeness id>" for an approved cloned voice of this workspace. */
const voiceIdInput = z.string().max(40).refine(value => voiceIds.has(value) || /^clone:\d{1,12}$/.test(value), "Unknown voice");

/** The catalogue voice, or the consented recording of a cloned voice (approved, same workspace). */
async function resolveVoice(workspaceId: number, voiceId: string | undefined) {
  const match = voiceId?.match(/^clone:(\d+)$/);
  if (!match) return { choice: findVoice(voiceId), spec: findVoice(voiceId).id as string | CloneVoice, label: findVoice(voiceId).label, language: findVoice(voiceId).language as NarrationLanguage, cloneId: null as number | null };
  const likeness = await approvedLikeness(workspaceId, Number(match[1]), "voice");
  const reference = await storage.readFile({ fileKey: likeness.storageKey });
  const clone: CloneVoice = { engine: "clone", reference, language: "en" };
  return { choice: null, spec: clone as string | CloneVoice, label: `${likeness.name} (cloned voice of ${likeness.personName})`, language: "en" as NarrationLanguage, cloneId: likeness.id };
}

const translationStyle: Record<Exclude<NarrationLanguage, "en">, string> = {
  pcm: "natural Nigerian Pidgin as people speak it in Lagos (for example \"Una fit order for inside the chat\"), not broken English",
  yo: "natural spoken Yorùbá with correct tone marks",
  ig: "natural spoken Igbo with correct diacritics",
  ha: "natural spoken Hausa",
};

/**
 * Translates narration for a voice that speaks another language. Brand and product names, web addresses and prices stay
 * as they are; numbers are written as they are said. Returns the pieces in the same order.
 */
async function translateNarration(pieces: string[], language: NarrationLanguage): Promise<string[]> {
  if (language === "en" || !pieces.some(piece => piece.trim())) return pieces;
  const { defaultModelId } = await listModels();
  const result = await generateObject({
    model: kimiGw(defaultModelId),
    schema: z.object({ translations: z.array(z.string()).length(pieces.length) }),
    system:
      `You translate short video narration into ${translationStyle[language]}. Keep the meaning, tone and length close to the original so it fits the same scene. ` +
      "Keep brand names, product names, web addresses and prices exactly as written. Write numbers the way they are spoken. Output only the translations, one per input, in the same order; an empty input stays empty.",
    prompt: JSON.stringify(pieces),
  });
  return cleanAiText(result.object).translations.map((text, index) => (pieces[index]!.trim() ? text.trim() : ""));
}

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

  /** A few seconds of the chosen voice, so people can listen before choosing. Nothing is saved. */
  voiceSample: authedQuery
    .input(workspaceInput.extend({ voiceId: voiceIdInput }))
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      if (!localMediaEnabled())
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Voice samples are made on our own servers; this site uses external media providers." });
      const voice = await resolveVoice(input.workspaceId, input.voiceId);
      try {
        const audio = await generateLocalSpeech(voiceSampleText[voice.language], voice.spec);
        return { voiceId: input.voiceId, dataUrl: `data:audio/wav;base64,${Buffer.from(audio.bytes).toString("base64")}` };
      } catch (error) {
        if (error instanceof ProviderConfigurationError)
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This voice is not switched on for this site yet." });
        throw new TRPCError({ code: "BAD_GATEWAY", message: "The voice service did not answer. Try again in a moment." });
      }
    }),

  /** Starts making new looks of an approved real face; poll with lookJob. Saved with the face's consent record. */
  makeLooks: authedQuery
    .input(workspaceInput.extend({
      faceLikenessId: z.number().int().positive(),
      look: z.string().trim().min(3).max(600),
      count: z.number().int().min(1).max(4).default(4),
    }))
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      if (!localMediaEnabled())
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "New looks are made on our own servers; this site uses external media providers." });
      if (!process.env.LOOKS_URL?.trim() || !process.env.LOOKS_TOKEN?.trim())
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "New looks are not switched on for this site yet." });
      const face = await approvedLikeness(input.workspaceId, input.faceLikenessId, "face");
      const photo = await storage.readFile({ fileKey: face.storageKey });
      pruneLookJobs();
      const jobId = crypto.randomUUID();
      const job: LookJob = { workspaceId: input.workspaceId, status: "running", keys: [], startedAt: Date.now() };
      lookJobs.set(jobId, job);
      const userId = ctx.user.id;
      void (async () => {
        try {
          const images = await generateLooks(photo, input.look, input.count, Math.floor(Math.random() * 1_000_000));
          // still approved? (it may have been withdrawn while the looks were being made)
          await approvedLikeness(input.workspaceId, face.id, "face");
          for (const bytes of images) {
            const saved = await storage.uploadFile({
              fileContent: bytes,
              fileName: `${likenessPrefix(input.workspaceId, face.id)}look-${crypto.randomUUID()}.png`,
              contentType: "image/png",
            });
            await getDb().insert(storedFiles).values({
              workspaceId: input.workspaceId, ownerId: userId, key: saved.key,
              fileName: `look-${face.name.replace(/[^A-Za-z0-9-]+/g, "-").slice(0, 60)}.png`, size: saved.size, contentType: saved.contentType,
            });
            job.keys.push(saved.key);
          }
          job.status = "completed";
          await recordAudit({ workspaceId: input.workspaceId, actorId: userId, action: "likeness.looks_made", entityType: "likeness", entityId: face.id, metadata: { look: input.look, count: images.length } });
        } catch (error) {
          job.status = "failed";
          job.error = error instanceof TRPCError ? error.message : error instanceof Error ? error.message : "The looks could not be made";
        }
      })();
      return { jobId };
    }),

  lookJob: authedQuery
    .input(workspaceInput.extend({ jobId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      await assertWorkspaceRead(ctx, input.workspaceId);
      const job = lookJobs.get(input.jobId);
      if (!job || job.workspaceId !== input.workspaceId)
        return { status: "lost" as const, keys: [] as string[], error: "This job is no longer known (the app restarted). Start again." };
      return { status: job.status, keys: job.keys, error: job.error };
    }),

  makePresenter: authedQuery
    .input(
      workspaceInput.extend({
        projectId: z.number().int().positive(),
        description: z.string().trim().min(5).max(500),
        seed: z.number().int().min(0).max(2_147_483_647).optional(),
        /** versions to make, each from its own seed, so the person can pick one */
        count: z.number().int().min(1).max(4).default(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const project = await findProject(input.workspaceId, input.projectId);
      if (!localMediaEnabled())
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Presenter photos are made on our own servers; this site uses external media providers." });
      const firstSeed = input.seed ?? Math.floor(Math.random() * 1_000_000);
      const photos: { key: string; size: number; seed: number }[] = [];
      for (let index = 0; index < input.count; index++) {
        const seed = firstSeed + index;
        let photo: { bytes: Uint8Array; contentType: string };
        try {
          photo = await generatePresenterPhoto(input.description, seed);
        } catch (error) {
          if (photos.length) break; // keep the versions already made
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
        photos.push({ key: saved.key, size: saved.size, seed });
      }
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user.id,
        action: "video.presenter_made",
        entityType: "video_project",
        entityId: project.id,
        metadata: { synthetic: true, description: input.description, versions: photos.length },
      });
      // key/size: the first version, as before
      return { key: photos[0]!.key, size: photos[0]!.size, photos };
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
        /** narration voice (contracts/voices.ts) or "clone:<id>"; local media only */
        voiceId: voiceIdInput.optional(),
        /** an approved real person's face (likeness) as the presenter, instead of a workspace file */
        faceLikenessId: z.number().int().positive().optional(),
        /** false when the text is already written in the voice's language */
        translate: z.boolean().default(true),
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
      let final =
        input.stage === "final_render"
          ? validatedFinalRenderSpec(project, input.renderSpec)
          : null;
      const local =
        localMediaEnabled() &&
        ["voice", "image", "avatar", "final_render"].includes(input.stage);
      const speaksStage = localMediaEnabled() && ["voice", "avatar", "final_render"].includes(input.stage);
      const resolved = speaksStage ? await resolveVoice(input.workspaceId, input.voiceId) : null;
      const voice = { id: input.voiceId ?? findVoice(undefined).id, language: resolved?.language ?? ("en" as NarrationLanguage), engine: resolved?.cloneId ? "clone" : findVoice(input.voiceId).engine, label: resolved?.label ?? findVoice(input.voiceId).label };
      const face = input.stage === "avatar" && input.faceLikenessId ? await approvedLikeness(input.workspaceId, input.faceLikenessId, "face") : null;
      const speaks = local && ["voice", "avatar", "final_render"].includes(input.stage);
      // Narration for a voice in another language: translate it before anything is recorded, so the run keeps the
      // words that were actually spoken.
      const storyboardNarration =
        storyboardSchema
          .safeParse(project.storyboard)
          .data?.scenes.map(scene => scene.narration.trim())
          .filter(Boolean)
          .join(" ") || project.sourceContent.slice(0, 2000);
      let spokenText: string | undefined;
      let translatedFrom: string | undefined;
      if (speaks && input.stage !== "final_render") {
        spokenText = input.prompt ?? (input.stage === "voice" ? project.sourceContent.slice(0, 5000) : storyboardNarration);
        if (voice.engine === "naija" && spokenText.length > 4000)
          throw new TRPCError({ code: "BAD_REQUEST", message: "Nigerian voices read up to about 4,000 characters at a time. Shorten the text or split it into two clips." });
        if (input.translate && voice.language !== "en") {
          translatedFrom = spokenText;
          try {
            [spokenText] = await translateNarration([spokenText], voice.language);
          } catch (error) {
            throw publicAiError(error);
          }
        }
      }
      if (speaks && final && input.translate && voice.language !== "en") {
        const scenes = final.storyboard.scenes;
        let translated: string[];
        try {
          translated = await translateNarration(scenes.map(scene => scene.narration), voice.language);
        } catch (error) {
          throw publicAiError(error);
        }
        final = { ...final, storyboard: { ...final.storyboard, scenes: scenes.map((scene, index) => ({ ...scene, narration: translated[index] ?? scene.narration })) } };
      }
      // Local final renders are built from the storyboard itself, so no source asset is needed.
      const needsSource = local
        ? ["avatar"]
        : ["transcription", "motion_edit", "final_render"];
      if (needsSource.includes(input.stage) && !input.sourceStorageKey && !face)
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
        ...(speaks
          ? {
              voice: { id: voice.id, label: voice.label, language: narrationLanguageNames[voice.language], ...(resolved?.cloneId ? { clonedVoiceLikenessId: resolved.cloneId } : {}) },
              ...(face ? { faceLikenessId: face.id, facePersonName: face.personName } : {}),
              ...(spokenText !== undefined ? { spokenText } : {}),
              ...(translatedFrom !== undefined ? { translatedFrom } : {}),
              ...(final && input.translate && voice.language !== "en" ? { translatedNarration: final.storyboard.scenes.map(scene => scene.narration) } : {}),
            }
          : {}),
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
          const text = spokenText ?? input.prompt ?? project.sourceContent.slice(0, 5000);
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
                ? await generateLocalSpeech(text, resolved?.spec)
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
          const narration = storyboardNarration;
          const submitted =
            local && input.stage === "final_render"
              ? await startLocalFinalRender(final!.storyboard, final!.specification, resolved?.spec)
              : local && input.stage === "avatar"
                ? await startLocalAvatar({
                    voiceId: resolved?.spec,
                    text: spokenText ?? input.prompt ?? narration,
                    image: await storage.readFile({ fileKey: face ? face.storageKey : input.sourceStorageKey! }),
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
