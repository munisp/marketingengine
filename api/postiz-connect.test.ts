import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "@db/pg-schema";
import { createPostizConnectLink, enabledPostizConnectProviders, POSTIZ_CONNECT_CATALOGUE } from "./providers/postiz";

// "Connect a social account": Marketing Engine asks the workspace's own Postiz organization for the platform's
// sign-in link, so a client's account can only be added to that workspace.
const connection = {
  id: 22,
  workspaceId: 2,
  provider: "postiz",
  config: { baseUrl: "https://postiz.example.test/public/v1" },
} as unknown as Connection;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("connecting a client's own social account through Postiz", () => {
  it("offers only the platforms the deployment switched on, in catalogue order", () => {
    expect(enabledPostizConnectProviders("")).toEqual([]);
    expect(enabledPostizConnectProviders(" linkedin-page, linkedin ,telegram,unknown").map(item => item.id)).toEqual(["linkedin", "linkedin-page"]);
    expect(POSTIZ_CONNECT_CATALOGUE.some(item => (item.id as string) === "telegram" || (item.id as string) === "bluesky")).toBe(false);
  });

  it("asks Postiz with the workspace key and returns the platform's HTTPS sign-in link", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ url: "https://www.linkedin.com/oauth/v2/authorization?client_id=abc&state=s1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    let called = false;
    const url = await createPostizConnectLink({ connection, secret: { apiKey: "workspace-key" }, provider: "linkedin", onExternalCall: () => { called = true; } });
    expect(url).toBe("https://www.linkedin.com/oauth/v2/authorization?client_id=abc&state=s1");
    expect(called).toBe(true);
    const [requested, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(requested).toBe("https://postiz.example.test/public/v1/social/linkedin");
    expect((init.headers as Record<string, string>).authorization).toBe("workspace-key");
  });

  it("refuses a missing, non-HTTPS or credential-bearing link instead of sending the client there", async () => {
    for (const body of [{}, { url: "not a url" }, { url: "http://www.linkedin.com/oauth" }, { url: "https://user:pw@evil.test/" }]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
      await expect(createPostizConnectLink({ connection, secret: { apiKey: "workspace-key" }, provider: "linkedin" })).rejects.toThrow(/usable sign-in link/);
    }
  });
});
