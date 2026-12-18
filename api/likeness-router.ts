/**
 * Cloned voices and real people's faces ("likenesses") with recorded consent (migration 0032).
 *
 * Add: the uploader names the person, says it is them or that the person gave written permission, and says where that
 * permission is kept. The recording or photo is stored under workspaces/<id>/likeness/ and is NOT listed with ordinary
 * workspace files, so it can only be used through this consent record.
 * Approve: a workspace administrator other than the uploader (super admins may approve their own, as elsewhere).
 * Use: only approved likenesses (video.startRun voiceId "clone:<id>" / faceLikenessId, video.makeLooks).
 * Withdraw: the uploader or an administrator; deletes the recording or photo and every new look made from it. The row
 * stays as the consent history.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, like } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { likenesses, storedFiles } from "@db/pg-schema";
import { createRouter, authedQuery } from "./middleware";
import { assertWorkspaceAdmin, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import { storage } from "./lib/storage";
import { mustBeSomeoneElse } from "./lib/super-admin";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const MAX_BYTES = 25 * 1024 * 1024;
const VOICE_TYPES: Record<string, string> = {
  "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/mpeg": "mp3", "audio/mp3": "mp3",
  "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac", "audio/webm": "webm", "audio/ogg": "ogg",
  "video/webm": "webm",
};
const FACE_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

export function likenessPrefix(workspaceId: number, likenessId: number): string {
  return `workspaces/${workspaceId}/likeness/${likenessId}/`;
}

/** An approved likeness of this workspace, or a clear error. */
export async function approvedLikeness(workspaceId: number, likenessId: number, kind: "voice" | "face") {
  const row = await getDb().query.likenesses.findFirst({
    where: and(eq(likenesses.workspaceId, workspaceId), eq(likenesses.id, likenessId)),
  });
  if (!row || row.kind !== kind) throw new TRPCError({ code: "NOT_FOUND", message: kind === "voice" ? "That cloned voice was not found" : "That face was not found" });
  if (row.status === "withdrawn") throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${row.name} was withdrawn and can no longer be used` });
  if (row.status !== "approved" || !row.storageKey)
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${row.name} is waiting for a second administrator to approve the consent` });
  return row as typeof row & { storageKey: string };
}

