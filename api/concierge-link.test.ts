import { describe, expect, it } from "vitest";
import { conciergeBaseUrl, conciergeLeadBody, postLeadToConcierge } from "./concierge-link";

const lead = {
  leadReference: "lead_abc123", customerName: "Inês Carvalho", email: "ines@example.com", phoneE164: "+351912345678",
  message: "Airport pick-up for 4 on 20 June", sourceChannel: "meta", workspaceId: 7,
};
const fakeFetch = (status: number, body: unknown): typeof fetch =>
  (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as typeof fetch;

describe("Concierge lead link", () => {
  it("sends the lead as a self-reported person lead, tagged with channel, campaign and a stable idempotency key", () => {
    const body = conciergeLeadBody(lead, "lisbon-f1-2027");
    expect(body).toMatchObject({
      kind: "person", name: "Inês Carvalho", email: "ines@example.com", phone: "+351912345678", source: "api",
      channel: "meta", campaign: "lisbon-f1-2027", list_source: "marketing-engine:7", contact_basis: "self_reported",
      consent_marketing: false, idempotency_key: "marketing-engine:lead_abc123",
    });
    expect(conciergeLeadBody({ ...lead, email: null }, null)).not.toHaveProperty("email");
    expect(conciergeLeadBody(lead, null)).not.toHaveProperty("campaign");
  });

  it("reads Concierge's lead id on success and explains refusals", async () => {
    expect(await postLeadToConcierge("https://c.example", "cek_x", {}, fakeFetch(201, { lead: { id: "L-1" }, created: true }))).toEqual({ ok: true, id: "L-1" });
    expect(await postLeadToConcierge("https://c.example", "cek_x", {}, fakeFetch(401, { error: { message: "unauthorized" } }))).toMatchObject({ ok: false, error: expect.stringContaining("API key") });
    expect(await postLeadToConcierge("https://c.example", "cek_x", {}, fakeFetch(422, { error: { message: "validation: name and a phone or email are required" } }))).toMatchObject({ ok: false, error: expect.stringContaining("422") });
    const boom = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
    expect(await postLeadToConcierge("https://c.example", "cek_x", {}, boom)).toEqual({ ok: false, error: "Concierge could not be reached" });
  });

  it("takes the Concierge address only from the platform setting", () => {
    const before = process.env.CONCIERGE_BASE_URL;
    process.env.CONCIERGE_BASE_URL = "https://concierge.newfire.app/";
    expect(conciergeBaseUrl()).toBe("https://concierge.newfire.app");
    process.env.CONCIERGE_BASE_URL = "ftp://nope";
    expect(conciergeBaseUrl()).toBeNull();
    delete process.env.CONCIERGE_BASE_URL;
    expect(conciergeBaseUrl()).toBeNull();
    if (before !== undefined) process.env.CONCIERGE_BASE_URL = before;
  });
});
