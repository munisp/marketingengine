// Disk-backed storage with the same surface as the Kimi OSS `Storage` class.
// Selected with STORAGE_BACKEND=local (see `storage` in ./storage.ts). Files live under
// STORAGE_DIR (a persistent volume); each object has a `<key>.meta.json` sidecar holding its
// content type. "Presigned" URLs point at GET /api/files/<key>, signed with APP_SECRET and
// valid for 10 minutes, the same lifetime the hosted service gives.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  DeleteFilesResult,
  FileMeta,
  ListFilesInput,
  ListFilesResult,
  PresignedUrlResult,
  UploadFileInput,
  UploadResult,
} from "./storage";

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const KEY_MAX_BYTES = 512;
const URL_TTL_SECONDS = 600;
const META_SUFFIX = ".meta.json";

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".mp4": "video/mp4", ".mp3": "audio/mpeg",
  ".wav": "audio/wav", ".webm": "video/webm", ".pdf": "application/pdf", ".json": "application/json",
  ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".zip": "application/zip",
};

export class LocalStorageError extends Error {
  readonly code: "STORAGE_INVALID_INPUT" | "STORAGE_OBJECT_NOT_FOUND" | "STORAGE_FILE_TOO_LARGE";
  constructor(code: LocalStorageError["code"], message: string) {
    super(message);
    this.name = "StorageError";
    this.code = code;
  }
}

export function storageRoot(): string {
  return path.resolve(process.env.STORAGE_DIR?.trim() || "/data/storage");
}

function secret(): string {
  const value = process.env.APP_SECRET;
  if (!value) throw new Error("APP_SECRET is required to sign local storage URLs");
  return value;
}

export function assertLocalKey(key: string): void {
  if (!key || new TextEncoder().encode(key).length > KEY_MAX_BYTES)
    throw new LocalStorageError("STORAGE_INVALID_INPUT", "Key is empty or too long");
  if (key.startsWith("/") || key.includes("//") || key.includes("\\") || key.split("/").includes("..") || key.endsWith(META_SUFFIX))
    throw new LocalStorageError("STORAGE_INVALID_INPUT", "Key is not a valid object key");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(key)) throw new LocalStorageError("STORAGE_INVALID_INPUT", "Key contains control characters");
}

/** Absolute path of an object; refuses anything that would land outside the storage root. */
export function objectPath(key: string): string {
  assertLocalKey(key);
  const root = storageRoot();
  const full = path.resolve(root, key);
  if (!full.startsWith(root + path.sep)) throw new LocalStorageError("STORAGE_INVALID_INPUT", "Key escapes the storage root");
  return full;
}

function guessContentType(fileName: string): string {
  return MIME_BY_EXT[path.extname(fileName).toLowerCase()] ?? "application/octet-stream";
}

function uniqueKey(fileName: string): string {
  const dir = path.posix.dirname(fileName);
  const base = path.posix.basename(fileName);
  const dot = base.lastIndexOf(".");
  const suffix = Array.from(crypto.getRandomValues(new Uint8Array(4)), b => b.toString(16).padStart(2, "0")).join("");
  const name = dot <= 0 ? `${base}-${suffix}` : `${base.slice(0, dot)}-${suffix}${base.slice(dot)}`;
  return dir === "." ? name : `${dir}/${name}`;
}

function signature(key: string, expires: number, download: boolean): string {
  return createHmac("sha256", secret()).update(`${key}\n${expires}\n${download ? 1 : 0}`).digest("hex");
}