export const likenessRouter = createRouter({
  list: authedQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const rows = await getDb().select().from(likenesses)
      .where(eq(likenesses.workspaceId, input.workspaceId))
      .orderBy(desc(likenesses.createdAt)).limit(200);
    return Promise.all(rows.map(async row => ({
      id: row.id, kind: row.kind, name: row.name, personName: row.personName, relationship: row.relationship,
      consentNote: row.consentNote, status: row.status, createdBy: row.createdBy, approvedBy: row.approvedBy,
      approvedAt: row.approvedAt, withdrawnAt: row.withdrawnAt, createdAt: row.createdAt,
      previewUrl: row.storageKey ? (await storage.getPresignedUrl({ key: row.storageKey }).catch(() => null))?.url ?? null : null,
    })));
  }),

  add: authedQuery.input(workspaceInput.extend({
    kind: z.enum(["voice", "face"]),
    name: z.string().trim().min(2).max(120),
    personName: z.string().trim().min(2).max(160),
    relationship: z.enum(["self", "permission"]),
    consentNote: z.string().trim().min(10).max(2000),
    consentConfirmed: z.literal(true),
    contentBase64: z.string().min(1).max(35_000_000),
    contentType: z.string().trim().toLowerCase().max(160),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const base = input.contentType.split(";")[0]!.trim();
    const extension = (input.kind === "voice" ? VOICE_TYPES : FACE_TYPES)[base];
    if (!extension)
      throw new TRPCError({ code: "BAD_REQUEST", message: input.kind === "voice" ? "Upload a voice recording (WAV, MP3, M4A, WebM or OGG)." : "Upload a photo (PNG, JPEG or WebP)." });
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(input.contentBase64)) throw new TRPCError({ code: "BAD_REQUEST", message: "The file is not valid base64" });
    const bytes = Buffer.from(input.contentBase64, "base64");
    if (bytes.length < (input.kind === "voice" ? 16_000 : 5_000) || bytes.length > MAX_BYTES)
      throw new TRPCError({ code: "BAD_REQUEST", message: input.kind === "voice" ? "The recording is too short or too large. Record 10 to 30 seconds of clear speech." : "The photo is too small or larger than 25 MB." });
    const db = getDb();
    const [row] = await db.insert(likenesses).values({
      workspaceId: input.workspaceId, kind: input.kind, name: input.name, personName: input.personName,
      relationship: input.relationship, consentNote: input.consentNote, storageKey: "pending-upload",
      contentType: base, createdBy: ctx.user.id,
    }).returning();
    try {
      const saved = await storage.uploadFile({
        fileContent: bytes,
        fileName: `${likenessPrefix(input.workspaceId, row!.id)}original-${randomUUID()}.${extension}`,
        contentType: base,
      });
      await db.update(likenesses).set({ storageKey: saved.key }).where(and(eq(likenesses.workspaceId, input.workspaceId), eq(likenesses.id, row!.id)));
    } catch (error) {
      await db.delete(likenesses).where(and(eq(likenesses.workspaceId, input.workspaceId), eq(likenesses.id, row!.id)));
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: error instanceof Error ? error.message : "The file could not be stored" });
    }
    await recordAudit({
      workspaceId: input.workspaceId, actorId: ctx.user.id, action: `likeness.${input.kind}_added`, entityType: "likeness", entityId: row!.id,
      metadata: { personName: input.personName, relationship: input.relationship, consentNote: input.consentNote, bytes: bytes.length },
    });
    return { id: row!.id, status: "pending" as const };
  }),

  approve: authedQuery.input(workspaceInput.extend({ likenessId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const db = getDb();
    const row = await db.query.likenesses.findFirst({ where: and(eq(likenesses.workspaceId, input.workspaceId), eq(likenesses.id, input.likenessId)) });
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
    if (row.status !== "pending") throw new TRPCError({ code: "PRECONDITION_FAILED", message: `This is already ${row.status}` });
    if (mustBeSomeoneElse(row.createdBy, ctx.user!))
      throw new TRPCError({ code: "FORBIDDEN", message: "A second administrator must check the consent and approve it" });
    await db.update(likenesses).set({ status: "approved", approvedBy: ctx.user!.id, approvedAt: new Date() })
      .where(and(eq(likenesses.workspaceId, input.workspaceId), eq(likenesses.id, row.id)));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: `likeness.${row.kind}_approved`, entityType: "likeness", entityId: row.id, metadata: { personName: row.personName } });
    return { status: "approved" as const };
  }),

  withdraw: authedQuery.input(workspaceInput.extend({
    likenessId: z.number().int().positive(),
    reason: z.string().trim().max(500).optional(),
  })).mutation(async ({ ctx, input }) => {
    const access = await assertWorkspaceWrite(ctx, input.workspaceId);
    const db = getDb();
    const row = await db.query.likenesses.findFirst({ where: and(eq(likenesses.workspaceId, input.workspaceId), eq(likenesses.id, input.likenessId)) });
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
    if (row.status === "withdrawn") return { status: "withdrawn" as const, filesDeleted: 0 };
    const isAdmin = ["owner", "admin"].includes(access.membership?.role ?? "");
    if (row.createdBy !== ctx.user!.id && !isAdmin)
      throw new TRPCError({ code: "FORBIDDEN", message: "Only the person who added it or an administrator can withdraw it" });
    // the original plus every new look made from it
    const prefix = likenessPrefix(input.workspaceId, row.id);
    const derived = await db.select({ key: storedFiles.key }).from(storedFiles)
      .where(and(eq(storedFiles.workspaceId, input.workspaceId), like(storedFiles.key, `${prefix}%`)));
    const keys = [...new Set([...(row.storageKey ? [row.storageKey] : []), ...derived.map(item => item.key)])];
    for (const key of keys) await storage.deleteFile({ fileKey: key }).catch(() => false);
    if (derived.length) await db.delete(storedFiles).where(and(eq(storedFiles.workspaceId, input.workspaceId), like(storedFiles.key, `${prefix}%`)));
    await db.update(likenesses).set({ status: "withdrawn", storageKey: null, withdrawnBy: ctx.user!.id, withdrawnAt: new Date() })
      .where(and(eq(likenesses.workspaceId, input.workspaceId), eq(likenesses.id, row.id)));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: `likeness.${row.kind}_withdrawn`, entityType: "likeness", entityId: row.id, metadata: { personName: row.personName, reason: input.reason ?? null, filesDeleted: keys.length } });
    return { status: "withdrawn" as const, filesDeleted: keys.length };
  }),
});
