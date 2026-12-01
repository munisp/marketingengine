import { describe, expect, it } from "vitest";
import {
  isPostizMediaType,
  normalizePostizBaseUrl,
  normalizePostizSettings,
  POSTIZ_CLOUD_API_BASE,
  POSTIZ_MAX_PROVIDER_SETTINGS_BYTES,
} from "@contracts/postiz";
import { firstPartyPlugins } from "@contracts/runtime-catalog";
import { postizWebhookExternalPostId } from "./postiz-engine";

describe("Postiz configuration and payload contracts", () => {
  it("accepts Cloud and strict self-hosted HTTPS API bases without credentials or ambiguity", () => {
    expect(normalizePostizBaseUrl(POSTIZ_CLOUD_API_BASE)).toBe(POSTIZ_CLOUD_API_BASE);
    expect(normalizePostizBaseUrl("https://postiz.example.test/root/public/v1/")).toBe("https://postiz.example.test/root/public/v1");
    for (const candidate of [
      "http://postiz.example.test/public/v1",
      "https://user:password@postiz.example.test/public/v1",
      "https://postiz.example.test/public/v1?tenant=other",
      "https://postiz.example.test/public/v1#fragment",
      "https://postiz.example.test/api",
      "https://api.postiz.com:444/public/v1",
      "https://api.postiz.com/root/public/v1",
      "not-a-url",
    ]) {
      expect(() => normalizePostizBaseUrl(candidate)).toThrow();
    }
  });

  it("bounds portable channel settings and prevents callers from supplying the provider discriminator", () => {
    expect(normalizePostizSettings({ __type: "caller-controlled", channel: "brand", maximum: 10 })).toEqual({ channel: "brand", maximum: 10 });
    expect(normalizePostizSettings(undefined)).toEqual({});
    expect(() => normalizePostizSettings({ "not valid": true })).toThrow("portable provider field names");
    expect(() => normalizePostizSettings(Object.fromEntries(Array.from({ length: 31 }, (_, index) => [`field${index}`, index])))).toThrow("30 keys");
    expect(() => normalizePostizSettings({ value: "x".repeat(POSTIZ_MAX_PROVIDER_SETTINGS_BYTES) })).toThrow("16 KiB");
  });

  it("allows only documented upload media families and extracts bounded webhook identities", () => {
    for (const contentType of ["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif", "image/bmp", "image/tiff", "video/mp4", "IMAGE/PNG; charset=binary"]) {
      expect(isPostizMediaType(contentType)).toBe(true);
    }
    for (const contentType of ["image/svg+xml", "text/html", "application/pdf", "video/quicktime"]) {
      expect(isPostizMediaType(contentType)).toBe(false);
    }
    expect(postizWebhookExternalPostId({ postId: "external-1" })).toBe("external-1");
    expect(postizWebhookExternalPostId({ data: { id: 42 } })).toBe("42");
    expect(postizWebhookExternalPostId({ postId: "x".repeat(300) })).toHaveLength(255);
    expect(postizWebhookExternalPostId({ state: "PUBLISHED" })).toBeNull();
  });

  it("publishes only read-scoped Postiz and social agent capabilities", () => {
    const plugin = firstPartyPlugins.find(item => item.key === "postiz-readonly");
    expect(plugin).toBeDefined();
    expect(plugin?.scopes).toEqual(["analytics:read"]);
    expect(plugin?.tools).toEqual(["postiz.list_channels", "social.list_posts", "social.list_metrics"]);
    expect(plugin?.tools.some(tool => /create|write|upload|schedule|publish|delete|execute/i.test(tool))).toBe(false);
  });
});