/** Checks a /api/files signature. Returns false for anything expired or tampered with. */
export function verifyFileSignature(key: string, expires: number, download: boolean, sig: string): boolean {
  if (!Number.isFinite(expires) || expires < Math.floor(Date.now() / 1000)) return false;
  const expected = Buffer.from(signature(key, expires, download), "hex");
  const given = Buffer.from(sig, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function readMeta(key: string): Promise<{ contentType: string }> {
  try {
    return JSON.parse(await readFile(objectPath(key) + META_SUFFIX, "utf8")) as { contentType: string };
  } catch {
    return { contentType: guessContentType(key) };
  }
}

export class LocalStorage {
  async uploadFile(input: UploadFileInput): Promise<UploadResult> {
    assertLocalKey(input.fileName);
    const body = typeof input.fileContent === "string" ? new TextEncoder().encode(input.fileContent) : input.fileContent;
    if (!body.byteLength) throw new LocalStorageError("STORAGE_INVALID_INPUT", "File is empty");
    if (body.byteLength > MAX_UPLOAD_BYTES) throw new LocalStorageError("STORAGE_FILE_TOO_LARGE", "File exceeds the 100 MB limit");
    const key = uniqueKey(input.fileName);
    const contentType = input.contentType ?? guessContentType(input.fileName);
    const full = objectPath(key);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, body);
    await writeFile(full + META_SUFFIX, JSON.stringify({ contentType }));
    return {
      key,
      fileName: path.posix.basename(key),
      size: body.byteLength,
      contentType,
      etag: `"${createHash("md5").update(body).digest("hex")}"`,
      reviewStatus: "active",
    };
  }

  async readFile(input: { fileKey: string }): Promise<Uint8Array> {
    try {
      return new Uint8Array(await readFile(objectPath(input.fileKey)));
    } catch (error) {
      if (error instanceof LocalStorageError) throw error;
      throw new LocalStorageError("STORAGE_OBJECT_NOT_FOUND", `No object ${input.fileKey}`);
    }
  }

  async getPresignedUrl(input: { key: string; download?: boolean }): Promise<PresignedUrlResult> {
    assertLocalKey(input.key);
    const expires = Math.floor(Date.now() / 1000) + URL_TTL_SECONDS;
    const download = Boolean(input.download);
    const query = new URLSearchParams({ exp: String(expires), sig: signature(input.key, expires, download) });
    if (download) query.set("download", "1");
    const base = (process.env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, "");
    const encoded = input.key.split("/").map(encodeURIComponent).join("/");
    return { key: input.key, url: `${base}/api/files/${encoded}?${query}`, expireTime: new Date(expires * 1000).toISOString() };
  }

  async getPresignedUrls(input: { keys: string[]; download?: boolean }) {
    const urls: PresignedUrlResult[] = [];
    const failures: { key: string; message: string }[] = [];
    for (const key of input.keys) {
      try {
        urls.push(await this.getPresignedUrl({ key, download: input.download }));
      } catch (error) {
        failures.push({ key, message: error instanceof Error ? error.message : String(error) });
      }
    }
    return { urls, failures };
  }

  async generatePresignedUrl(input: { key: string; expireTime?: number }): Promise<string> {
    return (await this.getPresignedUrl({ key: input.key })).url;
  }

  async fileExists(input: { fileKey: string }): Promise<boolean> {
    try {
      await this.headFile(input);
      return true;
    } catch (error) {
      if (error instanceof LocalStorageError && error.code === "STORAGE_OBJECT_NOT_FOUND") return false;
      throw error;
    }
  }

  async headFile(input: { fileKey: string }): Promise<FileMeta> {
    let info;
    try {
      info = await stat(objectPath(input.fileKey));
    } catch (error) {
      if (error instanceof LocalStorageError) throw error;
      throw new LocalStorageError("STORAGE_OBJECT_NOT_FOUND", `No object ${input.fileKey}`);
    }
    const meta = await readMeta(input.fileKey);
    return {
      key: input.fileKey,
      fileName: path.posix.basename(input.fileKey),
      size: info.size,
      contentType: meta.contentType,
      lastModified: info.mtime.toISOString(),
      reviewStatus: "active",
    };
  }

  async listFiles(input: ListFilesInput = {}): Promise<ListFilesResult> {
    const prefix = input.prefix ?? "";
    const flat = input.delimiter === "";
    const root = storageRoot();
    const all: string[] = [];
    const walk = async (dir: string) => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (!entry.name.endsWith(META_SUFFIX)) all.push(path.relative(root, full).split(path.sep).join("/"));
      }
    };
    await walk(root);
    const matching = all.filter(key => key.startsWith(prefix) && !key.startsWith("_"));
    const folders = new Set<string>();
    const keys: string[] = [];
    for (const key of matching.sort()) {
      const rest = key.slice(prefix.length);
      if (!flat && rest.includes("/")) folders.add(prefix + rest.slice(0, rest.indexOf("/") + 1));
      else keys.push(key);
    }
    const limit = Math.min(input.maxKeys ?? 100, 100);
    const start = input.pageToken ? Number(input.pageToken) : 0;
    const page = keys.slice(start, start + limit);
    return {
      folders: [...folders],
      objects: await Promise.all(page.map(key => this.headFile({ fileKey: key }))),
      nextPageToken: start + limit < keys.length ? String(start + limit) : undefined,
    };
  }

  async deleteFile(input: { fileKey: string }): Promise<boolean> {
    const full = objectPath(input.fileKey);
    await rm(full, { force: true });
    await rm(full + META_SUFFIX, { force: true });
    return true;
  }

  async deleteFiles(input: { fileKeys: string[] }): Promise<DeleteFilesResult> {
    const deleted: string[] = [];
    const failed: { key: string; message: string }[] = [];
    for (const key of input.fileKeys) {
      try {
        await this.deleteFile({ fileKey: key });
        deleted.push(key);
      } catch (error) {
        failed.push({ key, message: error instanceof Error ? error.message : String(error) });
      }
    }
    return { deleted, failed };
  }
}

/** Reads an object for the /api/files route. */
export async function readLocalObject(key: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  try {
    const bytes = await readFile(objectPath(key));
    return { bytes, contentType: (await readMeta(key)).contentType };
  } catch {
    return null;
  }
}

// Files are served from the app's own origin, so a stored HTML/SVG/XML file opened inline would run its scripts
// with the viewer's session (stored XSS). Only these passive media types are shown inline; everything else is a
// download with a neutral type. Every response also carries nosniff and a sandbox CSP, so even a mislabelled
// file cannot execute.
const INLINE_TYPES = new Set([
  "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif",
  "video/mp4", "video/webm", "video/quicktime",
  "audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp4", "audio/ogg", "audio/webm",
  "application/pdf", "text/plain", "text/csv",
]);

// Types that browsers can execute as documents or scripts; refused at upload time as well.
export const ACTIVE_CONTENT_TYPES = new Set([
  "text/html", "application/xhtml+xml", "image/svg+xml", "text/xml", "application/xml",
  "text/javascript", "application/javascript", "application/ecmascript", "text/ecmascript", "application/x-javascript",
]);

export function fileResponseHeaders(contentType: string, key: string, download: boolean): Record<string, string> {
  const type = contentType.split(";")[0]!.trim().toLowerCase();
  const inline = !download && INLINE_TYPES.has(type);
  const filename = (key.split("/").pop() ?? "file").replace(/[^\w.\-]+/g, "_");
  return {
    "content-type": inline ? (type.startsWith("text/") ? `${type}; charset=utf-8` : type) : "application/octet-stream",
    "content-disposition": `${inline ? "inline" : "attachment"}; filename="${filename}"`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'",
    "cross-origin-resource-policy": "same-origin",
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=300",
  };
}
