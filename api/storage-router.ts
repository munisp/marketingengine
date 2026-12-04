import { ACTIVE_CONTENT_TYPES } from "./lib/local-storage";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { creatives, storedFiles } from "@db/pg-schema";
import { createRouter, authedQuery } from "./middleware";
import { assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import { StorageError, storage } from "./lib/storage";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const MAX_FILE_BYTES = 25 * 1024 * 1024;

function storageFailure(error: unknown): never {
  if (error instanceof StorageError) {
    const code = error.code === "STORAGE_QUOTA_EXCEEDED" || error.code === "STORAGE_NOT_PROVISIONED"
      ? "PRECONDITION_FAILED"
      : error.code === "STORAGE_OBJECT_NOT_FOUND"
        ? "NOT_FOUND"
        : "BAD_REQUEST";
    throw new TRPCError({ code, message: `${error.code}: ${error.message}` });
  }
  throw error;
}

async function ownedFile(workspaceId: number, key: string) {
  const file = await getDb().query.storedFiles.findFirst({
    where: and(eq(storedFiles.workspaceId, workspaceId), eq(storedFiles.key, key)),
  });
  if (!file) throw new TRPCError({ code: "NOT_FOUND", message: "File not found in this workspace" });
  return file;
}

export const storageRouter = createRouter({
  list: authedQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb().select().from(storedFiles)
      .where(eq(storedFiles.workspaceId, input.workspaceId))
      .orderBy(desc(storedFiles.createdAt))
      .limit(100);
  }),

  upload: authedQuery.input(workspaceInput.extend({
    name: z.string().trim().min(1).max(240),
    contentBase64: z.string().min(1).max(35_000_000),
    contentType: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/).max(160),
    creativeId: z.number().int().positive().optional(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    if (ACTIVE_CONTENT_TYPES.has(input.contentType.toLowerCase()) || /\.(html?|xhtml|svgz?|xml|js|mjs)$/i.test(input.name)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "HTML, SVG, XML and script files cannot be uploaded. Export a PNG, JPEG, PDF or video instead." });
    }
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(input.contentBase64)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "The file payload is not valid base64" });
    }
    const bytes = Buffer.from(input.contentBase64, "base64");
    if (bytes.length === 0 || bytes.length > MAX_FILE_BYTES) {
      throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: "Files must be between 1 byte and 25 MB" });
    }
    if (input.creativeId) {
      const creative = await getDb().query.creatives.findFirst({
        where: and(eq(creatives.id, input.creativeId), eq(creatives.workspaceId, input.workspaceId)),
      });
      if (!creative) throw new TRPCError({ code: "NOT_FOUND", message: "Creative not found in this workspace" });
    }
    const safeName = input.name.replace(/[^A-Za-z0-9._ -]/g, "_").replace(/^\.+/, "").slice(-180) || "asset.bin";
    try {
      const saved = await storage.uploadFile({
        fileContent: bytes,
        fileName: `workspaces/${input.workspaceId}/users/${ctx.user.id}/${safeName}`,
        contentType: input.contentType,
      });
      const [{ id }] = await getDb().insert(storedFiles).values({
        workspaceId: input.workspaceId,
        ownerId: ctx.user.id,
        creativeId: input.creativeId,
        key: saved.key,
        fileName: input.name,
        size: saved.size,
        contentType: saved.contentType,
      }).returning();
      if (input.creativeId) {
        await getDb().update(creatives).set({ storageKey: saved.key })
          .where(and(eq(creatives.id, input.creativeId), eq(creatives.workspaceId, input.workspaceId)));
      }
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "storage.uploaded", entityType: "stored_file", entityId: id, metadata: { size: saved.size, contentType: saved.contentType } });
      return { id, key: saved.key, size: saved.size, contentType: saved.contentType };
    } catch (error) {
      storageFailure(error);
    }
  }),

  url: authedQuery.input(workspaceInput.extend({ key: z.string().min(1).max(512) })).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    await ownedFile(input.workspaceId, input.key);
    try {
      return storage.getPresignedUrl({ key: input.key });
    } catch (error) {
      storageFailure(error);
    }
  }),

  remove: authedQuery.input(workspaceInput.extend({ key: z.string().min(1).max(512) })).mutation(async ({ ctx, input }) => {
    const access = await assertWorkspaceWrite(ctx, input.workspaceId);
    const file = await ownedFile(input.workspaceId, input.key);
    const isAdmin = access.membership && ["owner", "admin"].includes(access.membership.role);
    if (file.ownerId !== ctx.user.id && !isAdmin) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Only the uploader or a workspace admin can delete this file" });
    }
    try {
      await storage.deleteFile({ fileKey: input.key });
      await getDb().delete(storedFiles).where(and(eq(storedFiles.id, file.id), eq(storedFiles.workspaceId, input.workspaceId)));
      await getDb().update(creatives).set({ storageKey: null })
        .where(and(eq(creatives.workspaceId, input.workspaceId), eq(creatives.storageKey, input.key)));
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "storage.deleted", entityType: "stored_file", entityId: file.id });
      return { ok: true };
    } catch (error) {
      storageFailure(error);
    }
  }),
});
