export const POSTIZ_CLOUD_API_BASE = "https://api.postiz.com/public/v1";
export const POSTIZ_MAX_PROVIDER_SETTINGS_BYTES = 16_384;
export const POSTIZ_MAX_MEDIA_BYTES = 25 * 1024 * 1024;
export const POSTIZ_MEDIA_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/tiff",
  "video/mp4",
] as const;

export function normalizePostizBaseUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 500) throw new Error("Postiz API base URL is required and must be at most 500 characters");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Postiz API base URL must be an absolute HTTPS URL ending in /public/v1");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("Postiz API base URL must use HTTPS without credentials, query parameters, or fragments");
  }
  const path = url.pathname.replace(/\/+$/, "");
  if (path !== "/public/v1" && !path.endsWith("/public/v1")) {
    throw new Error("Postiz API base URL must end in /public/v1");
  }
  if (url.hostname === "api.postiz.com" && (url.port || path !== "/public/v1")) {
    throw new Error("Postiz Cloud must use https://api.postiz.com/public/v1");
  }
  return `${url.origin}${path}`;
}

export function normalizePostizSettings(value: Record<string, unknown> | undefined): Record<string, unknown> {
  const settings = { ...(value ?? {}) };
  delete settings.__type;
  if (Object.keys(settings).length > 30 || JSON.stringify(settings).length > POSTIZ_MAX_PROVIDER_SETTINGS_BYTES) {
    throw new Error("Postiz channel settings are limited to 30 keys and 16 KiB");
  }
  for (const key of Object.keys(settings)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/.test(key)) throw new Error("Postiz setting keys must be portable provider field names");
  }
  return settings;
}

export function isPostizMediaType(contentType: string): boolean {
  return (POSTIZ_MEDIA_TYPES as readonly string[]).includes(contentType.toLowerCase().split(";", 1)[0] ?? "");
}
