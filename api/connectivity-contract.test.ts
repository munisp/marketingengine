import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSecret, openText, sealSecret, sealText } from "./credential-vault";
import { oauthAuthorization } from "./providers/tenant";

const originalKey = process.env.TENANT_CREDENTIAL_KEY;
const originalClient = process.env.GOOGLE_OAUTH_CLIENT_ID;
const originalMeta = process.env.META_CLIENT_ID;

beforeEach(() => {
  process.env.TENANT_CREDENTIAL_KEY = Buffer.alloc(32, 7).toString("base64");
  process.env.TENANT_CREDENTIAL_KEY_VERSION = "1";
  process.env.GOOGLE_OAUTH_CLIENT_ID = "client-id";
  process.env.META_CLIENT_ID = "meta-client-id";
});

afterEach(() => {
  if (originalKey === undefined) delete process.env.TENANT_CREDENTIAL_KEY; else process.env.TENANT_CREDENTIAL_KEY = originalKey;
  if (originalClient === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_ID; else process.env.GOOGLE_OAUTH_CLIENT_ID = originalClient;
  if (originalMeta === undefined) delete process.env.META_CLIENT_ID; else process.env.META_CLIENT_ID = originalMeta;
});

describe("tenant credential vault", () => {
  it("round-trips tenant secrets without embedding plaintext", () => {
    const sealed = sealSecret({ accessToken: "access-secret-value", refreshToken: "refresh-secret-value" }, 11, 22);
    expect(sealed.ciphertext).not.toContain("access-secret-value");
    expect(sealed.ciphertext).not.toContain("refresh-secret-value");
    expect(openSecret(sealed.ciphertext, 11, 22, sealed.keyVersion)).toEqual({ accessToken: "access-secret-value", refreshToken: "refresh-secret-value" });
  });

  it("binds ciphertext to the tenant connection and rejects tampering", () => {
    const sealed = sealSecret({ apiKey: "restricted-key-value" }, 11, 22);
    expect(() => openSecret(sealed.ciphertext, 12, 22, sealed.keyVersion)).toThrow();
    const envelope = JSON.parse(Buffer.from(sealed.ciphertext, "base64url").toString("utf8")) as { data: string };
    const bytes = Buffer.from(envelope.data, "base64url");
    bytes[0] = bytes[0]! ^ 1;
    envelope.data = bytes.toString("base64url");
    expect(() => openSecret(Buffer.from(JSON.stringify(envelope)).toString("base64url"), 11, 22, sealed.keyVersion)).toThrow();
  });

  it("encrypts OAuth verifiers independently from tenant tokens", () => {
    const sealed = sealText("pkce-verifier", "oauth-verifier:abc");
    expect(openText(sealed.ciphertext, "oauth-verifier:abc")).toBe("pkce-verifier");
    expect(() => openText(sealed.ciphertext, "oauth-verifier:other")).toThrow();
  });
});

describe("tenant OAuth contracts", () => {
  it("requests Google offline Ads access with state and PKCE", () => {
    const url = new URL(oauthAuthorization("google_ads", { state: "state-value", redirectUri: "https://app.example/api/connections/oauth/callback", codeChallenge: "challenge" }));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/adwords");
    expect(url.searchParams.get("code_challenge")).toBe("challenge");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe("state-value");
  });

  it("keeps Meta OAuth explicit about advertising permissions", () => {
    const url = new URL(oauthAuthorization("meta", { state: "state-value", redirectUri: "https://app.example/api/connections/oauth/callback" }));
    expect(url.searchParams.get("scope")).toBe("ads_read,ads_management,business_management");
    expect(url.searchParams.get("state")).toBe("state-value");
  });
});
