import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "@db/pg-schema";
import { sendMetaConversion, uploadGoogleConversion } from "./providers/conversion-feedback";

const occurredAt = new Date("2026-11-30T12:00:00.000Z");
const emailHash = "a".repeat(64);
const googleConnection = { provider: "google_ads", externalAccountId: "customers/123-456-7890" } as Connection;
const metaConnection = { provider: "meta", externalAccountId: "act_123456789" } as Connection;
const originalDeveloperToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
const originalApiVersion = process.env.GOOGLE_ADS_API_VERSION;

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "test-developer-token";
  process.env.GOOGLE_ADS_API_VERSION = "v22";
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (originalDeveloperToken === undefined) delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN; else process.env.GOOGLE_ADS_DEVELOPER_TOKEN = originalDeveloperToken;
  if (originalApiVersion === undefined) delete process.env.GOOGLE_ADS_API_VERSION; else process.env.GOOGLE_ADS_API_VERSION = originalApiVersion;
});

describe("Google click-conversion feedback", () => {
  it("uploads one source-preserved conversion and records acceptance without attribution proof", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ results: [{ conversionAction: "customers/1234567890/conversionActions/99", gclid: "source_click_123" }] }));
    vi.stubGlobal("fetch", fetchMock);
    let externalCalls = 0;
    const result = await uploadGoogleConversion({ connection: googleConnection, secret: { accessToken: "test-token" }, gclid: "source_click_123", conversionActionId: "99", eligibleMinor: 12550, currency: "EUR", orderId: "SALE-42", occurredAt, onExternalCall: () => { externalCalls += 1; } });
    expect(result).toEqual({ providerReference: "customers/1234567890/conversionActions/99", evidence: { results: [{ conversionAction: "customers/1234567890/conversionActions/99", gclid: "source_click_123" }], requestAccepted: true, attributionVerified: false } });
    const request = fetchMock.mock.calls[0]!;
    expect(request[0]).toBe("https://googleads.googleapis.com/v22/customers/1234567890:uploadClickConversions");
    expect(JSON.parse(String(request[1].body))).toEqual({ customerId: "1234567890", conversions: [{ gclid: "source_click_123", conversionAction: "customers/1234567890/conversionActions/99", conversionDateTime: "2026-11-30 12:00:00+00:00", conversionValue: 125.5, currencyCode: "EUR", orderId: "SALE-42" }], partialFailure: true });
    expect(externalCalls).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects Google partial failure and never repeats the side-effecting request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ partialFailureError: { message: "invalid click" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(uploadGoogleConversion({ connection: googleConnection, secret: { accessToken: "test-token" }, gclid: "source_click_123", conversionActionId: "99", eligibleMinor: 1000, currency: "NGN", orderId: "SALE-43", occurredAt })).rejects.toThrow("partial conversion failure");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects missing source evidence before request entry", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    let externalCall = false;
    await expect(uploadGoogleConversion({ connection: googleConnection, secret: { accessToken: "test-token" }, gclid: "not a valid click", conversionActionId: "99", eligibleMinor: 1000, currency: "NGN", orderId: "SALE-44", occurredAt, onExternalCall: () => { externalCall = true; } })).rejects.toThrow("source-preserved Google click ID");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(externalCall).toBe(false);
  });
});

describe("Meta purchase-event feedback", () => {
  it("sends one normalized purchase with only a SHA-256 email hash", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ events_received: 1, fbtrace_id: "trace-123" }));
    vi.stubGlobal("fetch", fetchMock);
    let externalCall = false;
    const result = await sendMetaConversion({ connection: metaConnection, secret: { accessToken: "test-token" }, pixelId: "123456789", eventId: "feedback-idempotency-key", eligibleMinor: 25000, currency: "NGN", occurredAt, emailHash, fbclid: "source_fbclick_123", onExternalCall: () => { externalCall = true; } });
    expect(result).toEqual({ providerReference: "trace-123", evidence: { eventsReceived: 1, messages: [], requestAccepted: true, attributionVerified: false } });
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as { data: Array<{ event_name: string; event_id: string; user_data: { em: string[]; fbc: string[] }; custom_data: { value: number } }> };
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({ event_name: "Purchase", event_id: "feedback-idempotency-key", user_data: { em: [emailHash] }, custom_data: { value: 250 } });
    expect(body.data[0]!.user_data.fbc[0]).toContain("source_fbclick_123");
    expect(JSON.stringify(body)).not.toContain("@");
    expect(externalCall).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not claim request entry when the tenant token is missing", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    let externalCall = false;
    await expect(sendMetaConversion({ connection: metaConnection, secret: {}, pixelId: "123456789", eventId: "feedback-idempotency-key", eligibleMinor: 25000, currency: "NGN", occurredAt, emailHash, onExternalCall: () => { externalCall = true; } })).rejects.toThrow("access token");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(externalCall).toBe(false);
  });
});
