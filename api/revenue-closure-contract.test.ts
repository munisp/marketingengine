import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "@db/pg-schema";
import { createStripeStatementCheckout, sendStatementEmail } from "./providers/revenue-closure";

afterEach(() => vi.unstubAllGlobals());
const statement = { id: 42, workspaceId: 7, statementReference: "STMT-42", feeMinor: 1250, currency: "EUR" };

describe("revenue closure provider contracts", () => {
  it("records only Resend request acceptance and includes the approved checkout link", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "email_123" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await sendStatementEmail({ secret: { apiKey: "resend-key" }, from: "Billing <billing@example.com>", recipient: "owner@example.com", statementReference: statement.statementReference, feeMinor: statement.feeMinor, currency: statement.currency, kind: "invoice", paymentUrl: "https://checkout.stripe.com/c/pay/cs_test_123" });
    expect(result.providerMessageId).toBe("email_123");
    expect(result.evidence).toEqual({ requestAccepted: true, delivered: false, opened: false });
    const request = fetchMock.mock.calls[0]!;
    expect(request[0]).toBe("https://api.resend.com/emails");
    expect(JSON.parse(String(request[1].body))).toMatchObject({ to: ["owner@example.com"], subject: "Success-fee statement STMT-42" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("creates one Stripe checkout for the outstanding amount with statement metadata", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "cs_test_123", url: "https://checkout.stripe.com/c/pay/cs_test_123" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await createStripeStatementCheckout({ connection: { provider: "stripe" } as Connection, secret: { apiKey: "stripe-key" }, statement, successUrl: "https://app.example/revenue?checkout=success", cancelUrl: "https://app.example/revenue?checkout=cancelled" });
    expect(result.externalSessionId).toBe("cs_test_123");
    expect(result.evidence.paymentCompleted).toBe(false);
    expect(fetchMock.mock.calls[0]![1].headers).toMatchObject({ authorization: "Bearer stripe-key" });
    const form = new URLSearchParams(String(fetchMock.mock.calls[0]![1].body));
    expect(form.get("line_items[0][price_data][unit_amount]")).toBe("1250");
    expect(form.get("line_items[0][price_data][currency]")).toBe("eur");
    expect(form.get("payment_intent_data[metadata][statement_id]")).toBe("42");
    expect(form.get("payment_intent_data[metadata][workspace_id]")).toBe("7");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects an unexpected checkout origin rather than storing an unsafe URL", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "cs_test_123", url: "https://attacker.example/pay" }), { status: 200 })));
    await expect(createStripeStatementCheckout({ connection: { provider: "stripe" } as Connection, secret: { apiKey: "stripe-key" }, statement, successUrl: "https://app.example/success", cancelUrl: "https://app.example/cancel" })).rejects.toThrow("unexpected checkout origin");
  });
});
