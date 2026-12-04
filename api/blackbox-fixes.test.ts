import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { friendlyValidationMessage } from "./middleware";
import { publicAppUrl, sendInvitationEmail } from "./invitation-mail";
import { requestProviderJson } from "./providers/http";

// Fixes from the black-box test that started at sign-up (2026-12-04).
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("readable validation errors (F10)", () => {
  it("turns schema issues into one sentence a person can act on", () => {
    expect(friendlyValidationMessage([
      { code: "invalid_format", format: "email", path: ["email"], message: "Invalid email" },
      { code: "too_small", origin: "string", minimum: 2, path: ["name"], message: "Too small" },
    ])).toBe("Please check the form. Email: enter a valid email address. Name: use at least 2 characters.");
    expect(friendlyValidationMessage([{ code: "invalid_value", values: ["admin", "marketer"], path: ["role"] }]))
      .toBe("Please check the form. Role: choose one of: admin, marketer.");
    expect(friendlyValidationMessage([{ code: "too_small", origin: "number", minimum: 0, path: ["dailyBudget"] }]))
      .toBe("Please check the form. Daily budget: must be at least 0.");
  });
});

describe("provider address mistakes (F8)", () => {
  it("says the address is probably wrong when a provider answers with a redirect", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 307, headers: { location: "/auth/login" } })));
    await expect(requestProviderJson({ provider: "postiz", url: "https://postiz.example.test/public/v1/integrations" }))
      .rejects.toThrow(/redirect instead of data.*\/api\/public\/v1/);
  });
});

describe("invitation link and email (F5)", () => {
  it("builds the link on the public address, not the internal service address", () => {
    vi.stubEnv("PUBLIC_APP_URL", "https://marketing.example.test/");
    expect(publicAppUrl("http://marketing-web:3000/api/trpc/workspace.invite")).toBe("https://marketing.example.test");
    vi.stubEnv("PUBLIC_APP_URL", "not a url");
    expect(publicAppUrl("http://localhost:3000/api/trpc/x")).toBe("http://localhost:3000");
  });

  it("sends nothing without a platform mail key, and sends the link when one is set", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "mail-1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const invitation = { to: "colleague@example.test", workspaceName: "Ada <Studio>", inviterName: "Ada", role: "marketer", acceptUrl: "https://m.example.test/settings?invite=abc", expiresAt: new Date("2026-12-11T00:00:00Z") };
    vi.stubEnv("PLATFORM_MAIL_API_KEY", "");
    expect(await sendInvitationEmail(invitation)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.stubEnv("PLATFORM_MAIL_API_KEY", "platform-key");
    expect(await sendInvitationEmail(invitation)).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    const body = JSON.parse(String(init.body));
    expect(body.to).toEqual(["colleague@example.test"]);
    expect(body.text).toContain("https://m.example.test/settings?invite=abc");
    expect(body.html).toContain("Ada &#60;Studio&#62;");
    expect(body.html).not.toContain("<Studio>");
  });

  it("never blocks the invitation when the mail provider fails", async () => {
    vi.stubEnv("PLATFORM_MAIL_API_KEY", "platform-key");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    expect(await sendInvitationEmail({ to: "c@example.test", workspaceName: "W", inviterName: "A", role: "viewer", acceptUrl: "https://m.example.test/settings?invite=x", expiresAt: new Date() })).toBe(false);
  });
});

describe("sign-up entry point (F3)", () => {
  it("offers Create account on the landing page, pointing at the gateway's sign-up route", () => {
    const landing = readFileSync("src/pages/Landing.tsx", "utf8");
    expect(landing).toContain("<CreateAccount />");
    expect(landing).not.toContain("Access is by invitation.");
    expect(readFileSync("src/const.ts", "utf8")).toContain('SIGNUP_PATH = "/signup"');
  });
});
